'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const {
  resolveConfig, cmdCollectionUpdate, planCollectionUpdate,
} = require('../wisehub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-col-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }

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

function feed(tag = 'v2.0.0') {
  return {
    ok: true, status: 200,
    text: async () => `<feed><entry><title>${tag}</title><link href="https://github.com/acme/demo/releases/tag/${tag}"/><updated>2026-12-24T00:00:00Z</updated></entry></feed>`,
  };
}

function mkCollectionHub({ archiveFiles, localFiles = { 'SKILL.md': '# Demo v1\n' }, sourceVersion = '1.0.0' }) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  writeJson(path.join(hub, 'catalog.json'), {
    version: 1,
    items: {
      'skills/alpha': {
        collection: 'Demo Collection',
        source: 'https://github.com/acme/demo',
        sourceVersion,
        tags: ['demo'],
      },
    },
  });
  for (const [rel, content] of Object.entries(localFiles)) {
    write(path.join(hub, 'skills', 'alpha', rel), content);
  }
  const gz = makeTarGz(archiveFiles);
  const fetchImpl = async (url) => {
    if (url.includes('/releases.atom')) return feed();
    if (url.includes('/tags.atom')) return { ok: true, status: 200, text: async () => '<feed></feed>' };
    if (url.includes('codeload.github.com/acme/demo/tar.gz/refs/tags/v2.0.0')) return archiveResponse(gz);
    throw new Error(`unexpected url ${url}`);
  };
  return { home, hub, resolved: resolveConfig({ homeDir: home }), fetchImpl };
}

test('collection update: preview writes nothing; apply backs up, writes changed/added files, keeps local extras, updates catalog sourceVersion', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: {
      'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n',
      'demo-2.0.0/skills/alpha/references/new.md': 'new reference\n',
      'demo-2.0.0/skills/other/SKILL.md': 'other skill\n',
      'demo-2.0.0/README.md': 'repo readme\n',
    },
    localFiles: { 'SKILL.md': '# Demo v1\n', 'local-only.txt': 'keep me\n' },
  });
  const previewLogs = [];
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true, fetchImpl,
    log: (...a) => previewLogs.push(a.join(' ')),
  }), 0);
  const preview = JSON.parse(previewLogs.join('\n'));
  assert.equal(preview.applied, false);
  assert.equal(preview.ok, true);
  assert.equal(preview.collection.name, 'Demo Collection');
  assert.equal(preview.tag, 'v2.0.0');
  assert.equal(preview.summary.updated, 1);
  assert.equal(preview.summary.added, 1);
  assert.equal(preview.summary.changed, 1);
  assert.equal(preview.summary.localExtra, 1);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), '# Demo v1\n');
  assert.equal(fs.existsSync(path.join(hub, 'skills', 'alpha', 'references', 'new.md')), false);
  assert.equal(fs.existsSync(resolved.paths.backupDir), false, 'preview must not create backups');
  assert.equal(JSON.parse(fs.readFileSync(path.join(hub, 'catalog.json'), 'utf8')).items['skills/alpha'].sourceVersion, '1.0.0');

  const applyLogs = [];
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'demo collection', apply: true, json: true, fetchImpl,
    log: (...a) => applyLogs.push(a.join(' ')),
  }), 0);
  const applied = JSON.parse(applyLogs.join('\n'));
  assert.equal(applied.applied, true);
  assert.equal(applied.ok, true);
  assert.equal(applied.summary.updated, 1);
  assert.equal(applied.catalog.changed, true);
  assert.equal(applied.backupDir, resolved.paths.backupDir);
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'SKILL.md'), 'utf8'), '# Demo v2\n');
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'references', 'new.md'), 'utf8'), 'new reference\n');
  assert.equal(fs.readFileSync(path.join(hub, 'skills', 'alpha', 'local-only.txt'), 'utf8'), 'keep me\n');
  const backupFile = path.join(resolved.paths.backupDir, 'collections', 'acme-demo', 'alpha', 'SKILL.md');
  assert.equal(fs.readFileSync(backupFile, 'utf8'), '# Demo v1\n');
  const catalog = JSON.parse(fs.readFileSync(path.join(hub, 'catalog.json'), 'utf8'));
  assert.equal(catalog.items['skills/alpha'].sourceVersion, '2.0.0');
  assert.equal(catalog.items['skills/alpha'].collection, 'Demo Collection');
  assert.equal(catalog.items['skills/alpha'].source, 'https://github.com/acme/demo');
});

