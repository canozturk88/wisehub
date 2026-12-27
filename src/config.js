'use strict';
// wisehub — config çekirdeği: katmanlı config (user + hub.json), legacy mod, türetilmiş yollar.
// Sıfır bağımlılık, Node >= 22. Sadece okur; hiçbir dosyayı yazmaz.

const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * @typedef {Object} UpdateDef
 * @property {'npm'} [kind]
 * @property {string} [pkg]
 * @property {string} [versionFile]
 * @property {string} [manifestFile]
 * @property {string} [cmd]
 */

/**
 * @typedef {Object} HarnessOverride
 * @property {boolean} [enabled]
 * @property {string|null} [skillsDir]
 * @property {string|null} [agentsDir]
 * @property {Object|null} [mcp]
 * @property {boolean} [canonical]  Kanonik mod: harness hub klasörünü doğrudan okur, link kurulmaz.
 */

/**
 * @typedef {{ skills?: string[], exclude?: string[] }} SkillSetDef
 */

/**
 * @typedef {Object} EffectiveConfig
 * @property {1} version
 * @property {{ root: string, remote: string|null, branch: string|null }} hub
 * @property {Record<string, HarnessOverride>} harnesses
 * @property {string[]} protected
 * @property {Record<string, UpdateDef>} updates
 * @property {Array<{ name: string, url: string, branch?: string }>} setupSources
 * @property {string[]} defaultSetups
 * @property {'tr'|'en'} lang
 * @property {boolean} stats
 * @property {Record<string, SkillSetDef>} sets
 * @property {string|null} activeSet
 * @property {{ name: string|null, repo: string|null, branch: string|null, exclude: string[] }} machine  Makine senkronu (yalnız kullanıcı config'inden; asla hub.json'dan). exclude = "sadece bu makinede" skill adları (compare/sync iki taraftan çıkarır).
 */

/**
 * @typedef {Object} Paths
 * @property {string} home
 * @property {string} hubRoot
 * @property {string} skillsDir
 * @property {string} lockFile
 * @property {string} agentsDir
 * @property {string} mcpDir
 * @property {string} setupsDir
 * @property {string} profilesDir
 * @property {string} hubConfigFile
 * @property {string} hubLockFile
 * @property {string} catalogFile
 * @property {string} signaturesFile
 * @property {string} userConfigPath
 * @property {string} backupDir
 * @property {string} sourcesDir
 * @property {string} snapshotsDir
 * @property {string} auditLogFile
 * @property {string} queueFile
 * @property {string} signingKeyFile
 * @property {string} signingPublicKeyFile
 * @property {string} trustedKeysFile
 * @property {string} statsFile
 * @property {string} legacyRoot
 * @property {string} reposDir           Paylaşılan hub repo klonları (<home>/.wise-skill-hub/repos)
 * @property {string} machineStateFile   Bu makinenin yerel kimliği (<home>/.wise-skill-hub/machine.json)
 */

/**
 * @typedef {Object} Resolved
 * @property {EffectiveConfig} config
 * @property {Paths} paths
 * @property {boolean} legacy
 * @property {string[]} warnings
 */

const LEGACY_PROTECTED = ['aso', 'ego-browser'];

// Updates are fully generic: configure them per project/hub via `updates` in config.
// Example: { "<id>": { "kind": "npm", "pkg": "some-tool", "versionFile": "~/.some-tool/version.toml", "cmd": "npx some-tool@latest install" } }
const LEGACY_UPDATES = {};

function configError(message) {
  const err = new Error(message);
  err.code = 'ECONFIG';
  return err;
}

function cloneLegacyUpdates() {
  return Object.fromEntries(Object.entries(LEGACY_UPDATES).map(([k, v]) => [k, { ...v }]));
}

// Varsayılan dil (hiçbir katman lang belirtmediyse): sistem yerel ayarı Türkçe ise 'tr', değilse 'en'.
// Sıra: LC_ALL → LC_MESSAGES → LANG → Intl yerel ayarı. Açık config (user > hub.json) her zaman kazanır.
function detectLocaleLang({ env = process.env } = {}) {
  const e = env && typeof env === 'object' ? env : {};
  let tag = '';
  for (const key of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const value = e[key];
    if (typeof value === 'string' && value.trim()) {
      tag = value.trim();
      break;
    }
  }
  if (!tag) {
    try {
      tag = Intl.DateTimeFormat().resolvedOptions().locale || '';
    } catch {
      tag = '';
    }
  }
  return /^tr(?:[-_.@]|$)/i.test(tag) ? 'tr' : 'en';
}

