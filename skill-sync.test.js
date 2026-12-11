'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { scanDir, dirHash, isEmptyDir, makeLink } = require('./skill-sync.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'skillsync-test-')); }

test('scanDir: symlink ve gerçek klasörü ayırır, hedefi okur', () => {
  const root = tmpdir();
  const src = path.join(root, 'src-skill'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'x');
  const agents = path.join(root, 'agents'); fs.mkdirSync(agents);
  const link = path.join(agents, 'linked');
  fs.symlinkSync(src, link, process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(agents, 'realcopy'));
  const scan = scanDir(agents);
  assert.equal(scan.get('linked').type, 'symlink');
  assert.equal(scan.get('linked').alive, true);
  assert.equal(scan.get('realcopy').type, 'dir');
  assert.ok(scan.get('linked').target);
});

test('dirHash: aynı içerik aynı hash, farklı içerik farklı hash', () => {
  const root = tmpdir();
  const a = path.join(root, 'a'); fs.mkdirSync(path.join(a, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(a, 'SKILL.md'), 'icerik');
  fs.writeFileSync(path.join(a, 'sub', 'x.txt'), '1');
  const b = path.join(root, 'b'); fs.cpSync(a, b, { recursive: true });
  assert.equal(dirHash(a), dirHash(b));
  fs.writeFileSync(path.join(b, 'SKILL.md'), 'degisti');
  assert.notEqual(dirHash(a), dirHash(b));
});

test('isEmptyDir: boş klasör true, dolu false', () => {
  const root = tmpdir();
  const e = path.join(root, 'empty'); fs.mkdirSync(e);
  const d = path.join(root, 'dolu'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'f'), '1');
  assert.equal(isEmptyDir(e), true);
  assert.equal(isEmptyDir(d), false);
  assert.equal(isEmptyDir(path.join(root, 'yok')), false);
});

test('makeLink: hedefe ulaşılabilir link/kopya oluşturur', () => {
  const root = tmpdir();
  const src = path.join(root, 'src'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'v');
  const linkPath = path.join(root, 'link');
  const how = makeLink(src, linkPath);
  assert.ok(['junction', 'symlink', 'copy'].includes(how));
  assert.equal(fs.readFileSync(path.join(linkPath, 'SKILL.md'), 'utf8'), 'v');
});