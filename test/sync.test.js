'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { scanDir, planSync, executePlan, collectState, cmdSync, cmdReport, isLinkTarget, resolveConfig, legacyResolved } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-sync-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function linkDir(target, linkPath) { fs.mkdirSync(path.dirname(linkPath), { recursive: true }); fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir'); }
function agentOf(root, name) { const dir = path.join(root, 'agents', name); fs.mkdirSync(dir, { recursive: true }); return { name, dir, scan: scanDir(dir) }; }

test('planSync: canlı foreign symlink → skip-foreign, dokunulmaz; hub linki → skip-symlink', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); const other = path.join(root, 'other');
  mkSkill(hub, 'skill-a', 'A'); mkSkill(other, 'skill-a', 'B');
  const c = agentOf(root, 'claude');
  linkDir(path.join(other, 'skill-a'), path.join(c.dir, 'skill-a'));
  const d = agentOf(root, 'codex');
  linkDir(path.join(hub, 'skill-a'), path.join(d.dir, 'skill-a'));
  const agents = [c, d].map(a => ({ ...a, scan: scanDir(a.dir) }));
  const { actions } = planSync({ hub, agents, hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'skip-foreign' && a.agent === 'claude' && a.name === 'skill-a'));
  assert.ok(actions.some(a => a.kind === 'skip-symlink' && a.agent === 'codex' && a.name === 'skill-a'));
  assert.ok(!actions.some(a => a.agent === 'claude' && ['convert', 'link', 'fix-broken'].includes(a.kind)));
  const before = fs.readlinkSync(path.join(c.dir, 'skill-a'));
  const res = executePlan(actions, { hub, agentsByName: { claude: c.dir, codex: d.dir }, backupDir: null, log: () => {} });
  assert.equal(res.failed.length, 0);
  assert.equal(fs.readlinkSync(path.join(c.dir, 'skill-a')), before, 'foreign link aynen kaldı');
});

test('isLinkTarget: doğru hedef true, başka hedef false, Windows \\\\?\\ öneki normalize', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 's', 'S');
  const c = agentOf(root, 'claude');
  linkDir(path.join(hub, 's'), path.join(c.dir, 's'));
  const target = scanDir(c.dir).get('s').target;
  assert.equal(isLinkTarget(target, c.dir, path.join(hub, 's')), true);
  assert.equal(isLinkTarget(path.join(root, 'baska'), c.dir, path.join(hub, 's')), false);
  if (process.platform === 'win32') {
    assert.equal(isLinkTarget('\\\\?\\' + path.join(hub, 's'), c.dir, path.join(hub, 's')), true);
  }
});

test('planSync: protected parametresi verilen seti kullanır; varsayılan legacy PROTECTED', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 'skill-a', 'A');
  const c = agentOf(root, 'claude');
  mkSkill(c.dir, 'takim-korunan', 'T');
  const a1 = planSync({ hub, agents: [{ ...c, scan: scanDir(c.dir) }], hubScan: scanDir(hub), protected: new Set(['takim-korunan']) });
  assert.ok(a1.actions.some(a => a.kind === 'skip-protected' && a.name === 'takim-korunan'));
  const c2 = agentOf(root, 'claude');
  mkSkill(c2.dir, 'aso', 'A');
  const a2 = planSync({ hub, agents: [{ ...c2, scan: scanDir(c2.dir) }], hubScan: scanDir(hub) });
  assert.ok(a2.actions.some(a => a.kind === 'skip-protected' && a.name === 'aso'));
});

test('collectState: config modu kökü + etkin harness; legacy 3 ajan', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const st = collectState(r);
  assert.equal(st.hub, path.join(company, 'skills'));
  assert.equal(st.hubScan.has('k1'), true);
  assert.deepEqual(st.agents.map(a => a.name), ['claude']);
  const legacy = collectState(legacyResolved(home));
  assert.deepEqual(legacy.agents.map(a => a.name), ['claude', 'opencode', 'pi']);
  assert.equal(legacy.hub, path.join(home, '.agents', 'skills'));
});

test('cmdSync: config kökünde link kurar; dry-run yazmaz; ikinci çalıştırma idempotent', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  assert.equal(cmdSync({ resolved: r, dryRun: true, log: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'k1')), 'dry-run yazmadı');
  assert.equal(cmdSync({ resolved: r, log: () => {} }), 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'k1', 'SKILL.md'), 'utf8'), 'K');
  const second = cmdSync({ resolved: r, log: () => {} });
  assert.equal(second, 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'k1', 'SKILL.md'), 'utf8'), 'K');
});

