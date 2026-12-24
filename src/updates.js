'use strict';
// wisehub — updates modülü: upstream check, checkUpdate, cmdCheck, cmdApply.
// Config'e duyarlı (resolveConfig / resolved); legacy modda davranış korunur.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig, isLegacyHubRoot, expandHome } = require('./config.js');
const { scanDir, planSync, executePlan, readLock, defaultBackupDir, collectState } = require('./sync.js');
const { loadCatalogMetadata } = require('./catalog-meta.js');
const { parseSemver, compareSemver } = require('./version.js');
const { t } = require('./messages.js');

function repoFromUrl(url) {
  const m = /github\.com[/:]([^/]+)\/([^/#?]+?)(?:\.git)?(?:[/?#]|$)/.exec(url || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

async function checkUpstream(lockSkills, fetchImpl = fetch) {
  const out = [];
  if (!lockSkills || typeof lockSkills !== 'object' || Array.isArray(lockSkills)) return out;
  for (const [name, e] of Object.entries(lockSkills)) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      out.push({ name, source: null, error: 'geçersiz lock girdisi' });
      continue;
    }
    const rp = repoFromUrl(e.sourceUrl);
    if (!rp) { out.push({ name, source: e.source, error: 'sourceUrl yok/çözülemedi' }); continue; }
    const rel = (e.skillPath || '').split('/').slice(0, -1).join('/'); // ".../SKILL.md" → dizin
    const q = rel ? `&path=${encodeURIComponent(rel + '/')}` : '';
    const url = `https://api.github.com/repos/${rp.owner}/${rp.repo}/commits?per_page=1${q}`;
    try {
      const res = await fetchImpl(url);
      if (res.status === 403 || res.status === 429) { out.push({ name, source: e.source, error: `GitHub API limit (${res.status})` }); continue; }
      if (!res.ok) { out.push({ name, source: e.source, error: `HTTP ${res.status}` }); continue; }
      const data = await res.json();
      const latest = Array.isArray(data) && data[0];
      if (!latest) { out.push({ name, source: e.source, note: 'upstream yolda commit yok' }); continue; }
      const when = latest.commit && latest.commit.committer && latest.commit.committer.date;
      let outdated = false;
      if (e.commit && latest.sha !== e.commit) outdated = true;
      else if (when && e.updatedAt && new Date(when) > new Date(e.updatedAt)) outdated = true;
      out.push({ name, source: e.source, outdated, localUpdatedAt: e.updatedAt, upstreamDate: when, upstreamSha: latest.sha });
    } catch (err) {
      out.push({ name, source: e.source, error: String((err && err.message) || err) });
    }
  }
  return out;
}

const CATALOG_VERSION_FILE_MAX_BYTES = 256 * 1024;
const CATALOG_VERSION_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const CATALOG_VERSION_SOURCE_FILES = ['bmod.toml', 'plugin.json', 'package.json', 'manifest.json', 'skill.json'];

function normalizeVersionValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80 || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

function versionCompareValue(value) {
  const normalized = normalizeVersionValue(value);
  if (!normalized) return null;
  return normalized.replace(/^[vV](?=\d)/, '');
}

function compareReleaseVersions(local, latest) {
  const a = versionCompareValue(local);
  const b = versionCompareValue(latest);
  if (!a || !b) return null;
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa && pb) return compareSemver(a, b);
  if (a.toLowerCase() === b.toLowerCase()) return 0;
  return null;
}

function readRegularFileLimited(file, maxBytes = CATALOG_VERSION_FILE_MAX_BYTES) {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function extractFrontmatterVersion(text) {
  if (typeof text !== 'string') return null;
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) return null;
  const block = normalized.slice(4, end);
  const match = /^[ \t]*version[ \t]*:[ \t]*["']?([^"'\s#]+)["']?/m.exec(block);
  return match ? match[1] : null;
}

