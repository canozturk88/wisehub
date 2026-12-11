'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { scanDir, dirHash, isEmptyDir, makeLink } = require('./skill-sync.js');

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

const { planSync } = require('./skill-sync.js');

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