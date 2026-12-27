'use strict';
// Test guard: preload with NODE_OPTIONS=--require to block filesystem mutations outside allowed roots.
// Reads are allowed everywhere; writes/deletes/renames/links are only allowed under WSH_GUARD_ALLOW.
const fs = require('fs');
const path = require('path');

const origAppendFileSync = fs.appendFileSync;
const logFile = process.env.WSH_GUARD_LOG || '';

// Gerçek yola çözümleme: hedefin var olan en yakın üst dizinini realpath yapar. macOS'ta geçici dizin
// (/var/…) bir symlink'tir (/private/var/…); gerçek yola çözülmüş yazma hedefleri ile izinli kökün
// aynı yerde karşılaştırılması için iki tarafa da uygulanır. Yolun ortasındaki symlink'ler de çözülür,
// böylece symlink'li bir dizin aracılığıyla dışarıya yazmak yine engellenir.
function canonical(p) {
  let dir = path.dirname(p);
  let rest = path.basename(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), rest);
    } catch { /* üst dizin yok: bir yukarı çık */ }
    const parent = path.dirname(dir);
    if (parent === dir) return p;
    rest = path.join(path.basename(dir), rest);
    dir = parent;
  }
}

const allowed = (process.env.WSH_GUARD_ALLOW || '')
  .split(path.delimiter)
  .filter(Boolean)
  .map((p) => canonical(path.resolve(p)));

function inside(p) {
  if (typeof p !== 'string' && !(p instanceof URL) && !Buffer.isBuffer(p)) return true;
  let raw = p instanceof URL ? p.pathname : (Buffer.isBuffer(p) ? p.toString() : p);
  if (process.platform === 'win32' && raw.startsWith('\\\\?\\')) raw = raw.slice(4);
  if (!raw) return false;
  const resolved = canonical(path.resolve(raw));
  return allowed.some((root) => {
    const rel = path.relative(root, resolved);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

function violation(fn, p) {
  const msg = `WSH_GUARD ${fn} blocked: ${String(p)}`;
  if (logFile) {
    try { origAppendFileSync(logFile, msg + '\n'); } catch { /* ignore */ }
  }
  const err = new Error(msg);
  err.code = 'WSH_GUARD';
  throw err;
}

function wrap(fn, argIndexes) {
  const orig = fs[fn];
  if (typeof orig !== 'function') return;
  fs[fn] = function (...args) {
    for (const idx of argIndexes) {
      const value = args[idx];
      if ((typeof value === 'string' || value instanceof URL || Buffer.isBuffer(value)) && !inside(value)) {
        violation(fn, value);
      }
    }
    return orig.apply(fs, args);
  };
}

for (const fn of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'rmdirSync', 'chmodSync', 'truncateSync']) {
  wrap(fn, [0]);
}
wrap('renameSync', [0, 1]);
wrap('copyFileSync', [1]);
wrap('cpSync', [1]);
wrap('symlinkSync', [1]);
wrap('linkSync', [1]);

{
  const orig = fs.createWriteStream;
  if (typeof orig === 'function') {
    fs.createWriteStream = function (p, ...rest) {
      if ((typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) && !inside(p)) violation('createWriteStream', p);
      return orig.call(fs, p, ...rest);
    };
  }
}

{
  const orig = fs.openSync;
  if (typeof orig === 'function') {
    fs.openSync = function (p, flags, ...rest) {
      const writeish = typeof flags === 'number'
        ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)) !== 0
        : /[wa+]/.test(typeof flags === 'string' ? flags : '');
      if (writeish && !inside(p)) violation('openSync', p);
      return orig.call(fs, p, flags, ...rest);
    };
  }
}

try {
  const ap = fs.promises;
  for (const fn of ['writeFile', 'appendFile', 'mkdir', 'rm', 'unlink', 'rmdir', 'rename', 'copyFile', 'cp', 'chmod', 'truncate']) {
    const orig = ap[fn];
    if (typeof orig !== 'function') continue;
    ap[fn] = function (...args) {
      const idxs = fn === 'rename' ? [0, 1] : ((fn === 'copyFile' || fn === 'cp') ? [1] : [0]);
      for (const idx of idxs) {
        const value = args[idx];
        if ((typeof value === 'string' || value instanceof URL || Buffer.isBuffer(value)) && !inside(value)) {
          violation('promises.' + fn, value);
        }
      }
      return orig.apply(ap, args);
    };
  }
} catch { /* ignore */ }
