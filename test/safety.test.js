'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wisehub.js');
const GUARD = path.join(ROOT, 'scripts', 'fs-guard.cjs').replace(/\\/g, '/');

const SKILL_ALPHA = '---\nname: alpha\ndescription: Alpha skill for safety tests with enough description length\nversion: 1.0.0\n---\n\nBody\n';

function tmpdir(prefix = 'wsh-safety-') { return mkdtemp(path.join(os.tmpdir(), prefix)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function linkDir(target, link) { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); }
function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function treeState(root) {
  const out = {};
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) {
        let target = '';
        try { target = fs.readlinkSync(full); } catch { /* ignore */ }
        out[r] = `link:${target}`;
      } else if (st.isDirectory()) {
        out[r] = 'dir';
        walk(full, r);
      } else if (st.isFile()) {
        try { out[r] = `file:${sha(fs.readFileSync(full))}`; } catch { out[r] = 'file:unreadable'; }
      }
    }
  };
  walk(root, '');
  return out;
}

function diffState(before, after) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of Object.keys(after)) {
    if (!(key in before)) added.push(key);
    else if (before[key] !== after[key]) changed.push(key);
  }
  for (const key of Object.keys(before)) {
    if (!(key in after)) removed.push(key);
  }
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}

function mkHome() {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: hub },
    lang: 'en',
    protected: ['keep'],
    harnesses: { claude: { enabled: true } },
  });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), SKILL_ALPHA);
  write(path.join(hub, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta skill\n---\n\nBody\n');
  write(path.join(hub, 'skills', 'keep', 'SKILL.md'), '---\nname: keep\ndescription: Protected skill\n---\n\nKeep v1\n');
  write(path.join(hub, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviewer agent\n---\n\nBody\n');
  writeJson(path.join(hub, 'mcp', 'pgbot.json'), {
    command: 'npx', args: ['-y', 'pkg'], description: 'Postgres MCP', env: { API_TOKEN: '${API_TOKEN}' },
  });
  // Hook komutu mutlak yol: göreli komutlar (çalışma dizinine bağlı) `hooks install` tarafından reddedilir.
  writeJson(path.join(hub, 'hooks', 'guard.json'), {
    name: 'guard', description: 'Guard shell', event: 'PreToolUse', matcher: 'Bash',
    command: `node "${path.join(hub, 'hooks', 'guard.js')}"`, timeout: 10,
  });
  writeJson(path.join(hub, 'setups', 'web.json'), {
    name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['react', 'node'], skills: ['alpha'], agents: [], mcp: [],
  });
  writeJson(path.join(hub, 'profiles', 'frontend.json'), {
    version: 1, name: 'frontend', description: 'Frontend profile', tags: ['react'],
    setups: ['web'], skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const project = path.join(home, 'project');
  writeJson(path.join(project, 'package.json'), { dependencies: { react: '^18' } });
  write(path.join(project, 'tsconfig.json'), '{}');
  return { home, hub, project };
}

function runCli(args, home, opts = {}) {
  const guardLog = path.join(path.dirname(home), `wsh-guard-${path.basename(home)}.log`);
  try { fs.rmSync(guardLog, { force: true }); } catch { /* ignore */ }
  const allowed = opts.allow || [home];
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    // Sabit locale: çıktı dili yalnız config `lang`'e (fixture'larda 'en') bağlı kalır.
    LC_ALL: 'en_US.UTF-8',
    WSH_GUARD_ALLOW: allowed.join(path.delimiter),
    WSH_GUARD_LOG: guardLog,
    NODE_OPTIONS: `--require "${GUARD}"`,
    ...(opts.env || {}),
  };
  const res = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: ROOT });
  let violations = '';
  try { violations = fs.readFileSync(guardLog, 'utf8'); } catch { /* none */ }
  assert.equal(violations, '', `FS guard ihlali (${args.join(' ')}):\n${violations}\nstderr: ${res.stderr || ''}`);
  return res;
}

test('safety: preview ve salt-okunur komutlar tüm HOME ağacını bayt-bayt korur (FS-guarded)', () => {
  const { home, hub, project } = mkHome();
  const created = runCli(['snapshot', 'create', 'base', '--json'], home);
  assert.equal(created.status, 0, created.stderr);
  const snapId = JSON.parse(created.stdout).id;
  fs.writeFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'changed\n');
  const canary = tmpdir('wsh-canary-');
  write(path.join(canary, 'sentinel.txt'), 'do not touch\n');
  const canaryBefore = treeState(canary);
  const submissionFile = path.join(home, 'submission-setup.json');
  writeJson(submissionFile, {
    name: 'queued', description: 'Queued setup', recommendedBy: 'ali', tags: ['node'],
    skills: ['alpha'], agents: [], mcp: [],
  });
  const queued = runCli(['registry', 'submit', submissionFile, '--apply', '--json'], home);
  assert.equal(queued.status, 0, queued.stderr);
  const queuedId = JSON.parse(queued.stdout).submission.id;
  const baseline = treeState(home);

  const previews = [
    ['setup', 'install', 'web'],
    ['snapshot', 'restore', snapId, '--json'],
    ['profile', 'create', 'newprof', project, '--json'],
    ['project', 'apply', 'frontend', project, '--json'],
    ['project', 'apply', 'frontend', project, '--install', '--json'],
    ['lock', '--json'],
    ['hooks', 'install', 'guard', '--json'],
    ['registry', 'submit', submissionFile, '--json'],
    ['registry', 'queue', 'approve', queuedId, '--json'],
    ['registry', 'queue', 'reject', queuedId, '--reason', 'not yet', '--json'],
  ];
  for (const args of previews) {
    const res = runCli(args, home);
    assert.equal(res.status, 0, `${args.join(' ')} başarısız: ${res.stderr}`);
    assert.deepEqual(treeState(home), baseline, `önizleme komutu HOME'u değiştirdi: ${args.join(' ')}`);
  }

  const readOnly = [
    ['doctor', '--json'],
    ['security', 'scan', '--json'],
    ['deps', 'list', '--json'],
    ['deps', 'check', '--json'],
    ['deps', 'tree', 'alpha', '--json'],
    ['eval', '--json'],
    ['env', 'snapshot', '--json'],
    ['registry', 'index', '--json'],
    ['registry', 'audit', '--json'],
    ['registry', 'queue', 'list', '--json'],
    ['registry', 'queue', 'show', queuedId, '--json'],
    ['registry', 'gate', '--json'],
    ['registry', 'history', 'skills/alpha', '--json'],
    ['registry', 'stats', '--json'],
    ['registry', 'verify-signature', '--json'],
    ['profile', 'list', '--json'],
    ['profile', 'show', 'frontend', '--json'],
    ['profile', 'match', project, '--json'],
    ['project', 'detect', project, '--json'],
    ['project', 'report', project, '--json'],
    ['snapshot', 'list', '--json'],
    ['snapshot', 'show', snapId, '--json'],
    ['snapshot', 'diff', snapId, '--json'],
    ['snapshot', 'verify', snapId, '--json'],
    ['mcp', 'list', '--json'],
    ['mcp', 'doctor', '--json'],
    ['hooks', 'list', '--json'],
    ['hooks', 'status', '--json'],
    ['harnesses', '--json'],
    ['version', '--json'],
    ['config'],
    ['scan', project, '--json'],
  ];
  for (const args of readOnly) {
    const res = runCli(args, home);
    assert.ok(res.status === 0 || res.status === 1, `${args.join(' ')} beklenmeyen çıkış: ${res.status} ${res.stderr}`);
    assert.ok(!res.stderr.includes('WSH_GUARD'), res.stderr);
    assert.deepEqual(treeState(home), baseline, `salt-okunur komut HOME'u değiştirdi: ${args.join(' ')}`);
  }
  assert.deepEqual(treeState(canary), canaryBefore);
});

test('safety: mutasyon komutları yalnız geçici HOME içinde çalışır; yedek/protected/fazla dosya korunur', () => {
  const { home, hub, project } = mkHome();
  const canary = tmpdir('wsh-canary-');
  write(path.join(canary, 'sentinel.txt'), 'canary\n');
  const canaryBefore = treeState(canary);

  const created = runCli(['snapshot', 'create', 'base', '--json'], home);
  assert.equal(created.status, 0, created.stderr);
  const snapId = JSON.parse(created.stdout).id;

  // snapshot sonrası hub'ı değiştir + fazla dosya ekle
  fs.writeFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'changed\n');
  write(path.join(hub, 'skills', 'alpha', 'extra.txt'), 'extra after snapshot\n');
  write(path.join(hub, 'skills', 'newone', 'SKILL.md'), '---\nname: newone\ndescription: New\n---\nBody\n');
  fs.writeFileSync(path.join(hub, 'skills', 'keep', 'SKILL.md'), '---\nname: keep\ndescription: Protected skill\n---\n\nKeep changed\n');

  const restored = runCli(['snapshot', 'restore', snapId, '--apply', '--json'], home);
  assert.equal(restored.status, 0, restored.stderr);
  const restoreJson = JSON.parse(restored.stdout);
  assert.equal(restoreJson.applied, true);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), SKILL_ALPHA);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'keep', 'SKILL.md'), 'utf8'), '---\nname: keep\ndescription: Protected skill\n---\n\nKeep changed\n');
  assert.ok(fs.existsSync(path.join(hub, 'skills', 'alpha', 'extra.txt')), 'fazla güncel dosya silinmemeli');
  assert.ok(fs.existsSync(path.join(hub, 'skills', 'newone', 'SKILL.md')), 'snapshot dışı skill silinmemeli');
  assert.ok(restoreJson.backupDir, 'üzerine yazılan dosya yedeklenmeli');
  assert.equal(
    fs.readFileSync(path.join(restoreJson.backupDir, 'hub', 'skills', 'alpha', 'SKILL.md'), 'utf8'),
    'changed\n'
  );

  // profile create --apply yeni profil dosyası + geri alma günlüğünü (journal.jsonl) ekler; başka şey değişmez
  let before = treeState(home);
  const profCreate = runCli(['profile', 'create', 'newprof', project, '--apply', '--json'], home);
  assert.equal(profCreate.status, 0, profCreate.stderr);
  let diff = diffState(before, treeState(home));
  // 1.20 (backup/safe-write): uygulanan değişiklikler günün yedek klasörüne journal kaydı bırakır (backup undo için).
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.changed, []);
  assert.deepEqual(diff.added.filter((f) => !/^wise-skill-hub-backup-\d{4}-\d{2}-\d{2}\/journal\.jsonl$/.test(f)), ['hub/profiles/newprof.json']);
  assert.equal(diff.added.length, 2, diff.added.join(', '));

  // project apply --apply yalnız .wise/profile.json ekler (1.20: + günün geri alma günlüğüne bir kayıt)
  before = treeState(home);
  const projApply = runCli(['project', 'apply', 'frontend', project, '--apply', '--json'], home);
  assert.equal(projApply.status, 0, projApply.stderr);
  diff = diffState(before, treeState(home));
  assert.deepEqual(diff.added, ['project/.wise', 'project/.wise/profile.json']);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.changed.filter((f) => !/^wise-skill-hub-backup-\d{4}-\d{2}-\d{2}\/journal\.jsonl$/.test(f)), []);

  // lock --apply yalnız hub.lock.json ekler
  before = treeState(home);
  const lock = runCli(['lock', '--apply', '--json'], home);
  assert.equal(lock.status, 0, lock.stderr);
  diff = diffState(before, treeState(home));
  assert.deepEqual(diff, { added: ['hub/hub.lock.json'], removed: [], changed: [] });

  // sync: kopya→link dönüşümü + eksik link + protected atlama + drift kopyasına dokunmama
  fs.cpSync(path.join(hub, 'skills', 'alpha'), path.join(home, '.claude', 'skills', 'alpha'), { recursive: true });
  fs.cpSync(path.join(hub, 'skills', 'keep'), path.join(home, '.claude', 'skills', 'keep'), { recursive: true });
  write(path.join(hub, 'skills', 'gamma', 'SKILL.md'), '---\nname: gamma\ndescription: Gamma\n---\nBody\n');
  // drift kopyası: hub'daki alpha ile AYNI ad, FARKLI içerik → asla üzerine yazılmaz/yedeklenmez
  write(path.join(hub, 'skills', 'driftme', 'SKILL.md'), 'hub surumu\n');
  write(path.join(home, '.claude', 'skills', 'driftme', 'SKILL.md'), 'ajan surumu\n');
  const syncRes = runCli(['sync'], home);
  assert.equal(syncRes.status, 0, syncRes.stderr);
  const alphaLink = fs.lstatSync(path.join(home, '.claude', 'skills', 'alpha'));
  assert.equal(alphaLink.isSymbolicLink(), true, 'kopya linke çevrilmeli');
  assert.equal(fs.lstatSync(path.join(home, '.claude', 'skills', 'gamma')).isSymbolicLink(), true);
  const keepEntry = fs.lstatSync(path.join(home, '.claude', 'skills', 'keep'));
  assert.equal(keepEntry.isSymbolicLink(), false, 'protected hedefe dokunulmamalı');
  assert.equal(keepEntry.isDirectory(), true);
  const driftEntry = fs.lstatSync(path.join(home, '.claude', 'skills', 'driftme'));
  assert.equal(driftEntry.isSymbolicLink(), false, 'drift kopyası linke çevrilmemeli');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'driftme', 'SKILL.md'), 'utf8'), 'ajan surumu\n', 'drift kopyası olduğu gibi kalmalı');
  const backupDir = path.join(home, `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
  assert.ok(!fs.existsSync(path.join(backupDir, 'claude', 'alpha')), 'özdeş kopya convert edilirken yedek alınmamalı (kaybedilecek şey yok)');
  assert.ok(!fs.existsSync(path.join(backupDir, 'claude', 'driftme')), 'drift kopyası yedeklenmemeli (dokunulmaz)');

  assert.deepEqual(treeState(canary), canaryBefore, 'canary dizini değişmemeli');
});

test('safety: kötü niyetli symlink ve path traversal girdileri dışarı taşmaz (canary)', () => {
  const { home, hub, project } = mkHome();
  const canary = tmpdir('wsh-canary-');
  write(path.join(canary, 'sentinel.txt'), 'canary sentinel\n');
  write(path.join(canary, 'secret.json'), '{"version":1,"skills":["ghost"]}');
  // 6. senaryo için sahte içerik dizini: canary'nin parçası, CLI bunu asla değiştirmemeli
  const fakeSkills = path.join(canary, 'fake-skills');
  write(path.join(fakeSkills, 'alpha', 'SKILL.md'), SKILL_ALPHA);
  const catalogSecret = path.join(canary, 'catalog-secret.json');
  writeJson(catalogSecret, { version: 1, items: { 'skills/alpha': { notes: 'registry-canary-secret' } } });
  const canaryBefore = treeState(canary);

  // 1) Symlink'li deps.json okunmamalı
  const leakDir = path.join(hub, 'skills', 'leaker');
  fs.mkdirSync(leakDir, { recursive: true });
  let linked = false;
  try {
    fs.symlinkSync(path.join(canary, 'secret.json'), path.join(leakDir, 'deps.json'), 'file');
    linked = true;
  } catch { linked = false; }
  if (!linked) {
    const targetDir = path.join(canary, 'deps-target');
    fs.mkdirSync(targetDir, { recursive: true });
    linkDir(targetDir, path.join(leakDir, 'deps.json'));
  }
  for (const args of [['deps', 'list', '--json'], ['deps', 'check', '--json'], ['deps', 'tree', 'leaker', '--json']]) {
    const res = runCli(args, home);
    assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
    assert.ok(!res.stdout.includes('ghost'), `symlink deps.json içeriği sızmamalı (${args.join(' ')})`);
  }

  // 1b) Symlink'li catalog.json metadata okunmamalı; status unsafe döner, canary içeriği sızmaz
  const catalogLink = path.join(hub, 'catalog.json');
  let catalogLinked = false;
  try {
    fs.symlinkSync(catalogSecret, catalogLink, 'file');
    catalogLinked = true;
  } catch {
    try {
      linkDir(canary, catalogLink);
      catalogLinked = true;
    } catch {
      catalogLinked = false;
    }
  }
  if (catalogLinked) {
    const reg = runCli(['registry', 'index', '--json'], home);
    assert.equal(reg.status, 0, reg.stderr);
    const parsed = JSON.parse(reg.stdout);
    assert.equal(parsed.catalog.metadata.status, 'unsafe');
    assert.equal(parsed.catalog.metadata.error, 'unsafe-file');
    assert.ok(!reg.stdout.includes('registry-canary-secret'), 'symlink catalog.json içeriği sızmamalı');
  }

  // 2) Manifest path traversal reddedilir, hiçbir şey yazılmaz
  const badSnap = path.join(home, '.wise-skill-hub', 'snapshots', '20261219-000000');
  writeJson(path.join(badSnap, 'manifest.json'), {
    version: 1,
    id: '20261219-000000',
    createdAt: new Date().toISOString(),
    label: null,
    summary: { files: 1, bytes: 1, skills: 0 },
    files: [{ path: '../evil.txt', size: 1, sha256: 'a'.repeat(64) }],
  });
  assert.equal(runCli(['snapshot', 'verify', '20261219-000000', '--json'], home).status, 1);
  assert.equal(runCli(['snapshot', 'restore', '20261219-000000', '--apply', '--json'], home).status, 1);
  assert.ok(!fs.existsSync(path.join(home, 'evil.txt')));
  assert.equal(runCli(['snapshot', 'show', '../evil'], home).status, 1);

  // 3) profile create symlink hedefi reddeder
  fs.mkdirSync(path.join(hub, 'profiles'), { recursive: true });
  linkDir(canary, path.join(hub, 'profiles', 'evil.json'));
  assert.equal(runCli(['profile', 'create', 'evil', project, '--apply', '--json'], home).status, 1);
  assert.ok(!fs.existsSync(path.join(canary, 'profile.json')));

  // 4) project apply symlink .wise reddeder
  const project2 = path.join(home, 'project2');
  fs.mkdirSync(project2, { recursive: true });
  linkDir(canary, path.join(project2, '.wise'));
  assert.equal(runCli(['project', 'apply', 'frontend', project2, '--apply', '--json'], home).status, 1);
  assert.ok(!fs.existsSync(path.join(canary, 'profile.json')));

  // 5) lock hedefi symlink/düzenli değilse reddeder
  linkDir(canary, path.join(hub, 'hub.lock.json'));
  assert.equal(runCli(['lock', '--apply', '--json'], home).status, 1);

  // 6) snapshot restore ara içerik dizini symlink ise SNAPSHOT_CORRUPT ile reddeder
  const created = runCli(['snapshot', 'create', 'good', '--json'], home);
  assert.equal(created.status, 0, created.stderr);
  const snapId = JSON.parse(created.stdout).id;
  fs.writeFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'changed after snapshot\n');
  const contentSkills = path.join(home, '.wise-skill-hub', 'snapshots', snapId, 'content', 'skills');
  rmTree(contentSkills);
  linkDir(fakeSkills, contentSkills);
  const restoreBad = runCli(['snapshot', 'restore', snapId, '--apply', '--json'], home);
  assert.equal(restoreBad.status, 1, 'symlink içerikli snapshot reddedilmeli');
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), 'changed after snapshot\n');

  assert.deepEqual(treeState(canary), canaryBefore, 'canary dizini hiç değişmemeli');
});

test('safety: hooks apply yalnız geçici HOME içinde yazar/yedekler; symlink hedefe dokunmaz (canary)', () => {
  const { home } = mkHome();
  const canary = tmpdir('wsh-canary-');
  write(path.join(canary, 'sentinel.txt'), 'canary hooks\n');
  const canaryBefore = treeState(canary);
  const settingsFile = path.join(home, '.claude', 'settings.json');
  const original = { model: 'keep', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'user-stop' }] }] } };
  writeJson(settingsFile, original);
  const res = runCli(['hooks', 'install', 'guard', '--apply', '--json'], home);
  assert.equal(res.status, 0, res.stderr);
  const cfg = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.equal(cfg.model, 'keep');
  assert.ok(cfg.hooks.Stop && cfg.hooks.PreToolUse.length === 1);
  const backupDir = path.join(home, `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(backupDir, 'hooks', 'claude', 'settings.json'), 'utf8')), original);
  assert.ok(fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')));

  const home2 = mkHome();
  const outside = path.join(home2.home, 'outside-hooks-settings.json');
  writeJson(outside, { model: 'outside' });
  fs.mkdirSync(path.join(home2.home, '.claude'), { recursive: true });
  fs.symlinkSync(outside, path.join(home2.home, '.claude', 'settings.json'), 'file');
  const res2 = runCli(['hooks', 'install', 'guard', '--apply', '--json'], home2.home);
  assert.equal(res2.status, 0, res2.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(outside, 'utf8')), { model: 'outside' });
  assert.ok(fs.lstatSync(path.join(home2.home, '.claude', 'settings.json')).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(home2.home, '.wise-skill-hub', 'hooks-state.json')));
  assert.deepEqual(treeState(canary), canaryBefore, 'canary dizini değişmemeli');
});

