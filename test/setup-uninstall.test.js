'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  resolveConfig, cmdSetupInstall,
} = require('../wisehub.js');
const { readJournal } = require('../src/safe-write.js');
// setup-uninstall henüz facade'e eklenmediyse doğrudan modül kullanılır (bkz. docs/reviews/notes/install.md).
const facade = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const uninstall = facade.cmdSetupUninstall ? facade : require('../src/setup-uninstall.js');
const { planSetupUninstall, cmdSetupUninstall } = uninstall;

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-uninstall-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkSkill(dir, name, content) { const d = path.join(dir, 'skills', name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
const AGENT_MD = '---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review code.\n';
const MCP_DEF = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' } };
const ENV = { DATABASE_URL: 'postgres://x' };

// Kaynak setup (public:expo) kurulu bir dünya: skill hub'a kopyalanır + lock, agent/MCP harness'lere yazılır.
function installedWorld({ dirs = ['.claude', '.codex', '.cursor'] } = {}) {
  const home = tmpdir();
  for (const d of dirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1, hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }],
  });
  const r0 = resolveConfig({ homeDir: home });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'expo-skill', '---\nname: expo-skill\ndescription: Expo\nversion: 1.2.3\n---\n\nEXPO\n');
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(src, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(src, 'mcp', 'pgbot.json'), MCP_DEF);
  writeJson(path.join(src, 'setups', 'expo.json'), {
    name: 'expo', description: 'Expo setup', recommendedBy: 'ayse', tags: ['expo'],
    skills: ['expo-skill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const resolved = resolveConfig({ homeDir: home });
  const logs = [];
  const code = cmdSetupInstall({ name: 'public:expo', apply: true, resolved, env: ENV, log: (...a) => logs.push(a.join(' ')), err: () => {}, syncImpl: () => 0 });
  assert.equal(code, 0, logs.join('\n'));
  return { home, company, resolved, hub: company };
}
const kinds = (plan) => plan.actions.map(a => a.kind);

test('setup uninstall: plan kurulumun tersi; önizleme yazmaz; --apply kaldırır + yedekler + günlük + sync', () => {
  const { home, resolved, hub } = installedWorld();
  const claudeCfgPath = path.join(home, '.claude.json');
  // Başka bir sunucu/kayıt korunmalı
  writeJson(claudeCfgPath, { ...JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8')), theme: 'dark', mcpServers: { ...JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8')).mcpServers, other: { command: 'keep' } } });

  const plan = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  assert.equal(plan.ok, true);
  const k = kinds(plan);
  for (const wanted of ['hub-skill-remove', 'harness-agent-remove', 'harness-mcp-remove', 'hub-lock-remove-entries']) {
    assert.ok(k.includes(wanted), `${wanted} planda yok: ${k.join(',')}`);
  }
  assert.equal(k.filter(x => x === 'harness-mcp-remove').length, 3, 'claude + codex + cursor');
  assert.equal(k.filter(x => x === 'harness-agent-remove').length, 2, 'claude + codex (cursor agent desteklemez)');
  assert.ok(k.includes('harness-agent-unsupported'), 'cursor: harness-agent-unsupported');
  assert.ok(fs.existsSync(path.join(hub, 'skills', 'expo-skill')), 'plan yazmaz');

  // Önizleme: hiçbir şey değişmez
  const prevLogs = [];
  assert.equal(cmdSetupUninstall({ name: 'public:expo', resolved, env: ENV, log: (...a) => prevLogs.push(a.join(' ')), err: () => {}, syncImpl: () => 0 }), 0);
  assert.ok(prevLogs.join('\n').includes('--apply'), prevLogs.join('\n'));
  assert.ok(fs.existsSync(path.join(hub, 'skills', 'expo-skill', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));

  // Apply
  const logs = [];
  let syncCalls = 0;
  const code = cmdSetupUninstall({ name: 'public:expo', apply: true, resolved, env: ENV, log: (...a) => logs.push(a.join(' ')), err: () => {}, syncImpl: () => { syncCalls++; return 0; } });
  assert.equal(code, 0, logs.join('\n'));
  assert.equal(syncCalls, 1, 'skill/agent kaldırıldıktan sonra sync çalışır');
  assert.ok(!fs.existsSync(path.join(hub, 'skills', 'expo-skill')), 'hub skill kaldırıldı');
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')), 'claude agent kaldırıldı');
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'agents', 'reviewer.toml')), 'codex agent kaldırıldı');
  const claudeCfg = JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8'));
  assert.equal(claudeCfg.theme, 'dark', 'diğer config anahtarları korunur');
  assert.ok(!claudeCfg.mcpServers.pgbot, 'pgbot kaldırıldı');
  assert.equal(claudeCfg.mcpServers.other.command, 'keep', 'diğer sunucu korunur');
  const codexText = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.ok(!codexText.includes('[mcp_servers.pgbot]'), 'codex TOML girdisi kaldırıldı: ' + codexText);
  const lock = JSON.parse(fs.readFileSync(resolved.paths.lockFile, 'utf8'));
  assert.ok(!lock.skills['expo-skill'], 'lock girdisi kaldırıldı');
  // Hub katalog dosyaları kalır (mcp/<ad>.json, agents/<ad>.md, kaynak setups/<ad>.json)
  assert.ok(fs.existsSync(path.join(hub, 'mcp', 'pgbot.json')), 'hub MCP tanımı kaldı');
  assert.ok(fs.existsSync(path.join(hub, 'agents', 'reviewer.md')), 'hub agent dosyası kaldı');
  const srcSetup = path.join(resolved.paths.sourcesDir, 'public', 'setups', 'expo.json');
  assert.ok(fs.existsSync(srcSetup), 'setup tanımı kaldı (setup yine listelenir/kurulabilir)');
  // Yedekler: hub/<skill> (tree), uninstall/<harness>/<dosya>
  const bk = resolved.paths.backupDir;
  assert.ok(fs.readFileSync(path.join(bk, 'hub', 'expo-skill', 'SKILL.md'), 'utf8').includes('EXPO'), 'skill ağacı yedeklendi');
  assert.equal(fs.readFileSync(path.join(bk, 'uninstall', 'claude', 'reviewer.md'), 'utf8'), AGENT_MD);
  assert.ok(fs.existsSync(path.join(bk, 'uninstall', 'claude', '.claude.json')));
  assert.ok(fs.existsSync(path.join(bk, 'uninstall', 'codex', 'config.toml')));
  assert.ok(fs.existsSync(path.join(bk, 'hub', '.skill-lock.json')), 'lock yedeklendi');
  // Tek geri alma kaydı
  const journal = readJournal({ backupDir: bk });
  const rec = journal.entries.find(e => e.command === 'setup uninstall');
  assert.ok(rec, 'setup uninstall günlük kaydı var: ' + journal.entries.map(e => e.command).join(','));
  assert.equal(rec.setup, 'expo');
  const originals = rec.entries.map(e => e.original).sort();
  for (const p of [path.join(hub, 'skills', 'expo-skill'), path.join(home, '.claude', 'agents', 'reviewer.md'), claudeCfgPath, path.join(home, '.codex', 'config.toml')]) {
    assert.ok(originals.includes(p), `günlükte ${p}`);
  }
  assert.equal(rec.entries.filter(e => e.original === claudeCfgPath).length, 1, 'aynı config dosyası bir kez yedeklenir');
  assert.ok(logs.some(l => l.includes('Uninstalled expo')), logs.join('\n'));

  // İkinci uninstall: her şey absent, hiçbir şey değişmez, exit 0
  const plan2 = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  assert.ok(!kinds(plan2).some(x => x.endsWith('-remove') || x === 'hub-lock-remove-entries'), kinds(plan2).join(','));
  assert.ok(kinds(plan2).includes('harness-mcp-absent') && kinds(plan2).includes('harness-agent-absent'), kinds(plan2).join(','));
  assert.ok(!kinds(plan2).some(x => x.startsWith('hub-skill')), 'lock kaydı kalmadı → skill artık bu setup\'a ait değil');
  assert.equal(cmdSetupUninstall({ name: 'public:expo', apply: true, resolved, env: ENV, log: () => {}, err: () => {}, syncImpl: () => 0 }), 0);
});

