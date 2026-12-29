'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const sw = require('../src/safe-write.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-sw-')); }
const isWin = process.platform === 'win32';
const listFiles = (dir) => fs.readdirSync(dir).sort();

test('writeFileAtomic: yazar, üzerine yazar, geçici dosya bırakmaz', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'nested', 'config.json');
  sw.writeFileAtomic(file, 'one');
  assert.equal(fs.readFileSync(file, 'utf8'), 'one');
  sw.writeFileAtomic(file, 'two');
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(listFiles(path.dirname(file)), ['config.json']);
  rmTree(dir);
});

test('writeFileAtomic: hedef symlink ise reddeder (yazım symlink üzerinden gitmez)', (t) => {
  const dir = tmpdir();
  const real = path.join(dir, 'real.txt');
  const link = path.join(dir, 'link.txt');
  fs.writeFileSync(real, 'real');
  try {
    fs.symlinkSync(real, link, 'file');
  } catch {
    t.diagnostic('symlink oluşturulamadı; test atlanıyor');
    rmTree(dir);
    t.skip('symlink desteklenmiyor');
    return;
  }
  assert.throws(() => sw.writeFileAtomic(link, 'x'), /unsafe-file/);
  assert.equal(fs.readFileSync(real, 'utf8'), 'real');
  rmTree(dir);
});

test('writeFileAtomic: var olan dosyanın modu korunur', { skip: isWin }, () => {
  const dir = tmpdir();
  const file = path.join(dir, 'key.pem');
  fs.writeFileSync(file, 'a', { mode: 0o600 });
  sw.writeFileAtomic(file, 'b');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  rmTree(dir);
});

test('writeJsonAtomic: 2 boşluk girinti + satır sonu, atomik', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'state.json');
  sw.writeJsonAtomic(file, { b: 1, a: [1, 2] });
  assert.equal(fs.readFileSync(file, 'utf8'), `${JSON.stringify({ b: 1, a: [1, 2] }, null, 2)}\n`);
  rmTree(dir);
});

test('backupFile: ilk yedek eklisiz, farklı içerikte sayı ekli, aynı içerikte mevcut yedek kullanılır', () => {
  const dir = tmpdir();
  const original = path.join(dir, 'home', '.claude.json');
  const backupDir = path.join(dir, 'backup-2026-12-25');
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.writeFileSync(original, 'v1');
  const first = sw.backupFile(original, { backupDir, segments: ['mcp', 'claude', 'config.json'] });
  assert.equal(first.status, 'copied');
  assert.equal(first.backup, path.join(backupDir, 'mcp', 'claude', 'config.json'));
  // İkinci yedek: aynı gün, içerik değişti → sayı ekli yuva; ilk yedek korunur.
  fs.writeFileSync(original, 'v2');
  const second = sw.backupFile(original, { backupDir, segments: ['mcp', 'claude', 'config.json'] });
  assert.equal(second.status, 'copied');
  assert.equal(second.backup, path.join(backupDir, 'mcp', 'claude', 'config.1.json'));
  assert.equal(fs.readFileSync(first.backup, 'utf8'), 'v1');
  assert.equal(fs.readFileSync(second.backup, 'utf8'), 'v2');
  // Üçüncü yedek: içerik ilk yedekle aynı → yeniden kopyalanmaz.
  fs.writeFileSync(original, 'v1');
  const third = sw.backupFile(original, { backupDir, segments: ['mcp', 'claude', 'config.json'] });
  assert.equal(third.status, 'identical');
  assert.equal(third.backup, first.backup);
  // Olmayan dosya / symlink: kopyalanmaz.
  assert.equal(sw.backupFile(path.join(dir, 'nope'), { backupDir, segments: ['x'] }).status, 'missing');
  rmTree(dir);
});

