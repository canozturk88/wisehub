'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawn } = require('node:child_process');
const sp = require('../src/spawn.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-spawn-')); }
const isWin = process.platform === 'win32';
// Boşluk, cmd meta karakterleri, parantez, = ve boş string: shellsiz yolda aynen iletilmeli.
const TRICKY_ARGS = ['a b', 'x&y', 'p(1)', 'k=v', '', '--out=C:\\Program Files\\x'];

test('resolveExecutable: node çalıştırılabiliri PATH üzerinden bulunur', () => {
  const resolved = sp.resolveExecutable('node');
  assert.ok(resolved, 'node bulunmalı');
  const r = sp.runSync(resolved, ['-v']);
  assert.equal(r.ok, true);
  assert.match(r.stdout, /^v\d+\.\d+/);
  assert.equal(sp.resolveExecutable('wisehub-definitely-missing-cmd-xyz'), null);
  assert.equal(sp.resolveExecutable(''), null);
});

test('cmdQuoteArg/buildShellLine: güvenli argüman tırnaklanır, güvenli olmayan reddedilir', () => {
  assert.equal(sp.cmdQuoteArg('a b'), '"a b"');
  assert.equal(sp.cmdQuoteArg('x&y'), '"x&y"');
  assert.equal(sp.cmdQuoteArg(''), '""');
  for (const bad of ['a"b', '%PATH%', 'a^b', 'a!b', 'a\nb']) {
    assert.equal(sp.cmdQuoteArg(bad), null, JSON.stringify(bad));
  }
  assert.equal(sp.buildShellLine('npx.cmd', ['-y', 'pkg']), '"npx.cmd" "-y" "pkg"');
  assert.equal(sp.buildShellLine('npx.cmd', ['-y', 'p&ck']), '"npx.cmd" "-y" "p&ck"');
  assert.equal(sp.buildShellLine('npx.cmd', ['x"y']), null);
});

test('runSync: shellsiz yolda argümanlar bozulmadan iletilir', () => {
  const dir = tmpdir();
  const script = path.join(dir, 'server script.js');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const r = sp.runSync(process.execPath, [script, ...TRICKY_ARGS], { encoding: 'utf8' });
  assert.equal(r.ok, true, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), TRICKY_ARGS);
  rmTree(dir);
});

test('runSync: stdout/stderr/status normalize edilir; bulunamayan komut hatadir', () => {
  const ok = sp.runSync(process.execPath, ['-e', 'process.stdout.write("out");process.stderr.write("err")'], { encoding: 'utf8' });
  assert.deepEqual({ ok: ok.ok, status: ok.status, stdout: ok.stdout, stderr: ok.stderr, error: ok.error }, {
    ok: true, status: 0, stdout: 'out', stderr: 'err', error: null,
  });
  const fail = sp.runSync(process.execPath, ['-e', 'process.exit(3)'], { encoding: 'utf8' });
  assert.equal(fail.ok, false);
  assert.equal(fail.status, 3);
  const missing = sp.runSync('wisehub-definitely-missing-cmd-xyz', ['a']);
  assert.equal(missing.ok, false);
});

test('runShell: komut dizisi kabukta yorumlanır (tırnaklar korunur)', () => {
  const script = path.join(tmpdir(), 'echo args.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const r = sp.runShell(`"${process.execPath}" "${script}" "a b" "x&y"`, { encoding: 'utf8' });
  assert.equal(r.ok, true, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['a b', 'x&y']);
  assert.equal(sp.runShell('   ').error, 'empty-command');
  rmTree(path.dirname(script));
});

test('spawnAsync + killTree + destroyPipes: uzun süreç hızla kapanır', () => {
  const dir = tmpdir();
  const script = path.join(dir, 'idle.js');
  fs.writeFileSync(script, 'setTimeout(() => process.exit(0), 8000);');
  const { child, error } = sp.spawnAsync(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(error, null);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('süreç kapanmadı')), 5000);
    child.on('close', () => {
      clearTimeout(timer);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 4500, `kapanış hızlı olmalı (${elapsed} ms)`);
      rmTree(dir);
      resolve();
    });
    setTimeout(() => {
      sp.killTree(child);
      sp.destroyPipes(child);
    }, 300);
  });
});

test('killTree: cmd.exe torun süreci de sonlanır (shell arkasında sunucu)', { skip: !isWin }, () => {
  const dir = tmpdir();
  const script = path.join(dir, 'idle.js');
  fs.writeFileSync(script, 'setTimeout(() => process.exit(0), 8000);');
  // Gerçek senaryo: shell (.cmd shim) arkasında başlayan sunucu → child = cmd.exe, torun = node.
  const { child, error } = sp.spawnAsync('cmd.exe', ['/c', process.execPath, script], { stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(error, null);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('torun süreç kapanmadı')), 5000);
    child.on('close', () => {
      clearTimeout(timer);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 4500, `torun süreç de kapanmalı (${elapsed} ms)`);
      rmTree(dir);
      resolve();
    });
    setTimeout(() => {
      sp.killTree(child);
      sp.destroyPipes(child);
    }, 500);
  });
});

// --- Windows'a özel: .cmd/.bat shim'leri --

function makeShim(dir, name, body) {
  const shim = path.join(dir, name);
  fs.writeFileSync(shim, body);
  return shim;
}

