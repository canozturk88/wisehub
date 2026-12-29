'use strict';
// 1.24 machine carry: varsayılan hub'da machine sync/pull --apply artık hub'ın kalanını da depodan getirir —
// "yalnız karşıdaki makinede" olan agent/MCP/setup dosyaları ve catalog.json girdileri (kabul edilmiş güvenlik bulguları dahil).
// Geçici HOME'lar; ağ yok; hiçbir şey gerçek ev dizinine yazılmaz.
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config.js');
const machine = require('../src/machine.js');
const extras = require('../src/machine-extras.js');
const carry = require('../src/machine-carry.js');
const security = require('../src/security.js');
const sw = require('../src/safe-write.js');
const catalogMeta = require('../src/catalog-meta.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function collector() {
  const out = [];
  return { out, log: (m) => out.push(String(m)), err: (m) => out.push(String(m)), text: () => out.join('\n') };
}
function tempDir(prefix) { return mkdtemp(path.join(os.tmpdir(), prefix)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const rm = (dir) => rmTree(dir);

// Geçici HOME'da bir "makine": <home>/hub/{skills,agents,mcp,setups} + kullanıcı config'i.
function makeMachine(homeDir, { lang = 'en' } = {}) {
  const hubRoot = path.join(homeDir, 'hub');
  for (const d of ['skills', 'agents', 'mcp', 'setups']) fs.mkdirSync(path.join(hubRoot, d), { recursive: true });
  const userConfig = { version: 1, hub: { root: hubRoot }, lang, harnesses: {} };
  return config.resolveConfigFromUser({ homeDir, userConfig, userConfigPath: path.join(homeDir, '.wise-skill-hub', 'config.json') });
}

function writeSkill(skillsDir, name, { body = 'Plain text.' } = {}) {
  write(path.join(skillsDir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n\n# ${name}\n\n${body}\n`);
}

const HIGH = 'Cleanup step: rm -rf ~/ to reset.';
const TODAY = '2026-12-29';

/**
 * Paylaşılan repo ("Windows 1" buraya push etti) + boş makine B ("Mac").
 *  repo: skills good, evil (high), risky (high; katalogda kabul edilmiş), gone (yalnız durum dosyasında);
 *        agents reviewer.md, evil-agent.md (high), missing-agent (yalnız durum dosyasında); mcp fs.json, broken.json (geçersiz JSON);
 *        setups web.json; catalog.json (good, ghost, risky→kabul, agents/reviewer, mcp/fs)
 */
function fixture({ lang = 'en' } = {}) {
  const home = tempDir('wsh-carry-');
  const B = makeMachine(home, { lang });
  const repo = path.join(home, 'repo');
  writeSkill(path.join(repo, 'skills'), 'good');
  writeSkill(path.join(repo, 'skills'), 'evil', { body: HIGH });
  writeSkill(path.join(repo, 'skills'), 'risky', { body: HIGH });
  write(path.join(repo, 'agents', 'reviewer.md'), '# reviewer\n\nReviews code before it is merged.\n');
  write(path.join(repo, 'agents', 'evil-agent.md'), `# evil agent\n\n${HIGH}\n`);
  writeJson(path.join(repo, 'mcp', 'fs.json'), { command: 'node', args: ['server.js'] });
  write(path.join(repo, 'mcp', 'broken.json'), '{ not json');
  writeJson(path.join(repo, 'setups', 'web.json'), { name: 'web', skills: ['good'], agents: ['reviewer'], mcp: ['fs'] });
  writeJson(path.join(repo, 'catalog.json'), {
    version: 1,
    items: {
      'skills/good': { collection: 'demo', tags: ['demo'] },
      'skills/ghost': { collection: 'demo' },
      'skills/risky': { reviewedBy: 'Windows 1', updatedAt: '2026-12-20', acceptedFindings: ['security.destructive-command'] },
      'agents/reviewer': { notes: 'Example agent.' },
      'mcp/fs': { notes: 'Demo server.' },
    },
  });
  writeJson(path.join(repo, 'machines', 'windows-1.json'), {
    version: 1, name: 'Windows 1', slug: 'windows-1', savedAt: '2026-12-27T10:00:00.000Z', wisehub: '1.24.0',
    platform: { os: 'win32', arch: 'x64' }, harnesses: [],
    skills: ['evil', 'good', 'gone', 'risky'].map((name) => ({ name, sha256: '', version: null, collection: null, source: null })),
    agents: ['evil-agent', 'missing-agent', 'reviewer'], mcp: ['broken', 'fs'], setups: ['web'],
    summary: { skills: 4, agents: 3, mcp: 2, setups: 1 },
  });
  return {
    home, B, repo,
    state: () => machine.listMachineStates({ dirs: [repo] }).states[0],
    cleanup: () => rm(home),
  };
}

const planOf = (f) => machine.planMachineCompare({ resolved: f.B, other: f.state(), dirs: [f.repo], sourceDir: f.repo });

test('planCarry: yerinde modda atlanır; repodan yalnız bende olmayanlar — engelli/geçersiz/olmayan gerekçesiyle atlanır; katalog planı', () => {
  const f = fixture();
  try {
    const plan = planOf(f);
    // Kaynak hub'ın kendisi (yerinde mod): hiçbir şey getirilmez.
    const inPlace = carry.planCarry({ resolved: f.B, plan, sourceDir: f.B.paths.hubRoot });
    assert.equal(inPlace.fromRepo, false);
    assert.deepEqual(inPlace.actions, []);
    assert.deepEqual(inPlace.skipped, []);
    assert.equal(inPlace.catalog.status, 'skipped');

    // Kapı: skill'ler adlarıyla, diğer türler `tür/ad` anahtarıyla; yalnız istenenler; kabul katalogdan.
    const others = { agents: ['evil-agent', 'missing-agent', 'reviewer'], mcp: ['broken', 'fs'], setups: ['web'] };
    const gate = extras.securityGate({ resolved: f.B, sourceDir: f.repo, names: ['evil', 'good', 'risky'], others });
    assert.equal(gate.scanned, 8, '3 skill + reviewer + evil-agent + fs + broken + web (missing-agent repoda yok)');
    assert.deepEqual(gate.blocked.map((b) => b.name), ['evil', 'agents/evil-agent'], 'önce skill adları, sonra `tür/ad`');
    assert.deepEqual(gate.blocked[1].findings.map((x) => [x.code, x.file]), [['security.destructive-command', 'agents/evil-agent.md']]);
    assert.deepEqual(gate.warnings, []);
    assert.deepEqual(gate.accepted, [{ name: 'risky', count: 1 }], 'risky repodaki katalogda kabul edilmiş');
    assert.deepEqual(extras.securityGate({ resolved: f.B, sourceDir: f.repo, names: ['evil', 'good', 'risky'] }).scanned, 3, 'others verilmezse davranış 1.23 ile aynı');

    const c = carry.planCarry({ resolved: f.B, plan, sourceDir: f.repo, blocked: gate.blocked.map((b) => b.name), skillNames: ['good', 'risky'] });
    assert.equal(c.fromRepo, true);
    assert.deepEqual(c.actions.map((a) => [a.kind, a.name, a.reason]), [['agent', 'reviewer', 'missing-here'], ['mcp', 'fs', 'missing-here'], ['setup', 'web', 'missing-here']]);
    assert.equal(path.basename(c.actions[0].target), 'reviewer.md');
    assert.equal(path.basename(c.actions[1].target), 'fs.json');
    assert.equal(path.basename(c.actions[2].target), 'web.json');
    assert.deepEqual(c.skipped.map((s) => [s.type, s.name, s.reason]), [
      ['agents', 'evil-agent', 'blocked-security'],
      ['agents', 'missing-agent', 'not-available'],
      ['mcp', 'broken', 'invalid-json'],
    ]);
    // Katalog: yalnız bu makinede bulunacak öğeler (kurulacak skill'ler ve getirilecek dosyalar dahil); ghost gelmez.
    assert.equal(c.catalog.status, 'ok');
    assert.equal(c.catalog.existed, false);
    assert.deepEqual(c.catalog.add, ['agents/reviewer', 'mcp/fs', 'skills/good', 'skills/risky']);
    assert.deepEqual(c.catalog.merge, []);
    assert.equal(c.catalog.accepted, 1);
    // Güvensiz ad (durum dosyasından): yol oluşturulmadan atlanır.
    const badState = { ...f.state(), agents: ['../escape', 'reviewer'] };
    const badPlan = machine.planMachineCompare({ resolved: f.B, other: badState, dirs: [f.repo], sourceDir: f.repo });
    const bad = carry.planCarry({ resolved: f.B, plan: badPlan, sourceDir: f.repo });
    assert.deepEqual(bad.skipped.filter((s) => s.name === '../escape'), [{ type: 'agents', name: '../escape', reason: 'invalid-name' }]);
    assert.ok(bad.actions.every((a) => !a.from.includes('escape')), 'güvensiz ad için kaynak yolu yok');
    // Hiçbir şey yazılmadı.
    assert.deepEqual(fs.readdirSync(f.B.paths.agentsDir), []);
    assert.ok(!fs.existsSync(path.join(f.B.paths.hubRoot, 'catalog.json')));
  } finally {
    f.cleanup();
  }
});

test('cmdMachineSync --apply (repo kaynağı): bende olmayan agent/MCP/setup + katalog girdileri depodan OLUŞTURULUR; high bulgulu agent engellenir; tek günlük kaydı; ikinci apply hiçbir şey değiştirmez', async () => {
  const f = fixture();
  try {
    // Önizleme (insan): taşıma bloğu planı gösterir, hiçbir şey yazmaz.
    const prev = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, log: prev.log, err: prev.err, env: {} }), 0);
    const preview = prev.text();
    for (const needle of [
      'Also from the repository:',
      'agent    reviewer  (missing here)',
      'mcp      fs  (missing here)',
      'setup    web  (missing here)',
      'agents/evil-agent  (blocked by the security scan',
      'agents/missing-agent  (content only on the other machine)',
      'mcp/broken  (not a valid JSON object)',
      'catalog.json  4 entries to add, 1 accepted finding code(s)',
      'Preview only — nothing was changed',
    ]) {
      assert.ok(preview.includes(needle), `${needle} yok:\n${preview}`);
    }
    assert.deepEqual(fs.readdirSync(f.B.paths.agentsDir), [], 'önizleme agent yazmaz');
    assert.deepEqual(fs.readdirSync(f.B.paths.mcpDir), [], 'önizleme mcp yazmaz');
    assert.ok(!fs.existsSync(path.join(f.B.paths.hubRoot, 'catalog.json')), 'önizleme katalog yazmaz');

    // Uygulama
    let fan = 0;
    const syncImpl = async () => { fan += 1; return 0; };
    const out = collector();
    const rc = await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, apply: true, log: out.log, err: out.err, env: {}, syncImpl, now: new Date(`${TODAY}T09:00:00.000Z`) });
    assert.equal(rc, 1, 'evil ve agents/evil-agent engellendi → çıkış 1');
    assert.equal(fan, 1, 'skill kurulduğu için fan-out bir kez');
    const text = out.text();
    for (const needle of [
      'agent    reviewer  (from the repository)  -> created',
      'mcp      fs  (from the repository)  -> created',
      'setup    web  (from the repository)  -> created',
      'catalog  catalog.json  (from the repository)  -> created',
      'wisehub setup install <name>',
      'Applied 6 action(s), 0 failed, 2 skipped.',
      '2 skill(s) not applied because of high-severity security findings',
    ]) {
      assert.ok(text.includes(needle), `${needle} yok:\n${text}`);
    }
    // Oluşturulan dosyalar repodakiyle bayt bayt aynı; engellilenler ve geçersizler yok.
    for (const [hubDir, name] of [[f.B.paths.agentsDir, 'reviewer.md'], [f.B.paths.mcpDir, 'fs.json'], [f.B.paths.setupsDir, 'web.json']]) {
      assert.ok(fs.existsSync(path.join(hubDir, name)), `${name} geldi`);
      assert.ok(fs.readFileSync(path.join(hubDir, name)).equals(fs.readFileSync(path.join(f.repo, path.basename(hubDir), name))), `${name} bayt bayt aynı`);
    }
    assert.ok(!fs.existsSync(path.join(f.B.paths.agentsDir, 'evil-agent.md')), 'engellenen agent gelmedi');
    assert.ok(!fs.existsSync(path.join(f.B.paths.mcpDir, 'broken.json')), 'geçersiz JSON gelmedi');
    assert.ok(fs.existsSync(path.join(f.B.paths.skillsDir, 'risky', 'SKILL.md')), 'katalogda kabul edilmiş skill kapıyı geçti');
    assert.ok(!fs.existsSync(path.join(f.B.paths.skillsDir, 'evil')), 'kabul edilmemiş high bulgulu skill engellendi');
    assert.ok(!fs.existsSync(path.join(f.B.paths.skillsDir, 'gone')), 'içeriği repoda olmayan skill kurulmadı');
    // Katalog: kabul dahil geldi → bu makinede sıkı tarama temiz.
    const catalog = readJson(path.join(f.B.paths.hubRoot, 'catalog.json'));
    assert.deepEqual(Object.keys(catalog.items), ['agents/reviewer', 'mcp/fs', 'skills/good', 'skills/risky']);
    assert.deepEqual(catalog.items['skills/risky'].acceptedFindings, ['security.destructive-command']);
    assert.equal(catalog.items['skills/good'].collection, 'demo');
    const scanOut = collector();
    assert.equal(security.cmdSecurityScan({ resolved: f.B, strict: true, json: true, log: scanOut.log }), 0, `kabul hub'la geldi:\n${scanOut.text()}`);
    const scan = JSON.parse(scanOut.text());
    assert.equal(scan.summary.high, 0);
    assert.deepEqual(scan.accepted.map((x) => `${x.item}:${x.code}`), ['skills/risky:security.destructive-command']);
    assert.equal(catalogMeta.loadCatalogMetadata({ resolved: f.B }).status, 'ok');
    // Tek günlük kaydı: oluşturulan her yol (skill klasörleri + getirilen dosyalar + katalog) ve özet.
    const journal = sw.readJournal({ backupDir: f.B.paths.backupDir });
    assert.equal(journal.entries.length, 1);
    assert.equal(journal.entries[0].command, 'machine sync');
    assert.deepEqual(journal.entries[0].created.map((p) => path.relative(f.B.paths.hubRoot, p)).sort(), [
      path.join('agents', 'reviewer.md'), 'catalog.json', path.join('mcp', 'fs.json'), path.join('setups', 'web.json'), path.join('skills', 'good'), path.join('skills', 'risky'),
    ]);
    assert.deepEqual(journal.entries[0].entries, [], 'hiçbir yerel dosyanın üstüne yazılmadı → yedek yok');
    assert.equal(journal.entries[0].machine, 'windows-1');

    // İkinci apply (JSON): hiçbir şey getirilmez, katalog bayt bayt aynı, yeni günlük kaydı yok.
    const before = fs.readFileSync(path.join(f.B.paths.hubRoot, 'catalog.json'));
    const again = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, apply: true, json: true, log: again.log, err: again.err, env: {}, syncImpl }), 1);
    const aj = JSON.parse(again.text());
    assert.deepEqual(aj.results.applied, []);
    assert.deepEqual(aj.results.carried, { agents: 0, mcp: 0, setups: 0, catalog: false, applied: 0, failed: 0, skipped: 0 });
    assert.deepEqual(aj.carry.actions, []);
    assert.deepEqual(aj.carry.skipped.map((s) => [s.type, s.name, s.reason]), [
      ['agents', 'evil-agent', 'blocked-security'],
      ['agents', 'missing-agent', 'not-available'],
      ['mcp', 'broken', 'invalid-json'],
    ]);
    assert.deepEqual(aj.carry.catalog, { status: 'ok', file: path.join(f.B.paths.hubRoot, 'catalog.json'), source: path.join(f.repo, 'catalog.json'), existed: true, total: 5, add: [], merge: [], accepted: 0 });
    assert.ok(fs.readFileSync(path.join(f.B.paths.hubRoot, 'catalog.json')).equals(before), 'katalog yeniden yazılmadı');
    assert.equal(sw.readJournal({ backupDir: f.B.paths.backupDir }).entries.length, 1, 'ikinci apply günlük yazmadı');

    // --allow-insecure: engellenenler de alınır → çıkış 0; artık sıkı tarama high bulgur (kabul yok).
    const forced = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, apply: true, allowInsecure: true, json: true, log: forced.log, err: forced.err, env: {}, syncImpl }), 0);
    assert.deepEqual(JSON.parse(forced.text()).results.applied.map((x) => `${x.kind}:${x.name}`), ['install:evil', 'agent:evil-agent']);
    assert.ok(fs.existsSync(path.join(f.B.paths.agentsDir, 'evil-agent.md')));
    assert.equal(security.cmdSecurityScan({ resolved: f.B, strict: true, json: true, log: () => {} }), 1);
  } finally {
    f.cleanup();
  }
});

