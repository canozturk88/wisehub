'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { resolveConfig } = require('../src/config.js');
const collection = require('../src/collection-update.js');
const { cmdCollectionUpdate, planCollectionUpdate } = collection;
const { writeFileAtomic, readJournal } = require('../src/safe-write.js');
const { loadCatalogMetadata } = require('../src/catalog-meta.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-col-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function exists(p) { return fs.existsSync(p); }
/** stdout (`lines`) ve stderr (`errors`) ayrı toplanır; `text()` ikisini birleştirir (uyarılar stderr'e gider). */
function capture() {
  const lines = [];
  const errors = [];
  return {
    lines, errors,
    log: (...a) => lines.push(a.join(' ')),
    errorLog: (...a) => errors.push(a.join(' ')),
    text: () => [...errors, ...lines].join('\n'),
  };
}

function tarEntry(name, content) {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  header[156] = 48; // '0' regular file
  const pad = (512 - (data.length % 512)) % 512;
  return [header, data, Buffer.alloc(pad)];
}

function makeTarGz(files) {
  const chunks = [];
  for (const [name, content] of Object.entries(files)) chunks.push(...tarEntry(name, content));
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function archiveResponse(gz) {
  return {
    ok: true, status: 200,
    arrayBuffer: async () => gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength),
  };
}

function feed(tag = 'v2.0.0', updated = '2026-12-24T00:00:00Z') {
  return {
    ok: true, status: 200,
    text: async () => `<feed><entry><title>${tag}</title><link href="https://github.com/acme/demo/releases/tag/${tag}"/><updated>${updated}</updated></entry></feed>`,
  };
}

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

/**
 * Route tabanlı sahte GitHub: routes['owner/repo'] = { tag, gz | gz(tag), sha | sha(tag), archiveError, commitError }.
 * Ağ yok; her çağrı `calls` içine kaydedilir (başlık/signal doğrulaması için).
 */
function githubFetch(routes) {
  const calls = [];
  const route = (owner, repo) => {
    const r = routes[`${owner}/${repo}`];
    if (!r) throw new Error(`unexpected repo ${owner}/${repo}`);
    return r;
  };
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    let m = /github\.com\/([^/]+)\/([^/]+)\/releases\.atom/.exec(url);
    if (m) return feed(route(m[1], m[2]).tag);
    m = /github\.com\/([^/]+)\/([^/]+)\/tags\.atom/.exec(url);
    if (m) { route(m[1], m[2]); return { ok: true, status: 200, text: async () => '<feed></feed>' }; }
    m = /api\.github\.com\/repos\/([^/]+)\/([^/]+)\/commits\/(.+)$/.exec(url);
    if (m) {
      const r = route(m[1], m[2]);
      if (r.commitError) return r.commitError;
      const sha = typeof r.sha === 'function' ? r.sha(decodeURIComponent(m[3])) : (r.sha || SHA_A);
      return { ok: true, status: 200, json: async () => ({ sha }) };
    }
    m = /codeload\.github\.com\/([^/]+)\/([^/]+)\/tar\.gz\/refs\/tags\/(.+)$/.exec(url);
    if (m) {
      const r = route(m[1], m[2]);
      if (r.archiveError) return r.archiveError;
      return archiveResponse(typeof r.gz === 'function' ? r.gz(decodeURIComponent(m[3])) : r.gz);
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { fetchImpl, calls };
}

const DEMO_SOURCE = 'https://github.com/acme/demo';
const DEMO_ITEM = { collection: 'Demo Collection', source: DEMO_SOURCE, sourceVersion: '1.0.0', tags: ['demo'] };

function mkHub({ items = { 'skills/alpha': DEMO_ITEM }, skills = { alpha: { 'SKILL.md': '# Demo v1\n' } }, lang = 'en', extraConfig = {}, withCatalog = true } = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang, ...extraConfig });
  if (withCatalog) writeJson(path.join(hub, 'catalog.json'), { version: 1, items });
  for (const [name, files] of Object.entries(skills)) {
    for (const [rel, content] of Object.entries(files)) write(path.join(hub, 'skills', name, rel), content);
  }
  return { home, hub, resolved: resolveConfig({ homeDir: home }) };
}

function mkCollectionHub({ archiveFiles, localFiles = { 'SKILL.md': '# Demo v1\n' }, sourceVersion = '1.0.0', skillName = 'alpha', lang = 'en', extraConfig = {} } = {}) {
  const routes = { 'acme/demo': { tag: 'v2.0.0', gz: makeTarGz(archiveFiles) } };
  const { home, hub, resolved } = mkHub({
    items: { [`skills/${skillName}`]: { ...DEMO_ITEM, sourceVersion } },
    skills: { [skillName]: localFiles },
    lang,
    extraConfig,
  });
  const { fetchImpl } = githubFetch(routes);
  return { home, hub, resolved, fetchImpl, routes };
}

const catalogOf = (hub) => readJson(path.join(hub, 'catalog.json'));
const skillFile = (hub, name, rel) => path.join(hub, 'skills', name, rel);

