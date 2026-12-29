'use strict';
// machine push (repo tarafı) testleri — tümü geçici HOME dizinlerinde; uzak depo = yerel bare repo (ağ yok).
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runSync } = require('../src/spawn.js');
const { validateSetup, readSetupFile } = require('../src/setups.js');
const repo = require('../src/machine-repo.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

// Geçici git depoları için kimlik/istem ayarları (yalnız bu test süreci).
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'wisehub-test', GIT_AUTHOR_EMAIL: 'wisehub-test@example.invalid',
  GIT_COMMITTER_NAME: 'wisehub-test', GIT_COMMITTER_EMAIL: 'wisehub-test@example.invalid',
  GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
});

function git(args) {
  const r = runSync('git', args, { encoding: 'utf8' });
  assert.ok(r.ok, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function tempHome() {
  return fs.realpathSync.native(mkdtemp(path.join(os.tmpdir(), 'wsh-mrepo-')));
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function listTree(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out.push(r);
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out.sort();
}

function makeHub(home, hubRoot = path.join(home, '.agents')) {
  write(path.join(hubRoot, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\n# alpha\n');
  write(path.join(hubRoot, 'skills', 'alpha', 'refs', 'notes.md'), 'notes\n');
  write(path.join(hubRoot, 'agents', 'helper.md'), '---\nname: helper\n---\n');
  write(path.join(hubRoot, 'mcp', 'fs.json'), JSON.stringify({ name: 'fs', command: 'npx' }));
  write(path.join(hubRoot, 'catalog.json'), JSON.stringify({ version: 1, skills: [] }));
  return hubRoot;
}

/** Yerel "uzak" depo: seed klonundan ilk commit push edilir, bare HEAD o dala ayarlanır. */
function makeBare(home) {
  const bare = path.join(home, 'remote.git');
  git(['init', '--bare', '--quiet', bare]);
  const seed = path.join(home, 'seed');
  git(['clone', '--quiet', '--', bare, seed]);
  write(path.join(seed, 'README.md'), 'hub\n');
  git(['-C', seed, 'add', '-A']);
  git(['-C', seed, 'commit', '--quiet', '-m', 'seed']);
  git(['-C', seed, 'push', '--quiet', '-u', 'origin', 'HEAD']);
  git(['-C', bare, 'symbolic-ref', 'HEAD', `refs/heads/${git(['-C', seed, 'symbolic-ref', '--short', 'HEAD'])}`]);
  return { bare, seed };
}

function makeResolved(home, { hubRoot, repoUrl = null, branch = null, name = null, reposDir, lang = 'en' } = {}) {
  return {
    config: { lang, machine: { name, repo: repoUrl, branch } },
    paths: {
      home, hubRoot, skillsDir: path.join(hubRoot, 'skills'), setupsDir: path.join(hubRoot, 'setups'),
      backupDir: path.join(home, 'wise-skill-hub-backup-2026-12-27'),
      ...(reposDir ? { reposDir } : {}),
    },
    legacy: true,
  };
}

function gitSpy() {
  const calls = [];
  const impl = (args) => { calls.push(args); return repo.defaultGitImpl(args); };
  return { calls, impl };
}

// src/machine.js varsa onun slug'ı, yoksa modüldeki fallback ile aynı kural.
function slugFor(name) {
  try { return require('../src/machine.js').slugifyMachineName(name); } catch { return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }
}

function fakeState(name, slug) {
  return { name, slug, skills: [{ name: 'alpha' }, { name: 'Bad Name' }], agents: [{ name: 'helper' }], mcp: [{ name: 'fs' }], setups: [] };
}

function saveSpy() {
  const seen = [];
  const impl = ({ dir, name, apply }) => {
    seen.push({ dir, name, apply });
    write(path.join(dir, 'machines', `${slugFor(name)}.json`), `${JSON.stringify({ name })}\n`);
    return 0;
  };
  return { seen, impl };
}

function capture() {
  const out = []; const errs = [];
  return { out, errs, log: (m) => out.push(m), err: (m) => errs.push(m) };
}

// --- satır sonu dönüşümü (core.autocrlf) ---

const LF_SKILL = '---\nname: alpha\ndescription: Alpha\n---\n# alpha\nline1\nline2\n';
const GITATTRIBUTES = '# wisehub: keep file bytes identical on every machine (no line-ending conversion)\n* -text\n';

function seedSkill(seed) {
  write(path.join(seed, 'skills', 'alpha', 'SKILL.md'), LF_SKILL);
  git(['-C', seed, 'add', '-A']);
  git(['-C', seed, 'commit', '--quiet', '-m', 'skill']);
  git(['-C', seed, 'push', '--quiet']);
}

/** Windows benzeri makine: her git çağrısına komut satırından -c core.autocrlf=true eklenir (en yüksek öncelik). */
function autocrlfOnGit() {
  return (args, opts) => repo.defaultGitImpl(['-c', 'core.autocrlf=true', ...args], opts);
}

/** Eski sürümle / kullanıcı tarafından autocrlf=true ile klonlanmış depo: çalışma ağacı CRLF, yerel config true. */
function convertedClone(bare, dir) {
  git(['-c', 'core.autocrlf=true', 'clone', '--quiet', '--', bare, dir]);
  git(['-C', dir, 'config', '--local', 'core.autocrlf', 'true']);
}

function localAutocrlf(dir) {
  return git(['-C', dir, 'config', '--local', '--get', 'core.autocrlf']);
}

test('repoSlug: URL biçimlerinden kararlı klasör adı', () => {
  assert.equal(repo.repoSlug('https://github.com/o/r.git'), 'o-r');
  assert.equal(repo.repoSlug('git@github.com:o/r.git'), 'o-r');
  assert.equal(repo.repoSlug('o/r'), 'o-r');
  assert.equal(repo.repoSlug('ssh://git@github.com/o/r.git'), 'o-r');
  assert.equal(repo.repoSlug('https://github.com/o/r/'), 'o-r');
  assert.equal(repo.repoSlug('https://github.com/o/My Repo.git'), 'o-my-repo');
  assert.equal(repo.repoSlug('https://github.com/o'), 'o');
  assert.equal(repo.repoSlug('file:///C:/tmp/x/remote.git'), 'x-remote');
  assert.equal(repo.repoSlug('C:\\tmp\\x\\remote.git'), 'x-remote');
  assert.equal(repo.repoSlug('../..'), 'repo');
  assert.equal(repo.repoSlug(''), 'repo');
});

test('ensureRepoClone: klonla, fetch:false ağ yok, pull günceller, kirli ağaç reddedilir, güvenli olmayan URL reddedilir', () => {
  const home = tempHome();
  try {
    const { bare, seed } = makeBare(home);
    const resolved = makeResolved(home, { hubRoot: path.join(home, '.agents'), reposDir: path.join(home, 'repos') });
    const spy = gitSpy();
    const cloned = repo.ensureRepoClone({ resolved, repo: bare, gitImpl: spy.impl });
    assert.ok(cloned.ok, cloned.text);
    assert.equal(cloned.action, 'cloned');
    assert.equal(cloned.dir, path.join(home, 'repos', repo.repoSlug(bare)));
    assert.ok(fs.existsSync(path.join(cloned.dir, 'README.md')));

    const before = spy.calls.length;
    const cached = repo.ensureRepoClone({ resolved, repo: bare, fetch: false, gitImpl: spy.impl });
    assert.ok(cached.ok); assert.equal(cached.action, 'unchanged'); assert.equal(spy.calls.length, before);

    write(path.join(seed, 'README.md'), 'hub v2\n');
    git(['-C', seed, 'commit', '--quiet', '-am', 'v2']);
    git(['-C', seed, 'push', '--quiet']);
    const updated = repo.ensureRepoClone({ resolved, repo: bare, gitImpl: spy.impl });
    assert.ok(updated.ok, updated.text); assert.equal(updated.action, 'updated');
    assert.equal(fs.readFileSync(path.join(cloned.dir, 'README.md'), 'utf8'), 'hub v2\n');
    assert.equal(repo.ensureRepoClone({ resolved, repo: bare, gitImpl: spy.impl }).action, 'unchanged');

    write(path.join(cloned.dir, 'README.md'), 'local edit\n');
    const dirty = repo.ensureRepoClone({ resolved, repo: bare, gitImpl: spy.impl });
    assert.equal(dirty.ok, false); assert.equal(dirty.error, 'dirty-worktree'); assert.equal(dirty.dir, cloned.dir);
    assert.equal(fs.readFileSync(path.join(cloned.dir, 'README.md'), 'utf8'), 'local edit\n');

    const n = spy.calls.length;
    assert.equal(repo.ensureRepoClone({ resolved, repo: '--upload-pack=evil', gitImpl: spy.impl }).error, 'unsafe-url');
    assert.equal(repo.ensureRepoClone({ resolved, repo: 'ext::sh -c id', gitImpl: spy.impl }).error, 'unsafe-transport');
    assert.equal(repo.ensureRepoClone({ resolved, repo: bare, branch: '-x', gitImpl: spy.impl }).error, 'unsafe-branch');
    assert.equal(spy.calls.length, n);

    // reposDir verilmezse <home>/.wise-skill-hub/repos
    const fallback = repo.ensureRepoClone({ resolved: makeResolved(home, { hubRoot: path.join(home, '.agents') }), repo: bare, fetch: false });
    assert.ok(fallback.ok, fallback.text);
    assert.equal(fallback.dir, path.join(home, '.wise-skill-hub', 'repos', repo.repoSlug(bare)));
  } finally {
    rmTree(home);
  }
});

test('resolveHubRepo: git-backed hub yerinde, legacy hub yönetilen klon, repo yoksa no-repo (+hint)', () => {
  const home = tempHome();
  try {
    const { bare } = makeBare(home);
    const hubRoot = makeHub(home);
    const spy = gitSpy();
    const resolved = makeResolved(home, { hubRoot, repoUrl: bare, reposDir: path.join(home, 'repos') });

    const legacy = repo.resolveHubRepo({ resolved, gitImpl: spy.impl });
    assert.ok(legacy.ok); assert.equal(legacy.mode, 'clone');
    assert.equal(legacy.dir, path.join(home, 'repos', repo.repoSlug(bare))); assert.equal(legacy.repo, bare);
    assert.equal(spy.calls.length, 0, 'legacy hub için git çağrılmamalı');

    const other = path.join(home, 'other.git');
    assert.equal(repo.resolveHubRepo({ resolved, repo: other, gitImpl: spy.impl }).dir, path.join(home, 'repos', repo.repoSlug(other)));

    const none = repo.resolveHubRepo({ resolved: makeResolved(home, { hubRoot }), gitImpl: spy.impl });
    assert.equal(none.ok, false); assert.equal(none.error, 'no-repo'); assert.equal(typeof none.hint, 'string');
    assert.equal(spy.calls.length, 0);

    const unsafe = repo.resolveHubRepo({ resolved, repo: '-oProxyCommand=x', gitImpl: spy.impl });
    assert.equal(unsafe.ok, false); assert.equal(unsafe.error, 'unsafe-url');

    const gitHub = path.join(home, 'hub');
    write(path.join(gitHub, 'skills', 'b', 'SKILL.md'), '---\nname: b\n---\n');
    git(['init', '--quiet', gitHub]);
    git(['-C', gitHub, 'add', '-A']);
    git(['-C', gitHub, 'commit', '--quiet', '-m', 'init']);
    const inplace = repo.resolveHubRepo({ resolved: makeResolved(home, { hubRoot: gitHub }), gitImpl: spy.impl });
    assert.ok(inplace.ok); assert.equal(inplace.mode, 'in-place'); assert.equal(path.normalize(inplace.dir), fs.realpathSync.native(gitHub));
    assert.equal(repo.resolveHubRepo({ resolved: makeResolved(home, { hubRoot: path.join(gitHub, 'skills') }), gitImpl: spy.impl }).mode, 'in-place');
  } finally {
    rmTree(home);
  }
});

test('planMirror/applyMirror: create, unchanged, update, silme yalnız mirror (protect hariç), symlink/dotfile/büyük dosya atlanır', () => {
  const home = tempHome();
  try {
    const hubRoot = makeHub(home);
    const repoDir = path.join(home, 'clone');
    const resolved = makeResolved(home, { hubRoot });

    const plan1 = repo.planMirror({ resolved, repoDir });
    assert.deepEqual(plan1.actions.map((a) => a.path), ['skills/alpha/SKILL.md', 'skills/alpha/refs/notes.md', 'agents/helper.md', 'mcp/fs.json', 'catalog.json']);
    assert.ok(plan1.actions.every((a) => a.kind === 'create'));
    assert.equal(plan1.summary.create, 5); assert.equal(plan1.summary.areas.skills.create, 2); assert.equal(plan1.summary.bytes, plan1.actions.reduce((n, a) => n + a.bytes, 0));
    const applied = repo.applyMirror(plan1, { resolved, repoDir });
    assert.deepEqual({ created: applied.created, updated: applied.updated, deleted: applied.deleted, failed: applied.failed }, { created: 5, updated: 0, deleted: 0, failed: [] });
    assert.equal(fs.readFileSync(path.join(repoDir, 'skills', 'alpha', 'SKILL.md'), 'utf8'), fs.readFileSync(path.join(hubRoot, 'skills', 'alpha', 'SKILL.md'), 'utf8'));

    const plan2 = repo.planMirror({ resolved, repoDir });
    assert.equal(plan2.actions.length, 0); assert.equal(plan2.summary.unchanged, 5);

    write(path.join(hubRoot, 'mcp', 'fs.json'), '{"name":"fs","command":"node"}');
    write(path.join(repoDir, 'agents', 'old.md'), 'stale\n');
    write(path.join(repoDir, 'setups', 'keep.json'), '{}\n');
    const plan3 = repo.planMirror({ resolved, repoDir, protect: ['setups/keep.json'] });
    assert.deepEqual(plan3.actions.map((a) => [a.path, a.kind]), [['mcp/fs.json', 'update']]);
    assert.deepEqual(plan3.skipped.map((s) => [s.path, s.reason]), [['agents/old.md', 'extra-in-repo'], ['setups/keep.json', 'protected']]);
    const plan4 = repo.planMirror({ resolved, repoDir, mirror: true, protect: ['setups/keep.json'] });
    assert.deepEqual(plan4.actions.map((a) => [a.path, a.kind]), [['mcp/fs.json', 'update'], ['agents/old.md', 'delete']]);
    assert.deepEqual(plan4.skipped.map((s) => [s.path, s.reason]), [['setups/keep.json', 'protected']]);
    const applied2 = repo.applyMirror(plan4, { resolved, repoDir });
    assert.deepEqual({ created: applied2.created, updated: applied2.updated, deleted: applied2.deleted, failed: applied2.failed }, { created: 0, updated: 1, deleted: 1, failed: [] });
    assert.equal(fs.existsSync(path.join(repoDir, 'agents', 'old.md')), false);
    assert.ok(fs.existsSync(path.join(repoDir, 'setups', 'keep.json')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(repoDir, 'mcp', 'fs.json'), 'utf8')).command, 'node');

    write(path.join(hubRoot, 'skills', 'alpha', '.hidden'), 'x');
    write(path.join(hubRoot, 'skills', 'big', 'blob.bin'), Buffer.alloc(repo.MIRROR_MAX_BYTES + 1));
    const reasons = Object.fromEntries(repo.planMirror({ resolved, repoDir }).skipped.map((s) => [s.path, s.reason]));
    assert.equal(reasons['skills/alpha/.hidden'], 'dotfile');
    assert.equal(reasons['skills/big/blob.bin'], 'too-large');

    // symlink atlanır (oluşturmak ayrıcalık ister; olmazsa bu bölüm atlanır)
    try {
      fs.symlinkSync(path.join(hubRoot, 'agents', 'helper.md'), path.join(hubRoot, 'agents', 'link.md'), 'file');
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EACCES') return;
      throw e;
    }
    const plan6 = repo.planMirror({ resolved, repoDir });
    assert.ok(plan6.skipped.some((s) => s.path === 'agents/link.md' && s.reason === 'symlink'));
    assert.equal(plan6.actions.some((a) => a.path === 'agents/link.md'), false);
    repo.applyMirror(plan6, { resolved, repoDir });
    assert.equal(fs.existsSync(path.join(repoDir, 'agents', 'link.md')), false);
  } finally {
    rmTree(home);
  }
});

test('setupFromState: validateSetup geçerli, geçersiz adlar süzülür, slug setup adına sanitize edilir', () => {
  const s = repo.setupFromState(fakeState('Windows 1', 'windows-1'));
  assert.deepEqual(s, {
    name: 'windows-1', description: 'Environment of machine "Windows 1" (generated by wisehub machine push)',
    recommendedBy: 'Windows 1', tags: ['machine'], skills: ['alpha'], agents: ['helper'], mcp: ['fs'],
  });
  assert.deepEqual(validateSetup(s, { expectedName: 'windows-1' }), s);
  assert.equal(repo.setupFromState({ name: 'Box', slug: 'Con' }).name, 'machine');
  assert.equal(repo.setupFromState({ name: 'Box', slug: 'My Box!' }).name, 'my-box');
  assert.deepEqual(repo.setupFromState({ name: 'x', slug: 'x' }).skills, []);
});

test('cmdMachinePush: ad yok / geçersiz etiket / repo yok → çıkış 1, git çalıştırılmaz, hiçbir şey yazılmaz', async () => {
  const home = tempHome();
  try {
    const hubRoot = makeHub(home);
    const { bare } = makeBare(home);
    const spy = gitSpy();
    const c = capture();
    const code = await repo.cmdMachinePush({ resolved: makeResolved(home, { hubRoot, repoUrl: bare }), json: true, gitImpl: spy.impl, log: c.log, err: c.err });
    assert.equal(code, 1); assert.equal(JSON.parse(c.out[0]).error, 'machine-name-required'); assert.equal(c.errs.length, 1);

    const code2 = await repo.cmdMachinePush({ resolved: makeResolved(home, { hubRoot, repoUrl: bare }), name: 'Windows 1', tag: 'bad tag!', gitImpl: spy.impl, log: c.log, err: c.err, saveImpl: () => { throw new Error('must not run'); } });
    assert.equal(code2, 1); assert.match(c.errs.at(-1), /Invalid tag name/);

    const code3 = await repo.cmdMachinePush({ resolved: makeResolved(home, { hubRoot }), name: 'Windows 1', gitImpl: spy.impl, log: c.log, err: c.err });
    assert.equal(code3, 1); assert.match(c.errs.at(-1), /not inside a git repository/);
    assert.ok(c.out.some((m) => /--repo <url>/.test(m)), 'no-repo ipucu basılmalı');
    assert.equal(spy.calls.length, 0);
    assert.equal(fs.existsSync(path.join(home, 'repos')), false);
  } finally {
    rmTree(home);
  }
});

test('cmdMachinePush önizleme: hiçbir şey yazılmaz, git çalıştırılmaz, update çalışmaz', async () => {
  const home = tempHome();
  try {
    const hubRoot = makeHub(home);
    const { bare } = makeBare(home);
    const slug = slugFor('Windows 1');
    const resolved = makeResolved(home, { hubRoot, repoUrl: bare, name: 'Windows 1', reposDir: path.join(home, 'repos') });
    const spy = gitSpy();
    const cloned = repo.ensureRepoClone({ resolved, repo: bare, gitImpl: spy.impl });
    assert.ok(cloned.ok, cloned.text);
    const before = listTree(cloned.dir);
    const n = spy.calls.length;
    const c = capture();
    const noUpdate = () => { throw new Error('preview must not update'); };
    const code = await repo.cmdMachinePush({ resolved, setup: true, tag: 'v1', update: true, gitImpl: spy.impl, log: c.log, err: c.err, collectImpl: () => fakeState('Windows 1', slug), updateImpl: noUpdate });
    assert.equal(code, 0); assert.deepEqual(c.errs, []);
    assert.equal(spy.calls.length, n, 'önizlemede git çağrılmamalı');
    assert.deepEqual(listTree(cloned.dir), before);
    assert.equal(fs.existsSync(path.join(home, 'wise-skill-hub-backup-2026-12-27')), false);
    assert.ok(c.out.some((m) => m.includes(`state file: machines/${slug}.json`)));
    assert.ok(c.out.some((m) => m.includes('content: 5 new, 0 changed, 0 unchanged, 0 skipped')));
    assert.ok(c.out.some((m) => m.includes('commit: wisehub: machine state and content Windows 1')));
    assert.ok(c.out.some((m) => m.includes('tag: v1')));
    assert.ok(c.out.some((m) => m.includes('update: would run collection update --all first')));
    assert.ok(c.out.some((m) => m.includes(`setup: would write setups/${slug}.json and create hub.json`)));
    assert.match(c.out.at(-1), /Preview only .*wisehub machine push "Windows 1" --apply/);

    const j = capture();
    const code2 = await repo.cmdMachinePush({ resolved, json: true, setup: true, includeContent: false, gitImpl: spy.impl, log: j.log, err: j.err, collectImpl: () => fakeState('Windows 1', slug) });
    assert.equal(code2, 0); assert.deepEqual(j.errs, []);
    const parsed = JSON.parse(j.out[0]);
    assert.equal(parsed.ok, true); assert.equal(parsed.applied, false); assert.equal(parsed.mode, 'clone');
    assert.equal(parsed.content, null); assert.equal(parsed.contentSkipped, true);
    assert.equal(parsed.commitMessage, 'wisehub: machine state Windows 1'); assert.equal(parsed.setup.hubJson, 'create'); assert.equal(parsed.branch, 'HEAD');
    assert.equal(spy.calls.length, n);

    // klon henüz yok: ağ yok, klon yapılmaz; plan boş depoya karşı tümüyle create
    const other = makeResolved(home, { hubRoot, repoUrl: path.join(home, 'other.git'), name: 'Windows 1', reposDir: path.join(home, 'repos') });
    const k = capture();
    const code3 = await repo.cmdMachinePush({ resolved: other, json: true, gitImpl: spy.impl, log: k.log, err: k.err });
    assert.equal(code3, 0);
    const parsed3 = JSON.parse(k.out[0]);
    assert.equal(parsed3.wouldClone, true); assert.equal(parsed3.content.create, 5);
    assert.equal(fs.existsSync(path.join(home, 'repos', repo.repoSlug(path.join(home, 'other.git')))), false);
    assert.equal(spy.calls.length, n);
  } finally {
    rmTree(home);
  }
});

test('cmdMachinePush --apply: update + durum + içerik + setup + hub.json commit edilir, etiketlenir, yerel bare uzak depoya push edilir, tek günlük kaydı', async () => {
  const home = tempHome();
  try {
    const hubRoot = makeHub(home);
    const { bare } = makeBare(home);
    const slug = slugFor('Windows 1');
    const resolved = makeResolved(home, { hubRoot, repoUrl: bare, name: 'Windows 1', reposDir: path.join(home, 'repos') });
    const spy = gitSpy();
    const cloneDir = path.join(home, 'repos', repo.repoSlug(bare));
    const save = saveSpy();
    const updates = [];
    const c = capture();
    const code = await repo.cmdMachinePush({
      resolved, apply: true, update: true, setup: true, tag: 'v1', message: 'custom message',
      updateImpl: () => { updates.push(1); return 0; }, saveImpl: save.impl, collectImpl: () => fakeState('Windows 1', slug),
      gitImpl: spy.impl, log: c.log, err: c.err,
    });
    assert.equal(code, 0, c.errs.join('\n'));
    assert.deepEqual(updates, [1]);
    assert.deepEqual(save.seen, [{ dir: cloneDir, name: 'Windows 1', apply: true }]);
    assert.deepEqual(c.errs, []);

    assert.equal(git(['-C', bare, 'log', '-1', '--format=%s']), 'custom message');
    const check = path.join(home, 'check');
    git(['clone', '--quiet', '--', bare, check]);
    const files = listTree(check);
    for (const f of [`machines/${slug}.json`, 'skills/alpha/SKILL.md', 'skills/alpha/refs/notes.md', 'agents/helper.md', 'mcp/fs.json', 'catalog.json', `setups/${slug}.json`, 'hub.json', 'README.md']) {
      assert.ok(files.includes(f), `uzak depoda eksik: ${f}`);
    }
    assert.equal(readSetupFile(path.join(check, 'setups', `${slug}.json`)).recommendedBy, 'Windows 1');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(check, 'hub.json'), 'utf8')), { version: 1, defaultSetups: [slug] });
    assert.ok(git(['-C', bare, 'tag', '-l']).split('\n').includes('v1'));
    assert.equal(git(['-C', bare, 'rev-parse', 'v1^{commit}']), git(['-C', bare, 'rev-parse', 'HEAD']));
    assert.ok(c.out.some((m) => /Pushed to origin .* \(with tags\)/.test(m)));

    const journalFile = path.join(home, 'wise-skill-hub-backup-2026-12-27', 'journal.jsonl');
    const records = fs.readFileSync(journalFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(records.length, 1); assert.equal(records[0].command, 'machine push'); assert.equal(records[0].machine, 'Windows 1');
    assert.ok(records[0].created.includes(path.join(cloneDir, 'hub.json')));
    assert.ok(records[0].created.includes(path.join(cloneDir, 'machines', `${slug}.json`)));
    assert.ok(records[0].created.includes(path.join(cloneDir, 'setups', `${slug}.json`)));

    // ikinci push: hub.json dokunulmaz (ipucu), değişiklik yok → commit yok, push yine başarılı, yeni günlük yok
    const c2 = capture();
    const code2 = await repo.cmdMachinePush({ resolved, apply: true, setup: true, saveImpl: save.impl, collectImpl: () => fakeState('Windows 1', slug), gitImpl: spy.impl, log: c2.log, err: c2.err });
    assert.equal(code2, 0, c2.errs.join('\n'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cloneDir, 'hub.json'), 'utf8')), { version: 1, defaultSetups: [slug] });
    assert.ok(c2.out.some((m) => /hub\.json already exists/.test(m)));
    assert.ok(c2.out.some((m) => /Nothing to commit/.test(m)));
    assert.equal(fs.readFileSync(journalFile, 'utf8').trim().split('\n').length, 1);
  } finally {
    rmTree(home);
  }
});

