'use strict';
// wisehub — statik skill değerlendirme rubriği (çevrimdışı, deterministik, LLM'siz).
// Sıfır bağımlılık, Node >= 22. Salt-okunur; güvenlik bulguları security.js'ten yeniden kullanılır.
const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./config.js');
const { parseSkillFrontmatter, stripCode } = require('./doctor.js');
const { scanSecurity } = require('./security.js');
const { isValidName } = require('./setups.js');
const { t } = require('./messages.js');

const MAX_EVAL_BYTES = 1024 * 1024;

// Düz yazı (prose): fenced code blokları (çit uzunluğuna duyarlı) ve satır içi kod ayıklanmış gövde.
// Yapı/dokümantasyon/netlik kontrolleri bu görünümde çalışır; böylece bir bash bloğundaki "# yorum"
// başlık, YAML'deki "- öge" liste sayılmaz. Kodun varlığını ölçen kontroller (structure.code,
// documentation.command) ve toplam boyutu ölçen clarity.concise ham gövdeyi kullanır.
// documentation.description-alignment (5 puan) eklenirken toplam 100'de kalması için
// documentation.example 2, documentation.command 3 puana indirildi (documentation toplamı 20).
const ALIGNMENT_THRESHOLD = 0.3;
// Açıklama-gövde hizalaması ve çakışma tespiti için ortak stopword listesi (en + tr).
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'when', 'use', 'using', 'used', 'your', 'you', 'are', 'not',
  'into', 'onto', 'how', 'what', 'which', 'will', 'can', 'all', 'any', 'per', 'via', 'its', 'his', 'her', 'their',
  've', 'ile', 'için', 'bu', 'bir', 'da', 'de', 'şu', 'her', 'veya', 'ya', 'gibi', 'olan', 'olarak', 'daha', 'en',
  'çok', 'az', 'tarafından', 'kadar', 'sonra', 'önce', 'göre',
]);