test('backupTree: ikinci yedek sayı ekli klasöre gider, ilinci aynen kalır', () => {
  const dir = tmpdir();
  const skill = path.join(dir, 'skills', 'demo');
  const backupDir = path.join(dir, 'backup-2026-12-25');
  fs.mkdirSync(path.join(skill, 'references'), { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), 'one');
  const first = sw.backupTree(skill, { backupDir, segments: ['hub', 'demo'] });
  assert.equal(first.status, 'copied');
  fs.writeFileSync(path.join(skill, 'SKILL.md'), 'two');
  const second = sw.backupTree(skill, { backupDir, segments: ['hub', 'demo'] });
  assert.equal(second.backup, path.join(backupDir, 'hub', 'demo.1'));
  assert.equal(fs.readFileSync(path.join(first.backup, 'SKILL.md'), 'utf8'), 'one');
  assert.equal(fs.readFileSync(path.join(second.backup, 'SKILL.md'), 'utf8'), 'two');
  rmTree(dir);
});

test('appendJournal/readJournal: en yeni önce, kayıt alanları tam', () => {
  const dir = tmpdir();
  const backupDir = path.join(dir, 'backup-2026-12-25');
  const t0 = new Date('2026-12-25T10:00:00.000Z');
  const a = sw.appendJournal({ backupDir, command: 'setup install', entries: [{ original: '/o', backup: '/b' }], now: t0 });
  assert.equal(a.ok, true);
  const b = sw.appendJournal({
    backupDir, command: 'sync', entries: [], created: ['/created/skill'], now: new Date(t0.getTime() + 1000), extra: { setup: 'demo' },
  });
  assert.equal(b.ok, true);
  const read = sw.readJournal({ backupDir, limit: 10 });
  assert.equal(read.ok, true);
  assert.equal(read.entries.length, 2);
  assert.equal(read.entries[0].command, 'sync');
  assert.deepEqual(read.entries[0].created, ['/created/skill']);
  assert.equal(read.entries[0].setup, 'demo');
  assert.equal(read.entries[1].command, 'setup install');
  assert.equal(typeof read.entries[1].id, 'string');
  // Boş kayıt yazılmaz; klasör yoksa boş liste.
  assert.equal(sw.appendJournal({ backupDir, command: 'x', entries: [] }).ok, false);
  assert.deepEqual(sw.readJournal({ backupDir: path.join(dir, 'yok') }).entries, []);
  rmTree(dir);
});

test('appendJournal: kapasite dolunca günlüğü döndürür, okuma devam eder ve truncated bildirilir', () => {
  const dir = tmpdir();
  const backupDir = path.join(dir, 'backup-2026-12-25');
  const base = new Date('2026-12-25T10:00:00.000Z').getTime();
  let last = null;
  for (let i = 0; i < 5200; i += 1) {
    last = sw.appendJournal({
      backupDir, command: 'op', entries: [{ original: `/original/path/number/${i}`, backup: `/backup/path/number/${i}` }],
      now: new Date(base + i),
    });
  }
  assert.equal(last.ok, true);
  assert.ok(fs.existsSync(path.join(backupDir, 'journal.1.jsonl')), 'döndürülmüş günlük dosyası olmalı');
  const read = sw.readJournal({ backupDir, limit: 5 });
  assert.equal(read.entries.length, 5);
  assert.equal(read.truncated, true);
  assert.equal(read.entries[0].entries[0].original, '/original/path/number/5199');
  rmTree(dir);
});

test('undoEntry: dosyayı yedeğinden geri getirir, oluşturulanı kaldırır; önizleme yazmaz', () => {
  const dir = tmpdir();
  const backupDir = path.join(dir, 'backup-2026-12-25');
  const original = path.join(dir, 'home', 'config.json');
  const created = path.join(dir, 'home', 'new-skill');
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.writeFileSync(original, 'before');
  const backed = sw.backupFile(original, { backupDir, segments: ['hub', 'config.json'] });
  fs.writeFileSync(original, 'after');
  fs.mkdirSync(created, { recursive: true });
  fs.writeFileSync(path.join(created, 'SKILL.md'), 'new');
  const j = sw.appendJournal({
    backupDir, command: 'collection update', entries: [{ original, backup: backed.backup }], created: [created],
  });
  const entry = sw.readJournal({ backupDir }).entries[0];
  assert.equal(entry.id, j.id);
  // Önizleme: hiçbir şey değişmez.
  const preview = sw.undoEntry({ backupDir, entry, apply: false });
  assert.equal(preview.applied, false);
  assert.equal(preview.actions.map((a) => a.kind).sort().join(','), 'remove,restore');
  assert.equal(fs.readFileSync(original, 'utf8'), 'after');
  assert.ok(fs.existsSync(path.join(created, 'SKILL.md')));
  // Uygulama: dosya geri gelir, oluşturulan kaldırılır.
  const applied = sw.undoEntry({ backupDir, entry, apply: true });
  assert.equal(applied.ok, true);
  assert.equal(fs.readFileSync(original, 'utf8'), 'before');
  assert.equal(fs.existsSync(created), false);
  // Geri alma öncesi durum saklandı.
  assert.equal(fs.readFileSync(path.join(applied.stashRoot, 'config.json'), 'utf8'), 'after');
  rmTree(dir);
});

