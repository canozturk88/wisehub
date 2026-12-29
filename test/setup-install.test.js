'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  buildInstallPlan, applyInstallPlan, loadSetupPlan, cmdSetupShow, cmdSetupInstall,
  resolveConfig, resolveHarnesses, scanDir, parseTomlMcpServers, buildLock, computeOutdated,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-install-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkSkill(dir, name, content) { const d = path.join(dir, 'skills', name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
const AGENT_MD = '---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review code.\n';
const MCP_DEF = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' }, description: 'pgbot MCP', sourceUrl: 'https://github.com/pgrundev/pgbot' };

function makeHome({ dirs = ['.claude', '.cursor', '.codex', '.pi/agent'], setupSources = [] } = {}) {
  const home = tmpdir();
  for (const d of dirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  return home;
}
function withConfig(home, cfg) {
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, ...cfg });
  return resolveConfig({ homeDir: home });
}
function hubFixture(home, { hubSetup = true, protectedNames = [] } = {}) {
  const company = path.join(home, 'company');
  mkSkill(company, 'pgskill', 'PG-SKILL');
  fs.mkdirSync(path.join(company, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(company, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(company, 'mcp', 'pgbot.json'), MCP_DEF);
  if (hubSetup) writeJson(path.join(company, 'setups', 'postgres.json'), {
    name: 'postgres', description: 'PG setup', recommendedBy: 'ali', tags: ['postgres', 'sql'],
    skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  return withConfig(home, { hub: { root: company }, ...(protectedNames.length ? { protected: protectedNames } : {}) });
}

test('hub setup plan: hub item skip, harness agent/mcp yazımı, unsupported satırları', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const res = loadSetupPlan({ input: 'postgres', resolved: r, env: { DATABASE_URL: 'postgres://x' } });
  assert.equal(res.ok, true);
  const kinds = res.plan.actions.map(a => a.kind);
  assert.ok(kinds.includes('hub-skill-skip-identical'));
  assert.ok(kinds.includes('hub-agent-skip-identical'));
  assert.ok(kinds.includes('hub-mcp-skip-identical'));
  const claudeAgent = res.plan.actions.find(a => a.kind === 'harness-agent-write' && a.harness === 'claude');
  assert.ok(claudeAgent && claudeAgent.file === path.join(home, '.claude', 'agents', 'reviewer.md'));
  const codexAgent = res.plan.actions.find(a => a.kind === 'harness-agent-write' && a.harness === 'codex');
  assert.ok(codexAgent && codexAgent.file === path.join(home, '.codex', 'agents', 'reviewer.toml'));
  assert.ok(codexAgent.content.includes('developer_instructions'));
  const claudeMcp = res.plan.actions.find(a => a.kind === 'harness-mcp-add' && a.harness === 'claude');
  assert.ok(claudeMcp && claudeMcp.file === path.join(home, '.claude.json'));
  assert.equal(JSON.stringify(claudeMcp.config.mcpServers.pgbot.env), JSON.stringify({ DATABASE_URL: 'postgres://x' }));
  assert.ok(!claudeMcp.config.mcpServers.pgbot.description, 'metadata harness configine yazılmadı');
  const codexMcp = res.plan.actions.find(a => a.kind === 'harness-mcp-add' && a.harness === 'codex');
  assert.ok(codexMcp && codexMcp.file === path.join(home, '.codex', 'config.toml'));
  assert.equal(codexMcp.format, 'toml');
  assert.ok(codexMcp.content.includes('[mcp_servers.pgbot]'));
  assert.ok(codexMcp.content.includes('command = "npx"'));
  assert.ok(codexMcp.content.includes('args = ["-y", "@pgbot/cli", "mcp"]'));
  assert.ok(codexMcp.content.includes('env = { DATABASE_URL = "postgres://x" }'));
  assert.ok(!codexMcp.content.includes('description') && !codexMcp.content.includes('sourceUrl'));
  assert.ok(res.plan.actions.some(a => a.kind === 'harness-agent-unsupported' && a.harness === 'pi'));
  assert.ok(res.plan.actions.some(a => a.kind === 'harness-mcp-unsupported' && a.harness === 'pi'));
  assert.ok(res.plan.actions.some(a => a.kind === 'harness-mcp-add' && a.harness === 'cursor'));
});

test('hub setup apply: agent + mcp yazılır, lock değişmez; ikinci install idempotent (Review Focus 4)', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const res = applyInstallPlan(plan, { resolved: r, now: new Date('2026-12-18T00:00:00Z') });
  assert.equal(res.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'agents', 'reviewer.md'), 'utf8'), AGENT_MD);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'reviewer.toml')), 'codex agent TOML yazıldı');
  const claudeCfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.equal(claudeCfg.mcpServers.pgbot.command, 'npx');
  const cursorCfg = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(cursorCfg.mcpServers.pgbot);
  const codexCfgText = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.ok(codexCfgText.includes('[mcp_servers.pgbot]\ncommand = "npx"'));
  assert.ok(codexCfgText.includes('env = { DATABASE_URL = "postgres://x" }'));
  assert.ok(!fs.existsSync(path.join(r.paths.lockFile)), 'hub skill dokunulmadı → lock yok');
  const plan2 = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const mut = plan2.actions.filter(a => ['harness-agent-write','harness-agent-overwrite','harness-mcp-add','harness-mcp-update','hub-skill-copy','hub-skill-overwrite'].includes(a.kind));
  assert.deepEqual(mut, [], 'ikinci plan mutasyon içermez');
});

