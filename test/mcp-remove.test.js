'use strict';
const { test, after } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { resolveConfig } = require('../wisehub.js');
const { planMcpRemove, applyMcpRemove, cmdMcpRemove } = require('../src/mcp-remove.js');
const { readJournal } = require('../src/safe-write.js');
const { t } = require('../src/messages.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const cleanupDirs = [];
after(() => {
  for (const d of cleanupDirs) {
    try { rmTree(d); } catch { /* ignore */ }
  }
});
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2) + '\n'); }

// Hub tanımı `pg`: { command: 'npx', args: ['-y','@pgbot/cli','mcp'], env: { DATABASE_URL: '${DATABASE_URL}' } }
function mkHome({ claudeConfig = null, codexText = null, def = null, homeDirs = ['.claude'] } = {}) {
  const home = mkdtemp(path.join(os.tmpdir(), 'wsh-mcprm-'));
  cleanupDirs.push(home);
  for (const d of homeDirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company }, lang: 'en' });
  writeJson(path.join(company, 'mcp', 'pg.json'), def || {
    command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' }, description: 'Postgres MCP',
  });
  if (claudeConfig !== null) writeJson(path.join(home, '.claude.json'), claudeConfig);
  if (codexText !== null) write(path.join(home, '.codex', 'config.toml'), codexText);
  return resolveConfig({ homeDir: home });
}

const INSTALLED = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: 'postgres://x' } };
const INSTALLED_TOML = `model = "gpt"\n\n[mcp_servers.pg]\ncommand = "npx"\nargs = ["-y", "@pgbot/cli", "mcp"]\nenv = { DATABASE_URL = "postgres://x" }\n\n[mcp_servers.other]\ncommand = "other"\n`;
const ENV = { DATABASE_URL: 'postgres://x' };

test('planMcpRemove: hub tanımı yok/geçersiz ad → mcp-not-found; geçersiz tanım → mcp-invalid; bilinmeyen harness', () => {
  const r = mkHome({});
  assert.deepEqual(planMcpRemove({ resolved: r, name: 'nope', env: ENV }), { ok: false, error: 'mcp-not-found', name: 'nope' });
  assert.equal(planMcpRemove({ resolved: r, name: '../pg', env: ENV }).error, 'mcp-not-found');
  assert.equal(planMcpRemove({ resolved: r, name: 'PG', env: ENV }).error, 'mcp-not-found');
  const bad = mkHome({ def: { description: 'only meta' } });
  const invalid = planMcpRemove({ resolved: bad, name: 'pg', env: ENV });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, 'mcp-invalid');
  assert.ok(invalid.detail);
  const unknown = planMcpRemove({ resolved: r, name: 'pg', env: ENV, harnessIds: 'nope,claude' });
  assert.deepEqual(unknown, { ok: false, error: 'unknown-harness', id: 'nope' });
});

