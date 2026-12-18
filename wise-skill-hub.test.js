'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { scanDir, dirHash, isEmptyDir, makeLink } = require('./wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'skillsync-test-')); }

test('scanDir: symlink ve gerçek klasörü ayırır, hedefi okur', () => {
  const root = tmpdir();
  const src = path.join(root, 'src-skill'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'x');
  const agents = path.join(root, 'agents'); fs.mkdirSync(agents);
  const link = path.join(agents, 'linked');
  fs.symlinkSync(src, link, process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(agents, 'realcopy'));
  const scan = scanDir(agents);
  assert.equal(scan.get('linked').type, 'symlink');
  assert.equal(scan.get('linked').alive, true);
  assert.equal(scan.get('realcopy').type, 'dir');
  assert.ok(scan.get('linked').target);
});

test('dirHash: aynı içerik aynı hash, farklı içerik farklı hash', () => {
  const root = tmpdir();
  const a = path.join(root, 'a'); fs.mkdirSync(path.join(a, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(a, 'SKILL.md'), 'icerik');
  fs.writeFileSync(path.join(a, 'sub', 'x.txt'), '1');
  const b = path.join(root, 'b'); fs.cpSync(a, b, { recursive: true });
  assert.equal(dirHash(a), dirHash(b));
  fs.writeFileSync(path.join(b, 'SKILL.md'), 'degisti');
  assert.notEqual(dirHash(a), dirHash(b));
});

test('isEmptyDir: boş klasör true, dolu false', () => {
  const root = tmpdir();
  const e = path.join(root, 'empty'); fs.mkdirSync(e);
  const d = path.join(root, 'dolu'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'f'), '1');
  assert.equal(isEmptyDir(e), true);
  assert.equal(isEmptyDir(d), false);
  assert.equal(isEmptyDir(path.join(root, 'yok')), false);
});

test('makeLink: hedefe ulaşılabilir link/kopya oluşturur', () => {
  const root = tmpdir();
  const src = path.join(root, 'src'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'v');
  const linkPath = path.join(root, 'link');
  const how = makeLink(src, linkPath);
  assert.ok(['junction', 'symlink', 'copy'].includes(how));
  assert.equal(fs.readFileSync(path.join(linkPath, 'SKILL.md'), 'utf8'), 'v');
});

// --- Review round 1: odaklı regression testleri ---

test('dirHash: olmayan dizinde hata fırlatır (sessiz yutma yok)', () => {
  const root = tmpdir();
  assert.throws(() => dirHash(path.join(root, 'yok')), { code: 'ENOENT' });
});

test('makeLink: linkPath zaten gerçek dizinse throw eder ve mevcut içeriği bozmaz', () => {
  const root = tmpdir();
  const src = path.join(root, 'src'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'yeni');
  const linkPath = path.join(root, 'mevcut'); fs.mkdirSync(linkPath); fs.writeFileSync(path.join(linkPath, 'SKILL.md'), 'eski');
  assert.throws(() => makeLink(src, linkPath));
  assert.equal(fs.readFileSync(path.join(linkPath, 'SKILL.md'), 'utf8'), 'eski');
});

test('makeLink: linkPath zaten junction/symlink ise throw eder ve hedefi bozmaz', () => {
  const root = tmpdir();
  const origin = path.join(root, 'origin'); fs.mkdirSync(origin); fs.writeFileSync(path.join(origin, 'SKILL.md'), 'orijinal');
  const src = path.join(root, 'src'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'yeni');
  const linkPath = path.join(root, 'baglanti');
  fs.symlinkSync(origin, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => makeLink(src, linkPath));
  assert.equal(fs.readFileSync(path.join(origin, 'SKILL.md'), 'utf8'), 'orijinal');
});

// --- Task 2: planSync ---

const { planSync } = require('./wise-skill-hub.js');

