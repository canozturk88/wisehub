'use strict';
// wisehub — yerel skill kullanım analizi (salt-okunur, çevrimdışı, sıfır bağımlılık).
// Gizlilik: oturum kayıtlarından YALNIZCA skill adı, kullanım/okuma sayısı, son kullanım zamanı ve
// hash'lenmiş oturum sayısı tutulur. Mesaj metni, prompt, araç argümanı, dosya yolu gibi değerler
// asla saklanmaz, yazdırılmaz veya loglanmaz. Her harness için ayrı ayrıştırıcı fonksiyon (claude var).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig } = require('./config.js');
const { t } = require('./messages.js');

const DAY_MS = 24 * 60 * 60 * 1000;
const USAGE_DEFAULTS = Object.freeze({
  sinceDays: 30,
  maxSinceDays: 3650,
  maxFileBytes: 50 * 1024 * 1024,
  mostUsedLimit: 10,
  unusedPreview: 20,
  harnesses: ['claude'],
});
const SKILL_NAME_MAX = 64;
const SESSION_HASH_LENGTH = 16;

// Sinyaller (yalnızca bu alanlar okunur):
const TOOL_SKILL = /^skill$/i;
const TOOL_SLASH_COMMAND = /^slashcommand$/i;
const TOOL_READ = /^read$/i;
// <command-name>/<skill></command-name> → yalnızca ad yakalanır; çevresindeki metin tutulmaz.
const COMMAND_NAME_RE = /<command-name>\s*\/?\s*([^<\s]+)\s*<\/command-name>/gi;
// .../(.claude|.agents|.codex)/skills/<name>/... (Read tool_use.file_path)
const SKILL_PATH_RE = /(?:^|[\\/])(?:\.claude|\.agents|\.codex)[\\/]skills[\\/]([^\\/]+)[\\/]/i;
const NAME_DISALLOWED = /[^a-z0-9._-]/g;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Skill adını normalleştirir: ilk token, baştaki / atılır, küçük harf, [a-z0-9._-] dışındakiler atılır, en fazla 64 karakter. */
function normalizeSkillName(raw) {
  if (typeof raw !== 'string') return null;
  const firstToken = raw.trim().split(/\s+/)[0] || '';
  const name = firstToken.replace(/^\/+/, '').toLowerCase().replace(NAME_DISALLOWED, '');
  return name ? name.slice(0, SKILL_NAME_MAX) : null;
}

/** Oturum kimliği yerine kısaltılmış SHA-256 (kimliğin kendisi hiç tutulmaz). */
function hashSessionId(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, SESSION_HASH_LENGTH);
}

function recordTimeMs(rec, fallbackMs) {
  const parsed = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

function skillEntry(skills, name) {
  let entry = skills.get(name);
  if (!entry) {
    entry = { uses: 0, reads: 0, lastUsedAtMs: null, sessions: new Set() };
    skills.set(name, entry);
  }
  return entry;
}

function recordUse(skills, rawName, atMs, sessionHash) {
  const name = normalizeSkillName(rawName);
  if (!name) return;
  const entry = skillEntry(skills, name);
  entry.uses += 1;
  if (entry.lastUsedAtMs === null || atMs > entry.lastUsedAtMs) entry.lastUsedAtMs = atMs;
  entry.sessions.add(sessionHash);
}

function recordRead(skills, filePath) {
  if (typeof filePath !== 'string') return;
  const match = SKILL_PATH_RE.exec(filePath);
  if (!match) return;
  const name = normalizeSkillName(match[1]);
  if (!name) return;
  skillEntry(skills, name).reads += 1;
}

function scanCommandNames(skills, text, atMs, sessionHash) {
  COMMAND_NAME_RE.lastIndex = 0;
  let match;
  while ((match = COMMAND_NAME_RE.exec(text)) !== null) {
    recordUse(skills, match[1], atMs, sessionHash);
  }
}

/** Tek bir Claude Code kaydı; yalnızca type/timestamp/message.content[].{type,name,text}/input.{skill,command,file_path}. */
function processClaudeRecord(rec, ctx) {
  const msg = rec.message;
  if (!isPlainObject(msg)) return;
  const atMs = recordTimeMs(rec, ctx.fallbackMs);
  if (atMs < ctx.sinceMs) return; // pencere dışı kayıt yok sayılır
  const content = msg.content;
  if (rec.type === 'user') {
    if (typeof content === 'string') {
      scanCommandNames(ctx.skills, content, atMs, ctx.session);
    } else if (Array.isArray(content)) {
      for (const item of content) {
        if (isPlainObject(item) && item.type === 'text' && typeof item.text === 'string') {
          scanCommandNames(ctx.skills, item.text, atMs, ctx.session);
        }
      }
    }
    return;
  }
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (!isPlainObject(item) || item.type !== 'tool_use') continue;
    const toolName = typeof item.name === 'string' ? item.name : '';
    const input = isPlainObject(item.input) ? item.input : {};
    if (TOOL_SKILL.test(toolName)) {
      recordUse(ctx.skills, input.skill, atMs, ctx.session);
    } else if (TOOL_SLASH_COMMAND.test(toolName)) {
      recordUse(ctx.skills, input.command, atMs, ctx.session);
    } else if (TOOL_READ.test(toolName)) {
      recordRead(ctx.skills, input.file_path);
    }
  }
}

