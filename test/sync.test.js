'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { scanDir, planSync, executePlan, collectState, cmdSync, isLinkTarget, resolveConfig, legacyResolved } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-sync-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function linkDir(target, linkPath) { fs.mkdirSync(path.dirname(linkPath), { recursive: true }); fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir'); }
function agentOf(root, name) { const dir = path.join(root, 'agents', name); fs.mkdirSync(dir, { recursive: true }); return { name, dir, scan: scanDir(dir) }; }

test('planSync: canlı foreign symlink → skip-foreign, dokunulmaz; hub linki → skip-symlink', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); const other = path.join(root, 'other');
  mkSkill(hub, 'skill-a', 'A'); mkSkill(other, 'skill-a', 'B');
  const c = agentOf(root, 'claude');
  linkDir(path.join(other, 'skill-a'), path.join(c.dir, 'skill-a'));
  const d = agentOf(root, 'codex');
  linkDir(path.join(hub, 'skill-a'), path.join(d.dir, 'skill-a'));
  const agents = [c, d].map(a => ({ ...a, scan: scanDir(a.dir) }));
  const { actions } = planSync({ hub, agents, hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'skip-foreign' && a.agent === 'claude' && a.name === 'skill-a'));
  assert.ok(actions.some(a => a.kind === 'skip-symlink' && a.agent === 'codex' && a.name === 'skill-a'));
  assert.ok(!actions.some(a => a.agent === 'claude' && ['convert', 'link', 'fix-broken'].includes(a.kind)));
  const before = fs.readlinkSync(path.join(c.dir, 'skill-a'));
  const res = executePlan(actions, { hub, agentsByName: { claude: c.dir, codex: d.dir }, backupDir: null, log: () => {} });
  assert.equal(res.failed.length, 0);
  assert.equal(fs.readlinkSync(path.join(c.dir, 'skill-a')), before, 'foreign link aynen kaldı');
});

test('isLinkTarget: doğru hedef true, başka hedef false, Windows \\\\?\\ öneki normalize', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 's', 'S');
  const c = agentOf(root, 'claude');
  linkDir(path.join(hub, 's'), path.join(c.dir, 's'));
  const target = scanDir(c.dir).get('s').target;
  assert.equal(isLinkTarget(target, c.dir, path.join(hub, 's')), true);
  assert.equal(isLinkTarget(path.join(root, 'baska'), c.dir, path.join(hub, 's')), false);
  if (process.platform === 'win32') {
    assert.equal(isLinkTarget('\\\\?\\' + path.join(hub, 's'), c.dir, path.join(hub, 's')), true);
  }
});

test('planSync: protected parametresi verilen seti kullanır; varsayılan legacy PROTECTED', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 'skill-a', 'A');
  const c = agentOf(root, 'claude');
  mkSkill(c.dir, 'takim-korunan', 'T');
  const a1 = planSync({ hub, agents: [{ ...c, scan: scanDir(c.dir) }], hubScan: scanDir(hub), protected: new Set(['takim-korunan']) });
  assert.ok(a1.actions.some(a => a.kind === 'skip-protected' && a.name === 'takim-korunan'));
  const c2 = agentOf(root, 'claude');
  mkSkill(c2.dir, 'aso', 'A');
  const a2 = planSync({ hub, agents: [{ ...c2, scan: scanDir(c2.dir) }], hubScan: scanDir(hub) });
  assert.ok(a2.actions.some(a => a.kind === 'skip-protected' && a.name === 'aso'));
});

test('collectState: config modu kökü + etkin harness; legacy 3 ajan', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const st = collectState(r);
  assert.equal(st.hub, path.join(company, 'skills'));
  assert.equal(st.hubScan.has('k1'), true);
  assert.deepEqual(st.agents.map(a => a.name), ['claude']);
  const legacy = collectState(legacyResolved(home));
  assert.deepEqual(legacy.agents.map(a => a.name), ['claude', 'opencode', 'pi']);
  assert.equal(legacy.hub, path.join(home, '.agents', 'skills'));
});

test('cmdSync: config kökünde link kurar; dry-run yazmaz; ikinci çalıştırma idempotent', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  assert.equal(cmdSync({ resolved: r, dryRun: true, log: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'k1')), 'dry-run yazmadı');
  assert.equal(cmdSync({ resolved: r, log: () => {} }), 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'k1', 'SKILL.md'), 'utf8'), 'K');
  const second = cmdSync({ resolved: r, log: () => {} });
  assert.equal(second, 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'k1', 'SKILL.md'), 'utf8'), 'K');
});

test('cmdReport: kolonlar etkin harness\'lardan gelir (label başlık, id hücre)', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const out = [];
  require('../wise-skill-hub.js').cmdReport({ resolved: r, log: (...a) => out.push(a.join(' ')) });
  const text = out.join('\n');
  assert.ok(text.includes('| Skill | Claude | Cursor | Hub |'), text);
  assert.ok(text.includes('| k1 |'));
});
