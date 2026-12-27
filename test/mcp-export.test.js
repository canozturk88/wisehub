'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { resolveConfig } = require('../wisehub.js');
const { placeholderizeValue, placeholderizeUrl, planMcpExport, cmdMcpExport } = require('../src/mcp-export.js');
const { readJournal } = require('../src/safe-write.js');

const cleanupDirs = [];
after(() => {
  for (const d of cleanupDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2) + '\n'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  if (!fs.lstatSync(dir).isDirectory()) return [dir];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p)); else out.push(p);
  }
  return out;
}

// Eşsiz sentinel gizli değerler: hiçbir çıktıda (dosya, JSON, insan çıktısı, hata) görünmemeli.
const S = {
  apiKey: 'sk-SENTINEL-KEY-7f3a9c1e',
  token: 'SENTINEL-TOKEN-91b2e5d3',
  password: 'SENTINEL-PASSW0RD-44d7e1aa',
  orphan: 'SENTINEL-ORPHAN-c0ffee1234',
  other: 'SENTINEL-OTHER-5e5e5e5e',
};
const SENTINELS = Object.values(S);
const ENV = { API_KEY: S.apiKey, TOKEN: S.token, PASSWORD: S.password, OTHER: S.other };
function assertNoSentinel(text) {
  for (const s of SENTINELS) assert.ok(!text.includes(s), `sentinel sızdı: ${s.slice(0, 14)}…`);
}

const CODEX_TOML = [
  'model = "gpt"',
  '',
  '[mcp_servers.pg]',
  'command = "npx"',
  'args = ["-y", "@pgbot/cli", "mcp"]',
  'env = { DATABASE_URL = "postgres://u:p@localhost/db", LOG_LEVEL = "debug" }',
  '',
  '[mcp_servers.codexhttp]',
  'url = "https://mcp.example.com/mcp"',
  'bearer_token_env_var = "TOKEN"',
  '',
].join('\n');
const CLAUDE = {
  mcpServers: {
    context7: {
      command: 'npx', args: ['-y', '@upstash/context7-mcp'],
      env: { DEBUG: 'false', PORT: '8080', API_KEY: S.apiKey, ORPHAN_KEY: S.orphan, NODE_ENV: 'production' },
    },
    github: {
      type: 'http',
      url: `https://user:${S.password}@api.github.com/mcp?token=${S.token}&region=eu`,
      headers: { Authorization: `Bearer ${S.token}`, 'Content-Type': 'application/json', 'X-Api-Key': S.apiKey },
      description: 'GitHub MCP',
    },
    'Bad Name': { command: 'x' },
    broken: { url: 'https://exa mple.com/mcp?token=abc' },
    tokarg: { command: 'npx', args: ['x', 'ghp_abcdefghijklmnopqrst'] },
    argsec: { command: 'node', args: ['server.js', `--api-key=${S.apiKey}`, S.token, `https://h/x?sig=${S.token}`] },
  },
};
const CURSOR = {
  mcpServers: {
    context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
    cursoronly: { command: 'docker', args: ['run', '-i', 'x'], env: { LOG_LEVEL: 'debug' }, isEnabled: true },
  },
};
const PG_DEF = {
  command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'],
  env: { DATABASE_URL: '${DATABASE_URL}', LOG_LEVEL: 'debug' }, description: 'Postgres MCP',
};
const C7_DEF = { command: 'npx', args: ['-y', '@upstash/context7-mcp@1.0.0'], description: 'Context7 docs' };

function mkHome({ claude = null, cursor = null, codex = null, hubDefs = {}, lang = 'en', dirs = ['.claude', '.cursor', '.codex'] } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcpexp-'));
  cleanupDirs.push(home);
  for (const d of dirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang });
  fs.mkdirSync(path.join(hub, 'mcp'), { recursive: true });
  for (const [name, def] of Object.entries(hubDefs)) writeJson(path.join(hub, 'mcp', `${name}.json`), def);
  if (claude !== null) writeJson(path.join(home, '.claude.json'), claude);
  if (cursor !== null) writeJson(path.join(home, '.cursor', 'mcp.json'), cursor);
  if (codex !== null) write(path.join(home, '.codex', 'config.toml'), codex);
  return resolveConfig({ homeDir: home });
}
function fullHome(opts = {}) {
  return mkHome({ claude: CLAUDE, cursor: CURSOR, codex: CODEX_TOML, hubDefs: { pg: PG_DEF, context7: C7_DEF }, ...opts });
}
function capture() {
  const lines = [];
  return { lines, log: (s) => lines.push(String(s)), err: (s) => lines.push(String(s)) };
}