function mkAgent(root, name, entries) {
  const dir = path.join(root, 'agents', name); fs.mkdirSync(dir, { recursive: true });
  for (const [n, v] of Object.entries(entries)) {
    if (v === 'dir') { fs.mkdirSync(path.join(dir, n)); fs.writeFileSync(path.join(dir, n, 'SKILL.md'), 'X'); }
    else if (v === 'dir-diff') { fs.mkdirSync(path.join(dir, n)); fs.writeFileSync(path.join(dir, n, 'SKILL.md'), 'DIFFERENT'); }
    else if (v === 'empty') { fs.mkdirSync(path.join(dir, n)); }
    else if (v === 'broken-link') {
      const ghost = path.join(root, 'ghost-' + n); // hedefi olmayan link
      try { fs.symlinkSync(ghost, path.join(dir, n), process.platform === 'win32' ? 'junction' : 'dir'); } catch {}
    }
  }
  return { name, dir, scan: scanDir(dir) };
}

test('planSync: hub skill\'i ajanlarda yoksa her ajanda link action üretir', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  const agents = [mkAgent(root, 'claude', {}), mkAgent(root, 'opencode', {}), mkAgent(root, 'pi', {})];
  const { actions } = planSync({ hub, agents, hubScan: scanDir(hub) });
  const links = actions.filter(a => a.kind === 'link').map(a => `${a.agent}:${a.name}`);
  assert.deepEqual(links.sort(), ['claude:skill-a', 'opencode:skill-a', 'pi:skill-a']);
});

test('planSync: özdeş kopya convert, farklı kopya skip-drift', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  fs.mkdirSync(path.join(hub, 'skill-same')); fs.writeFileSync(path.join(hub, 'skill-same', 'SKILL.md'), 'S');
  const c = mkAgent(root, 'claude', { 'skill-a': 'dir' });           // hub'la farklı (A vs X) → drift
  const o = mkAgent(root, 'opencode', { 'skill-same': 'dir' });      // önce farklı içerikli
  fs.rmSync(path.join(o.dir, 'skill-same'), { recursive: true, force: true });
  fs.cpSync(path.join(hub, 'skill-same'), path.join(o.dir, 'skill-same'), { recursive: true }); // özdeş yap
  o.scan = scanDir(o.dir);
  const { actions, drift } = planSync({ hub, agents: [c, o], hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'convert' && a.agent === 'opencode' && a.name === 'skill-same'));
  assert.ok(actions.some(a => a.kind === 'skip-drift' && a.agent === 'claude' && a.name === 'skill-a'));
  assert.equal(drift.length, 1);
});

test('planSync: hub\'da olmayan kopya — ilk ajan kanonik move, diğerleri convert/drift', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  const c = mkAgent(root, 'claude', { 'orphan-skill': 'dir' });
  const o = mkAgent(root, 'opencode', { 'orphan-skill': 'dir' });  // aynı içerik (mkAgent 'X' yazar)
  const p = mkAgent(root, 'pi', { 'orphan-skill': 'dir-diff' });    // farklı
  const { actions } = planSync({ hub, agents: [c, o, p], hubScan: scanDir(hub) });
  const move = actions.find(a => a.kind === 'move');
  assert.ok(move && move.agent === 'claude' && move.name === 'orphan-skill', 'claude kanonik (alfabetik ilk)');
  assert.ok(actions.some(a => a.kind === 'convert' && a.agent === 'opencode'), 'move sonrası özdeş → convert');
  assert.ok(actions.some(a => a.kind === 'skip-drift' && a.agent === 'pi'));
});

test('planSync: PROTECTED atlanır, boş klasör remove-empty, PROTECTED ölü symlink\'e dokunmaz', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  const c = mkAgent(root, 'claude', { 'aso': 'dir', 'learned': 'empty', 'ego-browser': 'broken-link' });
  const { actions } = planSync({ hub, agents: [c, mkAgent(root, 'opencode', {}), mkAgent(root, 'pi', {})], hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'skip-protected' && a.name === 'aso'));
  assert.ok(actions.some(a => a.kind === 'remove-empty' && a.name === 'learned'));
  assert.ok(!actions.some(a => a.kind === 'fix-broken' && a.name === 'ego-browser'), 'PROTECTED ölü symlinke de dokunmaz');
});

