'use strict';
// wisehub — katalog öğesi geçmişi: Git commit/tag geçmişi + hub.lock.json + snapshot manifestleri.
// Salt-okunur, çevrimdışı (yalnız yerel git çağrısı). Kırıcı değişiklik uyarıları sezgisel işaretlerdir.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { isValidName } = require('./setups.js');
const { ITEM_TYPES, DEFAULT_STATUS, loadCatalogMetadata } = require('./catalog-meta.js');
const { collectCatalogData } = require('./site.js');
const { collectProfiles } = require('./profiles.js');
const { collectHubFiles, listSnapshotManifests } = require('./snapshot.js');
const {
  readSkillVersion,
  skillFingerprint,
  readHubLock,
  readSkillVersionFromDir,
} = require('./versioning.js');
const { parseSemver } = require('./version.js');
const { t } = require('./messages.js');

const HISTORY_LIMIT_DEFAULT = 20;
const HISTORY_LIMIT_MAX = 100;
const MAX_SNAPSHOT_SCAN = 50;
const TYPE_ALIASES = {
  skill: 'skills', skills: 'skills',
  agent: 'agents', agents: 'agents',
  mcp: 'mcp',
  setup: 'setups', setups: 'setups',
  profile: 'profiles', profiles: 'profiles',
};

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function matchesItemPath(p, type, name) {
  if (type === 'skills') return p.startsWith(`skills/${name}/`);
  if (type === 'agents') return p === `agents/${name}.md`;
  if (type === 'mcp') return p === `mcp/${name}.json`;
  if (type === 'setups') return p === `setups/${name}.json`;
  if (type === 'profiles') return p === `profiles/${name}.json`;
  return false;
}

function itemSpecPath(type, name) {
  if (type === 'skills') return `skills/${name}`;
  if (type === 'agents') return `agents/${name}.md`;
  if (type === 'mcp') return `mcp/${name}.json`;
  if (type === 'setups') return `setups/${name}.json`;
  if (type === 'profiles') return `profiles/${name}.json`;
  return null;
}

function hashEntries(entries) {
  if (!entries || entries.length === 0) return null;
  const sorted = entries.slice().sort((a, b) => compareStrings(a.path, b.path));
  const text = sorted.map((e) => `${e.path}\0${e.sha256 || ''}`).join('\n');
  return sha256Hex(Buffer.from(text, 'utf8'));
}

function snapshotItemHash(manifest, type, name) {
  const entries = (Array.isArray(manifest.files) ? manifest.files : [])
    .filter((f) => f && typeof f.path === 'string' && matchesItemPath(f.path, type, name))
    .map((f) => ({ path: f.path, sha256: f.sha256 }));
  return { hash: hashEntries(entries), files: entries.length };
}

function currentItemHash(resolved, type, name) {
  const hubRoot = resolved && resolved.paths ? resolved.paths.hubRoot : null;
  if (!hubRoot) return { hash: null, files: 0 };
  const entries = [];
  for (const f of collectHubFiles(hubRoot)) {
    if (!matchesItemPath(f.path, type, name)) continue;
    let sha = null;
    try { sha = sha256Hex(fs.readFileSync(f.full)); } catch { sha = 'unreadable'; }
    entries.push({ path: f.path, sha256: sha });
  }
  return { hash: hashEntries(entries), files: entries.length };
}

function snapshotSkillVersion(resolved, id, name) {
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.snapshotsDir !== 'string' || !paths.snapshotsDir) return null;
  const chain = [
    paths.snapshotsDir,
    path.join(paths.snapshotsDir, id),
    path.join(paths.snapshotsDir, id, 'content'),
    path.join(paths.snapshotsDir, id, 'content', 'skills'),
    path.join(paths.snapshotsDir, id, 'content', 'skills', name),
  ];
  for (const p of chain) {
    const st = lstatOrNull(p);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  return readSkillVersionFromDir(path.join(paths.snapshotsDir, id, 'content', 'skills', name));
}

function currentItemNames(resolved) {
  const catalog = collectCatalogData({ resolved });
  const profiles = collectProfiles({ resolved }).filter((e) => e && e.valid).map((e) => e.profile.name);
  const map = {
    skills: new Set(catalog.skills.map((x) => x.name)),
    agents: new Set(catalog.agents.map((x) => x.name)),
    mcp: new Set(catalog.mcp.map((x) => x.name)),
    setups: new Set(catalog.setups.map((x) => x.name)),
    profiles: new Set(profiles),
  };
  return map;
}

