'use strict';
// wisehub — skill install (1.22): paketle gelen `wisehub` agent skill'inin hub'a kurulması.
// Sıfır bağımlılık, Node >= 22.
//
//   planSkillInstall({ resolved, sourceDir })
//       → { ok:true, name, source, target, action: install|update|unchanged, files, added, changed, removed }
//       → { ok:false, error: not-bundled|unsafe-target, name, source, target, files }
//   applySkillInstall(plan, { resolved, now })  → { ok:true, backup, journalId } | { ok:false, error, message? }
//   cmdSkillInstall({ resolved, apply, json, sourceDir, syncImpl, log, errorLog, now })  → çıkış kodu
//
// Kaynak <paket>/skill/wisehub: npm global kurulum, npx önbelleği ve git checkout aynı göreli yolu verir.
// Hedef <hub>/skills/wisehub. Varsayılan önizleme; --apply yazar ve sync çalıştırır. Farklı eski kopya önce
// yedeklenir (hub/<name>; backup undo geri alır). Hedef symlink/normal olmayan giriyse reddedilir;
// gizli adlar ve symlink'ler kopyalanmaz (setup install ile aynı kural).
const fs = require('fs');
const path = require('path');
const config = require('./config.js');
const { fingerprintDir } = require('./fingerprint.js');
const { cmdSync, collectState } = require('./sync.js');
const { writeFileAtomic, removeTree, copyTree, backupTree, appendJournal } = require('./safe-write.js');
const { resolveSkillSet } = require('./skill-sets.js');
const { displayPath } = require('./machine.js');
const { t } = require('./messages.js');

const SKILL_NAME = 'wisehub';
const BUNDLED_DIR = path.join(__dirname, '..', 'skill', SKILL_NAME);

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

/** Paketin sürümü (bilgi satırı için); okunamazsa null. */
function bundledVersion() {
  const read = config.loadJsonFile(path.join(__dirname, '..', 'package.json'));
  return read.exists && !read.error && read.value && typeof read.value.version === 'string' ? read.value.version : null;
}

/** Kaynaktaki kopyalanacak dosyalar (göreli POSIX yolu, sıralı): gizli adlar ve symlink'ler atlanır. */
function listBundledFiles(dir, base = '', out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (!entry || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    const st = lstatOrNull(full);
    if (!st || st.isSymbolicLink()) continue;
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (st.isDirectory()) listBundledFiles(full, rel, out);
    else if (st.isFile()) out.push(rel);
  }
  return out.sort();
}

/**
 * Kurulum planı. Hedef yoksa install; birebir aynıysa unchanged; farklıysa update (dosya bazında fark listesiyle).
 * Kaynakta SKILL.md yoksa not-bundled; hedef symlink ya da klasör değilse unsafe-target.
 */
function planSkillInstall({ resolved = config.resolveConfig(), sourceDir = BUNDLED_DIR } = {}) {
  const target = path.join(resolved.paths.skillsDir, SKILL_NAME);
  const base = { name: SKILL_NAME, source: sourceDir, target, files: [], added: [], changed: [], removed: [] };
  if (typeof sourceDir !== 'string' || !sourceDir) return { ...base, source: null, ok: false, error: 'not-bundled' };
  let src;
  try {
    if (!lstatOrNull(path.join(sourceDir, 'SKILL.md'))) throw new Error('missing');
    src = fingerprintDir(sourceDir, { details: true });
  } catch {
    return { ...base, ok: false, error: 'not-bundled' };
  }
  const files = listBundledFiles(sourceDir);
  const tst = lstatOrNull(target);
  if (tst && (tst.isSymbolicLink() || !tst.isDirectory())) {
    return { ...base, files, ok: false, error: 'unsafe-target' };
  }
  if (!tst) return { ...base, files, ok: true, action: 'install' };
  let dst;
  try {
    dst = fingerprintDir(target, { details: true });
  } catch {
    return { ...base, files, ok: false, error: 'unsafe-target' };
  }
  const srcHash = new Map(src.files.map((f) => [f.rel, f.hash]));
  const dstHash = new Map(dst.files.map((f) => [f.rel, f.hash]));
  const added = files.filter((rel) => !dstHash.has(rel));
  const changed = files.filter((rel) => dstHash.has(rel) && dstHash.get(rel) !== srcHash.get(rel));
  const removed = [...dstHash.keys()].filter((rel) => !srcHash.has(rel)).sort();
  const action = src.hash === dst.hash ? 'unchanged' : 'update';
  return { ...base, files, added, changed, removed, ok: true, action };
}

