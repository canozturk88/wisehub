'use strict';
// wisehub — güvenli koleksiyon güncelleme: GitHub tag arşivinden skill dosyalarını
// önizleme → yedek → günlük → atomik yazma akışıyla günceller; hata olursa skill'i yedekten geri alır.
// Ek komutlar: --all, --add-new, --restore, collection add. SHA pin: collection-pins.json.
// Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { resolveConfig } = require('./config.js');
const { loadCatalogMetadata, validateCatalogMetadata, MAX_CATALOG_BYTES } = require('./catalog-meta.js');
const { isValidName } = require('./setups.js');
const { t } = require('./messages.js');
const {
  writeFileAtomic, writeJsonAtomic, backupTree, backupFile, appendJournal, readJournal, undoEntry,
} = require('./safe-write.js');
const {
  collectGitHubCatalogSources, detectCatalogLocalVersion, fetchLatestGitHubRelease,
  versionCompareValue, compareReleaseVersions, checkCatalogUpstream, resolveTagSha, githubToken,
  extractFrontmatterDescription, repoFromUrl,
} = require('./updates.js');

const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_ARCHIVE_UNCOMPRESSED = 120 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ARCHIVE_TIMEOUT_MS = 30000;
const TAG_SHA_TIMEOUT_MS = 8000;
const PINS_MAX_BYTES = 256 * 1024;
const JOURNAL_COMMAND = 'collection update';
const JOURNAL_COMMAND_ADD = 'collection add';
const PINS_FILE_NAME = 'collection-pins.json';
// `**/skills/<name>/SKILL.md`: skill dizini bir `skills/` klasörünün doğrudan çocuğu olmalı.
const DIRECT_SKILL_DIR_RE = /(^|\/)skills\/[^/]+$/;
// Windows aygıt adları (uzantılı/uzantısız): con.txt, NUL, com1 …
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const NAME_SIMILARITY_MIN = 0.6;
const DESCRIPTION_SIMILARITY_MIN = 0.4;
const MAX_SUGGESTIONS = 3;
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'from', 'as', 'at', 'is', 'are', 'be',
  'this', 'that', 'it', 'its', 'into', 'via', 'when', 'which', 'use', 'using', 'used', 'skill', 'skills', 'agent', 'agents',
  've', 'ile', 'için', 'bir', 'bu', 'da', 'de', 'dan', 'tan', 'olarak', 'her', 'en', 'daha', 'gibi', 'olan', 'olur', 'veya',
]);

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function langOf(resolved) {
  return resolved && resolved.config && resolved.config.lang === 'tr' ? 'tr' : 'en';
}

function unsafeError(code, target) {
  const err = new Error(`${code}: ${target || ''}`.trim());
  err.code = 'EUNSAFE';
  err.reason = code;
  return err;
}

function errorCode(err, fallback = 'write-failed') {
  return (err && (err.reason || err.code)) || fallback;
}

/**
 * Arşiv yolu güvenlik denetimi (platform bağımsız, Windows kurallarıyla):
 *  - `/` ile başlayan, `\\`, NUL veya kontrol karakteri içeren yollar reddedilir
 *  - `:` içeren yollar reddedilir (sürücü harfi `C:/evil.md`, NTFS alternatif veri akışı `SKILL.md:hidden-stream`)
 *  - `.` / `..` / boş segmentler, sonu `.` veya boşlukla biten segmentler (Windows kırpması) reddedilir
 *  - Windows aygıt adları (con, prn, aux, nul, com1-9, lpt1-9; uzantılı veya uzantısız) reddedilir
 */
function isSafeRelativePath(rel) {
  if (typeof rel !== 'string' || !rel) return false;
  if (rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  if (rel.includes(':')) return false;
  if (/[\x01-\x1f\x7f]/.test(rel)) return false;
  const parts = rel.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !WINDOWS_RESERVED_RE.test(part));
}

function collectionSlug(group) {
  const raw = `${group.owner || ''}-${group.repo || ''}`.toLowerCase();
  return raw.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'collection';
}

async function readResponseLimited(res, maxBytes) {
  const header = res && res.headers && typeof res.headers.get === 'function'
    ? res.headers.get('content-length')
    : null;
  if (header && Number(header) > maxBytes) {
    const err = new Error('archive-too-large');
    err.code = 'archive-too-large';
    throw err;
  }
  if (res && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          const err = new Error('archive-too-large');
          err.code = 'archive-too-large';
          throw err;
        }
        chunks.push(buf);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks, total);
  }
  if (res && typeof res.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      const err = new Error('archive-too-large');
      err.code = 'archive-too-large';
      throw err;
    }
    return buf;
  }
  throw new Error('invalid-archive');
}

async function fetchCollectionArchive({
  owner, repo, tag, fetchImpl = fetch,
  maxBytes = MAX_ARCHIVE_BYTES, timeoutMs = ARCHIVE_TIMEOUT_MS,
} = {}) {
  const refPath = String(tag || '').split('/').map(encodeURIComponent).join('/');
  const url = `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/refs/tags/${refPath}`;
  let signal;
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(timeoutMs);
    }
  } catch {
    signal = undefined;
  }
  const opts = {
    headers: {
      Accept: 'application/gzip, application/octet-stream;q=0.9, */*;q=0.8',
      'User-Agent': 'wisehub',
    },
  };
  if (signal) opts.signal = signal;
  try {
    const res = await fetchImpl(url, opts);
    if (res && res.status === 404) return { ok: false, error: 'archive-not-found', url };
    if (!res || !res.ok) return { ok: false, error: `HTTP ${res ? res.status : '?'}`, url };
    const buffer = await readResponseLimited(res, maxBytes);
    return { ok: true, url, bytes: buffer.length, buffer };
  } catch (err) {
    if (err && err.code === 'archive-too-large') return { ok: false, error: 'archive-too-large', url };
    if (err && err.message === 'invalid-archive') return { ok: false, error: 'invalid-archive', url };
    return { ok: false, error: 'network-error', url };
  }
}

function parseOctalField(buf) {
  const text = buf.toString('ascii').replace(/\0.*$/, '').replace(/^[ \t]+|[ \t]+$/g, '');
  if (!text) return 0;
  if (/^[0-7]+$/.test(text)) return parseInt(text, 8);
  return 0;
}

function readCString(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const zero = slice.indexOf(0);
  return (zero === -1 ? slice : slice.subarray(0, zero)).toString('utf8');
}

function parsePaxRecords(data) {
  const out = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = parseInt(data.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) break;
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return out;
}

function parseTarGz(gzBuffer, { maxUncompressed = MAX_ARCHIVE_UNCOMPRESSED, maxFileBytes = MAX_FILE_BYTES } = {}) {
  let tar;
  try {
    tar = zlib.gunzipSync(gzBuffer, { maxOutputLength: maxUncompressed });
  } catch (err) {
    const code = err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err.code === 'ERR_OUT_OF_RANGE')
      ? 'archive-too-large'
      : 'invalid-archive';
    const wrapped = new Error(code);
    wrapped.code = code;
    throw wrapped;
  }
  const entries = [];
  let offset = 0;
  let pendingLongName = null;
  let pendingPax = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) { allZero = false; break; }
    }
    if (allZero) break;
    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const size = parseOctalField(header.subarray(124, 136));
    const mode = parseOctalField(header.subarray(100, 108));
    const typeByte = header[156];
    const type = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw Object.assign(new Error('invalid-archive'), { code: 'invalid-archive' });
    const data = tar.subarray(dataStart, dataEnd);
    if (type === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0+$/, '');
    } else if (type === 'x') {
      pendingPax = parsePaxRecords(data);
    } else if (type !== 'g') {
      const paxPath = pendingPax && typeof pendingPax.path === 'string' ? pendingPax.path : null;
      const fullName = paxPath || pendingLongName || (prefix ? `${prefix}/${name}` : name);
      const raw = String(fullName || '').replace(/^\.\//, '');
      const slash = raw.indexOf('/');
      const rel = slash === -1 ? '' : raw.slice(slash + 1);
      if ((type === '0' || type === '7') && rel && isSafeRelativePath(rel) && size <= maxFileBytes) {
        entries.push({ path: rel, mode, size, data });
      }
      pendingLongName = null;
      pendingPax = null;
    }
    offset = dataEnd + ((512 - (size % 512)) % 512);
  }
  return entries;
}

