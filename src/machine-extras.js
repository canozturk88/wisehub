'use strict';
// wisehub — machine extras (1.21 entegrasyonu): machine compare / sync / pull'un paylaştığı iki güvenlik özelliği.
//   a) Eksik yerel env: MCP tanımlarındaki (hub mcp/ + repo mcp/) ${VAR} adlarından bu makinede ayarlı olmayanlar
//      (yalnız ad; değer asla okunmaz/yazılmaz — src/mcp.js expandMcpEnv kullanılır).
//   b) Gelen içerik için güvenlik kapısı: repodan kurulacak/güncellenecek skill'ler src/security.js scanSecurity ile
//      taranır (resolved yolu repo dizinine işaret eder); high bulgusu --allow-insecure yoksa o skill'i engeller,
//      medium/low bulgular uyarı olarak listelenir.
// Sıfır bağımlılık, Node >= 22. Hiçbir şey yazmaz; ağ yok. machine.js'ye bağımlı değildir (döngüsüz require).

const fs = require('fs');
const path = require('path');
const security = require('./security.js');
const { expandMcpEnv } = require('./mcp.js');

const MAX_DEFINITION_BYTES = 1024 * 1024;

// --- küçük yardımcılar ---

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isRealDir(p) {
  try {
    const st = fs.lstatSync(p);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

function uniqueStrings(values) {
  return [...new Set(values.filter((v) => typeof v === 'string' && v))];
}

// --- a) eksik yerel env ---

/** <dir>/mcp/*.json → [{ name, server }] (symlink/dizin/geçersiz JSON atlanır; ada göre sıralı). Dosya = sunucu tanımı. */
function listMcpDefinitions(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || !entry.name.endsWith('.json')) continue;
    if (!entry.isFile()) continue; // symlink/klasör → Dirent.isFile() false
    const file = path.join(dir, entry.name);
    try {
      const st = fs.lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_DEFINITION_BYTES) continue;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (!isPlainObject(raw)) continue;
      out.push({ name: entry.name.replace(/\.json$/, ''), server: raw });
    } catch {
      // geçersiz/okunamayan tanım: atla (değer asla yüzeye çıkmaz)
    }
  }
  return out.sort((a, b) => compareStrings(a.name, b.name));
}

/**
 * Hub mcp/ (+ isteğe bağlı repo mcp/) tanımlarındaki ${VAR} adlarından `env`'de ayarlı olmayanlar.
 * @param {{ resolved: object, repoDir?: string|null, env?: object }} opts
 * @returns {{ names: string[], sources: Record<string, string[]> }} names sıralı; sources[VAR] = tanımı referanslayan sunucu adları
 */
function collectMissingEnv({ resolved, repoDir = null, env = process.env } = {}) {
  const paths = (resolved && resolved.paths) || {};
  const dirs = [];
  if (typeof paths.mcpDir === 'string' && paths.mcpDir) dirs.push(paths.mcpDir);
  if (typeof repoDir === 'string' && repoDir && !samePath(repoDir, paths.hubRoot)) dirs.push(path.join(repoDir, 'mcp'));
  const byName = new Map();
  for (const dir of dirs) {
    for (const def of listMcpDefinitions(dir)) {
      let missing;
      try {
        missing = expandMcpEnv(def.server, env).missing;
      } catch {
        continue;
      }
      for (const name of Array.isArray(missing) ? missing : []) {
        if (!byName.has(name)) byName.set(name, new Set());
        byName.get(name).add(def.name);
      }
    }
  }
  const names = [...byName.keys()].sort(compareStrings);
  const sources = {};
  for (const name of names) sources[name] = [...byName.get(name)].sort(compareStrings);
  return { names, sources };
}

// --- b) güvenlik kapısı ---

/** scanSecurity için resolved kopyası: tüm hub yolları repo dizinine işaret eder (config aynen kalır). */
function resolvedForRepo(resolved, repoDir) {
  const paths = (resolved && resolved.paths) || {};
  const at = (rel) => path.join(repoDir, rel);
  return {
    ...resolved,
    paths: {
      ...paths,
      hubRoot: repoDir,
      skillsDir: at('skills'),
      agentsDir: at('agents'),
      mcpDir: at('mcp'),
      hooksDir: at('hooks'),
      setupsDir: at('setups'),
      profilesDir: at('profiles'),
      hubConfigFile: at('hub.json'),
      // Kabul edilmiş bulgular (acceptedFindings) repodaki catalog.json'dan okunur: kabul hub'la birlikte taşınır.
      catalogFile: at('catalog.json'),
    },
  };
}

