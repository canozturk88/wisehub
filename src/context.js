'use strict';
// wisehub — context bütçesi, description çakışması ve skill fitness raporu (F01/F13).
// Salt-okunur, çevrimdışı, deterministik; sıfır bağımlılık, Node >= 22. Hiçbir dosya yazmaz, ağa çıkmaz.
// Amaç: hub'daki her skill'in frontmatter description'ı her agent oturumuna enjekte edilir; bu rapor
// o maliyeti (chars/4 ≈ token) görünür kılar, birbirine benzeyen açıklamaları ve skill başına fitness'i gösterir.

const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { parseSkillFrontmatter } = require('./doctor.js');
const { runDoctor } = require('./doctor.js');
const { evaluateSkills, gradeFor, tokenizeWords } = require('./eval.js');
const { t } = require('./messages.js');

const CHARS_PER_TOKEN = 4;
const DEFAULT_BUDGET_TOKENS = 4000;
// Agent Skills limitleri: name 1-64, description 1-1024.
const NAME_LIMIT = 64;
const DESCRIPTION_LIMIT = 1024;
const TOP_DESCRIPTIONS = 10;
// Fitness ağırlıkları: eval %40, doctor %30, tazelik %15, kullanım %15.
const WEIGHTS = { eval: 0.4, doctor: 0.3, freshness: 0.15, usage: 0.15 };
const DOCTOR_ISSUE_PENALTY = 15;
const FRESH_DAYS = 30;
const STALE_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIKELY_JOINED_AT = 0.6;
const POSSIBLE_JOINED_AT = 0.35;
const MAX_SKILL_MD_BYTES = 1024 * 1024;
const MAX_USAGE_BYTES = 1024 * 1024;

