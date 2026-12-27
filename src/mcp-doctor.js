'use strict';
// wisehub — MCP doctor statik motoru + mcp list/doctor/test komutları.
// Statik varsayılan: ağa çıkmaz, süreç başlatmaz. `--live` açıkça istenirse statik sağlıklı sunucular
// sınırlı eşzamanlılıkla yoklanır. Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { stripMcpDef, expandMcpEnv, readMcpConfig } = require('./mcp.js');
const { readTomlMcpConfig } = require('./toml.js');
const { probeMcpServer } = require('./mcp-probe.js');
const { redactServerSecrets } = require('./redact.js');
const { resolveExecutable: spawnResolveExecutable } = require('./spawn.js');
const { readSetupFile, isValidName } = require('./setups.js');
const { t } = require('./messages.js');

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';
const SEVERITY_RANK = { error: 0, warn: 1, info: 2 };
const STATUS_RANK = { failed: 0, warning: 1, healthy: 2 };
const DEFAULT_LIVE_TIMEOUT_MS = 10000;
const DEFAULT_LIVE_CONCURRENCY = 3;
// Tam sürüm: 1.2.3, 1.2.3-beta.1, 1.2.3+build; aralık/latest/etiket sabitlenmiş sayılmaz.
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
// `@scope/name@ver`, `name@ver`, `name`
const PACKAGE_SPEC_RE = /^(@[^/@\s]+\/[^/@\s]+|[^@\s]+)(?:@([^@\s]+))?$/;
// Yer tutucu sözdizimleri: `${VAR}` (düz), `${VAR:-varsayılan}` (Claude Code), `${env:VAR}` (Cursor).
const ANY_PLACEHOLDER_RE = /\$\{[^}]+\}/;
const CURSOR_PLACEHOLDER_RE = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;
const PLACEHOLDER_NAME_RES = [
  /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
  /\$\{env:([A-Za-z_][A-Za-z0-9_]*)(?::[-?][^}]*)?\}/g,
  /\$\{([A-Za-z_][A-Za-z0-9_]*):[-?][^}]*\}/g,
];

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isExecutableFile(p, platform) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function pathextExtensions(env) {
  const raw = env && typeof env === 'object'
    ? (env.PATHEXT || env.Pathext || env.pathext)
    : null;
  const source = typeof raw === 'string' && raw.trim() !== '' ? raw : DEFAULT_PATHEXT;
  const exts = source.split(';')
    .map((e) => e.trim())
    .filter(Boolean)
    .map((e) => (e.startsWith('.') ? e : `.${e}`));
  return exts.length > 0 ? exts : DEFAULT_PATHEXT.split(';');
}

// Windows dosya sistemi büyük/küçük harf duyarsız; diskteki gerçek adı döndür.
function existingExecutable(candidate, platform) {
  if (!isExecutableFile(candidate, platform)) return null;
  if (platform !== 'win32') return candidate;
  const dir = path.dirname(candidate);
  const base = path.basename(candidate);
  try {
    const hit = fs.readdirSync(dir).find((entry) => entry.toLowerCase() === base.toLowerCase());
    if (hit) return path.join(dir, hit);
  } catch {
    // Gerçek ad bulunamazsa adayı olduğu gibi döndür.
  }
  return candidate;
}

