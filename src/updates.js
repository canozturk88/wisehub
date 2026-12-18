'use strict';
// wise-skill-hub — updates modülü: upstream check, checkUpdate, cmdCheck, cmdApply.
// Config'e duyarlı (resolveConfig / resolved); legacy modda davranış korunur.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig, isLegacyHubRoot, expandHome } = require('./config.js');
const { scanDir, planSync, executePlan, readLock, defaultBackupDir, collectState } = require('./sync.js');

function repoFromUrl(url) {
  const m = /github\.com[/:]([^/]+)\/([^/.#]+)/.exec(url || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

async function checkUpstream(lockSkills, fetchImpl = fetch) {
  const out = [];
  if (!lockSkills || typeof lockSkills !== 'object' || Array.isArray(lockSkills)) return out;
  for (const [name, e] of Object.entries(lockSkills)) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      out.push({ name, source: null, error: 'geçersiz lock girdisi' });
      continue;
    }
    const rp = repoFromUrl(e.sourceUrl);
    if (!rp) { out.push({ name, source: e.source, error: 'sourceUrl yok/çözülemedi' }); continue; }
    const rel = (e.skillPath || '').split('/').slice(0, -1).join('/'); // ".../SKILL.md" → dizin
    const q = rel ? `&path=${encodeURIComponent(rel + '/')}` : '';
    const url = `https://api.github.com/repos/${rp.owner}/${rp.repo}/commits?per_page=1${q}`;
    try {
      const res = await fetchImpl(url);
      if (res.status === 403 || res.status === 429) { out.push({ name, source: e.source, error: `GitHub API limit (${res.status})` }); continue; }
      if (!res.ok) { out.push({ name, source: e.source, error: `HTTP ${res.status}` }); continue; }
      const data = await res.json();
      const latest = Array.isArray(data) && data[0];
      if (!latest) { out.push({ name, source: e.source, note: 'upstream yolda commit yok' }); continue; }
      const when = latest.commit && latest.commit.committer && latest.commit.committer.date;
      let outdated = false;
      if (e.commit && latest.sha !== e.commit) outdated = true;
      else if (when && e.updatedAt && new Date(when) > new Date(e.updatedAt)) outdated = true;
      out.push({ name, source: e.source, outdated, localUpdatedAt: e.updatedAt, upstreamDate: when, upstreamSha: latest.sha });
    } catch (err) {
      out.push({ name, source: e.source, error: String((err && err.message) || err) });
    }
  }
  return out;
}

// Generic version marker parser: finds a `version` key in TOML (`version = "1.2.3"`)
// or YAML (`version: 1.2.3`), plus an optional `lastUpdated` timestamp.
function parseVersionMarker(text) {
  if (typeof text !== 'string') return null;
  const v = /^[ \t]*version[ \t]*[:=][ \t]*["']?([\w.\-]+)["']?/m.exec(text);
  if (!v) return null;
  const u = /lastUpdated[ \t]*[:=][ \t]*["']?([\dT:.\-Z]+)["']?/.exec(text);
  return { version: v[1], lastUpdated: u ? u[1] : null };
}

function checkUpdate(id, def, { homeDir = os.homedir(), runImpl } = {}) {
  if (!runImpl) {
    const { spawnSync } = require('child_process');
    runImpl = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  }
  const d = def || {};
  let local = null;
  if (d.versionFile) {
    try {
      const vf = expandHome(d.versionFile, homeDir);
      if (fs.existsSync(vf)) {
        const v = parseVersionMarker(fs.readFileSync(vf, 'utf8'));
        if (v) local = v;
      }
    } catch {}
  }
  if (!local && d.manifestFile) {
    try {
      const mf = expandHome(d.manifestFile, homeDir);
      if (fs.existsSync(mf)) {
        const m = parseVersionMarker(fs.readFileSync(mf, 'utf8'));
        if (m) local = m;
      }
    } catch {}
  }
  let latest = null, npmError = null;
  if (typeof d.pkg === 'string' && d.pkg.trim().length > 0) {
    try {
      const r = runImpl('npm', ['view', d.pkg, 'version']);
      latest = ((r && r.stdout || '').trim() || null);
      if (r && r.status !== 0) npmError = `npm view exit ${r.status}`;
    } catch (e) { npmError = String((e && e.message) || e); }
  }
  return {
    id,
    local: local ? local.version : null,
    lastUpdated: local ? local.lastUpdated : null,
    latest, npmError,
    outdated: !!(local && latest && local.version !== latest),
  };
}

async function cmdCheck({ resolved = resolveConfig(), fetchImpl = fetch, runImpl, log = console.log } = {}) {
  const lock = readLock(resolved.paths.lockFile);
  const hubScan = scanDir(resolved.paths.skillsDir);
  log('=== wise-skill-hub check (salt-rapor) ===\n');
  const lockSkills = lock && lock.skills && typeof lock.skills === 'object' && !Array.isArray(lock.skills) ? lock.skills : {};
  const updatable = Object.fromEntries(
    Object.entries(lockSkills).filter(([, e]) => e && typeof e === 'object' && !Array.isArray(e) && e.sourceType !== 'setup')
  );
  const results = await checkUpstream(updatable, fetchImpl);
  const outdated = results.filter(r => r.outdated);
  const errored = results.filter(r => r.error);
  log(`Lock'lu skill'ler: ${results.length} · güncel değil: ${outdated.length} · check edilemedi: ${errored.length}`);
  for (const r of outdated) log(`  ⬆ ${r.name} (${r.source}) — yerel: ${r.localUpdatedAt} · upstream: ${r.upstreamDate}`);
  for (const r of errored) log(`  ⚠ ${r.name}: ${r.error}`);
  const lockNames = new Set(Object.keys(lockSkills));
  const protectedSet = new Set(resolved.config.protected || []);
  const noSource = [...hubScan.keys()].filter(n => !lockNames.has(n) && !protectedSet.has(n));
  if (noSource.length) log(`\nKaynak kaydı yok (manuel güncelleme): ${noSource.join(', ')}`);
  const updates = resolved.config.updates || {};
  const updateResults = [];
  for (const [id, def] of Object.entries(updates)) {
    const u = checkUpdate(id, def, { homeDir: resolved.paths.home, runImpl });
    updateResults.push(u);
    log(`\n${u.id}: yerel ${u.local || 'bilinmiyor'}${u.lastUpdated ? ` (${u.lastUpdated.slice(0, 10)})` : ''} · npm latest ${u.latest || (u.npmError ? `? (${u.npmError})` : '?')}${u.outdated ? ' ⬆ GÜNCELLEME VAR' : ''}`);
  }
  if (outdated.length) log(`\nUygulamak için: wise-skill-hub apply ${outdated.map(r => r.name).join(' ')}`);
  for (const u of updateResults) {
    if (!u.outdated) continue;
    const def = updates[u.id];
    if (def && typeof def.cmd === 'string' && def.cmd.trim()) {
      log(`\n${u.id} güncellemesi için: wise-skill-hub apply --update ${u.id}`);
    }
  }
  return 0;
}

function shellSplit(cmd) {
  // Basit split (tırnak içermeyen komutlar için): "npx some-tool@latest install" → ['npx','some-tool@latest','install']
  return cmd.trim().split(/\s+/);
}

async function cmdApply(names, flags, deps = {}) {
  const resolved = deps.resolved || resolveConfig();
  const legacyRoot = isLegacyHubRoot(resolved.config.hub.root, resolved.paths.home);
  const spawnImpl = deps.spawnImpl || ((cmd, args, opts) => {
    const { spawnSync } = require('child_process');
    return spawnSync(cmd, args || [], { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  });
  const collect = deps.collectStateImpl
    ? () => deps.collectStateImpl(resolved)
    : () => collectState(resolved);
  const backupDir = deps.backupDir !== undefined
    ? deps.backupDir
    : (resolved.paths.backupDir || defaultBackupDir(resolved.paths.home));
  console.log('=== wise-skill-hub apply ===');
  // 1) Hub yedeği (güncellenecek skill'ler; isimsiz apply = full update → TÜM hub yedeklenir)
  if (backupDir) {
    const st0 = collect();
    const hub0 = st0.hub || resolved.paths.skillsDir; // test enjeksiyonu: fake state kendi hub yolunu taşır
    if (names.length) {
      for (const n of names) {
        if (st0.hubScan.has(n) && fs.existsSync(path.join(hub0, n))) {
          fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
          console.log(`  yedek: hub/${n}`);
        }
      }
    } else {
      console.log('Full update — tüm hub yedekleniyor');
      for (const [n, e] of st0.hubScan) {
        // Yalnız dir girdileri; symlink'lerin hedefleri zaten başka yerde (yedeklenmez).
        if (e.type !== 'dir' || !fs.existsSync(path.join(hub0, n))) continue;
        fs.cpSync(path.join(hub0, n), path.join(backupDir, 'hub', n), { recursive: true });
        console.log(`  yedek: hub/${n}`);
      }
    }
  }
  // 2) skills CLI update — yalnız legacy kökte
  // Spec "Hata yönetimi": CLI/npm başarısız → stderr yazdır, diğer adımlarla devam et, ÇIKIŞ KODU 1.
  let updateFailed = false;
  if (legacyRoot) {
    const args = ['skills', 'update', '-g', '-y'];
    if (names.length) args.push(...names);
    console.log(`\n$ npx ${args.join(' ')}`);
    const r1 = spawnImpl('npx', args, { stdio: 'inherit' });
    if (r1 && r1.status !== 0) { updateFailed = true; console.error(`skills update exit ${r1.status} — senkron adımı yine çalışacak`); }
  } else {
    console.log('\nskills CLI update atlandı — güncellemeler `hub pull` ile');
  }
  // 3) Yapılandırılmış araç güncellemesi (--update <id>; kullanıcı apply'ı elle çalıştırdı = onay)
  if (flags.update) {
    const id = typeof flags.update === 'string' ? flags.update : null;
    const def = id && resolved.config.updates && resolved.config.updates[id];
    if (def && typeof def.cmd === 'string' && def.cmd.trim()) {
      console.log(`\n$ ${def.cmd}`);
      const parts = shellSplit(def.cmd);
      const r2 = spawnImpl(parts[0], parts.slice(1), { stdio: 'inherit' });
      if (r2 && r2.status !== 0) { updateFailed = true; console.error(`update ${id} exit ${r2.status}`); }
    } else {
      console.error(`Hata: updates.${id || '?'} yapılandırılmamış — --update çalıştırılamıyor`);
      updateFailed = true;
    }
  }
  // 4) Otomatik senkron (güncelleme sonrası dosya/link değişimlerini yakala)
  console.log('\n--- senkron adımı ---');
  const state = collect();
  const hub = state.hub || resolved.paths.skillsDir;
  const protectedSet = new Set(resolved.config.protected || []);
  const { actions } = planSync({ hub, agents: state.agents, hubScan: state.hubScan, protected: protectedSet });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  if (mutating.length) {
    const { failed } = executePlan(actions, { hub, agentsByName: state.agentsByName, backupDir, log: (m) => console.log(m) });
    console.log(`Senkron: ${failed.length ? failed.length + ' başarısız' : 'tamam'} ✓`);
    return (updateFailed || failed.length) ? 1 : 0;
  }
  console.log('Senkron: değişiklik yok ✓');
  return updateFailed ? 1 : 0;
}

module.exports = {
  repoFromUrl, checkUpstream, parseVersionMarker,
  checkUpdate, shellSplit, cmdCheck, cmdApply,
};
