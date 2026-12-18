'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  isValidName, normalizeTags, validateSetup, readSetupFile, parseQualifiedName,
  sourceCacheDir, refreshSources, loadCatalog, findCatalogEntry,
  cmdSetupList, cmdSetupPublish, resolveConfig,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-setups-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkSetup(name, over = {}) {
  return { name, description: `${name} setup`, recommendedBy: 'ali', tags: ['Postgres', ' SQL '], skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'], ...over };
}
function resolvedWith(home, cfg, hubFiles = {}) {
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, ...cfg });
  const r = resolveConfig({ homeDir: home });
  for (const [rel, content] of Object.entries(hubFiles)) writeJson(path.join(r.paths.hubRoot, rel), content);
  return r;
}

test('isValidName / normalizeTags: geçerli adlar, normalize + tekilleştirme, hatalar', () => {
  assert.equal(isValidName('postgres'), true);
  assert.equal(isValidName('pg-skill_v2.1'), true);
  assert.equal(isValidName('../evil'), false);
  assert.equal(isValidName('a/b'), false);
  assert.equal(isValidName('a..b'), false);
  assert.equal(isValidName(''), false);
  assert.deepEqual(normalizeTags([' React ', 'react', 'NextJS']), ['react', 'nextjs']);
  assert.throws(() => normalizeTags('react'), (e) => e.code === 'EINVALID');
  assert.throws(() => normalizeTags(['ok', '']), (e) => e.code === 'EINVALID');
});

test('validateSetup: varsayılanlar, normalizasyon ve EINVALID yolları', () => {
  const min = validateSetup({ name: 'mini' });
  assert.deepEqual(min, { name: 'mini', description: '', recommendedBy: null, tags: [], skills: [], agents: [], mcp: [] });
  const explicitNull = validateSetup({ name: 'mini', recommendedBy: null });
  assert.equal(explicitNull.recommendedBy, null);
  const v = validateSetup(mkSetup('frontend', { expectedName: 'frontend' }));
  assert.deepEqual(v.tags, ['postgres', 'sql']);
  for (const bad of [
    { name: '../evil' }, { name: 'ok', skills: 'x' }, { name: 'ok', skills: ['a/b'] },
    { name: 'ok', tags: [''] }, { name: 'ok', mcp: ['../x'] }, { name: 'ok', description: 5 },
    { name: 'ok', recommendedBy: 5 },
  ]) {
    assert.throws(() => validateSetup(bad), (e) => e.code === 'EINVALID', JSON.stringify(bad));
  }
  assert.throws(() => validateSetup({ name: 'a' }, { expectedName: 'b' }), (e) => e.code === 'EINVALID');
  const dir = tmpdir(); const good = path.join(dir, 'frontend.json'); writeJson(good, mkSetup('frontend'));
  assert.equal(readSetupFile(good).name, 'frontend');
  const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  assert.throws(() => readSetupFile(bad), (e) => e.code === 'EINVALID');
  assert.throws(() => readSetupFile(path.join(dir, 'yok.json')), (e) => e.code === 'EINVALID');
});

