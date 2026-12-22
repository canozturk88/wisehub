'use strict';
// wise-skill-hub — setup install plan/apply + show/install komutları.
// Sıfır bağımlılık, Node >= 22. Plan/apply/show/install ağa çıkmaz:
// yalnız hub + önbellekteki kaynaklar ve yerel dosyalar okunur/yazılır.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { dirHash, cmdSync } = require('./sync.js');
const { loadCatalog, findCatalogEntry } = require('./setups.js');
const { validateAgentFile, agentFileForHarness, sameText } = require('./agents.js');
const { stripMcpDef, expandMcpEnv, mergeMcpServer, readMcpConfig } = require('./mcp.js');
const { readTomlMcpConfig, mergeTomlMcpServer, toTomlMcpServer } = require('./toml.js');
const {
  readHubLock, buildLock, computeOutdated, diffLockSkills, fingerprintSkillDir, readSkillVersionFromDir,
} = require('./versioning.js');
const { t } = require('./messages.js');

const LOCK_FAILURE_KINDS = new Set(['lock-missing', 'lock-invalid', 'lock-mismatch']);
const FAILURE_KINDS = new Set(['item-missing', 'item-invalid', 'env-missing', 'mcp-config-invalid', ...LOCK_FAILURE_KINDS]);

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