const EXPECTED_C7 = {
  command: 'npx', args: ['-y', '@upstash/context7-mcp'],
  env: { DEBUG: 'false', PORT: '8080', API_KEY: '${API_KEY}', ORPHAN_KEY: '${ORPHAN_KEY}', NODE_ENV: 'production' },
};
const EXPECTED_GITHUB = {
  url: 'https://user:${PASSWORD}@api.github.com/mcp?token=${TOKEN}&region=eu',
  type: 'http',
  headers: { Authorization: 'Bearer ${TOKEN}', 'Content-Type': 'application/json', 'X-Api-Key': '${API_KEY}' },
};

test('placeholderizeValue: yer tutucu kural matrisi', () => {
  const env = { API_KEY: S.apiKey, api_key_token: 'v-token-1', TOKEN: S.token, X: 'ab' };
  const ph = placeholderizeValue({ key: 'FOO', value: '${X}' });
  assert.equal(ph.ok, true); assert.equal(ph.value, '${X}'); assert.equal(ph.source, 'already-placeholder');
  // 1) anahtar env'de birebir
  const a = placeholderizeValue({ key: 'API_KEY', value: S.apiKey, env });
  assert.equal(a.value, '${API_KEY}'); assert.equal(a.source, 'env:API_KEY'); assert.equal(a.needsLocalEnv, undefined);
  // 2) büyük/küçük harf duyarsız anahtar
  const ci = placeholderizeValue({ key: 'API_KEY', value: 'v-token-1', env });
  assert.equal(ci.value, '${api_key_token}'); assert.equal(ci.source, 'env:api_key_token');
  // 3) herhangi bir env değişkeni (değer >= 4)
  const any = placeholderizeValue({ key: 'FOO', value: S.token, env });
  assert.equal(any.value, '${TOKEN}'); assert.equal(any.source, 'env:TOKEN');
  // kısa değer (< 8 karakter) hiçbir env ile eşleşmez; secret olmayan anahtarda literalken korunur
  const short = placeholderizeValue({ key: 'FOO', value: 'ab', env });
  assert.equal(short.value, 'ab'); assert.equal(short.source, 'literal'); assert.equal(short.needsLocalEnv, undefined);
  // anahtardan ad türetimi: apiKey → API_KEY, X-Api-Key → X_API_KEY, db.password → DB_PASSWORD
  assert.deepEqual([
    placeholderizeValue({ key: 'apiKey', value: S.orphan, env: {} }).value,
    placeholderizeValue({ key: 'X-Api-Key', value: 'zz', env: {} }).value,
    placeholderizeValue({ key: 'db.password', value: 'zz', env: {} }).value,
  ], ['${API_KEY}', '${X_API_KEY}', '${DB_PASSWORD}']);
  // güvenli literaller korunur
  for (const [key, value] of [['DEBUG', 'false'], ['PORT', '8080'], ['NODE_ENV', 'production'], ['AWS_REGION', 'eu-west-1'], ['LOG_LEVEL', 'debug'], ['Content-Type', 'application/json']]) {
    const r = placeholderizeValue({ key, value, env: {} });
    assert.equal(r.value, value, key); assert.equal(r.source, 'literal', key);
  }
  // şüphede yer tutucu: secret olmayan anahtar + sıradan (≥ 8 karakter, config stili olmayan) değer
  const doubt = placeholderizeValue({ key: 'FOO', value: 'ordinary-value', env: {} });
  assert.equal(doubt.value, '${FOO}'); assert.equal(doubt.source, 'key'); assert.equal(doubt.needsLocalEnv, true);
  // secret-like anahtarın değeri asla literalken korunmaz (bool/sayı görünümü dahil)
  assert.equal(placeholderizeValue({ key: 'API_KEY', value: 'abcd1234', env: {} }).value, '${API_KEY}');
  assert.equal(placeholderizeValue({ key: 'PASSWORD', value: 'true', env: {} }).value, '${PASSWORD}');
  assert.equal(placeholderizeValue({ key: 'sessionToken', value: '8080', env: {} }).value, '${SESSION_TOKEN}');
  // token biçimi, güvenli olmayan karakterler
  assert.equal(placeholderizeValue({ key: 'NOTE', value: 'ghp_abcdefghijklmnopqrst', env: {} }).value, '${NOTE}');
  assert.equal(placeholderizeValue({ key: 'NOTE', value: 'hello world!', env: {} }).value, '${NOTE}');
  // şemalı değer: `Bearer <token>` → şema korunur
  const b = placeholderizeValue({ key: 'Authorization', value: `Bearer ${S.token}`, env });
  assert.equal(b.value, 'Bearer ${TOKEN}'); assert.equal(b.source, 'env:TOKEN'); assert.equal(b.varName, 'TOKEN'); assert.equal(!!b.needsLocalEnv, false);
  const b2 = placeholderizeValue({ key: 'Authorization', value: 'Basic abc', env: {} });
  assert.equal(b2.value, 'Basic ${AUTHORIZATION}'); assert.equal(b2.needsLocalEnv, true);
  // env'de aynı ad farklı değerle varsa çakışma işaretlenir
  assert.equal(placeholderizeValue({ key: 'API_KEY', value: 'other-value-1', env: { API_KEY: 'different-1' } }).conflict, true);
  // env değeri asla literal kalmaz
  for (const v of SENTINELS) {
    const r = placeholderizeValue({ key: 'WHATEVER', value: v, env: ENV });
    assert.notEqual(r.value, v); assert.match(r.value, /^\$\{[A-Z_]+\}$/);
  }
  // string olmayan
  assert.deepEqual(placeholderizeValue({ key: 'X', value: 42, env: {} }), { ok: false, reason: 'not-a-string' });
});

