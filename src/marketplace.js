'use strict';
// wisehub — marketplace: hub'u yerel eklenti pazarına dönüştürür (Claude Code plugin marketplace +
// Agent Plugins paketleri). Önizleme varsayılan; yalnız --apply yazar (atomik yazma, ezmeyen yedek, günlük).
// Sıfır bağımlılık, Node >= 22. Ağ yok. ${VAR} yer tutucuları olduğu gibi kopyalanır; ortam değişkenleri okunmaz.
//
//   planMarketplace({ resolved, formats, outDir })   saf plan: dosyalar + eylem (create|update|unchanged), yazmaz
//   cmdMarketplace({ resolved, formats, out, apply, json, log, err })
//
// Biçimler (kaynaklar: docs/reviews/notes/marketplace.md):
//   claude         .claude-plugin/marketplace.json + plugins/<setup>/{.claude-plugin/plugin.json,.mcp.json,skills/,agents/}
//   agent-plugins  plugins/<setup>/{plugin.json,mcp.json,skills/}  (taşınabilir paket; pazar dosyası standartta yok)
//   codex          desteklenmiyor: policy/category izin verilen değerleri resmi sayfada yok (Codex .claude-plugin okur)

const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { loadCatalog } = require('./setups.js');
const mcp = require('./mcp.js');
const sw = require('./safe-write.js');
const { t } = require('./messages.js');

const SUPPORTED_FORMATS = ['claude', 'agent-plugins'];
const KNOWN_FORMATS = ['claude', 'codex', 'agent-plugins', 'all'];
const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const DEFAULT_VERSION = '0.0.0';
const DEFAULT_OWNER = 'wisehub';
const MAX_FILES = 20000;
const MAX_LISTED_FILES = 200;
const SERVER_FIELDS = ['command', 'args', 'env', 'url', 'type', 'headers'];
// Claude Code'un ayırdığı pazar adları (Marketplace reference → Reserved names) + JS üye adları + Desktop ayırmaları.
const RESERVED_MARKETPLACE_NAMES = new Set([
  'claude-code-marketplace', 'claude-code-plugins', 'claude-plugins-official', 'anthropic-marketplace', 'anthropic-plugins',
  'agent-skills', 'anthropic-agent-skills', 'life-sciences', 'knowledge-work-plugins', 'claude-for-legal',
  'claude-for-financial-services', 'financial-services-plugins', 'first-party-plugins', 'claude-tag-plugins',
  'claude-community', 'claude-plugins-community', 'healthcare', 'anthropic-plugin-directory', 'claude-plugin-directory',
  'inline', 'builtin', 'skills-dir', 'synced', 'claude-plugin-test', 'org', 'org-provisioned', 'unknown',
  'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf',
]);

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(o, k) {
  return Object.prototype.hasOwnProperty.call(o, k);
}

function assignKey(obj, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    obj[key] = value;
  }
}

function deepClone(v) {
  if (Array.isArray(v)) return v.map(deepClone);
  if (isPlainObject(v)) {
    const out = {};
    for (const k of Object.keys(v)) assignKey(out, k, deepClone(v[k]));
    return out;
  }
  return v;
}

function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

function langOf(resolved) {
  return resolved && resolved.config && resolved.config.lang === 'tr' ? 'tr' : 'en';
}

function warnCode(w) {
  return `marketplace.warn.${w.code}`;
}

// --- Biçim normalizasyonu ---

// 'claude,codex' | ['claude'] | 'all' → { formats: desteklenenler, unsupported: [...其余] }
function normalizeFormats(input) {
  let list = input;
  if (typeof list === 'string') list = list.split(',');
  if (!Array.isArray(list) || list.length === 0) list = ['claude'];
  const clean = [];
  for (const item of list) {
    const f = String(item == null ? '' : item).trim().toLowerCase();
    if (f && !clean.includes(f)) clean.push(f);
  }
  if (!clean.length) clean.push('claude');
  const formats = [];
  const unsupported = [];
  const push = (f) => {
    if (SUPPORTED_FORMATS.includes(f)) {
      if (!formats.includes(f)) formats.push(f);
    } else if (!unsupported.includes(f)) {
      unsupported.push(f);
    }
  };
  for (const f of clean) {
    if (f === 'all') {
      for (const k of KNOWN_FORMATS) if (k !== 'all') push(k);
    } else {
      push(f);
    }
  }
  return { formats, unsupported };
}