// --- 12.12.2026: ölü junction regresyonu (bmad setup retired temizliği sonrası gerçek bulgu) ---

test('planSync: skill hiçbir yerde yoksa ölü symlink → remove-broken', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  const c = mkAgent(root, 'claude', { 'retired-skill': 'broken-link' });
  const o = mkAgent(root, 'opencode', { 'retired-skill': 'broken-link' });
  const { actions } = planSync({ hub, agents: [c, o, mkAgent(root, 'pi', {})], hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'remove-broken' && a.agent === 'claude' && a.name === 'retired-skill'));
  assert.ok(actions.some(a => a.kind === 'remove-broken' && a.agent === 'opencode'));
  assert.ok(!actions.some(a => a.kind === 'skip-symlink' && a.name === 'retired-skill'), 'ölü link skip edilmez');
});

test('executePlan: remove-broken ölü junction\'ı diskten kaldırır', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  const c = mkAgent(root, 'claude', { 'retired-skill': 'broken-link' });
  const linkPath = path.join(c.dir, 'retired-skill');
  assert.ok(fs.lstatSync(linkPath, { throwIfNoEntry: false }), 'broken-link fixture oluştu');
  const { done, failed } = executePlan(
    [{ kind: 'remove-broken', agent: 'claude', name: 'retired-skill' }],
    { hub, agentsByName: { claude: c.dir }, log: () => {} },
  );
  assert.equal(failed.length, 0, 'kaldırma başarısız olmamalı');
  assert.equal(done.length, 1);
  assert.ok(!fs.lstatSync(linkPath, { throwIfNoEntry: false }), 'ölü link diskten gitti');
});

// --- Fix round 2: boş kanonik dizin dangling link regression testi (gerçek dry-run bulgusu) ---

test('planSync: boş kanonik dizin link/move/convert adayı olmaz, yalnız remove-empty', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  const c = mkAgent(root, 'claude', { 'empty-canon': 'empty' }); // hub'da YOK, claude'da BOŞ
  const o = mkAgent(root, 'opencode', {});
  const p = mkAgent(root, 'pi', {});
  const { actions } = planSync({ hub, agents: [c, o, p], hubScan: scanDir(hub) });
  // (a) boş dizin yine remove-empty olarak ele alınır (dizin işleme geçişi değişmez)
  assert.ok(actions.some(a => a.kind === 'remove-empty' && a.agent === 'claude' && a.name === 'empty-canon'));
  // (b) empty-canon için link/move/convert YOK (hub'da yok → dangling junction/symlink üretirdi)
  assert.ok(!actions.some(a => a.name === 'empty-canon' && ['link', 'move', 'convert'].includes(a.kind)),
    'boş kanonik hiçbir ajanda link/move/convert üretmemeli');
  // (c) hub'daki normal skill üç ajanda da link (regression)
  const links = actions.filter(a => a.kind === 'link').map(a => `${a.agent}:${a.name}`).sort();
  assert.deepEqual(links, ['claude:skill-a', 'opencode:skill-a', 'pi:skill-a']);
});

// --- Task 3: executePlan + readLock ---

const { executePlan, readLock } = require('./wise-skill-hub.js');

function ctx(root) {
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub, { recursive: true });
  const agents = ['claude', 'opencode', 'pi'].map(n => {
    const dir = path.join(root, 'agents', n); fs.mkdirSync(dir, { recursive: true });
    return { name: n, dir, scan: scanDir(dir) };
  });
  return { hub, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

test('executePlan: move hub\'a taşır + ajanda link oluşturur; backup yazılır', () => {
  const root = tmpdir(); const c = ctx(root);
  fs.mkdirSync(path.join(c.agents[0].dir, 'orphan')); fs.writeFileSync(path.join(c.agents[0].dir, 'orphan', 'SKILL.md'), 'O');
  const backupDir = path.join(root, 'backup');
  const { done, failed } = executePlan(
    [{ kind: 'move', agent: 'claude', name: 'orphan' }],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir, log: () => {} }
  );
  assert.equal(failed.length, 0);
  assert.equal(done.length, 1);
  assert.ok(fs.existsSync(path.join(c.hub, 'orphan', 'SKILL.md')), 'hub\'da artık var');
  assert.ok(fs.lstatSync(path.join(c.agents[0].dir, 'orphan')).isSymbolicLink(), 'ajanda link kaldı');
  assert.ok(fs.existsSync(path.join(backupDir, 'claude', 'orphan')), 'backup alındı');
});

