'use strict';
// wisehub — hub kökü catalog.json metadata yükleyici/doğrulayıcı.
// Sıfır bağımlılık, Node >= 22. Yalnız düzenli, symlink olmayan dosyayı okur; ham içerik/secret asla raporlanmaz.
const fs = require('fs');
const path = require('path');
const { isValidName } = require('./setups.js');
const { SECURITY_PATTERNS, FINDING_CODES } = require('./security.js');

const CATALOG_META_VERSION = 1;
const CATALOG_META_FILE = 'catalog.json';
const ITEM_TYPES = ['skills', 'agents', 'mcp', 'setups', 'profiles'];
const CATALOG_STATUSES = ['approved', 'draft', 'deprecated', 'quarantined'];
const DEFAULT_STATUS = 'approved';
const MAX_CATALOG_BYTES = 256 * 1024;
const MAX_CATALOG_ITEMS = 5000;
const MAX_KEY_LENGTH = 200;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
// Öğe başına kabul edilebilecek en fazla bulgu kodu (`acceptedFindings`).
const MAX_ACCEPTED_FINDINGS = 20;
const KNOWN_FINDING_CODES = new Set(Array.isArray(FINDING_CODES) ? FINDING_CODES : SECURITY_PATTERNS.map((p) => p.code));

const SINGLE_LINE_LIMITS = {
  owner: 80,
  team: 80,
  collection: 120,
  source: 300,
  sourceVersion: 60,
  reviewedBy: 80,
  replacement: 120,
};
const MULTILINE_LIMITS = {
  notes: 2000,
  changelog: 4000,
};
const ALLOWED_FIELDS = [
  'owner', 'team', 'collection', 'source', 'sourceVersion', 'status', 'tags', 'notes', 'changelog', 'replacement', 'reviewedBy', 'updatedAt',
  // Bilinçli kabul edilmiş güvenlik bulgusu kodları (ör. "security.remote-code-exec"): tarama bunları saymaz.
  'acceptedFindings',
];

const CONTROL_SINGLE_RE = /[\x00-\x1f\x7f]/;
const CONTROL_MULTI_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const HARDCODED_SECRET_PATTERN = SECURITY_PATTERNS.find((p) => p.code === 'security.hardcoded-secret');
const HARDCODED_SECRET_RE = HARDCODED_SECRET_PATTERN ? HARDCODED_SECRET_PATTERN.regex : null;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function containsSecretString(value) {
  if (!HARDCODED_SECRET_RE) return false;
  if (typeof value === 'string') return HARDCODED_SECRET_RE.test(value);
  if (Array.isArray(value)) return value.some(containsSecretString);
  if (isPlainObject(value)) return Object.values(value).some(containsSecretString);
  return false;
}

function normalizeSingleLine(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  if (CONTROL_SINGLE_RE.test(trimmed)) return null;
  return trimmed;
}

function normalizeMultiline(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  if (CONTROL_MULTI_RE.test(trimmed)) return null;
  return trimmed;
}

function normalizeTags(value) {
  if (!Array.isArray(value) || value.length > MAX_TAGS) return null;
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return null;
    const tag = raw.trim().toLowerCase();
    if (!tag || tag.length > MAX_TAG_LENGTH || CONTROL_SINGLE_RE.test(tag)) return null;
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function normalizeUpdatedAt(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed) && !ISO_DATETIME_RE.test(trimmed)) return null;
  if (Number.isNaN(Date.parse(trimmed))) return null;
  return trimmed;
}

function invalid(error) {
  return { ok: false, error };
}

// Kabul edilmiş bulgu kodları: bilinen kodlardan oluşan dizgi dizisi; yinelenenler atlanır, sıralı döner.
function normalizeAcceptedFindings(value) {
  if (!Array.isArray(value) || value.length > MAX_ACCEPTED_FINDINGS) return null;
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !KNOWN_FINDING_CODES.has(raw)) return null;
    if (!out.includes(raw)) out.push(raw);
  }
  return out.sort();
}

