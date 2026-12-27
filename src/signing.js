'use strict';
// wisehub — Ed25519 imza: hub.lock.json + katalog özeti (hub.signatures.json).
// Sıfır bağımlılık, Node >= 22. Özel anahtar asla yazdırılmaz; yalnız yerel güvenilen açık anahtarlarla doğrulanır.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { fingerprintSkillDir } = require('./versioning.js');
const { t } = require('./messages.js');

const SIGNATURE_VERSION = 1;
const SIGNATURE_ALGORITHM = 'ed25519';
const SIGNATURES_FILE = 'hub.signatures.json';
const SIGNATURE_NAMES = ['catalog-summary', 'hub.lock.json'];
const MAX_SIGNATURE_FILE_BYTES = 64 * 1024;
const MAX_KEY_FILE_BYTES = 16 * 1024;
const MAX_TRUSTED_BYTES = 64 * 1024;
const MAX_TRUSTED_KEYS = 50;
const KEY_ID_RE = /^ed25519:[0-9a-f]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toIsoDate(now) {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function isIsoDateString(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
}

function signaturePayload(name, sha256) {
  return Buffer.from(`wisehub-signature-v1\n${name}\n${sha256}\n`, 'utf8');
}

function keyIdFor(publicKeyObject) {
  const der = publicKeyObject.export({ type: 'spki', format: 'der' });
  return `ed25519:${crypto.createHash('sha256').update(der).digest('hex').slice(0, 16)}`;
}

function parsePublicKey(pem) {
  if (typeof pem !== 'string' || !pem.trim() || pem.length > MAX_KEY_FILE_BYTES) return null;
  try {
    const key = crypto.createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') return null;
    const publicKey = key.export({ type: 'spki', format: 'pem' });
    return { key, keyId: keyIdFor(key), publicKey };
  } catch {
    return null;
  }
}

function parsePrivateKey(pem) {
  if (typeof pem !== 'string' || !pem.trim() || pem.length > MAX_KEY_FILE_BYTES) return null;
  try {
    const privateKey = crypto.createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== 'ed25519') return null;
    const publicKeyObject = crypto.createPublicKey(privateKey);
    const publicKey = publicKeyObject.export({ type: 'spki', format: 'pem' });
    return {
      privateKey,
      publicKeyObject,
      publicKey,
      keyId: keyIdFor(publicKeyObject),
    };
  } catch {
    return null;
  }
}

function listRegularFiles(dir, ext) {
  const st = typeof dir === 'string' ? lstatOrNull(dir) : null;
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    if (!entry.name.endsWith(ext)) continue;
    const full = path.join(dir, entry.name);
    const fst = lstatOrNull(full);
    if (!fst || fst.isSymbolicLink() || !fst.isFile()) continue;
    out.push({ name: entry.name.slice(0, -ext.length), full });
  }
  return out.sort((a, b) => compareStrings(a.name, b.name));
}

function listSkillDirsSafe(dir) {
  const st = typeof dir === 'string' ? lstatOrNull(dir) : null;
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    const dst = lstatOrNull(full);
    if (!dst || dst.isSymbolicLink() || !dst.isDirectory()) continue;
    out.push({ name: entry.name, full });
  }
  return out.sort((a, b) => compareStrings(a.name, b.name));
}

