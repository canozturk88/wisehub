#!/usr/bin/env node
'use strict';
// wise-skill-hub — hub (tek doğruluk kaynağı) → ajan dizinleri senkron + güncelleme raporu.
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
  bmadV7Marker: path.join(HOME, '.agents', 'skills', 'bmod-core-tools', 'bmod.toml'),
};
const AGENTS = [
  { name: 'claude', dir: path.join(HOME, '.claude', 'skills') },
  { name: 'opencode', dir: path.join(HOME, '.config', 'opencode', 'skills') },
  { name: 'pi', dir: path.join(HOME, '.pi', 'agent', 'skills') },
];
const PROTECTED = new Set(['aso', 'ego-browser']);
// @latest pin: kullanıcı kararı — 7.x'e geçiş (2026-12-11)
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
      if (PROTECTED.has(name)) { actions.push({ kind: 'skip-protected', agent: agent.name, name }); continue; }
      if (e.type === 'symlink') {
        if (!e.alive && (hubNames.has(name) || canonical.has(name))) {
          actions.push({ kind: 'fix-broken', agent: agent.name, name, target: targetFor(name) });
        } else if (!e.alive) {
          // Ölü link: skill artık hiçbir yerde yok (ör. bmad setup retired'ları sildi)
          // → linki kaldır. (12.12.2026 öncesi skip-symlink'e düşüp kırık junction'ı
          // sonsuza kadar bırakıyordu — gerçek v6→v7 temizliğinde 30 kırık junction bulundu.)
          actions.push({ kind: 'remove-broken', agent: agent.name, name });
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

// --- Task 3: executePlan + komutlar (check/apply Task 4-5'te) ---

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

function defaultBackupDir() {
  return path.join(HOME, `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
}

function collectState() {
  const hubScan = scanDir(P.hub);
  const agents = AGENTS.map(a => ({ name: a.name, dir: a.dir, scan: scanDir(a.dir) }));
  return { hub: P.hub, hubScan, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

function cmdReport({ mdPath } = {}) {
  const { hubScan, agents } = collectState();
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
        const same = dirHash(path.join(a.dir, n)) === dirHash(path.join(P.hub, n));
        cells[a.name] = same ? '📁=aynı' : '📁⚠FARKLI';
        if (!same) findings.drift.push(`${a.name}/${n}`);
      } else cells[a.name] = '📁';
    }
    for (const a of agents) { const e = a.scan.get(n); if (e && e.type === 'symlink' && !e.alive) findings.brokenSymlink.push(`${a.name}/${n}`); }
    if (hubScan.has(n) && !inAny) findings.orphanHub.push(n);
    if (!hubScan.has(n) && inAny) findings.agentOnly.push(n);
    rows.push({ name: n, cells });
  }
  const summary = `hub ${hubScan.size} · claude ${agents[0].scan.size} · opencode ${agents[1].scan.size} · pi ${agents[2].scan.size} · birleşik ${names.size}`;
  const lines = [`# wise-skill-hub report`, `_Üretim: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC_`, '', `**Durum:** ${summary}`, '',
    '| Skill | Claude | opencode | pi | Hub |', '|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| ${r.name} | ${r.cells.claude} | ${r.cells.opencode} | ${r.cells.pi} | ${hubScan.has(r.name) ? '✓' : '—'} |`);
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
  console.log(text);
  if (mdPath) { fs.writeFileSync(mdPath, text, 'utf8'); console.log(`\nMarkdown: ${mdPath}`); }
}

function cmdSync({ dryRun = false } = {}) {
  const { hubScan, agents, agentsByName } = collectState();
  const { actions, drift } = planSync({ hub: P.hub, agents, hubScan });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  const counts = {};
  for (const a of mutating) counts[a.kind] = (counts[a.kind] || 0) + 1;
  console.log(`Plan: ${mutating.length} action ${JSON.stringify(counts)}${drift.length ? ` · DRIFT: ${drift.length} (dokunulmadı)` : ''}`);
  for (const a of mutating) console.log(`  [${dryRun ? 'DRY-RUN' : 'PLAN'}] ${a.kind} ${a.agent}/${a.name}`);
  if (mutating.length === 0) { console.log('Her şey zaten senkron. ✓'); return 0; }
  if (dryRun) return 0;
  const backupDir = defaultBackupDir();
  console.log(`\nYedek: ${backupDir}`);
  const { failed } = executePlan(actions, { hub: P.hub, agentsByName, backupDir, log: (m) => console.log(m) });
  console.log(`Bitti: ${failed.length ? failed.length + ' action BAŞARISIZ' : 'tümü tamam'} ✓`);
  return failed.length ? 1 : 0;
}

// --- Task 4: check komutu (GitHub API + bmad/npm sürüm kontrolü) ---

function repoFromUrl(url) {
  const m = /github\.com[/:]([^/]+)\/([^/.#]+)/.exec(url || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

async function checkUpstream(lockSkills, fetchImpl = fetch) {
  const out = [];
  for (const [name, e] of Object.entries(lockSkills)) {
    const rp = repoFromUrl(e.sourceUrl);
    if (!rp) { out.push({ name, source: e.source, error: 'sourceUrl yok/çözülemedi' }); continue; }
    const rel = (e.skillPath || '').split('/').slice(0, -1).join('/'); // ".../SKILL.md" → dizin
    const q = rel ? `&path=${encodeURIComponent(rel + '/')}` : '';
    const url = `https://api.github.com/repos/${rp.owner}/${rp.repo}/commits?per_page=1${q}`;
    try {
      const res = await fetchImpl(url);
      if (res.status === 403 || res.status === 429) { out.push({ name, source: e.source, error: `GitHub API limit (${res.status})` }); continue; }
      if (!res.ok) { out.push({ name, source: e.source, error: `HTTP ${res.status}` }); continue; }
      const data = await res.json();
      const latest = Array.isArray(data) && data[0];
      if (!latest) { out.push({ name, source: e.source, note: 'upstream yolda commit yok' }); continue; }
      const when = latest.commit && latest.commit.committer && latest.commit.committer.date;
      let outdated = false;
      if (e.commit && latest.sha !== e.commit) outdated = true;
      else if (when && e.updatedAt && new Date(when) > new Date(e.updatedAt)) outdated = true;
      out.push({ name, source: e.source, outdated, localUpdatedAt: e.updatedAt, upstreamDate: when, upstreamSha: latest.sha });
    } catch (err) {
      out.push({ name, source: e.source, error: String((err && err.message) || err) });
    }
  }
  return out;
}

function parseBmadManifest(text) {
  const v = /installation:\s*\n\s+version:\s*([\w.\-]+)/.exec(text);
  const u = /lastUpdated:\s*([\dT:.\-Z]+)/.exec(text);
  return v ? { version: v[1], lastUpdated: u ? u[1] : null } : null;
}

// v7 sürüm işareti: .agents/skills/bmod-core-tools/bmod.toml → [bmod] version (7.x geçişi, 2026-12-11)
function parseBmodToml(text) {
  const sec = /\[bmod\]([\s\S]*?)(?=\n\[|$)/.exec(text);
  const v = /version\s*=\s*"([^"]+)"/.exec(sec ? sec[1] : '');
  return v ? v[1] : null;
}

function checkBmad({ manifestPath = P.bmadManifest, v7Path = P.bmadV7Marker, runImpl } = {}) {
  if (!runImpl) {
    const { spawnSync } = require('child_process');
    runImpl = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  }
  let local = null;
  try { local = parseBmadManifest(fs.readFileSync(manifestPath, 'utf8')); } catch {}
  // v7 önceliği: bmod.toml varsa onun sürümü esastır (manifest.yaml v6 artığıdır)
  try {
    const v7 = parseBmodToml(fs.readFileSync(v7Path, 'utf8'));
    if (v7) local = { version: v7, lastUpdated: null };
  } catch {}
  let latest = null, npmError = null;
  try {
    const r = runImpl('npm', ['view', 'bmad-method', 'version']);
    latest = ((r.stdout || '').trim() || null);
    if (r && r.status !== 0) npmError = `npm view exit ${r.status}`;
  } catch (e) { npmError = String((e && e.message) || e); }
  return {
    local: local ? local.version : null,
    lastUpdated: local ? local.lastUpdated : null,
    latest, npmError,
    outdated: !!(local && latest && local.version !== latest),
  };
}

async function cmdCheck() {
  const lock = readLock(P.lockFile);
  const hubScan = scanDir(P.hub);
  console.log('=== wise-skill-hub check (salt-rapor) ===\n');
  const results = await checkUpstream(lock.skills || {});
  const outdated = results.filter(r => r.outdated);
  const errored = results.filter(r => r.error);
  console.log(`Lock'lu skill'ler: ${results.length} · güncel değil: ${outdated.length} · check edilemedi: ${errored.length}`);
  for (const r of outdated) console.log(`  ⬆ ${r.name} (${r.source}) — yerel: ${r.localUpdatedAt} · upstream: ${r.upstreamDate}`);
  for (const r of errored) console.log(`  ⚠ ${r.name}: ${r.error}`);
  const lockNames = new Set(Object.keys(lock.skills || {}));
  const noSource = [...hubScan.keys()].filter(n => !lockNames.has(n) && !PROTECTED.has(n));
  if (noSource.length) console.log(`\nKaynak kaydı yok (manuel güncelleme): ${noSource.join(', ')}`);
  const b = checkBmad({});
  console.log(`\nbmad: yerel ${b.local || 'bilinmiyor'}${b.lastUpdated ? ` (${b.lastUpdated.slice(0, 10)})` : ''} · npm latest ${b.latest || (b.npmError ? `? (${b.npmError})` : '?')}${b.outdated ? ' ⬆ GÜNCELLEME VAR' : ''}`);
  if (outdated.length) console.log(`\nUygulamak için: wise-skill-hub apply ${outdated.map(r => r.name).join(' ')}`);
  if (b.outdated) console.log(`bmad güncellemesi için: wise-skill-hub apply --bmad`);
  return 0;
}

// --- Task 5: apply komutu (hub yedeği + skills update + bmad reinstall + otomatik senkron) ---

function shellSplit(cmd) {
  // Basit split (tırnak içermeyen komutlar için): "npx bmad-method@latest install" → ['npx','bmad-method@latest','install']
  return cmd.trim().split(/\s+/);
}

async function cmdApply(names, flags, deps = {}) {
  const spawnImpl = deps.spawnImpl || ((cmd, args, opts) => {
    const { spawnSync } = require('child_process');
    return spawnSync(cmd, args || [], { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  });
  const collect = deps.collectStateImpl || collectState;
  const backupDir = deps.backupDir !== undefined ? deps.backupDir : defaultBackupDir();
  console.log('=== wise-skill-hub apply ===');
  // 1) Hub yedeği (güncellenecek skill'ler; isimsiz apply = full update → TÜM hub yedeklenir)
  if (backupDir) {
    const st0 = collect();
    const hub0 = st0.hub || P.hub; // test enjeksiyonu: fake state kendi hub yolunu taşır
    if (names.length) {
      for (const n of names) {
        if (st0.hubScan.has(n) && fs.existsSync(path.join(hub0, n))) {
          fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
          console.log(`  yedek: hub/${n}`);
        }
      }
    } else {
      console.log('Full update — tüm hub yedekleniyor');
      for (const [n, e] of st0.hubScan) {
        // Yalnız dir girdileri; symlink'lerin hedefleri zaten başka yerde (yedeklenmez).
        if (e.type !== 'dir' || !fs.existsSync(path.join(hub0, n))) continue;
        fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
        console.log(`  yedek: hub/${n}`);
      }
    }
  }
  // 2) skills CLI update
  // Spec "Hata yönetimi": CLI/npm başarısız → stderr yazdır, diğer adımlarla devam et, ÇIKIŞ KODU 1.
  let updateFailed = false;
  const args = ['skills', 'update', '-g', '-y'];
  if (names.length) args.push(...names);
  console.log(`\n$ npx ${args.join(' ')}`);
  const r1 = spawnImpl('npx', args, { stdio: 'inherit' });
  if (r1 && r1.status !== 0) { updateFailed = true; console.error(`skills update exit ${r1.status} — senkron adımı yine çalışacak`); }
  // 3) bmad güncellemesi (yalnız --bmad ile; kullanıcı apply'ı elle çalıştırdı = onay)
  if (flags.bmad) {
    console.log(`\n$ ${BMAD_UPDATE_CMD} (installer soruları ekrana gelir; önceki cevaplar hatırlanır)`);
    const parts = shellSplit(BMAD_UPDATE_CMD);
    const r2 = spawnImpl(parts[0], parts.slice(1), { stdio: 'inherit' });
    if (r2 && r2.status !== 0) { updateFailed = true; console.error(`bmad update exit ${r2.status}`); }
  }
  // 4) Otomatik senkron (güncelleme sonrası dosya/link değişimlerini yakala)
  console.log('\n--- senkron adımı ---');
  const state = collect();
  const hub = state.hub || P.hub;
  const { actions } = planSync({ hub, agents: state.agents, hubScan: state.hubScan });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  if (mutating.length) {
    const { failed } = executePlan(actions, { hub, agentsByName: state.agentsByName, backupDir, log: (m) => console.log(m) });
    console.log(`Senkron: ${failed.length ? failed.length + ' başarısız' : 'tamam'} ✓`);
    return (updateFailed || failed.length) ? 1 : 0;
  }
  console.log('Senkron: değişiklik yok ✓');
  return updateFailed ? 1 : 0;
}

// --- Task 6: export-hub / import-hub (makinelar arası hub transferi) ---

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

const EXPORT_LOCK_NAME = '.skill-lock-export.json';

function cmdExportHub({ out, hubDir = P.hub, lockFile = P.lockFile, homeDir = HOME, tarImpl } = {}) {
  tarImpl = tarImpl || defaultTarImpl;
  if (!out) out = path.join(homeDir, `wise-skill-hub-export-${new Date().toISOString().slice(0, 10)}.tar.gz`);
  let st = null;
  try { st = fs.statSync(hubDir); } catch {}
  if (!st || !st.isDirectory()) { console.error(`Hub dizini yok: ${hubDir}`); return 1; }
  // Seçilen basit yol: lockfile'ı hub içine geçici kopyala → tek tar çağrısı → kopyayı sil.
  // Archive yapısı her iki platformda aynı olur: tek üst dizin = hub.
  const lockCopy = path.join(hubDir, EXPORT_LOCK_NAME);
  try {
    if (fs.existsSync(lockFile)) fs.copyFileSync(lockFile, lockCopy);
    const r = tarImpl(tarPlatformArgs(['-czf', out, '-C', path.dirname(hubDir), path.basename(hubDir)]));
    if (!r || r.status !== 0) {
      console.error(`tar başarısız (exit ${r ? r.status : '?'}): ${((r && r.stderr) || '').trim()}`);
      return 1;
    }
    const size = fs.statSync(out).size;
    console.log(`Export tamam: ${out} (${size} bayt, ${scanDir(hubDir).size} hub skill)`);
    return 0;
  } finally {
    try { fs.rmSync(lockCopy, { force: true }); } catch {}
  }
}

function cmdImportHub(file, { apply = false, hubDir = P.hub, lockFile = P.lockFile, tarImpl, backupDir, syncImpl = () => cmdSync({}) } = {}) {
  tarImpl = tarImpl || defaultTarImpl;
  if (!file) { console.error('Kullanım: wise-skill-hub import-hub <dosya> [--apply]'); return 1; }
  let fst = null;
  try { fst = fs.statSync(file); } catch {}
  if (!fst || !fst.isFile()) { console.error(`Dosya yok/geçersiz: ${file}`); return 1; }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'skillsync-import-'));
  try {
    const r = tarImpl(tarPlatformArgs(['-xzf', file, '-C', temp]));
    if (!r || r.status !== 0) {
      console.error(`Extract başarısız (exit ${r ? r.status : '?'}): ${((r && r.stderr) || '').trim()}`);
      return 1;
    }
    // Archive: tek üst dizin (= kaynak hub'ın basename'i) → içine in.
    // Birden çok üst girdi → düz/eski format → temp doğrudan hub dizini.
    const topScan = scanDir(temp);
    if (topScan.size === 0) { console.error('Archive içeriği çözümlenemedi (boş)'); return 1; }
    let tempHub = topScan.size === 1 ? path.join(temp, [...topScan.keys()][0]) : temp;
    // Eski format fallback'i: temp/skills alt dizini
    if (scanDir(tempHub).size === 0 && !fs.existsSync(path.join(tempHub, EXPORT_LOCK_NAME))) {
      const alt = path.join(temp, 'skills');
      if (fs.existsSync(alt)) tempHub = alt;
      else { console.error('Archive içinde hub dizini bulunamadı'); return 1; }
    }

    // Sınıflandır: PROTECTED asla kopyalanmaz; local symlink üzerine yazılmaz.
    const incomingScan = scanDir(tempHub);
    const localScan = scanDir(hubDir);
    const missing = [], different = [], identical = [];
    let skippedProtected = 0, skippedLink = 0;
    for (const name of incomingScan.keys()) {
      if (PROTECTED.has(name)) { skippedProtected++; continue; }
      const le = localScan.get(name);
      if (le && le.type === 'symlink') { skippedLink++; continue; }
      if (!le) { missing.push(name); continue; }
      let same = false;
      try {
        same = dirHash(path.join(tempHub, name)) === dirHash(path.join(hubDir, name));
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
        const j = readLock(lockFile); // bozuk/eksik → {skills:{}} fallback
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

const HELP = `wise-skill-hub — hub → ajan skill senkronu + güncelleme kontrolü

Kullanım:
  wise-skill-hub report [--md <dosya>]   Envanter matrix'i + drift/öksüz/kırık bulguları
  wise-skill-hub check                   Upstream güncelleme raporu (salt-rapor, GitHub API + npm)
  wise-skill-hub apply [--bmad] [isim...] Onaylanan güncellemeleri uygula + senkronla
  wise-skill-hub sync [--dry-run]        Hub→3 ajan senkronu (eksik link, kopya→link, taşınacakları hub'a)
  wise-skill-hub export-hub [dosya]      Hub + lock'u tar.gz olarak dışa aktar (default: ~/wise-skill-hub-export-<tarih>.tar.gz)
  wise-skill-hub import-hub <dosya> [--apply]  Archive'dan hub'ı karşılaştırmalı kur (default salt-rapor; --apply yedekleyip yazar)`;

async function main(argv) {
  const cmd = argv[0];
  const flags = {};
  const rest = [];
  for (const a of argv.slice(1)) { if (a.startsWith('--')) flags[a.slice(2)] = true; else rest.push(a); }
  switch (cmd) {
    case 'report': return cmdReport({ mdPath: rest.length ? rest[0] : null });
    case 'sync': return cmdSync({ dryRun: !!flags['dry-run'] });
    case 'check': return cmdCheck();
    case 'apply': return cmdApply(rest, flags);
    case 'export-hub': return cmdExportHub({ out: rest[0] });
    case 'import-hub':
      if (!rest[0]) { console.error('Kullanım: wise-skill-hub import-hub <dosya> [--apply]'); return 1; }
      return cmdImportHub(rest[0], { apply: !!flags.apply });
    case undefined: case '-h': case '--help': case 'help':
      console.log(HELP); return 0;
    default:
      console.error(`Bilinmeyen komut: ${cmd}\n\n${HELP}`); return 1;
  }
}

module.exports = { HOME, P, AGENTS, PROTECTED, BMAD_UPDATE_CMD, scanDir, dirHash, isEmptyDir, makeLink, planSync,
  executePlan, readLock, collectState, defaultBackupDir, cmdReport, cmdSync,
  repoFromUrl, checkUpstream, parseBmadManifest, parseBmodToml, checkBmad, cmdCheck, cmdApply,
  cmdExportHub, cmdImportHub, main };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code ?? 0; });
}