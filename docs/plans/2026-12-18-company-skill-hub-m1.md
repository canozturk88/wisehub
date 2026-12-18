# company-skill-hub M1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** wise-skill-hub'ı config tabanlı, çok-harness'lı, git hub kökü + tek komut onboarding destekli çekirdeğe taşımak (M1); mevcut kişisel (config'siz) davranışı bozmadan.

**Architecture:** Tek dosyalık CLI `src/` modüllerine ayrılır (config, harnesses, sync, updates, transfer, git, init, messages); `wise-skill-hub.js` ince CLI girişi + geriye uyumlu export'lar olur. Config çözümlemesi `~/.wise-skill-hub/config.json` (user) + `<hubRoot>/hub.json` (şirket) katmanlarını birleştirir; config yoksa legacy mod (bugünkü davranış). Hub kökü `~/.agents` (kişisel/legacy) veya şirket klonu (`~/.wise-skill-hub/hub`). Harness adapter tablosu 6 yerleşik + config'ten custom; M1'de yalnız skill senkronu yapılır (agent/MCP M2).

**Tech Stack:** Node.js ≥ 18 (geliştirme: 22), CommonJS, sıfır npm bağımlılığı, `node:test` + `node:assert`, `child_process.spawnSync` (git, npm, npx), `node:readline` (init onayı).

**Spec:** `docs/specs/2026-12-18-company-skill-hub-design.md` (M1 = bu spec'in ilk milestone'u; M2 setup+scan, M2.5 web kataloğu, M3 registry ayrı planlarla gelir).

## Global Constraints

- Sıfır npm bağımlılığı; yalnız Node gömülü modülleri (`fs`, `path`, `os`, `crypto`, `child_process`, `node:test`, `node:readline`). CommonJS (`require`).
- Node ≥ 18 uyumu; Windows + macOS + Linux. Yollar `os.homedir()` + `path.join` + `~` genişletme; sabit platform yolu yazılmaz.
- Link türü: Windows `junction`, Unix symlink; oluşturulamazsa kopya fallback (mevcut `makeLink` davranışı).
- **Legacy uyumluluk:** kullanıcı config dosyası (`~/.wise-skill-hub/config.json`) yoksa davranış bugünküyle aynı: hub kökü `~/.agents`, 3 ajan (claude/opencode/pi) daima etkin, `PROTECTED = {aso, ego-browser}`, `updates.bmad` legacy komut, dil `tr`.
- **Onaysız mutation yok:** `init` interaktif onay ister (`--yes` ile otomatik); `sync --dry-run` hiçbir şey yazmaz; MCP/agent yazımı M1'de yok.
- Backup dizini: `~/wise-skill-hub-backup-<YYYY-MM-DD>/`.
- **M1 i18n kapsamı:** `src/messages.js` (tr/en) yeni komutlarda (`init`, `harnesses`, `config`, `hub pull` mesajları) kullanılır; mevcut komut çıktıları (report/sync/check/apply/export/import) M1'de legacy Türkçe kalır, tam çeviri M2 planındadır.
- Test komutu: `npm test` → `node --test` (kök `*.test.js` + `test/*.test.js` keşfi). Her task sonunda tüm testler yeşil + commit.
- Gerçek kullanıcı HOME'unda (`C:\Users\Can`) implementasyon sırasında `init`/`sync`/`apply` ÇALIŞTIRILMAZ; testler tmp dizinlerde çalışır. Gerçek migration kullanıcı onaylı elle adımdır.
- **M1'de kapsam dışı:** setup/tavsiye komutları, `scan`, `site`/`serve`, MCP/agent yazımı, registry. `hub.json`'daki `defaultSetups` M1'de yalnız listelenir ("setup install <ad> ile kur" ipucu).

## Review Focus

