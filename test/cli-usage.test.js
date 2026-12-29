'use strict';
// CLI çerçevesi: komut sonrası --help (hiçbir şey çalıştırmaz), bilinmeyen bayrak/bayrak değeri kullanım hatası (çıkış 2),
// boolean `=` değerleri, --version, yardım dili, --verbose. Tüm spawn'lar geçici HOME + sabit locale ile (hermetik).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const {
  parseCliArgs, HELP, HELP_EN, HELP_TR, EXIT_CODES, cliVersion, formatFatalError, CLI_SPEC,
} = require('../wisehub.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wisehub.js');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const LC_EN = 'en_US.UTF-8';
const LC_TR = 'tr_TR.UTF-8';
const SKILL = '---\nname: demo\ndescription: Demo skill for CLI usage tests\n---\n\nBody\n';

function tmpdir(prefix) { return mkdtemp(path.join(os.tmpdir(), prefix)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function hasStack(text) { return /^\s+at /m.test(text); }

// Geçici HOME + sabit locale. `lang` verilirse user config yazılır (verilmezse legacy mod).
function mkHome({ lang = null, hub = null, skill = true, claude = true, prefix = 'wsh-usage-' } = {}) {
  const home = tmpdir(prefix);
  const hubRoot = hub || (lang ? path.join(home, 'hub') : path.join(home, '.agents'));
  if (lang) writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hubRoot }, lang });
  if (skill) write(path.join(hubRoot, 'skills', 'demo', 'SKILL.md'), SKILL);
  if (claude) fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, LC_ALL: lang === 'tr' ? LC_TR : LC_EN };
  return { home, hub: hubRoot, env };
}

function run(env, ...args) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: ROOT });
}

