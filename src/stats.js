'use strict';
// wisehub — opt-in yerel kullanım/kurulum sayaçları (stats.jsonl).
// Ağ yok, PII yok: yalnız komut adı/alt komut adı/durum, kurulum sayıları ve zaman damgası. Varsayılan kapalıdır.
// Boyut sınırı dolunca kayıt durur ve okuyucular `capped: true` döner (dosya sıfırlanıncaya kadar).
const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./config.js');
const { t } = require('./messages.js');

const STATS_EVENT_VERSION = 1;
const MAX_STATS_BYTES = 512 * 1024;
const MAX_STATS_LINE_BYTES = 512;
const COMMAND_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
// "komut" veya "komut altkomut" (tek seviye); argüman/bayrak/PII asla yazılmaz.
const COMMAND_LABEL_RE = /^[a-z0-9][a-z0-9-]{0,29}(?: [a-z0-9][a-z0-9-]{0,29})?$/;
const CAPPED_MARKER = '"event":"capped"';
const CAPPED_LINE_BYTES = 64;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function toIsoDate(now) {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function isIsoDateString(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
}

function statsEnabled(resolved, env = process.env) {
  if (resolved && resolved.config && resolved.config.stats === true) return true;
  const value = env && typeof env === 'object' ? env.WISE_SKILL_HUB_STATS : undefined;
  return value === '1' || value === 'true';
}

function statsFilePath(resolved) {
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.statsFile === 'string' && paths.statsFile) return paths.statsFile;
  if (typeof paths.home === 'string' && paths.home) return path.join(paths.home, '.wise-skill-hub', 'stats.jsonl');
  return null;
}

function appendStatEntry({ resolved, entry, env = process.env, state = null } = {}) {
  if (!statsEnabled(resolved, env)) return false;
  const file = statsFilePath(resolved);
  if (!file) return false;
  let line;
  try {
    line = JSON.stringify(entry) + '\n';
  } catch {
    return false;
  }
  const lineBytes = Buffer.byteLength(line, 'utf8');
  if (lineBytes > MAX_STATS_LINE_BYTES) return false;
  const dir = path.dirname(file);
  const dirStat = lstatOrNull(dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) return false;
  if (!dirStat) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return false; }
  }
  const dirAfter = lstatOrNull(dir);
  if (!dirAfter || dirAfter.isSymbolicLink() || !dirAfter.isDirectory()) return false;
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) return false;
  if (st && st.size + lineBytes > MAX_STATS_BYTES) {
    // Sınır dolmuş: küçük bir `capped` işaret satırı sığıyorsa bir kez yazılır, sonra kayıt durur.
    if (st.size + CAPPED_LINE_BYTES <= MAX_STATS_BYTES && !hasCappedMarker(file, st)) {
      try {
        fs.appendFileSync(file, JSON.stringify({ ts: toIsoDate(new Date()), event: 'capped' }) + '\n', { encoding: 'utf8', mode: 0o600 });
      } catch { /* işaret yazılamazsa yalnız boyut kontrolü kalır */ }
    }
    if (state) state.capped = true;
    return false;
  }
  try {
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// İşaret satırı her zaman son satırdır: yalnız dosyanın son 128 baytına bakılır (tam okuma yok).
function hasCappedMarker(file, st) {
  try {
    const len = Math.min(128, st.size);
    if (len <= 0) return false;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, len, st.size - len);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString('utf8').includes(CAPPED_MARKER);
  } catch {
    return false;
  }
}

function normalizeCommand(command) {
  return typeof command === 'string' && COMMAND_RE.test(command) ? command : 'unknown';
}

// "registry" + "queue" → "registry queue"; yalnız komut → komut; geçersiz → unknown. Argüman yazılmaz.
function normalizeCommandLabel(command, subcommand = null) {
  const cmd = typeof command === 'string' ? command.trim().toLowerCase() : '';
  const sub = typeof subcommand === 'string' ? subcommand.trim().toLowerCase() : null;
  if (!sub && COMMAND_LABEL_RE.test(cmd)) return cmd;
  if (COMMAND_RE.test(cmd) && sub && COMMAND_RE.test(sub)) return `${cmd} ${sub}`;
  if (COMMAND_RE.test(cmd)) return cmd;
  return 'unknown';
}

function recordUse({ resolved, command, subcommand = null, status = 'ok', now = new Date(), env = process.env, state = null } = {}) {
  return appendStatEntry({
    resolved,
    env,
    state,
    entry: {
      ts: toIsoDate(now),
      event: 'use',
      command: normalizeCommandLabel(command, subcommand),
      status: status === 'error' ? 'error' : 'ok',
    },
  });
}

