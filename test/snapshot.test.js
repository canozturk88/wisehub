'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, createSnapshot, listSnapshots, diffSnapshot, verifySnapshot,
  restoreSnapshot, isValidSnapshotId, cmdSnapshotCreate, cmdSnapshotList,
  cmdSnapshotShow, cmdSnapshotDiff, cmdSnapshotVerify, cmdSnapshotRestore,
  SNAPSHOT_VERSION,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-snap-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(files = {}, cfg = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en', ...cfg }));
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\n\nBody\n');
  for (const [rel, content] of Object.entries(files)) write(path.join(hub, rel), content);
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
function linkDir(target, link) {
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); return true; } catch { return false; }
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const NOW = new Date('2026-12-18T17:25:30.000Z');

test('snapshot create: manifest, sha256, binary kopya, gizli/git/symlink atlama, label, çakışma', () => {
  const { resolved, hub } = mkHub({
    'agents/reviewer.md': '---\nname: reviewer\ndescription: R\n---\nBody\n',
    'mcp/srv.json': JSON.stringify({ command: 'npx', args: ['-y', 'x'] }, null, 2),
    'setups/dev.json': JSON.stringify({ name: 'dev', description: 'd', tags: ['node'], skills: ['alpha'], agents: [], mcp: [] }),
    'hub.json': JSON.stringify({ protected: ['alpha'] }),
    'skills/alpha/.secret.txt': 'hidden should be skipped\n',
    'skills/alpha/blob.bin': Buffer.from([0, 1, 2, 3, 4, 255]),
    '.git/config': '[core]\n',
  });
  write(path.join(hub, '.skill-lock.json'), JSON.stringify({ version: 2, skills: {} }));
  const outside = path.join(resolved.paths.home, 'outside-skill');
  write(path.join(outside, 'SKILL.md'), 'outside\n');
  linkDir(outside, path.join(hub, 'skills', 'linked'));

  const manifest = createSnapshot({ resolved, label: '  before upgrade  ', now: NOW });
  assert.equal(manifest.version, SNAPSHOT_VERSION);
  assert.equal(manifest.id, '20261218-172530');
  assert.equal(manifest.createdAt, NOW.toISOString());
  assert.equal(manifest.label, 'before upgrade');
  const paths = manifest.files.map((f) => f.path);
  assert.deepEqual(paths, [...paths].sort());
  assert.ok(paths.includes('skills/alpha/SKILL.md'));
  assert.ok(paths.includes('skills/alpha/blob.bin'));
  assert.ok(paths.includes('hub.json'));
  assert.ok(paths.includes('.skill-lock.json'));
  assert.ok(!paths.some((p) => p.includes('.secret.txt')), 'gizli dosya atlanmalı');
  assert.ok(!paths.some((p) => p.startsWith('.git/')), '.git atlanmalı');
  assert.ok(!paths.some((p) => p.startsWith('skills/linked/')), 'symlink/junction atlanmalı');

  const snapDir = path.join(resolved.paths.snapshotsDir, manifest.id);
  const skillEntry = manifest.files.find((f) => f.path === 'skills/alpha/SKILL.md');
  const bytes = fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'));
  assert.equal(skillEntry.sha256, sha(bytes));
  assert.equal(skillEntry.size, bytes.length);
  assert.deepEqual(
    fs.readFileSync(path.join(snapDir, 'content', 'skills', 'alpha', 'blob.bin')),
    Buffer.from([0, 1, 2, 3, 4, 255])
  );
  assert.equal(manifest.summary.files, manifest.files.length);
  assert.equal(manifest.summary.skills, 1);
  assert.equal(manifest.summary.bytes, manifest.files.reduce((n, f) => n + f.size, 0));

  const second = createSnapshot({ resolved, label: null, now: NOW });
  assert.equal(second.id, '20261218-172530-2');
  assert.equal(second.label, null);
});