test('placeholderizeValue: sıradan/kısa literaller env ile ASLA eşleşmez (DEBUG=true → literal, PORT=8080 → literal, secret-like → ${KEY}); gerçek 20 karakter sır → ${VAR}', () => {
  // DEBUG: "true" + GIT_EDITOR=true → önceden ${GIT_EDITOR} olurdu (yanıltıcı); artık literal
  const dbg = placeholderizeValue({ key: 'DEBUG', value: 'true', env: { GIT_EDITOR: 'true' } });
  assert.equal(dbg.ok, true); assert.equal(dbg.value, 'true'); assert.equal(dbg.source, 'literal'); assert.equal(dbg.needsLocalEnv, undefined);
  // PORT: "8080" + PORT=8080 → anahtar adı eşleşmesi bile yapılmaz
  const port = placeholderizeValue({ key: 'PORT', value: '8080', env: { PORT: '8080', NODE_PORT: '8080' } });
  assert.equal(port.value, '8080'); assert.equal(port.source, 'literal'); assert.equal(port.needsLocalEnv, undefined);
  // secret-like anahtar + sıradan değer → anahtardan yer tutucu + needsLocalEnv (env'de eş değer olsa bile)
  const sec = placeholderizeValue({ key: 'API_KEY', value: 'true', env: { GIT_EDITOR: 'true' } });
  assert.equal(sec.value, '${API_KEY}'); assert.equal(sec.source, 'key'); assert.equal(sec.needsLocalEnv, true); assert.equal(!!sec.conflict, false);
  const sec2 = placeholderizeValue({ key: 'API_KEY', value: 'abcdefg', env: { X: 'abcdefg' } });
  assert.equal(sec2.value, '${API_KEY}'); assert.equal(sec2.source, 'key'); assert.equal(sec2.needsLocalEnv, true);
  // 7 karakterlik sıradan değer env'de olsa bile literal
  const seven = placeholderizeValue({ key: 'FOO', value: 'abcdefg', env: { X: 'abcdefg' } });
  assert.equal(seven.value, 'abcdefg'); assert.equal(seven.source, 'literal'); assert.equal(seven.needsLocalEnv, undefined);
  // bool/benzeri literaller büyük/küçük harf duyarsız korunur
  for (const v of ['true', 'FALSE', 'Yes', 'no', 'ON', 'off', '1', '0']) {
    const r = placeholderizeValue({ key: 'DEBUG', value: v, env: { X: v, DEBUG: v } });
    assert.equal(r.value, v, v); assert.equal(r.source, 'literal', v);
  }
  // şemalı değer: kısa yük de env ile eşleşmez
  assert.equal(placeholderizeValue({ key: 'Authorization', value: 'Basic abcdefg', env: { X: 'abcdefg' } }).value, 'Basic ${AUTHORIZATION}');
  // 8 karakter ve üzeri: davranış aynı — env eşleşmesi ${VAR}, yoksa ${KEY}
  const real = placeholderizeValue({ key: 'FOO', value: 'abcdefghij0123456789', env: { SECRET_20: 'abcdefghij0123456789' } });
  assert.equal(real.value, '${SECRET_20}'); assert.equal(real.source, 'env:SECRET_20'); assert.equal(real.needsLocalEnv, undefined);
  const eight = placeholderizeValue({ key: 'FOO', value: 'abcdefgh', env: {} });
  assert.equal(eight.value, '${FOO}'); assert.equal(eight.source, 'key'); assert.equal(eight.needsLocalEnv, true);
  // leak garantisi: sentinel değerler (≥ 20 karakter) hâlâ yer tutucuya dönüşür, hiçbiri literal kalmaz
  for (const v of SENTINELS) {
    const r = placeholderizeValue({ key: 'WHATEVER', value: v, env: ENV });
    assert.ok(r.ok); assert.notEqual(r.value, v); assert.match(r.value, /^\$\{[A-Z_]+\}$/);
  }
});

