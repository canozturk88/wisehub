'use strict';
// wisehub — makine senkronu (1.21): N adlandırılmış makine tek hub repo'sunu paylaşır (Google Play "cihaz eşle" gibi).
// Hangi makineye geçilirse geçilsin rapor yanıtlar: buraya ne KURULACAK, ne GÜNCELLENECEK, ne FARKLI, ne yalnız BURADA var.
// Sıfır bağımlılık, Node >= 22. Yalnız yerel dosya sistemi; ağ yok (--check-upstream yalnız updates.js üzerinden).
//
//   slugifyMachineName(name)                          → 'windows-1' (küçük harf, [a-z0-9-], en fazla 40)
//   collectMachineState({ resolved, name, now })      → secretsiz durum nesnesi (ad, sayım, hash; yol/secret yok)
//   writeMachineState({ dir, state })                 → { file, action: created|updated|unchanged }  (<dir>/machines/<slug>.json)
//   listMachineStates({ dirs })                       → { states, warnings }  (sonraki dizin slug bazında kazanır)
//   planMachineCompare({ resolved, other, dirs, sourceDir, checkUpstream }) → karşılaştırma planı
//   planMachineSync(plan, { resolved, sourceDir, force }) → { actions, skipped }
//   cmdMachineSave / cmdMachineList / cmdMachineCompare / cmdMachineSync  → çıkış kodu
//
// Kural: asla skill SİLME yok. Yalnız `install` (içeriği kaynakta olan) ve `update` (+ `conflict` yalnız --force)
// sourceDir/skills/<name> → resolved.paths.skillsDir/<name> kopyalanır; var olan farklı klasör önce yedeklenir ve günlüğe yazılır.
// Güncellenen bir skill klasöründe kaynakta artık olmayan dosyalar yedekten sonra kaldırılır (geri alma: `wisehub backup undo`).
// 1.24: kaynak bir repo ise sync --apply hub'ın kalanını da getirir (machine-carry.js): "yalnız karşıdaki makinede" olan
// agent/MCP/setup dosyaları (yalnız oluşturulur, üstüne yazılmaz) ve depodaki catalog.json girdileri (kabul edilmiş bulgular dahil).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { fingerprintDir } = require('./fingerprint.js');
const { removeTree, writeFileAtomic, writeJsonAtomic, backupTree, appendJournal } = require('./safe-write.js');
const { loadCatalogMetadata } = require('./catalog-meta.js');
const { readSkillVersionFromDir } = require('./versioning.js');
const { compareSemver, getVersionInfo } = require('./version.js');
const { resolveHarnesses } = require('./harnesses.js');
const { t } = require('./messages.js');
const updates = require('./updates.js');
const sync = require('./sync.js');
const machineExtras = require('./machine-extras.js');
const machineRepo = require('./machine-repo.js');
const machineCarry = require('./machine-carry.js');

const MACHINE_STATE_VERSION = 1;
const MACHINES_DIR = 'machines';
const SLUG_MAX = 40;
const ALL_TARGET = '*all*';
const SYNC_COMMAND = 'machine sync';
const MAX_STATE_BYTES = 2 * 1024 * 1024;
/** Platform farklıysa gösterilecek sabit not kodları (metin: machine.os.<kod>). */
const OS_NOTE_CODES = Object.freeze(['link-type', 'cmd-shims', 'exec-names', 'path-separators', 'file-modes', 'case-fs']);
const SKILL_KINDS = Object.freeze(['install', 'update', 'ahead', 'conflict', 'same', 'onlyHere']);
const NAME_KINDS = Object.freeze(['agents', 'mcp', 'setups']);
const KIND_KEYS = { install: 'machine.kind.install', update: 'machine.kind.update', push: 'machine.kind.push' };
const REASON_KEYS = {
  'missing-here': 'machine.reason.missing-here',
  'newer-there': 'machine.reason.newer-there',
  'forced-conflict': 'machine.reason.forced-conflict',
  'not-available': 'machine.reason.not-available',
  conflict: 'machine.reason.conflict',
  ahead: 'machine.reason.ahead',
  'source-is-target': 'machine.reason.source-is-target',
  'source-unsafe': 'machine.reason.source-unsafe',
  'target-unsafe': 'machine.reason.target-unsafe',
  'invalid-name': 'machine.reason.invalid-name',
  'backup-failed': 'machine.reason.backup-failed',
  'blocked-security': 'machine.reason.blocked-security',
  // machine-carry (1.24)
  'from-repository': 'machine.reason.from-repository',
  exists: 'machine.reason.exists',
  'too-large': 'machine.reason.too-large',
  'invalid-json': 'machine.reason.invalid-json',
};

// --- küçük yardımcılar ---

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isRealDir(p) {
  const st = lstatOrNull(p);
  return !!st && !st.isSymbolicLink() && st.isDirectory();
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function uniqueSorted(values) {
  return [...new Set(values.filter((v) => typeof v === 'string' && v))].sort(compareStrings);
}

function uniquePaths(values) {
  const seen = new Set();
  const out = [];
  for (const v of values) {
    const key = process.platform === 'win32' ? path.resolve(v).toLowerCase() : path.resolve(v);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function machineError(reason, message) {
  const err = new Error(message || reason);
  err.code = 'EMACHINE';
  err.reason = reason;
  return err;
}

function errorMessage(err) {
  if (!err) return 'unknown';
  if (typeof err.reason === 'string') return err.reason;
  if (typeof err.code === 'string' && err.code !== 'EMACHINE') return err.code;
  return err.message || String(err);
}

function validDate(now) {
  return now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
}

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

// ctx: dil + sunum yardımcıları. `home` verilirse sunumdaki yollar ona göre `~` ile kısaltılır (JSON etkilenmez).
function makeCtx(lang, home) {
  return { lang, home: home || null, T: (key, params) => t(lang, key, params || {}) };
}

// İnsan/markdown çıktısında ev dizininin altındaki yollar `~` ile gösterilir: satır kısalır ve kopyalanan
// raporda kullanıcı adı okunmaz. Ev dizininin altında olmayan (veya taşıma sırasında belirsizleşen) yollar olduğu gibi kalır.
function displayPath(p, home) {
  const s = String(p == null ? '' : p);
  const base = home || os.homedir();
  if (!base) return s;
  const rel = path.relative(base, s);
  if (rel === '') return '~';
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return s;
  return `~${path.sep}${rel}`;
}

/** Skill adı güvenli mi? (başka makineden gelen durum dosyasından yol oluşturmadan önce). */
function isSafeSkillName(name) {
  if (typeof name !== 'string' || !name || name.length > 200) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return false;
  return !name.includes('..') && !/[. ]$/.test(name);
}

function readJsonSafe(file) {
  const st = lstatOrNull(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'missing' };
  if (st.size > MAX_STATE_BYTES) return { ok: false, error: 'too-large' };
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) };
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
}

/** Dizindeki gerçek (gizli olmayan, symlink olmayan) girdiler; ada göre sıralı. */
function listRealEntries(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    out.push({ name: entry.name, full, stat: st });
  }
  out.sort((a, b) => compareStrings(a.name, b.name));
  return out;
}

/** Klasör → ad; dosya → uzantısız ad (agents/<n>.md, mcp/<n>.json, setups/<n>.json). */
function listEntryNames(dir) {
  if (typeof dir !== 'string' || !dir) return [];
  const names = listRealEntries(dir).map((e) => (e.stat.isDirectory() ? e.name : e.name.replace(/\.[^.]+$/, '')));
  return uniqueSorted(names);
}

function entryExists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function normalizeDirs(dirs, fallback) {
  const list = Array.isArray(dirs) ? dirs : (typeof dirs === 'string' ? [dirs] : []);
  const out = uniquePaths(list.filter((d) => typeof d === 'string' && d.trim()));
  if (!out.length && typeof fallback === 'string' && fallback) out.push(fallback);
  return out;
}

// --- slug ---

/** 'Windows 1' → 'windows-1'; '  Mac__Book Pro!! ' → 'mac-book-pro'; boş/geçersiz → ''. */
function slugifyMachineName(name) {
  if (typeof name !== 'string') return '';
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // aksan işaretleri
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, SLUG_MAX).replace(/-+$/g, '');
}

// --- yerel kimlik ---

function configMachineName(resolved) {
  const m = resolved && resolved.config && resolved.config.machine;
  return m && typeof m.name === 'string' && m.name.trim() ? m.name.trim() : null;
}

/** config machine.exclude (yalnız kullanıcı config'i): "sadece bu makinede kalsın" skill adları. */
function configExclude(resolved) {
  const m = resolved && resolved.config && resolved.config.machine;
  return m && Array.isArray(m.exclude) ? m.exclude.filter((n) => typeof n === 'string' && n) : [];
}

