'use strict';
// wise-skill-hub — salt-okunur registry + isteğe bağlı token'lı publish API'si ve portal/dashboard.
// Sıfır bağımlılık, Node >= 22. Sunucu yalnız 127.0.0.1'e bağlanır; token yoksa yazma kapalıdır.
const http = require('node:http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { collectCatalogData, renderSiteHtml, escapeHtml } = require('./site.js');
const { collectProfiles, validateProfile } = require('./profiles.js');
const { validateSetup } = require('./setups.js');
const { getVersionInfo } = require('./version.js');
const { isValidName } = require('./setups.js');
const { parsePort } = require('./serve.js');
const { collectEnvSnapshot } = require('./env.js');
const { t } = require('./messages.js');

const REGISTRY_SCHEMA_VERSION = 1;
const ITEM_TYPES = ['skills', 'agents', 'mcp', 'setups', 'profiles'];
const MAX_BODY_BYTES = 64 * 1024;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const TEXT_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8' };

function buildRegistry({ resolved = resolveConfig(), now = new Date() } = {}) {
  const catalog = collectCatalogData({ resolved, now });
  const versionInfo = getVersionInfo({ resolved });
  const profiles = collectProfiles({ resolved })
    .filter((entry) => entry.valid)
    .map((entry) => ({
      name: entry.profile.name,
      description: entry.profile.description,
      tags: entry.profile.tags,
      setups: entry.profile.setups,
      skills: entry.profile.skills,
      agents: entry.profile.agents,
      mcp: entry.profile.mcp,
    }));
  const items = {
    skills: catalog.skills,
    agents: catalog.agents,
    mcp: catalog.mcp,
    setups: catalog.setups,
    profiles,
  };
  const counts = {
    skills: items.skills.length,
    agents: items.agents.length,
    mcp: items.mcp.length,
    setups: items.setups.length,
    profiles: items.profiles.length,
  };
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    generatedAt: catalog.generatedAt,
    generator: { name: 'wise-skill-hub', version: versionInfo.version },
    counts,
    items,
  };
}

function send(res, method, status, headers, body) {
  res.writeHead(status, headers);
  if (method === 'HEAD') res.end();
  else res.end(body);
}

function sendJson(res, method, status, obj, extraHeaders) {
  send(res, method, status, { ...JSON_HEADERS, ...(extraHeaders || {}) }, JSON.stringify(obj, null, 2));
}

function findItem(registry, type, name) {
  if (!ITEM_TYPES.includes(type) || !isValidName(name)) return null;
  const list = registry.items[type];
  if (!Array.isArray(list)) return null;
  const item = list.find((x) => x && x.name === name);
  return item || null;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish({ ok: false, error: 'payload-too-large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish({ ok: true, body: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => finish({ ok: false, error: 'read-error' }));
  });
}

function publishItem({ resolved, type, raw }) {
  const paths = resolved.paths;
  let normalized;
  let name;
  if (type === 'setup') {
    try {
      normalized = validateSetup(raw);
    } catch (err) {
      return { status: 422, body: { error: 'invalid', detail: err && err.message ? err.message : 'invalid setup' } };
    }
    name = normalized.name;
  } else {
    const nameCandidate = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.name : undefined;
    const validated = validateProfile(raw, { expectedName: isValidName(nameCandidate) ? nameCandidate : null });
    if (!validated.ok) return { status: 422, body: { error: 'invalid', detail: validated.error } };
    normalized = validated.profile;
    name = normalized.name;
  }
  const dirName = type === 'setup' ? 'setups' : 'profiles';
  const dir = dirName === 'setups' ? paths.setupsDir : paths.profilesDir;
  const relFile = `${dirName}/${name}.json`;
  const dirStat = lstatOrNull(dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
    return { status: 409, body: { error: 'unsafe-target' } };
  }
  const target = path.join(dir, `${name}.json`);
  const targetStat = lstatOrNull(target);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    return { status: 409, body: { error: 'unsafe-target' } };
  }
  const content = JSON.stringify(normalized, null, 2) + '\n';
  if (targetStat) {
    try {
      if (fs.readFileSync(target, 'utf8') === content) {
        return { status: 200, body: { ok: true, type: dirName, name, file: relFile, unchanged: true, backup: null } };
      }
    } catch {
      // okunamayan hedef yedeklenip üzerine yazılır (safety: regular dosya doğrulandı)
    }
  }
  let backup = null;
  try {
    if (targetStat && paths.backupDir) {
      const backupTarget = path.join(paths.backupDir, 'hub', dirName, `${name}.json`);
      fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
      fs.copyFileSync(target, backupTarget);
      backup = backupTarget;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(target, content);
  } catch (err) {
    return { status: 500, body: { error: 'write-failed' } };
  }
  return { status: 201, body: { ok: true, type: dirName, name, file: relFile, unchanged: false, backup } };
}

