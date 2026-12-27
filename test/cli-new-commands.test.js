'use strict';
// 1.20 entegrasyonu: yeni komutlar/bayraklar CLI seviyesinde (hermetik: geçici HOME + sabit locale).
// --help (hiçbir şey çalıştırılmaz), --json duman testleri, bilinmeyen bayrak reddi, çıkış kodları.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('node:child_process');

const { CLI_SPEC, EXIT_CODES } = require('../wisehub.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wisehub.js');
const LC_EN = 'en_US.UTF-8';
const LC_TR = 'tr_TR.UTF-8';
const SKILL = '---\nname: demo\ndescription: Demo skill for the new-command tests\n---\n\n# Demo\n\nBody text.\n';
const JOURNAL_RE = /^wise-skill-hub-backup-\d{4}-\d{2}-\d{2}\/journal\.jsonl$/;

function tmpdir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function backupDirs(home) { return fs.readdirSync(home).filter((n) => n.startsWith('wise-skill-hub-backup-')); }

// Geçici HOME + sabit locale; user config (lang) ile legacy moddan kaçınılır.
function mkHome({ lang = 'en', skill = true } = {}) {
  const home = tmpdir('wsh-newcmd-');
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang, harnesses: { claude: { enabled: true } } });
  if (skill) write(path.join(hub, 'skills', 'demo', 'SKILL.md'), SKILL);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  return { home, hub, env: { ...process.env, HOME: home, USERPROFILE: home, LC_ALL: lang === 'tr' ? LC_TR : LC_EN } };
}

function run(env, ...args) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: ROOT });
}

// --json çıktısı stdout'ta; hata durumunda bazı komutlar JSON'u stderr'e yazar.
function parseJson(r) {
  const text = r.stdout.trim() || r.stderr.trim();
  return JSON.parse(text);
}

test('yeni komutlar --help: odaklı yardım (EN+TR), çıkış 0, HİÇBİR ŞEY çalıştırılmaz', () => {
  const { home, env } = mkHome({ skill: false });
  const link = path.join(home, '.claude', 'skills', 'demo');
  // 1.20'de eklenen / bayrak kazanan komutlar.
  const commands = [
    ['backup'], ['backup', 'list'], ['backup', 'undo'], ['backup', 'prune'],
    ['usage'], ['skill-set'], ['skill-set', 'list'], ['skill-set', 'show'],
    ['snapshot', 'prune'], ['registry', 'queue', 'prune'], ['registry', 'audit'], ['registry', 'serve'],
    ['collection'], ['collection', 'update'], ['collection', 'add'], ['check'], ['apply'], ['sync'], ['report'],
    ['export-hub'], ['import-hub'], ['marketplace'], ['mcp'], ['mcp', 'doctor'], ['mcp', 'test'], ['mcp', 'remove'],
    ['hooks', 'install'], ['hooks', 'remove'], ['security', 'scan'], ['doctor'], ['context'],
    ['setup'], ['setup', 'install'], ['setup', 'uninstall'], ['setup', 'publish'], ['init'],
  ];
  for (const argv of commands) {
    const r = run(env, ...argv, '--help');
    assert.equal(r.status, EXIT_CODES.OK, `${argv.join(' ')}: ${r.stderr}`);
    assert.equal(r.stderr, '', argv.join(' '));
    assert.match(r.stdout, /^Usage:\n/, argv.join(' '));
    const entries = CLI_SPEC.entriesUnder(argv);
    assert.ok(entries.length >= 1, `belirtimde girdi yok: ${argv.join(' ')}`);
    for (const c of entries) assert.ok(r.stdout.includes(`  wisehub ${c.usage.en}`), `${argv.join(' ')} yardım satırı eksik: ${c.path.join(' ')}`);
    // Yalnız istenen alt ağaç listelenir.
    assert.ok(!r.stdout.includes('wisehub lock'), `${argv.join(' ')}: ilgisiz komut listelenmemeli`);
  }
  assert.ok(!fs.existsSync(link), '--help link oluşturmamalı');
  assert.deepEqual(backupDirs(home), [], '--help yedek klasörü açmamalı');
  assert.ok(!fs.existsSync(path.join(home, 'hub', 'hub.lock.json')));

  // TR: yardım dili config lang'e uyar.
  const tr = run(mkHome({ lang: 'tr', skill: false }).env, 'backup', '--help');
  assert.equal(tr.status, 0, tr.stderr);
  assert.ok(tr.stdout.startsWith('Kullanım:'));
  assert.ok(tr.stdout.includes('wisehub backup list [--json] [--limit <n>]  Yedek klasörlerini'));
  assert.ok(!tr.stdout.includes('List backup folders'));
  // Kardeş alt komut ipucu yeni alt komutları içerir.
  const hint = run(env, 'registry', 'queue', 'show', '--help');
  assert.ok(hint.stdout.includes('Other subcommands of "wisehub registry queue": list, approve, reject, prune'));
  const mcpHint = run(env, 'mcp', 'remove', '--help');
  assert.ok(mcpHint.stdout.includes('Other subcommands of "wisehub mcp": list, doctor, test'));
  assert.ok(mcpHint.stdout.includes('[--remove-hub-definition]'));
  const ctx = run(env, 'context', '--help');
  assert.ok(ctx.stdout.includes('context [--collisions] [--fitness] [--json]'));
  const doc = run(env, 'doctor', '--help');
  assert.ok(doc.stdout.includes('doctor [--strict] [--spec] [--json]'));
  const init = run(env, 'init', '--help');
  assert.ok(init.stdout.includes('[--yes] [--dry-run] [--json]'));
  // marketplace: EN+TR yardım satırı.
  const mp = run(mkHome({ lang: 'tr', skill: false }).env, 'marketplace', '--help');
  assert.equal(mp.status, 0, mp.stderr);
  assert.ok(mp.stdout.startsWith('Kullanım:'));
  assert.ok(mp.stdout.includes('wisehub marketplace [--format claude|codex|agent-plugins|all] [--out <dizin>] [--apply] [--json]  Hub\'ı eklenti pazarı olarak dışa aktar'));
});

