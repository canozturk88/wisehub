'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  resolveConfig, legacyResolved, mergeConfig, resolveHarnesses, cmdSync,
} = require('../wisehub.js');
const { resolveSkillSet, globToRegExp, listSkillSets, saveActiveSet, cmdSkillSetList, cmdSkillSetShow } = require('../src/skill-sets.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-sets-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
const NAMES = ['bmad-agent-dev', 'bmad-agent-pm', 'bmad-tool-x', 'hangisee-api', 'hangisee-frontend', 'demo-test', 'demo'];
const collect = () => { const lines = []; return { lines, log: (...a) => lines.push(a.join(' ')), text: () => lines.join('\n') }; }

test('globToRegExp + resolveSkillSet: *, ?, [abc], [!abc], exclude, boş skills = tümü, unmatchedPatterns', () => {
  assert.equal(globToRegExp('bmad-*').test('bmad-agent-dev'), true);
  assert.equal(globToRegExp('bmad-*').test('hangisee-api'), false);
  assert.equal(globToRegExp('demo?').test('demos'), true);
  assert.equal(globToRegExp('demo?').test('demo'), false);
  assert.equal(globToRegExp('demo[st]').test('demos'), true);
  assert.equal(globToRegExp('demo[!st]').test('demou'), true);
  assert.equal(globToRegExp('demo[!st]').test('demos'), false);
  const config = { sets: { team: { skills: ['bmad-*', 'hangisee-*'], exclude: ['*-test'] }, all: { exclude: ['*-test'] }, bad: { skills: ['nope-*'] } } };
  const r = resolveSkillSet({ config, setName: 'team', skillNames: NAMES });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'flag');
  assert.deepEqual(r.include, ['bmad-agent-dev', 'bmad-agent-pm', 'bmad-tool-x', 'hangisee-api', 'hangisee-frontend']);
  assert.deepEqual(r.exclude, []);
  assert.deepEqual(r.selected.length, 5);
  const all = resolveSkillSet({ config, setName: 'all', skillNames: NAMES });
  assert.equal(all.include.length, NAMES.length, 'skills boş → tüm hub');
  assert.deepEqual(all.exclude, ['demo-test']);
  assert.ok(!all.selected.includes('demo-test'));
  const bad = resolveSkillSet({ config, setName: 'bad', skillNames: NAMES });
  assert.deepEqual(bad.selected, []);
  assert.deepEqual(bad.unmatchedPatterns, ['nope-*']);
  assert.deepEqual(resolveSkillSet({ config, setName: 'nope', skillNames: NAMES }), { ok: false, error: 'unknown-set', name: 'nope', names: ['all', 'bad', 'team'] });
  const none = resolveSkillSet({ config, setName: 'none', skillNames: NAMES });
  assert.equal(none.name, null);
  assert.equal(none.source, 'none');
  assert.equal(none.selected.length, NAMES.length);
  // setName verilmezse config.activeSet; verilmezse tümü
  assert.equal(resolveSkillSet({ config: { ...config, activeSet: 'all' }, skillNames: NAMES }).name, 'all');
  assert.equal(resolveSkillSet({ config: { ...config, activeSet: 'all' }, setName: 'none', skillNames: NAMES }).name, null, 'flag config\'i ezer');
  assert.equal(resolveSkillSet({ config, skillNames: NAMES }).name, null);
  // normalizeSkillSets ham config'da kötü türü ECONFIG ile yakalar
  assert.throws(() => resolveSkillSet({ config: { sets: { x: { skills: 'bmad-*' } } }, setName: 'x', skillNames: NAMES }), (e) => e.code === 'ECONFIG');
});

