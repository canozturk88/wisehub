'use strict';
// test/deps.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, validateDeps, collectDeps, checkDeps, depsTree,
  cmdDepsList, cmdDepsCheck, cmdDepsTree, DEPS_VERSION,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-deps-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(files = {}, cfg = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en', ...cfg }));
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\n\nBody\n');
  for (const [rel, content] of Object.entries(files)) write(path.join(hub, rel), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
const SKILL = (name) => `---\nname: ${name}\ndescription: ${name}\n---\n\nBody\n`;

test('deps validate + collect + list: şema, normalizasyon, geçersizler, JSON/human çıktı', () => {
  const ok = validateDeps({ version: 1, skills: ['b', 'a', 'b'], agents: ['rev'], mcp: ['srv'], commands: ['gh', 'jq', 'gh'], env: ['TOKEN_X', 'API_KEY'] });
  assert.deepEqual(ok, {
    ok: true,
    deps: { version: 1, skills: ['a', 'b'], agents: ['rev'], mcp: ['srv'], commands: ['gh', 'jq'], env: ['API_KEY', 'TOKEN_X'] },
  });
  assert.equal(DEPS_VERSION, 1);
  for (const bad of [
    null,
    [],
    { skills: [] },
    { version: 2 },
    { version: 1, unknown: [] },
    { version: 1, skills: 'alpha' },
    { version: 1, skills: ['../evil'] },
    { version: 1, env: ['1BAD'] },
    { version: 1, commands: ['has space'] },
  ]) {
    const r = validateDeps(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(typeof r.error, 'string');
  }

  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta'], commands: ['gh'], env: ['API_TOKEN_X'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, agents: ['reviewer'] },
    'skills/broken/deps.json': '{not json',
  });
  const entries = collectDeps({ resolved });
  assert.deepEqual(entries.map((e) => e.skill), ['alpha', 'beta', 'broken']);
  assert.equal(entries[0].valid, true);
  assert.deepEqual(entries[0].deps, { version: 1, skills: ['beta'], agents: [], mcp: [], commands: ['gh'], env: ['API_TOKEN_X'] });
  assert.equal(entries[2].valid, false);
  assert.equal(entries[2].file, 'skills/broken/deps.json');

  const jsonLogs = [];
  assert.equal(cmdDepsList({ resolved, json: true, log: (...a) => jsonLogs.push(a.join(' ')) }), 0);
  const listed = JSON.parse(jsonLogs.join('\n'));
  assert.deepEqual(Object.keys(listed), ['declarations']);
  assert.equal(listed.declarations.length, 3);
  assert.equal(listed.declarations[2].valid, false);

  const humanLogs = [];
  assert.equal(cmdDepsList({ resolved, log: (...a) => humanLogs.push(a.join(' ')) }), 0);
  const humanText = humanLogs.join('\n');
  assert.ok(humanText.includes('alpha'));
  assert.ok(humanText.includes('skills/broken/deps.json'), 'geçersiz satır dosya adını içermeli');
  assert.ok(humanText.includes('Invalid JSON in deps.json'));
  const empty = mkHub();
  const emptyLogs = [];
  assert.equal(cmdDepsList({ resolved: empty.resolved, log: (...a) => emptyLogs.push(a.join(' ')) }), 0);
  assert.ok(emptyLogs.join('\n').length > 0);
});

test('deps check: temiz + eksik komut/env uyarıları (değerler asla yazılmaz) + --strict exit', () => {
  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta'], agents: ['reviewer'], mcp: ['pgbot'], commands: ['tool-a'], env: ['API_TOKEN_X'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'agents/reviewer.md': '---\nname: reviewer\ndescription: R\n---\nBody\n',
    'mcp/pgbot.json': { command: 'npx', args: ['-y', 'pkg'] },
  });
  const clean = checkDeps({ resolved, env: { API_TOKEN_X: 'super-secret-value' }, commandExists: (cmd) => cmd === 'tool-a' });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.summary, { skillsChecked: 2, declarations: 1, errors: 0, warnings: 0 });
  assert.deepEqual(clean.issues, []);
  assert.ok(!JSON.stringify(clean).includes('super-secret-value'));

  const missing = checkDeps({ resolved, env: {}, commandExists: () => false });
  assert.equal(missing.ok, true);
  assert.deepEqual(missing.summary, { skillsChecked: 2, declarations: 1, errors: 0, warnings: 2 });
  assert.deepEqual(missing.issues.map((i) => i.code), ['deps.command-not-found', 'deps.env-missing']);
  assert.ok(missing.issues.every((i) => i.severity === 'warn'));
  assert.ok(missing.issues.some((i) => i.message.includes('tool-a')));
  assert.ok(missing.issues.some((i) => i.message.includes('API_TOKEN_X')));

  const logs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => false, log: (...a) => logs.push(a.join(' ')) }), 0);
  const strictLogs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => false, strict: true, log: (...a) => strictLogs.push(a.join(' ')) }), 1);
  const jsonLogs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => false, json: true, log: (...a) => jsonLogs.push(a.join(' ')) }), 0);
  assert.deepEqual(Object.keys(JSON.parse(jsonLogs.join('\n'))).sort(), ['issues', 'ok', 'summary']);
});

