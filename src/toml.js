'use strict';
// wisehub — Codex MCP TOML config desteği: [mcp_servers.<name>] tabloları.
// Sıfır bağımlılık, Node >= 22. Diğer TOML bölümlerini/yorumları korur; yalnız hedef sunucu tablosunu değiştirir.
const fs = require('fs');

function invalidError(message) {
  const err = new Error(message);
  err.code = 'EINVALID';
  return err;
}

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

function lineAndColumn(text, index) {
  const before = text.slice(0, Math.max(0, Math.min(index, text.length)));
  const lines = before.split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

function syntaxError(text, index, message) {
  const { line, column } = lineAndColumn(text, index);
  const err = new Error(`Invalid TOML at line ${line}, column ${column}: ${message}`);
  err.code = 'EINVALID';
  return err;
}

// --- yazma (serialize) ---

function formatTomlString(str) {
  if (typeof str !== 'string') throw invalidError('TOML string değeri metin olmalı');
  let out = '"';
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (cp < 0x20 || cp === 0x7f) out += `\\u${cp.toString(16).padStart(4, '0').toUpperCase()}`;
    else out += ch;
  }
  return out + '"';
}

function formatTomlKey(key) {
  if (typeof key !== 'string' || key === '') throw invalidError('TOML key boş olamaz');
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : formatTomlString(key);
}

function formatTomlTablePath(path) {
  if (!Array.isArray(path) || path.length === 0) throw invalidError('TOML tablo yolu boş olamaz');
  return path.map(formatTomlKey).join('.');
}

function serializeTomlValue(value) {
  if (typeof value === 'string') return formatTomlString(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalidError('TOML sayı değeri sonlu olmalı');
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(serializeTomlValue).join(', ')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    const parts = keys.map((key) => `${formatTomlKey(key)} = ${serializeTomlValue(value[key])}`);
    return `{ ${parts.join(', ')} }`;
  }
  throw invalidError('TOML değeri string, sayı, boolean, dizi veya nesne olmalı');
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

// env / headers birer string haritası olmalı: Codex (ve Claude Code) sayı/boolean değerleri yükleyemez.
function assertStringMap(field, value) {
  if (value === undefined) return;
  if (!isPlainObject(value)) throw invalidError(`MCP "${field}" alanı JSON nesnesi olmalı`);
  for (const key of Object.keys(value)) {
    if (typeof value[key] !== 'string') {
      throw invalidError(`MCP "${field}" değerleri metin (string) olmalı: "${key}"`);
    }
  }
}

// Hub MCP server tanımını Codex config.toml alanlarına çevirir:
// stdio -> command/args/env; HTTP -> url/http_headers.
function toTomlMcpServer(server) {
  if (!isPlainObject(server)) throw invalidError('MCP server tanımı JSON nesnesi olmalı');
  const hasCommand = typeof server.command === 'string' && server.command.trim() !== '';
  const hasUrl = typeof server.url === 'string' && server.url.trim() !== '';
  if (!hasCommand && !hasUrl) throw invalidError('MCP tanımı "command" ya da "url" alanı içermeli');
  if (hasCommand && hasUrl) throw invalidError('Codex TOML MCP tanımı hem "command" hem "url" içeremez');
  if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((a) => typeof a !== 'string'))) {
    throw invalidError('MCP "args" alanı string dizisi olmalı');
  }
  assertStringMap('env', server.env);
  assertStringMap('headers', server.headers);

  if (hasCommand) {
    const nonEmptyEnv = isPlainObject(server.env) && Object.keys(server.env).length > 0;
    const nonEmptyHeaders = isPlainObject(server.headers) && Object.keys(server.headers).length > 0;
    if (nonEmptyHeaders) throw invalidError('Codex TOML stdio MCP sunucusu "headers" desteklemez');
    const out = { command: server.command };
    if (Array.isArray(server.args) && server.args.length > 0) out.args = [...server.args];
    if (nonEmptyEnv) out.env = deepClone(server.env);
    return out;
  }

  const nonEmptyEnv = isPlainObject(server.env) && Object.keys(server.env).length > 0;
  if (nonEmptyEnv) throw invalidError('Codex TOML HTTP MCP sunucusu "env" desteklemez');
  const out = { url: server.url };
  if (isPlainObject(server.headers) && Object.keys(server.headers).length > 0) {
    out.http_headers = deepClone(server.headers);
  }
  return out;
}

function formatTomlTableBlock(path, fields, newline = '\n') {
  const lines = [`[${formatTomlTablePath(path)}]`];
  for (const key of Object.keys(fields)) {
    lines.push(`${formatTomlKey(key)} = ${serializeTomlValue(fields[key])}`);
  }
  return lines.join(newline) + newline;
}

