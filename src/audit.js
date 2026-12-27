'use strict';
// wisehub — yerel registry denetim günlüğü (JSONL).
// Sıfır bağımlılık, Node >= 22. Token/Authorization/gövde/IP gibi veriler asla yazılmaz.
// Yalnız secure: symlink/regular olmayan hedefe yazmaz. Boyut sınırında ekleme durdurulmaz;
// dosya döndürülür (registry-audit.jsonl → .1.jsonl, .2.jsonl, .3.jsonl; en fazla AUDIT_KEEP_ROTATED yedek).
// Her satır bir hash zinciri taşır (prev + hash): değişiklik/farklı satır silme kanıtı verir.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_AUDIT_BYTES = 512 * 1024;
const MAX_AUDIT_READ_BYTES = 2 * 1024 * 1024;
const MAX_AUDIT_ENTRY_BYTES = 8 * 1024;
const AUDIT_LIMIT_DEFAULT = 50;
const AUDIT_LIMIT_MAX = 200;
const AUDIT_KEEP_ROTATED = 3;
const ALLOWED_ENTRY_FIELDS = ['ts', 'event', 'type', 'name', 'file', 'status', 'outcome', 'backup', 'id', 'count'];
// Yalnız okurken: açıkça yazılmış actor ile zincir alanları (prev/hash) geri okunur.
// Girdi temizleme actor'ı yalnız opts.actor ile kabul eder; prev/hash yazıcı tarafından üretilir.
const READ_ENTRY_FIELDS = [...ALLOWED_ENTRY_FIELDS, 'actor', 'prev', 'hash'];
const ACTOR_MAX_LENGTH = 200;
const ACTOR_CONTROL_RE = /[\x00-\x1f\x7f]/;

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

// registry-audit.jsonl → registry-audit.1.jsonl (döndürülmüş yedekler)
function rotatedPath(file, index) {
  const ext = path.extname(file);
  const base = ext ? file.slice(0, file.length - ext.length) : file;
  return `${base}.${index}${ext}`;
}

function rotatedFiles(file) {
  // En eski → en yeni
  const out = [];
  for (let i = AUDIT_KEEP_ROTATED; i >= 1; i -= 1) out.push(rotatedPath(file, i));
  return out;
}

function sanitizeEntry(entry, { keepActor = false } = {}) {
  const out = {};
  if (!isPlainObject(entry)) return out;
  const fields = keepActor ? READ_ENTRY_FIELDS : ALLOWED_ENTRY_FIELDS;
  for (const field of fields) {
    if (entry[field] === undefined) continue;
    const value = entry[field];
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[field] = value;
    }
  }
  return out;
}

// Kimlik yalnız açıkça istendiğinde (auditActor) yazılır; tek satır, sınırlı, kontrol karakteri yok.
function normalizeActor(actor) {
  if (typeof actor !== 'string') return null;
  const trimmed = actor.trim();
  if (!trimmed || trimmed.length > ACTOR_MAX_LENGTH || ACTOR_CONTROL_RE.test(trimmed)) return null;
  return trimmed;
}

function auditHash(prev, line) {
  return crypto.createHash('sha256').update(`${prev || ''}\n${line}`, 'utf8').digest('hex');
}

// Zincirli satır üretir. Gövde = alanlar (+ actor); hash = sha256(prev + '\n' + JSON.stringify(gövde)).
// Yazılan satır: { ...gövde, prev, hash }.
function chainLine(safe, prev, actor) {
  const body = { ...safe };
  if (actor !== null) body.actor = actor;
  const canonical = JSON.stringify(body);
  const hash = auditHash(prev || null, canonical);
  const record = { ...body, prev: prev || null, hash };
  return { line: `${JSON.stringify(record)}\n`, prev: prev || null, hash };
}

function readChainHead(file) {
  const st = lstatOrNull(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const text = lines[i].trim();
    if (!text) continue;
    try {
      const parsed = JSON.parse(text);
      if (isPlainObject(parsed) && typeof parsed.hash === 'string' && parsed.hash) return parsed.hash;
    } catch { /* bozuk satır: devam */ }
    return null;
  }
  return null;
}

function rotateAudit(file) {
  // .2 → .3, .1 → .2, mevcut → .1. En eskisi (varsa) düşer.
  const oldest = rotatedPath(file, AUDIT_KEEP_ROTATED);
  try { if (lstatOrNull(oldest)) fs.unlinkSync(oldest); } catch { /* yoksay */ }
  for (let i = AUDIT_KEEP_ROTATED - 1; i >= 1; i -= 1) {
    const from = rotatedPath(file, i);
    const to = rotatedPath(file, i + 1);
    if (!lstatOrNull(from)) continue;
    try { fs.renameSync(from, to); } catch { /* döndürme başarısızsa mevcut dosya korunur */ }
  }
  try { fs.renameSync(file, rotatedPath(file, 1)); } catch { /* korunur */ }
}

