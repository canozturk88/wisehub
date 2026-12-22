'use strict';
// wise-skill-hub — registry kimlik doğrulama/yetkilendirme: trusted-proxy SSO başlıkları, opsiyonel JWKS/JWT,
// grup→rol eşlemesi ve IP/CIDR güven kontrolü. Sıfır bağımlılık, Node >= 22. Token/başlık değerleri asla loglanmaz.
const fs = require('fs');
const crypto = require('crypto');

const ROLES = ['reader', 'publisher', 'reviewer', 'admin'];
const ROLE_RANK = { reader: 0, publisher: 1, reviewer: 2, admin: 3 };
const CAPABILITY_MIN_ROLE = {
  read: 'reader',
  publish: 'publisher',
  'queue:submit': 'publisher',
  'queue:read': 'reviewer',
  'queue:decide': 'reviewer',
  'audit:read': 'reviewer',
};
const DEFAULT_ROLES = { version: 1, defaultRole: 'reader', users: {}, groups: {} };
const DEFAULT_TRUSTED_PROXIES = ['127.0.0.0/8', '::1/128'];
const MAX_ROLES_FILE_BYTES = 64 * 1024;
const MAX_JWKS_FILE_BYTES = 64 * 1024;
const MAX_ROLE_ENTRIES = 500;
const MAX_GROUPS = 100;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const JWT_ALGS = {
  RS256: { hash: 'sha256', kty: 'RSA' },
  RS384: { hash: 'sha384', kty: 'RSA' },
  RS512: { hash: 'sha512', kty: 'RSA' },
  ES256: { hash: 'sha256', kty: 'EC', dsaEncoding: 'ieee-p1363' },
  ES384: { hash: 'sha384', kty: 'EC', dsaEncoding: 'ieee-p1363' },
  ES512: { hash: 'sha512', kty: 'EC', dsaEncoding: 'ieee-p1363' },
  EdDSA: { hash: null, kty: 'OKP' },
};
const PRIVATE_JWK_FIELDS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth'];
const PUBLIC_JWK_FIELDS = ['kty', 'kid', 'use', 'alg', 'n', 'e', 'crv', 'x', 'y'];

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toSeconds(date) {
  const d = date instanceof Date ? date : new Date(date);
  return Math.floor(d.getTime() / 1000);
}

// --- IP / CIDR ---