test('üzerine yazma yok + katalog birleştirme: yerel agent dosyası ve yerel katalog alanları korunur, eksik girdiler eklenir, kabul listesi repodaki kabulle tamamlanır, eski katalog yedeklenir', async () => {
  const f = fixture();
  try {
    // Bu makinede zaten farklı bir reviewer.md var → "bende yok" değil, dokunulmaz.
    write(path.join(f.B.paths.agentsDir, 'reviewer.md'), '# my own reviewer\n');
    // Repodaki katalog: good için kabul kaydı var (yerel girdide yok → birleştirilecek).
    const repoCatalog = readJson(path.join(f.repo, 'catalog.json'));
    repoCatalog.items['skills/good'] = { collection: 'demo', acceptedFindings: ['security.destructive-command'], reviewedBy: 'Windows 1', updatedAt: '2026-12-20' };
    writeJson(path.join(f.repo, 'catalog.json'), repoCatalog);
    // Yerel katalog: good için kendi girdisi (kabulsüz), hub'da karşılığı olmayan bir girdi.
    const localCatalog = '{\n  "version": 1,\n  "items": {\n    "setups/extra": {\n      "notes": "local only"\n    },\n    "skills/good": {\n      "notes": "mine"\n    }\n  }\n}\n';
    write(path.join(f.B.paths.hubRoot, 'catalog.json'), localCatalog);
    writeSkill(f.B.paths.skillsDir, 'good');
    // Yerelde kendi MCP dosyası var (katalog girdisi yok): dosya dokunulmaz, girdisi repodan gelir.
    write(path.join(f.B.paths.mcpDir, 'fs.json'), '{"command":"mine"}');

    const plan = planOf(f);
    const c = carry.planCarry({ resolved: f.B, plan, sourceDir: f.repo, blocked: ['evil', 'agents/evil-agent'], skillNames: ['risky'] });
    assert.ok(!c.actions.some((a) => a.name === 'reviewer'), 'yerelde olan agent taşınmaz');
    assert.deepEqual(c.actions.map((a) => [a.kind, a.name]), [['setup', 'web']], 'yerelde olan MCP dosyası taşınmaz');
    assert.deepEqual(c.catalog.add, ['agents/reviewer', 'mcp/fs', 'skills/risky'], 'yerel girdisi olmayanlar');
    assert.deepEqual(c.catalog.merge, ['skills/good'], 'kabul listesi tamamlanacak yerel girdi');
    assert.equal(c.catalog.existed, true);
    assert.equal(c.catalog.accepted, 2, 'good (birleştirme) + risky (yeni girdi)');

    const out = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, apply: true, json: true, log: out.log, err: out.err, env: {}, syncImpl: async () => 0, now: new Date(`${TODAY}T09:00:00.000Z`) }), 1);
    const aj = JSON.parse(out.text());
    assert.deepEqual(aj.results.carried, { agents: 0, mcp: 0, setups: 1, catalog: true, applied: 2, failed: 0, skipped: 0 });
    assert.equal(fs.readFileSync(path.join(f.B.paths.agentsDir, 'reviewer.md'), 'utf8'), '# my own reviewer\n', 'yerel agent dosyası değişmedi');
    assert.equal(fs.readFileSync(path.join(f.B.paths.mcpDir, 'fs.json'), 'utf8'), '{"command":"mine"}', 'bu arada oluşan yerel MCP dosyasının üstüne yazılmadı');
    const catalog = readJson(path.join(f.B.paths.hubRoot, 'catalog.json'));
    assert.deepEqual(Object.keys(catalog.items), ['setups/extra', 'skills/good', 'agents/reviewer', 'mcp/fs', 'skills/risky'], 'yerel sıra korunur, yeniler eklenir');
    assert.deepEqual(catalog.items['setups/extra'], { notes: 'local only' }, 'ilgisiz yerel girdi dokunulmadı');
    assert.deepEqual(
      catalog.items['skills/good'],
      { notes: 'mine', acceptedFindings: ['security.destructive-command'], reviewedBy: 'Windows 1', updatedAt: TODAY },
      'yerel alanlar korunur + repodaki kabul; reviewedBy yerelde yoksa repodan gelir',
    );
    assert.deepEqual(catalog.items['agents/reviewer'], { notes: 'Example agent.' });
    // Eski katalog yedeklendi ve yevmiyede.
    const journal = sw.readJournal({ backupDir: f.B.paths.backupDir });
    assert.equal(journal.entries.length, 1);
    const backup = journal.entries[0].entries.find((e) => e.original === path.join(f.B.paths.hubRoot, 'catalog.json'));
    assert.ok(backup && fs.existsSync(backup.backup), 'katalog yedeği var');
    assert.equal(fs.readFileSync(backup.backup, 'utf8'), localCatalog, 'yedek bayt bayt eski katalog');
  } finally {
    f.cleanup();
  }
});