function isDirectory(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function readTextOrNull(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// Kaynak (hub dışı) öğe symlink ise reddedilir; kaynak dosya yoksa hub dosyasına düşülür.
function selectItemFile(entry, sourceFile, hubFile) {
  if (entry.source !== 'hub') {
    if (isSymlink(sourceFile)) return { invalid: 'symlink' };
    if (fs.existsSync(sourceFile)) return { file: sourceFile };
  }
  if (fs.existsSync(hubFile)) return { file: hubFile };
  return { missing: true };
}

function lockVerificationActions({ resolved, actions }) {
  const read = readHubLock({ resolved });
  if (!read.exists) return [{ kind: 'lock-missing', name: 'hub.lock.json' }];
  if (read.error || !read.lock) {
    return [{ kind: 'lock-invalid', name: 'hub.lock.json', error: read.error || 'invalid-lock' }];
  }
  const current = buildLock({ resolved });
  const simulated = { ...current.skills };
  for (const a of actions) {
    if (!a || (a.kind !== 'hub-skill-copy' && a.kind !== 'hub-skill-overwrite')) continue;
    let sha256 = null;
    let version = null;
    try {
      sha256 = fingerprintSkillDir(a.fromDir);
      version = readSkillVersionFromDir(a.fromDir);
    } catch {
      sha256 = null;
      version = null;
    }
    simulated[a.name] = { version, sha256 };
  }
  const diff = diffLockSkills(simulated, read.lock.skills);
  const out = [];
  for (const name of diff.added) out.push({ kind: 'lock-mismatch', name, reason: 'unlocked' });
  for (const name of diff.removed) out.push({ kind: 'lock-mismatch', name, reason: 'missing' });
  for (const ch of diff.changed) {
    out.push({
      kind: 'lock-mismatch', name: ch.skill, reason: 'changed',
      lockedVersion: ch.lockedVersion, currentVersion: ch.currentVersion,
    });
  }
  return out;
}

function buildInstallPlan({ entry, resolved, env = process.env, locked = false } = {}) {
  const setup = entry.setup;
  const paths = resolved.paths;
  const config = resolved.config || {};
  const protectedSet = new Set(Array.isArray(config.protected) ? config.protected : []);
  const harnesses = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: resolved.legacy,
  }).filter(h => h && h.enabled);

  const actions = [];
  const fromSource = entry.source !== 'hub';

  // --- Skill aksiyonları ---
  for (const name of setup.skills || []) {
    const hubSkillDir = path.join(paths.skillsDir, name);
    const sourceSkillDir = path.join(entry.sourceDir, 'skills', name);
    if (fromSource && isSymlink(sourceSkillDir)) {
      actions.push({ kind: 'item-invalid', type: 'skill', name, message: 'symlink' });
      continue;
    }
    if (protectedSet.has(name)) {
      actions.push({ kind: 'hub-skill-skip-protected', name });
      continue;
    }
    if (isSymlink(hubSkillDir)) {
      actions.push({ kind: 'hub-skill-skip-link', name });
      continue;
    }
    const desiredFromSource = fromSource && isDirectory(sourceSkillDir);
    if (!fs.existsSync(hubSkillDir)) {
      if (desiredFromSource) actions.push({ kind: 'hub-skill-copy', name, fromDir: sourceSkillDir, toDir: hubSkillDir });
      else actions.push({ kind: 'item-missing', type: 'skill', name });
      continue;
    }
    if (!desiredFromSource) {
      actions.push({ kind: 'hub-skill-skip-identical', name });
      continue;
    }
    let identical = false;
    try {
      identical = isDirectory(hubSkillDir) && dirHash(sourceSkillDir) === dirHash(hubSkillDir);
    } catch {
      identical = false;
    }
    if (identical) actions.push({ kind: 'hub-skill-skip-identical', name });
    else actions.push({ kind: 'hub-skill-overwrite', name, fromDir: sourceSkillDir, toDir: hubSkillDir });
  }

  // --- Agent aksiyonları ---
  for (const name of setup.agents || []) {
    const sourceAgentFile = path.join(entry.sourceDir, 'agents', `${name}.md`);
    const hubAgentFile = path.join(paths.agentsDir, `${name}.md`);
    const sel = selectItemFile(entry, sourceAgentFile, hubAgentFile);
    if (sel.invalid) {
      actions.push({ kind: 'item-invalid', type: 'agent', name, message: sel.invalid });
      continue;
    }
    if (sel.missing) {
      actions.push({ kind: 'item-missing', type: 'agent', name });
      continue;
    }
    const fromFile = sel.file;
    let text;
    let parsed;
    try {
      text = fs.readFileSync(fromFile, 'utf8');
      parsed = validateAgentFile(text, { expectedName: name });
    } catch (e) {
      actions.push({ kind: 'item-invalid', type: 'agent', name, message: e && e.message ? e.message : String(e) });
      continue;
    }

    if (isSymlink(hubAgentFile)) {
      actions.push({ kind: 'hub-agent-skip-link', name, file: hubAgentFile });
    } else if (!fs.existsSync(hubAgentFile)) {
      actions.push({ kind: 'hub-agent-copy', name, fromFile, toFile: hubAgentFile });
    } else {
      const existing = readTextOrNull(hubAgentFile);
      if (existing !== null && sameText(existing, text)) actions.push({ kind: 'hub-agent-skip-identical', name });
      else actions.push({ kind: 'hub-agent-overwrite', name, fromFile, toFile: hubAgentFile });
    }

    for (const h of harnesses) {
      if (!h.agentsDir) {
        actions.push({ kind: 'harness-agent-unsupported', harness: h.id, name });
        continue;
      }
      const af = agentFileForHarness(h, name, { text, parsed });
      if (!af) {
        actions.push({ kind: 'harness-agent-unsupported', harness: h.id, name });
        continue;
      }
      const file = path.join(h.agentsDir, af.fileName);
      if (isSymlink(file)) {
        actions.push({ kind: 'harness-agent-skip-link', harness: h.id, name, file });
      } else if (!fs.existsSync(file)) {
        actions.push({ kind: 'harness-agent-write', harness: h.id, name, file, content: af.content });
      } else {
        const existing = readTextOrNull(file);
        if (existing !== null && sameText(existing, af.content)) {
          actions.push({ kind: 'harness-agent-identical', harness: h.id, name, file });
        } else {
          actions.push({ kind: 'harness-agent-overwrite', harness: h.id, name, file, content: af.content });
        }
      }
    }
  }

  // --- MCP aksiyonları ---
  // Aynı harness config yoluna yazılan sunucular sırayla birikir: her merge başarılı
  // olduktan sonra bekleyen config güncellenir; apply aksiyonları son hali yazsın diye.
  const pendingMcp = new Map();
  for (const name of setup.mcp || []) {
    const sourceMcpFile = path.join(entry.sourceDir, 'mcp', `${name}.json`);
    const hubMcpFile = path.join(paths.mcpDir, `${name}.json`);
    const sel = selectItemFile(entry, sourceMcpFile, hubMcpFile);
    if (sel.invalid) {
      actions.push({ kind: 'item-invalid', type: 'mcp', name, message: sel.invalid });
      continue;
    }
    if (sel.missing) {
      actions.push({ kind: 'item-missing', type: 'mcp', name });
      continue;
    }
    const fromFile = sel.file;
    let server;
    try {
      const def = JSON.parse(fs.readFileSync(fromFile, 'utf8'));
      server = stripMcpDef(def).server;
    } catch (e) {
      actions.push({ kind: 'item-invalid', type: 'mcp', name, message: e && e.message ? e.message : String(e) });
      continue;
    }

    if (isSymlink(hubMcpFile)) {
      actions.push({ kind: 'hub-mcp-skip-link', name, file: hubMcpFile });
    } else if (!fs.existsSync(hubMcpFile)) {
      actions.push({ kind: 'hub-mcp-copy', name, fromFile, toFile: hubMcpFile });
    } else {
      let identical = false;
      try {
        const hubDef = JSON.parse(fs.readFileSync(hubMcpFile, 'utf8'));
        const hubServer = stripMcpDef(hubDef).server;
        identical = JSON.stringify(hubServer) === JSON.stringify(server);
      } catch {
        // Hub hedefi bozuksa item-invalid değil overwrite kabul edilir (yine yedeklenir).
        identical = false;
      }
      if (identical) actions.push({ kind: 'hub-mcp-skip-identical', name });
      else actions.push({ kind: 'hub-mcp-overwrite', name, fromFile, toFile: hubMcpFile });
    }

    for (const h of harnesses) {
      if (!h.mcp || (h.mcp.format !== 'json' && h.mcp.format !== 'toml')) {
        actions.push({ kind: 'harness-mcp-unsupported', harness: h.id, name });
        continue;
      }
      if (isSymlink(h.mcp.configPath)) {
        actions.push({ kind: 'harness-mcp-skip-link', harness: h.id, name, file: h.mcp.configPath });
        continue;
      }
      const ex = expandMcpEnv(server, env);
      if (ex.missing.length) {
        actions.push({ kind: 'env-missing', harness: h.id, name, vars: ex.missing });
        continue;
      }
      let cfgState = pendingMcp.get(h.mcp.configPath);
      if (!cfgState) {
        if (h.mcp.format === 'toml') {
          const cfg = readTomlMcpConfig(h.mcp.configPath, h.mcp.keyPath);
          cfgState = cfg.ok
            ? { ok: true, format: 'toml', content: cfg.exists ? cfg.text : '' }
            : { ok: false, format: 'toml', error: cfg.error };
        } else {
          const cfg = readMcpConfig(h.mcp.configPath);
          cfgState = cfg.ok
            ? { ok: true, format: 'json', value: cfg.value }
            : { ok: false, format: 'json', error: cfg.error };
        }
        pendingMcp.set(h.mcp.configPath, cfgState);
      }
      if (!cfgState.ok) {
        actions.push({
          kind: 'mcp-config-invalid', harness: h.id, name, file: h.mcp.configPath, error: cfgState.error,
        });
        continue;
      }
      if (h.mcp.format === 'toml') {
        let merged;
        try {
          const fields = toTomlMcpServer(ex.server);
          merged = mergeTomlMcpServer(cfgState.content || '', h.mcp.keyPath, name, fields);
          cfgState.content = merged.content;
        } catch (e) {
          actions.push({
            kind: 'mcp-config-invalid', harness: h.id, name, file: h.mcp.configPath,
            error: e && e.message ? e.message : String(e),
          });
          continue;
        }
        if (merged.status === 'identical') {
          actions.push({ kind: 'harness-mcp-identical', harness: h.id, name, file: h.mcp.configPath });
        } else {
          actions.push({
            kind: merged.status === 'added' ? 'harness-mcp-add' : 'harness-mcp-update',
            harness: h.id, name, file: h.mcp.configPath, format: 'toml', content: merged.content,
          });
        }
        continue;
      }
      let merged;
      try {
        merged = mergeMcpServer(cfgState.value || {}, h.mcp.keyPath, name, ex.server);
        cfgState.value = merged.config;
      } catch (e) {
        actions.push({
          kind: 'mcp-config-invalid', harness: h.id, name, file: h.mcp.configPath,
          error: e && e.message ? e.message : String(e),
        });
        continue;
      }
      if (merged.status === 'identical') {
        actions.push({ kind: 'harness-mcp-identical', harness: h.id, name, file: h.mcp.configPath });
      } else {
        actions.push({
          kind: merged.status === 'added' ? 'harness-mcp-add' : 'harness-mcp-update',
          harness: h.id, name, file: h.mcp.configPath, format: 'json', config: merged.config,
        });
      }
    }
  }

  if (locked) {
    const lockActions = lockVerificationActions({ resolved, actions });
    if (lockActions.length > 0) {
      actions.push(...lockActions);
      return { setupName: setup.name, source: entry.source, actions, locked: true, lockedBlocked: true };
    }
    return { setupName: setup.name, source: entry.source, actions, locked: true, lockedBlocked: false };
  }
  return { setupName: setup.name, source: entry.source, actions };
}