// spawn.resolveExecutable büyük/küçük harf duyarsız arama yapmaz (Windows FS'i bunu zaten sağlar); enjekte
// edilen win32 platformu + büyük/küçük harf duyarlı FS (CI) için eski davranış yedek olarak kalır.
function resolveExecutableCaseInsensitive(cmd, safeEnv, platform) {
  const isWin = platform === 'win32';
  const exts = isWin ? pathextExtensions(safeEnv) : [];

  if (cmd.includes('/') || cmd.includes('\\')) {
    if (isExecutableFile(cmd, platform)) return cmd;
    if (isWin) {
      for (const ext of exts) {
        const found = existingExecutable(cmd + ext, platform);
        if (found) return found;
      }
    }
    return null;
  }

  const rawPath = [safeEnv.PATH, safeEnv.Path, safeEnv.path]
    .find((value) => typeof value === 'string' && value !== '');
  if (typeof rawPath !== 'string') return null;
  const delimiter = isWin ? ';' : ':';
  const dirs = rawPath.split(delimiter)
    .map((d) => {
      let s = d.trim();
      if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
      return s;
    })
    .filter(Boolean);

  const commandHasExt = isWin && path.extname(cmd) !== '';
  for (const dir of dirs) {
    if (isWin) {
      const names = [];
      if (commandHasExt) names.push(cmd);
      for (const ext of exts) {
        if (commandHasExt && cmd.toLowerCase().endsWith(ext.toLowerCase())) continue;
        names.push(cmd + ext);
      }
      for (const name of names) {
        const found = existingExecutable(path.join(dir, name), platform);
        if (found) return found;
      }
    } else {
      const candidate = path.join(dir, cmd);
      if (isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return null;
}

// Çözümleme sonuçları çalışma boyunca hatırlanır (env nesnesi + platform + komut başına): PATH taraması
// dosya istatistiği pahalıdır ve doctor aynı komutu birçok sunucu için sorar.
const resolveCache = new WeakMap();

/**
 * Komutu PATH × PATHEXT üzerinden bulur (spawn.resolveExecutable'e delege eder; tam yol ya da null).
 * Sözleşme deps.js için aynı kalır: string | null.
 */
function resolveExecutable(command, { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string') return null;
  const cmd = command.trim();
  if (cmd === '') return null;
  const safeEnv = env && typeof env === 'object' ? env : {};
  const cacheKey = `${platform}\u0000${cmd}`;
  let byCommand = resolveCache.get(safeEnv);
  if (!byCommand) {
    byCommand = new Map();
    resolveCache.set(safeEnv, byCommand);
  }
  if (byCommand.has(cacheKey)) return byCommand.get(cacheKey);
  let found = null;
  try {
    found = spawnResolveExecutable(cmd, { env: safeEnv, platform });
  } catch {
    found = null;
  }
  if (found) {
    if (platform === 'win32') found = existingExecutable(found, platform) || found;
  } else if (platform === 'win32') {
    found = resolveExecutableCaseInsensitive(cmd, safeEnv, platform);
  }
  byCommand.set(cacheKey, found);
  return found;
}

function stripLeadingUserinfo(value) {
  const slash = value.indexOf('/');
  const end = slash === -1 ? value.length : slash;
  if (end <= 0) return value;
  // Otorite benzeri önekte son '@' üzerinden geç: şifrede '@' olsa bile userinfo kalmasın.
  const at = value.lastIndexOf('@', end - 1);
  if (at !== -1) return value.slice(at + 1);
  return value;
}

function stripFallbackUserinfo(value) {
  const schemeWithSlashes = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)/.exec(value);
  if (schemeWithSlashes) {
    return schemeWithSlashes[1] + stripLeadingUserinfo(value.slice(schemeWithSlashes[1].length));
  }
  if (value.startsWith('//')) {
    return '//' + stripLeadingUserinfo(value.slice(2));
  }
  const schemeOnly = /^([A-Za-z][A-Za-z0-9+.-]*:)/.exec(value);
  if (schemeOnly) {
    return schemeOnly[1] + stripLeadingUserinfo(value.slice(schemeOnly[1].length));
  }
  return stripLeadingUserinfo(value);
}

function redactUrl(raw) {
  const s = typeof raw === 'string' ? raw : String(raw);
  try {
    const u = new URL(s);
    if (u.host) return `${u.protocol}//${u.host}${u.pathname}`;
    return `${u.protocol}${stripLeadingUserinfo(u.pathname)}`;
  } catch {
    // Query/fragment'ı userinfo temizliğinden ÖNCE kes: query içindeki '@' host'u kısaltmasın.
    let out = s;
    const q = out.indexOf('?');
    if (q !== -1) out = out.slice(0, q);
    const h = out.indexOf('#');
    if (h !== -1) out = out.slice(0, h);
    return stripFallbackUserinfo(out);
  }
}

function isValidHttpUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// Güvenlik tarayıcısıyla aynı muafiyet: loopback üzerinde düz HTTP yereldir, "şifresiz ağ" değildir.
function isLoopbackHost(host) {
  const h = String(host == null ? '' : host).toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0'
    || h === '::ffff:127.0.0.1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

// Düz HTTP yalnız loopback dışıysa güvensizdir; geçersiz URL için null (çağıran ayrıca raporlar).
function isInsecureHttpUrl(raw) {
  if (!isValidHttpUrl(raw)) return null;
  const u = new URL(raw);
  return u.protocol === 'http:' && !isLoopbackHost(u.hostname);
}

// --- Paket sabitleme (supply-chain sertleştirme) ---

// `npx [-y] pkg`, `bunx pkg`, `pnpm dlx pkg` → paket belirtimi; diğer komutlar → null.
function runnerPackage(command, args) {
  const cmd = String(command == null ? '' : command).trim().toLowerCase().replace(/\.(cmd|bat|exe)$/i, '');
  const list = Array.isArray(args) ? args : [];
  if (cmd === 'pnpm') {
    return list[0] === 'dlx' ? firstPackageSpec(list.slice(1)) : null;
  }
  if (cmd === 'npx' || cmd === 'bunx') return firstPackageSpec(list);
  return null;
}

function firstPackageSpec(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--package' || a === '-p') {
      const v = args[i + 1];
      if (typeof v === 'string' && !v.startsWith('-')) return v;
      continue;
    }
    if (a.startsWith('--package=')) return a.slice('--package='.length);
    if (a === '--') continue;
    if (a.startsWith('-') && a.length > 1) continue;
    return a;
  }
  return null;
}

// `@scope/name@1.2.3` → { name, version, pinned }; sürüm yok / aralık / latest → pinned false.
function packagePin(spec) {
  const s = String(spec == null ? '' : spec);
  const m = PACKAGE_SPEC_RE.exec(s);
  const name = m ? m[1] : s;
  const version = m && m[2] ? m[2] : null;
  const commitPinned = /#[0-9a-f]{7,40}$/i.test(version || '');
  return { name, version, pinned: (version !== null && EXACT_VERSION_RE.test(version)) || commitPinned };
}

function isLocalPackageSpec(spec) {
  return /^(?:[./~]|[A-Za-z]:[\\/]|file:)/.test(String(spec));
}

// Yer tutucu içeren komut/paket çözümlenemez; kontrol atlanır.
function hasAnyPlaceholder(value) {
  return typeof value === 'string' && ANY_PLACEHOLDER_RE.test(value);
}

function unpinnedPackageIssue(command, args, lang) {
  if (hasAnyPlaceholder(command)) return null;
  const spec = runnerPackage(command, args);
  if (!spec || hasAnyPlaceholder(spec) || isLocalPackageSpec(spec)) return null;
  if (packagePin(spec).pinned) return null;
  return issue(lang, 'warn', 'mcp.unpinned-package', { package: spec });
}

function issue(lang, severity, code, params = {}) {
  return { severity, code, message: t(lang, `mcp.issue.${code}`, params) };
}

function displayRawCommand(raw) {
  return typeof raw === 'string' && raw.trim() !== '' ? raw : '-';
}

function sortIssues(issues) {
  return issues
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ra = SEVERITY_RANK[a.item.severity];
      const rb = SEVERITY_RANK[b.item.severity];
      const da = ra === undefined ? 9 : ra;
      const db = rb === undefined ? 9 : rb;
      return da - db || a.index - b.index;
    })
    .map((x) => x.item);
}