function resolveItemRef(resolved, input) {
  if (typeof input !== 'string') return { ok: false, error: 'invalid-item' };
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'invalid-item' };
  const slash = raw.indexOf('/');
  if (slash !== -1) {
    const typeRaw = raw.slice(0, slash).trim().toLowerCase();
    const name = raw.slice(slash + 1).trim();
    const type = TYPE_ALIASES[typeRaw];
    if (!type || !isValidName(name)) return { ok: false, error: 'invalid-item' };
    return { ok: true, type, name };
  }
  if (!isValidName(raw)) return { ok: false, error: 'invalid-item' };
  const names = currentItemNames(resolved);
  const matches = [];
  for (const type of ITEM_TYPES) {
    if (names[type] && names[type].has(raw)) matches.push(`${type}/${raw}`);
  }
  if (matches.length === 1) {
    const [type] = matches[0].split('/');
    return { ok: true, type, name: raw };
  }
  if (matches.length > 1) return { ok: false, error: 'ambiguous', matches };
  return { ok: true, type: 'skills', name: raw };
}

function parseHistoryLimit(raw, defaultValue = HISTORY_LIMIT_DEFAULT) {
  if (raw === undefined || raw === null) return { ok: true, value: defaultValue };
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > HISTORY_LIMIT_MAX) return { ok: false };
    return { ok: true, value: raw };
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return { ok: false };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > HISTORY_LIMIT_MAX) return { ok: false };
  return { ok: true, value };
}

function breakingReasons(subject, changes) {
  const reasons = [];
  if (typeof subject === 'string') {
    if (/\bBREAKING[ -]CHANGE\b|\bBREAKING:/i.test(subject) || /^[A-Za-z0-9_-]+(?:\([^)]*\))?!:/i.test(subject)) {
      reasons.push('commit-marker');
    }
  }
  if (Array.isArray(changes) && changes.some((c) => typeof c.status === 'string' && c.status.startsWith('D'))) {
    reasons.push('item-deleted');
  }
  return reasons;
}

function parseGitLog(stdout) {
  const commits = [];
  if (typeof stdout !== 'string' || !stdout) return commits;
  const records = stdout.split('\x1e');
  for (const record of records) {
    if (!record || !record.trim()) continue;
    const lines = record.replace(/\r\n/g, '\n').split('\n');
    const headerLine = lines[0];
    const fields = headerLine.split('\x1f');
    if (fields.length < 6) continue;
    const [commit, shortCommit, date, author, subject, refsRaw] = fields;
    if (!commit || !shortCommit) continue;
    const refs = String(refsRaw || '').split(',').map((s) => s.trim()).filter(Boolean);
    const changes = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.includes('\t')) continue;
      const parts = line.split('\t');
      const status = String(parts[0] || '').trim();
      if (!status || parts.length < 2) continue;
      if (/^[RC]/.test(status) && parts.length >= 3) {
        changes.push({ status, path: parts[2], oldPath: parts[1] });
      } else {
        changes.push({ status, path: parts[1] });
      }
    }
    const reasons = breakingReasons(subject, changes);
    commits.push({
      commit,
      shortCommit,
      date,
      author,
      subject,
      refs,
      breaking: reasons.length > 0,
      reasons,
      changes,
    });
  }
  return commits;
}

function readGitHistory({ resolved, type, name, limit, gitImpl, defaultGitImpl }) {
  const hubRoot = resolved && resolved.paths ? resolved.paths.hubRoot : null;
  const itemPath = itemSpecPath(type, name);
  if (!hubRoot || !itemPath) return { available: false, error: 'git-failed', commits: [] };
  const runGit = typeof gitImpl === 'function' ? gitImpl : defaultGitImpl;
  if (typeof runGit !== 'function') return { available: false, error: 'git-failed', commits: [] };
  let result;
  try {
    result = runGit([
      '-C', hubRoot,
      '-c', 'core.quotepath=false',
      'log',
      '--format=%x1e%H%x1f%h%x1f%aI%x1f%an%x1f%s%x1f%D',
      '--name-status',
      '-n', String(limit),
      '--', itemPath,
    ]);
  } catch {
    return { available: false, error: 'git-failed', commits: [] };
  }
  const status = result && typeof result.status === 'number' ? result.status : null;
  if (!result || result.error || status !== 0) {
    return { available: false, error: 'git-failed', commits: [] };
  }
  return { available: true, error: null, commits: parseGitLog(result.stdout) };
}