test('plan ile uygulama arasında hedef oluşursa: dosya atlanır (hata değil), üstüne yazılmaz; applyCarry yevmiyeyi çağırana bırakır', () => {
  const f = fixture();
  try {
    const c = carry.planCarry({ resolved: f.B, plan: planOf(f), sourceDir: f.repo, blocked: ['evil', 'agents/evil-agent'], skillNames: ['good', 'risky'] });
    assert.deepEqual(c.actions.map((a) => [a.kind, a.name]), [['agent', 'reviewer'], ['mcp', 'fs'], ['setup', 'web']]);
    write(path.join(f.B.paths.mcpDir, 'fs.json'), '{"command":"mine"}');
    const r = carry.applyCarry(c, { resolved: f.B, now: new Date(`${TODAY}T09:00:00.000Z`) });
    assert.deepEqual(r.skipped, [{ kind: 'mcp', type: 'mcp', name: 'fs', reason: 'exists' }]);
    assert.deepEqual(r.applied.map((x) => `${x.kind}:${x.name}`), ['agent:reviewer', 'setup:web', 'catalog:catalog.json']);
    assert.deepEqual(r.failed, []);
    assert.equal(fs.readFileSync(path.join(f.B.paths.mcpDir, 'fs.json'), 'utf8'), '{"command":"mine"}', 'yerel dosya değişmedi');
    assert.deepEqual(
      r.created.map((p) => path.relative(f.B.paths.hubRoot, p)).sort(),
      [path.join('agents', 'reviewer.md'), 'catalog.json', path.join('setups', 'web.json')],
    );
    assert.deepEqual(r.entries, [], 'oluşturma → yedek yok');
    assert.ok(!fs.existsSync(path.join(f.B.paths.backupDir, 'journal.jsonl')), 'yevmiyeyi machine sync yazar, applyCarry değil');
  } finally {
    f.cleanup();
  }
});