test('setup uninstall: değiştirilmiş skill/agent/MCP asla silinmez (skip-modified); lock girdisi korunur', () => {
  const { home, resolved, hub } = installedWorld({ dirs: ['.claude', '.codex'] });
  fs.writeFileSync(path.join(hub, 'skills', 'expo-skill', 'SKILL.md'), 'MODIFIED\n');
  fs.writeFileSync(path.join(home, '.claude', 'agents', 'reviewer.md'), AGENT_MD.replace('You review code.', 'EDITED'));
  const claudeCfgPath = path.join(home, '.claude.json');
  const cfg = JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8'));
  cfg.mcpServers.pgbot.command = 'changed';
  writeJson(claudeCfgPath, cfg);

  const plan = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  const k = kinds(plan);
  assert.ok(k.includes('hub-skill-skip-modified') && !k.includes('hub-skill-remove'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-agent-skip-modified' && a.harness === 'claude'), 'değişen claude agent skip-modified');
  assert.ok(!plan.actions.some(a => a.kind === 'harness-agent-remove' && a.harness === 'claude'), 'değişen agent kaldırılmaz');
  assert.ok(plan.actions.some(a => a.kind === 'harness-agent-remove' && a.harness === 'codex'), 'değişmeyen codex agent kaldırılır');
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-skip-modified' && a.harness === 'claude'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-remove' && a.harness === 'codex'));
  assert.ok(!k.includes('hub-lock-remove-entries'), 'skill korunduğu için lock girdisi korunur');

  const logs = [];
  assert.equal(cmdSetupUninstall({ name: 'public:expo', apply: true, resolved, env: ENV, log: (...a) => logs.push(a.join(' ')), err: () => {}, syncImpl: () => 0 }), 0);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'expo-skill', 'SKILL.md'), 'utf8'), 'MODIFIED\n');
  assert.ok(fs.readFileSync(path.join(home, '.claude', 'agents', 'reviewer.md'), 'utf8').includes('EDITED'));
  assert.equal(JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8')).mcpServers.pgbot.command, 'changed');
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'agents', 'reviewer.toml')), 'codex agent kaldırıldı');
  const lock = JSON.parse(fs.readFileSync(resolved.paths.lockFile, 'utf8'));
  assert.equal(lock.skills['expo-skill'].source, 'setup:expo');
  assert.ok(logs.join('\n').includes('modified'), logs.join('\n'));
});