function reasonKeyFor(format) {
  return KNOWN_FORMATS.includes(format) ? format : 'unknown';
}

// --- Pazar kimliği ---

// Pazar adı: harf/rakam ile başlar; yalnız A-Z a-z 0-9 . _ - ; '..' yok; ayrılmış adlar '-hub' eki alır.
function sanitizeMarketplaceName(raw) {
  const original = String(raw == null ? '' : raw).trim();
  let name = original.replace(/[^A-Za-z0-9._-]+/g, '-');
  name = name.replace(/^[^A-Za-z0-9]+/, '').replace(/\.\./g, '-').replace(/^[.-]+|[.-]+$/g, '');
  if (!name) name = 'wisehub-hub';
  if (name.length > 64) name = name.slice(0, 64);
  const lower = name.toLowerCase();
  if (RESERVED_MARKETPLACE_NAMES.has(lower) || lower.startsWith('claudeai-') || lower.startsWith('claude') || lower.startsWith('anthropic')) {
    name = `${name}-hub`;
  }
  return { name, original, renamed: name !== original };
}

function readJson(file) {
  if (typeof file !== 'string' || !file) return null;
  const read = loadJsonFile(file);
  return read.exists && !read.error && isPlainObject(read.value) ? read.value : null;
}

// hub.json → pazar meta (name/owner/description/version). Bulunmayan alanlar varsayılan.
function marketMeta(hubConfig, hubRoot, warnings) {
  const cfg = isPlainObject(hubConfig) ? hubConfig : {};
  const base = path.basename(hubRoot);
  const rawName = typeof cfg.name === 'string' && cfg.name.trim() ? cfg.name : base;
  const sanitized = sanitizeMarketplaceName(rawName);
  if (sanitized.renamed) warnings.push({ code: 'renamedMarketplace', original: sanitized.original, name: sanitized.name });
  let owner = DEFAULT_OWNER;
  for (const candidate of [cfg.owner, cfg.author, cfg.maintainer, cfg.publisher]) {
    if (typeof candidate === 'string' && candidate.trim()) { owner = candidate.trim(); break; }
    if (isPlainObject(candidate) && typeof candidate.name === 'string' && candidate.name.trim()) { owner = candidate.name.trim(); break; }
  }
  const description = typeof cfg.description === 'string' && cfg.description.trim()
    ? cfg.description.trim()
    : `Plugin marketplace exported by wisehub from hub "${sanitized.name}"`;
  const version = typeof cfg.version === 'string' && cfg.version.trim() ? cfg.version.trim() : DEFAULT_VERSION;
  return { name: sanitized.name, owner, description, version };
}

// --- MCP ---

// mcp/*.json → yalnız server alanları (command, args, env, url, type, headers); ${VAR} olduğu gibi kalır.
function localStripMcpDef(def) {
  if (!isPlainObject(def)) return null;
  const server = {};
  for (const field of SERVER_FIELDS) {
    if (hasOwn(def, field) && def[field] !== undefined) assignKey(server, field, deepClone(def[field]));
  }
  if (typeof server.command !== 'string' && typeof server.url !== 'string') return null;
  return { server };
}

function mcpServer(def) {
  if (typeof mcp.stripMcpDef === 'function') {
    try {
      return mcp.stripMcpDef(def).server;
    } catch {
      return null;
    }
  }
  const r = localStripMcpDef(def);
  return r ? r.server : null;
}

