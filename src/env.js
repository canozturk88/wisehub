'use strict';
// wise-skill-hub — AI ortam snapshot'ı: harness'lar, skill/agent/MCP adları, hub envanteri + karşılaştırma.
// Sıfır bağımlılık, Node >= 22. Secret değerleri (env/header/URL query) asla toplanmaz/yazılmaz.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { readMcpConfig } = require('./mcp.js');
const { readTomlMcpConfig } = require('./toml.js');
const { collectCatalogData } = require('./site.js');
const { collectProfiles } = require('./profiles.js');
const { getVersionInfo } = require('./version.js');
const { t } = require('./messages.js');

const ENV_SNAPSHOT_VERSION = 1;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function listDirNames(dir, { filesExt = null } = {}) {
  if (typeof dir !== 'string' || !dir) return [];
  const entries = (() => {
    try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  })();
  const names = [];
  for (const entry of entries) {
    if (!entry || entry.name.startsWith('.')) continue;
    if (filesExt) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const ext = (Array.isArray(filesExt) ? filesExt : [filesExt]).find((e) => entry.name.endsWith(e));
      if (!ext) continue;
      names.push(entry.name.slice(0, -ext.length));
    } else {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      names.push(entry.name);
    }
  }
  return names.sort(compareStrings);
}

function readHarnessMcpNames(mcp) {
  if (!mcp || typeof mcp.configPath !== 'string') {
    return { names: [], status: 'unsupported' };
  }
  if (mcp.format === 'toml') {
    const st = lstatOrNull(mcp.configPath);
    if (!st) return { names: [], status: 'missing' };
    if (st.isSymbolicLink() || !st.isFile()) return { names: [], status: 'invalid' };
    const read = readTomlMcpConfig(mcp.configPath, mcp.keyPath);
    if (!read.ok) return { names: [], status: 'invalid' };
    if (!read.exists) return { names: [], status: 'missing' };
    return { names: isPlainObject(read.servers) ? Object.keys(read.servers).sort(compareStrings) : [], status: 'ok' };
  }
  if (mcp.format !== 'json') return { names: [], status: 'unsupported' };
  const st = lstatOrNull(mcp.configPath);
  if (!st) return { names: [], status: 'missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { names: [], status: 'invalid' };
  const read = readMcpConfig(mcp.configPath);
  if (!read.ok) return { names: [], status: 'invalid' };
  if (!read.exists) return { names: [], status: 'missing' };
  let node = read.value;
  for (const key of Array.isArray(mcp.keyPath) ? mcp.keyPath : []) {
    node = isPlainObject(node) ? node[key] : undefined;
  }
  return { names: isPlainObject(node) ? Object.keys(node).sort(compareStrings) : [], status: 'ok' };
}

function collectEnvSnapshot({ resolved = resolveConfig(), now = new Date() } = {}) {
  const catalog = collectCatalogData({ resolved, now });
  const profiles = collectProfiles({ resolved }).filter((e) => e.valid).map((e) => e.profile.name).sort(compareStrings);
  const hub = {
    skills: catalog.skills.map((x) => x.name).sort(compareStrings),
    agents: catalog.agents.map((x) => x.name).sort(compareStrings),
    mcp: catalog.mcp.map((x) => x.name).sort(compareStrings),
    setups: catalog.setups.map((x) => x.name).sort(compareStrings),
    profiles,
  };
  const harnesses = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: resolved.legacy,
  }).slice().sort((a, b) => compareStrings(a.id, b.id)).map((h) => {
    const mcpInfo = readHarnessMcpNames(h.mcp);
    return {
      id: h.id,
      enabled: !!h.enabled,
      detected: !!h.detected,
      skills: listDirNames(h.skillsDir),
      agents: [...new Set(listDirNames(h.agentsDir, { filesExt: ['.md', '.toml'] }))].sort(compareStrings),
      mcp: mcpInfo.names,
      mcpConfig: mcpInfo.status,
    };
  });
  const versionInfo = getVersionInfo({ resolved });
  return {
    version: ENV_SNAPSHOT_VERSION,
    createdAt: now.toISOString(),
    cli: { version: versionInfo.version },
    hub,
    harnesses,
  };
}

