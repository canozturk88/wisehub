'use strict';
// skill install (1.22): paketle gelen `wisehub` agent skill'inin hub'a kurulması — plan/uygula/CLI, yedek + geri alma,
// güvenlik (link hedef, gizli dosya/symlink), notlar, iki dil; artı paketle gelen skill'in kalite güvencesi
// (komut kapsamı, wisehub'ın kendi doctor/eval işaretleri).
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('node:child_process');

const config = require('../src/config.js');
const skillInstall = require('../src/skill-install.js');
const sw = require('../src/safe-write.js');
const doctor = require('../src/doctor.js');
const evalMod = require('../src/eval.js');
const { CLI_SPEC } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wisehub.js');
const BUNDLED = path.join(ROOT, 'skill', 'wisehub');
const NAME = 'wisehub';
const BUNDLED_FILES = ['SKILL.md', 'SKILL.tr.md', 'reference.md', 'reference.tr.md'];
const LC = { en: 'en_US.UTF-8', tr: 'tr_TR.UTF-8' };

function collector() {
  const out = [];
  return { out, log: (m) => out.push(String(m)), text: () => out.join('\n') };
}

function tempDir(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

// Geçici HOME + hub (<home>/hub/skills) + kullanıcı config'i (diske yazılır: CLI alt süreci de aynı hub'ı görsün);
// claude harness'i isteğe bağlı etkin.
function makeHome({ lang = 'en', claude = true, extra = {} } = {}) {
  const home = tempDir('wsh-skillinst-');
  const hub = path.join(home, 'hub');
  fs.mkdirSync(path.join(hub, 'skills'), { recursive: true });
  if (claude) fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const userConfig = { version: 1, hub: { root: hub }, lang, harnesses: claude ? { claude: { enabled: true } } : {}, ...extra };
  const userConfigPath = path.join(home, '.wise-skill-hub', 'config.json');
  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  fs.writeFileSync(userConfigPath, JSON.stringify(userConfig, null, 2));
  const resolved = config.resolveConfigFromUser({ homeDir: home, userConfig, userConfigPath });
  return { home, hub, resolved, env: { ...process.env, HOME: home, USERPROFILE: home, LC_ALL: LC[lang] } };
}

// Sahte "paketle gelen skill": dört dosya + bir gizli ad + bir symlink (ikisi de kopyalanmamalı).
const FILES = {
  'SKILL.md': '---\nname: wisehub\ndescription: Demo bundled agent skill for the skill install tests\n---\n\n# wisehub\n\nBody text.\n',
  'SKILL.tr.md': '---\nname: wisehub\ndescription: Demo\n---\n\n# wisehub\n',
  'reference.md': '# reference\n',
  'reference.tr.md': '# referans\n',
};

function makeSource() {
  const dir = tempDir('wsh-skillinst-src-');
  for (const [rel, text] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, rel), text);
  fs.writeFileSync(path.join(dir, '.DS_Store'), 'junk');
  const outside = tempDir('wsh-skillinst-out-');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  fs.symlinkSync(outside, path.join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  return { dir, outside };
}

// Bir link'in (junction/symlink) kendisini kaldırır; gösterdiği klasöre dokunmaz.
function removeLink(link) {
  const st = fs.lstatSync(link);
  if (!st.isSymbolicLink()) throw new Error(`not a link: ${link}`);
  if (process.platform === 'win32') fs.rmdirSync(link);
  else fs.unlinkSync(link);
}

const junctionType = process.platform === 'win32' ? 'junction' : 'dir';
const t0 = new Date('2026-12-28T10:00:00.000Z');
const t1 = new Date('2026-12-28T10:05:00.000Z');

// --- plan / apply ---

test('skill install — plan: hedef yokken install; gizli adlar ve symlinkler dosya listesine girmez', (t) => {
  const { home, resolved } = makeHome();
  const src = makeSource();
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); });

  const plan = skillInstall.planSkillInstall({ resolved, sourceDir: src.dir });
  assert.equal(plan.ok, true);
  assert.equal(plan.action, 'install');
  assert.equal(plan.name, NAME);
  assert.equal(plan.source, src.dir);
  assert.equal(plan.target, path.join(resolved.paths.skillsDir, NAME));
  assert.deepEqual(plan.files, [...BUNDLED_FILES]);
  assert.ok(!fs.existsSync(plan.target), 'plan yazar değil');
});

