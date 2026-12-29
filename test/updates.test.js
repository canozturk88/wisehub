'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const updates = require('../src/updates.js');
const { resolveConfig, legacyResolved } = require('../src/config.js');
const { scanDir } = require('../src/sync.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  checkUpdate, checkUpstream, checkCatalogUpstream, cmdCheck, cmdApply, repoFromUrl, detectCatalogLocalVersion,
} = updates;

const CLI_VERSION = require('../package.json').version;
const NPM_STUB = () => ({ status: 0, stdout: `${CLI_VERSION}\n` });

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-upd-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function atomXml(entries) {
  return `<feed>${entries.map(([tag, when]) => `<entry><title>${tag}</title><updated>${when}</updated></entry>`).join('')}</feed>`;
}
function feed(text) { return { ok: true, status: 200, text: async () => text }; }
function capture() {
  const lines = []; const errors = [];
  return { lines, errors, log: (...a) => lines.push(a.join(' ')), errorLog: (...a) => errors.push(a.join(' ')), text: () => [...errors, ...lines].join('\n') };
}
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

test('checkUpdate: semver karşılaştırma (v öneki, yerel daha yeni), dize geri dönüşü, versionFile lstat/boyut denetimi, localVersion seçeneği', () => {
  const home = tmpdir();
  const dir = path.join(home, '.toolx');
  fs.mkdirSync(dir, { recursive: true });
  const vf = path.join(dir, 'version.toml');
  const def = { kind: 'npm', pkg: 'toolx', versionFile: vf };
  write(vf, 'version = "v1.0.0"\n');
  const same = checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '1.0.0\n' }) });
  assert.equal(same.outdated, false, '"v1.0.0" vs "1.0.0" is not outdated');
  assert.equal(same.compare, 'semver');
  assert.equal(same.ahead, false);
  const newerLocal = checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '0.9.0\n' }) });
  assert.equal(newerLocal.outdated, false, 'local newer than npm latest is not outdated');
  assert.equal(newerLocal.ahead, true);
  const older = checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '1.0.1\n' }) });
  assert.equal(older.outdated, true);
  const pre = checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '1.0.0-beta.1\n' }) });
  assert.equal(pre.compare, 'string', 'non-X.Y.Z on either side falls back to string inequality');
  assert.equal(pre.outdated, true);
  const missing = checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '1.0.0\n' }), localVersion: '2.0.0' });
  assert.equal(missing.local, '2.0.0'); assert.equal(missing.lastUpdated, null); assert.equal(missing.outdated, false); assert.equal(missing.ahead, true);
  // Dosya denetimleri: dizin, fazla büyük, symlink → yok sayılır.
  fs.rmSync(vf);
  fs.mkdirSync(vf);
  assert.equal(checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '1.0.0\n' }) }).local, null, 'directory versionFile ignored');
  fs.rmdirSync(vf);
  write(vf, `version = "1.0.0"\n${'x'.repeat(300 * 1024)}`);
  assert.equal(checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '2.0.0\n' }) }).local, null, 'oversized versionFile ignored');
  fs.rmSync(vf);
  const real = path.join(dir, 'real.toml');
  write(real, 'version = "3.0.0"\n');
  try {
    fs.symlinkSync(real, vf, 'file');
  } catch {
    return; // dosya symlink'i bu makinede oluşturulamıyor (Windows ayrıcalık gerektirir)
  }
  assert.equal(checkUpdate('t', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '4.0.0\n' }) }).local, null, 'symlinked versionFile ignored');
});

test('repoFromUrl: yalnız gerçek GitHub konumları çözülür (anchored)', () => {
  assert.deepEqual(repoFromUrl('https://github.com/vercel-labs/agent-browser.git'), { owner: 'vercel-labs', repo: 'agent-browser' });
  assert.deepEqual(repoFromUrl('https://github.com/expo/skills'), { owner: 'expo', repo: 'skills' });
  assert.deepEqual(repoFromUrl('https://github.com/o/r/tree/main/skills'), { owner: 'o', repo: 'r' });
  assert.deepEqual(repoFromUrl('git@github.com:o/r.git'), { owner: 'o', repo: 'r' });
  assert.deepEqual(repoFromUrl('ssh://git@github.com/o/r.git'), { owner: 'o', repo: 'r' });
  for (const bad of ['https://evil-github.com/a/b', 'https://github.com.evil.example/a/b', 'https://api.github.com/repos/o/r', 'https://example.com/x', 'github.com/o/r', 'o/r', '', null, 42]) {
    assert.equal(repoFromUrl(bad), null, String(bad));
  }
});