function isUsageToken(tok) { return /^(\[|<|--)/.test(tok); }

// `wisehub a b <x> [--flag] ...` → komut yolu token'ları ([/< ile başlayanlara kadar).
function pathTokens(usage) {
  const toks = [];
  for (const t of usage.split(/\s{2,}/)[0].split(' ')) { if (isUsageToken(t)) break; toks.push(t); }
  return toks;
}

test('cli-spec: her komut/alt komut EN+TR usage içerir; yollar benzersiz; HELP_* belirtimden üretilir', () => {
  const { COMMANDS } = CLI_SPEC;
  assert.ok(COMMANDS.length >= 60);
  const seen = new Set();
  for (const c of COMMANDS) {
    const key = c.path.join(' ');
    assert.ok(Array.isArray(c.path) && c.path.length >= 1 && c.path.every((p) => /^[a-z][a-z0-9-]*$/.test(p)), key);
    assert.ok(!seen.has(key), `yinelenen yol: ${key}`);
    seen.add(key);
    for (const lang of ['en', 'tr']) {
      assert.equal(typeof c.usage[lang], 'string', `${key} usage.${lang}`);
      assert.ok(c.usage[lang].startsWith(key), `${key} usage.${lang} komut yoluyla başlamalı`);
      assert.ok(HELP_EN.includes(`  wisehub ${c.usage.en}`), `${key} EN yardım satırı eksik`);
      assert.ok(HELP_TR.includes(`  wisehub ${c.usage.tr}`), `${key} TR yardım satırı eksik`);
    }
    for (const f of c.valueFlags || []) assert.ok(CLI_SPEC.ALL_VALUE_FLAGS.has(f), `${key} değer bayrağı ${f}`);
    for (const f of c.booleanFlags || []) assert.ok(CLI_SPEC.ALL_BOOLEAN_FLAGS.has(f), `${key} boolean bayrağı ${f}`);
    for (const f of c.valueFlags || []) assert.ok(!(c.booleanFlags || []).includes(f), `${key} ${f} hem değer hem boolean olamaz`);
    assert.ok(Object.isFrozen(c), `${key} dondurulmalı`);
  }
  assert.equal(HELP_EN, CLI_SPEC.helpText('en'));
  assert.equal(HELP_TR, CLI_SPEC.helpText('tr'));
  assert.equal(HELP, HELP_EN);
  const count = (s) => s.split('\n').filter((l) => l.startsWith('  wisehub ')).length;
  assert.equal(count(HELP_EN), COMMANDS.length);
  assert.equal(count(HELP_TR), COMMANDS.length);
  assert.ok(HELP_EN.includes('aliases: wsh') && HELP_EN.includes('legacy wise-skill-hub'));
  assert.ok(HELP_TR.includes('kısa alias: wsh') && HELP_TR.includes('Kullanım:'));
  assert.deepEqual([...CLI_SPEC.GLOBAL_BOOLEAN_FLAGS], ['help', 'verbose']);
  assert.deepEqual({ ...EXIT_CODES }, { OK: 0, FAILED: 1, USAGE: 2 });
  assert.ok(Object.isFrozen(EXIT_CODES));
});

test('cli-spec: runCli switch\'indeki komutlar ve usage(...) satırları belirtimle uyumlu (drift guard)', () => {
  const src = fs.readFileSync(BIN, 'utf8');
  // Her case komutu belirtimde var.
  const cases = new Set([...src.matchAll(/^\s+case '([a-z][a-z0-9-]*)':/gm)].map((m) => m[1]));
  assert.ok(cases.size >= 25);
  for (const c of cases) assert.ok(CLI_SPEC.COMMAND_NAMES.has(c), `switch case "${c}" cli-spec\'te yok`);
  // init switch dışında ama bilinen komut olmalı.
  assert.ok(CLI_SPEC.COMMAND_NAMES.has('init'));
  // Her usage('wisehub ...') satırı: yol çözülür, geçen bayraklar o komutun allow-list\'inde.
  const usages = [...src.matchAll(/usage\('wisehub ([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(usages.length >= 35, `usage sayısı: ${usages.length}`);
  for (const u of usages) {
    const toks = pathTokens(u);
    const resolved = CLI_SPEC.resolveCommand(toks[0], toks.slice(1));
    assert.ok(resolved, `usage satırı çözülemedi: ${u}`);
    for (const m of u.matchAll(/--([a-z][a-z0-9-]*)/g)) {
      assert.ok(resolved.allowed.has(m[1]), `"${u}" bayrak --${m[1]} ${resolved.command} allow-list\'inde değil`);
    }
    if (!resolved.isGroup) assert.ok(resolved.entry.usage.en.split(/\s{2,}/)[0].replace(/<[^>]*>/g, '<>') === u.split(/\s{2,}/)[0].replace(/<[^>]*>/g, '<>'), `usage metni yardım satırından farklı: ${u}`);
  }
  // Tüm yaprak girdiler runCli üzerinden erişilebilir ( Komut adı + alt komutlar aynı kaynak).
  for (const c of CLI_SPEC.COMMANDS) {
    const r = CLI_SPEC.resolveCommand(c.path[0], c.path.slice(1));
    assert.equal(r && r.command, c.path.join(' '));
  }
});

test('--help komut sonrası: odaklı yardım, çıkış 0, HİÇBİR ŞEY çalıştırılmaz (sync canary + kontrol)', () => {
  // Legacy HOME (<home>/.agents/skills/demo):legacy modda çıktı dili locale'e bağlıdır → dil bağımsız doğrulanır.
  const { home, env } = mkHome();
  const link = path.join(home, '.claude', 'skills', 'demo');
  const r = run(env, 'sync', '--help');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^(Usage|Kullanım):\n/, r.stdout);
  assert.ok(r.stdout.includes('wisehub sync [--dry-run]'));
  assert.ok(!r.stdout.includes('wisehub report'), 'odaklı yardım: diğer komutlar listelenmemeli');
  assert.ok(!fs.existsSync(link), 'sync --help link oluşturmamalı');

  // apply --help: legacy modda `npx skills update` + senkron çalışmaz, yedek dizini açılmaz.
  const a = run(env, 'apply', '--help');
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /^(Usage|Kullanım):\n/, a.stdout);
  assert.ok(/wisehub apply \[--update <id>\]/.test(a.stdout));
  assert.equal(fs.readdirSync(home).filter((n) => n.startsWith('wise-skill-hub-backup-')).length, 0);
  assert.ok(!fs.existsSync(link));

  // Kontrol: gerçek sync aynı HOME'da linki oluşturur (canary anlamlı).
  const real = run(env, 'sync');
  assert.equal(real.status, 0, real.stderr);
  assert.ok(fs.existsSync(link), 'kontrol sync link oluşturmalı');
});

test('--help komut sonrası: init --help config yazmaz; yardım dili config lang\'e uyar (odaklı yardım)', () => {
  const legacy = mkHome({ skill: false, claude: false, prefix: 'wsh-usage-init-' });
  const init = run(legacy.env, 'init', '--help');
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /^(Usage|Kullanım):\n/, init.stdout);
  assert.ok(init.stdout.includes('wisehub init [<hub-url>]'));
  assert.ok(/\b(Setup|Kurulum): /.test(init.stdout), 'init açıklama satırı (iki satırlık yardım)');
  assert.ok(!fs.existsSync(path.join(legacy.home, '.wise-skill-hub', 'config.json')), 'init --help config yazmamalı');

  const en = mkHome({ lang: 'en' });
  const hEn = run(en.env, 'sync', '--help');
  assert.equal(hEn.status, 0);
  assert.ok(hEn.stdout.startsWith('Usage:'));
  assert.ok(!hEn.stdout.includes('Kullanım:'));
  const tr = mkHome({ lang: 'tr' });
  const hTr = run(tr.env, 'sync', '--help');
  assert.equal(hTr.status, 0);
  assert.ok(hTr.stdout.startsWith('Kullanım:'));
  assert.ok(hTr.stdout.includes('Hub→ajan senkronu'));
  // Bilinmeyen komut + --help: yardım değil, bilinmeyen komut hatası (çıkış 2) + tam yardım.
  const unknown = run(en.env, 'nope', '--help');
  assert.equal(unknown.status, EXIT_CODES.USAGE);
  assert.ok(unknown.stderr.includes('Unknown command: nope'));
  assert.ok(unknown.stderr.includes('Usage:'));
  assert.equal(unknown.stdout, '');
  // `help` tek başına geriye uyumlu: tam yardım, çıkış 0.
  const plain = run(en.env, 'help');
  assert.equal(plain.status, 0);
  assert.ok(plain.stdout.includes('wisehub report') && plain.stdout.includes('wisehub sync'));
});

test('--help alt komut sonrası: ilgili satır + kardeş alt komut ipucu; grupta tüm alt komutlar; bilinmeyen alt komut üst komuta düşer', () => {
  const { env } = mkHome({ lang: 'en' });
  const show = run(env, 'registry', 'queue', 'show', '--help');
  assert.equal(show.status, 0, show.stderr);
  assert.ok(show.stdout.includes('wisehub registry queue show <id> [--json]'));
  assert.ok(show.stdout.includes('Other subcommands of "wisehub registry queue": list, approve, reject, prune'));
  assert.ok(!show.stdout.includes('wisehub registry queue list'), 'yalnız istenen alt komutun satırı');

  const trShow = run(mkHome({ lang: 'tr' }).env, 'registry', 'queue', 'show', '--help');
  assert.ok(trShow.stdout.startsWith('Kullanım:'));
  assert.ok(trShow.stdout.includes('"wisehub registry queue" için diğer alt komutlar: list, approve, reject, prune'));

  const group = run(env, 'mcp', '--help');
  assert.equal(group.status, 0);
  for (const sub of ['mcp list', 'mcp doctor', 'mcp test']) assert.ok(group.stdout.includes(`wisehub ${sub}`), sub);
  assert.ok(!group.stdout.includes('Other subcommands'), 'üst düzey komutta kardeş ipucu yok');
  assert.ok(!group.stdout.includes('wisehub report'));

  // Bilinmeyen alt komut: üst komutun yardımı (çıkış 0), hata değil.
  const fallback = run(env, 'mcp', 'nope', '--help');
  assert.equal(fallback.status, 0);
  assert.equal(fallback.stdout, group.stdout);

  // İkinci seviye grup: kendi alt komutları + üst komuttaki kardeşler.
  const queue = run(env, 'registry', 'queue', '--help');
  assert.equal(queue.status, 0);
  assert.ok(queue.stdout.includes('wisehub registry queue reject'));
  assert.ok(queue.stdout.includes('Other subcommands of "wisehub registry": index, serve, audit, gate, submit, history, keygen, sign, trust-key, verify-signature, stats'));

  // Kısa form -h ve bayraklarla karışık sıra da yardım sayılır.
  const short = run(env, 'sync', '-h');
  assert.equal(short.status, 0);
  assert.ok(short.stdout.startsWith('Usage:'));
  const mixed = run(env, 'hooks', 'status', '--json', '--help');
  assert.equal(mixed.status, 0);
  assert.ok(mixed.stdout.includes('wisehub hooks status [--harness <id>] [--json]'));
  assert.ok(mixed.stdout.includes('Other subcommands of "wisehub hooks": list, install, remove'));
});

test('bilinmeyen bayrak: çıkış 2, EN/TR mesaj, hiçbir şey çalıştırılmaz (sync canary)', () => {
  const { home, env } = mkHome({ lang: 'en' });
  const link = path.join(home, '.claude', 'skills', 'demo');
  const r = run(env, 'sync', '--dryrun');
  assert.equal(r.status, EXIT_CODES.USAGE);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), 'Unknown flag "--dryrun" for command "sync". Run "wisehub sync --help".');
  assert.ok(!fs.existsSync(link), 'bilinmeyen bayrakla sync çalışmamalı');

  // Alt komut: allow-list o alt komutunkidir (hooks status --apply'yi tanımaz).
  const sub = run(env, 'hooks', 'status', '--apply');
  assert.equal(sub.status, 2);
  assert.equal(sub.stderr.trim(), 'Unknown flag "--apply" for command "hooks status". Run "wisehub hooks status --help".');
  // Grup (alt komut yok / bilinmeyen alt komut): alt ağacın birleşimi; dışındaki bayrak reddedilir.
  const group = run(env, 'mcp', '--strict');
  assert.equal(group.status, 2);
  assert.equal(group.stderr.trim(), 'Unknown flag "--strict" for command "mcp". Run "wisehub mcp --help".');
  const groupUnknownSub = run(env, 'registry', 'list', '--foo');
  assert.equal(groupUnknownSub.status, 2);
  assert.ok(groupUnknownSub.stderr.includes('for command "registry".'));
  // Grup + geçerli bayrak + bilinmeyen alt komut → bayrak hatası değil, alt komut usage hatası (çıkış 2).
  const subUsage = run(env, 'mcp', 'nope', '--json');
  assert.equal(subUsage.status, 2);
  assert.ok(subUsage.stderr.startsWith('Usage: wisehub mcp <list|doctor|test|remove|export> ...'), subUsage.stderr);

  // Global --verbose her komutta kabul edilir.
  assert.equal(run(env, 'config', '--verbose').status, 0);

  // TR mesaj config lang'e uyar.
  const tr = run(mkHome({ lang: 'tr' }).env, 'sync', '--dryrun');
  assert.equal(tr.status, 2);
  assert.equal(tr.stderr.trim(), '"sync" komutu için bilinmeyen bayrak "--dryrun". "wisehub sync --help" çalıştırın.');

  // init: bayrak doğrulaması config çözümlemeden önce; --foo reddedilir, config yazılmaz (legacy modda dil locale'e bağlı → dil bağımsız).
  const initHome = mkHome({ skill: false, claude: false, prefix: 'wsh-usage-initflag-' });
  const init = run(initHome.env, 'init', '--foo');
  assert.equal(init.status, 2);
  assert.ok(init.stderr.includes('"--foo"') && init.stderr.includes('"init"') && init.stderr.includes('wisehub init --help'), init.stderr);
  assert.ok(!fs.existsSync(path.join(initHome.home, '.wise-skill-hub', 'config.json')));
});

