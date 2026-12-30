'use strict';
// wisehub — salt-okunur registry + isteğe bağlı token'lı publish API'si ve portal/dashboard.
// Sıfır bağımlılık, Node >= 22. Sunucu yalnız 127.0.0.1'e bağlanır; token yoksa yazma kapalıdır.
const http = require('node:http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { collectCatalogData, renderSiteHtml, escapeHtml } = require('./site.js');
const { collectProfiles } = require('./profiles.js');
const { isValidName } = require('./setups.js');
const { getVersionInfo } = require('./version.js');
const {
  validateSubmission,
  scanSubmission,
  writeSubmissionToHub,
} = require('./submissions.js');
const { parsePort } = require('./serve.js');
const { collectEnvSnapshot } = require('./env.js');
const {
  resolveMachineSource, listMachineStates, localMachineSlug, planMachineCompare, attachExtras,
} = require('./machine.js');
const { resolveMachinePair, renderMachinesPage } = require('./machines-page.js');
const { checkCatalogUpstream } = require('./updates.js');
const { verifyHubSignatures } = require('./signing.js');
const { createRegistryCache } = require('./registry-cache.js');
const { t } = require('./messages.js');
const {
  ITEM_TYPES,
  CATALOG_STATUSES,
  DEFAULT_STATUS,
  loadCatalogMetadata,
} = require('./catalog-meta.js');
const { buildCatalog, searchCatalog, DISPLAY_STATUSES, UNKNOWN_STATUS } = require('./catalog.js');
const {
  parseAuditLimit,
  appendAuditEntry,
  readAuditLog,
  verifyAuditLog,
  auditState,
} = require('./audit.js');
const {
  DEFAULT_TRUSTED_PROXIES,
  DEFAULT_ROLES,
  parseTrustedProxies,
  loadRolesFile,
  loadJwksFile,
  isLoopbackAddress,
  resolveRole,
  hasCapability,
  authenticateRequest,
} = require('./registry-auth.js');
const {
  QUEUE_STATUSES,
  loadQueue,
  parseQueueLimit,
  isValidSubmissionId,
  summarizeSubmission,
  submitQueuePayload,
  decideQueueSubmission,
} = require('./registry-queue.js');

const REGISTRY_SCHEMA_VERSION = 1;
const MAX_BODY_BYTES = 64 * 1024;
// Tüm yanıtlarda: sniff yok, çerçeveleme yok, referrer yok. HTML'de ayrıca CSP (dashboard'ın satır içi
// script/style'ına izin verir; harici kaynak yüklemez, fetch yalnız aynı origin).
const CONTENT_SECURITY_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'";
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};
const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  ...SECURITY_HEADERS,
};
const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  ...SECURITY_HEADERS,
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
};
const TEXT_HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  ...SECURITY_HEADERS,
};

function buildRegistry({ resolved = resolveConfig(), now = new Date() } = {}) {
  const catalogData = collectCatalogData({ resolved, now });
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
    skills: catalogData.skills,
    agents: catalogData.agents,
    mcp: catalogData.mcp,
    setups: catalogData.setups,
    profiles,
  };
  const counts = {
    skills: items.skills.length,
    agents: items.agents.length,
    mcp: items.mcp.length,
    setups: items.setups.length,
    profiles: items.profiles.length,
  };
  const metadataResult = loadCatalogMetadata({ resolved });
  const catalog = buildCatalog({ resolved, items, metadataResult });
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    generatedAt: catalogData.generatedAt,
    generator: { name: 'wisehub', version: versionInfo.version },
    counts,
    items,
    catalog,
  };
}

// Sunucu yolu: önbellek verilmişse hub parmak izi + TTL ile memo (bkz. registry-cache.js); yoksa her zaman taze build.
function getRegistry({ resolved = resolveConfig(), now = new Date(), cache = null } = {}) {
  if (!cache) return buildRegistry({ resolved, now });
  return cache.get(resolved, () => buildRegistry({ resolved, now }), now).value;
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
  const submissionType = type === 'setup' ? 'setup' : 'profile';
  const validated = validateSubmission(raw, { type: submissionType });
  if (!validated.ok) {
    const detail = validated.error === 'invalid-type'
      ? (submissionType === 'setup' ? 'invalid setup' : 'invalid profile')
      : validated.error;
    // detail: diğer modüllerin ham mesajı (geriye dönük uyum); code: kararlı, türetilmiş kod.
    return { status: 422, body: { error: 'invalid', code: stableInvalidCode(detail), detail } };
  }
  const scan = scanSubmission(validated.normalized);
  if (!scan.ok) {
    return {
      status: 422,
      body: {
        error: 'security-blocked',
        findings: scan.findings
          .filter((f) => f.severity === 'high' || f.severity === 'medium')
          .map((f) => ({ severity: f.severity, code: f.code, field: f.field })),
      },
    };
  }
  const write = writeSubmissionToHub({ resolved, type: submissionType, normalized: validated.normalized });
  if (!write.ok) {
    return { status: write.status || 500, body: { error: write.error || 'write-failed' } };
  }
  const dirName = submissionType === 'setup' ? 'setups' : 'profiles';
  return {
    status: write.status,
    body: {
      ok: true,
      type: dirName,
      name: validated.normalized.name,
      file: write.file,
      unchanged: write.action === 'unchanged',
      backup: write.backup,
    },
  };
}

// actor: yalnız auditActor açıkken kimlik doğrulanmış kullanıcı (varsayılan null: audit'te kimlik yok).
function auditPublish({ resolved, now, type, status, outcome, name = null, file = null, backup = false, actor = null }) {
  let date;
  try {
    date = typeof now === 'function' ? now() : new Date();
  } catch {
    date = new Date();
  }
  const ts = date instanceof Date && !Number.isNaN(date.getTime())
    ? date.toISOString()
    : new Date().toISOString();
  const eventType = type === 'setup' || type === 'profile' ? type : null;
  const safeOutcome = typeof outcome === 'string' && /^[a-z0-9-]{1,40}$/.test(outcome)
    ? outcome
    : 'unknown';
  const safeFile = typeof file === 'string' && /^(?:setups|profiles)\/[a-z0-9][a-z0-9._-]*\.json$/.test(file)
    ? file
    : null;
  const entry = {
    ts,
    event: 'publish',
    type: eventType,
    name: isValidName(name) ? name : null,
    file: safeFile,
    status: Number.isInteger(status) ? status : null,
    outcome: safeOutcome,
    ...(backup === true ? { backup: true } : {}),
  };
  if (actor === null || actor === undefined) return appendAuditEntry({ resolved, entry });
  return appendAuditEntry({ resolved, entry, actor });
}

const DASHBOARD_SECTIONS = [
  { key: 'skills', label: 'Skills', singular: 'skill', accent: '#3b82f6', empty: 'No hub skills yet.' },
  { key: 'agents', label: 'Agents', singular: 'agent', accent: '#8b5cf6', empty: 'No hub agents yet.' },
  { key: 'mcp', label: 'MCP Servers', singular: 'MCP server', accent: '#10b981', empty: 'No hub MCP definitions yet.' },
  { key: 'setups', label: 'Setups', singular: 'setup', accent: '#f59e0b', empty: 'No hub setups yet.' },
  { key: 'profiles', label: 'Profiles', singular: 'profile', accent: '#ec4899', empty: 'No hub profiles yet.' },
];

function toneForStatus(status) {
  if (status === 'error' || status === 'fail') return 'error';
  if (status === 'warn') return 'warn';
  if (status === 'ok') return 'ok';
  return 'muted';
}

function trustBadgeItems(badges) {
  const out = [];
  if (!badges || typeof badges !== 'object') return out;
  if (badges.doctor && typeof badges.doctor === 'object') {
    const d = badges.doctor;
    const bits = [];
    const errors = Number(d.errors) || 0;
    const warnings = Number(d.warnings) || 0;
    const infos = Number(d.infos) || 0;
    if (errors) bits.push(`${errors} error${errors === 1 ? '' : 's'}`);
    if (warnings) bits.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
    if (!bits.length && infos) bits.push(`${infos} info`);
    out.push({ text: `doctor: ${bits.length ? bits.join(', ') : 'ok'}`, tone: toneForStatus(d.status), topic: 'doctor' });
  }
  if (badges.security && typeof badges.security === 'object') {
    const s = badges.security;
    const bits = [];
    const high = Number(s.high) || 0;
    const medium = Number(s.medium) || 0;
    const low = Number(s.low) || 0;
    const accepted = Number(s.accepted) || 0;
    if (high) bits.push(`${high} high`);
    if (medium) bits.push(`${medium} medium`);
    if (low) bits.push(`${low} low`);
    if (accepted) bits.push(`${accepted} accepted`);
    out.push({ text: `security: ${bits.length ? bits.join(', ') : 'ok'}`, tone: toneForStatus(s.status), topic: 'security' });
  }
  if (badges.eval && typeof badges.eval === 'object') {
    out.push({
      text: `eval: ${badges.eval.grade || '?'} (${Number(badges.eval.score) || 0})`,
      tone: toneForStatus(badges.eval.status),
      topic: 'eval',
    });
  }
  if (badges.deps && typeof badges.deps === 'object') {
    const d = badges.deps;
    const bits = [];
    const errors = Number(d.errors) || 0;
    const warnings = Number(d.warnings) || 0;
    if (errors) bits.push(`${errors} error${errors === 1 ? '' : 's'}`);
    if (warnings) bits.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
    out.push({ text: `deps: ${bits.length ? bits.join(', ') : 'ok'}`, tone: toneForStatus(d.status), topic: 'deps' });
  }
  if (badges.lock && typeof badges.lock === 'object') {
    const state = typeof badges.lock.state === 'string' ? badges.lock.state : 'missing';
    const tone = state === 'locked' ? 'ok'
      : state === 'invalid' ? 'error'
        : state === 'missing' ? 'muted'
          : 'warn';
    out.push({ text: `lock: ${state}`, tone, topic: 'lock' });
  }
  return out;
}

function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function displaySource(value) {
  return String(value)
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
}

