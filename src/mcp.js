'use strict';
// wise-skill-hub — MCP primitifleri: tanım sadeleştirme, ${VAR} genişletme, config merge, okuma.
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
  for (const field of ['env', 'headers']) {
    if (server[field] !== undefined && !isPlainObject(server[field])) {
      throw invalidError(`MCP "${field}" alanı JSON nesnesi olmalı`);
    }
  }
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
  if (JSON.stringify(node[serverName]) === JSON.stringify(server)) {
    return { status: 'identical', config };
  }
  assignKey(node, serverName, deepClone(server));
  return { status: 'changed', config };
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
  stripMcpDef,
  expandMcpEnv,
  mergeMcpServer,
  readMcpConfig,
};
