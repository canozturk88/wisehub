'use strict';
// wisehub — machine push: bir makinenin adlandırılmış durumunu (+ isteğe bağlı hub içeriğini) kullanıcının
// GitHub hub deposuna yazar. İki hub modu: git-backed hub → yerinde (hubRoot bir git çalışma ağacında);
// legacy hub (~/.agents) → ~/.wise-skill-hub/repos/<repo-slug> yönetilen klonu. Sıfır bağımlılık, Node >= 22.
// Git yalnız spawn.runSync üzerinden (kabuk yok); varsayılan önizleme, --apply yazar; yerel değişiklik asla
// sıfırlanmaz; her uygulanan işlem tek günlük kaydı. src/machine.js henüz yoksa ilgili adımlar enjekte edilebilir.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { runSync } = require('./spawn.js');
const { writeFileAtomic, writeJsonAtomic, backupFile, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');
const { isValidName, validateSetup } = require('./setups.js');

const MIRROR_AREAS = ['skills', 'agents', 'mcp', 'setups', 'profiles', 'hooks'];
// Kök dosyaları: catalog + yeniden üretilebilen lock/imza (olduğu gibi) + hub.json (kurulum/update tanımları).
const MIRROR_ROOT_FILES = ['catalog.json', 'hub.lock.json', 'hub.signatures.json', 'hub.json'];
const MIRROR_MAX_BYTES = 10 * 1024 * 1024;
const TAG_RE = /^[A-Za-z0-9._/-]+$/;
const PREVIEW_LINES = 20;
// Satır sonu dönüşümü (core.autocrlf=true, Windows varsayılanı) LF → CRLF yapar; başka makinede kaydedilen sha256 ile
// eşleşmesi için dosya baytları her makinede aynı kalmalı. wisehub'a ait klonlarda ve yerinde hub'da dönüşüm yerelde kapatılır.
const AUTOCRLF_ARGS = ['-c', 'core.autocrlf=false'];
const GITATTRIBUTES_FILE = '.gitattributes';
const GITATTRIBUTES_CONTENT = '# wisehub: keep file bytes identical on every machine (no line-ending conversion)\n* -text\n';
const GITATTRIBUTES_TEXT_RE = /(^|\n)[ \t]*\*[^\n]*-text/;

function defaultGitImpl(args, opts = {}) {
  const env = { ...(opts.env || process.env), GIT_TERMINAL_PROMPT: '0' };
  return runSync('git', args, { ...opts, encoding: 'utf8', env });
}

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function machineConfig(resolved) {
  return (resolved && resolved.config && resolved.config.machine) || {};
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function isRealDir(p) {
  const st = lstatOrNull(p);
  return !!st && !st.isSymbolicLink() && st.isDirectory();
}

function entryExists(p) {
  return !!lstatOrNull(p);
}

function ensureRealDir(dir) {
  if (isRealDir(dir)) return true;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return false; }
  return isRealDir(dir);
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** URL içindeki kullanıcı:bilgi kısmını gizler (git çıktısına / ekrana sır sızmaz). */
function redact(text) {
  return String(text == null ? '' : text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^@/\s]+@/gi, '$1***@');
}

function gitDetail(r) {
  const text = (r && (r.stderr || r.stdout)) || (r && r.error) || (r && r.status != null ? `exit ${r.status}` : 'git failed');
  return redact(String(text).trim()).slice(0, 400);
}

function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

// --- repoSlug ---

/** Git URL'sinden kararlı klasör adı: https://github.com/o/r.git, git@github.com:o/r.git, o/r → o-r. */
function repoSlug(url) {
  let s = typeof url === 'string' ? url.trim() : '';
  if (!s) return 'repo';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''); // https:// ssh:// git:// file://
  s = s.replace(/^[^@/\\]+@/, ''); // git@
  const scp = /^([^:/\\]+):(.+)$/.exec(s); // host:yol (Windows sürücü harfi değil)
  if (scp && scp[1].length > 1) s = `${scp[1]}/${scp[2]}`;
  s = s.replace(/[\\/]+/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length > 1 && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(parts[0])) parts.shift(); // host kısmını at
  const tail = parts.slice(-2)
    .map((p) => p.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+/, '').replace(/[.-]+$/, ''))
    .filter(Boolean);
  return tail.join('-') || 'repo';
}

// --- güvenlik: seçenek gibi URL / transport / dal reddi (src/git.js ile aynı kurallar) ---

function validateRepoArgs(url, branch, lang) {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return { error: 'unsafe-url', text: t(lang, 'machine.repo.unsafeUrl', { url: String(url) }) };
  if (raw.startsWith('-')) return { error: 'unsafe-url', text: t(lang, 'machine.repo.unsafeUrl', { url: raw }) };
  if (/^ext::/i.test(raw)) return { error: 'unsafe-transport', text: t(lang, 'machine.repo.unsafeTransport', { url: raw }) };
  if (branch !== null && branch !== undefined && branch !== '') {
    const b = String(branch);
    if (b.startsWith('-') || /[\r\n\0]/.test(b)) return { error: 'unsafe-branch', text: t(lang, 'machine.repo.unsafeBranch', { branch: b }) };
  }
  return null;
}

function reposDirOf(resolved) {
  const p = (resolved && resolved.paths) || {};
  return p.reposDir || path.join(p.home || os.homedir(), '.wise-skill-hub', 'repos');
}

// --- satır sonu dönüşümü: bayt-exact dosyalar ---

/** core.autocrlf değeri ('get' ham değeri, küçük harf): 'true' | 'false' | 'input' | '1' | '' (ayarlanmamış / okunamadı). */
function autocrlfValue(dir, gitImpl, scopeArgs = []) {
  const r = gitImpl(['-C', dir, 'config', ...scopeArgs, '--get', 'core.autocrlf']);
  const v = r.ok ? String(r.stdout || '').trim().toLowerCase() : '';
  return /^(?:true|false|input|1|0|yes|no|on|off)$/.test(v) ? v : '';
}

