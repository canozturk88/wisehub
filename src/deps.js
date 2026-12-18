'use strict';
// wise-skill-hub — bağımlılık bildirimleri (skills/<name>/deps.json) motoru + deps komutları.
// Sıfır bağımlılık, Node >= 18. Yalnız okur; env değerleri asla okunmaz/yazdırılmaz.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { resolveExecutable } = require('./mcp-doctor.js');
const { isValidName } = require('./setups.js');
const { isValidRange, satisfiesRange, readSkillVersion } = require('./versioning.js');
const { t } = require('./messages.js');

const DEPS_FILE = 'deps.json';
const DEPS_VERSION = 1;

const COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEP_FIELDS = ['skills', 'agents', 'mcp', 'commands', 'env'];
const ALLOWED_KEYS = ['version', ...DEP_FIELDS, 'skillRanges'];
const SEVERITY_RANK = { error: 0, warn: 1 };

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function depsError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function emptyDeps() {
  return { version: DEPS_VERSION, skills: [], agents: [], mcp: [], commands: [], env: [] };
}

function validateDeps(raw, { lang = 'en' } = {}) {
  const msg = (key, params) => t(lang, `deps.validation.${key}`, params || {});
  if (!isPlainObject(raw)) return { ok: false, error: msg('not-object') };
  if (raw.version !== DEPS_VERSION) {
    return { ok: false, error: msg('version', { version: DEPS_VERSION }) };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.includes(key)) {
      return { ok: false, error: msg('unknown-field', { field: JSON.stringify(key) }) };
    }
  }
  const specs = {
    skills: { valid: isValidName, labelKey: 'label.skills' },
    agents: { valid: isValidName, labelKey: 'label.agents' },
    mcp: { valid: isValidName, labelKey: 'label.mcp' },
    commands: { valid: (v) => COMMAND_RE.test(v), labelKey: 'label.commands' },
    env: { valid: (v) => ENV_RE.test(v), labelKey: 'label.env' },
  };
  const deps = { version: DEPS_VERSION };
  for (const field of DEP_FIELDS) {
    const value = raw[field];
    if (value !== undefined) {
      if (!Array.isArray(value)) {
        return { ok: false, error: msg('not-array', { field }) };
      }
      for (const item of value) {
        if (typeof item !== 'string' || !specs[field].valid(item)) {
          return {
            ok: false,
            error: msg('invalid-entry', {
              field,
              label: msg(specs[field].labelKey),
              value: JSON.stringify(item),
            }),
          };
        }
      }
    }
    deps[field] = value === undefined
      ? []
      : [...new Set(value)].sort(compareStrings);
  }
  if (raw.skillRanges !== undefined) {
    if (!isPlainObject(raw.skillRanges)) {
      return { ok: false, error: msg('range-not-object') };
    }
    const skillSet = new Set(deps.skills);
    const ranges = {};
    for (const key of Object.keys(raw.skillRanges).sort(compareStrings)) {
      const range = raw.skillRanges[key];
      if (!isValidName(key)) {
        return { ok: false, error: msg('invalid-entry', { field: 'skillRanges', label: msg('label.skills'), value: JSON.stringify(key) }) };
      }
      if (typeof range !== 'string' || !isValidRange(range)) {
        return { ok: false, error: msg('range-invalid', { name: key, value: JSON.stringify(range) }) };
      }
      if (!skillSet.has(key)) {
        return { ok: false, error: msg('range-without-skill', { name: key }) };
      }
      ranges[key] = range.trim();
    }
    if (Object.keys(ranges).length > 0) deps.skillRanges = ranges;
  }
  return { ok: true, deps };
}

function listSkillDirs(resolved) {
  const skillsDir = resolved && resolved.paths ? resolved.paths.skillsDir : null;
  if (typeof skillsDir !== 'string') return [];
  const dirStat = lstatOrNull(skillsDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    const st = lstatOrNull(path.join(skillsDir, entry.name));
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    names.push(entry.name);
  }
  return names.sort(compareStrings);
}