test('undoEntry: dizin yedeğini geri getirir; yedeği eksik kayıt hata olarak raporlanır', () => {
  const dir = tmpdir();
  const backupDir = path.join(dir, 'backup-2026-12-25');
  const skill = path.join(dir, 'skills', 'demo');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), 'before');
  const backed = sw.backupTree(skill, { backupDir, segments: ['collections', 'x', 'demo'] });
  rmTree(skill);
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'OTHER.md'), 'after');
  const j = sw.appendJournal({ backupDir, command: 'x', entries: [{ original: skill, backup: backed.backup }] });
  const entry = sw.readJournal({ backupDir }).entries[0];
  const res = sw.undoEntry({ backupDir, entry, apply: true });
  assert.equal(res.ok, true);
  assert.equal(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), 'before');
  assert.equal(fs.existsSync(path.join(skill, 'OTHER.md')), false);
  const missing = sw.undoEntry({
    backupDir, entry: { id: j.id, entries: [{ original: skill, backup: path.join(dir, 'gone') }], created: [] }, apply: true,
  });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.failed, [{ path: skill, error: 'backup-missing' }]);
  assert.equal(fs.existsSync(path.join(skill, 'SKILL.md')), true);
  rmTree(dir);
});

test('listBackupDirs/pruneBackups: yalnız kalıp uyan gerçek dizinler; önizleme silmez, apply eskiyi siler', () => {
  const home = tmpdir();
  const mk = (name) => fs.mkdirSync(path.join(home, name), { recursive: true });
  mk('wise-skill-hub-backup-2026-12-01');
  mk('wise-skill-hub-backup-2026-12-20');
  mk('wise-skill-hub-backup-2026-12-25');
  mk('wise-skill-hub-backup-not-a-date');
  mk('other-backup-2026-01-01');
  fs.writeFileSync(path.join(home, 'wise-skill-hub-backup-2026-12-02'), 'dosya, klasör değil');
  const now = new Date('2026-12-25T12:00:00.000Z');
  assert.deepEqual(
    sw.listBackupDirs({ homeDir: home }).map((d) => d.date),
    ['2026-12-01', '2026-12-20', '2026-12-25'],
  );
  const preview = sw.pruneBackups({ homeDir: home, keepDays: 14, now });
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.wouldRemove, [path.join(home, 'wise-skill-hub-backup-2026-12-01')]);
  assert.ok(fs.existsSync(path.join(home, 'wise-skill-hub-backup-2026-12-01')));
  const applied = sw.pruneBackups({ homeDir: home, keepDays: 14, apply: true, now });
  assert.equal(applied.applied, true);
  assert.equal(fs.existsSync(path.join(home, 'wise-skill-hub-backup-2026-12-01')), false);
  assert.ok(fs.existsSync(path.join(home, 'wise-skill-hub-backup-2026-12-20')));
  assert.ok(fs.existsSync(path.join(home, 'wise-skill-hub-backup-not-a-date')));
  assert.ok(fs.existsSync(path.join(home, 'other-backup-2026-01-01')));
  assert.equal(fs.existsSync(path.join(home, 'wise-skill-hub-backup-2026-12-02')), true);
  rmTree(home);
});