function resolvePlanContext({ input, resolved, env, locked = false }) {
  const { setups, warnings } = loadCatalog({ config: resolved.config, paths: resolved.paths });
  const entry = findCatalogEntry(setups, input);
  if (!entry) return { entry: null, warnings, plan: null };
  return { entry, warnings, plan: buildInstallPlan({ entry, resolved, env, locked }) };
}

function loadSetupPlan({ input, resolved = resolveConfig(), env = process.env, locked = false } = {}) {
  const ctx = resolvePlanContext({ input, resolved, env, locked });
  if (!ctx.entry) return { ok: false, error: 'not-found' };
  return { ok: true, plan: ctx.plan };
}

function isInfoKind(kind) {
  return typeof kind === 'string'
    && (kind.includes('skip') || kind.includes('identical') || kind.includes('unsupported'));
}

function actionDetail(a) {
  if (!a) return '';
  if (a.kind === 'item-missing') return a.type ? ` (${a.type})` : '';
  if (a.kind === 'item-invalid') return a.message ? `: ${a.message}` : '';
  if (a.kind === 'env-missing') return Array.isArray(a.vars) && a.vars.length ? `: ${a.vars.join(', ')}` : '';
  if (a.kind === 'mcp-config-invalid') return a.error ? `: ${a.error}` : '';
  if (a.kind === 'lock-missing') return ' (hub.lock.json missing; run wise-skill-hub lock --apply)';
  if (a.kind === 'lock-invalid') return a.error ? `: ${a.error}` : '';
  if (a.kind === 'lock-mismatch') return a.reason ? `: ${a.reason}` : '';
  return '';
}