test('mergeConfig: sets hub+user birleşik (user ezer), activeSet yalnız user\'dan, kötü türler ECONFIG; legacy boş', () => {
  const home = tmpdir();
  const hubConfig = { sets: { a: { skills: ['x-*'] }, shared: { skills: ['hub-*'] } }, activeSet: 'a' };
  const user = { sets: { shared: { skills: ['user-*'] }, b: { exclude: ['*-test'] } }, activeSet: 'b' };
  const merged = mergeConfig({ legacy: false, hubConfig, userConfig: user, homeDir: home, env: {} });
  assert.deepEqual(merged.sets, { a: { skills: ['x-*'] }, shared: { skills: ['user-*'] }, b: { exclude: ['*-test'] } });
  assert.equal(merged.activeSet, 'b');
  assert.equal(mergeConfig({ legacy: false, hubConfig, userConfig: {}, homeDir: home, env: {} }).activeSet, null, 'hub.json activeSet yok sayılır');
  assert.deepEqual(mergeConfig({ legacy: false, hubConfig: null, userConfig: {}, homeDir: home, env: {} }).sets, {});
  const legacy = mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir: home, env: { LANG: 'en_US' } });
  assert.deepEqual(legacy.sets, {}); assert.equal(legacy.activeSet, null);
  for (const bad of [{ sets: [] }, { sets: { a: 'x' } }, { sets: { a: { skills: 'bmad-*' } } }, { sets: { a: { exclude: [1] } } }, { sets: { '../x': {} } }, { activeSet: 3 }, { activeSet: '' }, { harnesses: { codex: { canonical: 'yes' } } }]) {
    assert.throws(() => mergeConfig({ legacy: false, hubConfig: null, userConfig: bad, homeDir: home, env: {} }), (e) => e.code === 'ECONFIG', JSON.stringify(bad));
  }
  assert.throws(() => mergeConfig({ legacy: false, hubConfig: { sets: { a: { skills: 5 } } }, userConfig: {}, homeDir: home, env: {} }), (e) => e.code === 'ECONFIG', 'hub.json sets de doğrulanır');
});

test('resolveHarnesses: codex + ~/.agents kökü → canonical (hub-is-native-skills-dir); config override kazanır; custom skillsDir=hub skills', () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.codex'));
  const mk = (cfg) => {
    write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: path.join(home, '.agents') }, lang: 'en', ...cfg }));
    const r = resolveConfig({ homeDir: home });
    return resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false });
  };
  const by = Object.fromEntries(mk({ harnesses: { codex: { enabled: true } } }).map((h) => [h.id, h]));
  assert.equal(by.codex.canonical, true);
  assert.equal(by.codex.canonicalReason, 'hub-is-native-skills-dir');
  assert.equal(by.claude.canonical, false);
  assert.equal(by.claude.canonicalReason, null);
  const overridden = Object.fromEntries(mk({ harnesses: { codex: { enabled: true, canonical: false }, claude: { canonical: true } } }).map((h) => [h.id, h]));
  assert.equal(overridden.codex.canonical, false); assert.equal(overridden.codex.canonicalReason, null);
  assert.equal(overridden.claude.canonical, true); assert.equal(overridden.claude.canonicalReason, 'config');
  const company = path.join(home, 'company');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company }, lang: 'en', harnesses: { codex: { enabled: true }, mine: { skillsDir: path.join(company, 'skills') } } }));
  const r2 = resolveConfig({ homeDir: home });
  const hs = Object.fromEntries(resolveHarnesses({ config: r2.config, paths: r2.paths, homeDir: home, legacy: false }).map((h) => [h.id, h]));
  assert.equal(hs.codex.canonical, false, 'şirket hub\'ında codex kanonik değil');
  assert.equal(hs.mine.canonical, true, 'skillsDir = hub skills → kanonik');
  assert.equal(hs.mine.canonicalReason, 'hub-is-native-skills-dir');
  const bad = { ...r2.config, harnesses: { codex: { canonical: 'yes' } } };
  assert.throws(() => resolveHarnesses({ config: bad, paths: r2.paths, homeDir: home, legacy: false }), (e) => e.code === 'ECONFIG');
});

