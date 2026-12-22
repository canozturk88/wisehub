'use strict';
// wise-skill-hub — opsiyonel yerel registry onay kuyruğu (JSON dosyası, DB yok).
// Tüm mutasyonlar varsayılan olarak önizlemedir; --apply ile yazılır ve mevcut dosyalar yedeklenir.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { isValidName } = require('./setups.js');
const { SECURITY_PATTERNS } = require('./security.js');
const { appendAuditEntry } = require('./audit.js');
const { t } = require('./messages.js');
const {
  MAX_SUBMISSION_BYTES,
  validateSubmission,
  scanSubmission,
  inspectSubmissionTarget,
  writeSubmissionToHub,
  readSubmissionJsonFile,
} = require('./submissions.js');

const QUEUE_VERSION = 1;
const QUEUE_STATUSES = ['pending', 'approved', 'rejected'];
const FILE_ACTIONS = ['created', 'updated', 'unchanged'];
const MAX_QUEUE_ENTRIES = 500;
const MAX_QUEUE_BYTES = 1024 * 1024;
const MAX_NOTE_LENGTH = 500;
const MAX_BY_LENGTH = 80;
const MAX_REASON_LENGTH = 500;
const LIST_DEFAULT = 100;
const LIST_MAX = 500;
const ID_RE = /^sub-\d{8}-\d{6}-[0-9a-f]{8}$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const RECORD_FIELDS = [
  'id', 'createdAt', 'status', 'type', 'name', 'file', 'note', 'submittedBy', 'payload',
  'reviewedAt', 'reviewedBy', 'reason', 'appliedAt', 'applyAction',
];
const HARDCODED_SECRET_PATTERN = SECURITY_PATTERNS.find((p) => p.code === 'security.hardcoded-secret');
const HARDCODED_SECRET_RE = HARDCODED_SECRET_PATTERN ? HARDCODED_SECRET_PATTERN.regex : null;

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

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function toIsoDate(now) {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function isIsoDateString(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
}

function queueFilePath(resolved) {
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.queueFile === 'string' && paths.queueFile) return paths.queueFile;
  if (typeof paths.home === 'string' && paths.home) return path.join(paths.home, '.wise-skill-hub', 'registry-queue.json');
  return null;
}

