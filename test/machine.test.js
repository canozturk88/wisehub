'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/config.js');
const machine = require('../src/machine.js');
const fingerprint = require('../src/fingerprint.js');
const sw = require('../src/safe-write.js');
const updates = require('../src/updates.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const noop = () => {};
function collector() {
  const out = [];
  return { out, log: (m) => out.push(String(m)), text: () => out.join('\n') };
}
function tempDir(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

// Geçici HOME'da bir "makine": <home>/hub/{skills,agents,mcp,setups} + kullanıcı config'i.
function makeMachine(homeDir, { lang = 'en', harnessClaude = false, machineConfig = undefined, withClaudeDir = false } = {}) {
  const hubRoot = path.join(homeDir, 'hub');
  for (const d of ['skills', 'agents', 'mcp', 'setups']) fs.mkdirSync(path.join(hubRoot, d), { recursive: true });
  if (withClaudeDir) fs.mkdirSync(path.join(homeDir, '.claude', 'skills'), { recursive: true });
  const userConfig = { version: 1, hub: { root: hubRoot }, lang, harnesses: harnessClaude ? { claude: { enabled: true } } : {} };
  if (machineConfig) userConfig.machine = machineConfig;
  return config.resolveConfigFromUser({ homeDir, userConfig, userConfigPath: path.join(homeDir, '.wise-skill-hub', 'config.json') });
}

function writeSkill(skillsDir, name, { version = null, content = 'x', extra = {} } = {}) {
  const dir = path.join(skillsDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const fm = version ? `---\nname: ${name}\nversion: ${version}\n---\n` : '';
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `${fm}# ${name}\n\n${content}\n`);
  for (const [rel, text] of Object.entries(extra)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}

function fakeState(name, savedAt, extra = {}) {
  return {
    version: 1,
    name,
    slug: machine.slugifyMachineName(name),
    savedAt,
    wisehub: '1.21.0',
    platform: { os: 'win32', arch: 'x64', release: '10.0', node: 'v22.0.0' },
    harnesses: [],
    skills: [],
    agents: [],
    mcp: [],
    setups: [],
    summary: { skills: 0, agents: 0, mcp: 0, setups: 0 },
    ...extra,
  };
}

/**
 * İki makine + paylaşılan repo (geçici HOME'lar).
 *  A "Windows 1": x (yalnız A), s v1.0.0 (+old.txt), s2 sürümsüz, s3 'a3', s4 'same', agents/reviewer.md, claude açık
 *  B "Mac":     z (yalnız B), s v2.0.0 (+new.txt), s2 v1.2.0, s3 'b3', s4 'same', mcp/fs.json, setups/web.json, claude kapalı
 *  repo: her ikisinin push ettiği içerik (x A'dan; z, s, s2, s3, s4 B'den) + machines/windows-1.json, machines/mac.json
 */
function twoMachines() {
  const homes = [tempDir('wsh-machine-a-'), tempDir('wsh-machine-b-'), tempDir('wsh-machine-repo-')];
  const [homeA, homeB, repoHome] = homes;
  const A = makeMachine(homeA, { harnessClaude: true, withClaudeDir: true });
  const B = makeMachine(homeB);
  const repo = path.join(repoHome, 'repo');
  fs.mkdirSync(path.join(repo, 'skills'), { recursive: true });
  writeSkill(A.paths.skillsDir, 'x', { content: 'only-a' });
  writeSkill(A.paths.skillsDir, 's', { version: '1.0.0', content: 'a', extra: { 'old.txt': 'old' } });
  writeSkill(A.paths.skillsDir, 's2', { content: 'a2' });
  writeSkill(A.paths.skillsDir, 's3', { content: 'a3' });
  writeSkill(A.paths.skillsDir, 's4', { content: 'same' });
  writeSkill(B.paths.skillsDir, 'z', { version: '2.1.0', content: 'z' });
  writeSkill(B.paths.skillsDir, 's', { version: '2.0.0', content: 'b', extra: { 'new.txt': 'new' } });
  writeSkill(B.paths.skillsDir, 's2', { version: '1.2.0', content: 'b2' });
  writeSkill(B.paths.skillsDir, 's3', { content: 'b3' });
  writeSkill(B.paths.skillsDir, 's4', { content: 'same' });
  fs.writeFileSync(path.join(A.paths.agentsDir, 'reviewer.md'), '# reviewer');
  fs.writeFileSync(path.join(B.paths.mcpDir, 'fs.json'), '{}');
  fs.writeFileSync(path.join(B.paths.setupsDir, 'web.json'), '{}');
  for (const n of ['x', 's']) fs.mkdirSync(path.join(homeA, '.claude', 'skills', n), { recursive: true });
  fs.cpSync(path.join(A.paths.skillsDir, 'x'), path.join(repo, 'skills', 'x'), { recursive: true });
  for (const n of ['z', 's', 's2', 's3', 's4']) fs.cpSync(path.join(B.paths.skillsDir, n), path.join(repo, 'skills', n), { recursive: true });
  const t0 = new Date('2026-12-27T10:00:00.000Z');
  const t1 = new Date('2026-12-27T11:00:00.000Z');
  assert.equal(machine.cmdMachineSave({ resolved: A, name: 'Windows 1', dir: repo, now: t0, log: noop }), 0);
  assert.equal(machine.cmdMachineSave({ resolved: B, name: 'Mac', dir: repo, now: t1, log: noop }), 0);
  return {
    homeA, homeB, A, B, repo, t0, t1,
    cleanup: () => homes.forEach((h) => rmTree(h)),
  };
}

const names = (list) => list.map((s) => s.name);

// --- slug ---

test('slugifyMachineName: küçük harf, [a-z0-9-], boşluk → -, en fazla 40, geçersiz → ""', () => {
  assert.equal(machine.slugifyMachineName('Windows 1'), 'windows-1');
  assert.equal(machine.slugifyMachineName('  Mac__Book  Pro!! '), 'mac-book-pro');
  assert.equal(machine.slugifyMachineName('İstanbul Örnek'), 'istanbul-ornek');
  assert.equal(machine.slugifyMachineName('---'), '');
  assert.equal(machine.slugifyMachineName('   '), '');
  assert.equal(machine.slugifyMachineName(''), '');
  assert.equal(machine.slugifyMachineName(null), '');
  assert.equal(machine.slugifyMachineName(42), '');
  assert.equal(machine.slugifyMachineName('a'.repeat(100)), 'a'.repeat(40));
  const long = machine.slugifyMachineName('windows machine '.repeat(5));
  assert.ok(long.length <= 40 && !long.endsWith('-') && /^[a-z0-9-]+$/.test(long));
});

// --- durum ---

test('collectMachineState: sayım/hash kararlı, sürüm + catalog meta, hub dışı yol/secret yok', () => {
  const homeDir = tempDir('wsh-machine-state-');
  try {
    const resolved = makeMachine(homeDir, { harnessClaude: true, withClaudeDir: true });
    const xDir = writeSkill(resolved.paths.skillsDir, 'x', { version: '3.1.4', content: 'x' });
    writeSkill(resolved.paths.skillsDir, 'y');
    fs.writeFileSync(path.join(resolved.paths.agentsDir, 'reviewer.md'), 'x');
    fs.writeFileSync(path.join(resolved.paths.agentsDir, 'dev.md'), 'x');
    fs.writeFileSync(path.join(resolved.paths.mcpDir, 'fs.json'), '{}');
    fs.writeFileSync(path.join(resolved.paths.setupsDir, 'web.json'), '{}');
    fs.mkdirSync(path.join(homeDir, '.claude', 'skills', 'x'), { recursive: true });
    fs.writeFileSync(path.join(resolved.paths.hubRoot, 'catalog.json'), JSON.stringify({
      version: 1,
      items: { 'skills/x': { collection: 'Test Col', source: 'https://github.com/acme/skills', sourceVersion: '1.0.0' } },
    }));
    const now = new Date('2026-12-27T10:00:00.000Z');
    const state = machine.collectMachineState({ resolved, name: 'Windows 1', now });
    assert.equal(state.version, 1);
    assert.equal(state.name, 'Windows 1');
    assert.equal(state.slug, 'windows-1');
    assert.equal(state.savedAt, '2026-12-27T10:00:00.000Z');
    assert.deepEqual(state.summary, { skills: 2, agents: 2, mcp: 1, setups: 1 });
    assert.deepEqual(state.agents, ['dev', 'reviewer']);
    assert.deepEqual(state.mcp, ['fs']);
    assert.deepEqual(state.setups, ['web']);
    const x = state.skills.find((s) => s.name === 'x');
    assert.equal(x.sha256, fingerprint.fingerprintDir(xDir));
    assert.equal(x.version, '3.1.4');
    assert.equal(x.collection, 'Test Col');
    assert.equal(x.source, 'https://github.com/acme/skills');
    const y = state.skills.find((s) => s.name === 'y');
    assert.equal(y.version, null);
    assert.equal(y.collection, null);
    assert.equal(y.source, null);
    const claude = state.harnesses.find((h) => h.id === 'claude');
    assert.equal(claude.enabled, true);
    assert.equal(claude.skills, 1);
    assert.equal(state.platform.os, process.platform);
    assert.equal(state.platform.arch, process.arch);
    assert.equal(state.platform.node, process.version);
    assert.match(state.platform.release, /\S/);
    assert.equal(typeof state.wisehub, 'string');
    assert.match(state.wisehub, /^\d+\.\d+\.\d+/);
    // Secret yok, hub dışı yol yok: yalnız ad, sayım, hash.
    const text = JSON.stringify(state);
    assert.ok(!text.includes(path.basename(homeDir)), 'geçici HOME adı durum dosyasına girmemeli');
    assert.ok(!text.includes(JSON.stringify(homeDir).slice(1, -1)), 'hub dışı mutlak yol yazılmamalı');
    assert.deepEqual(Object.keys(state).sort(), [
      'agents', 'harnesses', 'mcp', 'name', 'platform', 'savedAt', 'setups', 'skills', 'slug', 'summary', 'version', 'wisehub',
    ].sort());
    // Kararlı: aynı içerik → aynı hash; içerik değişince hash değişir.
    const again = machine.collectMachineState({ resolved, name: 'Windows 1', now: new Date(now.getTime() + 1000) });
    assert.equal(again.savedAt, '2026-12-27T10:00:01.000Z');
    assert.deepEqual(again.skills, state.skills);
    writeSkill(resolved.paths.skillsDir, 'x', { version: '3.1.4', content: 'changed' });
    assert.notEqual(machine.collectMachineState({ resolved, name: 'Windows 1' }).skills.find((s) => s.name === 'x').sha256, x.sha256);
  } finally {
    rmTree(homeDir);
  }
});

test('writeMachineState: created → unchanged (yalnız savedAt) → updated; dosya <dir>/machines/<slug>.json', () => {
  const dir = tempDir('wsh-machine-dir-');
  try {
    const w1 = machine.writeMachineState({ dir, state: fakeState('Windows 1', '2026-12-27T10:00:00.000Z') });
    assert.equal(w1.action, 'created');
    assert.equal(w1.file, path.join(dir, 'machines', 'windows-1.json'));
    const w2 = machine.writeMachineState({ dir, state: fakeState('Windows 1', '2026-12-27T11:00:00.000Z') });
    assert.equal(w2.action, 'unchanged');
    assert.equal(JSON.parse(fs.readFileSync(w1.file, 'utf8')).savedAt, '2026-12-27T10:00:00.000Z', 'unchanged dosyaya dokunmaz');
    const w3 = machine.writeMachineState({ dir, state: fakeState('Windows 1', '2026-12-27T12:00:00.000Z', { agents: ['a'] }) });
    assert.equal(w3.action, 'updated');
    const stored = JSON.parse(fs.readFileSync(w1.file, 'utf8'));
    assert.deepEqual(stored.agents, ['a']);
    assert.equal(stored.savedAt, '2026-12-27T12:00:00.000Z');
    assert.throws(() => machine.writeMachineState({ dir, state: { name: '!!!' } }), (e) => e.code === 'EMACHINE');
    assert.throws(() => machine.writeMachineState({ state: fakeState('x', '') }), (e) => e.code === 'EMACHINE');
  } finally {
    rmTree(dir);
  }
});

test('listMachineStates: çoklu dizin (sonraki kazanır), en yeni önce, geçersiz dosya → warnings', () => {
  const d1 = tempDir('wsh-machine-l1-');
  const d2 = tempDir('wsh-machine-l2-');
  try {
    machine.writeMachineState({ dir: d1, state: fakeState('Windows 1', '2026-12-27T10:00:00.000Z') });
    machine.writeMachineState({ dir: d1, state: fakeState('Mac', '2026-12-27T11:00:00.000Z') });
    fs.mkdirSync(path.join(d1, 'machines'), { recursive: true });
    fs.writeFileSync(path.join(d1, 'machines', 'broken.json'), '{ bad');
    fs.writeFileSync(path.join(d1, 'machines', 'v2.json'), JSON.stringify({ version: 2, name: 'x', slug: 'x' }));
    fs.writeFileSync(path.join(d1, 'machines', 'notes.txt'), 'ignore me');
    machine.writeMachineState({ dir: d2, state: fakeState('Windows 1', '2026-12-27T12:00:00.000Z', { name: 'Windows One' }) });
    const { states, warnings } = machine.listMachineStates({ dirs: [d1, d2, path.join(d1, 'missing')] });
    assert.deepEqual(states.map((s) => s.slug), ['windows-1', 'mac'], 'en yeni önce');
    assert.equal(states[0].name, 'Windows One', 'sonraki dizin aynı slug\'ı ezer');
    assert.equal(states[0].file, path.join(d2, 'machines', 'windows-1.json'));
    assert.equal(states[1].summary.skills, 0);
    assert.equal(warnings.length, 2);
    assert.deepEqual(warnings.map((w) => w.error).sort(), ['invalid-json', 'unsupported-version']);
    assert.deepEqual(machine.listMachineStates({ dirs: [] }), { states: [], warnings: [] });
    assert.deepEqual(machine.listMachineStates({ dirs: [path.join(d1, 'nope')] }).states, []);
  } finally {
    rmTree(d1);
    rmTree(d2);
  }
});

// --- config ---

test('config: machine bölümü yalnız kullanıcı config\'inden, ECONFIG doğrulaması, reposDir/machineStateFile yolları', () => {
  const homeDir = tempDir('wsh-machine-cfg-');
  try {
    const paths = config.configPaths({ homeDir, hubRoot: path.join(homeDir, 'hub') });
    assert.equal(paths.reposDir, path.join(homeDir, '.wise-skill-hub', 'repos'));
    assert.equal(paths.machineStateFile, path.join(homeDir, '.wise-skill-hub', 'machine.json'));
    const legacy = config.mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir });
    assert.deepEqual(legacy.machine, { name: null, repo: null, branch: null, exclude: [] });
    const fromHub = config.mergeConfig({ legacy: false, hubConfig: { machine: { name: 'from-hub' } }, userConfig: {}, homeDir });
    assert.equal(fromHub.machine.name, null, 'hub.json asla makine adı vermez');
    const user = config.mergeConfig({ legacy: false, hubConfig: null, userConfig: { machine: { name: '  Linux Box ', repo: '', branch: 'main' } }, homeDir });
    assert.deepEqual(user.machine, { name: 'Linux Box', repo: null, branch: 'main', exclude: [] });
    assert.throws(() => config.mergeConfig({ legacy: false, hubConfig: null, userConfig: { machine: { name: 5 } }, homeDir }), (e) => e.code === 'ECONFIG' && /machine\.name/.test(e.message));
    assert.throws(() => config.mergeConfig({ legacy: false, hubConfig: null, userConfig: { machine: 'x' }, homeDir }), (e) => e.code === 'ECONFIG' && /"machine"/.test(e.message));
    // Gerçek config hattı: config.json → resolveConfig
    fs.mkdirSync(path.join(homeDir, '.wise-skill-hub'), { recursive: true });
    fs.writeFileSync(path.join(homeDir, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: path.join(homeDir, 'hub') }, machine: { name: 'Mac' } }));
    const resolved = config.resolveConfig({ homeDir });
    assert.equal(resolved.config.machine.name, 'Mac');
    assert.equal(resolved.paths.machineStateFile, path.join(homeDir, '.wise-skill-hub', 'machine.json'));
  } finally {
    rmTree(homeDir);
  }
});