function mkWorld(cfg) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  for (const n of ['bmad-a', 'bmad-b', 'other', 'x-test']) write(path.join(hub, 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: ${n}\n---\n`);
  fs.mkdirSync(path.join(home, '.claude'));
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en', ...cfg }));
  return { home, hub, resolved: resolveConfig({ homeDir: home }) };
}

test('listSkillSets + cmdSkillSetList/cmdSkillSetShow: eşleşme sayıları, unmatched, etkin set, JSON; bilinmeyen set → 1', () => {
  const w = mkWorld({ sets: { team: { skills: ['bmad-*'] }, everything: {}, weird: { skills: ['zz-*'] } }, activeSet: 'team' });
  const list = listSkillSets({ resolved: w.resolved });
  assert.deepEqual(list.map((s) => s.name), ['everything', 'team', 'weird']);
  assert.deepEqual(list.find((s) => s.name === 'team').selected, ['bmad-a', 'bmad-b']);
  assert.equal(list.find((s) => s.name === 'team').active, true);
  assert.equal(list.find((s) => s.name === 'everything').matched, 4);
  assert.deepEqual(list.find((s) => s.name === 'weird').unmatchedPatterns, ['zz-*']);
  const out = collect();
  assert.equal(cmdSkillSetList({ resolved: w.resolved, log: out.log }), 0);
  assert.ok(out.text().includes('Skill sets (3):'));
  assert.ok(out.text().includes('team *: 2 skill(s) matched · unmatched patterns: -'));
  assert.ok(out.text().includes('Active set: team'));
  const j = collect();
  assert.equal(cmdSkillSetList({ resolved: w.resolved, json: true, log: j.log }), 0);
  const parsed = JSON.parse(j.text());
  assert.equal(parsed.activeSet, 'team');
  assert.equal(parsed.sets.length, 3);
  const show = collect();
  assert.equal(cmdSkillSetShow({ name: 'team', resolved: w.resolved, log: show.log }), 0);
  assert.ok(show.text().includes('Skill set: team'));
  assert.ok(show.text().includes('Matched (2): bmad-a, bmad-b'));
  const showJ = collect();
  cmdSkillSetShow({ name: 'weird', resolved: w.resolved, json: true, log: showJ.log });
  assert.deepEqual(JSON.parse(showJ.text()).unmatchedPatterns, ['zz-*']);
  const err = collect();
  assert.equal(cmdSkillSetShow({ name: 'nope', resolved: w.resolved, log: err.log, errorLog: err.log }), 1);
  assert.ok(err.text().includes('Skill set not found: nope'));
  const emptyHome = tmpdir();
  const empty = collect();
  write(path.join(emptyHome, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: path.join(emptyHome, 'h') }, lang: 'en' }));
  assert.equal(cmdSkillSetList({ resolved: resolveConfig({ homeDir: emptyHome }), log: empty.log }), 0);
  assert.equal(empty.text(), 'No skill sets defined.');
});

test('saveActiveSet: atomic yazma + yedek + günlük, diğer config alanları korunur; bozuk config ve legacy reddedilir', () => {
  const w = mkWorld({ sets: { team: { skills: ['bmad-*'] } }, protected: ['x'], harnesses: { claude: { enabled: true } } });
  const cfgFile = path.join(w.home, '.wise-skill-hub', 'config.json');
  const backupDir = path.join(w.home, 'bk');
  const r = saveActiveSet({ resolved: w.resolved, name: 'team', backupDir });
  assert.equal(r.ok, true, r.error);
  const saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.equal(saved.activeSet, 'team');
  assert.deepEqual(saved.protected, ['x']);
  assert.deepEqual(saved.harnesses, { claude: { enabled: true } });
  assert.equal(resolveConfig({ homeDir: w.home }).config.activeSet, 'team');
  assert.ok(fs.existsSync(path.join(backupDir, 'user-config', 'config.json')));
  const journal = fs.readFileSync(path.join(backupDir, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(journal[0].command, 'sync --set');
  const none = saveActiveSet({ resolved: w.resolved, name: null, backupDir });
  assert.equal(none.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).activeSet, null);
  write(cfgFile, '{ bozuk');
  assert.throws(() => resolveConfig({ homeDir: w.home }), (e) => e.code === 'ECONFIG');
  const bad = saveActiveSet({ resolved: { ...w.resolved, paths: { ...w.resolved.paths, userConfigPath: cfgFile } }, name: 'team', backupDir });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid-config');
  assert.equal(saveActiveSet({ resolved: legacyResolved(tmpdir()), name: 'team' }).error, 'legacy-mode');
});

test('cmdSync activeSet config\'ten: yalnız set içi linklenir; sync --json skillSet özeti; dry-run --save yazmaz', () => {
  const w = mkWorld({ sets: { team: { skills: ['bmad-*'] } }, activeSet: 'team' });
  const claude = path.join(w.home, '.claude', 'skills');
  const out = collect();
  assert.equal(cmdSync({ resolved: w.resolved, json: true, log: out.log }), 0);
  const parsed = JSON.parse(out.text());
  assert.equal(parsed.skillSet.name, 'team');
  assert.equal(parsed.skillSet.source, 'config');
  assert.deepEqual(parsed.skillSet.selected, ['bmad-a', 'bmad-b']);
  assert.equal(parsed.counts.link, 2);
  assert.ok(fs.existsSync(path.join(claude, 'bmad-a')));
  assert.ok(!fs.existsSync(path.join(claude, 'other')), 'set dışı linklenmez');
  const dry = collect();
  assert.equal(cmdSync({ resolved: w.resolved, setName: 'none', save: true, dryRun: true, json: true, log: dry.log }), 0);
  const dryParsed = JSON.parse(dry.text());
  assert.equal(dryParsed.saveRequested, null);
  assert.equal(dryParsed.saved, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.home, '.wise-skill-hub', 'config.json'), 'utf8')).activeSet, 'team', 'dry-run config yazmaz');
});
