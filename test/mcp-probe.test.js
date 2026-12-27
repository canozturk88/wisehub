'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const http = require('node:http');
const { probeMcpServer } = require('../wisehub.js');
const { CLIENT_INFO } = require('../src/mcp-probe.js');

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

// --- T1: CLIENT_INFO sürümü, oturum kapatma (DELETE), sse, stderr kuyruğu, unsafe-shell-args ---

test('probeMcpServer: clientInfo.version package.json’dan; oturum DELETE ile kapatılır (mcp-session-id)', async () => {
  assert.equal(CLIENT_INFO.version, require('../package.json').version);
  const seen = [];
  const { srv, url } = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    seen.push({ method: req.method, headers: req.headers, body });
    if (req.method === 'DELETE') { res.writeHead(200); res.end(); return; }
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-del-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }));
    } else if (body.method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 't' }] } }));
    } else { res.writeHead(202); res.end(); }
  });
  try {
    const r = await probeMcpServer({ url }, { timeoutMs: 5000 });
    assert.equal(r.ok, true, r.error || '');
    assert.equal(seen[0].body.params.clientInfo.version, require('../package.json').version);
    assert.equal(seen[0].body.params.clientInfo.name, 'wisehub');
    const del = seen.find((x) => x.method === 'DELETE');
    assert.ok(del, 'oturum DELETE gönderilmeli');
    assert.equal(del.headers['mcp-session-id'], 'sess-del-1');
    assert.equal(r.code, null);
    assert.equal(r.stderrTail, null);
    assert.equal(typeof r.durationMs, 'number');
  } finally { await new Promise(res => srv.close(res)); }
});

