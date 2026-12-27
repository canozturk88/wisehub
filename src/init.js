'use strict';
// wisehub — init / harnesses / config komutları + init config üretimi.
// Sıfır bağımlılık, Node >= 22.
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('node:readline');
const { resolveConfig, resolveConfigFromUser, configPaths, LEGACY_PROTECTED, LEGACY_UPDATES, detectLocaleLang } = require('./config.js');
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
 * @param {{ mode: 'company'|'fresh-local'|'legacy-adopt', hubRoot: string, hubUrl?: string|null, harnesses?: object|null, lang?: string|null, env?: object }} opts
 */
function buildInitConfig({ mode, hubRoot, hubUrl = null, harnesses = null, lang = null, env } = {}) {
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
      // Kişisel hub benimsenirken dil açıkça verilmediyse sistem yerel ayarı yazılır (Türkçe sistemde 'tr').
      lang: lang || detectLocaleLang({ env: env === undefined ? process.env : env }),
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
 * Onay reddedilirse bu çalışmada yapılan her şey (config, klon, boş ~/.wise-skill-hub) geri alınır.
 * --dry-run: klon/yazma yok; mod, algılanan harness'ler, hub dizini ve config yolu yazılır.
 * --json: tek JSON nesnesi { mode, hubRoot, configPath, harnesses, plan, defaultSetups, applied, failed }.
 * @param {{ hubUrl?: string|null, dir?: string|null, harnesses?: string|string[]|null, lang?: string|null, yes?: boolean, dryRun?: boolean, json?: boolean }} opts
 * @param {{ homeDir?: string, gitImpl?: Function, promptImpl?: Function, log?: Function, err?: Function, env?: object }} deps
 * @returns {Promise<number>}
 */
async function cmdInit(opts = {}, deps = {}) {
  const {
    hubUrl = null, dir = null, harnesses = null, lang = null, yes = false, dryRun = false, json = false,
  } = opts || {};
  const {
    homeDir = os.homedir(), gitImpl, promptImpl, log = console.log, err = console.error, env = process.env,
  } = deps;
  const buffer = [];
  const out = json ? (...a) => buffer.push(a.join(' ')) : log;
  const result = {
    mode: null, hubRoot: null, configPath: null, harnesses: [], plan: [], defaultSetups: [], applied: 0, failed: 0,
  };
  const finish = (code) => {
    if (json) log(JSON.stringify(result, null, 2));
    return code;
  };
  let msgLang = 'en';
  const fail = (code, error, key, params) => {
    result.error = error;
    err(t(msgLang, key, params));
    return finish(code);
  };

  // 1. Dil doğrulama
  if (lang !== null && lang !== undefined && lang !== 'tr' && lang !== 'en') {
    return fail(1, 'invalid-lang', 'init.invalidLang', { lang });
  }
  const preLang = lang || 'en';
  msgLang = preLang;

  // 2. Harness listesi doğrulama (dosya yazılmaz / klonlanmaz)
  let harnessOverrides = null;
  try {
    harnessOverrides = buildHarnessOverrides(harnesses, preLang);
  } catch (e) {
    return fail(1, 'invalid-harness', 'init.invalidHarness', { message: e.message });
  }

  // 3. Mevcut config üzerine yazma yok
  const userConfigPath = configPaths({
    homeDir,
    hubRoot: path.join(homeDir, '.wise-skill-hub', 'hub'),
  }).userConfigPath;
  result.configPath = userConfigPath;
  if (fs.existsSync(userConfigPath)) {
    return fail(1, 'config-exists', 'init.configExists', { path: userConfigPath });
  }

  // 4. Legacy kişisel hub tespiti
  const legacyScan = scanDir(path.join(homeDir, '.agents', 'skills'));
  const hasLegacyHub = legacyScan.size > 0;

  // 5. Mod belirle (salt okuma: klon/yazma yok)
  let mode;
  let hubRoot;
  if (hubUrl) {
    hubRoot = dir ? path.resolve(dir) : path.join(homeDir, '.wise-skill-hub', 'hub');
    if (fs.existsSync(hubRoot)) {
      let entries = null;
      try { entries = fs.readdirSync(hubRoot); } catch { entries = null; }
      if (!entries || entries.length > 0) {
        return fail(1, 'dir-not-empty', 'init.dirNotEmpty', { dir: hubRoot });
      }
    }
    mode = 'company';
  } else if (hasLegacyHub) {
    hubRoot = path.join(homeDir, '.agents');
    mode = 'legacy-adopt';
  } else {
    hubRoot = path.join(homeDir, '.wise-skill-hub', 'hub');
    mode = 'fresh-local';
  }
  result.mode = mode;
  result.hubRoot = hubRoot;
  const initConfig = buildInitConfig({ mode, hubRoot, hubUrl, harnesses: harnessOverrides, lang, env });

  // 6. Aday config'i yazmadan önce hub.json + lang doğrula + harness algılama
  let candidate;
  try {
    candidate = resolveConfigFromUser({ homeDir, userConfig: initConfig, userConfigPath });
  } catch (e) {
    if (!e || e.code !== 'ECONFIG') throw e;
    return fail(1, 'invalid-hub-config', 'init.invalidHubConfig', { message: e.message });
  }
  result.harnesses = resolveHarnesses({
    config: candidate.config,
    paths: candidate.paths,
    homeDir: candidate.paths.home,
    legacy: false,
  }).map(h => ({ id: h.id, enabled: !!h.enabled, detected: !!h.detected }));
  const defaultSetupsOf = (r) => (r && r.config && Array.isArray(r.config.defaultSetups) ? r.config.defaultSetups : []);

  // 7. Kuru çalıştırma: hiçbir şey klonlanmaz/yazılmaz (hub.json henüz klonlanmadığı için defaultSetups boş olabilir)
  if (dryRun) {
    const list = result.harnesses.filter(h => h.detected).map(h => h.id);
    out(t(preLang, 'init2.dryRun.header'));
    out(t(preLang, 'init2.dryRun.mode', { mode }));
    out(t(preLang, 'init2.dryRun.hub', { dir: hubRoot }));
    out(t(preLang, 'init2.dryRun.config', { path: userConfigPath }));
    out(t(preLang, 'init2.dryRun.harnesses', { list: list.length ? list.join(', ') : t(preLang, 'init2.dryRun.none') }));
    result.defaultSetups = validDefaultSetupNames(defaultSetupsOf(candidate), candidate, out, preLang);
    out(t(preLang, 'init2.dryRun.defaultSetups', {
      list: result.defaultSetups.length ? result.defaultSetups.join(', ') : t(preLang, 'init2.dryRun.none'),
    }));
    return finish(0);
  }

  // 8. Klon / boş hub oluştur (bu çalışmada oluşturulanlar geri alınabilir)
  const hubBaseDir = path.join(homeDir, '.wise-skill-hub');
  const hubBaseExisted = fs.existsSync(hubBaseDir);
  const configContent = `${JSON.stringify(initConfig, null, 2)}\n`;
  let cloned = false;
  let hubCreated = false;
  const removeHubIfEmpty = () => {
    if (hubBaseExisted) return;
    try {
      if (fs.existsSync(hubBaseDir) && fs.readdirSync(hubBaseDir).length === 0) fs.rmdirSync(hubBaseDir);
    } catch { /* dokunma */ }
  };
  if (hubUrl) {
    hubCreated = !fs.existsSync(hubRoot);
    const cloneRes = gitClone(hubUrl, hubRoot, { gitImpl });
    if (!cloneRes.ok) {
      const detail = (cloneRes.stderr && String(cloneRes.stderr).trim()) || `git clone failed (exit ${cloneRes.status})`;
      result.error = 'clone-failed';
      err(detail);
      return finish(1);
    }
    cloned = true;
    try {
      candidate = resolveConfigFromUser({ homeDir, userConfig: initConfig, userConfigPath });
    } catch (e) {
      if (!e || e.code !== 'ECONFIG') throw e;
      try { fs.rmSync(hubRoot, { recursive: true, force: true }); } catch {}
      removeHubIfEmpty();
      return fail(1, 'invalid-hub-config', 'init.invalidHubConfig', { message: e.message });
    }
  } else if (mode === 'fresh-local') {
    hubCreated = !fs.existsSync(hubRoot);
    fs.mkdirSync(hubRoot, { recursive: true });
  }
  const rolledBack = [];
  const rollback = () => {
    // Config: yalnız bu çalışmada yazdığımız ve değişmemiş içerik silinir.
    try {
      if (fs.existsSync(userConfigPath) && fs.readFileSync(userConfigPath, 'utf8') === configContent) {
        fs.rmSync(userConfigPath, { force: true });
        rolledBack.push('config');
      }
    } catch { /* geri alma elinden geldiğince */ }
    if (cloned) {
      try {
        if (hubCreated) fs.rmSync(hubRoot, { recursive: true, force: true });
        else for (const name of fs.readdirSync(hubRoot)) fs.rmSync(path.join(hubRoot, name), { recursive: true, force: true });
        rolledBack.push('hub');
      } catch { /* klon silinemedi */ }
    } else if (hubCreated && mode === 'fresh-local') {
      try {
        fs.rmdirSync(hubRoot);
        hubCreated = false;
      } catch { /* boş değil: dokunma */ }
    }
    // ~/.wise-skill-hub yalnız bu çalışmada oluşturduysak ve boşsa kaldırılır.
    const baseExistedNow = fs.existsSync(hubBaseDir);
    if (!hubBaseExisted && baseExistedNow) {
      try {
        if (fs.readdirSync(hubBaseDir).length === 0) {
          fs.rmdirSync(hubBaseDir);
          rolledBack.push('dir');
        }
      } catch { /* dokunma */ }
    }
  };

  if (cloned) out(t(preLang, 'init.cloned', { dir: hubRoot }));
  if (mode === 'company' && hasLegacyHub) {
    out(t(preLang, 'init.personalUntouched', { count: legacyScan.size }));
  }

  // 9. Config yaz
  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  fs.writeFileSync(userConfigPath, configContent, 'utf8');

  // 10. Etkin dil
  const resolved = resolveConfig({ homeDir });
  const effectiveLang = resolved.config.lang;
  const T = (key, params) => t(effectiveLang, key, params);

  // 11. Sync planı + varsayılan setup adları (önizleme)
  const st = collectState(resolved);
  const { actions } = planSync({
    hub: st.hub,
    agents: st.agents,
    hubScan: st.hubScan,
    protected: new Set(resolved.config.protected),
  });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  result.plan = mutating.map(a => ({ kind: a.kind, agent: a.agent, name: a.name }));
  out(T('init.plan', { count: mutating.length }));
  for (const a of mutating) out(`  ${a.kind} ${a.agent}/${a.name}`);
  const setupNames = validDefaultSetupNames(defaultSetupsOf(resolved), resolved, out, effectiveLang);
  result.defaultSetups = setupNames;
  if (setupNames.length) out(T('init2.defaultSetupNames', { list: setupNames.join(', ') }));

  // 12. Onay: reddedilirse bu çalışmada yapılan her şey geri alınır (dosya sistemi olduğu gibi kalır)
  if (!yes) {
    const ask = promptImpl || defaultPrompt;
    const answer = await ask(T('init.prompt'));
    if (!/^y(es)?$/i.test(String(answer == null ? '' : answer).trim())) {
      rollback();
      const items = rolledBack.map(key => T(`init2.rolledBack.${key}`));
      out(T('init2.declined', { items: items.length ? items.join(', ') : '-' }));
      return finish(0);
    }
  }

  // 13. Uygula: önce sync (agent-only skill'ler hub'a taşınır), SONRA default setup planları kurulur
  const { failed } = executePlan(actions, {
    hub: resolved.paths.skillsDir,
    agentsByName: st.agentsByName,
    backupDir: resolved.paths.backupDir,
    log: out,
  });
  let setupFailed = 0;
  let setupDone = 0;
  let hubSkillsChanged = false;
  for (const name of setupNames) {
    const plan = loadSetupPlan({ input: name, resolved }).plan;
    out(T('init.defaultSetups', { name, actions: plan.actions.length }));
    for (const a of plan.actions) out(`  ${a.kind} ${a.name || ''}`.trimEnd());
    const res = applyInstallPlan(plan, { resolved, log: out });
    setupFailed += res.failed.length;
    setupDone += res.done.length;
    if (res.done.some(a => a.kind === 'hub-skill-copy' || a.kind === 'hub-skill-overwrite')) {
      hubSkillsChanged = true;
    }
    out(T('init.setupSummary', { name: plan.setupName, done: res.done.length, failed: res.failed.length }));
  }
  let syncCode2 = 0;
  if (hubSkillsChanged) syncCode2 = cmdSync({ resolved, log: out });
  result.applied = Math.max(0, mutating.length - failed.length) + setupDone;
  result.failed = failed.length + setupFailed + (syncCode2 ? 1 : 0);
  out(T('init.done', {
    failed: failed.length + setupFailed,
    count: mutating.length + setupDone,
    harnesses: st.agents.length,
  }));
  out(T('init.nextSteps'));
  return finish((failed.length || setupFailed || syncCode2) ? 1 : 0);
}

// defaultSetups adlarını doğrular; eksik/geçersiz olanları uyarıp atlar, kurulabilir adları döndürür (salt okuma).
function validDefaultSetupNames(names, resolved, out, lang) {
  const T = (key, params) => t(lang, key, params);
  const valid = [];
  for (const name of names) {
    const label = defaultSetupLabel(name);
    let res;
    try {
      res = loadSetupPlan({ input: name, resolved });
    } catch (e) {
      if (e && e.code === 'EINVALID') {
        out(T('init.defaultSetupMissing', { name: label }));
        continue;
      }
      throw e;
    }
    if (!res.ok) {
      out(T('init.defaultSetupMissing', { name: label }));
      const uncachedSource = uncachedSourceOf(name, resolved);
      if (uncachedSource) out(T('setup.warn.source-not-cached', { source: uncachedSource }));
      continue;
    }
    valid.push(name);
  }
  return valid;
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