function indexArchiveSkills(entries) {
  const dirs = new Map();
  for (const entry of entries) {
    if (!entry.path.endsWith('/SKILL.md')) continue;
    const dir = entry.path.slice(0, -'/SKILL.md'.length);
    const base = dir.slice(dir.lastIndexOf('/') + 1);
    if (!base) continue;
    if (!dirs.has(base)) dirs.set(base, []);
    dirs.get(base).push(dir);
  }
  return { entries, dirs };
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Aynı adlı adaylar arasından en iyi skill dizinini seçer (skills/<name> tercih; evals/tests cezalı). */
function chooseArchiveSkillDir(index, skillName, { predicate = null } = {}) {
  const candidates = (index.dirs.get(skillName) || []).filter((dir) => !predicate || predicate(dir));
  if (!candidates.length) return null;
  const escaped = escapeRegex(skillName);
  const exact = new RegExp(`(^|/)skills/${escaped}$`);
  const nested = new RegExp(`(^|/)skills/[^/]+/${escaped}$`);
  const score = (dir) => {
    let value = 0;
    if (dir === `skills/${skillName}`) value += 1000;
    else if (exact.test(dir)) value += 800;
    else if (nested.test(dir)) value += 500;
    if (/(^|\/)(evals?|fixtures?|tests?)\//.test(dir)) value -= 300;
    return value - dir.split('/').length;
  };
  return candidates.slice().sort((a, b) => score(b) - score(a) || a.localeCompare(b))[0];
}

function skillFilesFromArchive(index, dir) {
  const prefix = `${dir}/`;
  const files = new Map();
  for (const entry of index.entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const rel = entry.path.slice(prefix.length);
    if (!isSafeRelativePath(rel)) continue;
    files.set(rel, entry);
  }
  return files;
}

function readSkillMarkdown(skillDir) {
  const file = path.join(skillDir, 'SKILL.md');
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function scanLocalSkill(skillDir) {
  const st = lstatOrNull(skillDir);
  if (!st) return { ok: false, error: 'missing-skill-dir' };
  if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, error: 'unsafe-skill-dir' };
  const files = new Map();
  const walk = (dir, prefix) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const est = lstatOrNull(full);
      if (!est || est.isSymbolicLink()) continue;
      if (est.isDirectory()) {
        walk(full, rel);
      } else if (est.isFile()) {
        if (est.size > MAX_FILE_BYTES) continue;
        let data;
        try { data = fs.readFileSync(full); } catch { continue; }
        files.set(rel, { file: full, data, mode: est.mode });
      }
    }
  };
  walk(skillDir, '');
  return { ok: true, files };
}

function resolveCollectionGroup({ resolved, query }) {
  const metadata = loadCatalogMetadata({ resolved });
  if (!metadata || metadata.status !== 'ok') {
    return { ok: false, error: 'catalog-unavailable' };
  }
  const groups = collectGitHubCatalogSources(metadata.items);
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!needle) return { ok: false, error: 'collection-required' };
  const matches = groups.filter((group) => {
    const candidates = [
      group.name,
      group.collection,
      `${group.owner}/${group.repo}`,
      group.source,
    ].filter((v) => typeof v === 'string' && v);
    return candidates.some((value) => value.trim().toLowerCase() === needle);
  });
  if (matches.length === 0) return { ok: false, error: 'collection-not-found' };
  if (matches.length > 1) return { ok: false, error: 'collection-ambiguous' };
  return { ok: true, group: matches[0], metadata };
}

function validateWriteTarget(skillDir, rel) {
  const parts = rel.split('/');
  let current = skillDir;
  for (let i = 0; i < parts.length - 1; i++) {
    current = path.join(current, parts[i]);
    const st = lstatOrNull(current);
    if (!st) break;
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  const target = path.join(skillDir, ...parts);
  const targetStat = lstatOrNull(target);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) return false;
  return true;
}

/** Üst dizinleri oluşturur; symlink/normal olmayan dizin görürse reddeder. Oluşturulan dizinleri döndürür. */
function ensureSafeParentDirs(skillDir, rel) {
  const parts = rel.split('/').slice(0, -1);
  let current = skillDir;
  const created = [];
  for (const part of parts) {
    current = path.join(current, part);
    const st = lstatOrNull(current);
    if (!st) {
      fs.mkdirSync(current);
      created.push(current);
    } else if (st.isSymbolicLink() || !st.isDirectory()) {
      throw unsafeError('unsafe-target', current);
    }
  }
  return created;
}

/** Yeni skill dizini: hub skills/ kökü gerçek bir dizin olmalı; skill dizini önceden var olmamalı. */
function ensureNewSkillDir(skillDir) {
  const parent = path.dirname(skillDir);
  let pst = lstatOrNull(parent);
  if (!pst) {
    fs.mkdirSync(parent, { recursive: true });
    pst = lstatOrNull(parent);
  }
  if (!pst || pst.isSymbolicLink() || !pst.isDirectory()) throw unsafeError('unsafe-skill-dir', parent);
  if (lstatOrNull(skillDir)) throw unsafeError('unsafe-skill-dir', skillDir);
  fs.mkdirSync(skillDir);
}

function archiveMode(mode) {
  return process.platform !== 'win32' && Number.isInteger(mode) && mode > 0 ? mode & 0o777 : undefined;
}

// --- Eskime / yeniden adlanma önerisi (F03) ---

