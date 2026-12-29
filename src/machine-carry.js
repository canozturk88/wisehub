'use strict';
// wisehub — hub'ın kalanını makineye taşıma (1.24).
//
// Varsayılan (~/.agents) hub'da `machine pull` / `machine sync --apply` yalnız skill'leri kopyalıyordu: diğer makinenin
// durum dosyasında "yalnız orada" görünen agent'lar, MCP sunucuları ve setup'lar elle taşınmayı bekliyordu ve depodaki
// catalog.json (kabul edilmiş güvenlik bulguları dahil) hiç gelmiyordu. Bu modül machine sync --apply içinde çalışır:
//
//   planCarry({ resolved, plan, sourceDir, blocked, skillNames })  → { fromRepo, actions, skipped, catalog }
//   applyCarry(carry, { resolved, now })                           → { applied, failed, created, entries }
//
// Kurallar:
//  - Kaynak repodur; kaynak hub'ın kendisiyse (yerinde mod) hiçbir şey yapılmaz.
//  - Yalnız "bende olmayan" dosyalar OLUŞTURULUR: hiçbir yerel dosyanın üzerine yazılmaz, hiçbir şey silinmez.
//  - Güvenlik kapısının engellediği dosya (high bulgusu) `blocked-security` ile atlanır.
//  - catalog.json: yerel katalogda olmayan girdiler repodan eklenir; yerel girdideki kabul listesi repodaki kabulle
//    tamamlanır (yerel girdinin diğer alanları dokunulmaz). Ya taraftaki katalog geçersizse kataloğa dokunulmaz.
//  - Yevmiye kaydı machine sync'inkiyle birleşir (tek kayıt: created + yedekler).

const fs = require('fs');
const path = require('path');
const catalogMeta = require('./catalog-meta.js');
const { writeFileAtomic, writeJsonAtomic, backupFile } = require('./safe-write.js');
const { resolvedForRepo } = require('./machine-extras.js');

const MAX_FILE_BYTES = 1024 * 1024;
/** Taşınan dosya türleri: plan[<type>].missingHere adı → repoda <dir>/<name>.<ext> → hub'da resolved.paths[<pathsKey>]. */
const CARRY_KINDS = Object.freeze([
  { kind: 'agent', dir: 'agents', type: 'agents', pathsKey: 'agentsDir', json: false },
  { kind: 'mcp', dir: 'mcp', type: 'mcp', pathsKey: 'mcpDir', json: true },
  { kind: 'setup', dir: 'setups', type: 'setups', pathsKey: 'setupsDir', json: true },
]);
/** Katalog girdisi bulunabilecek öğe türleri (skills/ klasör, diğerleri dosya). */
const FILE_ITEM_DIRS = Object.freeze([['agents', 'agentsDir'], ['mcp', 'mcpDir'], ['setups', 'setupsDir'], ['profiles', 'profilesDir']]);

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values) {
  return [...new Set(values.filter((v) => typeof v === 'string' && v))].sort(compareStrings);
}

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function carryError(reason, message) {
  const err = new Error(message || reason);
  err.code = 'EMACHINECARRY';
  err.reason = reason;
  return err;
}

function errorMessage(err) {
  if (!err) return 'unknown';
  if (typeof err.reason === 'string') return err.reason;
  return err.message || String(err);
}

/** Durum dosyasından gelen ad güvenli mi? (yol oluşturmadan önce). */
function isSafeName(name) {
  if (typeof name !== 'string' || !name || name.length > 200) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return false;
  return !name.includes('..') && !/[. ]$/.test(name);
}

/** Dizindeki gerçek (gizli olmayan, symlink olmayan) düzenli dosyaların adları; sıralı. */
function listRealFiles(dir) {
  const out = [];
  if (typeof dir !== 'string' || !dir) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    out.push(entry.name);
  }
  return out.sort(compareStrings);
}

const stemOf = (fileName) => fileName.replace(/\.[^.]+$/, '');

/** <dir>/<name>.<ext>: uzantısız adı eşleşen TAM OLAYI bir düzenli dosya (yoksa ya da birden fazlaysa null). */
function findSourceFile(dir, name) {
  const matches = listRealFiles(dir).filter((fileName) => stemOf(fileName) === name);
  return matches.length === 1 ? path.join(dir, matches[0]) : null;
}