/** projects/ altındaki .jsonl dosyalarını toplar; symlink dizin izlenmez, symlink .jsonl atlanır sayılır. */
function walkSessionFiles(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      if (entry.name.endsWith('.jsonl')) out.skipped += 1;
      continue;
    }
    if (entry.isDirectory()) {
      walkSessionFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.files.push(full);
    }
  }
}

function parseSinceDays(value) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN);
  return Number.isInteger(n) && n >= 1 && n <= USAGE_DEFAULTS.maxSinceDays ? n : null;
}

function normalizeHarnesses(harnesses) {
  const raw = Array.isArray(harnesses)
    ? harnesses
    : (harnesses === undefined || harnesses === null ? [] : String(harnesses).split(','));
  const list = raw.map((h) => String(h).trim().toLowerCase()).filter(Boolean);
  const unique = [...new Set(list)];
  return unique.length ? unique : [...USAGE_DEFAULTS.harnesses];
}

/** Claude Code: <homeDir>/.claude/projects/<project-slug>/<session>.jsonl */
function collectClaudeUsage({ homeDir, sinceMs, maxFileBytes, skills }) {
  const stats = { found: false, files: 0, lines: 0, skippedLines: 0, skippedFiles: 0, bytes: 0 };
  const root = path.join(homeDir, '.claude', 'projects');
  let rootStat;
  try {
    rootStat = fs.lstatSync(root);
  } catch {
    return stats;
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return stats;
  stats.found = true;
  const walk = { files: [], skipped: 0 };
  walkSessionFiles(root, walk);
  stats.skippedFiles += walk.skipped;
  for (const file of walk.files) {
    let fileStat;
    try {
      fileStat = fs.lstatSync(file);
    } catch {
      stats.skippedFiles += 1;
      continue;
    }
    if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > maxFileBytes) {
      stats.skippedFiles += 1;
      continue;
    }
    if (fileStat.mtimeMs < sinceMs) continue; // pencereden önce değişen dosya yok sayılır
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      stats.skippedFiles += 1;
      continue;
    }
    stats.files += 1;
    stats.bytes += fileStat.size;
    const ctx = {
      skills,
      sinceMs,
      fallbackMs: fileStat.mtimeMs,
      session: hashSessionId(path.basename(file, '.jsonl')),
    };
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      stats.lines += 1;
      let rec;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        stats.skippedLines += 1;
        continue;
      }
      if (!isPlainObject(rec)) {
        stats.skippedLines += 1;
        continue;
      }
      processClaudeRecord(rec, ctx);
    }
  }
  return stats;
}

const HARNESS_PARSERS = Object.freeze({ claude: collectClaudeUsage });

