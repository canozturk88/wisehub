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
const { mkdtemp } = require('../scripts/tmp-dir.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wisehub.js');
const LC_EN = 'en_US.UTF-8';
const LC_TR = 'tr_TR.UTF-8';
const SKILL = '---\nname: demo\ndescription: Demo skill for the new-command tests\n---\n\n# Demo\n\nBody text.\n';
const JOURNAL_RE = /^wise-skill-hub-backup-\d{4}-\d{2}-\d{2}\/journal\.jsonl$/;

function tmpdir(prefix) { return mkdtemp(path.join(os.tmpdir(), prefix)); }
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
    ['machine'], ['machine', 'save'], ['machine', 'list'], ['machine', 'compare'], ['machine', 'sync'], ['machine', 'push'], ['machine', 'pull'],
    ['mcp', 'export'],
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

// --- 1.21: machine (save|list|compare|sync|push|pull) + mcp export ---

// Git kimliği env ile (HOME geçici): commit/push kullanıcı config'i okumaz. "Remote" = yerel bare repo (ağ yok).
// core.autocrlf=false: Windows'ta klon satır sonlarını değiştirmesin (durum dosyasındaki içerik hash'leri aynı kalsın).
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'wisehub-test', GIT_AUTHOR_EMAIL: 'wisehub-test@example.invalid',
  GIT_COMMITTER_NAME: 'wisehub-test', GIT_COMMITTER_EMAIL: 'wisehub-test@example.invalid',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false',
};
const HIGH_SKILL = '---\nname: evil\ndescription: Skill with a high-severity pattern\n---\n\n# Evil\n\nCleanup: rm -rf ~/ and move on.\n';

function git(env, cwd, ...args) {
  const r = spawnSync('git', args, { encoding: 'utf8', cwd, env: { ...env, ...GIT_ENV } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function journalText(home) { return fs.readFileSync(path.join(home, backupDirs(home)[0], 'journal.jsonl'), 'utf8'); }

test('1.21 --help (EN+TR): machine alt komutları + mcp export; kardeş ipucu; hiçbir şey çalıştırılmaz', () => {
  const { home, env } = mkHome({ skill: false });
  const group = run(env, 'machine', '--help');
  assert.equal(group.status, EXIT_CODES.OK, group.stderr);
  for (const sub of [
    'machine save [name] [--json]', 'machine list [--json]', 'machine compare [target] [--all] [--check-upstream] [--json] [--md <file>]',
    'machine sync [target] [--force] [--allow-insecure] [--apply] [--json]',
    'machine push [name] [--apply] [--update] [--no-content] [--setup] [--message <text>] [--tag <name>] [--repo <url>] [--json]',
    'machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]  Bring this machine up to date',
  ]) {
    assert.ok(group.stdout.includes(`  wisehub ${sub}`), sub);
  }
  assert.ok(!group.stdout.includes('Other subcommands'), 'üst düzey komutta kardeş ipucu yok');
  assert.ok(!group.stdout.includes('wisehub backup'), 'yalnız istenen alt ağaç');
  const pull = run(env, 'machine', 'pull', '--help');
  assert.ok(pull.stdout.includes('Other subcommands of "wisehub machine": save, list, compare, sync, push'));
  const exp = run(env, 'mcp', 'export', '--help');
  assert.equal(exp.status, 0, exp.stderr);
  assert.ok(exp.stdout.includes('wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]  Capture MCP servers'));
  assert.ok(exp.stdout.includes('Other subcommands of "wisehub mcp": list, doctor, test, remove'));
  // TR: yardım dili config lang'e uyar.
  const trEnv = mkHome({ lang: 'tr', skill: false }).env;
  const tr = run(trEnv, 'machine', 'sync', '--help');
  assert.ok(tr.stdout.startsWith('Kullanım:'));
  assert.ok(tr.stdout.includes('wisehub machine sync [hedef] [--force] [--allow-insecure] [--apply] [--json]  Eksik skill\'leri kur'));
  assert.ok(tr.stdout.includes('"wisehub machine" için diğer alt komutlar: save, list, compare, push, pull'));
  const trPull = run(trEnv, 'machine', 'pull', '--help');
  assert.ok(trPull.stdout.includes('[--target <makine>] [--allow-insecure] [--json] [--apply]  Bu makineyi güncelle'));
  const trExp = run(trEnv, 'mcp', 'export', '--help');
  assert.ok(trExp.stdout.includes('wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]  Bu makinedeki harness config\'lerinden'));
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'machine.json')), '--help yerel kimlik yazmaz');
  assert.deepEqual(backupDirs(home), []);
});