function parsesAsJsonObject(file) {
  try {
    return isPlainObject(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
  } catch {
    return false;
  }
}

// --- catalog.json ---

function catalogFileOf(resolved) {
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.catalogFile === 'string' && paths.catalogFile) return paths.catalogFile;
  return paths.hubRoot ? path.join(paths.hubRoot, 'catalog.json') : null;
}

/** catalog.json'in durumu + ham içeriği: { status: ok|missing|invalid|unsafe, raw }. Geçersiz dosya hiçbir kabul getirmez. */
function readCatalog(file) {
  if (typeof file !== 'string' || !file) return { status: 'missing', raw: null };
  const st = lstatOrNull(file);
  if (!st) return { status: 'missing', raw: null };
  if (st.isSymbolicLink() || !st.isFile()) return { status: 'unsafe', raw: null };
  if (st.size > catalogMeta.MAX_CATALOG_BYTES) return { status: 'invalid', raw: null };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { status: 'invalid', raw: null };
  }
  if (!catalogMeta.validateCatalogMetadata(raw).ok) return { status: 'invalid', raw: null };
  return { status: 'ok', raw };
}

const acceptedOf = (entry) => (isPlainObject(entry) && Array.isArray(entry.acceptedFindings) ? entry.acceptedFindings : []);

/** Bu makinede bulunan öğeler: hub'daki skills/ klasörleri + agents|mcp|setups|profiles dosyaları (+ bu koşuda gelen öğeler). */
function presentItemKeys(resolved, extraKeys = []) {
  const keys = new Set();
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.skillsDir === 'string' && paths.skillsDir) {
    let entries = [];
    try {
      entries = fs.readdirSync(paths.skillsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (entry && typeof entry.name === 'string' && !entry.name.startsWith('.') && entry.isDirectory() && !entry.isSymbolicLink()) keys.add(`skills/${entry.name}`);
    }
  }
  for (const key of Array.isArray(extraKeys) ? extraKeys : []) {
    if (typeof key === 'string' && key.includes('/')) keys.add(key);
  }
  for (const [type, pathsKey] of FILE_ITEM_DIRS) {
    const dir = paths[pathsKey];
    if (typeof dir !== 'string' || !dir) continue;
    for (const fileName of listRealFiles(dir)) keys.add(`${type}/${stemOf(fileName)}`);
  }
  return keys;
}

/**
 * Depodaki catalog.json'dan ne getirilecek: `add` (yerelde hiç girdisi olmayan öğeler), `merge` (kabul listesi repodaki
 * kabulle tamamlanacak yerel girdiler). Yalnız bu makinede bulunan öğeler için — bu koşuda kurulan/getirilen öğeler
 * (`extraKeys`: skills/<ad>, mcp/<ad>…) dahil. `status`: ok | missing | invalid | unsafe (repo) | local-invalid | local-unsafe.
 */
function planCatalog({ resolved, sourceDir, extraKeys = [] } = {}) {
  const source = catalogFileOf(resolvedForRepo(resolved, sourceDir));
  const repo = readCatalog(source);
  if (repo.status !== 'ok') return { status: repo.status };
  const file = catalogFileOf(resolved);
  if (!file) return { status: 'local-unsafe' };
  const local = readCatalog(file);
  if (local.status !== 'ok' && local.status !== 'missing') return { status: local.status === 'unsafe' ? 'local-unsafe' : 'local-invalid' };
  const present = presentItemKeys(resolved, extraKeys);
  const add = [];
  const merge = [];
  let accepted = 0;
  for (const key of Object.keys(repo.raw.items).sort(compareStrings)) {
    if (!present.has(key)) continue;
    const theirs = repo.raw.items[key];
    const mine = local.status === 'ok' ? local.raw.items[key] : undefined;
    if (!isPlainObject(mine)) {
      add.push(key);
      accepted += acceptedOf(theirs).length;
      continue;
    }
    const union = uniqueSorted([...acceptedOf(mine), ...acceptedOf(theirs)]);
    if (union.length !== acceptedOf(mine).length) {
      merge.push(key);
      accepted += union.length - acceptedOf(mine).length;
    }
  }
  return { status: 'ok', file, source, existed: local.status === 'ok', total: Object.keys(repo.raw.items).length, add, merge, accepted };
}

// --- plan ---