test('cmdSync (insan çıktısı): her başarılı eylem satırı yalnız bir kez yazılır; sonuç özeti tek satır', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  mkSkill(path.join(company, 'skills'), 'k2', 'K2');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const lines = [];
  assert.equal(cmdSync({ resolved: r, log: (m) => lines.push(m) }), 0);
  const done = lines.filter((m) => /^\s*✓ /.test(m));
  assert.equal(done.length, 2, `2 eylem → 2 satır:\n${lines.join('\n')}`);
  assert.equal(new Set(done).size, 2, 'aynı eylem satırı iki kez yazılmaz');
  assert.ok(done.some((m) => m.includes('claude/k1')) && done.some((m) => m.includes('claude/k2')), lines.join('\n'));
  assert.equal(lines.filter((m) => /^Done:/.test(m)).length, 1, lines.join('\n'));
});

test('cmdReport: kolonlar etkin harness\'lardan gelir (label başlık, id hücre)', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const out = [];
  require('../wisehub.js').cmdReport({ resolved: r, log: (...a) => out.push(a.join(' ')) });
  const text = out.join('\n');
  assert.ok(text.includes('| Skill | Claude | Cursor | Hub |'), text);
  assert.ok(text.includes('| k1 |'));
});

// --- 1.20: çıktı, drift, --json, copy fallback, düşük şiddetli düzeltmeler ---

function mkWorld({ skills = {}, cfg = {}, harnessDirs = ['.claude'], home = tmpdir() } = {}) {
  const hub = path.join(home, 'hub');
  for (const [n, c] of Object.entries(skills)) mkSkill(path.join(hub, 'skills'), n, c);
  for (const d of harnessDirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en', ...cfg }));
  return { home, hub, skillsDir: path.join(hub, 'skills'), resolved: resolveConfig({ homeDir: home }) };
}
const collect = () => { const lines = []; return { lines, log: (...a) => lines.push(a.join(' ')), text: () => lines.join('\n') }; }

test('cmdSync: drift adları her zaman, diğer skip-* nedenleri --verbose ile yazılır (en/tr t() üzerinden)', () => {
  const w = mkWorld({ skills: { a: 'A', b: 'B' }, harnessDirs: ['.claude', '.cursor'], cfg: { protected: ['aso'] } });
  const claude = path.join(w.home, '.claude', 'skills');
  mkSkill(claude, 'a', 'AJAN');                                   // drift kopyası
  linkDir(path.join(w.skillsDir, 'b'), path.join(claude, 'b'));    // zaten hub linki
  mkSkill(path.join(w.home, 'other'), 'f', 'F');
  linkDir(path.join(w.home, 'other', 'f'), path.join(claude, 'f')); // yabancı link
  mkSkill(claude, 'aso', 'korunan');                                // protected gerçek kopya
  const plain = collect();
  assert.equal(cmdSync({ resolved: w.resolved, dryRun: true, log: plain.log }), 0);
  assert.ok(plain.text().includes('skip-drift claude/a'), plain.text());
  assert.ok(plain.text().includes('DRIFT: 1 (untouched)'), plain.text());
  assert.ok(!plain.text().includes('skip-foreign'), 'verbose değilken yalnız drift');
  const verbose = collect();
  assert.equal(cmdSync({ resolved: w.resolved, dryRun: true, verbose: true, log: verbose.log }), 0);
  assert.ok(verbose.text().includes('skip-foreign claude/f — link points to another source'), verbose.text());
  assert.ok(verbose.text().includes('skip-protected claude/aso — protected name'), verbose.text());
  assert.ok(verbose.text().includes('skip-symlink claude/b — already linked to the hub'), verbose.text());
  const tr = mkWorld({ skills: { a: 'A' }, cfg: { lang: 'tr' } });
  mkSkill(path.join(tr.home, '.claude', 'skills'), 'a', 'AJAN');
  const trOut = collect();
  cmdSync({ resolved: tr.resolved, dryRun: true, verbose: true, log: trOut.log });
  assert.ok(trOut.text().includes('skip-drift claude/a'));
  assert.ok(trOut.text().includes('(dokunulmadı)'), trOut.text());
});

test('cmdSync --json: aksiyon sayıları, drift, skip nedenleri, applied/failed/backupDir; report --json satır+bulgu', () => {
  const w = mkWorld({ skills: { a: 'A', b: 'B' }, harnessDirs: ['.claude', '.cursor'] });
  const claude = path.join(w.home, '.claude', 'skills');
  mkSkill(claude, 'a', 'AJAN');
  const dry = collect();
  assert.equal(cmdSync({ resolved: w.resolved, dryRun: true, json: true, log: dry.log }), 0);
  const plan = JSON.parse(dry.text());
  assert.equal(plan.dryRun, true);
  assert.equal(plan.applied, false);
  assert.deepEqual(plan.counts, { link: 3 }); // a,b → cursor; b → claude
  assert.deepEqual(plan.drift, [{ agent: 'claude', name: 'a' }]);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.skillSet, null);
  const run = collect();
  assert.equal(cmdSync({ resolved: w.resolved, json: true, log: run.log }), 0);
  const applied = JSON.parse(run.text());
  assert.equal(applied.applied, true);
  assert.equal(applied.done.length, 3);
  assert.deepEqual(applied.failed, []);
  assert.equal(applied.backupDir, w.resolved.paths.backupDir);
  assert.deepEqual(applied.copyFallback, []);
  assert.equal(fs.lstatSync(path.join(claude, 'b')).isSymbolicLink(), true);

  const rep = collect();
  assert.equal(cmdReport({ resolved: w.resolved, json: true, log: rep.log }), 0);
  const report = JSON.parse(rep.text());
  assert.equal(report.hub, w.skillsDir);
  assert.equal(report.hubSkills, 2);
  assert.deepEqual(report.agents.map((a) => a.name), ['claude', 'cursor']);
  const rowA = report.rows.find((r) => r.name === 'a');
  assert.deepEqual(rowA.cells, { claude: 'drift', cursor: 'link' });
  assert.deepEqual(report.findings.drift, ['claude/a']);
  assert.deepEqual(report.findings.orphanHub, []);
  assert.deepEqual(report.findings.agentOnly, []);
  const mdFile = path.join(w.home, 'report.json');
  cmdReport({ resolved: w.resolved, json: true, mdPath: mdFile, log: () => {} });
  assert.equal(JSON.parse(fs.readFileSync(mdFile, 'utf8')).hubSkills, 2);
});

