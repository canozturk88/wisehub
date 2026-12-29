'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { resolveConfig } = require('../src/config.js');
const { readJournal } = require('../src/safe-write.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  planMarketplace, cmdMarketplace, normalizeFormats, sanitizeMarketplaceName, PLUGIN_SCHEMA, MCP_SCHEMA,
} = require('../src/marketplace.js');

const SECRET = 'leak-me-123';
const TOKEN_RE = /\$\{TOKEN\}/g;

function mkHub() {
  const home = mkdtemp(path.join(os.tmpdir(), 'wsh-mkt-'));
  const hubRoot = path.join(home, 'hub');
  const w = (rel, content) => {
    const f = path.join(hubRoot, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  };
  const wj = (rel, v) => w(rel, JSON.stringify(v, null, 2));
  wj('hub.json', { name: 'Acme Hub', description: 'Acme team hub', owner: 'Acme', version: '1.2.3' });
  w('skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Alpha skill.\n---\n\nRun alpha with ${TOKEN}.\n');
  w('skills/alpha/scripts/run.sh', 'echo alpha\n');
  w('skills/alpha/assets/blob.bin', Buffer.from([0, 1, 2, 255, 0, 10]));
  w('agents/reviewer.md', '---\nname: reviewer\ndescription: Reviews code.\n---\n\nReview.\n');
  wj('mcp/api.json', {
    url: 'https://example.invalid/mcp', type: 'http', headers: { Authorization: 'Bearer ${TOKEN}' },
    env: { API_TOKEN: '${TOKEN}' }, description: 'API', sourceUrl: 'https://example.invalid',
  });
  wj('mcp/local.json', { command: 'node', args: ['${HOME}/srv.js'], env: { TOKEN: '${TOKEN}' }, description: 'local' });
  w('hooks/tidy.json', JSON.stringify({ name: 'tidy', event: 'Stop', command: 'true' }));
  wj('setups/full.json', {
    name: 'full', description: 'Full stack setup', recommendedBy: 'ali', tags: ['web', 'api'],
    skills: ['alpha', 'missing'], agents: ['reviewer', 'ghost'], mcp: ['api', 'local', 'nope'],
  });
  wj('setups/empty.json', { name: 'empty', description: 'Nothing here', tags: [] });
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hubRoot }, lang: 'en' }));
  const resolved = resolveConfig({ homeDir: home });
  return { home, hubRoot, resolved, cleanup: () => rmTree(home) };
}

function listFiles(root) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out.push(path.relative(root, f));
    }
  };
  walk(root);
  return out.sort();
}

function byPath(plan, p) {
  return plan.files.find((f) => f.path === p);
}

function withSecretEnv(fn) {
  const prev = process.env.TOKEN;
  process.env.TOKEN = SECRET;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.TOKEN;
    else process.env.TOKEN = prev;
  }
}

function capture() {
  const lines = [];
  return { lines, log: (m) => lines.push(String(m)), err: (m) => lines.push(String(m)) };
}

test('normalizeFormats / sanitizeMarketplaceName: all genişlemesi, bilinmeyenler, ayrılmış adlar', () => {
  assert.deepEqual(normalizeFormats(undefined), { formats: ['claude'], unsupported: [] });
  assert.deepEqual(normalizeFormats(' claude , codex '), { formats: ['claude'], unsupported: ['codex'] });
  const all = normalizeFormats('all');
  assert.deepEqual(all.formats, ['claude', 'agent-plugins']);
  assert.ok(all.unsupported.includes('codex'));
  assert.deepEqual(normalizeFormats(['nope']).unsupported, ['nope']);
  assert.equal(sanitizeMarketplaceName('Acme Hub').name, 'Acme-Hub');
  assert.equal(sanitizeMarketplaceName('agent-skills').name, 'agent-skills-hub');
  assert.equal(sanitizeMarketplaceName('claudeai-x').name, 'claudeai-x-hub');
  assert.equal(sanitizeMarketplaceName('../../etc').name, 'etc');
  assert.equal(sanitizeMarketplaceName('   ').name, 'wisehub-hub');
});

