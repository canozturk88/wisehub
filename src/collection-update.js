'use strict';
// wisehub — güvenli koleksiyon güncelleme: GitHub tag arşivinden skill dosyalarını
// önizleme → yedek → yazma akışıyla günceller. Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { resolveConfig } = require('./config.js');
const { loadCatalogMetadata } = require('./catalog-meta.js');
const { t } = require('./messages.js');
const {
  collectGitHubCatalogSources,
  detectCatalogLocalVersion,
  fetchLatestGitHubRelease,
  versionCompareValue,
  compareReleaseVersions,
} = require('./updates.js');

const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_ARCHIVE_UNCOMPRESSED = 120 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ARCHIVE_TIMEOUT_MS = 30000;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isSafeRelativePath(rel) {
  if (typeof rel !== 'string' || !rel) return false;
  if (rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  const parts = rel.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..');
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

function chooseArchiveSkillDir(index, skillName) {
  const candidates = index.dirs.get(skillName) || [];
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

function ensureSafeParentDirs(skillDir, rel) {
  const parts = rel.split('/').slice(0, -1);
  let current = skillDir;
  for (const part of parts) {
    current = path.join(current, part);
    const st = lstatOrNull(current);
    if (!st) {
      fs.mkdirSync(current);
    } else if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Object.assign(new Error('unsafe-target'), { code: 'unsafe-target' });
    }
  }
}

function publicPlan(plan) {
  const out = {
    ok: plan.ok,
    collection: plan.collection,
    tag: plan.tag,
    archive: plan.archive,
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
      return item;
    }),
    summary: plan.summary,
    applied: false,
    backupDir: null,
    catalog: null,
    warnings: [],
  };
  return out;
}

function buildCollectionUpdatePlan({ resolved, group, local, latest, entries, protectedSet = new Set() }) {
  const index = indexArchiveSkills(entries);
  const skillsDir = resolved.paths.skillsDir;
  const skillPlans = [];
  for (const skillName of (group.skills || []).slice().sort()) {
    const relPath = `skills/${skillName}`;
    const skillDir = path.join(skillsDir, skillName);
    const base = {
      name: skillName,
      path: relPath,
      status: 'skipped',
      addedFiles: [],
      changedFiles: [],
      unchanged: 0,
      localExtra: 0,
      reason: null,
      error: null,
      ops: [],
    };
    if (protectedSet.has(skillName)) {
      base.reason = 'protected';
      skillPlans.push(base);
      continue;
    }
    const archiveDir = chooseArchiveSkillDir(index, skillName);
    if (!archiveDir) {
      base.status = 'not-found';
      base.reason = 'not-in-archive';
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
    const archiveFiles = skillFilesFromArchive(index, archiveDir);
    if (archiveFiles.size === 0) {
      base.status = 'error';
      base.error = 'empty-archive-skill';
      skillPlans.push(base);
      continue;
    }
    for (const [rel, archiveEntry] of archiveFiles) {
      const localEntry = localScan.files.get(rel);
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
    for (const rel of localScan.files.keys()) {
      if (!archiveFiles.has(rel)) base.localExtra += 1;
    }
    base.addedFiles.sort();
    base.changedFiles.sort();
    base.status = base.ops.length > 0 ? 'changed' : 'unchanged';
    base.archiveDir = archiveDir;
    skillPlans.push(base);
  }
  const summary = {
    skills: skillPlans.length,
    updated: skillPlans.filter((s) => s.status === 'changed').length,
    unchanged: skillPlans.filter((s) => s.status === 'unchanged').length,
    notFound: skillPlans.filter((s) => s.status === 'not-found').length,
    skipped: skillPlans.filter((s) => s.status === 'skipped').length,
    errors: skillPlans.filter((s) => s.status === 'error').length,
    added: skillPlans.reduce((n, s) => n + s.addedFiles.length, 0),
    changed: skillPlans.reduce((n, s) => n + s.changedFiles.length, 0),
    filesUnchanged: skillPlans.reduce((n, s) => n + s.unchanged, 0),
    localExtra: skillPlans.reduce((n, s) => n + s.localExtra, 0),
  };
  return {
    ok: summary.errors === 0 && (summary.skills - summary.notFound - summary.skipped) > 0,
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
  };
}

function updateCatalogSourceVersions({ resolved, group, skillNames, latestVersion, apply, backupDir }) {
  const file = resolved.paths.catalogFile || (resolved.paths.hubRoot ? path.join(resolved.paths.hubRoot, 'catalog.json') : null);
  if (!file) return { ok: true, changed: false };
  const st = lstatOrNull(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'catalog-unsafe' };
  let raw;
  let data;
  try {
    raw = fs.readFileSync(file, 'utf8');
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, error: 'catalog-invalid' };
  }
  if (!data || typeof data !== 'object' || !data.items || typeof data.items !== 'object') {
    return { ok: false, error: 'catalog-invalid' };
  }
  let changed = false;
  for (const name of skillNames) {
    const key = `skills/${name}`;
    const entry = data.items[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (entry.sourceVersion !== latestVersion) {
      entry.sourceVersion = latestVersion;
      changed = true;
    }
  }
  if (!apply || !changed) return { ok: true, changed };
  if (!backupDir) return { ok: false, error: 'backup-missing' };
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const backupFile = path.join(backupDir, 'catalog.json');
    if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, raw);
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  } catch {
    return { ok: false, error: 'catalog-write-failed' };
  }
  return { ok: true, changed };
}