function listHubFiles(dir, ext) {
  if (typeof dir !== 'string') return [];
  const dirStat = lstatOrNull(dir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!entry || entry.isSymbolicLink() || !entry.isFile()) continue;
    if (entry.name.startsWith('.')) continue;
    if (!entry.name.endsWith(ext)) continue;
    const st = lstatOrNull(path.join(dir, entry.name));
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    names.push(entry.name.slice(0, -ext.length));
  }
  return names.sort(compareStrings);
}

function collectDeps({ resolved = resolveConfig() } = {}) {
  const out = [];
  const skillsDir = resolved && resolved.paths ? resolved.paths.skillsDir : null;
  if (typeof skillsDir !== 'string') return [];
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  for (const skill of listSkillDirs(resolved)) {
    const full = path.join(skillsDir, skill, DEPS_FILE);
    // Symlink/junction veya düzenli dosya olmayan deps.json asla açılmaz/okunmaz.
    const st = lstatOrNull(full);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    const read = loadJsonFile(full);
    if (!read.exists) continue;
    const file = `skills/${skill}/${DEPS_FILE}`;
    if (read.error) {
      // Parse hataları ham içerik parçası içerebildiğinden genel, yerelleştirilmiş mesaj kullanılır.
      out.push({ skill, file, valid: false, deps: null, error: t(lang, 'deps.validation.invalid-json') });
      continue;
    }
    const validated = validateDeps(read.value, { lang });
    if (!validated.ok) {
      out.push({ skill, file, valid: false, deps: null, error: validated.error });
      continue;
    }
    out.push({ skill, file, valid: true, deps: validated.deps, error: null });
  }
  return out;
}

// Stack dilimini en küçük isim başa gelecek şekilde döndür, ilk elemanı sona ekle.
function canonicalCycle(slice) {
  let minIdx = 0;
  for (let i = 1; i < slice.length; i++) {
    if (slice[i] < slice[minIdx]) minIdx = i;
  }
  const rotated = slice.slice(minIdx).concat(slice.slice(0, minIdx));
  return rotated.concat(rotated[0]);
}