// Baştaki ~ / ~/ / ~\ → homeDir; diğerleri aynen (boşluk/Unicode korunur).
function expandHome(p, homeDir = os.homedir()) {
  if (typeof p !== 'string') return p;
  if (p === '~') return homeDir;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(homeDir, p.slice(2));
  return p;
}

// Dosya yok: {exists:false, value:null, error:null}; bozuk JSON/okuma hatası: {exists:true, value:null, error}.
function loadJsonFile(file) {
  if (!fs.existsSync(file)) return { exists: false, value: null, error: null };
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return { exists: true, value: JSON.parse(raw), error: null };
  } catch (err) {
    return { exists: true, value: null, error: err && err.message ? err.message : String(err) };
  }
}

function configPaths({ homeDir = os.homedir(), hubRoot, userConfigPath, date = new Date() } = {}) {
  const home = homeDir;
  const day = date.toISOString().slice(0, 10);
  return {
    home,
    hubRoot,
    skillsDir: path.join(hubRoot, 'skills'),
    lockFile: path.join(hubRoot, '.skill-lock.json'),
    agentsDir: path.join(hubRoot, 'agents'),
    mcpDir: path.join(hubRoot, 'mcp'),
    hooksDir: path.join(hubRoot, 'hooks'),
    setupsDir: path.join(hubRoot, 'setups'),
    profilesDir: path.join(hubRoot, 'profiles'),
    hubConfigFile: path.join(hubRoot, 'hub.json'),
    hubLockFile: path.join(hubRoot, 'hub.lock.json'),
    catalogFile: path.join(hubRoot, 'catalog.json'),
    signaturesFile: path.join(hubRoot, 'hub.signatures.json'),
    userConfigPath: userConfigPath || path.join(home, '.wise-skill-hub', 'config.json'),
    backupDir: path.join(home, `wise-skill-hub-backup-${day}`),
    sourcesDir: path.join(home, '.wise-skill-hub', 'sources'),
    snapshotsDir: path.join(home, '.wise-skill-hub', 'snapshots'),
    auditLogFile: path.join(home, '.wise-skill-hub', 'registry-audit.jsonl'),
    queueFile: path.join(home, '.wise-skill-hub', 'registry-queue.json'),
    signingKeyFile: path.join(home, '.wise-skill-hub', 'keys', 'hub-signing.key'),
    signingPublicKeyFile: path.join(home, '.wise-skill-hub', 'keys', 'hub-signing.pub'),
    trustedKeysFile: path.join(home, '.wise-skill-hub', 'trusted-keys.json'),
    statsFile: path.join(home, '.wise-skill-hub', 'stats.jsonl'),
    legacyRoot: path.join(home, '.agents'),
    reposDir: path.join(home, '.wise-skill-hub', 'repos'),
    machineStateFile: path.join(home, '.wise-skill-hub', 'machine.json'),
  };
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function uniqueStrings(values) {
  const seen = new Set();
  const out = [];
  for (const v of values) {
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function isGlobStringList(v) {
  return Array.isArray(v) && v.every((s) => typeof s === 'string' && s.trim() !== '');
}

// Skill setleri (F02): sets = { "<name>": { "skills": ["bmad-*"], "exclude": ["*-test"] } }.
// Yalnız bilinen alanların türü doğrulanır; kötü tür → ECONFIG. skillSets yalnız dizelerden oluşan listelerdir.
function normalizeSkillSets(raw, where) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw configError(`Geçersiz config alanı "sets" (${where}): nesne bekleniyor`);
  }
  const out = {};
  for (const [name, def] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      throw configError(`Geçersiz skill seti adı "${name}" (${where})`);
    }
    if (!isPlainObject(def)) {
      throw configError(`Geçersiz skill seti "${name}" (${where}): nesne bekleniyor`);
    }
    const set = {};
    if (def.skills !== undefined && def.skills !== null) {
      if (!isGlobStringList(def.skills)) {
        throw configError(`Geçersiz skill seti "${name}.skills" (${where}): dizge dizisi bekleniyor`);
      }
      set.skills = [...def.skills];
    }
    if (def.exclude !== undefined && def.exclude !== null) {
      if (!isGlobStringList(def.exclude)) {
        throw configError(`Geçersiz skill seti "${name}.exclude" (${where}): dizge dizisi bekleniyor`);
      }
      set.exclude = [...def.exclude];
    }
    out[name] = set;
  }
  return out;
}