// --- ayrıştırma (parse) ---

function isBareKeyChar(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 48 && c <= 57) // 0-9
    || (c >= 65 && c <= 90) // A-Z
    || (c >= 97 && c <= 122) // a-z
    || c === 45 || c === 95; // - _
}

function skipInlineWs(text, i, end) {
  while (i < end && (text[i] === ' ' || text[i] === '\t')) i++;
  return i;
}

function skipValueWs(text, i, end) {
  while (i < end) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < end && text[i] !== '\n') i++;
      continue;
    }
    break;
  }
  return i;
}

function parseEscapeAt(text, i, end) {
  if (i + 1 >= end) throw syntaxError(text, i, 'unterminated escape');
  const c = text[i + 1];
  const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  if (hasOwn(simple, c)) return { value: simple[c], end: i + 2 };
  if (c === 'u' || c === 'U') {
    const digits = c === 'u' ? 4 : 8;
    const hex = text.slice(i + 2, i + 2 + digits);
    if (hex.length !== digits || !/^[0-9A-Fa-f]+$/.test(hex)) {
      throw syntaxError(text, i, `invalid \\${c} escape`);
    }
    const cp = parseInt(hex, 16);
    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      throw syntaxError(text, i, 'invalid Unicode scalar in escape');
    }
    return { value: String.fromCodePoint(cp), end: i + 2 + digits };
  }
  throw syntaxError(text, i, `invalid escape \\${c}`);
}

function parseBasicStringAt(text, i, end) {
  if (text[i] !== '"' || text.startsWith('"""', i)) throw syntaxError(text, i, 'expected basic string');
  let j = i + 1;
  let value = '';
  while (j < end) {
    const ch = text[j];
    if (ch === '"') return { value, end: j + 1 };
    if (ch === '\n' || ch === '\r') break;
    if (ch === '\\') {
      const esc = parseEscapeAt(text, j, end);
      value += esc.value;
      j = esc.end;
      continue;
    }
    value += ch;
    j++;
  }
  throw syntaxError(text, i, 'unterminated basic string');
}

function parseLiteralStringAt(text, i, end) {
  if (text[i] !== "'" || text.startsWith("'''", i)) throw syntaxError(text, i, 'expected literal string');
  let j = i + 1;
  let value = '';
  while (j < end) {
    const ch = text[j];
    if (ch === "'") return { value, end: j + 1 };
    if (ch === '\n' || ch === '\r') break;
    value += ch;
    j++;
  }
  throw syntaxError(text, i, 'unterminated literal string');
}

