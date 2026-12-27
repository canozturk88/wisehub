'use strict';
// wisehub — sync modülü: tarama, plan, uygulama, rapor, sync komutları.
// Config'e duyarlı (resolveConfig / resolveHarnesses); legacy modda davranış korunur.
//
// Plan aksiyon türleri:
//   mutating : move, remove-empty, convert, fix-broken, remove-broken, link, unlink
//   rapor    : skip-protected, skip-foreign, skip-symlink, skip-drift, skip-set, skip-canonical
//   koşullu  : redundant-link (kanonik harness'teki hub linki; yalnız --prune-redundant --apply ile kaldırılır)
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig, LEGACY_PROTECTED } = require('./config.js');
const { resolveHarnesses, harnessAgents } = require('./harnesses.js');
const { fingerprintDir } = require('./fingerprint.js');
const { backupTree, appendJournal } = require('./safe-write.js');
const { t } = require('./messages.js');
const { resolveSkillSet, toPlanSkillSet, saveActiveSet } = require('./skill-sets.js');

const HOME = os.homedir();
const PROTECTED = new Set(LEGACY_PROTECTED);
const SKIP_KINDS_WITH_REASON = ['skip-protected', 'skip-foreign', 'skip-symlink', 'skip-set', 'skip-canonical', 'redundant-link'];

function langOf(resolved) {
  return (resolved && resolved.config && resolved.config.lang) || 'en';
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function unsafeError(reason, message) {
  const err = new Error(message);
  err.code = 'EUNSAFE';
  err.reason = reason;
  return err;
}

function scanDir(dir) {
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) {
      let target = null;
      try { target = fs.readlinkSync(full); } catch {}
      let alive = false;
      try { fs.statSync(full); alive = true; } catch {}
      map.set(name, { type: 'symlink', target, alive });
    } else if (st.isDirectory()) {
      map.set(name, { type: 'dir', target: null, alive: true });
    }
  }
  return map;
}

// Kopya ≠ hub karşılaştırmaları için kısa parmak izi (12 hex). Tek tanım: src/fingerprint.js (Y2).
// Olmayan/okunamayan kök dizinde throw eder (DRIFT tespiti için gerekli sinyal).
function dirHash(dir) {
  return fingerprintDir(dir).slice(0, 12);
}

// { hash, files, skipped, ignored } — ignored: kopyada parmak izine girmeyen girdi (gizli dosya/symlink) var mı.
function dirFingerprint(dir) {
  return fingerprintDir(dir, { details: true });
}

function isEmptyDir(dir) {
  try { return fs.readdirSync(dir).length === 0; } catch { return false; }
}

function makeLink(target, linkPath) {
  try {
    if (process.platform === 'win32') return fs.symlinkSync(target, linkPath, 'junction') || 'junction';
    fs.symlinkSync(target, linkPath);
    return 'symlink';
  } catch (err) {
    // Mevcut hedef ASLA üzerine yazılmaz: EEXIST veya yol zaten varsa hata yay
    // (cpSync fallback'i symlink hedefi çözüp hub'ın üzerine yazabilir).
    if (err && err.code === 'EEXIST') throw err;
    if (fs.existsSync(linkPath)) throw err;
    // Yalnız symlink/junction desteklenmeyen ortamlarda kopyala-geri-düş.
    if (err && ['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS'].includes(err.code)) {
      fs.cpSync(target, linkPath, { recursive: true });
      return 'copy';
    }
    throw err;
  }
}

// Bir symlink/junction hedefi beklenen hub yolunu mu gösteriyor?
// Windows junction hedefleri "\\?\" veya "\??\" önekiyle dönebilir; normalize edilir.
function isLinkTarget(target, agentDir, expectedPath) {
  if (!target) return false;
  let cleaned = String(target);
  if (cleaned.startsWith('\\\\?\\')) cleaned = cleaned.slice(4);
  else if (cleaned.startsWith('\\??\\')) cleaned = cleaned.slice(4);
  const resolved = path.resolve(agentDir, cleaned);
  if (process.platform === 'win32') {
    return resolved.toLowerCase() === String(expectedPath).toLowerCase();
  }
  return resolved === expectedPath;
}

/**
 * Sync planı. Ek parametreler (geriye uyumlu):
 *   skillSet        : { name, selected:[...] } — yalnız seçili hub skill'leri linklenir; set dışı hub linkleri unlink olur
 *   canonicalAgents : kanonik harness adları (hub klasörünü doğrudan okur; link yerine skip-canonical/redundant-link)
 *                     agents[].canonical === true da kabul edilir.
 */
