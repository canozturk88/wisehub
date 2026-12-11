#!/usr/bin/env node
'use strict';
// skill-sync — hub (tek doğruluk kaynağı) → ajan dizinleri senkron + güncelleme raporu.
// Çapraz platform: Windows junction, Unix symlink. Sıfır bağımlılık, Node >= 18.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const HOME = os.homedir();
const P = {
  hub: path.join(HOME, '.agents', 'skills'),
  lockFile: path.join(HOME, '.agents', '.skill-lock.json'),
  bmadManifest: path.join(HOME, '_bmad', '_config', 'manifest.yaml'),
};
const AGENTS = [
  { name: 'claude', dir: path.join(HOME, '.claude', 'skills') },
  { name: 'opencode', dir: path.join(HOME, '.config', 'opencode', 'skills') },
  { name: 'pi', dir: path.join(HOME, '.pi', 'agent', 'skills') },
];
const PROTECTED = new Set(['aso', 'ego-browser']);
const BMAD_UPDATE_CMD = 'npx bmad-method@latest install';

function scanDir(dir) {
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) {
      let target = null;
      try { target = fs.readlinkSync(full); } catch {}
      let alive = false;
      try { fs.statSync(full); alive = true; } catch {}
      map.set(name, { type: 'symlink', target, alive });
    } else if (st.isDirectory()) {
      map.set(name, { type: 'dir', target: null, alive: true });
    }
  }
  return map;
}

function dirHash(dir) {
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { h.update(e.name + '/'); walk(p); }
      else if (e.isFile()) { h.update(e.name); h.update(fs.readFileSync(p)); }
    }
  };
  // Hata yutulmaz: olmayan/eşgüzensüz dizinde throw eder (DRIFT tespiti için gerekli sinyal).
  // Çağıranlar (planSync/cmdReport) dirHash'ı yalnız scanDir'ın doğruladığı dizinler için çağırır.
  walk(dir);
  return h.digest('hex').slice(0, 12);
}

function isEmptyDir(dir) {
  try { return fs.readdirSync(dir).length === 0; } catch { return false; }
}

function makeLink(target, linkPath) {
  try {
    if (process.platform === 'win32') return fs.symlinkSync(target, linkPath, 'junction') || 'junction';
    fs.symlinkSync(target, linkPath);
    return 'symlink';
  } catch (err) {
    // Mevcut hedef ASLA üzerine yazılmaz: EEXIST veya yol zaten varsa hata yay
    // (cpSync fallback'i symlink hedefi çözüp hub'ın üzerine yazabilir).
    if (err && err.code === 'EEXIST') throw err;
    if (fs.existsSync(linkPath)) throw err;
    // Yalnız symlink/junction desteklenmeyen ortamlarda kopyala-geri-düş.
    if (err && ['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS'].includes(err.code)) {
      fs.cpSync(target, linkPath, { recursive: true });
      return 'copy';
    }
    throw err;
  }
}

// --- komutlar Task 2-5'te eklenecek ---

module.exports = { HOME, P, AGENTS, PROTECTED, BMAD_UPDATE_CMD, scanDir, dirHash, isEmptyDir, makeLink };

if (require.main === module) {
  console.log('skill-sync: komutlar Task 2-5\'te eklenecek (şimdilik iskelet).');
}