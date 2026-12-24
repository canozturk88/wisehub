'use strict';
// wisehub — skill sürümleri, semver aralıkları, hub lockfile ve outdated raporu.
// Sıfır bağımlılık, Node >= 22. Salt-okunur (lock --apply hariç); symlink'ler okunmaz.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { parseSemver, compareSemver, getVersionInfo } = require('./version.js');
const { parseSkillFrontmatter } = require('./doctor.js');
const { checkUpstream, checkUpdate, checkCatalogUpstream } = require('./updates.js');
const { t } = require('./messages.js');

const HUB_LOCK_VERSION = 1;
const MAX_SKILL_MD_BYTES = 512 * 1024;
const RANGE_TOKEN_RE = /^(>=|<=|>|<|=|\^|~)?(\d+\.\d+\.\d+|\*)$/;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function parseRangeTokens(range) {
  if (typeof range !== 'string') return null;
  const s = range.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
  if (s === '') return null;
  const out = [];
  for (const tok of s.split(/\s+/)) {
    const m = RANGE_TOKEN_RE.exec(tok);
    if (!m) return null;
    const op = m[1] || '=';
    const ver = m[2];
    if (ver === '*') {
      if (m[1] && m[1] !== '=') return null;
      continue;
    }
    const p = parseSemver(ver);
    if (!p) return null;
    out.push({ op, p });
  }
  return out;
}

function isValidRange(range) {
  return parseRangeTokens(range) !== null;
}

function satisfiesRange(version, range) {
  const v = parseSemver(version);
  const tokens = parseRangeTokens(range);
  if (!v || !tokens) return false;
  for (const { op, p } of tokens) {
    const upper = (kind) => {
      if (kind === '^') {
        if (p[0] > 0) return [p[0] + 1, 0, 0];
        if (p[1] > 0) return [0, p[1] + 1, 0];
        return [0, 0, p[2] + 1];
      }
      return [p[0], p[1] + 1, 0];
    };
    const cmp = compareSemver(version, p.join('.'));
    if (op === '=' && cmp !== 0) return false;
    if (op === '>' && !(cmp > 0)) return false;
    if (op === '>=' && !(cmp >= 0)) return false;
    if (op === '<' && !(cmp < 0)) return false;
    if (op === '<=' && !(cmp <= 0)) return false;
    if (op === '^' || op === '~') {
      if (cmp < 0) return false;
      if (compareSemver(version, upper(op).join('.')) >= 0) return false;
    }
  }
  return true;
}

function listSkillDirs(skillsDir) {
  const dirStat = typeof skillsDir === 'string' ? lstatOrNull(skillsDir) : null;
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    const st = lstatOrNull(path.join(skillsDir, entry.name));
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    names.push(entry.name);
  }
  return names.sort(compareStrings);
}

// SKILL.md frontmatter'ındaki geçerli `version` (X.Y.Z) değerini döndürür; yoksa/geçersizse null.
function readSkillVersionFromDir(skillDir) {
  const file = path.join(skillDir, 'SKILL.md');
  const st = lstatOrNull(file);
  if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_SKILL_MD_BYTES) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const fm = parseSkillFrontmatter(text);
  if (!fm || !fm.ok || typeof fm.fields.version !== 'string') return null;
  const raw = fm.fields.version.trim();
  return parseSemver(raw) ? raw : null;
}

function readSkillVersion(skillsDir, name) {
  return readSkillVersionFromDir(path.join(skillsDir, name));
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Skill klasöründeki düzenli dosyaların deterministik içerik parmak izi.
function fingerprintSkillDir(root) {
  const files = [];
  const walk = (dir, relParts) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      if (!entry || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const st = lstatOrNull(full);
      if (!st || st.isSymbolicLink()) continue;
      const next = [...relParts, entry.name];
      if (st.isDirectory()) walk(full, next);
      else if (st.isFile()) {
        try {
          files.push({ rel: next.join('/'), hash: sha256Hex(fs.readFileSync(full)) });
        } catch {
          files.push({ rel: next.join('/'), hash: 'unreadable' });
        }
      }
    }
  };
  walk(root, []);
  files.sort((a, b) => compareStrings(a.rel, b.rel));
  return sha256Hex(Buffer.from(files.map((f) => `${f.rel}\0${f.hash}`).join('\n'), 'utf8'));
}

function skillFingerprint(skillsDir, name) {
  return fingerprintSkillDir(path.join(skillsDir, name));
}

function buildLock({ resolved = resolveConfig(), now = new Date() } = {}) {
  const skillsDir = resolved.paths.skillsDir;
  const skills = {};
  for (const name of listSkillDirs(skillsDir)) {
    skills[name] = {
      version: readSkillVersion(skillsDir, name),
      sha256: skillFingerprint(skillsDir, name),
    };
  }
  return { version: HUB_LOCK_VERSION, generatedAt: now.toISOString(), skills };
}

function lockFilePath(resolved) {
  if (resolved && resolved.paths && typeof resolved.paths.hubLockFile === 'string') return resolved.paths.hubLockFile;
  return path.join(resolved.paths.hubRoot, 'hub.lock.json');
}