test('skill install — apply: install birebir kopyalar, günlüğe "created" düşer; ikinci seferde unchanged ve yazma yok', (t) => {
  const { home, resolved } = makeHome();
  const src = makeSource();
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); });

  const plan = skillInstall.planSkillInstall({ resolved, sourceDir: src.dir });
  const res = skillInstall.applySkillInstall(plan, { resolved, now: t0 });
  assert.equal(res.ok, true);
  assert.equal(res.backup, null);
  assert.equal(typeof res.journalId, 'string');

  for (const [rel, text] of Object.entries(FILES)) {
    assert.equal(fs.readFileSync(path.join(plan.target, rel), 'utf8'), text, rel);
  }
  assert.deepEqual(fs.readdirSync(plan.target).sort(), [...BUNDLED_FILES].sort(), 'gizli ad ve symlink kopyalanmaz');
  assert.deepEqual(fs.readdirSync(resolved.paths.skillsDir).sort(), [NAME], 'staging klasörü kalmaz');

  const journal = sw.readJournal({ backupDir: resolved.paths.backupDir });
  const entry = journal.entries.find((e) => e.id === res.journalId);
  assert.ok(entry, 'günlük kaydı var');
  assert.equal(entry.command, 'skill install');
  assert.deepEqual(entry.created, [plan.target]);
  assert.deepEqual(entry.entries, []);
  assert.equal(entry.skill, NAME);
  assert.equal(entry.action, 'install');

  const again = skillInstall.planSkillInstall({ resolved, sourceDir: src.dir });
  assert.equal(again.action, 'unchanged');
  assert.deepEqual([again.added, again.changed, again.removed], [[], [], []]);
  const res2 = skillInstall.applySkillInstall(again, { resolved, now: t1 });
  assert.deepEqual(res2, { ok: true, backup: null, journalId: null });
  assert.equal(sw.readJournal({ backupDir: resolved.paths.backupDir }).entries.length, 1, 'unchanged yeni günlük yazmaz');
});

test('skill install — update: farklı kopya önce yedeklenir, fark dosya bazında raporlanır, backup undo geri getirir', (t) => {
  const { home, resolved } = makeHome();
  const src = makeSource();
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); });
  const target = path.join(resolved.paths.skillsDir, NAME);

  skillInstall.applySkillInstall(skillInstall.planSkillInstall({ resolved, sourceDir: src.dir }), { resolved, now: t0 });
  // Kullanının kopyası: bir dosya değişmiş, bir dosya eklenmiş.
  fs.appendFileSync(path.join(target, 'SKILL.tr.md'), 'local edit\n');
  fs.writeFileSync(path.join(target, 'notes.txt'), 'mine');
  fs.writeFileSync(path.join(target, '.DS_Store'), 'junk'); // gizli dosya fark sayılmaz

  const plan = skillInstall.planSkillInstall({ resolved, sourceDir: src.dir });
  assert.equal(plan.action, 'update');
  assert.deepEqual(plan.changed, ['SKILL.tr.md']);
  assert.deepEqual(plan.added, []);
  assert.deepEqual(plan.removed, ['notes.txt']);

  const res = skillInstall.applySkillInstall(plan, { resolved, now: t1 });
  assert.equal(res.ok, true);
  assert.ok(res.backup, 'eski kopya yedeklendi');
  assert.match(fs.readFileSync(path.join(res.backup, 'SKILL.tr.md'), 'utf8'), /local edit/);
  assert.equal(fs.readFileSync(path.join(res.backup, 'notes.txt'), 'utf8'), 'mine');
  assert.equal(fs.readFileSync(path.join(target, 'SKILL.tr.md'), 'utf8'), FILES['SKILL.tr.md']);
  assert.ok(!fs.existsSync(path.join(target, 'notes.txt')), 'kaynakta olmayan dosya kaldırılır (yedeği var)');

  const entry = sw.readJournal({ backupDir: resolved.paths.backupDir }).entries.find((e) => e.id === res.journalId);
  assert.deepEqual(entry.entries, [{ original: target, backup: res.backup }]);
  assert.deepEqual(entry.created, []);
  assert.equal(entry.action, 'update');

  const undo = sw.undoEntry({ backupDir: resolved.paths.backupDir, entry, apply: true });
  assert.equal(undo.ok, true);
  assert.match(fs.readFileSync(path.join(target, 'SKILL.tr.md'), 'utf8'), /local edit/);
  assert.equal(fs.readFileSync(path.join(target, 'notes.txt'), 'utf8'), 'mine');
});