test('collection update: no changed files leaves catalog sourceVersion untouched and reports no-file-changes', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: { 'demo-2.0.0/skills/alpha/SKILL.md': '# Same\n' },
    localFiles: { 'SKILL.md': '# Same\n' },
    sourceVersion: '1.0.0',
  });
  const logs = [];
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl,
    log: (...a) => logs.push(a.join(' ')),
  }), 0);
  const result = JSON.parse(logs.join('\n'));
  assert.equal(result.applied, true);
  assert.equal(result.summary.updated, 0);
  assert.ok(result.warnings.includes('no-file-changes'));
  assert.equal(result.backupDir, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(hub, 'catalog.json'), 'utf8')).items['skills/alpha'].sourceVersion, '1.0.0');
});

test('collection update: archive-too-large, unknown collection and unsafe targets fail safely', async () => {
  const { hub, resolved, fetchImpl } = mkCollectionHub({
    archiveFiles: {
      'demo-2.0.0/skills/alpha/SKILL.md': '# Demo v2\n',
      'demo-2.0.0/skills/alpha/references/new.md': 'new\n',
    },
  });
  const missingLogs = [];
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Nope', json: true, fetchImpl,
    log: (...a) => missingLogs.push(a.join(' ')),
  }), 1);
  assert.equal(JSON.parse(missingLogs.join('\n')).error, 'collection-not-found');

  const largeLogs = [];
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true,
    fetchImpl: async (url) => {
      if (url.includes('/releases.atom')) return feed();
      return { ok: true, status: 200, headers: { get: (k) => k.toLowerCase() === 'content-length' ? String(30 * 1024 * 1024) : null } };
    },
    log: (...a) => largeLogs.push(a.join(' ')),
  }), 1);
  assert.equal(JSON.parse(largeLogs.join('\n')).error, 'archive-too-large');

  // Symlinked parent directory must not be written through.
  const outside = path.join(resolved.paths.home, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.rmSync(path.join(hub, 'skills', 'alpha', 'references'), { recursive: true, force: true });
  try {
    fs.symlinkSync(outside, path.join(hub, 'skills', 'alpha', 'references'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    return;
  }
  const applyLogs = [];
  assert.equal(await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', apply: true, json: true, fetchImpl,
    log: (...a) => applyLogs.push(a.join(' ')),
  }), 1);
  const applied = JSON.parse(applyLogs.join('\n'));
  assert.equal(applied.ok, false);
  assert.equal(applied.skills[0].status, 'error');
  assert.equal(applied.skills[0].error, 'unsafe-target');
  assert.equal(fs.readdirSync(outside).length, 0, 'symlink target must not be written');
});

test('collection update: non-outdated local-newer refuses before download', async () => {
  const { resolved } = mkCollectionHub({
    archiveFiles: { 'demo-2.0.0/skills/alpha/SKILL.md': '# x\n' },
    sourceVersion: '3.0.0',
  });
  let downloads = 0;
  const logs = [];
  const code = await cmdCollectionUpdate({
    resolved, name: 'Demo Collection', json: true,
    fetchImpl: async (url) => {
      if (url.includes('/releases.atom')) return feed('v2.0.0');
      downloads += 1;
      throw new Error('should not download');
    },
    log: (...a) => logs.push(a.join(' ')),
  });
  assert.equal(code, 1);
  assert.equal(JSON.parse(logs.join('\n')).error, 'local-newer');
  assert.equal(downloads, 0);
  assert.ok(planCollectionUpdate);
});