test('copy fallback: symlink kullanılamazsa uyarı + tek özet; sonraki sync özdeş kopyayı yedeksiz linke çevirir', () => {
  const w = mkWorld({ skills: { a: 'A' } });
  const origSymlink = fs.symlinkSync;
  fs.symlinkSync = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); };
  try {
    const out = collect();
    assert.equal(cmdSync({ resolved: w.resolved, log: out.log }), 0);
    assert.equal(fs.lstatSync(path.join(w.home, '.claude', 'skills', 'a')).isSymbolicLink(), false, 'kopya yazıldı');
    assert.ok(out.text().includes('⚠ claude/a: symlink/junction unavailable; written as a copy (copy fallback)'), out.text());
    assert.ok(out.text().includes('Warning: 1 item(s) were written as copies'), out.text());
    const j = collect();
    cmdSync({ resolved: w.resolved, json: true, log: j.log });
    assert.equal(JSON.parse(j.text()).copyFallback.length, 1);
  } finally {
    fs.symlinkSync = origSymlink;
  }
  // İkinci sync: kopya hub ile özdeş → convert, yedek yok (kaybedilecek şey yok), link kurulur.
  const second = collect();
  assert.equal(cmdSync({ resolved: w.resolved, log: second.log }), 0);
  assert.ok(second.text().includes('convert claude/a'), second.text());
  assert.equal(fs.lstatSync(path.join(w.home, '.claude', 'skills', 'a')).isSymbolicLink(), true, 'linke çevrildi');
  assert.ok(!fs.existsSync(path.join(w.resolved.paths.backupDir, 'claude', 'a')), 'özdeş kopya için yedek alınmaz');
});

