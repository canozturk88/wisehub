'use strict';
// wisehub — setup uninstall: kurulumun tersi. Varsayılan önizleme; --apply yazar.
// Sıfır bağımlılık, Node >= 22. Ağ yok; yalnız hub + yerel harness dosyaları okunur/yazılır.
//
// Kaldırılanlar (yalnız bu setup'ın kurduğu ve içerikleri hâlâ kurulumla aynı olanlar):
//   (a) hub skill'leri: .skill-lock.json girdisi source: 'setup:<ad>' ve sha256 parmak izi eşleşiyor
//   (b) harness agent dosyaları: hub agent dosyasıyla birebir aynı olanlar
//   (c) harness MCP girdileri: hub tanımıyla (${VAR} genişletilmiş) aynı olanlar
//   (d) lock girdileri
// Hub katalog dosyaları (setups/, mcp/, agents/) hub'da kalır. Farklılaşmış içerik asla silinmez (skip-modified).
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { loadCatalog, findCatalogEntry } = require('./setups.js');
const { fingerprintSkillDir } = require('./versioning.js');
const { validateAgentFile, agentFileForHarness, sameText } = require('./agents.js');
const { stripMcpDef, expandMcpEnv, readMcpConfig, deepEqual } = require('./mcp.js');
const { readTomlMcpConfig, parseTomlMcpServers } = require('./toml.js');
const { writeFileAtomic, writeJsonAtomic, backupFile, backupTree, appendJournal } = require('./safe-write.js');
const { cmdSync } = require('./sync.js');
const { t } = require('./messages.js');

// Plan aksiyonları bu çalışmada hiçbir şey yazmaz; yalnız listelenir.
const INFO_KINDS = new Set([
  'hub-skill-skip-modified', 'hub-skill-skip-unknown-content', 'hub-skill-skip-link', 'hub-skill-absent', 'hub-skill-skip-foreign',
  'harness-agent-skip-modified', 'harness-agent-skip-unknown-content', 'harness-agent-skip-link', 'harness-agent-absent', 'harness-agent-unsupported',
  'harness-mcp-skip-modified', 'harness-mcp-skip-unknown-content', 'harness-mcp-skip-env', 'harness-mcp-skip-link', 'harness-mcp-absent', 'harness-mcp-unsupported',
]);
const WRITE_KINDS = new Set(['hub-skill-remove', 'harness-agent-remove', 'harness-mcp-remove', 'hub-lock-remove-entries']);
const FAILURE_KINDS = new Set(['lock-invalid', 'mcp-config-invalid']);

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isSymlink(p) {
  const st = lstatOrNull(p);
  return !!(st && st.isSymbolicLink());
}

