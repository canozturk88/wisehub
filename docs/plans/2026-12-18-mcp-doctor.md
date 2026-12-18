# MCP Doctor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `wise-skill-hub mcp list|doctor|test` komutlarını eklemek: hub MCP tanımları ve harness MCP yapılandırmaları için statik sağlık kontrolü + `--live` ile gerçek initialize/tools/list probu (secret redaksiyonlu).

**Architecture:** `src/mcp-doctor.js` statik motoru ve komut sarmalayıcılarını (`resolveExecutable`, `redactUrl`, `isValidHttpUrl`, `runMcpDoctor`, `cmdMcpList`, `cmdMcpDoctor`, `cmdMcpTest`) barındırır. `src/mcp-probe.js` bağımsız canlı probu (stdio NDJSON JSON-RPC + HTTP/SSE) sağlar; `cmdMcpTest` bunu `probeImpl` enjeksiyonuyla çağırır. CLI `wise-skill-hub.js`'teki `mcp` alt komutlarıyla bağlanır; mesajlar `messages.js` tr/en, dokümanlar README/SKILL/report.

**Tech Stack:** Node.js ≥ 18, CommonJS, sıfır npm bağımlılığı, `node:test` + `node:assert`, gömülü `child_process`/`fs`/`path`/`http`/`fetch`/`crypto`.

**Spec:** `docs/specs/2026-12-18-mcp-doctor-design.md`

## Global Constraints

- Sıfır npm bağımlılığı; yalnız Node gömülü modülleri. CommonJS; Node ≥ 18; Windows + macOS + Linux; yollar `path.join`.
- Statik varsayılan: `mcp list`/`mcp doctor`/`mcp test` (bayraksız) ağa çıkmaz, süreç başlatmaz. Yalnız `mcp test --live` süreç/HTTP açar.
- **Secret güvenliği:** env değerleri, header değerleri, sunucu stderr'i asla yazılmaz; env yalnız adlarıyla görünür. `redactSecrets` bilinen hassas değerleri (uzunluk ≥ 3) hata metinlerinde `***` yapar. URL gösterimi userinfo/query/fragment'sız.
- Issue şekli: `{ severity: 'error'|'warn'|'info', code, message }`; sunucu kaydı: `{ name, source, transport, status, issues }`; `status = error varsa failed, değilse warn varsa warning, değilse healthy`. Sunucu sıralaması: status (failed→warning→healthy), `source`, `name`. Issue sıralaması severity error→warn→info.
- `--json` modunda stdout yalnız JSON içerir. Exit: `mcp doctor` failed>0 → 1; `mcp test` sunucu failed ise 1; diğer 0 (usage/not-found/timeout doğrulama hataları 1).
- Mesajlar `messages.js` en+tr (anahtar eşitliği testi korur); issue kodları stabil İngilizce.
- Test komutu `npm test` → `node --test`; her task sonunda tüm suite yeşil + commit. Testler tmp HOME/hub ve gömülü fake sunucular kullanır; gerçek kullanıcı HOME'unda mcp/site/init çalıştırılmaz.
- Kapsam dışı: tool çağırma, paket indirme doğrulaması, otomatik düzeltme, Security Scanner.

## Review Focus