function normalizeSkillName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function ratio(a, b) {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

/** Normalize edilmiş ad benzerliği (ayrıca boşluksuz biçim karşılaştırılır): 0..1. */
function nameSimilarity(a, b) {
  const na = normalizeSkillName(a);
  const nb = normalizeSkillName(b);
  if (!na || !nb) return 0;
  return Math.max(ratio(na, nb), ratio(na.replace(/ /g, ''), nb.replace(/ /g, '')));
}

function tokenize(text) {
  const words = String(text || '').toLowerCase().match(/[a-z0-9çğıöşüâîû]+/g) || [];
  const out = new Set();
  for (const word of words) {
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    out.add(word);
  }
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Arşivde bulunmayan skill için olası yerine geçenleri önerir.
 * Adaylar: (a) yerelde bulunmayan arşiv skill'leri, (b) koleksiyonun diğer skill'leri.
 * (a) normalize ad benzerliği >= 0.6, (b) açıklama token Jaccard >= 0.4.
 */
function suggestReplacements({ skillName, description, candidates }) {
  const out = [];
  const localTokens = tokenize(description);
  for (const candidate of candidates || []) {
    if (!candidate || candidate.name === skillName) continue;
    const byName = nameSimilarity(skillName, candidate.name);
    if (byName >= NAME_SIMILARITY_MIN) {
      out.push({ to: candidate.name, reason: 'name', score: round2(byName) });
      continue;
    }
    const byDescription = jaccard(localTokens, tokenize(candidate.description));
    if (byDescription >= DESCRIPTION_SIMILARITY_MIN) {
      out.push({ to: candidate.name, reason: 'description', score: round2(byDescription) });
    }
  }
  out.sort((a, b) => b.score - a.score || a.to.localeCompare(b.to));
  return out.slice(0, MAX_SUGGESTIONS);
}

function archiveSkillDescription(index, dir) {
  const entry = dir ? skillFilesFromArchive(index, dir).get('SKILL.md') : null;
  return entry ? extractFrontmatterDescription(entry.data.toString('utf8')) : null;
}

// --- Plan ---

function publicPlan(plan) {
  const out = {
    ok: plan.ok,
    collection: plan.collection,
    tag: plan.tag,
    archive: plan.archive,
    latestVersion: plan.latestVersion || null,
    pin: plan.pin || null,
    addNew: !!plan.addNew,
    skills: plan.skills.map((skill) => {
      const item = {
        name: skill.name,
        path: skill.path,
        status: skill.status,
        added: skill.addedFiles || [],
        changed: skill.changedFiles || [],
        unchanged: skill.unchanged,
        localExtra: skill.localExtra,
        reason: skill.reason || null,
        error: skill.error || null,
      };
      if (skill.staleness) item.staleness = skill.staleness;
      if (skill.suggestions && skill.suggestions.length) item.suggestions = skill.suggestions;
      if (skill.rollback) item.rollback = skill.rollback;
      return item;
    }),
    summary: plan.summary,
    applied: false,
    backupDir: null,
    catalog: null,
    journal: null,
    warnings: [],
  };
  if (plan.error) out.error = plan.error;
  return out;
}

function countBy(plans, status) {
  return plans.filter((s) => s.status === status).length;
}

function summarize(skillPlans) {
  return {
    skills: skillPlans.length,
    updated: countBy(skillPlans, 'changed'),
    unchanged: countBy(skillPlans, 'unchanged'),
    new: countBy(skillPlans, 'new'),
    notFound: countBy(skillPlans, 'not-found'),
    skipped: countBy(skillPlans, 'skipped'),
    blocked: countBy(skillPlans, 'blocked'),
    rolledBack: countBy(skillPlans, 'rolled-back'),
    errors: countBy(skillPlans, 'error') + countBy(skillPlans, 'blocked') + countBy(skillPlans, 'rolled-back'),
    added: skillPlans.reduce((n, s) => n + s.addedFiles.length, 0),
    changed: skillPlans.reduce((n, s) => n + s.changedFiles.length, 0),
    filesUnchanged: skillPlans.reduce((n, s) => n + s.unchanged, 0),
    localExtra: skillPlans.reduce((n, s) => n + s.localExtra, 0),
  };
}

function baseSkillPlan(skillName) {
  return {
    name: skillName,
    path: `skills/${skillName}`,
    status: 'skipped',
    addedFiles: [],
    changedFiles: [],
    unchanged: 0,
    localExtra: 0,
    reason: null,
    error: null,
    ops: [],
    archiveDir: null,
  };
}

/** Arşiv dosyalarını yerel dosyalarla karşılaştırır; her op için hedef güvenliği doğrulanır (önizleme = uygulama). */
function planSkillOps(base, { index, archiveDir, localScan, skillDir }) {
  const archiveFiles = skillFilesFromArchive(index, archiveDir);
  if (archiveFiles.size === 0) {
    base.status = 'error';
    base.error = 'empty-archive-skill';
    return;
  }
  for (const [rel, archiveEntry] of archiveFiles) {
    const localEntry = localScan && localScan.files ? localScan.files.get(rel) : null;
    if (!localEntry) {
      base.addedFiles.push(rel);
      base.ops.push({ rel, action: 'add', data: archiveEntry.data, mode: archiveEntry.mode });
    } else if (!localEntry.data.equals(archiveEntry.data)) {
      base.changedFiles.push(rel);
      base.ops.push({ rel, action: 'update', data: archiveEntry.data, mode: archiveEntry.mode });
    } else {
      base.unchanged += 1;
    }
  }
  if (localScan && localScan.files) {
    for (const rel of localScan.files.keys()) {
      if (!archiveFiles.has(rel)) base.localExtra += 1;
    }
  }
  base.addedFiles.sort();
  base.changedFiles.sort();
  base.archiveDir = archiveDir;
  if (base.status !== 'new') base.status = base.ops.length > 0 ? 'changed' : 'unchanged';
  // Önizleme/uygulama tutarlılığı: symlink veya normal olmayan hedef şimdiden raporlanır.
  const unsafe = base.ops.filter((op) => !validateWriteTarget(skillDir, op.rel)).map((op) => op.rel);
  if (unsafe.length > 0) {
    base.status = 'blocked';
    base.reason = 'unsafe-target';
    base.error = unsafe[0];
    base.blocked = unsafe;
  }
}

/**
 * @param {object} p
 * @param {boolean} [p.addNew]  yerelde bulunmayan arşiv skill'leri yeni skill dizini olarak eklenir (opt-in)
 */
function buildCollectionUpdatePlan({ resolved, group, local, latest, entries, protectedSet = new Set(), addNew = false }) {
  const index = indexArchiveSkills(entries);
  const skillsDir = resolved.paths.skillsDir;
  const skillPlans = [];
  const localDescriptions = new Map();
  for (const skillName of (group.skills || []).slice().sort()) {
    const base = baseSkillPlan(skillName);
    const skillDir = path.join(skillsDir, skillName);
    if (protectedSet.has(skillName)) {
      base.reason = 'protected';
      skillPlans.push(base);
      continue;
    }
    const archiveDir = chooseArchiveSkillDir(index, skillName);
    if (!archiveDir) {
      base.status = 'not-found';
      base.reason = 'not-in-archive';
      base.staleness = 'not-in-archive';
      const skillMd = readSkillMarkdown(skillDir);
      if (skillMd) localDescriptions.set(skillName, extractFrontmatterDescription(skillMd));
      skillPlans.push(base);
      continue;
    }
    const localScan = scanLocalSkill(skillDir);
    if (!localScan.ok) {
      base.status = 'skipped';
      base.reason = localScan.error;
      skillPlans.push(base);
      continue;
    }
    planSkillOps(base, { index, archiveDir, localScan, skillDir });
    skillPlans.push(base);
  }
  // --add-new: arşivdeki `**/skills/<name>` dizinlerinden yerelde/katalogda olmayanlar.
  if (addNew) {
    const known = new Set(group.skills || []);
    const names = Array.from(index.dirs.keys()).filter((name) => !known.has(name)).sort();
    for (const name of names) {
      const base = baseSkillPlan(name);
      const skillDir = path.join(skillsDir, name);
      if (protectedSet.has(name)) {
        base.reason = 'protected';
        skillPlans.push(base);
        continue;
      }
      if (!isValidName(name)) {
        base.status = 'skipped';
        base.reason = 'invalid-name';
        skillPlans.push(base);
        continue;
      }
      const archiveDir = chooseArchiveSkillDir(index, name, { predicate: (dir) => DIRECT_SKILL_DIR_RE.test(dir) });
      if (!archiveDir) continue;
      if (lstatOrNull(skillDir)) {
        base.status = 'skipped';
        base.reason = 'exists';
        skillPlans.push(base);
        continue;
      }
      base.status = 'new';
      planSkillOps(base, { index, archiveDir, localScan: null, skillDir });
      skillPlans.push(base);
    }
  }
  // Eskime önerileri (F03): arşivde olmayan skill'ler için olası yerine geçenler.
  const notFound = skillPlans.filter((s) => s.status === 'not-found');
  if (notFound.length) {
    const known = new Set(group.skills || []);
    const candidates = [];
    const seen = new Set();
    for (const [name, dirs] of index.dirs) {
      if (known.has(name) || seen.has(name)) continue;
      seen.add(name);
      candidates.push({ name, description: archiveSkillDescription(index, chooseArchiveSkillDir(index, name, { predicate: (d) => DIRECT_SKILL_DIR_RE.test(d) }) || dirs[0]) });
    }
    for (const other of group.skills || []) {
      if (seen.has(other)) continue;
      seen.add(other);
      if (!localDescriptions.has(other)) {
        const skillMd = readSkillMarkdown(path.join(skillsDir, other));
        localDescriptions.set(other, skillMd ? extractFrontmatterDescription(skillMd) : null);
      }
      candidates.push({ name: other, description: localDescriptions.get(other) });
    }
    for (const skill of notFound) {
      skill.suggestions = suggestReplacements({ skillName: skill.name, description: localDescriptions.get(skill.name) || null, candidates });
    }
  }
  const summary = summarize(skillPlans);
  return {
    ok: summary.errors === 0 && (summary.updated + summary.unchanged + summary.new) > 0,
    collection: {
      name: group.name,
      collection: group.collection,
      source: group.source,
      repo: `${group.owner}/${group.repo}`,
      localVersion: local ? local.version : null,
      localVersionSource: local ? local.file : null,
    },
    tag: latest.tag,
    archive: { bytes: null },
    skills: skillPlans,
    summary,
    addNew: !!addNew,
  };
}

// --- Katalog (catalog.json) ---

function catalogFileOf(resolved) {
  return resolved.paths.catalogFile || (resolved.paths.hubRoot ? path.join(resolved.paths.hubRoot, 'catalog.json') : null);
}

function readCatalogForWrite(file) {
  if (!file) return { ok: false, error: 'catalog-unsafe' };
  const st = lstatOrNull(file);
  if (!st) return { ok: false, error: 'catalog-missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'catalog-unsafe' };
  if (st.size > MAX_CATALOG_BYTES) return { ok: false, error: 'catalog-invalid' };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!isPlainObject(data) || !isPlainObject(data.items)) return { ok: false, error: 'catalog-invalid' };
    return { ok: true, file, raw, data };
  } catch {
    return { ok: false, error: 'catalog-invalid' };
  }
}

/**
 * sourceVersion güncellemesi (+ isteğe bağlı yeni draft girdileri) bellekte hazırlanır; yazma ayrı adımdadır.
 * Sonuç: { ok, file, data, changed, create } | { ok: false, error }.
 */
function prepareCatalogUpdate({ resolved, group, skillNames = [], newSkills = [], latestVersion, allowCreate = false }) {
  const file = catalogFileOf(resolved);
  let read = readCatalogForWrite(file);
  let create = false;
  if (!read.ok && read.error === 'catalog-missing' && allowCreate) {
    read = { ok: true, file, raw: null, data: { version: 1, items: {} } };
    create = true;
  }
  if (!read.ok) return { ok: false, error: read.error === 'catalog-missing' ? 'catalog-unsafe' : read.error };
  const data = read.data;
  let changed = false;
  for (const name of skillNames) {
    const entry = data.items[`skills/${name}`];
    if (!isPlainObject(entry)) continue;
    if (entry.sourceVersion !== latestVersion) {
      entry.sourceVersion = latestVersion;
      changed = true;
    }
  }
  for (const name of newSkills) {
    const key = `skills/${name}`;
    if (!isValidName(name) || data.items[key]) continue;
    data.items[key] = { source: group.source, collection: group.name, sourceVersion: latestVersion, status: 'draft' };
    changed = true;
  }
  if (changed) {
    const validated = validateCatalogMetadata(data);
    if (!validated.ok) return { ok: false, error: 'catalog-invalid', detail: validated.error };
  }
  return { ok: true, file, data, changed, create };
}

// --- Uygulama: yedek → günlük → atomik yazma → geri alma ---

/** Yazılan dosyaları yedekten geri yükler (yeni dosyaları kaldırır); yeni dizinler tamamen silinir. */
function rollbackSkill({ skillDir, backup, written, createdDirs, isNew }) {
  const failed = [];
  if (isNew) {
    try {
      const st = lstatOrNull(skillDir);
      if (st && !st.isSymbolicLink() && st.isDirectory()) fs.rmSync(skillDir, { recursive: true, force: true });
    } catch {
      failed.push(skillDir);
    }
    return { ok: failed.length === 0, failed };
  }
  for (const item of written.slice().reverse()) {
    try {
      const st = lstatOrNull(item.target);
      if (st && (st.isSymbolicLink() || !st.isFile())) {
        failed.push(item.rel);
        continue;
      }
      if (item.existed) {
        const source = path.join(backup, ...item.rel.split('/'));
        const sourceStat = lstatOrNull(source);
        if (!sourceStat || sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
          failed.push(item.rel);
          continue;
        }
        writeFileAtomic(item.target, fs.readFileSync(source));
        if (process.platform !== 'win32') {
          try { fs.chmodSync(item.target, sourceStat.mode & 0o777); } catch { /* mod korunamadıysa içerik yeter */ }
        }
      } else if (st) {
        fs.rmSync(item.target, { force: true });
      }
    } catch {
      failed.push(item.rel);
    }
  }
  for (const dir of createdDirs.slice().reverse()) {
    try { fs.rmdirSync(dir); } catch { /* boş değil veya zaten yok */ }
  }
  return { ok: failed.length === 0, failed };
}

function finishAppliedPlan({ plan, catalog, backupDir, journal, writtenCount }) {
  const summary = summarize(plan.skills);
  plan.summary = summary;
  const out = publicPlan(plan);
  out.applied = true;
  out.backupDir = backupDir;
  out.catalog = catalog;
  out.journal = journal && journal.ok ? { id: journal.id, file: journal.file } : null;
  if (writtenCount === 0 && summary.rolledBack === 0) out.warnings.push('no-file-changes');
  if (!catalog.ok) {
    out.ok = false;
    out.error = catalog.error;
  } else if (summary.errors > 0) {
    out.ok = false;
    out.error = summary.rolledBack > 0 ? 'write-failed' : (summary.blocked > 0 && countBy(plan.skills, 'error') === 0 ? 'unsafe-target' : 'write-failed');
  }
  return out;
}

/**
 * Planı uygular. Sıra: (1) hedefleri yeniden doğrula + yedekle, (2) katalog yedeği, (3) TEK günlük kaydı
 * (yazmadan önce; çökme durumunda `--restore` çalışır), (4) dosya dosya atomik yazma — hata olursa o skill
 * yedekten geri alınır ve `rolled-back` olarak işaretlenir, (5) catalog.json atomik yazma.
 */
function applyCollectionPlan({
  resolved, plan, group, latestVersion, backupDir, command = JOURNAL_COMMAND, extra = {}, writeImpl = writeFileAtomic,
}) {
  const skillsDir = resolved.paths.skillsDir;
  const slug = collectionSlug(group);
  const journalEntries = [];
  const created = [];
  const prepared = [];
  let backupUsed = null;

  if (typeof backupDir !== 'string' || !backupDir) {
    for (const skill of plan.skills) {
      if (skill.ops && skill.ops.length) {
        skill.status = 'error';
        skill.error = 'backup-missing';
      }
    }
    return finishAppliedPlan({ plan, catalog: { ok: false, changed: false, error: 'backup-missing' }, backupDir: null, journal: null, writtenCount: 0 });
  }

  // 1) Güvenlik + yedek (henüz hiçbir şey yazılmadı)
  for (const skill of plan.skills) {
    if (!skill.ops || skill.ops.length === 0) continue;
    const skillDir = path.join(skillsDir, skill.name);
    const isNew = skill.status === 'new';
    const rootStat = lstatOrNull(skillDir);
    if (isNew) {
      if (rootStat) {
        skill.status = 'skipped';
        skill.reason = 'exists';
        skill.error = null;
        continue;
      }
    } else if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      skill.status = 'error';
      skill.error = 'unsafe-skill-dir';
      continue;
    }
    const unsafe = skill.ops.filter((op) => !validateWriteTarget(skillDir, op.rel));
    if (unsafe.length > 0) {
      skill.status = 'blocked';
      skill.reason = 'unsafe-target';
      skill.error = unsafe[0].rel;
      continue;
    }
    let backup = null;
    if (isNew) {
      created.push(skillDir);
    } else {
      const taken = backupTree(skillDir, { backupDir, segments: ['collections', slug, skill.name] });
      if (taken.status !== 'copied' || !taken.backup) {
        skill.status = 'error';
        skill.error = 'backup-failed';
        skill.reason = taken.status || 'unsafe';
        continue;
      }
      backup = taken.backup;
      backupUsed = backupDir;
      journalEntries.push({ original: skillDir, backup });
      for (const op of skill.ops) {
        if (op.action === 'add') created.push(path.join(skillDir, ...op.rel.split('/')));
      }
    }
    prepared.push({ skill, skillDir, isNew, backup });
  }

  // 2) Katalog: değişiklikleri hazırla, yedeği al.
  const appliedNames = prepared.filter((p) => !p.isNew).map((p) => p.skill.name);
  const newNames = prepared.filter((p) => p.isNew).map((p) => p.skill.name);
  const catalogPlan = prepareCatalogUpdate({ resolved, group, skillNames: appliedNames, newSkills: newNames, latestVersion, allowCreate: false });
  let catalogBackup = null;
  if (catalogPlan.ok && catalogPlan.changed) {
    const taken = backupFile(catalogPlan.file, { backupDir, segments: ['catalog.json'] });
    if (taken.status === 'copied' || taken.status === 'identical') {
      catalogBackup = taken.backup;
      backupUsed = backupDir;
      journalEntries.push({ original: catalogPlan.file, backup: taken.backup });
    } else {
      catalogPlan.ok = false;
      catalogPlan.error = taken.status === 'missing' ? 'catalog-unsafe' : 'catalog-backup-failed';
    }
  }
  if (!catalogPlan.ok) {
    for (const p of prepared) {
      p.skill.status = 'error';
      p.skill.error = catalogPlan.error;
    }
    return finishAppliedPlan({ plan, catalog: { ok: false, changed: false, error: catalogPlan.error }, backupDir: backupUsed, journal: null, writtenCount: 0 });
  }

  // 3) Günlük (yazmadan önce): tüm skill yedekleri + katalog yedeği tek kayıtta.
  let journal = null;
  if (journalEntries.length || created.length) {
    journal = appendJournal({
      backupDir,
      command,
      entries: journalEntries,
      created,
      extra: { collection: group.name, tag: plan.latestTag || plan.tag || null, ...extra },
    });
    if (!journal.ok) {
      for (const p of prepared) {
        p.skill.status = 'error';
        p.skill.error = 'journal-failed';
        p.skill.reason = journal.error;
      }
      return finishAppliedPlan({ plan, catalog: { ok: true, changed: false }, backupDir: backupUsed, journal, writtenCount: 0 });
    }
  }

  // 4) Yazma: dosya dosya atomik; hata → o skill yedekten geri alınır.
  for (const p of prepared) {
    const written = [];
    const createdDirs = [];
    try {
      if (p.isNew) ensureNewSkillDir(p.skillDir);
      for (const op of p.skill.ops) {
        const target = path.join(p.skillDir, ...op.rel.split('/'));
        const existed = !!lstatOrNull(target);
        createdDirs.push(...ensureSafeParentDirs(p.skillDir, op.rel));
        writeImpl(target, op.data, { mode: archiveMode(op.mode) });
        written.push({ rel: op.rel, target, existed });
      }
    } catch (err) {
      const rollback = rollbackSkill({ skillDir: p.skillDir, backup: p.backup, written, createdDirs, isNew: p.isNew });
      p.skill.status = 'rolled-back';
      p.skill.error = errorCode(err);
      p.skill.rollback = rollback;
    }
  }

  // 5) catalog.json atomik yazma (yarım dosya tüm öğeleri `approved`'a düşürmez).
  //     Geri alınan skill'ler katalogda bump edilmez: yalnız başarıyla yazılanlar.
  const okNames = prepared.filter((p) => !p.isNew && p.skill.status === 'changed').map((p) => p.skill.name);
  const okNew = prepared.filter((p) => p.isNew && p.skill.status === 'new').map((p) => p.skill.name);
  const unchangedSet = okNames.length === appliedNames.length && okNew.length === newNames.length;
  const finalPlan = unchangedSet
    ? catalogPlan
    : prepareCatalogUpdate({ resolved, group, skillNames: okNames, newSkills: okNew, latestVersion, allowCreate: false });
  let catalog;
  if (!finalPlan.ok) {
    catalog = { ok: false, changed: false, error: finalPlan.error };
  } else if (finalPlan.changed) {
    try {
      writeJsonAtomic(finalPlan.file, finalPlan.data);
      catalog = { ok: true, changed: true, backup: catalogBackup };
    } catch (err) {
      catalog = { ok: false, changed: false, error: 'catalog-write-failed', detail: errorCode(err, 'write-failed'), backup: catalogBackup };
    }
  } else {
    catalog = { ok: true, changed: false };
  }
  const writtenCount = prepared.filter((p) => p.skill.status === 'changed' || p.skill.status === 'new').length;
  return finishAppliedPlan({ plan, catalog, backupDir: backupUsed, journal, writtenCount });
}