test('snapshot list + validation: yeni→eski sıralama, geçersiz ID ve path traversal reddi', () => {
  const { resolved } = mkHub();
  createSnapshot({ resolved, label: 'first', now: new Date('2026-12-18T17:00:00.000Z') });
  createSnapshot({ resolved, label: 'second', now: new Date('2026-12-18T18:00:00.000Z') });
  const list = listSnapshots({ resolved });
  assert.deepEqual(list.map((s) => s.id), ['20261218-180000', '20261218-170000']);
  assert.equal(list[0].label, 'second');
  assert.ok(list[0].summary.files >= 1);
  assert.equal(isValidSnapshotId('20261218-170000'), true);
  assert.equal(isValidSnapshotId('../evil'), false);
  assert.equal(isValidSnapshotId('20261218-170000/../x'), false);
  assert.throws(() => diffSnapshot({ resolved, id: '../evil' }), (e) => e.code === 'EINVALID');
  assert.throws(() => restoreSnapshot({ resolved, id: '../evil' }), (e) => e.code === 'EINVALID');

  const badDir = path.join(resolved.paths.snapshotsDir, '20261219-000000');
  fs.mkdirSync(path.join(badDir, 'content'), { recursive: true });
  fs.writeFileSync(path.join(badDir, 'manifest.json'), JSON.stringify({
    version: 1, id: '20261219-000000', createdAt: NOW.toISOString(), label: null,
    summary: { files: 1, bytes: 1, skills: 0 },
    files: [{ path: '../evil.txt', size: 1, sha256: 'a'.repeat(64) }],
  }));
  assert.throws(() => verifySnapshot({ resolved, id: '20261219-000000' }), (e) => e.code === 'SNAPSHOT_INVALID');
  assert.throws(() => restoreSnapshot({ resolved, id: '20261219-000000' }), (e) => e.code === 'SNAPSHOT_INVALID');
});

test('snapshot diff: added/removed/changed/unchanged, varsayılan latest, boş hub hatası', () => {
  const { resolved, hub } = mkHub({
    'skills/alpha/extra.txt': 'extra\n',
    'agents/a.md': 'agent\n',
  });
  const snap = createSnapshot({ resolved, label: 'base', now: NOW });
  fs.writeFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'changed\n');
  fs.rmSync(path.join(hub, 'skills', 'alpha', 'extra.txt'));
  write(path.join(hub, 'skills', 'beta', 'SKILL.md'), 'beta\n');

  const diff = diffSnapshot({ resolved });
  assert.equal(diff.snapshot, snap.id);
  assert.deepEqual(diff.summary, { added: 1, removed: 1, changed: 1, unchanged: 1 });
  assert.deepEqual(diff.changes, [
    { path: 'skills/alpha/SKILL.md', status: 'changed' },
    { path: 'skills/alpha/extra.txt', status: 'removed' },
    { path: 'skills/beta/SKILL.md', status: 'added' },
  ]);

  const empty = mkHub();
  assert.throws(() => diffSnapshot({ resolved: empty.resolved }), (e) => e.code === 'SNAPSHOT_NOT_FOUND');
});

test('snapshot verify: ok, hash/size/missing problemleri', () => {
  const { resolved } = mkHub({ 'agents/b.md': 'agent\n' });
  const snap = createSnapshot({ resolved, now: NOW });
  assert.deepEqual(verifySnapshot({ resolved, id: snap.id }), {
    snapshot: snap.id, ok: true, checked: snap.files.length, problems: [],
  });
  const contentDir = path.join(resolved.paths.snapshotsDir, snap.id, 'content');
  const agentFile = path.join(contentDir, 'agents', 'b.md');
  fs.writeFileSync(agentFile, 'Agent\n');
  let v = verifySnapshot({ resolved, id: snap.id });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, [{ path: 'agents/b.md', reason: 'hash' }]);
  fs.writeFileSync(agentFile, 'longer content\n');
  v = verifySnapshot({ resolved, id: snap.id });
  assert.equal(v.problems[0].reason, 'size');
  fs.rmSync(agentFile);
  v = verifySnapshot({ resolved, id: snap.id });
  assert.equal(v.problems[0].reason, 'missing');
});