test('placeholderizeUrl: userinfo + query/fragment yer tutucuları, güvenli paramlar kalır, eşleşmeyen → ok false', () => {
  const env = { TOKEN: S.token, PASSWORD: S.password };
  const r = placeholderizeUrl(`https://user:${S.password}@host/x?token=${S.token}&region=eu`, { env });
  assert.deepEqual(r, { ok: true, value: 'https://user:${PASSWORD}@host/x?token=${TOKEN}&region=eu', reason: null, needsLocalEnv: [] });
  // parola env'de yok → sunucu adından türeyen yer tutucu + needsLocalEnv
  const r2 = placeholderizeUrl('https://u:unknown-pass-1@host/x', { env, name: 'pg' });
  assert.equal(r2.value, 'https://u:${PG_PASSWORD}@host/x'); assert.deepEqual(r2.needsLocalEnv, ['PG_PASSWORD']);
  // zaten yer tutucu olanlar aynen kalır
  assert.equal(placeholderizeUrl('https://h/x?token=${TOKEN}', { env }).value, 'https://h/x?token=${TOKEN}');
  assert.equal(placeholderizeUrl('https://u:${DB_PASS}@h/x', { env }).value, 'https://u:${DB_PASS}@h/x');
  // kodlama korunur; secret olmayan query/fragment aynen kalır
  assert.equal(placeholderizeUrl('https://h/p%20q?a=b%20c&v=1#frag', { env }).value, 'https://h/p%20q?a=b%20c&v=1#frag');
  assert.equal(placeholderizeUrl(`https://h/x#api_key=${S.token}`, { env }).value, 'https://h/x#api_key=${TOKEN}');
  // şifresiz token kullanıcı adı → yer tutucu; sıradan kullanıcı adı kalır
  assert.equal(placeholderizeUrl(`https://${S.token}@h/x`, { env }).value, 'https://${TOKEN}@h/x');
  assert.equal(placeholderizeUrl('https://SENTINEL-bare-0123456789abcd@h/x', { env, name: 'svc' }).value, 'https://${SVC_USER}@h/x');
  assert.equal(placeholderizeUrl('https://plainuser@h/x', { env }).value, 'https://plainuser@h/x');
  // env değerine eşit path parçası
  assert.equal(placeholderizeUrl(`https://h/mcp/${S.token}/x`, { env }).value, 'https://h/mcp/${TOKEN}/x');
  // eşleşmeyenler
  assert.deepEqual(placeholderizeUrl('https://exa mple.com/x', { env }), { ok: false, value: null, reason: 'invalid-url' });
  assert.deepEqual(placeholderizeUrl('https://h/x?token=a&token=b', { env }), { ok: false, value: null, reason: 'ambiguous-key', key: 'token' });
  assert.equal(placeholderizeUrl('https://h/mcp/ghp_abcdefghijklmnopqrst/x', { env }).reason, 'token-like-path');
  assert.equal(placeholderizeUrl('', { env }).reason, 'invalid-url');
  assert.equal(placeholderizeUrl(`https://h/x?api_key=${S.token}&key=${S.password}`, { env }).value, 'https://h/x?api_key=${TOKEN}&key=${PASSWORD}');
});

