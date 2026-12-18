# company-skill-hub M2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Setup (tavsiye) katmanını eklemek: hub ve git kaynaklarındaki `setups/<ad>.json` paketlerini listelemek/göstermek/kurmak/yayınlamak (skill + agent + MCP) ve `scan` ile bir projenin teknolojilerine göre setup önermek.

**Architecture:** M1 çekirdeğinin üzerine `src/setups.js` (şema/doğrulama, kaynak önbelleği, katalog, list/publish), `src/agents.js` + `src/mcp.js` (agent Markdown→harness dosyası, MCP tanımı→JSON config merge), `src/setup-install.js` (plan/apply, backup, lockfile, show/install) ve `src/scan.js` (dedektörler + etiket eşleşmesi) eklenir. Ağ yalnız `setup list --refresh` ile; `show/install/scan` yalnız önbellek okur. M1'in tüm davranışı korunur.

**Tech Stack:** Node.js ≥ 18, CommonJS, sıfır npm bağımlılığı, `node:test` + `node:assert`, `child_process.spawnSync` (yalnız git; `src/git.js` üzerinden), gömülü `fs/path/os`.

**Spec:** `docs/specs/2026-12-18-company-skill-hub-design.md` (M2 = setup/tavsiye + scan; M2.5 web kataloğu ve M3 registry ayrı planlar).

## Global Constraints

