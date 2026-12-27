'use strict';
// wisehub — proje bazlı AI ortamı: .wise/profile.json + project detect/apply/report.
// Sıfır bağımlılık, Node >= 22. apply varsayılan önizlemedir; symlink hedeflerine yazmaz.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { isValidName, loadCatalog, findCatalogEntry } = require('./setups.js');
const { buildInstallPlan, applyInstallPlan, FAILURE_KINDS, actionDetail, lockVerificationActions, logWarnings } = require('./setup-install.js');
const { cmdSync } = require('./sync.js');
const { computeOutdated } = require('./versioning.js');
const { collectProfiles, missingReferences, matchProfiles } = require('./profiles.js');
const { TAG_VOCABULARY, detectProjectTags, buildRecommendations } = require('./scan.js');
const { writeFileAtomic, backupFile, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const PROJECT_PROFILE_VERSION = 1;
const PROJECT_DIR = '.wise';
const PROJECT_FILE = 'profile.json';
const PROJECT_KEYS = ['version', 'profile', 'tags', 'setups', 'skills', 'agents', 'mcp'];

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function normalizeNames(value, field) {
  if (value === undefined) return { ok: true, list: [] };
  if (!Array.isArray(value)) return { ok: false, error: `${field} must be an array` };
  const set = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !isValidName(item)) return { ok: false, error: `Invalid ${field} entry` };
    set.add(item);
  }
  return { ok: true, list: [...set].sort(compareStrings) };
}

function validateProjectProfile(raw) {
  const fail = (error) => ({ ok: false, error });
  if (!isPlainObject(raw)) return fail('Project profile must be a JSON object');
  for (const key of Object.keys(raw)) {
    if (!PROJECT_KEYS.includes(key)) return fail(`Unknown field: ${key}`);
  }
  if (raw.version !== PROJECT_PROFILE_VERSION) return fail('version must be 1');
  if (!isValidName(raw.profile)) return fail('Invalid profile name');
  if (!Array.isArray(raw.tags)) return fail('tags must be an array');
  const tagSet = new Set();
  for (const tag of raw.tags) {
    if (typeof tag !== 'string' || !TAG_VOCABULARY.includes(tag)) return fail(`Unknown tag: ${JSON.stringify(tag)}`);
    tagSet.add(tag);
  }
  const data = {
    version: PROJECT_PROFILE_VERSION,
    profile: raw.profile,
    tags: [...tagSet].sort(compareStrings),
  };
  for (const field of ['setups', 'skills', 'agents', 'mcp']) {
    const r = normalizeNames(raw[field], field);
    if (!r.ok) return fail(r.error);
    data[field] = r.list;
  }
  return { ok: true, data };
}

function readProjectProfile({ projectDir = '.' } = {}) {
  const base = path.resolve(projectDir || '.');
  const file = `${PROJECT_DIR}/${PROJECT_FILE}`;
  const wiseDir = path.join(base, PROJECT_DIR);
  const wiseStat = lstatOrNull(wiseDir);
  if (!wiseStat) return { exists: false, valid: false, data: null, error: null, file };
  if (wiseStat.isSymbolicLink() || !wiseStat.isDirectory()) {
    return { exists: true, valid: false, data: null, error: 'symlink-or-non-directory', file };
  }
  const target = path.join(wiseDir, PROJECT_FILE);
  const targetStat = lstatOrNull(target);
  if (!targetStat) return { exists: false, valid: false, data: null, error: null, file };
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    return { exists: true, valid: false, data: null, error: 'symlink-or-non-regular', file };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { exists: true, valid: false, data: null, error: 'invalid-json', file };
  }
  const validated = validateProjectProfile(raw);
  if (!validated.ok) return { exists: true, valid: false, data: null, error: validated.error, file };
  return { exists: true, valid: true, data: validated.data, error: null, file };
}