test('collection update: preview writes nothing; apply backs up atomically, journals once, records a SHA pin, updates catalog sourceVersion', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: {
      'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n',
      'demo-2.0.0/skills/alpha/references/new.md': 'new reference\n',
      'demo-2.0.0/skills/other/SKILL.md': 'other skill\n',
      'demo-2.0.0/README.md': 'repo readme\n',
    },
    localFiles: { 'SKILL.md': '# Demo v1\n', 'local-only.txt': 'keep me\n' },
  });
  const pinsFile = path.join(resolved.paths.home, '.wise-skill-hub', 'collection-pins.json');
  const preview = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true, fetchImpl,
    log: preview.log, errorLog: preview.errorLog,
  }), 0);
  const previewOut = JSON.parse(preview.lines.join('\n'));
  assert.equal(previewOut.applied, false);
  assert.equal(previewOut.ok, true);
  assert.equal(previewOut.collection.name, 'Demo Collection');
  assert.equal(previewOut.tag, 'v2.0.0');
  assert.equal(previewOut.summary.updated, 1);
  assert.equal(previewOut.summary.added, 1);
  assert.equal(previewOut.summary.changed, 1);
  assert.equal(previewOut.summary.localExtra, 1);
  assert.equal(previewOut.pin.status, 'verified', 'preview also resolves the commit SHA');
  assert.equal(previewOut.pin.sha, SHA_A);
  assert.equal(previewOut.pin.recorded, false, 'preview records nothing');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');
  assert.equal(exists(skillFile(hub, 'alpha', 'references/new.md')), false);
  assert.equal(exists(resolved.paths.backupDir), false, 'preview must not create backups');
  assert.equal(exists(pinsFile), false, 'preview must not write pins');
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '1.0.0');

  const apply = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'demo collection', apply: true, json: true, fetchImpl,
    log: apply.log, errorLog: apply.errorLog,
  }), 0);
  const applied = JSON.parse(apply.lines.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.ok, true);
  assert.equal(applied.summary.updated, 1);
  assert.equal(applied.summary.errors, 0);
  assert.equal(applied.catalog.changed, true);
  assert.equal(applied.backupDir, resolved.paths.backupDir);
  assert.equal(typeof applied.journal.id, 'string', 'one journal record per apply');
  assert.equal(applied.pin.recorded, true);
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v2\n');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'references/new.md'), 'utf8'), 'new reference\n');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'local-only.txt'), 'utf8'), 'keep me\n');
  const backupFile = path.join(resolved.paths.backupDir, 'collections', 'acme-demo', 'alpha', 'SKILL.md');
  assert.equal(fs.readFileSync(backupFile, 'utf8'), '# Demo v1\n');
  assert.equal(readJson(path.join(resolved.paths.backupDir, 'catalog.json')).items['skills/alpha'].sourceVersion, '1.0.0', 'catalog backup taken too');
  const catalog = catalogOf(hub);
  assert.equal(catalog.items['skills/alpha'].sourceVersion, '2.0.0');
  assert.equal(catalog.items['skills/alpha'].collection, 'Demo Collection');
  assert.equal(catalog.items['skills/alpha'].source, DEMO_SOURCE);
  // Günlük: tek kayıt, skill dizini + katalog yedeği, extra = { collection, tag }
  const { entries } = readJournal({ backupDir: resolved.paths.backupDir });
  const records = entries.filter((e) => e.command === 'collection update');
  assert.equal(records.length, 1);
  assert.equal(records[0].collection, 'Demo Collection');
  assert.equal(records[0].tag, 'v2.0.0');
  assert.deepEqual(records[0].entries.map((e) => e.original).sort(), [
    path.join(hub, 'catalog.json'), path.join(hub, 'skills', 'alpha'),
  ].sort());
  assert.ok(records[0].created.includes(skillFile(hub, 'alpha', 'references/new.md')), 'newly added file is journaled as created');
  // Pin: makine-yerel, tag + sha
  const pin = readJson(pinsFile)['acme/demo'];
  assert.equal(pin.tag, 'v2.0.0');
  assert.equal(pin.sha, SHA_A);
  assert.equal(typeof pin.pinnedAt, 'string');
});

test('collection update: no changed files leaves catalog sourceVersion untouched and reports no-file-changes', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: { 'demo-2.0.0/skills/alpha/SKILL.md': '# Same\n' },
    localFiles: { 'SKILL.md': '# Same\n' },
    sourceVersion: '1.0.0',
  });
  const logs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl,
    log: logs.log, errorLog: logs.errorLog,
  }), 0);
  const result = JSON.parse(logs.lines.join('\n'));
  assert.equal(result.applied, true);
  assert.equal(result.summary.updated, 0);
  assert.ok(result.warnings.includes('no-file-changes'));
  assert.equal(result.backupDir, null);
  assert.equal(result.journal, null, 'nothing written → nothing journaled');
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '1.0.0');
});