test('checkUpstream: sınırlı eşzamanlılık + sıra korunumu, User-Agent/Bearer başlıkları, abort signal, timeout/i18n hata kodları, token sızmaz', async () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  const lockSkills = Object.fromEntries(names.map((n, i) => [n, {
    source: 'o/r', skillPath: `skills/${n}/SKILL.md`, sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z', pad: i,
  }]));
  let active = 0;
  let peak = 0;
  const seen = [];
  const fetchImpl = async (url, opts) => {
    active += 1;
    peak = Math.max(peak, active);
    seen.push({ url, opts });
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] };
  };
  const out = await checkUpstream(lockSkills, fetchImpl, { token: 'tok-secret-123', lang: 'en' });
  assert.deepEqual(out.map((r) => r.name), names, 'input order is preserved');
  assert.ok(peak > 1, `requests run concurrently (peak ${peak})`);
  assert.ok(peak <= 4, `at most 4 in flight (peak ${peak})`);
  assert.equal(seen.length, names.length);
  for (const { opts } of seen) {
    assert.equal(opts.headers['User-Agent'], 'wisehub');
    assert.equal(opts.headers.Authorization, 'Bearer tok-secret-123');
    assert.ok(opts.signal, 'AbortSignal.timeout is attached');
  }
  assert.ok(!JSON.stringify(out).includes('tok-secret-123'), 'token never leaks into results');
  assert.ok(out.every((r) => r.outdated === true));

  // Token yoksa Authorization başlığı yok.
  await checkUpstream({ one: lockSkills.a }, async (url, opts) => {
    assert.equal(opts.headers.Authorization, undefined);
    return { ok: true, status: 200, json: async () => [] };
  }, { token: null, lang: 'en' });

  // Timeout → kararlı kod + çeviri.
  const timeoutOut = await checkUpstream({ slow: lockSkills.a }, async () => {
    const err = new Error('The operation was aborted due to timeout');
    err.name = 'TimeoutError';
    throw err;
  }, { token: null, lang: 'tr' });
  assert.equal(timeoutOut[0].errorCode, 'timeout');
  assert.equal(timeoutOut[0].error, 'GitHub API zaman aşımı');
  const timeoutEn = await checkUpstream({ slow: lockSkills.a }, async () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }, { token: null, lang: 'en' });
  assert.equal(timeoutEn[0].error, 'GitHub API timeout');

  // Rate limit / HTTP / geçersiz girdi / çözülemeyen kaynak: kodlar kararlı, metin dile göre.
  const bad = { bad: null, arr: [], text: 'x', nourl: { source: 'o/r' }, evil: { source: 'e/g', sourceUrl: 'https://evil-github.com/a/b.git' }, limited: lockSkills.a };
  const limitedFetch = async () => ({ ok: false, status: 403 });
  const en = Object.fromEntries((await checkUpstream(bad, limitedFetch, { token: null, lang: 'en' })).map((r) => [r.name, r]));
  assert.deepEqual([en.bad.errorCode, en.bad.error], ['invalid-lock-entry', 'invalid lock entry']);
  assert.equal(en.arr.error, 'invalid lock entry');
  assert.equal(en.nourl.errorCode, 'source-unresolved');
  assert.equal(en.nourl.error, 'sourceUrl missing or unresolved');
  assert.equal(en.evil.errorCode, 'source-unresolved', 'look-alike hosts are never fetched');
  assert.deepEqual([en.limited.errorCode, en.limited.error], ['rate-limit', 'GitHub API limit (403)']);
  const tr = Object.fromEntries((await checkUpstream(bad, limitedFetch, { token: null, lang: 'tr' })).map((r) => [r.name, r]));
  assert.equal(tr.bad.error, 'geçersiz lock girdisi');
  assert.equal(tr.nourl.error, 'sourceUrl yok/çözülemedi');
  assert.equal(tr.limited.error, 'GitHub API limit (403)');
  const http = await checkUpstream({ x: lockSkills.a }, async () => ({ ok: false, status: 500 }), { token: null, lang: 'en' });
  assert.deepEqual([http[0].errorCode, http[0].error], ['http', 'HTTP 500']);
  const note = await checkUpstream({ x: lockSkills.a }, async () => ({ ok: true, status: 200, json: async () => [] }), { token: null, lang: 'en' });
  assert.equal(note[0].noteCode, 'no-commits');
  assert.equal(note[0].note, 'no commits on the upstream path');
});