Spec'in ima ettiği ama hiçbir task'ın doğrudan test etmediği, kullanıcıyı en çok ısıracak 5 girdi/durum (her biri ilgili task'a test olarak eklendi):

1. **Boşluk/Unicode içeren hub yolu** (`~/Şirket Hub/ai`): `init --dir`, config genişletme, klon ve sync linkleri çalışmalı — Task 2 + Task 7 testi.
2. **Başka bir hub'a bakan canlı symlink (foreign):** `sync` onu asla dönüştürmez/silmez, `skip-foreign` olarak raporlar — Task 4 testi (+ Task 7 kişisel hub senaryosu).
3. **Bozuk config JSON / geçersiz `lang`:** sessizce legacy'ye düşmez, net hata + çıkış kodu 1; hiçbir dosyaya dokunulmaz — Task 2 testi.
4. **Git klon/pull hatası** (ağ, kimlik doğrulama, kirli çalışma ağacı): config/hub bozulmadan kalır, çıkış kodu 1 — Task 6 + Task 7 testi.
5. **Tekrar çalıştırma/idempotentlik:** mevcut config varken `init` üzerine yazmaz; ikinci `sync` mutasyon üretmez — Task 4 + Task 7 testi.

---

### Task 1: Test runner + transfer modülü + tar uyumluluğu (baseline kırmızıyı düzelt)

**Files:**
- Create: `src/transfer.js` (cmdExportHub, cmdImportHub, tar yardımcıları `wise-skill-hub.js`'den taşınır)
- Create: `test/transfer.test.js`
- Modify: `wise-skill-hub.js` (transfer fonksiyonlarını `./src/transfer.js`'ten re-export et; gövdeleri kaldır)
- Modify: `package.json` (`"test": "node --test"`)

**Interfaces:**
- Consumes: mevcut `scanDir`, `readLock` (geçici olarak `wise-skill-hub.js` içinde; Task 4'te `src/sync.js`'e taşınınca import güncellenir), `PROTECTED`.
- Produces:
  - `cmdExportHub({ out, hubDir = P.hub, lockFile = P.lockFile, homeDir = HOME, tarImpl } = {}) → number`
  - `cmdImportHub(file, { apply = false, hubDir = P.hub, lockFile = P.lockFile, tarImpl, backupDir, syncImpl, protectedNames = PROTECTED } = {}) → number` (`protectedNames` yeni opsiyonel parametre; `PROTECTED.has(name)` yerine `protectedNames.has(name)`)
  - İç yardımcı: `runTarWithFallback(baseArgs, { tarImpl } = {}) → { status, stdout, stderr }` — `tarPlatformArgs(baseArgs)` ile çağırır; Windows'ta sonuç `status !== 0` ise `--force-local` çıkarılmış args ile **bir kez** tekrar dener ve ikinci sonucu döndürür. Unix'te tek çağrı.

- [ ] **Step 1: `package.json` test script'ini `node --test` yap ve kırmızıyı doğrula**

`npm test` şu an 4 test kırık (bu makinedeki bsdtar `--force-local` desteklemiyor). Script'i değiştirdikten sonra `npm test` → 30 pass / 4 fail (Test A, B, D, E) beklenir.

- [ ] **Step 2: Başarısız testleri yaz — `test/transfer.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { cmdExportHub, cmdImportHub } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-transfer-')); }
function mkSkill(dir, name, content) {
  const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), content);
}

function bsdtarLike(calls, { createArchive = false, extractDir = false } = {}) {
  return (args) => {
    calls.push(args);
    if (args.includes('--force-local')) return { status: 1, stdout: '', stderr: 'tar: Option --force-local is not supported' };
    if (createArchive && args[0] === '-czf') fs.writeFileSync(args[1], 'fake-archive');
    if (extractDir && args[0] === '-xzf') {
      const target = args[args.indexOf('-C') + 1];
      mkSkill(path.join(target, 'hub'), 'S', 'icerik');
    }
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('export-hub: --force-local desteklemeyen tar (bsdtar) ile fallback yapar', () => {
  const root = tmpdir(); const hub = path.join(root, 'hub'); mkSkill(hub, 'A', 'a');
  const out = path.join(root, 'e.tar.gz'); const calls = [];
  const code = cmdExportHub({ hubDir: hub, lockFile: path.join(root, 'lock.json'), out, tarImpl: bsdtarLike(calls, { createArchive: true }) });
  assert.equal(code, 0);
  if (process.platform === 'win32') {
    assert.ok(calls[0].includes('--force-local'));
    assert.ok(calls[1] && !calls[1].includes('--force-local'), 'ikinci çağrı fallback');
  } else {
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].includes('--force-local'));
  }
});

test('import-hub: extract fallback (bsdtar) çalışır; iki deneme de başarısızsa 1 döner', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const calls = [];
  const code = cmdImportHub(file, {
    apply: false, hubDir: path.join(root, 'hub2'), lockFile: path.join(root, 'lock.json'),
    tarImpl: bsdtarLike(calls, { extractDir: true }), syncImpl: () => 0,
  });
  assert.equal(code, 0);
  if (process.platform === 'win32') assert.equal(calls.length, 2);
  const failCalls = [];
  const noFile = path.join(root, 'yok.tar.gz'); fs.writeFileSync(noFile, 'x');
  const failCode = cmdImportHub(noFile, {
    apply: false, hubDir: path.join(root, 'hub3'), lockFile: path.join(root, 'lock.json'),
    tarImpl: (args) => { failCalls.push(args); return { status: 1, stderr: 'boom' }; }, syncImpl: () => 0,
  });
  assert.equal(failCode, 1);
  if (process.platform === 'win32') assert.equal(failCalls.length, 2);
});

test('import-hub: protectedNames parametresi verilen seti kullanır', () => {
  const root = tmpdir(); const file = path.join(root, 'x.tar.gz'); fs.writeFileSync(file, 'x');
  const hub2 = path.join(root, 'hub2');
  const code = cmdImportHub(file, {
    apply: true, hubDir: hub2, lockFile: path.join(root, 'lock.json'), backupDir: path.join(root, 'bk'),
    protectedNames: new Set(['gizli']),
    tarImpl: (args) => {
      if (args.includes('--force-local')) return { status: 1, stderr: 'tar: Option --force-local is not supported' };
      const target = args[args.indexOf('-C') + 1];
      mkSkill(path.join(target, 'hub'), 'gizli', 'g'); mkSkill(path.join(target, 'hub'), 'normal', 'n');
      return { status: 0, stdout: '', stderr: '' };
    },
    syncImpl: () => 0,
  });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(hub2, 'gizli')), 'protectedNames içindeki kopyalanmadı');
  assert.ok(fs.existsSync(path.join(hub2, 'normal', 'SKILL.md')), 'diğer kalem kopyalandı');
});
```

- [ ] **Step 3: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/transfer.test.js` — `--force-local` fallback yok → ilk test `code === 0` assertion'ında FAIL.

- [ ] **Step 4: `src/transfer.js` oluştur ve `wise-skill-hub.js`'ten taşı**

`cmdExportHub`, `cmdImportHub`, `defaultTarImpl`, `tarPlatformArgs`, `EXPORT_LOCK_NAME` buraya taşınır. Tek davranış değişikliği:
- `runTarWithFallback(args, { tarImpl } = {})` yukarıdaki Interfaces'teki gibi; `cmdExportHub` ve `cmdImportHub` içindeki tüm `tarImpl(tarPlatformArgs([...]))` çağrıları bununla değiştirilir.
- `cmdImportHub` `PROTECTED.has(name)` → `protectedNames.has(name)` (default `PROTECTED = new Set(['aso','ego-browser'])`).
- `cmdImportHub` varsayılan `hubDir`/`lockFile` M1'de `require('./sync'...)` yerine parametreyle gelir; modül kendi başına `P`'ye bağımlı olmasın: `hubDir`, `lockFile` zorunlu değilse `os.homedir()` tabanlı legacy yolları (`~/.agents/skills`, `~/.agents/.skill-lock.json`) kullan.

`wise-skill-hub.js` içinde `const transfer = require('./src/transfer.js');` ve `cmdExportHub: transfer.cmdExportHub, cmdImportHub: transfer.cmdImportHub` re-export; `main` içindeki `case 'export-hub'/'import-hub'` aynı fonksiyonları çağırmaya devam eder.

- [ ] **Step 5: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler (34 eski + 3 yeni) PASS. Özellikle önceden kırık Test A/B/D/E artık geçer.

- [ ] **Step 6: Commit**

```
git add src/transfer.js test/transfer.test.js wise-skill-hub.js package.json
git commit -m "fix: tar --force-local fallback + transfer modülü ayrımı + node --test keşfi"
```

---

### Task 2: Config çekirdeği (`src/config.js`)

**Files:**
- Create: `src/config.js`
- Create: `test/config.test.js`
- Modify: `wise-skill-hub.js` (yeni export'ları re-export et)

**Interfaces:**
- Produces:
  - Tipler (JSDoc ile belgele): `EffectiveConfig`, `Paths`, `Resolved`, `UpdateDef`, `HarnessOverride`
  - `LEGACY_PROTECTED = ['aso', 'ego-browser']`
  - `LEGACY_UPDATES = { bmad: { kind: 'npm', pkg: 'bmad-method', versionFile: '~/.agents/skills/bmod-core-tools/bmod.toml', manifestFile: '~/_bmad/_config/manifest.yaml', cmd: 'npx bmad-method@latest install' } }`
  - `expandHome(p, homeDir) → string` — baştaki `~` / `~/` / `~\` → `homeDir`; diğerleri aynen (boşluk/Unicode korunur).
  - `loadJsonFile(file) → { exists: boolean, value: any, error: string|null }` — dosya yok: `{exists:false, value:null, error:null}`; bozuk JSON: `{exists:true, value:null, error:'...'}`.
  - `configPaths({ homeDir, hubRoot, userConfigPath, date = new Date() }) → Paths`
  - `mergeConfig({ legacy, hubConfig, userConfig, homeDir }) → EffectiveConfig`
  - `resolveConfig({ homeDir = os.homedir(), userConfigPath } = {}) → Resolved`
  - `legacyResolved(homeDir = os.homedir()) → Resolved` — dosya okumaz, legacy modu döndürür.
  - `isLegacyHubRoot(hubRoot, homeDir) → boolean` — `path.resolve(hubRoot) === path.resolve(path.join(homeDir, '.agents'))`.
  - `legacyPaths(homeDir = os.homedir()) → { home, hubRoot, skillsDir, lockFile, bmadManifest, bmadV7Marker }`

  `Paths` alanları: `home, hubRoot, skillsDir, lockFile, agentsDir, mcpDir, setupsDir, hubConfigFile, userConfigPath, backupDir, sourcesDir, legacyRoot`.
  Türetme: `skillsDir=<hubRoot>/skills`, `lockFile=<hubRoot>/.skill-lock.json`, `agentsDir=<hubRoot>/agents`, `mcpDir=<hubRoot>/mcp`, `setupsDir=<hubRoot>/setups`, `hubConfigFile=<hubRoot>/hub.json`, `userConfigPath` default `<home>/.wise-skill-hub/config.json`, `backupDir=<home>/wise-skill-hub-backup-<YYYY-MM-DD>`, `sourcesDir=<home>/.wise-skill-hub/sources`, `legacyRoot=<home>/.agents`.
  `EffectiveConfig`: `{ version:1, hub:{root,remote,branch}, harnesses, protected:string[], updates:Record<string,UpdateDef>, setupSources:Array<{name,url,branch?}>, defaultSetups:string[], lang:'tr'|'en' }`.

  **Merge kuralları (spec "Katmanlama" birebir):**
  - `legacy === true` (user config dosyası yok): `hub.root=<home>/.agents`; `lang='tr'`; `protected=LEGACY_PROTECTED`; `updates=LEGACY_UPDATES`; `setupSources=[]`; `defaultSetups=[]`; `harnesses={}`. `hub.json` okunmaz.
  - config modu: `hub.root = expandHome(user.hub?.root || '~/.agents', homeDir)`; `hub.remote = user.hub?.remote || null`; `hub.branch = user.hub?.branch || null`; `lang = user.lang ?? hubConfig?.lang ?? 'en'`; `protected = unique([...(hubConfig?.protected||[]), ...(user.protected||[])])`; `updates = {...(hubConfig?.updates||{}), ...(user.updates||{})}` (anahtar bazında user kazanır); `setupSources` önce hub sonra user, `name` veya `url` daha önce görüldüyse atla; `defaultSetups = hubConfig?.defaultSetups || []`; `harnesses = user.harnesses && typeof === 'object' ? user.harnesses : {}`.
  - `lang` `'tr'|'en'` değilse `Error` fırlat (`err.code='ECONFIG'`, mesaj dosya/alan adını içerir). User config veya hub.json bozuk JSON ise aynı şekilde `ECONFIG` fırlat (mesaj dosya yolunu içerir).
  - `Resolved = { config, paths, legacy, warnings: string[] }`.

- [ ] **Step 1: Başarısız testleri yaz — `test/config.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  expandHome, resolveConfig, legacyResolved, configPaths, isLegacyHubRoot,
  loadJsonFile, mergeConfig, LEGACY_PROTECTED, LEGACY_UPDATES,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-config-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }

test('expandHome: ~ genişletir, boşluk/Unicode korunur', () => {
  assert.equal(expandHome('~/Şirket Hub/ai', '/home/a'), path.join('/home/a', 'Şirket Hub/ai'));
  assert.equal(expandHome('~', '/home/a'), '/home/a');
  assert.equal(expandHome('/abs/x', '/home/a'), '/abs/x');
  assert.equal(expandHome('rel/x', '/home/a'), 'rel/x');
});

test('resolveConfig: config yoksa legacy mod (bugünkü davranış)', () => {
  const home = tmpdir();
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.legacy, true);
  assert.equal(r.config.lang, 'tr');
  assert.equal(r.config.hub.root, path.join(home, '.agents'));
  assert.deepEqual(r.config.protected, ['aso', 'ego-browser']);
  assert.equal(r.config.updates.bmad.pkg, 'bmad-method');
  assert.equal(r.paths.skillsDir, path.join(home, '.agents', 'skills'));
  assert.equal(r.paths.lockFile, path.join(home, '.agents', '.skill-lock.json'));
  assert.ok(r.paths.backupDir.startsWith(path.join(home, 'wise-skill-hub-backup-')));
});

test('resolveConfig: katmanlama — skalar user>hub>varsayılan; protected union; updates anahtar merge; sources dedupe', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company, remote: 'git@x:acme/hub.git', branch: 'main' },
    protected: ['mine'],
    updates: { bmad: { kind: 'npm', pkg: 'bmad-user', cmd: 'npx bmad-user' } },
    setupSources: [{ name: 'pub', url: 'https://dup' }, { name: 'u', url: 'https://u.git' }],
    harnesses: { claude: { enabled: false } },
  });
  writeJson(path.join(company, 'hub.json'), {
    lang: 'tr',
    protected: ['team-protect'],
    updates: {
      bmad: { kind: 'npm', pkg: 'bmad-hub', cmd: 'npx bmad-hub' },
      other: { kind: 'npm', pkg: 'o', cmd: 'echo o' },
    },
    setupSources: [{ name: 'pub', url: 'https://hub-pub.git' }],
    defaultSetups: ['front'],
  });
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.legacy, false);
  assert.equal(r.config.lang, 'tr');
  assert.equal(r.config.hub.root, company);
  assert.deepEqual(r.config.protected, ['team-protect', 'mine']);
  assert.equal(r.config.updates.bmad.pkg, 'bmad-user');
  assert.equal(r.config.updates.other.pkg, 'o');
  assert.deepEqual(r.config.setupSources.map(s => s.name), ['pub', 'u']);
  assert.equal(r.config.setupSources[0].url, 'https://hub-pub.git');
  assert.deepEqual(r.config.defaultSetups, ['front']);
  assert.deepEqual(r.config.harnesses, { claude: { enabled: false } });
  assert.equal(r.paths.hubConfigFile, path.join(company, 'hub.json'));
});

test('resolveConfig: config var ama lang yoksa varsayılan en', () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'c') } });
  assert.equal(resolveConfig({ homeDir: home }).config.lang, 'en');
});