- Sıfır npm bağımlılığı; yalnız Node gömülü modülleri (`fs`, `path`, `os`, `crypto`, `child_process`, `node:test`, `node:readline`). CommonJS (`require`). Node ≥ 18; Windows + macOS + Linux; yollar `path.join` / `expandHome` ile.
- M1 modülleri ve export'ları korunur: `src/{config,harnesses,sync,updates,transfer,git,init,messages}.js` + `wise-skill-hub.js` (tüm yeni fonksiyonlar her task'ta `wise-skill-hub.js`'ten re-export edilir).
- **Onaysız mutation yok:** `setup install` varsayılanı yalnız önizlemedir; yazma yalnız `--apply` ile. `setup publish` kullanıcının açık komutudur (dosyayı hub'a kopyalar, farklıysa yedeğini alır). `init` onayı (`--yes` veya prompt) defaultSetups kurulumunu da kapsar.
- **Ağ kuralı:** yalnız `setup list --refresh` git clone/pull yapar; `setup list/show/install/publish`, `scan` ağa çıkmaz. Önbellekte olmayan kaynak → uyarı satırı + devam (çökmez).
- **Gizlilik:** `scan` `.env*` dosyalarını okumaz; yalnız dosya adı/manifest sinyalleri.
- **Yedekler:** `resolved.paths.backupDir` (`~/wise-skill-hub-backup-<tarih>/`) altında: hub skill `hub/<name>/`, hub agent `hub/agents/<name>.md`, hub MCP `hub/mcp/<name>.json`, setup dosyası `hub/setups/<name>.json`, harness agent `agents/<harness>/<dosya>`, harness MCP config `mcp/<harness>/<dosya>`.
- **Doğrulama hataları:** yeni doğrulama hataları `code='EINVALID'` Error fırlatır; `main` bunları `ECONFIG` gibi yakalayıp `console.error(e.message)` + çıkış 1 yapar. Mesajlar için `src/messages.js`'e tr/en anahtar eklenir (anahtar eşitliği mevcut testle korunur); testler metne değil davranışa/ids'ye bakar.
- **M1 testleri yeşil kalır** (`npm test` → `node --test`); her task sonunda tüm suite yeşil + commit. Gerçek kullanıcı HOME'unda `init/sync/apply/setup install` ÇALIŞTIRILMAZ; testler tmp HOME kullanır.
- **M2'de kapsam dışı:** `site`/`serve` (M2.5), registry/portal (M3), codex/opencode/copilot MCP yazımı (tabloda `mcp:null` → `harness-mcp-unsupported`), TOML MCP yazıcısı, setup'ın kendi bağımlılıklarını otomatik indirmesi.

### M2 Plan-Fazı Kararları (ruling — spec açık maddeleri)

- **Codex MCP:** TOML yazımı M2'de yok; `harness-mcp-unsupported` olarak raporlanır. **Codex agent:** Markdown→TOML dönüşümü desteklenir (`name`, `description`, `developer_instructions`).
- **opencode/copilot/pi MCP + pi agent:** M1 tablosu gereği desteklenmez, `*-unsupported` satırı.
- **OpenCode agent:** Markdown dosyası olduğu gibi `agentsDir`'e yazılır (claude gibi). claude/opencode/custom(agentsDir) → Markdown; codex → TOML.
- **Item içerik çözümü:** Setup tanımı hub'dan ya da kaynaktan gelir. Bir setup `<sourceDir>`'dan geliyorsa ve `<sourceDir>/<tip>/<ad>` varsa istenen içerik **kaynaktaki** içeriktir (hub'da yoksa `hub-*-copy`, farklıysa `hub-*-overwrite`, aynıysa skip). Kaynakta yoksa hub'daki içerik kullanılır (hub setup'larında zorunlu). İkisinde de yoksa `item-missing`.
- **Setup kaynak item symlink'i:** kaynaktaki öğe symlink ise kopyalanmaz → `item-invalid` (güvenlik).

## Review Focus

Spec'in ima ettiği ama task'ların doğrudan kapsamadığı, kullanıcıyı en çok ısıracak 5 durum (her biri ilgili task'a test olarak eklendi):

1. **Eksik `${VAR}`:** MCP tanımındaki ortam değişkeni yoksa harness config'ine placeholder'lı/yarım sunucu YAZILMAZ; önizlemede `env-missing`, apply'da başarısız — Task 2 + Task 3 testi.
2. **Bozuk harness config JSON'u:** mevcut `~/.claude.json` / `~/.cursor/mcp.json` bozuksa ASLA üzerine yazılmaz; `mcp-config-invalid`, dosya dokunulmaz, exit 1 — Task 2 + Task 3 testi.
3. **Path traversal / symlink'li item:** setup/skill/agent/mcp/kaynak adlarında `../`, `/`, mutlak yol reddedilir (`EINVALID`); kaynak repodaki symlink'li item kopyalanmaz — Task 1 + Task 3 testi.
4. **Idempotentlik + drift:** ikinci `setup install --apply` hiçbir şey yazmaz/yedeklemez; hub'da farklı içerikli skill yedeklenip ezilir ve lock kaydı `sourceType:"setup"` olur — Task 3 testi.
5. **Offline / önbellek:** `setup list --refresh` ağ hatasında çökmez, exit 1 + mevcut önbelleği listeler; önbelleksiz kaynak `setup list`/`show`/`install`/`scan`'de uyarı verir, ağa çıkmaz — Task 1 + Task 4 testi.

---

### Task 1: Setup şeması, kaynak önbelleği, katalog, `setup list` + `setup publish` (`src/setups.js`)

**Files:**
- Create: `src/setups.js`
- Create: `test/setups.test.js`
- Modify: `src/messages.js` (yeni `setup.*` anahtarları en + tr)
- Modify: `wise-skill-hub.js` (yeni export'ları re-export et; main wiring Task 5'te)

**Interfaces:**
- Consumes: `resolveConfig` (src/config.js), `gitClone`, `gitPull` (src/git.js), `loadJsonFile` (src/config.js), `t` (src/messages.js).
- Produces (`src/setups.js`):
  - `isValidName(name) → boolean` — `typeof name === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(name) && !name.includes('..')`.
  - `normalizeTags(tags) → string[]` — dizi değilse/öğe boş string değilse `EINVALID`; her öğe `trim().toLowerCase()`; tekilleştir (sıra korunur).
  - `validateSetup(obj, { expectedName = null } = {}) → setup` — plain object değilse `EINVALID`; `name` `isValidName` değilse veya `expectedName` verilmiş ve eşleşmiyorsa `EINVALID`; `description` verilmişse string (default `''`); `recommendedBy` verilmişse string (default `null`); `tags` default `[]` → `normalizeTags`; `skills`/`agents`/`mcp` opsiyonel string dizisi (default `[]`), her öğe `isValidName` değilse `EINVALID`. Sonuç normalize nesne: `{ name, description, recommendedBy, tags, skills, agents, mcp }`.
  - `readSetupFile(filePath, { expectedName = null } = {}) → setup` — dosya yoksa/JSON bozuksa `EINVALID` (mesajda yol); `validateSetup` uygular (`expectedName` dosya taban adı `.json`'suz).
  - `parseQualifiedName(input) → { source: string|null, name: string }` — `:` yoksa `{source:null, name}`; varsa ilk `:`e göre böl; `source` `'hub'` veya `isValidName`; `name` `isValidName`; değilse `EINVALID`.
  - `sourceCacheDir(paths, sourceName) → path.join(paths.sourcesDir, sourceName)`.
  - `refreshSources({ config, paths, gitImpl } = {}) → { ok: boolean, results: Array<{ name, ok, status, error }> }` — `config.setupSources` sırayla: geçersiz girdi (`name`/`url` yok/geçersiz ad) → `{name, ok:false, status:null, error:'invalid-source'}`; cache dizini yoksa `gitClone(url, dir, { branch: src.branch || null, gitImpl })`, varsa `gitPull(dir, { gitImpl })`; sonuç `{name, ok: r.ok, status: r.status, error: r.ok ? null : (r.stderr || `exit ${r.status}`)}`; `ok = results.every(r => r.ok)`.
  - `loadCatalog({ config, paths } = {}) → { setups: Array<{ setup, source: 'hub'|string, sourceDir: string }>, warnings: Array<{ code, source, name?, detail? }> }`:
    - Hub: `paths.setupsDir` içindeki `*.json` dosyaları (ad sıralı); `readSetupFile(file, { expectedName: basename })`; hata → `{code:'invalid-setup', source:'hub', name: basename, detail: e.message}`; başarılı → `{setup, source:'hub', sourceDir: paths.hubRoot}`; `seen` adlarına eklenir. `setupsDir` yoksa hub boş.
    - Kaynaklar: `config.setupSources` sırayla; geçersiz girdi → `{code:'invalid-source', source: src && src.name || '?'}`; `sourceDir = sourceCacheDir(paths, src.name)`; yoksa → `{code:'source-not-cached', source: src.name}`; varsa `<sourceDir>/setups/*.json` okunur; invalid → `invalid-setup`; ad `seen`'de varsa → `{code:'duplicate-setup', source: src.name, name}` (hub/önceki kaynak kazanır, atlanır); yeni ad → `{setup, source: src.name, sourceDir}`.
    - `warnings` yalnız yukarıdaki kodlarla; `setups` hub önce, sonra kaynak sırası.
  - `findCatalogEntry(setups, input) → entry|null` — `parseQualifiedName`; `source==='hub'` → yalnız `source==='hub'`; `source` verilmiş → yalnız o kaynak; verilmemiş → ilk eşleşen (katalog hub-öncelikli).
  - `cmdSetupList({ resolved = resolveConfig(), refresh = false, source = null, gitImpl, log = console.log } = {}) → number` — `refresh` ise `refreshSources`; her sonuç için başarısız olanlar `log`'lanır; `loadCatalog`; `source` filtresi (`'hub'` veya kaynak adı); her setup satırı: ad, `[source]`, `recommendedBy` (varsa), `tags`, skill/agent/mcp sayıları, description; uyarılar `t(lang, 'setup.warn.'+code, ...)` ile log'lanır; herhangi refresh sonucu başarısızsa return `1`, aksi `0`.
  - `cmdSetupPublish({ file, resolved = resolveConfig(), log = console.log, err = console.error } = {}) → number` — `file` yok/okunamaz → `err` + 1; `readSetupFile(file)` (expectedName yok) hata → `err` + 1; hedef `<paths.setupsDir>/<setup.name>.json`; hedef varsa `readSetupFile(hedef, {expectedName})` ile normalize karşılaştır: aynı (`JSON.stringify` eşit) → log "already identical", return 0; farklı → eski dosya `<paths.backupDir>/hub/setups/<name>.json`'a kopyalanır, sonra yeni yazılır; hedef yoksa yazılır (mkdir recursive). Yazım `JSON.stringify(setup, null, 2) + '\n'`. Log'da git ipucu (`git -C <hubRoot> add setups/<name>.json`). Return 0.

- [ ] **Step 1: Başarısız testleri yaz — `test/setups.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  isValidName, normalizeTags, validateSetup, readSetupFile, parseQualifiedName,
  sourceCacheDir, refreshSources, loadCatalog, findCatalogEntry,
  cmdSetupList, cmdSetupPublish, resolveConfig,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-setups-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkSetup(name, over = {}) {
  return { name, description: `${name} setup`, recommendedBy: 'ali', tags: ['Postgres', ' SQL '], skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'], ...over };
}
function resolvedWith(home, cfg, hubFiles = {}) {
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, ...cfg });
  const r = resolveConfig({ homeDir: home });
  for (const [rel, content] of Object.entries(hubFiles)) writeJson(path.join(r.paths.hubRoot, rel), content);
  return r;
}

test('isValidName / normalizeTags: geçerli adlar, normalize + tekilleştirme, hatalar', () => {
  assert.equal(isValidName('postgres'), true);
  assert.equal(isValidName('pg-skill_v2.1'), true);
  assert.equal(isValidName('../evil'), false);
  assert.equal(isValidName('a/b'), false);
  assert.equal(isValidName('a..b'), false);
  assert.equal(isValidName(''), false);
  assert.deepEqual(normalizeTags([' React ', 'react', 'NextJS']), ['react', 'nextjs']);
  assert.throws(() => normalizeTags('react'), (e) => e.code === 'EINVALID');
  assert.throws(() => normalizeTags(['ok', '']), (e) => e.code === 'EINVALID');
});

test('validateSetup: varsayılanlar, normalizasyon ve EINVALID yolları', () => {
  const min = validateSetup({ name: 'mini' });
  assert.deepEqual(min, { name: 'mini', description: '', recommendedBy: null, tags: [], skills: [], agents: [], mcp: [] });
  const v = validateSetup(mkSetup('frontend', { expectedName: 'frontend' }));
  assert.deepEqual(v.tags, ['postgres', 'sql']);
  for (const bad of [
    { name: '../evil' }, { name: 'ok', skills: 'x' }, { name: 'ok', skills: ['a/b'] },
    { name: 'ok', tags: [''] }, { name: 'ok', mcp: ['../x'] }, { name: 'ok', description: 5 },
  ]) {
    assert.throws(() => validateSetup(bad), (e) => e.code === 'EINVALID', JSON.stringify(bad));
  }
  assert.throws(() => validateSetup({ name: 'a' }, { expectedName: 'b' }), (e) => e.code === 'EINVALID');
  const dir = tmpdir(); const good = path.join(dir, 'frontend.json'); writeJson(good, mkSetup('frontend'));
  assert.equal(readSetupFile(good).name, 'frontend');
  const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  assert.throws(() => readSetupFile(bad), (e) => e.code === 'EINVALID');
  assert.throws(() => readSetupFile(path.join(dir, 'yok.json')), (e) => e.code === 'EINVALID');
});

test('parseQualifiedName: source:setup ve hatalı biçimler', () => {
  assert.deepEqual(parseQualifiedName('postgres'), { source: null, name: 'postgres' });
  assert.deepEqual(parseQualifiedName('public:postgres'), { source: 'public', name: 'postgres' });
  assert.deepEqual(parseQualifiedName('hub:postgres'), { source: 'hub', name: 'postgres' });
  assert.throws(() => parseQualifiedName('../x'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseQualifiedName('public:../x'), (e) => e.code === 'EINVALID');
});

test('refreshSources: clone/pull + hata satırları; sourceCacheDir', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [
    { name: 'public', url: 'https://x/public.git', branch: 'main' },
    { name: 'bad', url: 'https://x/bad.git' },
  ] });
  assert.equal(sourceCacheDir(r.paths, 'public'), path.join(r.paths.sourcesDir, 'public'));
  const pd = sourceCacheDir(r.paths, 'public'); mkdirp(pd);
  const calls = [];
  const fakeGit = (args) => {
    calls.push(args);
    if (args.includes('bad')) return { status: 1, stdout: '', stderr: 'fatal: repo yok' };
    return { status: 0, stdout: '', stderr: '' };
  };
  const res = refreshSources({ config: r.config, paths: r.paths, gitImpl: fakeGit });
  assert.equal(res.ok, false);
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].name, 'public'); assert.equal(res.results[0].ok, true);
  assert.ok(calls.some(a => a[0] === '-C')); // public cache vardı → pull
  assert.ok(calls.some(a => a[0] === 'clone' && a.includes('https://x/bad.git')));
  assert.equal(res.results[1].ok, false);
  assert.match(res.results[1].error, /repo yok/);
});
function mkdirp(d) { fs.mkdirSync(d, { recursive: true }); }

test('loadCatalog: hub öncelikli, kaynaklar sıralı, uyarı kodları', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company }, setupSources: [
    { name: 'public', url: 'https://x/public.git' }, { name: 'missing', url: 'https://x/missing.git' },
  ] });
  const r = resolveConfig({ homeDir: home });
  writeJson(path.join(company, 'setups', 'frontend.json'), mkSetup('frontend'));
  fs.writeFileSync(path.join(company, 'setups', 'bozuk.json'), '{ bozuk');
  const pub = sourceCacheDir(r.paths, 'public');
  writeJson(path.join(pub, 'setups', 'frontend.json'), mkSetup('frontend', { description: 'kaynak kopyasi' }));
  writeJson(path.join(pub, 'setups', 'postgres.json'), mkSetup('postgres'));
  const { setups, warnings } = loadCatalog({ config: r.config, paths: r.paths });
  assert.deepEqual(setups.map(s => `${s.source}:${s.setup.name}`), ['hub:frontend', 'public:postgres']);
  assert.ok(warnings.some(w => w.code === 'invalid-setup' && w.name === 'bozuk.json'));
  assert.ok(warnings.some(w => w.code === 'duplicate-setup' && w.source === 'public' && w.name === 'frontend'));
  assert.ok(warnings.some(w => w.code === 'source-not-cached' && w.source === 'missing'));
  assert.equal(findCatalogEntry(setups, 'postgres').source, 'public');
  assert.equal(findCatalogEntry(setups, 'public:postgres').source, 'public');
  assert.equal(findCatalogEntry(setups, 'public:frontend'), null);
  assert.equal(findCatalogEntry(setups, 'hub:frontend').source, 'hub');
});

test('cmdSetupList: filtre + refresh hata kodu; kaynak ağa çıkmadan listelenir', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] },
    { 'setups/frontend.json': mkSetup('frontend') });
  const out = [];
  assert.equal(cmdSetupList({ resolved: r, log: (...a) => out.push(a.join(' ')) }), 0);
  const text = out.join('\n');
  assert.ok(text.includes('frontend') && text.includes('hub'));
  assert.ok(text.includes('public'), 'önbelleksiz kaynak uyarısı görünmeli');
  const r2 = resolvedWith(tmpdir(), { hub: { root: path.join(home, 'company') }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const out2 = [];
  const code = cmdSetupList({ resolved: r2, refresh: true, gitImpl: () => ({ status: 1, stderr: 'offline' }), log: (...a) => out2.push(a.join(' ')) });
  assert.equal(code, 1);
  assert.ok(out2.join('\n').includes('frontend'), 'refresh hatasına rağmen önbellek listelendi');
});

test('cmdSetupPublish: doğrular, kopyalar; farklıysa yedekler; aynıysa dokunmaz', () => {
  const home = tmpdir();
  const r = resolvedWith(home, { hub: { root: path.join(home, 'company') } });
  const srcDir = tmpdir();
  const file = path.join(srcDir, 'pg.json'); writeJson(file, mkSetup('postgres'));
  const logs = [];
  assert.equal(cmdSetupPublish({ file, resolved: r, log: (...a) => logs.push(a.join(' ')) }), 0);
  const target = path.join(r.paths.setupsDir, 'postgres.json');
  assert.ok(fs.existsSync(target));
  assert.ok(logs.join('\n').includes('git'), 'git ipucu loglandı');
  // ikinci publish aynı içerik → yedek yok
  assert.equal(cmdSetupPublish({ file, resolved: r, log: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(r.paths.backupDir, 'hub', 'setups', 'postgres.json')));
  // farklı içerik → yedek + üzerine yaz
  const file2 = path.join(srcDir, 'pg2.json'); writeJson(file2, mkSetup('postgres', { description: 'yeni' }));
  assert.equal(cmdSetupPublish({ file: file2, resolved: r, log: () => {} }), 0);
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).description, 'yeni');
  assert.ok(fs.existsSync(path.join(r.paths.backupDir, 'hub', 'setups', 'postgres.json')));
  // geçersiz dosya → 1, yazma yok
  const bad = path.join(srcDir, 'bad.json'); writeJson(bad, { name: '../evil' });
  assert.equal(cmdSetupPublish({ file: bad, resolved: r, log: () => {}, err: () => {} }), 1);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/setups.test.js` → `isValidName is not a function` / FAIL.

- [ ] **Step 3: `src/setups.js` yaz; `src/messages.js`'e `setup.*` anahtarlarını (en+tr) ekle; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. `wise-skill-hub.js` export'una ekle: `isValidName, normalizeTags, validateSetup, readSetupFile, parseQualifiedName, sourceCacheDir, refreshSources, loadCatalog, findCatalogEntry, cmdSetupList, cmdSetupPublish`.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → M1 testleri + test/setups.test.js (6 test) PASS.

- [ ] **Step 5: Commit**

```
git add src/setups.js test/setups.test.js src/messages.js wise-skill-hub.js
git commit -m "feat: setup şeması, kaynak kataloğu, setup list + publish"
```

---

### Task 2: Agent + MCP primitifleri (`src/agents.js`, `src/mcp.js`)

**Files:**
- Create: `src/agents.js`
- Create: `src/mcp.js`
- Create: `test/agents.test.js`
- Create: `test/mcp.test.js`
- Modify: `wise-skill-hub.js` (re-export)

**Interfaces:**
- Consumes: `isValidName` (src/setups.js), `loadJsonFile` (src/config.js).
- Produces `src/agents.js`:
  - `parseAgentMarkdown(text) → { name, description, body }` — metin `---` satırıyla başlamalı, ikinci `---`'a kadar frontmatter; satırlar `key: value` (ilk `:`e göre; değer trim; baştaki/sondaki eşleşen `"`/`'` çıkarılır); `name` ve `description` boş olamaz; gövde ikinci `---` sonrası (baştaki tek newline kırpılır, sondaki boşluklar trim). Eksik/bozuksa `EINVALID`.
  - `validateAgentFile(text, { expectedName = null } = {}) → parsed` — `parseAgentMarkdown` + `isValidName(parsed.name)` + `expectedName` eşleşmesi; değilse `EINVALID`.
  - `normalizeNewlines(s) → s.replace(/\r\n/g, '\n')`; `sameText(a, b) → boolean` (normalize edilmiş eşitlik).
  - `renderCodexAgent({ name, description, body }) → string` — tam format:
    ```
    name = <JSON.stringify(name)>
    description = <JSON.stringify(description)>
    developer_instructions = """
    <escaped body>
    """
    ```
    `escaped body`: normalize LF; `\` → `\\`; `"""` → `\"\"\"`; body sanitize edilmiş (parse çıktısı) kullanılır; çıktı sonu `\n"""\n` (trailing newline dahil). `name`/`description` JSON string TOML basic string olarak geçerli (JSON escape'leri TOML ile uyumlu kabul edilir; `\"` ve `\\` test edilir).
  - `agentFileForHarness(harness, name, { text, parsed }) → { fileName, content } | null` — `harness.agentsDir` yoksa null; `harness.id === 'codex'` → `{ fileName: `${name}.toml`, content: renderCodexAgent(parsed) }`; diğer → `{ fileName: `${name}.md`, content: text }`.
- Produces `src/mcp.js`:
  - `SERVER_FIELDS = ['command','args','env','url','type','headers']`.
  - `stripMcpDef(def) → { server }` — plain object değilse `EINVALID`; yalnız `SERVER_FIELDS` içindeki alanlar kopyalanır (metadata: `description`, `sourceUrl`, `tags` vb. atılır); `command` non-empty string ya da `url` non-empty string zorunlu; `args` varsa string dizisi; `env`/`headers` varsa plain object; değilse `EINVALID`.
  - `expandMcpEnv(server, env = process.env) → { server, missing: string[] }` — server'ın string değerlerinde (`command`, `args` öğeleri, `env` değerleri, `url`, `headers` değerleri) `${VAR}` kalıplarını `env[VAR]` ile değiştirir (`[A-Za-z_][A-Za-z0-9_]*`); tanımsızsa placeholder olduğu gibi kalır ve `VAR` benzersiz olarak `missing`'e eklenir; girdi mutate edilmez (deep clone).
  - `mergeMcpServer(existingConfig, keyPath, serverName, server) → { status: 'added'|'identical'|'changed', config }` — girdi mutate edilmez (deep clone; `existingConfig` null/undefined → `{}`); `keyPath` (string dizisi, ör. `['mcpServers']`) boyunca nesneler oluşturulur; ara düğüm plain object değilse `EINVALID`; hedef anahtar yoksa `added`, derin eşit (`JSON.stringify`) ise `identical` (config yine klon), farklıysa `changed` + yeni değer atanır.
  - `readMcpConfig(file) → { ok, exists, value, error }` — `loadJsonFile`; dosya yoksa `{ok:true, exists:false, value:null, error:null}`; bozuk JSON veya değer plain object değilse `{ok:false, exists:true, value:null, error: <mesaj>}`; geçerliyse `{ok:true, exists:true, value, error:null}`.

- [ ] **Step 1: Başarısız testleri yaz — `test/agents.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const {
  parseAgentMarkdown, validateAgentFile, renderCodexAgent, agentFileForHarness, sameText,
} = require('../wise-skill-hub.js');

const SAMPLE = `---
name: code-reviewer
description: Reviews pull requests
model: opus
---

# Reviewer

Check \\ and """ quotes.
`;

test('parseAgentMarkdown: frontmatter + body; eksik alan EINVALID', () => {
  const p = parseAgentMarkdown(SAMPLE);
  assert.equal(p.name, 'code-reviewer');
  assert.equal(p.description, 'Reviews pull requests');
  assert.ok(p.body.startsWith('# Reviewer'));
  assert.throws(() => parseAgentMarkdown('no frontmatter'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseAgentMarkdown('---\nname: x\n---\nbody'), (e) => e.code === 'EINVALID');
  assert.throws(() => validateAgentFile(SAMPLE, { expectedName: 'baska' }), (e) => e.code === 'EINVALID');
  assert.equal(validateAgentFile(SAMPLE, { expectedName: 'code-reviewer' }).name, 'code-reviewer');
});

test('renderCodexAgent: TOML kaçışları + deterministik çıktı; sameText CRLF normalize', () => {
  const parsed = parseAgentMarkdown(SAMPLE);
  const toml = renderCodexAgent(parsed);
  assert.ok(toml.startsWith('name = "code-reviewer"\ndescription = "Reviews pull requests"\ndeveloper_instructions = """\n'));
  assert.ok(toml.includes('Check \\\\ and \\"\\"\\" quotes.'));
  assert.ok(toml.endsWith('\n"""\n'));
  assert.equal(sameText('a\r\nb', 'a\nb'), true);
  assert.equal(sameText('a', 'b'), false);
});

test('agentFileForHarness: markdown vs codex toml, agentsDir yoksa null', () => {
  const parsed = parseAgentMarkdown(SAMPLE);
  const claude = agentFileForHarness({ id: 'claude', agentsDir: '/x' }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.equal(claude.fileName, 'code-reviewer.md');
  assert.equal(claude.content, SAMPLE);
  const codex = agentFileForHarness({ id: 'codex', agentsDir: '/y' }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.equal(codex.fileName, 'code-reviewer.toml');
  assert.ok(codex.content.includes('developer_instructions'));
  const pi = agentFileForHarness({ id: 'pi', agentsDir: null }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.equal(pi, null);
});
```

- [ ] **Step 2: Başarısız testleri yaz — `test/mcp.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { stripMcpDef, expandMcpEnv, mergeMcpServer, readMcpConfig } = require('../wise-skill-hub.js');

test('stripMcpDef: yalnız server alanları; metadata atılır; geçersiz EINVALID', () => {
  const { server } = stripMcpDef({
    command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' },
    description: 'meta', sourceUrl: 'https://x', tags: ['postgres'],
  });
  assert.deepEqual(server, { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' } });
  assert.deepEqual(stripMcpDef({ url: 'https://mcp.example', type: 'http', headers: { Authorization: 'Bearer ${TOKEN}' } }).server,
    { url: 'https://mcp.example', type: 'http', headers: { Authorization: 'Bearer ${TOKEN}' } });
  assert.throws(() => stripMcpDef({ description: 'only meta' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef({ command: 'x', args: 'not-array' }), (e) => e.code === 'EINVALID');
  assert.throws(() => stripMcpDef(null), (e) => e.code === 'EINVALID');
});

test('expandMcpEnv: ${VAR} genişletir, eksikleri benzersiz toplar, girdiyi değiştirmez', () => {
  const input = { command: 'npx', args: ['-y', '${PKG}', '${MISSING}'], env: { URL: '${URL}', X: '${MISSING}' }, url: 'https://${HOST}/mcp' };
  const snapshot = JSON.stringify(input);
  const { server, missing } = expandMcpEnv(input, { PKG: 'pgbot', URL: 'postgres://db', HOST: 'h' });
  assert.equal(server.args[1], '${MISSING}');
  assert.equal(server.args[0], 'pgbot');
  assert.equal(server.env.URL, 'postgres://db');
  assert.equal(server.url, 'https://h/mcp');
  assert.deepEqual(missing, ['MISSING']);
  assert.equal(JSON.stringify(input), snapshot, 'girdi mutate edilmedi');
});

test('mergeMcpServer: added/identical/changed + diğer anahtarlar korunur; derin keyPath; hata', () => {
  const base = { theme: 'dark', mcpServers: { existing: { command: 'x' } } };
  const r1 = mergeMcpServer(base, ['mcpServers'], 'pg', { command: 'npx' });
  assert.equal(r1.status, 'added');
  assert.equal(r1.config.mcpServers.pg.command, 'npx');
  assert.ok(r1.config.mcpServers.existing && r1.config.theme === 'dark');
  assert.equal(base.mcpServers.pg, undefined, 'girdi mutate edilmedi');
  const r2 = mergeMcpServer(r1.config, ['mcpServers'], 'pg', { command: 'npx' });
  assert.equal(r2.status, 'identical');
  const r3 = mergeMcpServer(r1.config, ['mcpServers'], 'pg', { command: 'other' });
  assert.equal(r3.status, 'changed'); assert.equal(r3.config.mcpServers.pg.command, 'other');
  const r4 = mergeMcpServer({}, ['a', 'b'], 'srv', { url: 'u' });
  assert.equal(r4.config.a.b.srv.url, 'u');
  assert.throws(() => mergeMcpServer({ a: 'str' }, ['a', 'b'], 's', { url: 'u' }), (e) => e.code === 'EINVALID');
});

test('readMcpConfig: yok/geçerli/bozuk JSON/nesne değil', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcp-'));
  const missing = readMcpConfig(path.join(dir, 'yok.json'));
  assert.equal(missing.ok, true); assert.equal(missing.exists, false);
  const good = path.join(dir, 'mcp.json'); fs.writeFileSync(good, JSON.stringify({ mcpServers: {} }));
  const g = readMcpConfig(good); assert.equal(g.ok, true); assert.deepEqual(g.value, { mcpServers: {} });
  const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, '{ bozuk');
  assert.equal(readMcpConfig(bad).ok, false);
  const arr = path.join(dir, 'arr.json'); fs.writeFileSync(arr, '[]');
  assert.equal(readMcpConfig(arr).ok, false);
});
```

- [ ] **Step 3: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/agents.test.js test/mcp.test.js` → `parseAgentMarkdown is not a function` / FAIL.

- [ ] **Step 4: `src/agents.js` ve `src/mcp.js` yaz; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `parseAgentMarkdown, validateAgentFile, normalizeNewlines, sameText, renderCodexAgent, agentFileForHarness, SERVER_FIELDS, stripMcpDef, expandMcpEnv, mergeMcpServer, readMcpConfig`.

- [ ] **Step 5: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS.

- [ ] **Step 6: Commit**

```
git add src/agents.js src/mcp.js test/agents.test.js test/mcp.test.js wise-skill-hub.js
git commit -m "feat: agent (md/toML) ve MCP (tanım/merge) primitifleri"
```

---

### Task 3: Setup install plan/apply + `setup show` + `setup install` (`src/setup-install.js`)

**Files:**
- Create: `src/setup-install.js`
- Create: `test/setup-install.test.js`
- Modify: `src/messages.js` (yeni `setup.*` anahtarları en+tr)
- Modify: `wise-skill-hub.js` (re-export)

**Interfaces:**
- Consumes: `resolveConfig` (config.js), `resolveHarnesses` (harnesses.js), `scanDir`, `dirHash`, `readLock`, `cmdSync` (sync.js), `loadCatalog`, `findCatalogEntry`, `sourceCacheDir` (setups.js), `validateAgentFile`, `agentFileForHarness`, `sameText` (agents.js), `stripMcpDef`, `expandMcpEnv`, `mergeMcpServer`, `readMcpConfig` (mcp.js), `t` (messages.js).
- Produces:
  - `loadSetupPlan({ input, resolved = resolveConfig(), env = process.env } = {}) → { ok: true, plan } | { ok: false, error: string }` — `loadCatalog`; `findCatalogEntry`; yoksa `{ok:false, error:'not-found'}`; varsa `buildInstallPlan({ entry, resolved, env })` sonucu `{ok:true, plan}`.
  - `buildInstallPlan({ entry, resolved, env = process.env }) → plan` — `plan = { setupName: entry.setup.name, source: entry.source, actions: Action[] }`; harness listesi `resolveHarnesses({ config: resolved.config, paths: resolved.paths, homeDir: resolved.paths.home, legacy: resolved.legacy })` (yalnız `enabled` olanlar harness aksiyonlarına girer).
    - **Skill aksiyonları** (her `entry.setup.skills` adı; `hubSkillDir = path.join(resolved.paths.skillsDir, name)`, `sourceSkillDir = path.join(entry.sourceDir, 'skills', name)`):
      - `desiredFromSource = entry.source !== 'hub' && dirExists(sourceSkillDir)`; kaynak item symlink ise (`lstatSync(sourceSkillDir).isSymbolicLink()`) → `{kind:'item-invalid', type:'skill', name, message:'symlink'}`.
      - `config.protected.includes(name)` → `{kind:'hub-skill-skip-protected', name}` (hiçbir şey yazılmaz).
      - hub hedefi symlink ise → `{kind:'hub-skill-skip-link', name}`.
      - hub hedefi yoksa: `desiredFromSource` → `{kind:'hub-skill-copy', name, fromDir:sourceSkillDir, toDir:hubSkillDir}`; değilse → `{kind:'item-missing', type:'skill', name}`.
      - hub hedefi varsa: `desiredFromSource` değilse → `{kind:'hub-skill-skip-identical', name}`; kaynak varsa `dirHash` eşit → `hub-skill-skip-identical`, farklı → `{kind:'hub-skill-overwrite', name, fromDir:sourceSkillDir, toDir:hubSkillDir}`.
    - **Agent aksiyonları** (her `entry.setup.agents` adı; `sourceAgentFile = <sourceDir>/agents/<name>.md`, `hubAgentFile = <paths.agentsDir>/<name>.md`):
      - Kaynak dosya (entry.source !== 'hub' ve varsa; symlink ise `item-invalid`) ya da hub dosyası seçilir; ikisi de yoksa `{kind:'item-missing', type:'agent', name}`; seçilen dosya okunur + `validateAgentFile(text, {expectedName:name})` (hata → `{kind:'item-invalid', type:'agent', name, message}`).
      - Hub tanımı: hedef yoksa `{kind:'hub-agent-copy', name, fromFile, toFile: hubAgentFile}`; varsa `sameText` → `{kind:'hub-agent-skip-identical', name}`; farklı → `{kind:'hub-agent-overwrite', name, fromFile, toFile: hubAgentFile}`.
      - Harness'lar (enabled): `h.agentsDir` null → `{kind:'harness-agent-unsupported', harness:h.id, name}`; değilse `af = agentFileForHarness(h, name, {text, parsed})`, `file = path.join(h.agentsDir, af.fileName)`; dosya yoksa `{kind:'harness-agent-write', harness:h.id, name, file, content:af.content}`; varsa `sameText(existing, af.content)` → `{kind:'harness-agent-identical', harness:h.id, name, file}`; farklı → `{kind:'harness-agent-overwrite', harness:h.id, name, file, content:af.content}`.
    - **MCP aksiyonları** (her `entry.setup.mcp` adı; `sourceMcpFile = <sourceDir>/mcp/<name>.json`, `hubMcpFile = <paths.mcpDir>/<name>.json`):
      - Kaynak ya da hub dosyası seçilir (symlink item → `item-invalid`); yoksa `item-missing`; `JSON.parse` + `stripMcpDef` (hata → `item-invalid`).
      - Hub tanımı: hedef yoksa `{kind:'hub-mcp-copy', name, fromFile, toFile: hubMcpFile}`; varsa parse edilip `stripMcpDef` sonuçları `JSON.stringify` eşitse `{kind:'hub-mcp-skip-identical', name}`, farklı → `{kind:'hub-mcp-overwrite', name, fromFile, toFile: hubMcpFile}` (hub hedefi bozuksa `item-invalid` yerine overwrite kabul — dosya yine yedeklenir).
      - Harness'lar (enabled): `!h.mcp || h.mcp.format !== 'json'` → `{kind:'harness-mcp-unsupported', harness:h.id, name}`; değilse `ex = expandMcpEnv(server, env)`; `ex.missing.length` → `{kind:'env-missing', harness:h.id, name, vars: ex.missing}`; `cfg = readMcpConfig(h.mcp.configPath)`; `!cfg.ok` → `{kind:'mcp-config-invalid', harness:h.id, name, file:h.mcp.configPath, error:cfg.error}`; `m = mergeMcpServer(cfg.value || {}, h.mcp.keyPath, name, ex.server)` (EINVALID → `mcp-config-invalid`); `identical` → `harness-mcp-identical`; `added`/`changed` → `{kind: added?'harness-mcp-add':'harness-mcp-update', harness:h.id, name, file:h.mcp.configPath, config:m.config}`.
  - `FAILURE_KINDS = new Set(['item-missing','item-invalid','env-missing','mcp-config-invalid'])` (export).
  - `applyInstallPlan(plan, { resolved, now = new Date(), log = () => {} } = {}) → { done: Action[], failed: Action[] }` — `backupRoot = resolved.paths.backupDir`; aksiyonları sırayla işler:
    - `hub-skill-copy`: `fs.mkdirSync(path.dirname(toDir), {recursive:true}); fs.cpSync(fromDir, toDir, {recursive:true})`.
    - `hub-skill-overwrite`: eski `toDir` → `backupRoot/hub/<name>/` (`cpSync recursive`), `rmSync(toDir,{recursive:true,force:true})`, `cpSync(fromDir,toDir,{recursive:true})`.
    - `hub-agent-copy`/`hub-mcp-copy`: `mkdir` parent; `fs.copyFileSync(fromFile, toFile)`.
    - `hub-agent-overwrite`: eski `toFile` → `backupRoot/hub/agents/<name>.md`; `copyFileSync(fromFile,toFile)`.
    - `hub-mcp-overwrite`: eski `toFile` → `backupRoot/hub/mcp/<name>.json`; `copyFileSync(fromFile,toFile)`.
    - `harness-agent-write`: `mkdir` parent; `writeFileSync(file, content, 'utf8')`.
    - `harness-agent-overwrite`: eski `file` → `backupRoot/agents/<harness>/<basename(file)>`; sonra yaz.
    - `harness-mcp-add`: `mkdir` parent; `writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8')`.
    - `harness-mcp-update`: eski config varsa → `backupRoot/mcp/<harness>/<basename(file)>`; sonra yaz.
    - `FAILURE_KINDS` → `failed`'a eklenir (log `✗ kind ...`); skip/info/`*-identical`/`*-unsupported` kinds (`skip`/`identical`/`unsupported` içerenler) yalnız `done`/`failed` dışında bırakılır; mutasyon aksiyonları başarıyla uygulanırsa `done`'a eklenir (log `✓ kind ...`), fs hatası → `failed`.
    - Lockfile: `done` içinde en az bir `hub-skill-copy`/`hub-skill-overwrite` varsa `lock = readLock(resolved.paths.lockFile)`; `lock.skills = lock.skills || {}`; her biri için `lock.skills[name] = { source: 'setup:' + plan.setupName, sourceType: 'setup', installedAt: now.toISOString() }`; `mkdir` parent + `writeFileSync(resolved.paths.lockFile, JSON.stringify(lock, null, 2) + '\n')`.
    - Dönüş `{ done, failed }`.
  - `cmdSetupShow({ name, resolved = resolveConfig(), env = process.env, log = console.log, err = console.error } = {}) → number` — `loadSetupPlan`; `!ok` → `err(t(lang,'setup.notFound',{name}))` + 1; found → setup bilgileri (ad, açıklama, recommendedBy, tags, source, kaynak `sourceUrl`/item sayıları) + her action satırı (`kind [harness] name`) log'lanır; return 0.
  - `cmdSetupInstall({ name, apply = false, resolved = resolveConfig(), env = process.env, log = console.log, err = console.error, syncImpl } = {}) → number` — `loadSetupPlan`; `!ok` → err + 1; plan log'lanır (preview satırları, failure satırları `✗`); `!apply` → `log(t(lang,'setup.previewHint',{name}))`, return 0 (hiçbir yazma yok); `apply` → `res = applyInstallPlan(plan, { resolved, log })`; `syncCode = syncImpl ? syncImpl(resolved) : cmdSync({ resolved, log })`; return `(res.failed.length || syncCode) ? 1 : 0`.

- [ ] **Step 1: Başarısız testleri yaz — `test/setup-install.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  buildInstallPlan, applyInstallPlan, loadSetupPlan, cmdSetupShow, cmdSetupInstall,
  resolveConfig, resolveHarnesses, scanDir,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-install-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkSkill(dir, name, content) { const d = path.join(dir, 'skills', name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
const AGENT_MD = '---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review code.\n';
const MCP_DEF = { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], env: { DATABASE_URL: '${DATABASE_URL}' }, description: 'pgbot MCP', sourceUrl: 'https://github.com/pgrundev/pgbot' };

function makeHome({ dirs = ['.claude', '.cursor', '.codex', '.pi/agent'], setupSources = [] } = {}) {
  const home = tmpdir();
  for (const d of dirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  return home;
}
function withConfig(home, cfg) {
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, ...cfg });
  return resolveConfig({ homeDir: home });
}
function hubFixture(home, { hubSetup = true, protectedNames = [] } = {}) {
  const company = path.join(home, 'company');
  mkSkill(company, 'pgskill', 'PG-SKILL');
  fs.mkdirSync(path.join(company, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(company, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(company, 'mcp', 'pgbot.json'), MCP_DEF);
  if (hubSetup) writeJson(path.join(company, 'setups', 'postgres.json'), {
    name: 'postgres', description: 'PG setup', recommendedBy: 'ali', tags: ['postgres', 'sql'],
    skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  return withConfig(home, { hub: { root: company }, ...(protectedNames.length ? { protected: protectedNames } : {}) });
}

test('hub setup plan: hub item skip, harness agent/mcp yazımı, unsupported satırları', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const res = loadSetupPlan({ input: 'postgres', resolved: r, env: { DATABASE_URL: 'postgres://x' } });
  assert.equal(res.ok, true);
  const kinds = res.plan.actions.map(a => a.kind);
  assert.ok(kinds.includes('hub-skill-skip-identical'));
  assert.ok(kinds.includes('hub-agent-skip-identical'));
  assert.ok(kinds.includes('hub-mcp-skip-identical'));
  const claudeAgent = res.plan.actions.find(a => a.kind === 'harness-agent-write' && a.harness === 'claude');
  assert.ok(claudeAgent && claudeAgent.file === path.join(home, '.claude', 'agents', 'reviewer.md'));
  const codexAgent = res.plan.actions.find(a => a.kind === 'harness-agent-write' && a.harness === 'codex');
  assert.ok(codexAgent && codexAgent.file === path.join(home, '.codex', 'agents', 'reviewer.toml'));
  assert.ok(codexAgent.content.includes('developer_instructions'));
  const claudeMcp = res.plan.actions.find(a => a.kind === 'harness-mcp-add' && a.harness === 'claude');
  assert.ok(claudeMcp && claudeMcp.file === path.join(home, '.claude.json'));
  assert.equal(JSON.stringify(claudeMcp.config.mcpServers.pgbot.env), JSON.stringify({ DATABASE_URL: 'postgres://x' }));
  assert.ok(!claudeMcp.config.mcpServers.pgbot.description, 'metadata harness configine yazılmadı');
  assert.ok(res.plan.actions.some(a => a.kind === 'harness-agent-unsupported' && a.harness === 'pi'));
  assert.ok(res.plan.actions.some(a => a.kind === 'harness-mcp-unsupported' && a.harness === 'pi'));
  assert.ok(res.plan.actions.some(a => a.kind === 'harness-mcp-add' && a.harness === 'cursor'));
});

test('hub setup apply: agent + mcp yazılır, lock değişmez; ikinci install idempotent (Review Focus 4)', () => {
  const home = makeHome();
  const r = hubFixture(home);
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const res = applyInstallPlan(plan, { resolved: r, now: new Date('2026-12-18T00:00:00Z') });
  assert.equal(res.failed.length, 0);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'agents', 'reviewer.md'), 'utf8'), AGENT_MD);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'reviewer.toml')), 'codex agent TOML yazıldı');
  const claudeCfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.equal(claudeCfg.mcpServers.pgbot.command, 'npx');
  const cursorCfg = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(cursorCfg.mcpServers.pgbot);
  assert.ok(!fs.existsSync(path.join(r.paths.lockFile)), 'hub skill dokunulmadı → lock yok');
  const plan2 = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  const mut = plan2.actions.filter(a => ['harness-agent-write','harness-agent-overwrite','harness-mcp-add','harness-mcp-update','hub-skill-copy','hub-skill-overwrite'].includes(a.kind));
  assert.deepEqual(mut, [], 'ikinci plan mutasyon içermez');
});

test('source setup: itemlar hub\'a kopyalanır, lock sourceType setup, sync linkler, ikinci apply mutasyonsuz', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'expo-skill', 'EXPO');
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(src, 'agents', 'reviewer.md'), AGENT_MD);
  writeJson(path.join(src, 'mcp', 'pgbot.json'), MCP_DEF);
  writeJson(path.join(src, 'setups', 'expo.json'), {
    name: 'expo', description: 'Expo setup', recommendedBy: 'ayse', tags: ['expo'],
    skills: ['expo-skill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  const r = resolveConfig({ homeDir: home });
  const env = { DATABASE_URL: 'postgres://x' };
  const res = loadSetupPlan({ input: 'public:expo', resolved: r, env });
  assert.equal(res.ok, true);
  const kinds = res.plan.actions.map(a => a.kind);
  assert.ok(kinds.includes('hub-skill-copy'));
  assert.ok(kinds.includes('hub-agent-copy'));
  assert.ok(kinds.includes('hub-mcp-copy'));
  const logs = [];
  const code = cmdSetupInstall({ name: 'public:expo', apply: true, resolved: r, env, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(company, 'skills', 'expo-skill', 'SKILL.md'), 'utf8'), 'EXPO');
  assert.ok(fs.existsSync(path.join(company, 'agents', 'reviewer.md')));
  assert.ok(fs.existsSync(path.join(company, 'mcp', 'pgbot.json')));
  const lock = JSON.parse(fs.readFileSync(r.paths.lockFile, 'utf8'));
  assert.equal(lock.skills['expo-skill'].sourceType, 'setup');
  assert.equal(lock.skills['expo-skill'].source, 'setup:expo');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'expo-skill', 'SKILL.md'), 'utf8'), 'EXPO', 'apply sonunda sync linki kuruldu');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')));
  // ikinci apply: mutasyon yok
  const plan2 = loadSetupPlan({ input: 'public:expo', resolved: r, env }).plan;
  const mutKinds = plan2.actions.map(a => a.kind).filter(k => ['hub-skill-copy','hub-skill-overwrite','hub-agent-copy','hub-agent-overwrite','hub-mcp-copy','hub-mcp-overwrite'].includes(k));
  assert.deepEqual(mutKinds, []);
});

test('eksik env değişkeni: env-missing, apply mcp configini yazmaz, exit 1 (Review Focus 1)', () => {
  const home = makeHome({ dirs: ['.claude', '.cursor'] });
  const r = hubFixture(home);
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env: {} }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'env-missing' && a.name === 'pgbot' && a.vars.includes('DATABASE_URL')));
  assert.ok(!plan.actions.some(a => (a.kind === 'harness-mcp-add' || a.kind === 'harness-mcp-update')));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.ok(applied.failed.some(a => a.kind === 'env-missing'));
  assert.ok(!fs.existsSync(path.join(home, '.claude.json')), 'env eksikken claude config yazılmadı');
  assert.ok(!fs.existsSync(path.join(home, '.cursor', 'mcp.json')));
});

test('bozuk harness config: mcp-config-invalid, dosya dokunulmaz, exit 1 (Review Focus 2)', () => {
  const home = makeHome({ dirs: ['.claude', '.cursor'] });
  const r = hubFixture(home);
  const claudeCfgPath = path.join(home, '.claude.json');
  fs.writeFileSync(claudeCfgPath, '{ bozuk');
  const env = { DATABASE_URL: 'postgres://x' };
  const plan = loadSetupPlan({ input: 'postgres', resolved: r, env }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'mcp-config-invalid' && a.harness === 'claude'));
  assert.ok(plan.actions.some(a => a.kind === 'harness-mcp-add' && a.harness === 'cursor'));
  const code = cmdSetupInstall({ name: 'postgres', apply: true, resolved: r, env, log: () => {}, err: () => {}, syncImpl: () => 0 });
  assert.equal(code, 1);
  assert.equal(fs.readFileSync(claudeCfgPath, 'utf8'), '{ bozuk', 'bozuk config dokunulmadı');
});

test('source symlink item reddedilir; farklı hub skill yedeklenip ezilir (Review Focus 3 + 4)', () => {
  const home = makeHome();
  const company = path.join(home, 'company');
  mkSkill(company, 'shared', 'OLD');
  fs.mkdirSync(company, { recursive: true });
  const r0 = withConfig(home, { hub: { root: company }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const src = path.join(r0.paths.sourcesDir, 'public');
  mkSkill(src, 'shared', 'NEW');
  const ext = path.join(home, 'external-skill'); fs.mkdirSync(ext); fs.writeFileSync(path.join(ext, 'SKILL.md'), 'EVIL');
  fs.mkdirSync(path.join(src, 'skills'), { recursive: true });
  fs.symlinkSync(ext, path.join(src, 'skills', 'linky'), process.platform === 'win32' ? 'junction' : 'dir');
  writeJson(path.join(src, 'setups', 's1.json'), { name: 's1', description: 'x', recommendedBy: 'a', tags: ['go'], skills: ['shared', 'linky'], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const plan = loadSetupPlan({ input: 'public:s1', resolved: r }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-skill-overwrite' && a.name === 'shared'));
  assert.ok(plan.actions.some(a => a.kind === 'item-invalid' && a.type === 'skill' && a.name === 'linky'));
  const applied = applyInstallPlan(plan, { resolved: r });
  assert.equal(fs.readFileSync(path.join(company, 'skills', 'shared', 'SKILL.md'), 'utf8'), 'NEW');
  assert.equal(fs.readFileSync(path.join(r.paths.backupDir, 'hub', 'shared', 'SKILL.md'), 'utf8'), 'OLD');
  assert.ok(!fs.existsSync(path.join(company, 'skills', 'linky')), 'symlink item kopyalanmadı');
  assert.ok(applied.failed.some(a => a.kind === 'item-invalid' && a.name === 'linky'));
});

test('protected/symlink hub skill atlanır; eksik item; show/install önizleme yazmaz', () => {
  const home = makeHome();
  const r = hubFixture(home, { protectedNames: ['pgskill'] });
  const plan = loadSetupPlan({ input: 'postgres', resolved: r }).plan;
  assert.ok(plan.actions.some(a => a.kind === 'hub-skill-skip-protected' && a.name === 'pgskill'));
  assert.equal(cmdSetupInstall({ name: 'postgres', resolved: r, log: () => {}, err: () => {} }), 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'reviewer.md')), 'önizleme yazmadı');
  assert.equal(cmdSetupInstall({ name: 'yok', resolved: r, log: () => {}, err: () => {} }), 1);
  const logs = [];
  assert.equal(cmdSetupShow({ name: 'postgres', resolved: r, log: (...a) => logs.push(a.join(' ')), err: () => {} }), 0);
  assert.ok(logs.join('\n').includes('postgres'));
  // eksik item
  const company = path.join(home, 'company');
  writeJson(path.join(company, 'setups', 'broken.json'), { name: 'broken', description: 'x', recommendedBy: 'a', tags: [], skills: ['nope'], agents: [], mcp: [] });
  const r2 = resolveConfig({ homeDir: home });
  const p2 = loadSetupPlan({ input: 'broken', resolved: r2 }).plan;
  assert.ok(p2.actions.some(a => a.kind === 'item-missing' && a.type === 'skill' && a.name === 'nope'));
  assert.equal(cmdSetupInstall({ name: 'broken', apply: true, resolved: r2, log: () => {}, err: () => {}, syncImpl: () => 0 }), 1);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/setup-install.test.js` → `buildInstallPlan is not a function` → FAIL.

- [ ] **Step 3: `src/setup-install.js` yaz; `src/messages.js`'e gerekli `setup.*` anahtarlarını ekle; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `FAILURE_KINDS, loadSetupPlan, buildInstallPlan, applyInstallPlan, cmdSetupShow, cmdSetupInstall`.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS.

- [ ] **Step 5: Commit**

```
git add src/setup-install.js test/setup-install.test.js src/messages.js wise-skill-hub.js
git commit -m "feat: setup install plan/apply + show (skill/agent/MCP, backup, lockfile)"
```

---

### Task 4: Proje tarama + öneri (`src/scan.js`)

**Files:**
- Create: `src/scan.js`
- Create: `test/scan.test.js`
- Modify: `src/messages.js` (gerekli `scan.*` anahtarları en+tr)
- Modify: `wise-skill-hub.js` (re-export)

**Interfaces:**
- Consumes: `resolveConfig` (config.js), `loadCatalog` (setups.js), `t` (messages.js).
- Produces:
  - `TAG_VOCABULARY = ['node','typescript','react','nextjs','react-native','expo','python','dotnet','go','rust','docker','github-actions','postgres','sql']`.
  - `detectProjectTags(projectDir) → string[]` — deterministik, `TAG_VOCABULARY` sırasında, tekilleşmiş:
    - `node`: `package.json` var.
    - `typescript`: `tsconfig.json` var OR package deps/devDeps `typescript`.
    - `react`: deps/devDeps `react`.
    - `nextjs`: deps/devDeps `next` OR kökte `next.config.*` dosyası.
    - `react-native`: deps/devDeps `react-native`.
    - `expo`: deps/devDeps `expo`.
    - `postgres`: kökteki compose dosyalarından (`docker-compose.yml`, `docker-compose.yaml`, `compose.yml`, `compose.yaml`) herhangi birinde `/image:\s*["']?postgres/i` EŞLEŞMESİ OR package deps/devDeps şunlardan biri: `pg`, `postgres`, `prisma`, `@prisma/client`, `drizzle-orm`, `typeorm`, `sequelize`, `knex`, `kysely`, `slonik` OR `requirements.txt`/`pyproject.toml` içinde `psycopg` veya `asyncpg`.
    - `sql`: `postgres` tespit edildiyse OR package deps/devDeps `mysql`, `mysql2`, `sqlite3`, `better-sqlite3`, `sqlite` OR requirements/pyproject içinde `sqlalchemy`.
    - `python`: `pyproject.toml` || `requirements.txt` || `setup.py` var.
    - `dotnet`: kökte `.csproj` veya `.sln` uzantılı dosya var.
    - `go`: `go.mod` var. `rust`: `Cargo.toml` var.
    - `docker`: `Dockerfile` || compose dosyalarından biri var.
    - `github-actions`: `.github/workflows` dizini var.
    - **Yalnız** bu dosyalar okunur; `.env*` asla okunmaz; ağ yok. Bozuk/okunamayan JSON içerik sinyal vermez (çökmez).
  - `buildRecommendations({ tags, config, paths }) → Array<{ name, source, recommendedBy, matchedTags, score, skills, agents, mcp, description }>` — `loadCatalog({config, paths})`; her setup için `matched = setup.tags.filter(tg => tags.includes(tg))`; `matched.length === 0` → atla; `score = matched.length`; `recommendedBy = setup.recommendedBy || null`; sıralama: `score` azalan, sonra `name` artan, sonra `source` artan (dil-bağımsız `localeCompare('en')` değil basit `<`/`>` karşılaştırma).
  - `cmdScan({ projectDir = '.', json = false, resolved = resolveConfig(), log = console.log } = {}) → number` — `detectedTags = detectProjectTags(projectDir)`; `recommendations = buildRecommendations(...)`; `json` ise yalnız `JSON.stringify({ detectedTags, recommendations }, null, 2)` log'lanır; değilse: tespit satırı (etiketler veya `scan.noTags`), öneriler her biri ad + eşleşen etiketler + kaynak + recommendedBy + `wise-skill-hub setup install <name>` satırı; hiç öneri yoksa `scan.noRecommendations` satırı; return 0.

- [ ] **Step 1: Başarısız testleri yaz — `test/scan.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { TAG_VOCABULARY, detectProjectTags, buildRecommendations, cmdScan, resolveConfig } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-scan-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkProj(files = {}, json = {}) {
  const dir = tmpdir();
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content);
  }
  if (json && Object.keys(json).length) writeJson(path.join(dir, 'package.json'), json);
  return dir;
}

test('detectProjectTags: expo/react-native, postgres compose + pg, python/dotnet/go/rust/docker/actions', () => {
  const expo = mkProj({}, { dependencies: { expo: '^50', 'react-native': '^0.7', react: '^18' }, devDependencies: { typescript: '^5' } });
  assert.deepEqual(detectProjectTags(expo), ['node', 'typescript', 'react', 'react-native', 'expo']);
  const pg = mkProj({ 'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n', 'Dockerfile': 'FROM node:22\n' }, { dependencies: { pg: '^8' } });
  assert.deepEqual(detectProjectTags(pg), ['node', 'docker', 'postgres', 'sql']);
  const mixed = mkProj({ 'pyproject.toml': '[project]\nname="x"\ndependencies=["asyncpg"]\n', 'App.csproj': '<Project/>', 'go.mod': 'module x', 'Cargo.toml': '[package]\nname="x"', '.github/workflows/ci.yml': 'on: push\n' });
  assert.deepEqual(detectProjectTags(mixed), ['python', 'dotnet', 'go', 'rust', 'github-actions', 'postgres', 'sql']);
  assert.ok(Array.isArray(TAG_VOCABULARY) && TAG_VOCABULARY.includes('expo'));
});

test('detectProjectTags: gizlilik — .env okunmaz; bozuk package.json çökmez', () => {
  const dir = mkProj({ '.env': 'DATABASE_URL=postgres://x\n' });
  assert.deepEqual(detectProjectTags(dir), []);
  const bad = mkProj({ 'package.json': '{ bozuk' });
  assert.deepEqual(detectProjectTags(bad), ['node'], 'bozuk JSON çökmez; node dosya varlığından gelir');
});

test('buildRecommendations + cmdScan --json sözleşmesi ve sıralama', () => {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres', 'sql'], skills: ['pgbot'], agents: [], mcp: ['pgbot'] });
  writeJson(path.join(company, 'setups', 'backend.json'), { name: 'backend', description: 'B', recommendedBy: 'ayse', tags: ['node', 'sql'], skills: [], agents: [], mcp: [] });
  writeJson(path.join(company, 'setups', 'untagged.json'), { name: 'untagged', description: 'U', recommendedBy: 'x', tags: [], skills: [], agents: [], mcp: [] });
  const r = resolveConfig({ homeDir: home });
  const recs = buildRecommendations({ tags: ['node', 'postgres', 'sql'], config: r.config, paths: r.paths });
  assert.deepEqual(recs.map(x => x.name), ['postgres', 'backend']);
  assert.deepEqual(recs[0].matchedTags, ['postgres', 'sql']);
  assert.equal(recs[0].score, 2);
  assert.equal(recs[0].recommendedBy, 'ali');
  assert.equal(recs[1].score, 1);
  const proj = mkProj({}, { dependencies: { pg: '^8' } });
  const out = [];
  assert.equal(cmdScan({ projectDir: proj, json: true, resolved: r, log: (...a) => out.push(a.join(' ')) }), 0);
  const parsed = JSON.parse(out.join('\n'));
  assert.deepEqual(parsed.detectedTags, ['node', 'postgres', 'sql']);
  assert.equal(parsed.recommendations[0].name, 'postgres');
  assert.deepEqual(Object.keys(parsed).sort(), ['detectedTags', 'recommendations']);
  const keys = Object.keys(parsed.recommendations[0]).sort();
  assert.deepEqual(keys, ['agents', 'description', 'matchedTags', 'mcp', 'name', 'recommendedBy', 'score', 'skills', 'source']);
  const textOut = [];
  assert.equal(cmdScan({ projectDir: proj, resolved: r, log: (...a) => textOut.push(a.join(' ')) }), 0);
  assert.ok(textOut.join('\n').includes('postgres') && textOut.join('\n').includes('setup install'));
});

test('cmdScan: önbelleksiz kaynak ağa çıkmaz, boş proje 0 döner', () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') }, setupSources: [{ name: 'public', url: 'https://x/public.git' }] });
  const r = resolveConfig({ homeDir: home });
  const out = [];
  assert.equal(cmdScan({ projectDir: mkProj(), json: true, resolved: r, log: (...a) => out.push(a.join(' ')) }), 0);
  const parsed = JSON.parse(out.join('\n'));
  assert.deepEqual(parsed, { detectedTags: [], recommendations: [] });
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/scan.test.js` → `TAG_VOCABULARY is not a function`/undefined → FAIL.

- [ ] **Step 3: `src/scan.js` yaz; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `TAG_VOCABULARY, detectProjectTags, buildRecommendations, cmdScan`.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS.

- [ ] **Step 5: Commit**

```
git add src/scan.js test/scan.test.js src/messages.js wise-skill-hub.js
git commit -m "feat: scan — proje teknoloji tespiti ve setup önerileri"
```

---

### Task 5: `init` defaultSetups + CLI bağlantısı + SKILL.md + README

**Files:**
- Modify: `src/init.js` (defaultSetups preview + apply)
- Modify: `src/messages.js` (gerekli yeni anahtarlar en+tr, ör. `init.defaultSetupMissing`, `init.setupSummary`)
- Modify: `wise-skill-hub.js` (VALUE_FLAGS, RESOLVED_COMMANDS, HELP, main `setup`/`scan` yönlendirmesi, export'lar)
- Modify: `skill/wise-skill-hub/SKILL.md` (setup + scan komutları ve kuralları)
- Modify: `README.md` (setup/scan bölümleri, kaynak/refresh, pgbot örneği)
- Create: `test/init-setup.test.js` (veya `test/init.test.js`'e ek testler) + `test/cli.test.js` yeni CLI testleri

**Interfaces:**
- Consumes: `loadSetupPlan`, `applyInstallPlan` (src/setup-install.js), `cmdSetupList`, `cmdSetupShow`, `cmdSetupInstall`, `cmdSetupPublish` (setup-install.js/setups.js), `cmdScan` (scan.js), `cmdSync` (sync.js), mevcut init modülleri.
- Produces:
  - `cmdInit` (güncellenmiş akış):
    - Adım 9 (plan): mevcut sync planı + `defaultSetups` önizlemesi: her ad için `loadSetupPlan({ input: name, resolved })`; `!ok` → `log(T('init.defaultSetupMissing', { name }))` (uyarı, çıkış kodunu değiştirmez); `ok` → planı sakla (`defaultPlans.push(plan)`) ve `log(T('init.defaultSetups', { name, actions: plan.actions.length }))` (+ istenirse aksiyon satırları).
    - Onay (`!yes` prompt) aynı — vazgeçilirse hiçbir setup kurulmaz.
    - Adım 11: `executePlan(actions, ...)` sonrası her `defaultPlans` için `applyInstallPlan(plan, { resolved, log })`; `setupFailed += res.failed.length`; en az bir plan hub skill'i eklediyse/üzerine yazdıysa `syncCode2 = cmdSync({ resolved, log })` çalıştır (yoksa 0). Dönüş: `initialFailed || setupFailed || syncCode2 ? 1 : 0` (M1 `init.done` log'u korunur; sayaçlara setup dahil edilebilir). `init.defaultSetups` mesajı artık "kurulum planlandı" anlamında güncellenir; mevcut test `log.includes('frontend')` korunur.
    - Mevcut M1 `test/init.test.js`'deki `defaultSetups ['frontend']` (var olmayan setup) testi artık `init.defaultSetupMissing` log'u alır ve exit 0 kalır — testin davranışı değişmez.
  - `wise-skill-hub.js`:
    - `VALUE_FLAGS` = `['dir','harnesses','lang','md','source']`.
    - `RESOLVED_COMMANDS`'a `'setup'`, `'scan'` eklenir.
    - `main` switch:
      - `case 'setup'`: `sub = rest[0]`; `'list'` → `setups.cmdSetupList({ resolved, refresh: !!flags.refresh, source: flags.source || null })`; `'show'` → `rest[1]` yoksa kullanım + 1, varsa `setupInstall.cmdSetupShow({ name: rest[1], resolved })`; `'install'` → `rest[1]` yoksa kullanım + 1, varsa `setupInstall.cmdSetupInstall({ name: rest[1], apply: !!flags.apply, resolved })`; `'publish'` → `rest[1]` yoksa kullanım + 1, varsa `setups.cmdSetupPublish({ file: rest[1], resolved })`; diğer → kullanım + 1.
      - `case 'scan'`: `scan.cmdScan({ projectDir: rest[0] || '.', json: !!flags.json, resolved })`.
    - `HELP`: `setup list [--refresh] [--source <ad>]`, `setup show <ad>`, `setup install <ad> [--apply]`, `setup publish <dosya>`, `scan [dizin] [--json]` satırları; "M2'de gelecek" notu kaldırılır (yerine M2.5 web kataloğu notu).
    - Export'a ekle: Task 1-4 tüm yeni export'lar zaten eklenmiş olur; bu task'ta export listesi tam mı diye kontrol edilir.
  - `skill/wise-skill-hub/SKILL.md`: komut tablosuna `setup list/show/install/publish`, `scan` satırları; kurallar:
    - `setup install` yalnız önizleme sonrası kullanıcı onayıyla `--apply` ile çalıştırılır.
    - `setup list --refresh` dışında setup komutları ağa çıkmaz.
    - Proje önerisi için ajan `wise-skill-hub scan --json` çalıştırır, sonucu kullanıcıya özetler, kurulum için onay ister.
    - DRIFT/korumalı isim kuralları geçerli.
  - `README.md`: "Setup'lar (tavsiye)" bölümü (format, `setup list/show/install/publish`, `--refresh`, kaynaklar `setupSources`), "Proje tarama (`scan`)" bölümü (örnek çıktı, `--json`), pgbot örneği (mcp + skill + setup json), backup/lockfile notları, M2 durumu.

- [ ] **Step 1: Başarısız testleri yaz — `test/init-setup.test.js` (init defaultSetups) ve `test/cli.test.js` eklemeleri**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { cmdInit } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-init-setup-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function fakeClone({ hubJson = null, setups = {}, skills = {}, agents = {}, mcp = {} } = {}) {
  return (args) => {
    if (args[0] !== 'clone') return { status: 1, stderr: 'unexpected' };
    const dir = args[args.length - 1];
    fs.mkdirSync(dir, { recursive: true });
    if (hubJson) writeJson(path.join(dir, 'hub.json'), hubJson);
    for (const [n, c] of Object.entries(skills)) { const d = path.join(dir, 'skills', n); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), c); }
    for (const [n, c] of Object.entries(agents)) { fs.mkdirSync(path.join(dir, 'agents'), { recursive: true }); fs.writeFileSync(path.join(dir, 'agents', n), c); }
    for (const [n, c] of Object.entries(mcp)) writeJson(path.join(dir, 'mcp', n), c);
    for (const [n, c] of Object.entries(setups)) writeJson(path.join(dir, 'setups', n), c);
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('cmdInit --yes: defaultSetups kurulur (skill link + agent + mcp), setup logu korunur', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const clone = fakeClone({
    hubJson: { defaultSetups: ['frontend'] },
    skills: { fe: 'FE-SKILL' },
    agents: { 'rev.md': '---\nname: rev\ndescription: Rev\n---\n\nBody\n' },
    mcp: {},
    setups: {
      'frontend.json': {
        name: 'frontend', description: 'FE', recommendedBy: 'ali', tags: ['react'],
        skills: ['fe'], agents: ['rev'], mcp: [],
      },
    },
  });
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home, gitImpl: clone, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'fe', 'SKILL.md')), 'setup skill linklendi');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'agents', 'rev.md')), 'setup agent yazıldı');
  assert.ok(logs.join('\n').includes('frontend'));
});

test('cmdInit onay reddedilince defaultSetups kurulmaz; var olmayan defaultSetup uyarı+0', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const clone = fakeClone({
    hubJson: { defaultSetups: ['frontend'] },
    skills: { fe: 'FE' },
    setups: { 'frontend.json': { name: 'frontend', description: 'FE', recommendedBy: 'ali', tags: [], skills: ['fe'], agents: [], mcp: [] } },
  });
  const logs = [];
  const code = await cmdInit({ hubUrl: 'https://x/hub.git', yes: false }, { homeDir: home, gitImpl: clone, promptImpl: async () => 'n', log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'fe')), 'onaysız setup kurulmadı');

  const home2 = tmpdir();
  fs.mkdirSync(path.join(home2, '.claude'));
  const logs2 = [];
  const clone2 = fakeClone({ hubJson: { defaultSetups: ['missing'] } });
  const code2 = await cmdInit({ hubUrl: 'https://x/hub.git', yes: true }, { homeDir: home2, gitImpl: clone2, log: (...a) => logs2.push(a.join(' ')), err: () => {} });
  assert.equal(code2, 0);
  assert.ok(logs2.join('\n').includes('missing'), 'eksik defaultSetup adı loglandı');
});
```

`test/cli.test.js` eklemeleri:

```js
test('CLI --help: setup ve scan komutları listelenir', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  for (const k of ['setup list', 'setup install', 'setup publish', 'scan']) assert.ok(r.stdout.includes(k), k);
});

