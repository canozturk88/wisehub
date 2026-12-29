'use strict';
// wisehub — statik güvenlik taraması: hub içeriğinde risk desenleri + JSON literal secret kontrolü.
// Salt-okunur, çevrimdışı, sıfır bağımlılık. Hiçbir dosya yazılmaz; eşleşen secret değerleri çıktıya yazılmaz.
// Kapsam: skills/ + agents/ (metin), mcp/*.json, hooks/*.json, setups/*.json, profiles/*.json, hub.json (updates.*).

const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./config.js');
const { writeJsonAtomic, backupFile, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const DISCLAIMER = 'Static heuristic scan; not a security guarantee. Review findings manually.';
const MAX_SCAN_BYTES = 512 * 1024;

// rm hedefi: kök, /etc, /usr, /home, ~, $HOME (isteğe bağlı tırnak). Bayraklar kısa/uzun ve herhangi bir sırada olabilir.
const RM_TARGET = String.raw`["']?(?:\/(?:[\s*"']|$)|\/(?:etc|usr|home)(?:\/|[\s*"']|$)|~(?:[\/\s"']|$)|\$(?:HOME|\{HOME\})(?:[\/\s"']|$))`;
const RM_FLAG = (long, short) => String.raw`(?=[^\n]*?(?<!\S)(?:-[a-z]*${short}[a-z]*|--${long})(?!\S))`;
const SHELL = String.raw`(?:sh|bash|zsh|dash|pwsh|powershell)`;
const FETCH = String.raw`(?:curl|wget)`;

// "Uzaktan kod çalıştırma" biçimleri. [0] fetch | shell: gerçek komutun her zaman bir argümanı (URL/bayrak) vardır;
// ARGÜMANSIZ hali (`curl | sh`, Markdown tablosunda `curl \| sh`) çalıştırılabilir bir komut değil, kalıbın adıdır —
// çoğunlukla güvenlik notunda ("never `curl \| sh`") ya da açıklama metninde geçer (1.23.0).
const REMOTE_CODE_EXEC_FORMS = [
  String.raw`\b${FETCH}\b[^\n|]*\|\s*${SHELL}\b`,
  String.raw`\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(?:iex|Invoke-Expression)\b`,
  String.raw`\bbase64\s+(-d|--decode)[^\n]*\|\s*(sh|bash)\b`,
  // bash <(curl …) / sh -c "$(curl …)" / eval "$(wget …)"
  String.raw`\b(?:bash|zsh|sh|dash)\s+<\(\s*${FETCH}\b`,
  String.raw`\b(?:bash|zsh|sh|dash)\s+-c\s+["']?\$\(\s*${FETCH}\b`,
  String.raw`\beval\s+["']?\$\(\s*${FETCH}\b`,
  // iex (iwr …) / Invoke-Expression (New-Object Net.WebClient)
  String.raw`\b(?:iex|Invoke-Expression)\s+["']?\(\s*(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|New-Object\s+(?:System\.)?Net\.WebClient)\b`,
  // İndir sonra çalıştır (boru olmadan): curl … -o <dosya> && sh <dosya>
  String.raw`\b${FETCH}\b[^\n]*?\s(?:-[a-z]*o|--output|--remote-name)\b[^\n]*?&&\s*(?:sh|bash|zsh|pwsh|powershell|node|python[23]?|chmod\s+\+x)\b`,
];
const FETCH_PIPE_SHELL_RE = new RegExp(String.raw`\b${FETCH}\b([^\n|]*)\|\s*${SHELL}\b`, 'gi');
const REMOTE_CODE_EXEC_OTHER_RE = new RegExp(REMOTE_CODE_EXEC_FORMS.slice(1).join('|'), 'i');

// Satır yalnız ARGÜMANSIZ fetch|shell geçiyorsa true: eşleşmelerden en az biri var, hepsi argümansız ve
// satırda başka bir uzaktan kod çalıştırma biçimi (iex (iwr …), bash <(curl …), indir-sonra-çalıştır …) yok.
function isFetchPipeMention(lineText) {
  if (REMOTE_CODE_EXEC_OTHER_RE.test(lineText)) return false;
  const normalized = lineText.replace(/\\\|/g, '|');
  let matches = 0;
  let bare = 0;
  for (const m of normalized.matchAll(FETCH_PIPE_SHELL_RE)) {
    matches += 1;
    if (String(m[1]).trim() === '') bare += 1;
  }
  return matches > 0 && matches === bare;
}

// Katalog kabulü: `catalog.json` öğesinde `acceptedFindings` ile listelenen kodlar o öğe için bilinçli kabul
// edilmiştir; tarama sonucunda `findings` yerine `accepted` altında raporlanır (kapılar ve puanlar saymaz).
// Geçersiz/güvenli olmayan catalog.json hiçbir kabulü etkinleştirmez (loadCatalogMetadata yalnız geçerli dosya döndürür).
function itemKeyOf(file) {
  const parts = String(file || '').split('/');
  if (parts.length < 2) return null;
  const [type, second] = parts;
  if (type === 'skills') return `skills/${second}`;
  if (type === 'agents' || type === 'mcp' || type === 'setups' || type === 'profiles') return `${type}/${second.replace(/\.(md|json)$/i, '')}`;
  return null;
}

function acceptedCodesByItem(resolved) {
  let meta;
  try {
    // Geçici require: catalog-meta.js bu modülü yüklüyor (SECURITY_PATTERNS); döngüyü yükleme anında değil çağrıda çözeriz.
    // eslint-disable-next-line import/no-dynamic-require, global-require
    const { loadCatalogMetadata } = require('./catalog-meta.js');
    meta = loadCatalogMetadata({ resolved });
  } catch {
    return null;
  }
  if (!meta || meta.status !== 'ok') return null;
  const map = new Map();
  for (const [key, entry] of Object.entries(meta.items || {})) {
    const codes = Array.isArray(entry && entry.acceptedFindings) ? entry.acceptedFindings : [];
    if (codes.length) map.set(key, new Set(codes));
  }
  return map.size ? map : null;
}

// Satır bazlı statik desenler. scope 'prompt' yalnız skills/ + agents/ dosyalarında aranır.
const SECURITY_PATTERNS = [
  {
    code: 'security.destructive-command',
    severity: 'high',
    scope: 'text',
    regex: new RegExp([
      // Tek küme kısa bayrak + kök/ev hedefi (eski davranış korunur).
      String.raw`\brm\s+-[a-z]*[rf][a-z]*\s+["']?(?:\/(?:\s|$|\*)|~(?:\/|\s|$)|"?(?:\$HOME|\$\{HOME\}))["']?`,
      // Ayrı/karışık bayraklar (rm -r -f, rm --recursive --force, rm -R --force) + kök/etc/usr/home/ev hedefi.
      String.raw`\brm\s+(?=(?:-[a-z-]+\s+)*${RM_TARGET})${RM_FLAG('recursive', 'r')}`,
      // find kök/ev -delete | -exec rm|sh|bash|zsh
      String.raw`\bfind\s+["']?(?:\/|~|\$HOME)(?=["'\s/]|$)[^\n]*?(?<!\S)-(?:delete|exec(?:dir)?\s+["']?(?:\S*\/)?["']?(?:rm|sh|bash|zsh))(?!\S)`,
      // Aygıt yazma
      String.raw`\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=\/dev\/[a-z0-9/]+)\b`,
    ].join('|'), 'i'),
  },
  {
    code: 'security.remote-code-exec',
    severity: 'high',
    scope: 'text',
    regex: new RegExp(REMOTE_CODE_EXEC_FORMS.join('|'), 'i'),
  },
  {
    code: 'security.encoded-command',
    severity: 'high',
    scope: 'text',
    regex: /\b(?:powershell|pwsh)\b[^\n|;]*?\s-(?:enc|encodedcommand)\b/i,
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
    // Büyük/küçük harf duyarsız: küçük harfle yazılmış `bearer …` / `-----begin … private key-----` biçimleri de yakalanır.
    code: 'security.hardcoded-secret',
    severity: 'medium',
    scope: 'text',
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._-]{20,}/i,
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

// False-positive filtreleri (heuristikler): yorum satırları, test dosyaları, lisans metinleri atlanır;
// kod/dokümanlarda kimlik bilgisi yolu için erişim fiili bağlamı aranır.
// Markdown benzeri talimat dosyalarında (`# Başlık`, `* madde` gerçek içerik) yalnız HTML yorumları atlanır;
// kod/config dosyalarında ve bilinmeyen uzantılarda satır yorumu kuralı (bugünkü davranış) korunur.
const FINDING_CODES = SECURITY_PATTERNS.map((p) => p.code);
const COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*|<!--|#|;)/;
const INSTRUCTION_DOC_EXT_RE = /\.(?:md|markdown|mdx|txt|rst)$/i;
const CODE_FILE_EXT_RE = /\.(?:[cm]?js|jsx|tsx?|py|rb|sh|bash|zsh|fish|ps1|psm1|psd1|bat|cmd|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|properties|env|sql|go|rs|java|kt|kts|c|h|cc|cpp|hpp|cs|php|pl|lua|vim|el|ex|exs|erl|hs|ml|vue|svelte|graphql|gql|proto|tf|hcl|cmake|gradle|editorconfig)$/i;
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

// Dosya türüne göre yorum kuralı: 'instruction' → yalnız HTML yorumları; 'code' / 'legacy' → satır yorumu atlaması.
function commentModeFor(rel) {
  if (INSTRUCTION_DOC_EXT_RE.test(rel)) return 'instruction';
  if (CODE_FILE_EXT_RE.test(rel)) return 'code';
  return 'legacy';
}

// Markdown benzeri dosyada HTML yorum gövdelerini (`<!-- … -->`, çok satır olabilir) satır bazında kaldırır.
// Kapanmamış `<!--` metin sayılır (yorumla gizleme saldırısı): yalnız dosya içinde kapanan yorumlar atlanır.
function stripHtmlComments(lines) {
  const ignored = new Set();
  for (let pass = 0; pass < 64; pass += 1) {
    const visible = [];
    let inComment = false;
    let unclosedOpener = null;
    for (let i = 0; i < lines.length; i += 1) {
      let text = '';
      let rest = lines[i];
      for (;;) {
        if (inComment) {
          const end = rest.indexOf('-->');
          if (end === -1) {
            rest = '';
            break;
          }
          rest = rest.slice(end + 3);
          inComment = false;
          continue;
        }
        const start = rest.indexOf('<!--');
        if (start === -1) {
          text += rest;
          break;
        }
        const key = `${i}:${lines[i].length - rest.length + start}`;
        text += rest.slice(0, start);
        rest = rest.slice(start + 4);
        if (ignored.has(key)) {
          text += '<!--';
        } else {
          inComment = true;
          unclosedOpener = key;
        }
      }
      visible.push(text);
    }
    if (!inComment || !unclosedOpener) return visible;
    ignored.add(unclosedOpener);
  }
  return lines;
}

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const MCP_SECRET_KEY_RE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|AUTH)/i;
// Kesin secret önekleri (her yerde); 32+ karakterlik genel belirteç kuralı yalnız MCP env/headers için.
const SECRET_PREFIX_VALUE_RE = /^(?:ghp_|github_pat_|sk-|AKIA)|^Bearer\s+\S{16,}/;
const GENERIC_SECRET_VALUE_RE = /\b[A-Za-z0-9_\-]{32,}\b/;
// JSON string değerlerinde taranan kodlar (prompt-injection ve secret-env-read kapsam dışı).
const JSON_TEXT_CODES = new Set([
  'security.destructive-command',
  'security.remote-code-exec',
  'security.encoded-command',
  'security.credential-access',
  'security.data-exfil',
  'security.hardcoded-secret',
  'security.suspicious-url',
  'security.plain-http-url',
]);
const JSON_TEXT_PATTERNS = SECURITY_PATTERNS.filter((p) => JSON_TEXT_CODES.has(p.code));
// JSON türü → tarama seçenekleri. secretSections: bu bölümlerde yalnız yapısal literal secret kontrolü.
// joinCommand: `command` + `args` ayrı string değerler olduğundan desenler birleşik komut satırında da aranır.
const JSON_SCAN_KINDS = {
  mcp: { secretSections: ['env', 'headers'], root: null, joinCommand: true },
  hooks: { secretSections: [], root: null },
  setups: { secretSections: [], root: null },
  profiles: { secretSections: [], root: null },
  hub: { secretSections: [], root: 'updates' },
};

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Literal secret: alan adı secret benzeri + placeholder olmayan değer, ya da bilinen secret öneki taşıyan değer.
// generic: 32+ karakterlik belirteç kuralı (yalnız env/headers gibi yapısal bölümlerde).
function isLiteralSecret(key, value, { generic = false } = {}) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  if (value.includes('${')) return false;
  if (typeof key === 'string' && MCP_SECRET_KEY_RE.test(key)) return true;
  if (SECRET_PREFIX_VALUE_RE.test(value)) return true;
  return generic && GENERIC_SECRET_VALUE_RE.test(value);
}