function getItemHistory({ resolved = resolveConfig(), item, limit = HISTORY_LIMIT_DEFAULT, gitImpl, defaultGitImpl, now = new Date() } = {}) {
  const ref = resolveItemRef(resolved, item);
  if (!ref.ok) {
    return {
      ok: false,
      error: ref.error,
      ...(ref.matches ? { matches: ref.matches } : {}),
    };
  }
  const { type, name } = ref;
  const paths = (resolved && resolved.paths) || {};
  const names = currentItemNames(resolved);
  const present = !!(names[type] && names[type].has(name));

  const metaResult = loadCatalogMetadata({ resolved });
  const metaEntry = metaResult.status === 'ok' && metaResult.items[`${type}/${name}`]
    ? metaResult.items[`${type}/${name}`]
    : null;
  const metadata = metaEntry ? { ...metaEntry, status: metaEntry.status || DEFAULT_STATUS } : { status: DEFAULT_STATUS };

  const currentVersion = type === 'skills' ? (present ? readSkillVersion(paths.skillsDir, name) : null) : null;
  const currentHashInfo = currentItemHash(resolved, type, name);
  const current = {
    present,
    version: currentVersion,
    sha256: currentHashInfo.hash,
    metadata,
  };

  // Snapshots (newest first; only those containing the item). Manifestler tek geçişte yüklenir
  // (listSnapshotManifests); MAX_SNAPSHOT_SCAN sınırı artık sessiz değil: truncated/scanned raporlanır.
  const snapshots = [];
  let allManifests = [];
  try { allManifests = listSnapshotManifests({ resolved }); } catch { allManifests = []; }
  const snapshotsTotal = allManifests.length;
  const scanned = allManifests.slice(0, MAX_SNAPSHOT_SCAN);
  const snapshotsTruncated = snapshotsTotal > scanned.length;
  for (const manifest of scanned) {
    const match = snapshotItemHash(manifest, type, name);
    if (match.files === 0) continue;
    const version = type === 'skills' ? snapshotSkillVersion(resolved, manifest.id, name) : null;
    snapshots.push({
      id: manifest.id,
      createdAt: manifest.createdAt,
      label: manifest.label,
      sha256: match.hash,
      version,
    });
  }

  // Lock state (skills mostly).
  const lockRead = readHubLock({ resolved });
  const lockPresent = !!(lockRead && lockRead.exists);
  const lockValid = !!(lockPresent && !lockRead.error && lockRead.lock);
  let lockError = null;
  if (lockRead && lockRead.error) {
    lockError = lockRead.error === 'not-a-regular-file' ? 'unsafe' : 'invalid-json';
  }
  let lockEntry = null;
  let lockState = null;
  if (type === 'skills') {
    if (!lockPresent) lockState = 'missing';
    else if (!lockValid) lockState = 'invalid';
    else {
      const lockedSkills = lockRead.lock && lockRead.lock.skills && typeof lockRead.lock.skills === 'object'
        ? lockRead.lock.skills
        : {};
      if (!Object.prototype.hasOwnProperty.call(lockedSkills, name)) lockState = 'unlocked';
      else {
        const entry = lockedSkills[name];
        lockEntry = {
          version: entry && typeof entry.version === 'string' ? entry.version : null,
          sha256: entry && typeof entry.sha256 === 'string' ? entry.sha256 : null,
        };
        let fp = null;
        try { fp = skillFingerprint(paths.skillsDir, name); } catch { fp = null; }
        lockState = (fp === lockEntry.sha256) ? 'locked' : 'changed';
      }
    }
  }
  current.lockState = lockState;
  const lock = {
    present: lockPresent,
    valid: lockValid,
    error: lockError,
    entry: lockEntry,
    state: lockState,
  };

  const git = readGitHistory({ resolved, type, name, limit, gitImpl, defaultGitImpl });

  // Version timeline: snapshots oldest→newest, then lock, then current.
  const versions = [];
  for (const snap of [...snapshots].reverse()) {
    if (snap.version) versions.push({ source: 'snapshot', version: snap.version, id: snap.id, at: snap.createdAt });
  }
  if (lockEntry && lockEntry.version) versions.push({ source: 'lock', version: lockEntry.version });
  if (currentVersion) versions.push({ source: 'current', version: currentVersion });

  const warnings = [];
  const seenWarnings = new Set();
  const addWarning = (code, extra = {}) => {
    const key = `${code}\0${JSON.stringify(extra)}`;
    if (seenWarnings.has(key)) return;
    seenWarnings.add(key);
    warnings.push({ code, severity: 'warn', ...extra });
  };
  for (let i = 0; i < versions.length; i++) {
    for (let j = i + 1; j < versions.length; j++) {
      if (versions[j].version === versions[i].version) continue;
      const a = parseSemver(versions[i].version);
      const b = parseSemver(versions[j].version);
      if (a && b && a[0] !== b[0]) {
        addWarning('major-version-change', { from: versions[i].version, to: versions[j].version });
      }
      break;
    }
  }
  if (metadata.status === 'deprecated') {
    addWarning('item-deprecated', metadata.replacement ? { replacement: metadata.replacement } : {});
  }
  if (metadata.status === 'quarantined') addWarning('item-quarantined');

  if (!present && snapshots.length === 0 && git.commits.length === 0 && !lockEntry) {
    return { ok: false, error: 'not-found', type, name };
  }

  return {
    ok: true,
    type,
    name,
    item: `${type}/${name}`,
    limit,
    current,
    lock,
    snapshots,
    snapshotsScanned: scanned.length,
    snapshotsTotal,
    snapshotsTruncated,
    git,
    versions,
    warnings,
  };
}