function planSync({
  hub, agents, hubScan, protected: protectedSet = PROTECTED, skillSet = null, canonicalAgents = null,
}) {
  const actions = [];
  const drift = [];
  const hubNames = new Set(hubScan.keys());
  const selectedSet = skillSet && skillSet.selectedSet instanceof Set
    ? skillSet.selectedSet
    : (skillSet && Array.isArray(skillSet.selected) ? new Set(skillSet.selected) : null);
  const isSelected = (name) => !selectedSet || selectedSet.has(name);
  const canonical = new Set(canonicalAgents || []);
  for (const a of agents || []) if (a && a.canonical === true) canonical.add(a.name);
  const isCanonical = (agentName) => canonical.has(agentName);
  const hubHash = new Map();
  for (const [n, e] of hubScan) {
    if (e.type === 'dir') hubHash.set(n, dirHash(path.join(hub, n)));
  }
  // Hub'da olmayan isimler için kanonik kaynak: alfabetik ilk ajandaki gerçek klasör
  // (kanonik harness'in kendi kopyaları kaynak değildir: onlar kullanıcının kendi skill'idir).
  const canonicalMap = new Map(); // name -> { agent, dir }
  const agentOrder = [...agents].sort((a, b) => a.name.localeCompare(b.name));
  for (const agent of agentOrder) {
    if (isCanonical(agent.name)) continue;
    for (const [name, e] of agent.scan) {
      if (e.type !== 'dir' || protectedSet.has(name) || hubNames.has(name)) continue;
      // Boş klasör kanonik kayıt edilmez: hub'da yoksa wanted kümesine girip
      // diğer ajanlarda dangling junction/symlink üretirdi. (Boş kanonik yine
      // remove-empty alır — dizin işleme geçişi değişmediği için etkilenmez.)
      if (isEmptyDir(path.join(agent.dir, name))) continue;
      if (!canonicalMap.has(name)) canonicalMap.set(name, { agent: agent.name, dir: path.join(agent.dir, name) });
    }
  }
  const baseHash = (name) => {
    if (hubHash.has(name)) return hubHash.get(name);
    if (canonicalMap.has(name)) return dirHash(canonicalMap.get(name).dir);
    return null;
  };
  const targetFor = (name) => path.join(hub, name);

  for (const agent of agents) {
    const canon = isCanonical(agent.name);
    for (const [name, e] of agent.scan) {
      if (protectedSet.has(name)) { actions.push({ kind: 'skip-protected', agent: agent.name, name }); continue; }
      const inHub = hubNames.has(name);
      const inSet = isSelected(name);
      if (e.type === 'symlink') {
        if (!e.alive) {
          if (canon) {
            // Kanonik harness dizinine link kurulmaz; ölü link içeriksiz → kaldır.
            actions.push({ kind: 'remove-broken', agent: agent.name, name });
          } else if (inHub && !inSet) {
            // Set dışı hub skill'i: ölü link yeniden kurulmaz, kaldırılır.
            actions.push({ kind: 'remove-broken', agent: agent.name, name });
          } else if (inHub || canonicalMap.has(name)) {
            actions.push({ kind: 'fix-broken', agent: agent.name, name, target: targetFor(name) });
          } else {
            // Ölü link: skill artık hiçbir yerde yok (ör. bir kurulum aracı eski skill'i kaldırdı)
            // → linki kaldır. (12.12.2026 öncesi skip-symlink'e düşüp kırık junction'ı
            // sonsuza kadar bırakıyordu — gerçek v6→v7 temizliğinde 30 kırık junction bulundu.)
            actions.push({ kind: 'remove-broken', agent: agent.name, name });
          }
        } else if (isLinkTarget(e.target, agent.dir, targetFor(name))) {
          if (canon) {
            // Hub'a işaret eden link ama harness hub'ı zaten doğrudan okuyor → gereksiz (yalnız rapor).
            actions.push({ kind: 'redundant-link', agent: agent.name, name, target: targetFor(name) });
          } else if (inHub && !inSet) {
            // Hub'a ait link, set dışında → kaldır (yabancı link asla dokunulmaz).
            actions.push({ kind: 'unlink', agent: agent.name, name, target: targetFor(name) });
          } else {
            actions.push({ kind: 'skip-symlink', agent: agent.name, name });
          }
        } else {
          // Canlı ama başka bir hub'a/kaynağa işaret eden yabancı link: asla dönüştürme/silme.
          actions.push({ kind: 'skip-foreign', agent: agent.name, name });
        }
        continue;
      }
      // type === 'dir'
      if (isEmptyDir(path.join(agent.dir, name))) { actions.push({ kind: 'remove-empty', agent: agent.name, name }); continue; }
      const isCanon = canonicalMap.has(name) && canonicalMap.get(name).agent === agent.name && !inHub;
      if (inHub || canonicalMap.has(name)) {
        const bh = baseHash(name);
        const ah = dirHash(path.join(agent.dir, name));
        if (bh === ah) {
          if (canon) {
            // Kanonik harness'teki gerçek kopya: hub'ı zaten doğrudan okuyor; link/kopya değişimi yapılmaz.
            actions.push({ kind: 'skip-canonical', agent: agent.name, name, entry: 'copy' });
          } else if (isCanon) {
            actions.push({ kind: 'move', agent: agent.name, name });
          } else if (inHub && !inSet) {
            // Set dışı hub skill'inin özdeş kopyası: dokunulmaz (context'te kalır; kullanıcı kaldırabilir).
            actions.push({ kind: 'skip-set', agent: agent.name, name });
          } else {
            // Özdeş kopya: parmak izine girmeyen girdi (gizli dosya, symlink) yoksa yedek gereksiz — kaybedilecek şey yok.
            const fp = dirFingerprint(path.join(agent.dir, name));
            actions.push({ kind: 'convert', agent: agent.name, name, target: targetFor(name), identical: true, identicalClean: !fp.ignored });
          }
        } else {
          actions.push({ kind: 'skip-drift', agent: agent.name, name });
          drift.push({ agent: agent.name, name });
        }
      }
    }
  }
  // Eksik linkler: hub + kanonik isimler için, ajan dizininde hiç yoksa
  const wanted = new Set([...hubNames, ...canonicalMap.keys()]);
  for (const name of wanted) {
    if (protectedSet.has(name)) continue;
    for (const agent of agents) {
      if (agent.scan.has(name)) continue; // bu ajan için zaten action üretildi (move/convert/skip)
      if (isCanonical(agent.name)) { actions.push({ kind: 'skip-canonical', agent: agent.name, name, entry: 'link' }); continue; }
      if (hubNames.has(name) && !isSelected(name)) continue; // set dışı: link kurulmaz
      actions.push({ kind: 'link', agent: agent.name, name, target: targetFor(name) });
    }
  }
  return { actions, drift };
}