test('deps check: eksik skill/agent/mcp, döngü, bozuk deps.json, exit 1', () => {
  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta', 'ghost'], agents: ['nope-agent'], mcp: ['nope-mcp'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, skills: ['gamma'] },
    'skills/gamma/SKILL.md': SKILL('gamma'),
    'skills/gamma/deps.json': { version: 1, skills: ['beta'] },
    'skills/broken/deps.json': '{bad json',
  });
  const res = checkDeps({ resolved, env: {}, commandExists: () => true });
  assert.equal(res.ok, false);
  assert.equal(res.summary.skillsChecked, 4);
  assert.equal(res.summary.declarations, 3);
  assert.equal(res.summary.errors, 5);
  assert.equal(res.summary.warnings, 0);
  const byCode = (code) => res.issues.filter((i) => i.code === code);
  assert.equal(byCode('deps.invalid').length, 1);
  assert.equal(byCode('deps.missing-skill')[0].skill, 'alpha');
  assert.equal(byCode('deps.missing-skill')[0].target, 'ghost');
  assert.equal(byCode('deps.missing-agent')[0].target, 'nope-agent');
  assert.equal(byCode('deps.missing-mcp')[0].target, 'nope-mcp');
  const cyc = byCode('deps.cycle')[0];
  assert.equal(cyc.skill, 'beta');
  assert.equal(cyc.target, 'beta -> gamma -> beta');
  assert.ok(cyc.message.includes('beta -> gamma -> beta'));
  assert.ok(res.issues.every((i) => i.severity === 'error'));

  const logs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => true, json: true, log: (...a) => logs.push(a.join(' ')) }), 1);
  const parsed = JSON.parse(logs.join('\n'));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.summary.errors, 5);

  const human = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => true, log: (...a) => human.push(a.join(' ')) }), 1);
  assert.ok(human.join('\n').includes('deps.cycle'));
});