test('runSync: .cmd shim ile argümanlar intact iletilir', { skip: !isWin }, () => {
  const dir = tmpdir();
  const shim = makeShim(dir, 'echo args.cmd', '@node -e "process.stdout.write(JSON.stringify(process.argv.slice(1)))" %*\r\n');
  const r = sp.runSync(shim, TRICKY_ARGS, { encoding: 'utf8' });
  assert.equal(r.ok, true, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), TRICKY_ARGS);
  rmTree(dir);
});

test('runSync: güvenli olmayan argüman shim komutunda hiç çalıştırılmaz', { skip: !isWin }, () => {
  const dir = tmpdir();
  const canary = path.join(dir, 'canary.txt');
  const shim = makeShim(dir, 'touch.cmd', `@echo ran> "${canary}"\r\n`);
  for (const bad of ['%PATH%', 'a"b', 'x^y', 'a!b']) {
    const r = sp.runSync(shim, [bad], { encoding: 'utf8' });
    assert.equal(r.ok, false, bad);
    assert.equal(r.error, 'unsafe-shell-args', bad);
  }
  assert.equal(fs.existsSync(canary), false, 'güvenli olmayan argümanla komut çalışmamalı');
  // Güvenli argüman çalışır (kanıt: kanarya oluşur).
  const ok = sp.runSync(shim, ['safe arg&literal'], { encoding: 'utf8' });
  assert.equal(ok.ok, true, ok.stderr);
  assert.equal(fs.existsSync(canary), true);
  rmTree(dir);
});

test('spawnAsync: .cmd shim güvenli olmayan argümanla başlatılmaz', { skip: !isWin }, () => {
  const dir = tmpdir();
  const shim = makeShim(dir, 'idle.cmd', '@node -e "setTimeout(()=>{},8000)"\r\n');
  const bad = sp.spawnAsync(shim, ['%COMSPEC%'], { stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(bad.child, null);
  assert.equal(bad.error, 'unsafe-shell-args');
  const good = sp.spawnAsync(shim, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(good.error, null);
  return new Promise((resolve) => {
    good.child.on('close', () => {
      rmTree(dir);
      resolve();
    });
    setTimeout(() => {
      sp.killTree(good.child);
      sp.destroyPipes(good.child);
    }, 300);
  });
});

test('runSync: yolda boşluk olan dizinden tar arşivi (export-hub senaryosu)', () => {
  const tar = sp.resolveExecutable('tar');
  if (!tar) return; // tar yoksa bu ortamda ilgisiz
  const dir = tmpdir();
  const root = path.join(dir, 'with space');
  fs.mkdirSync(path.join(root, 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'skills', 'demo', 'SKILL.md'), 'hi');
  const out = path.join(dir, 'out.tar.gz');
  // transfer.js ile aynı strateji: önce --force-local (GNU tar), olmazsa eklentisiz (bsdtar).
  let r = sp.runSync(tar, ['--force-local', '-czf', out, '-C', root, 'skills'], { encoding: 'utf8' });
  if (r.status !== 0) {
    try { fs.rmSync(out, { force: true }); } catch { /* arşiv yok */ }
    r = sp.runSync(tar, ['-czf', out, '-C', root, 'skills'], { encoding: 'utf8' });
  }
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(out) && fs.statSync(out).size > 0, 'arşiv oluşmalı');
  rmTree(dir);
});

test('resolveExecutable (win32): PATHEXT varyantları tüm PATH boyunca uzantısız addan önce aranır (npm/npx POSIX shim tuzağı)', { skip: !isWin }, () => {
  const base = tmpdir();
  const dirBare = path.join(base, 'a-bare');
  const dirCmd = path.join(base, 'b-cmd');
  fs.mkdirSync(dirBare, { recursive: true });
  fs.mkdirSync(dirCmd, { recursive: true });
  fs.writeFileSync(path.join(dirBare, 'wshprobe'), '#!/bin/sh\nexec node "$basedir/node_modules/.bin/wshprobe" "$@"\n');
  fs.writeFileSync(path.join(dirCmd, 'wshprobe.cmd'), '@echo off\r\necho from-cmd\r\n');
  // PATH'te uzantısız dosyanın dizini ÖNCE, .cmd dizini sonra: yine .cmd seçilmeli.
  const env = { PATH: `${dirBare};${dirCmd}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.equal(sp.resolveExecutable('wshprobe', { env, platform: 'win32' }), path.join(dirCmd, 'wshprobe.cmd'));
  // Uzantısız ad yalnız hiçbir PATHEXT varyantu yoksa son çare olarak döner.
  assert.equal(sp.resolveExecutable('wshprobe', { env: { PATH: dirBare, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, platform: 'win32' }), path.join(dirBare, 'wshprobe'));
  // Gerçek npm/npx: Node kurulumundaki uzantısız POSIX shim yerine npm.cmd / npx.cmd seçilmeli ve çalışmalı.
  const npm = sp.resolveExecutable('npm');
  const npx = sp.resolveExecutable('npx');
  assert.ok(/\.cmd$/i.test(npm), `npm -> npm.cmd olmalı: ${npm}`);
  assert.ok(/\.cmd$/i.test(npx), `npx -> npx.cmd olmalı: ${npx}`);
  assert.equal(sp.executableKind(npm), 'script');
  assert.match(sp.runSync('npm', ['--version']).stdout.trim(), /^\d+\.\d+\.\d+/);
  assert.match(sp.runSync('npx', ['--version']).stdout.trim(), /^\d+\.\d+\.\d+/);
  rmTree(base);
});