test('planMcpExport: claude JSON + codex TOML + cursor JSON; create/unchanged/skip-exists; atlamalar; yinelenen; overwrite; harness filtresi', () => {
  const r = fullHome();
  const plan = planMcpExport({ resolved: r, env: ENV });
  assert.equal(plan.ok, true);
  assert.equal(plan.mcpDir, path.join(r.paths.hubRoot, 'mcp'));
  assert.deepEqual(plan.harnesses, ['claude', 'codex', 'cursor']);
  assert.deepEqual(plan.actions.map((a) => a.name), ['argsec', 'context7', 'github', 'codexhttp', 'pg', 'cursoronly']);
  const by = Object.fromEntries(plan.actions.map((a) => [a.name, a]));
  assert.equal(by.context7.harness, 'claude');
  assert.equal(by.context7.kind, 'skip-exists');
  assert.equal(by.context7.file, path.join(r.paths.mcpDir, 'context7.json'));
  assert.deepEqual(by.context7.definition, EXPECTED_C7);
  assert.deepEqual(by.context7.warnings, [{ code: 'needs-local-env', key: 'ORPHAN_KEY' }]);
  assert.equal(by.context7.payload.description, 'Context7 docs', 'mevcut hub metadata güncellemede korunur');
  assert.equal(by.github.kind, 'create');
  assert.deepEqual(by.github.definition, EXPECTED_GITHUB);
  assert.equal(by.github.payload.description, 'GitHub MCP', 'kaynak girdideki description taşınır');
  assert.deepEqual(by.github.warnings, []);
  assert.deepEqual(by.argsec.definition, {
    command: 'node', args: ['server.js', '--api-key=${API_KEY}', '${TOKEN}', 'https://h/x?sig=${TOKEN}'],
  });
  assert.equal(by.codexhttp.harness, 'codex');
  assert.deepEqual(by.codexhttp.definition, { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } });
  assert.equal(by.pg.harness, 'codex');
  assert.equal(by.pg.kind, 'unchanged');
  assert.equal(by.pg.file, path.join(r.paths.mcpDir, 'pg.json'));
  assert.deepEqual(by.pg.definition, { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}', LOG_LEVEL: 'debug' } });
  assert.deepEqual(by.pg.warnings, [{ code: 'needs-local-env', key: 'DATABASE_URL' }]);
  assert.equal(by.cursoronly.harness, 'cursor');
  assert.equal(by.cursoronly.kind, 'create');
  assert.deepEqual(by.cursoronly.warnings, [{ code: 'dropped-field', key: 'isEnabled' }]);
  const sk = Object.fromEntries(plan.skipped.map((s) => [`${s.harness}:${s.name}`, s]));
  assert.deepEqual(Object.keys(sk).sort(), ['claude:Bad Name', 'claude:broken', 'claude:tokarg', 'cursor:context7']);
  assert.equal(sk['claude:Bad Name'].reason, 'invalid-name');
  assert.equal(sk['claude:broken'].reason, 'skip-unportable');
  assert.equal(sk['claude:broken'].detail, 'invalid-url');
  assert.equal(sk['claude:tokarg'].reason, 'skip-unportable');
  assert.equal(sk['claude:tokarg'].detail, 'token-like-arg');
  assert.equal(sk['cursor:context7'].reason, 'duplicate');
  assert.equal(sk['cursor:context7'].first, 'claude');
  assert.deepEqual(plan.needsLocalEnv, ['DATABASE_URL', 'ORPHAN_KEY']);
  // tanımlarda yalnız SERVER_FIELDS
  for (const a of plan.actions) assert.deepEqual(Object.keys(a.definition).filter((k) => !['command', 'args', 'env', 'url', 'type', 'headers'].includes(k)), []);

  // overwrite: farklı mevcut dosya → update; aynı → unchanged
  const ow = planMcpExport({ resolved: r, env: ENV, overwrite: true });
  const owBy = Object.fromEntries(ow.actions.map((a) => [a.name, a]));
  assert.equal(owBy.context7.kind, 'update');
  assert.equal(owBy.pg.kind, 'unchanged');
  assert.equal(owBy.github.kind, 'create');

  // --harness filtresi: yalnız cursor (yinelenme yok, context7 artık cursor'dan)
  const cur = planMcpExport({ resolved: r, env: ENV, harnessIds: 'cursor' });
  assert.deepEqual(cur.harnesses, ['cursor']);
  assert.deepEqual(cur.actions.map((a) => a.name), ['context7', 'cursoronly']);
  assert.equal(cur.actions[0].harness, 'cursor');
  assert.deepEqual(cur.skipped, []);
  // bilinmeyen harness
  assert.deepEqual(planMcpExport({ resolved: r, env: ENV, harnessIds: 'nope,claude' }), { ok: false, error: 'unknown-harness', id: 'nope' });
  assert.deepEqual(planMcpExport({ resolved: r, env: ENV, harnessIds: '' }), { ok: false, error: 'unknown-harness', id: '' });
  // bozuk config'ler atlanır (ayrıntı/secret taşınmaz)
  write(path.join(r.paths.home, '.cursor', 'mcp.json'), '{ bozuk');
  write(path.join(r.paths.home, '.codex', 'config.toml'), '[mcp_servers.pg\ncommand = "x"\nenv = { API_KEY = "' + S.apiKey + '" }\n');
  const bad = planMcpExport({ resolved: r, env: ENV });
  assert.ok(bad.skipped.some((s) => s.harness === 'cursor' && s.name === null && s.reason === 'invalid-config'));
  assert.ok(bad.skipped.some((s) => s.harness === 'codex' && s.name === null && s.reason === 'invalid-config'));
  assert.deepEqual(bad.actions.map((a) => a.name), ['argsec', 'context7', 'github']);
  assertNoSentinel(JSON.stringify(bad));
});