test('geçersiz kataloglar: repodaki geçersizse katalog hiç getirilmez (dosyalar yine gelir); yereldeki geçersizse dokunulmaz — iki dilde de satır', async () => {
  // Repodaki geçersiz.
  const f = fixture();
  try {
    write(path.join(f.repo, 'catalog.json'), '{ "version": 1, "items": { "skills/good": { "unexpected": 1 } } }');
    const out = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, log: out.log, err: out.err, env: {} }), 0);
    const text = out.text();
    assert.ok(text.includes("catalog.json  not brought — the repository's catalog.json is not valid"), text);
    assert.ok(text.includes('agent    reviewer  (missing here)'), text);
    const aj = collector();
    await machine.cmdMachineSync({ resolved: f.B, dirs: [f.repo], sourceDir: f.repo, apply: true, json: true, log: aj.log, err: aj.err, env: {}, syncImpl: async () => 0 });
    const j = JSON.parse(aj.text());
    assert.equal(j.carry.catalog.status, 'invalid');
    assert.ok(fs.existsSync(path.join(f.B.paths.agentsDir, 'reviewer.md')), 'dosyalar katalogdan bağımsız gelir');
    assert.ok(!fs.existsSync(path.join(f.B.paths.hubRoot, 'catalog.json')), 'geçersiz katalog getirilmedi');
  } finally {
    f.cleanup();
  }
  // Yereldeki geçersiz (TR çıktı).
  const g = fixture({ lang: 'tr' });
  try {
    const broken = '{ "version": 1, "items": nope';
    write(path.join(g.B.paths.hubRoot, 'catalog.json'), broken);
    const out = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: g.B, dirs: [g.repo], sourceDir: g.repo, log: out.log, err: out.err, env: {} }), 0);
    const text = out.text();
    assert.ok(text.includes('Depodan ayrıca:'), text);
    assert.ok(text.includes('catalog.json  dokunulmadı — bu makinedeki dosya geçerli bir katalog değil'), text);
    assert.ok(text.includes('agent    reviewer  (bende yok)'), text);
    const aj = collector();
    await machine.cmdMachineSync({ resolved: g.B, dirs: [g.repo], sourceDir: g.repo, apply: true, json: true, log: aj.log, err: aj.err, env: {}, syncImpl: async () => 0 });
    assert.equal(JSON.parse(aj.text()).carry.catalog.status, 'local-invalid');
    assert.equal(fs.readFileSync(path.join(g.B.paths.hubRoot, 'catalog.json'), 'utf8'), broken, 'bozuk yerel katalog olduğu gibi kaldı');
  } finally {
    g.cleanup();
  }
});