test('snapshot restore: preview yazmaz; apply yedekler + geri yükler; protected/symlink/dizin atlanır; bozuk snapshot reddedilir', () => {
  const { resolved, hub, home } = mkHub({
    'skills/alpha/extra.txt': 'extra\n',
    'skills/protected-one/SKILL.md': 'protected v1\n',
    'agents/a.md': 'agent v1\n',
    'agents/d.md': 'd\n',
    'skills/linkeds/SKILL.md': 'linkeds v1\n',
  }, { protected: ['protected-one'] });
  const snap = createSnapshot({ resolved, now: NOW });

  fs.writeFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'changed\n');
  fs.rmSync(path.join(hub, 'skills', 'alpha', 'extra.txt'));
  write(path.join(hub, 'skills', 'newskill', 'SKILL.md'), 'new\n');
  fs.writeFileSync(path.join(hub, 'agents', 'a.md'), 'agent v2\n');
  fs.rmSync(path.join(hub, 'agents', 'd.md'));
  fs.mkdirSync(path.join(hub, 'agents', 'd.md'));
  fs.writeFileSync(path.join(hub, 'skills', 'protected-one', 'SKILL.md'), 'protected changed\n');
  const outside = path.join(home, 'outside-linkeds');
  write(path.join(outside, 'SKILL.md'), 'outside\n');
  rmTree(path.join(hub, 'skills', 'linkeds'));
  assert.ok(linkDir(outside, path.join(hub, 'skills', 'linkeds')), 'dizin linki oluşturulabilmeli');

  const backup = path.join(home, 'bk');
  const preview = restoreSnapshot({ resolved, id: snap.id, apply: false, backupDir: backup });
  assert.equal(preview.applied, false);
  assert.equal(preview.backupDir, null);
  assert.deepEqual(preview.summary, {
    restore: 1, overwrite: 2, skipProtected: 1, skipSymlink: 1, skipOther: 1, unchanged: 0, failed: 0,
  });
  assert.deepEqual(preview.changes, [
    { path: 'agents/a.md', action: 'overwrite' },
    { path: 'agents/d.md', action: 'skip-other' },
    { path: 'skills/alpha/SKILL.md', action: 'overwrite' },
    { path: 'skills/alpha/extra.txt', action: 'restore' },
    { path: 'skills/linkeds/SKILL.md', action: 'skip-symlink' },
    { path: 'skills/protected-one/SKILL.md', action: 'skip-protected' },
  ]);
  assert.deepEqual(preview.failures, []);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), 'changed\n');
  assert.ok(!fs.existsSync(path.join(hub, 'skills', 'alpha', 'extra.txt')));
  assert.ok(!fs.existsSync(backup));

  const applied = restoreSnapshot({ resolved, id: snap.id, apply: true, backupDir: backup });
  assert.equal(applied.applied, true);
  assert.equal(applied.backupDir, backup);
  assert.equal(applied.summary.restore, 1);
  assert.equal(applied.summary.overwrite, 2);
  assert.equal(applied.summary.skipProtected, 1);
  assert.equal(applied.summary.skipSymlink, 1);
  assert.equal(applied.summary.skipOther, 1);
  assert.equal(applied.summary.failed, 0);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), '---\nname: alpha\ndescription: Alpha\n---\n\nBody\n');
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'extra.txt'), 'utf8'), 'extra\n');
  assert.equal(fs.readFileSync(path.join(hub, 'agents', 'a.md'), 'utf8'), 'agent v1\n');
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'protected-one', 'SKILL.md'), 'utf8'), 'protected changed\n');
  assert.equal(fs.readFileSync(path.join(outside, 'SKILL.md'), 'utf8'), 'outside\n');
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'newskill', 'SKILL.md'), 'utf8'), 'new\n');
  assert.ok(fs.statSync(path.join(hub, 'agents', 'd.md')).isDirectory());
  assert.equal(fs.readFileSync(path.join(backup, 'hub', 'agents', 'a.md'), 'utf8'), 'agent v2\n');
  assert.equal(fs.readFileSync(path.join(backup, 'hub', 'skills', 'alpha', 'SKILL.md'), 'utf8'), 'changed\n');
  assert.ok(!fs.existsSync(path.join(backup, 'hub', 'skills', 'protected-one')));

  const h2 = mkHub({ 'agents/c.md': 'c1\n' });
  const snap2 = createSnapshot({ resolved: h2.resolved, now: NOW });
  fs.writeFileSync(path.join(h2.resolved.paths.snapshotsDir, snap2.id, 'content', 'agents', 'c.md'), 'cX\n');
  fs.writeFileSync(path.join(h2.hub, 'agents', 'c.md'), 'c2\n');
  const bk2 = path.join(h2.home, 'bk2');
  assert.throws(
    () => restoreSnapshot({ resolved: h2.resolved, id: snap2.id, apply: true, backupDir: bk2 }),
    (e) => e.code === 'SNAPSHOT_CORRUPT' && e.count === 1
  );
  assert.equal(fs.readFileSync(path.join(h2.hub, 'agents', 'c.md'), 'utf8'), 'c2\n');
  assert.ok(!fs.existsSync(bk2));
});