// --- save / list ---

test('cmdMachineSave: ad config\'ten, kimlik dosyası, unchanged, JSON, geçersiz ad → 1, önizleme yazmaz', () => {
  const homeDir = tempDir('wsh-machine-save-');
  try {
    const resolved = makeMachine(homeDir, { machineConfig: { name: 'Linux Box', repo: 'https://github.com/acme/hub', branch: 'main' } });
    writeSkill(resolved.paths.skillsDir, 'a');
    const now = new Date('2026-12-27T10:00:00.000Z');
    const out = collector();
    assert.equal(machine.cmdMachineSave({ resolved, log: out.log, now }), 0);
    const file = path.join(resolved.paths.hubRoot, 'machines', 'linux-box.json');
    assert.ok(fs.existsSync(file));
    const identity = JSON.parse(fs.readFileSync(resolved.paths.machineStateFile, 'utf8'));
    assert.deepEqual(identity, { version: 1, name: 'Linux Box', slug: 'linux-box', savedAt: now.toISOString() });
    assert.ok(out.text().includes('Saved new machine state'));
    assert.ok(out.text().includes('linux-box.json'));
    assert.ok(out.text().includes('skills 1'));
    assert.equal(machine.readLocalIdentity(resolved).slug, 'linux-box');
    assert.equal(machine.localMachineSlug(resolved), 'linux-box');
    assert.equal(machine.localMachineName(resolved), 'Linux Box');
    // Tekrar: yalnız savedAt farklı → unchanged
    const again = collector();
    assert.equal(machine.cmdMachineSave({ resolved, log: again.log, now: new Date(now.getTime() + 60000) }), 0);
    assert.ok(again.text().includes('Machine state unchanged'));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).savedAt, now.toISOString());
    // JSON
    const json = collector();
    assert.equal(machine.cmdMachineSave({ resolved, json: true, log: json.log, now }), 0);
    const parsed = JSON.parse(json.text());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.action, 'unchanged');
    assert.equal(parsed.slug, 'linux-box');
    assert.deepEqual(parsed.summary, { skills: 1, agents: 0, mcp: 0, setups: 0 });
    // Geçersiz ad
    const bad = collector();
    const errOut = collector();
    assert.equal(machine.cmdMachineSave({ resolved, name: '!!!', log: bad.log, err: errOut.log }), 1);
    assert.ok(errOut.text().includes('Invalid machine name'));
    assert.equal(bad.out.length, 0);
    // Önizleme: hiçbir şey yazmaz
    const prev = collector();
    assert.equal(machine.cmdMachineSave({ resolved, name: 'Preview', apply: false, log: prev.log }), 0);
    assert.ok(prev.text().includes('Preview only'));
    assert.ok(!fs.existsSync(path.join(resolved.paths.hubRoot, 'machines', 'preview.json')));
    // Türkçe
    const tr = collector();
    assert.equal(machine.cmdMachineSave({ resolved: { ...resolved, config: { ...resolved.config, lang: 'tr' } }, name: 'Mac', dir: resolved.paths.hubRoot, log: tr.log, now }), 0);
    assert.ok(tr.text().includes('Yeni makine durumu kaydedildi'));
  } finally {
    rmTree(homeDir);
  }
});

