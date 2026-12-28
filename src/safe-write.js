'use strict';
// wisehub — güvenli yazma primitives: atomik yazma, ezmeyen yedek, geri alma günlüğü, yedek temizleme.
// Sıfır bağımlılık, Node >= 22. Yalnız yerel dosya sistemi; ağ yok, alt süreç yok.
//
//   writeFileAtomic(file, data)                  aynı dizinde geçici dosya + rename (yarım dosya yok)
//   backupFile / backupTree                      yedeğin üzerine yazmaz: a.json → a.1.json → a.2.json
//   appendJournal / readJournal / undoEntry      her işlem bir günlük satırı; `backup undo` geri alır
//   listBackupDirs / pruneBackups                ~/wise-skill-hub-backup-<YYYY-MM-DD> temizliği
//
// Kural: ilk yedek her zaman eklisiz adda durur (o günkü en eski durum), sonraki yedekler sayı eki alır.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const JOURNAL_FILE = 'journal.jsonl';
const JOURNAL_MAX_BYTES = 512 * 1024;
const JOURNAL_MAX_FILES = 3;
const BACKUP_PREFIX = 'wise-skill-hub-backup-';
const MAX_BACKUP_SLOTS = 999;
const DEFAULT_KEEP_DAYS = 14;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isRealDir(dir) {
  const st = lstatOrNull(dir);
  return !!st && !st.isSymbolicLink() && st.isDirectory();
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* uyku başarısızsa beklemeden devam */ }
}

// Özyinelemeli silmede geçici olarak yeniden denenen hata kodları (Windows: dizin kısa süreliğine meşgul).
const TRANSIENT_RM_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

/**
 * Özyinelemeli silme; geçici hatalarda tüm işlemi kısa artan beklemeyle yeniden dener.
 * Windows'ta az önce okunan/yazılan bir dizin 10–30 ms "meşgul" kalabilir (virüs taraması, dizinleyici).
 * Node'un yerleşik maxRetries ayarı bu dizin EBUSY'lerini kapsamıyor (300 iterasyonluk ölçüm:
 * yerleşik ayarlarla 25–40 hata, bu sarmalayıcıyla 0). Varsayılan en kötü toplam bekleme ~280 ms.
 * Kalıcı hatalar (ENOTDIR, EACCES, ...) ve deneme sayısı dolunca orijinal hata fırlatılır.
 */
function removeTree(target, { retries = 7, baseDelayMs = 10 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fs.rmSync(target, { recursive: true, force: true });
    } catch (err) {
      if (attempt >= retries || !TRANSIENT_RM_CODES.has(err && err.code)) throw err;
      sleepSync(baseDelayMs * (attempt + 1));
    }
  }
}

function unsafeError(code, target) {
  const err = new Error(`${code}: ${target || ''}`.trim());
  err.code = 'EUNSAFE';
  err.reason = code;
  return err;
}

/** Üst dizinleri oluştur; symlink/normal olmayan dizin görürse reddeder. */
function ensureDir(dir) {
  const st = lstatOrNull(dir);
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) throw unsafeError('unsafe-dir', dir);
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function filesIdentical(a, b, statA) {
  try {
    const sa = statA || lstatOrNull(a);
    const sb = lstatOrNull(b);
    if (!sa || !sb || !sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false;
    if (sa.size === 0) return true;
    return sha256File(a) === sha256File(b);
  } catch {
    return false;
  }
}

/**
 * Atomik yazma: hedefin yanında geçici dosyaya yazar, sonra rename ile yerleştirir.
 * Var olan dosyanın modu korunur. Hedef symlink ise reddeder (yazım symlink'i izlemez).
 * Windows'ta kısa süreli kilitler (EPERM/EACCES/EBUSY) için birkaç kez yeniden dener.
 */
function writeFileAtomic(file, data, {
  encoding = 'utf8', mode, retries = 5, retryDelayMs = 40, allowDirect = false,
} = {}) {
  if (typeof file !== 'string' || !file) throw unsafeError('missing-file', file);
  const dir = path.dirname(file);
  ensureDir(dir);
  const existing = lstatOrNull(file);
  if (existing && existing.isSymbolicLink()) throw unsafeError('unsafe-file', file);
  let fileMode = mode;
  if (fileMode === undefined && existing && existing.isFile()) fileMode = existing.mode & 0o777;
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, data, { encoding, mode: fileMode });
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        break;
      } catch (err) {
        const transient = err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY');
        if (transient && attempt < retries) {
          sleepSync(retryDelayMs);
          continue;
        }
        if (allowDirect) {
          // Çağıran açıkça izin verdiyse eski (atomik olmayan) yola düş.
          fs.writeFileSync(file, data, { encoding, mode: fileMode });
          break;
        }
        throw err;
      }
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* geçici dosya yok */ }
    throw err;
  }
  return { file, mode: fileMode };
}

