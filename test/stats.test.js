'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('node:child_process');
const {
  resolveConfig, mergeConfig, statsEnabled, recordUse, recordInstall, readStats, aggregateStats,
  cmdRegistryStats, cmdSetupInstall,
} = require('../wise-skill-hub.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-stats-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }

function mkHub({ stats = false, extraConfig = {} } = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1, hub: { root: hub }, lang: 'en', stats, ...extraConfig,
  });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nBody\n');
  return { home, hub, resolved: resolveConfig({ homeDir: home }) };
}

function run(fn, opts = {}) {
  const out = [];
  const err = [];
  const code = fn({
    ...opts,
    log: (...a) => out.push(a.join(' ')),
    errorLog: (...a) => err.push(a.join(' ')),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('stats opt-in: varsayılan kapalı, hub.json stats=true kullanıcıyı etkilemez, env override', () => {
  const home = tmpdir();
  const mergedDefault = mergeConfig({ legacy: false, homeDir: home, hubConfig: null, userConfig: { version: 1 } });
  assert.equal(mergedDefault.stats, false);
  const mergedHub = mergeConfig({ legacy: false, homeDir: home, hubConfig: { stats: true }, userConfig: { version: 1 } });
  assert.equal(mergedHub.stats, false, 'uzak hub istatistikleri açamaz');
  const mergedUser = mergeConfig({ legacy: false, homeDir: home, hubConfig: { stats: false }, userConfig: { version: 1, stats: true } });
  assert.equal(mergedUser.stats, true);
  assert.equal(mergeConfig({ legacy: true, homeDir: home, hubConfig: null, userConfig: null }).stats, false);

  const { resolved, home: h } = mkHub({ stats: false });
  assert.equal(statsEnabled(resolved, {}), false);
  assert.equal(statsEnabled(resolved, { WISE_SKILL_HUB_STATS: '1' }), true);
  assert.equal(statsEnabled(resolved, { WISE_SKILL_HUB_STATS: 'true' }), true);
  assert.equal(statsEnabled(resolved, { WISE_SKILL_HUB_STATS: '0' }), false);
  assert.equal(recordUse({ resolved, command: 'setup', env: {} }), false);
  assert.equal(recordInstall({ resolved, installed: 2, env: {} }), false);
  assert.equal(fs.existsSync(resolved.paths.statsFile), false, 'kapalıyken stats dosyası yazılmaz');
  const jsonRun = run(cmdRegistryStats, { resolved, env: {}, json: true });
  assert.equal(jsonRun.code, 0, jsonRun.err);
  const stats = JSON.parse(jsonRun.out);
  assert.equal(stats.enabled, false);
  assert.equal(stats.uses, 0);
  assert.equal(stats.errors, 0);
  assert.equal(stats.installs, 0);
  const human = run(cmdRegistryStats, { resolved, env: {} });
  assert.equal(human.code, 0);
  assert.ok(human.out.includes('Local stats') && human.out.includes('disabled'));
  assert.ok(h && resolved);
});

test('stats kayıt + toplama: kullanım/hata/kurulum, PII yok, bozuk satır atlanır, symlink güvenliği', () => {
  const { resolved } = mkHub({ stats: true });
  assert.equal(recordUse({ resolved, command: 'setup', status: 'ok', now: new Date('2026-12-22T10:00:00Z') }), true);
  assert.equal(recordUse({ resolved, command: 'doctor', status: 'error', now: new Date('2026-12-22T10:05:00Z') }), true);
  assert.equal(recordUse({ resolved, command: 'bad cmd! --secret', status: 'ok', now: new Date('2026-12-22T10:06:00Z') }), true);
  assert.equal(recordInstall({ resolved, installed: 3, failed: 1, kind: 'setup', now: new Date('2026-12-22T10:07:00Z') }), true);
  assert.equal(recordInstall({ resolved, installed: 2, failed: 0, kind: 'project-install', now: new Date('2026-12-22T10:08:00Z') }), true);
  const raw = fs.readFileSync(resolved.paths.statsFile, 'utf8');
  assert.ok(!raw.includes('--secret'), 'komut argümanları/PII yazılmaz');
  assert.ok(!raw.includes('setupName'));
  const read = readStats({ resolved });
  assert.equal(read.ok, true);
  assert.equal(read.status, 'ok');
  assert.equal(read.entries.length, 5);
  const agg = aggregateStats(read.entries, { enabled: true });
  assert.equal(agg.version, 1);
  assert.equal(agg.enabled, true);
  assert.equal(agg.uses, 3);
  assert.equal(agg.errors, 1);
  assert.equal(agg.installs, 5);
  assert.equal(agg.installFailures, 1);
  assert.equal(agg.installEvents, 2);
  assert.equal(agg.lastUsedAt, '2026-12-22T10:06:00.000Z');
  assert.equal(agg.lastErrorAt, '2026-12-22T10:05:00.000Z');
  assert.equal(agg.lastInstallAt, '2026-12-22T10:08:00.000Z');
  assert.deepEqual(agg.byCommand, { doctor: 1, setup: 1, unknown: 1 });

  fs.appendFileSync(resolved.paths.statsFile, 'bozuk satır\n' + JSON.stringify({ ts: '2026-12-22T11:00:00.000Z', event: 'use', command: 'version', status: 'ok' }) + '\n');
  const read2 = readStats({ resolved });
  assert.equal(read2.entries.length, 6, 'bozuk JSON satırı atlanır');
  const jsonRun = run(cmdRegistryStats, { resolved, env: {}, json: true });
  assert.equal(jsonRun.code, 0, jsonRun.err);
  const parsed = JSON.parse(jsonRun.out);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.uses, 4);
  assert.equal(parsed.installs, 5);
  assert.equal(parsed.file, 'stats.jsonl');
  const human = run(cmdRegistryStats, { resolved, env: {} });
  assert.equal(human.code, 0);
  assert.ok(human.out.includes('Uses: 4') && human.out.includes('Installed actions: 5'));

  const envResolved = mkHub({ stats: false });
  assert.equal(statsEnabled(envResolved.resolved, { WISE_SKILL_HUB_STATS: '1' }), true);
  assert.equal(recordUse({ resolved: envResolved.resolved, command: 'version', env: { WISE_SKILL_HUB_STATS: '1' } }), true);
  assert.equal(readStats({ resolved: envResolved.resolved }).entries.length, 1);

  // Symlink stats dosyası: okunmaz/yazılmaz, canary değişmez
  const sym = mkHub({ stats: true });
  const canary = path.join(sym.home, 'canary.txt');
  fs.writeFileSync(canary, 'keep\n');
  let linked = false;
  try {
    fs.symlinkSync(canary, sym.resolved.paths.statsFile, 'file');
    linked = true;
  } catch {
    try {
      const dir = path.join(sym.home, 'canary-dir');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'sentinel.txt'), 'keep\n');
      fs.symlinkSync(dir, sym.resolved.paths.statsFile, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch {
      linked = false;
    }
  }
  if (linked) {
    assert.equal(recordUse({ resolved: sym.resolved, command: 'setup', env: {} }), false);
    const r = readStats({ resolved: sym.resolved });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'unsafe');
    const cmd = run(cmdRegistryStats, { resolved: sym.resolved, env: {} });
    assert.equal(cmd.code, 1);
  }
  if (fs.existsSync(canary)) assert.equal(fs.readFileSync(canary, 'utf8'), 'keep\n');
});

test('stats CLI entegrasyonu (use/error) + setup install sayacı', () => {
  const { home, resolved } = mkHub({ stats: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const ok = spawnSync(process.execPath, [BIN, 'version', '--json'], { encoding: 'utf8', env, cwd: ROOT });
  assert.equal(ok.status, 0, ok.stderr);
  const fail = spawnSync(process.execPath, [BIN, 'registry', 'gate', '--json'], { encoding: 'utf8', env, cwd: ROOT });
  assert.equal(fail.status, 1);
  const read = readStats({ resolved });
  assert.equal(read.ok, true);
  const uses = read.entries.filter((e) => e.event === 'use');
  assert.deepEqual(uses.map((e) => [e.command, e.status]), [['version', 'ok'], ['registry', 'error']]);
  const raw = fs.readFileSync(resolved.paths.statsFile, 'utf8');
  assert.ok(!raw.includes('--json'));
  assert.ok(!raw.includes('gate'));
  assert.ok(!raw.includes(home));
  const agg = aggregateStats(read.entries, { enabled: true });
  assert.equal(agg.uses, 2);
  assert.equal(agg.errors, 1);

  // Setup install --apply stats install olayı yazar (isim/argüman yazmaz)
  const installHome = tmpdir();
  fs.mkdirSync(path.join(installHome, '.claude'), { recursive: true });
  const hub = path.join(installHome, 'company');
  writeJson(path.join(installHome, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: hub },
    lang: 'en',
    stats: true,
    harnesses: { claude: { enabled: true } },
    setupSources: [{ name: 'public', url: 'https://example.test/public.git' }],
  });
  const installResolved = resolveConfig({ homeDir: installHome });
  const sourceSkill = path.join(installResolved.paths.sourcesDir, 'public', 'skills', 'expo-skill', 'SKILL.md');
  write(sourceSkill, 'EXPO');
  writeJson(path.join(installResolved.paths.sourcesDir, 'public', 'setups', 'expo.json'), {
    name: 'expo', description: 'Expo setup', recommendedBy: 'ayse', tags: ['expo'],
    skills: ['expo-skill'], agents: [], mcp: [],
  });
  const code = cmdSetupInstall({
    name: 'public:expo', apply: true, resolved: installResolved, env: {},
    log: () => {}, err: () => {}, syncImpl: () => 0,
  });
  assert.equal(code, 0);
  const installRead = readStats({ resolved: installResolved });
  const installEvents = installRead.entries.filter((e) => e.event === 'install');
  assert.equal(installEvents.length, 1);
  assert.equal(installEvents[0].kind, 'setup');
  assert.ok(installEvents[0].installed >= 1);
  assert.equal(installEvents[0].failed, 0);
  const installRaw = fs.readFileSync(installResolved.paths.statsFile, 'utf8');
  assert.ok(!installRaw.includes('expo'));
  assert.ok(installRaw.includes('"event":"install"'));
});
