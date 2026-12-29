'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, isValidRange, satisfiesRange, readSkillVersion, validateDeps, checkDeps,
  depsTree, cmdLock, cmdOutdated, BUILTIN_HARNESSES, resolveHarnesses,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-ver2-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function mkHub(files = {}, cfg = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en', ...cfg });
  for (const [rel, content] of Object.entries(files)) write(path.join(hub, rel), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
const SKILL = (name, version) => `---\nname: ${name}\ndescription: ${name} skill\n${version ? `version: ${version}\n` : ''}---\n\nBody\n`;
const NOW = new Date('2026-12-18T18:00:00.000Z');

test('semver aralıkları: isValidRange + satisfiesRange (>=, <=, ^, ~, exact, *)', () => {
  for (const r of ['>=1.2.0 <2.0.0', '^1.2.3', '~1.2.3', '1.2.3', '=1.2.3', '*', '>= 1.2.0']) {
    assert.equal(isValidRange(r), true, r);
  }
  for (const r of ['', '   ', '>=1.2', '^1.2', 'abc', '>=1.2.3 <', '!=1.0.0', 5, null]) {
    assert.equal(isValidRange(r), false, String(r));
  }
  assert.equal(satisfiesRange('1.5.0', '^1.2.3'), true);
  assert.equal(satisfiesRange('1.2.2', '^1.2.3'), false);
  assert.equal(satisfiesRange('2.0.0', '^1.2.3'), false);
  assert.equal(satisfiesRange('0.2.5', '^0.2.3'), true);
  assert.equal(satisfiesRange('0.3.0', '^0.2.3'), false);
  assert.equal(satisfiesRange('0.0.3', '^0.0.3'), true);
  assert.equal(satisfiesRange('0.0.4', '^0.0.3'), false);
  assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
  assert.equal(satisfiesRange('1.5.0', '>=1.2.0 <2.0.0'), true);
  assert.equal(satisfiesRange('2.0.0', '>=1.2.0 <2.0.0'), false);
  assert.equal(satisfiesRange('1.1.9', '>=1.2.0 <2.0.0'), false);
  assert.equal(satisfiesRange('9.9.9', '*'), true);
  assert.equal(satisfiesRange('bad', '*'), false);
  assert.equal(satisfiesRange('1.0.0', 'bad'), false);
});

test('deps skillRanges: şema, eksik sürüm uyarısı, uyumsuz sürüm hatası, deps tree skillRanges', () => {
  const valid = validateDeps({ version: 1, skills: ['beta', 'gamma'], skillRanges: { gamma: '>=2.0.0', beta: ' ^1.2.0 ' } });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.deps.skillRanges, { beta: '^1.2.0', gamma: '>=2.0.0' });
  for (const bad of [
    { version: 1, skills: ['beta'], skillRanges: [] },
    { version: 1, skills: ['beta'], skillRanges: { beta: 'bad-range' } },
    { version: 1, skills: ['beta'], skillRanges: { gamma: '^1.0.0' } },
    { version: 1, skills: ['beta'], skillRanges: { '../x': '^1.0.0' } },
  ]) {
    const r = validateDeps(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  const tr = validateDeps({ version: 1, skills: ['beta'], skillRanges: { beta: 'bad' } }, { lang: 'tr' });
  assert.ok(tr.error.includes('geçersiz sürüm aralığı'));

  const { resolved, hub } = mkHub({
    'skills/alpha/SKILL.md': SKILL('alpha', '1.0.0'),
    'skills/alpha/deps.json': {
      version: 1,
      skills: ['beta', 'gamma', 'delta'],
      skillRanges: { beta: '^1.2.0', gamma: '>=2.0.0', delta: '^1.0.0' },
    },
    'skills/beta/SKILL.md': SKILL('beta', '1.5.0'),
    'skills/gamma/SKILL.md': SKILL('gamma', '1.0.0'),
    'skills/delta/SKILL.md': SKILL('delta'),
  });
  assert.equal(readSkillVersion(resolved.paths.skillsDir, 'beta'), '1.5.0');
  assert.equal(readSkillVersion(resolved.paths.skillsDir, 'delta'), null);
  const res = checkDeps({ resolved, env: {}, commandExists: () => true });
  assert.equal(res.ok, false);
  const unsat = res.issues.filter((i) => i.code === 'deps.version-unsatisfied');
  assert.equal(unsat.length, 1);
  assert.equal(unsat[0].severity, 'error');
  assert.equal(unsat[0].skill, 'alpha');
  assert.equal(unsat[0].target, 'gamma');
  assert.ok(unsat[0].message.includes('1.0.0'));
  assert.ok(unsat[0].message.includes('>=2.0.0'));
  const missingVer = res.issues.filter((i) => i.code === 'deps.missing-version');
  assert.equal(missingVer.length, 1);
  assert.equal(missingVer[0].severity, 'warn');
  assert.equal(missingVer[0].target, 'delta');
  assert.deepEqual(res.summary, { skillsChecked: 4, declarations: 1, errors: 1, warnings: 1 });

  const tree = depsTree({ resolved, skill: 'alpha' });
  assert.deepEqual(tree.skillRanges, { beta: '^1.2.0', delta: '^1.0.0', gamma: '>=2.0.0' });
  assert.equal(tree.ok, true);
  assert.ok(hub);
});

test('lock + outdated: preview/apply, drift (added/removed/changed), no-lock ve symlink hedef reddi', () => {
  const { resolved, hub } = mkHub({
    'skills/alpha/SKILL.md': SKILL('alpha', '1.0.0'),
    'skills/beta/SKILL.md': SKILL('beta'),
  });
  const previewLogs = [];
  assert.equal(cmdLock({ resolved, json: true, now: NOW, log: (...a) => previewLogs.push(a.join(' ')) }), 0);
  const preview = JSON.parse(previewLogs.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.file, 'hub.lock.json');
  assert.equal(preview.lock.version, 1);
  assert.equal(preview.lock.generatedAt, NOW.toISOString());
  assert.equal(preview.lock.skills.alpha.version, '1.0.0');
  assert.equal(preview.lock.skills.beta.version, null);
  assert.match(preview.lock.skills.alpha.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!fs.existsSync(path.join(hub, 'hub.lock.json')));

  const human = [];
  assert.equal(cmdLock({ resolved, now: NOW, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('Preview'));

  const applyLogs = [];
  assert.equal(cmdLock({ resolved, apply: true, json: true, now: NOW, log: (...a) => applyLogs.push(a.join(' ')) }), 0);
  assert.equal(JSON.parse(applyLogs.join('\n')).applied, true);
  assert.ok(fs.existsSync(path.join(hub, 'hub.lock.json')));

  const outLogs = [];
  assert.equal(cmdOutdated({ resolved, json: true, now: NOW, log: (...a) => outLogs.push(a.join(' ')) }), 0);
  const up = JSON.parse(outLogs.join('\n'));
  assert.equal(up.locked, true);
  assert.equal(up.outdated, false);
  assert.deepEqual(up.summary, { added: 0, removed: 0, changed: 0 });

  rmTree(path.join(hub, 'skills', 'beta'));
  write(path.join(hub, 'skills', 'gamma', 'SKILL.md'), SKILL('gamma', '1.0.0'));
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), SKILL('alpha', '1.1.0'));
  const driftLogs = [];
  assert.equal(cmdOutdated({ resolved, json: true, now: NOW, log: (...a) => driftLogs.push(a.join(' ')) }), 1);
  const drift = JSON.parse(driftLogs.join('\n'));
  assert.equal(drift.outdated, true);
  assert.deepEqual(drift.added, ['gamma']);
  assert.deepEqual(drift.removed, ['beta']);
  assert.equal(drift.changed.length, 1);
  assert.equal(drift.changed[0].skill, 'alpha');
  assert.equal(drift.changed[0].lockedVersion, '1.0.0');
  assert.equal(drift.changed[0].currentVersion, '1.1.0');
  const driftHuman = [];
  assert.equal(cmdOutdated({ resolved, now: NOW, log: (...a) => driftHuman.push(a.join(' ')) }), 1);
  assert.ok(driftHuman.join('\n').includes('alpha'));

  const noLock = mkHub();
  const errs = [];
  assert.equal(cmdOutdated({ resolved: noLock.resolved, errorLog: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.join('\n').includes('hub.lock.json'));
  const noLockJson = [];
  assert.equal(cmdOutdated({ resolved: noLock.resolved, json: true, log: (...a) => noLockJson.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(noLockJson.join('\n')).locked, false);

  const blocked = mkHub({ 'skills/alpha/SKILL.md': SKILL('alpha', '1.0.0') });
  fs.mkdirSync(path.join(blocked.hub, 'hub.lock.json'));
  const blockedErrs = [];
  assert.equal(cmdLock({ resolved: blocked.resolved, apply: true, errorLog: (...a) => blockedErrs.push(a.join(' ')) }), 1);
  assert.ok(blockedErrs.length === 1);
});

test('harness hooks yetenek alanı: builtin + custom override', () => {  for (const h of BUILTIN_HARNESSES) assert.equal(typeof h.hooks, 'string');
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: path.join(home, 'hub') },
    harnesses: { my: { skillsDir: path.join(home, 'my-skills'), hooks: 'custom-hooks' } },
  });
  const resolved = resolveConfig({ homeDir: home });
  const hs = resolveHarnesses({ config: resolved.config, paths: resolved.paths, homeDir: home, legacy: false });
  const by = Object.fromEntries(hs.map((h) => [h.id, h]));
  assert.equal(by.claude.hooks, 'hooks');
  assert.equal(by.codex.hooks, 'hooks');
  assert.equal(by.my.hooks, 'custom-hooks');
});

test('outdated --upstream: GitHub skill + npm tool kontrolü, offlinede ağa çıkmaz', async () => {
  const { resolved, home, hub } = mkHub(
    { 'skills/alpha/SKILL.md': SKILL('alpha', '1.0.0') },
    { updates: { toolx: { kind: 'npm', pkg: 'toolx', versionFile: '~/.toolx/version.toml', cmd: 'npx toolx install' } } },
  );
  write(path.join(home, '.toolx', 'version.toml'), 'version = "1.0.0"\n');
  assert.equal(cmdLock({ resolved, apply: true, now: NOW, log: () => {} }), 0);
  writeJson(path.join(hub, '.skill-lock.json'), {
    skills: {
      alpha: {
        source: 'o/r', skillPath: 'skills/alpha/SKILL.md', sourceUrl: 'https://github.com/o/r.git',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      removed: {
        source: 'o/r', skillPath: 'skills/removed/SKILL.md', sourceUrl: 'https://github.com/o/r.git',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      setupSkill: {
        source: 'setup:x', sourceType: 'setup', updatedAt: '2026-01-01T00:00:00Z',
      },
    },
  });

  // Varsayılan outdated offline kalır; fetchImpl hiç çağrılmaz.
  const offlineLogs = [];
  const offlineCode = cmdOutdated({
    resolved, json: true, now: NOW,
    fetchImpl: () => { throw new Error('network should not be called'); },
    log: (...a) => offlineLogs.push(a.join(' ')),
  });
  assert.equal(offlineCode, 0);
  const offline = JSON.parse(offlineLogs.join('\n'));
  assert.equal(Object.prototype.hasOwnProperty.call(offline, 'upstream'), false);

  // Upstream: yeni commit + yeni npm sürümü -> exit 1, .skill-lock kuralları uygulanır.
  const urls = [];
  const logs = [];
  const code = await cmdOutdated({
    resolved, upstream: true, json: true, now: NOW,
    fetchImpl: async (url) => {
      urls.push(url);
      return {
        ok: true, status: 200,
        json: async () => [{ sha: 'newsha', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }],
      };
    },
    runImpl: () => ({ status: 0, stdout: '2.0.0\n' }),
    log: (...a) => logs.push(a.join(' ')),
  });
  assert.equal(code, 1);
  const res = JSON.parse(logs.join('\n'));
  assert.equal(res.outdated, false, 'yerel lock sapması yok');
  assert.equal(res.upstream.outdated, true);
  assert.deepEqual(res.upstream.skills.map((s) => s.name), ['alpha'], 'lock dışı ve setup girdileri filtrelenir');
  assert.equal(res.upstream.skills[0].outdated, true);
  assert.equal(res.upstream.tools.length, 1);
  assert.equal(res.upstream.tools[0].id, 'toolx');
  assert.equal(res.upstream.tools[0].outdated, true);
  assert.deepEqual(res.upstream.collections, []);
  assert.equal(res.upstream.summary.skillsChecked, 1);
  assert.equal(res.upstream.summary.toolsChecked, 1);
  assert.equal(res.upstream.summary.collectionsChecked, 0);
  assert.equal(res.upstream.summary.errors, 0);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes('/repos/o/r/commits'));

  // Upstream güncel: aynı tarih + aynı npm sürümü -> exit 0.
  const upToDateLogs = [];
  const code2 = await cmdOutdated({
    resolved, upstream: true, json: true, now: NOW,
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => [{ sha: 'oldsha', commit: { committer: { date: '2026-01-01T00:00:00Z' } } }],
    }),
    runImpl: () => ({ status: 0, stdout: '1.0.0\n' }),
    log: (...a) => upToDateLogs.push(a.join(' ')),
  });
  assert.equal(code2, 0);
  const res2 = JSON.parse(upToDateLogs.join('\n'));
  assert.equal(res2.upstream.outdated, false);
  assert.equal(res2.upstream.summary.errors, 0);

  const humanLogs = [];
  const humanCode = await cmdOutdated({
    resolved, upstream: true, now: NOW,
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => [{ sha: 'newsha', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }],
    }),
    runImpl: () => ({ status: 0, stdout: '2.0.0\n' }),
    log: (...a) => humanLogs.push(a.join(' ')),
  });
  assert.equal(humanCode, 1);
  assert.ok(humanLogs.join('\n').includes('Upstream check'));
  assert.ok(humanLogs.join('\n').includes('alpha'));
  assert.ok(humanLogs.join('\n').includes('toolx'));
});

test('CLI outdated --upstream: upstream bloğu JSON çıktısına eklenir (ağsız boş durum)', () => {
  const { resolved, home } = mkHub({ 'skills/alpha/SKILL.md': SKILL('alpha', '1.0.0') });
  assert.equal(cmdLock({ resolved, apply: true, now: NOW, log: () => {} }), 0);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'wisehub.js'), 'outdated', '--upstream', '--json'], {
    encoding: 'utf8', env, cwd: path.join(__dirname, '..'),
  });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.upstream.outdated, false);
  assert.deepEqual(parsed.upstream.skills, []);
  assert.deepEqual(parsed.upstream.tools, []);
  assert.deepEqual(parsed.upstream.collections, []);
  assert.deepEqual(parsed.upstream.summary, {
    skillsChecked: 0, skillsOutdated: 0, skillErrors: 0,
    toolsChecked: 0, toolsOutdated: 0, toolErrors: 0,
    collectionsChecked: 0, collectionsOutdated: 0, collectionErrors: 0,
    errors: 0,
  });
});

