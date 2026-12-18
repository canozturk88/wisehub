'use strict';
// wise-skill-hub — setup modülü: şema/doğrulama, kaynak önbelleği, katalog, list + publish.
// Sıfır bağımlılık, Node >= 22. Ağ yalnız refreshSources üzerinden git modülüyle.
const fs = require('fs');
const path = require('path');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { gitClone, gitPull } = require('./git.js');
const { t } = require('./messages.js');

function invalidError(message) {
  const err = new Error(message);
  err.code = 'EINVALID';
  return err;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Ad doğrulama: [a-z0-9] ile başlar, [a-z0-9._-]* devam eder; '..' yasak.
function isValidName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(name) && !name.includes('..');
}

// Etiketleri trim + küçük harf + sıra koruyarak tekilleştir.
function normalizeTags(tags) {
  if (!Array.isArray(tags)) throw invalidError('Setup "tags" alanı bir dizi olmalı');
  const seen = new Set();
  const out = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') throw invalidError('Setup "tags" öğeleri metin olmalı');
    const tag = raw.trim().toLowerCase();
    if (!tag) throw invalidError('Setup "tags" öğesi boş olamaz');
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function validateNameList(list, field) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw invalidError(`Setup "${field}" alanı bir dizi olmalı`);
  const out = [];
  for (const item of list) {
    if (!isValidName(item)) throw invalidError(`Geçersiz ${field} adı: ${JSON.stringify(item)}`);
    out.push(item);
  }
  return out;
}

// Setup JSON nesnesini doğrula ve normalize edilmiş kopyasını döndür.
function validateSetup(obj, { expectedName = null } = {}) {
  if (!isPlainObject(obj)) throw invalidError('Geçersiz setup (JSON nesnesi bekleniyor)');
  if (!isValidName(obj.name)) throw invalidError(`Geçersiz setup adı: ${JSON.stringify(obj.name)}`);
  if (expectedName != null && obj.name !== expectedName) {
    throw invalidError(`Setup adı dosya adıyla eşleşmiyor: "${obj.name}" ≠ "${expectedName}"`);
  }
  let description = '';
  if (obj.description !== undefined) {
    if (typeof obj.description !== 'string') throw invalidError('Setup "description" alanı metin olmalı');
    description = obj.description;
  }
  let recommendedBy = null;
  if (obj.recommendedBy != null) {
    if (typeof obj.recommendedBy !== 'string') throw invalidError('Setup "recommendedBy" alanı metin olmalı');
    recommendedBy = obj.recommendedBy;
  }
  const tags = obj.tags === undefined ? [] : normalizeTags(obj.tags);
  const skills = validateNameList(obj.skills, 'skills');
  const agents = validateNameList(obj.agents, 'agents');
  const mcp = validateNameList(obj.mcp, 'mcp');
  return { name: obj.name, description, recommendedBy, tags, skills, agents, mcp };
}

// Dosyadan setup oku; yok/bozuk/doğrulama hatası → EINVALID (mesajda yol).
function readSetupFile(filePath, { expectedName = null } = {}) {
  if (typeof filePath !== 'string' || !filePath) throw invalidError('Setup dosya yolu geçersiz');
  const read = loadJsonFile(filePath);
  if (!read.exists) throw invalidError(`Setup dosyası bulunamadı: ${filePath}`);
  if (read.error) throw invalidError(`Setup dosyası okunamadı (${filePath}): ${read.error}`);
  try {
    return validateSetup(read.value, { expectedName });
  } catch (e) {
    if (e && e.code === 'EINVALID') throw invalidError(`Geçersiz setup (${filePath}): ${e.message}`);
    throw e;
  }
}

// "ad" → {source:null, name}; "kaynak:ad" → {source, name}. İlk ':'e göre böl.
function parseQualifiedName(input) {
  if (typeof input !== 'string') throw invalidError('Setup adı metin olmalı');
  const idx = input.indexOf(':');
  if (idx === -1) {
    if (!isValidName(input)) throw invalidError(`Geçersiz setup adı: ${JSON.stringify(input)}`);
    return { source: null, name: input };
  }
  const source = input.slice(0, idx);
  const name = input.slice(idx + 1);
  if (!(source === 'hub' || isValidName(source))) {
    throw invalidError(`Geçersiz setup kaynağı: ${JSON.stringify(source)}`);
  }
  if (!isValidName(name)) throw invalidError(`Geçersiz setup adı: ${JSON.stringify(name)}`);
  return { source, name };
}

