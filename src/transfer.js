'use strict';
// wise-skill-hub — export-hub / import-hub (makineler arası hub transferi)
const fs = require('fs');
const path = require('path');
const os = require('os');

const PROTECTED = new Set(['aso', 'ego-browser']);
const EXPORT_LOCK_NAME = '.skill-lock-export.json';

// scanDir/readLock/dirHash/cmdSync geçici olarak wise-skill-hub.js'de yaşar
// (Task 4'te src/sync.js'e taşınınca import güncellenir). Lazy require: döngüsel
// yükleme sırasında eksik exports yakalanmasın.
function hub() { return require('../wise-skill-hub.js'); }

function defaultBackupDir() {
  return path.join(os.homedir(), `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
}

function legacyHubDir() {
  return path.join(os.homedir(), '.agents', 'skills');
}

function legacyLockFile() {
  return path.join(os.homedir(), '.agents', '.skill-lock.json');
}

function defaultTarImpl(args) {
  const { spawnSync } = require('child_process');
  return spawnSync('tar', args, { encoding: 'utf8', shell: process.platform === 'win32' });
}

// Windows GNU tar, `C:\...` yolundaki iki noktayı uzak host sözdizimi (host:path) sanır
// → "--force-local" şart. macOS bsdtar bu seçeneği desteklemez; macOS yollarında
// colon olmadığı için remote belirsiliği hiç doğmaz → yalnız win32'de ekle.
function tarPlatformArgs(args) {
  return process.platform === 'win32' ? ['--force-local', ...args] : args;
}

// Windows'ta --force-local'ı desteklemeyen tar (bsdtar) için bir kez seçeneksiz tekrar dene.
function runTarWithFallback(baseArgs, { tarImpl } = {}) {
  const run = tarImpl || defaultTarImpl;
  const first = run(tarPlatformArgs(baseArgs));
  if (process.platform === 'win32' && (!first || first.status !== 0)) {
    return run(baseArgs.filter(a => a !== '--force-local'));
  }
  return first;
}

function cmdExportHub({ out, hubDir, lockFile, homeDir, tarImpl } = {}) {
  hubDir = hubDir || legacyHubDir();
  lockFile = lockFile || legacyLockFile();
  homeDir = homeDir || os.homedir();
  if (!out) out = path.join(homeDir, `wise-skill-hub-export-${new Date().toISOString().slice(0, 10)}.tar.gz`);
  let st = null;
  try { st = fs.statSync(hubDir); } catch {}
  if (!st || !st.isDirectory()) { console.error(`Hub dizini yok: ${hubDir}`); return 1; }
  // Seçilen basit yol: lockfile'ı hub içine geçici kopyala → tek tar çağrısı → kopyayı sil.
  // Archive yapısı her iki platformda aynı olur: tek üst dizin = hub.
  const lockCopy = path.join(hubDir, EXPORT_LOCK_NAME);
  try {
    if (fs.existsSync(lockFile)) fs.copyFileSync(lockFile, lockCopy);
    const r = runTarWithFallback(['-czf', out, '-C', path.dirname(hubDir), path.basename(hubDir)], { tarImpl });
    if (!r || r.status !== 0) {
      console.error(`tar başarısız (exit ${r ? r.status : '?'}): ${((r && r.stderr) || '').trim()}`);
      return 1;
    }
    const size = fs.statSync(out).size;
    console.log(`Export tamam: ${out} (${size} bayt, ${hub().scanDir(hubDir).size} hub skill)`);
    return 0;
  } finally {
    try { fs.rmSync(lockCopy, { force: true }); } catch {}
  }
}

function cmdImportHub(file, { apply = false, hubDir, lockFile, tarImpl, backupDir, syncImpl, protectedNames = PROTECTED } = {}) {
  hubDir = hubDir || legacyHubDir();
  lockFile = lockFile || legacyLockFile();
  if (syncImpl === undefined) syncImpl = () => hub().cmdSync({});
  if (!file) { console.error('Kullanım: wise-skill-hub import-hub <dosya> [--apply]'); return 1; }
  let fst = null;
  try { fst = fs.statSync(file); } catch {}
  if (!fst || !fst.isFile()) { console.error(`Dosya yok/geçersiz: ${file}`); return 1; }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'skillsync-import-'));
  try {
    const r = runTarWithFallback(['-xzf', file, '-C', temp], { tarImpl });
    if (!r || r.status !== 0) {
      console.error(`Extract başarısız (exit ${r ? r.status : '?'}): ${((r && r.stderr) || '').trim()}`);
      return 1;
    }
    // Archive: tek üst dizin (= kaynak hub'ın basename'i) → içine in.
    // Birden çok üst girdi → düz/eski format → temp doğrudan hub dizini.
    const topScan = hub().scanDir(temp);
    if (topScan.size === 0) { console.error('Archive içeriği çözümlenemedi (boş)'); return 1; }
    let tempHub = topScan.size === 1 ? path.join(temp, [...topScan.keys()][0]) : temp;
    // Eski format fallback'i: temp/skills alt dizini
    if (hub().scanDir(tempHub).size === 0 && !fs.existsSync(path.join(tempHub, EXPORT_LOCK_NAME))) {
      const alt = path.join(temp, 'skills');
      if (fs.existsSync(alt)) tempHub = alt;
      else { console.error('Archive içinde hub dizini bulunamadı'); return 1; }
    }

    // Sınıflandır: protectedNames asla kopyalanmaz; local symlink üzerine yazılmaz.
    const incomingScan = hub().scanDir(tempHub);
    const localScan = hub().scanDir(hubDir);
    const missing = [], different = [], identical = [];
    let skippedProtected = 0, skippedLink = 0;
    for (const name of incomingScan.keys()) {
      if (protectedNames.has(name)) { skippedProtected++; continue; }
      const le = localScan.get(name);
      if (le && le.type === 'symlink') { skippedLink++; continue; }
      if (!le) { missing.push(name); continue; }
      let same = false;
      try {
        same = hub().dirHash(path.join(tempHub, name)) === hub().dirHash(path.join(hubDir, name));
      } catch { same = false; } // throw → different kabul et (güvenli taraf: yedekle + üzerine yaz)
      (same ? identical : different).push(name);
    }
    console.log(`=== wise-skill-hub import-hub (${file}) ===`);
    console.log(`Gelen: ${incomingScan.size} · Local: ${localScan.size}`);
    console.log(`identical: ${identical.length} · missing: ${missing.length} · different: ${different.length} · skipped-protected: ${skippedProtected} · skipped-link: ${skippedLink}`);
    if (missing.length) console.log(`Missing: ${missing.join(', ')}`);
    if (different.length) console.log(`Different: ${different.join(', ')}`);
    if (skippedLink) console.log('Not: local symlink\'ler üzerine yazılmadı (skipped-link).');

    if (!apply) {
      console.log(`\nÖnizleme — uygulamak için: wise-skill-hub import-hub ${file} --apply`);
      return 0;
    }

    const bDir = backupDir !== undefined ? backupDir : defaultBackupDir();
    fs.mkdirSync(hubDir, { recursive: true });
    const imported = [];
    let copyFailed = false;
    for (const name of missing) {
      try {
        fs.cpSync(path.join(tempHub, name), path.join(hubDir, name), { recursive: true });
        imported.push(name);
        console.log(`  + ${name} (missing → kopyalandı)`);
      } catch (e) { copyFailed = true; console.error(`  ✗ ${name}: ${e.message}`); }
    }
    for (const name of different) {
      try {
        const localPath = path.join(hubDir, name);
        if (bDir && fs.existsSync(localPath)) {
          fs.cpSync(localPath, path.join(bDir, 'hub', name), { recursive: true });
          console.log(`  yedek: hub/${name}`);
        }
        fs.rmSync(localPath, { recursive: true, force: true });
        fs.cpSync(path.join(tempHub, name), localPath, { recursive: true });
        imported.push(name);
        console.log(`  ~ ${name} (different → yedeklendi + üzerine yazıldı)`);
      } catch (e) { copyFailed = true; console.error(`  ✗ ${name}: ${e.message}`); }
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
        for (const name of imported) {
          if (!Object.prototype.hasOwnProperty.call(j.skills, name) && Object.prototype.hasOwnProperty.call(incSkills, name)) {
            j.skills[name] = incSkills[name];
          }
        }
        try {
          fs.mkdirSync(path.dirname(lockFile), { recursive: true });
          fs.writeFileSync(lockFile, JSON.stringify(j, null, 2));
          console.log(`Lockfile merge: ${lockFile}`);
        } catch (e) { console.error(`⚠ Lockfile yazılamadı: ${e.message}`); }
      }
    }

    // Sync: yeni hub skill'lerini ajanlara linkle (TESTLERDE fake enjekte edilir — gerçek sync gerçek ajan dizinlerine dokunur).
    let syncCode = 0;
    try {
      syncCode = syncImpl() ?? 0;
    } catch (e) {
      console.error(`⚠ sync adımı hata: ${e.message}`);
      syncCode = 1;
    }
    return syncCode || (copyFailed ? 1 : 0);
  } finally {
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch {}
  }
}

module.exports = {
  PROTECTED, EXPORT_LOCK_NAME,
  defaultTarImpl, tarPlatformArgs, runTarWithFallback,
  cmdExportHub, cmdImportHub,
};
