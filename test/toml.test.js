'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  formatTomlString, formatTomlKey, formatTomlTablePath, serializeTomlValue,
  toTomlMcpServer, parseTomlMcpServers, mergeTomlMcpServer, readTomlMcpConfig,
} = require('../wise-skill-hub.js');

test('TOML yazım: string/key/table/value kaçışları ve tipler', () => {
  assert.equal(formatTomlString('a"b\\c\nd\te\u0001'), '"a\\"b\\\\c\\nd\\te\\u0001"');
  assert.equal(formatTomlKey('simple_key-1'), 'simple_key-1');
  assert.equal(formatTomlKey('my.server'), '"my.server"');
  assert.equal(formatTomlKey('has space'), '"has space"');
  assert.equal(formatTomlTablePath(['mcp_servers', 'my.server']), 'mcp_servers."my.server"');
  assert.equal(serializeTomlValue(['-y', 'a"b']), '["-y", "a\\"b"]');
  assert.equal(serializeTomlValue({ DATABASE_URL: 'postgres://x', X: 1 }), '{ DATABASE_URL = "postgres://x", X = 1 }');
  assert.equal(serializeTomlValue({}), '{}');
  assert.equal(serializeTomlValue(true), 'true');
  assert.equal(serializeTomlValue(42), '42');
  assert.throws(() => serializeTomlValue(undefined), (e) => e.code === 'EINVALID');
  assert.throws(() => serializeTomlValue(Infinity), (e) => e.code === 'EINVALID');
  assert.throws(() => formatTomlKey(''), (e) => e.code === 'EINVALID');
  assert.throws(() => formatTomlTablePath([]), (e) => e.code === 'EINVALID');
});

test('toTomlMcpServer: stdio command/args/env, HTTP url/http_headers, geçersiz alanlar', () => {
  assert.deepEqual(
    toTomlMcpServer({ command: 'npx', args: ['-y', 'pkg'], env: { A: '1' }, type: 'stdio', description: 'x' }),
    { command: 'npx', args: ['-y', 'pkg'], env: { A: '1' } },
  );
  assert.deepEqual(toTomlMcpServer({ command: 'node', args: [], env: {} }), { command: 'node' });
  assert.deepEqual(
    toTomlMcpServer({ url: 'https://mcp.example/mcp', headers: { Authorization: 'Bearer x' }, env: {} }),
    { url: 'https://mcp.example/mcp', http_headers: { Authorization: 'Bearer x' } },
  );
  assert.deepEqual(toTomlMcpServer({ url: 'https://mcp.example/mcp', headers: {} }), { url: 'https://mcp.example/mcp' });
  const input = { command: 'npx', args: ['a'], env: { A: '1' } };
  const mapped = toTomlMcpServer(input);
  mapped.args.push('b');
  mapped.env.A = '2';
  assert.deepEqual(input, { command: 'npx', args: ['a'], env: { A: '1' } }, 'girdi mutate edilmez');

  assert.throws(() => toTomlMcpServer({}), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer({ command: 'npx', url: 'https://x' }), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer({ command: 'npx', headers: { A: '1' } }), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer({ url: 'https://x', env: { A: '1' } }), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer({ command: 'npx', args: ['a', 1] }), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer({ command: 'npx', env: [] }), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer(null), (e) => e.code === 'EINVALID');
});