test('deps tree: geçişli kapanış, sıralama, eksik/döngü/bozuk, not-found', () => {
  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta'], agents: ['reviewer'], mcp: ['pgbot'], commands: ['gh'], env: ['TOKEN_X'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, skills: ['gamma'], commands: ['jq'], env: ['BETA_ENV'] },
    'skills/gamma/SKILL.md': SKILL('gamma'),
    'agents/reviewer.md': '---\nname: reviewer\ndescription: R\n---\nBody\n',
    'mcp/pgbot.json': { command: 'npx', args: ['-y', 'pkg'] },
  });
  const tree = depsTree({ resolved, skill: 'alpha' });
  assert.deepEqual(tree, {
    skill: 'alpha', skills: ['gamma', 'beta'],
    agents: ['reviewer'], mcp: ['pgbot'], commands: ['gh', 'jq'], env: ['BETA_ENV', 'TOKEN_X'],
    missing: [], cycles: [], invalid: [], ok: true,
  });

  const logs = [];
  assert.equal(cmdDepsTree({ skill: 'alpha', resolved, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  assert.deepEqual(JSON.parse(logs.join('\n')), tree);
  const human = [];
  assert.equal(cmdDepsTree({ skill: 'alpha', resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('gamma'));

  assert.throws(() => depsTree({ resolved, skill: 'nope' }), (e) => e.code === 'DEPS_NOT_FOUND');
  assert.throws(() => depsTree({ resolved, skill: '../evil' }), (e) => e.code === 'DEPS_NOT_FOUND');
  const errLogs = [];
  assert.equal(cmdDepsTree({ skill: '../evil', resolved, errorLog: (...a) => errLogs.push(a.join(' ')) }), 1);
  assert.ok(errLogs.length > 0);

  const bad = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta', 'ghost'], agents: ['nope-agent'], mcp: ['nope-mcp'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, skills: ['alpha', 'gamma'] },
    'skills/gamma/SKILL.md': SKILL('gamma'),
    'skills/gamma/deps.json': '{bad json',
  });
  const badTree = depsTree({ resolved: bad.resolved, skill: 'alpha' });
  assert.equal(badTree.ok, false);
  assert.deepEqual(badTree.cycles, [['alpha', 'beta', 'alpha']]);
  assert.deepEqual(badTree.missing, [
    { from: 'alpha', type: 'agent', name: 'nope-agent' },
    { from: 'alpha', type: 'mcp', name: 'nope-mcp' },
    { from: 'alpha', type: 'skill', name: 'ghost' },
  ]);
  assert.equal(badTree.invalid.length, 1);
  assert.equal(badTree.invalid[0].skill, 'gamma');
  const badLogs = [];
  assert.equal(cmdDepsTree({ skill: 'alpha', resolved: bad.resolved, json: true, log: (...a) => badLogs.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(badLogs.join('\n')).ok, false);
});

test('deps: symlink/junction veya düzenli dosya olmayan deps.json atlanır ve hiç okunmaz', () => {
  const { resolved, home, hub } = mkHub();
  const marker = 'TOP_SECRET_MARKER';
  const outsideDir = path.join(home, 'outside-dir');
  fs.mkdirSync(outsideDir, { recursive: true });
  const outsideFile = path.join(home, 'outside-secret.json');
  fs.writeFileSync(outsideFile, `{ "version": 1, "env": ["${marker}" `);

  const leakDirSkill = path.join(hub, 'skills', 'leakdir');
  fs.mkdirSync(leakDirSkill, { recursive: true });
  fs.symlinkSync(outsideDir, path.join(leakDirSkill, 'deps.json'), process.platform === 'win32' ? 'junction' : 'dir');

  const dirFileSkill = path.join(hub, 'skills', 'dirfile');
  fs.mkdirSync(path.join(dirFileSkill, 'deps.json'), { recursive: true });

  const leakFileSkill = path.join(hub, 'skills', 'leakfile');
  fs.mkdirSync(leakFileSkill, { recursive: true });
  let leakFileLinked = false;
  try {
    fs.symlinkSync(outsideFile, path.join(leakFileSkill, 'deps.json'), 'file');
    leakFileLinked = true;
  } catch {
    // Windows may lack file-symlink privilege; junction and directory cases still cover non-regular entries.
  }

  assert.equal(fs.lstatSync(path.join(leakDirSkill, 'deps.json')).isSymbolicLink(), true);
  if (leakFileLinked) {
    assert.equal(fs.lstatSync(path.join(leakFileSkill, 'deps.json')).isSymbolicLink(), true);
  }

  const collected = collectDeps({ resolved });
  assert.deepEqual(collected, []);

  const check = checkDeps({ resolved, env: {}, commandExists: () => true });
  assert.equal(check.summary.declarations, 0);
  assert.deepEqual(check.issues, []);
  assert.equal(check.ok, true);
  assert.ok(check.summary.skillsChecked >= 4);

  const listJsonLogs = [];
  assert.equal(cmdDepsList({ resolved, json: true, log: (...a) => listJsonLogs.push(a.join(' ')) }), 0);
  const listed = JSON.parse(listJsonLogs.join('\n'));
  assert.deepEqual(listed.declarations, []);

  const humanLogs = [];
  assert.equal(cmdDepsList({ resolved, log: (...a) => humanLogs.push(a.join(' ')) }), 0);
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => true, log: (...a) => humanLogs.push(a.join(' ')) }), 0);
  assert.equal(cmdDepsCheck({ resolved, json: true, env: {}, commandExists: () => true, log: (...a) => humanLogs.push(a.join(' ')) }), 0);

  const output = [
    JSON.stringify(collected),
    JSON.stringify(check),
    listJsonLogs.join('\n'),
    humanLogs.join('\n'),
  ].join('\n');
  for (const forbidden of [marker, outsideDir, outsideFile, 'leakdir', 'dirfile', 'leakfile']) {
    assert.ok(!output.includes(forbidden), `output must not include ${forbidden}`);
  }
});

