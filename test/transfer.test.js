'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { cmdExportHub, cmdImportHub } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-transfer-')); }
function mkSkill(dir, name, content) {
  const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), content);
}

function bsdtarLike(calls, { createArchive = false, extractDir = false } = {}) {
  return (args) => {
    calls.push(args);
    if (args.includes('--force-local')) return { status: 1, stdout: '', stderr: 'tar: Option --force-local is not supported' };
    if (createArchive && args[0] === '-czf') fs.writeFileSync(args[1], 'fake-archive');
    if (extractDir && args[0] === '-xzf') {
      const target = args[args.indexOf('-C') + 1];
      mkSkill(path.join(target, 'hub'), 'S', 'icerik');
    }
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('export-hub: tar (yerine koyma) mantıksal argümanları tek çağrıda alır — arşiv, -C dizini, üye adı; --force-local yok', () => {
  const root = tmpdir(); const hub = path.join(root, 'hub'); mkSkill(hub, 'A', 'a');
  const out = path.join(root, 'e.tar.gz'); const calls = [];
  const code = cmdExportHub({ hubDir: hub, lockFile: path.join(root, 'lock.json'), out, tarImpl: bsdtarLike(calls, { createArchive: true }) });
  assert.equal(code, 0);
  assert.deepEqual(calls, [['-czf', out, '-C', root, 'hub']], 'her platformda aynı mantıksal argümanlar');
});

test('import-hub: tar mantıksal argümanlarını alır; açma dizini önceden oluşturulur; tar başarısızsa çıkış 1 (yeniden deneme yok)', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const calls = [];
  let dirExistedAtCall = null;
  const code = cmdImportHub(file, {
    apply: false, hubDir: path.join(root, 'hub2'), lockFile: path.join(root, 'lock.json'),
    tarImpl: (args) => {
      calls.push(args);
      dirExistedAtCall = fs.existsSync(args[args.indexOf('-C') + 1]);
      mkSkill(path.join(args[args.indexOf('-C') + 1], 'hub'), 'S', 'icerik');
      return { status: 0, stdout: '', stderr: '' };
    },
    syncImpl: () => 0,
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '-xzf');
  assert.equal(calls[0][1], file);
  assert.equal(calls[0][2], '-C');
  assert.equal(dirExistedAtCall, true, 'açma dizini tar çalışmadan önce vardır');
  const failCalls = [];
  const noFile = path.join(root, 'yok.tar.gz'); fs.writeFileSync(noFile, 'x');
  const failCode = cmdImportHub(noFile, {
    apply: false, hubDir: path.join(root, 'hub3'), lockFile: path.join(root, 'lock.json'),
    tarImpl: (args) => { failCalls.push(args); return { status: 1, stderr: 'boom' }; }, syncImpl: () => 0,
  });
  assert.equal(failCode, 1);
  assert.equal(failCalls.length, 1, 'yeniden deneme yok');
});

test('import-hub: protectedNames parametresi verilen seti kullanır', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const hub2 = path.join(root, 'hub2');
  const code = cmdImportHub(file, {
    apply: true, hubDir: hub2, lockFile: path.join(root, 'lock.json'), backupDir: path.join(root, 'bk'),
    protectedNames: new Set(['gizli']),
    tarImpl: (args) => {
      if (args.includes('--force-local')) return { status: 1, stderr: 'tar: Option --force-local is not supported' };
      const target = args[args.indexOf('-C') + 1];
      mkSkill(path.join(target, 'hub'), 'gizli', 'g'); mkSkill(path.join(target, 'hub'), 'normal', 'n');
      return { status: 0, stdout: '', stderr: '' };
    },
    syncImpl: () => 0,
  });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(hub2, 'gizli')), 'protectedNames içindeki kopyalanmadı');
  assert.ok(fs.existsSync(path.join(hub2, 'normal', 'SKILL.md')), 'diğer kalem kopyalandı');
});

// --- 1.20 (H20): symlink reddi, bütünlük manifesti, --json, --no-verify ---

