'use strict';
// wisehub usage — yerel skill kullanım analizi testleri (sentetik oturum kayıtları, geçici HOME).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  collectSkillUsage, compareUsageWithHub, cmdUsage, normalizeSkillName, parseSinceDays,
} = require('../src/usage.js');
const { resolveConfig } = require('../src/config.js');

const FIX = path.join(__dirname, 'fixtures', 'usage');
const NOW = new Date('2026-12-26T12:00:00.000Z');
const OLD = new Date('2026-10-01T12:00:00.000Z');
const SINCE_30 = '2026-11-26T12:00:00.000Z';

function listFiles(dir) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** Geçici HOME: .claude/projects/{C--proj-x,C--proj-y/deep} altında sentetik oturumlar + .agents/skills hub'ı. */
function makeHome(t, { normalize = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-usage-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const projX = path.join(home, '.claude', 'projects', 'C--proj-x');
  const projY = path.join(home, '.claude', 'projects', 'C--proj-y', 'deep');
  fs.mkdirSync(projX, { recursive: true });
  fs.mkdirSync(projY, { recursive: true });
  fs.copyFileSync(path.join(FIX, 'sessions', 'sess-SECRET-ID-7f3a.jsonl'), path.join(projX, 'sess-SECRET-ID-7f3a.jsonl'));
  fs.copyFileSync(path.join(FIX, 'sessions', 'sess-SECRET-ID-9c2b.jsonl'), path.join(projX, 'sess-SECRET-ID-9c2b.jsonl'));
  fs.copyFileSync(path.join(FIX, 'sessions', 'nested-SECRET-ID-5d8e.jsonl'), path.join(projY, 'nested-SECRET-ID-5d8e.jsonl'));
  fs.writeFileSync(path.join(home, '.claude', 'projects', 'notes.md'), 'not a transcript SENTINEL_NOTES_QX83');
  if (normalize) {
    const projZ = path.join(home, '.claude', 'projects', 'C--proj-z');
    fs.mkdirSync(projZ, { recursive: true });
    fs.copyFileSync(path.join(FIX, 'sessions', 'normalize-SECRET-ID-3a1c.jsonl'), path.join(projZ, 'normalize-SECRET-ID-3a1c.jsonl'));
  }
  fs.cpSync(path.join(FIX, 'hub'), path.join(home, '.agents'), { recursive: true });
  for (const file of listFiles(home)) fs.utimesSync(file, NOW, NOW);
  return home;
}

function resolvedFor(home, lang = 'en') {
  return { config: { lang }, paths: { home, skillsDir: path.join(home, '.agents', 'skills') } };
}

function runCmd(opts) {
  const out = [];
  const errs = [];
  const code = cmdUsage({ now: NOW, log: (line) => out.push(String(line)), err: (line) => errs.push(String(line)), ...opts });
  return { code, out, err: errs.join('\n') };
}

function row(compare, name) {
  return compare.skills.find((r) => r.name === name);
}

/** Fixture'lardaki tüm benzersiz işaret dizileri (prompt, araç argümanı, sonuç, dosya yolu, oturum kimliği...). */
function sentinels() {
  const set = new Set(['SENTINEL', 'SECRET-ID']);
  for (const name of fs.readdirSync(path.join(FIX, 'sessions'))) {
    for (const m of fs.readFileSync(path.join(FIX, 'sessions', name), 'utf8').matchAll(/SENTINEL_[A-Z0-9_]+/g)) set.add(m[0]);
  }
  return [...set].sort();
}

test('collectSkillUsage: Skill/SlashCommand tool_use ve <command-name> kullanım, Read okuma, hash\'li oturum', (t) => {
  const home = makeHome(t);
  const usage = collectSkillUsage({ homeDir: home, sinceDays: 30, now: NOW });
  assert.equal(usage.ok, true);
  assert.equal(usage.sinceDays, 30);
  assert.equal(usage.since, SINCE_30);
  assert.equal(usage.generatedAt, NOW.toISOString());
  const claude = usage.harnesses.claude;
  assert.equal(claude.found, true);
  assert.equal(claude.files, 3, 'nested project dir is walked');
  assert.equal(claude.lines, 13);
  assert.equal(claude.skippedLines, 2, 'malformed line + non-object JSON line');
  assert.equal(claude.skippedFiles, 0);
  const sizes = [
    path.join(home, '.claude', 'projects', 'C--proj-x', 'sess-SECRET-ID-7f3a.jsonl'),
    path.join(home, '.claude', 'projects', 'C--proj-x', 'sess-SECRET-ID-9c2b.jsonl'),
    path.join(home, '.claude', 'projects', 'C--proj-y', 'deep', 'nested-SECRET-ID-5d8e.jsonl'),
  ].map((f) => fs.statSync(f).size);
  assert.equal(claude.bytes, sizes.reduce((a, b) => a + b, 0));
  assert.deepEqual(Object.keys(usage.skills), ['alpha', 'beta', 'delta', 'gamma']);
  // alpha: Skill tool_use (s1) + <command-name> string (s2) + timestamp'siz kayıt (mtime fallback) → 2 oturum
  assert.deepEqual(usage.skills.alpha, { uses: 3, reads: 1, lastUsedAt: NOW.toISOString(), sessions: 2 });
  // beta: SlashCommand input.command → kullanım; Read SKILL.md → okuma (kullanım değil)
  assert.deepEqual(usage.skills.beta, { uses: 1, reads: 1, lastUsedAt: '2026-12-22T08:00:02.000Z', sessions: 1 });
  // delta: küçük harf "skill" aracı + baştaki "/" atılır
  assert.deepEqual(usage.skills.delta, { uses: 1, reads: 0, lastUsedAt: '2026-12-23T09:00:00.000Z', sessions: 1 });
  // gamma: user text item içinde <command-name>/gamma</command-name>
  assert.deepEqual(usage.skills.gamma, { uses: 1, reads: 0, lastUsedAt: '2026-12-21T11:00:01.000Z', sessions: 1 });
  assert.deepEqual(usage.totals, { uses: 6, skillsUsed: 4 });
});

test('collectSkillUsage: pencere dışı kayıt/dosya yok sayılır; projects dizini yoksa found:false', (t) => {
  const home = makeHome(t);
  const oldFile = path.join(home, '.claude', 'projects', 'C--proj-x', 'old-SECRET-ID-0001.jsonl');
  fs.writeFileSync(oldFile, `${JSON.stringify({
    type: 'assistant', timestamp: '2026-12-24T00:00:00.000Z',
    message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'epsilon' } }] },
  })}\n`);
  fs.utimesSync(oldFile, OLD, OLD);
  const usage = collectSkillUsage({ homeDir: home, now: NOW });
  assert.equal(usage.harnesses.claude.files, 3, 'file modified before the window is ignored');
  assert.equal(usage.skills.epsilon, undefined);
  assert.equal(usage.skills.alpha.uses, 3, 'record dated before the window inside a scanned file is ignored');

  const narrow = collectSkillUsage({ homeDir: home, sinceDays: 3, now: NOW });
  assert.equal(narrow.since, '2026-12-23T12:00:00.000Z');
  assert.deepEqual(Object.keys(narrow.skills), ['alpha'], 'only the timestamp-less record (mtime fallback) is inside the 3-day window');
  assert.deepEqual(narrow.skills.alpha, { uses: 1, reads: 0, lastUsedAt: NOW.toISOString(), sessions: 1 });

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-usage-empty-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const none = collectSkillUsage({ homeDir: empty, now: NOW });
  assert.deepEqual(none.harnesses.claude, { found: false, files: 0, lines: 0, skippedLines: 0, skippedFiles: 0, bytes: 0 });
  assert.deepEqual(none.skills, {});
  assert.deepEqual(none.totals, { uses: 0, skillsUsed: 0 });
});

test('collectSkillUsage: büyük ve symlink dosyalar atlanır ve sayılır', (t) => {
  const home = makeHome(t);
  const projX = path.join(home, '.claude', 'projects', 'C--proj-x');
  fs.writeFileSync(path.join(projX, 'big-SECRET-ID-0002.jsonl'), `${JSON.stringify({
    type: 'assistant', timestamp: NOW.toISOString(),
    message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'epsilon' } }] },
  })}\n`);
  let symlinkOk = false;
  try {
    fs.symlinkSync(path.join(projX, 'sess-SECRET-ID-7f3a.jsonl'), path.join(projX, 'link-SECRET-ID-0003.jsonl'), 'file');
    symlinkOk = true;
  } catch {
    symlinkOk = false;
  }
  for (const file of listFiles(home)) fs.utimesSync(file, NOW, NOW);
  const usage = collectSkillUsage({ homeDir: home, now: NOW, maxFileBytes: 64 });
  assert.equal(usage.harnesses.claude.files, 0, 'every real file exceeds maxFileBytes');
  assert.equal(usage.harnesses.claude.skippedFiles, 4 + (symlinkOk ? 1 : 0));
  assert.deepEqual(usage.skills, {});
  if (!symlinkOk) t.diagnostic('symlink creation not permitted here; symlink skip path not exercised');
});

test('collectSkillUsage: skill adları normalleştirilir; Read dışı araçlar ve pencere dışı kayıtlar sayılmaz', (t) => {
  const home = makeHome(t, { normalize: true });
  const skills = collectSkillUsage({ homeDir: home, now: NOW }).skills;
  assert.deepEqual(Object.keys(skills), [...Object.keys(skills)].sort());
  assert.deepEqual(skills['foo_bar.baz'], { uses: 1, reads: 0, lastUsedAt: '2026-12-23T10:00:00.000Z', sessions: 1 });
  assert.equal(skills['upper-case'].uses, 1);
  assert.equal(skills['a'.repeat(64)].uses, 1, 'name truncated to 64 chars');
  assert.equal(skills.build.uses, 1, 'SlashCommand arguments stripped');
  assert.equal(skills.noslash.uses, 1);
  assert.equal(skills['old-skill'], undefined, 'record outside the window');
  assert.equal(skills['!!!'], undefined, 'drops to an empty name');
  assert.equal(Object.keys(skills).includes(''), false);
  assert.equal(skills.gamma.reads, 1, '.codex/skills/<name>/ path read (backslashes, uppercase)');
  assert.equal(skills.gamma.uses, 1);
  assert.equal(skills.alpha.reads, 1, 'Write tool is not a read');

  assert.equal(normalizeSkillName('  /Foo Bar  '), 'foo');
  assert.equal(normalizeSkillName('Name:Sub'), 'namesub');
  assert.equal(normalizeSkillName('x'.repeat(100)).length, 64);
  assert.equal(normalizeSkillName('///'), null);
  assert.equal(normalizeSkillName('   '), null);
  assert.equal(normalizeSkillName(42), null);
  assert.equal(normalizeSkillName(undefined), null);
});

test('collectSkillUsage: desteklenmeyen harness raporlanır, claude yine ayrıştırılır', (t) => {
  const home = makeHome(t);
  const usage = collectSkillUsage({ homeDir: home, harnesses: ['claude', 'opencode', 'Claude', ''], now: NOW });
  assert.deepEqual(Object.keys(usage.harnesses), ['claude', 'opencode'], 'dedup + case-insensitive + empty dropped');
  assert.deepEqual(usage.harnesses.opencode, { supported: false, reason: 'unsupported-harness' });
  assert.equal(usage.harnesses.claude.found, true);
  assert.equal(usage.totals.uses, 6);
  const onlyOther = collectSkillUsage({ homeDir: home, harnesses: 'opencode, cursor', now: NOW });
  assert.deepEqual(Object.keys(onlyOther.harnesses), ['opencode', 'cursor']);
  assert.deepEqual(onlyOther.skills, {});
  const fallback = collectSkillUsage({ homeDir: home, harnesses: [], now: NOW });
  assert.deepEqual(Object.keys(fallback.harnesses), ['claude'], 'empty list falls back to the default');
});

test('compareUsageWithHub: used / never-seen / unused-in-window durumları, mostUsed sıralaması, unused listesi', (t) => {
  const home = makeHome(t);
  const resolved = resolvedFor(home);
  const usage = collectSkillUsage({ homeDir: home, now: NOW });
  const cmp = compareUsageWithHub({ resolved, usage });
  assert.equal(cmp.ok, true);
  assert.deepEqual(cmp.skills.map((r) => r.name), ['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
  assert.deepEqual(row(cmp, 'alpha'), { name: 'alpha', uses: 3, reads: 1, lastUsedAt: NOW.toISOString(), status: 'used' });
  assert.deepEqual(row(cmp, 'epsilon'), { name: 'epsilon', uses: 0, reads: 0, lastUsedAt: null, status: 'never-seen' });
  assert.deepEqual(cmp.mostUsed.map((r) => [r.name, r.uses]), [['alpha', 3], ['beta', 1], ['delta', 1], ['gamma', 1]]);
  assert.deepEqual(cmp.unused, ['epsilon']);
  assert.deepEqual(cmp.summary, { total: 5, used: 4, unusedInWindow: 0, neverSeen: 1, unused: 1 });

  // lastUsedAt penceresinden eski → unused-in-window; yalnız okunan skill sinyal sayılır (used, uses=0)
  const stale = {
    ok: true,
    since: '2026-12-01T00:00:00.000Z',
    skills: {
      alpha: { uses: 2, reads: 0, lastUsedAt: '2026-11-15T00:00:00.000Z', sessions: 1 },
      beta: { uses: 0, reads: 2, lastUsedAt: null, sessions: 0 },
    },
  };
  const cmp2 = compareUsageWithHub({ resolved, usage: stale });
  assert.equal(row(cmp2, 'alpha').status, 'unused-in-window');
  assert.equal(row(cmp2, 'beta').status, 'used');
  assert.deepEqual(cmp2.mostUsed.map((r) => r.name), ['alpha']);
  assert.deepEqual(cmp2.unused, ['alpha', 'delta', 'epsilon', 'gamma']);
  assert.deepEqual(cmp2.summary, { total: 5, used: 1, unusedInWindow: 1, neverSeen: 3, unused: 4 });

  const missing = compareUsageWithHub({ resolved: resolvedFor(path.join(home, 'nope')), usage: undefined });
  assert.deepEqual(missing, { ok: true, skills: [], mostUsed: [], unused: [], summary: { total: 0, used: 0, unusedInWindow: 0, neverSeen: 0, unused: 0 } });
});

test('compareUsageWithHub: mostUsed en fazla 10 satır', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-usage-hub-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const skillsDir = path.join(home, 'skills');
  const skills = {};
  for (let i = 0; i < 12; i += 1) {
    const name = `s${String(i).padStart(2, '0')}`;
    fs.mkdirSync(path.join(skillsDir, name), { recursive: true });
    skills[name] = { uses: i + 1, reads: 0, lastUsedAt: NOW.toISOString(), sessions: 1 };
  }
  const cmp = compareUsageWithHub({ resolved: { config: { lang: 'en' }, paths: { skillsDir } }, usage: { ok: true, since: SINCE_30, skills } });
  assert.equal(cmp.skills.length, 12);
  assert.equal(cmp.mostUsed.length, 10);
  assert.deepEqual(cmp.mostUsed.map((r) => r.name), ['s11', 's10', 's09', 's08', 's07', 's06', 's05', 's04', 's03', 's02']);
  assert.deepEqual(cmp.unused, [], 'all 12 have at least one use');
  assert.deepEqual(cmp.summary, { total: 12, used: 12, unusedInWindow: 0, neverSeen: 0, unused: 0 });
});

test('cmdUsage: insan-okunur rapor (EN ve TR)', (t) => {
  const home = makeHome(t);
  const en = runCmd({ resolved: resolvedFor(home, 'en') });
  assert.equal(en.code, 0);
  assert.equal(en.err, '');
  const text = en.out.join('\n');
  assert.match(text, /^Skill usage — last 30 day\(s\) \(since 2026-11-26\)/);
  assert.match(text, /\n {2}claude: 3 session file\(s\) scanned, 13 line\(s\), 2 skipped line\(s\), 0 skipped file\(s\)/);
  assert.match(text, /\nMost used hub skills:\n {2}3 use\(s\)  alpha  \(last: 2026-12-26T12:00:00\.000Z\)\n {2}1 use\(s\)  beta/);
  assert.match(text, /\nUnused in window: 1 of 5 hub skill\(s\) \(1 never seen\)\n {2}epsilon\n/);
  assert.match(text, /\nPrivacy: local only; nothing leaves this machine\./);

  const tr = runCmd({ resolved: resolvedFor(home, 'tr') });
  assert.equal(tr.code, 0);
  const trText = tr.out.join('\n');
  assert.match(trText, /^Skill kullanımı — son 30 gün \(2026-11-26 tarihinden itibaren\)/);
  assert.match(trText, /\n {2}claude: 3 oturum dosyası tarandı, 13 satır, 2 satır atlandı, 0 dosya atlandı/);
  assert.match(trText, /\nEn çok kullanılan hub skill'leri:\n {2}3 kullanım  alpha/);
  assert.match(trText, /\nPencerede kullanılmayan: 5 hub skill içinden 1 \(1 hiç görülmedi\)\n {2}epsilon\n/);
  assert.match(trText, /\nGizlilik: yalnızca yerel; hiçbir şey bu makineden çıkmaz\./);
  assert.doesNotMatch(trText, /Most used|Unused in window|Privacy/);
});

test('cmdUsage: --json çıktısı, --harness ve gerçek resolveConfig ile', (t) => {
  const home = makeHome(t);
  const r = runCmd({ resolved: resolveConfig({ homeDir: home }), sinceDays: '30', json: true });
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  const out = JSON.parse(r.out.join('\n'));
  assert.deepEqual(Object.keys(out), ['ok', 'generatedAt', 'sinceDays', 'since', 'harnesses', 'skills', 'mostUsed', 'unused', 'summary']);
  assert.equal(out.ok, true);
  assert.equal(out.sinceDays, 30);
  assert.equal(out.since, SINCE_30);
  assert.equal(out.generatedAt, NOW.toISOString());
  assert.equal(out.harnesses.claude.found, true);
  assert.equal(out.harnesses.claude.files, 3);
  assert.deepEqual(out.skills.map((s) => s.name), ['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
  assert.deepEqual(out.skills[0], { name: 'alpha', uses: 3, reads: 1, lastUsedAt: NOW.toISOString(), status: 'used' });
  assert.deepEqual(out.mostUsed[0], out.skills[0]);
  assert.deepEqual(out.unused, ['epsilon']);
  assert.deepEqual(out.summary, { total: 5, used: 4, unusedInWindow: 0, neverSeen: 1, unused: 1 });

  const h = runCmd({ resolved: resolvedFor(home), harnesses: 'opencode, cursor' });
  assert.equal(h.code, 0);
  assert.match(h.out.join('\n'), /\n {2}opencode: not supported yet \(only claude\)\n {2}cursor: not supported yet \(only claude\)\n/);
  assert.doesNotMatch(h.out.join('\n'), /session file\(s\) scanned/);
  assert.match(h.out.join('\n'), /No hub skill usage recorded in the window\./);
  const hj = runCmd({ resolved: resolvedFor(home), harnesses: 'opencode', json: true });
  assert.deepEqual(JSON.parse(hj.out.join('\n')).harnesses, { opencode: { supported: false, reason: 'unsupported-harness' } });
});

test('cmdUsage: geçersiz --since → çıkış 2, yerelleştirilmiş hata, stdout boş', () => {
  const nowhere = path.join(os.tmpdir(), 'wsh-usage-nowhere-' + Date.now());
  for (const bad of ['abc', '0', '4000', '2.5', '', '-1', ' 30x', '3.0', null, {}, []]) {
    const r = runCmd({ resolved: resolvedFor(nowhere, 'en'), sinceDays: bad });
    assert.equal(r.code, 2, `sinceDays=${JSON.stringify(bad)}`);
    assert.deepEqual(r.out, []);
    assert.match(r.err, /^Invalid --since value: .* \(expected an integer between 1 and 3650 days\)\.$/);
  }
  const tr = runCmd({ resolved: resolvedFor(nowhere, 'tr'), sinceDays: 'x' });
  assert.equal(tr.code, 2);
  assert.match(tr.err, /^Geçersiz --since değeri: x \(1-3650 gün arası tam sayı bekleniyor\)\.$/);
  for (const good of [1, 3650, '7', ' 30 ']) {
    assert.equal(runCmd({ resolved: resolvedFor(nowhere, 'en'), sinceDays: good, json: true }).code, 0, String(good));
  }
  assert.equal(parseSinceDays('30'), 30);
  assert.equal(parseSinceDays(30), 30);
  assert.equal(parseSinceDays('3.0'), null);
  assert.equal(parseSinceDays(NaN), null);
});

test('cmdUsage: beklenmeyen hata → çıkış 1 ve usage.error', () => {
  const nowhere = path.join(os.tmpdir(), 'wsh-usage-nowhere-xyz');
  const en = runCmd({ resolved: resolvedFor(nowhere, 'en'), log: () => { throw new Error('boom'); } });
  assert.equal(en.code, 1);
  assert.deepEqual(en.out, []);
  assert.equal(en.err, 'Usage analysis failed: boom');
  const tr = runCmd({ resolved: resolvedFor(nowhere, 'tr'), log: () => { throw new Error('boom'); } });
  assert.equal(tr.code, 1);
  assert.equal(tr.err, 'Kullanım analizi başarısız: boom');
});

test('gizlilik: oturum metni, prompt, dosya yolu veya oturum kimliği hiçbir çıktıda (insan/JSON, EN/TR) yer almaz', (t) => {
  const home = makeHome(t, { normalize: true });
  const marks = sentinels();
  assert.ok(marks.length >= 12, 'fixture sentinels collected');
  const usage = collectSkillUsage({ homeDir: home, now: NOW });
  const compare = compareUsageWithHub({ resolved: resolvedFor(home), usage });
  const outputs = [JSON.stringify(usage), JSON.stringify(compare)];
  for (const lang of ['en', 'tr']) {
    for (const json of [false, true]) {
      const r = runCmd({ resolved: resolvedFor(home, lang), json, sinceDays: '30' });
      assert.equal(r.code, 0);
      outputs.push(r.out.join('\n'), r.err);
    }
  }
  const joined = outputs.join('\n');
  for (const mark of marks) assert.ok(!joined.includes(mark), `leaked sentinel: ${mark}`);
  for (const frag of ['please review this', 'toolu_01', '/home/u/', 'do the thing', '--all', 'not a transcript', 'C:/Users/u']) {
    assert.ok(!joined.includes(frag), `leaked fragment: ${frag}`);
  }
  // Tutulan her değer: normalize edilmiş ad, tam sayı veya ISO zaman damgası.
  for (const [name, entry] of Object.entries(usage.skills)) {
    assert.match(name, /^[a-z0-9._-]{1,64}$/);
    assert.ok(Number.isInteger(entry.uses) && Number.isInteger(entry.reads) && Number.isInteger(entry.sessions));
    assert.ok(entry.lastUsedAt === null || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.lastUsedAt));
    assert.deepEqual(Object.keys(entry), ['uses', 'reads', 'lastUsedAt', 'sessions']);
  }
});
