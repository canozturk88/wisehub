#!/usr/bin/env node
'use strict';
// wise-skill-hub — hub (tek doğruluk kaynağı) → ajan dizinleri senkron + güncelleme raporu.
// Çapraz platform: Windows junction, Unix symlink. Sıfır bağımlılık, Node >= 18.
const fs = require('fs');
const path = require('path');
const os = require('os');
const transfer = require('./src/transfer.js');
const config = require('./src/config.js');
const harnesses = require('./src/harnesses.js');
const sync = require('./src/sync.js');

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
// @latest pin: kullanıcı kararı — 7.x'e geçiş (2026-12-11)
const BMAD_UPDATE_CMD = 'npx bmad-method@latest install';

// Sync modülü export'ları (Task 4: src/sync.js'e taşındı; geriye uyumlu re-export)
const {
  PROTECTED, scanDir, dirHash, isEmptyDir, makeLink, isLinkTarget, planSync,
  executePlan, readLock, defaultBackupDir, collectState, cmdReport, cmdSync,
} = sync;

// --- Task 3: check/apply komutları ---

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

// --- Task 6: export-hub / import-hub src/transfer.js'e taşındı (Task 1: modül ayrımı) ---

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
    case 'export-hub': return transfer.cmdExportHub({ out: rest[0] });
    case 'import-hub':
      if (!rest[0]) { console.error('Kullanım: wise-skill-hub import-hub <dosya> [--apply]'); return 1; }
      return transfer.cmdImportHub(rest[0], { apply: !!flags.apply });
    case undefined: case '-h': case '--help': case 'help':
      console.log(HELP); return 0;
    default:
      console.error(`Bilinmeyen komut: ${cmd}\n\n${HELP}`); return 1;
  }
}

module.exports = { HOME, P, AGENTS, PROTECTED, BMAD_UPDATE_CMD, scanDir, dirHash, isEmptyDir, makeLink, isLinkTarget, planSync,
  executePlan, readLock, collectState, defaultBackupDir, cmdReport, cmdSync,
  repoFromUrl, checkUpstream, parseBmadManifest, parseBmodToml, checkBmad, cmdCheck, cmdApply,
  cmdExportHub: transfer.cmdExportHub, cmdImportHub: transfer.cmdImportHub,
  expandHome: config.expandHome, loadJsonFile: config.loadJsonFile, configPaths: config.configPaths,
  mergeConfig: config.mergeConfig, resolveConfig: config.resolveConfig, legacyResolved: config.legacyResolved,
  isLegacyHubRoot: config.isLegacyHubRoot, legacyPaths: config.legacyPaths,
  LEGACY_PROTECTED: config.LEGACY_PROTECTED, LEGACY_UPDATES: config.LEGACY_UPDATES,
  BUILTIN_HARNESSES: harnesses.BUILTIN_HARNESSES, resolveHarnesses: harnesses.resolveHarnesses,
  harnessAgents: harnesses.harnessAgents, main };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code ?? 0; });
}