'use strict';
// wisehub — hub hook definitions (hooks/*.json) and managed hook installation.
// Zero dependencies, Node >= 22. Preview by default; symlink targets are never written.
// Trust rules: relative (CWD-dependent) commands are refused unless allowRelative; --apply verifies
// hub.signatures.json when present; backups never overwrite; every apply is journaled for `backup undo`.
const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { isValidName } = require('./setups.js');
const { backupFile, writeJsonAtomic, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const HOOKS_STATE_VERSION = 1;
const HOOK_DEF_KEYS = ['name', 'description', 'event', 'matcher', 'command', 'timeout', 'harnesses'];
const MAX_HOOK_FILE_BYTES = 64 * 1024;
const SIGNATURES_FILE = 'hub.signatures.json';

const HOOK_EVENTS = [
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'PermissionRequest', 'Notification', 'PreCompact', 'PostCompact',
  'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt', 'PreModelRequest', 'PostModelRequest',
];

const CLAUDE_EVENTS = new Set([
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'PermissionRequest', 'Notification', 'PreCompact', 'PostCompact',
  'SubagentStart', 'SubagentStop', 'Stop',
]);

const CODEX_EVENTS = new Set([
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop',
  'Stop', 'Interrupt', 'PreModelRequest', 'PostModelRequest',
]);

const CURSOR_EVENT_MAP = {
  SessionStart: 'sessionStart',
  SessionEnd: 'sessionEnd',
  UserPromptSubmit: 'beforeSubmitPrompt',
  PreToolUse: 'preToolUse',
  PostToolUse: 'postToolUse',
  PostToolUseFailure: 'postToolUseFailure',
  PreCompact: 'preCompact',
  SubagentStart: 'subagentStart',
  SubagentStop: 'subagentStop',
  Stop: 'stop',
};

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function assignKey(obj, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    obj[key] = value;
  }
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) assignKey(out, key, cloneValue(value[key]));
    return out;
  }
  return value;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const key of ka) {
      if (!hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isSymlink(p) {
  const st = lstatOrNull(p);
  return !!(st && st.isSymbolicLink());
}

function buildNestedEntry(def) {
  const handler = { type: 'command', command: def.command };
  if (def.timeout !== undefined) handler.timeout = def.timeout;
  const entry = {};
  if (def.matcher !== undefined) entry.matcher = def.matcher;
  entry.hooks = [handler];
  return entry;
}

function buildCursorEntry(def) {
  const entry = { command: def.command };
  if (def.matcher !== undefined) entry.matcher = def.matcher;
  if (def.timeout !== undefined) entry.timeout = def.timeout;
  return entry;
}

const ADAPTERS = {
  claude: {
    id: 'claude',
    configFile: (homeDir) => path.join(homeDir, '.claude', 'settings.json'),
    emptyConfig: () => ({}),
    mapEvent: (ev) => (CLAUDE_EVENTS.has(ev) ? ev : null),
    buildEntry: buildNestedEntry,
  },
  codex: {
    id: 'codex',
    configFile: (homeDir) => path.join(homeDir, '.codex', 'hooks.json'),
    emptyConfig: () => ({}),
    mapEvent: (ev) => (CODEX_EVENTS.has(ev) ? ev : null),
    buildEntry: buildNestedEntry,
  },
  cursor: {
    id: 'cursor',
    configFile: (homeDir) => path.join(homeDir, '.cursor', 'hooks.json'),
    emptyConfig: () => ({ version: 1 }),
    mapEvent: (ev) => (hasOwn(CURSOR_EVENT_MAP, ev) ? CURSOR_EVENT_MAP[ev] : null),
    buildEntry: buildCursorEntry,
  },
};

const MANAGED_HARNESS_IDS = Object.keys(ADAPTERS);

// --- Göreli komut kuralı -------------------------------------------------------------
// Hook komutu çalışma dizininden (proje kökü) çözülür; `node guard.js` gibi göreli yollar belirsiz yerden
// kod çalıştırır. Yalnız mutlak, URL, ~ veya ortam değişkenine bağlı yollar kabul edilir.
const SCRIPT_EXT_RE = /\.(?:[cm]?js|ts|sh|py|ps1|rb|bat|cmd)$/i;
const ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\/|\\\\)/;
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\/\S/i;
const ENV_ANCHORED_RE = /^(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|~)(?:[\\/]|$)/;

// Kabuk parçasını yol adayı olarak normalleştirir: gruplama operatörleri, tırnaklar, `--opt=value` / `KEY=value`.
function normalizeCommandToken(raw) {
  let tok = String(raw).trim();
  if (!tok) return '';
  tok = tok.replace(/^[({<&|;]+/, '').replace(/[)}&|;>]+$/, '');
  if (tok.length >= 2 && ((tok.startsWith('"') && tok.endsWith('"')) || (tok.startsWith("'") && tok.endsWith("'")))) {
    tok = tok.slice(1, -1);
  }
  const eq = tok.indexOf('=');
  if (eq > 0 && eq < tok.length - 1) tok = tok.slice(eq + 1);
  return tok.trim();
}

function isRelativePathRef(tok) {
  if (!tok) return false;
  if (/^\.{1,2}[\\/]/.test(tok)) return true;
  if (URL_RE.test(tok) || ABSOLUTE_PATH_RE.test(tok) || ENV_ANCHORED_RE.test(tok)) return false;
  if (/[\\/]/.test(tok)) return true;
  return SCRIPT_EXT_RE.test(tok);
}

// Komutun herhangi bir boşlukla ayrılmış parçası göreli dosya referansı mı?
function hasRelativeCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return false;
  return command.split(/\s+/).some((raw) => isRelativePathRef(normalizeCommandToken(raw)));
}

