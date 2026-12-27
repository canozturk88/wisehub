'use strict';
// wisehub — hub snapshot motoru: create/list/show/diff/verify/restore.
// Sıfır bağımlılık, Node >= 22. Ağ çağrısı yok, süreç başlatılmaz.
// Snapshot'lar hub deposunun dışında, ~/.wise-skill-hub/snapshots/<id>/ altında saklanır.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { t } = require('./messages.js');

const SNAPSHOT_VERSION = 1;
const SNAPSHOT_ROOTS = ['skills', 'agents', 'mcp', 'hooks', 'setups', 'profiles'];
const SNAPSHOT_ROOT_FILES = ['hub.json', '.skill-lock.json', 'hub.lock.json', 'catalog.json', 'hub.signatures.json'];

const ID_RE = /^\d{8}-\d{6}(?:-\d+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const LABEL_MAX = 80;
const LABEL_CONTROL_RE = /[\x00-\x1f\x7f]/;

function snapError(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isNonNegInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isSymlinkPath(p) {
  const st = lstatOrNull(p);
  return !!(st && st.isSymbolicLink());
}

function formatSnapshotId(date) {
  const iso = date.toISOString();
  return iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10) + '-' + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19);
}

function isValidSnapshotId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

// ID sıralaması: önce zaman tabanı, sonra çakışma soneki sayısal (-2 < -10).
function compareSnapshotIds(a, b) {
  const ma = /^(\d{8}-\d{6})(?:-(\d+))?$/.exec(String(a));
  const mb = /^(\d{8}-\d{6})(?:-(\d+))?$/.exec(String(b));
  const baseA = ma ? ma[1] : String(a);
  const baseB = mb ? mb[1] : String(b);
  if (baseA !== baseB) return baseA < baseB ? -1 : 1;
  const seqA = ma && ma[2] ? Number(ma[2]) : 1;
  const seqB = mb && mb[2] ? Number(mb[2]) : 1;
  return seqA - seqB;
}

function validateSnapshotLabel(label) {
  if (label === null || label === undefined) return null;
  if (typeof label !== 'string') {
    throw snapError('EINVALID', 'Invalid snapshot label: must be a string or null');
  }
  const trimmed = label.trim();
  if (trimmed === '') return null;
  if (trimmed.length > LABEL_MAX) {
    throw snapError('EINVALID', `Invalid snapshot label: maximum ${LABEL_MAX} characters`);
  }
  if (LABEL_CONTROL_RE.test(trimmed)) {
    throw snapError('EINVALID', 'Invalid snapshot label: control characters are not allowed');
  }
  return trimmed;
}

// Manifest yolu yalnız kök hub.json / .skill-lock.json veya SNAPSHOT_ROOTS altında güvenli POSIX göreli yoldur.
function isSafeSnapshotPath(p) {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('\0') || p.includes('\\')) return false;
  if (p.startsWith('/')) return false;
  if (SNAPSHOT_ROOT_FILES.includes(p)) return true;
  const parts = p.split('/');
  if (parts.length < 2) return false;
  if (!SNAPSHOT_ROOTS.includes(parts[0])) return false;
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') return false;
    if (seg.startsWith('.')) return false;
  }
  return true;
}

function toPathParts(rel) {
  return rel.split('/');
}

