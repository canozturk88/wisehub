'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, validateProfile, collectProfiles, missingReferences,
  matchProfiles, cmdProfileList, cmdProfileShow, cmdProfileMatch, cmdProfileCreate,
  PROFILE_VERSION,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-prof-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function linkDir(target, link) {
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); return true; } catch { return false; }
}
function mkHub(profiles = {}, extra = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  for (const [name, content] of Object.entries(profiles)) {
    if (typeof content === 'string') write(path.join(hub, 'profiles', name), content);
    else writeJson(path.join(hub, 'profiles', name), content);
  }
  for (const [rel, content] of Object.entries(extra)) {
    if (typeof content === 'string') write(path.join(hub, rel), content);
    else writeJson(path.join(hub, rel), content);
  }
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
const profile = (name, over = {}) => ({
  version: 1, name, description: `${name} profile`, tags: ['node'],
  setups: [], skills: [], agents: [], mcp: [], ...over,
});

test('profile validate + collect: şema, normalizasyon, geçersizler, symlink/hidden atlama', () => {
  const ok = validateProfile({
    version: 1, name: 'web', description: ' Web app ', tags: ['react', 'node', 'react'],
    setups: ['b', 'a', 'a'], skills: ['s1'], agents: ['rev'], mcp: ['pg'], notes: 'note',
  }, { expectedName: 'web' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.profile, {
    version: 1, name: 'web', description: 'Web app', tags: ['node', 'react'],
    setups: ['a', 'b'], skills: ['s1'], agents: ['rev'], mcp: ['pg'], notes: 'note',
  });
  assert.equal(PROFILE_VERSION, 1);
  for (const [bad, opts] of [
    [null, {}],
    [{ version: 2, name: 'web', description: 'd', tags: ['node'] }, {}],
    [{ version: 1, name: 'web', description: 'd', tags: ['node'], extra: 1 }, {}],
    [{ version: 1, name: 'web', description: '   ', tags: ['node'] }, {}],
    [{ version: 1, name: 'web', description: 'd', tags: [] }, {}],
    [{ version: 1, name: 'web', description: 'd', tags: ['unknown-tag'] }, {}],
    [{ version: 1, name: 'web', description: 'd', tags: ['node'], skills: ['../evil'] }, {}],
    [{ version: 1, name: 'web', description: 'd', tags: ['node'], notes: 5 }, {}],
    [profile('other'), { expectedName: 'web' }],
  ]) {
    const r = validateProfile(bad, opts);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(typeof r.error, 'string');
  }

  const { resolved, home } = mkHub({
    'good.json': profile('good', { tags: ['react'] }),
    'bad.json': profile('wrong-name'),
    'broken.json': '{not json',
    '.hidden.json': profile('hidden'),
  });
  const outside = path.join(home, 'outside-prof');
  fs.mkdirSync(outside, { recursive: true });
  assert.ok(linkDir(outside, path.join(resolved.paths.profilesDir, 'linked.json')), 'dizin linki oluşturulabilmeli');
  const entries = collectProfiles({ resolved });
  assert.deepEqual(entries.map((e) => e.name), ['bad', 'broken', 'good']);
  assert.equal(entries[0].valid, false);
  assert.equal(entries[1].valid, false);
  assert.equal(entries[2].valid, true);
  assert.equal(entries[2].file, 'profiles/good.json');
  assert.deepEqual(entries[2].profile.tags, ['react']);
  const empty = mkHub();
  assert.deepEqual(collectProfiles({ resolved: empty.resolved }), []);
});

test('profile list + show: JSON/human, eksik referanslar, hata kodları', () => {
  const { resolved } = mkHub({
    'full.json': profile('full', {
      tags: ['react', 'node'],
      setups: ['web', 'nope-setup'],
      skills: ['alpha', 'nope-skill'],
      agents: ['reviewer', 'nope-agent'],
      mcp: ['pgbot', 'nope-mcp'],
      notes: 'Use for web apps',
    }),
  }, {
    'setups/web.json': { name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['react', 'node'], skills: ['alpha'], agents: [], mcp: [] },
    'skills/alpha/SKILL.md': '---\nname: alpha\ndescription: Alpha\n---\nBody\n',
    'agents/reviewer.md': '---\nname: reviewer\ndescription: R\n---\nBody\n',
    'mcp/pgbot.json': { command: 'npx', args: ['-y', 'pkg'] },
  });

  const listJson = [];
  assert.equal(cmdProfileList({ resolved, json: true, log: (...a) => listJson.push(a.join(' ')) }), 0);
  const listed = JSON.parse(listJson.join('\n'));
  assert.deepEqual(Object.keys(listed), ['profiles']);
  assert.equal(listed.profiles.length, 1);
  assert.equal(listed.profiles[0].profile.name, 'full');

  const listHuman = [];
  assert.equal(cmdProfileList({ resolved, log: (...a) => listHuman.push(a.join(' ')) }), 0);
  assert.ok(listHuman.join('\n').includes('full'));
  const empty = mkHub();
  const emptyLogs = [];
  assert.equal(cmdProfileList({ resolved: empty.resolved, log: (...a) => emptyLogs.push(a.join(' ')) }), 0);
  assert.ok(emptyLogs.join('\n').length > 0);

  const missing = missingReferences({ resolved, profile: collectProfiles({ resolved })[0].profile });
  assert.deepEqual(missing, {
    setups: ['nope-setup'], skills: ['nope-skill'], agents: ['nope-agent'], mcp: ['nope-mcp'],
  });

  const showJson = [];
  assert.equal(cmdProfileShow({ name: 'full', resolved, json: true, log: (...a) => showJson.push(a.join(' ')) }), 0);
  const shown = JSON.parse(showJson.join('\n'));
  assert.equal(shown.profile.name, 'full');
  assert.deepEqual(shown.missing, missing);
  const showHuman = [];
  assert.equal(cmdProfileShow({ name: 'full', resolved, log: (...a) => showHuman.push(a.join(' ')) }), 0);
  assert.ok(showHuman.join('\n').includes('Missing references'));

  const errs = [];
  assert.equal(cmdProfileShow({ name: 'nope', resolved, errorLog: (...a) => errs.push(a.join(' ')) }), 1);
  assert.equal(cmdProfileShow({ name: '../evil', resolved, errorLog: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.length === 2);

  const invalidHub = mkHub({ 'bad.json': profile('wrong') });
  const err2 = [];
  assert.equal(cmdProfileShow({ name: 'bad', resolved: invalidHub.resolved, errorLog: (...a) => err2.push(a.join(' ')) }), 1);
  assert.ok(err2.length === 1);
});

test('profile match: etiket eşleştirme, skor/exact sıralaması, JSON/human', () => {
  const { resolved, home } = mkHub({
    'frontend.json': profile('frontend', { description: 'Frontend profile', tags: ['react', 'typescript'], setups: ['web'] }),
    'backend.json': profile('backend', { tags: ['dotnet', 'postgres'] }),
    'node-base.json': profile('node-base', { tags: ['node'] }),
    'fullstack.json': profile('fullstack', { tags: ['node', 'react'] }),
  });
  const project = path.join(home, 'project');
  writeJson(path.join(project, 'package.json'), { dependencies: { react: '^18' } });
  write(path.join(project, 'tsconfig.json'), '{}');

  const res = matchProfiles({ resolved, projectDir: project });
  assert.deepEqual(res.detectedTags, ['node', 'typescript', 'react']);
  assert.deepEqual(res.matches.map((m) => m.name), ['frontend', 'fullstack', 'node-base']);
  const front = res.matches[0];
  assert.equal(front.score, 2);
  assert.equal(front.exact, true);
  assert.deepEqual(front.matchedTags, ['react', 'typescript']);
  assert.deepEqual(front.missingTags, []);
  const full = res.matches[1];
  assert.equal(full.score, 2);
  assert.equal(full.exact, true);
  assert.deepEqual(full.matchedTags, ['node', 'react']);
  assert.deepEqual(full.missingTags, []);
  const base = res.matches[2];
  assert.equal(base.score, 1);
  assert.equal(base.exact, true);

  const logs = [];
  assert.equal(cmdProfileMatch({ projectDir: project, resolved, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  assert.deepEqual(JSON.parse(logs.join('\n')), res);
  const human = [];
  assert.equal(cmdProfileMatch({ projectDir: project, resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('frontend'));

  const nodeOnly = path.join(home, 'node-only');
  writeJson(path.join(nodeOnly, 'package.json'), {});
  const res2 = matchProfiles({ resolved, projectDir: nodeOnly });
  assert.deepEqual(res2.detectedTags, ['node']);
  assert.deepEqual(res2.matches.map((m) => m.name), ['node-base', 'fullstack']);
  assert.equal(res2.matches[0].exact, true);
  assert.equal(res2.matches[1].exact, false);

  const emptyDir = path.join(home, 'empty');
  fs.mkdirSync(emptyDir, { recursive: true });
  const emptyLogs = [];
  assert.equal(cmdProfileMatch({ projectDir: emptyDir, resolved, log: (...a) => emptyLogs.push(a.join(' ')) }), 0);
  assert.ok(emptyLogs.join('\n').length > 0);
  const resEmpty = matchProfiles({ resolved, projectDir: emptyDir });
  assert.deepEqual(resEmpty.detectedTags, []);
  assert.deepEqual(resEmpty.matches, []);
});

test('profile create: preview yazmaz; apply yazar/yedekler; symlink/boş proje/geçersiz ad reddi', () => {
  const { resolved, home } = mkHub({}, {
    'setups/web.json': { name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['node', 'react'], skills: [], agents: [], mcp: [] },
  });
  const project = path.join(home, 'project');
  writeJson(path.join(project, 'package.json'), { dependencies: { react: '^18' } });
  write(path.join(project, 'tsconfig.json'), '{}');

  const previewLogs = [];
  assert.equal(cmdProfileCreate({
    name: 'web-front', projectDir: project, resolved, json: true,
    log: (...a) => previewLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const preview = JSON.parse(previewLogs.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.backup, null);
  assert.equal(preview.file, 'profiles/web-front.json');
  assert.deepEqual(preview.profile.tags, ['node', 'react', 'typescript']);
  assert.deepEqual(preview.profile.setups, ['web']);
  assert.ok(!fs.existsSync(path.join(resolved.paths.profilesDir, 'web-front.json')));

  const humanPreview = [];
  assert.equal(cmdProfileCreate({
    name: 'web-front', projectDir: project, resolved,
    log: (...a) => humanPreview.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  assert.ok(humanPreview.join('\n').includes('Preview'));
  assert.ok(!fs.existsSync(path.join(resolved.paths.profilesDir, 'web-front.json')));

  const applyLogs = [];
  assert.equal(cmdProfileCreate({
    name: 'web-front', projectDir: project, apply: true, resolved, json: true,
    log: (...a) => applyLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const applied = JSON.parse(applyLogs.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.backup, null);
  const target = path.join(resolved.paths.profilesDir, 'web-front.json');
  assert.ok(fs.existsSync(target));
  const collected = collectProfiles({ resolved });
  assert.equal(collected.length, 1);
  assert.equal(collected[0].valid, true);
  assert.deepEqual(collected[0].profile.setups, ['web']);

  const oldContent = '{"version":1,"name":"web-front","description":"old","tags":["node"]}\n';
  fs.writeFileSync(target, oldContent);
  const apply2Logs = [];
  assert.equal(cmdProfileCreate({
    name: 'web-front', projectDir: project, apply: true, resolved, json: true,
    log: (...a) => apply2Logs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const applied2 = JSON.parse(apply2Logs.join('\n'));
  assert.equal(applied2.applied, true);
  assert.equal(applied2.backup, path.join(home, 'bk', 'hub', 'profiles', 'web-front.json'));
  assert.equal(fs.readFileSync(applied2.backup, 'utf8'), oldContent);
  // 1.20: apply atomik yazar + ezmeyen yedek + tek geri alma kaydı (profile create)
  assert.equal(typeof applied2.journal, 'string', 'geri alma kaydı id JSON cikticisinda');
  const { readJournal } = require('../src/safe-write.js');
  const j = readJournal({ backupDir: path.join(home, 'bk') }).entries.find(e => e.command === 'profile create');
  assert.ok(j, 'profile create günlük kaydı var');
  assert.equal(j.profile, 'web-front');
  assert.deepEqual(j.entries, [{ original: target, backup: applied2.backup }]);
  assert.deepEqual(j.created, []);
  const first = readJournal({ backupDir: path.join(home, 'bk') }).entries.filter(e => e.command === 'profile create');
  assert.ok(first.some(e => e.created.length === 1 && e.created[0] === target), 'ilk yazım created kaydı taşır');

  const unchangedLogs = [];
  assert.equal(cmdProfileCreate({
    name: 'web-front', projectDir: project, apply: true, resolved, json: true,
    log: (...a) => unchangedLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const unchanged = JSON.parse(unchangedLogs.join('\n'));
  assert.equal(unchanged.applied, false);
  assert.equal(unchanged.backup, null);

  const noTags = path.join(home, 'empty-proj');
  fs.mkdirSync(noTags, { recursive: true });
  const e1 = [];
  assert.equal(cmdProfileCreate({ name: 'empty', projectDir: noTags, resolved, errorLog: (...a) => e1.push(a.join(' ')) }), 1);
  const e2 = [];
  assert.equal(cmdProfileCreate({ name: '../evil', projectDir: project, resolved, errorLog: (...a) => e2.push(a.join(' ')) }), 1);

  const outside = path.join(home, 'outside-evil');
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(resolved.paths.profilesDir, { recursive: true });
  assert.ok(linkDir(outside, path.join(resolved.paths.profilesDir, 'evil.json')), 'dizin linki oluşturulabilmeli');
  const e3 = [];
  assert.equal(cmdProfileCreate({
    name: 'evil', projectDir: project, apply: true, resolved,
    errorLog: (...a) => e3.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 1);
  assert.ok(e1.length === 1 && e2.length === 1 && e3.length === 1);
});
