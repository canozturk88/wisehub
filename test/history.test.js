'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, parseGitLog, parseHistoryLimit, resolveItemRef, getItemHistory,
  cmdRegistryHistory, createSnapshot, cmdLock,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-hist-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }

function gitRecord(commit, shortCommit, date, author, subject, refs, changes) {
  const header = [commit, shortCommit, date, author, subject, refs].join('\x1f');
  const lines = changes.map((parts) => parts.join('\t')).join('\n');
  return `\x1e${header}\n${lines}\n`;
}

function mkHub() {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha v1\nversion: 1.0.0\n---\n\nBody v1\n');
  writeJson(path.join(hub, 'setups', 'web.json'), {
    name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['node'], skills: ['alpha'], agents: [], mcp: [],
  });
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

test('parseGitLog: commit/ref/changes/rename/breaking işaretleri', () => {
  const stdout = gitRecord(
    'a'.repeat(40), 'aaaaaaa', '2026-12-22T10:00:00+00:00', 'Alice', 'feat!: drop old API',
    'HEAD -> main, tag: v2.0.0, origin/main',
    [['M', 'skills/alpha/SKILL.md'], ['R100', 'skills/alpha/old.md', 'skills/alpha/new.md']]
  ) + gitRecord(
    'b'.repeat(40), 'bbbbbbb', '2026-12-20T09:00:00+00:00', 'Bob', 'chore: cleanup',
    '',
    [['D', 'skills/alpha/legacy.md']]
  );
  const commits = parseGitLog(stdout);
  assert.equal(commits.length, 2);
  assert.equal(commits[0].commit, 'a'.repeat(40));
  assert.equal(commits[0].shortCommit, 'aaaaaaa');
  assert.equal(commits[0].author, 'Alice');
  assert.equal(commits[0].subject, 'feat!: drop old API');
  assert.deepEqual(commits[0].refs, ['HEAD -> main', 'tag: v2.0.0', 'origin/main']);
  assert.equal(commits[0].breaking, true);
  assert.deepEqual(commits[0].reasons, ['commit-marker']);
  assert.deepEqual(commits[0].changes, [
    { status: 'M', path: 'skills/alpha/SKILL.md' },
    { status: 'R100', path: 'skills/alpha/new.md', oldPath: 'skills/alpha/old.md' },
  ]);
  assert.equal(commits[1].breaking, true);
  assert.ok(commits[1].reasons.includes('item-deleted'));
  assert.equal(commits[1].refs.length, 0);
  assert.deepEqual(parseGitLog(''), []);
  assert.deepEqual(parseGitLog('bozuk satır'), []);
});

test('getItemHistory: snapshot + lock + Git + metadata, major sürüm ve deprecated uyarıları', () => {
  const { home, hub, resolved } = mkHub();
  const now1 = new Date('2026-12-20T10:00:00.000Z');
  const now2 = new Date('2026-12-21T10:00:00.000Z');
  const now = new Date('2026-12-22T10:00:00.000Z');
  const snap1 = createSnapshot({ resolved, label: 'v1', now: now1 });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha v2\nversion: 2.0.0\n---\n\nBody v2\n');
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: { 'skills/alpha': { owner: 'Platform', status: 'deprecated', replacement: 'skills/beta' } },
  });
  const snap2 = createSnapshot({ resolved, label: 'v2', now: now2 });
  assert.equal(cmdLock({ resolved, apply: true, json: true, log: () => {}, now }), 0);
  const gitStdout = gitRecord(
    '1'.repeat(40), '1111111', '2026-12-21T09:00:00+00:00', 'Alice', 'feat!: v2 breaking change',
    'HEAD -> main, tag: v2.0.0',
    [['M', 'skills/alpha/SKILL.md']]
  );
  const calls = [];
  const gitImpl = (args) => {
    calls.push(args);
    return { status: 0, stdout: gitStdout, stderr: '' };
  };

  const history = getItemHistory({ resolved, item: 'skills/alpha', limit: 5, gitImpl, now });
  assert.equal(history.ok, true);
  assert.equal(history.type, 'skills');
  assert.equal(history.name, 'alpha');
  assert.equal(history.item, 'skills/alpha');
  assert.equal(history.current.present, true);
  assert.equal(history.current.version, '2.0.0');
  assert.match(history.current.sha256, /^[0-9a-f]{64}$/);
  assert.equal(history.current.metadata.status, 'deprecated');
  assert.equal(history.current.metadata.owner, 'Platform');
  assert.equal(history.current.lockState, 'locked');
  assert.equal(history.lock.present, true);
  assert.equal(history.lock.valid, true);
  assert.equal(history.lock.entry.version, '2.0.0');
  assert.match(history.lock.entry.sha256, /^[0-9a-f]{64}$/);
  assert.equal(history.lock.state, 'locked');
  assert.deepEqual(history.snapshots.map((s) => s.id), [snap2.id, snap1.id]);
  assert.deepEqual(history.snapshots.map((s) => s.version), ['2.0.0', '1.0.0']);
  assert.deepEqual(history.snapshots.map((s) => s.label), ['v2', 'v1']);
  assert.notEqual(history.snapshots[0].sha256, history.snapshots[1].sha256);
  assert.equal(history.git.available, true);
  assert.equal(history.git.commits.length, 1);
  assert.equal(history.git.commits[0].breaking, true);
  assert.deepEqual(history.git.commits[0].reasons, ['commit-marker']);
  assert.deepEqual(history.git.commits[0].changes, [{ status: 'M', path: 'skills/alpha/SKILL.md' }]);
  assert.ok(history.versions.some((v) => v.source === 'snapshot' && v.version === '1.0.0'));
  assert.ok(history.versions.some((v) => v.source === 'snapshot' && v.version === '2.0.0'));
  assert.ok(history.versions.some((v) => v.source === 'lock' && v.version === '2.0.0'));
  assert.ok(history.versions.some((v) => v.source === 'current' && v.version === '2.0.0'));
  assert.ok(history.warnings.some((w) => w.code === 'major-version-change' && w.from === '1.0.0' && w.to === '2.0.0'));
  assert.ok(history.warnings.some((w) => w.code === 'item-deprecated' && w.replacement === 'skills/beta'));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('-C') && calls[0].includes(hub));
  assert.ok(calls[0].includes('log') && calls[0].includes('--name-status') && calls[0].includes('-n'));
  assert.equal(calls[0][calls[0].indexOf('-n') + 1], '5');
  assert.deepEqual(calls[0].slice(-2), ['--', 'skills/alpha']);

  // Bare ad çözümü + setup geçmişi (sürüm/lock yok)
  const setupHistory = getItemHistory({ resolved, item: 'web', gitImpl: () => ({ status: 0, stdout: '', stderr: '' }), now });
  assert.equal(setupHistory.ok, true);
  assert.equal(setupHistory.type, 'setups');
  assert.equal(setupHistory.name, 'web');
  assert.equal(setupHistory.current.version, null);
  assert.equal(setupHistory.current.lockState, null);
  assert.equal(setupHistory.lock.state, null);
  assert.deepEqual(setupHistory.snapshots.map((s) => s.version), [null, null]);
  assert.deepEqual(setupHistory.versions, []);
  assert.equal(setupHistory.git.available, true);
  assert.deepEqual(setupHistory.git.commits, []);

  // Git yoksa/başarısızsa geçmiş yine döner, stderr sızmaz
  const noGit = getItemHistory({ resolved, item: 'skills/alpha', gitImpl: () => ({ status: 128, stdout: '', stderr: 'fatal: secret-path-detail' }), now });
  assert.equal(noGit.ok, true);
  assert.equal(noGit.git.available, false);
  assert.equal(noGit.git.error, 'git-failed');
  assert.ok(!JSON.stringify(noGit).includes('secret-path-detail'));

  // İnsan ve JSON komut çıktısı
  const human = run(cmdRegistryHistory, { item: 'skills/alpha', resolved, gitImpl, now });
  assert.equal(human.code, 0, human.err);
  assert.ok(human.out.includes('History: skills/alpha'));
  assert.ok(human.out.includes('Known versions:'));
  assert.ok(human.out.includes('Git history (1 commit(s))'));
  assert.ok(human.out.includes('breaking'));
  assert.ok(human.out.includes('warning [major-version-change]'));
  assert.ok(human.out.includes('warning [item-deprecated]'));
  const jsonRun = run(cmdRegistryHistory, { item: 'skills/alpha', resolved, gitImpl, now, json: true });
  assert.equal(jsonRun.code, 0, jsonRun.err);
  const parsed = JSON.parse(jsonRun.out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.item, 'skills/alpha');
  assert.equal(parsed.limit, 20);
  const noGitHuman = run(cmdRegistryHistory, { item: 'skills/alpha', resolved, gitImpl: () => ({ status: 1, stdout: '', stderr: '' }), now });
  assert.equal(noGitHuman.code, 0);
  assert.ok(noGitHuman.out.includes('Git history unavailable'));
  assert.ok(home);
});