test('parseCliArgs: boolean bayrakta = değeri gerçek boolean olur (true|false|1|0|yes|no|on|off)', () => {
  for (const [token, key, expected] of [
    ['--apply=false', 'apply', false], ['--dry-run=false', 'dry-run', false], ['--json=false', 'json', false],
    ['--yes=0', 'yes', false], ['--json=no', 'json', false], ['--apply=off', 'apply', false],
    ['--apply=true', 'apply', true], ['--json=1', 'json', true], ['--yes=yes', 'yes', true], ['--apply=on', 'apply', true],
    ['--json=TRUE', 'json', true], ['--yes=FALSE', 'yes', false],
  ]) {
    const r = parseCliArgs([token]);
    assert.equal(r.flags[key], expected, token);
    assert.equal(typeof r.flags[key], 'boolean', token);
    assert.deepEqual(r.errors, [], token);
    assert.deepEqual(r.rest, [], token);
  }
  // Boolean bayrakta geçersiz değer: ham değer + errors (runCli çıkış 2 verir).
  const bad = parseCliArgs(['--apply=maybe']);
  assert.equal(bad.flags.apply, 'maybe');
  assert.deepEqual(bad.errors, [{ kind: 'invalid-boolean', flag: 'apply', value: 'maybe' }]);
  const two = parseCliArgs(['--apply=false', '--json=maybe', 'pos']);
  assert.equal(two.flags.apply, false);
  assert.deepEqual(two.errors, [{ kind: 'invalid-boolean', flag: 'json', value: 'maybe' }]);
  assert.deepEqual(two.rest, ['pos']);
  // Değer bayrakları değişmez: `=` değeri string kalır, komut çalıştırmadan sayıya/bool'a çevrilmez.
  assert.equal(parseCliArgs(['--lang=tr']).flags.lang, 'tr');
  assert.equal(parseCliArgs(['--lang=false']).flags.lang, 'false');
  assert.equal(parseCliArgs(['--port=8080']).flags.port, '8080');
  assert.equal(parseCliArgs(['--timeout', '2500']).flags.timeout, '2500');
  assert.deepEqual(parseCliArgs(['--port=4173']).errors, []);
  // Bilinmeyen anahtar: geriye uyumlu (true / ham string), parse hatası yok; reddi komut allow-list'inde.
  assert.deepEqual(parseCliArgs(['--foo']), { flags: { foo: true }, rest: [], errors: [] });
  assert.deepEqual(parseCliArgs(['--foo=bar']), { flags: { foo: 'bar' }, rest: [], errors: [] });
  assert.deepEqual(parseCliArgs(), { flags: {}, rest: [], errors: [] });
});