// harnesses.<id>.canonical: true|false (kanonik mod — harness hub klasörünü doğrudan okur). Kötü tür → ECONFIG.
function validateHarnessOverrides(harnesses, where) {
  if (!isPlainObject(harnesses)) return;
  for (const [id, override] of Object.entries(harnesses)) {
    if (!isPlainObject(override) || override.canonical === undefined) continue;
    if (typeof override.canonical !== 'boolean') {
      throw configError(`Geçersiz config alanı "harnesses.${id}.canonical" (${where}): true veya false olmalı`);
    }
  }
}

function mergeSetupSources(hubSources, userSources) {
  const out = [];
  const seenNames = new Set();
  const seenUrls = new Set();
  const incoming = [
    ...(Array.isArray(hubSources) ? hubSources : []),
    ...(Array.isArray(userSources) ? userSources : []),
  ];
  for (const src of incoming) {
    if (!isPlainObject(src)) continue;
    if ((src.name && seenNames.has(src.name)) || (src.url && seenUrls.has(src.url))) continue;
    if (src.name) seenNames.add(src.name);
    if (src.url) seenUrls.add(src.url);
    out.push({ ...src });
  }
  return out;
}

// Makine senkronu (1.21): machine = { name, repo, branch, exclude } — yalnız kullanıcı config'inden (asla hub.json'dan:
// makine kimliği makineye özgüdür). name/repo/branch dizge veya null; boş dizge null sayılır. exclude = skill adları
// dizisi ("sadece bu makinede kalsın" istisnaları; machine compare/sync her iki taraftan çıkarıp `excluded` altında raporlar).
// Kötü tür/değer → ECONFIG.
const MACHINE_EXCLUDE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function normalizeMachineExclude(raw, where) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw configError(`Geçersiz config alanı "machine.exclude" (${where}): skill adları dizisi olmalı`);
  }
  const out = [];
  for (const item of raw) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!name || name.length > 200 || !MACHINE_EXCLUDE_NAME_RE.test(name) || name.includes('..') || name.endsWith('.')) {
      throw configError(`Geçersiz config alanı "machine.exclude" (${where}): geçersiz skill adı ${JSON.stringify(item)}`);
    }
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

function normalizeMachine(raw, where) {
  const out = { name: null, repo: null, branch: null, exclude: [] };
  if (raw === undefined || raw === null) return out;
  if (!isPlainObject(raw)) {
    throw configError(`Geçersiz config alanı "machine" (${where}): nesne bekleniyor`);
  }
  out.exclude = normalizeMachineExclude(raw.exclude, where);
  for (const key of ['name', 'repo', 'branch']) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') {
      throw configError(`Geçersiz config alanı "machine.${key}" (${where}): dizge veya null olmalı`);
    }
    out[key] = value.trim() || null;
  }
  return out;
}

function mergeConfig({ legacy, hubConfig, userConfig, homeDir = os.homedir(), env = process.env }) {
  if (legacy === true) {
    return {
      version: 1,
      hub: { root: path.join(homeDir, '.agents'), remote: null, branch: null },
      harnesses: {},
      protected: [...LEGACY_PROTECTED],
      updates: cloneLegacyUpdates(),
      setupSources: [],
      defaultSetups: [],
      // Config yokken sabit Türkçe yerine sistem yerel ayarı (Türkçe sistemlerde davranış değişmez).
      lang: detectLocaleLang({ env }),
      stats: false,
      sets: {},
      activeSet: null,
      machine: { name: null, repo: null, branch: null, exclude: [] },
    };
  }
  const user = isPlainObject(userConfig) ? userConfig : {};
  const hub = isPlainObject(hubConfig) ? hubConfig : null;
  const userHub = isPlainObject(user.hub) ? user.hub : {};
  const lang = user.lang ?? hub?.lang ?? 'en';
  if (lang !== 'tr' && lang !== 'en') {
    throw configError(`Geçersiz config alanı "lang": ${JSON.stringify(lang)} (yalnız "tr" veya "en" olabilir)`);
  }
  const hubRoot = expandHome(userHub.root || '~/.agents', homeDir);
  const hubProtected = Array.isArray(hub?.protected) ? hub.protected : [];
  const userProtected = Array.isArray(user.protected) ? user.protected : [];
  const hubUpdates = isPlainObject(hub?.updates) ? hub.updates : {};
  const userUpdates = isPlainObject(user.updates) ? user.updates : {};
  // Skill setleri: hub.json tanımlar, kullanıcı config'i ekler/aynı adda ezer. activeSet yalnız kullanıcı config'inden.
  const sets = { ...normalizeSkillSets(hub?.sets, 'hub.json'), ...normalizeSkillSets(user.sets, 'config.json') };
  let activeSet = null;
  if (user.activeSet !== undefined && user.activeSet !== null) {
    if (typeof user.activeSet !== 'string' || user.activeSet.trim() === '') {
      throw configError(`Geçersiz config alanı "activeSet" (config.json): dizge veya null olmalı`);
    }
    activeSet = user.activeSet.trim();
  }
  validateHarnessOverrides(user.harnesses, 'config.json');
  return {
    version: 1,
    hub: {
      root: hubRoot,
      remote: userHub.remote || null,
      branch: userHub.branch || null,
    },
    harnesses: isPlainObject(user.harnesses) ? user.harnesses : {},
    protected: uniqueStrings([...hubProtected, ...userProtected]),
    updates: { ...hubUpdates, ...userUpdates },
    setupSources: mergeSetupSources(hub?.setupSources, user.setupSources),
    defaultSetups: Array.isArray(hub?.defaultSetups) ? [...hub.defaultSetups] : [],
    lang,
    // Opt-in local usage/install counters are only enabled by the local user config (never by hub.json).
    stats: user.stats === true,
    sets,
    activeSet,
    machine: normalizeMachine(user.machine, 'config.json'),
  };
}