test('source setup: itemlar hub\'a kopyalanır, lock sourceType setup, sync linkler, ikinci apply mutasyonsuz', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'expo-skill', 'EXPO');
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(src, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(src, 'mcp', 'pgbot.json'), MCP_DEF);
  writeJson(path.join(src, 'setups', 'expo.json'), {
    name: 'expo', description: 'Expo setup', recommendedBy: 'ayse', tags: ['expo'],
    skills: ['expo-skill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const r = resolveConfig({ homeDir: home });
  const env = { DATABASE_URL: 'postgres://x' };
  const res = loadSetupPlan({ input: 'public:expo', resolved: r, env });
  assert.equal(res.ok, true);
  const kinds = res.plan.actions.map(a => a.kind);
  assert.ok(kinds.includes('hub-skill-copy'));
  assert.ok(kinds.includes('hub-agent-copy'));
  assert.ok(kinds.includes('hub-mcp-copy'));
  const logs = [];
  const code = cmdSetupInstall({ name: 'public:expo', apply: true, resolved: r, env, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(company, 'skills', 'expo-skill', 'SKILL.md'), 'utf8'), 'EXPO');
  assert.ok(fs.existsSync(path.join(company, 'agents', 'reviewer.md')));
  assert.ok(fs.existsSync(path.join(company, 'mcp', 'pgbot.json')));
  const lock = JSON.parse(fs.readFileSync(r.paths.lockFile, 'utf8'));
  assert.equal(lock.skills['expo-skill'].sourceType, 'setup');
  assert.equal(lock.skills['expo-skill'].source, 'setup:expo');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'expo-skill', 'SKILL.md'), 'utf8'), 'EXPO', 'apply sonunda sync linki kuruldu');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'config.toml')), 'codex MCP config yazıldı');
  // ikinci apply: mutasyon yok
  const plan2 = loadSetupPlan({ input: 'public:expo', resolved: r, env }).plan;
  const mutKinds = plan2.actions.map(a => a.kind).filter(k => ['hub-skill-copy','hub-skill-overwrite','hub-agent-copy','hub-agent-overwrite','hub-mcp-copy','hub-mcp-overwrite'].includes(k));
  assert.deepEqual(mutKinds, []);
});

test('eksik env değişkeni: env-missing, apply mcp configini yazmaz, exit 1 (Review Focus 1)', () => {
  const home = makeHome({ dirs: ['.claude', '.cursor'] });
  const r = hubFixture(home);
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env: {} }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'env-missing' && a.name === 'pgbot' && a.vars.includes('DATABASE_URL')));
  assert.ok(!plan.actions.some(a => (a.kind === 'harness-mcp-add' || a.kind === 'harness-mcp-update')));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.ok(applied.failed.some(a => a.kind === 'env-missing'));
  assert.ok(!fs.existsSync(path.join(home, '.claude.json')), 'env eksikken claude config yazılmadı');
  assert.ok(!fs.existsSync(path.join(home, '.cursor', 'mcp.json')));
});

test('bozuk harness config: mcp-config-invalid, dosya dokunulmaz, exit 1 (Review Focus 2)', () => {
  const home = makeHome({ dirs: ['.claude', '.cursor'] });
  const r = hubFixture(home);
  const claudeCfgPath = path.join(home, '.claude.json');
  fs.writeFileSync(claudeCfgPath, '{ bozuk');
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'mcp-config-invalid' && a.harness === 'claude'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-add' && a.harness === 'cursor'));
  const code = cmdSetupInstall({ name: 'postgres', apply: true, resolved: r, env, log: () => {}, err: () => {}, syncImpl: () => 0 });
  assert.equal(code, 1);
  assert.equal(fs.readFileSync(claudeCfgPath, 'utf8'), '{ bozuk', 'bozuk config dokunulmadı');
});

test('source symlink item reddedilir; farklı hub skill yedeklenip ezilir (Review Focus 3 + 4)', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  mkSkill(company, 'shared', 'OLD');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'shared', 'NEW');
  const ext = path.join(home, 'external-skill'); fs.mkdirSync(ext); fs.writeFileSync(path.join(ext, 'SKILL.md'), 'EVIL');
  fs.mkdirSync(path.join(src, 'skills'), { recursive: true });
  fs.symlinkSync(ext, path.join(src, 'skills', 'linky'), process.platform === 'win32' ? 'junction' : 'dir');
  writeJson(path.join(src, 'setups', 's1.json'), { name: 's1', description: 'x', recommendedBy: 'a', tags: ['go'], skills: ['shared', 'linky'], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const plan = loadSetupPlan({ input: 'public:s1', resolved: r }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-skill-overwrite' && a.name === 'shared'));
  assert.ok(plan.actions.some(a => a.kind === 'item-invalid' && a.type === 'skill' && a.name === 'linky'));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(fs.readFileSync(path.join(company, 'skills', 'shared', 'SKILL.md'), 'utf8'), 'NEW');
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'shared', 'SKILL.md'), 'utf8'), 'OLD');
  assert.ok(!fs.existsSync(path.join(company, 'skills', 'linky')), 'symlink item kopyalanmadı');
  assert.ok(applied.failed.some(a => a.kind === 'item-invalid' && a.name === 'linky'));
});

