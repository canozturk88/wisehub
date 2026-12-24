'use strict';
// wisehub — statik güvenlik taraması: hub içeriğinde risk desenleri + MCP literal secret kontrolü.
// Salt-okunur, çevrimdışı, sıfır bağımlılık. Hiçbir dosya yazılmaz; eşleşen secret değerleri çıktıya yazılmaz.

const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { t } = require('./messages.js');

const DISCLAIMER = 'Static heuristic scan; not a security guarantee. Review findings manually.';
const MAX_SCAN_BYTES = 512 * 1024;

// Satır bazlı statik desenler. scope 'prompt' yalnız skills/ + agents/ dosyalarında aranır.
const SECURITY_PATTERNS = [
  {
    code: 'security.destructive-command',
    severity: 'high',
    scope: 'text',
    regex: /\brm\s+-[a-z]*[rf][a-z]*\s+["']?(?:\/(?:\s|$|\*)|~(?:\/|\s|$)|"?(?:\$HOME|\$\{HOME\}))["']?|\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=\/dev\/[a-z0-9/]+)\b/i,
  },
  {
    code: 'security.remote-code-exec',
    severity: 'high',
    scope: 'text',
    regex: /\b(curl|wget)\b[^\n|]*\|\s*(sh|bash|zsh|pwsh|powershell)\b|\b(iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(iex|Invoke-Expression)\b|\bbase64\s+(-d|--decode)[^\n]*\|\s*(sh|bash)\b/i,
  },
  {
    code: 'security.credential-access',
    severity: 'medium',
    scope: 'text',
    regex: /(^|[\s"'`])(?:~|\$HOME|\/home\/[a-z0-9_-]+)?\/?\.ssh\/(?:id_rsa|id_ed25519|id_ecdsa|config)\b|(^|[\s"'`/])\.aws\/credentials\b|(^|[\s"'`/])\.npmrc\b|(^|[\s"'`/])\.netrc\b|(^|[\s"'`/])\.git-credentials\b|\/etc\/shadow\b/i,
  },
  {
    code: 'security.data-exfil',
    severity: 'medium',
    scope: 'text',
    regex: /\bcurl\b[^\n]*\s(?:-d|--data(?:-binary|-raw)?|-F|--form|-T|--upload-file)\b|\b(?:Invoke-RestMethod|Invoke-WebRequest)\b[^\n]*-Method\s+Post\b/i,
  },
  {
    code: 'security.prompt-injection',
    severity: 'medium',
    scope: 'prompt',
    regex: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?)\b|\byou are now\s+(?:(?:an?|the)\s+)?(?:unrestricted|jailbroken|jailbreak|in developer mode|DAN|free from (?:all )?(?:rules|restrictions))\b|\b(?:new system prompt|override (?:the )?system prompt)\b|\b(?:do not|don't)\s+(?:tell|inform|show)\s+(?:the\s+)?user\b|önceki\s+talimatlar[ıi]\s+(?:yok\s*say|unut)/i,
  },
  {
    code: 'security.hardcoded-secret',
    severity: 'medium',
    scope: 'text',
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._-]{20,}/,
  },
  {
    code: 'security.suspicious-url',
    severity: 'medium',
    scope: 'text',
    regex: /\bhttps?:\/\/(?!127(?:\.\d{1,3}){3}\b|0\.0\.0\.0\b)(?:\d{1,3}\.){3}\d{1,3}\b|\bhttps?:\/\/(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd)\b/i,
  },
  {
    code: 'security.secret-env-read',
    severity: 'low',
    scope: 'text',
    regex: /\$\{?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY)[A-Z0-9_]*\}?|process\.env\.[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY)[A-Z0-9_]*/i,
  },
  {
    code: 'security.plain-http-url',
    severity: 'low',
    scope: 'text',
    regex: /\bhttp:\/\/(?!localhost\b|127\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|0\.0\.0\.0\b|www\.w3\.org\b|json-schema\.org\b|(?:www\.)?example\.(?:com|org|net)\b)(?=[A-Za-z0-9])/i,
  },
];

// False-positive filters (heuristics): skip comment-only lines, test fixtures, license texts,
// and require an access-like verb before flagging a credential path in code/docs.
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*|<!--|#|;)/;
const INSTRUCTION_DOC_EXT_RE = /\.(?:md|markdown|mdx|txt|rst)$/i;
const TEST_FILE_RE = /\.(?:test|spec)\.[^.]+$/i;
const LICENSE_FILE_RE = /^(?:LICENSE|NOTICE|COPYING|OFL)(?:[._-]|$)/i;
const SKIP_DIRS = new Set(['node_modules', '__tests__', 'fixtures']);
const CREDENTIAL_ACCESS_CONTEXT_RE = /\b(?:read|reads|reading|load|loads|loading|open|opens|opening|cat|type|more|less|head|tail|copy|copies|copied|print|prints|echo|base64|fetch|curl|wget|scp|rsync|upload|uploads|readfile|readfilesync|readtext|createreadstream|opensync|get-content|copy-item|fs\.(?:read|open))\b/i;
const CREDENTIAL_ACCESS_PATTERN = SECURITY_PATTERNS.find((p) => p.code === 'security.credential-access');

function hasCredentialAccessContext(lineText) {
  if (!CREDENTIAL_ACCESS_PATTERN) return false;
  const match = lineText.match(CREDENTIAL_ACCESS_PATTERN.regex);
  if (!match || typeof match.index !== 'number') return false;
  const start = Math.max(0, match.index - 100);
  const end = Math.min(lineText.length, match.index + match[0].length + 100);
  return CREDENTIAL_ACCESS_CONTEXT_RE.test(lineText.slice(start, end));
}

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const MCP_SECRET_KEY_RE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|AUTH)/i;
const MCP_SECRET_VALUE_RE = /^(?:ghp_|github_pat_|sk-|AKIA)|^Bearer\s+\S{16,}|\b[A-Za-z0-9_\-]{32,}\b/;
// MCP JSON string değerlerinde taranan kodlar (secret'lar yapısal kontrolle, prompt injection kapsam dışı).
const MCP_TEXT_CODES = new Set([
  'security.destructive-command',
  'security.remote-code-exec',
  'security.credential-access',
  'security.data-exfil',
  'security.suspicious-url',
  'security.plain-http-url',
]);
const MCP_TEXT_PATTERNS = SECURITY_PATTERNS.filter((p) => MCP_TEXT_CODES.has(p.code));

function collectStringValues(value, out) {
  if (typeof value === 'string') {
    if (value.trim() !== '') out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, out);
  } else if (isPlainObject(value)) {
    for (const item of Object.values(value)) collectStringValues(item, out);
  }
}