/**
 * Sync bağlamı: skill'in hangi araçlara linkleneceği, linklemeyi engelleyen ayarlar ve hub'da kilit dosyası olup olmadığı.
 * blockers: 'protected' (ad korumalı) | 'skill-set' (etkin set bu skill'i seçmiyor; skillSet = adı).
 */
function installContext({ resolved = config.resolveConfig(), name = SKILL_NAME } = {}) {
  const cfg = (resolved && resolved.config) || {};
  const harnesses = [];
  const blockers = [];
  let skillSet = null;
  let state = null;
  try { state = collectState(resolved); } catch { state = null; }
  if (state) {
    for (const a of state.agents) {
      if (a && a.name && !harnesses.includes(a.name)) harnesses.push(a.name);
    }
  }
  if (Array.isArray(cfg.protected) && cfg.protected.includes(name)) {
    blockers.push('protected');
  } else {
    try {
      const skillNames = [...(state ? state.hubScan : new Map())].filter(([, e]) => e.type === 'dir').map(([n]) => n);
      if (!skillNames.includes(name)) skillNames.push(name); // kurulduktan sonraki hub envanteri
      const info = resolveSkillSet({ config: cfg, setName: undefined, skillNames });
      if (info.ok && info.name !== null && !info.selected.includes(name)) {
        blockers.push('skill-set');
        skillSet = info.name;
      }
    } catch { /* geçersiz set tanımı: sync kendi hatasını verir */ }
  }
  const locked = !!(resolved && resolved.paths && resolved.paths.hubLockFile && lstatOrNull(resolved.paths.hubLockFile));
  return { harnesses, blockers, skillSet, locked };
}

/**
 * Planı uygular. unchanged → yazar değil. update → eski kopya yedeklenir, kaldırılır; yeni kopya yan dizinden
 * (staging) adı değiştirilerek yerine konur. Günlük: update = {original, backup}, install = created.
 */
function applySkillInstall(plan, { resolved = config.resolveConfig(), now = new Date() } = {}) {
  if (!plan || !plan.ok) return { ok: false, error: plan && plan.error ? plan.error : 'invalid-plan' };
  const target = plan.target;
  const backupDir = resolved.paths.backupDir;
  const existed = !!lstatOrNull(target);
  if (existed && plan.action === 'unchanged') return { ok: true, backup: null, journalId: null };
  let backup = null;
  try {
    if (existed) {
      const b = backupTree(target, { backupDir, segments: ['hub', plan.name] });
      if (b.status !== 'copied') throw new Error(`backup-${b.status}`);
      backup = b.backup;
      removeTree(target);
    }
    // Önce yan dizine yaz, sonra adını değiştirip yerine koy (yarım kopya hub'da görünmez). writeFileAtomic
    // üst dizinleri açar; bir symlink/normal olmayan dizinde reddeder. Kaynak dosya modu korunur.
    const staging = path.join(path.dirname(target), `.${plan.name}.skill-install.${process.pid}.tmp`);
    removeTree(staging);
    for (const rel of plan.files) {
      const from = path.join(plan.source, ...rel.split('/'));
      const st = lstatOrNull(from);
      if (!st || !st.isFile()) throw new Error(`source-missing:${rel}`);
      writeFileAtomic(path.join(staging, ...rel.split('/')), fs.readFileSync(from), { mode: st.mode & 0o777 });
    }
    try {
      fs.renameSync(staging, target);
    } catch (err) {
      removeTree(staging);
      throw err;
    }
  } catch (err) {
    // Yazma başarısız oldu ve hedef yokta kaldı: yedek varsa eski kopyayı geri koy.
    if (existed && backup && !lstatOrNull(target)) {
      try { copyTree(backup, target); } catch { /* yedek yerinde kalır */ }
    }
    return { ok: false, error: 'write-failed', message: err && err.message ? err.message : String(err) };
  }
  const journal = appendJournal({
    backupDir,
    command: 'skill install',
    entries: backup ? [{ original: target, backup }] : [],
    created: existed ? [] : [target],
    extra: { skill: plan.name, action: plan.action },
    now,
  });
  return { ok: true, backup, journalId: journal.ok ? journal.id : null };
}

// sync'in JSON sonucundan özet (tam nesne yerine): kod, aksiyon sayıları, başarısızlar ve bu skill'in linklendiği araçlar.
function summarizeSync(syncCode, collected, name) {
  const summary = { code: syncCode, counts: {}, failed: [], linkedTo: [] };
  if (!collected.length) return summary;
  let parsed;
  try { parsed = JSON.parse(collected.join('')); } catch { return summary; }
  if (!parsed || typeof parsed !== 'object') return summary;
  summary.counts = parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {};
  summary.failed = (Array.isArray(parsed.failed) ? parsed.failed : [])
    .map((f) => (f && typeof f === 'object' ? { kind: f.kind || null, agent: f.agent || null, name: f.name || null } : f));
  summary.linkedTo = (Array.isArray(parsed.done) ? parsed.done : [])
    .filter((d) => d && d.kind === 'link' && d.name === name)
    .map((d) => d.agent);
  return summary;
}