test('removeTree: siler; geçici EBUSY/ENOTEMPTY hatalarında yeniden dener; kalıcı hatada hemen fırlatır; süre dolunca orijinal hata', () => {
  const dir = tmpdir();
  const tree = path.join(dir, 'a', 'b');
  fs.mkdirSync(tree, { recursive: true });
  fs.writeFileSync(path.join(tree, 'f.txt'), 'x');
  assert.equal(sw.removeTree(tree), undefined);
  assert.equal(fs.existsSync(tree), false);
  assert.equal(sw.removeTree(path.join(dir, 'yok')), undefined, 'olmayan hedef force ile sessizce geçer');
  const orig = fs.rmSync;
  try {
    // İlk iki çağrı EBUSY verir, üçüncüsü gerçekten siler.
    let calls = 0;
    fs.rmSync = (p, o) => { calls += 1; if (calls <= 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return orig.call(fs, p, o); };
    fs.mkdirSync(tree, { recursive: true });
    sw.removeTree(tree, { baseDelayMs: 1 });
    assert.equal(calls, 3);
    assert.equal(fs.existsSync(tree), false);
    // Kalıcı hata: yeniden deneme yok.
    calls = 0;
    fs.rmSync = () => { calls += 1; throw Object.assign(new Error('nope'), { code: 'EACCES' }); };
    assert.throws(() => sw.removeTree(path.join(dir, 'z'), { baseDelayMs: 1 }), /nope/);
    assert.equal(calls, 1, 'kalıcı hata bir denemede fırlatılır');
    // Sürekli geçici hata: retries + 1 denemeden sonra orijinal hata.
    calls = 0;
    fs.rmSync = () => { calls += 1; throw Object.assign(new Error('still busy'), { code: 'ENOTEMPTY' }); };
    assert.throws(() => sw.removeTree(path.join(dir, 'z'), { retries: 3, baseDelayMs: 1 }), (e) => e.code === 'ENOTEMPTY');
    assert.equal(calls, 4);
  } finally {
    fs.rmSync = orig;
  }
  rmTree(dir);
});

// --- ASCII dışı yollar (Türkçe kullanıcı adı: Çağla, Şehir, …) ---
// fs.cpSync'in `filter`'sız C++ hızlı yolu Node 22+ Windows'ta ASCII dışı hedefi BOZUK adlı başka bir klasöre
// kopyalıyor ve hata vermiyor; copyTree bu durumda JS yolunu kullanır.
const USER = '\u00c7a\u011fla \u015eehir'; // "Çağla Şehir" (kaçışlı: kaynak kodu kodlamasına bağlı değil)
const nfc = (s) => s.normalize('NFC');

test('copyTree: ASCII dışı hedefte kopya tam beklenen yerde; üst klasörde bozuk adlı kardeş oluşmaz', () => {
  const root = tmpdir();
  const src = path.join(root, 'src', 'skill');
  fs.mkdirSync(path.join(src, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(src, 'SKILL.md'), 'i\u00e7erik');
  fs.writeFileSync(path.join(src, 'refs', 'a.md'), 'a');
  const user = path.join(root, USER);
  for (const dest of [path.join(user, 'hub', 'skill'), path.join(user, 'yedek-2026-12-28', 'hub', 'skill')]) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    sw.copyTree(src, dest);
    assert.equal(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8'), 'i\u00e7erik');
    assert.equal(fs.readFileSync(path.join(dest, 'refs', 'a.md'), 'utf8'), 'a');
  }
  // Var olan hedefin üzerine kopya da aynı yerde kalır (içerik güncellenir).
  fs.writeFileSync(path.join(src, 'refs', 'a.md'), 'a2');
  sw.copyTree(src, path.join(user, 'hub', 'skill'));
  assert.equal(fs.readFileSync(path.join(user, 'hub', 'skill', 'refs', 'a.md'), 'utf8'), 'a2');
  // Aynı ağacın ASCII hedefe (C++ hızlı yol) ve ASCII dışı hedefe (saf JS) kopyası aynı dosyaları/içeriği verir.
  const asciiDest = path.join(root, 'ascii-copy', 'skill');
  const plainDest = path.join(user, 'js-copy', 'skill');
  fs.cpSync(src, asciiDest, { recursive: true });
  sw.copyTree(src, plainDest);
  const list = (dir, base = '') => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? list(path.join(dir, e.name), `${base}${e.name}/`) : [base + e.name])).sort();
  assert.deepEqual(list(plainDest), list(asciiDest));
  for (const rel of list(asciiDest)) {
    assert.equal(fs.readFileSync(path.join(plainDest, rel), 'utf8'), fs.readFileSync(path.join(asciiDest, rel), 'utf8'), rel);
  }
  assert.deepEqual(fs.readdirSync(root).map(nfc).sort(), ['ascii-copy', 'src', USER].sort(), 'bozuk adlı kardeş klasör oluşmamalı');
  assert.deepEqual(fs.readdirSync(user).map(nfc).sort(), ['hub', 'js-copy', 'yedek-2026-12-28'].sort());
  rmTree(root);
});