test('executePlan convert: özdeş+temiz kopyada yedek yok; gizli dosya/symlink içeren kopyada yedek alınır', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 's', 'S');
  const agentDir = path.join(root, 'claude'); fs.mkdirSync(agentDir);
  fs.cpSync(path.join(hub, 's'), path.join(agentDir, 's'), { recursive: true });
  const backupDir = path.join(root, 'bk');
  const r1 = executePlan([{ kind: 'convert', agent: 'claude', name: 's', target: path.join(hub, 's'), identical: true, identicalClean: true }],
    { hub, agentsByName: { claude: agentDir }, backupDir, log: () => {} });
  assert.equal(r1.failed.length, 0);
  assert.ok(!fs.existsSync(path.join(backupDir, 'claude', 's')), 'temiz özdeş kopya yedeklenmez');
  // .git içeren kopya: parmak izi hub ile aynı ama kaybedilecek gizli içerik var → yedek alınmalı
  rmTree(path.join(agentDir, 's'));
  fs.cpSync(path.join(hub, 's'), path.join(agentDir, 's'), { recursive: true });
  fs.mkdirSync(path.join(agentDir, 's', '.git'));
  fs.writeFileSync(path.join(agentDir, 's', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const plan = planSync({ hub, agents: [{ name: 'claude', dir: agentDir, scan: scanDir(agentDir) }], hubScan: scanDir(hub) });
  const conv = plan.actions.find((a) => a.kind === 'convert');
  assert.equal(conv.identical, true);
  assert.equal(conv.identicalClean, false);
  const r2 = executePlan(plan.actions, { hub, agentsByName: { claude: agentDir }, backupDir, log: () => {} });
  assert.equal(r2.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(backupDir, 'claude', 's', '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/main\n', 'gizli içerik yedekte');
});

test('executePlan remove-empty: plan sonrası dolan dizin silinmez (failed); fix-broken rmSync hatasında rmdirSync fallback', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 's', 'S');
  const agentDir = path.join(root, 'claude'); fs.mkdirSync(agentDir);
  const emptyDir = path.join(agentDir, 'empty'); fs.mkdirSync(emptyDir);
  fs.writeFileSync(path.join(emptyDir, 'sonra.txt'), 'plan sonrası eklendi');
  const r = executePlan([{ kind: 'remove-empty', agent: 'claude', name: 'empty' }], { hub, agentsByName: { claude: agentDir }, log: () => {} });
  assert.equal(r.done.length, 0);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /non-empty/);
  assert.equal(fs.readFileSync(path.join(emptyDir, 'sonra.txt'), 'utf8'), 'plan sonrası eklendi', 'içeriğe dokunulmadı');

  const ghost = path.join(root, 'ghost');
  const linkPath = path.join(agentDir, 's');
  try { fs.symlinkSync(ghost, linkPath, process.platform === 'win32' ? 'junction' : 'dir'); } catch { return; }
  assert.ok(fs.lstatSync(linkPath, { throwIfNoEntry: false }));
  const origRm = fs.rmSync;
  fs.rmSync = (p, o) => { if (String(p) === linkPath) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return origRm(p, o); };
  try {
    const res = executePlan([{ kind: 'fix-broken', agent: 'claude', name: 's', target: path.join(hub, 's') }],
      { hub, agentsByName: { claude: agentDir }, log: () => {} });
    assert.equal(res.failed.length, 0, res.failed.map((f) => f.error).join(','));
  } finally { fs.rmSync = origRm; }
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, 'ölü link kaldırıldı, yerine hub linki');
  assert.equal(fs.readFileSync(path.join(linkPath, 'SKILL.md'), 'utf8'), 'S');
});