// Küçük harf, harf/rakam dizisi token'ları (Türkçe karakterler dahil); stopword ve < 3 karakterlikler atılır.
function tokenizeWords(text) {
  const matches = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return matches.filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

// Açıklamadaki anahtar kelimelerin gövdede geçme oranı (0-1). Açıklamada ölçülebilir token yoksa 1 (cezalandırılmaz).
// Eşleşme: birebir token ya da (>= 4 karakter) birinin diğeriyle başlaması (test/tests gibi çekimler için).
function descriptionAlignment(description, prose) {
  const desc = tokenizeWords(description);
  if (desc.length === 0) return 1;
  const words = tokenizeWords(prose);
  const hit = (tok) => words.some((w) => w === tok
    || (tok.length >= 4 && w.startsWith(tok))
    || (w.length >= 4 && tok.startsWith(w)));
  return desc.filter(hit).length / desc.length;
}

const CHECKS = [
  { id: 'metadata.frontmatter', dimension: 'metadata', points: 10, test: ({ fm }) => !!(fm && fm.ok && fm.fields.name && fm.fields.description) },
  { id: 'metadata.name-match', dimension: 'metadata', points: 5, test: ({ name, fm }) => !!(fm && fm.ok && fm.fields.name === name) },
  { id: 'metadata.description-length', dimension: 'metadata', points: 5, test: ({ fm }) => { const d = fm && fm.ok && fm.fields.description ? fm.fields.description.trim() : ''; return d.length >= 40 && d.length <= 1024; } },
  { id: 'metadata.name-format', dimension: 'metadata', points: 5, test: ({ name }) => isValidName(name) },
  { id: 'structure.body', dimension: 'structure', points: 5, test: ({ prose }) => prose.trim().length >= 100 },
  { id: 'structure.heading', dimension: 'structure', points: 5, test: ({ prose }) => /^#{1,6}\s+\S/m.test(prose) },
  { id: 'structure.list', dimension: 'structure', points: 5, test: ({ prose }) => /^\s*(?:[-*+]|\d+\.)\s+\S/m.test(prose) },
  { id: 'structure.code', dimension: 'structure', points: 5, test: ({ body }) => (body.match(/```/g) || []).length >= 2 },
  { id: 'structure.body-size', dimension: 'structure', points: 5, test: ({ prose }) => prose.trim().length >= 300 && prose.length <= 30000 },
  { id: 'documentation.sections', dimension: 'documentation', points: 5, test: ({ prose }) => (prose.match(/^#{1,6}\s+\S/gm) || []).length >= 2 },
  { id: 'documentation.example', dimension: 'documentation', points: 2, test: ({ prose }) => /example|usage|örnek|kullanım/i.test(prose) },
  { id: 'documentation.command', dimension: 'documentation', points: 3, test: ({ body }) => /`[^`\n]+`/.test(body) || /!?\[[^\]]*\]\([^)]+\)/.test(body) },
  // Yer tutucu yalnız skill'in kendi düz yazısında satır başındaki görev işareti sayılır (TODO:/FIXME:);
  // kod bloğundaki ya da satır içi koddaki TODO (ör. "# TODO: implement") göz ardı edilir.
  { id: 'documentation.no-placeholders', dimension: 'documentation', points: 5, test: ({ prose }) => !/^[ \t]*(?:[-*+][ \t]+)?(?:TODO|FIXME):/m.test(prose) },
  { id: 'documentation.description-alignment', dimension: 'documentation', points: 5, test: ({ fm, prose }) => descriptionAlignment(fm && fm.ok ? fm.fields.description : '', prose) >= ALIGNMENT_THRESHOLD },
  { id: 'safety.high', dimension: 'safety', points: 12, test: ({ findings }) => !findings.some((f) => f.severity === 'high') },
  { id: 'safety.medium', dimension: 'safety', points: 6, test: ({ findings }) => !findings.some((f) => f.severity === 'medium') },
  { id: 'safety.low', dimension: 'safety', points: 2, test: ({ findings }) => !findings.some((f) => f.severity === 'low') },
  { id: 'clarity.no-long-line', dimension: 'clarity', points: 5, test: ({ prose }) => !prose.split(/\r?\n/).some((line) => line.length > 1000) },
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
  const ctx = { name, fm, body, prose: stripCode(body), findings: findings || [] };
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
const SCENARIO_FILE = 'scenarios.json';
const MAX_SCENARIO_FILE_BYTES = 256 * 1024;
const MAX_SCENARIO_PROMPT_CHARS = 4000;
const MAX_SCENARIO_RESPONSE_CHARS = 2000;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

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

function extractAssistantText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === 'string') parts.push(part);
      else if (part && typeof part.text === 'string') parts.push(part.text);
      else if (part && typeof part.content === 'string') parts.push(part.content);
    }
    return parts.join('');
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    try { return JSON.stringify(content); } catch { return null; }
  }
  return null;
}

// OpenAI uyumlu chat completions çağrısı; ağ hatası/HTTP kodu dışında ayrıntı sızdırmaz.
async function callChatCompletion({
  messages,
  model,
  endpoint,
  apiKey = null,
  fetchImpl = null,
  timeoutMs = 30000,
} = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { ok: false, error: 'no-fetch' };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs > 0 ? timeoutMs : 30000) : null;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller ? controller.signal : undefined,
      body: JSON.stringify({ model, temperature: 0, messages }),
    });
    if (!res || typeof res.ok !== 'boolean' || !res.ok) {
      return { ok: false, error: `http-${res && res.status ? res.status : 'error'}` };
    }
    let data;
    try { data = await res.json(); } catch { return { ok: false, error: 'invalid-response' }; }
    const content = data && Array.isArray(data.choices) && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : (data && data.content !== undefined ? data.content : data);
    if (content === undefined || content === null) return { ok: false, error: 'invalid-response' };
    return { ok: true, content };
  } catch (err) {
    const error = err && err.name === 'AbortError' ? 'timeout' : 'network-error';
    return { ok: false, error };
  } finally {
    if (timer) clearTimeout(timer);
  }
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
  const prompt = typeof skillText === 'string' ? skillText.slice(0, MAX_MODEL_SKILL_CHARS) : '';
  const call = await callChatCompletion({
    model,
    endpoint,
    apiKey,
    fetchImpl,
    timeoutMs,
    messages: [
      { role: 'system', content: 'You are evaluating an AI coding skill prompt. Return strict JSON: {"score": <0-100 integer>, "summary": "<max 200 chars>"}.' },
      { role: 'user', content: prompt },
    ],
  });
  if (!call.ok) return { model, ok: false, error: call.error };
  const parsed = extractModelJson(call.content);
  if (!parsed || typeof parsed.score !== 'number' || !Number.isFinite(parsed.score)) {
    return { model, ok: false, error: 'invalid-response' };
  }
  const score = Math.max(0, Math.min(100, Math.round(parsed.score)));
  const summary = typeof parsed.summary === 'string' ? parsed.summary.slice(0, 500) : '';
  return { model, ok: true, score, summary };
}

