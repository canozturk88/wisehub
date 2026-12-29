'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { cmdInit } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-init-setup-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function fakeClone({ hubJson = null, setups = {}, skills = {}, agents = {}, mcp = {} } = {}) {
  return (args) => {
    if (!args.includes('clone')) return { status: 1, stderr: 'unexpected' };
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
    mcp: { 'pg.json': { command: 'npx', args: ['-y', 'pg-mcp'] } },
    setups: {
      'frontend.json': {
        name: 'frontend', description: 'FE', recommendedBy: 'ali', tags: ['react'],
        skills: ['fe'], agents: ['rev'], mcp: ['pg'],
      },
    },
  });
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'fe', 'SKILL.md')), 'setup skill linklendi');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'rev.md')), 'setup agent yazıldı');
  const claudeCfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.ok(claudeCfg.mcpServers && claudeCfg.mcpServers.pg, 'setup mcp yazıldı');
  assert.ok(logs.join('\n').includes('frontend'));
});

test('cmdInit --yes: setup kaynaklı yeni hub skill ikinci sync ile harnesslara linklenir', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const setupSource = path.join(home, '.wise-skill-hub', 'sources', 'public');
  fs.mkdirSync(path.join(setupSource, 'skills', 'extra-skill'), { recursive: true });
  fs.writeFileSync(path.join(setupSource, 'skills', 'extra-skill', 'SKILL.md'), 'EXTRA-SKILL');
  writeJson(path.join(setupSource, 'setups', 'extra.json'), {
    name: 'extra', description: 'Extra', recommendedBy: 'ali', tags: ['node'], skills: ['extra-skill'], agents: [], mcp: [],
  });
  const logs = [];
  const clone = fakeClone({
    hubJson: {
      defaultSetups: ['public:extra'],
      setupSources: [{ name: 'public', url: 'https://x/public.git' }],
    },
  });
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  const linked = path.join(home, '.claude', 'skills', 'extra-skill', 'SKILL.md');
  assert.ok(fs.existsSync(linked), 'ikinci sync setup skillini linkledi');
  assert.equal(fs.readFileSync(linked, 'utf8'), 'EXTRA-SKILL');
  assert.ok(logs.join('\n').includes('extra'));
});

test('cmdInit --yes: bozuk/geçersiz defaultSetups girdileri uyarı+atlanır, config yazılır, exit 0', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const clone = fakeClone({ hubJson: { defaultSetups: ['../evil', 42] } });
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')), 'config yazıldı');
  const out = logs.join('\n');
  assert.ok(out.includes('../evil'), 'geçersiz defaultSetup adı uyarıldı');
  assert.ok(out.includes('42'), 'metin olmayan defaultSetup uyarıldı');
});

test('cmdInit --yes: önbelleksiz kaynaktaki defaultSetup uyarısı setup list --refresh ipucu içerir', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const clone = fakeClone({
    hubJson: {
      defaultSetups: ['public:extra'],
      setupSources: [{ name: 'public', url: 'https://x/public.git' }],
    },
  });
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(logs.join('\n').includes('setup list --refresh'), 'refresh ipucu loglandı');
});

test('cmdInit onay reddedilince defaultSetups kurulmaz, klon/config geri alınır; var olmayan defaultSetup uyarı+0', async () => {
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
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub')), 'onay red → klon ve config kaldırıldı');
  assert.ok(logs.join('\n').includes('frontend'), 'setup adı onay öncesi listelendi');

  const home2 = tmpdir();
  fs.mkdirSync(path.join(home2, '.claude'));
  const logs2 = [];
  const clone2 = fakeClone({ hubJson: { defaultSetups: ['missing'] } });
  const code2 = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home2, gitImpl: clone2, log: (...a) => logs2.push(a.join(' ')), err: () => {} });
  assert.equal(code2, 0);
  assert.ok(logs2.join('\n').includes('missing'), 'eksik defaultSetup adı loglandı');
});

test('cmdInit --yes: default setup planı sync sonrası kurulur → agent-only skill önce hub\'a taşınır, sonra setup tarafından kullanılır', async () => {
  const home = tmpdir();
  // Harness'te gerçek dizin (link değil) olarak duran skill; hub'da yok. Sync bunu hub'a taşır.
  const d = path.join(home, '.claude', 'skills', 'fe');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), 'FE-SKILL');
  const clone = fakeClone({
    hubJson: { defaultSetups: ['frontend'] },
    setups: { 'frontend.json': { name: 'frontend', description: 'FE', recommendedBy: 'ali', tags: [], skills: ['fe'], agents: [], mcp: [] } },
  });
  const logs = [];
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  const hubSkill = path.join(home, '.wise-skill-hub', 'hub', 'skills', 'fe', 'SKILL.md');
  assert.equal(fs.readFileSync(hubSkill, 'utf8'), 'FE-SKILL', 'skill hub\'a taşındı');
  assert.ok(fs.lstatSync(d).isSymbolicLink(), 'harness girdisi hub\'a link oldu');
  assert.ok(!logs.join('\n').includes('item-missing'), 'plan sync sonrası kuruldu; item-missing yok:\n' + logs.join('\n'));
});
