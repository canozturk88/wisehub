'use strict';
// wisehub — mcp remove (F04): hub tanımına eş düşen MCP girdilerini harness config'lerinden kaldırır.
// Önizleme varsayılan; --apply yedekler (backupFile, ezmeyen), atomik yazar (writeFileAtomic) ve geri alma
// günlüğüne bir kayıt ekler. Bozuk config'e ve symlink'e asla dokunulmaz. Hub'daki mcp/<ad>.json bir katalog
// düzenlemesidir; removeHubDefinition verilmedikçe korunur. Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { stripMcpDef, expandMcpEnv, readMcpConfig, removeMcpServer, deepEqual } = require('./mcp.js');
const { readTomlMcpConfig, toTomlMcpServer, removeTomlMcpServer } = require('./toml.js');
const { isValidName } = require('./setups.js');
const { writeFileAtomic, writeJsonAtomic, backupFile, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const REMOVE_COMMAND = 'mcp remove';

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function keyPathOf(h) {
  return Array.isArray(h.mcp.keyPath) ? h.mcp.keyPath : [];
}

// --- harness seçimi (--harness a,b) ---

function selectHarnesses({ resolved, harnessIds }) {
  const all = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: (resolved.paths || {}).home,
    legacy: !!resolved.legacy,
  });
  if (harnessIds === null || harnessIds === undefined) {
    return { ok: true, harnesses: all.filter((h) => h && h.enabled), explicit: false };
  }
  const ids = (Array.isArray(harnessIds) ? harnessIds : String(harnessIds).split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (ids.length === 0) return { ok: false, error: 'unknown-harness', id: '' };
  const byId = new Map(all.map((h) => [h.id, h]));
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (!byId.has(id)) return { ok: false, error: 'unknown-harness', id };
    // Açıkça istenen harness etkin olmasa da işlenir (config dosyası yine de girdi içerebilir).
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(byId.get(id));
  }
  return { ok: true, harnesses: out, explicit: true };
}

// --- eşleşme: kurulu girdi hub tanımına eş mi? ---

// Hub alanlarının tümü eşit olmalı; kullanıcının eklediği başka anahtarlar (enabled, cwd, …) eşleşmeyi bozmaz,
// ama raporlanır. Hub'da olup config'de farklı/sıkıntılı olan anahtarlar = değişiklik.
function compareEntries(installed, hubServer) {
  if (!isPlainObject(installed)) return { matches: false, changedKeys: ['(not an object)'], extraKeys: [] };
  const changedKeys = [];
  for (const key of Object.keys(hubServer)) {
    if (!hasOwn(installed, key) || !deepEqual(installed[key], hubServer[key])) changedKeys.push(key);
  }
  const extraKeys = Object.keys(installed).filter((key) => !hasOwn(hubServer, key)).sort();
  return { matches: changedKeys.length === 0, changedKeys, extraKeys };
}

function jsonContainer(value, keyPath) {
  let node = value;
  for (const key of keyPath) {
    if (!isPlainObject(node) || !hasOwn(node, key) || node[key] === null || node[key] === undefined) return null;
    node = node[key];
  }
  return isPlainObject(node) ? node : undefined; // null: yol yok; undefined: yol nesne değil
}

function planJsonHarness(h, name, ex) {
  const file = h.mcp.configPath;
  const keyPath = keyPathOf(h);
  const read = readMcpConfig(file);
  if (!read.ok) return { action: 'invalid-config', harness: h.id, file, error: read.error || 'invalid config' };
  if (!read.exists) return { action: 'absent', harness: h.id, file };
  if (ex.missing.length) {
    return { action: 'skip-env-missing', harness: h.id, file, vars: [...ex.missing] };
  }
  const container = jsonContainer(read.value, keyPath);
  if (container === undefined) {
    return { action: 'invalid-config', harness: h.id, file, error: `"${keyPath.join('.') || 'mcpServers'}" must be a JSON object` };
  }
  if (container === null || !hasOwn(container, name)) return { action: 'absent', harness: h.id, file };
  const cmp = compareEntries(container[name], ex.server);
  if (!cmp.matches) {
    return { action: 'skip-modified', harness: h.id, file, keys: cmp.changedKeys.join(', ') };
  }
  return { action: 'remove', harness: h.id, file, format: 'json', keyPath, extraKeys: cmp.extraKeys };
}

