'use strict';
// wise-skill-hub — init / harnesses / config komutları + init config üretimi.
// Sıfır bağımlılık, Node >= 18.
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('node:readline');
const { resolveConfig, resolveConfigFromUser, configPaths, LEGACY_PROTECTED, LEGACY_UPDATES } = require('./config.js');
const { BUILTIN_HARNESSES, resolveHarnesses } = require('./harnesses.js');
const { scanDir, collectState, planSync, executePlan, cmdSync } = require('./sync.js');
const { loadSetupPlan, applyInstallPlan } = require('./setup-install.js');
const { gitClone } = require('./git.js');
const { t } = require('./messages.js');

function invalidError(message) {
  const err = new Error(message);
  err.code = 'EINVALID';
  return err;
}

function cloneLegacyUpdates() {
  return Object.fromEntries(Object.entries(LEGACY_UPDATES).map(([k, v]) => [k, { ...v }]));
}

function defaultSetupLabel(name) {
  if (typeof name === 'string') return name;
  try {
    const json = JSON.stringify(name);
    return json === undefined ? String(name) : json;
  } catch {
    return String(name);
  }
}

// defaultSetup bir kaynağa işaret ediyor ama o kaynağın önbelleği yoksa ipucu için kaynak adını döndür.
function uncachedSourceOf(input, resolved) {
  if (typeof input !== 'string') return null;
  const idx = input.indexOf(':');
  if (idx <= 0) return null;
  const source = input.slice(0, idx);
  if (source === 'hub') return null;
  const sources = resolved && resolved.config && Array.isArray(resolved.config.setupSources)
    ? resolved.config.setupSources
    : [];
  if (!sources.some(s => s && s.name === source)) return null;
  if (resolved.paths && fs.existsSync(path.join(resolved.paths.sourcesDir, source))) return null;
  return source;
}

/**
 * Init config nesnesi üretir (saf).
 * @param {{ mode: 'company'|'fresh-local'|'legacy-adopt', hubRoot: string, hubUrl?: string|null, harnesses?: object|null, lang?: string|null }} opts
 */
function buildInitConfig({ mode, hubRoot, hubUrl = null, harnesses = null, lang = null } = {}) {
  if (mode === 'company') {
    return {
      version: 1,
      hub: { root: hubRoot, remote: hubUrl },
      ...(harnesses ? { harnesses } : {}),
      ...(lang ? { lang } : {}),
    };
  }
  if (mode === 'fresh-local') {
    return {
      version: 1,
      hub: { root: hubRoot },
      ...(harnesses ? { harnesses } : {}),
      ...(lang ? { lang } : {}),
    };
  }
  if (mode === 'legacy-adopt') {
    return {
      version: 1,
      hub: { root: hubRoot },
      protected: [...LEGACY_PROTECTED],
      updates: cloneLegacyUpdates(),
      lang: lang || 'tr',
      ...(harnesses ? { harnesses } : {}),
    };
  }
  throw invalidError(`Bilinmeyen init modu: ${mode}`);
}

/**
 * 6 yerleşik harness için enabled override nesnesi üretir.
 * list null/boşsa null; bilinmeyen id → EINVALID Error.
 */
function buildHarnessOverrides(list, lang = 'en') {
  if (list === null || list === undefined) return null;
  let raw;
  if (Array.isArray(list)) raw = list;
  else if (typeof list === 'string') raw = list.split(',');
  else throw invalidError(t(lang, 'init.invalidHarnessType'));

  const items = raw.map(item => String(item).trim()).filter(item => item.length > 0);
  if (items.length === 0) return null;

  const validIds = BUILTIN_HARNESSES.map(h => h.id);
  const unknown = items.filter(id => !validIds.includes(id));
  if (unknown.length > 0) {
    throw invalidError(t(lang, 'init.unknownHarness', {
      unknown: unknown.join(', '),
      valid: validIds.join(', '),
    }));
  }
  const selected = new Set(items);
  return Object.fromEntries(validIds.map(id => [id, { enabled: selected.has(id) }]));
}

