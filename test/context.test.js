'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig } = require('../wisehub.js');
const { evaluateSkills } = require('../src/eval.js');
const { runDoctor } = require('../src/doctor.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  computeContextBudget, detectCollisions, computeFitness, cmdContext,
  DEFAULT_BUDGET_TOKENS, CHARS_PER_TOKEN, WEIGHTS,
} = require('../src/context.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-context-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(files = {}, { homeDirs = ['.claude'], cfg = {} } = {}) {
  const home = tmpdir();
  for (const d of homeDirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const hub = path.join(home, 'hub');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en', ...cfg }));
  for (const [rel, content] of Object.entries(files)) write(path.join(hub, rel), content);
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
const skillMd = (name, desc, body = '\n# Body\n\nUseful content for the skill body.\n') => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}`;
const GOOD_BODY = `
# Good Skill

Use this skill when you need a reliably structured example.

## Usage

Run the example command or use \`wisehub eval --json\` for machine-readable output:

\`\`\`bash
node wisehub.js --help
\`\`\`

- First step of the workflow
- Second step of the workflow

More detail to ensure the body is comfortably longer than three hundred characters so that the structure check passes without relying on any hidden padding. Additional guidance line for clarity checks and reliable evaluation scoring across environments and both languages, keeping the skill focused and easy to follow for every reader.
`;
const GOOD = `---
name: good-skill
description: Comprehensive example skill used for evaluation tests with clear triggers and usage guidance.
---
${GOOD_BODY}`;
const round1 = (v) => Number(v.toFixed(1));
const DAY_MS = 24 * 60 * 60 * 1000;

test('computeContextBudget: toplamlar (chars/4), harness + koleksiyon kırılımı, en uzunlar, ihlaller, bütçe', () => {
  assert.equal(DEFAULT_BUDGET_TOKENS, 4000);
  assert.equal(CHARS_PER_TOKEN, 4);
  const longName = 'n'.repeat(65);
  const { resolved } = mkHub({
    'skills/alpha/SKILL.md': skillMd('alpha', 'd'.repeat(400)),
    'skills/beta/SKILL.md': skillMd('beta', 'd'.repeat(1200)),
    'skills/gamma/SKILL.md': skillMd('gamma', 'short'),
    [`skills/${longName}/SKILL.md`]: skillMd(longName, 'x'),
    'skills/no-md/.keep': '',
    'skills/gamma/.hidden/SKILL.md': skillMd('hidden', 'hidden content'),
    'catalog.json': JSON.stringify({ version: 1, items: { 'skills/alpha': { collection: 'core' }, 'skills/beta': { collection: 'core', updatedAt: '2026-01-02' } } }),
  });
  const b = computeContextBudget({ resolved, top: 2 });
  assert.equal(b.charsPerToken, 4);
  assert.deepEqual(b.skills.map((s) => [s.name, s.collection, s.descriptionChars]), [
    ['alpha', 'core', 400], ['beta', 'core', 1200], ['gamma', null, 5], [longName, null, 1], ['no-md', null, 0],
  ]);
  assert.deepEqual(b.total, { skills: 5, descriptionChars: 1606, estimatedTokens: 402 });
  assert.deepEqual(b.harnesses, [{ harness: 'claude', skills: 5, descriptionChars: 1606, estimatedTokens: 402 }]);
  assert.deepEqual(b.collections, [
    { collection: 'core', skills: 2, descriptionChars: 1600, estimatedTokens: 400 },
    { collection: '(none)', skills: 3, descriptionChars: 6, estimatedTokens: 2 },
  ]);
  assert.deepEqual(b.largest, [{ name: 'beta', chars: 1200, tokens: 300 }, { name: 'alpha', chars: 400, tokens: 100 }]);
  assert.deepEqual(b.violations, [
    { skill: 'beta', field: 'description', length: 1200, limit: 1024 },
    { skill: longName, field: 'name', length: 65, limit: 64 },
  ]);
  assert.deepEqual(b.budget, { limit: 4000, over: false, ratio: 0.1 });
  assert.equal(computeContextBudget({ resolved }).largest.length, 5, 'varsayılan top 10');
  // bütçe: config.contextBudgetTokens ve seçenek override
  const tight = mkHub({ 'skills/alpha/SKILL.md': skillMd('alpha', 'd'.repeat(400)) }, { cfg: { contextBudgetTokens: 90 } });
  assert.deepEqual(computeContextBudget({ resolved: tight.resolved }).budget, { limit: 90, over: true, ratio: 1.11 }, 'config.json contextBudgetTokens (100 token)');
  assert.deepEqual(computeContextBudget({ resolved: tight.resolved, budgetTokens: 100 }).budget, { limit: 100, over: false, ratio: 1 });
  assert.deepEqual(computeContextBudget({ resolved: tight.resolved, budgetTokens: 0 }).budget, { limit: 90, over: true, ratio: 1.11 }, 'geçersiz override yok sayılır');
  // hub.json'den de okunur; kullanıcı config'i kazanır
  const hubOnly = mkHub({ 'skills/alpha/SKILL.md': skillMd('alpha', 'd'.repeat(400)), 'hub.json': JSON.stringify({ contextBudgetTokens: 50 }) });
  assert.deepEqual(computeContextBudget({ resolved: hubOnly.resolved }).budget, { limit: 50, over: true, ratio: 2 });
  const both = mkHub({ 'skills/alpha/SKILL.md': skillMd('alpha', 'd'.repeat(400)), 'hub.json': JSON.stringify({ contextBudgetTokens: 50 }) }, { cfg: { contextBudgetTokens: 90 } });
  assert.equal(computeContextBudget({ resolved: both.resolved }).budget.limit, 90);
  const invalidCfg = mkHub({ 'skills/alpha/SKILL.md': skillMd('alpha', 'd'.repeat(400)) }, { cfg: { contextBudgetTokens: -5 } });
  assert.equal(computeContextBudget({ resolved: invalidCfg.resolved }).budget.limit, 4000);
  // bozuk catalog.json → kırılım (none), hata yok
  const badCatalog = mkHub({ 'skills/alpha/SKILL.md': skillMd('alpha', 'd'.repeat(40)), 'catalog.json': '{ bad json' });
  assert.deepEqual(computeContextBudget({ resolved: badCatalog.resolved }).collections, [
    { collection: '(none)', skills: 1, descriptionChars: 40, estimatedTokens: 10 },
  ]);
  assert.deepEqual(computeContextBudget({ resolved }), computeContextBudget({ resolved }), 'deterministik');
  // etkin harness yok / boş hub
  const none = mkHub({}, { homeDirs: [] });
  const nb = computeContextBudget({ resolved: none.resolved });
  assert.deepEqual(nb.harnesses, []);
  assert.deepEqual(nb.total, { skills: 0, descriptionChars: 0, estimatedTokens: 0 });
  assert.deepEqual(nb.budget, { limit: 4000, over: false, ratio: 0 });
  assert.deepEqual(nb.largest, []); assert.deepEqual(nb.violations, []); assert.deepEqual(nb.collections, []);
});

const DESC_A = 'Review pull requests with a checklist for code quality and security.';
const DESC_B = 'Review pull requests using a checklist for code quality and security.';
const DESC_C = 'Review pull requests with a checklist for code style and comments.';
const DESC_D = 'Bake sourdough bread with a dutch oven and long fermentation.';

test('detectCollisions: likely (>=0.6) / possible (>=minScore) eşikleri, sıralama, byCollection önek ipucu', () => {
  const { resolved } = mkHub({
    'skills/pr-review-a/SKILL.md': skillMd('pr-review-a', DESC_A),
    'skills/pr-review-b/SKILL.md': skillMd('pr-review-b', DESC_B),
    'skills/pr-review-c/SKILL.md': skillMd('pr-review-c', DESC_C),
    'skills/bread/SKILL.md': skillMd('bread', DESC_D),
    'skills/empty/SKILL.md': skillMd('empty', ''),
    'skills/upper/SKILL.md': skillMd('upper', 'Review PULL requests with a checklist for code quality and security.'),
  });
  const c = detectCollisions({ resolved });
  assert.deepEqual(c.summary, { skills: 5, likely: 3, possible: 3 });
  assert.deepEqual(c.pairs.map((p) => [p.a, p.b, p.score, p.level]), [
    ['pr-review-a', 'pr-review-b', 1, 'likely'],
    ['pr-review-a', 'upper', 1, 'likely'],
    ['pr-review-b', 'upper', 1, 'likely'],
    ['pr-review-a', 'pr-review-c', 0.556, 'possible'],
    ['pr-review-b', 'pr-review-c', 0.556, 'possible'],
    ['pr-review-c', 'upper', 0.556, 'possible'],
  ]);
  assert.deepEqual(c.pairs[3].shared, ['checklist', 'code', 'pull', 'requests', 'review']);
  assert.deepEqual(c.byCollection, [{ prefix: 'pr', count: 3, skills: ['pr-review-a', 'pr-review-b', 'pr-review-c'], pairs: 3 }]);
  assert.deepEqual(detectCollisions({ resolved, minScore: 0.6 }).pairs.map((p) => p.level), ['likely', 'likely', 'likely']);
  assert.deepEqual(detectCollisions({ resolved, minScore: 'x' }).pairs.length, 6, 'geçersiz minScore → varsayılan');
  assert.deepEqual(detectCollisions({ resolved }), c, 'deterministik');
  const empty = detectCollisions({ resolved: mkHub({}, { homeDirs: [] }).resolved });
  assert.deepEqual(empty, { pairs: [], byCollection: [], summary: { skills: 0, likely: 0, possible: 0 } });
});

test('computeFitness: ağırlıklar (eval 40 / doctor 30 / tazelik 15 / kullanım 15), doctor cezası, updatedAt/mtime, kullanım durumları', () => {
  assert.deepEqual(WEIGHTS, { eval: 0.4, doctor: 0.3, freshness: 0.15, usage: 0.15 });
  assert.equal(WEIGHTS.eval + WEIGHTS.doctor + WEIGHTS.freshness + WEIGHTS.usage, 1);
  const now = new Date('2026-06-15T12:00:00Z');
  const { resolved, home } = mkHub({
    'skills/fresh/SKILL.md': GOOD.replace('good-skill', 'fresh'),
    'skills/stale/SKILL.md': GOOD.replace('good-skill', 'stale'),
    'skills/broken/SKILL.md': skillMd('broken', 'Broken skill', '\n[x](references/none.md)\n'),
    'skills/unused/SKILL.md': GOOD.replace('good-skill', 'unused'),
    'skills/old-mtime/SKILL.md': GOOD.replace('good-skill', 'old-mtime'),
    'catalog.json': JSON.stringify({ version: 1, items: { 'skills/stale': { updatedAt: '2025-06-14' } } }),
  });
  const old = new Date(now.getTime() - 200 * DAY_MS);
  fs.utimesSync(path.join(home, 'hub', 'skills', 'old-mtime', 'SKILL.md'), old, old);
  const usage = {
    skills: {
      fresh: { uses: 3, lastUsedAt: '2026-06-10T00:00:00Z' },
      stale: { uses: 0, lastUsedAt: null },
      broken: { uses: 5, lastUsedAt: '2025-12-31T00:00:00Z' },
    },
  };
  const evals = Object.fromEntries(evaluateSkills({ resolved }).skills.map((s) => [s.name, s.score]));
  const noUsage = computeFitness({ resolved, now });
  assert.equal(noUsage.usageProvided, false);
  assert.deepEqual(noUsage.weights, WEIGHTS);
  const byName = Object.fromEntries(noUsage.skills.map((s) => [s.name, s]));
  assert.deepEqual(byName.fresh.components, { eval: 100, doctor: 100, freshness: 100, usage: 50 });
  assert.equal(byName.fresh.score, 92.5); assert.equal(byName.fresh.grade, 'A');
  assert.deepEqual(byName.stale.components, { eval: 100, doctor: 100, freshness: 0, usage: 50 }, 'catalog updatedAt 366 gün önce');
  assert.equal(byName.stale.score, 77.5); assert.equal(byName.stale.grade, 'C');
  assert.equal(byName.stale.details.ageDays, 366.5, '2025-06-14T00:00Z → 2026-06-15T12:00Z');
  assert.deepEqual(byName['old-mtime'].components, { eval: 100, doctor: 100, freshness: 49.3, usage: 50 }, 'mtime 200 gün → doğrusal');
  assert.equal(byName['old-mtime'].details.ageDays, 200);
  assert.equal(byName.broken.components.doctor, 85, '1 warn → -15'); assert.equal(byName.broken.details.doctorIssues, 1);
  assert.equal(byName.broken.components.eval, evals.broken);
  for (const s of noUsage.skills) {
    assert.equal(s.score, round1(0.4 * s.components.eval + 0.3 * s.components.doctor + 0.15 * s.components.freshness + 0.15 * s.components.usage), s.name);
    assert.equal(s.grade, s.score >= 90 ? 'A' : s.score >= 80 ? 'B' : s.score >= 70 ? 'C' : s.score >= 60 ? 'D' : 'F');
  }
  assert.equal(noUsage.summary.count, 5);
  assert.equal(Object.values(noUsage.summary.grades).reduce((a, b) => a + b, 0), 5);
  assert.equal(noUsage.summary.average, round1(noUsage.skills.reduce((a, s) => a + s.score, 0) / 5));
  // kullanım verisi: son 30 gün 100, hiç 0, 166 gün önce doğrusal, kayıt yok → 0
  const withUsage = computeFitness({ resolved, usage, now });
  assert.equal(withUsage.usageProvided, true);
  const u = Object.fromEntries(withUsage.skills.map((s) => [s.name, s]));
  assert.deepEqual(u.fresh.components.usage, 100); assert.equal(u.fresh.score, 100); assert.equal(u.fresh.grade, 'A');
  assert.deepEqual(u.fresh.details, { ageDays: 0, doctorIssues: 0, uses: 3, lastUsedAt: '2026-06-10T00:00:00Z' });
  assert.deepEqual(u.stale.components.usage, 0); assert.equal(u.stale.score, 70);
  assert.deepEqual(u.broken.components.usage, 59.3, '166.5 gün önce → doğrusal (100·(365−166.5)/335)');
  assert.deepEqual(u.unused.components.usage, 0); assert.equal(u.unused.details.uses, null);
  // string kullanım dosyası ve sarmalayıcısız harita aynı sonucu verir; okunamayan dosya → nötr; now sayı
  const usageFile = path.join(home, 'usage.json');
  write(usageFile, JSON.stringify(usage));
  assert.deepEqual(computeFitness({ resolved, usage: usageFile, now }), withUsage);
  assert.deepEqual(computeFitness({ resolved, usage: usage.skills, now }), withUsage);
  assert.deepEqual(computeFitness({ resolved, usage: path.join(home, 'nope.json'), now }), noUsage);
  assert.deepEqual(computeFitness({ resolved, now: now.getTime() }), noUsage);
  assert.deepEqual(computeFitness({ resolved, now, doctor: runDoctor({ resolved }) }), noUsage, 'doctor sonucu enjekte edilebilir');
  // boş hub
  const empty = computeFitness({ resolved: mkHub({}, { homeDirs: [] }).resolved, now });
  assert.deepEqual(empty.summary, { count: 0, average: 0, grades: { A: 0, B: 0, C: 0, D: 0, F: 0 } });
  assert.deepEqual(empty.skills, []);
});

test('cmdContext: insan (en/tr) + JSON çıktı, --collisions/--fitness seçenekleri, exit 0', () => {
  const { resolved } = mkHub({
    'skills/pr-a/SKILL.md': skillMd('pr-a', DESC_A, GOOD_BODY),
    'skills/pr-b/SKILL.md': skillMd('pr-b', DESC_A, GOOD_BODY),
    'skills/solo/SKILL.md': skillMd('solo', DESC_D, GOOD_BODY),
  }, { cfg: { contextBudgetTokens: 10 } });
  const evals = Object.fromEntries(evaluateSkills({ resolved }).skills.map((s) => [s.name, s.score]));
  const expected = round1(0.4 * evals['pr-a'] + 0.3 * 100 + 0.15 * 100 + 0.15 * 50);
  const expectedGrade = expected >= 90 ? 'A' : expected >= 80 ? 'B' : expected >= 70 ? 'C' : expected >= 60 ? 'D' : 'F';
  assert.ok(expected >= 90, `fixture A notu almalı (eval ${evals['pr-a']})`);
  const out = [];
  assert.equal(cmdContext({ resolved, log: (l) => out.push(l) }), 0);
  const text = out.join('\n');
  const chars = DESC_A.length * 2 + DESC_D.length;
  const tokens = Math.ceil(chars / 4);
  assert.ok(text.includes(`Context budget: 3 skill(s), ${chars} chars ≈ ${tokens} tokens (4 chars/token) — budget 10 tokens — OVER by ${tokens - 10} tokens`), text);
  assert.ok(text.includes('  claude: 3 skill(s), '));
  assert.ok(text.includes('By collection:'));
  assert.ok(text.includes('  (none): 3 skill(s), '));
  assert.ok(text.includes('Largest descriptions (top 3):'));
  assert.ok(text.indexOf('pr-a: ') < text.indexOf('pr-b: ') && text.indexOf('pr-b: ') < text.indexOf('solo: '), 'chars eşitse ada göre');
  assert.ok(text.includes('No name/description limit violations.'));
  assert.ok(!text.includes('Description collisions') && !text.includes('Fitness:'));
  const jout = [];
  assert.equal(cmdContext({ resolved, json: true, log: (l) => jout.push(l) }), 0);
  assert.deepEqual(Object.keys(JSON.parse(jout.join('\n'))), ['budget']);
  const all = [];
  assert.equal(cmdContext({ resolved, collisions: true, fitness: true, log: (l) => all.push(l) }), 0);
  const full = all.join('\n');
  assert.ok(full.includes('Description collisions: 1 likely, 0 possible'));
  assert.ok(full.includes('  pr-a <-> pr-b — jaccard 1.00 (likely)'));
  assert.ok(full.includes('  prefix "pr": 2 skill(s) — pr-a, pr-b'));
  assert.ok(full.includes(`Fitness: 3 skill(s) — average ${expected}/100 · grades A:3 B:0 C:0 D:0 F:0`), full);
  assert.ok(full.includes(`  pr-a: ${expected}/100 (${expectedGrade}) — eval ${evals['pr-a']}, doctor 100, freshness 100, usage 50`), full);
  assert.ok(full.includes('(no usage data: usage component is neutral at 50)'));
  const jall = [];
  cmdContext({ resolved, json: true, collisions: true, fitness: true, log: (l) => jall.push(l) });
  const parsed = JSON.parse(jall.join('\n'));
  assert.deepEqual(Object.keys(parsed), ['budget', 'collisions', 'fitness']);
  assert.deepEqual(Object.keys(parsed.collisions), ['pairs', 'byCollection', 'summary']);
  assert.deepEqual(Object.keys(parsed.fitness), ['weights', 'usageProvided', 'skills', 'summary']);
  // ihlal satırı
  const viol = mkHub({ 'skills/big/SKILL.md': skillMd('big', 'd'.repeat(1100)) });
  const vout = [];
  cmdContext({ resolved: viol.resolved, log: (l) => vout.push(l) });
  assert.ok(vout.join('\n').includes('  big: description is 1100 characters (limit 1024)'));
  assert.ok(vout.join('\n').includes('within budget ('));
  // tr + boş hub + harness yok
  const tr = mkHub({}, { homeDirs: [], cfg: { lang: 'tr' } });
  const tout = [];
  cmdContext({ resolved: tr.resolved, log: (l) => tout.push(l) });
  const trText = tout.join('\n');
  assert.ok(trText.includes('Context bütçesi: 0 skill, 0 karakter ≈ 0 token (4 karakter/token) — bütçe 4000 token — bütçe içinde (%0 kullanıldı)'));
  assert.ok(trText.includes('Hub\'da skill bulunamadı.'));
  const nh = [];
  cmdContext({ resolved: mkHub({ 'skills/a/SKILL.md': skillMd('a', 'A') }, { homeDirs: [] }).resolved, log: (l) => nh.push(l) });
  assert.ok(nh.join('\n').includes('(no enabled harness)'));
});