function readLocalIdentity(resolved) {
  const file = resolved && resolved.paths && resolved.paths.machineStateFile;
  if (typeof file !== 'string' || !file) return null;
  const read = readJsonSafe(file);
  if (!read.ok || !isPlainObject(read.value)) return null;
  if (typeof read.value.name !== 'string' || typeof read.value.slug !== 'string' || !read.value.slug) return null;
  return {
    name: read.value.name,
    slug: read.value.slug,
    savedAt: typeof read.value.savedAt === 'string' ? read.value.savedAt : null,
  };
}

function localMachineName(resolved) {
  const id = readLocalIdentity(resolved);
  return (id && id.name) || configMachineName(resolved) || os.hostname();
}

function localMachineSlug(resolved) {
  const id = readLocalIdentity(resolved);
  if (id && id.slug) return id.slug;
  const configured = configMachineName(resolved);
  return slugifyMachineName(configured || os.hostname());
}

/** save için ad: argüman > config.machine.name > yerel kimlik > hostname. */
function resolveMachineName(name, resolved) {
  const candidates = [name, configMachineName(resolved), readLocalIdentity(resolved), null];
  let picked = '';
  for (const c of candidates) {
    const value = c && typeof c === 'object' ? c.name : c;
    if (typeof value === 'string' && value.trim()) { picked = value.trim(); break; }
  }
  if (!picked) picked = os.hostname();
  const slug = slugifyMachineName(picked);
  return slug ? { ok: true, name: picked, slug } : { ok: false, value: picked };
}

// --- durum toplama ---

function cliVersion(resolved) {
  try {
    const info = getVersionInfo({ resolved });
    return info && typeof info.version === 'string' ? info.version : null;
  } catch {
    return null;
  }
}

function attachCatalogMeta(skills, resolved) {
  let items = {};
  try {
    const meta = loadCatalogMetadata({ resolved });
    if (meta && meta.status === 'ok' && isPlainObject(meta.items)) items = meta.items;
  } catch {
    items = {};
  }
  for (const s of skills) {
    const m = isPlainObject(items[`skills/${s.name}`]) ? items[`skills/${s.name}`] : null;
    s.collection = m && typeof m.collection === 'string' ? m.collection : null;
    s.source = m && typeof m.source === 'string' ? m.source : null;
  }
}

/** Harness başına { id, enabled, skills }: skills = o harness'ın skillsDir'inde görünen hub skill sayısı. */
function harnessStates(resolved, skillNames) {
  const paths = resolved && resolved.paths;
  if (!paths || typeof paths.home !== 'string' || !paths.home) return [];
  let list;
  try {
    list = resolveHarnesses({ config: resolved.config, paths, homeDir: paths.home, legacy: resolved.legacy });
  } catch {
    return [];
  }
  return list.map((h) => {
    let count = 0;
    if (h.enabled && typeof h.skillsDir === 'string' && h.skillsDir) {
      for (const name of skillNames) {
        if (entryExists(path.join(h.skillsDir, name))) count += 1;
      }
    }
    return { id: h.id, enabled: !!h.enabled, skills: count };
  });
}

/**
 * Bu makinenin secretsiz durumu: ad, sayım, hash. Hub dışı yol, env değeri, secret asla yazılmaz.
 * @param {{ resolved: object, name: string, now?: Date }} opts
 */
function collectMachineState({ resolved, name, now = new Date() } = {}) {
  const paths = resolved && resolved.paths;
  if (!paths || typeof paths.skillsDir !== 'string') throw machineError('missing-resolved', 'collectMachineState: resolved.paths.skillsDir is required');
  const base = listRealEntries(paths.skillsDir).filter((e) => e.stat.isDirectory());
  const skills = base.map((e) => {
    let sha256;
    try {
      sha256 = fingerprintDir(e.full);
    } catch {
      sha256 = 'unreadable';
    }
    let version = null;
    try {
      version = readSkillVersionFromDir(e.full);
    } catch {
      version = null;
    }
    return { name: e.name, sha256, version: typeof version === 'string' ? version : null };
  });
  attachCatalogMeta(skills, resolved);
  const agents = listEntryNames(paths.agentsDir);
  const mcp = listEntryNames(paths.mcpDir);
  const setups = listEntryNames(paths.setupsDir);
  const platform = {
    os: process.platform,
    arch: process.arch,
    release: os.release(),
    node: process.version,
  };
  return {
    version: MACHINE_STATE_VERSION,
    name: String(name),
    slug: slugifyMachineName(name),
    savedAt: validDate(now).toISOString(),
    wisehub: cliVersion(resolved),
    platform,
    harnesses: harnessStates(resolved, base.map((e) => e.name)),
    skills,
    agents,
    mcp,
    setups,
    summary: { skills: skills.length, agents: agents.length, mcp: mcp.length, setups: setups.length },
  };
}

// --- durum dosyası ---

function stripSavedAt(value) {
  const copy = { ...value };
  delete copy.savedAt;
  return copy;
}

function semanticallyEqual(a, b) {
  try {
    return JSON.stringify(stripSavedAt(a)) === JSON.stringify(stripSavedAt(b));
  } catch {
    return false;
  }
}

/** <dir>/machines/<slug>.json'a atomik yazar; yalnız savedAt farklıysa dokunmaz. */
function writeMachineState({ dir, state } = {}) {
  if (typeof dir !== 'string' || !dir) throw machineError('missing-dir', 'writeMachineState: dir is required');
  if (!isPlainObject(state)) throw machineError('invalid-state', 'writeMachineState: state must be an object');
  const slug = typeof state.slug === 'string' && state.slug ? state.slug : slugifyMachineName(state.name);
  if (!slug) throw machineError('invalid-name', `writeMachineState: cannot derive a slug from "${state.name}"`);
  const file = path.join(dir, MACHINES_DIR, `${slug}.json`);
  const existing = readJsonSafe(file);
  if (existing.ok && semanticallyEqual(existing.value, state)) return { file, action: 'unchanged' };
  writeJsonAtomic(file, state);
  return { file, action: existing.ok ? 'updated' : 'created' };
}

/** Durum dosyasını doğrular ve eksik alanları varsayılanla doldurur. */
function normalizeState(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'invalid-state' };
  if (raw.version !== MACHINE_STATE_VERSION) return { ok: false, error: 'unsupported-version' };
  if (typeof raw.name !== 'string' || !raw.name.trim()) return { ok: false, error: 'invalid-name' };
  const slug = typeof raw.slug === 'string' && raw.slug ? raw.slug : slugifyMachineName(raw.name);
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) || slug.length > SLUG_MAX) return { ok: false, error: 'invalid-slug' };
  const isStr = (v) => typeof v === 'string' && !!v;
  const arr = (v, check) => (Array.isArray(v) ? v.filter(check) : []);
  const platform = isPlainObject(raw.platform)
    ? { os: isStr(raw.platform.os) ? raw.platform.os : null, arch: isStr(raw.platform.arch) ? raw.platform.arch : null }
    : { os: null, arch: null };
  const skills = arr(raw.skills, (s) => isPlainObject(s) && isStr(s.name)).map((s) => ({
    name: s.name,
    sha256: isStr(s.sha256) ? s.sha256 : '',
    version: isStr(s.version) ? s.version : null,
    collection: isStr(s.collection) ? s.collection : null,
    source: isStr(s.source) ? s.source : null,
  }));
  const harnesses = arr(raw.harnesses, (h) => isPlainObject(h) && isStr(h.id)).map((h) => ({
    id: h.id,
    enabled: h.enabled !== false,
    skills: Number.isInteger(h.skills) ? h.skills : 0,
  }));
  const agents = arr(raw.agents, isStr);
  const mcp = arr(raw.mcp, isStr);
  const setups = arr(raw.setups, isStr);
  const state = {
    version: MACHINE_STATE_VERSION,
    name: raw.name,
    slug,
    savedAt: isStr(raw.savedAt) ? raw.savedAt : '',
    wisehub: isStr(raw.wisehub) ? raw.wisehub : null,
    platform,
    harnesses,
    skills,
    agents,
    mcp,
    setups,
    summary: { skills: skills.length, agents: agents.length, mcp: mcp.length, setups: setups.length },
  };
  return { ok: true, state };
}

function bySavedAtDesc(a, b) {
  return String(b.savedAt || '').localeCompare(String(a.savedAt || '')) || compareStrings(a.slug, b.slug);
}

/** <dir>/machines/*.json dosyalarını toplar; sonraki dizin slug bazında kazanır. Geçersiz dosya → warnings. */
function listMachineStates({ dirs } = {}) {
  const bySlug = new Map();
  const warnings = [];
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== 'string' || !dir) continue;
    const machinesDir = path.join(dir, MACHINES_DIR);
    const st = lstatOrNull(machinesDir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    let names;
    try {
      names = fs.readdirSync(machinesDir).sort(compareStrings);
    } catch {
      warnings.push({ file: machinesDir, error: 'unreadable' });
      continue;
    }
    for (const fileName of names) {
      if (!fileName.endsWith('.json')) continue;
      const file = path.join(machinesDir, fileName);
      const fst = lstatOrNull(file);
      if (!fst || fst.isSymbolicLink() || !fst.isFile()) {
        warnings.push({ file, error: 'unsafe-file' });
        continue;
      }
      const read = readJsonSafe(file);
      if (!read.ok) {
        warnings.push({ file, error: read.error });
        continue;
      }
      const normalized = normalizeState(read.value);
      if (!normalized.ok) {
        warnings.push({ file, error: normalized.error });
        continue;
      }
      bySlug.set(normalized.state.slug, { ...normalized.state, file, dir });
    }
  }
  return { states: [...bySlug.values()].sort(bySavedAtDesc), warnings };
}

