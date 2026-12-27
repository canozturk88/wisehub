'use strict';
// wisehub — registry CI kapısı: catalog metadata + doctor + security + hooks + eval + deps + lock.
// Salt-okunur, çevrimdışı; CI'da 0/1 çıkış kodu üretir. Bulgu mesajları/secret değerleri yazdırılmaz.
// Güvenlik taraması setups/, profiles/ ve hub.json (updates.*) değerlerini de kapsar (bkz. security.js).
const { resolveConfig } = require('./config.js');
const { loadCatalogMetadata } = require('./catalog-meta.js');
const { collectCatalogData } = require('./site.js');
const { collectProfiles } = require('./profiles.js');
const { runDoctor } = require('./doctor.js');
const { scanSecurity } = require('./security.js');
const { collectHookDefinitions } = require('./hooks.js');
const { evaluateSkills, parseMinScore } = require('./eval.js');
const { checkDeps } = require('./deps.js');
const { readHubLock, computeOutdated } = require('./versioning.js');
const { t } = require('./messages.js');

function sanitizeLockError(err) {
  if (!err) return null;
  if (err === 'not-a-regular-file') return 'unsafe';
  if (err === 'invalid-lock') return 'invalid';
  return 'invalid-json';
}

function runRegistryGate({ resolved = resolveConfig(), strict = false, minScore = null, now = new Date() } = {}) {
  const metadata = loadCatalogMetadata({ resolved });
  const catalogData = collectCatalogData({ resolved });
  const profileNames = collectProfiles({ resolved })
    .filter((entry) => entry && entry.valid)
    .map((entry) => entry.profile.name);
  const existingKeys = new Set();
  const addKeys = (type, list) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (item && typeof item.name === 'string') existingKeys.add(`${type}/${item.name}`);
    }
  };
  addKeys('skills', catalogData.skills);
  addKeys('agents', catalogData.agents);
  addKeys('mcp', catalogData.mcp);
  addKeys('setups', catalogData.setups);
  addKeys('profiles', profileNames.map((name) => ({ name })));
  const orphans = metadata.status === 'ok'
    ? Object.keys(metadata.items).filter((key) => !existingKeys.has(key)).sort()
    : [];

  const failures = [];
  const catalogError = metadata.status === 'invalid' || metadata.status === 'unsafe'
    ? (metadata.error || metadata.status)
    : null;
  const catalogOk = !catalogError && !(strict && orphans.length > 0);
  if (metadata.status === 'invalid') failures.push('catalog-invalid');
  if (metadata.status === 'unsafe') failures.push('catalog-unsafe');
  if (!catalogError && strict && orphans.length > 0) failures.push('catalog-orphans');

  const doctor = runDoctor({ resolved });
  const doctorOk = doctor.summary.errors === 0 && !(strict && doctor.summary.warnings > 0);
  if (doctor.summary.errors > 0) failures.push('doctor-errors');
  if (strict && doctor.summary.warnings > 0) failures.push('doctor-warnings');

  const security = scanSecurity({ resolved });
  const securityOk = security.summary.high === 0 && !(strict && security.summary.medium > 0);
  if (security.summary.high > 0) failures.push('security-high');
  if (strict && security.summary.medium > 0) failures.push('security-medium');

  // Hook tanımları: çalışma dizinine bağlı göreli komut yolu reddedilir (hooks install --allow-relative olmadan kurulamaz).
  const hookRelative = collectHookDefinitions({ resolved })
    .filter((entry) => entry && entry.valid && entry.hook && entry.hook.relativeCommand)
    .map((entry) => entry.name);
  const hooksOk = hookRelative.length === 0;
  if (!hooksOk) failures.push('hooks-relative-command');

  const evalRes = evaluateSkills({ resolved });
  const threshold = minScore === null || minScore === undefined ? null : minScore;
  const below = threshold === null
    ? []
    : evalRes.skills
      .filter((skill) => skill.score < threshold)
      .map((skill) => ({ name: skill.name, score: skill.score, grade: skill.grade }));
  const evalOk = threshold === null || below.length === 0;
  if (!evalOk) failures.push('eval-below-min-score');

  const deps = checkDeps({ resolved });
  const depsOk = deps.summary.errors === 0 && !(strict && deps.summary.warnings > 0);
  if (deps.summary.errors > 0) failures.push('deps-errors');
  if (strict && deps.summary.warnings > 0) failures.push('deps-warnings');

  const lockRead = readHubLock({ resolved });
  const outdated = computeOutdated({ resolved, now });
  const lockPresent = !!(lockRead && lockRead.exists);
  const lockValid = !!(lockPresent && !lockRead.error && lockRead.lock);
  const lockOutdated = !!(outdated && outdated.outdated);
  const lockOk = lockPresent && lockValid && !lockOutdated;
  if (!lockPresent) failures.push('lock-missing');
  else if (!lockValid) failures.push('lock-invalid');
  else if (lockOutdated) failures.push('lock-outdated');

  return {
    ok: failures.length === 0,
    strict: !!strict,
    minScore: threshold,
    checks: {
      catalog: {
        ok: catalogOk,
        status: metadata.status,
        error: metadata.error || null,
        count: metadata.count,
        orphans,
      },
      doctor: {
        ok: doctorOk,
        score: doctor.score,
        grade: doctor.grade,
        errors: doctor.summary.errors,
        warnings: doctor.summary.warnings,
        infos: doctor.summary.infos,
      },
      security: {
        ok: securityOk,
        high: security.summary.high,
        medium: security.summary.medium,
        low: security.summary.low,
        filesScanned: security.summary.filesScanned,
      },
      hooks: {
        ok: hooksOk,
        relative: hookRelative,
      },
      eval: {
        ok: evalOk,
        minScore: threshold,
        average: evalRes.summary.average,
        count: evalRes.summary.count,
        below,
      },
      deps: {
        ok: depsOk,
        errors: deps.summary.errors,
        warnings: deps.summary.warnings,
      },
      lock: {
        ok: lockOk,
        present: lockPresent,
        valid: lockValid,
        outdated: lockOutdated,
        error: lockPresent ? sanitizeLockError(lockRead.error) : null,
        added: outdated && outdated.summary ? outdated.summary.added : 0,
        removed: outdated && outdated.summary ? outdated.summary.removed : 0,
        changed: outdated && outdated.summary ? outdated.summary.changed : 0,
      },
    },
    failures,
  };
}