/**
 * machine sync --apply'in taşıma planı. `plan`: karşılaştırma planı (planMachineCompare); `blocked`: güvenlik kapısının
 * engellediği adlar (skill adı ya da `agents/<ad>` biçimi); `skillNames`: bu koşuda kurulan/güncellenen skill'ler
 * (katalog girdileri onlar için de getirilir). Hiçbir şey yazılmaz.
 */
function planCarry({ resolved, plan, sourceDir = null, blocked = null, skillNames = null } = {}) {
  const actions = [];
  const skipped = [];
  const hubRoot = (resolved && resolved.paths && resolved.paths.hubRoot) || null;
  if (!plan || !isPlainObject(plan.agents) || typeof sourceDir !== 'string' || !sourceDir || samePath(sourceDir, hubRoot)) {
    return { ok: true, fromRepo: false, actions, skipped, catalog: { status: 'skipped' } };
  }
  const blockedSet = new Set(Array.isArray(blocked) ? blocked : []);
  const paths = resolved.paths || {};
  for (const kind of CARRY_KINDS) {
    const diff = plan[kind.type];
    const names = isPlainObject(diff) && Array.isArray(diff.missingHere) ? uniqueSorted(diff.missingHere) : [];
    const hubDir = paths[kind.pathsKey];
    const skip = (name, reason) => skipped.push({ type: kind.type, name, reason });
    if (typeof hubDir !== 'string' || !hubDir) {
      for (const name of names) skip(name, 'target-unsafe');
      continue;
    }
    for (const name of names) {
      if (!isSafeName(name)) { skip(name, 'invalid-name'); continue; }
      const from = findSourceFile(path.join(sourceDir, kind.dir), name);
      if (!from) { skip(name, 'not-available'); continue; }
      if (blockedSet.has(`${kind.type}/${name}`)) { skip(name, 'blocked-security'); continue; }
      const target = path.join(hubDir, path.basename(from));
      if (samePath(from, target)) { skip(name, 'source-is-target'); continue; }
      if (lstatOrNull(from).size > MAX_FILE_BYTES) { skip(name, 'too-large'); continue; }
      if (kind.json && !parsesAsJsonObject(from)) { skip(name, 'invalid-json'); continue; }
      if (lstatOrNull(target)) { skip(name, 'exists'); continue; } // bu arada oluştu: üstüne yazılmaz
      actions.push({ kind: kind.kind, type: kind.type, name, from, target, json: kind.json, reason: 'missing-here' });
    }
  }
  return {
    ok: true,
    fromRepo: true,
    sourceDir,
    actions,
    skipped,
    // Katalog: bu koşuda kurulan skill'ler ve getirilen dosyalar da "bu makinede bulunan" sayılır (önizleme = uygulama).
    catalog: planCatalog({
      resolved,
      sourceDir,
      extraKeys: [
        ...(Array.isArray(skillNames) ? skillNames.map((name) => `skills/${name}`) : []),
        ...actions.map((a) => `${a.type}/${a.name}`),
      ],
    }),
  };
}

// --- uygulama ---

function copyCarryFile(action) {
  const srcSt = lstatOrNull(action.from);
  if (!srcSt || srcSt.isSymbolicLink() || !srcSt.isFile() || srcSt.size > MAX_FILE_BYTES) {
    throw carryError('source-unsafe', `source missing or unsafe: ${action.from}`);
  }
  const dirSt = lstatOrNull(path.dirname(action.target));
  if (dirSt && dirSt.isSymbolicLink()) throw carryError('target-unsafe', `target folder is a symlink: ${path.dirname(action.target)}`);
  if (lstatOrNull(action.target)) throw carryError('exists', `target already exists: ${action.target}`);
  const data = fs.readFileSync(action.from);
  if (action.json) {
    let parsed;
    try {
      parsed = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      parsed = null;
    }
    if (!isPlainObject(parsed)) throw carryError('invalid-json', `not a JSON object: ${action.from}`);
  }
  fs.mkdirSync(path.dirname(action.target), { recursive: true });
  writeFileAtomic(action.target, data, { mode: srcSt.mode & 0o777 });
  return action.target;
}

