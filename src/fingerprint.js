'use strict';
// wisehub — tek içerik parmak izi: dizindeki düzenli dosyaların sıralı göreli yolu + sha256'ı.
// Sıfır bağımlılık, Node >= 22. Sadece okur; hiçbir dosya yazmaz, symlink izlemez.
//
//   fingerprintDir(dir)                     → 64 hex (hub.lock.json sha256 ile aynı şema)
//   fingerprintDir(dir, { bytes: true })    → Buffer (ham digest)
//   fingerprintDir(dir, { details: true })  → { hash, files:[{rel,sha256,size}], skipped:{dot,symlink,unreadable,dir} }
//
// sync.dirHash ile versioning.fingerprintSkillDir'in ortak tanımıdır (Y2):
//  - gizli adlar ('.' ile başlayan) atlanır        → .DS_Store kopyayı "drift" göstermez
//  - symlink/junction ve düzenli olmayan girdiler atlanır (içerik okunmaz)
//  - okunamayan dosya → 'unreadable' işareti ile hash'lenir (sessiz yutulmaz)
//  - kök dizin okunamıyorsa hata yayılır (dirHash'in ENOENT sinyali korunur); alt dizin hatası sayılır ve atlanır
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function emptySkipped() {
  return { dot: 0, symlink: 0, unreadable: 0, dir: 0 };
}

function hasIgnoredEntries(skipped) {
  const s = skipped || emptySkipped();
  return s.dot + s.symlink + s.unreadable + s.dir > 0;
}

function fingerprintDir(dir, { bytes = false, details = false } = {}) {
  const files = [];
  const skipped = emptySkipped();
  const walk = (d, relParts) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (err) {
      if (relParts.length === 0) throw err; // kök: sinyal kaybolmasın (ENOENT vb.)
      skipped.dir += 1;
      return;
    }
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      if (!entry) continue;
      if (entry.name.startsWith('.')) { skipped.dot += 1; continue; }
      const full = path.join(d, entry.name);
      let st;
      try { st = fs.lstatSync(full); } catch { skipped.unreadable += 1; continue; }
      if (st.isSymbolicLink()) { skipped.symlink += 1; continue; }
      const next = [...relParts, entry.name];
      if (st.isDirectory()) { walk(full, next); continue; }
      if (!st.isFile()) { skipped.symlink += 1; continue; } // socket/fifo vb. düzenli olmayan girdi
      let hash;
      try {
        hash = sha256Hex(fs.readFileSync(full));
      } catch {
        hash = 'unreadable';
      }
      files.push({ rel: next.join('/'), hash, size: st.size });
    }
  };
  walk(dir, []);
  files.sort((a, b) => compareStrings(a.rel, b.rel));
  const digest = crypto.createHash('sha256')
    .update(Buffer.from(files.map((f) => `${f.rel}\0${f.hash}`).join('\n'), 'utf8'))
    .digest();
  if (details) return { hash: digest.toString('hex'), files, skipped, ignored: hasIgnoredEntries(skipped) };
  return bytes ? digest : digest.toString('hex');
}

module.exports = { fingerprintDir, hasIgnoredEntries };
