'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { BUILTIN_HARNESSES, resolveHarnesses, harnessAgents, resolveConfig, legacyResolved } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-harness-')); }
function resolvedFor(home, userCfg = { version: 1, hub: { root: path.join(home, 'hub') } }) {
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify(userCfg));
  return resolveConfig({ homeDir: home });
}

test('BUILTIN_HARNESSES: 6 yerleşik harness, gerekli alanlar', () => {
  assert.deepEqual(BUILTIN_HARNESSES.map(h => h.id), ['claude', 'opencode', 'pi', 'codex', 'cursor', 'copilot']);
  for (const h of BUILTIN_HARNESSES) { assert.ok(h.skillsDir.startsWith('~/')); assert.ok(h.label); }
  const codex = BUILTIN_HARNESSES.find(h => h.id === 'codex');
  assert.deepEqual(codex.mcp, { format: 'toml', configPath: '~/.codex/config.toml', keyPath: ['mcp_servers'] });
});

test('resolveHarnesses (config modu): algılanan etkin, algılanmayan etkin değil', () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor'));
  const r = resolvedFor(home);
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false });
  const by = Object.fromEntries(hs.map(h => [h.id, h]));
  assert.equal(by.claude.enabled, true); assert.equal(by.claude.detected, true);
  assert.equal(by.cursor.enabled, true);
  assert.equal(by.opencode.enabled, false); assert.equal(by.opencode.detected, false);
  assert.equal(by.codex.enabled, false);
});

test('resolveHarnesses: enabled true zorlar, false kapatır', () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const r = resolvedFor(home, { version: 1, hub: { root: path.join(home, 'hub') }, harnesses: { claude: { enabled: false }, codex: { enabled: true } } });
  const by = Object.fromEntries(resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false }).map(h => [h.id, h]));
  assert.equal(by.claude.enabled, false);
  assert.equal(by.codex.enabled, true);
  assert.equal(by.codex.detected, false);
});

test('resolveHarnesses (legacy): claude/opencode/pi daima etkin, diğerleri değil', () => {
  const home = tmpdir();
  const r = legacyResolved(home);
  const by = Object.fromEntries(resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: true }).map(h => [h.id, h]));
  for (const id of ['claude', 'opencode', 'pi']) { assert.equal(by[id].enabled, true); assert.equal(by[id].detected, false); }
  assert.equal(by.codex.enabled, false);
});

test('resolveHarnesses: custom harness + expandHome (boşluk/Unicode) + bilinmeyen path hatası', () => {
  const home = tmpdir();
  const r = resolvedFor(home, { version: 1, hub: { root: path.join(home, 'hub') }, harnesses: { myagent: { skillsDir: '~/My Ajans/skills', agentsDir: '~/My Ajans/agents' } } });
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false });
  const my = hs.find(h => h.id === 'myagent');
  assert.equal(my.custom, true); assert.equal(my.enabled, true);
  assert.equal(my.skillsDir, path.join(home, 'My Ajans', 'skills'));
  assert.equal(my.agentsDir, path.join(home, 'My Ajans', 'agents'));
  const agents = harnessAgents(hs);
  assert.ok(agents.some(a => a.name === 'myagent' && a.dir === my.skillsDir));
  const bad = { ...r.config, harnesses: { noDir: { enabled: true } } };
  assert.throws(() => resolveHarnesses({ config: bad, paths: r.paths, homeDir: home, legacy: false }), (e) => e.code === 'ECONFIG' && /noDir/.test(e.message));
});

test('harnessAgents: yalnız enabled olanlar {name, dir}; legacy 3 ajan yolları', () => {
  const home = tmpdir();
  const r = legacyResolved(home);
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: true });
  assert.deepEqual(harnessAgents(hs), [
    { name: 'claude', dir: path.join(home, '.claude', 'skills') },
    { name: 'opencode', dir: path.join(home, '.config', 'opencode', 'skills') },
    { name: 'pi', dir: path.join(home, '.pi', 'agent', 'skills') },
  ]);
});

test('harnessAgents: skillsDir null/boş olan enabled harness atlanır', () => {
  const home = tmpdir();
  const r = resolvedFor(home, {
    version: 1,
    hub: { root: path.join(home, 'hub') },
    harnesses: { claude: { enabled: true, skillsDir: null }, cursor: { enabled: true, skillsDir: '' } },
  });
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false });
  assert.equal(hs.find(h => h.id === 'claude').enabled, true);
  assert.equal(hs.find(h => h.id === 'claude').skillsDir, null);
  assert.deepEqual(harnessAgents(hs), []);
  assert.deepEqual(harnessAgents([{ id: 'x', enabled: true, skillsDir: null }, { id: 'z', enabled: false, skillsDir: '~/z' }]), []);
  assert.deepEqual(harnessAgents([{ id: 'y', enabled: true, skillsDir: '~/y' }]), [{ name: 'y', dir: '~/y' }]);
});

test('resolveHarnesses: config.harnesses dizi olsa bile custom id olarak yorumlanmaz', () => {
  const home = tmpdir();
  const r = resolvedFor(home);
  const bad = { ...r.config, harnesses: ['x', 'y'] };
  const ids = resolveHarnesses({ config: bad, paths: r.paths, homeDir: home, legacy: false }).map(h => h.id);
  assert.deepEqual(ids, BUILTIN_HARNESSES.map(h => h.id));
});