function parseMultilineBasicStringAt(text, i, end) {
  let j = i + 3;
  if (text[j] === '\r' && text[j + 1] === '\n') j += 2;
  else if (text[j] === '\n') j += 1;
  let value = '';
  while (j < end) {
    if (text[j] === '"') {
      let run = 0;
      while (j + run < end && text[j + run] === '"') run++;
      if (run >= 3) {
        if (run > 5) throw syntaxError(text, j, 'too many consecutive quotes in multiline string');
        value += '"'.repeat(run - 3);
        return { value, end: j + run };
      }
      value += '"'.repeat(run);
      j += run;
      continue;
    }
    const ch = text[j];
    if (ch === '\\') {
      let k = j + 1;
      if (text[k] === '\r' && text[k + 1] === '\n') k += 2;
      else if (text[k] === '\n') k += 1;
      else {
        const esc = parseEscapeAt(text, j, end);
        value += esc.value;
        j = esc.end;
        continue;
      }
      // Satır sonu backslash'i: newline + izleyen boşlukları yok say.
      while (k < end && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r' || text[k] === '\n')) k++;
      j = k;
      continue;
    }
    value += ch;
    j++;
  }
  throw syntaxError(text, i, 'unterminated multiline basic string');
}

function parseMultilineLiteralStringAt(text, i, end) {
  let j = i + 3;
  if (text[j] === '\r' && text[j + 1] === '\n') j += 2;
  else if (text[j] === '\n') j += 1;
  let value = '';
  while (j < end) {
    if (text[j] === "'") {
      let run = 0;
      while (j + run < end && text[j + run] === "'") run++;
      if (run >= 3) {
        if (run > 5) throw syntaxError(text, j, 'too many consecutive quotes in multiline string');
        value += "'".repeat(run - 3);
        return { value, end: j + run };
      }
      value += "'".repeat(run);
      j += run;
      continue;
    }
    value += text[j];
    j++;
  }
  throw syntaxError(text, i, 'unterminated multiline literal string');
}

function parseKeySegmentAt(text, i, end) {
  i = skipInlineWs(text, i, end);
  if (i >= end) throw syntaxError(text, i, 'expected key');
  const ch = text[i];
  if (ch === '"') {
    if (text.startsWith('"""', i)) throw syntaxError(text, i, 'multiline string cannot be a key');
    const s = parseBasicStringAt(text, i, end);
    if (s.value === '') throw syntaxError(text, i, 'empty key');
    return { key: s.value, end: s.end };
  }
  if (ch === "'") {
    if (text.startsWith("'''", i)) throw syntaxError(text, i, 'multiline string cannot be a key');
    const s = parseLiteralStringAt(text, i, end);
    if (s.value === '') throw syntaxError(text, i, 'empty key');
    return { key: s.value, end: s.end };
  }
  let j = i;
  while (j < end && isBareKeyChar(text[j])) j++;
  if (j === i) throw syntaxError(text, i, 'expected key');
  return { key: text.slice(i, j), end: j };
}

function parseKeyPathAt(text, i, end) {
  let j = skipInlineWs(text, i, end);
  const keys = [];
  while (true) {
    const seg = parseKeySegmentAt(text, j, end);
    keys.push(seg.key);
    j = skipInlineWs(text, seg.end, end);
    if (j < end && text[j] === '.') {
      j = skipInlineWs(text, j + 1, end);
      continue;
    }
    break;
  }
  return { keys, end: j };
}

function assignPathChecked(obj, path, value, text, index) {
  let node = obj;
  for (let k = 0; k < path.length - 1; k++) {
    const key = path[k];
    if (!hasOwn(node, key)) {
      assignKey(node, key, {});
    } else if (!isPlainObject(node[key])) {
      throw syntaxError(text, index, `key conflict at "${path.slice(0, k + 1).join('.')}"`);
    }
    node = node[key];
  }
  const last = path[path.length - 1];
  if (hasOwn(node, last)) throw syntaxError(text, index, `duplicate key "${path.join('.')}"`);
  assignKey(node, last, value);
}

// TOML tarih/saat: `1979-05-27T07:32:00Z`, `1979-05-27 07:32:00Z` (boşluklu), `07:32:00.999999`.
const TOML_DATETIME_RE = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?$/;
const TOML_TIME_RE = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
// Sayısal alt çizgi yalnız rakamlar arasında olabilir: `1_000`, `0xdead_beef`; `1__0`, `_1`, `1_` geçersiz.
function validUnderscores(raw) {
  const body = raw.replace(/^[+-]/, '').replace(/^0[xob]/i, '');
  return !body.startsWith('_') && !body.endsWith('_') && !body.includes('__');
}

// Boşlukla ayrılmış tarih-saat (`1979-05-27 07:32:00Z`) için saat kısmını da tüketip opak metin döndürür.
function tryParseSpacedDatetime(text, i, j, end, raw) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  if (j >= end || (text[j] !== ' ' && text[j] !== '\t')) return null;
  if (!/^\d{2}:\d{2}/.test(text.slice(j + 1, j + 7))) return null;
  let k = j + 1;
  while (k < end && /[\d:.Zz+-]/.test(text[k])) k++;
  const whole = text.slice(i, k);
  return TOML_DATETIME_RE.test(whole) ? { value: whole, end: k } : null;
}

