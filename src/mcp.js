'use strict';
// wisehub — MCP primitifleri: tanım sadeleştirme, ${VAR} genişletme, config merge, okuma.
// Sıfır bağımlılık, Node >= 22. Dosya yazmaz (yalnız readMcpConfig okur).

const { loadJsonFile } = require('./config.js');

const SERVER_FIELDS = ['command', 'args', 'env', 'url', 'type', 'headers'];

function invalidError(message) {
  const err = new Error(message);
  err.code = 'EINVALID';
  return err;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function assignKey(obj, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    obj[key] = value;
  }
}

function deepClone(value) {
  if (Array.isArray(value)) return value.map(deepClone);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) assignKey(out, key, deepClone(value[key]));
    return out;
  }
  return value;
}

// Anahtar sırasına duyarsız derin eşitlik (JSON.stringify karşılaştırması sahte "changed" üretiyordu).
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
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
      if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

// env / headers birer string haritası olmalı: Claude Code/Codex sayı veya boolean değerleri yükleyemez.
function assertStringMap(field, value) {
  if (value === undefined) return;
  if (!isPlainObject(value)) throw invalidError(`MCP "${field}" alanı JSON nesnesi olmalı`);
  for (const key of Object.keys(value)) {
    if (typeof value[key] !== 'string') {
      throw invalidError(`MCP "${field}" değerleri metin (string) olmalı: "${key}"`);
    }
  }
}

// Setup/agent MCP tanımından yalnız server alanlarını kopyala; metadata atılır.
function stripMcpDef(def) {
  if (!isPlainObject(def)) throw invalidError('MCP tanımı JSON nesnesi olmalı');
  const server = {};
  for (const field of SERVER_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(def, field) && def[field] !== undefined) {
      assignKey(server, field, deepClone(def[field]));
    }
  }
  for (const field of ['command', 'url']) {
    if (server[field] !== undefined) {
      if (typeof server[field] !== 'string' || server[field].trim() === '') {
        throw invalidError(`MCP "${field}" alanı boş olmayan metin olmalı`);
      }
    }
  }
  if (server.command === undefined && server.url === undefined) {
    throw invalidError('MCP tanımı "command" ya da "url" alanı içermeli');
  }
  if (server.args !== undefined) {
    if (!Array.isArray(server.args) || server.args.some((a) => typeof a !== 'string')) {
      throw invalidError('MCP "args" alanı string dizisi olmalı');
    }
  }
  assertStringMap('env', server.env);
  assertStringMap('headers', server.headers);
  return { server };
}

// ${VAR} kalıplarını env'den genişlet; tanımsızlar placeholder olarak kalır ve missing'e eklenir.
function expandMcpEnv(server, env = process.env) {
  if (!isPlainObject(server)) throw invalidError('MCP server tanımı JSON nesnesi olmalı');
  const envObj = env && typeof env === 'object' ? env : {};
  const missing = [];
  const seen = new Set();
  const expandString = (str) => str.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => {
    const value = Object.prototype.hasOwnProperty.call(envObj, name) ? envObj[name] : undefined;
    if (value === undefined) {
      if (!seen.has(name)) {
        seen.add(name);
        missing.push(name);
      }
      return match;
    }
    return String(value);
  });

  const out = deepClone(server);
  if (typeof out.command === 'string') out.command = expandString(out.command);
  if (Array.isArray(out.args)) {
    out.args = out.args.map((a) => (typeof a === 'string' ? expandString(a) : a));
  }
  if (isPlainObject(out.env)) {
    for (const key of Object.keys(out.env)) {
      if (typeof out.env[key] === 'string') out.env[key] = expandString(out.env[key]);
    }
  }
  if (typeof out.url === 'string') out.url = expandString(out.url);
  if (isPlainObject(out.headers)) {
    for (const key of Object.keys(out.headers)) {
      if (typeof out.headers[key] === 'string') out.headers[key] = expandString(out.headers[key]);
    }
  }
  return { server: out, missing };
}