test('sync --adopt: reddetme durumları (biçim, harness, korunan, yabancı link, drift değil) ve önizleme hiçbir şey yazmaz', () => {
  const w = mkWorld({ skills: { a: 'HUB-A', same: 'SAME', keep: 'K' }, harnessDirs: ['.claude', '.cursor'], cfg: { protected: ['keep'] } });
  const claude = path.join(w.home, '.claude', 'skills');
  mkSkill(claude, 'a', 'AJAN-A');
  mkSkill(claude, 'keep', 'AJAN-KEEP');
  mkSkill(claude, 'same', 'SAME');
  mkSkill(path.join(w.home, 'other'), 'x', 'X');
  linkDir(path.join(w.home, 'other', 'x'), path.join(claude, 'x'));
  const before = fs.readFileSync(path.join(w.skillsDir, 'a', 'SKILL.md'), 'utf8');
  const refuse = (adopt, expected) => {
    const out = collect();
    assert.equal(cmdSync({ resolved: w.resolved, adopt, apply: true, log: out.log, errorLog: out.log }), 1, adopt);
    assert.ok(out.text().includes(expected), `${adopt}: ${out.text()}`);
  };
  refuse('a', 'Invalid --adopt value');
  refuse('nope/a', 'unknown or disabled harness');
  refuse('claude/yok', 'not found');
  refuse('claude/keep', 'protected name');
  refuse('claude/x', 'is a link');
  refuse('claude/same', 'is not drift');
  assert.equal(fs.readFileSync(path.join(w.skillsDir, 'a', 'SKILL.md'), 'utf8'), before);
  const preview = collect();
  assert.equal(cmdSync({ resolved: w.resolved, adopt: 'claude/a', log: preview.log }), 0);
  assert.ok(preview.text().includes('Preview — the copy claude/a will be adopted'), preview.text());
  assert.ok(preview.text().includes('wisehub sync --adopt claude/a --apply'));
  assert.equal(fs.readFileSync(path.join(w.skillsDir, 'a', 'SKILL.md'), 'utf8'), before, 'önizleme hub\'a dokunmaz');
  assert.equal(fs.lstatSync(path.join(claude, 'a')).isSymbolicLink(), false, 'önizleme kopyayı linke çevirmez');
  const j = collect();
  assert.equal(cmdSync({ resolved: w.resolved, adopt: 'claude/a', json: true, log: j.log }), 0);
  assert.equal(JSON.parse(j.text()).adopt.applied, false);
});

test('sync --adopt --apply: iki yedek, hub kopya ile değişir, her harness linklenir, günlük kaydı; undo yedeği eski hub\'ı döner', () => {
  const w = mkWorld({ skills: { a: 'HUB-A' }, harnessDirs: ['.claude', '.cursor'] });
  const claude = path.join(w.home, '.claude', 'skills');
  mkSkill(claude, 'a', 'AJAN-A');
  linkDir(path.join(w.skillsDir, 'a'), path.join(w.home, '.cursor', 'skills', 'a'));
  const backupDir = path.join(w.home, 'bk');
  const out = collect();
  assert.equal(cmdSync({ resolved: w.resolved, adopt: 'claude/a', apply: true, backupDir, log: out.log }), 0, out.text());
  assert.equal(fs.readFileSync(path.join(w.skillsDir, 'a', 'SKILL.md'), 'utf8'), 'AJAN-A', 'hub kopyayı benimsedi');
  assert.equal(fs.readFileSync(path.join(backupDir, 'hub', 'a', 'SKILL.md'), 'utf8'), 'HUB-A', 'eski hub yedekte');
  assert.equal(fs.readFileSync(path.join(backupDir, 'claude', 'a', 'SKILL.md'), 'utf8'), 'AJAN-A', 'harness kopyası yedekte');
  assert.equal(fs.lstatSync(path.join(claude, 'a')).isSymbolicLink(), true, 'benimsenen kopya linke dönüştü');
  assert.equal(fs.readFileSync(path.join(w.home, '.cursor', 'skills', 'a', 'SKILL.md'), 'utf8'), 'AJAN-A', 'diğer harness yeni sürümü görür');
  const journal = fs.readFileSync(path.join(backupDir, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(journal.length, 1);
  assert.equal(journal[0].command, 'sync --adopt');
  assert.equal(journal[0].entries[0].original, path.join(w.skillsDir, 'a'));
  assert.equal(journal[0].harness, 'claude');
  assert.ok(out.text().includes('Adopted: claude/a → hub'));
  // Geri alma: günlük kaydı eski hub içeriğini geri getirir.
  const sw = require('../src/safe-write.js');
  const undone = sw.undoEntry({ backupDir, entry: journal[0], apply: true });
  assert.equal(undone.ok, true, JSON.stringify(undone.failed));
  assert.equal(fs.readFileSync(path.join(w.skillsDir, 'a', 'SKILL.md'), 'utf8'), 'HUB-A');
});

// --- skill setleri (F02) planSync/cmdSync düzeyinde ---

function setSelected(names) { return { name: 'test', selected: names, selectedSet: new Set(names) }; }

test('planSync skillSet: yalnız seçili hub skill\'i linklenir; set dışı hub linkleri unlink, yabancı link/gerçek dizin dokunulmaz', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 'a1', 'A1'); mkSkill(hub, 'a2', 'A2'); mkSkill(hub, 'b1', 'B1'); mkSkill(hub, 'b2', 'B2');
  const c = agentOf(root, 'claude'); const o = agentOf(root, 'opencode');
  linkDir(path.join(hub, 'b1'), path.join(c.dir, 'b1'));               // hub linki, set dışı → unlink
  fs.cpSync(path.join(hub, 'b2'), path.join(c.dir, 'b2'), { recursive: true }); // özdeş kopya, set dışı → skip-set
  mkSkill(path.join(root, 'other'), 'a1', 'FOREIGN');
  linkDir(path.join(root, 'other', 'a1'), path.join(o.dir, 'a1'));       // yabancı link, set içi ad → skip-foreign
  mkSkill(o.dir, 'b1', 'DRIFT');                                          // drift kopya, set dışı → skip-drift
  const agents = [c, o].map((a) => ({ ...a, scan: scanDir(a.dir) }));
  const plan = planSync({ hub, agents, hubScan: scanDir(hub), skillSet: setSelected(['a1', 'a2']) });
  const kinds = (agent, name) => plan.actions.filter((a) => a.agent === agent && a.name === name).map((a) => a.kind);
  assert.deepEqual(kinds('claude', 'a1'), ['link']);
  assert.deepEqual(kinds('claude', 'a2'), ['link']);
  assert.deepEqual(kinds('claude', 'b1'), ['unlink'], 'set dışı hub linki unlink');
  assert.deepEqual(kinds('claude', 'b2'), ['skip-set'], 'set dışı özdeş kopya dokunulmaz');
  assert.deepEqual(kinds('opencode', 'a1'), ['skip-foreign']);
  assert.deepEqual(kinds('opencode', 'a2'), ['link']);
  assert.deepEqual(kinds('opencode', 'b1'), ['skip-drift']);
  assert.ok(!plan.actions.some((a) => a.kind === 'link' && a.name.startsWith('b')), 'set dışı hiçbir yere link kurulmaz');
  assert.deepEqual(plan.drift, [{ agent: 'opencode', name: 'b1' }]);
  const res = executePlan(plan.actions, { hub, agentsByName: { claude: c.dir, opencode: o.dir }, log: () => {} });
  assert.equal(res.failed.length, 0);
  assert.ok(!fs.existsSync(path.join(c.dir, 'b1')), 'hub linki kaldırıldı');
  assert.equal(fs.lstatSync(path.join(c.dir, 'b2')).isDirectory(), true, 'gerçek kopya yerinde');
  assert.equal(fs.readlinkSync(path.join(o.dir, 'a1')), path.join(root, 'other', 'a1'), 'yabancı link aynen');
  assert.equal(fs.readFileSync(path.join(o.dir, 'b1', 'SKILL.md'), 'utf8'), 'DRIFT', 'drift kopyasına dokunulmadı');
});