test('copyTree: ASCII dışı hedefte ağaçtaki link hızlı yoldaki gibi işlenir (Windows: içerik kopyalanır, POSIX: link kurulur)', (t) => {
  const root = tmpdir();
  const tree = path.join(root, 'tree');
  fs.mkdirSync(path.join(tree, 'a'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'a', 'f.txt'), 'f');
  const target = path.join(root, 'target');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 't.txt'), 't');
  try {
    fs.symlinkSync(target, path.join(tree, 'lnk'), isWin ? 'junction' : 'dir');
  } catch {
    rmTree(root);
    t.skip('symlink oluşturulamadı');
    return;
  }
  const dest = path.join(root, USER, 'copy');
  sw.copyTree(tree, dest);
  assert.equal(fs.readFileSync(path.join(dest, 'a', 'f.txt'), 'utf8'), 'f');
  if (isWin) {
    assert.ok(fs.lstatSync(path.join(dest, 'lnk')).isDirectory(), 'Windows: hızlı yol gibi içerik kopyalanır');
    assert.equal(fs.readFileSync(path.join(dest, 'lnk', 't.txt'), 'utf8'), 't');
  } else {
    assert.ok(fs.lstatSync(path.join(dest, 'lnk')).isSymbolicLink(), 'POSIX: link olarak kurulur');
    assert.equal(fs.readFileSync(path.join(dest, 'lnk', 't.txt'), 'utf8'), 't');
  }
  rmTree(root);
});

test('backupTree + undoEntry: ASCII dışı yedek klasöründe yedek gerçek yerdedir ve geri alınır', () => {
  const root = tmpdir();
  const user = path.join(root, USER);
  const skill = path.join(user, 'hub', 'skills', 'x');
  fs.mkdirSync(path.join(skill, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), 'orijinal');
  fs.writeFileSync(path.join(skill, 'refs', 'a.md'), 'a');
  const backupDir = path.join(user, 'wise-skill-hub-backup-2026-12-28');

  const b = sw.backupTree(skill, { backupDir, segments: ['hub', 'x'] });
  assert.equal(b.status, 'copied');
  assert.equal(path.dirname(b.backup), path.join(backupDir, 'hub'));
  assert.equal(fs.readFileSync(path.join(b.backup, 'SKILL.md'), 'utf8'), 'orijinal', 'yedek rapor edilen yerde olmalı');
  assert.equal(fs.readFileSync(path.join(b.backup, 'refs', 'a.md'), 'utf8'), 'a');

  fs.writeFileSync(path.join(skill, 'SKILL.md'), 'de\u011fi\u015fti');
  sw.appendJournal({ backupDir, command: 'test', entries: [{ original: skill, backup: b.backup }] });
  const entry = sw.readJournal({ backupDir }).entries[0];
  const undo = sw.undoEntry({ backupDir, entry, apply: true });
  assert.equal(undo.ok, true);
  assert.equal(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), 'orijinal');
  assert.deepEqual(fs.readdirSync(user).map(nfc).sort(), ['hub', 'wise-skill-hub-backup-2026-12-28'].sort());
  rmTree(root);
});
