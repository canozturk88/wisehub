'use strict';
// wise-skill-hub — yerel registry denetim günlüğü (JSONL).
// Sıfır bağımlılık, Node >= 22. Token/Authorization/gövde/IP gibi veriler asla yazılmaz.
// Yalnız secure: symlink/regular olmayan hedefe yazmaz; boyut sınırını aşınca ekleme yapmaz.
const fs = require('fs');
const path = require('path');

const MAX_AUDIT_BYTES = 512 * 1024;
const MAX_AUDIT_READ_BYTES = 2 * 1024 * 1024;
const MAX_AUDIT_ENTRY_BYTES = 8 * 1024;
const AUDIT_LIMIT_DEFAULT = 50;
const AUDIT_LIMIT_MAX = 200;
const ALLOWED_ENTRY_FIELDS = ['ts', 'event', 'type', 'name', 'file', 'status', 'outcome', 'backup', 'id'];

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function auditFilePath(resolved) {
  const p = resolved && resolved.paths && resolved.paths.auditLogFile;
  return typeof p === 'string' && p ? p : null;
}

function sanitizeEntry(entry) {
  const out = {};
  if (!isPlainObject(entry)) return out;
  for (const field of ALLOWED_ENTRY_FIELDS) {
    if (entry[field] === undefined) continue;
    const value = entry[field];
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[field] = value;
    }
  }
  return out;
}

function appendAuditEntry({ resolved, entry } = {}) {
  const file = auditFilePath(resolved);
  if (!file) return false;
  const safe = sanitizeEntry(entry);
  if (typeof safe.ts !== 'string' || !safe.ts || typeof safe.event !== 'string' || !safe.event) return false;
  let line;
  try {
    line = JSON.stringify(safe) + '\n';
  } catch {
    return false;
  }
  const lineBytes = Buffer.byteLength(line, 'utf8');
  if (lineBytes > MAX_AUDIT_ENTRY_BYTES) return false;

  const dir = path.dirname(file);
  const dirStat = lstatOrNull(dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) return false;
  if (!dirStat) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return false;
    }
  }
  const dirAfter = lstatOrNull(dir);
  if (!dirAfter || dirAfter.isSymbolicLink() || !dirAfter.isDirectory()) return false;

  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) return false;
  if (st && st.size + lineBytes > MAX_AUDIT_BYTES) return false;
  try {
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function parseAuditLimit(raw, defaultValue = AUDIT_LIMIT_DEFAULT) {
  if (raw === undefined || raw === null) return { ok: true, value: defaultValue };
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > AUDIT_LIMIT_MAX) return { ok: false };
    return { ok: true, value: raw };
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return { ok: false };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > AUDIT_LIMIT_MAX) return { ok: false };
  return { ok: true, value };
}

function readAuditLog({ resolved, limit = AUDIT_LIMIT_DEFAULT } = {}) {
  const file = auditFilePath(resolved);
  const parsedLimit = parseAuditLimit(limit);
  const max = parsedLimit.ok ? parsedLimit.value : AUDIT_LIMIT_DEFAULT;
  if (!file) return { entries: [], total: 0, limit: max };
  const st = lstatOrNull(file);
  if (!st) return { entries: [], total: 0, limit: max };
  if (st.isSymbolicLink() || !st.isFile()) return { entries: [], total: 0, limit: max };
  if (st.size > MAX_AUDIT_READ_BYTES) return { entries: [], total: 0, limit: max, error: 'too-large' };
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { entries: [], total: 0, limit: max };
  }
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    entries.push(sanitizeEntry(parsed));
  }
  return {
    entries: entries.slice(-max),
    total: entries.length,
    limit: max,
  };
}

module.exports = {
  MAX_AUDIT_BYTES,
  AUDIT_LIMIT_DEFAULT,
  AUDIT_LIMIT_MAX,
  parseAuditLimit,
  appendAuditEntry,
  readAuditLog,
};