const { cmdExportHub: exportHub, cmdImportHub: importHub } = require('../wisehub.js');
const { buildManifest, MANIFEST_NAME } = require('../src/transfer.js');
const crypto = require('crypto');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function mkLink(target, link) { fs.mkdirSync(path.dirname(link), { recursive: true }); fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); }

test('export-hub --json: arşive .wisehub-manifest.json yazılır (sha256+size), geçici dosyalar temizlenir', () => {
  const root = tmpdir(); const hub = path.join(root, 'hub'); mkSkill(hub, 'A', 'a'); mkSkill(hub, 'B', 'b');
  fs.writeFileSync(path.join(root, 'lock.json'), JSON.stringify({ skills: { A: {} } }));
  let manifestAtTar = null;
  const tarImpl = (args) => {
    if (args.includes('--force-local')) return { status: 1, stdout: '', stderr: 'no force-local' };
    manifestAtTar = JSON.parse(fs.readFileSync(path.join(hub, MANIFEST_NAME), 'utf8'));
    fs.writeFileSync(args[1], 'fake');
    return { status: 0, stdout: '', stderr: '' };
  };
  const out = [];
  const code = exportHub({ hubDir: hub, lockFile: path.join(root, 'lock.json'), out: path.join(root, 'e.tar.gz'), tarImpl, json: true, lang: 'en', log: (...a) => out.push(a.join(' ')) });
  assert.equal(code, 0);
  const parsed = JSON.parse(out.join('\n'));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.skills, 2);
  assert.equal(parsed.lockIncluded, true);
  assert.equal(parsed.manifest.version, 1);
  assert.deepEqual(manifestAtTar.files.map((f) => f.path), ['.skill-lock-export.json', 'A/SKILL.md', 'B/SKILL.md']);
  assert.equal(manifestAtTar.files[1].sha256, sha('a'));
  assert.equal(manifestAtTar.files[1].size, 1);
  assert.ok(!fs.existsSync(path.join(hub, MANIFEST_NAME)) && !fs.existsSync(path.join(hub, '.skill-lock-export.json')), 'geçici dosyalar silindi');
  assert.deepEqual(buildManifest(hub).files.map((f) => f.path), ['A/SKILL.md', 'B/SKILL.md']);
});