// --- güvenlik ---

test('skill install — güvenlik: hedef link ya da dosya ise unsafe-target; apply üzerinden yazmaz', (t) => {
  const { home, resolved } = makeHome();
  const src = makeSource();
  const real = tempDir('wsh-skillinst-real-');
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); rmTree(real); });
  const target = path.join(resolved.paths.skillsDir, NAME);
  fs.writeFileSync(path.join(real, 'keep.txt'), 'keep');

  fs.symlinkSync(real, target, junctionType);
  let plan = skillInstall.planSkillInstall({ resolved, sourceDir: src.dir });
  assert.deepEqual([plan.ok, plan.error], [false, 'unsafe-target']);
  let res = skillInstall.applySkillInstall(plan, { resolved });
  assert.deepEqual([res.ok, res.error], [false, 'unsafe-target']);
  assert.deepEqual(fs.readdirSync(real), ['keep.txt'], 'linkin gösterdiği klasöre yazılmadı');

  removeLink(target);
  fs.writeFileSync(target, 'not a folder');
  plan = skillInstall.planSkillInstall({ resolved, sourceDir: src.dir });
  assert.deepEqual([plan.ok, plan.error], [false, 'unsafe-target']);
  res = skillInstall.applySkillInstall(plan, { resolved });
  assert.deepEqual([res.ok, res.error], [false, 'unsafe-target']);
  assert.equal(fs.readFileSync(target, 'utf8'), 'not a folder');
});

test('skill install — not-bundled: kaynak yok ya da SKILL.md yoksa plan reddedilir', (t) => {
  const { home, resolved } = makeHome();
  const empty = tempDir('wsh-skillinst-empty-');
  t.after(() => { rmTree(home); rmTree(empty); });

  for (const sourceDir of [path.join(empty, 'nope'), empty]) {
    const plan = skillInstall.planSkillInstall({ resolved, sourceDir });
    assert.deepEqual([plan.ok, plan.error], [false, 'not-bundled']);
    assert.deepEqual(plan.files, []);
    const res = skillInstall.applySkillInstall(plan, { resolved });
    assert.deepEqual([res.ok, res.error], [false, 'not-bundled']);
  }
  assert.equal(skillInstall.planSkillInstall({ resolved, sourceDir: null }).error, 'not-bundled');
  assert.ok(!fs.existsSync(path.join(resolved.paths.skillsDir, NAME)));
});

// --- komut ---