/** JSON'u atomik ve deterministik yazar (2 boşluk girinti + satır sonu). */
function writeJsonAtomic(file, value, options = {}) {
  return writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

// name.ext → index 0: name.ext, n: name.n.ext ; uzantısızsa name → name.n
function withSlot(name, index) {
  if (index === 0) return name;
  const ext = path.extname(name);
  if (ext && ext !== name) return `${name.slice(0, name.length - ext.length)}.${index}${ext}`;
  return `${name}.${index}`;
}

function joinSegments(segments) {
  return path.join(...segments.map((s) => String(s)));
}

/**
 * Yedek hedefi planlar. Aynı hedefte yedek varsa:
 *  - dosya ve içerik aynıysa mevcut yedek kullanılır (yeniden kopyalanmaz),
 *  - değilse sayı ekli ilk boş yuva seçilir (asla üzerine yazılmaz).
 */
function planBackupTarget({ backupDir, segments, original = null }) {
  const list = Array.isArray(segments) ? segments : [segments];
  if (!list.length) throw unsafeError('missing-segments', backupDir);
  const last = String(list[list.length - 1]);
  for (let index = 0; index <= MAX_BACKUP_SLOTS; index += 1) {
    const candidate = path.join(backupDir, ...list.slice(0, -1).map((s) => String(s)), withSlot(last, index));
    const st = lstatOrNull(candidate);
    if (!st) return { file: candidate, index, exists: false, identical: false };
    if (original && st.isFile() && filesIdentical(original, candidate, st)) {
      return { file: candidate, index, exists: true, identical: true };
    }
  }
  return { file: path.join(backupDir, joinSegments([...list.slice(0, -1), withSlot(last, MAX_BACKUP_SLOTS)])), index: MAX_BACKUP_SLOTS, exists: true, identical: false, overflow: true };
}

/** Tek dosyayı yedekler. Sonuç: { backup, status: copied|identical|missing|unsafe }. */
function backupFile(original, { backupDir, segments } = {}) {
  if (typeof backupDir !== 'string' || !backupDir) throw unsafeError('missing-backup-dir', original);
  const st = lstatOrNull(original);
  if (!st) return { backup: null, status: 'missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { backup: null, status: 'unsafe' };
  const plan = planBackupTarget({ backupDir, segments, original });
  if (plan.identical) return { backup: plan.file, status: 'identical' };
  if (plan.overflow) return { backup: null, status: 'unsafe' };
  ensureDir(path.dirname(plan.file));
  fs.copyFileSync(original, plan.file);
  return { backup: plan.file, status: 'copied', index: plan.index };
}

/** Dizini (symlink'leri symlink olarak koruyarak) yedekler. Sonuç: { backup, status: copied|missing|unsafe }. */
function backupTree(original, { backupDir, segments } = {}) {
  if (typeof backupDir !== 'string' || !backupDir) throw unsafeError('missing-backup-dir', original);
  const st = lstatOrNull(original);
  if (!st) return { backup: null, status: 'missing' };
  if (st.isSymbolicLink() || !st.isDirectory()) return { backup: null, status: 'unsafe' };
  const plan = planBackupTarget({ backupDir, segments });
  if (plan.exists) return { backup: null, status: 'unsafe' };
  ensureDir(path.dirname(plan.file));
  copyTree(original, plan.file);
  return { backup: plan.file, status: 'copied', index: plan.index };
}

const NON_ASCII = /[^\x00-\x7F]/;

// Saf JS özyinelemeli kopya (ASCII dışı yollar için). C++ hızlı yolunun davranışını izler: dizinler ve düzenli
// dosyalar kopyalanır, mevcut hedefin üzerine yazılır; Windows'ta symlink/junction izlenir (içeriği kopyalanır),
// POSIX'te link olarak yeniden kurulur. Kırık link hataya yol açar (sessizce atlanmaz).
function copyTreePlain(src, dest) {
  let st = lstatOrNull(src);
  if (!st) throw unsafeError('copy-source-missing', src);
  if (st.isSymbolicLink()) {
    if (process.platform !== 'win32') {
      if (lstatOrNull(dest)) fs.rmSync(dest, { force: true });
      fs.symlinkSync(fs.readlinkSync(src), dest);
      return;
    }
    st = fs.statSync(src);
  }
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) copyTreePlain(path.join(src, entry), path.join(dest, entry));
    return;
  }
  if (!st.isFile()) throw unsafeError('copy-source-unsupported', src);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.copyFileSync(src, dest);
  } catch (err) {
    // Salt-okunur hedef: hızlı yol (force) önce kaldırır; aynı davranış.
    if (!(err && (err.code === 'EPERM' || err.code === 'EACCES')) || !lstatOrNull(dest)) throw err;
    fs.rmSync(dest, { force: true });
    fs.copyFileSync(src, dest);
  }
}