test('checkUpstream: null/geçersiz lock girdileri çökmeden hata satırı üretir', async () => {
  const out = await checkUpstream({
    bad: null,
    arr: [],
    text: 'x',
    good: { source: 'o/r', sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z' },
  }, async () => ({ ok: true, status: 200, json: async () => [{ sha: 'a', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }), { token: null, lang: 'tr' });
  for (const n of ['bad', 'arr', 'text']) {
    const entry = out.find(x => x.name === n);
    assert.ok(entry && entry.error, `${n} hata satırı olmalı`);
  }
  assert.ok(out.find(x => x.name === 'good' && x.outdated === true));
});

test('detectCatalogLocalVersion: SKILL.md frontmatter (version / metadata.version) diğer dosyalardan önce; perSkill skill başına sürüm', () => {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  write(path.join(hub, 'skills', 'alpha', 'package.json'), JSON.stringify({ version: '0.0.0' }));
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\nversion: 1.2.3\n---\nBody\n');
  write(path.join(hub, 'skills', 'beta', 'bmod.toml'), '[bmod]\nversion = "9.9.9"\n');
  write(path.join(hub, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\nmetadata:\n  version: "2.0.0"\n---\nBody\n');
  write(path.join(hub, 'skills', 'gamma', 'package.json'), JSON.stringify({ version: '3.2.1' }));
  write(path.join(hub, 'skills', 'gamma', 'SKILL.md'), '---\nname: gamma\nversion: "1.0"\n---\nBody\n');
  write(path.join(hub, 'skills', 'none', 'SKILL.md'), '---\nname: none\n---\n');
  const resolved = resolveConfig({ homeDir: home });
  const local = detectCatalogLocalVersion({ resolved, group: { skills: ['alpha', 'beta', 'gamma', 'none'], sourceVersions: [] } });
  assert.equal(local.version, '3.2.1', 'headline stays the MAX across members');
  assert.equal(local.file, 'skills/gamma/package.json');
  assert.deepEqual(local.perSkill, [
    { name: 'alpha', localVersion: '1.2.3', file: 'skills/alpha/SKILL.md' },
    { name: 'beta', localVersion: '2.0.0', file: 'skills/beta/SKILL.md' },
    { name: 'gamma', localVersion: '3.2.1', file: 'skills/gamma/package.json' },
    { name: 'none', localVersion: null, file: null },
  ]);
  const explicit = detectCatalogLocalVersion({ resolved, group: { skills: ['alpha'], sourceVersions: ['v1.5.0', '1.4.0'] } });
  assert.equal(explicit.version, '1.5.0');
  assert.equal(explicit.file, 'catalog.json');
  assert.equal(explicit.perSkill, null);
  assert.equal(detectCatalogLocalVersion({ resolved, group: { skills: ['none'], sourceVersions: [] } }), null);
});

test('checkCatalogUpstream: skillsBehind, MAX yerel sürümün gizlediği geride kalmış kardeş skill\'leri gösterir', async () => {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: {
      'skills/bmad-core': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' },
      'skills/bmad-helper': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' },
      'skills/noversion': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' },
      'skills/geo': { collection: 'GEO SEO', source: 'https://github.com/zubair-trabzada/geo-seo-claude', sourceVersion: '2.0.0' },
    },
  });
  write(path.join(hub, 'skills', 'bmad-core', 'SKILL.md'), '---\nname: bmad-core\nversion: 7.3.0\n---\n');
  write(path.join(hub, 'skills', 'bmad-helper', 'SKILL.md'), '---\nname: bmad-helper\nversion: 7.2.1\n---\n');
  write(path.join(hub, 'skills', 'noversion', 'SKILL.md'), '---\nname: noversion\n---\n');
  const resolved = resolveConfig({ homeDir: home });
  const fetchImpl = async (url) => {
    if (url.includes('bmad-code-org/BMAD-METHOD/releases.atom')) return feed(atomXml([['v7.3.0', '2026-12-23T04:08:16Z']]));
    if (url.includes('geo-seo-claude/releases.atom')) return feed(atomXml([['v2.1.0', '2026-12-23T04:08:16Z']]));
    throw new Error(`unexpected url ${url}`);
  };
  const res = await checkCatalogUpstream({ resolved, fetchImpl });
  const bmad = res.sources.find((s) => s.repo === 'bmad-code-org/BMAD-METHOD');
  assert.equal(bmad.status, 'current', 'headline uses the MAX (7.3.0)');
  assert.deepEqual(bmad.skillsBehind, { count: 1, names: ['bmad-helper'] }, 'stale sibling is still reported');
  assert.deepEqual(bmad.skillStatuses, [
    { name: 'bmad-core', localVersion: '7.3.0', file: 'skills/bmad-core/SKILL.md', status: 'current' },
    { name: 'bmad-helper', localVersion: '7.2.1', file: 'skills/bmad-helper/SKILL.md', status: 'outdated' },
    { name: 'noversion', localVersion: null, file: null, status: 'unknown' },
  ]);
  const geo = res.sources.find((s) => s.repo === 'zubair-trabzada/geo-seo-claude');
  assert.equal(geo.status, 'outdated');
  assert.deepEqual(geo.skillsBehind, { count: 1, names: ['geo'] }, 'explicit sourceVersion: every member is behind');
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
  const lines = capture();
  const code = await cmdCheck({
    resolved: r,
    fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }; },
    runImpl: NPM_STUB,
    log: lines.log, errorLog: lines.errorLog,
  });
  assert.equal(code, 0);
  assert.equal(urls.length, 1);
  assert.ok(!lines.text().includes('bad'), lines.text());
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
  const lines = capture();
  const code = await cmdCheck({
    resolved: r,
    fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }; },
    runImpl: NPM_STUB,
    log: lines.log, errorLog: lines.errorLog,
  });
  assert.equal(code, 0);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes('/repos/o/r/commits'));
  assert.ok(!lines.text().includes('set-skill'), 'setup girdisi çıktıya düşmedi');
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
  const lines = capture();
  await cmdCheck({
    resolved: r,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
    runImpl: (cmd, args) => ({ status: 0, stdout: args[1] === 'toolx' ? '2.0.0\n' : `${CLI_VERSION}\n` }),
    log: lines.log, errorLog: lines.errorLog,
  });
  assert.ok(lines.text().includes('apply --update toolx'));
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