function deriveStatus(issues) {
  if (issues.some((i) => i.severity === 'error')) return 'failed';
  if (issues.some((i) => i.severity === 'warn')) return 'warning';
  return 'healthy';
}

function makeRecord({ name, source, transport, issues }) {
  const sorted = sortIssues(Array.isArray(issues) ? issues : []);
  return {
    name,
    source,
    transport,
    status: deriveStatus(sorted),
    issues: sorted,
  };
}

function listJsonFiles(dir) {
  if (typeof dir !== 'string' || !fs.existsSync(dir)) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort();
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function hasUnresolvedPlaceholder(value) {
  // Herhangi bir yer tutucu (`${VAR}`, `${VAR:-default}`, `${env:VAR}`) kalmışsa komut/URL çözümlenemez.
  return hasAnyPlaceholder(value);
}

function collectCursorPlaceholders(value, out) {
  if (typeof value !== 'string') return;
  for (const m of value.matchAll(CURSOR_PLACEHOLDER_RE)) out.push({ name: m[1], hasDefault: !!m[2] });
}

function cursorPlaceholders(server) {
  const found = [];
  const scan = (v) => collectCursorPlaceholders(v, found);
  scan(server.command);
  if (Array.isArray(server.args)) server.args.forEach(scan);
  for (const map of [server.env, server.headers, server.http_headers]) {
    if (isPlainObject(map)) Object.values(map).forEach(scan);
  }
  scan(server.url);
  return found;
}

// Genişletme + eksik env: düz `${VAR}` expandMcpEnv'den; Cursor `${env:VAR}` (varsayılanı yoksa) burada
// eklenir. Varsayılanlı yer tutucular (`${VAR:-x}`, `${env:VAR:-x}`) eksik sayılmaz.
function expandForDoctor(server, env) {
  const ex = expandMcpEnv(server, env);
  const envObj = env && typeof env === 'object' ? env : {};
  const missing = [...ex.missing];
  const seen = new Set(missing);
  for (const ph of cursorPlaceholders(ex.server)) {
    if (ph.hasDefault || seen.has(ph.name)) continue;
    if (!Object.prototype.hasOwnProperty.call(envObj, ph.name)) {
      seen.add(ph.name);
      missing.push(ph.name);
    }
  }
  return { server: ex.server, missing };
}

function serverType(server) {
  return typeof server.type === 'string' ? server.type.trim().toLowerCase() : '';
}

function transportOf(server) {
  return typeof server.url === 'string' && server.url.length > 0 ? 'http' : 'stdio';
}

function probeTargetOf(effective) {
  return { ...effective, env: isPlainObject(effective.env) ? effective.env : {} };
}

// Hub ve harness girdileri için ortak statik kontroller.
function inspectServer(server, raw, { lang, env }) {
  const issues = [];
  const expanded = expandForDoctor(server, env);
  const effective = expanded.server;
  if (expanded.missing.length > 0) {
    issues.push(issue(lang, 'error', 'mcp.env-missing', { vars: expanded.missing.join(', ') }));
  }
  if (serverType(server) === 'sse') {
    issues.push(issue(lang, 'warn', 'mcp.unsupported-transport', { type: 'sse' }));
  }
  const transport = transportOf(server);
  if (transport === 'stdio') {
    const unpinned = unpinnedPackageIssue(server.command, server.args, lang);
    if (unpinned) issues.push(unpinned);
    if (!hasUnresolvedPlaceholder(effective.command)
      && resolveExecutable(effective.command, { env }) === null) {
      issues.push(issue(lang, 'error', 'mcp.command-not-found', {
        command: displayRawCommand(raw.command),
      }));
    }
  } else if (!hasUnresolvedPlaceholder(effective.url)) {
    if (!isValidHttpUrl(effective.url)) {
      issues.push(issue(lang, 'error', 'mcp.invalid-url', { url: redactUrl(effective.url) }));
    } else if (isInsecureHttpUrl(effective.url)) {
      issues.push(issue(lang, 'warn', 'mcp.insecure-url', { url: redactUrl(effective.url) }));
    }
  }
  return { transport, issues, effective };
}

function inspectHubDefinition(raw, { lang, env }) {
  let server;
  try {
    server = stripMcpDef(raw).server;
  } catch (e) {
    const detail = e && e.message ? e.message : String(e);
    return { transport: 'unknown', issues: [issue(lang, 'error', 'mcp.invalid', { detail })], effective: null };
  }
  const issues = [];
  const hasDescription = isPlainObject(raw)
    && typeof raw.description === 'string'
    && raw.description.trim() !== '';
  if (!hasDescription) {
    issues.push(issue(lang, 'warn', 'mcp.no-description'));
  }
  const inspected = inspectServer(server, server, { lang, env });
  return {
    transport: inspected.transport,
    issues: [...issues, ...inspected.issues],
    effective: inspected.effective,
  };
}

function stringMapIssue(field, value, lang, code) {
  if (value === undefined) return null;
  if (!isPlainObject(value) || Object.values(value).some((v) => typeof v !== 'string')) {
    return issue(lang, 'error', code, { field });
  }
  return null;
}

// Harness config girdisinin biçimi: args string dizisi; env/headers string değerli nesne.
function harnessShapeIssues(entry, lang) {
  const issues = [];
  if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((a) => typeof a !== 'string'))) {
    issues.push(issue(lang, 'error', 'mcp.invalid-args', { field: 'args' }));
  }
  const envIssue = stringMapIssue('env', entry.env, lang, 'mcp.invalid-env');
  if (envIssue) issues.push(envIssue);
  const headers = entry.headers !== undefined ? entry.headers : entry.http_headers;
  const headersIssue = stringMapIssue('headers', headers, lang, 'mcp.invalid-headers');
  if (headersIssue) issues.push(headersIssue);
  return issues;
}