function validateScenarios(raw) {
  const fail = (error) => ({ ok: false, error });
  if (!isPlainObject(raw)) return fail('Scenarios must be a JSON object');
  for (const key of Object.keys(raw)) {
    if (!['version', 'scenarios'].includes(key)) return fail(`Unknown field: ${key}`);
  }
  if (raw.version !== 1) return fail('version must be 1');
  if (!Array.isArray(raw.scenarios) || raw.scenarios.length === 0) {
    return fail('scenarios must be a non-empty array');
  }
  const names = new Set();
  const out = [];
  for (const item of raw.scenarios) {
    if (!isPlainObject(item)) return fail('Scenario must be a JSON object');
    for (const key of Object.keys(item)) {
      if (!['name', 'prompt', 'expect', 'forbid', 'caseSensitive'].includes(key)) {
        return fail(`Unknown scenario field: ${key}`);
      }
    }
    if (typeof item.name !== 'string' || item.name.trim() === ''
      || item.name.length > 80 || /[\x00-\x1f\x7f]/.test(item.name)) {
      return fail('Invalid scenario name');
    }
    const name = item.name.trim();
    if (names.has(name)) return fail(`Duplicate scenario name: ${name}`);
    names.add(name);
    if (typeof item.prompt !== 'string' || item.prompt.trim() === '') {
      return fail(`Scenario ${name} prompt must be non-empty`);
    }
    if (item.prompt.length > MAX_SCENARIO_PROMPT_CHARS) {
      return fail(`Scenario ${name} prompt is too long`);
    }
    const normalizeList = (value) => {
      if (value === undefined) return { ok: true, list: [] };
      if (!Array.isArray(value)) return { ok: false };
      const list = [];
      for (const entry of value) {
        if (typeof entry !== 'string' || entry.trim() === '' || entry.length > 200) return { ok: false };
        list.push(entry.trim());
      }
      return { ok: true, list };
    };
    const expect = normalizeList(item.expect);
    if (!expect.ok) return fail(`Scenario ${name} expect must contain non-empty strings`);
    const forbid = normalizeList(item.forbid);
    if (!forbid.ok) return fail(`Scenario ${name} forbid must contain non-empty strings`);
    if (expect.list.length === 0 && forbid.list.length === 0) {
      return fail(`Scenario ${name} needs expect or forbid checks`);
    }
    if (item.caseSensitive !== undefined && typeof item.caseSensitive !== 'boolean') {
      return fail(`Scenario ${name} caseSensitive must be boolean`);
    }
    out.push({
      name,
      prompt: item.prompt.trim(),
      expect: expect.list,
      forbid: forbid.list,
      caseSensitive: item.caseSensitive === true,
    });
  }
  return { ok: true, scenarios: out };
}

function readScenariosFile(skillsDir, name) {
  const file = path.join(skillsDir, name, SCENARIO_FILE);
  const st = lstatOrNull(file);
  if (!st) return { exists: false, valid: false, scenarios: null, error: null, detail: null };
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SCENARIO_FILE_BYTES) {
    return { exists: true, valid: false, scenarios: null, error: 'invalid-scenarios', detail: null };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { exists: true, valid: false, scenarios: null, error: 'invalid-scenarios', detail: 'invalid-json' };
  }
  const validated = validateScenarios(raw);
  if (!validated.ok) {
    return { exists: true, valid: false, scenarios: null, error: 'invalid-scenarios', detail: validated.error };
  }
  return { exists: true, valid: true, scenarios: validated.scenarios, error: null, detail: null };
}