function parseIpv4(s) {
  const parts = String(s).split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIpv6(s) {
  let text = String(s);
  const lastColon = text.lastIndexOf(':');
  if (lastColon !== -1 && text.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4(text.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4 & 0xffffn).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const dbl = text.indexOf('::');
  let groups;
  if (dbl !== -1) {
    if (text.indexOf('::', dbl + 2) !== -1) return null;
    const leftText = text.slice(0, dbl);
    const rightText = text.slice(dbl + 2);
    const left = leftText ? leftText.split(':') : [];
    const right = rightText ? rightText.split(':') : [];
    if (left.length + right.length >= 8) return null;
    const fill = 8 - left.length - right.length;
    groups = [...left, ...Array(fill).fill('0'), ...right];
  } else {
    groups = text.split(':');
    if (groups.length !== 8) return null;
  }
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function parseIp(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const pct = s.indexOf('%');
  if (pct !== -1) s = s.slice(0, pct);
  if (s.startsWith('::ffff:') && s.slice(7).includes('.')) {
    const v4 = parseIpv4(s.slice(7));
    return v4 === null ? null : { family: 4, value: v4 };
  }
  if (s.includes(':')) {
    const v6 = parseIpv6(s);
    if (v6 === null) return null;
    if ((v6 >> 32n) === 0xffffn) return { family: 4, value: v6 & 0xffffffffn };
    return { family: 6, value: v6 };
  }
  const v4 = parseIpv4(s);
  return v4 === null ? null : { family: 4, value: v4 };
}

function parseCidr(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  const slash = text.indexOf('/');
  const ipPart = slash === -1 ? text : text.slice(0, slash);
  const prefixPart = slash === -1 ? null : text.slice(slash + 1);
  const ip = parseIp(ipPart);
  if (!ip) return null;
  const bits = ip.family === 4 ? 32 : 128;
  let prefix = bits;
  if (prefixPart !== null) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null;
    prefix = Number(prefixPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  }
  return { family: ip.family, value: ip.value, prefix, bits, text };
}

function parseTrustedProxies(raw, { useDefault = true } = {}) {
  let tokens;
  if (raw === undefined || raw === null) {
    if (!useDefault) return { ok: false, error: 'empty' };
    tokens = DEFAULT_TRUSTED_PROXIES.slice();
  } else if (Array.isArray(raw)) {
    tokens = raw.slice();
  } else if (typeof raw === 'string') {
    tokens = raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  } else {
    return { ok: false, error: 'invalid' };
  }
  if (tokens.length === 0) {
    if (!useDefault) return { ok: false, error: 'empty' };
    tokens = DEFAULT_TRUSTED_PROXIES.slice();
  }
  if (tokens.length > 100) return { ok: false, error: 'too-many' };
  const cidrs = [];
  for (const token of tokens) {
    const parsed = parseCidr(token);
    if (!parsed) return { ok: false, error: 'invalid' };
    cidrs.push(parsed);
  }
  return { ok: true, cidrs };
}

function ipInCidr(ipRaw, cidrRaw) {
  const ip = typeof ipRaw === 'string' ? parseIp(ipRaw) : ipRaw;
  const cidr = typeof cidrRaw === 'string' ? parseCidr(cidrRaw) : cidrRaw;
  if (!ip || !cidr) return false;
  if (ip.family !== cidr.family) return false;
  const shift = BigInt(cidr.bits - cidr.prefix);
  return (ip.value >> shift) === (cidr.value >> shift);
}

function isTrustedProxyAddress(remoteAddress, trustedProxies) {
  const ip = parseIp(remoteAddress || '');
  if (!ip) return false;
  for (const cidr of Array.isArray(trustedProxies) ? trustedProxies : []) {
    const parsed = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
    if (parsed && ipInCidr(ip, parsed)) return true;
  }
  return false;
}

function isLoopbackAddress(remoteAddress) {
  return isTrustedProxyAddress(remoteAddress, DEFAULT_TRUSTED_PROXIES);
}

// --- Role mapping ---

function isValidRole(role) {
  return typeof role === 'string' && ROLES.includes(role);
}

function validateRolesConfig(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'invalid-schema' };
  for (const key of Object.keys(raw)) {
    if (!['version', 'defaultRole', 'users', 'groups'].includes(key)) return { ok: false, error: 'invalid-schema' };
  }
  if (raw.version !== 1) return { ok: false, error: 'invalid-version' };
  const defaultRole = raw.defaultRole === undefined ? 'reader' : raw.defaultRole;
  if (!isValidRole(defaultRole)) return { ok: false, error: 'invalid-default-role' };
  const normalizeMap = (map) => {
    if (map === undefined) return { ok: true, value: {} };
    if (!isPlainObject(map)) return { ok: false, error: 'invalid-map' };
    const keys = Object.keys(map);
    if (keys.length > MAX_ROLE_ENTRIES) return { ok: false, error: 'too-many' };
    const out = {};
    for (const key of keys) {
      if (typeof key !== 'string' || key.length === 0 || key.length > 200 || CONTROL_RE.test(key)) {
        return { ok: false, error: 'invalid-key' };
      }
      if (!isValidRole(map[key])) return { ok: false, error: 'invalid-role' };
      out[key] = map[key];
    }
    return { ok: true, value: out };
  };
  const users = normalizeMap(raw.users);
  if (!users.ok) return users;
  const groups = normalizeMap(raw.groups);
  if (!groups.ok) return groups;
  return { ok: true, config: { version: 1, defaultRole, users: users.value, groups: groups.value } };
}

function loadRolesFile(file) {
  if (typeof file !== 'string' || !file) return { ok: false, error: 'file-missing' };
  const st = lstatOrNull(file);
  if (!st) return { ok: false, error: 'file-missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'unsafe-file' };
  if (st.size > MAX_ROLES_FILE_BYTES) return { ok: false, error: 'too-large' };
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return { ok: false, error: 'unreadable' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  return validateRolesConfig(parsed);
}

function resolveRole({ roles, user, groups = [] } = {}) {
  const cfg = roles && isPlainObject(roles) ? roles : DEFAULT_ROLES;
  let role = isValidRole(cfg.defaultRole) ? cfg.defaultRole : 'reader';
  const better = (candidate) => {
    if (isValidRole(candidate) && ROLE_RANK[candidate] > ROLE_RANK[role]) role = candidate;
  };
  if (typeof user === 'string' && isPlainObject(cfg.users)) {
    if (Object.prototype.hasOwnProperty.call(cfg.users, user)) better(cfg.users[user]);
  }
  if (Array.isArray(groups) && isPlainObject(cfg.groups)) {
    for (const group of groups) {
      if (typeof group === 'string' && Object.prototype.hasOwnProperty.call(cfg.groups, group)) {
        better(cfg.groups[group]);
      }
    }
  }
  return role;
}

function roleCapabilities(role) {
  return Object.keys(CAPABILITY_MIN_ROLE).filter((cap) => hasCapability(role, cap));
}

function hasCapability(role, capability) {
  const need = CAPABILITY_MIN_ROLE[capability];
  if (!need || !isValidRole(role)) return false;
  return ROLE_RANK[role] >= ROLE_RANK[need];
}

// --- JWKS / JWT ---

function validateJwks(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'invalid-schema' };
  if (!Array.isArray(raw.keys) || raw.keys.length === 0 || raw.keys.length > 50) {
    return { ok: false, error: 'invalid-keys' };
  }
  const keys = [];
  const kids = new Set();
  for (const entry of raw.keys) {
    if (!isPlainObject(entry)) return { ok: false, error: 'invalid-key' };
    for (const field of PRIVATE_JWK_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(entry, field)) return { ok: false, error: 'private-key-not-allowed' };
    }
    if (!['RSA', 'EC', 'OKP'].includes(entry.kty)) return { ok: false, error: 'invalid-key' };
    const normalized = {};
    for (const field of PUBLIC_JWK_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(entry, field)) normalized[field] = entry[field];
    }
    if (normalized.kid !== undefined) {
      if (typeof normalized.kid !== 'string' || !normalized.kid || normalized.kid.length > 200 || CONTROL_RE.test(normalized.kid)) {
        return { ok: false, error: 'invalid-key' };
      }
      if (kids.has(normalized.kid)) return { ok: false, error: 'duplicate-kid' };
      kids.add(normalized.kid);
    }
    if (normalized.use !== undefined && normalized.use !== 'sig') return { ok: false, error: 'invalid-key' };
    if (normalized.alg !== undefined) {
      const spec = JWT_ALGS[normalized.alg];
      if (!spec || spec.kty !== normalized.kty) return { ok: false, error: 'invalid-key' };
    }
    try {
      const key = crypto.createPublicKey({ key: normalized, format: 'jwk' });
      if (normalized.kty === 'RSA' && key.asymmetricKeyType !== 'rsa') return { ok: false, error: 'invalid-key' };
      if (normalized.kty === 'EC' && key.asymmetricKeyType !== 'ec') return { ok: false, error: 'invalid-key' };
      if (normalized.kty === 'OKP' && !['ed25519', 'ed448'].includes(key.asymmetricKeyType)) return { ok: false, error: 'invalid-key' };
    } catch {
      return { ok: false, error: 'invalid-key' };
    }
    keys.push(normalized);
  }
  return { ok: true, jwks: { keys } };
}

function loadJwksFile(file) {
  if (typeof file !== 'string' || !file) return { ok: false, error: 'file-missing' };
  const st = lstatOrNull(file);
  if (!st) return { ok: false, error: 'file-missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'unsafe-file' };
  if (st.size > MAX_JWKS_FILE_BYTES) return { ok: false, error: 'too-large' };
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return { ok: false, error: 'unreadable' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  return validateJwks(parsed);
}

function base64UrlDecode(part) {
  if (typeof part !== 'string' || !/^[A-Za-z0-9_-]*$/.test(part)) return null;
  try {
    return Buffer.from(part, 'base64url');
  } catch {
    return null;
  }
}

function parseJsonPart(part) {
  const buf = base64UrlDecode(part);
  if (!buf) return null;
  try {
    const value = JSON.parse(buf.toString('utf8'));
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}

function parseGroupsClaim(value) {
  if (value === undefined || value === null) return [];
  let list;
  if (Array.isArray(value)) list = value;
  else if (typeof value === 'string') list = value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  else return null;
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') return null;
    const text = item.trim();
    if (!text || text.length > 200 || CONTROL_RE.test(text)) return null;
    if (!out.includes(text)) out.push(text);
    if (out.length > MAX_GROUPS) return null;
  }
  return out;
}

function validIdentity(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || CONTROL_RE.test(trimmed) || trimmed.includes(',')) return null;
  return trimmed;
}

function verifyJwt({ token, jwks, issuer = null, audience = null, now = new Date() } = {}) {
  if (typeof token !== 'string' || !token) return { ok: false, error: 'unauthenticated' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, error: 'invalid-jwt' };
  const header = parseJsonPart(parts[0]);
  const payload = parseJsonPart(parts[1]);
  if (!header || !payload) return { ok: false, error: 'invalid-jwt' };
  const spec = typeof header.alg === 'string' ? JWT_ALGS[header.alg] : null;
  if (!spec) return { ok: false, error: 'invalid-jwt' };
  if (header.kid !== undefined && (typeof header.kid !== 'string' || !header.kid || header.kid.length > 200 || CONTROL_RE.test(header.kid))) {
    return { ok: false, error: 'invalid-jwt' };
  }
  const signature = base64UrlDecode(parts[2]);
  if (!signature || signature.length === 0) return { ok: false, error: 'invalid-jwt' };
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const keys = jwks && Array.isArray(jwks.keys) ? jwks.keys : [];
  let candidates;
  if (header.kid !== undefined) {
    candidates = keys.filter((k) => k.kid === header.kid);
  } else {
    candidates = keys.length === 1 ? keys : [];
  }
  if (candidates.length === 0) return { ok: false, error: 'jwt-key-missing' };
  let verified = false;
  for (const jwk of candidates) {
    if (jwk.kty !== spec.kty) continue;
    if (jwk.alg !== undefined && jwk.alg !== header.alg) continue;
    if (jwk.use !== undefined && jwk.use !== 'sig') continue;
    try {
      const keyObject = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      if (spec.hash === null) {
        verified = crypto.verify(null, signingInput, keyObject, signature);
      } else if (spec.dsaEncoding) {
        verified = crypto.verify(spec.hash, signingInput, { key: keyObject, dsaEncoding: spec.dsaEncoding }, signature);
      } else {
        verified = crypto.verify(spec.hash, signingInput, keyObject, signature);
      }
    } catch {
      verified = false;
    }
    if (verified) break;
  }
  if (!verified) return { ok: false, error: 'invalid-jwt' };

  const nowSec = toSeconds(now);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return { ok: false, error: 'invalid-jwt' };
  if (nowSec >= payload.exp) return { ok: false, error: 'jwt-expired' };
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) return { ok: false, error: 'invalid-jwt' };
    if (nowSec < payload.nbf) return { ok: false, error: 'jwt-not-yet-valid' };
  }
  if (issuer !== null && issuer !== undefined) {
    if (payload.iss !== issuer) return { ok: false, error: 'jwt-issuer' };
  }
  if (audience !== null && audience !== undefined) {
    const aud = payload.aud;
    const okAud = typeof aud === 'string' ? aud === audience : Array.isArray(aud) && aud.includes(audience);
    if (!okAud) return { ok: false, error: 'jwt-audience' };
  }
  const user = validIdentity(payload.email) || validIdentity(payload.preferred_username) || validIdentity(payload.sub);
  if (!user) return { ok: false, error: 'invalid-jwt' };
  const groups = parseGroupsClaim(payload.groups);
  if (groups === null) return { ok: false, error: 'invalid-jwt' };
  return { ok: true, user, groups, mode: 'jwt' };
}

