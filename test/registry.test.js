'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const {
  resolveConfig, buildRegistry, createRegistryServer, cmdRegistryIndex, cmdRegistryServe,
  REGISTRY_SCHEMA_VERSION,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-reg-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function mkHub(extra = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nBody\n');
  write(path.join(hub, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviewer agent\n---\nBody\n');
  writeJson(path.join(hub, 'mcp', 'pgbot.json'), {
    command: 'npx', args: ['-y', 'pkg'], description: 'Postgres MCP',
    env: { API_TOKEN: 'registry-secret-value' },
    headers: { Authorization: 'Bearer registry-secret-header' },
  });
  writeJson(path.join(hub, 'setups', 'web.json'), {
    name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['react', 'node'], skills: ['alpha'], agents: [], mcp: [],
  });
  writeJson(path.join(hub, 'profiles', 'frontend.json'), {
    version: 1, name: 'frontend', description: 'Frontend profile', tags: ['react'], setups: ['web'], skills: ['alpha'], agents: [], mcp: [],
  });
  for (const [rel, content] of Object.entries(extra)) writeJson(path.join(hub, rel), content);
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
function request(port, method, pathName, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathName, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body === null ? undefined : body);
  });
}
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('registry build + index command: belge şekli, sayımlar, secret sızmaz', () => {
  const { resolved } = mkHub();
  const now = new Date('2026-12-18T17:30:00.000Z');
  const registry = buildRegistry({ resolved, now });
  assert.equal(REGISTRY_SCHEMA_VERSION, 1);
  assert.equal(registry.schemaVersion, 1);
  assert.equal(registry.generatedAt, now.toISOString());
  assert.equal(registry.generator.name, 'wise-skill-hub');
  assert.equal(typeof registry.generator.version, 'string');
  assert.deepEqual(registry.counts, { skills: 1, agents: 1, mcp: 1, setups: 1, profiles: 1 });
  assert.deepEqual(registry.items.skills, [{ name: 'alpha', description: 'Alpha skill' }]);
  assert.equal(registry.items.agents[0].name, 'reviewer');
  assert.equal(registry.items.mcp[0].name, 'pgbot');
  assert.equal(registry.items.mcp[0].transport, 'stdio');
  assert.equal(registry.items.setups[0].name, 'web');
  assert.equal(registry.items.profiles[0].name, 'frontend');
  const text = JSON.stringify(registry);
  assert.ok(!text.includes('registry-secret-value'), 'env değeri sızmamalı');
  assert.ok(!text.includes('registry-secret-header'), 'header değeri sızmamalı');

  const jsonLogs = [];
  assert.equal(cmdRegistryIndex({ resolved, json: true, log: (...a) => jsonLogs.push(a.join(' ')), now }), 0);
  const parsed = JSON.parse(jsonLogs.join('\n'));
  assert.deepEqual(Object.keys(parsed).sort(), ['counts', 'generatedAt', 'generator', 'items', 'schemaVersion']);
  const humanLogs = [];
  assert.equal(cmdRegistryIndex({ resolved, log: (...a) => humanLogs.push(a.join(' ')), now }), 0);
  assert.ok(humanLogs.join('\n').includes('alpha') || humanLogs.join('\n').includes('1 skill'));

  const emptyHome = tmpdir();
  writeJson(path.join(emptyHome, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(emptyHome, 'hub') }, lang: 'en' });
  const emptyResolved = resolveConfig({ homeDir: emptyHome });
  const emptyRegistry = buildRegistry({ resolved: emptyResolved, now });
  assert.deepEqual(emptyRegistry.counts, { skills: 0, agents: 0, mcp: 0, setups: 0, profiles: 0 });
  assert.deepEqual(emptyRegistry.items, { skills: [], agents: [], mcp: [], setups: [], profiles: [] });
});

