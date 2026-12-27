'use strict';
// wisehub — proje profilleri: hub'daki profiles/<ad>.json tanımları, proje eşleştirme, yakalama.
// Sıfır bağımlılık, Node >= 22. Hub okuma symlink'lere uymaz; create preview-by-default'dır.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { isValidName, loadCatalog } = require('./setups.js');
const { TAG_VOCABULARY, detectProjectTags, buildRecommendations } = require('./scan.js');
const { writeFileAtomic, backupFile, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const PROFILE_VERSION = 1;
const PROFILE_FIELDS = ['version', 'name', 'description', 'tags', 'setups', 'skills', 'agents', 'mcp', 'notes'];

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeNameList(value, field) {
  if (value === undefined) return { ok: true, list: [] };
  if (!Array.isArray(value)) return { ok: false, error: `${field} must be an array` };
  const set = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !isValidName(item)) {
      return { ok: false, error: `Invalid ${field} entry: ${JSON.stringify(item)}` };
    }
    set.add(item);
  }
  return { ok: true, list: [...set].sort(compareStrings) };
}

function validateProfile(raw, { expectedName = null } = {}) {
  const fail = (error) => ({ ok: false, error });
  if (!isPlainObject(raw)) return fail('Profile must be a JSON object');
  for (const key of Object.keys(raw)) {
    if (!PROFILE_FIELDS.includes(key)) return fail(`Unknown field: ${key}`);
  }
  if (raw.version !== PROFILE_VERSION) return fail('version must be 1');
  if (!isValidName(raw.name)) return fail('Invalid profile name');
  if (expectedName !== null && raw.name !== expectedName) {
    return fail(`Profile name "${raw.name}" does not match file name "${expectedName}"`);
  }
  if (typeof raw.description !== 'string' || raw.description.trim() === '') {
    return fail('description must be a non-empty string');
  }
  if (!Array.isArray(raw.tags) || raw.tags.length === 0) return fail('tags must be a non-empty array');
  const tags = new Set();
  for (const tag of raw.tags) {
    if (typeof tag !== 'string' || !TAG_VOCABULARY.includes(tag)) {
      return fail(`Unknown tag: ${JSON.stringify(tag)}`);
    }
    tags.add(tag);
  }
  const lists = {};
  for (const field of ['setups', 'skills', 'agents', 'mcp']) {
    const r = normalizeNameList(raw[field], field);
    if (!r.ok) return fail(r.error);
    lists[field] = r.list;
  }
  let notes = null;
  if (raw.notes !== undefined && raw.notes !== null) {
    if (typeof raw.notes !== 'string') return fail('notes must be a string');
    notes = raw.notes;
  }
  return {
    ok: true,
    profile: {
      version: PROFILE_VERSION,
      name: raw.name,
      description: raw.description.trim(),
      tags: [...tags].sort(compareStrings),
      setups: lists.setups,
      skills: lists.skills,
      agents: lists.agents,
      mcp: lists.mcp,
      notes,
    },
  };
}

function profilesDirOf(resolved) {
  if (resolved && resolved.paths && typeof resolved.paths.profilesDir === 'string') return resolved.paths.profilesDir;
  const hubRoot = resolved && resolved.paths && typeof resolved.paths.hubRoot === 'string' ? resolved.paths.hubRoot : null;
  return hubRoot ? path.join(hubRoot, 'profiles') : null;
}