test('skill install — komut: önizleme yazar değil ve sync çalıştırmaz; --apply kurar ve sync eder; unchanged da sync eder (EN)', (t) => {
  const { home, resolved } = makeHome();
  const src = makeSource();
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); });
  const target = path.join(resolved.paths.skillsDir, NAME);
  let syncCalls = 0;
  const syncImpl = () => { syncCalls += 1; return 0; };

  const out = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, log: out.log, syncImpl }), 0);
  assert.equal(syncCalls, 0);
  assert.ok(!fs.existsSync(target));
  const text = out.text();
  assert.match(text, /^wisehub skill install — the agent skill that ships with wisehub \d+\.\d+\.\d+$/m);
  assert.match(text, /source: .*\(SKILL\.md, SKILL\.tr\.md, reference\.md, reference\.tr\.md\)$/m);
  assert.match(text, /action: install — the skill is not in the hub yet$/m);
  assert.match(text, /then:\s+wisehub sync links it into: claude$/m);
  assert.match(text, /Preview only — nothing was written\. Apply with: wisehub skill install --apply$/);
  assert.ok(!text.includes(path.join(home, 'hub')), 'home altındaki yollar ~ ile kısaltılır');
  assert.match(text, /target: ~[\\/]hub[\\/]skills[\\/]wisehub$/m);

  const out2 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, log: out2.log, syncImpl }), 0);
  assert.equal(syncCalls, 1);
  assert.ok(fs.existsSync(path.join(target, 'SKILL.md')));
  assert.match(out2.text(), /✓ installed → ~[\\/]hub[\\/]skills[\\/]wisehub$/m);
  assert.match(out2.text(), /wisehub skill install: done — the skill is in the hub\./);

  const out3 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, log: out3.log, syncImpl }), 0);
  assert.equal(syncCalls, 2, 'unchanged + --apply yine sync eder (kurulu ve linkli olmayı garanti eder)');
  assert.match(out3.text(), /= unchanged → /);
});

test('skill install — komut: Türkçe çıktı', (t) => {
  const { home, resolved } = makeHome({ lang: 'tr' });
  const src = makeSource();
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); });

  const out = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, log: out.log, syncImpl: () => 0 }), 0);
  assert.match(out.text(), /eylem:  kur — bu skill henüz hub'da yok$/m);
  assert.match(out.text(), /sonra:  wisehub sync bunu şu araçlara linkler: claude$/m);
  assert.match(out.text(), /Yalnızca önizleme — hiçbir şey yazılmadı\. Uygulamak için: wisehub skill install --apply$/);

  const out2 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, log: out2.log, syncImpl: () => 0 }), 0);
  assert.match(out2.text(), /✓ kuruldu → /);
  assert.match(out2.text(), /wisehub skill install: tamam — skill hub'da\./);
});

test('skill install — notlar: korunan ad, etkin skill seti, kilit dosyası, etkin araç yok', (t) => {
  const homes = [];
  t.after(() => homes.forEach((h) => rmTree(h)));
  const run = (opts, extra) => {
    const h = makeHome({ extra, ...opts });
    homes.push(h.home);
    const out = collector();
    const code = skillInstall.cmdSkillInstall({ resolved: h.resolved, json: true, log: out.log, syncImpl: () => 0, ...opts.cmd });
    return { ...h, code, json: JSON.parse(out.text()) };
  };

  const set = run({}, { sets: { backend: { skills: ['demo-*'] } }, activeSet: 'backend' });
  assert.deepEqual([set.json.notes, set.json.skillSet], [['skill-set'], 'backend']);
  assert.equal(skillInstall.installContext({ resolved: set.resolved }).blockers.join(), 'skill-set');

  const prot = run({}, { protected: ['wisehub'] });
  assert.deepEqual(prot.json.notes, ['protected']);

  const plain = run({});
  assert.deepEqual(plain.json.notes, []);
  fs.writeFileSync(plain.resolved.paths.hubLockFile, '{}');
  assert.deepEqual(skillInstall.installContext({ resolved: plain.resolved }).locked, true);

  const none = run({ claude: false }, {});
  assert.deepEqual(none.json.harnesses, []);
  const human = collector();
  skillInstall.cmdSkillInstall({ resolved: none.resolved, log: human.log, syncImpl: () => 0 });
  assert.match(human.text(), /no tool is enabled yet \(see wisehub harnesses\)/);
});