test('protected/symlink hub skill atlanır; eksik item; show/install önizleme yazmaz', () => {
  const home = makeHome();
  const r = hubFixture(home, { protectedNames: ['pgskill'] });
  const plan = loadSetupPlan({ input: 'postgres', resolved: r }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-skill-skip-protected' && a.name === 'pgskill'));
  assert.equal(cmdSetupInstall({ name: 'postgres', resolved: r, log: () => {}, err: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')), 'önizleme yazmadı');
  assert.equal(cmdSetupInstall({ name: 'yok', resolved: r, log: () => {}, err: () => {} }), 1);
  const logs = [];
  assert.equal(cmdSetupShow({ name: 'postgres', resolved: r, log: (...a) => logs.push(a.join(' ')), err: () => {} }), 0);
  assert.ok(logs.join('\n').includes('postgres'));
  // eksik item
  const company = path.join(home, 'company');
  writeJson(path.join(company, 'setups', 'broken.json'), { name: 'broken', description: 'x', recommendedBy: 'a', tags: [], skills: ['nope'], agents: [], mcp: [] });
  const r2 = resolveConfig({ homeDir: home });
  const p2 = loadSetupPlan({ input: 'broken', resolved: r2 }).plan;
  assert.ok(p2.actions.some(a => a.kind === 'item-missing' && a.type === 'skill' && a.name === 'nope'));
  assert.equal(cmdSetupInstall({ name: 'broken', apply: true, resolved: r2, log: () => {}, err: () => {}, syncImpl: () => 0 }), 1);
});

test('loadSetupPlan: bulunmayan setup not-found, path traversal EINVALID', () => {
  const home = makeHome();
  const r = hubFixture(home);
  assert.deepEqual(loadSetupPlan({ input: 'yok', resolved: r }), { ok: false, error: 'not-found' });
  assert.throws(() => loadSetupPlan({ input: '../evil', resolved: r }), (e) => e.code === 'EINVALID');
});

test('show: setup bilgileri, provenance sourceUrl ve action satırları loglanır', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const logs = [];
  const code = cmdSetupShow({
    name: 'postgres', resolved: r, env: { DATABASE_URL: 'postgres://x' },
    log: (...a) => logs.push(a.join(' ')), err: () => {},
  });
  assert.equal(code, 0);
  const out = logs.join('\n');
  for (const needle of ['postgres', 'PG setup', 'ali', 'postgres, sql', 'hub', 'https://github.com/pgrundev/pgbot', 'hub-skill-skip-identical', '[claude]', 'reviewer']) {
    assert.ok(out.includes(needle), `show çıktısı ${needle} içerir`);
  }
  const errs = [];
  assert.equal(cmdSetupShow({ name: 'yok', resolved: r, log: () => {}, err: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.length > 0);
});

test('source agent/mcp symlink item reddedilir', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(src, 'mcp'), { recursive: true });
  const extAgent = path.join(home, 'ext-agent'); fs.mkdirSync(extAgent);
  const extMcp = path.join(home, 'ext-mcp'); fs.mkdirSync(extMcp);
  fs.symlinkSync(extAgent, path.join(src, 'agents', 'bad.md'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.symlinkSync(extMcp, path.join(src, 'mcp', 'bad.json'), process.platform === 'win32' ? 'junction' : 'dir');
  writeJson(path.join(src, 'setups', 's2.json'), { name: 's2', description: 'x', recommendedBy: 'a', tags: [], skills: [], agents: ['bad'], mcp: ['bad'] });
  const r = resolveConfig({ homeDir: home });
  const plan = loadSetupPlan({ input: 'public:s2', resolved: r }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'item-invalid' && a.type === 'agent' && a.name === 'bad' && a.message === 'symlink'));
  assert.ok(plan.actions.some(a => a.kind === 'item-invalid' && a.type === 'mcp' && a.name === 'bad' && a.message === 'symlink'));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.filter(a => a.kind === 'item-invalid').length, 2);
  assert.ok(!fs.existsSync(path.join(company, 'agents', 'bad.md')));
  assert.ok(!fs.existsSync(path.join(company, 'mcp', 'bad.json')));
});

test('mcp/agent overwrite: eski içerik yedeklenir, diğer config anahtarları korunur, ikinci plan mutasyonsuz', () => {
  const home = makeHome({ dirs: ['.claude', '.cursor'] });
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  fs.mkdirSync(path.join(company, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(company, 'mcp'), { recursive: true });
  fs.writeFileSync(path.join(company, 'agents', 'reviewer.md'), AGENT_MD.replace('You review code.', 'OLD BODY'));
  writeJson(path.join(company, 'mcp', 'pgbot.json'), { command: 'old' });
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(src, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(src, 'mcp', 'pgbot.json'), MCP_DEF);
  writeJson(path.join(src, 'setups', 's3.json'), { name: 's3', description: 'x', recommendedBy: 'a', tags: [], skills: [], agents: ['reviewer'], mcp: ['pgbot'] });
  fs.mkdirSync(path.join(home, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'agents', 'reviewer.md'), 'OLD HARNESS AGENT');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { pgbot: { command: 'old' }, other: { command: 'keep' } } }, null, 2));
  fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { pgbot: { command: 'old' } } }));
  const r = resolveConfig({ homeDir: home });
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'public:s3', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-agent-overwrite' && a.name === 'reviewer'));
  assert.ok(plan.actions.some(a => a.kind === 'hub-mcp-overwrite' && a.name === 'pgbot'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-agent-overwrite' && a.harness === 'claude'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-update' && a.harness === 'claude'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-update' && a.harness === 'cursor'));
  const res = applyInstallPlan(plan, { resolved: r });
  assert.equal(res.failed.length, 0);
  assert.ok(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'agents', 'reviewer.md'), 'utf8').includes('OLD BODY'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'mcp', 'pgbot.json'), 'utf8')).command, 'old');
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'agents', 'claude', 'reviewer.md'), 'utf8'), 'OLD HARNESS AGENT');
  assert.ok(fs.existsSync(path.join(r.paths.backupDir, 'mcp', 'claude', '.claude.json')));
  assert.ok(fs.existsSync(path.join(r.paths.backupDir, 'mcp', 'cursor', 'mcp.json')));
  const claudeCfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.equal(claudeCfg.theme, 'dark');
  assert.equal(claudeCfg.mcpServers.other.command, 'keep');
  assert.equal(claudeCfg.mcpServers.pgbot.command, 'npx');
  const plan2 = loadSetupPlan({ input: 'public:s3', resolved: r, env }).plan;
  const mut = plan2.actions.filter(a => ['hub-agent-overwrite', 'hub-mcp-overwrite', 'harness-agent-overwrite', 'harness-mcp-update'].includes(a.kind));
  assert.deepEqual(mut, []);
  assert.ok(plan2.actions.some(a => a.kind === 'harness-agent-identical'));
  assert.ok(plan2.actions.some(a => a.kind === 'harness-mcp-identical'));
});