function extractTree(tree, { manifest = null, lock = null } = {}) {
  return (args) => {
    if (args.includes('--force-local')) return { status: 1, stdout: '', stderr: 'no force-local' };
    const target = args[args.indexOf('-C') + 1];
    for (const [rel, content] of Object.entries(tree)) {
      if (content && typeof content === 'object' && typeof content.link === 'string') { mkLink(content.link, path.join(target, 'hub', rel)); continue; }
      fs.mkdirSync(path.dirname(path.join(target, 'hub', rel)), { recursive: true });
      fs.writeFileSync(path.join(target, 'hub', rel), content);
    }
    if (manifest) fs.writeFileSync(path.join(target, 'hub', MANIFEST_NAME), JSON.stringify(manifest));
    if (lock) fs.writeFileSync(path.join(target, 'hub', '.skill-lock-export.json'), JSON.stringify(lock));
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('import-hub: arşivdeki symlink → skipped-symlink (skill içe aktarılmaz), üst girdi symlink ise archive reddedilir, .git atlanır', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const hub2 = path.join(root, 'hub2');
  const tree = { 'ok/SKILL.md': 'ok', 'bad/SKILL.md': 'bad', 'bad/link': { link: path.join(root, 'elsewhere') }, '.git/HEAD': 'ref' };
  fs.mkdirSync(path.join(root, 'elsewhere'), { recursive: true });
  const out = [];
  const code = importHub(file, { apply: true, hubDir: hub2, lockFile: path.join(root, 'lock.json'), backupDir: path.join(root, 'bk'), tarImpl: extractTree(tree), syncImpl: () => 0, lang: 'en', log: (...a) => out.push(a.join(' ')) });
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(hub2, 'ok', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(hub2, 'bad')), 'symlink içeren skill içe aktarılmadı');
  assert.ok(!fs.existsSync(path.join(hub2, '.git')), '.git skill değil');
  const text = out.join('\n');
  assert.ok(text.includes('skipped-symlink: 1'), text);
  assert.ok(text.includes('symlink/non-regular entries in the archive were not imported (skipped-symlink): bad'));
  assert.ok(text.includes('no integrity manifest'), 'manifest yok → uyarı');
  const j = [];
  const topTar = (args) => {
    if (args.includes('--force-local')) return { status: 1, stdout: '', stderr: '' };
    const target = args[args.indexOf('-C') + 1];
    mkLink(path.join(root, 'elsewhere'), path.join(target, 'hub'));
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.equal(importHub(file, { apply: true, hubDir: path.join(root, 'hub3'), lockFile: path.join(root, 'l.json'), tarImpl: topTar, syncImpl: () => 0, lang: 'en', log: () => {}, errorLog: (...a) => j.push(a.join(' ')) }), 1);
  assert.ok(j.join('\n').includes('Top-level archive entry is a symlink'));
  assert.ok(!fs.existsSync(path.join(root, 'hub3')));
});

test('import-hub bütünlük: manifest eşleşirse verified; uyuşmazlıkta reddedilir (--no-verify ile devam); --json çıktı', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const tree = { 'A/SKILL.md': 'aaa', 'B/SKILL.md': 'bbb' };
  const good = { version: 1, generatedAt: '2026-12-26T00:00:00.000Z', files: [
    { path: 'A/SKILL.md', sha256: sha('aaa'), size: 3 }, { path: 'B/SKILL.md', sha256: sha('bbb'), size: 3 },
  ] };
  const hub2 = path.join(root, 'hub2');
  const okJ = [];
  assert.equal(importHub(file, { apply: false, hubDir: hub2, lockFile: path.join(root, 'l.json'), tarImpl: extractTree(tree, { manifest: good }), syncImpl: () => 0, json: true, lang: 'en', log: (...a) => okJ.push(a.join(' ')) }), 0);
  const okParsed = JSON.parse(okJ.join('\n'));
  assert.equal(okParsed.applied, false);
  assert.equal(okParsed.integrity.status, 'verified');
  assert.equal(okParsed.integrity.files, 2);
  assert.deepEqual(okParsed.missing, ['A', 'B']);
  const tampered = { ...good, files: [{ path: 'A/SKILL.md', sha256: sha('xxx'), size: 3 }, good.files[1]] };
  const badOut = [];
  const code = importHub(file, { apply: true, hubDir: hub2, lockFile: path.join(root, 'l.json'), backupDir: path.join(root, 'bk'), tarImpl: extractTree(tree, { manifest: tampered }), syncImpl: () => 0, lang: 'en', log: (...a) => badOut.push(a.join(' ')) });
  assert.equal(code, 1, 'uyuşmazlık → reddedilir');
  assert.ok(badOut.join('\n').includes('Integrity verification failed: 1 problem(s)'));
  assert.ok(badOut.join('\n').includes('A/SKILL.md: hash'));
  assert.ok(!fs.existsSync(hub2), 'ret durumunda hiçbir şey yazılmaz');
  const noVerify = [];
  assert.equal(importHub(file, { apply: true, hubDir: hub2, lockFile: path.join(root, 'l.json'), backupDir: path.join(root, 'bk'), tarImpl: extractTree(tree, { manifest: tampered }), syncImpl: () => 0, noVerify: true, json: true, lang: 'en', log: (...a) => noVerify.push(a.join(' ')) }), 0);
  const nv = JSON.parse(noVerify.join('\n'));
  assert.equal(nv.integrity.status, 'mismatch');
  assert.deepEqual(nv.imported, ['A', 'B']);
  assert.ok(fs.existsSync(path.join(hub2, 'A', 'SKILL.md')));
  const missingEntry = { ...good, files: [...good.files, { path: 'C/SKILL.md', sha256: sha('c'), size: 1 }] };
  const mOut = [];
  assert.equal(importHub(file, { apply: true, hubDir: path.join(root, 'hub9'), lockFile: path.join(root, 'l.json'), tarImpl: extractTree(tree, { manifest: missingEntry }), syncImpl: () => 0, lang: 'en', log: (...a) => mOut.push(a.join(' ')) }), 1);
  assert.ok(mOut.join('\n').includes('C/SKILL.md: missing'));
  const badJson = [];
  assert.equal(importHub(file, { apply: true, hubDir: path.join(root, 'hub9'), lockFile: path.join(root, 'l.json'), tarImpl: (args) => { const r = extractTree(tree)(args); if (r.status === 0) fs.writeFileSync(path.join(args[args.indexOf('-C') + 1], 'hub', MANIFEST_NAME), '{ bozuk'); return r; }, syncImpl: () => 0, json: true, lang: 'en', log: (...a) => badJson.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(badJson.join('\n')).integrity.problems[0].reason, 'invalid-json');
  const usage = [];
  assert.equal(importHub(undefined, { lang: 'en', errorLog: (...a) => usage.push(a.join(' ')) }), 1);
  assert.ok(usage.join('\n').includes('Usage: wisehub import-hub <file> [--apply]'));
});

// --- Gerçek tar çağrısı: tar'a yol argümanı verilmez. Windows bsdtar yalnız sistem kod sayfasındaki karakterleri
// çözer (İngilizce Windows'ta `ğ/ı/ş/İ` → "Failed to open"); Git'in GNU tar'ı `C:` önekini uzak sunucu sanır ve
// ters eğik çizgili `-C` yolunu bazı klasörlerde açamaz. Dizin cwd ile, arşiv dosya tanıtıcısıyla taşınır. ---
const USER = '\u00c7a\u011fla \u015eehir'; // "Çağla Şehir"

test('gerçek tar çağrısı: komut satırında yol yok — dizin cwd, arşiv stdout/stdin dosya tanıtıcısı; başarısız create arşiv bırakmaz', () => {
  const { runTar } = require('../src/transfer.js');
  const root = tmpdir();
  const dir = path.join(root, USER, 'makine 1');
  const archive = path.join(root, USER, 'yedek', 'export.tar.gz');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  const seen = [];
  const runner = (cmd, args, opts) => {
    seen.push({ cmd, args, cwd: opts.cwd, stdio: opts.stdio.map((s) => (typeof s === 'number' ? 'fd' : s)) });
    if (args[0] === '-czf') fs.writeSync(opts.stdio[1], 'ARCHIVE');
    return { ok: true, status: 0, signal: null, stdout: '', stderr: '', error: null, timedOut: false };
  };

  assert.equal(runTar(['-czf', archive, '-C', dir, 'hub'], { runner }).status, 0);
  assert.deepEqual(seen[0], { cmd: 'tar', args: ['-czf', '-', 'hub'], cwd: dir, stdio: ['ignore', 'fd', 'pipe'] });
  assert.equal(fs.readFileSync(archive, 'utf8'), 'ARCHIVE', 'arşiv stdouttan dosyaya yazıldı');

  assert.equal(runTar(['-xzf', archive, '-C', dir], { runner }).status, 0);
  assert.deepEqual(seen[1], { cmd: 'tar', args: ['-xzf', '-'], cwd: dir, stdio: ['fd', 'pipe', 'pipe'] });
  assert.deepEqual(fs.readdirSync(dir), [], 'açma dizininde dosya kopyası yok');

  // tar başarısız: bu çağrının açtığı arşiv geride kalmaz; daha önce var olan arşive dokunulmaz.
  fs.rmSync(archive);
  const failing = () => ({ ok: false, status: 2, signal: null, stdout: '', stderr: 'boom', error: null, timedOut: false });
  assert.equal(runTar(['-czf', archive, '-C', dir, 'hub'], { runner: failing }).status, 2);
  assert.ok(!fs.existsSync(archive));
  fs.writeFileSync(archive, 'OLD');
  runTar(['-czf', archive, '-C', dir, 'hub'], { runner: failing });
  assert.equal(fs.readFileSync(archive, 'utf8'), 'OLD', 'önceden var olan dosya tar yüzünden silinmez (artık boş/yarım olabilir)');

  // Arşiv açılamıyorsa tar hiç çalıştırılmaz; hata tar hatası gibi döner.
  const before = seen.length;
  const missing = runTar(['-xzf', path.join(root, 'yok.tar.gz'), '-C', dir], { runner });
  assert.equal(missing.status, null);
  assert.equal(seen.length, before);
  fs.rmSync(root, { recursive: true, force: true });
});

test('export-hub: çıktı klasörü yoksa açık mesajla çıkar (1), tar çalıştırmaz ve hub\'a dokunmaz', () => {
  const root = tmpdir(); const hub = path.join(root, 'hub'); mkSkill(hub, 'A', 'a');
  const errs = [];
  const code = cmdExportHub({
    hubDir: hub, lockFile: path.join(root, 'lock.json'), out: path.join(root, 'yok', 'e.tar.gz'), lang: 'en',
    tarImpl: () => { assert.fail('tar çalışmamalı'); }, log: () => {}, errorLog: (m) => errs.push(m),
  });
  assert.equal(code, 1);
  assert.deepEqual(errs, ['Output folder not found: ' + path.join(root, 'yok') + ' — create it first']);
  assert.ok(!fs.existsSync(path.join(root, 'yok')), 'klasör kendiliğinden oluşturulmaz');
  assert.ok(!fs.existsSync(path.join(hub, '.wisehub-manifest.json')), 'hub\'a geçici dosya yazılmaz');
});

test('export-hub + import-hub --apply: gerçek tar ve ASCII dışı yol (Türkçe kullanıcı adı) ile uçtan uca', () => {
  const root = tmpdir();
  const user = path.join(root, USER);
  const hub1 = path.join(user, 'makine 1', 'hub'); mkSkill(hub1, 'X', 'X-i\u00e7erik'); mkSkill(hub1, 'Y', 'Y-v1');
  const out = path.join(user, 'yedek', 'export.tar.gz'); fs.mkdirSync(path.dirname(out), { recursive: true });
  const errs = [];
  const ec = cmdExportHub({
    hubDir: hub1, lockFile: path.join(user, 'makine 1', '.skill-lock.json'), homeDir: path.join(user, 'makine 1'), out,
    lang: 'en', log: () => {}, errorLog: (m) => errs.push(m),
  });
  assert.equal(ec, 0, errs.join('\n'));
  assert.ok(fs.existsSync(out));
  const hub2 = path.join(user, 'makine 2', 'hub'); mkSkill(hub2, 'Y', 'Y-v2');
  const pc = cmdImportHub(out, {
    apply: true, hubDir: hub2, lockFile: path.join(user, 'makine 2', '.skill-lock.json'), backupDir: path.join(root, 'backup'),
    syncImpl: () => 0, lang: 'en', log: () => {}, errorLog: (m) => errs.push(m),
  });
  assert.equal(pc, 0, errs.join('\n'));
  assert.equal(fs.readFileSync(path.join(hub2, 'X', 'SKILL.md'), 'utf8'), 'X-i\u00e7erik', 'kopya tam beklenen yerde');
  assert.equal(fs.readFileSync(path.join(hub2, 'Y', 'SKILL.md'), 'utf8'), 'Y-v1', 'farklı yerel kopya önce yedeklenip gelen içerikle güncellenir');
  assert.equal(fs.readFileSync(path.join(root, 'backup', 'hub', 'Y', 'SKILL.md'), 'utf8'), 'Y-v2', 'eski kopya yedekte');
  assert.deepEqual(fs.readdirSync(root).map((n) => n.normalize('NFC')).sort(), ['backup', USER].sort(), 'bozuk adlı kardeş klasör oluşmamalı');
  fs.rmSync(root, { recursive: true, force: true });
});
