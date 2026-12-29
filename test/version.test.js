'use strict';
// test/version.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig, parseSemver, compareSemver, getVersionInfo, cmdVersion, HELP_EN } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-ver-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(hubCfg) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en' }));
  if (hubCfg !== undefined) write(path.join(hub, 'hub.json'), JSON.stringify(hubCfg));
  return resolveConfig({ homeDir: home });
}
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

test('semver yardımcıları: parseSemver + compareSemver', () => {
  assert.deepEqual(parseSemver('1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseSemver('0.1.0'), [0, 1, 0]);
  assert.equal(parseSemver('1.2'), null);
  assert.equal(parseSemver('v1.2.3'), null);
  assert.equal(parseSemver('1.2.x'), null);
  assert.equal(parseSemver(''), null);
  assert.equal(compareSemver('0.1.0', '0.1.1'), -1);
  assert.equal(compareSemver('0.1.1', '0.1.0'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.10.0', '1.2.0'), 1);
  assert.equal(compareSemver('bad', '1.0.0'), null);
  assert.equal(compareSemver('1.0.0', 'bad'), null);
});

test('version: CLI sürümü + hub minCliVersion uyumluluğu, JSON/human, exit kodları', () => {
  const none = mkHub();
  const info0 = getVersionInfo({ resolved: none });
  assert.equal(info0.name, 'wisehub');
  assert.equal(info0.version, pkg.version);
  assert.equal(info0.node, process.version);
  assert.deepEqual(info0.hub, { minCliVersion: null, compatible: true });

  const ok = mkHub({ minCliVersion: '0.0.1' });
  const info1 = getVersionInfo({ resolved: ok });
  assert.deepEqual(info1.hub, { minCliVersion: '0.0.1', compatible: true });
  const logs = [];
  assert.equal(cmdVersion({ resolved: ok, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  const parsed = JSON.parse(logs.join('\n'));
  assert.deepEqual(Object.keys(parsed).sort(), ['hub', 'name', 'node', 'version']);
  assert.equal(parsed.hub.compatible, true);

  const human = [];
  assert.equal(cmdVersion({ resolved: ok, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes(pkg.version));

  const tooNew = mkHub({ minCliVersion: '99.0.0' });
  const info2 = getVersionInfo({ resolved: tooNew });
  assert.deepEqual(info2.hub, { minCliVersion: '99.0.0', compatible: false });
  const logs2 = [];
  assert.equal(cmdVersion({ resolved: tooNew, json: true, log: (...a) => logs2.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(logs2.join('\n')).hub.compatible, false);
  const human2 = [];
  assert.equal(cmdVersion({ resolved: tooNew, log: (...a) => human2.push(a.join(' ')) }), 1);
  assert.ok(human2.join('\n').includes('99.0.0'));

  const invalid = mkHub({ minCliVersion: 'v1' });
  const info3 = getVersionInfo({ resolved: invalid });
  assert.deepEqual(info3.hub, { minCliVersion: 'v1', compatible: false });
  const human3 = [];
  assert.equal(cmdVersion({ resolved: invalid, log: (...a) => human3.push(a.join(' ')) }), 1);
  assert.ok(human3.join('\n').includes('v1'));
});

test('package: wisehub CLI adı, wsh + legacy alias binleri ve korunan legacy durum dizinleri', () => {
  assert.equal(pkg.name, 'wisehub');
  assert.equal(pkg.main, 'wisehub.js');
  assert.deepEqual(pkg.bin, {
    wisehub: './wisehub.js',
    wsh: './wisehub.js',
    'wise-skill-hub': './wisehub.js',
  });
  assert.ok(pkg.files.includes('wisehub.js'));
  assert.ok(!pkg.files.includes('wise-skill-hub.js'));
  // Yardım başlığı artık src/cli-spec.js'ten üretilir; facade export'u HELP_EN üzerinden doğrulanır.
  assert.ok(HELP_EN.includes('aliases: wsh'));
  assert.ok(HELP_EN.includes('legacy wise-skill-hub'));
});