function planTomlHarness(h, name, ex) {
  const file = h.mcp.configPath;
  const keyPath = keyPathOf(h);
  const read = readTomlMcpConfig(file, keyPath);
  if (!read.ok) return { action: 'invalid-config', harness: h.id, file, error: read.error || 'invalid config' };
  if (!read.exists) return { action: 'absent', harness: h.id, file };
  let outcome;
  try {
    outcome = removeTomlMcpServer(read.text, keyPath, name);
  } catch (e) {
    return { action: 'skip-unsafe', harness: h.id, file, error: e && e.message ? e.message : String(e) };
  }
  if (outcome.status === 'absent') return { action: 'absent', harness: h.id, file };
  if (ex.missing.length) {
    return { action: 'skip-env-missing', harness: h.id, file, vars: [...ex.missing] };
  }
  let fields;
  try {
    fields = toTomlMcpServer(ex.server);
  } catch (e) {
    return { action: 'skip-unsafe', harness: h.id, file, error: e && e.message ? e.message : String(e) };
  }
  const installed = read.servers[name];
  if (!hasOwn(read.servers, name)) return { action: 'absent', harness: h.id, file };
  const cmp = compareEntries(installed, fields);
  if (!cmp.matches) {
    return { action: 'skip-modified', harness: h.id, file, keys: cmp.changedKeys.join(', ') };
  }
  return { action: 'remove', harness: h.id, file, format: 'toml', keyPath, extraKeys: cmp.extraKeys };
}

/**
 * Kaldırma planı. Sonuç: { ok: true, name, file, transport, actions } | { ok: false, error, ... }.
 * action.kind: remove | skip-modified | skip-env-missing | skip-link | skip-unsafe | absent | invalid-config |
 *              unsupported | hub-definition-remove
 */
function planMcpRemove({
  resolved = resolveConfig(),
  name,
  harnessIds = null,
  env = process.env,
  removeHubDefinition = false,
} = {}) {
  const paths = (resolved && resolved.paths) || {};
  const safeEnv = env && typeof env === 'object' ? env : {};
  if (!isValidName(name)) return { ok: false, error: 'mcp-not-found', name: String(name == null ? '' : name) };
  const file = typeof paths.mcpDir === 'string' ? path.join(paths.mcpDir, `${name}.json`) : null;
  const read = file ? loadJsonFile(file) : { exists: false };
  if (!read.exists) return { ok: false, error: 'mcp-not-found', name };
  let server;
  try {
    server = stripMcpDef(read.value).server;
  } catch (e) {
    return { ok: false, error: 'mcp-invalid', name, detail: e && e.message ? e.message : String(e) };
  }
  const selection = selectHarnesses({ resolved, harnessIds });
  if (!selection.ok) return selection;
  const ex = expandMcpEnv(server, safeEnv);

  const actions = [];
  for (const h of selection.harnesses) {
    if (!h.mcp || (h.mcp.format !== 'json' && h.mcp.format !== 'toml')) {
      if (selection.explicit) actions.push({ action: 'unsupported', harness: h.id });
      continue;
    }
    const cfgFile = h.mcp.configPath;
    const st = lstatOrNull(cfgFile);
    if (st && (st.isSymbolicLink() || !st.isFile())) {
      actions.push({ action: 'skip-link', harness: h.id, file: cfgFile });
      continue;
    }
    actions.push(h.mcp.format === 'toml' ? planTomlHarness(h, name, ex) : planJsonHarness(h, name, ex));
  }
  if (removeHubDefinition) {
    const hubStat = lstatOrNull(file);
    actions.push({
      action: 'hub-definition-remove',
      file,
      skip: !!hubStat && hubStat.isSymbolicLink(),
    });
  }
  return { ok: true, name, file, transport: server.url ? 'http' : 'stdio', actions };
}

// --- apply ---

function applyRemoveAction(a, backupDir, planName) {
  if (a.format === 'toml') {
    const read = readTomlMcpConfig(a.file, a.keyPath);
    if (!read.ok) throw new Error(read.error || 'invalid config');
    const outcome = removeTomlMcpServer(read.exists ? read.text : '', a.keyPath, planName);
    if (outcome.status === 'absent') return { status: 'absent' };
    const backup = backupFile(a.file, { backupDir, segments: ['mcp', a.harness, path.basename(a.file)] });
    if (!backup.backup) return { status: 'failed', error: `backup-${backup.status}` };
    writeFileAtomic(a.file, outcome.content, 'utf8');
    return { status: 'removed', backup: backup.backup };
  }
  const read = readMcpConfig(a.file);
  if (!read.ok) throw new Error(read.error || 'invalid config');
  const outcome = removeMcpServer(read.exists ? read.value : {}, a.keyPath, planName);
  if (outcome.status === 'absent') return { status: 'absent' };
  const backup = backupFile(a.file, { backupDir, segments: ['mcp', a.harness, path.basename(a.file)] });
  if (!backup.backup) return { status: 'failed', error: `backup-${backup.status}` };
  writeJsonAtomic(a.file, outcome.config);
  return { status: 'removed', backup: backup.backup };
}