function resolveConfigFromUser({ homeDir = os.homedir(), userConfig, userConfigPath } = {}) {
  const userPath = userConfigPath || path.join(homeDir, '.wise-skill-hub', 'config.json');
  if (!isPlainObject(userConfig)) {
    throw configError(`Geçersiz user config (JSON nesnesi bekleniyor): ${userPath}`);
  }
  const hubRoot = expandHome((userConfig.hub && userConfig.hub.root) || '~/.agents', homeDir);
  const hubConfigFile = path.join(hubRoot, 'hub.json');
  const hubRead = loadJsonFile(hubConfigFile);
  if (hubRead.exists && hubRead.error) {
    throw configError(`Hub config okunamadı (${hubConfigFile}): ${hubRead.error}`);
  }
  let hubConfig = null;
  if (hubRead.exists) {
    hubConfig = hubRead.value;
    if (!isPlainObject(hubConfig)) {
      throw configError(`Geçersiz hub config (JSON nesnesi bekleniyor): ${hubConfigFile}`);
    }
  }
  const config = mergeConfig({ legacy: false, hubConfig, userConfig, homeDir });
  const paths = configPaths({ homeDir, hubRoot, userConfigPath: userPath });
  return { config, paths, legacy: false, warnings: [] };
}

function resolveConfig({ homeDir = os.homedir(), userConfigPath } = {}) {
  const userPath = userConfigPath || path.join(homeDir, '.wise-skill-hub', 'config.json');
  const userRead = loadJsonFile(userPath);
  if (userRead.exists && userRead.error) {
    throw configError(`Config okunamadı (${userPath}): ${userRead.error}`);
  }
  if (!userRead.exists) {
    const config = mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir });
    const paths = configPaths({ homeDir, hubRoot: config.hub.root, userConfigPath: userPath });
    return { config, paths, legacy: true, warnings: [] };
  }
  return resolveConfigFromUser({ homeDir, userConfig: userRead.value, userConfigPath: userPath });
}

// Dosya okumaz; doğrudan legacy modu döndürür.
function legacyResolved(homeDir = os.homedir()) {
  const hubRoot = path.join(homeDir, '.agents');
  const config = mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir });
  const paths = configPaths({ homeDir, hubRoot });
  return { config, paths, legacy: true, warnings: [] };
}

function isLegacyHubRoot(hubRoot, homeDir = os.homedir()) {
  const a = path.resolve(hubRoot);
  const b = path.resolve(path.join(homeDir, '.agents'));
  if (process.platform === 'win32') return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function legacyPaths(homeDir = os.homedir()) {
  const hubRoot = path.join(homeDir, '.agents');
  return {
    home: homeDir,
    hubRoot,
    skillsDir: path.join(hubRoot, 'skills'),
    lockFile: path.join(hubRoot, '.skill-lock.json'),
  };
}

module.exports = {
  LEGACY_PROTECTED,
  LEGACY_UPDATES,
  expandHome,
  loadJsonFile,
  configPaths,
  detectLocaleLang,
  normalizeSkillSets,
  mergeConfig,
  resolveConfig,
  resolveConfigFromUser,
  legacyResolved,
  isLegacyHubRoot,
  legacyPaths,
};