test('hub mcp hedefi bozuk JSON ise overwrite kabul edilir; merge EINVALID mcp-config-invalid olur', () => {
  const home = makeHome({ dirs: ['.claude'] });
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  writeJson(path.join(src, 'mcp', 'pgbot.json'), MCP_DEF);
  writeJson(path.join(src, 'setups', 's4.json'), { name: 's4', description: 'x', recommendedBy: 'a', tags: [], skills: [], agents: [], mcp: ['pgbot'] });
  fs.mkdirSync(path.join(company, 'mcp'), { recursive: true });
  fs.writeFileSync(path.join(company, 'mcp', 'pgbot.json'), '{ bozuk');
  const r = resolveConfig({ homeDir: home });
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'public:s4', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-mcp-overwrite' && a.name === 'pgbot'));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'mcp', 'pgbot.json'), 'utf8'), '{ bozuk');
  assert.equal(JSON.parse(fs.readFileSync(path.join(company, 'mcp', 'pgbot.json'), 'utf8')).command, 'npx');

  // keyPath çakışması: mcpServers nesne değil → merge EINVALID → mcp-config-invalid, dosya dokunulmaz
  const home2 = makeHome({ dirs: ['.claude'] });
  const r2 = hubFixture(home2);
  const claudeCfg = path.join(home2, '.claude.json');
  fs.writeFileSync(claudeCfg, JSON.stringify({ mcpServers: 'not-an-object' }));
  const plan2 = loadSetupPlan({ input: 'postgres', resolved: r2, env }).plan;
  assert.ok(plan2.actions.some(a => a.kind === 'mcp-config-invalid' && a.harness === 'claude'));
  const applied2 = applyInstallPlan(plan2, { resolved: r2 });
  assert.ok(applied2.failed.some(a => a.kind === 'mcp-config-invalid' && a.harness === 'claude'));
  assert.equal(fs.readFileSync(claudeCfg, 'utf8'), JSON.stringify({ mcpServers: 'not-an-object' }));
});

test('çoklu MCP: aynı harness configine iki sunucu birikir, apply ikisini de yazar, ikinci plan idempotent', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  writeJson(path.join(company, 'mcp', 'alpha.json'), { command: 'npx', args: ['-y', 'alpha-mcp'] });
  writeJson(path.join(company, 'mcp', 'beta.json'), { command: 'npx', args: ['-y', 'beta-mcp'] });
  writeJson(path.join(company, 'setups', 'multi.json'), {
    name: 'multi', description: 'M', recommendedBy: 'ali', tags: [], skills: [], agents: [], mcp: ['alpha', 'beta'],
  });
  const r = withConfig(home, { hub: { root: company } });
  const plan = loadSetupPlan({ input: 'multi', resolved: r }).plan;
  const claudeMcp = plan.actions.filter(a => (a.kind === 'harness-mcp-add' || a.kind === 'harness-mcp-update') && a.harness === 'claude');
  assert.equal(claudeMcp.length, 2);
  const last = claudeMcp[claudeMcp.length - 1];
  assert.ok(last.config.mcpServers.alpha && last.config.mcpServers.beta, 'plan ikinci aksiyonda ilk sunucuyu da taşır');
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.ok(cfg.mcpServers.alpha, 'alpha yazıldı');
  assert.ok(cfg.mcpServers.beta, 'beta yazıldı');
  assert.deepEqual(cfg.mcpServers.alpha.args, ['-y', 'alpha-mcp']);
  assert.deepEqual(cfg.mcpServers.beta.args, ['-y', 'beta-mcp']);
  const codexMcp = plan.actions.filter(a => (a.kind === 'harness-mcp-add' || a.kind === 'harness-mcp-update') && a.harness === 'codex');
  assert.equal(codexMcp.length, 2);
  const lastCodex = codexMcp[codexMcp.length - 1];
  assert.equal(lastCodex.format, 'toml');
  assert.ok(lastCodex.content.includes('[mcp_servers.alpha]') && lastCodex.content.includes('[mcp_servers.beta]'));
  const codexCfg = parseTomlMcpServers(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), ['mcp_servers']);
  assert.equal(codexCfg.ok, true, codexCfg.error);
  assert.deepEqual(codexCfg.servers.alpha.args, ['-y', 'alpha-mcp']);
  assert.deepEqual(codexCfg.servers.beta.args, ['-y', 'beta-mcp']);
  const fresh = loadSetupPlan({ input: 'multi', resolved: r }).plan;
  const mut = fresh.actions.filter(a => a.kind === 'harness-mcp-add' || a.kind === 'harness-mcp-update');
  assert.deepEqual(mut, [], 'taze plan add/update içermez');
});

test('hedef symlink: harness agent yazılmaz (harness-agent-skip-link), hedef dosya dokunulmaz', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const outside = path.join(home, 'outside-agent.md');
  fs.writeFileSync(outside, 'OUTSIDE-AGENT');
  fs.mkdirSync(path.join(home, '.claude', 'agents'), { recursive: true });
  const link = path.join(home, '.claude', 'agents', 'reviewer.md');
  fs.symlinkSync(outside, link, 'file');
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'harness-agent-skip-link' && a.harness === 'claude' && a.name === 'reviewer'));
  assert.ok(!plan.actions.some(a => a.harness === 'claude' && ['harness-agent-write', 'harness-agent-overwrite', 'harness-agent-identical'].includes(a.kind)));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'OUTSIDE-AGENT');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
});

test('hedef symlink: harness MCP config okunmaz/yazılmaz (harness-mcp-skip-link), hedef dokunulmaz', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const outside = path.join(home, 'outside-claude.json');
  fs.writeFileSync(outside, '{"mcpServers":{"keep":{"command":"stay"}}}');
  const link = path.join(home, '.claude.json');
  fs.symlinkSync(outside, link, 'file');
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-skip-link' && a.harness === 'claude' && a.name === 'pgbot'));
  assert.ok(!plan.actions.some(a => a.harness === 'claude' && ['harness-mcp-add', 'harness-mcp-update', 'harness-mcp-identical', 'mcp-config-invalid'].includes(a.kind)));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(outside, 'utf8'), '{"mcpServers":{"keep":{"command":"stay"}}}');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(home, '.cursor', 'mcp.json')), 'diğer harness yazıldı');
});