test('parseQualifiedName: source:setup ve hatalı biçimler', () => {
  assert.deepEqual(parseQualifiedName('postgres'), { source: null, name: 'postgres' });
  assert.deepEqual(parseQualifiedName('public:postgres'), { source: 'public', name: 'postgres' });
  assert.deepEqual(parseQualifiedName('hub:postgres'), { source: 'hub', name: 'postgres' });
  assert.throws(() => parseQualifiedName('../x'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseQualifiedName('public:../x'), (e) => e.code === 'EINVALID');
});

test('refreshSources: clone/pull + hata satırları; sourceCacheDir', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [
    { name: 'public', url: 'https://x/public.git', branch: 'main' },
    { name: 'bad', url: 'https://x/bad.git' },
  ] });
  assert.equal(sourceCacheDir(r.paths, 'public'), path.join(r.paths.sourcesDir, 'public'));
  const pd = sourceCacheDir(r.paths, 'public'); mkdirp(pd);
  const calls = [];
  const fakeGit = (args) => {
    calls.push(args);
    if (args.includes('https://x/bad.git')) return { status: 1, stdout: '', stderr: 'fatal: repo yok' };
    return { status: 0, stdout: '', stderr: '' };
  };
  const res = refreshSources({ config: r.config, paths: r.paths, gitImpl: fakeGit });
  assert.equal(res.ok, false);
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].name, 'public'); assert.equal(res.results[0].ok, true);
  assert.ok(calls.some(a => a[0] === '-C')); // public cache vardı → pull
  assert.ok(calls.some(a => a[0] === 'clone' && a.includes('https://x/bad.git')));
  assert.equal(res.results[1].ok, false);
  assert.match(res.results[1].error, /repo yok/);
});
function mkdirp(d) { fs.mkdirSync(d, { recursive: true }); }

test('loadCatalog: hub öncelikli, kaynaklar sıralı, uyarı kodları', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company }, setupSources: [
    { name: 'public', url: 'https://x/public.git' }, { name: 'missing', url: 'https://x/missing.git' },
  ] });
  const r = resolveConfig({ homeDir: home });
  writeJson(path.join(company, 'setups', 'frontend.json'), mkSetup('frontend'));
  fs.writeFileSync(path.join(company, 'setups', 'bozuk.json'), '{ bozuk');
  const pub = sourceCacheDir(r.paths, 'public');
  writeJson(path.join(pub, 'setups', 'frontend.json'), mkSetup('frontend', { description: 'kaynak kopyasi' }));
  writeJson(path.join(pub, 'setups', 'postgres.json'), mkSetup('postgres'));
  const { setups, warnings } = loadCatalog({ config: r.config, paths: r.paths });
  assert.deepEqual(setups.map(s => `${s.source}:${s.setup.name}`), ['hub:frontend', 'public:postgres']);
  assert.ok(warnings.some(w => w.code === 'invalid-setup' && w.name === 'bozuk.json'));
  assert.ok(warnings.some(w => w.code === 'duplicate-setup' && w.source === 'public' && w.name === 'frontend'));
  assert.ok(warnings.some(w => w.code === 'source-not-cached' && w.source === 'missing'));
  assert.equal(findCatalogEntry(setups, 'postgres').source, 'public');
  assert.equal(findCatalogEntry(setups, 'public:postgres').source, 'public');
  assert.equal(findCatalogEntry(setups, 'public:frontend'), null);
  assert.equal(findCatalogEntry(setups, 'hub:frontend').source, 'hub');
});

test('cmdSetupList: filtre + refresh hata kodu; kaynak ağa çıkmadan listelenir', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] },
    { 'setups/frontend.json': mkSetup('frontend') });
  const out = [];
  assert.equal(cmdSetupList({ resolved: r, log: (...a) => out.push(a.join(' ')) }), 0);
  const text = out.join('\n');
  assert.ok(text.includes('frontend') && text.includes('hub'));
  assert.ok(text.includes('public'), 'önbelleksiz kaynak uyarısı görünmeli');
  const r2 = resolvedWith(tmpdir(), { hub: { root: path.join(home, 'company') }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const out2 = [];
  const code = cmdSetupList({ resolved: r2, refresh: true, gitImpl: () => ({ status: 1, stderr: 'offline' }), log: (...a) => out2.push(a.join(' ')) });
  assert.equal(code, 1);
  assert.ok(out2.join('\n').includes('frontend'), 'refresh hatasına rağmen önbellek listelendi');
});