function formatSha(value) {
  if (typeof value !== 'string' || !value) return '-';
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}

function cmdRegistryHistory({
  item,
  limit,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
  gitImpl,
  defaultGitImpl,
  now = new Date(),
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const parsedLimit = parseHistoryLimit(limit);
  if (!parsedLimit.ok) {
    const shown = limit === false ? '--limit' : (limit === '' ? '--limit=' : String(limit));
    errorLog(t(lang, 'registry.history.invalidLimit', { value: shown, max: HISTORY_LIMIT_MAX }));
    return 1;
  }
  const res = getItemHistory({ resolved, item, limit: parsedLimit.value, gitImpl, defaultGitImpl, now });
  if (!res.ok) {
    if (res.error === 'invalid-item') errorLog(t(lang, 'registry.history.invalidItem', { item: String(item || '') }));
    else if (res.error === 'ambiguous') {
      errorLog(t(lang, 'registry.history.ambiguous', { item: String(item || ''), matches: (res.matches || []).join(', ') }));
    } else errorLog(t(lang, 'registry.history.notFound', { item: String(item || '') }));
    return 1;
  }
  if (json) {
    log(JSON.stringify(res, null, 2));
    return 0;
  }
  log(t(lang, 'registry.history.header', {
    type: res.type,
    name: res.name,
    version: res.current.version || '-',
    lock: res.lock.state || (res.lock.present ? (res.lock.valid ? 'present' : 'invalid') : 'missing'),
    snapshots: res.snapshots.length,
  }));
  if (res.versions.length) {
    log(t(lang, 'registry.history.versions', {
      versions: res.versions.map((v) => `${v.version} (${v.source})`).join(', '),
    }));
  }
  if (res.snapshots.length) {
    log(t(lang, 'registry.history.snapshotsHeader'));
    for (const snap of res.snapshots) {
      log(t(lang, 'registry.history.snapshotLine', {
        id: snap.id,
        label: snap.label ? ` — ${snap.label}` : '',
        version: snap.version ? ` v${snap.version}` : '',
        sha: formatSha(snap.sha256),
      }));
    }
  }
  if (res.snapshotsTruncated) {
    log(t(lang, 'registry.history.snapshotsTruncated', {
      count: res.snapshotsTotal - res.snapshotsScanned,
      scanned: res.snapshotsScanned,
    }));
  }
  if (!res.git.available) {
    log(t(lang, 'registry.history.gitUnavailable', { error: res.git.error || 'git-failed' }));
  } else if (res.git.commits.length === 0) {
    log(t(lang, 'registry.history.gitEmpty'));
  } else {
    log(t(lang, 'registry.history.gitHeader', { count: res.git.commits.length }));
    for (const c of res.git.commits) {
      log(t(lang, 'registry.history.gitCommit', {
        shortCommit: c.shortCommit,
        date: c.date,
        subject: c.subject,
        breaking: c.breaking ? ` [breaking: ${c.reasons.join(', ')}]` : '',
        refs: c.refs.length ? ` (${c.refs.join(', ')})` : '',
      }));
      for (const ch of c.changes) {
        log(t(lang, 'registry.history.gitChange', {
          status: ch.status,
          path: ch.path,
          oldPath: ch.oldPath ? ` (from ${ch.oldPath})` : '',
        }));
      }
    }
  }
  for (const w of res.warnings) {
    const detail = w.code === 'major-version-change'
      ? t(lang, 'registry.history.warning.majorVersionChange', { from: w.from, to: w.to })
      : w.code === 'item-deprecated'
        ? t(lang, 'registry.history.warning.itemDeprecated', { replacement: w.replacement || '-' })
        : w.code === 'item-quarantined'
          ? t(lang, 'registry.history.warning.itemQuarantined')
          : w.code;
    log(t(lang, 'registry.history.warningLine', { code: w.code, detail }));
  }
  return 0;
}

module.exports = {
  HISTORY_LIMIT_DEFAULT,
  HISTORY_LIMIT_MAX,
  MAX_SNAPSHOT_SCAN,
  parseHistoryLimit,
  parseGitLog,
  resolveItemRef,
  getItemHistory,
  cmdRegistryHistory,
};