function normalizeOptionalText(value, max) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > max || CONTROL_RE.test(trimmed)) return { ok: false };
  if (HARDCODED_SECRET_RE && HARDCODED_SECRET_RE.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function invalid(error) {
  return { ok: false, error };
}

function validateRecord(raw) {
  if (!isPlainObject(raw)) return invalid('invalid-record');
  for (const key of Object.keys(raw)) {
    if (!RECORD_FIELDS.includes(key)) return invalid('invalid-record');
  }
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return invalid('invalid-record');
  if (!isIsoDateString(raw.createdAt)) return invalid('invalid-record');
  if (!QUEUE_STATUSES.includes(raw.status)) return invalid('invalid-record');
  if (raw.type !== 'setup' && raw.type !== 'profile') return invalid('invalid-record');
  if (!isValidName(raw.name)) return invalid('invalid-record');
  const expectedFile = `${raw.type === 'setup' ? 'setups' : 'profiles'}/${raw.name}.json`;
  if (raw.file !== expectedFile) return invalid('invalid-record');
  const validated = validateSubmission(raw.payload, { type: raw.type });
  if (!validated.ok || validated.normalized.name !== raw.name) return invalid('invalid-record');

  const note = normalizeOptionalText(raw.note, MAX_NOTE_LENGTH);
  const submittedBy = normalizeOptionalText(raw.submittedBy, MAX_BY_LENGTH);
  const reviewedBy = normalizeOptionalText(raw.reviewedBy, MAX_BY_LENGTH);
  const reason = normalizeOptionalText(raw.reason, MAX_REASON_LENGTH);
  if (!note.ok || !submittedBy.ok || !reviewedBy.ok || !reason.ok) return invalid('invalid-record');

  const reviewedAt = raw.reviewedAt === null || raw.reviewedAt === undefined ? null : raw.reviewedAt;
  const appliedAt = raw.appliedAt === null || raw.appliedAt === undefined ? null : raw.appliedAt;
  const applyAction = raw.applyAction === null || raw.applyAction === undefined ? null : raw.applyAction;
  if (reviewedAt !== null && !isIsoDateString(reviewedAt)) return invalid('invalid-record');
  if (appliedAt !== null && !isIsoDateString(appliedAt)) return invalid('invalid-record');
  if (applyAction !== null && !FILE_ACTIONS.includes(applyAction)) return invalid('invalid-record');

  if (raw.status === 'pending') {
    if (reviewedAt || reviewedBy.value !== null || reason.value !== null || appliedAt || applyAction !== null) {
      return invalid('invalid-record');
    }
  } else if (raw.status === 'rejected') {
    if (!reviewedAt || reason.value === null || appliedAt || applyAction !== null) {
      return invalid('invalid-record');
    }
  } else if (raw.status === 'approved') {
    if (!reviewedAt || !appliedAt || applyAction === null) return invalid('invalid-record');
  }

  return {
    ok: true,
    record: {
      id: raw.id,
      createdAt: raw.createdAt,
      status: raw.status,
      type: raw.type,
      name: raw.name,
      file: raw.file,
      note: note.value,
      submittedBy: submittedBy.value,
      payload: validated.normalized,
      reviewedAt,
      reviewedBy: reviewedBy.value,
      reason: reason.value,
      appliedAt,
      applyAction,
    },
  };
}

function validateQueueData(raw) {
  if (!isPlainObject(raw)) return invalid('invalid-schema');
  for (const key of Object.keys(raw)) {
    if (key !== 'version' && key !== 'submissions') return invalid('invalid-schema');
  }
  if (raw.version !== QUEUE_VERSION) return invalid('invalid-version');
  if (!Array.isArray(raw.submissions) || raw.submissions.length > MAX_QUEUE_ENTRIES) {
    return invalid('invalid-submissions');
  }
  const submissions = [];
  const ids = new Set();
  for (const entry of raw.submissions) {
    const validated = validateRecord(entry);
    if (!validated.ok) return validated;
    if (ids.has(validated.record.id)) return invalid('duplicate-id');
    ids.add(validated.record.id);
    submissions.push(validated.record);
  }
  return { ok: true, submissions };
}

function loadQueue({ resolved } = {}) {
  const file = queueFilePath(resolved);
  if (!file) return { status: 'missing', error: null, submissions: [] };
  const st = lstatOrNull(file);
  if (!st) return { status: 'missing', error: null, submissions: [] };
  if (st.isSymbolicLink() || !st.isFile()) return { status: 'unsafe', error: 'unsafe-file', submissions: [] };
  if (st.size > MAX_QUEUE_BYTES) return { status: 'invalid', error: 'too-large', submissions: [] };
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return { status: 'invalid', error: 'unreadable', submissions: [] };
  }
  if (buf.length > MAX_QUEUE_BYTES) return { status: 'invalid', error: 'too-large', submissions: [] };
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { status: 'invalid', error: 'invalid-json', submissions: [] };
  }
  const validated = validateQueueData(parsed);
  if (!validated.ok) return { status: 'invalid', error: validated.error, submissions: [] };
  return { status: 'ok', error: null, submissions: validated.submissions };
}