test('cmdMachinePush --no-content: yalnız durum commit\'lenir (varsayılan mesaj), içerik kopyalanmaz', async () => {
  const home = tempHome();
  try {
    const hubRoot = makeHub(home);
    const { bare } = makeBare(home);
    const resolved = makeResolved(home, { hubRoot, repoUrl: bare, name: 'Mac Book', reposDir: path.join(home, 'repos') });
    const save = saveSpy();
    const c = capture();
    const code = await repo.cmdMachinePush({ resolved, apply: true, includeContent: false, saveImpl: save.impl, log: c.log, err: c.err });
    assert.equal(code, 0, c.errs.join('\n'));
    const cloneDir = path.join(home, 'repos', repo.repoSlug(bare));
    assert.ok(fs.existsSync(path.join(cloneDir, 'machines', `${slugFor('Mac Book')}.json`)));
    assert.equal(fs.existsSync(path.join(cloneDir, 'skills')), false);
    assert.equal(git(['-C', bare, 'log', '-1', '--format=%s']), 'wisehub: machine state Mac Book');
  } finally {
    rmTree(home);
  }
});

test('cmdMachinePush yerinde mod: git-backed hub\'a yazar, içeriği kopyalamaz, uzak depoya push eder', async () => {
  const home = tempHome();
  try {
    const { bare } = makeBare(home);
    // git-backed hub = wisehub init <url> gibi: uzak deponun klonu; aynı geçmiş → push ff-only olur.
    const hubRoot = path.join(home, 'hub');
    git(['clone', '--quiet', '--', bare, hubRoot]);
    makeHub(home, hubRoot);
    git(['-C', hubRoot, 'add', '-A']);
    git(['-C', hubRoot, 'commit', '--quiet', '-m', 'hub']);
    const resolved = makeResolved(home, { hubRoot, name: 'Windows 1' });
    const save = saveSpy();
    const c = capture();
    const code = await repo.cmdMachinePush({ resolved, apply: true, setup: true, saveImpl: save.impl, collectImpl: () => fakeState('Windows 1', slugFor('Windows 1')), log: c.log, err: c.err });
    assert.equal(code, 0, c.errs.join('\n'));
    const slug = slugFor('Windows 1');
    assert.deepEqual(save.seen, [{ dir: hubRoot, name: 'Windows 1', apply: true }]);
    assert.ok(fs.existsSync(path.join(hubRoot, 'setups', `${slug}.json`)));
    assert.ok(fs.existsSync(path.join(hubRoot, 'hub.json')));
    assert.equal(git(['-C', hubRoot, 'status', '--porcelain']), '');
    assert.ok(c.out.some((m) => m.includes('Machine push applied: Windows 1 → in-place')));
    const check = path.join(home, 'check');
    git(['clone', '--quiet', '--', bare, check]);
    assert.ok(fs.existsSync(path.join(check, 'machines', `${slug}.json`)));
    assert.ok(fs.existsSync(path.join(check, 'skills', 'alpha', 'SKILL.md')));
  } finally {
    rmTree(home);
  }
});

