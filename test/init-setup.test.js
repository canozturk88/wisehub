'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { cmdInit } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-init-setup-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function fakeClone({ hubJson = null, setups = {}, skills = {}, agents = {}, mcp = {} } = {}) {
  return (args) => {
    if (args[0] !== 'clone') return { status: 1, stderr: 'unexpected' };
    const dir = args[args.length - 1];
    fs.mkdirSync(dir, { recursive: true });
    if (hubJson) writeJson(path.join(dir, 'hub.json'), hubJson);
    for (const [n, c] of Object.entries(skills)) { const d = path.join(dir, 'skills', n); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), c); }
    for (const [n, c] of Object.entries(agents)) { fs.mkdirSync(path.join(dir, 'agents'), { recursive: true }); fs.writeFileSync(path.join(dir, 'agents', n), c); }
    for (const [n, c] of Object.entries(mcp)) writeJson(path.join(dir, 'mcp', n), c);
    for (const [n, c] of Object.entries(setups)) writeJson(path.join(dir, 'setups', n), c);
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('cmdInit --yes: defaultSetups kurulur (skill link + agent + mcp), setup logu korunur', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const clone = fakeClone({
    hubJson: { defaultSetups: ['frontend'] },
    skills: { fe: 'FE-SKILL' },
    agents: { 'rev.md': '---\nname: rev\ndescription: Rev\n---\n\nBody\n' },
    mcp: {},
    setups: {
      'frontend.json': {
        name: 'frontend', description: 'FE', recommendedBy: 'ali', tags: ['react'],
        skills: ['fe'], agents: ['rev'], mcp: [],
      },
    },
  });
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'fe', 'SKILL.md')), 'setup skill linklendi');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'rev.md')), 'setup agent yazıldı');
  assert.ok(logs.join('\n').includes('frontend'));
});

test('cmdInit onay reddedilince defaultSetups kurulmaz; var olmayan defaultSetup uyarı+0', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const clone = fakeClone({
    hubJson: { defaultSetups: ['frontend'] },
    skills: { fe: 'FE' },
    setups: { 'frontend.json': { name: 'frontend', description: 'FE', recommendedBy: 'ali', tags: [], skills: ['fe'], agents: [], mcp: [] } },
  });
  const logs = [];
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: false }, { homeDir: home, gitImpl: clone, promptImpl: async () => 'n', log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'fe')), 'onaysız setup kurulmadı');

  const home2 = tmpdir();
  fs.mkdirSync(path.join(home2, '.claude'));
  const logs2 = [];
  const clone2 = fakeClone({ hubJson: { defaultSetups: ['missing'] } });
  const code2 = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home2, gitImpl: clone2, log: (...a) => logs2.push(a.join(' ')), err: () => {} });
  assert.equal(code2, 0);
  assert.ok(logs2.join('\n').includes('missing'), 'eksik defaultSetup adı loglandı');
});