function validateHookDefinition(raw, expectedName) {
  const fail = (error) => ({ ok: false, error });
  if (!isPlainObject(raw)) return fail('Hook definition must be a JSON object');
  for (const key of Object.keys(raw)) {
    if (!HOOK_DEF_KEYS.includes(key)) return fail(`Unknown field: ${key}`);
  }
  if (!isValidName(raw.name)) return fail('Invalid hook name');
  if (expectedName !== undefined && raw.name !== expectedName) {
    return fail(`Hook name "${raw.name}" does not match file name "${expectedName}"`);
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    return fail('description must be a string');
  }
  if (typeof raw.event !== 'string' || !HOOK_EVENTS.includes(raw.event)) {
    return fail(`Unknown event: ${JSON.stringify(raw.event)}`);
  }
  if (raw.matcher !== undefined && (typeof raw.matcher !== 'string' || raw.matcher.trim() === '')) {
    return fail('matcher must be a non-empty string');
  }
  if (typeof raw.command !== 'string' || raw.command.trim() === '') {
    return fail('command must be a non-empty string');
  }
  if (/[\r\n\0]/.test(raw.command)) {
    return fail('command must be a single line');
  }
  if (raw.timeout !== undefined
    && (!Number.isInteger(raw.timeout) || raw.timeout <= 0 || raw.timeout > 3600)) {
    return fail('timeout must be a positive integer (seconds, max 3600)');
  }
  let harnesses;
  if (raw.harnesses !== undefined) {
    if (!Array.isArray(raw.harnesses) || raw.harnesses.length === 0) {
      return fail('harnesses must be a non-empty array');
    }
    const seen = new Set();
    harnesses = [];
    for (const id of raw.harnesses) {
      if (typeof id !== 'string' || id.trim() === '') return fail('harnesses entries must be non-empty strings');
      const trimmed = id.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        harnesses.push(trimmed);
      }
    }
  }
  const hook = {
    name: raw.name,
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    event: raw.event,
    command: raw.command.trim(),
  };
  hook.relativeCommand = hasRelativeCommand(hook.command);
  if (raw.matcher !== undefined) hook.matcher = raw.matcher.trim();
  if (raw.timeout !== undefined) hook.timeout = raw.timeout;
  if (harnesses !== undefined) hook.harnesses = harnesses;
  return { ok: true, hook };
}

function hooksDirOf(resolved) {
  const paths = (resolved && resolved.paths) || {};
  return paths.hooksDir || path.join(paths.hubRoot || '.', 'hooks');
}

function collectHookDefinitions({ resolved = resolveConfig() } = {}) {
  const dir = hooksDirOf(resolved);
  const dirStat = lstatOrNull(dir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let files;
  try {
    files = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const jsonFiles = files
    .filter((e) => e && e.name.endsWith('.json') && (e.isFile() || e.isSymbolicLink()))
    .map((e) => e.name)
    .sort();
  const out = [];
  for (const fileName of jsonFiles) {
    const name = fileName.slice(0, -'.json'.length);
    const filePath = path.join(dir, fileName);
    const rel = `hooks/${fileName}`;
    const st = lstatOrNull(filePath);
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      out.push({ name, file: rel, valid: false, error: 'symlink-or-non-regular', hook: null });
      continue;
    }
    let raw;
    try {
      if (st.size > MAX_HOOK_FILE_BYTES) throw new Error('Hook definition file is too large');
      const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      raw = JSON.parse(text);
    } catch (e) {
      out.push({ name, file: rel, valid: false, error: e && e.message ? e.message : String(e), hook: null });
      continue;
    }
    const validated = validateHookDefinition(raw, name);
    if (!validated.ok) {
      out.push({ name, file: rel, valid: false, error: validated.error, hook: null });
    } else {
      out.push({ name, file: rel, valid: true, error: null, hook: validated.hook });
    }
  }
  return out;
}

function statePathOf(resolved) {
  const paths = (resolved && resolved.paths) || {};
  const base = typeof paths.userConfigPath === 'string'
    ? path.dirname(paths.userConfigPath)
    : path.join(paths.home || '.', '.wise-skill-hub');
  return path.join(base, 'hooks-state.json');
}

function emptyState() {
  return { version: HOOKS_STATE_VERSION, installed: {} };
}

function validateStateShape(raw) {
  if (!isPlainObject(raw) || raw.version !== HOOKS_STATE_VERSION || !isPlainObject(raw.installed)) {
    return 'invalid state shape';
  }
  for (const [harnessId, map] of Object.entries(raw.installed)) {
    if (!isPlainObject(map)) return `installed.${harnessId} must be an object`;
    for (const [name, rec] of Object.entries(map)) {
      if (!isValidName(name)) return `invalid hook name in state: ${name}`;
      if (!isPlainObject(rec) || typeof rec.event !== 'string' || rec.event === '' || !isPlainObject(rec.entry)) {
        return `invalid state entry for ${harnessId}/${name}`;
      }
    }
  }
  return null;
}

function readState(resolved) {
  const file = statePathOf(resolved);
  const st = lstatOrNull(file);
  if (!st) return { ok: true, exists: false, file, state: emptyState(), error: null };
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, exists: true, file, state: null, error: 'symlink-or-non-regular state file' };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return { ok: false, exists: true, file, state: null, error: e && e.message ? e.message : String(e) };
  }
  const err = validateStateShape(raw);
  if (err) return { ok: false, exists: true, file, state: null, error: err };
  return { ok: true, exists: true, file, state: raw, error: null };
}

function getStateEntry(state, harnessId, name) {
  if (!state || !isPlainObject(state.installed)) return null;
  const map = state.installed[harnessId];
  if (!isPlainObject(map) || !hasOwn(map, name)) return null;
  return map[name];
}

function setStateEntry(state, harnessId, name, rec) {
  if (!isPlainObject(state.installed)) state.installed = {};
  if (!isPlainObject(state.installed[harnessId])) state.installed[harnessId] = {};
  state.installed[harnessId][name] = { event: rec.event, entry: cloneValue(rec.entry) };
}

function removeStateEntry(state, harnessId, name) {
  if (!state || !isPlainObject(state.installed)) return;
  const map = state.installed[harnessId];
  if (!isPlainObject(map)) return;
  delete map[name];
  if (Object.keys(map).length === 0) delete state.installed[harnessId];
}

function validateAdapterConfig(adapter, config) {
  if (!isPlainObject(config)) return 'config must be a JSON object';
  if (adapter.id === 'cursor' && config.version !== undefined && config.version !== 1) {
    return 'version must be 1';
  }
  if (config.hooks !== undefined) {
    if (!isPlainObject(config.hooks)) return '"hooks" must be an object';
    for (const [event, list] of Object.entries(config.hooks)) {
      if (!Array.isArray(list)) return `hooks.${event} must be an array`;
    }
  }
  return null;
}

