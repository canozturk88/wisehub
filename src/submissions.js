'use strict';
// wise-skill-hub — registry gönderimleri: setup/profile doğrulama, statik güvenlik taraması, güvenli hub yazımı.
// Sıfır bağımlılık, Node >= 22. Bulgular yalnız kod/önem/alan içerir; ham değerler asla raporlanmaz.
const fs = require('fs');
const path = require('path');
const { validateSetup, isValidName } = require('./setups.js');
const { validateProfile } = require('./profiles.js');
const { SECURITY_PATTERNS } = require('./security.js');

const SUBMISSION_TYPES = ['setup', 'profile'];
const MAX_SUBMISSION_BYTES = 64 * 1024;
const TEXT_PATTERNS = SECURITY_PATTERNS.filter((p) => p.scope === 'text');
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function inferSubmissionType(raw) {
  if (isPlainObject(raw) && Object.prototype.hasOwnProperty.call(raw, 'version')) return 'profile';
  return 'setup';
}

function validateSubmission(raw, { type = null } = {}) {
  let chosen = type;
  if (chosen !== null && chosen !== undefined) {
    if (typeof chosen !== 'string') return { ok: false, error: 'invalid-type' };
    chosen = chosen.trim().toLowerCase();
    if (!SUBMISSION_TYPES.includes(chosen)) return { ok: false, error: 'invalid-type' };
  } else {
    chosen = inferSubmissionType(raw);
  }
  if (chosen === 'setup') {
    try {
      const normalized = validateSetup(raw);
      return { ok: true, type: 'setup', normalized };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }
  const nameCandidate = isPlainObject(raw) && isValidName(raw.name) ? raw.name : null;
  const validated = validateProfile(raw, { expectedName: nameCandidate });
  if (!validated.ok) return { ok: false, error: validated.error };
  return { ok: true, type: 'profile', normalized: validated.profile };
}

function scanStringValue(value, field, findings, seen) {
  for (const pattern of TEXT_PATTERNS) {
    if (!pattern.regex.test(value)) continue;
    const key = `${field}\0${pattern.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ severity: pattern.severity, code: pattern.code, field: field || '(value)' });
  }
}

function scanSubmission(payload) {
  const findings = [];
  const seen = new Set();
  const walk = (value, field) => {
    if (typeof value === 'string') {
      scanStringValue(value, field, findings, seen);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${field}[${index}]`));
    } else if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        walk(value[key], field ? `${field}.${key}` : key);
      }
    }
  };
  walk(payload, '');
  findings.sort((a, b) =>
    (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    || compareStrings(a.field, b.field)
    || compareStrings(a.code, b.code));
  const summary = { high: 0, medium: 0, low: 0 };
  for (const finding of findings) {
    if (Object.prototype.hasOwnProperty.call(summary, finding.severity)) summary[finding.severity] += 1;
  }
  return {
    ok: summary.high === 0 && summary.medium === 0,
    high: summary.high,
    medium: summary.medium,
    low: summary.low,
    findings,
  };
}

function targetInfo(resolved, type, name) {
  const paths = (resolved && resolved.paths) || {};
  const dirName = type === 'setup' ? 'setups' : type === 'profile' ? 'profiles' : null;
  if (!dirName || !isValidName(name)) return { ok: false, error: 'unsafe-target' };
  const dir = dirName === 'setups' ? paths.setupsDir : paths.profilesDir;
  if (typeof dir !== 'string' || !dir) return { ok: false, error: 'unsafe-target' };
  return {
    ok: true,
    dir,
    dirName,
    target: path.join(dir, `${name}.json`),
    file: `${dirName}/${name}.json`,
    relParts: ['hub', dirName, `${name}.json`],
  };
}

function inspectSubmissionTarget(resolved, type, name) {
  const info = targetInfo(resolved, type, name);
  if (!info.ok) return info;
  const dirStat = lstatOrNull(info.dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
    return { ok: false, error: 'unsafe-target' };
  }
  const targetStat = lstatOrNull(info.target);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    return { ok: false, error: 'unsafe-target' };
  }
  return { ...info, targetStat };
}