// Hub'daki kapsam dosyalarını toplar: kök dosyalar + SNAPSHOT_ROOTS altında recursive düzenli dosyalar.
// Gizli ('.') adlar (kök dosyalar hariç), symlink/junction'lar ve .git atlanır.
// mode: dosyanın izin bitleri (0755 scripts/run.sh geri yüklemede korunur; Windows'ta yalnız salt-okunur biti anlamlı).
function collectHubFiles(hubRoot) {
  const out = [];

  function addFile(rel, full, st) {
    out.push({ path: rel, full, size: st.size, mode: st.mode & 0o777 });
  }

  for (const name of SNAPSHOT_ROOT_FILES) {
    const full = path.join(hubRoot, name);
    const st = lstatOrNull(full);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    addFile(name, full, st);
  }

  function walk(dir, relParts) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return;
      throw err;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (!name || name.startsWith('.') || name === '.git') continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, name);
      const st = lstatOrNull(full);
      if (!st || st.isSymbolicLink()) continue;
      const nextParts = [...relParts, name];
      if (st.isDirectory()) {
        walk(full, nextParts);
      } else if (st.isFile()) {
        addFile(nextParts.join('/'), full, st);
      }
    }
  }

  for (const root of SNAPSHOT_ROOTS) {
    const rootDir = path.join(hubRoot, root);
    const st = lstatOrNull(rootDir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    walk(rootDir, [root]);
  }

  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

function snapshotDirOf(resolved, id) {
  return path.join(resolved.paths.snapshotsDir, id);
}

function readJsonFileStrict(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw snapError('SNAPSHOT_NOT_FOUND', `Snapshot not found: ${path.basename(path.dirname(file))}`);
    }
    throw snapError('SNAPSHOT_INVALID', `Snapshot manifest unreadable: ${file}`);
  }
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    throw snapError('SNAPSHOT_INVALID', `Snapshot manifest is not a regular file: ${file}`);
  }
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw snapError('SNAPSHOT_INVALID', `Snapshot manifest unreadable: ${file}`);
  }
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw snapError('SNAPSHOT_INVALID', `Snapshot manifest is not valid JSON: ${file}`);
  }
}

function validateManifest(manifest, expectedId) {
  const invalid = (msg) => snapError('SNAPSHOT_INVALID', msg);
  if (!isPlainObject(manifest)) throw invalid('Snapshot manifest must be a JSON object');
  if (manifest.version !== SNAPSHOT_VERSION) throw invalid('Unsupported snapshot manifest version');
  if (typeof manifest.id !== 'string' || !isValidSnapshotId(manifest.id) || manifest.id !== expectedId) {
    throw invalid('Snapshot manifest id mismatch');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw invalid('Snapshot manifest createdAt is invalid');
  }
  if (!(manifest.label === null || typeof manifest.label === 'string')) {
    throw invalid('Snapshot manifest label is invalid');
  }
  const summary = manifest.summary;
  if (!isPlainObject(summary)
    || !isNonNegInt(summary.files) || !isNonNegInt(summary.bytes) || !isNonNegInt(summary.skills)) {
    throw invalid('Snapshot manifest summary is invalid');
  }
  if (!Array.isArray(manifest.files)) throw invalid('Snapshot manifest files must be an array');
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!isPlainObject(entry)) throw invalid('Snapshot manifest file entry is invalid');
    if (!isSafeSnapshotPath(entry.path)) throw invalid(`Unsafe snapshot path: ${String(entry.path)}`);
    if (seen.has(entry.path)) throw invalid(`Duplicate snapshot path: ${entry.path}`);
    seen.add(entry.path);
    if (!isNonNegInt(entry.size)) throw invalid(`Invalid snapshot size for ${entry.path}`);
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) {
      throw invalid(`Invalid snapshot sha256 for ${entry.path}`);
    }
    // Sürüm 1 uzantısı: mode isteğe bağlı (eski manifestlerde yok → geri yüklemede chmod yapılmaz).
    if (entry.mode !== undefined && entry.mode !== null && !(isNonNegInt(entry.mode) && entry.mode <= 0o777)) {
      throw invalid(`Invalid snapshot mode for ${entry.path}`);
    }
  }
  return manifest;
}