test('collection update: archive-too-large, unknown collection and unsafe targets fail safely', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: {
      'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n',
      'demo-2.0.0/skills/alpha/references/new.md': 'new\n',
    },
  });
  const missingLogs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Nope', json: true, fetchImpl,
    log: missingLogs.log, errorLog: missingLogs.errorLog,
  }), 1);
  assert.equal(JSON.parse(missingLogs.lines.join('\n')).error, 'collection-not-found');

  const largeLogs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true,
    fetchImpl: async (url) => {
      if (url.includes('/releases.atom')) return feed();
      return { ok: true, status: 200, headers: { get: (k) => k.toLowerCase() === 'content-length' ? String(30 * 1024 * 1024) : null } };
    },
    log: largeLogs.log, errorLog: largeLogs.errorLog,
  }), 1);
  assert.equal(JSON.parse(largeLogs.lines.join('\n')).error, 'archive-too-large');

  // Symlinked parent directory must not be written through — and preview must already report it (C2 parity).
  const outside = path.join(resolved.paths.home, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  rmTree(path.join(hub, 'skills', 'alpha', 'references'));
  try {
    fs.symlinkSync(outside, path.join(hub, 'skills', 'alpha', 'references'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    return;
  }
  const previewLogs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true, fetchImpl,
    log: previewLogs.log, errorLog: previewLogs.errorLog,
  }), 1);
  const preview = JSON.parse(previewLogs.lines.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.ok, false);
  assert.equal(preview.skills[0].status, 'blocked');
  assert.equal(preview.skills[0].reason, 'unsafe-target');
  assert.equal(preview.skills[0].error, 'references/new.md');
  assert.equal(preview.summary.blocked, 1);
  assert.equal(exists(resolved.paths.backupDir), false);

  const human = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', fetchImpl, log: human.log, errorLog: human.errorLog,
  }), 1);
  assert.ok(human.text().includes('blocked — unsafe target references/new.md'), human.text());

  const applyLogs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl,
    log: applyLogs.log, errorLog: applyLogs.errorLog,
  }), 1);
  const applied = JSON.parse(applyLogs.lines.join('\n'));
  assert.equal(applied.ok, false);
  assert.equal(applied.error, 'unsafe-target');
  assert.equal(applied.skills[0].status, 'blocked');
  assert.equal(applied.summary.blocked, 1);
  assert.equal(exists(resolved.paths.backupDir), false, 'blocked skills are never backed up or written');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n', 'no partial update of a blocked skill');
  assert.equal(fs.readdirSync(outside).length, 0, 'symlink target must not be written');
});

test('collection update: non-outdated local-newer refuses before download', async () => {
  const { resolved } = mkCollectionHub({
    archiveFiles: { 'demo-2.0.0/skills/alpha/SKILL.md': '# x\n' },
    sourceVersion: '3.0.0',
  });
  let downloads = 0;
  const logs = capture();
  const code = await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true,
    fetchImpl: async (url) => {
      if (url.includes('/releases.atom')) return feed('v2.0.0');
      downloads += 1;
      throw new Error('should not download');
    },
    log: logs.log, errorLog: logs.errorLog,
  });
  assert.equal(code, 1);
  assert.equal(JSON.parse(logs.lines.join('\n')).error, 'local-newer');
  assert.equal(downloads, 0);
  assert.ok(planCollectionUpdate);
});

test('isSafeRelativePath: Windows guard rejects ADS/drive paths, trailing dot/space segments and device names; parser applies it', () => {
  const { isSafeRelativePath, parseTarGz } = collection;
  const bad = [
    'SKILL.md:hidden-stream', 'C:/evil.md', 'references/C:/x.md', 'a\\b', '/abs', 'a/./b', 'a/../b', 'a//b', 'a/',
    'foo./bar', 'foo /bar', 'nul.txt', 'CON', 'aux.md', 'com1', 'COM9/x', 'lpt9.log', 'x\0y', 'x\ty',
  ];
  for (const p of bad) assert.equal(isSafeRelativePath(p), false, `should reject ${JSON.stringify(p)}`);
  const good = ['SKILL.md', 'references/new.md', 'com10/x.md', 'nulx/file.txt', 'con-name/README.md', 'a b/c d.md', 'lpt0/ok'];
  for (const p of good) assert.equal(isSafeRelativePath(p), true, `should accept ${JSON.stringify(p)}`);
  // Arşiv ayrıştırıcı aynı filtreyi uygular: ADS/sürücü/aygıt adı girdileri düşer.
  const gz = makeTarGz({
    'demo-2.0.0/skills/alpha/SKILL.md': 'ok\n',
    'demo-2.0.0/skills/alpha/SKILL.md:hidden-stream': 'ads\n',
    'demo-2.0.0/skills/alpha/C:/evil.md': 'evil\n',
    'demo-2.0.0/skills/alpha/nul.txt': 'x\n',
    'demo-2.0.0/skills/alpha/trailing./y.md': 'y\n',
  });
  assert.deepEqual(parseTarGz(gz).map((e) => e.path), ['skills/alpha/SKILL.md']);
});

test('collection update apply: a failing write rolls that skill back from the fresh backup (rolled-back), journals it, and prints per-skill statuses', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: {
      'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n',
      'demo-2.0.0/skills/alpha/references/new.md': 'new\n',
      'demo-2.0.0/skills/alpha/references/late.md': 'late\n',
    },
    localFiles: { 'SKILL.md': '# Demo v1\n', 'keep.txt': 'keep\n' },
  });
  let failures = 0;
  const writeImpl = (file, data, opts) => {
    if (file.endsWith('late.md')) {
      failures += 1;
      throw Object.assign(new Error('disk io error'), { code: 'EIO' });
    }
    return writeFileAtomic(file, data, opts);
  };
  const json = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl, writeImpl,
    log: json.log, errorLog: json.errorLog,
  }), 1);
  const applied = JSON.parse(json.lines.join('\n'));
  assert.equal(applied.ok, false);
  assert.equal(applied.error, 'write-failed');
  assert.equal(applied.summary.rolledBack, 1);
  assert.equal(applied.summary.updated, 0);
  assert.equal(applied.summary.errors, 1);
  assert.equal(failures, 1, 'one op failed');
  const skill = applied.skills[0];
  assert.equal(skill.status, 'rolled-back');
  assert.equal(skill.error, 'EIO');
  assert.equal(skill.rollback.ok, true);
  assert.deepEqual(skill.rollback.failed, []);
  // Geri alma: değişen dosya yedekten, yeni dosya kaldırıldı, oluşturulan dizin temizlendi, yerel-özel korunudu.
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');
  assert.equal(exists(skillFile(hub, 'alpha', 'references')), false, 'created directory removed on rollback');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'keep.txt'), 'utf8'), 'keep\n');
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '1.0.0', 'rolled-back skill does not bump sourceVersion');
  assert.ok(applied.backupDir, 'backup kept for inspection/restore');
  assert.ok(applied.journal && applied.journal.id, 'journal written before the write phase');
  assert.equal(fs.readFileSync(path.join(applied.backupDir, 'collections', 'acme-demo', 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');

  // Aynı hata, insan çıktısı: skill başına durum + yedek dizini + geri alma ipucu.
  const human = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, fetchImpl, writeImpl,
    log: human.log, errorLog: human.errorLog,
  }), 1);
  const text = human.text();
  assert.ok(text.includes('rolled back after write failure (EIO)'), text);
  assert.ok(text.includes(`Backup: ${resolved.paths.backupDir}`), text);
  assert.ok(text.includes('wisehub collection update --restore'), text);
  assert.ok(text.includes('1 rolled back, 1 failed'), text);
});