test('cmdMachineList: insan + JSON, yerel makine işaretli, geçersiz dosya uyarısı', () => {
  const m = twoMachines();
  try {
    fs.writeFileSync(path.join(m.repo, 'machines', 'broken.json'), '{ nope');
    const out = collector();
    assert.equal(machine.cmdMachineList({ resolved: m.A, dirs: [m.repo], log: out.log }), 0);
    const text = out.text();
    assert.ok(text.includes('Saved machines (2):'));
    const winLine = m.A.paths ? text.split('\n').find((l) => l.includes('windows-1')) : null;
    assert.ok(winLine && winLine.includes('<- this machine'), 'yerel makine işaretlenmeli');
    const macLine = text.split('\n').find((l) => l.includes('(mac)'));
    assert.ok(macLine && !macLine.includes('<- this machine'));
    assert.ok(text.indexOf('(mac)') < text.indexOf('(windows-1)'), 'en yeni önce');
    assert.ok(text.includes('invalid machine state') && text.includes('broken.json'));
    const json = collector();
    assert.equal(machine.cmdMachineList({ resolved: m.A, dirs: [m.repo], json: true, log: json.log }), 0);
    const parsed = JSON.parse(json.text());
    assert.equal(parsed.local, 'windows-1');
    assert.deepEqual(parsed.machines.map((s) => [s.slug, s.local]), [['mac', false], ['windows-1', true]]);
    assert.equal(parsed.warnings.length, 1);
    // Boş
    const empty = collector();
    machine.cmdMachineList({ resolved: m.B, dirs: [path.join(m.repo, 'empty')], log: empty.log });
    assert.ok(empty.text().includes('No saved machines under'));
  } finally {
    m.cleanup();
  }
});

