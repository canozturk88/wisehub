'use strict';
// wise-skill-hub — statik skill değerlendirme rubriği (çevrimdışı, deterministik, LLM'siz).
// Sıfır bağımlılık, Node >= 22. Salt-okunur; güvenlik bulguları security.js'ten yeniden kullanılır.
const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./config.js');
const { parseSkillFrontmatter } = require('./doctor.js');
const { scanSecurity } = require('./security.js');
const { isValidName } = require('./setups.js');
const { t } = require('./messages.js');

const MAX_EVAL_BYTES = 1024 * 1024;

const CHECKS = [
  { id: 'metadata.frontmatter', dimension: 'metadata', points: 10, test: ({ fm }) => !!(fm && fm.ok && fm.fields.name && fm.fields.description) },
  { id: 'metadata.name-match', dimension: 'metadata', points: 5, test: ({ name, fm }) => !!(fm && fm.ok && fm.fields.name === name) },
  { id: 'metadata.description-length', dimension: 'metadata', points: 5, test: ({ fm }) => { const d = fm && fm.ok && fm.fields.description ? fm.fields.description.trim() : ''; return d.length >= 40 && d.length <= 1024; } },
  { id: 'metadata.name-format', dimension: 'metadata', points: 5, test: ({ name }) => isValidName(name) },
  { id: 'structure.body', dimension: 'structure', points: 5, test: ({ body }) => body.trim().length >= 100 },
  { id: 'structure.heading', dimension: 'structure', points: 5, test: ({ body }) => /^#{1,6}\s+\S/m.test(body) },
  { id: 'structure.list', dimension: 'structure', points: 5, test: ({ body }) => /^\s*(?:[-*+]|\d+\.)\s+\S/m.test(body) },
  { id: 'structure.code', dimension: 'structure', points: 5, test: ({ body }) => (body.match(/```/g) || []).length >= 2 },
  { id: 'structure.body-size', dimension: 'structure', points: 5, test: ({ body }) => body.trim().length >= 300 && body.length <= 30000 },
  { id: 'documentation.sections', dimension: 'documentation', points: 5, test: ({ body }) => (body.match(/^#{1,6}\s+\S/gm) || []).length >= 2 },
  { id: 'documentation.example', dimension: 'documentation', points: 5, test: ({ body }) => /example|usage|örnek|kullanım/i.test(body) },
  { id: 'documentation.command', dimension: 'documentation', points: 5, test: ({ body }) => /`[^`\n]+`/.test(body) || /!?\[[^\]]*\]\([^)]+\)/.test(body) },
  { id: 'documentation.no-placeholders', dimension: 'documentation', points: 5, test: ({ body }) => !/\b(?:TODO|FIXME|TBD)\b/.test(body) },
  { id: 'safety.high', dimension: 'safety', points: 12, test: ({ findings }) => !findings.some((f) => f.severity === 'high') },
  { id: 'safety.medium', dimension: 'safety', points: 6, test: ({ findings }) => !findings.some((f) => f.severity === 'medium') },
  { id: 'safety.low', dimension: 'safety', points: 2, test: ({ findings }) => !findings.some((f) => f.severity === 'low') },
  { id: 'clarity.no-long-line', dimension: 'clarity', points: 5, test: ({ body }) => !body.split(/\r?\n/).some((line) => line.length > 1000) },
  { id: 'clarity.concise', dimension: 'clarity', points: 5, test: ({ body }) => body.length <= 15000 },
];

const DIMENSIONS = ['metadata', 'structure', 'documentation', 'safety', 'clarity'];

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function listSkillNames(skillsDir) {
  const dirStat = typeof skillsDir === 'string' ? lstatOrNull(skillsDir) : null;
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    const st = lstatOrNull(path.join(skillsDir, entry.name));
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    names.push(entry.name);
  }
  return names.sort(compareStrings);
}

function gradeFor(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

// SKILL.md'yi güvenli okur: symlink/junction değil, düzenli dosya, <= 1MB.
function readSkillFile(skillsDir, name) {
  const file = path.join(skillsDir, name, 'SKILL.md');
  const st = lstatOrNull(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return { text: null, error: 'missing-skill-md' };
  if (st.size > MAX_EVAL_BYTES) return { text: null, error: 'skill-md-too-large' };
  try {
    return { text: fs.readFileSync(file, 'utf8'), error: null };
  } catch {
    return { text: null, error: 'unreadable-skill-md' };
  }
}

function evaluateSkill({ name, skillsDir, findings }) {
  const read = readSkillFile(skillsDir, name);
  const text = read.text || '';
  const fm = read.text === null ? { ok: false, fields: {}, body: '', error: read.error } : parseSkillFrontmatter(text);
  const body = read.text === null ? '' : (fm.body || '');
  const ctx = { name, fm, body, findings: findings || [] };
  const checks = [];
  const dimensions = {};
  for (const dim of DIMENSIONS) dimensions[dim] = 0;
  for (const check of CHECKS) {
    let passed = false;
    if (read.text !== null) {
      try { passed = !!check.test(ctx); } catch { passed = false; }
    }
    checks.push({ id: check.id, passed, points: passed ? check.points : 0 });
    if (passed) dimensions[check.dimension] += check.points;
  }
  const score = DIMENSIONS.reduce((sum, dim) => sum + dimensions[dim], 0);
  return { name, score, grade: gradeFor(score), dimensions, checks, error: read.error };
}

function evaluateSkills({ resolved = resolveConfig() } = {}) {
  const paths = resolved.paths;
  const names = listSkillNames(paths.skillsDir);
  const security = scanSecurity({ resolved });
  const findingsBySkill = new Map();
  for (const finding of security.findings) {
    const m = /^skills\/([^/]+)\//.exec(finding.file || '');
    if (!m) continue;
    if (!findingsBySkill.has(m[1])) findingsBySkill.set(m[1], []);
    findingsBySkill.get(m[1]).push(finding);
  }
  const skills = names.map((name) => evaluateSkill({
    name,
    skillsDir: paths.skillsDir,
    findings: findingsBySkill.get(name) || [],
  }));
  const grades = { A: 0, B: 0, C: 0, D: 0, F: 0 };
  let total = 0;
  for (const s of skills) {
    grades[s.grade] += 1;
    total += s.score;
  }
  const average = skills.length ? Number((total / skills.length).toFixed(1)) : 0;
  return { skills, summary: { count: skills.length, average, grades } };
}

function parseMinScore(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  const str = typeof value === 'number' ? String(value) : (typeof value === 'string' ? value : '');
  if (!/^\d+$/.test(str)) return { ok: false };
  const num = Number(str);
  if (!Number.isInteger(num) || num < 0 || num > 100) return { ok: false };
  return { ok: true, value: num };
}

const MAX_MODEL_SKILL_CHARS = 12000;

function extractModelJson(content) {
  if (content && typeof content === 'object' && !Array.isArray(content)) return content;
  if (typeof content !== 'string') return null;
  let text = content.trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const tryParse = (s) => {
    try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
  };
  const direct = tryParse(text);
  if (direct) return direct;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) return tryParse(text.slice(start, end + 1));
  return null;
}

// İsteğe bağlı model değerlendirmesi: OpenAI uyumlu chat completions endpoint'ine POST atar.
// API anahtarı ve endpoint query'si asla çıktıya/hataya yazılmaz.
async function reviewSkillWithModel({
  skillText,
  model,
  endpoint,
  apiKey = null,
  fetchImpl = null,
  timeoutMs = 30000,
} = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { model, ok: false, error: 'no-fetch' };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs > 0 ? timeoutMs : 30000) : null;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const prompt = typeof skillText === 'string' ? skillText.slice(0, MAX_MODEL_SKILL_CHARS) : '';
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller ? controller.signal : undefined,
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are evaluating an AI coding skill prompt. Return strict JSON: {"score": <0-100 integer>, "summary": "<max 200 chars>"}.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res || typeof res.ok !== 'boolean' || !res.ok) {
      return { model, ok: false, error: `http-${res && res.status ? res.status : 'error'}` };
    }
    let data;
    try { data = await res.json(); } catch { return { model, ok: false, error: 'invalid-response' }; }
    const content = data && Array.isArray(data.choices) && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : (data && data.content !== undefined ? data.content : data);
    const parsed = extractModelJson(content);
    if (!parsed || typeof parsed.score !== 'number' || !Number.isFinite(parsed.score)) {
      return { model, ok: false, error: 'invalid-response' };
    }
    const score = Math.max(0, Math.min(100, Math.round(parsed.score)));
    const summary = typeof parsed.summary === 'string' ? parsed.summary.slice(0, 500) : '';
    return { model, ok: true, score, summary };
  } catch (err) {
    const error = err && err.name === 'AbortError' ? 'timeout' : 'network-error';
    return { model, ok: false, error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runModelEval({
  model, endpoint, apiKey, fetchImpl, timeoutMs,
  resolved, skills, summary, threshold, json, log, errorLog, lang, result,
}) {
  if (typeof endpoint !== 'string' || endpoint.trim() === '') {
    errorLog(t(lang, 'eval.modelEndpointMissing'));
    return 1;
  }
  for (const s of skills) {
    const read = readSkillFile(resolved.paths.skillsDir, s.name);
    if (read.text === null) {
      s.modelReview = { model, ok: false, error: read.error || 'missing-skill-md' };
      continue;
    }
    s.modelReview = await reviewSkillWithModel({
      skillText: read.text,
      model,
      endpoint,
      apiKey,
      fetchImpl,
      timeoutMs,
    });
  }
  if (json) {
    log(JSON.stringify(result, null, 2));
  } else if (skills.length === 0) {
    log(t(lang, 'eval.noSkills'));
  } else {
    log(t(lang, 'eval.header', { count: skills.length }));
    for (const s of skills) {
      log(t(lang, 'eval.row', {
        name: s.name,
        score: s.score,
        grade: s.grade,
        metadata: s.dimensions.metadata,
        structure: s.dimensions.structure,
        documentation: s.dimensions.documentation,
        safety: s.dimensions.safety,
        clarity: s.dimensions.clarity,
      }));
      const mr = s.modelReview;
      if (mr && mr.ok) {
        log(t(lang, 'eval.modelLine', { model: mr.model, score: mr.score, summary: mr.summary || '-' }));
      } else if (mr) {
        log(t(lang, 'eval.modelFailed', { model: mr.model, error: mr.error }));
      }
    }
    log(t(lang, 'eval.summary', {
      average: summary.average,
      A: summary.grades.A, B: summary.grades.B, C: summary.grades.C, D: summary.grades.D, F: summary.grades.F,
    }));
  }
  if (threshold !== null && skills.some((s) => s.score < threshold)) return 1;
  if (skills.some((s) => s.modelReview && s.modelReview.ok === false)) return 1;
  return 0;
}

function cmdEval({
  skillNames = [],
  resolved = resolveConfig(),
  json = false,
  minScore = null,
  model = null,
  endpoint,
  apiKey,
  fetchImpl,
  timeoutMs = 30000,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const parsedMin = parseMinScore(minScore);
  if (!parsedMin.ok) {
    errorLog(t(lang, 'eval.invalidMinScore', { value: String(minScore) }));
    return 1;
  }
  const threshold = parsedMin.value;

  const all = evaluateSkills({ resolved });
  const known = new Set(all.skills.map((s) => s.name));
  const requested = Array.isArray(skillNames) ? skillNames.filter((x) => typeof x === 'string' && x !== '') : [];
  for (const name of requested) {
    if (!isValidName(name) || !known.has(name)) {
      errorLog(t(lang, 'eval.notFound', { name }));
      return 1;
    }
  }
  let skills = all.skills;
  if (requested.length > 0) {
    const wanted = new Set(requested);
    skills = all.skills.filter((s) => wanted.has(s.name));
  }
  let total = 0;
  const grades = { A: 0, B: 0, C: 0, D: 0, F: 0 };
  for (const s of skills) {
    total += s.score;
    grades[s.grade] += 1;
  }
  const summary = {
    count: skills.length,
    average: skills.length ? Number((total / skills.length).toFixed(1)) : 0,
    grades,
  };
  const result = { skills, summary, minScore: threshold };

  if (model) {
    return runModelEval({
      model,
      endpoint: endpoint !== undefined ? endpoint : process.env.WISE_SKILL_HUB_EVAL_ENDPOINT,
      apiKey: apiKey !== undefined ? apiKey : process.env.WISE_SKILL_HUB_EVAL_API_KEY,
      fetchImpl,
      timeoutMs,
      resolved,
      skills,
      summary,
      threshold,
      json,
      log,
      errorLog,
      lang,
      result,
    });
  }

  if (json) {
    log(JSON.stringify(result, null, 2));
  } else if (skills.length === 0) {
    log(t(lang, 'eval.noSkills'));
  } else {
    log(t(lang, 'eval.header', { count: skills.length }));
    for (const s of skills) {
      log(t(lang, 'eval.row', {
        name: s.name,
        score: s.score,
        grade: s.grade,
        metadata: s.dimensions.metadata,
        structure: s.dimensions.structure,
        documentation: s.dimensions.documentation,
        safety: s.dimensions.safety,
        clarity: s.dimensions.clarity,
      }));
    }
    log(t(lang, 'eval.summary', {
      average: summary.average,
      A: grades.A, B: grades.B, C: grades.C, D: grades.D, F: grades.F,
    }));
  }

  if (threshold !== null && skills.some((s) => s.score < threshold)) return 1;
  return 0;
}

module.exports = {
  MAX_EVAL_BYTES,
  CHECKS,
  evaluateSkills,
  gradeFor,
  parseMinScore,
  extractModelJson,
  reviewSkillWithModel,
  cmdEval,
};
