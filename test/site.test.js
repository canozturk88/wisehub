'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const vm = require('node:vm');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  collectCatalogData, renderSiteHtml, escapeHtml, cmdSite, resolveConfig, t,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-site-')); }
function extractClientJs(html) {
  const m = /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(html);
  assert.ok(m, 'istemci script bulundu');
  return m[1];
}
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
  assert.ok(html.includes('wisehub setup install postgres'));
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
  const withDashboard = renderSiteHtml(data, { dashboardHref: '/dashboard' });
  assert.ok(withDashboard.includes('href="/dashboard"'));
  assert.ok(!renderSiteHtml(data).includes('href="/dashboard"'), 'statik site varsayılan olarak dashboard linki içermez');
});

test('renderSiteHtml: çok satırlı YAML description blok skaleri düzgün gösterilir', () => {
  const html = renderSiteHtml({
    lang: 'tr',
    hubName: 'hub',
    generatedAt: '2026-12-24T00:00:00.000Z',
    skills: [
      { name: 'folded', description: 'Run work in separate agents. Use when the user asks for orchestration.' },
      { name: 'literal', description: 'Line one\nLine two' },
    ],
    agents: [],
    mcp: [],
    setups: [],
  });
  assert.ok(html.includes('Run work in separate agents. Use when the user asks for orchestration.'));
  assert.ok(!html.includes('&gt;-'));
  assert.ok(!html.includes('>-</span>'));
  assert.ok(html.includes('Line one\nLine two'));
});

test('parseSkillDescription: folded/literal blok skalerleri ve tek satır/tırnaklı değerler', () => {
  const { parseSkillDescription } = require('../src/site.js');
  assert.equal(parseSkillDescription('---\nname: x\ndescription: >-\n  first line\n  second line\n---\nBody\n'), 'first line second line');
  assert.equal(parseSkillDescription('---\nname: x\ndescription: |\n  first line\n  second line\n---\nBody\n'), 'first line\nsecond line');
  assert.equal(parseSkillDescription('---\nname: x\ndescription: "quoted value"\n---\nBody\n'), 'quoted value');
  assert.equal(parseSkillDescription('---\nname: x\ndescription: plain value\n---\nBody\n'), 'plain value');
  assert.equal(parseSkillDescription('no frontmatter\n'), '');
});

test('renderSiteHtml: çok kelimeli tag data-tags içinde encode edilir, istemci JS decode edip filtreler', () => {
  const data = {
    generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'acme', lang: 'en',
    skills: [], agents: [], mcp: [],
    setups: [
      { name: 'rn', description: 'RN', recommendedBy: 'ali', tags: ['react native', 'sql'], skills: [], agents: [], mcp: [] },
      { name: 'pg', description: 'PG', recommendedBy: 'ali', tags: ['postgres', 'sql'], skills: [], agents: [], mcp: [] },
    ],
  };
  const html = renderSiteHtml(data);
  assert.ok(html.includes('data-tags="react%20native sql"'));
  assert.ok(html.includes('data-tags="postgres sql"'));
  assert.ok(!html.includes('data-tags="react native sql"'), 'iç boşluk encode edildi');
  assert.ok(html.includes('data-tag="react native"'));
  const clientJs = extractClientJs(html);
  assert.ok(clientJs.includes('decodeURIComponent'));

  function makeEl(dataset, extra = {}) {
    const classes = new Set();
    const el = {
      dataset,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      addEventListener: (ev, fn) => { if (ev === 'click') el.click = fn; },
      ...extra,
    };
    return el;
  }
  const search = makeEl({}, { value: '', addEventListener: () => {} });
  const tagButtons = ['', 'postgres', 'react native', 'sql'].map((tag) => makeEl({ tag }));
  const tagAttrs = Array.from(html.matchAll(/<article class="card setup" data-tags="([^"]*)"/g), (m) => m[1]);
  assert.deepEqual(tagAttrs, ['react%20native sql', 'postgres sql']);
  const setups = tagAttrs.map((attr) => makeEl({ tags: attr, text: '' }));
  setups.push(makeEl({ tags: '%E0%A4%A sql', text: '' }));
  const document = {
    getElementById: (id) => (id === 'search' ? search : null),
    querySelectorAll: (sel) => {
      if (sel === 'button.tag') return tagButtons;
      if (sel === '.setup') return setups;
      return [];
    },
  };
  vm.runInNewContext(clientJs, { document });
  const reactNativeBtn = tagButtons.find((b) => b.dataset.tag === 'react native');
  reactNativeBtn.click();
  assert.equal(setups[0].classList.contains('hidden'), false, 'react native setup görünür');
  assert.equal(setups[1].classList.contains('hidden'), true, 'postgres setup gizli');
  assert.equal(setups[2].classList.contains('hidden'), true, 'bozuk encode token çökmez');
  reactNativeBtn.click();
  assert.equal(setups[0].classList.contains('hidden'), false, 'filtre temizlenince rn görünür');
  assert.equal(setups[1].classList.contains('hidden'), false, 'filtre temizlenince pg görünür');
});