function loadManifest(resolved, id) {
  if (!isValidSnapshotId(id)) {
    throw snapError('EINVALID', `Invalid snapshot id: ${String(id)}`);
  }
  const snapshotsDir = resolved.paths.snapshotsDir;
  const rootStat = lstatOrNull(snapshotsDir);
  if (!rootStat) throw snapError('SNAPSHOT_NOT_FOUND', `Snapshot not found: ${id}`);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw snapError('SNAPSHOT_INVALID', 'Snapshots directory is not a real directory');
  }
  const snapDir = snapshotDirOf(resolved, id);
  const dirStat = lstatOrNull(snapDir);
  if (!dirStat) throw snapError('SNAPSHOT_NOT_FOUND', `Snapshot not found: ${id}`);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw snapError('SNAPSHOT_INVALID', `Snapshot directory is not a real directory: ${id}`);
  }
  const manifestPath = path.join(snapDir, 'manifest.json');
  const manifest = readJsonFileStrict(manifestPath);
  return validateManifest(manifest, id);
}

function verifyManifest(snapDir, manifest) {
  const contentDir = path.join(snapDir, 'content');
  const problems = [];
  const contentStat = lstatOrNull(contentDir);
  const contentSafe = !!(contentStat && !contentStat.isSymbolicLink() && contentStat.isDirectory());
  for (const entry of manifest.files) {
    if (!contentSafe) {
      problems.push({ path: entry.path, reason: 'missing' });
      continue;
    }
    const parts = toPathParts(entry.path);
    let unsafe = false;
    for (let i = 0; i < parts.length - 1; i++) {
      const cur = path.join(contentDir, ...parts.slice(0, i + 1));
      const cst = lstatOrNull(cur);
      if (!cst || cst.isSymbolicLink() || !cst.isDirectory()) {
        unsafe = true;
        break;
      }
    }
    if (unsafe) {
      problems.push({ path: entry.path, reason: 'missing' });
      continue;
    }
    const file = path.join(contentDir, ...parts);
    const st = lstatOrNull(file);
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      problems.push({ path: entry.path, reason: 'missing' });
      continue;
    }
    if (st.size !== entry.size) {
      problems.push({ path: entry.path, reason: 'size' });
      continue;
    }
    let actual;
    try {
      actual = sha256Hex(fs.readFileSync(file));
    } catch {
      problems.push({ path: entry.path, reason: 'hash' });
      continue;
    }
    if (actual !== entry.sha256) {
      problems.push({ path: entry.path, reason: 'hash' });
    }
  }
  return problems;
}

function createSnapshot({ resolved = resolveConfig(), label = null, now = new Date() } = {}) {
  const normalizedLabel = validateSnapshotLabel(label);
  const snapshotsDir = resolved.paths.snapshotsDir;
  const existingRoot = lstatOrNull(snapshotsDir);
  if (existingRoot && (existingRoot.isSymbolicLink() || !existingRoot.isDirectory())) {
    throw snapError('SNAPSHOT_INVALID', 'Snapshots directory is not a real directory');
  }
  fs.mkdirSync(snapshotsDir, { recursive: true });

  const base = formatSnapshotId(now);
  let id = base;
  let suffix = 2;
  let snapDir = null;
  for (;;) {
    const candidate = path.join(snapshotsDir, id);
    try {
      fs.mkdirSync(candidate);
      snapDir = candidate;
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        id = `${base}-${suffix++}`;
        continue;
      }
      throw err;
    }
  }

  try {
    const hubFiles = collectHubFiles(resolved.paths.hubRoot);
    const contentDir = path.join(snapDir, 'content');
    const files = [];
    const skillNames = new Set();
    let totalBytes = 0;

    for (const hubFile of hubFiles) {
      const buf = fs.readFileSync(hubFile.full);
      const digest = sha256Hex(buf);
      const size = buf.length;
      const mode = Number.isInteger(hubFile.mode) ? hubFile.mode : null;
      const dest = path.join(contentDir, ...toPathParts(hubFile.path));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf, mode === null ? undefined : { mode });
      files.push(mode === null ? { path: hubFile.path, size, sha256: digest } : { path: hubFile.path, size, sha256: digest, mode });
      totalBytes += size;
      const parts = toPathParts(hubFile.path);
      if (parts[0] === 'skills' && parts[1]) skillNames.add(parts[1]);
    }

    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const manifest = {
      version: SNAPSHOT_VERSION,
      id,
      createdAt: now.toISOString(),
      label: normalizedLabel,
      summary: { files: files.length, bytes: totalBytes, skills: skillNames.size },
      files,
    };
    fs.writeFileSync(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
  } catch (err) {
    try { fs.rmSync(snapDir, { recursive: true, force: true }); } catch { /* ignore cleanup error */ }
    throw err;
  }
}