function cmdSkillInstall({
  resolved = config.resolveConfig(), apply = false, json = false, sourceDir = BUNDLED_DIR,
  syncImpl, log = console.log, errorLog = console.error, now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const T = (key, params) => t(lang, key, params);
  const home = resolved && resolved.paths ? resolved.paths.home : undefined;
  const show = (p) => displayPath(p, home);
  const plan = planSkillInstall({ resolved, sourceDir });
  if (!plan.ok) {
    if (json) errorLog(JSON.stringify({ ok: false, error: plan.error, name: SKILL_NAME, source: plan.source, target: plan.target }, null, 2));
    else if (plan.error === 'not-bundled') errorLog(T('skill.install.error.notBundled', { path: show(plan.source || '') }));
    else errorLog(T('skill.install.error.unsafeTarget', { path: show(plan.target) }));
    return 1;
  }
  const version = bundledVersion();
  const ctx = installContext({ resolved });
  const notes = [...ctx.blockers, ...(ctx.locked ? ['locked'] : [])];
  const actionParams = { changed: plan.changed.length, added: plan.added.length, removed: plan.removed.length };
  const result = {
    ok: true,
    applied: false,
    action: plan.action,
    name: plan.name,
    bundledVersion: version,
    source: plan.source,
    target: plan.target,
    files: plan.files,
    added: plan.added,
    changed: plan.changed,
    removed: plan.removed,
    harnesses: ctx.harnesses,
    notes,
    skillSet: ctx.skillSet,
    backup: null,
    journalId: null,
    sync: null,
  };
  if (!json) {
    log(T('skill.install.title', { version: version || '?' }));
    log(T('skill.install.source', { path: show(plan.source), files: plan.files.join(', ') }));
    log(T('skill.install.target', { path: show(plan.target) }));
    log(T(`skill.install.action.${plan.action}`, actionParams));
    log(ctx.harnesses.length
      ? T('skill.install.linked', { harnesses: ctx.harnesses.join(', ') })
      : T('skill.install.linkedNone'));
    for (const n of notes) {
      if (n === 'protected') log(T('skill.install.note.protected', { name: plan.name }));
      else if (n === 'skill-set') log(T('skill.install.note.skill-set', { set: ctx.skillSet, name: plan.name }));
      else log(T('skill.install.note.locked'));
    }
  }
  if (!apply) {
    if (json) log(JSON.stringify(result, null, 2));
    else log(T('skill.install.previewHint'));
    return 0;
  }

  const res = applySkillInstall(plan, { resolved, now });
  if (!res.ok) {
    result.ok = false;
    result.error = res.error;
    result.message = res.message;
    if (json) errorLog(JSON.stringify(result, null, 2));
    else errorLog(T('skill.install.error.writeFailed', { message: res.message || res.error }));
    return 1;
  }
  result.applied = true;
  result.backup = res.backup;
  result.journalId = res.journalId;
  if (!json) log(T(`skill.install.done.${plan.action}`, { path: show(plan.target), backup: res.backup ? show(res.backup) : '' }));

  // Sync: skill'i etkin araçlara linkler. --json'da sync'in JSON'u stdout'a karışmaz; özeti sonuca eklenir.
  const collected = [];
  const syncLog = json ? (line) => { collected.push(String(line)); } : log;
  let syncCode = 0;
  try {
    syncCode = syncImpl ? Number(syncImpl(resolved, { json, log: syncLog })) : cmdSync({ resolved, json, log: syncLog, errorLog });
  } catch (err) {
    errorLog(err && err.message ? err.message : String(err));
    syncCode = 1;
  }
  if (Number.isNaN(syncCode)) syncCode = 1;
  if (json) {
    result.sync = summarizeSync(syncCode, collected, plan.name);
    log(JSON.stringify(result, null, 2));
    return syncCode === 0 ? 0 : 1;
  }
  if (syncCode !== 0) {
    errorLog(T('skill.install.finishFailed'));
    return 1;
  }
  log(T('skill.install.finishOk'));
  return 0;
}

module.exports = {
  SKILL_NAME,
  BUNDLED_DIR,
  bundledVersion,
  listBundledFiles,
  planSkillInstall,
  installContext,
  applySkillInstall,
  cmdSkillInstall,
};