// Yalnız 'true' (ve bool eşdeğerleri) checkout'ta LF → CRLF yapar; 'input' yalnız commit'te normalleştirir.
function conversionActive(v) {
  return /^(?:true|1|yes|on)$/.test(v);
}

function setLocalAutocrlfFalse(dir, gitImpl) {
  return gitImpl(['-C', dir, 'config', '--local', 'core.autocrlf', 'false']);
}

// Çalışma ağacını HEAD baytlarıyla yeniden yazar (indeks boşaltılıp yeniden doldurulur; yalnız izlenen dosyalarda
// değişiklik yokken çağrılır — untracked dosyalara dokunmaz). Tek başına `reset --hard` stat bilgisi tutan dosyalara dokunmaz.
function recheckoutHead(dir, gitImpl) {
  const rm = gitImpl(['-C', dir, 'rm', '-r', '--cached', '-q', '.']);
  if (!rm.ok) return rm;
  return gitImpl(['-C', dir, 'reset', '--hard', '-q']);
}

// `reset --hard` bazı izlenen dosyaları yeniden yazamayabilir (ör. başka bir uygulamaya ait, yazılamayan
// klasörün altındakiler). Başarısızlıkta indeks boş kalır; yeniden yazabilenleri HEAD baytlarıyladır.
// Başlangıçta ağaç temiz olduğundan kalan farklar yalnız satır sonu farkıdır: indeksi HEAD'e göre yeniden kur
// (çalışma ağacına dokunmaz) ve hâlâ farklı olan izlenen dosya sayısını döndürür (sayılamazsa null).
function settleAfterRecheckout(dir, gitImpl) {
  const rs = gitImpl(['-C', dir, 'reset', '-q', 'HEAD', '--']);
  if (!rs.ok) return null;
  const st = gitImpl(['-C', dir, 'status', '--porcelain', '--untracked-files=no']);
  if (!st.ok) return null;
  return String(st.stdout || '').split(/\r?\n/).filter(Boolean).length;
}

function autocrlfFailed(dir, lang, r) {
  const detail = gitDetail(r);
  const text = t(lang, 'machine.repo.renormalizeFailed', { dir, detail });
  return { ok: false, result: { ok: false, dir, action: 'none', error: 'autocrlf-failed', text, detail } };
}

/**
 * Yönetilen klonun (wisehub'a ait) satır sonu dönüşümünü kapatır. Dönüşüm etkinse (etkili değer true): ağaç temizse
 * config'ten ÖNCE bakılır (CRLF dosyalar autocrlf=true ile temiz görünür), yerel core.autocrlf=false yazılır ve ağaç HEAD
 * baytlarıyla yeniden yazılır ('renormalized'); kirliyse yalnız config ('renormalize-skipped-dirty'). Dönüşüm etkin değilse
 * yerel config gerekirse yazılır ('disabled') ya da hiçbir şey yapılmaz ('already').
 */
function ensureCloneAutocrlf({ dir, lang, gitImpl, log }) {
  const say = typeof log === 'function' ? log : null;
  const effective = autocrlfValue(dir, gitImpl);
  if (!conversionActive(effective)) {
    if (autocrlfValue(dir, gitImpl, ['--local']) !== 'false') {
      const cfg = setLocalAutocrlfFalse(dir, gitImpl);
      if (!cfg.ok) return autocrlfFailed(dir, lang, cfg);
      if (say) say(t(lang, 'machine.repo.autocrlfSet', { dir }));
      return { ok: true, autocrlf: 'disabled' };
    }
    return { ok: true, autocrlf: 'already' };
  }
  const status = gitImpl(['-C', dir, 'status', '--porcelain']);
  if (!status.ok) return autocrlfFailed(dir, lang, status);
  const cfg = setLocalAutocrlfFalse(dir, gitImpl);
  if (!cfg.ok) return autocrlfFailed(dir, lang, cfg);
  if (status.stdout.trim()) {
    if (say) say(t(lang, 'machine.repo.autocrlfSkippedDirty', { dir }));
    return { ok: true, autocrlf: 'renormalize-skipped-dirty' };
  }
  const re = recheckoutHead(dir, gitImpl);
  if (!re.ok) {
    // Kısmi yeniden yazma: dönüşüm kapandı; yeniden yazılamayan dosyalar baytlarıyla kalır (aşağıdaki commit onları olduğu gibi alır).
    const remaining = settleAfterRecheckout(dir, gitImpl);
    if (remaining === null) return autocrlfFailed(dir, lang, re);
    if (remaining === 0) {
      if (say) say(t(lang, 'machine.repo.autocrlfRenormalized', { dir }));
      return { ok: true, autocrlf: 'renormalized' };
    }
    if (say) say(t(lang, 'machine.repo.autocrlfPartial', { dir, count: remaining, detail: gitDetail(re) }));
    return { ok: true, autocrlf: 'renormalized-partial' };
  }
  if (say) say(t(lang, 'machine.repo.autocrlfRenormalized', { dir }));
  return { ok: true, autocrlf: 'renormalized' };
}

// --- ensureRepoClone ---

/**
 * Yönetilen klon: yoksa klonla (-c core.autocrlf=false + yerel core.autocrlf=false), varsa (fetch) ff-only pull.
 * Asla reset yapmaz; kirli ağaç → dirty-worktree. Klon wisehub'a ait: satır sonu dönüşümü etkinse ve ağaç temizse dosyalar
 * HEAD baytlarıyla yeniden yazılır (`autocrlf`: 'renormalized'), kirliyse yalnız config ('renormalize-skipped-dirty'),
 * dönüşüm yoksa 'already' (yerel config gerekirse yazılır → 'disabled'). fetch:false → hiç git çağrısı yok (autocrlf alanı yok).
 */
