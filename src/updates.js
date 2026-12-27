'use strict';
// wisehub — updates modülü: upstream check, checkUpdate, cmdCheck, cmdApply.
// Config'e duyarlı (resolveConfig / resolved); legacy modda davranış korunur.
// Ağ çağrıları: istek başına timeout + sınırlı eşzamanlılık + User-Agent (+ isteğe bağlı GITHUB_TOKEN).
// Token asla yazdırılmaz/loglanmaz. Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig, isLegacyHubRoot, expandHome, loadJsonFile } = require('./config.js');
const { scanDir, planSync, executePlan, readLock, defaultBackupDir, collectState } = require('./sync.js');
const { loadCatalogMetadata } = require('./catalog-meta.js');
const { parseSemver, compareSemver } = require('./version.js');
const { runSync, runShell } = require('./spawn.js');
const { writeJsonAtomic } = require('./safe-write.js');
const { t } = require('./messages.js');

const UPSTREAM_TIMEOUT_MS = 8000;
const UPSTREAM_CONCURRENCY = 4;
const NPM_VIEW_TIMEOUT_MS = 15000;
const CLI_PKG_NAME = 'wisehub';
const CLI_TOOL_ID = 'wisehub-cli';
const CLI_UPDATE_COMMAND = 'npm install -g wisehub@latest';
const CHECK_CACHE_FILE = 'check-cache.json';
const CHECK_CACHE_MAX_BYTES = 256 * 1024;
const DEFAULT_IF_STALE_HOURS = 24;
// skills CLI'ye verilebilecek skill adı: komut satırı enjeksiyonuna kapalı karakter kümesi.
const SKILL_CLI_NAME_RE = /^[A-Za-z0-9._@/-]+$/;
const SKILLS_CLI_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

function langOf(resolved) {
  return resolved && resolved.config && resolved.config.lang === 'tr' ? 'tr' : 'en';
}

// Dil verilmediyse (ör. versioning.js çağrısı) etkin config'ten okunur; okunamazsa İngilizce.
function defaultLang() {
  try {
    return langOf(resolveConfig());
  } catch {
    return 'en';
  }
}

// --- GitHub ---

// Yalnız gerçek GitHub konumları: https://github.com/<o>/<r>, git@github.com:<o>/<r>, ssh://git@github.com/<o>/<r>.
// `https://evil-github.com/a/b` gibi benzer alan adları çözülmez (anchored).
const GITHUB_REPO_RE = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#]|$)/i;