test('executePlan: convert özdeşi link yapar, remove-empty siler, skip uygulanmaz', () => {
  const root = tmpdir(); const c = ctx(root);
  fs.mkdirSync(path.join(c.hub, 'same')); fs.writeFileSync(path.join(c.hub, 'same', 'SKILL.md'), 'S');
  fs.mkdirSync(path.join(c.agents[1].dir, 'same'));
  fs.cpSync(path.join(c.hub, 'same'), path.join(c.agents[1].dir, 'same'), { recursive: true });
  fs.mkdirSync(path.join(c.agents[2].dir, 'emptydir'));
  const { done, failed } = executePlan(
    [
      { kind: 'convert', agent: 'opencode', name: 'same', target: path.join(c.hub, 'same') },
      { kind: 'skip-drift', agent: 'claude', name: 'x' },
      { kind: 'remove-empty', agent: 'pi', name: 'emptydir' },
    ],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir: null, log: () => {} }
  );
  assert.equal(failed.length, 0);
  assert.ok(fs.lstatSync(path.join(c.agents[1].dir, 'same')).isSymbolicLink(), 'convert → junction/symlink');
  assert.ok(!fs.existsSync(path.join(c.agents[2].dir, 'emptydir')), 'boş klasör silindi');
  assert.equal(done.filter(a => a.kind === 'skip-drift').length, 0, 'skip action uygulanmaz');
});

test('executePlan: link action oluşturur ve hedefe okunur', () => {
  const root = tmpdir(); const c = ctx(root);
  fs.mkdirSync(path.join(c.hub, 'lskill')); fs.writeFileSync(path.join(c.hub, 'lskill', 'SKILL.md'), 'L');
  const { failed } = executePlan(
    [{ kind: 'link', agent: 'pi', name: 'lskill', target: path.join(c.hub, 'lskill') }],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir: null, log: () => {} }
  );
  assert.equal(failed.length, 0);
  assert.equal(fs.readFileSync(path.join(c.agents[2].dir, 'lskill', 'SKILL.md'), 'utf8'), 'L');
});

test('readLock: bozuk/eksik dosyada güvenli fallback', () => {
  const root = tmpdir();
  assert.deepEqual(readLock(path.join(root, 'yok.json')), { skills: {} });
  const bad = path.join(root, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  assert.deepEqual(readLock(bad), { skills: {} });
});

// --- Fix round 1: default-branch çift kayıt regression testi ---

test('executePlan: bilinmeyen skip-olmayan kind yalnız failed\'a düşer, done\'a değil', () => {
  const root = tmpdir(); const c = ctx(root);
  const { done, failed } = executePlan(
    [{ kind: 'bogus-kind', agent: 'claude', name: 'x' }],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir: null, log: () => {} }
  );
  assert.equal(failed.length, 1, 'failed\'da');
  assert.equal(done.length, 0, 'done\'da OLMAMALI (çift kayıt yok)');
  assert.ok(!fs.existsSync(path.join(c.agents[0].dir, 'x')), 'fs tarafında değişiklik yok');
});

// --- Task 4: check komutu (GitHub API + bmad) ---

const { repoFromUrl, checkUpstream, parseBmadManifest, parseBmodToml, checkBmad } = require('./wise-skill-hub.js');