test('parseTomlMcpServers: tablolar, inline/nested env, quoted ad, yorumlar ve yanlış header\'lar', () => {
  const text = `# top
model = "gpt-5"
arr = [
  [1, 2],
  ["mcp_servers.fake"]
]
desc = """
[mcp_servers.notreal]
command = "x"
"""

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env = { TOKEN = "s3cr3t", NUM = 3 }

[mcp_servers."my.server"]
url = "https://mcp.example/mcp"
http_headers = { Authorization = "Bearer abc", "X-Trace" = "1" }

[mcp_servers.sub]
command = "node"
enabled = true

[mcp_servers.sub.env]
A = "1"
B = 'lit\\eral'

[mcp_servers.empty]

[unrelated.table]
favorite = "mcp_servers.foo"
`;
  const parsed = parseTomlMcpServers(text, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(Object.keys(parsed.servers).sort(), ['context7', 'empty', 'my.server', 'sub']);
  assert.deepEqual(parsed.servers.context7, {
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp'],
    env: { TOKEN: 's3cr3t', NUM: 3 },
  });
  assert.deepEqual(parsed.servers['my.server'], {
    url: 'https://mcp.example/mcp',
    http_headers: { Authorization: 'Bearer abc', 'X-Trace': '1' },
  });
  assert.deepEqual(parsed.servers.sub, {
    command: 'node',
    enabled: true,
    env: { A: '1', B: 'lit\\eral' },
  });
  assert.deepEqual(parsed.servers.empty, {});
  assert.ok(!Object.prototype.hasOwnProperty.call(parsed.servers, 'notreal'));
});

test('parseTomlMcpServers: üst seviye dotted/inline tanımlar ve hatalı TOML', () => {
  assert.deepEqual(
    parseTomlMcpServers('mcp_servers.foo.command = "x"\n', ['mcp_servers']),
    { ok: true, servers: { foo: { command: 'x' } }, error: null },
  );
  assert.deepEqual(
    parseTomlMcpServers('[mcp_servers]\nfoo = { command = "x", env = { A = "1" } }\n', ['mcp_servers']),
    { ok: true, servers: { foo: { command: 'x', env: { A: '1' } } }, error: null },
  );
  assert.deepEqual(
    parseTomlMcpServers('mcp_servers = { foo = { command = "x" } }\n', ['mcp_servers']),
    { ok: true, servers: { foo: { command: 'x' } }, error: null },
  );
  for (const bad of [
    '[mcp_servers.x]\ncommand = npx\n',
    'arr = [1, 2\n',
    'desc = """abc\n',
    '[mcp_servers.x]\ncommand = "a"\n[mcp_servers.x]\ncommand = "b"\n',
    '[[mcp_servers.x]]\ncommand = "a"\n',
    '[mcp_servers.x]\nenv = { A = "1", A = "2" }\n',
  ]) {
    const res = parseTomlMcpServers(bad, ['mcp_servers']);
    assert.equal(res.ok, false, `bozuk TOML kabul edilmemeli: ${bad}`);
    assert.equal(typeof res.error, 'string');
  }
  assert.equal(parseTomlMcpServers(null, ['mcp_servers']).ok, false);
  assert.equal(parseTomlMcpServers('', []).ok, false);
});

test('mergeTomlMcpServer: yeni tablo ekler, ikinci çağrı identical', () => {
  const fields = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: 'postgres://x' } };
  const added = mergeTomlMcpServer('', ['mcp_servers'], 'pgbot', fields);
  assert.equal(added.status, 'added');
  assert.equal(added.content, '[mcp_servers.pgbot]\ncommand = "npx"\nargs = ["-y", "@pgbot/cli", "mcp"]\nenv = { DATABASE_URL = "postgres://x" }\n');
  const again = mergeTomlMcpServer(added.content, ['mcp_servers'], 'pgbot', fields);
  assert.deepEqual(again, { status: 'identical', content: added.content });
  assert.deepEqual(parseTomlMcpServers(added.content, ['mcp_servers']).servers.pgbot, fields);
});

test('mergeTomlMcpServer: mevcut config/yorumları korur, hedefi günceller, yorumları bırakır', () => {
  const original = `# user config
model = "gpt-5"

[mcp_servers.other]
command = "other"

[mcp_servers.pgbot]
command = "old"
args = ["--old"]

[mcp_servers.pgbot.env]
OLD = "1"

# keep this comment
[profiles.default]
model = "gpt"
`;
  const fields = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: 'postgres://x' } };
  const updated = mergeTomlMcpServer(original, ['mcp_servers'], 'pgbot', fields);
  assert.equal(updated.status, 'changed');
  assert.ok(updated.content.includes('# user config\nmodel = "gpt-5"'));
  assert.ok(updated.content.includes('[mcp_servers.other]\ncommand = "other"'));
  assert.ok(updated.content.includes('# keep this comment\n[profiles.default]\nmodel = "gpt"'));
  assert.ok(!updated.content.includes('OLD = "1"'));
  assert.ok(!updated.content.includes('command = "old"'));
  const parsed = parseTomlMcpServers(updated.content, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.servers.other, { command: 'other' });
  assert.deepEqual(parsed.servers.pgbot, fields);
  assert.equal(mergeTomlMcpServer(updated.content, ['mcp_servers'], 'pgbot', fields).status, 'identical');

  // Yeni sunucu eklenirken mevcut içerik aynen kalır.
  const added = mergeTomlMcpServer(original, ['mcp_servers'], 'second', { url: 'https://x/mcp' });
  assert.equal(added.status, 'added');
  assert.ok(added.content.startsWith(original.replace(/\n$/, '')));
  assert.ok(added.content.includes('[mcp_servers.second]\nurl = "https://x/mcp"\n'));
  assert.deepEqual(Object.keys(parseTomlMcpServers(added.content, ['mcp_servers']).servers).sort(), ['other', 'pgbot', 'second']);
});