test('planMcpRemove: remove (JSON+TOML) / skip-modified / absent / invalid-config / symlink / env eksik', () => {
  const r = mkHome({
    homeDirs: ['.claude', '.codex', '.cursor'],
    claudeConfig: { mcpServers: { pg: { ...INSTALLED }, mod: { ...INSTALLED, args: ['custom'] } } },
    codexText: INSTALLED_TOML,
  });
  const plan = planMcpRemove({ resolved: r, name: 'pg', env: ENV });
  assert.equal(plan.ok, true);
  assert.equal(plan.transport, 'stdio');
  const by = Object.fromEntries(plan.actions.map((a) => [a.harness, a]));
  assert.equal(by.claude.action, 'remove');
  assert.equal(by.claude.format, 'json');
  assert.equal(by.claude.file, path.join(r.paths.home, '.claude.json'));
  assert.equal(by.codex.action, 'remove');
  assert.equal(by.codex.format, 'toml');
  assert.equal(by.cursor.action, 'absent');
  // Cursor'a kurulu ama değiştirilmiş girdi: skip-modified
  writeJson(path.join(r.paths.home, '.cursor', 'mcp.json'), { mcpServers: { pg: { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp', '--extra'], env: { DATABASE_URL: 'postgres://x' } } } });
  const plan2 = planMcpRemove({ resolved: r, name: 'pg', env: ENV });
  const by2 = Object.fromEntries(plan2.actions.map((a) => [a.harness, a]));
  assert.equal(by2.cursor.action, 'skip-modified');
  assert.equal(by2.cursor.keys, 'args');
  // Bozuk config dokunulmaz, symlink atlanır
  write(path.join(r.paths.home, '.cursor', 'mcp.json'), '{ bozuk');
  const outside = path.join(r.paths.home, 'outside.json');
  writeJson(outside, { mcpServers: { pg: { ...INSTALLED } } });
  fs.rmSync(path.join(r.paths.home, '.claude.json'));
  fs.symlinkSync(outside, path.join(r.paths.home, '.claude.json'), 'file');
  const plan3 = planMcpRemove({ resolved: r, name: 'pg', env: ENV });
  const by3 = Object.fromEntries(plan3.actions.map((a) => [a.harness, a]));
  assert.equal(by3.cursor.action, 'invalid-config');
  assert.equal(by3.claude.action, 'skip-link');
  assert.equal(by3.codex.action, 'remove');
  // Env eksikse karşılaştırılamaz
  const plan4 = planMcpRemove({ resolved: r, name: 'pg', env: {} });
  const by4 = Object.fromEntries(plan4.actions.map((a) => [a.harness, a]));
  assert.equal(by4.codex.action, 'skip-env-missing');
  assert.deepEqual(by4.codex.vars, ['DATABASE_URL']);
  // --harness filtresi; desteklemeyen harness yalnız açıkça istenirse listelenir
  const only = planMcpRemove({ resolved: r, name: 'pg', env: ENV, harnessIds: 'codex,opencode' });
  assert.deepEqual(only.actions.map((a) => [a.harness, a.action]), [['codex', 'remove'], ['opencode', 'unsupported']]);
  assert.ok(!plan.actions.some((a) => a.harness === 'opencode' || a.harness === 'pi' || a.harness === 'copilot'));
});

test('applyMcpRemove: yedek + atomik yazma + tek günlük kaydı; bozuk config ve hub tanımı dokunulmaz', () => {
  const r = mkHome({ homeDirs: ['.claude', '.codex'], claudeConfig: { mcpServers: { pg: { ...INSTALLED }, keep: { url: 'https://k' } } }, codexText: INSTALLED_TOML });
  const claudeFile = path.join(r.paths.home, '.claude.json');
  const codexFile = path.join(r.paths.home, '.codex', 'config.toml');
  const before = fs.readFileSync(claudeFile, 'utf8');
  const plan = planMcpRemove({ resolved: r, name: 'pg', env: ENV });
  plan.actions = plan.actions.map((a) => ({ name: 'pg', ...a }));
  const now = new Date('2026-12-26T00:00:00Z');
  const res = applyMcpRemove(plan, { resolved: r, now });
  assert.equal(res.failed.length, 0);
  assert.equal(res.done.length, 2);
  assert.deepEqual(res.done.map((d) => d.harness), ['claude', 'codex']);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile, 'utf8')), { mcpServers: { keep: { url: 'https://k' } } });
  const toml = fs.readFileSync(codexFile, 'utf8');
  assert.ok(!toml.includes('[mcp_servers.pg]') && toml.includes('[mcp_servers.other]\ncommand = "other"') && toml.startsWith('model = "gpt"\n'), toml);
  // Yedekler: mcp/<harness>/<dosya>; orijinal içerik
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'mcp', 'claude', '.claude.json'), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'mcp', 'codex', 'config.toml'), 'utf8'), INSTALLED_TOML);
  // Günlük: tek kayıt, iki girdi, command 'mcp remove'
  const journal = readJournal({ backupDir: r.paths.backupDir });
  assert.equal(journal.entries.length, 1, JSON.stringify(journal.entries));
  assert.equal(journal.entries[0].command, 'mcp remove');
  assert.equal(journal.entries[0].mcp, 'pg');
  assert.deepEqual(journal.entries[0].entries.map((e) => e.original).sort(), [claudeFile, codexFile].sort());
  assert.equal(journal.entries[0].ts, '2026-12-26T00:00:00.000Z');
  // Hub tanımı korunur
  assert.ok(fs.existsSync(path.join(r.paths.home, 'company', 'mcp', 'pg.json')));
  // İkinci uygulama: artık absent → hiçbir şey yazılmaz
  const plan2 = planMcpRemove({ resolved: r, name: 'pg', env: ENV });
  assert.ok(plan2.actions.every((a) => a.action === 'absent'));
  const res2 = applyMcpRemove({ ...plan2, actions: plan2.actions.map((a) => ({ name: 'pg', ...a })) }, { resolved: r, now });
  assert.equal(res2.done.length, 0);
  assert.equal(res2.journal.ok, false);
});

