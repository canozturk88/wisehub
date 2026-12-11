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

function planSync({ hub, agents, hubScan }) {
  const actions = [];
  const drift = [];
  const hubNames = new Set(hubScan.keys());
  const hubHash = new Map();
  for (const [n, e] of hubScan) {
    if (e.type === 'dir') hubHash.set(n, dirHash(path.join(hub, n)));
  }
  // Hub'da olmayan isimler için kanonik kaynak: alfabetik ilk ajandaki gerçek klasör
  const canonical = new Map(); // name -> { agent, dir }
  const agentOrder = [...agents].sort((a, b) => a.name.localeCompare(b.name));
  for (const agent of agentOrder) {
    for (const [name, e] of agent.scan) {
      if (e.type !== 'dir' || PROTECTED.has(name) || hubNames.has(name)) continue;
      if (!canonical.has(name)) canonical.set(name, { agent: agent.name, dir: path.join(agent.dir, name) });
    }
  }
  const baseHash = (name) => {
    if (hubHash.has(name)) return hubHash.get(name);
    if (canonical.has(name)) return dirHash(canonical.get(name).dir);
    return null;
  };
  const targetFor = (name) => path.join(hub, name);

  for (const agent of agents) {
    for (const [name, e] of agent.scan) {
      if (PROTECTED.has(name)) { actions.push({ kind: 'skip-protected', agent: agent.name, name }); continue; }
      if (e.type === 'symlink') {
        if (!e.alive && (hubNames.has(name) || canonical.has(name))) {
          actions.push({ kind: 'fix-broken', agent: agent.name, name, target: targetFor(name) });
        } else {
          actions.push({ kind: 'skip-symlink', agent: agent.name, name });
        }
        continue;
      }
      // type === 'dir'
      if (isEmptyDir(path.join(agent.dir, name))) { actions.push({ kind: 'remove-empty', agent: agent.name, name }); continue; }
      const inHub = hubNames.has(name);
      const isCanon = canonical.has(name) && canonical.get(name).agent === agent.name && !inHub;
      if (inHub || canonical.has(name)) {
        const bh = baseHash(name);
        const ah = dirHash(path.join(agent.dir, name));
        if (bh === ah) {
          actions.push(isCanon ? { kind: 'move', agent: agent.name, name } : { kind: 'convert', agent: agent.name, name, target: targetFor(name) });
        } else {
          actions.push({ kind: 'skip-drift', agent: agent.name, name });
          drift.push({ agent: agent.name, name });
        }
      }
    }
  }
  // Eksik linkler: hub + kanonik isimler için, ajan dizininde hiç yoksa
  const wanted = new Set([...hubNames, ...canonical.keys()]);
  for (const name of wanted) {
    if (PROTECTED.has(name)) continue;
    for (const agent of agents) {
      if (agent.scan.has(name)) continue; // bu ajan için zaten action üretildi (move/convert/skip)
      actions.push({ kind: 'link', agent: agent.name, name, target: targetFor(name) });
    }
  }
  return { actions, drift };
}

module.exports = { HOME, P, AGENTS, PROTECTED, BMAD_UPDATE_CMD, scanDir, dirHash, isEmptyDir, makeLink, planSync };

if (require.main === module) {
  console.log('skill-sync: komutlar Task 2-5\'te eklenecek (şimdilik iskelet).');
}