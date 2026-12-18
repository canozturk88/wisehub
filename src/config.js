'use strict';
// wise-skill-hub — config çekirdeği: katmanlı config (user + hub.json), legacy mod, türetilmiş yollar.
// Sıfır bağımlılık, Node >= 18. Sadece okur; hiçbir dosyayı yazmaz.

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
 * @property {string} hubConfigFile
 * @property {string} userConfigPath
 * @property {string} backupDir
 * @property {string} sourcesDir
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

const LEGACY_UPDATES = {
  bmad: {
    kind: 'npm',
    pkg: 'bmad-method',
    versionFile: '~/.agents/skills/bmod-core-tools/bmod.toml',
    manifestFile: '~/_bmad/_config/manifest.yaml',
    cmd: 'npx bmad-method@latest install',
  },
};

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
    setupsDir: path.join(hubRoot, 'setups'),
    hubConfigFile: path.join(hubRoot, 'hub.json'),
    userConfigPath: userConfigPath || path.join(home, '.wise-skill-hub', 'config.json'),
    backupDir: path.join(home, `wise-skill-hub-backup-${day}`),
    sourcesDir: path.join(home, '.wise-skill-hub', 'sources'),
    legacyRoot: path.join(home, '.agents'),
  };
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
  for (const src of [...(hubSources || []), ...(userSources || [])]) {
    if (!src || typeof src !== 'object') continue;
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
    };
  }
  const user = userConfig || {};
  const hub = hubConfig || null;
  const lang = user.lang ?? hub?.lang ?? 'en';
  if (lang !== 'tr' && lang !== 'en') {
    throw configError(`Geçersiz config alanı "lang": ${JSON.stringify(lang)} (yalnız "tr" veya "en" olabilir)`);
  }
  const hubRoot = expandHome((user.hub && user.hub.root) || '~/.agents', homeDir);
  return {
    version: 1,
    hub: {
      root: hubRoot,
      remote: (user.hub && user.hub.remote) || null,
      branch: (user.hub && user.hub.branch) || null,
    },
    harnesses: user.harnesses && typeof user.harnesses === 'object' ? user.harnesses : {},
    protected: uniqueStrings([...(hub?.protected || []), ...(user.protected || [])]),
    updates: { ...(hub?.updates || {}), ...(user.updates || {}) },
    setupSources: mergeSetupSources(hub?.setupSources, user.setupSources),
    defaultSetups: hub?.defaultSetups ? [...hub.defaultSetups] : [],
    lang,
  };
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
  const userConfig = userRead.value;
  if (!userConfig || typeof userConfig !== 'object' || Array.isArray(userConfig)) {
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
    if (!hubConfig || typeof hubConfig !== 'object' || Array.isArray(hubConfig)) {
      throw configError(`Geçersiz hub config (JSON nesnesi bekleniyor): ${hubConfigFile}`);
    }
  }
  const config = mergeConfig({ legacy: false, hubConfig, userConfig, homeDir });
  const paths = configPaths({ homeDir, hubRoot, userConfigPath: userPath });
  return { config, paths, legacy: false, warnings: [] };
}

// Dosya okumaz; doğrudan legacy modu döndürür.
function legacyResolved(homeDir = os.homedir()) {
  const hubRoot = path.join(homeDir, '.agents');
  const config = mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir });
  const paths = configPaths({ homeDir, hubRoot });
  return { config, paths, legacy: true, warnings: [] };
}

function isLegacyHubRoot(hubRoot, homeDir = os.homedir()) {
  return path.resolve(hubRoot) === path.resolve(path.join(homeDir, '.agents'));
}

function legacyPaths(homeDir = os.homedir()) {
  const hubRoot = path.join(homeDir, '.agents');
  return {
    home: homeDir,
    hubRoot,
    skillsDir: path.join(hubRoot, 'skills'),
    lockFile: path.join(hubRoot, '.skill-lock.json'),
    bmadManifest: path.join(homeDir, '_bmad', '_config', 'manifest.yaml'),
    bmadV7Marker: path.join(hubRoot, 'skills', 'bmod-core-tools', 'bmod.toml'),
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
  legacyResolved,
  isLegacyHubRoot,
  legacyPaths,
};
