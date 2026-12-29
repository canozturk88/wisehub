'use strict';
const { test, after } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  resolveExecutable, redactUrl, isValidHttpUrl, runMcpDoctor, cmdMcpList, cmdMcpDoctor, cmdMcpTest, resolveConfig,
} = require('../wisehub.js');
const doctor = require('../src/mcp-doctor.js');
const redact = require('../src/redact.js');
const { t } = require('../src/messages.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const cleanupDirs = [];
function tmpdir() {
  const d = mkdtemp(path.join(os.tmpdir(), 'wsh-mcpdoc-'));
  cleanupDirs.push(d);
  return d;
}
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2)); }
after(() => {
  for (const d of cleanupDirs) {
    try { rmTree(d); } catch { /* ignore */ }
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
  const dir = mkdtemp(path.join(os.tmpdir(), 'wsh-res-'));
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

test('runMcpDoctor: invalid-url issue mesajı userinfo/secret sızdırmaz', async () => {
  const r = mkHome({
    mcp: {
      spaceHost: { url: 'http://user:secret@mcp example.com/mcp?token=x', description: 'Space host' },
      weirdScheme: { url: 'foo:secret@host/mcp', description: 'Weird scheme' },
    },
  });
  const res = await runMcpDoctor({ resolved: r, env: { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT } });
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

test('runMcpDoctor: hub tanımları — env-missing (secret sızmaz), command-not-found, url/insecure/description', async () => {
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
  const res = await runMcpDoctor({ resolved: r, env });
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

test('runMcpDoctor: harness config (claude) — healthy/failed sunucular, bozuk config, placeholder env', async () => {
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
  const res = await runMcpDoctor({ resolved: r, env });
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
  const res2 = await runMcpDoctor({ resolved: r2, env });
  const cfgEntry = res2.servers.find(s => s.transport === 'config' && s.source === 'claude');
  assert.ok(cfgEntry && cfgEntry.status === 'failed');
  assert.ok(cfgEntry.issues.some(i => i.code === 'harness.mcp-config-invalid'));
});

test('runMcpDoctor: ${VAR} genişletilmiş komut/url doğrulanır; eksik placeholder yalnız env-missing', async () => {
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
  const res = await runMcpDoctor({ resolved: r, env });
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

test('runMcpDoctor: command-not-found mesajı ham komutu gösterir, env değerini sızdırmaz', async () => {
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
  const res = await runMcpDoctor({ resolved: r, env });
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

test('runMcpDoctor: boş genişletilmiş ${MCP_URL} hub/harness transport http kalır, invalid-url üretir', async () => {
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
  const res = await runMcpDoctor({ resolved: r, env });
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

test('cmdMcpList + cmdMcpDoctor: çıktı, JSON sözleşmesi, exit kodları, env değerleri yok', async () => {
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
    assert.equal(await cmdMcpDoctor({ resolved: r, json: true, log: (...x) => d.push(x.join(' ')) }), 1);
    const rep = JSON.parse(d.join('\n'));
    assert.equal(rep.summary.failed, 2);
    assert.equal(rep.summary.servers, 3);
    const empty = mkHome({ mcp: {} });
    assert.equal(await cmdMcpDoctor({ resolved: empty, json: false, log: () => {} }), 0);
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

test('cmdMcpDoctor: insan çıktısı durum (büyük harf), [code] ve özet içerir', async () => {
  const r = mkHome({
    mcp: {
      healthyOne: { command: 'node', description: 'Healthy one' },
      warnOne: { url: 'http://mcp.example.com/mcp', description: 'Warn one' },
      badOne: { url: 'not a url', description: 'Bad one' },
    },
  });
  const lines = [];
  assert.equal(await cmdMcpDoctor({ resolved: r, json: false, log: (...x) => lines.push(x.join(' ')) }), 1);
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

test('runMcpDoctor: Codex TOML harness config (stdio/http/env/bozuk)', async () => {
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
  const res = await runMcpDoctor({ resolved: r, env });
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
  const res2 = await runMcpDoctor({ resolved: r2, env });
  const cfg = res2.servers.find(s => s.source === 'codex' && s.transport === 'config');
  assert.ok(cfg && cfg.status === 'failed');
  assert.ok(cfg.issues.some(i => i.code === 'harness.mcp-config-invalid'));
});

// --- T4(b): loopback muafiyeti ---

test('isLoopbackHost / isInsecureHttpUrl: 127/8, localhost, ::1, 0.0.0.0 muaf; diğerleri güvensiz', () => {
  for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', 'api.localhost', '::1', '[::1]', '0.0.0.0']) {
    assert.equal(doctor.isLoopbackHost(h), true, h);
  }
  for (const h of ['mcp.example.com', '192.168.1.2', '10.0.0.1', 'localhost.evil.com', 'example.org']) {
    assert.equal(doctor.isLoopbackHost(h), false, h);
  }
  assert.equal(doctor.isInsecureHttpUrl('http://127.0.0.1:8080/mcp'), false);
  assert.equal(doctor.isInsecureHttpUrl('http://localhost/mcp?x=1'), false);
  assert.equal(doctor.isInsecureHttpUrl('http://[::1]/mcp'), false);
  assert.equal(doctor.isInsecureHttpUrl('http://0.0.0.0/mcp'), false);
  assert.equal(doctor.isInsecureHttpUrl('http://mcp.example.com/mcp'), true);
  assert.equal(doctor.isInsecureHttpUrl('https://mcp.example.com/mcp'), false);
  assert.equal(doctor.isInsecureHttpUrl('not a url'), null);
});

test('runMcpDoctor: insecure-url loopback üzerinde uyarı vermez, dış hostta verir', async () => {
  const r = mkHome({
    mcp: {
      loop4: { url: 'http://127.0.0.1:8080/mcp', description: 'Loopback v4' },
      local: { url: 'http://localhost:3333/mcp', description: 'Localhost' },
      loop6: { url: 'http://[::1]:8080/mcp', description: 'Loopback v6' },
      any: { url: 'http://0.0.0.0/mcp', description: 'Any' },
      external: { url: 'http://mcp.example.com/mcp', description: 'External' },
    },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = await runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [s.name, s]));
  for (const name of ['loop4', 'local', 'loop6', 'any']) {
    assert.equal(by[name].status, 'healthy', name);
    assert.ok(!by[name].issues.some(i => i.code === 'mcp.insecure-url'), name);
  }
  assert.equal(by.external.status, 'warning');
  assert.ok(by.external.issues.some(i => i.code === 'mcp.insecure-url' && i.severity === 'warn'));
});

// --- T4(a): unpinned-package ---

test('runnerPackage / packagePin: npx/bunx/pnpm dlx paketi; tam sürüm sabitlenmiş sayılır', () => {
  assert.equal(doctor.runnerPackage('npx', ['-y', '@scope/pkg@1.2.3', '--flag']), '@scope/pkg@1.2.3');
  assert.equal(doctor.runnerPackage('npx.cmd', ['-y', 'pkg']), 'pkg');
  assert.equal(doctor.runnerPackage('pnpm', ['dlx', 'pkg@2.0.0']), 'pkg@2.0.0');
  assert.equal(doctor.runnerPackage('pnpm', ['install']), null);
  assert.equal(doctor.runnerPackage('bunx', ['pkg@1.0.0-beta.1']), 'pkg@1.0.0-beta.1');
  assert.equal(doctor.runnerPackage('node', ['server.js']), null);
  assert.equal(doctor.runnerPackage('npx', ['--package=foo@1.2.3', 'bar']), 'foo@1.2.3');
  assert.equal(doctor.runnerPackage('npx', ['--', 'pkg']), 'pkg');
  assert.deepEqual(doctor.packagePin('@scope/pkg@1.2.3'), { name: '@scope/pkg', version: '1.2.3', pinned: true });
  assert.equal(doctor.packagePin('pkg@1.2.3').pinned, true);
  assert.equal(doctor.packagePin('pkg@latest').pinned, false);
  assert.equal(doctor.packagePin('pkg').pinned, false);
  assert.equal(doctor.packagePin('pkg@^1.0.0').pinned, false);
  assert.equal(doctor.packagePin('pkg@1.x').pinned, false);
  assert.equal(doctor.packagePin('pkg@1.2').pinned, false);
  assert.equal(doctor.packagePin('@scope/pkg').version, null);
});

test('runMcpDoctor: unpinned-package uyarısı (npx/pnpm dlx/bunx, sürüm yok/latest/aralık); sabitli ve yerel uyarısız', async () => {
  const r = mkHome({
    mcp: {
      pinned: { command: 'npx', args: ['-y', '@scope/pkg@1.2.3'], description: 'Pinned' },
      pinnedBunx: { command: 'bunx', args: ['pkg@1.0.0'], description: 'Pinned bunx' },
      noVersion: { command: 'npx', args: ['-y', 'some-mcp-server'], description: 'No version' },
      latest: { command: 'npx', args: ['-y', 'some-mcp-server@latest'], description: 'Latest' },
      range: { command: 'pnpm', args: ['dlx', 'some-mcp-server@^2.0.0'], description: 'Range' },
      bunxRange: { command: 'bunx', args: ['some-mcp-server@~1.2'], description: 'Bunx range' },
      local: { command: 'npx', args: ['./server.js'], description: 'Local path' },
      placeholder: { command: 'npx', args: ['-y', '${MCP_PKG}'], description: 'Placeholder pkg' },
      plain: { command: 'node', args: ['server.js'], description: 'Not a runner' },
    },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT, MCP_PKG: 'some-mcp-server@1.0.0' };
  const res = await runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [s.name, s]));
  for (const name of ['pinned', 'local', 'placeholder', 'plain']) {
    assert.ok(!by[name].issues.some(i => i.code === 'mcp.unpinned-package'), name);
    assert.equal(by[name].status, 'healthy', name);
  }
  // bunx bu makinede bulunmayabilir (command-not-found ayrı bir issue); sabitli paket uyarı almaz.
  assert.ok(!by.pinnedBunx.issues.some(i => i.code === 'mcp.unpinned-package'), 'pinnedBunx');
  for (const name of ['noVersion', 'latest', 'range', 'bunxRange']) {
    const item = by[name].issues.find(i => i.code === 'mcp.unpinned-package');
    assert.ok(item, `${name}: unpinned-package uyarısı olmalı`);
    assert.equal(item.severity, 'warn');
  }
  // Durum "warning" olmalı; ama pnpm bu makinede yoksa command-not-found ayrıca hata ekler (status failed).
  const pnpmPresent = !!require('../src/spawn.js').resolveExecutable('pnpm', { env });
  for (const name of ['noVersion', 'latest', ...(pnpmPresent ? ['range'] : [])]) {
    assert.equal(by[name].status, 'warning', name);
  }
  // bunx bu makinede olmayabilir: uyarı yine üretilir, command-not-found ayrıca hata ekler.
  assert.ok(by.latest.issues.find(i => i.code === 'mcp.unpinned-package').message.includes('some-mcp-server@latest'));
  // Harness girdilerinde de aynı uyarı.
  const r2 = mkHome({ mcp: {}, claudeConfig: { mcpServers: { unpinned: { command: 'npx', args: ['-y', 'pkg'] } } } });
  const res2 = await runMcpDoctor({ resolved: r2, env });
  const harnessEntry = res2.servers.find(s => s.source === 'claude' && s.name === 'unpinned');
  assert.equal(harnessEntry.status, 'warning');
  assert.ok(harnessEntry.issues.some(i => i.code === 'mcp.unpinned-package'));
});

// --- T4(c): harness args/env/headers biçim doğrulaması ---

test('runMcpDoctor: harness args/env/headers biçim hataları issue üretir (healthy değil)', async () => {
  const r = mkHome({
    mcp: {},
    claudeConfig: { mcpServers: {
      badArgs: { command: 'node', args: 'not-array' },
      badEnv: { command: 'node', env: { PORT: 8080, DEBUG: true } },
      badHeaders: { url: 'https://mcp.example.com/mcp', headers: { 'X-Trace': 1 } },
      good: { command: 'node', args: ['x.js'], env: { TOKEN: 'tok-abc-98765' } },
    } },
    homeDirs: ['.claude', '.codex'],
  });
  write(path.join(r.paths.home, '.codex', 'config.toml'), '[mcp_servers.codexbad]\ncommand = "node"\nenv = { PORT = 8080 }\n');
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = await runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  assert.equal(by['claude:badArgs'].status, 'failed');
  assert.ok(by['claude:badArgs'].issues.some(i => i.code === 'mcp.invalid-args' && i.severity === 'error'));
  assert.equal(by['claude:badEnv'].status, 'failed');
  assert.ok(by['claude:badEnv'].issues.some(i => i.code === 'mcp.invalid-env' && i.message.includes('env')));
  assert.equal(by['claude:badHeaders'].status, 'failed');
  assert.ok(by['claude:badHeaders'].issues.some(i => i.code === 'mcp.invalid-headers'));
  assert.equal(by['claude:good'].status, 'healthy');
  assert.equal(by['codex:codexbad'].status, 'failed');
  assert.ok(by['codex:codexbad'].issues.some(i => i.code === 'mcp.invalid-env'));
  // env değerleri çıktıya sızmaz
  assert.ok(!JSON.stringify(res).includes('tok-abc-98765'));
});

// --- T4(d): ${VAR:-default} ve ${env:VAR} ---

test('runMcpDoctor: ${VAR:-default} eksik sayılmaz; ${env:VAR} (Cursor) eksikse env-missing', async () => {
  const r = mkHome({
    mcp: {
      defaulted: { command: '${NPX_BIN:-npx}', args: ['pkg'], description: 'Defaulted command' },
      defaultedUrl: { url: '${MCP_URL:-http://127.0.0.1/mcp}', description: 'Defaulted url' },
      cursorMissing: { command: '${env:MISSING_CURSOR_BIN}', description: 'Cursor missing' },
      cursorSet: { command: '${env:CURSOR_BIN}', description: 'Cursor set' },
      cursorDefault: { env: { TOKEN: '${env:MISSING_CURSOR_TOK:-fallback}' }, url: 'https://mcp.example.com', description: 'Cursor default' },
      cursorEnvMissing: { url: 'https://mcp.example.com', env: { TOKEN: '${env:MISSING_CURSOR_TOK}' }, description: 'Cursor env missing' },
    },
    claudeConfig: { mcpServers: {
      cursorHarness: { command: '${env:MISSING_CURSOR_BIN}' },
    } },
  });
  const env = {
    PATH: process.env.PATH || process.env.Path,
    PATHEXT: process.env.PATHEXT,
    CURSOR_BIN: 'node',
  };
  const res = await runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  assert.equal(by['hub:defaulted'].status, 'healthy');
  assert.ok(!by['hub:defaulted'].issues.some(i => i.code === 'mcp.env-missing' || i.code === 'mcp.command-not-found'));
  assert.equal(by['hub:defaultedUrl'].status, 'healthy');
  assert.equal(by['hub:cursorMissing'].status, 'failed');
  assert.ok(by['hub:cursorMissing'].issues.some(i => i.code === 'mcp.env-missing' && i.message.includes('MISSING_CURSOR_BIN')));
  assert.ok(!by['hub:cursorMissing'].issues.some(i => i.code === 'mcp.command-not-found'));
  assert.equal(by['hub:cursorSet'].status, 'healthy');
  assert.equal(by['hub:cursorDefault'].status, 'healthy');
  assert.equal(by['hub:cursorEnvMissing'].status, 'failed');
  assert.ok(by['hub:cursorEnvMissing'].issues.some(i => i.code === 'mcp.env-missing' && i.message.includes('MISSING_CURSOR_TOK')));
  assert.equal(by['claude:cursorHarness'].status, 'failed');
  assert.ok(by['claude:cursorHarness'].issues.some(i => i.code === 'mcp.env-missing' && i.message.includes('MISSING_CURSOR_BIN')));
  assert.ok(!JSON.stringify(res).includes('fallback'));
});

test('cmdMcpList: envVars ${VAR}, ${VAR:-default} ve ${env:VAR} adlarını listeler', () => {
  const r = mkHome({
    mcp: { mixed: { command: 'node', env: { A: '${PLAIN_X}', B: '${DEF_X:-d}', C: '${env:CUR_X}' }, url: 'https://${HOST_X}/mcp', args: ['${ARG_X}'], description: 'Mixed' } },
  });
  const out = [];
  assert.equal(cmdMcpList({ resolved: r, json: true, log: (...x) => out.push(x.join(' ')) }), 0);
  const servers = JSON.parse(out.join('\n')).servers;
  assert.deepEqual(servers[0].envVars, ['ARG_X', 'CUR_X', 'DEF_X', 'HOST_X', 'PLAIN_X']);
});

// --- T4(e/f): mcp doctor --live ---

test('runMcpDoctor --live: yalnız sağlıklı sunucular, eşzamanlılık ≤ 3, live { ok, tools, error, durationMs }', async () => {
  const r = mkHome({
    mcp: {
      okOne: { command: 'node', args: ['ok.js'], description: 'OK one' },
      slowFail: { command: 'node', args: ['slow.js'], description: 'Slow fail' },
      missingEnv: { command: 'node', env: { TOKEN: '${NOPE_LIVE_TOKEN}' }, description: 'Missing env' },
      warnOne: { url: 'http://mcp.example.com/mcp', description: 'Warn one' },
    },
    claudeConfig: { mcpServers: {
      harnessOk: { url: 'https://mcp.example.com/mcp' },
    } },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  let active = 0;
  let maxActive = 0;
  const probed = [];
  const probeImpl = async (server, opts) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    probed.push({ server, opts });
    await new Promise((res) => setTimeout(res, 15));
    active -= 1;
    if (server.args && server.args[0] === 'slow.js') {
      return { ok: false, tools: [], error: 'process closed (code 1) | Error: boom', code: 'process-closed', stderrTail: 'Error: boom', durationMs: 12 };
    }
    return { ok: true, tools: ['a', 'b'], error: null, code: null, stderrTail: null, durationMs: 5 };
  };
  const res = await runMcpDoctor({ resolved: r, env, live: true, timeoutMs: 1234, liveConcurrency: 3, probeImpl });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  // Statik sağlıklı olanlar: okOne, harnessOk. slowFail statik sağlıklı (node var) → yoklanır, canlıda başarısız.
  assert.deepEqual(probed.map(p => `${p.opts.timeoutMs}`).every((x) => x === '1234'), true);
  const probedNames = probed.map((p) => (p.server.args && p.server.args[0]) || p.server.url);
  assert.ok(probedNames.includes('ok.js') && probedNames.includes('slow.js') && probedNames.includes('https://mcp.example.com/mcp'));
  assert.equal(probed.length, 3, `yalnız sağlıklı sunucular yoklanmalı: ${JSON.stringify(probedNames)}`);
  assert.ok(maxActive <= 3, `eşzamanlılık ${maxActive}`);
  assert.equal(by['hub:okOne'].status, 'healthy');
  assert.deepEqual(by['hub:okOne'].live, { ok: true, tools: ['a', 'b'], toolCount: 2, error: null, message: null, stderrTail: null, durationMs: 5 });
  assert.ok(by['hub:okOne'].issues.some(i => i.code === 'mcp.live-ok' && i.severity === 'info'));
  assert.equal(by['hub:slowFail'].status, 'failed');
  assert.equal(by['hub:slowFail'].live.ok, false);
  assert.equal(by['hub:slowFail'].live.error, 'process-closed');
  assert.equal(by['hub:slowFail'].live.stderrTail, 'Error: boom');
  assert.ok(by['hub:slowFail'].issues.some(i => i.code === 'mcp.live-failed' && i.severity === 'error' && i.message.includes('process-closed')));
  assert.equal(by['hub:missingEnv'].live, undefined, 'statik başarısız yoklanmaz');
  assert.equal(by['hub:warnOne'].live, undefined, 'uyarılı yoklanmaz');
  assert.equal(by['claude:harnessOk'].live.ok, true);
  assert.deepEqual(res.summary, { healthy: 2, warning: 1, failed: 2, servers: 5 });
  // live olmadan hiçbir prob yoklanmaz ve live alanı yok
  const resStatic = await runMcpDoctor({ resolved: r, env, live: false, probeImpl });
  assert.ok(resStatic.servers.every((s) => s.live === undefined));
});

test('runMcpDoctor --live: eski biçimli prob sonucu (kod yok) makine-okunur error alır; throw güvenli', async () => {
  const r = mkHome({
    mcp: {
      a: { command: 'node', args: ['a.js'], description: 'A' },
      b: { command: 'node', args: ['b.js'], description: 'B' },
      c: { command: 'node', args: ['c.js'], description: 'C' },
    },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const probeImpl = async (server) => {
    if (server.args[0] === 'a.js') return { ok: false, tools: [], error: 'timeout after 10ms' };
    if (server.args[0] === 'b.js') return { ok: false, tools: [], error: 'weird failure' };
    throw new Error('probe exploded');
  };
  const res = await runMcpDoctor({ resolved: r, env, live: true, probeImpl });
  const by = Object.fromEntries(res.servers.map(s => [s.name, s]));
  assert.equal(by.a.live.error, 'timeout');
  assert.equal(by.b.live.error, 'probe-failed');
  assert.equal(by.c.live.error, 'probe-failed');
  assert.ok(by.c.live.message.includes('probe exploded'));
  assert.equal(res.summary.failed, 3);
});

test('cmdMcpDoctor --live: insan çıktıda [mcp.live-ok]/[mcp.live-failed]; geçersiz timeout exit 1; JSON sözleşmesi', async () => {
  const r = mkHome({
    mcp: {
      okOne: { command: 'node', args: ['ok.js'], description: 'OK' },
      badOne: { command: 'node', args: ['bad.js'], description: 'Bad' },
    },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const probeImpl = async (server) => (server.args[0] === 'ok.js'
    ? { ok: true, tools: ['x'], error: null, code: null, stderrTail: null, durationMs: 7 }
    : { ok: false, tools: [], error: 'timeout after 9ms', code: 'timeout', stderrTail: null, durationMs: 9 });
  const lines = [];
  const errs = [];
  const code = await cmdMcpDoctor({ resolved: r, env, live: true, timeoutMs: 500, probeImpl, json: false, log: (...x) => lines.push(x.join(' ')), err: (...x) => errs.push(x.join(' ')) });
  assert.equal(code, 1);
  const text = lines.join('\n');
  assert.ok(text.includes('[mcp.live-ok]'), text);
  assert.ok(text.includes('[mcp.live-failed] Live probe failed: timeout: timeout after 9ms'), text);
  assert.ok(text.includes(t('en', 'mcp.doctorSummary', { healthy: 1, warning: 0, failed: 1, servers: 2 })), text);
  const j = [];
  const jsonCode = await cmdMcpDoctor({ resolved: r, env, live: true, timeoutMs: 500, probeImpl, json: true, log: (...x) => j.push(x.join(' ')) });
  assert.equal(jsonCode, 1);
  const parsed = JSON.parse(j.join('\n'));
  assert.equal(parsed.servers.find((s) => s.name === 'okOne').live.ok, true);
  assert.equal(parsed.servers.find((s) => s.name === 'badOne').live.error, 'timeout');
  const badTimeout = await cmdMcpDoctor({ resolved: r, env, live: true, timeoutMs: 0, probeImpl, log: () => {}, err: (...x) => errs.push(x.join(' ')) });
  assert.equal(badTimeout, 1);
  assert.ok(errs.some((e) => e === t('en', 'mcp.invalidTimeout', { value: 0 })), errs.join('\n'));
});

test('runMcpDoctor: type sse desteklenmeyen taşıma uyarısı verir, --live canlıda unsupported-transport', async () => {
  const r = mkHome({
    mcp: { legacy: { type: 'sse', url: 'https://mcp.example.com/sse', description: 'Legacy SSE' } },
    claudeConfig: { mcpServers: { ssv: { type: 'sse', url: 'https://mcp.example.com/sse' } } },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = await runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  for (const key of ['hub:legacy', 'claude:ssv']) {
    assert.equal(by[key].status, 'warning', key);
    assert.ok(by[key].issues.some(i => i.code === 'mcp.unsupported-transport' && i.severity === 'warn'), key);
  }
  const j = [];
  const code = await cmdMcpTest({ name: 'legacy', live: true, timeoutMs: 2000, resolved: r, env, json: true, log: (...x) => j.push(x.join(' ')) });
  assert.equal(code, 1);
  const parsed = JSON.parse(j.join('\n'));
  assert.equal(parsed.live.ok, false);
  assert.equal(parsed.live.error, 'unsupported-transport');
  assert.ok(parsed.issues.some(i => i.code === 'mcp.live-failed'));
});

test('cmdMcpTest --live: JSON live sözleşmesi (ok: tools/toolCount/durationMs; fail: error kodu + message + stderrTail)', async () => {
  const r = mkHome({
    mcp: {
      good: { command: process.execPath, args: [fixtureServer('ok')], description: 'Good' },
      crash: { command: process.execPath, args: [fixtureServer('crash')], env: { API_KEY: '${T_SECRET}' }, description: 'Crash' },
    },
  });
  const env = { ...process.env, T_SECRET: 'tok-secret-123456' };
  const j = [];
  assert.equal(await cmdMcpTest({ name: 'good', live: true, timeoutMs: 5000, resolved: r, env, json: true, log: (...x) => j.push(x.join(' ')) }), 0);
  const good = JSON.parse(j.join('\n'));
  assert.equal(good.status, 'healthy');
  assert.deepEqual(good.live.tools, ['echo', 'ping']);
  assert.equal(good.live.ok, true);
  assert.equal(good.live.toolCount, 2);
  assert.equal(good.live.error, null);
  assert.equal(typeof good.live.durationMs, 'number');
  const j2 = [];
  assert.equal(await cmdMcpTest({ name: 'crash', live: true, timeoutMs: 5000, resolved: r, env, json: true, log: (...x) => j2.push(x.join(' ')) }), 1);
  const out = j2.join('\n');
  assert.ok(!out.includes('tok-secret-123456'), out);
  const crash = JSON.parse(out);
  assert.equal(crash.status, 'failed');
  assert.equal(crash.live.ok, false);
  assert.equal(crash.live.error, 'process-closed');
  assert.ok(crash.live.stderrTail.includes('crashing with ***'), crash.live.stderrTail);
  assert.ok(crash.issues.some(i => i.code === 'mcp.live-failed' && i.message.includes('process-closed') && i.message.includes('***')));
  assert.equal(crash.issues.some(i => i.code === 'mcp.live-ok'), false);
});

function fixtureServer(kind) {
  const dir = mkdtemp(path.join(os.tmpdir(), 'wsh-mcpdoc-srv-'));
  cleanupDirs.push(dir);
  const file = path.join(dir, `${kind}.js`);
  const body = kind === 'ok'
    ? `const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }) + '\\n');
  else if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo' }, { name: 'ping' }] } }) + '\\n');
}); setInterval(() => {}, 1000);
`
    : `process.stderr.write('line 1\\nline 2\\nline 3\\nline 4\\nline 5\\nline 6\\ncrashing with ' + (process.env.API_KEY || '') + '\\n');
process.exit(3);
`;
  fs.writeFileSync(file, body);
  return file;
}

// --- T4(g): resolveExecutable memoize ---

test('resolveExecutable: aynı (command, env) için sonuç çalışma boyunca hatırlanır; yeni env yeniden arar', () => {
  const dir = tmpdir();
  const platform = process.platform === 'win32' ? 'win32' : 'linux';
  const file = path.join(dir, platform === 'win32' ? 'memo-tool.cmd' : 'memo-tool');
  fs.writeFileSync(file, platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n');
  if (platform !== 'win32') fs.chmodSync(file, 0o755);
  const env = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  const first = resolveExecutable('memo-tool', { env, platform });
  assert.equal(first, file);
  fs.rmSync(file, { force: true });
  const cached = resolveExecutable('memo-tool', { env, platform });
  assert.equal(cached, file, 'aynı env nesnesi: önbellek');
  const fresh = resolveExecutable('memo-tool', { env: { ...env }, platform });
  assert.equal(fresh, null, 'yeni env nesnesi: yeniden aranır, dosya yok');
  assert.equal(resolveExecutable('definitely-missing-xyz', { env, platform }), null);
  assert.equal(resolveExecutable('definitely-missing-xyz', { env, platform }), null);
});

// --- T5: redaction ---

test('redact: isSecretKey — secret-like anahtarlar; public-key/key-file/token-url değil', () => {
  for (const k of ['token', 'api-key', 'apiKey', 'password', 'passwd', 'pwd', 'secret', 'client_secret', 'Authorization', 'access-token', 'refresh_token', 'bearer', 'private-key', 'credential', 'sig', 'key', 'code', 'pat', 'X-Amz-Signature']) {
    assert.equal(redact.isSecretKey(k), true, k);
  }
  for (const k of ['public-key', 'pubkey', 'key-file', 'keys-dir', 'token-url', 'token-endpoint', 'keyboard', 'auth-server', 'host', 'port', 'verbose', 'model', '']) {
    assert.equal(redact.isSecretKey(k), false, k);
  }
});

test('redact: args içi --token=… / --api-key … / key=value ve URL userinfo/query değerleri maskelenir', () => {
  const server = {
    command: 'server',
    args: ['--token=tok-abcdef123456', '--api-key', 'ak-1234567890', 'password=pw-3456789', '--public-key', 'pk-not-a-secret', '--verbose', 'https://user:pw-clihttp-99@mcp.example.com/mcp?token=qry-777888&mode=fast#sig=frag-555666'],
    url: 'https://user:url-pass-4242@mcp.example.com/mcp?api_key=AKIA1234567890&v=1',
    env: { DATABASE_URL: 'postgres://u:pg-pass-777@db.example.com/x' },
  };
  const text = [
    'tok-abcdef123456', 'ak-1234567890', 'pw-3456789', 'pw-clihttp-99', 'qry-777888', 'frag-555666',
    'url-pass-4242', 'AKIA1234567890', 'pg-pass-777',
  ].join(' ');
  const out = redact.redactServerSecrets(text, server);
  for (const s of ['tok-abcdef123456', 'ak-1234567890', 'pw-3456789', 'pw-clihttp-99', 'qry-777888', 'frag-555666', 'url-pass-4242', 'AKIA1234567890', 'pg-pass-777']) {
    assert.ok(!out.includes(s), `${s} sızmadı: ${out}`);
  }
  assert.equal((out.match(/\*\*\*/g) || []).length, 9, out);
  // Secret olmayan argüman değerleri maskelenmez
  const notSecret = redact.redactServerSecrets('pk-not-a-secret mode=fast v=1 user u', server);
  assert.ok(notSecret.includes('pk-not-a-secret') && notSecret.includes('mode=fast') && notSecret.includes('v=1'));
  const secrets = redact.collectSecrets(server);
  assert.ok(secrets.every((s) => s.length >= 3));
  assert.ok(!secrets.includes('pk-not-a-secret'));
});

test('redact: URL-encoded / base64 varyantları maskelenir; kısa değerlerden varyant türetilmez', () => {
  assert.deepEqual(redact.expandSecretVariants('ab'), ['ab']);
  const variants = redact.expandSecretVariants('p@ss:word/1');
  assert.ok(variants.includes(encodeURIComponent('p@ss:word/1')));
  assert.ok(variants.includes(Buffer.from('p@ss:word/1').toString('base64')));
  const secret = 'p@ss:word/1';
  const server = { env: { TOKEN: secret } };
  const b64 = Buffer.from(secret).toString('base64');
  const out = redact.redactServerSecrets(`${secret} ${encodeURIComponent(secret)} ${b64} ${b64.replace(/=+$/, '')}`, server);
  assert.equal(out, '*** *** *** ***', out);
  assert.equal(redact.maskSecrets('nothing here', ['ab']), 'nothing here');
  const redactor = redact.makeRedactor({ headers: { Authorization: 'Bearer abc.def-123' } });
  // Başlık değeri bütün olarak ve token kısmı ayrıca maskelenir.
  assert.equal(redactor('Bearer abc.def-123 and abc.def-123'), '*** and ***');
});

test('runMcpDoctor: args içi secret ve URL userinfo/query sonuçta (mesajlar/JSON) yok', async () => {
  const r = mkHome({
    mcp: {
      leaky: {
        command: 'kesinlikle-yok-boyle-bir-komut-xyz',
        args: ['--token=args-secret-777777', 'https://user:url-secret-888888@mcp example.com/mcp?token=query-secret-999999'],
        description: 'Leaky',
      },
      urlLeak: { url: 'http://user:url-secret-888888@mcp example.com/mcp?token=query-secret-999999', description: 'Url leak' },
    },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = await runMcpDoctor({ resolved: r, env });
  const serialized = JSON.stringify(res);
  for (const s of ['args-secret-777777', 'url-secret-888888', 'query-secret-999999']) {
    assert.ok(!serialized.includes(s), `${s} sızmadı: ${serialized}`);
  }
  assert.equal(res.servers.length, 2);
  assert.equal(res.summary.failed, 2);
});
