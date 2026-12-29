'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { TAG_VOCABULARY, detectProjectTags, buildRecommendations, cmdScan, resolveConfig } = require('../wisehub.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-scan-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkProj(files = {}, json = {}) {
  const dir = tmpdir();
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content);
  }
  if (json && Object.keys(json).length) writeJson(path.join(dir, 'package.json'), json);
  return dir;
}

test('detectProjectTags: expo/react-native, postgres compose + pg, python/dotnet/go/rust/docker/actions', () => {
  const expo = mkProj({}, { dependencies: { expo: '^50', 'react-native': '^0.7', react: '^18' }, devDependencies: { typescript: '^5' } });
  assert.deepEqual(detectProjectTags(expo), ['node', 'typescript', 'react', 'react-native', 'expo']);
  const pg = mkProj({ 'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n', 'Dockerfile': 'FROM node:22\n' }, { dependencies: { pg: '^8' } });
  assert.deepEqual(detectProjectTags(pg), ['node', 'docker', 'postgres', 'sql']);
  const mixed = mkProj({ 'pyproject.toml': '[project]\nname="x"\ndependencies=["asyncpg"]\n', 'App.csproj': '<Project/>', 'go.mod': 'module x', 'Cargo.toml': '[package]\nname="x"', '.github/workflows/ci.yml': 'on: push\n' });
  assert.deepEqual(detectProjectTags(mixed), ['python', 'dotnet', 'go', 'rust', 'github-actions', 'postgres', 'sql']);
  assert.ok(Array.isArray(TAG_VOCABULARY) && TAG_VOCABULARY.includes('expo'));
});

test('detectProjectTags: gizlilik — .env okunmaz; bozuk package.json çökmez', () => {
  const dir = mkProj({ '.env': 'DATABASE_URL=postgres://x\n' });
  assert.deepEqual(detectProjectTags(dir), []);
  const bad = mkProj({ 'package.json': '{ bozuk' });
  assert.deepEqual(detectProjectTags(bad), ['node'], 'bozuk JSON çökmez; node dosya varlığından gelir');
});

test('buildRecommendations + cmdScan --json sözleşmesi ve sıralama', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres', 'sql'], skills: ['pgbot'], agents: [], mcp: ['pgbot'] });
  writeJson(path.join(company, 'setups', 'backend.json'), { name: 'backend', description: 'B', recommendedBy: 'ayse', tags: ['node'], skills: [], agents: [], mcp: [] });
  writeJson(path.join(company, 'setups', 'untagged.json'), { name: 'untagged', description: 'U', recommendedBy: 'x', tags: [], skills: [], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const recs = buildRecommendations({ tags: ['node', 'postgres', 'sql'], config: r.config, paths: r.paths });
  assert.deepEqual(recs.map(x => x.name), ['postgres', 'backend']);
  assert.deepEqual(recs[0].matchedTags, ['postgres', 'sql']);
  assert.equal(recs[0].score, 2);
  assert.equal(recs[0].recommendedBy, 'ali');
  assert.equal(recs[1].score, 1);
  const proj = mkProj({}, { dependencies: { pg: '^8' } });
  const out = [];
  assert.equal(cmdScan({ projectDir: proj, json: true, resolved: r, log: (...a) => out.push(a.join(' ')) }), 0);
  const parsed = JSON.parse(out.join('\n'));
  assert.deepEqual(parsed.detectedTags, ['node', 'postgres', 'sql']);
  assert.equal(parsed.recommendations[0].name, 'postgres');
  assert.deepEqual(Object.keys(parsed).sort(), ['detectedTags', 'recommendations']);
  const keys = Object.keys(parsed.recommendations[0]).sort();
  assert.deepEqual(keys, ['agents', 'description', 'matchedTags', 'mcp', 'name', 'recommendedBy', 'score', 'skills', 'source']);
  const textOut = [];
  assert.equal(cmdScan({ projectDir: proj, resolved: r, log: (...a) => textOut.push(a.join(' ')) }), 0);
  const scanText = textOut.join('\n');
  assert.ok(scanText.includes('postgres') && scanText.includes('setup install'));
  assert.ok(scanText.includes('skills: pgbot'), 'öneride kurulacak skill görünür');
  assert.ok(scanText.includes('mcp: pgbot'), 'öneride kurulacak MCP görünür');
});

test('cmdScan: önbelleksiz kaynak ağa çıkmaz, boş proje 0 döner', () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const r = resolveConfig({ homeDir: home });
  const out = [];
  assert.equal(cmdScan({ projectDir: mkProj(), json: true, resolved: r, log: (...a) => out.push(a.join(' ')) }), 0);
  const parsed = JSON.parse(out.join('\n'));
  assert.deepEqual(parsed, { detectedTags: [], recommendations: [] });
});

test('detectProjectTags: tsconfig, next.config.*, .sln, requirements + sqlalchemy', () => {
  const tsOnly = mkProj({ 'tsconfig.json': '{}' });
  assert.deepEqual(detectProjectTags(tsOnly), ['typescript']);
  const next = mkProj({ 'next.config.mjs': 'export default {};\n' }, { dependencies: { react: '^18' } });
  assert.deepEqual(detectProjectTags(next), ['node', 'react', 'nextjs']);
  const sln = mkProj({ 'Solution.sln': '' });
  assert.deepEqual(detectProjectTags(sln), ['dotnet']);
  const req = mkProj({ 'requirements.txt': 'SQLAlchemy>=2\npsycopg[binary]\n' });
  assert.deepEqual(detectProjectTags(req), ['python', 'postgres', 'sql']);
});

test('buildRecommendations: cached source setups are included, tie-break by name then source', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company },
    setupSources: [{ name: 'public', url: 'https://x/public.git' }],
  });
  writeJson(path.join(company, 'setups', 'zeta.json'), { name: 'zeta', tags: ['node'], skills: [], agents: [], mcp: [] });
  writeJson(path.join(home, '.wise-skill-hub', 'sources', 'public', 'setups', 'alpha.json'), { name: 'alpha', tags: ['node'], skills: [], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const recs = buildRecommendations({ tags: ['node'], config: r.config, paths: r.paths });
  assert.deepEqual(recs.map(x => [x.name, x.source]), [['alpha', 'public'], ['zeta', 'hub']]);
  assert.equal(recs[0].recommendedBy, null);
});