/**
 * Repo dizinindeki `names` skill'lerini statik tarar. Tek tarama; bulgular skills/<name>/… önekine göre filtrelenir.
 * Katalogda kabul edilmiş bulgular `findings`/`summary` dışında tutulur ve `accepted` altında sayılır.
 * @param {{ resolved: object, sourceDir: string|null, names: string[], scanImpl?: Function }} opts
 * @returns {{ scanned: number, findings: Record<string, Array<object>>, summary: { high: number, medium: number, low: number }, accepted: Record<string, Array<object>> }}
 */
function scanIncomingSkills({ resolved, sourceDir, names, scanImpl = security.scanSecurity } = {}) {
  const result = { scanned: 0, findings: {}, summary: { high: 0, medium: 0, low: 0 }, accepted: {} };
  const wanted = new Set(uniqueStrings(Array.isArray(names) ? names : []));
  if (!wanted.size || typeof sourceDir !== 'string' || !sourceDir) return result;
  for (const name of wanted) {
    if (isRealDir(path.join(sourceDir, 'skills', name))) result.scanned += 1;
  }
  let report;
  try {
    report = scanImpl({ resolved: resolvedForRepo(resolved, sourceDir) });
  } catch {
    return result;
  }
  const skillOf = (f) => {
    const rel = String((f && f.file) || '').replace(/\\/g, '/');
    const m = /^skills\/([^/]+)\//.exec(rel);
    return m && wanted.has(m[1]) ? { name: m[1], rel } : null;
  };
  for (const f of (report && Array.isArray(report.findings) ? report.findings : [])) {
    const hit = skillOf(f);
    if (!hit) continue;
    if (!result.findings[hit.name]) result.findings[hit.name] = [];
    result.findings[hit.name].push({ severity: f.severity, code: f.code, file: hit.rel, line: f.line, message: f.message });
    if (Object.prototype.hasOwnProperty.call(result.summary, f.severity)) result.summary[f.severity] += 1;
  }
  for (const f of (report && Array.isArray(report.accepted) ? report.accepted : [])) {
    const hit = skillOf(f);
    if (!hit) continue;
    if (!result.accepted[hit.name]) result.accepted[hit.name] = [];
    result.accepted[hit.name].push({ severity: f.severity, code: f.code, file: hit.rel, line: f.line, message: f.message });
  }
  return result;
}

function gateEntry(name, findings) {
  return {
    name,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
    findings,
  };
}

/**
 * Gelen skill'ler için kapı: high bulgusu içerenler --allow-insecure yoksa `blocked`; diğer tüm bulgular `warnings`.
 * catalog.json'da kabul edilmiş bulgular (acceptedFindings) kapıyı durdurmaz; `accepted` altında raporlanır.
 * @returns {{ scanned: number, blocked: Array<object>, warnings: Array<object>, accepted: Array<{ name: string, count: number }> }}
 */
function securityGate({ resolved, sourceDir, names, allowInsecure = false, scanImpl } = {}) {
  const scan = scanIncomingSkills({ resolved, sourceDir, names, scanImpl });
  const blocked = [];
  const warnings = [];
  for (const name of uniqueStrings(Array.isArray(names) ? names : [])) {
    const findings = scan.findings[name];
    if (!findings || !findings.length) continue;
    const entry = gateEntry(name, findings);
    if (entry.high && !allowInsecure) blocked.push(entry);
    else warnings.push(entry);
  }
  const accepted = [];
  for (const name of Object.keys(scan.accepted).sort(compareStrings)) {
    accepted.push({ name, count: scan.accepted[name].length });
  }
  return { scanned: scan.scanned, blocked, warnings, accepted };
}

/**
 * Karşılaştırma planı için iki ek: repodan gelen skill'ler (install + available, update, isteğe bağlı conflict) için
 * güvenlik kapısı + hub/repo MCP tanımlarındaki eksik env. Kaynak hub'ın kendisiyse (yerinde mod) gelen içerik yoktur.
 * @returns {{ incoming: string[], security: object, missingEnv: string[], missingEnvFrom: Record<string, string[]> }}
 */