function ensureAuditDir(dir) {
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
  return !!dirAfter && !dirAfter.isSymbolicLink() && dirAfter.isDirectory();
}

/**
 * Denetim satırı ekler. Sonuç: true (yazıldı) | false (yazılmadı).
 * opts.actor: açıkça verilen kimlik (yalnız proxy modunda, çağıran "audit actor" açık demişse).
 * opts.state: değiştirilebilir nesne; rotated=true ile döner (çağıran raporlar).
 */
function appendAuditEntry({ resolved, entry, actor = null, state = null } = {}) {
  const file = auditFilePath(resolved);
  if (!file) return false;
  const safe = sanitizeEntry(entry);
  if (typeof safe.ts !== 'string' || !safe.ts || typeof safe.event !== 'string' || !safe.event) return false;
  // Geçersiz kimlik verilmişse satır yine yazılır, kimlik yazılmaz.
  const safeActor = actor === null || actor === undefined ? null : normalizeActor(actor);
  let chained;
  try {
    chained = chainLine(safe, null, safeActor);
  } catch {
    return false;
  }
  const lineBytes = Buffer.byteLength(chained.line, 'utf8');
  if (lineBytes > MAX_AUDIT_ENTRY_BYTES) return false;

  const dir = path.dirname(file);
  if (!ensureAuditDir(dir)) return false;

  for (const target of [file, ...rotatedFiles(file)]) {
    const rst = lstatOrNull(target);
    if (rst && (rst.isSymbolicLink() || !rst.isFile())) return false;
  }

  const st = lstatOrNull(file);
  let rotated = false;
  if (st && st.size + lineBytes > MAX_AUDIT_BYTES) {
    // Sınır dolmuş: döndür, sonra boş dosyaya yaz. Kayıp satır yok; zincir döndürülen dosyanın son hash'iyle sürer.
    try {
      rotateAudit(file);
      rotated = true;
    } catch {
      return false;
    }
  }
  // Zincir, döndürme sonrası bile devam eder (prev = az önce döndürülen dosyanın son hash'i).
  const prev = rotated ? readChainHead(rotatedPath(file, 1)) : readChainHead(file);
  try {
    chained = chainLine(safe, prev, safeActor);
  } catch {
    return false;
  }
  try {
    fs.appendFileSync(file, chained.line, { encoding: 'utf8', mode: 0o600 });
    if (state) state.rotated = rotated;
    return true;
  } catch {
    return false;
  }
}

// --- Doğrulama ---

function verifyLine(parsed, expectedPrev, index) {
  const { hash, prev, ...body } = parsed;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, line: index, reason: 'missing-hash' };
  }
  if (prev !== expectedPrev) {
    return { ok: false, line: index, reason: expectedPrev === null && prev === undefined ? 'missing-prev' : 'prev-mismatch' };
  }
  if (auditHash(prev || null, JSON.stringify(body)) !== hash) {
    return { ok: false, line: index, reason: 'hash-mismatch' };
  }
  return { ok: true };
}

/**
 * Hash zincirini doğrular. İlk kırık halkayı raporlar.
 * Sonuç: { ok, lines, verified, broken: { file, line, reason }|null, legacy, anchored, status }
 *  - legacy: hash'i olmayan (eski format) satır sayısı; bunlar atlanır, zincir yeniden başlar.
 *  - anchored: ilk zincirli satırın prev'i döndürülmüş/drop edilmiş bir dosyaya işaret ediyorsa true;
 *    o halka doğrulanamaz (kaynak dosya yok), kalan zincir doğrulanır.
 */