function headerFirst(req, name) {
  if (!req || !req.headers) return '';
  const value = req.headers[name];
  if (Array.isArray(value)) {
    if (value.length !== 1) return '';
    return typeof value[0] === 'string' ? value[0] : '';
  }
  return typeof value === 'string' ? value : '';
}

function authenticateRequest({
  req,
  remoteAddress,
  trustedProxies = DEFAULT_TRUSTED_PROXIES,
  jwks = null,
  jwtIssuer = null,
  jwtAudience = null,
  now = new Date(),
} = {}) {
  const parsedProxies = Array.isArray(trustedProxies) && trustedProxies.every((p) => p && typeof p === 'object')
    ? trustedProxies
    : parseTrustedProxies(trustedProxies).cidrs;
  if (!isTrustedProxyAddress(remoteAddress, parsedProxies || [])) {
    return { ok: false, error: 'unauthenticated' };
  }
  if (jwks) {
    const auth = headerFirst(req, 'authorization');
    const m = /^Bearer\s+(\S+)$/i.exec(auth);
    if (!m) return { ok: false, error: 'unauthenticated' };
    return verifyJwt({ token: m[1], jwks, issuer: jwtIssuer, audience: jwtAudience, now });
  }
  const rawUser = headerFirst(req, 'x-forwarded-user') || headerFirst(req, 'x-auth-request-user');
  const user = validIdentity(rawUser);
  if (!user) return { ok: false, error: 'unauthenticated' };
  const rawGroups = headerFirst(req, 'x-forwarded-groups') || headerFirst(req, 'x-auth-request-groups');
  const groups = parseGroupsClaim(rawGroups);
  if (groups === null) return { ok: false, error: 'unauthenticated' };
  return { ok: true, user, groups, mode: 'headers' };
}

module.exports = {
  ROLES,
  ROLE_RANK,
  CAPABILITY_MIN_ROLE,
  DEFAULT_ROLES,
  DEFAULT_TRUSTED_PROXIES,
  JWT_ALGS,
  parseIp,
  parseIpv4,
  parseIpv6,
  parseCidr,
  parseTrustedProxies,
  ipInCidr,
  isTrustedProxyAddress,
  isLoopbackAddress,
  isValidRole,
  validateRolesConfig,
  loadRolesFile,
  resolveRole,
  roleCapabilities,
  hasCapability,
  validateJwks,
  loadJwksFile,
  verifyJwt,
  authenticateRequest,
};