function readHookConfigFile(adapter, homeDir) {
  const file = adapter.configFile(homeDir);
  const st = lstatOrNull(file);
  if (!st) return { ok: true, exists: false, symlink: false, file, config: adapter.emptyConfig(), error: null };
  if (st.isSymbolicLink()) {
    return { ok: false, exists: true, symlink: true, file, config: null, error: 'symlink' };
  }
  if (!st.isFile()) {
    return { ok: false, exists: true, symlink: false, file, config: null, error: 'not-regular-file' };
  }
  let config;
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    config = text.trim() === '' ? adapter.emptyConfig() : JSON.parse(text);
  } catch (e) {
    return { ok: false, exists: true, symlink: false, file, config: null, error: e && e.message ? e.message : String(e) };
  }
  const err = validateAdapterConfig(adapter, config);
  if (err) return { ok: false, exists: true, symlink: false, file, config: null, error: err };
  return { ok: true, exists: true, symlink: false, file, config: cloneValue(config), error: null };
}

function ensureHooksObject(config) {
  if (!isPlainObject(config.hooks)) config.hooks = {};
  return config.hooks;
}

function ensureEventArray(config, event) {
  const hooks = ensureHooksObject(config);
  if (!Array.isArray(hooks[event])) hooks[event] = [];
  return hooks[event];
}

function removeExactEntries(config, event, entry) {
  if (!isPlainObject(config.hooks) || !Array.isArray(config.hooks[event])) return false;
  const list = config.hooks[event];
  const kept = list.filter((item) => !deepEqual(item, entry));
  if (kept.length === list.length) return false;
  if (kept.length === 0) delete config.hooks[event];
  else config.hooks[event] = kept;
  if (Object.keys(config.hooks).length === 0) delete config.hooks;
  return true;
}

function findExactEntry(config, event, entry) {
  if (!isPlainObject(config.hooks) || !Array.isArray(config.hooks[event])) return false;
  return config.hooks[event].some((item) => deepEqual(item, entry));
}

// --- Kullanıcı tarafından düzenlenmiş kayıt tespiti (hooks remove dürüst raporu) ----------------------
// State'teki kayıt config'te birebir yoksa ama aynı event'te "benzer" bir kayıt varsa kullanıcı komutu/matcher'ı
// düzenlemiş demektir: kayda dokunulmaz ve elle kaldırma istenir. Benzerlik: hook adını taşıyan yol parçası
// ya da kayıtlı komutla paylaşılan anlamlı bir belirteç (yorumlayıcı adları hariç).
const RUNNER_TOKENS = new Set([
  'node', 'nodejs', 'python', 'python3', 'python.exe', 'bash', 'sh', 'zsh', 'dash', 'npx', 'pnpm', 'yarn',
  'deno', 'bun', 'ruby', 'pwsh', 'powershell', 'cmd', 'cmd.exe', 'exec', 'sudo', 'env',
]);

function entryCommands(entry) {
  if (!isPlainObject(entry)) return [];
  if (Array.isArray(entry.hooks)) {
    return entry.hooks
      .map((handler) => (isPlainObject(handler) && typeof handler.command === 'string' ? handler.command : null))
      .filter((cmd) => cmd !== null);
  }
  return typeof entry.command === 'string' ? [entry.command] : [];
}

function meaningfulTokens(commands) {
  return commands.join(' ').split(/\s+/)
    .map(normalizeCommandToken)
    .filter((tok) => tok && !tok.startsWith('-') && !RUNNER_TOKENS.has(tok.toLowerCase()));
}

function isEditedManagedEntry(item, recorded, name) {
  if (!isPlainObject(item) || !isPlainObject(recorded)) return false;
  if (deepEqual(item, recorded)) return false;
  const reference = new Set(meaningfulTokens(entryCommands(recorded)));
  const tokens = meaningfulTokens(entryCommands(item));
  if (tokens.length === 0) return false;
  const mentionsName = tokens.some((tok) => tok.includes(name) && /[./\\]/.test(tok));
  return mentionsName || tokens.some((tok) => reference.has(tok));
}

function editedEntryCount(config, event, recorded, name) {
  if (!isPlainObject(config.hooks) || !Array.isArray(config.hooks[event])) return 0;
  return config.hooks[event].filter((item) => isEditedManagedEntry(item, recorded, name)).length;
}

function selectHarnesses({ resolved, harnessIds = null }) {
  const all = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: !!resolved.legacy,
  });
  if (harnessIds !== null && harnessIds !== undefined) {
    const ids = (Array.isArray(harnessIds) ? harnessIds : String(harnessIds).split(','))
      .map((s) => String(s).trim())
      .filter(Boolean);
    if (ids.length === 0) return { ok: false, code: 'no-harness' };
    const byId = new Map(all.map((h) => [h.id, h]));
    const out = [];
    const seen = new Set();
    for (const id of ids) {
      if (!byId.has(id)) return { ok: false, code: 'unknown-harness', id };
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(byId.get(id));
    }
    return { ok: true, harnesses: out };
  }
  return { ok: true, harnesses: all.filter((h) => h.enabled) };
}

function selectHookDefinitions({ entries, names }) {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const requested = Array.isArray(names) ? names.map((n) => String(n)) : [];
  if (requested.length === 0) {
    return { ok: true, hooks: entries.filter((e) => e.valid).map((e) => e.hook) };
  }
  const hooks = [];
  const seen = new Set();
  for (const name of requested) {
    if (!isValidName(name)) return { ok: false, code: 'invalid-name', name };
    if (seen.has(name)) continue;
    seen.add(name);
    const entry = byName.get(name);
    if (!entry) return { ok: false, code: 'not-found', name };
    if (!entry.valid) return { ok: false, code: 'invalid', name, error: entry.error };
    hooks.push(entry.hook);
  }
  return { ok: true, hooks };
}

function publicHookEntry(entry) {
  if (!entry.valid || !entry.hook) {
    return { name: entry.name, file: entry.file, valid: false, error: entry.error };
  }
  return { file: entry.file, valid: true, error: null, ...entry.hook };
}

function publicAction(action) {
  const out = { kind: action.kind };
  if (action.harness !== undefined) out.harness = action.harness;
  if (action.name !== undefined) out.name = action.name;
  if (action.event !== undefined) out.event = action.event;
  if (action.oldEvent !== undefined) out.oldEvent = action.oldEvent;
  if (action.file !== undefined) out.file = action.file;
  if (action.error !== undefined) out.error = action.error;
  if (action.reason !== undefined) out.reason = action.reason;
  if (action.count !== undefined) out.count = action.count;
  if (action.backup === true) out.backup = true;
  return out;
}