test('resolveConfig: bozuk config JSON veya geçersiz lang → ECONFIG hatası', () => {
  const home = tmpdir();
  const cfg = path.join(home, '.wise-skill-hub', 'config.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, '{ bozuk');
  assert.throws(() => resolveConfig({ homeDir: home }), (e) => e.code === 'ECONFIG' && /config\.json/.test(e.message));
  writeJson(cfg, { version: 1, lang: 'de' });
  assert.throws(() => resolveConfig({ homeDir: home }), (e) => e.code === 'ECONFIG');
});

test('legacyResolved: dosya okumaz (bozuk config olsa bile legacy döner)', () => {
  const home = tmpdir();
  const cfg = path.join(home, '.wise-skill-hub', 'config.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, '{ bozuk');
  const r = legacyResolved(home);
  assert.equal(r.legacy, true);
  assert.equal(r.config.lang, 'tr');
  assert.equal(r.config.hub.root, path.join(home, '.agents'));
});

test('isLegacyHubRoot + legacyPaths + loadJsonFile yolları', () => {
  const home = tmpdir();
  assert.equal(isLegacyHubRoot(path.join(home, '.agents'), home), true);
  assert.equal(isLegacyHubRoot(path.join(home, 'company'), home), false);
  const lp = { home, hubRoot: path.join(home, '.agents'), skillsDir: path.join(home, '.agents', 'skills'), lockFile: path.join(home, '.agents', '.skill-lock.json'), bmadManifest: path.join(home, '_bmad', '_config', 'manifest.yaml'), bmadV7Marker: path.join(home, '.agents', 'skills', 'bmod-core-tools', 'bmod.toml') };
  const lr = legacyResolved(home);
  assert.equal(lr.paths.hubRoot, lp.hubRoot);
  assert.equal(lr.paths.skillsDir, lp.skillsDir);
  const missing = loadJsonFile(path.join(home, 'yok.json'));
  assert.equal(missing.exists, false);
  assert.equal(LEGACY_PROTECTED.length, 2);
  assert.ok(LEGACY_UPDATES.bmad.cmd.includes('bmad-method@latest'));
  assert.equal(mergeConfig({ legacy: true, hubConfig: null, userConfig: null, homeDir: home }).lang, 'tr');
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/config.test.js` → `expandHome is not a function` ile FAIL.

- [ ] **Step 3: `src/config.js` implementasyonunu yaz, `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te; ek karar: `resolveConfig` önce user config'i `loadJsonFile` ile okur; `exists && error` → `ECONFIG` throw. `legacy = !exists`. hubRoot'u user config'ten hesaplayıp `hubConfigFile`'ı okur; `exists && error` → `ECONFIG` throw. `legacy` ise hub.json okunmaz. `paths = configPaths({ homeDir, hubRoot, userConfigPath })`.

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `node --test test/config.test.js` → PASS (7 test).

- [ ] **Step 5: Commit**

```
git add src/config.js test/config.test.js wise-skill-hub.js
git commit -m "feat: config çekirdeği — katmanlı config, legacy mod, hub yolları"
```

---

### Task 3: Harness adapter tablosu (`src/harnesses.js`)

**Files:**
- Create: `src/harnesses.js`
- Create: `test/harnesses.test.js`
- Modify: `wise-skill-hub.js` (re-export)

**Interfaces:**
- Consumes: `expandHome` (Task 2).
- Produces:
  - `BUILTIN_HARNESSES`: dizi, her biri `{ id, label, skillsDir, agentsDir, detectPath, mcp }` (yollar `~` ile; `mcp` `null` veya `{ format:'json', configPath, keyPath }`):
    | id | label | skillsDir | agentsDir | detectPath | mcp |
    |---|---|---|---|---|---|
    | claude | Claude | `~/.claude/skills` | `~/.claude/agents` | `~/.claude` | `{format:'json', configPath:'~/.claude.json', keyPath:['mcpServers']}` |
    | opencode | opencode | `~/.config/opencode/skills` | `~/.config/opencode/agent` | `~/.config/opencode` | null |
    | pi | pi | `~/.pi/agent/skills` | null | `~/.pi/agent` | null |
    | codex | Codex | `~/.codex/skills` | `~/.codex/agents` | `~/.codex` | null |
    | cursor | Cursor | `~/.cursor/skills` | null | `~/.cursor` | `{format:'json', configPath:'~/.cursor/mcp.json', keyPath:['mcpServers']}` |
    | copilot | Copilot | `~/.copilot/skills` | null | `~/.copilot` | null |
  - `resolveHarnesses({ config, paths, homeDir, legacy }) → HarnessResolved[]`, `HarnessResolved = { id, label, enabled, detected, custom, skillsDir, agentsDir, mcp }` (yollar absolute veya null).
  - `harnessAgents(harnesses) → Array<{ name: string, dir: string }>` — yalnız `enabled` olanlar, sırayı korur.

  Kurallar:
  - Yerleşik: `detected = fs.existsSync(expandHome(detectPath, homeDir))`; `override = config.harnesses[id] || {}`.
  - Etkinlik: `legacy` ise yerleşiklerde `enabled = override.enabled !== false` (claude/opencode/pi daima etkin); config modunda `override.enabled === true → true`, `=== false → false`, aksi halde `detected`.
  - Override alanları: `skillsDir`/`agentsDir` verilmişse `expandHome` ile değiştirir (`null` yeteneği kapatır); `mcp` verilmişse değiştirir.
  - Custom: `config.harnesses` içinde yerleşik olmayan id; `skillsDir` zorunlu (yoksa `Error` `code='ECONFIG'`, id'yi içerir). `enabled = override.enabled !== false`; `detected = fs.existsSync(expanded skillsDir)`; `custom=true`; `label=id`; `agentsDir` default null; `mcp` default null. Sıra: önce yerleşikler (tablo sırası), sonra custom id'ler alfabetik.

- [ ] **Step 1: Başarısız testleri yaz — `test/harnesses.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { BUILTIN_HARNESSES, resolveHarnesses, harnessAgents, resolveConfig, legacyResolved } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-harness-')); }
function resolvedFor(home, userCfg = { version: 1, hub: { root: path.join(home, 'hub') } }) {
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify(userCfg));
  return resolveConfig({ homeDir: home });
}

test('BUILTIN_HARNESSES: 6 yerleşik harness, gerekli alanlar', () => {
  assert.deepEqual(BUILTIN_HARNESSES.map(h => h.id), ['claude', 'opencode', 'pi', 'codex', 'cursor', 'copilot']);
  for (const h of BUILTIN_HARNESSES) { assert.ok(h.skillsDir.startsWith('~/')); assert.ok(h.label); }
});

test('resolveHarnesses (config modu): algılanan etkin, algılanmayan etkin değil', () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor'));
  const r = resolvedFor(home);
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false });
  const by = Object.fromEntries(hs.map(h => [h.id, h]));
  assert.equal(by.claude.enabled, true); assert.equal(by.claude.detected, true);
  assert.equal(by.cursor.enabled, true);
  assert.equal(by.opencode.enabled, false); assert.equal(by.opencode.detected, false);
  assert.equal(by.codex.enabled, false);
});

test('resolveHarnesses: enabled true zorlar, false kapatır', () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const r = resolvedFor(home, { version: 1, hub: { root: path.join(home, 'hub') }, harnesses: { claude: { enabled: false }, codex: { enabled: true } } });
  const by = Object.fromEntries(resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false }).map(h => [h.id, h]));
  assert.equal(by.claude.enabled, false);
  assert.equal(by.codex.enabled, true);
  assert.equal(by.codex.detected, false);
});

test('resolveHarnesses (legacy): claude/opencode/pi daima etkin, diğerleri değil', () => {
  const home = tmpdir();
  const r = legacyResolved(home);
  const by = Object.fromEntries(resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: true }).map(h => [h.id, h]));
  for (const id of ['claude', 'opencode', 'pi']) { assert.equal(by[id].enabled, true); assert.equal(by[id].detected, false); }
  assert.equal(by.codex.enabled, false);
});

test('resolveHarnesses: custom harness + expandHome (boşluk/Unicode) + bilinmeyen path hatası', () => {
  const home = tmpdir();
  const r = resolvedFor(home, { version: 1, hub: { root: path.join(home, 'hub') }, harnesses: { myagent: { skillsDir: '~/My Ajans/skills', agentsDir: '~/My Ajans/agents' } } });
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: false });
  const my = hs.find(h => h.id === 'myagent');
  assert.equal(my.custom, true); assert.equal(my.enabled, true);
  assert.equal(my.skillsDir, path.join(home, 'My Ajans', 'skills'));
  assert.equal(my.agentsDir, path.join(home, 'My Ajans', 'agents'));
  const agents = harnessAgents(hs);
  assert.ok(agents.some(a => a.name === 'myagent' && a.dir === my.skillsDir));
  const bad = { ...r.config, harnesses: { noDir: { enabled: true } } };
  assert.throws(() => resolveHarnesses({ config: bad, paths: r.paths, homeDir: home, legacy: false }), (e) => e.code === 'ECONFIG' && /noDir/.test(e.message));
});

test('harnessAgents: yalnız enabled olanlar {name, dir}; legacy 3 ajan yolları', () => {
  const home = tmpdir();
  const r = legacyResolved(home);
  const hs = resolveHarnesses({ config: r.config, paths: r.paths, homeDir: home, legacy: true });
  assert.deepEqual(harnessAgents(hs), [
    { name: 'claude', dir: path.join(home, '.claude', 'skills') },
    { name: 'opencode', dir: path.join(home, '.config', 'opencode', 'skills') },
    { name: 'pi', dir: path.join(home, '.pi', 'agent', 'skills') },
  ]);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/harnesses.test.js` → `BUILTIN_HARNESSES` undefined / FAIL.

- [ ] **Step 3: `src/harnesses.js` yaz, `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Detection `detectPath` üzerinden; custom `skillsDir`.

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `node --test test/harnesses.test.js` → PASS (6 test).

- [ ] **Step 5: Commit**

```
git add src/harnesses.js test/harnesses.test.js wise-skill-hub.js
git commit -m "feat: harness adapter tablosu — 6 yerleşik + custom, tespit ve etkinlik kuralları"
```

---

### Task 4: Sync modülü (`src/sync.js`) — config'e duyarlı, `skip-foreign`, dinamik rapor

**Files:**
- Create: `src/sync.js` (mevcut `wise-skill-hub.js` içindeki `scanDir`, `dirHash`, `isEmptyDir`, `makeLink`, `planSync`, `executePlan`, `readLock`, `ACTION_ORDER`, `defaultBackupDir`, `collectState`, `cmdReport`, `cmdSync` buraya taşınır)
- Create: `test/sync.test.js`
- Modify: `wise-skill-hub.js` (sync fonksiyonlarını re-export et, gövdeleri kaldır)
- Modify: `src/transfer.js` (gerekirse `scanDir`/`readLock` importu `./sync.js`'e yönlendirilir)

**Interfaces:**
- Consumes: `resolveConfig`, `isLegacyHubRoot` ve `LEGACY_PROTECTED` (Task 2), `resolveHarnesses`, `harnessAgents` (Task 3).
- Produces (mevcut isimler + imza değişiklikleri):
  - `scanDir`, `dirHash`, `isEmptyDir`, `makeLink`, `executePlan`, `readLock`: **değişmeden** taşınır.
  - `PROTECTED` sabiti modül içinde `new Set(LEGACY_PROTECTED)` (geriye uyum).
  - `isLinkTarget(target, agentDir, expectedPath) → boolean`: `target` null/boşsa false; `\\?\` veya `\??\` önekini kaldır; `path.resolve(agentDir, cleaned)`; win32'de iki tarafı lowercase karşılaştır, değilse birebir.
  - `planSync({ hub, agents, hubScan, protected: protectedSet = PROTECTED }) → { actions, drift }` — davranış aynı; tek ekleme: canlı symlink dalında `isLinkTarget(e.target, agent.dir, path.join(hub, name))` doğruysa `skip-symlink`, değilse `{ kind: 'skip-foreign', agent: agent.name, name }`.
  - `defaultBackupDir(homeDir = HOME, date = new Date()) → string` (eski tek argümanlı çağrı uyumlu).
  - `collectState(resolved = resolveConfig()) → { hub, hubScan, agents, agentsByName }` — `hub = resolved.paths.skillsDir`; `agents = harnessAgents(resolveHarnesses({ config: resolved.config, paths: resolved.paths, homeDir: resolved.paths.home, legacy: resolved.legacy }))`; `agentsByName` `{name: dir}`.
  - `cmdReport({ mdPath = null, resolved = resolveConfig(), log = console.log } = {}) → void` — kolonlar etkin harness'lar (`label` başlıkta, hücre anahtarı id); özet satırı dinamik (`hub N · <id> N ... · birleşik M`).
  - `cmdSync({ dryRun = false, resolved = resolveConfig(), log = console.log } = {}) → number` — `planSync`'e `protected: new Set(resolved.config.protected)`; backup `resolved.paths.backupDir`; `executePlan` `hub: resolved.paths.skillsDir`.

- [ ] **Step 1: Başarısız testleri yaz — `test/sync.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { scanDir, planSync, executePlan, collectState, cmdSync, isLinkTarget, resolveConfig, legacyResolved } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-sync-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function linkDir(target, linkPath) { fs.mkdirSync(path.dirname(linkPath), { recursive: true }); fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir'); }
function agentOf(root, name) { const dir = path.join(root, 'agents', name); fs.mkdirSync(dir, { recursive: true }); return { name, dir, scan: scanDir(dir) }; }

test('planSync: canlı foreign symlink → skip-foreign, dokunulmaz; hub linki → skip-symlink', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); const other = path.join(root, 'other');
  mkSkill(hub, 'skill-a', 'A'); mkSkill(other, 'skill-a', 'B');
  const c = agentOf(root, 'claude');
  linkDir(path.join(other, 'skill-a'), path.join(c.dir, 'skill-a'));
  const d = agentOf(root, 'codex');
  linkDir(path.join(hub, 'skill-a'), path.join(d.dir, 'skill-a'));
  const agents = [c, d].map(a => ({ ...a, scan: scanDir(a.dir) }));
  const { actions } = planSync({ hub, agents, hubScan: scanDir(hub) });
  assert.ok(actions.some(a => a.kind === 'skip-foreign' && a.agent === 'claude' && a.name === 'skill-a'));
  assert.ok(actions.some(a => a.kind === 'skip-symlink' && a.agent === 'codex' && a.name === 'skill-a'));
  assert.ok(!actions.some(a => a.agent === 'claude' && ['convert', 'link', 'fix-broken'].includes(a.kind)));
  const before = fs.readlinkSync(path.join(c.dir, 'skill-a'));
  const res = executePlan(actions, { hub, agentsByName: { claude: c.dir, codex: d.dir }, backupDir: null, log: () => {} });
  assert.equal(res.failed.length, 0);
  assert.equal(fs.readlinkSync(path.join(c.dir, 'skill-a')), before, 'foreign link aynen kaldı');
});

test('isLinkTarget: doğru hedef true, başka hedef false, Windows \\\\?\\ öneki normalize', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 's', 'S');
  const c = agentOf(root, 'claude');
  linkDir(path.join(hub, 's'), path.join(c.dir, 's'));
  const target = scanDir(c.dir).get('s').target;
  assert.equal(isLinkTarget(target, c.dir, path.join(hub, 's')), true);
  assert.equal(isLinkTarget(path.join(root, 'baska'), c.dir, path.join(hub, 's')), false);
  if (process.platform === 'win32') {
    assert.equal(isLinkTarget('\\\\?\\' + path.join(hub, 's'), c.dir, path.join(hub, 's')), true);
  }
});

test('planSync: protected parametresi verilen seti kullanır; varsayılan legacy PROTECTED', () => {
  const root = tmpdir();
  const hub = path.join(root, 'hub'); mkSkill(hub, 'skill-a', 'A');
  const c = agentOf(root, 'claude');
  mkSkill(c.dir, 'takim-korunan', 'T');
  const a1 = planSync({ hub, agents: [{ ...c, scan: scanDir(c.dir) }], hubScan: scanDir(hub), protected: new Set(['takim-korunan']) });
  assert.ok(a1.actions.some(a => a.kind === 'skip-protected' && a.name === 'takim-korunan'));
  const c2 = agentOf(root, 'claude');
  mkSkill(c2.dir, 'aso', 'A');
  const a2 = planSync({ hub, agents: [{ ...c2, scan: scanDir(c2.dir) }], hubScan: scanDir(hub) });
  assert.ok(a2.actions.some(a => a.kind === 'skip-protected' && a.name === 'aso'));
});

test('collectState: config modu kökü + etkin harness; legacy 3 ajan', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const st = collectState(r);
  assert.equal(st.hub, path.join(company, 'skills'));
  assert.equal(st.hubScan.has('k1'), true);
  assert.deepEqual(st.agents.map(a => a.name), ['claude']);
  const legacy = collectState(legacyResolved(home));
  assert.deepEqual(legacy.agents.map(a => a.name), ['claude', 'opencode', 'pi']);
  assert.equal(legacy.hub, path.join(home, '.agents', 'skills'));
});

test('cmdSync: config kökünde link kurar; dry-run yazmaz; ikinci çalıştırma idempotent', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  assert.equal(cmdSync({ resolved: r, dryRun: true, log: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'k1')), 'dry-run yazmadı');
  assert.equal(cmdSync({ resolved: r, log: () => {} }), 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'k1', 'SKILL.md'), 'utf8'), 'K');
  const second = cmdSync({ resolved: r, log: () => {} });
  assert.equal(second, 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'k1', 'SKILL.md'), 'utf8'), 'K');
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/sync.test.js` → `isLinkTarget is not a function` / `skip-foreign` yok → FAIL.

- [ ] **Step 3: `src/sync.js` oluştur, kodu taşı ve değişiklikleri uygula**

Dikkat:
- `planSync` içindeki tüm `PROTECTED` kullanımları parametreye (`protectedSet`) döner.
- `cmdReport` / `cmdSync` imzaları Interfaces'teki gibi; `collectState` varsayılan `resolveConfig()` çağırır. `cmdSync` içinde `collectState(resolved)` kullanılır.
- `cmdReport` hücreleri: etkin harness listesi üzerinden döner; `symlink` → `🔗`/`💀`, `dir` + hub'da dir → `📁=aynı`/`📁⚠FARKLI` + drift kaydı, aksi halde `📁`; tablo başlığı harness `label`'ları; Hub kolonu `✓`/`—`.
- `wise-skill-hub.js` eski export adlarını (`scanDir`, `dirHash`, `isEmptyDir`, `makeLink`, `planSync`, `executePlan`, `readLock`, `defaultBackupDir`, `collectState`, `cmdReport`, `cmdSync`) `./src/sync.js`'ten re-export eder; `main` içindeki report/sync çağrıları Task 8'e kadar mevcut haliyle derlenebilir kalır (ör. `cmdSync({ dryRun: !!flags['dry-run'] })` zaten varsayılan `resolved` kullanır).

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → eski 34 + transfer 3 + config 7 + harnesses 6 + sync 6 testleri PASS.

Not: `test/sync.test.js`'e bir de dinamik rapor testi eklenir:

```js
test('cmdReport: kolonlar etkin harness\'lardan gelir (label başlık, id hücre)', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  mkSkill(path.join(company, 'skills'), 'k1', 'K');
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: company } }));
  const r = resolveConfig({ homeDir: home });
  const out = [];
  require('../wise-skill-hub.js').cmdReport({ resolved: r, log: (...a) => out.push(a.join(' ')) });
  const text = out.join('\n');
  assert.ok(text.includes('| Skill | Claude | Cursor | Hub |'), text);
  assert.ok(text.includes('| k1 |'));
});
```

- [ ] **Step 5: Commit**

```
git add src/sync.js src/transfer.js test/sync.test.js wise-skill-hub.js
git commit -m "feat: sync modülü config'e duyarlı — skip-foreign, dinamik report, protected parametresi"
```

---

### Task 5: Check + Apply (`src/updates.js`) — config'e duyarlı

**Files:**
- Create: `src/updates.js` (mevcut `repoFromUrl`, `checkUpstream`, `parseBmadManifest`, `parseBmodToml`, `checkBmad`, `cmdCheck`, `shellSplit`, `cmdApply` taşınır)
- Create: `test/updates.test.js`
- Modify: `wise-skill-hub.js` (re-export)
- Modify: `wise-skill-hub.test.js` (yalnız `cmdApply` testlerine `resolved` enjeksiyonu — davranış aynı kalır)

**Interfaces:**
- Consumes: `resolveConfig`, `legacyResolved`, `isLegacyHubRoot`, `expandHome`, `LEGACY_UPDATES` (Task 2), `collectState`, `planSync`, `executePlan`, `readLock`, `defaultBackupDir` (Task 4), `resolveHarnesses`, `harnessAgents` (Task 3).
- Produces:
  - `repoFromUrl`, `checkUpstream`, `parseBmadManifest`, `parseBmodToml`, `checkBmad`, `shellSplit`: değişmeden.
  - `checkUpdate(id, def, { homeDir = os.homedir(), runImpl } = {}) → { id, local, lastUpdated, latest, npmError, outdated }`:
    - Yerel sürüm: `def.versionFile` varsa `expandHome(versionFile, homeDir)` → dosya varsa `parseBmodToml` (`{version, lastUpdated:null}`); yoksa/parse null ise `def.manifestFile` → varsa `parseBmadManifest`.
    - Latest: `runImpl('npm', ['view', def.pkg, 'version'])` (varsayılan `spawnSync` `encoding:'utf8', shell: process.platform === 'win32'`); `latest = (stdout||'').trim() || null`; `status !== 0` → `npmError = 'npm view exit <status>'`.
    - `outdated = !!(local && latest && local.version !== latest)`.
  - `cmdCheck({ resolved = resolveConfig(), fetchImpl = fetch, runImpl, log = console.log } = {}) → Promise<0>` — `readLock(resolved.paths.lockFile)`; upstream kontrolü yalnız `sourceType !== 'setup'` olan girdilerle; `resolved.config.updates` her `[id, def]` için `checkUpdate` → satır: `${id}: yerel ${local||'bilinmiyor'}${lastUpdated?` (${lastUpdated.slice(0,10)})`:''} · npm latest ${latest || (npmError ? `? (${npmError})` : '?')}${outdated?' ⬆ GÜNCELLEME VAR':''}`; outdated skill ve `updates.bmad` varsa `apply` ipuçları önceki formatla.
  - `cmdApply(names, flags, deps = {}) → Promise<number>`; `deps = { spawnImpl, collectStateImpl, backupDir, resolved }`.
    - `resolved = deps.resolved || resolveConfig()`; `legacyRoot = isLegacyHubRoot(resolved.config.hub.root, resolved.paths.home)`.
    - 1) Hub yedeği: mevcut mantık; `hub0 = st0.hub || resolved.paths.skillsDir`; `backupDir` default `resolved.paths.backupDir` (açıkça `null` verilirse yedek yok).
    - 2) **`legacyRoot` ise** `npx skills update -g -y [names]` çağrılır (mevcut davranış + `updateFailed`). **Değilse çağrılmaz**, log: atlandı mesajı ("skills CLI update atlandı — güncellemeler `hub pull` ile" tarzı; çeviri M2).
    - 3) **`flags.bmad`:** `resolved.config.updates.bmad` varsa `shellSplit(def.cmd)` spawn; yoksa hata yaz + `updateFailed = true`.
    - 4) Senkron: `state = collect()`; `hub = state.hub || resolved.paths.skillsDir`; `planSync({ hub, agents: state.agents, hubScan: state.hubScan, protected: new Set(resolved.config.protected) })`; `executePlan` aynı; dönüş kodu `(updateFailed || failed.length) ? 1 : 0` (mevcut davranış).

- [ ] **Step 1: Başarısız testleri yaz — `test/updates.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { checkUpdate, cmdCheck, cmdApply, scanDir, legacyResolved, resolveConfig } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-upd-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function ctx(root) {
  const hub = path.join(root, 'hub'); fs.mkdirSync(hub, { recursive: true });
  const agents = ['claude', 'opencode', 'pi'].map(n => { const dir = path.join(root, 'agents', n); fs.mkdirSync(dir, { recursive: true }); return { name: n, dir, scan: scanDir(dir) }; });
  return { hub, agents, agentsByName: Object.fromEntries(agents.map(a => [a.name, a.dir])) };
}