// Tüm string değerleri (anahtar yolu ile) ziyaret eder; skipKeys yalnız kök nesnede uygulanır.
function visitStrings(value, visit, { key = null, path = [], skipKeys = null } = {}) {
  if (typeof value === 'string') {
    if (value.trim() !== '') visit(value, key, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => visitStrings(item, visit, { key, path: [...path, String(index)] }));
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, item] of Object.entries(value)) {
      if (skipKeys && skipKeys.has(k)) continue;
      visitStrings(item, visit, { key: k, path: [...path, k] });
    }
  }
}

function parseJsonText(text) {
  try {
    return { ok: true, value: JSON.parse(String(text).replace(/^\uFEFF/, '')) };
  } catch {
    return { ok: false, value: null };
  }
}

// Değerin dosya metninde ilk geçtiği satır (1 tabanlı). JSON içinde tırnak/ters eğik çizgi kaçışlı olabileceğinden
// ham değer, JSON kodlu biçimi ve tırnaksız bir ön ek sırayla denenir; bulunamazsa 1.
function findValueLine(text, value) {
  if (typeof value !== 'string' || value === '') return 1;
  const lineOf = (idx) => text.slice(0, idx).split(/\r?\n/).length;
  for (const candidate of [value, JSON.stringify(value).slice(1, -1)]) {
    const idx = text.indexOf(candidate);
    if (idx !== -1) return lineOf(idx);
  }
  const probe = value.replace(/["\\]/g, '').trim().slice(0, 32);
  if (probe.length >= 12) {
    const idx = text.indexOf(probe);
    if (idx !== -1) return lineOf(idx);
  }
  return 1;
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

// Bir dizindeki doğrudan *.json dosyaları (mcp/, hooks/, setups/, profiles/): gizli öğeler ve symlink'ler atlanır.
function collectJsonFiles(dir, hubRoot, relDir, out) {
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
    if (text !== null) out.push({ full, rel: `${relDir}/${entry.name}`, text });
  }
}

// Tek hub kök dosyası (hub.json): yok/symlink/normal olmayan → atlanır.
function collectHubFile(file, out) {
  if (typeof file !== 'string' || !file) return;
  const text = readTextFile(file);
  if (text !== null) out.push({ full: file, rel: path.basename(file), text });
}

function scanSecurity({ resolved = resolveConfig(), honorAcceptance = true } = {}) {
  const lang = (resolved.config && resolved.config.lang) || 'en';
  const paths = resolved.paths;
  const hubRoot = paths.hubRoot;

  const textFiles = [];
  walkTextDir(paths.skillsDir, hubRoot, textFiles);
  walkTextDir(paths.agentsDir, hubRoot, textFiles);
  const jsonFiles = [
    ...collectJsonKind(paths.mcpDir, hubRoot, 'mcp', 'mcp'),
    ...collectJsonKind(paths.hooksDir, hubRoot, 'hooks', 'hooks'),
    ...collectJsonKind(paths.setupsDir, hubRoot, 'setups', 'setups'),
    ...collectJsonKind(paths.profilesDir, hubRoot, 'profiles', 'profiles'),
  ];
  const hubFiles = [];
  collectHubFile(paths.hubConfigFile, hubFiles);
  const filesScanned = textFiles.length + jsonFiles.length + hubFiles.length;

  const findings = [];
  const seen = new Set();
  const pushFinding = (finding) => {
    // (file, line, code, message) tekelleştirme; aynı satırdaki farklı JSON alanları alan adıyla ayrılır.
    const key = `${finding.file}\0${finding.line}\0${finding.code}\0${finding.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  const messageFor = (code) => t(lang, `security.msg.${code}`);

  // Metin dosyaları (skills/ + agents/): satır bazlı desen taraması.
  for (const file of textFiles) {
    const isPromptFile = file.rel.startsWith('skills/') || file.rel.startsWith('agents/');
    const isInstructionDoc = commentModeFor(file.rel) === 'instruction';
    const lines = file.text.split(/\r?\n/);
    const visibleLines = isInstructionDoc ? stripHtmlComments(lines) : lines;
    for (let i = 0; i < visibleLines.length; i++) {
      const lineText = visibleLines[i];
      if (lineText.trim() === '') continue;
      if (!isInstructionDoc && COMMENT_LINE_RE.test(lineText)) continue;
      for (const pattern of SECURITY_PATTERNS) {
        if (pattern.scope === 'prompt' && !isPromptFile) continue;
        if (pattern.code === 'security.secret-env-read' && !isInstructionDoc) continue;
        if (!pattern.regex.test(lineText)) continue;
        if (pattern.code === 'security.credential-access' && !hasCredentialAccessContext(lineText)) continue;
        // Argümansız `curl | sh` değinmesi: kalıbı veren komut değil, onu anlatan metin → düşük öncelikli bilgi.
        const mention = pattern.code === 'security.remote-code-exec' && isFetchPipeMention(lineText);
        const finding = {
          severity: mention ? 'low' : pattern.severity,
          code: pattern.code,
          file: file.rel,
          line: i + 1,
          message: messageFor(mention ? `${pattern.code}.mention` : pattern.code),
        };
        if (mention) finding.context = 'mention';
        pushFinding(finding);
      }
    }
  }

  // JSON tanımları (mcp/, hooks/, setups/, profiles/, hub.json): string değerlerde risk desenleri + literal secret.
  for (const file of jsonFiles) {
    scanJsonFile(file, file.kind, pushFinding, messageFor);
  }
  for (const file of hubFiles) {
    scanJsonFile(file, 'hub', pushFinding, messageFor);
  }

  const sortFindings = (a, b) => {
    const rank = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
    if (rank !== 0) return rank;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.message !== b.message) return a.message < b.message ? -1 : 1;
    return 0;
  };
  findings.sort(sortFindings);

  // Katalogda kabul edilmiş bulgular ayrı listeye: kapılar, rozetler ve puanlar yalnız `findings`'e bakar.
  // Katalogda kabul edilmiş bulgular ayrı listeye: kapılar, rozetler ve puanlar yalnız `findings`'e bakar.
  const accepted = [];
  const acceptedMap = honorAcceptance ? acceptedCodesByItem(resolved) : null;
  if (acceptedMap) {
    const active = [];
    for (const finding of findings) {
      const codes = acceptedMap.get(itemKeyOf(finding.file));
      if (codes && codes.has(finding.code)) accepted.push({ ...finding, accepted: true, item: itemKeyOf(finding.file) });
      else active.push(finding);
    }
    findings.length = 0;
    findings.push(...active);
  }
  accepted.sort(sortFindings);

  const summary = { high: 0, medium: 0, low: 0, filesScanned };
  for (const finding of findings) summary[finding.severity] += 1;
  return { summary, findings, accepted, disclaimer: DISCLAIMER };
}

function collectJsonKind(dir, hubRoot, relDir, kind) {
  const out = [];
  collectJsonFiles(dir, hubRoot, relDir, out);
  for (const file of out) file.kind = kind;
  return out;
}

// Tek JSON dosyası: secretSections (örn. MCP env/headers) içinde yalnız yapısal literal secret kontrolü,
// diğer tüm string değerlerde text desenleri + literal secret. Mesajlara değer asla yazılmaz.
function scanJsonFile(file, kind, pushFinding, messageFor) {
  const opts = JSON_SCAN_KINDS[kind];
  if (!opts) return;
  const parsed = parseJsonText(file.text);
  if (!parsed.ok || !isPlainObject(parsed.value)) return;
  const root = opts.root ? parsed.value[opts.root] : parsed.value;
  if (!isPlainObject(root)) return;
  const secretSections = new Set(opts.secretSections);
  const firedCodes = new Set();
  // Kök bir alt nesne ise (hub.json → updates) alan yolu o önekle başlar: updates.<id>.<alan>.
  visitStrings(root, (value, key, path) => {
    const inSecretSection = path.length > 1 && secretSections.has(path[0]);
    const field = path.join('.');
    if (inSecretSection) {
      if (isLiteralSecret(key, value, { generic: true })) {
        pushFinding({
          severity: 'medium',
          code: 'security.hardcoded-secret',
          file: file.rel,
          line: findKeyLine(file.text, key),
          message: `${messageFor('security.hardcoded-secret')} (${field})`,
        });
      }
      return;
    }
    const line = findValueLine(file.text, value);
    // Alan adına göre literal secret: daha bilgilendirici (alan yolunu içerir); aynı değer için genel text bulgusu bastırılır.
    const literal = isLiteralSecret(key, value);
    for (const pattern of JSON_TEXT_PATTERNS) {
      if (literal && pattern.code === 'security.hardcoded-secret') continue;
      if (!pattern.regex.test(value)) continue;
      firedCodes.add(pattern.code);
      pushFinding({
        severity: pattern.severity,
        code: pattern.code,
        file: file.rel,
        line,
        message: messageFor(pattern.code),
      });
    }
    if (literal) {
      firedCodes.add('security.hardcoded-secret');
      pushFinding({
        severity: 'medium',
        code: 'security.hardcoded-secret',
        file: file.rel,
        line,
        message: `${messageFor('security.hardcoded-secret')} (${field})`,
      });
    }
  }, { path: opts.root ? [opts.root] : [] });
  // Birleşik komut satırı (`command` + `args`): tek değerlerde yakalanmayan desenler için (ör. powershell … -enc).
  if (opts.joinCommand && typeof root.command === 'string') {
    const args = Array.isArray(root.args) ? root.args.filter((a) => typeof a === 'string') : [];
    const commandLine = [root.command, ...args].join(' ');
    if (commandLine.trim() !== '') {
      for (const pattern of JSON_TEXT_PATTERNS) {
        if (firedCodes.has(pattern.code) || !pattern.regex.test(commandLine)) continue;
        pushFinding({
          severity: pattern.severity,
          code: pattern.code,
          file: file.rel,
          line: findKeyLine(file.text, 'command'),
          message: messageFor(pattern.code),
        });
      }
    }
  }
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
    // Katalogda kabul edilmiş bulgular: sayılmaz, yalnız görünür kalır.
    for (const finding of res.accepted) {
      log(t(lang, 'security.findingLineAccepted', {
        icon: '✓',
        code: finding.code,
        file: finding.file,
        line: finding.line,
        message: finding.message,
      }));
    }
    log(t(lang, 'security.summary', {
      high: res.summary.high,
      medium: res.summary.medium,
      low: res.summary.low,
    }) + (res.accepted.length ? t(lang, 'security.summaryAccepted', { count: res.accepted.length }) : ''));
    log(t(lang, 'security.disclaimer'));
  }

  return (res.summary.high > 0 || (strict && res.summary.medium > 0)) ? 1 : 0;
}

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_ACCEPTED_CODES = 20;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function catalogFileOf(resolved) {
  const paths = (resolved && resolved.paths) || {};
  if (typeof paths.catalogFile === 'string' && paths.catalogFile) return paths.catalogFile;
  return paths.hubRoot ? path.join(paths.hubRoot, 'catalog.json') : null;
}

const slimFinding = (f) => ({ severity: f.severity, code: f.code, file: f.file, line: f.line, context: f.context || null });

/** Katalogdaki mevcut girdi: `security accept` önizlemesi "zaten kabul edilmiş mi" derken okur. { status, entry } */
function currentCatalogEntry(resolved, itemKey) {
  const file = catalogFileOf(resolved);
  if (!file) return { status: 'missing', entry: null };
  const st = lstatOrNull(file);
  if (!st) return { status: 'missing', entry: null };
  if (st.isSymbolicLink() || !st.isFile()) return { status: 'unsafe', entry: null };
  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    data = null;
  }
  if (!isPlainObject(data) || !isPlainObject(data.items)) return { status: 'invalid', entry: null };
  return { status: 'ok', entry: isPlainObject(data.items[itemKey]) ? data.items[itemKey] : null };
}

/**
 * wisehub security accept <skill> [--code <code>[,<code>…]] [--by <name>] [--apply] [--json]
 *
 * Bir skill'in bugünkü yüksek/orta bulgularını (ya da yalnız verilen kodları) `catalog.json`'da kabul edilmiş
 * işaretler: `items["skills/<skill>"].acceptedFindings`. Kabul hub'la birlikte taşınır (Git): `security scan` bu
 * bulguları `accepted` altında ayrı listeler; güvenlik kapısı (machine sync/pull --apply), `registry gate`, rozetler
 * ve `eval` puanı saymaz. Varsayılan önizleme; --apply yedek alır, atomik yazar ve günlüğe yazar (backup undo geri alır).
 * @returns {number} çıkış kodu
 */
function cmdSecurityAccept({
  skill = null, codes = null, by = null, resolved = resolveConfig(), apply = false, json = false,
  log = console.log, errorLog = console.error, now = new Date(),
} = {}) {
  const lang = (resolved.config && resolved.config.lang) || 'en';
  const T = (key, params) => t(lang, key, params);
  // --json: sonuç (ya da hata) tek JSON belgesi. İnsan modunda hiçbir şey yazılmaz; mesajlar çoktan yazıldı.
  const out = (code, extra) => {
    if (json) (code === 0 ? log : errorLog)(JSON.stringify({ ok: code === 0, ...extra }, null, 2));
    return code;
  };
  // Hata: JSON'da `{ ok: false, error: <ad>, … }` stderr'e, insan çıktısında yerelleştirilmiş mesaj; çıkış kodu her zaman 1.
  const fail = (error, errorKey, params, extra) => (
    json ? out(1, { error, ...extra }) : (errorLog(T(errorKey, params)), 1)
  );

  const name = typeof skill === 'string' ? skill.trim() : '';
  const dir = name ? path.join(resolved.paths.skillsDir, name) : null;
  const st = dir ? lstatOrNull(dir) : null;
  if (!name || !SKILL_NAME_RE.test(name) || name.includes('..') || !st || st.isSymbolicLink() || !st.isDirectory()) {
    return fail('unknown-skill', 'security.accept.unknownSkill', { skill: name || '-' }, { skill: name || null });
  }
  const reviewer = typeof by === 'string' ? by.trim() : '';
  if (reviewer && (reviewer.length > 80 || /[\x00-\x1f\x7f]/.test(reviewer))) {
    return fail('invalid-by', 'security.accept.invalidBy', {});
  }

  // Skill'in bugünkü bulguları (kabul filtresi uygulanmadan).
  const prefix = `skills/${name}/`;
  const raw = scanSecurity({ resolved, honorAcceptance: false });
  const skillFindings = raw.findings.filter((f) => f.file.startsWith(prefix));
  const present = [...new Set(skillFindings.map((f) => f.code))];
  const codeList = Array.isArray(codes) ? codes : (typeof codes === 'string' && codes.trim() !== '' ? codes.split(',') : null);
  let wanted;
  if (Array.isArray(codeList) && codeList.length) {
    wanted = [...new Set(codeList.map((c) => String(c).trim()).filter(Boolean))];
    const unknown = wanted.filter((c) => !FINDING_CODES.includes(c) || !present.includes(c));
    if (unknown.length || wanted.length > MAX_ACCEPTED_CODES) {
      return fail('unknown-code', 'security.accept.unknownCode', { codes: unknown.join(', '), present: present.join(', ') || '-' }, { unknown, present });
    }
  } else {
    wanted = present.filter((c) => skillFindings.some((f) => f.code === c && f.severity !== 'low'));
    if (!wanted.length) return fail('nothing-to-accept', 'security.accept.nothingToAccept', { skill: name }, { skill: name });
  }
  wanted.sort();
  const matched = skillFindings.filter((f) => wanted.includes(f.code));
  const file = catalogFileOf(resolved);
  const itemKey = `skills/${name}`;
  const result = {
    skill: name,
    item: itemKey,
    codes: wanted,
    findings: matched.map(slimFinding),
    file,
    applied: false,
    backup: null,
    acceptedNow: null,
    remaining: null,
  };

  // Zaten kayıtlı kabuller: önizleme "değişecek bir şey yok" der; --apply değişiklik yoksa yazmaz (yedek/günlük de yok).
  const current = currentCatalogEntry(resolved, itemKey).entry;
  const recorded = current && Array.isArray(current.acceptedFindings) ? current.acceptedFindings : [];
  const already = wanted.filter((c) => recorded.includes(c));
  const fresh = wanted.filter((c) => !recorded.includes(c));
  const reviewerChanges = Boolean(reviewer) && reviewer !== (current && typeof current.reviewedBy === 'string' ? current.reviewedBy : '');
  const unchanged = fresh.length === 0 && !reviewerChanges;
  result.alreadyAccepted = already;
  result.unchanged = unchanged;

  if (!json) {
    log(T('security.accept.preview', { skill: name }));
    for (const code of wanted) {
      const hits = matched.filter((f) => f.code === code);
      log(T(already.includes(code) ? 'security.accept.lineAccepted' : 'security.accept.line', { code, count: hits.length, where: hits.map((f) => `${f.file}:${f.line}`).join(', ') }));
    }
    log(T('security.accept.target', { file: file || '-', item: itemKey, reviewer: reviewer ? T('security.accept.reviewer', { name: reviewer }) : '' }));
  }
  if (unchanged) {
    const after = scanSecurity({ resolved });
    const remaining = after.findings.filter((f) => f.file.startsWith(prefix));
    const remainingCounts = { high: 0, medium: 0, low: 0 };
    for (const f of remaining) remainingCounts[f.severity] += 1;
    result.acceptedNow = after.accepted.filter((f) => f.file.startsWith(prefix)).length;
    result.remaining = remainingCounts;
    if (!json) {
      log(T('security.accept.unchanged'));
      if (apply) log(T('security.accept.done', { skill: name, high: remainingCounts.high, medium: remainingCounts.medium, accepted: result.acceptedNow }));
    }
    return out(0, result);
  }
  if (!json) {
    if (!fresh.length) log(T('security.accept.onlyReviewer'));
    // İpucu, kopyala-yapıştır ile aynı kabulü üretir: --code ve --by verilmişse komutta da görünür.
    if (!apply) {
      const argsText = [name, (Array.isArray(codeList) && codeList.length) ? `--code ${wanted.join(',')}` : '', reviewer ? `--by "${reviewer}"` : ''].filter(Boolean).join(' ');
      log(T('security.accept.previewHint', { args: argsText }));
    }
  }
  if (!apply) return out(0, result);
  if (!file) return fail('catalog-unsafe', 'security.accept.catalogUnsafe', { file: '-' }, {});

  // catalog.json: yoksa oluşturulur; varsa geçerli olmalı (bozuk dosyanın üstüne yazılmaz).
  let data = { version: 1, items: {} };
  let existed = false;
  const cst = lstatOrNull(file);
  if (cst) {
    if (cst.isSymbolicLink() || !cst.isFile()) return fail('catalog-unsafe', 'security.accept.catalogUnsafe', { file }, { file });
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      data = null;
    }
    existed = true;
    if (!isPlainObject(data) || !isPlainObject(data.items)) {
      return fail('catalog-invalid', 'security.accept.catalogInvalid', { detail: 'invalid-json' }, { file, detail: 'invalid-json' });
    }
  }
  const previous = isPlainObject(data.items[itemKey]) ? { ...data.items[itemKey] } : {};
  const entry = { ...previous };
  entry.acceptedFindings = [...new Set([...(Array.isArray(previous.acceptedFindings) ? previous.acceptedFindings : []), ...wanted])].sort();
  if (reviewer) entry.reviewedBy = reviewer;
  entry.updatedAt = now.toISOString().slice(0, 10);
  const next = { ...data, items: { ...data.items, [itemKey]: entry } };
  let validation;
  try {
    // Geçici require: catalog-meta.js bu modülü yüklüyor (SECURITY_PATTERNS); döngü yükleme anında değil çağrıda çözülür.
    // eslint-disable-next-line import/no-dynamic-require, global-require
    validation = require('./catalog-meta.js').validateCatalogMetadata(next);
  } catch {
    validation = { ok: false, error: 'invalid-schema' };
  }
  if (!validation.ok) {
    return fail('catalog-invalid', 'security.accept.catalogInvalid', { detail: validation.error }, { file, detail: validation.error });
  }

  const backupDir = resolved.paths.backupDir;
  let backup = null;
  if (existed) {
    const taken = backupFile(file, { backupDir, segments: ['catalog.json'] });
    if (taken.status === 'copied' || taken.status === 'identical') backup = taken.backup;
    else return fail('backup-failed', 'security.accept.backupFailed', { status: taken.status }, { file });
  }
  try {
    writeJsonAtomic(file, next);
  } catch (err) {
    return fail('write-failed', 'security.accept.writeFailed', { message: err && err.message ? err.message : String(err) }, { file });
  }
  appendJournal({
    backupDir,
    command: 'security accept',
    entries: backup ? [{ original: file, backup }] : [],
    created: existed ? [] : [file],
    extra: { item: itemKey, codes: wanted.join(',') },
    now,
  });

  // Doğrulama: kabul etkin halde yeniden tara.
  const after = scanSecurity({ resolved });
  const remaining = after.findings.filter((f) => f.file.startsWith(prefix));
  const remainingCounts = { high: 0, medium: 0, low: 0 };
  for (const f of remaining) remainingCounts[f.severity] += 1;
  result.applied = true;
  result.backup = backup;
  result.acceptedNow = after.accepted.filter((f) => f.file.startsWith(prefix)).length;
  result.remaining = remainingCounts;
  if (!json) {
    log(T('security.accept.applied', { item: itemKey, codes: entry.acceptedFindings.join(', ') }));
    log(T('security.accept.done', {
      skill: name, high: remainingCounts.high, medium: remainingCounts.medium, accepted: result.acceptedNow,
    }));
  }
  return out(0, result);
}

module.exports = {
  DISCLAIMER,
  MAX_SCAN_BYTES,
  SECURITY_PATTERNS,
  FINDING_CODES,
  REMOTE_CODE_EXEC_FORMS,
  isFetchPipeMention,
  itemKeyOf,
  commentModeFor,
  stripHtmlComments,
  isLiteralSecret,
  scanSecurity,
  cmdSecurityScan,
  cmdSecurityAccept,
};