// Katalog metadata'sı (catalog.json) isteğe bağlıdır: koleksiyon kırılımı ve updatedAt için kullanılır.
let loadCatalogMetadata = null;
try {
  // eslint-disable-next-line global-require
  ({ loadCatalogMetadata } = require('./catalog-meta.js'));
} catch {
  loadCatalogMetadata = null;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round1(value) {
  return Number(value.toFixed(1));
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

// Skill dizinlerini listeler: yalnız gerçek dizinler; gizli ('.') öğeler ve symlink'ler atlanır; ada göre sıralı.
function listSkillDirs(skillsDir) {
  if (typeof skillsDir !== 'string' || !skillsDir) return [];
  const dirStat = lstatOrNull(skillsDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry || entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const st = lstatOrNull(path.join(skillsDir, entry.name));
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    out.push(entry.name);
  }
  return out.sort(compareStrings);
}

// Her hub skill'i için ad, description, SKILL.md mtime ve okuma durumu.
function collectSkills(resolved) {
  const paths = (resolved && resolved.paths) || {};
  const skillsDir = paths.skillsDir;
  const out = [];
  for (const name of listSkillDirs(skillsDir)) {
    const file = path.join(skillsDir, name, 'SKILL.md');
    const st = lstatOrNull(file);
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      out.push({ name, description: '', mtimeMs: null, error: 'missing-skill-md' });
      continue;
    }
    let text = null;
    if (st.size <= MAX_SKILL_MD_BYTES) {
      try { text = fs.readFileSync(file, 'utf8'); } catch { text = null; }
    }
    const parsed = text === null ? null : parseSkillFrontmatter(text);
    const description = parsed && parsed.ok && typeof parsed.fields.description === 'string'
      ? parsed.fields.description.trim()
      : '';
    out.push({ name, description, mtimeMs: st.mtimeMs, error: text === null ? 'unreadable-skill-md' : null });
  }
  return out;
}

// catalog.json items: "skills/<name>" → { collection, updatedAt, ... }; yüklenemezse boş harita.
function loadCatalogItems(resolved) {
  if (typeof loadCatalogMetadata !== 'function') return {};
  try {
    const loaded = loadCatalogMetadata({ resolved });
    return loaded && loaded.status === 'ok' && loaded.items && typeof loaded.items === 'object' ? loaded.items : {};
  } catch {
    return {};
  }
}

function enabledHarnesses(resolved) {
  const paths = (resolved && resolved.paths) || {};
  let list;
  try {
    list = resolveHarnesses({
      config: resolved && resolved.config,
      paths,
      homeDir: paths.home,
      legacy: !!(resolved && resolved.legacy),
    });
  } catch {
    list = [];
  }
  return (list || []).filter((h) => h && h.enabled).map((h) => h.id).sort(compareStrings);
}

// Bütçe limiti: seçenek override > resolved.config.contextBudgetTokens (config.js henüz bu alanı
// taşımıyorsa) > kullanıcı config.json > hub.json > varsayılan 4000. Her iki dosya da güvenli okunur.
function readBudgetFromJson(file) {
  if (typeof file !== 'string' || !file) return null;
  const read = loadJsonFile(file);
  if (!read || read.error || !read.exists || !read.value || typeof read.value !== 'object') return null;
  const raw = read.value.contextBudgetTokens;
  return Number.isInteger(raw) && raw > 0 ? raw : null;
}

function budgetLimit(resolved, override) {
  if (Number.isInteger(override) && override > 0) return override;
  const config = (resolved && resolved.config) || {};
  if (Number.isInteger(config.contextBudgetTokens) && config.contextBudgetTokens > 0) return config.contextBudgetTokens;
  const paths = (resolved && resolved.paths) || {};
  return readBudgetFromJson(paths.userConfigPath)
    || readBudgetFromJson(paths.hubConfigFile)
    || DEFAULT_BUDGET_TOKENS;
}

const NO_COLLECTION = '(none)';

/**
 * Context bütçesi raporu: etkin harness başına / koleksiyon başına description maliyeti,
 * en uzun açıklamalar, Agent Skills limit ihlalleri ve bütçe karşılaştırması.
 * @param {{ resolved?: object, budgetTokens?: number, top?: number }} [opts]
 */
function computeContextBudget({ resolved = resolveConfig(), budgetTokens, top = TOP_DESCRIPTIONS } = {}) {
  const items = loadCatalogItems(resolved);
  const skills = collectSkills(resolved).map((s) => {
    const meta = items[`skills/${s.name}`];
    const collection = meta && typeof meta.collection === 'string' && meta.collection ? meta.collection : null;
    return {
      name: s.name,
      collection,
      descriptionChars: s.description.length,
      estimatedTokens: Math.ceil(s.description.length / CHARS_PER_TOKEN),
    };
  });
  const descriptionChars = skills.reduce((sum, s) => sum + s.descriptionChars, 0);
  const estimatedTokens = Math.ceil(descriptionChars / CHARS_PER_TOKEN);
  const total = { skills: skills.length, descriptionChars, estimatedTokens };

  const harnesses = enabledHarnesses(resolved).map((id) => ({
    harness: id, skills: total.skills, descriptionChars, estimatedTokens,
  }));

  const byCollection = new Map();
  for (const s of skills) {
    const key = s.collection || NO_COLLECTION;
    if (!byCollection.has(key)) byCollection.set(key, { collection: key, skills: 0, descriptionChars: 0 });
    const row = byCollection.get(key);
    row.skills += 1;
    row.descriptionChars += s.descriptionChars;
  }
  const collections = [...byCollection.values()]
    .map((c) => ({ ...c, estimatedTokens: Math.ceil(c.descriptionChars / CHARS_PER_TOKEN) }))
    .sort((a, b) => (b.descriptionChars - a.descriptionChars) || compareStrings(a.collection, b.collection));

  const limitN = Number.isInteger(top) && top > 0 ? top : TOP_DESCRIPTIONS;
  const largest = skills.slice()
    .sort((a, b) => (b.descriptionChars - a.descriptionChars) || compareStrings(a.name, b.name))
    .slice(0, limitN)
    .map((s) => ({ name: s.name, chars: s.descriptionChars, tokens: s.estimatedTokens }));

  const violations = [];
  for (const s of skills) {
    if (s.name.length > NAME_LIMIT) violations.push({ skill: s.name, field: 'name', length: s.name.length, limit: NAME_LIMIT });
    if (s.descriptionChars > DESCRIPTION_LIMIT) {
      violations.push({ skill: s.name, field: 'description', length: s.descriptionChars, limit: DESCRIPTION_LIMIT });
    }
  }

  const limit = budgetLimit(resolved, budgetTokens);
  const budget = {
    limit,
    over: estimatedTokens > limit,
    ratio: limit > 0 ? Number((estimatedTokens / limit).toFixed(2)) : null,
  };
  return {
    charsPerToken: CHARS_PER_TOKEN,
    budget,
    skills,
    total,
    harnesses,
    collections,
    largest,
    violations,
  };
}

function jaccard(a, b) {
  let intersection = 0;
  for (const tok of a) if (b.has(tok)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Description çakışması tespiti: frontmatter description'ları küçük harf kelime token'larına ayrılır
 * (stopword'ler atılır), çiftler Jaccard benzerliğiyle karşılaştırılır: >= 0.6 likely, >= minScore possible.
 * byCollection: aynı isim öneki paylaşan skill grupları (inceleme ipucu). Deterministik, çevrimdışı.
 * @param {{ resolved?: object, minScore?: number }} [opts]
 */
function detectCollisions({ resolved = resolveConfig(), minScore = POSSIBLE_JOINED_AT } = {}) {
  const threshold = Number.isFinite(minScore) && minScore > 0 && minScore < 1 ? minScore : POSSIBLE_JOINED_AT;
  const skills = collectSkills(resolved)
    .map((s) => ({ name: s.name, tokens: new Set(tokenizeWords(s.description)) }))
    .filter((s) => s.tokens.size > 0);
  const pairs = [];
  for (let i = 0; i < skills.length; i++) {
    for (let j = i + 1; j < skills.length; j++) {
      const score = jaccard(skills[i].tokens, skills[j].tokens);
      if (score < threshold) continue;
      const shared = [...skills[i].tokens].filter((tok) => skills[j].tokens.has(tok)).sort(compareStrings);
      pairs.push({
        a: skills[i].name,
        b: skills[j].name,
        score: Number(score.toFixed(3)),
        level: score >= LIKELY_JOINED_AT ? 'likely' : 'possible',
        shared,
      });
    }
  }
  pairs.sort((x, y) => (y.score - x.score) || compareStrings(x.a, y.a) || compareStrings(x.b, y.b));

  const groups = new Map();
  for (const s of skills) {
    const prefix = s.name.split('-')[0];
    if (!groups.has(prefix)) groups.set(prefix, { prefix, skills: new Set(), pairs: 0 });
    groups.get(prefix).skills.add(s.name);
  }
  for (const p of pairs) {
    const prefix = p.a.split('-')[0];
    if (prefix === p.b.split('-')[0] && groups.has(prefix)) groups.get(prefix).pairs += 1;
  }
  const byCollection = [...groups.values()]
    .filter((g) => g.skills.size >= 2)
    .map((g) => ({ prefix: g.prefix, count: g.skills.size, skills: [...g.skills].sort(compareStrings), pairs: g.pairs }))
    .sort((x, y) => (y.pairs - x.pairs) || (y.count - x.count) || compareStrings(x.prefix, y.prefix));

  return {
    pairs,
    byCollection,
    summary: {
      skills: skills.length,
      likely: pairs.filter((p) => p.level === 'likely').length,
      possible: pairs.filter((p) => p.level === 'possible').length,
    },
  };
}

// Kullanım verisi: { skills: { name: { uses, lastUsedAt } } } ya da doğrudan { name: {...} }; string ise dosya yolu.
function normalizeUsage(usage) {
  if (usage === null || usage === undefined) return null;
  let raw = usage;
  if (typeof usage === 'string') {
    const st = lstatOrNull(usage);
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_USAGE_BYTES) return null;
    try {
      raw = JSON.parse(fs.readFileSync(usage, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const table = raw.skills && typeof raw.skills === 'object' && !Array.isArray(raw.skills) ? raw.skills : raw;
  return new Map(Object.entries(table));
}

// Tazelik zaman damgası: catalog updatedAt (ISO tarih/tarih-saat) varsa o, yoksa SKILL.md mtime (ms).
function freshnessTimestamp(meta, mtimeMs) {
  if (meta && typeof meta.updatedAt === 'string') {
    const ts = Date.parse(meta.updatedAt.length === 10 ? `${meta.updatedAt}T00:00:00Z` : meta.updatedAt);
    if (!Number.isNaN(ts)) return ts;
  }
  return Number.isFinite(mtimeMs) ? mtimeMs : null;
}

// <= 30 gün → 100, 365 günde doğrusal olarak 0.
function linearFreshness(ageDays) {
  if (ageDays <= FRESH_DAYS) return 100;
  if (ageDays >= STALE_DAYS) return 0;
  return (100 * (STALE_DAYS - ageDays)) / (STALE_DAYS - FRESH_DAYS);
}

function usageScore(table, name, now) {
  if (table === null) return 50;
  const entry = table.get(name);
  if (!entry || typeof entry !== 'object' || !(Number(entry.uses) > 0)) return 0;
  const last = typeof entry.lastUsedAt === 'string' ? Date.parse(entry.lastUsedAt) : NaN;
  if (Number.isNaN(last)) return 0;
  return linearFreshness(Math.max(0, (now - last) / DAY_MS));
}

/**
 * Skill başına 0-100 danışma niteliğinde fitness skoru: eval %40 (evaluateSkills), doctor %30
 * (hub içeriği error/warn başına -15, taban 0), tazelik %15, kullanım %15 (kullanım verisi yoksa nötr 50).
 * @param {{ resolved?: object, usage?: object|string|null, now?: Date|number, doctor?: object }} [opts]
 */
function computeFitness({ resolved = resolveConfig(), usage = null, now = new Date(), doctor = null } = {}) {
  const items = loadCatalogItems(resolved);
  const nowMs = now instanceof Date ? now.getTime() : (Number.isFinite(now) ? now : Date.now());
  const evalRes = evaluateSkills({ resolved });
  const evalScores = new Map(evalRes.skills.map((s) => [s.name, s.score]));
  const doctorRes = doctor && Array.isArray(doctor.issues) ? doctor : runDoctor({ resolved });
  const issueCounts = new Map();
  for (const issue of doctorRes.issues) {
    if (issue.scope !== 'skill' || !issue.name) continue;
    if (issue.severity !== 'error' && issue.severity !== 'warn') continue;
    issueCounts.set(issue.name, (issueCounts.get(issue.name) || 0) + 1);
  }
  const usageTable = normalizeUsage(usage);

  const rows = collectSkills(resolved).map((s) => {
    const meta = items[`skills/${s.name}`];
    const evalScore = evalScores.has(s.name) ? evalScores.get(s.name) : 0;
    const doctorIssues = issueCounts.get(s.name) || 0;
    const doctorScore = Math.max(0, 100 - DOCTOR_ISSUE_PENALTY * doctorIssues);
    const ts = freshnessTimestamp(meta, s.mtimeMs);
    const ageDays = ts === null ? null : Math.max(0, (nowMs - ts) / DAY_MS);
    const freshness = ageDays === null ? 0 : linearFreshness(ageDays);
    const usageEntry = usageTable === null ? null : usageTable.get(s.name);
    const usageVal = usageScore(usageTable, s.name, nowMs);
    const score = round1(
      WEIGHTS.eval * evalScore + WEIGHTS.doctor * doctorScore + WEIGHTS.freshness * freshness + WEIGHTS.usage * usageVal,
    );
    return {
      name: s.name,
      score,
      grade: gradeFor(score),
      components: { eval: evalScore, doctor: doctorScore, freshness: round1(freshness), usage: round1(usageVal) },
      details: {
        ageDays: ageDays === null ? null : round1(ageDays),
        doctorIssues,
        uses: usageEntry && Number.isFinite(Number(usageEntry.uses)) ? Number(usageEntry.uses) : null,
        lastUsedAt: usageEntry && typeof usageEntry.lastUsedAt === 'string' ? usageEntry.lastUsedAt : null,
      },
    };
  });
  const grades = { A: 0, B: 0, C: 0, D: 0, F: 0 };
  let sum = 0;
  for (const row of rows) {
    grades[row.grade] += 1;
    sum += row.score;
  }
  return {
    weights: { ...WEIGHTS },
    usageProvided: usageTable !== null,
    skills: rows,
    summary: {
      count: rows.length,
      average: rows.length ? round1(sum / rows.length) : 0,
      grades,
    },
  };
}

function printIssueLine(lang, log, icon, code, scope, name, message) {
  log(t(lang, 'doctor.issueLine', { icon, code, scope, name: name || '-', message }));
}

/**
 * context komutu: bütçe (her zaman) + isteğe bağlı çakışma ve fitness raporu; insan ya da JSON çıktı.
 * Danışma niteliğindedir; exit kodu her zaman 0 (bütçe aşımı raporlanır ama hata sayılmaz).
 * @param {{ resolved?: object, json?: boolean, log?: Function, collisions?: boolean, fitness?: boolean,
 *           usage?: object|string|null, now?: Date|number, minScore?: number, budgetTokens?: number }} [opts]
 * @returns {number}
 */
function cmdContext({
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  collisions = false,
  fitness = false,
  usage = null,
  now = new Date(),
  minScore = POSSIBLE_JOINED_AT,
  budgetTokens,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const budget = computeContextBudget({ resolved, budgetTokens });
  const result = { budget };
  if (collisions) result.collisions = detectCollisions({ resolved, minScore });
  if (fitness) result.fitness = computeFitness({ resolved, usage, now });
  if (json === true) {
    log(JSON.stringify(result, null, 2));
    return 0;
  }

  const total = budget.total;
  const limit = budget.budget.limit;
  const pct = limit > 0 ? Math.round((total.estimatedTokens / limit) * 100) : 0;
  const state = budget.budget.over
    ? t(lang, 'context.over', { tokens: total.estimatedTokens - limit, pct })
    : t(lang, 'context.within', { pct });
  log(t(lang, 'context.header', {
    skills: total.skills,
    chars: total.descriptionChars,
    tokens: total.estimatedTokens,
    charsPerToken: budget.charsPerToken,
    limit,
    state,
  }));
  if (total.skills === 0) {
    log(t(lang, 'context.noSkills'));
    return 0;
  }
  if (budget.harnesses.length === 0) log(t(lang, 'context.harnessesNone'));
  for (const h of budget.harnesses) {
    log(t(lang, 'context.harnessLine', { harness: h.harness, skills: h.skills, chars: h.descriptionChars, tokens: h.estimatedTokens }));
  }
  if (budget.collections.length > 0) {
    log(t(lang, 'context.collectionsHeader'));
    for (const c of budget.collections) {
      log(t(lang, 'context.collectionLine', { collection: c.collection, skills: c.skills, chars: c.descriptionChars, tokens: c.estimatedTokens }));
    }
  }
  if (budget.largest.length > 0) {
    log(t(lang, 'context.largestHeader', { count: budget.largest.length }));
    for (const l of budget.largest) {
      log(t(lang, 'context.largestLine', { name: l.name, chars: l.chars, tokens: l.tokens }));
    }
  }
  if (budget.violations.length === 0) {
    log(t(lang, 'context.violationsNone'));
  } else {
    log(t(lang, 'context.violationsHeader'));
    for (const v of budget.violations) {
      log(t(lang, 'context.violationLine', { skill: v.skill, field: v.field, length: v.length, limit: v.limit }));
    }
  }

  if (result.collisions) {
    const c = result.collisions;
    if (c.pairs.length === 0) {
      log(t(lang, 'context.collisionsNone'));
    } else {
      log(t(lang, 'context.collisionsHeader', { likely: c.summary.likely, possible: c.summary.possible }));
      for (const p of c.pairs) {
        log(t(lang, 'context.collisionLine', { a: p.a, b: p.b, score: p.score.toFixed(2), level: p.level }));
      }
    }
    for (const g of c.byCollection) {
      log(t(lang, 'context.prefixHint', { prefix: g.prefix, count: g.count, skills: g.skills.join(', ') }));
    }
  }

  if (result.fitness) {
    const f = result.fitness;
    const g = f.summary.grades;
    log(t(lang, 'context.fitnessHeader', {
      count: f.summary.count, average: f.summary.average, A: g.A, B: g.B, C: g.C, D: g.D, F: g.F,
    }));
    if (!f.usageProvided) log(t(lang, 'context.fitnessUsageNote'));
    for (const s of f.skills) {
      log(t(lang, 'context.fitnessLine', {
        name: s.name, score: s.score, grade: s.grade, eval: s.components.eval, doctor: s.components.doctor,
        freshness: s.components.freshness, usage: s.components.usage,
      }));
    }
  }
  return 0;
}

module.exports = {
  CHARS_PER_TOKEN,
  DEFAULT_BUDGET_TOKENS,
  WEIGHTS,
  computeContextBudget,
  detectCollisions,
  computeFitness,
  cmdContext,
};