function readLock(lockPath) {
  try { return JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { return { skills: {} }; }
}

const ACTION_ORDER = {
  move: 0, 'remove-empty': 1, convert: 2, 'fix-broken': 3, 'remove-broken': 3, unlink: 3, 'redundant-link': 3, link: 4,
};

// Link kaldırma: yalnız symlink/junction; gerçek dizin/dosya asla. Yol yoksa sessiz (istenen durum).
// rmSync başarısızsa (Windows junction) rmdirSync, o da olmazsa (POSIX symlink) unlinkSync.
function removeLinkPath(p, lang) {
  const st = lstatOrNull(p);
  if (!st) return;
  if (!st.isSymbolicLink()) throw unsafeError('not-link', t(lang, 'sync.error.notLink'));
  try {
    fs.rmSync(p, { force: true });
  } catch {
    try { fs.rmdirSync(p); } catch { fs.unlinkSync(p); }
  }
}

// Hub'a işaret ettiği doğrulanan linki kaldırır (yabancı hedef → hata).
function removeHubLink(p, agentDir, expectedPath, lang) {
  let target = null;
  try { target = fs.readlinkSync(p); } catch { target = null; }
  if (!isLinkTarget(target, agentDir, expectedPath)) throw unsafeError('foreign-link', t(lang, 'sync.error.foreignLink'));
  removeLinkPath(p, lang);
}

/**
 * Planı uygular. Sonuç: { done, failed, copied } (copied = symlink yerine kopya yazılan aksiyonlar).
 * redundant-link aksiyonları yalnız pruneRedundant=true iken uygulanır; aksi halde rapor sayılır.
 */
function executePlan(actions, { hub, agentsByName, backupDir, log = console.log, lang = 'en', pruneRedundant = false } = {}) {
  const T = (key, params) => t(lang, key, params);
  const done = [], failed = [], copied = [];
  const sorted = [...actions].sort((a, b) => (ACTION_ORDER[a.kind] ?? 9) - (ACTION_ORDER[b.kind] ?? 9));
  for (const a of sorted) {
    if (a.kind.startsWith('skip')) continue; // yalnız rapor
    if (a.kind === 'redundant-link' && !pruneRedundant) continue; // yalnız rapor
    const agentDir = agentsByName[a.agent];
    if (!agentDir) { failed.push({ ...a, error: 'unknown-agent' }); continue; }
    const srcPath = path.join(agentDir, a.name);
    const hubPath = path.join(hub, a.name);
    const trackLink = (how) => {
      if (how === 'copy') { copied.push(a); log(T('sync.copyFallbackLine', a)); }
    };
    try {
      // Yedek: move (güvenlik), fix-broken (yol varsa), convert (özdeş+temiz kopya hariç — kaybedilecek şey yok).
      const skipBackup = a.kind === 'convert' && a.identical === true && a.identicalClean === true;
      if (backupDir && !skipBackup && (a.kind === 'move' || a.kind === 'convert' || a.kind === 'fix-broken')) {
        if (fs.existsSync(srcPath)) fs.cpSync(srcPath, path.join(backupDir, a.agent, a.name), { recursive: true });
      }
      switch (a.kind) {
        case 'move':
          fs.mkdirSync(path.dirname(hubPath), { recursive: true });
          fs.renameSync(srcPath, hubPath);
          trackLink(makeLink(hubPath, srcPath));
          break;
        case 'convert':
          fs.rmSync(srcPath, { recursive: true, force: true });
          trackLink(makeLink(a.target || hubPath, srcPath));
          break;
        case 'fix-broken':
          removeLinkPath(srcPath, lang);
          trackLink(makeLink(a.target || hubPath, srcPath));
          break;
        case 'remove-broken':
          // Ölü link içeriksiz → yedek gerekmez.
          removeLinkPath(srcPath, lang);
          break;
        case 'unlink':
          removeHubLink(srcPath, agentDir, a.target || hubPath, lang);
          break;
        case 'redundant-link':
          removeHubLink(srcPath, agentDir, a.target || hubPath, lang);
          break;
        case 'link':
          fs.mkdirSync(agentDir, { recursive: true });
          trackLink(makeLink(a.target || hubPath, srcPath));
          break;
        case 'remove-empty': {
          // Plan anında boştu; silmeden hemen önce yeniden denetle, asla özyinelemesiz silme.
          const st = lstatOrNull(srcPath);
          if (!st || st.isSymbolicLink() || !st.isDirectory()) throw unsafeError('not-dir', T('sync.error.notDir'));
          if (!isEmptyDir(srcPath)) throw unsafeError('not-empty', T('sync.error.notEmpty'));
          fs.rmdirSync(srcPath); // doluysa ENOTEMPTY ile başarısız olur, içine girilmez
          break;
        }
        default:
          failed.push({ ...a, error: 'unknown-kind' });
          log(T('sync.unknownKind', a));
          continue; // done/✓ log'una düşmesin (çift kayıt yok)
      }
      done.push(a);
      log(T('sync.doneLine', a));
    } catch (e) {
      failed.push({ ...a, error: e && e.message ? e.message : String(e) });
      log(T('sync.failedLine', { ...a, message: e && e.message ? e.message : String(e) }));
    }
  }
  return { done, failed, copied };
}

function defaultBackupDir(homeDir = HOME, date = new Date()) {
  return path.join(homeDir, `wise-skill-hub-backup-${date.toISOString().slice(0, 10)}`);
}

function collectState(resolved = resolveConfig()) {
  const hub = resolved.paths.skillsDir;
  const harnessList = resolveHarnesses({
    config: resolved.config,
    paths: resolved.paths,
    homeDir: resolved.paths.home,
    legacy: resolved.legacy,
  });
  const canonicalById = Object.fromEntries(harnessList.map(h => [h.id, !!h.canonical]));
  const agents = harnessAgents(harnessList)
    .filter(a => a && typeof a.dir === 'string' && a.dir.length > 0)
    .map(a => ({ name: a.name, dir: a.dir, canonical: canonicalById[a.name] === true, scan: scanDir(a.dir) }));
  const hubScan = scanDir(hub);
  return { hub, hubScan, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])), harnessList };
}