function findMachine(states, target) {
  const needle = String(target).trim();
  const lower = needle.toLowerCase();
  return states.find((s) => s.slug === needle)
    || states.find((s) => s.name === needle)
    || states.find((s) => s.slug === lower || s.name.toLowerCase() === lower)
    || null;
}

// --- karşılaştırma ---

/**
 * Hangi taraf daha yeni? 1: orada (there) yeni → update; -1: bende yeni → ahead; 0: karar yok → conflict.
 * İki taraf da sürümlüyse compareSemver karar verir; tek taraf sürümlüyse sürümlü olan yeni sayılır.
 */
function newerBy(here, there) {
  const hv = here && typeof here.version === 'string' && here.version ? here.version : null;
  const tv = there && typeof there.version === 'string' && there.version ? there.version : null;
  if (hv && tv) {
    const c = compareSemver(tv, hv);
    if (c === null) return 0;
    return c === 0 ? 0 : (c > 0 ? 1 : -1);
  }
  if (!hv && tv) return 1;
  if (hv && !tv) return -1;
  return 0;
}

function skillView(s) {
  return s ? { version: s.version || null, sha256: s.sha256 || '' } : null;
}

function skillEntry(here, there, extra) {
  const any = there || here;
  return {
    name: any.name,
    here: skillView(here),
    there: skillView(there),
    version: any.version || null,
    collection: any.collection || null,
    source: any.source || null,
    ...(extra || {}),
  };
}

/** checkUpstream: nesne → olduğu gibi; true → son `wisehub check` önbelleği (ağ yok); hata → ok:false. */
function resolveOutdated(resolved, checkUpstream) {
  if (isPlainObject(checkUpstream)) return checkUpstream;
  try {
    const cache = updates.readCheckCache(updates.checkCachePath(resolved));
    if (!cache.ok) return { source: 'cache', ok: false, error: cache.error };
    return { source: 'cache', ok: true, generatedAt: cache.generatedAt, summary: cache.summary, outdated: cache.outdated };
  } catch (err) {
    return { source: 'cache', ok: false, error: errorMessage(err) };
  }
}

/**
 * Bu makine (canlı durum) ile `other` (kaydedilmiş durum) karşılaştırması. Her çift için simetrik.
 * @param {{ resolved: object, other: object, dirs?: string[]|null, sourceDir?: string|null, checkUpstream?: boolean|object, name?: string|null, now?: Date, exclude?: string[]|null }} opts
 */
function planMachineCompare({
  resolved, other, hereState = null, dirs = null, sourceDir = null, checkUpstream = false, name = null, now = new Date(), exclude = null,
} = {}) {
  if (!resolved || !isPlainObject(resolved.paths)) throw machineError('missing-resolved', 'planMachineCompare: resolved.paths is required');
  const normalized = normalizeState(other);
  if (!normalized.ok) throw machineError('invalid-other', `planMachineCompare: invalid machine state (${normalized.error})`);
  const there = normalized.state;
  let here;
  if (hereState) {
    const normalizedHere = normalizeState(hereState);
    if (!normalizedHere.ok) throw machineError('invalid-here', `planMachineCompare: invalid here state (${normalizedHere.error})`);
    here = normalizedHere.state;
  } else {
    here = collectMachineState({ resolved, name: name || localMachineName(resolved), now });
  }
  const src = typeof sourceDir === 'string' && sourceDir ? sourceDir : resolved.paths.hubRoot;
  const searchDirs = normalizeDirs(dirs, src);

  const skills = Object.fromEntries(SKILL_KINDS.map((k) => [k, []]));
  const hereByName = new Map(here.skills.map((s) => [s.name, s]));
  const thereByName = new Map(there.skills.map((s) => [s.name, s]));
  // machine.exclude (config) + çağıranın listesi: her iki taraftan çıkarılır, `excluded` altında raporlanır.
  const excludedSet = new Set(uniqueSorted([...configExclude(resolved), ...(Array.isArray(exclude) ? exclude : [])]));
  const excluded = [];
  for (const skillName of uniqueSorted([...hereByName.keys(), ...thereByName.keys()])) {
    const h = hereByName.get(skillName) || null;
    const o = thereByName.get(skillName) || null;
    if (excludedSet.has(skillName)) {
      excluded.push({ name: skillName, here: !!h, there: !!o });
      continue;
    }
    if (h && !o) skills.onlyHere.push(skillEntry(h, null));
    else if (!h && o) skills.install.push(skillEntry(null, o, { available: isRealDir(path.join(src, 'skills', skillName)) }));
    else if (h.sha256 === o.sha256) skills.same.push(skillEntry(h, o));
    else {
      const verdict = newerBy(h, o);
      (verdict > 0 ? skills.update : verdict < 0 ? skills.ahead : skills.conflict).push(skillEntry(h, o));
    }
  }

  const diffs = {};
  for (const kind of NAME_KINDS) {
    const hereSet = new Set(here[kind]);
    const thereSet = new Set(there[kind]);
    diffs[kind] = {
      missingHere: there[kind].filter((n) => !hereSet.has(n)),
      missingThere: here[kind].filter((n) => !thereSet.has(n)),
    };
  }

  const harnesses = {};
  const ids = uniqueSorted([...here.harnesses.map((h) => h.id), ...there.harnesses.map((h) => h.id)]);
  for (const id of ids) {
    const h = here.harnesses.find((x) => x.id === id) || null;
    const o = there.harnesses.find((x) => x.id === id) || null;
    const hereEnabled = h ? !!h.enabled : null;
    const thereEnabled = o ? !!o.enabled : null;
    if (hereEnabled !== thereEnabled) harnesses[id] = { here: hereEnabled, there: thereEnabled };
  }

  const hereOs = here.platform.os;
  const thereOs = there.platform.os;
  const osNotes = thereOs && hereOs && thereOs !== hereOs ? [...OS_NOTE_CODES] : [];

  const plan = {
    ok: true,
    here,
    there,
    sourceDir: src,
    dirs: searchDirs,
    skills,
    excluded,
    agents: diffs.agents,
    mcp: diffs.mcp,
    setups: diffs.setups,
    harnesses,
    osNotes,
    platform: {
      here: { os: hereOs, arch: here.platform.arch },
      there: { os: thereOs, arch: there.platform.arch },
    },
    summary: {
      install: skills.install.length,
      update: skills.update.length,
      ahead: skills.ahead.length,
      conflict: skills.conflict.length,
      onlyHere: skills.onlyHere.length,
    },
  };
  if (checkUpstream) plan.outdated = resolveOutdated(resolved, checkUpstream);
  return plan;
}

// --- sunum ---

function versionLabel(ctx, v) {
  return v ? `v${v}` : ctx.T('machine.common.noVersion');
}

function platformLabel(ctx, p) {
  return p && typeof p.os === 'string' && p.os ? ctx.T('machine.common.platform', { os: p.os, arch: p.arch || '?' }) : '-';
}

function enabledLabel(ctx, v) {
  if (v === null || v === undefined) return ctx.T('machine.compare.absent');
  return ctx.T(v ? 'machine.compare.enabled' : 'machine.compare.disabled');
}

function kindLabel(ctx, kind) {
  const key = KIND_KEYS[kind];
  return (key ? ctx.T(key) : String(kind)).padEnd(7);
}

function reasonLabel(ctx, reason) {
  const key = REASON_KEYS[reason];
  return key ? ctx.T(key) : String(reason);
}

function outdatedLines(ctx, o) {
  const lines = [];
  if (!o.ok) {
    lines.push(ctx.T('machine.outdated.failed', { error: o.error || 'unknown' }));
  } else {
    const count = o.summary && Number.isInteger(o.summary.sourcesOutdated)
      ? o.summary.sourcesOutdated
      : (o.outdated ? 1 : 0);
    lines.push(count > 0 ? ctx.T('machine.outdated.header', { count }) : ctx.T('machine.outdated.none'));
    if (o.source === 'cache' && o.generatedAt) lines.push(ctx.T('machine.outdated.cached', { generatedAt: o.generatedAt }));
  }
  return lines;
}

/** Bölümler: [{ title, lines, hint }] — insan çıktısı ve markdown aynı kaynaktan. extras=false → yalnız çekirdek bölümler.
 *  carried=true (machine pull): agent/MCP/setup bölümünün ipucu "pull --apply depodan getirir" der. */