function fileDigest(file) {
  const st = lstatOrNull(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return 'unreadable';
  try {
    return sha256Hex(fs.readFileSync(file));
  } catch {
    return 'unreadable';
  }
}

// Katalog özeti: skills, agents, mcp, setups, profiles ve (varsa) hooks. hooks/ doğrudan kod çalıştıran tek hub
// içeriği olduğundan imzaya dahildir; hooks yoksa anahtar atlanır (eski imzalarla bayt bayt aynı özet).
function buildCatalogSummary({ resolved = resolveConfig() } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const skills = listSkillDirsSafe(paths.skillsDir)
    .map((entry) => ({ name: entry.name, sha256: fingerprintSkillDir(entry.full) }));
  const agents = listRegularFiles(paths.agentsDir, '.md')
    .map((entry) => ({ name: entry.name, sha256: fileDigest(entry.full) }));
  const mcp = listRegularFiles(paths.mcpDir, '.json')
    .map((entry) => ({ name: entry.name, sha256: fileDigest(entry.full) }));
  const setups = listRegularFiles(paths.setupsDir, '.json')
    .map((entry) => ({ name: entry.name, sha256: fileDigest(entry.full) }));
  const profiles = listRegularFiles(paths.profilesDir, '.json')
    .map((entry) => ({ name: entry.name, sha256: fileDigest(entry.full) }));
  const hooks = listRegularFiles(paths.hooksDir, '.json')
    .map((entry) => ({ name: entry.name, sha256: fileDigest(entry.full) }));

  let metadata = { present: false, sha256: null };
  if (typeof paths.catalogFile === 'string' && paths.catalogFile) {
    const st = lstatOrNull(paths.catalogFile);
    if (st) {
      metadata = { present: true, sha256: (!st.isSymbolicLink() && st.isFile()) ? fileDigest(paths.catalogFile) : null };
    }
  }
  const items = { skills, agents, mcp, setups, profiles };
  if (hooks.length > 0) items.hooks = hooks;
  return {
    version: 1,
    metadata,
    items,
  };
}

function catalogSummaryDigest(summary) {
  return sha256Hex(Buffer.from(JSON.stringify(summary), 'utf8'));
}

function summaryCounts(summary) {
  const items = summary && summary.items ? summary.items : {};
  return {
    skills: Array.isArray(items.skills) ? items.skills.length : 0,
    agents: Array.isArray(items.agents) ? items.agents.length : 0,
    mcp: Array.isArray(items.mcp) ? items.mcp.length : 0,
    setups: Array.isArray(items.setups) ? items.setups.length : 0,
    profiles: Array.isArray(items.profiles) ? items.profiles.length : 0,
    hooks: Array.isArray(items.hooks) ? items.hooks.length : 0,
  };
}

function readPublicKeyFile(file) {
  if (typeof file !== 'string' || !file) return { ok: false, error: 'key-file-missing' };
  const st = lstatOrNull(file);
  if (!st) return { ok: false, error: 'key-file-missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'key-file-unsafe' };
  if (st.size > MAX_KEY_FILE_BYTES) return { ok: false, error: 'key-file-too-large' };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: 'key-file-unreadable' };
  }
  const parsed = parsePublicKey(text);
  if (!parsed) return { ok: false, error: 'key-invalid' };
  return { ok: true, keyId: parsed.keyId, publicKey: parsed.publicKey, keyObject: parsed.key };
}

function trustedKeysPath(resolved) {
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.trustedKeysFile === 'string' && paths.trustedKeysFile) return paths.trustedKeysFile;
  if (typeof paths.home === 'string' && paths.home) return path.join(paths.home, '.wise-skill-hub', 'trusted-keys.json');
  return null;
}

function normalizeTrustedStore(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'invalid-schema' };
  for (const key of Object.keys(raw)) {
    if (key !== 'version' && key !== 'keys') return { ok: false, error: 'invalid-schema' };
  }
  if (raw.version !== 1) return { ok: false, error: 'invalid-version' };
  if (!Array.isArray(raw.keys) || raw.keys.length > MAX_TRUSTED_KEYS) return { ok: false, error: 'invalid-keys' };
  const keys = [];
  const seen = new Set();
  for (const entry of raw.keys) {
    if (!isPlainObject(entry)) return { ok: false, error: 'invalid-key' };
    for (const key of Object.keys(entry)) {
      if (!['id', 'publicKey', 'addedAt'].includes(key)) return { ok: false, error: 'invalid-key' };
    }
    if (typeof entry.id !== 'string' || !KEY_ID_RE.test(entry.id)) return { ok: false, error: 'invalid-key' };
    if (!isIsoDateString(entry.addedAt)) return { ok: false, error: 'invalid-key' };
    const parsed = parsePublicKey(entry.publicKey);
    if (!parsed || parsed.keyId !== entry.id) return { ok: false, error: 'invalid-key' };
    if (seen.has(entry.id)) return { ok: false, error: 'duplicate-key' };
    seen.add(entry.id);
    keys.push({ id: parsed.keyId, publicKey: parsed.publicKey, addedAt: entry.addedAt });
  }
  return { ok: true, keys };
}