// Tüm geçerli snapshot manifestlerini (doğrulanmış, yeni→eski) tek geçişte okur. history.js bunu kullanır:
// her manifest yalnız bir kez yüklenir (eski akışta list + load ile iki kez okunuyordu).
function listSnapshotManifests({ resolved = resolveConfig() } = {}) {
  const snapshotsDir = resolved.paths.snapshotsDir;
  const dirStat = lstatOrNull(snapshotsDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(snapshotsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const id = entry.name;
    if (!isValidSnapshotId(id)) continue;
    const snapDir = path.join(snapshotsDir, id);
    const st = lstatOrNull(snapDir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    let manifest;
    try {
      manifest = loadManifest(resolved, id);
    } catch {
      continue;
    }
    out.push(manifest);
  }
  out.sort((a, b) => compareSnapshotIds(b.id, a.id));
  return out;
}

function listSnapshots({ resolved = resolveConfig() } = {}) {
  return listSnapshotManifests({ resolved })
    .map((manifest) => ({ id: manifest.id, createdAt: manifest.createdAt, label: manifest.label, summary: manifest.summary }));
}

// keep: en yeni kaç snapshot korunur (>= 0 tam sayı ya da rakam dizisi, CLI'dan '2' gibi gelir).
function parseKeep(raw) {
  if (isNonNegInt(raw)) return { ok: true, value: raw };
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return { ok: true, value: Number(raw.trim()) };
  return { ok: false };
}

// keep: en yeni kaç snapshot korunur (>= 0). Varsayılan önizleme; apply=true siler.
// Sonuç: { applied, keep, kept:[id], removed|wouldRemove:[id], failed:[{id,error}] } | { ok:false, error:'invalid-keep' }
function pruneSnapshots({ resolved = resolveConfig(), keep, apply = false } = {}) {
  const parsed = parseKeep(keep);
  if (!parsed.ok) return { ok: false, error: 'invalid-keep', keep };
  const keepN = parsed.value;
  const manifests = listSnapshotManifests({ resolved });
  const kept = manifests.slice(0, keepN);
  const victims = manifests.slice(keepN);
  const result = { ok: true, applied: !!apply, keep: keepN, kept: kept.map((m) => m.id), removed: [], wouldRemove: [], failed: [] };
  if (!apply) {
    result.wouldRemove = victims.map((m) => m.id);
    return result;
  }
  const snapshotsDir = resolved.paths.snapshotsDir;
  for (const m of victims) {
    const dir = path.join(snapshotsDir, m.id);
    // Silmeden hemen önce yeniden denetle: yalnız gerçek dizin; symlink/junction asla izlenmez/silinmez.
    const st = lstatOrNull(dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) {
      result.failed.push({ id: m.id, error: 'unsafe-target' });
      continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      result.removed.push(m.id);
    } catch (err) {
      result.failed.push({ id: m.id, error: (err && err.code) || 'failed' });
    }
  }
  return result;
}

function diffSnapshot({ resolved = resolveConfig(), id = null } = {}) {
  let snapshotId = id;
  if (snapshotId === null || snapshotId === undefined) {
    const list = listSnapshots({ resolved });
    if (list.length === 0) {
      throw snapError('SNAPSHOT_NOT_FOUND', 'No snapshots found');
    }
    snapshotId = list[0].id;
  }
  const manifest = loadManifest(resolved, snapshotId);
  const snapMap = new Map();
  for (const f of manifest.files) snapMap.set(f.path, f);

  const currentMap = new Map();
  for (const hubFile of collectHubFiles(resolved.paths.hubRoot)) {
    const buf = fs.readFileSync(hubFile.full);
    currentMap.set(hubFile.path, { size: buf.length, sha256: sha256Hex(buf) });
  }

  const allPaths = [...new Set([...snapMap.keys(), ...currentMap.keys()])].sort();
  const summary = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  const changes = [];
  for (const p of allPaths) {
    const snapEntry = snapMap.get(p);
    const curEntry = currentMap.get(p);
    if (snapEntry && !curEntry) {
      summary.removed++;
      changes.push({ path: p, status: 'removed' });
    } else if (!snapEntry && curEntry) {
      summary.added++;
      changes.push({ path: p, status: 'added' });
    } else if (snapEntry.sha256 === curEntry.sha256) {
      summary.unchanged++;
    } else {
      summary.changed++;
      changes.push({ path: p, status: 'changed' });
    }
  }
  return { snapshot: manifest.id, summary, changes };
}

function verifySnapshot({ resolved = resolveConfig(), id } = {}) {
  const manifest = loadManifest(resolved, id);
  const snapDir = snapshotDirOf(resolved, id);
  const problems = verifyManifest(snapDir, manifest);
  return {
    snapshot: manifest.id,
    ok: problems.length === 0,
    checked: manifest.files.length,
    problems,
  };
}

function bumpSummary(summary, action, delta) {
  switch (action) {
    case 'restore': summary.restore += delta; break;
    case 'overwrite': summary.overwrite += delta; break;
    case 'skip-protected': summary.skipProtected += delta; break;
    case 'skip-symlink': summary.skipSymlink += delta; break;
    case 'skip-other': summary.skipOther += delta; break;
    case 'unchanged': summary.unchanged += delta; break;
    default: break;
  }
}

function restoreSnapshot({ resolved = resolveConfig(), id, apply = false, backupDir } = {}) {
  const manifest = loadManifest(resolved, id);
  const snapDir = snapshotDirOf(resolved, id);
  const problems = verifyManifest(snapDir, manifest);
  if (problems.length > 0) {
    throw snapError('SNAPSHOT_CORRUPT', `Snapshot is corrupt: ${manifest.id}`, { count: problems.length });
  }

  const backupBase = (typeof backupDir === 'string' && backupDir) ? backupDir : resolved.paths.backupDir;
  const hubRoot = resolved.paths.hubRoot;
  const contentDir = path.join(snapDir, 'content');
  const protectedSet = new Set(Array.isArray(resolved.config && resolved.config.protected) ? resolved.config.protected : []);
  const summary = {
    restore: 0,
    overwrite: 0,
    skipProtected: 0,
    skipSymlink: 0,
    skipOther: 0,
    unchanged: 0,
    failed: 0,
  };
  const changes = [];
  const failures = [];
  let backupWritten = false;

  const files = [...manifest.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const entry of files) {
    const parts = toPathParts(entry.path);

    // Protected kontrolü symlink kontrolünden önce gelir.
    if (parts[0] === 'skills' && parts.length >= 2 && protectedSet.has(parts[1])) {
      summary.skipProtected++;
      changes.push({ path: entry.path, action: 'skip-protected' });
      continue;
    }

    // Hedefe giden mevcut üst bileşenler ve hedefin kendisi symlink/junction mı?
    let skipSymlink = false;
    let skipOther = false;
    let targetStat = null;
    for (let i = 0; i < parts.length; i++) {
      const cur = path.join(hubRoot, ...parts.slice(0, i + 1));
      const st = lstatOrNull(cur);
      if (!st) break;
      if (st.isSymbolicLink()) { skipSymlink = true; break; }
      if (i < parts.length - 1) {
        if (!st.isDirectory()) { skipOther = true; break; }
      } else {
        targetStat = st;
        if (!st.isFile()) skipOther = true;
      }
    }
    if (skipSymlink) {
      summary.skipSymlink++;
      changes.push({ path: entry.path, action: 'skip-symlink' });
      continue;
    }
    if (skipOther) {
      summary.skipOther++;
      changes.push({ path: entry.path, action: 'skip-other' });
      continue;
    }

    let action;
    if (!targetStat) {
      action = 'restore';
    } else {
      let currentHash;
      try {
        currentHash = sha256Hex(fs.readFileSync(path.join(hubRoot, ...parts)));
      } catch {
        currentHash = null;
      }
      if (currentHash === entry.sha256) {
        summary.unchanged++;
        continue;
      }
      action = 'overwrite';
    }

    summary[action]++;
    let finalAction = action;
    if (apply) {
      try {
        const source = path.join(contentDir, ...parts);
        const target = path.join(hubRoot, ...parts);
        if (action === 'overwrite') {
          const backupTarget = path.join(backupBase, 'hub', ...parts);
          fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
          fs.copyFileSync(target, backupTarget);
          backupWritten = true;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
        // İzin bitleri manifestten geri gelir (eski sürüm 1 manifestlerde mode yok → chmod yok).
        // Windows'ta chmod anlamsız (yalnız salt-okunur biti); uygulanmaz.
        if (process.platform !== 'win32' && Number.isInteger(entry.mode)) {
          try { fs.chmodSync(target, entry.mode); } catch { /* izin uygulanamazsa içerik yine yazıldı */ }
        }
      } catch (err) {
        bumpSummary(summary, action, -1);
        summary.failed++;
        failures.push({ path: entry.path, error: err && err.message ? err.message : String(err) });
        finalAction = 'failed';
      }
    }
    changes.push({ path: entry.path, action: finalAction });
  }

  return {
    snapshot: manifest.id,
    applied: !!apply,
    backupDir: (apply && backupWritten) ? backupBase : null,
    summary,
    changes,
    failures,
  };
}

// --- Komutlar ---

function errorMessageFor(lang, id, err) {
  if (err && err.code === 'EINVALID') {
    return t(lang, 'snapshot.invalidId', { id: String(id) });
  }
  if (err && err.code === 'SNAPSHOT_NOT_FOUND') {
    return t(lang, 'snapshot.notFound', { id: String(id) });
  }
  if (err && err.code === 'SNAPSHOT_INVALID') {
    return t(lang, 'snapshot.invalidSnapshot', { id: String(id) });
  }
  if (err && err.code === 'SNAPSHOT_CORRUPT') {
    return t(lang, 'snapshot.corrupt', { id: String(id), count: err.count });
  }
  return err && err.message ? err.message : String(err);
}

function cmdSnapshotCreate({ resolved = resolveConfig(), label = null, json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = langOf(resolved);
  let manifest;
  try {
    manifest = createSnapshot({ resolved, label, now });
  } catch (err) {
    if (err && err.code === 'EINVALID') {
      errorLog(t(lang, 'snapshot.invalidLabel'));
    } else {
      errorLog(err && err.message ? err.message : String(err));
    }
    return 1;
  }
  if (json) {
    log(JSON.stringify({
      id: manifest.id,
      createdAt: manifest.createdAt,
      label: manifest.label,
      summary: manifest.summary,
    }, null, 2));
  } else {
    log(t(lang, 'snapshot.created', {
      id: manifest.id,
      files: manifest.summary.files,
      bytes: manifest.summary.bytes,
      skills: manifest.summary.skills,
    }));
    if (manifest.label) {
      log(t(lang, 'snapshot.createdLabel', { label: manifest.label }));
    }
  }
  return 0;
}

function cmdSnapshotList({ resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = langOf(resolved);
  let snapshots;
  try {
    snapshots = listSnapshots({ resolved });
  } catch (err) {
    errorLog(err && err.message ? err.message : String(err));
    return 1;
  }
  if (json) {
    log(JSON.stringify({ snapshots }, null, 2));
    return 0;
  }
  if (snapshots.length === 0) {
    log(t(lang, 'snapshot.listEmpty'));
    return 0;
  }
  log(t(lang, 'snapshot.listHeader'));
  for (const s of snapshots) {
    const labelText = s.label ? ` — ${s.label}` : '';
    log(t(lang, 'snapshot.listRow', {
      id: s.id,
      createdAt: s.createdAt,
      files: s.summary.files,
      label: labelText,
    }));
  }
  return 0;
}

function cmdSnapshotShow({ id, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = langOf(resolved);
  let manifest;
  try {
    manifest = loadManifest(resolved, id);
  } catch (err) {
    errorLog(errorMessageFor(lang, id, err));
    return 1;
  }
  if (json) {
    log(JSON.stringify(manifest, null, 2));
    return 0;
  }
  log(t(lang, 'snapshot.showHeader', { id: manifest.id }));
  log(t(lang, 'snapshot.showCreatedAt', { createdAt: manifest.createdAt }));
  if (manifest.label) {
    log(t(lang, 'snapshot.showLabel', { label: manifest.label }));
  }
  log(t(lang, 'snapshot.showSummary', {
    files: manifest.summary.files,
    bytes: manifest.summary.bytes,
    skills: manifest.summary.skills,
  }));
  return 0;
}

function cmdSnapshotDiff({ id = null, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = langOf(resolved);
  let diff;
  try {
    diff = diffSnapshot({ resolved, id });
  } catch (err) {
    if (err && err.code === 'SNAPSHOT_NOT_FOUND' && (id === null || id === undefined)) {
      errorLog(t(lang, 'snapshot.noSnapshots'));
    } else {
      errorLog(errorMessageFor(lang, id, err));
    }
    return 1;
  }
  if (json) {
    log(JSON.stringify(diff, null, 2));
    return 0;
  }
  log(t(lang, 'snapshot.diffHeader', { id: diff.snapshot }));
  if (diff.changes.length === 0) {
    log(t(lang, 'snapshot.diffNoChanges'));
  } else {
    const icons = { added: '+', removed: '-', changed: '~' };
    for (const change of diff.changes) {
      log(t(lang, 'snapshot.diffLine', {
        icon: icons[change.status] || '?',
        status: change.status,
        path: change.path,
      }));
    }
  }
  log(t(lang, 'snapshot.diffSummary', {
    added: diff.summary.added,
    removed: diff.summary.removed,
    changed: diff.summary.changed,
    unchanged: diff.summary.unchanged,
  }));
  return 0;
}

function cmdSnapshotVerify({ id, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = langOf(resolved);
  let result;
  try {
    result = verifySnapshot({ resolved, id });
  } catch (err) {
    errorLog(errorMessageFor(lang, id, err));
    return 1;
  }
  if (json) {
    log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    log(t(lang, 'snapshot.verifyOk', { id: result.snapshot, checked: result.checked }));
  } else {
    log(t(lang, 'snapshot.verifyFailed', {
      id: result.snapshot,
      checked: result.checked,
      count: result.problems.length,
    }));
    for (const problem of result.problems) {
      log(t(lang, 'snapshot.verifyProblem', { path: problem.path, reason: problem.reason }));
    }
  }
  return result.ok ? 0 : 1;
}

function cmdSnapshotRestore({ id, apply = false, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, backupDir } = {}) {
  const lang = langOf(resolved);
  let result;
  try {
    result = restoreSnapshot({ resolved, id, apply, backupDir });
  } catch (err) {
    errorLog(errorMessageFor(lang, id, err));
    return 1;
  }
  if (json) {
    log(JSON.stringify(result, null, 2));
  } else {
    log(t(lang, 'snapshot.restoreHeader', { id: result.snapshot }));
    if (result.changes.length === 0) {
      log(t(lang, 'snapshot.restoreNoChanges'));
    } else {
      const icons = { restore: '+', overwrite: '~' };
      for (const change of result.changes) {
        log(t(lang, 'snapshot.restoreLine', {
          icon: icons[change.action] || '!',
          action: change.action,
          path: change.path,
        }));
      }
    }
    log(t(lang, 'snapshot.restoreSummary', {
      restore: result.summary.restore,
      overwrite: result.summary.overwrite,
      skipProtected: result.summary.skipProtected,
      skipSymlink: result.summary.skipSymlink,
      skipOther: result.summary.skipOther,
      unchanged: result.summary.unchanged,
      failed: result.summary.failed,
    }));
    if (result.applied) {
      log(t(lang, 'snapshot.restoreApplied', {
        id: result.snapshot,
        written: result.summary.restore + result.summary.overwrite,
      }));
    } else {
      log(t(lang, 'snapshot.restorePreview', { id: result.snapshot }));
    }
    if (result.backupDir) {
      log(t(lang, 'snapshot.restoreBackup', { backupDir: result.backupDir }));
    }
    for (const failure of result.failures) {
      log(t(lang, 'snapshot.restoreFailure', { path: failure.path, error: failure.error }));
    }
  }
  return result.failures.length ? 1 : 0;
}

function cmdSnapshotPrune({ keep, apply = false, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = langOf(resolved);
  let result;
  try {
    result = pruneSnapshots({ resolved, keep, apply });
  } catch (err) {
    errorLog(errorMessageFor(lang, null, err));
    return 1;
  }
  if (!result.ok) {
    errorLog(t(lang, 'snapshot.pruneInvalidKeep', { value: keep === undefined ? '--keep' : String(keep) }));
    return 1;
  }
  const victims = apply ? result.removed : result.wouldRemove;
  const all = result.kept.length + victims.length + result.failed.length;
  if (json) {
    log(JSON.stringify(result, null, 2));
    return result.failed.length ? 1 : 0;
  }
  if (victims.length === 0 && result.failed.length === 0) {
    log(t(lang, 'snapshot.pruneNothing', { count: all, keep: result.keep }));
    return 0;
  }
  log(t(lang, 'snapshot.pruneHeader', { keep: result.keep }));
  for (const m of listSnapshotManifests({ resolved })) {
    if (!victims.includes(m.id)) continue;
    log(t(lang, 'snapshot.pruneLine', { id: m.id, label: m.label ? ` — ${m.label}` : '' }));
  }
  if (apply) {
    log(t(lang, 'snapshot.pruneApplied', { removed: result.removed.length, kept: result.kept.length }));
    for (const f of result.failed) log(t(lang, 'snapshot.pruneFailed', { id: f.id, error: f.error }));
  } else {
    log(t(lang, 'snapshot.prunePreview', { keep: result.keep }));
  }
  return result.failed.length ? 1 : 0;
}

module.exports = {
  SNAPSHOT_VERSION,
  SNAPSHOT_ROOTS,
  SNAPSHOT_ROOT_FILES,
  isValidSnapshotId,
  validateSnapshotLabel,
  collectHubFiles,
  loadManifest,
  createSnapshot,
  listSnapshotManifests,
  listSnapshots,
  pruneSnapshots,
  diffSnapshot,
  verifySnapshot,
  restoreSnapshot,
  cmdSnapshotCreate,
  cmdSnapshotList,
  cmdSnapshotShow,
  cmdSnapshotDiff,
  cmdSnapshotVerify,
  cmdSnapshotRestore,
  cmdSnapshotPrune,
};