test('repoFromUrl: GitHub URL\'den owner/repo çıkarır', () => {
  assert.deepEqual(repoFromUrl('https://github.com/vercel-labs/agent-browser.git'), { owner: 'vercel-labs', repo: 'agent-browser' });
  assert.deepEqual(repoFromUrl('https://github.com/expo/skills'), { owner: 'expo', repo: 'skills' });
  assert.equal(repoFromUrl('https://example.com/x'), null);
});

test('checkUpstream: tarih karşılaştırması + pinned commit + hata yolları', async () => {
  const fakeFetch = async (url) => {
    if (url.includes('limit-test')) return { status: 403, ok: false };
    return {
      status: 200, ok: true,
      json: async () => [{ sha: 'deadbeef', commit: { committer: { date: '2026-12-10T00:00:00Z' } } }],
    };
  };
  const lockSkills = {
    'guncel-skill': { source: 'o/r1', skillPath: 'skills/guncel-skill/SKILL.md', updatedAt: '2026-12-11T00:00:00Z', sourceUrl: 'https://github.com/o/r1.git' },
    'eski-skill': { source: 'o/r2', skillPath: 'skills/eski-skill/SKILL.md', updatedAt: '2026-12-01T00:00:00Z', sourceUrl: 'https://github.com/o/r2.git' },
    'pinned': { source: 'o/r3', commit: 'f2aa3c6', skillPath: 'skills/pinned/SKILL.md', updatedAt: '2026-12-09T00:00:00Z', sourceUrl: 'https://github.com/o/r3.git' },
    'limitli': { source: 'o/r4', skillPath: 'skills/limitli/SKILL.md', updatedAt: '2026-12-01T00:00:00Z', sourceUrl: 'https://github.com/limit-test/r4.git' },
  };
  const res = await checkUpstream(lockSkills, fakeFetch);
  const by = Object.fromEntries(res.map(r => [r.name, r]));
  assert.equal(by['guncel-skill'].outdated, false);
  assert.equal(by['eski-skill'].outdated, true);
  assert.equal(by['pinned'].outdated, true, 'SHA farklı → outdated');
  assert.ok(by['limitli'].error, '403 → error kaydı');
});

test('parseBmadManifest: installation.version ve lastUpdated çıkarır', () => {
  const txt = fs.readFileSync(path.join(__dirname, 'fixtures', 'manifest.yaml'), 'utf8');
  const r = parseBmadManifest(txt);
  assert.equal(r.version, '6.12.4');
  assert.ok(r.lastUpdated);
});

test('checkBmad: v6 fallback — manifest.yaml (v7 marker yok)', () => {
  const fakeRun = (cmd, args) => ({ status: 0, stdout: '6.13.0\n' });
  const r = checkBmad({
    manifestPath: path.join(__dirname, 'fixtures', 'manifest.yaml'),
    v7Path: path.join(__dirname, 'fixtures', 'yok-bmod.toml'),
    runImpl: fakeRun,
  });
  assert.equal(r.local, '6.12.4');
  assert.equal(r.latest, '6.13.0');
  assert.equal(r.outdated, true);
});

test('parseBmodToml: [bmod] bölümünden version çıkarır', () => {
  const txt = '[bmod]\ncode = "core-tools"\nversion = "9.9.9"\nskills = ["a", "b"]\n[[bmod.config_questions]]\nkey = "k"\ndefault = "1.0"\n';
  assert.equal(parseBmodToml(txt), '9.9.9');
});

test('checkBmad: v7 marker (bmod.toml) v6 manifestine öncelikli', () => {
  const fakeRun = (cmd, args) => ({ status: 0, stdout: '9.9.9\n' });
  const r = checkBmad({
    manifestPath: path.join(__dirname, 'fixtures', 'manifest.yaml'),
    v7Path: path.join(__dirname, 'fixtures', 'bmod.toml'),
    runImpl: fakeRun,
  });
  assert.equal(r.local, '9.9.9', 'v7 sürümü manifest yerine kullanıldı');
  assert.equal(r.outdated, false, '9.9.9 == 9.9.9 → outdated değil');
});