function loadTrustedKeys({ resolved } = {}) {
  const file = trustedKeysPath(resolved);
  if (!file) return { ok: true, status: 'missing', error: null, keys: [] };
  const st = lstatOrNull(file);
  if (!st) return { ok: true, status: 'missing', error: null, keys: [] };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, status: 'unsafe', error: 'unsafe-file', keys: [] };
  if (st.size > MAX_TRUSTED_BYTES) return { ok: false, status: 'invalid', error: 'too-large', keys: [] };
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return { ok: false, status: 'invalid', error: 'unreadable', keys: [] };
  }
  if (buf.length > MAX_TRUSTED_BYTES) return { ok: false, status: 'invalid', error: 'too-large', keys: [] };
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, status: 'invalid', error: 'invalid-json', keys: [] };
  }
  const normalized = normalizeTrustedStore(parsed);
  if (!normalized.ok) return { ok: false, status: 'invalid', error: normalized.error, keys: [] };
  return { ok: true, status: 'ok', error: null, keys: normalized.keys };
}

function saveTrustedKeys({ resolved, keys }) {
  const normalized = normalizeTrustedStore({ version: 1, keys });
  if (!normalized.ok) return { ok: false, error: 'invalid-queue' };
  const content = JSON.stringify({ version: 1, keys: normalized.keys }, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_TRUSTED_BYTES) return { ok: false, error: 'too-large' };
  const file = trustedKeysPath(resolved);
  if (!file) return { ok: false, error: 'write-failed' };
  const dir = path.dirname(file);
  const dirStat = lstatOrNull(dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) return { ok: false, error: 'unsafe-file' };
  if (!dirStat) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return { ok: false, error: 'write-failed' }; }
  }
  const dirAfter = lstatOrNull(dir);
  if (!dirAfter || dirAfter.isSymbolicLink() || !dirAfter.isDirectory()) return { ok: false, error: 'unsafe-file' };
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) return { ok: false, error: 'unsafe-file' };
  let backup = null;
  try {
    if (st) {
      let existing = null;
      try { existing = fs.readFileSync(file, 'utf8'); } catch { existing = null; }
      if (existing === content) return { ok: true, unchanged: true, backup: null };
      const backupBase = resolved && resolved.paths ? resolved.paths.backupDir : null;
      if (typeof backupBase === 'string' && backupBase) {
        for (const p of [backupBase, path.join(backupBase, 'registry')]) {
          const b = lstatOrNull(p);
          if (b && (b.isSymbolicLink() || !b.isDirectory())) return { ok: false, error: 'unsafe-file' };
        }
        const backupDir = path.join(backupBase, 'registry');
        fs.mkdirSync(backupDir, { recursive: true });
        const bd = lstatOrNull(backupDir);
        if (!bd || bd.isSymbolicLink() || !bd.isDirectory()) return { ok: false, error: 'unsafe-file' };
        const backupTarget = path.join(backupDir, 'trusted-keys.json');
        const bst = lstatOrNull(backupTarget);
        if (bst && (bst.isSymbolicLink() || !bst.isFile())) return { ok: false, error: 'unsafe-file' };
        fs.copyFileSync(file, backupTarget);
        backup = backupTarget;
      }
    }
    fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  } catch {
    return { ok: false, error: 'write-failed' };
  }
  return { ok: true, unchanged: false, backup };
}

function ensureKeysDir(dir) {
  const parent = path.dirname(dir);
  for (const p of [parent, dir]) {
    const st = lstatOrNull(p);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return { ok: false, error: 'key-unsafe' };
  }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return { ok: false, error: 'key-write-failed' };
  }
  for (const p of [parent, dir]) {
    const st = lstatOrNull(p);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return { ok: false, error: 'key-unsafe' };
  }
  return { ok: true };
}