Spec'in ima ettiği ama task'ların doğrudan kapsamadığı, kullanıcıyı en çok ısıracak 5 durum (her biri ilgili task'a test olarak eklendi):

1. **Secret sızıntısı yasağı:** env değerleri, header değerleri ve sunucu hata mesajına yansıyan secret'lar hiçbir insan/JSON çıktısında ve `mcp test --live` hata metninde görünmez (`***`) — Task 1 + Task 2 + Task 3 testi.
2. **Statik mod yan etkisizliği:** `mcp list` / `mcp doctor` / `mcp test` (bayraksız) hiçbir süreç başlatmaz, ağ çağrısı yapmaz; yalnız `--live` probu çalışır — Task 1 + Task 3 testi (probeImpl çağrılmadığı doğrulanır).
3. **Timeout / asılı süreç:** yanıt vermeyen stdio veya HTTP sunucusu `--timeout` içinde başarısız olur, alt süreç kapatılır, test/CLI asılı kalmaz — Task 2 testi.
4. **Platform executable çözümleme:** Windows (`PATHEXT`, `.cmd/.exe`) ve Unix (`X_OK`) PATH taraması; boşluklu/eksik komutlar; mutlak yol — Task 1 testi.
5. **Bozuk/eksik girdiler:** bozuk harness MCP config JSON'u, geçersiz sunucu girdisi, boş hub, olmayan `mcp test` adı, geçersiz `--timeout` — çökmeden net hata/issue + doğru exit kodu — Task 1 + Task 3 testi.

---

### Task 1: Statik motor + `mcp list` + `mcp doctor` (`src/mcp-doctor.js`)

**Files:**
- Create: `src/mcp-doctor.js`
- Create: `test/mcp-doctor.test.js`
- Modify: `src/messages.js` (`mcp.*` anahtarları en+tr)
- Modify: `wise-skill-hub.js` (re-export: `resolveExecutable, redactUrl, isValidHttpUrl, runMcpDoctor, cmdMcpList, cmdMcpDoctor`; CLI wiring Task 3'te)

**Interfaces:**
- Consumes: `resolveConfig` (config.js), `resolveHarnesses` (harnesses.js), `loadJsonFile` (config.js), `stripMcpDef`, `expandMcpEnv`, `readMcpConfig` (mcp.js), `readSetupFile` (setups.js), `t` (messages.js).
- Produces:
  - `resolveExecutable(command, { env = process.env, platform = process.platform } = {}) → string|null`:
    - string değil/boşsa null. Yol ayırıcı içeriyorsa (`/` veya `\`): doğrudan dosya; Windows'ta (`platform==='win32'`) PATHEXT uzantıları da denenir. Aksi halde `PATH` değeri (`env.PATH`/`env.Path`/`env.path`) `path.delimiter` ile bölünür; Windows'ta her dizinde komut + `PATHEXT` (varsayılan `.COM;.EXE;.BAT;.CMD`) uzantıları (mevcut uzantılıysa önce kendisi), Unix'te `<dir>/<command>` dosyası `fs.accessSync(p, fs.constants.X_OK)` ile kontrol edilir. İlk bulunan tam yol döner.
  - `redactUrl(raw) → string`: `new URL(raw)` başarılıysa `${protocol}//${host}${pathname}` (userinfo/query/hash atılır); değilse `String(raw)` üzerinden `?`/`#` sonrası kesilir.
  - `isValidHttpUrl(raw) → boolean`: `new URL(raw)` ve `protocol` `http:`/`https:`.
  - `runMcpDoctor({ resolved = resolveConfig(), env = process.env } = {}) → { summary, servers }`:
    - `lang = resolved.config.lang || 'en'`; mesajlar `t(lang, 'mcp.issue.<code>', params)`.
    - **Hub tanımları** (`resolved.paths.mcpDir` altındaki `*.json`, ad sıralı):
      - `loadJsonFile` hata → `mcp.invalid` error (detay: error); transport `unknown`; devam.
      - `stripMcpDef(value)` throw → `mcp.invalid` error; transport `unknown`.
      - Geçerliyse transport = `server.url ? 'http' : 'stdio'`; `rawDef.description` non-empty string değilse `mcp.no-description` warn.
      - `expandMcpEnv(server, env).missing` boş değilse → `mcp.env-missing` error (message yalnız değişken adlarını içerir).
      - stdio: `resolveExecutable(server.command, { env }) === null` → `mcp.command-not-found` error (message komut adını içerir).
      - http: `!isValidHttpUrl(server.url)` → `mcp.invalid-url` error; değilse `new URL(server.url).protocol === 'http:'` → `mcp.insecure-url` warn.
    - **Harness yapılandırmaları:** `resolveHarnesses({ config: resolved.config, paths: resolved.paths, homeDir: resolved.paths.home, legacy: resolved.legacy })`; `enabled` ve `mcp && mcp.format === 'json'` olanlar:
      - `readMcpConfig(h.mcp.configPath)`: `!ok` → sentetik kayıt `{ name: h.id, source: h.id, transport: 'config', status: 'failed', issues: [{ severity:'error', code:'harness.mcp-config-invalid', message }] }`; devam.
      - Config yoksa (`exists:false`) → atla. `keyPath` boyunca konteyner: yoksa/null → atla; plain object değilse `harness.mcp-config-invalid` error kaydı; değilse `Object.entries(container)` ad sıralı:
        - Girdi plain object değilse ya da ne non-empty string `command` ne non-empty string `url` yoksa → `harness.mcp-server-invalid` error; devam.
        - transport = `url ? 'http' : 'stdio'`; `expandMcpEnv(entry, env).missing` → `mcp.env-missing` error; stdio command çözülemezse `mcp.command-not-found` error; http URL geçersizse `mcp.invalid-url` error, `http:` ise `mcp.insecure-url` warn. (Configured girdilerde `mcp.no-description` kontrolü yok.)
    - Kayıtlar: `name`, `source` (`'hub'` veya harness id), `transport`, `status`, `issues` (issue'lar severity sırasına göre). Sıralama: status `failed=0, warning=1, healthy=2`, sonra `source`, `name`.
    - `summary = { healthy: N, warning: N, failed: N, servers: toplam }`.
  - `cmdMcpList({ resolved = resolveConfig(), json = false, log = console.log } = {}) → number`:
    - Hub `mcp/*.json` geçerli (`stripMcpDef`) tanımları için kayıt: `{ name, transport, command: server.command || null, url: server.url ? redactUrl(server.url) : null, envVars, description, referencedBy }`.
      - `envVars`: `server.env` değerleri ve `server.headers` değerlerindeki `${VAR}` adları (expandMcpEnv'yi boş env ile çağırıp missing listesi alınabilir; benzersiz, sıralı).
      - `referencedBy`: `resolved.paths.setupsDir` geçerli setup'larından (`readSetupFile(file,{expectedName})`, hatalar yok sayılır) `setup.mcp` içinde bu adı içeren setup adları, sıralı.
    - `json === true` → yalnız `log(JSON.stringify({ servers }, null, 2))`; değilse her sunucu için satır (`name [transport] target env: A,B setups: x,y — description`; boş alanlar atlanır) veya boşsa boş mesajı (`mcp.listEmpty`). Return 0.
  - `cmdMcpDoctor({ resolved = resolveConfig(), json = false, log = console.log } = {}) → number`:
    - `res = runMcpDoctor({ resolved })`; `json` → yalnız `log(JSON.stringify(res, null, 2))`; değilse başlık (`mcp.doctorHeader`), her sunucu için `  name [source]  STATUS` (status büyük harf: HEALTHY/WARNING/FAILED), issue satırları `    ✗/⚠ [code] message`, boşsa `mcp.noServers`, sonra özet satırı (`mcp.doctorSummary` healthy/warning/failed). Return `res.summary.failed > 0 ? 1 : 0`.

- [ ] **Step 1: Başarısız testleri yaz — `test/mcp-doctor.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  resolveExecutable, redactUrl, isValidHttpUrl, runMcpDoctor, cmdMcpList, cmdMcpDoctor, resolveConfig,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-mcpdoc-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2)); }
function mkHome({ mcp = {}, setups = {}, claudeConfig = null, homeDirs = ['.claude'] } = {}) {
  const home = tmpdir();
  for (const d of homeDirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company }, lang: 'en' });
  for (const [n, v] of Object.entries(mcp)) writeJson(path.join(company, 'mcp', `${n}.json`), v);
  for (const [n, v] of Object.entries(setups)) writeJson(path.join(company, 'setups', `${n}.json`), v);
  if (claudeConfig !== null) writeJson(path.join(home, '.claude.json'), claudeConfig);
  return resolveConfig({ homeDir: home });
}

test('resolveExecutable: PATH (PATHEXT) + mutlak yol + bulunamayan', () => {
  const dir = tmpdir();
  const platform = process.platform === 'win32' ? 'win32' : 'linux';
  const name = platform === 'win32' ? 'mytool' : 'mytool';
  const file = path.join(dir, platform === 'win32' ? 'mytool.cmd' : 'mytool');
  fs.writeFileSync(file, platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n');
  if (platform !== 'win32') fs.chmodSync(file, 0o755);
  const env = { PATH: dir, PATHEXT: '.EXE;.CMD;.BAT' };
  assert.equal(resolveExecutable('mytool', { env, platform }), file);
  assert.equal(resolveExecutable(process.execPath, { env: {}, platform }), process.execPath);
  assert.equal(resolveExecutable('kesinlikle-yok-boyle-bir-komut-xyz', { env, platform }), null);
  assert.equal(resolveExecutable('', { env, platform }), null);
});

test('redactUrl / isValidHttpUrl: kullanıcı+query gizlenir, şema kontrolü', () => {
  assert.equal(redactUrl('https://user:pass@mcp.example.com:8443/v1/mcp?token=abc#x'), 'https://mcp.example.com:8443/v1/mcp');
  assert.equal(isValidHttpUrl('https://mcp.example.com/v1'), true);
  assert.equal(isValidHttpUrl('ftp://x'), false);
  assert.equal(isValidHttpUrl('not a url'), false);
});

test('runMcpDoctor: hub tanımları — env-missing (secret sızmaz), command-not-found, url/insecure/description', () => {
  const r = mkHome({
    mcp: {
      good: { command: 'node', args: ['server.js'], description: 'Good server' },
      missingEnv: { command: 'node', env: { API_KEY: '${SECRET_TOKEN_X}' }, description: 'Needs token' },
      nocmd: { command: 'kesinlikle-yok-boyle-bir-komut-xyz', args: [], description: 'No cmd' },
      badurl: { url: 'not a url', description: 'Bad url' },
      insecure: { url: 'http://mcp.example.com/mcp', description: 'Plain http' },
      nodesc: { command: 'node', args: [] },
      broken: { description: 'only meta' },
    },
    setups: { s1: { name: 's1', description: 'S', recommendedBy: 'ali', tags: ['x'], skills: [], agents: [], mcp: ['good'] } },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = runMcpDoctor({ resolved: r, env });
  const by = Object.fromEntries(res.servers.map(s => [s.name, s]));
  assert.equal(by.good.status, 'healthy');
  assert.equal(by.missingEnv.status, 'failed');
  assert.ok(by.missingEnv.issues.some(i => i.code === 'mcp.env-missing' && i.severity === 'error' && i.message.includes('SECRET_TOKEN_X')));
  assert.equal(by.nocmd.status, 'failed');
  assert.ok(by.nocmd.issues.some(i => i.code === 'mcp.command-not-found'));
  assert.ok(by.badurl.issues.some(i => i.code === 'mcp.invalid-url'));
  assert.equal(by.insecure.status, 'warning');
  assert.ok(by.insecure.issues.some(i => i.code === 'mcp.insecure-url' && i.severity === 'warn'));
  assert.equal(by.nodesc.status, 'warning');
  assert.ok(by.nodesc.issues.some(i => i.code === 'mcp.no-description'));
  assert.equal(by.broken.status, 'failed');
  assert.ok(by.broken.issues.some(i => i.code === 'mcp.invalid'));
  assert.equal(by.broken.transport, 'unknown');
  assert.deepEqual(res.summary, { healthy: 1, warning: 2, failed: 4, servers: 7 });
  assert.deepEqual(res.servers.map(s => s.status), ['failed', 'failed', 'failed', 'failed', 'warning', 'warning', 'healthy']);
  // secret değeri sonuçta yok (yalnız adı var)
  assert.ok(!JSON.stringify(res).includes('super-secret-value'));
});

test('runMcpDoctor: harness config (claude) — healthy/failed sunucular, bozuk config, placeholder env', () => {
  const r = mkHome({
    mcp: {},
    claudeConfig: { mcpServers: {
      exa: { type: 'http', url: 'https://mcp.exa.ai/mcp' },
      local: { command: 'node', args: ['x.js'], env: { TOKEN: '${MISSING_TOK}' } },
      brokenEntry: { description: 'no command or url' },
    } },
  });
  const env = { PATH: process.env.PATH || process.env.Path, PATHEXT: process.env.PATHEXT };
  const res = runMcpDoctor({ resolved: r, env });
  const byName = Object.fromEntries(res.servers.map(s => [`${s.source}:${s.name}`, s]));
  assert.equal(byName['claude:exa'].status, 'healthy');
  assert.equal(byName['claude:exa'].transport, 'http');
  assert.ok(byName['claude:local'].issues.some(i => i.code === 'mcp.env-missing'));
  assert.ok(byName['claude:brokenEntry'].issues.some(i => i.code === 'harness.mcp-server-invalid'));

  const r2 = mkHome({ mcp: {}, claudeConfig: null });
  fs.writeFileSync(path.join(r2.paths.home, '.claude.json'), '{ bozuk');
  const res2 = runMcpDoctor({ resolved: r2, env });
  const cfgEntry = res2.servers.find(s => s.transport === 'config' && s.source === 'claude');
  assert.ok(cfgEntry && cfgEntry.status === 'failed');
  assert.ok(cfgEntry.issues.some(i => i.code === 'harness.mcp-config-invalid'));
});

test('cmdMcpList + cmdMcpDoctor: çıktı, JSON sözleşmesi, exit kodları, env değerleri yok', () => {
  const r = mkHome({
    mcp: {
      a: { command: 'node', args: ['x.js'], env: { TOKEN: '${MY_TOKEN}' }, description: 'A server' },
      b: { url: 'https://mcp.example.com/v1?k=v', description: 'B server' },
      zbroken: { description: 'bad' },
    },
    setups: { s1: { name: 's1', description: 'S', recommendedBy: 'ali', tags: ['x'], skills: [], agents: [], mcp: ['a'] } },
  });
  const out = [];
  assert.equal(cmdMcpList({ resolved: r, log: (...x) => out.push(x.join(' ')) }), 0);
  const text = out.join('\n');
  assert.ok(text.includes('a') && text.includes('MY_TOKEN') && text.includes('s1'));
  assert.ok(!text.includes('${MY_TOKEN}'), 'env değeri/placeholder değil ad görünür');
  const j = [];
  assert.equal(cmdMcpList({ resolved: r, json: true, log: (...x) => j.push(x.join(' ')) }), 0);
  const parsed = JSON.parse(j.join('\n'));
  assert.deepEqual(parsed.servers.map(s => s.name), ['a', 'b']);
  assert.equal(parsed.servers[0].transport, 'stdio');
  assert.deepEqual(parsed.servers[0].envVars, ['MY_TOKEN']);
  assert.deepEqual(parsed.servers[0].referencedBy, ['s1']);
  assert.equal(parsed.servers[1].url, 'https://mcp.example.com/v1');
  // doctor exit 1 çünkü zbroken failed
  const d = [];
  assert.equal(cmdMcpDoctor({ resolved: r, json: true, log: (...x) => d.push(x.join(' ')) }), 1);
  const rep = JSON.parse(d.join('\n'));
  assert.equal(rep.summary.failed, 1);
  assert.equal(rep.summary.servers, 3);
  const empty = mkHome({ mcp: {} });
  assert.equal(cmdMcpDoctor({ resolved: empty, json: false, log: () => {} }), 0);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/mcp-doctor.test.js` → `resolveExecutable is not a function` → FAIL.

- [ ] **Step 3: `src/mcp-doctor.js` yaz; `src/messages.js`'e `mcp.*` anahtarlarını (en+tr) ekle; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `resolveExecutable, redactUrl, isValidHttpUrl, runMcpDoctor, cmdMcpList, cmdMcpDoctor`.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → mevcut testler + test/mcp-doctor.test.js (5 test) PASS.

- [ ] **Step 5: Commit**

```
git add src/mcp-doctor.js test/mcp-doctor.test.js src/messages.js wise-skill-hub.js
git commit -m "feat: mcp static health engine — mcp list + mcp doctor"
```

---

### Task 2: Canlı prob (`src/mcp-probe.js`) — stdio + HTTP/SSE JSON-RPC

**Files:**
- Create: `src/mcp-probe.js`
- Create: `test/mcp-probe.test.js`
- Modify: `wise-skill-hub.js` (re-export `probeMcpServer`)

**Interfaces:**
- Consumes: yalnız Node gömülü modülleri (`child_process.spawn`, global `fetch`, timers).
- Produces:
  - `probeMcpServer(server, { env = process.env, timeoutMs = 10000, platform = process.platform, spawnImpl, fetchImpl } = {}) → Promise<{ ok: boolean, tools: string[], error: string|null }>`:
    - `server` strip edilmiş + env'i genişletilmiş tanımdır (`{command,args,env}` veya `{url,headers}`).
    - `secrets`: `server.env` ve `server.headers` değerlerindeki string'ler (uzunluk ≥ 3); `redactSecrets(text)` her birini `***` ile değiştirir. Tüm hata metinleri `redactSecrets` sonrası döner. Fonksiyon asla throw etmez; her hata `{ok:false, tools:[], error}`.
    - **stdio** (`server.url` yok):
      - `child = spawnImpl(server.command, Array.isArray(server.args)?server.args:[], { env:{...env, ...(server.env||{})}, stdio:['pipe','pipe','pipe'], shell: platform === 'win32' && !/\.exe$/i.test(server.command) })`. (Windows'ta `npx`/`.cmd` için shell gerekir; mutlak `.exe` yolları boşluk içerebildiğinden shell olmadan başlatılır.)
      - NDJSON: `stdout` buffer'ı `\n` ile satırlara böl; her satır `JSON.parse` (bozuk satır yok sayılır); `msg.id` bekleyen isteklerle eşleştirilir. `notifications/initialized` için id yok.
      - Akış: `initialize` (id 1, params `{protocolVersion:'2024-11-05', capabilities:{}, clientInfo:{name:'wise-skill-hub', version:'0.1.0'}}`) yanıtı → `error` varsa hata `JSON-RPC error: <message>`; `result` yoksa `initialize: invalid response`; sonra `notifications/initialized` yaz; `tools/list` (id 2, params `{}`) yanıtı (hata/`invalid response` kontrolleri) → `tools = Array.isArray(result.tools) ? result.tools.map(x => x && x.name).filter(n => typeof n === 'string') : []`.
      - Toplam `timeoutMs` timeout: `timeout after ${timeoutMs}ms`; child `error` event → mesajı; erken `exit` → `process exited (code ${code})`; her durumda `child.kill()` (try/catch) ve timer temizliği. `stdin` EPIPE hataları yok sayılır.
    - **http** (`server.url` var):
      - `postRpc(body, sessionId)`: `fetchImpl(url, { method:'POST', headers: { 'content-type':'application/json', accept:'application/json, text/event-stream', ...(server.headers||{}), ...(sessionId ? {'mcp-session-id': sessionId} : {}) }, body: JSON.stringify(body), signal })`; `AbortController` + `setTimeout(timeoutMs)` → abort `timeout after ${timeoutMs}ms`.
      - `!res.ok` → `HTTP ${res.status}`. `sessionId = res.headers && typeof res.headers.get === 'function' ? res.headers.get('mcp-session-id') : null`. `content-type` içinde `text/event-stream` varsa gövde metninden SSE `data:` satırları (event blokları) toplanıp JSON parse edilir; beklenen `id`'li JSON-RPC mesajı (veya `error`'lu mesaj) seçilir; değilse `await res.json()`.
      - Akış: initialize (id 1) → doğrula; notifications/initialized POST (best-effort; hata fırlatmayı yut); tools/list (id 2, sessionId header ile) → tools çıkar. Hata durumları `JSON-RPC error: <message>` / `initialize: invalid response` / `HTTP <status>` / timeout.
  - `extractTools` iç yardımcı (export gerekmez).

- [ ] **Step 1: Başarısız testleri yaz — `test/mcp-probe.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const http = require('node:http');
const { probeMcpServer } = require('../wise-skill-hub.js');

const FAKE_STDIO = `const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    if (process.env.FAIL_INIT === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'init failed ' + (process.env.SECRET_TOKEN || '') } }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo' }, { name: 'ping' }] } }) + '\\n');
  }
});
if (process.env.HANG === '1') { /* yanıt yok */ }
`;
function fixtureScript() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-'));
  const f = path.join(dir, 'fake-mcp.js'); fs.writeFileSync(f, FAKE_STDIO);
  return f;
}

test('probeMcpServer stdio: initialize + tools/list başarılı', async () => {
  const script = fixtureScript();
  const r = await probeMcpServer({ command: process.execPath, args: [script], env: {} }, { timeoutMs: 5000 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.tools, ['echo', 'ping']);
  assert.equal(r.error, null);
});

test('probeMcpServer stdio: JSON-RPC error + secret redaksiyonu', async () => {
  const script = fixtureScript();
  const r = await probeMcpServer({ command: process.execPath, args: [script], env: { FAIL_INIT: '1', SECRET_TOKEN: 'supersecret-xyz' } }, { timeoutMs: 5000 });
  assert.equal(r.ok, false);
  assert.ok(r.error.includes('init failed'), r.error);
  assert.ok(!r.error.includes('supersecret-xyz'), 'secret hata metninde sızmadı');
  assert.ok(r.error.includes('***'));
});

test('probeMcpServer stdio: timeout ve olmayan komut', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-probe-'));
  const hang = path.join(dir, 'hang.js');
  fs.writeFileSync(hang, "process.stdin.resume(); setInterval(() => {}, 1000);\n");
  const t0 = Date.now();
  const r = await probeMcpServer({ command: process.execPath, args: [hang], env: {} }, { timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.match(r.error, /timeout/i);
  assert.ok(Date.now() - t0 < 4000, 'zamanında döndü');
  const r2 = await probeMcpServer({ command: 'kesinlikle-yok-boyle-bir-komut-xyz', args: [], env: {} }, { timeoutMs: 1000 });
  assert.equal(r2.ok, false);
  assert.ok(r2.error);
});

function startHttpServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}/mcp` }));
  });
}
function readBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', c => b += c); req.on('end', () => resolve(b)); }); }

