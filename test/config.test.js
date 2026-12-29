'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  expandHome, resolveConfig, legacyResolved, configPaths, isLegacyHubRoot,
  loadJsonFile, mergeConfig, legacyPaths, LEGACY_PROTECTED, LEGACY_UPDATES,
} = require('../wisehub.js');

// Legacy modda (config yok) varsayılan dil sistem yerel ayarından gelir. Bu dosyadaki testler Türkçe
// varsayımını içerdiğinden yerel ayar sabitlenir; böylece CI (en-US) ile yerel makine aynı sonucu verir.
process.env.LC_ALL = 'tr_TR.UTF-8';

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-config-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }

test('expandHome: ~ genişletir, boşluk/Unicode korunur', () => {
  assert.equal(expandHome('~/Şirket Hub/ai', '/home/a'), path.join('/home/a', 'Şirket Hub/ai'));
  assert.equal(expandHome('~', '/home/a'), '/home/a');
  assert.equal(expandHome('/abs/x', '/home/a'), '/abs/x');
  assert.equal(expandHome('rel/x', '/home/a'), 'rel/x');
});

test('resolveConfig: config yoksa legacy mod (bugünkü davranış)', () => {
  const home = tmpdir();
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.legacy, true);
  assert.equal(r.config.lang, 'tr');
  assert.equal(r.config.hub.root, path.join(home, '.agents'));
  assert.deepEqual(r.config.protected, ['aso', 'ego-browser']);
  assert.deepEqual(r.config.updates, {});
  assert.equal(r.paths.skillsDir, path.join(home, '.agents', 'skills'));
  assert.equal(r.paths.lockFile, path.join(home, '.agents', '.skill-lock.json'));
  assert.ok(r.paths.backupDir.startsWith(path.join(home, 'wise-skill-hub-backup-')));
});

test('resolveConfig: katmanlama — skalar user>hub>varsayılan; protected union; updates anahtar merge; sources dedupe', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company, remote: 'git@x:acme/hub.git', branch: 'main' },
    protected: ['mine'],
    updates: { tool: { kind: 'npm', pkg: 'tool-user', cmd: 'npx tool-user' } },
    setupSources: [{ name: 'pub', url: 'https://dup' }, { name: 'u', url: 'https://u.git' }],
    harnesses: { claude: { enabled: false } },
  });
  writeJson(path.join(company, 'hub.json'), {
    lang: 'tr',
    protected: ['team-protect'],
    updates: {
      tool: { kind: 'npm', pkg: 'tool-hub', cmd: 'npx tool-hub' },
      other: { kind: 'npm', pkg: 'o', cmd: 'echo o' },
    },
    setupSources: [{ name: 'pub', url: 'https://hub-pub.git' }],
    defaultSetups: ['front'],
  });
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.legacy, false);
  assert.equal(r.config.lang, 'tr');
  assert.equal(r.config.hub.root, company);
  assert.deepEqual(r.config.protected, ['team-protect', 'mine']);
  assert.equal(r.config.updates.tool.pkg, 'tool-user');
  assert.equal(r.config.updates.other.pkg, 'o');
  assert.deepEqual(r.config.setupSources.map(s => s.name), ['pub', 'u']);
  assert.equal(r.config.setupSources[0].url, 'https://hub-pub.git');
  assert.deepEqual(r.config.defaultSetups, ['front']);
  assert.deepEqual(r.config.harnesses, { claude: { enabled: false } });
  assert.equal(r.paths.hubConfigFile, path.join(company, 'hub.json'));
});

test('resolveConfig: config var ama lang yoksa varsayılan en', () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'c') } });
  assert.equal(resolveConfig({ homeDir: home }).config.lang, 'en');
});

test('resolveConfig: bozuk config JSON veya geçersiz lang → ECONFIG hatası', () => {
  const home = tmpdir();
  const cfg = path.join(home, '.wise-skill-hub', 'config.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, '{ bozuk');
  assert.throws(() => resolveConfig({ homeDir: home }), (e) => e.code === 'ECONFIG' && /config\.json/.test(e.message));
  writeJson(cfg, { version: 1, lang: 'de' });
  assert.throws(() => resolveConfig({ homeDir: home }), (e) => e.code === 'ECONFIG');
});

test('legacyResolved: dosya okumaz (bozuk config olsa bile legacy döner)', () => {
  const home = tmpdir();
  const cfg = path.join(home, '.wise-skill-hub', 'config.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, '{ bozuk');
  const r = legacyResolved(home);
  assert.equal(r.legacy, true);
  assert.equal(r.config.lang, 'tr');
  assert.equal(r.config.hub.root, path.join(home, '.agents'));
});

test('isLegacyHubRoot + legacyPaths + loadJsonFile yolları', () => {
  const home = tmpdir();
  assert.equal(isLegacyHubRoot(path.join(home, '.agents'), home), true);
  assert.equal(isLegacyHubRoot(path.join(home, 'company'), home), false);
  const lp = { home, hubRoot: path.join(home, '.agents'), skillsDir: path.join(home, '.agents', 'skills'), lockFile: path.join(home, '.agents', '.skill-lock.json') };
  const lr = legacyResolved(home);
  assert.equal(lr.paths.hubRoot, lp.hubRoot);
  assert.equal(lr.paths.skillsDir, lp.skillsDir);
  assert.deepEqual(legacyPaths(home), lp);
  const missing = loadJsonFile(path.join(home, 'yok.json'));
  assert.equal(missing.exists, false);
  assert.equal(missing.value, null);
  assert.equal(missing.error, null);
  assert.equal(LEGACY_PROTECTED.length, 2);
  assert.deepEqual(LEGACY_UPDATES, {});
  assert.equal(mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir: home }).lang, 'tr');
});

test('resolveConfig: bozuk hub.json → ECONFIG hatası, dosya yolunu içerir', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  fs.mkdirSync(company, { recursive: true });
  fs.writeFileSync(path.join(company, 'hub.json'), '{ bozuk');
  assert.throws(() => resolveConfig({ homeDir: home }), (e) => e.code === 'ECONFIG' && /hub\.json/.test(e.message));
});

test('resolveConfig: legacy modda bozuk hub.json okunmaz', () => {
  const home = tmpdir();
  writeJson(path.join(home, '.agents', 'hub.json'), { lang: 'gecersiz' });
  fs.writeFileSync(path.join(home, '.agents', 'hub.json'), '{ bozuk');
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.legacy, true);
  assert.equal(r.config.lang, 'tr');
});