function diffLists(a, b) {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  const setA = new Set(listA);
  const setB = new Set(listB);
  return {
    added: listB.filter((x) => !setA.has(x)).sort(compareStrings),
    removed: listA.filter((x) => !setB.has(x)).sort(compareStrings),
  };
}

function diffEnvSnapshots(a, b) {
  const mapA = new Map((a.harnesses || []).map((h) => [h.id, h]));
  const mapB = new Map((b.harnesses || []).map((h) => [h.id, h]));
  const ids = [...new Set([...mapA.keys(), ...mapB.keys()])].sort(compareStrings);
  const harnesses = [];
  for (const id of ids) {
    const ha = mapA.get(id) || null;
    const hb = mapB.get(id) || null;
    if (!ha && hb) {
      harnesses.push({
        id,
        status: 'added',
        enabled: { from: null, to: hb.enabled },
        detected: { from: null, to: hb.detected },
        skills: { added: [...(hb.skills || [])], removed: [] },
        agents: { added: [...(hb.agents || [])], removed: [] },
        mcp: { added: [...(hb.mcp || [])], removed: [] },
      });
      continue;
    }
    if (ha && !hb) {
      harnesses.push({
        id,
        status: 'removed',
        enabled: { from: ha.enabled, to: null },
        detected: { from: ha.detected, to: null },
        skills: { added: [], removed: [...(ha.skills || [])] },
        agents: { added: [], removed: [...(ha.agents || [])] },
        mcp: { added: [], removed: [...(ha.mcp || [])] },
      });
      continue;
    }
    const skills = diffLists(ha.skills, hb.skills);
    const agents = diffLists(ha.agents, hb.agents);
    const mcp = diffLists(ha.mcp, hb.mcp);
    const changed = ha.enabled !== hb.enabled
      || ha.detected !== hb.detected
      || skills.added.length || skills.removed.length
      || agents.added.length || agents.removed.length
      || mcp.added.length || mcp.removed.length;
    if (!changed) continue;
    harnesses.push({
      id,
      status: 'changed',
      enabled: { from: ha.enabled, to: hb.enabled },
      detected: { from: ha.detected, to: hb.detected },
      skills,
      agents,
      mcp,
    });
  }
  const hub = {};
  let hubChanged = false;
  for (const field of ['skills', 'agents', 'mcp', 'setups', 'profiles']) {
    const diff = diffLists((a.hub && a.hub[field]) || [], (b.hub && b.hub[field]) || []);
    hub[field] = diff;
    if (diff.added.length || diff.removed.length) hubChanged = true;
  }
  return {
    harnesses,
    hub,
    summary: { changedHarnesses: harnesses.length, hubChanged },
  };
}

function isValidSnapshotShape(obj) {
  if (!isPlainObject(obj) || obj.version !== ENV_SNAPSHOT_VERSION) return false;
  if (!Array.isArray(obj.harnesses) || !isPlainObject(obj.hub)) return false;
  for (const h of obj.harnesses) {
    if (!isPlainObject(h) || typeof h.id !== 'string') return false;
    if (!Array.isArray(h.skills) || !Array.isArray(h.agents) || !Array.isArray(h.mcp)) return false;
  }
  return true;
}

function readEnvSnapshotFile(file) {
  const st = lstatOrNull(file);
  if (!st) {
    const e = new Error('not-found');
    e.code = 'ENV_NOT_FOUND';
    throw e;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    const e = new Error('invalid');
    e.code = 'ENV_INVALID';
    throw e;
  }
  const read = loadJsonFile(file);
  if (read.error || !read.exists || !isValidSnapshotShape(read.value)) {
    const e = new Error('invalid');
    e.code = 'ENV_INVALID';
    throw e;
  }
  return read.value;
}

function listOrDash(items) {
  return items && items.length > 0 ? items.join(', ') : '-';
}

