'use strict';
// wisehub — registry istek maliyeti: hub parmak izi (sınırlı stat taraması) + kısa TTL'li memo.
// buildRegistry tüm hub'ı tarar (doctor/security/eval/deps/lock); her istekte çalışması pahalıdır.
// Parmak izi: hub kökünde sınırlı (names + mtimeMs + size) stat taraması → sha256. Gizli dizinler
// (.git) tarayıcılar gibi atlanır. Memo: aynı parmak izi + TTL içinde aynı sonucu döner.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_SWEEP_ENTRIES = 5000;
const DEFAULT_TTL_MS = 2000;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function sweepDir(dir, base, out, budget) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.count >= budget) {
      out.truncated = true;
      return;
    }
    // Gizli dizinler (.git vb.) çıktıyı etkilemez; tarayıcılar da atlar.
    if (entry.isDirectory() && entry.name.startsWith('.')) continue;
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      out.parts.push(`${rel}|L`);
      out.count += 1;
      continue;
    }
    if (entry.isDirectory()) {
      sweepDir(path.join(dir, entry.name), rel, out, budget);
      continue;
    }
    if (!entry.isFile()) continue;
    const st = lstatOrNull(path.join(dir, entry.name));
    if (!st) continue;
    out.parts.push(`${rel}|${st.mtimeMs}|${st.size}`);
    out.count += 1;
  }
}

/** Hub kökünün ucuz parmak izi: { key, count, truncated }. */
function hubFingerprint({ resolved, budget = MAX_SWEEP_ENTRIES } = {}) {
  const root = resolved && resolved.paths && typeof resolved.paths.hubRoot === 'string' ? resolved.paths.hubRoot : '';
  if (!root) return { key: 'no-hub', count: 0, truncated: false };
  const out = { parts: [], count: 0, truncated: false };
  sweepDir(root, '', out, budget);
  out.parts.sort();
  const hash = crypto.createHash('sha256').update(out.parts.join('\n'), 'utf8').digest('hex').slice(0, 32);
  return { key: `${hash}:${out.count}:${out.truncated ? 1 : 0}`, count: out.count, truncated: out.truncated };
}

/**
 * Tek girişli memo: { get(resolved, build, now), peek(resolved, now), invalidate(), stats() }.
 * get: parmak izi aynı ve TTL taze → cached; aksi halde build() çağırıp saklar.
 */
function createRegistryCache({ ttlMs = DEFAULT_TTL_MS } = {}) {
  const ttl = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : DEFAULT_TTL_MS;
  let entry = null;
  const counters = { hits: 0, misses: 0, builds: 0 };
  const fresh = (fp, ms) => !!entry && entry.key === fp.key && (ms - entry.at) <= ttl;
  return {
    get(resolved, build, now = new Date()) {
      const fp = hubFingerprint({ resolved });
      const ms = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getTime() : Date.now();
      if (fresh(fp, ms)) {
        counters.hits += 1;
        return { value: entry.value, fingerprint: fp, cached: true };
      }
      counters.misses += 1;
      const value = build();
      counters.builds += 1;
      entry = { key: fp.key, value, at: ms };
      return { value, fingerprint: fp, cached: false };
    },
    // Taze giriş varsa döner; yoksa null (build çağırmaz).
    peek(resolved, now = new Date()) {
      const fp = hubFingerprint({ resolved });
      const ms = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getTime() : Date.now();
      return fresh(fp, ms) ? entry.value : null;
    },
    invalidate() {
      entry = null;
    },
    stats() {
      return { ...counters, ttlMs: ttl, cached: !!entry };
    },
  };
}

module.exports = {
  MAX_SWEEP_ENTRIES,
  DEFAULT_TTL_MS,
  hubFingerprint,
  createRegistryCache,
};