function parseBareValueAt(text, i, end) {
  let j = i;
  while (j < end) {
    const ch = text[j];
    if (ch === ',' || ch === ']' || ch === '}' || ch === '#' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') break;
    j++;
  }
  let raw = text.slice(i, j);
  if (raw === '') throw syntaxError(text, i, 'expected value');
  if (raw === 'true') return { value: true, end: j };
  if (raw === 'false') return { value: false, end: j };
  const spaced = tryParseSpacedDatetime(text, i, j, end, raw);
  if (spaced) {
    raw = spaced.value;
    j = spaced.end;
  }
  const cleaned = raw.replace(/_/g, '');
  if (/_/.test(raw) && !validUnderscores(raw)) throw syntaxError(text, i, `invalid value ${JSON.stringify(raw)}`);
  if (/^[+-]?(?:0|[1-9]\d*)$/.test(cleaned)) return { value: Number(cleaned), end: j };
  if (/^0x[0-9A-Fa-f]+$/.test(cleaned)) return { value: parseInt(cleaned.slice(2), 16), end: j };
  if (/^0o[0-7]+$/.test(cleaned)) return { value: parseInt(cleaned.slice(2), 8), end: j };
  if (/^0b[01]+$/.test(cleaned)) return { value: parseInt(cleaned.slice(2), 2), end: j };
  if (/^[+-]?(?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned)
    || /^[+-]?\d+[eE][+-]?\d+$/.test(cleaned)) {
    return { value: Number(cleaned), end: j };
  }
  if (raw === 'inf' || raw === '+inf') return { value: Infinity, end: j };
  if (raw === '-inf') return { value: -Infinity, end: j };
  if (raw === 'nan' || raw === '+nan' || raw === '-nan') return { value: NaN, end: j };
  // Tarih/saat benzeri TOML skalerlerini opak metin olarak koru (MCP alanlarında kullanılmaz).
  if (TOML_DATETIME_RE.test(raw) || TOML_TIME_RE.test(raw)) return { value: raw, end: j };
  throw syntaxError(text, i, `invalid value ${JSON.stringify(raw)}`);
}

function parseTomlValueAt(text, i, end) {
  i = skipInlineWs(text, i, end);
  if (i >= end) throw syntaxError(text, i, 'expected value');
  const ch = text[i];
  if (ch === '"') {
    return text.startsWith('"""', i)
      ? parseMultilineBasicStringAt(text, i, end)
      : parseBasicStringAt(text, i, end);
  }
  if (ch === "'") {
    return text.startsWith("'''", i)
      ? parseMultilineLiteralStringAt(text, i, end)
      : parseLiteralStringAt(text, i, end);
  }
  if (ch === '[') {
    const arr = [];
    let j = skipValueWs(text, i + 1, end);
    while (true) {
      if (j >= end) throw syntaxError(text, i, 'unterminated array');
      if (text[j] === ']') return { value: arr, end: j + 1 };
      const item = parseTomlValueAt(text, j, end);
      arr.push(item.value);
      j = skipValueWs(text, item.end, end);
      if (j < end && text[j] === ',') {
        j = skipValueWs(text, j + 1, end);
        continue;
      }
      if (j < end && text[j] === ']') return { value: arr, end: j + 1 };
      throw syntaxError(text, j, "expected ',' or ']' in array");
    }
  }
  if (ch === '{') {
    const obj = {};
    let j = skipValueWs(text, i + 1, end);
    while (true) {
      if (j >= end) throw syntaxError(text, i, 'unterminated inline table');
      if (text[j] === '}') return { value: obj, end: j + 1 };
      const kp = parseKeyPathAt(text, j, end);
      j = skipValueWs(text, kp.end, end);
      if (j >= end || text[j] !== '=') throw syntaxError(text, j, 'expected "=" in inline table');
      j++;
      const val = parseTomlValueAt(text, j, end);
      assignPathChecked(obj, kp.keys, val.value, text, j);
      j = skipValueWs(text, val.end, end);
      if (j < end && text[j] === ',') {
        j = skipValueWs(text, j + 1, end);
        continue;
      }
      if (j < end && text[j] === '}') return { value: obj, end: j + 1 };
      throw syntaxError(text, j, "expected ',' or '}' in inline table");
    }
  }
  return parseBareValueAt(text, i, end);
}

function parseTomlAssignments(text, start, end) {
  const out = [];
  let i = start;
  while (true) {
    i = skipValueWs(text, i, end);
    if (i >= end) break;
    const kp = parseKeyPathAt(text, i, end);
    i = skipInlineWs(text, kp.end, end);
    if (i >= end || text[i] !== '=') throw syntaxError(text, i, 'expected "=" after key');
    i++;
    const val = parseTomlValueAt(text, i, end);
    out.push({ keyPath: kp.keys, value: val.value });
    i = skipInlineWs(text, val.end, end);
    if (i < end && text[i] === '#') {
      while (i < end && text[i] !== '\n') i++;
    }
    if (i < end && text[i] !== '\n' && text[i] !== '\r') {
      throw syntaxError(text, i, 'unexpected text after value');
    }
  }
  return out;
}

function parseTableHeaderAt(text, lineStart, lineEnd) {
  let i = skipInlineWs(text, lineStart, lineEnd);
  if (text[i] !== '[') return null;
  const array = text[i + 1] === '[';
  i += array ? 2 : 1;
  const kp = parseKeyPathAt(text, i, lineEnd);
  i = skipInlineWs(text, kp.end, lineEnd);
  if (array) {
    if (text[i] !== ']' || text[i + 1] !== ']') throw syntaxError(text, i, 'expected "]]" after array table header');
    i += 2;
  } else {
    if (text[i] !== ']') throw syntaxError(text, i, 'expected "]" after table header');
    i++;
  }
  i = skipInlineWs(text, i, lineEnd);
  if (i < lineEnd && text[i] !== '#') throw syntaxError(text, i, 'unexpected text after table header');
  return { path: kp.keys, array };
}

function scanToml(text) {
  const len = text.length;
  const tables = [];
  let current = null;
  let rootEnd = len;
  let lineStart = 0;
  let depth = 0;
  let ml = null;

  while (lineStart <= len) {
    if (lineStart === len) break;
    let lineEnd = text.indexOf('\n', lineStart);
    const nextStart = lineEnd === -1 ? len : lineEnd + 1;
    if (lineEnd === -1) lineEnd = len;
    let contentEnd = lineEnd;
    if (contentEnd > lineStart && text[contentEnd - 1] === '\r') contentEnd--;

    if (depth === 0 && ml === null) {
      const j = skipInlineWs(text, lineStart, contentEnd);
      if (j < contentEnd && text[j] === '[') {
        const header = parseTableHeaderAt(text, lineStart, contentEnd);
        if (header) {
          if (current) current.end = lineStart;
          else rootEnd = lineStart;
          current = {
            path: header.path,
            array: header.array,
            headerStart: lineStart,
            contentStart: nextStart,
            end: len,
          };
          tables.push(current);
          if (lineEnd === len && nextStart === len) break;
          lineStart = nextStart;
          continue;
        }
      }
    }

    let i = lineStart;
    while (i < contentEnd) {
      if (ml === '"""') {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text.startsWith('"""', i)) {
          // Kapanış tırnak koşusu: `"""a""""` = `a"` (kapanış + 1 tırnak), 3..5 geçerli; 6+ hata.
          let run = 0;
          while (text[i + run] === '"') run++;
          if (run > 5) throw syntaxError(text, i, 'too many consecutive quotes in multiline string');
          ml = null;
          i += run;
          continue;
        }
        i++;
        continue;
      }
      if (ml === "'''") {
        if (text.startsWith("'''", i)) {
          let run = 0;
          while (text[i + run] === "'") run++;
          if (run > 5) throw syntaxError(text, i, 'too many consecutive quotes in multiline string');
          ml = null;
          i += run;
          continue;
        }
        i++;
        continue;
      }
      const ch = text[i];
      if (ch === '#') break;
      if (ch === '"') {
        if (text.startsWith('"""', i)) {
          ml = '"""';
          i += 3;
          continue;
        }
        const s = parseBasicStringAt(text, i, contentEnd);
        i = s.end;
        continue;
      }
      if (ch === "'") {
        if (text.startsWith("'''", i)) {
          ml = "'''";
          i += 3;
          continue;
        }
        const s = parseLiteralStringAt(text, i, contentEnd);
        i = s.end;
        continue;
      }
      if (ch === '[' || ch === '{') {
        depth++;
        i++;
        continue;
      }
      if (ch === ']' || ch === '}') {
        if (depth === 0) throw syntaxError(text, i, 'unexpected closing bracket');
        depth--;
        i++;
        continue;
      }
      i++;
    }
    if (lineEnd === len) break;
    lineStart = nextStart;
  }

  if (ml !== null) throw syntaxError(text, len, 'unterminated multiline string');
  if (depth !== 0) throw syntaxError(text, len, 'unbalanced brackets or braces');
  if (current) current.end = len;
  else rootEnd = len;
  const root = {
    path: [],
    array: false,
    root: true,
    headerStart: 0,
    contentStart: 0,
    end: rootEnd,
  };
  return { root, tables };
}