test('checkUpdate: versionFile (bmod.toml) ve manifestFile fallback + npm karşılaştırma', () => {
  const home = tmpdir();
  const vf = path.join(home, '.agents', 'skills', 'bmod-core-tools', 'bmod.toml');
  fs.mkdirSync(path.dirname(vf), { recursive: true });
  fs.writeFileSync(vf, '[bmod]\nversion = "9.9.9"\n');
  const def = { kind: 'npm', pkg: 'bmad-method', versionFile: '~/.agents/skills/bmod-core-tools/bmod.toml', manifestFile: '~/_bmad/_config/manifest.yaml', cmd: 'x' };
  const r1 = checkUpdate('bmad', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '9.9.9\n' }) });
  assert.equal(r1.local, '9.9.9'); assert.equal(r1.latest, '9.9.9'); assert.equal(r1.outdated, false);
  const r2 = checkUpdate('bmad', def, { homeDir: home, runImpl: () => ({ status: 0, stdout: '10.0.0\n' }) });
  assert.equal(r2.outdated, true);
  const r3 = checkUpdate('bmad', { ...def, manifestFile: path.join(__dirname, '..', 'fixtures', 'manifest.yaml') }, { homeDir: tmpdir(), runImpl: () => ({ status: 1, stdout: '' }) });
  assert.equal(r3.local, '6.12.4');
  assert.ok(r3.npmError);
});