test('collection update apply: failure on the very first op leaves the skill untouched and marked rolled-back', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: { 'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n' },
  });
  const logs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl,
    writeImpl: () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }); },
    log: logs.log, errorLog: logs.errorLog,
  }), 1);
  const applied = JSON.parse(logs.lines.join('\n'));
  assert.equal(applied.skills[0].status, 'rolled-back');
  assert.equal(applied.skills[0].error, 'EPERM');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');
  assert.equal(applied.warnings.includes('no-file-changes'), false, 'a failed write is not reported as "no changes"');
});

test('collection update apply: a second apply on the same day never overwrites the first backup (alpha → alpha.1)', async () => {
  const gzV2 = makeTarGz({ 'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n' });
  const gzV3 = makeTarGz({ 'demo-3.0.0/skills/alpha/SKILL.md': '# Demo v3\n' });
  const routes = { 'acme/demo': { tag: 'v2.0.0', gz: (tag) => (tag === 'v3.0.0' ? gzV3 : gzV2) } };
  const { hub, resolved } = mkHub();
  const { fetchImpl } = githubFetch(routes);
  const run = async () => {
    const logs = capture();
    const code = await cmdCollectionUpdate({ resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl, log: logs.log, errorLog: logs.errorLog });
    assert.equal(code, 0, logs.text());
    return JSON.parse(logs.lines.join('\n'));
  };
  const first = await run();
  assert.equal(first.pin.status, 'verified');
  routes['acme/demo'].tag = 'v3.0.0';
  const second = await run();
  assert.equal(second.pin.status, 'verified', 'a new release is a new pin, not a moved tag');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v3\n');
  const root = path.join(resolved.paths.backupDir, 'collections', 'acme-demo');
  assert.equal(fs.readFileSync(path.join(root, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n', 'first backup of the day kept');
  assert.equal(fs.readFileSync(path.join(root, 'alpha.1', 'SKILL.md'), 'utf8'), '# Demo v2\n', 'second backup slotted');
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '3.0.0');
  const { entries } = readJournal({ backupDir: resolved.paths.backupDir });
  assert.equal(entries.filter((e) => e.command === 'collection update').length, 2);
});

test('collection update --add-new: archive skills missing locally are previewed as new and applied with draft catalog entries; --restore removes them', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: {
      'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n',
      'demo-2.0.0/skills/beta/SKILL.md': '---\nname: beta\ndescription: Beta\n---\n# Beta\n',
      'demo-2.0.0/skills/beta/scripts/run.sh': 'echo hi\n',
      'demo-2.0.0/skills/gamma/SKILL.md': 'gamma\n',
      'demo-2.0.0/packages/foo/SKILL.md': 'not a skills/ folder\n',
    },
    extraConfig: { protected: ['gamma'] },
  });
  // Varsayılan: katalogda olmayan arşiv skill'leri yok sayılır.
  const plain = await planCollectionUpdate({ resolved, name: 'Demo Collection', fetchImpl });
  assert.deepEqual(plain.skills.map((s) => s.name), ['alpha']);

  const preview = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true, fetchImpl, addNew: true,
    log: preview.log, errorLog: preview.errorLog,
  }), 0);
  const previewOut = JSON.parse(preview.lines.join('\n'));
  assert.equal(previewOut.addNew, true);
  const byName = Object.fromEntries(previewOut.skills.map((s) => [s.name, s]));
  assert.equal(byName.beta.status, 'new');
  assert.deepEqual(byName.beta.added, ['SKILL.md', 'scripts/run.sh']);
  assert.equal(byName.gamma.status, 'skipped');
  assert.equal(byName.gamma.reason, 'protected');
  assert.equal(byName.foo, undefined, 'only direct skills/<name> folders are candidates');
  assert.equal(previewOut.summary.new, 1);
  assert.equal(exists(path.join(hub, 'skills', 'beta')), false);
  assert.equal(catalogOf(hub).items['skills/beta'], undefined);

  const human = capture();
  await cmdCollectionUpdate({ resolved, name: 'Demo Collection', fetchImpl, addNew: true, log: human.log, errorLog: human.errorLog });
  assert.ok(human.text().includes('wisehub collection update "Demo Collection" --apply --add-new'), human.text());

  const apply = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl, addNew: true,
    log: apply.log, errorLog: apply.errorLog,
  }), 0);
  const applied = JSON.parse(apply.lines.join('\n'));
  assert.equal(applied.ok, true);
  assert.equal(applied.summary.updated, 1);
  assert.equal(applied.summary.new, 1);
  assert.equal(fs.readFileSync(skillFile(hub, 'beta', 'SKILL.md'), 'utf8').startsWith('---\nname: beta'), true);
  assert.equal(fs.readFileSync(skillFile(hub, 'beta', 'scripts/run.sh'), 'utf8'), 'echo hi\n');
  assert.deepEqual(catalogOf(hub).items['skills/beta'], {
    source: DEMO_SOURCE, collection: 'Demo Collection', sourceVersion: '2.0.0', status: 'draft',
  });
  assert.equal(loadCatalogMetadata({ resolved }).status, 'ok', 'catalog stays valid');
  assert.equal(exists(path.join(hub, 'skills', 'gamma')), false);
  assert.equal(applied.journal !== null, true);

  const restore = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, restore: true, apply: true, json: true, log: restore.log, errorLog: restore.errorLog,
  }), 0);
  const restored = JSON.parse(restore.lines.join('\n'));
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.failed, []);
  assert.equal(exists(path.join(hub, 'skills', 'beta')), false, 'new skill dir removed by undo');
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '1.0.0');
  assert.equal(catalogOf(hub).items['skills/beta'], undefined);
});