test('snapshot komutları: JSON sözleşmeleri, preview/apply, exit kodları, hata mesajları', () => {
  const { resolved, hub, home } = mkHub({ 'agents/a.md': 'v1\n' });
  const jsonLogs = [];
  assert.equal(cmdSnapshotCreate({ resolved, label: 'cmd', json: true, log: (...a) => jsonLogs.push(a.join(' ')), now: NOW }), 0);
  const created = JSON.parse(jsonLogs.join('\n'));
  assert.deepEqual(Object.keys(created).sort(), ['createdAt', 'id', 'label', 'summary']);
  assert.equal(created.id, '20261218-172530');
  assert.equal(created.label, 'cmd');

  const listLogs = [];
  assert.equal(cmdSnapshotList({ resolved, json: true, log: (...a) => listLogs.push(a.join(' ')) }), 0);
  const listed = JSON.parse(listLogs.join('\n'));
  assert.equal(listed.snapshots.length, 1);
  assert.equal(listed.snapshots[0].id, created.id);

  const showLogs = [];
  assert.equal(cmdSnapshotShow({ id: created.id, resolved, json: true, log: (...a) => showLogs.push(a.join(' ')) }), 0);
  const shown = JSON.parse(showLogs.join('\n'));
  assert.deepEqual(Object.keys(shown).sort(), ['createdAt', 'files', 'id', 'label', 'summary', 'version']);

  const empty = mkHub();
  const emptyLogs = [];
  assert.equal(cmdSnapshotList({ resolved: empty.resolved, log: (...a) => emptyLogs.push(a.join(' ')) }), 0);
  assert.ok(emptyLogs.join('\n').length > 0);

  const errLogs = [];
  assert.equal(cmdSnapshotCreate({ resolved, label: 'bad\u0001label', errorLog: (...a) => errLogs.push(a.join(' ')) }), 1);
  assert.ok(errLogs.length > 0);
  const e1 = [];
  assert.equal(cmdSnapshotShow({ id: '../evil', resolved, errorLog: (...a) => e1.push(a.join(' ')) }), 1);
  const e2 = [];
  assert.equal(cmdSnapshotShow({ id: '20990101-000000', resolved, errorLog: (...a) => e2.push(a.join(' ')) }), 1);

  fs.writeFileSync(path.join(hub, 'agents', 'a.md'), 'v2\n');
  const diffLogs = [];
  assert.equal(cmdSnapshotDiff({ resolved, json: true, log: (...a) => diffLogs.push(a.join(' ')) }), 0);
  const diffed = JSON.parse(diffLogs.join('\n'));
  assert.equal(diffed.snapshot, created.id);
  assert.deepEqual(diffed.changes, [{ path: 'agents/a.md', status: 'changed' }]);

  const previewLogs = [];
  assert.equal(cmdSnapshotRestore({ id: created.id, resolved, log: (...a) => previewLogs.push(a.join(' ')) }), 0);
  assert.ok(previewLogs.join('\n').includes('Preview'));
  assert.equal(fs.readFileSync(path.join(hub, 'agents', 'a.md'), 'utf8'), 'v2\n');

  const applyLogs = [];
  assert.equal(cmdSnapshotRestore({
    id: created.id, resolved, apply: true, json: true,
    log: (...a) => applyLogs.push(a.join(' ')), backupDir: path.join(home, 'bk'),
  }), 0);
  const applied = JSON.parse(applyLogs.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.backupDir, path.join(home, 'bk'));
  assert.equal(fs.readFileSync(path.join(hub, 'agents', 'a.md'), 'utf8'), 'v1\n');

  fs.writeFileSync(path.join(resolved.paths.snapshotsDir, created.id, 'content', 'agents', 'a.md'), 'vX\n');
  const verifyLogs = [];
  assert.equal(cmdSnapshotVerify({ id: created.id, resolved, json: true, log: (...a) => verifyLogs.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(verifyLogs.join('\n')).ok, false);
});

test('snapshot hardening: symlinkli snapshot/id/ara dizinler reddedilir veya atlanır', () => {
  const { resolved, home } = mkHub({ 'agents/a.md': 'agent\n' });
  const snap = createSnapshot({ resolved, now: NOW });
  const snapDir = path.join(resolved.paths.snapshotsDir, snap.id);
  const contentDir = path.join(snapDir, 'content');
  const outside = path.join(home, 'outside-agents');
  write(path.join(outside, 'a.md'), 'agent\n');
  rmTree(path.join(contentDir, 'agents'));
  assert.ok(linkDir(outside, path.join(contentDir, 'agents')), 'dizin linki oluşturulabilmeli');
  const v = verifySnapshot({ resolved, id: snap.id });
  assert.equal(v.ok, false);
  assert.ok(v.problems.some((p) => p.path === 'agents/a.md' && p.reason === 'missing'));
  assert.throws(
    () => restoreSnapshot({ resolved, id: snap.id, apply: true, backupDir: path.join(home, 'bk') }),
    (e) => e.code === 'SNAPSHOT_CORRUPT'
  );

  const linkId = '20261218-190000';
  assert.ok(linkDir(snapDir, path.join(resolved.paths.snapshotsDir, linkId)), 'dizin linki oluşturulabilmeli');
  assert.throws(() => verifySnapshot({ resolved, id: linkId }), (e) => e.code === 'SNAPSHOT_INVALID');
  assert.throws(() => restoreSnapshot({ resolved, id: linkId }), (e) => e.code === 'SNAPSHOT_INVALID');
  assert.ok(!listSnapshots({ resolved }).some((s) => s.id === linkId));

  const home2 = tmpdir();
  const hub2 = path.join(home2, 'hub');
  write(path.join(home2, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub2 }, lang: 'en' }));
  write(path.join(hub2, 'skills', 'alpha', 'SKILL.md'), 'x\n');
  const resolved2 = resolveConfig({ homeDir: home2 });
  const realSnaps = path.join(home2, 'real-snaps');
  fs.mkdirSync(realSnaps, { recursive: true });
  assert.ok(linkDir(realSnaps, resolved2.paths.snapshotsDir), 'dizin linki oluşturulabilmeli');
  assert.throws(() => createSnapshot({ resolved: resolved2, now: NOW }), (e) => e.code === 'SNAPSHOT_INVALID');
  assert.deepEqual(listSnapshots({ resolved: resolved2 }), []);
});