test('ensureRepoClone: core.autocrlf=true makinede klon bayt-exact (LF kalır) + yerel core.autocrlf=false; dönüşümlü mevcut klon temizse LF\'ye yeniden yazılır, kirliyse renormalize-skipped-dirty', () => {
  const home = tempHome();
  try {
    const { bare, seed } = makeBare(home);
    seedSkill(seed);
    const skillFile = (d) => path.join(d, 'skills', 'alpha', 'SKILL.md');

    // 1) yeni klon, makinede autocrlf=true: baytlar değişmez, yerel config false
    const resolved = makeResolved(home, { hubRoot: path.join(home, '.agents'), reposDir: path.join(home, 'repos') });
    const dir = path.join(home, 'repos', repo.repoSlug(bare));
    const cloned = repo.ensureRepoClone({ resolved, repo: bare, gitImpl: autocrlfOnGit() });
    assert.ok(cloned.ok, cloned.text);
    assert.equal(cloned.action, 'cloned'); assert.equal(cloned.autocrlf, 'disabled');
    assert.equal(fs.readFileSync(skillFile(dir), 'utf8'), LF_SKILL, 'klonlanan dosya \\r\\n içermemeli');
    assert.equal(localAutocrlf(dir), 'false');
    assert.equal(git(['-C', dir, 'status', '--porcelain']), '');

    // 2) dönüşüm kapalı + yerel config zaten false → 'already', config yeniden yazılmaz
    const spy = gitSpy();
    const again = repo.ensureRepoClone({ resolved, repo: bare, gitImpl: spy.impl });
    assert.ok(again.ok, again.text);
    assert.equal(again.action, 'unchanged'); assert.equal(again.autocrlf, 'already');
    assert.ok(!spy.calls.some((c) => c.includes('config') && c.includes('false')), 'yerel config yeniden yazılmamalı');
    assert.equal(fs.readFileSync(skillFile(dir), 'utf8'), LF_SKILL);

    // 3) dönüşümlü mevcut klon, temiz → dosyalar LF'ye yeniden yazılır + yerel false
    const dir2 = path.join(home, 'repos2', repo.repoSlug(bare));
    convertedClone(bare, dir2);
    assert.ok(fs.readFileSync(skillFile(dir2), 'utf8').includes('\r\n'), 'önkoşul: CRLF çalışma ağacı');
    const c = capture();
    const resolved2 = makeResolved(home, { hubRoot: path.join(home, '.agents'), reposDir: path.join(home, 'repos2') });
    const ren = repo.ensureRepoClone({ resolved: resolved2, repo: bare, log: c.log, gitImpl: repo.defaultGitImpl });
    assert.ok(ren.ok, ren.text);
    assert.equal(ren.action, 'unchanged'); assert.equal(ren.autocrlf, 'renormalized');
    assert.equal(fs.readFileSync(skillFile(dir2), 'utf8'), LF_SKILL);
    assert.equal(fs.readFileSync(path.join(dir2, 'README.md'), 'utf8'), 'hub\n');
    assert.equal(localAutocrlf(dir2), 'false');
    assert.equal(git(['-C', dir2, 'status', '--porcelain']), '');
    assert.ok(c.out.some((m) => /re-checked out/.test(m)), c.out.join('\n'));

    // 4) dönüşümlü + kirli → yalnız config; dosyalar dokunulmaz; pull yine reddedilir
    const dir3 = path.join(home, 'repos3', repo.repoSlug(bare));
    convertedClone(bare, dir3);
    write(skillFile(dir3), 'local edit\n');
    const c3 = capture();
    const resolved3 = makeResolved(home, { hubRoot: path.join(home, '.agents'), reposDir: path.join(home, 'repos3') });
    const dirty = repo.ensureRepoClone({ resolved: resolved3, repo: bare, log: c3.log, gitImpl: repo.defaultGitImpl });
    assert.equal(dirty.ok, false); assert.equal(dirty.error, 'dirty-worktree');
    assert.equal(dirty.autocrlf, 'renormalize-skipped-dirty');
    assert.equal(localAutocrlf(dir3), 'false');
    assert.equal(fs.readFileSync(skillFile(dir3), 'utf8'), 'local edit\n');
    assert.ok(fs.readFileSync(path.join(dir3, 'README.md'), 'utf8').includes('\r\n'), 'diğer dosyalar dokunulmadı');
    assert.ok(c3.out.some((m) => /renormalize-skipped-dirty/.test(m)), c3.out.join('\n'));

    // fetch:false → hiç git çağrısı yok (compare yolu), autocrlf alanı yok
    const n = spy.calls.length;
    const cached = repo.ensureRepoClone({ resolved: resolved3, repo: bare, fetch: false, gitImpl: spy.impl });
    assert.equal(cached.ok, true); assert.equal(cached.autocrlf, undefined); assert.equal(spy.calls.length, n);
  } finally {
    rmTree(home);
  }
});