const DASHBOARD_SECTIONS = [
  { key: 'skills', label: 'Skills', singular: 'skill', accent: '#3b82f6', empty: 'No hub skills yet.' },
  { key: 'agents', label: 'Agents', singular: 'agent', accent: '#8b5cf6', empty: 'No hub agents yet.' },
  { key: 'mcp', label: 'MCP Servers', singular: 'MCP server', accent: '#10b981', empty: 'No hub MCP definitions yet.' },
  { key: 'setups', label: 'Setups', singular: 'setup', accent: '#f59e0b', empty: 'No hub setups yet.' },
  { key: 'profiles', label: 'Profiles', singular: 'profile', accent: '#ec4899', empty: 'No hub profiles yet.' },
];

function dashCard(section, item) {
  const name = escapeHtml(item.name || '?');
  const desc = item.description ? `<p class="card-desc">${escapeHtml(item.description)}</p>` : '';
  const chips = [];
  if (Array.isArray(item.tags)) {
    for (const tg of item.tags) chips.push(`<span class="chip tag">${escapeHtml(tg)}</span>`);
  }
  if (item.recommendedBy) chips.push(`<span class="chip by">by ${escapeHtml(item.recommendedBy)}</span>`);
  if (section.key === 'mcp' && item.transport) chips.push(`<span class="chip mono">${escapeHtml(item.transport)}</span>`);
  const metaBits = [];
  if ((section.key === 'setups' || section.key === 'profiles') && Array.isArray(item.skills)) metaBits.push(`skills: ${item.skills.length}`);
  if ((section.key === 'setups' || section.key === 'profiles') && Array.isArray(item.agents)) metaBits.push(`agents: ${item.agents.length}`);
  if ((section.key === 'setups' || section.key === 'profiles') && Array.isArray(item.mcp)) metaBits.push(`mcp: ${item.mcp.length}`);
  const meta = metaBits.length ? `<p class="card-meta">${escapeHtml(metaBits.join(' · '))}</p>` : '';
  const search = [section.key, section.singular, item.name, item.description, ...(item.tags || []), ...(item.skills || []), ...(item.agents || []), ...(item.mcp || [])]
    .filter(Boolean).join(' ').toLowerCase();
  return `<article class="card searchable" data-search="${escapeHtml(search)}"><div class="card-top"><span class="card-kicker">${escapeHtml(section.singular)}</span><h3>${name}</h3></div>${desc}${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}${meta}</article>`;
}

