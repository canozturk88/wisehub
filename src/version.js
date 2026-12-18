'use strict';
// wise-skill-hub — CLI sürümü + hub.json minCliVersion uyumluluk kontrolü.
// Sıfır bağımlılık, Node >= 22. Yalnız okur; hiçbir dosyayı yazmaz.
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { t } = require('./messages.js');

function parseSemver(v) {
  if (typeof v !== 'string') return null;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function readPackageInfo() {
  const fallback = { name: 'wise-skill-hub', version: '0.0.0' };
  const pkgFile = path.join(__dirname, '..', 'package.json');
  const read = loadJsonFile(pkgFile);
  if (!read.exists || read.error || !read.value || typeof read.value !== 'object' || Array.isArray(read.value)) {
    return fallback;
  }
  return {
    name: typeof read.value.name === 'string' ? read.value.name : fallback.name,
    version: typeof read.value.version === 'string' ? read.value.version : fallback.version,
  };
}

function getVersionInfo({ resolved = resolveConfig() } = {}) {
  const pkg = readPackageInfo();
  const version = pkg.version;
  const hubRead = loadJsonFile(resolved.paths.hubConfigFile);
  const hubValue = hubRead.exists && !hubRead.error
    && hubRead.value && typeof hubRead.value === 'object' && !Array.isArray(hubRead.value)
    ? hubRead.value
    : null;
  const raw = hubValue && Object.prototype.hasOwnProperty.call(hubValue, 'minCliVersion')
    ? hubValue.minCliVersion
    : undefined;

  let minCliVersion = null;
  let compatible = true;
  if (raw !== undefined && raw !== null) {
    minCliVersion = typeof raw === 'string' ? raw : JSON.stringify(raw);
    compatible = typeof raw === 'string'
      && Boolean(parseSemver(raw))
      && Boolean(parseSemver(version))
      && compareSemver(version, raw) >= 0;
  }

  return {
    name: pkg.name,
    version,
    node: process.version,
    hub: { minCliVersion, compatible },
  };
}

function cmdVersion({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const info = getVersionInfo({ resolved });
  if (json) {
    log(JSON.stringify(info, null, 2));
    return info.hub.compatible ? 0 : 1;
  }
  log(t(lang, 'version.line', { version: info.version, node: info.node }));
  if (info.hub.minCliVersion !== null) {
    const min = info.hub.minCliVersion;
    if (info.hub.compatible) {
      log(t(lang, 'version.hubCompatible', { min }));
    } else if (parseSemver(min)) {
      log(t(lang, 'version.hubIncompatible', { min, version: info.version }));
    } else {
      log(t(lang, 'version.hubInvalidRequirement', { value: min }));
    }
  }
  return info.hub.compatible ? 0 : 1;
}

module.exports = {
  parseSemver,
  compareSemver,
  getVersionInfo,
  cmdVersion,
};