test('deps doğrulama hataları tr/en yerelleştirilir ve list satırı dosya adını gösterir', () => {
  const trHub = mkHub({}, { lang: 'tr' });
  write(path.join(trHub.hub, 'skills', 'trskill', 'deps.json'), JSON.stringify({ version: 1, unknown: [] }));
  write(path.join(trHub.hub, 'skills', 'trbroken', 'deps.json'), '{bad');
  const entries = collectDeps({ resolved: trHub.resolved });
  const trSkill = entries.find((e) => e.skill === 'trskill');
  const trBroken = entries.find((e) => e.skill === 'trbroken');
  assert.equal(trSkill.valid, false);
  assert.ok(trSkill.error.includes('Bilinmeyen alan'));
  assert.equal(trBroken.error, 'deps.json içinde geçersiz JSON');
  const human = [];
  assert.equal(cmdDepsList({ resolved: trHub.resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('skills/trbroken/deps.json'));
  const enHub = mkHub({}, { lang: 'en' });
  write(path.join(enHub.hub, 'skills', 'enskill', 'deps.json'), JSON.stringify({ version: 1, env: ['1BAD'] }));
  const enEntry = collectDeps({ resolved: enHub.resolved }).find((e) => e.skill === 'enskill');
  assert.equal(enEntry.valid, false);
  assert.ok(enEntry.error.includes('Invalid environment variable name'));
  const enHuman = [];
  assert.equal(cmdDepsList({ resolved: enHub.resolved, log: (...a) => enHuman.push(a.join(' ')) }), 0);
  assert.ok(enHuman.join('\n').includes('skills/enskill/deps.json'));
});

test('deps tree + symlinkli deps.json: dosya hiç okunmaz (readFileSync spy)', () => {
  const { resolved, home } = mkHub();
  const outsideFile = path.join(home, 'outside-secret.json');
  write(outsideFile, '{"version":1,"skills":["ghost"]}');
  const skillDir = path.join(resolved.paths.skillsDir, 'leak');
  fs.mkdirSync(skillDir, { recursive: true });
  let linked = false;
  try {
    fs.symlinkSync(outsideFile, path.join(skillDir, 'deps.json'), 'file');
    linked = true;
  } catch {
    linked = false;
  }
  if (!linked) {
    const outsideDir = path.join(home, 'outside-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(skillDir, 'deps.json'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  const reads = [];
  const orig = fs.readFileSync;
  fs.readFileSync = function (p, ...args) {
    reads.push(String(p));
    return orig.call(fs, p, ...args);
  };
  let tree;
  try {
    tree = depsTree({ resolved, skill: 'leak' });
  } finally {
    fs.readFileSync = orig;
  }
  assert.deepEqual(tree.skills, []);
  assert.equal(tree.ok, true);
  assert.ok(!reads.some((p) => p.includes(`${path.sep}leak${path.sep}deps.json`)), 'symlinkli deps.json okunmamalı');
});