test('hedef symlink ise atlanır ve dokunulmaz', (t) => {
  const r = mkHome({ claude: { mcpServers: { github: CLAUDE.mcpServers.github } }, cursor: null, codex: null });
  const outside = path.join(r.paths.home, 'outside.json');
  writeJson(outside, { x: 1 });
  try {
    fs.symlinkSync(outside, path.join(r.paths.mcpDir, 'github.json'), 'file');
  } catch (e) {
    return t.skip(`symlink oluşturulamadı: ${e.code}`);
  }
  const plan = planMcpExport({ resolved: r, env: ENV });
  assert.equal(plan.actions.length, 0);
  assert.deepEqual(plan.skipped.map((s) => s.reason), ['symlink-target']);
  assert.deepEqual(readJson(outside), { x: 1 });
});

test('önizleme (varsayılan) hiçbir şey yazmaz; insan ve JSON çıktısı', () => {
  const r = fullHome();
  const out = capture();
  const code = cmdMcpExport({ resolved: r, env: ENV, log: out.log, err: out.err });
  assert.equal(code, 0);
  const text = out.lines.join('\n');
  assert.match(text, /MCP export — 10 server\(s\) found in 3 harness\(es\):/);
  assert.match(text, /\+ github \[claude\] → /);
  assert.match(text, /~ context7|! context7 \[claude\]/);
  assert.match(text, /= pg \[codex\]/);
  assert.match(text, /- context7 \[cursor\] skipped: already exported from harness "claude"/);
  assert.match(text, /- Bad Name \[claude\] skipped: "Bad Name" is not a valid hub MCP name/);
  assert.match(text, /- broken \[claude\] skipped: .*the URL cannot be parsed/);
  assert.match(text, /- tokarg \[claude\] skipped: .*argument "1" looks like a token/);
  assert.match(text, /set ORPHAN_KEY on every machine/);
  assert.match(text, /Local env every machine must set: DATABASE_URL, ORPHAN_KEY/);
  assert.match(text, /field "isEnabled" is not part of a hub definition and was dropped/);
  assert.match(text, /Preview only — nothing was written\. Apply with: wisehub mcp export --apply/);
  assertNoSentinel(text);
  assert.deepEqual(fs.readdirSync(r.paths.mcpDir).sort(), ['context7.json', 'pg.json']);
  assert.equal(fs.existsSync(r.paths.backupDir), false);
  // JSON sözleşmesi
  const js = capture();
  assert.equal(cmdMcpExport({ resolved: r, env: ENV, json: true, log: js.log, err: js.err }), 0);
  const payload = JSON.parse(js.lines.join('\n'));
  assert.equal(payload.applied, false);
  assert.equal(payload.mcpDir, r.paths.mcpDir);
  assert.deepEqual(payload.actions.map((a) => a.kind), ['create', 'skip-exists', 'create', 'create', 'unchanged', 'create']);
  assert.deepEqual(payload.actions[1].warnings, [{ code: 'needs-local-env', key: 'ORPHAN_KEY' }]);
  assert.deepEqual(payload.actions[2].definition, EXPECTED_GITHUB);
  assert.equal(payload.skipped.length, 4);
  assert.deepEqual(payload.needsLocalEnv, ['DATABASE_URL', 'ORPHAN_KEY']);
  assert.equal(payload.written, undefined);
  assertNoSentinel(js.lines.join('\n'));
  // Türkçe
  const tr = capture();
  assert.equal(cmdMcpExport({ resolved: fullHome({ lang: 'tr' }), env: ENV, log: tr.log, err: tr.err }), 0);
  assert.match(tr.lines.join('\n'), /Yalnızca önizleme — hiçbir şey yazılmadı/);
  assertNoSentinel(tr.lines.join('\n'));
  // hiçbir şey yok
  const empty = capture();
  assert.equal(cmdMcpExport({ resolved: mkHome({}), env: ENV, log: empty.log, err: empty.err }), 0);
  assert.deepEqual(empty.lines, ['No MCP servers found in the harness configs.']);
  // hata yolları: bilinmeyen harness, hub kökü yok → çıkış 1
  const e1 = capture();
  assert.equal(cmdMcpExport({ resolved: r, env: ENV, harnessIds: 'nope', log: e1.log, err: e1.err }), 1);
  assert.deepEqual(e1.lines, ['Unknown harness: nope']);
  const e2 = capture();
  const noHub = { ...r, paths: { ...r.paths, mcpDir: null } };
  assert.equal(cmdMcpExport({ resolved: noHub, env: ENV, log: e2.log, err: e2.err }), 1);
  assert.match(e2.lines.join('\n'), /Hub root is not configured/);
});