test('skill install — komut --json: tek JSON; sync özeti (linkedTo), sync hatası → çıkış 1; hata JSON\'u stderr\'e', (t) => {
  const { home, resolved } = makeHome();
  const src = makeSource();
  t.after(() => { rmTree(home); rmTree(src.dir); rmTree(src.outside); });
  const target = path.join(resolved.paths.skillsDir, NAME);

  const out = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, json: true, log: out.log, syncImpl: () => 0 }), 0);
  const j = JSON.parse(out.text());
  assert.equal(j.ok, true);
  assert.equal(j.applied, false);
  assert.equal(j.action, 'install');
  assert.equal(j.name, NAME);
  assert.equal(typeof j.bundledVersion, 'string');
  assert.equal(j.source, src.dir);
  assert.equal(j.target, target);
  assert.deepEqual(j.files, [...BUNDLED_FILES]);
  assert.deepEqual(j.harnesses, ['claude']);
  assert.equal(j.sync, null);

  const okSync = (r, { log }) => {
    log(JSON.stringify({ counts: { link: 1 }, failed: [], done: [{ kind: 'link', agent: 'claude', name: NAME }] }));
    return 0;
  };
  const out2 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, json: true, log: out2.log, syncImpl: okSync }), 0);
  const j2 = JSON.parse(out2.text());
  assert.equal(j2.applied, true);
  assert.equal(typeof j2.journalId, 'string');
  assert.deepEqual(j2.sync, { code: 0, counts: { link: 1 }, failed: [], linkedTo: ['claude'] });

  // sync başarısız: skill hub'da kalır, çıkış 1, özette başarısız aksiyon.
  const badSync = (r, { log }) => {
    log(JSON.stringify({ counts: {}, failed: [{ kind: 'link', agent: 'claude', name: NAME, error: 'boom' }], done: [] }));
    return 1;
  };
  const out3 = collector();
  const err3 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, json: true, log: out3.log, errorLog: err3.log, syncImpl: badSync }), 1);
  const j3 = JSON.parse(out3.text());
  assert.equal(j3.applied, true);
  assert.equal(j3.sync.code, 1);
  assert.deepEqual(j3.sync.failed, [{ kind: 'link', agent: 'claude', name: NAME }]);
  assert.deepEqual(j3.sync.linkedTo, []);

  // sync okunamayan çıktı: özet yalnız kodu taşır.
  const out4 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, json: true, log: out4.log, syncImpl: (r, { log }) => { log('not json'); return 1; } }), 1);
  assert.deepEqual(JSON.parse(out4.text()).sync, { code: 1, counts: {}, failed: [], linkedTo: [] });

  // Hata: stdout'ta JSON yok, stderr'de JSON, çıkış 1.
  fs.rmSync(target, { recursive: true, force: true });
  fs.writeFileSync(target, 'x');
  const out5 = collector();
  const err5 = collector();
  assert.equal(skillInstall.cmdSkillInstall({ resolved, sourceDir: src.dir, apply: true, json: true, log: out5.log, errorLog: err5.log, syncImpl: () => 0 }), 1);
  assert.equal(out5.out.length, 0);
  assert.deepEqual(JSON.parse(err5.text()), { ok: false, error: 'unsafe-target', name: NAME, source: src.dir, target });
});

// --- CLI (hermetik: geçici HOME + sabit locale) ---

function run(env, ...args) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: ROOT });
}