function validateEntry(raw) {
  if (!isPlainObject(raw)) return invalid('invalid-entry');
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_FIELDS.includes(key)) return invalid('unknown-field');
  }
  const out = {};
  for (const [field, max] of Object.entries(SINGLE_LINE_LIMITS)) {
    if (raw[field] === undefined) continue;
    const normalized = normalizeSingleLine(raw[field], max);
    if (normalized === null) return invalid('invalid-field');
    out[field] = normalized;
  }
  for (const [field, max] of Object.entries(MULTILINE_LIMITS)) {
    if (raw[field] === undefined) continue;
    const normalized = normalizeMultiline(raw[field], max);
    if (normalized === null) return invalid('invalid-field');
    out[field] = normalized;
  }
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string' || !CATALOG_STATUSES.includes(raw.status)) return invalid('invalid-field');
    out.status = raw.status;
  }
  if (raw.tags !== undefined) {
    const tags = normalizeTags(raw.tags);
    if (tags === null) return invalid('invalid-field');
    out.tags = tags;
  }
  if (raw.updatedAt !== undefined) {
    const updatedAt = normalizeUpdatedAt(raw.updatedAt);
    if (updatedAt === null) return invalid('invalid-field');
    out.updatedAt = updatedAt;
  }
  if (raw.acceptedFindings !== undefined) {
    const accepted = normalizeAcceptedFindings(raw.acceptedFindings);
    if (accepted === null) return invalid('invalid-field');
    if (accepted.length) out.acceptedFindings = accepted;
  }
  return { ok: true, meta: out };
}

function validateCatalogMetadata(raw) {
  if (!isPlainObject(raw)) return invalid('invalid-schema');
  for (const key of Object.keys(raw)) {
    if (key !== 'version' && key !== 'items') return invalid('invalid-schema');
  }
  if (raw.version !== CATALOG_META_VERSION) return invalid('invalid-version');
  if (!isPlainObject(raw.items)) return invalid('invalid-items');
  if (containsSecretString(raw.items)) return invalid('secret-detected');
  const keys = Object.keys(raw.items);
  if (keys.length > MAX_CATALOG_ITEMS) return invalid('invalid-schema');
  const items = {};
  for (const key of keys) {
    if (key.length === 0 || key.length > MAX_KEY_LENGTH) return invalid('invalid-key');
    const slash = key.indexOf('/');
    if (slash <= 0 || key.indexOf('/', slash + 1) !== -1) return invalid('invalid-key');
    const type = key.slice(0, slash);
    const name = key.slice(slash + 1);
    if (!ITEM_TYPES.includes(type) || !isValidName(name)) return invalid('invalid-key');
    const entry = validateEntry(raw.items[key]);
    if (!entry.ok) return entry;
    items[key] = entry.meta;
  }
  return { ok: true, meta: { version: CATALOG_META_VERSION, items } };
}

function emptyResult(status, error = null) {
  return { file: CATALOG_META_FILE, status, error, items: {}, count: 0 };
}

function loadCatalogMetadata({ resolved } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const hubRoot = typeof paths.hubRoot === 'string' ? paths.hubRoot : '';
  const file = typeof paths.catalogFile === 'string' && paths.catalogFile
    ? paths.catalogFile
    : (hubRoot ? path.join(hubRoot, CATALOG_META_FILE) : null);
  if (!file) return emptyResult('missing');
  const st = lstatOrNull(file);
  if (!st) return emptyResult('missing');
  if (st.isSymbolicLink() || !st.isFile()) return emptyResult('unsafe', 'unsafe-file');
  if (st.size > MAX_CATALOG_BYTES) return emptyResult('invalid', 'too-large');
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return emptyResult('invalid', 'unreadable');
  }
  if (buf.length > MAX_CATALOG_BYTES) return emptyResult('invalid', 'too-large');
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return emptyResult('invalid', 'invalid-json');
  }
  const validated = validateCatalogMetadata(parsed);
  if (!validated.ok) return emptyResult('invalid', validated.error);
  return {
    file: CATALOG_META_FILE,
    status: 'ok',
    error: null,
    items: validated.meta.items,
    count: Object.keys(validated.meta.items).length,
  };
}

module.exports = {
  CATALOG_META_VERSION,
  CATALOG_META_FILE,
  ITEM_TYPES,
  CATALOG_STATUSES,
  DEFAULT_STATUS,
  MAX_CATALOG_BYTES,
  MAX_ACCEPTED_FINDINGS,
  validateCatalogMetadata,
  loadCatalogMetadata,
};