test('cmdApply: geçersiz skill adı yedek/spawn önünde reddedilir (kod 1); --json yapılandırılmış sonuç; skillsCliVersion skills CLI\'yi sabitler', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  const r = legacyResolved(home);
  r.config.lang = 'en'; // legacy modda dil yerel ayardan gelir; test dili sabitle
  const calls = [];
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  for (const bad of ['../x', 'a/..', 'skill;rm -rf', 'x y', '/abs', '']) {
    const out = capture();
    const code = await cmdApply([bad], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, json: true, log: out.log, errorLog: out.errorLog });
    assert.equal(code, 1, JSON.stringify(bad));
    const parsedBad = JSON.parse(out.lines[0]);
    assert.equal(parsedBad.error, 'invalid-skill-name');
    assert.equal(parsedBad.errors.length, 2, 'JSON mode keeps stderr text inside the result');
    assert.ok(parsedBad.errors[0].includes('Invalid skill name'), parsedBad.errors.join('\n'));
    assert.ok(parsedBad.errors[1].includes('Usage: wisehub apply'), parsedBad.errors.join('\n'));
    assert.equal(out.errors.length, 0, 'JSON mode prints nothing on stderr');
  }
  const humanBad = capture();
  assert.equal(await cmdApply(['../x'], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, log: humanBad.log, errorLog: humanBad.errorLog }), 1);
  assert.ok(humanBad.errors[0].includes('Invalid skill name'), humanBad.errors.join('\n'));
  assert.ok(humanBad.errors[1].includes('Usage: wisehub apply'), humanBad.errors.join('\n'));
  assert.equal(calls.length, 0, 'no spawn for invalid names');
  assert.equal(fs.existsSync(path.join(home, 'wise-skill-hub-backup-' + new Date().toISOString().slice(0, 10))), false);

  // Geçerli adlar: JSON tek satır, yapılandırılmış sonuç.
  const ok = capture();
  const okCode = await cmdApply(['skill-a', 'owner/repo-skill'], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, json: true, log: ok.log, errorLog: ok.errorLog });
  assert.equal(okCode, 0);
  assert.equal(ok.lines.length, 1, 'JSON mode prints exactly one stdout line');
  const parsed = JSON.parse(ok.lines[0]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.exitCode, 0);
  assert.deepEqual(parsed.skillsUpdate, { attempted: true, command: ['npx', 'skills', 'update', '-g', '-y', 'skill-a', 'owner/repo-skill'], pinned: null, status: 0, ok: true });
  assert.equal(parsed.toolUpdate, null);
  assert.deepEqual(parsed.sync, { planned: 0, done: 0, failed: 0, failures: [] });
  assert.equal(parsed.errors.length, 0);

  // Sabitleme: kullanıcı config'inde skillsCliVersion → npx -y skills@<version>.
  writeJson(r.paths.userConfigPath, { version: 1, skillsCliVersion: '1.2.3' });
  const pinned = capture();
  assert.equal(await cmdApply(['skill-a'], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, json: true, log: pinned.log, errorLog: pinned.errorLog }), 0);
  const pinnedOut = JSON.parse(pinned.lines[0]);
  assert.equal(pinnedOut.skillsUpdate.pinned, '1.2.3');
  assert.deepEqual(pinnedOut.skillsUpdate.command, ['npx', '-y', 'skills@1.2.3', 'update', '-g', '-y', 'skill-a']);

  // Geçersiz sabitleme: uyarı, sabitlemesiz komut.
  writeJson(r.paths.userConfigPath, { version: 1, skillsCliVersion: 'latest' });
  const warn = capture();
  assert.equal(await cmdApply(['skill-a'], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, log: warn.log, errorLog: warn.errorLog }), 0);
  assert.ok(warn.errors.some((l) => l.includes('ignoring invalid skillsCliVersion "latest"')), warn.errors.join('\n'));
  assert.deepEqual(calls[calls.length - 1].args, ['skills', 'update', '-g', '-y', 'skill-a']);

  // --update <bilinmeyen> JSON'da: kod 1, errors dizisi.
  const missing = capture();
  assert.equal(await cmdApply([], { update: 'nope' }, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, json: true, log: missing.log, errorLog: missing.errorLog }), 1);
  const missingOut = JSON.parse(missing.lines[0]);
  assert.equal(missingOut.ok, false);
  assert.equal(missingOut.exitCode, 1);
  assert.deepEqual(missingOut.toolUpdate, { id: 'nope', ok: false, error: 'not-configured' });
  assert.ok(missingOut.errors[0].includes('updates.nope'));

  // Başarısız skills update: kod 1, senkron yine çalışır.
  const failing = capture();
  const code = await cmdApply(['skill-a'], {}, { resolved: r, spawnImpl: () => ({ status: 3 }), collectStateImpl: fakeCollect, backupDir: null, json: true, log: failing.log, errorLog: failing.errorLog });
  assert.equal(code, 1);
  const failingOut = JSON.parse(failing.lines[0]);
  assert.equal(failingOut.skillsUpdate.ok, false);
  assert.equal(failingOut.skillsUpdate.status, 3);
});

