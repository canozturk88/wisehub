'use strict';
// wisehub — export-hub / import-hub (makineler arası hub transferi) + bütünlük manifesti (H20)
//
//   export-hub  : hub + lock kopyası + .wisehub-manifest.json ({ version, generatedAt, files:[{path,sha256,size}] }) → tar.gz
//   import-hub  : extract → symlink/düzenli olmayan girdi reddi (skipped-symlink) → manifest doğrulama
//                 (uyuşmazlık → reddet, --no-verify ile atlanabilir; manifest yoksa uyarı) → sınıflandırma → --apply
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { runSync } = require('./spawn.js');
const { resolveConfig } = require('./config.js');
const { removeTree, copyTree, backupTree, writeJsonAtomic, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const PROTECTED = new Set(['aso', 'ego-browser']);
const EXPORT_LOCK_NAME = '.skill-lock-export.json';
const MANIFEST_NAME = '.wisehub-manifest.json';
const MANIFEST_VERSION = 1;
const SHA256_RE = /^[0-9a-f]{64}$/;

// scanDir/readLock/dirHash/cmdSync src/sync.js'de yaşar. Lazy require: döngüsel
// yükleme sırasında eksik exports yakalanmasın.
function hub() { return require('./sync.js'); }

function defaultBackupDir() {
  return path.join(os.homedir(), `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
}

function legacyHubDir() {
  return path.join(os.homedir(), '.agents', 'skills');
}

function legacyLockFile() {
  return path.join(os.homedir(), '.agents', '.skill-lock.json');
}

// Dil: açık param > resolved.config.lang > homeDir'in config'i (salt-okunur) > en
function langOf({ resolved, homeDir, lang } = {}) {
  if (typeof lang === 'string' && lang) return lang;
  if (resolved && resolved.config && resolved.config.lang) return resolved.config.lang;
  try {
    return resolveConfig({ homeDir: homeDir || os.homedir() }).config.lang || 'en';
  } catch {
    return 'en';
  }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Shellsiz çalıştırma: `shell: true` Windows'ta boşluklu yolları böler ve `& | < >` karakterlerini yorumlardı.
function defaultTarImpl(args) {
  return runSync('tar', args, { encoding: 'utf8' });
}

// Windows GNU tar, `C:\...` yolundaki iki noktayı uzak host sözdizimi (host:path) sanır
// → "--force-local" şart. macOS bsdtar bu seçeneği desteklemez; macOS yollarında
// colon olmadığı için remote belirsiliği hiç doğmaz → yalnız win32'de ekle.
//
// Ayrıca Windows'ta yollar eğik çizgiye (/) çevrilir. PATH'te System32'den önce Git'in `usr\bin`'i varsa
// GNU tar (MSYS) kullanılır; ters eğik çizgili mutlak bir `-C`/`-f` yolunu güvenilir çözümleyemez — yeni
// oluşturulan bazı klasörler "Cannot open: No such file or directory" ile başarısız olur (1.22.0'da bulundu:
// `os.tmpdir()` altındaki arşivi açma dizini, üst dizine bağlıydı). `C:/...` biçimi GNU tar ve bsdtar ile
// her durumda çalışır; seçenekler ve üye adları yolsa dokunulmaz.
function toTarPath(arg) {
  return typeof arg === 'string' && arg.includes('\\') ? arg.replace(/\\/g, '/') : arg;
}

function tarPlatformArgs(args) {
  return process.platform === 'win32' ? ['--force-local', ...args.map(toTarPath)] : args;
}

// Windows'ta --force-local'ı desteklemeyen tar (bsdtar) için bir kez seçeneksiz tekrar dene.
function runTarWithFallback(baseArgs, { tarImpl } = {}) {
  const run = tarImpl || defaultTarImpl;
  const first = run(tarPlatformArgs(baseArgs));
  if (process.platform === 'win32' && (!first || first.status !== 0)) {
    return run(baseArgs.map(toTarPath).filter((a) => a !== '--force-local'));
  }
  return first;
}

// --- Bütünlük manifesti ---

// Hub dizinindeki düzenli dosyalar (gizli adlar dahil; .git dizinleri ve symlink'ler hariç), POSIX göreli yollarla.
function buildManifest(hubDir, { now = new Date() } = {}) {
  const files = [];
  const walk = (dir, relParts) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      if (!entry) continue;
      if (entry.name === '.git') continue;
      const rel = [...relParts, entry.name];
      if (rel.length === 1 && entry.name === MANIFEST_NAME) continue;
      const full = path.join(dir, entry.name);
      const st = lstatOrNull(full);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(full, rel); continue; }
      if (!st.isFile()) continue;
      let sha256;
      try {
        sha256 = sha256Hex(fs.readFileSync(full));
      } catch {
        sha256 = 'unreadable';
      }
      files.push({ path: rel.join('/'), sha256, size: st.size });
    }
  };
  walk(hubDir, []);
  files.sort((a, b) => compareStrings(a.path, b.path));
  return { version: MANIFEST_VERSION, generatedAt: now.toISOString(), files };
}

// Extract edilmiş ağacı lstat ile yürür: symlink/junction ve düzenli olmayan girdiler ayrı listelenir.
function walkExtracted(root) {
  const files = [];
  const nonRegular = [];
  const walk = (dir, relParts) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry) continue;
      const full = path.join(dir, entry.name);
      const rel = [...relParts, entry.name].join('/');
      const st = lstatOrNull(full);
      if (!st || st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) { nonRegular.push(rel); continue; }
      if (st.isDirectory()) { walk(full, [...relParts, entry.name]); continue; }
      files.push(rel);
    }
  };
  walk(root, []);
  return { files, nonRegular };
}

function isSafeManifestPath(p) {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('\0') || p.includes('\\') || p.startsWith('/')) return false;
  return p.split('/').every((seg) => seg && seg !== '.' && seg !== '..');
}

// Sonuç: { status: 'present'|'absent'|'invalid', manifest, reason }
function readManifest(tempHub) {
  const file = path.join(tempHub, MANIFEST_NAME);
  const st = lstatOrNull(file);
  if (!st) return { status: 'absent', manifest: null, reason: null };
  if (st.isSymbolicLink() || !st.isFile()) return { status: 'invalid', manifest: null, reason: 'not-a-regular-file' };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { status: 'invalid', manifest: null, reason: 'invalid-json' };
  }
  if (!isPlainObject(parsed) || parsed.version !== MANIFEST_VERSION || !Array.isArray(parsed.files)) {
    return { status: 'invalid', manifest: null, reason: 'invalid-shape' };
  }
  const seen = new Set();
  for (const e of parsed.files) {
    if (!isPlainObject(e) || typeof e.path !== 'string' || !SHA256_RE.test(String(e.sha256)) || !Number.isInteger(e.size) || e.size < 0) {
      return { status: 'invalid', manifest: null, reason: 'invalid-entry' };
    }
    if (!isSafeManifestPath(e.path) || e.path === MANIFEST_NAME || seen.has(e.path)) {
      return { status: 'invalid', manifest: null, reason: 'unsafe-entry' };
    }
    seen.add(e.path);
  }
  return { status: 'present', manifest: parsed, reason: null };
}

// Manifestteki her dosya extracted ağaçta var, düzenli ve aynı boyut/hash olmalı. Sonuç: problems[{path,reason}]
function verifyManifest(tempHub, manifest, walked) {
  const problems = [];
  const listed = new Set();
  for (const entry of manifest.files) {
    listed.add(entry.path);
    const parts = entry.path.split('/');
    let unsafe = false;
    for (let i = 0; i < parts.length; i += 1) {
      const cur = path.join(tempHub, ...parts.slice(0, i + 1));
      const st = lstatOrNull(cur);
      if (!st) { break; }
      if (st.isSymbolicLink() || (i < parts.length - 1 && !st.isDirectory())) { unsafe = true; break; }
    }
    if (unsafe) { problems.push({ path: entry.path, reason: 'unsafe-path' }); continue; }
    const file = path.join(tempHub, ...parts);
    const st = lstatOrNull(file);
    if (!st) { problems.push({ path: entry.path, reason: 'missing' }); continue; }
    if (st.isSymbolicLink() || !st.isFile()) { problems.push({ path: entry.path, reason: 'not-a-regular-file' }); continue; }
    if (st.size !== entry.size) { problems.push({ path: entry.path, reason: 'size' }); continue; }
    let actual;
    try {
      actual = sha256Hex(fs.readFileSync(file));
    } catch {
      problems.push({ path: entry.path, reason: 'hash' });
      continue;
    }
    if (actual !== entry.sha256) problems.push({ path: entry.path, reason: 'hash' });
  }
  const extra = walked ? walked.files.filter((f) => !listed.has(f) && f !== MANIFEST_NAME) : [];
  return { problems, extra };
}

// --- Komutlar ---

function cmdExportHub({
  out, hubDir, lockFile, homeDir, tarImpl, json = false, log = console.log, errorLog = console.error,
  resolved = null, lang = null, now = new Date(),
} = {}) {
  const L = langOf({ resolved, homeDir, lang });
  const T = (key, params) => t(L, key, params);
  hubDir = hubDir || legacyHubDir();
  lockFile = lockFile || legacyLockFile();
  homeDir = homeDir || os.homedir();
  if (!out) out = path.join(homeDir, `wisehub-export-${now.toISOString().slice(0, 10)}.tar.gz`);
  let st = null;
  try { st = fs.statSync(hubDir); } catch {}
  if (!st || !st.isDirectory()) { errorLog(T('transfer.hubMissing', { dir: hubDir })); return 1; }
  // tar çıktı klasörünü açmaz: eksikse karanık bir tar hata mesajı yerine açık mesaj (hub'a dokunmadan).
  const outDir = path.dirname(out);
  let ost = null;
  try { ost = fs.statSync(outDir); } catch {}
  if (!ost || !ost.isDirectory()) { errorLog(T('transfer.outDirMissing', { dir: outDir })); return 1; }
  // Seçilen basit yol: lockfile'ı ve manifesti hub içine geçici kopyala → tek tar çağrısı → kopyaları sil.
  // Archive yapısı her iki platformda aynı olur: tek üst dizin = hub.
  const lockCopy = path.join(hubDir, EXPORT_LOCK_NAME);
  const manifestCopy = path.join(hubDir, MANIFEST_NAME);
  try {
    let lockIncluded = false;
    if (fs.existsSync(lockFile)) { fs.copyFileSync(lockFile, lockCopy); lockIncluded = true; }
    const manifest = buildManifest(hubDir, { now });
    try {
      fs.writeFileSync(manifestCopy, JSON.stringify(manifest, null, 2) + '\n');
    } catch (e) {
      errorLog(T('transfer.exportManifestFailed', { message: e && e.message ? e.message : String(e) }));
      return 1;
    }
    const r = runTarWithFallback(['-czf', out, '-C', path.dirname(hubDir), path.basename(hubDir)], { tarImpl });
    if (!r || r.status !== 0) {
      errorLog(T('transfer.tarFailed', { status: r ? r.status : '?', stderr: ((r && r.stderr) || '').trim() }));
      return 1;
    }
    const size = fs.statSync(out).size;
    const skills = hub().scanDir(hubDir).size;
    if (json) {
      log(JSON.stringify({
        ok: true, out, size, skills, lockIncluded,
        manifest: { version: MANIFEST_VERSION, generatedAt: manifest.generatedAt, files: manifest.files.length },
      }, null, 2));
    } else {
      log(T('transfer.exportDone', { out, size, skills }));
    }
    return 0;
  } finally {
    try { fs.rmSync(lockCopy, { force: true }); } catch {}
    try { fs.rmSync(manifestCopy, { force: true }); } catch {}
  }
}

function cmdImportHub(file, {
  apply = false, hubDir, lockFile, tarImpl, backupDir, syncImpl, protectedNames = PROTECTED,
  noVerify = false, json = false, log = console.log, errorLog = console.error,
  resolved = null, homeDir = null, lang = null, now = new Date(),
} = {}) {
  const L = langOf({ resolved, homeDir, lang });
  const T = (key, params) => t(L, key, params);
  hubDir = hubDir || legacyHubDir();
  lockFile = lockFile || legacyLockFile();
  if (syncImpl === undefined) syncImpl = () => hub().cmdSync({});
  const say = json ? () => {} : log;
  const sayErr = json ? () => {} : errorLog;
  const result = {
    ok: false, error: null, applied: !!apply, file, hubDir, integrity: null,
    incoming: 0, local: 0, identical: [], missing: [], different: [],
    skippedProtected: 0, skippedLink: 0, skippedHidden: 0, skippedSymlink: [],
    imported: [], backedUp: [], failed: [], lockMerged: false, lockFile, syncCode: null,
  };
  const finish = (code) => {
    if (json) log(JSON.stringify(result, null, 2));
    return code;
  };
  const fail = (code, message, extra = {}) => {
    result.error = code;
    Object.assign(result, extra);
    if (message) sayErr(message);
    return finish(1);
  };
  if (!file) return fail('usage', T('transfer.usageImport'));
  let fst = null;
  try { fst = fs.statSync(file); } catch {}
  if (!fst || !fst.isFile()) return fail('file-invalid', T('transfer.fileInvalid', { file }));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'skillsync-import-'));
  try {
    const r = runTarWithFallback(['-xzf', file, '-C', temp], { tarImpl });
    if (!r || r.status !== 0) {
      return fail('extract-failed', T('transfer.extractFailed', { status: r ? r.status : '?', stderr: ((r && r.stderr) || '').trim() }));
    }
    // Archive: tek üst dizin (= kaynak hub'ın basename'i) → içine in.
    // Birden çok üst girdi → düz/eski format → temp doğrudan hub dizini.
    const topScan = hub().scanDir(temp);
    if (topScan.size === 0) return fail('archive-empty', T('transfer.archiveEmpty'));
    const [[topName, topEntry]] = [...topScan.entries()];
    if (topScan.size === 1 && topEntry.type === 'symlink') {
      return fail('archive-symlink-top', T('transfer.archiveSymlinkTop'));
    }
    let tempHub = topScan.size === 1 ? path.join(temp, topName) : temp;
    // Eski format fallback'i: temp/skills alt dizini
    if (hub().scanDir(tempHub).size === 0 && !fs.existsSync(path.join(tempHub, EXPORT_LOCK_NAME)) && !fs.existsSync(path.join(tempHub, MANIFEST_NAME))) {
      const alt = path.join(temp, 'skills');
      if (fs.existsSync(alt)) tempHub = alt;
      else return fail('archive-no-hub', T('transfer.archiveNoHub'));
    }
    const hubSt = lstatOrNull(tempHub);
    if (!hubSt || hubSt.isSymbolicLink() || !hubSt.isDirectory()) {
      return fail('archive-symlink-top', T('transfer.archiveSymlinkTop'));
    }

    // Güvenlik: extracted ağaçta symlink/düzenli olmayan girdi → bu girdileri içeren skill içe aktarılmaz.
    const walked = walkExtracted(tempHub);
    const badTop = new Set(walked.nonRegular.map((rel) => rel.split('/')[0]));

    // Bütünlük: manifest varsa doğrula (uyuşmazlık → --no-verify olmadan reddet); yoksa uyar.
    const manifestRead = readManifest(tempHub);
    if (manifestRead.status === 'invalid') {
      result.integrity = { status: 'mismatch', files: 0, generatedAt: null, problems: [{ path: MANIFEST_NAME, reason: manifestRead.reason }], extra: 0 };
    } else if (manifestRead.status === 'present') {
      const { problems, extra } = verifyManifest(tempHub, manifestRead.manifest, walked);
      result.integrity = {
        status: problems.length ? 'mismatch' : 'verified',
        files: manifestRead.manifest.files.length,
        generatedAt: manifestRead.manifest.generatedAt || null,
        problems,
        extra: extra.length,
      };
    } else {
      result.integrity = { status: 'no-manifest', files: 0, generatedAt: null, problems: [], extra: 0 };
    }
    if (result.integrity.status === 'mismatch') {
      say(T('transfer.manifestMismatch', { count: result.integrity.problems.length }));
      for (const p of result.integrity.problems) say(T('transfer.manifestProblem', p));
      if (!noVerify) return finish(1);
    } else if (result.integrity.status === 'verified') {
      say(T('transfer.manifestOk', { count: result.integrity.files }));
    } else {
      say(T('transfer.noManifest'));
    }

    // Sınıflandır: protectedNames asla kopyalanmaz; local symlink üzerine yazılmaz; gizli adlar (.git vb.) skill değildir.
    const incomingScan = hub().scanDir(tempHub);
    const localScan = hub().scanDir(hubDir);
    result.incoming = incomingScan.size;
    result.local = localScan.size;
    for (const name of incomingScan.keys()) {
      if (name.startsWith('.')) { result.skippedHidden += 1; continue; }
      if (protectedNames.has(name)) { result.skippedProtected += 1; continue; }
      if (badTop.has(name)) {
        result.skippedSymlink.push({ name, entries: walked.nonRegular.filter((rel) => rel.split('/')[0] === name) });
        continue;
      }
      const le = localScan.get(name);
      if (le && le.type === 'symlink') { result.skippedLink += 1; continue; }
      if (!le) { result.missing.push(name); continue; }
      let same = false;
      try {
        same = hub().dirHash(path.join(tempHub, name)) === hub().dirHash(path.join(hubDir, name));
      } catch { same = false; } // throw → different kabul et (güvenli taraf: yedekle + üzerine yaz)
      (same ? result.identical : result.different).push(name);
    }
    say(T('transfer.header', { file }));
    say(T('transfer.counts', { incoming: result.incoming, local: result.local }));
    say(T('transfer.classification', {
      identical: result.identical.length,
      missing: result.missing.length,
      different: result.different.length,
      skippedProtected: result.skippedProtected,
      skippedLink: result.skippedLink,
      skippedSymlink: result.skippedSymlink.length ? T('transfer.skippedSymlinkSuffix', { count: result.skippedSymlink.length }) : '',
    }));
    if (result.missing.length) say(T('transfer.missing', { items: result.missing.join(', ') }));
    if (result.different.length) say(T('transfer.different', { items: result.different.join(', ') }));
    if (result.skippedLink) say(T('transfer.noteSkippedLink'));
    if (result.skippedSymlink.length) {
      say(T('transfer.noteSkippedSymlink', { items: result.skippedSymlink.map((s) => s.name).join(', ') }));
    }

    if (!apply) {
      say(T('transfer.previewHint', { file }));
      result.ok = result.error === null;
      return finish(0);
    }

    const bDir = backupDir !== undefined ? backupDir : defaultBackupDir();
    fs.mkdirSync(hubDir, { recursive: true });
    const journalEntries = [];
    const journalCreated = [];
    for (const name of result.missing) {
      try {
        copyTree(path.join(tempHub, name), path.join(hubDir, name));
        result.imported.push(name);
        journalCreated.push(path.join(hubDir, name));
        say(T('transfer.copiedMissing', { name }));
      } catch (e) { result.failed.push({ name, error: e.message }); sayErr(T('transfer.copyFailed', { name, message: e.message })); }
    }
    for (const name of result.different) {
      try {
        const localPath = path.join(hubDir, name);
        if (bDir && fs.existsSync(localPath)) {
          const b = backupTree(localPath, { backupDir: bDir, segments: ['hub', name] });
          if (b.status === 'copied') {
            journalEntries.push({ original: localPath, backup: b.backup });
            result.backedUp.push({ name, backup: b.backup });
            say(T('transfer.backupLine', { name }));
          } else if (b.status !== 'missing') {
            throw new Error(`backup ${b.status}: ${localPath}`);
          }
        }
        removeTree(localPath);
        copyTree(path.join(tempHub, name), localPath);
        result.imported.push(name);
        say(T('transfer.overwrittenDifferent', { name }));
      } catch (e) { result.failed.push({ name, error: e.message }); sayErr(T('transfer.copyFailed', { name, message: e.message })); }
    }
    if (bDir && (journalEntries.length || journalCreated.length)) {
      appendJournal({ backupDir: bDir, command: 'import-hub', entries: journalEntries, created: journalCreated, now, extra: { file } });
    }

    // Lockfile merge: imported (missing/different) isimlerden local'de olmayanları incoming'dan ekle.
    const incomingLockPath = path.join(tempHub, EXPORT_LOCK_NAME);
    if (fs.existsSync(incomingLockPath)) {
      let incoming = null;
      try { incoming = JSON.parse(fs.readFileSync(incomingLockPath, 'utf8')); } catch {}
      if (incoming && typeof incoming === 'object') {
        const j = hub().readLock(lockFile); // bozuk/eksik → {skills:{}} fallback
        if (!j.skills || typeof j.skills !== 'object') j.skills = {};
        const incSkills = (incoming.skills && typeof incoming.skills === 'object') ? incoming.skills : {};
        let merged = 0;
        for (const name of result.imported) {
          if (!Object.prototype.hasOwnProperty.call(j.skills, name) && Object.prototype.hasOwnProperty.call(incSkills, name)) {
            j.skills[name] = incSkills[name];
            merged += 1;
          }
        }
        if (merged) {
          try {
            fs.mkdirSync(path.dirname(lockFile), { recursive: true });
            writeJsonAtomic(lockFile, j);
            result.lockMerged = true;
            say(T('transfer.lockMerged', { file: lockFile }));
          } catch (e) { sayErr(T('transfer.lockWriteFailed', { message: e.message })); }
        }
      }
    }

    // Sync: yeni hub skill'lerini ajanlara linkle (TESTLERDE fake enjekte edilir — gerçek sync gerçek ajan dizinlerine dokunur).
    let syncCode = 0;
    try {
      syncCode = syncImpl() ?? 0;
    } catch (e) {
      sayErr(T('transfer.syncFailed', { message: e.message }));
      syncCode = 1;
    }
    result.syncCode = syncCode;
    result.ok = syncCode === 0 && result.failed.length === 0;
    return finish(syncCode || (result.failed.length ? 1 : 0));
  } finally {
    try { removeTree(temp); } catch {}
  }
}

module.exports = {
  PROTECTED, EXPORT_LOCK_NAME, MANIFEST_NAME, MANIFEST_VERSION,
  defaultTarImpl, tarPlatformArgs, runTarWithFallback,
  buildManifest, walkExtracted, readManifest, verifyManifest,
  cmdExportHub, cmdImportHub,
};
