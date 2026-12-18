'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  resolveConfig, readProjectProfile, validateProjectProfile,
  cmdProjectDetect, cmdProjectApply, cmdProjectReport,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-proj-')); }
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