function saveQueueState({ resolved, submissions }) {
  const validated = validateQueueData({ version: QUEUE_VERSION, submissions });
  if (!validated.ok) return { ok: false, error: 'invalid-queue' };
  const content = JSON.stringify({ version: QUEUE_VERSION, submissions: validated.submissions }, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_QUEUE_BYTES) return { ok: false, error: 'too-large' };
  const file = queueFilePath(resolved);
  if (!file) return { ok: false, error: 'write-failed' };
  const dir = path.dirname(file);
  const dirStat = lstatOrNull(dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
    return { ok: false, error: 'unsafe-file' };
  }
  if (!dirStat) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return { ok: false, error: 'write-failed' }; }
  }
  const dirAfter = lstatOrNull(dir);
  if (!dirAfter || dirAfter.isSymbolicLink() || !dirAfter.isDirectory()) {
    return { ok: false, error: 'unsafe-file' };
  }
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) return { ok: false, error: 'unsafe-file' };
  let backup = null;
  try {
    if (st) {
      let existing = null;
      try { existing = fs.readFileSync(file, 'utf8'); } catch { existing = null; }
      if (existing === content) return { ok: true, unchanged: true, backup: null };
      const backupBase = resolved && resolved.paths ? resolved.paths.backupDir : null;
      if (typeof backupBase === 'string' && backupBase) {
        for (const p of [backupBase, path.join(backupBase, 'registry')]) {
          const b = lstatOrNull(p);
          if (b && (b.isSymbolicLink() || !b.isDirectory())) return { ok: false, error: 'unsafe-file' };
        }
        const backupDir = path.join(backupBase, 'registry');
        fs.mkdirSync(backupDir, { recursive: true });
        const bd = lstatOrNull(backupDir);
        if (!bd || bd.isSymbolicLink() || !bd.isDirectory()) return { ok: false, error: 'unsafe-file' };
        const backupTarget = path.join(backupDir, 'registry-queue.json');
        const bst = lstatOrNull(backupTarget);
        if (bst && (bst.isSymbolicLink() || !bst.isFile())) return { ok: false, error: 'unsafe-file' };
        fs.copyFileSync(file, backupTarget);
        backup = backupTarget;
      }
    }
    fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  } catch {
    return { ok: false, error: 'write-failed' };
  }
  return { ok: true, unchanged: false, backup };
}

function summarizeSubmission(rec) {
  return {
    id: rec.id,
    createdAt: rec.createdAt,
    status: rec.status,
    type: rec.type,
    name: rec.name,
    file: rec.file,
    note: rec.note,
    submittedBy: rec.submittedBy,
    reviewedAt: rec.reviewedAt,
    reviewedBy: rec.reviewedBy,
    reason: rec.reason,
    appliedAt: rec.appliedAt,
    applyAction: rec.applyAction,
  };
}

function formatIdTimestamp(date) {
  const iso = date.toISOString();
  return iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10) + '-' + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19);
}

function generateSubmissionId(now, existingIds) {
  const base = `sub-${formatIdTimestamp(now)}-`;
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = base + crypto.randomBytes(4).toString('hex');
    if (!existingIds.has(candidate)) return candidate;
  }
  throw new Error('id-generation-failed');
}

function appendQueueAudit({ resolved, now, record, outcome }) {
  const ts = toIsoDate(now);
  appendAuditEntry({
    resolved,
    entry: {
      ts,
      event: 'queue',
      type: record.type,
      name: record.name,
      file: record.file,
      id: record.id,
      status: record.status,
      outcome,
    },
  });
}

function parseQueueLimit(raw, defaultValue = LIST_DEFAULT) {
  if (raw === undefined || raw === null) return { ok: true, value: defaultValue };
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > LIST_MAX) return { ok: false };
    return { ok: true, value: raw };
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return { ok: false };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > LIST_MAX) return { ok: false };
  return { ok: true, value };
}