test('cmdCheck: sourceType setup girdileri upstream kontrolüne girmez', async () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(company, '.skill-lock.json'), {
    skills: {
      'up-skill': { source: 'o/r', skillPath: 'skills/up-skill/SKILL.md', sourceUrl: 'https://github.com/o/r.git', updatedAt: '2026-01-01T00:00:00Z' },
      'set-skill': { source: 'setup:x', sourceType: 'setup', updatedAt: '2026-01-01T00:00:00Z' },
    },
  });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  const r = resolveConfig({ homeDir: home });
  const urls = [];
  const lines = [];
  const code = await cmdCheck({
    resolved: r,
    fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => [{ sha: 'x', commit: { committer: { date: '2026-01-02T00:00:00Z' } } }] }; },
    runImpl: () => ({ status: 0, stdout: '1.0.0\n' }),
    log: (...a) => lines.push(a.join(' ')),
  });
  assert.equal(code, 0);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes('/repos/o/r/commits'));
  assert.ok(!lines.join('\n').includes('set-skill'), 'setup girdisi çıktıya düşmedi');
});

test('cmdApply: şirket kökünde skills CLI çağrılmaz, yapılandırılmış update çalışır', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1,
    hub: { root: company },
    updates: { bmad: { kind: 'npm', pkg: 'bmad-method', cmd: 'npx custom-bmad@1 install' } },
  });
  const r = resolveConfig({ homeDir: home });
  mkSkill(company, 'skill-a', 'A');
  const calls = [];
  const base = ctx(root);
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const fakeCollect = () => ({ ...base, hub: company, hubScan: scanDir(company) });
  const code = await cmdApply(['skill-a'], { bmad: true }, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null });
  assert.equal(code, 0);
  assert.ok(!calls.some(c => c.cmd === 'npx' && c.args.includes('update')), 'skills CLI update çağrılmadı');
  assert.ok(calls.some(c => c.cmd === 'npx' && c.args.includes('custom-bmad@1')), 'yapılandırılmış bmad komutu çalıştı');
});

test('cmdApply: --bmad ama updates.bmad yoksa kod 1', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') } });
  const r = resolveConfig({ homeDir: home });
  const calls = [];
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0 }; };
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const code = await cmdApply([], { bmad: true }, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
});