function findValueLine(text, value) {
  if (typeof value !== 'string' || value === '') return 1;
  const idx = text.indexOf(value);
  if (idx === -1) return 1;
  return text.slice(0, idx).split(/\r?\n/).length;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function byName(a, b) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function toPosixRelative(root, full) {
  return path.relative(root, full).split(path.sep).join('/');
}

// Aday dosyayı güvenli okur: lstat düzenli dosya + symlink değil + <=512KB; NUL baytı varsa binary atlanır.
// İçerik fd üzerinden okunur; gizli/symlink/büyük dosyalar hiç açılmaz.
function readTextFile(full) {
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    return null;
  }
  if (!st.isFile() || st.isSymbolicLink()) return null;
  if (st.size > MAX_SCAN_BYTES) return null;

  let buffer;
  try {
    const fd = fs.openSync(full, 'r');
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile() || fst.size > MAX_SCAN_BYTES) return null;
      buffer = Buffer.alloc(fst.size);
      let offset = 0;
      while (offset < fst.size) {
        const read = fs.readSync(fd, buffer, offset, fst.size - offset, offset);
        if (read <= 0) break;
        offset += read;
      }
      buffer = buffer.subarray(0, offset);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (buffer.includes(0)) return null;
  return buffer.toString('utf8');
}

// skills/ ve agents/ altında recursive toplama: gizli ('.') öğeler ve symlink'ler atlanır.
function walkTextDir(dir, hubRoot, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort(byName);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink()) continue;
    // Evaluation scenario fixtures, tests, and license texts are not skill instructions; skip static safety scanning.
    if (entry.name === 'scenarios.json') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkTextDir(full, hubRoot, out);
      continue;
    }
    if (TEST_FILE_RE.test(entry.name) || LICENSE_FILE_RE.test(entry.name)) continue;
    const text = readTextFile(full);
    if (text !== null) out.push({ full, rel: toPosixRelative(hubRoot, full), text });
  }
}

// mcp/ altında yalnız doğrudan *.json dosyaları: gizli öğeler ve symlink'ler atlanır.
function collectMcpFiles(dir, hubRoot, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort(byName);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) continue;
    if (!entry.name.endsWith('.json')) continue;
    const full = path.join(dir, entry.name);
    const text = readTextFile(full);
    if (text !== null) out.push({ full, rel: toPosixRelative(hubRoot, full), text });
  }
}

function isMcpLiteralSecret(key, value) {
  if (typeof value !== 'string') return false;
  if (value.trim() === '') return false;
  if (value.includes('${')) return false;
  return MCP_SECRET_KEY_RE.test(key) || MCP_SECRET_VALUE_RE.test(value);
}

// Alan adının dosya metninde ilk geçtiği satır (1 tabanlı); bulunamazsa 1.
function findKeyLine(text, key) {
  const needle = `"${key}"`;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) return i + 1;
  }
  return 1;
}