function buildHooksPlan({
  resolved = resolveConfig(),
  names = [],
  harnessIds = null,
  mode = 'install',
  allowRelative = false,
} = {}) {
  const selectedHarnesses = selectHarnesses({ resolved, harnessIds });
  if (!selectedHarnesses.ok) return { ok: false, ...selectedHarnesses };
  const stateRead = readState(resolved);
  if (!stateRead.ok) {
    return { ok: false, code: 'state-invalid', error: stateRead.error, file: stateRead.file };
  }
  const entries = collectHookDefinitions({ resolved });
  const validEntries = entries.filter((e) => e.valid);
  const validByName = new Map(validEntries.map((e) => [e.name, e.hook]));
  const entryByName = new Map(entries.map((e) => [e.name, e]));
  const actions = [];
  const cfgCache = new Map();

  const loadCfg = (harness, adapter) => {
    if (cfgCache.has(harness.id)) return cfgCache.get(harness.id);
    const read = readHookConfigFile(adapter, resolved.paths.home);
    const state = {
      ...read,
      mutated: false,
      backupPlanned: false,
    };
    cfgCache.set(harness.id, state);
    return state;
  };

  const markMutation = (cfgState, adapter) => {
    if (!cfgState.mutated) {
      cfgState.mutated = true;
      if (adapter.id === 'cursor' && cfgState.config.version === undefined) cfgState.config.version = 1;
      if (cfgState.exists && !cfgState.backupPlanned) {
        cfgState.backupPlanned = true;
        return true;
      }
    }
    return false;
  };

  if (mode === 'install') {
    const picked = selectHookDefinitions({ entries, names });
    if (!picked.ok) return { ok: false, ...picked };
    const defs = picked.hooks;
    // Göreli komut yolu: önizleme ve --apply reddeder (yalnız allowRelative ile kurulur).
    if (!allowRelative) {
      const relative = defs.filter((def) => def.relativeCommand).map((def) => def.name);
      if (relative.length > 0) return { ok: false, code: 'relative-command', names: relative };
    }
    for (const h of selectedHarnesses.harnesses) {
      const adapter = ADAPTERS[h.id];
      const applicable = defs.filter((def) => !def.harnesses || def.harnesses.includes(h.id));
      if (applicable.length === 0) continue;
      if (!adapter) {
        for (const def of applicable) {
          actions.push({
            kind: 'hooks-unsupported', harness: h.id, name: def.name, event: def.event,
            reason: 'harness-hooks-unsupported',
          });
        }
        continue;
      }
      const cfgState = loadCfg(h, adapter);
      if (!cfgState.ok) {
        for (const def of applicable) {
          if (cfgState.symlink) {
            actions.push({
              kind: 'hooks-skip-link', harness: h.id, name: def.name, event: def.event, file: cfgState.file,
            });
          } else {
            actions.push({
              kind: 'hooks-config-invalid', harness: h.id, name: def.name, event: def.event,
              file: cfgState.file, error: cfgState.error,
            });
          }
        }
        continue;
      }
      for (const def of applicable) {
        const actualEvent = adapter.mapEvent(def.event);
        if (actualEvent === null) {
          actions.push({
            kind: 'hooks-unsupported', harness: h.id, name: def.name, event: def.event,
            reason: 'event-unsupported',
          });
          continue;
        }
        const desiredEntry = adapter.buildEntry(def);
        const oldRec = getStateEntry(stateRead.state, h.id, def.name);
        const desiredPresent = findExactEntry(cfgState.config, actualEvent, desiredEntry);
        const oldEvent = oldRec ? oldRec.event : null;
        const oldMatchesDesired = !!oldRec && oldEvent === actualEvent && deepEqual(oldRec.entry, desiredEntry);
        let oldPresent = false;
        if (oldRec && isPlainObject(cfgState.config.hooks) && Array.isArray(cfgState.config.hooks[oldEvent])) {
          oldPresent = cfgState.config.hooks[oldEvent].some((item) => deepEqual(item, oldRec.entry));
        }
        const stateSet = { harness: h.id, name: def.name, event: actualEvent, entry: desiredEntry };

        if (oldMatchesDesired) {
          if (desiredPresent) {
            actions.push({
              kind: 'hooks-identical', harness: h.id, name: def.name, event: actualEvent,
              file: cfgState.file, stateSet,
            });
          } else {
            ensureEventArray(cfgState.config, actualEvent).push(desiredEntry);
            const backup = markMutation(cfgState, adapter);
            actions.push({
              kind: 'hooks-add', harness: h.id, name: def.name, event: actualEvent,
              file: cfgState.file, config: cloneValue(cfgState.config), backup, stateSet,
            });
          }
          continue;
        }

        if (oldRec) {
          // Eski hub kaydı ya değişti ya da hedef event değişti.
          if (!oldPresent && desiredPresent) {
            actions.push({
              kind: 'hooks-identical', harness: h.id, name: def.name, event: actualEvent,
              file: cfgState.file, stateSet,
            });
            continue;
          }
          let configChanged = false;
          if (oldPresent) {
            removeExactEntries(cfgState.config, oldEvent, oldRec.entry);
            configChanged = true;
          }
          if (!desiredPresent) {
            ensureEventArray(cfgState.config, actualEvent).push(desiredEntry);
            configChanged = true;
          }
          if (configChanged) {
            const backup = markMutation(cfgState, adapter);
            actions.push({
              kind: 'hooks-update', harness: h.id, name: def.name, event: actualEvent,
              oldEvent: oldEvent !== actualEvent ? oldEvent : undefined,
              file: cfgState.file, config: cloneValue(cfgState.config), backup, stateSet,
            });
          } else {
            actions.push({
              kind: 'hooks-identical', harness: h.id, name: def.name, event: actualEvent,
              file: cfgState.file, stateSet,
            });
          }
          continue;
        }

        if (desiredPresent) {
          actions.push({
            kind: 'hooks-identical', harness: h.id, name: def.name, event: actualEvent,
            file: cfgState.file, stateSet,
          });
          continue;
        }
        ensureEventArray(cfgState.config, actualEvent).push(desiredEntry);
        const backup = markMutation(cfgState, adapter);
        actions.push({
          kind: 'hooks-add', harness: h.id, name: def.name, event: actualEvent,
          file: cfgState.file, config: cloneValue(cfgState.config), backup, stateSet,
        });
      }
    }
    return {
      ok: true,
      mode: 'install',
      actions,
      stateFile: stateRead.file,
      hookNames: defs.map((d) => d.name),
      entries,
    };
  }

  // mode === 'remove'
  const requested = Array.isArray(names) ? names.map((n) => String(n)) : [];
  const explicit = requested.length > 0;
  let candidateNames;
  if (explicit) {
    candidateNames = [];
    const seen = new Set();
    for (const name of requested) {
      if (!isValidName(name)) return { ok: false, code: 'invalid-name', name };
      if (seen.has(name)) continue;
      seen.add(name);
      const inState = selectedHarnesses.harnesses.some((h) => getStateEntry(stateRead.state, h.id, name));
      const defEntry = entryByName.get(name);
      if (!inState && !defEntry) return { ok: false, code: 'not-found', name };
      if (!inState && defEntry && !defEntry.valid) {
        return { ok: false, code: 'invalid', name, error: defEntry.error };
      }
      candidateNames.push(name);
    }
  } else {
    const set = new Set(validEntries.map((e) => e.name));
    for (const h of selectedHarnesses.harnesses) {
      const map = stateRead.state.installed[h.id];
      if (isPlainObject(map)) {
        for (const name of Object.keys(map)) set.add(name);
      }
    }
    candidateNames = [...set].sort();
  }
  if (candidateNames.length === 0) {
    return { ok: true, mode: 'remove', actions: [], stateFile: stateRead.file, hookNames: [], entries };
  }

  for (const h of selectedHarnesses.harnesses) {
    const adapter = ADAPTERS[h.id];
    if (!adapter) {
      const relevant = candidateNames.filter((name) => {
        if (explicit) return true;
        return validByName.has(name) || !!getStateEntry(stateRead.state, h.id, name);
      });
      for (const name of relevant) {
        const def = validByName.get(name);
        actions.push({
          kind: 'hooks-unsupported', harness: h.id, name,
          ...(def ? { event: def.event } : {}),
          reason: 'harness-hooks-unsupported',
        });
      }
      continue;
    }
    const cfgState = loadCfg(h, adapter);
    if (!cfgState.ok) {
      for (const name of candidateNames) {
        const def = validByName.get(name);
        const hasState = !!getStateEntry(stateRead.state, h.id, name);
        if (!explicit && !hasState && !(def && (!def.harnesses || def.harnesses.includes(h.id)))) continue;
        if (cfgState.symlink) {
          actions.push({
            kind: 'hooks-skip-link', harness: h.id, name, ...(def ? { event: def.event } : {}), file: cfgState.file,
          });
        } else {
          actions.push({
            kind: 'hooks-config-invalid', harness: h.id, name, ...(def ? { event: def.event } : {}),
            file: cfgState.file, error: cfgState.error,
          });
        }
      }
      continue;
    }
    for (const name of candidateNames) {
      const stateRec = getStateEntry(stateRead.state, h.id, name);
      const validDef = validByName.get(name) || null;
      const defApplies = validDef && (!validDef.harnesses || validDef.harnesses.includes(h.id));
      if (!explicit && !stateRec && !defApplies) continue;
      if (!stateRec && !validDef) {
        if (explicit) actions.push({ kind: 'hooks-absent', harness: h.id, name, file: cfgState.file });
        continue;
      }
      if (stateRec) {
        const event = stateRec.event;
        let found = false;
        if (isPlainObject(cfgState.config.hooks) && Array.isArray(cfgState.config.hooks[event])) {
          found = removeExactEntries(cfgState.config, event, stateRec.entry);
        }
        const stateRemove = { harness: h.id, name };
        if (found) {
          const backup = markMutation(cfgState, adapter);
          actions.push({
            kind: 'hooks-remove', harness: h.id, name, event,
            file: cfgState.file, config: cloneValue(cfgState.config), backup, stateRemove,
          });
        } else {
          // Birebir kayıt yok: kullanıcı düzenlemişse dokunulmaz (hooks-edited, çıkış 1); yoksa yalnız eski state temizlenir.
          const edited = editedEntryCount(cfgState.config, event, stateRec.entry, name);
          if (edited > 0) {
            actions.push({
              kind: 'hooks-edited', harness: h.id, name, event, file: cfgState.file, count: edited,
            });
          } else {
            actions.push({
              kind: 'hooks-absent', harness: h.id, name, event, file: cfgState.file, stateRemove,
            });
          }
        }
        continue;
      }
      // State yok: mevcut tanımdan üretilen birebir kaydı arıyoruz.
      const actualEvent = defApplies ? adapter.mapEvent(validDef.event) : null;
      if (actualEvent === null) {
        if (explicit) {
          actions.push({
            kind: 'hooks-unsupported', harness: h.id, name, event: validDef.event,
            reason: defApplies ? 'event-unsupported' : 'harness-filtered',
          });
        }
        continue;
      }
      const desiredEntry = adapter.buildEntry(validDef);
      if (findExactEntry(cfgState.config, actualEvent, desiredEntry)) {
        removeExactEntries(cfgState.config, actualEvent, desiredEntry);
        const backup = markMutation(cfgState, adapter);
        actions.push({
          kind: 'hooks-remove', harness: h.id, name, event: actualEvent,
          file: cfgState.file, config: cloneValue(cfgState.config), backup,
          stateRemove: { harness: h.id, name },
        });
      } else if (explicit) {
        actions.push({
          kind: 'hooks-absent', harness: h.id, name, event: actualEvent, file: cfgState.file,
          stateRemove: { harness: h.id, name },
        });
      }
    }
  }
  return { ok: true, mode: 'remove', actions, stateFile: stateRead.file, hookNames: candidateNames, entries };
}