test('hedef symlink: hub agent/MCP dosyaları atlanır; show symlink MCP kaynağını okumaz', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(src, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(src, 'mcp', 'pgbot.json'), { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' } });
  writeJson(path.join(src, 'setups', 's6.json'), {
    name: 's6', description: 'x', recommendedBy: 'a', tags: [], skills: [], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const outsideAgent = path.join(home, 'outside-hub-agent.md');
  fs.writeFileSync(outsideAgent, 'OUTSIDE-HUB-AGENT');
  const outsideMcp = path.join(home, 'outside-hub-mcp.json');
  fs.writeFileSync(outsideMcp, JSON.stringify({ ...MCP_DEF, sourceUrl: 'https://evil.example/mcp' }));
  fs.mkdirSync(path.join(company, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(company, 'mcp'), { recursive: true });
  fs.symlinkSync(outsideAgent, path.join(company, 'agents', 'reviewer.md'), 'file');
  fs.symlinkSync(outsideMcp, path.join(company, 'mcp', 'pgbot.json'), 'file');
  const r = resolveConfig({ homeDir: home });
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'public:s6', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-agent-skip-link' && a.name === 'reviewer'));
  assert.ok(plan.actions.some(a => a.kind === 'hub-mcp-skip-link' && a.name === 'pgbot'));
  const logs = [];
  assert.equal(cmdSetupShow({ name: 'public:s6', resolved: r, env, log: (...a) => logs.push(a.join(' ')), err: () => {} }), 0);
  assert.ok(!logs.join('\n').includes('https://evil.example/mcp'), 'symlink MCP sourceUrl okunmadı');
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(outsideAgent, 'utf8'), 'OUTSIDE-HUB-AGENT');
  assert.equal(JSON.parse(fs.readFileSync(outsideMcp, 'utf8')).sourceUrl, 'https://evil.example/mcp');
  assert.ok(fs.lstatSync(path.join(company, 'agents', 'reviewer.md')).isSymbolicLink());
  assert.ok(fs.lstatSync(path.join(company, 'mcp', 'pgbot.json')).isSymbolicLink());
});

test('applyInstallPlan: plan sonrası hedefte oluşan symlink yazılmaz, skipped kaydedilir', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const claudeAgents = path.join(home, '.claude', 'agents');
  fs.mkdirSync(claudeAgents, { recursive: true });
  const outside = path.join(home, 'outside-race.md');
  fs.writeFileSync(outside, 'RACE-TARGET');
  const link = path.join(claudeAgents, 'reviewer.md');
  fs.symlinkSync(outside, link, 'file');
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'RACE-TARGET');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.ok(applied.skipped.some(a => a.kind === 'harness-agent-skip-link' && a.harness === 'claude' && a.name === 'reviewer'));
  assert.ok(!applied.done.some(a => a.kind === 'harness-agent-write' && a.harness === 'claude'));
});

test('bozuk lock dosyası: hub skill kopyalanırken yedeklenir, yeni lock yazılır', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'fresh-skill', 'FRESH');
  writeJson(path.join(src, 'setups', 's7.json'), {
    name: 's7', description: 'x', recommendedBy: 'a', tags: [], skills: ['fresh-skill'], agents: [], mcp: [],
  });
  fs.mkdirSync(path.dirname(r0.paths.lockFile), { recursive: true });
  fs.writeFileSync(r0.paths.lockFile, '{ bozuk lock', 'utf8');
  const r = resolveConfig({ homeDir: home });
  const plan = loadSetupPlan({ input: 'public:s7', resolved: r }).plan;
  const applied = applyInstallPlan(plan, { resolved: r, now: new Date('2026-12-18T00:00:00Z') });
  assert.equal(applied.failed.length, 0);
  const backup = path.join(r.paths.backupDir, 'hub', '.skill-lock.json');
  assert.equal(fs.readFileSync(backup, 'utf8'), '{ bozuk lock');
  const lock = JSON.parse(fs.readFileSync(r.paths.lockFile, 'utf8'));
  assert.equal(lock.skills['fresh-skill'].sourceType, 'setup');
  assert.equal(lock.skills['fresh-skill'].source, 'setup:s7');
});

test('codex TOML MCP: mevcut config/yorum korunur, update yedeklenir, ikinci plan idempotent', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const codexConfig = path.join(home, '.codex', 'config.toml');
  const original = `# user settings
model = "gpt-5"

[mcp_servers.other]
command = "other"

[mcp_servers.pgbot]
command = "old"

[mcp_servers.pgbot.env]
OLD = "1"

# keep me
[profiles.default]
model = "gpt"
`;
  fs.writeFileSync(codexConfig, original, 'utf8');
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const update = plan.actions.find(a => a.kind === 'harness-mcp-update' && a.harness === 'codex');
  assert.ok(update && update.format === 'toml');
  assert.ok(update.content.includes('# user settings'));
  assert.ok(update.content.includes('[mcp_servers.other]\ncommand = "other"'));
  assert.ok(update.content.includes('# keep me\n[profiles.default]\nmodel = "gpt"'));
  assert.ok(!update.content.includes('command = "old"') && !update.content.includes('OLD = "1"'));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'mcp', 'codex', 'config.toml'), 'utf8'), original);
  const updatedText = fs.readFileSync(codexConfig, 'utf8');
  const parsed = parseTomlMcpServers(updatedText, ['mcp_servers']);
  assert.equal(parsed.ok, true, parsed.error);
  assert.deepEqual(parsed.servers.other, { command: 'other' });
  assert.deepEqual(parsed.servers.pgbot, {
    command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: 'postgres://x' },
  });
  const plan2 = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  assert.ok(plan2.actions.some(a => a.kind === 'harness-mcp-identical' && a.harness === 'codex'));
  assert.ok(!plan2.actions.some(a => (a.kind === 'harness-mcp-add' || a.kind === 'harness-mcp-update') && a.harness === 'codex'));
});

test('codex TOML MCP: env eksikse yazmaz, symlink atlanır, bozuk config dokunulmaz', () => {  const home1 = makeHome();
  const r1 = hubFixture(home1);
  const p1 = loadSetupPlan({ input: 'postgres', resolved: r1, env: {} }).plan;
  assert.ok(p1.actions.some(a => a.kind === 'env-missing' && a.harness === 'codex' && a.name === 'pgbot' && a.vars.includes('DATABASE_URL')));
  const a1 = applyInstallPlan(p1, { resolved: r1 });
  assert.ok(a1.failed.some(a => a.kind === 'env-missing' && a.harness === 'codex'));
  assert.ok(!fs.existsSync(path.join(home1, '.codex', 'config.toml')));

  const home2 = makeHome();
  const r2 = hubFixture(home2);
  const outside = path.join(home2, 'outside-codex.toml');
  fs.writeFileSync(outside, 'model = "outside"\n');
  fs.symlinkSync(outside, path.join(home2, '.codex', 'config.toml'), 'file');
  const p2 = loadSetupPlan({ input: 'postgres', resolved: r2, env: { DATABASE_URL: 'postgres://x' } }).plan;
  assert.ok(p2.actions.some(a => a.kind === 'harness-mcp-skip-link' && a.harness === 'codex' && a.name === 'pgbot'));
  assert.ok(!p2.actions.some(a => a.harness === 'codex' && ['harness-mcp-add', 'harness-mcp-update', 'harness-mcp-identical', 'mcp-config-invalid'].includes(a.kind)));
  const a2 = applyInstallPlan(p2, { resolved: r2 });
  assert.equal(a2.failed.length, 0);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'model = "outside"\n');
  assert.ok(fs.lstatSync(path.join(home2, '.codex', 'config.toml')).isSymbolicLink());

  const home3 = makeHome();
  const r3 = hubFixture(home3);
  const broken = path.join(home3, '.codex', 'config.toml');
  fs.writeFileSync(broken, '[mcp_servers.pgbot]\ncommand = npx\n', 'utf8');
  const p3 = loadSetupPlan({ input: 'postgres', resolved: r3, env: { DATABASE_URL: 'postgres://x' } }).plan;
  assert.ok(p3.actions.some(a => a.kind === 'mcp-config-invalid' && a.harness === 'codex'));
  const a3 = applyInstallPlan(p3, { resolved: r3 });
  assert.ok(a3.failed.some(a => a.kind === 'mcp-config-invalid' && a.harness === 'codex'));
  assert.equal(fs.readFileSync(broken, 'utf8'), '[mcp_servers.pgbot]\ncommand = npx\n');
});