// --- SHA pin (F11) ---

function collectionPinsFile(resolved, override) {
  if (typeof override === 'string' && override) return override;
  if (resolved && resolved.paths && typeof resolved.paths.collectionPinsFile === 'string') return resolved.paths.collectionPinsFile;
  const home = resolved && resolved.paths && typeof resolved.paths.home ? resolved.paths.home : '';
  return home ? path.join(home, '.wise-skill-hub', PINS_FILE_NAME) : null;
}

function loadPins(file) {
  if (typeof file !== 'string' || !file) return { ok: false, pins: {}, error: 'missing-file' };
  const st = lstatOrNull(file);
  if (!st) return { ok: true, pins: {} };
  if (st.isSymbolicLink() || !st.isFile() || st.size > PINS_MAX_BYTES) return { ok: false, pins: {}, error: 'unsafe-file' };
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!isPlainObject(data)) return { ok: false, pins: {}, error: 'invalid' };
    return { ok: true, pins: data };
  } catch {
    return { ok: false, pins: {}, error: 'invalid' };
  }
}

function pinRepoKey(group) {
  return `${group.owner}/${group.repo}`.toLowerCase();
}

function existingPin(pins, repoKey) {
  const entry = pins && isPlainObject(pins[repoKey]) ? pins[repoKey] : null;
  if (!entry) return null;
  return {
    tag: typeof entry.tag === 'string' ? entry.tag : null,
    sha: typeof entry.sha === 'string' ? entry.sha.toLowerCase() : null,
    pinnedAt: typeof entry.pinnedAt === 'string' ? entry.pinnedAt : null,
  };
}

