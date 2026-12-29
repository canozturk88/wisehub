'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, readProjectProfile, validateProjectProfile,
  cmdProjectDetect, cmdProjectApply, cmdProjectReport, buildLock,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-proj-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function linkDir(target, link) {
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); return true; } catch { return false; }
}
function mkWorld() {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\nBody\n');
  write(path.join(hub, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviewer\n---\nBody\n');
  writeJson(path.join(hub, 'mcp', 'pgbot.json'), { command: 'npx', args: ['-y', 'pkg'] });
  writeJson(path.join(hub, 'setups', 'web.json'), {
    name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['node', 'react'], skills: ['alpha'], agents: [], mcp: [],
  });
  writeJson(path.join(hub, 'profiles', 'frontend.json'), {
    version: 1, name: 'frontend', description: 'Frontend profile', tags: ['react', 'typescript'],
    setups: ['web'], skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const project = path.join(home, 'project');
  writeJson(path.join(project, 'package.json'), { dependencies: { react: '^18' } });
  write(path.join(project, 'tsconfig.json'), '{}');
  return { resolved: resolveConfig({ homeDir: home }), home, hub, project };
}

test('project profile şeması + detect: etiketler, eşleşmeler, yerel profil', () => {
  const ok = validateProjectProfile({
    version: 1, profile: 'frontend', tags: ['typescript', 'react', 'react'],
    setups: ['web'], skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data.tags, ['react', 'typescript']);
  for (const bad of [null, { version: 2, profile: 'x', tags: [] }, { version: 1, profile: '../x', tags: [] }, { version: 1, profile: 'x', tags: ['unknown'] }, { version: 1, profile: 'x', tags: [], extra: 1 }]) {
    assert.equal(validateProjectProfile(bad).ok, false, JSON.stringify(bad));
  }

  const { resolved, project, home } = mkWorld();
  const logs = [];
  assert.equal(cmdProjectDetect({ projectDir: project, resolved, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  const res = JSON.parse(logs.join('\n'));
  assert.deepEqual(res.detectedTags, ['node', 'typescript', 'react']);
  assert.equal(res.matches[0].name, 'frontend');
  assert.equal(res.localProfile.exists, false);
  const human = [];
  assert.equal(cmdProjectDetect({ projectDir: project, resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('frontend') || human.join('\n').includes('Hazır'));
  assert.ok(readProjectProfile({ projectDir: project }).exists === false);
  assert.ok(home);
});

test('project apply: preview yazmaz; apply .wise/profile.json yazar/yedekler; symlink reddi', () => {
  const { resolved, project, home } = mkWorld();
  const previewLogs = [];
  assert.equal(cmdProjectApply({ profileName: 'frontend', projectDir: project, resolved, json: true, log: (...a) => previewLogs.push(a.join(' ')) }), 0);
  const preview = JSON.parse(previewLogs.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.file, '.wise/profile.json');
  assert.deepEqual(preview.data, {
    version: 1, profile: 'frontend', tags: ['react', 'typescript'],
    setups: ['web'], skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  assert.ok(!fs.existsSync(path.join(project, '.wise', 'profile.json')));

  const human = [];
  assert.equal(cmdProjectApply({ profileName: 'frontend', projectDir: project, resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('Preview'));
  assert.ok(!fs.existsSync(path.join(project, '.wise', 'profile.json')));

  const applyLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, resolved, json: true,
    log: (...a) => applyLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const applied = JSON.parse(applyLogs.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.backup, null);
  const local = readProjectProfile({ projectDir: project });
  assert.equal(local.exists, true);
  assert.equal(local.valid, true);
  assert.equal(local.data.profile, 'frontend');

  const unchangedLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, resolved, json: true,
    log: (...a) => unchangedLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  assert.equal(JSON.parse(unchangedLogs.join('\n')).applied, false);

  const target = path.join(project, '.wise', 'profile.json');
  const oldContent = '{"version":1,"profile":"frontend","tags":["react"]}\n';
  fs.writeFileSync(target, oldContent);
  const backupLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, resolved, json: true,
    log: (...a) => backupLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const backed = JSON.parse(backupLogs.join('\n'));
  assert.equal(backed.applied, true);
  assert.ok(backed.backup && fs.existsSync(backed.backup));
  assert.equal(fs.readFileSync(backed.backup, 'utf8'), oldContent);
  // 1.20: apply atomik yazar + ezmeyen yedek + tek geri alma kaydı (project apply)
  assert.equal(typeof backed.journal, 'string', 'geri alma kaydı id JSON\'ta');
  const { readJournal } = require('../src/safe-write.js');
  const j = readJournal({ backupDir: path.join(home, 'bk') }).entries.find(e => e.command === 'project apply');
  assert.ok(j, 'project apply günlük kaydı var');
  assert.equal(j.profile, 'frontend');
  assert.deepEqual(j.entries, [{ original: target, backup: backed.backup }]);

  const errs = [];
  assert.equal(cmdProjectApply({ profileName: 'nope', projectDir: project, resolved, errorLog: (...a) => errs.push(a.join(' ')) }), 1);
  assert.equal(cmdProjectApply({ profileName: '../evil', projectDir: project, resolved, errorLog: (...a) => errs.push(a.join(' ')) }), 1);

  const project2 = path.join(home, 'project2');
  fs.mkdirSync(project2, { recursive: true });
  const outside = path.join(home, 'outside-wise');
  fs.mkdirSync(outside, { recursive: true });
  assert.ok(linkDir(outside, path.join(project2, '.wise')), 'dizin linki oluşturulabilmeli');
  const errs2 = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project2, apply: true, resolved,
    errorLog: (...a) => errs2.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 1);
  assert.equal(errs.length, 2);
  assert.equal(errs2.length, 1);
  assert.ok(!fs.existsSync(path.join(outside, 'profile.json')));
});

test('project report: hub profili/eksik referanslar, önerilen setup, bozuk yerel profil', () => {
  const { resolved, project, hub } = mkWorld();
  cmdProjectApply({ profileName: 'frontend', projectDir: project, apply: true, resolved, log: () => {} });
  const logs = [];
  assert.equal(cmdProjectReport({ projectDir: project, resolved, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  const report = JSON.parse(logs.join('\n'));
  assert.equal(report.profileStatus, 'ok');
  assert.equal(report.hubProfile.profile.name, 'frontend');
  assert.deepEqual(report.hubProfile.missing, { setups: [], skills: [], agents: [], mcp: [] });
  assert.deepEqual(report.recommendedSetups, ['web']);
  assert.equal(report.matches[0].name, 'frontend');

  fs.rmSync(path.join(hub, 'agents', 'reviewer.md'));
  const logs2 = [];
  assert.equal(cmdProjectReport({ projectDir: project, resolved, json: true, log: (...a) => logs2.push(a.join(' ')) }), 0);
  const report2 = JSON.parse(logs2.join('\n'));
  assert.deepEqual(report2.hubProfile.missing.agents, ['reviewer']);
  const human = [];
  assert.equal(cmdProjectReport({ projectDir: project, resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('frontend'));

  const project2 = path.join(project, '..', 'project-bad');
  write(path.join(project2, '.wise', 'profile.json'), '{bad json');
  const badRead = readProjectProfile({ projectDir: project2 });
  assert.equal(badRead.exists, true);
  assert.equal(badRead.valid, false);
  assert.equal(badRead.error, 'invalid-json');
  const badLogs = [];
  assert.equal(cmdProjectReport({ projectDir: project2, resolved, json: true, log: (...a) => badLogs.push(a.join(' ')) }), 0);
  const badReport = JSON.parse(badLogs.join('\n'));
  assert.equal(badReport.profileStatus, 'invalid');
  assert.equal(badReport.hubProfile, null);
});

test('project apply --install: preview yazmaz; apply profil + setup kurar; secret sızdırmaz; idempotent', () => {
  const { resolved, project, home, hub } = mkWorld();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeJson(path.join(hub, 'mcp', 'pgbot.json'), {
    command: 'npx', args: ['-y', 'pkg'], env: { API_TOKEN: '${API_TOKEN}' },
  });
  writeJson(path.join(hub, 'setups', 'web.json'), {
    name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['node', 'react'],
    skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const env = { API_TOKEN: 'TOP_SECRET_INSTALL_VALUE' };
  const profileFile = path.join(project, '.wise', 'profile.json');
  const agentFile = path.join(home, '.claude', 'agents', 'reviewer.md');

  const previewLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, install: true, env,
    resolved, json: true, log: (...a) => previewLogs.push(a.join(' ')), errorLog: () => {},
  }), 0);
  const preview = JSON.parse(previewLogs.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.install.applied, false);
  assert.equal(preview.install.locked, false);
  assert.equal(preview.install.setups.length, 1);
  assert.equal(preview.install.setups[0].name, 'web');
  assert.equal(preview.install.setups[0].source, 'hub');
  assert.ok(preview.install.setups[0].actions.some(a => a.kind === 'harness-agent-write' && a.harness === 'claude'));
  assert.ok(preview.install.setups[0].actions.some(a => a.kind === 'harness-mcp-add' && a.harness === 'claude'));
  assert.equal(preview.install.setups[0].result, null);
  assert.ok(!previewLogs.join('\n').includes('TOP_SECRET_INSTALL_VALUE'));
  assert.ok(!fs.existsSync(profileFile));
  assert.ok(!fs.existsSync(agentFile));

  const humanPreview = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, install: true, env,
    resolved, log: (...a) => humanPreview.push(a.join(' ')), errorLog: () => {},
  }), 0);
  assert.ok(humanPreview.join('\n').includes('Preview'));
  assert.ok(humanPreview.join('\n').includes('web'));
  assert.ok(!fs.existsSync(profileFile));

  let syncCalls = 0;
  const applyLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, install: true, env,
    resolved, json: true, log: (...a) => applyLogs.push(a.join(' ')), errorLog: () => {},
    backupDir: path.join(home, 'bk'), syncImpl: () => { syncCalls++; return 0; },
  }), 0);
  const applied = JSON.parse(applyLogs.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.install.applied, true);
  assert.equal(applied.install.failed, 0);
  assert.equal(applied.install.syncCode, 0);
  assert.equal(syncCalls, 1);
  assert.equal(applied.install.setups[0].result.failed.length, 0);
  assert.ok(applied.install.setups[0].result.done.some(a => a.kind === 'harness-mcp-add'));
  assert.ok(!applyLogs.join('\n').includes('TOP_SECRET_INSTALL_VALUE'), 'JSON action config/secret sızdırmaz');
  assert.ok(readProjectProfile({ projectDir: project }).valid);
  assert.ok(fs.existsSync(agentFile));
  const claudeCfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.ok(claudeCfg.mcpServers.pgbot);
  assert.equal(claudeCfg.mcpServers.pgbot.env.API_TOKEN, 'TOP_SECRET_INSTALL_VALUE');

  // İkinci kez: profil değişmedi, setup action'ları identical; yine de başarılı.
  const againLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, install: true, env,
    resolved, json: true, log: (...a) => againLogs.push(a.join(' ')), errorLog: () => {},
    backupDir: path.join(home, 'bk'), syncImpl: () => 0,
  }), 0);
  const again = JSON.parse(againLogs.join('\n'));
  assert.equal(again.applied, false);
  assert.equal(again.install.failed, 0);
  assert.ok(again.install.setups[0].actions.every(a => String(a.kind).includes('identical') || String(a.kind).includes('skip') || String(a.kind).includes('unsupported')));
});

test('project apply --install --locked: eksik lock yazmaz; eşleşen lock çalışır; eksik setup reddedilir', () => {
  const { resolved, project, home, hub } = mkWorld();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const env = { API_TOKEN: 'x' };
  const profileFile = path.join(project, '.wise', 'profile.json');
  const errs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, install: true, locked: true, env,
    resolved, json: true, log: () => {}, errorLog: (...a) => errs.push(a.join(' ')),
    backupDir: path.join(home, 'bk'), syncImpl: () => 0,
  }), 1);
  assert.ok(errs.join('\n').includes('Lock') || errs.join('\n').includes('lock'));
  assert.ok(!fs.existsSync(profileFile));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));

  writeJson(path.join(hub, 'hub.lock.json'), buildLock({ resolved }));
  const okLogs = [];
  assert.equal(cmdProjectApply({
    profileName: 'frontend', projectDir: project, apply: true, install: true, locked: true, env,
    resolved, json: true, log: (...a) => okLogs.push(a.join(' ')), errorLog: () => {},
    backupDir: path.join(home, 'bk'), syncImpl: () => 0,
  }), 0);
  const ok = JSON.parse(okLogs.join('\n'));
  assert.equal(ok.install.locked, true);
  assert.equal(ok.install.failed, 0);
  assert.ok(fs.existsSync(profileFile));

  // Profil setup'ı katalogda yoksa hiçbir şey yazılmaz.
  writeJson(path.join(hub, 'profiles', 'broken-setup.json'), {
    version: 1, name: 'broken-setup', description: 'Broken setup ref', tags: ['react'],
    setups: ['ghost'], skills: [], agents: [], mcp: [],
  });
  const project2 = path.join(home, 'project-broken');
  fs.mkdirSync(project2, { recursive: true });
  const errs2 = [];
  assert.equal(cmdProjectApply({
    profileName: 'broken-setup', projectDir: project2, apply: true, install: true, env,
    resolved, json: true, log: () => {}, errorLog: (...a) => errs2.push(a.join(' ')),
    backupDir: path.join(home, 'bk'), syncImpl: () => 0,
  }), 1);
  assert.ok(errs2.join('\n').includes('ghost'));
  assert.ok(!fs.existsSync(path.join(project2, '.wise', 'profile.json')));
});

test('CLI project apply --install: preview yazmaz; --apply --install profil + setup kurar', () => {
  const { project, home, hub } = mkWorld();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeJson(path.join(hub, 'setups', 'web.json'), {
    name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['node', 'react'],
    skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const bin = path.join(__dirname, '..', 'wisehub.js');
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env, cwd: path.join(__dirname, '..') });
  const preview = run('project', 'apply', 'frontend', project, '--install', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  const pj = JSON.parse(preview.stdout);
  assert.equal(pj.applied, false);
  assert.equal(pj.install.setups[0].name, 'web');
  assert.ok(!fs.existsSync(path.join(project, '.wise', 'profile.json')));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));

  const applied = run('project', 'apply', 'frontend', project, '--apply', '--install', '--json');
  assert.equal(applied.status, 0, applied.stderr);
  const aj = JSON.parse(applied.stdout);
  assert.equal(aj.applied, true);
  assert.equal(aj.install.applied, true);
  assert.equal(aj.install.failed, 0);
  assert.ok(fs.existsSync(path.join(project, '.wise', 'profile.json')));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'alpha')), 'sync skill linkini oluşturdu');
});