function inspectHarnessEntry(name, entry, { lang, env }) {
  const obj = isPlainObject(entry);
  const hasUrl = obj && typeof entry.url === 'string' && entry.url.trim() !== '';
  const hasCommand = obj && typeof entry.command === 'string' && entry.command.trim() !== '';
  if (!obj || (!hasUrl && !hasCommand)) {
    return {
      transport: 'unknown',
      issues: [issue(lang, 'error', 'harness.mcp-server-invalid', { name })],
      effective: null,
    };
  }
  const inspected = inspectServer(entry, entry, { lang, env });
  return {
    transport: inspected.transport,
    issues: [...harnessShapeIssues(entry, lang), ...inspected.issues],
    effective: inspected.effective,
  };
}

function buildHubRecord(name, file, { lang, env }) {
  const read = loadJsonFile(file);
  if (!read.exists) return null;
  if (read.error) {
    return {
      record: makeRecord({
        name, source: 'hub', transport: 'unknown',
        issues: [issue(lang, 'error', 'mcp.invalid', { detail: read.error })],
      }),
      value: null,
      effective: null,
    };
  }
  const inspected = inspectHubDefinition(read.value, { lang, env });
  return {
    record: makeRecord({
      name, source: 'hub', transport: inspected.transport, issues: inspected.issues,
    }),
    value: read.value,
    effective: inspected.effective,
  };
}