/**
 * Yerel oturum kayıtlarından skill kullanımını toplar (senkron, çevrimdışı, salt-okunur).
 * @returns {{ ok: boolean, generatedAt: string, sinceDays: number, since: string, harnesses: Object, skills: Object, totals: { uses: number, skillsUsed: number } }}
 */
function collectSkillUsage({ homeDir, sinceDays = USAGE_DEFAULTS.sinceDays, harnesses = USAGE_DEFAULTS.harnesses, now = new Date(), maxFileBytes = USAGE_DEFAULTS.maxFileBytes } = {}) {
  const home = typeof homeDir === 'string' && homeDir ? homeDir : os.homedir();
  const days = Number(sinceDays);
  const validDays = Number.isFinite(days) && days > 0 ? days : USAGE_DEFAULTS.sinceDays;
  const nowMs = now instanceof Date && Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
  const sinceMs = nowMs - validDays * DAY_MS;
  const skills = new Map();
  const result = {
    ok: true,
    generatedAt: new Date(nowMs).toISOString(),
    sinceDays: validDays,
    since: new Date(sinceMs).toISOString(),
    harnesses: {},
    skills: {},
    totals: { uses: 0, skillsUsed: 0 },
  };
  for (const id of normalizeHarnesses(harnesses)) {
    const parser = Object.prototype.hasOwnProperty.call(HARNESS_PARSERS, id) ? HARNESS_PARSERS[id] : null;
    if (!parser) {
      result.harnesses[id] = { supported: false, reason: 'unsupported-harness' };
      continue;
    }
    result.harnesses[id] = parser({ homeDir: home, sinceMs, maxFileBytes, skills });
  }
  let uses = 0;
  let skillsUsed = 0;
  for (const name of [...skills.keys()].sort(compareStrings)) {
    const entry = skills.get(name);
    result.skills[name] = {
      uses: entry.uses,
      reads: entry.reads,
      lastUsedAt: entry.lastUsedAtMs === null ? null : new Date(entry.lastUsedAtMs).toISOString(),
      sessions: entry.sessions.size,
    };
    uses += entry.uses;
    if (entry.uses > 0) skillsUsed += 1;
  }
  result.totals = { uses, skillsUsed };
  return result;
}

