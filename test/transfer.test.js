'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { cmdExportHub, cmdImportHub } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-transfer-')); }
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

test('export-hub: --force-local desteklemeyen tar (bsdtar) ile fallback yapar', () => {
  const root = tmpdir(); const hub = path.join(root, 'hub'); mkSkill(hub, 'A', 'a');
  const out = path.join(root, 'e.tar.gz'); const calls = [];
  const code = cmdExportHub({ hubDir: hub, lockFile: path.join(root, 'lock.json'), out, tarImpl: bsdtarLike(calls, { createArchive: true }) });
  assert.equal(code, 0);
  if (process.platform === 'win32') {
    assert.ok(calls[0].includes('--force-local'));
    assert.ok(calls[1] && !calls[1].includes('--force-local'), 'ikinci çağrı fallback');
  } else {
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].includes('--force-local'));
  }
});

test('import-hub: extract fallback (bsdtar) çalışır; iki deneme de başarısızsa 1 döner', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const calls = [];
  const code = cmdImportHub(file, {
    apply: false, hubDir: path.join(root, 'hub2'), lockFile: path.join(root, 'lock.json'),
    tarImpl: bsdtarLike(calls, { extractDir: true }), syncImpl: () => 0,
  });
  assert.equal(code, 0);
  if (process.platform === 'win32') assert.equal(calls.length, 2);
  const failCalls = [];
  const noFile = path.join(root, 'yok.tar.gz'); fs.writeFileSync(noFile, 'x');
  const failCode = cmdImportHub(noFile, {
    apply: false, hubDir: path.join(root, 'hub3'), lockFile: path.join(root, 'lock.json'),
    tarImpl: (args) => { failCalls.push(args); return { status: 1, stderr: 'boom' }; }, syncImpl: () => 0,
  });
  assert.equal(failCode, 1);
  if (process.platform === 'win32') assert.equal(failCalls.length, 2);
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