test('collection update: not-found skills report staleness and replacement suggestions (name + description similarity)', async () => {
  const { resolved, fetchImpl } = mkCollectionHub({
    skillName: 'alpha-helper',
    archiveFiles: {
      'demo-2.0.0/skills/alpha-helper-v2/SKILL.md': '---\nname: alpha-helper-v2\ndescription: Helper for alpha tasks\n---\n',
      'demo-2.0.0/skills/deploy-rollback/SKILL.md': '---\nname: deploy-rollback\ndescription: Deployment and rollback guide for beta services\n---\n',
      'demo-2.0.0/skills/unrelated/SKILL.md': '---\nname: unrelated\ndescription: Cooking pasta recipes\n---\n',
    },
    localFiles: { 'SKILL.md': '---\nname: alpha-helper\ndescription: Deployment and rollback guide for alpha services\n---\n# helper\n' },
  });
  const { nameSimilarity, suggestReplacements } = collection;
  assert.equal(nameSimilarity('bmad-core', 'bmad_core'), 1);
  assert.ok(nameSimilarity('alpha', 'beta') < 0.6);

  const logs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true, fetchImpl, log: logs.log, errorLog: logs.errorLog,
  }), 1);
  const out = JSON.parse(logs.lines.join('\n'));
  assert.equal(out.skills[0].status, 'not-found');
  assert.equal(out.skills[0].staleness, 'not-in-archive');
  assert.deepEqual(out.skills[0].suggestions.map((s) => `${s.to}:${s.reason}`), ['alpha-helper-v2:name', 'deploy-rollback:description']);
  assert.ok(out.skills[0].suggestions[0].score >= 0.6);
  assert.equal(out.ok, false, 'nothing can be updated for this collection');

  const human = capture();
  await cmdCollectionUpdate({ resolved, name: 'Demo Collection', fetchImpl, log: human.log, errorLog: human.errorLog });
  const text = human.text();
  assert.ok(text.includes('skills/alpha-helper: not found in GitHub archive'), text);
  assert.ok(text.includes('possible replacement: skills/alpha-helper-v2 (name similarity'), text);
  assert.ok(text.includes('possible replacement: skills/deploy-rollback (description similarity'), text);

  // Doğrudan: eşik altı adaylar önerilmez, en fazla 3 öneri.
  const many = Array.from({ length: 6 }, (_, i) => ({ name: `alpha-helper-${i}`, description: null }));
  const direct = suggestReplacements({ skillName: 'alpha-helper', description: null, candidates: [...many, { name: 'zzz', description: null }] });
  assert.equal(direct.length, 3);
  assert.ok(direct.every((s) => s.to !== 'zzz'));
});

