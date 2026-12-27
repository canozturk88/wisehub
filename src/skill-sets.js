'use strict';
// wisehub — skill setleri (F02, seçici kurulum): hub envanterinden glob ile alt küme seçimi.
// Sıfır bağımlılık, Node >= 22.
//
//   config.sets      = { "<name>": { "skills": ["bmad-*"], "exclude": ["*-test"] } }   (hub.json tanımlar, user ezer/ekler)
//   config.activeSet = "<name>" | null                                              (yalnız kullanıcı config'i; "none"/null = tümü)
//   kalıplar: glob (*, ?, [abc], [!abc]); skill adı tam eşleşmeli
//
//   resolveSkillSet({ config, setName, skillNames }) → { ok, name, source, patterns, include, exclude, selected, unmatchedPatterns }
//   saveActiveSet({ resolved, name, backupDir })     → kullanıcı config'ine activeSet yazar (atomik + yedek + günlük)
//   listSkillSets / cmdSkillSetList / cmdSkillSetShow → skill-set list|show veri/komut fonksiyonları
const fs = require('fs');
const { resolveConfig, loadJsonFile, normalizeSkillSets } = require('./config.js');
const { backupFile, writeJsonAtomic, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');

const NONE = 'none';

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

// Glob → RegExp: '*' → herhangi, '?' → tek karakter, '[abc]' / '[!abc]' karakter sınıfı. Diğerleri literal.
function globToRegExp(pattern) {
  let re = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close === -1) {
        re += '\\[';
        continue;
      }
      let cls = pattern.slice(i + 1, close).replace(/\\/g, '\\\\');
      if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
      re += `[${cls}]`;
      i = close;
    } else {
      re += ch.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  return new RegExp(`${re}$`);
}

function compilePatterns(patterns) {
  const out = [];
  for (const raw of Array.isArray(patterns) ? patterns : []) {
    const pattern = typeof raw === 'string' ? raw.trim() : '';
    if (!pattern) continue;
    try {
      out.push({ pattern, re: globToRegExp(pattern) });
    } catch {
      out.push({ pattern, re: null }); // bozuk sınıf: eşleşmez, unmatched olarak raporlanır
    }
  }
  return out;
}

// Set tanımlarını doğrular; mergeConfig'ten geçmemiş ham config'lar için savunma (ECONFIG).
function setsOf(config) {
  const raw = config && config.sets !== undefined ? config.sets : {};
  if (!isPlainObject(raw)) return {};
  // normalizeSkillSets kötü türde throw eder; çağıran zaten ECONFIG'i yakalar.
  return normalizeSkillSets(raw, 'config');
}

function hubSkillNames(skillNames) {
  return [...new Set((Array.isArray(skillNames) ? skillNames : []).filter((n) => typeof n === 'string' && n))]
    .sort(compareStrings);
}

/**
 * Bir skill setini hub envanterine karşı çözer.
 * setName: undefined → config.activeSet; NONE/'none' veya null → tüm skill'ler; dizge → o set.
 */
function resolveSkillSet({ config = {}, setName = undefined, skillNames = [] } = {}) {
  const all = hubSkillNames(skillNames);
  const sets = setsOf(config);
  let name;
  let source;
  if (setName !== undefined && setName !== null) {
    name = typeof setName === 'string' ? setName.trim() : setName;
    source = 'flag';
  } else {
    name = config && config.activeSet !== undefined && config.activeSet !== null ? config.activeSet : null;
    source = 'config';
  }
  if (name === null || name === undefined || name === NONE) {
    return {
      ok: true,
      name: null,
      source: 'none',
      patterns: { skills: [], exclude: [] },
      include: all,
      exclude: [],
      selected: all,
      unmatchedPatterns: [],
    };
  }
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(sets, name)) {
    return { ok: false, error: 'unknown-set', name: String(name), names: Object.keys(sets).sort(compareStrings) };
  }
  const def = sets[name] || {};
  const includePatterns = compilePatterns(def.skills);
  const excludePatterns = compilePatterns(def.exclude);
  // skills boşsa tüm hub skill'leri dahil; exclude her zaman son filtre.
  const include = includePatterns.length
    ? all.filter((n) => includePatterns.some((p) => p.re && p.re.test(n)))
    : all;
  const exclude = include.filter((n) => excludePatterns.some((p) => p.re && p.re.test(n)));
  const selected = include.filter((n) => !exclude.includes(n));
  const unmatchedPatterns = [
    ...includePatterns.filter((p) => !p.re || !all.some((n) => p.re.test(n))).map((p) => p.pattern),
    ...excludePatterns.filter((p) => !p.re || !all.some((n) => p.re.test(n))).map((p) => p.pattern),
  ];
  return {
    ok: true,
    name,
    source,
    patterns: { skills: includePatterns.map((p) => p.pattern), exclude: excludePatterns.map((p) => p.pattern) },
    include,
    exclude,
    selected,
    unmatchedPatterns,
  };
}

/** planSync'e geçilecek biçim: { name, selected } (selected = etkin skill adları; null = tümü). */
function toPlanSkillSet(resolvedSet) {
  if (!resolvedSet || !resolvedSet.ok || resolvedSet.name === null) return null;
  return { name: resolvedSet.name, selected: resolvedSet.selected, selectedSet: new Set(resolvedSet.selected) };
}