function sourceCacheDir(paths, sourceName) {
  return path.join(paths.sourcesDir, sourceName);
}

function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function isValidSource(src) {
  return isPlainObject(src)
    && isValidName(src.name)
    && typeof src.url === 'string'
    && src.url.trim().length > 0;
}

function invalidSourceName(src) {
  return isPlainObject(src) && typeof src.name === 'string' && src.name ? src.name : '?';
}

// setupSources'u sırayla klonla (önbellek yoksa) veya pull et (varsa).
function refreshSources({ config, paths, gitImpl } = {}) {
  const sources = config && Array.isArray(config.setupSources) ? config.setupSources : [];
  const results = [];
  for (const src of sources) {
    if (!isValidSource(src)) {
      results.push({ name: invalidSourceName(src), ok: false, status: null, error: 'invalid-source' });
      continue;
    }
    const dir = sourceCacheDir(paths, src.name);
    let r;
    try {
      if (fs.existsSync(dir)) {
        r = gitPull(dir, { gitImpl });
      } else {
        fs.mkdirSync(paths.sourcesDir, { recursive: true });
        r = gitClone(src.url, dir, { branch: src.branch || null, gitImpl });
      }
      const ok = !!(r && r.ok);
      const status = r && typeof r.status === 'number' ? r.status : null;
      const error = ok ? null : ((r && (r.stderr || (r.status != null ? `exit ${r.status}` : null))) || 'git failed');
      results.push({ name: src.name, ok, status, error });
    } catch (e) {
      // Tek kaynağın fs/git hatası diğer kaynakların yenilenmesini engellemez.
      results.push({
        name: src.name,
        ok: false,
        status: null,
        error: e && e.message ? e.message : String(e),
      });
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

// Dizindeki *.json dosya adlarını sıralı döndür (yoksa boş).
function listSetupFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort();
}

// Hub + önbellekteki kaynaklardan setup kataloğu ve uyarıları derle.
function loadCatalog({ config, paths } = {}) {
  const setups = [];
  const warnings = [];
  const seen = new Set();

  const hubDir = paths && paths.setupsDir;
  const hubRoot = paths && paths.hubRoot;
  for (const fileName of listSetupFiles(hubDir)) {
    const expectedName = fileName.slice(0, -'.json'.length);
    try {
      const setup = readSetupFile(path.join(hubDir, fileName), { expectedName });
      seen.add(setup.name);
      setups.push({ setup, source: 'hub', sourceDir: hubRoot });
    } catch (e) {
      if (e && e.code === 'EINVALID') {
        warnings.push({ code: 'invalid-setup', source: 'hub', name: fileName, detail: e.message });
      } else {
        throw e;
      }
    }
  }

  const sources = config && Array.isArray(config.setupSources) ? config.setupSources : [];
  for (const src of sources) {
    if (!isValidSource(src)) {
      warnings.push({ code: 'invalid-source', source: invalidSourceName(src) });
      continue;
    }
    const sourceDir = sourceCacheDir(paths, src.name);
    if (!fs.existsSync(sourceDir)) {
      warnings.push({ code: 'source-not-cached', source: src.name });
      continue;
    }
    const srcSetupsDir = path.join(sourceDir, 'setups');
    for (const fileName of listSetupFiles(srcSetupsDir)) {
      const expectedName = fileName.slice(0, -'.json'.length);
      try {
        const setup = readSetupFile(path.join(srcSetupsDir, fileName), { expectedName });
        if (seen.has(setup.name)) {
          warnings.push({ code: 'duplicate-setup', source: src.name, name: setup.name });
          continue;
        }
        seen.add(setup.name);
        setups.push({ setup, source: src.name, sourceDir });
      } catch (e) {
        if (e && e.code === 'EINVALID') {
          warnings.push({ code: 'invalid-setup', source: src.name, name: fileName, detail: e.message });
        } else {
          throw e;
        }
      }
    }
  }

  return { setups, warnings };
}

// Katalogda qualified/bare adla arama yap (katalog hub-öncelikli sıralıdır).
function findCatalogEntry(setups, input) {
  const parsed = parseQualifiedName(input);
  const list = Array.isArray(setups) ? setups : [];
  if (parsed.source === 'hub') {
    return list.find((s) => s.source === 'hub' && s.setup.name === parsed.name) || null;
  }
  if (parsed.source) {
    return list.find((s) => s.source === parsed.source && s.setup.name === parsed.name) || null;
  }
  return list.find((s) => s.setup.name === parsed.name) || null;
}

function cmdSetupList({ resolved = resolveConfig(), refresh = false, source = null, gitImpl, log = console.log } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  let failedRefresh = false;

  if (refresh) {
    const { results } = refreshSources({ config: resolved.config, paths: resolved.paths, gitImpl });
    for (const r of results) {
      if (r.ok) continue;
      failedRefresh = true;
      log(t(lang, 'setup.refresh.failed', { name: r.name, detail: r.error }));
    }
  }

  const { setups, warnings } = loadCatalog({ config: resolved.config, paths: resolved.paths });
  const wanted = source || null;
  for (const s of setups) {
    if (wanted && s.source !== wanted) continue;
    const setup = s.setup;
    const recommended = setup.recommendedBy
      ? t(lang, 'setup.list.recommendedBy', { name: setup.recommendedBy })
      : '';
    log(t(lang, 'setup.list.row', {
      name: setup.name,
      source: s.source,
      recommended,
      tags: setup.tags.join(', '),
      skills: setup.skills.length,
      agents: setup.agents.length,
      mcp: setup.mcp.length,
      description: setup.description || '',
    }));
  }
  for (const w of warnings) {
    log(t(lang, `setup.warn.${w.code}`, w));
  }
  return failedRefresh ? 1 : 0;
}

function cmdSetupPublish({ file, resolved = resolveConfig(), log = console.log, err = console.error } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  if (typeof file !== 'string' || !file || !fs.existsSync(file)) {
    err(t(lang, 'setup.publish.fileMissing', { path: file || '' }));
    return 1;
  }
  let setup;
  try {
    setup = readSetupFile(file);
  } catch (e) {
    if (e && e.code === 'EINVALID') {
      err(t(lang, 'setup.publish.invalid', { message: e.message }));
      return 1;
    }
    throw e;
  }

  const { paths } = resolved;
  const target = path.join(paths.setupsDir, `${setup.name}.json`);
  if (isSymlink(target)) {
    err(t(lang, 'setup.publish.targetSymlink', { path: target }));
    return 1;
  }
  if (fs.existsSync(target)) {
    let existing = null;
    try {
      existing = readSetupFile(target, { expectedName: setup.name });
    } catch (e) {
      if (!e || e.code !== 'EINVALID') throw e;
      // Mevcut hedef okunamıyorsa/bozuksa farklı say: yedekle ve üzerine yaz.
      existing = null;
    }
    if (existing && JSON.stringify(existing) === JSON.stringify(setup)) {
      log(t(lang, 'setup.publish.identical', { name: setup.name, target }));
      return 0;
    }
    const backup = path.join(paths.backupDir, 'hub', 'setups', `${setup.name}.json`);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(target, backup);
    log(t(lang, 'setup.publish.backedUp', { backup }));
  }

  fs.mkdirSync(paths.setupsDir, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(setup, null, 2) + '\n', 'utf8');
  log(t(lang, 'setup.publish.done', { target }));
  log(t(lang, 'setup.publish.gitHint', { hubRoot: paths.hubRoot, file: `${setup.name}.json` }));
  return 0;
}

module.exports = {
  isValidName,
  normalizeTags,
  validateSetup,
  readSetupFile,
  parseQualifiedName,
  sourceCacheDir,
  refreshSources,
  loadCatalog,
  findCatalogEntry,
  cmdSetupList,
  cmdSetupPublish,
};
