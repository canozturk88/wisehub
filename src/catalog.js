'use strict';
// wisehub — ansiklopedi kataloğu: metadata + güven rozetleri + arama/filtre.
// Sıfır bağımlılık, Node >= 22. Salt-okunur; mevcut doctor/security/eval/deps/lock çıktılarını özetler.
const {
  CATALOG_META_FILE,
  ITEM_TYPES,
  CATALOG_STATUSES,
  DEFAULT_STATUS,
} = require('./catalog-meta.js');
const { runDoctor } = require('./doctor.js');
const { scanSecurity, SECURITY_PATTERNS } = require('./security.js');
const { evaluateSkills } = require('./eval.js');
const { checkDeps } = require('./deps.js');
const { readHubLock, computeOutdated } = require('./versioning.js');

const SINGULAR_TYPES = {
  skills: 'skill',
  agents: 'agent',
  mcp: 'mcp',
  setups: 'setup',
  profiles: 'profile',
};
const TYPE_ALIASES = {
  skill: 'skills', skills: 'skills',
  agent: 'agents', agents: 'agents',
  mcp: 'mcp',
  setup: 'setups', setups: 'setups',
  profile: 'profiles', profiles: 'profiles',
};
const SCOPE_TO_TYPE = {
  skill: 'skills',
  agent: 'agents',
  mcp: 'mcp',
  setup: 'setups',
};
// Görüntüleme durumları: catalog.json girdi doğrulaması (CATALOG_STATUSES) değişmez; `unknown` yalnız
// metadata dosyası okunamadığında/geçersiz olduğunda kullanılan görüntü durumudur (fail-open yerine).
const UNKNOWN_STATUS = 'unknown';
const DISPLAY_STATUSES = [...CATALOG_STATUSES, UNKNOWN_STATUS];
// metadata.status → öğe varsayılan durumu. ok/missing → approved (bugünkü davranış); diğerleri → unknown.
function fallbackStatusFor(metadataResult) {
  const status = metadataResult && typeof metadataResult.status === 'string' ? metadataResult.status : 'missing';
  return status === 'ok' || status === 'missing' ? DEFAULT_STATUS : UNKNOWN_STATUS;
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function itemKey(type, name) {
  return `${type}/${name}`;
}

function safeCall(fn, fallback = null) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function classifyDoctor(errors, warnings) {
  if (errors > 0) return 'error';
  if (warnings > 0) return 'warn';
  return 'ok';
}

function classifySecurity(high, medium, low) {
  if (high > 0) return 'error';
  if (medium > 0 || low > 0) return 'warn';
  return 'ok';
}

function classifyEval(score) {
  if (score >= 80) return 'ok';
  if (score >= 60) return 'warn';
  return 'error';
}

function sanitizeLockError(err) {
  if (!err) return null;
  if (err === 'not-a-regular-file') return 'unsafe';
  if (err === 'invalid-lock') return 'invalid';
  return 'invalid-json';
}

const HARDCODED_SECRET_RE = (() => {
  const pattern = SECURITY_PATTERNS.find((p) => p.code === 'security.hardcoded-secret');
  if (!pattern || !pattern.regex) return null;
  try {
    const flags = pattern.regex.flags.includes('g') ? pattern.regex.flags : `${pattern.regex.flags}g`;
    return new RegExp(pattern.regex.source, flags);
  } catch {
    return null;
  }
})();

function sanitizeDetailMessage(value, max = 600) {
  let out = value === null || value === undefined ? '' : String(value);
  out = out.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (HARDCODED_SECRET_RE) out = out.replace(HARDCODED_SECRET_RE, '[redacted]');
  return out.length > max ? `${out.slice(0, max - 3)}...` : out;
}

function buildCatalog({ resolved, items, metadataResult } = {}) {
  const safeItems = items && typeof items === 'object' ? items : {};
  const metaItems = metadataResult && metadataResult.items && typeof metadataResult.items === 'object'
    ? metadataResult.items
    : {};

  const existing = [];
  const existingKeys = new Set();
  for (const type of ITEM_TYPES) {
    const list = Array.isArray(safeItems[type]) ? safeItems[type] : [];
    for (const item of list) {
      if (!item || typeof item.name !== 'string') continue;
      const key = itemKey(type, item.name);
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      existing.push({ type, name: item.name, key });
    }
  }

  const metaKeys = Object.keys(metaItems).sort(compareStrings);
  const orphans = metaKeys.filter((key) => !existingKeys.has(key));
  const metadataStatus = metadataResult && typeof metadataResult.status === 'string' ? metadataResult.status : 'missing';
  const metadataSummary = {
    file: CATALOG_META_FILE,
    status: metadataStatus,
    error: metadataResult && metadataResult.error ? metadataResult.error : null,
    count: metaKeys.length,
    applied: metaKeys.length - orphans.length,
    orphans,
  };
  const fallbackStatus = fallbackStatusFor(metadataResult);

  const entries = new Map();
  for (const entry of existing) {
    const meta = metaItems[entry.key] && typeof metaItems[entry.key] === 'object' ? metaItems[entry.key] : {};
    const status = CATALOG_STATUSES.includes(meta.status) ? meta.status : fallbackStatus;
    entries.set(entry.key, {
      metadata: { ...meta, status },
      badges: {},
      details: { doctor: [], security: [], deps: [] },
    });
  }

  const doctor = safeCall(() => runDoctor({ resolved }));
  const security = safeCall(() => scanSecurity({ resolved }));
  const evalRes = safeCall(() => evaluateSkills({ resolved }));
  const depsRes = safeCall(() => checkDeps({ resolved }));
  const lockRead = safeCall(() => readHubLock({ resolved }), { exists: false, lock: null, error: null });
  const outdated = safeCall(() => computeOutdated({ resolved }), null);

  // Doctor: scope/name -> <type>/<name>
  if (doctor) {
    const counts = new Map();
    for (const entry of existing) {
      if (entry.type === 'profiles') continue;
      counts.set(entry.key, { errors: 0, warnings: 0, infos: 0 });
    }
    for (const issue of Array.isArray(doctor.issues) ? doctor.issues : []) {
      if (!issue) continue;
      const type = SCOPE_TO_TYPE[issue.scope];
      if (!type || typeof issue.name !== 'string') continue;
      const key = itemKey(type, issue.name);
      const c = counts.get(key);
      if (!c) continue;
      if (issue.severity === 'error') c.errors += 1;
      else if (issue.severity === 'warn') c.warnings += 1;
      else if (issue.severity === 'info') c.infos += 1;
      const detailEntry = entries.get(key);
      if (detailEntry && detailEntry.details) {
        detailEntry.details.doctor.push({
          severity: issue.severity,
          code: issue.code,
          message: sanitizeDetailMessage(issue.message),
        });
      }
    }
    for (const [key, c] of counts) {
      const badge = { status: classifyDoctor(c.errors, c.warnings), ...c };
      entries.get(key).badges.doctor = badge;
    }
  }

  // Security: findings under skills/<name>/..., agents/<name>.md, mcp/<name>.json.
  // Katalogda kabul edilmiş bulgular sayılmaz: rozette yalnız `accepted` sayısı olarak, ayrıntıda `accepted: true` ile görünür.
  if (security) {
    const counts = new Map();
    for (const entry of existing) {
      if (entry.type === 'skills' || entry.type === 'agents' || entry.type === 'mcp') {
        counts.set(entry.key, { high: 0, medium: 0, low: 0 });
      }
    }
    const bucketOf = (finding) => {
      if (!finding || typeof finding.file !== 'string') return null;
      let type = null;
      let name = null;
      let m = /^skills\/([^/]+)\//.exec(finding.file);
      if (m) {
        type = 'skills';
        name = m[1];
      } else if ((m = /^agents\/([^/]+)\.md$/.exec(finding.file))) {
        type = 'agents';
        name = m[1];
      } else if ((m = /^mcp\/([^/]+)\.json$/.exec(finding.file))) {
        type = 'mcp';
        name = m[1];
      }
      if (!type) return null;
      const key = itemKey(type, name);
      const c = counts.get(key);
      return c ? { c, detailEntry: entries.get(key) } : null;
    };
    for (const finding of Array.isArray(security.findings) ? security.findings : []) {
      const bucket = bucketOf(finding);
      if (!bucket) continue;
      const { c, detailEntry } = bucket;
      if (finding.severity === 'high') c.high += 1;
      else if (finding.severity === 'medium') c.medium += 1;
      else if (finding.severity === 'low') c.low += 1;
      if (detailEntry && detailEntry.details) {
        detailEntry.details.security.push({
          severity: finding.severity,
          code: finding.code,
          file: finding.file,
          line: finding.line,
          message: sanitizeDetailMessage(finding.message),
        });
      }
    }
    for (const finding of Array.isArray(security.accepted) ? security.accepted : []) {
      const bucket = bucketOf(finding);
      if (!bucket) continue;
      const { c, detailEntry } = bucket;
      c.accepted = (c.accepted || 0) + 1;
      if (detailEntry && detailEntry.details) {
        detailEntry.details.security.push({
          severity: finding.severity,
          code: finding.code,
          file: finding.file,
          line: finding.line,
          message: sanitizeDetailMessage(finding.message),
          accepted: true,
        });
      }
    }
    for (const [key, c] of counts) {
      entries.get(key).badges.security = {
        status: classifySecurity(c.high, c.medium, c.low),
        ...c,
      };
    }
  }

  // Eval: per-skill static rubric score/grade
  if (evalRes && Array.isArray(evalRes.skills)) {
    for (const skill of evalRes.skills) {
      if (!skill || typeof skill.name !== 'string') continue;
      const entry = entries.get(itemKey('skills', skill.name));
      if (!entry) continue;
      entry.badges.eval = {
        status: classifyEval(skill.score),
        score: skill.score,
        grade: skill.grade,
      };
      entry.details.eval = {
        score: skill.score,
        grade: skill.grade,
        dimensions: skill.dimensions && typeof skill.dimensions === 'object' ? { ...skill.dimensions } : {},
        failedChecks: Array.isArray(skill.checks)
          ? skill.checks.filter((c) => c && !c.passed).map((c) => ({ id: c.id, points: c.points }))
          : [],
      };
    }
  }

  // Deps: per-skill error/warning counts
  if (depsRes) {
    const counts = new Map();
    for (const entry of existing) {
      if (entry.type === 'skills') counts.set(entry.key, { errors: 0, warnings: 0 });
    }
    for (const issue of Array.isArray(depsRes.issues) ? depsRes.issues : []) {
      if (!issue || typeof issue.skill !== 'string') continue;
      const key = itemKey('skills', issue.skill);
      const c = counts.get(key);
      if (!c) continue;
      if (issue.severity === 'error') c.errors += 1;
      else if (issue.severity === 'warn') c.warnings += 1;
      const detailEntry = entries.get(key);
      if (detailEntry && detailEntry.details) {
        detailEntry.details.deps.push({
          severity: issue.severity,
          code: issue.code,
          message: sanitizeDetailMessage(issue.message),
        });
      }
    }
    for (const [key, c] of counts) {
      const entry = entries.get(key);
      entry.badges.deps = {
        status: c.errors > 0 ? 'error' : c.warnings > 0 ? 'warn' : 'ok',
        ...c,
      };
    }
  }

  // Lock: per-skill locked/changed/unlocked/missing/invalid
  const lockExists = !!(lockRead && lockRead.exists);
  const lockValid = !!(lockExists && !lockRead.error && lockRead.lock);
  const changedSkills = new Set();
  if (outdated && Array.isArray(outdated.changed)) {
    for (const c of outdated.changed) {
      if (c && typeof c.skill === 'string') changedSkills.add(c.skill);
    }
  }
  for (const entry of existing) {
    if (entry.type !== 'skills') continue;
    let state;
    if (!lockExists) state = 'missing';
    else if (!lockValid) state = 'invalid';
    else {
      const lockedSkills = lockRead.lock && lockRead.lock.skills && typeof lockRead.lock.skills === 'object'
        ? lockRead.lock.skills
        : {};
      if (!Object.prototype.hasOwnProperty.call(lockedSkills, entry.name)) state = 'unlocked';
      else if (changedSkills.has(entry.name)) state = 'changed';
      else state = 'locked';
    }
    entries.get(entry.key).badges.lock = { state };
    entries.get(entry.key).details.lock = { state };
  }

  const statusCounts = {};
  for (const status of DISPLAY_STATUSES) statusCounts[status] = 0;
  const catalogItems = {};
  for (const entry of existing) {
    const value = entries.get(entry.key);
    const status = DISPLAY_STATUSES.includes(value.metadata.status) ? value.metadata.status : fallbackStatus;
    statusCounts[status] += 1;
    catalogItems[entry.key] = value;
  }

  const health = {
    doctor: doctor ? {
      score: doctor.score,
      grade: doctor.grade,
      errors: doctor.summary.errors,
      warnings: doctor.summary.warnings,
      infos: doctor.summary.infos,
    } : null,
    security: security ? {
      high: security.summary.high,
      medium: security.summary.medium,
      low: security.summary.low,
      filesScanned: security.summary.filesScanned,
      ...(Array.isArray(security.accepted) && security.accepted.length ? { accepted: security.accepted.length } : {}),
    } : null,
    eval: evalRes ? {
      average: evalRes.summary.average,
      count: evalRes.summary.count,
      grades: evalRes.summary.grades,
    } : null,
    deps: depsRes ? {
      ok: depsRes.ok,
      errors: depsRes.summary.errors,
      warnings: depsRes.summary.warnings,
      declarations: depsRes.summary.declarations,
      skillsChecked: depsRes.summary.skillsChecked,
    } : null,
    lock: {
      present: lockExists,
      valid: lockValid,
      error: lockExists ? sanitizeLockError(lockRead.error) : null,
      outdated: !!(outdated && outdated.outdated),
      added: outdated && outdated.summary ? outdated.summary.added : 0,
      removed: outdated && outdated.summary ? outdated.summary.removed : 0,
      changed: outdated && outdated.summary ? outdated.summary.changed : 0,
    },
  };

  return {
    metadata: metadataSummary,
    statusCounts,
    health,
    items: catalogItems,
  };
}

function readParam(input, key) {
  if (!input) return undefined;
  if (typeof input.get === 'function') {
    const value = input.get(key);
    return value === null ? undefined : value;
  }
  return input[key];
}

function normalizeSearchParams(input) {
  const qRaw = readParam(input, 'q');
  const typeRaw = readParam(input, 'type');
  const tagRaw = readParam(input, 'tag');
  const ownerRaw = readParam(input, 'owner');
  const teamRaw = readParam(input, 'team');
  const collectionRaw = readParam(input, 'collection');
  const sourceRaw = readParam(input, 'source');
  const statusRaw = readParam(input, 'status');

  let q = '';
  if (qRaw !== undefined && qRaw !== null) {
    if (typeof qRaw !== 'string') return { ok: false, field: 'q' };
    q = qRaw.trim();
    if (q.length > 200) return { ok: false, field: 'q' };
  }

  let type = null;
  if (typeRaw !== undefined && typeRaw !== null && String(typeRaw).trim() !== '') {
    if (typeof typeRaw !== 'string') return { ok: false, field: 'type' };
    const normalized = typeRaw.trim().toLowerCase();
    if (!TYPE_ALIASES[normalized]) return { ok: false, field: 'type' };
    type = TYPE_ALIASES[normalized];
  }

  let status = null;
  if (statusRaw !== undefined && statusRaw !== null && String(statusRaw).trim() !== '') {
    if (typeof statusRaw !== 'string') return { ok: false, field: 'status' };
    const normalized = statusRaw.trim().toLowerCase();
    if (!DISPLAY_STATUSES.includes(normalized)) return { ok: false, field: 'status' };
    status = normalized;
  }

  let tag = null;
  if (tagRaw !== undefined && tagRaw !== null && String(tagRaw).trim() !== '') {
    if (typeof tagRaw !== 'string') return { ok: false, field: 'tag' };
    tag = tagRaw.trim().toLowerCase();
    if (tag.length > 80 || /[\x00-\x1f\x7f]/.test(tag)) return { ok: false, field: 'tag' };
  }

  const normalizeText = (raw, field, max) => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return { ok: true, value: null };
    if (typeof raw !== 'string') return { ok: false, field };
    const value = raw.trim().toLowerCase();
    if (value.length > max || /[\x00-\x1f\x7f]/.test(value)) return { ok: false, field };
    return { ok: true, value };
  };
  const owner = normalizeText(ownerRaw, 'owner', 80);
  if (!owner.ok) return owner;
  const team = normalizeText(teamRaw, 'team', 80);
  if (!team.ok) return team;
  const collection = normalizeText(collectionRaw, 'collection', 120);
  if (!collection.ok) return collection;
  const source = normalizeText(sourceRaw, 'source', 300);
  if (!source.ok) return source;

  return {
    ok: true,
    params: {
      q,
      terms: q ? q.toLowerCase().split(/\s+/).filter(Boolean) : [],
      type,
      tag,
      owner: owner.value,
      team: team.value,
      collection: collection.value,
      source: source.value,
      status,
    },
  };
}