test('probeMcpServer http: JSON yanıt + Mcp-Session-Id başlığı', async () => {
  const seen = [];
  const { srv, url } = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    seen.push({ headers: req.headers, body });
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'h', version: '1' } } }));
    } else if (body.method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'search' }] } }));
    } else { res.writeHead(202); res.end(); }
  });
  try {
    const r = await probeMcpServer({ url, headers: {} }, { timeoutMs: 5000 });
    assert.equal(r.ok, true, r.error || '');
    assert.deepEqual(r.tools, ['search']);
    const listReq = seen.find(x => x.body.method === 'tools/list');
    assert.equal(listReq.headers['mcp-session-id'], 'sess-1');
  } finally { await new Promise(res => srv.close(res)); }
});

test('probeMcpServer http: SSE yanıtı + HTTP hata + timeout', async () => {
  const { srv, url } = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } })}\n\n`);
    } else if (body.method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'sse-tool' }] } })}\n\n`);
    } else { res.writeHead(202); res.end(); }
  });
  try {
    const r = await probeMcpServer({ url, headers: {} }, { timeoutMs: 5000 });
    assert.equal(r.ok, true, r.error || '');
    assert.deepEqual(r.tools, ['sse-tool']);
  } finally { await new Promise(res => srv.close(res)); }

  const errSrv = await startHttpServer((req, res) => { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('boom'); });
  try {
    const r = await probeMcpServer({ url: errSrv.url, headers: {} }, { timeoutMs: 1000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /HTTP 500/);
  } finally { await new Promise(res => errSrv.srv.close(res)); }

  const slowSrv = await startHttpServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || '{}');
    if (body.method === 'initialize') { setTimeout(() => { try { res.end('{}'); } catch {} }, 500); }
  });
  try {
    const r = await probeMcpServer({ url: slowSrv.url, headers: {} }, { timeoutMs: 200 });
    assert.equal(r.ok, false);
    assert.match(r.error, /timeout/i);
  } finally { slowSrv.srv.closeAllConnections ? slowSrv.srv.closeAllConnections() : null; await new Promise(res => slowSrv.srv.close(res)); }
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/mcp-probe.test.js` → `probeMcpServer is not a function` → FAIL.

- [ ] **Step 3: `src/mcp-probe.js` yaz; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `probeMcpServer`.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS (stdio timeout testi ~300ms, HTTP timeout ~200ms).

- [ ] **Step 5: Commit**

```
git add src/mcp-probe.js test/mcp-probe.test.js wise-skill-hub.js
git commit -m "feat: mcp live probe — stdio + HTTP/SSE JSON-RPC with secret redaction"
```

---

### Task 3: `cmdMcpTest` + CLI (`mcp` komutları) + dokümanlar

**Files:**
- Modify: `src/mcp-doctor.js` (`cmdMcpTest`; iç tek-sunucu statik kontrolünü `cmdMcpTest` ile paylaş)
- Modify: `src/messages.js` (`mcp.*` komut/çıktı anahtarları en+tr)
- Modify: `wise-skill-hub.js` (`RESOLVED_COMMANDS`'a `mcp`, `VALUE_FLAGS`'e `timeout`, HELP_EN/HELP_TR satırları, main `mcp` case'i, export `cmdMcpTest`)
- Modify: `test/cli.test.js` (yeni testler)
- Modify: `README.md`, `README.tr.md`, `skill/wise-skill-hub/SKILL.md`, `skill/wise-skill-hub/SKILL.tr.md`, `docs/report.md`, `docs/report.tr.md`

**Interfaces:**
- Consumes: `runMcpDoctor` (tek sunucu için statik kontrol yeniden kullanılır), `probeMcpServer` (mcp-probe.js), `stripMcpDef`/`expandMcpEnv`/`loadJsonFile`, `isValidName` (setups.js), `resolveConfig`.
- Produces:
  - `cmdMcpTest({ name, live = false, timeoutMs = 10000, resolved = resolveConfig(), env = process.env, json = false, log = console.log, err = console.error, probeImpl = probeMcpServer } = {}) → Promise<number>`:
    - `lang = resolved.config.lang || 'en'`.
    - `timeoutMs` pozitif tam sayı değilse → `err(t(lang,'mcp.invalidTimeout',{value: timeoutMs}))` + return 1.
    - `!isValidName(name)` veya `<paths.mcpDir>/<name>.json` yoksa → `err(t(lang,'mcp.notFound',{name}))` + return 1.
    - Statik kontrol: hub `mcp/<name>.json` için `runMcpDoctor` ile aynı kurallarla tek kayıt üret (`{ name, source:'hub', transport, status, issues }`; invalid dosya `mcp.invalid`, env-missing, command-not-found, invalid-url, insecure-url, no-description).
    - `livePlanned = live && status !== 'failed'`: geçerliyse:
      - server = `stripMcpDef(value).server`; `ex = expandMcpEnv(server, env)`; `probe = await probeImpl({ ...ex.server, env: ex.server.env || {} }, { env, timeoutMs })` (probeImpl'e genişletilmiş server + host env; `ex.server.env` zaten genişletilmiş değerleri taşır; probe child env'i `{...env, ...server.env}` yapar).
      - `probe.ok` → `liveResult = { ok: true, tools: probe.tools }`; aksi halde `liveResult = { ok:false, tools: [] }` + `issues`'a `{ severity:'error', code:'mcp.live-failed', message: t(lang,'mcp.issue.mcp.live-failed',{detail: probe.error || 'unknown'}) }` ekle ve status'u yeniden hesapla (failed).
    - `live` false ya da statik failed → `liveResult = null`.
    - Sonuç: `{ name, source:'hub', transport, status, issues, live: liveResult }`.
    - `json === true` → yalnız `log(JSON.stringify(result, null, 2))`; değilse:
      - `log(t(lang,'mcp.testHeader',{name, source:'hub'}))` benzeri satır (`name [hub]  STATUS`), issue satırları (`mcp.issueLine`), `liveResult` varsa `ok` ise `mcp.liveTools` (tools: a, b; boşsa `mcp.liveToolsNone`), `log`'lanır.
    - Return `status === 'failed' ? 1 : 0`.
  - `wise-skill-hub.js`:
    - `RESOLVED_COMMANDS.add('mcp')`; `VALUE_FLAGS.add('timeout')`.
    - `main` `case 'mcp'`: `sub = rest[0]`:
      - `'list'` → `mcpDoctor.cmdMcpList({ resolved, json: !!flags.json })`
      - `'doctor'` → `mcpDoctor.cmdMcpDoctor({ resolved, json: !!flags.json })`
      - `'test'`: `rest[1]` yoksa `usage('wise-skill-hub mcp test <name> [--live] [--timeout <ms>] [--json]')` + 1; varsa `timeoutMs`: `flags.timeout === undefined || flags.timeout === false ? 10000 : Number(flags.timeout)`; `return await mcpDoctor.cmdMcpTest({ name: rest[1], live: !!flags.live, timeoutMs, resolved, json: !!flags.json })`.
      - diğer → `usage('wise-skill-hub mcp <list|doctor|test> ...')` + 1.
    - HELP_EN satırları:
      ```
      wise-skill-hub mcp list [--json]       List hub MCP definitions (env names only; values never shown)
      wise-skill-hub mcp doctor [--json]     Static MCP health report (hub definitions + harness configs)
      wise-skill-hub mcp test <name> [--live] [--timeout <ms>] [--json]  Test one MCP server (--live: initialize + tools/list; secret-safe)
      ```
      HELP_TR karşılıkları Türkçe.
    - export'a `cmdMcpTest` ekle.
  - Docs: README.md/README.tr.md komut tablosuna üç `mcp` satırı + "MCP health (`mcp ...`)" bölümü (kontroller, status, `--live` akışı, `--timeout`, secret güvenliği, JSON sözleşmeleri); SKILL.md/SKILL.tr.md satırlar + kural (`--live` süreç başlatır, kullanıcı onayı/isteğiyle; env değerleri yazılmaz); report.md/report.tr.md "What it does" maddesi + test sayısı güncelle.

- [ ] **Step 1: Başarısız testleri ekle — `test/cli.test.js`**

```js
test('CLI mcp: list/doctor/test (statik + canlı stdio) JSON sözleşmesi, exit kodları, secret yok', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-mcp-'));
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'company') }, lang: 'en' });
  const fakeMcp = path.join(home, 'fake-mcp.js');
  fs.writeFileSync(fakeMcp, `const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } }) + '\\n');
  else if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo' }] } }) + '\\n');
});
`);
  writeJson(path.join(home, 'company', 'mcp', 'good.json'), { command: process.execPath, args: [fakeMcp], description: 'Good fake MCP' });
  writeJson(path.join(home, 'company', 'mcp', 'bad.json'), { command: 'node', env: { TOKEN: '${MISSING_VAR_XYZ}' }, description: 'Missing env' });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const list = spawnSync(process.execPath, [BIN, 'mcp', 'list', '--json'], { encoding: 'utf8', env });
  assert.equal(list.status, 0, list.stderr);
  const listJson = JSON.parse(list.stdout);
  assert.deepEqual(listJson.servers.map(s => s.name), ['bad', 'good']);
  assert.deepEqual(listJson.servers[0].envVars, ['MISSING_VAR_XYZ']);
  const doc = spawnSync(process.execPath, [BIN, 'mcp', 'doctor', '--json'], { encoding: 'utf8', env });
  assert.equal(doc.status, 1);
  const docJson = JSON.parse(doc.stdout);
  assert.ok(docJson.summary.failed >= 1);
  assert.ok(docJson.servers.find(s => s.name === 'good').status === 'healthy');
  const testStatic = spawnSync(process.execPath, [BIN, 'mcp', 'test', 'good', '--json'], { encoding: 'utf8', env });
  assert.equal(testStatic.status, 0, testStatic.stderr);
  const ts = JSON.parse(testStatic.stdout);
  assert.equal(ts.status, 'healthy'); assert.equal(ts.live, null);
  const testLive = spawnSync(process.execPath, [BIN, 'mcp', 'test', 'good', '--live', '--timeout', '5000', '--json'], { encoding: 'utf8', env });
  assert.equal(testLive.status, 0, testLive.stderr);
  const tl = JSON.parse(testLive.stdout);
  assert.equal(tl.live.ok, true); assert.deepEqual(tl.live.tools, ['echo']);
  const testBadLive = spawnSync(process.execPath, [BIN, 'mcp', 'test', 'bad', '--live', '--json'], { encoding: 'utf8', env });
  assert.equal(testBadLive.status, 1);
  const tbv = JSON.parse(testBadLive.stdout);
  assert.equal(tbv.live, null);
  assert.ok(tbv.issues.some(i => i.code === 'mcp.env-missing'));
  const badTimeout = spawnSync(process.execPath, [BIN, 'mcp', 'test', 'good', '--timeout', 'abc'], { encoding: 'utf8', env });
  assert.equal(badTimeout.status, 1);
  const missing = spawnSync(process.execPath, [BIN, 'mcp', 'test', 'yok'], { encoding: 'utf8', env });
  assert.equal(missing.status, 1);
  const usage = spawnSync(process.execPath, [BIN, 'mcp', 'nope'], { encoding: 'utf8', env });
  assert.equal(usage.status, 1);
  const help = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', env });
  assert.ok(help.stdout.includes('mcp list') && help.stdout.includes('mcp doctor') && help.stdout.includes('mcp test'));
});
```

`test/cli.test.js`'teki parseCliArgs testine ek: `assert.deepEqual(parseCliArgs(['--live', '--timeout', '2500']), { flags: { live: true, timeout: '2500' }, rest: [] });` (mevcut parseCliArgs testinin sonuna ayrı assert).

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/cli.test.js` → `mcp` bilinmeyen komut → FAIL.