function dashCard(section, item, catalogEntry, options = {}) {
  const inGroup = !!(options && options.inGroup);
  const metadata = catalogEntry && catalogEntry.metadata ? catalogEntry.metadata : { status: DEFAULT_STATUS };
  const badges = catalogEntry && catalogEntry.badges ? catalogEntry.badges : {};
  const status = DISPLAY_STATUSES.includes(metadata.status) ? metadata.status : DEFAULT_STATUS;
  const name = escapeHtml(item.name || '?');
  const desc = item.description ? `<p class="card-desc">${escapeHtml(item.description)}</p>` : '';

  const tags = [];
  const seenTags = new Set();
  const addTag = (raw) => {
    if (typeof raw !== 'string') return;
    const key = raw.trim().toLowerCase();
    if (!key || seenTags.has(key)) return;
    seenTags.add(key);
    tags.push(raw);
  };
  if (Array.isArray(item.tags)) for (const tg of item.tags) addTag(tg);
  if (Array.isArray(metadata.tags)) for (const tg of metadata.tags) addTag(tg);

  const chips = [];
  for (const tg of tags) chips.push(`<span class="chip tag">${escapeHtml(tg)}</span>`);
  if (item.recommendedBy) chips.push(`<span class="chip by">by ${escapeHtml(item.recommendedBy)}</span>`);
  if (metadata.owner) chips.push(`<span class="chip owner">owner: ${escapeHtml(metadata.owner)}</span>`);
  if (metadata.team) chips.push(`<span class="chip team">team: ${escapeHtml(metadata.team)}</span>`);
  if (metadata.collection) chips.push(`<span class="chip collection">collection: ${escapeHtml(metadata.collection)}</span>`);
  if (!inGroup && metadata.source) {
    const sourceLabel = displaySource(metadata.source);
    if (isHttpUrl(metadata.source)) {
      chips.push(`<a class="chip source" href="${escapeHtml(metadata.source)}" target="_blank" rel="noreferrer" title="Source: ${escapeHtml(metadata.source)}">${escapeHtml(sourceLabel)}</a>`);
    } else {
      chips.push(`<span class="chip source" title="Source: ${escapeHtml(metadata.source)}">${escapeHtml(sourceLabel)}</span>`);
    }
  }
  if (section.key === 'mcp' && item.transport) chips.push(`<span class="chip mono">${escapeHtml(item.transport)}</span>`);

  const metaBits = [];
  if ((section.key === 'setups' || section.key === 'profiles') && Array.isArray(item.skills)) metaBits.push(`skills: ${item.skills.length}`);
  if ((section.key === 'setups' || section.key === 'profiles') && Array.isArray(item.agents)) metaBits.push(`agents: ${item.agents.length}`);
  if ((section.key === 'setups' || section.key === 'profiles') && Array.isArray(item.mcp)) metaBits.push(`mcp: ${item.mcp.length}`);
  if (metadata.reviewedBy) metaBits.push(`reviewed by: ${metadata.reviewedBy}`);
  if (metadata.updatedAt) metaBits.push(`updated: ${metadata.updatedAt}`);
  const meta = metaBits.length ? `<p class="card-meta">${escapeHtml(metaBits.join(' · '))}</p>` : '';

  const replacement = metadata.replacement
    ? `<p class="card-meta">Replacement: ${escapeHtml(metadata.replacement)}</p>`
    : '';
  const notes = metadata.notes
    ? `<p class="card-notes">${escapeHtml(metadata.notes)}</p>`
    : '';
  const changelog = metadata.changelog
    ? `<p class="card-notes"><strong>Changelog:</strong> ${escapeHtml(metadata.changelog)}</p>`
    : '';

  const detailKey = `${section.key}/${item.name}`;
  const statusBadge = `<span class="badge status status-${status}">${escapeHtml(status)}</span>`;
  const trust = trustBadgeItems(badges)
    .map((b) => `<button type="button" class="badge ${b.tone} badge-btn" data-detail-key="${escapeHtml(detailKey)}" data-detail-topic="${escapeHtml(b.topic || '')}" title="View details">${escapeHtml(b.text)}</button>`)
    .join('');
  const badgesHtml = `<div class="badges trust">${statusBadge}${trust}</div>`;

  const tagsAttr = tags.map((tg) => encodeURIComponent(tg)).join(' ');
  const search = [
    section.key,
    section.singular,
    item.name,
    item.description,
    ...tags,
    metadata.owner,
    metadata.team,
    metadata.collection,
    metadata.source,
    metadata.notes,
    metadata.changelog,
    metadata.replacement,
    metadata.reviewedBy,
    status,
    item.recommendedBy,
    ...(item.skills || []),
    ...(item.agents || []),
    ...(item.mcp || []),
  ].filter((v) => typeof v === 'string' && v !== '').join(' ').toLowerCase();
  const ownerAttr = typeof metadata.owner === 'string' ? metadata.owner : '';
  const teamAttr = typeof metadata.team === 'string' ? metadata.team : '';
  const collectionAttr = typeof metadata.collection === 'string' ? metadata.collection : '';
  const sourceAttr = typeof metadata.source === 'string' ? metadata.source : '';
  return `<article class="card catalog-card searchable" data-type="${escapeHtml(section.key)}" data-status="${escapeHtml(status)}" data-owner="${escapeHtml(ownerAttr)}" data-team="${escapeHtml(teamAttr)}" data-collection="${escapeHtml(collectionAttr)}" data-source="${escapeHtml(sourceAttr)}" data-tags="${escapeHtml(tagsAttr)}" data-search="${escapeHtml(search)}"><div class="card-top"><div class="card-top-row"><span class="card-kicker">${escapeHtml(section.singular)}</span><button type="button" class="detail-link" data-detail-key="${escapeHtml(detailKey)}" title="View details">Details</button></div><h3>${name}</h3></div>${desc}${badgesHtml}${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}${meta}${replacement}${notes}${changelog}</article>`;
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

function healthBadges(health, hasGitHubSource = false) {
  if (!health || typeof health !== 'object') return '';
  const items = [];
  if (health.doctor) {
    const tone = health.doctor.errors > 0 ? 'error' : health.doctor.warnings > 0 ? 'warn' : 'ok';
    items.push(`<button type="button" class="badge ${tone} badge-btn" data-health-topic="doctor" title="View details">doctor ${escapeHtml(health.doctor.grade)} (${Number(health.doctor.score) || 0})</button>`);
  }
  if (health.security) {
    const high = Number(health.security.high) || 0;
    const medium = Number(health.security.medium) || 0;
    const low = Number(health.security.low) || 0;
    const accepted = Number(health.security.accepted) || 0;
    const tone = high > 0 ? 'error' : medium > 0 ? 'warn' : low > 0 ? 'muted' : 'ok';
    const bits = [];
    if (high) bits.push(`${high} high`);
    if (medium) bits.push(`${medium} medium`);
    if (low) bits.push(`${low} low`);
    if (accepted) bits.push(`${accepted} accepted`);
    const label = (high || medium || low)
      ? `security: ${bits.join(', ')}${(!high && !medium && low) ? ' (advisory)' : ''}`
      : (accepted ? `security: ok (${accepted} accepted)` : 'security: ok');
    items.push(`<button type="button" class="badge ${tone} badge-btn" data-health-topic="security" title="View details">${escapeHtml(label)}</button>`);
  }
  if (health.eval) {
    const avg = Number(health.eval.average) || 0;
    const tone = avg >= 80 ? 'ok' : avg >= 60 ? 'warn' : 'error';
    items.push(`<button type="button" class="badge ${tone} badge-btn" data-health-topic="eval" title="View details">eval avg ${escapeHtml(String(health.eval.average))}</button>`);
  }
  if (health.deps) {
    const tone = health.deps.errors > 0 ? 'error' : health.deps.warnings > 0 ? 'warn' : 'ok';
    items.push(`<button type="button" class="badge ${tone} badge-btn" data-health-topic="deps" title="View details">deps ${health.deps.ok ? 'ok' : 'issues'}</button>`);
  }
  if (health.lock) {
    const lockState = !health.lock.present ? 'missing' : !health.lock.valid ? 'invalid' : health.lock.outdated ? 'outdated' : 'locked';
    const tone = lockState === 'locked' ? 'ok' : lockState === 'invalid' ? 'error' : lockState === 'missing' ? 'muted' : 'warn';
    items.push(`<button type="button" class="badge ${tone} badge-btn" data-health-topic="lock" title="View details">lock ${escapeHtml(lockState)}</button>`);
  }
  if (hasGitHubSource) {
    items.push(`<button type="button" id="updates-check" class="badge muted badge-btn" data-update-check data-update-global title="Check collection release updates (network)">Collection updates: check</button>`);
  }
  return items.length ? `<div class="health-row" aria-label="Trust summary">${items.join('')}</div>` : '';
}

function renderDashboard({ registry, writesEnabled, hubName = '', machine = null }) {
  const counts = registry.counts;
  const catalog = registry.catalog && typeof registry.catalog === 'object' ? registry.catalog : {};
  const catalogItems = catalog.items && typeof catalog.items === 'object' ? catalog.items : {};
  const metadata = catalog.metadata && typeof catalog.metadata === 'object' ? catalog.metadata : null;
  const harnesses = machine && Array.isArray(machine.harnesses) ? machine.harnesses : [];

  const statCards = DASHBOARD_SECTIONS.map((s) => {
    const n = Number(counts[s.key]) || 0;
    return `<a class="stat-card" href="#sec-${s.key}" style="--tone:${s.accent}">
      <span class="stat-label">${escapeHtml(s.label)}</span>
      <span class="stat-value">${n}</span>
      <span class="stat-foot">${n === 1 ? `1 ${escapeHtml(s.singular)}` : `${n} items`}</span>
    </a>`;
  }).join('');

  const tagSet = new Set();
  const ownerSet = new Set();
  const teamSet = new Set();
  const collectionSet = new Set();
  const sourceSet = new Set();
  let hasGitHubSource = false;
  for (const s of DASHBOARD_SECTIONS) {
    const items = Array.isArray(registry.items[s.key]) ? registry.items[s.key] : [];
    for (const item of items) {
      if (item && Array.isArray(item.tags)) {
        for (const tg of item.tags) if (typeof tg === 'string' && tg.trim()) tagSet.add(tg.trim().toLowerCase());
      }
    }
  }
  for (const entry of Object.values(catalogItems)) {
    if (!entry || !entry.metadata || typeof entry.metadata !== 'object') continue;
    if (Array.isArray(entry.metadata.tags)) {
      for (const tg of entry.metadata.tags) if (typeof tg === 'string' && tg.trim()) tagSet.add(tg.trim().toLowerCase());
    }
    if (typeof entry.metadata.owner === 'string' && entry.metadata.owner.trim()) ownerSet.add(entry.metadata.owner.trim());
    if (typeof entry.metadata.team === 'string' && entry.metadata.team.trim()) teamSet.add(entry.metadata.team.trim());
    if (typeof entry.metadata.collection === 'string' && entry.metadata.collection.trim()) collectionSet.add(entry.metadata.collection.trim());
    if (typeof entry.metadata.source === 'string' && entry.metadata.source.trim()) {
      sourceSet.add(entry.metadata.source.trim());
      if (/github\.com[/:]/i.test(entry.metadata.source.trim())) hasGitHubSource = true;
    }
  }
  const allTags = Array.from(tagSet).sort();
  const allOwners = Array.from(ownerSet).sort();
  const allTeams = Array.from(teamSet).sort();
  const allCollections = Array.from(collectionSet).sort((a, b) => a.localeCompare(b));
  const allSources = Array.from(sourceSet).sort((a, b) => a.localeCompare(b));

  const typeOptions = ['<option value="">All types</option>']
    .concat(DASHBOARD_SECTIONS.map((s) => `<option value="${escapeHtml(s.key)}">${escapeHtml(s.label)}</option>`))
    .join('');
  const statusOptions = ['<option value="">All statuses</option>']
    .concat(DISPLAY_STATUSES.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`))
    .join('');
  const tagOptions = ['<option value="">All tags</option>']
    .concat(allTags.map((tg) => `<option value="${escapeHtml(tg)}">${escapeHtml(tg)}</option>`))
    .join('');
  const ownerOptions = ['<option value="">All owners</option>']
    .concat(allOwners.map((owner) => `<option value="${escapeHtml(owner)}">${escapeHtml(owner)}</option>`))
    .join('');
  const teamOptions = ['<option value="">All teams</option>']
    .concat(allTeams.map((team) => `<option value="${escapeHtml(team)}">${escapeHtml(team)}</option>`))
    .join('');
  const collectionOptions = ['<option value="">All collections</option>']
    .concat(allCollections.map((collection) => `<option value="${escapeHtml(collection)}">${escapeHtml(collection)}</option>`))
    .join('');
  const sourceOptions = ['<option value="">All sources</option>']
    .concat(allSources.map((source) => `<option value="${escapeHtml(source)}">${escapeHtml(displaySource(source))}</option>`))
    .join('');

  let metadataNotice = '';
  if (metadata && metadata.status !== 'ok' && metadata.status !== 'missing') {
    metadataNotice = `<div class="notice warn" role="status">catalog.json metadata could not be applied (${escapeHtml(metadata.status)}${metadata.error ? `: ${escapeHtml(metadata.error)}` : ''}). Item statuses are shown as <code>unknown</code> until the file is fixed.</div>`;
  } else if (metadata && Array.isArray(metadata.orphans) && metadata.orphans.length > 0) {
    metadataNotice = `<div class="notice" role="status">${metadata.orphans.length} catalog.json entr${metadata.orphans.length === 1 ? 'y does' : 'ies do'} not match a hub item and ${metadata.orphans.length === 1 ? 'was' : 'were'} ignored.</div>`;
  }

  const filtersHtml = `<section class="filters" aria-label="Catalog filters">
    <div class="filter-field"><label for="filter-type">Type</label><select id="filter-type" class="select">${typeOptions}</select></div>
    <div class="filter-field"><label for="filter-status">Status</label><select id="filter-status" class="select">${statusOptions}</select></div>
    <div class="filter-field"><label for="filter-tag">Tag</label><select id="filter-tag" class="select">${tagOptions}</select></div>
    <div class="filter-field"><label for="filter-owner">Owner</label><select id="filter-owner" class="select">${ownerOptions}</select></div>
    <div class="filter-field"><label for="filter-team">Team</label><select id="filter-team" class="select">${teamOptions}</select></div>
    <div class="filter-field"><label for="filter-collection">Collection</label><select id="filter-collection" class="select">${collectionOptions}</select></div>
    <div class="filter-field"><label for="filter-source">Source</label><select id="filter-source" class="select">${sourceOptions}</select></div>
    <button type="button" id="filters-clear" class="clear-btn">Clear</button>
    <span id="filter-summary" class="filter-summary" aria-live="polite"></span>
  </section>`;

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
    const decorated = items.map((it) => {
      const catalogEntry = catalogItems[`${s.key}/${it.name}`] || null;
      const meta = catalogEntry && catalogEntry.metadata ? catalogEntry.metadata : { status: DEFAULT_STATUS };
      const collection = typeof meta.collection === 'string' && meta.collection.trim() ? meta.collection.trim() : '';
      const source = typeof meta.source === 'string' && meta.source.trim() ? meta.source.trim() : '';
      const groupKey = collection
        ? `collection:${collection.toLowerCase()}`
        : source
          ? `source:${source.toLowerCase()}`
          : 'ungrouped';
      const groupLabel = collection || (source ? displaySource(source) : 'Ungrouped');
      return { it, catalogEntry, collection, source, groupKey, groupLabel };
    });
    const hasGroups = decorated.some((d) => d.collection || d.source);
    let bodyHtml;
    if (!hasGroups) {
      const cards = decorated.map((d) => dashCard(s, d.it, d.catalogEntry)).join('');
      bodyHtml = items.length ? `<div class="grid">${cards}</div>` : `<div class="empty">${escapeHtml(s.empty)}</div>`;
    } else {
      const groups = new Map();
      for (const d of decorated) {
        if (!groups.has(d.groupKey)) {
          groups.set(d.groupKey, {
            label: d.groupLabel,
            ungrouped: d.groupKey === 'ungrouped',
            sources: new Set(),
            items: [],
          });
        }
        const group = groups.get(d.groupKey);
        if (d.source) group.sources.add(d.source);
        group.items.push(d);
      }
      const ordered = Array.from(groups.values()).sort((a, b) => {
        if (a.ungrouped !== b.ungrouped) return a.ungrouped ? 1 : -1;
        return a.label.localeCompare(b.label);
      });
      bodyHtml = ordered.map((group) => {
        const sourcesHtml = Array.from(group.sources).sort((a, b) => a.localeCompare(b)).map((source) => {
          const label = displaySource(source);
          if (isHttpUrl(source)) {
            return `<a class="group-source" href="${escapeHtml(source)}" target="_blank" rel="noreferrer" title="${escapeHtml(source)}">${escapeHtml(label)}</a>`;
          }
          return `<span class="group-source" title="${escapeHtml(source)}">${escapeHtml(label)}</span>`;
        }).join('');
        const cards = group.items.map((d) => dashCard(s, d.it, d.catalogEntry, { inGroup: true })).join('');
        const githubSource = Array.from(group.sources).find((src) => /github\.com[/:]/i.test(src)) || null;
        const groupUpdateHtml = githubSource
          ? `<button type="button" class="badge muted badge-btn update-group-btn" data-update-check data-update-source="${escapeHtml(githubSource)}" title="Check latest GitHub release/tag">Check updates</button><span class="group-update-status" data-update-status data-update-source="${escapeHtml(githubSource)}" aria-live="polite"></span>`
          : '';
        return `<div class="group" data-group="${escapeHtml(group.label)}">
          <div class="group-head">
            <div class="group-title"><h3>${escapeHtml(group.label)}</h3>${sourcesHtml}</div>
            <div class="group-actions">${groupUpdateHtml}<span class="count">${group.items.length} item${group.items.length === 1 ? '' : 's'}</span></div>
          </div>
          <div class="grid">${cards}</div>
        </div>`;
      }).join('');
    }
    return `<section class="section" id="sec-${s.key}" data-section="${s.key}">
      <div class="section-head">
        <div class="section-title"><span class="tone-dot" style="background:${s.accent}"></span><h2>${escapeHtml(s.label)}</h2></div>
        <span class="count">${items.length} item${items.length === 1 ? '' : 's'}</span>
      </div>
      ${bodyHtml}
    </section>`;
  }).join('');

  const navItems = [
    { id: 'top', label: 'Overview', count: null },
    { id: 'badge-guide', label: 'Info', count: null },
    ...(harnesses.length ? [{ id: 'sec-machine', label: 'This machine', count: harnesses.length }] : []),
    ...DASHBOARD_SECTIONS.map((s) => ({ id: `sec-${s.key}`, label: s.label, count: Number(counts[s.key]) || 0 })),
  ];
  const sidebarNavHtml = navItems.map((item) => `<a class="side-link${item.id === 'top' ? ' active' : ''}" href="#${item.id}" data-nav="${item.id}"><span>${escapeHtml(item.label)}</span>${item.count === null ? '' : `<span class="side-count">${item.count}</span>`}</a>`).join('\n      ');

  const writesLabel = writesEnabled ? 'enabled' : 'disabled';
  const hubLabel = hubName ? hubName : 'hub';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>wisehub · Registry dashboard</title>
<style>
:root{color-scheme:light dark;--bg:#f3f5fb;--surface:#ffffff;--surface-2:#f8fafc;--border:#e2e8f0;--text:#0f172a;--muted:#64748b;--accent:#2563eb;--accent-2:#7c3aed;--ok:#047857;--ok-bg:#ecfdf5;--ok-border:#a7f3d0;--warn:#b45309;--warn-bg:#fffbeb;--warn-border:#fde68a;--err:#b91c1c;--err-bg:#fef2f2;--err-border:#fecaca;--muted-bg:#f1f5f9;--muted-border:#cbd5e1;--shadow:0 1px 2px rgba(15,23,42,.04),0 16px 40px -24px rgba(15,23,42,.25);--radius:16px}
@media (prefers-color-scheme: dark){:root{--bg:#0b1120;--surface:#111827;--surface-2:#0f172a;--border:#1f2937;--text:#e5e7eb;--muted:#94a3b8;--accent:#60a5fa;--accent-2:#a78bfa;--ok:#34d399;--ok-bg:rgba(16,185,129,.12);--ok-border:rgba(52,211,153,.35);--warn:#fbbf24;--warn-bg:rgba(245,158,11,.12);--warn-border:rgba(251,191,36,.35);--err:#f87171;--err-bg:rgba(239,68,68,.12);--err-border:rgba(248,113,113,.35);--muted-bg:#1e293b;--muted-border:#334155;--shadow:0 1px 2px rgba(0,0,0,.3),0 18px 50px -24px rgba(0,0,0,.6)}}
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
.hub-note{margin:10px 0 14px;font-size:12.5px;color:var(--muted)}
.health-row{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.info-panel{margin:0 0 16px;padding:12px 16px;background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,.03);scroll-margin-top:78px}
.info-panel summary{cursor:pointer;font-size:13.5px;font-weight:700;letter-spacing:-.01em}
.info-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-top:12px}
.info-item{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);font-size:12.5px;line-height:1.45;color:var(--muted)}
.info-item .badge{align-self:flex-start}
.info-item strong{color:var(--text)}
.group-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.group-update-status:empty{display:none}
.group-update-status{overflow-wrap:anywhere}
.update-group-btn:disabled,.badge-btn:disabled{opacity:.6;cursor:default}
.notice{margin:0 0 14px;padding:10px 13px;border-radius:12px;border:1px solid var(--border);background:var(--surface);color:var(--muted);font-size:12.5px}
.notice.warn{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-border)}
.filters{display:flex;align-items:flex-end;flex-wrap:wrap;gap:10px;margin:16px 0 8px;padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,.03)}
.filter-field{display:flex;flex-direction:column;gap:3px;min-width:120px;flex:1 1 130px}
.filter-field label{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.select{padding:7px 9px;border-radius:9px;border:1px solid var(--border);background:var(--surface);color:var(--text);font:inherit;font-size:12.5px}
.clear-btn{cursor:pointer;padding:8px 12px;border-radius:9px;border:1px solid var(--border);background:var(--muted-bg);color:var(--text);font:inherit;font-size:12.5px;font-weight:600}
.clear-btn:hover{border-color:var(--accent)}
.filter-summary{margin-left:auto;align-self:center;color:var(--muted);font-size:12px}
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
.card-notes{margin:6px 0 0;color:var(--muted);font-size:12px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap}
.chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:var(--muted-bg);border:1px solid transparent;font-size:11.5px;font-weight:550;color:var(--text)}
.chip.tag{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent)}
.chip.by{color:var(--muted)}
.chip.owner{color:var(--accent)}
.chip.team{color:var(--muted)}
.chip.collection{color:var(--accent-2);background:color-mix(in srgb,var(--accent-2) 12%,transparent)}
.chip.source{color:var(--muted);overflow-wrap:anywhere}
a.chip.source{text-decoration:underline;text-underline-offset:2px}
a.chip.source:hover{border-color:var(--accent);color:var(--accent)}
.chip.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px}
.group{margin:0 0 24px}
.group-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:4px 0 10px;padding-bottom:8px;border-bottom:1px solid var(--border)}
.group-title{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.group-title h3{margin:0;font-size:14.5px;font-weight:700;letter-spacing:-.01em}
.group-source{font-size:12px;color:var(--accent);text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
.chip.mcp{background:var(--ok-bg);color:var(--ok);border-color:var(--ok-border)}
.badges{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0 8px}
.badge{font-size:11px;font-weight:650;padding:2px 8px;border-radius:999px;border:1px solid var(--border);background:var(--muted-bg);color:var(--muted)}
.badge.ok{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.badge.warn{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-border)}
.badge.error{color:var(--err);background:var(--err-bg);border-color:var(--err-border)}
.badge.muted{color:var(--muted)}
a.badge-link{text-decoration:none;border-style:dashed}
a.badge-link:hover{border-color:var(--accent);color:var(--accent)}
.badge.status-approved{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.badge.status-draft{color:var(--muted)}
.badge.status-deprecated{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-border)}
.badge.status-quarantined{color:var(--err);background:var(--err-bg);border-color:var(--err-border)}
.badge.status-unknown{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-border);border-style:dashed}
.badges.trust{margin:4px 0 8px}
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
@media (max-width:640px){.shell{padding:20px 14px 40px}.grid{grid-template-columns:1fr}.hero{align-items:stretch}.search-wrap{max-width:none}.filter-summary{margin-left:0}}
/* Full-page control panel layout */
.app{display:grid;grid-template-columns:252px minmax(0,1fr);min-height:100vh}
.sidebar{position:sticky;top:0;height:100vh;overflow:auto;background:#0f172a;color:#e2e8f0;border-right:1px solid #1e293b;padding:22px 14px 18px;display:flex;flex-direction:column;gap:22px}
.sidebar .brand{align-items:center;gap:11px}
.sidebar .brand-title{color:#f8fafc;font-size:16px}
.sidebar .brand-sub{color:#94a3b8;line-height:1.4}
.sidebar .brand-mark{width:38px;height:38px;flex:0 0 38px;border-radius:11px;box-shadow:0 8px 20px -10px rgba(96,165,250,.7)}
.sidebar-nav{display:flex;flex-direction:column;gap:3px;margin-top:4px}
.side-nav-label{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.09em;color:#64748b;padding:0 10px 5px}
.side-link{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:9px;color:#cbd5e1;font-size:13px;font-weight:550;border:1px solid transparent;transition:background-color .12s ease,color .12s ease,border-color .12s ease}
.side-link:hover{color:#f8fafc;background:rgba(148,163,184,.12)}
.side-link.active{color:#f8fafc;background:rgba(96,165,250,.16);border-color:rgba(96,165,250,.28)}
.side-link:focus-visible{outline:2px solid #93c5fd;outline-offset:2px;border-radius:8px}
.side-count{font-size:11px;font-weight:650;color:#cbd5e1;background:rgba(148,163,184,.14);padding:1px 7px;border-radius:999px;font-variant-numeric:tabular-nums}
.side-link.active .side-count{color:#dbeafe;background:rgba(96,165,250,.24)}
.sidebar-footer{margin-top:auto;padding-top:16px;border-top:1px solid rgba(148,163,184,.18);display:flex;flex-direction:column;gap:6px}
.sidebar-footer .side-link{font-size:12.5px;padding:6px 10px}
.sidebar-footer .status-pill{background:rgba(148,163,184,.1);border-color:rgba(148,163,184,.22);color:#cbd5e1;margin-top:6px;justify-content:center}
.sidebar-footer .status-pill.on{color:#6ee7b7;background:rgba(16,185,129,.14);border-color:rgba(52,211,153,.32)}
.sidebar-footer .status-pill .dot{background:#94a3b8}
.sidebar-footer .status-pill.on .dot{background:#34d399;box-shadow:0 0 0 3px rgba(16,185,129,.16)}
.side-version{font-size:11px;color:#64748b;padding:4px 10px 0}
.main{min-width:0;display:flex;flex-direction:column}
.topbar{position:sticky;top:0;z-index:30;margin-bottom:0;padding:14px 28px;background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:blur(12px);border-bottom:1px solid var(--border)}
.topbar-title{display:flex;align-items:baseline;gap:8px;min-width:0}
.topbar-crumb{font-size:14px;font-weight:700;letter-spacing:-.01em}
.topbar-hub{font-size:12.5px;color:var(--muted);overflow-wrap:anywhere}
.topbar-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;flex:1 1 300px}
.topbar .search-wrap{flex:1 1 240px;max-width:420px;min-width:180px}
.content{flex:1;width:100%;padding:24px 28px 52px}
.content .hero{margin-bottom:18px}
.content .hero h1{font-size:clamp(24px,2.6vw,32px)}
.hero{scroll-margin-top:78px}
.section{scroll-margin-top:78px}
#top{scroll-margin-top:78px}
.stats{grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:14px}
.stat-card{padding:17px 18px 15px}
.stat-value{font-size:34px}
.hub-note{margin:8px 0 12px}
.filters{padding:14px 16px;border-radius:14px}
.filter-field{min-width:120px;flex:1 1 132px}
.grid{grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;min-width:0}
.card{padding:16px 16px;min-width:0}
.group{margin:0 0 28px}
.group-head{background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:10px 14px;margin:0 0 12px}
.group-title h3{font-size:14px}
.api-panel{margin-top:36px}
@media (max-width:960px){
  .app{display:block}
  .sidebar{position:static;height:auto;overflow:visible;padding:12px 16px;flex-direction:row;align-items:center;flex-wrap:wrap;gap:10px 14px;border-right:0;border-bottom:1px solid #1e293b}
  .sidebar .brand-sub{display:none}
  .sidebar-nav{flex-direction:row;align-items:center;gap:4px;margin:0;order:3;flex:1 1 100%;max-width:100%;overflow-x:auto;padding-bottom:2px;scrollbar-width:none}
  .sidebar-nav::-webkit-scrollbar{display:none}
  .side-nav-label{display:none}
  .side-link{padding:7px 10px;white-space:nowrap;font-size:12.5px}
  .sidebar-footer{display:none}
  .topbar{position:static;padding:14px 18px}
  .content{padding:18px 18px 42px}
  .hero,.section,#top{scroll-margin-top:24px}
}
@media (max-width:640px){
  .topbar-actions{flex:1 1 100%}
  .topbar .search-wrap{max-width:none}
  .content{padding:16px 14px 36px;overflow-x:clip}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .stat-card:last-child{grid-column:span 2}
  .filters{align-items:stretch}
  .filter-field{min-width:0;flex:1 1 calc(50% - 10px)}
  #filter-summary{flex-basis:100%;margin-left:0}
  .grid{grid-template-columns:minmax(0,1fr)}
  .card,.group,.section{min-width:0}
  .group-head{align-items:flex-start}
}
.badge-btn{font-family:inherit;line-height:inherit;cursor:pointer;transition:border-color .12s ease,transform .12s ease}
.badge-btn:hover{border-color:var(--accent);transform:translateY(-1px)}
.card-top-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.detail-link{border:0;background:transparent;padding:0;color:var(--muted);font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.detail-link:hover{color:var(--accent)}
.detail-dialog{width:min(920px,calc(100vw - 28px));max-height:86vh;margin:auto;padding:0;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);box-shadow:0 24px 70px -18px rgba(15,23,42,.45);overflow:hidden}
.detail-dialog[open]{display:flex;flex-direction:column}
.detail-dialog::backdrop{background:rgba(15,23,42,.58);backdrop-filter:blur(2px)}
.detail-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border);flex:0 0 auto}
.detail-head h2{margin:0;font-size:17px;line-height:1.25;letter-spacing:-.015em;overflow-wrap:anywhere}
.detail-sub{margin-top:3px;color:var(--muted);font-size:12px}
.detail-close{flex:0 0 auto;width:32px;height:32px;border-radius:9px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);font-size:18px;line-height:1;cursor:pointer}
.detail-close:hover{border-color:var(--accent)}
.detail-body{padding:16px 20px 22px;overflow:auto;display:flex;flex-direction:column;gap:16px}
.detail-help{display:flex;flex-direction:column;gap:4px;padding:11px 13px;border:1px solid var(--border);border-radius:12px;background:var(--surface-2);color:var(--muted);font-size:12.5px;line-height:1.5}
.detail-help p{margin:0}
.detail-summary{display:flex;flex-wrap:wrap;gap:6px}
.detail-section{display:flex;flex-direction:column;gap:8px}
.detail-section h3{margin:0;font-size:13.5px;font-weight:700;letter-spacing:-.01em;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.detail-section h3 .count{font-weight:600}
.detail-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.detail-list li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;align-items:start;padding:9px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);font-size:12.5px;line-height:1.45}
.detail-list .sev{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:2px 7px;border-radius:999px;border:1px solid var(--border);white-space:nowrap}
.sev.high,.sev.error{color:var(--err);background:var(--err-bg);border-color:var(--err-border)}
.sev.medium,.sev.warn{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-border)}
.sev.low,.sev.info{color:var(--muted);background:var(--muted-bg)}
.sev.ok{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.detail-msg{min-width:0;overflow-wrap:anywhere}
.detail-location{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;color:var(--muted);margin-bottom:2px}
.detail-code{display:inline-block;margin-top:3px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;color:var(--muted);overflow-wrap:anywhere}
.detail-empty{margin:0;padding:10px 12px;border:1px dashed var(--border);border-radius:10px;color:var(--muted);font-size:12.5px;background:var(--surface-2)}
.detail-more summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--accent);padding:4px 0}
.detail-more .detail-list{margin-top:6px}
.detail-kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin:0;font-size:12.5px}
.detail-kv dt{color:var(--muted)}
.detail-kv dd{margin:0;overflow-wrap:anywhere}
@media (max-width:640px){.detail-head{padding:14px 15px}.detail-body{padding:14px 15px 18px}.detail-dialog{width:calc(100vw - 18px);max-height:90vh}.detail-list li{grid-template-columns:1fr;gap:4px}}
</style>
</head>
<body>
<div class="app">
  <aside class="sidebar" aria-label="Dashboard navigation">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="18" r="2.2"/><circle cx="19" cy="18" r="2.2"/><path d="M12 7.2 6.4 16M12 7.2 17.6 16M7.2 18h9.6"/></svg>
      </div>
      <div>
        <div class="brand-title">wisehub</div>
        <div class="brand-sub">Registry dashboard · hub: ${escapeHtml(hubLabel)}</div>
      </div>
    </div>
    <nav class="sidebar-nav" aria-label="Catalog sections">
      <span class="side-nav-label">Catalog</span>
      ${sidebarNavHtml}
    </nav>
    <div class="sidebar-footer">
      <span class="side-nav-label">Registry</span>
      <a class="side-link" href="/machines"><span>Machines</span></a>
      <a class="side-link" href="/"><span>Catalog portal</span></a>
      <a class="side-link" href="/api/v1/catalog"><span>JSON API</span></a>
      <a class="side-link" href="/api/v1/search"><span>Search API</span></a>
      <span class="status-pill ${writesEnabled ? 'on' : ''}"><span class="dot"></span>Writes: ${writesLabel}</span>
      <span class="side-version">wisehub ${escapeHtml(registry.generator.version)} · localhost</span>
    </div>
  </aside>

  <div class="main">
    <header class="topbar">
      <div class="topbar-title">
        <span class="topbar-crumb">Registry dashboard</span>
        <span class="topbar-hub">hub: ${escapeHtml(hubLabel)}</span>
      </div>
      <div class="topbar-actions">
        <div class="search-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input id="q" class="search-input" type="search" placeholder="Search catalog…" aria-label="Search catalog" autocomplete="off">
        </div>
      </div>
    </header>

    <div class="content">
      <section class="hero" id="top">
        <div>
          <h1>Your AI development environment, at a glance.</h1>
          <p class="hero-sub">Generated <strong>${escapeHtml(registry.generatedAt)}</strong> by <strong>${escapeHtml(registry.generator.name)} ${escapeHtml(registry.generator.version)}</strong> · schema v${Number(registry.schemaVersion) || 1}</p>
        </div>
      </section>

      <section class="stats" aria-label="Hub catalog counts">${statCards}</section>
      <p class="hub-note">Hub catalog counts reflect definitions stored in this hub. Harness-configured MCP servers on this computer appear under <a href="#sec-machine" style="text-decoration:underline">This machine</a>.</p>
      ${healthBadges(catalog.health, hasGitHubSource)}
      <details class="info-panel" id="badge-guide" open>
        <summary>Info — what do the badges mean?</summary>
        <div class="info-grid">
          <div class="info-item"><span class="badge status status-approved">approved</span><span><strong>Catalog status.</strong> Approved item; alternatives are <code>draft</code>, <code>deprecated</code>, <code>quarantined</code> (from <code>catalog.json</code>; default is approved).</span></div>
          <div class="info-item"><span class="badge status status-unknown">unknown</span><span><strong>Status unknown.</strong> <code>catalog.json</code> could not be read or is invalid, so no item status can be trusted (quarantines included). Fix the file; until then nothing is treated as approved by default.</span></div>
          <div class="info-item"><span class="badge ok">doctor: ok</span><span><strong>Static health.</strong> No errors or warnings; informational findings are advisory.</span></div>
          <div class="info-item"><span class="badge ok">security: ok</span><span><strong>Static heuristic scan.</strong> No risky pattern found; high/medium/low counts, low-only is advisory. Findings accepted in <code>catalog.json</code> (<code>acceptedFindings</code>) are listed but not counted.</span></div>
          <div class="info-item"><span class="badge ok">eval: A (95)</span><span><strong>Offline quality score</strong> 0-100 (A-F): metadata, structure, documentation, safety, clarity.</span></div>
          <div class="info-item"><span class="badge ok">deps: ok</span><span><strong>Dependency check.</strong> No missing hub refs, cycles, or invalid <code>deps.json</code>.</span></div>
          <div class="info-item"><span class="badge muted">lock: missing</span><span><strong>Lock state.</strong> No <code>hub.lock.json</code> yet; not a skill error. <code>wisehub lock --apply</code> pins versions/hashes; states: locked, changed, unlocked, invalid.</span></div>
          <div class="info-item"><span class="badge muted">Details</span><span><strong>Details dialog.</strong> Opens per-item issue details and explanations.</span></div>
          <div class="info-item"><span class="badge warn">Collection updates: N available</span><span><strong>GitHub collection check.</strong> Runs automatically when the dashboard opens (and on Recheck): outdated, current, unknown, no-release, or error. Apply from CLI with <code>wisehub collection update "&lt;name&gt;" --apply</code> (preview without --apply).</span></div>
        </div>
      </details>
      ${metadataNotice}
      ${filtersHtml}

      ${machineHtml}

      <main id="catalog">${sectionsHtml}</main>
      <p id="no-results" class="empty hidden">No matching items. Try a different search or filter.</p>

      <section class="api-panel" aria-label="API endpoints">
        <h2>API &amp; quick links</h2>
        <div class="api-grid">
          <a class="api-card" href="/api/v1/health"><strong>Health</strong><span>Server status &amp; version</span><code>GET /api/v1/health</code></a>
          <a class="api-card" href="/api/v1/catalog"><strong>Catalog</strong><span>Registry document (live)</span><code>GET /api/v1/catalog</code></a>
          <a class="api-card" href="/api/v1/search"><strong>Search</strong><span>Filter by q, type, tag, owner, team, collection, source, status</span><code>GET /api/v1/search?...</code></a>
          <a class="api-card" href="/api/v1/audit"><strong>Audit log</strong><span>Local publish audit trail</span><code>GET /api/v1/audit</code></a>
          <a class="api-card" href="/api/v1/issues"><strong>Issue details</strong><span>Per-item doctor/security/deps/eval/lock details</span><code>GET /api/v1/issues</code></a>
          <a class="api-card" href="/api/v1/updates"><strong>Collection updates</strong><span>Latest GitHub release/tag vs local version (network)</span><code>GET /api/v1/updates</code></a>
          <a class="api-card" href="/"><strong>Catalog portal</strong><span>Static searchable catalog</span><code>GET /</code></a>
          <div class="api-card"><strong>Item lookup</strong><span>One skill, agent, MCP, setup or profile</span><code>GET /api/v1/items/&lt;type&gt;/&lt;name&gt;</code></div>
        </div>
        <p class="api-note">${writesEnabled
          ? 'Write API is enabled for token-authenticated setup/profile publishing on localhost.'
          : 'Read-only server on 127.0.0.1. Publishing stays Git/GitHub PR based; writes are disabled.'}</p>
      </section>

      <footer class="footer">
        <span>wisehub ${escapeHtml(registry.generator.version)} · localhost only</span>
        <span>No secrets are shown on this page — names and counts only.</span>
      </footer>
    </div>
  </div>
</div>
<dialog id="detail-dialog" class="detail-dialog" aria-labelledby="detail-title">
  <div class="detail-head">
    <div>
      <h2 id="detail-title">Details</h2>
      <div id="detail-sub" class="detail-sub"></div>
    </div>
    <button type="button" id="detail-close" class="detail-close" aria-label="Close details">×</button>
  </div>
  <div id="detail-body" class="detail-body"></div>
</dialog>
<script>
(function () {
  var input = document.getElementById('q');
  var statusSel = document.getElementById('filter-status');
  var typeSel = document.getElementById('filter-type');
  var tagSel = document.getElementById('filter-tag');
  var ownerSel = document.getElementById('filter-owner');
  var teamSel = document.getElementById('filter-team');
  var collectionSel = document.getElementById('filter-collection');
  var sourceSel = document.getElementById('filter-source');
  var clearBtn = document.getElementById('filters-clear');
  var summary = document.getElementById('filter-summary');
  var none = document.getElementById('no-results');
  var catalogCards = Array.prototype.slice.call(document.querySelectorAll('.catalog-card'));
  var harnessCards = Array.prototype.slice.call(document.querySelectorAll('.harness-card'));
  var groups = Array.prototype.slice.call(document.querySelectorAll('.group'));
  var sections = Array.prototype.slice.call(document.querySelectorAll('section.section'));
  function decodeTag(token) {
    try { return decodeURIComponent(token); } catch (e) { return token; }
  }
  function apply() {
    var q = input ? input.value.trim().toLowerCase() : '';
    var terms = q ? q.split(/\\s+/).filter(Boolean) : [];
    var status = statusSel ? statusSel.value : '';
    var type = typeSel ? typeSel.value : '';
    var tag = tagSel ? tagSel.value : '';
    var owner = ownerSel ? ownerSel.value : '';
    var team = teamSel ? teamSel.value : '';
    var collection = collectionSel ? collectionSel.value : '';
    var source = sourceSel ? sourceSel.value : '';
    var active = !!(q || status || type || tag || owner || team || collection || source);
    catalogCards.forEach(function (card) {
      var hay = (card.getAttribute('data-search') || '').toLowerCase();
      var matchQ = terms.every(function (term) { return hay.indexOf(term) !== -1; });
      var matchStatus = !status || card.getAttribute('data-status') === status;
      var matchType = !type || card.getAttribute('data-type') === type;
      var tags = (card.getAttribute('data-tags') || '').split(' ').filter(Boolean).map(decodeTag);
      var matchTag = !tag || tags.indexOf(tag) !== -1;
      var matchOwner = !owner || (card.getAttribute('data-owner') || '') === owner;
      var matchTeam = !team || (card.getAttribute('data-team') || '') === team;
      var matchCollection = !collection || (card.getAttribute('data-collection') || '').toLowerCase() === collection.toLowerCase();
      var matchSource = !source || (card.getAttribute('data-source') || '').toLowerCase() === source.toLowerCase();
      card.classList.toggle('hidden', !(matchQ && matchStatus && matchType && matchTag && matchOwner && matchTeam && matchCollection && matchSource));
    });
    groups.forEach(function (group) {
      group.classList.toggle('hidden', group.querySelectorAll('.catalog-card:not(.hidden)').length === 0);
    });
    harnessCards.forEach(function (card) {
      var hay = (card.getAttribute('data-search') || '').toLowerCase();
      var matchQ = terms.every(function (term) { return hay.indexOf(term) !== -1; });
      card.classList.toggle('hidden', !matchQ);
    });
    var visibleCatalog = 0;
    sections.forEach(function (sec) {
      if (sec.id === 'sec-machine') {
        var harnessVisible = sec.querySelectorAll('.harness-card:not(.hidden)').length;
        sec.classList.toggle('hidden', !!(q && harnessVisible === 0));
        return;
      }
      var allCards = sec.querySelectorAll('.catalog-card');
      if (allCards.length === 0) return;
      var visible = sec.querySelectorAll('.catalog-card:not(.hidden)').length;
      sec.classList.toggle('hidden', visible === 0);
      visibleCatalog += visible;
    });
    var harnessVisibleTotal = harnessCards.filter(function (c) { return !c.classList.contains('hidden'); }).length;
    if (summary) {
      summary.textContent = active
        ? visibleCatalog + ' of ' + catalogCards.length + ' catalog items shown'
        : catalogCards.length + ' catalog items';
    }
    if (none) none.classList.toggle('hidden', !(active && visibleCatalog === 0 && harnessVisibleTotal === 0));
  }
  var detailDialog = document.getElementById('detail-dialog');
  var detailTitle = document.getElementById('detail-title');
  var detailSub = document.getElementById('detail-sub');
  var detailBody = document.getElementById('detail-body');
  var detailClose = document.getElementById('detail-close');
  var issueCache = null;
  var issueLoading = null;
  var SEV_LABELS = { error: 'error', high: 'high', warn: 'warning', medium: 'medium', info: 'info', low: 'low' };
  var SEV_RANK = { error: 0, high: 0, warn: 1, medium: 1, info: 2, low: 2 };
  var DETAIL_HELP = {
    doctor: {
      en: 'Static hub health check: missing metadata, broken file references, duplicate content, unused files, and setup/agent/MCP definition problems. Warnings and infos are advisory; errors fail doctor --strict.',
      tr: 'Statik hub sağlık denetimi: eksik metadata, kırık dosya referansları, kopya içerik, kullanılmayan dosyalar ve setup/agent/MCP tanım sorunları. Uyarı ve bilgiler tavsiyedir; hatalar doctor --strict çalıştırmasını başarısız yapar.'
    },
    security: {
      en: 'Static heuristic scan for risky patterns: destructive commands, prompt injection, credential access, hardcoded secrets, and suspicious URLs. Secret values are redacted; findings are advisory, not a security guarantee.',
      tr: "Riskli desenler için statik sezgisel tarama: yıkıcı komutlar, prompt injection, kimlik bilgisi erişimi, sabit kodlanmış secret'lar ve şüpheli URL'ler. Secret değerleri maskelenir; bulgular tavsiyedir, güvenlik garantisi değildir."
    },
    deps: {
      en: 'Dependency declarations from skills/<name>/deps.json: missing hub references, cycles, PATH commands, and required env variable names. Env values are never shown.',
      tr: 'skills/<ad>/deps.json bağımlılık bildirimleri: eksik hub başvuruları, döngüler, PATH komutları ve gerekli env değişkeni adları. Env değerleri asla gösterilmez.'
    },
    eval: {
      en: 'Offline static quality rubric (0-100, A-F): metadata, structure, documentation, safety, and clarity. It is a heuristic score, not a quality guarantee.',
      tr: 'Çevrimdışı statik kalite rubriği (0-100, A-F): metadata, yapı, dokümantasyon, güvenlik ve netlik. Sezgisel bir puandır, kalite garantisi değildir.'
    },
    lock: {
      en: 'Compares skill versions and content hashes with hub.lock.json. missing = no lockfile; changed = content differs from lock; unlocked = skill has no lock entry.',
      tr: "Skill sürümleri ve içerik hash'lerini hub.lock.json ile karşılaştırır. missing = lock dosyası yok; changed = içerik lock'tan farklı; unlocked = skill'in lock kaydı yok."
    }
  };
  var HEALTH_TITLES = {
    doctor: 'Doctor details',
    security: 'Security findings',
    eval: 'Eval summary',
    deps: 'Dependency details',
    lock: 'Lock status'
  };
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  var updateButtons = Array.prototype.slice.call(document.querySelectorAll('[data-update-check]'));
  var updateStatusEls = Array.prototype.slice.call(document.querySelectorAll('[data-update-status]'));
  var globalUpdateBtn = document.getElementById('updates-check');
  function updateTone(status) {
    if (status === 'outdated') return 'warn';
    if (status === 'error') return 'error';
    if (status === 'current') return 'ok';
    return 'muted';
  }
  function updateBadgeText(src) {
    var status = String(src.status || 'unknown');
    if (status === 'outdated') {
      return 'update available: ' + (src.localVersion || '?') + ' -> ' + (src.latestTag || src.latestVersion || '?');
    }
    if (status === 'current') return 'up to date: ' + (src.latestTag || src.latestVersion || '?');
    if (status === 'unknown') return 'latest ' + (src.latestTag || src.latestVersion || '?') + ' - local version unknown';
    if (status === 'no-release') return 'no releases or tags';
    if (status === 'error') return 'check failed: ' + (src.error || 'error');
    return status;
  }
  function updateTitleText(src) {
    var bits = [];
    if (src.releaseName) bits.push(String(src.releaseName));
    if (src.publishedAt) bits.push(String(src.publishedAt).slice(0, 10));
    if (src.source) bits.push(String(src.source));
    return bits.join(' - ');
  }
  function applyUpdateResults(data) {
    var sources = data && Array.isArray(data.sources) ? data.sources : [];
    var bySource = {};
    sources.forEach(function (src) {
      if (src && typeof src.source === 'string') bySource[src.source] = src;
    });
    updateStatusEls.forEach(function (node) {
      var source = node.getAttribute('data-update-source') || '';
      var src = bySource[source];
      if (!src) return;
      var status = String(src.status || 'unknown');
      node.className = 'badge group-update-status ' + updateTone(status);
      node.textContent = updateBadgeText(src);
      var titleText = updateTitleText(src);
      if (status === 'outdated') {
        titleText += (titleText ? ' - ' : '') + 'Apply: wisehub collection update "' + (src.name || src.collection || src.repo || '') + '" --apply';
      }
      node.title = titleText;
    });
    updateButtons.forEach(function (btn) {
      if (!btn.hasAttribute('data-update-global')) btn.textContent = 'Recheck';
    });
    if (globalUpdateBtn) {
      var summary = data && data.summary && typeof data.summary === 'object' ? data.summary : {};
      var outdated = Number(summary.sourcesOutdated) || 0;
      var errors = Number(summary.sourceErrors) || 0;
      var checked = Number(summary.sourcesChecked) || 0;
      var tone = outdated > 0 ? 'warn' : errors > 0 ? 'error' : checked > 0 ? 'ok' : 'muted';
      globalUpdateBtn.className = 'badge ' + tone + ' badge-btn';
      globalUpdateBtn.textContent = outdated > 0
        ? 'Collection updates: ' + outdated + ' available'
        : errors > 0
          ? 'Collection updates: ' + errors + ' error' + (errors === 1 ? '' : 's')
          : checked > 0 ? 'Collection updates: ok' : 'Collection updates: none';
      globalUpdateBtn.title = checked + ' source(s) checked';
    }
  }
  function checkCollectionUpdates() {
    if (!updateButtons.length && !updateStatusEls.length) return;
    updateButtons.forEach(function (btn) { btn.disabled = true; });
    if (globalUpdateBtn) globalUpdateBtn.textContent = 'Collection updates: checking...';
    fetch('/api/v1/updates', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('http-' + res.status);
      return res.json();
    }).then(function (data) {
      applyUpdateResults(data);
      updateButtons.forEach(function (btn) { btn.disabled = false; });
    }).catch(function () {
      updateStatusEls.forEach(function (node) {
        node.className = 'badge group-update-status error';
        node.textContent = 'check failed';
      });
      if (globalUpdateBtn) {
        globalUpdateBtn.className = 'badge error badge-btn';
        globalUpdateBtn.textContent = 'Collection updates: failed';
      }
      updateButtons.forEach(function (btn) { btn.disabled = false; });
    });
  }
  updateButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { checkCollectionUpdates(); });
  });
  window.setTimeout(function () { checkCollectionUpdates(); }, 50);
  function appendHelp(parent, topic) {
    var help = DETAIL_HELP[topic];
    if (!help) return;
    var box = el('div', 'detail-help');
    box.appendChild(el('p', '', 'EN: ' + help.en));
    var tr = el('p', '', 'TR: ' + help.tr);
    tr.setAttribute('lang', 'tr');
    box.appendChild(tr);
    parent.appendChild(box);
  }
  function appendAllHelp(parent) {
    var wrap = el('details', 'detail-more');
    wrap.appendChild(el('summary', '', 'What do the badges mean?'));
    ['doctor', 'security', 'deps', 'eval', 'lock'].forEach(function (topic) {
      appendHelp(wrap, topic);
    });
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    parent.appendChild(wrap);
  }
  function severityPill(severity) {
    return el('span', 'sev ' + String(severity || ''), SEV_LABELS[severity] || severity || 'issue');
  }
  function issueList(issues, opts) {
    opts = opts || {};
    var list = el('ul', 'detail-list');
    (Array.isArray(issues) ? issues : []).forEach(function (issue) {
      if (!issue) return;
      var li = el('li');
      li.appendChild(severityPill(issue.severity));
      var body = el('div', 'detail-msg');
      if (opts.itemLabel && issue._item) body.appendChild(el('div', 'detail-location', issue._item));
      body.appendChild(el('div', '', issue.message || '(no message)'));
      if (issue.accepted) body.appendChild(el('div', 'detail-location', 'accepted in catalog.json — listed for transparency, not counted'));
      var bits = [];
      if (issue.file) bits.push(issue.file + (issue.line ? ':' + issue.line : ''));
      if (issue.code) bits.push(issue.code);
      if (bits.length) body.appendChild(el('code', 'detail-code', bits.join(' · ')));
      li.appendChild(body);
      list.appendChild(li);
    });
    return list;
  }
  function renderItemModal(key, item, topic) {
    detailTitle.textContent = key;
    detailSub.textContent = 'Details for ' + item.type + '/' + item.name;
    detailBody.textContent = '';
    if (topic && DETAIL_HELP[topic]) appendHelp(detailBody, topic);
    else appendAllHelp(detailBody);
    var sections = {};

    var doctorIssues = Array.isArray(item.doctor) ? item.doctor : [];
    var secDoctor = el('section', 'detail-section');
    secDoctor.id = 'detail-sec-doctor';
    sections.doctor = secDoctor;
    var doctorHead = el('h3');
    doctorHead.appendChild(document.createTextNode('Doctor'));
    doctorHead.appendChild(el('span', 'count', String(doctorIssues.length)));
    secDoctor.appendChild(doctorHead);
    if (doctorIssues.length) secDoctor.appendChild(issueList(doctorIssues));
    else secDoctor.appendChild(el('p', 'detail-empty', 'No doctor issues.'));
    detailBody.appendChild(secDoctor);

    var securityIssues = Array.isArray(item.security) ? item.security : [];
    var secSecurity = el('section', 'detail-section');
    secSecurity.id = 'detail-sec-security';
    sections.security = secSecurity;
    var securityHead = el('h3');
    securityHead.appendChild(document.createTextNode('Security'));
    securityHead.appendChild(el('span', 'count', String(securityIssues.length)));
    secSecurity.appendChild(securityHead);
    if (securityIssues.length) secSecurity.appendChild(issueList(securityIssues));
    else secSecurity.appendChild(el('p', 'detail-empty', 'No security findings.'));
    detailBody.appendChild(secSecurity);

    var depsIssues = Array.isArray(item.deps) ? item.deps : [];
    var secDeps = el('section', 'detail-section');
    secDeps.id = 'detail-sec-deps';
    sections.deps = secDeps;
    var depsHead = el('h3');
    depsHead.appendChild(document.createTextNode('Dependencies'));
    depsHead.appendChild(el('span', 'count', String(depsIssues.length)));
    secDeps.appendChild(depsHead);
    if (depsIssues.length) secDeps.appendChild(issueList(depsIssues));
    else secDeps.appendChild(el('p', 'detail-empty', 'No dependency issues.'));
    detailBody.appendChild(secDeps);

    var evalDetails = item.eval && typeof item.eval === 'object' ? item.eval : null;
    var secEval = el('section', 'detail-section');
    secEval.id = 'detail-sec-eval';
    sections.eval = secEval;
    var evalHead = el('h3');
    evalHead.appendChild(document.createTextNode('Eval'));
    if (evalDetails) evalHead.appendChild(el('span', 'count', String(evalDetails.grade || '?') + ' (' + String(evalDetails.score) + ')'));
    secEval.appendChild(evalHead);
    if (evalDetails) {
      var dims = evalDetails.dimensions && typeof evalDetails.dimensions === 'object' ? evalDetails.dimensions : {};
      var evalMax = { metadata: 25, structure: 25, documentation: 20, safety: 20, clarity: 10 };
      var dl = el('dl', 'detail-kv');
      Object.keys(dims).forEach(function (dim) {
        dl.appendChild(el('dt', '', dim));
        dl.appendChild(el('dd', '', String(dims[dim]) + (evalMax[dim] ? ' / ' + evalMax[dim] : '')));
      });
      if (dl.childNodes.length) secEval.appendChild(dl);
      var failed = Array.isArray(evalDetails.failedChecks) ? evalDetails.failedChecks : [];
      if (failed.length) {
        var failList = el('ul', 'detail-list');
        failed.forEach(function (check) {
          var li = el('li');
          li.appendChild(el('span', 'sev warn', 'failed'));
          var body = el('div', 'detail-msg');
          body.appendChild(el('div', '', String(check.id || 'check')));
          li.appendChild(body);
          failList.appendChild(li);
        });
        secEval.appendChild(failList);
      } else {
        secEval.appendChild(el('p', 'detail-empty', 'All rubric checks passed.'));
      }
    } else {
      secEval.appendChild(el('p', 'detail-empty', 'Eval applies to skills only.'));
    }
    detailBody.appendChild(secEval);

    var lockState = item.lock && typeof item.lock === 'object' ? String(item.lock.state || 'missing') : 'missing';
    var secLock = el('section', 'detail-section');
    secLock.id = 'detail-sec-lock';
    sections.lock = secLock;
    var lockHead = el('h3');
    lockHead.appendChild(document.createTextNode('Lock'));
    lockHead.appendChild(el('span', 'count', lockState));
    secLock.appendChild(lockHead);
    secLock.appendChild(el('p', 'detail-empty', 'Lock state: ' + lockState));
    detailBody.appendChild(secLock);

    if (topic && sections[topic]) {
      window.setTimeout(function () {
        try { sections[topic].scrollIntoView({ block: 'start' }); } catch (e) { /* ignore */ }
      }, 30);
    }
  }
  function allIssues(data, field) {
    var out = [];
    var items = data && data.items ? data.items : {};
    Object.keys(items).forEach(function (key) {
      var list = items[key] && Array.isArray(items[key][field]) ? items[key][field] : [];
      list.forEach(function (issue) {
        var copy = {};
        Object.keys(issue || {}).forEach(function (k) { copy[k] = issue[k]; });
        copy._item = key;
        out.push(copy);
      });
    });
    out.sort(function (a, b) {
      var ra = SEV_RANK[a.severity] === undefined ? 9 : SEV_RANK[a.severity];
      var rb = SEV_RANK[b.severity] === undefined ? 9 : SEV_RANK[b.severity];
      if (ra !== rb) return ra - rb;
      return String(a._item || '').localeCompare(String(b._item || '')) || String(a.code || '').localeCompare(String(b.code || ''));
    });
    return out;
  }
  function renderHealthModal(topic, data) {
    detailBody.textContent = '';
    appendHelp(detailBody, topic);
    var health = data && data.health ? data.health : {};
    if (topic === 'doctor') {
      var issues = allIssues(data, 'doctor');
      var important = issues.filter(function (x) { return x.severity !== 'info'; });
      var infos = issues.filter(function (x) { return x.severity === 'info'; });
      var errors = important.filter(function (x) { return x.severity === 'error'; }).length;
      var warnings = important.filter(function (x) { return x.severity === 'warn'; }).length;
      var summary = el('div', 'detail-summary');
      summary.appendChild(el('span', 'badge error', errors + ' error' + (errors === 1 ? '' : 's')));
      summary.appendChild(el('span', 'badge warn', warnings + ' warning' + (warnings === 1 ? '' : 's')));
      summary.appendChild(el('span', 'badge muted', infos.length + ' info' + (infos.length === 1 ? '' : 's')));
      detailBody.appendChild(summary);
      var sec = el('section', 'detail-section');
      var head = el('h3');
      head.appendChild(document.createTextNode('Warnings and errors'));
      head.appendChild(el('span', 'count', String(important.length)));
      sec.appendChild(head);
      if (important.length) sec.appendChild(issueList(important, { itemLabel: true }));
      else sec.appendChild(el('p', 'detail-empty', 'No warnings or errors.'));
      if (infos.length) {
        var more = el('details', 'detail-more');
        more.appendChild(el('summary', '', 'Show infos (' + infos.length + ')'));
        more.appendChild(issueList(infos, { itemLabel: true }));
        sec.appendChild(more);
      }
      detailBody.appendChild(sec);
      return;
    }
    if (topic === 'security') {
      var allSecurity = allIssues(data, 'security').filter(Boolean);
      var acceptedFindings = allSecurity.filter(function (x) { return x.accepted; });
      var findings = allSecurity.filter(function (x) { return !x.accepted; });
      var sh = health.security || {};
      var summaryS = el('div', 'detail-summary');
      summaryS.appendChild(el('span', 'badge error', (Number(sh.high) || 0) + ' high'));
      summaryS.appendChild(el('span', 'badge warn', (Number(sh.medium) || 0) + ' medium'));
      summaryS.appendChild(el('span', 'badge muted', (Number(sh.low) || 0) + ' low'));
      if (acceptedFindings.length) summaryS.appendChild(el('span', 'badge muted', acceptedFindings.length + ' accepted'));
      detailBody.appendChild(summaryS);
      var secS = el('section', 'detail-section');
      var hs = el('h3');
      hs.appendChild(document.createTextNode('Findings'));
      hs.appendChild(el('span', 'count', String(findings.length)));
      secS.appendChild(hs);
      if (findings.length) secS.appendChild(issueList(findings, { itemLabel: true }));
      else secS.appendChild(el('p', 'detail-empty', acceptedFindings.length ? 'No findings that count: every finding of this hub is accepted in catalog.json.' : 'No security findings.'));
      if (acceptedFindings.length) {
        var acceptedS = el('details', 'detail-more');
        acceptedS.appendChild(el('summary', '', 'Show accepted (' + acceptedFindings.length + ')'));
        acceptedS.appendChild(issueList(acceptedFindings, { itemLabel: true }));
        secS.appendChild(acceptedS);
      }
      detailBody.appendChild(secS);
      return;
    }
    if (topic === 'deps') {
      var depsIssues = allIssues(data, 'deps');
      var secD = el('section', 'detail-section');
      var hd = el('h3');
      hd.appendChild(document.createTextNode('Dependency issues'));
      hd.appendChild(el('span', 'count', String(depsIssues.length)));
      secD.appendChild(hd);
      if (depsIssues.length) secD.appendChild(issueList(depsIssues, { itemLabel: true }));
      else secD.appendChild(el('p', 'detail-empty', 'No dependency issues.'));
      detailBody.appendChild(secD);
      return;
    }
    if (topic === 'eval') {
      var eh = health.eval || {};
      var summaryE = el('div', 'detail-summary');
      summaryE.appendChild(el('span', 'badge', 'average ' + (eh.average != null ? eh.average : '-')));
      summaryE.appendChild(el('span', 'badge', 'skills ' + (Number(eh.count) || 0)));
      if (eh.grades && typeof eh.grades === 'object') {
        Object.keys(eh.grades).forEach(function (g) {
          summaryE.appendChild(el('span', 'badge muted', g + ': ' + eh.grades[g]));
        });
      }
      detailBody.appendChild(summaryE);
      var skills = [];
      var itemsE = data && data.items ? data.items : {};
      Object.keys(itemsE).forEach(function (key) {
        var it = itemsE[key];
        if (it && it.eval && typeof it.eval === 'object') {
          skills.push({ key: key, score: Number(it.eval.score) || 0, grade: it.eval.grade || '?' });
        }
      });
      skills.sort(function (a, b) { return a.score - b.score || a.key.localeCompare(b.key); });
      var secE = el('section', 'detail-section');
      var he = el('h3');
      he.appendChild(document.createTextNode('Skills by score (lowest first)'));
      he.appendChild(el('span', 'count', String(skills.length)));
      secE.appendChild(he);
      if (skills.length) {
        var skillList = el('ul', 'detail-list');
        skills.forEach(function (s) {
          var li = el('li');
          var tone = s.score >= 80 ? 'ok' : (s.score >= 60 ? 'warn' : 'error');
          li.appendChild(el('span', 'sev ' + tone, s.grade + ' (' + s.score + ')'));
          var body = el('div', 'detail-msg');
          body.appendChild(el('div', '', s.key));
          li.appendChild(body);
          skillList.appendChild(li);
        });
        secE.appendChild(skillList);
      } else {
        secE.appendChild(el('p', 'detail-empty', 'No skill scores available.'));
      }
      detailBody.appendChild(secE);
      return;
    }
    if (topic === 'lock') {
      var lh = health.lock || {};
      var lockState = !lh.present ? 'missing' : !lh.valid ? 'invalid' : lh.outdated ? 'outdated' : 'locked';
      var summaryL = el('div', 'detail-summary');
      var lockTone = lockState === 'locked' ? 'ok' : lockState === 'invalid' ? 'error' : lockState === 'missing' ? 'muted' : 'warn';
      summaryL.appendChild(el('span', 'badge ' + lockTone, 'lock ' + lockState));
      summaryL.appendChild(el('span', 'badge muted', 'added ' + (Number(lh.added) || 0)));
      summaryL.appendChild(el('span', 'badge muted', 'removed ' + (Number(lh.removed) || 0)));
      summaryL.appendChild(el('span', 'badge muted', 'changed ' + (Number(lh.changed) || 0)));
      detailBody.appendChild(summaryL);
      var counts = {};
      var itemsL = data && data.items ? data.items : {};
      Object.keys(itemsL).forEach(function (key) {
        if (!itemsL[key] || !itemsL[key].lock) return;
        var state = String(itemsL[key].lock.state || 'missing');
        counts[state] = (counts[state] || 0) + 1;
      });
      var secL = el('section', 'detail-section');
      var hl = el('h3');
      hl.appendChild(document.createTextNode('Skill states'));
      secL.appendChild(hl);
      var states = Object.keys(counts).sort();
      if (states.length) {
        var stateList = el('ul', 'detail-list');
        states.forEach(function (state) {
          var li = el('li');
          var tone = state === 'locked' ? 'ok' : state === 'missing' ? 'info' : 'warn';
          li.appendChild(el('span', 'sev ' + tone, state));
          var body = el('div', 'detail-msg');
          body.appendChild(el('div', '', String(counts[state]) + ' skill(s)'));
          li.appendChild(body);
          stateList.appendChild(li);
        });
        secL.appendChild(stateList);
      } else {
        secL.appendChild(el('p', 'detail-empty', 'No skill lock states available.'));
      }
      if (lockState === 'missing') {
        secL.appendChild(el('p', 'detail-empty', 'Create hub.lock.json with "wisehub lock --apply" and commit it to enable locked badges.'));
      }
      detailBody.appendChild(secL);
    }
  }
  function closeIssueDialog() {
    if (!detailDialog) return;
    if (typeof detailDialog.close === 'function') detailDialog.close();
    else detailDialog.removeAttribute('open');
  }
  function openIssueDialog(title, subtitle) {
    if (!detailDialog) return;
    detailTitle.textContent = title;
    detailSub.textContent = subtitle || '';
    detailBody.textContent = '';
    if (typeof detailDialog.showModal === 'function') {
      if (!detailDialog.open) detailDialog.showModal();
    } else {
      detailDialog.setAttribute('open', '');
    }
  }
  function loadIssueDetails() {
    if (issueCache) return Promise.resolve(issueCache);
    if (issueLoading) return issueLoading;
    issueLoading = fetch('/api/v1/issues', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('http-' + res.status);
      return res.json();
    }).then(function (data) {
      issueCache = data;
      issueLoading = null;
      return data;
    }).catch(function (err) {
      issueLoading = null;
      throw err;
    });
    return issueLoading;
  }
  function openItemDetails(key, topic) {
    openIssueDialog(key, 'Loading details…');
    detailBody.appendChild(el('p', 'detail-empty', 'Loading details…'));
    loadIssueDetails().then(function (data) {
      var item = data && data.items && data.items[key] ? data.items[key] : null;
      if (!item) {
        detailTitle.textContent = key;
        detailSub.textContent = '';
        detailBody.textContent = '';
        detailBody.appendChild(el('p', 'detail-empty', 'No details found for this item.'));
        return;
      }
      renderItemModal(key, item, topic);
    }).catch(function () {
      detailBody.textContent = '';
      detailBody.appendChild(el('p', 'detail-empty', 'Could not load details from /api/v1/issues.'));
    });
  }
  function openHealthDetails(topic) {
    var title = HEALTH_TITLES[topic] || 'Details';
    openIssueDialog(title, 'Hub-wide summary');
    detailBody.appendChild(el('p', 'detail-empty', 'Loading details…'));
    loadIssueDetails().then(function (data) {
      detailTitle.textContent = title;
      renderHealthModal(topic, data);
    }).catch(function () {
      detailBody.textContent = '';
      detailBody.appendChild(el('p', 'detail-empty', 'Could not load details from /api/v1/issues.'));
    });
  }
  if (detailClose) detailClose.addEventListener('click', closeIssueDialog);
  if (detailDialog) {
    detailDialog.addEventListener('click', function (ev) {
      if (ev.target === detailDialog) closeIssueDialog();
    });
    detailDialog.addEventListener('close', function () { detailBody.textContent = ''; });
  }
  document.addEventListener('click', function (ev) {
    var target = ev.target && ev.target.closest ? ev.target.closest('[data-detail-key],[data-health-topic]') : null;
    if (!target) return;
    if (target.hasAttribute('data-health-topic')) {
      openHealthDetails(target.getAttribute('data-health-topic'));
    } else {
      openItemDetails(target.getAttribute('data-detail-key'), target.getAttribute('data-detail-topic') || '');
    }
  });

  var sideLinks = Array.prototype.slice.call(document.querySelectorAll('.side-link[data-nav]'));
  function updateActiveNav() {
    if (!sideLinks.length) return;
    var activeLink = sideLinks[0];
    sideLinks.forEach(function (link) {
      var id = link.getAttribute('data-nav');
      var target = id ? document.getElementById(id) : null;
      if (!target || target.classList.contains('hidden')) return;
      if (target.getBoundingClientRect().top <= 140) activeLink = link;
    });
    sideLinks.forEach(function (link) { link.classList.toggle('active', link === activeLink); });
  }
  if (input) input.addEventListener('input', apply);
  [statusSel, typeSel, tagSel, ownerSel, teamSel, collectionSel, sourceSel].forEach(function (sel) {
    if (sel) sel.addEventListener('change', apply);
  });
  if (clearBtn) clearBtn.addEventListener('click', function () {
    if (input) input.value = '';
    [statusSel, typeSel, tagSel, ownerSel, teamSel, collectionSel, sourceSel].forEach(function (sel) { if (sel) sel.value = ''; });
    apply();
  });
  window.addEventListener('scroll', updateActiveNav, { passive: true });
  window.addEventListener('resize', updateActiveNav);
  apply();
  updateActiveNav();
})();
</script>
</body>
</html>`;
}

async function readJsonObject(req, { allowEmpty = false } = {}) {
  const body = await readBody(req);
  if (!body.ok) {
    return { ok: false, status: body.error === 'payload-too-large' ? 413 : 400, error: body.error };
  }
  if (allowEmpty && body.body.trim() === '') return { ok: true, value: {} };
  let parsed;
  try {
    parsed = JSON.parse(body.body);
  } catch {
    return { ok: false, status: 400, error: 'invalid-json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: 'invalid-json' };
  }
  return { ok: true, value: parsed };
}

function sendQueueSubmitHttpError(res, method, result) {
  switch (result.error) {
    case 'invalid-type':
    case 'invalid-note':
    case 'invalid-by':
      sendJson(res, method, 422, { error: result.error });
      return;
    case 'invalid':
      sendJson(res, method, 422, { error: 'invalid', code: stableInvalidCode(result.detail), detail: result.detail || 'invalid' });
      return;
    case 'security-blocked':
      sendJson(res, method, 422, {
        error: 'security-blocked',
        findings: result.security && Array.isArray(result.security.findings) ? result.security.findings : [],
      });
      return;
    case 'unsafe-target':
      sendJson(res, method, 409, { error: 'unsafe-target' });
      return;
    case 'queue-full':
      sendJson(res, method, 409, { error: 'queue-full' });
      return;
    case 'queue-changed':
      sendJson(res, method, 409, { error: 'queue-changed' });
      return;
    case 'too-large':
      sendJson(res, method, 409, { error: 'queue-too-large' });
      return;
    case 'queue-unsafe':
    case 'queue-invalid':
      sendJson(res, method, 500, { error: result.error, detail: result.detail || null });
      return;
    case 'save-failed':
      sendJson(res, method, 500, { error: 'save-failed', detail: result.detail || null });
      return;
    default:
      sendJson(res, method, 500, { error: 'internal-error' });
  }
}

function sendQueueDecisionHttpError(res, method, result) {
  switch (result.error) {
    case 'invalid-id':
      sendJson(res, method, 400, { error: 'invalid-id' });
      return;
    case 'not-found':
      sendJson(res, method, 404, { error: 'not-found' });
      return;
    case 'already-decided':
      sendJson(res, method, 409, { error: 'already-decided', status: result.status || null });
      return;
    case 'invalid-reason':
    case 'invalid-by':
      sendJson(res, method, 422, { error: result.error });
      return;
    case 'invalid-payload':
      sendJson(res, method, 422, { error: 'invalid', code: stableInvalidCode(result.detail), detail: result.detail || 'invalid' });
      return;
    case 'security-blocked':
      sendJson(res, method, 422, {
        error: 'security-blocked',
        findings: result.security && Array.isArray(result.security.findings) ? result.security.findings : [],
      });
      return;
    case 'unsafe-target':
      sendJson(res, method, 409, { error: 'unsafe-target' });
      return;
    case 'queue-changed':
      sendJson(res, method, 409, {
        error: 'queue-changed',
        ...(result.hubWritten ? { hubWritten: true, fileAction: result.fileAction || null } : {}),
      });
      return;
    case 'too-large':
      sendJson(res, method, 409, { error: 'queue-too-large' });
      return;
    case 'queue-unsafe':
    case 'queue-invalid':
      sendJson(res, method, 500, { error: result.error, detail: result.detail || null });
      return;
    case 'write-failed':
    case 'save-failed':
      sendJson(res, method, 500, { error: result.error, detail: result.detail || null });
      return;
    default:
      sendJson(res, method, 500, { error: 'internal-error' });
  }
}

// --- İstek işleme yardımcıları ---

const REGISTRY_TTL_MS = 2000;
const UPDATES_TTL_MS = 60 * 1000;
const DEFAULT_TIMEOUTS = { requestTimeout: 30000, headersTimeout: 15000, keepAliveTimeout: 5000 };
const STABLE_FIELD_CODES = ['recommendedby', 'description', 'tags', 'skills', 'agents', 'mcp', 'setups', 'version'];

// Ham doğrulama mesajından (başka modüllerden, yerel dilde) kararlı bir kod türetir. detail aynen kalır.
function stableInvalidCode(detail) {
  const d = typeof detail === 'string' ? detail : '';
  if (/^invalid-type$/i.test(d)) return 'invalid-type';
  if (/payload is required/i.test(d)) return 'payload-required';
  if (/JSON nesnesi|JSON object/i.test(d)) return 'invalid-object';
  if (/Unknown field/i.test(d)) return 'unknown-field';
  for (const field of STABLE_FIELD_CODES) {
    if (new RegExp(`\\b${field}\\b`, 'i').test(d)) return `invalid-${field}`;
  }
  // Türkçe "adı": JS \b ASCII kelime karakteri kullanır (ı hariç) → alt dize araması.
  if (/adı|\bname\b/i.test(d)) return 'invalid-name';
  if (/\bnotes\b/i.test(d)) return 'invalid-notes';
  return 'invalid-field';
}

// --- Host (DNS rebinding) koruması ---

function parseAllowedHosts(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, hosts: [] };
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[\s,]+/) : null);
  if (!list) return { ok: false, error: 'invalid' };
  const hosts = [];
  for (const item of list) {
    if (typeof item !== 'string') return { ok: false, error: 'invalid' };
    const host = item.trim().toLowerCase().replace(/\.$/, '');
    if (!host) continue;
    if (host.length > 253 || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) return { ok: false, error: 'invalid' };
    if (!hosts.includes(host)) hosts.push(host);
  }
  if (hosts.length > 50) return { ok: false, error: 'too-many' };
  return { ok: true, hosts };
}