function harnessCard(h, machineNow) {
  const skills = Array.isArray(h.skills) ? h.skills : [];
  const agents = Array.isArray(h.agents) ? h.agents : [];
  const mcp = Array.isArray(h.mcp) ? h.mcp : [];
  const badges = [
    `<span class="badge ${h.enabled ? 'ok' : 'muted'}">${h.enabled ? 'enabled' : 'disabled'}</span>`,
    `<span class="badge ${h.detected ? 'ok' : 'muted'}">${h.detected ? 'detected' : 'not detected'}</span>`,
  ].join('');
  let mcpLine;
  if (mcp.length) {
    mcpLine = `<div class="sub-label">MCP servers</div><div class="chips">${mcp.map((n) => `<span class="chip mcp">${escapeHtml(n)}</span>`).join('')}</div>`;
  } else {
    const msg = h.mcpConfig === 'invalid' ? 'MCP config invalid'
      : h.mcpConfig === 'missing' ? 'No MCP config found'
        : h.mcpConfig === 'unsupported' ? 'MCP config unsupported for this harness'
          : 'No MCP servers configured';
    mcpLine = `<p class="card-meta">${escapeHtml(msg)}</p>`;
  }
  const skillPreview = skills.length && skills.length <= 8
    ? `<div class="sub-label">Skills</div><div class="chips">${skills.map((n) => `<span class="chip">${escapeHtml(n)}</span>`).join('')}</div>`
    : '';
  const search = ['harness', h.id, ...skills, ...agents, ...mcp].join(' ').toLowerCase();
  return `<article class="card harness-card searchable" data-search="${escapeHtml(search)}">
  <div class="card-top"><span class="card-kicker">harness</span><h3>${escapeHtml(h.id)}</h3></div>
  <div class="badges">${badges}</div>
  <div class="mini-stats">
    <span><b>${skills.length}</b> skill${skills.length === 1 ? '' : 's'}</span>
    <span><b>${agents.length}</b> agent${agents.length === 1 ? '' : 's'}</span>
    <span><b>${mcp.length}</b> MCP</span>
  </div>
  ${mcpLine}
  ${skillPreview}
</article>`;
}

