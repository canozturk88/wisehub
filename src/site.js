'use strict';
// wisehub — statik katalog (M2.5): hub içeriğinden tek dosyalık HTML üretimi.
// Sıfır bağımlılık, Node >= 22. Yalnız --out dizinine yazar; harici kaynak yüklemez.

const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { parseAgentMarkdown } = require('./agents.js');
const { stripMcpDef } = require('./mcp.js');
const { readSetupFile } = require('./setups.js');
const { t } = require('./messages.js');

function compareNames(a, b) {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

// Dizini güvenle oku; yok/okunamaz ise boş liste.
function readDirEntries(dir) {
  if (typeof dir !== 'string' || !dir) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// SKILL.md frontmatter'ından `description` çıkar; tek satır, tırnaklı ve
// YAML blok skalerlerini (`>`, `>-`, `|`, `|-`) destekler.
function parseSkillDescription(text) {
  if (typeof text !== 'string') return '';
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0] !== '---') return '';
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return '';
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^[ \t]/.test(line)) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    if (key !== 'description') continue;
    const raw = line.slice(colon + 1).trim();
    const block = /^([>|])[-+]?$/.exec(raw);
    if (block) {
      const collected = [];
      let baseIndent = null;
      for (let j = i + 1; j < end; j++) {
        const next = lines[j];
        if (next.trim() === '') {
          collected.push('');
          continue;
        }
        const indentMatch = /^([ \t]*)/.exec(next);
        const indent = indentMatch ? indentMatch[1].length : 0;
        if (indent === 0) break;
        if (baseIndent === null) baseIndent = indent;
        collected.push(next.slice(Math.min(baseIndent, indent)));
      }
      while (collected.length > 0 && collected[collected.length - 1].trim() === '') collected.pop();
      if (block[1] === '>') {
        let out = '';
        for (const part of collected) {
          const piece = part.trim();
          if (piece === '') {
            out += '\n';
            continue;
          }
          if (out && !out.endsWith('\n') && !out.endsWith(' ')) out += ' ';
          out += piece;
        }
        return out.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
      }
      return collected.join('\n').trim();
    }
    let value = raw;
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' || first === "'") && first === last) {
        value = value.slice(1, -1);
      }
    }
    const continuation = [];
    for (let j = i + 1; j < end; j++) {
      const next = lines[j];
      if (next.trim() === '') break;
      if (!/^[ \t]/.test(next)) break;
      continuation.push(next.trim());
    }
    if (continuation.length > 0) value = [value, ...continuation].filter(Boolean).join(' ');
    return value.trim();
  }
  return '';
}

function collectSkills(skillsDir) {
  const out = [];
  for (const entry of readDirEntries(skillsDir)) {
    if (!entry.isDirectory()) continue;
    let description = '';
    try {
      const text = fs.readFileSync(path.join(skillsDir, entry.name, 'SKILL.md'), 'utf8');
      description = parseSkillDescription(text);
    } catch {
      description = '';
    }
    out.push({ name: entry.name, description });
  }
  out.sort(compareNames);
  return out;
}

