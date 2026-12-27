'use strict';
// Shared secret redaction helpers for MCP doctor and probe.
// Secrets are harvested from three places so nothing reaches doctor/probe output:
//   1) env / headers values (whole values + the token part of "Bearer <token>"),
//   2) secret-like CLI args (`--token=…`, `--api-key …`, `password=…`),
//   3) URL userinfo (user:password@host) and secret-like query/fragment parameters.
// URL-encoded and base64 variants of known secret values are masked as well. Values are never printed;
// only names/codes are reported by callers.
const MIN_SECRET_LENGTH = 3;
// Encoded variants of very short values collide with ordinary text too easily; only derive them for longer secrets.
const MIN_VARIANT_LENGTH = 6;

// Secret-like option / parameter names after normalization (lowercase, [a-z0-9] only).
const SECRET_KEY_RE = /(token|secret|password|passwd|^pass$|^pwd$|^pw$|^key$|^keys$|apikey|^auth$|authorization|credential|bearer|cookie|^sig$|signature|privatekey|accesskey|jwt|session|clientsecret|^pat$|^code$|^sas$)/;
// Clearly non-secret look-alikes (public keys, file paths, endpoints).
const NON_SECRET_KEY_RE = /^(pub(lic)?key|publickey|key(file|path|dir|ring|board|gen|size|alg|type|id|name)s?|keysdir|token(file|path|url|endpoint|dir|type)s?|sig(nature)?(file|url|endpoint|type)s?|keyboard|hotkey|auth(server|url|endpoint|dir|path)s?|session(store|path|file|dir)s?)$/;
const URL_RE = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>\\]+/g;