function combinedTags(item, metadata) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    const tag = value.trim().toLowerCase();
    if (!tag || seen.has(tag)) return;
    seen.add(tag);
    out.push(tag);
  };
  if (item && Array.isArray(item.tags)) for (const tag of item.tags) add(tag);
  if (metadata && Array.isArray(metadata.tags)) for (const tag of metadata.tags) add(tag);
  return out;
}

function searchCatalog(registry, rawParams) {
  const normalized = normalizeSearchParams(rawParams);
  if (!normalized.ok) return normalized;
  const p = normalized.params;
  const catalog = registry && registry.catalog && typeof registry.catalog === 'object' ? registry.catalog : null;
  const items = registry && registry.items && typeof registry.items === 'object' ? registry.items : {};
  const results = [];

  for (const type of ITEM_TYPES) {
    const list = Array.isArray(items[type]) ? items[type].slice() : [];
    list.sort((a, b) => compareStrings(String((a && a.name) || ''), String((b && b.name) || '')));
    for (const item of list) {
      if (!item || typeof item.name !== 'string') continue;
      if (p.type && p.type !== type) continue;
      const key = itemKey(type, item.name);
      const catalogEntry = catalog && catalog.items && catalog.items[key] ? catalog.items[key] : null;
      const metadata = catalogEntry && catalogEntry.metadata
        ? catalogEntry.metadata
        : { status: DEFAULT_STATUS };
      const badges = catalogEntry && catalogEntry.badges ? catalogEntry.badges : {};
      const status = DISPLAY_STATUSES.includes(metadata.status) ? metadata.status : DEFAULT_STATUS;
      if (p.status && status !== p.status) continue;
      const tags = combinedTags(item, metadata);
      if (p.tag && !tags.includes(p.tag)) continue;
      if (p.owner) {
        const owner = typeof metadata.owner === 'string' ? metadata.owner.trim().toLowerCase() : '';
        if (!owner || owner !== p.owner) continue;
      }
      if (p.team) {
        const team = typeof metadata.team === 'string' ? metadata.team.trim().toLowerCase() : '';
        if (!team || team !== p.team) continue;
      }
      if (p.collection) {
        const collection = typeof metadata.collection === 'string' ? metadata.collection.trim().toLowerCase() : '';
        if (!collection || collection !== p.collection) continue;
      }
      if (p.source) {
        const source = typeof metadata.source === 'string' ? metadata.source.trim().toLowerCase() : '';
        if (!source || source !== p.source) continue;
      }
      if (p.terms.length > 0) {
        const haystack = [
          type,
          SINGULAR_TYPES[type] || '',
          item.name,
          item.description,
          ...tags,
          metadata.owner,
          metadata.team,
          metadata.collection,
          metadata.source,
          metadata.notes,
          metadata.changelog,
          metadata.replacement,
          metadata.reviewedBy,
          status,
        ].filter((v) => typeof v === 'string' && v !== '').join(' ').toLowerCase();
        if (!p.terms.every((term) => haystack.includes(term))) continue;
      }
      results.push({
        type,
        name: item.name,
        item,
        metadata: { ...metadata, status },
        badges,
      });
    }
  }

  return {
    ok: true,
    query: p.q,
    filters: {
      type: p.type,
      tag: p.tag,
      owner: p.owner,
      team: p.team,
      collection: p.collection,
      source: p.source,
      status: p.status,
    },
    total: results.length,
    items: results,
  };
}

module.exports = {
  ITEM_TYPES,
  SINGULAR_TYPES,
  UNKNOWN_STATUS,
  DISPLAY_STATUSES,
  buildCatalog,
  searchCatalog,
  normalizeSearchParams,
};