test('cmdApply (legacy kök): skills update yine çağrılır', async () => {
  const root = tmpdir();
  const home = path.join(root, 'home');
  const r = legacyResolved(home);
  const calls = [];
  const fakeSpawn = (cmd, args) => { calls.push({ cmd, args }); return { status: 0, stdout: '', stderr: '' }; };
  const fakeCollect = () => ({ ...ctx(root), hubScan: scanDir(path.join(root, 'hub')) });
  const code = await cmdApply(['skill-a'], {}, { resolved: r, spawnImpl: fakeSpawn, collectStateImpl: fakeCollect, backupDir: null });
  assert.equal(code, 0);
  assert.ok(calls.some(c => c.cmd === 'npx' && c.args.includes('update') && c.args.includes('skill-a')));
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/updates.test.js` → `checkUpdate is not a function` / `cmdApply` şirket kökünde update çağırıyor → FAIL.

- [ ] **Step 3: `src/updates.js` oluştur, kodu taşı ve değişiklikleri uygula**

`cmdCheck`/`cmdApply` yeni imzalar Interfaces'te. `wise-skill-hub.js`'ten `repoFromUrl`, `checkUpstream`, `parseBmadManifest`, `parseBmodToml`, `checkBmad`, `cmdCheck`, `cmdApply` re-export edilir.

`wise-skill-hub.test.js` içindeki 4 `cmdApply` testi (`cmdApply: isimleri...`, `cmdApply --bmad...`, `cmdApply: skills update BAŞARISIZ...`, `cmdApply: isimsiz apply...`) `deps` nesnesine `resolved: legacyResolved(root)` eklenir (root = testin tmpdir'i; `cmdApply --bmad` testinde `root` zaten var) ve dosyadaki `const { cmdApply } = require('./wise-skill-hub.js');` satırı `legacyResolved`'u da alacak şekilde güncellenir. Davranış/assert'ler değişmez.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS.

- [ ] **Step 5: Commit**

```
git add src/updates.js test/updates.test.js wise-skill-hub.js wise-skill-hub.test.js
git commit -m "feat: check/apply config'e duyarlı — şirket kökünde skills CLI atlanır, generic updates"
```

---

### Task 6: Git modülü (`src/git.js`) + `hub pull` komutu

**Files:**
- Create: `src/git.js`
- Create: `test/git.test.js`
- Modify: `wise-skill-hub.js` (re-export; `main`'e `hub pull` case'i Task 8'de tam bağlanır, yardımcı burada hazır)

**Interfaces:**
- Consumes: `resolveConfig`, `isLegacyHubRoot` (Task 2), `cmdSync` (Task 4).
- Produces:
  - `defaultGitImpl(args, opts = {}) → { status, stdout, stderr }` — `spawnSync('git', args, { encoding: 'utf8', ...opts })`.
  - `gitClone(url, dir, { branch = null, gitImpl = defaultGitImpl } = {}) → { ok, status, stderr, stdout }` — args: `['clone', ...(branch ? ['--branch', branch] : []), url, dir]`; `ok = status === 0`; `stderr = result.stderr || ''`.
  - `gitPull(dir, { gitImpl = defaultGitImpl } = {}) → { ok, status, stderr, stdout }` — args: `['-C', dir, 'pull', '--ff-only']`.
  - `cmdHubPull({ resolved = resolveConfig(), noSync = false, gitImpl, syncImpl, log = console.log, err = console.error } = {}) → number` — `gitPull(resolved.paths.hubRoot, { gitImpl })`; `!ok` → `err(stderr)` + dönüş 1 (`syncImpl` çağrılmaz); `ok` → `log` başarı mesajı (i18n `messages.js` Task 7'de; M1'de `t` yoksa düz metin kullanılabilir, Task 7'de `t`'ye bağlanır — testler mesaj metnine bağlanmaz) → `noSync ? 0 : (syncImpl ? syncImpl(resolved) : cmdSync({ resolved, log }))`.

- [ ] **Step 1: Başarısız testleri yaz — `test/git.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { gitClone, gitPull, cmdHubPull, resolveConfig } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-git-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function resolvedFor(home, company) {
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  return resolveConfig({ homeDir: home });
}

test('gitClone/gitPull: doğru argümanlar + hata yayını', () => {
  const calls = [];
  const okImpl = (args) => { calls.push(args); return { status: 0, stdout: 'ok', stderr: '' }; };
  const r = gitClone('https://x/y.git', '/tmp/d', { gitImpl: okImpl });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0], ['clone', 'https://x/y.git', '/tmp/d']);
  gitClone('https://x/y.git', '/tmp/d2', { branch: 'dev', gitImpl: okImpl });
  assert.deepEqual(calls[1].slice(0, 3), ['clone', '--branch', 'dev']);
  calls.length = 0;
  gitPull('/tmp/d', { gitImpl: okImpl });
  assert.deepEqual(calls[0], ['-C', '/tmp/d', 'pull', '--ff-only']);
  const bad = gitClone('x', '/tmp/d', { gitImpl: () => ({ status: 128, stdout: '', stderr: 'fatal: repo yok' }) });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 128);
  assert.match(bad.stderr, /repo yok/);
});

test('cmdHubPull: hata → 1 ve sync çağrılmaz; başarı → sync; noSync → sync yok', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  const r = resolvedFor(home, company);
  let syncCalls = 0;
  const errs = [];
  const failGit = () => ({ status: 1, stdout: '', stderr: 'error: Your local changes would be overwritten' });
  const codeFail = cmdHubPull({ resolved: r, gitImpl: failGit, syncImpl: () => { syncCalls++; return 0; }, log: () => {}, err: (m) => errs.push(m) });
  assert.equal(codeFail, 1);
  assert.equal(syncCalls, 0);
  assert.ok(errs.join('\n').includes('local changes'));
  const okGit = () => ({ status: 0, stdout: 'Already up to date.', stderr: '' });
  let seen = null;
  const codeOk = cmdHubPull({ resolved: r, gitImpl: okGit, syncImpl: (res) => { syncCalls++; seen = res; return 0; }, log: () => {} });
  assert.equal(codeOk, 0);
  assert.equal(syncCalls, 1);
  assert.equal(seen, r);
  const codeNoSync = cmdHubPull({ resolved: r, noSync: true, gitImpl: okGit, syncImpl: () => { syncCalls++; return 0; }, log: () => {} });
  assert.equal(codeNoSync, 0);
  assert.equal(syncCalls, 1);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/git.test.js` → `gitClone is not a function` → FAIL.

- [ ] **Step 3: `src/git.js` yaz, `wise-skill-hub.js`'ten re-export et**

Interfaces'teki gibi. `gitImpl` çağrısı `spawnSync` ile; `spawnSync` `error` alanı varsa (git yoksa) `{ ok:false, status:null, stderr: String(error.message) }` döndür.

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `node --test test/git.test.js` → PASS (2 test).

- [ ] **Step 5: Commit**

```
git add src/git.js test/git.test.js wise-skill-hub.js
git commit -m "feat: git modülü — clone/pull + hub pull komutu"
```

---

### Task 7: Mesaj tablosu + `init` / `harnesses` / `config` komutları

**Files:**
- Create: `src/messages.js`
- Create: `src/init.js`
- Create: `test/init.test.js`
- Modify: `src/git.js` (`cmdHubPull` başarı/hata mesajları `messages.js` `hubPull.done`/`hubPull.failed` anahtarlarına bağlanır; `t(lang,...)` — dil `resolveConfig` sonucundan; mevcut `test/git.test.js` assert'leri metne bağlı olmadığı için yeşil kalır)
- Modify: `wise-skill-hub.js` (re-export; `main` bağlantısı Task 8)

**Interfaces:**
- Consumes: `resolveConfig`, `legacyResolved`, `configPaths`, `expandHome`, `LEGACY_PROTECTED`, `LEGACY_UPDATES`, `isLegacyHubRoot` (Task 2), `BUILTIN_HARNESSES`, `resolveHarnesses`, `harnessAgents` (Task 3), `collectState`, `planSync`, `executePlan`, `cmdSync`, `scanDir` (Task 4), `gitClone` (Task 6).
- Produces:
  - `src/messages.js`: `MESSAGES = { en: {...}, tr: {...} }`; `t(lang, key, params = {}) → string` (`{ad}` yer tutucuları `params` ile değişir; bilinmeyen anahtar `Error` fırlatır). Zorunlu anahtarlar (en az): `init.configExists`, `init.cloned`, `init.personalUntouched` (`{count}` parametreli), `init.plan`, `init.prompt`, `init.declined`, `init.done`, `init.defaultSetups`, `init.nextSteps`, `harnesses.header`, `hubPull.done`, `hubPull.failed`. `en` ve `tr` aynı anahtar kümesine sahip olmalı.
  - `src/init.js`:
    - `buildInitConfig({ mode, hubRoot, hubUrl, harnesses, lang }) → object` (saf; test edilebilir):
      - `mode === 'company'`: `{ version:1, hub:{ root: hubRoot, remote: hubUrl }, ...(harnesses ? {harnesses} : {}), ...(lang ? {lang} : {}) }`
      - `mode === 'fresh-local'`: `{ version:1, hub:{ root: hubRoot }, ...(harnesses ? {harnesses} : {}), ...(lang ? {lang} : {}) }`
      - `mode === 'legacy-adopt'`: `{ version:1, hub:{ root: hubRoot }, protected: LEGACY_PROTECTED, updates: LEGACY_UPDATES, lang: lang || 'tr', ...(harnesses ? {harnesses} : {}) }`
      - `harnesses` override nesnesi: `buildHarnessOverrides(list)` → 6 yerleşik id için `{ [id]: { enabled: list.includes(id) } }`; `list` null/boşsa `null`; bilinmeyen id → `Error` (`code='EINVALID'`, mesaj geçerli id'leri listeler).
    - `cmdInit(opts, deps = {}) → Promise<number>`; `opts = { hubUrl = null, dir = null, harnesses = null, lang = null, yes = false }`; `deps = { homeDir = os.homedir(), gitImpl, promptImpl, log = console.log, err = console.error }`.
      Akış:
      1. `lang` doğrula (`tr|en`; değilse hata mesajı + 1).
      2. `harnesses` listesini doğrula (`buildHarnessOverrides`) — hata → mesaj + 1, hiçbir dosya yazılmaz/klonlanmaz.
      3. Config dosyası (`<home>/.wise-skill-hub/config.json`) varsa → `err(t(lang||'en','init.configExists',{path}))`, return 1 (üzerine yazma yok).
      4. Legacy kişisel hub tespiti: `hasLegacyHub = scanDir(path.join(homeDir,'.agents','skills')).size > 0`.
      5. Mod belirle:
         - `hubUrl` verilmiş: `hubRoot = dir ? path.resolve(dir) : path.join(homeDir, '.wise-skill-hub', 'hub')`; hedef zaten varsa ve `fs.readdirSync(hubRoot).length > 0` ise hata + 1 (klonlamadan); `gitClone(hubUrl, hubRoot, { gitImpl })`; `!ok` → `err(stderr)` + 1 (config yazılmaz); `mode='company'`. `hasLegacyHub` ise `log(t(...,'init.personalUntouched',{count}))` notu (dosyalara dokunulmaz).
         - `hubUrl` yok + `hasLegacyHub`: `hubRoot = path.join(homeDir, '.agents')`; `mode='legacy-adopt'`.
         - `hubUrl` yok + `!hasLegacyHub`: `hubRoot = path.join(homeDir, '.wise-skill-hub', 'hub')`; `fs.mkdirSync(hubRoot,{recursive:true})`; `mode='fresh-local'`.
      6. Config'i yaz (`buildInitConfig` çıktısı, `JSON.stringify(..., null, 2)`; parent mkdir recursive).
      7. `resolved = resolveConfig({ homeDir })`; etkin dil `effectiveLang = resolved.config.lang`; `T = (k,p) => t(effectiveLang,k,p)`.
      8. Harness listesi + plan: `st = collectState(resolved)`; `{ actions, drift } = planSync({ hub: st.hub, agents: st.agents, hubScan: st.hubScan, protected: new Set(resolved.config.protected) })`; `mutating = actions.filter(a => !a.kind.startsWith('skip'))`; plan satırları log'lanır (`T('init.plan', {count: mutating.length})` + her action `[DRY-RUN? yok] kind agent/name`); `defaultSetups` varsa her biri için `T('init.defaultSetups', {name})` ipucu.
      9. `yes` değilse `promptImpl` (default: `node:readline` ile `T('init.prompt')` sorusu) → `/^y(es)?$/i` değilse `log(T('init.declined'))`, return 0 (config yazılı, sync yok).
      10. `executePlan(actions, { hub: resolved.paths.skillsDir, agentsByName: st.agentsByName, backupDir: resolved.paths.backupDir, log })`; `log(T('init.done',{failed: failed.length}))`; `log(T('init.nextSteps'))`; return `failed.length ? 1 : 0`.
    - `cmdHarnesses({ resolved = resolveConfig(), log = console.log } = {}) → void` — `resolveHarnesses` sonucunu satır satır yazar: `id`, `enabled` (✓/—), `detected` (✓/—), `skillsDir`, `agentsDir||'-'`, `mcp ? mcp.format : '-'`.
    - `cmdConfig({ resolved = resolveConfig(), log = console.log } = {}) → void` — yalnız `JSON.stringify(resolved.config, null, 2)` basar.

- [ ] **Step 1: Başarısız testleri yaz — `test/init.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  cmdInit, cmdHarnesses, cmdConfig, buildInitConfig, t, MESSAGES,
  resolveConfig, scanDir, planSync, cmdSync,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-init-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function fakeClone(skills = { s1: 'S1' }, hubJson = null) {
  return (args) => {
    if (args[0] !== 'clone') return { status: 1, stderr: 'unexpected ' + args.join(' ') };
    const dir = args[args.length - 1];
    fs.mkdirSync(dir, { recursive: true });
    for (const [n, c] of Object.entries(skills)) mkSkill(path.join(dir, 'skills'), n, c);
    if (hubJson) writeJson(path.join(dir, 'hub.json'), hubJson);
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('mesaj tablosu: en/tr aynı anahtar kümesi, {param} yerleştirme', () => {
  assert.deepEqual(Object.keys(MESSAGES.en).sort(), Object.keys(MESSAGES.tr).sort());
  assert.ok(t('en', 'init.personalUntouched', { count: 5 }).includes('5'));
  assert.ok(t('tr', 'init.personalUntouched', { count: 5 }).includes('5'));
  assert.throws(() => t('en', 'yok.anahtar'));
});

test('cmdInit: fresh makine + URL → klon, config, algılanan harness linkleri (--yes)', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const code = await cmdInit(
    { hubUrl: 'https://github.com/acme/ai-hub.git', yes: true },
    { homeDir: home, gitImpl: fakeClone(), log: (...a) => logs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(code, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, path.join(home, '.wise-skill-hub', 'hub'));
  assert.equal(cfg.hub.remote, 'https://github.com/acme/ai-hub.git');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 's1', 'SKILL.md'), 'utf8'), 'S1');
  assert.ok(!fs.existsSync(path.join(home, '.cursor')), 'algılanmayan harness oluşturulmadı');
});

test('cmdInit: --dir boşluk/Unicode içeren yol + --harnesses kısıtı (Review Focus 1)', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor')); fs.mkdirSync(path.join(home, '.codex'));
  const dir = path.join(home, 'Şirket Hub', 'ai');
  const code = await cmdInit(
    { hubUrl: 'https://github.com/acme/ai-hub.git', dir, harnesses: 'claude,cursor', yes: true },
    { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} },
  );
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'skills', 's1', 'SKILL.md')));
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, dir);
  assert.deepEqual(cfg.harnesses.claude, { enabled: true });
  assert.deepEqual(cfg.harnesses.cursor, { enabled: true });
  assert.deepEqual(cfg.harnesses.codex, { enabled: false });
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 's1')));
  assert.ok(fs.existsSync(path.join(home, '.cursor', 'skills', 's1')));
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'skills', 's1')), 'kısıt dışı harness linklenmedi');
});