function detectSkillVersion(skillDir, relativePrefix) {
  try {
    const st = fs.lstatSync(skillDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  } catch {
    return null;
  }
  for (const fileName of CATALOG_VERSION_SOURCE_FILES) {
    const text = readRegularFileLimited(path.join(skillDir, fileName));
    if (text === null) continue;
    let version = null;
    if (fileName === 'bmod.toml') {
      const match = /^[ \t]*version[ \t]*=[ \t]*["']([^"'\r\n]+)["']/m.exec(text);
      version = match ? match[1].trim() : null;
    } else if (fileName.endsWith('.json')) {
      try {
        const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.version === 'string') {
          version = parsed.version.trim();
        }
      } catch {
        version = null;
      }
    }
    if (!version || !CATALOG_VERSION_RE.test(version)) continue;
    return { version, file: `${relativePrefix}/${fileName}` };
  }
  const skillMd = readRegularFileLimited(path.join(skillDir, 'SKILL.md'));
  if (skillMd !== null) {
    const fmVersion = extractFrontmatterVersion(skillMd);
    if (fmVersion && CATALOG_VERSION_RE.test(fmVersion.trim())) {
      return { version: fmVersion.trim(), file: `${relativePrefix}/SKILL.md` };
    }
  }
  return null;
}

function collectGitHubCatalogSources(metadataItems) {
  const groups = new Map();
  if (!metadataItems || typeof metadataItems !== 'object' || Array.isArray(metadataItems)) return [];
  for (const key of Object.keys(metadataItems).sort()) {
    const meta = metadataItems[key];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue;
    const source = typeof meta.source === 'string' ? meta.source.trim() : '';
    const rp = repoFromUrl(source);
    if (!rp) continue;
    const id = `${rp.owner}/${rp.repo}`.toLowerCase();
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        owner: rp.owner,
        repo: rp.repo,
        source,
        collection: null,
        items: [],
        skills: [],
        sourceVersions: [],
      };
      groups.set(id, group);
    }
    if (!group.collection && typeof meta.collection === 'string' && meta.collection.trim()) {
      group.collection = meta.collection.trim();
    }
    group.items.push(key);
    if (key.startsWith('skills/')) group.skills.push(key.slice('skills/'.length));
    if (typeof meta.sourceVersion === 'string' && meta.sourceVersion.trim()) {
      group.sourceVersions.push(meta.sourceVersion.trim());
    }
  }
  return Array.from(groups.values()).map((group) => ({
    ...group,
    name: group.collection || `${group.owner}/${group.repo}`,
  }));
}

function detectCatalogLocalVersion({ resolved, group }) {
  const explicit = (group.sourceVersions || [])
    .map(normalizeVersionValue)
    .filter(Boolean);
  if (explicit.length) {
    let best = explicit[0];
    for (const candidate of explicit.slice(1)) {
      if (compareReleaseVersions(best, candidate) < 0) best = candidate;
    }
    return { version: versionCompareValue(best) || best, file: 'catalog.json' };
  }
  const skillsDir = resolved && resolved.paths && typeof resolved.paths.skillsDir === 'string'
    ? resolved.paths.skillsDir
    : null;
  if (!skillsDir) return null;
  let best = null;
  for (const skillName of group.skills || []) {
    const found = detectSkillVersion(path.join(skillsDir, skillName), `skills/${skillName}`);
    if (!found) continue;
    if (!best || compareReleaseVersions(best.version, found.version) < 0) best = found;
  }
  if (!best) return null;
  return { version: versionCompareValue(best.version) || best.version, file: best.file };
}

function decodeXmlText(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
      if (entity[0] === '#') {
        const hex = entity[1] && entity[1].toLowerCase() === 'x';
        const code = parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10);
        try { return Number.isFinite(code) ? String.fromCodePoint(code) : match; } catch { return match; }
      }
      return named[entity.toLowerCase()] || match;
    });
}