test('planMarketplace (claude): saf plan, belgelenmiş alanlar, ${TOKEN} aynen kalır, env sızmaz', () => {
  const h = mkHub();
  try {
    const before = listFiles(h.home);
    const plan = withSecretEnv(() => planMarketplace({ resolved: h.resolved }));
    assert.equal(plan.ok, true);
    assert.deepEqual(plan.formats, ['claude']);
    assert.equal(plan.outDir, h.hubRoot);
    assert.deepEqual(listFiles(h.home), before, 'plan hiçbir dosya yazmamalı');
    assert.ok(!fs.existsSync(h.resolved.paths.backupDir), 'plan yedek klasörü oluşturmamalı');

    // Bir setup → bir eklenti; eksik bileşenler uyarıyla atlanır.
    assert.equal(plan.plugins.length, 2);
    const full = plan.plugins.find((p) => p.name === 'full');
    assert.deepEqual(full.skills, ['alpha']);
    assert.deepEqual(full.agents, ['reviewer']);
    assert.deepEqual(full.mcp, ['api', 'local']);
    assert.deepEqual(full.hooks, []);
    const codes = plan.warnings.map((w) => w.code);
    for (const code of ['renamedMarketplace', 'missingSkill', 'missingAgent', 'missingMcp', 'emptyPlugin', 'hooksSkipped']) {
      assert.ok(codes.includes(code), `uyarı bekleniyordu: ${code}`);
    }

    // Dosya düzeni
    for (const p of [
      '.claude-plugin/marketplace.json',
      'plugins/full/.claude-plugin/plugin.json',
      'plugins/full/.mcp.json',
      'plugins/full/skills/alpha/SKILL.md',
      'plugins/full/skills/alpha/scripts/run.sh',
      'plugins/full/skills/alpha/assets/blob.bin',
      'plugins/full/agents/reviewer.md',
    ]) {
      assert.ok(byPath(plan, p), `dosya eksik: ${p}`);
      assert.equal(byPath(plan, p).action, 'create');
    }
    assert.equal(byPath(plan, 'plugins/full/skills/alpha/assets/blob.bin').encoding, 'base64');
    assert.equal(byPath(plan, 'plugins/empty/.mcp.json'), undefined, 'MCP yoksa .mcp.json yazılmamalı');

    // Belgelenmiş zorunlu alanlar
    const market = JSON.parse(byPath(plan, '.claude-plugin/marketplace.json').content);
    assert.equal(typeof market.name, 'string');
    assert.match(market.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    assert.equal(typeof market.owner.name, 'string');
    assert.ok(market.owner.name.length > 0);
    assert.equal(market.description, 'Acme team hub');
    assert.equal(market.version, '1.2.3');
    assert.ok(Array.isArray(market.plugins) && market.plugins.length === 2);
    for (const entry of market.plugins) {
      assert.match(entry.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
      assert.match(entry.source, /^\.\/plugins\/[a-z0-9._-]+$/);
      assert.equal(typeof entry.description, 'string');
    }
    const entryFull = market.plugins.find((e) => e.name === 'full');
    assert.deepEqual(entryFull.tags, ['web', 'api']);
    assert.equal(byPath(plan, '.claude-plugin/marketplace.json').action, 'create');

    const manifest = JSON.parse(byPath(plan, 'plugins/full/.claude-plugin/plugin.json').content);
    assert.equal(manifest.name, 'full');
    assert.equal(manifest.description, 'Full stack setup');
    assert.equal(manifest.version, '1.2.3');
    assert.equal(manifest.author, 'ali');
    assert.deepEqual(manifest.keywords, ['web', 'api']);

    // MCP: yalnız server alanları; yer tutucular aynen; metadata (description/sourceUrl) atılır
    const mcpJson = JSON.parse(byPath(plan, 'plugins/full/.mcp.json').content);
    assert.deepEqual(Object.keys(mcpJson.mcpServers).sort(), ['api', 'local']);
    assert.equal(mcpJson.mcpServers.api.env.API_TOKEN, '${TOKEN}');
    assert.equal(mcpJson.mcpServers.api.headers.Authorization, 'Bearer ${TOKEN}');
    assert.equal(mcpJson.mcpServers.api.description, undefined);
    assert.equal(mcpJson.mcpServers.api.sourceUrl, undefined);
    assert.deepEqual(mcpJson.mcpServers.local.args, ['${HOME}/srv.js']);
    assert.match(mcpJson.mcpServers.local.command, /^node$/);

    // Sır testi: yer tutucu korunur, env değeri hiçbir dosyada yok
    const all = JSON.stringify(plan.files.map((f) => f.content));
    assert.ok(all.includes('${TOKEN}'), 'placeholder verbatim kalmalı');
    assert.ok(!all.includes(SECRET), 'env değeri sızmamalı');
    assert.ok(TOKEN_RE.test(byPath(plan, 'plugins/full/skills/alpha/SKILL.md').content));
  } finally {
    h.cleanup();
  }
});

test('planMarketplace (agent-plugins / all): plugin.json + mcp.json, codex unsupported', () => {
  const h = mkHub();
  try {
    const portable = planMarketplace({ resolved: h.resolved, formats: ['agent-plugins'] });
    assert.equal(portable.ok, true);
    assert.deepEqual(portable.formats, ['agent-plugins']);
    assert.equal(byPath(portable, '.claude-plugin/marketplace.json'), undefined, 'pazar dosyası standartta yok');
    assert.equal(byPath(portable, 'plugins/full/agents/reviewer.md'), undefined, 'agent bileşeni yok');
    assert.ok(portable.warnings.some((w) => w.code === 'agentsSkipped'));
    const manifest = JSON.parse(byPath(portable, 'plugins/full/plugin.json').content);
    assert.equal(manifest.$schema, PLUGIN_SCHEMA);
    assert.equal(manifest.name, 'full');
    assert.equal(manifest.version, '1.2.3');
    assert.equal(manifest.author.name, 'ali');
    assert.deepEqual(manifest.keywords, ['web', 'api']);
    const mcpJson = JSON.parse(byPath(portable, 'plugins/full/mcp.json').content);
    assert.equal(mcpJson.$schema, MCP_SCHEMA);
    assert.equal(mcpJson.mcpServers.api.type, 'streamable-http');
    assert.equal(mcpJson.mcpServers.api.url, 'https://example.invalid/mcp');
    assert.equal(mcpJson.mcpServers.api.headers.Authorization, 'Bearer ${TOKEN}');
    assert.equal(mcpJson.mcpServers.local.type, 'stdio');
    assert.equal(mcpJson.mcpServers.local.env.TOKEN, '${TOKEN}');
    assert.ok(!JSON.stringify(portable.files).includes(SECRET));

    const both = planMarketplace({ resolved: h.resolved, formats: 'all' });
    assert.deepEqual(both.formats, ['claude', 'agent-plugins']);
    assert.ok(both.warnings.some((w) => w.code === 'unsupportedFormat' && w.format === 'codex'));
    assert.ok(byPath(both, '.claude-plugin/marketplace.json') && byPath(both, 'plugins/full/mcp.json'));

    const onlyCodex = planMarketplace({ resolved: h.resolved, formats: ['codex'] });
    assert.equal(onlyCodex.ok, false);
    assert.equal(onlyCodex.error, 'unsupported-format');
    assert.deepEqual(onlyCodex.files, []);
  } finally {
    h.cleanup();
  }
});

test('cmdMarketplace: önizleme hiçbir şey yazmaz, --apply yazar + günlükler, ikinci apply unchanged', () => {
  const h = mkHub();
  try {
    const before = listFiles(h.home);
    const preview = capture();
    const rc = withSecretEnv(() => cmdMarketplace({ resolved: h.resolved, log: preview.log, err: preview.err }));
    assert.equal(rc, 0);
    assert.deepEqual(listFiles(h.home), before, 'önizleme yazmamalı');
    assert.ok(preview.lines.some((l) => l.includes('.claude-plugin/marketplace.json')));
    assert.ok(preview.lines.some((l) => l.includes('Preview only')));

    const apply = capture();
    const rc2 = withSecretEnv(() => cmdMarketplace({ resolved: h.resolved, apply: true, log: apply.log, err: apply.err }));
    assert.equal(rc2, 0);
    const marketFile = path.join(h.hubRoot, '.claude-plugin', 'marketplace.json');
    assert.ok(fs.existsSync(marketFile));
    assert.ok(fs.existsSync(path.join(h.hubRoot, 'plugins', 'full', 'skills', 'alpha', 'assets', 'blob.bin')));
    assert.deepEqual([...fs.readFileSync(path.join(h.hubRoot, 'plugins', 'full', 'skills', 'alpha', 'assets', 'blob.bin'))], [0, 1, 2, 255, 0, 10]);
    const journal = readJournal({ backupDir: h.resolved.paths.backupDir });
    assert.equal(journal.entries.length, 1);
    assert.equal(journal.entries[0].command, 'marketplace');
    assert.ok(journal.entries[0].created.includes(marketFile));

    const second = capture();
    const rc3 = cmdMarketplace({ resolved: h.resolved, apply: true, log: second.log, err: second.err });
    assert.equal(rc3, 0);
    assert.ok(second.lines.some((l) => l.includes('Nothing to write')));
    assert.equal(readJournal({ backupDir: h.resolved.paths.backupDir }).entries.length, 1, 'değişiklik yoksa yeni günlük olmamalı');
    assert.ok(!fs.readFileSync(marketFile, 'utf8').includes(SECRET));
  } finally {
    h.cleanup();
  }
});

test('cmdMarketplace: değiştirilmiş hedef yazılmadan önce yedeklenir (segments marketplace/...)', () => {
  const h = mkHub();
  try {
    assert.equal(cmdMarketplace({ resolved: h.resolved, apply: true, ...capture() }), 0);
    const target = path.join(h.hubRoot, 'plugins', 'full', '.claude-plugin', 'plugin.json');
    fs.writeFileSync(target, '{"x":1}\n');
    const out = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, apply: true, log: out.log, err: out.err }), 0);
    const backup = path.join(h.resolved.paths.backupDir, 'marketplace', 'plugins', 'full', '.claude-plugin', 'plugin.json');
    assert.ok(fs.existsSync(backup), 'yedek marketplace/ altında olmalı');
    assert.equal(fs.readFileSync(backup, 'utf8'), '{"x":1}\n');
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).name, 'full', 'hedef plandaki içerikle yeniden yazılır');
    const entries = readJournal({ backupDir: h.resolved.paths.backupDir }).entries;
    assert.equal(entries.length, 2);
    assert.equal(entries[0].command, 'marketplace');
    assert.equal(entries[0].entries.length, 1);
    assert.equal(entries[0].entries[0].original, target);
  } finally {
    h.cleanup();
  }
});