test('cmdSync --set / --set none / activeSet / bilinmeyen set; --save activeSet\'i yedek+günlükle yazar, legacy\'de reddedilir', () => {
  const w = mkWorld({ skills: { 'a-one': 'A1', 'a-two': 'A2', bee: 'B' }, cfg: { sets: { alpha: { skills: ['a-*'] } } } });
  const claude = path.join(w.home, '.claude', 'skills');
  const out = collect();
  assert.equal(cmdSync({ resolved: w.resolved, setName: 'alpha', log: out.log }), 0, out.text());
  assert.ok(fs.existsSync(path.join(claude, 'a-one')), 'set içi link');
  assert.ok(!fs.existsSync(path.join(claude, 'bee')), 'set dışı link yok');
  assert.ok(out.text().includes('set: alpha'));
  const j = collect();
  cmdSync({ resolved: w.resolved, setName: 'alpha', json: true, log: j.log });
  assert.equal(JSON.parse(j.text()).skillSet.name, 'alpha');
  // Bilinmeyen set → 1
  const bad = collect();
  assert.equal(cmdSync({ resolved: w.resolved, setName: 'nope', log: bad.log, errorLog: bad.log }), 1);
  assert.ok(bad.text().includes('Unknown skill set: nope (defined: alpha)'));
  // --set none → tüm skill'ler
  const all = collect();
  assert.equal(cmdSync({ resolved: w.resolved, setName: 'none', log: all.log }), 0);
  assert.ok(fs.existsSync(path.join(claude, 'bee')), 'none: set dışı da linklenir');
  assert.ok(!fs.existsSync(path.join(claude, 'a-one')) || fs.lstatSync(path.join(claude, 'a-one')).isSymbolicLink());
  // --set none --save → activeSet: null yazılır; sonra --set alpha --save → 'alpha' + yedek + günlük
  const cfgFile = path.join(w.home, '.wise-skill-hub', 'config.json');
  const backupDir = path.join(w.home, 'bk-save');
  const save1 = collect();
  assert.equal(cmdSync({ resolved: w.resolved, setName: 'none', save: true, log: save1.log }), 0);
  assert.equal(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).activeSet, null);
  const before = fs.readFileSync(cfgFile, 'utf8');
  const save2 = collect();
  assert.equal(cmdSync({ resolved: w.resolved, setName: 'alpha', save: true, log: save2.log }), 0, save2.text());
  assert.equal(resolveConfig({ homeDir: w.home }).config.activeSet, 'alpha');
  assert.ok(save2.text().includes('activeSet saved: alpha'));
  const cfgBackupDir = path.join(w.resolved.paths.backupDir, 'user-config');
  assert.ok(fs.existsSync(path.join(cfgBackupDir, 'config.json')), 'ilk config yedeği');
  // Aynı gün ikinci kayıt: yedek üzerine yazılmaz, sayı ekli yuva; kayıttan önceki hali orada.
  assert.equal(fs.readFileSync(path.join(cfgBackupDir, 'config.1.json'), 'utf8'), before, 'ikinci yedek kayıttan önceki hali');
  const journalLines = fs.readFileSync(path.join(w.resolved.paths.backupDir, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(journalLines.map((j) => j.command), ['sync --set', 'sync --set'], 'ham dosya eski→yeni');
  assert.equal(journalLines[0].activeSet, 'none');
  assert.equal(journalLines[1].activeSet, 'alpha');
  assert.equal(journalLines[1].entries[0].original, cfgFile);
  // --save, --set olmadan → hata; dry-run yazmaz
  const noSet = collect();
  assert.equal(cmdSync({ resolved: w.resolved, save: true, log: noSet.log, errorLog: noSet.log }), 1);
  assert.ok(noSet.text().includes('--save requires --set'));
  const legacyHome = tmpdir();
  const legacy = legacyResolved(legacyHome);
  const legacyOut = collect();
  assert.equal(cmdSync({ resolved: legacy, setName: 'none', save: true, log: legacyOut.log, errorLog: legacyOut.log }), 1);
  assert.match(legacyOut.text(), /legacy (mode|modda)/, 'dil yerel ayarına göre en/tr');
  assert.ok(!fs.existsSync(path.join(legacyHome, '.wise-skill-hub', 'config.json')), 'legacy HOME\'a config yazılmaz');
});

// --- kanonik mod (F02) ---

test('planSync kanonik harness: link yerine skip-canonical, hub linki redundant-link (rapor), gerçek kopya dokunulmaz, ölü link remove-broken', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 'a', 'A'); mkSkill(hub, 'b', 'B'); mkSkill(hub, 'c', 'C'); mkSkill(hub, 'd', 'D');
  const cx = agentOf(root, 'codex'); const c = agentOf(root, 'claude');
  linkDir(path.join(hub, 'b'), path.join(cx.dir, 'b'));                 // redundant-link
  fs.cpSync(path.join(hub, 'c'), path.join(cx.dir, 'c'), { recursive: true }); // özdeş gerçek kopya → skip-canonical
  mkSkill(cx.dir, 'd', 'DRIFT');                                          // drift kopya → skip-drift
  try { fs.symlinkSync(path.join(root, 'ghost'), path.join(cx.dir, 'dead'), process.platform === 'win32' ? 'junction' : 'dir'); } catch {}
  mkSkill(path.join(root, 'other'), 'a', 'FOREIGN');
  linkDir(path.join(root, 'other', 'a'), path.join(cx.dir, 'a'));       // yabancı link → skip-foreign
  const agents = [cx, c].map((a) => ({ ...a, canonical: a.name === 'codex', scan: scanDir(a.dir) }));
  const plan = planSync({ hub, agents, hubScan: scanDir(hub) });
  const kinds = (agent, name) => plan.actions.filter((x) => x.agent === agent && x.name === name).map((x) => x.kind);
  assert.deepEqual(kinds('codex', 'd'), ['skip-drift']);
  assert.deepEqual(kinds('codex', 'c'), ['skip-canonical']);
  assert.deepEqual(kinds('codex', 'b'), ['redundant-link']);
  assert.deepEqual(kinds('codex', 'a'), ['skip-foreign']);
  assert.deepEqual(kinds('codex', 'dead'), ['remove-broken'], 'kanonik dizine fix-broken ile link kurulmaz');
  assert.ok(!plan.actions.some((x) => x.agent === 'codex' && ['link', 'convert', 'move', 'fix-broken'].includes(x.kind)));
  assert.ok(plan.actions.some((x) => x.agent === 'claude' && x.kind === 'link'));
  const res = executePlan(plan.actions, { hub, agentsByName: { codex: cx.dir, claude: c.dir }, log: () => {} });
  assert.equal(res.failed.length, 0);
  assert.equal(fs.lstatSync(path.join(cx.dir, 'b')).isSymbolicLink(), true, 'redundant-link prune olmadan kaldırılmaz');
  assert.ok(!fs.existsSync(path.join(cx.dir, 'dead')));
});