test('skill install — CLI: --help, kullanım hatası, bilinmeyen bayrak, önizleme, --apply (link oluşur), --apply --json', (t) => {
  const { home, resolved, env } = makeHome();
  t.after(() => rmTree(home));
  const target = path.join(resolved.paths.skillsDir, NAME);
  const link = path.join(home, '.claude', 'skills', NAME);

  assert.deepEqual(CLI_SPEC.findEntry(['skill', 'install']).booleanFlags, ['apply', 'json']);
  assert.equal(CLI_SPEC.findEntry(['skill', 'install']).usage.en.split(/\s{2,}/)[0], 'skill install [--apply] [--json]');

  const help = run(env, 'skill', '--help');
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /^Usage:\n  wisehub skill install \[--apply\] \[--json\]  Install the agent skill/);
  assert.ok(!fs.existsSync(target), '--help hiçbir şey çalıştırmaz');

  const bare = run(env, 'skill');
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /^Usage: wisehub skill install \[--apply\] \[--json\]/);

  const flag = run(env, 'skill', 'install', '--nope');
  assert.equal(flag.status, 2);
  assert.match(flag.stderr, /Unknown flag "--nope" for command "skill install"/);
  assert.ok(!fs.existsSync(target));

  const j0 = run(env, 'skill', 'install', '--json');
  assert.equal(j0.status, 0, j0.stderr);
  assert.equal(JSON.parse(j0.stdout).applied, false);
  assert.ok(!fs.existsSync(target));

  const preview = run(env, 'skill', 'install');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Preview only — nothing was written\. Apply with: wisehub skill install --apply/);
  assert.ok(!fs.existsSync(target));

  const applied = run(env, 'skill', 'install', '--apply');
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /✓ installed → /);
  assert.ok(fs.existsSync(path.join(target, 'SKILL.md')));
  // Gerçek sync: hub'daki kopyaya giden link (junction/symlink), içeriği kopyalanmaz.
  const lst = fs.lstatSync(link);
  assert.ok(lst.isSymbolicLink(), 'araç klasöründe hub\'a link var');
  assert.equal(fs.realpathSync.native(link), fs.realpathSync.native(target));
  const backups = fs.readdirSync(home).filter((n) => n.startsWith('wise-skill-hub-backup-'));
  assert.ok(backups.every((d) => !fs.existsSync(path.join(home, d, 'claude'))), 'yeni link için yedek gerekmez');

  const again = run(env, 'skill', 'install', '--apply', '--json');
  assert.equal(again.status, 0, again.stderr);
  const j = JSON.parse(again.stdout);
  assert.equal(j.action, 'unchanged');
  assert.equal(j.applied, true);
  assert.equal(j.sync.code, 0);
  assert.deepEqual(j.sync.linkedTo, []);
  assert.equal(j.harnesses.includes('claude'), true);
});

test('skill install — CLI: Türkçe önizleme; link hedef için çıkış 1', (t) => {
  const tr = makeHome({ lang: 'tr' });
  t.after(() => rmTree(tr.home));
  const r = run(tr.env, 'skill', 'install');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Yalnızca önizleme — hiçbir şey yazılmadı\./);

  const target = path.join(tr.resolved.paths.skillsDir, NAME);
  fs.mkdirSync(path.join(tr.home, 'elsewhere'), { recursive: true });
  fs.symlinkSync(path.join(tr.home, 'elsewhere'), target, junctionType);
  const refused = run(tr.env, 'skill', 'install', '--apply');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /reddedildi — .* link ya da klasör değil/);
  assert.deepEqual(fs.readdirSync(path.join(tr.home, 'elsewhere')), []);
});

// --- paketle gelen skill: kalite güvencesi ---