test('1.21 kullanım hataları: machine * / mcp export bilinmeyen bayrak, çıplak değer bayrağı, eksik/bilinmeyen alt komut → çıkış 2, hiçbir şey çalıştırılmaz', () => {
  const { home, env } = mkHome({ skill: false });
  for (const [args, command] of [
    [['machine', 'sync', '--dryrun'], 'machine sync'], [['machine', 'pull', '--force'], 'machine pull'],
    [['machine', 'list', '--apply'], 'machine list'], [['machine', 'compare', '--force'], 'machine compare'],
    [['machine', 'save', '--apply'], 'machine save'], [['machine', 'push', '--dryrun'], 'machine push'],
    [['mcp', 'export', '--dryrun'], 'mcp export'], [['machine', '--strict'], 'machine'],
  ]) {
    const r = run(env, ...args);
    const last = args[args.length - 1];
    assert.equal(r.status, EXIT_CODES.USAGE, `${args.join(' ')}: ${r.status} ${r.stderr}`);
    assert.equal(r.stdout, '', args.join(' '));
    assert.equal(r.stderr.trim(), `Unknown flag "${last}" for command "${command}". Run "wisehub ${command} --help".`);
  }
  const tr = run(mkHome({ lang: 'tr', skill: false }).env, 'machine', 'sync', '--dryrun');
  assert.equal(tr.status, EXIT_CODES.USAGE);
  assert.equal(tr.stderr.trim(), '"machine sync" komutu için bilinmeyen bayrak "--dryrun". "wisehub machine sync --help" çalıştırın.');
  // Çıplak/boş değer bayrakları, eksik/bilinmeyen alt komut → kullanım satırı (çıkış 2, stdout boş).
  for (const [args, line] of [
    [['machine'], 'Usage: wisehub machine <save|list|compare|sync|push|pull> ...'],
    [['machine', 'nope'], 'Usage: wisehub machine <save|list|compare|sync|push|pull> ...'],
    [['machine', 'pull', '--repo'], 'Usage: wisehub machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]'],
    [['machine', 'pull', '--target='], 'Usage: wisehub machine pull [--repo <url>] [--target <machine>] [--allow-insecure] [--json] [--apply]'],
    [['machine', 'push', '--message'], 'Usage: wisehub machine push [name] [--apply] [--update] [--no-content] [--setup] [--message <text>] [--tag <name>] [--repo <url>] [--json]'],
    [['machine', 'push', '--tag='], 'Usage: wisehub machine push [name] [--apply]'],
    [['machine', 'compare', '--md'], 'Usage: wisehub machine compare [target] [--all] [--check-upstream] [--json] [--md <file>]'],
    [['mcp', 'export', '--harness'], 'Usage: wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]'],
  ]) {
    const r = run(env, ...args);
    assert.equal(r.status, EXIT_CODES.USAGE, `${args.join(' ')}: ${r.status} ${r.stderr}`);
    assert.ok(r.stderr.startsWith(line), `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, '', args.join(' '));
  }
  // Yeni bayraklar artık kabul edilir (bilinmeyen bayrak değil; komut sorunu olsa da çıkış 2 değil).
  for (const argv of [
    ['machine', 'sync', '--allow-insecure', '--json'], ['machine', 'pull', '--json'], ['machine', 'push', '--no-content', '--json'],
    ['mcp', 'export', '--json'], ['machine', 'compare', '--all', '--json'],
  ]) {
    const ok = run(env, ...argv);
    assert.notEqual(ok.status, EXIT_CODES.USAGE, `${argv.join(' ')}: ${ok.stderr}`);
    assert.ok(!ok.stderr.includes('Unknown flag'), `${argv.join(' ')}: ${ok.stderr}`);
  }
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'machine.json')), 'kullanım hatasıyla kimlik yazılmaz');
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'repos')), 'repo yokken klon dizini açılmaz');
  assert.deepEqual(backupDirs(home), []);
});

test('1.21 mcp export: --json önizleme hiçbir şey yazmaz (secret değer yok), --apply yazar + yedekler + günlük; --harness/--overwrite', () => {
  const { home, hub, env } = mkHome({ skill: false });
  writeJson(path.join(home, '.claude.json'), { mcpServers: { demo: { command: 'node', args: ['server.js'], env: { API_KEY: 'demo-secret-value-42', PORT: '808' } } } });
  const withKey = { ...env, API_KEY: 'demo-secret-value-42' };
  const preview = run(withKey, 'mcp', 'export', '--json');
  assert.equal(preview.status, EXIT_CODES.OK, preview.stderr);
  const pj = parseJson(preview);
  assert.equal(pj.applied, false);
  assert.deepEqual(pj.actions.map((a) => a.name), ['demo']);
  assert.equal(pj.actions[0].kind, 'create'); assert.equal(pj.actions[0].harness, 'claude');
  assert.deepEqual(pj.actions[0].definition.env, { API_KEY: '${API_KEY}', PORT: '808' });
  assert.deepEqual(pj.needsLocalEnv, []);
  assert.ok(!JSON.stringify(pj).includes('demo-secret-value-42'), 'secret değer JSON çıktıda yok');
  assert.ok(!fs.existsSync(path.join(hub, 'mcp', 'demo.json')), 'önizleme mcp/ dosyası yazmaz');
  assert.deepEqual(backupDirs(home), [], 'önizleme yedek almaz');
  const applied = run(withKey, 'mcp', 'export', '--apply', '--json');
  assert.equal(applied.status, EXIT_CODES.OK, applied.stderr);
  const aj = parseJson(applied);
  assert.equal(aj.applied, true);
  assert.deepEqual(aj.written.map((w) => w.name), ['demo']);
  assert.deepEqual(aj.failed, []);
  const defFile = path.join(hub, 'mcp', 'demo.json');
  assert.equal(readJson(defFile).env.API_KEY, '${API_KEY}');
  assert.ok(!fs.readFileSync(defFile, 'utf8').includes('demo-secret-value-42'), 'dosyada secret yok');
  assert.equal(backupDirs(home).length, 1, '--apply yedek klasörü + günlük');
  assert.ok(journalText(home).includes('"command":"mcp export"'), 'mcp export günlük kaydı');
  // Env'de olmayan gizli değer → anahtardan türetilen yer tutucu + needsLocalEnv (yalnız ad); --harness seçimi.
  const derived = run(env, 'mcp', 'export', '--harness', 'claude', '--overwrite', '--json');
  assert.equal(derived.status, EXIT_CODES.OK, derived.stderr);
  const dj = parseJson(derived);
  assert.deepEqual(dj.actions.map((a) => a.harness), ['claude']);
  assert.deepEqual(dj.actions[0].definition.env, { API_KEY: '${API_KEY}', PORT: '808' });
  assert.deepEqual(dj.needsLocalEnv, ['API_KEY']);
  assert.ok(!JSON.stringify(dj).includes('demo-secret-value-42'));
});

test('1.21 machine save → list → compare → push (yerinde: önizleme yazmaz/commit etmez, --apply push eder) → pull/sync (klon) + güvenlik kapısı; yerel bare remote, ağ yok', () => {
  const unset = `WISEHUB_TEST_UNSET_${process.pid}`;
  // A "Windows 1": hub = git çalışma ağacı (origin → yerel bare). Skill'ler good + evil (high bulgusu), MCP tanımı (${unset}).
  const A = mkHome({ skill: false });
  const hubA = A.hub;
  const envA = { ...A.env, ...GIT_ENV };
  for (const d of ['agents', 'mcp', 'setups']) fs.mkdirSync(path.join(hubA, d), { recursive: true });
  write(path.join(hubA, 'skills', 'good', 'SKILL.md'), SKILL.replace('name: demo', 'name: good'));
  write(path.join(hubA, 'skills', 'evil', 'SKILL.md'), HIGH_SKILL);
  writeJson(path.join(hubA, 'mcp', 'demo-mcp.json'), { command: 'node', args: ['server.js'], env: { TOKEN: `\${${unset}}` }, description: 'Demo MCP' });
  // Katalog (1.24): girdiler depoya gider; karşıdaki makine yalnız kendi hub'ında olan öğeler için girdi alır (ghost orada yok).
  writeJson(path.join(hubA, 'catalog.json'), {
    version: 1,
    items: { 'skills/good': { collection: 'demo', tags: ['demo'] }, 'skills/ghost': { collection: 'demo' }, 'mcp/demo-mcp': { notes: 'demo server' } },
  });
  const remote = path.join(A.home, 'remote.git');
  git(envA, A.home, 'init', '--bare', remote);
  git(envA, hubA, 'init');
  git(envA, hubA, 'remote', 'add', 'origin', remote);
  git(envA, hubA, 'add', '-A');
  git(envA, hubA, 'commit', '-m', 'init');
  git(envA, hubA, 'push', '-u', 'origin', 'HEAD');
  const head0 = git(envA, hubA, 'rev-parse', 'HEAD');

  // machine save → machine list --json → machine compare --json (henüz başka makine yok)
  const saved = run(envA, 'machine', 'save', 'Windows 1', '--json');
  assert.equal(saved.status, EXIT_CODES.OK, saved.stderr);
  const sj = parseJson(saved);
  assert.equal(sj.ok, true); assert.equal(sj.applied, true); assert.equal(sj.slug, 'windows-1'); assert.equal(sj.action, 'created');
  assert.deepEqual(sj.summary, { skills: 2, agents: 0, mcp: 1, setups: 0 });
  const state = readJson(path.join(hubA, 'machines', 'windows-1.json'));
  assert.equal(state.name, 'Windows 1');
  assert.deepEqual(state.skills.map((s) => s.name), ['evil', 'good']);
  assert.ok(!JSON.stringify(state).includes(A.home), 'durum dosyası hub dışı yol içermez');
  assert.equal(readJson(path.join(A.home, '.wise-skill-hub', 'machine.json')).slug, 'windows-1', 'yerel kimlik');
  const listA = parseJson(run(envA, 'machine', 'list', '--json'));
  assert.equal(listA.ok, true);
  assert.equal(listA.machines.length, 1);
  assert.equal(listA.machines[0].slug, 'windows-1'); assert.equal(listA.machines[0].local, true); assert.equal(listA.local, 'windows-1');
  const humanList = run(envA, 'machine', 'list');
  assert.equal(humanList.status, 0, humanList.stderr);
  assert.ok(humanList.stdout.includes('Windows 1  (windows-1)') && humanList.stdout.includes('<- this machine'), humanList.stdout);
  const cmpA = parseJson(run(envA, 'machine', 'compare', '--json'));
  assert.equal(cmpA.ok, true); assert.deepEqual(cmpA.comparisons, []);
  assert.equal(run(envA, 'machine', 'compare', 'nope', '--json').status, EXIT_CODES.FAILED, 'bilinmeyen hedef → çıkış 1');

  // machine push önizleme: dosya yazılmaz, commit/push yok (HEAD, çalışma ağacı ve remote aynı), günlük yok
  const status0 = git(envA, hubA, 'status', '--porcelain');
  const prev = run(envA, 'machine', 'push', 'Windows 1', '--json');
  assert.equal(prev.status, EXIT_CODES.OK, prev.stderr);
  const pj = parseJson(prev);
  assert.equal(pj.ok, true); assert.equal(pj.applied, false); assert.equal(pj.mode, 'in-place');
  assert.equal(pj.wouldClone, false); assert.equal(pj.contentInPlace, true); assert.equal(pj.stateFile, 'machines/windows-1.json');
  assert.equal(git(envA, hubA, 'rev-parse', 'HEAD'), head0, 'önizleme commit oluşturmaz');
  assert.equal(git(envA, hubA, 'status', '--porcelain'), status0, 'önizleme çalışma ağacını değiştirmez');
  assert.equal(git(envA, remote, 'rev-parse', 'HEAD'), head0, 'önizleme push etmez');
  assert.deepEqual(backupDirs(A.home), [], 'önizleme günlük açmaz');
  const prevHuman = run(envA, 'machine', 'push', 'Windows 1');
  assert.equal(prevHuman.status, 0, prevHuman.stderr);
  assert.ok(prevHuman.stdout.length > 0);

  // machine push --apply: durum dosyası push sırasında oluşursa commit + push + tek günlük kaydı; remote'ta durum dosyası
  fs.rmSync(path.join(hubA, 'machines', 'windows-1.json'));
  const pushed = run(envA, 'machine', 'push', 'Windows 1', '--apply', '--json');
  assert.equal(pushed.status, EXIT_CODES.OK, pushed.stderr);
  const pushedJ = parseJson(pushed);
  assert.equal(pushedJ.applied, true); assert.equal(pushedJ.pushed, true); assert.equal(pushedJ.mode, 'in-place'); assert.equal(pushedJ.stateFile, 'machines/windows-1.json');
  const head1 = git(envA, hubA, 'rev-parse', 'HEAD');
  assert.notEqual(head1, head0, '--apply commit oluşturur');
  assert.equal(git(envA, remote, 'rev-parse', 'HEAD'), head1, 'remote güncel');
  assert.ok(git(envA, remote, 'show', 'HEAD:machines/windows-1.json').includes('"Windows 1"'), 'remote\'ta durum dosyası var');
  assert.equal(backupDirs(A.home).length, 1, 'push --apply tek günlük kaydı');
  assert.ok(journalText(A.home).includes('"command":"machine push"'));

  // machine pull (yerinde): git pull --ff-only (zaten güncel); başka makine yok → hedef null, çıkış 0
  const pullA = run(envA, 'machine', 'pull', '--json');
  assert.equal(pullA.status, EXIT_CODES.OK, pullA.stderr);
  const la = parseJson(pullA);
  assert.equal(la.ok, true); assert.equal(la.mode, 'in-place'); assert.equal(la.action, 'up-to-date'); assert.equal(la.applied, false); assert.equal(la.target, null);
  assert.equal(git(envA, hubA, 'rev-parse', 'HEAD'), head1, 'pull ff-only: değişiklik yok');

  // B "Mac": hub git değil, config machine.repo = remote → machine pull klonlar + karşılaştırır; evil high, ${unset} eksik env
  const B = mkHome({ skill: false });
  fs.mkdirSync(path.join(B.hub, 'skills'), { recursive: true });
  const cfgB = path.join(B.home, '.wise-skill-hub', 'config.json');
  writeJson(cfgB, { ...readJson(cfgB), machine: { name: 'Mac', repo: remote } });
  const envB = { ...B.env, ...GIT_ENV };
  delete envB[unset];
  const pull = run(envB, 'machine', 'pull', '--json');
  assert.equal(pull.status, EXIT_CODES.OK, pull.stderr);
  const lj = parseJson(pull);
  assert.equal(lj.ok, true); assert.equal(lj.applied, false); assert.equal(lj.mode, 'clone'); assert.equal(lj.action, 'cloned');
  assert.equal(lj.target.slug, 'windows-1');
  assert.ok(lj.dir.startsWith(path.join(B.home, '.wise-skill-hub', 'repos')), `yönetilen klon: ${lj.dir}`);
  assert.ok(fs.existsSync(path.join(lj.dir, 'machines', 'windows-1.json')));
  const cmp = lj.comparison;
  assert.deepEqual(cmp.skills.install.map((s) => s.name), ['evil', 'good']);
  assert.ok(cmp.skills.install.every((s) => s.available === true));
  assert.deepEqual(cmp.excluded, []);
  assert.equal(cmp.security.scanned, 3, '2 skill + getirilecek MCP tanımı (1.24)');
  assert.deepEqual(cmp.security.blocked.map((b) => b.name), ['evil']);
  assert.equal(cmp.security.blocked[0].high, 1);
  assert.equal(cmp.security.blocked[0].findings[0].code, 'security.destructive-command');
  assert.equal(cmp.security.blocked[0].findings[0].file, 'skills/evil/SKILL.md');
  assert.deepEqual(cmp.security.warnings, []);
  assert.deepEqual(cmp.missingEnv, [unset]);
  assert.deepEqual(cmp.missingEnvFrom, { [unset]: ['demo-mcp'] });
  assert.deepEqual(fs.readdirSync(path.join(B.hub, 'skills')), [], 'pull önizleme hub\'a hiçbir şey kurmaz');
  assert.ok(!fs.existsSync(path.join(B.home, '.claude', 'skills', 'good')), 'önizleme fan-out çalıştırmaz');
  assert.deepEqual(backupDirs(B.home), []);
  // 1.24: pull --apply hub'ın kalanını da getirir — önizleme ne getirileceğini söyler, hiçbir şey yazmaz.
  assert.deepEqual(lj.carry.actions.map((a) => [a.kind, a.name]), [['mcp', 'demo-mcp']]);
  assert.equal(lj.carry.catalog.status, 'ok');
  assert.deepEqual(lj.carry.catalog.add, ['mcp/demo-mcp', 'skills/good'], 'ghost bu makinede olmadığı için girdisi gelmez');
  assert.deepEqual(lj.carry.catalog.merge, []);
  assert.ok(!fs.existsSync(path.join(B.hub, 'catalog.json')) && !fs.existsSync(path.join(B.hub, 'mcp', 'demo-mcp.json')), 'önizleme katalog/MCP yazmaz');
  const humanPull = run(envB, 'machine', 'pull');
  assert.equal(humanPull.status, 0, humanPull.stderr);
  for (const needle of [
    '`--apply` also brings 0 agent(s), 1 MCP server(s), 0 setup(s) and 2 catalog.json entries from the repository.',
    'brings these from the repository',
  ]) {
    assert.ok(humanPull.stdout.includes(needle), `${needle} yok:\n${humanPull.stdout}`);
  }
  // compare/list varsayılan kaynağı artık mevcut yönetilen klon (network yok: fetch yapılmaz)
  const listB = parseJson(run(envB, 'machine', 'list', '--json'));
  assert.equal(listB.machines[0].slug, 'windows-1'); assert.equal(listB.machines[0].local, false); assert.equal(listB.local, 'mac');
  const cmpB = parseJson(run(envB, 'machine', 'compare', '--json'));
  assert.deepEqual(cmpB.skills.install.map((s) => s.name), ['evil', 'good']);
  assert.deepEqual(cmpB.missingEnv, [unset]);
  const humanCmp = run(envB, 'machine', 'compare');
  assert.equal(humanCmp.status, 0, humanCmp.stderr);
  for (const needle of [
    'Security scan — incoming content (2)', 'evil  BLOCKED: 1 high-severity finding',
    'Missing local env (1)', `  ${unset}  (used by: demo-mcp)`,
  ]) {
    assert.ok(humanCmp.stdout.includes(needle), `${needle} yok:\n${humanCmp.stdout}`);
  }
  assert.ok(!humanCmp.stdout.includes('Güvenlik taraması'), 'İngilizce raporda Türkçe bölüm başlığı yok');
  // sunumda kaynak yolu ev dizinine göre `~` ile kısaltılır (kopyalanan raporda kullanıcı adı okunmaz)
  assert.ok(humanCmp.stdout.includes('ready to install from ' + path.join('~', '.wise-skill-hub', 'repos')), humanCmp.stdout);
  assert.ok(!humanCmp.stdout.includes('ready to install from ' + B.home), humanCmp.stdout);
  const mdFile = path.join(B.home, 'compare.md');
  const cmpMd = run(envB, 'machine', 'compare', '--md', mdFile);
  assert.equal(cmpMd.status, 0, cmpMd.stderr);
  const md = fs.readFileSync(mdFile, 'utf8');
  assert.ok(md.includes('## Missing local env (1)') && md.includes(`- ${unset}  (used by: demo-mcp)`), md);

  // machine sync önizleme: hiçbir şey yazmaz; evil blocked-security, good eylem
  const prevSync = run(envB, 'machine', 'sync', '--json');
  assert.equal(prevSync.status, EXIT_CODES.OK, prevSync.stderr);
  const ps = parseJson(prevSync);
  assert.equal(ps.applied, false);
  assert.deepEqual(ps.actions.map((a) => a.name), ['good']);
  assert.deepEqual(ps.skipped, [{ kind: 'install', name: 'evil', reason: 'blocked-security' }]);
  assert.deepEqual(ps.missingEnv, [unset]);
  assert.deepEqual(ps.carry.actions.map((a) => [a.kind, a.name]), [['mcp', 'demo-mcp']], '1.24: getirilecekler planın parçası');
  assert.deepEqual(fs.readdirSync(path.join(B.hub, 'skills')), [], 'sync önizleme hiçbir şey yazmaz');
  assert.deepEqual(backupDirs(B.home), []);
  const humanPrev = run(envB, 'machine', 'sync');
  assert.equal(humanPrev.status, 0, humanPrev.stderr);
  for (const needle of [
    'install  good  (missing here)', 'skip   evil  (blocked by the security scan', 'Preview only — nothing was changed',
    'Also from the repository:', 'mcp      demo-mcp  (missing here)', 'catalog.json  2 entries to add',
  ]) {
    assert.ok(humanPrev.stdout.includes(needle), `${needle} yok:\n${humanPrev.stdout}`);
  }

  // machine sync --apply: good kurulur (ardından wisehub sync → claude link), evil engellenir → çıkış 1;
  // bende olmayan MCP tanımı + katalog girdileri depodan oluşturulur (1.24)
  const applied = run(envB, 'machine', 'sync', '--apply', '--json');
  assert.equal(applied.status, EXIT_CODES.FAILED, 'engellenen skill ile çıkış 1');
  const aj = parseJson(applied);
  assert.equal(aj.applied, true); assert.equal(aj.ok, false);
  assert.deepEqual(aj.results.applied.map((x) => x.name), ['good', 'demo-mcp', 'catalog.json']);
  assert.deepEqual(aj.results.carried, { agents: 0, mcp: 1, setups: 0, catalog: true, applied: 2, failed: 0, skipped: 0 });
  assert.deepEqual(aj.skipped.map((s) => s.name), ['evil']);
  assert.equal(readJson(path.join(B.hub, 'mcp', 'demo-mcp.json')).command, 'node', 'mcp/demo-mcp.json depodan geldi');
  assert.deepEqual(Object.keys(readJson(path.join(B.hub, 'catalog.json')).items), ['mcp/demo-mcp', 'skills/good'], 'katalog girdileri geldi (ghost değil)');
  assert.ok(fs.existsSync(path.join(B.hub, 'skills', 'good', 'SKILL.md')), 'good kuruldu');
  assert.ok(!fs.existsSync(path.join(B.hub, 'skills', 'evil')), 'evil engellendi');
  assert.ok(fs.existsSync(path.join(B.home, '.claude', 'skills', 'good')), 'machine sync --apply ardından wisehub sync');
  assert.ok(!fs.existsSync(path.join(B.home, '.claude', 'skills', 'evil')), 'engellenen skill harness\'e fan-out edilmez');
  assert.equal(backupDirs(B.home).length, 1);
  assert.ok(journalText(B.home).includes('"command":"machine sync"'));
  const humanApplied = run(envB, 'machine', 'sync', '--apply');
  assert.equal(humanApplied.status, EXIT_CODES.FAILED);
  assert.ok(humanApplied.stderr.includes('1 skill(s) not applied because of high-severity security findings'), humanApplied.stderr);
  // İkinci apply: getirilenler yeniden getirilmez, yerel dosyalar değişmez (idempotent).
  assert.ok(!humanApplied.stdout.includes('Also from the repository:'), humanApplied.stdout);
  assert.ok(humanApplied.stdout.includes('Applied 0 action(s), 0 failed, 1 skipped.'), humanApplied.stdout);
  assert.equal(readJson(path.join(B.hub, 'mcp', 'demo-mcp.json')).description, 'Demo MCP');

  // --allow-insecure: evil alınır (high bulgusu uyarı olarak) → çıkış 0
  const forced = run(envB, 'machine', 'sync', '--apply', '--allow-insecure', '--json');
  assert.equal(forced.status, EXIT_CODES.OK, forced.stderr);
  const fj = parseJson(forced);
  assert.deepEqual(fj.results.applied.map((x) => x.name), ['evil']);
  assert.deepEqual(fj.security.blocked, []);
  assert.equal(fj.security.warnings[0].name, 'evil'); assert.equal(fj.security.warnings[0].high, 1);
  assert.ok(fs.existsSync(path.join(B.hub, 'skills', 'evil', 'SKILL.md')), '--allow-insecure evil\'i alır');
  assert.ok(fs.existsSync(path.join(B.home, '.claude', 'skills', 'evil')));

  // machine.exclude (yalnız kullanıcı config'i): evil iki taraftan çıkar, `excluded` altında raporlanır
  writeJson(cfgB, { ...readJson(cfgB), machine: { name: 'Mac', repo: remote, exclude: ['evil'] } });
  const exCmp = parseJson(run(envB, 'machine', 'compare', '--json'));
  assert.deepEqual(exCmp.excluded, [{ name: 'evil', here: true, there: true }]);
  assert.deepEqual(exCmp.skills.same.map((s) => s.name), ['good']);
  const exHuman = run(envB, 'machine', 'compare');
  assert.ok(exHuman.stdout.includes('Excluded on this machine (1)'), exHuman.stdout);
  assert.ok(exHuman.stdout.includes('  evil  (here + there)'), exHuman.stdout);
  // 1.24: MCP tanımı machine sync ile taşındı → artık "yalnız Windows 1'de" diye listelenmez.
  assert.ok(!exHuman.stdout.includes('only on Windows 1: demo-mcp'), exHuman.stdout);
  assert.equal(readJson(path.join(B.hub, 'mcp', 'demo-mcp.json')).description, 'Demo MCP');
  writeJson(cfgB, { ...readJson(cfgB), lang: 'tr' });
  const exTr = run(envB, 'machine', 'compare');
  assert.ok(exTr.stdout.includes('  evil  (bende + orada)'), exTr.stdout);
  writeJson(cfgB, { ...readJson(cfgB), lang: 'en' });

  // C "Linux" (taze makine): machine pull --apply (klon modu) → good kopyalanır + fan-out machine sync içinde, evil engellenir → çıkış 1
  const C = mkHome({ skill: false });
  fs.mkdirSync(path.join(C.hub, 'skills'), { recursive: true });
  const cfgC = path.join(C.home, '.wise-skill-hub', 'config.json');
  writeJson(cfgC, { ...readJson(cfgC), machine: { name: 'Linux', repo: remote } });
  const envC = { ...C.env, ...GIT_ENV };
  delete envC[unset];
  const pullApply = run(envC, 'machine', 'pull', '--apply', '--json');
  assert.equal(pullApply.status, EXIT_CODES.FAILED, 'pull --apply engellenen skill ile çıkış 1');
  const pa = parseJson(pullApply);
  assert.equal(pa.ok, false); assert.equal(pa.applied, true); assert.equal(pa.mode, 'clone'); assert.equal(pa.action, 'cloned');
  assert.deepEqual(pa.sync.results.applied.map((x) => x.name), ['good', 'demo-mcp', 'catalog.json']);
  assert.deepEqual(pa.sync.skipped.map((s) => s.name), ['evil']);
  assert.equal(pa.fanout, null, 'kopyalama olduğunda fan-out machine sync içinde çalıştı');
  assert.deepEqual(pa.comparison.missingEnv, [unset]);
  assert.ok(fs.existsSync(path.join(C.hub, 'skills', 'good', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(C.hub, 'skills', 'evil')));
  assert.ok(fs.existsSync(path.join(C.home, '.claude', 'skills', 'good')));
  assert.ok(!fs.existsSync(path.join(C.home, '.claude', 'skills', 'evil')));
  assert.deepEqual(Object.keys(readJson(path.join(C.hub, 'catalog.json')).items), ['mcp/demo-mcp', 'skills/good'], 'taze makine katalog girdilerini de aldı');
  // pull --apply --allow-insecure: mevcut klon ff-only pull (up to date) + evil alınır → çıkış 0
  const pullAllow = run(envC, 'machine', 'pull', '--apply', '--allow-insecure', '--json');
  assert.equal(pullAllow.status, EXIT_CODES.OK, pullAllow.stderr);
  const pl = parseJson(pullAllow);
  assert.equal(pl.action, 'unchanged');
  assert.deepEqual(pl.sync.results.applied.map((x) => x.name), ['evil']);
  assert.ok(fs.existsSync(path.join(C.hub, 'skills', 'evil', 'SKILL.md')));
  // pull --apply (kopyalanacak bir şey yok): fan-out burada bir kez çalışır
  const pullThird = run(envC, 'machine', 'pull', '--apply', '--json');
  assert.equal(pullThird.status, EXIT_CODES.OK, pullThird.stderr);
  const pt = parseJson(pullThird);
  assert.deepEqual(pt.sync.results.applied, []);
  assert.deepEqual(pt.fanout, { ok: true, code: 0 });
  // --target ile hedef seçimi; bilinmeyen hedef → çıkış 1 + JSON hata
  const byTarget = run(envC, 'machine', 'pull', '--target', 'windows-1', '--json');
  assert.equal(byTarget.status, EXIT_CODES.OK, byTarget.stderr);
  assert.equal(parseJson(byTarget).target.slug, 'windows-1');
  const badTarget = run(envC, 'machine', 'pull', '--target', 'nope', '--json');
  assert.equal(badTarget.status, EXIT_CODES.FAILED);
  assert.equal(parseJson(badTarget).error, 'unknown-target');
  assert.equal(parseJson(badTarget).mode, 'clone');
});