function normalizeKey(key) {
  return String(key == null ? '' : key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** `--token`, `--api-key`, `--password`, `apikey=…`, `?sig=…` → true; `--public-key`, `--token-url` → false. */
function isSecretKey(key) {
  const k = normalizeKey(key);
  if (!k) return false;
  if (NON_SECRET_KEY_RE.test(k)) return false;
  return SECRET_KEY_RE.test(k);
}

function decodeSafe(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** Bir değeri ve bilinen kodlanmış biçimlerini (URL-encoded / base64) türetir. */
function expandSecretVariants(secret) {
  const s = String(secret);
  const out = [s];
  if (s.length < MIN_VARIANT_LENGTH) return out;
  let encoded = null;
  try { encoded = encodeURIComponent(s); } catch { encoded = null; }
  if (encoded && encoded !== s) {
    out.push(encoded);
    const lower = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    if (lower !== encoded) out.push(lower);
  }
  const b64 = Buffer.from(s, 'utf8').toString('base64');
  const unpadded = b64.replace(/=+$/, '');
  for (const v of [b64, unpadded, b64.replace(/\+/g, '-').replace(/\//g, '_'), unpadded.replace(/\+/g, '-').replace(/\//g, '_')]) {
    if (v.length >= MIN_VARIANT_LENGTH && !out.includes(v)) out.push(v);
  }
  return out;
}

function addSecret(set, value) {
  if (typeof value !== 'string') return;
  const v = value.trim();
  if (v.length < MIN_SECRET_LENGTH) return;
  for (const variant of expandSecretVariants(v)) {
    if (variant.length >= MIN_SECRET_LENGTH) set.add(variant);
  }
}

function addFromMap(set, obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  try {
    for (const value of Object.values(obj)) {
      if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH) continue;
      addSecret(set, value);
      // "Bearer <token>"/"Basic <token>" değerlerinde token kısmını da maskele.
      const auth = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value);
      if (auth && auth[1].trim().length >= MIN_SECRET_LENGTH) addSecret(set, auth[1].trim());
      harvestUrlSecrets(set, value);
    }
  } catch {
    // ignore
  }
}

function harvestParams(set, params) {
  let pairs = [];
  if (params && typeof params.forEach === 'function') {
    params.forEach((v, k) => pairs.push([k, v]));
  } else if (typeof params === 'string') {
    for (const m of params.matchAll(/(?:^|[&])([^=&#]*)=([^&#]*)/g)) pairs.push([m[1], decodeSafe(m[2])]);
  }
  for (const [key, value] of pairs) {
    if (value && isSecretKey(key)) addSecret(set, value);
  }
}

/** Metin içindeki URL'lerden userinfo şifresini ve secret-like query/fragment değerlerini toplar. */
function harvestUrlSecrets(set, value) {
  const text = typeof value === 'string' ? value : '';
  if (!text.includes('://')) return;
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0];
    let parsed = null;
    try { parsed = new URL(raw); } catch { parsed = null; }
    if (parsed) {
      if (parsed.password) addSecret(set, parsed.password);
      else if (parsed.username) addSecret(set, decodeSafe(parsed.username));
      harvestParams(set, parsed.searchParams);
      if (parsed.hash.length > 1) harvestParams(set, parsed.hash.slice(1));
      continue;
    }
    const userinfo = /\/\/([^:/@\s]+):([^@\s/]+)@/.exec(raw);
    if (userinfo) addSecret(set, decodeSafe(userinfo[2]));
  }
  // Bozuk/boşluklu URL'de (ör. "http://user:pw@host example/mcp?token=x") query URL eşleşmesinin dışında kalabilir.
  for (const pm of text.matchAll(/[?&#]([^=&#\s]+)=([^&#\s]*)/g)) {
    if (isSecretKey(pm[1])) addSecret(set, decodeSafe(pm[2]));
  }
}

/** `--key=value`, `--key value`, `key=value` biçiminde secret-like anahtarlı argümanların değerlerini toplar. */
function addFromArgs(set, args) {
  if (!Array.isArray(args)) return;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== 'string' || arg === '') continue;
    const eq = /^(?:--?([^=\s]+)|([^=\s]+))=(.*)$/.exec(arg);
    if (eq) {
      if (isSecretKey(eq[1] || eq[2])) addSecret(set, eq[3]);
    } else {
      const flag = /^--?([^=\s]+)$/.exec(arg);
      if (flag && isSecretKey(flag[1]) && i + 1 < args.length && typeof args[i + 1] === 'string') {
        addSecret(set, args[i + 1]);
      }
    }
    harvestUrlSecrets(set, arg);
  }
}

function collectSecrets(server) {
  const set = new Set();
  if (server && typeof server === 'object' && !Array.isArray(server)) {
    addFromMap(set, server.env);
    addFromMap(set, server.headers);
    addFromMap(set, server.http_headers);
    addFromArgs(set, server.args);
    if (typeof server.url === 'string') harvestUrlSecrets(set, server.url);
  }
  return [...set].sort((a, b) => b.length - a.length);
}

/** Ham secret'ler + kodlanmış biçimleri, benzersiz ve uzunluk sıralı (uzun olan önce değiştirilir). */
function allMasks(secrets) {
  const set = new Set();
  for (const secret of secrets || []) {
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) continue;
    for (const variant of expandSecretVariants(secret)) {
      if (variant.length >= MIN_SECRET_LENGTH) set.add(variant);
    }
  }
  return [...set].sort((a, b) => b.length - a.length);
}

function applyMasks(text, masks) {
  let out = text == null ? '' : String(text);
  for (const mask of masks) out = out.split(mask).join('***');
  return out;
}

function maskSecrets(text, secrets) {
  return applyMasks(text, allMasks(secrets));
}

function redactServerSecrets(text, server) {
  return maskSecrets(text, collectSecrets(server));
}

function makeRedactor(server) {
  const masks = allMasks(collectSecrets(server));
  return (text) => applyMasks(text, masks);
}

module.exports = {
  MIN_SECRET_LENGTH,
  isSecretKey,
  expandSecretVariants,
  collectSecrets,
  maskSecrets,
  redactServerSecrets,
  makeRedactor,
};
