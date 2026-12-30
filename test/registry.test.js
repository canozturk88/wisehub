'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, buildRegistry, createRegistryServer, cmdRegistryIndex, cmdRegistryServe,
  REGISTRY_SCHEMA_VERSION,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-reg-')); }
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
  assert.equal(registry.generator.name, 'wisehub');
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
  assert.equal(registry.catalog.metadata.status, 'missing');
  assert.equal(registry.catalog.items['skills/alpha'].metadata.status, 'approved');
  assert.equal(registry.catalog.items['skills/alpha'].badges.doctor.status, 'ok');

  const jsonLogs = [];
  assert.equal(cmdRegistryIndex({ resolved, json: true, log: (...a) => jsonLogs.push(a.join(' ')), now }), 0);
  const parsed = JSON.parse(jsonLogs.join('\n'));
  assert.deepEqual(Object.keys(parsed).sort(), ['catalog', 'counts', 'generatedAt', 'generator', 'items', 'schemaVersion']);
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
    assert.equal(healthJson.name, 'wisehub');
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
    assert.ok(page.body.includes('href="/dashboard"'), 'portal sayfasından dashboard\'a dönüş linki olmalı');
    assert.ok(page.body.includes('Dashboard'));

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

test('registry catalog metadata + search API + dashboard filtre/rozet/escaping', async () => {
  const { resolved, hub, home } = mkHub();
  const evilNotes = '</script><script>alert(1)</script><b>x & "y"</b>';
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: {
      'skills/alpha': {
        owner: 'Platform & Ops', team: 'Core', collection: 'Platform Core', source: 'https://github.com/acme/ai-hub',
        status: 'approved', tags: ['docs', 'enterprise'], reviewedBy: 'Ali', updatedAt: '2026-12-22',
      },
      'setups/web': {
        owner: 'Frontend', status: 'quarantined', replacement: 'setups/other', notes: evilNotes, tags: ['React'],
        collection: 'Web', source: 'javascript:alert(1)',
      },
    },
  });
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-22T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const catalog = await request(port, 'GET', '/api/v1/catalog');
    assert.equal(catalog.status, 200);
    const reg = JSON.parse(catalog.body);
    assert.equal(reg.catalog.metadata.status, 'ok');
    assert.equal(reg.catalog.metadata.count, 2);
    assert.equal(reg.catalog.metadata.applied, 2);
    assert.deepEqual(reg.catalog.metadata.orphans, []);
    assert.deepEqual(reg.catalog.statusCounts, { approved: 4, draft: 0, deprecated: 0, quarantined: 1, unknown: 0 });
    assert.equal(reg.catalog.items['skills/alpha'].metadata.owner, 'Platform & Ops');
    assert.equal(reg.catalog.items['skills/alpha'].metadata.collection, 'Platform Core');
    assert.equal(reg.catalog.items['skills/alpha'].metadata.source, 'https://github.com/acme/ai-hub');
    assert.deepEqual(reg.catalog.items['skills/alpha'].metadata.tags, ['docs', 'enterprise']);
    assert.equal(reg.catalog.items['skills/alpha'].badges.doctor.status, 'ok');
    assert.equal(reg.catalog.items['skills/alpha'].badges.security.status, 'ok');
    assert.ok(reg.catalog.items['skills/alpha'].badges.eval);
    assert.equal(reg.catalog.items['setups/web'].metadata.status, 'quarantined');
    assert.equal(reg.catalog.health.doctor.grade.length, 1);

    const item = await request(port, 'GET', '/api/v1/items/skills/alpha');
    assert.equal(item.status, 200);
    const itemJson = JSON.parse(item.body);
    assert.equal(itemJson.metadata.owner, 'Platform & Ops');
    assert.equal(itemJson.badges.doctor.status, 'ok');
    assert.ok(itemJson.details && Array.isArray(itemJson.details.doctor));
    assert.ok(itemJson.details.eval && typeof itemJson.details.eval.score === 'number');

    const issues = await request(port, 'GET', '/api/v1/issues');
    assert.equal(issues.status, 200);
    const issuesJson = JSON.parse(issues.body);
    assert.equal(issuesJson.health.doctor.grade.length, 1);
    assert.equal(issuesJson.items['skills/alpha'].type, 'skills');
    assert.equal(issuesJson.items['skills/alpha'].name, 'alpha');
    assert.ok(Array.isArray(issuesJson.items['skills/alpha'].doctor));
    assert.ok(Array.isArray(issuesJson.items['skills/alpha'].security));
    assert.ok(Array.isArray(issuesJson.items['skills/alpha'].deps));
    assert.equal(issuesJson.items['skills/alpha'].lock.state, 'missing');
    assert.ok(!issues.body.includes('registry-secret-value'));
    const headIssues = await request(port, 'HEAD', '/api/v1/issues');
    assert.equal(headIssues.status, 200);
    assert.equal(headIssues.body, '');
    const plainItem = await request(port, 'GET', '/api/v1/items/agents/reviewer');
    assert.equal(plainItem.status, 200);
    const plainJson = JSON.parse(plainItem.body);
    assert.deepEqual(plainJson.metadata, { status: 'approved' });
    assert.equal(plainJson.badges.doctor.status, 'ok');

    const search = await request(port, 'GET', '/api/v1/search?q=docs%20enterprise');
    assert.equal(search.status, 200);
    const searchJson = JSON.parse(search.body);
    assert.equal(searchJson.query, 'docs enterprise');
    assert.equal(searchJson.total, 1);
    assert.equal(searchJson.items[0].type, 'skills');
    assert.equal(searchJson.items[0].name, 'alpha');
    assert.equal(searchJson.items[0].metadata.owner, 'Platform & Ops');
    assert.equal(searchJson.items[0].metadata.collection, 'Platform Core');
    assert.equal(searchJson.items[0].metadata.source, 'https://github.com/acme/ai-hub');
    assert.equal(searchJson.items[0].badges.doctor.status, 'ok');
    assert.deepEqual(searchJson.filters, {
      type: null, tag: null, owner: null, team: null, collection: null, source: null, status: null,
    });

    const filtered = await request(port, 'GET', '/api/v1/search?type=setup&tag=react&status=quarantined&owner=frontend');
    assert.equal(filtered.status, 200);
    const filteredJson = JSON.parse(filtered.body);
    assert.equal(filteredJson.total, 1);
    assert.equal(filteredJson.items[0].name, 'web');
    assert.equal(filteredJson.items[0].metadata.replacement, 'setups/other');
    assert.ok(!filtered.body.includes('registry-secret-value'));

    const byCollection = await request(port, 'GET', '/api/v1/search?collection=platform%20core');
    assert.equal(byCollection.status, 200);
    assert.deepEqual(JSON.parse(byCollection.body).items.map((x) => `${x.type}/${x.name}`), ['skills/alpha']);
    const bySource = await request(port, 'GET', `/api/v1/search?source=${encodeURIComponent('https://github.com/acme/ai-hub')}`);
    assert.equal(bySource.status, 200);
    assert.deepEqual(JSON.parse(bySource.body).items.map((x) => `${x.type}/${x.name}`), ['skills/alpha']);

    const all = await request(port, 'GET', '/api/v1/search');
    assert.equal(all.status, 200);
    assert.equal(JSON.parse(all.body).total, 5);

    for (const [qs, field] of [
      ['type=nope', 'type'],
      ['status=nope', 'status'],
      [`q=${'x'.repeat(201)}`, 'q'],
      [`collection=${'x'.repeat(121)}`, 'collection'],
      [`source=${'x'.repeat(301)}`, 'source'],
    ]) {
      const bad = await request(port, 'GET', `/api/v1/search?${qs}`);
      assert.equal(bad.status, 400);
      assert.deepEqual(JSON.parse(bad.body), { error: 'invalid-query', detail: field });
    }
    const headSearch = await request(port, 'HEAD', '/api/v1/search?q=alpha');
    assert.equal(headSearch.status, 200);
    assert.equal(headSearch.body, '');

    const dash = await request(port, 'GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.ok(dash.body.includes('class="app"'));
    assert.ok(dash.body.includes('class="sidebar"'));
    assert.ok(dash.body.includes('class="sidebar-nav"'));
    assert.ok(dash.body.includes('class="topbar"'));
    assert.ok(dash.body.includes('id="detail-dialog"'));
    assert.ok(dash.body.includes('id="badge-guide"'));
    assert.ok(dash.body.includes('Info — what do the badges mean?'));
    assert.ok(dash.body.includes('Catalog status.'));
    assert.ok(dash.body.includes('data-health-topic="doctor"'));
    assert.ok(dash.body.includes('data-detail-key="skills/alpha"'));
    assert.ok(dash.body.includes('data-detail-topic="eval"'));
    assert.ok(dash.body.includes('class="detail-link"'));
    assert.ok(dash.body.includes('id="filter-status"'));
    assert.ok(dash.body.includes('id="filter-type"'));
    assert.ok(dash.body.includes('id="filter-tag"'));
    assert.ok(dash.body.includes('id="filter-owner"'));
    assert.ok(dash.body.includes('id="filter-team"'));
    assert.ok(dash.body.includes('id="filter-collection"'));
    assert.ok(dash.body.includes('id="filter-source"'));
    assert.ok(dash.body.includes('data-status="quarantined"'));
    assert.ok(dash.body.includes('data-owner="Platform &amp; Ops"'));
    assert.ok(dash.body.includes('owner: Platform &amp; Ops'));
    assert.ok(dash.body.includes('data-collection="Platform Core"'));
    assert.ok(dash.body.includes('data-source="https://github.com/acme/ai-hub"'));
    assert.ok(dash.body.includes('collection: Platform Core'));
    assert.ok(dash.body.includes('>github.com/acme/ai-hub</a>'));
    assert.ok(!dash.body.includes('source: github.com/acme/ai-hub'));
    assert.ok(!dash.body.includes('class="chip source"'), 'gruplu kartlarda kaynak chip\'i tekrarlanmaz');
    assert.ok(dash.body.includes('class="group-head"'));
    assert.ok(dash.body.includes('<h3>Platform Core</h3>'));
    assert.ok(dash.body.includes('href="https://github.com/acme/ai-hub"'));
    assert.ok(dash.body.includes('rel="noreferrer"'));
    assert.ok(!dash.body.includes('href="javascript:'));
    assert.ok(dash.body.includes('Replacement: setups/other'));
    assert.ok(dash.body.includes('doctor: ok'));
    assert.ok(dash.body.includes('security: ok'));
    assert.ok(dash.body.includes('eval:'));
    assert.ok(dash.body.includes('deps: ok'));
    assert.ok(dash.body.includes('lock: missing'));
    assert.ok(dash.body.includes('&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;b&gt;x &amp; &quot;y&quot;&lt;/b&gt;'));
    assert.ok(!dash.body.includes(evilNotes));
    assert.equal((dash.body.match(/<script>/g) || []).length, 1, 'yalnız tek gerçek script (dashboard JS)');
    assert.equal((dash.body.match(/<\/script>/g) || []).length, 1, 'ham kapanış script enjeksiyonu yok');

    const audit = await request(port, 'GET', '/api/v1/audit');
    assert.equal(audit.status, 200);
    assert.deepEqual(JSON.parse(audit.body), { entries: [], total: 0, limit: 50, rotated: 0, capped: false });
    assert.equal(fs.existsSync(resolved.paths.auditLogFile), false, 'salt-okunur GET istekleri audit dosyası yazmamalı');
    assert.ok(home);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('registry publish audit logu: token/body sızmaz, outcome kaydı, limit, read-only yazmaz', async () => {
  const { resolved } = mkHub();
  const token = 'audit-top-secret-token-999';
  const server = createRegistryServer({ resolved, token, now: () => new Date('2026-12-22T11:00:00.000Z') });
  const port = await listen(server);
  try {
    const dash = await request(port, 'GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(fs.existsSync(resolved.paths.auditLogFile), false, 'GET audit dosyası oluşturmamalı');

    const wrongToken = 'wrong-token-secret-888';
    const unauthorized = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: { Authorization: `Bearer ${wrongToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'leak', secret: 'body-secret-777' }),
    });
    assert.equal(unauthorized.status, 401);

    const setupBody = { name: 'api', description: 'API setup', recommendedBy: 'ali', tags: ['node'], skills: ['alpha'], agents: [], mcp: [] };
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const created = await request(port, 'POST', '/api/v1/publish/setup', { headers: auth, body: JSON.stringify(setupBody) });
    assert.equal(created.status, 201, created.body);
    const unchanged = await request(port, 'POST', '/api/v1/publish/setup', { headers: auth, body: JSON.stringify(setupBody) });
    assert.equal(unchanged.status, 200);
    const badJson = await request(port, 'POST', '/api/v1/publish/profile', { headers: auth, body: '{bad-body-secret-666' });
    assert.equal(badJson.status, 400);

    const auditFile = resolved.paths.auditLogFile;
    assert.ok(fs.existsSync(auditFile));
    const rawAudit = fs.readFileSync(auditFile, 'utf8');
    for (const secret of [token, wrongToken, 'body-secret-777', 'bad-body-secret-666', 'Bearer']) {
      assert.ok(!rawAudit.includes(secret), `audit log sızdırmamalı: ${secret}`);
    }
    const lines = rawAudit.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(lines.length, 4);
    assert.deepEqual(lines.map((e) => e.outcome), ['unauthorized', 'created', 'unchanged', 'invalid-json']);
    assert.equal(lines[0].name, null);
    assert.equal(lines[1].name, 'api');
    assert.equal(lines[1].file, 'setups/api.json');
    assert.equal(lines[1].status, 201);
    assert.equal(lines[2].outcome, 'unchanged');
    assert.equal(lines[3].type, 'profile');
    for (const entry of lines) {
      assert.ok(!Object.prototype.hasOwnProperty.call(entry, 'authorization'));
      assert.ok(!Object.prototype.hasOwnProperty.call(entry, 'ip'));
      assert.ok(!Object.prototype.hasOwnProperty.call(entry, 'token'));
      assert.ok(['publish'].includes(entry.event));
    }

    const audit = await request(port, 'GET', '/api/v1/audit?limit=2');
    assert.equal(audit.status, 200);
    const auditJson = JSON.parse(audit.body);
    assert.equal(auditJson.total, 4);
    assert.equal(auditJson.limit, 2);
    assert.deepEqual(auditJson.entries.map((e) => e.outcome), ['unchanged', 'invalid-json']);
    for (const bad of ['abc', '0', '201', '']) {
      const res = await request(port, 'GET', `/api/v1/audit?limit=${bad}`);
      assert.equal(res.status, 400, `limit=${bad}`);
      assert.deepEqual(JSON.parse(res.body), { error: 'invalid-query', detail: 'limit' });
    }
    const headAudit = await request(port, 'HEAD', '/api/v1/audit');
    assert.equal(headAudit.status, 200);
    assert.equal(headAudit.body, '');
  } finally {
    await new Promise((r) => server.close(r));
  }

  const roHub = mkHub();
  const ro = createRegistryServer({ resolved: roHub.resolved, token: null });
  const roPort = await listen(ro);
  try {
    const res = await request(roPort, 'POST', '/api/v1/publish/setup', {
      headers: { Authorization: 'Bearer ignored' }, body: '{"name":"x"}',
    });
    assert.equal(res.status, 403);
    assert.equal(fs.existsSync(roHub.resolved.paths.auditLogFile), false, 'write-disabled sunucu audit yazmamalı');
  } finally {
    await new Promise((r) => ro.close(r));
  }
});

test('registry publish API güvenlik kapısı: riskli setup 422 security-blocked, secret sızmaz', async () => {
  const { resolved, hub } = mkHub();
  const token = 'security-gate-token-123';
  const server = createRegistryServer({ resolved, token, now: () => new Date('2026-12-22T12:00:00.000Z') });
  const port = await listen(server);
  try {
    const secret = `ghp_${'C'.repeat(24)}`;
    const setupBody = {
      name: 'leaky', description: `Do not store ${secret} here`, recommendedBy: 'ali', tags: ['node'],
      skills: ['alpha'], agents: [], mcp: [],
    };
    const res = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(setupBody),
    });
    assert.equal(res.status, 422);
    const json = JSON.parse(res.body);
    assert.equal(json.error, 'security-blocked');
    assert.ok(json.findings.some((f) => f.code === 'security.hardcoded-secret' && f.severity === 'medium' && f.field === 'description'));
    assert.ok(!res.body.includes(secret), 'secret değeri yanıta sızmamalı');
    assert.equal(fs.existsSync(path.join(hub, 'setups', 'leaky.json')), false);
    const rawAudit = fs.readFileSync(resolved.paths.auditLogFile, 'utf8');
    assert.ok(rawAudit.includes('security-blocked'));
    assert.ok(!rawAudit.includes(secret));

    const lowBody = { ...setupBody, name: 'lowonly', description: 'See http://example.com/docs for details' };
    const allowed = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(lowBody),
    });
    assert.equal(allowed.status, 201, allowed.body);
    assert.ok(fs.existsSync(path.join(hub, 'setups', 'lowonly.json')));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('registry updates: GET /api/v1/updates GitHub release karşılaştırması + dashboard grup rozeti', async () => {
  const { resolved, hub } = mkHub({
    'catalog.json': {
      version: 1,
      items: {
        'skills/alpha': { collection: 'BMAD Method', source: 'https://github.com/bmad-code-org/BMAD-METHOD' },
      },
    },
  });
  write(path.join(hub, 'skills', 'alpha', 'bmod.toml'), '[bmod]\nversion = "7.2.1"\n');
  let called = 0;
  let clock = new Date('2026-12-24T10:00:00.000Z');
  const server = createRegistryServer({
    resolved,
    token: null,
    now: () => clock,
    fetchImpl: async (url) => {
      called += 1;
      assert.ok(url.includes('/bmad-code-org/BMAD-METHOD/releases.atom'));
      return {
        ok: true, status: 200,
        text: async () => '<feed><entry><title>v7.3.0</title><updated>2026-12-23T04:08:16Z</updated></entry></feed>',
      };
    },
  });
  const port = await listen(server);
  try {
    const dash = await request(port, 'GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.ok(dash.body.includes('id="updates-check"'));
    assert.ok(dash.body.includes('Collection updates: check'));
    assert.ok(dash.body.includes('data-update-check'));
    assert.ok(dash.body.includes('data-update-status'));
    assert.ok(dash.body.includes('data-update-source="https://github.com/bmad-code-org/BMAD-METHOD"'));
    assert.ok(dash.body.includes('href="/api/v1/updates"'));
    assert.equal(called, 0, 'dashboard HTML tek başına ağa çıkmaz');

    const updates = await request(port, 'GET', '/api/v1/updates');
    assert.equal(updates.status, 200);
    assert.equal(updates.headers['cache-control'], 'no-store');
    const json = JSON.parse(updates.body);
    assert.equal(json.sources.length, 1);
    assert.equal(json.sources[0].name, 'BMAD Method');
    assert.equal(json.sources[0].localVersion, '7.2.1');
    assert.equal(json.sources[0].latestTag, 'v7.3.0');
    assert.equal(json.sources[0].status, 'outdated');
    assert.equal(json.outdated, true);
    assert.equal(json.cached, false);
    assert.equal(json.generatedAt, '2026-12-24T10:00:00.000Z');
    assert.equal(called, 1);

    // 60 s TTL önbelleği: ikinci istek ağa çıkmaz, uçuşta tekilleştirilir; TTL dolunca yeniden çekilir
    const cached = await request(port, 'GET', '/api/v1/updates');
    assert.equal(cached.status, 200);
    assert.equal(JSON.parse(cached.body).cached, true);
    assert.equal(JSON.parse(cached.body).generatedAt, '2026-12-24T10:00:00.000Z', 'cached yanıt üretim zamanını korur');
    const head = await request(port, 'HEAD', '/api/v1/updates');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(called, 1);
    clock = new Date('2026-12-24T10:00:45.000Z');
    await request(port, 'GET', '/api/v1/updates');
    assert.equal(called, 1, 'TTL içinde');
    clock = new Date('2026-12-24T10:01:01.000Z');
    const refreshed = await request(port, 'GET', '/api/v1/updates');
    assert.equal(JSON.parse(refreshed.body).cached, false);
    assert.equal(JSON.parse(refreshed.body).generatedAt, '2026-12-24T10:01:01.000Z');
    assert.equal(called, 2, 'TTL doldu');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('registry: kararlı 422 kodları, unknown durumu HTTP/dashboard, zenginleştirilmiş health, registry memo', async () => {
  const { resolved, hub, home } = mkHub();
  let clock = new Date('2026-12-25T10:00:00.000Z');
  const token = 'codes-token-123';
  const server = createRegistryServer({ resolved, token, now: () => clock });
  const port = await listen(server);
  try {
    // health: sürüm/şema, auth, kuyruk derinliği, katalog metadata, imza durumu; secret yok
    const health = JSON.parse((await request(port, 'GET', '/api/v1/health')).body);
    assert.equal(health.ok, true);
    assert.equal(health.name, 'wisehub');
    assert.equal(typeof health.version, 'string');
    assert.equal(health.schemaVersion, 1);
    assert.equal(health.auth, 'token');
    assert.deepEqual(health.queue, { status: 'missing', pending: 0, approved: 0, rejected: 0, total: 0, http: 'disabled' });
    assert.deepEqual(health.catalog, { status: 'missing', error: null, count: 0 });
    assert.equal(health.signatures.status, 'missing');
    assert.equal(health.signatures.trusted, false);
    assert.deepEqual(health.signatures.errors, ['signature-missing']);
    assert.deepEqual(health.signatures.checks, { catalogSummary: false, lock: false });
    assert.equal(health.time, '2026-12-25T10:00:00.000Z');
    assert.ok(!JSON.stringify(health).includes(token));

    // Kuyruk derinliği + geçersiz katalog/metadata durumları
    const { submitQueuePayload, decideQueueSubmission } = require('../wisehub.js');
    const sub = { name: 'api', description: 'API setup', recommendedBy: 'ali', tags: ['node'], skills: ['alpha'], agents: [], mcp: [] };
    const s1 = submitQueuePayload({ resolved, raw: sub, apply: true, now: clock });
    assert.equal(s1.ok, true, s1.error);
    const s2 = submitQueuePayload({ resolved, raw: { ...sub, name: 'api2' }, apply: true, now: clock });
    assert.equal(decideQueueSubmission({ resolved, id: s1.submission.id, action: 'approve', apply: true, now: clock }).ok, true);
    write(path.join(hub, 'catalog.json'), '{bozuk');
    let h2 = JSON.parse((await request(port, 'GET', '/api/v1/health')).body);
    assert.deepEqual(h2.queue, { status: 'ok', pending: 1, approved: 1, rejected: 0, total: 2, http: 'disabled' });
    assert.deepEqual(h2.catalog, { status: 'invalid', error: 'invalid-json', count: 0 });
    write(resolved.paths.queueFile, '{bozuk');
    h2 = JSON.parse((await request(port, 'GET', '/api/v1/health')).body);
    assert.deepEqual(h2.queue, { status: 'invalid', error: 'invalid-json', pending: null, approved: null, rejected: null, total: null, http: 'disabled' });
    fs.rmSync(resolved.paths.queueFile, { force: true });

    // unknown: catalog.json geçersiz → tüm öğeler unknown (eski: approved'a düşerdi)
    const cat = JSON.parse((await request(port, 'GET', '/api/v1/catalog')).body);
    assert.equal(cat.catalog.metadata.status, 'invalid');
    for (const key of Object.keys(cat.catalog.items)) assert.equal(cat.catalog.items[key].metadata.status, 'unknown', key);
    assert.equal(cat.catalog.statusCounts.unknown, 6, '5 öğe + onaylanan api setup');
    assert.equal(cat.catalog.statusCounts.approved, 0);
    const item = JSON.parse((await request(port, 'GET', '/api/v1/items/skills/alpha')).body);
    assert.equal(item.metadata.status, 'unknown');
    const found = JSON.parse((await request(port, 'GET', '/api/v1/search?status=unknown')).body);
    assert.equal(found.total, 6);
    assert.equal(JSON.parse((await request(port, 'GET', '/api/v1/search?status=approved')).body).total, 0);
    assert.equal(JSON.parse((await request(port, 'GET', '/api/v1/search?status=nope')).body).error, 'invalid-query');
    const dash = await request(port, 'GET', '/dashboard');
    assert.ok(dash.body.includes('data-status="unknown"'));
    assert.ok(dash.body.includes('<option value="unknown">unknown</option>'));
    assert.ok(dash.body.includes('Item statuses are shown as <code>unknown</code>'));
    assert.ok(dash.body.includes('<span class="badge status status-unknown">unknown</span>'));
    assert.ok(dash.body.includes('.badge.status-unknown{'));
    assert.equal((dash.body.match(/data-status="approved"/g) || []).length, 0);

    // Registry memo: aynı parmak izi + 2 s → tek build; hub değişince / TTL dolunca yeniden
    const stats = () => server.registryCache.stats();
    const builds0 = stats().builds;
    await request(port, 'GET', '/api/v1/catalog');
    await request(port, 'GET', '/api/v1/search?q=alpha');
    await request(port, 'GET', '/api/v1/issues');
    await request(port, 'GET', '/dashboard');
    assert.equal(stats().builds, builds0, 'dashboard/search/issues aynı build\'i paylaşır');
    assert.ok(stats().hits >= 4);
    write(path.join(hub, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta skill\n---\nBody\n');
    const live = JSON.parse((await request(port, 'GET', '/api/v1/catalog')).body);
    assert.equal(live.counts.skills, 2);
    assert.equal(stats().builds, builds0 + 1, 'parmak izi değişti → yeniden build');
    clock = new Date('2026-12-25T10:00:02.001Z');
    await request(port, 'GET', '/api/v1/catalog');
    assert.equal(stats().builds, builds0 + 2, 'TTL doldu → yeniden build');

    // Kararlı 422 kodları: detail ham mesaj (geriye dönük), code kararlı; error ham girdi yansıtmaz
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const cases = [
      [{ name: '../evil', bad: 1 }, 'invalid-name'],
      [{ ...sub, tags: 'react' }, 'invalid-tags'],
      [{ ...sub, description: 42 }, 'invalid-description'],
      [{ ...sub, skills: ['../x'] }, 'invalid-skills'],
      [{ ...sub, name: 'p', recommendedBy: 7 }, 'invalid-recommendedby'],
    ];
    for (const [body, code] of cases) {
      const res = await request(port, 'POST', '/api/v1/publish/setup', { headers: auth, body: JSON.stringify(body) });
      assert.equal(res.status, 422, res.body);
      const j = JSON.parse(res.body);
      assert.equal(j.error, 'invalid');
      assert.equal(j.code, code, j.detail);
      assert.equal(typeof j.detail, 'string');
      assert.ok(!j.error.includes('../evil'));
    }
    const prof = await request(port, 'POST', '/api/v1/publish/profile', {
      headers: auth, body: JSON.stringify({ version: 2, name: 'p', description: 'd', tags: ['react'] }),
    });
    assert.equal(JSON.parse(prof.body).code, 'invalid-version');
    const registryMod = require('../src/registry.js');
    assert.equal(registryMod.stableInvalidCode('invalid-type'), 'invalid-type');
    assert.equal(registryMod.stableInvalidCode('payload is required'), 'payload-required');
    assert.equal(registryMod.stableInvalidCode('Geçersiz setup (JSON nesnesi bekleniyor)'), 'invalid-object');
    assert.equal(registryMod.stableInvalidCode('Profile must be a JSON object'), 'invalid-object');
    assert.equal(registryMod.stableInvalidCode('Unknown field: x'), 'unknown-field');
    assert.equal(registryMod.stableInvalidCode('Invalid mcp entry: "x"'), 'invalid-mcp');
    assert.equal(registryMod.stableInvalidCode('tags must be a non-empty array'), 'invalid-tags');
    assert.equal(registryMod.stableInvalidCode('description must be a non-empty string'), 'invalid-description');
    assert.equal(registryMod.stableInvalidCode('Invalid profile name'), 'invalid-name');
    assert.equal(registryMod.stableInvalidCode('Setup adı dosya adıyla eşleşmiyor: "a" ≠ "b"'), 'invalid-name');
    assert.equal(registryMod.stableInvalidCode('notes must be a string'), 'invalid-notes');
    assert.equal(registryMod.stableInvalidCode('something else'), 'invalid-field');
    assert.deepEqual(registryMod.parseAllowedHosts('A.corp, b.corp'), { ok: true, hosts: ['a.corp', 'b.corp'] });
    assert.equal(registryMod.parseAllowedHosts('bad!host').ok, false);
  assert.equal(registryMod.parseAllowedHosts('http://x').ok, false);
    assert.equal(registryMod.isAllowedHost('localhost:4180'), true);
    assert.equal(registryMod.isAllowedHost('[::1]:4180'), true);
    assert.equal(registryMod.isAllowedHost('127.0.0.1'), true);
    assert.equal(registryMod.isAllowedHost('evil.example'), false);
    assert.equal(registryMod.isAllowedHost('evil.example', ['evil.example']), true);
    assert.equal(registryMod.isAllowedHost(''), false);
  } finally {
    await new Promise((r) => server.close(r));
  }
  // İmza doğrulayıcı hata fırlatırsa health 'unavailable' döner (sunucu çökmez)
  const cacheMod = require('../src/registry-cache.js');
  const hubResolved = mkHub().resolved;
  const fp1 = cacheMod.hubFingerprint({ resolved: hubResolved });
  assert.equal(fp1.truncated, false);
  assert.ok(fp1.count >= 5);
  const fp0 = cacheMod.hubFingerprint({ resolved: { paths: {} } });
  assert.equal(fp0.key, 'no-hub');
  const fpSmall = cacheMod.hubFingerprint({ resolved: hubResolved, budget: 3 });
  assert.equal(fpSmall.truncated, true);
  write(path.join(hubResolved.paths.hubRoot, 'agents', 'extra.md'), '---\nname: extra\ndescription: E\n---\nB\n');
  assert.notEqual(cacheMod.hubFingerprint({ resolved: hubResolved }).key, fp1.key);
  fs.mkdirSync(path.join(hubResolved.paths.hubRoot, '.git', 'objects'), { recursive: true });
  const fpBeforeGit = cacheMod.hubFingerprint({ resolved: hubResolved }).key;
  write(path.join(hubResolved.paths.hubRoot, '.git', 'objects', 'ab'), 'x');
  assert.equal(cacheMod.hubFingerprint({ resolved: hubResolved }).key, fpBeforeGit, '.git parmak izini değiştirmez');
  const failing = createRegistryServer({
    resolved: hubResolved, token: null, signatureVerifier: () => { throw new Error('boom-secret'); },
  });
  const failingPort = await listen(failing);
  try {
    const h = JSON.parse((await request(failingPort, 'GET', '/api/v1/health')).body);
    assert.deepEqual(h.signatures, { status: 'unavailable', error: 'verify-failed' });
    assert.equal(h.auth, 'none');
  } finally {
    await new Promise((r) => failing.close(r));
  }
  // Proxy modu: health açık, kuyruk HTTP etkin, auth trusted-proxy
  const proxy = createRegistryServer({ resolved: hubResolved, trustedProxy: true, roles: { version: 1, defaultRole: 'reader', users: {}, groups: {} } });
  const proxyPort = await listen(proxy);
  try {
    const h = JSON.parse((await request(proxyPort, 'GET', '/api/v1/health')).body);
    assert.equal(h.auth, 'trusted-proxy');
    assert.equal(h.queue.http, 'enabled');
  } finally {
    await new Promise((r) => proxy.close(r));
  }
  assert.ok(home);
});

function savedMachineState(name, slug, savedAt, extra = {}) {
  return {
    version: 1, name, slug, savedAt, wisehub: '1.24.0',
    platform: { os: 'win32', arch: 'x64' },
    harnesses: [{ id: 'claude', enabled: true, skills: 1 }],
    skills: [{ name: 'beta', sha256: 'b1', version: '1.0.0', collection: null, source: null }],
    agents: [], mcp: [], setups: [],
    summary: { skills: 1, agents: 0, mcp: 0, setups: 0 },
    ...extra,
  };
}

test('registry /machines: liste + varsayılan canlı karşılaştırma + navigasyon + HEAD/POST', async () => {
  const { home, hub } = mkHub();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1, hub: { root: hub }, lang: 'en', machine: { name: 'Mac' },
  });
  const resolved = resolveConfig({ homeDir: home });
  writeJson(path.join(hub, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const page = await request(port, 'GET', '/machines');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /^text\/html; charset=utf-8/i);
    assert.ok(page.body.startsWith('<!doctype html>'));
    assert.ok(page.body.includes('data-slug="windows-1"'));
    assert.ok(page.body.includes('<option value="this" selected'));
    assert.ok(page.body.includes('<form method="get" action="/machines">'));
    assert.ok(page.body.includes('Missing on This machine (portal host, live) — present on Windows 1'));
    assert.ok(page.body.includes('Only on This machine (portal host, live) — not on Windows 1'));
    assert.ok(page.body.includes('beta') && page.body.includes('alpha'));
    assert.ok(!page.body.includes('registry-secret-value'));
    const head = await request(port, 'HEAD', '/machines');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    const post = await request(port, 'POST', '/machines');
    assert.equal(post.status, 405);
    const portal = await request(port, 'GET', '/');
    assert.ok(portal.body.includes('href="/machines"'), 'portal sayfasında machines linki olmalı');
    const dash = await request(port, 'GET', '/dashboard');
    assert.ok(dash.body.includes('href="/machines"'), 'dashboard yan menüsünde machines linki olmalı');
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('registry /machines: kayıtlı-kayıtlı karşılaştırma, bilinmeyen hedef, bozuk state, boş liste', async () => {
  const { home, hub } = mkHub();
  const resolved = resolveConfig({ homeDir: home });
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const empty = await request(port, 'GET', '/machines');
    assert.equal(empty.status, 200);
    assert.ok(empty.body.includes('No saved machines yet'));
    assert.ok(!empty.body.includes('<form method="get" action="/machines">'));

    writeJson(path.join(hub, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
    writeJson(path.join(hub, 'machines', 'mac.json'), savedMachineState('Mac', 'mac', '2026-12-28T09:00:00.000Z', {
      platform: { os: 'darwin', arch: 'x64' },
      skills: [{ name: 'alpha', sha256: 'a1', version: '1.0.0', collection: null, source: null }],
      agents: ['reviewer'],
    }));
    write(path.join(hub, 'machines', 'bad.json'), '{not json');

    const pair = await request(port, 'GET', '/machines?a=windows-1&b=mac');
    assert.equal(pair.status, 200);
    assert.ok(pair.body.includes('Windows 1 ⇄ Mac'));
    assert.ok(pair.body.includes('data-stat="install"'));
    assert.ok(pair.body.includes('reviewer'));
    assert.ok(pair.body.includes('bad.json'));
    assert.ok(pair.body.includes('Skipped invalid machine state file'));

    const unknown = await request(port, 'GET', '/machines?a=%3Cb%3Ex%3C%2Fb%3E');
    assert.equal(unknown.status, 200);
    assert.ok(unknown.body.includes('&quot;&lt;b&gt;x&lt;/b&gt;&quot;') || unknown.body.includes('&lt;b&gt;x&lt;/b&gt;'));
    assert.ok(!unknown.body.includes('<b>x</b>'));

    const same = await request(port, 'GET', '/machines?a=mac&b=mac');
    assert.equal(same.status, 200);
    assert.ok(same.body.includes('same machine'));
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('registry /machines: skills dizini yoksa canlı seçenek pasif, kayıtlı-kayıtlı varsayılan', async () => {
  const { home, hub } = mkHub();
  fs.rmSync(path.join(hub, 'skills'), { recursive: true, force: true });
  const resolved = resolveConfig({ homeDir: home });
  writeJson(path.join(hub, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
  writeJson(path.join(hub, 'machines', 'mac.json'), savedMachineState('Mac', 'mac', '2026-12-28T09:00:00.000Z'));
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const page = await request(port, 'GET', '/machines');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('<option value="this" disabled>'));
    assert.ok(page.body.includes('Live state of this machine is unavailable'));
    assert.ok(page.body.includes('data-stat="install"'), 'kayıtlı-kayıtlı karşılaştırma varsayılan olmalı');
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('registry /machines: machine.repo yönetilen klonu varsa durumlar klondan okunur', async () => {
  const { home, hub } = mkHub();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1, hub: { root: hub }, lang: 'en',
    machine: { repo: 'https://github.com/acme/team-hub.git' },
  });
  const resolved = resolveConfig({ homeDir: home });
  const clone = path.join(home, '.wise-skill-hub', 'repos', 'acme-team-hub');
  fs.mkdirSync(path.join(clone, '.git'), { recursive: true });
  writeJson(path.join(clone, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const page = await request(port, 'GET', '/machines');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('data-slug="windows-1"'), 'durum yönetilen klondan okunmalı');
  } finally {
    await new Promise((res) => server.close(res));
  }
});