function verifyAuditLog({ resolved } = {}) {
  const file = auditFilePath(resolved);
  if (!file) return { ok: true, lines: 0, verified: 0, broken: null, legacy: 0, anchored: false, status: 'missing' };
  const files = [...rotatedFiles(file), file].filter((f) => {
    const st = lstatOrNull(f);
    return !!st && !st.isSymbolicLink() && st.isFile();
  });
  if (!files.length) return { ok: true, lines: 0, verified: 0, broken: null, legacy: 0, anchored: false, status: 'missing' };
  let expectedPrev = null;
  let started = false;
  let anchored = false;
  let lines = 0;
  let verified = 0;
  let legacy = 0;
  for (const f of files) {
    let raw;
    try {
      raw = fs.readFileSync(f, 'utf8');
    } catch {
      return { ok: false, lines, verified, broken: { file: f, line: 0, reason: 'unreadable' }, legacy, anchored, status: 'invalid' };
    }
    const rows = raw.split(/\r?\n/);
    for (let i = 0; i < rows.length; i += 1) {
      const text = rows[i].trim();
      if (!text) continue;
      lines += 1;
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, lines, verified, broken: { file: f, line: i + 1, reason: 'invalid-json' }, legacy, anchored, status: 'invalid' };
      }
      if (!isPlainObject(parsed)) {
        return { ok: false, lines, verified, broken: { file: f, line: i + 1, reason: 'invalid-json' }, legacy, anchored, status: 'invalid' };
      }
      if (parsed.hash === undefined && parsed.prev === undefined) {
        // Eski format: hash ve prev yok. Zincir burada yeniden başlar (prev = null).
        legacy += 1;
        expectedPrev = null;
        started = true;
        continue;
      }
      if (!started) {
        // İlk kullanılabilir zincirli satır: prev'i daha eski (artık olmayan) dosyaya işaret edebilir.
        // O halka doğrulanamaz; yalnız kendi hash'i doğrulanır, kalan zincir tam doğrulanır.
        if (typeof parsed.prev === 'string' && /^[0-9a-f]{64}$/.test(parsed.prev)) {
          anchored = true;
          expectedPrev = parsed.prev;
        }
        started = true;
      }
      const check = verifyLine(parsed, expectedPrev, i + 1);
      if (!check.ok) return { ok: false, lines, verified, broken: { file: f, line: check.line, reason: check.reason }, legacy, anchored, status: 'invalid' };
      expectedPrev = parsed.hash;
      verified += 1;
    }
  }
  return { ok: true, lines, verified, broken: null, legacy, anchored, status: 'ok' };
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

// Mevcut + döndürülmüş dosyalar hakkında durum: boyut, döndürme sayısı, sınır.
function auditState({ resolved } = {}) {
  const file = auditFilePath(resolved);
  if (!file) return { exists: false, size: 0, maxBytes: MAX_AUDIT_BYTES, rotated: 0, capped: false, files: [] };
  const files = [];
  let size = 0;
  const cur = lstatOrNull(file);
  if (cur && !cur.isSymbolicLink() && cur.isFile()) {
    size += cur.size;
    files.push(file);
  }
  let rotated = 0;
  for (let i = 1; i <= AUDIT_KEEP_ROTATED; i += 1) {
    const st = lstatOrNull(rotatedPath(file, i));
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    rotated += 1;
    size += st.size;
    files.push(rotatedPath(file, i));
  }
  return {
    exists: files.length > 0,
    size,
    maxBytes: MAX_AUDIT_BYTES,
    rotated,
    capped: false,
    keepRotated: AUDIT_KEEP_ROTATED,
    files,
  };
}

function readAuditLog({ resolved, limit = AUDIT_LIMIT_DEFAULT } = {}) {
  const file = auditFilePath(resolved);
  const parsedLimit = parseAuditLimit(limit);
  const max = parsedLimit.ok ? parsedLimit.value : AUDIT_LIMIT_DEFAULT;
  const state = auditState({ resolved });
  if (!state.exists) return { entries: [], total: 0, limit: max, rotated: 0, capped: false };
  const entries = [];
  // En eski döndürülmüş → mevcut: kronolojik sıra korunur. Okuma sınırı dosya başınadır.
  const ordered = [...rotatedFiles(file), file];
  for (const f of ordered) {
    const st = lstatOrNull(f);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    if (st.size > MAX_AUDIT_READ_BYTES) {
      return { entries: [], total: 0, limit: max, error: 'too-large', rotated: state.rotated, capped: false };
    }
    let raw;
    try {
      raw = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isPlainObject(parsed)) continue;
      entries.push(sanitizeEntry(parsed, { keepActor: true }));
    }
  }
  return {
    entries: entries.slice(-max),
    total: entries.length,
    limit: max,
    rotated: state.rotated,
    capped: false,
  };
}

module.exports = {
  MAX_AUDIT_BYTES,
  AUDIT_LIMIT_DEFAULT,
  AUDIT_LIMIT_MAX,
  AUDIT_KEEP_ROTATED,
  parseAuditLimit,
  appendAuditEntry,
  readAuditLog,
  verifyAuditLog,
  auditState,
  rotatedPath,
};