// --- compare ---

test('planMachineCompare: iki yönde simetrik — install ↔ onlyHere yer değiştirir; update/ahead/conflict/same sürüme göre', () => {
  const m = twoMachines();
  try {
    const { states } = machine.listMachineStates({ dirs: [m.repo] });
    const mac = states.find((s) => s.slug === 'mac');
    const win = states.find((s) => s.slug === 'windows-1');
    assert.ok(mac && win);

    const aVsMac = machine.planMachineCompare({ resolved: m.A, other: mac, dirs: [m.repo], sourceDir: m.repo, now: m.t1 });
    assert.equal(aVsMac.ok, true);
    assert.equal(aVsMac.here.slug, 'windows-1');
    assert.equal(aVsMac.there.slug, 'mac');
    assert.deepEqual(names(aVsMac.skills.install), ['z']);
    assert.equal(aVsMac.skills.install[0].available, true, 'z repo\'da mevcut → kurulabilir');
    assert.equal(aVsMac.skills.install[0].version, '2.1.0');
    assert.equal(aVsMac.skills.install[0].here, null);
    assert.deepEqual(names(aVsMac.skills.update), ['s', 's2'], 's: 2.0.0 > 1.0.0; s2: burada sürüm yok, orada var');
    assert.equal(aVsMac.skills.update[0].here.version, '1.0.0');
    assert.equal(aVsMac.skills.update[0].there.version, '2.0.0');
    assert.deepEqual(names(aVsMac.skills.ahead), []);
    assert.deepEqual(names(aVsMac.skills.conflict), ['s3'], 'farklı içerik, iki tarafta da sürüm yok');
    assert.deepEqual(names(aVsMac.skills.same), ['s4']);
    assert.deepEqual(names(aVsMac.skills.onlyHere), ['x']);
    assert.deepEqual(aVsMac.summary, { install: 1, update: 2, ahead: 0, conflict: 1, onlyHere: 1 });
    assert.deepEqual(aVsMac.agents, { missingHere: [], missingThere: ['reviewer'] });
    assert.deepEqual(aVsMac.mcp, { missingHere: ['fs'], missingThere: [] });
    assert.deepEqual(aVsMac.setups, { missingHere: ['web'], missingThere: [] });
    assert.deepEqual(aVsMac.harnesses, { claude: { here: true, there: false } });
    assert.deepEqual(aVsMac.osNotes, [], 'aynı işletim sistemi → not yok');
    assert.equal(aVsMac.outdated, undefined);
    assert.equal(aVsMac.platform.here.os, process.platform);
    assert.equal(aVsMac.sourceDir, m.repo);

    const bVsWin = machine.planMachineCompare({ resolved: m.B, other: win, dirs: [m.repo], sourceDir: m.repo, now: m.t1 });
    assert.equal(bVsWin.here.slug, 'mac');
    assert.equal(bVsWin.there.slug, 'windows-1');
    assert.deepEqual(names(bVsWin.skills.install), ['x']);
    assert.equal(bVsWin.skills.install[0].available, true);
    assert.deepEqual(names(bVsWin.skills.onlyHere), ['z']);
    assert.deepEqual(names(bVsWin.skills.update), []);
    assert.deepEqual(names(bVsWin.skills.ahead), ['s', 's2'], 'ters yönde: bende daha yeni');
    assert.deepEqual(names(bVsWin.skills.conflict), ['s3']);
    assert.deepEqual(names(bVsWin.skills.same), ['s4']);
    assert.deepEqual(bVsWin.agents, { missingHere: ['reviewer'], missingThere: [] });
    assert.deepEqual(bVsWin.harnesses, { claude: { here: false, there: true } });
    assert.deepEqual(bVsMacAndWinSymmetry(aVsMac, bVsWin), true);
    // Kaynakta içeriği olmayan install
    const emptySource = path.join(m.repo, 'empty-source');
    fs.mkdirSync(emptySource, { recursive: true });
    const bNoSource = machine.planMachineCompare({ resolved: m.B, other: win, dirs: [m.repo], sourceDir: emptySource });
    assert.equal(bNoSource.skills.install[0].available, false);
    assert.equal(bNoSource.skills.install[0].source, null);
    // Geçersiz other
    assert.throws(() => machine.planMachineCompare({ resolved: m.A, other: { version: 2 } }), (e) => e.code === 'EMACHINE');
  } finally {
    m.cleanup();
  }
});