test('apply: yazar + yedekler + tek günlük kaydı; JSON sözleşmesi', () => {
  const r = fullHome();
  const before = readJson(path.join(r.paths.mcpDir, 'context7.json'));
  const out = capture();
  const code = cmdMcpExport({
    resolved: r, env: ENV, apply: true, overwrite: true, log: out.log, err: out.err, now: new Date('2026-12-27T10:00:00Z'),
  });
  assert.equal(code, 0);
  const text = out.lines.join('\n');
  for (const n of ['argsec', 'github', 'codexhttp', 'cursoronly']) {
    assert.ok(fs.existsSync(path.join(r.paths.mcpDir, `${n}.json`)), n);
  }
  assert.deepEqual(readJson(path.join(r.paths.mcpDir, 'github.json')), { ...EXPECTED_GITHUB, description: 'GitHub MCP' });
  const c7 = readJson(path.join(r.paths.mcpDir, 'context7.json'));
  assert.deepEqual(c7, { ...EXPECTED_C7, description: 'Context7 docs' });
  assert.deepEqual(readJson(path.join(r.paths.mcpDir, 'pg.json')), PG_DEF, 'unchanged dosyasına dokunulmaz');
  // yedek: ezmeyen, segments ['mcp', fileName]
  const backup = path.join(r.paths.backupDir, 'mcp', 'context7.json');
  assert.ok(fs.existsSync(backup));
  assert.deepEqual(readJson(backup), before);
  assert.deepEqual(fs.readdirSync(path.join(r.paths.backupDir, 'mcp')), ['context7.json']);
  // günlük: tek kayıt
  const j = readJournal({ backupDir: r.paths.backupDir });
  assert.equal(j.entries.length, 1);
  const rec = j.entries[0];
  assert.equal(rec.command, 'mcp export');
  assert.equal(rec.count, 5);
  assert.deepEqual(rec.entries, [{ original: path.join(r.paths.mcpDir, 'context7.json'), backup }]);
  assert.deepEqual(rec.created.sort(), ['argsec', 'codexhttp', 'cursoronly', 'github'].map((n) => path.join(r.paths.mcpDir, `${n}.json`)).sort());
  assert.match(text, /Exported 5 definition\(s\) to .* \(created 4, updated 1, failed 0\)\. Backup: /);
  assert.match(text, /✓ context7 \[claude\] → .*\(update\)/);
  assertNoSentinel(text);
  // --overwrite olmadan apply: skip-exists kalır, diğerleri yazılır
  const r2 = fullHome();
  const out2 = capture();
  assert.equal(cmdMcpExport({ resolved: r2, env: ENV, apply: true, log: out2.log, err: out2.err }), 0);
  assert.equal(fs.existsSync(path.join(r2.paths.backupDir, 'mcp', 'context7.json')), false);
  assert.match(out2.lines.join('\n'), /created 4, updated 0, failed 0/);
  // JSON
  const r3 = fullHome();
  const out3 = capture();
  assert.equal(cmdMcpExport({ resolved: r3, env: ENV, apply: true, overwrite: true, json: true, log: out3.log, err: out3.err }), 0);
  const payload = JSON.parse(out3.lines.join('\n'));
  assert.equal(payload.applied, true);
  assert.equal(payload.written.length, 5);
  assert.deepEqual(payload.written.map((w) => w.kind).sort(), ['create', 'create', 'create', 'create', 'update']);
  assert.ok(payload.written.find((w) => w.name === 'context7').backup.endsWith(path.join('mcp', 'context7.json')));
  assert.deepEqual(payload.failed, []);
  assert.equal(payload.backupDir, r3.paths.backupDir);
  assert.match(payload.journal.id, /^[0-9a-f]{12}$/);
  assertNoSentinel(out3.lines.join('\n'));
});