function buildSections(ctx, plan, { extras = true, carried = false } = {}) {
  const { T } = ctx;
  const S = plan.skills;
  const target = plan.there.name;
  const sections = [];
  const add = (title, lines, hint) => {
    if (lines.length) sections.push({ title, lines, hint: hint || null });
  };
  add(
    T('machine.section.install', { count: S.install.length }),
    S.install.map((s) => T('machine.compare.installLine', {
      name: s.name,
      version: versionLabel(ctx, s.version),
      availability: s.available ? T('machine.compare.available', { source: displayPath(plan.sourceDir, ctx.home) }) : T('machine.compare.unavailable'),
    })),
    T('machine.hint.install', { target }),
  );
  add(
    T('machine.section.update', { count: S.update.length }),
    S.update.map((s) => T('machine.compare.changeLine', { name: s.name, here: versionLabel(ctx, s.here.version), there: versionLabel(ctx, s.there.version) })),
    T('machine.hint.update', { target }),
  );
  add(
    T('machine.section.ahead', { count: S.ahead.length }),
    S.ahead.map((s) => T('machine.compare.aheadLine', { name: s.name, here: versionLabel(ctx, s.here.version), there: versionLabel(ctx, s.there.version) })),
    T('machine.hint.ahead', { target }),
  );
  add(
    T('machine.section.conflict', { count: S.conflict.length }),
    S.conflict.map((s) => T('machine.compare.conflictLine', { name: s.name, here: versionLabel(ctx, s.here.version), there: versionLabel(ctx, s.there.version) })),
    T('machine.hint.conflict', { target }),
  );
  add(
    T('machine.section.onlyHere', { count: S.onlyHere.length }),
    S.onlyHere.map((s) => T('machine.compare.skillLine', { name: s.name, version: versionLabel(ctx, s.version) })),
    T('machine.hint.onlyHere'),
  );
  for (const kind of NAME_KINDS) {
    const d = plan[kind];
    const lines = [];
    if (d.missingHere.length) lines.push(T('machine.compare.diff', { label: T('machine.compare.onlyThere', { target }), items: d.missingHere.join(', ') }));
    if (d.missingThere.length) lines.push(T('machine.compare.diff', { label: T('machine.compare.onlyHere'), items: d.missingThere.join(', ') }));
    add(T(`machine.section.${kind}`), lines, T(carried ? 'machine.hint.carried' : 'machine.hint.agents'));
  }
  add(
    T('machine.section.harnesses'),
    Object.entries(plan.harnesses).map(([id, h]) => T('machine.compare.harness', { id, here: enabledLabel(ctx, h.here), there: enabledLabel(ctx, h.there) })),
  );
  if (plan.osNotes.length) {
    add(
      T('machine.section.os', { here: platformLabel(ctx, plan.platform.here), there: platformLabel(ctx, plan.platform.there) }),
      plan.osNotes.map((code) => `  - ${T(`machine.os.${code}`)}`),
    );
  }
  if (extras) for (const s of machineExtras.extrasSections(ctx, plan)) add(s.title, s.lines, s.hint);
  if (plan.outdated) add(T('machine.section.upstream'), outdatedLines(ctx, plan.outdated));
  return sections;
}

function renderSectionsText(sections) {
  const out = [];
  for (const s of sections) {
    out.push(s.title);
    out.push(...s.lines);
    if (s.hint) out.push(s.hint);
  }
  return out;
}

function renderSectionsMd(sections) {
  const out = [];
  for (const s of sections) {
    out.push(`## ${s.title}`, '');
    for (const line of s.lines) out.push(`- ${line.trim().replace(/^- /, '')}`);
    if (s.hint) {
      out.push('');
      out.push(`> ${s.hint.trim().replace(/^->\s*/, '')}`);
    }
    out.push('');
  }
  return out;
}