test('cmdInit: kişisel hub + URL → şirket aktif, kişisel dokunulmaz; eski link skip-foreign (Review Focus 2)', async () => {
  const home = tmpdir();
  const personal = path.join(home, '.agents', 'skills');
  mkSkill(personal, 'personal', 'P');
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(personal, 'personal'), path.join(home, '.claude', 'skills', 'personal'), process.platform === 'win32' ? 'junction' : 'dir');
  const oldTarget = fs.readlinkSync(path.join(home, '.claude', 'skills', 'personal'));
  const code = await cmdInit(
    { hubUrl: 'https://github.com/acme/ai-hub.git', yes: true },
    { homeDir: home, gitImpl: fakeClone({ team: 'T' }), log: () => {}, err: () => {} },
  );
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(personal, 'personal', 'SKILL.md'), 'utf8'), 'P', 'kişisel hub dokunulmadı');
  assert.equal(fs.readlinkSync(path.join(home, '.claude', 'skills', 'personal')), oldTarget, 'eski link korundu');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'team', 'SKILL.md'), 'utf8'), 'T', 'yeni şirket skill linklendi');
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.config.hub.root, path.join(home, '.wise-skill-hub', 'hub'));
  assert.equal(cmdSync({ resolved: r, log: () => {} }), 0, 'sync yeniden foreign linke dokunmaz');
  assert.equal(fs.readlinkSync(path.join(home, '.claude', 'skills', 'personal')), oldTarget);
});

test('cmdInit: kişisel hub var, URL yok → legacy-adopt config; onay yoksa link yok; onayla legacy 3 ajan linklenir', async () => {
  const home = tmpdir();
  mkSkill(path.join(home, '.agents', 'skills'), 'personal', 'P');
  const declined = await cmdInit({ yes: false }, { homeDir: home, promptImpl: async () => 'n', log: () => {}, err: () => {} });
  assert.equal(declined, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, path.join(home, '.agents'));
  assert.deepEqual(cfg.protected, ['aso', 'ego-browser']);
  assert.equal(cfg.updates.bmad.cmd, 'npx bmad-method@latest install');
  assert.equal(cfg.lang, 'tr');
  assert.ok(!fs.existsSync(path.join(home, '.pi', 'agent', 'skills', 'personal')), 'onaysız sync yok');

  const home2 = tmpdir();
  mkSkill(path.join(home2, '.agents', 'skills'), 'personal', 'P');
  fs.mkdirSync(path.join(home2, '.claude'));
  fs.mkdirSync(path.join(home2, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(path.join(home2, '.pi', 'agent'), { recursive: true });
  const accepted = await cmdInit({ yes: true }, { homeDir: home2, log: () => {}, err: () => {} });
  assert.equal(accepted, 0);
  for (const p of ['.claude/skills', '.config/opencode/skills', '.pi/agent/skills']) {
    assert.equal(fs.readFileSync(path.join(home2, p, 'personal', 'SKILL.md'), 'utf8'), 'P', p);
  }
});

test('cmdInit: ne kişisel hub ne URL → boş fresh-local hub (~/.wise-skill-hub/hub), config yazılır', async () => {
  const home = tmpdir();
  const code = await cmdInit({ yes: true }, { homeDir: home, log: () => {}, err: () => {} });
  assert.equal(code, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, path.join(home, '.wise-skill-hub', 'hub'));
  assert.ok(fs.existsSync(cfg.hub.root));
});

test('cmdInit: mevcut config varken üzerine yazmaz (exit 1) (Review Focus 5)', async () => {
  const home = tmpdir();
  const cfgPath = path.join(home, '.wise-skill-hub', 'config.json');
  writeJson(cfgPath, { version: 1, hub: { root: 'mevcut' } });
  const before = fs.readFileSync(cfgPath, 'utf8');
  const code = await cmdInit({ hubUrl: 'https://x/y.git', yes: true }, { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} });
  assert.equal(code, 1);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), before);
});

test('cmdInit: bilinmeyen harness ve başarısız klon → 1, config yazılmaz (Review Focus 4)', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const bad1 = await cmdInit({ hubUrl: 'https://x/y.git', harnesses: 'claude,nope', yes: true }, { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} });
  assert.equal(bad1, 1);
  const bad2 = await cmdInit({ hubUrl: 'https://x/y.git', yes: true }, { homeDir: home, gitImpl: () => ({ status: 128, stdout: '', stderr: 'fatal: could not read' }), log: () => {}, err: () => {} });
  assert.equal(bad2, 1);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
});