/** Tag'in SHA'sını çözer ve mevcut pinle karşılaştırır. status: verified | pinned | moved | error. */
async function resolveCollectionPin({ group, tag, pinsFile, fetchImpl, token = githubToken() }) {
  const loaded = loadPins(pinsFile);
  const existing = existingPin(loaded.pins, pinRepoKey(group));
  const out = {
    status: 'none',
    tag,
    sha: null,
    pinnedTag: existing ? existing.tag : null,
    pinnedSha: existing ? existing.sha : null,
    pinnedAt: existing ? existing.pinnedAt : null,
    error: loaded.ok ? null : `pins-${loaded.error}`,
    recorded: false,
  };
  const resolved = await resolveTagSha({ owner: group.owner, repo: group.repo, tag, fetchImpl, token, timeoutMs: TAG_SHA_TIMEOUT_MS });
  if (!resolved.ok) {
    out.status = 'error';
    out.error = resolved.error;
    return out;
  }
  out.sha = resolved.sha;
  if (existing && existing.sha && existing.tag === tag) {
    // Aynı tag: SHA aynıysa pin tutuyor, değişmişse "tag moved".
    out.status = existing.sha === resolved.sha ? 'pinned' : 'moved';
  } else {
    // Pin yok ya da başka bir tag'e ait: normal yeni release.
    out.status = 'verified';
  }
  return out;
}

function recordPin(pinsFile, group, { tag, sha, now = new Date() }) {
  const loaded = loadPins(pinsFile);
  const pins = loaded.ok ? { ...loaded.pins } : {};
  pins[pinRepoKey(group)] = { tag, sha, pinnedAt: (now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()).toISOString() };
  try {
    writeJsonAtomic(pinsFile, pins);
    return { ok: true, file: pinsFile };
  } catch (err) {
    return { ok: false, error: errorCode(err, 'write-failed') };
  }
}

// --- Planlama ---

async function planCollectionUpdate({
  resolved = resolveConfig(), name, fetchImpl = fetch,
  maxArchiveBytes = MAX_ARCHIVE_BYTES, addNew = false, pinsFile = null, token = githubToken(), now = new Date(),
} = {}) {
  const resolvedGroup = resolveCollectionGroup({ resolved, query: name });
  if (!resolvedGroup.ok) return { ok: false, error: resolvedGroup.error };
  const group = resolvedGroup.group;
  const local = detectCatalogLocalVersion({ resolved, group });
  const latest = await fetchLatestGitHubRelease(group, fetchImpl);
  if (!latest.ok) return { ok: false, error: latest.error || 'network-error', collection: group.name, source: group.source };
  if (latest.noRelease || !latest.tag) {
    return { ok: false, error: 'no-release', collection: group.name, source: group.source };
  }
  const localVersion = local ? local.version : null;
  if (localVersion && compareReleaseVersions(localVersion, latest.tag) > 0) {
    return { ok: false, error: 'local-newer', collection: group.name, source: group.source, localVersion, latestTag: latest.tag };
  }
  const archive = await fetchCollectionArchive({
    owner: group.owner,
    repo: group.repo,
    tag: latest.tag,
    fetchImpl,
    maxBytes: maxArchiveBytes,
  });
  if (!archive.ok) {
    return {
      ok: false,
      error: archive.error,
      collection: group.name,
      source: group.source,
      latestTag: latest.tag,
      archiveUrl: archive.url,
    };
  }
  let entries;
  try {
    entries = parseTarGz(archive.buffer);
  } catch (err) {
    return { ok: false, error: err && err.code ? err.code : 'invalid-archive', collection: group.name, source: group.source };
  }
  const protectedSet = new Set(Array.isArray(resolved.config && resolved.config.protected) ? resolved.config.protected : []);
  const plan = buildCollectionUpdatePlan({ resolved, group, local, latest, entries, protectedSet, addNew });
  plan.archive = { bytes: archive.bytes, files: entries.length };
  plan.latestTag = latest.tag;
  plan.latestVersion = versionCompareValue(latest.tag) || latest.tag;
  plan.publishedAt = latest.publishedAt || null;
  plan.releaseName = latest.releaseName || null;
  plan._group = group;
  plan.pin = await resolveCollectionPin({ group, tag: latest.tag, pinsFile: collectionPinsFile(resolved, pinsFile), fetchImpl, token });
  return plan;
}

// --- Komut çıktıları ---

function summaryExtra(lang, summary) {
  const parts = [];
  if (summary.new > 0) parts.push(t(lang, 'collection.summaryNew', { new: summary.new }));
  if (summary.blocked > 0) parts.push(t(lang, 'collection.summaryBlocked', { blocked: summary.blocked }));
  if (summary.rolledBack > 0) parts.push(t(lang, 'collection.summaryRolledBack', { rolledBack: summary.rolledBack }));
  return parts;
}

function logSkillPlan(lang, log, skill) {
  if (skill.status === 'changed') {
    log(t(lang, 'collection.skillChanged', {
      path: skill.path, added: skill.addedFiles.length, changed: skill.changedFiles.length, unchanged: skill.unchanged,
    }));
  } else if (skill.status === 'unchanged') {
    log(t(lang, 'collection.skillUnchanged', { path: skill.path, unchanged: skill.unchanged, extra: skill.localExtra }));
  } else if (skill.status === 'new') {
    log(t(lang, 'collection.skillNew', { path: skill.path, files: skill.addedFiles.length }));
  } else if (skill.status === 'not-found') {
    log(t(lang, 'collection.skillNotFound', { path: skill.path }));
  } else if (skill.status === 'blocked') {
    log(t(lang, 'collection.skillBlocked', { path: skill.path, target: skill.error || '?' }));
  } else if (skill.status === 'rolled-back') {
    log(t(lang, 'collection.skillRolledBack', { path: skill.path, error: skill.error || 'write-failed' }));
  } else if (skill.status === 'skipped') {
    log(t(lang, 'collection.skillSkipped', { path: skill.path, reason: skill.reason || 'skipped' }));
  } else if (skill.status === 'error') {
    log(t(lang, 'collection.skillFailed', { path: skill.path, error: skill.error || 'error' }));
  }
  for (const suggestion of skill.suggestions || []) {
    log(t(lang, 'collection.skillSuggest', { to: `skills/${suggestion.to}`, reason: suggestion.reason, score: suggestion.score }));
  }
}