function checkDeps({
  resolved = resolveConfig(),
  env = process.env,
  platform = process.platform,
  commandExists,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const safeEnv = env && typeof env === 'object' ? env : {};
  const hubSkills = listSkillDirs(resolved);
  const hubSkillSet = new Set(hubSkills);
  const agentSet = new Set(listHubFiles(resolved.paths.agentsDir, '.md'));
  const mcpSet = new Set(listHubFiles(resolved.paths.mcpDir, '.json'));

  const commandCheck = typeof commandExists === 'function'
    ? (cmd) => Boolean(commandExists(cmd, safeEnv, platform))
    : (cmd) => Boolean(resolveExecutable(cmd, { env: safeEnv, platform }));

  const entries = collectDeps({ resolved });
  const issues = [];
  const depsBySkill = new Map();
  let declarations = 0;

  for (const entry of entries) {
    const skill = entry.skill;
    if (!entry.valid) {
      issues.push({
        severity: 'error',
        code: 'deps.invalid',
        skill,
        target: null,
        message: t(lang, 'deps.msg.invalid', { skill, detail: entry.error }),
      });
      continue;
    }
    declarations++;
    depsBySkill.set(skill, entry.deps);
    for (const name of entry.deps.skills) {
      if (!hubSkillSet.has(name)) {
        issues.push({
          severity: 'error',
          code: 'deps.missing-skill',
          skill,
          target: name,
          message: t(lang, 'deps.msg.missing-skill', { skill, name }),
        });
      }
    }
    for (const name of entry.deps.agents) {
      if (!agentSet.has(name)) {
        issues.push({
          severity: 'error',
          code: 'deps.missing-agent',
          skill,
          target: name,
          message: t(lang, 'deps.msg.missing-agent', { skill, name }),
        });
      }
    }
    for (const name of entry.deps.mcp) {
      if (!mcpSet.has(name)) {
        issues.push({
          severity: 'error',
          code: 'deps.missing-mcp',
          skill,
          target: name,
          message: t(lang, 'deps.msg.missing-mcp', { skill, name }),
        });
      }
    }
    for (const cmd of entry.deps.commands) {
      if (!commandCheck(cmd)) {
        issues.push({
          severity: 'warn',
          code: 'deps.command-not-found',
          skill,
          target: cmd,
          message: t(lang, 'deps.msg.command-not-found', { skill, command: cmd }),
        });
      }
    }
    for (const name of entry.deps.env) {
      const value = safeEnv[name];
      const present = typeof value === 'string' && value.trim() !== '';
      if (!present) {
        issues.push({
          severity: 'warn',
          code: 'deps.env-missing',
          skill,
          target: name,
          message: t(lang, 'deps.msg.env-missing', { skill, name }),
        });
      }
    }
    const ranges = entry.deps.skillRanges && typeof entry.deps.skillRanges === 'object' ? entry.deps.skillRanges : {};
    for (const depName of Object.keys(ranges).sort(compareStrings)) {
      if (!hubSkillSet.has(depName)) continue;
      const range = ranges[depName];
      const actual = readSkillVersion(resolved.paths.skillsDir, depName);
      if (!actual) {
        issues.push({
          severity: 'warn',
          code: 'deps.missing-version',
          skill,
          target: depName,
          message: t(lang, 'deps.msg.missing-version', { skill, target: depName, range }),
        });
      } else if (!satisfiesRange(actual, range)) {
        issues.push({
          severity: 'error',
          code: 'deps.version-unsatisfied',
          skill,
          target: depName,
          message: t(lang, 'deps.msg.version-unsatisfied', { skill, target: depName, version: actual, range }),
        });
      }
    }
  }

  // Hub'da var olan skill'ler arasında, sıralı komşularla DFS ile döngüleri bul.
  const adjacency = new Map();
  for (const skill of hubSkills) {
    const deps = depsBySkill.get(skill);
    const targets = deps ? deps.skills.filter((s) => hubSkillSet.has(s)) : [];
    adjacency.set(skill, targets.slice().sort(compareStrings));
  }
  const visited = new Set();
  const onStack = new Set();
  const stack = [];
  const cycles = [];
  const cycleKeys = new Set();
  const dfs = (node) => {
    visited.add(node);
    onStack.add(node);
    stack.push(node);
    for (const next of adjacency.get(node) || []) {
      if (onStack.has(next)) {
        const cycle = canonicalCycle(stack.slice(stack.indexOf(next)));
        const key = cycle.join(' -> ');
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key);
          cycles.push(cycle);
        }
      } else if (!visited.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    onStack.delete(node);
  };
  for (const skill of hubSkills) {
    if (!visited.has(skill)) dfs(skill);
  }
  cycles.sort((a, b) => compareStrings(a.join(' -> '), b.join(' -> ')));
  for (const cycle of cycles) {
    const key = cycle.join(' -> ');
    issues.push({
      severity: 'error',
      code: 'deps.cycle',
      skill: cycle[0],
      target: key,
      message: t(lang, 'deps.msg.cycle', { cycle: key }),
    });
  }

  issues.sort((a, b) => {
    const ra = SEVERITY_RANK[a.severity] === undefined ? 9 : SEVERITY_RANK[a.severity];
    const rb = SEVERITY_RANK[b.severity] === undefined ? 9 : SEVERITY_RANK[b.severity];
    if (ra !== rb) return ra - rb;
    const sa = a.skill == null ? '' : String(a.skill);
    const sb = b.skill == null ? '' : String(b.skill);
    if (sa !== sb) return compareStrings(sa, sb);
    if (a.code !== b.code) return compareStrings(a.code, b.code);
    const ta = a.target == null ? '' : String(a.target);
    const tb = b.target == null ? '' : String(b.target);
    if (ta !== tb) return compareStrings(ta, tb);
    return compareStrings(a.message || '', b.message || '');
  });

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warn').length;
  return {
    summary: {
      skillsChecked: hubSkills.length,
      declarations,
      errors,
      warnings,
    },
    issues,
    ok: errors === 0,
  };
}

function depsTree({ resolved = resolveConfig(), skill } = {}) {
  if (typeof skill !== 'string' || !isValidName(skill)) {
    throw depsError('DEPS_NOT_FOUND', `Skill not found: ${typeof skill === 'string' ? skill : String(skill)}`);
  }
  const hubSkills = listSkillDirs(resolved);
  const hubSkillSet = new Set(hubSkills);
  if (!hubSkillSet.has(skill)) {
    throw depsError('DEPS_NOT_FOUND', `Skill not found: ${skill}`);
  }
  const hubAgents = new Set(listHubFiles(resolved.paths.agentsDir, '.md'));
  const hubMcp = new Set(listHubFiles(resolved.paths.mcpDir, '.json'));

  const depsBySkill = new Map();
  const invalidBySkill = new Map();
  for (const name of hubSkills) depsBySkill.set(name, emptyDeps());
  for (const entry of collectDeps({ resolved })) {
    if (!hubSkillSet.has(entry.skill)) continue;
    if (entry.valid) {
      depsBySkill.set(entry.skill, entry.deps);
    } else {
      invalidBySkill.set(entry.skill, entry.error);
      depsBySkill.set(entry.skill, emptyDeps());
    }
  }

  const skills = [];
  const done = new Set();
  const onStack = new Set();
  const stack = [];
  const agents = new Set();
  const mcp = new Set();
  const commands = new Set();
  const env = new Set();
  const skillRanges = {};
  const missing = [];
  const cycles = [];
  const cycleKeys = new Set();
  const invalid = [];
  const invalidSeen = new Set();

  const visit = (name, isRoot) => {
    onStack.add(name);
    stack.push(name);
    if (invalidBySkill.has(name) && !invalidSeen.has(name)) {
      invalidSeen.add(name);
      invalid.push({ skill: name, error: invalidBySkill.get(name) });
    }
    const deps = depsBySkill.get(name) || emptyDeps();
    for (const target of deps.skills) {
      if (!hubSkillSet.has(target)) {
        missing.push({ from: name, type: 'skill', name: target });
      } else if (onStack.has(target)) {
        const cycle = canonicalCycle(stack.slice(stack.indexOf(target)));
        const key = cycle.join(' -> ');
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key);
          cycles.push(cycle);
        }
      } else if (!done.has(target)) {
        visit(target, false);
      }
    }
    for (const target of deps.agents) {
      agents.add(target);
      if (!hubAgents.has(target)) missing.push({ from: name, type: 'agent', name: target });
    }
    for (const target of deps.mcp) {
      mcp.add(target);
      if (!hubMcp.has(target)) missing.push({ from: name, type: 'mcp', name: target });
    }
    for (const target of deps.commands) commands.add(target);
    for (const target of deps.env) env.add(target);
    if (deps.skillRanges && typeof deps.skillRanges === 'object') {
      for (const key of Object.keys(deps.skillRanges).sort(compareStrings)) {
        if (!Object.prototype.hasOwnProperty.call(skillRanges, key)) skillRanges[key] = deps.skillRanges[key];
      }
    }
    stack.pop();
    onStack.delete(name);
    done.add(name);
    if (!isRoot) skills.push(name);
  };

  visit(skill, true);

  missing.sort((a, b) =>
    compareStrings(a.from, b.from)
    || compareStrings(a.type, b.type)
    || compareStrings(a.name, b.name));
  cycles.sort((a, b) => compareStrings(a.join(' -> '), b.join(' -> ')));
  invalid.sort((a, b) =>
    compareStrings(a.skill, b.skill) || compareStrings(a.error, b.error));

  return {
    skill,
    skills,
    agents: [...agents].sort(compareStrings),
    mcp: [...mcp].sort(compareStrings),
    commands: [...commands].sort(compareStrings),
    env: [...env].sort(compareStrings),
    missing,
    cycles,
    invalid,
    ...(Object.keys(skillRanges).length > 0 ? { skillRanges } : {}),
    ok: missing.length === 0 && cycles.length === 0 && invalid.length === 0,
  };
}