// --- Task 5: apply komutu ---

const { cmdApply, legacyResolved } = require('./wise-skill-hub.js');

test('cmdApply: isimleri skills update\'e geçirir, hub\'ı yedekler, kod 0 döner', async () => {
  const root = tmpdir();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const c = ctx(root); // Task 3'teki ctx(): {hub, agents, agentsByName}
  fs.mkdirSync(path.join(c.hub, 'skill-a')); fs.writeFileSync(path.join(c.hub, 'skill-a', 'SKILL.md'), 'A');
  // Çakışma çözümü: ctx() hubScan döner değil; fake, hub'ı ÇAĞRI ANINDA tarasın
  // (skill-a içeriği bu çağrıdan önce oluşturuldu → hubScan'de görünür).
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const deps = { spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: path.join(root, 'backup'), resolved: legacyResolved(root) };
  const code = await cmdApply(['skill-a'], {}, deps);
  assert.equal(code, 0);
  const upd = calls.find(x => x.cmd === 'npx' && Array.isArray(x.args) && x.args.includes('update'));
  assert.ok(upd, 'npx skills update çağrıldı');
  assert.ok(upd.args.includes('skill-a'), 'isim filtresi iletildi');
  assert.ok(upd.args.includes('-g') && upd.args.includes('-y'));
  assert.ok(fs.existsSync(path.join(deps.backupDir, 'hub', 'skill-a')), 'hub yedeği alındı');
});

test('cmdApply --bmad: BMAD_UPDATE_CMD çalıştırılır', async () => {
  const root = tmpdir();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args }); return { status: 0 }; };
  const c = ctx(root);
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const code = await cmdApply([], { bmad: true }, { spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, resolved: legacyResolved(root) });
  assert.equal(code, 0);
  const bmad = calls.find(x => x.cmd === 'npx' && Array.isArray(x.args) && x.args.some(a => String(a).includes('bmad-method')));
  assert.ok(bmad, 'bmad update komutu parçalanıp çalıştırıldı');
  assert.ok(bmad.args.includes('bmad-method@latest'), '@latest pin spawn edilen args\'te');
});

// --- Final review fix: apply exit-code yayılımı (spec "Hata yönetimi": CLI başarısız → çıkış kodu 1) ---

test('cmdApply: skills update BAŞARISIZ + senkron temiz — senkron yine çalışır, kod 1 döner', async () => {
  const root = tmpdir();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args }); return { status: 1 }; };
  const c = ctx(root);
  fs.mkdirSync(path.join(c.hub, 'skill-a')); fs.writeFileSync(path.join(c.hub, 'skill-a', 'SKILL.md'), 'A');
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const code = await cmdApply(['skill-a'], {}, { spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null, resolved: legacyResolved(root) });
  assert.equal(code, 1, 'başarısız update → dönüş kodu 1 (temiz senkron bunu gizlememeli)');
  const upd = calls.find(x => x.cmd === 'npx' && Array.isArray(x.args) && x.args.includes('update'));
  assert.ok(upd, 'update çağrısı oldu');
  // Senkron adımı update başarısızlığına rağmen çalıştı: link action'lar uygulandı.
  assert.ok(fs.lstatSync(path.join(c.agents[0].dir, 'skill-a')).isSymbolicLink(), 'claude ajanda link kuruldu');
  assert.ok(fs.lstatSync(path.join(c.agents[1].dir, 'skill-a')).isSymbolicLink(), 'opencode ajanda link kuruldu');
  assert.ok(fs.lstatSync(path.join(c.agents[2].dir, 'skill-a')).isSymbolicLink(), 'pi ajanda link kuruldu');
});