function cmdProjectDetect({ projectDir = '.', resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const detectedTags = detectProjectTags(projectDir);
  const matches = matchProfiles({ resolved, projectDir }).matches;
  const localProfile = readProjectProfile({ projectDir });
  const result = { project: projectDir, detectedTags, matches, localProfile };
  if (json) {
    log(JSON.stringify(result, null, 2));
    return 0;
  }
  log(t(lang, 'project.detectHeader', { dir: projectDir }));
  log(detectedTags.length ? t(lang, 'project.detectedTags', { tags: detectedTags.join(', ') }) : t(lang, 'project.noTags'));
  log(t(lang, 'project.matchesHeader', { count: matches.length }));
  for (const m of matches) {
    log(t(lang, 'profile.matchRow', {
      name: m.name,
      score: m.score,
      total: m.matchedTags.length + m.missingTags.length,
      matched: m.matchedTags.join(', '),
      missing: m.missingTags.length ? m.missingTags.join(', ') : '-',
    }));
  }
  let localStatus;
  if (!localProfile.exists) localStatus = t(lang, 'project.localNone');
  else if (localProfile.valid) localStatus = t(lang, 'project.localOk', { name: localProfile.data.profile });
  else localStatus = t(lang, 'project.localInvalid', { error: localProfile.error });
  log(t(lang, 'project.localProfile', { status: localStatus }));
  return 0;
}

function sanitizeInstallAction(a) {
  if (!a || typeof a !== 'object') return null;
  const out = { kind: a.kind };
  for (const field of ['harness', 'name', 'type', 'vars', 'reason', 'error', 'message', 'file']) {
    if (a[field] !== undefined) out[field] = a[field];
  }
  return out;
}

function missingItemsString(missing) {
  const parts = [];
  for (const field of ['setups', 'skills', 'agents', 'mcp']) {
    if (missing && Array.isArray(missing[field]) && missing[field].length > 0) {
      parts.push(`${field}: ${missing[field].join(', ')}`);
    }
  }
  return parts.join('; ');
}

function buildProfileSetupPlans({ profile, resolved, env }) {
  const { setups: catalog } = loadCatalog({ config: resolved.config, paths: resolved.paths });
  const plans = [];
  for (const name of profile.setups || []) {
    const entry = findCatalogEntry(catalog, name);
    if (!entry) return { ok: false, code: 'setup-missing', name };
    const plan = buildInstallPlan({ entry, resolved, env, locked: false });
    plans.push({ name: entry.setup.name, entry, plan });
  }
  return { ok: true, plans };
}

function logProjectSetupActions({ plan, lang, log }) {
  logWarnings(plan.warnings, lang, log);
  for (const a of plan.actions) {
    log(t(lang, 'setup.action', {
      icon: FAILURE_KINDS.has(a.kind) ? '✗' : '•',
      kind: a.kind,
      harness: a.harness ? `[${a.harness}] ` : '',
      name: a.name || '',
      detail: actionDetail(a),
    }));
  }
}

function summarizeSetupPlans({ plans, results, missing, locked, applied, syncCode }) {
  const setups = plans.map((p, i) => {
    const res = results ? results[i] : null;
    return {
      name: p.name,
      source: p.entry.source,
      actions: p.plan.actions.map(sanitizeInstallAction),
      result: res ? {
        done: res.done.map(sanitizeInstallAction),
        failed: res.failed.map(sanitizeInstallAction),
        skipped: res.skipped.map(sanitizeInstallAction),
      } : null,
    };
  });
  const out = { applied, locked, setups, missing };
  if (results) {
    out.failed = setups.reduce((n, s) => n + (s.result ? s.result.failed.length : 0), 0);
    if (syncCode !== undefined) out.syncCode = syncCode;
  }
  return out;
}

function cmdProjectApply({
  profileName,
  projectDir = '.',
  apply = false,
  install = false,
  locked = false,
  env = process.env,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  backupDir,
  syncImpl,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (!isValidName(profileName)) {
    errorLog(t(lang, 'profile.notFound', { name: String(profileName) }));
    return 1;
  }
  const entry = collectProfiles({ resolved }).find((e) => e.name === profileName) || null;
  if (!entry) {
    errorLog(t(lang, 'profile.notFound', { name: profileName }));
    return 1;
  }
  if (!entry.valid) {
    errorLog(t(lang, 'profile.invalidProfile', { name: profileName, error: entry.error }));
    return 1;
  }
  const p = entry.profile;
  const data = {
    version: PROJECT_PROFILE_VERSION,
    profile: p.name,
    tags: p.tags,
    setups: p.setups,
    skills: p.skills,
    agents: p.agents,
    mcp: p.mcp,
  };
  const base = path.resolve(projectDir || '.');
  const wiseDir = path.join(base, PROJECT_DIR);
  const target = path.join(wiseDir, PROJECT_FILE);
  const relFile = `${PROJECT_DIR}/${PROJECT_FILE}`;
  const wiseStat = lstatOrNull(wiseDir);
  if (wiseStat && (wiseStat.isSymbolicLink() || !wiseStat.isDirectory())) {
    errorLog(t(lang, 'project.targetSymlink', { path: PROJECT_DIR }));
    return 1;
  }
  const targetStat = lstatOrNull(target);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    errorLog(t(lang, 'project.targetSymlink', { path: relFile }));
    return 1;
  }

  const result = { project: projectDir, profile: p.name, file: relFile, applied: false, backup: null, data };
  let plans = [];
  let missing = null;
  let missingText = '';
  if (install) {
    const built = buildProfileSetupPlans({ profile: p, resolved, env });
    if (!built.ok) {
      errorLog(t(lang, 'project.installSetupMissing', { name: built.name }));
      return 1;
    }
    plans = built.plans;
    missing = missingReferences({ resolved, profile: p });
    missingText = missingItemsString(missing);
    if (locked) {
      const allActions = plans.flatMap((item) => item.plan.actions);
      const lockFailures = lockVerificationActions({ resolved, actions: allActions });
      if (lockFailures.length > 0) {
        errorLog(t(lang, 'setup.lockedBlocked'));
        for (const a of lockFailures) {
          errorLog(t(lang, 'setup.action', {
            icon: '✗',
            kind: a.kind,
            harness: a.harness ? `[${a.harness}] ` : '',
            name: a.name || '',
            detail: actionDetail(a),
          }));
        }
        return 1;
      }
    }
  }

  if (!apply) {
    if (install) {
      result.install = summarizeSetupPlans({
        plans, results: null, missing, locked, applied: false,
      });
    }
    if (json) log(JSON.stringify(result, null, 2));
    else {
      log(t(lang, 'project.applyReady', { profile: p.name }));
      if (install) {
        for (const item of plans) {
          log(t(lang, 'project.installSetupHeader', { name: item.name, source: item.entry.source }));
          logProjectSetupActions({ plan: item.plan, lang, log });
        }
        if (missingText) log(t(lang, 'project.installMissingRefs', { items: missingText }));
        log(t(lang, 'project.applyPreviewHintInstall', {
          profile: p.name, dir: projectDir, extra: locked ? ' --locked' : '',
        }));
      } else {
        log(t(lang, 'project.applyPreviewHint', { profile: p.name, dir: projectDir }));
      }
    }
    return 0;
  }

  const content = JSON.stringify(data, null, 2) + '\n';
  let unchanged = false;
  if (targetStat) {
    try {
      if (fs.readFileSync(target, 'utf8') === content) unchanged = true;
    } catch {
      // okunamayan hedef yedeklenip üzerine yazılır
    }
  }
  if (unchanged) {
    if (!json && !install) log(t(lang, 'project.applyUnchanged', { path: relFile }));
  } else {
    const baseBackup = backupDir !== undefined ? backupDir : resolved.paths.backupDir;
    try {
      // Ezmeyen yedek (projects/<hash>/profile.json → profile.1.json), atomik yazma, tek geri alma kaydı.
      const hash = crypto.createHash('sha256').update(base).digest('hex').slice(0, 12);
      let backupPath = null;
      if (targetStat) {
        const b = backupFile(target, { backupDir: baseBackup, segments: ['projects', hash, PROJECT_FILE] });
        if (!b.backup) throw new Error(`backup-${b.status}: ${target}`);
        backupPath = b.backup;
      }
      writeFileAtomic(target, content, 'utf8');
      result.backup = backupPath;
      const journal = appendJournal({
        backupDir: baseBackup, command: 'project apply',
        entries: backupPath ? [{ original: target, backup: backupPath }] : [],
        created: targetStat ? [] : [target],
        extra: { profile: p.name, project: base },
      });
      if (journal.ok) result.journal = journal.id;
    } catch (err) {
      errorLog(t(lang, 'project.writeFailed', { message: err && err.message ? err.message : String(err) }));
      return 1;
    }
    result.applied = true;
    if (!json) {
      log(t(lang, 'project.applyWritten', { path: relFile }));
      if (result.backup) log(t(lang, 'project.applyBackup', { path: result.backup }));
    }
  }

  let exitCode = 0;
  if (install) {
    if (!json && unchanged) log(t(lang, 'project.applyUnchanged', { path: relFile }));
    const results = [];
    const applyLog = json ? () => {} : log;
    for (const item of plans) {
      if (!json) log(t(lang, 'project.installSetupHeader', { name: item.name, source: item.entry.source }));
      const res = applyInstallPlan(item.plan, { resolved, log: applyLog });
      results.push(res);
      if (res.failed.length > 0) exitCode = 1;
    }
    try {
      const { recordInstall } = require('./stats.js');
      let installed = 0;
      let failed = 0;
      for (const res of results) {
        installed += res.done.length;
        failed += res.failed.length;
      }
      recordInstall({ resolved, installed, failed, kind: 'project-install' });
    } catch { /* stats are best-effort and opt-in */ }
    let syncCode;
    if (plans.length > 0) {
      syncCode = syncImpl ? syncImpl(resolved) : cmdSync({ resolved, log: applyLog });
      if (syncCode) exitCode = 1;
    }
    if (locked) {
      const drift = computeOutdated({ resolved });
      if (!drift.locked || drift.outdated) {
        errorLog(t(lang, 'setup.lockedDrift'));
        exitCode = 1;
      }
    }
    result.install = summarizeSetupPlans({
      plans, results, missing, locked, applied: true,
      syncCode: plans.length > 0 ? syncCode : undefined,
    });
    if (!json) {
      if (missingText) log(t(lang, 'project.installMissingRefs', { items: missingText }));
      let done = 0;
      let failed = 0;
      let skipped = 0;
      for (const res of results) {
        done += res.done.length;
        failed += res.failed.length;
        skipped += res.skipped.length;
      }
      log(t(lang, 'project.installSummary', { done, failed, skipped }));
    }
  }

  if (json) log(JSON.stringify(result, null, 2));
  return exitCode;
}

function cmdProjectReport({ projectDir = '.', resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const detectedTags = detectProjectTags(projectDir);
  const localProfile = readProjectProfile({ projectDir });
  const matches = matchProfiles({ resolved, projectDir }).matches;
  const recommendations = buildRecommendations({ tags: detectedTags, config: resolved.config, paths: resolved.paths });
  const recommendedSetups = [...new Set(recommendations.map((r) => r.name))].sort(compareStrings);
  let hubProfile = null;
  let profileStatus;
  if (!localProfile.exists) profileStatus = 'none';
  else if (!localProfile.valid) profileStatus = 'invalid';
  else {
    const entry = collectProfiles({ resolved }).find((e) => e.name === localProfile.data.profile) || null;
    if (!entry || !entry.valid) profileStatus = 'not-found';
    else {
      profileStatus = 'ok';
      hubProfile = { profile: entry.profile, missing: missingReferences({ resolved, profile: entry.profile }) };
    }
  }
  const result = { project: projectDir, detectedTags, localProfile, profileStatus, hubProfile, matches, recommendedSetups };
  if (json) {
    log(JSON.stringify(result, null, 2));
    return 0;
  }
  log(t(lang, 'project.reportHeader', { dir: projectDir }));
  log(detectedTags.length ? t(lang, 'project.detectedTags', { tags: detectedTags.join(', ') }) : t(lang, 'project.noTags'));
  let localStatus;
  if (!localProfile.exists) localStatus = t(lang, 'project.localNone');
  else if (localProfile.valid) localStatus = t(lang, 'project.localOk', { name: localProfile.data.profile });
  else localStatus = t(lang, 'project.localInvalid', { error: localProfile.error });
  log(t(lang, 'project.localProfile', { status: localStatus }));
  if (profileStatus === 'not-found') log(t(lang, 'project.hubProfileNotFound', { name: localProfile.data.profile }));
  if (hubProfile) {
    log(t(lang, 'project.hubProfileOk', { name: hubProfile.profile.name }));
    const parts = ['setups', 'skills', 'agents', 'mcp']
      .filter((f) => hubProfile.missing[f] && hubProfile.missing[f].length > 0)
      .map((f) => `${f}: ${hubProfile.missing[f].join(', ')}`);
    if (parts.length) log(t(lang, 'project.hubProfileMissing', { items: parts.join('; ') }));
  }
  log(t(lang, 'project.matchesHeader', { count: matches.length }));
  if (recommendedSetups.length) log(t(lang, 'project.recommendedSetups', { items: recommendedSetups.join(', ') }));
  return 0;
}

module.exports = {
  PROJECT_PROFILE_VERSION,
  PROJECT_DIR,
  PROJECT_FILE,
  validateProjectProfile,
  readProjectProfile,
  cmdProjectDetect,
  cmdProjectApply,
  cmdProjectReport,
};