// Agent Plugins mcp.json girdisi: her sunucu bir transport `type` bildirir (stdio | streamable-http | sse).
function portableServer(server) {
  const out = {};
  if (typeof server.url === 'string') {
    out.type = server.type === 'sse' || server.type === 'http+sse' ? 'sse' : 'streamable-http';
    out.url = server.url;
    if (isPlainObject(server.headers)) out.headers = deepClone(server.headers);
    return out;
  }
  out.type = 'stdio';
  out.command = server.command;
  if (Array.isArray(server.args)) out.args = deepClone(server.args);
  if (isPlainObject(server.env)) out.env = deepClone(server.env);
  return out;
}

// --- Dosya okuma (saf) ---

// Skill klasörünü yürütür: symlink izlenmez, MAX_FILES sınırı; sonuç [{ abs, rel }] (rel posix, klasör köküne göre).
function walkFiles(dir, base, out, budget) {
  if (budget.count >= MAX_FILES) { budget.truncated = true; return; }
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (budget.count >= MAX_FILES) { budget.truncated = true; return; }
    const full = path.join(dir, entry.name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walkFiles(full, base, out, budget);
    } else if (st.isFile()) {
      out.push({ abs: full, rel: toPosix(path.relative(base, full)) });
      budget.count += 1;
    }
  }
}

// Metin → utf8 dizge; ikili → base64 (encoding alanı ile). Hiçbir env değeri okunmaz/genişletilmez.
function readContent(abs) {
  const buf = fs.readFileSync(abs);
  const text = buf.toString('utf8');
  const isText = !text.includes('\u0000') && Buffer.from(text, 'utf8').equals(buf);
  return isText
    ? { content: text, encoding: 'utf8', bytes: buf.length }
    : { content: buf.toString('base64'), encoding: 'base64', bytes: buf.length };
}

function plannedBuffer(file) {
  return Buffer.from(file.content, file.encoding);
}

// Hedef yoksa create; bayt bayt aynıysa unchanged; değilse update (symlink hedefler update sayılır, yazma EUNSAFE ile durur).
function classifyAction(abs, file) {
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return 'create';
  }
  if (!st.isFile() || st.isSymbolicLink()) return 'update';
  try {
    return fs.readFileSync(abs).equals(plannedBuffer(file)) ? 'unchanged' : 'update';
  } catch {
    return 'update';
  }
}