test('history: limit/ref doğrulama, ambiguous, not-found, bozuk limit', () => {
  const { home, hub, resolved } = mkHub();
  writeJson(path.join(hub, 'setups', 'alpha.json'), {
    name: 'alpha', description: 'Same name setup', recommendedBy: 'ali', tags: ['node'], skills: [], agents: [], mcp: [],
  });
  const emptyGit = () => ({ status: 0, stdout: '', stderr: '' });
  assert.equal(resolveItemRef(resolved, 'skill/alpha').type, 'skills');
  assert.equal(resolveItemRef(resolved, 'setups/alpha').type, 'setups');
  assert.equal(resolveItemRef(resolved, 'skills/alpha').name, 'alpha');
  assert.deepEqual(resolveItemRef(resolved, '../evil'), { ok: false, error: 'invalid-item' });
  assert.deepEqual(resolveItemRef(resolved, 'skills/../evil'), { ok: false, error: 'invalid-item' });
  const amb = resolveItemRef(resolved, 'alpha');
  assert.equal(amb.ok, false);
  assert.equal(amb.error, 'ambiguous');
  assert.deepEqual(amb.matches, ['skills/alpha', 'setups/alpha']);
  const ambCmd = run(cmdRegistryHistory, { item: 'alpha', resolved, gitImpl: emptyGit });
  assert.equal(ambCmd.code, 1);
  assert.ok(ambCmd.err.includes('ambiguous'));

  const missing = getItemHistory({ resolved, item: 'skills/ghost', gitImpl: emptyGit });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'not-found');
  assert.equal(run(cmdRegistryHistory, { item: 'skills/ghost', resolved, gitImpl: emptyGit }).code, 1);
  assert.equal(run(cmdRegistryHistory, { item: '../evil', resolved, gitImpl: emptyGit }).code, 1);

  assert.equal(parseHistoryLimit(undefined).value, 20);
  assert.equal(parseHistoryLimit('7').value, 7);
  assert.equal(parseHistoryLimit(7).value, 7);
  for (const bad of ['0', '101', 'abc', '', false]) assert.equal(parseHistoryLimit(bad).ok, false);
  const badLimit = run(cmdRegistryHistory, { item: 'skills/alpha', resolved, gitImpl: emptyGit, limit: '0' });
  assert.equal(badLimit.code, 1);
  assert.ok(badLimit.err.includes('--limit') || badLimit.err.includes('0'));
  assert.ok(home && hub);
});