test('paketle gelen skill: dosyalar, wisehub\'ın kendi doctor/eval/security işaretleri temiz, eval notu A', (t) => {
  const { home, resolved } = makeHome({ claude: false });
  t.after(() => rmTree(home));
  assert.equal(skillInstall.BUNDLED_DIR, BUNDLED);
  assert.deepEqual(skillInstall.listBundledFiles(BUNDLED), [...BUNDLED_FILES]);
  assert.equal(typeof skillInstall.bundledVersion(), 'string');

  // Varsayılan kaynak gerçekten kurulabilir.
  const plan = skillInstall.planSkillInstall({ resolved });
  assert.equal(plan.action, 'install');
  assert.deepEqual(plan.files, [...BUNDLED_FILES]);
  assert.equal(skillInstall.applySkillInstall(plan, { resolved, now: t0 }).ok, true);

  const res = doctor.runDoctor({ resolved, spec: true });
  const own = res.issues.filter((i) => i.scope === 'skill' && i.name === NAME);
  assert.deepEqual(own.map((i) => `${i.severity} ${i.code}`), [], 'doctor: unused-file / broken-reference / spec lint olmamalı');

  const evaluated = evalMod.evaluateSkills({ resolved });
  const score = evaluated.skills.find((s) => s.name === NAME);
  assert.ok(score, 'eval skill\'i görmeli');
  assert.equal(score.error, null);
  assert.ok(score.score >= 90, `eval notu A olmalı (şu an ${score.score}): ${score.checks.filter((c) => !c.passed).map((c) => c.id).join(', ')}`);
});

test('paketle gelen skill: kısa dosya sınırlar içinde, kardeş dosyaları referanslar; her komut iki dilde belgeli', () => {
  // Satır sonları normalleştirilir: git checkout Windows'ta (core.autocrlf) CRLF verir, npm paketi LF içerir.
  const readText = (rel) => fs.readFileSync(path.join(BUNDLED, rel), 'utf8').replace(/\r\n/g, '\n');
  for (const [short, full] of [['SKILL.md', 'reference.md'], ['SKILL.tr.md', 'reference.tr.md']]) {
    const text = readText(short);
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(fm, `${short}: frontmatter`);
    assert.match(fm[1], /^name: wisehub$/m);
    const description = (/^description: (.*)$/m.exec(fm[1]) || [])[1] || '';
    const body = text.slice(fm[0].length);
    assert.ok(description.length >= 40 && description.length <= 1024, `${short}: description ${description.length}`);
    assert.ok(body.length <= 15000, `${short}: gövde ${body.length} karakter (kısa dosya kalmalı; ayrıntılar referansta)`);
    const longest = Math.max(...body.split('\n').map((l) => l.length));
    assert.ok(longest <= 1000, `${short}: en uzun satır ${longest}`);
    assert.match(body, /^#{1,6}\s+\S/m, `${short}: başlık`);
    assert.ok((body.match(/```/g) || []).length >= 2, `${short}: kod bloğu`);
    for (const rel of BUNDLED_FILES.filter((f) => f !== short)) {
      assert.ok(body.includes(rel), `${short}: kardeş dosya ${rel} referans verilmeli (doctor unused-file)`);
    }
    for (const m of body.matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
      assert.ok(fs.existsSync(path.join(BUNDLED, m[1])), `${short}: kırık link → ${m[1]}`);
    }

    // Komut kapsamı: belirtimdeki her komut kısa dosyada ya da referansta geçer; olmayan komut önerilmez.
    const all = `${body}\n${readText(full)}`;
    const missing = CLI_SPEC.COMMANDS.map((c) => c.path.join(' '))
      .filter((p) => !all.includes(`\`wisehub ${p}\``) && !all.includes(`\`wisehub ${p} `));
    assert.deepEqual(missing, [], `${short} + ${full}: belgelenmeyen komutlar`);
    const unknown = [...new Set([...all.matchAll(/\`wisehub ([a-z][a-z-]*(?: [a-z][a-z-]*)*)/g)].map((m) => m[1]))]
      .filter((span) => !CLI_SPEC.COMMANDS.some((c) => span.split(' ').every((w, i) => c.path[i] === w)));
    assert.deepEqual(unknown, [], `${short} + ${full}: CLI'da olmayan komutlar`);
    assert.ok(all.includes('`wisehub skill install'), 'kendi kurulum komutu belgeli');
  }
});