test('mergeTomlMcpServer: aynı dosyaya sıralı çoklu sunucu, quoted ad, CRLF', () => {
  let content = '';
  const a = mergeTomlMcpServer(content, ['mcp_servers'], 'alpha', { command: 'npx', args: ['a'] });
  assert.equal(a.status, 'added');
  content = a.content;
  const b = mergeTomlMcpServer(content, ['mcp_servers'], 'beta', { url: 'https://beta/mcp', http_headers: { A: '1' } });
  assert.equal(b.status, 'added');
  content = b.content;
  const parsed = parseTomlMcpServers(content, ['mcp_servers']);
  assert.deepEqual(parsed.servers.alpha, { command: 'npx', args: ['a'] });
  assert.deepEqual(parsed.servers.beta, { url: 'https://beta/mcp', http_headers: { A: '1' } });
  assert.equal(mergeTomlMcpServer(content, ['mcp_servers'], 'alpha', { command: 'npx', args: ['a'] }).status, 'identical');
  assert.equal(mergeTomlMcpServer(content, ['mcp_servers'], 'beta', { url: 'https://beta/mcp', http_headers: { A: '1' } }).status, 'identical');

  const dottedName = 'my.server';
  const addedSpecial = mergeTomlMcpServer('# top\n', ['mcp_servers'], dottedName, { command: 'npx' });
  assert.equal(addedSpecial.status, 'added');
  assert.ok(addedSpecial.content.includes('[mcp_servers."my.server"]\ncommand = "npx"\n'));
  assert.deepEqual(parseTomlMcpServers(addedSpecial.content, ['mcp_servers']).servers[dottedName], { command: 'npx' });
  assert.equal(mergeTomlMcpServer(addedSpecial.content, ['mcp_servers'], dottedName, { command: 'npx' }).status, 'identical');

  const crlf = 'model = "gpt"\r\n\r\n[mcp_servers.foo]\r\ncommand = "old"\r\n';
  const crlfResult = mergeTomlMcpServer(crlf, ['mcp_servers'], 'foo', { command: 'npx' });
  assert.equal(crlfResult.status, 'changed');
  assert.ok(crlfResult.content.startsWith('model = "gpt"\r\n'));
  assert.ok(crlfResult.content.includes('[mcp_servers.foo]\r\ncommand = "npx"\r\n'));
  assert.ok(!/[^\r]\n/.test(crlfResult.content), 'CRLF dosyada yalnız LF kalmamalı');
  assert.deepEqual(parseTomlMcpServers(crlfResult.content, ['mcp_servers']).servers.foo, { command: 'npx' });
});

test('mergeTomlMcpServer: inline/dotted tanımlar ve bozuk TOML güvenli reddedilir', () => {
  const fields = { command: 'npx' };
  assert.throws(() => mergeTomlMcpServer('mcp_servers = { foo = { command = "x" } }\n', ['mcp_servers'], 'foo', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('mcp_servers.foo.command = "x"\n', ['mcp_servers'], 'foo', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('[mcp_servers]\nfoo = { command = "x" }\n', ['mcp_servers'], 'foo', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('[[mcp_servers.foo]]\ncommand = "x"\n', ['mcp_servers'], 'foo', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('[mcp_servers.foo]\ncommand = "x\n', ['mcp_servers'], 'foo', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('', [], 'foo', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('', ['mcp_servers'], '', fields), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('', ['mcp_servers'], 'foo', null), (e) => e.code === 'EINVALID');

  // Başka bir inline sunucu varken hedef farklıysa ekleme güvenli.
  const mixed = mergeTomlMcpServer('[mcp_servers]\nfoo = { command = "x" }\n', ['mcp_servers'], 'bar', fields);
  assert.equal(mixed.status, 'added');
  const parsed = parseTomlMcpServers(mixed.content, ['mcp_servers']);
  assert.deepEqual(parsed.servers.foo, { command: 'x' });
  assert.deepEqual(parsed.servers.bar, { command: 'npx' });
});

test('readTomlMcpConfig: yok/geçerli/bozuk/klasör', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-toml-'));
  const missing = readTomlMcpConfig(path.join(dir, 'missing.toml'), ['mcp_servers']);
  assert.deepEqual(missing, { ok: true, exists: false, servers: {}, text: '', error: null });

  const goodFile = path.join(dir, 'config.toml');
  const goodText = '[mcp_servers.exa]\ncommand = "npx"\n';
  fs.writeFileSync(goodFile, goodText);
  const good = readTomlMcpConfig(goodFile, ['mcp_servers']);
  assert.equal(good.ok, true);
  assert.equal(good.exists, true);
  assert.equal(good.text, goodText);
  assert.deepEqual(good.servers, { exa: { command: 'npx' } });

  const badFile = path.join(dir, 'bad.toml');
  fs.writeFileSync(badFile, '[mcp_servers.x]\ncommand = npx\n');
  const bad = readTomlMcpConfig(badFile, ['mcp_servers']);
  assert.equal(bad.ok, false);
  assert.equal(bad.exists, true);
  assert.equal(typeof bad.error, 'string');

  const asDir = readTomlMcpConfig(dir, ['mcp_servers']);
  assert.equal(asDir.ok, false);
  assert.equal(asDir.exists, true);
});