// --- report ---

const REPORT_CELLS = { link: '🔗', broken: '💀', dir: '📁', none: '—' };

function buildReport(state) {
  const { hub, hubScan, agents } = state;
  const names = new Set([...hubScan.keys(), ...agents.flatMap(a => [...a.scan.keys()])]);
  const rows = [];
  const findings = { drift: [], orphanHub: [], agentOnly: [], brokenSymlink: [] };
  for (const n of [...names].sort()) {
    const inAny = agents.some(a => a.scan.has(n));
    const cells = {};
    for (const a of agents) {
      const e = a.scan.get(n);
      if (!e) { cells[a.name] = 'none'; continue; }
      if (e.type === 'symlink') {
        cells[a.name] = e.alive ? 'link' : 'broken';
      } else if (hubScan.has(n) && hubScan.get(n).type === 'dir') {
        const same = dirHash(path.join(a.dir, n)) === dirHash(path.join(hub, n));
        cells[a.name] = same ? 'same' : 'drift';
        if (!same) findings.drift.push(`${a.name}/${n}`);
      } else cells[a.name] = 'dir';
    }
    for (const a of agents) { const e = a.scan.get(n); if (e && e.type === 'symlink' && !e.alive) findings.brokenSymlink.push(`${a.name}/${n}`); }
    if (hubScan.has(n) && !inAny) findings.orphanHub.push(n);
    if (!hubScan.has(n) && inAny) findings.agentOnly.push(n);
    rows.push({ name: n, inHub: hubScan.has(n), cells });
  }
  return { names, rows, findings };
}