function actionLineParams(action, icon, detail = '') {
  return {
    icon,
    kind: action.kind,
    harness: action.harness ? `[${action.harness}] ` : '',
    name: action.name || '',
    detail,
  };
}

function logActionLine(action, { icon, detail = '', lang, log }) {
  log(t(lang, 'setup.action', actionLineParams(action, icon, detail)));
}

function applyInstallPlan(plan, { resolved, now = new Date(), log = () => {} } = {}) {
  const done = [];
  const failed = [];
  const skipped = [];
  const paths = resolved.paths;
  const backupRoot = paths.backupDir;
  const lang = langOf(resolved);
  const actions = plan && Array.isArray(plan.actions) ? plan.actions : [];
  // Yazma aksiyonlarının hedefi: apply anında symlink'e dönüşmüşse asla takip etme.
  const writeDestOf = {
    'hub-skill-copy': (a) => a.toDir,
    'hub-skill-overwrite': (a) => a.toDir,
    'hub-agent-copy': (a) => a.toFile,
    'hub-agent-overwrite': (a) => a.toFile,
    'hub-mcp-copy': (a) => a.toFile,
    'hub-mcp-overwrite': (a) => a.toFile,
    'harness-agent-write': (a) => a.file,
    'harness-agent-overwrite': (a) => a.file,
    'harness-mcp-add': (a) => a.file,
    'harness-mcp-update': (a) => a.file,
  };
  const skipLinkKindOf = {
    'hub-skill-copy': 'hub-skill-skip-link',
    'hub-skill-overwrite': 'hub-skill-skip-link',
    'hub-agent-copy': 'hub-agent-skip-link',
    'hub-agent-overwrite': 'hub-agent-skip-link',
    'hub-mcp-copy': 'hub-mcp-skip-link',
    'hub-mcp-overwrite': 'hub-mcp-skip-link',
    'harness-agent-write': 'harness-agent-skip-link',
    'harness-agent-overwrite': 'harness-agent-skip-link',
    'harness-mcp-add': 'harness-mcp-skip-link',
    'harness-mcp-update': 'harness-mcp-skip-link',
  };

  const emit = (icon, action, detail = '') => {
    log(t(lang, 'setup.action', actionLineParams(action, icon, detail)));
  };
  const copyFileToBackup = (src, dest) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  };
  const copyDirToBackup = (src, dest) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(src, dest, { recursive: true });
  };
  const lockFailures = actions.filter((a) => a && LOCK_FAILURE_KINDS.has(a.kind));
  if ((plan && plan.lockedBlocked) || lockFailures.length > 0) {
    for (const a of lockFailures) emit('✗', a, actionDetail(a));
    const failures = actions.filter((a) => a && FAILURE_KINDS.has(a.kind));
    return {
      done: [],
      failed: failures.length ? failures : lockFailures,
      skipped: [],
      lockedBlocked: true,
    };
  }

  for (const a of actions) {
    if (!a || typeof a.kind !== 'string') {
      if (a) failed.push(a);
      continue;
    }
    if (isInfoKind(a.kind)) continue;
    if (FAILURE_KINDS.has(a.kind)) {
      failed.push(a);
      emit('✗', a, actionDetail(a));
      continue;
    }
    if (writeDestOf[a.kind]) {
      const dest = writeDestOf[a.kind](a);
      if (dest && isSymlink(dest)) {
        const skipAction = { ...a, kind: skipLinkKindOf[a.kind] };
        skipped.push(skipAction);
        emit('•', skipAction);
        continue;
      }
    }
    try {
      switch (a.kind) {
        case 'hub-skill-copy':
          fs.mkdirSync(path.dirname(a.toDir), { recursive: true });
          fs.cpSync(a.fromDir, a.toDir, { recursive: true });
          break;
        case 'hub-skill-overwrite':
          copyDirToBackup(a.toDir, path.join(backupRoot, 'hub', a.name));
          fs.rmSync(a.toDir, { recursive: true, force: true });
          fs.mkdirSync(path.dirname(a.toDir), { recursive: true });
          fs.cpSync(a.fromDir, a.toDir, { recursive: true });
          break;
        case 'hub-agent-copy':
          fs.mkdirSync(path.dirname(a.toFile), { recursive: true });
          fs.copyFileSync(a.fromFile, a.toFile);
          break;
        case 'hub-agent-overwrite':
          copyFileToBackup(a.toFile, path.join(backupRoot, 'hub', 'agents', `${a.name}.md`));
          fs.mkdirSync(path.dirname(a.toFile), { recursive: true });
          fs.copyFileSync(a.fromFile, a.toFile);
          break;
        case 'hub-mcp-copy':
          fs.mkdirSync(path.dirname(a.toFile), { recursive: true });
          fs.copyFileSync(a.fromFile, a.toFile);
          break;
        case 'hub-mcp-overwrite':
          copyFileToBackup(a.toFile, path.join(backupRoot, 'hub', 'mcp', `${a.name}.json`));
          fs.mkdirSync(path.dirname(a.toFile), { recursive: true });
          fs.copyFileSync(a.fromFile, a.toFile);
          break;
        case 'harness-agent-write':
          fs.mkdirSync(path.dirname(a.file), { recursive: true });
          fs.writeFileSync(a.file, a.content, 'utf8');
          break;
        case 'harness-agent-overwrite':
          copyFileToBackup(a.file, path.join(backupRoot, 'agents', a.harness, path.basename(a.file)));
          fs.mkdirSync(path.dirname(a.file), { recursive: true });
          fs.writeFileSync(a.file, a.content, 'utf8');
          break;
        case 'harness-mcp-add':
          fs.mkdirSync(path.dirname(a.file), { recursive: true });
          if (a.format === 'toml') fs.writeFileSync(a.file, a.content, 'utf8');
          else fs.writeFileSync(a.file, JSON.stringify(a.config, null, 2) + '\n', 'utf8');
          break;
        case 'harness-mcp-update':
          if (fs.existsSync(a.file)) {
            copyFileToBackup(a.file, path.join(backupRoot, 'mcp', a.harness, path.basename(a.file)));
          }
          fs.mkdirSync(path.dirname(a.file), { recursive: true });
          if (a.format === 'toml') fs.writeFileSync(a.file, a.content, 'utf8');
          else fs.writeFileSync(a.file, JSON.stringify(a.config, null, 2) + '\n', 'utf8');
          break;
        default:
          failed.push(a);
          emit('✗', a);
          continue;
      }
      done.push(a);
      emit('✓', a);
    } catch (e) {
      failed.push(a);
      emit('✗', a, e && e.message ? `: ${e.message}` : '');
    }
  }

  const hubSkills = done.filter(a => a.kind === 'hub-skill-copy' || a.kind === 'hub-skill-overwrite');
  if (hubSkills.length > 0) {
    const lockFile = paths.lockFile;
    const lockRead = loadJsonFile(lockFile);
    if (lockRead.exists && lockRead.error) {
      // Bozuk lock sessizce silinmesin: üzerine yazmadan önce yedekle.
      const lockBackup = path.join(backupRoot, 'hub', '.skill-lock.json');
      fs.mkdirSync(path.dirname(lockBackup), { recursive: true });
      fs.copyFileSync(lockFile, lockBackup);
    }
    let lock = (lockRead.exists && !lockRead.error) ? lockRead.value : null;
    if (!lock || typeof lock !== 'object' || Array.isArray(lock)) lock = { skills: {} };
    if (!lock.skills || typeof lock.skills !== 'object' || Array.isArray(lock.skills)) lock.skills = {};
    const installedAt = now.toISOString();
    for (const a of hubSkills) {
      lock.skills[a.name] = { source: `setup:${plan.setupName}`, sourceType: 'setup', installedAt };
    }
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  }

  return { done, failed, skipped };
}