function sortServers(servers) {
  return servers
    .slice()
    .sort((a, b) => {
      const sa = STATUS_RANK[a.status] === undefined ? 9 : STATUS_RANK[a.status];
      const sb = STATUS_RANK[b.status] === undefined ? 9 : STATUS_RANK[b.status];
      if (sa !== sb) return sa - sb;
      if (a.source !== b.source) return a.source < b.source ? -1 : 1;
      if (a.name !== b.name) return a.name < b.name ? -1 : 1;
      return 0;
    });
}

// --- Canlı prob (--live) ---

function liveErrorCode(probe) {
  if (probe && typeof probe.code === 'string' && probe.code) return probe.code;
  const msg = String(probe && probe.error != null ? probe.error : '');
  if (/timeout/i.test(msg)) return 'timeout';
  if (msg.trim() === '') return 'no-response';
  return 'probe-failed';
}

function liveFailureDetail(live) {
  return live.message ? `${live.error}: ${live.message}` : live.error;
}

// Prob sonucunu kayda işler: başarısızsa `mcp.live-failed` error issue; başarılıysa (doctor --live'da)
// `mcp.live-ok` info issue. Kayda `live: { ok, tools, error, message, stderrTail, durationMs }` yazılır.
function applyLiveResult(item, probe, { lang, infoOnSuccess = true }) {
  const ok = !!(probe && probe.ok === true);
  const redact = (text) => (text == null ? null : redactServerSecrets(String(text), item.probeTarget));
  const tools = ok && Array.isArray(probe.tools) ? probe.tools.filter((n) => typeof n === 'string') : [];
  const durationMs = probe && Number.isFinite(probe.durationMs) ? probe.durationMs : null;
  const record = item.record;
  if (ok) {
    record.live = { ok: true, tools, toolCount: tools.length, error: null, message: null, stderrTail: null, durationMs };
    if (infoOnSuccess) {
      record.issues = sortIssues([...record.issues, issue(lang, 'info', 'mcp.live-ok', {
        tools: tools.length, durationMs: durationMs == null ? '-' : durationMs,
      })]);
    }
  } else {
    const live = {
      ok: false,
      tools: [],
      toolCount: 0,
      error: liveErrorCode(probe),
      message: redact(probe && probe.error != null ? probe.error : 'no response'),
      stderrTail: redact(probe && probe.stderrTail),
      durationMs,
    };
    record.live = live;
    record.issues = sortIssues([...record.issues, issue(lang, 'error', 'mcp.live-failed', {
      detail: liveFailureDetail(live),
    })]);
  }
  record.status = deriveStatus(record.issues);
}