test('setup uninstall: sha256\'sız eski lock girdisi → skip-unknown-content; yabancı kaynak → skip-foreign; env eksik → skip-env; symlink → skip-link', () => {
  const { home, resolved, hub } = installedWorld({ dirs: ['.claude'] });
  const lockFile = resolved.paths.lockFile;
  // (1) eski CLI kaydı: sha256 yok
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  delete lock.skills['expo-skill'].sha256;
  writeJson(lockFile, lock);
  let plan = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  assert.ok(kinds(plan).includes('hub-skill-skip-unknown-content') && !kinds(plan).includes('hub-skill-remove'));
  assert.ok(!kinds(plan).includes('hub-lock-remove-entries'));
  // (2) başka setup'ın skill'i
  lock.skills['expo-skill'].sha256 = 'x';
  lock.skills['expo-skill'].source = 'setup:other';
  writeJson(lockFile, lock);
  plan = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  assert.ok(kinds(plan).includes('hub-skill-skip-foreign'));
  // (3) env eksik → MCP karşılaştırılamaz, hiçbir şey yazılmaz
  lock.skills['expo-skill'].source = 'setup:expo';
  writeJson(lockFile, lock);
  plan = planSetupUninstall({ resolved, name: 'public:expo', env: {} });
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-skip-env' && a.vars.includes('DATABASE_URL')));
  assert.ok(!kinds(plan).includes('harness-mcp-remove'));
  // (4) hub skill'i symlink → dokunulmaz
  rmTree(path.join(hub, 'skills', 'expo-skill'));
  const outside = path.join(home, 'outside-skill');
  mkSkill(path.dirname(outside), 'outside-skill', 'OUTSIDE');
  fs.symlinkSync(path.join(home, 'skills', 'outside-skill'), path.join(hub, 'skills', 'expo-skill'), process.platform === 'win32' ? 'junction' : 'dir');
  plan = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  assert.ok(kinds(plan).includes('hub-skill-skip-link'));
  assert.equal(cmdSetupUninstall({ name: 'public:expo', apply: true, resolved, env: ENV, log: () => {}, err: () => {}, syncImpl: () => 0 }), 0);
  assert.ok(fs.lstatSync(path.join(hub, 'skills', 'expo-skill')).isSymbolicLink(), 'symlink korundu');
  assert.equal(fs.readFileSync(path.join(home, 'skills', 'outside-skill', 'SKILL.md'), 'utf8'), 'OUTSIDE');
});

