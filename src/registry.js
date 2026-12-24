'use strict';
// wisehub — salt-okunur registry + isteğe bağlı token'lı publish API'si ve portal/dashboard.
// Sıfır bağımlılık, Node >= 22. Sunucu yalnız 127.0.0.1'e bağlanır; token yoksa yazma kapalıdır.
const http = require('node:http');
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
const { t } = require('./messages.js');
const {
  ITEM_TYPES,
  CATALOG_STATUSES,
  DEFAULT_STATUS,
  loadCatalogMetadata,
} = require('./catalog-meta.js');
const { buildCatalog, searchCatalog } = require('./catalog.js');
const {
  parseAuditLimit,
  appendAuditEntry,
  readAuditLog,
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
    return { status: 422, body: { error: 'invalid', detail } };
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

function auditPublish({ resolved, now, type, status, outcome, name = null, file = null, backup = false }) {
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
  appendAuditEntry({
    resolved,
    entry: {
      ts,
      event: 'publish',
      type: eventType,
      name: isValidName(name) ? name : null,
      file: safeFile,
      status: Number.isInteger(status) ? status : null,
      outcome: safeOutcome,
      ...(backup === true ? { backup: true } : {}),
    },
  });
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
    out.push({ text: `doctor: ${bits.length ? bits.join(', ') : 'ok'}`, tone: toneForStatus(d.status) });
  }
  if (badges.security && typeof badges.security === 'object') {
    const s = badges.security;
    const bits = [];
    const high = Number(s.high) || 0;
    const medium = Number(s.medium) || 0;
    const low = Number(s.low) || 0;
    if (high) bits.push(`${high} high`);
    if (medium) bits.push(`${medium} medium`);
    if (low) bits.push(`${low} low`);
    out.push({ text: `security: ${bits.length ? bits.join(', ') : 'ok'}`, tone: toneForStatus(s.status) });
  }
  if (badges.eval && typeof badges.eval === 'object') {
    out.push({
      text: `eval: ${badges.eval.grade || '?'} (${Number(badges.eval.score) || 0})`,
      tone: toneForStatus(badges.eval.status),
    });
  }
  if (badges.deps && typeof badges.deps === 'object') {
    const d = badges.deps;
    const bits = [];
    const errors = Number(d.errors) || 0;
    const warnings = Number(d.warnings) || 0;
    if (errors) bits.push(`${errors} error${errors === 1 ? '' : 's'}`);
    if (warnings) bits.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
    out.push({ text: `deps: ${bits.length ? bits.join(', ') : 'ok'}`, tone: toneForStatus(d.status) });
  }
  if (badges.lock && typeof badges.lock === 'object') {
    const state = typeof badges.lock.state === 'string' ? badges.lock.state : 'missing';
    const tone = state === 'locked' ? 'ok'
      : state === 'invalid' ? 'error'
        : state === 'missing' ? 'muted'
          : 'warn';
    out.push({ text: `lock: ${state}`, tone });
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

function dashCard(section, item, catalogEntry) {
  const metadata = catalogEntry && catalogEntry.metadata ? catalogEntry.metadata : { status: DEFAULT_STATUS };
  const badges = catalogEntry && catalogEntry.badges ? catalogEntry.badges : {};
  const status = CATALOG_STATUSES.includes(metadata.status) ? metadata.status : DEFAULT_STATUS;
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
  if (metadata.source) {
    const sourceLabel = `source: ${displaySource(metadata.source)}`;
    if (isHttpUrl(metadata.source)) {
      chips.push(`<a class="chip source" href="${escapeHtml(metadata.source)}" target="_blank" rel="noreferrer" title="${escapeHtml(metadata.source)}">${escapeHtml(sourceLabel)}</a>`);
    } else {
      chips.push(`<span class="chip source" title="${escapeHtml(metadata.source)}">${escapeHtml(sourceLabel)}</span>`);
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

  const statusBadge = `<span class="badge status status-${status}">${escapeHtml(status)}</span>`;
  const trust = trustBadgeItems(badges)
    .map((b) => `<span class="badge ${b.tone}">${escapeHtml(b.text)}</span>`)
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
  return `<article class="card catalog-card searchable" data-type="${escapeHtml(section.key)}" data-status="${escapeHtml(status)}" data-owner="${escapeHtml(ownerAttr)}" data-team="${escapeHtml(teamAttr)}" data-collection="${escapeHtml(collectionAttr)}" data-source="${escapeHtml(sourceAttr)}" data-tags="${escapeHtml(tagsAttr)}" data-search="${escapeHtml(search)}"><div class="card-top"><span class="card-kicker">${escapeHtml(section.singular)}</span><h3>${name}</h3></div>${desc}${badgesHtml}${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}${meta}${replacement}${notes}${changelog}</article>`;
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

function healthBadges(health) {
  if (!health || typeof health !== 'object') return '';
  const items = [];
  if (health.doctor) {
    const tone = health.doctor.errors > 0 ? 'error' : health.doctor.warnings > 0 ? 'warn' : 'ok';
    items.push(`<span class="badge ${tone}">doctor ${escapeHtml(health.doctor.grade)} (${Number(health.doctor.score) || 0})</span>`);
  }
  if (health.security) {
    const tone = health.security.high > 0 ? 'error' : (health.security.medium > 0 || health.security.low > 0) ? 'warn' : 'ok';
    const total = (Number(health.security.high) || 0) + (Number(health.security.medium) || 0) + (Number(health.security.low) || 0);
    items.push(`<span class="badge ${tone}">security ${total} finding${total === 1 ? '' : 's'}</span>`);
  }
  if (health.eval) {
    const avg = Number(health.eval.average) || 0;
    const tone = avg >= 80 ? 'ok' : avg >= 60 ? 'warn' : 'error';
    items.push(`<span class="badge ${tone}">eval avg ${escapeHtml(String(health.eval.average))}</span>`);
  }
  if (health.deps) {
    const tone = health.deps.errors > 0 ? 'error' : health.deps.warnings > 0 ? 'warn' : 'ok';
    items.push(`<span class="badge ${tone}">deps ${health.deps.ok ? 'ok' : 'issues'}</span>`);
  }
  if (health.lock) {
    const lockState = !health.lock.present ? 'missing' : !health.lock.valid ? 'invalid' : health.lock.outdated ? 'outdated' : 'locked';
    const tone = lockState === 'locked' ? 'ok' : lockState === 'invalid' ? 'error' : lockState === 'missing' ? 'muted' : 'warn';
    items.push(`<span class="badge ${tone}">lock ${escapeHtml(lockState)}</span>`);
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
    if (typeof entry.metadata.source === 'string' && entry.metadata.source.trim()) sourceSet.add(entry.metadata.source.trim());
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
    .concat(CATALOG_STATUSES.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`))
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
    metadataNotice = `<div class="notice warn" role="status">catalog.json metadata could not be applied (${escapeHtml(metadata.status)}${metadata.error ? `: ${escapeHtml(metadata.error)}` : ''}). Default item statuses are in use.</div>`;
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
        const cards = group.items.map((d) => dashCard(s, d.it, d.catalogEntry)).join('');
        return `<div class="group" data-group="${escapeHtml(group.label)}">
          <div class="group-head">
            <div class="group-title"><h3>${escapeHtml(group.label)}</h3>${sourcesHtml}</div>
            <span class="count">${group.items.length} item${group.items.length === 1 ? '' : 's'}</span>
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
.badge.status-approved{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.badge.status-draft{color:var(--muted)}
.badge.status-deprecated{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-border)}
.badge.status-quarantined{color:var(--err);background:var(--err-bg);border-color:var(--err-border)}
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
      ${healthBadges(catalog.health)}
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
      sendJson(res, method, 422, { error: 'invalid', detail: result.detail || 'invalid' });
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
      sendJson(res, method, 422, { error: 'invalid', detail: result.detail || 'invalid' });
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
} = {}) {
  const writeToken = trustedProxy ? null : (token !== undefined ? token : (process.env.WISE_SKILL_HUB_REGISTRY_TOKEN || null));
  const proxyResult = parseTrustedProxies(trustedProxies);
  const proxyCidrs = proxyResult.ok ? proxyResult.cidrs : parseTrustedProxies(DEFAULT_TRUSTED_PROXIES).cidrs;
  const rolesConfig = roles && typeof roles === 'object' ? roles : DEFAULT_ROLES;
  const limit = Number.isInteger(rateLimit) && rateLimit > 0 ? rateLimit : 0;
  const rateBuckets = new Map();
  const currentDate = () => {
    try {
      const d = typeof now === 'function' ? now() : now;
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
    } catch {
      return new Date();
    }
  };
  const checkRate = (key) => {
    if (!limit) return { ok: true };
    const ms = currentDate().getTime();
    const windowMs = 60 * 1000;
    const start = Math.floor(ms / windowMs) * windowMs;
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.start !== start) {
      bucket = { start, count: 0 };
      rateBuckets.set(key, bucket);
      if (rateBuckets.size > 5000) {
        for (const [k, b] of rateBuckets) {
          if (b.start !== start) rateBuckets.delete(k);
        }
      }
    }
    bucket.count += 1;
    if (bucket.count > limit) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((start + windowMs - ms) / 1000)) };
    }
    return { ok: true };
  };

  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const openHealth = pathname === '/api/v1/health' && (method === 'GET' || method === 'HEAD');
      let identity = null;
      if (trustedProxy) {
        if (!openHealth) {
          const remoteAddress = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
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
          const rl = checkRate(identity.user);
          if (!rl.ok) {
            sendJson(res, method, 429, { error: 'rate-limited' }, { 'Retry-After': String(rl.retryAfter) });
            return;
          }
        }
      } else if (limit > 0 && !openHealth) {
        const remoteAddress = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
        const rl = checkRate(`ip:${remoteAddress}`);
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
              auditPublish({ resolved, now, type, status: 403, outcome: 'forbidden' });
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
            auditPublish({ resolved, now, type, status, outcome: body.error });
            sendJson(res, method, status, { error: body.error });
            return;
          }
          let raw;
          try {
            raw = JSON.parse(body.body);
          } catch {
            auditPublish({ resolved, now, type, status: 400, outcome: 'invalid-json' });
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
          });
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
              sendJson(res, method, 422, { error: 'invalid', detail: 'payload is required' });
              return;
            }
            const queued = submitQueuePayload({
              resolved,
              raw: body.payload,
              type: body.type === undefined ? null : body.type,
              note: body.note === undefined ? null : body.note,
              submittedBy: identity.user,
              apply: true,
              now: currentDate(),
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
          });
          if (!decision.ok) {
            sendQueueDecisionHttpError(res, method, decision);
            return;
          }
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
        const html = renderSiteHtml(collectCatalogData({ resolved, now: currentDate() }));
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
          registry: buildRegistry({ resolved, now: currentDate() }),
          writesEnabled: trustedProxy ? !!(identity && hasCapability(identity.role, 'publish')) : !!writeToken,
          hubName: path.basename(resolved.paths.hubRoot || 'hub'),
          machine,
        });
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/api/v1/health') {
        const info = getVersionInfo({ resolved });
        send(res, method, 200, JSON_HEADERS, JSON.stringify({ ok: true, name: 'wisehub', version: info.version }));
        return;
      }

      if (pathname === '/api/v1/catalog') {
        const registry = buildRegistry({ resolved, now: currentDate() });
        send(res, method, 200, JSON_HEADERS, JSON.stringify(registry, null, 2));
        return;
      }

      if (pathname === '/api/v1/search') {
        const registry = buildRegistry({ resolved, now: currentDate() });
        const result = searchCatalog(registry, url.searchParams);
        if (!result.ok) {
          sendJson(res, method, 400, { error: 'invalid-query', detail: result.field });
          return;
        }
        const { ok, ...payload } = result;
        sendJson(res, method, 200, payload);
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
          const registry = buildRegistry({ resolved, now: currentDate() });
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
            });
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

function cmdRegistryAudit({
  resolved = resolveConfig(),
  limit,
  json = false,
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
  if (json) {
    log(JSON.stringify({ entries: audit.entries, total: audit.total, limit: parsedLimit.value }, null, 2));
    return 0;
  }
  if (audit.total === 0) {
    log(t(lang, 'registry.auditEmpty'));
    return 0;
  }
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
  ];
  if (!trustedProxy) {
    for (const [flag, value] of authOnlyFlags) {
      if (value !== undefined && value !== null) {
        err(t(lang, 'registry.auth.flagNeedsProxy', { flag }));
        return Promise.resolve(1);
      }
    }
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
  ITEM_TYPES,
  buildRegistry,
  createRegistryServer,
  cmdRegistryIndex,
  cmdRegistryServe,
  cmdRegistryAudit,
};