test('ensureByteExactCheckout: not-git / already / would-disable (önizleme değiştirmez) / disabled (LF + yerel false) / kirliyse skipped-dirty; alt dizinden üst kök', () => {
  const home = tempHome();
  try {
    const plain = path.join(home, 'plain');
    fs.mkdirSync(plain);
    const gitImpl = repo.defaultGitImpl;
    assert.deepEqual(repo.ensureByteExactCheckout({ dir: plain, gitImpl }), { action: 'not-git', changed: false, dir: plain });
    assert.equal(repo.ensureByteExactCheckout({ dir: plain, gitImpl: () => ({ ok: false, status: 128, stdout: '', stderr: 'fatal' }) }).action, 'not-git');

    const { bare, seed } = makeBare(home);
    seedSkill(seed);
    const hub = path.join(home, 'hub');
    convertedClone(bare, hub);
    const readme = path.join(hub, 'README.md');
    assert.ok(fs.readFileSync(readme, 'utf8').includes('\r\n'), 'önkoşul: CRLF');

    const preview = repo.ensureByteExactCheckout({ dir: hub, apply: false, gitImpl });
    assert.deepEqual(pick(preview), { action: 'would-disable', changed: false });
    assert.equal(path.normalize(preview.dir), fs.realpathSync.native(hub));
    assert.equal(localAutocrlf(hub), 'true', 'önizleme config\'i değiştirmez');
    assert.ok(fs.readFileSync(readme, 'utf8').includes('\r\n'), 'önizleme dosyaları değiştirmez');

    const done = repo.ensureByteExactCheckout({ dir: hub, apply: true, gitImpl });
    assert.deepEqual(pick(done), { action: 'disabled', changed: true, renormalized: true });
    assert.equal(fs.readFileSync(readme, 'utf8'), 'hub\n');
    assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), LF_SKILL);
    assert.equal(localAutocrlf(hub), 'false');
    assert.equal(git(['-C', hub, 'status', '--porcelain']), '');
    assert.deepEqual(pick(repo.ensureByteExactCheckout({ dir: hub, apply: true, gitImpl })), { action: 'already', changed: false });
    assert.deepEqual(pick(repo.ensureByteExactCheckout({ dir: hub, apply: false, gitImpl })), { action: 'already', changed: false });

    // kirli (izlenen dosyada yerel değişiklik): config bile yazılmaz, dosyalar dokunulmaz
    const hub2 = path.join(home, 'hub2');
    convertedClone(bare, hub2);
    write(path.join(hub2, 'README.md'), 'local\n');
    const skipped = repo.ensureByteExactCheckout({ dir: hub2, apply: true, gitImpl });
    assert.deepEqual(pick(skipped), { action: 'skipped-dirty', changed: false });
    assert.equal(localAutocrlf(hub2), 'true');
    assert.equal(fs.readFileSync(path.join(hub2, 'README.md'), 'utf8'), 'local\n');
    assert.ok(fs.readFileSync(path.join(hub2, 'skills', 'alpha', 'SKILL.md'), 'utf8').includes('\r\n'));

    // alt dizinden çağrı: işlem çalışma ağacının en üstünde; untracked dosya engel değildir ve dokunulmaz
    const hub3 = path.join(home, 'hub3');
    convertedClone(bare, hub3);
    write(path.join(hub3, 'untracked.txt'), 'u\n');
    const fromSub = repo.ensureByteExactCheckout({ dir: path.join(hub3, 'skills', 'alpha'), apply: true, gitImpl });
    assert.deepEqual(pick(fromSub), { action: 'disabled', changed: true, renormalized: true });
    assert.equal(path.normalize(fromSub.dir), fs.realpathSync.native(hub3));
    assert.equal(fs.readFileSync(path.join(hub3, 'skills', 'alpha', 'SKILL.md'), 'utf8'), LF_SKILL);
    assert.equal(fs.readFileSync(path.join(hub3, 'untracked.txt'), 'utf8'), 'u\n');
  } finally {
    rmTree(home);
  }
  function pick(r) { return { action: r.action, changed: r.changed, ...(r.renormalized ? { renormalized: r.renormalized } : {}) }; }
});