function recordInstall({ resolved, installed = 0, failed = 0, kind = 'setup', now = new Date(), env = process.env, state = null } = {}) {
  const installedCount = Number.isFinite(installed) && installed > 0 ? Math.floor(installed) : 0;
  const failedCount = Number.isFinite(failed) && failed > 0 ? Math.floor(failed) : 0;
  return appendStatEntry({
    resolved,
    env,
    state,
    entry: {
      ts: toIsoDate(now),
      event: 'install',
      kind: normalizeCommand(kind),
      installed: installedCount,
      failed: failedCount,
    },
  });
}

function readStats({ resolved } = {}) {
  const file = statsFilePath(resolved);
  if (!file) return { ok: true, status: 'missing', error: null, entries: [], capped: false };
  const st = lstatOrNull(file);
  if (!st) return { ok: true, status: 'missing', error: null, entries: [], capped: false };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, status: 'unsafe', error: 'unsafe-file', entries: [], capped: false };
  if (st.size > MAX_STATS_BYTES) return { ok: false, status: 'invalid', error: 'too-large', entries: [], capped: false };
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return { ok: false, status: 'invalid', error: 'unreadable', entries: [], capped: false };
  }
  if (buf.length > MAX_STATS_BYTES) return { ok: false, status: 'invalid', error: 'too-large', entries: [], capped: false };
  const entries = [];
  let capped = false;
  for (const line of buf.toString('utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    if (parsed.event === 'capped') {
      capped = true;
      continue;
    }
    entries.push(parsed);
  }
  // İşaret satırı sığmadıysa: dosya sınırına dayanmışsa kayıt durmuştur.
  if (!capped && st.size >= MAX_STATS_BYTES - MAX_STATS_LINE_BYTES) capped = true;
  return { ok: true, status: 'ok', error: null, entries, capped };
}

function laterIso(current, candidate) {
  if (!isIsoDateString(candidate)) return current;
  if (!current || candidate > current) return candidate;
  return current;
}

function aggregateStats(entries, { enabled = false, capped = false } = {}) {
  let uses = 0;
  let errors = 0;
  let installs = 0;
  let installFailures = 0;
  let installEvents = 0;
  let lastUsedAt = null;
  let lastInstallAt = null;
  let lastErrorAt = null;
  const byCommand = {};
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.event === 'use') {
      uses += 1;
      const cmd = typeof entry.command === 'string' && COMMAND_LABEL_RE.test(entry.command) ? entry.command : 'unknown';
      byCommand[cmd] = (byCommand[cmd] || 0) + 1;
      lastUsedAt = laterIso(lastUsedAt, entry.ts);
      if (entry.status === 'error') {
        errors += 1;
        lastErrorAt = laterIso(lastErrorAt, entry.ts);
      }
    } else if (entry.event === 'install') {
      installEvents += 1;
      installs += Number.isFinite(entry.installed) && entry.installed > 0 ? Math.floor(entry.installed) : 0;
      installFailures += Number.isFinite(entry.failed) && entry.failed > 0 ? Math.floor(entry.failed) : 0;
      lastInstallAt = laterIso(lastInstallAt, entry.ts);
    }
  }
  const sortedByCommand = {};
  for (const key of Object.keys(byCommand).sort()) sortedByCommand[key] = byCommand[key];
  return {
    version: STATS_EVENT_VERSION,
    enabled: !!enabled,
    capped: !!capped,
    events: Array.isArray(entries) ? entries.length : 0,
    uses,
    errors,
    installs,
    installFailures,
    installEvents,
    lastUsedAt,
    lastInstallAt,
    lastErrorAt,
    byCommand: sortedByCommand,
  };
}

function cmdRegistryStats({ resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error, env = process.env } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const enabled = statsEnabled(resolved, env);
  const read = readStats({ resolved });
  if (!read.ok) {
    errorLog(t(lang, 'registry.stats.failed', { error: read.error || read.status }));
    return 1;
  }
  const stats = aggregateStats(read.entries, { enabled, capped: read.capped });
  if (json) {
    log(JSON.stringify({ file: 'stats.jsonl', status: read.status, ...stats }, null, 2));
    return 0;
  }
  log(t(lang, 'registry.stats.header', { file: 'stats.jsonl', enabled: enabled ? 'true' : 'false' }));
  if (!enabled) {
    log(t(lang, 'registry.stats.disabled'));
    return 0;
  }
  if (read.capped) log(t(lang, 'registry.stats.capped'));
  log(t(lang, 'registry.stats.uses', { value: stats.uses }));
  log(t(lang, 'registry.stats.errors', { value: stats.errors }));
  log(t(lang, 'registry.stats.installs', { value: stats.installs, failed: stats.installFailures }));
  log(t(lang, 'registry.stats.lastUsed', { value: stats.lastUsedAt || '-' }));
  log(t(lang, 'registry.stats.lastInstall', { value: stats.lastInstallAt || '-' }));
  return 0;
}

module.exports = {
  STATS_EVENT_VERSION,
  MAX_STATS_BYTES,
  statsEnabled,
  statsFilePath,
  recordUse,
  recordInstall,
  readStats,
  aggregateStats,
  normalizeCommandLabel,
  cmdRegistryStats,
};