function renderCompareMd(ctx, plan) {
  const { T } = ctx;
  const out = [
    T('machine.md.title', { here: plan.here.name, there: plan.there.name }),
    '',
    `_${plan.there.slug} · ${plan.there.savedAt || '-'} · ${platformLabel(ctx, plan.platform.here)} → ${platformLabel(ctx, plan.platform.there)}_`,
    '',
  ];
  const sections = buildSections(ctx, plan);
  if (buildSections(ctx, plan, { extras: false }).length) out.push(...renderSectionsMd(sections));
  else {
    out.push(T('machine.compare.same', { count: plan.skills.same.length }), '');
    if (sections.length) out.push(...renderSectionsMd(sections));
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

function summaryParams(ctx, state) {
  return { ...state.summary, platform: platformLabel(ctx, state.platform), version: state.wisehub || '?' };
}

function fail(ctx, err, { json, log, errLog }) {
  const text = err && err.code === 'EMACHINE' && err.reason === 'invalid-name' && typeof err.value === 'string'
    ? ctx.T('machine.save.invalidName', { value: err.value })
    : (err && err.message) || String(err);
  if (json) log(JSON.stringify({ ok: false, error: text }, null, 2));
  else errLog(text);
  return 1;
}

// --- komut: save ---

/**
 * Bu makinenin durumunu <dir>/machines/<slug>.json'a yazar ve yerel kimliği kaydeder.
 * @returns {number} çıkış kodu
 */
function cmdMachineSave({
  resolved, name = null, apply = true, json = false, log = console.log, err = console.error, dir = null, now = new Date(),
} = {}) {
  const ctx = makeCtx(langOf(resolved), resolved && resolved.paths && resolved.paths.home);
  const { T } = ctx;
  try {
    const picked = resolveMachineName(name, resolved);
    if (!picked.ok) {
      const e = machineError('invalid-name', `cannot derive a machine slug from "${picked.value}"`);
      e.value = picked.value;
      return fail(ctx, e, { json, log, errLog: err });
    }
    const state = collectMachineState({ resolved, name: picked.name, now });
    const targetDir = typeof dir === 'string' && dir ? dir : resolved.paths.hubRoot;
    const file = path.join(targetDir, MACHINES_DIR, `${state.slug}.json`);
    const identityFile = resolved.paths && typeof resolved.paths.machineStateFile === 'string' ? resolved.paths.machineStateFile : null;
    if (!apply) {
      if (json) log(JSON.stringify({ ok: true, applied: false, file, identityFile, state }, null, 2));
      else {
        log(T('machine.save.preview', { file }));
        log(T('machine.save.summary', summaryParams(ctx, state)));
      }
      return 0;
    }
    const written = writeMachineState({ dir: targetDir, state });
    if (identityFile) {
      writeJsonAtomic(identityFile, { version: MACHINE_STATE_VERSION, name: state.name, slug: state.slug, savedAt: state.savedAt });
    }
    if (json) {
      log(JSON.stringify({
        ok: true, applied: true, file: written.file, action: written.action, identityFile,
        name: state.name, slug: state.slug, savedAt: state.savedAt, summary: state.summary, platform: state.platform,
      }, null, 2));
    } else {
      log(T('machine.save.done', { action: T(`machine.save.action.${written.action}`), name: state.name, slug: state.slug, file: written.file }));
      log(T('machine.save.summary', summaryParams(ctx, state)));
      if (identityFile) log(T('machine.save.identity', { file: identityFile }));
    }
    return 0;
  } catch (e) {
    return fail(ctx, e, { json, log, errLog: err });
  }
}

// --- komut: list ---

function cmdMachineList({ resolved, dirs = null, json = false, log = console.log } = {}) {
  const ctx = makeCtx(langOf(resolved), resolved && resolved.paths && resolved.paths.home);
  const { T } = ctx;
  const searchDirs = dirs ? normalizeDirs(dirs, resolved.paths.hubRoot) : defaultSourceDirs(resolved);
  const { states, warnings } = listMachineStates({ dirs: searchDirs });
  const localSlug = localMachineSlug(resolved);
  if (json) {
    log(JSON.stringify({
      ok: true,
      dirs: searchDirs,
      local: localSlug,
      machines: states.map((s) => ({ ...s, local: s.slug === localSlug })),
      warnings,
    }, null, 2));
    return 0;
  }
  if (!states.length) {
    log(T('machine.list.none', { dirs: searchDirs.join(', ') }));
  } else {
    log(T('machine.list.header', { count: states.length }));
    for (const s of states) {
      log(T('machine.list.line', {
        name: s.name,
        slug: s.slug,
        savedAt: s.savedAt || '-',
        platform: platformLabel(ctx, s.platform),
        ...s.summary,
        this: s.slug === localSlug ? T('machine.list.this') : '',
      }));
    }
  }
  for (const w of warnings) log(T('machine.common.invalidState', { file: w.file, error: w.error }));
  return 0;
}

// --- komut: compare ---

async function loadUpstream(resolved, checkUpstream, fetchImpl) {
  if (isPlainObject(checkUpstream)) return checkUpstream;
  try {
    const opts = { resolved };
    if (typeof fetchImpl === 'function') opts.fetchImpl = fetchImpl;
    const result = await updates.checkCatalogUpstream(opts);
    return { source: 'live', ok: true, ...(isPlainObject(result) ? result : {}) };
  } catch (e) {
    return { source: 'live', ok: false, error: errorMessage(e) };
  }
}

/** Hedef makineyi seçer: ad/slug, '*all*' (tüm diğerleri) veya en son kaydedilen diğer makine. */
function selectTargets({ target, states, localSlug }) {
  const others = states.filter((s) => s.slug !== localSlug);
  if (target === ALL_TARGET) return { targets: others, all: true };
  if (target !== null && target !== undefined && String(target).trim()) {
    const found = findMachine(states, String(target).trim());
    return found ? { targets: [found], all: false, unknown: null } : { targets: [], all: false, unknown: String(target).trim() };
  }
  return { targets: others.length ? [others[0]] : [], all: false };
}

/**
 * @returns {Promise<number>} çıkış kodu (0; 1 yalnız hata)
 */
async function cmdMachineCompare({
  resolved, target = null, dirs = null, sourceDir = null, checkUpstream = false, json = false, md = null,
  log = console.log, err = console.error, fetchImpl = undefined, env = process.env,
} = {}) {
  const ctx = makeCtx(langOf(resolved), resolved && resolved.paths && resolved.paths.home);
  const { T } = ctx;
  try {
    const source = resolveSourceArgs(resolved, { dirs, sourceDir });
    if (!source.ok) return fail(ctx, machineError(source.error, source.text), { json, log, errLog: err });
    const { src, searchDirs } = source;
    const { states, warnings } = listMachineStates({ dirs: searchDirs });
    const upstream = checkUpstream ? await loadUpstream(resolved, checkUpstream, fetchImpl) : false;
    const { targets, all, unknown } = selectTargets({ target, states, localSlug: localMachineSlug(resolved) });
    if (unknown) {
      err(T('machine.common.unknownTarget', { target: unknown }));
      return 1;
    }
    const comparisons = targets.map((other) => attachExtras(
      planMachineCompare({ resolved, other, dirs: searchDirs, sourceDir: src, checkUpstream: upstream }),
      { resolved, env },
    ));
    if (typeof md === 'string' && md) {
      const text = comparisons.length
        ? `${comparisons.map((plan) => renderCompareMd(ctx, plan)).join('\n').trim()}\n`
        : `${T('machine.common.noTarget', { dirs: searchDirs.join(', ') })}\n`;
      writeFileAtomic(md, text);
      if (!json) log(T('machine.md.written', { file: md }));
    }
    if (json) {
      log(JSON.stringify(all ? { ok: true, dirs: searchDirs, comparisons } : (comparisons[0] || { ok: true, dirs: searchDirs, comparisons: [] }), null, 2));
      return 0;
    }
    if (!comparisons.length) {
      log(T('machine.common.noTarget', { dirs: searchDirs.join(', ') }));
    }
    for (const plan of comparisons) printCompareReport(ctx, plan, { log, groupHeader: all || comparisons.length > 1 });
    for (const w of warnings) log(T('machine.common.invalidState', { file: w.file, error: w.error }));
    return 0;
  } catch (e) {
    return fail(ctx, e, { json, log, errLog: err });
  }
}

/** İnsan çıktısı: (grup başlığı) + karşılaştırma başlığı + bölümler; çekirdek fark yoksa "her şey eşleşiyor" + ekler. */
function printCompareReport(ctx, plan, { log = console.log, groupHeader = false, carried = false } = {}) {
  const { T } = ctx;
  if (groupHeader) log(T('machine.compare.allHeader', { name: plan.there.name, slug: plan.there.slug }));
  log(T('machine.compare.header', {
    name: plan.there.name, slug: plan.there.slug, savedAt: plan.there.savedAt || '-', platform: platformLabel(ctx, plan.there.platform),
  }));
  const sections = buildSections(ctx, plan, { carried });
  if (!buildSections(ctx, plan, { extras: false }).length) log(T('machine.compare.same', { count: plan.skills.same.length }));
  for (const line of renderSectionsText(sections)) log(line);
}

/**
 * Planı eklerle zenginleştirir (güvenlik kapısı + eksik env); JSON ve insan çıktısı aynı alanlardan okur.
 * includeOthers (machine sync/pull): kapı, "yalnız karşıdaki makinede" olan agent/MCP/setup dosyalarını da tarar.
 */
function attachExtras(plan, { resolved, env = process.env, allowInsecure = false, includeConflicts = false, includeOthers = false } = {}) {
  const x = machineExtras.computeExtras({ resolved, plan, allowInsecure, includeConflicts, includeOthers, env });
  plan.missingEnv = x.missingEnv;
  plan.missingEnvFrom = x.missingEnvFrom;
  plan.security = x.security;
  return plan;
}

// --- senkron planı ---

function pushAction(actions, skipped, plan, entry, kind, reason) {
  const from = path.join(plan.sourceDir, 'skills', entry.name);
  const target = path.join(resolvedSkillsDir(plan), entry.name);
  if (!isSafeSkillName(entry.name)) { skipped.push({ kind, name: entry.name, reason: 'invalid-name' }); return; }
  if (samePath(from, target)) { skipped.push({ kind, name: entry.name, reason: 'source-is-target' }); return; }
  if (!isRealDir(from)) { skipped.push({ kind, name: entry.name, reason: 'source-unsafe' }); return; }
  actions.push({ kind, name: entry.name, from, target, reason });
}

// planMachineSync içinde hedef skills dizinine erişmek için plan'a eklenir (resolve edilmiş yol, yalnız bellek)
function resolvedSkillsDir(plan) {
  return plan.skillsDir || path.join(plan.hubRoot || '', 'skills');
}

/**
 * Karşılaştırma planından senkron eylemleri: yalnız `install` (içeriği kaynakta olan) ve `update`
 * (+ `conflict` yalnız force). Diğerleri `skipped` listesinde gerekçesiyle durur. Hiçbir şey silinmez.
 * @param {object} plan planMachineCompare çıktısı
 * @param {{ resolved: object, sourceDir?: string|null, force?: boolean, exclude?: string[]|Set<string>|null }} opts
 *   exclude = güvenlik kapısının engellediği adlar: eyleme dönüşmez, `blocked-security` gerekçesiyle `skipped`'a düşer.
 */
function planMachineSync(plan, { resolved, sourceDir = null, force = false, exclude = null } = {}) {
  if (!plan || !isPlainObject(plan.skills) || !isPlainObject(plan.there)) throw machineError('invalid-plan', 'planMachineSync: a compare plan is required');
  if (!resolved || !resolved.paths || typeof resolved.paths.skillsDir !== 'string') throw machineError('missing-resolved', 'planMachineSync: resolved.paths.skillsDir is required');
  const src = typeof sourceDir === 'string' && sourceDir ? sourceDir : (plan.sourceDir || resolved.paths.hubRoot);
  const working = { ...plan, sourceDir: src, hubRoot: resolved.paths.hubRoot, skillsDir: resolved.paths.skillsDir };
  const actions = [];
  const skipped = [];
  const excludedSet = new Set(exclude instanceof Set ? [...exclude] : (Array.isArray(exclude) ? exclude : []));
  const blocked = (s, kind) => {
    if (!excludedSet.has(s.name)) return false;
    skipped.push({ kind, name: s.name, reason: 'blocked-security' });
    return true;
  };
  for (const s of plan.skills.install || []) {
    const available = s.available === undefined ? isRealDir(path.join(src, 'skills', s.name)) : !!s.available;
    if (!available) { skipped.push({ kind: 'install', name: s.name, reason: 'not-available' }); continue; }
    if (blocked(s, 'install')) continue;
    pushAction(actions, skipped, working, s, 'install', 'missing-here');
  }
  for (const s of plan.skills.update || []) {
    if (blocked(s, 'update')) continue;
    pushAction(actions, skipped, working, s, 'update', 'newer-there');
  }
  for (const s of plan.skills.conflict || []) {
    if (blocked(s, 'update')) continue;
    if (force) pushAction(actions, skipped, working, s, 'update', 'forced-conflict');
    else skipped.push({ kind: 'update', name: s.name, reason: 'conflict' });
  }
  for (const s of plan.skills.ahead || []) skipped.push({ kind: 'push', name: s.name, reason: 'ahead' });
  return { ok: true, target: plan.there.slug, sourceDir: src, actions, skipped };
}

// --- senkron uygulaması ---

/** Kaynakta artık olmayan (veya türü değişen) girdileri hedeften kaldırır; gizli adlara ve symlink'lere dokunmaz. */
function pruneStale(src, dst) {
  let entries;
  try {
    entries = fs.readdirSync(dst, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || entry.name.startsWith('.')) continue;
    const full = path.join(dst, entry.name);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    const counterpart = lstatOrNull(path.join(src, entry.name));
    if (st.isDirectory()) {
      if (counterpart && !counterpart.isSymbolicLink() && counterpart.isDirectory()) { pruneStale(path.join(src, entry.name), full); continue; }
      removeTree(full);
      continue;
    }
    if (st.isFile() && !(counterpart && !counterpart.isSymbolicLink() && counterpart.isFile())) fs.rmSync(full, { force: true });
  }
}

/** Kaynak ağacındaki düzenli dosyaları atomik olarak hedefe yazar (gizli adlar ve symlink'ler atlanır, mod korunur). */
function copyTreeAtomic(src, dst) {
  const files = [];
  const walk = (dir, rel) => {
    for (const e of listRealEntries(dir)) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      const target = path.join(dst, relPath);
      const existing = lstatOrNull(target);
      if (existing && existing.isSymbolicLink()) throw machineError('target-unsafe', `refusing to write through a symlink: ${target}`);
      if (e.stat.isDirectory()) {
        if (existing && !existing.isDirectory()) fs.rmSync(target, { force: true });
        fs.mkdirSync(target, { recursive: true });
        walk(e.full, relPath);
        continue;
      }
      if (existing && existing.isDirectory()) removeTree(target);
      writeFileAtomic(target, fs.readFileSync(e.full), { mode: e.stat.mode & 0o777 });
      files.push(relPath);
    }
  };
  walk(src, '');
  return files;
}

function copySkillInto(action, { resolved, backupDir }) {
  const { name } = action;
  if (!isSafeSkillName(name)) throw machineError('invalid-name', `unsafe skill name: ${name}`);
  const from = typeof action.from === 'string' ? action.from : path.join(action.sourceDir || '', 'skills', name);
  const srcSt = lstatOrNull(from);
  if (!srcSt || srcSt.isSymbolicLink() || !srcSt.isDirectory()) throw machineError('source-unsafe', `source missing or unsafe: ${from}`);
  const target = path.join(resolved.paths.skillsDir, name);
  if (samePath(from, target)) throw machineError('source-is-target', `source and target are the same directory: ${target}`);
  const dstSt = lstatOrNull(target);
  if (dstSt && (dstSt.isSymbolicLink() || !dstSt.isDirectory())) throw machineError('target-unsafe', `target is a symlink or not a directory: ${target}`);
  let backup = null;
  let created = false;
  if (dstSt) {
    const b = backupTree(target, { backupDir, segments: ['machine', name] });
    if (b.status === 'copied') backup = b.backup;
    else if (b.status !== 'identical') throw machineError('backup-failed', `backup failed (${b.status}) for ${target}`);
    pruneStale(from, target);
  } else {
    created = true;
  }
  const files = copyTreeAtomic(from, target);
  return { target, backup, created, files };
}

/**
 * Eylemleri uygular: her güncellenen klasör önce yedeklenir; ardından (varsa) hub'ın kalanı getirilir (machine-carry.js:
 * agent/MCP/setup dosyaları + catalog.json girdileri) ve TEK günlük kaydı yazılır.
 * @returns {{ ok: boolean, backupDir: string, applied: Array, failed: Array, journal: object, carried: object, skillsApplied: number }}
 *   applied/failed, skill eylemlerini ve taşınanları (kind: agent|mcp|setup|catalog) birlikte içerir;
 *   carried = { agents, mcp, setups, catalog, applied, failed, skipped } özeti (carrySkipped: uygulama anında atlananlar);
 *   skillsApplied = fan-out (`wisehub sync`) bununla koşar.
 */
function executeMachineSync(syncPlan, { resolved, now = new Date(), carry = null } = {}) {
  const when = validDate(now);
  const home = resolved && resolved.paths && resolved.paths.home;
  const backupDir = (resolved && resolved.paths && typeof resolved.paths.backupDir === 'string' && resolved.paths.backupDir)
    || sync.defaultBackupDir(home, when);
  const entries = [];
  const created = [];
  const applied = [];
  const failed = [];
  let skillsApplied = 0;
  for (const action of (syncPlan && syncPlan.actions) || []) {
    try {
      const r = copySkillInto(action, { resolved, backupDir });
      if (r.backup) entries.push({ original: r.target, backup: r.backup });
      if (r.created) created.push(r.target);
      applied.push({ kind: action.kind, name: action.name, reason: action.reason, target: r.target, backup: r.backup, files: r.files });
      skillsApplied += 1;
    } catch (e) {
      failed.push({ kind: action.kind, name: action.name, reason: action.reason, error: errorMessage(e) });
    }
  }
  const carried = { agents: 0, mcp: 0, setups: 0, catalog: false, applied: 0, failed: 0, skipped: 0 };
  const carrySkipped = [];
  if (carry && carry.fromRepo) {
    const c = machineCarry.applyCarry(carry, { resolved, now: when });
    const summaryKey = { agent: 'agents', mcp: 'mcp', setup: 'setups' };
    for (const a of c.applied) {
      applied.push(a);
      if (a.kind === 'catalog') carried.catalog = true;
      else if (summaryKey[a.kind]) carried[summaryKey[a.kind]] += 1;
    }
    carried.applied = c.applied.length;
    carried.failed = c.failed.length;
    carried.skipped = c.skipped.length;
    carrySkipped.push(...c.skipped);
    failed.push(...c.failed);
    created.push(...c.created);
    entries.push(...c.entries);
  }
  // Yevmiyede yalnız skaler ek alanlar tutulur (appendJournal); geri alma `created` + yedeklerden çalışır.
  const journal = (entries.length || created.length)
    ? appendJournal({ backupDir, command: SYNC_COMMAND, entries, created, now: when, extra: { machine: (syncPlan && syncPlan.target) || null } })
    : { ok: false, error: 'nothing-to-journal' };
  return { ok: failed.length === 0, backupDir, applied, failed, journal, carried, carrySkipped, skillsApplied };
}

// --- komut: sync ---

// --- içerik/durum kaynağı (machine-repo) ---

function gitDetail(r) {
  const text = (r && (r.stderr || r.stdout)) || (r && r.error) || (r && r.status != null ? `exit ${r.status}` : 'git failed');
  return machineRepo.redact(String(text).trim()).slice(0, 400);
}

/**
 * machine komutlarının içerik/durum kaynağı: hubRoot bir git çalışma ağacıysa yerinde hub (fetch=true → çalışma ağacında
 * `git pull --ff-only`; git yerel değişikliklerin üzerine yazmayı zaten reddeder); değilse --repo / config machine.repo
 * yönetilen klonu (fetch=false ve klon yoksa hub'a düşer, klonlamaz); repo yoksa yalnız hub.
 * @returns {{ ok: boolean, mode: 'in-place'|'clone'|'hub', dir: string, gitDir?: string, action?: string|null, repo?: string|null, error?: string, text?: string }}
 */
function resolveMachineSource({ resolved, repo = null, fetch = false, gitImpl = machineRepo.defaultGitImpl } = {}) {
  const hubRoot = resolved && resolved.paths ? resolved.paths.hubRoot : null;
  const hub = machineRepo.resolveHubRepo({ resolved, repo, gitImpl });
  if (!hub.ok) return { ok: true, mode: 'hub', dir: hubRoot, action: null, repo: null, fallback: hub.error };
  if (hub.mode === 'in-place') {
    if (!fetch) return { ok: true, mode: 'in-place', dir: hubRoot, gitDir: hub.dir, action: null, repo: null };
    // Bayt birebir aynı içerik: satır sonu dönüşümü (core.autocrlf) açıksa yerelde kapatılır.
    const byteExact = machineRepo.ensureByteExactCheckout({ dir: hub.dir, apply: true, gitImpl });
    const pull = gitImpl(['-C', hub.dir, 'pull', '--ff-only']);
    if (!pull.ok) {
      return {
        ok: false, mode: 'in-place', dir: hubRoot, gitDir: hub.dir, repo: null, error: 'pull-failed', byteExact: byteExact.action,
        text: t(langOf(resolved), 'machine.pull.failed', { error: 'pull-failed', detail: gitDetail(pull) }),
      };
    }
    const upToDate = /already up to date|up to date/i.test(pull.stdout || '');
    return { ok: true, mode: 'in-place', dir: hubRoot, gitDir: hub.dir, action: upToDate ? 'up-to-date' : 'updated', repo: null, byteExact: byteExact.action };
  }
  const branch = (resolved && resolved.config && resolved.config.machine && resolved.config.machine.branch) || null;
  if (!fetch) {
    const reposDir = resolved.paths.reposDir || path.join(resolved.paths.home || '', '.wise-skill-hub', 'repos');
    if (!isRealDir(path.join(reposDir, machineRepo.repoSlug(hub.repo)))) {
      return { ok: true, mode: 'hub', dir: hubRoot, action: null, repo: hub.repo, fallback: 'clone-missing' };
    }
  }
  const c = machineRepo.ensureRepoClone({ resolved, repo: hub.repo, branch, fetch, gitImpl });
  if (!c.ok) return { ok: false, mode: 'clone', dir: c.dir, repo: hub.repo, error: c.error, text: c.text };
  return { ok: true, mode: 'clone', dir: c.dir, gitDir: c.dir, action: c.action, repo: hub.repo };
}

/** Varsayılan arama dizinleri (çağıran dirs vermedi): yerinde hub / mevcut yönetilen klon / yalnız hub. */
function defaultSourceDirs(resolved) {
  const s = resolveMachineSource({ resolved });
  return s.ok ? [s.dir] : normalizeDirs(null, resolved.paths.hubRoot);
}

/** sourceDir/dirs verilmişse olduğu gibi; verilmemişse resolveMachineSource. compare/sync/pull aynı kaynaktan okur. */
function resolveSourceArgs(resolved, { dirs = null, sourceDir = null, repo = null, fetch = false, gitImpl } = {}) {
  const givenSrc = typeof sourceDir === 'string' && sourceDir ? sourceDir : null;
  if (givenSrc || dirs) return { ok: true, src: givenSrc || resolved.paths.hubRoot, searchDirs: normalizeDirs(dirs, givenSrc || resolved.paths.hubRoot) };
  const s = resolveMachineSource({ resolved, repo, fetch, gitImpl });
  if (!s.ok) return { ok: false, error: s.error, text: s.text };
  return { ok: true, src: s.dir, searchDirs: uniquePaths([s.dir]), source: s };
}

// --- komut: sync ---

/** Taşıma planının insan satırları (yalnız doluysa): başlık + eylemler + atlananlar + catalog.json satırı. */
function carryLines(ctx, carry) {
  const { T } = ctx;
  if (!carry || !carry.fromRepo) return [];
  const catalog = carry.catalog || {};
  let catalogLine = null;
  if (catalog.status === 'ok' && (catalog.add.length || catalog.merge.length)) {
    const parts = [];
    if (catalog.add.length) parts.push(T('machine.carry.catalogAdd', { added: catalog.add.length }));
    if (catalog.merge.length) parts.push(T('machine.carry.catalogMerge', { merged: catalog.merge.length }));
    if (catalog.accepted) parts.push(T('machine.carry.catalogAccepted', { accepted: catalog.accepted }));
    catalogLine = `  catalog.json  ${parts.join(', ')}`;
  } else if (catalog.status === 'local-invalid' || catalog.status === 'local-unsafe') {
    catalogLine = T('machine.carry.catalogKept');
  } else if (catalog.status === 'invalid' || catalog.status === 'unsafe') {
    catalogLine = T('machine.carry.catalogInvalid');
  }
  const lines = [];
  if (!carry.actions.length && !carry.skipped.length && !catalogLine) return lines;
  lines.push(T('machine.carry.header'));
  for (const a of carry.actions) {
    lines.push(T('machine.sync.action', { kind: kindLabel(ctx, a.kind), name: a.name, reason: reasonLabel(ctx, a.reason) }));
  }
  for (const s of carry.skipped) {
    lines.push(T('machine.sync.skipped', { name: `${s.type}/${s.name}`, reason: reasonLabel(ctx, s.reason) }));
  }
  if (catalogLine) lines.push(catalogLine);
  return lines;
}

function carryCount(carry, kind) {
  return carry && Array.isArray(carry.actions) ? carry.actions.filter((a) => a.kind === kind).length : 0;
}

/**
 * Önizleme varsayılan; --apply kur/güncelle uygular, tek günlük kaydı yazar, sonra syncImpl({ resolved, log }) çalıştırır.
 * Gelen skill'ler (ve 1.24'ten itibaren getirilecek agent/MCP/setup dosyaları) önce güvenlik kapısından geçer: high bulgusu
 * --allow-insecure yoksa o öğeyi `blocked-security` gerekçesiyle atlar (apply: çıkış 1); medium/low uyarı olarak yazılır.
 * Kaynak bir repo ise --apply hub'ın kalanını da getirir (machine-carry.js): bende olmayan agent/MCP/setup dosyaları ve
 * depodaki catalog.json girdileri. Eksik env adları raporun parçasıdır.
 * @returns {Promise<number>}
 */
async function cmdMachineSync({
  resolved, target = null, dirs = null, sourceDir = null, force = false, apply = false, json = false,
  log = console.log, err = console.error, syncImpl = null, now = new Date(),
  exclude = null, allowInsecure = false, env = process.env, printExtras = true,
} = {}) {
  const ctx = makeCtx(langOf(resolved), resolved && resolved.paths && resolved.paths.home);
  const { T } = ctx;
  try {
    if (target === ALL_TARGET) {
      err(T('machine.sync.allRefused'));
      return 1;
    }
    const source = resolveSourceArgs(resolved, { dirs, sourceDir });
    if (!source.ok) return fail(ctx, machineError(source.error, source.text), { json, log, errLog: err });
    const { src, searchDirs } = source;
    const { states } = listMachineStates({ dirs: searchDirs });
    const { targets, unknown } = selectTargets({ target, states, localSlug: localMachineSlug(resolved) });
    if (unknown) {
      err(T('machine.common.unknownTarget', { target: unknown }));
      return 1;
    }
    const other = targets[0] || null;
    if (!other) {
      if (json) log(JSON.stringify({ ok: true, applied: false, actions: [], skipped: [], reason: 'no-target' }, null, 2));
      else log(T('machine.common.noTarget', { dirs: searchDirs.join(', ') }));
      return 0;
    }
    const plan = attachExtras(
      planMachineCompare({ resolved, other, dirs: searchDirs, sourceDir: src, now, exclude }),
      { resolved, env, allowInsecure, includeConflicts: force, includeOthers: true },
    );
    const blockedNames = plan.security.blocked.map((b) => b.name);
    const syncPlan = planMachineSync(plan, { resolved, sourceDir: src, force, exclude: blockedNames });
    // Hub'ın kalanı (1.24): "yalnız karşıdaki makinede" olan agent/MCP/setup dosyaları + repodaki catalog.json girdileri.
    const carry = machineCarry.planCarry({
      resolved, plan, sourceDir: syncPlan.sourceDir, blocked: blockedNames, skillNames: syncPlan.actions.map((a) => a.name),
    });
    const base = {
      ok: true,
      applied: !!apply,
      target: { name: other.name, slug: other.slug },
      sourceDir: syncPlan.sourceDir,
      actions: syncPlan.actions,
      skipped: syncPlan.skipped,
      carry,
      excluded: plan.excluded,
      missingEnv: plan.missingEnv,
      missingEnvFrom: plan.missingEnvFrom,
      security: plan.security,
    };
    if (json && !apply) {
      log(JSON.stringify(base, null, 2));
      return 0;
    }
    if (!json) {
      log(T('machine.sync.header', { name: other.name, slug: other.slug }));
      for (const a of syncPlan.actions) log(T('machine.sync.action', { kind: kindLabel(ctx, a.kind), name: a.name, reason: reasonLabel(ctx, a.reason) }));
      for (const s of syncPlan.skipped) log(T('machine.sync.skipped', { name: s.name, reason: reasonLabel(ctx, s.reason) }));
      if (!syncPlan.actions.length && !syncPlan.skipped.length) log(T('machine.sync.nothing'));
      for (const line of machineExtras.securityLines(ctx, { blocked: [], warnings: plan.security.warnings })) log(line);
      if (plan.security.scanned && !plan.security.blocked.length && !plan.security.warnings.length) {
        log(T('machine.extras.scanned', { count: plan.security.scanned }));
      }
      for (const line of carryLines(ctx, carry)) log(line);
      if (printExtras) {
        for (const line of renderSectionsText(machineExtras.extrasSections(ctx, plan, { withSecurity: false }))) log(line);
      }
      if (!apply) log(T('machine.sync.preview', { target: other.name }));
    }
    if (!apply) return 0;

    const result = executeMachineSync(syncPlan, { resolved, now, carry });
    if (json) {
      log(JSON.stringify({
        ...base,
        ok: result.ok && blockedNames.length === 0,
        results: { applied: result.applied, failed: result.failed, journal: result.journal, backupDir: result.backupDir, carried: result.carried },
      }, null, 2));
    } else {
      const isSkillKind = (kind) => kind === 'install' || kind === 'update';
      for (const d of result.applied) {
        log(T('machine.sync.done', {
          kind: kindLabel(ctx, d.kind),
          name: d.name,
          reason: isSkillKind(d.kind) ? reasonLabel(ctx, d.reason) : reasonLabel(ctx, 'from-repository'),
          result: d.backup ? T('machine.sync.result.updated', { backup: d.backup }) : T('machine.sync.result.created'),
        }));
      }
      for (const f of result.failed) log(T('machine.sync.failed', { name: f.name, error: f.error }));
      for (const s of result.carrySkipped) log(T('machine.sync.skipped', { name: `${s.type}/${s.name}`, reason: reasonLabel(ctx, s.reason) }));
      log(T('machine.sync.applied', { applied: result.applied.length, failed: result.failed.length, skipped: syncPlan.skipped.length + result.carrySkipped.length, backupDir: result.backupDir }));
      if (result.carried.agents || result.carried.mcp || result.carried.setups) log(T('machine.sync.setupHint'));
      if (blockedNames.length) err(T('machine.sync.blockedSummary', { count: blockedNames.length }));
    }

    let code = 0;
    if (result.skillsApplied) {
      const impl = typeof syncImpl === 'function' ? syncImpl : (opts) => sync.cmdSync(opts);
      try {
        if (!json) log(T('machine.sync.follow'));
        code = await impl({ resolved, log: json ? () => {} : log });
      } catch (e) {
        code = 1;
        if (json) log(JSON.stringify({ ok: false, error: 'sync-failed', detail: errorMessage(e) }, null, 2));
        else err(T('machine.sync.followFailed', { code: 1 }));
      }
      if (code !== 0 && !json) err(T('machine.sync.followFailed', { code }));
    }
    return (result.failed.length || blockedNames.length) ? 1 : (typeof code === 'number' ? code : 0);
  } catch (e) {
    return fail(ctx, e, { json, log, errLog: err });
  }
}

// --- komut: pull (tüketici tarafı) ---

/**
 * machine pull: hub deposunu günceller (git-backed hub → çalışma ağacında `git pull --ff-only`; değilse --repo /
 * config machine.repo yönetilen klonu), repodaki durum dosyalarına göre karşılaştırır, eksik env + güvenlik
 * bulgularını listeler; --apply ile (güvenlik kapısından sonra) machine sync çalıştırır. Önizleme varsayılan.
 * machine sync hiçbir şey kopyalamadıysa (yerinde mod: içeriği zaten git getirdi) hub → harness `wisehub sync`
 * burada çalışır; kopyaladıysa onun içinde zaten çalışmıştır. Yönetilen klon modunda machine sync --apply (1.24)
 * hub'ın kalanını da getirir: bende olmayan agent/MCP/setup dosyaları ve depodaki catalog.json girdileri.
 * @returns {Promise<number>}
 */
async function cmdMachinePull({
  resolved, repo = null, target = null, allowInsecure = false, apply = false, json = false,
  log = console.log, err = console.error, now = new Date(), gitImpl = machineRepo.defaultGitImpl,
  syncImpl = null, env = process.env,
} = {}) {
  const ctx = makeCtx(langOf(resolved), resolved && resolved.paths && resolved.paths.home);
  const { T } = ctx;
  const fail = (code, text, extra = {}) => {
    if (text) err(text);
    if (json) log(JSON.stringify({ ok: false, applied: !!apply, error: code, ...extra }, null, 2));
    return 1;
  };
  try {
    if (target === ALL_TARGET) {
      err(T('machine.pull.allRefused'));
      return 1;
    }
    const source = resolveMachineSource({ resolved, repo, fetch: true, gitImpl });
    if (!source.ok) return fail(source.error, source.text, { mode: source.mode, dir: source.dir });
    const repoDir = source.dir;
    const view = {
      mode: source.mode,
      dir: source.gitDir || repoDir,
      repoDir,
      action: source.action || null,
      repo: source.repo ? machineRepo.redact(source.repo) : null,
    };
    if (!json) {
      log(T('machine.pull.repoLine', {
        mode: T(`machine.pull.mode.${source.mode}`),
        dir: displayPath(view.dir, ctx.home),
        action: T(`machine.pull.action.${view.action || (source.mode === 'hub' ? 'none' : 'up-to-date')}`),
      }));
    }
    const dirs = uniquePaths([repoDir]);
    const { states, warnings } = listMachineStates({ dirs });
    const { targets, unknown } = selectTargets({ target, states, localSlug: localMachineSlug(resolved) });
    if (unknown) return fail('unknown-target', T('machine.common.unknownTarget', { target: unknown }), view);
    const other = targets[0] || null;
    if (!other) {
      if (json) log(JSON.stringify({ ok: true, applied: !!apply, ...view, dirs, target: null, comparison: null, sync: null, fanout: null }, null, 2));
      else log(T('machine.common.noTarget', { dirs: dirs.join(', ') }));
      return 0;
    }
    const plan = attachExtras(
      planMachineCompare({ resolved, other, dirs, sourceDir: repoDir, now }),
      { resolved, env, allowInsecure, includeOthers: true },
    );
    if (!json) printCompareReport(ctx, plan, { log, carried: true });
    for (const w of warnings) {
      if (!json) log(T('machine.common.invalidState', { file: w.file, error: w.error }));
    }
    // --apply'in depodan getireceği diğer içerik (önizlemede de gösterilir; machine sync aynı planı yeniden hesaplar).
    const blockedSet = new Set(plan.security.blocked.map((b) => b.name));
    const planned = planMachineSync(plan, { resolved, sourceDir: repoDir, force: false, exclude: blockedSet });
    const carry = machineCarry.planCarry({
      resolved, plan, sourceDir: repoDir, blocked: [...blockedSet], skillNames: planned.actions.map((a) => a.name),
    });
    if (!apply) {
      if (json) {
        log(JSON.stringify({
          ok: true, applied: false, ...view, dirs, target: { name: other.name, slug: other.slug }, comparison: plan, carry, sync: null, fanout: null,
        }, null, 2));
      } else {
        // "`--apply` also brings 1 agent(s) and 1 MCP server(s) from the repository." — yalnız sıfır olmayan gruplar.
        const counts = {
          agents: carryCount(carry, 'agent'),
          mcp: carryCount(carry, 'mcp'),
          setups: carryCount(carry, 'setup'),
          catalog: carry.catalog && carry.catalog.status === 'ok' ? carry.catalog.add.length + carry.catalog.merge.length : 0,
        };
        const parts = [];
        for (const [key, msg] of [['agents', 'machine.pull.carry.agents'], ['mcp', 'machine.pull.carry.mcp'], ['setups', 'machine.pull.carry.setups'], ['catalog', 'machine.pull.carry.catalog']]) {
          if (counts[key]) parts.push(T(msg, { count: counts[key] }));
        }
        if (parts.length) {
          const items = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ${T('machine.common.and')} ${parts[parts.length - 1]}` : parts[0];
          log(T('machine.pull.carry', { items }));
        }
        log(T('machine.pull.preview', { target: other.name }));
      }
      return 0;
    }

    // --- apply: machine sync (JSON modunda çıktısı toplanıp `sync` alanına gömülür; insan modunda olduğu gibi akar) ---
    const chunks = [];
    const sink = json ? (line) => chunks.push(String(line)) : log;
    const errSink = json ? sink : err;
    const syncCode = await cmdMachineSync({
      resolved, target, dirs, sourceDir: repoDir, apply: true, json, allowInsecure, env, syncImpl, now,
      log: sink, err: errSink, printExtras: false,
    });
    let syncResult = null;
    if (json && chunks.length) {
      try {
        syncResult = JSON.parse(chunks.join('\n'));
      } catch {
        syncResult = { ok: false, error: 'invalid-json', detail: chunks.join('\n').slice(0, 400) };
      }
    }
    // machine sync bir şey kopyalayacak mı? (kopyalarsa fan-out onun içinde çalışır; kopyalamazsa burada çalışır)
    const willCopy = planned.actions.length > 0;
    let fanout = null;
    if (syncCode === 0 && !willCopy) {
      const impl = typeof syncImpl === 'function' ? syncImpl : (opts) => sync.cmdSync(opts);
      if (!json) log(T('machine.pull.follow'));
      try {
        const code = await impl({ resolved, log: json ? () => {} : log });
        fanout = { ok: code === undefined || code === 0, code: typeof code === 'number' ? code : 0 };
      } catch (e) {
        fanout = { ok: false, code: 1, error: errorMessage(e) };
      }
      if (!fanout.ok && !json) err(T('machine.pull.followFailed', { code: fanout.code }));
    }
    const code = syncCode === 0 && fanout && !fanout.ok ? 1 : syncCode;
    if (json) {
      log(JSON.stringify({
        ok: code === 0, applied: true, ...view, dirs, target: { name: other.name, slug: other.slug },
        comparison: plan, carry, sync: syncResult, fanout,
      }, null, 2));
    }
    return code;
  } catch (e) {
    return fail('sync-failed', errorMessage(e), {});
  }
}

module.exports = {
  MACHINE_STATE_VERSION,
  MACHINES_DIR,
  SLUG_MAX,
  OS_NOTE_CODES,
  SKILL_KINDS,
  slugifyMachineName,
  collectMachineState,
  writeMachineState,
  listMachineStates,
  readLocalIdentity,
  localMachineName,
  localMachineSlug,
  planMachineCompare,
  attachExtras,
  buildSections,
  displayPath,
  renderCompareMd,
  planMachineSync,
  executeMachineSync,
  resolveMachineSource,
  cmdMachineSave,
  cmdMachineList,
  cmdMachineCompare,
  cmdMachineSync,
  cmdMachinePull,
};
