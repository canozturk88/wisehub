'use strict';
// wise-skill-hub — skill sürümleri, semver aralıkları, hub lockfile ve outdated raporu.
// Sıfır bağımlılık, Node >= 22. Salt-okunur (lock --apply hariç); symlink'ler okunmaz.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { parseSemver, compareSemver, getVersionInfo } = require('./version.js');
const { parseSkillFrontmatter } = require('./doctor.js');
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
function readSkillVersion(skillsDir, name) {
  const file = path.join(skillsDir, name, 'SKILL.md');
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

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Skill klasöründeki düzenli dosyaların deterministik içerik parmak izi.
function skillFingerprint(skillsDir, name) {
  const root = path.join(skillsDir, name);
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

function computeOutdated({ resolved, now = new Date() } = {}) {
  const read = readHubLock({ resolved });
  if (!read.exists || read.error || !read.lock) {
    return { lockFile: 'hub.lock.json', locked: false, error: read.error || 'missing', added: [], removed: [], changed: [], outdated: false, summary: { added: 0, removed: 0, changed: 0 } };
  }
  const current = buildLock({ resolved, now });
  const lockedSkills = read.lock.skills;
  const currentNames = Object.keys(current.skills).sort(compareStrings);
  const lockedNames = Object.keys(lockedSkills).sort(compareStrings);
  const added = currentNames.filter((n) => !Object.prototype.hasOwnProperty.call(lockedSkills, n));
  const removed = lockedNames.filter((n) => !Object.prototype.hasOwnProperty.call(current.skills, n));
  const changed = [];
  for (const name of currentNames) {
    if (Object.prototype.hasOwnProperty.call(lockedSkills, name)) {
      const locked = isPlainObject(lockedSkills[name]) ? lockedSkills[name] : {};
      const cur = current.skills[name];
      if (locked.sha256 !== cur.sha256 || (locked.version || null) !== (cur.version || null)) {
        changed.push({
          skill: name,
          lockedVersion: locked.version || null,
          currentVersion: cur.version || null,
          lockedSha256: typeof locked.sha256 === 'string' ? locked.sha256 : null,
          currentSha256: cur.sha256,
        });
      }
    }
  }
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

function cmdOutdated({ resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = computeOutdated({ resolved, now });
  if (!res.locked) {
    if (json) log(JSON.stringify(res, null, 2));
    else errorLog(t(lang, 'outdated.noLock'));
    return 1;
  }
  if (json) {
    log(JSON.stringify(res, null, 2));
  } else if (!res.outdated) {
    log(t(lang, 'outdated.upToDate'));
  } else {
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
  return res.outdated ? 1 : 0;
}

module.exports = {
  HUB_LOCK_VERSION,
  parseRangeTokens,
  isValidRange,
  satisfiesRange,
  readSkillVersion,
  skillFingerprint,
  buildLock,
  readHubLock,
  computeOutdated,
  cmdLock,
  cmdOutdated,
};