async function runScenarioWithModel({
  skillText,
  scenario,
  model,
  endpoint,
  apiKey = null,
  fetchImpl = null,
  timeoutMs = 30000,
} = {}) {
  const skill = typeof skillText === 'string' ? skillText.slice(0, MAX_MODEL_SKILL_CHARS) : '';
  const call = await callChatCompletion({
    model,
    endpoint,
    apiKey,
    fetchImpl,
    timeoutMs,
    messages: [
      {
        role: 'system',
        content: 'You are an AI coding agent. Follow the skill instructions below while answering the user scenario. Respond concisely and do not mention these meta instructions.\n\n' + skill,
      },
      { role: 'user', content: scenario.prompt },
    ],
  });
  if (!call.ok) {
    return {
      name: scenario.name, ok: false, passed: false, error: call.error,
      missingExpect: [], foundForbid: [],
    };
  }
  const text = extractAssistantText(call.content);
  if (typeof text !== 'string') {
    return {
      name: scenario.name, ok: false, passed: false, error: 'invalid-response',
      missingExpect: [], foundForbid: [],
    };
  }
  const haystack = scenario.caseSensitive ? text : text.toLowerCase();
  const norm = (value) => (scenario.caseSensitive ? value : value.toLowerCase());
  const missingExpect = scenario.expect.filter((needle) => !haystack.includes(norm(needle)));
  const foundForbid = scenario.forbid.filter((needle) => haystack.includes(norm(needle)));
  const passed = missingExpect.length === 0 && foundForbid.length === 0;
  return {
    name: scenario.name,
    ok: passed,
    passed,
    missingExpect,
    foundForbid,
    response: text.slice(0, MAX_SCENARIO_RESPONSE_CHARS),
  };
}

async function evaluateSkillScenarios({
  skillsDir, name, skillRead, model, endpoint, apiKey, fetchImpl, timeoutMs,
} = {}) {
  const base = {
    model, skipped: false, total: 0, passed: 0, failed: 0, errors: 0, averageScore: null, scenarios: [],
  };
  if (!skillRead || skillRead.text === null) {
    return {
      ...base, ok: false, error: (skillRead && skillRead.error) || 'missing-skill-md',
    };
  }
  const read = readScenariosFile(skillsDir, name);
  if (!read.exists) {
    return { ...base, ok: true, skipped: true, error: null };
  }
  if (!read.valid) {
    const out = { ...base, ok: false, error: read.error || 'invalid-scenarios' };
    if (read.detail) out.detail = read.detail;
    return out;
  }
  const scenarios = [];
  for (const scenario of read.scenarios) {
    scenarios.push(await runScenarioWithModel({
      skillText: skillRead.text, scenario, model, endpoint, apiKey, fetchImpl, timeoutMs,
    }));
  }
  const total = scenarios.length;
  const passed = scenarios.filter((r) => r.passed === true).length;
  const errors = scenarios.filter((r) => !!r.error).length;
  const failed = total - passed - errors;
  const ok = errors === 0 && passed === total;
  return {
    model,
    ok,
    skipped: false,
    error: errors > 0 ? 'scenario-error' : (ok ? null : 'scenario-failed'),
    total,
    passed,
    failed,
    errors,
    averageScore: total ? Math.round((passed / total) * 100) : null,
    scenarios,
  };
}