test('collection update --all: processes only outdated collections, continues on error unless --fail-fast, per-collection summary', async () => {
  const gzDemo = makeTarGz({ 'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n' });
  const gzOther = makeTarGz({ 'other-1.1.0/skills/other/SKILL.md': '# Other v2\n' });
  const { hub, resolved } = mkHub({
    items: {
      'skills/alpha': DEMO_ITEM,
      'skills/current': { collection: 'Current', source: 'https://github.com/acme/current', sourceVersion: '2.0.0' },
      'skills/other': { collection: 'Other', source: 'https://github.com/acme/other', sourceVersion: '1.0.0' },
    },
    skills: { alpha: { 'SKILL.md': '# Demo v1\n' }, current: { 'SKILL.md': '# Cur\n' }, other: { 'SKILL.md': '# Other v1\n' } },
  });
  const routes = {
    'acme/demo': { tag: 'v2.0.0', gz: gzDemo },
    'acme/current': { tag: 'v2.0.0', gz: null },
    'acme/other': { tag: 'v1.1.0', gz: gzOther },
  };
  const { fetchImpl } = githubFetch(routes);

  const human = capture();
  assert.equal(await cmdCollectionUpdate({ resolved, all: true, fetchImpl, log: human.log, errorLog: human.errorLog }), 0);
  const text = human.text();
  assert.ok(text.includes('Collection updates — 2 outdated'), text);
  assert.ok(text.includes('acme/demo'), text);
  assert.ok(text.includes('acme/other'), text);
  assert.ok(!text.includes('acme/current'), 'current collection not listed');
  assert.ok(text.includes('wisehub collection update --all --apply'), text);

  routes['acme/other'].archiveError = { ok: false, status: 404 };
  const failing = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, all: true, json: true, fetchImpl, log: failing.log, errorLog: failing.errorLog,
  }), 1);
  const failedOut = JSON.parse(failing.lines.join('\n'));
  assert.equal(failedOut.ok, false);
  assert.deepEqual(failedOut.collections.map((c) => `${c.repo}:${c.status}`), ['acme/demo:preview', 'acme/other:failed']);
  assert.equal(failedOut.collections[1].error, 'archive-not-found');
  assert.equal(failedOut.summary.processed, 2, 'continues after an error by default');

  routes['acme/demo'].archiveError = { ok: false, status: 500 };
  const failFast = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, all: true, json: true, failFast: true, fetchImpl, log: failFast.log, errorLog: failFast.errorLog,
  }), 1);
  const ffOut = JSON.parse(failFast.lines.join('\n'));
  assert.equal(ffOut.summary.processed, 1, '--fail-fast stops at the first failure');
  assert.equal(ffOut.summary.skipped, 1);
  assert.equal(ffOut.collections[0].error, 'HTTP 500');

  delete routes['acme/demo'].archiveError;
  delete routes['acme/other'].archiveError;
  const applied = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, all: true, apply: true, json: true, fetchImpl, log: applied.log, errorLog: applied.errorLog,
  }), 0);
  const appliedOut = JSON.parse(applied.lines.join('\n'));
  assert.equal(appliedOut.applied, true);
  assert.equal(appliedOut.summary.updated, 2);
  assert.equal(appliedOut.summary.failed, 0);
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v2\n');
  assert.equal(fs.readFileSync(skillFile(hub, 'other', 'SKILL.md'), 'utf8'), '# Other v2\n');
  assert.equal(fs.readFileSync(skillFile(hub, 'current', 'SKILL.md'), 'utf8'), '# Cur\n');
  assert.equal(catalogOf(hub).items['skills/other'].sourceVersion, '1.1.0');
  assert.ok(appliedOut.collections.every((c) => c.pin && c.pin.recorded));

  const none = mkHub({
    items: { 'skills/current': { collection: 'Current', source: 'https://github.com/acme/current', sourceVersion: '2.0.0' } },
    skills: { current: { 'SKILL.md': '# Cur\n' } },
  });
  const noneRoutes = { 'acme/current': { tag: 'v2.0.0', gz: null } };
  const noneLogs = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved: none.resolved, all: true, fetchImpl: githubFetch(noneRoutes).fetchImpl, log: noneLogs.log, errorLog: noneLogs.errorLog,
  }), 0);
  assert.ok(noneLogs.text().includes('All collections are current'), noneLogs.text());
});

test('collection update --restore: previews by default; --apply undoes the most recent collection update via the journal; --backup-dir override', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: { 'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n', 'demo-2.0.0/skills/alpha/added.md': 'added\n' },
  });
  const human = capture();
  assert.equal(await cmdCollectionUpdate({ resolved, name: 'Demo Collection', apply: true, fetchImpl, log: human.log, errorLog: human.errorLog }), 0);
  assert.ok(human.text().includes('wisehub collection update --restore'), human.text());
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v2\n');

  // Önizleme: hiçbir şey değişmez.
  const preview = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, restore: true, log: preview.log, errorLog: preview.errorLog,
  }), 0);
  const previewText = preview.text();
  assert.ok(previewText.startsWith('=== Undo collection update '), previewText);
  assert.ok(previewText.includes('restore-tree'), previewText);
  assert.ok(previewText.includes('wisehub collection update --restore --apply'), previewText);
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v2\n');
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '2.0.0');

  const applied = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, restore: true, apply: true, json: true, log: applied.log, errorLog: applied.errorLog,
  }), 0);
  const restored = JSON.parse(applied.lines.join('\n'));
  assert.equal(restored.ok, true);
  assert.equal(restored.applied, true);
  assert.equal(restored.collection, 'Demo Collection');
  assert.equal(restored.tag, 'v2.0.0');
  assert.ok(restored.restored >= 2, 'skill dir + catalog restored');
  assert.deepEqual(restored.failed, []);
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');
  assert.equal(exists(skillFile(hub, 'alpha', 'added.md')), false);
  assert.equal(catalogOf(hub).items['skills/alpha'].sourceVersion, '1.0.0');

  const empty = path.join(resolved.paths.home, 'empty-backup');
  fs.mkdirSync(empty, { recursive: true });
  const none = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, restore: true, backupDir: empty, json: true, log: none.log, errorLog: none.errorLog,
  }), 1);
  assert.equal(JSON.parse(none.lines.join('\n')).error, 'no-journal-entry');
  const missingDir = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, restore: true, backupDir: path.join(resolved.paths.home, 'nope'), log: missingDir.log, errorLog: missingDir.errorLog,
  }), 1);
  assert.ok(missingDir.text().includes('Backup directory not found'), missingDir.text());
});

