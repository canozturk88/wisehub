'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { createCatalogServer, cmdServe, parsePort, resolveConfig } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-serve-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkResolved() {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  return { r: resolveConfig({ homeDir: home }), company };
}
function request(port, method, pathName) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathName }, (res) => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject); req.end();
  });
}
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('createCatalogServer: 127.0.0.1, GET/HEAD 200 HTML, canlı içerik, 404, 405 (Review Focus 2/5)', async () => {
  const { r, company } = mkResolved();
  const server = createCatalogServer({ resolved: r });
  const port = await listen(server);
  try {
    const addr = server.address();
    assert.equal(addr.address, '127.0.0.1');
    const ok = await request(port, 'GET', '/');
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /^text\/html; charset=utf-8/i);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.ok(ok.body.includes('postgres') && ok.body.includes('setup install postgres'));
    // canlı: hub'a yeni setup eklenince sonraki istek görür
    writeJson(path.join(company, 'setups', 'expo.json'), { name: 'expo', description: 'Expo', recommendedBy: 'ayse', tags: ['expo'], skills: [], agents: [], mcp: [] });
    const live = await request(port, 'GET', '/index.html');
    assert.equal(live.status, 200);
    assert.ok(live.body.includes('expo'));
    const head = await request(port, 'HEAD', '/');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    const notFound = await request(port, 'GET', '/yok');
    assert.equal(notFound.status, 404);
    const post = await request(port, 'POST', '/');
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    const del = await request(port, 'DELETE', '/');
    assert.equal(del.status, 405);
  } finally {
    await new Promise(res => server.close(res));
  }
});

test('createCatalogServer: boş hub da 200 döner (Review Focus 5)', async () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'bos-hub') } });
  const r = resolveConfig({ homeDir: home });
  const server = createCatalogServer({ resolved: r });
  const port = await listen(server);
  try {
    const res = await request(port, 'GET', '/');
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('<!doctype html>'));
  } finally {
    await new Promise(res => server.close(res));
  }
});

function fakeServer(emitOnListen) {
  const s = new EventEmitter();
  s.calls = [];
  s.listen = (port, host) => { s.calls.push({ port, host }); if (emitOnListen === 'error') s.emit('error', Object.assign(new Error('address in use'), { code: 'EADDRINUSE' })); else s.emit('listening'); };
  s.address = () => ({ address: '127.0.0.1', port: 4321 });
  return s;
}

test('parsePort + cmdServe: doğrulama, 127.0.0.1 listen, hata yolları (Review Focus 3)', async () => {
  assert.equal(parsePort('4173'), 4173);
  assert.equal(parsePort(0), 0);
  assert.throws(() => parsePort('abc'), (e) => e.code === 'EINVALID');
  assert.throws(() => parsePort('70000'), (e) => e.code === 'EINVALID');
  assert.throws(() => parsePort('-1'), (e) => e.code === 'EINVALID');

  const { r } = mkResolved();
  const errs = [];
  const bad = await cmdServe({ port: 'abc', resolved: r, log: () => {}, err: (...a) => errs.push(a.join(' ')), serverFactory: () => { throw new Error('listen edilmemeli'); } });
  assert.equal(bad, 1);
  assert.ok(errs.join('\n').includes('abc'));

  const okSrv = fakeServer('listening');
  const logs = [];
  const code = await cmdServe({ port: 4173, resolved: r, serverFactory: () => okSrv, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.deepEqual(okSrv.calls, [{ port: 4173, host: '127.0.0.1' }]);
  assert.ok(logs.join('\n').includes('http://127.0.0.1:4321/'));

  const errSrv = fakeServer('error');
  const errs2 = [];
  const code2 = await cmdServe({ port: 4173, resolved: r, serverFactory: () => errSrv, log: () => {}, err: (...a) => errs2.push(a.join(' ')) });
  assert.equal(code2, 1);
  assert.ok(errs2.join('\n').includes('address in use'));
});