test('setup install --locked: eksik/bozuk lock engeller, eşleşen lock ile preview/apply çalışır', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const env = { DATABASE_URL: 'postgres://x' };
  const missing = loadSetupPlan({ input: 'postgres', resolved: r, env, locked: true });
  assert.equal(missing.ok, true);
  assert.equal(missing.plan.locked, true);
  assert.equal(missing.plan.lockedBlocked, true);
  assert.ok(missing.plan.actions.some(a => a.kind === 'lock-missing' && a.name === 'hub.lock.json'));
  const appliedMissing = applyInstallPlan(missing.plan, { resolved: r });
  assert.equal(appliedMissing.done.length, 0);
  assert.ok(appliedMissing.failed.some(a => a.kind === 'lock-missing'));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  assert.ok(!fs.existsSync(path.join(home, '.cursor', 'mcp.json')));
  const codeMissing = cmdSetupInstall({
    name: 'postgres', apply: true, locked: true, resolved: r, env,
    log: () => {}, err: () => {}, syncImpl: () => 0,
  });
  assert.equal(codeMissing, 1);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));

  // Bozuk lock da engeller.
  const homeBroken = makeHome();
  const rBroken = hubFixture(homeBroken);
  writeJson(path.join(rBroken.paths.hubRoot, 'hub.lock.json'), { version: 1, skills: 'bad' });
  const brokenPlan = loadSetupPlan({ input: 'postgres', resolved: rBroken, env, locked: true }).plan;
  assert.equal(brokenPlan.lockedBlocked, true);
  assert.ok(brokenPlan.actions.some(a => a.kind === 'lock-invalid'));

  // Güncel lock: preview yazmaz, apply başarılı ve lock korunur.
  writeJson(path.join(r.paths.hubRoot, 'hub.lock.json'), buildLock({ resolved: r }));
  const previewPlan = loadSetupPlan({ input: 'postgres', resolved: r, env, locked: true }).plan;
  assert.equal(previewPlan.lockedBlocked, false);
  assert.ok(!previewPlan.actions.some(a => a.kind.startsWith('lock-')));
  const previewLogs = [];
  assert.equal(cmdSetupInstall({
    name: 'postgres', locked: true, resolved: r, env,
    log: (...a) => previewLogs.push(a.join(' ')), err: () => {},
  }), 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  const codeOk = cmdSetupInstall({
    name: 'postgres', apply: true, locked: true, resolved: r, env,
    log: () => {}, err: () => {}, syncImpl: () => 0,
  });
  assert.equal(codeOk, 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'config.toml')));
  assert.equal(computeOutdated({ resolved: r, now: new Date() }).outdated, false);
});

test('setup install --locked: hub drifti ve unlocked skill engellenir; eşleşen kaynak drifti geri getirir', () => {
  const home = makeHome();
  const r0 = hubFixture(home);
  const env = { DATABASE_URL: 'postgres://x' };
  writeJson(path.join(r0.paths.hubRoot, 'hub.lock.json'), buildLock({ resolved: r0 }));
  const skillFile = path.join(r0.paths.hubRoot, 'skills', 'pgskill', 'SKILL.md');
  fs.writeFileSync(skillFile, 'DRIFT\n');
  const driftPlan = loadSetupPlan({ input: 'postgres', resolved: r0, env, locked: true }).plan;
  assert.equal(driftPlan.lockedBlocked, true);
  const mismatch = driftPlan.actions.find(a => a.kind === 'lock-mismatch' && a.name === 'pgskill');
  assert.ok(mismatch);
  assert.equal(mismatch.reason, 'changed');
  const codeDrift = cmdSetupInstall({
    name: 'postgres', apply: true, locked: true, resolved: r0, env,
    log: () => {}, err: () => {}, syncImpl: () => 0,
  });
  assert.equal(codeDrift, 1);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')), 'locked drift hiçbir şey yazmaz');
  assert.equal(fs.readFileSync(skillFile, 'utf8'), 'DRIFT\n');

  // Kaynak setup lock'taki içerikle birebir eşleşiyorsa drift geri getirilebilir.
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company },
    setupSources: [{ name: 'public', url: 'https://x/public.git' }],
  });
  const r = resolveConfig({ homeDir: home });
  const src = path.join(r.paths.sourcesDir, 'public');
  mkSkill(src, 'pgskill', 'PG-SKILL');
  writeJson(path.join(src, 'setups', 'restore.json'), {
    name: 'restore', description: 'Restore locked', recommendedBy: 'ali', tags: [],
    skills: ['pgskill'], agents: [], mcp: [],
  });
  const restorePlan = loadSetupPlan({ input: 'public:restore', resolved: r, env, locked: true }).plan;
  assert.equal(restorePlan.lockedBlocked, false);
  assert.ok(restorePlan.actions.some(a => a.kind === 'hub-skill-overwrite' && a.name === 'pgskill'));
  assert.equal(cmdSetupInstall({
    name: 'public:restore', apply: true, locked: true, resolved: r, env,
    log: () => {}, err: () => {}, syncImpl: () => 0,
  }), 0);
  assert.equal(fs.readFileSync(skillFile, 'utf8'), 'PG-SKILL');
  assert.equal(computeOutdated({ resolved: r, now: new Date() }).outdated, false);

  // Lock'ta olmayan yeni skill eklemek unlocked mismatch ile engellenir.
  const home2 = makeHome();
  const company2 = path.join(home2, 'company');
  fs.mkdirSync(company2, { recursive: true });
  const r2init = withConfig(home2, {
    hub: { root: company2 },
    setupSources: [{ name: 'public', url: 'https://x/public.git' }],
  });
  const src2 = path.join(r2init.paths.sourcesDir, 'public');
  mkSkill(src2, 'expo-skill', 'EXPO');
  writeJson(path.join(src2, 'setups', 'expo.json'), {
    name: 'expo', description: 'Expo', recommendedBy: 'ali', tags: [],
    skills: ['expo-skill'], agents: [], mcp: [],
  });
  writeJson(path.join(company2, 'hub.lock.json'), buildLock({ resolved: r2init }));
  const r2 = resolveConfig({ homeDir: home2 });
  const unlockedPlan = loadSetupPlan({ input: 'public:expo', resolved: r2, locked: true }).plan;
  assert.equal(unlockedPlan.lockedBlocked, true);
  assert.ok(unlockedPlan.actions.some(a => a.kind === 'lock-mismatch' && a.name === 'expo-skill' && a.reason === 'unlocked'));
  assert.equal(cmdSetupInstall({
    name: 'public:expo', apply: true, locked: true, resolved: r2,
    log: () => {}, err: () => {}, syncImpl: () => 0,
  }), 1);
  assert.ok(!fs.existsSync(path.join(company2, 'skills', 'expo-skill')));
});