function collectAgents(agentsDir) {
  const out = [];
  for (const entry of readDirEntries(agentsDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    try {
      const text = fs.readFileSync(path.join(agentsDir, entry.name), 'utf8');
      const parsed = parseAgentMarkdown(text);
      out.push({ name: parsed.name, description: parsed.description });
    } catch {
      // Bozuk/geçersiz agent dosyası atlanır.
    }
  }
  out.sort(compareNames);
  return out;
}

function collectMcp(mcpDir) {
  const out = [];
  for (const entry of readDirEntries(mcpDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const name = entry.name.slice(0, -'.json'.length);
    try {
      const read = loadJsonFile(path.join(mcpDir, entry.name));
      if (!read.exists || read.error) continue;
      const def = read.value;
      const { server } = stripMcpDef(def);
      out.push({
        name,
        description: typeof def.description === 'string' ? def.description : '',
        sourceUrl: typeof def.sourceUrl === 'string' ? def.sourceUrl : null,
        transport: server.url ? 'http' : 'stdio',
      });
    } catch {
      // Bozuk/geçersiz MCP dosyası atlanır.
    }
  }
  out.sort(compareNames);
  return out;
}

function collectSetups(setupsDir) {
  const out = [];
  for (const entry of readDirEntries(setupsDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const expectedName = entry.name.slice(0, -'.json'.length);
    try {
      const setup = readSetupFile(path.join(setupsDir, entry.name), { expectedName });
      out.push({
        name: setup.name,
        description: setup.description,
        recommendedBy: setup.recommendedBy,
        tags: setup.tags,
        skills: setup.skills,
        agents: setup.agents,
        mcp: setup.mcp,
      });
    } catch {
      // Bozuk/geçersiz setup dosyası atlanır.
    }
  }
  out.sort(compareNames);
  return out;
}

function collectCatalogData({ resolved = resolveConfig(), now = new Date() } = {}) {
  const r = resolved || {};
  const config = (r && r.config) || {};
  const paths = (r && r.paths) || {};
  const lang = config.lang || 'en';
  const hubRoot = typeof paths.hubRoot === 'string' ? paths.hubRoot : '';
  return {
    generatedAt: now.toISOString(),
    hubName: path.basename(hubRoot),
    lang,
    skills: collectSkills(paths.skillsDir),
    agents: collectAgents(paths.agentsDir),
    mcp: collectMcp(paths.mcpDir),
    setups: collectSetups(paths.setupsDir),
  };
}

function escapeHtml(s) {
  const str = s === null || s === undefined ? '' : String(s);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// JSON'u <script type="application/json"> içine gömülecek şekilde kaçışla.
function escapeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function asString(v) {
  return v === null || v === undefined ? '' : String(v);
}

function asStringArray(v) {
  return Array.isArray(v) ? v.map(asString) : [];
}

function renderSetupCard(s, lang) {
  const name = asString(s && s.name);
  const description = asString(s && s.description);
  const recommendedBy = asString(s && s.recommendedBy);
  const tags = asStringArray(s && s.tags);
  const skills = asStringArray(s && s.skills);
  const agents = asStringArray(s && s.agents);
  const mcp = asStringArray(s && s.mcp);
  const searchText = [name, description, recommendedBy, ...tags, ...skills, ...agents, ...mcp]
    .filter((v) => v !== '')
    .join(' ')
    .toLowerCase();
  const installCmd = `wisehub setup install ${name}`;
  const copyLabel = t(lang, 'site.copy');
  const copiedLabel = t(lang, 'site.copied');
  const encodedTags = tags.map((tag) => encodeURIComponent(tag)).join(' ');

  const lines = [];
  lines.push(`<article class="card setup" data-tags="${escapeHtml(encodedTags)}" data-text="${escapeHtml(searchText)}">`);
  lines.push(`  <h3>${escapeHtml(name)}</h3>`);
  if (description) lines.push(`  <p class="description">${escapeHtml(description)}</p>`);
  if (recommendedBy) {
    lines.push(`  <p class="recommended">${escapeHtml(t(lang, 'site.recommendedBy', { name: recommendedBy }))}</p>`);
  }
  if (tags.length) {
    lines.push(`  <div class="badges">${tags.map((tag) => `<span class="badge">${escapeHtml(tag)}</span>`).join('')}</div>`);
  }
  if (skills.length) {
    lines.push(`  <p class="items"><span class="kind">${escapeHtml(t(lang, 'site.skills'))}</span>: ${skills.map((x) => escapeHtml(x)).join(', ')}</p>`);
  }
  if (agents.length) {
    lines.push(`  <p class="items"><span class="kind">${escapeHtml(t(lang, 'site.agents'))}</span>: ${agents.map((x) => escapeHtml(x)).join(', ')}</p>`);
  }
  if (mcp.length) {
    lines.push(`  <p class="items"><span class="kind">${escapeHtml(t(lang, 'site.mcp'))}</span>: ${mcp.map((x) => escapeHtml(x)).join(', ')}</p>`);
  }
  lines.push(`  <p class="install"><code>${escapeHtml(installCmd)}</code> <button type="button" class="copy" data-copy="${escapeHtml(installCmd)}" data-label="${escapeHtml(copyLabel)}" data-copied="${escapeHtml(copiedLabel)}">${escapeHtml(copyLabel)}</button></p>`);
  lines.push('</article>');
  return lines.join('\n');
}

function renderSimpleSection({ id, lang, headingKey, emptyKey, items, renderItem }) {
  const lines = [`<section id="${id}" class="section">`, `  <h2>${escapeHtml(t(lang, headingKey))}</h2>`];
  if (!items.length) {
    lines.push(`  <p class="empty">${escapeHtml(t(lang, emptyKey))}</p>`);
  } else {
    lines.push('  <ul class="item-list">');
    for (const item of items) {
      lines.push(renderItem(item));
    }
    lines.push('  </ul>');
  }
  lines.push('</section>');
  return lines.join('\n');
}

const SITE_CSS = `:root { color-scheme: light dark; --bg: #f6f7f9; --fg: #1c2430; --muted: #5a6676; --card: #ffffff; --border: #d7dee8; --accent: #2b6cb0; --chip: #e8eef7; }
@media (prefers-color-scheme: dark) { :root { --bg: #11161d; --fg: #e6edf5; --muted: #9aa7b8; --card: #1a222d; --border: #2c3948; --accent: #7fb3f0; --chip: #243243; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
header, main { max-width: 960px; margin: 0 auto; }
header { margin-bottom: 24px; }
.portal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.portal-link { display: inline-block; padding: 7px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--accent); text-decoration: none; font-size: 13px; font-weight: 600; white-space: nowrap; }
.portal-link:hover { border-color: var(--accent); }
h1 { margin: 0 0 4px; font-size: 24px; }
h2 { margin: 28px 0 12px; font-size: 19px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
h3 { margin: 0 0 6px; font-size: 17px; }
.meta, .recommended, .description { color: var(--muted); }
#search { width: 100%; padding: 10px 12px; margin: 12px 0; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--fg); font: inherit; }
.tag-filter { display: flex; flex-wrap: wrap; gap: 6px; }
.tag, .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; background: var(--chip); color: var(--fg); border: 1px solid transparent; font: inherit; font-size: 13px; }
button.tag { cursor: pointer; }
button.tag.active { border-color: var(--accent); font-weight: 600; }
.card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 14px; }
.badges { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
.items { margin: 6px 0; }
.kind { color: var(--muted); }
.install { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 0; }
code { background: var(--chip); padding: 3px 7px; border-radius: 6px; font-family: ui-monospace, Consolas, "Courier New", monospace; font-size: 13px; }
.copy { cursor: pointer; padding: 4px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--chip); color: var(--fg); font: inherit; font-size: 13px; }
.item-list { list-style: none; padding: 0; margin: 0; }
.item { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
.item-name { font-weight: 600; }
.item-desc, .transport, .source-url { color: var(--muted); }
.empty { color: var(--muted); font-style: italic; }
.hidden { display: none; }`;

// Sabit istemci JS'i: veri içermez, innerHTML kullanmaz, harici kaynak yüklemez.
const SITE_JS = `(function () {
  var search = document.getElementById('search');
  var tagButtons = Array.prototype.slice.call(document.querySelectorAll('button.tag'));
  var setups = Array.prototype.slice.call(document.querySelectorAll('.setup'));
  var items = Array.prototype.slice.call(document.querySelectorAll('.item'));
  var activeTag = '';
  function decodeTag(token) {
    try { return decodeURIComponent(token); } catch (e) { return token; }
  }
  function apply() {
    var q = search ? search.value.trim().toLowerCase() : '';
    setups.forEach(function (el) {
      var text = el.dataset.text || '';
      var tags = (el.dataset.tags || '').split(' ').filter(Boolean).map(decodeTag);
      var matchSearch = !q || text.indexOf(q) !== -1;
      var matchTag = !activeTag || tags.indexOf(activeTag) !== -1;
      if (matchSearch && matchTag) el.classList.remove('hidden');
      else el.classList.add('hidden');
    });
    items.forEach(function (el) {
      var text = el.dataset.text || '';
      if (!q || text.indexOf(q) !== -1) el.classList.remove('hidden');
      else el.classList.add('hidden');
    });
  }
  if (search) search.addEventListener('input', apply);
  tagButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tag = btn.dataset.tag || '';
      activeTag = activeTag === tag ? '' : tag;
      tagButtons.forEach(function (b) {
        if ((b.dataset.tag || '') === activeTag) b.classList.add('active');
        else b.classList.remove('active');
      });
      apply();
    });
  });
  function legacyCopy(value) {
    var area = null;
    try {
      area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-9999px';
      document.body.appendChild(area);
      area.select();
      if (typeof area.setSelectionRange === 'function') area.setSelectionRange(0, area.value.length);
      return document.execCommand('copy') === true;
    } catch (e) {
      return false;
    } finally {
      if (area && area.parentNode) area.parentNode.removeChild(area);
    }
  }
  function showCopied(btn, ok) {
    if (!ok) return;
    var label = btn.dataset.label || btn.textContent || '';
    var copied = btn.dataset.copied || label;
    btn.textContent = copied;
    setTimeout(function () { btn.textContent = label; }, 1500);
  }
  Array.prototype.slice.call(document.querySelectorAll('.copy')).forEach(function (btn) {
    btn.addEventListener('click', function () {
      var value = btn.dataset.copy || '';
      var fallback = function () { showCopied(btn, legacyCopy(value)); };
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        try {
          var p = navigator.clipboard.writeText(value);
          if (p && typeof p.then === 'function') {
            p.then(function () { showCopied(btn, true); }, function () { fallback(); });
          } else {
            showCopied(btn, true);
          }
        } catch (e) {
          fallback();
        }
      } else {
        fallback();
      }
    });
  });
})();`;

function renderSiteHtml(data, options = {}) {
  const d = data || {};
  const opts = options && typeof options === 'object' ? options : {};
  const dashboardHref = typeof opts.dashboardHref === 'string' && opts.dashboardHref ? opts.dashboardHref : null;
  const machinesHref = typeof opts.machinesHref === 'string' && opts.machinesHref ? opts.machinesHref : null;
  const lang = asString(d.lang) || 'en';
  const hubName = asString(d.hubName);
  const generatedAt = asString(d.generatedAt);
  const skills = Array.isArray(d.skills) ? d.skills : [];
  const agents = Array.isArray(d.agents) ? d.agents : [];
  const mcp = Array.isArray(d.mcp) ? d.mcp : [];
  const setups = Array.isArray(d.setups) ? d.setups : [];

  const tagSet = new Set();
  for (const s of setups) {
    for (const tag of asStringArray(s && s.tags)) tagSet.add(tag);
  }
  const allTags = Array.from(tagSet).sort();

  const title = t(lang, 'site.title', { hubName });
  const tagButtons = allTags
    .map((tag) => `<button type="button" class="tag" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`)
    .join('\n    ');

  const headerLines = [];
  headerLines.push('<header>');
  headerLines.push('  <div class="portal-head">');
  headerLines.push('    <div>');
  headerLines.push(`      <h1>${escapeHtml(title)}</h1>`);
  headerLines.push(`      <p class="meta">${escapeHtml(t(lang, 'site.generated', { date: generatedAt }))}</p>`);
  headerLines.push('    </div>');
  if (dashboardHref) {
    headerLines.push(`    <a class="portal-link" href="${escapeHtml(dashboardHref)}">&larr; Dashboard</a>`);
  }
  if (machinesHref) {
    headerLines.push(`    <a class="portal-link" href="${escapeHtml(machinesHref)}">${escapeHtml(t(lang, 'site.machines'))}</a>`);
  }
  headerLines.push('  </div>');
  headerLines.push(`  <input id="search" type="search" autocomplete="off" placeholder="${escapeHtml(t(lang, 'site.searchPlaceholder'))}" aria-label="${escapeHtml(t(lang, 'site.searchPlaceholder'))}">`);
  headerLines.push('  <div class="tag-filter" role="group">');
  headerLines.push(`    <button type="button" class="tag active" data-tag="">${escapeHtml(t(lang, 'site.allTags'))}</button>`);
  if (tagButtons) headerLines.push(`    ${tagButtons}`);
  headerLines.push('  </div>');
  headerLines.push('</header>');
  const header = headerLines.join('\n');

  const setupsLines = [`<section id="setups" class="section">`, `  <h2>${escapeHtml(t(lang, 'site.setups'))}</h2>`];
  if (!setups.length) {
    setupsLines.push(`  <p class="empty">${escapeHtml(t(lang, 'site.noSetups'))}</p>`);
  } else {
    for (const s of setups) setupsLines.push(renderSetupCard(s, lang));
  }
  setupsLines.push('</section>');
  const setupsSection = setupsLines.join('\n');

  const skillsSection = renderSimpleSection({
    id: 'skills',
    lang,
    headingKey: 'site.skills',
    emptyKey: 'site.noSkills',
    items: skills,
    renderItem: (item) => {
      const name = asString(item && item.name);
      const description = asString(item && item.description);
      const searchText = [name, description].filter((v) => v !== '').join(' ').toLowerCase();
      return `    <li class="item" data-text="${escapeHtml(searchText)}"><strong class="item-name">${escapeHtml(name)}</strong>${description ? ` <span class="item-desc">${escapeHtml(description)}</span>` : ''}</li>`;
    },
  });

  const agentsSection = renderSimpleSection({
    id: 'agents',
    lang,
    headingKey: 'site.agents',
    emptyKey: 'site.noAgents',
    items: agents,
    renderItem: (item) => {
      const name = asString(item && item.name);
      const description = asString(item && item.description);
      const searchText = [name, description].filter((v) => v !== '').join(' ').toLowerCase();
      return `    <li class="item" data-text="${escapeHtml(searchText)}"><strong class="item-name">${escapeHtml(name)}</strong>${description ? ` <span class="item-desc">${escapeHtml(description)}</span>` : ''}</li>`;
    },
  });

  const mcpSection = renderSimpleSection({
    id: 'mcp',
    lang,
    headingKey: 'site.mcp',
    emptyKey: 'site.noMcp',
    items: mcp,
    renderItem: (item) => {
      const name = asString(item && item.name);
      const description = asString(item && item.description);
      const transport = asString(item && item.transport);
      const sourceUrl = asString(item && item.sourceUrl);
      const searchText = [name, description, transport, sourceUrl].filter((v) => v !== '').join(' ').toLowerCase();
      const parts = [`<strong class="item-name">${escapeHtml(name)}</strong>`];
      if (description) parts.push(`<span class="item-desc">${escapeHtml(description)}</span>`);
      if (transport) parts.push(`<span class="transport">${escapeHtml(transport)}</span>`);
      if (sourceUrl) parts.push(`<span class="source-url">${escapeHtml(sourceUrl)}</span>`);
      return `    <li class="item" data-text="${escapeHtml(searchText)}">${parts.join(' ')}</li>`;
    },
  });

  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${SITE_CSS}</style>`,
    '</head>',
    '<body>',
    header,
    '<main>',
    setupsSection,
    skillsSection,
    agentsSection,
    mcpSection,
    '</main>',
    `<script type="application/json" id="catalog-data">${escapeJsonForScript(d)}</script>`,
    `<script>${SITE_JS}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function cmdSite({ out = null, resolved = resolveConfig(), log = console.log, err = console.error, now = new Date() } = {}) {
  const outDir = path.resolve(out || 'wisehub-site');
  const data = collectCatalogData({ resolved, now });
  const html = renderSiteHtml(data);
  const file = path.join(outDir, 'index.html');
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(file, html, 'utf8');
  } catch (e) {
    err(e && e.message ? e.message : String(e));
    return 1;
  }
  log(t(data.lang, 'site.written', {
    file,
    setups: data.setups.length,
    skills: data.skills.length,
    agents: data.agents.length,
    mcp: data.mcp.length,
  }));
  return 0;
}

module.exports = {
  collectCatalogData,
  parseSkillDescription,
  renderSiteHtml,
  escapeHtml,
  cmdSite,
};