function mkCheckHub({ lang = 'en', lock = null, catalogItems = null, skills = {} } = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  fs.mkdirSync(hub, { recursive: true });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang });
  if (lock) writeJson(path.join(hub, '.skill-lock.json'), lock);
  if (catalogItems) writeJson(path.join(hub, 'catalog.json'), { version: 1, items: catalogItems });
  for (const [name, content] of Object.entries(skills)) write(path.join(hub, 'skills', name, 'SKILL.md'), content);
  return { home, hub, resolved: resolveConfig({ homeDir: home }) };
}

const CHECK_FETCH = async (url) => {
  if (url.includes('/repos/o/r/commits')) return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] };
  if (url.includes('acme/demo/releases.atom')) return feed(atomXml([['v7.3.0', '2026-12-23T04:08:16Z']]));
  throw new Error(`unexpected url ${url}`);
};
const OUTDATED_LOCK = { skills: { 'up-skill': { source: 'o/r', skillPath: 'skills/up-skill/SKILL.md', sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z' } } };
const OUTDATED_ITEMS = { 'skills/bmad': { collection: 'BMAD Method', source: 'https://github.com/acme/demo' } };

test('cmdCheck: insan çıktısı t() üzerinden (tr/en), --strict güncel değil/hata varken kod 1, --json tools içinde wisehub-cli (self-update)', async () => {
  const tr = mkCheckHub({ lang: 'tr', lock: OUTDATED_LOCK, catalogItems: OUTDATED_ITEMS, skills: { bmad: '---\nname: bmad\nversion: 7.2.1\n---\n' } });
  const trOut = capture();
  assert.equal(await cmdCheck({
    resolved: tr.resolved, fetchImpl: CHECK_FETCH, runImpl: () => ({ status: 0, stdout: '9.0.0\n' }), log: trOut.log, errorLog: trOut.errorLog,
  }), 0, 'default exit code stays 0 even with outdated items');
  const trText = trOut.text();
  assert.ok(trText.includes('=== wisehub check (salt-rapor) ==='), trText);
  assert.ok(trText.includes("Lock'lu skill'ler: 1 · güncel değil: 1 · check edilemedi: 0"), trText);
  assert.ok(trText.includes('⬆ up-skill (o/r) — yerel: 2026-01-01T00:00:00Z · upstream: 2026-01-02T00:00:00Z'), trText);
  assert.ok(trText.includes('Uygulamak için: wisehub apply up-skill'), trText);
  assert.ok(trText.includes('wisehub-cli: yerel ' + CLI_VERSION + ' · npm latest 9.0.0 ⬆ GÜNCELLEME VAR'), trText);
  assert.ok(trText.includes('wisehub CLI güncellemesi var (' + CLI_VERSION + ' -> 9.0.0); güncelleme komutu: npm install -g wisehub@latest'), trText);

  const en = mkCheckHub({ lang: 'en', lock: OUTDATED_LOCK, catalogItems: OUTDATED_ITEMS, skills: { bmad: '---\nname: bmad\nversion: 7.2.1\n---\n' } });
  const enOut = capture();
  assert.equal(await cmdCheck({
    resolved: en.resolved, fetchImpl: CHECK_FETCH, runImpl: NPM_STUB, log: enOut.log, errorLog: enOut.errorLog,
  }), 0);
  const enText = enOut.text();
  assert.ok(enText.includes('=== wisehub check (read-only report) ==='), enText);
  assert.ok(enText.includes('Locked skills: 1 · outdated: 1 · could not check: 0'), enText);
  assert.ok(enText.includes('⬆ up-skill (o/r) — local: 2026-01-01T00:00:00Z · upstream: 2026-01-02T00:00:00Z'), enText);
  assert.ok(enText.includes('To apply: wisehub apply up-skill'), enText);
  assert.ok(enText.includes('1 skill(s) behind the latest tag: bmad'), enText);
  assert.ok(enText.includes(`wisehub-cli: local ${CLI_VERSION} · npm latest ${CLI_VERSION}`), enText);
  assert.ok(!enText.includes('UPDATE AVAILABLE'), enText);

  // --strict: güncel değil → 1; her şey güncel → 0.
  assert.equal(await cmdCheck({ resolved: en.resolved, fetchImpl: CHECK_FETCH, runImpl: NPM_STUB, strict: true, log: () => {} }), 1);
  assert.equal(await cmdCheck({ resolved: en.resolved, fetchImpl: async () => { throw new Error('offline'); }, runImpl: NPM_STUB, strict: true, log: () => {}, errorLog: () => {} }), 1, 'errors also fail --strict');
  const current = mkCheckHub({ lang: 'en' });
  assert.equal(await cmdCheck({ resolved: current.resolved, fetchImpl: CHECK_FETCH, runImpl: NPM_STUB, strict: true, log: () => {} }), 0);

  // --json: tools dizisinde wisehub-cli girdisi; outdated özet alanları.
  const json = capture();
  assert.equal(await cmdCheck({
    resolved: en.resolved, fetchImpl: CHECK_FETCH, runImpl: () => ({ status: 0, stdout: '9.0.0\n' }), json: true, strict: true, log: json.log, errorLog: json.errorLog,
  }), 1, 'CLI outdated counts under --strict');
  const parsed = JSON.parse(json.lines.join('\n'));
  assert.equal(parsed.cached, false);
  assert.equal(parsed.strict, true);
  const cli = parsed.tools.find((u) => u.id === 'wisehub-cli');
  assert.ok(cli, 'tools includes wisehub-cli');
  assert.equal(cli.self, true);
  assert.equal(cli.pkg, 'wisehub');
  assert.equal(cli.local, CLI_VERSION);
  assert.equal(cli.latest, '9.0.0');
  assert.equal(cli.outdated, true);
  assert.equal(cli.updateCommand, 'npm install -g wisehub@latest');
  assert.equal(parsed.summary.toolsChecked, 1);
  assert.equal(parsed.summary.toolsOutdated, 1);
  assert.deepEqual(parsed.outdated, { skills: ['up-skill'], tools: ['wisehub-cli'], collections: ['BMAD Method'] });
  assert.equal(parsed.collections[0].skillsBehind.count, 1);
  assert.equal(typeof parsed.generatedAt, 'string');
});

test('check --if-stale: önbellek yazılır, taze önbellek ağ çağrısı olmadan basılır, bayatlayınca yenilenir; --hook tek satır ya da sessizlik', async () => {
  const hub = mkCheckHub({ lock: OUTDATED_LOCK });
  const checkCacheFile = path.join(hub.home, 'cache', 'check-cache.json');
  const T0 = new Date('2026-12-26T10:00:00Z');
  let network = 0;
  const countedFetch = async (url) => { network += 1; return CHECK_FETCH(url); };

  // 1) İlk çalıştırma: tam kontrol + önbellek.
  const hook1 = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: countedFetch, runImpl: NPM_STUB, hook: true, ifStale: 24, checkCacheFile, now: T0,
    log: hook1.log, errorLog: hook1.errorLog,
  }), 0);
  assert.equal(network, 1);
  assert.deepEqual(hook1.lines, ['1 update(s) available: up-skill'], hook1.text());
  const cache = JSON.parse(fs.readFileSync(checkCacheFile, 'utf8'));
  assert.equal(cache.generatedAt, T0.toISOString());
  assert.equal(cache.summary.skillsOutdated, 1);
  assert.deepEqual(cache.outdated, { skills: ['up-skill'], tools: [], collections: [] });

  // 2) Taze önbellek (1 saat sonra): ağ yok, hook satırı önbellekten.
  network = 0;
  const hook2 = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: async () => { throw new Error('network must not be called'); }, runImpl: () => { throw new Error('npm must not be called'); },
    hook: true, ifStale: 24, checkCacheFile, now: new Date(T0.getTime() + 3600000), log: hook2.log, errorLog: hook2.errorLog,
  }), 0);
  assert.deepEqual(hook2.lines, ['1 update(s) available: up-skill']);
  assert.equal(network, 0);

  // 2b) İnsan çıktısı + JSON: önbellek notu.
  const human = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: async () => { throw new Error('no network'); }, runImpl: () => { throw new Error('no npm'); },
    ifStale: 24, checkCacheFile, now: new Date(T0.getTime() + 7200000), log: human.log, errorLog: human.errorLog,
  }), 0);
  assert.ok(human.text().includes('(cached 2h ago; refresh with "wisehub check" without --if-stale)'), human.text());
  assert.ok(human.text().includes('Locked skills: 1 · outdated: 1 · could not check: 0'), human.text());
  const cachedJson = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: async () => { throw new Error('no network'); }, runImpl: () => { throw new Error('no npm'); },
    ifStale: 24, checkCacheFile, json: true, now: new Date(T0.getTime() + 7200000), log: cachedJson.log, errorLog: cachedJson.errorLog,
  }), 0);
  const cached = JSON.parse(cachedJson.lines.join('\n'));
  assert.equal(cached.cached, true);
  assert.equal(cached.cacheAge, '2h');
  assert.equal(cached.generatedAt, T0.toISOString());
  assert.deepEqual(cached.outdated.skills, ['up-skill']);
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: async () => { throw new Error('no network'); }, runImpl: () => { throw new Error('no npm'); },
    ifStale: 24, checkCacheFile, json: true, strict: true, now: new Date(T0.getTime() + 7200000), log: () => {},
  }), 1, 'cached + --strict keeps the exit-code contract');

  // 3) Bayat (25 saat): tam kontrol, önbellek yenilenir.
  network = 0;
  const T1 = new Date(T0.getTime() + 25 * 3600000);
  const hook3 = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: countedFetch, runImpl: NPM_STUB, hook: true, ifStale: 24, checkCacheFile, now: T1,
    log: hook3.log, errorLog: hook3.errorLog,
  }), 0);
  assert.equal(network, 1);
  assert.equal(JSON.parse(fs.readFileSync(checkCacheFile, 'utf8')).generatedAt, T1.toISOString());

  // 4) Her şey güncelse hook hiçbir şey yazmaz.
  const quiet = mkCheckHub({});
  const quietOut = capture();
  assert.equal(await cmdCheck({
    resolved: quiet.resolved, fetchImpl: CHECK_FETCH, runImpl: NPM_STUB, hook: true, ifStale: 24,
    checkCacheFile: path.join(quiet.home, 'check-cache.json'), log: quietOut.log, errorLog: quietOut.errorLog,
  }), 0);
  assert.deepEqual(quietOut.lines, []);
  assert.equal(quietOut.errors.length, 0);

  // 5) Bozuk önbellek: uyarı + tam kontrol. Geçersiz --if-stale: kod 1.
  write(checkCacheFile, '{not json');
  const broken = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: countedFetch, runImpl: NPM_STUB, ifStale: 24, checkCacheFile, now: new Date(T0.getTime() + 1000),
    log: broken.log, errorLog: broken.errorLog,
  }), 0);
  assert.ok(broken.errors.some((l) => l.includes('check cache unreadable or invalid')), broken.errors.join('\n'));
  assert.ok(JSON.parse(fs.readFileSync(checkCacheFile, 'utf8')).summary);
  const badValue = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: async () => { throw new Error('no network'); }, runImpl: () => { throw new Error('no npm'); },
    ifStale: 'abc', checkCacheFile, log: badValue.log, errorLog: badValue.errorLog,
  }), 1);
  assert.ok(badValue.errors[0].includes('Invalid --if-stale value: abc'));
  // --if-stale değersiz → varsayılan 24 saat.
  const noValue = capture();
  assert.equal(await cmdCheck({
    resolved: hub.resolved, fetchImpl: async () => { throw new Error('no network'); }, runImpl: () => { throw new Error('no npm'); },
    ifStale: true, checkCacheFile, now: new Date(T0.getTime() + 1000), log: noValue.log, errorLog: noValue.errorLog,
  }), 0);
  assert.ok(noValue.text().includes('(cached'), noValue.text());
});