function generateSigningKey({ resolved = resolveConfig(), now = new Date() } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const keyFile = paths.signingKeyFile;
  const pubFile = paths.signingPublicKeyFile;
  if (typeof keyFile !== 'string' || !keyFile || typeof pubFile !== 'string' || !pubFile) {
    return { ok: false, error: 'key-write-failed' };
  }
  const store = loadTrustedKeys({ resolved });
  if (!store.ok) {
    return { ok: false, error: store.status === 'unsafe' ? 'trusted-keys-unsafe' : 'trusted-keys-invalid' };
  }
  for (const p of [keyFile, pubFile]) {
    const st = lstatOrNull(p);
    if (st) return { ok: false, error: 'key-exists' };
  }
  const dirCheck = ensureKeysDir(path.dirname(keyFile));
  if (!dirCheck.ok) return dirCheck;
  let generated;
  try {
    generated = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
  } catch {
    return { ok: false, error: 'key-generation-failed' };
  }
  const parsedPrivate = parsePrivateKey(generated.privateKey);
  if (!parsedPrivate) return { ok: false, error: 'key-generation-failed' };
  try {
    fs.writeFileSync(keyFile, generated.privateKey, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.writeFileSync(pubFile, parsedPrivate.publicKey, { encoding: 'utf8', mode: 0o644, flag: 'wx' });
  } catch {
    try { fs.unlinkSync(keyFile); } catch { /* ignore */ }
    try { fs.unlinkSync(pubFile); } catch { /* ignore */ }
    return { ok: false, error: 'key-write-failed' };
  }
  const addedAt = toIsoDate(now);
  const nextKeys = [...store.keys, { id: parsedPrivate.keyId, publicKey: parsedPrivate.publicKey, addedAt }];
  const saved = saveTrustedKeys({ resolved, keys: nextKeys });
  if (!saved.ok) {
    return { ok: false, error: saved.error === 'write-failed' || saved.error === 'unsafe-file' ? 'trusted-keys-save-failed' : saved.error };
  }
  return {
    ok: true,
    algorithm: SIGNATURE_ALGORITHM,
    keyId: parsedPrivate.keyId,
    privateKeyFile: keyFile,
    publicKeyFile: pubFile,
    trusted: true,
    backup: saved.backup || null,
  };
}

function loadSigningPrivateKey({ resolved } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const keyFile = paths.signingKeyFile;
  if (typeof keyFile !== 'string' || !keyFile) return { ok: false, error: 'key-missing' };
  const st = lstatOrNull(keyFile);
  if (!st) return { ok: false, error: 'key-missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'key-unsafe' };
  if (st.size > MAX_KEY_FILE_BYTES) return { ok: false, error: 'key-invalid' };
  let text;
  try {
    text = fs.readFileSync(keyFile, 'utf8');
  } catch {
    return { ok: false, error: 'key-invalid' };
  }
  const parsed = parsePrivateKey(text);
  if (!parsed) return { ok: false, error: 'key-invalid' };
  return { ok: true, ...parsed };
}

function validateEnvelope(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'invalid-schema' };
  for (const key of Object.keys(raw)) {
    if (!['version', 'algorithm', 'keyId', 'publicKey', 'signatures', 'signedAt'].includes(key)) {
      return { ok: false, error: 'invalid-schema' };
    }
  }
  if (raw.version !== SIGNATURE_VERSION) return { ok: false, error: 'invalid-version' };
  if (raw.algorithm !== SIGNATURE_ALGORITHM) return { ok: false, error: 'invalid-algorithm' };
  if (typeof raw.keyId !== 'string' || !KEY_ID_RE.test(raw.keyId)) return { ok: false, error: 'invalid-schema' };
  const pub = parsePublicKey(raw.publicKey);
  if (!pub || pub.keyId !== raw.keyId) return { ok: false, error: 'invalid-key' };
  if (!isIsoDateString(raw.signedAt)) return { ok: false, error: 'invalid-schema' };
  if (!isPlainObject(raw.signatures)) return { ok: false, error: 'invalid-schema' };
  const sigNames = Object.keys(raw.signatures);
  for (const name of sigNames) {
    if (!SIGNATURE_NAMES.includes(name)) return { ok: false, error: 'invalid-schema' };
  }
  if (!Object.prototype.hasOwnProperty.call(raw.signatures, 'catalog-summary')) {
    return { ok: false, error: 'invalid-schema' };
  }
  const signatures = {};
  for (const name of sigNames) {
    const entry = raw.signatures[name];
    if (!isPlainObject(entry)) return { ok: false, error: 'invalid-schema' };
    for (const key of Object.keys(entry)) {
      if (key !== 'sha256' && key !== 'signature') return { ok: false, error: 'invalid-schema' };
    }
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) return { ok: false, error: 'invalid-schema' };
    if (typeof entry.signature !== 'string' || entry.signature.length > 256 || !BASE64_RE.test(entry.signature)) {
      return { ok: false, error: 'invalid-schema' };
    }
    const sigBuf = Buffer.from(entry.signature, 'base64');
    if (sigBuf.length !== 64) return { ok: false, error: 'invalid-schema' };
    signatures[name] = { sha256: entry.sha256, signature: entry.signature };
  }
  return {
    ok: true,
    envelope: {
      version: SIGNATURE_VERSION,
      algorithm: SIGNATURE_ALGORITHM,
      keyId: raw.keyId,
      publicKey: pub.publicKey,
      signatures,
      signedAt: raw.signedAt,
    },
  };
}