/**
 * Özyinelemeli dizin kopyası (`fs.cpSync`, recursive). Kaynak ya da hedef ASCII dışı karakter içeriyorsa
 * (Türkçe kullanıcı adı: Çağla, Şehir, …) Node'un C++ hızlı yolu Windows'ta kopyayı BOZUK adlı başka bir klasöre
 * yazar — hata vermeden (1.22.0'da bulundu: `C:\Users\Çağla\…` → `C:\Users\Ã‡aÄŸla\…`); `filter` ile açılan JS yolu
 * da mevcut dosyanın üzerine yazarken aynı yolları beklemediği hatayla reddediyor. Bu yüzden ASCII dışı yol
 * saf JS kopyayla (copyTreePlain) kopyalanır. ASCII yollar hızlı yolu korur.
 */
function copyTree(src, dest, options = {}) {
  const opts = { recursive: true, ...options };
  if (typeof opts.filter === 'function') return fs.cpSync(src, dest, opts);
  if (!NON_ASCII.test(String(src)) && !NON_ASCII.test(String(dest))) return fs.cpSync(src, dest, opts);
  return copyTreePlain(src, dest);
}

// --- Geri alma günlüğü ---

function journalFiles(backupDir) {
  const files = [];
  for (let i = 1; i <= JOURNAL_MAX_FILES; i += 1) files.push(path.join(backupDir, `journal.${i}.jsonl`));
  files.push(path.join(backupDir, JOURNAL_FILE));
  return files;
}

function rotateJournal(backupDir) {
  let last = null;
  for (let i = JOURNAL_MAX_FILES; i >= 1; i -= 1) {
    const from = path.join(backupDir, i === 1 ? JOURNAL_FILE : `journal.${i - 1}.jsonl`);
    const to = path.join(backupDir, `journal.${i}.jsonl`);
    if (!lstatOrNull(from)) continue;
    if (last === null && i === JOURNAL_MAX_FILES) {
      try { fs.unlinkSync(to); } catch { /* eski günlük yok */ }
      last = to;
    }
    try { fs.renameSync(from, to); } catch { /* döndürme başarısızsa mevcut dosya korunur */ }
  }
}

/**
 * Günlüğe bir işlem kaydı ekler.
 * entries: [{ original, backup }]  — yedeklenen yollar (geri alındığında yedek → original)
 * created: [path]                — işlemin yeni oluşturduğu yollar (geri alındığında kaldırılır)
 */