function bVsMacAndWinSymmetry(a, b) {
  // A'da install = B'de onlyHere; A'da update = B'de ahead; conflict/same iki yönde aynı
  return JSON.stringify(names(a.skills.install)) === JSON.stringify(names(b.skills.onlyHere))
    && JSON.stringify(names(a.skills.onlyHere)) === JSON.stringify(names(b.skills.install))
    && JSON.stringify(names(a.skills.update)) === JSON.stringify(names(b.skills.ahead))
    && JSON.stringify(names(a.skills.conflict)) === JSON.stringify(names(b.skills.conflict))
    && JSON.stringify(names(a.skills.same)) === JSON.stringify(names(b.skills.same));
}

test('planMachineCompare: osNotes yalnız platform farklıysa; outdated (checkUpstream) eklemeli ve hataya dayanıklı', () => {
  const m = twoMachines();
  try {
    const { states } = machine.listMachineStates({ dirs: [m.repo] });
    const mac = states.find((s) => s.slug === 'mac');
    const otherOs = process.platform === 'darwin' ? 'linux' : 'darwin';
    const foreign = { ...mac, platform: { ...mac.platform, os: otherOs, arch: 'arm64' } };
    const plan = machine.planMachineCompare({ resolved: m.A, other: foreign });
    assert.deepEqual(plan.osNotes, [...machine.OS_NOTE_CODES]);
    assert.ok(plan.osNotes.includes('link-type') && plan.osNotes.includes('case-fs'));
    assert.deepEqual(plan.platform, { here: { os: process.platform, arch: process.arch }, there: { os: otherOs, arch: 'arm64' } });
    const sections = machine.buildSections({ lang: 'en', T: (k, p) => require('../src/messages.js').t('en', k, p || {}) }, plan);
    const osSection = sections.find((s) => s.title.startsWith('OS notes'));
    assert.ok(osSection && osSection.lines.some((l) => l.includes('junction')));
    assert.equal(machine.planMachineCompare({ resolved: m.A, other: mac }).osNotes.length, 0);
    // checkUpstream: önbellek yok → ok:false (susmaz), plan yine döner
    const noCache = machine.planMachineCompare({ resolved: m.A, other: mac, checkUpstream: true });
    assert.equal(noCache.outdated.source, 'cache');
    assert.equal(noCache.outdated.ok, false);
    assert.equal(noCache.ok, true);
    // Önceden hesaplanmış sonuç olduğu gibi geçer
    const pre = { source: 'live', ok: true, summary: { sourcesOutdated: 2 }, outdated: true };
    assert.equal(machine.planMachineCompare({ resolved: m.A, other: mac, checkUpstream: pre }).outdated, pre);
    // Önbellek dosyası varsa okunur
    const cacheFile = updates.checkCachePath(m.A);
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ generatedAt: m.t1.toISOString(), summary: { sourcesChecked: 3, sourcesOutdated: 1 }, outdated: { a: true } }));
    const cached = machine.planMachineCompare({ resolved: m.A, other: mac, checkUpstream: true });
    assert.equal(cached.outdated.ok, true);
    assert.equal(cached.outdated.summary.sourcesOutdated, 1);
    assert.equal(cached.outdated.generatedAt, m.t1.toISOString());
  } finally {
    m.cleanup();
  }
});

test('displayPath: ev dizininin altındaki yollar `~` ile gösterilir; dışındakiler olduğu gibi kalır, boş değer boş', () => {
  const home = path.join(path.parse(process.cwd()).root, 'users', 'ann');
  const inside = path.join(home, '.wise-skill-hub', 'repos', 'you-ai-hub');
  assert.equal(machine.displayPath(inside, home), path.join('~', '.wise-skill-hub', 'repos', 'you-ai-hub'));
  assert.equal(machine.displayPath(home, home), '~');
  const sibling = path.join(home, '..', 'bob', 'hub');
  assert.equal(machine.displayPath(sibling, home), sibling, 'ev dizininin dışı: dokunulmaz');
  assert.equal(machine.displayPath(null, home), '');
  assert.equal(machine.displayPath(inside, null), machine.displayPath(inside, os.homedir()), 'home yoksa gerçek ev dizini');
});