function renderReportText(state, report, lang) {
  const { hub, hubScan, agents } = state;
  const T = (key, params) => t(lang, key, params);
  const labelById = Object.fromEntries((state.harnessList || []).map(h => [h.id, h.label || h.id]));
  const agentsPart = agents.map(a => T('report.summaryAgent', { name: a.name, count: a.scan.size })).join('');
  const summary = T('report.summary', { hub: hubScan.size, agents: agentsPart, union: report.names.size });
  const marker = (c) => c === 'same' ? T('report.cellSame') : c === 'drift' ? T('report.cellDrift') : (REPORT_CELLS[c] || c);
  const headerCells = [T('report.headerSkill'), ...agents.map(a => labelById[a.name] || a.name), T('report.headerHub')];
  const lines = [T('report.title'), T('report.generated', { ts: new Date().toISOString().slice(0, 16).replace('T', ' ') }), '', T('report.status', { summary }), '',
    `| ${headerCells.join(' | ')} |`, `|${headerCells.map(() => '---').join('|')}|`];
  for (const r of report.rows) {
    const cells = [r.name, ...agents.map(a => marker(r.cells[a.name])), r.inHub ? '✓' : '—'];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  const section = (titleKey, list) => {
    lines.push('', T(titleKey, { count: list.length }));
    for (const d of list) lines.push(`- ${d}`);
    if (!list.length) lines.push(T('report.none'));
  };
  lines.push('', T('report.findings'));
  section('report.drift', report.findings.drift);
  section('report.orphan', report.findings.orphanHub);
  section('report.broken', report.findings.brokenSymlink);
  section('report.agentOnly', report.findings.agentOnly);
  return lines.join('\n');
}

function cmdReport({ mdPath = null, json = false, resolved = resolveConfig(), log = console.log } = {}) {
  const lang = langOf(resolved);
  const state = collectState(resolved);
  const report = buildReport(state);
  let text;
  if (json) {
    const labelById = Object.fromEntries(state.harnessList.map(h => [h.id, h.label || h.id]));
    text = JSON.stringify({
      generatedAt: new Date().toISOString(),
      hub: state.hub,
      hubSkills: state.hubScan.size,
      agents: state.agents.map(a => ({
        name: a.name, label: labelById[a.name] || a.name, dir: a.dir, skills: a.scan.size, canonical: a.canonical === true,
      })),
      union: report.names.size,
      rows: report.rows,
      findings: report.findings,
    }, null, 2);
  } else {
    text = renderReportText(state, report, lang);
  }
  log(text);
  if (mdPath) {
    fs.writeFileSync(mdPath, text, 'utf8');
    log(t(lang, 'report.markdown', { path: mdPath }));
  }
  return 0;
}

// --- sync ---

function parseAdoptRef(ref) {
  const s = String(ref).trim();
  const i = s.indexOf('/');
  if (i <= 0 || i === s.length - 1) return null;
  return { harness: s.slice(0, i).trim(), name: s.slice(i + 1).trim() };
}

// --adopt <harness>/<name>: drift kopyasını doğrula (korunan ad, yabancı link, olmayan ad → reddet).
function validateAdopt(ref, state, resolved) {
  const parsed = parseAdoptRef(ref);
  if (!parsed) return { ok: false, messageKey: 'sync.adoptInvalidRef', params: { value: String(ref) } };
  const { harness, name } = parsed;
  const agent = state.agents.find(a => a.name === harness);
  if (!agent) {
    return { ok: false, messageKey: 'sync.adoptUnknownHarness', params: { harness, names: state.agents.map(a => a.name).join(', ') || '-' } };
  }
  const protectedSet = new Set((resolved && resolved.config && resolved.config.protected) || [...PROTECTED]);
  if (protectedSet.has(name)) return { ok: false, messageKey: 'sync.adoptProtected', params: { name } };
  const entry = agent.scan.get(name);
  if (!entry) return { ok: false, messageKey: 'sync.adoptNotFound', params: { harness, name } };
  if (entry.type !== 'dir') return { ok: false, messageKey: 'sync.adoptForeign', params: { harness, name } };
  const hubEntry = state.hubScan.get(name);
  const inHub = !!(hubEntry && hubEntry.type === 'dir');
  const refText = `${harness}/${name}`;
  if (!inHub) return { ok: false, messageKey: 'sync.adoptNotDrift', params: { harness, name }, ref: refText };
  const hubPath = path.join(state.hub, name);
  const agentPath = path.join(agent.dir, name);
  let same = false;
  try { same = dirHash(hubPath) === dirHash(agentPath); } catch { same = false; }
  if (same) return { ok: false, messageKey: 'sync.adoptNotDrift', params: { harness, name }, ref: refText };
  return { ok: true, harness, name, ref: refText, hubPath, agentPath };
}

// Kopyayı hub sürümü yap: iki yedek → hub üzerine kopya → günlük. Sonuç: { ok, backup, harnessBackup, journalId } | { ok:false, path }.
function applyAdopt(info, { backupDir, lang, now = new Date() }) {
  for (const p of [info.hubPath, info.agentPath]) {
    const st = lstatOrNull(p);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return { ok: false, path: p, reason: 'unsafe' };
  }
  const hb = backupTree(info.hubPath, { backupDir, segments: ['hub', info.name] });
  if (hb.status !== 'copied') return { ok: false, path: info.hubPath, reason: hb.status };
  const ab = backupTree(info.agentPath, { backupDir, segments: [info.harness, info.name] });
  if (ab.status !== 'copied') return { ok: false, path: info.agentPath, reason: ab.status };
  fs.rmSync(info.hubPath, { recursive: true, force: true });
  try {
    fs.cpSync(info.agentPath, info.hubPath, { recursive: true });
  } catch (err) {
    // Kopya başarısız: yedekten hub'ı geri koy, hatayı yay.
    try { fs.cpSync(hb.backup, info.hubPath, { recursive: true }); } catch { /* yedek yerinde */ }
    throw err;
  }
  const journal = appendJournal({
    backupDir,
    command: 'sync --adopt',
    entries: [{ original: info.hubPath, backup: hb.backup }],
    extra: { harness: info.harness, skill: info.name, harnessBackup: ab.backup },
    now,
  });
  return { ok: true, backup: hb.backup, harnessBackup: ab.backup, journalId: journal.ok ? journal.id : null };
}

function skillSetSummary(setInfo) {
  if (!setInfo || !setInfo.ok || setInfo.name === null) return null;
  return {
    name: setInfo.name,
    source: setInfo.source,
    selected: setInfo.selected,
    excluded: setInfo.exclude,
    unmatchedPatterns: setInfo.unmatchedPatterns,
  };
}

/**
 * sync komutu. Seçenekler:
 *   dryRun          : hiçbir şey yazma
 *   apply           : verilmezse normal sync her zaman uygular (geriye uyum); --adopt ve --prune-redundant
 *                     yalnız apply=true iken uygulanır (yeni mutasyon davranışları önizleme varsayılanı)
 *   json, verbose   : çıktı biçimi
 *   adopt           : "<harness>/<name>" — drift kopyasını hub sürümü olarak benimse
 *   setName, save   : bu çalıştırma için set / activeSet'i kullanıcı config'ine kaydet
 *   pruneRedundant  : kanonik harness'teki gereksiz hub linklerini kaldır (apply ile)
 */
function cmdSync({
  dryRun = false, apply = undefined, json = false, verbose = false,
  adopt = null, setName = undefined, save = false, pruneRedundant = false, backupDir = undefined,
  resolved = resolveConfig(), log = console.log, errorLog = console.error,
} = {}) {
  const lang = langOf(resolved);
  const T = (key, params) => t(lang, key, params);
  const willApply = !dryRun && apply !== false; // --apply verilmeden de normal sync uygular (eski davranış)
  const allowAdopt = willApply && apply === true;
  const allowPrune = willApply && apply === true && pruneRedundant === true;
  const quiet = json ? () => {} : log;

  let state = collectState(resolved);
  const skillNames = [...state.hubScan].filter(([, e]) => e.type === 'dir').map(([n]) => n);
  let setInfo;
  try {
    setInfo = resolveSkillSet({ config: resolved.config, setName, skillNames });
  } catch (e) {
    errorLog(T('sync.setInvalid', { message: e && e.message ? e.message : String(e) }));
    return 1;
  }
  if (!setInfo.ok) {
    errorLog(T('sync.setUnknown', { name: setInfo.name, names: (setInfo.names || []).join(', ') || '-' }));
    return 1;
  }
  const skillSet = toPlanSkillSet(setInfo);
  const backupRoot = typeof backupDir === 'string' && backupDir ? backupDir : resolved.paths.backupDir;
  const result = {
    dryRun: !willApply,
    applied: false,
    hub: state.hub,
    skillSet: skillSetSummary(setInfo),
    saved: null,
    adopt: null,
    backupDir: null,
    actions: [],
    counts: {},
    drift: [],
    skipped: [],
    redundantLinks: [],
    copyFallback: [],
    done: [],
    failed: [],
  };

  // --save: activeSet'i kullanıcı config'ine yaz (atomik + yedek + günlük). dry-run'da yazılmaz.
  if (save) {
    if (setName === undefined || setName === null || String(setName).trim() === '') {
      errorLog(T('sync.saveRequiresSet'));
      return 1;
    }
    if (!willApply) {
      result.saveRequested = setInfo.name;
    } else {
      const r = saveActiveSet({ resolved, name: setInfo.name, backupDir: backupRoot });
      if (!r.ok) {
        if (r.error === 'legacy-mode') errorLog(T('sync.saveLegacyRefused'));
        else errorLog(T('sync.saveFailed', { message: r.message || r.error }));
        return 1;
      }
      result.saved = { path: r.path, backup: r.backup, activeSet: r.activeSet };
      if (!json) {
        log(r.backup
          ? T('sync.setSaved', { name: r.activeSet || 'none', path: r.path, backup: r.backup })
          : T('sync.setSavedNoBackup', { name: r.activeSet || 'none', path: r.path }));
      }
    }
  }

  // --adopt doğrulama (yazmadan önce)
  let adoptInfo = null;
  if (adopt !== null && adopt !== undefined && String(adopt).trim() !== '') {
    adoptInfo = validateAdopt(adopt, state, resolved);
    if (!adoptInfo.ok) {
      errorLog(T(adoptInfo.messageKey, adoptInfo.params));
      return 1;
    }
    result.adopt = { ref: adoptInfo.ref, harness: adoptInfo.harness, name: adoptInfo.name, applied: false, backupDir: backupRoot };
  }

  if (adoptInfo && !allowAdopt) {
    // Önizleme: hiçbir şey yazma; benimseme adımlarını ve planı göster.
    result.adopt.preview = true;
    const plan = planSync({ hub: state.hub, agents: state.agents, hubScan: state.hubScan, protected: new Set(resolved.config.protected || []), skillSet });
    const mutating = plan.actions.filter(a => !a.kind.startsWith('skip') && a.kind !== 'redundant-link');
    result.actions = plan.actions;
    result.counts = countByKind(mutating);
    result.drift = plan.drift;
    result.skipped = plan.actions.filter(a => a !== null && a.kind !== 'skip-drift' && (a.kind.startsWith('skip') || a.kind === 'redundant-link'));
    if (json) {
      log(JSON.stringify(result, null, 2));
    } else {
      log(T('sync.adoptPreview', {
        harness: adoptInfo.harness, name: adoptInfo.name, backupDir: backupRoot, ref: adoptInfo.ref,
      }));
      log('');
      printPlan({ mutating, plan, setInfo, willApply: false, verbose, lang, log });
    }
    return 0;
  }

  if (adoptInfo) {
    let applied;
    try {
      applied = applyAdopt(adoptInfo, { backupDir: backupRoot, lang });
    } catch (e) {
      errorLog(T('sync.failedLine', { kind: 'adopt', agent: adoptInfo.harness, name: adoptInfo.name, message: e && e.message ? e.message : String(e) }));
      return 1;
    }
    if (!applied.ok) {
      errorLog(T('sync.adoptBackupFailed', { path: applied.path }));
      return 1;
    }
    result.adopt.applied = true;
    result.adopt.backup = applied.backup;
    result.adopt.harnessBackup = applied.harnessBackup;
    result.adopt.journalId = applied.journalId;
    result.backupDir = backupRoot;
    if (!json) log(T('sync.adoptApplied', { harness: adoptInfo.harness, name: adoptInfo.name, backup: applied.backup }));
    state = collectState(resolved); // hub değişti: yeniden tara, her harness'i yeni sürüme bağla
    result.hub = state.hub;
  }

  const protectedSet = new Set(resolved.config.protected || []);
  const plan = planSync({ hub: state.hub, agents: state.agents, hubScan: state.hubScan, protected: protectedSet, skillSet });
  const mutating = plan.actions.filter(a => !a.kind.startsWith('skip') && (a.kind !== 'redundant-link' || allowPrune));
  const skipped = plan.actions.filter(a => a.kind.startsWith('skip') && a.kind !== 'skip-drift');
  const redundantLinks = plan.actions.filter(a => a.kind === 'redundant-link');
  result.actions = plan.actions;
  result.counts = countByKind(mutating);
  result.drift = plan.drift;
  result.skipped = skipped;
  result.redundantLinks = redundantLinks;

  if (json) {
    if (mutating.length === 0) {
      log(JSON.stringify(result, null, 2));
      return 0;
    }
    if (!willApply) {
      log(JSON.stringify(result, null, 2));
      return 0;
    }
  } else {
    printPlan({ mutating, plan, setInfo, willApply, verbose, lang, log });
    if (redundantLinks.length && !allowPrune && !verbose) log(T('sync.pruneNote', { count: redundantLinks.length }));
    if (mutating.length === 0) { log(T('sync.alreadySynced')); return 0; }
    if (!willApply) return 0;
  }

  result.applied = true;
  result.backupDir = backupRoot;
  if (!json) log(T('sync.backupDir', { dir: backupRoot }));
  const { done, failed, copied } = executePlan(plan.actions, {
    hub: state.hub, agentsByName: state.agentsByName, backupDir: backupRoot, lang, pruneRedundant: allowPrune, log: quiet,
  });
  result.done = done;
  result.failed = failed;
  result.copyFallback = copied;
  if (json) {
    log(JSON.stringify(result, null, 2));
  } else {
    for (const a of done) log(T('sync.doneLine', a));
    log(T(failed.length ? 'sync.finishFailed' : 'sync.finishOk', { count: failed.length }));
    if (copied.length) log(T('sync.copyFallbackSummary', { count: copied.length }));
  }
  return failed.length ? 1 : 0;
}

function countByKind(actions) {
  const counts = {};
  for (const a of actions) counts[a.kind] = (counts[a.kind] || 0) + 1;
  return counts;
}

function printPlan({ mutating, plan, setInfo, willApply, verbose, lang, log }) {
  const T = (key, params) => t(lang, key, params);
  const driftPart = plan.drift.length ? T('sync.planDrift', { count: plan.drift.length }) : '';
  const setPart = setInfo && setInfo.name ? T('sync.planSet', { name: setInfo.name }) : '';
  log(T('sync.plan', { count: mutating.length, counts: JSON.stringify(countByKind(mutating)), drift: driftPart, set: setPart }));
  for (const a of mutating) log(T(willApply ? 'sync.planLine' : 'sync.planLineDryRun', a));
  for (const d of plan.drift) log(T('sync.skipDriftLine', d));
  if (verbose) {
    for (const a of plan.actions) {
      if (!SKIP_KINDS_WITH_REASON.includes(a.kind)) continue;
      log(T('sync.skipVerboseLine', { ...a, reason: T(`sync.reason.${a.kind}`) }));
    }
  }
}

module.exports = {
  PROTECTED,
  scanDir, dirHash, isEmptyDir, makeLink, isLinkTarget, planSync,
  executePlan, readLock, ACTION_ORDER, defaultBackupDir,
  collectState, cmdReport, cmdSync,
  parseAdoptRef, validateAdopt, applyAdopt,
};
