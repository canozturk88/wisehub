'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('node:child_process');
const { parseCliArgs, resolveConfig, cmdDoctor, t } = require('../wise-skill-hub.js');

const BIN = path.join(__dirname, '..', 'wise-skill-hub.js');

test('parseCliArgs: değer bayrakları, = formu, boolean ve rest', () => {
  assert.deepEqual(parseCliArgs(['--dir', 'My Hub', '--yes', 'pos']), { flags: { dir: 'My Hub', yes: true }, rest: ['pos'] });
  assert.deepEqual(parseCliArgs(['--lang=tr', '--harnesses', 'claude,cursor', '--dry-run']), { flags: { lang: 'tr', harnesses: 'claude,cursor', 'dry-run': true }, rest: [] });
  assert.deepEqual(parseCliArgs(['--md', 'rapor.md']), { flags: { md: 'rapor.md' }, rest: [] });
});

test('parseCliArgs: değer bayrağı sonraki argüman -- ile başlıyorsa veya yoksa tüketmez (false)', () => {
  assert.deepEqual(parseCliArgs(['--dir', '--yes', 'pos']), { flags: { dir: false, yes: true }, rest: ['pos'] });
  assert.deepEqual(parseCliArgs(['--harnesses', '--lang', 'tr']), { flags: { harnesses: false, lang: 'tr' }, rest: [] });
  assert.deepEqual(parseCliArgs(['--md']), { flags: { md: false }, rest: [] });
  assert.deepEqual(parseCliArgs(['--dir', '--md', '--lang']), { flags: { dir: false, md: false, lang: false }, rest: [] });
});

test('CLI --help: yeni komutlar listelenir, çıkış 0', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  const out = r.stdout;
  for (const k of ['init', 'harnesses', 'hub pull', 'config', 'report', 'check', 'sync', 'apply', 'export-hub', 'import-hub']) {
    assert.ok(out.includes(k), `help ${k} içermeli`);
  }
});

test('CLI bilinmeyen komut: çıkış 1 + mesaj', () => {
  const r = spawnSync(process.execPath, [BIN, 'nope-cmd'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Bilinmeyen'));
});

test('CLI config/harnesses: geçici HOME ile çalışır (gerçek HOME kullanılmaz)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-'));
  fs.mkdirSync(path.join(home, '.claude'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'config'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(r.stdout);
  assert.equal(cfg.hub.root, path.join(home, '.agents'));
  assert.equal(cfg.lang, 'tr');
  const h = spawnSync(process.execPath, [BIN, 'harnesses'], { encoding: 'utf8', env });
  assert.equal(h.status, 0, h.stderr);
  assert.ok(h.stdout.includes('claude') && h.stdout.includes('codex'));
});

test('CLI help/usage dili config lang\'e uyar (en varsayılan, tr seçilebilir)', () => {
  const mk = (lang) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-lang-'));
    fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
    fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: path.join(home, 'hub') }, lang }));
    return { ...process.env, HOME: home, USERPROFILE: home };
  };
  const en = mk('en');
  const hEn = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', env: en });
  assert.equal(hEn.status, 0);
  assert.ok(hEn.stdout.includes('Usage:'));
  assert.ok(!hEn.stdout.includes('Kullanım:'));
  const uEn = spawnSync(process.execPath, [BIN, 'nope'], { encoding: 'utf8', env: en });
  assert.equal(uEn.status, 1);
  assert.ok(uEn.stderr.includes('Unknown command: nope'));
  const tr = mk('tr');
  const hTr = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', env: tr });
  assert.equal(hTr.status, 0);
  assert.ok(hTr.stdout.includes('Kullanım:'));
  const uTr = spawnSync(process.execPath, [BIN, 'nope'], { encoding: 'utf8', env: tr });
  assert.ok(uTr.stderr.includes('Bilinmeyen komut: nope'));
});

test('CLI bozuk config: çıkış 1 + net hata (Review Focus 3)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-bad-'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), '{ bozuk');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'config'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('config.json'));
});