function ensureRepoClone({ resolved, repo, branch = null, fetch = true, log = null, gitImpl = defaultGitImpl } = {}) {
  const lang = langOf(resolved);
  const dir = path.join(reposDirOf(resolved), repoSlug(repo));
  const say = typeof log === 'function' ? log : null;
  const bad = validateRepoArgs(repo, branch, lang);
  if (bad) return { ok: false, dir, action: 'none', error: bad.error, text: bad.text, detail: bad.text };
  if (!isRealDir(dir)) {
    if (entryExists(dir)) return unsafeDirResult(dir, lang);
    if (!ensureRealDir(reposDirOf(resolved))) return unsafeDirResult(reposDirOf(resolved), lang);
    const r = gitImpl([...AUTOCRLF_ARGS, 'clone', ...(branch ? ['--branch', String(branch)] : []), '--', String(repo).trim(), dir]);
    if (!r.ok) {
      const text = t(lang, 'machine.repo.cloneFailed', { repo: redact(repo), dir, detail: gitDetail(r) });
      return { ok: false, dir, action: 'none', error: 'clone-failed', text, detail: gitDetail(r) };
    }
    const cfg = setLocalAutocrlfFalse(dir, gitImpl);
    if (!cfg.ok && say) say(t(lang, 'machine.repo.autocrlfFailed', { dir, detail: gitDetail(cfg) }));
    return { ok: true, dir, action: 'cloned', error: null, text: null, autocrlf: cfg.ok ? 'disabled' : 'failed' };
  }
  if (!entryExists(path.join(dir, '.git'))) {
    const text = t(lang, 'machine.repo.notRepo', { dir });
    return { ok: false, dir, action: 'none', error: 'not-a-repo', text, detail: text };
  }
  if (!fetch) return { ok: true, dir, action: 'unchanged', error: null, text: null };
  const ar = ensureCloneAutocrlf({ dir, lang, gitImpl, log });
  if (!ar.ok) return ar.result;
  const status = gitImpl(['-C', dir, 'status', '--porcelain']);
  if (!status.ok) return { ...pullFailed(dir, lang, status), autocrlf: ar.autocrlf };
  if (status.stdout.trim()) {
    const text = t(lang, 'machine.repo.dirtyWorktree', { dir });
    return { ok: false, dir, action: 'none', error: 'dirty-worktree', text, detail: text, autocrlf: ar.autocrlf };
  }
  const pull = gitImpl(['-C', dir, 'pull', '--ff-only']);
  if (!pull.ok) return { ...pullFailed(dir, lang, pull), autocrlf: ar.autocrlf };
  const unchanged = /already up to date|up to date/i.test(pull.stdout);
  return { ok: true, dir, action: unchanged ? 'unchanged' : 'updated', error: null, text: null, autocrlf: ar.autocrlf };
}

/**
 * Yerinde hub (kullanıcının kendi çalışma ağacı): etkili core.autocrlf=true ise apply ile yerelde core.autocrlf=false yazar
 * ve izlenen dosyalarda yerel değişiklik yoksa ağacı HEAD baytlarıyla yeniden yazar (renormalized). Yerel değişiklik varsa
 * hiçbir şey değiştirmez ('skipped-dirty'; config de yazılmaz — aksi halde izleyen `git add -A` CRLF baytları commit ederdi).
 * Önizleme (apply:false) yalnız okur ('would-disable'). Git çalışma ağacı değilse 'not-git'. `dir` alt dizin olabilir:
 * işlemler çalışma ağacının en üst dizininde yapılır (sonuç `dir`).
 * @returns {{ action: 'disabled'|'already'|'would-disable'|'skipped-dirty'|'failed'|'not-git', changed: boolean, dir: string, renormalized?: boolean, remaining?: number, detail?: string }}
 *   renormalized:false + remaining: `reset --hard` bazı dosyaları yeniden yazamadı; kalan fark yalnız satır sonudur.
 */
function ensureByteExactCheckout({ dir, apply = false, gitImpl = defaultGitImpl } = {}) {
  const probe = gitImpl(['-C', dir, 'rev-parse', '--is-inside-work-tree', '--show-toplevel']);
  const lines = probe.ok ? String(probe.stdout || '').trim().split(/\r?\n/) : [];
  const top = lines[0] === 'true' && lines[1] ? lines[1] : null;
  if (!top) return { action: 'not-git', changed: false, dir };
  if (!conversionActive(autocrlfValue(top, gitImpl))) return { action: 'already', changed: false, dir: top };
  if (!apply) return { action: 'would-disable', changed: false, dir: top };
  const status = gitImpl(['-C', top, 'status', '--porcelain', '--untracked-files=no']);
  if (!status.ok) return { action: 'failed', changed: false, dir: top, detail: gitDetail(status) };
  if (status.stdout.trim()) return { action: 'skipped-dirty', changed: false, dir: top };
  const cfg = setLocalAutocrlfFalse(top, gitImpl);
  if (!cfg.ok) return { action: 'failed', changed: false, dir: top, detail: gitDetail(cfg) };
  const re = recheckoutHead(top, gitImpl);
  if (re.ok) return { action: 'disabled', changed: true, renormalized: true, dir: top };
  // Kısmi yeniden yazma hata sayılmaz: ağaç başlangıçta temizdi, dönüşüm kapandı; kalan farklar yalnız satır sonu
  // farkıdır ve izleyen `git add -A` bunları bayt-exact commit eder. Bu durumda .gitattributes da oluşturulur.
  const remaining = settleAfterRecheckout(top, gitImpl);
  if (remaining === null) return { action: 'failed', changed: true, dir: top, detail: gitDetail(re) };
  return { action: 'disabled', changed: true, renormalized: remaining === 0, remaining, dir: top, detail: gitDetail(re) };
}

// .gitattributes: yoksa apply'da `* -text` ile oluşturulur; varsa asla değiştirilmez, '-text' kuralı yoksa uyarı.
function inspectGitAttributes(repoDir) {
  const file = path.join(repoDir, GITATTRIBUTES_FILE);
  if (!entryExists(file)) return { state: 'create', file };
  let content = null;
  try {
    const st = lstatOrNull(file);
    if (st && st.isFile() && !st.isSymbolicLink()) content = fs.readFileSync(file, 'utf8');
  } catch { content = null; }
  return { state: content && GITATTRIBUTES_TEXT_RE.test(content) ? 'keep' : 'warn', file };
}

function byteExactBlocked(r) {
  return !!r && (r.action === 'skipped-dirty' || r.action === 'failed');
}