function computeExtras({ resolved, plan, allowInsecure = false, includeConflicts = false, env = process.env, scanImpl } = {}) {
  const S = (plan && plan.skills) || {};
  const hubRoot = (resolved && resolved.paths && resolved.paths.hubRoot) || null;
  const fromRepo = !!plan && !samePath(plan.sourceDir, hubRoot);
  const incoming = [];
  const add = (s) => {
    if (s && typeof s.name === 'string' && s.name && !incoming.includes(s.name)) incoming.push(s.name);
  };
  for (const s of S.install || []) if (s.available) add(s);
  if (fromRepo) {
    for (const s of S.update || []) add(s);
    if (includeConflicts) for (const s of S.conflict || []) add(s);
  }
  const sourceDir = incoming.length ? plan.sourceDir : null;
  const security = securityGate({ resolved, sourceDir, names: incoming, allowInsecure, scanImpl });
  const envInfo = collectMissingEnv({ resolved, repoDir: fromRepo ? plan.sourceDir : null, env });
  return { incoming, security, missingEnv: envInfo.names, missingEnvFrom: envInfo.sources };
}

// --- sunum ---

function findingLine(T, f) {
  return T('machine.extras.finding', { severity: f.severity, code: f.code, file: f.file, line: f.line });
}

/** Güvenlik bölümünün satırları: engellenenler (BLOCKED), --allow-insecure ile alınan high'lar, medium/low uyarıları, bulgu detayları. */
function securityLines(ctx, sec) {
  const { T } = ctx;
  const lines = [];
  for (const b of (sec && sec.blocked) || []) {
    lines.push(T('machine.extras.blocked', { name: b.name, count: b.high }));
    for (const f of b.findings) lines.push(findingLine(T, f));
  }
  for (const w of (sec && sec.warnings) || []) {
    if (w.high) lines.push(T('machine.extras.allowedHigh', { name: w.name, count: w.high }));
    else lines.push(T('machine.extras.warnSkill', { name: w.name, count: w.findings.length, medium: w.medium, low: w.low }));
    for (const f of w.findings) lines.push(findingLine(T, f));
  }
  for (const a of (sec && sec.accepted) || []) {
    lines.push(T('machine.extras.accepted', { name: a.name, count: a.count }));
  }
  return lines;
}

/**
 * Ek bölümler: [{ title, lines, hint }] — yalnız dolu olanlar (excluded, security, missingEnv).
 * buildSections ile aynı şekil; insan çıktısı ve markdown aynı kaynaktan.
 */
function extrasSections(ctx, plan, { withSecurity = true } = {}) {
  const { T } = ctx;
  const sections = [];
  const excluded = (plan && Array.isArray(plan.excluded) ? plan.excluded : []).filter((e) => e && typeof e.name === 'string');
  if (excluded.length) {
    sections.push({
      title: T('machine.section.excluded', { count: excluded.length }),
      lines: excluded.map((e) => T('machine.extras.excludedLine', {
        name: e.name,
        sides: T(`machine.extras.side.${e.here && e.there ? 'both' : e.here ? 'here' : 'there'}`),
      })),
      hint: T('machine.extras.excludedHint'),
    });
  }
  if (withSecurity) {
    const sec = plan && plan.security;
    const lines = sec ? securityLines(ctx, sec) : [];
    if (lines.length) {
      sections.push({ title: T('machine.section.security', { count: sec.scanned }), lines, hint: T('machine.extras.securityHint') });
    }
  }
  const missing = (plan && Array.isArray(plan.missingEnv) ? plan.missingEnv : []).filter((n) => typeof n === 'string');
  if (missing.length) {
    const from = (plan && plan.missingEnvFrom) || {};
    sections.push({
      title: T('machine.section.missingEnv', { count: missing.length }),
      lines: missing.map((name) => T('machine.extras.missingEnvLine', { name, servers: (from[name] || []).join(', ') })),
      hint: T('machine.extras.missingEnvHint'),
    });
  }
  return sections;
}

module.exports = {
  collectMissingEnv,
  scanIncomingSkills,
  securityGate,
  computeExtras,
  securityLines,
  extrasSections,
};