function startsWithKeys(path, prefix) {
  if (!Array.isArray(path) || !Array.isArray(prefix) || path.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}

function validateKeyPathArg(keyPath) {
  if (!Array.isArray(keyPath) || keyPath.length === 0
    || keyPath.some((k) => typeof k !== 'string' || k === '')) {
    throw invalidError('TOML keyPath boş olmayan string dizisi olmalı');
  }
}

function assignServerEntry(servers, relPath, value, text, index) {
  if (!Array.isArray(relPath) || relPath.length === 0) {
    throw syntaxError(text, index, 'empty MCP server key');
  }
  let node = servers;
  for (let k = 0; k < relPath.length - 1; k++) {
    const key = relPath[k];
    if (!hasOwn(node, key)) {
      assignKey(node, key, {});
    } else if (!isPlainObject(node[key])) {
      throw syntaxError(text, index, `key conflict at "${relPath.slice(0, k + 1).join('.')}"`);
    }
    node = node[key];
  }
  const last = relPath[relPath.length - 1];
  if (hasOwn(node, last)) throw syntaxError(text, index, `duplicate key "${relPath.join('.')}"`);
  assignKey(node, last, value);
}

function ensureObjectPath(root, path, text, index) {
  let node = root;
  for (let k = 0; k < path.length; k++) {
    const key = path[k];
    if (!hasOwn(node, key)) {
      assignKey(node, key, {});
    } else if (!isPlainObject(node[key])) {
      throw syntaxError(text, index, `key conflict at "${path.slice(0, k + 1).join('.')}"`);
    }
    node = node[key];
  }
  return node;
}

// PowerShell 5.1 `Out-File` dosyanın başına BOM (U+FEFF) yazar; TOML ayrıştırıcı için soyulur, yazarken korunur.
function splitBom(text) {
  return text.charCodeAt(0) === 0xfeff ? { bom: '\uFEFF', body: text.slice(1) } : { bom: '', body: text };
}

function parseTomlMcpServers(text, keyPath) {
  try {
    if (typeof text !== 'string') throw invalidError('TOML içeriği metin olmalı');
    validateKeyPathArg(keyPath);
    text = splitBom(text).body;
    const scan = scanToml(text);
    const servers = {};
    const all = [scan.root, ...scan.tables];
    for (const section of all) {
      const secPath = section.path;
      const isAncestor = secPath.length <= keyPath.length && startsWithKeys(keyPath, secPath);
      const isInside = secPath.length > keyPath.length && startsWithKeys(secPath, keyPath);
      if (!isAncestor && !isInside) continue;
      if (section.array) {
        throw invalidError(`MCP table cannot be an array of tables: [${secPath.join('.')}]`);
      }
      const assignments = parseTomlAssignments(text, section.contentStart, section.end);
      if (isAncestor) {
        if (assignments.length === 0) continue;
        for (const a of assignments) {
          const full = [...secPath, ...a.keyPath];
          if (!startsWithKeys(full, keyPath)) continue;
          const rel = full.slice(keyPath.length);
          if (rel.length === 0) {
            if (!isPlainObject(a.value)) {
              throw invalidError(`[${keyPath.join('.')}] must be a table`);
            }
            for (const name of Object.keys(a.value)) {
              assignServerEntry(servers, [name], a.value[name], text, section.contentStart);
            }
          } else {
            assignServerEntry(servers, rel, a.value, text, section.contentStart);
          }
        }
      } else {
        const relBase = secPath.slice(keyPath.length);
        ensureObjectPath(servers, relBase, text, section.contentStart);
        for (const a of assignments) {
          assignServerEntry(servers, [...relBase, ...a.keyPath], a.value, text, section.contentStart);
        }
      }
    }
    return { ok: true, servers, error: null };
  } catch (e) {
    return { ok: false, servers: null, error: e && e.message ? e.message : String(e) };
  }
}

function deepEqualValues(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualValues(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const key of ka) {
      if (!hasOwn(b, key) || !deepEqualValues(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

// Section'ın sonundaki boş/comment satırlarını bir sonraki tabloya ait sayıp koru.
function trimTrailingTrivia(text, start, end) {
  let cut = end;
  while (cut > start) {
    const hasNL = text[cut - 1] === '\n';
    const lineEndNoNL = hasNL ? cut - 1 : cut;
    const searchFrom = Math.max(start - 1, lineEndNoNL - 1);
    let ls = text.lastIndexOf('\n', searchFrom);
    if (ls < start) ls = start - 1;
    const lineStart = Math.max(start, ls + 1);
    const lineText = text.slice(lineStart, lineEndNoNL).replace(/\r$/, '');
    if (/^[ \t]*(?:#.*)?$/.test(lineText)) {
      cut = lineStart;
    } else {
      break;
    }
  }
  return cut;
}

// Tablo kaldırılırken sonunu hesapla: sondaki trivia korunur, ama öncesinde zaten boş satır varsa (ya da tablo
// dosyanın başındaysa) izleyen tek boş satır da tüketilir — yoksa art arda ikiz boş satırlar kalır.
function cutEndForRemoval(text, start, end, nl) {
  const cut = trimTrailingTrivia(text, start, end);
  const before = text.slice(0, start);
  const after = text.slice(cut);
  if ((before.endsWith(nl + nl) || start === 0) && after.startsWith(nl)) return cut + nl.length;
  return cut;
}

// Codex'in stdio / streamable-HTTP taşıma biçimlerine özgü anahtarlar; hub taşıma biçimini değiştirdiyse
// diğer biçimin kalıntıları bırakılmaz (Codex tabloyu yanlış taşıma olarak okurdu).
const STDIO_TABLE_KEYS = ['command', 'args', 'env'];
const HTTP_TABLE_KEYS = ['url', 'http_headers', 'env_http_headers', 'bearer_token_env_var'];

// Anahtar koruyan birleşim: mevcut tablo + hub alanları (hub çakışan anahtarda kazanır; bilinmeyen kullanıcı
// anahtarları — enabled, startup_timeout_sec, cwd, enabled_tools, … — korunur).
function mergeTableFields(existing, serverFields) {
  const out = deepClone(isPlainObject(existing) ? existing : {});
  if (hasOwn(serverFields, 'command')) {
    for (const key of HTTP_TABLE_KEYS) delete out[key];
  }
  if (hasOwn(serverFields, 'url')) {
    for (const key of STDIO_TABLE_KEYS) delete out[key];
  }
  for (const key of Object.keys(serverFields)) assignKey(out, key, deepClone(serverFields[key]));
  return out;
}

// inf/nan gibi sonlu olmayan sayılar TOML'de geçerlidir; birleşimde olduğu gibi yazılır.
function formatTomlMergeValue(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    if (Number.isNaN(value)) return 'nan';
    return value > 0 ? 'inf' : '-inf';
  }
  return serializeTomlValue(value);
}

function formatTomlMergedTableBlock(path, fields, newline = '\n') {
  const lines = [`[${formatTomlTablePath(path)}]`];
  for (const key of Object.keys(fields)) {
    lines.push(`${formatTomlKey(key)} = ${formatTomlMergeValue(fields[key])}`);
  }
  return lines.join(newline) + newline;
}

/**
 * Anahtar koruyan, yerinde birleşim. Sonuç: { status: added|changed|identical, content, preserved, kept }.
 *   preserved: hub alanı olmayan, korunan kullanıcı anahtarları (sıralı)
 *   kept:      mevcut tablo yerinde korundu mu (added için false)
 */
function mergeTomlMcpServer(existingText, keyPath, serverName, serverFields) {
  const text = existingText === undefined || existingText === null ? '' : existingText;
  if (typeof text !== 'string') throw invalidError('TOML içeriği metin olmalı');
  validateKeyPathArg(keyPath);
  if (typeof serverName !== 'string' || serverName === '') throw invalidError('MCP sunucu adı boş olamaz');
  if (!isPlainObject(serverFields)) throw invalidError('MCP server alanları nesne olmalı');
  assertStringMap('env', serverFields.env);
  assertStringMap('http_headers', serverFields.http_headers);

  const { bom, body } = splitBom(text);
  const scan = scanToml(body);
  const basePath = [...keyPath];
  const serverPath = [...basePath, serverName];

  // TOML içinde aynı sunucu inline/dotted anahtarla tanımlıysa güvenli yeniden yazma yapma.
  const ancestors = [scan.root, ...scan.tables].filter((sec) => startsWithKeys(basePath, sec.path));
  for (const sec of ancestors) {
    if (sec.array) throw invalidError(`MCP table cannot be an array of tables: [${sec.path.join('.')}]`);
    const assignments = parseTomlAssignments(body, sec.contentStart, sec.end);
    for (const a of assignments) {
      const full = [...sec.path, ...a.keyPath];
      if (!startsWithKeys(full, basePath)) continue;
      const rel = full.slice(basePath.length);
      if (rel.length === 0) {
        throw invalidError(`"${basePath.join('.')}" is defined inline; cannot merge TOML safely`);
      }
      if (rel[0] === serverName) {
        throw invalidError(`MCP server "${serverName}" is defined outside a [${formatTomlTablePath(serverPath)}] table; cannot rewrite safely`);
      }
    }
  }

  const targetTables = scan.tables.filter((sec) => startsWithKeys(sec.path, serverPath));
  for (const sec of targetTables) {
    if (sec.array) throw invalidError(`MCP table cannot be an array of tables: [${sec.path.join('.')}]`);
  }

  const parsed = parseTomlMcpServers(body, keyPath);
  if (!parsed.ok) throw invalidError(parsed.error);
  const existing = hasOwn(parsed.servers, serverName) ? parsed.servers[serverName] : undefined;
  // Server yalnızca inline/dotted değilse yukarıdaki tarama zaten engeller.
  if (targetTables.length === 0 && existing !== undefined) {
    throw invalidError(`MCP server "${serverName}" is defined outside a [${formatTomlTablePath(serverPath)}] table; cannot rewrite safely`);
  }

  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  if (targetTables.length === 0) {
    // Yeni sunucu: dosya sonuna eklenir; mevcut içerik aynen kalır.
    const base = body.replace(/[ \t\r\n]+$/, '');
    const block = formatTomlTableBlock(serverPath, serverFields, nl);
    const content = base.length === 0 ? block : base + nl + nl + block;
    return { status: 'added', content: bom + content, preserved: [], kept: false };
  }

  const merged = mergeTableFields(existing, serverFields);
  const preserved = Object.keys(merged).filter((key) => !hasOwn(serverFields, key)).sort();
  if (deepEqualValues(existing, merged)) {
    return { status: 'identical', content: text, preserved, kept: true };
  }

  // Değişiklik: tablo kendi konumunda yeniden yazılır; alt tablolar ([x.env] …) aynı tabloya içeri alınır.
  // Tablo başlığından önceki yorumlar önceki bölümün parçası olduğundan olduğu gibi kalır; tabloyu izleyen
  // boş/yorum satırları (sonraki tabloya ait trivia) yerinde korunur.
  const main = targetTables.find((sec) => sec.path.length === serverPath.length) || targetTables[0];
  const block = formatTomlMergedTableBlock(serverPath, merged, nl);
  const edits = targetTables
    .map((sec) => ({
      start: sec.headerStart,
      end: sec === main ? trimTrailingTrivia(body, sec.headerStart, sec.end) : cutEndForRemoval(body, sec.headerStart, sec.end, nl),
      block: sec === main ? block : '',
    }))
    .sort((a, b) => b.start - a.start);
  let result = body;
  for (const edit of edits) {
    result = result.slice(0, edit.start) + edit.block + result.slice(edit.end);
  }
  return { status: 'changed', content: bom + result, preserved, kept: true };
}

/**
 * `[keyPath.<serverName>]` tablosunu (ve alt tablolarını) yerinden kaldırır.
 * Sonuç: { status: removed|absent, content }. Inline/dotted tanımlıysa güvenli yeniden yazılamaz → EINVALID.
 */
function removeTomlMcpServer(existingText, keyPath, serverName) {
  const text = existingText === undefined || existingText === null ? '' : existingText;
  if (typeof text !== 'string') throw invalidError('TOML içeriği metin olmalı');
  validateKeyPathArg(keyPath);
  if (typeof serverName !== 'string' || serverName === '') throw invalidError('MCP sunucu adı boş olamaz');

  const { bom, body } = splitBom(text);
  const scan = scanToml(body);
  const serverPath = [...keyPath, serverName];
  const parsed = parseTomlMcpServers(body, keyPath);
  if (!parsed.ok) throw invalidError(parsed.error);
  const targetTables = scan.tables.filter((sec) => startsWithKeys(sec.path, serverPath));
  for (const sec of targetTables) {
    if (sec.array) throw invalidError(`MCP table cannot be an array of tables: [${sec.path.join('.')}]`);
  }
  if (targetTables.length === 0) {
    if (hasOwn(parsed.servers, serverName)) {
      throw invalidError(`MCP server "${serverName}" is defined outside a [${formatTomlTablePath(serverPath)}] table; cannot rewrite safely`);
    }
    return { status: 'absent', content: text };
  }

  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  let result = body;
  let reachedEof = false;
  const spans = targetTables.slice().sort((a, b) => b.headerStart - a.headerStart);
  for (const span of spans) {
    if (span.end >= result.length) reachedEof = true;
    const removeEnd = cutEndForRemoval(result, span.headerStart, span.end, nl);
    result = result.slice(0, span.headerStart) + result.slice(removeEnd);
  }
  if (reachedEof) {
    // Dosya sonundaki tablo kaldırıldı: sarkan boşlukları toparla, tek satır sonu bırak.
    const trimmed = result.replace(/[ \t\r\n]+$/, '');
    result = trimmed.length === 0 ? '' : trimmed + nl;
  }
  return { status: 'removed', content: bom + result };
}

function readTomlMcpConfig(file, keyPath) {
  try {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') {
        return { ok: true, exists: false, servers: {}, text: '', error: null };
      }
      return { ok: false, exists: true, servers: null, text: null, error: e && e.message ? e.message : String(e) };
    }
    const parsed = parseTomlMcpServers(text, keyPath);
    if (!parsed.ok) return { ok: false, exists: true, servers: null, text, error: parsed.error };
    return { ok: true, exists: true, servers: parsed.servers, text, error: null };
  } catch (e) {
    return { ok: false, exists: true, servers: null, text: null, error: e && e.message ? e.message : String(e) };
  }
}

module.exports = {
  formatTomlString,
  formatTomlKey,
  formatTomlTablePath,
  serializeTomlValue,
  toTomlMcpServer,
  parseTomlMcpServers,
  readTomlMcpConfig,
  mergeTomlMcpServer,
  removeTomlMcpServer,
};