function applyHubDefinitionRemove(a, backupDir) {
  if (a.skip) return { status: 'skipped', error: 'symlink' };
  const st = lstatOrNull(a.file);
  if (!st) return { status: 'absent' };
  if (!st.isFile()) return { status: 'skipped', error: 'unsafe' };
  const backup = backupFile(a.file, { backupDir, segments: ['hub', 'mcp', path.basename(a.file)] });
  if (!backup.backup) return { status: 'failed', error: `backup-${backup.status}` };
  fs.unlinkSync(a.file);
  return { status: 'removed', backup: backup.backup };
}

// Planı uygular: her dosya bir kez yedeklenir, atomik yazılır; işlem başına tek geri alma kaydı.
// results[i] plan.actions[i] ile hizalıdır: { outcome: removed|failed|skipped, backup?, error?, result? }.
function applyMcpRemove(plan, { resolved, now = new Date() } = {}) {
  const backupDir = (resolved && resolved.paths && resolved.paths.backupDir) || null;
  const results = [];
  const journalEntries = [];
  for (const a of plan.actions) {
    if (a.action === 'remove' || a.action === 'hub-definition-remove') {
      if (!backupDir) {
        results.push({ outcome: 'failed', error: 'missing-backup-dir' });
        continue;
      }
      let outcome;
      try {
        outcome = a.action === 'remove'
          ? applyRemoveAction(a, backupDir, plan.name)
          : applyHubDefinitionRemove(a, backupDir);
      } catch (e) {
        outcome = { status: 'failed', error: (e && e.code) || (e && e.message) || String(e) };
      }
      if (outcome.status === 'removed') {
        journalEntries.push({ original: a.file, backup: outcome.backup });
        results.push({ outcome: 'removed', backup: outcome.backup });
      } else if (outcome.status === 'absent') {
        results.push({ outcome: 'skipped', result: 'absent' });
      } else {
        results.push({ outcome: 'failed', error: outcome.error });
      }
      continue;
    }
    if (a.action === 'invalid-config') {
      results.push({ outcome: 'failed', error: a.error });
      continue;
    }
    results.push({ outcome: 'skipped' });
  }
  const decorate = (indices) => indices.map((i) => ({ ...plan.actions[i], ...results[i] }));
  const done = decorate(results.map((r, i) => (r.outcome === 'removed' ? i : -1)).filter((i) => i >= 0));
  const failed = decorate(results.map((r, i) => (r.outcome === 'failed' ? i : -1)).filter((i) => i >= 0));
  const skipped = decorate(results.map((r, i) => (r.outcome === 'skipped' ? i : -1)).filter((i) => i >= 0));
  let journal = { ok: false, error: 'nothing-to-journal' };
  if (journalEntries.length > 0) {
    journal = appendJournal({
      backupDir,
      command: REMOVE_COMMAND,
      entries: journalEntries,
      now,
      extra: { mcp: plan.name, harnesses: done.map((d) => d.harness).filter(Boolean).join(',') },
    });
  }
  return { results, done, failed, skipped, journal, backupDir };
}

// --- komut ---

function mapPlanError(lang, plan) {
  if (plan.error === 'mcp-not-found') return t(lang, 'mcp.notFound', { name: plan.name });
  if (plan.error === 'mcp-invalid') return t(lang, 'mcp.remove.error.invalid', { name: plan.name, detail: plan.detail });
  if (plan.error === 'unknown-harness') return t(lang, 'mcp.remove.error.unknownHarness', { id: plan.id });
  return t(lang, 'mcp.notFound', { name: plan.name });
}