// MCP server'ı config kopyasına keyPath boyunca ekle/karşılaştır.
function mergeMcpServer(existingConfig, keyPath, serverName, server) {
  const base = existingConfig === null || existingConfig === undefined ? {} : existingConfig;
  if (!isPlainObject(base)) throw invalidError('MCP config JSON nesnesi olmalı');
  if (!Array.isArray(keyPath) || keyPath.length === 0
    || keyPath.some((k) => typeof k !== 'string' || k === '')) {
    throw invalidError('MCP keyPath boş olmayan string dizisi olmalı');
  }
  if (typeof serverName !== 'string' || serverName === '') {
    throw invalidError('MCP sunucu adı boş olamaz');
  }
  if (!isPlainObject(server)) throw invalidError('MCP server tanımı JSON nesnesi olmalı');

  const config = deepClone(base);
  let node = config;
  for (const key of keyPath) {
    const has = Object.prototype.hasOwnProperty.call(node, key);
    if (!has || node[key] === undefined) {
      assignKey(node, key, {});
    } else if (!isPlainObject(node[key])) {
      throw invalidError(`MCP config yolu çakışıyor: "${key}" bir nesne değil`);
    }
    node = node[key];
  }

  const existed = Object.prototype.hasOwnProperty.call(node, serverName);
  if (!existed) {
    assignKey(node, serverName, deepClone(server));
    return { status: 'added', config };
  }
  // Anahtar sırasına duyarsız karşılaştırma: farklı sırada aynı tanım "changed" + yedek üretmemeli.
  if (deepEqual(node[serverName], server)) {
    return { status: 'identical', config };
  }
  assignKey(node, serverName, deepClone(server));
  return { status: 'changed', config };
}

function validateServerName(serverName) {
  if (typeof serverName !== 'string' || serverName === '') {
    throw invalidError('MCP sunucu adı boş olamaz');
  }
}

// keyPath boyunca incele; yol eksikse/nesne değilse { node: null }.
function findContainer(config, keyPath) {
  let node = config;
  for (const key of keyPath) {
    if (!isPlainObject(node) || !Object.prototype.hasOwnProperty.call(node, key)
      || node[key] === null || node[key] === undefined) {
      return { node: null, conflict: false };
    }
    node = node[key];
  }
  if (!isPlainObject(node)) return { node: null, conflict: true };
  return { node, conflict: false };
}

/**
 * JSON harness config'den (ör. ~/.claude.json mcpServers.<name>) bir MCP girdisini kaldırır.
 * Girdi yoksa hiçbir şey değişmez. Sonuç: { status: 'removed'|'absent', config }.
 */
function removeMcpServer(existingConfig, keyPath, serverName) {
  const base = existingConfig === null || existingConfig === undefined ? {} : existingConfig;
  if (!isPlainObject(base)) throw invalidError('MCP config JSON nesnesi olmalı');
  if (!Array.isArray(keyPath) || keyPath.length === 0
    || keyPath.some((k) => typeof k !== 'string' || k === '')) {
    throw invalidError('MCP keyPath boş olmayan string dizisi olmalı');
  }
  validateServerName(serverName);
  const config = deepClone(base);
  const found = findContainer(config, keyPath);
  if (found.conflict) throw invalidError(`MCP config yolu çakışıyor: "${keyPath.join('.')}" bir nesne değil`);
  if (!found.node || !Object.prototype.hasOwnProperty.call(found.node, serverName)) {
    return { status: 'absent', config };
  }
  delete found.node[serverName];
  return { status: 'removed', config };
}

// MCP config dosyasını oku: yok → ok; bozuk/nesne değil → ok:false + error.
function readMcpConfig(file) {
  const read = loadJsonFile(file);
  if (!read.exists) return { ok: true, exists: false, value: null, error: null };
  if (read.error) return { ok: false, exists: true, value: null, error: read.error };
  if (!isPlainObject(read.value)) {
    return { ok: false, exists: true, value: null, error: 'MCP config bir JSON nesnesi olmalı' };
  }
  return { ok: true, exists: true, value: read.value, error: null };
}

module.exports = {
  SERVER_FIELDS,
  deepEqual,
  stripMcpDef,
  expandMcpEnv,
  mergeMcpServer,
  removeMcpServer,
  readMcpConfig,
};