test('cmdInit: hub.json defaultSetups ipucu + cmdHarnesses/cmdConfig çıktısı', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl: fakeClone({ s1: 'S1' }, { defaultSetups: ['frontend'] }), log: (...a) => logs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(code, 0);
  assert.ok(logs.join('\n').includes('frontend'), 'defaultSetups ipucu loglandı');
  const r = resolveConfig({ homeDir: home });
  const hLogs = [];
  cmdHarnesses({ resolved: r, log: (...a) => hLogs.push(a.join(' ')) });
  const hText = hLogs.join('\n');
  assert.ok(hText.includes('claude') && hText.includes('codex') && hText.includes('cursor'));
  const cLogs = [];
  cmdConfig({ resolved: r, log: (...a) => cLogs.push(a.join(' ')) });
  assert.deepEqual(JSON.parse(cLogs.join('\n')), r.config);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/init.test.js` → `cmdInit is not a function` → FAIL.

- [ ] **Step 3: `src/messages.js` ve `src/init.js` yaz, `wise-skill-hub.js`'ten re-export et**

Akış Interfaces'te. `cmdInit`'in default `promptImpl`'i `node:readline` ile stdin/stdout üzerinden `T('init.prompt')` sorusunu sorar (`yes` verilmediyse). `src/git.js`'in `cmdHubPull` mesajları da gerekiyorsa `messages.js` anahtarlarını kullanacak şekilde Task 8'de bağlanır (M1'de düz metin kabul).

- [ ] **Step 4: Testleri çalıştır — PASS bekleniyor**

Run: `node --test test/init.test.js` → PASS (10 test).

- [ ] **Step 5: Commit**

```
git add src/messages.js src/init.js test/init.test.js wise-skill-hub.js
git commit -m "feat: init (URL klon/legacy-adopt/fresh-local), harnesses ve config komutları + tr/en mesajlar"
```

---

### Task 8: CLI girişi, `main` bağlantısı, geriye uyumlu export'lar, README

**Files:**
- Modify: `wise-skill-hub.js` (tüm modülleri bağla, `main`/arg parser/HELP, export listesi)
- Create: `test/cli.test.js`
- Modify: `README.md` (yeni komutlar, config, çoklu harness, onboarding, legacy notu)

**Interfaces:**
- Consumes: tüm modüller (Task 1–7).
- Produces:
  - `parseCliArgs(args) → { flags, rest }` — `args` komuttan sonraki argümanlar; değer alan bayraklar `['dir', 'harnesses', 'lang', 'md']`: `--key value` veya `--key=value` → `flags[key]=value`; diğer `--x` → `flags[x]=true`; bayrak olmayanlar `rest`'e.
  - `main(argv) → Promise<number>` — komutlar:
    - `report` → `cmdReport({ mdPath: flags.md || rest[0] || null, resolved })`
    - `sync` → `cmdSync({ dryRun: !!flags['dry-run'], resolved })`
    - `check` → `cmdCheck({ resolved })`
    - `apply` → `cmdApply(rest, flags, { resolved })`
    - `export-hub` → `cmdExportHub({ out: rest[0], hubDir: resolved.paths.skillsDir, lockFile: resolved.paths.lockFile })`
    - `import-hub` → `cmdImportHub(rest[0], { apply: !!flags.apply, hubDir: resolved.paths.skillsDir, lockFile: resolved.paths.lockFile, protectedNames: new Set(resolved.config.protected), syncImpl: () => cmdSync({ resolved }) })`
    - `init` → `cmdInit({ hubUrl: rest[0] || null, dir: flags.dir || null, harnesses: flags.harnesses ? String(flags.harnesses).split(',').map(s => s.trim()).filter(Boolean) : null, lang: flags.lang || null, yes: !!flags.yes })`
    - `harnesses` → `cmdHarnesses({ resolved })`
    - `config` → `cmdConfig({ resolved })`
    - `hub` → `rest[0] === 'pull'` ise `cmdHubPull({ resolved, noSync: !!flags['no-sync'] })`; değilse kullanım hatası + 1.
    - `help`/`-h`/`--help`/undefined → HELP.
    - `init` için `resolved` önceden çözülmez (cmdInit kendi yönetir); diğer komutlarda `resolveConfig()` `try/catch` ile: hata → `console.error(e.message)`, return 1.
  - `HELP` metni yeni komutları içerir: `init`, `harnesses`, `hub pull`, `config` (mevcutlar + not: setup/scan M2).
  - Geriye uyumlu export'lar `wise-skill-hub.js`'ten aynen: `HOME, P, AGENTS, PROTECTED, BMAD_UPDATE_CMD` (P = legacy yollar `{hub: skillsDir, lockFile, bmadManifest, bmadV7Marker}`; AGENTS = legacy 3 ajan `{name, dir}`; PROTECTED = `new Set(LEGACY_PROTECTED)`; BMAD_UPDATE_CMD = `LEGACY_UPDATES.bmad.cmd`) + mevcut tüm fonksiyonlar + yeni export'lar (`expandHome, loadJsonFile, configPaths, mergeConfig, resolveConfig, legacyResolved, isLegacyHubRoot, legacyPaths, LEGACY_PROTECTED, LEGACY_UPDATES, BUILTIN_HARNESSES, resolveHarnesses, harnessAgents, isLinkTarget, checkUpdate, gitClone, gitPull, cmdHubPull, buildInitConfig, cmdInit, cmdHarnesses, cmdConfig, T? MESSAGES, t, parseCliArgs`).

- [ ] **Step 1: Başarısız testleri yaz — `test/cli.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('node:child_process');
const { parseCliArgs, resolveConfig } = require('../wise-skill-hub.js');

const BIN = path.join(__dirname, '..', 'wise-skill-hub.js');

test('parseCliArgs: değer bayrakları, = formu, boolean ve rest', () => {
  assert.deepEqual(parseCliArgs(['--dir', 'My Hub', '--yes', 'pos']), { flags: { dir: 'My Hub', yes: true }, rest: ['pos'] });
  assert.deepEqual(parseCliArgs(['--lang=tr', '--harnesses', 'claude,cursor', '--dry-run']), { flags: { lang: 'tr', harnesses: 'claude,cursor', 'dry-run': true }, rest: [] });
  assert.deepEqual(parseCliArgs(['--md', 'rapor.md']), { flags: { md: 'rapor.md' }, rest: [] });
});

test('CLI --help: yeni komutlar listelenir, çıkış 0', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  const out = r.stdout;
  for (const k of ['init', 'harnesses', 'hub pull', 'config', 'report', 'check', 'sync', 'apply', 'export-hub', 'import-hub']) {
    assert.ok(out.includes(k), `help ${k} içermeli`);
  }
});

test('CLI bilinmeyen komut: çıkış 1 + mesaj', () => {
  const r = spawnSync(process.execPath, [BIN, 'nope-cmd'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('Bilinmeyen'));
});

test('CLI config/harnesses: geçici HOME ile çalışır (gerçek HOME kullanılmaz)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-'));
  fs.mkdirSync(path.join(home, '.claude'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'config'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(r.stdout);
  assert.equal(cfg.hub.root, path.join(home, '.agents'));
  assert.equal(cfg.lang, 'tr');
  const h = spawnSync(process.execPath, [BIN, 'harnesses'], { encoding: 'utf8', env });
  assert.equal(h.status, 0, h.stderr);
  assert.ok(h.stdout.includes('claude') && h.stdout.includes('codex'));
});

test('CLI bozuk config: çıkış 1 + net hata (Review Focus 3)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-bad-'));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), '{ bozuk');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, [BIN, 'config'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('config.json'));
});
```

Not: `os.homedir()` Windows'ta `USERPROFILE` öncelikli kullanır; test her iki env'i de set eder. `config`/`harnesses` legacy modda resolve eder (config dosyası yok → legacy, `lang: 'tr'`).

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/cli.test.js` → `parseCliArgs is not a function` / help yeni komutları içermiyor → FAIL.

- [ ] **Step 3: `wise-skill-hub.js`'i yeniden düzenle**

Dosya yapısı:
- Başlık + `'use strict'`, gerekli modül import'ları (`./src/transfer.js`, `./src/config.js`, `./src/harnesses.js`, `./src/sync.js`, `./src/updates.js`, `./src/git.js`, `./src/init.js`, `./src/messages.js`).
- Geriye uyumlu sabitler (`HOME`, `P`, `AGENTS`, `PROTECTED`, `BMAD_UPDATE_CMD`).
- `parseCliArgs`, `HELP`, `main` (yukarıdaki yönlendirme; her komut `resolved` çözümü `try/catch` içinde, `init` hariç).
- `module.exports = { ... }` tüm eski + yeni isimler (Task 8 Interfaces listesi).
- `if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code ?? 0; });`
- Eski gövdeler (artık `src/`'de olan tüm fonksiyonlar) dosyadan kaldırılır; dosya ~150 satırın altına iner.

`README.md` güncellemesi (kısa bölümler): komut tablosuna `init`, `harnesses`, `hub pull`, `config`; "Config katmanları" (`~/.wise-skill-hub/config.json` + `<hubRoot>/hub.json`, legacy config'siz davranış); "Çoklu harness" (6 yerleşik + custom); "Şirket onboarding'i" (`npx wise-skill-hub init <hub-url>`, kişisel hub dokunulmaz); "Bilinen sınır (M1)" (setup/scan/web M2'de).

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS (eski 34 + yeni testler). Ek duman: `node wise-skill-hub.js --help` çıktıyı gösterir; `git status` yalnız beklenen dosyaları içerir.

- [ ] **Step 5: Commit**

```
git add wise-skill-hub.js test/cli.test.js README.md
git commit -m "feat: CLI girişi yeniden bağlandı — init/harnesses/hub pull/config + README"
```

---

## Self-Review Notları

- **Spec kapsaması (M1):** G1 (config'e taşıma → T2/T3/T5), G2 skills yönü (6 adapter + custom → T3/T4; agent/MCP M2), G3 git hub + init/hub pull (T6/T7), G5 onboarding (T7), G6 onay/backup/drift/skip-foreign (T4/T7), G7 veri modeli kapısı (config/setupSources alanları T2'de hazır), legacy uyum (T2/T3/T5), bilinen tar kırığı (T1). G4 setup/scan, G8 scan, G9 web → M2/M2.5 planları.
- **Spec'te bilinçli M1 dışı:** `setup` komutları, `scan`, `site`/`serve`, MCP/agent yazımı, tam i18n çevirisi, acceptance onayı dışında gerçek HOME mutation.
- **Tip tutarlılığı:** `Resolved` {config, paths, legacy, warnings}, `HarnessResolved` {id,label,enabled,detected,custom,skillsDir,agentsDir,mcp}, `planSync` aksiyonları + `skip-foreign`, `cmdHubPull` synci `syncImpl(resolved)` ile çağırır, `cmdSync` `resolved` alır; `cmdInit` `collectState(resolved)`/`executePlan` kullanır.
- **Proportion:** Plan spec'in ~2 katı; test kodları sözleşmeyi sabitler, gövdeler imza + kurallarla bırakıldı.