function warnPin(lang, errorLog, pin) {
  if (!pin) return;
  if (pin.status === 'moved') {
    errorLog(t(lang, 'collection.pinMoved', {
      tag: pin.tag, repo: pin.repo || '?', pinnedSha: (pin.pinnedSha || '').slice(0, 12), sha: (pin.sha || '').slice(0, 12),
    }));
  } else if (pin.status === 'error') {
    errorLog(t(lang, 'collection.pinError', { repo: pin.repo || '?', error: pin.error || 'error' }));
  }
}

async function cmdCollectionUpdateOne({
  resolved, name, apply, json, fetchImpl, log, errorLog, addNew, acceptMovedTag, pinsFile, token, env, now, writeImpl,
}) {
  const lang = langOf(resolved);
  const plan = await planCollectionUpdate({
    resolved, name, fetchImpl, addNew, pinsFile, token: token === undefined ? githubToken(env) : token, now,
  });
  if (!plan.ok && (!plan.skills || plan.error)) {
    const error = plan.error || 'update-failed';
    if (json) {
      log(JSON.stringify({
        ok: false,
        error,
        collection: plan.collection || null,
        source: plan.source || null,
        localVersion: plan.localVersion || null,
        latestTag: plan.latestTag || null,
      }, null, 2));
    } else {
      errorLog(t(lang, 'collection.error', { name: name || '?', error }));
    }
    return 1;
  }
  const pin = plan.pin ? { ...plan.pin, repo: plan.collection.repo } : null;
  plan.pin = pin;
  warnPin(lang, errorLog, pin);
  if (apply && pin && pin.status === 'moved' && !acceptMovedTag) {
    if (json) {
      log(JSON.stringify({ ok: false, error: 'tag-moved', collection: plan.collection.name, source: plan.collection.source, tag: plan.tag, pin }, null, 2));
    } else {
      errorLog(t(lang, 'collection.error', { name: plan.collection.name, error: 'tag-moved' }));
    }
    return 1;
  }
  if (!apply) {
    const out = publicPlan(plan);
    out.applied = false;
    if (json) {
      log(JSON.stringify(out, null, 2));
    } else {
      log(t(lang, 'collection.header', { name: plan.collection.name, source: plan.collection.source }));
      log(t(lang, 'collection.version', { local: plan.collection.localVersion || 'unknown', latest: plan.latestTag || '?' }));
      const extra = summaryExtra(lang, plan.summary);
      log(`${t(lang, 'collection.summary', plan.summary)}${extra.length ? `; ${extra.join(', ')}` : ''}`);
      for (const skill of plan.skills) logSkillPlan(lang, log, skill);
      log(addNew
        ? t(lang, 'collection.addNewHint', { name: plan.collection.name })
        : t(lang, 'collection.previewHint', { name: plan.collection.name }));
    }
    return plan.ok ? 0 : 1;
  }
  const applied = applyCollectionPlan({
    resolved,
    plan,
    group: plan._group,
    latestVersion: plan.latestVersion,
    backupDir: resolved.paths.backupDir,
    writeImpl,
  });
  applied.pin = pin;
  if (pin && (pin.status === 'verified' || (pin.status === 'moved' && acceptMovedTag))) {
    const recorded = recordPin(collectionPinsFile(resolved, pinsFile), plan._group, { tag: pin.tag, sha: pin.sha, now });
    applied.pin = { ...pin, recorded: recorded.ok, recordError: recorded.ok ? null : recorded.error };
  }
  if (json) {
    log(JSON.stringify(applied, null, 2));
  } else if (applied.ok) {
    log(t(lang, 'collection.applied', {
      name: applied.collection.name,
      count: applied.summary.updated,
      backup: applied.backupDir || '-',
      version: plan.latestVersion,
    }));
    if (applied.summary.new > 0) log(t(lang, 'collection.summaryNew', { new: applied.summary.new }));
    if (applied.pin && applied.pin.recorded) {
      log(t(lang, 'collection.pinRecorded', { repo: applied.pin.repo, tag: applied.pin.tag, sha: (applied.pin.sha || '').slice(0, 12) }));
    }
    if (applied.warnings.includes('no-file-changes')) {
      log(t(lang, 'collection.noChanges', { name: applied.collection.name, local: applied.collection.localVersion || 'unknown' }));
    } else if (applied.journal) {
      log(t(lang, 'collection.restoreHint'));
    }
  } else {
    errorLog(t(lang, 'collection.error', { name: name || '?', error: applied.error || 'update-failed' }));
    errorLog(t(lang, 'collection.applySummary', {
      updated: applied.summary.updated,
      new: applied.summary.new,
      unchanged: applied.summary.unchanged,
      notFound: applied.summary.notFound,
      skipped: applied.summary.skipped,
      blocked: applied.summary.blocked,
      rolledBack: applied.summary.rolledBack,
      failed: applied.summary.errors,
    }));
    for (const skill of applied.skills) logSkillPlan(lang, errorLog, skill);
    if (applied.backupDir) errorLog(t(lang, 'collection.backupLine', { backup: applied.backupDir }));
    errorLog(t(lang, 'collection.partialFailure', { count: applied.summary.errors }));
  }
  return applied.ok ? 0 : 1;
}

async function cmdCollectionUpdateAll({
  resolved, apply, json, fetchImpl, log, errorLog, addNew, failFast, acceptMovedTag, pinsFile, token, env, now, writeImpl = writeFileAtomic,
}) {
  const lang = langOf(resolved);
  const auth = token === undefined ? githubToken(env) : token;
  const check = await checkCatalogUpstream({ resolved, fetchImpl });
  const outdated = check.sources.filter((source) => source.status === 'outdated');
  if (!json) log(t(lang, 'collection.allHeader', { count: outdated.length }));
  if (!outdated.length) {
    if (json) {
      log(JSON.stringify({ ok: true, applied: !!apply, collections: [], summary: { total: 0, processed: 0, updated: 0, unchanged: 0, failed: 0, skipped: 0 }, checked: check.summary }, null, 2));
    } else {
      log(t(lang, 'collection.allNone'));
    }
    return 0;
  }
  const results = [];
  let aborted = false;
  for (const source of outdated) {
    if (aborted) break;
    const base = { name: source.name, source: source.source, repo: source.repo, localVersion: source.localVersion, latestTag: source.latestTag };
    try {
      const plan = await planCollectionUpdate({ resolved, name: source.repo, fetchImpl, addNew, pinsFile, token: auth, now });
      if (!plan.ok) {
        results.push({ ...base, ok: false, status: 'failed', error: plan.error || 'update-failed' });
        if (failFast) aborted = true;
        continue;
      }
      const pin = plan.pin ? { ...plan.pin, repo: plan.collection.repo } : null;
      if (!json) warnPin(lang, errorLog, pin);
      if (apply && pin && pin.status === 'moved' && !acceptMovedTag) {
        results.push({ ...base, ok: false, status: 'failed', error: 'tag-moved', tag: plan.tag, pin });
        if (failFast) aborted = true;
        continue;
      }
      if (!apply) {
        results.push({ ...base, ok: plan.ok, status: 'preview', tag: plan.latestTag, summary: plan.summary, pin });
        if (failFast && !plan.ok) aborted = true;
        continue;
      }
      const applied = applyCollectionPlan({ resolved, plan, group: plan._group, latestVersion: plan.latestVersion, backupDir: resolved.paths.backupDir, writeImpl });
      let appliedPin = pin;
      if (pin && (pin.status === 'verified' || (pin.status === 'moved' && acceptMovedTag))) {
        const recorded = recordPin(collectionPinsFile(resolved, pinsFile), plan._group, { tag: pin.tag, sha: pin.sha, now });
        appliedPin = { ...pin, recorded: recorded.ok, recordError: recorded.ok ? null : recorded.error };
      }
      const changed = applied.summary.updated + applied.summary.new;
      results.push({
        ...base,
        ok: applied.ok,
        status: applied.ok ? (changed > 0 ? 'updated' : 'unchanged') : 'failed',
        error: applied.ok ? null : (applied.error || 'update-failed'),
        tag: plan.latestTag,
        summary: applied.summary,
        backupDir: applied.backupDir,
        journal: applied.journal,
        pin: appliedPin,
      });
      if (failFast && !applied.ok) aborted = true;
    } catch (err) {
      results.push({ ...base, ok: false, status: 'failed', error: String((err && err.message) || err) });
      if (failFast) aborted = true;
    }
  }
  const summary = {
    total: outdated.length,
    processed: results.length,
    updated: results.filter((r) => r.status === 'updated').length,
    unchanged: results.filter((r) => r.status === 'unchanged').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: outdated.length - results.length,
  };
  if (json) {
    log(JSON.stringify({ ok: summary.failed === 0, applied: !!apply, collections: results, summary, checked: check.summary }, null, 2));
  } else {
    for (const r of results) {
      const icon = r.status === 'updated' || r.status === 'unchanged' ? '✓' : r.status === 'failed' ? '✗' : '?';
      let detail = '';
      if (r.error) detail = ` — ${r.error}`;
      else if (r.summary) detail = ` — ${t(lang, 'collection.summary', r.summary)}`;
      log(t(lang, 'collection.allRow', { icon, name: r.name, source: r.source, status: r.status, detail }));
    }
    log(t(lang, 'collection.allSummary', summary));
    if (!apply) log(t(lang, 'collection.allHint'));
  }
  if (summary.failed > 0) return 1;
  if (!apply) return results.some((r) => r.summary && r.summary.errors > 0) ? 1 : 0;
  return 0;
}