function harnessDetail(entry, lang) {
  const parts = [];
  if (entry.enabled.from !== entry.enabled.to) {
    parts.push(`enabled: ${entry.enabled.from} → ${entry.enabled.to}`);
  }
  if (entry.detected.from !== entry.detected.to) {
    parts.push(`detected: ${entry.detected.from} → ${entry.detected.to}`);
  }
  for (const [field, label] of [['skills', 'skills'], ['agents', 'agents'], ['mcp', 'mcp']]) {
    const d = entry[field];
    if (d.added.length) parts.push(`${label} ${t(lang, 'env.listAdded', { items: d.added.join(', ') })}`);
    if (d.removed.length) parts.push(`${label} ${t(lang, 'env.listRemoved', { items: d.removed.join(', ') })}`);
  }
  return parts.join('; ');
}

function cmdEnvSnapshot({ resolved = resolveConfig(), json = false, out = null, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const snap = collectEnvSnapshot({ resolved, now });
  if (out) {
    const st = lstatOrNull(out);
    if (st && (st.isSymbolicLink() || !st.isFile())) {
      errorLog(t(lang, 'env.targetSymlink', { path: out }));
      return 1;
    }
    try {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(snap, null, 2) + '\n');
    } catch (err) {
      errorLog(t(lang, 'env.writeFailed', { message: err && err.message ? err.message : String(err) }));
      return 1;
    }
  }
  if (json) {
    log(JSON.stringify(snap, null, 2));
  } else {
    log(t(lang, 'env.snapshotHeader', { harnesses: snap.harnesses.length, skills: snap.hub.skills.length }));
    for (const h of snap.harnesses) {
      log(t(lang, 'env.harnessLine', {
        id: h.id,
        enabled: h.enabled ? 'yes' : 'no',
        detected: h.detected ? 'yes' : 'no',
        skills: h.skills.length,
        agents: h.agents.length,
        mcp: h.mcp.length,
      }));
    }
    if (out) log(t(lang, 'env.written', { path: out }));
  }
  return 0;
}

function cmdEnvCompare({ fileA, fileB = null, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (typeof fileA !== 'string' || !fileA) {
    errorLog(t(lang, 'env.notFound', { path: String(fileA || '') }));
    return 1;
  }
  let a;
  try {
    a = readEnvSnapshotFile(fileA);
  } catch (err) {
    errorLog(t(lang, err && err.code === 'ENV_NOT_FOUND' ? 'env.notFound' : 'env.invalidSnapshot', { path: fileA }));
    return 1;
  }
  let b;
  let toLabel = 'current';
  if (fileB) {
    try {
      b = readEnvSnapshotFile(fileB);
    } catch (err) {
      errorLog(t(lang, err && err.code === 'ENV_NOT_FOUND' ? 'env.notFound' : 'env.invalidSnapshot', { path: fileB }));
      return 1;
    }
    toLabel = fileB;
  } else {
    b = collectEnvSnapshot({ resolved, now });
  }
  const diff = diffEnvSnapshots(a, b);
  const out = { from: fileA, to: toLabel, ...diff };
  if (json) {
    log(JSON.stringify(out, null, 2));
    return 0;
  }
  const hasChanges = diff.harnesses.length > 0 || diff.summary.hubChanged;
  if (!hasChanges) {
    log(t(lang, 'env.noDifferences'));
    return 0;
  }
  log(t(lang, 'env.compareHeader', { from: fileA, to: toLabel }));
  for (const entry of diff.harnesses) {
    log(t(lang, 'env.harnessChange', { id: entry.id, detail: harnessDetail(entry, lang) }));
  }
  for (const field of ['skills', 'agents', 'mcp', 'setups', 'profiles']) {
    const d = diff.hub[field];
    if (!d.added.length && !d.removed.length) continue;
    const parts = [];
    if (d.added.length) parts.push(t(lang, 'env.listAdded', { items: d.added.join(', ') }));
    if (d.removed.length) parts.push(t(lang, 'env.listRemoved', { items: d.removed.join(', ') }));
    log(t(lang, 'env.hubChange', { field, detail: parts.join('; ') }));
  }
  return 0;
}

module.exports = {
  ENV_SNAPSHOT_VERSION,
  collectEnvSnapshot,
  diffEnvSnapshots,
  readEnvSnapshotFile,
  cmdEnvSnapshot,
  cmdEnvCompare,
};