test('cmdMachinePush: .gitattributes önizlemede planlanır, apply\'de yazılır + commit\'lenir; mevcut dosya dokunulmaz + uyarı (en/tr); yerinde hub would-disable → disabled', async () => {
  const home = tempHome();
  const save = saveSpy();
  try {
    const hubRoot = makeHub(home);
    const { bare } = makeBare(home);
    const resolved = makeResolved(home, { hubRoot, repoUrl: bare, name: 'Windows 1', reposDir: path.join(home, 'repos') });
    const cloneDir = path.join(home, 'repos', repo.repoSlug(bare));
    const journalFile = path.join(home, 'wise-skill-hub-backup-2026-12-27', 'journal.jsonl');

    // önizleme (klon modu): planlanır, yazılmaz
    const p = capture();
    assert.equal(await repo.cmdMachinePush({ resolved, json: true, log: p.log, err: p.err, saveImpl: save.impl }), 0);
    const pj = JSON.parse(p.out[0]);
    assert.equal(pj.gitattributes, 'create'); assert.equal(pj.byteExact, null); assert.deepEqual(p.errs, []);
    const ph = capture();
    await repo.cmdMachinePush({ resolved, log: ph.log, err: ph.err, saveImpl: save.impl });
    assert.ok(ph.out.some((m) => m.includes('.gitattributes: would create')), ph.out.join('\n'));
    assert.equal(fs.existsSync(cloneDir), false);

    // apply (klon modu): yazılır, commit'e girer, push edilir, günlükte
    const a = capture();
    assert.equal(await repo.cmdMachinePush({ resolved, apply: true, json: true, log: a.log, err: a.err, saveImpl: save.impl }), 0, a.errs.join('\n'));
    assert.deepEqual(a.errs, []);
    assert.equal(JSON.parse(a.out[0]).gitattributes, 'created');
    assert.equal(fs.readFileSync(path.join(cloneDir, '.gitattributes'), 'utf8'), GITATTRIBUTES);
    const check = path.join(home, 'check');
    git(['clone', '--quiet', '--', bare, check]);
    assert.equal(fs.readFileSync(path.join(check, '.gitattributes'), 'utf8'), GITATTRIBUTES);
    const records = fs.readFileSync(journalFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(records[0].created.includes(path.join(cloneDir, '.gitattributes')));

    // ikinci apply: kurallı dosya mevcut → dokunulmaz, uyarı yok
    const b = capture();
    assert.equal(await repo.cmdMachinePush({ resolved, apply: true, json: true, log: b.log, err: b.err, saveImpl: save.impl }), 0, b.errs.join('\n'));
    assert.equal(JSON.parse(b.out[0]).gitattributes, 'keep'); assert.deepEqual(b.errs, []);
    assert.equal(fs.readFileSync(path.join(cloneDir, '.gitattributes'), 'utf8'), GITATTRIBUTES);

    // yerinde mod, mevcut .gitattributes (-text yok): dokunulmaz + uyarı (en/tr); push yine olur
    const hub2 = path.join(home, 'hub2');
    git(['clone', '--quiet', '--', bare, hub2]);
    write(path.join(hub2, '.gitattributes'), '*.md text\n');
    makeHub(home, hub2);
    git(['-C', hub2, 'add', '-A']);
    git(['-C', hub2, 'commit', '--quiet', '-m', 'hub']);
    const tr = capture();
    assert.equal(await repo.cmdMachinePush({ resolved: makeResolved(home, { hubRoot: hub2, name: 'Mac Book', lang: 'tr' }), apply: true, log: tr.log, err: tr.err, saveImpl: save.impl }), 0, tr.errs.join('\n'));
    assert.equal(fs.readFileSync(path.join(hub2, '.gitattributes'), 'utf8'), '*.md text\n');
    assert.ok(tr.errs.some((m) => /^Uyarı: .*\.gitattributes mevcut/.test(m)), tr.errs.join('\n'));
    assert.equal(git(['-C', bare, 'log', '-1', '--format=%s']), 'wisehub: makine durumu ve içerik Mac Book');
    assert.equal(git(['-C', bare, 'show', 'HEAD:.gitattributes']).trim(), '*.md text', 'mevcut .gitattributes olduğu gibi push edilir');
    const en = capture();
    await repo.cmdMachinePush({ resolved: makeResolved(home, { hubRoot: hub2, name: 'Windows 1' }), log: en.log, err: en.err, saveImpl: save.impl });
    assert.ok(en.errs.some((m) => /^Warning: .*\.gitattributes exists/.test(m)), en.errs.join('\n'));
    assert.equal(JSON.parse(await pushJson(makeResolved(home, { hubRoot: hub2, name: 'Windows 1', lang: 'tr' }))).gitattributes, 'warn');

    // yerinde mod, dönüşümlü hub: önizleme would-disable (config dokunulmaz); apply → disabled + .gitattributes oluşur
    const hub3 = path.join(home, 'hub3');
    convertedClone(bare, hub3);
    git(['-C', hub3, 'rm', '--quiet', '.gitattributes']);
    git(['-C', hub3, 'commit', '--quiet', '-m', 'no attrs']);
    const resolved3 = makeResolved(home, { hubRoot: hub3, name: 'Windows 1' });
    const prev = capture();
    assert.equal(await repo.cmdMachinePush({ resolved: resolved3, json: true, log: prev.log, err: prev.err, saveImpl: save.impl }), 0);
    const prevJ = JSON.parse(prev.out[0]);
    assert.equal(prevJ.byteExact, 'would-disable'); assert.equal(prevJ.gitattributes, 'create');
    const prevHuman = capture();
    await repo.cmdMachinePush({ resolved: resolved3, log: prevHuman.log, err: prevHuman.err, saveImpl: save.impl });
    assert.ok(prevHuman.out.some((m) => /line endings: core\.autocrlf=true is active/.test(m)), prevHuman.out.join('\n'));
    assert.equal(localAutocrlf(hub3), 'true');
    assert.equal(fs.existsSync(path.join(hub3, '.gitattributes')), false);
    const ap = capture();
    assert.equal(await repo.cmdMachinePush({ resolved: resolved3, apply: true, json: true, log: ap.log, err: ap.err, saveImpl: save.impl }), 0, ap.errs.join('\n'));
    assert.deepEqual(ap.errs, []);
    const apJ = JSON.parse(ap.out[0]);
    assert.equal(apJ.byteExact, 'disabled'); assert.equal(apJ.gitattributes, 'created'); assert.equal(apJ.pushed, true);
    assert.equal(localAutocrlf(hub3), 'false');
    assert.equal(fs.readFileSync(path.join(hub3, '.gitattributes'), 'utf8'), GITATTRIBUTES);
    assert.equal(fs.readFileSync(path.join(hub3, 'skills', 'alpha', 'SKILL.md'), 'utf8'), fs.readFileSync(path.join(hubRoot, 'skills', 'alpha', 'SKILL.md'), 'utf8'), 'yeniden yazılan dosya LF (özgün baytlar)');
    assert.equal(git(['-C', hub3, 'status', '--porcelain']), '');
    assert.ok(git(['-C', bare, 'show', 'HEAD:.gitattributes']).includes('* -text'), 'uzak depoda .gitattributes');

    // yerinde kirli + dönüşümlü: skipped-dirty uyarısı, config yazılmaz, .gitattributes oluşturulmaz, push yine yapılır
    const hub4 = path.join(home, 'hub4');
    convertedClone(bare, hub4);
    git(['-C', hub4, 'rm', '--quiet', '.gitattributes']);
    write(path.join(hub4, 'README.md'), 'local\n');
    const dirty = capture();
    assert.equal(await repo.cmdMachinePush({ resolved: makeResolved(home, { hubRoot: hub4, name: 'Mac Book' }), apply: true, json: true, log: dirty.log, err: dirty.err, saveImpl: save.impl }), 0, dirty.errs.join('\n'));
    const dirtyJ = JSON.parse(dirty.out[0]);
    assert.equal(dirtyJ.byteExact, 'skipped-dirty'); assert.equal(dirtyJ.gitattributes, 'create'); assert.equal(dirtyJ.pushed, true);
    assert.ok(dirty.errs.some((m) => /^Warning: .*converts line endings/.test(m)), dirty.errs.join('\n'));
    assert.equal(localAutocrlf(hub4), 'true');
    assert.equal(fs.existsSync(path.join(hub4, '.gitattributes')), false);
    assert.equal(fs.readFileSync(path.join(hub4, 'README.md'), 'utf8'), 'local\n');
  } finally {
    rmTree(home);
  }
  async function pushJson(r) {
    const c = capture();
    assert.equal(await repo.cmdMachinePush({ resolved: r, json: true, log: c.log, err: c.err, saveImpl: save.impl }), 0);
    return c.out[0];
  }
});

// Kısmi `reset --hard` (kilitli bir dosyayla gözlemlenen gerçek davranış): komut hata döner, indeks boş kalır;
// git yeniden yazabildiği dosyaları HEAD baytlarıyla yazar, yazamadıkları olduğu gibi kalır. Sarmalayıcı
// `reset --hard`'ı çalıştırmaz: `rewritten` dosyalarını git'in başardığı dosya gibi HEAD baytlarıyla yazar ve
// gerçek hata metnini döndürür; diğer tüm git çağrıları gerçektir.
function partialHardGit(dir, { rewritten = [], failSettle = false } = {}) {
  return (args) => {
    if (args.includes('--hard')) {
      for (const rel of rewritten) {
        fs.writeFileSync(path.join(dir, rel), runSync('git', ['-C', dir, 'show', `HEAD:${rel}`]).stdout);
      }
      return {
        ok: false, status: 128, stdout: '',
        stderr: "error: unable to unlink old 'skills/alpha/SKILL.md': Invalid argument\nfatal: Could not reset index file to revision 'HEAD'.",
      };
    }
    if (failSettle && args.includes('reset')) return { ok: false, status: 128, stdout: '', stderr: "fatal: Unable to create '.git/index.lock': File exists" };
    return repo.defaultGitImpl(args);
  };
}

test('ensureByteExactCheckout + cmdMachinePush: git bazı dosyaları yeniden yazamadığında (ör. başka bir uygulamaya ait klasör) kısmi sonuç hata sayılmaz; dönüşüm kapanır, indeks kurulur, .gitattributes oluşur, kalan dosyalar olduğu gibi commit edilir', async () => {
  const home = tempHome();
  try {
    const gitImpl = repo.defaultGitImpl;
    const { bare, seed } = makeBare(home);
    seedSkill(seed);
    const readme = (d) => path.join(d, 'README.md');
    const skill = (d) => path.join(d, 'skills', 'alpha', 'SKILL.md');

    // 1) kimisi yeniden yazıldı, kimisi kalamadı → kısmi: yalnız kalan dosya sayılır
    const hub = path.join(home, 'hub');
    convertedClone(bare, hub);
    const partial = repo.ensureByteExactCheckout({ dir: hub, apply: true, gitImpl: partialHardGit(hub, { rewritten: ['README.md'] }) });
    assert.deepEqual(pick(partial), { action: 'disabled', changed: true, renormalized: false });
    assert.equal(partial.remaining, 1, 'yalnız yeniden yazılamayan dosya sayılır');
    assert.match(String(partial.detail), /unable to unlink old/);
    assert.equal(localAutocrlf(hub), 'false', 'dönüşüm kapandı');
    assert.equal(fs.readFileSync(readme(hub), 'utf8'), 'hub\n', 'yeniden yazılabilen dosya HEAD baytlarıyla');
    assert.ok(fs.readFileSync(skill(hub), 'utf8').includes('\r\n'), 'yazılamayan dosya olduğu gibi kaldı');
    assert.equal(runSync('git', ['-C', hub, 'status', '--porcelain']).stdout, ' M skills/alpha/SKILL.md\n', 'indeks HEAD\'e göre yeniden kuruldu; fark yalnız satır sonu ve yalnız yeniden yazılamayan dosyada');

    // 2) git hata verdi ama kalan fark yok (dosyalar zaten HEAD ile aynı baytlarda) → tam başarı, kısmi uyarı yok
    const same = path.join(home, 'hub-same');
    convertedClone(bare, same);
    const okAll = repo.ensureByteExactCheckout({ dir: same, apply: true, gitImpl: partialHardGit(same, { rewritten: ['README.md', 'skills/alpha/SKILL.md'] }) });
    assert.deepEqual(pick(okAll), { action: 'disabled', changed: true, renormalized: true });
    assert.equal(okAll.remaining, 0);
    assert.equal(git(['-C', same, 'status', '--porcelain']), '');

    // 3) indeks kurulamazsa (ör. index.lock) hata sayılır; config yazılmıştır (changed)
    const stuck = path.join(home, 'hub-stuck');
    convertedClone(bare, stuck);
    const failed = repo.ensureByteExactCheckout({ dir: stuck, apply: true, gitImpl: partialHardGit(stuck, { failSettle: true }) });
    assert.deepEqual(pick(failed), { action: 'failed', changed: true });
    assert.equal(localAutocrlf(stuck), 'false');

    // 4) komut: kısmi sonuç akışı durdurmaz — uyarı + .gitattributes + commit + push
    const push = path.join(home, 'hub-push');
    convertedClone(bare, push);
    const save = saveSpy();
    const out = capture();
    assert.equal(await repo.cmdMachinePush({
      resolved: makeResolved(home, { hubRoot: push, name: 'Windows 1' }), apply: true, gitImpl: partialHardGit(push, { rewritten: ['README.md'] }),
      log: out.log, err: out.err, saveImpl: save.impl,
    }), 0, out.errs.join('\n'));
    assert.ok(out.out.some((m) => /could not be re-checked out by git/.test(m)), out.out.join('\n'));
    assert.deepEqual(out.errs, []);
    assert.ok(fs.readFileSync(path.join(push, '.gitattributes'), 'utf8').includes('* -text'), '.gitattributes kısmi sonuçta da oluşturulur');
    assert.equal(git(['-C', push, 'status', '--porcelain']), '', 'commit sonrası ağaç temiz');
    assert.equal(git(['-C', bare, 'rev-parse', 'HEAD']), git(['-C', push, 'rev-parse', 'HEAD']), 'push edildi');
    assert.ok(git(['-C', bare, 'show', 'HEAD:.gitattributes']).includes('* -text'), '.gitattributes depoda');
    assert.ok(stored(bare, 'skills/alpha/SKILL.md').includes('\r\n'), 'yeniden yazılamayan dosya olduğu gibi (CRLF) commit edilir');
    assert.equal(stored(bare, 'README.md'), 'hub\n', 'yeniden yazılan dosya LF (özgün baytlar) olarak commit edilir');

    // İkinci push: dönüşüm zaten kapalı → uyarı yok, commit edilecek bir şey yok.
    const again = capture();
    assert.equal(await repo.cmdMachinePush({
      resolved: makeResolved(home, { hubRoot: push, name: 'Windows 1' }), apply: true, gitImpl,
      log: again.log, err: again.err, saveImpl: save.impl,
    }), 0, again.errs.join('\n'));
    assert.deepEqual(again.errs, []);
    assert.ok(!again.out.some((m) => /could not be re-checked out by git/.test(m)), again.out.join('\n'));
  } finally {
    rmTree(home);
  }
  function pick(r) { return { action: r.action, changed: r.changed, ...(typeof r.renormalized === 'boolean' ? { renormalized: r.renormalized } : {}) }; }
  function stored(dir, rel) { return runSync('git', ['-C', dir, 'show', `HEAD:${rel}`]).stdout; }
});