test('createRegistryServer: portal + API uçları, canlı içerik, 404/405/HEAD, secret yok', async () => {
  const { resolved, hub } = mkHub();
  const server = createRegistryServer({ resolved, now: () => new Date('2026-12-18T17:30:00.000Z') });
  const port = await listen(server);
  try {
    const health = await request(port, 'GET', '/api/v1/health');
    assert.equal(health.status, 200);
    assert.match(health.headers['content-type'], /^application\/json; charset=utf-8/i);
    assert.equal(health.headers['cache-control'], 'no-store');
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    const healthJson = JSON.parse(health.body);
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.name, 'wise-skill-hub');
    assert.equal(typeof healthJson.version, 'string');

    const catalog = await request(port, 'GET', '/api/v1/catalog');
    assert.equal(catalog.status, 200);
    const reg = JSON.parse(catalog.body);
    assert.equal(reg.schemaVersion, 1);
    assert.equal(reg.counts.skills, 1);
    assert.ok(!catalog.body.includes('registry-secret-value'));
    assert.ok(!catalog.body.includes('registry-secret-header'));

    const item = await request(port, 'GET', '/api/v1/items/skills/alpha');
    assert.equal(item.status, 200);
    const itemJson = JSON.parse(item.body);
    assert.equal(itemJson.type, 'skills');
    assert.equal(itemJson.name, 'alpha');
    assert.equal(itemJson.item.description, 'Alpha skill');

    const prof = await request(port, 'GET', '/api/v1/items/profiles/frontend');
    assert.equal(prof.status, 200);
    assert.equal(JSON.parse(prof.body).item.name, 'frontend');

    const missing = await request(port, 'GET', '/api/v1/items/skills/nope');
    assert.equal(missing.status, 404);
    assert.deepEqual(JSON.parse(missing.body), { error: 'not-found' });
    const badType = await request(port, 'GET', '/api/v1/items/unknown/alpha');
    assert.equal(badType.status, 404);
    const traversal = await request(port, 'GET', '/api/v1/items/skills/%2e%2e%2fevil');
    assert.equal(traversal.status, 404);
    const other = await request(port, 'GET', '/nope');
    assert.equal(other.status, 404);
    assert.deepEqual(JSON.parse(other.body), { error: 'not-found' });

    const head = await request(port, 'HEAD', '/api/v1/health');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    const post = await request(port, 'POST', '/api/v1/catalog');
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    const del = await request(port, 'DELETE', '/');
    assert.equal(del.status, 405);

    const page = await request(port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /^text\/html; charset=utf-8/i);
    assert.ok(page.body.includes('<!doctype html>'));
    assert.ok(page.body.includes('alpha'));

    write(path.join(hub, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta skill\n---\nBody\n');
    const live = await request(port, 'GET', '/api/v1/catalog');
    assert.equal(live.status, 200);
    assert.equal(JSON.parse(live.body).counts.skills, 2);
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('cmdRegistryServe: geçersiz port 1, fake server ile listening mesajı', async () => {
  const { resolved } = mkHub();
  const errs = [];
  assert.equal(await cmdRegistryServe({ port: 'abc', resolved, err: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.length === 1);

  class FakeServer extends EventEmitter {
    listen() { process.nextTick(() => this.emit('listening')); }
    address() { return { port: 4999 }; }
  }
  const logs = [];
  assert.equal(await cmdRegistryServe({
    port: 0, resolved, log: (...a) => logs.push(a.join(' ')), serverFactory: () => new FakeServer(),
  }), 0);
  assert.ok(logs.join('\n').includes('127.0.0.1:4999'));
});

test('registry dashboard + tokenlı publish: auth, setup/profil yazma, backup, hata kodları', async () => {
  const { resolved, hub, home } = mkHub();
  const ro = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-18T17:30:00.000Z') });
  const roPort = await listen(ro);
  try {
    const dash = await request(roPort, 'GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.match(dash.headers['content-type'], /^text\/html; charset=utf-8/i);
    assert.ok(dash.body.includes('Registry dashboard'));
    assert.ok(dash.body.includes('data-section="skills"'));
    assert.ok(dash.body.includes('Writes: disabled'));
    const disabled = await request(roPort, 'POST', '/api/v1/publish/setup', {
      body: JSON.stringify({ name: 'x', description: 'd', recommendedBy: 'a', tags: ['node'], skills: [], agents: [], mcp: [] }),
    });
    assert.equal(disabled.status, 403);
    assert.deepEqual(JSON.parse(disabled.body), { error: 'write-disabled' });
  } finally {
    await new Promise((r) => ro.close(r));
  }

  const token = 'top-secret-token-123';
  const rw = createRegistryServer({ resolved, token, now: () => new Date('2026-12-18T17:30:00.000Z') });
  const port = await listen(rw);
  try {
    const dash = await request(port, 'GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.ok(dash.body.includes('enabled'));
    assert.ok(!dash.body.includes(token));

    const noAuth = await request(port, 'POST', '/api/v1/publish/setup', { body: '{}' });
    assert.equal(noAuth.status, 401);
    assert.deepEqual(JSON.parse(noAuth.body), { error: 'unauthorized' });
    const wrong = await request(port, 'POST', '/api/v1/publish/setup', { headers: { Authorization: 'Bearer wrong' }, body: '{}' });
    assert.equal(wrong.status, 401);
    const invalidJson = await request(port, 'POST', '/api/v1/publish/setup', { headers: { Authorization: `Bearer ${token}` }, body: '{bad' });
    assert.equal(invalidJson.status, 400);
    assert.equal(JSON.parse(invalidJson.body).error, 'invalid-json');

    const setupBody = { name: 'api', description: 'API setup', recommendedBy: 'ali', tags: ['node'], skills: ['alpha'], agents: [], mcp: [] };
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const created = await request(port, 'POST', '/api/v1/publish/setup', { headers: auth, body: JSON.stringify(setupBody) });
    assert.equal(created.status, 201, created.body);
    const createdJson = JSON.parse(created.body);
    assert.equal(createdJson.type, 'setups');
    assert.equal(createdJson.file, 'setups/api.json');
    assert.equal(createdJson.unchanged, false);
    const setupFile = path.join(hub, 'setups', 'api.json');
    assert.ok(fs.existsSync(setupFile));
    assert.equal(JSON.parse(fs.readFileSync(setupFile, 'utf8')).name, 'api');

    const again = await request(port, 'POST', '/api/v1/publish/setup', { headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(setupBody) });
    assert.equal(again.status, 200);
    assert.equal(JSON.parse(again.body).unchanged, true);

    const modified = JSON.stringify({ ...setupBody, description: 'Changed' }, null, 2);
    fs.writeFileSync(setupFile, modified);
    const recreated = await request(port, 'POST', '/api/v1/publish/setup', { headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(setupBody) });
    assert.equal(recreated.status, 201);
    const recreatedJson = JSON.parse(recreated.body);
    assert.ok(recreatedJson.backup && fs.existsSync(recreatedJson.backup));
    assert.equal(fs.readFileSync(recreatedJson.backup, 'utf8'), modified);

    const invalidSetup = await request(port, 'POST', '/api/v1/publish/setup', { headers: auth, body: JSON.stringify({ name: '../evil', bad: 1 }) });
    assert.equal(invalidSetup.status, 422);
    assert.equal(JSON.parse(invalidSetup.body).error, 'invalid');

    const profileBody = { version: 1, name: 'webprof', description: 'Web profile', tags: ['react'], setups: [], skills: [], agents: [], mcp: [] };
    const profileRes = await request(port, 'POST', '/api/v1/publish/profile', { headers: auth, body: JSON.stringify(profileBody) });
    assert.equal(profileRes.status, 201, profileRes.body);
    assert.equal(JSON.parse(profileRes.body).file, 'profiles/webprof.json');
    assert.ok(fs.existsSync(path.join(hub, 'profiles', 'webprof.json')));
    const invalidProfile = await request(port, 'POST', '/api/v1/publish/profile', {
      headers: auth, body: JSON.stringify({ version: 1, name: 'webprof', description: '', tags: [] }),
    });
    assert.equal(invalidProfile.status, 422);

    const outside = path.join(home, 'outside-evil');
    fs.mkdirSync(outside, { recursive: true });
    const linkPath = path.join(hub, 'setups', 'evil.json');
    fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    const unsafe = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: auth, body: JSON.stringify({ ...setupBody, name: 'evil' }),
    });
    assert.equal(unsafe.status, 409);
    assert.deepEqual(JSON.parse(unsafe.body), { error: 'unsafe-target' });

    const big = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...setupBody, name: 'big', description: 'x'.repeat(70000) }),
    });
    assert.equal(big.status, 413);
    assert.equal(JSON.parse(big.body).error, 'payload-too-large');

    assert.ok(!created.body.includes(token));
  } finally {
    await new Promise((r) => rw.close(r));
  }
});

test('registry dashboard: makine harness MCP adları görünür, secret değerler görünmez', async () => {
  const { resolved, home } = mkHub();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeJson(path.join(home, '.claude.json'), {
    mcpServers: {
      exa: { command: 'exa-mcp', env: { API_TOKEN: 'secret-value-xyz' } },
      rider: { url: 'http://user:pass@example.test/mcp' },
    },
  });
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-18T17:30:00.000Z') });
  const port = await listen(server);
  try {
    const dash = await request(port, 'GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.ok(dash.body.includes('This machine'));
    assert.ok(dash.body.includes('MCP servers'));
    assert.ok(dash.body.includes('exa'));
    assert.ok(dash.body.includes('rider'));
    assert.ok(!dash.body.includes('secret-value-xyz'));
    assert.ok(!dash.body.includes('user:pass'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
