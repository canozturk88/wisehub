# skill-sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Üç coding ajanın (Claude Code, opencode, pi) skill'lerini tek hub'da (`~/.agents/skills`) senkronlayan, güncellemeleri raporlayan ve onayla uygulayan çapraz-platform bir CLI oluşturmak.

**Architecture:** Tek dosyalık Node CLI (`skill-sync.js`, sıfır bağımlılık, Node ≥ 18). Hub tek doğruluk kaynağı; ajan dizinlerindeki kopyalar diff doğrulaması sonra junction (Windows) / symlink (Unix) ile değiştirilir. Güncelleme kontrolü `skills` CLI lockfile'ı + GitHub API (tarih/SHA karşılaştırma) + `npm view bmad-method version`. Güncelleme politikası: raporla + kullanıcı onayı (`apply` yalnız manuel çalıştırılır).

**Tech Stack:** Node.js ≥ 18 (kullanıcıda 22.24.0), `node:test` + `node:assert` (gömülü test, sıfır bağımlılık), `child_process.spawnSync`, GitHub REST API v3 (auth'suz).

**Spec:** `C:\Users\Can\docs\superpowers\specs\2026-12-11-skill-sync-design.md`

## Global Constraints

- Sıfır npm bağımlılığı; yalnız Node gömülü modüller (`fs`, `path`, `os`, `crypto`, `child_process`, `node:test`).
- Tek dosya CLI: `skill-sync.js` (~400-500 satır) + test dosyası `skill-sync.test.js`.
- Çapraz platform: Windows → `fs.symlinkSync(t, p, 'junction')`, macOS/Linux → `fs.symlinkSync(t, p)`. Mevcut symlink'ler korunur, yalnızca yenileri oluşturulur.
- DRIFT kopya (hub ile içerik farklı) ASLA otomatik üzerine yazılmaz; yalnız raporlanır.
- Korunan isimler (`PROTECTED`): `aso`, `ego-browser` — hiçbir action uygulanmaz.
- `apply`/migration yalnız kullanıcı manuel çalıştırınca; `sync` varsayılan olarak plan gösterir, `--dry-run` ile de zorlanabilir.
- Yollar `os.homedir()` + `path.join` ile üretilir (Mac uyumu); sabit yol string'i yok.
- Her task sonunda commit (Task 1'de `git init`; uzak repo Task 7'de).
- Ağ hatası/rate-limit `check`'i çökertmez; ilgili satır "check edilemedi" olarak raporlanır.

**Dizinler (gerçek ortam):**
- hub: `~/.agents/skills` (30 skill) + `~/.agents/.skill-lock.json` (27 girdi)
- claude: `~/.claude/skills` · opencode: `~/.config/opencode/skills` · pi: `~/.pi/agent/skills`
- bmad manifest: `~/_bmad/_config/manifest.yaml` (`installation.version: 6.12.4`)
- gsd yedeği `~/gsd-yedek-2026-12-11.tar.gz` bu planla ilgisi yok (Task 0 olarak tamamlandı)

---

### Task 1: Repo iskeleti + temel yardımcılar (scanDir, dirHash, isEmptyDir, makeLink)

**Files:**
- Create: `C:\Users\Can\skill-sync\package.json`
- Create: `C:\Users\Can\skill-sync\skill-sync.js`
- Create: `C:\Users\Can\skill-sync\skill-sync.test.js`
- Create: `C:\Users\Can\skill-sync\README.md`

**Interfaces:**
- Produces:
  - `scanDir(dir: string) → Map<string, {type:'symlink'|'dir', target:string|null, alive:boolean}>`
  - `dirHash(dir: string) → string` (12 hex; içerik bazlı)
  - `isEmptyDir(dir: string) → boolean`
  - `makeLink(target: string, linkPath: string) → 'junction'|'symlink'|'copy'`
  - Sabitler: `HOME`, `P` (`hub`, `lockFile`, `bmadManifest`), `AGENTS` (`[{name,dir}]`), `PROTECTED` (Set: aso, ego-browser), `BMAD_UPDATE_CMD`
  - `module.exports` ile dışa aktarım (testler için); `require.main === module` ise CLI çalışır.

- [ ] **Step 1: `package.json` oluştur**

```json
{
  "name": "skill-sync",
  "version": "0.1.0",
  "description": "Hub-based skill sync + update checker for Claude Code, opencode, pi",
  "type": "commonjs",
  "main": "skill-sync.js",
  "bin": { "skill-sync": "./skill-sync.js" },
  "engines": { "node": ">=18" },
  "scripts": { "test": "node --test skill-sync.test.js" }
}
```

- [ ] **Step 2: Başarısız testi yaz — `skill-sync.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { scanDir, dirHash, isEmptyDir, makeLink } = require('./skill-sync.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'skillsync-test-')); }

test('scanDir: symlink ve gerçek klasörü ayırır, hedefi okur', () => {
  const root = tmpdir();
  const src = path.join(root, 'src-skill'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'x');
  const agents = path.join(root, 'agents'); fs.mkdirSync(agents);
  const link = path.join(agents, 'linked');
  fs.symlinkSync(src, link, process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(agents, 'realcopy'));
  const scan = scanDir(agents);
  assert.equal(scan.get('linked').type, 'symlink');
  assert.equal(scan.get('linked').alive, true);
  assert.equal(scan.get('realcopy').type, 'dir');
  assert.ok(scan.get('linked').target);
});

test('dirHash: aynı içerik aynı hash, farklı içerik farklı hash', () => {
  const root = tmpdir();
  const a = path.join(root, 'a'); fs.mkdirSync(path.join(a, 'sub'));
  fs.writeFileSync(path.join(a, 'SKILL.md'), 'icerik');
  fs.writeFileSync(path.join(a, 'sub', 'x.txt'), '1');
  const b = path.join(root, 'b'); fs.cpSync(a, b, { recursive: true });
  assert.equal(dirHash(a), dirHash(b));
  fs.writeFileSync(path.join(b, 'SKILL.md'), 'degisti');
  assert.notEqual(dirHash(a), dirHash(b));
});

test('isEmptyDir: boş klasör true, dolu false', () => {
  const root = tmpdir();
  const e = path.join(root, 'empty'); fs.mkdirSync(e);
  const d = path.join(root, 'dolu'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'f'), '1');
  assert.equal(isEmptyDir(e), true);
  assert.equal(isEmptyDir(d), false);
  assert.equal(isEmptyDir(path.join(root, 'yok')), false);
});

test('makeLink: hedefe ulaşılabilir link/kopya oluşturur', () => {
  const root = tmpdir();
  const src = path.join(root, 'src'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'SKILL.md'), 'v');
  const linkPath = path.join(root, 'link');
  const how = makeLink(src, linkPath);
  assert.ok(['junction', 'symlink', 'copy'].includes(how));
  assert.equal(fs.readFileSync(path.join(linkPath, 'SKILL.md'), 'utf8'), 'v');
});
```

- [ ] **Step 3: Testi çalıştır — FAIL bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: `Cannot find module './skill-sync.js'` (modül yok → FAIL)

- [ ] **Step 4: `skill-sync.js` iskeletini yaz**

```js
#!/usr/bin/env node
'use strict';
// skill-sync — hub (tek doğruluk kaynağı) → ajan dizinleri senkron + güncelleme raporu.
// Çapraz platform: Windows junction, Unix symlink. Sıfır bağımlılık, Node >= 18.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const HOME = os.homedir();
const P = {
  hub: path.join(HOME, '.agents', 'skills'),
  lockFile: path.join(HOME, '.agents', '.skill-lock.json'),
  bmadManifest: path.join(HOME, '_bmad', '_config', 'manifest.yaml'),
};
const AGENTS = [
  { name: 'claude', dir: path.join(HOME, '.claude', 'skills') },
  { name: 'opencode', dir: path.join(HOME, '.config', 'opencode', 'skills') },
  { name: 'pi', dir: path.join(HOME, '.pi', 'agent', 'skills') },
];
const PROTECTED = new Set(['aso', 'ego-browser']);
const BMAD_UPDATE_CMD = 'npx bmad-method@latest install';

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

function dirHash(dir) {
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { h.update(e.name + '/'); walk(p); }
      else if (e.isFile()) { h.update(e.name); try { h.update(fs.readFileSync(p)); } catch {} }
    }
  };
  try { walk(dir); } catch {}
  return h.digest('hex').slice(0, 12);
}

function isEmptyDir(dir) {
  try { return fs.readdirSync(dir).length === 0; } catch { return false; }
}

function makeLink(target, linkPath) {
  try {
    if (process.platform === 'win32') return fs.symlinkSync(target, linkPath, 'junction') || 'junction';
    fs.symlinkSync(target, linkPath);
    return 'symlink';
  } catch {
    fs.cpSync(target, linkPath, { recursive: true });
    return 'copy';
  }
}

// --- komutlar Task 2-5'te eklenecek ---

module.exports = { HOME, P, AGENTS, PROTECTED, BMAD_UPDATE_CMD, scanDir, dirHash, isEmptyDir, makeLink };

if (require.main === module) {
  console.log('skill-sync: komutlar Task 2-5\'te eklenecek (şimdilik iskelet).');
}
```

- [ ] **Step 5: Testleri çalıştır — PASS bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: 4 test PASS

- [ ] **Step 6: `git init` + `.gitignore` + commit**

```bash
cd /c/Users/Can/skill-sync
git init -b main
printf "node_modules/\nskill-sync-backup-*/\n" > .gitignore
git add -A && git commit -m "feat: skill-sync iskeleti — scanDir/dirHash/isEmptyDir/makeLink + testler"
```

Not: Uzak repo (özel GitHub) Task 7'de bağlanacak. README.md şimdilik 3 satır: ad, amaç, "kurulum Task 6-7'de".

---

### Task 2: `planSync` — saf senkron planlama mantığı

**Files:**
- Modify: `C:\Users\Can\skill-sync\skill-sync.js` (yeni fonksiyon + export)
- Modify: `C:\Users\Can\skill-sync\skill-sync.test.js` (yeni testler)

**Interfaces:**
- Consumes: `scanDir`, `dirHash`, `isEmptyDir`, `PROTECTED` (Task 1)
- Produces: `planSync({ hub, agents, hubScan }) → { actions: Action[], drift: {agent,name}[] }`
  - `agents: [{ name, dir, scan: Map }]` (scan = `scanDir(agent.dir)` sonucu), `hubScan = scanDir(hub)`
  - Action türleri (tam adlar — Task 3/5/6 bunları kullanacak):
    - `{kind:'link', agent, name, target}` — eksik link oluştur (target = hub yolu)
    - `{kind:'convert', agent, name, target}` — özdeş kopyayı sil + hub'a link
    - `{kind:'move', agent, name}` — kanonik kopyayı hub'a taşı + ajanda link (target executePlan'da hesaplanır)
    - `{kind:'fix-broken', agent, name, target}` — ölü symlink'i sil + yeniden link
    - `{kind:'remove-empty', agent, name}` — boş klasörü sil
    - `{kind:'skip-protected'|'skip-drift'|'skip-symlink', agent, name}` — yalnız rapor