test('probeMcpServer: type sse → unsupported-transport (istek yok); geçersiz tanım → invalid-server', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('should not be called'); };
  const r = await probeMcpServer({ type: 'sse', url: 'https://mcp.example.com/sse' }, { fetchImpl, timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unsupported-transport');
  assert.match(r.error, /sse/);
  assert.equal(calls, 0);
  const bad = await probeMcpServer([], { timeoutMs: 1000 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid-server');
});

test('probeMcpServer stdio: stderr kuyruğu (≤5 satır, redakte) + process-closed kodu; timeout/HTTP kodları', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-tail-'));
  const crash = path.join(dir, 'crash.js');
  fs.writeFileSync(crash, `for (let i = 1; i <= 7; i++) process.stderr.write('line ' + i + '\\n');
process.stderr.write('token=' + (process.env.SECRET_TOKEN || '') + '\\n');
process.exit(3);
`);
  const r = await probeMcpServer({ command: process.execPath, args: [crash], env: { SECRET_TOKEN: 'tail-secret-123456' } }, { timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'process-closed');
  const tailLines = r.stderrTail.split('\n');
  assert.equal(tailLines.length, 5, r.stderrTail);
  assert.ok(tailLines[0].includes('line 4') && tailLines[4].includes('token=***'), r.stderrTail);
  assert.ok(!r.stderrTail.includes('tail-secret-123456'));
  assert.ok(r.error.startsWith('process closed (code 3) | line 4'), r.error);
  assert.ok(!r.error.includes('tail-secret-123456'));
  assert.equal(typeof r.durationMs, 'number');

  const hang = path.join(dir, 'hang.js');
  fs.writeFileSync(hang, 'process.stdin.resume(); setInterval(() => {}, 1000);\n');
  const t = await probeMcpServer({ command: process.execPath, args: [hang], env: {} }, { timeoutMs: 300 });
  assert.equal(t.ok, false);
  assert.equal(t.code, 'timeout');
  assert.match(t.error, /timeout after 300ms/);

  const errSrv = await startHttpServer((req, res) => { res.writeHead(401, { 'content-type': 'text/plain' }); res.end('nope'); });
  try {
    const h = await probeMcpServer({ url: errSrv.url }, { timeoutMs: 2000 });
    assert.equal(h.ok, false);
    assert.equal(h.code, 'http-error');
    assert.match(h.error, /HTTP 401/);
  } finally { await new Promise(res => errSrv.srv.close(res)); }
  const n = await probeMcpServer({ url: 'http://127.0.0.1:1/mcp' }, { timeoutMs: 3000 });
  assert.equal(n.ok, false);
  assert.equal(n.code, 'network-error');
  assert.equal(probeMcpServer.CLIENT_INFO, undefined, 'yardımcı dışa aktarım yok');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('probeMcpServer: spawnAsync biçimli spawnImpl { child:null, error } → hemen unsafe-shell-args / spawn-failed', async () => {
  const t0 = Date.now();
  const unsafe = await probeMcpServer({ command: 'npx', args: ['%PATH%'], env: {} }, { timeoutMs: 5000, spawnImpl: () => ({ child: null, error: 'unsafe-shell-args', kind: 'script', file: 'npx.cmd' }) });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.code, 'unsafe-shell-args');
  assert.match(unsafe.error, /unsafe-shell-args/);
  assert.ok(Date.now() - t0 < 2000, 'zamanlayıcı beklenmemeli');
  const missing = await probeMcpServer({ command: 'nope', args: [], env: {} }, { timeoutMs: 5000, spawnImpl: () => ({ child: null, error: 'ENOENT', kind: null, file: null }) });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'spawn-failed');
  assert.match(missing.error, /ENOENT/);
  const thrown = await probeMcpServer({ command: 'nope', args: [], env: {} }, { timeoutMs: 5000, spawnImpl: () => { throw Object.assign(new Error('boom'), { code: 'EACCES' }); } });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.code, 'spawn-failed');
  assert.match(thrown.error, /EACCES/);
});

// --- T6: Windows gerçek spawn — .cmd shim arkasındaki sunucu prob sonrası ölür, prob hızla döner ---

const STANDIN = `const fs = require('fs');
const pidFile = process.argv[2];
if (pidFile) fs.writeFileSync(pidFile, String(process.pid));
const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } } }) + '\\n');
  else if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'shim-tool' }] } }) + '\\n');
});
setInterval(() => {}, 1000); // "sunucu" kendi başına çıkmaz: yalnız killTree sonlandırmalı
`;
function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('probeMcpServer (win32 gerçek spawn): .cmd shim arkasındaki stand-in sunucu initialize/tools/list sonrası ağaç sonlandırılır', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-shim-'));
  const script = path.join(dir, 'stand-in.js');
  const pidFile = path.join(dir, 'pid.txt');
  fs.writeFileSync(script, STANDIN);
  const shim = path.join(dir, 'stand-in-mcp.cmd');
  fs.writeFileSync(shim, `@"${process.execPath}" "${script}" %*\r\n`);
  const t0 = Date.now();
  const r = await probeMcpServer({ command: shim, args: [pidFile], env: { ...process.env } }, { timeoutMs: 15000 });
  const elapsed = Date.now() - t0;
  assert.equal(r.ok, true, r.error || JSON.stringify(r));
  assert.deepEqual(r.tools, ['shim-tool']);
  assert.equal(r.code, null);
  assert.ok(elapsed < 10000, `prob hızla dönmeli (${elapsed} ms)`);
  // Gerçek sunucu (cmd.exe torunu) hayatta kalmamalı: PID kısa sürede ölür.
  let pid = 0;
  for (let i = 0; i < 50 && !pid; i++) { try { pid = Number(fs.readFileSync(pidFile, 'utf8')); } catch { await new Promise((res) => setTimeout(res, 50)); } }
  assert.ok(pid > 0 && pid !== process.pid, 'stand-in PID dosyaya yazılmalı');
  let alive = isAlive(pid);
  for (let i = 0; i < 60 && alive; i++) { await new Promise((res) => setTimeout(res, 100)); alive = isAlive(pid); }
  assert.equal(alive, false, `sunucu süreci (${pid}) sonlandırılmalıydı`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('probeMcpServer (win32 gerçek spawn): .cmd shim + güvensiz argüman (%PATH%) başlatılmaz → unsafe-shell-args', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-unsafe-'));
  const script = path.join(dir, 'stand-in.js');
  const pidFile = path.join(dir, 'pid.txt');
  fs.writeFileSync(script, STANDIN);
  const shim = path.join(dir, 'stand-in-mcp.cmd');
  fs.writeFileSync(shim, `@"${process.execPath}" "${script}" %*\r\n`);
  const t0 = Date.now();
  const r = await probeMcpServer({ command: shim, args: [pidFile, '%PATH%'], env: {} }, { timeoutMs: 10000 });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unsafe-shell-args');
  assert.ok(Date.now() - t0 < 2000, 'hiçbir şey başlatılmamalı');
  assert.equal(fs.existsSync(pidFile), false, 'shim çalışmamalı');
  fs.rmSync(dir, { recursive: true, force: true });
});