test('marketplace: --json önizleme (--out altına hiçbir şey yazmaz), --apply yazar, bilinmeyen bayrak çıkış 2', () => {
  const { home, hub, env } = mkHome();
  // Bir setup: demo skill + bir agent + bir MCP sunucusu.
  write(path.join(hub, 'agents', 'helper.md'), '---\nname: helper\ndescription: Helper agent\n---\n\nHelp.\n');
  writeJson(path.join(hub, 'mcp', 'demo-mcp.json'), { command: 'node', args: ['server.js'], env: { API_KEY: '${DEMO_API_KEY}' }, description: 'Demo MCP' });
  writeJson(path.join(hub, 'setups', 'demo-setup.json'), { name: 'demo-setup', description: 'Demo setup', recommendedBy: 'ali', tags: ['node'], skills: ['demo'], agents: ['helper'], mcp: ['demo-mcp'] });
  const outDir = path.join(home, 'marketplace-out');

  const unknown = run(env, 'marketplace', '--dryrun');
  assert.equal(unknown.status, EXIT_CODES.USAGE);
  assert.equal(unknown.stderr.trim(), 'Unknown flag "--dryrun" for command "marketplace". Run "wisehub marketplace --help".');
  assert.equal(run(env, 'marketplace', '--out').status, EXIT_CODES.USAGE);
  assert.equal(run(env, 'marketplace', '--format=').status, EXIT_CODES.USAGE);

  const preview = run(env, 'marketplace', '--json', '--out', outDir);
  assert.equal(preview.status, EXIT_CODES.OK, preview.stderr);
  const pj = parseJson(preview);
  assert.equal(pj.ok, true);
  assert.equal(pj.applied, false);
  assert.ok(Array.isArray(pj.formats) && pj.formats.includes('claude'), `biçimler: ${JSON.stringify(pj.formats)}`);
  assert.ok(JSON.stringify(pj).includes('demo-setup'), 'plan setup adını içerir');
  assert.ok(!fs.existsSync(outDir), 'önizleme --out dizinini oluşturmamalı');
  assert.deepEqual(backupDirs(home), [], 'önizleme yedek almamalı');

  // agent-plugins: aynı önizleme, biçim listesi yansır.
  const ap = run(env, 'marketplace', '--format', 'agent-plugins', '--json', '--out', outDir);
  assert.equal(ap.status, EXIT_CODES.OK, ap.stderr);
  assert.deepEqual(parseJson(ap).formats, ['agent-plugins']);
  assert.ok(!fs.existsSync(outDir));

  // codex açıkça istenirse unsupported-format (çıkış 1); all ise uyarı.
  const codex = run(env, 'marketplace', '--format', 'codex', '--json', '--out', outDir);
  assert.equal(codex.status, EXIT_CODES.FAILED);
  assert.equal(parseJson(codex).error, 'unsupported-format');
  assert.ok(!fs.existsSync(outDir));

  const applied = run(env, 'marketplace', '--apply', '--json', '--out', outDir);
  assert.equal(applied.status, EXIT_CODES.OK, applied.stderr);
  assert.equal(parseJson(applied).applied, true);
  assert.ok(fs.existsSync(path.join(outDir, '.claude-plugin', 'marketplace.json')), '--apply marketplace.json yazar');
  assert.ok(fs.existsSync(path.join(outDir, 'plugins', 'demo-setup', '.claude-plugin', 'plugin.json')), '--apply plugin.json yazar');
  assert.ok(fs.existsSync(path.join(outDir, 'plugins', 'demo-setup', 'skills', 'demo', 'SKILL.md')), '--apply skill klasörünü kopyalar');
  assert.ok(fs.existsSync(path.join(outDir, 'plugins', 'demo-setup', '.mcp.json')), '--apply MCP dosyasını yazar');
  const mcpText = fs.readFileSync(path.join(outDir, 'plugins', 'demo-setup', '.mcp.json'), 'utf8');
  assert.ok(mcpText.includes('${DEMO_API_KEY}'), '${VAR} yer tutucusu olduğu gibi kalır');
  assert.equal(backupDirs(home).length, 1, '--apply yedek klasörü + günlük açar');
  assert.ok(fs.readFileSync(path.join(home, backupDirs(home)[0], 'journal.jsonl'), 'utf8').includes('"command":"marketplace"'), 'journal kaydı');
});

