'use strict';
// wise-skill-hub — config çekirdeği: katmanlı config (user + hub.json), legacy mod, türetilmiş yollar.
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

function mergeConfig({ legacy, hubConfig, userConfig, homeDir = os.homedir() }) {
  if (legacy === true) {
    return {
      version: 1,
      hub: { root: path.join(homeDir, '.agents'), remote: null, branch: null },
      harnesses: {},
      protected: [...LEGACY_PROTECTED],
      updates: cloneLegacyUpdates(),
      setupSources: [],
      defaultSetups: [],
      lang: 'tr',
      stats: false,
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
  mergeConfig,
  resolveConfig,
  resolveConfigFromUser,
  legacyResolved,
  isLegacyHubRoot,
  legacyPaths,
};