test('CLI setup/scan: geçici HOME ile list + scan --json çalışır', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-m2-'));
  const company = path.join(home, 'company');
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-proj-'));
  writeJson(path.join(proj, 'package.json'), { dependencies: { pg: '^8' } });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const list = spawnSync(process.execPath, [BIN, 'setup', 'list'], { encoding: 'utf8', env });
  assert.equal(list.status, 0, list.stderr);
  assert.ok(list.stdout.includes('postgres'));
  const scan = spawnSync(process.execPath, [BIN, 'scan', proj, '--json'], { encoding: 'utf8', env });
  assert.equal(scan.status, 0, scan.stderr);
  const parsed = JSON.parse(scan.stdout);
  assert.ok(parsed.detectedTags.includes('postgres'));
  assert.equal(parsed.recommendations[0].name, 'postgres');
  const bad = spawnSync(process.execPath, [BIN, 'setup', 'install'], { encoding: 'utf8', env });
  assert.equal(bad.status, 1);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/init-setup.test.js test/cli.test.js` → init defaultSetups kurulmuyor / CLI bilinmeyen komut → FAIL.

- [ ] **Step 3: `src/init.js`, `src/messages.js`, `wise-skill-hub.js`, `skill/wise-skill-hub/SKILL.md`, `README.md` güncelle**

Interfaces'teki akış. Dikkat: `init.js` → `setup-install.js` require'u döngü yaratmaz (`setup-install.js` init'i import etmez). `cmdInit`'te `defaultPlans` üzerinden `applyInstallPlan` hataları `failed` sayılır. `HELP` metninden M2 notu kaldırılır; M2.5 web katalog notu eklenir. `SKILL.md` `cp -R` ile hub'a kopyalanır (gerçek kullanıcı HOME'una yazma YOK; yalnız repo dosyası güncellenir).

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS; `node wise-skill-hub.js --help` yeni komutları gösterir.

- [ ] **Step 5: Commit**

```
git add src/init.js src/messages.js wise-skill-hub.js skill/wise-skill-hub/SKILL.md README.md test/init-setup.test.js test/cli.test.js
git commit -m "feat: init defaultSetups + CLI setup/scan wiring + SKILL.md/README"
```

---

## Self-Review Notları

- **Spec kapsaması (M2):** setup şeması/doğrulama/tags (T1), kaynaklar + önbellek + `--refresh` + provenance (T1/T3), `setup list/show/install/publish` (T1/T3/T5), agent kurulumu (md→claude/opencode, toml→codex) (T2/T3), JSON MCP merge + `${VAR}` + metadata strip (T2/T3), backup düzeni (T3), lockfile `sourceType:"setup"` (T3), `scan [path] [--json]` + dedektörler + gizlilik (T4), init `defaultSetups` (T5), SKILL.md güncellemesi (T5), provenance gösterimi (T3). M2.5 web (`site`/`serve`) ve M3 registry ayrı planlar.
- **Spec'te bilinçli M2 dışı:** codex/opencode/copilot MCP yazımı (unsupported raporlanır), TOML MCP yazıcısı, web kataloğu, registry.
- **Tip tutarlılığı:** `entry = { setup, source, sourceDir }`; `plan = { setupName, source, actions }`; aksiyon kind'ları yukarıdaki listeyle birebir; `loadSetupPlan({input, resolved, env})`; `cmdSetupInstall({name, apply, resolved, env, log, err, syncImpl})`; `cmdSetupShow({name, resolved, env, log, err})`; `cmdSetupList({resolved, refresh, source, gitImpl, log})`; `cmdSetupPublish({file, resolved, log, err})`; `cmdScan({projectDir, json, resolved, log})`.
- **Proportion:** Plan spec'in ~2 katı; test kodları sözleşmeyi sabitler, gövdeler imza + kurallarla bırakıldı.
