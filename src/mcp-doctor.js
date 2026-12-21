'use strict';
// wise-skill-hub — MCP doctor statik motoru + mcp list/doctor komutları.
// Statik varsayılan: ağa çıkmaz, süreç başlatmaz. Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { stripMcpDef, expandMcpEnv, readMcpConfig } = require('./mcp.js');
const { readTomlMcpConfig } = require('./toml.js');
const { probeMcpServer } = require('./mcp-probe.js');
const { redactServerSecrets } = require('./redact.js');
const { readSetupFile, isValidName } = require('./setups.js');
const { t } = require('./messages.js');

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';
const SEVERITY_RANK = { error: 0, warn: 1, info: 2 };
const STATUS_RANK = { failed: 0, warning: 1, healthy: 2 };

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

function resolveExecutable(command, { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string') return null;
  const cmd = command.trim();
  if (cmd === '') return null;
  const safeEnv = env && typeof env === 'object' ? env : {};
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

function hasUnresolvedPlaceholder(value, missingSet) {
  if (typeof value !== 'string' || missingSet.size === 0) return false;
  const re = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
  let m;
  while ((m = re.exec(value)) !== null) {
    if (missingSet.has(m[1])) return true;
  }
  return false;
}

function inspectHubDefinition(raw, { lang, env }) {
  let server;
  try {
    server = stripMcpDef(raw).server;
  } catch (e) {
    const detail = e && e.message ? e.message : String(e);
    return { transport: 'unknown', issues: [issue(lang, 'error', 'mcp.invalid', { detail })] };
  }
  const issues = [];
  const hasDescription = isPlainObject(raw)
    && typeof raw.description === 'string'
    && raw.description.trim() !== '';
  if (!hasDescription) {
    issues.push(issue(lang, 'warn', 'mcp.no-description'));
  }
  const expanded = expandMcpEnv(server, env);
  const effective = expanded.server;
  const missingSet = new Set(expanded.missing);
  if (expanded.missing.length > 0) {
    issues.push(issue(lang, 'error', 'mcp.env-missing', { vars: expanded.missing.join(', ') }));
  }
  const transport = typeof server.url === 'string' && server.url.length > 0 ? 'http' : 'stdio';
  if (transport === 'stdio') {
    if (!hasUnresolvedPlaceholder(effective.command, missingSet)
      && resolveExecutable(effective.command, { env }) === null) {
      issues.push(issue(lang, 'error', 'mcp.command-not-found', {
        command: displayRawCommand(server.command),
      }));
    }
  } else if (!hasUnresolvedPlaceholder(effective.url, missingSet)) {
    if (!isValidHttpUrl(effective.url)) {
      issues.push(issue(lang, 'error', 'mcp.invalid-url', { url: redactUrl(effective.url) }));
    } else if (new URL(effective.url).protocol === 'http:') {
      issues.push(issue(lang, 'warn', 'mcp.insecure-url', { url: redactUrl(effective.url) }));
    }
  }
  return { transport, issues };
}

function inspectHarnessEntry(name, entry, { lang, env }) {
  const obj = isPlainObject(entry);
  const hasUrl = obj && typeof entry.url === 'string' && entry.url.trim() !== '';
  const hasCommand = obj && typeof entry.command === 'string' && entry.command.trim() !== '';
  if (!obj || (!hasUrl && !hasCommand)) {
    return {
      transport: 'unknown',
      issues: [issue(lang, 'error', 'harness.mcp-server-invalid', { name })],
    };
  }
  const issues = [];
  const expanded = expandMcpEnv(entry, env);
  const effective = expanded.server;
  const missingSet = new Set(expanded.missing);
  if (expanded.missing.length > 0) {
    issues.push(issue(lang, 'error', 'mcp.env-missing', { vars: expanded.missing.join(', ') }));
  }
  const transport = hasUrl ? 'http' : 'stdio';
  if (transport === 'stdio') {
    if (!hasUnresolvedPlaceholder(effective.command, missingSet)
      && resolveExecutable(effective.command, { env }) === null) {
      issues.push(issue(lang, 'error', 'mcp.command-not-found', {
        command: displayRawCommand(entry.command),
      }));
    }
  } else if (!hasUnresolvedPlaceholder(effective.url, missingSet)) {
    if (!isValidHttpUrl(effective.url)) {
      issues.push(issue(lang, 'error', 'mcp.invalid-url', { url: redactUrl(effective.url) }));
    } else if (new URL(effective.url).protocol === 'http:') {
      issues.push(issue(lang, 'warn', 'mcp.insecure-url', { url: redactUrl(effective.url) }));
    }
  }
  return { transport, issues };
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
    };
  }
  const inspected = inspectHubDefinition(read.value, { lang, env });
  return {
    record: makeRecord({
      name, source: 'hub', transport: inspected.transport, issues: inspected.issues,
    }),
    value: read.value,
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

/**
 * Statik MCP sağlık denetimi: hub tanımları + etkin harness JSON MCP config'leri.
 * Ağa çıkmaz, süreç başlatmaz, hiçbir şey yazmaz.
 * @param {{ resolved?: object, env?: object }} [opts]
 * @returns {{ summary: { healthy: number, warning: number, failed: number, servers: number }, servers: object[] }}
 */
function runMcpDoctor({ resolved = resolveConfig(), env = process.env } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const paths = (resolved && resolved.paths) || {};
  const safeEnv = env && typeof env === 'object' ? env : {};
  const records = [];

  // --- Hub MCP tanımları ---
  for (const fileName of listJsonFiles(paths.mcpDir)) {
    const name = fileName.slice(0, -'.json'.length);
    const file = path.join(paths.mcpDir, fileName);
    const loaded = buildHubRecord(name, file, { lang, env: safeEnv });
    if (loaded) records.push(loaded.record);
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
        records.push(makeRecord({
          name: h.id, source: h.id, transport: 'config',
          issues: [issue(lang, 'error', 'harness.mcp-config-invalid', { detail: read.error || 'invalid config' })],
        }));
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
        records.push(makeRecord({
          name, source: h.id, transport: inspected.transport, issues: inspected.issues,
        }));
      }
      continue;
    }
    if (h.mcp.format !== 'json') continue;
    const read = readMcpConfig(h.mcp.configPath);
    if (!read.ok) {
      records.push(makeRecord({
        name: h.id, source: h.id, transport: 'config',
        issues: [issue(lang, 'error', 'harness.mcp-config-invalid', { detail: read.error || 'invalid config' })],
      }));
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
      records.push(makeRecord({
        name: h.id, source: h.id, transport: 'config',
        issues: [issue(lang, 'error', 'harness.mcp-config-invalid', {
          detail: `"${keyPath.join('.') || 'mcpServers'}" must be a JSON object`,
        })],
      }));
      continue;
    }

    const entries = Object.entries(container).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [name, entry] of entries) {
      const inspected = inspectHarnessEntry(name, entry, { lang, env: safeEnv });
      records.push(makeRecord({
        name, source: h.id, transport: inspected.transport, issues: inspected.issues,
      }));
    }
  }

  const servers = sortServers(records);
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
  const scan = (obj) => {
    if (!isPlainObject(obj)) return;
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (typeof value !== 'string') continue;
      const re = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
      let m;
      while ((m = re.exec(value)) !== null) names.add(m[1]);
    }
  };
  scan(server.env);
  scan(server.headers);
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

function cmdMcpDoctor({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const res = runMcpDoctor({ resolved });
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
  let issues = record.issues;
  let status = record.status;
  let liveResult = null;

  if (live && status !== 'failed') {
    const server = stripMcpDef(loaded.value).server;
    const ex = expandMcpEnv(server, safeEnv);
    const probe = await probeImpl(
      { ...ex.server, env: ex.server.env || {} },
      { env: safeEnv, timeoutMs }
    );
    if (probe && probe.ok === true) {
      liveResult = { ok: true, tools: Array.isArray(probe.tools) ? probe.tools : [] };
    } else {
      liveResult = { ok: false, tools: [] };
      const rawDetail = probe && probe.error ? probe.error : 'unknown';
      const detail = redactServerSecrets(rawDetail, ex.server);
      issues = sortIssues([
        ...issues,
        {
          severity: 'error',
          code: 'mcp.live-failed',
          message: t(lang, 'mcp.issue.mcp.live-failed', { detail }),
        },
      ]);
      status = deriveStatus(issues);
    }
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
  runMcpDoctor,
  cmdMcpList,
  cmdMcpDoctor,
  cmdMcpTest,
};