- [ ] **Step 3: `cmdMcpTest`, CLI/HELP/main/export, messages ve dokümanları güncelle**

Interfaces'teki gibi. `docs/report*.md` test sayısını `npm test` sonucundaki güncel sayıyla güncelle. `SKILL.md`/`SKILL.tr.md` kurallarına `mcp test --live`'ın süreç başlattığını ve env değerlerinin asla yazılmadığını ekle.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS; `node wise-skill-hub.js --help` mcp satırlarını gösterir.

- [ ] **Step 5: Commit**

```
git add src/mcp-doctor.js src/messages.js wise-skill-hub.js test/cli.test.js README.md README.tr.md skill/wise-skill-hub/SKILL.md skill/wise-skill-hub/SKILL.tr.md docs/report.md docs/report.tr.md
git commit -m "feat: mcp CLI (list/doctor/test) + docs"
```

---

## Self-Review Notları

- **Spec kapsaması:** mcp list/doctor statik kontrolleri + JSON sözleşmeleri (T1), live stdio/HTTP probe + secret redaksiyonu + timeout (T2), mcp test + CLI + dokümanlar (T3). Kapsam dışı: tool çağırma, paket doğrulama, otomatik düzeltme.
- **Tip tutarlılığı:** sunucu kaydı `{name, source, transport, status, issues}`; `runMcpDoctor → {summary, servers}`; `probeMcpServer(server, {env, timeoutMs, platform, spawnImpl, fetchImpl}) → {ok, tools, error}`; `cmdMcpTest({name, live, timeoutMs, resolved, env, json, log, err, probeImpl}) → Promise<number>`.
- **Proportion:** Plan spec'in ~3 katı; test kodları sözleşmeyi sabitler, gövdeler imza + kurallarla bırakıldı.