test('--apply=false gerçek önizleme: profile create --apply=false --json dosya yazmaz; --apply=maybe çıkış 2', () => {
  const { home, hub, env } = mkHome({ lang: 'en' });
  const project = path.join(home, 'project');
  writeJson(path.join(project, 'package.json'), { dependencies: { react: '^18' } });
  writeJson(path.join(project, 'tsconfig.json'), {});
  const target = path.join(hub, 'profiles', 'front.json');

  const preview = run(env, 'profile', 'create', 'front', project, '--apply=false', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).applied, false, '--apply=false uygulanmamalı');
  assert.ok(!fs.existsSync(target), '--apply=false profil dosyası yazmamalı');

  const applied = run(env, 'profile', 'create', 'front', project, '--apply', '--json');
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).applied, true);
  assert.ok(fs.existsSync(target));

  const maybe = run(env, 'lock', '--apply=maybe', '--json');
  assert.equal(maybe.status, EXIT_CODES.USAGE);
  assert.equal(maybe.stderr.trim(), 'Invalid value "maybe" for boolean flag "--apply" (expected true|false|1|0|yes|no|on|off). Run "wisehub lock --help".');
  assert.ok(!fs.existsSync(path.join(hub, 'hub.lock.json')), 'geçersiz bayrak değeriyle komut çalışmamalı');
  assert.equal(maybe.stdout, '');

  const trMaybe = run(mkHome({ lang: 'tr' }).env, 'lock', '--apply=maybe');
  assert.equal(trMaybe.status, 2);
  assert.equal(trMaybe.stderr.trim(), '"--apply" boolean bayrağı için geçersiz değer "maybe" (beklenen true|false|1|0|yes|no|on|off). "wisehub lock --help" çalıştırın.');

  // --help=false yardım değildir: komut normal çalışır.
  const notHelp = run(env, 'sync', '--help=false', '--dry-run');
  assert.equal(notHelp.status, 0, notHelp.stderr);
  assert.ok(!notHelp.stdout.startsWith('Usage:'));
});