function repoFromUrl(url) {
  const m = GITHUB_REPO_RE.exec(typeof url === 'string' ? url.trim() : '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

function githubToken(env = process.env) {
  const raw = env && typeof env === 'object' ? env.GITHUB_TOKEN : null;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/** İstek başlıkları: Accept + User-Agent (+ isteğe bağlı Bearer token). Token hiçbir çıktıya girmez. */
function githubHeaders(accept, token = null) {
  const headers = { Accept: accept, 'User-Agent': 'wisehub' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function timeoutSignal(ms) {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isTimeoutError(err) {
  if (!err) return false;
  return err.name === 'AbortError' || err.name === 'TimeoutError' || err.code === 'ABORT_ERR' || err.code === 'ETIMEDOUT';
}

/** Öğeleri en fazla `limit` eşzamanlı işçiyle işler; sonuçlar giriş sırasını korur. */
async function mapLimit(items, limit, worker) {
  const list = Array.from(items || []);
  const out = new Array(list.length);
  if (!list.length) return out;
  const max = Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : 1, list.length));
  let next = 0;
  const runners = Array.from({ length: max }, async () => {
    while (next < list.length) {
      const index = next;
      next += 1;
      out[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return out;
}

function timeoutCode(err) {
  return isTimeoutError(err) ? 'timeout' : 'error';
}

/**
 * Lock'taki skill'ler için GitHub commits API'siyle upstream kontrolü.
 * Seçenekler (ek): { lang, token, timeoutMs, concurrency }.
 * Hata/not metinleri t(lang) ile üretilir; ayrıca kararlı `errorCode` alanı taşır.
 */
async function checkUpstream(lockSkills, fetchImpl = fetch, {
  lang = null, token = githubToken(), timeoutMs = UPSTREAM_TIMEOUT_MS, concurrency = UPSTREAM_CONCURRENCY,
} = {}) {
  const out = [];
  if (!lockSkills || typeof lockSkills !== 'object' || Array.isArray(lockSkills)) return out;
  const language = lang || defaultLang();
  const say = (key, params) => t(language, key, params || {});
  const entries = Object.entries(lockSkills);
  const results = await mapLimit(entries, concurrency, async ([name, e]) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      return { name, source: null, error: say('check.skillError.invalid-lock-entry'), errorCode: 'invalid-lock-entry' };
    }
    const rp = repoFromUrl(e.sourceUrl);
    if (!rp) return { name, source: e.source, error: say('check.skillError.source-unresolved'), errorCode: 'source-unresolved' };
    const rel = (e.skillPath || '').split('/').slice(0, -1).join('/'); // ".../SKILL.md" → dizin
    const q = rel ? `&path=${encodeURIComponent(rel + '/')}` : '';
    const url = `https://api.github.com/repos/${rp.owner}/${rp.repo}/commits?per_page=1${q}`;
    const opts = { headers: githubHeaders('application/vnd.github+json', token), signal: timeoutSignal(timeoutMs) };
    try {
      const res = await fetchImpl(url, opts);
      if (!res || res.status === 403 || res.status === 429) {
        const status = res ? res.status : '?';
        return { name, source: e.source, error: say('check.skillError.rate-limit', { status }), errorCode: 'rate-limit' };
      }
      if (!res.ok) return { name, source: e.source, error: say('check.skillError.http', { status: res.status }), errorCode: 'http' };
      const data = await res.json();
      const latest = Array.isArray(data) && data[0];
      if (!latest) return { name, source: e.source, note: say('check.skillNote.no-commits'), noteCode: 'no-commits' };
      const when = latest.commit && latest.commit.committer && latest.commit.committer.date;
      let outdated = false;
      if (e.commit && latest.sha !== e.commit) outdated = true;
      else if (when && e.updatedAt && new Date(when) > new Date(e.updatedAt)) outdated = true;
      return { name, source: e.source, outdated, localUpdatedAt: e.updatedAt, upstreamDate: when, upstreamSha: latest.sha };
    } catch (err) {
      const code = timeoutCode(err);
      return {
        name,
        source: e.source,
        error: code === 'timeout' ? say('check.skillError.timeout') : String((err && err.message) || err),
        errorCode: code,
      };
    }
  });
  return results;
}

/**
 * Bir tag'in commit SHA'sını çözer (GET /repos/<o>/<r>/commits/<tag>).
 * Sonuç: { ok: true, sha } | { ok: false, error }. Hata kodları kısa ve güvenlidir (token/URL içermez).
 */
async function resolveTagSha({ owner, repo, tag, fetchImpl = fetch, token = githubToken(), timeoutMs = UPSTREAM_TIMEOUT_MS } = {}) {
  const ref = String(tag || '').split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${ref}`;
  const opts = { headers: githubHeaders('application/vnd.github+json', token), signal: timeoutSignal(timeoutMs) };
  try {
    const res = await fetchImpl(url, opts);
    if (res && (res.status === 403 || res.status === 429)) return { ok: false, error: `GitHub rate limit (${res.status})` };
    if (res && res.status === 404) return { ok: false, error: 'HTTP 404' };
    if (!res || !res.ok) return { ok: false, error: `HTTP ${res ? res.status : '?'}` };
    const data = await res.json();
    const sha = data && typeof data.sha === 'string' && /^[0-9a-f]{7,64}$/i.test(data.sha) ? data.sha.toLowerCase() : null;
    if (!sha) return { ok: false, error: 'invalid-response' };
    return { ok: true, sha };
  } catch (err) {
    return { ok: false, error: isTimeoutError(err) ? 'timeout' : 'network-error' };
  }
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

// Yalnız düzenli, symlink olmayan ve boyutu sınırlı dosyayı okur; aksi halde null.
function readRegularFileLimited(file, maxBytes = CATALOG_VERSION_FILE_MAX_BYTES) {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * SKILL.md frontmatter sürümü: önce üst düzey `version:`, sonra `metadata:` alt anahtarı
 * (Agent Skills spec'i sürümü metadata.version altında taşır).
 */
function extractFrontmatterVersion(text) {
  const block = frontmatterBlock(text);
  if (!block) return null;
  const direct = /^[ \t]*version[ \t]*:[ \t]*["']?([^"'\s#]+)["']?/m.exec(block);
  if (direct) return direct[1];
  const meta = /^metadata:[ \t]*\r?\n((?:[ \t]+[^\n]*\n?)*)/m.exec(block);
  if (meta) {
    const nested = /^[ \t]+version[ \t]*:[ \t]*["']?([^"'\s#]+)["']?/m.exec(meta[1]);
    if (nested) return nested[1];
  }
  return null;
}

function frontmatterBlock(text) {
  if (typeof text !== 'string') return null;
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) return null;
  return normalized.slice(4, end);
}

/** SKILL.md frontmatter `description` (tek satır, `>`/`|` katlanmış veya çok satırlı tırnaklı). */
function extractFrontmatterDescription(text) {
  const block = frontmatterBlock(text);
  if (!block) return null;
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^description[ \t]*:[ \t]*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const first = m[1].trim();
    const strip = (s) => s.replace(/^["']+|["']+$/g, '').trim();
    if (first === '>' || first === '|' || first === '>-' || first === '|-' || first === '>+' || first === '|+') {
      const folded = [];
      for (let j = i + 1; j < lines.length && /^[ \t]+/.test(lines[j]); j += 1) folded.push(lines[j].trim());
      return folded.join(' ');
    }
    if ((first.startsWith('"') && !first.endsWith('"')) || (first.startsWith("'") && !first.endsWith("'"))) {
      const quote = first[0];
      const parts = [first];
      for (let j = i + 1; j < lines.length; j += 1) {
        parts.push(lines[j].trim());
        if (lines[j].trim().endsWith(quote)) break;
      }
      return strip(parts.join(' '));
    }
    return strip(first) || null;
  }
  return null;
}

// Sürüm önceliği: SKILL.md frontmatter (version / metadata.version) → bmod.toml → plugin.json → package.json → manifest.json → skill.json.
// (Eski sıra: diğer dosyalar önceydi; `"version": "0.0.0"` yer tutucusu kalıcı yanlış "outdated" üretiyordu.)
function detectSkillVersion(skillDir, relativePrefix) {
  try {
    const st = fs.lstatSync(skillDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  } catch {
    return null;
  }
  const skillMd = readRegularFileLimited(path.join(skillDir, 'SKILL.md'));
  if (skillMd !== null) {
    const fmVersion = extractFrontmatterVersion(skillMd);
    if (fmVersion && CATALOG_VERSION_RE.test(fmVersion.trim())) {
      return { version: fmVersion.trim(), file: `${relativePrefix}/SKILL.md` };
    }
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

/**
 * Koleksiyonun yerel sürümü. Başlık (version) üye skill'lerin en yükseği olarak kalır;
 * ek `perSkill` alanı skill başına algılanan sürümü taşır (kardeş skill'lerin geride kalmasını göstermek için).
 */
function detectCatalogLocalVersion({ resolved, group }) {
  const explicit = (group.sourceVersions || [])
    .map(normalizeVersionValue)
    .filter(Boolean);
  if (explicit.length) {
    let best = explicit[0];
    for (const candidate of explicit.slice(1)) {
      if (compareReleaseVersions(best, candidate) < 0) best = candidate;
    }
    return { version: versionCompareValue(best) || best, file: 'catalog.json', perSkill: null };
  }
  const skillsDir = resolved && resolved.paths && typeof resolved.paths.skillsDir === 'string'
    ? resolved.paths.skillsDir
    : null;
  if (!skillsDir) return null;
  let best = null;
  const perSkill = [];
  for (const skillName of group.skills || []) {
    const found = detectSkillVersion(path.join(skillsDir, skillName), `skills/${skillName}`);
    perSkill.push(found
      ? { name: skillName, localVersion: versionCompareValue(found.version) || found.version, file: found.file }
      : { name: skillName, localVersion: null, file: null });
    if (!found) continue;
    if (!best || compareReleaseVersions(best.version, found.version) < 0) best = found;
  }
  if (!best) return null;
  return { version: versionCompareValue(best.version) || best.version, file: best.file, perSkill };
}

/** Skill başına durum: current | outdated | unknown (en yeni tag'e göre). */
function collectionSkillStatuses({ local, latestTag, skillNames = [] }) {
  const perSkill = Array.isArray(local && local.perSkill) && local.perSkill.length ? local.perSkill : null;
  if (!perSkill) {
    // Katalog sourceVersion: tüm skill'ler aynı beyan edilen sürümde sayılır.
    if (!local || !skillNames.length) return [];
    const cmp = compareReleaseVersions(local.version, latestTag);
    const status = cmp === null ? 'unknown' : cmp < 0 ? 'outdated' : 'current';
    return skillNames.slice().sort().map((name) => ({ name, localVersion: local.version, file: local.file, status }));
  }
  return perSkill.map((s) => {
    const cmp = s.localVersion ? compareReleaseVersions(s.localVersion, latestTag) : null;
    return { name: s.name, localVersion: s.localVersion, file: s.file, status: cmp === null ? 'unknown' : cmp < 0 ? 'outdated' : 'current' };
  });
}

function skillsBehind(statuses) {
  const names = (statuses || []).filter((s) => s.status === 'outdated').map((s) => s.name);
  return { count: names.length, names };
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
  const signal = timeoutSignal(timeoutMs);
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
      // Ek alanlar: skill başına durum ve son tag'in gerisinde kalan skill'ler (başlık MAX'i gizlese bile görünür).
      skillStatuses: [],
      skillsBehind: null,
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
      entry.skillStatuses = collectionSkillStatuses({ local, latestTag: latest.tag, skillNames: group.skills });
      entry.skillsBehind = skillsBehind(entry.skillStatuses);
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

// npm paket adı: `npm view <pkg> version` argümanına girdiği için katı biçim (komut enjeksiyonuna kapalı).
const NPM_PKG_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;

/**
 * Yapılandırılmış araç güncellemesi kontrolü. Ek seçenekler: { localVersion, timeoutMs }.
 * `localVersion` verilirse dosya tespiti atlanır (wisehub CLI self-update için).
 * Karşılaştırma: iki taraf da X.Y.Z ise semver; değilse dize eşitsizliği (geri dönüş).
 */
function checkUpdate(id, def, { homeDir = os.homedir(), runImpl, localVersion = null, timeoutMs = NPM_VIEW_TIMEOUT_MS } = {}) {
  if (!runImpl) runImpl = (cmd, args) => runSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs });
  const d = def || {};
  let local = typeof localVersion === 'string' && localVersion.trim()
    ? { version: localVersion.trim(), lastUpdated: null }
    : null;
  if (!local && d.versionFile) {
    const text = readRegularFileLimited(expandHome(d.versionFile, homeDir));
    if (text !== null) {
      const v = parseVersionMarker(text);
      if (v) local = v;
    }
  }
  if (!local && d.manifestFile) {
    const text = readRegularFileLimited(expandHome(d.manifestFile, homeDir));
    if (text !== null) {
      const m = parseVersionMarker(text);
      if (m) local = m;
    }
  }
  let latest = null, npmError = null;
  if (typeof d.pkg === 'string' && d.pkg.trim().length > 0) {
    if (!NPM_PKG_RE.test(d.pkg.trim())) {
      // Geçersiz paket adı hiç dış komuta verilmez (read-only `check` komutunda komut çalıştırılamaz).
      npmError = 'invalid-pkg';
    } else {
      try {
        const r = runImpl('npm', ['view', d.pkg.trim(), 'version']);
        latest = ((r && r.stdout || '').trim() || null);
        if (r && r.status !== 0) npmError = r && r.error && r.error !== 'ENOENT' ? String(r.error) : `npm view exit ${r.status}`;
        if (!latest && !npmError) npmError = 'npm view returned no version';
      } catch (e) { npmError = String((e && e.message) || e); }
    }
  }
  let cmp = null;
  if (local && latest) {
    const a = versionCompareValue(local.version);
    const b = versionCompareValue(latest);
    if (a && b) cmp = compareSemver(a, b);
  }
  return {
    id,
    local: local ? local.version : null,
    lastUpdated: local ? local.lastUpdated : null,
    latest, npmError,
    outdated: !!(local && latest && (cmp !== null ? cmp < 0 : local.version !== latest)),
    compare: cmp === null ? 'string' : 'semver',
    ahead: !!(local && latest && cmp !== null && cmp > 0),
  };
}

// --- wisehub CLI self-update (F14) ---

function cliLocalVersion() {
  const read = loadJsonFile(path.join(__dirname, '..', 'package.json'));
  const version = read.exists && !read.error && read.value && typeof read.value.version === 'string' ? read.value.version : null;
  return version || null;
}

/** `tools` dizisi için ek girdi: { id: 'wisehub-cli', local, latest, outdated, ... }; npm çağrısı runImpl üzerinden. */
function checkSelfUpdate({ homeDir = os.homedir(), runImpl } = {}) {
  const local = cliLocalVersion();
  const result = checkUpdate(CLI_TOOL_ID, { kind: 'npm', pkg: CLI_PKG_NAME }, { homeDir, runImpl, localVersion: local });
  result.pkg = CLI_PKG_NAME;
  result.self = true;
  result.updateCommand = CLI_UPDATE_COMMAND;
  return result;
}

// --- check önbelleği (--if-stale / --hook, F12) ---

function checkCachePath(resolved, override) {
  if (typeof override === 'string' && override) return override;
  if (resolved && resolved.paths && typeof resolved.paths.checkCacheFile === 'string') return resolved.paths.checkCacheFile;
  const home = resolved && resolved.paths && typeof resolved.paths.home ? resolved.paths.home : os.homedir();
  return path.join(home, '.wise-skill-hub', CHECK_CACHE_FILE);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Önbelleği okur: { ok: true, generatedAt, ageMs, summary, outdated } | { ok: false, error }. */
function readCheckCache(file, now = new Date()) {
  try {
    const st = fs.lstatSync(file);
    if (!st || st.isSymbolicLink() || !st.isFile()) return { ok: false, error: 'unsafe-file' };
    if (st.size > CHECK_CACHE_MAX_BYTES) return { ok: false, error: 'too-large' };
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!isPlainObject(data) || typeof data.generatedAt !== 'string' || !isPlainObject(data.summary) || !isPlainObject(data.outdated)) {
      return { ok: false, error: 'invalid' };
    }
    const generatedAt = Date.parse(data.generatedAt);
    if (Number.isNaN(generatedAt)) return { ok: false, error: 'invalid' };
    const when = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getTime() : Date.now();
    return { ok: true, generatedAt: data.generatedAt, ageMs: Math.max(0, when - generatedAt), summary: data.summary, outdated: data.outdated };
  } catch (err) {
    return { ok: false, error: err && err.code === 'ENOENT' ? 'missing' : 'invalid' };
  }
}

function writeCheckCache(file, value) {
  try {
    writeJsonAtomic(file, value);
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: (err && (err.reason || err.code)) || 'write-failed' };
  }
}

function formatAge(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function parseIfStaleHours(value) {
  if (value === undefined || value === null || value === true || value === false || value === '') return DEFAULT_IF_STALE_HOURS;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function outdatedNames({ skills, tools, collections }) {
  return {
    skills: skills.filter((r) => r.outdated).map((r) => r.name),
    tools: tools.filter((u) => u.outdated).map((u) => u.id),
    collections: collections.filter((c) => c.status === 'outdated').map((c) => c.name),
  };
}

function outdatedTotal(outdated) {
  return outdated.skills.length + outdated.tools.length + outdated.collections.length;
}

async function cmdCheck({
  resolved = resolveConfig(), fetchImpl = fetch, runImpl, log = console.log, errorLog = console.error, json = false,
  strict = false, ifStale = null, hook = false, checkCacheFile = null, now = new Date(), selfUpdate = true,
} = {}) {
  const lang = langOf(resolved);
  const cacheFile = checkCachePath(resolved, checkCacheFile);
  const useCache = hook || ifStale !== null;
  const hours = parseIfStaleHours(ifStale);
  if (hours === null) {
    errorLog(t(lang, 'check.ifStaleInvalid', { value: String(ifStale) }));
    if (json) log(JSON.stringify({ ok: false, error: 'invalid-if-stale' }, null, 2));
    return 1;
  }

  // 1) Önbellek yeterince taze ise ağ çağrısı yapılmaz.
  if (useCache) {
    const cached = readCheckCache(cacheFile, now);
    if (cached.ok && cached.ageMs < hours * 3600000) {
      const total = outdatedTotal(cached.outdated);
      if (hook) {
        if (total > 0) log(t(lang, 'check.hookLine', { count: total, items: hookItems(cached.outdated) }));
        return 0;
      }
      if (json) {
        log(JSON.stringify({
          cached: true, generatedAt: cached.generatedAt, cacheAge: formatAge(cached.ageMs), strict,
          outdated: cached.outdated, summary: cached.summary,
        }, null, 2));
      } else {
        log(t(lang, 'check.header'));
        log(t(lang, 'check.cachedNote', { age: formatAge(cached.ageMs) }));
        log('');
        log(t(lang, 'check.lockLine', {
          checked: cached.summary.skillsChecked, outdated: cached.summary.skillsOutdated, errors: cached.summary.skillErrors,
        }));
        log(t(lang, 'check.catalogHeader', {
          checked: cached.summary.collectionsChecked, outdated: cached.summary.collectionsOutdated, errors: cached.summary.collectionErrors,
        }));
        log(t(lang, 'outdated.upstreamSummary', cached.summary));
      }
      return strict && (cached.summary.errors > 0 || total > 0) ? 1 : 0;
    }
    if (!cached.ok && cached.error !== 'missing' && !hook && !json) errorLog(t(lang, 'check.cacheInvalid'));
  }

  // 2) Tam kontrol.
  const lock = readLock(resolved.paths.lockFile);
  const hubScan = scanDir(resolved.paths.skillsDir);
  const lockSkills = lock && lock.skills && typeof lock.skills === 'object' && !Array.isArray(lock.skills) ? lock.skills : {};
  const updatable = Object.fromEntries(
    Object.entries(lockSkills).filter(([, e]) => e && typeof e === 'object' && !Array.isArray(e) && e.sourceType !== 'setup')
  );
  const results = await checkUpstream(updatable, fetchImpl, { lang });
  const outdated = results.filter(r => r.outdated);
  const errored = results.filter(r => r.error);
  const catalogResult = await checkCatalogUpstream({ resolved, fetchImpl });
  const updates = resolved.config.updates || {};
  const updateResults = [];
  for (const [id, def] of Object.entries(updates)) {
    updateResults.push(checkUpdate(id, def, { homeDir: resolved.paths.home, runImpl }));
  }
  if (selfUpdate) updateResults.push(checkSelfUpdate({ homeDir: resolved.paths.home, runImpl }));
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
  const outdatedInfo = outdatedNames({ skills: results, tools: updateResults, collections: catalogResult.sources });
  const total = outdatedTotal(outdatedInfo);

  // 3) Önbelleği yenile (yalnız --if-stale / --hook istendiğinde).
  let cacheError = null;
  if (useCache) {
    const written = writeCheckCache(cacheFile, {
      generatedAt: (now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()).toISOString(),
      summary,
      outdated: outdatedInfo,
    });
    if (!written.ok) cacheError = written.error;
  }

  // 4) Çıktı.
  if (hook) {
    if (total > 0) log(t(lang, 'check.hookLine', { count: total, items: hookItems(outdatedInfo) }));
  } else if (json) {
    const payload = {
      lock: {
        skills: results,
        summary: { checked: results.length, outdated: outdated.length, errors: errored.length },
      },
      tools: updateResults,
      collections: catalogResult.sources,
      collectionSummary: catalogResult.summary,
      noSource,
      summary,
      outdated: outdatedInfo,
      generatedAt: (now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()).toISOString(),
      cached: false,
      strict,
    };
    if (cacheError) payload.cacheError = cacheError;
    log(JSON.stringify(payload, null, 2));
  } else {
    log(t(lang, 'check.header'));
    log('');
    log(t(lang, 'check.lockLine', { checked: results.length, outdated: outdated.length, errors: errored.length }));
    for (const r of outdated) log(t(lang, 'check.skillOutdated', { name: r.name, source: r.source, local: r.localUpdatedAt, upstream: r.upstreamDate }));
    for (const r of errored) log(t(lang, 'check.skillError', { name: r.name, error: r.error }));
    if (catalogResult.summary.sourcesChecked > 0) {
      log('');
      log(t(lang, 'check.catalogHeader', {
        checked: catalogResult.summary.sourcesChecked,
        outdated: catalogResult.summary.sourcesOutdated,
        errors: catalogResult.summary.sourceErrors,
      }));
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
        if (entry.skillsBehind && entry.skillsBehind.count > 0 && (entry.status === 'current' || entry.status === 'outdated')) {
          log(t(lang, 'check.skillsBehind', { count: entry.skillsBehind.count, names: entry.skillsBehind.names.join(', ') }));
        }
      }
    }
    if (noSource.length) {
      log('');
      log(t(lang, 'check.noSource', { names: noSource.join(', ') }));
    }
    for (const u of updateResults) {
      log('');
      log(t(lang, 'check.toolLine', {
        id: u.id,
        local: u.local || '?',
        updated: u.lastUpdated ? t(lang, 'check.toolUpdated', { date: u.lastUpdated.slice(0, 10) }) : '',
        latest: u.latest || (u.npmError ? `? (${u.npmError})` : '?'),
        outdated: u.outdated ? t(lang, 'check.toolOutdatedMark') : '',
      }));
    }
    if (outdated.length) {
      log('');
      log(t(lang, 'check.applyHint', { names: outdated.map(r => r.name).join(' ') }));
    }
    for (const u of updateResults) {
      if (!u.outdated) continue;
      if (u.self) {
        log('');
        log(t(lang, 'check.cliUpdateHint', { local: u.local || '?', latest: u.latest || '?', command: u.updateCommand || CLI_UPDATE_COMMAND }));
        continue;
      }
      const def = updates[u.id];
      if (def && typeof def.cmd === 'string' && def.cmd.trim()) {
        log('');
        log(t(lang, 'check.updateHint', { id: u.id }));
      }
    }
  }
  return strict && (summary.errors > 0 || total > 0) ? 1 : 0;
}

function hookItems(outdated) {
  return [...outdated.skills, ...outdated.tools, ...outdated.collections].join(', ');
}

function shellSplit(cmd) {
  // Basit split (tırnak içermeyen komutlar için): "npx some-tool@latest install" → ['npx','some-tool@latest','install']
  return cmd.trim().split(/\s+/);
}

// skills CLI'ye ve yedek yollarına giren skill adı: karakter kümesi + yol geçişi (segment `.`/`..`, öndeki `/`) kapalı.
function isValidSkillCliName(name) {
  if (typeof name !== 'string' || !name || !SKILL_CLI_NAME_RE.test(name) || name.startsWith('/')) return false;
  return name.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

// Kullanıcı config'inde isteğe bağlı `skillsCliVersion` ("1.2.3") → `npx -y skills@<version> ...`.
// Önce açık parametre, sonra resolved.config (config.js ileride taşıyabilir), sonra ham kullanıcı config'i.
function skillsCliPin(resolved, override) {
  const candidates = [override, resolved && resolved.config ? resolved.config.skillsCliVersion : undefined];
  if (!candidates.some((v) => typeof v === 'string' && v.trim())) {
    const read = loadJsonFile(resolved && resolved.paths ? resolved.paths.userConfigPath : '');
    if (read.exists && !read.error && read.value && typeof read.value.skillsCliVersion === 'string') {
      candidates.push(read.value.skillsCliVersion);
    }
  }
  const raw = candidates.find((v) => typeof v === 'string' && v.trim());
  if (!raw) return { configured: null, valid: null };
  const value = raw.trim();
  return { configured: value, valid: SKILLS_CLI_VERSION_RE.test(value) ? value : null };
}

async function cmdApply(names, flags, deps = {}) {
  const resolved = deps.resolved || resolveConfig();
  const lang = langOf(resolved);
  const json = !!deps.json || !!(flags && flags.json);
  const log = deps.log || console.log;
  const errorLog = deps.errorLog || console.error;
  const list = Array.isArray(names) ? names : [];
  const result = {
    ok: true,
    exitCode: 0,
    backupDir: null,
    backups: [],
    skillsUpdate: null,
    toolUpdate: null,
    sync: { planned: 0, done: 0, failed: 0, failures: [] },
    errors: [],
    warnings: [],
  };
  const out = (m) => { if (json) return; log(m); };
  const outErr = (m) => { result.errors.push(m); if (!json) errorLog(m); };
  const outWarn = (m) => { result.warnings.push(m); if (!json) errorLog(m); };

  // 0) Skill adları: skills CLI argümanı ve yedek yolu olarak kullanılmadan önce doğrulanır (kullanım hatası → 1).
  const invalid = list.filter((n) => !isValidSkillCliName(n));
  if (invalid.length) {
    outErr(t(lang, 'apply.invalidSkillName', { name: String(invalid[0]) }));
    outErr(t(lang, 'apply.usage'));
    result.ok = false;
    result.exitCode = 1;
    if (json) log(JSON.stringify({ ok: false, error: 'invalid-skill-name', invalid, errors: [...result.errors], usage: t(lang, 'apply.usage') }, null, 2));
    return 1;
  }

  const legacyRoot = isLegacyHubRoot(resolved.config.hub.root, resolved.paths.home);
  const spawnImpl = deps.spawnImpl || ((cmd, args, opts) => runSync(cmd, args || [], { stdio: 'inherit', ...opts }));
  const collect = deps.collectStateImpl
    ? () => deps.collectStateImpl(resolved)
    : () => collectState(resolved);
  const backupDir = deps.backupDir !== undefined
    ? deps.backupDir
    : (resolved.paths.backupDir || defaultBackupDir(resolved.paths.home));
  result.backupDir = backupDir || null;
  out(t(lang, 'apply.header'));
  // 1) Hub yedeği (güncellenecek skill'ler; isimsiz apply = full update → TÜM hub yedeklenir)
  if (backupDir) {
    const st0 = collect();
    const hub0 = st0.hub || resolved.paths.skillsDir; // test enjeksiyonu: fake state kendi hub yolunu taşır
    if (list.length) {
      for (const n of list) {
        if (st0.hubScan.has(n) && fs.existsSync(path.join(hub0, n))) {
          fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
          result.backups.push(`hub/${n}`);
          out(t(lang, 'apply.backupLine', { name: n }));
        }
      }
    } else {
      out(t(lang, 'apply.fullBackup'));
      for (const [n, e] of st0.hubScan) {
        // Yalnız dir girdileri; symlink'lerin hedefleri zaten başka yerde (yedeklenmez).
        if (e.type !== 'dir' || !fs.existsSync(path.join(hub0, n))) continue;
        fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
        result.backups.push(`hub/${n}`);
        out(t(lang, 'apply.backupLine', { name: n }));
      }
    }
  }
  // 2) skills CLI update — yalnız legacy kökte
  // Spec "Hata yönetimi": CLI/npm başarısız → stderr yazdır, diğer adımlarla devam et, ÇIKIŞ KODU 1.
  let updateFailed = false;
  if (legacyRoot) {
    const pin = skillsCliPin(resolved, deps.skillsCliVersion);
    if (pin.configured && !pin.valid) outWarn(t(lang, 'apply.invalidPin', { value: pin.configured }));
    const args = pin.valid ? ['-y', `skills@${pin.valid}`, 'update', '-g', '-y'] : ['skills', 'update', '-g', '-y'];
    if (list.length) args.push(...list);
    out('');
    out(t(lang, 'apply.commandLine', { command: `npx ${args.join(' ')}` }));
    const r1 = spawnImpl('npx', args, { stdio: 'inherit' });
    const status = r1 && typeof r1.status === 'number' ? r1.status : null;
    result.skillsUpdate = {
      attempted: true, command: ['npx', ...args], pinned: pin.valid, status, ok: !!r1 && status === 0,
    };
    if (r1 && status !== 0) {
      updateFailed = true;
      result.skillsUpdate.error = `exit ${status}`;
      outErr(t(lang, 'apply.skillsExit', { status }));
    }
  } else {
    result.skillsUpdate = { attempted: false, reason: 'non-legacy-root' };
    out('');
    out(t(lang, 'apply.skillsSkipped'));
  }
  // 3) Yapılandırılmış araç güncellemesi (--update <id>; kullanıcı apply'ı elle çalıştırdı = onay)
  if (flags.update) {
    const id = typeof flags.update === 'string' ? flags.update : null;
    const def = id && resolved.config.updates && resolved.config.updates[id];
    if (def && typeof def.cmd === 'string' && def.cmd.trim()) {
      out('');
      out(t(lang, 'apply.commandLine', { command: def.cmd }));
      // Komut dizisi kullanıcı onaylıdır ve tırnaklarıyla birlikte kabukta yorumlanır.
      // Test enjeksiyonu (spawnImpl) eski sözleşmeyi korur: boşlukla bölünüp spawnImpl(cmd, args) çağrılır.
      let r2;
      if (deps.spawnImpl) {
        const parts = shellSplit(def.cmd);
        r2 = spawnImpl(parts[0], parts.slice(1), { stdio: 'inherit' });
      } else {
        r2 = runShell(def.cmd, { stdio: 'inherit' });
      }
      const status = r2 && typeof r2.status === 'number' ? r2.status : null;
      result.toolUpdate = { id, command: def.cmd, status, ok: !!r2 && status === 0 };
      if (r2 && status !== 0) {
        updateFailed = true;
        result.toolUpdate.error = `exit ${status}`;
        outErr(t(lang, 'apply.toolExit', { id, status }));
      }
    } else {
      result.toolUpdate = { id, ok: false, error: 'not-configured' };
      updateFailed = true;
      outErr(t(lang, 'apply.updateNotConfigured', { id: id || '?' }));
    }
  }
  // 4) Otomatik senkron (güncelleme sonrası dosya/link değişimlerini yakala)
  out('');
  out(t(lang, 'apply.syncHeader'));
  const state = collect();
  const hub = state.hub || resolved.paths.skillsDir;
  const protectedSet = new Set(resolved.config.protected || []);
  const { actions } = planSync({ hub, agents: state.agents, hubScan: state.hubScan, protected: protectedSet });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  result.sync.planned = mutating.length;
  if (mutating.length) {
    const { done, failed } = executePlan(actions, { hub, agentsByName: state.agentsByName, backupDir, log: out });
    result.sync.done = done.length;
    result.sync.failed = failed.length;
    result.sync.failures = failed.map((a) => ({ agent: a.agent, name: a.name, kind: a.kind }));
    out(t(lang, failed.length ? 'apply.syncResult' : 'apply.syncOk', { count: failed.length }));
    result.ok = !(updateFailed || failed.length);
    result.exitCode = result.ok ? 0 : 1;
    if (json) log(JSON.stringify(result, null, 2));
    return result.exitCode;
  }
  result.sync.done = 0;
  out(t(lang, 'apply.syncNoChanges'));
  result.ok = !updateFailed;
  result.exitCode = updateFailed ? 1 : 0;
  if (json) log(JSON.stringify(result, null, 2));
  return result.exitCode;
}

module.exports = {
  repoFromUrl, checkUpstream, checkCatalogUpstream, compareReleaseVersions,
  collectGitHubCatalogSources, detectCatalogLocalVersion, fetchLatestGitHubRelease,
  normalizeVersionValue, versionCompareValue,
  parseVersionMarker, checkUpdate, shellSplit, cmdCheck, cmdApply,
  // ek yardımcılar (yeni)
  githubHeaders, githubToken, mapLimit, resolveTagSha,
  collectionSkillStatuses, extractFrontmatterVersion, extractFrontmatterDescription,
  checkSelfUpdate, readCheckCache, writeCheckCache, checkCachePath,
  isValidSkillCliName, skillsCliPin, CLI_TOOL_ID, CLI_PKG_NAME,
};