function normalizeModels(model) {
  if (model === null || model === undefined) return [];
  const raw = Array.isArray(model) ? model : String(model).split(',');
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (name === '' || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function logScenarioResult(sr, lang, log) {
  if (!sr) return;
  if (sr.skipped) {
    log(t(lang, 'eval.modelScenariosSkipped', { model: sr.model }));
    return;
  }
  if (sr.total === 0 && sr.error) {
    log(t(lang, 'eval.modelScenariosError', { model: sr.model, error: sr.error }));
    return;
  }
  for (const sc of sr.scenarios || []) {
    if (sc.error) {
      log(t(lang, 'eval.scenarioError', { name: sc.name, error: sc.error }));
    } else if (sc.ok) {
      log(t(lang, 'eval.scenarioPass', { name: sc.name }));
    } else {
      log(t(lang, 'eval.scenarioFail', {
        name: sc.name,
        missing: sc.missingExpect && sc.missingExpect.length ? sc.missingExpect.join(', ') : '-',
        forbidden: sc.foundForbid && sc.foundForbid.length ? sc.foundForbid.join(', ') : '-',
      }));
    }
  }
  log(t(lang, 'eval.modelScenariosSummary', {
    model: sr.model, passed: sr.passed, total: sr.total, failed: sr.failed, errors: sr.errors,
  }));
}

async function runModelEval({
  models, endpoint, apiKey, fetchImpl, timeoutMs, scenarios,
  resolved, skills, summary, threshold, json, log, errorLog, lang, result,
}) {
  if (typeof endpoint !== 'string' || endpoint.trim() === '') {
    errorLog(t(lang, 'eval.modelEndpointMissing'));
    return 1;
  }
  const multi = models.length > 1;
  const modelSummaries = [];
  for (const model of models) {
    let reviewOk = 0;
    let reviewFailed = 0;
    let reviewSum = 0;
    let scenarioTotal = 0;
    let scenarioPassed = 0;
    let scenarioFailed = 0;
    let scenarioErrors = 0;
    let scenarioSkipped = 0;
    for (const s of skills) {
      const read = readSkillFile(resolved.paths.skillsDir, s.name);
      let review;
      if (read.text === null) {
        review = { model, ok: false, error: read.error || 'missing-skill-md' };
      } else {
        review = await reviewSkillWithModel({
          skillText: read.text, model, endpoint, apiKey, fetchImpl, timeoutMs,
        });
      }
      if (multi) {
        if (!Array.isArray(s.modelReviews)) s.modelReviews = [];
        s.modelReviews.push(review);
      } else {
        s.modelReview = review;
      }
      if (review.ok) {
        reviewOk += 1;
        reviewSum += review.score;
      } else {
        reviewFailed += 1;
      }
      if (scenarios) {
        let scen;
        if (read.text === null) {
          scen = {
            model, ok: false, skipped: false, error: read.error || 'missing-skill-md',
            total: 0, passed: 0, failed: 0, errors: 0, averageScore: null, scenarios: [],
          };
        } else {
          scen = await evaluateSkillScenarios({
            skillsDir: resolved.paths.skillsDir, name: s.name, skillRead: read,
            model, endpoint, apiKey, fetchImpl, timeoutMs,
          });
        }
        if (multi) {
          if (!Array.isArray(s.modelScenarios)) s.modelScenarios = [];
          s.modelScenarios.push(scen);
        } else {
          s.modelScenarios = scen;
        }
        if (scen.skipped) {
          scenarioSkipped += 1;
        } else {
          scenarioTotal += scen.total;
          scenarioPassed += scen.passed;
          scenarioFailed += scen.failed;
          scenarioErrors += scen.errors + (scen.total === 0 && scen.ok === false ? 1 : 0);
        }
      }
    }
    const reviewAverage = reviewOk > 0 ? Number((reviewSum / reviewOk).toFixed(1)) : null;
    const scenarioAverage = scenarioTotal > 0 ? Math.round((scenarioPassed / scenarioTotal) * 100) : null;
    const parts = [];
    if (reviewAverage !== null) parts.push(reviewAverage);
    if (scenarios && scenarioAverage !== null) parts.push(scenarioAverage);
    const combinedScore = parts.length
      ? Number((parts.reduce((a, b) => a + b, 0) / parts.length).toFixed(1))
      : null;
    modelSummaries.push({
      model,
      review: { checked: skills.length, ok: reviewOk, failed: reviewFailed, averageScore: reviewAverage },
      scenarios: {
        enabled: !!scenarios,
        total: scenarioTotal,
        passed: scenarioPassed,
        failed: scenarioFailed,
        errors: scenarioErrors,
        skippedSkills: scenarioSkipped,
        averageScore: scenarioAverage,
      },
      combinedScore,
    });
  }
  let bestModel = null;
  let bestScore = null;
  for (const m of modelSummaries) {
    if (m.combinedScore === null) continue;
    if (bestScore === null || m.combinedScore > bestScore) {
      bestScore = m.combinedScore;
      bestModel = m.model;
    }
  }
  result.modelComparison = { models: modelSummaries, bestModel };

  const showComparison = multi || scenarios;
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
      if (multi) {
        for (const mr of s.modelReviews || []) {
          if (mr && mr.ok) {
            log(t(lang, 'eval.modelLine', { model: mr.model, score: mr.score, summary: mr.summary || '-' }));
          } else if (mr) {
            log(t(lang, 'eval.modelFailed', { model: mr.model, error: mr.error }));
          }
        }
        if (scenarios) {
          for (const scen of s.modelScenarios || []) logScenarioResult(scen, lang, log);
        }
      } else {
        const mr = s.modelReview;
        if (mr && mr.ok) {
          log(t(lang, 'eval.modelLine', { model: mr.model, score: mr.score, summary: mr.summary || '-' }));
        } else if (mr) {
          log(t(lang, 'eval.modelFailed', { model: mr.model, error: mr.error }));
        }
        if (scenarios) logScenarioResult(s.modelScenarios, lang, log);
      }
    }
    log(t(lang, 'eval.summary', {
      average: summary.average,
      A: summary.grades.A, B: summary.grades.B, C: summary.grades.C, D: summary.grades.D, F: summary.grades.F,
    }));
  }
  if (!json && showComparison) {
    log(t(lang, 'eval.comparisonHeader'));
    for (const m of modelSummaries) {
      log(t(lang, 'eval.comparisonRow', {
        model: m.model,
        review: m.review.averageScore !== null ? `${m.review.averageScore}/100` : '-',
        scenarios: m.scenarios.enabled && m.scenarios.averageScore !== null
          ? `${m.scenarios.averageScore}/100`
          : '-',
        combined: m.combinedScore !== null ? `${m.combinedScore}/100` : '-',
      }));
    }
    if (bestModel) log(t(lang, 'eval.comparisonBest', { model: bestModel }));
  }
  if (threshold !== null && skills.some((s) => s.score < threshold)) return 1;
  const modelFailure = modelSummaries.some((m) =>
    m.review.failed > 0
    || (m.scenarios.enabled && (m.scenarios.failed > 0 || m.scenarios.errors > 0)));
  return modelFailure ? 1 : 0;
}