function applyCollectionPlan({ resolved, plan, group, latestVersion, backupDir }) {
  const skillsDir = resolved.paths.skillsDir;
  const slug = collectionSlug(group);
  const collectionBackupRoot = path.join(backupDir, 'collections', slug);
  let backupUsed = null;
  const changedSkills = [];
  for (const skill of plan.skills) {
    if (!skill.ops || skill.ops.length === 0) continue;
    const skillDir = path.join(skillsDir, skill.name);
    const rootStat = lstatOrNull(skillDir);
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      skill.status = 'error';
      skill.error = 'unsafe-skill-dir';
      continue;
    }
    const unsafe = skill.ops.filter((op) => !validateWriteTarget(skillDir, op.rel));
    if (unsafe.length > 0) {
      skill.status = 'error';
      skill.error = 'unsafe-target';
      skill.reason = unsafe[0].rel;
      continue;
    }
    try {
      const backupSkillDir = path.join(collectionBackupRoot, skill.name);
      fs.mkdirSync(path.dirname(backupSkillDir), { recursive: true });
      fs.cpSync(skillDir, backupSkillDir, { recursive: true });
      backupUsed = backupDir;
      for (const op of skill.ops) {
        const target = path.join(skillDir, ...op.rel.split('/'));
        ensureSafeParentDirs(skillDir, op.rel);
        fs.writeFileSync(target, op.data);
        if (op.mode && process.platform !== 'win32') {
          try { fs.chmodSync(target, op.mode & 0o777); } catch {}
        }
      }
      changedSkills.push(skill.name);
    } catch (err) {
      skill.status = 'error';
      skill.error = err && err.code === 'unsafe-target' ? 'unsafe-target' : 'write-failed';
    }
  }
  plan.summary.errors = plan.skills.filter((s) => s.status === 'error').length;
  plan.summary.updated = plan.skills.filter((s) => s.status === 'changed').length;
  plan.summary.unchanged = plan.skills.filter((s) => s.status === 'unchanged').length;
  const catalog = updateCatalogSourceVersions({
    resolved,
    group,
    skillNames: changedSkills,
    latestVersion,
    apply: true,
    backupDir,
  });
  const planPublic = publicPlan(plan);
  planPublic.applied = true;
  planPublic.backupDir = backupUsed;
  planPublic.catalog = catalog;
  if (changedSkills.length === 0) planPublic.warnings.push('no-file-changes');
  if (!catalog.ok) {
    planPublic.ok = false;
    planPublic.error = catalog.error;
  } else if (plan.summary.errors > 0) {
    planPublic.ok = false;
    planPublic.error = 'write-failed';
  }
  return planPublic;
}

async function planCollectionUpdate({
  resolved = resolveConfig(), name, fetchImpl = fetch,
  maxArchiveBytes = MAX_ARCHIVE_BYTES,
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
  const plan = buildCollectionUpdatePlan({ resolved, group, local, latest, entries, protectedSet });
  plan.archive = { bytes: archive.bytes, files: entries.length };
  plan.latestTag = latest.tag;
  plan.latestVersion = versionCompareValue(latest.tag) || latest.tag;
  plan.publishedAt = latest.publishedAt || null;
  plan.releaseName = latest.releaseName || null;
  plan._group = group;
  return plan;
}

async function cmdCollectionUpdate({
  resolved = resolveConfig(), name, apply = false, json = false,
  fetchImpl = fetch, log = console.log, errorLog = console.error,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) === 'tr' ? 'tr' : 'en';
  const plan = await planCollectionUpdate({ resolved, name, fetchImpl });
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
      errorLog(t(lang, 'collection.error', {
        name: name || '?',
        error,
      }));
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
      log(t(lang, 'collection.version', {
        local: plan.collection.localVersion || 'unknown',
        latest: plan.latestTag || '?',
      }));
      log(t(lang, 'collection.summary', plan.summary));
      for (const skill of plan.skills) {
        if (skill.status === 'changed') {
          log(t(lang, 'collection.skillChanged', {
            path: skill.path, added: skill.addedFiles.length, changed: skill.changedFiles.length, unchanged: skill.unchanged,
          }));
        } else if (skill.status === 'unchanged') {
          log(t(lang, 'collection.skillUnchanged', { path: skill.path, unchanged: skill.unchanged, extra: skill.localExtra }));
        } else if (skill.status === 'not-found') {
          log(t(lang, 'collection.skillNotFound', { path: skill.path }));
        } else if (skill.status === 'skipped') {
          log(t(lang, 'collection.skillSkipped', { path: skill.path, reason: skill.reason || 'skipped' }));
        } else if (skill.status === 'error') {
          log(t(lang, 'collection.skillError', { path: skill.path, error: skill.error || 'error' }));
        }
      }
      log(t(lang, 'collection.previewHint', { name: plan.collection.name }));
    }
    return plan.ok ? 0 : 1;
  }
  const backupDir = resolved.paths.backupDir;
  const applied = applyCollectionPlan({
    resolved,
    plan,
    group: plan._group,
    latestVersion: plan.latestVersion,
    backupDir,
  });
  if (json) {
    log(JSON.stringify(applied, null, 2));
  } else if (applied.ok) {
    log(t(lang, 'collection.applied', {
      name: applied.collection.name,
      count: applied.summary.updated,
      backup: applied.backupDir || '-',
      version: plan.latestVersion,
    }));
    if (Array.isArray(applied.warnings) && applied.warnings.includes('no-file-changes')) {
      log(t(lang, 'collection.noChanges', {
        name: applied.collection.name,
        local: applied.collection.localVersion || 'unknown',
      }));
    }
  } else {
    errorLog(t(lang, 'collection.error', { name: name || '?', error: applied.error || 'update-failed' }));
  }
  return applied.ok ? 0 : 1;
}

module.exports = {
  MAX_ARCHIVE_BYTES,
  parseTarGz,
  fetchCollectionArchive,
  planCollectionUpdate,
  cmdCollectionUpdate,
};