function cmdRegistryGate({
  resolved = resolveConfig(),
  strict = false,
  minScore = null,
  json = false,
  log = console.log,
  errorLog = console.error,
  now = new Date(),
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const parsed = parseMinScore(minScore);
  if (!parsed.ok) {
    const shown = minScore === false ? '--min-score' : String(minScore);
    errorLog(t(lang, 'eval.invalidMinScore', { value: shown }));
    return 1;
  }
  const res = runRegistryGate({ resolved, strict, minScore: parsed.value, now });
  if (json) {
    log(JSON.stringify(res, null, 2));
  } else {
    const c = res.checks;
    const okLabel = t(lang, 'registry.gate.statusOk');
    const failLabel = t(lang, 'registry.gate.statusFailed');
    const statusFor = (ok) => (ok ? okLabel : failLabel);
    const lines = [
      ['catalog', c.catalog.ok, ` (${c.catalog.status}${c.catalog.error ? `: ${c.catalog.error}` : ''}${c.catalog.orphans.length ? `, orphans ${c.catalog.orphans.length}` : ''})`],
      ['doctor', c.doctor.ok, ` (${c.doctor.grade} ${c.doctor.score}, errors ${c.doctor.errors}, warnings ${c.doctor.warnings})`],
      ['security', c.security.ok, ` (high ${c.security.high}, medium ${c.security.medium}, low ${c.security.low})`],
      ['hooks', c.hooks.ok, c.hooks.ok ? ' (ok)' : ` (relative: ${c.hooks.relative.join(', ')})`],
      ['eval', c.eval.ok, ` (avg ${c.eval.average}${c.eval.minScore === null ? '' : `, min ${c.eval.minScore}`}${c.eval.below.length ? `, below ${c.eval.below.length}` : ''})`],
      ['deps', c.deps.ok, ` (errors ${c.deps.errors}, warnings ${c.deps.warnings})`],
      ['lock', c.lock.ok, ` (${c.lock.present ? (c.lock.valid ? (c.lock.outdated ? 'outdated' : 'valid') : 'invalid') : 'missing'})`],
    ];
    for (const [name, ok, detail] of lines) {
      log(t(lang, 'registry.gate.check', { name, status: statusFor(ok), detail }));
    }
    if (res.ok) log(t(lang, 'registry.gate.ok'));
    else log(t(lang, 'registry.gate.failed', { failures: res.failures.join(', ') }));
  }
  return res.ok ? 0 : 1;
}

module.exports = {
  runRegistryGate,
  cmdRegistryGate,
};