- [ ] **Step 1: Başarısız testleri yaz — `skill-sync.test.js` sonuna**

```js
const { planSync } = require('./skill-sync.js');

function mkAgent(root, name, entries) {
  const dir = path.join(root, 'agents', name); fs.mkdirSync(dir, { recursive: true });
  for (const [n, v] of Object.entries(entries)) {
    if (v === 'dir') { fs.mkdirSync(path.join(dir, n)); fs.writeFileSync(path.join(dir, n, 'SKILL.md'), 'X'); }
    else if (v === 'dir-diff') { fs.mkdirSync(path.join(dir, n)); fs.writeFileSync(path.join(dir, n, 'SKILL.md'), 'DIFFERENT'); }
    else if (v === 'empty') { fs.mkdirSync(path.join(dir, n)); }
    else if (v === 'broken-link') {
      const ghost = path.join(root, 'ghost-' + n); // hedefi olmayan link
      try { fs.symlinkSync(ghost, path.join(dir, n), process.platform === 'win32' ? 'junction' : 'dir'); } catch {}
    }
  }
  return { name, dir, scan: scanDir(dir) };
}

test('planSync: hub skill\'i ajanlarda yoksa her ajanda link action üretir', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  const agents = [mkAgent(root, 'claude', {}), mkAgent(root, 'opencode', {}), mkAgent(root, 'pi', {})];
  const { actions } = planSync({ hub, agents, hubScan: scanDir(hub) });
  const links = actions.filter(a => a.kind === 'link').map(a => `${a.agent}:${a.name}`);
  assert.deepEqual(links.sort(), ['claude:skill-a', 'opencode:skill-a', 'pi:skill-a']);
});

test('planSync: özdeş kopya convert, farklı kopya skip-drift', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  fs.mkdirSync(path.join(hub, 'skill-same')); fs.writeFileSync(path.join(hub, 'skill-same', 'SKILL.md'), 'S');
  const c = mkAgent(root, 'claude', { 'skill-a': 'dir' });           // hub'la farklı (A vs X) → drift
  const o = mkAgent(root, 'opencode', { 'skill-same': 'dir' });      // önce farklı içerikli
  fs.rmSync(path.join(o.dir, 'skill-same'), { recursive: true, force: true });
  fs.cpSync(path.join(hub, 'skill-same'), path.join(o.dir, 'skill-same'), { recursive: true }); // özdeş yap
  o.scan = scanDir(o.dir);
  const { actions, drift } = planSync({ hub, agents: [c, o], hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'convert' && a.agent === 'opencode' && a.name === 'skill-same'));
  assert.ok(actions.some(a => a.kind === 'skip-drift' && a.agent === 'claude' && a.name === 'skill-a'));
  assert.equal(drift.length, 1);
});

test('planSync: hub\'da olmayan kopya — ilk ajan kanonik move, diğerleri convert/drift', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  const c = mkAgent(root, 'claude', { 'orphan-skill': 'dir' });
  const o = mkAgent(root, 'opencode', { 'orphan-skill': 'dir' });  // aynı içerik (mkAgent 'X' yazar)
  const p = mkAgent(root, 'pi', { 'orphan-skill': 'dir-diff' });    // farklı
  const { actions } = planSync({ hub, agents: [c, o, p], hubScan: scanDir(hub) });
  const move = actions.find(a => a.kind === 'move');
  assert.ok(move && move.agent === 'claude' && move.name === 'orphan-skill', 'claude kanonik (alfabetik ilk)');
  assert.ok(actions.some(a => a.kind === 'convert' && a.agent === 'opencode'), 'move sonrası özdeş → convert');
  assert.ok(actions.some(a => a.kind === 'skip-drift' && a.agent === 'pi'));
});

test('planSync: PROTECTED atlanır, boş klasör remove-empty, PROTECTED ölü symlink\'e dokunmaz', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub);
  fs.mkdirSync(path.join(hub, 'skill-a')); fs.writeFileSync(path.join(hub, 'skill-a', 'SKILL.md'), 'A');
  const c = mkAgent(root, 'claude', { 'aso': 'dir', 'learned': 'empty', 'ego-browser': 'broken-link' });
  const { actions } = planSync({ hub, agents: [c, mkAgent(root, 'opencode', {}), mkAgent(root, 'pi', {})], hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'skip-protected' && a.name === 'aso'));
  assert.ok(actions.some(a => a.kind === 'remove-empty' && a.name === 'learned'));
  assert.ok(!actions.some(a => a.kind === 'fix-broken' && a.name === 'ego-browser'), 'PROTECTED ölü symlinke de dokunmaz');
});
```