// Sınırlı eşzamanlılıkla prob kuyruğu; her sunucunun kendi timeout'u probeMcpServer'da vardır.
async function probeItems(items, { probeImpl, env, timeoutMs, concurrency, platform, lang }) {
  const queue = items.filter((x) => x.record.status === 'healthy' && x.probeTarget);
  if (queue.length === 0) return { probed: 0 };
  const limit = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_LIVE_CONCURRENCY;
  let probed = 0;
  const worker = async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      let probe = null;
      try {
        probe = await probeImpl(item.probeTarget, { env, timeoutMs, ...(platform ? { platform } : {}) });
      } catch (e) {
        probe = { ok: false, error: e && e.message ? e.message : String(e) };
      }
      probed += 1;
      applyLiveResult(item, probe, { lang });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, () => worker()));
  return { probed };
}

/**
 * MCP sağlık denetimi: hub tanımları + etkin harness MCP config'leri (JSON ve Codex TOML).
 * Varsayılan statik: ağa çıkmaz, süreç başlatmaz, hiçbir şey yazmaz. `live: true` ise statik sağlıklı
 * sunucular sınırlı eşzamanlılıkla yoklanır ve kayıtlara `live: { ok, tools, error, durationMs }` eklenir.
 * @param {{ resolved?: object, env?: object, live?: boolean, timeoutMs?: number, liveConcurrency?: number, probeImpl?: Function, platform?: string }} [opts]
 * @returns {Promise<{ summary: { healthy: number, warning: number, failed: number, servers: number }, servers: object[] }>}
 */
async function runMcpDoctor({
  resolved = resolveConfig(),
  env = process.env,
  live = false,
  timeoutMs = DEFAULT_LIVE_TIMEOUT_MS,
  liveConcurrency = DEFAULT_LIVE_CONCURRENCY,
  probeImpl = probeMcpServer,
  platform,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const paths = (resolved && resolved.paths) || {};
  const safeEnv = env && typeof env === 'object' ? env : {};
  const items = [];

  // --- Hub MCP tanımları ---
  for (const fileName of listJsonFiles(paths.mcpDir)) {
    const name = fileName.slice(0, -'.json'.length);
    const file = path.join(paths.mcpDir, fileName);
    const loaded = buildHubRecord(name, file, { lang, env: safeEnv });
    if (loaded) {
      items.push({
        record: loaded.record,
        probeTarget: loaded.effective ? probeTargetOf(loaded.effective) : null,
      });
    }
  }

  // --- Harness MCP yapılandırmaları ---
  const harnessList = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: paths.home,
    legacy: resolved.legacy,
  });
  for (const h of harnessList) {
    if (!h || !h.enabled || !h.mcp) continue;
    if (h.mcp.format === 'toml') {
      const read = readTomlMcpConfig(h.mcp.configPath, h.mcp.keyPath);
      if (!read.ok) {
        items.push({
          record: makeRecord({
            name: h.id, source: h.id, transport: 'config',
            issues: [issue(lang, 'error', 'harness.mcp-config-invalid', { detail: read.error || 'invalid config' })],
          }),
          probeTarget: null,
        });
        continue;
      }
      if (!read.exists) continue;
      const entries = Object.entries(read.servers).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      for (const [name, rawEntry] of entries) {
        let entry = rawEntry;
        if (isPlainObject(entry) && entry.http_headers !== undefined && entry.headers === undefined) {
          entry = { ...entry, headers: entry.http_headers };
        }
        const inspected = inspectHarnessEntry(name, entry, { lang, env: safeEnv });
        items.push({
          record: makeRecord({
            name, source: h.id, transport: inspected.transport, issues: inspected.issues,
          }),
          probeTarget: inspected.effective ? probeTargetOf(inspected.effective) : null,
        });
      }
      continue;
    }
    if (h.mcp.format !== 'json') continue;
    const read = readMcpConfig(h.mcp.configPath);
    if (!read.ok) {
      items.push({
        record: makeRecord({
          name: h.id, source: h.id, transport: 'config',
          issues: [issue(lang, 'error', 'harness.mcp-config-invalid', { detail: read.error || 'invalid config' })],
        }),
        probeTarget: null,
      });
      continue;
    }
    if (!read.exists) continue;

    const keyPath = Array.isArray(h.mcp.keyPath) ? h.mcp.keyPath : [];
    let container = read.value;
    let missing = false;
    for (const key of keyPath) {
      if (!isPlainObject(container)) break;
      if (!hasOwn(container, key) || container[key] === null || container[key] === undefined) {
        missing = true;
        break;
      }
      container = container[key];
    }
    if (missing) continue;
    if (!isPlainObject(container)) {
      items.push({
        record: makeRecord({
          name: h.id, source: h.id, transport: 'config',
          issues: [issue(lang, 'error', 'harness.mcp-config-invalid', {
            detail: `"${keyPath.join('.') || 'mcpServers'}" must be a JSON object`,
          })],
        }),
        probeTarget: null,
      });
      continue;
    }

    const entries = Object.entries(container).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [name, entry] of entries) {
      const inspected = inspectHarnessEntry(name, entry, { lang, env: safeEnv });
      items.push({
        record: makeRecord({
          name, source: h.id, transport: inspected.transport, issues: inspected.issues,
        }),
        probeTarget: inspected.effective ? probeTargetOf(inspected.effective) : null,
      });
    }
  }

  if (live) {
    await probeItems(items, { probeImpl, env: safeEnv, timeoutMs, concurrency: liveConcurrency, platform, lang });
  }

  const servers = sortServers(items.map((x) => x.record));
  const summary = { healthy: 0, warning: 0, failed: 0, servers: servers.length };
  for (const s of servers) {
    if (s.status === 'healthy') summary.healthy++;
    else if (s.status === 'warning') summary.warning++;
    else if (s.status === 'failed') summary.failed++;
  }
  return { summary, servers };
}

