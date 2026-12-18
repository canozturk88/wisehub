'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  stripMcpDef, expandMcpEnv, mergeMcpServer, readMcpConfig, SERVER_FIELDS,
} = require('../wise-skill-hub.js');

test('stripMcpDef: yalnız server alanları; metadata atılır; geçersiz EINVALID', () => {
  const { server } = stripMcpDef({
    command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' },
    description: 'meta', sourceUrl: 'https://x', tags: ['postgres'],
  });
  assert.deepEqual(server, { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' } });
  assert.deepEqual(stripMcpDef({ url: 'https://mcp.example', type: 'http', headers: { Authorization: 'Bearer ${TOKEN}' } }).server,
    { url: 'https://mcp.example', type: 'http', headers: { Authorization: 'Bearer ${TOKEN}' } });
  assert.throws(() => stripMcpDef({ description: 'only meta' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ command: 'x', args: 'not-array' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef(null), (e) => e.code === 'EINVALID');
});

test('expandMcpEnv: ${VAR} genişletir, eksikleri benzersiz toplar, girdiyi değiştirmez', () => {
  const input = { command: 'npx', args: ['-y', '${PKG}', '${MISSING}'], env: { URL: '${URL}', X: '${MISSING}' }, url: 'https://${HOST}/mcp' };
  const snapshot = JSON.stringify(input);
  const { server, missing } = expandMcpEnv(input, { PKG: 'pgbot', URL: 'postgres://db', HOST: 'h' });
  assert.equal(server.args[0], '-y');
  assert.equal(server.args[1], 'pgbot');
  assert.equal(server.args[2], '${MISSING}');
  assert.equal(server.env.URL, 'postgres://db');
  assert.equal(server.url, 'https://h/mcp');
  assert.deepEqual(missing, ['MISSING']);
  assert.equal(JSON.stringify(input), snapshot, 'girdi mutate edilmedi');
});

test('mergeMcpServer: added/identical/changed + diğer anahtarlar korunur; derin keyPath; hata', () => {
  const base = { theme: 'dark', mcpServers: { existing: { command: 'x' } } };
  const r1 = mergeMcpServer(base, ['mcpServers'], 'pg', { command: 'npx' });
  assert.equal(r1.status, 'added');
  assert.equal(r1.config.mcpServers.pg.command, 'npx');
  assert.ok(r1.config.mcpServers.existing && r1.config.theme === 'dark');
  assert.equal(base.mcpServers.pg, undefined, 'girdi mutate edilmedi');
  const r2 = mergeMcpServer(r1.config, ['mcpServers'], 'pg', { command: 'npx' });
  assert.equal(r2.status, 'identical');
  const r3 = mergeMcpServer(r1.config, ['mcpServers'], 'pg', { command: 'other' });
  assert.equal(r3.status, 'changed'); assert.equal(r3.config.mcpServers.pg.command, 'other');
  const r4 = mergeMcpServer({}, ['a', 'b'], 'srv', { url: 'u' });
  assert.equal(r4.config.a.b.srv.url, 'u');
  assert.throws(() => mergeMcpServer({ a: 'str' }, ['a', 'b'], 's', { url: 'u' }), (e) => e.code === 'EINVALID');
});

test('readMcpConfig: yok/geçerli/bozuk JSON/nesne değil', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcp-'));
  const missing = readMcpConfig(path.join(dir, 'yok.json'));
  assert.equal(missing.ok, true); assert.equal(missing.exists, false);
  const good = path.join(dir, 'mcp.json'); fs.writeFileSync(good, JSON.stringify({ mcpServers: {} }));
  const g = readMcpConfig(good); assert.equal(g.ok, true); assert.deepEqual(g.value, { mcpServers: {} });
  const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  assert.equal(readMcpConfig(bad).ok, false);
  const arr = path.join(dir, 'arr.json'); fs.writeFileSync(arr, '[]');
  assert.equal(readMcpConfig(arr).ok, false);
});

test('SERVER_FIELDS sabiti ve stripMcpDef ek doğrulamalar', () => {
  assert.deepEqual(SERVER_FIELDS, ['command', 'args', 'env', 'url', 'type', 'headers']);
  const def = { command: 'x', env: { A: '1' }, description: 'meta' };
  const snapshot = JSON.stringify(def);
  const stripped = stripMcpDef(def).server;
  stripped.env.A = '2';
  assert.equal(JSON.stringify(def), snapshot, 'girdi mutate edilmedi');
  assert.throws(() => stripMcpDef({ command: '' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ url: '   ' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ command: 42 }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ command: 'x', args: ['a', 3] }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ command: 'x', env: [] }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ url: 'u', headers: 'bad' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef([]), (e) => e.code === 'EINVALID');
});

test('expandMcpEnv: headers genişler, boş string değer tanımlı sayılır, sıra korunur', () => {
  const input = {
    url: 'https://${HOST}',
    headers: { Authorization: 'Bearer ${TOKEN}', X: '${EMPTY}' },
    args: ['${A}', '${B}', '${A}'],
  };
  const snapshot = JSON.stringify(input);
  const { server, missing } = expandMcpEnv(input, { HOST: 'h', TOKEN: 't', EMPTY: '', A: 'a' });
  assert.equal(server.headers.Authorization, 'Bearer t');
  assert.equal(server.headers.X, '');
  assert.deepEqual(server.args, ['a', '${B}', 'a']);
  assert.deepEqual(missing, ['B']);
  assert.equal(JSON.stringify(input), snapshot, 'girdi mutate edilmedi');
  assert.notEqual(server.headers, input.headers);
  assert.notEqual(server.args, input.args);
});

test('mergeMcpServer: null config, klonlanmış çıktı ve geçersiz keyPath', () => {
  const r = mergeMcpServer(null, ['mcpServers'], 'srv', { url: 'u' });
  assert.deepEqual(r, { status: 'added', config: { mcpServers: { srv: { url: 'u' } } } });
  const r2 = mergeMcpServer(undefined, ['x'], 's', { command: 'c' });
  assert.equal(r2.status, 'added');
  const r3 = mergeMcpServer({ mcpServers: { srv: { url: 'u' } } }, ['mcpServers'], 'srv', { url: 'u' });
  r3.config.mcpServers.srv.url = 'degisti';
  r3.config.mcpServers.extra = true;
  assert.equal(r3.status, 'identical');
  const r4 = mergeMcpServer({ mcpServers: {} }, ['mcpServers'], 'srv', { url: 'u' });
  assert.equal(r4.status, 'added');
  assert.equal(r4.config.mcpServers.other, undefined);
  assert.throws(() => mergeMcpServer({}, 'mcpServers', 's', { url: 'u' }), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeMcpServer([], ['mcpServers'], 's', { url: 'u' }), (e) => e.code === 'EINVALID');
});

test('readMcpConfig: hata alanı dolu ve value null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcp-err-'));
  const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  const b = readMcpConfig(bad);
  assert.equal(b.ok, false); assert.equal(b.exists, true); assert.equal(b.value, null);
  assert.equal(typeof b.error, 'string'); assert.ok(b.error.length > 0);
  const arr = path.join(dir, 'arr.json'); fs.writeFileSync(arr, '[]');
  const a = readMcpConfig(arr);
  assert.equal(a.ok, false); assert.equal(a.exists, true); assert.equal(a.value, null);
  assert.equal(typeof a.error, 'string'); assert.ok(a.error.length > 0);
  const good = path.join(dir, 'good.json'); fs.writeFileSync(good, '{"mcpServers":{}}');
  const g = readMcpConfig(good);
  assert.deepEqual(g, { ok: true, exists: true, value: { mcpServers: {} }, error: null });
});