test('setup uninstall: bilinmeyen setup → setup-not-found exit 1; --json tek JSON; geçersiz ad da not-found', () => {
  const { resolved } = installedWorld();
  const errs = [];
  assert.equal(cmdSetupUninstall({ name: 'nope', resolved, env: ENV, log: () => {}, err: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.join('\n').includes('nope'));
  assert.deepEqual(planSetupUninstall({ resolved, name: 'nope' }), { ok: false, error: 'setup-not-found' });
  const jLogs = [];
  assert.equal(cmdSetupUninstall({ name: 'nope', resolved, json: true, log: (...a) => jLogs.push(a.join(' ')), err: () => {} }), 1);
  assert.deepEqual(JSON.parse(jLogs.join('\n')), { ok: false, error: 'setup-not-found', name: 'nope' });
  assert.equal(cmdSetupUninstall({ name: '../evil', resolved, log: () => {}, err: () => {} }), 1);

  // --json önizleme: eylem listesi + applied:false
  const pLogs = [];
  assert.equal(cmdSetupUninstall({ name: 'public:expo', resolved, env: ENV, json: true, log: (...a) => pLogs.push(a.join(' ')), err: () => {} }), 0);
  const preview = JSON.parse(pLogs.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.name, 'expo');
  assert.ok(preview.actions.some(a => a.kind === 'hub-skill-remove'));
  assert.deepEqual(preview.done, []);
  const aLogs = [];
  assert.equal(cmdSetupUninstall({ name: 'public:expo', apply: true, resolved, env: ENV, json: true, log: (...a) => aLogs.push(a.join(' ')), err: () => {}, syncImpl: () => 0 }), 0);
  const applied = JSON.parse(aLogs.join('\n'));
  assert.equal(applied.applied, true);
  assert.ok(applied.done.some(a => a.kind === 'hub-skill-remove'));
  assert.ok(applied.backups.length >= 3);
  assert.equal(applied.syncCode, 0);
});

test('setup uninstall: bozuk harness MCP config → mcp-config-invalid, exit 1, hiçbir şey kaldırılmaz', () => {
  const { home, resolved, hub } = installedWorld({ dirs: ['.claude'] });
  fs.writeFileSync(path.join(home, '.claude.json'), '{ bozuk');
  const plan = planSetupUninstall({ resolved, name: 'public:expo', env: ENV });
  assert.ok(kinds(plan).includes('mcp-config-invalid'));
  const code = cmdSetupUninstall({ name: 'public:expo', apply: true, resolved, env: ENV, log: () => {}, err: () => {} });
  assert.equal(code, 1);
  assert.ok(fs.existsSync(path.join(hub, 'skills', 'expo-skill', 'SKILL.md')), 'hata varken hiçbir şey kaldırılmaz');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  assert.equal(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'), '{ bozuk');
});