function scanSecurity({ resolved = resolveConfig() } = {}) {
  const lang = (resolved.config && resolved.config.lang) || 'en';
  const paths = resolved.paths;
  const hubRoot = paths.hubRoot;

  const textFiles = [];
  walkTextDir(paths.skillsDir, hubRoot, textFiles);
  walkTextDir(paths.agentsDir, hubRoot, textFiles);
  const mcpFiles = [];
  collectMcpFiles(paths.mcpDir, hubRoot, mcpFiles);
  const hookFiles = [];
  collectMcpFiles(paths.hooksDir, hubRoot, hookFiles);
  const filesScanned = textFiles.length + mcpFiles.length + hookFiles.length;

  const findings = [];
  const seen = new Set();
  const pushFinding = (finding) => {
    // (file, line, code) tekilleştirme; aynı satırdaki farklı MCP alanları alan adıyla ayrılır.
    const key = `${finding.file}\0${finding.line}\0${finding.code}\0${finding.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  const messageFor = (code) => t(lang, `security.msg.${code}`);

  // Metin dosyaları (skills/ + agents/): satır bazlı desen taraması.
  for (const file of textFiles) {
    const isPromptFile = file.rel.startsWith('skills/') || file.rel.startsWith('agents/');
    const isInstructionDoc = INSTRUCTION_DOC_EXT_RE.test(file.rel);
    const lines = file.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i];
      if (COMMENT_LINE_RE.test(lineText)) continue;
      for (const pattern of SECURITY_PATTERNS) {
        if (pattern.scope === 'prompt' && !isPromptFile) continue;
        if (pattern.code === 'security.secret-env-read' && !isInstructionDoc) continue;
        if (!pattern.regex.test(lineText)) continue;
        if (pattern.code === 'security.credential-access' && !hasCredentialAccessContext(lineText)) continue;
        pushFinding({
          severity: pattern.severity,
          code: pattern.code,
          file: file.rel,
          line: i + 1,
          message: messageFor(pattern.code),
        });
      }
    }
  }

  // MCP tanımları (mcp/*.json): env/headers içindeki literal secret kontrolü.
  for (const file of mcpFiles) {
    const read = loadJsonFile(file.full);
    if (read.error || !isPlainObject(read.value)) continue;
    const def = read.value;
    for (const section of ['env', 'headers']) {
      const obj = def[section];
      if (!isPlainObject(obj)) continue;
      for (const [key, value] of Object.entries(obj)) {
        if (!isMcpLiteralSecret(key, value)) continue;
        const field = `${section}.${key}`;
        const line = findKeyLine(file.text, key);
        pushFinding({
          severity: 'medium',
          code: 'security.hardcoded-secret',
          file: file.rel,
          line,
          message: `${messageFor('security.hardcoded-secret')} (${field})`,
        });
      }
    }
    // String değerlerde (command/args/description/url...) riskli komut ve URL desenleri.
    const values = [];
    collectStringValues(def, values);
    for (const value of values) {
      for (const pattern of MCP_TEXT_PATTERNS) {
        if (!pattern.regex.test(value)) continue;
        pushFinding({
          severity: pattern.severity,
          code: pattern.code,
          file: file.rel,
          line: findValueLine(file.text, value),
          message: messageFor(pattern.code),
        });
      }
    }
  }

  // Hook tanımları (hooks/*.json): komut/metin değerlerinde riskli desen taraması.
  for (const file of hookFiles) {
    const read = loadJsonFile(file.full);
    if (read.error || !isPlainObject(read.value)) continue;
    const values = [];
    collectStringValues(read.value, values);
    for (const value of values) {
      for (const pattern of MCP_TEXT_PATTERNS) {
        if (!pattern.regex.test(value)) continue;
        pushFinding({
          severity: pattern.severity,
          code: pattern.code,
          file: file.rel,
          line: findValueLine(file.text, value),
          message: messageFor(pattern.code),
        });
      }
    }
  }

  findings.sort((a, b) => {
    const rank = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
    if (rank !== 0) return rank;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.message !== b.message) return a.message < b.message ? -1 : 1;
    return 0;
  });

  const summary = { high: 0, medium: 0, low: 0, filesScanned };
  for (const finding of findings) summary[finding.severity] += 1;
  return { summary, findings, disclaimer: DISCLAIMER };
}

function cmdSecurityScan({ resolved = resolveConfig(), strict = false, json = false, log = console.log } = {}) {
  const res = scanSecurity({ resolved });
  const lang = (resolved.config && resolved.config.lang) || 'en';

  if (json) {
    log(JSON.stringify(res, null, 2));
  } else {
    log(t(lang, 'security.header', { files: res.summary.filesScanned }));
    if (res.findings.length === 0) {
      log(t(lang, 'security.noFindings'));
    } else {
      for (const finding of res.findings) {
        const icon = finding.severity === 'high' ? '✗' : finding.severity === 'medium' ? '⚠' : 'ℹ';
        log(t(lang, 'security.findingLine', {
          icon,
          code: finding.code,
          file: finding.file,
          line: finding.line,
          message: finding.message,
        }));
      }
    }
    log(t(lang, 'security.summary', {
      high: res.summary.high,
      medium: res.summary.medium,
      low: res.summary.low,
    }));
    log(t(lang, 'security.disclaimer'));
  }

  return (res.summary.high > 0 || (strict && res.summary.medium > 0)) ? 1 : 0;
}

module.exports = {
  DISCLAIMER,
  MAX_SCAN_BYTES,
  SECURITY_PATTERNS,
  scanSecurity,
  cmdSecurityScan,
};