function cmdCollectionRestore({ resolved, backupDir, apply, json, log, errorLog, lang }) {
  const dir = typeof backupDir === 'string' && backupDir ? backupDir : resolved.paths.backupDir;
  const st = lstatOrNull(dir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    if (json) log(JSON.stringify({ ok: false, applied: !!apply, error: 'backup-dir-missing', backupDir: dir }, null, 2));
    else errorLog(t(lang, 'collection.restoreInvalidDir', { dir }));
    return 1;
  }
  const { entries } = readJournal({ backupDir: dir, limit: 500 });
  const entry = entries.find((e) => e.command === JOURNAL_COMMAND);
  if (!entry) {
    if (json) log(JSON.stringify({ ok: false, applied: !!apply, error: 'no-journal-entry', backupDir: dir }, null, 2));
    else errorLog(t(lang, 'collection.restoreNone', { dir }));
    return 1;
  }
  const result = undoEntry({ backupDir: dir, entry, apply: !!apply, log: apply && !json ? (m) => log(m) : null });
  const out = {
    ok: apply ? result.ok : true,
    applied: !!apply,
    id: entry.id,
    ts: entry.ts,
    collection: typeof entry.collection === 'string' ? entry.collection : null,
    tag: typeof entry.tag === 'string' ? entry.tag : null,
    backupDir: dir,
    actions: result.actions.map((a) => ({ kind: a.kind, path: a.path })),
    restored: apply ? (result.appliedCount || 0) : 0,
    failed: result.failed,
    stashRoot: apply ? (result.stashRoot || null) : null,
  };
  if (json) {
    log(JSON.stringify(out, null, 2));
  } else {
    log(t(lang, 'collection.restoreHeader', {
      id: entry.id, ts: entry.ts, collection: out.collection || '?', tag: out.tag || '?',
    }));
    for (const a of result.actions) {
      const icon = a.kind.startsWith('restore') ? '↶' : '−';
      log(t(lang, 'collection.restoreAction', { icon, kind: a.kind, path: a.path }));
    }
    for (const f of result.failed) log(t(lang, 'collection.restoreFailure', { path: f.path, error: f.error }));
    if (!apply) log(t(lang, 'collection.restorePreviewHint'));
    else log(t(lang, 'collection.restoreApplied', { count: out.restored, failed: result.failed.length, stash: out.stashRoot || '-' }));
  }
  return apply ? (result.ok ? 0 : 1) : 0;
}

// --- collection add (F05) ---

const REPO_REF_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** `owner/repo`, `https://github.com/owner/repo[.git]` veya `git@github.com:owner/repo.git` → { owner, repo, source }. */
function parseRepoRef(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ref = value.trim();
  let owner = null;
  let repo = null;
  if (/github\.com/i.test(ref)) {
    const rp = repoFromUrl(ref);
    if (!rp) return null;
    owner = rp.owner;
    repo = rp.repo;
  } else {
    const m = REPO_REF_RE.exec(ref);
    if (!m) return null;
    owner = m[1];
    repo = m[2];
  }
  for (const part of [owner, repo]) {
    if (!part || part === '.' || part === '..' || part.includes('..')) return null;
  }
  return { owner, repo, source: `https://github.com/${owner}/${repo}` };
}

function isValidCollectionName(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120 && !/[\x00-\x1f\x7f]/.test(value.trim());
}

/** `--path <prefix>`: güvenli göreli yol, öndeki/arkadaki `/` kırpılır. */
function normalizePathPrefix(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const prefix = value.trim().replace(/^\/+|\/+$/g, '').replace(/\\/g, '/');
  return prefix && isSafeRelativePath(prefix) ? prefix : null;
}

