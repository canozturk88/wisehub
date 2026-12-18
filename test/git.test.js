'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { gitClone, gitPull, cmdHubPull, resolveConfig } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-git-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function resolvedFor(home, company) {
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  return resolveConfig({ homeDir: home });
}

test('gitClone/gitPull: doğru argümanlar + hata yayını', () => {
  const calls = [];
  const okImpl = (args) => { calls.push(args); return { status: 0, stdout: 'ok', stderr: '' }; };
  const r = gitClone('https://x/y.git', '/tmp/d', { gitImpl: okImpl });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0], ['clone', 'https://x/y.git', '/tmp/d']);
  gitClone('https://x/y.git', '/tmp/d2', { branch: 'dev', gitImpl: okImpl });
  assert.deepEqual(calls[1].slice(0, 3), ['clone', '--branch', 'dev']);
  calls.length = 0;
  gitPull('/tmp/d', { gitImpl: okImpl });
  assert.deepEqual(calls[0], ['-C', '/tmp/d', 'pull', '--ff-only']);
  const bad = gitClone('x', '/tmp/d', { gitImpl: () => ({ status: 128, stdout: '', stderr: 'fatal: repo yok' }) });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 128);
  assert.match(bad.stderr, /repo yok/);
});

test('cmdHubPull: hata → 1 ve sync çağrılmaz; başarı → sync; noSync → sync yok', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  const r = resolvedFor(home, company);
  let syncCalls = 0;
  const errs = [];
  const failGit = () => ({ status: 1, stdout: '', stderr: 'error: Your local changes would be overwritten' });
  const codeFail = cmdHubPull({ resolved: r, gitImpl: failGit, syncImpl: () => { syncCalls++; return 0; }, log: () => {}, err: (m) => errs.push(m) });
  assert.equal(codeFail, 1);
  assert.equal(syncCalls, 0);
  assert.ok(errs.join('\n').includes('local changes'));
  const okGit = () => ({ status: 0, stdout: 'Already up to date.', stderr: '' });
  let seen = null;
  const codeOk = cmdHubPull({ resolved: r, gitImpl: okGit, syncImpl: (res) => { syncCalls++; seen = res; return 0; }, log: () => {} });
  assert.equal(codeOk, 0);
  assert.equal(syncCalls, 1);
  assert.equal(seen, r);
  const codeNoSync = cmdHubPull({ resolved: r, noSync: true, gitImpl: okGit, syncImpl: () => { syncCalls++; return 0; }, log: () => {} });
  assert.equal(codeNoSync, 0);
  assert.equal(syncCalls, 1);
});