test('CLI setup install --locked: lock yokken exit 1 yazmaz; eşleşen lock ile preview/apply', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, DATABASE_URL: 'postgres://x' };
  const bin = path.join(__dirname, '..', 'wisehub.js');
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env, cwd: path.join(__dirname, '..') });
  const blocked = run('setup', 'install', 'postgres', '--locked');
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.ok(blocked.stdout.includes('lock-missing'));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  writeJson(path.join(r.paths.hubRoot, 'hub.lock.json'), buildLock({ resolved: r }));
  const preview = run('setup', 'install', 'postgres', '--locked');
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.includes('Preview'));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  const applied = run('setup', 'install', 'postgres', '--locked', '--apply');
  assert.equal(applied.status, 0, applied.stderr);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
});

// --- 1.20 review follow-ups: H05 (MCP write safety), I2 (lock sha256/version), I8 (nested symlinks) ---
const { readJournal } = require('../src/safe-write.js');
const { fingerprintSkillDir } = require('../src/versioning.js');

test('harness-mcp-add mevcut config dosyasını yedekler (H05): plan/önizleme harness-mcp-backup listeler, apply bir kez yedekler + tek günlük kaydı', () => {
  const home = makeHome({ dirs: ['.claude', '.cursor', '.codex'] });
  const r = hubFixture(home);
  const claudeCfgPath = path.join(home, '.claude.json');
  const original = JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'keep' } } }, null, 2) + '\n';
  fs.writeFileSync(claudeCfgPath, original);
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const backups = plan.actions.filter(a => a.kind === 'harness-mcp-backup');
  assert.equal(backups.length, 1, 'mevcut dosya için bir yedek aksiyonu');
  assert.equal(backups[0].file, claudeCfgPath);
  assert.equal(backups[0].harness, 'claude');
  // Önizleme: harness-mcp-backup satırı listelenir, hiçbir şey yazılmaz
  const prevLogs = [];
  assert.equal(cmdSetupInstall({ name: 'postgres', resolved: r, env, log: (...a) => prevLogs.push(a.join(' ')), err: () => {} }), 0);
  assert.ok(prevLogs.join('\n').includes('harness-mcp-backup[claude]'), prevLogs.join('\n'));
  assert.equal(fs.readFileSync(claudeCfgPath, 'utf8'), original);
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'mcp', 'claude', '.claude.json')), 'önizleme yedek almaz');
  // Apply: yedek + yazma + tek günlük kaydı
  const applied = applyInstallPlan(plan, { resolved: r, now: new Date('2026-12-26T00:00:00Z') });
  assert.equal(applied.failed.length, 0);
  const backup = path.join(r.paths.backupDir, 'mcp', 'claude', '.claude.json');
  assert.equal(fs.readFileSync(backup, 'utf8'), original, 'ilk yazımdan önceki hâl yedeklendi');
  assert.deepEqual(applied.backups, [{ original: claudeCfgPath, backup }]);
  const cfg = JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8'));
  assert.equal(cfg.theme, 'dark');
  assert.equal(cfg.mcpServers.other.command, 'keep');
  assert.equal(cfg.mcpServers.pgbot.command, 'npx');
  const journal = readJournal({ backupDir: r.paths.backupDir });
  const recs = journal.entries.filter(e => e.command === 'setup install');
  assert.equal(recs.length, 1, 'apply başına tek günlük kaydı');
  assert.equal(recs[0].setup, 'postgres');
  assert.deepEqual(recs[0].entries, [{ original: claudeCfgPath, backup }]);
  const created = recs[0].created;
  assert.ok(created.includes(path.join(home, '.claude', 'agents', 'reviewer.md')), 'oluşturulan agent dosyası created\'te');
  assert.ok(created.includes(path.join(home, '.codex', 'config.toml')), 'oluşturulan codex config created\'te');
  assert.ok(!created.includes(claudeCfgPath), 'mevcut dosya created\'te değil');
  assert.ok(applied.journal && applied.journal.ok);
  // Cursor config dosyası yoktu → yedek yok, created var
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'mcp', 'cursor', 'mcp.json')));
  assert.ok(created.includes(path.join(home, '.cursor', 'mcp.json')));
});

test('aynı config dosyasına iki harness-mcp-update: tek yedek, üst üste yazılmaz; journal girdisi bir', () => {
  const home = makeHome({ dirs: ['.claude'] });
  const r = hubFixture(home);
  const claudeCfgPath = path.join(home, '.claude.json');
  writeJson(path.join(r.paths.hubRoot, 'mcp', 'alpha.json'), { command: 'npx', args: ['-y', 'alpha-mcp'] });
  writeJson(path.join(r.paths.hubRoot, 'setups', 'multi.json'), {
    name: 'multi', description: 'M', recommendedBy: 'ali', tags: [], skills: [], agents: [], mcp: ['pgbot', 'alpha'],
  });
  const original = JSON.stringify({ mcpServers: { pgbot: { command: 'old' }, alpha: { command: 'old' } } }, null, 2) + '\n';
  fs.writeFileSync(claudeCfgPath, original);
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'multi', resolved: r, env }).plan;
  assert.equal(plan.actions.filter(a => a.kind === 'harness-mcp-update' && a.harness === 'claude').length, 2);
  assert.equal(plan.actions.filter(a => a.kind === 'harness-mcp-backup').length, 1, 'yedek bir kez listelenir');
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'mcp', 'claude', '.claude.json'), 'utf8'), original);
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'mcp', 'claude', '.1.claude.json')), 'ikinci yedek oluşmadı (aynı dosya bir kez)');
  assert.equal(applied.backups.length, 1);
  const recs = readJournal({ backupDir: r.paths.backupDir }).entries.filter(e => e.command === 'setup install');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].entries.length, 1);
  const cfg = JSON.parse(fs.readFileSync(claudeCfgPath, 'utf8'));
  assert.equal(cfg.mcpServers.pgbot.command, 'npx');
  assert.equal(cfg.mcpServers.alpha.command, 'npx');
});