function extractEnvVars(server) {
  const names = new Set();
  const scanValue = (value) => {
    if (typeof value !== 'string') return;
    for (const re of PLACEHOLDER_NAME_RES) {
      for (const m of value.matchAll(re)) names.add(m[1]);
    }
  };
  const scan = (obj) => {
    if (!isPlainObject(obj)) return;
    for (const value of Object.values(obj)) scanValue(value);
  };
  scan(server.env);
  scan(server.headers);
  scan(server.http_headers);
  scanValue(server.url);
  if (Array.isArray(server.args)) server.args.forEach(scanValue);
  return [...names].sort();
}

function readValidHubSetups(setupsDir) {
  const out = [];
  for (const fileName of listJsonFiles(setupsDir)) {
    const expectedName = fileName.slice(0, -'.json'.length);
    try {
      out.push(readSetupFile(path.join(setupsDir, fileName), { expectedName }));
    } catch {
      // Geçersiz setup'lar list/doctor tarafından ayrıca raporlanır; burada yok say.
    }
  }
  return out;
}

function collectHubMcpCatalog(resolved) {
  const paths = (resolved && resolved.paths) || {};
  const setups = readValidHubSetups(paths.setupsDir);
  const servers = [];
  for (const fileName of listJsonFiles(paths.mcpDir)) {
    const name = fileName.slice(0, -'.json'.length);
    const read = loadJsonFile(path.join(paths.mcpDir, fileName));
    if (!read.exists || read.error) continue;
    let server;
    try {
      server = stripMcpDef(read.value).server;
    } catch {
      continue;
    }
    const description = isPlainObject(read.value) && typeof read.value.description === 'string'
      ? read.value.description.trim()
      : '';
    const referencedBy = setups
      .filter((setup) => Array.isArray(setup.mcp) && setup.mcp.includes(name))
      .map((setup) => setup.name)
      .sort();
    servers.push({
      name,
      transport: server.url ? 'http' : 'stdio',
      command: server.command || null,
      url: server.url ? redactUrl(server.url) : null,
      envVars: extractEnvVars(server),
      description,
      referencedBy,
    });
  }
  servers.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return servers;
}