test('checkCatalogUpstream: catalog.json GitHub release/tag kontrolü, yerel sürüm algılama, no-release/hata', async () => {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: {
      'skills/bmad-core': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' },
      'skills/bmad-helper': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' },
      'skills/geo': { collection: 'GEO SEO', source: 'https://github.com/zubair-trabzada/geo-seo-claude', sourceVersion: '2.0.0' },
      'skills/current': { collection: 'Current', source: 'https://github.com/acme/current', sourceVersion: 'v1.2.3' },
      'skills/unknown': { collection: 'Unknown', source: 'https://github.com/acme/unknown' },
      'skills/broken': { collection: 'Broken', source: 'https://github.com/acme/missing' },
    },
  });
  write(path.join(hub, 'skills', 'bmad-core', 'bmod.toml'), '[bmod]\nversion = "7.2.1"\n');
  const resolved = resolveConfig({ homeDir: home });
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.includes('bmad-code-org/BMAD-METHOD/releases.atom')) {
      return feed(atomXml([['v7.3.0', '2026-12-23T04:08:16Z']]));
    }
    if (url.includes('geo-seo-claude/releases.atom')) return feed(atomXml([]));
    if (url.includes('geo-seo-claude/tags.atom')) return feed(atomXml([]));
    if (url.includes('acme/current/releases.atom')) return feed(atomXml([]));
    if (url.includes('acme/current/tags.atom')) {
      return feed(atomXml([['v1.0.0', '2026-01-01T00:00:00Z'], ['v1.2.3', '2026-02-01T00:00:00Z'], ['v1.1.0', '2026-01-15T00:00:00Z']]));
    }
    if (url.includes('acme/unknown/releases.atom')) {
      return feed(atomXml([['v1.0.0', '2026-12-01T00:00:00Z']]));
    }
    if (url.includes('acme/missing/releases.atom')) return { ok: false, status: 403, text: async () => '' };
    throw new Error(`unexpected url ${url}`);
  };
  const res = await checkCatalogUpstream({ resolved, fetchImpl });
  assert.equal(res.summary.sourcesChecked, 5);
  assert.equal(res.summary.sourcesOutdated, 1);
  assert.equal(res.summary.noRelease, 1);
  assert.equal(res.summary.localVersionUnknown, 1);
  assert.equal(res.summary.sourceErrors, 1);
  assert.equal(res.outdated, true);
  const bmad = res.sources.find((s) => s.repo === 'bmad-code-org/BMAD-METHOD');
  assert.equal(bmad.name, 'BMAD Method');
  assert.equal(bmad.itemCount, 2, 'aynı repo tek kaynak olarak gruplanır');
  assert.equal(bmad.localVersion, '7.2.1');
  assert.equal(bmad.localVersionSource, 'skills/bmad-core/bmod.toml');
  assert.equal(bmad.latestTag, 'v7.3.0');
  assert.equal(bmad.latestVersion, '7.3.0');
  assert.equal(bmad.releaseName, null);
  assert.equal(bmad.publishedAt, '2026-12-23T04:08:16Z');
  assert.equal(bmad.status, 'outdated');
  assert.equal(bmad.outdated, true);
  assert.deepEqual(bmad.skillsBehind, { count: 1, names: ['bmad-core'] }, 'additive: bmad-core (7.2.1) is behind 7.3.0; bmad-helper has no version → unknown');
  const geo = res.sources.find((s) => s.repo === 'zubair-trabzada/geo-seo-claude');
  assert.equal(geo.localVersion, '2.0.0');
  assert.equal(geo.localVersionSource, 'catalog.json');
  assert.equal(geo.status, 'no-release');
  assert.equal(geo.outdated, false);
  assert.equal(geo.skillsBehind, null, 'no latest tag → nothing to compare');
  const current = res.sources.find((s) => s.repo === 'acme/current');
  assert.equal(current.latestTag, 'v1.2.3', 'tag listesinden en yüksek semver seçilir');
  assert.equal(current.status, 'current');
  assert.equal(current.outdated, false);
  const unknown = res.sources.find((s) => s.repo === 'acme/unknown');
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.localVersion, null);
  assert.equal(unknown.outdated, false);
  const broken = res.sources.find((s) => s.repo === 'acme/missing');
  assert.equal(broken.status, 'error');
  assert.equal(broken.error, 'GitHub rate limit (403)');
  assert.equal(urls.filter((u) => u.includes('bmad-code-org')).length, 1, 'grup tek kez sorgulanır');

  const emptyHome = tmpdir();
  writeJson(path.join(emptyHome, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(emptyHome, 'hub') } });
  const empty = await checkCatalogUpstream({
    resolved: resolveConfig({ homeDir: emptyHome }),
    fetchImpl: () => { throw new Error('network should not be called'); },
  });
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.outdated, false);
});