function readHubLock({ resolved }) {
  const file = lockFilePath(resolved);
  const st = lstatOrNull(file);
  if (!st) return { exists: false, lock: null, error: null };
  if (st.isSymbolicLink() || !st.isFile()) return { exists: true, lock: null, error: 'not-a-regular-file' };
  const read = loadJsonFile(file);
  if (read.error) return { exists: true, lock: null, error: read.error };
  const lock = read.value;
  if (!isPlainObject(lock) || lock.version !== HUB_LOCK_VERSION || !isPlainObject(lock.skills)) {
    return { exists: true, lock: null, error: 'invalid-lock' };
  }
  return { exists: true, lock, error: null };
}

function diffLockSkills(currentSkills, lockedSkills) {
  const current = isPlainObject(currentSkills) ? currentSkills : {};
  const locked = isPlainObject(lockedSkills) ? lockedSkills : {};
  const currentNames = Object.keys(current).sort(compareStrings);
  const lockedNames = Object.keys(locked).sort(compareStrings);
  const added = currentNames.filter((n) => !Object.prototype.hasOwnProperty.call(locked, n));
  const removed = lockedNames.filter((n) => !Object.prototype.hasOwnProperty.call(current, n));
  const changed = [];
  for (const name of currentNames) {
    if (Object.prototype.hasOwnProperty.call(locked, name)) {
      const lockedEntry = isPlainObject(locked[name]) ? locked[name] : {};
      const cur = isPlainObject(current[name]) ? current[name] : {};
      if (lockedEntry.sha256 !== cur.sha256 || (lockedEntry.version || null) !== (cur.version || null)) {
        changed.push({
          skill: name,
          lockedVersion: lockedEntry.version || null,
          currentVersion: cur.version || null,
          lockedSha256: typeof lockedEntry.sha256 === 'string' ? lockedEntry.sha256 : null,
          currentSha256: cur.sha256,
        });
      }
    }
  }
  return { added, removed, changed };
}

function computeOutdated({ resolved, now = new Date() } = {}) {
  const read = readHubLock({ resolved });
  if (!read.exists || read.error || !read.lock) {
    return { lockFile: 'hub.lock.json', locked: false, error: read.error || 'missing', added: [], removed: [], changed: [], outdated: false, summary: { added: 0, removed: 0, changed: 0 } };
  }
  const current = buildLock({ resolved, now });
  const { added, removed, changed } = diffLockSkills(current.skills, read.lock.skills);
  const summary = { added: added.length, removed: removed.length, changed: changed.length };
  return {
    lockFile: 'hub.lock.json',
    locked: true,
    error: null,
    added,
    removed,
    changed,
    outdated: summary.added + summary.removed + summary.changed > 0,
    summary,
  };
}

function cmdLock({ resolved = resolveConfig(), apply = false, json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const lock = buildLock({ resolved, now });
  const file = lockFilePath(resolved);
  const count = Object.keys(lock.skills).length;
  const result = { file: 'hub.lock.json', applied: false, lock };
  if (!apply) {
    if (json) log(JSON.stringify(result, null, 2));
    else {
      log(t(lang, 'lock.ready', { count }));
      log(t(lang, 'lock.previewHint'));
    }
    return 0;
  }
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    errorLog(t(lang, 'lock.targetSymlink', { path: 'hub.lock.json' }));
    return 1;
  }
  try {
    fs.writeFileSync(file, JSON.stringify(lock, null, 2) + '\n');
  } catch (err) {
    errorLog(t(lang, 'lock.writeFailed', { message: err && err.message ? err.message : String(err) }));
    return 1;
  }
  result.applied = true;
  if (json) log(JSON.stringify(result, null, 2));
  else log(t(lang, 'lock.written', { count, path: 'hub.lock.json' }));
  return 0;
}

async function collectUpstreamOutdated({ resolved, lock, fetchImpl = fetch, runImpl } = {}) {
  const lockRead = loadJsonFile(resolved.paths.lockFile);
  const legacySkills = lockRead.exists && !lockRead.error
    && isPlainObject(lockRead.value) && isPlainObject(lockRead.value.skills)
    ? lockRead.value.skills
    : {};
  const lockedNames = new Set(Object.keys(isPlainObject(lock && lock.skills) ? lock.skills : {}));
  const skillEntries = {};
  for (const [name, entry] of Object.entries(legacySkills)) {
    if (!lockedNames.has(name)) continue;
    if (!isPlainObject(entry) || entry.sourceType === 'setup') continue;
    skillEntries[name] = entry;
  }
  const skills = await checkUpstream(skillEntries, fetchImpl);
  const updates = resolved.config && isPlainObject(resolved.config.updates) ? resolved.config.updates : {};
  const tools = [];
  for (const [id, def] of Object.entries(updates)) {
    tools.push(checkUpdate(id, def, { homeDir: resolved.paths.home, runImpl }));
  }
  const catalogResult = await checkCatalogUpstream({ resolved, fetchImpl });
  const skillsOutdated = skills.filter((r) => r.outdated === true).length;
  const skillErrors = skills.filter((r) => r.error).length;
  const toolsOutdated = tools.filter((r) => r.outdated === true).length;
  const toolErrors = tools.filter((r) => r.npmError).length;
  const collectionsOutdated = catalogResult.summary.sourcesOutdated;
  const collectionErrors = catalogResult.summary.sourceErrors;
  return {
    skills,
    tools,
    collections: catalogResult.sources,
    summary: {
      skillsChecked: skills.length,
      skillsOutdated,
      skillErrors,
      toolsChecked: tools.length,
      toolsOutdated,
      toolErrors,
      collectionsChecked: catalogResult.summary.sourcesChecked,
      collectionsOutdated,
      collectionErrors,
      errors: skillErrors + toolErrors + collectionErrors,
    },
    outdated: skillsOutdated + toolsOutdated + collectionsOutdated > 0,
  };
}