test('cmdMachineCompare: varsayılan hedef en son kaydedilen diğer makine; JSON, --md, --all, bilinmeyen hedef → 1, TR, --check-upstream', async () => {
  const m = twoMachines();
  try {
    const out = collector();
    assert.equal(await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, log: out.log }), 0);
    const text = out.text();
    assert.ok(text.includes('Comparing with Mac (mac, saved 2026-12-27T11:00:00.000Z'));
    assert.ok(text.includes('To install (1)'), 'bölüm başlıkları dil ayarını izler (en)');
    assert.ok(!text.includes('Kurulacak'), 'İngilizce raporda Türkçe başlık yok');
    assert.ok(text.includes('  z  v2.1.0  ready to install from ' + m.repo));
    assert.ok(text.includes('To update (2)'));
    assert.ok(text.includes('  s  v1.0.0 -> v2.0.0'));
    assert.ok(text.includes('  s2  no version -> v1.2.0'));
    assert.ok(text.includes('Only here (1)'));
    assert.ok(text.includes('Differs — needs a decision (1)'));
    assert.ok(text.includes('wisehub machine sync "Mac"'));
    assert.ok(text.includes('wisehub machine push --apply'), 'only-here ipucu: içerik machine push --apply ile paylaşılır');
    assert.ok(text.includes('only here: reviewer') && text.includes('only on Mac: fs') && text.includes('only on Mac: web'));
    assert.ok(text.includes('claude: here enabled, there disabled'));
    assert.ok(!text.includes('OS notes'));
    // JSON: tek hedef → plan nesnesi
    const json = collector();
    assert.equal(await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, json: true, log: json.log }), 0);
    const parsed = JSON.parse(json.text());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.there.slug, 'mac');
    assert.deepEqual(parsed.summary, { install: 1, update: 2, ahead: 0, conflict: 1, onlyHere: 1 });
    // Belirli hedef: ad veya slug, B'den Windows 1'e
    const byName = collector();
    assert.equal(await machine.cmdMachineCompare({ resolved: m.B, dirs: [m.repo], sourceDir: m.repo, target: 'Windows 1', log: byName.log }), 0);
    assert.ok(byName.text().includes('Comparing with Windows 1 (windows-1'));
    assert.ok(byName.text().includes('Newer here (2)'));
    assert.ok(byName.text().includes('then wisehub machine pull on Windows 1'), byName.text());
    assert.ok(byName.text().includes('wisehub machine sync "Windows 1"'));
    // --all
    const all = collector();
    assert.equal(await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, target: '*all*', json: true, log: all.log }), 0);
    const allParsed = JSON.parse(all.text());
    assert.equal(allParsed.comparisons.length, 1, 'yerel makine hariç');
    const allHuman = collector();
    await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, target: '*all*', log: allHuman.log });
    assert.ok(allHuman.text().includes('=== Mac (mac) ==='));
    // Bilinmeyen hedef → 1
    const errOut = collector();
    assert.equal(await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], target: 'nope', log: noop, err: errOut.log }), 1);
    assert.ok(errOut.text().includes('No machine named "nope"'));
    // --md
    const mdFile = path.join(m.repo, 'compare.md');
    const mdOut = collector();
    assert.equal(await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, md: mdFile, log: mdOut.log }), 0);
    const md = fs.readFileSync(mdFile, 'utf8');
    assert.ok(md.startsWith('# Machine comparison: Windows 1 -> Mac'));
    assert.ok(md.includes('## To install (1)'));
    assert.ok(md.includes('- z  v2.1.0  ready to install from'));
    assert.ok(md.includes('## Differs — needs a decision (1)'));
    assert.ok(mdOut.text().includes('Markdown report written to'));
    // Türkçe: bölüm başlıkları da Türkçe
    const tr = collector();
    await machine.cmdMachineCompare({ resolved: { ...m.A, config: { ...m.A.config, lang: 'tr' } }, dirs: [m.repo], sourceDir: m.repo, log: tr.log });
    assert.ok(tr.text().includes('Mac ile karşılaştırılıyor'));
    assert.ok(tr.text().includes('yalnız bende') && tr.text().includes('yalnız Mac üzerinde'));
    for (const title of ['Kurulacak (1)', 'Güncellenecek (2)', 'Sadece bende var (1)', 'Farklı — karar gerekli (1)']) {
      assert.ok(tr.text().includes(title), `Türkçe başlık yok: ${title}\n${tr.text()}`);
    }
    assert.ok(!tr.text().includes('To install'), 'Türkçe raporda İngilizce başlık yok');
    assert.ok(tr.text().includes("wisehub machine push --apply  (bu makinenin içeriğini paylaşılan hub'a gönderir)"), tr.text());
    // Türkçe, diğer yön (Mac → Windows 1): "Bende daha yeni" + ipucu
    const trAhead = collector();
    await machine.cmdMachineCompare({ resolved: { ...m.B, config: { ...m.B.config, lang: 'tr' } }, dirs: [m.repo], sourceDir: m.repo, target: 'Windows 1', log: trAhead.log });
    assert.ok(trAhead.text().includes('Bende daha yeni (2)'), trAhead.text());
    assert.ok(trAhead.text().includes('burada wisehub machine push --apply, sonra Windows 1 üzerinde wisehub machine pull'), trAhead.text());
    // --check-upstream: catalog yok → ağ yok, sonuç eklenir, çıkış 0
    const up = collector();
    assert.equal(await machine.cmdMachineCompare({
      resolved: m.A, dirs: [m.repo], sourceDir: m.repo, checkUpstream: true, json: true, log: up.log,
      fetchImpl: async () => { throw new Error('offline'); },
    }), 0);
    const upParsed = JSON.parse(up.text());
    assert.equal(upParsed.outdated.source, 'live');
    assert.equal(upParsed.outdated.ok, true);
    assert.equal(upParsed.outdated.outdated, false);
    const upHuman = collector();
    await machine.cmdMachineCompare({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, checkUpstream: true, log: upHuman.log, fetchImpl: async () => { throw new Error('offline'); } });
    assert.ok(upHuman.text().includes('Upstream: all catalog sources are up to date.'));
    // Başka makine yoksa: mesaj, çıkış 0
    const none = collector();
    const emptyRepo = path.join(m.repo, 'none');
    fs.mkdirSync(emptyRepo, { recursive: true });
    assert.equal(await machine.cmdMachineCompare({ resolved: m.A, dirs: [emptyRepo], sourceDir: emptyRepo, log: none.log }), 0);
    assert.ok(none.text().includes('No other machine found'));
  } finally {
    m.cleanup();
  }
});

// --- sync ---