test('bilinmeyen bayrak reddi: yeni komutlar için çıkış 2, EN/TR mesaj, hiçbir şey çalıştırılmaz', () => {
  const { home, env } = mkHome();
  const r = run(env, 'backup', 'list', '--dryrun');
  assert.equal(r.status, EXIT_CODES.USAGE);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), 'Unknown flag "--dryrun" for command "backup list". Run "wisehub backup list --help".');
  // Alt komut allow-list'i: usage --apply tanımaz; skill-set show --limit tanımaz.
  const u = run(env, 'usage', '--apply');
  assert.equal(u.status, EXIT_CODES.USAGE);
  assert.equal(u.stderr.trim(), 'Unknown flag "--apply" for command "usage". Run "wisehub usage --help".');
  const s = run(env, 'skill-set', 'show', '--limit', '3');
  assert.equal(s.status, EXIT_CODES.USAGE);
  assert.ok(s.stderr.includes('Unknown flag "--limit" for command "skill-set show".'));
  // Grup: alt ağacın birleşimi dışındaki bayrak reddedilir.
  const g = run(env, 'backup', '--strict');
  assert.equal(g.status, EXIT_CODES.USAGE);
  assert.ok(g.stderr.includes('for command "backup".'));
  const tr = run(mkHome({ lang: 'tr' }).env, 'backup', 'undo', '--force');
  assert.equal(tr.status, EXIT_CODES.USAGE);
  assert.equal(tr.stderr.trim(), '"backup undo" komutu için bilinmeyen bayrak "--force". "wisehub backup undo --help" çalıştırın.');
  // Yeni bayraklar artık kabul edilir (bilinmeyen bayrak değil).
  for (const argv of [
    ['hooks', 'install', '--allow-relative', '--json'], ['registry', 'audit', '--verify', '--json'],
    ['registry', 'queue', 'prune', '--older-than', '7', '--json'], ['snapshot', 'prune', '--keep', '2', '--json'],
    ['sync', '--set', 'none', '--dry-run', '--json'], ['report', '--json'], ['mcp', 'doctor', '--json'],
  ]) {
    const ok = run(env, ...argv);
    assert.notEqual(ok.status, EXIT_CODES.USAGE, `${argv.join(' ')}: ${ok.stderr}`);
    assert.ok(!ok.stderr.includes('Unknown flag'), `${argv.join(' ')}: ${ok.stderr}`);
  }
  assert.deepEqual(backupDirs(home), [], 'bilinmeyen bayrakla yedek alınmamalı');
});