function displayValue(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function isValidSubmissionId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

function submitQueuePayload({
  resolved,
  raw,
  type = null,
  note = null,
  submittedBy = null,
  apply = false,
  now = new Date(),
} = {}) {
  if (type === false || type === '') return { ok: false, error: 'invalid-type', value: '--type' };
  if (type !== null && type !== undefined && typeof type !== 'string') {
    return { ok: false, error: 'invalid-type', value: String(type) };
  }
  if (note === false) return { ok: false, error: 'invalid-note' };
  if (submittedBy === false) return { ok: false, error: 'invalid-by' };
  const normalizedNote = normalizeOptionalText(note, MAX_NOTE_LENGTH);
  if (!normalizedNote.ok) return { ok: false, error: 'invalid-note' };
  const normalizedBy = normalizeOptionalText(submittedBy, MAX_BY_LENGTH);
  if (!normalizedBy.ok) return { ok: false, error: 'invalid-by' };

  const validated = validateSubmission(raw, { type: type === null || type === undefined ? null : type });
  if (!validated.ok) {
    if (validated.error === 'invalid-type') return { ok: false, error: 'invalid-type', value: String(type) };
    return { ok: false, error: 'invalid', detail: validated.error };
  }
  const scan = scanSubmission(validated.normalized);
  if (!scan.ok) return { ok: false, error: 'security-blocked', security: scan };
  const target = inspectSubmissionTarget(resolved, validated.type, validated.normalized.name);
  const fileRel = `${validated.type === 'setup' ? 'setups' : 'profiles'}/${validated.normalized.name}.json`;
  if (!target.ok) return { ok: false, error: 'unsafe-target', file: fileRel };
  const queue = loadQueue({ resolved });
  if (queue.status === 'unsafe') return { ok: false, error: 'queue-unsafe', detail: queue.error || 'unsafe-file' };
  if (queue.status === 'invalid') return { ok: false, error: 'queue-invalid', detail: queue.error || 'invalid' };
  if (queue.submissions.length >= MAX_QUEUE_ENTRIES) return { ok: false, error: 'queue-full' };

  const base = {
    applied: false,
    action: 'submit',
    type: validated.type,
    name: validated.normalized.name,
    file: fileRel,
    security: scan,
    submission: null,
  };
  if (!apply) return { ok: true, ...base };

  const nowDate = now instanceof Date ? now : new Date(now);
  const existingIds = new Set(queue.submissions.map((s) => s.id));
  let id;
  try {
    id = generateSubmissionId(nowDate, existingIds);
  } catch (err) {
    return { ok: false, error: 'save-failed', detail: err && err.message ? err.message : String(err) };
  }
  const record = {
    id,
    createdAt: toIsoDate(nowDate),
    status: 'pending',
    type: validated.type,
    name: validated.normalized.name,
    file: fileRel,
    note: normalizedNote.value,
    submittedBy: normalizedBy.value,
    payload: validated.normalized,
    reviewedAt: null,
    reviewedBy: null,
    reason: null,
    appliedAt: null,
    applyAction: null,
  };
  const nextSubmissions = [...queue.submissions, record];
  const precheck = validateQueueData({ version: QUEUE_VERSION, submissions: nextSubmissions });
  if (!precheck.ok) return { ok: false, error: 'save-failed', detail: precheck.error };
  const size = Buffer.byteLength(JSON.stringify({ version: QUEUE_VERSION, submissions: nextSubmissions }, null, 2) + '\n', 'utf8');
  if (size > MAX_QUEUE_BYTES) return { ok: false, error: 'too-large' };
  const saved = saveQueueState({ resolved, submissions: nextSubmissions });
  if (!saved.ok) {
    if (saved.error === 'too-large') return { ok: false, error: 'too-large' };
    return { ok: false, error: 'save-failed', detail: saved.error };
  }
  appendQueueAudit({ resolved, now: nowDate, record, outcome: 'submitted' });
  return {
    ok: true,
    ...base,
    applied: true,
    submission: summarizeSubmission(record),
  };
}

function submitQueueErrorToLog(lang, errorLog, res, file) {
  switch (res.error) {
    case 'invalid-type':
      errorLog(t(lang, 'registry.submit.invalidType', { value: res.value || '--type' }));
      break;
    case 'invalid-note':
      errorLog(t(lang, 'registry.submit.invalidNote', { max: MAX_NOTE_LENGTH }));
      break;
    case 'invalid-by':
      errorLog(t(lang, 'registry.submit.invalidBy', { max: MAX_BY_LENGTH }));
      break;
    case 'invalid':
      errorLog(t(lang, 'registry.submit.invalid', { detail: res.detail || 'invalid' }));
      break;
    case 'security-blocked': {
      const codes = [...new Set((res.security && res.security.findings ? res.security.findings : [])
        .filter((f) => f.severity === 'high' || f.severity === 'medium').map((f) => f.code))].join(', ');
      errorLog(t(lang, 'registry.submit.securityBlocked', { codes }));
      break;
    }
    case 'unsafe-target':
      errorLog(t(lang, 'registry.submit.unsafeTarget', { file: res.file || String(file || '') }));
      break;
    case 'queue-unsafe':
      errorLog(t(lang, 'registry.queue.unsafeFile', { error: res.detail || 'unsafe-file' }));
      break;
    case 'queue-invalid':
      errorLog(t(lang, 'registry.queue.invalidFile', { error: res.detail || 'invalid' }));
      break;
    case 'queue-full':
      errorLog(t(lang, 'registry.queue.full', { max: MAX_QUEUE_ENTRIES }));
      break;
    case 'too-large':
      errorLog(t(lang, 'registry.queue.tooLarge', { max: Math.floor(MAX_QUEUE_BYTES / 1024) }));
      break;
    case 'save-failed':
      errorLog(t(lang, 'registry.queue.saveFailed', { error: res.detail || 'write-failed' }));
      break;
    default:
      errorLog(t(lang, 'registry.queue.genericError'));
  }
}

function cmdRegistrySubmit({
  file,
  type = null,
  note = null,
  by = null,
  apply = false,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  if (type === false || type === '') {
    errorLog(t(lang, 'registry.submit.invalidType', { value: '--type' }));
    return 1;
  }
  if (type !== null && type !== undefined && typeof type !== 'string') {
    errorLog(t(lang, 'registry.submit.invalidType', { value: String(type) }));
    return 1;
  }
  if (note === false) {
    errorLog(t(lang, 'registry.submit.invalidNote', { max: MAX_NOTE_LENGTH }));
    return 1;
  }
  if (by === false) {
    errorLog(t(lang, 'registry.submit.invalidBy', { max: MAX_BY_LENGTH }));
    return 1;
  }
  if (!normalizeOptionalText(note, MAX_NOTE_LENGTH).ok) {
    errorLog(t(lang, 'registry.submit.invalidNote', { max: MAX_NOTE_LENGTH }));
    return 1;
  }
  if (!normalizeOptionalText(by, MAX_BY_LENGTH).ok) {
    errorLog(t(lang, 'registry.submit.invalidBy', { max: MAX_BY_LENGTH }));
    return 1;
  }
  const read = readSubmissionJsonFile(file);
  if (!read.ok) {
    if (read.error === 'missing') errorLog(t(lang, 'registry.submit.fileMissing', { path: String(file || '') }));
    else if (read.error === 'unsafe-file' || read.error === 'unreadable') errorLog(t(lang, 'registry.submit.fileUnsafe', { path: String(file || '') }));
    else if (read.error === 'too-large') errorLog(t(lang, 'registry.submit.fileTooLarge', { max: Math.floor(MAX_SUBMISSION_BYTES / 1024) }));
    else errorLog(t(lang, 'registry.submit.invalidJson'));
    return 1;
  }
  const res = submitQueuePayload({
    resolved,
    raw: read.value,
    type,
    note,
    submittedBy: by,
    apply,
    now,
  });
  if (!res.ok) {
    submitQueueErrorToLog(lang, errorLog, res, file);
    return 1;
  }
  if (json) {
    log(JSON.stringify(res, null, 2));
    return 0;
  }
  log(t(lang, 'registry.submit.securitySummary', {
    high: res.security.high, medium: res.security.medium, low: res.security.low,
  }));
  if (!res.applied) log(t(lang, 'registry.submit.preview', { file: String(file) }));
  else log(t(lang, 'registry.submit.queued', { id: res.submission.id, file: res.file }));
  return 0;
}

function cmdRegistryQueueList({
  status = null,
  limit,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const lang = langOf(resolved);
  let statusFilter = null;
  if (status !== null && status !== undefined && status !== false && status !== '') {
    if (typeof status !== 'string' || !QUEUE_STATUSES.includes(status.trim().toLowerCase())) {
      errorLog(t(lang, 'registry.queue.invalidStatus', { value: String(status) }));
      return 1;
    }
    statusFilter = status.trim().toLowerCase();
  } else if (status === false || status === '') {
    errorLog(t(lang, 'registry.queue.invalidStatus', { value: '--status' }));
    return 1;
  }
  const parsedLimit = parseQueueLimit(limit === undefined ? undefined : limit);
  if (!parsedLimit.ok) {
    const shown = limit === false ? '--limit' : (limit === '' ? '--limit=' : String(limit));
    errorLog(t(lang, 'registry.queue.invalidLimit', { value: shown, max: LIST_MAX }));
    return 1;
  }
  const queue = loadQueue({ resolved });
  if (queue.status === 'unsafe' || queue.status === 'invalid') {
    errorLog(queue.status === 'unsafe'
      ? t(lang, 'registry.queue.unsafeFile', { error: queue.error || 'unsafe-file' })
      : t(lang, 'registry.queue.invalidFile', { error: queue.error || 'invalid' }));
    return 1;
  }
  const filtered = queue.submissions
    .filter((rec) => !statusFilter || rec.status === statusFilter)
    .slice()
    .sort((a, b) => compareStrings(b.createdAt, a.createdAt) || compareStrings(b.id, a.id));
  const total = filtered.length;
  const shown = filtered.slice(0, parsedLimit.value).map(summarizeSubmission);
  if (json) {
    log(JSON.stringify({ total, limit: parsedLimit.value, status: statusFilter, submissions: shown }, null, 2));
    return 0;
  }
  if (total === 0) {
    log(t(lang, 'registry.queue.empty'));
    return 0;
  }
  log(t(lang, 'registry.queue.listHeader', { count: shown.length, total }));
  for (const rec of shown) {
    log(t(lang, 'registry.queue.listRow', {
      id: rec.id,
      status: rec.status,
      type: rec.type,
      name: rec.name,
      by: rec.submittedBy ? ` · ${rec.submittedBy}` : '',
      note: rec.note ? ` — ${rec.note}` : '',
    }));
  }
  return 0;
}

function cmdRegistryQueueShow({
  id,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const lang = langOf(resolved);
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    errorLog(t(lang, 'registry.queue.invalidId', { id: String(id || '') }));
    return 1;
  }
  const queue = loadQueue({ resolved });
  if (queue.status === 'unsafe' || queue.status === 'invalid') {
    errorLog(queue.status === 'unsafe'
      ? t(lang, 'registry.queue.unsafeFile', { error: queue.error || 'unsafe-file' })
      : t(lang, 'registry.queue.invalidFile', { error: queue.error || 'invalid' }));
    return 1;
  }
  const record = queue.submissions.find((s) => s.id === id);
  if (!record) {
    errorLog(t(lang, 'registry.queue.notFound', { id }));
    return 1;
  }
  if (json) {
    log(JSON.stringify({ submission: record }, null, 2));
    return 0;
  }
  log(t(lang, 'registry.queue.showHeader', { id: record.id, status: record.status }));
  for (const field of ['type', 'name', 'file', 'createdAt', 'note', 'submittedBy', 'reviewedAt', 'reviewedBy', 'reason', 'appliedAt', 'applyAction']) {
    log(t(lang, 'registry.queue.showField', { field, value: displayValue(record[field]) }));
  }
  log(t(lang, 'registry.queue.showPayload'));
  log(JSON.stringify(record.payload, null, 2));
  return 0;
}

function decideQueueSubmission({ resolved, id, action, reason = null, by = null, apply = false, now = new Date() } = {}) {
  const lang = langOf(resolved);
  if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, error: 'invalid-id' };
  if (by === false || reason === false) {
    return { ok: false, error: by === false ? 'invalid-by' : 'invalid-reason' };
  }
  const normalizedBy = normalizeOptionalText(by, MAX_BY_LENGTH);
  if (!normalizedBy.ok) return { ok: false, error: 'invalid-by' };
  const normalizedReason = normalizeOptionalText(reason, MAX_REASON_LENGTH);
  if (!normalizedReason.ok) return { ok: false, error: 'invalid-reason' };
  if (action === 'reject' && normalizedReason.value === null) return { ok: false, error: 'invalid-reason' };

  const queue = loadQueue({ resolved });
  if (queue.status === 'unsafe') return { ok: false, error: 'queue-unsafe', detail: queue.error || 'unsafe-file' };
  if (queue.status === 'invalid') return { ok: false, error: 'queue-invalid', detail: queue.error || 'invalid' };
  const index = queue.submissions.findIndex((s) => s.id === id);
  if (index === -1) return { ok: false, error: 'not-found' };
  const record = queue.submissions[index];
  if (record.status !== 'pending') return { ok: false, error: 'already-decided', status: record.status };

  const nowDate = now instanceof Date ? now : new Date(now);
  const ts = toIsoDate(nowDate);

  if (action === 'reject') {
    if (!apply) {
      return {
        ok: true,
        applied: false,
        action: 'reject',
        id: record.id,
        status: record.status,
        willStatus: 'rejected',
        type: record.type,
        name: record.name,
        file: record.file,
        reason: normalizedReason.value,
        reviewedBy: normalizedBy.value,
        reviewedAt: null,
        backup: null,
        lang,
      };
    }
    const updated = {
      ...record,
      status: 'rejected',
      reviewedAt: ts,
      reviewedBy: normalizedBy.value,
      reason: normalizedReason.value,
    };
    const nextSubmissions = queue.submissions.map((s, i) => (i === index ? updated : s));
    const saved = saveQueueState({ resolved, submissions: nextSubmissions });
    if (!saved.ok) return { ok: false, error: 'save-failed', detail: saved.error };
    appendQueueAudit({ resolved, now: nowDate, record: updated, outcome: 'rejected' });
    return {
      ok: true,
      applied: true,
      action: 'reject',
      id: updated.id,
      status: 'rejected',
      type: updated.type,
      name: updated.name,
      file: updated.file,
      reason: updated.reason,
      reviewedBy: updated.reviewedBy,
      decidedAt: ts,
      backup: null,
      submission: summarizeSubmission(updated),
      lang,
    };
  }

  // Approve: revalidate payload, enforce static security scan, inspect target safely.
  const revalidated = validateSubmission(record.payload, { type: record.type });
  if (!revalidated.ok) return { ok: false, error: 'invalid-payload', detail: revalidated.error };
  const scan = scanSubmission(revalidated.normalized);
  if (!scan.ok) return { ok: false, error: 'security-blocked', security: scan };
  const target = inspectSubmissionTarget(resolved, record.type, record.name);
  if (!target.ok) return { ok: false, error: 'unsafe-target', file: record.file };
  const content = JSON.stringify(revalidated.normalized, null, 2) + '\n';
  let fileAction = 'created';
  if (target.targetStat) {
    let same = false;
    try { same = fs.readFileSync(target.target, 'utf8') === content; } catch { same = false; }
    fileAction = same ? 'unchanged' : 'updated';
  }

  if (!apply) {
    return {
      ok: true,
      applied: false,
      action: 'approve',
      id: record.id,
      status: record.status,
      willStatus: 'approved',
      type: record.type,
      name: record.name,
      file: record.file,
      fileAction,
      security: scan,
      backup: null,
      reviewedBy: normalizedBy.value,
      reviewedAt: null,
      lang,
    };
  }

  const writeRes = writeSubmissionToHub({ resolved, type: record.type, normalized: revalidated.normalized });
  if (!writeRes.ok) {
    if (writeRes.error === 'unsafe-target') return { ok: false, error: 'unsafe-target', file: record.file };
    return { ok: false, error: 'write-failed', detail: writeRes.error };
  }
  const updated = {
    ...record,
    status: 'approved',
    reviewedAt: ts,
    reviewedBy: normalizedBy.value,
    reason: normalizedReason.value,
    appliedAt: ts,
    applyAction: writeRes.action,
  };
  const nextSubmissions = queue.submissions.map((s, i) => (i === index ? updated : s));
  const saved = saveQueueState({ resolved, submissions: nextSubmissions });
  if (!saved.ok) return { ok: false, error: 'save-failed', detail: saved.error };
  appendQueueAudit({ resolved, now: nowDate, record: updated, outcome: 'approved' });
  return {
    ok: true,
    applied: true,
    action: 'approve',
    id: updated.id,
    status: 'approved',
    type: updated.type,
    name: updated.name,
    file: updated.file,
    fileAction: writeRes.action,
    security: scan,
    backup: writeRes.backup,
    reviewedBy: updated.reviewedBy,
    decidedAt: ts,
    submission: summarizeSubmission(updated),
    lang,
  };
}

function reportDecisionError(lang, errorLog, res, id) {
  switch (res.error) {
    case 'invalid-id':
      errorLog(t(lang, 'registry.queue.invalidId', { id: String(id || '') }));
      break;
    case 'not-found':
      errorLog(t(lang, 'registry.queue.notFound', { id: String(id || '') }));
      break;
    case 'already-decided':
      errorLog(t(lang, 'registry.queue.alreadyDecided', { id: String(id || ''), status: res.status || '?' }));
      break;
    case 'invalid-reason':
      errorLog(t(lang, 'registry.queue.invalidReason', { max: MAX_REASON_LENGTH }));
      break;
    case 'invalid-by':
      errorLog(t(lang, 'registry.submit.invalidBy', { max: MAX_BY_LENGTH }));
      break;
    case 'queue-unsafe':
      errorLog(t(lang, 'registry.queue.unsafeFile', { error: res.detail || 'unsafe-file' }));
      break;
    case 'queue-invalid':
      errorLog(t(lang, 'registry.queue.invalidFile', { error: res.detail || 'invalid' }));
      break;
    case 'security-blocked': {
      const codes = [...new Set((res.security && res.security.findings ? res.security.findings : [])
        .filter((f) => f.severity === 'high' || f.severity === 'medium').map((f) => f.code))].join(', ');
      errorLog(t(lang, 'registry.submit.securityBlocked', { codes }));
      break;
    }
    case 'unsafe-target':
      errorLog(t(lang, 'registry.submit.unsafeTarget', { file: res.file || String(id || '') }));
      break;
    case 'invalid-payload':
      errorLog(t(lang, 'registry.submit.invalid', { detail: res.detail || 'invalid' }));
      break;
    case 'save-failed':
      errorLog(t(lang, 'registry.queue.saveFailed', { error: res.detail || 'write-failed' }));
      break;
    case 'write-failed':
      errorLog(t(lang, 'registry.queue.writeFailed', { error: res.detail || 'write-failed' }));
      break;
    default:
      errorLog(t(lang, 'registry.queue.genericError'));
  }
}

function logDecisionResult({ lang, log, json, res }) {
  if (json) {
    const payload = { ...res };
    delete payload.lang;
    log(JSON.stringify(payload, null, 2));
    return;
  }
  if (res.action === 'approve') {
    if (!res.applied) {
      log(t(lang, 'registry.queue.approvePreviewLine', {
        id: res.id, type: res.type, name: res.name, file: res.file, fileAction: res.fileAction,
      }));
      log(t(lang, 'registry.submit.securitySummary', {
        high: res.security.high, medium: res.security.medium, low: res.security.low,
      }));
      log(t(lang, 'registry.queue.previewApprove', { id: res.id }));
    } else {
      log(t(lang, 'registry.queue.approved', { id: res.id, file: res.file, fileAction: res.fileAction }));
      log(t(lang, 'registry.submit.securitySummary', {
        high: res.security.high, medium: res.security.medium, low: res.security.low,
      }));
      if (res.backup) log(t(lang, 'registry.queue.backupLine', { backup: res.backup }));
    }
  } else if (res.action === 'reject') {
    if (!res.applied) {
      log(t(lang, 'registry.queue.rejectPreviewLine', {
        id: res.id, type: res.type, name: res.name, reason: res.reason,
      }));
      log(t(lang, 'registry.queue.previewReject', { id: res.id }));
    } else {
      log(t(lang, 'registry.queue.rejected', { id: res.id, reason: res.reason }));
    }
  }
}

function cmdRegistryQueueApprove({
  id,
  reason = null,
  by = null,
  apply = false,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const res = decideQueueSubmission({ resolved, id, action: 'approve', reason, by, apply, now });
  if (!res.ok) {
    reportDecisionError(lang, errorLog, res, id);
    return 1;
  }
  logDecisionResult({ lang, log, json, res });
  return 0;
}

function cmdRegistryQueueReject({
  id,
  reason,
  by = null,
  apply = false,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const res = decideQueueSubmission({ resolved, id, action: 'reject', reason, by, apply, now });
  if (!res.ok) {
    reportDecisionError(lang, errorLog, res, id);
    return 1;
  }
  logDecisionResult({ lang, log, json, res });
  return 0;
}

module.exports = {
  QUEUE_VERSION,
  QUEUE_STATUSES,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_BYTES,
  MAX_NOTE_LENGTH,
  MAX_BY_LENGTH,
  MAX_REASON_LENGTH,
  LIST_MAX,
  validateQueueData,
  loadQueue,
  saveQueueState,
  parseQueueLimit,
  isValidSubmissionId,
  summarizeSubmission,
  submitQueuePayload,
  decideQueueSubmission,
  cmdRegistrySubmit,
  cmdRegistryQueueList,
  cmdRegistryQueueShow,
  cmdRegistryQueueApprove,
  cmdRegistryQueueReject,
};