test('--version / -v: package.json sürümü, çıkış 0, config/hub okunmaz (bozuk config bile engellemez)', () => {
  const broken = tmpdir('wsh-usage-ver-');
  write(path.join(broken, '.wise-skill-hub', 'config.json'), '{ bozuk');
  const env = { ...process.env, HOME: broken, USERPROFILE: broken, LC_ALL: LC_EN };
  for (const args of [['--version'], ['-v']]) {
    const r = run(env, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `wisehub ${PKG.version}\n`);
    assert.equal(r.stderr, '');
  }
  assert.equal(cliVersion(), PKG.version);
  // Kontrol: aynı HOME'da config okuyan komut başarısız olur; `version` alt komutu hub uyumluluk kontrolü yapar.
  assert.equal(run(env, 'config').status, 1);
  assert.equal(run(env, 'version', '--json').status, 1);
  // Komut sonrası --version global bayrak değil: bilinmeyen bayrak.
  const after = run(mkHome({ lang: 'en' }).env, 'sync', '--version');
  assert.equal(after.status, 2);
  assert.ok(after.stderr.includes('Unknown flag "--version" for command "sync".'));
});

test('çıkış kodları: kullanım hataları 2 (eksik pozisyonel / bilinmeyen alt komut / boş değer bayrağı), komut sorunu 1, başarı 0', () => {
  const { env } = mkHome({ lang: 'en' });
  const usageErrors = [
    ['collection'], ['collection', 'update'], ['collection', 'add'], ['hub'], ['setup'], ['setup', 'show'], ['setup', 'install'], ['setup', 'uninstall'], ['setup', 'publish'],
    ['setup', 'nope'], ['mcp'], ['mcp', 'test'], ['mcp', 'remove'], ['hooks'], ['hooks', 'nope'], ['hooks', '--harness'], ['security'], ['security', 'nope'],
    ['snapshot'], ['snapshot', 'show'], ['snapshot', 'verify'], ['snapshot', 'restore'], ['snapshot', 'nope'],
    ['backup'], ['backup', 'nope'], ['skill-set'], ['skill-set', 'show'], ['skill-set', 'nope'],
    ['deps'], ['deps', 'tree'], ['deps', 'nope'], ['profile'], ['profile', 'show'], ['profile', 'create'], ['profile', 'nope'],
    ['env'], ['env', 'compare'], ['env', 'nope'], ['project'], ['project', 'apply'], ['project', 'nope'],
    ['registry'], ['registry', 'nope'], ['registry', 'history'], ['registry', 'trust-key'], ['registry', 'submit'],
    ['registry', 'queue'], ['registry', 'queue', 'show'], ['registry', 'queue', 'approve'], ['registry', 'queue', 'reject'], ['registry', 'queue', 'nope'],
    ['site', '--out='], ['hub', 'pull', '--key'], ['registry', 'verify-signature', '--key'],
  ];
  for (const args of usageErrors) {
    const r = run(env, ...args);
    assert.equal(r.status, EXIT_CODES.USAGE, `${args.join(' ')}: çıkış 2 olmalı (${r.status}) ${r.stderr}`);
    assert.ok(r.stderr.includes('Usage: wisehub '), `${args.join(' ')}: usage satırı yok: ${r.stderr}`);
    assert.equal(r.stdout, '', `${args.join(' ')}: stdout boş olmalı`);
  }
  // Çıplak/boş değer bayrağı (CLI katmanında reddedilir): çıkış 2, komut çalışmaz (probe yok).
  for (const flag of ['--timeout', '--timeout=']) {
    const r = run(env, 'mcp', 'test', 'x', flag);
    assert.equal(r.status, EXIT_CODES.USAGE, flag);
    assert.ok(r.stderr.includes('Invalid timeout'), r.stderr);
  }
  // Komut çalıştı ve sorun buldu → 1 (değer doğrulaması komut içinde). Başarı/önizleme → 0.
  assert.equal(run(env, 'mcp', 'test', 'x', '--timeout', 'abc').status, EXIT_CODES.FAILED);
  assert.equal(run(env, 'deps', 'tree', 'nope').status, EXIT_CODES.FAILED);
  assert.equal(run(env, 'mcp', 'test', 'yok').status, EXIT_CODES.FAILED);
  assert.equal(run(env, 'eval', 'nope').status, EXIT_CODES.FAILED);
  assert.equal(run(env, 'version').status, EXIT_CODES.OK);
  assert.equal(run(env, 'lock', '--json').status, EXIT_CODES.OK);
  assert.equal(run(env, 'config').status, EXIT_CODES.OK);
});

