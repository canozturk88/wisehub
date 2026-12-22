'use strict';
// wise-skill-hub — git modülü: clone/pull sarmalayıcıları + hub pull komutu.
// Sıfır bağımlılık, Node >= 22.
const { spawnSync } = require('child_process');
const { resolveConfig } = require('./config.js');
const { cmdSync } = require('./sync.js');
const { t } = require('./messages.js');

function defaultGitImpl(args, opts = {}) {
  return spawnSync('git', args, { encoding: 'utf8', ...opts });
}

// spawnSync sonucunu ortak { ok, status, stderr, stdout } şekline normalize et.
// spawnSync error alanı doluysa (ör. git yoksa) status null + hata mesajı stderr'e yazılır.
function normalizeResult(result) {
  if (result && result.error) {
    const message = result.error.message ? result.error.message : String(result.error);
    return { ok: false, status: null, stderr: String(message), stdout: '' };
  }
  const status = result && typeof result.status === 'number' ? result.status : null;
  return {
    ok: status === 0,
    status,
    stderr: (result && result.stderr) || '',
    stdout: (result && result.stdout) || '',
  };
}

function gitClone(url, dir, { branch = null, gitImpl = defaultGitImpl } = {}) {
  const args = ['clone', ...(branch ? ['--branch', branch] : []), url, dir];
  return normalizeResult(gitImpl(args));
}

function gitPull(dir, { gitImpl = defaultGitImpl } = {}) {
  return normalizeResult(gitImpl(['-C', dir, 'pull', '--ff-only']));
}

function cmdHubPull({
  resolved = resolveConfig(),
  noSync = false,
  verifySignature = false,
  keyFile = null,
  gitImpl,
  syncImpl,
  verifyImpl,
  log = console.log,
  err = console.error,
} = {}) {
  const lang = (resolved.config && resolved.config.lang) || 'en';
  const result = gitPull(resolved.paths.hubRoot, { gitImpl });
  if (!result.ok) {
    const detail = result.stderr || `git pull başarısız (status ${result.status})`;
    err(t(lang, 'hubPull.failed', { message: detail }));
    return 1;
  }
  log(t(lang, 'hubPull.done', { root: resolved.config.hub.root }));
  if (verifySignature) {
    const verified = typeof verifyImpl === 'function'
      ? verifyImpl({ resolved, keyFile })
      : require('./signing.js').verifyHubSignatures({ resolved, keyFile });
    if (!verified || !verified.ok) {
      const errors = verified && Array.isArray(verified.errors) && verified.errors.length > 0
        ? verified.errors.join(', ')
        : 'signature-invalid';
      err(t(lang, 'hubPull.verifyFailed', { errors }));
      return 1;
    }
    log(t(lang, 'hubPull.verified', { keyId: verified.keyId || '-' }));
  }
  if (noSync) return 0;
  return syncImpl ? syncImpl(resolved) : cmdSync({ resolved, log });
}

module.exports = { defaultGitImpl, gitClone, gitPull, cmdHubPull };