test('planMachineSync: yalnız available install + update (+conflict ile force); diğerleri gerekçeli atlanır; kaynak=hedef korunur', () => {
  const m = twoMachines();
  try {
    const { states } = machine.listMachineStates({ dirs: [m.repo] });
    const mac = states.find((s) => s.slug === 'mac');
    const plan = machine.planMachineCompare({ resolved: m.A, other: mac, dirs: [m.repo], sourceDir: m.repo });
    const syncPlan = machine.planMachineSync(plan, { resolved: m.A, sourceDir: m.repo });
    assert.equal(syncPlan.ok, true);
    assert.equal(syncPlan.target, 'mac');
    assert.deepEqual(syncPlan.actions.map((a) => [a.kind, a.name, a.reason]), [
      ['install', 'z', 'missing-here'],
      ['update', 's', 'newer-there'],
      ['update', 's2', 'newer-there'],
    ]);
    assert.deepEqual(syncPlan.skipped, [{ kind: 'update', name: 's3', reason: 'conflict' }]);
    assert.equal(syncPlan.actions[0].from, path.join(m.repo, 'skills', 'z'));
    assert.equal(syncPlan.actions[0].target, path.join(m.A.paths.skillsDir, 'z'));
    // force: conflict de eyleme dönüşür
    const forced = machine.planMachineSync(plan, { resolved: m.A, sourceDir: m.repo, force: true });
    assert.deepEqual(forced.actions.map((a) => [a.kind, a.name, a.reason]), [
      ['install', 'z', 'missing-here'],
      ['update', 's', 'newer-there'],
      ['update', 's2', 'newer-there'],
      ['update', 's3', 'forced-conflict'],
    ]);
    assert.deepEqual(forced.skipped, []);
    // İçerik kaynakta yok → atlanır
    const emptySource = path.join(m.repo, 'empty-source');
    fs.mkdirSync(emptySource, { recursive: true });
    const noSource = machine.planMachineSync(machine.planMachineCompare({ resolved: m.A, other: mac, sourceDir: emptySource }), { resolved: m.A, sourceDir: emptySource });
    assert.deepEqual(noSource.actions.map((a) => a.name), []);
    assert.deepEqual(noSource.skipped.map((s) => [s.name, s.reason]), [['z', 'not-available'], ['s', 'source-unsafe'], ['s2', 'source-unsafe'], ['s3', 'conflict']]);
    // Kaynak = hub kökü (hedefin kendisi) → dokunulmaz
    const sameSource = machine.planMachineSync(machine.planMachineCompare({ resolved: m.A, other: mac, sourceDir: m.A.paths.hubRoot }), { resolved: m.A, sourceDir: m.A.paths.hubRoot });
    assert.deepEqual(sameSource.actions, []);
    assert.ok(sameSource.skipped.some((s) => s.name === 's' && s.reason === 'source-is-target'));
    // ters yönde (B): ahead → push için atlanır
    const win = states.find((s) => s.slug === 'windows-1');
    const bPlan = machine.planMachineSync(machine.planMachineCompare({ resolved: m.B, other: win, sourceDir: m.repo }), { resolved: m.B, sourceDir: m.repo });
    assert.deepEqual(bPlan.actions.map((a) => [a.kind, a.name]), [['install', 'x']]);
    assert.deepEqual(bPlan.skipped.map((s) => [s.kind, s.name, s.reason]), [['update', 's3', 'conflict'], ['push', 's', 'ahead'], ['push', 's2', 'ahead']]);
    assert.throws(() => machine.planMachineSync(null, { resolved: m.A }), (e) => e.code === 'EMACHINE');
  } finally {
    m.cleanup();
  }
});

test('cmdMachineSync: önizleme hiçbir şey yazmaz; --apply kur/güncelle, eskiler yedeklenir, tek günlük kaydı, syncImpl çağrılır, hiçbir şey silinmez', async () => {
  const m = twoMachines();
  try {
    // Önizleme
    const prev = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, log: prev.log }), 0);
    assert.ok(prev.text().includes('Machine sync with Mac (mac)'));
    assert.ok(prev.text().includes('  install  z  (missing here)'));
    assert.ok(prev.text().includes('  update   s  (newer there)'));
    assert.ok(prev.text().includes('  skip   s3  (conflict'));
    assert.ok(prev.text().includes('wisehub machine sync "Mac" --apply'));
    assert.ok(!fs.existsSync(path.join(m.A.paths.skillsDir, 'z')));
    assert.ok(fs.existsSync(path.join(m.A.paths.skillsDir, 's', 'old.txt')));
    assert.equal(sw.readJournal({ backupDir: m.A.paths.backupDir }).entries.length, 0);
    const prevJson = collector();
    await machine.cmdMachineSync({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, json: true, log: prevJson.log });
    const pj = JSON.parse(prevJson.text());
    assert.equal(pj.applied, false);
    assert.deepEqual(pj.actions.map((a) => [a.kind, a.name]), [['install', 'z'], ['update', 's'], ['update', 's2']]);

    // Uygulama
    let implCalls = 0;
    const syncImpl = async ({ resolved, log }) => { implCalls += 1; assert.equal(resolved, m.A); assert.equal(typeof log, 'function'); return 0; };
    const out = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, target: 'mac', apply: true, log: out.log, syncImpl }), 0);
    assert.equal(implCalls, 1);
    const text = out.text();
    assert.ok(text.includes('updated, backup'));
    assert.ok(text.includes('Applied 3 action(s), 0 failed, 1 skipped'));
    assert.ok(text.includes('wisehub backup undo'));
    // Kurulan: z, B ile aynı hash
    assert.equal(fingerprint.fingerprintDir(path.join(m.A.paths.skillsDir, 'z')), fingerprint.fingerprintDir(path.join(m.B.paths.skillsDir, 'z')));
    // Güncellenen: s → B'nin içeriği; kaynakta olmayan old.txt kaldırıldı, yedekte duruyor
    assert.equal(fingerprint.fingerprintDir(path.join(m.A.paths.skillsDir, 's')), fingerprint.fingerprintDir(path.join(m.B.paths.skillsDir, 's')));
    assert.ok(fs.existsSync(path.join(m.A.paths.skillsDir, 's', 'new.txt')));
    assert.ok(!fs.existsSync(path.join(m.A.paths.skillsDir, 's', 'old.txt')));
    assert.ok(fs.existsSync(path.join(m.A.paths.backupDir, 'machine', 's', 'old.txt')));
    assert.ok(fs.existsSync(path.join(m.A.paths.backupDir, 'machine', 's2', 'SKILL.md')));
    assert.equal(fingerprint.fingerprintDir(path.join(m.A.paths.skillsDir, 's2')), fingerprint.fingerprintDir(path.join(m.B.paths.skillsDir, 's2')));
    // Dokunulmayanlar
    assert.equal(fs.readFileSync(path.join(m.A.paths.skillsDir, 'x', 'SKILL.md'), 'utf8'), '# x\n\nonly-a\n');
    assert.equal(fs.readFileSync(path.join(m.A.paths.skillsDir, 's3', 'SKILL.md'), 'utf8'), '# s3\n\na3\n');
    assert.equal(fs.readFileSync(path.join(m.A.paths.skillsDir, 's4', 'SKILL.md'), 'utf8'), '# s4\n\nsame\n');
    assert.ok(fs.existsSync(path.join(m.A.paths.agentsDir, 'reviewer.md')));
    assert.deepEqual(fs.readdirSync(m.A.paths.skillsDir).sort(), ['s', 's2', 's3', 's4', 'x', 'z'].sort());
    // Tek günlük kaydı
    const journal = sw.readJournal({ backupDir: m.A.paths.backupDir });
    assert.equal(journal.entries.length, 1);
    assert.equal(journal.entries[0].command, 'machine sync');
    assert.equal(journal.entries[0].machine, 'mac');
    assert.deepEqual(journal.entries[0].entries.map((e) => path.basename(e.original)).sort(), ['s', 's2']);
    assert.deepEqual(journal.entries[0].created, [path.join(m.A.paths.skillsDir, 'z')]);
    for (const e of journal.entries[0].entries) assert.ok(fs.existsSync(e.backup));
    // Yeniden karşılaştır: kur/güncelle kalmadı
    const { states } = machine.listMachineStates({ dirs: [m.repo] });
    const mac = states.find((s) => s.slug === 'mac');
    const after = machine.planMachineCompare({ resolved: m.A, other: mac, dirs: [m.repo], sourceDir: m.repo });
    assert.deepEqual(names(after.skills.install), []);
    assert.deepEqual(names(after.skills.update), []);
    assert.deepEqual(names(after.skills.same), ['s', 's2', 's4', 'z']);
    assert.deepEqual(names(after.skills.conflict), ['s3']);
    assert.deepEqual(names(after.skills.onlyHere), ['x']);

    // --force: conflict de güncellenir (yedeklenerek)
    const forcedOut = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, force: true, apply: true, log: forcedOut.log, syncImpl }), 0);
    assert.equal(fs.readFileSync(path.join(m.A.paths.skillsDir, 's3', 'SKILL.md'), 'utf8'), '# s3\n\nb3\n');
    assert.ok(fs.existsSync(path.join(m.A.paths.backupDir, 'machine', 's3', 'SKILL.md')));
    assert.equal(sw.readJournal({ backupDir: m.A.paths.backupDir }).entries.length, 2);
    assert.equal(implCalls, 2);
    // Yeniden sync: yapacak bir şey yok → syncImpl çağrılmaz
    const nothing = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.A, dirs: [m.repo], sourceDir: m.repo, apply: true, log: nothing.log, syncImpl }), 0);
    assert.equal(implCalls, 2);
    assert.ok(nothing.text().includes('Nothing to sync.'));
    assert.ok(nothing.text().includes('Applied 0 action(s)'));
  } finally {
    m.cleanup();
  }
});