function describeAction(a, lang, result) {
  switch (a.action) {
    case 'remove':
      return result === 'removed'
        ? t(lang, 'mcp.remove.line.removed', { name: a.name, harness: a.harness, file: a.file, backup: a.backup })
        : t(lang, 'mcp.remove.line.remove', { name: a.name, harness: a.harness, file: a.file });
    case 'hub-definition-remove':
      return result === 'removed'
        ? t(lang, 'mcp.remove.line.hub-definition-removed', { file: a.file, backup: a.backup })
        : t(lang, 'mcp.remove.line.hub-definition', { file: a.file });
    case 'skip-modified':
      return t(lang, 'mcp.remove.line.skip-modified', { name: a.name, harness: a.harness, keys: a.keys });
    case 'skip-env-missing':
      return t(lang, 'mcp.remove.line.skip-env-missing', { name: a.name, harness: a.harness, vars: a.vars.join(', ') });
    case 'skip-link':
      return t(lang, 'mcp.remove.line.skip-link', { name: a.name, harness: a.harness, file: a.file });
    case 'skip-unsafe':
      return t(lang, 'mcp.remove.line.skip-unsafe', { name: a.name, harness: a.harness, error: a.error });
    case 'absent':
      return t(lang, 'mcp.remove.line.absent', { name: a.name, harness: a.harness });
    case 'unsupported':
      return t(lang, 'mcp.remove.line.unsupported', { harness: a.harness });
    case 'invalid-config':
      return t(lang, 'mcp.remove.line.invalid-config', { harness: a.harness, file: a.file, error: a.error });
    default:
      return `${a.action} ${a.harness || ''} ${a.file || ''}`.trim();
  }
}

function publicAction(a) {
  const out = {};
  for (const key of ['action', 'harness', 'name', 'file', 'format', 'keys', 'extraKeys', 'vars', 'error', 'backup', 'result', 'outcome']) {
    if (a[key] !== undefined) out[key] = a[key];
  }
  return out;
}

function withNames(actions, name) {
  return actions.map((a) => (a.name === undefined && a.harness !== undefined ? { ...a, name } : a));
}

/**
 * `wisehub mcp remove <name> [--harness <id>] [--apply] [--json]`.
 * Önizleme varsayılan; --apply yedekler + yazar + günlüğe kaydeder. Çıkış: 0 tamam, 1 hata/geçersiz config.
 */
function cmdMcpRemove({
  name,
  harnessIds = null,
  apply = false,
  json = false,
  log = console.log,
  err = console.error,
  resolved = resolveConfig(),
  env = process.env,
  now = new Date(),
  removeHubDefinition = false,
} = {}) {
  const lang = langOf(resolved);
  const plan = planMcpRemove({ resolved, name, harnessIds, env, removeHubDefinition });
  if (!plan.ok) {
    err(mapPlanError(lang, plan));
    return 1;
  }
  plan.actions = withNames(plan.actions, plan.name);
  const result = apply ? applyMcpRemove(plan, { resolved, now }) : null;
  const exitCode = result ? (result.failed.length > 0 ? 1 : 0) : 0;

  if (json === true) {
    const payload = {
      applied: !!apply,
      name: plan.name,
      actions: plan.actions.map(publicAction),
    };
    if (result) {
      payload.done = result.done.map(publicAction);
      payload.failed = result.failed.map(publicAction);
      payload.skipped = result.skipped.map(publicAction);
      payload.backupDir = result.backupDir;
      payload.journal = result.journal && result.journal.ok ? { id: result.journal.id, file: result.journal.file } : result.journal;
    }
    log(JSON.stringify(payload, null, 2));
    return exitCode;
  }

  if (plan.actions.length === 0) {
    log(t(lang, 'mcp.remove.nothing', { name: plan.name }));
    return 0;
  }
  plan.actions.forEach((a, i) => {
    const r = result ? result.results[i] : null;
    if (r && r.outcome === 'failed' && a.action !== 'invalid-config') {
      log(t(lang, 'mcp.remove.line.failed', { harness: a.harness || '-', file: a.file, error: r.error }));
      return;
    }
    log(describeAction(a, lang, r ? r.outcome : null));
  });
  if (!apply) {
    log(t(lang, 'mcp.remove.preview', { name: plan.name }));
    if (!removeHubDefinition) log(t(lang, 'mcp.remove.hubKept', { file: plan.file }));
    return 0;
  }
  log(t(lang, 'mcp.remove.applied', {
    removed: result.done.length,
    failed: result.failed.length,
    skipped: result.skipped.length,
    backupDir: result.backupDir,
  }));
  return exitCode;
}

module.exports = {
  REMOVE_COMMAND,
  planMcpRemove,
  applyMcpRemove,
  cmdMcpRemove,
};