test('cmdSync --prune-redundant: apply olmadan yalnız rapor; --apply ile gereksiz hub linki kaldırılır, yabancı link kalır', () => {
  const w = mkWorld({ skills: { a: 'A', b: 'B' }, harnessDirs: ['.claude', '.codex'], cfg: { harnesses: { codex: { enabled: true, canonical: true } } } });
  const codex = path.join(w.home, '.codex', 'skills');
  linkDir(path.join(w.skillsDir, 'a'), path.join(codex, 'a'));
  mkSkill(path.join(w.home, 'other'), 'b', 'FOREIGN');
  linkDir(path.join(w.home, 'other', 'b'), path.join(codex, 'b'));
  const report = collect();
  assert.equal(cmdSync({ resolved: w.resolved, pruneRedundant: true, log: report.log }), 0, report.text());
  assert.equal(fs.lstatSync(path.join(codex, 'a')).isSymbolicLink(), true, 'apply yok: link kalır');
  assert.ok(report.text().includes('1 redundant link(s) are only reported'));
  assert.ok(!fs.existsSync(path.join(codex, 'b')) || fs.readlinkSync(path.join(codex, 'b')).includes('other'));
  const j = collect();
  cmdSync({ resolved: w.resolved, json: true, log: j.log });
  const parsed = JSON.parse(j.text());
  assert.deepEqual(parsed.redundantLinks.map((r) => r.name), ['a']);
  assert.equal(parsed.counts.link, undefined, 'kanonik harness\'e link kurulmaz');
  const pruned = collect();
  assert.equal(cmdSync({ resolved: w.resolved, pruneRedundant: true, apply: true, log: pruned.log }), 0, pruned.text());
  assert.ok(!fs.existsSync(path.join(codex, 'a')), 'gereksiz hub linki kaldırıldı');
  assert.equal(fs.readlinkSync(path.join(codex, 'b')), path.join(w.home, 'other', 'b'), 'yabancı link dokunulmadı');
});