function unsafeDirResult(dir, lang) {
  const text = t(lang, 'machine.repo.unsafeDir', { dir });
  return { ok: false, dir, action: 'none', error: 'unsafe-dir', text, detail: text };
}

function pullFailed(dir, lang, r) {
  const text = t(lang, 'machine.repo.pullFailed', { dir, detail: gitDetail(r) });
  return { ok: false, dir, action: 'none', error: 'pull-failed', text, detail: gitDetail(r) };
}

// --- resolveHubRepo ---

/** hubRoot'un .git girdisi olan en üst dizini (hızlı yol; git yalnız bulunursa çağrılır). */
function findWorkTreeRoot(hubRoot) {
  let cur = path.resolve(hubRoot);
  for (;;) {
    if (entryExists(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * Hub deposunu çözer: hubRoot bir git çalışma ağacındaysa yerinde (in-place); değilse `repo` seçeneği veya
 * config machine.repo ile yönetilen klon (clone); ikisi de yoksa no-repo (+ hint mesaj anahtarı).
 */
function resolveHubRepo({ resolved, repo = null, gitImpl = defaultGitImpl } = {}) {
  const lang = langOf(resolved);
  const hubRoot = resolved && resolved.paths && resolved.paths.hubRoot;
  if (typeof hubRoot === 'string' && hubRoot && findWorkTreeRoot(hubRoot)) {
    const r = gitImpl(['-C', hubRoot, 'rev-parse', '--show-toplevel']);
    if (r.ok && r.stdout.trim()) {
      return { ok: true, mode: 'in-place', dir: path.resolve(r.stdout.trim()), repo: null, error: null, text: null, hint: null };
    }
  }
  const url = typeof repo === 'string' && repo.trim() ? repo.trim() : (machineConfig(resolved).repo || null);
  if (!url) {
    return { ok: false, mode: null, dir: null, repo: null, error: 'no-repo', text: t(lang, 'machine.repo.noRepo'), hint: 'machine.repo.noRepoHint' };
  }
  const bad = validateRepoArgs(url, null, lang);
  if (bad) return { ok: false, mode: 'clone', dir: null, repo: url, error: bad.error, text: bad.text, hint: null };
  return { ok: true, mode: 'clone', dir: path.join(reposDirOf(resolved), repoSlug(url)), repo: url, error: null, text: null, hint: null };
}

// --- planMirror ---

function listTree(root, { hash }) {
  const files = [];
  const skipped = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { skipped.push({ path: rel, reason: 'unreadable' }); return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const r = `${rel}/${e.name}`;
      const full = path.join(dir, e.name);
      if (e.name.startsWith('.')) { skipped.push({ path: r, reason: 'dotfile' }); continue; }
      let st;
      try { st = fs.lstatSync(full); } catch { skipped.push({ path: r, reason: 'unreadable' }); continue; }
      if (st.isSymbolicLink()) { skipped.push({ path: r, reason: 'symlink' }); continue; }
      if (st.isDirectory()) { walk(full, r); continue; }
      if (!st.isFile()) { skipped.push({ path: r, reason: 'non-regular' }); continue; }
      if (hash && st.size > MIRROR_MAX_BYTES) { skipped.push({ path: r, reason: 'too-large' }); continue; }
      let h = null;
      if (hash) {
        try { h = sha256File(full); } catch { skipped.push({ path: r, reason: 'unreadable' }); continue; }
      }
      files.push({ rel: r, size: st.size, hash: h });
    }
  };
  for (const name of [...MIRROR_AREAS, ...MIRROR_ROOT_FILES]) {
    const full = path.join(root, name);
    const st = lstatOrNull(full);
    if (!st) continue;
    if (st.isSymbolicLink()) { skipped.push({ path: name, reason: 'symlink' }); continue; }
    if (MIRROR_AREAS.includes(name)) {
      if (!st.isDirectory()) { skipped.push({ path: name, reason: 'non-regular' }); continue; }
      walk(full, name);
      continue;
    }
    if (!st.isFile()) { skipped.push({ path: name, reason: 'non-regular' }); continue; }
    if (hash && st.size > MIRROR_MAX_BYTES) { skipped.push({ path: name, reason: 'too-large' }); continue; }
    files.push({ rel: name, size: st.size, hash: hash ? sha256File(full) : null });
  }
  return { files, skipped };
}

function areaOf(rel) {
  const i = rel.indexOf('/');
  return i === -1 ? '(root)' : rel.slice(0, i);
}

function newSummary() {
  return { areas: {}, create: 0, update: 0, delete: 0, unchanged: 0, skipped: 0, bytes: 0 };
}

function bump(summary, area, kind) {
  summary[kind] += 1;
  const a = summary.areas[area] || (summary.areas[area] = { create: 0, update: 0, delete: 0, unchanged: 0 });
  a[kind] += 1;
}

/**
 * Yerel hub içeriğini (alanlar + kök dosyaları) klonla karşılaştırır: içerik hash'ine göre create/update/delete.
 * Silme yalnız mirror:true; `protect` yolları asla silinmez. Symlink, dotfile, >10 MB ve düzenli olmayanlar atlanır.
 */
function planMirror({ resolved, repoDir, mirror = false, protect = [] } = {}) {
  const hubRoot = resolved && resolved.paths && resolved.paths.hubRoot;
  const src = listTree(hubRoot, { hash: true });
  const dst = isRealDir(repoDir) ? listTree(repoDir, { hash: false }) : { files: [], skipped: [] };
  const srcRels = new Set(src.files.map((f) => f.rel));
  const dstMap = new Map(dst.files.map((f) => [f.rel, f]));
  const protectedSet = new Set(Array.isArray(protect) ? protect : []);
  const actions = [];
  const skipped = [...src.skipped];
  const summary = newSummary();
  for (const f of src.files) {
    const d = dstMap.get(f.rel);
    let kind = 'create';
    if (d) {
      if (d.size !== f.size) kind = 'update';
      else {
        try {
          kind = sha256File(path.join(repoDir, ...f.rel.split('/'))) === f.hash ? null : 'update';
        } catch { skipped.push({ path: f.rel, reason: 'unsafe-target' }); continue; }
      }
    }
    if (!kind) { bump(summary, areaOf(f.rel), 'unchanged'); continue; }
    actions.push({ path: f.rel, kind, bytes: f.size });
    summary.bytes += f.size;
    bump(summary, areaOf(f.rel), kind);
  }
  for (const f of dst.files) {
    if (srcRels.has(f.rel)) continue;
    if (protectedSet.has(f.rel)) { skipped.push({ path: f.rel, reason: 'protected' }); continue; }
    if (mirror) { actions.push({ path: f.rel, kind: 'delete', bytes: f.size }); bump(summary, areaOf(f.rel), 'delete'); }
    else skipped.push({ path: f.rel, reason: 'extra-in-repo' });
  }
  summary.skipped = skipped.length;
  return { actions, skipped, summary };
}

// --- applyMirror ---

function applyMirror(plan, { resolved, repoDir, backup = false } = {}) {
  const hubRoot = resolved && resolved.paths && resolved.paths.hubRoot;
  const backupDir = resolved && resolved.paths && resolved.paths.backupDir;
  const result = { created: 0, updated: 0, deleted: 0, failed: [], files: [], backups: [] };
  for (const a of (plan && Array.isArray(plan.actions) ? plan.actions : [])) {
    const parts = String(a.path).split('/');
    const src = path.join(hubRoot, ...parts);
    const dst = path.join(repoDir, ...parts);
    try {
      if (a.kind === 'delete') {
        const st = lstatOrNull(dst);
        if (!st) continue;
        if (!st.isFile()) throw unsafeError('unsafe-target', dst);
        if (backup) result.backups.push(backupOf(dst, a.path, backupDir));
        fs.unlinkSync(dst);
        result.deleted += 1;
        continue;
      }
      const s = lstatOrNull(src);
      if (!s || !s.isFile()) throw unsafeError('source-missing', src);
      const d = lstatOrNull(dst);
      if (d && !d.isFile()) throw unsafeError('unsafe-target', dst);
      if (backup && a.kind === 'update') result.backups.push(backupOf(dst, a.path, backupDir));
      writeFileAtomic(dst, fs.readFileSync(src));
      result[a.kind === 'create' ? 'created' : 'updated'] += 1;
      result.files.push({ path: dst, kind: a.kind });
    } catch (err) {
      result.failed.push({ path: a.path, error: (err && (err.reason || err.code)) || 'failed' });
    }
  }
  return result;
}

function unsafeError(reason, target) {
  const err = new Error(`${reason}: ${target}`);
  err.code = 'EUNSAFE';
  err.reason = reason;
  return err;
}

function backupOf(file, rel, backupDir) {
  const b = backupFile(file, { backupDir, segments: ['machine-push', ...rel.split('/')] });
  if (!b.backup) throw unsafeError(`backup-${b.status}`, file);
  return { original: file, backup: b.backup };
}

// --- setupFromState ---

function fallbackSlug(name) {
  const s = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'machine';
}

function machineModule() {
  try { return require('./machine.js'); } catch { return null; }
}

function slugOf(name) {
  const m = machineModule();
  if (m && typeof m.slugifyMachineName === 'function') return String(m.slugifyMachineName(name));
  return fallbackSlug(name);
}

function toSetupName(slug) {
  const s = String(slug || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+/, '').replace(/[-.]+$/, '');
  return isValidName(s) ? s : 'machine';
}

function namesOf(list) {
  const out = [];
  for (const item of (Array.isArray(list) ? list : [])) {
    const n = item && typeof item === 'object' ? item.name : item;
    if (isValidName(n) && !out.includes(n)) out.push(n);
  }
  return out.sort();
}

/** Makine durumundan validateSetup geçerli setup üretir: ad = makine slug'ı (geçerli setup adına sanitize). */
function setupFromState(state, { lang = 'en' } = {}) {
  const src = state || {};
  const name = src.name ? String(src.name) : 'machine';
  const setupName = toSetupName(src.slug != null ? src.slug : fallbackSlug(name));
  return validateSetup({
    name: setupName,
    description: t(lang, 'machine.repo.setupDescription', { name }),
    recommendedBy: name,
    tags: ['machine'],
    skills: namesOf(src.skills),
    agents: namesOf(src.agents),
    mcp: namesOf(src.mcp),
  }, { expectedName: setupName });
}

// --- cmdMachinePush ---

function validatePushOptions({ tag, message, lang }) {
  if (tag !== null && tag !== undefined && tag !== '') {
    const tg = String(tag);
    if (!TAG_RE.test(tg) || tg.startsWith('-')) return { error: 'invalid-tag', text: t(lang, 'machine.repo.invalidTag', { tag: tg }) };
  }
  if (message !== null && message !== undefined && /\0/.test(String(message))) {
    return { error: 'invalid-message', text: t(lang, 'machine.repo.invalidMessage') };
  }
  return null;
}

async function runUpdateStep({ resolved, updateImpl, log, err, lang, say }) {
  try {
    let code;
    if (typeof updateImpl === 'function') {
      code = await updateImpl({ resolved, apply: true, log, errorLog: err });
    } else {
      code = await require('./collection-update.js').cmdCollectionUpdate({ resolved, all: true, apply: true, log, errorLog: err });
    }
    if (Number(code || 0) !== 0) {
      err(t(lang, 'machine.repo.updateFailed', { error: `exit ${code}` }));
      return false;
    }
    say(t(lang, 'machine.repo.updateDone'));
    return true;
  } catch (e) {
    err(t(lang, 'machine.repo.updateFailed', { error: (e && e.message) || String(e) }));
    return false;
  }
}

function resolvePushTarget({ resolved, repo, apply, gitImpl, lang, log = null }) {
  const hub = resolveHubRepo({ resolved, repo, gitImpl });
  if (!hub.ok) return { ok: false, hub, error: hub.error, text: hub.text, hint: hub.hint };
  if (hub.mode === 'in-place') {
    return { ok: true, hub, repoDir: hub.dir, hubDir: resolved.paths.hubRoot, clone: null, wouldClone: false };
  }
  const repoDir = hub.dir;
  const fetch = !!apply;
  const exists = isRealDir(repoDir);
  if (!apply && !exists) return { ok: true, hub, repoDir, hubDir: repoDir, clone: null, wouldClone: true };
  const c = ensureRepoClone({ resolved, repo: hub.repo, branch: machineConfig(resolved).branch || null, fetch, gitImpl, log: apply ? log : null });
  if (!c.ok) return { ok: false, hub, error: c.error, text: c.text, hint: null };
  return { ok: true, hub, repoDir, hubDir: repoDir, clone: c, wouldClone: false };
}

function collectState({ resolved, name, now, collectImpl }) {
  if (typeof collectImpl === 'function') return collectImpl({ resolved, name, now });
  const m = machineModule();
  if (m && typeof m.collectMachineState === 'function') return m.collectMachineState({ resolved, name, now });
  return null;
}

async function saveState({ resolved, name, now, hubDir, saveImpl, log, err, lang }) {
  if (typeof saveImpl === 'function') return saveImpl({ resolved, name, apply: true, dir: hubDir, log, err, now });
  const m = machineModule();
  if (!m || typeof m.cmdMachineSave !== 'function') {
    err(t(lang, 'machine.repo.machineModuleMissing'));
    return 1;
  }
  return m.cmdMachineSave({ resolved, name, apply: true, dir: hubDir, log, err, now });
}

function currentBranch(dir, gitImpl) {
  const r = gitImpl(['-C', dir, 'symbolic-ref', '--short', 'HEAD']);
  return r.ok ? r.stdout.trim() : null;
}

function gitSteps({ repoDir, branch, commitMessage, tag, gitImpl, lang, log, err }) {
  const current = currentBranch(repoDir, gitImpl);
  if (branch && current && current !== branch) {
    err(t(lang, 'machine.repo.branchMismatch', { current, branch }));
    return { ok: false, error: 'branch-mismatch' };
  }
  const add = gitImpl(['-C', repoDir, 'add', '-A']);
  if (!add.ok) { err(t(lang, 'machine.repo.addFailed', { detail: gitDetail(add) })); return { ok: false, error: 'add-failed' }; }
  const commit = gitImpl(['-C', repoDir, 'commit', '-m', commitMessage]);
  let hash = null;
  if (commit.ok) {
    // "[master 1a2b3c4]" veya "[master (root-commit) 1a2b3c4]"
    const m = /\[[^\]]*?([0-9a-f]{7,40})\]/.exec(commit.stdout);
    hash = m ? m[1] : null;
    log(t(lang, 'machine.repo.committed', { hash: hash || 'HEAD', message: commitMessage }));
  } else if (/nothing (?:to commit|added to commit)/i.test(`${commit.stdout}\n${commit.stderr}`)) {
    log(t(lang, 'machine.repo.nothingToCommit'));
  } else {
    err(t(lang, 'machine.repo.commitFailed', { detail: gitDetail(commit) }));
    return { ok: false, error: 'commit-failed' };
  }
  if (tag) {
    const tg = gitImpl(['-C', repoDir, 'tag', '-a', tag, '-m', commitMessage]);
    if (!tg.ok) { err(t(lang, 'machine.repo.tagFailed', { detail: gitDetail(tg) })); return { ok: false, error: 'tag-failed' }; }
    log(t(lang, 'machine.repo.tagged', { tag }));
  }
  const target = branch || current;
  const push = gitImpl(['-C', repoDir, 'push', ...(tag ? ['--tags'] : []), ...(target ? ['origin', target] : [])]);
  if (!push.ok) { err(t(lang, 'machine.repo.pushFailed', { detail: gitDetail(push) })); return { ok: false, error: 'push-failed' }; }
  log(t(lang, tag ? 'machine.repo.pushedWithTags' : 'machine.repo.pushed', { branch: target || 'HEAD' }));
  return { ok: true, hash, branch: target || 'HEAD', tagged: !!tag };
}

function printPreview(v, { lang, log }) {
  log(t(lang, 'machine.repo.previewHeader', { name: v.name, mode: v.mode, dir: v.hubDir }));
  if (v.wouldClone) log(t(lang, 'machine.repo.previewClone', { repo: redact(v.repo), dir: v.repoDir }));
  log(t(lang, 'machine.repo.previewStateFile', { file: v.stateFile }));
  if (!v.includeContent) {
    log(t(lang, 'machine.repo.previewContentSkipped'));
  } else if (v.contentInPlace) {
    log(t(lang, 'machine.repo.previewContentInPlace'));
  } else {
    const s = v.plan.summary;
    log(t(lang, 'machine.repo.previewContent', { create: s.create, update: s.update, unchanged: s.unchanged, skipped: s.skipped, bytes: s.bytes }));
    printCapped(log, lang, v.plan.actions, (a) => t(lang, 'machine.repo.previewActionLine', { icon: a.kind === 'create' ? '+' : a.kind === 'update' ? '~' : '-', kind: a.kind, path: a.path, bytes: a.bytes }));
  }
  if (v.update) log(t(lang, 'machine.repo.previewUpdate'));
  if (v.setupPlan) {
    const hubJson = v.setupPlan.hubJsonExists
      ? t(lang, 'machine.repo.previewSetupHubJsonExists')
      : t(lang, 'machine.repo.previewSetupHubJson', { setup: v.setupPlan.setup.name });
    log(t(lang, 'machine.repo.previewSetup', { file: v.setupPlan.rel, hubJson }));
  }
  if (v.byteExact && v.byteExact.action === 'would-disable') log(t(lang, 'machine.repo.previewByteExactWouldDisable'));
  if (v.gitattributes && v.gitattributes.state === 'create') log(t(lang, 'machine.repo.previewGitattributes'));
  log(t(lang, 'machine.repo.previewCommit', { message: v.commitMessage }));
  if (v.tag) log(t(lang, 'machine.repo.previewTag', { tag: v.tag }));
  log(t(lang, 'machine.repo.previewPush', { branch: v.branch }));
  log(t(lang, 'machine.repo.previewHint', { name: v.name }));
}

function reportByteExact(r, { lang, say, err }) {
  if (!r) return;
  if (r.action === 'disabled' && r.renormalized === false) say(t(lang, 'machine.repo.byteExactPartial', { dir: r.dir, count: r.remaining, detail: r.detail || '' }));
  else if (r.action === 'disabled') say(t(lang, 'machine.repo.byteExactRenormalized', { dir: r.dir }));
  else if (r.action === 'skipped-dirty') err(t(lang, 'machine.repo.byteExactSkippedDirty', { dir: r.dir }));
  else if (r.action === 'failed') err(t(lang, 'machine.repo.byteExactFailed', { dir: r.dir, detail: r.detail || '' }));
}

function printCapped(log, lang, actions, render) {
  for (const a of actions.slice(0, PREVIEW_LINES)) log(render(a));
  if (actions.length > PREVIEW_LINES) log(t(lang, 'machine.repo.previewMore', { count: actions.length - PREVIEW_LINES }));
}

/**
 * machine push: makine durumunu (+ içerik/setup) hub deposuna yazar, commit + push eder. Önizleme varsayılan:
 * hiçbir dosya yazılmaz ve git çalıştırılmaz. --apply: update (--update) → depo çözümü → durum kaydı → içerik
 * yansıtma (--no-content ile atlanır) → setup + hub.json (--setup) → add/commit/tag/push; tek günlük kaydı.
 * Çıkış: 0 tamam/önizleme, 1 hata (hiçbir şey push edilmez).
 */
async function cmdMachinePush({
  resolved, name = null, apply = false, update = false, includeContent = true, setup = false,
  message = null, tag = null, json = false, log = console.log, err = console.error, now = new Date(),
  repo = null, updateImpl = null, saveImpl = null, collectImpl = null, gitImpl = defaultGitImpl,
} = {}) {
  const lang = langOf(resolved);
  const say = (text) => { if (!json) log(text); };
  const fail = (code, text, extra = {}) => {
    if (text) err(text);
    if (json) log(JSON.stringify({ ok: false, applied: !!apply, error: code, ...extra }, null, 2));
    return 1;
  };

  // 1. ad
  const machine = name !== null && name !== undefined && String(name).trim() ? String(name).trim() : (machineConfig(resolved).name || null);
  if (!machine) return fail('machine-name-required', t(lang, 'machine.repo.nameRequired'));
  const slug = slugOf(machine);
  const bad = validatePushOptions({ tag, message, lang });
  if (bad) return fail(bad.error, bad.text, { name: machine, slug });
  const commitMessage = (message !== null && message !== undefined && String(message).trim())
    ? String(message).trim()
    : t(lang, includeContent ? 'machine.repo.commitWithContent' : 'machine.repo.commitState', { name: machine });
  const tagValue = tag !== null && tag !== undefined && tag !== '' ? String(tag) : null;

  // 2. update (yalnız --apply; önizleme hiçbir şey değiştirmez)
  if (update && apply) await runUpdateStep({ resolved, updateImpl, log, err, lang, say });

  // 3. depo
  const target = resolvePushTarget({ resolved, repo, apply, gitImpl, lang, log: say });
  if (!target.ok) {
    if (target.hint) log(t(lang, target.hint));
    return fail(target.error, target.text, { name: machine, slug });
  }
  const { hub, repoDir, hubDir, wouldClone } = target;
  const stateFile = path.join(hubDir, 'machines', `${slug}.json`);
  const stateExisted = entryExists(stateFile);
  const contentInPlace = hub.mode === 'in-place';

  // 5. setup planı (durum gerekir)
  let setupPlan = null;
  if (setup) {
    const state = collectState({ resolved, name: machine, now, collectImpl });
    if (!state) return fail('state-unavailable', t(lang, 'machine.repo.machineModuleMissing'), { name: machine, slug });
    try {
      const obj = setupFromState({ ...state, slug }, { lang });
      const setupFile = path.join(hubDir, 'setups', `${obj.name}.json`);
      setupPlan = { setup: obj, setupFile, rel: toPosix(path.relative(hubDir, setupFile)), setupExisted: entryExists(setupFile), hubJsonFile: path.join(hubDir, 'hub.json'), hubJsonExists: entryExists(path.join(hubDir, 'hub.json')) };
    } catch (e) {
      return fail('setup-invalid', t(lang, 'machine.repo.setupInvalid', { error: (e && e.message) || String(e) }), { name: machine, slug });
    }
  }

  // 4/5. içerik planı (yerinde modda içerik zaten çalışma ağacında)
  const plan = (includeContent && !contentInPlace)
    ? planMirror({ resolved, repoDir, mirror: false, protect: setupPlan ? [setupPlan.rel] : [] })
    : null;
  if (setupPlan && plan && plan.actions.some((a) => a.path === 'hub.json')) setupPlan.hubJsonExists = true;

  // 4b. bayt-exact satır sonları: yerinde hub'da core.autocrlf=true → kapat + yeniden yaz (önizleme yalnız okur);
  //     .gitattributes (`* -text`) yoksa apply'da oluşturulur, varsa dokunulmaz (-text yoksa uyarı).
  const byteExact = contentInPlace ? ensureByteExactCheckout({ dir: repoDir, apply: !!apply, gitImpl }) : null;
  const gitattributes = inspectGitAttributes(repoDir);
  if (gitattributes.state === 'warn') err(t(lang, 'machine.repo.gitattributesWarn', { file: gitattributes.file }));

  const branch = machineConfig(resolved).branch || null;
  const view = {
    name: machine, slug, mode: hub.mode, repoDir, hubDir, repo: hub.repo, wouldClone, stateFile: toPosix(path.relative(hubDir, stateFile)),
    includeContent, contentInPlace, plan, setupPlan, commitMessage, tag: tagValue, update, branch: branch || 'HEAD',
    byteExact, gitattributes,
  };

  if (!apply) {
    if (json) {
      log(JSON.stringify({
        ok: true, applied: false, name: machine, slug, mode: hub.mode, dir: hubDir, repo: hub.repo ? redact(hub.repo) : null,
        wouldClone, update, stateFile: view.stateFile, content: plan ? plan.summary : null,
        actions: plan ? plan.actions : [], skipped: plan ? plan.skipped : [],
        contentInPlace, contentSkipped: includeContent ? false : true,
        setup: setupPlan ? { file: setupPlan.rel, name: setupPlan.setup.name, hubJson: setupPlan.hubJsonExists ? 'exists' : 'create' } : null,
        byteExact: byteExact ? byteExact.action : null, gitattributes: gitattributes.state,
        commitMessage, tag: tagValue, branch: view.branch,
      }, null, 2));
      return 0;
    }
    printPreview(view, { lang, log });
    return 0;
  }

  // --- apply ---
  const created = [];
  const entries = [];
  say(t(lang, 'machine.repo.appliedHeader', { name: machine, mode: hub.mode, dir: hubDir }));
  reportByteExact(byteExact, { lang, say, err });
  let gitattributesWritten = false;
  if (gitattributes.state === 'create' && !byteExactBlocked(byteExact)) {
    try {
      writeFileAtomic(gitattributes.file, GITATTRIBUTES_CONTENT);
      gitattributesWritten = true;
      created.push(gitattributes.file);
      say(t(lang, 'machine.repo.gitattributesCreated', { file: gitattributes.file }));
    } catch (e) {
      return fail('gitattributes-failed', t(lang, 'machine.repo.gitattributesWriteFailed', { path: gitattributes.file, error: (e && (e.reason || e.code || e.message)) || String(e) }), { name: machine, slug });
    }
  }
  const saved = await saveState({ resolved, name: machine, now, hubDir, saveImpl, log: say, err, lang });
  if (Number(saved || 0) !== 0) return fail('state-save-failed', t(lang, 'machine.repo.stateSaveFailed', { error: `exit ${saved}` }), { name: machine, slug });
  if (!stateExisted && entryExists(stateFile)) created.push(stateFile);
  say(t(lang, 'machine.repo.savedState', { file: view.stateFile }));

  let content = null;
  if (plan) {
    if (!plan.actions.length) {
      say(t(lang, 'machine.repo.contentUnchanged'));
      content = { created: 0, updated: 0, deleted: 0, failed: 0 };
    } else {
      const m = applyMirror(plan, { resolved, repoDir, backup: false });
      content = { created: m.created, updated: m.updated, deleted: m.deleted, failed: m.failed.length };
      say(t(lang, 'machine.repo.contentApplied', content));
      for (const f of m.failed) err(t(lang, 'machine.repo.mirrorFailed', { path: f.path, error: f.error }));
      if (m.failed.length) return fail('mirror-failed', null, { name: machine, slug, failed: m.failed });
      created.push(...m.files.filter((f) => f.kind === 'create').map((f) => f.path));
    }
  }

  let setupResult = null;
  if (setupPlan) {
    try {
      if (setupPlan.setupExisted && contentInPlace) {
        entries.push(backupOf(setupPlan.setupFile, setupPlan.rel, resolved.paths.backupDir));
      }
      writeJsonAtomic(setupPlan.setupFile, setupPlan.setup);
      if (!setupPlan.setupExisted) created.push(setupPlan.setupFile);
      say(t(lang, 'machine.repo.setupWritten', { file: setupPlan.rel }));
      setupResult = { file: setupPlan.rel, name: setupPlan.setup.name, hubJson: 'exists' };
      if (!setupPlan.hubJsonExists) {
        writeJsonAtomic(setupPlan.hubJsonFile, { version: 1, defaultSetups: [setupPlan.setup.name] });
        created.push(setupPlan.hubJsonFile);
        setupResult.hubJson = 'created';
        say(t(lang, 'machine.repo.hubJsonCreated', { file: 'hub.json', setup: setupPlan.setup.name }));
      } else {
        say(t(lang, 'machine.repo.hubJsonHint', { setup: setupPlan.setup.name }));
      }
    } catch (e) {
      return fail('setup-write-failed', t(lang, 'machine.repo.setupWriteFailed', { path: setupPlan.rel, error: (e && (e.reason || e.code || e.message)) || String(e) }), { name: machine, slug });
    }
  }

  // Tek günlük kaydı: oluşturulan yollar (backup undo kaldırır) + yerinde moddaki yedekler.
  let journal = null;
  if (created.length || entries.length) {
    journal = appendJournal({
      backupDir: resolved.paths.backupDir, command: 'machine push', entries, created, now,
      extra: { machine: machine, slug, repo: hubDir },
    });
    if (journal.ok) say(t(lang, 'machine.repo.journal', { id: journal.id, file: journal.file }));
    else err(t(lang, 'machine.repo.journalFailed', { error: journal.error }));
  }

  const g = gitSteps({ repoDir, branch, commitMessage, tag: tagValue, gitImpl, lang, log: say, err });
  if (!g.ok) return fail(g.error, null, { name: machine, slug, commit: { hash: g.hash || null, message: commitMessage }, pushed: false });
  say(t(lang, 'machine.repo.done', { name: machine, branch: g.branch }));
  if (json) {
    log(JSON.stringify({
      ok: true, applied: true, name: machine, slug, mode: hub.mode, dir: hubDir, repo: hub.repo ? redact(hub.repo) : null,
      stateFile: view.stateFile, content, setup: setupResult, update: !!update,
      byteExact: byteExact ? byteExact.action : null, gitattributes: gitattributesWritten ? 'created' : gitattributes.state,
      commit: { hash: g.hash, message: commitMessage }, tag: tagValue, branch: g.branch, pushed: true,
      journal: journal && journal.ok ? journal.id : null,
    }, null, 2));
  }
  return 0;
}

module.exports = {
  MIRROR_AREAS,
  MIRROR_ROOT_FILES,
  MIRROR_MAX_BYTES,
  defaultGitImpl,
  redact,
  repoSlug,
  ensureRepoClone,
  ensureByteExactCheckout,
  resolveHubRepo,
  planMirror,
  applyMirror,
  setupFromState,
  cmdMachinePush,
};