function extractAtomTag(link, title) {
  const href = typeof link === 'string' ? link : '';
  const match = /\/releases\/tag\/([^/?#]+)/i.exec(href) || /\/tags?\/([^/?#]+)/i.exec(href);
  if (match) {
    let tag = match[1];
    try { tag = decodeURIComponent(tag); } catch {}
    const normalized = normalizeVersionValue(tag);
    if (normalized) return normalized;
  }
  const leading = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(typeof title === 'string' ? title.trim() : '');
  return leading ? normalizeVersionValue(leading[0]) : null;
}

function parseAtomEntries(xml) {
  if (typeof xml !== 'string') return [];
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  const out = [];
  for (const entry of entries) {
    const titleRaw = (/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(entry) || [])[1] || '';
    const updatedRaw = (/<updated\b[^>]*>([\s\S]*?)<\/updated>/i.exec(entry) || [])[1] || '';
    const linkRaw = (/<link\b[^>]*href=["']([^"']+)["']/i.exec(entry) || [])[1] || '';
    const title = decodeXmlText(titleRaw).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    const updated = updatedRaw.trim();
    if (!title) continue;
    const link = decodeXmlText(linkRaw).trim() || null;
    out.push({
      title,
      tag: extractAtomTag(link, title),
      updated: updated && !Number.isNaN(Date.parse(updated)) ? updated : null,
      link,
    });
  }
  return out;
}

async function fetchLatestGitHubRelease(group, fetchImpl, timeoutMs = 8000) {
  const owner = encodeURIComponent(group.owner);
  const repo = encodeURIComponent(group.repo);
  let signal;
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(timeoutMs);
    }
  } catch {
    signal = undefined;
  }
  const get = (url) => {
    const opts = { headers: { Accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.8', 'User-Agent': 'wisehub' } };
    if (signal) opts.signal = signal;
    return fetchImpl(url, opts);
  };
  const readFeed = async (url) => {
    const res = await get(url);
    if (res && (res.status === 403 || res.status === 429)) {
      return { ok: false, error: `GitHub rate limit (${res.status})` };
    }
    if (res && res.status === 404) return { ok: false, error: 'HTTP 404' };
    if (!res || !res.ok) return { ok: false, error: `HTTP ${res ? res.status : '?'}` };
    let text;
    try {
      if (typeof res.text === 'function') text = await res.text();
      else if (typeof res.json === 'function') text = JSON.stringify(await res.json());
      else return { ok: false, error: 'invalid-response' };
    } catch {
      return { ok: false, error: 'invalid-response' };
    }
    return { ok: true, entries: parseAtomEntries(String(text || '')) };
  };
  try {
    const releasesUrl = `https://github.com/${owner}/${repo}/releases.atom`;
    const releases = await readFeed(releasesUrl);
    if (!releases.ok) return releases;
    if (releases.entries.length > 0) {
      const first = releases.entries[0];
      const tag = first.tag || normalizeVersionValue(first.title);
      if (!tag) return { ok: false, error: 'invalid-response' };
      const releaseName = first.title && first.title !== tag
        ? first.title.slice(0, 160)
        : null;
      return { ok: true, tag, releaseName, publishedAt: first.updated || null, kind: 'release' };
    }
    const tagsUrl = `https://github.com/${owner}/${repo}/tags.atom`;
    const tags = await readFeed(tagsUrl);
    if (!tags.ok) return tags;
    if (tags.entries.length === 0) return { ok: true, noRelease: true };
    let best = null;
    for (const entry of tags.entries) {
      const name = entry.tag || normalizeVersionValue(entry.title);
      if (!name) continue;
      if (!best) {
        best = { name, updated: entry.updated || null };
        continue;
      }
      const bestSemver = parseSemver(versionCompareValue(best.name) || '');
      const nameSemver = parseSemver(versionCompareValue(name) || '');
      if (nameSemver && (!bestSemver || compareSemver(versionCompareValue(best.name), versionCompareValue(name)) < 0)) {
        best = { name, updated: entry.updated || null };
      }
    }
    if (!best) return { ok: true, noRelease: true };
    return { ok: true, tag: best.name, releaseName: null, publishedAt: best.updated, kind: 'tag' };
  } catch {
    return { ok: false, error: 'network-error' };
  }
}

async function checkCatalogUpstream({ resolved, fetchImpl = fetch, metadataResult } = {}) {
  const summary = {
    sourcesChecked: 0,
    sourcesOutdated: 0,
    sourceErrors: 0,
    localVersionUnknown: 0,
    noRelease: 0,
  };
  const metadata = metadataResult || loadCatalogMetadata({ resolved: resolved || {} });
  if (!metadata || metadata.status !== 'ok' || !metadata.items) {
    return { sources: [], summary, outdated: false };
  }
  const groups = collectGitHubCatalogSources(metadata.items);
  const sources = [];
  for (const group of groups) {
    const local = detectCatalogLocalVersion({ resolved, group });
    const latest = await fetchLatestGitHubRelease(group, fetchImpl);
    const entry = {
      name: group.name,
      collection: group.collection,
      source: group.source,
      repo: `${group.owner}/${group.repo}`,
      itemCount: group.items.length,
      localVersion: local ? local.version : null,
      localVersionSource: local ? local.file : null,
      latestTag: null,
      latestVersion: null,
      releaseName: null,
      publishedAt: null,
      releaseKind: null,
      status: 'error',
      outdated: false,
      error: null,
    };
    if (latest.ok && latest.noRelease) {
      entry.status = 'no-release';
    } else if (!latest.ok) {
      entry.status = 'error';
      entry.error = latest.error || 'error';
    } else {
      entry.latestTag = latest.tag;
      entry.latestVersion = versionCompareValue(latest.tag) || latest.tag;
      entry.releaseName = latest.releaseName || null;
      entry.publishedAt = latest.publishedAt || null;
      entry.releaseKind = latest.kind || null;
      if (!local) {
        entry.status = 'unknown';
      } else {
        const cmp = compareReleaseVersions(local.version, latest.tag);
        if (cmp === null) {
          entry.status = 'unknown';
        } else if (cmp < 0) {
          entry.status = 'outdated';
          entry.outdated = true;
        } else {
          entry.status = 'current';
        }
      }
    }
    summary.sourcesChecked += 1;
    if (entry.status === 'outdated') summary.sourcesOutdated += 1;
    else if (entry.status === 'error') summary.sourceErrors += 1;
    else if (entry.status === 'unknown') summary.localVersionUnknown += 1;
    else if (entry.status === 'no-release') summary.noRelease += 1;
    sources.push(entry);
  }
  return { sources, summary, outdated: summary.sourcesOutdated > 0 };
}

// Generic version marker parser: finds a `version` key in TOML (`version = "1.2.3"`)
// or YAML (`version: 1.2.3`), plus an optional `lastUpdated` timestamp.
function parseVersionMarker(text) {
  if (typeof text !== 'string') return null;
  const v = /^[ \t]*version[ \t]*[:=][ \t]*["']?([\w.\-]+)["']?/m.exec(text);
  if (!v) return null;
  const u = /lastUpdated[ \t]*[:=][ \t]*["']?([\dT:.\-Z]+)["']?/.exec(text);
  return { version: v[1], lastUpdated: u ? u[1] : null };
}

function checkUpdate(id, def, { homeDir = os.homedir(), runImpl } = {}) {
  if (!runImpl) {
    const { spawnSync } = require('child_process');
    runImpl = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  }
  const d = def || {};
  let local = null;
  if (d.versionFile) {
    try {
      const vf = expandHome(d.versionFile, homeDir);
      if (fs.existsSync(vf)) {
        const v = parseVersionMarker(fs.readFileSync(vf, 'utf8'));
        if (v) local = v;
      }
    } catch {}
  }
  if (!local && d.manifestFile) {
    try {
      const mf = expandHome(d.manifestFile, homeDir);
      if (fs.existsSync(mf)) {
        const m = parseVersionMarker(fs.readFileSync(mf, 'utf8'));
        if (m) local = m;
      }
    } catch {}
  }
  let latest = null, npmError = null;
  if (typeof d.pkg === 'string' && d.pkg.trim().length > 0) {
    try {
      const r = runImpl('npm', ['view', d.pkg, 'version']);
      latest = ((r && r.stdout || '').trim() || null);
      if (r && r.status !== 0) npmError = `npm view exit ${r.status}`;
    } catch (e) { npmError = String((e && e.message) || e); }
  }
  return {
    id,
    local: local ? local.version : null,
    lastUpdated: local ? local.lastUpdated : null,
    latest, npmError,
    outdated: !!(local && latest && local.version !== latest),
  };
}

async function cmdCheck({
  resolved = resolveConfig(), fetchImpl = fetch, runImpl, log = console.log, json = false,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) === 'tr' ? 'tr' : 'en';
  const lock = readLock(resolved.paths.lockFile);
  const hubScan = scanDir(resolved.paths.skillsDir);
  const lockSkills = lock && lock.skills && typeof lock.skills === 'object' && !Array.isArray(lock.skills) ? lock.skills : {};
  const updatable = Object.fromEntries(
    Object.entries(lockSkills).filter(([, e]) => e && typeof e === 'object' && !Array.isArray(e) && e.sourceType !== 'setup')
  );
  const results = await checkUpstream(updatable, fetchImpl);
  const outdated = results.filter(r => r.outdated);
  const errored = results.filter(r => r.error);
  const catalogResult = await checkCatalogUpstream({ resolved, fetchImpl });
  const updates = resolved.config.updates || {};
  const updateResults = [];
  for (const [id, def] of Object.entries(updates)) {
    updateResults.push(checkUpdate(id, def, { homeDir: resolved.paths.home, runImpl }));
  }
  const lockNames = new Set(Object.keys(lockSkills));
  const protectedSet = new Set(resolved.config.protected || []);
  const noSource = [...hubScan.keys()].filter(n => !lockNames.has(n) && !protectedSet.has(n));
  const toolsOutdated = updateResults.filter(u => u.outdated).length;
  const toolErrors = updateResults.filter(u => u.npmError).length;
  const summary = {
    skillsChecked: results.length,
    skillsOutdated: outdated.length,
    skillErrors: errored.length,
    toolsChecked: updateResults.length,
    toolsOutdated,
    toolErrors,
    collectionsChecked: catalogResult.summary.sourcesChecked,
    collectionsOutdated: catalogResult.summary.sourcesOutdated,
    collectionErrors: catalogResult.summary.sourceErrors,
    errors: errored.length + toolErrors + catalogResult.summary.sourceErrors,
  };
  if (json) {
    log(JSON.stringify({
      lock: {
        skills: results,
        summary: { checked: results.length, outdated: outdated.length, errors: errored.length },
      },
      tools: updateResults,
      collections: catalogResult.sources,
      collectionSummary: catalogResult.summary,
      noSource,
      summary,
    }, null, 2));
    return 0;
  }
  log('=== wisehub check (salt-rapor) ===\n');
  log(`Lock'lu skill'ler: ${results.length} · güncel değil: ${outdated.length} · check edilemedi: ${errored.length}`);
  for (const r of outdated) log(`  ⬆ ${r.name} (${r.source}) — yerel: ${r.localUpdatedAt} · upstream: ${r.upstreamDate}`);
  for (const r of errored) log(`  ⚠ ${r.name}: ${r.error}`);
  if (catalogResult.summary.sourcesChecked > 0) {
    log(`\n${t(lang, 'check.catalogHeader', {
      checked: catalogResult.summary.sourcesChecked,
      outdated: catalogResult.summary.sourcesOutdated,
      errors: catalogResult.summary.sourceErrors,
    })}`);
    for (const entry of catalogResult.sources) {
      if (entry.status === 'outdated') {
        const released = entry.publishedAt ? ` (${String(entry.publishedAt).slice(0, 10)})` : '';
        log(t(lang, 'check.catalogOutdated', {
          name: entry.name, source: entry.source, local: entry.localVersion || '?',
          upstream: entry.latestTag || entry.latestVersion || '?', released,
        }));
      } else if (entry.status === 'unknown' && entry.latestTag) {
        log(t(lang, 'check.catalogUnknown', {
          name: entry.name, upstream: entry.latestTag, source: entry.source,
        }));
      } else if (entry.status === 'error') {
        log(t(lang, 'check.catalogError', { name: entry.name, error: entry.error || 'error' }));
      }
    }
  }
  if (noSource.length) log(`\nKaynak kaydı yok (manuel güncelleme): ${noSource.join(', ')}`);
  for (const u of updateResults) {
    log(`\n${u.id}: yerel ${u.local || 'bilinmiyor'}${u.lastUpdated ? ` (${u.lastUpdated.slice(0, 10)})` : ''} · npm latest ${u.latest || (u.npmError ? `? (${u.npmError})` : '?')}${u.outdated ? ' ⬆ GÜNCELLEME VAR' : ''}`);
  }
  if (outdated.length) log(`\nUygulamak için: wisehub apply ${outdated.map(r => r.name).join(' ')}`);
  for (const u of updateResults) {
    if (!u.outdated) continue;
    const def = updates[u.id];
    if (def && typeof def.cmd === 'string' && def.cmd.trim()) {
      log(`\n${u.id} güncellemesi için: wisehub apply --update ${u.id}`);
    }
  }
  return 0;
}

function shellSplit(cmd) {
  // Basit split (tırnak içermeyen komutlar için): "npx some-tool@latest install" → ['npx','some-tool@latest','install']
  return cmd.trim().split(/\s+/);
}

async function cmdApply(names, flags, deps = {}) {
  const resolved = deps.resolved || resolveConfig();
  const legacyRoot = isLegacyHubRoot(resolved.config.hub.root, resolved.paths.home);
  const spawnImpl = deps.spawnImpl || ((cmd, args, opts) => {
    const { spawnSync } = require('child_process');
    return spawnSync(cmd, args || [], { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  });
  const collect = deps.collectStateImpl
    ? () => deps.collectStateImpl(resolved)
    : () => collectState(resolved);
  const backupDir = deps.backupDir !== undefined
    ? deps.backupDir
    : (resolved.paths.backupDir || defaultBackupDir(resolved.paths.home));
  console.log('=== wisehub apply ===');
  // 1) Hub yedeği (güncellenecek skill'ler; isimsiz apply = full update → TÜM hub yedeklenir)
  if (backupDir) {
    const st0 = collect();
    const hub0 = st0.hub || resolved.paths.skillsDir; // test enjeksiyonu: fake state kendi hub yolunu taşır
    if (names.length) {
      for (const n of names) {
        if (st0.hubScan.has(n) && fs.existsSync(path.join(hub0, n))) {
          fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
          console.log(`  yedek: hub/${n}`);
        }
      }
    } else {
      console.log('Full update — tüm hub yedekleniyor');
      for (const [n, e] of st0.hubScan) {
        // Yalnız dir girdileri; symlink'lerin hedefleri zaten başka yerde (yedeklenmez).
        if (e.type !== 'dir' || !fs.existsSync(path.join(hub0, n))) continue;
        fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
        console.log(`  yedek: hub/${n}`);
      }
    }
  }
  // 2) skills CLI update — yalnız legacy kökte
  // Spec "Hata yönetimi": CLI/npm başarısız → stderr yazdır, diğer adımlarla devam et, ÇIKIŞ KODU 1.
  let updateFailed = false;
  if (legacyRoot) {
    const args = ['skills', 'update', '-g', '-y'];
    if (names.length) args.push(...names);
    console.log(`\n$ npx ${args.join(' ')}`);
    const r1 = spawnImpl('npx', args, { stdio: 'inherit' });
    if (r1 && r1.status !== 0) { updateFailed = true; console.error(`skills update exit ${r1.status} — senkron adımı yine çalışacak`); }
  } else {
    console.log('\nskills CLI update atlandı — güncellemeler `hub pull` ile');
  }
  // 3) Yapılandırılmış araç güncellemesi (--update <id>; kullanıcı apply'ı elle çalıştırdı = onay)
  if (flags.update) {
    const id = typeof flags.update === 'string' ? flags.update : null;
    const def = id && resolved.config.updates && resolved.config.updates[id];
    if (def && typeof def.cmd === 'string' && def.cmd.trim()) {
      console.log(`\n$ ${def.cmd}`);
      const parts = shellSplit(def.cmd);
      const r2 = spawnImpl(parts[0], parts.slice(1), { stdio: 'inherit' });
      if (r2 && r2.status !== 0) { updateFailed = true; console.error(`update ${id} exit ${r2.status}`); }
    } else {
      console.error(`Hata: updates.${id || '?'} yapılandırılmamış — --update çalıştırılamıyor`);
      updateFailed = true;
    }
  }
  // 4) Otomatik senkron (güncelleme sonrası dosya/link değişimlerini yakala)
  console.log('\n--- senkron adımı ---');
  const state = collect();
  const hub = state.hub || resolved.paths.skillsDir;
  const protectedSet = new Set(resolved.config.protected || []);
  const { actions } = planSync({ hub, agents: state.agents, hubScan: state.hubScan, protected: protectedSet });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  if (mutating.length) {
    const { failed } = executePlan(actions, { hub, agentsByName: state.agentsByName, backupDir, log: (m) => console.log(m) });
    console.log(`Senkron: ${failed.length ? failed.length + ' başarısız' : 'tamam'} ✓`);
    return (updateFailed || failed.length) ? 1 : 0;
  }
  console.log('Senkron: değişiklik yok ✓');
  return updateFailed ? 1 : 0;
}

module.exports = {
  repoFromUrl, checkUpstream, checkCatalogUpstream, compareReleaseVersions,
  collectGitHubCatalogSources, detectCatalogLocalVersion, fetchLatestGitHubRelease,
  normalizeVersionValue, versionCompareValue,
  parseVersionMarker, checkUpdate, shellSplit, cmdCheck, cmdApply,
};
