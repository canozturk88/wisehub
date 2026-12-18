#!/usr/bin/env node
'use strict';
// wise-skill-hub — hub (tek doğruluk kaynağı) → ajan dizinleri senkron + güncelleme raporu.
// Çapraz platform: Windows junction, Unix symlink. Sıfır bağımlılık, Node >= 18.
const path = require('path');
const os = require('os');
const transfer = require('./src/transfer.js');
const config = require('./src/config.js');
const harnesses = require('./src/harnesses.js');
const sync = require('./src/sync.js');
const updates = require('./src/updates.js');
const git = require('./src/git.js');
const messages = require('./src/messages.js');
const initMod = require('./src/init.js');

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

// Updates modülü export'ları (Task 5: src/updates.js'e taşındı; geriye uyumlu re-export)
const {
  repoFromUrl, checkUpstream, parseBmadManifest, parseBmodToml, checkBmad,
  checkUpdate, shellSplit, cmdCheck, cmdApply,
} = updates;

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
  repoFromUrl, checkUpstream, parseBmadManifest, parseBmodToml, checkBmad, shellSplit, checkUpdate, cmdCheck, cmdApply,
  cmdExportHub: transfer.cmdExportHub, cmdImportHub: transfer.cmdImportHub,
  expandHome: config.expandHome, loadJsonFile: config.loadJsonFile, configPaths: config.configPaths,
  mergeConfig: config.mergeConfig, resolveConfig: config.resolveConfig, legacyResolved: config.legacyResolved,
  isLegacyHubRoot: config.isLegacyHubRoot, legacyPaths: config.legacyPaths,
  LEGACY_PROTECTED: config.LEGACY_PROTECTED, LEGACY_UPDATES: config.LEGACY_UPDATES,
  BUILTIN_HARNESSES: harnesses.BUILTIN_HARNESSES, resolveHarnesses: harnesses.resolveHarnesses,
  harnessAgents: harnesses.harnessAgents,
  defaultGitImpl: git.defaultGitImpl, gitClone: git.gitClone, gitPull: git.gitPull, cmdHubPull: git.cmdHubPull,
  MESSAGES: messages.MESSAGES, t: messages.t,
  buildInitConfig: initMod.buildInitConfig, buildHarnessOverrides: initMod.buildHarnessOverrides,
  cmdInit: initMod.cmdInit, cmdHarnesses: initMod.cmdHarnesses, cmdConfig: initMod.cmdConfig,
  main };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code ?? 0; });
}