test('snapshot ID sıralaması: aynı saniyede 10+ çakışmada sayısal sonek sırası', () => {
  const { resolved } = mkHub();
  const base = '20261218-170000';
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push(createSnapshot({ resolved, now: new Date('2026-12-18T17:00:00.000Z') }).id);
  assert.deepEqual(ids, [base, `${base}-2`, `${base}-3`, `${base}-4`, `${base}-5`, `${base}-6`, `${base}-7`, `${base}-8`, `${base}-9`, `${base}-10`]);
  const listed = listSnapshots({ resolved }).map((s) => s.id);
  assert.deepEqual(listed, [`${base}-10`, `${base}-9`, `${base}-8`, `${base}-7`, `${base}-6`, `${base}-5`, `${base}-4`, `${base}-3`, `${base}-2`, base]);
  assert.equal(diffSnapshot({ resolved }).snapshot, `${base}-10`);
});

test('snapshot restore: --apply yazma hatası failed action olarak raporlanır (changes/summary tutarlı)', () => {
  const { resolved, hub, home } = mkHub({ 'agents/a.md': 'v1\n' });
  const snap = createSnapshot({ resolved, now: NOW });
  fs.writeFileSync(path.join(hub, 'agents', 'a.md'), 'v2\n');
  const bk = path.join(home, 'bk-blocked');
  fs.mkdirSync(bk, { recursive: true });
  fs.writeFileSync(path.join(bk, 'hub'), 'not a directory');
  const res = restoreSnapshot({ resolved, id: snap.id, apply: true, backupDir: bk });
  assert.equal(res.summary.overwrite, 0);
  assert.equal(res.summary.failed, 1);
  assert.equal(res.failures.length, 1);
  assert.equal(res.failures[0].path, 'agents/a.md');
  assert.deepEqual(res.changes, [{ path: 'agents/a.md', action: 'failed' }]);
  assert.equal(res.backupDir, null);
  assert.equal(fs.readFileSync(path.join(hub, 'agents', 'a.md'), 'utf8'), 'v2\n');
});

