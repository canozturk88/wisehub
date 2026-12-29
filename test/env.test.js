'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, collectEnvSnapshot, diffEnvSnapshots, cmdEnvSnapshot, cmdEnvCompare,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-env-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }

function mkWorld() {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\nBody\n');
  write(path.join(hub, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: R\n---\nBody\n');
  writeJson(path.join(hub, 'mcp', 'pgbot.json'), { command: 'npx', args: ['-y', 'pkg'], env: { API_TOKEN: 'ENV_SECRET_VALUE' } });
  writeJson(path.join(hub, 'setups', 'web.json'), { name: 'web', description: 'Web setup', recommendedBy: 'ali', tags: ['react'], skills: ['alpha'], agents: [], mcp: [] });
  writeJson(path.join(hub, 'profiles', 'front.json'), { version: 1, name: 'front', description: 'Front', tags: ['react'], setups: ['web'], skills: ['alpha'], agents: [], mcp: [] });

  fs.mkdirSync(path.join(home, '.claude', 'skills', 'alpha'), { recursive: true });
  write(path.join(home, '.claude', 'agents', 'reviewer.md'), 'agent\n');
  writeJson(path.join(home, '.claude.json'), {
    mcpServers: {
      exa: { command: 'exa-mcp', env: { API_KEY: 'claude-secret-value' } },
      rider: { url: 'http://user:pass@example.test/mcp' },
    },
  });
  fs.mkdirSync(path.join(home, '.cursor', 'skills', 'alpha'), { recursive: true });
  writeJson(path.join(home, '.cursor', 'mcp.json'), { mcpServers: { cur: { command: 'cur-mcp' } } });
  const resolved = resolveConfig({ homeDir: home });
  return { resolved, home, hub };
}
const NOW = new Date('2026-12-18T18:30:00.000Z');

test('collectEnvSnapshot: harness envanteri + hub adları, secret değerleri yok', () => {
  const { resolved } = mkWorld();
  const snap = collectEnvSnapshot({ resolved, now: NOW });
  assert.equal(snap.version, 1);
  assert.equal(snap.createdAt, NOW.toISOString());
  assert.equal(typeof snap.cli.version, 'string');
  assert.deepEqual(snap.hub, {
    skills: ['alpha'], agents: ['reviewer'], mcp: ['pgbot'], setups: ['web'], profiles: ['front'],
  });
  const ids = snap.harnesses.map((h) => h.id);
  assert.deepEqual(ids, [...ids].sort());
  const claude = snap.harnesses.find((h) => h.id === 'claude');
  assert.equal(claude.enabled, true);
  assert.equal(claude.detected, true);
  assert.deepEqual(claude.skills, ['alpha']);
  assert.deepEqual(claude.agents, ['reviewer']);
  assert.deepEqual(claude.mcp, ['exa', 'rider']);
  assert.equal(claude.mcpConfig, 'ok');
  const cursor = snap.harnesses.find((h) => h.id === 'cursor');
  assert.deepEqual(cursor.mcp, ['cur']);
  const codex = snap.harnesses.find((h) => h.id === 'codex');
  assert.equal(codex.enabled, false);
  assert.equal(codex.mcpConfig, 'missing');
  const text = JSON.stringify(snap);
  for (const secret of ['ENV_SECRET_VALUE', 'claude-secret-value', 'user:pass']) {
    assert.ok(!text.includes(secret), `secret sızmamalı: ${secret}`);
  }
});

test('cmdEnvSnapshot + cmdEnvCompare: dosyaya yazma, canlı fark, dosya↔dosya, hatalar', () => {
  const { resolved, home, hub } = mkWorld();
  const jsonLogs = [];
  assert.equal(cmdEnvSnapshot({ resolved, json: true, now: NOW, log: (...a) => jsonLogs.push(a.join(' ')) }), 0);
  const snapJson = JSON.parse(jsonLogs.join('\n'));
  assert.ok(Array.isArray(snapJson.harnesses));

  const human = [];
  assert.equal(cmdEnvSnapshot({ resolved, now: NOW, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('claude'));

  const fileA = path.join(home, 'snap-a.json');
  const outLogs = [];
  assert.equal(cmdEnvSnapshot({ resolved, out: fileA, json: true, now: NOW, log: (...a) => outLogs.push(a.join(' ')) }), 0);
  assert.ok(fs.existsSync(fileA));
  assert.deepEqual(JSON.parse(fs.readFileSync(fileA, 'utf8')), JSON.parse(outLogs.join('\n')));

  fs.mkdirSync(path.join(home, '.claude', 'skills', 'beta'), { recursive: true });
  writeJson(path.join(home, '.claude.json'), { mcpServers: { exa: { command: 'exa-mcp' }, new: { command: 'new' } } });
  write(path.join(hub, 'skills', 'gamma', 'SKILL.md'), '---\nname: gamma\ndescription: G\n---\nBody\n');

  const cmpLogs = [];
  assert.equal(cmdEnvCompare({ fileA, resolved, json: true, now: NOW, log: (...a) => cmpLogs.push(a.join(' ')) }), 0);
  const diff = JSON.parse(cmpLogs.join('\n'));
  assert.equal(diff.from, fileA);
  assert.equal(diff.to, 'current');
  assert.equal(diff.summary.hubChanged, true);
  assert.deepEqual(diff.hub.skills.added, ['gamma']);
  const claudeDiff = diff.harnesses.find((h) => h.id === 'claude');
  assert.ok(claudeDiff);
  assert.equal(claudeDiff.status, 'changed');
  assert.deepEqual(claudeDiff.skills.added, ['beta']);
  assert.deepEqual(claudeDiff.mcp.added, ['new']);
  assert.deepEqual(claudeDiff.mcp.removed, ['rider']);

  const fileB = path.join(home, 'snap-b.json');
  assert.equal(cmdEnvSnapshot({ resolved, out: fileB, now: NOW, log: () => {} }), 0);
  const diff2 = diffEnvSnapshots(JSON.parse(fs.readFileSync(fileA, 'utf8')), JSON.parse(fs.readFileSync(fileB, 'utf8')));
  assert.deepEqual(diff2.harnesses.map((h) => h.id), ['claude']);
  assert.deepEqual(diff2.hub.skills.added, ['gamma']);

  const compareFiles = [];
  assert.equal(cmdEnvCompare({ fileA, fileB, resolved, json: true, log: (...a) => compareFiles.push(a.join(' ')) }), 0);
  assert.equal(JSON.parse(compareFiles.join('\n')).to, fileB);

  const sameLogs = [];
  assert.equal(cmdEnvCompare({ fileA: fileB, resolved, now: NOW, log: (...a) => sameLogs.push(a.join(' ')) }), 0);
  assert.ok(sameLogs.join('\n').includes('No differences'));

  const diffsHuman = [];
  assert.equal(cmdEnvCompare({ fileA, resolved, now: NOW, log: (...a) => diffsHuman.push(a.join(' ')) }), 0);
  assert.ok(diffsHuman.join('\n').includes('claude'));

  const errors = [];
  assert.equal(cmdEnvCompare({ fileA: path.join(home, 'nope.json'), resolved, errorLog: (...a) => errors.push(a.join(' ')) }), 1);
  const badFile = path.join(home, 'bad.json');
  fs.writeFileSync(badFile, 'not json');
  assert.equal(cmdEnvCompare({ fileA: badFile, resolved, errorLog: (...a) => errors.push(a.join(' ')) }), 1);
  assert.equal(errors.length, 2);
});

test('collectEnvSnapshot: Codex TOML MCP config adları secret-safe', () => {
  const { resolved, home } = mkWorld();
  write(path.join(home, '.codex', 'config.toml'), `# comment
model = "x"

[mcp_servers.exa]
command = "npx"

[mcp_servers."my.srv"]
url = "https://mcp.example/mcp"
http_headers = { Authorization = "Bearer CODEX_SECRET_VALUE" }
`);
  const snap = collectEnvSnapshot({ resolved, now: NOW });
  const codex = snap.harnesses.find((h) => h.id === 'codex');
  assert.equal(codex.enabled, true);
  assert.equal(codex.detected, true);
  assert.equal(codex.mcpConfig, 'ok');
  assert.deepEqual(codex.mcp, ['exa', 'my.srv']);
  const text = JSON.stringify(snap);
  assert.ok(!text.includes('CODEX_SECRET_VALUE'));
  assert.ok(!text.includes('Bearer'));
});

test('collectEnvSnapshot: bozuk Codex TOML mcpConfig invalid', () => {
  const { resolved, home } = mkWorld();
  write(path.join(home, '.codex', 'config.toml'), '[mcp_servers.x]\ncommand = npx\n');
  const snap = collectEnvSnapshot({ resolved, now: NOW });
  const codex = snap.harnesses.find((h) => h.id === 'codex');
  assert.equal(codex.mcpConfig, 'invalid');
  assert.deepEqual(codex.mcp, []);
});