// Host başlığı: loopback adı/IP (127.0.0.1, localhost, [::1]; opsiyonel port) veya --allowed-hosts girdisi.
function isAllowedHost(hostHeader, extraHosts = []) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  let host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end === -1) return false;
    host = host.slice(1, end);
  } else {
    const colon = host.indexOf(':');
    if (colon !== -1) host = host.slice(0, colon);
  }
  if (!host) return false;
  if (host === 'localhost') return true;
  if (Array.isArray(extraHosts) && extraHosts.includes(host)) return true;
  return isLoopbackAddress(host);
}

// --- /api/v1/updates: TTL önbelleği + uçuşta tekilleştirme ---

function createUpdatesCache(run, { ttlMs = UPDATES_TTL_MS, now } = {}) {
  const state = { at: null, value: null, inflight: null };
  return async () => {
    const current = () => (typeof now === 'function' ? now() : new Date()).getTime();
    if (state.value !== null && state.at !== null && current() - state.at <= ttlMs) {
      return { value: state.value, cached: true };
    }
    if (state.inflight) return state.inflight.then((value) => ({ value, cached: true }));
    state.inflight = (async () => {
      const result = await run();
      const value = { ...result };
      state.value = value;
      state.at = current();
      return value;
    })();
    try {
      const value = await state.inflight;
      return { value, cached: false };
    } finally {
      state.inflight = null;
    }
  };
}