function logOutdatedLocal(res, lang, log) {
  if (!res.outdated) {
    log(t(lang, 'outdated.upToDate'));
    return;
  }
  log(t(lang, 'outdated.header', { added: res.summary.added, removed: res.summary.removed, changed: res.summary.changed }));
  for (const name of res.added) log(t(lang, 'outdated.added', { skill: name }));
  for (const name of res.removed) log(t(lang, 'outdated.removed', { skill: name }));
  for (const c of res.changed) {
    log(t(lang, 'outdated.changed', {
      skill: c.skill,
      lockedVersion: c.lockedVersion || '-',
      currentVersion: c.currentVersion || '-',
    }));
  }
}

function cmdOutdatedLocal({ resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = computeOutdated({ resolved, now });
  if (!res.locked) {
    if (json) log(JSON.stringify(res, null, 2));
    else errorLog(t(lang, 'outdated.noLock'));
    return 1;
  }
  if (json) log(JSON.stringify(res, null, 2));
  else logOutdatedLocal(res, lang, log);
  return res.outdated ? 1 : 0;
}

async function cmdOutdatedWithUpstream({
  resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error,
  now = new Date(), fetchImpl = fetch, runImpl,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = computeOutdated({ resolved, now });
  if (!res.locked) {
    if (json) log(JSON.stringify(res, null, 2));
    else errorLog(t(lang, 'outdated.noLock'));
    return 1;
  }
  const lockRead = readHubLock({ resolved });
  res.upstream = await collectUpstreamOutdated({
    resolved, lock: lockRead.lock, fetchImpl, runImpl,
  });
  const upstreamProblem = res.upstream.outdated || res.upstream.summary.errors > 0;
  if (json) {
    log(JSON.stringify(res, null, 2));
  } else {
    logOutdatedLocal(res, lang, log);
    log(t(lang, 'outdated.upstreamHeader'));
    for (const r of res.upstream.skills) {
      if (r.error) {
        log(t(lang, 'outdated.upstreamSkillError', { skill: r.name, error: r.error }));
      } else if (r.note) {
        log(t(lang, 'outdated.upstreamSkillNote', { skill: r.name, note: r.note }));
      } else if (r.outdated) {
        log(t(lang, 'outdated.upstreamSkillOutdated', {
          skill: r.name, source: r.source || '-', local: r.localUpdatedAt || '-', upstream: r.upstreamDate || '-',
        }));
      }
    }
    for (const tool of res.upstream.tools) {
      if (tool.outdated) {
        log(t(lang, 'outdated.upstreamToolOutdated', {
          id: tool.id, local: tool.local || '?', latest: tool.latest || '?',
        }));
      } else if (tool.npmError) {
        log(t(lang, 'outdated.upstreamToolError', { id: tool.id, error: tool.npmError }));
      }
    }
    for (const entry of res.upstream.collections || []) {
      if (entry.status === 'outdated') {
        const released = entry.publishedAt ? ` (${String(entry.publishedAt).slice(0, 10)})` : '';
        log(t(lang, 'outdated.upstreamCollectionOutdated', {
          name: entry.name,
          source: entry.source || '-',
          local: entry.localVersion || '?',
          upstream: entry.latestTag || entry.latestVersion || '?',
          released,
        }));
      } else if (entry.status === 'unknown' && entry.latestTag) {
        log(t(lang, 'outdated.upstreamCollectionUnknown', {
          name: entry.name, upstream: entry.latestTag, source: entry.source || '-',
        }));
      } else if (entry.status === 'error') {
        log(t(lang, 'outdated.upstreamCollectionError', { name: entry.name, error: entry.error || 'error' }));
      }
    }
    log(t(lang, 'outdated.upstreamSummary', res.upstream.summary));
  }
  return (res.outdated || upstreamProblem) ? 1 : 0;
}

function cmdOutdated(options = {}) {
  if (options && options.upstream) return cmdOutdatedWithUpstream(options);
  return cmdOutdatedLocal(options);
}

module.exports = {
  HUB_LOCK_VERSION,
  parseRangeTokens,
  isValidRange,
  satisfiesRange,
  readSkillVersion,
  readSkillVersionFromDir,
  skillFingerprint,
  fingerprintSkillDir,
  buildLock,
  readHubLock,
  diffLockSkills,
  computeOutdated,
  collectUpstreamOutdated,
  cmdLock,
  cmdOutdated,
};