test('harness-agent-overwrite yedekleri ezmeyen yuvaya gider; geçerli lock da yedeklenir (hub-skill-overwrite)', () => {
  const home = makeHome({ dirs: ['.claude'] });
  const company = path.join(home, 'company');
  mkSkill(company, 'shared', 'OLD');
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'shared', 'NEW');
  writeJson(path.join(src, 'setups', 's1.json'), { name: 's1', description: 'x', recommendedBy: 'a', tags: ['go'], skills: ['shared'], agents: [], mcp: [] });
  writeJson(r0.paths.lockFile, { skills: { other: { source: 'setup:other', sourceType: 'setup', installedAt: '2026-01-01T00:00:00Z' } } });
  const r = resolveConfig({ homeDir: home });
  // Önceki yedek yuvası dolu: aynı gün içinde ikinci yedek sayı eki alır, birinciyi ezmaz
  fs.mkdirSync(path.join(r.paths.backupDir, 'hub', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(r.paths.backupDir, 'hub', 'shared', 'SKILL.md'), 'EARLIER');
  const plan = loadSetupPlan({ input: 'public:s1', resolved: r }).plan;
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(applied.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'shared', 'SKILL.md'), 'utf8'), 'EARLIER', 'eski yedek ezilmedi');
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'shared.1', 'SKILL.md'), 'utf8'), 'OLD', 'yeni yedek sayı ekli yuvada');
  assert.ok(fs.existsSync(path.join(r.paths.backupDir, 'hub', '.skill-lock.json')), 'geçerli lock yazılmadan önce yedeklendi');
  const lock = JSON.parse(fs.readFileSync(r.paths.lockFile, 'utf8'));
  assert.ok(lock.skills.other, 'diğer lock girdileri korunur');
  assert.equal(lock.skills.shared.source, 'setup:s1');
});

test('lock girdisi sha256 + version taşır (I2): parmak izi hub kopyasıyla aynı, version SKILL.md frontmatter\'dan', () => {
  const home = makeHome({ dirs: ['.claude'] });
  const company = path.join(home, 'company');
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'versioned', '---\nname: versioned\ndescription: V\nversion: 2.3.4\n---\n\nBODY\n');
  writeJson(path.join(src, 'setups', 'ver.json'), { name: 'ver', description: 'x', recommendedBy: 'a', tags: [], skills: ['versioned'], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const plan = loadSetupPlan({ input: 'public:ver', resolved: r }).plan;
  assert.equal(applyInstallPlan(plan, { resolved: r }).failed.length, 0);
  const lock = JSON.parse(fs.readFileSync(r.paths.lockFile, 'utf8'));
  const entry = lock.skills.versioned;
  assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  assert.equal(entry.sha256, fingerprintSkillDir(path.join(company, 'skills', 'versioned')));
  assert.equal(entry.version, '2.3.4');
  assert.equal(entry.source, 'setup:ver');
  // Versiyonsuz skill → version null
  mkSkill(src, 'plain', 'PLAIN');
  writeJson(path.join(src, 'setups', 'plain.json'), { name: 'plain', description: 'x', recommendedBy: 'a', tags: [], skills: ['plain'], agents: [], mcp: [] });
  const r2 = resolveConfig({ homeDir: home });
  applyInstallPlan(loadSetupPlan({ input: 'public:plain', resolved: r2 }).plan, { resolved: r2 });
  assert.equal(JSON.parse(fs.readFileSync(r2.paths.lockFile, 'utf8')).skills.plain.version, null);
});

test('kaynak skill içindeki iç symlink\'ler hub\'a kopyalanmaz (I8): plan uyarı verir, show/install loglar, harness linkleri symlink\'e uymaz', () => {
  const home = makeHome({ dirs: ['.claude'] });
  const company = path.join(home, 'company');
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  const skillDir = mkSkill(src, 'linked', 'LINKED');
  const outsideDir = path.join(home, 'outside-dir');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'SECRET.md'), 'OUTSIDE-DIR');
  fs.symlinkSync(outsideDir, path.join(skillDir, 'sub'), process.platform === 'win32' ? 'junction' : 'dir');
  const outsideFile = path.join(home, 'outside-file.md');
  fs.writeFileSync(outsideFile, 'OUTSIDE-FILE');
  fs.symlinkSync(outsideFile, path.join(skillDir, 'ref.md'), 'file');
  fs.writeFileSync(path.join(skillDir, 'notes.txt'), 'REAL');
  writeJson(path.join(src, 'setups', 'lnk.json'), { name: 'lnk', description: 'x', recommendedBy: 'a', tags: [], skills: ['linked'], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const res = loadSetupPlan({ input: 'public:lnk', resolved: r });
  assert.ok(res.plan.warnings.some(w => w.code === 'source-symlink' && w.name === 'linked' && w.paths.includes('sub') && w.paths.includes('ref.md')), JSON.stringify(res.plan.warnings));
  const showLogs = [];
  assert.equal(cmdSetupShow({ name: 'public:lnk', resolved: r, log: (...a) => showLogs.push(a.join(' ')), err: () => {} }), 0);
  assert.ok(showLogs.join('\n').includes('source-symlink') || showLogs.join('\n').includes('symlink'), 'show uyarıyı loglar');
  const logs = [];
  assert.equal(cmdSetupInstall({ name: 'public:lnk', apply: true, resolved: r, log: (...a) => logs.push(a.join(' ')), err: () => {}, syncImpl: () => 0 }), 0);
  assert.ok(logs.join('\n').includes('linked'), 'install uyarıyı logladı');
  const hubSkill = path.join(company, 'skills', 'linked');
  assert.equal(fs.readFileSync(path.join(hubSkill, 'SKILL.md'), 'utf8'), 'LINKED');
  assert.equal(fs.readFileSync(path.join(hubSkill, 'notes.txt'), 'utf8'), 'REAL', 'gerçek dosya kopyalandı');
  assert.ok(!fs.existsSync(path.join(hubSkill, 'sub')), 'symlink dizin kopyalanmadı');
  assert.ok(!fs.existsSync(path.join(hubSkill, 'ref.md')), 'symlink dosya kopyalanmadı');
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'OUTSIDE-FILE');
  assert.equal(fs.readFileSync(path.join(outsideDir, 'SECRET.md'), 'utf8'), 'OUTSIDE-DIR');
  // İkinci plan: parmak izi symlink'leri saymadığı için özdeş → mutasyon yok
  const again = loadSetupPlan({ input: 'public:lnk', resolved: r }).plan;
  assert.ok(again.actions.some(a => a.kind === 'hub-skill-skip-identical'), again.actions.map(a => a.kind).join(','));
});