// Symlink/junction veya düzenli olmayan profiles/<ad>.json okunmaz ve listelenmez.
function collectProfiles({ resolved = resolveConfig() } = {}) {
  const out = [];
  const dir = profilesDirOf(resolved);
  if (typeof dir !== 'string' || !dir) return out;
  const dirStat = lstatOrNull(dir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => compareStrings(a.name, b.name));
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (!entry.name.endsWith('.json')) continue;
    const expectedName = entry.name.slice(0, -'.json'.length);
    const full = path.join(dir, entry.name);
    const st = lstatOrNull(full);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    const file = `profiles/${entry.name}`;
    const read = loadJsonFile(full);
    if (read.error) {
      out.push({ name: expectedName, file, valid: false, profile: null, error: read.error });
      continue;
    }
    const validated = validateProfile(read.value, { expectedName });
    if (!validated.ok) {
      out.push({ name: expectedName, file, valid: false, profile: null, error: validated.error });
      continue;
    }
    out.push({ name: validated.profile.name, file, valid: true, profile: validated.profile, error: null });
  }
  return out;
}

function listNames(dir, ext) {
  const dirStat = typeof dir === 'string' ? lstatOrNull(dir) : null;
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return new Set();
  const out = new Set();
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    const st = lstatOrNull(full);
    if (!st || st.isSymbolicLink()) continue;
    if (ext) {
      if (!st.isFile() || !entry.name.endsWith(ext)) continue;
      out.add(entry.name.slice(0, -ext.length));
    } else if (st.isDirectory()) {
      out.add(entry.name);
    }
  }
  return out;
}

function missingReferences({ resolved, profile }) {
  const paths = resolved.paths;
  const have = {
    setups: new Set(),
    skills: listNames(paths.skillsDir, null),
    agents: listNames(paths.agentsDir, '.md'),
    mcp: listNames(paths.mcpDir, '.json'),
  };
  try {
    const { setups } = loadCatalog({ config: resolved.config, paths });
    for (const entry of setups) have.setups.add(entry.setup.name);
  } catch {
    // Katalog okunamazsa setup referansları doğrulanamaz; boş kabul edilir.
  }
  const missing = {};
  for (const field of ['setups', 'skills', 'agents', 'mcp']) {
    missing[field] = (profile[field] || []).filter((name) => !have[field].has(name));
  }
  return missing;
}

function hasMissing(missing) {
  return Object.values(missing || {}).some((arr) => Array.isArray(arr) && arr.length > 0);
}

function matchProfiles({ resolved = resolveConfig(), projectDir = '.' } = {}) {
  const detectedTags = detectProjectTags(projectDir);
  const detectedSet = new Set(detectedTags);
  const matches = [];
  for (const entry of collectProfiles({ resolved })) {
    if (!entry.valid) continue;
    const profile = entry.profile;
    const matchedTags = profile.tags.filter((tag) => detectedSet.has(tag));
    if (matchedTags.length === 0) continue;
    const missingTags = profile.tags.filter((tag) => !detectedSet.has(tag));
    matches.push({
      name: profile.name,
      score: matchedTags.length,
      exact: missingTags.length === 0,
      matchedTags,
      missingTags,
      description: profile.description,
      setups: profile.setups,
      skills: profile.skills,
      agents: profile.agents,
      mcp: profile.mcp,
    });
  }
  matches.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    return compareStrings(a.name, b.name);
  });
  return { project: projectDir, detectedTags, matches };
}

function uniqueStrings(values) {
  return [...new Set(values)].sort(compareStrings);
}

