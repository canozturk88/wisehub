'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  resolveExecutable, redactUrl, isValidHttpUrl, runMcpDoctor, cmdMcpList, cmdMcpDoctor, resolveConfig,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcpdoc-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2)); }
function mkHome({ mcp = {}, setups = {}, claudeConfig = null, homeDirs = ['.claude'] } = {}) {
  const home = tmpdir();
  for (const d of homeDirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company }, lang: 'en' });
  for (const [n, v] of Object.entries(mcp)) writeJson(path.join(company, 'mcp', `${n}.json`), v);
  for (const [n, v] of Object.entries(setups)) writeJson(path.join(company, 'setups', `${n}.json`), v);
  if (claudeConfig !== null) writeJson(path.join(home, '.claude.json'), claudeConfig);
  return resolveConfig({ homeDir: home });
}

test('resolveExecutable: PATH (PATHEXT) + mutlak yol + bulunamayan', () => {
  const dir = tmpdir();
  const platform = process.platform === 'win32' ? 'win32' : 'linux';
  const name = platform === 'win32' ? 'mytool' : 'mytool';
  const file = path.join(dir, platform === 'win32' ? 'mytool.cmd' : 'mytool');
  fs.writeFileSync(file, platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n');
  if (platform !== 'win32') fs.chmodSync(file, 0o755);
  const env = { PATH: dir, PATHEXT: '.EXE;.CMD;.BAT' };
  assert.equal(resolveExecutable('mytool', { env, platform }), file);
  assert.equal(resolveExecutable(process.execPath, { env: {}, platform }), process.execPath);
  assert.equal(resolveExecutable('kesinlikle-yok-boyle-bir-komut-xyz', { env, platform }), null);
  assert.equal(resolveExecutable('', { env, platform }), null);
});

test('redactUrl / isValidHttpUrl: kullanıcı+query gizlenir, şema kontrolü', () => {
  assert.equal(redactUrl('https://user:pass@mcp.example.com:8443/v1/mcp?token=abc#x'), 'https://mcp.example.com:8443/v1/mcp');
  assert.equal(isValidHttpUrl('https://mcp.example.com/v1'), true);
  assert.equal(isValidHttpUrl('ftp://x'), false);
  assert.equal(isValidHttpUrl('not a url'), false);
});

test('runMcpDoctor: hub tanımları — env-missing (secret sızmaz), command-not-found, url/insecure/description', () => {
  const r = mkHome({
    mcp: {
      good: { command: 'node', args: ['server.js'], description: 'Good server' },
      missingEnv: { command: 'node', env: { API_KEY: '${SECRET_TOKEN_X}' }, description: 'Needs token' },
      nocmd: { command: 'kesinlikle-yok-boyle-bir-komut-xyz', args: [], description: 'No cmd' },
      badurl: { url: 'not a url', description: 'Bad url' },
      insecure: { url: 'http://mcp.example.com/mcp', description: 'Plain http' },
      nodesc: { command: 'node', args: [] },
      broken: { description: 'only meta' },
    },
    setups: { s1: { name: 's1', description: 'S', recommendedBy: 'ali', tags: ['x'], skills: [], agents: [], mcp: ['good'] } },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [s.name, s]));
  assert.equal(by.good.status, 'healthy');
  assert.equal(by.missingEnv.status, 'failed');
  assert.ok(by.missingEnv.issues.some(i => i.code === 'mcp.env-missing' && i.severity === 'error' && i.message.includes('SECRET_TOKEN_X')));
  assert.equal(by.nocmd.status, 'failed');
  assert.ok(by.nocmd.issues.some(i => i.code === 'mcp.command-not-found'));
  assert.ok(by.badurl.issues.some(i => i.code === 'mcp.invalid-url'));
  assert.equal(by.insecure.status, 'warning');
  assert.ok(by.insecure.issues.some(i => i.code === 'mcp.insecure-url' && i.severity === 'warn'));
  assert.equal(by.nodesc.status, 'warning');
  assert.ok(by.nodesc.issues.some(i => i.code === 'mcp.no-description'));
  assert.equal(by.broken.status, 'failed');
  assert.ok(by.broken.issues.some(i => i.code === 'mcp.invalid'));
  assert.equal(by.broken.transport, 'unknown');
  assert.deepEqual(res.summary, { healthy: 1, warning: 2, failed: 4, servers: 7 });
  assert.deepEqual(res.servers.map(s => s.status), ['failed', 'failed', 'failed', 'failed', 'warning', 'warning', 'healthy']);
  // secret değeri sonuçta yok (yalnız adı var)
  assert.ok(!JSON.stringify(res).includes('super-secret-value'));
});

test('runMcpDoctor: harness config (claude) — healthy/failed sunucular, bozuk config, placeholder env', () => {
  const r = mkHome({
    mcp: {},
    claudeConfig: { mcpServers: {
      exa: { type: 'http', url: 'https://mcp.exa.ai/mcp' },
      local: { command: 'node', args: ['x.js'], env: { TOKEN: '${MISSING_TOK}' } },
      brokenEntry: { description: 'no command or url' },
    } },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = runMcpDoctor({ resolved: r, env });
  const byName = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  assert.equal(byName['claude:exa'].status, 'healthy');
  assert.equal(byName['claude:exa'].transport, 'http');
  assert.ok(byName['claude:local'].issues.some(i => i.code === 'mcp.env-missing'));
  assert.ok(byName['claude:brokenEntry'].issues.some(i => i.code === 'harness.mcp-server-invalid'));

  const r2 = mkHome({ mcp: {}, claudeConfig: null });
  fs.writeFileSync(path.join(r2.paths.home, '.claude.json'), '{ bozuk');
  const res2 = runMcpDoctor({ resolved: r2, env });
  const cfgEntry = res2.servers.find(s => s.transport === 'config' && s.source === 'claude');
  assert.ok(cfgEntry && cfgEntry.status === 'failed');
  assert.ok(cfgEntry.issues.some(i => i.code === 'harness.mcp-config-invalid'));
});

test('cmdMcpList + cmdMcpDoctor: çıktı, JSON sözleşmesi, exit kodları, env değerleri yok', () => {
  const r = mkHome({
    mcp: {
      a: { command: 'node', args: ['x.js'], env: { TOKEN: '${MY_TOKEN}' }, description: 'A server' },
      b: { url: 'https://mcp.example.com/v1?k=v', description: 'B server' },
      zbroken: { description: 'bad' },
    },
    setups: { s1: { name: 's1', description: 'S', recommendedBy: 'ali', tags: ['x'], skills: [], agents: [], mcp: ['a'] } },
  });
  const out = [];
  assert.equal(cmdMcpList({ resolved: r, log: (...x) => out.push(x.join(' ')) }), 0);
  const text = out.join('\n');
  assert.ok(text.includes('a') && text.includes('MY_TOKEN') && text.includes('s1'));
  assert.ok(!text.includes('${MY_TOKEN}'), 'env değeri/placeholder değil ad görünür');
  const j = [];
  assert.equal(cmdMcpList({ resolved: r, json: true, log: (...x) => j.push(x.join(' ')) }), 0);
  const parsed = JSON.parse(j.join('\n'));
  assert.deepEqual(parsed.servers.map(s => s.name), ['a', 'b']);
  assert.equal(parsed.servers[0].transport, 'stdio');
  assert.deepEqual(parsed.servers[0].envVars, ['MY_TOKEN']);
  assert.deepEqual(parsed.servers[0].referencedBy, ['s1']);
  assert.equal(parsed.servers[1].url, 'https://mcp.example.com/v1');
  // doctor exit 1: a (missing MY_TOKEN) ve zbroken (geçersiz tanım) failed
  const d = [];
  assert.equal(cmdMcpDoctor({ resolved: r, json: true, log: (...x) => d.push(x.join(' ')) }), 1);
  const rep = JSON.parse(d.join('\n'));
  assert.equal(rep.summary.failed, 2);
  assert.equal(rep.summary.servers, 3);
  const empty = mkHome({ mcp: {} });
  assert.equal(cmdMcpDoctor({ resolved: empty, json: false, log: () => {} }), 0);
});