/** Hub'daki skill klasörleri: yalnızca normal dizinler (symlink değil), gizli olmayan, adına göre sıralı. */
function listHubSkillDirs(skillsDir) {
  if (typeof skillsDir !== 'string' || !skillsDir) return [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort(compareStrings);
}

function usageStatus(entry, sinceMs) {
  const hasSignal = entry.uses > 0 || entry.reads > 0 || !!entry.lastUsedAt;
  if (!hasSignal) return 'never-seen';
  if (entry.lastUsedAt && Number.isFinite(sinceMs) && Date.parse(entry.lastUsedAt) < sinceMs) return 'unused-in-window';
  return 'used';
}

/** Hub skill'lerini kullanım verisiyle karşılaştırır. status: 'used' | 'unused-in-window' | 'never-seen'. */
function compareUsageWithHub({ resolved, usage } = {}) {
  const skillsDir = resolved && resolved.paths && resolved.paths.skillsDir;
  const usageSkills = (usage && isPlainObject(usage.skills)) ? usage.skills : {};
  const sinceMs = usage && typeof usage.since === 'string' ? Date.parse(usage.since) : NaN;
  const rows = listHubSkillDirs(skillsDir).map((dirName) => {
    const key = normalizeSkillName(dirName) || dirName;
    const entry = isPlainObject(usageSkills[key]) ? usageSkills[key] : {};
    const uses = Number.isInteger(entry.uses) && entry.uses > 0 ? entry.uses : 0;
    const reads = Number.isInteger(entry.reads) && entry.reads > 0 ? entry.reads : 0;
    const lastUsedAt = typeof entry.lastUsedAt === 'string' ? entry.lastUsedAt : null;
    return { name: dirName, uses, reads, lastUsedAt, status: usageStatus({ uses, reads, lastUsedAt }, sinceMs) };
  });
  const mostUsed = rows
    .filter((row) => row.uses > 0)
    .sort((a, b) => (b.uses - a.uses) || compareStrings(a.name, b.name))
    .slice(0, USAGE_DEFAULTS.mostUsedLimit);
  const unused = rows.filter((row) => row.status !== 'used').map((row) => row.name).sort(compareStrings);
  const summary = {
    total: rows.length,
    used: rows.filter((row) => row.status === 'used').length,
    unusedInWindow: rows.filter((row) => row.status === 'unused-in-window').length,
    neverSeen: rows.filter((row) => row.status === 'never-seen').length,
    unused: unused.length,
  };
  return { ok: true, skills: rows, mostUsed, unused, summary };
}

function printHumanReport({ usage, compare, lang, log }) {
  log(t(lang, 'usage.header', { days: usage.sinceDays, since: usage.since.slice(0, 10) }));
  for (const [id, info] of Object.entries(usage.harnesses)) {
    if (!info || info.supported === false) {
      log(t(lang, 'usage.unsupportedHarness', { harness: id }));
    } else if (!info.found) {
      log(t(lang, 'usage.noSessions', { harness: id }));
    } else {
      log(t(lang, 'usage.scanLine', {
        harness: id,
        files: info.files,
        lines: info.lines,
        skippedLines: info.skippedLines,
        skippedFiles: info.skippedFiles,
      }));
    }
  }
  if (compare.mostUsed.length > 0) {
    log(t(lang, 'usage.mostUsedHeader'));
    for (const row of compare.mostUsed) {
      log(t(lang, 'usage.mostUsedRow', { name: row.name, uses: row.uses, lastUsedAt: row.lastUsedAt }));
    }
  } else {
    log(t(lang, 'usage.noUsage'));
  }
  log(t(lang, 'usage.unusedHeader', {
    unused: compare.summary.unused,
    total: compare.summary.total,
    neverSeen: compare.summary.neverSeen,
  }));
  if (compare.unused.length > 0) {
    const shown = compare.unused.slice(0, USAGE_DEFAULTS.unusedPreview);
    log(t(lang, 'usage.unusedNames', { names: shown.join(', ') }));
    if (compare.unused.length > shown.length) {
      log(t(lang, 'usage.unusedMore', { count: compare.unused.length - shown.length }));
    }
  }
  log(t(lang, 'usage.privacy'));
}

/**
 * `wisehub usage [--since <days>] [--harness <id>] [--json]`.
 * Çıkış: 0 tamam, 2 kullanım hatası (geçersiz --since), 1 beklenmeyen hata.
 */
function cmdUsage({ resolved = resolveConfig(), sinceDays = USAGE_DEFAULTS.sinceDays, harnesses = USAGE_DEFAULTS.harnesses, json = false, log = console.log, err = console.error, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const days = parseSinceDays(sinceDays);
  if (days === null) {
    err(t(lang, 'usage.invalidSince', { value: String(sinceDays), min: 1, max: USAGE_DEFAULTS.maxSinceDays }));
    return 2;
  }
  try {
    const homeDir = (resolved && resolved.paths && resolved.paths.home) || os.homedir();
    const usage = collectSkillUsage({ homeDir, sinceDays: days, harnesses: normalizeHarnesses(harnesses), now });
    const compare = compareUsageWithHub({ resolved, usage });
    if (json) {
      log(JSON.stringify({
        ok: true,
        generatedAt: usage.generatedAt,
        sinceDays: usage.sinceDays,
        since: usage.since,
        harnesses: usage.harnesses,
        skills: compare.skills,
        mostUsed: compare.mostUsed,
        unused: compare.unused,
        summary: compare.summary,
      }, null, 2));
      return 0;
    }
    printHumanReport({ usage, compare, lang, log });
    return 0;
  } catch (e) {
    err(t(lang, 'usage.error', { message: e && e.message ? e.message : String(e) }));
    return 1;
  }
}

module.exports = {
  USAGE_DEFAULTS,
  normalizeSkillName,
  parseSinceDays,
  collectSkillUsage,
  compareUsageWithHub,
  cmdUsage,
};