function cmdProfileList({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const entries = collectProfiles({ resolved });
  if (json) {
    log(JSON.stringify({ profiles: entries }, null, 2));
    return 0;
  }
  if (entries.length === 0) {
    log(t(lang, 'profile.listEmpty'));
    return 0;
  }
  log(t(lang, 'profile.listHeader', { count: entries.length }));
  for (const entry of entries) {
    if (!entry.valid) {
      log(t(lang, 'profile.listInvalidRow', { name: entry.name, error: entry.error }));
      continue;
    }
    const p = entry.profile;
    const list = (arr) => (arr && arr.length ? arr.join(', ') : '-');
    log(t(lang, 'profile.listRow', {
      name: p.name,
      tags: list(p.tags),
      setups: list(p.setups),
      skills: list(p.skills),
      agents: list(p.agents),
      mcp: list(p.mcp),
    }));
  }
  return 0;
}

function cmdProfileShow({ name, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (!isValidName(name)) {
    errorLog(t(lang, 'profile.notFound', { name: String(name) }));
    return 1;
  }
  const entry = collectProfiles({ resolved }).find((e) => e.name === name) || null;
  if (!entry) {
    errorLog(t(lang, 'profile.notFound', { name }));
    return 1;
  }
  if (!entry.valid) {
    errorLog(t(lang, 'profile.invalidProfile', { name, error: entry.error }));
    return 1;
  }
  const missing = missingReferences({ resolved, profile: entry.profile });
  if (json) {
    log(JSON.stringify({ profile: entry.profile, missing }, null, 2));
    return 0;
  }
  const p = entry.profile;
  const list = (arr) => (arr && arr.length ? arr.join(', ') : '-');
  log(t(lang, 'profile.showHeader', { name: p.name }));
  log(t(lang, 'profile.showDescription', { description: p.description }));
  log(t(lang, 'profile.showTags', { tags: list(p.tags) }));
  log(t(lang, 'profile.showSetups', { items: list(p.setups) }));
  log(t(lang, 'profile.showSkills', { items: list(p.skills) }));
  log(t(lang, 'profile.showAgents', { items: list(p.agents) }));
  log(t(lang, 'profile.showMcp', { items: list(p.mcp) }));
  if (p.notes) log(t(lang, 'profile.showNotes', { notes: p.notes }));
  if (hasMissing(missing)) {
    const parts = ['setups', 'skills', 'agents', 'mcp']
      .filter((f) => missing[f].length > 0)
      .map((f) => `${f}: ${missing[f].join(', ')}`);
    log(t(lang, 'profile.showMissing', { items: parts.join('; ') }));
  }
  return 0;
}

function cmdProfileMatch({ projectDir = '.', resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = matchProfiles({ resolved, projectDir });
  if (json) {
    log(JSON.stringify(res, null, 2));
    return 0;
  }
  log(res.detectedTags.length > 0
    ? t(lang, 'profile.matchDetected', { tags: res.detectedTags.join(', ') })
    : t(lang, 'profile.matchNoTags'));
  if (res.matches.length === 0) {
    log(t(lang, 'profile.matchNone'));
    return 0;
  }
  log(t(lang, 'profile.matchHeader'));
  for (const m of res.matches) {
    log(t(lang, 'profile.matchRow', {
      name: m.name,
      score: m.score,
      total: m.matchedTags.length + m.missingTags.length,
      matched: m.matchedTags.join(', '),
      missing: m.missingTags.length ? m.missingTags.join(', ') : '-',
    }));
    if (m.setups.length) log(t(lang, 'profile.matchSetups', { items: m.setups.join(', ') }));
  }
  return 0;
}

// Profil dosyasını yazar: içerik aynıysa dokunmaz; var olan hedefi ezmeyen yedeğe alır (a.json → a.1.json),
// atomik yazar ve tek geri alma kaydı ekler (command: 'profile create').
function writeProfileFile({ target, profilesDir, content, backupBase, now = new Date(), name = null }) {
  if (fs.existsSync(target)) {
    try {
      if (fs.readFileSync(target, 'utf8') === content) return { unchanged: true, backup: null, journal: null };
    } catch {
      // okunamayan hedef üzerine yazılacak (yedeklenebilirse)
    }
  }
  const dirStat = lstatOrNull(profilesDir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
    const e = new Error('profiles directory is not a real directory');
    e.code = 'EPROFILES';
    throw e;
  }
  const existed = fs.existsSync(target);
  let backup = null;
  if (existed && backupBase) {
    const b = backupFile(target, { backupDir: backupBase, segments: ['hub', 'profiles', path.basename(target)] });
    if (!b.backup) {
      const e = new Error(`backup-${b.status}: ${target}`);
      e.code = 'EPROFILES';
      throw e;
    }
    backup = b.backup;
  }
  writeFileAtomic(target, content, 'utf8');
  let journal = null;
  if (backupBase) {
    journal = appendJournal({
      backupDir: backupBase, command: 'profile create', now,
      entries: backup ? [{ original: target, backup }] : [],
      created: existed ? [] : [target],
      extra: name ? { profile: name } : {},
    });
  }
  return { unchanged: false, backup, journal };
}

function cmdProfileCreate({
  name,
  projectDir = '.',
  apply = false,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  backupDir,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (!isValidName(name)) {
    errorLog(t(lang, 'profile.createInvalidName', { name: String(name) }));
    return 1;
  }
  const detectedTags = detectProjectTags(projectDir);
  if (detectedTags.length === 0) {
    errorLog(t(lang, 'profile.createNoTags'));
    return 1;
  }
  const recommendations = buildRecommendations({
    tags: detectedTags,
    config: resolved.config,
    paths: resolved.paths,
  });
  const setups = uniqueStrings(recommendations.map((r) => r.name));
  const rawProfile = {
    version: PROFILE_VERSION,
    name,
    description: `Project profile for ${detectedTags.join(', ')} projects.`,
    tags: detectedTags,
    setups,
    skills: [],
    agents: [],
    mcp: [],
    notes: null,
  };
  const validated = validateProfile(rawProfile, { expectedName: name });
  if (!validated.ok) {
    errorLog(t(lang, 'profile.invalidProfile', { name, error: validated.error }));
    return 1;
  }
  const profile = validated.profile;
  const paths = resolved.paths;
  const profilesDir = profilesDirOf(resolved);
  const target = path.join(profilesDir, `${name}.json`);
  const relFile = `profiles/${name}.json`;
  const targetStat = lstatOrNull(target);
  if (targetStat && targetStat.isSymbolicLink()) {
    errorLog(t(lang, 'profile.createTargetSymlink', { path: relFile }));
    return 1;
  }
  const result = { name, file: relFile, applied: false, backup: null, profile };

  if (!apply) {
    if (json) log(JSON.stringify(result, null, 2));
    else {
      log(t(lang, 'profile.createReady', {
        name,
        tags: profile.tags.join(', '),
        setups: profile.setups.length ? profile.setups.join(', ') : '-',
      }));
      log(t(lang, 'profile.createPreviewHint', { name, dir: projectDir }));
    }
    return 0;
  }

  const content = JSON.stringify(profile, null, 2) + '\n';
  const backupBase = backupDir !== undefined ? backupDir : paths.backupDir;
  let outcome;
  try {
    outcome = writeProfileFile({ target, profilesDir, content, backupBase, name });
  } catch (err) {
    errorLog(t(lang, 'profile.writeFailed', { message: err && err.message ? err.message : String(err) }));
    return 1;
  }
  if (outcome.unchanged) {
    if (json) log(JSON.stringify(result, null, 2));
    else log(t(lang, 'profile.createUnchanged', { path: relFile }));
    return 0;
  }
  result.applied = true;
  result.backup = outcome.backup;
  if (outcome.journal && outcome.journal.ok) result.journal = outcome.journal.id;
  if (json) {
    log(JSON.stringify(result, null, 2));
  } else {
    log(t(lang, 'profile.createWritten', { path: relFile }));
    if (outcome.backup) log(t(lang, 'profile.createBackup', { path: outcome.backup }));
    if (outcome.journal && outcome.journal.ok) log(t(lang, 'setup2.journal', outcome.journal));
  }
  return 0;
}

module.exports = {
  PROFILE_VERSION,
  PROFILE_FIELDS,
  validateProfile,
  collectProfiles,
  missingReferences,
  matchProfiles,
  cmdProfileList,
  cmdProfileShow,
  cmdProfileMatch,
  cmdProfileCreate,
};
