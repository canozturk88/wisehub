'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  collectCatalogData, renderSiteHtml, escapeHtml, cmdSite, resolveConfig, t,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-site-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(home, hubRel = 'Şirket Hub/ai') {
  const company = path.join(home, hubRel);
  write(path.join(company, 'skills', 'pgskill', 'SKILL.md'), '---\nname: pgskill\ndescription: "Postgres best practices"\n---\n\nBody\n');
  write(path.join(company, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review.\n');
  writeJson(path.join(company, 'mcp', 'pgbot.json'), { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], description: 'PG bot MCP', sourceUrl: 'https://github.com/pgrundev/pgbot' });
  writeJson(path.join(company, 'setups', 'postgres.json'), {
    name: 'postgres', description: 'Postgres setup', recommendedBy: 'ali', tags: ['postgres', 'sql'],
    skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  return resolveConfig({ homeDir: home });
}

test('collectCatalogData: skills/agents/mcp/setups + bozuk dosyalar atlanır; Unicode yol + lang', () => {
  const home = tmpdir();
  const r = mkHub(home);
  writeJson(path.join(r.paths.setupsDir, 'bozuk.json'), { name: '../evil' });
  write(path.join(r.paths.agentsDir, 'kötü.md'), 'frontmatter yok');
  write(path.join(r.paths.mcpDir, 'kötü.json'), '{ bozuk');
  const data = collectCatalogData({ resolved: r, now: new Date('2026-12-18T10:00:00Z') });
  assert.equal(data.generatedAt, '2026-12-18T10:00:00.000Z');
  assert.equal(data.hubName, 'ai');
  assert.equal(data.lang, 'en');
  assert.deepEqual(data.skills, [{ name: 'pgskill', description: 'Postgres best practices' }]);
  assert.deepEqual(data.agents, [{ name: 'reviewer', description: 'Reviews code' }]);
  assert.deepEqual(data.mcp, [{ name: 'pgbot', description: 'PG bot MCP', sourceUrl: 'https://github.com/pgrundev/pgbot', transport: 'stdio' }]);
  assert.deepEqual(data.setups, [{
    name: 'postgres', description: 'Postgres setup', recommendedBy: 'ali', tags: ['postgres', 'sql'],
    skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'],
  }]);
});

test('escapeHtml + renderSiteHtml: içerik, komut, filtre, gömülü JSON parse edilebilir, XSS kaçışı (Review Focus 1)', () => {
  const evil = '</script><script>alert(1)</script><b>x & "y"</b>';
  const data = {
    generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'acme-hub', lang: 'en',
    skills: [{ name: 'pgskill', description: evil }],
    agents: [{ name: 'reviewer', description: 'Reviews' }],
    mcp: [{ name: 'pgbot', description: 'bot', sourceUrl: null, transport: 'http' }],
    setups: [{ name: 'postgres', description: evil, recommendedBy: 'ali', tags: ['postgres', 'sql'], skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'] }],
  };
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  const html = renderSiteHtml(data);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes('id="catalog-data"'));
  assert.ok(html.includes('wise-skill-hub setup install postgres'));
  assert.ok(html.includes('id="search"'));
  assert.ok(html.includes('data-tag="postgres"') && html.includes('data-tag="sql"'));
  assert.ok(html.includes('class="card setup"'));
  assert.ok(!html.includes('</script><script>alert(1)'), 'ham script enjeksiyonu yok');
  assert.ok(!html.includes('<b>x & "y"</b>'), 'ham HTML kaçışlandı');
  assert.ok(html.includes('&lt;b&gt;x &amp; &quot;y&quot;&lt;/b&gt;'));
  assert.equal((html.match(/<\/script>/g) || []).length, 2, 'yalnız 2 gerçek </script> (veri + istemci)');
  const m = /<script type="application\/json" id="catalog-data">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'gömülü veri scripti bulundu');
  assert.ok(!m[1].includes('<'), 'JSON script içinde ham < yok');
  assert.deepEqual(JSON.parse(m[1]), data);
});

test('renderSiteHtml: boş hub + tr etiketleri + html lang (Review Focus 4/5)', () => {
  const empty = { generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'empty', lang: 'tr', skills: [], agents: [], mcp: [], setups: [] };
  const html = renderSiteHtml(empty);
  assert.ok(html.includes('<html lang="tr">'));
  assert.ok(html.includes(escapeHtml(t('tr', 'site.noSetups'))));
  assert.ok(html.includes(escapeHtml(t('tr', 'site.noSkills'))));
  assert.ok(!html.includes('class="card setup"'));
  // boş hub diskten de çalışır
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'Şirket Hub', 'ai') } });
  const r = resolveConfig({ homeDir: home });
  const data = collectCatalogData({ resolved: r });
  assert.deepEqual([data.skills, data.agents, data.mcp, data.setups], [[], [], [], []]);
  assert.ok(renderSiteHtml(data).startsWith('<!doctype html>'));
});

test('cmdSite: --out dizinine index.html yazar; dosya hedefinde hata 1 (Review Focus 3)', () => {
  const home = tmpdir();
  const r = mkHub(home);
  const outDir = path.join(tmpdir(), 'dist');
  const logs = [];
  assert.equal(cmdSite({ out: outDir, resolved: r, log: (...a) => logs.push(a.join(' ')), err: () => {} }), 0);
  const file = path.join(outDir, 'index.html');
  assert.ok(fs.existsSync(file));
  const html = fs.readFileSync(file, 'utf8');
  assert.ok(html.includes('postgres') && html.includes('pgskill'));
  assert.ok(logs.join('\n').includes('index.html'));
  const blocker = path.join(tmpdir(), 'coktan-dosya'); fs.writeFileSync(blocker, 'x');
  const errs = [];
  assert.equal(cmdSite({ out: path.join(blocker, 'sub'), resolved: r, log: () => {}, err: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.length > 0);
});
