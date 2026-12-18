'use strict';
// wise-skill-hub — proje tarama + setup önerileri (salt-okunur, ağsız).
// Sıfır bağımlılık, Node >= 18. Yalnız manifest/compose dosyaları okunur; .env* asla okunmaz.
const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./config.js');
const { loadCatalog } = require('./setups.js');
const { t } = require('./messages.js');

const TAG_VOCABULARY = [
  'node', 'typescript', 'react', 'nextjs', 'react-native', 'expo',
  'python', 'dotnet', 'go', 'rust', 'docker', 'github-actions',
  'postgres', 'sql',
];

const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const POSTGRES_COMPOSE_RE = /image:\s*["']?postgres/i;
const POSTGRES_DEPS = new Set([
  'pg', 'postgres', 'prisma', '@prisma/client', 'drizzle-orm', 'typeorm',
  'sequelize', 'knex', 'kysely', 'slonik',
]);
const SQL_DEPS = new Set(['mysql', 'mysql2', 'sqlite3', 'better-sqlite3', 'sqlite']);

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function listRootEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function readPackageDeps(dir) {
  const file = path.join(dir, 'package.json');
  if (!isFile(file)) return new Set();
  let pkg;
  try {
    pkg = JSON.parse(readText(file).replace(/^\uFEFF/, ''));
  } catch {
    return new Set();
  }
  const deps = new Set();
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return deps;
  for (const field of ['dependencies', 'devDependencies']) {
    const obj = pkg[field];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    for (const name of Object.keys(obj)) deps.add(name);
  }
  return deps;
}

function hasAnyDep(deps, names) {
  for (const name of names) {
    if (deps.has(name)) return true;
  }
  return false;
}

// Deterministik teknoloji etiketi tespiti; TAG_VOCABULARY sırasında, tekilleşmiş.
function detectProjectTags(projectDir) {
  const dir = projectDir || '.';
  const entries = listRootEntries(dir);
  const rootFiles = entries.filter((e) => !e.isDirectory()).map((e) => e.name);

  const hasFile = (rel) => isFile(path.join(dir, rel));

  const pkgExists = hasFile('package.json');
  const deps = readPackageDeps(dir);

  const tsconfigExists = hasFile('tsconfig.json');
  const hasNextConfig = rootFiles.some((name) => name.startsWith('next.config.'));
  const hasPythonManifest = hasFile('pyproject.toml') || hasFile('requirements.txt') || hasFile('setup.py');

  const composePresent = COMPOSE_FILES.some((f) => hasFile(f));
  let composeHasPostgres = false;
  for (const f of COMPOSE_FILES) {
    if (!hasFile(f)) continue;
    if (POSTGRES_COMPOSE_RE.test(readText(path.join(dir, f)))) {
      composeHasPostgres = true;
      break;
    }
  }

  const reqText = readText(path.join(dir, 'requirements.txt'));
  const pyprojectText = readText(path.join(dir, 'pyproject.toml'));
  const pythonManifestText = `${reqText}\n${pyprojectText}`;

  const postgres = composeHasPostgres
    || hasAnyDep(deps, POSTGRES_DEPS)
    || /psycopg|asyncpg/i.test(pythonManifestText);
  const sql = postgres
    || hasAnyDep(deps, SQL_DEPS)
    || /sqlalchemy/i.test(pythonManifestText);

  const signals = {
    node: pkgExists,
    typescript: tsconfigExists || deps.has('typescript'),
    react: deps.has('react'),
    nextjs: deps.has('next') || hasNextConfig,
    'react-native': deps.has('react-native'),
    expo: deps.has('expo'),
    python: hasPythonManifest,
    dotnet: rootFiles.some((name) => name.endsWith('.csproj') || name.endsWith('.sln')),
    go: hasFile('go.mod'),
    rust: hasFile('Cargo.toml'),
    docker: hasFile('Dockerfile') || composePresent,
    'github-actions': isDirectory(path.join(dir, '.github', 'workflows')),
    postgres,
    sql,
  };

  return TAG_VOCABULARY.filter((tag) => signals[tag]);
}

function compareRecommendations(a, b) {
  if (a.score !== b.score) return b.score - a.score;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.source !== b.source) return a.source < b.source ? -1 : 1;
  return 0;
}

function recommendFromCatalog(setups, tags) {
  const tagSet = new Set(Array.isArray(tags) ? tags : []);
  const recommendations = [];
  for (const entry of setups || []) {
    const setup = entry.setup;
    const matchedTags = setup.tags.filter((tg) => tagSet.has(tg));
    if (matchedTags.length === 0) continue;
    recommendations.push({
      name: setup.name,
      source: entry.source,
      recommendedBy: setup.recommendedBy || null,
      matchedTags,
      score: matchedTags.length,
      skills: setup.skills,
      agents: setup.agents,
      mcp: setup.mcp,
      description: setup.description,
    });
  }
  recommendations.sort(compareRecommendations);
  return recommendations;
}

function buildRecommendations({ tags, config, paths } = {}) {
  const { setups } = loadCatalog({ config, paths });
  return recommendFromCatalog(setups, tags);
}

function cmdScan({ projectDir = '.', json = false, resolved = resolveConfig(), log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const detectedTags = detectProjectTags(projectDir);
  const recommendations = buildRecommendations({
    tags: detectedTags,
    config: resolved && resolved.config,
    paths: resolved && resolved.paths,
  });

  if (json) {
    log(JSON.stringify({ detectedTags, recommendations }, null, 2));
    return 0;
  }

  log(detectedTags.length > 0
    ? t(lang, 'scan.detected', { tags: detectedTags.join(', ') })
    : t(lang, 'scan.noTags'));

  if (recommendations.length === 0) {
    log(t(lang, 'scan.noRecommendations'));
  } else {
    log(t(lang, 'scan.recommendations'));
    for (const rec of recommendations) {
      log(t(lang, 'scan.recommendation', {
        name: rec.name,
        source: rec.source,
        matchedTags: rec.matchedTags.join(', '),
        score: rec.score,
        recommendedBy: rec.recommendedBy || '-',
      }));
      if (rec.skills.length) log(t(lang, 'scan.skillsLine', { items: rec.skills.join(', ') }));
      if (rec.agents.length) log(t(lang, 'scan.agentsLine', { items: rec.agents.join(', ') }));
      if (rec.mcp.length) log(t(lang, 'scan.mcpLine', { items: rec.mcp.join(', ') }));
      log(t(lang, 'scan.install', { name: rec.name }));
    }
  }

  const { warnings } = loadCatalog({ config: resolved && resolved.config, paths: resolved && resolved.paths });
  for (const w of warnings) {
    log(t(lang, `setup.warn.${w.code}`, w));
  }
  return 0;
}

module.exports = {
  TAG_VOCABULARY,
  detectProjectTags,
  buildRecommendations,
  cmdScan,
};