test('cmdApply: isimsiz apply (full update) — tüm hub dir skill\'leri yedeklenir, update isimsiz gider', async () => {
  const root = tmpdir();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const c = ctx(root);
  fs.mkdirSync(path.join(c.hub, 'skill-x')); fs.writeFileSync(path.join(c.hub, 'skill-x', 'SKILL.md'), 'X');
  fs.mkdirSync(path.join(c.hub, 'skill-y')); fs.writeFileSync(path.join(c.hub, 'skill-y', 'SKILL.md'), 'Y');
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const deps = { spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: path.join(root, 'backup'), resolved: legacyResolved(root) };
  const code = await cmdApply([], {}, deps);
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(deps.backupDir, 'hub', 'skill-x', 'SKILL.md'), 'utf8'), 'X', 'skill-x içeriğiyle yedeklendi');
  assert.ok(fs.existsSync(path.join(deps.backupDir, 'hub', 'skill-y', 'SKILL.md')), 'skill-y yedeklendi');
  const upd = calls.find(x => x.cmd === 'npx' && Array.isArray(x.args) && x.args.includes('update'));
  assert.ok(upd, 'npx skills update çağrıldı');
  assert.deepEqual(upd.args, ['skills', 'update', '-g', '-y'], 'isimsiz → args\'te ek isim yok');
});

// --- Task 6: export-hub / import-hub (makinelar arası hub transferi) ---

const { cmdExportHub, cmdImportHub } = require('./wise-skill-hub.js');

function mkSkill(dir, name, content) {
  const d = path.join(dir, name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), content);
  return d;
}

test('export+import round-trip: önizleme hiçbir şey değiştirmez, apply yedekleyip yazar (Test A)', () => {
  const root = tmpdir();
  const hub1 = path.join(root, 'machine1', 'hub');
  const hub1Lock = path.join(root, 'machine1', '.skill-lock.json');
  mkSkill(hub1, 'X', 'X-icerik'); mkSkill(hub1, 'Y', 'Y-v1');
  fs.writeFileSync(hub1Lock, JSON.stringify({ skills: { X: { source: 'o/r', skillPath: 'skills/X/SKILL.md' } } }, null, 2));
  const tempOut = path.join(root, 'export.tar.gz');

  const ec = cmdExportHub({ hubDir: hub1, lockFile: hub1Lock, homeDir: path.join(root, 'machine1'), out: tempOut });
  assert.equal(ec, 0);
  assert.ok(fs.existsSync(tempOut), 'export dosyası oluştu');
  assert.ok(!fs.existsSync(path.join(hub1, '.skill-lock-export.json')), 'geçici lock kopyası export sonrası silinmiş');

  // hub2 fixture: Y farklı içerikle + X yok
  const hub2 = path.join(root, 'machine2', 'hub');
  const hub2Lock = path.join(root, 'machine2', '.skill-lock.json');
  mkSkill(hub2, 'Y', 'Y-v2-farkli');
  const yOriginal = fs.readFileSync(path.join(hub2, 'Y', 'SKILL.md'), 'utf8');

  // Önizleme: hiçbir şey değişmez, sync çağrılmaz
  let syncCalled = false;
  const previewCode = cmdImportHub(tempOut, { apply: false, hubDir: hub2, lockFile: hub2Lock, syncImpl: () => { syncCalled = true; return 0; } });
  assert.equal(previewCode, 0);
  assert.equal(syncCalled, false, 'önizleme sync çağırmaz');
  assert.ok(!fs.existsSync(path.join(hub2, 'X')), 'önizleme X\'i kopyalamaz');
  assert.equal(fs.readFileSync(path.join(hub2, 'Y', 'SKILL.md'), 'utf8'), yOriginal, 'önizleme Y\'ye dokunmaz');

  // Apply: X kopyalanır, Y yedeklenip üzerine yazılır
  const backupDir = path.join(root, 'backup');
  const applyCode = cmdImportHub(tempOut, { apply: true, hubDir: hub2, lockFile: hub2Lock, backupDir, syncImpl: () => 0 });
  assert.equal(applyCode, 0);
  assert.equal(fs.readFileSync(path.join(hub2, 'X', 'SKILL.md'), 'utf8'), 'X-icerik', 'X kopyalandı');
  assert.equal(fs.readFileSync(path.join(hub2, 'Y', 'SKILL.md'), 'utf8'), 'Y-v1', 'Y içeriği incoming ile değişti');
  assert.equal(fs.readFileSync(path.join(backupDir, 'hub', 'Y', 'SKILL.md'), 'utf8'), yOriginal, 'Y\'nin ORİJİNALi yedekte');
});

