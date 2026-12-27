'use strict';
// wisehub — doctor motoru: statik hub sağlık denetimi (frontmatter + kontroller + skor).
// Salt-okunur, çevrimdışı; sıfır bağımlılık, Node >= 22. Hiçbir dosya yazmaz, ağa çıkmaz.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveHarnesses } = require('./harnesses.js');
const { parseAgentMarkdown } = require('./agents.js');
const { stripMcpDef } = require('./mcp.js');
const { readSetupFile } = require('./setups.js');
const { collectHookDefinitions } = require('./hooks.js');
const { t } = require('./messages.js');

const KEY_RE = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/;
const BLOCK_SCALAR_RE = /^[>|][+-]?$/;
const CODE_PREFIXES = ['./', 'references/', 'scripts/', 'assets/', 'templates/'];
const SKIP_TARGET_CHARS = /[*?{}$<>]/;
const SEVERITY_RANK = { error: 0, warn: 1, info: 2 };
// Kırık referans uyarıları skill başına en fazla bu kadar "warn" olarak SAYILIR (skor -3'er).
// Fazlası aynı kodla "info" olarak raporlanır (info'lar zaten en fazla 5 puan düşürür); böylece
// tek bir dağınık skill tüm hub skorunu ve CI kapısını kendi başına aşağı çekemez.
const BROKEN_REFERENCE_WARN_CAP = 3;
// Agent Skills spec lint'i (doctor --spec): izin verilen üst düzey frontmatter alanları ve limitler.
const SPEC_ALLOWED_FIELDS = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'];
const SPEC_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SPEC_NAME_MAX = 64;
const SPEC_DESCRIPTION_MAX = 1024;
const SPEC_COMPATIBILITY_MAX = 500;

function failFrontmatter(error) {
  return { ok: false, fields: {}, keys: [], extras: {}, body: '', error };
}