function logWarnings(warnings, lang, log) {
  for (const w of warnings || []) {
    log(t(lang, `setup.warn.${w.code}`, w));
  }
}

function sourceUrlOf(entry, resolved) {
  const config = resolved.config || {};
  if (entry.source === 'hub') {
    return config.hub && typeof config.hub.remote === 'string' && config.hub.remote ? config.hub.remote : null;
  }
  const sources = Array.isArray(config.setupSources) ? config.setupSources : [];
  const src = sources.find(s => s && s.name === entry.source);
  return src && typeof src.url === 'string' && src.url ? src.url : null;
}

function mcpSourceUrlOf(entry, name, resolved) {
  const candidates = [];
  if (entry.source !== 'hub') candidates.push(path.join(entry.sourceDir, 'mcp', `${name}.json`));
  candidates.push(path.join(resolved.paths.mcpDir, `${name}.json`));
  for (const file of candidates) {
    if (isSymlink(file)) continue;
    try {
      const def = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (def && typeof def.sourceUrl === 'string' && def.sourceUrl.trim()) return def.sourceUrl.trim();
    } catch {
      // sıradaki adaya bak
    }
  }
  return null;
}

function cmdSetupShow({ name, resolved = resolveConfig(), env = process.env, log = console.log, err = console.error } = {}) {
  const lang = langOf(resolved);
  const ctx = resolvePlanContext({ input: name, resolved, env });
  logWarnings(ctx.warnings, lang, log);
  if (!ctx.entry) {
    err(t(lang, 'setup.notFound', { name }));
    return 1;
  }
  const { entry, plan } = ctx;
  const setup = entry.setup;
  log(t(lang, 'setup.show.header', { name: setup.name, source: entry.source }));
  log(t(lang, 'setup.show.description', { description: setup.description || '' }));
  if (setup.recommendedBy) log(t(lang, 'setup.show.recommendedBy', { name: setup.recommendedBy }));
  log(t(lang, 'setup.show.tags', { tags: setup.tags.join(', ') }));
  log(t(lang, 'setup.show.source', { source: entry.source }));
  const srcUrl = sourceUrlOf(entry, resolved);
  if (srcUrl) log(t(lang, 'setup.show.sourceUrl', { url: srcUrl }));
  log(t(lang, 'setup.show.items', {
    skills: setup.skills.length,
    agents: setup.agents.length,
    mcp: setup.mcp.length,
  }));
  for (const mcpName of setup.mcp) {
    const url = mcpSourceUrlOf(entry, mcpName, resolved);
    if (url) log(t(lang, 'setup.show.mcpSourceUrl', { name: mcpName, url }));
  }
  log(t(lang, 'setup.show.actions'));
  for (const a of plan.actions) {
    logActionLine(a, {
      icon: FAILURE_KINDS.has(a.kind) ? '✗' : '•',
      detail: actionDetail(a),
      lang,
      log,
    });
  }
  return 0;
}