test('CLI ECONFIG: custom harness skillsDir yok → çıkış 1, stack trace yok', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-econfig-'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({
    version: 1,
    hub: { root: path.join(home, 'hub') },
    harnesses: { noDir: { enabled: true } },
  }));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const args of [['harnesses'], ['sync', '--dry-run']]) {
    const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`);
    assert.ok(r.stderr.includes('noDir'), r.stderr);
    assert.ok(!r.stderr.includes('Error:'), `stack dump olmamalı: ${r.stderr}`);
    assert.ok(!/^\s+at /m.test(r.stderr), `stack satırı olmamalı: ${r.stderr}`);
  }
});

test('CLI --help: setup ve scan komutları listelenir', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  for (const k of ['setup list', 'setup install', 'setup publish', 'scan']) assert.ok(r.stdout.includes(k), k);
});

test('CLI setup/scan: geçici HOME ile list + scan --json çalışır', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-m2-'));
  const company = path.join(home, 'company');
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-proj-'));
  writeJson(path.join(proj, 'package.json'), { dependencies: { pg: '^8' } });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const list = spawnSync(process.execPath, [BIN, 'setup', 'list'], { encoding: 'utf8', env });
  assert.equal(list.status, 0, list.stderr);
  assert.ok(list.stdout.includes('postgres'));
  const scan = spawnSync(process.execPath, [BIN, 'scan', proj, '--json'], { encoding: 'utf8', env });
  assert.equal(scan.status, 0, scan.stderr);
  const parsed = JSON.parse(scan.stdout);
  assert.ok(parsed.detectedTags.includes('postgres'));
  assert.equal(parsed.recommendations[0].name, 'postgres');
  const bad = spawnSync(process.execPath, [BIN, 'setup', 'install'], { encoding: 'utf8', env });
  assert.equal(bad.status, 1);
});

test('CLI init: stdin EOF → onay reddedildi sayılır (declined), takılmaz', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-eof-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'init'], { encoding: 'utf8', env, input: '', timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('Declined'), r.stdout);
});

test('parseCliArgs: out ve port değer bayrakları', () => {
  assert.deepEqual(parseCliArgs(['--out', 'dist', '--port', '8080']), { flags: { out: 'dist', port: '8080' }, rest: [] });
  assert.deepEqual(parseCliArgs(['--port=4173']), { flags: { port: '4173' }, rest: [] });
});

test('CLI --help: site ve serve listelenir (M2.5 notu kalktı)', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('site [--out'));
  assert.ok(r.stdout.includes('serve [--port'));
  assert.ok(!r.stdout.includes('M2.5\'te gelecek'));
});

test('CLI site/serve: geçici HOME ile site üretir, geçersiz port 1 döner', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-m25-'));
  const company = path.join(home, 'company');
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const outDir = path.join(home, 'dist');
  const site = spawnSync(process.execPath, [BIN, 'site', '--out', outDir], { encoding: 'utf8', env });
  assert.equal(site.status, 0, site.stderr);
  const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.ok(html.includes('postgres'));
  const serve = spawnSync(process.execPath, [BIN, 'serve', '--port', 'abc'], { encoding: 'utf8', env });
  assert.equal(serve.status, 1);
  assert.ok(serve.stderr.length > 0);
  assert.ok(serve.stderr.includes('abc'), serve.stderr);
});

test('CLI site --out= (boş değer): çıkış 1, kullanım hatası, hiçbir dosya yazılmaz', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-outempty-'));
  const company = path.join(home, 'company');
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-cwd-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'site', '--out='], { cwd, encoding: 'utf8', env });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes('--out'), r.stderr);
  assert.ok(!fs.existsSync(path.join(cwd, 'index.html')));
  assert.ok(!fs.existsSync(path.join(cwd, 'wise-skill-hub-site')));
});

test('CLI doctor: temiz hub --json sözleşmesi; --strict warning exit kodu; harnesses --json', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-doctor-'));
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  const writeTxt = (f, c) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); };
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') }, lang: 'en' });
  writeTxt(path.join(home, 'company', 'skills', 'good', 'SKILL.md'), '---\nname: good\ndescription: Good skill\n---\n\n# Body\n');
  writeJson(path.join(home, 'company', 'setups', 's.json'), { name: 's', description: 'S', recommendedBy: 'ali', tags: ['node'], skills: ['good'], agents: [], mcp: [] });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const ok = spawnSync(process.execPath, [BIN, 'doctor', '--json'], { encoding: 'utf8', env });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.score, 100); assert.equal(parsed.grade, 'A');
  assert.deepEqual(parsed.issues, []);
  assert.deepEqual(Object.keys(parsed).sort(), ['grade', 'issues', 'score', 'summary']);
  assert.deepEqual(Object.keys(parsed.summary).sort(), ['agents', 'errors', 'infos', 'mcp', 'setups', 'skills', 'warnings']);
  // warning'li hub: strict yoksa 0, strict ile 1
  writeJson(path.join(home, 'company', 'setups', 'w.json'), { name: 'w', description: '', recommendedBy: null, tags: [], skills: [], agents: [], mcp: [] });
  const warn = spawnSync(process.execPath, [BIN, 'doctor', '--json'], { encoding: 'utf8', env });
  assert.equal(warn.status, 0);
  const strict = spawnSync(process.execPath, [BIN, 'doctor', '--strict'], { encoding: 'utf8', env });
  assert.equal(strict.status, 1);
  const h = spawnSync(process.execPath, [BIN, 'harnesses', '--json'], { encoding: 'utf8', env });
  assert.equal(h.status, 0, h.stderr);
  const arr = JSON.parse(h.stdout);
  assert.ok(Array.isArray(arr));
  assert.ok(arr.some(x => x.id === 'claude' && x.enabled === true && typeof x.skillsDir === 'string'));
  const help = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', env });
  assert.ok(help.stdout.includes('doctor'));
  const homeTr = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-doctor-tr-'));
  const helpTr = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', env: { ...process.env, HOME: homeTr, USERPROFILE: homeTr } });
  assert.ok(helpTr.stdout.includes('doctor'));
});

test('CLI doctor: hatalı hub insan ve --json modunda exit 1; JSON geçerli ve errors >= 1', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-doctor-err-'));
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') }, lang: 'en' });
  fs.mkdirSync(path.join(home, 'company', 'skills', 'broken'), { recursive: true });
  fs.writeFileSync(path.join(home, 'company', 'skills', 'broken', 'notes.txt'), 'x');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const human = spawnSync(process.execPath, [BIN, 'doctor'], { encoding: 'utf8', env });
  assert.equal(human.status, 1, human.stderr || human.stdout);
  assert.ok(human.stdout.includes('[skill.missing-skill-md]'));
  const json = spawnSync(process.execPath, [BIN, 'doctor', '--json'], { encoding: 'utf8', env });
  assert.equal(json.status, 1, json.stderr || json.stdout);
  const parsed = JSON.parse(json.stdout);
  assert.ok(parsed.summary.errors >= 1);
  assert.ok(parsed.issues.some((i) => i.code === 'skill.missing-skill-md' && i.name === 'broken'));
});

test('cmdDoctor insan çıktısı: en başlık/sağlık/[code]; tr yerelleştirilmiş', () => {
  const mkResolved = (lang) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-doc-human-'));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const company = path.join(home, 'company');
    fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
    fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company }, lang }));
    const skillDir = path.join(company, 'skills', 'broken');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'notes.txt'), 'x');
    return resolveConfig({ homeDir: home });
  };

  const enResolved = mkResolved('en');
  const enLogs = [];
  const enCode = cmdDoctor({ resolved: enResolved, log: (line) => enLogs.push(String(line)) });
  assert.equal(enCode, 1);
  const enOut = enLogs.join('\n');
  assert.ok(enOut.includes(t('en', 'doctor.header', {
    hub: enResolved.paths.hubRoot, skills: 1, agents: 0, mcp: 0, setups: 0,
  })), enOut);
  assert.ok(enOut.includes('Doctor:'));
  assert.ok(enOut.includes('[skill.missing-skill-md]'));
  assert.ok(enOut.includes('Health: 90/100 (A)'), enOut);

  const trResolved = mkResolved('tr');
  const trLogs = [];
  const trCode = cmdDoctor({ resolved: trResolved, log: (line) => trLogs.push(String(line)) });
  assert.equal(trCode, 1);
  const trOut = trLogs.join('\n');
  assert.ok(trOut.includes('Doktor:'), trOut);
  assert.ok(trOut.includes('[skill.missing-skill-md]'), trOut);
  assert.ok(trOut.includes(t('tr', 'doctor.health', { score: 90, grade: 'A', errors: 1, warnings: 0, infos: 0 })), trOut);
  assert.ok(!trOut.includes('Health:'), trOut);
});
