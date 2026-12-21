'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const http = require('node:http');
const { probeMcpServer } = require('../wise-skill-hub.js');

const FAKE_STDIO = `const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    if (process.env.FAIL_INIT === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'init failed ' + (process.env.SECRET_TOKEN || '') } }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo' }, { name: 'ping' }] } }) + '\\n');
  }
});
if (process.env.HANG === '1') { /* yanıt yok */ }
`;
function fixtureScript() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-'));
  const f = path.join(dir, 'fake-mcp.js'); fs.writeFileSync(f, FAKE_STDIO);
  return f;
}

test('probeMcpServer stdio: initialize + tools/list başarılı', async () => {
  const script = fixtureScript();
  const r = await probeMcpServer({ command: process.execPath, args: [script], env: {} }, { timeoutMs: 5000 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.tools, ['echo', 'ping']);
  assert.equal(r.error, null);
});

test('probeMcpServer stdio: JSON-RPC error + secret redaksiyonu', async () => {
  const script = fixtureScript();
  const r = await probeMcpServer({ command: process.execPath, args: [script], env: { FAIL_INIT: '1', SECRET_TOKEN: 'supersecret-xyz' } }, { timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('init failed'), r.error);
  assert.ok(!r.error.includes('supersecret-xyz'), 'secret hata metninde sızmadı');
  assert.ok(r.error.includes('***'));
});

test('probeMcpServer stdio: timeout ve olmayan komut', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-'));
  const hang = path.join(dir, 'hang.js');
  fs.writeFileSync(hang, "process.stdin.resume(); setInterval(() => {}, 1000);\n");
  const t0 = Date.now();
  const r = await probeMcpServer({ command: process.execPath, args: [hang], env: {} }, { timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.match(r.error, /timeout/i);
  assert.ok(Date.now() - t0 < 4000, 'zamanında döndü');
  const r2 = await probeMcpServer({ command: 'kesinlikle-yok-boyle-bir-komut-xyz', args: [], env: {} }, { timeoutMs: 1000 });
  assert.equal(r2.ok, false);
  assert.ok(r2.error);
});

function startHttpServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}/mcp` }));
  });
}
function readBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', c => b += c); req.on('end', () => resolve(b)); }); }

test('probeMcpServer http: JSON yanıt + Mcp-Session-Id başlığı', async () => {
  const seen = [];
  const { srv, url } = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    seen.push({ headers: req.headers, body });
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'h', version: '1' } } }));
    } else if (body.method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'search' }] } }));
    } else { res.writeHead(202); res.end(); }
  });
  try {
    const r = await probeMcpServer({ url, headers: {} }, { timeoutMs: 5000 });
    assert.equal(r.ok, true, r.error || '');
    assert.deepEqual(r.tools, ['search']);
    const listReq = seen.find(x => x.body.method === 'tools/list');
    assert.equal(listReq.headers['mcp-session-id'], 'sess-1');
  } finally { await new Promise(res => srv.close(res)); }
});

test('probeMcpServer http: SSE yanıtı + HTTP hata + timeout', async () => {
  const { srv, url } = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } })}\n\n`);
    } else if (body.method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'sse-tool' }] } })}\n\n`);
    } else { res.writeHead(202); res.end(); }
  });
  try {
    const r = await probeMcpServer({ url, headers: {} }, { timeoutMs: 5000 });
    assert.equal(r.ok, true, r.error || '');
    assert.deepEqual(r.tools, ['sse-tool']);
  } finally { await new Promise(res => srv.close(res)); }

  const errSrv = await startHttpServer((req, res) => { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('boom'); });
  try {
    const r = await probeMcpServer({ url: errSrv.url, headers: {} }, { timeoutMs: 1000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /HTTP 500/);
  } finally { await new Promise(res => errSrv.srv.close(res)); }

  const { EventEmitter } = require('node:events');
  const calls = [];
  const fakeSpawn = (command, args, opts) => {
    calls.push({ command, args, opts });
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.destroyed = false;
    child.stdin.write = (line) => {
      let msg = null; try { msg = JSON.parse(String(line).trim()); } catch {}
      if (!msg) return true;
      if (msg.method === 'initialize') {
        child.emit('exit', 0); // erken exit: 'close' beklendiği için başarıyı bozmamalı
        queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }) + '\n'));
      } else if (msg.method === 'tools/list') {
        queueMicrotask(() => {
          child.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'race-tool' }] } }) + '\n');
          child.emit('close', 0);
        });
      }
      return true;
    };
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };
  const race = await probeMcpServer({ command: 'npx', args: [], env: {} }, { timeoutMs: 1000, platform: 'win32', spawnImpl: fakeSpawn });
  assert.equal(race.ok, true, race.error || '');
  assert.deepEqual(race.tools, ['race-tool']);
  assert.equal(calls[0].opts.shell, true, 'win32 + npx -> shell true');
  const exeFake = await probeMcpServer({ command: 'tool.exe', args: [], env: {} }, { timeoutMs: 1000, platform: 'win32', spawnImpl: fakeSpawn });
  assert.equal(exeFake.ok, true);
  assert.equal(calls[1].opts.shell, false, 'win32 + .exe -> shell false');

  const sseErr = await startHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'boom top-secret-header' } }) + '\n\n');
  });
  try {
    const r = await probeMcpServer({ url: sseErr.url, headers: { Authorization: 'Bearer top-secret-header' } }, { timeoutMs: 1000 });
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('JSON-RPC error'), r.error);
    assert.ok(r.error.includes('***'), r.error);
    assert.ok(!r.error.includes('top-secret-header'), r.error);
  } finally { await new Promise((res) => sseErr.srv.close(res)); }

  const missingResult = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (body.method === 'initialize') res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }));
    else res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id })); // result yok
  });
  try {
    const r = await probeMcpServer({ url: missingResult.url, headers: {} }, { timeoutMs: 1000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /invalid response/i);
  } finally { await new Promise((res) => missingResult.srv.close(res)); }

  const badJson = await startHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('not json');
  });
  try {
    const r = await probeMcpServer({ url: badJson.url, headers: {} }, { timeoutMs: 1000 });
    assert.equal(r.ok, false);
    assert.ok(r.error);
  } finally { await new Promise((res) => badJson.srv.close(res)); }

  const slowSrv = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    if (body.method === 'initialize') { setTimeout(() => { try { res.end('{}'); } catch {} }, 500); }
  });
  try {
    const r = await probeMcpServer({ url: slowSrv.url, headers: {} }, { timeoutMs: 200 });
    assert.equal(r.ok, false);
    assert.match(r.error, /timeout/i);
  } finally { slowSrv.srv.closeAllConnections ? slowSrv.srv.closeAllConnections() : null; await new Promise(res => slowSrv.srv.close(res)); }
});