/** Birleşik katalog: yerel girdiler olduğu gibi kalır, eksikler repodan eklenir, kabul listeleri tamamlanır. */
function mergedCatalog(carry, { now }) {
  const plan = carry.catalog;
  const repo = readCatalog(plan.source);
  const local = readCatalog(plan.file);
  if (repo.status !== 'ok') throw carryError('catalog-invalid', `repository catalog is ${repo.status}`);
  if (local.status !== 'ok' && local.status !== 'missing') throw carryError('catalog-unsafe', `local catalog is ${local.status}`);
  const existed = local.status === 'ok';
  const items = existed ? { ...local.raw.items } : {};
  const day = now.toISOString().slice(0, 10);
  let added = 0;
  let mergedCount = 0;
  for (const key of plan.add) {
    const theirs = repo.raw.items[key];
    if (isPlainObject(items[key]) || !isPlainObject(theirs)) continue; // bu arada oluşan yerel girdinin üstüne yazılmaz
    items[key] = theirs;
    added += 1;
  }
  for (const key of plan.merge) {
    const mine = items[key];
    const theirs = repo.raw.items[key];
    if (!isPlainObject(mine) || !isPlainObject(theirs)) continue;
    const union = uniqueSorted([...acceptedOf(mine), ...acceptedOf(theirs)]);
    if (union.length === acceptedOf(mine).length) continue;
    const entry = { ...mine, acceptedFindings: union, updatedAt: day };
    if (typeof entry.reviewedBy !== 'string' && typeof theirs.reviewedBy === 'string') entry.reviewedBy = theirs.reviewedBy;
    items[key] = entry;
    mergedCount += 1;
  }
  if (!added && !mergedCount) return null;
  const next = { ...(existed ? local.raw : { version: catalogMeta.CATALOG_META_VERSION }), items };
  const validation = catalogMeta.validateCatalogMetadata(next);
  if (!validation.ok) throw carryError('catalog-invalid', `merged catalog does not validate (${validation.error})`);
  return { next, existed, added, merged: mergedCount };
}

function applyCatalog(carry, { resolved, now }) {
  const plan = carry.catalog;
  const merged = mergedCatalog(carry, { now });
  if (!merged) return null;
  let backup = null;
  if (merged.existed) {
    const taken = backupFile(plan.file, { backupDir: resolved.paths.backupDir, segments: ['catalog.json'] });
    if (taken.status === 'copied' || taken.status === 'identical') backup = taken.backup;
    else throw carryError('backup-failed', `backup failed (${taken.status}) for ${plan.file}`);
  }
  writeJsonAtomic(plan.file, merged.next);
  return { file: plan.file, backup, created: !merged.existed, added: merged.added, merged: merged.merged };
}

/** Taşıma planını uygular. Yevmiyeyi çağıran yazar (machine sync'in tek kaydı); burada yalnız created/entries toplanır.
 *  Plan ile uygulama arasında hedef oluşursa (`exists`) dosya atlanır: hata sayılmaz, üstüne yazılmaz. */
function applyCarry(carry, { resolved, now = new Date() } = {}) {
  const applied = [];
  const failed = [];
  const skipped = [];
  const created = [];
  const entries = [];
  for (const action of (carry && carry.actions) || []) {
    try {
      const target = copyCarryFile(action);
      created.push(target);
      applied.push({ kind: action.kind, name: action.name, reason: action.reason, target });
    } catch (e) {
      if (e && e.reason === 'exists') skipped.push({ kind: action.kind, type: action.type, name: action.name, reason: 'exists' });
      else failed.push({ kind: action.kind, name: action.name, reason: action.reason, error: errorMessage(e) });
    }
  }
  const catalog = carry && carry.catalog;
  if (catalog && catalog.status === 'ok' && (catalog.add.length || catalog.merge.length)) {
    try {
      const result = applyCatalog(carry, { resolved, now });
      if (result) {
        if (result.backup) entries.push({ original: result.file, backup: result.backup });
        if (result.created) created.push(result.file);
        applied.push({ kind: 'catalog', name: 'catalog.json', reason: 'from-repository', target: result.file, added: result.added, merged: result.merged });
      }
    } catch (e) {
      failed.push({ kind: 'catalog', name: 'catalog.json', reason: 'from-repository', error: errorMessage(e) });
    }
  }
  return { applied, failed, skipped, created, entries };
}

module.exports = {
  MAX_FILE_BYTES,
  CARRY_KINDS,
  planCarry,
  applyCarry,
};