test('cmdSetupPublish: doğrular, kopyalar; farklıysa yedekler; aynıysa dokunmaz', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') } });
  const srcDir = tmpdir();
  const file = path.join(srcDir, 'pg.json'); writeJson(file, mkSetup('postgres'));
  const logs = [];
  assert.equal(cmdSetupPublish({ file, resolved: r, log: (...a) => logs.push(a.join(' ')) }), 0);
  const target = path.join(r.paths.setupsDir, 'postgres.json');
  assert.ok(fs.existsSync(target));
  assert.ok(logs.join('\n').includes('git'), 'git ipucu loglandı');
  // ikinci publish aynı içerik → yedek yok
  assert.equal(cmdSetupPublish({ file, resolved: r, log: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'hub', 'setups', 'postgres.json')));
  // farklı içerik → yedek + üzerine yaz
  const file2 = path.join(srcDir, 'pg2.json'); writeJson(file2, mkSetup('postgres', { description: 'yeni' }));
  assert.equal(cmdSetupPublish({ file: file2, resolved: r, log: () => {} }), 0);
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).description, 'yeni');
  assert.ok(fs.existsSync(path.join(r.paths.backupDir, 'hub', 'setups', 'postgres.json')));
  // geçersiz dosya → 1, yazma yok
  const bad = path.join(srcDir, 'bad.json'); writeJson(bad, { name: '../evil' });
  assert.equal(cmdSetupPublish({ file: bad, resolved: r, log: () => {}, err: () => {} }), 1);
});

test('refreshSources: ilk clone öncesi sourcesDir oluşturulur', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [
    { name: 'fresh', url: 'https://x/fresh.git' },
  ] });
  assert.ok(!fs.existsSync(r.paths.sourcesDir));
  let parentExistedAtCall = false;
  let cloneCalled = false;
  const fakeGit = (args) => {
    if (args[0] === 'clone') {
      cloneCalled = true;
      parentExistedAtCall = fs.existsSync(r.paths.sourcesDir);
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  const res = refreshSources({ config: r.config, paths: r.paths, gitImpl: fakeGit });
  assert.equal(res.ok, true);
  assert.equal(res.results[0].ok, true);
  assert.equal(cloneCalled, true);
  assert.equal(parentExistedAtCall, true, 'clone çağrıldığında kaynak kök dizini var olmalı');
});

test('invalid-source: metin olmayan kaynak adı ? olarak normalize edilir', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [
    { name: 42, url: 'https://x/a.git' },
    { url: 'https://x/b.git' },
  ] });
  const res = refreshSources({ config: r.config, paths: r.paths, gitImpl: () => ({ status: 0, stdout: '', stderr: '' }) });
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].name, '?');
  assert.equal(res.results[0].error, 'invalid-source');
  assert.equal(res.results[1].name, '?');
  assert.equal(res.results[1].error, 'invalid-source');
  const { warnings } = loadCatalog({ config: r.config, paths: r.paths });
  const invalid = warnings.filter(w => w.code === 'invalid-source');
  assert.equal(invalid.length, 2);
  assert.deepEqual(invalid.map(w => w.source), ['?', '?']);
});

test('refreshSources: git throw / kaynak dizini dosya olsa bile satır kaydeder ve diğer kaynağa devam eder', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [
    { name: 'boom', url: 'https://x/boom.git' },
    { name: 'ok', url: 'https://x/ok.git' },
  ] });
  const boomDir = sourceCacheDir(r.paths, 'boom');
  mkdirp(boomDir);
  mkdirp(sourceCacheDir(r.paths, 'ok'));
  const res = refreshSources({
    config: r.config, paths: r.paths,
    gitImpl: (args) => {
      if (args[0] === '-C' && args[1] === boomDir) throw new Error('boom git');
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].name, 'boom');
  assert.equal(res.results[0].ok, false);
  assert.equal(res.results[0].status, null);
  assert.match(res.results[0].error, /boom git/);
  assert.equal(res.results[1].name, 'ok');
  assert.equal(res.results[1].ok, true);
  assert.equal(res.results[1].error, null);

  // sourcesDir bir dosya ise clone/mkdir hatası satır olarak döner, throw etmez
  const home2 = tmpdir();
  const r2 = resolvedWith(home2, { hub: { root: path.join(home2, 'company') }, setupSources: [
    { name: 'uncached', url: 'https://x/uncached.git' },
  ] });
  fs.mkdirSync(path.dirname(r2.paths.sourcesDir), { recursive: true });
  fs.writeFileSync(r2.paths.sourcesDir, 'not-a-dir');
  let thrown = null;
  let res2 = null;
  try {
    res2 = refreshSources({ config: r2.config, paths: r2.paths, gitImpl: () => ({ status: 0, stdout: '', stderr: '' }) });
  } catch (e) { thrown = e; }
  assert.equal(thrown, null);
  assert.equal(res2.ok, false);
  assert.equal(res2.results.length, 1);
  assert.equal(res2.results[0].name, 'uncached');
  assert.equal(res2.results[0].ok, false);
  assert.equal(res2.results[0].status, null);
  assert.ok(res2.results[0].error && res2.results[0].error.length > 0);
});

