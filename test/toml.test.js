'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  formatTomlString, formatTomlKey, formatTomlTablePath, serializeTomlValue,
  toTomlMcpServer, parseTomlMcpServers, mergeTomlMcpServer, readTomlMcpConfig,
} = require('../wisehub.js');
const { removeTomlMcpServer } = require('../src/toml.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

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
  assert.equal(again.status, 'identical');
  assert.equal(again.content, added.content);
  assert.deepEqual(again.preserved, []);
  assert.equal(again.kept, true);
  assert.deepEqual(added.preserved, []);
  assert.equal(added.kept, false);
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
  const dir = mkdtemp(path.join(os.tmpdir(), 'wsh-toml-'));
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

// --- T2: parser düzeltmeleri (geçerli TOML artık kabul edilir) ---

test('parseTomlMcpServers: BOM (PowerShell Out-File) soyulur; header/key satırları çözümlenir', () => {
  const withBom = '\uFEFF[mcp_servers.exa]\r\ncommand = "npx"\r\nargs = ["-y", "pkg"]\r\n';
  const parsed = parseTomlMcpServers(withBom, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.servers, { exa: { command: 'npx', args: ['-y', 'pkg'] } });
  const withBomComment = '\uFEFF# top\r\nmodel = "gpt"\r\n\r\n[mcp_servers.x]\r\ncommand = "node"\r\n';
  const parsed2 = parseTomlMcpServers(withBomComment, ['mcp_servers']);
  assert.equal(parsed2.ok, true, parsed2.error);
  assert.deepEqual(parsed2.servers, { x: { command: 'node' } });
  // readTomlMcpConfig: BOM'lu dosya geçerli
  const dir = mkdtemp(path.join(os.tmpdir(), 'wsh-toml-bom-'));
  const file = path.join(dir, 'config.toml');
  fs.writeFileSync(file, withBom, 'utf8');
  const read = readTomlMcpConfig(file, ['mcp_servers']);
  assert.equal(read.ok, true, read.error);
  assert.deepEqual(read.servers, { exa: { command: 'npx', args: ['-y', 'pkg'] } });
});

test('parseTomlMcpServers: boşluklu tarih-saat, alt çizgili hex/oct/bin, aynı satırda kapanan """a""""', () => {
  const text = `odt = 1979-05-27 07:32:00Z
ldt = 1979-05-27 07:32:00
ltime = 07:32:00.999999
hex = 0xdead_beef
oct = 0o755_1
bin = 0b1010_1010
dec = 1_000_000
quoted = """a""""
two = """a"""""
empty = """"""
desc = """
multi "line" [ok]
"""

[mcp_servers.x]
command = "node"
when = 2000-01-02 03:04:05+02:00
`;
  const parsed = parseTomlMcpServers(text, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.servers, { x: { command: 'node', when: '2000-01-02 03:04:05+02:00' } });
  // Değerlerin kendisi parseTomlMcpServers üzerinden görülmez; ayrıca doğrudan değer ayrıştırıcısını sınayalım:
  const viaServer = (value) => parseTomlMcpServers(`[mcp_servers.v]\nk = ${value}\n`, ['mcp_servers']);
  assert.deepEqual(viaServer('1979-05-27 07:32:00Z').servers, { v: { k: '1979-05-27 07:32:00Z' } });
  assert.deepEqual(viaServer('0xdead_beef').servers, { v: { k: 0xdeadbeef } });
  assert.deepEqual(viaServer('0o755_1').servers, { v: { k: 0o7551 } });
  assert.deepEqual(viaServer('0b1010_1010').servers, { v: { k: 0b10101010 } });
  assert.deepEqual(viaServer('1_000_000').servers, { v: { k: 1000000 } });
  // Alt çizgi yerleşimi geçersizse reddedilir
  for (const bad of ['0x__1', '0x1_', '1__0', '_1', '1_', '0b_1']) {
    assert.equal(viaServer(bad).ok, false, `geçersiz sayı kabul edilmemeli: ${bad}`);
  }
  // Çok satırlı dizede 6+ tırnak hatalıdır
  assert.equal(parseTomlMcpServers('x = """a""""""\n', ['mcp_servers']).ok, false);
});

test('toTomlMcpServer: sayı/boolean env ve headers değerleri EINVALID (Codex string haritası bekler)', () => {
  assert.throws(() => toTomlMcpServer({ command: 'npx', env: { PORT: 8080 } }), (e) => e.code === 'EINVALID' && /env/.test(e.message));
  assert.throws(() => toTomlMcpServer({ command: 'npx', env: { DEBUG: true } }), (e) => e.code === 'EINVALID');
  assert.throws(() => toTomlMcpServer({ url: 'https://x', headers: { 'X-Trace': 1 } }), (e) => e.code === 'EINVALID' && /headers/.test(e.message));
  assert.throws(() => mergeTomlMcpServer('', ['mcp_servers'], 'x', { command: 'npx', env: { PORT: 8080 } }), (e) => e.code === 'EINVALID');
  assert.throws(() => mergeTomlMcpServer('', ['mcp_servers'], 'x', { url: 'https://x', http_headers: { A: false } }), (e) => e.code === 'EINVALID');
  // String değerler sorunsuz
  assert.deepEqual(toTomlMcpServer({ command: 'npx', env: { PORT: '8080' } }), { command: 'npx', env: { PORT: '8080' } });
});

// --- T2: anahtar koruyan, yerinde birleşim ---

test('mergeTomlMcpServer: kullanıcı anahtarları/yorumlar korunur, tablo yerinde kalır (EOF\'a taşınmaz)', () => {
  const original = `# my config
model = "gpt-5"

[mcp_servers.first]
command = "node"

[mcp_servers.pgbot]
# my note inside
command = "npx"
enabled = true
startup_timeout_sec = 30
cwd = "/work"
enabled_tools = ["a", "b"]
bearer_token_env_var = "PG_TOKEN"
args = ["--old"]

[mcp_servers.last]
command = "node"
`;
  const hub = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'] };
  const res = mergeTomlMcpServer(original, ['mcp_servers'], 'pgbot', hub);
  assert.equal(res.status, 'changed');
  assert.equal(res.kept, true);
  // bearer_token_env_var HTTP'e özgü olduğu için stdio hub tanımında bırakılır; diğer kullanıcı anahtarları korunur
  assert.deepEqual(res.preserved, ['cwd', 'enabled', 'enabled_tools', 'startup_timeout_sec']);
  // Tablo aynı konumda: first'ten önce değil, last'tan sonra da değil
  const firstIdx = res.content.indexOf('[mcp_servers.first]');
  const pgbotIdx = res.content.indexOf('[mcp_servers.pgbot]');
  const lastIdx = res.content.indexOf('[mcp_servers.last]');
  assert.ok(firstIdx < pgbotIdx && pgbotIdx < lastIdx, res.content);
  assert.ok(res.content.startsWith('# my config\nmodel = "gpt-5"\n\n[mcp_servers.first]\ncommand = "node"\n\n[mcp_servers.pgbot]\n'));
  // Kullanıcı anahtarları ve değerleri korunur; hub alanları kazanır
  assert.ok(res.content.includes('enabled = true'));
  assert.ok(res.content.includes('startup_timeout_sec = 30'));
  assert.ok(res.content.includes('cwd = "/work"'));
  assert.ok(res.content.includes('enabled_tools = ["a", "b"]'));
  assert.ok(!res.content.includes('bearer_token_env_var'));
  assert.ok(res.content.includes('command = "npx"\n'));
  assert.ok(res.content.includes('args = ["-y", "@pgbot/cli", "mcp"]\n'));
  assert.ok(!res.content.includes('--old'));
  assert.ok(res.content.endsWith('[mcp_servers.last]\ncommand = "node"\n'), JSON.stringify(res.content));
  const parsed = parseTomlMcpServers(res.content, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.servers.pgbot, {
    command: 'npx', enabled: true, startup_timeout_sec: 30, cwd: '/work', enabled_tools: ['a', 'b'],
    args: ['-y', '@pgbot/cli', 'mcp'],
  });
  assert.deepEqual(parsed.servers.first, { command: 'node' });
  assert.deepEqual(parsed.servers.last, { command: 'node' });
  // Hub alanlarının tümü eşit + kullanıcı ek anahtarları → identical (idempotent)
  const again = mergeTomlMcpServer(res.content, ['mcp_servers'], 'pgbot', hub);
  assert.equal(again.status, 'identical');
  assert.equal(again.content, res.content);
  assert.deepEqual(again.preserved, res.preserved);
  // Anahtar sırası farkı identical'i bozmaz
  const reordered = mergeTomlMcpServer(res.content, ['mcp_servers'], 'pgbot', { args: ['-y', '@pgbot/cli', 'mcp'], command: 'npx' });
  assert.equal(reordered.status, 'identical');
});

test('mergeTomlMcpServer: alt tablolar inline içeri alınır, aradaki başka tablo dokunulmaz, yorum satırları kalır', () => {
  const original = `[mcp_servers.pgbot]
command = "npx"
args = ["-y", "pkg"]

# env note
[mcp_servers.pgbot.env]
OLD = "1"
KEEP = "yes"

[mcp_servers.other]
command = "other"

# late sub-table
[mcp_servers.pgbot.tool_filters]
x = "y"

# keep this comment
[profiles.default]
model = "gpt"
`;
  const hub = { command: 'npx', args: ['-y', 'pkg'], env: { DATABASE_URL: 'postgres://x' } };
  const res = mergeTomlMcpServer(original, ['mcp_servers'], 'pgbot', hub);
  assert.equal(res.status, 'changed');
  assert.deepEqual(res.preserved, ['tool_filters']);
  const parsed = parseTomlMcpServers(res.content, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.servers.pgbot, { command: 'npx', args: ['-y', 'pkg'], env: { DATABASE_URL: 'postgres://x' }, tool_filters: { x: 'y' } });
  assert.deepEqual(parsed.servers.other, { command: 'other' });
  // env alt tablosu hub env'iyle değişti (OLD gitti), tool_filters korundu; other ve sonraki bölüm yerinde
  assert.ok(res.content.includes('[mcp_servers.other]\ncommand = "other"'), res.content);
  assert.ok(res.content.includes('# keep this comment\n[profiles.default]\nmodel = "gpt"'), res.content);
  assert.ok(!res.content.includes('OLD = "1"'));
  assert.ok(!res.content.includes('[mcp_servers.pgbot.env]'));
  assert.ok(!res.content.includes('[mcp_servers.pgbot.tool_filters]'));
  const pgbotIdx = res.content.indexOf('[mcp_servers.pgbot]');
  const otherIdx = res.content.indexOf('[mcp_servers.other]');
  assert.ok(pgbotIdx < otherIdx, 'pgbot other\'dan önce kalmalı');
  // Yeniden birleşim identical
  assert.equal(mergeTomlMcpServer(res.content, ['mcp_servers'], 'pgbot', hub).status, 'identical');
});

test('mergeTomlMcpServer: taşıma biçimi değişince diğer biçimin anahtarları bırakılmaz; BOM/CRLF/inf korunur', () => {
  // stdio → HTTP: command/args (stdio anahtarları) düşer, enabled korunur
  const stdioFirst = '[mcp_servers.x]\ncommand = "npx"\nargs = ["a"]\nenabled = true\n';
  const toHttp = mergeTomlMcpServer(stdioFirst, ['mcp_servers'], 'x', { url: 'https://new/mcp' });
  assert.equal(toHttp.status, 'changed');
  const parsed = parseTomlMcpServers(toHttp.content, ['mcp_servers']);
  assert.deepEqual(parsed.servers.x, { enabled: true, url: 'https://new/mcp' });
  // HTTP → stdio: url/http_headers/bearer_token_env_var düşer, enabled korunur
  const httpFirst = '[mcp_servers.y]\nurl = "https://old/mcp"\nbearer_token_env_var = "T"\nhttp_headers = { A = "1" }\nenabled = false\n';
  const toStdio = mergeTomlMcpServer(httpFirst, ['mcp_servers'], 'y', { command: 'node', args: ['s.js'] });
  assert.deepEqual(parseTomlMcpServers(toStdio.content, ['mcp_servers']).servers.y, { enabled: false, command: 'node', args: ['s.js'] });
  // Aynı taşıma biçimi: hub'ın vermediği HTTP anahtarı (kullanıcının http_headers'u) korunur
  const sameTransport = '[mcp_servers.z]\nurl = "https://old/mcp"\nhttp_headers = { A = "1" }\n';
  const kept = mergeTomlMcpServer(sameTransport, ['mcp_servers'], 'z', { url: 'https://new/mcp' });
  assert.deepEqual(parseTomlMcpServers(kept.content, ['mcp_servers']).servers.z, { url: 'https://new/mcp', http_headers: { A: '1' } });
  assert.deepEqual(kept.preserved, ['http_headers']);

  // BOM korunur, CRLF korunur
  const crlfBom = '\uFEFFmodel = "gpt"\r\n\r\n[mcp_servers.foo]\r\ncommand = "old"\r\nenabled = true\r\n';
  const res = mergeTomlMcpServer(crlfBom, ['mcp_servers'], 'foo', { command: 'npx' });
  assert.equal(res.status, 'changed');
  assert.ok(res.content.startsWith('\uFEFFmodel = "gpt"\r\n\r\n[mcp_servers.foo]\r\ncommand = "npx"\r\nenabled = true\r\n'), JSON.stringify(res.content));
  assert.ok(!/[^\r]\n/.test(res.content.slice(1)), 'CRLF dosyada yalnız LF kalmamalı');
  // Sonlu olmayan sayılar ve opak tarih-saat değerleri yeniden yazılabilir
  const infText = '[mcp_servers.z]\nlimit = inf\nratio = nan\nstarted = 2001-02-03 04:05:06Z\ncommand = "old"\n';
  const inf = mergeTomlMcpServer(infText, ['mcp_servers'], 'z', { command: 'npx' });
  assert.equal(inf.status, 'changed');
  assert.ok(inf.content.includes('limit = inf') && inf.content.includes('ratio = nan'));
  const p = parseTomlMcpServers(inf.content, ['mcp_servers']);
  assert.equal(p.ok, true, p.error);
  assert.equal(p.servers.z.limit, Infinity);
  assert.ok(Number.isNaN(p.servers.z.ratio));
});

test('mergeTomlMcpServer: alt tablo önce tanımlıysa ana tablo konumu doğru; boş tablo doldurulur', () => {
  const subFirst = '[mcp_servers.x.env]\nA = "1"\n\n[other]\nk = 1\n\n[mcp_servers.x]\ncommand = "old"\n';
  const res = mergeTomlMcpServer(subFirst, ['mcp_servers'], 'x', { command: 'npx', args: ['a'] });
  assert.equal(res.status, 'changed');
  assert.equal(parseTomlMcpServers(res.content, ['mcp_servers']).ok, true, res.content);
  // Ana [mcp_servers.x] kendi konumunda (other'dan sonra); önce gelen env alt tablosu içeri alındı
  assert.equal(res.content, '[other]\nk = 1\n\n[mcp_servers.x]\nenv = { A = "1" }\ncommand = "npx"\nargs = ["a"]\n');
  assert.ok(!res.content.includes('[mcp_servers.x.env]'));
  const emptyTable = '[mcp_servers.e]\n\n[t]\nk = 1\n';
  const filled = mergeTomlMcpServer(emptyTable, ['mcp_servers'], 'e', { url: 'https://x/mcp' });
  assert.equal(filled.status, 'changed');
  assert.deepEqual(filled.preserved, []);
  assert.ok(filled.content.startsWith('[mcp_servers.e]\nurl = "https://x/mcp"\n\n[t]\nk = 1\n'), JSON.stringify(filled.content));
});

// --- T2: removeTomlMcpServer ---

test('removeTomlMcpServer: tablo + alt tabloları yerinden kaldırır, önceki yorumlar ve sonraki bölüm kalır', () => {
  const text = `model = "gpt"

# note above
[mcp_servers.pgbot]
command = "npx"

[mcp_servers.pgbot.env]
A = "1"

[mcp_servers.other]
command = "other"

[mcp_servers.pgbot.tool_filters]
x = "y"

# keep
[profiles.default]
model = "gpt"
`;
  const res = removeTomlMcpServer(text, ['mcp_servers'], 'pgbot');
  assert.equal(res.status, 'removed');
  // "note above" yorumu kalır (header'dan önceki yorumlar korunur); ikiz boş satır oluşmaz
  assert.equal(
    res.content,
    'model = "gpt"\n\n# note above\n\n[mcp_servers.other]\ncommand = "other"\n\n# keep\n[profiles.default]\nmodel = "gpt"\n',
    JSON.stringify(res.content),
  );
  const parsed = parseTomlMcpServers(res.content, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(Object.keys(parsed.servers), ['other']);
  assert.deepEqual(removeTomlMcpServer(res.content, ['mcp_servers'], 'pgbot'), { status: 'absent', content: res.content });
  assert.deepEqual(removeTomlMcpServer('', ['mcp_servers'], 'pgbot'), { status: 'absent', content: '' });
  assert.deepEqual(removeTomlMcpServer('[mcp_servers.other]\ncommand = "x"\n', ['mcp_servers'], 'pgbot'), { status: 'absent', content: '[mcp_servers.other]\ncommand = "x"\n' });
});

test('removeTomlMcpServer: dosya sonundaki tablo, CRLF/BOM, tek tablo, inline tanım reddi', () => {
  const atEof = '[a]\nk = 1\n\n[mcp_servers.foo]\ncommand = "x"\n\n\n';
  assert.equal(removeTomlMcpServer(atEof, ['mcp_servers'], 'foo').content, '[a]\nk = 1\n');
  const crlfBom = '\uFEFF[a]\r\nk = 1\r\n\r\n[mcp_servers.foo]\r\ncommand = "x"\r\n';
  assert.equal(removeTomlMcpServer(crlfBom, ['mcp_servers'], 'foo').content, '\uFEFF[a]\r\nk = 1\r\n');
  assert.equal(removeTomlMcpServer('[mcp_servers.foo]\ncommand = "x"\n', ['mcp_servers'], 'foo').content, '');
  assert.equal(removeTomlMcpServer('[mcp_servers.foo]\ncommand = "x"', ['mcp_servers'], 'foo').content, '');
  // Güvenli yeniden yazılamayan biçimler
  assert.throws(() => removeTomlMcpServer('mcp_servers.foo = { command = "x" }\n', ['mcp_servers'], 'foo'), (e) => e.code === 'EINVALID');
  assert.throws(() => removeTomlMcpServer('[mcp_servers]\nfoo = { command = "x" }\n', ['mcp_servers'], 'foo'), (e) => e.code === 'EINVALID');
  assert.throws(() => removeTomlMcpServer('mcp_servers.foo.command = "x"\n', ['mcp_servers'], 'foo'), (e) => e.code === 'EINVALID');
  assert.throws(() => removeTomlMcpServer('[[mcp_servers.foo]]\ncommand = "x"\n', ['mcp_servers'], 'foo'), (e) => e.code === 'EINVALID');
  assert.throws(() => removeTomlMcpServer('[mcp_servers.foo]\ncommand = npx\n', ['mcp_servers'], 'foo'), (e) => e.code === 'EINVALID');
  assert.throws(() => removeTomlMcpServer('', [], 'foo'), (e) => e.code === 'EINVALID');
  assert.throws(() => removeTomlMcpServer('', ['mcp_servers'], ''), (e) => e.code === 'EINVALID');
});
