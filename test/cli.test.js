'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('node:child_process');
const { parseCliArgs, resolveConfig } = require('../wise-skill-hub.js');

const BIN = path.join(__dirname, '..', 'wise-skill-hub.js');

test('parseCliArgs: değer bayrakları, = formu, boolean ve rest', () => {
  assert.deepEqual(parseCliArgs(['--dir', 'My Hub', '--yes', 'pos']), { flags: { dir: 'My Hub', yes: true }, rest: ['pos'] });
  assert.deepEqual(parseCliArgs(['--lang=tr', '--harnesses', 'claude,cursor', '--dry-run']), { flags: { lang: 'tr', harnesses: 'claude,cursor', 'dry-run': true }, rest: [] });
  assert.deepEqual(parseCliArgs(['--md', 'rapor.md']), { flags: { md: 'rapor.md' }, rest: [] });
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

test('CLI bozuk config: çıkış 1 + net hata (Review Focus 3)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-bad-'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), '{ bozuk');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'config'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('config.json'));
});