- [ ] **Step 2: Testi çalıştır — FAIL bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: planSync testleri FAIL (`planSync is not a function` / actions undefined)

- [ ] **Step 3: `planSync` implementasyonunu `skill-sync.js`'e ekle (export'a da ekle)**

```js
function planSync({ hub, agents, hubScan }) {
  const actions = [];
  const drift = [];
  const hubNames = new Set(hubScan.keys());
  const hubHash = new Map();
  for (const [n, e] of hubScan) {
    if (e.type === 'dir') hubHash.set(n, dirHash(path.join(hub, n)));
  }
  // Hub'da olmayan isimler için kanonik kaynak: alfabetik ilk ajandaki gerçek klasör
  const canonical = new Map(); // name -> { agent, dir }
  const agentOrder = [...agents].sort((a, b) => a.name.localeCompare(b.name));
  for (const agent of agentOrder) {
    for (const [name, e] of agent.scan) {
      if (e.type !== 'dir' || PROTECTED.has(name) || hubNames.has(name)) continue;
      if (!canonical.has(name)) canonical.set(name, { agent: agent.name, dir: path.join(agent.dir, name) });
    }
  }
  const baseHash = (name) => {
    if (hubHash.has(name)) return hubHash.get(name);
    if (canonical.has(name)) return dirHash(canonical.get(name).dir);
    return null;
  };
  const targetFor = (name) => path.join(hub, name);

  for (const agent of agents) {
    for (const [name, e] of agent.scan) {
      if (PROTECTED.has(name)) { actions.push({ kind: 'skip-protected', agent: agent.name, name }); continue; }
      if (e.type === 'symlink') {
        if (!e.alive && (hubNames.has(name) || canonical.has(name))) {
          actions.push({ kind: 'fix-broken', agent: agent.name, name, target: targetFor(name) });
        } else {
          actions.push({ kind: 'skip-symlink', agent: agent.name, name });
        }
        continue;
      }
      // type === 'dir'
      if (isEmptyDir(path.join(agent.dir, name))) { actions.push({ kind: 'remove-empty', agent: agent.name, name }); continue; }
      const inHub = hubNames.has(name);
      const isCanon = canonical.has(name) && canonical.get(name).agent === agent.name && !inHub;
      if (inHub || canonical.has(name)) {
        const bh = baseHash(name);
        const ah = dirHash(path.join(agent.dir, name));
        if (bh === ah) {
          actions.push(isCanon ? { kind: 'move', agent: agent.name, name } : { kind: 'convert', agent: agent.name, name, target: targetFor(name) });
        } else {
          actions.push({ kind: 'skip-drift', agent: agent.name, name });
          drift.push({ agent: agent.name, name });
        }
      }
    }
  }
  // Eksik linkler: hub + kanonik isimler için, ajan dizininde hiç yoksa
  const wanted = new Set([...hubNames, ...canonical.keys()]);
  for (const name of wanted) {
    if (PROTECTED.has(name)) continue;
    for (const agent of agents) {
      if (agent.scan.has(name)) continue; // bu ajan için zaten action üretildi (move/convert/skip)
      actions.push({ kind: 'link', agent: agent.name, name, target: targetFor(name) });
    }
  }
  return { actions, drift };
}
```

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: PASS (4 eski + 4 yeni = 8)

- [ ] **Step 5: Commit**

```bash
cd /c/Users/Can/skill-sync && git add -A && git commit -m "feat: planSync — saf senkron planlama (link/convert/move/drift/protected)"
```

---

### Task 3: `executePlan` + `report` + `sync` komutu + npm link

**Files:**
- Modify: `C:\Users\Can\skill-sync\skill-sync.js`
- Modify: `C:\Users\Can\skill-sync\skill-sync.test.js`

