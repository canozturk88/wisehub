'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  resolveExecutable, redactUrl, isValidHttpUrl, runMcpDoctor, cmdMcpList, cmdMcpDoctor, resolveConfig,
} = require('../wise-skill-hub.js');
const { t } = require('../src/messages.js');

const cleanupDirs = [];
function tmpdir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcpdoc-'));
  cleanupDirs.push(d);
  return d;
}
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2)); }
after(() => {
  for (const d of cleanupDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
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

test('redactUrl: parse edilemeyen ve authority olmayan URL\'lerde userinfo sızmaz', () => {
  const spaceUrl = 'http://user:secret@mcp example.com/mcp?token=x';
  const schemeUrl = 'foo:secret@host/mcp';
  assert.equal(redactUrl(spaceUrl), 'http://mcp example.com/mcp');
  assert.equal(redactUrl(schemeUrl), 'foo:host/mcp');
  for (const input of [spaceUrl, schemeUrl]) {
    const out = redactUrl(input);
    assert.ok(!out.includes('secret'), `${input} -> ${out}`);
  }
});

test('redactUrl: parse edilemeyen URL query içindeki @ host\'u kısaltmaz (fallback sırası)', () => {
  const out = redactUrl('http://h ost?x=a@b#frag@c');
  assert.equal(out, 'http://h ost');
  assert.ok(!out.includes('@'));
  assert.ok(!out.includes('a@b'));
});

test('resolveExecutable: enjekte win32 platformu PATHEXT ile .EXE çözer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-res-'));
  const exe = path.join(dir, 'demo-tool.EXE');
  fs.writeFileSync(exe, 'x');
  assert.equal(resolveExecutable('demo-tool', { env: { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, platform: 'win32' }), exe);
  assert.equal(resolveExecutable('demo-tool', { env: { PATH: dir, PATHEXT: '.COM' }, platform: 'win32' }), null);
});

test('redactUrl: protocol-relative ve çift @ fallback userinfo/secret sızdırmaz', () => {
  const protoRel = '//user:secret@host/mcp?token=x';
  const doubleAt = 'http://user:p@ss@mcp example.com/mcp?token=x';
  assert.equal(redactUrl(protoRel), '//host/mcp');
  assert.equal(redactUrl(doubleAt), 'http://mcp example.com/mcp');
  for (const out of [redactUrl(protoRel), redactUrl(doubleAt)]) {
    assert.ok(!out.includes('secret'), out);
    assert.ok(!out.includes('ss@'), out);
    assert.ok(!out.includes('token'), out);
  }
});

test('runMcpDoctor: invalid-url issue mesajı userinfo/secret sızdırmaz', () => {
  const r = mkHome({
    mcp: {
      spaceHost: { url: 'http://user:secret@mcp example.com/mcp?token=x', description: 'Space host' },
      weirdScheme: { url: 'foo:secret@host/mcp', description: 'Weird scheme' },
    },
  });
  const res = runMcpDoctor({ resolved: r, env: { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT } });
  const by = Object.fromEntries(res.servers.map(s => [s.name, s]));
  for (const name of ['spaceHost', 'weirdScheme']) {
    assert.equal(by[name].status, 'failed');
    const item = by[name].issues.find(i => i.code === 'mcp.invalid-url');
    assert.ok(item, `${name} should have mcp.invalid-url`);
    assert.ok(!item.message.includes('secret'), item.message);
  }
  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('secret'));
  assert.ok(!serialized.includes('token=x'));
});