/** Tüm setleri hub envanterine karşı listeler (alfabetik). */
function listSkillSets({ resolved = resolveConfig(), skillNames = null } = {}) {
  const config = (resolved && resolved.config) || {};
  const names = skillNames || hubDirs(resolved);
  const sets = setsOf(config);
  const active = config.activeSet && config.activeSet !== NONE ? config.activeSet : null;
  return Object.keys(sets).sort(compareStrings).map((name) => {
    const r = resolveSkillSet({ config, setName: name, skillNames: names });
    return {
      name,
      active: name === active,
      skills: r.patterns.skills,
      exclude: r.patterns.exclude,
      matched: r.selected.length,
      selected: r.selected,
      excluded: r.exclude,
      unmatchedPatterns: r.unmatchedPatterns,
    };
  });
}

// Hub envanteri: skills klasöründeki gerçek dizin adları (symlink ve gizli adlar hariç).
function hubDirs(resolved) {
  const dir = resolved && resolved.paths && typeof resolved.paths.skillsDir === 'string' ? resolved.paths.skillsDir : null;
  if (!dir) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e && !e.name.startsWith('.') && !e.isSymbolicLink() && e.isDirectory())
    .map((e) => e.name)
    .sort(compareStrings);
}

/**
 * Kullanıcı config'ine activeSet yazar (atomik yazma + yedek + günlük). Legacy modda reddedilir.
 * name: set adı ya da null (tüm skill'ler). Sonuç: { ok, path, backup?, activeSet } | { ok:false, error, message? }.
 */
function saveActiveSet({ resolved = resolveConfig(), name = null, backupDir, now = new Date() } = {}) {
  if (!resolved || resolved.legacy) {
    return { ok: false, error: 'legacy-mode' };
  }
  const configFile = resolved.paths.userConfigPath;
  const read = loadJsonFile(configFile);
  if (read.exists && read.error) {
    return { ok: false, error: 'invalid-config', message: read.error };
  }
  const userConfig = read.exists && isPlainObject(read.value) ? read.value : {};
  const next = { ...userConfig, activeSet: name === NONE ? null : name };
  const dir = typeof backupDir === 'string' && backupDir ? backupDir : resolved.paths.backupDir;
  let backup = null;
  if (read.exists) {
    const b = backupFile(configFile, { backupDir: dir, segments: ['user-config', 'config.json'] });
    if (b.status === 'unsafe') return { ok: false, error: 'unsafe-target', message: configFile };
    backup = b.backup;
  }
  try {
    writeJsonAtomic(configFile, next);
  } catch (err) {
    return { ok: false, error: 'write-failed', message: err && err.message ? err.message : String(err) };
  }
  if (backup) {
    appendJournal({
      backupDir: dir,
      command: 'sync --set',
      entries: [{ original: configFile, backup }],
      extra: { activeSet: next.activeSet || NONE },
      now,
    });
  }
  return { ok: true, path: configFile, backup, activeSet: next.activeSet, config: next };
}

// --- Komutlar ---

function cmdSkillSetList({ resolved = resolveConfig(), json = false, log = console.log } = {}) {
  const lang = langOf(resolved);
  const sets = listSkillSets({ resolved });
  if (json) {
    log(JSON.stringify({ activeSet: resolved.config.activeSet || null, sets }, null, 2));
    return 0;
  }
  if (sets.length === 0) {
    log(t(lang, 'skillset.listEmpty'));
    return 0;
  }
  log(t(lang, 'skillset.listHeader', { count: sets.length }));
  for (const s of sets) {
    log(t(lang, 'skillset.listRow', {
      name: s.name,
      active: s.active ? t(lang, 'skillset.activeMarker') : '',
      matched: s.selected.length,
      unmatched: s.unmatchedPatterns.length ? s.unmatchedPatterns.join(', ') : '-',
    }));
  }
  log(activeSetLine(lang, resolved.config.activeSet));
  return 0;
}

function activeSetLine(lang, activeSet) {
  if (!activeSet || activeSet === NONE) return t(lang, 'skillset.noActive');
  return t(lang, 'skillset.activeLine', { name: activeSet });
}

function cmdSkillSetShow({ name, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) {
  const lang = langOf(resolved);
  const names = hubDirs(resolved);
  const r = resolveSkillSet({ config: resolved.config, setName: name, skillNames: names });
  if (!r.ok) {
    errorLog(t(lang, 'skillset.notFound', { name: r.name, names: (r.names || []).join(', ') || '-' }));
    return 1;
  }
  if (json) {
    log(JSON.stringify(r, null, 2));
    return 0;
  }
  log(t(lang, 'skillset.showHeader', { name: r.name }));
  log(t(lang, 'skillset.showPatterns', { patterns: r.patterns.skills.join(', ') || '*' }));
  log(t(lang, 'skillset.showExclude', { patterns: r.patterns.exclude.join(', ') || '-' }));
  log(t(lang, 'skillset.showMatched', { count: r.selected.length, items: r.selected.join(', ') || '-' }));
  if (r.exclude.length) log(t(lang, 'skillset.showExcluded', { count: r.exclude.length, items: r.exclude.join(', ') }));
  if (r.unmatchedPatterns.length) log(t(lang, 'skillset.showUnmatched', { items: r.unmatchedPatterns.join(', ') }));
  return 0;
}

module.exports = {
  NONE,
  globToRegExp,
  resolveSkillSet,
  toPlanSkillSet,
  listSkillSets,
  saveActiveSet,
  cmdSkillSetList,
  cmdSkillSetShow,
};