// Tek satır frontmatter değerinden YAML satır içi yorumunu ayıklar (`name: foo # yorum`).
// Tırnak içindeki '#' dokunulmaz; '#' yalnız boşlukla ayrıldığında yorum başlatır (`a #b` değerdir).
function stripInlineComment(raw) {
  const value = String(raw === undefined || raw === null ? '' : raw);
  const first = value[0];
  if (first === '"' || first === "'") {
    const close = value.indexOf(first, 1);
    if (close !== -1) {
      const rest = value.slice(close + 1);
      if (rest.trim() === '' || /^\s+#/.test(rest)) return value.slice(1, close);
    }
    return value;
  }
  return value.replace(/\s+#.*$/, '');
}

function stripQuotes(value) {
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value[value.length - 1] === first) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function leadingIndent(line) {
  const m = /^[ \t]*/.exec(line);
  return m ? m[0].length : 0;
}

// Blok skalar (>/|, isteğe bağlı -/+) gövdesini ortak girintiyi soyup birleştirir.
function renderBlockScalar(indicator, rawLines) {
  const lines = rawLines.slice();
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  let minIndent = Infinity;
  for (const line of lines) {
    if (line.trim() === '') continue;
    const indent = leadingIndent(line);
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent)) minIndent = 0;
  const stripped = lines.map((line) => (line.trim() === '' ? '' : line.slice(minIndent).replace(/[ \t]+$/, '')));
  if (indicator === '|') return stripped.join('\n').trim();
  // Folded: ardışık dolu satırlar boşlukla, boş satır paragraf sonu (\n) ile birleşir.
  let out = '';
  let pendingBreak = false;
  for (const line of stripped) {
    const part = line.trim();
    if (part === '') { pendingBreak = true; continue; }
    if (out === '') out = part;
    else if (pendingBreak) out += `\n${part}`;
    else out += ` ${part}`;
    pendingBreak = false;
  }
  return out.trim();
}

/**
 * Toleranslı SKILL.md frontmatter ayrıştırıcısı.
 * Sadece name ve description alanlarını döndürür; diğer anahtarlar yok sayılır.
 * @param {string} text
 * @returns {{ ok: boolean, fields: { name?: string, description?: string }, body: string, error?: string }}
 */
function parseSkillFrontmatter(text) {
  if (typeof text !== 'string') return failFrontmatter('SKILL.md content must be text');
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length === 0 || lines[0].replace(/[ \t]+$/, '') !== '---') {
    return failFrontmatter('Frontmatter must start with ---');
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].replace(/[ \t]+$/, '') === '---') { end = i; break; }
  }
  if (end === -1) return failFrontmatter('Frontmatter closing --- not found');

  const fields = {};
  // Eklenebilir alanlar: keys = üst düzey anahtarlar (sıralı), extras = name/description/version dışındakilerin ham değeri.
  // Spec lint (doctor --spec) bunları kullanır; mevcut çağıranlar yalnız fields.* okur.
  const keys = [];
  const extras = {};
  let i = 1;
  while (i < end) {
    const line = lines[i];
    if (line.trim() === '' || line.startsWith('#')) { i++; continue; }
    const match = KEY_RE.exec(line);
    if (!match) return failFrontmatter(`Invalid frontmatter line: ${JSON.stringify(line)}`);
    const key = match[1];
    const inline = match[2] === undefined ? '' : match[2];
    const follow = [];
    let j = i + 1;
    while (j < end) {
      const next = lines[j];
      if (next.trim() === '' || /^[ \t]/.test(next)) { follow.push(next); j++; continue; }
      break;
    }
    i = j;
    while (follow.length > 0 && follow[follow.length - 1].trim() === '') follow.pop();

    const inlineTrim = inline.trim();
    let value;
    if (BLOCK_SCALAR_RE.test(inlineTrim)) {
      value = renderBlockScalar(inlineTrim[0], follow);
    } else {
      const inlineValue = stripQuotes(stripInlineComment(inlineTrim)).trim();
      const nonBlank = follow.filter((l) => l.trim() !== '');
      const isList = nonBlank.length > 0 && /^-(?:[ \t]|$)/.test(nonBlank[0].trim());
      const parts = [];
      if (inlineValue !== '') parts.push(inlineValue);
      if (!isList) {
        for (const l of nonBlank) parts.push(stripInlineComment(l).trim());
      }
      value = parts.join(' ').trim();
    }
    if (key === 'name' || key === 'description' || key === 'version') fields[key] = value;
    else if (!Object.prototype.hasOwnProperty.call(extras, key)) extras[key] = value;
    if (!keys.includes(key)) keys.push(key);
  }

  const body = lines.slice(end + 1).join('\n');
  return { ok: true, fields, keys, extras, body };
}