**Interfaces:**
- Consumes: `planSync`, `scanDir`, `dirHash`, `makeLink`, `isEmptyDir`, `P`, `AGENTS`, `PROTECTED`, `HOME`
- Produces:
  - `executePlan(actions, { hub, agentsByName, backupDir, log }) → { done: Action[], failed: Action[] }`
  - `readLock(lockPath) → {skills:{...}}` (Task 4/5'te de kullanılacak)
  - `collectState() → { hubScan, agents, agentsByName }` (Task 5'te enjeksiyon noktası)
  - `defaultBackupDir() → string` (`~/skill-sync-backup-<YYYY-MM-DD>`)
  - `cmdReport({ mdPath })`, `cmdSync({ dryRun })`, `main(argv)`
  - Backup kuralı: yalnız mutation action varsa (`move/convert/fix-broken`) oluşur.

- [ ] **Step 1: Başarısız testleri yaz — `skill-sync.test.js` sonuna**

```js
const { executePlan, readLock } = require('./skill-sync.js');

function ctx(root) {
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub, { recursive: true });
  const agents = ['claude', 'opencode', 'pi'].map(n => {
    const dir = path.join(root, 'agents', n); fs.mkdirSync(dir, { recursive: true });
    return { name: n, dir, scan: scanDir(dir) };
  });
  return { hub, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

test('executePlan: move hub\'a taşır + ajanda link oluşturur; backup yazılır', () => {
  const root = tmpdir(); const c = ctx(root);
  fs.mkdirSync(path.join(c.agents[0].dir, 'orphan')); fs.writeFileSync(path.join(c.agents[0].dir, 'orphan', 'SKILL.md'), 'O');
  const backupDir = path.join(root, 'backup');
  const { done, failed } = executePlan(
    [{ kind: 'move', agent: 'claude', name: 'orphan' }],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir, log: () => {} }
  );
  assert.equal(failed.length, 0);
  assert.equal(done.length, 1);
  assert.ok(fs.existsSync(path.join(c.hub, 'orphan', 'SKILL.md')), 'hub\'da artık var');
  assert.ok(fs.lstatSync(path.join(c.agents[0].dir, 'orphan')).isSymbolicLink(), 'ajanda link kaldı');
  assert.ok(fs.existsSync(path.join(backupDir, 'claude', 'orphan')), 'backup alındı');
});

test('executePlan: convert özdeşi link yapar, remove-empty siler, skip uygulanmaz', () => {
  const root = tmpdir(); const c = ctx(root);
  fs.mkdirSync(path.join(c.hub, 'same')); fs.writeFileSync(path.join(c.hub, 'same', 'SKILL.md'), 'S');
  fs.mkdirSync(path.join(c.agents[1].dir, 'same'));
  fs.cpSync(path.join(c.hub, 'same'), path.join(c.agents[1].dir, 'same'), { recursive: true });
  fs.mkdirSync(path.join(c.agents[2].dir, 'emptydir'));
  const { done, failed } = executePlan(
    [
      { kind: 'convert', agent: 'opencode', name: 'same', target: path.join(c.hub, 'same') },
      { kind: 'skip-drift', agent: 'claude', name: 'x' },
      { kind: 'remove-empty', agent: 'pi', name: 'emptydir' },
    ],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir: null, log: () => {} }
  );
  assert.equal(failed.length, 0);
  assert.ok(fs.lstatSync(path.join(c.agents[1].dir, 'same')).isSymbolicLink(), 'convert → junction/symlink');
  assert.ok(!fs.existsSync(path.join(c.agents[2].dir, 'emptydir')), 'boş klasör silindi');
  assert.equal(done.filter(a => a.kind === 'skip-drift').length, 0, 'skip action uygulanmaz');
});

test('executePlan: link action oluşturur ve hedefe okunur', () => {
  const root = tmpdir(); const c = ctx(root);
  fs.mkdirSync(path.join(c.hub, 'lskill')); fs.writeFileSync(path.join(c.hub, 'lskill', 'SKILL.md'), 'L');
  const { failed } = executePlan(
    [{ kind: 'link', agent: 'pi', name: 'lskill', target: path.join(c.hub, 'lskill') }],
    { hub: c.hub, agentsByName: c.agentsByName, backupDir: null, log: () => {} }
  );
  assert.equal(failed.length, 0);
  assert.equal(fs.readFileSync(path.join(c.agents[2].dir, 'lskill', 'SKILL.md'), 'utf8'), 'L');
});

test('readLock: bozuk/eksik dosyada güvenli fallback', () => {
  const root = tmpdir();
  assert.deepEqual(readLock(path.join(root, 'yok.json')), { skills: {} });
  const bad = path.join(root, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  assert.deepEqual(readLock(bad), { skills: {} });
});
```

- [ ] **Step 2: Testi çalıştır — FAIL bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: `executePlan is not a function` ile FAIL

- [ ] **Step 3: `executePlan`, `readLock`, `collectState`, `defaultBackupDir`, `cmdReport`, `cmdSync`, `main` implementasyonunu ekle**

```js
function readLock(lockPath) {
  try { return JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { return { skills: {} }; }
}

const ACTION_ORDER = { move: 0, 'remove-empty': 1, convert: 2, 'fix-broken': 3, link: 4 };

function executePlan(actions, { hub, agentsByName, backupDir, log = console.log }) {
  const done = [], failed = [];
  const sorted = [...actions].sort((a, b) => (ACTION_ORDER[a.kind] ?? 9) - (ACTION_ORDER[b.kind] ?? 9));
  for (const a of sorted) {
    if (a.kind.startsWith('skip')) continue; // yalnız rapor
    const agentDir = agentsByName[a.agent];
    if (!agentDir) { failed.push(a); continue; }
    const srcPath = path.join(agentDir, a.name);
    const hubPath = path.join(hub, a.name);
    try {
      if (backupDir && (a.kind === 'move' || a.kind === 'convert' || a.kind === 'fix-broken')) {
        if (fs.existsSync(srcPath)) fs.cpSync(srcPath, path.join(backupDir, a.agent, a.name), { recursive: true });
      }
      switch (a.kind) {
        case 'move':
          fs.mkdirSync(path.dirname(hubPath), { recursive: true });
          fs.renameSync(srcPath, hubPath);
          makeLink(hubPath, srcPath);
          break;
        case 'convert':
          fs.rmSync(srcPath, { recursive: true, force: true });
          makeLink(a.target || hubPath, srcPath);
          break;
        case 'fix-broken':
          fs.rmSync(srcPath, { force: true });
          makeLink(a.target || hubPath, srcPath);
          break;
        case 'link':
          fs.mkdirSync(agentDir, { recursive: true });
          makeLink(a.target || hubPath, srcPath);
          break;
        case 'remove-empty':
          fs.rmSync(srcPath, { recursive: true, force: true });
          break;
        default:
          failed.push(a);
      }
      done.push(a);
      log(`  ✓ ${a.kind} ${a.agent}/${a.name}`);
    } catch (e) {
      failed.push(a);
      log(`  ✗ ${a.kind} ${a.agent}/${a.name}: ${e.message}`);
    }
  }
  return { done, failed };
}

function defaultBackupDir() {
  return path.join(HOME, `skill-sync-backup-${new Date().toISOString().slice(0, 10)}`);
}

function collectState() {
  const hubScan = scanDir(P.hub);
  const agents = AGENTS.map(a => ({ name: a.name, dir: a.dir, scan: scanDir(a.dir) }));
  return { hubScan, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

function cmdReport({ mdPath } = {}) {
  const { hubScan, agents } = collectState();
  const names = new Set([...hubScan.keys(), ...agents.flatMap(a => [...a.scan.keys()])]);
  const rows = [], findings = { drift: [], orphanHub: [], agentOnly: [], brokenSymlink: [] };
  for (const n of [...names].sort()) {
    const inAny = agents.some(a => a.scan.has(n));
    const cells = {};
    for (const a of agents) {
      const e = a.scan.get(n);
      if (!e) { cells[a.name] = '—'; continue; }
      if (e.type === 'symlink') cells[a.name] = e.alive ? '🔗' : '💀';
      else if (hubScan.has(n) && hubScan.get(n).type === 'dir') {
        const same = dirHash(path.join(a.dir, n)) === dirHash(path.join(P.hub, n));
        cells[a.name] = same ? '📁=aynı' : '📁⚠FARKLI';
        if (!same) findings.drift.push(`${a.name}/${n}`);
      } else cells[a.name] = '📁';
    }
    for (const a of agents) { const e = a.scan.get(n); if (e && e.type === 'symlink' && !e.alive) findings.brokenSymlink.push(`${a.name}/${n}`); }
    if (hubScan.has(n) && !inAny) findings.orphanHub.push(n);
    if (!hubScan.has(n) && inAny) findings.agentOnly.push(n);
    rows.push({ name: n, cells });
  }
  const summary = `hub ${hubScan.size} · claude ${agents[0].scan.size} · opencode ${agents[1].scan.size} · pi ${agents[2].scan.size} · birleşik ${names.size}`;
  const lines = [`# skill-sync report`, `_Üretim: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC_`, '', `**Durum:** ${summary}`, '',
    '| Skill | Claude | opencode | pi | Hub |', '|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| ${r.name} | ${r.cells.claude} | ${r.cells.opencode} | ${r.cells.pi} | ${hubScan.has(r.name) ? '✓' : '—'} |`);
  lines.push('', '## Bulgular', '', `### Drift (kopya ≠ hub): ${findings.drift.length}`);
  for (const d of findings.drift) lines.push(`- ${d}`);
  if (!findings.drift.length) lines.push('_(yok)_');
  lines.push('', `### Öksüz hub skill'i (hiçbir ajanda yok): ${findings.orphanHub.length}`);
  for (const d of findings.orphanHub) lines.push(`- ${d}`);
  if (!findings.orphanHub.length) lines.push('_(yok)_');
  lines.push('', `### Kırık symlink: ${findings.brokenSymlink.length}`);
  for (const d of findings.brokenSymlink) lines.push(`- ${d}`);
  if (!findings.brokenSymlink.length) lines.push('_(yok)_');
  lines.push('', `### Hub'da olmayan ajan-skill'i: ${findings.agentOnly.length}`);
  for (const d of findings.agentOnly) lines.push(`- ${d}`);
  if (!findings.agentOnly.length) lines.push('_(yok)_');
  const text = lines.join('\n');
  console.log(text);
  if (mdPath) { fs.writeFileSync(mdPath, text, 'utf8'); console.log(`\nMarkdown: ${mdPath}`); }
}

function cmdSync({ dryRun = false } = {}) {
  const { hubScan, agents, agentsByName } = collectState();
  const { actions, drift } = planSync({ hub: P.hub, agents, hubScan });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  const counts = {};
  for (const a of mutating) counts[a.kind] = (counts[a.kind] || 0) + 1;
  console.log(`Plan: ${mutating.length} action ${JSON.stringify(counts)}${drift.length ? ` · DRIFT: ${drift.length} (dokunulmadı)` : ''}`);
  for (const a of mutating) console.log(`  [${dryRun ? 'DRY-RUN' : 'PLAN'}] ${a.kind} ${a.agent}/${a.name}`);
  if (mutating.length === 0) { console.log('Her şey zaten senkron. ✓'); return 0; }
  if (dryRun) return 0;
  const backupDir = defaultBackupDir();
  console.log(`\nYedek: ${backupDir}`);
  const { failed } = executePlan(actions, { hub: P.hub, agentsByName, backupDir, log: (m) => console.log(m) });
  console.log(`Bitti: ${failed.length ? failed.length + ' action BAŞARISIZ' : 'tümü tamam'} ✓`);
  return failed.length ? 1 : 0;
}

const HELP = `skill-sync — hub → ajan skill senkronu + güncelleme kontrolü

Kullanım:
  skill-sync report [--md <dosya>]   Envanter matrix'i + drift/öksüz/kırık bulguları
  skill-sync check                   Upstream güncelleme raporu (salt-rapor, GitHub API + npm)
  skill-sync apply [--bmad] [isim...] Onaylanan güncellemeleri uygula + senkronla
  skill-sync sync [--dry-run]        Hub→3 ajan senkronu (eksik link, kopya→link, taşınacakları hub'a)`;

function main(argv) {
  const cmd = argv[0];
  const flags = {};
  const rest = [];
  for (const a of argv.slice(1)) { if (a.startsWith('--')) flags[a.slice(2)] = true; else rest.push(a); }
  switch (cmd) {
    case 'report': return cmdReport({ mdPath: rest.length ? rest[0] : null });
    case 'sync': return cmdSync({ dryRun: !!flags['dry-run'] });
    case 'check': return cmdCheck({});   // Task 4'te tanımlanacak; bu task'ta stub: console.log('Task 4'); return 0
    case 'apply': return cmdApply(rest, flags); // Task 5'te tanımlanacak; stub aynı şekilde
    case undefined: case '-h': case '--help': case 'help':
      console.log(HELP); return 0;
    default:
      console.error(`Bilinmeyen komut: ${cmd}\n\n${HELP}`); return 1;
  }
}
```

Not: `cmdCheck`/`cmdApply` Task 4-5'te eklenecek. Task 3'te `main` içindeki iki çağrı geçici stub olarak işler (`case 'check': console.log('check Task 4\'te'); return 0;` aynı apply için) — Task 4/5'te gerçek fonksiyon çağrılarıyla değiştirilir. Bu, task sırasına bağlı geçici durumdur; her task sonunda testler yeşil kalır.

`module.exports`'a ekle: `executePlan, readLock, collectState, defaultBackupDir, cmdReport, cmdSync, main`.

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: PASS (8 + 4 = 12 test)

- [ ] **Step 5: `npm link` + gerçek ortamda dry-run**

```bash
cd /c/Users/Can/skill-sync && npm link
skill-sync --help
skill-sync sync --dry-run
```
Expected: `--help` çalışır; dry-run gerçek ortamı tarar ve action listesi basar (HENÜZ UYGULAMA yok — gerçek migration Task 6'da kullanıcı onayıyla).

- [ ] **Step 6: Commit**

```bash
cd /c/Users/Can/skill-sync && git add -A && git commit -m "feat: executePlan + report + sync komutu; npm link"
```

---

### Task 4: `check` komutu — GitHub API + bmad/npm sürüm kontrolü

**Files:**
- Modify: `C:\Users\Can\skill-sync\skill-sync.js`
- Modify: `C:\Users\Can\skill-sync\skill-sync.test.js`
- Create: `C:\Users\Can\skill-sync\fixtures\manifest.yaml` (sentetik test fixture'ı)

**Interfaces:**
- Consumes: `readLock` (Task 3), `P`, `PROTECTED`, `scanDir`
- Produces:
  - `repoFromUrl(url) → {owner, repo} | null`
  - `checkUpstream(lockSkills, fetchImpl) → Promise<Array<{name, source, outdated, localUpdatedAt, upstreamDate, upstreamSha, error?, note?}>>`
  - `parseBmadManifest(text) → {version, lastUpdated} | null`
  - `checkBmad({ manifestPath, runImpl }) → {local, lastUpdated, latest, npmError, outdated}`
  - `cmdCheck()` — lock girdileri + hub'da lock'suz skill'ler + bmad raporu; `main`'deki stub yerine geçer

- [ ] **Step 1: Fixture + başarısız testleri yaz**

`C:\Users\Can\skill-sync\fixtures\manifest.yaml` (gerçek `_bmad` manifest yapısının SENTEZİK mini hâli):

```yaml
installation:
  version: 6.12.4
  installDate: 2026-02-12T07:46:09.108Z
  lastUpdated: 2026-10-19T14:21:02.176Z
  installShims: false
modules:
  - name: core
    version: 6.12.4
```

`skill-sync.test.js` sonuna:

```js
const { repoFromUrl, checkUpstream, parseBmadManifest, checkBmad } = require('./skill-sync.js');

test('repoFromUrl: GitHub URL\'den owner/repo çıkarır', () => {
  assert.deepEqual(repoFromUrl('https://github.com/vercel-labs/agent-browser.git'), { owner: 'vercel-labs', repo: 'agent-browser' });
  assert.deepEqual(repoFromUrl('https://github.com/expo/skills'), { owner: 'expo', repo: 'skills' });
  assert.equal(repoFromUrl('https://example.com/x'), null);
});

test('checkUpstream: tarih karşılaştırması + pinned commit + hata yolları', async () => {
  const fakeFetch = async (url) => {
    if (url.includes('limit-test')) return { status: 403, ok: false };
    return {
      status: 200, ok: true,
      json: async () => [{ sha: 'deadbeef', commit: { committer: { date: '2026-12-10T00:00:00Z' } } }],
    };
  };
  const lockSkills = {
    'guncel-skill': { source: 'o/r1', skillPath: 'skills/guncel-skill/SKILL.md', updatedAt: '2026-12-11T00:00:00Z', sourceUrl: 'https://github.com/o/r1.git' },
    'eski-skill': { source: 'o/r2', skillPath: 'skills/eski-skill/SKILL.md', updatedAt: '2026-12-01T00:00:00Z', sourceUrl: 'https://github.com/o/r2.git' },
    'pinned': { source: 'o/r3', commit: 'f2aa3c6', skillPath: 'skills/pinned/SKILL.md', updatedAt: '2026-12-09T00:00:00Z', sourceUrl: 'https://github.com/o/r3.git' },
    'limitli': { source: 'o/r4', skillPath: 'skills/limitli/SKILL.md', updatedAt: '2026-12-01T00:00:00Z', sourceUrl: 'https://github.com/limit-test/r4.git' },
  };
  const res = await checkUpstream(lockSkills, fakeFetch);
  const by = Object.fromEntries(res.map(r => [r.name, r]));
  assert.equal(by['guncel-skill'].outdated, false);
  assert.equal(by['eski-skill'].outdated, true);
  assert.equal(by['pinned'].outdated, true, 'SHA farklı → outdated');
  assert.ok(by['limitli'].error, '403 → error kaydı');
});

test('parseBmadManifest: installation.version ve lastUpdated çıkarır', () => {
  const txt = fs.readFileSync(path.join(__dirname, 'fixtures', 'manifest.yaml'), 'utf8');
  const r = parseBmadManifest(txt);
  assert.equal(r.version, '6.12.4');
  assert.ok(r.lastUpdated);
});

test('checkBmad: yerel vs npm latest karşılaştırması (fake runImpl)', () => {
  const fakeRun = (cmd, args) => ({ status: 0, stdout: '6.13.0\n' });
  const r = checkBmad({ manifestPath: path.join(__dirname, 'fixtures', 'manifest.yaml'), runImpl: fakeRun });
  assert.equal(r.local, '6.12.4');
  assert.equal(r.latest, '6.13.0');
  assert.equal(r.outdated, true);
});
```

- [ ] **Step 2: Testi çalıştır — FAIL bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: `repoFromUrl is not a function` ile FAIL

- [ ] **Step 3: Implementasyonu ekle**

```js
function repoFromUrl(url) {
  const m = /github\.com[/:]([^/]+)\/([^/.#]+)/.exec(url || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

async function checkUpstream(lockSkills, fetchImpl = fetch) {
  const out = [];
  for (const [name, e] of Object.entries(lockSkills)) {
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

function parseBmadManifest(text) {
  const v = /installation:\s*\n\s+version:\s*([\w.\-]+)/.exec(text);
  const u = /lastUpdated:\s*([\dT:.\-Z]+)/.exec(text);
  return v ? { version: v[1], lastUpdated: u ? u[1] : null } : null;
}

function checkBmad({ manifestPath = P.bmadManifest, runImpl } = {}) {
  if (!runImpl) {
    const { spawnSync } = require('child_process');
    runImpl = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  }
  let local = null;
  try { local = parseBmadManifest(fs.readFileSync(manifestPath, 'utf8')); } catch {}
  let latest = null, npmError = null;
  try {
    const r = runImpl('npm', ['view', 'bmad-method', 'version']);
    latest = ((r.stdout || '').trim() || null);
    if (r && r.status !== 0) npmError = `npm view exit ${r.status}`;
  } catch (e) { npmError = String((e && e.message) || e); }
  return {
    local: local ? local.version : null,
    lastUpdated: local ? local.lastUpdated : null,
    latest, npmError,
    outdated: !!(local && latest && local.version !== latest),
  };
}

async function cmdCheck() {
  const lock = readLock(P.lockFile);
  const hubScan = scanDir(P.hub);
  console.log('=== skill-sync check (salt-rapor) ===\n');
  const results = await checkUpstream(lock.skills || {});
  const outdated = results.filter(r => r.outdated);
  const errored = results.filter(r => r.error);
  console.log(`Lock'lu skill'ler: ${results.length} · güncel değil: ${outdated.length} · check edilemedi: ${errored.length}`);
  for (const r of outdated) console.log(`  ⬆ ${r.name} (${r.source}) — yerel: ${r.localUpdatedAt} · upstream: ${r.upstreamDate}`);
  for (const r of errored) console.log(`  ⚠ ${r.name}: ${r.error}`);
  const lockNames = new Set(Object.keys(lock.skills || {}));
  const noSource = [...hubScan.keys()].filter(n => !lockNames.has(n) && !PROTECTED.has(n));
  if (noSource.length) console.log(`\nKaynak kaydı yok (manuel güncelleme): ${noSource.join(', ')}`);
  const b = checkBmad({});
  console.log(`\nbmad: yerel ${b.local || 'bilinmiyor'}${b.lastUpdated ? ` (${b.lastUpdated.slice(0, 10)})` : ''} · npm latest ${b.latest || (b.npmError ? `? (${b.npmError})` : '?')}${b.outdated ? ' ⬆ GÜNCELLEME VAR' : ''}`);
  if (outdated.length) console.log(`\nUygulamak için: skill-sync apply ${outdated.map(r => r.name).join(' ')}`);
  if (b.outdated) console.log(`bmad güncellemesi için: skill-sync apply --bmad`);
  return 0;
}
```

`module.exports`'a ekle: `repoFromUrl, checkUpstream, parseBmadManifest, checkBmad, cmdCheck`.
`main`'deki check stub'ı gerçek çağrıyla değişir. `main` asenkron olur:

```js
async function main(argv) { /* ... switch içinde: case 'check': return cmdCheck(); ... */ }
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code ?? 0; });
```

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: PASS (12 + 4 = 16 test)

- [ ] **Step 5: Gerçek `check` duman testi**

Run: `skill-sync check`
Expected: lock'taki ~27 girdi için GitHub API sonuçları + bmad satırı; çökmüyor. hyperframes pinned commit (`f2aa3c60...`) upstream HEAD'den farklıysa ⬆ görünmeli. Rate-limit'e takılırsa ⚠ satırları gerçekçi olmalı.

- [ ] **Step 6: Commit**

```bash
cd /c/Users/Can/skill-sync && git add -A && git commit -m "feat: check komutu — GitHub API tarih/SHA karşılaştırma + bmad manifest/npm sürüm kontrolü"
```

---

### Task 5: `apply` komutu — yedek + `skills update` + bmad + otomatik senkron

**Files:**
- Modify: `C:\Users\Can\skill-sync\skill-sync.js`
- Modify: `C:\Users\Can\skill-sync\skill-sync.test.js`

**Interfaces:**
- Consumes: `readLock` (gerekmez de olsa aynı dosyada), `planSync`, `executePlan`, `collectState`, `defaultBackupDir`, `P`, `BMAD_UPDATE_CMD`
- Produces: `cmdApply(names, flags, deps) → Promise<number>`; `deps = { spawnImpl, collectStateImpl, backupDir }` (test enjeksiyonu; hepsi opsiyonel)

- [ ] **Step 1: Başarısız testleri yaz — `skill-sync.test.js` sonuna**

```js
const { cmdApply } = require('./skill-sync.js');

test('cmdApply: isimleri skills update\'e geçirir, hub\'ı yedekler, kod 0 döner', async () => {
  const root = tmpdir();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const c = ctx(root); // Task 3'teki ctx(): {hub, agents, agentsByName}
  fs.mkdirSync(path.join(c.hub, 'skill-a')); fs.writeFileSync(path.join(c.hub, 'skill-a', 'SKILL.md'), 'A');
  const deps = { spawnImpl: fakeSpawn, collectStateImpl: () => c, backupDir: path.join(root, 'backup') };
  const code = await cmdApply(['skill-a'], {}, deps);
  assert.equal(code, 0);
  const upd = calls.find(x => x.cmd === 'npx' && Array.isArray(x.args) && x.args.includes('update'));
  assert.ok(upd, 'npx skills update çağrıldı');
  assert.ok(upd.args.includes('skill-a'), 'isim filtresi iletildi');
  assert.ok(upd.args.includes('-g') && upd.args.includes('-y'));
  assert.ok(fs.existsSync(path.join(deps.backupDir, 'hub', 'skill-a')), 'hub yedeği alındı');
});

test('cmdApply --bmad: BMAD_UPDATE_CMD çalıştırılır', async () => {
  const root = tmpdir();
  const calls = [];
  const fakeSpawn = (cmd, args, opts) => { calls.push({ cmd, args }); return { status: 0 }; };
  const c = ctx(root);
  const code = await cmdApply([], { bmad: true }, { spawnImpl: fakeSpawn, collectStateImpl: () => c, backupDir: null });
  assert.equal(code, 0);
  assert.ok(calls.some(x => x.cmd === 'npx' && Array.isArray(x.args) && x.args.some(a => String(a).includes('bmad-method'))),
    'bmad update komutu parçalanıp çalıştırıldı');
});
```

- [ ] **Step 2: Testi çalıştır — FAIL bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: `cmdApply is not a function` ile FAIL

- [ ] **Step 3: `cmdApply` implementasyonunu ekle**

```js
function shellSplit(cmd) {
  // Basit split (tırnak içermeyen komutlar için): "npx bmad-method@latest install" → ['npx','bmad-method@latest','install']
  return cmd.trim().split(/\s+/);
}

async function cmdApply(names, flags, deps = {}) {
  const spawnImpl = deps.spawnImpl || ((cmd, args, opts) => {
    const { spawnSync } = require('child_process');
    return spawnSync(cmd, args || [], { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  });
  const collect = deps.collectStateImpl || collectState;
  const backupDir = deps.backupDir !== undefined ? deps.backupDir : defaultBackupDir();
  console.log('=== skill-sync apply ===');
  // 1) Hub yedeği (güncellenecek skill'ler)
  if (backupDir && names.length) {
    const { hubScan } = collect();
    for (const n of names) {
      if (hubScan.has(n) && fs.existsSync(path.join(P.hub, n))) {
        fs.cpSync(path.join(P.hub, n), path.join(backupDir, 'hub', n), { recursive: true });
        console.log(`  yedek: hub/${n}`);
      }
    }
  }
  // 2) skills CLI update
  const args = ['skills', 'update', '-g', '-y'];
  if (names.length) args.push(...names);
  console.log(`\n$ npx ${args.join(' ')}`);
  const r1 = spawnImpl('npx', args, { stdio: 'inherit' });
  if (r1 && r1.status !== 0) console.error(`skills update exit ${r1.status} — senkron adımı yine çalışacak`);
  // 3) bmad güncellemesi (yalnız --bmad ile; kullanıcı apply'ı elle çalıştırdı = onay)
  if (flags.bmad) {
    console.log(`\n$ ${BMAD_UPDATE_CMD} (installer soruları ekrana gelir; önceki cevaplar hatırlanır)`);
    const parts = shellSplit(BMAD_UPDATE_CMD);
    const r2 = spawnImpl(parts[0], parts.slice(1), { stdio: 'inherit' });
    if (r2 && r2.status !== 0) console.error(`bmad update exit ${r2.status}`);
  }
  // 4) Otomatik senkron (güncelleme sonrası dosya/link değişimlerini yakala)
  console.log('\n--- senkron adımı ---');
  const state = collect();
  const { actions } = planSync({ hub: P.hub, agents: state.agents, hubScan: state.hubScan });
  const mutating = actions.filter(a => !a.kind.startsWith('skip'));
  if (mutating.length) {
    const { failed } = executePlan(actions, { hub: P.hub, agentsByName: state.agentsByName, backupDir, log: (m) => console.log(m) });
    console.log(`Senkron: ${failed.length ? failed.length + ' başarısız' : 'tamam'} ✓`);
    return failed.length ? 1 : 0;
  }
  console.log('Senkron: değişiklik yok ✓');
  return 0;
}
```

`module.exports`'a `cmdApply` ekle. `main`'deki apply stub'ı: `case 'apply': return cmdApply(rest, flags);`

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `cd /c/Users/Can/skill-sync && node --test skill-sync.test.js`
Expected: PASS (16 + 2 = 18 test)

- [ ] **Step 5: Commit**

```bash
cd /c/Users/Can/skill-sync && git add -A && git commit -m "feat: apply komutu — hub yedeği + skills update + bmad reinstall + otomatik senkron"
```

---

### Task 6: Gerçek migration + final doğrulama + skill sarmalayıcı

**Files:**
- Modify (veri, repo dışı): `~/.claude/skills`, `~/.config/opencode/skills`, `~/.pi/agent/skills`, `~/.agents/skills` — `sync` çalıştırarak
- Create: `~/.agents/skills/skill-sync/SKILL.md` (skill sarmalayıcı)
- Create: `C:\Users\Can\skill-sync\skill\skill-sync\SKILL.md` (aynı içerik, repo kopyası — Mac dağıtımı)
- Modify: `C:\Users\Can\skill-sync\README.md`

**Interfaces:**
- Consumes: `skill-sync sync`, `skill-sync report` (Task 3-5 çıktısı, gerçek ortam)
- Produces: Senkron gerçek ortam; `skill-sync` skill'i üç ajanda görünür

**Not:** Bu task yeni kod yazmaz; gerçek ortam komutları + dokümantasyon. Migration kullanıcı onayı gerektirir.

- [ ] **Step 1: Migration dry-run'ı göster ve KULLANICI ONAYI al**

Run: `skill-sync sync --dry-run`
Expected (gerçek ortam tahmini): ~44 bmad-* + 16 geo-* + 8 hangisee-* + hyperframes ailesi (6: hyperframes, hyperframes-cli, hyperframes-registry, media-use, reverse-any-video, style-sampling) + ui-ux-pro-max → `move` (kanonik: claude, alfabetik ilk) + diğer ajandalarda `convert`/`skip-drift`; `learned` → `remove-empty`; aso/ego-browser → `skip-protected`. **Planı kullanıcıya göster, onay bekle.**

- [ ] **Step 2: Gerçek migration**

Run (onaydan sonra): `skill-sync sync`
Expected: Yedek `~/skill-sync-backup-<tarih>/` oluşur; action'lar ✓; başarısız 0; exit 0.

- [ ] **Step 3: Final doğrulama — report**

Run: `skill-sync report --md /c/Users/Can/skill-envanteri-raporu.md`
Expected: **0 drift, 0 öksüz hub skill'i, 0 kırık symlink**; tüm hub skill'leri üç ajanda 🔗 (skill-sync skill'i hariç — o Step 4'te eklenecek).

- [ ] **Step 4: Skill sarmalayıcısını yaz (hub + repo kopyası)**

`~/.agents/skills/skill-sync/SKILL.md` ve `C:\Users\Can\skill-sync\skill\skill-sync\SKILL.md` (aynı içerik):

```markdown
---
name: skill-sync
description: Üç coding ajanın (Claude Code, opencode, pi) skill hub'ını senkronlar ve güncelleme kontrolü yapar. Skill güncellemesi/senkronu istendiğinde, "skill'lerim güncel mi", "skill'leri eşitle" denildiğinde kullan.
---

# skill-sync

`skill-sync` CLI'ı Bash üzerinden çalıştırılır. Hub = `~/.agents/skills` (tek doğruluk kaynağı).

## Komutlar

| Komut | Ne yapar | Ne zaman |
|---|---|---|
| `skill-sync report` | Envanter matrix'i + drift/öksüz/kırık bulguları | Durum görmek için |
| `skill-sync check` | Salt-rapor güncelleme kontrolü (GitHub API + npm) | "Güncel mi?" sorusunda |
| `skill-sync sync` | Hub→3 ajan senkronu (eksik link, kopya→link) | Senkron bozulduğunda |
| `skill-sync apply [isim...]` | Güncellemeleri UYGULAR | **Yalnız kullanıcı onayıyla** |
| `skill-sync apply --bmad` | bmad reinstal | **Yalnız kullanıcı onayıyla** |

## Kurallar

1. `apply` ve migration (`sync`'in `move` action'ları) kullanıcı onayı olmadan ÇALIŞTIRILMAZ.
2. Önce `check`/`report`/`sync --dry-run` ile durum raporlanır, kullanıcı onaylar, sonra uygulanır.
3. DRIFT uyarısı (kopya ≠ hub) görünürse üzerine yazma — kullanıcıya bildir.
4. Çıkış kodu 0 = tamam; 1 = başarısız action var (çıktıdaki ✗ satırlarını göster).
```

- [ ] **Step 5: Hub'a link'le + README**

Run:
```bash
skill-sync sync   # skill-sync skill'i için link action'ları üretir
skill-sync report | head -20
```
Expected: `skill-sync` üç ajanda da 🔗.

README.md içeriği: ad + amaç; kurulum (`git clone` → `npm link`; `npm install` GEREKMEZ — sıfır bağımlılık); komutlar tablosu; `skill/` klasörünü hub'a kopyalama adımı (`cp -R skill/skill-sync ~/.agents/skills/`); yedek/rollback (`~/skill-sync-backup-<tarih>/`); test (`npm test`).

- [ ] **Step 6: Commit**

```bash
cd /c/Users/Can/skill-sync && git add -A && git commit -m "feat: skill-sync skill sarmalayıcı + README"
```

---

### Task 7: Uzak repo + Mac dağıtım

**Files:**
- Modify: `C:\Users\Can\skill-sync\README.md` (Mac kontrol listesi)

- [ ] **Step 1: Özel GitHub repo oluştur ve push et**

Run (gh CLI mevcut):
```bash
cd /c/Users/Can/skill-sync
gh repo create skill-sync --private --source=. --push --description "Hub-based skill sync + update checker (Claude Code / opencode / pi)"
```

- [ ] **Step 2: README'ye Mac kontrol listesi ekle**

```markdown
## Mac kurulumu

1. `git clone <repo-url> ~/skill-sync && cd ~/skill-sync`
2. `npm link`
3. `skill-sync check && skill-sync report` — yollar `os.homedir()` tabanlı; Mac'te aynı dizinler kullanılır
4. Link türü otomatik: macOS'ta normal symlink (junction yalnız Windows'ta kullanılır)
5. `skill-sync sync --dry-run` → onay → `skill-sync sync`
6. Skill sarmalayıcı: `cp -R skill/skill-sync ~/.agents/skills/` sonra `skill-sync sync`
```

- [ ] **Step 3: Commit + push**

```bash
cd /c/Users/Can/skill-sync && git add -A && git commit -m "docs: Mac kurulum kontrol listesi" && git push
```

---

## Self-Review Notları

**Spec kapsam kontrolü:** report/check/apply/sync → Task 3/4/5 ✓ · junction/symlink → Task 1 `makeLink` ✓ · drift-asla-yazma → Task 2 `skip-drift` + Task 6 ✓ · PROTECTED → Task 2 ✓ · migration dry-run+onay → Task 6 Step 1 ✓ · `learned` boş klasör → `remove-empty` ✓ · bmad manifest → Task 4 ✓ · hyperframes pinned commit → Task 4 SHA ✓ · raporla+onayla → apply manuel + Task 6 onay ✓ · Mac dağıtımı → Task 7 ✓ · skill sarmalayıcı → Task 6 Step 4 ✓ · ağ/rate-limit toleransı → Task 4 error yolları ✓

**Placeholder taraması:** Task 3'teki `cmdCheck`/`cmdApply` stub'ları task sırasına bağlı geçici durum olarak işaretli (her task sonunda testler yeşil); Task 4/5'te sökülüyorlar. Başka TBD/TODO yok.

**Tip tutarlılığı:** Action alan adları (`kind/agent/name/target`) Task 2→3→5 arasında birebir aynı; `collectState()` dönüşü `{hubScan, agents, agentsByName}` Task 3'te tanımlı, Task 5'te aynı şekilde tüketiliyor; `executePlan(actions, {hub, agentsByName, backupDir, log})` imzası her用法de aynı; `checkUpstream(lockSkills, fetchImpl)` imzası Task 4 testi ile uyumlu.