test('runMcpDoctor: hub tanımları — env-missing (secret sızmaz), command-not-found, url/insecure/description', () => {
  const r = mkHome({
    mcp: {
      good: { command: 'node', args: ['server.js'], description: 'Good server', headers: { Authorization: 'Bearer super-secret-value' } },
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
      cmdPh: { command: '${NPX_BIN}' },
      urlPh: { url: '${MCP_URL}/mcp' },
      plainHttp: { type: 'http', url: 'http://mcp.example.com/mcp' },
      badUrl: { type: 'http', url: 'not a url' },
    } },
  });
  const env = {
    PATH: process.env.PATH || process.env.Path,
    PATHEXT: process.env.PATHEXT,
    NPX_BIN: 'node',
    MCP_URL: 'https://host',
  };
  const res = runMcpDoctor({ resolved: r, env });
  const byName = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  assert.equal(byName['claude:exa'].status, 'healthy');
  assert.equal(byName['claude:exa'].transport, 'http');
  assert.ok(byName['claude:local'].issues.some(i => i.code === 'mcp.env-missing'));
  assert.ok(byName['claude:brokenEntry'].issues.some(i => i.code === 'harness.mcp-server-invalid'));
  assert.equal(byName['claude:cmdPh'].status, 'healthy');
  assert.equal(byName['claude:urlPh'].status, 'healthy');
  assert.equal(byName['claude:plainHttp'].status, 'warning');
  assert.ok(byName['claude:plainHttp'].issues.some(i => i.code === 'mcp.insecure-url' && i.severity === 'warn'));
  assert.equal(byName['claude:badUrl'].status, 'failed');
  assert.ok(byName['claude:badUrl'].issues.some(i => i.code === 'mcp.invalid-url' && i.severity === 'error'));

  const r2 = mkHome({ mcp: {}, claudeConfig: null });
  fs.writeFileSync(path.join(r2.paths.home, '.claude.json'), '{ bozuk');
  const res2 = runMcpDoctor({ resolved: r2, env });
  const cfgEntry = res2.servers.find(s => s.transport === 'config' && s.source === 'claude');
  assert.ok(cfgEntry && cfgEntry.status === 'failed');
  assert.ok(cfgEntry.issues.some(i => i.code === 'harness.mcp-config-invalid'));
});

test('runMcpDoctor: ${VAR} genişletilmiş komut/url doğrulanır; eksik placeholder yalnız env-missing', () => {
  const r = mkHome({
    mcp: {
      envCmd: { command: '${NPX_BIN}', description: 'Expanded command' },
      envUrl: { url: '${MCP_URL}/mcp', description: 'Expanded url' },
      missCmd: { command: '${MISSING_BIN}', description: 'Missing bin' },
      missUrl: { url: '${MISSING_URL}/mcp', description: 'Missing url' },
    },
    claudeConfig: { mcpServers: {
      envCmd: { command: '${NPX_BIN}' },
      envUrl: { url: '${MCP_URL}/mcp' },
      missCmd: { command: '${MISSING_BIN}' },
      missUrl: { url: '${MISSING_URL}/mcp' },
    } },
  });
  const env = {
    PATH: process.env.PATH || process.env.Path,
    PATHEXT: process.env.PATHEXT,
    NPX_BIN: 'node',
    MCP_URL: 'https://host',
  };
  const res = runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));

  assert.equal(by['hub:envCmd'].status, 'healthy');
  assert.equal(by['hub:envUrl'].status, 'healthy');
  assert.equal(by['claude:envCmd'].status, 'healthy');
  assert.equal(by['claude:envUrl'].status, 'healthy');

  for (const key of ['hub:missCmd', 'hub:missUrl', 'claude:missCmd', 'claude:missUrl']) {
    const s = by[key];
    assert.equal(s.status, 'failed', key);
    assert.equal(s.issues.length, 1, `${key}: expected only env-missing, got ${JSON.stringify(s.issues)}`);
    assert.equal(s.issues[0].code, 'mcp.env-missing');
    assert.equal(s.issues[0].severity, 'error');
    assert.ok(!s.issues.some(i => i.code === 'mcp.command-not-found' || i.code === 'mcp.invalid-url'));
  }
});