function readSignaturesFile({ resolved } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const file = typeof paths.signaturesFile === 'string' && paths.signaturesFile
    ? paths.signaturesFile
    : (paths.hubRoot ? path.join(paths.hubRoot, SIGNATURES_FILE) : null);
  if (!file) return { ok: true, exists: false, value: null, error: null };
  const st = lstatOrNull(file);
  if (!st) return { ok: true, exists: false, value: null, error: null };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, exists: true, value: null, error: 'unsafe-file' };
  if (st.size > MAX_SIGNATURE_FILE_BYTES) return { ok: false, exists: true, value: null, error: 'too-large' };
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return { ok: false, exists: true, value: null, error: 'unreadable' };
  }
  if (buf.length > MAX_SIGNATURE_FILE_BYTES) return { ok: false, exists: true, value: null, error: 'too-large' };
  let raw;
  try {
    raw = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, exists: true, value: null, error: 'invalid-json' };
  }
  const validated = validateEnvelope(raw);
  if (!validated.ok) return { ok: false, exists: true, value: null, error: validated.error };
  return { ok: true, exists: true, value: validated.envelope, error: null };
}

function verifyPayloadSignature(name, sha256, signatureB64, publicKeyObject) {
  try {
    const sig = Buffer.from(signatureB64, 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, signaturePayload(name, sha256), publicKeyObject, sig);
  } catch {
    return false;
  }
}

function signPayload(privateKey, name, sha256) {
  return crypto.sign(null, signaturePayload(name, sha256), privateKey).toString('base64');
}