function listEntries(dir) {
  if (typeof dir !== 'string' || !dir) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function byName(a, b) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Yalnız gerçek dizinler (Dirent symlink'te isDirectory() false → atlanır).
function listDirs(dir) {
  return listEntries(dir).filter((e) => e.isDirectory()).sort(byName);
}

// Yalnız uzantısı eşleşen regular dosyalar (symlink'ler atlanır).
function listFiles(dir, ext) {
  return listEntries(dir).filter((e) => e.isFile() && e.name.endsWith(ext)).sort(byName);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Üst klasör yolu metinde bağımsız bir klasör referansı olarak geçiyor mu?
// ("references/ok.md" içindeki "references" eşleşmez; "references/" ya da "`references`" eşleşir.)
function bodyReferencesFolder(body, folder) {
  const escaped = escapeRegExp(folder);
  const re = new RegExp(`(^|[^A-Za-z0-9._-])${escaped}(?:/(?![A-Za-z0-9._-])|(?![A-Za-z0-9._/-]))`);
  return re.test(body);
}

function isFileUsed(rel, body) {
  if (body.includes(rel)) return true;
  const parts = rel.split('/');
  for (let i = parts.length - 1; i >= 1; i--) {
    if (bodyReferencesFolder(body, parts.slice(0, i).join('/'))) return true;
  }
  return false;
}

// Skill dizinini recursive tarar: gizli ('.') öğeler ve symlink'ler atlanır; relative POSIX yollar döner.
function collectSkillFiles(dir, base = '', out = []) {
  for (const entry of listEntries(dir).slice().sort(byName)) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink()) continue;
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) collectSkillFiles(path.join(dir, entry.name), rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

// Doktor-yerel görünür dosya hash'i: gizli ('.') öğeler ve symlink'ler okunmaz;
// relative POSIX yol + içerik hash'lenir. sync.js dirHash davranışı değişmez.
function visibleFilesHash(dir) {
  const h = crypto.createHash('sha256');
  let failed = false;
  const walk = (d, base) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      failed = true;
      return;
    }
    entries.sort(byName);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const rel = base ? `${base}/${entry.name}` : entry.name;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
        if (failed) return;
      } else if (entry.isFile()) {
        try {
          h.update(rel);
          h.update('\0');
          h.update(fs.readFileSync(full));
          h.update('\0');
        } catch {
          failed = true;
          return;
        }
      }
    }
  };
  walk(dir, '');
  if (failed) return null;
  return h.digest('hex').slice(0, 12);
}

// Markdown link hedefini ayıklar: <...> sarmalını boşluklardan önce çözer, opsiyonel başlığı atar.
function parseMarkdownDestination(raw) {
  const inside = String(raw || '').trim();
  if (inside.startsWith('<')) {
    const end = inside.indexOf('>');
    if (end > 0) return inside.slice(1, end).trim();
  }
  const ws = inside.search(/\s/);
  return ws === -1 ? inside : inside.slice(0, ws);
}

// Çit uzunluğuna duyarlı fenced code ayıklayıcı: açılış çiti (>= 3 adet ` ya da ~) N karakter ise,
// kapanış aynı karakterden, en az N uzunluğunda ve ardından içerik taşımayan bir satır olmalıdır.
// Böylece ``` içindeki ```` kapanış sayılmaz. Çit satırları ve içerikleri boş satırla değiştirilir
// (satır sayısı korunur). Değerlendirme (eval) ve kırık-referans taraması yalnız bu "düz yazı" üzerinde çalışır.
function stripFencedCodeBlocks(text) {
  const lines = String(text || '').split(/\r?\n/);
  let fence = null;
  const out = lines.map((line) => {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence === null) {
      if (m) {
        fence = { char: m[1][0], length: m[1].length };
        return '';
      }
      return line;
    }
    const closes = !!m && m[1][0] === fence.char && m[1].length >= fence.length && m[2].trim() === '';
    if (closes) fence = null;
    return '';
  });
  return out.join('\n');
}