test('executePlan: özyinelemeli silme geçici Windows hatası (EBUSY) verirse yeniden dener; convert başarısız sayılmaz', () => {
  const w = mkWorld({ skills: { a: 'A' } });
  const claude = path.join(w.home, '.claude', 'skills');
  mkSkill(claude, 'a', 'A');                                   // hub ile özdeş kopya → convert
  const orig = fs.rmSync;
  let transient = 2;
  fs.rmSync = (p, opts) => {
    if (opts && opts.recursive && transient > 0) { transient -= 1; throw Object.assign(new Error('directory busy'), { code: 'EBUSY' }); }
    return orig.call(fs, p, opts);
  };
  try {
    const st = collectState(w.resolved);
    const { actions } = planSync({ hub: st.hub, agents: st.agents, hubScan: st.hubScan, protected: new Set(w.resolved.config.protected) });
    const res = executePlan(actions, { hub: st.hub, agentsByName: st.agentsByName, backupDir: null, log: () => {} });
    assert.equal(res.failed.length, 0);
    assert.equal(transient, 0, 'geçici EBUSY hataları yeniden denendi');
    assert.ok(fs.existsSync(path.join(claude, 'a', 'SKILL.md')), 'skill yerinde');
  } finally { fs.rmSync = orig; }
});
