'use strict';
// wisehub — alt süreç çalıştırma: mümkünse shellsiz; .cmd/.bat shim'leri için doğrulanmış + önceden
// tırnaklanmış shell kullanımı; Windows'ta süreç ağacı sonlandırma. Sıfır bağımlılık, Node >= 22.
//
// Neden var: `shell: true` Windows'ta argümanları tırnaklamadan cmd.exe'ye birleştirir. Boşluklu yollar
// bölünür, `& | < > ( ) % ^ !` cmd tarafından yorumlanır (komut enjeksiyonu), ve `child.kill()` yalnız
// cmd.exe'yi öldürüp gerçek süreci bırakır. Bu modül:
//   1) çalıştırılabiliri PATH × PATHEXT üzerinden bulur; .exe ise shellsiz çalıştırır,
//   2) .cmd/.bat ise her argümanı çift tırnaklar ve güvenli olmayan karakterleri reddeder,
//   3) Windows'ta ağacı (`taskkill /T /F`) sonlandırır.

const { spawnSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const SHELL_SCRIPT_EXTS = new Set(['.cmd', '.bat']);
const DEFAULT_PATHEXT = ['.com', '.exe', '.bat', '.cmd'];
// cmd.exe içinde çift tırnak içinde bile güvenli olmayan karakterler:
// `"` tırnağı kapatır, `%` değişken açar, `^` kaçış, `!` gecikmeli açılım, CR/LF/NUL satır böler.
const UNSAFE_CMD_ARG_RE = /["%\^!\0\r\n]/;

function envLookup(env, name) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

function pathextList(env) {
  const raw = envLookup(env, 'PATHEXT');
  const list = typeof raw === 'string'
    ? raw.split(';').map((s) => s.trim().toLowerCase()).filter((s) => s.startsWith('.'))
    : [];
  return list.length ? list : DEFAULT_PATHEXT;
}

function isRegularFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isExecutableFile(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return isRegularFile(p);
  } catch {
    return false;
  }
}

/** Komutun yol ayracı içerip içermediğine bakar (göreli/mutlak yol → PATH'te aranmaz). */
function hasPathSeparator(command, platform) {
  if (/[\\/]/.test(command)) return true;
  return platform === 'win32' && /^[a-zA-Z]:/.test(command);
}

/**
 * PATH × PATHEXT (Windows) veya PATH (POSIX) üzerinden çalıştırılabilirin tam yolunu bulur.
 * Bulamazsa null. Sonuç bir dosya yolu olduğundan shellsiz spawn için doğrudan kullanılabilir.
 */
function resolveExecutable(command, { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string') return null;
  const cmd = command.trim().replace(/^"(.*)"$/, '$1');
  if (!cmd) return null;
  const win = platform === 'win32';
  const exts = win ? pathextList(env) : [];
  if (hasPathSeparator(cmd, platform)) {
    // Açık yol verildiyse önce birebir, sonra PATHEXT varyantları.
    for (const name of [cmd, ...exts.map((ext) => `${cmd}${ext}`)]) {
      const full = path.resolve(name);
      if (win ? isRegularFile(full) : isExecutableFile(full)) return full;
    }
    return null;
  }
  const rawPath = envLookup(env, 'PATH');
  const dirs = (typeof rawPath === 'string' ? rawPath.split(win ? ';' : ':') : [])
    .map((rawDir) => rawDir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir && !dir.includes('%'));
  if (!win) {
    for (const dir of dirs) {
      const full = path.join(dir, cmd);
      if (isExecutableFile(full)) return full;
    }
    return null;
  }
  // Windows: önce TÜM PATH dizinlerinde PATHEXT varyantları aranır (.cmd/.exe/…), en son uzantısız ad.
  // Node kurulumunda uzantısız `npm`/`npx` dosyaları Git Bash için POSIX shim'idir; CreateProcess
  // bunları çalıştıramaz (ENOENT). Uzantısız ad yalnız hiçbir varyant yoksa son çare olarak döner.
  for (const ext of exts) {
    for (const dir of dirs) {
      const full = path.join(dir, cmd + ext);
      if (isRegularFile(full)) return full;
    }
  }
  for (const dir of dirs) {
    const full = path.join(dir, cmd);
    if (isRegularFile(full)) return full;
  }
  return null;
}

/** Çözümlenmiş dosyanın türü: 'script' (.cmd/.bat), 'exe' veya 'binary'. */
function executableKind(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (SHELL_SCRIPT_EXTS.has(ext)) return 'script';
  return ext === '.exe' || ext === '.com' ? 'exe' : 'binary';
}

/** cmd.exe için güvenli argüman: çift tırnak içinde verilir; güvenli olmayan karakter varsa null. */
function cmdQuoteArg(arg) {
  const s = String(arg);
  if (UNSAFE_CMD_ARG_RE.test(s)) return null;
  return `"${s}"`;
}

/** Komut + argümanları cmd.exe'ye güvenli tek satıra çevirir; güvenli değilse null. */
function buildShellLine(file, args) {
  const quoted = [file, ...(Array.isArray(args) ? args : [])].map(cmdQuoteArg);
  if (quoted.some((q) => q === null)) return null;
  return quoted.join(' ');
}

// encoding verilmeyen spawnSync Buffer döndürür; 'inherit' stdio'da null olur. Her durumda metin.
function outputText(value) {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return '';
}

function normalizeResult(r) {
  const error = r && r.error ? (r.error.code || r.error.message || String(r.error)) : null;
  const status = r && typeof r.status === 'number' ? r.status : null;
  return {
    ok: !!r && !r.error && status === 0,
    status,
    signal: (r && r.signal) || null,
    stdout: outputText(r && r.stdout),
    stderr: outputText(r && r.stderr),
    error,
    timedOut: !!(r && r.error && r.error.code === 'ETIMEDOUT'),
  };
}

function spawnOptions(options = {}) {
  const { cwd, env, encoding, input, timeout, stdio, windowsHide } = options;
  const out = { windowsHide: windowsHide !== false };
  if (cwd !== undefined) out.cwd = cwd;
  if (env !== undefined) out.env = env;
  if (encoding !== undefined) out.encoding = encoding;
  if (input !== undefined) out.input = input;
  if (timeout !== undefined) out.timeout = timeout;
  if (stdio !== undefined) out.stdio = stdio;
  return out;
}

/**
 * Komutu güvenli çalıştırır (senkron). windowsVerbatimArguments/shell detaylarını gizler.
 * Sonuç: { ok, status, signal, stdout, stderr, error, timedOut }.
 * Argümanlar shellsiz yola düşemeyecek kadar riskliyse hiç çalıştırmaz: { ok:false, error:'unsafe-shell-args' }.
 */
function runSync(command, args, options = {}) {
  const argv = (Array.isArray(args) ? args : []).map((a) => String(a));
  const opts = spawnOptions(options);
  if (process.platform !== 'win32') {
    return normalizeResult(spawnSync(String(command), argv, opts));
  }
  const resolved = resolveExecutable(String(command), { env: options.env || process.env });
  if (resolved) {
    if (executableKind(resolved) === 'script') {
      const line = buildShellLine(resolved, argv);
      if (line === null) return { ok: false, status: null, signal: null, stdout: '', stderr: '', error: 'unsafe-shell-args', timedOut: false };
      return normalizeResult(spawnSync(line, [], { ...opts, shell: true }));
    }
    return normalizeResult(spawnSync(resolved, argv, opts));
  }
  // PATH'te bulunamadı: eski davranış için cmd'nin aramasına bırak — ama yalnız güvenli argümanlarla.
  const line = buildShellLine(String(command), argv);
  if (line === null) return { ok: false, status: null, signal: null, stdout: '', stderr: '', error: 'unsafe-shell-args', timedOut: false };
  return normalizeResult(spawnSync(line, [], { ...opts, shell: true }));
}

/**
 * Kullanıcının verdiği komut dizisini platform kabuğunda olduğu gibi çalıştırır (tırnaklar kabuk tarafından
 * yorumlanır). Yalnız açık kullanıcı onayı gereken komutlar için (`apply --update <id>` gibi).
 */
function runShell(commandString, options = {}) {
  const cmd = typeof commandString === 'string' ? commandString.trim() : '';
  if (!cmd) return { ok: false, status: null, signal: null, stdout: '', stderr: '', error: 'empty-command', timedOut: false };
  const opts = spawnOptions(options);
  if (process.platform === 'win32') return normalizeResult(spawnSync(cmd, [], { ...opts, shell: true }));
  return normalizeResult(spawnSync('/bin/sh', ['-c', cmd], opts));
}

/**
 * Asenkron spawn (runSync ile aynı güvenlik kuralları). Sonuç: { child, error, kind, file }.
 * Güvenli olmayan argümanlar için child = null, error = 'unsafe-shell-args' (hiçbir şey başlatılmaz).
 */
function spawnAsync(command, args, options = {}) {
  const argv = (Array.isArray(args) ? args : []).map((a) => String(a));
  const opts = spawnOptions(options);
  const failure = (error) => ({ child: null, error, kind: null, file: null });
  try {
    if (process.platform !== 'win32') {
      return { child: spawn(String(command), argv, opts), error: null, kind: 'binary', file: String(command) };
    }
    const resolved = resolveExecutable(String(command), { env: options.env || process.env });
    if (resolved) {
      const kind = executableKind(resolved);
      if (kind === 'script') {
        const line = buildShellLine(resolved, argv);
        if (line === null) return failure('unsafe-shell-args');
        return { child: spawn(line, [], { ...opts, shell: true }), error: null, kind, file: resolved };
      }
      return { child: spawn(resolved, argv, opts), error: null, kind, file: resolved };
    }
    const line = buildShellLine(String(command), argv);
    if (line === null) return failure('unsafe-shell-args');
    return { child: spawn(line, [], { ...opts, shell: true }), error: null, kind: 'unresolved', file: String(command) };
  } catch (err) {
    return failure((err && err.code) || 'spawn-failed');
  }
}

/**
 * Süreci (Windows'ta tüm ağacı) sonlandırır. Shell arkasında başlatılmış bir sunucu olsa da ölür.
 * Sonuç: { ok, method: 'tree'|'kill'|'none' }.
 */
function killTree(child) {
  if (!child || typeof child.kill !== 'function') return { ok: false, method: 'none' };
  if (process.platform === 'win32' && Number.isInteger(child.pid)) {
    const taskkill = resolveExecutable('taskkill') || 'taskkill';
    const r = spawnSync(taskkill, ['/pid', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
    if (r && r.status === 0) return { ok: true, method: 'tree' };
    try { child.kill(); } catch { /* zaten kapalı */ }
    return { ok: false, method: 'kill' };
  }
  try {
    child.kill('SIGTERM');
    return { ok: true, method: 'kill' };
  } catch {
    return { ok: false, method: 'none' };
  }
}

/** stdio kanallarını kapatır; hayatta kalan torun süreçler event loop'u açık tutamaz. */
function destroyPipes(child) {
  if (!child) return;
  for (const name of ['stdin', 'stdout', 'stderr']) {
    const s = child[name];
    if (s && typeof s.destroy === 'function') {
      try { s.destroy(); } catch { /* zaten kapalı */ }
    }
  }
}

module.exports = {
  UNSAFE_CMD_ARG_RE,
  resolveExecutable,
  executableKind,
  cmdQuoteArg,
  buildShellLine,
  runSync,
  runShell,
  spawnAsync,
  killTree,
  destroyPipes,
};
