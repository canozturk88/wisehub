# Dependency Management + Version Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `wise-skill-hub version` (CLI sürümü + `hub.json` `minCliVersion` uyumu) ve `wise-skill-hub deps <list|check|tree>` (opsiyonel `skills/<name>/deps.json` bağımlılık bildirimleri: şema doğrulama, eksik referans/döngü/PATH komutu/env adı kontrolü, geçişli ağaç) komutlarını eklemek.

**Architecture:** `src/deps.js` hub skill'lerindeki `deps.json` dosyalarını doğrular, hub envanteriyle karşılaştırır, döngüleri ve geçişli kapanışı hesaplar; `src/version.js` `package.json` sürümü ile `hub.json` `minCliVersion` değerini karşılaştırır. Komutlar `messages.js` tr/en kullanır; CLI `wise-skill-hub.js`'e `version` ve `deps` grubu olarak bağlanır; dokümanlar README/SKILL/report.

**Tech Stack:** Node.js ≥ 18, CommonJS, sıfır npm bağımlılığı, `node:test` + `node:assert`, gömülü `fs`/`path` (`mcp-doctor.resolveExecutable`, `setups.isValidName` yeniden kullanılır).

**Spec:** `docs/specs/2026-12-18-dependency-management-design.md`

## Global Constraints