function listOrDash(items) {
  return items && items.length > 0 ? items.join(', ') : '-';
}

function uiLang(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function cmdDepsList({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = uiLang(resolved);
  const declarations = collectDeps({ resolved });
  if (json) {
    log(JSON.stringify({ declarations }, null, 2));
    return 0;
  }
  if (declarations.length === 0) {
    log(t(lang, 'deps.listEmpty'));
    return 0;
  }
  log(t(lang, 'deps.listHeader', { count: declarations.length }));
  for (const entry of declarations) {
    if (entry.valid) {
      log(t(lang, 'deps.listRow', {
        skill: entry.skill,
        skills: listOrDash(entry.deps.skills),
        agents: listOrDash(entry.deps.agents),
        mcp: listOrDash(entry.deps.mcp),
        commands: listOrDash(entry.deps.commands),
        env: listOrDash(entry.deps.env),
      }));
    } else {
      log(t(lang, 'deps.listInvalidRow', {
        skill: entry.skill,
        file: entry.file,
        error: entry.error,
      }));
    }
  }
  return 0;
}

function cmdDepsCheck({
  resolved = resolveConfig(),
  strict = false,
  json = false,
  log = console.log,
  env,
  platform,
  commandExists,
} = {}) {
  const lang = uiLang(resolved);
  const result = checkDeps({ resolved, env, platform, commandExists });
  if (json) {
    log(JSON.stringify(result, null, 2));
  } else {
    log(t(lang, 'deps.header', {
      skills: result.summary.skillsChecked,
      declarations: result.summary.declarations,
    }));
    if (result.issues.length === 0) {
      log(t(lang, 'deps.noIssues'));
    } else {
      for (const issue of result.issues) {
        const icon = issue.severity === 'error' ? '✗' : '⚠';
        log(t(lang, 'deps.issueLine', {
          icon,
          code: issue.code,
          skill: issue.skill,
          message: issue.message,
        }));
      }
    }
    log(t(lang, 'deps.summary', {
      errors: result.summary.errors,
      warnings: result.summary.warnings,
    }));
  }
  return (result.summary.errors > 0 || (strict && result.summary.warnings > 0)) ? 1 : 0;
}

function cmdDepsTree({
  skill,
  resolved = resolveConfig(),
  json = false,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const lang = uiLang(resolved);
  let result;
  try {
    result = depsTree({ resolved, skill });
  } catch (err) {
    if (err && err.code === 'DEPS_NOT_FOUND') {
      errorLog(t(lang, 'deps.notFound', { skill }));
      return 1;
    }
    throw err;
  }
  if (json) {
    log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  log(t(lang, 'deps.treeHeader', { skill: result.skill }));
  const fields = [
    ['deps.field.skills', result.skills],
    ['deps.field.agents', result.agents],
    ['deps.field.mcp', result.mcp],
    ['deps.field.commands', result.commands],
    ['deps.field.env', result.env],
  ];
  for (const [labelKey, items] of fields) {
    log(t(lang, 'deps.treeField', { label: t(lang, labelKey), items: listOrDash(items) }));
  }
  for (const m of result.missing) {
    log(t(lang, 'deps.treeMissing', { from: m.from, type: m.type, name: m.name }));
  }
  for (const cycle of result.cycles) {
    log(t(lang, 'deps.treeCycle', { cycle: cycle.join(' -> ') }));
  }
  for (const inv of result.invalid) {
    log(t(lang, 'deps.treeInvalid', { skill: inv.skill, error: inv.error }));
  }
  return result.ok ? 0 : 1;
}

module.exports = {
  DEPS_FILE,
  DEPS_VERSION,
  validateDeps,
  collectDeps,
  checkDeps,
  depsTree,
  cmdDepsList,
  cmdDepsCheck,
  cmdDepsTree,
};