test('cmdSetupPublish: symlink hedefe yazmaz, exit 1, hedef dosya dokunulmaz (canlı + kırık)', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') } });
  const srcDir = tmpdir();
  const file = path.join(srcDir, 'postgres.json');
  writeJson(file, mkSetup('postgres'));
  mkdirp(r.paths.setupsDir);
  const target = path.join(r.paths.setupsDir, 'postgres.json');
  const outside = path.join(home, 'outside-publish.json');
  fs.writeFileSync(outside, 'OUTSIDE-PUBLISH');
  fs.symlinkSync(outside, target, 'file');
  const errs = [];
  assert.equal(cmdSetupPublish({ file, resolved: r, log: () => {}, err: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.length > 0);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'OUTSIDE-PUBLISH');
  assert.ok(fs.lstatSync(target).isSymbolicLink());

  // kırık symlink hedefi: dış dosya oluşturulmaz, symlink korunur
  const home2 = tmpdir();
  const r2 = resolvedWith(home2, { hub: { root: path.join(home2, 'company') } });
  mkdirp(r2.paths.setupsDir);
  const target2 = path.join(r2.paths.setupsDir, 'postgres.json');
  const missingOutside = path.join(home2, 'must-not-be-created.json');
  fs.symlinkSync(missingOutside, target2, 'file');
  const errs2 = [];
  assert.equal(cmdSetupPublish({ file, resolved: r2, log: () => {}, err: (...a) => errs2.push(a.join(' ')) }), 1);
  assert.ok(errs2.length > 0);
  assert.ok(!fs.existsSync(missingOutside));
  assert.ok(fs.lstatSync(target2).isSymbolicLink());
});

test('cmdSetupPublish: recommendedBy olmadan yayınlanan minimal setup katalogda okunur; tekrar yayın yedek üretmez', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') } });
  const srcDir = tmpdir();
  const file = path.join(srcDir, 'minimal.json');
  writeJson(file, { name: 'minimal', description: 'd' });
  const errors = [];
  assert.equal(cmdSetupPublish({ file, resolved: r, log: () => {}, err: (...a) => errors.push(a.join(' ')) }), 0);
  assert.deepEqual(errors, []);
  const target = path.join(r.paths.setupsDir, 'minimal.json');
  const written = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(written.recommendedBy, null);
  const { setups, warnings } = loadCatalog({ config: r.config, paths: r.paths });
  assert.deepEqual(setups.map(s => `${s.source}:${s.setup.name}`), ['hub:minimal']);
  assert.deepEqual(warnings, []);
  assert.deepEqual(setups[0].setup, {
    name: 'minimal', description: 'd', recommendedBy: null, tags: [], skills: [], agents: [], mcp: [],
  });
  // aynı içerikle ikinci publish → yedek yok
  assert.equal(cmdSetupPublish({ file, resolved: r, log: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'hub', 'setups', 'minimal.json')));
});