test('cmdMarketplace: bilinmeyen/codex biçimi hata, setup yoksa hata, hub içerik klasörüne yazma reddi', () => {
  const h = mkHub();
  try {
    const bad = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, formats: 'nope', log: bad.log, err: bad.err }), 1);
    assert.ok(bad.lines.some((l) => l.includes('nope')));

    const codex = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, formats: ['codex'], json: true, log: codex.log, err: codex.err }), 1);
    const payload = JSON.parse(codex.lines.find((l) => l.trim().startsWith('{')));
    assert.equal(payload.error, 'unsupported-format');
    assert.equal(payload.format, 'codex');

    const unsafe = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, out: h.resolved.paths.skillsDir, apply: true, log: unsafe.log, err: unsafe.err }), 1);
    assert.ok(unsafe.lines.some((l) => l.includes('Refusing')));

    rmTree(h.resolved.paths.setupsDir);
    const none = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, log: none.log, err: none.err }), 1);
    assert.ok(none.lines.some((l) => l.includes('No setups')));
    assert.ok(!fs.existsSync(path.join(h.hubRoot, 'plugins')), 'hata durumunda plugins/ oluşmamalı');
  } finally {
    h.cleanup();
  }
});

test('cmdMarketplace --json: önizleme ve apply çıktısı çözümlenebilir JSON', () => {
  const h = mkHub();
  try {
    const preview = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, json: true, log: preview.log, err: preview.err }), 0);
    const p = JSON.parse(preview.lines.join('\n'));
    assert.equal(p.ok, true);
    assert.equal(p.applied, false);
    assert.equal(p.counts.create, p.files.length);
    assert.ok(p.files.every((f) => typeof f.path === 'string' && typeof f.action === 'string'));
    assert.equal(p.files[0].content, undefined, 'JSON çıktısı içerik taşımamalı');

    const apply = capture();
    assert.equal(cmdMarketplace({ resolved: h.resolved, json: true, apply: true, log: apply.log, err: apply.err }), 0);
    const a = JSON.parse(apply.lines.join('\n'));
    assert.equal(a.applied, true);
    assert.ok(Array.isArray(a.written) && a.written.length === a.counts.create);
    assert.equal(a.journal.ok, true);
    assert.ok(!apply.lines.join('\n').includes(SECRET));
  } finally {
    h.cleanup();
  }
});