test('safety: registry queue mutasyonları yalnız geçici HOME içinde; symlink kuyruk/hedef reddedilir (canary)', () => {
  const { home, hub } = mkHome();
  const canary = tmpdir('wsh-canary-');
  write(path.join(canary, 'sentinel.txt'), 'canary queue\n');
  const canaryBefore = treeState(canary);
  const submissionFile = path.join(home, 'queue-sub.json');
  const payload = {
    name: 'queued', description: 'Queued setup', recommendedBy: 'ali', tags: ['node'],
    skills: ['alpha'], agents: [], mcp: [],
  };
  writeJson(submissionFile, payload);

  const sub1 = runCli(['registry', 'submit', submissionFile, '--apply', '--json'], home);
  assert.equal(sub1.status, 0, sub1.stderr);
  const id1 = JSON.parse(sub1.stdout).submission.id;
  const beforeApprove = treeState(home);
  const previewApprove = runCli(['registry', 'queue', 'approve', id1, '--json'], home);
  assert.equal(previewApprove.status, 0, previewApprove.stderr);
  assert.deepEqual(treeState(home), beforeApprove, 'approve önizlemesi HOME değiştirmemeli');
  const approve1 = runCli(['registry', 'queue', 'approve', id1, '--by', 'bob', '--apply', '--json'], home);
  assert.equal(approve1.status, 0, approve1.stderr);
  assert.equal(JSON.parse(approve1.stdout).status, 'approved');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(hub, 'setups', 'queued.json'), 'utf8')), { ...payload, tags: ['node'] });
  assert.ok(fs.existsSync(path.join(home, '.wise-skill-hub', 'registry-audit.jsonl')));

  // Güncelleme onayı hub dosyasını yedekler
  writeJson(submissionFile, { ...payload, description: 'Queued setup v2' });
  const sub2 = runCli(['registry', 'submit', submissionFile, '--apply', '--json'], home);
  assert.equal(sub2.status, 0, sub2.stderr);
  const id2 = JSON.parse(sub2.stdout).submission.id;
  const approve2 = runCli(['registry', 'queue', 'approve', id2, '--apply', '--json'], home);
  assert.equal(approve2.status, 0, approve2.stderr);
  const approve2Json = JSON.parse(approve2.stdout);
  assert.equal(approve2Json.fileAction, 'updated');
  const backupDir = path.join(home, `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
  assert.ok(fs.existsSync(path.join(backupDir, 'hub', 'setups', 'queued.json')));
  assert.ok(fs.existsSync(path.join(backupDir, 'registry', 'registry-queue.json')));

  // Red akışı yalnız kuyruk/audit yazar
  writeJson(submissionFile, { ...payload, name: 'rejected-one' });
  const sub3 = runCli(['registry', 'submit', submissionFile, '--apply', '--json'], home);
  assert.equal(sub3.status, 0, sub3.stderr);
  const id3 = JSON.parse(sub3.stdout).submission.id;
  const reject3 = runCli(['registry', 'queue', 'reject', id3, '--reason', 'not ready', '--apply', '--json'], home);
  assert.equal(reject3.status, 0, reject3.stderr);
  assert.equal(JSON.parse(reject3.stdout).status, 'rejected');
  assert.equal(fs.existsSync(path.join(hub, 'setups', 'rejected-one.json')), false);

  // Symlink kuyruk dosyası: komutlar reddeder, canary'ye yazmaz
  const home2 = mkHome();
  writeJson(path.join(home2.home, 'sub.json'), payload);
  linkDir(canary, path.join(home2.home, '.wise-skill-hub', 'registry-queue.json'));
  const symQueue = runCli(['registry', 'submit', path.join(home2.home, 'sub.json'), '--apply', '--json'], home2.home);
  assert.equal(symQueue.status, 1);
  const symList = runCli(['registry', 'queue', 'list', '--json'], home2.home);
  assert.equal(symList.status, 1);

  // Symlink hub hedefi: submit reddeder, canary'ye yazmaz
  const home3 = mkHome();
  writeJson(path.join(home3.home, 'evil.json'), { ...payload, name: 'evil' });
  linkDir(canary, path.join(home3.hub, 'setups', 'evil.json'));
  const symTarget = runCli(['registry', 'submit', path.join(home3.home, 'evil.json'), '--apply', '--json'], home3.home);
  assert.equal(symTarget.status, 1);
  assert.equal(fs.existsSync(path.join(home3.home, '.wise-skill-hub', 'registry-queue.json')), false);

  assert.deepEqual(treeState(canary), canaryBefore, 'canary dizini değişmemeli');
});