function signHubArtifacts({ resolved = resolveConfig(), apply = false, now = new Date() } = {}) {
  const key = loadSigningPrivateKey({ resolved });
  if (!key.ok) return { ok: false, error: key.error };
  const summary = buildCatalogSummary({ resolved });
  const summarySha = catalogSummaryDigest(summary);
  const paths = (resolved && resolved.paths) || {};
  let lock = { present: false, sha256: null };
  if (typeof paths.hubLockFile === 'string' && paths.hubLockFile) {
    const st = lstatOrNull(paths.hubLockFile);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'lock-unsafe' };
      let buf;
      try {
        buf = fs.readFileSync(paths.hubLockFile);
      } catch {
        return { ok: false, error: 'lock-unreadable' };
      }
      lock = { present: true, sha256: sha256Hex(buf) };
    }
  }
  const signatures = {
    'catalog-summary': {
      sha256: summarySha,
      signature: signPayload(key.privateKey, 'catalog-summary', summarySha),
    },
  };
  if (lock.present) {
    signatures['hub.lock.json'] = {
      sha256: lock.sha256,
      signature: signPayload(key.privateKey, 'hub.lock.json', lock.sha256),
    };
  }
  const envelope = {
    version: SIGNATURE_VERSION,
    algorithm: SIGNATURE_ALGORITHM,
    keyId: key.keyId,
    publicKey: key.publicKey,
    signatures,
    signedAt: toIsoDate(now),
  };
  const result = {
    ok: true,
    applied: false,
    algorithm: SIGNATURE_ALGORITHM,
    keyId: key.keyId,
    signaturesFile: SIGNATURES_FILE,
    summary: { version: summary.version, sha256: summarySha, items: summaryCounts(summary) },
    lock: { present: lock.present, sha256: lock.sha256 },
    backup: null,
  };
  if (!apply) return result;

  const file = typeof paths.signaturesFile === 'string' && paths.signaturesFile
    ? paths.signaturesFile
    : path.join(paths.hubRoot, SIGNATURES_FILE);
  const dir = path.dirname(file);
  const dirStat = lstatOrNull(dir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return { ok: false, error: 'unsafe-target' };
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) return { ok: false, error: 'unsafe-target' };
  const content = JSON.stringify(envelope, null, 2) + '\n';
  let backup = null;
  try {
    if (st) {
      let existing = null;
      try { existing = fs.readFileSync(file, 'utf8'); } catch { existing = null; }
      if (existing === content) {
        return { ...result, applied: true, backup: null };
      }
      const backupBase = paths.backupDir;
      if (typeof backupBase === 'string' && backupBase) {
        for (const p of [backupBase, path.join(backupBase, 'hub')]) {
          const b = lstatOrNull(p);
          if (b && (b.isSymbolicLink() || !b.isDirectory())) return { ok: false, error: 'unsafe-target' };
        }
        const backupDir = path.join(backupBase, 'hub');
        fs.mkdirSync(backupDir, { recursive: true });
        const bd = lstatOrNull(backupDir);
        if (!bd || bd.isSymbolicLink() || !bd.isDirectory()) return { ok: false, error: 'unsafe-target' };
        const backupTarget = path.join(backupDir, SIGNATURES_FILE);
        const bst = lstatOrNull(backupTarget);
        if (bst && (bst.isSymbolicLink() || !bst.isFile())) return { ok: false, error: 'unsafe-target' };
        fs.copyFileSync(file, backupTarget);
        backup = backupTarget;
      }
    }
    fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o644 });
  } catch {
    return { ok: false, error: 'write-failed' };
  }
  return { ...result, applied: true, backup };
}