test('cmdCheck --json: koleksiyon güncellemesi JSON ve insan çıktısında görünür', async () => {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: { 'skills/bmad': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' } },
  });
  write(path.join(hub, 'skills', 'bmad', 'SKILL.md'), '---\nname: bmad\ndescription: BMad\nversion: 7.2.1\n---\nBody\n');
  const resolved = resolveConfig({ homeDir: home });
  const fetchImpl = async (url) => {
    if (url.includes('/releases.atom')) return feed(atomXml([['v7.3.0', '2026-12-23T04:08:16Z']]));
    throw new Error(`unexpected url ${url}`);
  };
  const jsonLogs = capture();
  assert.equal(await cmdCheck({ resolved, fetchImpl, json: true, runImpl: NPM_STUB, log: jsonLogs.log, errorLog: jsonLogs.errorLog }), 0);
  const parsed = JSON.parse(jsonLogs.lines.join('\n'));
  assert.equal(parsed.summary.collectionsChecked, 1);
  assert.equal(parsed.summary.collectionsOutdated, 1);
  assert.equal(parsed.collections[0].name, 'BMAD Method');
  assert.equal(parsed.collections[0].status, 'outdated');
  const lines = capture();
  assert.equal(await cmdCheck({ resolved, fetchImpl, runImpl: NPM_STUB, log: lines.log, errorLog: lines.errorLog }), 0);
  const human = lines.text();
  assert.ok(human.includes('BMAD Method'));
  assert.ok(human.includes('7.2.1'));
  assert.ok(human.includes('v7.3.0'));
});