function defaultPrompt(question) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      resolve(answer == null ? '' : String(answer));
    };
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.once('close', () => finish(''));
    rl.question(question, (answer) => {
      finish(answer);
      rl.close();
    });
  });
}

/**
 * init komutu: config oluşturur, onayla (veya --yes) planı uygular.
 * @param {{ hubUrl?: string|null, dir?: string|null, harnesses?: string|string[]|null, lang?: string|null, yes?: boolean }} opts
 * @param {{ homeDir?: string, gitImpl?: Function, promptImpl?: Function, log?: Function, err?: Function }} deps
 * @returns {Promise<number>}
 */
async function cmdInit(opts = {}, deps = {}) {
  const { hubUrl = null, dir = null, harnesses = null, lang = null, yes = false } = opts || {};
  const { homeDir = os.homedir(), gitImpl, promptImpl, log = console.log, err = console.error } = deps;

  // 1. Dil doğrulama
  if (lang !== null && lang !== undefined && lang !== 'tr' && lang !== 'en') {
    err(t('en', 'init.invalidLang', { lang }));
    return 1;
  }

  // 2. Harness listesi doğrulama (dosya yazılmaz / klonlanmaz)
  let harnessOverrides = null;
  try {
    harnessOverrides = buildHarnessOverrides(harnesses, lang || 'en');
  } catch (e) {
    err(t(lang || 'en', 'init.invalidHarness', { message: e.message }));
    return 1;
  }

  // 3. Mevcut config üzerine yazma yok
  const userConfigPath = configPaths({
    homeDir,
    hubRoot: path.join(homeDir, '.wise-skill-hub', 'hub'),
  }).userConfigPath;
  if (fs.existsSync(userConfigPath)) {
    err(t(lang || 'en', 'init.configExists', { path: userConfigPath }));
    return 1;
  }

  // 4. Legacy kişisel hub tespiti
  const legacyScan = scanDir(path.join(homeDir, '.agents', 'skills'));
  const hasLegacyHub = legacyScan.size > 0;

  // 5. Mod belirle
  let mode;
  let hubRoot;
  let cloned = false;
  if (hubUrl) {
    hubRoot = dir ? path.resolve(dir) : path.join(homeDir, '.wise-skill-hub', 'hub');
    if (fs.existsSync(hubRoot)) {
      let entries = null;
      try { entries = fs.readdirSync(hubRoot); } catch { entries = null; }
      if (!entries || entries.length > 0) {
        err(t(lang || 'en', 'init.dirNotEmpty', { dir: hubRoot }));
        return 1;
      }
    }
    const result = gitClone(hubUrl, hubRoot, { gitImpl });
    if (!result.ok) {
      const detail = (result.stderr && String(result.stderr).trim()) || `git clone failed (exit ${result.status})`;
      err(detail);
      return 1;
    }
    cloned = true;
    mode = 'company';
  } else if (hasLegacyHub) {
    hubRoot = path.join(homeDir, '.agents');
    mode = 'legacy-adopt';
  } else {
    hubRoot = path.join(homeDir, '.wise-skill-hub', 'hub');
    fs.mkdirSync(hubRoot, { recursive: true });
    mode = 'fresh-local';
  }

  // 6. Aday config'i yazmadan önce hub.json + lang doğrula
  const initConfig = buildInitConfig({ mode, hubRoot, hubUrl, harnesses: harnessOverrides, lang });
  try {
    resolveConfigFromUser({ homeDir, userConfig: initConfig, userConfigPath });
  } catch (e) {
    if (!e || e.code !== 'ECONFIG') throw e;
    err(t(lang || 'en', 'init.invalidHubConfig', { message: e.message }));
    if (cloned) {
      try { fs.rmSync(hubRoot, { recursive: true, force: true }); } catch {}
    }
    return 1;
  }

  if (cloned) log(t(lang || 'en', 'init.cloned', { dir: hubRoot }));
  if (mode === 'company' && hasLegacyHub) {
    log(t(lang || 'en', 'init.personalUntouched', { count: legacyScan.size }));
  }

  // 7. Config yaz
  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  fs.writeFileSync(userConfigPath, JSON.stringify(initConfig, null, 2) + '\n', 'utf8');

  // 8. Etkin dil
  const resolved = resolveConfig({ homeDir });
  const effectiveLang = resolved.config.lang;
  const T = (key, params) => t(effectiveLang, key, params);

  // 9. Harness listesi + plan
  const st = collectState(resolved);
  const { actions } = planSync({
    hub: st.hub,
    agents: st.agents,
    hubScan: st.hubScan,
    protected: new Set(resolved.config.protected),
  });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  log(T('init.plan', { count: mutating.length }));
  for (const a of mutating) log(`  ${a.kind} ${a.agent}/${a.name}`);
  const defaultSetups = resolved.config.defaultSetups || [];
  const defaultPlans = [];
  for (const name of defaultSetups) {
    const label = defaultSetupLabel(name);
    let res;
    try {
      res = loadSetupPlan({ input: name, resolved });
    } catch (e) {
      if (e && e.code === 'EINVALID') {
        log(T('init.defaultSetupMissing', { name: label }));
        continue;
      }
      throw e;
    }
    if (!res.ok) {
      log(T('init.defaultSetupMissing', { name: label }));
      const uncachedSource = uncachedSourceOf(name, resolved);
      if (uncachedSource) log(T('setup.warn.source-not-cached', { source: uncachedSource }));
      continue;
    }
    defaultPlans.push(res.plan);
    log(T('init.defaultSetups', { name, actions: res.plan.actions.length }));
    for (const a of res.plan.actions) log(`  ${a.kind} ${a.name || ''}`.trimEnd());
  }

  // 10. Onay
  if (!yes) {
    const ask = promptImpl || defaultPrompt;
    const answer = await ask(T('init.prompt'));
    if (!/^y(es)?$/i.test(String(answer == null ? '' : answer).trim())) {
      log(T('init.declined'));
      return 0;
    }
  }

  // 11. Uygula
  const { failed } = executePlan(actions, {
    hub: resolved.paths.skillsDir,
    agentsByName: st.agentsByName,
    backupDir: resolved.paths.backupDir,
    log,
  });
  let setupFailed = 0;
  let setupDone = 0;
  let hubSkillsChanged = false;
  for (const plan of defaultPlans) {
    const res = applyInstallPlan(plan, { resolved, log });
    setupFailed += res.failed.length;
    setupDone += res.done.length;
    if (res.done.some(a => a.kind === 'hub-skill-copy' || a.kind === 'hub-skill-overwrite')) {
      hubSkillsChanged = true;
    }
    log(T('init.setupSummary', { name: plan.setupName, done: res.done.length, failed: res.failed.length }));
  }
  let syncCode2 = 0;
  if (hubSkillsChanged) syncCode2 = cmdSync({ resolved, log });
  log(T('init.done', {
    failed: failed.length + setupFailed,
    count: mutating.length + setupDone,
    harnesses: st.agents.length,
  }));
  log(T('init.nextSteps'));
  return (failed.length || setupFailed || syncCode2) ? 1 : 0;
}

/**
 * Harness tablosunu satır satır (veya --json ile dizi olarak) yazar.
 */
function cmdHarnesses({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const list = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: resolved.legacy,
  });
  if (json === true) {
    log(JSON.stringify(list, null, 2));
    return;
  }
  const lang = resolved.config.lang || 'en';
  log(t(lang, 'harnesses.header'));
  for (const h of list) {
    const enabled = h.enabled ? '✓' : '—';
    const detected = h.detected ? '✓' : '—';
    const mcp = h.mcp ? h.mcp.format : '-';
    log(`  ${h.id}  enabled:${enabled}  detected:${detected}  ${h.skillsDir}  ${h.agentsDir || '-'}  ${mcp}  hooks:${h.hooks || '-'}`);
  }
}

/**
 * Etkin config'i JSON olarak yazar.
 */
function cmdConfig({ resolved = resolveConfig(), log = console.log } = {}) {
  log(JSON.stringify(resolved.config, null, 2));
}

module.exports = {
  buildInitConfig,
  buildHarnessOverrides,
  cmdInit,
  cmdHarnesses,
  cmdConfig,
};