function verifyHubSignatures({ resolved = resolveConfig(), keyFile = null } = {}) {
  const errors = [];
  const pushError = (code) => { if (!errors.includes(code)) errors.push(code); };
  const read = readSignaturesFile({ resolved });
  if (!read.exists) {
    pushError('signature-missing');
    return { ok: false, algorithm: null, keyId: null, trusted: false, signaturesFile: SIGNATURES_FILE, checks: null, errors };
  }
  if (!read.ok) {
    if (read.error === 'unsafe-file') pushError('signature-unsafe');
    else if (read.error === 'invalid-json' || read.error === 'unreadable' || read.error === 'too-large') pushError('signature-invalid');
    else pushError('signature-invalid');
    return { ok: false, algorithm: null, keyId: null, trusted: false, signaturesFile: SIGNATURES_FILE, checks: null, errors };
  }
  const envelope = read.value;

  let trustedKey = null;
  let trustedEntry = null;
  if (keyFile !== null && keyFile !== undefined) {
    const keyRead = readPublicKeyFile(keyFile);
    if (!keyRead.ok) {
      pushError(keyRead.error === 'key-file-unsafe' || keyRead.error === 'key-file-too-large' || keyRead.error === 'key-file-unreadable'
        ? 'key-invalid'
        : (keyRead.error === 'key-file-missing' ? 'key-missing' : 'key-invalid'));
    } else {
      trustedEntry = { id: keyRead.keyId, publicKey: keyRead.publicKey };
      trustedKey = keyRead.keyObject;
    }
  } else {
    const store = loadTrustedKeys({ resolved });
    if (!store.ok) {
      pushError(store.status === 'unsafe' ? 'trusted-keys-unsafe' : 'trusted-keys-invalid');
    } else if (store.keys.length === 0) {
      pushError('no-trusted-keys');
    } else {
      const found = store.keys.find((k) => k.id === envelope.keyId) || null;
      if (found) {
        const parsed = parsePublicKey(found.publicKey);
        if (parsed) {
          trustedEntry = { id: parsed.keyId, publicKey: parsed.publicKey };
          trustedKey = parsed.key;
        }
      }
    }
  }
  if (!trustedKey) {
    if (!errors.includes('no-trusted-keys') && !errors.includes('trusted-keys-invalid')
      && !errors.includes('trusted-keys-unsafe') && !errors.includes('key-invalid') && !errors.includes('key-missing')) {
      pushError('untrusted-key');
    }
  } else if (trustedEntry && trustedEntry.id !== envelope.keyId) {
    pushError('untrusted-key');
    trustedKey = null;
  }

  const summary = buildCatalogSummary({ resolved });
  const summarySha = catalogSummaryDigest(summary);
  const summarySig = envelope.signatures['catalog-summary'];
  const summaryExpected = summarySig.sha256;
  const summaryDigestMatch = summarySha === summaryExpected;
  if (!summaryDigestMatch) pushError('summary-mismatch');
  let summarySigValid = false;
  if (trustedKey) {
    summarySigValid = verifyPayloadSignature('catalog-summary', summaryExpected, summarySig.signature, trustedKey);
    if (!summarySigValid) pushError('signature-invalid');
  }
  const catalogOk = summaryDigestMatch && summarySigValid;

  const paths = (resolved && resolved.paths) || {};
  const lockFile = paths.hubLockFile;
  const lockSt = typeof lockFile === 'string' && lockFile ? lstatOrNull(lockFile) : null;
  let lockPresent = false;
  let lockSha = null;
  if (lockSt) {
    if (lockSt.isSymbolicLink() || !lockSt.isFile()) {
      pushError('lock-unsafe');
      lockPresent = true;
    } else {
      lockPresent = true;
      try {
        lockSha = sha256Hex(fs.readFileSync(lockFile));
      } catch {
        pushError('lock-invalid');
        lockSha = null;
      }
    }
  }
  const lockSig = envelope.signatures['hub.lock.json'] || null;
  let lockOk = false;
  let lockSigValid = false;
  let lockDigestMatch = false;
  if (lockSig) {
    if (!lockPresent) {
      pushError('lock-missing');
    } else if (lockSha !== null) {
      lockDigestMatch = lockSha === lockSig.sha256;
      if (!lockDigestMatch) pushError('lock-mismatch');
      if (trustedKey) {
        lockSigValid = verifyPayloadSignature('hub.lock.json', lockSig.sha256, lockSig.signature, trustedKey);
        if (!lockSigValid) pushError('signature-invalid');
      }
      lockOk = lockDigestMatch && lockSigValid;
    }
  } else if (lockPresent) {
    pushError('lock-signature-missing');
  } else {
    lockOk = true;
  }

  return {
    ok: errors.length === 0,
    algorithm: envelope.algorithm,
    keyId: envelope.keyId,
    trusted: !!trustedKey,
    signaturesFile: SIGNATURES_FILE,
    checks: {
      catalogSummary: {
        ok: catalogOk,
        sha256: summarySha,
        expectedSha256: summaryExpected,
        signatureValid: summarySigValid,
      },
      lock: {
        ok: lockOk,
        present: lockPresent,
        sha256: lockSha,
        expectedSha256: lockSig ? lockSig.sha256 : null,
        digestMatch: lockSig ? lockDigestMatch : true,
        signatureValid: lockSig ? lockSigValid : true,
      },
    },
    errors,
  };
}