test('outdated --upstream: katalog koleksiyon güncellemesi exit 1 + JSON collections', async () => {
  const { resolved } = mkHub({
    'skills/alpha/SKILL.md': SKILL('alpha', '1.0.0'),
    'skills/alpha/bmod.toml': '[bmod]\nversion = "7.2.1"\n',
    'catalog.json': {
      version: 1,
      items: { 'skills/alpha': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' } },
    },
  });
  assert.equal(cmdLock({ resolved, apply: true, now: NOW, log: () => {} }), 0);
  const logs = [];
  const code = await cmdOutdated({
    resolved, upstream: true, json: true, now: NOW,
    fetchImpl: async (url) => {
      if (url.includes('bmad-code-org/BMAD-METHOD/releases.atom')) {
        return { ok: true, status: 200, text: async () => '<feed><entry><title>v7.3.0</title><updated>2026-12-23T04:08:16Z</updated></entry></feed>' };
      }
      throw new Error(`unexpected url ${url}`);
    },
    log: (...a) => logs.push(a.join(' ')),
  });
  assert.equal(code, 1);
  const parsed = JSON.parse(logs.join('\n'));
  assert.equal(parsed.upstream.collections.length, 1);
  assert.equal(parsed.upstream.collections[0].status, 'outdated');
  // 1.20 (collection slice): skill sürümü bmod.toml'dan önce SKILL.md frontmatter'ından okunur → 1.0.0.
  assert.equal(parsed.upstream.collections[0].localVersion, '1.0.0');
  assert.equal(parsed.upstream.collections[0].latestTag, 'v7.3.0');
  assert.equal(parsed.upstream.summary.collectionsChecked, 1);
  assert.equal(parsed.upstream.summary.collectionsOutdated, 1);
  assert.equal(parsed.upstream.summary.errors, 0);
  assert.equal(parsed.upstream.outdated, true);
});