test('runMcpDoctor: command-not-found mesajı ham komutu gösterir, env değerini sızdırmaz', () => {
  const r = mkHome({
    mcp: {
      secretCmd: { command: '${SECRET_CMD}', description: 'Secret command' },
    },
    claudeConfig: { mcpServers: {
      secretHarnessCmd: { command: '${HARNESS_SECRET_CMD}' },
    } },
  });
  const env = {
    PATH: process.env.PATH || process.env.Path,
    PATHEXT: process.env.PATHEXT,
    SECRET_CMD: 'super-secret-cmd-xyz',
    HARNESS_SECRET_CMD: 'super-harness-secret-cmd-xyz',
  };
  const res = runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));

  const hub = by['hub:secretCmd'];
  assert.equal(hub.status, 'failed');
  const hubIssue = hub.issues.find(i => i.code === 'mcp.command-not-found');
  assert.ok(hubIssue, 'hub command-not-found');
  assert.ok(hubIssue.message.includes('${SECRET_CMD}'), hubIssue.message);
  assert.ok(!hubIssue.message.includes('super-secret-cmd-xyz'), hubIssue.message);

  const harness = by['claude:secretHarnessCmd'];
  assert.equal(harness.status, 'failed');
  const harnessIssue = harness.issues.find(i => i.code === 'mcp.command-not-found');
  assert.ok(harnessIssue, 'harness command-not-found');
  assert.ok(harnessIssue.message.includes('${HARNESS_SECRET_CMD}'), harnessIssue.message);
  assert.ok(!harnessIssue.message.includes('super-harness-secret-cmd-xyz'), harnessIssue.message);

  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('super-secret-cmd-xyz'));
  assert.ok(!serialized.includes('super-harness-secret-cmd-xyz'));
});

test('runMcpDoctor: boş genişletilmiş ${MCP_URL} hub/harness transport http kalır, invalid-url üretir', () => {
  const r = mkHome({
    mcp: {
      emptyUrl: { url: '${MCP_URL}', description: 'Empty expanded url' },
    },
    claudeConfig: { mcpServers: {
      emptyUrl: { url: '${MCP_URL}' },
    } },
  });
  const env = {
    PATH: process.env.PATH || process.env.Path,
    PATHEXT: process.env.PATHEXT,
    MCP_URL: '',
  };
  const res = runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  for (const key of ['hub:emptyUrl', 'claude:emptyUrl']) {
    const s = by[key];
    assert.equal(s.transport, 'http', key);
    assert.equal(s.status, 'failed', key);
    assert.ok(s.issues.some(i => i.code === 'mcp.invalid-url'), `${key}: ${JSON.stringify(s.issues)}`);
    assert.ok(!s.issues.some(i => i.code === 'mcp.command-not-found'), key);
  }
  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('undefined'), serialized);
});

test('cmdMcpList + cmdMcpDoctor: çıktı, JSON sözleşmesi, exit kodları, env değerleri yok', () => {
  const hadMyToken = Object.prototype.hasOwnProperty.call(process.env, 'MY_TOKEN');
  const prevMyToken = process.env.MY_TOKEN;
  delete process.env.MY_TOKEN;
  try {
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
  } finally {
    if (hadMyToken) process.env.MY_TOKEN = prevMyToken;
    else delete process.env.MY_TOKEN;
  }
});

test('cmdMcpList: boş hub listEmpty; http satırı url hedefini kullanır', () => {
  const empty = mkHome({ mcp: {} });
  const emptyOut = [];
  assert.equal(cmdMcpList({ resolved: empty, log: (...x) => emptyOut.push(x.join(' ')) }), 0);
  assert.deepEqual(emptyOut, [t('en', 'mcp.listEmpty')]);

  const r = mkHome({
    mcp: {
      dual: { url: 'https://mcp.example.com/v2?token=x', command: 'node', description: 'Dual' },
    },
  });
  const out = [];
  assert.equal(cmdMcpList({ resolved: r, log: (...x) => out.push(x.join(' ')) }), 0);
  const text = out.join('\n');
  assert.ok(text.includes('dual [http] https://mcp.example.com/v2'));
  assert.ok(!text.includes('node'), text);
  assert.ok(!text.includes('token=x'), text);

  const sortedHome = mkHome({
    mcp: {
      zeta: { command: 'node', description: '  Zeta server  ' },
      alpha: { command: 'node', description: '   ' },
    },
  });
  const sortedJson = [];
  assert.equal(cmdMcpList({ resolved: sortedHome, json: true, log: (...x) => sortedJson.push(x.join(' ')) }), 0);
  const sortedServers = JSON.parse(sortedJson.join('\n')).servers;
  assert.deepEqual(sortedServers.map((s) => s.name), ['alpha', 'zeta']);
  assert.equal(sortedServers[1].description, 'Zeta server');
  assert.equal(sortedServers[0].description, '');
  const sortedHuman = [];
  assert.equal(cmdMcpList({ resolved: sortedHome, log: (...x) => sortedHuman.push(x.join(' ')) }), 0);
  const lines = sortedHuman.join('\n').split('\n');
  const alphaLine = lines.find((l) => l.startsWith('alpha '));
  const zetaLine = lines.find((l) => l.startsWith('zeta '));
  assert.ok(alphaLine && !alphaLine.includes('—') && !alphaLine.trimEnd().endsWith('-'), `boş açıklama sarkmamalı: ${alphaLine}`);
  assert.ok(zetaLine && zetaLine.includes('Zeta server'));
});