// Satır içi kodu (tek/çift backtick span'ı) boşlukla değiştirir; satır başına ayrı çalışır.
function stripInlineCode(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.replace(/(`+).*?\1/g, ' ')).join('\n');
}

// Düz yazı görünümü: fenced code blokları + satır içi kod ayıklanmış gövde.
function stripCode(text) {
  return stripInlineCode(stripFencedCodeBlocks(text));
}

// "](" konumundan başlayarak link hedefinin kapanış parantezinin indeksini bulur.
// İç içe parantezler sayılır ("foo(bar).md"); <...> hedefi ve isteğe bağlı başlık ("...", '...', (...)) desteklenir.
function findLinkDestinationEnd(text, start) {
  let i = start;
  if (text[i] === '<') {
    const gt = text.indexOf('>', i + 1);
    if (gt === -1) return -1;
    const rest = /^\s*(?:"[^"]*"|'[^']*'|\([^)]*\))?/.exec(text.slice(gt + 1));
    i = gt + 1 + (rest ? rest[0].length : 0);
    return text[i] === ')' ? i : -1;
  }
  let depth = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

// Referans tarzı link tanımlarını ([etiket]: yol) toplar; etiketler küçük harf/boşluk normalizasyonlu.
function collectReferenceDefinitions(source) {
  const defs = new Map();
  const defRe = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/gm;
  let match;
  while ((match = defRe.exec(source)) !== null) {
    const label = match[1].trim().replace(/\s+/g, ' ').toLowerCase();
    if (!defs.has(label)) defs.set(label, match[2]);
  }
  return defs;
}

// Agent Skills spec lint'i (doctor --spec): bulgular info şiddetinde issue olarak döndürülür.
// "name == klasör adı" kuralı zaten skill.name-mismatch (warn) tarafından raporlanır; burada yinelenmez.
function lintSkillSpec(dirName, parsed) {
  const out = [];
  const fields = (parsed && parsed.fields) || {};
  const fmName = typeof fields.name === 'string' ? fields.name.trim() : '';
  if (fmName) {
    if (fmName.length > SPEC_NAME_MAX) {
      out.push({ code: 'spec.name-length', params: { name: dirName, length: fmName.length, max: SPEC_NAME_MAX } });
    }
    if (/[^a-z0-9-]/.test(fmName)) {
      out.push({ code: 'spec.name-format', params: { name: dirName, value: fmName } });
    } else if (!SPEC_NAME_RE.test(fmName)) {
      out.push({ code: 'spec.name-hyphens', params: { name: dirName, value: fmName } });
    }
  }
  const description = typeof fields.description === 'string' ? fields.description.trim() : '';
  if (description.length > SPEC_DESCRIPTION_MAX) {
    out.push({ code: 'spec.description-length', params: { name: dirName, length: description.length, max: SPEC_DESCRIPTION_MAX } });
  }
  const compatibility = parsed && parsed.extras ? parsed.extras.compatibility : undefined;
  if (typeof compatibility === 'string' && compatibility.trim().length > SPEC_COMPATIBILITY_MAX) {
    out.push({ code: 'spec.compatibility-length', params: { name: dirName, length: compatibility.trim().length, max: SPEC_COMPATIBILITY_MAX } });
  }
  for (const key of (parsed && parsed.keys) || []) {
    if (SPEC_ALLOWED_FIELDS.includes(key)) continue;
    if (key === 'version') out.push({ code: 'spec.version-field', params: { name: dirName } });
    else out.push({ code: 'spec.unknown-field', params: { name: dirName, field: key } });
  }
  return out;
}

// SKILL.md gövdesindeki kırık relative link/görsel ve kod-yolu referanslarını döndürür.
function collectBrokenReferences(skillDir, body) {
  const broken = [];
  const seen = new Set();
  const source = stripFencedCodeBlocks(body);
  const consider = (rawTarget) => {
    let original = String(rawTarget || '').trim();
    if (original.length >= 2 && original.startsWith('<') && original.endsWith('>')) {
      original = original.slice(1, -1).trim();
    }
    let target = original;
    // Percent-kodlanmış hedefler (%20 → boşluk) dosya sistemi kontrolü için çözülür; mesajda orijinal hedef kalır.
    if (/%[0-9A-Fa-f]{2}/.test(target)) {
      try { target = decodeURIComponent(target); } catch { target = original; }
    }
    target = target.replace(/\\/g, '/').trim();
    if (target === '') return;
    // Harici/yerel olmayan şemalar ve www. kısaltması dosya sistemi kontrolüne girmez.
    if (/^(?:https?:|ftp:|file:|mailto:|#|www\.)/i.test(target)) return;
    // Dosya sistemi kontrolü için #fragment ve ?query atılır.
    const fsTarget = target.replace(/[?#].*$/, '');
    if (fsTarget === '') return;
    if (fsTarget.startsWith('/') || /^[A-Za-z]:\//.test(fsTarget)) return;
    if (SKIP_TARGET_CHARS.test(fsTarget)) return;
    if (/^(?:URL|PATH|FILE|LINK|HREF|PLACEHOLDER)$/i.test(fsTarget)) return;
    if (seen.has(fsTarget)) return;
    seen.add(fsTarget);
    const resolved = path.resolve(skillDir, fsTarget);
    const rel = path.relative(skillDir, resolved);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
    if (!fs.existsSync(resolved)) broken.push(original);
  };

  const linkRe = /!?\[[^\]]*\]\(/g;
  let match;
  while ((match = linkRe.exec(source)) !== null) {
    const start = match.index + match[0].length;
    const end = findLinkDestinationEnd(source, start);
    if (end === -1) continue;
    consider(parseMarkdownDestination(source.slice(start, end)));
    linkRe.lastIndex = end + 1;
  }

  // Referans tarzı: [metin][etiket] / [metin][] + [etiket]: yol
  const refDefs = collectReferenceDefinitions(source);
  if (refDefs.size > 0) {
    const refRe = /\[([^\]]+)\]\[([^\]]*)\]/g;
    while ((match = refRe.exec(source)) !== null) {
      const label = (match[2] || match[1]).trim().replace(/\s+/g, ' ').toLowerCase();
      if (refDefs.has(label)) consider(refDefs.get(label));
    }
  }

  const codeRe = /`([^`\n]+)`/g;
  while ((match = codeRe.exec(source)) !== null) {
    const token = match[1].trim();
    if (token.includes('...') || /[\\/]$/.test(token)) continue;
    if (!CODE_PREFIXES.some((prefix) => token.startsWith(prefix))) continue;
    const lineStart = source.lastIndexOf('\n', match.index - 1) + 1;
    const lineEnd = source.indexOf('\n', match.index);
    const line = source.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    if (/^\s*\|/.test(line)) continue;
    if (/(?:e\.g\.|for example|such as|\bexample\b|örnek|örneğin)/i.test(line)) continue;
    consider(token);
  }
  return broken;
}

function gradeFor(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

/**
 * Hub sağlığını statik olarak denetler.
 * Skor yalnız hub İÇERİĞİNE (skills/agents/mcp/hooks/setups) bağlı sorunlardan hesaplanır; makineye
 * bağlı bulgular (etkin harness yok / harness agent-mcp desteklemiyor) `machine` bölümüne ayrılır ve
 * puanlanmaz — böylece badge ve CI kapısı hub kalitesini ölçer, hangi makinede çalıştığımızı değil.
 * @param {{ resolved?: object, spec?: boolean }} [opts] — spec: Agent Skills spec lint'i info olarak ekler.
 * @returns {{ score: number, grade: string, summary: object, issues: object[], machine: { issues: object[], compatible: boolean } }}
 */
function runDoctor({ resolved = resolveConfig(), spec = false } = {}) {
  const config = (resolved && resolved.config) || {};
  const paths = (resolved && resolved.paths) || {};
  const lang = config.lang || 'en';
  const issues = [];
  const push = (severity, code, scope, name, params) => {
    issues.push({
      severity,
      code,
      scope,
      name: name === undefined ? null : name,
      message: t(lang, `doctor.issue.${code}`, params || {}),
    });
  };

  // --- Skills ---
  const skillDirs = listDirs(paths.skillsDir);
  const skillNames = new Set(skillDirs.map((e) => e.name));
  const duplicateCandidates = [];

  for (const entry of skillDirs) {
    const dirName = entry.name;
    const skillDir = path.join(paths.skillsDir, dirName);
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    let stat = null;
    try { stat = fs.lstatSync(skillMdPath); } catch { stat = null; }
    if (!stat) {
      push('error', 'skill.missing-skill-md', 'skill', dirName, { name: dirName });
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (!stat.isFile()) {
      push('error', 'skill.missing-skill-md', 'skill', dirName, { name: dirName });
      continue;
    }
    duplicateCandidates.push(dirName);

    let text = '';
    try {
      text = fs.readFileSync(skillMdPath, 'utf8');
    } catch (e) {
      push('error', 'skill.invalid-frontmatter', 'skill', dirName, {
        detail: e && e.message ? e.message : String(e),
      });
      continue;
    }

    const parsed = parseSkillFrontmatter(text);
    if (!parsed.ok) {
      push('error', 'skill.invalid-frontmatter', 'skill', dirName, {
        detail: parsed.error || 'invalid frontmatter',
      });
      continue;
    }

    const fields = parsed.fields || {};
    const body = parsed.body || '';
    const fmName = typeof fields.name === 'string' ? fields.name.trim() : '';
    if (!fmName) {
      push('error', 'skill.missing-name', 'skill', dirName, { name: dirName });
    } else if (fmName !== dirName) {
      push('warn', 'skill.name-mismatch', 'skill', dirName, { actual: fmName, expected: dirName });
    }
    const fmDescription = typeof fields.description === 'string' ? fields.description.trim() : '';
    if (!fmDescription) {
      push('error', 'skill.missing-description', 'skill', dirName, { name: dirName });
    }
    if (body.trim() === '') {
      push('warn', 'skill.empty-body', 'skill', dirName, { name: dirName });
    }

    // Skill başına en fazla BROKEN_REFERENCE_WARN_CAP kırık referans "warn" sayılır; fazlası info (bkz. sabit yorumu).
    collectBrokenReferences(skillDir, body).forEach((target, index) => {
      push(index < BROKEN_REFERENCE_WARN_CAP ? 'warn' : 'info', 'skill.broken-reference', 'skill', dirName, { target });
    });

    if (spec === true) {
      for (const finding of lintSkillSpec(dirName, parsed)) {
        push('info', finding.code, 'skill', dirName, finding.params);
      }
    }

    const files = collectSkillFiles(skillDir).filter((rel) => rel !== 'SKILL.md' && rel !== 'scenarios.json');
    for (const rel of files) {
      if (isFileUsed(rel, body)) continue;
      push('info', 'skill.unused-file', 'skill', dirName, { item: rel });
    }
  }

  // --- Duplicate skills (doctor-yerel görünür dosya hash'i) ---
  const hashGroups = new Map();
  for (const name of duplicateCandidates) {
    const skillDir = path.join(paths.skillsDir, name);
    let hash = null;
    try { hash = visibleFilesHash(skillDir); } catch { hash = null; }
    if (!hash) continue;
    if (!hashGroups.has(hash)) hashGroups.set(hash, []);
    hashGroups.get(hash).push(name);
  }
  for (const names of hashGroups.values()) {
    if (names.length < 2) continue;
    for (const name of names) {
      const others = names.filter((n) => n !== name);
      push('warn', 'skill.duplicate', 'skill', name, { other: others.join(', ') });
    }
  }

  // --- Agents ---
  const agentFiles = listFiles(paths.agentsDir, '.md');
  const agentNames = new Set();
  for (const entry of agentFiles) {
    const base = entry.name.slice(0, -'.md'.length);
    agentNames.add(base);
    let text = '';
    try {
      text = fs.readFileSync(path.join(paths.agentsDir, entry.name), 'utf8');
    } catch (e) {
      push('error', 'agent.invalid', 'agent', base, { detail: e && e.message ? e.message : String(e) });
      continue;
    }
    let parsed = null;
    try {
      parsed = parseAgentMarkdown(text);
    } catch (e) {
      push('error', 'agent.invalid', 'agent', base, { detail: e && e.message ? e.message : String(e) });
      continue;
    }
    if (parsed.name !== base) {
      push('warn', 'agent.name-mismatch', 'agent', base, { actual: parsed.name, expected: base });
    }
  }

  // --- MCP definitions ---
  const mcpFiles = listFiles(paths.mcpDir, '.json');
  const mcpNames = new Set();
  for (const entry of mcpFiles) {
    const base = entry.name.slice(0, -'.json'.length);
    mcpNames.add(base);
    const read = loadJsonFile(path.join(paths.mcpDir, entry.name));
    if (read.error) {
      push('error', 'mcp.invalid', 'mcp', base, { detail: read.error });
      continue;
    }
    if (!read.exists) {
      push('error', 'mcp.invalid', 'mcp', base, { detail: 'file not found' });
      continue;
    }
    try {
      stripMcpDef(read.value);
    } catch (e) {
      push('error', 'mcp.invalid', 'mcp', base, { detail: e && e.message ? e.message : String(e) });
    }
  }

  // --- Hook definitions ---
  for (const entry of collectHookDefinitions({ resolved })) {
    if (!entry.valid) {
      push('error', 'hook.invalid', 'hook', entry.name, { detail: entry.error });
      continue;
    }
    // Göreli komut yolu (./x.sh) başka çalışma dizininden çalıştırıldığında kırılır; hooks install --allow-relative gerektirir.
    if (entry.relativeCommand === true || (entry.hook && entry.hook.relativeCommand === true)) {
      push('warn', 'hook.relative-command', 'hook', entry.name, {});
    }
  }

  // --- Setups ---
  const setupFiles = listFiles(paths.setupsDir, '.json');
  for (const entry of setupFiles) {
    const base = entry.name.slice(0, -'.json'.length);
    const file = path.join(paths.setupsDir, entry.name);
    let setup = null;
    try {
      setup = readSetupFile(file, { expectedName: base });
    } catch (e) {
      push('error', 'setup.invalid', 'setup', base, { detail: e && e.message ? e.message : String(e) });
      continue;
    }
    const setupName = setup.name || base;
    for (const skill of setup.skills || []) {
      if (!skillNames.has(skill)) push('error', 'setup.missing-skill', 'setup', setupName, { item: skill });
    }
    for (const agent of setup.agents || []) {
      if (!agentNames.has(agent)) push('error', 'setup.missing-agent', 'setup', setupName, { item: agent });
    }
    for (const mcpServer of setup.mcp || []) {
      if (!mcpNames.has(mcpServer)) push('error', 'setup.missing-mcp', 'setup', setupName, { item: mcpServer });
    }
    if (!setup.description || setup.description.trim() === '') {
      push('warn', 'setup.missing-description', 'setup', setupName, {});
    }
    if (!setup.recommendedBy || String(setup.recommendedBy).trim() === '') {
      push('warn', 'setup.missing-recommended-by', 'setup', setupName, {});
    }
    if (!Array.isArray(setup.tags) || setup.tags.length === 0) {
      push('warn', 'setup.untagged', 'setup', setupName, {});
    }
  }

  // --- Hub / harness uyumu (makineye bağlı; hub skoru DIŞINDA, `machine` bölümünde) ---
  const harnessList = resolveHarnesses({
    config: resolved && resolved.config,
    paths: resolved && resolved.paths,
    homeDir: paths.home,
    legacy: !!(resolved && resolved.legacy),
  });
  const enabledHarnesses = (harnessList || []).filter((h) => h && h.enabled);
  const machineIssues = [];
  const pushMachine = (code, scope, params) => {
    machineIssues.push({
      severity: 'warn',
      code,
      scope,
      name: null,
      message: t(lang, `doctor.issue.${code}`, params || {}),
    });
  };
  if (enabledHarnesses.length === 0) {
    pushMachine('hub.no-harness-enabled', 'hub', {});
  }
  if (agentFiles.length > 0 && !enabledHarnesses.some((h) => typeof h.agentsDir === 'string' && h.agentsDir.length > 0)) {
    pushMachine('harness.agent-unsupported', 'harness', {});
  }
  if (mcpFiles.length > 0 && !enabledHarnesses.some((h) => h.mcp && (h.mcp.format === 'json' || h.mcp.format === 'toml'))) {
    pushMachine('harness.mcp-unsupported', 'harness', {});
  }

  issues.sort((a, b) =>
    (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    || compareStrings(a.scope, b.scope)
    || compareStrings(a.name || '', b.name || '')
    || compareStrings(a.code, b.code));
  machineIssues.sort((a, b) => compareStrings(a.scope, b.scope) || compareStrings(a.code, b.code));

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warn').length;
  const infos = issues.filter((i) => i.severity === 'info').length;
  const summary = {
    errors,
    warnings,
    infos,
    skills: skillDirs.length,
    agents: agentFiles.length,
    mcp: mcpFiles.length,
    setups: setupFiles.length,
  };
  const score = Math.max(0, 100 - 10 * errors - 3 * warnings - Math.min(infos, 5));
  return {
    score,
    grade: gradeFor(score),
    summary,
    issues,
    machine: { compatible: machineIssues.length === 0, issues: machineIssues },
  };
}

/**
 * Doctor komutu: insan-okur veya JSON sağlık raporu yazdırır; exit kodunu döndürür.
 * İnsan çıktısında makine uyumu ayrı bir blokta (puanlanmadığı belirtilerek) gösterilir.
 * --strict yalnız hub içeriği uyarılarında başarısız olur; makine bulguları exit kodunu etkilemez.
 * @param {{ resolved?: object, strict?: boolean, json?: boolean, log?: Function, spec?: boolean }} [opts]
 * @returns {number}
 */
function cmdDoctor({ resolved = resolveConfig(), strict = false, json = false, log = console.log, spec = false } = {}) {
  const res = runDoctor({ resolved, spec });
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const summary = res.summary;
  if (json === true) {
    log(JSON.stringify(res, null, 2));
  } else {
    const paths = (resolved && resolved.paths) || {};
    log(t(lang, 'doctor.header', {
      hub: paths.hubRoot || (resolved && resolved.config && resolved.config.hub && resolved.config.hub.root) || '-',
      skills: summary.skills,
      agents: summary.agents,
      mcp: summary.mcp,
      setups: summary.setups,
    }));
    if (res.issues.length === 0) {
      log(t(lang, 'doctor.noIssues'));
    } else {
      for (const issue of res.issues) {
        const icon = issue.severity === 'error' ? '✗' : issue.severity === 'warn' ? '⚠' : 'ℹ';
        log(t(lang, 'doctor.issueLine', {
          icon,
          code: issue.code,
          scope: issue.scope,
          name: issue.name || '-',
          message: issue.message,
        }));
      }
    }
    const machine = res.machine || { compatible: true, issues: [] };
    log(t(lang, 'doctor.machineHeader'));
    if (machine.compatible) {
      log(t(lang, 'doctor.machineOk'));
    } else {
      for (const issue of machine.issues) {
        log(t(lang, 'doctor.issueLine', {
          icon: '⚠',
          code: issue.code,
          scope: issue.scope,
          name: issue.name || '-',
          message: issue.message,
        }));
      }
    }
    log(t(lang, 'doctor.health', {
      score: res.score,
      grade: res.grade,
      errors: summary.errors,
      warnings: summary.warnings,
      infos: summary.infos,
    }));
  }
  return (summary.errors > 0 || (strict && summary.warnings > 0)) ? 1 : 0;
}

module.exports = {
  parseSkillFrontmatter,
  stripInlineComment,
  stripFencedCodeBlocks,
  stripInlineCode,
  stripCode,
  collectBrokenReferences,
  lintSkillSpec,
  BROKEN_REFERENCE_WARN_CAP,
  SPEC_ALLOWED_FIELDS,
  runDoctor,
  cmdDoctor,
};