function appendJournal({ backupDir, command, entries = [], created = [], now = new Date(), extra = {} } = {}) {
  if (typeof backupDir !== 'string' || !backupDir) return { ok: false, error: 'missing-backup-dir' };
  const cleanEntries = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && typeof e.original === 'string' && typeof e.backup === 'string')
    .map((e) => ({ original: e.original, backup: e.backup }));
  const cleanCreated = (Array.isArray(created) ? created : []).filter((c) => typeof c === 'string' && c);
  if (!cleanEntries.length && !cleanCreated.length) return { ok: false, error: 'nothing-to-journal' };
  try {
    ensureDir(backupDir);
  } catch (err) {
    return { ok: false, error: err && err.reason ? err.reason : 'unsafe-dir' };
  }
  const when = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const record = {
    ts: when.toISOString(),
    id: crypto.createHash('sha256').update(`${when.getTime()}|${process.pid}|${crypto.randomBytes(8).toString('hex')}`).digest('hex').slice(0, 12),
  };
  record.command = typeof command === 'string' ? command : 'unknown';
  record.entries = cleanEntries;
  record.created = cleanCreated;
  for (const [k, v] of Object.entries(extra || {})) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) record[k] = v;
  }
  let line;
  try {
    line = `${JSON.stringify(record)}\n`;
  } catch {
    return { ok: false, error: 'invalid-record' };
  }
  const file = path.join(backupDir, JOURNAL_FILE);
  try {
    const st = lstatOrNull(file);
    if (st && (st.isSymbolicLink() || !st.isFile())) return { ok: false, error: 'unsafe-file' };
    if (st && st.size + Buffer.byteLength(line, 'utf8') > JOURNAL_MAX_BYTES) rotateJournal(backupDir);
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
    return { ok: true, id: record.id, file };
  } catch {
    return { ok: false, error: 'write-failed' };
  }
}

/** Günlük kayıtlarını en yeniden eskiye döndürür. Sonuç: { ok, entries, truncated }. */
function readJournal({ backupDir, limit = 50 } = {}) {
  if (typeof backupDir !== 'string' || !backupDir || !isRealDir(backupDir)) return { ok: true, entries: [], truncated: false };
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50;
  const out = [];
  let skipped = 0;
  let sawRotation = false;
  const files = journalFiles(backupDir);
  for (const file of files) {
    const st = lstatOrNull(file);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    if (file !== files[files.length - 1]) sawRotation = true;
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const raw = lines[i].trim();
      if (!raw) continue;
      let rec;
      try { rec = JSON.parse(raw); } catch { skipped += 1; continue; }
      if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string') { skipped += 1; continue; }
      out.push(rec);
    }
  }
  out.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  out.reverse();
  const truncated = sawRotation || out.length > max;
  return { ok: true, entries: out.slice(0, max), total: out.length, truncated: !!truncated, invalid: skipped };
}