function cmdEval({
  skillNames = [],
  resolved = resolveConfig(),
  json = false,
  minScore = null,
  model = null,
  scenarios = false,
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
  const models = normalizeModels(model);
  if (scenarios && models.length === 0) {
    errorLog(t(lang, 'eval.scenariosRequireModel'));
    return 1;
  }
  if (model && models.length === 0) {
    errorLog(t(lang, 'eval.invalidModel', { value: String(model) }));
    return 1;
  }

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

  if (models.length > 0) {
    return runModelEval({
      models,
      endpoint: endpoint !== undefined ? endpoint : process.env.WISE_SKILL_HUB_EVAL_ENDPOINT,
      apiKey: apiKey !== undefined ? apiKey : process.env.WISE_SKILL_HUB_EVAL_API_KEY,
      fetchImpl,
      timeoutMs,
      scenarios,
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
  SCENARIO_FILE,
  ALIGNMENT_THRESHOLD,
  STOPWORDS,
  tokenizeWords,
  descriptionAlignment,
  evaluateSkills,
  gradeFor,
  parseMinScore,
  extractModelJson,
  callChatCompletion,
  reviewSkillWithModel,
  validateScenarios,
  readScenariosFile,
  runScenarioWithModel,
  evaluateSkillScenarios,
  normalizeModels,
  cmdEval,
};