test('backup list|undo|prune --json: boş HOME sözleşmesi ve çıkış kodları (0 / 1 / 2)', () => {
  const { home, env } = mkHome({ skill: false });
  const list = run(env, 'backup', 'list', '--json');
  assert.equal(list.status, EXIT_CODES.OK, list.stderr);
  assert.deepEqual(parseJson(list), { ok: true, backupDirs: [], recent: [], total: 0, limit: 20 });
  const human = run(env, 'backup', 'list');
  assert.equal(human.status, 0, human.stderr);
  assert.ok(human.stdout.length > 0);
  const limited = run(env, 'backup', 'list', '--json', '--limit', '5');
  assert.equal(limited.status, 0, limited.stderr);
  assert.equal(parseJson(limited).limit, 5);

  const undo = run(env, 'backup', 'undo', '--json');
  assert.equal(undo.status, EXIT_CODES.FAILED);
  assert.deepEqual(parseJson(undo), { ok: false, error: 'nothing-to-undo', id: null });
  const undoId = run(env, 'backup', 'undo', '--id', 'nope', '--json');
  assert.equal(undoId.status, EXIT_CODES.FAILED);
  assert.equal(parseJson(undoId).error, 'entry-not-found');

  const prune = run(env, 'backup', 'prune', '--json');
  assert.equal(prune.status, EXIT_CODES.OK, prune.stderr);
  const pj = parseJson(prune);
  assert.equal(pj.ok, true); assert.equal(pj.applied, false); assert.equal(pj.keepDays, 14);
  assert.deepEqual(pj.wouldRemove, []); assert.deepEqual(pj.removed, []);
  const pruneDays = run(env, 'backup', 'prune', '--keep-days', '3', '--json');
  assert.equal(pruneDays.status, 0);
  assert.equal(parseJson(pruneDays).keepDays, 3);

  // Geçersiz --keep-days → 2 (komut içinde, JSON hata).
  for (const value of ['abc', '-1', '1.5']) {
    const r = run(env, 'backup', 'prune', '--keep-days', value, '--json');
    assert.equal(r.status, EXIT_CODES.USAGE, `${value}: ${r.status} ${r.stderr}`);
    assert.equal(parseJson(r).error, 'invalid-keep-days', value);
  }
  assert.equal(run(env, 'backup', 'prune', '--keep-days', 'abc').status, EXIT_CODES.USAGE);
  // Çıplak/boş değer bayrakları ve bilinmeyen alt komut → 2 (CLI katmanı, kullanım satırı, stdout boş).
  for (const args of [
    ['backup', 'prune', '--keep-days', '--json'], ['backup', 'prune', '--keep-days=', '--json'],
    ['backup', 'list', '--limit', 'abc', '--json'], ['backup', 'list', '--limit', '0'], ['backup', 'list', '--limit'],
    ['backup', 'nope'],
  ]) {
    const r = run(env, ...args);
    assert.equal(r.status, EXIT_CODES.USAGE, `${args.join(' ')}: ${r.status} ${r.stderr}`);
    assert.ok(r.stderr.startsWith('Usage: wisehub backup '), `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, '', args.join(' '));
  }
  assert.deepEqual(backupDirs(home), []);
});

test('usage / skill-set list / snapshot prune / registry queue prune --json duman testleri', () => {
  const { home, env } = mkHome();

  const usage = run(env, 'usage', '--json');
  assert.equal(usage.status, EXIT_CODES.OK, usage.stderr);
  const uj = parseJson(usage);
  assert.equal(uj.ok, true); assert.equal(uj.sinceDays, 30);
  assert.equal(uj.harnesses.claude.found, false);
  assert.deepEqual(uj.unused, ['demo']);
  assert.equal(uj.summary.total, 1); assert.equal(uj.summary.neverSeen, 1); assert.equal(uj.summary.used, 0);
  assert.deepEqual(uj.mostUsed, []);
  assert.equal(typeof uj.skills[0].uses, 'number');
  const badSince = run(env, 'usage', '--since', 'abc', '--json');
  assert.equal(badSince.status, EXIT_CODES.USAGE);
  assert.equal(badSince.stdout, '', 'geçersiz --since stdout\'a yazmamalı');
  assert.ok(badSince.stderr.length > 0);
  assert.equal(run(env, 'usage', '--harness', '--json').status, EXIT_CODES.USAGE);

  const sets = run(env, 'skill-set', 'list', '--json');
  assert.equal(sets.status, EXIT_CODES.OK, sets.stderr);
  assert.deepEqual(parseJson(sets), { activeSet: null, sets: [] });
  const show = run(env, 'skill-set', 'show', 'yok', '--json');
  assert.equal(show.status, EXIT_CODES.FAILED);
  assert.equal(run(env, 'skill-set', 'show').status, EXIT_CODES.USAGE);

  const snap = run(env, 'snapshot', 'prune', '--keep', '2', '--json');
  assert.equal(snap.status, EXIT_CODES.OK, snap.stderr);
  const sj = parseJson(snap);
  assert.equal(sj.ok, true); assert.equal(sj.applied, false); assert.equal(sj.keep, 2);
  assert.deepEqual(sj.wouldRemove, []); assert.deepEqual(sj.removed, []);
  assert.equal(run(env, 'snapshot', 'prune', '--keep', 'abc', '--json').status, EXIT_CODES.FAILED);
  assert.equal(run(env, 'snapshot', 'prune', '--json').status, EXIT_CODES.FAILED);

  const prune = run(env, 'registry', 'queue', 'prune', '--json');
  assert.equal(prune.status, EXIT_CODES.OK, prune.stderr);
  const qj = parseJson(prune);
  assert.equal(qj.ok, true); assert.equal(qj.applied, false); assert.equal(qj.olderThan, 30);
  assert.deepEqual(qj.wouldRemove, []);
  assert.equal(qj.removed, undefined, 'önizleme çıktısı removed alanı taşımaz');
  const pruneFiltered = run(env, 'registry', 'queue', 'prune', '--status', 'rejected', '--older-than', '7', '--json');
  assert.equal(pruneFiltered.status, EXIT_CODES.OK, pruneFiltered.stderr);
  assert.equal(parseJson(pruneFiltered).status, 'rejected'); assert.equal(parseJson(pruneFiltered).olderThan, 7);
  // Geçersiz --status / --older-than komut içinde doğrulanır (çıkış 1, insan-okunur mesaj).
  const badStatus = run(env, 'registry', 'queue', 'prune', '--status', 'bogus', '--json');
  assert.equal(badStatus.status, EXIT_CODES.FAILED);
  assert.ok(badStatus.stderr.includes('Invalid --status value: bogus'), badStatus.stderr);
  const badDays = run(env, 'registry', 'queue', 'prune', '--older-than', 'abc', '--json');
  assert.equal(badDays.status, EXIT_CODES.FAILED);
  assert.ok(badDays.stderr.includes('Invalid --older-than value: abc'), badDays.stderr);
  // Önizleme hiçbir şey silmez: kuyruk dosyası oluşmaz.
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'registry-queue.json')), 'önizleme kuyruk dosyası yazmamalı');

  const audit = run(env, 'registry', 'audit', '--verify', '--json');
  assert.equal(audit.status, EXIT_CODES.OK, audit.stderr);
  assert.ok(Object.prototype.hasOwnProperty.call(parseJson(audit), 'verify'), 'audit --verify verify bloğu');
});

test('collection update <bilinmeyen> --json: hata JSON\'u, çıkış 1, ağ çağrısı yok', () => {
  const { hub, env } = mkHome();
  // catalog.json yoksa `catalog-unavailable`; koleksiyon eşleşmezse `collection-not-found` (arşiv indirilmeden biter).
  const noCatalog = run(env, 'collection', 'update', 'yok-koleksiyon', '--json');
  assert.equal(noCatalog.status, EXIT_CODES.FAILED, noCatalog.stderr);
  assert.equal(parseJson(noCatalog).error, 'catalog-unavailable');
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: { 'skills/other': { collection: 'Other', source: 'https://github.com/example/other' } },
  });
  const r = run(env, 'collection', 'update', 'yok-koleksiyon', '--json');
  assert.equal(r.status, EXIT_CODES.FAILED, r.stderr);
  const parsed = parseJson(r);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error, 'collection-not-found');
  assert.equal(run(env, 'collection', 'update', '--json').status, EXIT_CODES.USAGE);
  assert.equal(run(env, 'collection', 'add').status, EXIT_CODES.USAGE);
  assert.equal(run(env, 'collection', 'add', '--json').status, EXIT_CODES.USAGE);
  assert.ok(run(env, 'collection', 'update').stderr.includes('collection update --restore'));
});

test('sync --json / report --json: yapılandırılmış çıktı; --dry-run uygulamaz, varsayılan uygular', () => {
  const { home, env } = mkHome();
  const link = path.join(home, '.claude', 'skills', 'demo');
  const dry = run(env, 'sync', '--dry-run', '--json');
  assert.equal(dry.status, EXIT_CODES.OK, dry.stderr);
  const dj = parseJson(dry);
  assert.equal(dj.dryRun, true); assert.equal(dj.applied, false);
  assert.ok(!fs.existsSync(link), '--dry-run link oluşturmamalı');

  const setNone = run(env, 'sync', '--set', 'none', '--dry-run', '--json');
  assert.equal(setNone.status, EXIT_CODES.OK, setNone.stderr);
  // `none` = tüm skill'ler: set seçimi yok, özet null.
  assert.equal(parseJson(setNone).skillSet, null);

  const real = run(env, 'sync', '--json');
  assert.equal(real.status, EXIT_CODES.OK, real.stderr);
  const rj = parseJson(real);
  assert.equal(rj.dryRun, false); assert.equal(rj.applied, true);
  assert.ok(fs.existsSync(link), 'varsayılan sync link oluşturmalı');
  assert.ok(Array.isArray(rj.actions) || Array.isArray(rj.plan) || typeof rj.actions === 'object', 'sync --json eylemler');
  const again = run(env, 'sync', '--json');
  assert.equal(again.status, 0, again.stderr);
  const tr = run(mkHome({ lang: 'tr' }).env, 'sync', '--dry-run', '--json');
  assert.equal(tr.status, 0, tr.stderr);
  assert.equal(parseJson(tr).dryRun, true);

  const report = run(env, 'report', '--json');
  assert.equal(report.status, EXIT_CODES.OK, report.stderr);
  const pj = parseJson(report);
  assert.equal(pj.hubSkills, 1); assert.equal(pj.union, 1);
  assert.ok(Array.isArray(pj.rows) && pj.rows.length === 1, 'report satırları');
  assert.deepEqual(Object.keys(pj.rows[0]).sort(), ['cells', 'inHub', 'name']);
  assert.deepEqual(Object.keys(pj.findings).sort(), ['agentOnly', 'brokenSymlink', 'drift', 'orphanHub']);
  assert.deepEqual(pj.findings.orphanHub, [], 'sync sonrası orphanHub boş');
  assert.deepEqual(pj.findings.drift, []);
  // Sync öncesinde (ayrı HOME) henüz linklenmemiş skill orphanHub bulgusudur.
  const before = parseJson(run(mkHome().env, 'report', '--json'));
  assert.deepEqual(before.findings.orphanHub, ['demo']);
  assert.equal(pj.agents[0].name, 'claude');
  assert.equal(run(env, 'report', '--strict').status, EXIT_CODES.USAGE);
  assert.equal(run(env, 'sync', '--set').status, EXIT_CODES.USAGE);
});

test('doctor --spec / context --json / setup publish önizleme / init --dry-run: yeni davranışlar', () => {
  const { home, hub, env } = mkHome();
  const doc = run(env, 'doctor', '--spec', '--json');
  assert.equal(doc.status, EXIT_CODES.OK, doc.stderr);
  const dj = parseJson(doc);
  assert.ok(dj.machine && typeof dj.machine.compatible === 'boolean', 'doctor machine bloğu');
  assert.ok(Array.isArray(dj.machine.issues));
  assert.ok(dj.issues.every((i) => i.code !== 'hub.no-harness-enabled'), 'makine bulgusu issues içinde olmamalı');
  assert.equal(run(env, 'doctor', '--spec=x').status, EXIT_CODES.USAGE);

  const ctx = run(env, 'context', '--collisions', '--fitness', '--json');
  assert.equal(ctx.status, EXIT_CODES.OK, ctx.stderr);
  const cj = parseJson(ctx);
  assert.equal(cj.budget.charsPerToken, 4);
  assert.equal(cj.budget.total.skills, 1);
  assert.ok(Array.isArray(cj.budget.harnesses) && cj.budget.harnesses.length === 1);
  assert.equal(cj.collisions.summary.skills, 1);
  assert.equal(cj.fitness.summary.count, 1);
  assert.equal(cj.fitness.usageProvided, false);
  assert.deepEqual(cj.fitness.weights, { eval: 0.4, doctor: 0.3, freshness: 0.15, usage: 0.15 });
  const ctxPlain = run(env, 'context', '--json');
  assert.deepEqual(Object.keys(parseJson(ctxPlain)), ['budget']);

  // setup publish: varsayılan önizleme (yazmaz), --apply yazar.
  const setupFile = path.join(home, 'demo-setup.json');
  writeJson(setupFile, { name: 'demo-setup', description: 'Demo setup', recommendedBy: 'ali', tags: ['node'], skills: ['demo'], agents: [], mcp: [] });
  const preview = run(env, 'setup', 'publish', setupFile, '--apply=false');
  assert.equal(preview.status, EXIT_CODES.OK, preview.stderr);
  assert.ok(!fs.existsSync(path.join(hub, 'setups', 'demo-setup.json')), 'önizleme setups/ dosyası yazmamalı');
  const applied = run(env, 'setup', 'publish', setupFile, '--apply');
  assert.equal(applied.status, EXIT_CODES.OK, applied.stderr);
  assert.ok(fs.existsSync(path.join(hub, 'setups', 'demo-setup.json')), '--apply setups/ dosyası yazmalı');
  assert.equal(run(env, 'setup', 'uninstall').status, EXIT_CODES.USAGE);
  assert.equal(run(env, 'setup', 'uninstall', 'yok', '--json').status, EXIT_CODES.FAILED);

  // init --dry-run --json: legacy kişisel hub'ı (--yes) sahiplenmeyi önizler, config yazmaz; --yes ile uygular.
  const legacy = tmpdir('wsh-newcmd-init-');
  write(path.join(legacy, '.agents', 'skills', 'demo', 'SKILL.md'), SKILL);
  fs.mkdirSync(path.join(legacy, '.claude'), { recursive: true });
  const lenv = { ...process.env, HOME: legacy, USERPROFILE: legacy, LC_ALL: LC_EN };
  const init = run(lenv, 'init', '--dry-run', '--json');
  assert.equal(init.status, EXIT_CODES.OK, init.stderr);
  const ij = parseJson(init);
  assert.equal(ij.mode, 'legacy-adopt');
  assert.ok(ij.configPath.includes('.wise-skill-hub'), 'configPath alanı');
  assert.ok(!fs.existsSync(path.join(legacy, '.wise-skill-hub', 'config.json')), 'init --dry-run config yazmamalı');
  const initApply = run(lenv, 'init', '--yes', '--json');
  assert.equal(initApply.status, EXIT_CODES.OK, initApply.stderr);
  assert.ok(fs.existsSync(path.join(legacy, '.wise-skill-hub', 'config.json')), 'init --yes --json config yazar');
});