/** Bir günlük kaydını geri alır. Sonuç: { ok, actions:[{kind,path,backup?}], failed:[{path,error}], applied }. */
function undoEntry({ backupDir, entry, apply = false, log = null } = {}) {
  const actions = [];
  const failed = [];
  const entries = Array.isArray(entry && entry.entries) ? entry.entries : [];
  const created = Array.isArray(entry && entry.created) ? entry.created : [];
  const stashRoot = path.join(backupDir, 'undo-stash', String(entry && entry.id ? entry.id : 'unknown'));
  const report = (m) => { if (typeof log === 'function') log(m); };
  for (const e of [...entries].reverse()) {
    const { original, backup } = e;
    const bs = lstatOrNull(backup);
    if (!bs || bs.isSymbolicLink() || (!bs.isFile() && !bs.isDirectory())) {
      failed.push({ path: original, error: 'backup-missing' });
      continue;
    }
    const os = lstatOrNull(original);
    if (bs.isFile()) {
      if (os && (os.isSymbolicLink() || !os.isFile())) {
        failed.push({ path: original, error: 'unsafe-target' });
        continue;
      }
      actions.push({ kind: 'restore', path: original, backup });
    } else {
      if (os && (os.isSymbolicLink() || !os.isDirectory())) {
        failed.push({ path: original, error: 'unsafe-target' });
        continue;
      }
      actions.push({ kind: 'restore-tree', path: original, backup });
    }
  }
  for (const c of created) {
    const cs = lstatOrNull(c);
    if (!cs) continue;
    if (cs.isSymbolicLink()) {
      failed.push({ path: c, error: 'unsafe-target' });
      continue;
    }
    actions.push({ kind: 'remove', path: c, directory: cs.isDirectory() });
  }
  if (!apply) return { ok: true, applied: false, actions, failed };
  let applied = 0;
  for (const a of actions) {
    try {
      if (a.kind === 'restore') {
        const os = lstatOrNull(a.path);
        if (os) {
          ensureDir(stashRoot);
          fs.copyFileSync(a.path, path.join(stashRoot, path.basename(a.path)));
        }
        ensureDir(path.dirname(a.path));
        fs.copyFileSync(a.backup, a.path);
      } else if (a.kind === 'restore-tree') {
        // Geri alma öncesi mevcut durum saklanır (geri alma da geri alınabilir kalsın).
        ensureDir(path.dirname(a.path));
        if (lstatOrNull(a.path)) {
          ensureDir(stashRoot);
          const existingStash = path.join(stashRoot, path.basename(a.path));
          if (!lstatOrNull(existingStash)) copyTree(a.path, existingStash);
          removeTree(a.path);
        }
        copyTree(a.backup, a.path);
      } else if (a.directory) {
        removeTree(a.path);
      } else {
        fs.rmSync(a.path, { force: true });
      }
      applied += 1;
      report(a.kind === 'restore' ? `  restore ${a.path}` : `  remove ${a.path}`);
    } catch (err) {
      failed.push({ path: a.path, error: (err && err.code) || 'failed' });
    }
  }
  return { ok: failed.length === 0, applied: true, actions, appliedCount: applied, failed, stashRoot };
}

/** Tüm yedek klasörlerini (tarihe göre eski → yeni) listeler; yalnız kesin ad kalıbına uyan gerçek dizinler. */
function listBackupDirs({ homeDir } = {}) {
  if (typeof homeDir !== 'string' || !homeDir || !isRealDir(homeDir)) return [];
  let names;
  try { names = fs.readdirSync(homeDir); } catch { return []; }
  const re = new RegExp(`^${BACKUP_PREFIX}(\\d{4}-\\d{2}-\\d{2})$`);
  const out = [];
  for (const name of names) {
    const m = re.exec(name);
    if (!m) continue;
    const dir = path.join(homeDir, name);
    if (!isRealDir(dir)) continue;
    out.push({ dir, date: m[1] });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

/** keepDays günden eski yedek klasörlerini siler (varsayılan: önizleme). Sonuç: { removed|wouldRemove, kept, keepDays }. */
function pruneBackups({ homeDir, keepDays = DEFAULT_KEEP_DAYS, apply = false, now = new Date() } = {}) {
  const days = Number.isInteger(keepDays) && keepDays >= 0 ? keepDays : DEFAULT_KEEP_DAYS;
  const cutoff = new Date((now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()).getTime() - days * 86400000)
    .toISOString().slice(0, 10);
  const all = listBackupDirs({ homeDir });
  const old = all.filter((d) => d.date < cutoff);
  const removed = [];
  const failed = [];
  if (apply) {
    for (const d of old) {
      try {
        removeTree(d.dir);
        removed.push(d.dir);
      } catch {
        failed.push(d.dir);
      }
    }
  }
  return {
    ok: true,
    applied: !!apply,
    keepDays: days,
    cutoff,
    kept: all.length - old.length,
    wouldRemove: apply ? [] : old.map((d) => d.dir),
    removed,
    failed,
  };
}

module.exports = {
  BACKUP_PREFIX,
  DEFAULT_KEEP_DAYS,
  JOURNAL_FILE,
  removeTree,
  copyTree,
  writeFileAtomic,
  writeJsonAtomic,
  planBackupTarget,
  backupFile,
  backupTree,
  appendJournal,
  readJournal,
  undoEntry,
  listBackupDirs,
  pruneBackups,
};
