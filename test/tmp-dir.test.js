'use strict';
// Test paketi geçici klasörlerini süreç çıkışında temizler: her test scripts/tmp-dir.js ile açar, fs.mkdtempSync
// doğrudan çağrılmaz (1.23.0'a kadar her tam koşu %TEMP%'e ~570 wsh-* klasörü bırakıyordu).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { rmTree } = require('../scripts/rm-tree.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const ROOT = path.join(__dirname, '..');
const HELPER = path.join(ROOT, 'scripts', 'tmp-dir.js');

test('test dosyaları fs.mkdtempSync çağırmaz: geçici klasörler scripts/tmp-dir.js ile açılır (süreç çıkışında silinir)', () => {
  const files = ['wisehub.test.js', ...fs.readdirSync(__dirname).filter((f) => f.endsWith('.js')).map((f) => path.join('test', f))];
  const direct = new RegExp(`fs${'.'}mkdtemp(Sync)?\\(`);
  const offenders = files.filter((rel) => direct.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')));
  assert.deepEqual(offenders, [], `bu dosyalar doğrudan mkdtemp kullanıyor: ${offenders.join(', ')}`);
});

test('mkdtemp: klasörü açar, içerik yazılabilir, süreç çıkınca alt klasörler ve linklerle birlikte silinir; birden çok klasör, ters sırada', () => {
  const scratch = mkdtemp(path.join(os.tmpdir(), 'wsh-tmpdir-'));
  // Ayrı süreç: exit kancası o sürecin çıkışında çalışır.
  const script = [
    `const { mkdtemp } = require(${JSON.stringify(HELPER)});`,
    `const path = require('path'); const os = require('os'); const fs = require('fs');`,
    `const a = mkdtemp(path.join(os.tmpdir(), 'wsh-tmpdir-probe-a-'));`,
    `const b = mkdtemp(path.join(os.tmpdir(), 'wsh-tmpdir-probe-b-'));`,
    `const nested = path.join(b, 'home', '.claude'); fs.mkdirSync(nested, { recursive: true });`,
    `fs.writeFileSync(path.join(nested, 'settings.json'), '{}');`,
    `try { fs.symlinkSync(a, path.join(b, 'home', 'link-to-a'), process.platform === 'win32' ? 'junction' : 'dir'); } catch {}`,
    `fs.rmSync(a, { recursive: true, force: true }); // testin kendi temizliği: kanka çoktan silinmiş olanı atlar`,
    `console.log(JSON.stringify({ a, b }));`,
  ].join('\n');
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, TEMP: scratch, TMP: scratch } });
  assert.equal(r.status, 0, r.stderr);
  const { a, b } = JSON.parse(r.stdout.trim());
  assert.ok(!fs.existsSync(a) && !fs.existsSync(b), 'süreç çıkışında ikisi de silindi');
  assert.deepEqual(fs.readdirSync(scratch), [], `sürüntü kalmadı: ${fs.readdirSync(scratch).join(', ')}`);
  rmTree(scratch);
  assert.ok(!fs.existsSync(scratch), 'test kendi klasörünü silebilir');
});

test('mkdtemp: önek verilmezse %TEMP%/wsh-<rastgele>; geçersiz önek hata verir (fs.mkdtempSync ile aynı)', () => {
  const dir = mkdtemp();
  assert.match(path.basename(dir), /^wsh-[A-Za-z0-9]{6}$/);
  assert.equal(path.dirname(dir).toLowerCase(), os.tmpdir().replace(/[\\/]+$/, '').toLowerCase());
  assert.ok(fs.statSync(dir).isDirectory());
  assert.throws(() => mkdtemp(path.join(dir, 'yok', 'wsh-x-')), /ENOENT/);
});
