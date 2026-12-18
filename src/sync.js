'use strict';
// wise-skill-hub — sync modülü: tarama, plan, uygulama, rapor, sync komutları.
// Config'e duyarlı (resolveConfig / resolveHarnesses); legacy modda davranış korunur.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { resolveConfig, LEGACY_PROTECTED } = require('./config.js');
const { resolveHarnesses, harnessAgents } = require('./harnesses.js');

const HOME = os.homedir();
const PROTECTED = new Set(LEGACY_PROTECTED);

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

// Bir symlink/junction hedefi beklenen hub yolunu mu gösteriyor?
// Windows junction hedefleri "\\?\" veya "\??\" önekiyle dönebilir; normalize edilir.
function isLinkTarget(target, agentDir, expectedPath) {
  if (!target) return false;
  let cleaned = String(target);
  if (cleaned.startsWith('\\\\?\\')) cleaned = cleaned.slice(4);
  else if (cleaned.startsWith('\\??\\')) cleaned = cleaned.slice(4);
  const resolved = path.resolve(agentDir, cleaned);
  if (process.platform === 'win32') {
    return resolved.toLowerCase() === String(expectedPath).toLowerCase();
  }
  return resolved === expectedPath;
}

function planSync({ hub, agents, hubScan, protected: protectedSet = PROTECTED }) {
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
      if (e.type !== 'dir' || protectedSet.has(name) || hubNames.has(name)) continue;
      // Boş klasör kanonik kayıt edilmez: hub'da yoksa wanted kümesine girip
      // diğer ajanlarda dangling junction/symlink üretirdi. (Boş kanonik yine
      // remove-empty alır — dizin işleme geçişi değişmediği için etkilenmez.)
      if (isEmptyDir(path.join(agent.dir, name))) continue;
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
      if (protectedSet.has(name)) { actions.push({ kind: 'skip-protected', agent: agent.name, name }); continue; }
      if (e.type === 'symlink') {
        if (!e.alive && (hubNames.has(name) || canonical.has(name))) {
          actions.push({ kind: 'fix-broken', agent: agent.name, name, target: targetFor(name) });
        } else if (!e.alive) {
          // Ölü link: skill artık hiçbir yerde yok (ör. bir kurulum aracı eski skill'i kaldırdı)
          // → linki kaldır. (12.12.2026 öncesi skip-symlink'e düşüp kırık junction'ı
          // sonsuza kadar bırakıyordu — gerçek v6→v7 temizliğinde 30 kırık junction bulundu.)
          actions.push({ kind: 'remove-broken', agent: agent.name, name });
        } else if (isLinkTarget(e.target, agent.dir, targetFor(name))) {
          actions.push({ kind: 'skip-symlink', agent: agent.name, name });
        } else {
          // Canlı ama başka bir hub'a/kaynağa işaret eden yabancı link: asla dönüştürme/silme.
          actions.push({ kind: 'skip-foreign', agent: agent.name, name });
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
    if (protectedSet.has(name)) continue;
    for (const agent of agents) {
      if (agent.scan.has(name)) continue; // bu ajan için zaten action üretildi (move/convert/skip)
      actions.push({ kind: 'link', agent: agent.name, name, target: targetFor(name) });
    }
  }
  return { actions, drift };
}

function readLock(lockPath) {
  try { return JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { return { skills: {} }; }
}

const ACTION_ORDER = { move: 0, 'remove-empty': 1, convert: 2, 'fix-broken': 3, 'remove-broken': 3, link: 4 };

function executePlan(actions, { hub, agentsByName, backupDir, log = console.log }) {
  const done = [], failed = [];
  const sorted = [...actions].sort((a, b) => (ACTION_ORDER[a.kind] ?? 9) - (ACTION_ORDER[b.kind] ?? 9));
  for (const a of sorted) {
    if (a.kind.startsWith('skip')) continue; // yalnız rapor
    const agentDir = agentsByName[a.agent];
    if (!agentDir) { failed.push(a); continue; }
    const srcPath = path.join(agentDir, a.name);
    const hubPath = path.join(hub, a.name);
    try {
      if (backupDir && (a.kind === 'move' || a.kind === 'convert' || a.kind === 'fix-broken')) {
        if (fs.existsSync(srcPath)) fs.cpSync(srcPath, path.join(backupDir, a.agent, a.name), { recursive: true });
      }
      switch (a.kind) {
        case 'move':
          fs.mkdirSync(path.dirname(hubPath), { recursive: true });
          fs.renameSync(srcPath, hubPath);
          makeLink(hubPath, srcPath);
          break;
        case 'convert':
          fs.rmSync(srcPath, { recursive: true, force: true });
          makeLink(a.target || hubPath, srcPath);
          break;
        case 'fix-broken':
          fs.rmSync(srcPath, { force: true });
          makeLink(a.target || hubPath, srcPath);
          break;
        case 'remove-broken':
          // Ölü link içeriksiz → yedek gerekmez. Windows junction'ında rmSync
          // bazen başarısız olur → rmdirSync fallback.
          try { fs.rmSync(srcPath, { force: true }); } catch { fs.rmdirSync(srcPath); }
          break;
        case 'link':
          fs.mkdirSync(agentDir, { recursive: true });
          makeLink(a.target || hubPath, srcPath);
          break;
        case 'remove-empty':
          fs.rmSync(srcPath, { recursive: true, force: true });
          break;
        default:
          failed.push(a);
          log(`  ✗ ${a.kind} ${a.agent}/${a.name}: bilinmeyen kind`);
          continue; // done/✓ log'una düşmesin (çift kayıt yok)
      }
      done.push(a);
      log(`  ✓ ${a.kind} ${a.agent}/${a.name}`);
    } catch (e) {
      failed.push(a);
      log(`  ✗ ${a.kind} ${a.agent}/${a.name}: ${e.message}`);
    }
  }
  return { done, failed };
}

function defaultBackupDir(homeDir = HOME, date = new Date()) {
  return path.join(homeDir, `wise-skill-hub-backup-${date.toISOString().slice(0, 10)}`);
}

function collectState(resolved = resolveConfig()) {
  const hub = resolved.paths.skillsDir;
  const harnessList = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: resolved.legacy,
  });
  const agents = harnessAgents(harnessList)
    .filter(a => a && typeof a.dir === 'string' && a.dir.length > 0)
    .map(a => ({ name: a.name, dir: a.dir, scan: scanDir(a.dir) }));
  const hubScan = scanDir(hub);
  return { hub, hubScan, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

function cmdReport({ mdPath = null, resolved = resolveConfig(), log = console.log } = {}) {
  const { hub, hubScan, agents } = collectState(resolved);
  const harnessList = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: resolved.legacy,
  });
  const labelById = Object.fromEntries(harnessList.map(h => [h.id, h.label || h.id]));
  const names = new Set([...hubScan.keys(), ...agents.flatMap(a => [...a.scan.keys()])]);
  const rows = [], findings = { drift: [], orphanHub: [], agentOnly: [], brokenSymlink: [] };
  for (const n of [...names].sort()) {
    const inAny = agents.some(a => a.scan.has(n));
    const cells = {};
    for (const a of agents) {
      const e = a.scan.get(n);
      if (!e) { cells[a.name] = '—'; continue; }
      if (e.type === 'symlink') cells[a.name] = e.alive ? '🔗' : '💀';
      else if (hubScan.has(n) && hubScan.get(n).type === 'dir') {
        const same = dirHash(path.join(a.dir, n)) === dirHash(path.join(hub, n));
        cells[a.name] = same ? '📁=aynı' : '📁⚠FARKLI';
        if (!same) findings.drift.push(`${a.name}/${n}`);
      } else cells[a.name] = '📁';
    }
    for (const a of agents) { const e = a.scan.get(n); if (e && e.type === 'symlink' && !e.alive) findings.brokenSymlink.push(`${a.name}/${n}`); }
    if (hubScan.has(n) && !inAny) findings.orphanHub.push(n);
    if (!hubScan.has(n) && inAny) findings.agentOnly.push(n);
    rows.push({ name: n, cells });
  }
  const summary = [`hub ${hubScan.size}`, ...agents.map(a => `${a.name} ${a.scan.size}`), `birleşik ${names.size}`].join(' · ');
  const headerCells = ['Skill', ...agents.map(a => labelById[a.name] || a.name), 'Hub'];
  const lines = [`# wise-skill-hub report`, `_Üretim: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC_`, '', `**Durum:** ${summary}`, '',
    `| ${headerCells.join(' | ')} |`, `|${headerCells.map(() => '---').join('|')}|`];
  for (const r of rows) {
    const cells = [r.name, ...agents.map(a => r.cells[a.name]), hubScan.has(r.name) ? '✓' : '—'];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  lines.push('', '## Bulgular', '', `### Drift (kopya ≠ hub): ${findings.drift.length}`);
  for (const d of findings.drift) lines.push(`- ${d}`);
  if (!findings.drift.length) lines.push('_(yok)_');
  lines.push('', `### Öksüz hub skill'i (hiçbir ajanda yok): ${findings.orphanHub.length}`);
  for (const d of findings.orphanHub) lines.push(`- ${d}`);
  if (!findings.orphanHub.length) lines.push('_(yok)_');
  lines.push('', `### Kırık symlink: ${findings.brokenSymlink.length}`);
  for (const d of findings.brokenSymlink) lines.push(`- ${d}`);
  if (!findings.brokenSymlink.length) lines.push('_(yok)_');
  lines.push('', `### Hub'da olmayan ajan-skill'i: ${findings.agentOnly.length}`);
  for (const d of findings.agentOnly) lines.push(`- ${d}`);
  if (!findings.agentOnly.length) lines.push('_(yok)_');
  const text = lines.join('\n');
  log(text);
  if (mdPath) { fs.writeFileSync(mdPath, text, 'utf8'); log(`\nMarkdown: ${mdPath}`); }
}

function cmdSync({ dryRun = false, resolved = resolveConfig(), log = console.log } = {}) {
  const { hub, hubScan, agents, agentsByName } = collectState(resolved);
  const protectedSet = new Set(resolved.config.protected || []);
  const { actions, drift } = planSync({ hub, agents, hubScan, protected: protectedSet });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  const counts = {};
  for (const a of mutating) counts[a.kind] = (counts[a.kind] || 0) + 1;
  log(`Plan: ${mutating.length} action ${JSON.stringify(counts)}${drift.length ? ` · DRIFT: ${drift.length} (dokunulmadı)` : ''}`);
  for (const a of mutating) log(`  [${dryRun ? 'DRY-RUN' : 'PLAN'}] ${a.kind} ${a.agent}/${a.name}`);
  if (mutating.length === 0) { log('Her şey zaten senkron. ✓'); return 0; }
  if (dryRun) return 0;
  const backupDir = resolved.paths.backupDir;
  log(`\nYedek: ${backupDir}`);
  const { failed } = executePlan(actions, { hub, agentsByName, backupDir, log: (m) => log(m) });
  log(`Bitti: ${failed.length ? failed.length + ' action BAŞARISIZ' : 'tümü tamam'} ✓`);
  return failed.length ? 1 : 0;
}

module.exports = {
  PROTECTED,
  scanDir, dirHash, isEmptyDir, makeLink, isLinkTarget, planSync,
  executePlan, readLock, ACTION_ORDER, defaultBackupDir,
  collectState, cmdReport, cmdSync,
};