function cmdRegistryKeygen({ resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = generateSigningKey({ resolved, now });
  if (!res.ok) {
    if (res.error === 'key-exists') errorLog(t(lang, 'registry.keygen.exists'));
    else errorLog(t(lang, 'registry.keygen.failed', { error: res.error }));
    return 1;
  }
  if (json) {
    log(JSON.stringify(res, null, 2));
  } else {
    log(t(lang, 'registry.keygen.done', {
      keyId: res.keyId,
      privateKeyFile: res.privateKeyFile,
      publicKeyFile: res.publicKeyFile,
    }));
    if (res.backup) log(t(lang, 'registry.sign.backupLine', { backup: res.backup }));
  }
  return 0;
}

function cmdRegistryTrustKey({ file, apply = false, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const read = readPublicKeyFile(file);
  if (!read.ok) {
    errorLog(t(lang, 'registry.trust.failed', { error: read.error }));
    return 1;
  }
  const store = loadTrustedKeys({ resolved });
  if (!store.ok) {
    errorLog(t(lang, 'registry.trust.failed', { error: store.status === 'unsafe' ? 'trusted-keys-unsafe' : 'trusted-keys-invalid' }));
    return 1;
  }
  const existing = store.keys.some((k) => k.id === read.keyId);
  if (existing) {
    const res = {
      ok: true, applied: !!apply, algorithm: SIGNATURE_ALGORITHM, keyId: read.keyId,
      trusted: true, existing: true, backup: null,
    };
    if (json) log(JSON.stringify(res, null, 2));
    else log(t(lang, 'registry.trust.exists', { keyId: read.keyId }));
    return 0;
  }
  if (!apply) {
    if (json) {
      log(JSON.stringify({
        ok: true, applied: false, algorithm: SIGNATURE_ALGORITHM, keyId: read.keyId,
        trusted: false, existing: false, backup: null,
      }, null, 2));
    } else {
      log(t(lang, 'registry.trust.preview', { file: String(file) }));
    }
    return 0;
  }
  const nextKeys = [...store.keys, { id: read.keyId, publicKey: read.publicKey, addedAt: toIsoDate(now) }];
  const saved = saveTrustedKeys({ resolved, keys: nextKeys });
  if (!saved.ok) {
    errorLog(t(lang, 'registry.trust.failed', { error: saved.error }));
    return 1;
  }
  const res = {
    ok: true, applied: true, algorithm: SIGNATURE_ALGORITHM, keyId: read.keyId,
    trusted: true, existing: false, backup: saved.backup || null,
  };
  if (json) log(JSON.stringify(res, null, 2));
  else {
    log(t(lang, 'registry.trust.added', { keyId: read.keyId, file: String(file) }));
    if (res.backup) log(t(lang, 'registry.sign.backupLine', { backup: res.backup }));
  }
  return 0;
}

function cmdRegistrySign({ apply = false, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = signHubArtifacts({ resolved, apply, now });
  if (!res.ok) {
    errorLog(t(lang, 'registry.sign.failed', { error: res.error }));
    return 1;
  }
  if (json) log(JSON.stringify(res, null, 2));
  else {
    const itemsLine = t(lang, 'registry.sign.itemsLine', res.summary.items);
    if (!apply) {
      log(t(lang, 'registry.sign.previewLine', {
        summarySha: res.summary.sha256,
        lock: res.lock.present ? `, hub.lock.json (${res.lock.sha256.slice(0, 12)}…)` : '',
        keyId: res.keyId,
      }));
      log(itemsLine);
      log(t(lang, 'registry.sign.preview'));
    } else {
      log(t(lang, 'registry.sign.done', { signaturesFile: res.signaturesFile, keyId: res.keyId }));
      log(itemsLine);
      if (res.backup) log(t(lang, 'registry.sign.backupLine', { backup: res.backup }));
    }
  }
  return 0;
}

function cmdRegistryVerifySignature({ resolved = resolveConfig(), keyFile = null, json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = verifyHubSignatures({ resolved, keyFile });
  if (json) log(JSON.stringify(res, null, 2));
  else if (res.ok) {
    log(t(lang, 'registry.verify.ok', { keyId: res.keyId, summarySha: res.checks.catalogSummary.sha256 }));
  } else {
    errorLog(t(lang, 'registry.verify.failed', { errors: res.errors.join(', ') }));
  }
  return res.ok ? 0 : 1;
}

module.exports = {
  SIGNATURE_VERSION,
  SIGNATURE_ALGORITHM,
  SIGNATURES_FILE,
  SIGNATURE_NAMES,
  buildCatalogSummary,
  catalogSummaryDigest,
  summaryCounts,
  parsePublicKey,
  loadTrustedKeys,
  saveTrustedKeys,
  generateSigningKey,
  loadSigningPrivateKey,
  validateEnvelope,
  readSignaturesFile,
  signHubArtifacts,
  verifyHubSignatures,
  cmdRegistryKeygen,
  cmdRegistryTrustKey,
  cmdRegistrySign,
  cmdRegistryVerifySignature,
};