function readTextOrNull(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// keyPath boyunca in; sunucu girdisi yoksa { present: false }.
function findMcpEntry(config, keyPath, serverName) {
  let node = config;
  for (const key of keyPath) {
    if (!isPlainObject(node) || !Object.prototype.hasOwnProperty.call(node, key)
      || node[key] === null || node[key] === undefined) {
      return { present: false, conflict: false };
    }
    node = node[key];
  }
  if (!isPlainObject(node)) return { present: false, conflict: true };
  if (!Object.prototype.hasOwnProperty.call(node, serverName)) return { present: false, conflict: false };
  return { present: true, value: node[serverName] };
}

// Kaynak (hub dışı) öğe symlink ise reddedilir; kaynak yoksa hub dosyasına düşülür.
function selectItemFile(entry, sourceFile, hubFile) {
  if (entry.source !== 'hub') {
    if (isSymlink(sourceFile)) return { invalid: 'symlink' };
    if (fs.existsSync(sourceFile)) return { file: sourceFile };
  }
  if (fs.existsSync(hubFile)) return { file: hubFile };
  return { missing: true };
}

function planSetupUninstall({ resolved = resolveConfig(), name, env = process.env } = {}) {
  const lang = langOf(resolved);
  const paths = resolved.paths;
  const { setups } = loadCatalog({ config: resolved.config, paths });
  let entry = null;
  try {
    entry = findCatalogEntry(setups, name);
  } catch {
    entry = null;
  }
  if (!entry) return { ok: false, error: 'setup-not-found' };
  const setup = entry.setup;
  const setupSource = `setup:${setup.name}`;
  const actions = [];
  const harnesses = resolveHarnesses({
    config: resolved.config, paths, homeDir: paths.home, legacy: resolved.legacy,
  }).filter(h => h && h.enabled);

  // --- Lock: kurulum kayıtları (.skill-lock.json: source/sourceType/installedAt/sha256/version) ---
  // Not: hub.lock.json (versioning) farklı bir dosyadır; burada yalnız kurulum kaynak kaydı okunur.
  const lockFile = paths.lockFile;
  const lockIo = loadJsonFile(lockFile);
  const lockExists = !!lockIo.exists;
  let lockSkills = {};
  let lockInvalid = null;
  if (lockExists) {
    if (lockIo.error) lockInvalid = lockIo.error;
    else if (!isPlainObject(lockIo.value)) lockInvalid = 'invalid-lock';
    else if (lockIo.value.skills !== undefined && !isPlainObject(lockIo.value.skills)) lockInvalid = 'invalid-lock';
    else lockSkills = lockIo.value.skills || {};
  }
  if (lockInvalid) {
    actions.push({ kind: 'lock-invalid', name: path.basename(lockFile), error: lockInvalid });
  }

  // --- (a) Hub skill'leri ---
  const lockRemovals = [];
  for (const skillName of setup.skills || []) {
    const dir = path.join(paths.skillsDir, skillName);
    const entryLock = isPlainObject(lockSkills) ? lockSkills[skillName] : null;
    if (!entryLock) continue; // bu setup tarafından kurulmamış (lock kaydı yok)
    if (entryLock.source !== setupSource) {
      actions.push({ kind: 'hub-skill-skip-foreign', name: skillName, source: entryLock.source });
      continue;
    }
    // Lock girdisi yalnız skill gerçekten kaldırıldığında (veya dizin zaten yoksa) silinir; korunan içerik kaybı yaşanmaz.
    if (isSymlink(dir)) {
      actions.push({ kind: 'hub-skill-skip-link', name: skillName, dir });
      continue;
    }
    if (!fs.existsSync(dir)) {
      actions.push({ kind: 'hub-skill-absent', name: skillName, dir });
      lockRemovals.push(skillName);
      continue;
    }
    if (!entryLock.sha256) {
      actions.push({ kind: 'hub-skill-skip-unknown-content', name: skillName, dir });
      continue;
    }
    const current = fingerprintSkillDir(dir);
    if (current !== entryLock.sha256) {
      actions.push({ kind: 'hub-skill-skip-modified', name: skillName, dir });
      continue;
    }
    actions.push({ kind: 'hub-skill-remove', name: skillName, dir });
    lockRemovals.push(skillName);
  }

  // --- (b) Harness agent dosyaları ---
  for (const agentName of setup.agents || []) {
    const sourceAgentFile = path.join(entry.sourceDir, 'agents', `${agentName}.md`);
    const hubAgentFile = path.join(paths.agentsDir, `${agentName}.md`);
    const sel = selectItemFile(entry, sourceAgentFile, hubAgentFile);
    let text = null;
    let parsed = null;
    if (!sel.missing && !sel.invalid) {
      try {
        text = fs.readFileSync(sel.file, 'utf8');
        parsed = validateAgentFile(text, { expectedName: agentName });
      } catch {
        text = null;
      }
    }
    for (const h of harnesses) {
      if (!h.agentsDir) {
        actions.push({ kind: 'harness-agent-unsupported', harness: h.id, name: agentName });
        continue;
      }
      const af = text === null ? null : agentFileForHarness(h, agentName, { text, parsed });
      const file = path.join(h.agentsDir, af ? af.fileName : `${agentName}.md`);
      if (isSymlink(file)) {
        actions.push({ kind: 'harness-agent-skip-link', harness: h.id, name: agentName, file });
      } else if (!fs.existsSync(file)) {
        actions.push({ kind: 'harness-agent-absent', harness: h.id, name: agentName, file });
      } else if (!af) {
        actions.push({ kind: 'harness-agent-skip-unknown-content', harness: h.id, name: agentName, file });
      } else {
        const existing = readTextOrNull(file);
        if (existing !== null && sameText(existing, af.content)) {
          actions.push({ kind: 'harness-agent-remove', harness: h.id, name: agentName, file });
        } else {
          actions.push({ kind: 'harness-agent-skip-modified', harness: h.id, name: agentName, file });
        }
      }
    }
  }

  // --- (c) Harness MCP girdileri ---
  // Aynı config dosyasından birden çok sunucu kaldırılınca her kaldırma birikir; apply son hali yazar.
  const pendingMcp = new Map();
  const mcpRemovable = [];
  for (const serverName of setup.mcp || []) {
    const sourceMcpFile = path.join(entry.sourceDir, 'mcp', `${serverName}.json`);
    const hubMcpFile = path.join(paths.mcpDir, `${serverName}.json`);
    const sel = selectItemFile(entry, sourceMcpFile, hubMcpFile);
    let server = null;
    if (!sel.missing && !sel.invalid) {
      try {
        server = stripMcpDef(JSON.parse(fs.readFileSync(sel.file, 'utf8'))).server;
      } catch {
        server = null;
      }
    }
    for (const h of harnesses) {
      if (!h.mcp || (h.mcp.format !== 'json' && h.mcp.format !== 'toml')) {
        actions.push({ kind: 'harness-mcp-unsupported', harness: h.id, name: serverName });
        continue;
      }
      if (isSymlink(h.mcp.configPath)) {
        actions.push({ kind: 'harness-mcp-skip-link', harness: h.id, name: serverName, file: h.mcp.configPath });
        continue;
      }
      if (!server) {
        actions.push({ kind: 'harness-mcp-skip-unknown-content', harness: h.id, name: serverName, file: h.mcp.configPath });
        continue;
      }
      const ex = expandMcpEnv(server, env);
      if (ex.missing.length) {
        actions.push({ kind: 'harness-mcp-skip-env', harness: h.id, name: serverName, file: h.mcp.configPath, vars: ex.missing });
        continue;
      }
      let cfgState = pendingMcp.get(h.mcp.configPath);
      if (!cfgState) {
        if (h.mcp.format === 'toml') {
          const cfg = readTomlMcpConfig(h.mcp.configPath, h.mcp.keyPath);
          cfgState = cfg.ok ? { ok: true, format: 'toml', exists: cfg.exists, content: cfg.exists ? cfg.text : '' } : { ok: false, format: 'toml', error: cfg.error };
        } else {
          const cfg = readMcpConfig(h.mcp.configPath);
          cfgState = cfg.ok ? { ok: true, format: 'json', exists: cfg.exists, value: cfg.value || {} } : { ok: false, format: 'json', error: cfg.error };
        }
        pendingMcp.set(h.mcp.configPath, cfgState);
      }
      if (!cfgState.ok) {
        actions.push({ kind: 'mcp-config-invalid', harness: h.id, name: serverName, file: h.mcp.configPath, error: cfgState.error });
        continue;
      }
      if (!cfgState.exists) {
        actions.push({ kind: 'harness-mcp-absent', harness: h.id, name: serverName, file: h.mcp.configPath });
        continue;
      }
      if (h.mcp.format === 'toml') {
        const parsed = parseTomlMcpServers(cfgState.content, h.mcp.keyPath);
        if (!parsed.ok) {
          actions.push({ kind: 'mcp-config-invalid', harness: h.id, name: serverName, file: h.mcp.configPath, error: parsed.error });
          continue;
        }
        const current = parsed.servers[serverName];
        if (current === undefined) {
          actions.push({ kind: 'harness-mcp-absent', harness: h.id, name: serverName, file: h.mcp.configPath });
          continue;
        }
        if (!deepEqual(current, ex.server)) {
          actions.push({ kind: 'harness-mcp-skip-modified', harness: h.id, name: serverName, file: h.mcp.configPath });
          continue;
        }
        const toml = require('./toml.js');
        if (typeof toml.removeTomlMcpServer !== 'function') {
          actions.push({ kind: 'harness-mcp-unsupported', harness: h.id, name: serverName, file: h.mcp.configPath, reason: 'remove-unsupported' });
          continue;
        }
        let removed;
        try {
          removed = toml.removeTomlMcpServer(cfgState.content, h.mcp.keyPath, serverName);
        } catch (e) {
          actions.push({ kind: 'harness-mcp-unsupported', harness: h.id, name: serverName, file: h.mcp.configPath, reason: 'cannot-rewrite', error: e && e.message ? e.message : String(e) });
          continue;
        }
        if (removed.status === 'absent') {
          actions.push({ kind: 'harness-mcp-absent', harness: h.id, name: serverName, file: h.mcp.configPath });
          continue;
        }
        cfgState.content = removed.content;
        actions.push({ kind: 'harness-mcp-remove', harness: h.id, name: serverName, file: h.mcp.configPath, format: 'toml', content: removed.content });
        mcpRemovable.push(serverName);
        continue;
      }
      const found = findMcpEntry(cfgState.value, h.mcp.keyPath, serverName);
      if (found.conflict) {
        actions.push({ kind: 'mcp-config-invalid', harness: h.id, name: serverName, file: h.mcp.configPath, error: 'keyPath conflict' });
        continue;
      }
      if (!found.present) {
        actions.push({ kind: 'harness-mcp-absent', harness: h.id, name: serverName, file: h.mcp.configPath });
        continue;
      }
      if (!deepEqual(found.value, ex.server)) {
        actions.push({ kind: 'harness-mcp-skip-modified', harness: h.id, name: serverName, file: h.mcp.configPath });
        continue;
      }
      const mcp = require('./mcp.js');
      if (typeof mcp.removeMcpServer !== 'function') {
        actions.push({ kind: 'harness-mcp-unsupported', harness: h.id, name: serverName, file: h.mcp.configPath, reason: 'remove-unsupported' });
        continue;
      }
      let removed;
      try {
        removed = mcp.removeMcpServer(cfgState.value, h.mcp.keyPath, serverName);
      } catch (e) {
        actions.push({ kind: 'mcp-config-invalid', harness: h.id, name: serverName, file: h.mcp.configPath, error: e && e.message ? e.message : String(e) });
        continue;
      }
      if (removed.status === 'absent') {
        actions.push({ kind: 'harness-mcp-absent', harness: h.id, name: serverName, file: h.mcp.configPath });
        continue;
      }
      cfgState.value = removed.config;
      actions.push({ kind: 'harness-mcp-remove', harness: h.id, name: serverName, file: h.mcp.configPath, format: 'json', config: removed.config });
      mcpRemovable.push(serverName);
    }
  }

  // --- (d) Lock girdileri ---
  if (lockRemovals.length > 0 && !lockInvalid) {
    actions.push({ kind: 'hub-lock-remove-entries', names: lockRemovals, file: lockFile });
  }

  return { ok: true, setupName: setup.name, source: entry.source, actions, lockFile };
}

function sanitizeAction(a) {
  if (!a || typeof a !== 'object') return null;
  const out = { kind: a.kind };
  for (const field of ['harness', 'name', 'names', 'vars', 'reason', 'error', 'source', 'file', 'dir']) {
    if (a[field] !== undefined) out[field] = a[field];
  }
  return out;
}

function actionDetail(a, lang) {
  if (!a) return '';
  const d = (key, params) => t(lang, `setup2.uninstall.detail.${key}`, params || {});
  switch (a.kind) {
    case 'hub-skill-skip-modified':
    case 'harness-agent-skip-modified':
    case 'harness-mcp-skip-modified':
      return d('modified');
    case 'hub-skill-skip-unknown-content':
    case 'harness-agent-skip-unknown-content':
    case 'harness-mcp-skip-unknown-content':
      return d('unknown');
    case 'harness-mcp-skip-env':
      return d('env', { vars: Array.isArray(a.vars) ? a.vars.join(', ') : '' });
    case 'hub-skill-skip-foreign':
      return d('foreign', { source: a.source || '?' });
    case 'harness-mcp-unsupported':
      return a.reason ? d('reason', { reason: a.reason }) : '';
    case 'lock-invalid':
    case 'mcp-config-invalid':
      return a.error ? d('error', { error: a.error }) : '';
    default:
      return '';
  }
}

function logActionLine(a, { icon, lang, log }) {
  log(t(lang, 'setup.action', {
    icon,
    kind: a.kind,
    harness: a.harness ? `[${a.harness}] ` : '',
    name: a.names ? a.names.join(', ') : (a.name || ''),
    detail: actionDetail(a, lang),
  }));
}

function applyUninstallPlan(plan, { resolved, now = new Date(), log = () => {} } = {}) {
  const lang = langOf(resolved);
  const backupRoot = resolved.paths.backupDir;
  const done = [];
  const failed = [];
  const skipped = [];
  const backups = [];
  const backedUp = new Map();
  const actions = Array.isArray(plan && plan.actions) ? plan.actions : [];
  const backupOnce = (original, segments, tree = false) => {
    if (backedUp.has(original)) return backedUp.get(original);
    let out;
    try {
      const res = tree
        ? backupTree(original, { backupDir: backupRoot, segments })
        : backupFile(original, { backupDir: backupRoot, segments });
      out = { backup: res.backup, status: res.status };
    } catch (e) {
      out = { backup: null, status: 'unsafe', error: e && e.message ? e.message : String(e) };
    }
    backedUp.set(original, out);
    if (out.backup) backups.push({ original, backup: out.backup });
    return out;
  };
  const emit = (icon, a, detail = '') => {
    log(t(lang, 'setup.action', {
      icon, kind: a.kind, harness: a.harness ? `[${a.harness}] ` : '',
      name: a.names ? a.names.join(', ') : (a.name || ''), detail,
    }));
  };

  if (actions.some(a => a && FAILURE_KINDS.has(a.kind))) {
    for (const a of actions.filter(x => x && FAILURE_KINDS.has(x.kind))) {
      failed.push(a);
      emit('✗', a, actionDetail(a, lang));
    }
    return { done: [], failed, skipped: [], backups: [], journal: null };
  }

  for (const a of actions) {
    if (!a || typeof a.kind !== 'string') {
      if (a) failed.push(a);
      continue;
    }
    if (INFO_KINDS.has(a.kind)) {
      skipped.push(a);
      continue;
    }
    if (!WRITE_KINDS.has(a.kind)) {
      failed.push(a);
      emit('✗', a);
      continue;
    }
    try {
      switch (a.kind) {
        case 'hub-skill-remove': {
          if (isSymlink(a.dir)) throw new Error('unsafe-target: symlink');
          if (!fs.existsSync(a.dir)) {
            skipped.push({ ...a, kind: 'hub-skill-absent' });
            continue;
          }
          const b = backupOnce(a.dir, ['hub', a.name], true);
          if (!b.backup) throw new Error(`backup-${b.status}`);
          fs.rmSync(a.dir, { recursive: true, force: true });
          break;
        }
        case 'harness-agent-remove': {
          if (isSymlink(a.file)) throw new Error('unsafe-target: symlink');
          if (!fs.existsSync(a.file)) {
            skipped.push({ ...a, kind: 'harness-agent-absent' });
            continue;
          }
          const b = backupOnce(a.file, ['uninstall', a.harness, path.basename(a.file)]);
          if (!b.backup) throw new Error(`backup-${b.status}`);
          fs.rmSync(a.file, { force: true });
          break;
        }
        case 'harness-mcp-remove': {
          if (isSymlink(a.file)) throw new Error('unsafe-target: symlink');
          if (!fs.existsSync(a.file)) {
            skipped.push({ ...a, kind: 'harness-mcp-absent' });
            continue;
          }
          const b = backupOnce(a.file, ['uninstall', a.harness, path.basename(a.file)]);
          if (!b.backup) throw new Error(`backup-${b.status}`);
          writeFileAtomic(a.file, a.format === 'toml' ? a.content : `${JSON.stringify(a.config, null, 2)}\n`, 'utf8');
          break;
        }
        case 'hub-lock-remove-entries': {
          if (!fs.existsSync(a.file)) {
            skipped.push(a);
            continue;
          }
          const b = backupOnce(a.file, ['hub', path.basename(a.file)]);
          if (!b.backup) throw new Error(`backup-${b.status}`);
          const read = loadJsonFile(a.file);
          const lock = read.exists && !read.error && isPlainObject(read.value) ? read.value : { version: 1, skills: {} };
          if (!isPlainObject(lock.skills)) lock.skills = {};
          for (const n of a.names || []) delete lock.skills[n];
          writeJsonAtomic(a.file, lock, 'utf8');
          log(t(lang, 'setup2.uninstall.lockUpdate', { names: (a.names || []).join(', ') }));
          break;
        }
        default:
          failed.push(a);
          emit('✗', a);
          continue;
      }
      done.push(a);
      emit('✓', a, actionDetail(a, lang));
    } catch (e) {
      failed.push({ ...a, error: e && e.message ? e.message : String(e) });
      emit('✗', a, `: ${e && e.message ? e.message : String(e)}`);
    }
  }

  let journal = null;
  if (done.length > 0 && backups.length) {
    journal = appendJournal({
      backupDir: backupRoot, command: 'setup uninstall', entries: backups, created: [], now,
      extra: { setup: plan.setupName },
    });
    if (journal.ok) log(t(lang, 'setup2.journal', journal));
    else log(t(lang, 'setup2.journalFailed', { error: journal.error }));
  }
  return { done, failed, skipped, backups, journal };
}

/**
 * setup uninstall <name> [--apply] [--json]: varsayılan önizleme. --apply: dosya başına bir yedek, atomik yazma,
 * tek geri alma kaydı (command: 'setup uninstall'), ardından otomatik sync ölü linkleri temizler.
 * Bilinmeyen setup → setup-not-found, exit 1.
 */
function cmdSetupUninstall({
  name, apply = false, json = false, log = console.log, err = console.error, resolved = resolveConfig(),
  env = process.env, syncImpl, now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const plan = planSetupUninstall({ resolved, name, env });
  if (!plan.ok) {
    if (json) log(JSON.stringify({ ok: false, error: plan.error, name }, null, 2));
    err(t(lang, 'setup.notFound', { name }));
    return 1;
  }
  const lines = [];
  const out = json ? (...a) => lines.push(a.join(' ')) : log;
  for (const a of plan.actions) {
    logActionLine(a, { icon: FAILURE_KINDS.has(a.kind) ? '✗' : '•', lang, log: out });
  }
  const planFailed = plan.actions.filter(a => FAILURE_KINDS.has(a.kind)).length;
  const result = {
    ok: true,
    name: plan.setupName,
    source: plan.source,
    applied: !!apply,
    actions: plan.actions.map(sanitizeAction),
    done: [],
    failed: planFailed ? plan.actions.filter(a => FAILURE_KINDS.has(a.kind)).map(sanitizeAction) : [],
    skipped: plan.actions.filter(a => INFO_KINDS.has(a.kind)).map(sanitizeAction),
    backups: [],
    syncCode: null,
  };
  if (planFailed > 0) {
    if (json) log(JSON.stringify(result, null, 2));
    return 1;
  }
  if (!apply) {
    out(t(lang, 'setup2.uninstall.previewHint', { name }));
    if (json) log(JSON.stringify(result, null, 2));
    return 0;
  }

  const res = applyUninstallPlan(plan, { resolved, now, log: out });
  const syncCode = res.done.some(a => a.kind === 'hub-skill-remove' || a.kind === 'harness-agent-remove')
    ? (syncImpl ? syncImpl(resolved) : cmdSync({ resolved, log: out }))
    : 0;
  result.done = res.done.map(sanitizeAction);
  result.failed = res.failed.map(sanitizeAction);
  result.skipped = res.skipped.map(sanitizeAction);
  result.backups = res.backups;
  result.syncCode = syncCode;
  out(t(lang, 'setup2.uninstall.applied', { name: plan.setupName, done: res.done.length, failed: res.failed.length, skipped: res.skipped.length }));
  if (json) log(JSON.stringify(result, null, 2));
  return (res.failed.length || syncCode) ? 1 : 0;
}

module.exports = {
  INFO_KINDS,
  WRITE_KINDS,
  FAILURE_KINDS,
  planSetupUninstall,
  applyUninstallPlan,
  actionDetail,
  cmdSetupUninstall,
};