// Üst dizin gerçek yolu (ör. `~/.claude` symlink ise hedef dizin); dosyanın kendisi symlink ise yazılmaz.
function realDirOf(file) {
  try {
    return fs.realpathSync(path.dirname(file));
  } catch {
    return null;
  }
}

// Atomik JSON yazma: üst dizin gerçek yola çözülür, hedef symlink/non-regular ise safe-write reddeder.
function writeJsonAtomicAt(file, value) {
  const dir = realDirOf(file);
  return writeJsonAtomic(dir ? path.join(dir, path.basename(file)) : file, value);
}

function applyHooksPlan(plan, { resolved = resolveConfig(), log = () => {}, backupDir, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const done = [];
  const failed = [];
  const skipped = [];
  const clearedStale = [];
  const actions = plan && Array.isArray(plan.actions) ? plan.actions : [];
  const stateRead = readState(resolved);
  if (!stateRead.ok) {
    const action = { kind: 'hooks-state-invalid', file: stateRead.file, error: stateRead.error };
    failed.push(action);
    return { done, failed, skipped, clearedStale, stateFile: stateRead.file, stateWritten: false, journal: { ok: false, error: 'state-invalid' } };
  }
  const originalState = cloneValue(stateRead.state);
  const state = cloneValue(stateRead.state);
  const backupRoot = backupDir || resolved.paths.backupDir;
  const journalEntries = [];
  const created = [];
  const journalCommand = plan && plan.mode === 'remove' ? 'hooks remove' : 'hooks install';
  const emit = (icon, action, detail = '') => {
    log(t(lang, 'hooks.action', {
      icon,
      kind: action.kind,
      harness: action.harness ? `[${action.harness}] ` : '',
      name: action.name || '',
      detail,
    }));
  };

  for (const action of actions) {
    if (!action || typeof action.kind !== 'string') {
      if (action) failed.push(action);
      continue;
    }
    if (action.kind === 'hooks-unsupported' || action.kind === 'hooks-skip-link') {
      skipped.push(action);
      continue;
    }
    if (action.kind === 'hooks-config-invalid') {
      failed.push(action);
      emit('✗', action, actionDetail(action, lang));
      continue;
    }
    if (action.kind === 'hooks-edited') {
      // Kullanıcı tarafından düzenlenmiş kayda dokunulmaz: başarısız sayılır (çıkış 1), state korunur.
      failed.push(action);
      emit('✗', action, actionDetail(action, lang));
      continue;
    }
    if (action.kind === 'hooks-identical') {
      if (action.stateSet) {
        setStateEntry(state, action.stateSet.harness, action.stateSet.name, action.stateSet);
      }
      continue;
    }
    if (action.kind === 'hooks-absent') {
      if (action.stateRemove) {
        removeStateEntry(state, action.stateRemove.harness, action.stateRemove.name);
        clearedStale.push(`${action.stateRemove.harness}/${action.stateRemove.name}`);
      }
      skipped.push(action);
      emit('ℹ', action, actionDetail(action, lang));
      continue;
    }
    if (action.kind === 'hooks-add' || action.kind === 'hooks-update' || action.kind === 'hooks-remove') {
      if (action.file && isSymlink(action.file)) {
        const skippedAction = { ...action, kind: 'hooks-skip-link' };
        skipped.push(skippedAction);
        emit('•', skippedAction);
        continue;
      }
      try {
        const existed = !!lstatOrNull(action.file);
        if (action.backup && action.file) {
          // Aynı gün yedeklerin üzerine yazılmaz: settings.json → settings.1.json → …
          const backed = backupFile(action.file, {
            backupDir: backupRoot,
            segments: ['hooks', action.harness, path.basename(action.file)],
          });
          if (backed.backup) journalEntries.push({ original: action.file, backup: backed.backup });
        }
        writeJsonAtomicAt(action.file, action.config);
        if (!existed) created.push(action.file);
        done.push(action);
        if (action.stateSet) setStateEntry(state, action.stateSet.harness, action.stateSet.name, action.stateSet);
        if (action.stateRemove) removeStateEntry(state, action.stateRemove.harness, action.stateRemove.name);
        emit('✓', action);
      } catch (e) {
        failed.push(action);
        emit('✗', action, e && e.message ? `: ${e.message}` : '');
      }
      continue;
    }
    failed.push(action);
    emit('✗', action);
  }

  let stateWritten = false;
  if (!deepEqual(originalState, state)) {
    const stateFile = stateRead.file;
    try {
      const installedCount = Object.keys(state.installed || {}).length;
      const existingStateStat = lstatOrNull(stateFile);
      if (existingStateStat && (existingStateStat.isSymbolicLink() || !existingStateStat.isFile())) {
        throw new Error('state file is a symlink or non-regular file');
      }
      if (existingStateStat) {
        const backed = backupFile(stateFile, {
          backupDir: backupRoot,
          segments: ['hooks', 'state', path.basename(stateFile)],
        });
        if (backed.backup) journalEntries.push({ original: stateFile, backup: backed.backup });
      }
      if (installedCount === 0) {
        if (existingStateStat) fs.unlinkSync(stateFile);
      } else {
        writeJsonAtomicAt(stateFile, { version: HOOKS_STATE_VERSION, installed: state.installed });
        if (!existingStateStat) created.push(stateFile);
      }
      stateWritten = true;
    } catch (e) {
      failed.push({ kind: 'hooks-state-write-failed', file: stateFile, error: e && e.message ? e.message : String(e) });
    }
  }

  // Her uygulanan install/remove için tek geri alma kaydı (backup undo).
  let journal = { ok: false, error: 'nothing-to-journal' };
  if (done.length > 0 || clearedStale.length > 0) {
    if (journalEntries.length > 0 || created.length > 0) {
      journal = appendJournal({
        backupDir: backupRoot,
        command: journalCommand,
        entries: journalEntries,
        created,
        now,
        extra: { applied: done.length },
      });
    } else {
      journal = { ok: false, error: 'nothing-to-journal' };
    }
  }
  return { done, failed, skipped, clearedStale, stateFile: stateRead.file, stateWritten, journal };
}

function mapPlanError(lang, error) {
  if (!error) return t(lang, 'hooks.error.generic');
  if (error.code === 'not-found') return t(lang, 'hooks.error.notFound', { name: error.name });
  if (error.code === 'invalid') return t(lang, 'hooks.error.invalid', { name: error.name, error: error.error });
  if (error.code === 'invalid-name') return t(lang, 'hooks.error.invalidName', { name: error.name });
  if (error.code === 'unknown-harness') return t(lang, 'hooks.error.unknownHarness', { id: error.id });
  if (error.code === 'state-invalid') return t(lang, 'hooks.error.stateInvalid', { error: error.error });
  if (error.code === 'no-harness') return t(lang, 'hooks.error.noHarness');
  if (error.code === 'relative-command') return t(lang, 'hooks.error.relativeCommand', { names: (error.names || []).join(', ') });
  return t(lang, 'hooks.error.generic');
}

function actionDetail(action, lang = 'en') {
  if (!action) return '';
  if (action.error) return `: ${action.error}`;
  if (action.reason) return `: ${action.reason}`;
  if (action.kind === 'hooks-identical') return ' (already installed)';
  if (action.kind === 'hooks-edited') return `: ${t(lang, 'hooks.detail.edited', { file: action.file })}`;
  if (action.kind === 'hooks-absent') {
    return `: ${t(lang, action.stateRemove ? 'hooks.detail.absentStale' : 'hooks.detail.absent')}`;
  }
  return '';
}

function iconOf(action) {
  if (action.kind === 'hooks-config-invalid' || action.kind === 'hooks-edited') return '✗';
  if (action.kind === 'hooks-absent') return 'ℹ';
  return '•';
}

function logAction(action, lang, log) {
  log(t(lang, 'hooks.action', {
    icon: iconOf(action),
    kind: action.kind,
    harness: action.harness ? `[${action.harness}] ` : '',
    name: action.name || '',
    detail: actionDetail(action, lang),
  }));
}

// <hubRoot>/hub.signatures.json varsa doğrular (verifyImpl test enjeksiyonu). Yoksa { present:false, ok:true }.
// signing.js çağrı anında yüklenir: signing → versioning → doctor → hooks döngüsünü kırar.
function hubSignatureState({ resolved = resolveConfig(), verifyImpl = null } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const file = typeof paths.signaturesFile === 'string' && paths.signaturesFile
    ? paths.signaturesFile
    : path.join(paths.hubRoot || '.', SIGNATURES_FILE);
  if (!lstatOrNull(file)) return { present: false, ok: true, errors: [], file };
  // eslint-disable-next-line global-require
  const verify = typeof verifyImpl === 'function' ? verifyImpl : require('./signing.js').verifyHubSignatures;
  let res;
  try {
    res = verify({ resolved });
  } catch {
    res = { ok: false, errors: ['signature-invalid'] };
  }
  const ok = !!(res && res.ok);
  const errors = res && Array.isArray(res.errors) && res.errors.length > 0 ? res.errors : (ok ? [] : ['signature-invalid']);
  return { present: true, ok, errors, file };
}

function hasMutatingAction(plan) {
  return (plan.actions || []).some((a) => ['hooks-add', 'hooks-update', 'hooks-remove'].includes(a.kind));
}

function hasCodexAction(plan) {
  return (plan.actions || []).some((a) => a.harness === 'codex'
    && ['hooks-add', 'hooks-update', 'hooks-remove', 'hooks-identical'].includes(a.kind));
}

function hasEditedAction(plan) {
  return (plan.actions || []).some((a) => a.kind === 'hooks-edited');
}

function relativeHookNames(entries) {
  return entries.filter((e) => e.valid && e.hook && e.hook.relativeCommand).map((e) => e.name);
}

function cmdHooksList({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const entries = collectHookDefinitions({ resolved });
  if (json) {
    log(JSON.stringify({ hooks: entries.map(publicHookEntry) }, null, 2));
    return 0;
  }
  if (entries.length === 0) {
    log(t(lang, 'hooks.listEmpty'));
    return 0;
  }
  log(t(lang, 'hooks.listHeader', { count: entries.length }));
  for (const entry of entries) {
    if (!entry.valid) {
      log(t(lang, 'hooks.listInvalidRow', { name: entry.name, file: entry.file, error: entry.error }));
      continue;
    }
    const hook = entry.hook;
    log(t(lang, 'hooks.listRow', {
      name: hook.name,
      event: hook.event,
      matcher: hook.matcher !== undefined ? ` matcher: ${hook.matcher}` : '',
      command: hook.command,
      timeout: hook.timeout !== undefined ? ` timeout: ${hook.timeout}s` : '',
      description: hook.description ? ` — ${hook.description}` : '',
    }));
    if (hook.relativeCommand) log(t(lang, 'hooks.relativeWarning', { name: hook.name }));
  }
  return 0;
}

function cmdHooksStatus({
  resolved = resolveConfig(),
  harnessIds = null,
  json = false,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const selected = selectHarnesses({ resolved, harnessIds });
  if (!selected.ok) {
    errorLog(mapPlanError(lang, selected));
    return 1;
  }
  const stateRead = readState(resolved);
  if (!stateRead.ok) {
    errorLog(mapPlanError(lang, { code: 'state-invalid', error: stateRead.error }));
    return 1;
  }
  const entries = collectHookDefinitions({ resolved });
  const validDefs = entries.filter((e) => e.valid).map((e) => e.hook);
  const harnessRows = [];
  let hasInvalid = false;
  for (const h of selected.harnesses) {
    const adapter = ADAPTERS[h.id];
    if (!adapter) {
      harnessRows.push({
        id: h.id, supported: false, status: 'unsupported', configPath: null,
        installed: [], missing: [], error: null,
      });
      continue;
    }
    const cfg = readHookConfigFile(adapter, resolved.paths.home);
    if (!cfg.ok) {
      hasInvalid = true;
      harnessRows.push({
        id: h.id,
        supported: true,
        status: 'invalid',
        configPath: cfg.file,
        installed: [],
        missing: [],
        error: cfg.error,
      });
      continue;
    }
    const applicable = validDefs.filter((def) => {
      if (def.harnesses && !def.harnesses.includes(h.id)) return false;
      return adapter.mapEvent(def.event) !== null;
    });
    const installed = [];
    const missing = [];
    for (const def of applicable) {
      const actualEvent = adapter.mapEvent(def.event);
      const desired = adapter.buildEntry(def);
      if (cfg.exists && findExactEntry(cfg.config, actualEvent, desired)) installed.push(def.name);
      else missing.push(def.name);
    }
    let status;
    if (applicable.length === 0) status = 'ok';
    else if (missing.length === 0) status = 'ok';
    else if (installed.length > 0) status = 'partial';
    else status = 'missing';
    harnessRows.push({
      id: h.id,
      supported: true,
      status,
      configPath: cfg.file,
      installed,
      missing,
      error: null,
    });
  }
  if (json) {
    log(JSON.stringify({
      hooks: entries.map(publicHookEntry),
      harnesses: harnessRows,
    }, null, 2));
    return hasInvalid ? 1 : 0;
  }
  log(t(lang, 'hooks.statusHeader'));
  for (const row of harnessRows) {
    log(t(lang, 'hooks.statusRow', {
      harness: row.id,
      status: row.status,
      installed: row.installed.length ? row.installed.join(', ') : '-',
      missing: row.missing.length ? row.missing.join(', ') : '-',
      error: row.error ? ` (${row.error})` : '',
    }));
  }
  for (const name of relativeHookNames(entries)) {
    log(t(lang, 'hooks.relativeWarning', { name }));
  }
  return hasInvalid ? 1 : 0;
}

function cmdHooksInstall({
  names = [],
  harnessIds = null,
  apply = false,
  allowRelative = false,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  verifyImpl = null,
  now = new Date(),
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  // hub.signatures.json varsa önce doğrulanır: başarısızsa --apply reddedilir (hook'lar doğrudan kod çalıştırır).
  const signature = hubSignatureState({ resolved, verifyImpl });
  const signatureField = signature.present ? { signature: { ok: signature.ok, errors: signature.errors } } : {};
  if (apply && signature.present && !signature.ok) {
    errorLog(t(lang, 'hooks.error.signatureInvalid', { errors: signature.errors.join(', ') }));
    return 1;
  }
  const plan = buildHooksPlan({ resolved, names, harnessIds, mode: 'install', allowRelative });
  if (!plan.ok) {
    errorLog(mapPlanError(lang, plan));
    return 1;
  }
  const warnSignature = () => {
    if (signature.present && !signature.ok) {
      log(t(lang, 'hooks.warn.signatureInvalid', { errors: signature.errors.join(', ') }));
    }
  };
  if (json) {
    if (!apply) {
      log(JSON.stringify({
        applied: false,
        actions: plan.actions.map(publicAction),
        hooks: plan.hookNames,
        stateFile: plan.stateFile,
        ...signatureField,
      }, null, 2));
      return 0;
    }
    const res = applyHooksPlan(plan, { resolved, log: () => {}, now });
    log(JSON.stringify({
      applied: true,
      actions: plan.actions.map(publicAction),
      hooks: plan.hookNames,
      done: res.done.map(publicAction),
      failed: res.failed.map(publicAction),
      skipped: res.skipped.map(publicAction),
      stateFile: res.stateFile,
      stateWritten: res.stateWritten,
      journal: { ok: res.journal.ok, error: res.journal.error || null },
      ...signatureField,
    }, null, 2));
    return res.failed.length ? 1 : 0;
  }
  if (plan.actions.length === 0) {
    log(t(lang, 'hooks.nothing'));
    return 0;
  }
  for (const action of plan.actions) logAction(action, lang, log);
  if (!hasMutatingAction(plan)) {
    log(t(lang, 'hooks.noChanges'));
    if (!apply) {
      warnSignature();
      return 0;
    }
  }
  if (!apply) {
    log(t(lang, 'hooks.previewInstall'));
    if (hasCodexAction(plan)) log(t(lang, 'hooks.codexTrust'));
    warnSignature();
    return 0;
  }
  const res = applyHooksPlan(plan, { resolved, log, now });
  log(t(lang, 'hooks.installApplied', {
    done: res.done.length,
    failed: res.failed.length,
    skipped: res.skipped.length,
  }));
  if (hasCodexAction(plan)) log(t(lang, 'hooks.codexTrust'));
  return res.failed.length ? 1 : 0;
}

function cmdHooksRemove({
  names = [],
  harnessIds = null,
  apply = false,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  now = new Date(),
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const plan = buildHooksPlan({ resolved, names, harnessIds, mode: 'remove' });
  if (!plan.ok) {
    errorLog(mapPlanError(lang, plan));
    return 1;
  }
  // Dürüst çıkış kodu: kullanıcı tarafından düzenlenmiş kayıt varsa (dokunulmaz) önizleme ve apply 1 döner.
  const editedCount = plan.actions.filter((a) => a.kind === 'hooks-edited').length;
  if (json) {
    if (!apply) {
      log(JSON.stringify({
        applied: false,
        actions: plan.actions.map(publicAction),
        hooks: plan.hookNames,
        stateFile: plan.stateFile,
        edited: editedCount,
      }, null, 2));
      return editedCount > 0 ? 1 : 0;
    }
    const res = applyHooksPlan(plan, { resolved, log: () => {}, now });
    log(JSON.stringify({
      applied: true,
      actions: plan.actions.map(publicAction),
      hooks: plan.hookNames,
      done: res.done.map(publicAction),
      failed: res.failed.map(publicAction),
      skipped: res.skipped.map(publicAction),
      stateFile: res.stateFile,
      stateWritten: res.stateWritten,
      clearedStale: res.clearedStale,
      edited: res.failed.filter((a) => a.kind === 'hooks-edited').length,
      journal: { ok: res.journal.ok, error: res.journal.error || null },
    }, null, 2));
    return res.failed.length ? 1 : 0;
  }
  if (plan.actions.length === 0) {
    log(t(lang, 'hooks.nothing'));
    return 0;
  }
  for (const action of plan.actions) logAction(action, lang, log);
  if (!hasMutatingAction(plan)) {
    log(t(lang, 'hooks.noChanges'));
    if (!apply) return hasEditedAction(plan) ? 1 : 0;
  }
  if (!apply) {
    log(t(lang, 'hooks.previewRemove'));
    return hasEditedAction(plan) ? 1 : 0;
  }
  const res = applyHooksPlan(plan, { resolved, log, now });
  log(t(lang, 'hooks.removeApplied', {
    done: res.done.length,
    failed: res.failed.length,
    skipped: res.skipped.length,
  }));
  if (res.clearedStale.length > 0) {
    log(t(lang, 'hooks.remove.staleState', { names: res.clearedStale.join(', ') }));
  }
  const editedApplied = res.failed.filter((a) => a.kind === 'hooks-edited').length;
  if (editedApplied > 0) log(t(lang, 'hooks.remove.edited', { count: editedApplied }));
  return res.failed.length ? 1 : 0;
}

module.exports = {
  HOOKS_STATE_VERSION,
  HOOK_EVENTS,
  MANAGED_HARNESS_IDS,
  ADAPTERS,
  hasRelativeCommand,
  validateHookDefinition,
  collectHookDefinitions,
  buildHooksPlan,
  applyHooksPlan,
  hubSignatureState,
  cmdHooksList,
  cmdHooksStatus,
  cmdHooksInstall,
  cmdHooksRemove,
};