test('--verbose: beklenmeyen exception stack trace basar; olmadan mesaj + ipucu; çıkış 1 korunur (console.log enjeksiyonu)', () => {
  // Enjeksiyon: preload console.log'u fırlatır → ilk yazdıran komut (`config`) runCli'den yakalanmadan yükselir
  // (ECONFIG/EINVALID değil) → giriş noktası raporlar. Komut içi hata yakalamadan bağımsız, deterministik.
  const mkInjected = (lang) => {
    const { env } = mkHome({ lang, claude: false, prefix: 'wsh-usage-inject-' });
    const preload = path.join(tmpdir('wsh-usage-preload-'), 'throw-on-log.cjs').replace(/\\/g, '/');
    write(preload, "'use strict';\nconsole.log = () => { throw new Error('injected-boom'); };\n");
    return { env: { ...env, NODE_OPTIONS: `--require "${preload}"` } };
  };
  const plain = run(mkInjected('en').env, 'config');
  assert.equal(plain.status, EXIT_CODES.FAILED);
  assert.equal(plain.stderr, `injected-boom\nRun with --verbose for details.\n`);
  assert.ok(!hasStack(plain.stderr), `--verbose olmadan stack basılmamalı: ${plain.stderr}`);
  assert.equal(plain.stdout, '');

  const verbose = run(mkInjected('en').env, 'config', '--verbose');
  assert.equal(verbose.status, EXIT_CODES.FAILED);
  assert.ok(hasStack(verbose.stderr), `--verbose ile stack basılmalı: ${verbose.stderr}`);
  assert.ok(verbose.stderr.includes('injected-boom'));
  assert.ok(!verbose.stderr.includes('Run with --verbose'), verbose.stderr);

  const tr = run(mkInjected('tr').env, 'config');
  assert.equal(tr.status, 1);
  assert.equal(tr.stderr, `injected-boom\nAyrıntılar için --verbose ile çalıştırın.\n`);
  assert.ok(!hasStack(tr.stderr));

  // Beklenen hatalar (ECONFIG) --verbose ile de stack basmaz.
  const broken = tmpdir('wsh-usage-econfig-');
  write(path.join(broken, '.wise-skill-hub', 'config.json'), '{ bozuk');
  const econfig = run({ ...process.env, HOME: broken, USERPROFILE: broken, LC_ALL: LC_EN }, 'config', '--verbose');
  assert.equal(econfig.status, 1);
  assert.ok(!hasStack(econfig.stderr) && !econfig.stderr.includes('--verbose for details'), econfig.stderr);
});

test('formatFatalError: --verbose → stack; aksi halde mesaj + EN/TR ipucu', () => {
  const err = new Error('boom');
  assert.deepEqual(formatFatalError(err, { verbose: false, lang: 'en' }), ['boom', 'Run with --verbose for details.']);
  assert.deepEqual(formatFatalError(err, { verbose: false, lang: 'tr' }), ['boom', 'Ayrıntılar için --verbose ile çalıştırın.']);
  assert.deepEqual(formatFatalError(err), ['boom', 'Run with --verbose for details.']);
  const [stack] = formatFatalError(err, { verbose: true, lang: 'en' });
  assert.ok(stack.includes('boom') && hasStack(stack), stack);
  assert.deepEqual(formatFatalError(' Plain string ', { verbose: true }), [' Plain string ']);
  assert.deepEqual(formatFatalError(null), ['null', 'Run with --verbose for details.']);
  assert.deepEqual(formatFatalError({ message: 'with message' }), ['with message', 'Run with --verbose for details.']);
});