function normPath(p) {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function isInside(child, parent) {
  const c = normPath(child);
  const p = normPath(parent);
  return c === p || c.startsWith(p + path.sep);
}

function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// --- Plan (saf) ---

function planMarketplace({ resolved = resolveConfig(), formats = ['claude'], outDir = null } = {}) {
  const norm = normalizeFormats(formats);
  const warnings = [];
  for (const f of norm.unsupported) warnings.push({ code: 'unsupportedFormat', format: f, reason: reasonKeyFor(f) });
  const paths = (resolved && resolved.paths) || {};
  const hubRoot = paths.hubRoot;
  const out = typeof outDir === 'string' && outDir.trim() ? path.resolve(outDir) : hubRoot;
  if (!norm.formats.length) {
    return { ok: false, error: 'unsupported-format', formats: [], outDir: out, files: [], plugins: [], warnings };
  }
  const wantClaude = norm.formats.includes('claude');
  const wantPortable = norm.formats.includes('agent-plugins');

  const files = new Map();
  const add = (rel, content, encoding = 'utf8') => files.set(rel, { path: rel, content, encoding });
  const budget = { count: 0, truncated: false };

  const meta = marketMeta(readJson(paths.hubConfigFile), hubRoot, warnings);
  const catalog = loadCatalog({ config: resolved.config, paths });
  for (const w of catalog.warnings) {
    if (w.code === 'invalid-setup') warnings.push({ code: 'invalidSetup', name: w.name, detail: w.detail });
  }

  const plugins = [];
  const entries = [];
  let hooksWarned = false;
  const hubHooks = typeof paths.hooksDir === 'string' && fs.existsSync(paths.hooksDir) ? hubHookNames(paths.hooksDir) : [];

  for (const item of catalog.setups) {
    const setup = item.setup;
    if (item.source !== 'hub') {
      warnings.push({ code: 'externalSetup', name: setup.name, source: item.source });
      continue;
    }
    const dir = `plugins/${setup.name}`;
    const skills = [];
    const agents = [];
    const mcpNames = [];
    const servers = {};
    const description = setup.description || `wisehub setup "${setup.name}"`;
    const keywords = Array.isArray(setup.tags) ? setup.tags.filter((x) => typeof x === 'string' && x) : [];
    const author = setup.recommendedBy || meta.owner;

    for (const name of setup.skills) {
      const skillDir = path.join(paths.skillsDir, name);
      if (!fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
        warnings.push({ code: 'missingSkill', setup: setup.name, name });
        continue;
      }
      const list = [];
      walkFiles(skillDir, skillDir, list, budget);
      for (const f of list) add(`${dir}/skills/${name}/${f.rel}`, ...contentParts(readContent(f.abs)));
      skills.push(name);
    }

    if (wantClaude) {
      for (const name of setup.agents) {
        const file = path.join(paths.agentsDir, `${name}.md`);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
          warnings.push({ code: 'missingAgent', setup: setup.name, name });
          continue;
        }
        add(`${dir}/agents/${name}.md`, ...contentParts(readContent(file)));
        agents.push(name);
      }
    } else if (setup.agents.length) {
      warnings.push({ code: 'agentsSkipped', name: setup.name, count: setup.agents.length });
    }

    for (const name of setup.mcp) {
      const def = readJson(path.join(paths.mcpDir, `${name}.json`));
      const server = def ? mcpServer(def) : null;
      if (!server) {
        warnings.push({ code: 'missingMcp', setup: setup.name, name });
        continue;
      }
      servers[name] = server;
      mcpNames.push(name);
    }

    if (!skills.length && !agents.length && !mcpNames.length) {
      warnings.push({ code: 'emptyPlugin', name: setup.name });
    }

    if (wantClaude) {
      add(`${dir}/.claude-plugin/plugin.json`, jsonText({
        name: setup.name,
        description,
        version: meta.version,
        ...(author ? { author } : {}),
        ...(keywords.length ? { keywords } : {}),
      }));
      if (mcpNames.length) add(`${dir}/.mcp.json`, jsonText({ mcpServers: servers }));
      entries.push({
        name: setup.name,
        source: `./${dir}`,
        description,
        ...(keywords.length ? { tags: keywords } : {}),
      });
    }
    if (wantPortable) {
      add(`${dir}/plugin.json`, jsonText({
        $schema: PLUGIN_SCHEMA,
        name: setup.name,
        version: meta.version,
        description,
        ...(author ? { author: { name: author } } : {}),
        ...(keywords.length ? { keywords } : {}),
      }));
      if (mcpNames.length) {
        const portable = {};
        for (const name of mcpNames) portable[name] = portableServer(servers[name]);
        add(`${dir}/mcp.json`, jsonText({ $schema: MCP_SCHEMA, mcpServers: portable }));
      }
    }

    plugins.push({
      name: setup.name, description, source: dir, skills, agents, mcp: mcpNames, hooks: [],
    });
  }

  if (wantClaude && hubHooks.length && !hooksWarned) {
    warnings.push({ code: 'hooksSkipped' });
    hooksWarned = true;
  }
  if (budget.truncated) warnings.push({ code: 'tooManyFiles', limit: MAX_FILES });

  if (wantClaude && entries.length) {
    add('.claude-plugin/marketplace.json', jsonText({
      name: meta.name,
      owner: { name: meta.owner },
      description: meta.description,
      version: meta.version,
      plugins: entries,
    }));
  }

  const outFiles = [...files.values()]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => ({ ...f, action: classifyAction(path.join(out, ...f.path.split('/')), f) }));

  return {
    ok: true,
    formats: norm.formats,
    outDir: out,
    marketplace: { name: meta.name, owner: meta.owner, description: meta.description, version: meta.version },
    files: outFiles,
    plugins,
    warnings,
  };
}