test('collection update: SHA pin — refuses when the tag moved unless --accept-moved-tag, tolerates lookup errors, new release is not a move', async () => {
  const gzV2 = makeTarGz({ 'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n' });
  const gzV21 = makeTarGz({ 'demo-2.1.0/skills/alpha/SKILL.md': '# Demo v2.1\n' });
  const routes = { 'acme/demo': { tag: 'v2.0.0', gz: (tag) => (tag === 'v2.1.0' ? gzV21 : gzV2), sha: SHA_A } };
  const { hub, resolved } = mkHub();
  const { fetchImpl } = githubFetch(routes);
  const pinsFile = path.join(resolved.paths.home, '.wise-skill-hub', 'collection-pins.json');
  const run = async (extra = {}, json = true) => {
    const logs = capture();
    const code = await cmdCollectionUpdate({
      resolved, name: 'Demo Collection', fetchImpl, json, log: logs.log, errorLog: logs.errorLog, ...extra,
    });
    return { code, out: json ? JSON.parse(logs.lines.join('\n')) : null, text: logs.text() };
  };
  const demo = routes['acme/demo'];

  assert.equal((await run({ apply: true })).code, 0);
  assert.equal(readJson(pinsFile)['acme/demo'].sha, SHA_A);

  // Tag moved: aynı tag, farklı SHA.
  demo.sha = () => SHA_B;
  const preview = await run({});
  assert.equal(preview.code, 0, 'preview is never refused');
  assert.equal(preview.out.pin.status, 'moved');
  assert.equal(preview.out.pin.pinnedSha, SHA_A);
  assert.equal(preview.out.pin.sha, SHA_B);
  const human = await run({}, false);
  assert.ok(human.text.includes('moved since it was pinned'), human.text);
  assert.ok(human.text.includes('--accept-moved-tag'), human.text);
  const refused = await run({ apply: true });
  assert.equal(refused.code, 1);
  assert.equal(refused.out.error, 'tag-moved');
  assert.equal(refused.out.pin.status, 'moved');
  assert.equal(readJson(pinsFile)['acme/demo'].sha, SHA_A, 'refused apply leaves the pin alone');
  const accepted = await run({ apply: true, acceptMovedTag: true });
  assert.equal(accepted.code, 0);
  assert.equal(readJson(pinsFile)['acme/demo'].sha, SHA_B, 'accepted move re-pins the tag');

  // Pin sorgusu başarısız (rate limit): uyarı, apply devam eder, pin değişmez.
  demo.commitError = { ok: false, status: 403 };
  const err = await run({});
  assert.equal(err.code, 0);
  assert.equal(err.out.pin.status, 'error');
  assert.equal(err.out.pin.error, 'GitHub rate limit (403)');
  const errHuman = await run({}, false);
  assert.ok(errHuman.text.includes('could not be verified (GitHub rate limit (403))'), errHuman.text);
  const errApply = await run({ apply: true });
  assert.equal(errApply.code, 0);
  assert.equal(errApply.out.pin.recorded, false);
  assert.equal(readJson(pinsFile)['acme/demo'].sha, SHA_B);

  // Yeni release: farklı tag + farklı SHA = normal güncelleme.
  delete demo.commitError;
  demo.sha = () => SHA_A;
  demo.tag = 'v2.1.0';
  const release = await run({});
  assert.equal(release.out.pin.status, 'verified');
  assert.equal((await run({ apply: true })).code, 0);
  assert.equal(fs.readFileSync(skillFile(hub, 'alpha', 'SKILL.md'), 'utf8'), '# Demo v2.1\n');
  assert.equal(readJson(pinsFile)['acme/demo'].tag, 'v2.1.0');
});