function renderDashboard({ registry, writesEnabled, hubName = '', machine = null }) {
  const counts = registry.counts;
  const statCards = DASHBOARD_SECTIONS.map((s) => {
    const n = Number(counts[s.key]) || 0;
    return `<a class="stat-card" href="#sec-${s.key}" style="--tone:${s.accent}">
      <span class="stat-label">${escapeHtml(s.label)}</span>
      <span class="stat-value">${n}</span>
      <span class="stat-foot">${n === 1 ? `1 ${escapeHtml(s.singular)}` : `${n} items`}</span>
    </a>`;
  }).join('');

  const harnesses = machine && Array.isArray(machine.harnesses) ? machine.harnesses : [];
  const machineHtml = harnesses.length
    ? `<section class="section" id="sec-machine">
        <div class="section-head">
          <div class="section-title"><span class="tone-dot" style="background:#14b8a6"></span><h2>This machine</h2></div>
          <span class="count">${harnesses.length} harness${harnesses.length === 1 ? '' : 'es'}</span>
        </div>
        <p class="section-note">Harness configuration detected on this computer — names only, never env values or URLs.</p>
        <div class="grid">${harnesses.map((h) => harnessCard(h)).join('')}</div>
      </section>`
    : '';

  const sectionsHtml = DASHBOARD_SECTIONS.map((s) => {
    const items = Array.isArray(registry.items[s.key]) ? registry.items[s.key] : [];
    const cards = items.map((it) => dashCard(s, it)).join('');
    return `<section class="section" id="sec-${s.key}" data-section="${s.key}">
      <div class="section-head">
        <div class="section-title"><span class="tone-dot" style="background:${s.accent}"></span><h2>${escapeHtml(s.label)}</h2></div>
        <span class="count">${items.length} item${items.length === 1 ? '' : 's'}</span>
      </div>
      ${items.length ? `<div class="grid">${cards}</div>` : `<div class="empty">${escapeHtml(s.empty)}</div>`}
    </section>`;
  }).join('');

  const writesLabel = writesEnabled ? 'enabled' : 'disabled';
  const hubLabel = hubName ? hubName : 'hub';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>wise-skill-hub · Registry dashboard</title>
<style>
:root{color-scheme:light dark;--bg:#f3f5fb;--surface:#ffffff;--surface-2:#f8fafc;--border:#e2e8f0;--text:#0f172a;--muted:#64748b;--accent:#2563eb;--accent-2:#7c3aed;--ok:#047857;--ok-bg:#ecfdf5;--ok-border:#a7f3d0;--muted-bg:#f1f5f9;--muted-border:#cbd5e1;--shadow:0 1px 2px rgba(15,23,42,.04),0 16px 40px -24px rgba(15,23,42,.25);--radius:16px}
@media (prefers-color-scheme: dark){:root{--bg:#0b1120;--surface:#111827;--surface-2:#0f172a;--border:#1f2937;--text:#e5e7eb;--muted:#94a3b8;--accent:#60a5fa;--accent-2:#a78bfa;--ok:#34d399;--ok-bg:rgba(16,185,129,.12);--ok-border:rgba(52,211,153,.35);--muted-bg:#1e293b;--muted-border:#334155;--shadow:0 1px 2px rgba(0,0,0,.3),0 18px 50px -24px rgba(0,0,0,.6)}}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:radial-gradient(1200px 500px at 15% -10%,rgba(59,130,246,.12),transparent 60%),radial-gradient(900px 420px at 95% 0%,rgba(124,58,237,.10),transparent 55%),var(--bg);color:var(--text);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.hidden{display:none!important}
.shell{max-width:1120px;margin:0 auto;padding:28px 20px 56px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:32px}
.brand{display:flex;align-items:center;gap:12px}
.brand-mark{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,var(--accent),var(--accent-2));display:flex;align-items:center;justify-content:center;color:#fff;box-shadow:0 8px 20px -10px var(--accent)}
.brand-title{font-weight:700;letter-spacing:-.02em;font-size:16px}
.brand-sub{color:var(--muted);font-size:12.5px}
.topnav{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pill-link{font-size:13px;font-weight:600;padding:7px 12px;border-radius:999px;border:1px solid var(--border);background:var(--surface);transition:transform .15s ease,border-color .15s ease}
.pill-link:hover{transform:translateY(-1px);border-color:var(--accent)}
.status-pill{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;padding:7px 12px;border-radius:999px;border:1px solid var(--border);background:var(--surface)}
.status-pill .dot{width:8px;height:8px;border-radius:50%;background:var(--muted)}
.status-pill.on{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.status-pill.on .dot{background:var(--ok);box-shadow:0 0 0 3px var(--ok-bg)}
.hero{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;flex-wrap:wrap;margin-bottom:22px}
.hero h1{margin:0 0 6px;font-size:clamp(24px,3.6vw,34px);line-height:1.15;letter-spacing:-.035em;font-weight:750}
.hero-sub{margin:0;color:var(--muted);font-size:13.5px}
.hero-sub strong{color:var(--text);font-weight:600}
.search-wrap{position:relative;min-width:min(320px,100%);flex:1;max-width:380px}
.search-wrap svg{position:absolute;left:12px;top:50%;transform:translateY(-50%);width:16px;height:16px;color:var(--muted);pointer-events:none}
.search-input{width:100%;padding:11px 14px 11px 38px;border-radius:12px;border:1px solid var(--border);background:var(--surface);color:var(--text);font:inherit;font-size:14px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.search-input::placeholder{color:var(--muted)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:10px}
.stat-card{position:relative;overflow:hidden;display:flex;flex-direction:column;gap:2px;padding:16px 16px 14px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);transition:transform .15s ease,border-color .15s ease}
.stat-card::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:linear-gradient(90deg,var(--tone),transparent)}
.stat-card:hover{transform:translateY(-2px);border-color:var(--tone)}
.stat-label{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.stat-value{font-size:30px;font-weight:750;letter-spacing:-.03em;font-variant-numeric:tabular-nums;line-height:1.1}
.stat-foot{font-size:12.5px;color:var(--muted)}
.hub-note{margin:10px 0 30px;font-size:12.5px;color:var(--muted)}
.section{margin:30px 0}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
.section-title{display:flex;align-items:center;gap:9px}
.section-title h2{margin:0;font-size:17px;letter-spacing:-.015em;font-weight:700}
.tone-dot{width:9px;height:9px;border-radius:3px;display:inline-block}
.count{font-size:12px;font-weight:600;color:var(--muted);background:var(--surface);border:1px solid var(--border);padding:3px 9px;border-radius:999px}
.section-note{margin:-4px 0 12px;color:var(--muted);font-size:12.5px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:14px 15px;box-shadow:0 1px 2px rgba(15,23,42,.03);transition:transform .15s ease,border-color .15s ease,box-shadow .15s ease}
.card:hover{transform:translateY(-1px);border-color:color-mix(in srgb,var(--accent) 45%,var(--border));box-shadow:var(--shadow)}
.card-top{display:flex;flex-direction:column;gap:2px;margin-bottom:6px}
.card-kicker{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.09em;color:var(--muted)}
.card h3{margin:0;font-size:15px;font-weight:650;letter-spacing:-.01em;overflow-wrap:anywhere}
.card-desc{margin:0 0 8px;color:var(--muted);font-size:13px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.card-meta{margin:8px 0 0;color:var(--muted);font-size:12px}
.chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:var(--muted-bg);border:1px solid transparent;font-size:11.5px;font-weight:550;color:var(--text)}
.chip.tag{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent)}
.chip.by{color:var(--muted)}
.chip.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px}
.chip.mcp{background:var(--ok-bg);color:var(--ok);border-color:var(--ok-border)}
.badges{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0 8px}
.badge{font-size:11px;font-weight:650;padding:2px 8px;border-radius:999px;border:1px solid var(--border);background:var(--muted-bg);color:var(--muted)}
.badge.ok{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.badge.muted{color:var(--muted)}
.mini-stats{display:flex;gap:12px;font-size:12.5px;color:var(--muted);margin-bottom:4px}
.mini-stats b{color:var(--text);font-variant-numeric:tabular-nums}
.sub-label{margin-top:9px;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.empty{padding:16px;border:1px dashed var(--border);border-radius:14px;color:var(--muted);font-size:13px;background:var(--surface-2)}
.api-panel{margin-top:40px;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:18px;box-shadow:var(--shadow)}
.api-panel h2{margin:0 0 12px;font-size:16px;letter-spacing:-.01em}
.api-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px}
.api-card{display:flex;flex-direction:column;gap:4px;padding:12px 13px;border:1px solid var(--border);border-radius:12px;background:var(--surface-2);transition:border-color .15s ease,transform .15s ease}
.api-card:hover{border-color:var(--accent);transform:translateY(-1px)}
.api-card strong{font-size:13.5px}
.api-card span{color:var(--muted);font-size:12.5px}
.api-card code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;color:var(--accent);background:transparent;padding:0;overflow-wrap:anywhere}
.api-note{margin:12px 0 0;color:var(--muted);font-size:12px}
.footer{margin-top:28px;color:var(--muted);font-size:12px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
@media (max-width:640px){.shell{padding:20px 14px 40px}.grid{grid-template-columns:1fr}.hero{align-items:stretch}.search-wrap{max-width:none}}
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="18" r="2.2"/><circle cx="19" cy="18" r="2.2"/><path d="M12 7.2 6.4 16M12 7.2 17.6 16M7.2 18h9.6"/></svg>
      </div>
      <div>
        <div class="brand-title">wise-skill-hub</div>
        <div class="brand-sub">Registry dashboard · hub: ${escapeHtml(hubLabel)}</div>
      </div>
    </div>
    <nav class="topnav" aria-label="Quick links">
      <a class="pill-link" href="/">Catalog portal</a>
      <a class="pill-link" href="/api/v1/catalog">JSON API</a>
      <span class="status-pill ${writesEnabled ? 'on' : ''}"><span class="dot"></span>Writes: ${writesLabel}</span>
    </nav>
  </header>

  <section class="hero">
    <div>
      <h1>Your AI development environment, at a glance.</h1>
      <p class="hero-sub">Generated <strong>${escapeHtml(registry.generatedAt)}</strong> by <strong>${escapeHtml(registry.generator.name)} ${escapeHtml(registry.generator.version)}</strong> · schema v${Number(registry.schemaVersion) || 1}</p>
    </div>
    <div class="search-wrap">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="q" class="search-input" type="search" placeholder="Search skills, agents, MCP, setups, profiles…" aria-label="Search catalog" autocomplete="off">
    </div>
  </section>

  <section class="stats" aria-label="Hub catalog counts">${statCards}</section>
  <p class="hub-note">Hub catalog counts reflect definitions stored in this hub. Harness-configured MCP servers on this computer appear under <a href="#sec-machine" style="text-decoration:underline">This machine</a>.</p>

  ${machineHtml}

  <main id="catalog">${sectionsHtml}</main>
  <p id="no-results" class="empty hidden">No matching items. Try a different search.</p>

  <section class="api-panel" aria-label="API endpoints">
    <h2>API &amp; quick links</h2>
    <div class="api-grid">
      <a class="api-card" href="/api/v1/health"><strong>Health</strong><span>Server status &amp; version</span><code>GET /api/v1/health</code></a>
      <a class="api-card" href="/api/v1/catalog"><strong>Catalog</strong><span>Registry document (live)</span><code>GET /api/v1/catalog</code></a>
      <a class="api-card" href="/"><strong>Catalog portal</strong><span>Static searchable catalog</span><code>GET /</code></a>
      <div class="api-card"><strong>Item lookup</strong><span>One skill, agent, MCP, setup or profile</span><code>GET /api/v1/items/&lt;type&gt;/&lt;name&gt;</code></div>
    </div>
    <p class="api-note">${writesEnabled
      ? 'Write API is enabled for token-authenticated setup/profile publishing on localhost.'
      : 'Read-only server on 127.0.0.1. Publishing stays Git/GitHub PR based; writes are disabled.'}</p>
  </section>

  <footer class="footer">
    <span>wise-skill-hub ${escapeHtml(registry.generator.version)} · localhost only</span>
    <span>No secrets are shown on this page — names and counts only.</span>
  </footer>
</div>
<script>
(function () {
  var input = document.getElementById('q');
  if (!input) return;
  var cards = Array.prototype.slice.call(document.querySelectorAll('.searchable'));
  var sections = Array.prototype.slice.call(document.querySelectorAll('section.section'));
  var none = document.getElementById('no-results');
  input.addEventListener('input', function () {
    var q = input.value.trim().toLowerCase();
    cards.forEach(function (card) {
      var hay = card.getAttribute('data-search') || '';
      card.classList.toggle('hidden', !!q && hay.indexOf(q) === -1);
    });
    var total = 0;
    sections.forEach(function (sec) {
      var all = sec.querySelectorAll('.searchable');
      if (all.length === 0) return;
      var visible = sec.querySelectorAll('.searchable:not(.hidden)').length;
      sec.classList.toggle('hidden', visible === 0);
      total += visible;
    });
    if (none) none.classList.toggle('hidden', !(q && total === 0));
  });
})();
</script>
</body>
</html>`;
}

function createRegistryServer({ resolved = resolveConfig(), now = () => new Date(), token } = {}) {
  const writeToken = token !== undefined ? token : (process.env.WISE_SKILL_HUB_REGISTRY_TOKEN || null);
  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    try {
      if (method === 'POST') {
        const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        let type = null;
        if (pathname === '/api/v1/publish/setup') type = 'setup';
        else if (pathname === '/api/v1/publish/profile') type = 'profile';
        if (!type) {
          res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
          res.end('Method Not Allowed');
          return;
        }
        if (!writeToken) {
          sendJson(res, method, 403, { error: 'write-disabled' });
          return;
        }
        const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
        const expected = `Bearer ${writeToken}`;
        if (!safeEqual(auth, expected)) {
          sendJson(res, method, 401, { error: 'unauthorized' });
          return;
        }
        const body = await readBody(req);
        if (!body.ok) {
          sendJson(res, method, body.error === 'payload-too-large' ? 413 : 400, { error: body.error });
          return;
        }
        let raw;
        try {
          raw = JSON.parse(body.body);
        } catch {
          sendJson(res, method, 400, { error: 'invalid-json' });
          return;
        }
        const result = publishItem({ resolved, type, raw });
        sendJson(res, method, result.status, result.body);
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;

      if (pathname === '/' || pathname === '/index.html') {
        const html = renderSiteHtml(collectCatalogData({ resolved, now: now() }));
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/dashboard') {
        let machine = null;
        try {
          machine = collectEnvSnapshot({ resolved, now: now() });
        } catch {
          machine = null;
        }
        const html = renderDashboard({
          registry: buildRegistry({ resolved, now: now() }),
          writesEnabled: !!writeToken,
          hubName: path.basename(resolved.paths.hubRoot || 'hub'),
          machine,
        });
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/api/v1/health') {
        const info = getVersionInfo({ resolved });
        send(res, method, 200, JSON_HEADERS, JSON.stringify({ ok: true, name: 'wise-skill-hub', version: info.version }));
        return;
      }

      if (pathname === '/api/v1/catalog') {
        const registry = buildRegistry({ resolved, now: now() });
        send(res, method, 200, JSON_HEADERS, JSON.stringify(registry, null, 2));
        return;
      }

      if (pathname.startsWith('/api/v1/items/')) {
        const rest = pathname.slice('/api/v1/items/'.length).split('/');
        if (rest.length === 2 && rest[0] && rest[1]) {
          let type;
          let name;
          try {
            type = decodeURIComponent(rest[0]);
            name = decodeURIComponent(rest[1]);
          } catch {
            type = '';
            name = '';
          }
          const registry = buildRegistry({ resolved, now: now() });
          const item = findItem(registry, type, name);
          if (item) {
            send(res, method, 200, JSON_HEADERS, JSON.stringify({ type, name, item }, null, 2));
            return;
          }
        }
        sendJson(res, method, 404, { error: 'not-found' });
        return;
      }

      sendJson(res, method, 404, { error: 'not-found' });
    } catch {
      if (!res.headersSent) res.writeHead(500, JSON_HEADERS);
      if (method === 'HEAD') res.end();
      else res.end(JSON.stringify({ error: 'internal-error' }));
    }
  });
}

function cmdRegistryIndex({ resolved = resolveConfig(), json = false, log = console.log, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const registry = buildRegistry({ resolved, now });
  if (json) {
    log(JSON.stringify(registry, null, 2));
    return 0;
  }
  log(t(lang, 'registry.header', {
    schemaVersion: registry.schemaVersion,
    skills: registry.counts.skills,
    agents: registry.counts.agents,
    mcp: registry.counts.mcp,
    setups: registry.counts.setups,
    profiles: registry.counts.profiles,
  }));
  log(t(lang, 'registry.generated', { date: registry.generatedAt }));
  return 0;
}

function cmdRegistryServe({
  port = 4180,
  resolved = resolveConfig(),
  log = console.log,
  err = console.error,
  serverFactory = createRegistryServer,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  let parsedPort;
  try {
    parsedPort = parsePort(port);
  } catch (e) {
    err(t(lang, 'serve.invalidPort', { port }));
    return Promise.resolve(1);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    let server;
    try {
      server = serverFactory({ resolved });
    } catch (e) {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
      return;
    }
    server.once('listening', () => {
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : parsedPort;
      log(t(lang, 'registry.listening', { url: `http://127.0.0.1:${actualPort}/` }));
      finish(0);
    });
    server.once('error', (e) => {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    });
    try {
      server.listen(parsedPort, '127.0.0.1');
    } catch (e) {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    }
  });
}

module.exports = {
  REGISTRY_SCHEMA_VERSION,
  ITEM_TYPES,
  buildRegistry,
  createRegistryServer,
  cmdRegistryIndex,
  cmdRegistryServe,
};