test('cmdMachineSync: içeriği kaynakta olmayan install atlanır (hiçbir şey oluşturulmaz), syncImpl çağrılmaz, --all reddedilir', async () => {
  const m = twoMachines();
  try {
    const emptySource = path.join(m.repo, 'empty-source');
    fs.mkdirSync(emptySource, { recursive: true });
    let implCalls = 0;
    const syncImpl = async () => { implCalls += 1; return 0; };
    const out = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.B, dirs: [m.repo], sourceDir: emptySource, target: 'windows-1', apply: true, log: out.log, syncImpl }), 0);
    assert.equal(implCalls, 0);
    assert.ok(!fs.existsSync(path.join(m.B.paths.skillsDir, 'x')));
    assert.ok(out.text().includes('content only on the other machine'));
    assert.equal(sw.readJournal({ backupDir: m.B.paths.backupDir }).entries.length, 0);
    const all = collector();
    const errOut = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.B, dirs: [m.repo], sourceDir: m.repo, target: '*all*', log: all.log, err: errOut.log }), 1);
    assert.ok(errOut.text().includes('no --all'));
    const unknown = collector();
    const errUnknown = collector();
    assert.equal(await machine.cmdMachineSync({ resolved: m.B, dirs: [m.repo], sourceDir: m.repo, target: 'nope', log: unknown.log, err: errUnknown.log }), 1);
    assert.ok(errUnknown.text().includes('No machine named "nope"'));
  } finally {
    m.cleanup();
  }
});

test('planMachineCompare: hereState iki kayıtlı durumu karşılaştırır, geçersiz hereState reddedilir', () => {
  const m = twoMachines();
  try {
    const { states } = machine.listMachineStates({ dirs: [m.repo] });
    const mac = states.find((s) => s.slug === 'mac');
    const win = states.find((s) => s.slug === 'windows-1');
    const live = machine.planMachineCompare({ resolved: m.B, other: win, dirs: [m.repo], sourceDir: m.repo, now: m.t1 });
    const saved = machine.planMachineCompare({ resolved: m.B, other: win, hereState: mac, dirs: [m.repo], sourceDir: m.repo, now: m.t1 });
    assert.equal(saved.ok, true);
    assert.equal(saved.here.name, 'Mac');
    assert.equal(saved.here.savedAt, mac.savedAt);
    assert.deepEqual(names(saved.skills.onlyHere), names(live.skills.onlyHere));
    assert.deepEqual(names(saved.skills.install), names(live.skills.install));
    assert.deepEqual(names(saved.skills.ahead), names(live.skills.ahead));
    assert.deepEqual(saved.agents, live.agents);
    assert.deepEqual(saved.harnesses, live.harnesses);
    const reversed = machine.planMachineCompare({ resolved: m.A, other: mac, hereState: win, dirs: [m.repo], sourceDir: m.repo });
    assert.deepEqual(names(reversed.skills.onlyHere), ['x']);
    assert.deepEqual(names(reversed.skills.install), ['z']);
    assert.throws(
      () => machine.planMachineCompare({ resolved: m.B, other: win, hereState: { version: 2 } }),
      (e) => e.code === 'EMACHINE',
    );
    assert.equal(typeof machine.attachExtras, 'function');
  } finally {
    m.cleanup();
  }
});