test('getItemHistory: 50+ snapshot\'ta tarama sessizce kesilmez — snapshotsTruncated/scanned/total raporlanır', () => {
  const { home, hub, resolved } = mkHub();
  for (let i = 0; i < 52; i += 1) {
    createSnapshot({ resolved, label: i === 51 ? 'newest' : null, now: new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + i * 60000) });
  }
  const emptyGit = () => ({ status: 0, stdout: '', stderr: '' });
  const h = getItemHistory({ resolved, item: 'skills/alpha', gitImpl: emptyGit });
  assert.equal(h.ok, true);
  assert.equal(h.snapshotsTotal, 52);
  assert.equal(h.snapshotsScanned, 50);
  assert.equal(h.snapshotsTruncated, true);
  assert.equal(h.snapshots.length, 50, 'yalnız taranan 50');
  assert.equal(h.snapshots[0].label, 'newest', 'en yeni önce');
  const human = run(cmdRegistryHistory, { item: 'skills/alpha', resolved, gitImpl: emptyGit });
  assert.equal(human.code, 0);
  assert.ok(human.out.includes('2 more snapshot(s) exist; scanned the newest 50'), human.out);
  const few = mkHub();
  createSnapshot({ resolved: few.resolved, now: new Date('2026-12-20T10:00:00.000Z') });
  const h2 = getItemHistory({ resolved: few.resolved, item: 'skills/alpha', gitImpl: emptyGit });
  assert.equal(h2.snapshotsTruncated, false);
  assert.equal(h2.snapshotsScanned, 1);
  assert.equal(h2.snapshotsTotal, 1);
  assert.ok(!run(cmdRegistryHistory, { item: 'skills/alpha', resolved: few.resolved, gitImpl: emptyGit }).out.includes('more snapshot'));
  assert.ok(home && hub);
});