function cmdMcpList({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const servers = collectHubMcpCatalog(resolved);
  if (json === true) {
    log(JSON.stringify({ servers }, null, 2));
    return 0;
  }
  if (servers.length === 0) {
    log(t(lang, 'mcp.listEmpty'));
    return 0;
  }
  for (const s of servers) {
    const target = (s.transport === 'http' ? s.url : s.command) || '';
    log(t(lang, 'mcp.list.row', {
      name: s.name,
      transport: s.transport,
      target: target ? ` ${target}` : '',
      env: s.envVars.length > 0 ? ` ${t(lang, 'mcp.list.env', { vars: s.envVars.join(', ') })}` : '',
      setups: s.referencedBy.length > 0 ? ` ${t(lang, 'mcp.list.setups', { names: s.referencedBy.join(', ') })}` : '',
      description: s.description ? ` — ${s.description}` : '',
    }));
  }
  return 0;
}

async function cmdMcpDoctor({
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  err = console.error,
  live = false,
  timeoutMs = DEFAULT_LIVE_TIMEOUT_MS,
  liveConcurrency = DEFAULT_LIVE_CONCURRENCY,
  env = process.env,
  probeImpl = probeMcpServer,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (live && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
    err(t(lang, 'mcp.invalidTimeout', { value: timeoutMs }));
    return 1;
  }
  const res = await runMcpDoctor({ resolved, env, live, timeoutMs, liveConcurrency, probeImpl });
  if (json === true) {
    log(JSON.stringify(res, null, 2));
    return res.summary.failed > 0 ? 1 : 0;
  }
  log(t(lang, 'mcp.doctorHeader', { servers: res.summary.servers }));
  if (res.servers.length === 0) {
    log(t(lang, 'mcp.noServers'));
  } else {
    for (const server of res.servers) {
      log(t(lang, 'mcp.doctorServer', {
        name: server.name,
        source: server.source,
        status: server.status.toUpperCase(),
      }));
      for (const item of server.issues) {
        log(t(lang, 'mcp.issueLine', { icon: severityIcon(item.severity), code: item.code, message: item.message }));
      }
    }
  }
  log(t(lang, 'mcp.doctorSummary', {
    healthy: res.summary.healthy,
    warning: res.summary.warning,
    failed: res.summary.failed,
    servers: res.summary.servers,
  }));
  return res.summary.failed > 0 ? 1 : 0;
}

function severityIcon(severity) {
  return severity === 'error' ? '✗' : severity === 'warn' ? '⚠' : 'ℹ';
}

async function cmdMcpTest({
  name,
  live = false,
  timeoutMs = 10000,
  resolved = resolveConfig(),
  env = process.env,
  json = false,
  log = console.log,
  err = console.error,
  probeImpl = probeMcpServer,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    err(t(lang, 'mcp.invalidTimeout', { value: timeoutMs }));
    return 1;
  }
  const paths = (resolved && resolved.paths) || {};
  const file = isValidName(name) && typeof paths.mcpDir === 'string'
    ? path.join(paths.mcpDir, `${name}.json`)
    : null;
  if (!file || !fs.existsSync(file)) {
    err(t(lang, 'mcp.notFound', { name }));
    return 1;
  }
  const safeEnv = env && typeof env === 'object' ? env : {};
  const loaded = buildHubRecord(name, file, { lang, env: safeEnv });
  if (!loaded) {
    err(t(lang, 'mcp.notFound', { name }));
    return 1;
  }
  const { record } = loaded;
  const item = { record, probeTarget: null };
  record.issues = record.issues.slice();
  let issues = record.issues;
  let status = record.status;
  let liveResult = null;

  if (live && status !== 'failed') {
    const server = stripMcpDef(loaded.value).server;
    const ex = expandMcpEnv(server, safeEnv);
    item.probeTarget = { ...ex.server, env: ex.server.env || {} };
    let probe = null;
    try {
      probe = await probeImpl(item.probeTarget, { env: safeEnv, timeoutMs });
    } catch (e) {
      probe = { ok: false, error: e && e.message ? e.message : String(e) };
    }
    applyLiveResult(item, probe, { lang, infoOnSuccess: false });
    issues = record.issues;
    status = record.status;
    liveResult = record.live;
  }

  const result = {
    name,
    source: 'hub',
    transport: record.transport,
    status,
    issues,
    live: liveResult,
  };

  if (json === true) {
    log(JSON.stringify(result, null, 2));
    return status === 'failed' ? 1 : 0;
  }

  log(t(lang, 'mcp.testHeader', { name, source: 'hub', status: status.toUpperCase() }));
  for (const item of issues) {
    log(t(lang, 'mcp.issueLine', {
      icon: severityIcon(item.severity),
      code: item.code,
      message: item.message,
    }));
  }
  if (liveResult && liveResult.ok) {
    if (liveResult.tools.length > 0) {
      log(t(lang, 'mcp.liveTools', { tools: liveResult.tools.join(', ') }));
    } else {
      log(t(lang, 'mcp.liveToolsNone'));
    }
  }
  return status === 'failed' ? 1 : 0;
}

module.exports = {
  resolveExecutable,
  redactUrl,
  isValidHttpUrl,
  isLoopbackHost,
  isInsecureHttpUrl,
  runnerPackage,
  packagePin,
  runMcpDoctor,
  cmdMcpList,
  cmdMcpDoctor,
  cmdMcpTest,
};