test('resolveConfig: ~/ ile başlayan boşluk/Unicode hub kökü genişletilir', () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: '~/Şirket Hub/ai', remote: 'git@x:acme/hub.git', branch: 'main' },
  });
  const r = resolveConfig({ homeDir: home });
  const expected = path.join(home, 'Şirket Hub', 'ai');
  assert.equal(r.config.hub.root, expected);
  assert.equal(r.config.hub.remote, 'git@x:acme/hub.git');
  assert.equal(r.config.hub.branch, 'main');
  assert.equal(r.paths.hubRoot, expected);
  assert.equal(r.paths.skillsDir, path.join(expected, 'skills'));
  assert.equal(r.paths.hubConfigFile, path.join(expected, 'hub.json'));
  assert.equal(r.paths.legacyRoot, path.join(home, '.agents'));
});

test('mergeConfig: dizi harnesses ve geçersiz protected/updates/setupSources/defaultSetups → güvenli boş', () => {
  const home = tmpdir();
  const merged = mergeConfig({
    legacy: false,
    homeDir: home,
    hubConfig: { protected: 'abc', updates: 'xyz', setupSources: 'nope', defaultSetups: 'front' },
    userConfig: {
      version: 1,
      harnesses: ['x', 'y'],
      protected: 42,
      updates: ['a', 'b'],
      setupSources: { a: 1 },
      defaultSetups: { a: 1 },
    },
  });
  assert.deepEqual(merged.harnesses, {});
  assert.deepEqual(merged.protected, []);
  assert.deepEqual(merged.updates, {});
  assert.deepEqual(merged.setupSources, []);
  assert.deepEqual(merged.defaultSetups, []);
});

test('isLegacyHubRoot: win32 büyük/küçük harf duyarsız, diğer platformlarda duyarlı', () => {
  const home = tmpdir();
  if (process.platform === 'win32') {
    assert.equal(isLegacyHubRoot(path.join(home, '.Agents'), home), true);
    assert.equal(isLegacyHubRoot(path.join(home.toUpperCase(), '.AGENTS'), home), true);
  } else {
    assert.equal(isLegacyHubRoot(path.join(home, '.Agents'), home), false);
  }
});

test('mergeConfig: setupSources url dedupe, harnesses non-object → {}, configPaths türetmeleri', () => {
  const home = tmpdir();
  const merged = mergeConfig({
    legacy: false,
    homeDir: home,
    hubConfig: { setupSources: [{ name: 'a', url: 'https://same' }] },
    userConfig: {
      version: 1,
      setupSources: [{ name: 'b', url: 'https://same' }, { name: 'c', url: 'https://c.git' }],
      harnesses: 'bozuk',
    },
  });
  assert.deepEqual(merged.setupSources.map(s => s.name), ['a', 'c']);
  assert.deepEqual(merged.harnesses, {});
  assert.equal(merged.lang, 'en');
  const fixedDate = new Date('2026-12-18T12:00:00Z');
  const p = configPaths({ homeDir: home, hubRoot: path.join(home, 'h'), date: fixedDate });
  assert.equal(p.home, home);
  assert.equal(p.hubRoot, path.join(home, 'h'));
  assert.equal(p.skillsDir, path.join(home, 'h', 'skills'));
  assert.equal(p.lockFile, path.join(home, 'h', '.skill-lock.json'));
  assert.equal(p.agentsDir, path.join(home, 'h', 'agents'));
  assert.equal(p.mcpDir, path.join(home, 'h', 'mcp'));
  assert.equal(p.setupsDir, path.join(home, 'h', 'setups'));
  assert.equal(p.hubConfigFile, path.join(home, 'h', 'hub.json'));
  assert.equal(p.userConfigPath, path.join(home, '.wise-skill-hub', 'config.json'));
  assert.equal(p.backupDir, path.join(home, 'wise-skill-hub-backup-2026-12-18'));
  assert.equal(p.sourcesDir, path.join(home, '.wise-skill-hub', 'sources'));
  assert.equal(p.legacyRoot, path.join(home, '.agents'));
});