function ensureBackupDirSafe(resolved) {
  const backupBase = resolved && resolved.paths ? resolved.paths.backupDir : null;
  if (typeof backupBase !== 'string' || !backupBase) return { ok: false, error: 'unsafe-target' };
  const chain = [backupBase, path.join(backupBase, 'hub')];
  for (const p of chain) {
    const st = lstatOrNull(p);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return { ok: false, error: 'unsafe-target' };
  }
  return { ok: true, base: backupBase };
}

function writeSubmissionToHub({ resolved, type, normalized }) {
  const name = normalized && typeof normalized.name === 'string' ? normalized.name : '';
  const info = inspectSubmissionTarget(resolved, type, name);
  if (!info.ok) return { ok: false, error: 'unsafe-target', status: 409 };
  const content = JSON.stringify(normalized, null, 2) + '\n';
  if (info.targetStat) {
    try {
      if (fs.readFileSync(info.target, 'utf8') === content) {
        return { ok: true, status: 200, file: info.file, action: 'unchanged', backup: null };
      }
    } catch {
      // okunamayan düzenli hedef yedeklenip üzerine yazılır
    }
  }
  let backup = null;
  try {
    if (info.targetStat) {
      const backupCheck = ensureBackupDirSafe(resolved);
      if (!backupCheck.ok) return { ok: false, error: 'unsafe-target', status: 409 };
      const backupDir = path.join(backupCheck.base, ...info.relParts.slice(0, 2));
      fs.mkdirSync(backupDir, { recursive: true });
      const dirAfter = lstatOrNull(backupDir);
      if (!dirAfter || dirAfter.isSymbolicLink() || !dirAfter.isDirectory()) {
        return { ok: false, error: 'unsafe-target', status: 409 };
      }
      const backupTarget = path.join(backupDir, info.relParts[2]);
      const bst = lstatOrNull(backupTarget);
      if (bst && (bst.isSymbolicLink() || !bst.isFile())) {
        return { ok: false, error: 'unsafe-target', status: 409 };
      }
      fs.copyFileSync(info.target, backupTarget);
      backup = backupTarget;
    }
    fs.mkdirSync(info.dir, { recursive: true });
    const dirAfter = lstatOrNull(info.dir);
    if (!dirAfter || dirAfter.isSymbolicLink() || !dirAfter.isDirectory()) {
      return { ok: false, error: 'unsafe-target', status: 409 };
    }
    const tAfter = lstatOrNull(info.target);
    if (tAfter && (tAfter.isSymbolicLink() || !tAfter.isFile())) {
      return { ok: false, error: 'unsafe-target', status: 409 };
    }
    fs.writeFileSync(info.target, content, 'utf8');
  } catch {
    return { ok: false, error: 'write-failed', status: 500 };
  }
  return {
    ok: true,
    status: 201,
    file: info.file,
    action: info.targetStat ? 'updated' : 'created',
    backup,
  };
}

function readSubmissionJsonFile(file) {
  if (typeof file !== 'string' || !file) return { ok: false, error: 'missing' };
  const st = lstatOrNull(file);
  if (!st) return { ok: false, error: 'missing' };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'unsafe-file' };
  if (st.size > MAX_SUBMISSION_BYTES) return { ok: false, error: 'too-large' };
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return { ok: false, error: 'unreadable' };
  }
  if (buf.length > MAX_SUBMISSION_BYTES) return { ok: false, error: 'too-large' };
  let raw;
  try {
    raw = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
  return { ok: true, value: raw };
}

module.exports = {
  SUBMISSION_TYPES,
  MAX_SUBMISSION_BYTES,
  inferSubmissionType,
  validateSubmission,
  scanSubmission,
  inspectSubmissionTarget,
  writeSubmissionToHub,
  readSubmissionJsonFile,
};
