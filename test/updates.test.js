'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { checkUpdate, checkUpstream, cmdCheck, cmdApply, scanDir, legacyResolved, resolveConfig } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-upd-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function ctx(root) {
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub, { recursive: true });
  const agents = ['claude', 'opencode', 'pi'].map(n => { const dir = path.join(root, 'agents', n); fs.mkdirSync(dir, { recursive: true }); return { name: n, dir, scan: scanDir(dir) }; });
  return { hub, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

test('checkUpdate: versionFile ve manifestFile fallback + npm karşılaştırma', () => {
  const home = tmpdir();
  const vf = path.join(home, '.toolx', 'version.toml');
  fs.mkdirSync(path.dirname(vf), { recursive: true });
  fs.writeFileSync(vf, '[toolx]\nversion = "9.9.9"\n');
  const def = { kind: 'npm', pkg: 'toolx', versionFile: '~/.toolx/version.toml', manifestFile: '~/.toolx/manifest.yaml', cmd: 'x' };
  const r1 = checkUpdate('toolx', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '9.9.9\n' }) });
  assert.equal(r1.local, '9.9.9'); assert.equal(r1.latest, '9.9.9'); assert.equal(r1.outdated, false);
  const r2 = checkUpdate('toolx', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '10.0.0\n' }) });
  assert.equal(r2.outdated, true);
  const home2 = tmpdir();
  const mf = path.join(home2, '.toolx', 'manifest.yaml');
  fs.mkdirSync(path.dirname(mf), { recursive: true });
  fs.writeFileSync(mf, 'installation:\n  version: 6.12.4\n  lastUpdated: 2026-10-19T14:21:02.176Z\n');
  const r3 = checkUpdate('toolx', def, { homeDir: home2, runImpl: () => ({ status: 1, stdout: '' }) });
  assert.equal(r3.local, '6.12.4');
  assert.ok(r3.lastUpdated);
  assert.ok(r3.npmError);
});

test('checkUpdate: pkg yok/boş/string değilse npm view çağrılmaz', () => {
  const home = tmpdir();
  const calls = [];
  const runImpl = (cmd, args) => { calls.push([cmd, args]); return { status: 0, stdout: '1.0.0\n' }; };
  for (const def of [{ kind: 'npm' }, { kind: 'npm', pkg: '' }, { kind: 'npm', pkg: '   ' }, { kind: 'npm', pkg: 123 }, null]) {
    const r = checkUpdate('x', def, { homeDir: home, runImpl });
    assert.equal(r.local, null);
    assert.equal(r.latest, null);
    assert.equal(r.npmError, null);
    assert.equal(r.outdated, false);
  }
  assert.equal(calls.length, 0);
});

test('checkUpstream: null/geçersiz lock girdileri çökmeden hata satırı üretir', async () => {
  const out = await checkUpstream({
    bad: null,
    arr: [],
    text: 'x',
    good: { source: 'o/r', sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z' },
  }, async () => ({ ok: true, status: 200, json: async () => [{ sha: 'a', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }));
  for (const n of ['bad', 'arr', 'text']) {
    const entry = out.find(x => x.name === n);
    assert.ok(entry && entry.error, `${n} hata satırı olmalı`);
  }
  assert.ok(out.find(x => x.name === 'good' && x.outdated === true));
});

test('cmdCheck: null lock girdisi çökmeden atlanır', async () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(company, '.skill-lock.json'), {
    skills: {
      'bad': null,
      'up-skill': { source: 'o/r', skillPath: 'skills/up-skill/SKILL.md', sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z' },
    },
  });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  const r = resolveConfig({ homeDir: home });
  const urls = [];
  const lines = [];
  const code = await cmdCheck({
    resolved: r,
    fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }; },
    log: (...a) => lines.push(a.join(' ')),
  });
  assert.equal(code, 0);
  assert.equal(urls.length, 1);
  assert.ok(!lines.join('\n').includes('bad'), lines.join('\n'));
});

test('cmdCheck: sourceType setup girdileri upstream kontrolüne girmez', async () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(company, '.skill-lock.json'), {
    skills: {
      'up-skill': { source: 'o/r', skillPath: 'skills/up-skill/SKILL.md', sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z' },
      'set-skill': { source: 'setup:x', sourceType: 'setup', updatedAt: '2026-01-01T00:00:00Z' },
    },
  });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  const r = resolveConfig({ homeDir: home });
  const urls = [];
  const lines = [];
  const code = await cmdCheck({
    resolved: r,
    fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }; },
    runImpl: () => ({ status: 0, stdout: '1.0.0\n' }),
    log: (...a) => lines.push(a.join(' ')),
  });
  assert.equal(code, 0);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes('/repos/o/r/commits'));
  assert.ok(!lines.join('\n').includes('set-skill'), 'setup girdisi çıktıya düşmedi');
});

test('cmdCheck: güncelliği geçmiş yapılandırılmış update için --update ipucu verir', async () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  fs.mkdirSync(path.join(home, '.toolx'), { recursive: true });
  fs.writeFileSync(path.join(home, '.toolx', 'version.toml'), 'version = "1.0.0"\n');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company },
    updates: { toolx: { kind: 'npm', pkg: 'toolx', versionFile: '~/.toolx/version.toml', cmd: 'npx toolx@latest install' } },
  });
  const r = resolveConfig({ homeDir: home });
  const lines = [];
  await cmdCheck({
    resolved: r,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
    runImpl: () => ({ status: 0, stdout: '2.0.0\n' }),
    log: (...a) => lines.push(a.join(' ')),
  });
  assert.ok(lines.join('\n').includes('apply --update toolx'));
});

test('cmdApply: şirket kökünde skills CLI çağrılmaz, yapılandırılmış update çalışır', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company },
    updates: { toolx: { kind: 'npm', pkg: 'toolx', cmd: 'npx toolx@1 install' } },
  });
  const r = resolveConfig({ homeDir: home });
  mkSkill(company, 'skill-a', 'A');
  const calls = [];
  const base = ctx(root);
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const fakeCollect = () => ({ ...base, hub: company, hubScan: scanDir(company) });
  const code = await cmdApply(['skill-a'], { update: 'toolx' }, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null });
  assert.equal(code, 0);
  assert.ok(!calls.some(c => c.cmd === 'npx' && c.args.includes('update')), 'skills CLI update çağrılmadı');
  assert.ok(calls.some(c => c.cmd === 'npx' && c.args.includes('toolx@1')), 'yapılandırılmış update komutu çalıştı');
});

test('cmdApply: --update <id> ama updates.<id> yoksa kod 1', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') } });
  const r = resolveConfig({ homeDir: home });
  const calls = [];
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0 }; };
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const code = await cmdApply([], { update: 'missing' }, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
});

test('cmdApply (legacy kök): skills update yine çağrılır', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  const r = legacyResolved(home);
  const calls = [];
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const code = await cmdApply(['skill-a'], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null });
  assert.equal(code, 0);
  assert.ok(calls.some(c => c.cmd === 'npx' && c.args.includes('update') && c.args.includes('skill-a')));
});