- Sıfır npm bağımlılığı; Node ≥ 18; CommonJS; Windows + macOS + Linux; `path.join`, relative yollar POSIX (`/`).
- Testler yalnız `os.tmpdir()` altında `fs.mkdtempSync` ile oluşturulan geçici HOME/hub kullanır; **gerçek kullanıcı HOME'una (`C:\Users\Can`) hiçbir yazma/silme yapılmaz**.
- `deps.json`: `skills/<skill>/deps.json`, `version: 1` zorunlu; alanlar `skills|agents|mcp|commands|env`; bilinmeyen alan/yanlış tip/geçersiz ad reddedilir; diziler dedupe + sıralı.
- `deps check`: issue `{ severity: 'error'|'warn', code, skill, target, message }`; `deps.msg.*` tr/en; **env değerleri asla okunmaz/yazdırılmaz** (yalnız değişken adı); kodlar: `deps.invalid`, `deps.missing-skill`, `deps.missing-agent`, `deps.missing-mcp`, `deps.command-not-found`, `deps.env-missing`, `deps.cycle`; `ok = errors === 0`; `--strict` uyarıları da başarısız yapar; varsayılan yalnız error'lar exit 1.
- `deps tree`: `DEPS_NOT_FOUND` (geçersiz isim/`../` dahil, path'e girmeden); post-order benzersiz `skills` (kök hariç), birleşik sıralı `agents/mcp/commands/env`, `missing: [{from,type,name}]` (from,type,name sıralı), `cycles: [[...]]` (kanonik, tekilleştirilmiş, sıralı), `invalid: [{skill,error}]`; `ok` üçü de boşsa true; exit `ok ? 0 : 1`.
- `version`: `parseSemver`/`compareSemver` yalnız `X.Y.Z` (aralık yok); `hub.minCliVersion` yoksa uyumlu; ham değer korunur; geçersiz/uyumsuz → `compatible: false`, exit 1.
- `--json` stdout yalnız JSON; insan çıktıları ve hatalar `messages.js` tr/en (anahtar eşitliği zorunlu).
- Test komutu `npm test` → `node --test`; her task sonunda tüm suite yeşil + commit. Kapsam dışı: otomatik kurulum, semver aralıkları, agent deps, setup dependency resolver.

## Review Focus

Spec'in ima ettiği ama task'ların doğrudan kapsamadığı, kullanıcıyı en çok ısıracak 5 durum (her biri ilgili task'a test olarak eklendi):

1. **Env gizliliği:** `deps check` ortam değişkeni değerini hiçbir çıktıya/JSON'a yazmaz; yalnız adı kontrol edilir ve eksik ad raporlanır — Task 1 testi.
2. **Şema + normalizasyon:** `version` eksik/yanlış, bilinmeyen alan, geçersiz isim/komut/env, dizi olmayan alan reddedilir; geçerli diziler dedupe + sıralı; bozuk JSON `deps invalid` üretir — Task 1 testi.
3. **Döngü + eksik referanslar:** skill→skill döngüsü kanonik (`beta -> gamma -> beta`) raporlanır; eksik skill/agent/mcp ve bozuk deps.json error; `ok:false` + exit 1 — Task 1 testi.
4. **Geçişli ağaç + yol güvenliği:** `deps tree` geçişli kapanışı deterministik sırayla verir; `../evil`/bilinmeyen skill `DEPS_NOT_FOUND`; eksik/döngü/bozukda exit 1 — Task 1 testi.
5. **Sürüm uyumu + CLI:** `minCliVersion` yok/uyumlu/uyumsuz/geçersiz → `compatible` ve exit 0/1; CLI `version` + `deps list/check/tree --json`, `--strict`, usage/help — Task 1 version testi + Task 2 CLI testi.

---

### Task 1: Dependency + Version motoru (`src/deps.js`, `src/version.js`) + mesajlar + re-export

**Files:**
- Create: `src/deps.js`
- Create: `src/version.js`
- Create: `test/deps.test.js`
- Create: `test/version.test.js`
- Modify: `src/messages.js` (`version.*` + `deps.*` anahtarları en+tr)
- Modify: `wise-skill-hub.js` (require + re-export; CLI wiring Task 2'de)

**Interfaces:**
- Consumes: `resolveConfig`, `loadJsonFile` (config.js), `t` (messages.js), `resolveExecutable` (mcp-doctor.js — `resolveExecutable(command, { env, platform })`), `isValidName` (setups.js).
- Produces (`src/deps.js`):
  - `DEPS_FILE = 'deps.json'`, `DEPS_VERSION = 1`.
  - `validateDeps(raw)` → `{ ok: true, deps: { version:1, skills, agents, mcp, commands, env } }` | `{ ok: false, error }`:
    - raw plain object; `version === 1` zorunlu; bilinmeyen anahtar (`version,skills,agents,mcp,commands,env` dışı) → hata; her alan yoksa `[]`, varsa dizi olmalı; elemanlar string ve desenlere uygun: skills/agents/mcp → `isValidName`; commands → `/^[A-Za-z0-9][A-Za-z0-9._+-]*$/`; env → `/^[A-Za-z_][A-Za-z0-9_]*$/`; dedupe + alfabetik sırala.
  - `collectDeps({ resolved = resolveConfig() } = {})` → `[{ skill, file, valid, deps, error }]`: `paths.skillsDir` altındaki gizli olmayan ve symlink olmayan dizinler (sıralı); içinde `deps.json` olanlar; `loadJsonFile`; geçerli → `{ skill, file, valid:true, deps, error:null }`; JSON hatası/şema hatası → `{ skill, file, valid:false, deps:null, error: <string> }`; `file` = `skills/<skill>/deps.json`.
  - `checkDeps({ resolved = resolveConfig(), env = process.env, platform = process.platform, commandExists } = {})` → `{ summary: { skillsChecked, declarations, errors, warnings }, issues, ok }`:
    - Hub envanteri: skills = `skills/` gizli/symlink olmayan dizin adları; agents = `agents/` gizli/symlink olmayan `.md` dosya taban adları; mcp = `mcp/` gizli/symlink olmayan `.json` dosya taban adları.
    - `commandExists` verilmezse `(cmd, env, platform) => Boolean(resolveExecutable(cmd, { env, platform }))`.
    - Issue üretimi `t(lang, 'deps.msg.<key>', params)` ile; `message`'da yalnız adlar/komut adı/env adı/detail (deps.json içeriği) geçer, env değeri asla.
    - Kontroller + kodlar: `deps.invalid` (error, `skill`, target null), `deps.missing-skill` / `deps.missing-agent` / `deps.missing-mcp` (error, target ad), `deps.command-not-found` (warn, target komut), `deps.env-missing` (warn, target env adı), `deps.cycle` (error, `skill: cycle[0]`, `target: cycle.join(' -> ')`).
    - Env varlık: `typeof env[name] === 'string' && env[name].trim() !== ''`.
    - Döngü: hub'da var olan skill'ler arasında, sıralı komşularla DFS; stack'te görülen hedef → stack diliminden kanonik döngü (en küçük isim başa döndürülür, ilk eleman sona tekrar eklenir); tekilleştir + sırala.
    - `summary.skillsChecked` = hub skill dizin sayısı; `declarations` = geçerli deps.json sayısı; `errors`/`warnings` issue sayıları; `ok = errors === 0`.
    - Issues sıralaması: severity (error 0 / warn 1), `skill`, `code`, `target` (null → ''), `message`.
  - `depsTree({ resolved = resolveConfig(), skill } = {})` → `{ skill, skills, agents, mcp, commands, env, missing, cycles, invalid, ok }`:
    - `skill` string değilse / `!isValidName(skill)` / hub skill dizini değilse `depsError('DEPS_NOT_FOUND', ...)` throw (path'e dokunmadan).
    - Tüm skill deps haritası `collectDeps` + deps.json'suz skill'ler için boş deps; geçersiz deps.json'a sahip ulaşılan skill `invalid`'e eklenir ve boş deps sayılır.
    - Kök + ulaşılan hub skill'leri DFS; skill hedefi hub'da yoksa `missing.push({ from, type:'skill', name })`, varsa ve stack'teyse kanonik döngü `cycles`'e, yoksa recurse; post-order tamamlanan her skill (kök hariç) `skills`'e bir kez eklenir.
    - Her ulaşılan skill'in agents/mcp hedefleri birleşik sete ve hub'da yoksa `missing`'e `{ from, type:'agent'|'mcp', name }` olarak eklenir; commands/env birleşik sete eklenir. Setler sıralı diziye çevrilir; `missing` (from,type,name), `cycles` (join(' -> ') stringine göre), `invalid` (skill) sıralanır.
    - `ok = missing.length === 0 && cycles.length === 0 && invalid.length === 0`.
  - Komutlar (`resolved`/`log = console.log`/`errorLog = console.error`, `lang = resolved.config.lang || 'en'`):
    - `cmdDepsList({ resolved = resolveConfig(), json = false, log = console.log } = {}) → 0`: JSON `{ declarations }` (`collectDeps` çıktısı); insan boşsa `deps.listEmpty`; değilse `deps.listHeader` (`{count}`) + her giriş için geçerli `deps.listRow` (skills/agents/mcp/commands/env listeleri `, ` ile veya `-`) / geçersiz `deps.listInvalidRow`.
    - `cmdDepsCheck({ resolved = resolveConfig(), strict = false, json = false, log = console.log, env, platform, commandExists } = {}) → number`: JSON `checkDeps` sonucu; insan `deps.header` (`skills`, `declarations`), issue yoksa `deps.noIssues`, her issue `deps.issueLine` (`icon`: error `✗`, warn `⚠`, `code`, `skill`, `message`), `deps.summary` (`errors`, `warnings`). Exit `(errors > 0 || (strict && warnings > 0)) ? 1 : 0`.
    - `cmdDepsTree({ skill, resolved = resolveConfig(), json = false, log = console.log, errorLog = console.error } = {}) → number`: `DEPS_NOT_FOUND` → `errorLog(t(lang,'deps.notFound',{skill}))` + 1; JSON `depsTree` sonucu; insan `deps.treeHeader` (`skill`), 5 satır `deps.treeField` (`label` = `t(lang,'deps.field.skills')` vb., `items` = `, ` ile veya `-`), her missing `deps.treeMissing` (`from`,`type`,`name`), her cycle `deps.treeCycle` (`cycle` = dizi `' -> '` ile), her invalid `deps.treeInvalid` (`skill`,`error`). Exit `ok ? 0 : 1`.
- Produces (`src/version.js`):
  - `parseSemver(v)` → `[major,minor,patch]` | `null` (yalnız `/^\d+\.\d+\.\d+$/`; baştaki sıfırlar kabul? `/^\d+\.\d+\.\d+$/` yeterli).
  - `compareSemver(a, b)` → `-1|0|1` | `null` (geçersizse null).
  - `getVersionInfo({ resolved = resolveConfig() } = {})` → `{ name: 'wise-skill-hub', version, node: process.version, hub: { minCliVersion, compatible } }`:
    - version/name `package.json`'dan (`path.join(__dirname, '..', 'package.json')`; okunamazsa `name: 'wise-skill-hub', version: '0.0.0'`).
    - `hub.json` `loadJsonFile(resolved.paths.hubConfigFile)`; `minCliVersion` yok/null → `null, compatible:true`; varsa string ise aynen, değilse `JSON.stringify(raw)`; `compatible` = `typeof raw === 'string' && parseSemver(raw) && parseSemver(version) && compareSemver(version, raw) >= 0`.
  - `cmdVersion({ resolved = resolveConfig(), json = false, log = console.log } = {}) → number`: JSON tek `log(JSON.stringify(info, null, 2))`; insan `version.line` (`version`, `node`) + `minCliVersion` varsa: compatible → `version.hubCompatible` (`min`), string+geçerli semver ama uyumsuz → `version.hubIncompatible` (`min`, `version`), geçersiz → `version.hubInvalidRequirement` (`value`). Exit `compatible ? 0 : 1`.
- `src/messages.js` en+tr anahtarlar: `version.line`, `version.hubCompatible`, `version.hubIncompatible`, `version.hubInvalidRequirement`, `deps.listEmpty`, `deps.listHeader`, `deps.listRow`, `deps.listInvalidRow`, `deps.header`, `deps.noIssues`, `deps.issueLine`, `deps.summary`, `deps.notFound`, `deps.treeHeader`, `deps.treeField`, `deps.treeMissing`, `deps.treeCycle`, `deps.treeInvalid`, `deps.field.skills`, `deps.field.agents`, `deps.field.mcp`, `deps.field.commands`, `deps.field.env`, `deps.msg.invalid`, `deps.msg.missing-skill`, `deps.msg.missing-agent`, `deps.msg.missing-mcp`, `deps.msg.command-not-found`, `deps.msg.env-missing`, `deps.msg.cycle`. Önerilen EN: `deps.field.skills`: `Skills`, `deps.field.agents`: `Agents`, `deps.field.mcp`: `MCP`, `deps.field.commands`: `Commands`, `deps.field.env`: `Env`; `deps.treeMissing`: `  ✗ missing {type}: {name} (required by {from})`; `deps.msg.cycle`: `Dependency cycle: {cycle}`; `version.line`: `wise-skill-hub {version} (Node {node})`.
- `wise-skill-hub.js` Task 1'de: `require('./src/deps.js')` + `require('./src/version.js')` ve export'lar: `DEPS_FILE, DEPS_VERSION, validateDeps, collectDeps, checkDeps, depsTree, cmdDepsList, cmdDepsCheck, cmdDepsTree, parseSemver, compareSemver, getVersionInfo, cmdVersion` (mevcut export'lar korunur; CLI wiring/HELP/RESOLVED_COMMANDS YOK).

- [ ] **Step 1: Başarısız testleri yaz — `test/deps.test.js` ve `test/version.test.js`**

```js
'use strict';
// test/deps.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  resolveConfig, validateDeps, collectDeps, checkDeps, depsTree,
  cmdDepsList, cmdDepsCheck, cmdDepsTree, DEPS_VERSION,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-deps-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(files = {}, cfg = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en', ...cfg }));
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\n\nBody\n');
  for (const [rel, content] of Object.entries(files)) write(path.join(hub, rel), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return { resolved: resolveConfig({ homeDir: home }), home, hub };
}
const SKILL = (name) => `---\nname: ${name}\ndescription: ${name}\n---\n\nBody\n`;

test('deps validate + collect + list: şema, normalizasyon, geçersizler, JSON/human çıktı', () => {
  const ok = validateDeps({ version: 1, skills: ['b', 'a', 'b'], agents: ['rev'], mcp: ['srv'], commands: ['gh', 'jq', 'gh'], env: ['TOKEN_X', 'API_KEY'] });
  assert.deepEqual(ok, {
    ok: true,
    deps: { version: 1, skills: ['a', 'b'], agents: ['rev'], mcp: ['srv'], commands: ['gh', 'jq'], env: ['API_KEY', 'TOKEN_X'] },
  });
  assert.equal(DEPS_VERSION, 1);
  for (const bad of [
    null,
    [],
    { skills: [] },
    { version: 2 },
    { version: 1, unknown: [] },
    { version: 1, skills: 'alpha' },
    { version: 1, skills: ['../evil'] },
    { version: 1, env: ['1BAD'] },
    { version: 1, commands: ['has space'] },
  ]) {
    const r = validateDeps(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(typeof r.error, 'string');
  }

  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta'], commands: ['gh'], env: ['API_TOKEN_X'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, agents: ['reviewer'] },
    'skills/broken/deps.json': '{not json',
  });
  const entries = collectDeps({ resolved });
  assert.deepEqual(entries.map((e) => e.skill), ['alpha', 'beta', 'broken']);
  assert.equal(entries[0].valid, true);
  assert.deepEqual(entries[0].deps, { version: 1, skills: ['beta'], agents: [], mcp: [], commands: ['gh'], env: ['API_TOKEN_X'] });
  assert.equal(entries[2].valid, false);
  assert.equal(entries[2].file, 'skills/broken/deps.json');

  const jsonLogs = [];
  assert.equal(cmdDepsList({ resolved, json: true, log: (...a) => jsonLogs.push(a.join(' ')) }), 0);
  const listed = JSON.parse(jsonLogs.join('\n'));
  assert.deepEqual(Object.keys(listed), ['declarations']);
  assert.equal(listed.declarations.length, 3);
  assert.equal(listed.declarations[2].valid, false);

  const humanLogs = [];
  assert.equal(cmdDepsList({ resolved, log: (...a) => humanLogs.push(a.join(' ')) }), 0);
  assert.ok(humanLogs.join('\n').includes('alpha'));
  const empty = mkHub();
  const emptyLogs = [];
  assert.equal(cmdDepsList({ resolved: empty.resolved, log: (...a) => emptyLogs.push(a.join(' ')) }), 0);
  assert.ok(emptyLogs.join('\n').length > 0);
});

test('deps check: temiz + eksik komut/env uyarıları (değerler asla yazılmaz) + --strict exit', () => {
  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta'], agents: ['reviewer'], mcp: ['pgbot'], commands: ['tool-a'], env: ['API_TOKEN_X'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'agents/reviewer.md': '---\nname: reviewer\ndescription: R\n---\nBody\n',
    'mcp/pgbot.json': { command: 'npx', args: ['-y', 'pkg'] },
  });
  const clean = checkDeps({ resolved, env: { API_TOKEN_X: 'super-secret-value' }, commandExists: (cmd) => cmd === 'tool-a' });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.summary, { skillsChecked: 2, declarations: 1, errors: 0, warnings: 0 });
  assert.deepEqual(clean.issues, []);
  assert.ok(!JSON.stringify(clean).includes('super-secret-value'));

  const missing = checkDeps({ resolved, env: {}, commandExists: () => false });
  assert.equal(missing.ok, true);
  assert.deepEqual(missing.summary, { skillsChecked: 2, declarations: 1, errors: 0, warnings: 2 });
  assert.deepEqual(missing.issues.map((i) => i.code), ['deps.command-not-found', 'deps.env-missing']);
  assert.ok(missing.issues.every((i) => i.severity === 'warn'));
  assert.ok(missing.issues.some((i) => i.message.includes('tool-a')));
  assert.ok(missing.issues.some((i) => i.message.includes('API_TOKEN_X')));

  const logs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => false, log: (...a) => logs.push(a.join(' ')) }), 0);
  const strictLogs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => false, strict: true, log: (...a) => strictLogs.push(a.join(' ')) }), 1);
  const jsonLogs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => false, json: true, log: (...a) => jsonLogs.push(a.join(' ')) }), 0);
  assert.deepEqual(Object.keys(JSON.parse(jsonLogs.join('\n'))).sort(), ['issues', 'ok', 'summary']);
});

test('deps check: eksik skill/agent/mcp, döngü, bozuk deps.json, exit 1', () => {
  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta', 'ghost'], agents: ['nope-agent'], mcp: ['nope-mcp'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, skills: ['gamma'] },
    'skills/gamma/SKILL.md': SKILL('gamma'),
    'skills/gamma/deps.json': { version: 1, skills: ['beta'] },
    'skills/broken/deps.json': '{bad json',
  });
  const res = checkDeps({ resolved, env: {}, commandExists: () => true });
  assert.equal(res.ok, false);
  assert.equal(res.summary.skillsChecked, 4);
  assert.equal(res.summary.declarations, 3);
  assert.equal(res.summary.errors, 5);
  assert.equal(res.summary.warnings, 0);
  const byCode = (code) => res.issues.filter((i) => i.code === code);
  assert.equal(byCode('deps.invalid').length, 1);
  assert.equal(byCode('deps.missing-skill')[0].skill, 'alpha');
  assert.equal(byCode('deps.missing-skill')[0].target, 'ghost');
  assert.equal(byCode('deps.missing-agent')[0].target, 'nope-agent');
  assert.equal(byCode('deps.missing-mcp')[0].target, 'nope-mcp');
  const cyc = byCode('deps.cycle')[0];
  assert.equal(cyc.skill, 'beta');
  assert.equal(cyc.target, 'beta -> gamma -> beta');
  assert.ok(cyc.message.includes('beta -> gamma -> beta'));
  assert.ok(res.issues.every((i) => i.severity === 'error'));

  const logs = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => true, json: true, log: (...a) => logs.push(a.join(' ')) }), 1);
  const parsed = JSON.parse(logs.join('\n'));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.summary.errors, 5);

  const human = [];
  assert.equal(cmdDepsCheck({ resolved, env: {}, commandExists: () => true, log: (...a) => human.push(a.join(' ')) }), 1);
  assert.ok(human.join('\n').includes('deps.cycle'));
});

test('deps tree: geçişli kapanış, sıralama, eksik/döngü/bozuk, not-found', () => {
  const { resolved } = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta'], agents: ['reviewer'], mcp: ['pgbot'], commands: ['gh'], env: ['TOKEN_X'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, skills: ['gamma'], commands: ['jq'], env: ['BETA_ENV'] },
    'skills/gamma/SKILL.md': SKILL('gamma'),
    'agents/reviewer.md': '---\nname: reviewer\ndescription: R\n---\nBody\n',
    'mcp/pgbot.json': { command: 'npx', args: ['-y', 'pkg'] },
  });
  const tree = depsTree({ resolved, skill: 'alpha' });
  assert.deepEqual(tree, {
    skill: 'alpha', skills: ['gamma', 'beta'],
    agents: ['reviewer'], mcp: ['pgbot'], commands: ['gh', 'jq'], env: ['BETA_ENV', 'TOKEN_X'],
    missing: [], cycles: [], invalid: [], ok: true,
  });

  const logs = [];
  assert.equal(cmdDepsTree({ skill: 'alpha', resolved, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  assert.deepEqual(JSON.parse(logs.join('\n')), tree);
  const human = [];
  assert.equal(cmdDepsTree({ skill: 'alpha', resolved, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes('gamma'));

  assert.throws(() => depsTree({ resolved, skill: 'nope' }), (e) => e.code === 'DEPS_NOT_FOUND');
  assert.throws(() => depsTree({ resolved, skill: '../evil' }), (e) => e.code === 'DEPS_NOT_FOUND');
  const errLogs = [];
  assert.equal(cmdDepsTree({ skill: '../evil', resolved, errorLog: (...a) => errLogs.push(a.join(' ')) }), 1);
  assert.ok(errLogs.length > 0);

  const bad = mkHub({
    'skills/alpha/deps.json': { version: 1, skills: ['beta', 'ghost'], agents: ['nope-agent'], mcp: ['nope-mcp'] },
    'skills/beta/SKILL.md': SKILL('beta'),
    'skills/beta/deps.json': { version: 1, skills: ['alpha', 'gamma'] },
    'skills/gamma/SKILL.md': SKILL('gamma'),
    'skills/gamma/deps.json': '{bad json',
  });
  const badTree = depsTree({ resolved: bad.resolved, skill: 'alpha' });
  assert.equal(badTree.ok, false);
  assert.deepEqual(badTree.cycles, [['alpha', 'beta', 'alpha']]);
  assert.deepEqual(badTree.missing, [
    { from: 'alpha', type: 'agent', name: 'nope-agent' },
    { from: 'alpha', type: 'mcp', name: 'nope-mcp' },
    { from: 'alpha', type: 'skill', name: 'ghost' },
  ]);
  assert.equal(badTree.invalid.length, 1);
  assert.equal(badTree.invalid[0].skill, 'gamma');
  const badLogs = [];
  assert.equal(cmdDepsTree({ skill: 'alpha', resolved: bad.resolved, json: true, log: (...a) => badLogs.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(badLogs.join('\n')).ok, false);
});
```

```js
'use strict';
// test/version.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { resolveConfig, parseSemver, compareSemver, getVersionInfo, cmdVersion } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-ver-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(hubCfg) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  write(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en' }));
  if (hubCfg !== undefined) write(path.join(hub, 'hub.json'), JSON.stringify(hubCfg));
  return resolveConfig({ homeDir: home });
}
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

test('semver yardımcıları: parseSemver + compareSemver', () => {
  assert.deepEqual(parseSemver('1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseSemver('0.1.0'), [0, 1, 0]);
  assert.equal(parseSemver('1.2'), null);
  assert.equal(parseSemver('v1.2.3'), null);
  assert.equal(parseSemver('1.2.x'), null);
  assert.equal(parseSemver(''), null);
  assert.equal(compareSemver('0.1.0', '0.1.1'), -1);
  assert.equal(compareSemver('0.1.1', '0.1.0'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.10.0', '1.2.0'), 1);
  assert.equal(compareSemver('bad', '1.0.0'), null);
  assert.equal(compareSemver('1.0.0', 'bad'), null);
});

test('version: CLI sürümü + hub minCliVersion uyumluluğu, JSON/human, exit kodları', () => {
  const none = mkHub();
  const info0 = getVersionInfo({ resolved: none });
  assert.equal(info0.name, 'wise-skill-hub');
  assert.equal(info0.version, pkg.version);
  assert.equal(info0.node, process.version);
  assert.deepEqual(info0.hub, { minCliVersion: null, compatible: true });

  const ok = mkHub({ minCliVersion: '0.0.1' });
  const info1 = getVersionInfo({ resolved: ok });
  assert.deepEqual(info1.hub, { minCliVersion: '0.0.1', compatible: true });
  const logs = [];
  assert.equal(cmdVersion({ resolved: ok, json: true, log: (...a) => logs.push(a.join(' ')) }), 0);
  const parsed = JSON.parse(logs.join('\n'));
  assert.deepEqual(Object.keys(parsed).sort(), ['hub', 'name', 'node', 'version']);
  assert.equal(parsed.hub.compatible, true);

  const human = [];
  assert.equal(cmdVersion({ resolved: ok, log: (...a) => human.push(a.join(' ')) }), 0);
  assert.ok(human.join('\n').includes(pkg.version));

  const tooNew = mkHub({ minCliVersion: '99.0.0' });
  const info2 = getVersionInfo({ resolved: tooNew });
  assert.deepEqual(info2.hub, { minCliVersion: '99.0.0', compatible: false });
  const logs2 = [];
  assert.equal(cmdVersion({ resolved: tooNew, json: true, log: (...a) => logs2.push(a.join(' ')) }), 1);
  assert.equal(JSON.parse(logs2.join('\n')).hub.compatible, false);
  const human2 = [];
  assert.equal(cmdVersion({ resolved: tooNew, log: (...a) => human2.push(a.join(' ')) }), 1);
  assert.ok(human2.join('\n').includes('99.0.0'));

  const invalid = mkHub({ minCliVersion: 'v1' });
  const info3 = getVersionInfo({ resolved: invalid });
  assert.deepEqual(info3.hub, { minCliVersion: 'v1', compatible: false });
  const human3 = [];
  assert.equal(cmdVersion({ resolved: invalid, log: (...a) => human3.push(a.join(' ')) }), 1);
  assert.ok(human3.join('\n').includes('v1'));
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/deps.test.js test/version.test.js` → export'lar yok → FAIL.

- [ ] **Step 3: `src/deps.js`, `src/version.js` yaz; `src/messages.js` ve `wise-skill-hub.js` güncelle**

Interfaces'teki kurallara göre implement et. Dikkat:
- `depsTree`'de `../evil` gibi isimler `isValidName` ile reddedilsin; hata kodu `DEPS_NOT_FOUND` (cmd `deps.notFound` basar).
- `checkDeps`'te `commandExists` verilmezse `resolveExecutable(cmd, { env, platform })` kullan; env değeri hiçbir yerde mesaja/JSON'a yazılmasın.
- `version.js` `package.json`'ı `path.join(__dirname, '..', 'package.json')` üzerinden okusun (repo ve paket içinde mevcut).
- `messages.js` anahtarlarını hem `en` hem `tr` ekle (mevcut anahtar eşitliği testi vardır).
- `wise-skill-hub.js`'e require + re-export ekle; main switch/HELP/RESOLVED_COMMANDS'e DOKUNMA (Task 2).

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → mevcut testler + `test/deps.test.js` (4 test) + `test/version.test.js` (2 test) PASS.

- [ ] **Step 5: Commit**

```
git add src/deps.js src/version.js src/messages.js wise-skill-hub.js test/deps.test.js test/version.test.js
git commit -m "feat: dependency declarations + version check engine"
```

---

### Task 2: CLI (`version`, `deps`) + dokümanlar

**Files:**
- Modify: `wise-skill-hub.js` (`RESOLVED_COMMANDS`'a `version`, `deps`; main case'leri; HELP_EN/HELP_TR satırları; Task 1 export'ları doğrulanır)
- Modify: `test/cli.test.js` (yeni test)
- Modify: `README.md`, `README.tr.md`, `skill/wise-skill-hub/SKILL.md`, `skill/wise-skill-hub/SKILL.tr.md`, `docs/report.md`, `docs/report.tr.md`

**Interfaces:**
- Consumes: `cmdVersion` (version.js), `cmdDepsList/Check/Tree` (deps.js).
- Produces:
  - `wise-skill-hub.js`: `RESOLVED_COMMANDS.add('version')`, `RESOLVED_COMMANDS.add('deps')`; main:
    - `case 'version': return await versionMod.cmdVersion({ resolved, json: !!flags.json });`
    - `case 'deps'`: `list` → `cmdDepsList({ resolved, json: !!flags.json })`; `check` → `cmdDepsCheck({ resolved, strict: !!flags.strict, json: !!flags.json })`; `tree` → `rest[1]` yoksa `usage('wise-skill-hub deps tree <skill> [--json]')` + 1, varsa `cmdDepsTree({ skill: rest[1], resolved, json: !!flags.json })`; diğer → `usage('wise-skill-hub deps <list|check|tree> ...')` + 1.
  - HELP_EN satırları:
    ```
      wise-skill-hub version [--json]        Print CLI version and check hub minCliVersion compatibility
      wise-skill-hub deps list [--json]      List skill dependency declarations (deps.json)
      wise-skill-hub deps check [--strict] [--json]  Check hub refs, cycles, PATH commands and env names (--strict fails on warnings)
      wise-skill-hub deps tree <skill> [--json]  Show transitive dependencies for a skill
    ```
  - HELP_TR satırları (Türkçe karşılıkları; komut adları aynı).
  - Docs: README.md/README.tr.md highlights + komut tablosu satırları + dil satırına `version`, `deps` + "Dependencies and version (`deps`, `version`)" / "Bağımlılıklar ve sürüm (`deps`, `version`)" bölümü (`deps.json` örneği/alan tablosu, `deps list/check/tree`, `--strict`/exit kodları, JSON sözleşmeleri, env değerlerinin asla yazdırılmadığı, `hub.json` `minCliVersion` + `version` davranışı); SKILL.md/SKILL.tr.md tablo satırları + kural 14 (deps check/tree salt-okunur; env değeri asla yazdırılmaz/kurulmaz; `version` uyumsuzsa exit 1; otomatik kurulum yok); report.md/report.tr.md bölüm + `deps.js`/`version.js` mimari satırları + kalite katmanı + test sayısı güncel + bilinen sınırlar (opt-in deps.json, semver aralığı yok, otomatik kurulum yok).

- [ ] **Step 1: Başarısız testi ekle — `test/cli.test.js`**

```js
test('CLI version + deps: version --json, deps list/check/tree, --strict, exit kodları, help', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-deps-'));
  const hub = path.join(home, 'hub');
  const w = (rel, c) => { const f = path.join(hub, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof c === 'string' ? c : JSON.stringify(c, null, 2)); };
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en' }));
  w('hub.json', { minCliVersion: '0.0.1' });
  w('skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Alpha\n---\n\nBody\n');
  w('skills/alpha/deps.json', { version: 1, skills: ['beta'], commands: ['definitely-not-a-real-cmd-xyz'], env: ['WSH_DEFINITELY_MISSING_ENV'] });
  w('skills/beta/SKILL.md', '---\nname: beta\ndescription: Beta\n---\n\nBody\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.WSH_DEFINITELY_MISSING_ENV;
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env });

  const ver = run('version', '--json');
  assert.equal(ver.status, 0, ver.stderr);
  const vinfo = JSON.parse(ver.stdout);
  assert.equal(vinfo.name, 'wise-skill-hub');
  assert.equal(vinfo.hub.compatible, true);
  assert.equal(vinfo.hub.minCliVersion, '0.0.1');

  const list = run('deps', 'list', '--json');
  assert.equal(list.status, 0, list.stderr);
  const listed = JSON.parse(list.stdout);
  assert.equal(listed.declarations.length, 1);
  assert.equal(listed.declarations[0].skill, 'alpha');
  assert.deepEqual(listed.declarations[0].deps.skills, ['beta']);

  const check = run('deps', 'check', '--json');
  assert.equal(check.status, 0, check.stderr);
  const checked = JSON.parse(check.stdout);
  assert.equal(checked.ok, true);
  assert.equal(checked.summary.warnings, 2);

  assert.equal(run('deps', 'check', '--strict').status, 1);

  const tree = run('deps', 'tree', 'alpha', '--json');
  assert.equal(tree.status, 0, tree.stderr);
  const treeRes = JSON.parse(tree.stdout);
  assert.deepEqual(treeRes.skills, ['beta']);
  assert.equal(treeRes.ok, true);

  assert.equal(run('deps', 'tree').status, 1);
  assert.equal(run('deps', 'tree', 'nope').status, 1);
  assert.equal(run('deps', 'nope').status, 1);
  const help = run('--help');
  assert.ok(help.stdout.includes('deps check'));
  assert.ok(help.stdout.includes('version'));

  fs.writeFileSync(path.join(hub, 'hub.json'), JSON.stringify({ minCliVersion: '99.0.0' }));
  assert.equal(run('version').status, 1);
});
```

- [ ] **Step 2: Testi çalıştır — FAIL bekleniyor**

Run: `node --test test/cli.test.js` → `version`/`deps` bilinmeyen komut → FAIL.

- [ ] **Step 3: `wise-skill-hub.js`, README*, SKILL*, report* güncelle**

Interfaces'teki gibi. Report test sayısını `npm test` sonucundaki güncel sayıyla yaz. `SKILL.md`/`SKILL.tr.md` yalnız repo dosyası olarak güncellenir (gerçek HOME'a kopyalama yok).

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS; `node wise-skill-hub.js --help` `version` ve `deps` satırlarını gösterir.

- [ ] **Step 5: Commit**

```
git add wise-skill-hub.js test/cli.test.js README.md README.tr.md skill/wise-skill-hub/SKILL.md skill/wise-skill-hub/SKILL.tr.md docs/report.md docs/report.tr.md
git commit -m "feat: version + deps CLI + docs"
```

---

## Self-Review Notları

- **Spec kapsaması:** `deps.json` şema/doğrulama/normalizasyon, `deps list/check/tree`, eksik referans/döngü/PATH/env kontrolleri, `--strict`/exit kodları, env gizliliği, `version` + `minCliVersion`, tr/en, dokümanlar. Kapsam dışı: otomatik kurulum, semver aralıkları, agent deps, setup resolver.
- **Tip tutarlılığı:** `validateDeps → {ok, deps|error}`; `collectDeps → entry[]`; `checkDeps → {summary, issues, ok}`; `depsTree → {skill, skills, agents, mcp, commands, env, missing, cycles, invalid, ok}`; `getVersionInfo → {name, version, node, hub:{minCliVersion, compatible}}`; cmd'ler `number`.
- **Proportion:** Plan spec'e uygun; Task 1 motor+komut+testler (2 modül), Task 2 CLI+dokümanlar. Testler tmp HOME kullanır; gerçek kullanıcı HOME'una dokunulmaz.