function cmdSetupInstall({
  name, apply = false, locked = false, resolved = resolveConfig(), env = process.env,
  log = console.log, err = console.error, syncImpl,
} = {}) {
  const lang = langOf(resolved);
  const ctx = resolvePlanContext({ input: name, resolved, env, locked });
  logWarnings(ctx.warnings, lang, log);
  if (!ctx.entry) {
    err(t(lang, 'setup.notFound', { name }));
    return 1;
  }
  const plan = ctx.plan;
  for (const a of plan.actions) {
    logActionLine(a, {
      icon: FAILURE_KINDS.has(a.kind) ? '✗' : '•',
      detail: actionDetail(a),
      lang,
      log,
    });
  }
  if (plan.lockedBlocked) {
    log(t(lang, 'setup.lockedBlocked'));
    return 1;
  }
  if (!apply) {
    log(t(lang, 'setup.previewHint', { name }));
    return 0;
  }
  const res = applyInstallPlan(plan, { resolved, log });
  try {
    const { recordInstall } = require('./stats.js');
    recordInstall({ resolved, installed: res.done.length, failed: res.failed.length, kind: 'setup' });
  } catch { /* stats are best-effort and opt-in */ }
  const syncCode = syncImpl ? syncImpl(resolved) : cmdSync({ resolved, log });
  if (locked) {
    const drift = computeOutdated({ resolved });
    if (!drift.locked || drift.outdated) {
      err(t(lang, 'setup.lockedDrift'));
      return 1;
    }
  }
  return (res.failed.length || syncCode) ? 1 : 0;
}

module.exports = {
  FAILURE_KINDS,
  loadSetupPlan,
  buildInstallPlan,
  applyInstallPlan,
  lockVerificationActions,
  actionDetail,
  cmdSetupShow,
  cmdSetupInstall,
};