test('collection add: previews skills + draft catalog entries from a repo archive; --apply writes with backup + journal; --path limits the match; creates catalog.json when absent', async () => {
  const gz = makeTarGz({
    'new-1.0.0/skills/alpha/SKILL.md': '---\nname: alpha\ndescription: Alpha skill\n---\n',
    'new-1.0.0/skills/beta/SKILL.md': '---\nname: beta\ndescription: Beta skill\n---\n',
    'new-1.0.0/skills/beta/README.md': 'docs\n',
    'new-1.0.0/packages/x/skills/nested/SKILL.md': '---\nname: nested\n---\n',
    'new-1.0.0/skills/Bad_Name/SKILL.md': 'x\n',
  });
  const { hub, resolved } = mkHub({ items: { 'skills/alpha': DEMO_ITEM } });
  const { fetchImpl } = githubFetch({ 'acme/newrepo': { tag: 'v1.0.0', gz } });

  const invalid = capture();
  assert.equal(await cmdCollectionUpdate({
    resolved, json: true, fetchImpl, log: invalid.log, errorLog: invalid.errorLog,
  }), 1);
  assert.equal(JSON.parse(invalid.lines[0]).error, 'collection-required');
  assert.ok(invalid.errors[0].includes('Usage: wisehub collection update'), invalid.errors.join('\n'));
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'not a repo', json: true, fetchImpl, log: invalid.log, errorLog: invalid.errorLog,
  }), 1);
  assert.equal(JSON.parse(invalid.lines[1]).error, 'invalid-repo');
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'acme/newrepo', name: 'x'.repeat(121), json: true, fetchImpl, log: invalid.log, errorLog: invalid.errorLog,
  }), 1);
  assert.equal(JSON.parse(invalid.lines[2]).error, 'invalid-name');
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'acme/newrepo', pathPrefix: '../evil', json: true, fetchImpl, log: invalid.log, errorLog: invalid.errorLog,
  }), 1);
  assert.equal(JSON.parse(invalid.lines[3]).error, 'invalid-path');

  const preview = capture();
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'acme/newrepo', json: true, fetchImpl, log: preview.log, errorLog: preview.errorLog,
  }), 0);
  const out = JSON.parse(preview.lines.join('\n'));
  assert.equal(out.ok, true);
  assert.equal(out.applied, false);
  assert.equal(out.repo, 'acme/newrepo');
  assert.equal(out.source, 'https://github.com/acme/newrepo');
  assert.equal(out.collection, 'acme/newrepo', 'default collection name');
  assert.equal(out.tag, 'v1.0.0');
  assert.deepEqual(out.skills.map((s) => `${s.name}:${s.status}${s.reason ? `:${s.reason}` : ''}`), [
    'Bad_Name:skipped:invalid-name', 'alpha:skipped:catalog', 'beta:new', 'nested:new',
  ]);
  assert.equal(out.skills[2].files, 2);
  assert.equal(out.skills[2].description, 'Beta skill');
  assert.equal(out.catalog.entriesToAdd, 2);
  assert.equal(out.catalog.create, false);
  assert.equal(exists(path.join(hub, 'skills', 'beta')), false);

  const human = capture();
  await collection.cmdCollectionAdd({ resolved, repo: 'acme/newrepo', fetchImpl, log: human.log, errorLog: human.errorLog });
  const humanText = human.text();
  assert.ok(humanText.includes('Collection add — acme/newrepo'), humanText);
  assert.ok(humanText.includes('skills/beta: 2 file(s) — Beta skill'), humanText);
  assert.ok(humanText.includes('catalog.json: 2 new entries (status: draft, sourceVersion: 1.0.0)'), humanText);
  assert.ok(humanText.includes('wisehub collection add acme/newrepo --apply'), humanText);

  const apply = capture();
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'acme/newrepo', name: 'New Repo', apply: true, json: true, fetchImpl, log: apply.log, errorLog: apply.errorLog,
  }), 0);
  const applied = JSON.parse(apply.lines.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.ok, true);
  assert.equal(applied.collection, 'New Repo');
  assert.equal(applied.catalog.changed, true);
  assert.ok(applied.journal && applied.journal.id);
  assert.ok(applied.backupDir, 'existing catalog backed up');
  assert.equal(fs.readFileSync(skillFile(hub, 'beta', 'README.md'), 'utf8'), 'docs\n');
  assert.equal(fs.readFileSync(skillFile(hub, 'nested', 'SKILL.md'), 'utf8').startsWith('---\nname: nested'), true);
  const catalog = catalogOf(hub);
  assert.deepEqual(catalog.items['skills/beta'], {
    source: 'https://github.com/acme/newrepo', collection: 'New Repo', sourceVersion: '1.0.0', status: 'draft',
  });
  assert.deepEqual(catalog.items['skills/nested'], catalog.items['skills/beta']);
  assert.equal(catalog.items['skills/alpha'].collection, 'Demo Collection', 'existing entries untouched');
  assert.equal(loadCatalogMetadata({ resolved }).status, 'ok');
  assert.equal(readJson(path.join(applied.backupDir, 'catalog.json')).items['skills/beta'], undefined);
  const { entries } = readJournal({ backupDir: applied.backupDir });
  const record = entries.find((e) => e.command === 'collection add');
  assert.ok(record, 'collection add writes its own journal command');
  assert.ok(record.created.includes(path.join(hub, 'skills', 'beta')));
  assert.equal(record.collection, 'New Repo');
  // İkinci kez: her şey zaten kayıtlı → eklenecek yeni şey yok.
  const again = capture();
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'acme/newrepo', json: true, fetchImpl, log: again.log, errorLog: again.errorLog,
  }), 0);
  assert.equal(JSON.parse(again.lines.join('\n')).skills.every((s) => s.status === 'skipped'), true);

  // --path: yalnız <prefix>/<name> eşleşir.
  const gzPath = makeTarGz({
    'p-1.0.0/pkgs/a/skills/one/SKILL.md': '---\nname: one\n---\n',
    'p-1.0.0/skills/two/SKILL.md': '---\nname: two\n---\n',
  });
  const { fetchImpl: fetchPath } = githubFetch({ 'acme/pathrepo': { tag: 'v1.0.0', gz: gzPath } });
  const pathLogs = capture();
  assert.equal(await collection.cmdCollectionAdd({
    resolved, repo: 'acme/pathrepo', pathPrefix: 'pkgs/a/skills/', json: true, fetchImpl: fetchPath, log: pathLogs.log, errorLog: pathLogs.errorLog,
  }), 0);
  const pathOut = JSON.parse(pathLogs.lines.join('\n'));
  assert.equal(pathOut.path, 'pkgs/a/skills');
  assert.deepEqual(pathOut.skills.map((s) => `${s.name}:${s.status}`), ['one:new']);

  // catalog.json yoksa oluşturulur.
  const fresh = mkHub({ withCatalog: false });
  const { fetchImpl: fetchFresh } = githubFetch({ 'acme/fresh': { tag: 'v1.0.0', gz: makeTarGz({ 'f-1.0.0/skills/first/SKILL.md': '---\nname: first\n---\n' }) } });
  const freshLogs = capture();
  assert.equal(await collection.cmdCollectionAdd({
    resolved: fresh.resolved, repo: 'acme/fresh', apply: true, json: true, fetchImpl: fetchFresh, log: freshLogs.log, errorLog: freshLogs.errorLog,
  }), 0);
  const freshOut = JSON.parse(freshLogs.lines.join('\n'));
  assert.equal(freshOut.catalog.create, true);
  assert.equal(freshOut.backupDir, null, 'nothing existed to back up');
  const freshCatalog = catalogOf(fresh.hub);
  assert.equal(freshCatalog.version, 1);
  assert.equal(freshCatalog.items['skills/first'].status, 'draft');
});