test('renderSiteHtml: kopyala düğmesi data-copied + fallback execCommand; innerHTML yok', () => {
  const data = {
    generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'acme', lang: 'en',
    skills: [], agents: [], mcp: [],
    setups: [{ name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] }],
  };
  const html = renderSiteHtml(data);
  assert.ok(html.includes('data-copied="Copied!"'));
  assert.ok(html.includes('data-label="Copy"'));
  assert.equal(t('en', 'site.copied'), 'Copied!');
  assert.equal(t('tr', 'site.copied'), 'Kopyalandı');
  const clientJs = extractClientJs(html);
  assert.ok(clientJs.includes('execCommand'));
  assert.ok(clientJs.includes('clipboard'));
  assert.ok(clientJs.includes('textContent'));
  assert.ok(!clientJs.includes('innerHTML'));
  const trHtml = renderSiteHtml({ ...data, lang: 'tr' });
  assert.ok(trHtml.includes('data-copied="Kopyalandı"'));
  assert.ok(trHtml.includes('data-label="Kopyala"'));
});

test('istemci JS: clipboard yoksa/reddederse textarea + execCommand fallback ve kopyalandı geri bildirimi', async () => {
  const data = {
    generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'acme', lang: 'en',
    skills: [], agents: [], mcp: [],
    setups: [{ name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] }],
  };
  const clientJs = extractClientJs(renderSiteHtml(data));

  function makeHarness({ clipboard } = {}) {
    const btn = {
      dataset: { copy: 'wisehub setup install postgres', label: 'Copy', copied: 'Copied!' },
      textContent: 'Copy',
      addEventListener(ev, fn) { if (ev === 'click') btn.click = fn; },
    };
    const appended = [];
    const body = {
      appendChild(el) { appended.push(el); el.parentNode = body; },
      removeChild(el) { const i = appended.indexOf(el); if (i !== -1) appended.splice(i, 1); el.parentNode = null; },
    };
    let execCommands = 0;
    const area = {
      value: '', style: {}, parentNode: null,
      setAttribute() {}, select() {}, setSelectionRange() {},
    };
    const document = {
      getElementById: () => null,
      querySelectorAll: (sel) => (sel === '.copy' ? [btn] : []),
      createElement: (tag) => { assert.equal(tag, 'textarea'); return area; },
      body,
      execCommand: (cmd) => { assert.equal(cmd, 'copy'); execCommands++; return true; },
    };
    const timers = [];
    const context = {
      document,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    };
    if (clipboard !== undefined) context.navigator = { clipboard };
    vm.runInNewContext(clientJs, context);
    return { btn, area, appended, timers, execCommands: () => execCommands };
  }

  const rejected = makeHarness({ clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
  rejected.btn.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rejected.execCommands(), 1);
  assert.equal(rejected.area.value, 'wisehub setup install postgres');
  assert.equal(rejected.appended.length, 0, 'geçici textarea temizlendi');
  assert.equal(rejected.btn.textContent, 'Copied!');
  assert.deepEqual(rejected.timers.map((t) => t.ms), [1500]);
  rejected.timers[0].fn();
  assert.equal(rejected.btn.textContent, 'Copy');

  const missing = makeHarness();
  missing.btn.click();
  assert.equal(missing.execCommands(), 1);
  assert.equal(missing.appended.length, 0);
  assert.equal(missing.btn.textContent, 'Copied!');
  missing.timers[0].fn();
  assert.equal(missing.btn.textContent, 'Copy');

  const ok = makeHarness({ clipboard: { writeText: () => Promise.resolve() } });
  ok.btn.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ok.execCommands(), 0);
  assert.equal(ok.btn.textContent, 'Copied!');
  ok.timers[0].fn();
  assert.equal(ok.btn.textContent, 'Copy');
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

test('renderSiteHtml: machinesHref verilince portal başlığında Makineler linki çıkar', () => {
  const data = { lang: 'tr', hubName: 'hub', generatedAt: '2026-12-30T00:00:00.000Z', skills: [], agents: [], mcp: [], setups: [] };
  const withLinks = renderSiteHtml(data, { dashboardHref: '/dashboard', machinesHref: '/machines' });
  assert.ok(withLinks.includes('href="/machines"'));
  assert.ok(withLinks.includes('Makineler'));
  assert.ok(!renderSiteHtml(data).includes('href="/machines"'));
});
