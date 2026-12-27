'use strict';
// wisehub — mcp export (1.21.0): bu makinedeki harness MCP config'lerinden hub tanımı (mcp/<ad>.json) üretir.
// Güvenlik modeli: çıktıda/çıktı dosyasında/ht çıkışında hiçbir secret değeri yer almaz. env/headers değerleri,
// secret-like CLI argümanları ve URL'lerdeki userinfo şifresi + secret-like query/fragment parametreleri ${VAR}
// yer tutucusuna dönüşür: değer env'deki bir değişkene eşitse o ad; değilse anahtardan türeyen bir ad
// (apiKey → API_KEY) + "her makinede ayarlanmalı" (needs-local-env) uyarısı. Dönüştürülemeyen sunucu atlanır
// (skip-unportable). Önizleme varsayılan; --apply atomik yazar, ezmeyen yedekler, tek günlük kaydı ekler.
// Sıfır bağımlılık, Node >= 22. Ağ yok, alt süreç yok; harness config'leri yalnız okunur.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { SERVER_FIELDS, deepEqual, stripMcpDef, readMcpConfig } = require('./mcp.js');
const { readTomlMcpConfig } = require('./toml.js');
const { isSecretKey } = require('./redact.js');
const { isValidName } = require('./setups.js');
const { writeJsonAtomic, backupFile, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const EXPORT_COMMAND = 'mcp export';
const PLACEHOLDER_EXACT_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const SAFE_LITERAL_RE = /^[A-Za-z0-9_./: -]{1,64}$/;
const BOOL_NUM_RE = /^(?:true|false|yes|no|on|off|\d+(?:\.\d+)?)$/i;
const AUTH_SCHEME_RE = /^(Bearer|Basic|Token|ApiKey|Digest)\s+(\S.*)$/i;
// "any env var" eşleşmesi için en kısa değer (kısa değerler sıradan metinle çakışır).
const MIN_ANY_MATCH_LENGTH = 4;
// env/headers değerleri için: sıradan literaller (true/false/1/0/…) ve 8 karakterden kısa değerler ASLA env değişkeniyle
// eşleştirilmez (DEBUG: "true" + GIT_EDITOR=true → "${GIT_EDITOR}" yanıltıcı yer tutucuydu). Secret-like anahtar altında
// olsalar bile anahtardan türeyen yer tutucuya giderler; gerçek sırlar (uzun değerler) için kurallar aynı.
const TRIVIAL_LITERAL_RE = /^(?:true|false|yes|no|on|off|1|0)$/i;
const MIN_VALUE_ENV_MATCH_LENGTH = 8;
// Secret olmayan, yapılandırma amaçlı anahtar ekleri (DEBUG, NODE_ENV, LOG_LEVEL, AWS_REGION, Content-Type, …).
const CONFIG_SUFFIXES = [
  'env', 'debug', 'log', 'loglevel', 'verbose', 'trace', 'region', 'locale', 'lang', 'tz', 'timezone',
  'color', 'nocolor', 'mode', 'format', 'level', 'profile', 'channel', 'interval', 'timeout', 'port',
  'retries', 'concurrency', 'depth', 'encoding', 'output', 'edition', 'strict', 'cache', 'type', 'accept',
  'agent', 'charset',
];
// Bilinen token biçimleri: env'de eşleşmiyorsa yer tutucuya dönüştürülemez → sunucu atlanır.
const TOKEN_RES = [
  /^(?:sk|pk|rk)[-_](?:ant[_-]|live[_-]|test[_-])?[A-Za-z0-9][A-Za-z0-9_-]{7,}$/,
  /^gh[pousr]_[A-Za-z0-9]{20,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^xox[abprs]-[A-Za-z0-9-]{10,}$/,
  /^AKIA[0-9A-Z]{16}$/,
  /^AIza[0-9A-Za-z_-]{30,}$/,
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/,
  /^(?:glpat-|shpat_|sq0at-|EAAG|hf_)[A-Za-z0-9_-]{10,}$/,
  /^ya29\.[0-9A-Za-z_-]+$/,
  /^(?:Bearer|Basic)\s+\S{4,}$/i,
];
const REASON_KEYS = {
  'invalid-name': 'mcp.export.reason.invalid-name',
  'invalid-entry': 'mcp.export.reason.invalid-entry',
  'skip-unportable': 'mcp.export.reason.skip-unportable',
  duplicate: 'mcp.export.reason.duplicate',
  'invalid-config': 'mcp.export.reason.invalid-config',
  unsupported: 'mcp.export.reason.unsupported',
  'symlink-config': 'mcp.export.reason.symlink-config',
  'symlink-target': 'mcp.export.reason.symlink-target',
};
const DETAIL_KEYS = {
  'invalid-url': 'mcp.export.detail.invalid-url',
  'ambiguous-key': 'mcp.export.detail.ambiguous-key',
  'invalid-key': 'mcp.export.detail.invalid-key',
  'not-a-string': 'mcp.export.detail.not-a-string',
  'token-like-arg': 'mcp.export.detail.token-like-arg',
  'token-like-path': 'mcp.export.detail.token-like-path',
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

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function safeEnvOf(env) {
  return env && typeof env === 'object' ? env : {};
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function decodeSafe(v) {
  try { return decodeURIComponent(v); } catch { return v; }
}

function normalizeKey(key) {
  return String(key == null ? '' : key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function looksLikeToken(v) {
  return typeof v === 'string' && TOKEN_RES.some((re) => re.test(v));
}

// Uzun, harf+rakam karışık userinfo (şifresiz `https://<token>@host`): kullanıcı adı değil kimlik bilgisi.
function looksLikeBareToken(v) {
  return typeof v === 'string' && v.length >= 20 && /[A-Za-z]/.test(v) && /\d/.test(v) && !/[\s@/]/.test(v);
}

function isConfigStyleKey(key) {
  const k = normalizeKey(key);
  return CONFIG_SUFFIXES.some((s) => k === s || k.endsWith(s));
}

// Sıradan literaller (bool/benzeri) ve 8 karakterden kısa değerler: env eşleşmesi yapılmaz.
function isTrivialValue(value) {
  return TRIVIAL_LITERAL_RE.test(value) || value.length < MIN_VALUE_ENV_MATCH_LENGTH;
}

// Anahtardan env stili ad: apiKey → API_KEY, X-Api-Key → X_API_KEY, db.password → DB_PASSWORD.
function envNameOf(key) {
  let k = String(key == null ? '' : key).trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  if (k && !/^[A-Z_]/.test(k)) k = `_${k}`;
  return k;
}

function placeholder(name) {
  return `\${${name}}`;
}

// Değer env'deki bir değişkene tam olarak eşit mi? Sıra: V === key → büyük/küçük harf duyarsız key → herhangi V
// (değer en az MIN_ANY_MATCH_LENGTH, boş olmayan). Bulunan değişken adı ya da null.
function findEnvName(value, env, key = null) {
  if (typeof value !== 'string') return null;
  if (key !== null && key !== undefined) {
    const k = String(key);
    if (hasOwn(env, k) && env[k] === value) return k;
    const lower = k.toLowerCase();
    for (const V of Object.keys(env)) {
      if (V.toLowerCase() === lower && env[V] === value) return V;
    }
  }
  if (value.length >= MIN_ANY_MATCH_LENGTH) {
    for (const V of Object.keys(env).sort()) {
      if (typeof env[V] === 'string' && env[V].length >= MIN_ANY_MATCH_LENGTH && env[V] === value) return V;
    }
  }
  return null;
}

/**
 * Tek bir env/headers/arg değerini yer tutucuya çevirir.
 * @returns {{ ok: true, value: string, source: 'already-placeholder'|'env:<VAR>'|'key'|'literal', varName?: string, needsLocalEnv?: boolean, conflict?: boolean }
 *   | { ok: false, reason: string }}
 */
function placeholderizeValue({ key, value, env = {}, kind = 'env' } = {}) {
  const envObj = safeEnvOf(env);
  if (typeof value !== 'string') return { ok: false, reason: 'not-a-string' };
  if (PLACEHOLDER_EXACT_RE.test(value)) return { ok: true, value, source: 'already-placeholder', varName: value.slice(2, -1) };
  // Sıradan/kısa değerler env değişkenleriyle asla eşleştirilmez (anahtar adı dahil): yanlış yer tutucu önlenir.
  const trivial = isTrivialValue(value);
  const matched = trivial ? null : findEnvName(value, envObj, key);
  if (matched) return { ok: true, value: placeholder(matched), source: `env:${matched}`, varName: matched };
  // `Bearer <token>` gibi kimlik doğrulama şemalı değerler: şema korunur, yük yer tutucuya dönüşür.
  const scheme = AUTH_SCHEME_RE.exec(value);
  if (scheme) {
    const inner = placeholderizeValue({ key, value: scheme[2], env: envObj, kind });
    if (!inner.ok) return inner;
    if (inner.source === 'literal') return { ok: true, value, source: 'literal' };
    return {
      ok: true, value: `${scheme[1]} ${inner.value}`, source: inner.source, varName: inner.varName,
      needsLocalEnv: inner.needsLocalEnv, conflict: inner.conflict,
    };
  }
  const secretKey = isSecretKey(key);
  // Sıradan/kısa değer: secret olmayan anahtarda literalken korunur; secret-like anahtarda anahtardan yer tutucu.
  if (!secretKey && !looksLikeToken(value) && (trivial || (SAFE_LITERAL_RE.test(value)
    && (BOOL_NUM_RE.test(value) || isConfigStyleKey(key))))) {
    return { ok: true, value, source: 'literal' };
  }
  const NAME = envNameOf(key);
  if (!NAME) return { ok: false, reason: 'invalid-key' };
  const conflict = hasOwn(envObj, NAME) && typeof envObj[NAME] === 'string' && envObj[NAME] !== value;
  return { ok: true, value: placeholder(NAME), source: 'key', varName: NAME, needsLocalEnv: true, conflict };
}

// Query/fragment parametreleri (?a=b&c=d / #a=b): secret-like anahtarların değerleri yer tutucuya dönüşür,
// diğer çiftler olduğu gibi (kodlaması korunarak) kalır. Aynı anahtar farklı değerlerle yinelenirse belirsiz.
function rewriteParams(raw, env, needsLocalEnv) {
  if (typeof raw !== 'string' || raw.length <= 1) return { ok: true, text: raw || '' };
  const seen = new Map();
  const out = [];
  for (const part of raw.slice(1).split('&')) {
    if (part === '') { out.push(part); continue; }
    const eq = part.indexOf('=');
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const keyName = decodeSafe(rawKey);
    if (!isSecretKey(keyName)) { out.push(part); continue; }
    const value = eq === -1 ? '' : decodeSafe(part.slice(eq + 1));
    let ph;
    if (PLACEHOLDER_EXACT_RE.test(value)) {
      ph = value;
    } else {
      const m = findEnvName(value, env, keyName);
      if (m) {
        ph = placeholder(m);
      } else {
        const NAME = envNameOf(keyName);
        if (!NAME) return { ok: false, value: null, reason: 'invalid-key', key: keyName };
        ph = placeholder(NAME);
        needsLocalEnv.push(NAME);
      }
    }
    // Aynı secret-like anahtar farklı ham değerlerle yinelenirse tek yer tutucu ikisini de temsil edemez.
    if (seen.has(keyName) && seen.get(keyName) !== value) {
      return { ok: false, value: null, reason: 'ambiguous-key', key: keyName };
    }
    seen.set(keyName, value);
    out.push(`${rawKey}=${ph}`);
  }
  return { ok: true, text: raw[0] + out.join('&') };
}

/**
 * URL'deki kimlik bilgilerini yer tutucuya çevirir: userinfo şifresi her zaman; şifresiz kullanıcı adı yalnız
 * token gibiyse; secret-like query/fragment parametreleri; env değerine eşit path parçaları.
 * @returns {{ ok: true, value: string, reason: null, needsLocalEnv: string[] } | { ok: false, value: null, reason: string, key?: string }}
 */
function placeholderizeUrl(rawUrl, { env = {}, name = null } = {}) {
  const envObj = safeEnvOf(env);
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return { ok: false, value: null, reason: 'invalid-url' };
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, value: null, reason: 'invalid-url' };
  }
  const needsLocalEnv = [];
  const base = isValidName(String(name == null ? '' : name)) ? envNameOf(name) : 'MCP';

  let userinfo = '';
  if (u.username !== '' || u.password !== '') {
    const username = decodeSafe(u.username);
    const password = u.password ? decodeSafe(u.password) : '';
    let user = username;
    if (!PLACEHOLDER_EXACT_RE.test(username)) {
      const m = findEnvName(username, envObj, `${base}_USER`);
      if (m) {
        user = placeholder(m);
      } else if (password === '' && (looksLikeToken(username) || looksLikeBareToken(username))) {
        user = placeholder(`${base}_USER`);
        needsLocalEnv.push(`${base}_USER`);
      }
    }
    let pass = password;
    if (password !== '' && !PLACEHOLDER_EXACT_RE.test(password)) {
      const m = findEnvName(password, envObj, `${base}_PASSWORD`);
      if (m) {
        pass = placeholder(m);
      } else {
        pass = placeholder(`${base}_PASSWORD`);
        needsLocalEnv.push(`${base}_PASSWORD`);
      }
    }
    userinfo = pass !== '' ? `${user}:${pass}@` : `${user}@`;
  }

  const segments = u.pathname.replace(/%7B/gi, '{').replace(/%7D/gi, '}').split('/').map((seg) => {
    if (seg === '') return seg;
    const decoded = decodeSafe(seg);
    const m = findEnvName(decoded, envObj);
    if (m) return placeholder(m);
    if (looksLikeToken(decoded)) return null;
    return seg;
  });
  if (segments.includes(null)) return { ok: false, value: null, reason: 'token-like-path', key: 'path' };

  const query = rewriteParams(u.search, envObj, needsLocalEnv);
  if (!query.ok) return query;
  const fragment = rewriteParams(u.hash, envObj, needsLocalEnv);
  if (!fragment.ok) return fragment;

  const value = `${u.protocol}//${userinfo}${u.host}${segments.join('/')}${query.text}${fragment.text}`;
  return { ok: true, value, reason: null, needsLocalEnv };
}

// CLI argümanları: `--token=x`, `--api-key x`, `token=x`, URL içeren arg, env değerine eşit arg → yer tutucu.
function placeholderizeArgs(args, env, needsLocalEnv) {
  const out = [];
  const take = (key, value, flag) => {
    const r = placeholderizeValue({ key, value, env, kind: 'arg' });
    if (!r.ok) return { ok: false, reason: r.reason, key: flag };
    if (r.needsLocalEnv) needsLocalEnv.push(r.varName);
    return { ok: true, value: r.value };
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.includes('://')) {
      const r = placeholderizeUrl(a, { env, name: null });
      if (!r.ok) return { ok: false, reason: r.reason, key: r.key || 'url' };
      out.push(r.value);
      needsLocalEnv.push(...r.needsLocalEnv);
      continue;
    }
    const eq = /^(-{1,2}[^=\s]+|[^=\s]+)=(.*)$/.exec(a);
    if (eq && isSecretKey(eq[1])) {
      const r = take(eq[1].replace(/^-+/, ''), eq[2], eq[1]);
      if (!r.ok) return r;
      out.push(`${eq[1]}=${r.value}`);
      continue;
    }
    if (/^-{1,2}[^=\s]+$/.test(a) && isSecretKey(a) && i + 1 < args.length) {
      const r = take(a.replace(/^-+/, ''), args[i + 1], a);
      if (!r.ok) return r;
      out.push(a, r.value);
      i += 1;
      continue;
    }
    const m = findEnvName(a, env);
    if (m) { out.push(placeholder(m)); continue; }
    if (looksLikeToken(a)) return { ok: false, reason: 'token-like-arg', key: String(i) };
    out.push(a);
  }
  return { ok: true, args: out };
}

// Harness girdisinden yer tutuculu, yalnız SERVER_FIELDS içeren hub tanımı.
function buildDefinition(entry, { env, name }) {
  if (!isPlainObject(entry)) return { ok: false, reason: 'invalid-entry' };
  const src = {};
  for (const k of Object.keys(entry)) assignKey(src, k, entry[k]);
  const warnings = [];
  const needsLocalEnv = [];
  if (src.http_headers !== undefined && src.headers === undefined) {
    src.headers = src.http_headers;
    delete src.http_headers;
  }
  const hasUrl = typeof src.url === 'string' && src.url.trim() !== '';
  const hasCommand = typeof src.command === 'string' && src.command.trim() !== '';
  if (!hasUrl && !hasCommand) return { ok: false, reason: 'invalid-entry' };
  for (const k of Object.keys(src)) {
    if (!SERVER_FIELDS.includes(k) && k !== 'description' && k !== 'bearer_token_env_var') {
      warnings.push({ code: 'dropped-field', key: k });
    }
  }
  const def = {};
  if (hasCommand) {
    const m = findEnvName(src.command, env);
    if (m) def.command = placeholder(m);
    else if (looksLikeToken(src.command)) return { ok: false, reason: 'skip-unportable', detail: 'token-like-arg', key: 'command' };
    else def.command = src.command;
  }
  if (src.args !== undefined) {
    if (!Array.isArray(src.args) || src.args.some((a) => typeof a !== 'string')) return { ok: false, reason: 'invalid-entry' };
    const r = placeholderizeArgs(src.args, env, needsLocalEnv);
    if (!r.ok) return { ok: false, reason: 'skip-unportable', detail: r.reason, key: r.key };
    def.args = r.args;
  }
  for (const field of ['env', 'headers']) {
    if (src[field] === undefined) continue;
    if (!isPlainObject(src[field]) || Object.values(src[field]).some((v) => typeof v !== 'string')) {
      return { ok: false, reason: 'invalid-entry' };
    }
    const out = {};
    for (const k of Object.keys(src[field])) {
      const r = placeholderizeValue({ key: k, value: src[field][k], env, kind: field });
      if (!r.ok) return { ok: false, reason: 'skip-unportable', detail: r.reason, key: k };
      assignKey(out, k, r.value);
      if (r.needsLocalEnv) needsLocalEnv.push(r.varName);
      if (r.conflict) warnings.push({ code: 'env-conflict', key: r.varName });
    }
    def[field] = out;
  }
  // Codex `bearer_token_env_var = "NAME"` yalnız bir env adı taşır: geçerli ve makinede tanımlıysa taşınabilir
  // `Authorization: Bearer ${NAME}` başlığına çevrilir; değilse bırakılır (değer asla kopyalanmaz).
  if (typeof src.bearer_token_env_var === 'string' && hasUrl) {
    const v = src.bearer_token_env_var.trim();
    const hasAuth = isPlainObject(def.headers) && Object.keys(def.headers).some((k) => k.toLowerCase() === 'authorization');
    if (/^[A-Z_][A-Z0-9_]*$/.test(v) && hasOwn(env, v) && !hasAuth) {
      def.headers = { ...(def.headers || {}), Authorization: `Bearer ${placeholder(v)}` };
    } else {
      warnings.push({ code: 'dropped-field', key: 'bearer_token_env_var' });
    }
  }
  if (hasUrl) {
    const r = placeholderizeUrl(src.url, { env, name });
    if (!r.ok) return { ok: false, reason: 'skip-unportable', detail: r.reason, key: r.key || 'url' };
    def.url = r.value;
    needsLocalEnv.push(...r.needsLocalEnv);
  }
  if (src.type !== undefined) {
    if (typeof src.type !== 'string' || src.type.trim() === '') return { ok: false, reason: 'invalid-entry' };
    def.type = src.type;
  }
  let server;
  try {
    server = stripMcpDef(def).server;
  } catch {
    return { ok: false, reason: 'invalid-entry' };
  }
  for (const KEY of [...new Set(needsLocalEnv)].sort()) warnings.push({ code: 'needs-local-env', key: KEY });
  const meta = {};
  if (typeof src.description === 'string' && /^[^\x00-\x1f]{1,200}$/.test(src.description)
    && !findEnvName(src.description, env)) {
    meta.description = src.description;
  }
  return { ok: true, definition: server, warnings, meta };
}

// --- harness seçimi (--harness a,b) ---

function selectHarnesses({ resolved, harnessIds }) {
  const all = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: (resolved.paths || {}).home,
    legacy: !!resolved.legacy,
  });
  if (harnessIds === null || harnessIds === undefined) {
    return { ok: true, harnesses: all.filter((h) => h && h.enabled), explicit: false };
  }
  const ids = (Array.isArray(harnessIds) ? harnessIds : String(harnessIds).split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (ids.length === 0) return { ok: false, error: 'unknown-harness', id: '' };
  const byId = new Map(all.map((h) => [h.id, h]));
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (!byId.has(id)) return { ok: false, error: 'unknown-harness', id };
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(byId.get(id));
  }
  return { ok: true, harnesses: out, explicit: true };
}

function keyPathOf(h) {
  return Array.isArray(h.mcp.keyPath) ? h.mcp.keyPath : [];
}

function jsonContainer(value, keyPath) {
  let node = value;
  for (const key of keyPath) {
    if (!isPlainObject(node) || !hasOwn(node, key) || node[key] === null || node[key] === undefined) return null;
    node = node[key];
  }
  return isPlainObject(node) ? node : undefined; // null: yol yok; undefined: yol nesne değil
}

function byName(a, b) {
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

// Yazılacak dosya içeriği: sunucu alanları + mevcut hub dosyasındaki sunucu dışı anahtarlar (description, …).
function payloadFor(existing, definition, meta) {
  const out = {};
  for (const f of SERVER_FIELDS) {
    if (hasOwn(definition, f)) assignKey(out, f, definition[f]);
  }
  const src = isPlainObject(existing) ? existing : {};
  for (const k of Object.keys(src)) {
    if (!SERVER_FIELDS.includes(k)) assignKey(out, k, src[k]);
  }
  for (const k of Object.keys(isPlainObject(meta) ? meta : {})) {
    if (!hasOwn(out, k)) assignKey(out, k, meta[k]);
  }
  return out;
}

// create | unchanged | skip-exists | skip-unsafe
function classifyTarget(file, definition, meta) {
  const st = lstatOrNull(file);
  if (!st) return { kind: 'create', payload: payloadFor(null, definition, meta) };
  if (st.isSymbolicLink() || !st.isFile()) return { kind: 'skip-unsafe' };
  const read = loadJsonFile(file);
  let existing = null;
  if (read.exists && !read.error && isPlainObject(read.value)) {
    try {
      existing = stripMcpDef(read.value).server;
    } catch {
      existing = null;
    }
  }
  if (existing && deepEqual(existing, definition)) return { kind: 'unchanged', payload: read.value };
  return { kind: 'skip-exists', payload: payloadFor(read.value, definition, meta) };
}

/**
 * Dışa aktarma planı ( hiçbir şey yazmaz ).
 * @returns {{ ok: true, mcpDir: string, actions: object[], skipped: object[], needsLocalEnv: string[], harnesses: string[] }
 *   | { ok: false, error: 'unknown-harness'|'no-hub-root', id?: string }}
 */
function planMcpExport({
  resolved = resolveConfig(),
  harnessIds = null,
  env = process.env,
  overwrite = false,
} = {}) {
  const paths = (resolved && resolved.paths) || {};
  const safeEnv = safeEnvOf(env);
  const mcpDir = typeof paths.mcpDir === 'string' && paths.mcpDir ? paths.mcpDir : null;
  if (!mcpDir) return { ok: false, error: 'no-hub-root' };
  const selection = selectHarnesses({ resolved, harnessIds });
  if (!selection.ok) return selection;

  const actions = [];
  const skipped = [];
  const firstHarness = new Map();
  const contributors = new Set();
  for (const h of selection.harnesses) {
    if (!h || !h.mcp || (h.mcp.format !== 'json' && h.mcp.format !== 'toml')) {
      if (selection.explicit) skipped.push({ harness: h.id, name: null, reason: 'unsupported' });
      continue;
    }
    const cfgStat = lstatOrNull(h.mcp.configPath);
    if (cfgStat && cfgStat.isSymbolicLink()) {
      skipped.push({ harness: h.id, name: null, reason: 'symlink-config' });
      continue;
    }
    let container;
    if (h.mcp.format === 'toml') {
      const read = readTomlMcpConfig(h.mcp.configPath, keyPathOf(h));
      if (!read.ok) { skipped.push({ harness: h.id, name: null, reason: 'invalid-config' }); continue; }
      if (!read.exists) continue;
      container = read.servers;
    } else {
      const read = readMcpConfig(h.mcp.configPath);
      if (!read.ok) { skipped.push({ harness: h.id, name: null, reason: 'invalid-config' }); continue; }
      if (!read.exists) continue;
      container = jsonContainer(read.value, keyPathOf(h));
      if (container === undefined) { skipped.push({ harness: h.id, name: null, reason: 'invalid-config' }); continue; }
      if (container === null) continue;
    }
    contributors.add(h.id);
    for (const [rawName, rawEntry] of Object.entries(container).sort(byName)) {
      const name = String(rawName);
      if (firstHarness.has(name)) {
        skipped.push({ harness: h.id, name, reason: 'duplicate', first: firstHarness.get(name) });
        continue;
      }
      if (!isValidName(name)) { skipped.push({ harness: h.id, name, reason: 'invalid-name' }); continue; }
      const built = buildDefinition(rawEntry, { env: safeEnv, name });
      if (!built.ok) {
        skipped.push({ harness: h.id, name, reason: built.reason, detail: built.detail, key: built.key });
        continue;
      }
      firstHarness.set(name, h.id);
      const file = path.join(mcpDir, `${name}.json`);
      const target = classifyTarget(file, built.definition, built.meta);
      if (target.kind === 'skip-unsafe') { skipped.push({ harness: h.id, name, reason: 'symlink-target' }); continue; }
      const kind = target.kind === 'skip-exists' && overwrite ? 'update' : target.kind;
      actions.push({
        harness: h.id, name, file, kind, definition: built.definition, payload: target.payload, warnings: built.warnings,
      });
    }
  }
  const needsLocalEnv = [...new Set(
    actions.flatMap((a) => a.warnings.filter((w) => w.code === 'needs-local-env').map((w) => w.key)),
  )].sort();
  return { ok: true, mcpDir, actions, skipped, needsLocalEnv, harnesses: [...contributors] };
}

// --- apply ---

function safeErrorCode(e) {
  return e && typeof e.code === 'string' && e.code ? e.code : 'failed';
}

function codedError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

// Planı uygular: her dosya atomik yazılır, üzerine yazılan önce yedeklenir, işlem başına tek günlük kaydı.
// results[i] plan.actions[i] ile hizalıdır: { outcome: written|failed|skipped, backup?, error? }.
function applyMcpExport(plan, { resolved, now = new Date() } = {}) {
  const backupDir = (resolved && resolved.paths && resolved.paths.backupDir) || null;
  const results = [];
  const written = [];
  const failed = [];
  const entries = [];
  const created = [];
  for (const a of plan.actions) {
    if (a.kind !== 'create' && a.kind !== 'update') { results.push({ outcome: 'skipped' }); continue; }
    if (!backupDir) {
      const error = 'missing-backup-dir';
      failed.push({ name: a.name, file: a.file, error });
      results.push({ outcome: 'failed', error });
      continue;
    }
    try {
      let backup = null;
      // create sırasında hedef ortaya çıkmışsa (plan → apply arası) yedeklemeden üzerine yazma.
      if (a.kind === 'update' || lstatOrNull(a.file)) {
        const b = backupFile(a.file, { backupDir, segments: ['mcp', path.basename(a.file)] });
        if (!b.backup) throw codedError(`backup-${b.status}`);
        backup = b.backup;
        entries.push({ original: a.file, backup });
      }
      writeJsonAtomic(a.file, a.payload);
      if (!backup) created.push(a.file);
      const item = { name: a.name, file: a.file, kind: backup ? 'update' : 'create' };
      if (backup) item.backup = backup;
      written.push(item);
      results.push({ outcome: 'written', ...item });
    } catch (e) {
      const error = safeErrorCode(e);
      failed.push({ name: a.name, file: a.file, error });
      results.push({ outcome: 'failed', error });
    }
  }
  let journal = { ok: false, error: 'nothing-to-journal' };
  if (entries.length > 0 || created.length > 0) {
    journal = appendJournal({ backupDir, command: EXPORT_COMMAND, entries, created, now, extra: { count: written.length } });
  }
  return { results, written, failed, journal, backupDir };
}

// --- komut ---

function publicAction(a) {
  const out = {};
  for (const key of ['harness', 'name', 'file', 'kind', 'definition', 'warnings', 'reason']) {
    if (a[key] !== undefined) out[key] = a[key];
  }
  return out;
}

function reasonText(lang, s) {
  const key = REASON_KEYS[s.reason];
  const detail = s.detail
    ? (DETAIL_KEYS[s.detail] ? t(lang, DETAIL_KEYS[s.detail], { key: s.key == null ? '' : s.key }) : String(s.detail))
    : '';
  return key
    ? t(lang, key, { name: s.name == null ? '-' : s.name, first: s.first || '', detail })
    : `${s.reason}${detail ? ` (${detail})` : ''}`;
}

function warnLine(lang, name, w) {
  if (w.code === 'needs-local-env') return t(lang, 'mcp.export.warning.needs-local-env', { name, vars: w.key });
  if (w.code === 'env-conflict') return t(lang, 'mcp.export.warning.env-conflict', { name, vars: w.key });
  return t(lang, 'mcp.export.warning.dropped-field', { name, key: w.key });
}

/**
 * `wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]`.
 * Önizleme varsayılan; --apply yedekler + yazar + günlüğe kaydeder. Çıkış: 0 tamam, 1 hata.
 */
function cmdMcpExport({
  resolved = resolveConfig(),
  harnessIds = null,
  apply = false,
  overwrite = false,
  json = false,
  log = console.log,
  err = console.error,
  env = process.env,
  now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const plan = planMcpExport({ resolved, harnessIds, env, overwrite });
  if (!plan.ok) {
    err(plan.error === 'unknown-harness'
      ? t(lang, 'mcp.export.error.unknownHarness', { id: plan.id })
      : t(lang, 'mcp.export.error.noHubRoot'));
    return 1;
  }
  let result = null;
  if (apply) {
    try {
      result = applyMcpExport(plan, { resolved, now });
    } catch (e) {
      err(t(lang, 'mcp.export.error.failed', { error: safeErrorCode(e) }));
      return 1;
    }
  }
  const exitCode = result ? (result.failed.length > 0 ? 1 : 0) : 0;

  if (json === true) {
    const payload = {
      applied: !!apply,
      mcpDir: plan.mcpDir,
      actions: plan.actions.map(publicAction),
      skipped: plan.skipped,
      needsLocalEnv: plan.needsLocalEnv,
    };
    if (result) {
      payload.written = result.written;
      payload.failed = result.failed;
      payload.backupDir = result.backupDir;
      payload.journal = result.journal && result.journal.ok ? { id: result.journal.id, file: result.journal.file } : result.journal;
    }
    log(JSON.stringify(payload, null, 2));
    return exitCode;
  }

  if (plan.actions.length === 0 && plan.skipped.length === 0) {
    log(t(lang, 'mcp.export.nothing'));
    return 0;
  }
  const servers = plan.actions.length + plan.skipped.filter((s) => typeof s.name === 'string').length;
  log(t(lang, 'mcp.export.header', { servers, harnesses: plan.harnesses.length }));
  plan.actions.forEach((a, i) => {
    const r = result ? result.results[i] : null;
    if (r && r.outcome === 'failed') {
      log(t(lang, 'mcp.export.line.failed', { name: a.name, file: a.file, error: r.error }));
      return;
    }
    const ctx = { name: a.name, harness: a.harness, file: a.file };
    if (r && r.outcome === 'written') {
      log(t(lang, 'mcp.export.line.written', { ...ctx, kind: a.kind, backup: r.backup || '' }));
    } else if (a.kind === 'create') {
      log(t(lang, 'mcp.export.line.create', ctx));
    } else if (a.kind === 'update') {
      log(t(lang, 'mcp.export.line.update', ctx));
    } else if (a.kind === 'unchanged') {
      log(t(lang, 'mcp.export.line.unchanged', ctx));
    } else {
      log(t(lang, 'mcp.export.line.skipExists', ctx));
    }
    for (const w of a.warnings) log(warnLine(lang, a.name, w));
  });
  for (const s of plan.skipped) {
    log(t(lang, 'mcp.export.line.skipped', {
      name: s.name == null ? '-' : s.name, harness: s.harness, reason: reasonText(lang, s),
    }));
  }
  if (plan.needsLocalEnv.length > 0) {
    log(t(lang, 'mcp.export.needsLocalEnv', { vars: plan.needsLocalEnv.join(', ') }));
  }
  if (!apply) {
    log(t(lang, 'mcp.export.preview'));
    return 0;
  }
  log(t(lang, 'mcp.export.applied', {
    written: result.written.length,
    dir: plan.mcpDir,
    created: result.written.filter((w) => w.kind === 'create').length,
    updated: result.written.filter((w) => w.kind === 'update').length,
    failed: result.failed.length,
    backupDir: result.backupDir || '-',
  }));
  return exitCode;
}

module.exports = {
  EXPORT_COMMAND,
  placeholderizeValue,
  placeholderizeUrl,
  planMcpExport,
  applyMcpExport,
  cmdMcpExport,
};