// --- İmza durumu: health için, pahalı doğrulama TTL ile önbelleklenir ---

function signatureStatusOf(verification) {
  if (!verification || typeof verification !== 'object') return { status: 'unavailable', error: 'verify-failed' };
  const errors = Array.isArray(verification.errors) ? verification.errors.filter((e) => typeof e === 'string') : [];
  const checks = verification.checks && typeof verification.checks === 'object' ? verification.checks : null;
  let status = 'invalid';
  if (verification.ok === true) status = 'ok';
  else if (errors.includes('signature-missing')) status = 'missing';
  return {
    status,
    trusted: verification.trusted === true,
    keyId: typeof verification.keyId === 'string' ? verification.keyId : null,
    algorithm: typeof verification.algorithm === 'string' ? verification.algorithm : null,
    checks: {
      catalogSummary: !!(checks && checks.catalogSummary && checks.catalogSummary.ok),
      lock: !!(checks && checks.lock && checks.lock.ok),
    },
    errors,
  };
}

function createRegistryServer({
  resolved = resolveConfig(),
  now = () => new Date(),
  token,
  trustedProxy = false,
  trustedProxies = DEFAULT_TRUSTED_PROXIES,
  roles = DEFAULT_ROLES,
  jwks = null,
  jwtIssuer = null,
  jwtAudience = null,
  rateLimit = 0,
  allowedHosts = [],
  hostCheck = null,
  auditActor = false,
  fetchImpl = fetch,
  registryTtlMs = REGISTRY_TTL_MS,
  updatesTtlMs = UPDATES_TTL_MS,
  signatureVerifier = verifyHubSignatures,
  timeouts = DEFAULT_TIMEOUTS,
} = {}) {
  const writeToken = trustedProxy ? null : (token !== undefined ? token : (process.env.WISE_SKILL_HUB_REGISTRY_TOKEN || null));
  const proxyResult = parseTrustedProxies(trustedProxies);
  const proxyCidrs = proxyResult.ok ? proxyResult.cidrs : parseTrustedProxies(DEFAULT_TRUSTED_PROXIES).cidrs;
  const rolesConfig = roles && typeof roles === 'object' ? roles : DEFAULT_ROLES;
  const limit = Number.isInteger(rateLimit) && rateLimit > 0 ? rateLimit : 0;
  // Kimlik doğrulamasından ÖNCE ayrı, daha yüksek sınırlı IP kovası (yalnız proxy modunda): 0 = kapalı.
  const preAuthLimit = trustedProxy && limit > 0 ? Math.max(limit * 5, 300) : 0;
  // Loopback bind + proxy modu değil → Host başlığı loopback/izinli olmalı (DNS rebinding). Varsayılan: proxy olmayan modda açık.
  const enforceHost = hostCheck === null ? !trustedProxy : !!hostCheck;
  const extraHosts = parseAllowedHosts(allowedHosts).hosts;
  const userBuckets = new Map();
  const preAuthBuckets = new Map();
  const registryCache = createRegistryCache({ ttlMs: registryTtlMs });
  const signatureCache = { at: null, value: null };
  const currentDate = () => {
    try {
      const d = typeof now === 'function' ? now() : now;
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
    } catch {
      return new Date();
    }
  };
  const checkRate = (buckets, key, max) => {
    if (!max) return { ok: true };
    const ms = currentDate().getTime();
    const windowMs = 60 * 1000;
    const start = Math.floor(ms / windowMs) * windowMs;
    let bucket = buckets.get(key);
    if (!bucket || bucket.start !== start) {
      bucket = { start, count: 0 };
      buckets.set(key, bucket);
      if (buckets.size > 5000) {
        for (const [k, b] of buckets) {
          if (b.start !== start) buckets.delete(k);
        }
      }
    }
    bucket.count += 1;
    if (bucket.count > max) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((start + windowMs - ms) / 1000)) };
    }
    return { ok: true };
  };
  const currentRegistry = () => getRegistry({ resolved, now: currentDate(), cache: registryCache });
  const invalidateRegistry = () => registryCache.invalidate();
  // Audit kimliği: yalnız açıkça istendiğinde (auditActor) ve kimlik doğrulanmışsa.
  const actorOf = (identity) => (auditActor && identity && typeof identity.user === 'string' ? identity.user : null);
  const getUpdates = createUpdatesCache(
    async () => {
      const result = await checkCatalogUpstream({ resolved, fetchImpl });
      return { generatedAt: currentDate().toISOString(), ...result };
    },
    { ttlMs: updatesTtlMs, now: currentDate },
  );
  const getSignatureState = () => {
    const ms = currentDate().getTime();
    if (signatureCache.value && signatureCache.at !== null && ms - signatureCache.at <= updatesTtlMs) return signatureCache.value;
    let value;
    try {
      value = signatureStatusOf(signatureVerifier({ resolved }));
    } catch {
      value = { status: 'unavailable', error: 'verify-failed' };
    }
    signatureCache.value = value;
    signatureCache.at = ms;
    return value;
  };
  const healthSnapshot = () => {
    const info = getVersionInfo({ resolved });
    const metadata = loadCatalogMetadata({ resolved });
    const queue = loadQueue({ resolved });
    let queueState;
    if (queue.status === 'ok' || queue.status === 'missing') {
      const count = (status) => queue.submissions.filter((s) => s.status === status).length;
      queueState = {
        status: queue.status,
        pending: count('pending'),
        approved: count('approved'),
        rejected: count('rejected'),
        total: queue.submissions.length,
      };
    } else {
      queueState = { status: queue.status, error: queue.error || 'invalid', pending: null, approved: null, rejected: null, total: null };
    }
    return {
      ok: true,
      name: 'wisehub',
      version: info.version,
      schemaVersion: REGISTRY_SCHEMA_VERSION,
      auth: trustedProxy ? 'trusted-proxy' : (writeToken ? 'token' : 'none'),
      queue: { ...queueState, http: trustedProxy ? 'enabled' : 'disabled' },
      catalog: { status: metadata.status, error: metadata.error, count: metadata.count || 0 },
      signatures: getSignatureState(),
      time: currentDate().toISOString(),
    };
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const remoteAddress = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
    try {
      // Bozuk istek hedefi (ör. geçersiz %-kaçışı) 500 yerine 400; hatalı girdi yanıta yansıtılmaz.
      let url;
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        sendJson(res, method, 400, { error: 'invalid-request-target' });
        return;
      }
      const pathname = url.pathname;
      if (enforceHost && !isAllowedHost(req.headers.host, extraHosts)) {
        sendJson(res, method, 403, { error: 'invalid-host' });
        return;
      }
      const openHealth = pathname === '/api/v1/health' && (method === 'GET' || method === 'HEAD');
      let identity = null;
      if (trustedProxy) {
        if (!openHealth) {
          // 1) Kimlik doğrulamasından önce IP kovası: 401 seli ve pahalı JWT doğrulaması sınırlanır.
          const pre = checkRate(preAuthBuckets, `ip:${remoteAddress}`, preAuthLimit);
          if (!pre.ok) {
            sendJson(res, method, 429, { error: 'rate-limited' }, { 'Retry-After': String(pre.retryAfter) });
            return;
          }
          // 2) Kimlik doğrulama
          identity = authenticateRequest({
            req,
            remoteAddress,
            trustedProxies: proxyCidrs,
            jwks,
            jwtIssuer,
            jwtAudience,
            now: currentDate(),
          });
          if (!identity.ok) {
            sendJson(res, method, 401, { error: identity.error || 'unauthenticated' });
            return;
          }
          identity.role = resolveRole({ roles: rolesConfig, user: identity.user, groups: identity.groups });
          // 3) Kimlik doğrulamasından sonra kullanıcı kovası
          const rl = checkRate(userBuckets, identity.user, limit);
          if (!rl.ok) {
            sendJson(res, method, 429, { error: 'rate-limited' }, { 'Retry-After': String(rl.retryAfter) });
            return;
          }
        }
      } else if (limit > 0 && !openHealth) {
        const rl = checkRate(userBuckets, `ip:${remoteAddress}`, limit);
        if (!rl.ok) {
          sendJson(res, method, 429, { error: 'rate-limited' }, { 'Retry-After': String(rl.retryAfter) });
          return;
        }
      }

      if (method === 'POST') {
        let type = null;
        if (pathname === '/api/v1/publish/setup') type = 'setup';
        else if (pathname === '/api/v1/publish/profile') type = 'profile';
        if (type) {
          if (trustedProxy) {
            if (!identity || !hasCapability(identity.role, 'publish')) {
              auditPublish({ resolved, now, type, status: 403, outcome: 'forbidden', actor: actorOf(identity) });
              sendJson(res, method, 403, { error: 'forbidden', role: identity ? identity.role : null });
              return;
            }
          } else {
            if (!writeToken) {
              sendJson(res, method, 403, { error: 'write-disabled' });
              return;
            }
            const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
            const expected = `Bearer ${writeToken}`;
            if (!safeEqual(authHeader, expected)) {
              auditPublish({ resolved, now, type, status: 401, outcome: 'unauthorized' });
              sendJson(res, method, 401, { error: 'unauthorized' });
              return;
            }
          }
          const body = await readBody(req);
          if (!body.ok) {
            const status = body.error === 'payload-too-large' ? 413 : 400;
            auditPublish({ resolved, now, type, status, outcome: body.error, actor: actorOf(identity) });
            sendJson(res, method, status, { error: body.error });
            return;
          }
          let raw;
          try {
            raw = JSON.parse(body.body);
          } catch {
            auditPublish({ resolved, now, type, status: 400, outcome: 'invalid-json', actor: actorOf(identity) });
            sendJson(res, method, 400, { error: 'invalid-json' });
            return;
          }
          const result = publishItem({ resolved, type, raw });
          const resultBody = result.body && typeof result.body === 'object' ? result.body : {};
          const name = isValidName(resultBody.name) ? resultBody.name : null;
          const dirName = type === 'setup' ? 'setups' : 'profiles';
          const outcome = typeof resultBody.error === 'string'
            ? resultBody.error
            : resultBody.unchanged ? 'unchanged' : result.status === 201 ? 'created' : 'ok';
          auditPublish({
            resolved,
            now,
            type,
            status: result.status,
            outcome,
            name,
            file: name ? `${dirName}/${name}.json` : null,
            backup: resultBody.backup ? true : false,
            actor: actorOf(identity),
          });
          // Hub'a yazıldı: önbellek geçersiz (parmak izi de değişir; açıkça temizlenir).
          if (result.status === 200 || result.status === 201) invalidateRegistry();
          sendJson(res, method, result.status, result.body);
          return;
        }
        if (pathname === '/api/v1/queue/submit' || pathname.startsWith('/api/v1/queue/approve/') || pathname.startsWith('/api/v1/queue/reject/')) {
          if (!trustedProxy) {
            sendJson(res, method, 403, { error: 'auth-disabled' });
            return;
          }
          if (pathname === '/api/v1/queue/submit') {
            if (!hasCapability(identity.role, 'queue:submit')) {
              sendJson(res, method, 403, { error: 'forbidden', role: identity.role });
              return;
            }
            const parsed = await readJsonObject(req);
            if (!parsed.ok) {
              sendJson(res, method, parsed.status, { error: parsed.error });
              return;
            }
            const body = parsed.value;
            if (!Object.prototype.hasOwnProperty.call(body, 'payload')) {
              sendJson(res, method, 422, { error: 'invalid', code: 'payload-required', detail: 'payload is required' });
              return;
            }
            // Kimlik doğrulanmış kullanıcı: kimlik kurallarıyla (≤200, secret deseni yok) submittedBy olarak yazılır.
            const queued = submitQueuePayload({
              resolved,
              raw: body.payload,
              type: body.type === undefined ? null : body.type,
              note: body.note === undefined ? null : body.note,
              submittedBy: identity.user,
              apply: true,
              now: currentDate(),
              authenticated: true,
              actor: actorOf(identity),
            });
            if (!queued.ok) {
              sendQueueSubmitHttpError(res, method, queued);
              return;
            }
            sendJson(res, method, 201, queued);
            return;
          }
          if (!hasCapability(identity.role, 'queue:decide')) {
            sendJson(res, method, 403, { error: 'forbidden', role: identity.role });
            return;
          }
          const isApprove = pathname.startsWith('/api/v1/queue/approve/');
          const prefix = isApprove ? '/api/v1/queue/approve/' : '/api/v1/queue/reject/';
          let id;
          try { id = decodeURIComponent(pathname.slice(prefix.length)); } catch { id = ''; }
          if (!isValidSubmissionId(id) || id.includes('/')) {
            sendJson(res, method, 400, { error: 'invalid-id' });
            return;
          }
          const parsed = await readJsonObject(req, { allowEmpty: true });
          if (!parsed.ok) {
            sendJson(res, method, parsed.status, { error: parsed.error });
            return;
          }
          const body = parsed.value;
          const decision = decideQueueSubmission({
            resolved,
            id,
            action: isApprove ? 'approve' : 'reject',
            reason: body.reason === undefined ? null : body.reason,
            by: identity.user,
            apply: body.apply === true,
            now: currentDate(),
            authenticated: true,
            actor: actorOf(identity),
          });
          if (!decision.ok) {
            sendQueueDecisionHttpError(res, method, decision);
            return;
          }
          // Onay uygulandı: hub'a setup/profil yazıldı, önbellek geçersiz.
          if (decision.applied && decision.action === 'approve') invalidateRegistry();
          const payload = { ...decision };
          delete payload.lang;
          sendJson(res, method, 200, payload);
          return;
        }
        res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        const html = renderSiteHtml(collectCatalogData({ resolved, now: currentDate() }), { dashboardHref: '/dashboard', machinesHref: '/machines' });
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/dashboard') {
        let machine = null;
        try {
          machine = collectEnvSnapshot({ resolved, now: currentDate() });
        } catch {
          machine = null;
        }
        const html = renderDashboard({
          registry: currentRegistry(),
          writesEnabled: trustedProxy ? !!(identity && hasCapability(identity.role, 'publish')) : !!writeToken,
          hubName: path.basename(resolved.paths.hubRoot || 'hub'),
          machine,
        });
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/machines') {
        let source = null;
        try { source = resolveMachineSource({ resolved }); } catch { source = null; }
        const src = source && source.ok ? source.dir : resolved.paths.hubRoot;
        const searchDirs = [src];
        const { states, warnings } = listMachineStates({ dirs: searchDirs });
        const localSlug = localMachineSlug(resolved);
        let liveAvailable = false;
        try {
          const st = fs.lstatSync(resolved.paths.skillsDir);
          liveAvailable = !st.isSymbolicLink() && st.isDirectory();
        } catch { liveAvailable = false; }
        const pair = resolveMachinePair({
          a: url.searchParams.get('a'), b: url.searchParams.get('b'), states, localSlug, liveAvailable,
        });
        let plan = null;
        if (pair.a && pair.b) {
          const stateForA = pair.a.kind === 'saved' ? states.find((s) => s.slug === pair.a.slug) : null;
          const stateForB = states.find((s) => s.slug === pair.b.slug);
          if (stateForB && (pair.a.kind === 'this' || stateForA)) {
            plan = attachExtras(planMachineCompare({
              resolved, other: stateForB,
              ...(pair.a.kind === 'saved' ? { hereState: stateForA } : {}),
              dirs: searchDirs, sourceDir: src, now: currentDate(),
            }), { resolved, env: process.env });
          }
        }
        const html = renderMachinesPage({
          lang: resolved.config && resolved.config.lang ? resolved.config.lang : 'en',
          hubName: path.basename(resolved.paths.hubRoot || 'hub'),
          states, warnings, pair, plan, liveAvailable, localSlug,
        });
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/api/v1/health') {
        sendJson(res, method, 200, healthSnapshot());
        return;
      }

      if (pathname === '/api/v1/catalog') {
        send(res, method, 200, JSON_HEADERS, JSON.stringify(currentRegistry(), null, 2));
        return;
      }

      if (pathname === '/api/v1/search') {
        const result = searchCatalog(currentRegistry(), url.searchParams);
        if (!result.ok) {
          sendJson(res, method, 400, { error: 'invalid-query', detail: result.field });
          return;
        }
        const { ok, ...payload } = result;
        sendJson(res, method, 200, payload);
        return;
      }

      if (pathname === '/api/v1/updates') {
        const { value, cached } = await getUpdates();
        sendJson(res, method, 200, { ...value, cached });
        return;
      }

      if (pathname === '/api/v1/issues') {
        const registry = currentRegistry();
        const catalogItems = registry.catalog && registry.catalog.items ? registry.catalog.items : {};
        const items = {};
        for (const [key, entry] of Object.entries(catalogItems)) {
          const slash = key.indexOf('/');
          items[key] = {
            type: key.slice(0, slash),
            name: key.slice(slash + 1),
            ...(entry && entry.details ? entry.details : {}),
          };
        }
        sendJson(res, method, 200, {
          generatedAt: registry.generatedAt,
          health: registry.catalog ? registry.catalog.health : null,
          items,
        });
        return;
      }

      if (pathname === '/api/v1/audit') {
        if (trustedProxy && !hasCapability(identity.role, 'audit:read')) {
          sendJson(res, method, 403, { error: 'forbidden', role: identity.role });
          return;
        }
        const rawLimit = url.searchParams.get('limit');
        const parsedLimit = parseAuditLimit(rawLimit === null ? undefined : rawLimit);
        if (!parsedLimit.ok) {
          sendJson(res, method, 400, { error: 'invalid-query', detail: 'limit' });
          return;
        }
        const audit = readAuditLog({ resolved, limit: parsedLimit.value });
        sendJson(res, method, 200, {
          entries: audit.entries,
          total: audit.total,
          limit: audit.limit,
          rotated: audit.rotated,
          capped: audit.capped,
          ...(audit.error ? { error: audit.error } : {}),
        });
        return;
      }

      if (pathname === '/api/v1/queue' || pathname.startsWith('/api/v1/queue/')) {
        if (!trustedProxy) {
          sendJson(res, method, 403, { error: 'auth-disabled' });
          return;
        }
        if (!hasCapability(identity.role, 'queue:read')) {
          sendJson(res, method, 403, { error: 'forbidden', role: identity.role });
          return;
        }
        if (pathname === '/api/v1/queue') {
          const statusRaw = url.searchParams.get('status');
          let statusFilter = null;
          if (statusRaw !== null && statusRaw !== '') {
            const normalized = statusRaw.trim().toLowerCase();
            if (!QUEUE_STATUSES.includes(normalized)) {
              sendJson(res, method, 400, { error: 'invalid-query', detail: 'status' });
              return;
            }
            statusFilter = normalized;
          }
          const limitRaw = url.searchParams.get('limit');
          const parsedLimit = parseQueueLimit(limitRaw === null ? undefined : limitRaw);
          if (!parsedLimit.ok) {
            sendJson(res, method, 400, { error: 'invalid-query', detail: 'limit' });
            return;
          }
          const queue = loadQueue({ resolved });
          if (queue.status === 'unsafe' || queue.status === 'invalid') {
            sendJson(res, method, 500, {
              error: queue.status === 'unsafe' ? 'queue-unsafe' : 'queue-invalid',
              detail: queue.error || null,
            });
            return;
          }
          const filtered = queue.submissions
            .filter((rec) => !statusFilter || rec.status === statusFilter)
            .slice()
            .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)
              || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
          const total = filtered.length;
          const shown = filtered.slice(0, parsedLimit.value).map(summarizeSubmission);
          sendJson(res, method, 200, {
            total,
            limit: parsedLimit.value,
            status: statusFilter,
            submissions: shown,
          });
          return;
        }
        const rest = pathname.slice('/api/v1/queue/'.length);
        if (rest && !rest.includes('/')) {
          let id;
          try { id = decodeURIComponent(rest); } catch { id = ''; }
          if (!isValidSubmissionId(id)) {
            sendJson(res, method, 400, { error: 'invalid-id' });
            return;
          }
          const queue = loadQueue({ resolved });
          if (queue.status === 'unsafe' || queue.status === 'invalid') {
            sendJson(res, method, 500, {
              error: queue.status === 'unsafe' ? 'queue-unsafe' : 'queue-invalid',
              detail: queue.error || null,
            });
            return;
          }
          const record = queue.submissions.find((s) => s.id === id);
          if (!record) {
            sendJson(res, method, 404, { error: 'not-found' });
            return;
          }
          sendJson(res, method, 200, { submission: record });
          return;
        }
        sendJson(res, method, 404, { error: 'not-found' });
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
          // Tip/ad önce doğrulanır: geçersizse pahalı build hiç çalışmaz.
          if (ITEM_TYPES.includes(type) && isValidName(name)) {
            const registry = currentRegistry();
            const item = findItem(registry, type, name);
            if (item) {
              const key = `${type}/${name}`;
              const entry = registry.catalog && registry.catalog.items ? registry.catalog.items[key] : null;
              sendJson(res, method, 200, {
                type,
                name,
                item,
                metadata: entry && entry.metadata ? entry.metadata : { status: DEFAULT_STATUS },
                badges: entry && entry.badges ? entry.badges : {},
                details: entry && entry.details ? entry.details : {},
              });
              return;
            }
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

  // Açık sunucu zaman aşımları: yarım kalan bağlantılar sonsuza dek açık kalmaz.
  if (timeouts && typeof timeouts === 'object') {
    for (const key of ['requestTimeout', 'headersTimeout', 'keepAliveTimeout']) {
      const value = timeouts[key];
      if (Number.isInteger(value) && value >= 0) server[key] = value;
    }
  }
  server.registryCache = registryCache;
  return server;
}

function formatHealthValues(catalog) {
  const health = catalog && catalog.health ? catalog.health : {};
  const doctor = health.doctor ? `${health.doctor.grade} (${health.doctor.score})` : '-';
  const security = health.security || {};
  const evalAvg = health.eval ? String(health.eval.average) : '-';
  const deps = health.deps
    ? `ok=${health.deps.ok}, errors=${health.deps.errors}, warnings=${health.deps.warnings}`
    : '-';
  const lock = health.lock
    ? (!health.lock.present ? 'missing' : !health.lock.valid ? 'invalid' : health.lock.outdated ? 'outdated' : 'locked')
    : '-';
  return {
    doctor,
    security: security,
    eval: evalAvg,
    deps,
    lock,
  };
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
  const metadata = registry.catalog.metadata;
  if (metadata.status === 'ok' || metadata.status === 'missing') {
    log(t(lang, 'registry.metadata', {
      file: metadata.file,
      status: metadata.status,
      count: metadata.count,
      applied: metadata.applied,
      orphans: metadata.orphans.length,
    }));
  } else {
    log(t(lang, 'registry.metadataInvalid', {
      file: metadata.file,
      status: metadata.status,
      error: metadata.error || 'invalid',
    }));
  }
  const hv = formatHealthValues(registry.catalog);
  log(t(lang, 'registry.health', {
    doctor: hv.doctor,
    high: hv.security.high === undefined ? '-' : hv.security.high,
    medium: hv.security.medium === undefined ? '-' : hv.security.medium,
    low: hv.security.low === undefined ? '-' : hv.security.low,
    eval: hv.eval,
    deps: hv.deps,
    lock: hv.lock,
  }));
  return 0;
}

// Denetim günlüğünü listeler. verify=true: hash zincirini doğrular (ilk kırık halka), kırıksa çıkış 1.
function cmdRegistryAudit({
  resolved = resolveConfig(),
  limit,
  json = false,
  verify = false,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const parsedLimit = parseAuditLimit(limit === undefined ? undefined : limit);
  if (!parsedLimit.ok) {
    const shown = limit === false ? '--limit' : (limit === '' ? '--limit=' : String(limit));
    errorLog(t(lang, 'registry.auditInvalidLimit', { value: shown }));
    return 1;
  }
  const audit = readAuditLog({ resolved, limit: parsedLimit.value });
  const state = auditState({ resolved });
  const fileName = path.basename(resolved && resolved.paths && resolved.paths.auditLogFile ? resolved.paths.auditLogFile : 'registry-audit.jsonl');
  const verification = verify ? verifyAuditLog({ resolved }) : null;
  if (json) {
    log(JSON.stringify({
      entries: audit.entries,
      total: audit.total,
      limit: parsedLimit.value,
      file: fileName,
      size: state.size,
      maxBytes: state.maxBytes,
      rotated: state.rotated,
      capped: state.capped,
      ...(audit.error ? { error: audit.error } : {}),
      ...(verification ? { verify: verification } : {}),
    }, null, 2));
    return verification && !verification.ok ? 1 : 0;
  }
  if (audit.error) {
    errorLog(t(lang, 'registry.audit.readFailed', { error: audit.error }));
    return 1;
  }
  if (audit.total === 0) {
    log(t(lang, 'registry.auditEmpty'));
  } else {
    log(t(lang, 'registry.auditHeader', { count: audit.entries.length, total: audit.total }));
    for (const entry of audit.entries) {
      log(t(lang, 'registry.auditRow', {
        ts: entry.ts || '-',
        event: entry.event || '-',
        id: entry.id || '-',
        type: entry.type || '-',
        name: entry.name || '-',
        status: entry.status === undefined ? '-' : entry.status,
        outcome: entry.outcome || '-',
      }));
    }
  }
  log(t(lang, 'registry.audit.state', {
    file: fileName, size: state.size, rotated: state.rotated, max: state.maxBytes, capped: state.capped ? 'true' : 'false',
  }));
  if (verification) {
    if (verification.ok) {
      log(t(lang, 'registry.audit.verifyOk', {
        verified: verification.verified, lines: verification.lines, legacy: verification.legacy,
      }));
      if (verification.anchored) log(t(lang, 'registry.audit.verifyAnchored'));
    } else {
      const broken = verification.broken || {};
      errorLog(t(lang, 'registry.audit.verifyBroken', {
        file: path.basename(String(broken.file || fileName)), line: broken.line === undefined ? '-' : broken.line, reason: broken.reason || 'unknown',
      }));
      return 1;
    }
  }
  return 0;
}

function cmdRegistryServe({
  port = 4180,
  bind = '127.0.0.1',
  resolved = resolveConfig(),
  log = console.log,
  err = console.error,
  serverFactory = createRegistryServer,
  trustedProxy = false,
  trustedProxies,
  rolesFile = null,
  jwksFile = null,
  jwtIssuer = null,
  jwtAudience = null,
  rateLimit,
  allowedHosts,
  auditActor = false,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  let parsedPort;
  try {
    parsedPort = parsePort(port);
  } catch (e) {
    err(t(lang, 'serve.invalidPort', { port }));
    return Promise.resolve(1);
  }
  const bindRaw = typeof bind === 'string' ? bind.trim() : '';
  if (bind === false || !bindRaw || !/^[A-Za-z0-9.:_%\[\]-]+$/.test(bindRaw)) {
    err(t(lang, 'registry.auth.invalidBind', {
      value: bind === false || bind === '' ? '--bind' : String(bind),
    }));
    return Promise.resolve(1);
  }
  const authOnlyFlags = [
    ['--trusted-proxies', trustedProxies],
    ['--roles-file', rolesFile],
    ['--jwks-file', jwksFile],
    ['--jwt-issuer', jwtIssuer],
    ['--jwt-audience', jwtAudience],
    ['--audit-actor', auditActor ? true : undefined],
  ];
  if (!trustedProxy) {
    for (const [flag, value] of authOnlyFlags) {
      if (value !== undefined && value !== null) {
        err(t(lang, 'registry.auth.flagNeedsProxy', { flag }));
        return Promise.resolve(1);
      }
    }
  }
  // --allowed-hosts: virgülle ayrılmış ana bilgisayar adları (DNS rebinding korumasında ek izinliler).
  let parsedHosts = [];
  if (allowedHosts !== undefined && allowedHosts !== null) {
    const hosts = parseAllowedHosts(allowedHosts);
    if (!hosts.ok) {
      err(t(lang, 'registry.auth.invalidHosts', {
        value: allowedHosts === false ? '--allowed-hosts' : String(allowedHosts),
      }));
      return Promise.resolve(1);
    }
    parsedHosts = hosts.hosts;
  }
  let parsedProxies = parseTrustedProxies(DEFAULT_TRUSTED_PROXIES).cidrs;
  let roles = DEFAULT_ROLES;
  let jwks = null;
  let issuer = null;
  let audience = null;
  if (trustedProxy) {
    if (trustedProxies !== undefined && trustedProxies !== null) {
      const res = parseTrustedProxies(trustedProxies, { useDefault: false });
      if (!res.ok) {
        err(t(lang, 'registry.auth.invalidProxies', {
          value: trustedProxies === false ? '--trusted-proxies' : String(trustedProxies),
        }));
        return Promise.resolve(1);
      }
      parsedProxies = res.cidrs;
    }
    if (rolesFile !== undefined && rolesFile !== null) {
      if (rolesFile === false || rolesFile === '') {
        err(t(lang, 'registry.auth.rolesFailed', { error: 'file-missing' }));
        return Promise.resolve(1);
      }
      const read = loadRolesFile(rolesFile);
      if (!read.ok) {
        err(t(lang, 'registry.auth.rolesFailed', { error: read.error }));
        return Promise.resolve(1);
      }
      roles = read.config;
    }
    if (jwksFile !== undefined && jwksFile !== null) {
      if (jwksFile === false || jwksFile === '') {
        err(t(lang, 'registry.auth.jwksFailed', { error: 'file-missing' }));
        return Promise.resolve(1);
      }
      const read = loadJwksFile(jwksFile);
      if (!read.ok) {
        err(t(lang, 'registry.auth.jwksFailed', { error: read.error }));
        return Promise.resolve(1);
      }
      jwks = read.jwks;
    }
    for (const [flag, value] of [['--jwt-issuer', jwtIssuer], ['--jwt-audience', jwtAudience]]) {
      if (value === undefined || value === null) continue;
      if (!jwks) {
        err(t(lang, 'registry.auth.jwtNeedsJwks', { flag }));
        return Promise.resolve(1);
      }
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 200 || /[\x00-\x1f\x7f]/.test(value)) {
        err(t(lang, 'registry.auth.invalidJwtOption', { flag }));
        return Promise.resolve(1);
      }
      if (flag === '--jwt-issuer') issuer = value.trim();
      else audience = value.trim();
    }
  }
  let parsedRate = 0;
  if (rateLimit !== undefined && rateLimit !== null) {
    const raw = typeof rateLimit === 'number' ? String(rateLimit) : (typeof rateLimit === 'string' ? rateLimit.trim() : '');
    if (rateLimit === false || rateLimit === '' || !/^\d+$/.test(raw)) {
      err(t(lang, 'registry.auth.invalidRateLimit', {
        value: rateLimit === false ? '--rate-limit' : (rateLimit === '' ? '--rate-limit=' : String(rateLimit)),
      }));
      return Promise.resolve(1);
    }
    parsedRate = Number(raw);
    if (!Number.isInteger(parsedRate) || parsedRate < 0 || parsedRate > 100000) {
      err(t(lang, 'registry.auth.invalidRateLimit', { value: String(rateLimit) }));
      return Promise.resolve(1);
    }
  }
  const loopbackBind = bindRaw === 'localhost' || isLoopbackAddress(bindRaw);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    let server;
    try {
      server = serverFactory({
        resolved,
        trustedProxy: !!trustedProxy,
        trustedProxies: parsedProxies,
        roles,
        jwks,
        jwtIssuer: issuer,
        jwtAudience: audience,
        rateLimit: parsedRate,
        allowedHosts: parsedHosts,
        hostCheck: !trustedProxy && loopbackBind,
        auditActor: !!auditActor,
      });
    } catch (e) {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
      return;
    }
    server.once('listening', () => {
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : parsedPort;
      const displayHost = bindRaw.includes(':') && !bindRaw.startsWith('[') ? `[${bindRaw}]` : bindRaw;
      const mode = trustedProxy
        ? 'trusted-proxy auth'
        : (process.env.WISE_SKILL_HUB_REGISTRY_TOKEN ? 'token-gated writes' : 'read-only');
      log(t(lang, 'registry.listening', { url: `http://${displayHost}:${actualPort}/`, mode }));
      if (!loopbackBind && !trustedProxy) {
        log(t(lang, 'registry.auth.bindWarning', { bind: bindRaw }));
      }
      finish(0);
    });
    server.once('error', (e) => {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    });
    try {
      server.listen(parsedPort, bindRaw);
    } catch (e) {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    }
  });
}

module.exports = {
  REGISTRY_SCHEMA_VERSION,
  REGISTRY_TTL_MS,
  UPDATES_TTL_MS,
  DEFAULT_TIMEOUTS,
  CONTENT_SECURITY_POLICY,
  ITEM_TYPES,
  CATALOG_STATUSES,
  DISPLAY_STATUSES,
  UNKNOWN_STATUS,
  buildRegistry,
  getRegistry,
  createRegistryServer,
  parseAllowedHosts,
  isAllowedHost,
  stableInvalidCode,
  createUpdatesCache,
  sendQueueSubmitHttpError,
  sendQueueDecisionHttpError,
  verifyAuditLog,
  auditState,
  cmdRegistryIndex,
  cmdRegistryServe,
  cmdRegistryAudit,
};