// --- 1.20 (H19): dosya modu korunumu, snapshot prune, tek geçiş manifest listesi ---

test('snapshot mode: manifest dosya başına mode taşır; geri yüklemede chmod (Windows dışı); mode\'suz v1 manifest okunur', { skip: false }, () => {
  const { resolved, hub, home } = mkHub({ 'skills/alpha/scripts/run.sh': '#!/bin/sh\necho run\n' });
  const script = path.join(hub, 'skills', 'alpha', 'scripts', 'run.sh');
  if (process.platform !== 'win32') fs.chmodSync(script, 0o755);
  const files = require('../src/snapshot.js').collectHubFiles(hub);
  const entry = files.find((f) => f.path === 'skills/alpha/scripts/run.sh');
  assert.equal(Number.isInteger(entry.mode), true);
  const snap = createSnapshot({ resolved, now: NOW });
  const mEntry = snap.files.find((f) => f.path === 'skills/alpha/scripts/run.sh');
  assert.equal(typeof mEntry.mode, 'number');
  if (process.platform === 'win32') {
    assert.ok(mEntry.mode <= 0o777);
    return;
  }
  assert.equal(mEntry.mode, 0o755);
  assert.equal(fs.statSync(path.join(resolved.paths.snapshotsDir, snap.id, 'content', 'skills', 'alpha', 'scripts', 'run.sh')).mode & 0o777, 0o755, 'snapshot kopyası modu taşır');
  fs.chmodSync(script, 0o644);
  const bk = path.join(home, 'bk-mode');
  const res = restoreSnapshot({ resolved, id: snap.id, apply: true, backupDir: bk });
  assert.equal(res.summary.failed, 0);
  assert.equal(fs.statSync(script).mode & 0o777, 0o644, 'içerik aynı → unchanged, chmod yok');
  fs.rmSync(script);
  restoreSnapshot({ resolved, id: snap.id, apply: true, backupDir: bk });
  assert.equal(fs.statSync(script).mode & 0o777, 0o755, 'geri yüklenen dosya modu 0755');
  // Eski v1 manifest (mode alanı yok) hâlâ geçerli; geçersiz mode reddedilir.
  const legacyDir = path.join(resolved.paths.snapshotsDir, '20251201-000000');
  fs.mkdirSync(path.join(legacyDir, 'content', 'skills', 'x'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'content', 'skills', 'x', 'SKILL.md'), 'x\n');
  const legacyManifest = { version: 1, id: '20251201-000000', createdAt: NOW.toISOString(), label: null, summary: { files: 1, bytes: 2, skills: 1 }, files: [{ path: 'skills/x/SKILL.md', size: 2, sha256: sha(Buffer.from('x\n')) }] };
  fs.writeFileSync(path.join(legacyDir, 'manifest.json'), JSON.stringify(legacyManifest));
  assert.equal(require('../wisehub.js').loadManifest(resolved, '20251201-000000').files[0].mode, undefined);
  assert.equal(restoreSnapshot({ resolved, id: '20251201-000000', apply: true, backupDir: bk }).summary.failed, 0);
  fs.writeFileSync(path.join(legacyDir, 'manifest.json'), JSON.stringify({ ...legacyManifest, files: [{ ...legacyManifest.files[0], mode: 0o1777 }] }));
  assert.throws(() => require('../wisehub.js').loadManifest(resolved, '20251201-000000'), (e) => e.code === 'SNAPSHOT_INVALID');
});