test('import-hub: identical skill apply sonrası yeniden yazılmaz/yedeklenmez (Test B)', () => {
  const root = tmpdir();
  const hub1 = path.join(root, 'm1', 'hub');
  mkSkill(hub1, 'S', 'ayni-icerik');
  const out = path.join(root, 'e.tar.gz');
  assert.equal(cmdExportHub({ hubDir: hub1, lockFile: path.join(root, 'm1', 'lock-yok.json'), out }), 0);
  const hub2 = path.join(root, 'm2', 'hub');
  mkSkill(hub2, 'S', 'ayni-icerik');
  const code = cmdImportHub(out, { apply: true, hubDir: hub2, lockFile: path.join(root, 'm2', 'lock.json'), backupDir: path.join(root, 'bk'), syncImpl: () => 0 });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(hub2, 'S', 'SKILL.md'), 'utf8'), 'ayni-icerik');
  assert.ok(!fs.existsSync(path.join(root, 'bk', 'hub', 'S')), 'identical yedeklenmez (yeniden yazılmaz)');
});

test('import-hub: dosya yok/geçersiz → return 1 (Test C)', () => {
  const root = tmpdir();
  const code = cmdImportHub(path.join(root, 'yok.tar.gz'), { hubDir: path.join(root, 'hub'), lockFile: path.join(root, 'lock.json'), syncImpl: () => 0 });
  assert.equal(code, 1);
});

test('import-hub: PROTECTED (aso) local\'de yoksa bile kopyalanmaz (Test D)', () => {
  const root = tmpdir();
  const hub1 = path.join(root, 'm1', 'hub');
  mkSkill(hub1, 'aso', 'protected-icerik'); mkSkill(hub1, 'normal', 'n');
  const out = path.join(root, 'e.tar.gz');
  assert.equal(cmdExportHub({ hubDir: hub1, lockFile: path.join(root, 'm1', 'lock.json'), out }), 0);
  const hub2 = path.join(root, 'm2', 'hub'); // hiç yok
  const code = cmdImportHub(out, { apply: true, hubDir: hub2, lockFile: path.join(root, 'm2', 'lock.json'), backupDir: path.join(root, 'bk'), syncImpl: () => 0 });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(hub2, 'aso')), 'aso OLUŞMUZ');
  assert.ok(fs.existsSync(path.join(hub2, 'normal', 'SKILL.md')), 'normal kopyalandı');
});

test('import-hub: lockfile merge — local lock yoksa incoming X kaydı yazılır (Test E)', () => {
  const root = tmpdir();
  const hub1 = path.join(root, 'm1', 'hub');
  const hub1Lock = path.join(root, 'm1', '.skill-lock.json');
  mkSkill(hub1, 'X', 'x');
  fs.writeFileSync(hub1Lock, JSON.stringify({ skills: { X: { source: 'o/r', skillPath: 'skills/X/SKILL.md', commit: 'abc123' } } }, null, 2));
  const out = path.join(root, 'e.tar.gz');
  assert.equal(cmdExportHub({ hubDir: hub1, lockFile: hub1Lock, out }), 0);
  const hub2 = path.join(root, 'm2', 'hub');
  const hub2Lock = path.join(root, 'm2', 'lock.json'); // local lock YOK
  const code = cmdImportHub(out, { apply: true, hubDir: hub2, lockFile: hub2Lock, backupDir: path.join(root, 'bk'), syncImpl: () => 0 });
  assert.equal(code, 0);
  const lock = JSON.parse(fs.readFileSync(hub2Lock, 'utf8'));
  assert.ok(lock.skills && lock.skills.X, 'hub2 lock\'unda X kaydı var');
  assert.equal(lock.skills.X.source, 'o/r');
});