function contentParts(read) {
  return [read.content, read.encoding];
}

// hooks/*.json dosya adları (tanım okunmaz; yalnız "var" bilgisi için).
function hubHookNames(hooksDir) {
  try {
    return fs.readdirSync(hooksDir).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

// --- Komut ---

function summarize(plan) {
  const counts = { create: 0, update: 0, unchanged: 0 };
  for (const f of plan.files) counts[f.action] = (counts[f.action] || 0) + 1;
  return counts;
}

function printWarnings(lang, warnings, log) {
  for (const w of warnings) log(t(lang, warnCode(w), w));
}

function publicPlan(plan) {
  const counts = summarize(plan);
  return {
    ok: plan.ok,
    formats: plan.formats,
    outDir: plan.outDir,
    marketplace: plan.marketplace || null,
    plugins: plan.plugins,
    warnings: plan.warnings,
    counts,
    files: plan.files.map((f) => ({ path: f.path, action: f.action, bytes: Buffer.byteLength(f.content, f.encoding) })),
  };
}

/**
 * `wisehub marketplace [--format claude|codex|agent-plugins|all] [--out <dir>] [--apply] [--json]`
 * Önizleme varsayılan. --apply: farklı dosyaları yedekler (segments ['marketplace', ...rel]), tek günlük kaydı
 * (command: 'marketplace') yazar, sonra atomik yazar. Çıkış: 0 tamam, 1 hata (kullanım hataları CLI katmanında 2).
 */
function cmdMarketplace({
  resolved = resolveConfig(), formats, out = null, apply = false, json = false, log = console.log, err = console.error, now = new Date(),
} = {}) {
  const lang = langOf(resolved);
  const paths = (resolved && resolved.paths) || {};
  const emitError = (code, message, extra = {}) => {
    if (json) log(JSON.stringify({ ok: false, error: code, ...extra }, null, 2));
    else err(message);
    return 1;
  };

  try {
    // 'all' içindeki desteklenmeyen biçim uyarıdır; açıkça istenen desteklenmeyen biçim hatadır.
    const requested = (Array.isArray(formats) ? formats : String(formats == null ? '' : formats).split(','))
      .map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    const norm = normalizeFormats(formats);
    if (!requested.includes('all') && norm.unsupported.length) {
      const f = norm.unsupported[0];
      const reason = t(lang, `marketplace.reason.${reasonKeyFor(f)}`);
      return emitError('unsupported-format', t(lang, 'marketplace.unsupportedFormat', { format: f, reason }), { format: f, reason });
    }

    const outDir = typeof out === 'string' && out.trim() ? path.resolve(out) : paths.hubRoot;
    for (const key of ['skillsDir', 'agentsDir', 'mcpDir', 'hooksDir', 'setupsDir', 'profilesDir']) {
      if (typeof paths[key] === 'string' && isInside(outDir, paths[key])) {
        return emitError('unsafe-out', t(lang, 'marketplace.unsafeOut', { out: outDir }), { out: outDir });
      }
    }

    const plan = planMarketplace({ resolved, formats: norm.formats.length ? formats : norm.formats, outDir });
    if (!plan.ok) {
      const w = plan.warnings.find((x) => x.code === 'unsupportedFormat');
      const reason = w ? t(lang, `marketplace.reason.${w.reason}`) : '';
      return emitError('unsupported-format', t(lang, 'marketplace.unsupportedFormat', { format: (w && w.format) || '', reason }), { format: w ? w.format : null });
    }
    if (!plan.plugins.length) {
      return emitError('no-setups', t(lang, 'marketplace.noSetups', { dir: paths.setupsDir || '' }), { dir: paths.setupsDir || null });
    }

    const counts = summarize(plan);
    if (!json) {
      log(t(lang, 'marketplace.title', { formats: plan.formats.join(','), out: plan.outDir }));
      for (const p of plan.plugins) {
        log(t(lang, 'marketplace.plugin', { name: p.name, skills: p.skills.join(','), agents: p.agents.join(','), mcp: p.mcp.join(',') }));
      }
      let listed = 0;
      for (const f of plan.files) {
        if (listed >= MAX_LISTED_FILES) break;
        log(t(lang, `marketplace.file.${f.action}`, { path: f.path }));
        listed += 1;
      }
      if (plan.files.length > listed) log(t(lang, 'marketplace.moreFiles', { count: plan.files.length - listed }));
      log(t(lang, 'marketplace.summary', { ...counts, plugins: plan.plugins.length }));
      printWarnings(lang, plan.warnings, log);
    }
    // JSON modu: tek bir belge (önizleme ya da apply sonucu).
    const emitJson = (extra) => log(JSON.stringify({ ...publicPlan(plan), ...extra }, null, 2));
    if (!apply) {
      if (json) emitJson({ applied: false });
      else log(t(lang, 'marketplace.preview'));
      return 0;
    }

    // --- apply ---
    if (!counts.create && !counts.update) {
      if (json) emitJson({ applied: true, written: [], backups: [], journal: null });
      else log(t(lang, 'marketplace.nothing', { count: plan.files.length }));
      return 0;
    }
    const backupDir = paths.backupDir;
    const entries = [];
    const created = [];
    const backups = [];
    for (const f of plan.files) {
      if (f.action === 'unchanged') continue;
      const abs = path.join(plan.outDir, ...f.path.split('/'));
      if (f.action === 'update') {
        const b = sw.backupFile(abs, { backupDir, segments: ['marketplace', ...f.path.split('/')] });
        if (!b.backup) {
          return emitError('backup-failed', t(lang, 'marketplace.backupFailed', { path: abs, status: b.status }), { path: abs, status: b.status });
        }
        entries.push({ original: abs, backup: b.backup });
        backups.push({ original: abs, backup: b.backup });
      } else {
        created.push(abs);
      }
    }
    // Günlük yazmadan önce: yazma yarıda kesilirse yedekler/created kaybolmaz (backup undo geri alır).
    const journal = sw.appendJournal({
      backupDir, command: 'marketplace', entries, created, now, extra: { formats: plan.formats.join(',') },
    });
    if (!json) {
      for (const b of backups) log(t(lang, 'marketplace.backedUp', { path: b.backup }));
    }
    const written = [];
    for (const f of plan.files) {
      if (f.action === 'unchanged') continue;
      const abs = path.join(plan.outDir, ...f.path.split('/'));
      try {
        sw.writeFileAtomic(abs, plannedBuffer(f));
        written.push(abs);
      } catch (e) {
        return emitError('write-failed', t(lang, 'marketplace.writeFailed', { path: abs, message: e && e.message ? e.message : String(e) }), { path: abs });
      }
    }
    if (json) {
      emitJson({ applied: true, written, backups, journal });
    } else {
      log(t(lang, 'marketplace.applied', { created: counts.create, updated: counts.update }));
      if (journal.ok) log(t(lang, 'marketplace.journal', journal));
      else log(t(lang, 'marketplace.journalFailed', { error: journal.error }));
    }
    return 0;
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    if (json) log(JSON.stringify({ ok: false, error: 'unexpected', message }, null, 2));
    else err(t(lang, 'marketplace.error', { message }));
    return 1;
  }
}

module.exports = {
  SUPPORTED_FORMATS,
  KNOWN_FORMATS,
  PLUGIN_SCHEMA,
  MCP_SCHEMA,
  normalizeFormats,
  sanitizeMarketplaceName,
  planMarketplace,
  cmdMarketplace,
};