test('apply başarısız: hedef yazılamaz → çıkış 1, hata kodu (mesaj değil), gizli değer yok', () => {
  const r = fullHome();
  fs.rmSync(r.paths.mcpDir, { recursive: true, force: true });
  fs.writeFileSync(r.paths.mcpDir, 'not a dir');
  const out = capture();
  const code = cmdMcpExport({ resolved: r, env: ENV, apply: true, overwrite: true, log: out.log, err: out.err });
  assert.equal(code, 1);
  const text = out.lines.join('\n');
  assert.match(text, /✗ github → .*: EUNSAFE/);
  assert.match(text, /failed 6\)/);
  assert.equal(fs.readFileSync(r.paths.mcpDir, 'utf8'), 'not a dir');
  assert.equal(fs.existsSync(r.paths.backupDir), false);
  assertNoSentinel(text);
  const js = capture();
  assert.equal(cmdMcpExport({ resolved: r, env: ENV, apply: true, json: true, log: js.log, err: js.err }), 1);
  const payload = JSON.parse(js.lines.join('\n'));
  assert.equal(payload.failed.length, 6);
  assert.deepEqual(payload.written, []);
  assert.equal(payload.journal.ok, false);
  assertNoSentinel(js.lines.join('\n'));
});

test('SIZINTI TESTİ: sentinel gizli değerler hiçbir dosyada/JSON/insan çıktısı/hata mesajında görünmez', () => {
  const r = fullHome();
  const texts = [];
  const log = (s) => texts.push(String(s));
  const err = (s) => texts.push(String(s));
  texts.push(JSON.stringify(planMcpExport({ resolved: r, env: ENV })));
  texts.push(JSON.stringify(planMcpExport({ resolved: r, env: ENV, harnessIds: 'claude,codex' })));
  texts.push(JSON.stringify(placeholderizeUrl(`https://${S.apiKey}:${S.password}@h/x?token=${S.token}&sig=${S.other}`, { env: ENV, name: 'x' })));
  cmdMcpExport({ resolved: r, env: ENV, log, err });
  cmdMcpExport({ resolved: r, env: ENV, json: true, log, err });
  cmdMcpExport({ resolved: fullHome({ lang: 'tr' }), env: ENV, log, err });
  cmdMcpExport({ resolved: r, env: ENV, harnessIds: 'nope', log, err });
  cmdMcpExport({ resolved: { ...r, paths: { ...r.paths, mcpDir: null } }, env: ENV, log, err });
  cmdMcpExport({ resolved: r, env: ENV, apply: true, overwrite: true, log, err });
  cmdMcpExport({ resolved: r, env: ENV, apply: true, overwrite: true, json: true, log, err });
  for (const f of listFiles(path.join(r.paths.home, 'hub'))) texts.push(fs.readFileSync(f, 'utf8'));
  for (const f of listFiles(r.paths.backupDir)) texts.push(fs.readFileSync(f, 'utf8'));
  fs.rmSync(r.paths.mcpDir, { recursive: true, force: true });
  fs.writeFileSync(r.paths.mcpDir, 'x');
  cmdMcpExport({ resolved: r, env: ENV, apply: true, log, err });
  const everything = texts.join('\n');
  for (const s of SENTINELS) assert.ok(!everything.includes(s), `sentinel sızdı: ${s.slice(0, 14)}…`);
  // yer tutucular gerçekten yazıldı
  for (const ph of ['${API_KEY}', '${TOKEN}', '${PASSWORD}', '${ORPHAN_KEY}', '${DATABASE_URL}']) {
    assert.ok(everything.includes(ph), `yer tutucu yok: ${ph}`);
  }
});
