'use strict';
// wisehub — backup list|undo|prune: yedek klasörlerini listeler, son (veya belirli bir) işlemi geri alır,
// eski yedekleri temizler. Sıfır bağımlılık, Node >= 22.
//
// Her değiştiren komut (setup install, sync, collection update, hooks install, …) yedek aldığında
// src/safe-write.js appendJournal ile o günün yedek klasörüne bir kayıt bırakır. Bu modül o kayıtları bulur.
// Kural: geri alma ve temizleme önizleme varsayılıdır; yalnız --apply yazar/siler.

const fs = require('fs');
const path = require('path');
const sw = require('./safe-write.js');
const { resolveConfig } = require('./config.js');
const { t } = require('./messages.js');

const DEFAULT_LIST_LIMIT = 20;
const MAX_WALK_ENTRIES = 20000;

function langOf(resolved) {
  return resolved && resolved.config && resolved.config.lang === 'tr' ? 'tr' : 'en';
}

/** Klasörün dosya sayısı ve toplam boyutu (sınırlı yürüyüş; symlink'ler izlenmez). */
function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  let truncated = false;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files >= MAX_WALK_ENTRIES) {
        truncated = true;
        return;
      }
      const full = path.join(current, entry.name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        files += 1;
        bytes += st.size;
      }
    }
  };
  walk(dir);
  return { files, bytes, truncated };
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 1024) return `${n || 0} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** Tüm yedek klasörlerindeki günlük kayıtlarını (en yeni önce) toplar. Her kayda backupDir eklenir. */
function collectJournal({ homeDir, limit = DEFAULT_LIST_LIMIT } = {}) {
  const dirs = sw.listBackupDirs({ homeDir });
  const entries = [];
  const perDir = [];
  for (const d of dirs) {
    const read = sw.readJournal({ backupDir: d.dir, limit });
    for (const entry of read.entries) entries.push({ ...entry, backupDir: d.dir });
    perDir.push({ dir: d.dir, date: d.date, entries: read.total, truncated: read.truncated });
  }
  entries.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  return { dirs: perDir, entries: entries.slice(0, limit), total: entries.length };
}

function summarize(entry) {
  return {
    id: entry.id,
    ts: entry.ts,
    command: entry.command,
    backupDir: entry.backupDir,
    backups: Array.isArray(entry.entries) ? entry.entries.length : 0,
    created: Array.isArray(entry.created) ? entry.created.length : 0,
  };
}

/** `wisehub backup list [--json]` */
function cmdBackupList({ resolved = resolveConfig(), json = false, log = console.log, limit = DEFAULT_LIST_LIMIT } = {}) {
  const lang = langOf(resolved);
  const homeDir = resolved && resolved.paths ? resolved.paths.home : null;
  const result = collectJournal({ homeDir, limit });
  if (json) {
    log(JSON.stringify({
      ok: true,
      backupDirs: result.dirs.map((d) => {
        const stats = dirStats(d.dir);
        return {
          dir: d.dir, date: d.date, operations: d.entries, files: stats.files, bytes: stats.bytes,
        };
      }),
      recent: result.entries.map(summarize),
      total: result.total,
      limit,
    }, null, 2));
    return 0;
  }
  log(t(lang, 'backup.list.header', { home: homeDir || '-' }));
  if (result.dirs.length === 0) {
    log(t(lang, 'backup.list.none'));
  } else {
    for (const d of [...result.dirs].reverse()) {
      const stats = dirStats(d.dir);
      log(t(lang, 'backup.list.dir', {
        dir: d.dir, operations: d.entries, files: stats.files, size: formatBytes(stats.bytes),
      }));
    }
  }
  if (result.entries.length) {
    log(t(lang, 'backup.list.recent'));
    for (const s of result.entries.map(summarize)) {
      log(t(lang, 'backup.list.entry', {
        ts: s.ts, command: s.command, backups: s.backups, created: s.created, id: s.id,
      }));
    }
  }
  return 0;
}

function findEntry({ homeDir, id }) {
  const all = collectJournal({ homeDir, limit: 500 });
  if (typeof id === 'string' && id) {
    return all.entries.find((e) => e.id === id) || null;
  }
  return all.entries[0] || null;
}

/** `wisehub backup undo [--id <id>] [--apply] [--json]` */
function cmdBackupUndo({
  resolved = resolveConfig(), id = null, apply = false, json = false, log = console.log, err = console.error,
} = {}) {
  const lang = langOf(resolved);
  const homeDir = resolved && resolved.paths ? resolved.paths.home : null;
  const entry = findEntry({ homeDir, id });
  if (!entry) {
    const result = { ok: false, error: id ? 'entry-not-found' : 'nothing-to-undo', id: id || null };
    if (json) log(JSON.stringify(result, null, 2));
    else err(t(lang, id ? 'backup.undo.notFound' : 'backup.undo.nothing', { id: id || '' }));
    return 1;
  }
  const res = sw.undoEntry({ backupDir: entry.backupDir, entry, apply });
  const out = {
    ok: res.ok,
    applied: !!apply,
    id: entry.id,
    command: entry.command,
    ts: entry.ts,
    actions: res.actions,
    failed: res.failed,
    stashRoot: res.stashRoot || null,
  };
  if (json) {
    log(JSON.stringify(out, null, 2));
  } else {
    log(t(lang, 'backup.undo.target', { command: entry.command, ts: entry.ts }));
    for (const a of res.actions) {
      log(t(lang, a.kind === 'restore' || a.kind === 'restore-tree' ? 'backup.undo.restore' : 'backup.undo.remove', { path: a.path }));
    }
    for (const f of res.failed) {
      log(t(lang, 'backup.undo.failed', { path: f.path, error: f.error }));
    }
    if (!apply) log(t(lang, 'backup.undo.preview'));
  }
  return res.ok ? 0 : 1;
}

/** `wisehub backup prune [--keep-days <n>] [--apply] [--json]` */
function cmdBackupPrune({
  resolved = resolveConfig(), keepDays = sw.DEFAULT_KEEP_DAYS, apply = false, json = false,
  log = console.log, err = console.error, now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const homeDir = resolved && resolved.paths ? resolved.paths.home : null;
  const days = Number(keepDays);
  if (!Number.isInteger(days) || days < 0) {
    if (json) log(JSON.stringify({ ok: false, error: 'invalid-keep-days', value: keepDays === undefined ? null : keepDays }, null, 2));
    else err(t(lang, 'backup.prune.invalidKeep', { value: keepDays }));
    return 2;
  }
  const res = sw.pruneBackups({ homeDir, keepDays: days, apply, now });
  if (json) {
    log(JSON.stringify({
      ok: true, applied: !!apply, keepDays: days, cutoff: res.cutoff, kept: res.kept,
      wouldRemove: res.wouldRemove, removed: res.removed, failed: res.failed,
    }, null, 2));
  } else {
    const targets = apply ? res.removed : res.wouldRemove;
    if (targets.length === 0) {
      log(t(lang, 'backup.prune.nothing', { keepDays: days }));
    } else {
      log(t(lang, 'backup.prune.header', { keepDays: days, count: targets.length }));
      for (const dir of targets) log(t(lang, 'backup.prune.line', { dir }));
      if (!apply) log(t(lang, 'backup.prune.preview'));
    }
    for (const dir of res.failed) log(t(lang, 'backup.prune.failed', { dir }));
  }
  return res.failed.length ? 1 : 0;
}

module.exports = {
  DEFAULT_LIST_LIMIT,
  dirStats,
  formatBytes,
  collectJournal,
  findEntry,
  cmdBackupList,
  cmdBackupUndo,
  cmdBackupPrune,
};