test('cmdMcpDoctor: insan çıktısı durum (büyük harf), [code] ve özet içerir', () => {
  const r = mkHome({
    mcp: {
      healthyOne: { command: 'node', description: 'Healthy one' },
      warnOne: { url: 'http://mcp.example.com/mcp', description: 'Warn one' },
      badOne: { url: 'not a url', description: 'Bad one' },
    },
  });
  const lines = [];
  assert.equal(cmdMcpDoctor({ resolved: r, json: false, log: (...x) => lines.push(x.join(' ')) }), 1);
  const text = lines.join('\n');
  assert.ok(text.includes('HEALTHY'), text);
  assert.ok(text.includes('WARNING'), text);
  assert.ok(text.includes('FAILED'), text);
  assert.ok(text.includes('[mcp.insecure-url]'), text);
  assert.ok(text.includes('[mcp.invalid-url]'), text);
  assert.ok(text.includes('✗ [mcp.invalid-url]'));
  assert.ok(text.includes(t('en', 'mcp.doctorHeader', { servers: 3 })), text);
  assert.ok(text.includes(t('en', 'mcp.doctorSummary', {
    healthy: 1, warning: 1, failed: 1, servers: 3,
  })), text);
});

test('runMcpDoctor: Codex TOML harness config (stdio/http/env/bozuk)', () => {
  const r = mkHome({ homeDirs: ['.claude', '.codex'] });
  const file = path.join(r.paths.home, '.codex', 'config.toml');
  write(file, `model = "gpt"

[mcp_servers.local]
command = "node"
env = { TOKEN = "\${MISSING_CODEX_TOK}" }

[mcp_servers.http]
url = "https://example.com/mcp"
http_headers = { Authorization = "Bearer TOP_SECRET_TOKEN" }

[mcp_servers.plain]
url = "http://example.com/mcp"

[mcp_servers.bad]
description = "no command or url"

[mcp_servers.empty]
`);
  const env = {
    PATH: process.env.PATH || process.env.Path,
    PATHEXT: process.env.PATHEXT,
  };
  const res = runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  assert.equal(by['codex:local'].status, 'failed');
  assert.ok(by['codex:local'].issues.some(i => i.code === 'mcp.env-missing' && i.message.includes('MISSING_CODEX_TOK')));
  assert.equal(by['codex:http'].status, 'healthy');
  assert.equal(by['codex:plain'].status, 'warning');
  assert.ok(by['codex:plain'].issues.some(i => i.code === 'mcp.insecure-url'));
  assert.equal(by['codex:bad'].status, 'failed');
  assert.ok(by['codex:bad'].issues.some(i => i.code === 'harness.mcp-server-invalid'));
  assert.equal(by['codex:empty'].status, 'failed');
  const text = JSON.stringify(res);
  assert.ok(!text.includes('TOP_SECRET_TOKEN'));
  assert.ok(!text.includes('Bearer'));

  const r2 = mkHome({ homeDirs: ['.claude', '.codex'] });
  write(path.join(r2.paths.home, '.codex', 'config.toml'), '[mcp_servers.x]\ncommand = npx\n');
  const res2 = runMcpDoctor({ resolved: r2, env });
  const cfg = res2.servers.find(s => s.source === 'codex' && s.transport === 'config');
  assert.ok(cfg && cfg.status === 'failed');
  assert.ok(cfg.issues.some(i => i.code === 'harness.mcp-config-invalid'));
});