async function cmdCollectionAdd({
  resolved = resolveConfig(), repo, name = null, pathPrefix = null, apply = false, json = false,
  fetchImpl = fetch, log = console.log, errorLog = console.error, maxArchiveBytes = MAX_ARCHIVE_BYTES, now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const fail = (code, message, extra = {}) => {
    if (json) log(JSON.stringify({ ok: false, error: code, ...extra }, null, 2));
    else errorLog(message);
    return 1;
  };
  const ref = parseRepoRef(repo);
  if (!ref) return fail('invalid-repo', t(lang, 'collection.addInvalidRepo', { value: String(repo || '') }));
  const collectionOverride = typeof name === 'string' && name.trim() ? name.trim() : null;
  if (collectionOverride && !isValidCollectionName(collectionOverride)) {
    return fail('invalid-name', t(lang, 'collection.addInvalidName', { value: name }));
  }
  let prefix = null;
  if (pathPrefix) {
    prefix = normalizePathPrefix(pathPrefix);
    if (!prefix) return fail('invalid-path', t(lang, 'collection.addInvalidPath', { value: String(pathPrefix) }));
  }
  const group0 = { owner: ref.owner, repo: ref.repo, source: ref.source, name: collectionOverride || `${ref.owner}/${ref.repo}` };

  const metadata = loadCatalogMetadata({ resolved });
  if (metadata.status === 'invalid' || metadata.status === 'unsafe') {
    return fail(`catalog-${metadata.status === 'invalid' ? 'invalid' : 'unsafe'}`, t(lang, 'collection.error', { name: group0.name, error: `catalog-${metadata.status === 'invalid' ? 'invalid' : 'unsafe'}` }));
  }
  const catalogOk = metadata.status === 'ok';
  const existingKeys = new Set(catalogOk ? Object.keys(metadata.items) : []);
  const repoKey = `${ref.owner}/${ref.repo}`.toLowerCase();
  const existingGroups = catalogOk ? collectGitHubCatalogSources(metadata.items).filter((g) => g.id === repoKey) : [];
  const collectionName = collectionOverride
    || (existingGroups[0] && existingGroups[0].collection)
    || `${ref.owner}/${ref.repo}`;
  const group = { ...group0, name: collectionName, collection: collectionName };

  const latest = await fetchLatestGitHubRelease(group0, fetchImpl);
  if (!latest.ok) return fail(latest.error || 'network-error', t(lang, 'collection.error', { name: group0.name, error: latest.error || 'network-error' }));
  if (latest.noRelease || !latest.tag) return fail('no-release', t(lang, 'collection.error', { name: group0.name, error: 'no-release' }));
  const archive = await fetchCollectionArchive({ owner: ref.owner, repo: ref.repo, tag: latest.tag, fetchImpl, maxBytes: maxArchiveBytes });
  if (!archive.ok) return fail(archive.error, t(lang, 'collection.error', { name: group0.name, error: archive.error }), { archiveUrl: archive.url });
  let entries;
  try {
    entries = parseTarGz(archive.buffer);
  } catch (err) {
    return fail((err && err.code) || 'invalid-archive', t(lang, 'collection.error', { name: group0.name, error: (err && err.code) || 'invalid-archive' }));
  }
  const index = indexArchiveSkills(entries);
  const skillsDir = resolved.paths.skillsDir;
  const protectedSet = new Set(Array.isArray(resolved.config && resolved.config.protected) ? resolved.config.protected : []);
  const latestVersion = versionCompareValue(latest.tag) || latest.tag;

  const candidates = [];
  const seen = new Set();
  for (const skillName of Array.from(index.dirs.keys()).sort()) {
    // Varsayılan: `**/skills/<name>`; --path verilince tam olarak `<prefix>/<name>`.
    const predicate = prefix ? (dir) => dir === `${prefix}/${skillName}` : (dir) => DIRECT_SKILL_DIR_RE.test(dir);
    const dir = chooseArchiveSkillDir(index, skillName, { predicate });
    if (!dir || seen.has(skillName)) continue;
    seen.add(skillName);
    const item = { name: skillName, path: `skills/${skillName}`, status: 'skipped', reason: null, files: 0, bytes: 0, description: null, archiveDir: dir };
    if (protectedSet.has(skillName)) { item.reason = 'protected'; candidates.push(item); continue; }
    if (!isValidName(skillName)) { item.reason = 'invalid-name'; candidates.push(item); continue; }
    if (existingKeys.has(`skills/${skillName}`)) { item.reason = 'catalog'; candidates.push(item); continue; }
    if (lstatOrNull(path.join(skillsDir, skillName))) { item.reason = 'exists'; candidates.push(item); continue; }
    const files = skillFilesFromArchive(index, dir);
    if (!files.size) { item.reason = 'empty-archive-skill'; candidates.push(item); continue; }
    item.status = 'new';
    item.files = files.size;
    item.bytes = Array.from(files.values()).reduce((n, e) => n + e.size, 0);
    item.description = archiveSkillDescription(index, dir);
    candidates.push(item);
  }
  const toAdd = candidates.filter((c) => c.status === 'new');
  const out = {
    ok: true,
    applied: false,
    repo: `${ref.owner}/${ref.repo}`,
    source: ref.source,
    collection: collectionName,
    tag: latest.tag,
    latestVersion,
    path: prefix,
    archive: { bytes: archive.bytes, files: entries.length },
    catalog: { exists: catalogOk, entriesToAdd: toAdd.length, create: !catalogOk, changed: false },
    skills: candidates.map((c) => ({ name: c.name, path: c.path, status: c.status, reason: c.reason, files: c.files, description: c.description ? c.description.slice(0, 160) : null })),
    backupDir: null,
    journal: null,
  };
  if (!toAdd.length) {
    if (json) log(JSON.stringify(out, null, 2));
    else {
      log(t(lang, 'collection.addHeader', { repo: out.repo, source: out.source }));
      log(t(lang, 'collection.addLatest', { latest: latest.tag }));
      for (const c of out.skills) log(t(lang, 'collection.addSkipped', { path: c.path, reason: c.reason }));
      log(t(lang, 'collection.addNone'));
    }
    return 0;
  }
  if (!apply) {
    if (json) log(JSON.stringify(out, null, 2));
    else logCollectionAddPreview(lang, log, out, latest.tag);
    return 0;
  }

  // Uygulama: katalog yedeği → günlük → skill dosyaları → katalog.
  const backupDir = resolved.paths.backupDir;
  const catalogPlan = prepareCatalogUpdate({ resolved, group, newSkills: toAdd.map((c) => c.name), latestVersion, allowCreate: true });
  if (!catalogPlan.ok) return fail(catalogPlan.error, t(lang, 'collection.error', { name: collectionName, error: catalogPlan.error }));
  const journalEntries = [];
  const created = [];
  let backupUsed = null;
  if (!catalogPlan.create) {
    const taken = backupFile(catalogPlan.file, { backupDir, segments: ['catalog.json'] });
    if ((taken.status !== 'copied' && taken.status !== 'identical') || !taken.backup) {
      return fail('catalog-backup-failed', t(lang, 'collection.error', { name: collectionName, error: 'catalog-backup-failed' }));
    }
    journalEntries.push({ original: catalogPlan.file, backup: taken.backup });
    backupUsed = backupDir;
  } else {
    created.push(catalogPlan.file);
  }
  for (const c of toAdd) created.push(path.join(skillsDir, c.name));
  const journal = appendJournal({
    backupDir,
    command: JOURNAL_COMMAND_ADD,
    entries: journalEntries,
    created,
    extra: { collection: collectionName, source: ref.source, tag: latest.tag },
  });
  if (!journal.ok) return fail('journal-failed', t(lang, 'collection.error', { name: collectionName, error: `journal-${journal.error}` }));
  const failed = [];
  for (const c of toAdd) {
    const skillDir = path.join(skillsDir, c.name);
    try {
      ensureNewSkillDir(skillDir);
      const files = skillFilesFromArchive(index, c.archiveDir);
      for (const [rel, entry] of files) {
        ensureSafeParentDirs(skillDir, rel);
        writeFileAtomic(path.join(skillDir, ...rel.split('/')), entry.data, { mode: archiveMode(entry.mode) });
      }
      c.status = 'added';
    } catch (err) {
      rollbackSkill({ skillDir, isNew: true });
      c.status = 'failed';
      c.error = errorCode(err);
      failed.push({ name: c.name, error: c.error });
    }
  }
  let catalog;
  try {
    writeJsonAtomic(catalogPlan.file, catalogPlan.data);
    catalog = { ok: true, changed: true, create: catalogPlan.create };
  } catch (err) {
    catalog = { ok: false, changed: false, error: 'catalog-write-failed', detail: errorCode(err, 'write-failed') };
  }
  const added = toAdd.filter((c) => c.status === 'added');
  out.applied = true;
  out.ok = catalog.ok && failed.length === 0;
  out.error = out.ok ? null : (catalog.ok ? 'add-failed' : catalog.error);
  out.skills = candidates.map((c) => ({ name: c.name, path: c.path, status: c.status, reason: c.reason, files: c.files, description: c.description ? c.description.slice(0, 160) : null, error: c.error || null }));
  out.catalog = { exists: !catalogPlan.create, entriesToAdd: added.length, create: catalogPlan.create, changed: catalog.changed, ok: catalog.ok, error: catalog.error || null };
  out.backupDir = backupUsed;
  out.journal = journal ? { id: journal.id, file: journal.file } : null;
  out.failed = failed;
  if (json) {
    log(JSON.stringify(out, null, 2));
  } else {
    log(t(lang, 'collection.addApplied', { count: added.length, repo: out.repo, tag: latest.tag, backup: backupUsed || '-' }));
    for (const f of failed) log(t(lang, 'collection.skillFailed', { path: `skills/${f.name}`, error: f.error }));
    if (!catalog.ok) errorLog(t(lang, 'collection.error', { name: collectionName, error: catalog.error }));
    log(t(lang, 'collection.restoreHint'));
  }
  return out.ok ? 0 : 1;
}

function logCollectionAddPreview(lang, log, out, tag) {
  log(t(lang, 'collection.addHeader', { repo: out.repo, source: out.source }));
  log(t(lang, 'collection.addLatest', { latest: tag }));
  for (const c of out.skills) {
    if (c.status === 'new') {
      log(t(lang, 'collection.addSkill', { path: c.path, files: c.files, description: c.description || '-' }));
    } else {
      log(t(lang, 'collection.addSkipped', { path: c.path, reason: c.reason }));
    }
  }
  log(t(lang, 'collection.addCatalog', { count: out.catalog.entriesToAdd, version: out.latestVersion }));
  if (out.catalog.create) log(t(lang, 'collection.addCatalogCreate'));
  log(t(lang, 'collection.addPreviewHint', { repo: out.repo }));
}

async function cmdCollectionUpdate({
  resolved = resolveConfig(), name, apply = false, json = false,
  fetchImpl = fetch, log = console.log, errorLog = console.error,
  all = false, addNew = false, failFast = false, acceptMovedTag = false,
  restore = false, backupDir = null, pinsFile = null, token, env = process.env, now = new Date(),
  writeImpl = writeFileAtomic,
} = {}) {
  const lang = langOf(resolved);
  if (restore) {
    return cmdCollectionRestore({ resolved, backupDir, apply, json, log, errorLog, lang });
  }
  if (all) {
    return cmdCollectionUpdateAll({
      resolved, apply, json, fetchImpl, log, errorLog, addNew, failFast, acceptMovedTag, pinsFile, token, env, now, writeImpl,
    });
  }
  if (typeof name !== 'string' || !name.trim()) {
    errorLog(t(lang, 'collection.usage'));
    if (json) log(JSON.stringify({ ok: false, error: 'collection-required' }, null, 2));
    return 1;
  }
  return cmdCollectionUpdateOne({
    resolved, name: name.trim(), apply, json, fetchImpl, log, errorLog, addNew, acceptMovedTag, pinsFile, token, env, now, writeImpl,
  });
}

module.exports = {
  MAX_ARCHIVE_BYTES,
  isSafeRelativePath,
  parseTarGz,
  fetchCollectionArchive,
  planCollectionUpdate,
  applyCollectionPlan,
  cmdCollectionUpdate,
  cmdCollectionAdd,
  cmdCollectionRestore,
  buildCollectionUpdatePlan,
  suggestReplacements,
  nameSimilarity,
  collectionPinsFile,
  loadPins,
  recordPin,
  parseRepoRef,
  JOURNAL_COMMAND,
  JOURNAL_COMMAND_ADD,
};
