'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const sw = require('../src/safe-write.js');
const backup = require('../src/backup.js');

function home() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-backup-')); }
function resolvedFor(homeDir, lang = 'en') {
  return { config: { lang }, paths: { home: homeDir, backupDir: path.join(homeDir, 'wise-skill-hub-backup-2026-12-25') } };
}
function lines(out) { return out.split('\n').filter(Boolean); }

// Bir "işlem" simüle et: dosyayı yedekle, değiştir, günlüğe yaz.
function applyFakeOp(homeDir, day, command, content, now) {
  const backupDir = path.join(homeDir, `wise-skill-hub-backup-${day}`);
  const original = path.join(homeDir, '.claude.json');
  if (!fs.existsSync(original)) fs.writeFileSync(original, 'initial');
  const backed = sw.backupFile(original, { backupDir, segments: ['mcp', 'claude', 'config.json'] });
  fs.writeFileSync(original, content);
  const created = path.join(homeDir, `created-${command.replace(/\W+/g, '-')}`);
  fs.mkdirSync(created, { recursive: true });
  return sw.appendJournal({ backupDir, command, entries: [{ original, backup: backed.backup }], created: [created], now });
}

test('cmdBackupList: yedek klasörleri ve son işlemler (insan + JSON)', () => {
  const homeDir = home();
  const t0 = new Date('2026-12-25T10:00:00.000Z');
  applyFakeOp(homeDir, '2026-12-25', 'setup install', 'v1', t0);
  applyFakeOp(homeDir, '2026-12-25', 'collection update', 'v2', new Date(t0.getTime() + 60000));
  const out = [];
  const code = backup.cmdBackupList({ resolved: resolvedFor(homeDir), log: (m) => out.push(m) });
  assert.equal(code, 0);
  const text = lines(out.join('\n'));
  assert.match(text[0], /Backups \(/);
  assert.ok(text.some((l) => l.includes('wise-skill-hub-backup-2026-12-25') && l.includes('2 operation')));
  assert.ok(text.some((l) => l.includes('collection update') && l.includes('1 backup(s), 1 created')));
  assert.ok(text.findIndex((l) => l.includes('collection update')) < text.findIndex((l) => l.includes('setup install')), 'en yeni önce');
  const json = [];
  backup.cmdBackupList({ resolved: resolvedFor(homeDir), json: true, log: (m) => json.push(m) });
  const parsed = JSON.parse(json.join('\n'));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.backupDirs.length, 1);
  assert.equal(parsed.recent[0].command, 'collection update');
  assert.equal(parsed.total, 2);
  // Türkçe çıktı
  const tr = [];
  backup.cmdBackupList({ resolved: resolvedFor(homeDir, 'tr'), log: (m) => tr.push(m) });
  assert.ok(lines(tr.join('\n')).some((l) => l.includes('Son işlemler')));
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('cmdBackupList: yedek yoksa boş liste', () => {
  const homeDir = home();
  const out = [];
  backup.cmdBackupList({ resolved: resolvedFor(homeDir), log: (m) => out.push(m) });
  assert.ok(out.join('\n').includes('No backup directories yet.'));
  const json = [];
  backup.cmdBackupList({ resolved: resolvedFor(homeDir), json: true, log: (m) => json.push(m) });
  assert.deepEqual(JSON.parse(json.join('\n')).backupDirs, []);
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('cmdBackupUndo: en yeni işlemi önizleme (yazmaz) ve uygular; --id ile eski işlem', () => {
  const homeDir = home();
  const t0 = new Date('2026-12-25T10:00:00.000Z');
  const first = applyFakeOp(homeDir, '2026-12-25', 'setup install', 'v1', t0);
  applyFakeOp(homeDir, '2026-12-25', 'collection update', 'v2', new Date(t0.getTime() + 60000));
  const config = path.join(homeDir, '.claude.json');
  // Önizleme
  const preview = [];
  const codeP = backup.cmdBackupUndo({ resolved: resolvedFor(homeDir), log: (m) => preview.push(m) });
  assert.equal(codeP, 0);
  assert.match(preview.join('\n'), /Undo: collection update/);
  assert.ok(preview.join('\n').includes('Preview only'));
  assert.equal(fs.readFileSync(config, 'utf8'), 'v2', 'önizleme yazmamalı');
  assert.equal(fs.existsSync(path.join(homeDir, 'created-collection-update')), true);
  // Uygulama: en yeni işlem geri alınır (v1'e döner, yeni oluşturulan kaldırılır)
  const applied = [];
  const codeA = backup.cmdBackupUndo({ resolved: resolvedFor(homeDir), apply: true, log: (m) => applied.push(m) });
  assert.equal(codeA, 0);
  assert.equal(fs.readFileSync(config, 'utf8'), 'v1');
  assert.equal(fs.existsSync(path.join(homeDir, 'created-collection-update')), false);
  assert.equal(fs.existsSync(path.join(homeDir, 'created-setup-install')), true, 'eski işlem etkilenmemeli');
  // --id ile eski işlem (JSON)
  const json = [];
  const codeJ = backup.cmdBackupUndo({ resolved: resolvedFor(homeDir), id: first.id, apply: true, json: true, log: (m) => json.push(m) });
  assert.equal(codeJ, 0);
  const parsed = JSON.parse(json.join('\n'));
  assert.equal(parsed.command, 'setup install');
  assert.equal(parsed.applied, true);
  assert.equal(fs.readFileSync(config, 'utf8'), 'initial');
  assert.equal(fs.existsSync(path.join(homeDir, 'created-setup-install')), false);
  // Artık kayıt yok değil: kayıtlar durur; bilinmeyen id → hata
  const errOut = [];
  assert.equal(backup.cmdBackupUndo({ resolved: resolvedFor(homeDir), id: 'nope', json: true, log: (m) => errOut.push(m) }), 1);
  assert.equal(JSON.parse(errOut.join('\n')).error, 'entry-not-found');
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('cmdBackupUndo: günlük boşsa nothing-to-undo (exit 1)', () => {
  const homeDir = home();
  const errs = [];
  const code = backup.cmdBackupUndo({ resolved: resolvedFor(homeDir), log: () => {}, err: (m) => errs.push(m) });
  assert.equal(code, 1);
  assert.equal(errs.join('\n'), 'Nothing to undo: no journaled operation found.');
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('cmdBackupPrune: geçersiz keep-days exit 2; önizleme silmez; apply eskiyi siler (insan + JSON)', () => {
  const homeDir = home();
  for (const day of ['2026-12-01', '2026-12-20', '2026-12-25']) {
    fs.mkdirSync(path.join(homeDir, `wise-skill-hub-backup-${day}`), { recursive: true });
  }
  const now = new Date('2026-12-25T12:00:00.000Z');
  const bad = [];
  assert.equal(backup.cmdBackupPrune({ resolved: resolvedFor(homeDir), keepDays: 'abc', json: true, log: (m) => bad.push(m) }), 2);
  assert.equal(JSON.parse(bad.join('\n')).error, 'invalid-keep-days');
  const preview = [];
  assert.equal(backup.cmdBackupPrune({ resolved: resolvedFor(homeDir), keepDays: 14, log: (m) => preview.push(m), now }), 0);
  assert.ok(preview.join('\n').includes('wise-skill-hub-backup-2026-12-01'));
  assert.ok(preview.join('\n').includes('Preview only'));
  assert.ok(fs.existsSync(path.join(homeDir, 'wise-skill-hub-backup-2026-12-01')));
  const json = [];
  backup.cmdBackupPrune({ resolved: resolvedFor(homeDir, 'tr'), keepDays: 14, apply: true, json: true, log: (m) => json.push(m), now });
  const parsed = JSON.parse(json.join('\n'));
  assert.equal(parsed.applied, true);
  assert.equal(parsed.removed.length, 1);
  assert.equal(fs.existsSync(path.join(homeDir, 'wise-skill-hub-backup-2026-12-01')), false);
  assert.ok(fs.existsSync(path.join(homeDir, 'wise-skill-hub-backup-2026-12-20')));
  const none = [];
  backup.cmdBackupPrune({ resolved: resolvedFor(homeDir, 'tr'), keepDays: 14, log: (m) => none.push(m), now });
  assert.ok(none.join('\n').includes('eski yedek klasörü yok'));
  fs.rmSync(homeDir, { recursive: true, force: true });
});

test('formatBytes/dirStats: okunabilir boyut ve sınırlı yürüyüş', () => {
  assert.equal(backup.formatBytes(0), '0 B');
  assert.equal(backup.formatBytes(1023), '1023 B');
  assert.equal(backup.formatBytes(1024), '1.0 KB');
  assert.equal(backup.formatBytes(10 * 1024 * 1024), '10 MB');
  const homeDir = home();
  fs.mkdirSync(path.join(homeDir, 'd'), { recursive: true });
  fs.writeFileSync(path.join(homeDir, 'd', 'a.txt'), '12345');
  fs.writeFileSync(path.join(homeDir, 'd', 'b.txt'), 'ab');
  assert.deepEqual(backup.dirStats(path.join(homeDir, 'd')), { files: 2, bytes: 7, truncated: false });
  fs.rmSync(homeDir, { recursive: true, force: true });
});