test('snapshot prune: önizleme silmez, --apply en yeni n\'i korur; geçersiz --keep → 1; listSnapshotManifests tek geçiş', () => {
  const { resolved, home } = mkHub({ 'agents/a.md': 'v1\n' });
  const ids = ['2026-12-20T10:00:00.000Z', '2026-12-21T10:00:00.000Z', '2026-12-22T10:00:00.000Z', '2026-12-23T10:00:00.000Z']
    .map((iso) => createSnapshot({ resolved, now: new Date(iso) }).id);
  const manifests = require('../src/snapshot.js').listSnapshotManifests({ resolved });
  assert.deepEqual(manifests.map((m) => m.id), [...ids].reverse());
  assert.ok(Array.isArray(manifests[0].files), 'tam manifest döner');
  const { pruneSnapshots, cmdSnapshotPrune } = require('../src/snapshot.js');
  const preview = pruneSnapshots({ resolved, keep: 2 });
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.wouldRemove, [ids[1], ids[0]], 'silinecekler yeni→eski');
  assert.deepEqual(preview.kept, [ids[3], ids[2]]);
  assert.deepEqual(listSnapshots({ resolved }).map((s) => s.id), [...ids].reverse(), 'önizleme silmez');
  const human = [];
  assert.equal(cmdSnapshotPrune({ keep: '2', resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('Preview only — nothing was deleted'));
  assert.ok(human.join('\n').includes(ids[0]));
  const j = [];
  assert.equal(cmdSnapshotPrune({ keep: 2, apply: true, resolved, json: true, log: (...a) => j.push(a.join(' ')) }), 0);
  const applied = JSON.parse(j.join('\n'));
  assert.deepEqual(applied.removed, [ids[1], ids[0]]);
  assert.deepEqual(listSnapshots({ resolved }).map((s) => s.id), [ids[3], ids[2]]);
  assert.ok(!fs.existsSync(path.join(resolved.paths.snapshotsDir, ids[0])));
  const nothing = [];
  assert.equal(cmdSnapshotPrune({ keep: 5, resolved, log: (...a) => nothing.push(a.join(' ')) }), 0);
  assert.ok(nothing.join('\n').includes('Nothing to prune'));
  const errs = [];
  assert.equal(cmdSnapshotPrune({ keep: 'abc', resolved, errorLog: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.join('\n').includes('Invalid --keep value: abc'));
  assert.equal(cmdSnapshotPrune({ resolved, errorLog: () => {} }), 1, 'keep yok → 1');
  assert.deepEqual(pruneSnapshots({ resolved, keep: 1.5 }), { ok: false, error: 'invalid-keep', keep: 1.5 });
  assert.equal(pruneSnapshots({ resolved, keep: 0, apply: true }).kept.length, 0);
  assert.deepEqual(listSnapshots({ resolved }), []);
  assert.ok(home);
});