test('cmdMcpRemove: önizleme yazmaz; --apply yazar; --json sözleşmesi; çıkış kodları; çıktıda secret yok', () => {
  const r = mkHome({ homeDirs: ['.claude', '.codex'], claudeConfig: { mcpServers: { pg: { ...INSTALLED } } }, codexText: INSTALLED_TOML });
  const claudeFile = path.join(r.paths.home, '.claude.json');
  const before = fs.readFileSync(claudeFile, 'utf8');
  const out = [];
  assert.equal(cmdMcpRemove({ name: 'pg', resolved: r, env: ENV, log: (...x) => out.push(x.join(' ')) }), 0);
  const text = out.join('\n');
  assert.ok(text.includes('✓ remove     pg from claude'), text);
  assert.ok(text.includes('✓ remove     pg from codex'), text);
  assert.ok(text.includes(t('en', 'mcp.remove.preview', { name: 'pg' })), text);
  assert.ok(text.includes(t('en', 'mcp.remove.hubKept', { file: path.join(r.paths.home, 'company', 'mcp', 'pg.json') })), text);
  assert.ok(!text.includes('postgres://x'), text);
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), before, 'önizleme yazmaz');
  assert.ok(!fs.existsSync(r.paths.backupDir));
  // --apply --json
  const j = [];
  assert.equal(cmdMcpRemove({ name: 'pg', resolved: r, env: ENV, apply: true, json: true, log: (...x) => j.push(x.join(' ')) }), 0);
  const parsed = JSON.parse(j.join('\n'));
  assert.equal(parsed.applied, true);
  assert.deepEqual(parsed.done.map((d) => [d.harness, d.outcome]), [['claude', 'removed'], ['codex', 'removed']]);
  assert.ok(parsed.done.every((d) => typeof d.backup === 'string'));
  assert.deepEqual(parsed.failed, []);
  assert.equal(parsed.journal.id.length > 0, true);
  assert.equal(parsed.name, 'pg');
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile, 'utf8')), { mcpServers: {} });
  // İkinci kez: absent, exit 0, hiçbir şey yazılmaz
  const out2 = [];
  assert.equal(cmdMcpRemove({ name: 'pg', resolved: r, env: ENV, apply: true, log: (...x) => out2.push(x.join(' ')) }), 0);
  assert.ok(out2.join('\n').includes('- absent     pg in claude'), out2.join('\n'));
  assert.ok(out2.join('\n').includes(t('en', 'mcp.remove.applied', { removed: 0, failed: 0, skipped: 2, backupDir: r.paths.backupDir })), out2.join('\n'));
  // not found / unknown harness → err + exit 1
  const errs = [];
  assert.equal(cmdMcpRemove({ name: 'nope', resolved: r, env: ENV, log: () => {}, err: (...x) => errs.push(x.join(' ')) }), 1);
  assert.equal(cmdMcpRemove({ name: 'pg', harnessIds: 'zzz', resolved: r, env: ENV, log: () => {}, err: (...x) => errs.push(x.join(' ')) }), 1);
  assert.deepEqual(errs, [t('en', 'mcp.notFound', { name: 'nope' }), t('en', 'mcp.remove.error.unknownHarness', { id: 'zzz' })]);
});

test('cmdMcpRemove: bozuk config exit 1 ve dokunulmaz; skip-modified; removeHubDefinition hub dosyasını yedekleyip kaldırır', () => {
  const r = mkHome({ homeDirs: ['.claude', '.codex'], claudeConfig: { mcpServers: { pg: { ...INSTALLED, args: ['mine'] } } }, codexText: '[mcp_servers.pg]\ncommand = npx\n' });
  const broken = path.join(r.paths.home, '.codex', 'config.toml');
  const out = [];
  assert.equal(cmdMcpRemove({ name: 'pg', resolved: r, env: ENV, apply: true, log: (...x) => out.push(x.join(' ')) }), 1);
  const text = out.join('\n');
  assert.ok(text.includes('• skip       pg in claude: entry differs from the hub definition (args)'), text);
  assert.ok(text.includes('✗ invalid    codex:'), text);
  assert.ok(text.includes('(not touched)'), text);
  assert.equal(fs.readFileSync(broken, 'utf8'), '[mcp_servers.pg]\ncommand = npx\n');
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'mcp')), 'hiçbir config yedeklenmez/yazılmaz');
  // Hub tanımı açıkça istenirse
  const hubFile = path.join(r.paths.home, 'company', 'mcp', 'pg.json');
  const r2 = mkHome({});
  const out2 = [];
  assert.equal(cmdMcpRemove({ name: 'pg', resolved: r2, env: ENV, apply: true, removeHubDefinition: true, log: (...x) => out2.push(x.join(' ')) }), 0);
  assert.equal(fs.existsSync(hubFile), true);
  assert.equal(fs.existsSync(path.join(r2.paths.home, 'company', 'mcp', 'pg.json')), false);
  assert.ok(fs.existsSync(path.join(r2.paths.backupDir, 'hub', 'mcp', 'pg.json')));
  assert.ok(out2.join('\n').includes('✓ removed    hub definition'), out2.join('\n'));
  const plan = planMcpRemove({ resolved: r2, name: 'pg', env: ENV, removeHubDefinition: true });
  // Hub tanımı kaldırıldıktan sonra aynı ad planlanamaz
  assert.equal(plan.ok, false);
  assert.equal(plan.error, 'mcp-not-found');
});
