# company-skill-hub M2.5 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hub içeriğinden (skill, agent, MCP, setup) sıfır bağımlılıkla tek dosyalık statik HTML web kataloğu üretmek (`site`) ve aynı kataloğu yalnız `127.0.0.1` üzerinde yerelde sunmak (`serve`).

**Architecture:** `src/site.js` hub kökündeki `skills/`, `agents/`, `mcp/`, `setups/` içeriğini toplayıp (`collectCatalogData`) güvenli-kaçışlı, sunucu-taraflı render edilmiş tek HTML üretir (`renderSiteHtml`, gömülü JSON + arama/tag filtresi/ kopyala JS'i). `src/serve.js` aynı HTML'i `node:http` ile salt-okunur sunar (`createCatalogServer`, `cmdServe`). CLI `site`/`serve` komutlarıyla bağlanır; mesajlar `messages.js` tr/en, dokümanlar `SKILL.md` + README.

**Tech Stack:** Node.js ≥ 18, CommonJS, sıfır npm bağımlılığı, `node:http` (gömülü), `node:test` + `node:assert`; tarayıcı tarafı vanilla HTML/CSS/JS (harici CDN yok).

**Spec:** `docs/specs/2026-12-18-company-skill-hub-design.md` — "Web yüzeyi (katalog + portal)" Kademe 1 (M2.5).

## Global Constraints

- Sıfır npm bağımlılığı; yalnız Node gömülü modülleri (`fs`, `path`, `os`, `node:http`, `node:test`, `node:assert`). CommonJS. Node ≥ 18; Windows + macOS + Linux.
- M1/M2 modülleri ve export'ları korunur; yeni fonksiyonlar `wise-skill-hub.js`'ten re-export edilir.
- **Salt-okunur:** `site` yalnız `--out` dizinine yazar; `serve` hiçbir dosyaya yazmaz, yalnız GET/HEAD kabul eder ve yalnız `127.0.0.1`'e bağlanır.
- **Güvenlik (XSS):** SKILL.md/agent/MCP/setup içeriklerinden gelen tüm metinler HTML'e yazılırken `escapeHtml` ile kaçışlanır; gömülü JSON `<script type="application/json">` içinde `<` → `\u003c` kaçışlanır; istemci JS'i veriyi `textContent`/`dataset` ile kullanır, veri içeren `innerHTML` yoktur. Harici http(s) kaynak/CDN yüklenmez.
- **Ağ:** `serve` yalnız localhost; `site`/`serve` dış ağa çıkmaz.
- Mesajlar `src/messages.js`'e en+tr eklenir (anahtar eşitliği testi korur). Testler metne değil davranışa/ids'ye bakar.
- Test komutu `npm test` → `node --test`; her task sonunda tüm suite yeşil + commit. Testler tmp dizin/HOME kullanır; gerçek kullanıcı HOME'unda `site`/`serve` çalıştırılmaz.
- **M2.5 kapsam dışı:** sunuculu portal/registry/auth/roller/web'den yayınlama (M3), yazma/uç noktaları (POST/DELETE), canlı yenileme websocket, arama servisi.

## Review Focus

Spec'in ima ettiği ama task'ların doğrudan kapsamadığı, kullanıcıyı en çok ısıracak 5 durum (her biri ilgili task'a test olarak eklendi):

1. **XSS:** açıklama alanlarında `<script>`, `</script><img onerror=...>`, tırnak ve `&` geçen içerik — SSR HTML'de kaçışlanır, gömülü JSON `\u003c` ile güvenli, ham script enjeksiyonu yok — Task 1 testi.
2. **Yalnız localhost + salt-okunur HTTP:** `serve` `127.0.0.1`'e bağlanır (0.0.0.0 değil); POST/PUT/DELETE → 405 + `Allow: GET, HEAD`; bilinmeyen yol → 404 — Task 2 testi.
3. **Geçersiz girdiler:** `--port abc`/`70000`/negatif → net hata + çıkış 1 (dinlemeye başlamadan); `--out` bir dosya yoluna işaret ederse → hata + çıkış 1, çökme yok; EADDRINUSE → hata + çıkış 1 — Task 1 + Task 2 + Task 3 testi.
4. **Unicode/Türkçe içerik + yol:** `~/Şirket Hub/ai` gibi boşluk/Unicode'lu hub kökü katalogda çalışır; Türkçe açıklamalar ve `lang: tr` etiketleri/`<html lang="tr">` doğru — Task 1 testi.
5. **Boş/kısmi hub:** hiç setup/skill/agent/MCP yokken (ya da hepsi bozuk dosya) `site` geçerli HTML üretir, `serve` 200 döner, çökmez — Task 1 + Task 2 testi.

---

### Task 1: Katalog verisi + HTML üretimi + `site` komutu (`src/site.js`)

**Files:**
- Create: `src/site.js`
- Create: `test/site.test.js`
- Modify: `src/messages.js` (yeni `site.*` anahtarları en+tr)
- Modify: `wise-skill-hub.js` (yeni export'ları re-export et; main wiring Task 3'te)

**Interfaces:**
- Consumes: `resolveConfig` (config.js), `loadJsonFile` (config.js), `parseAgentMarkdown` (agents.js), `readSetupFile`, `stripMcpDef` (mcp.js), `t` (messages.js).
- Produces:
  - `CatalogData`:
    ```js
    {
      generatedAt: string,        // ISO
      hubName: string,            // path.basename(resolved.paths.hubRoot)
      lang: 'tr'|'en',
      skills: Array<{ name, description }>,   // ad sıralı
      agents: Array<{ name, description }>,   // ad sıralı
      mcp: Array<{ name, description, sourceUrl: string|null, transport: 'http'|'stdio' }>,
      setups: Array<{ name, description, recommendedBy: string|null, tags: string[], skills: string[], agents: string[], mcp: string[] }>,
    }
    ```
  - `collectCatalogData({ resolved = resolveConfig(), now = new Date() } = {}) → CatalogData`:
    - `lang = resolved.config.lang || 'en'`; `hubName = path.basename(resolved.paths.hubRoot)`; `generatedAt = now.toISOString()`.
    - **skills:** `resolved.paths.skillsDir` altındaki klasörler (`fs.readdirSync(..., {withFileTypes:true})`; `e.isDirectory()`), her biri için `<dir>/SKILL.md` okunur (yoksa/okunamazsa description `''`); frontmatter `description` alanı çıkarılır (basit `---` bloğu, `key: value` satırları, eşleşen tırnaklar soyulur; YAML parser yazılmaz). Ad = klasör adı. Ad sıralı.
    - **agents:** `resolved.paths.agentsDir` içindeki `*.md` regular dosyaları; `parseAgentMarkdown(text)` başarılıysa `{name: parsed.name, description: parsed.description}`; hata/bozuk → atla. Ad sıralı.
    - **mcp:** `resolved.paths.mcpDir` içindeki `*.json`; `loadJsonFile` + `stripMcpDef` başarılıysa `{name: basename .json'suz, description: def.description string ise '', sourceUrl: def.sourceUrl string ise null, transport: server.url ? 'http' : 'stdio'}`; bozuk/geçersiz → atla. Ad sıralı.
    - **setups:** `resolved.paths.setupsDir` içindeki `*.json`; `readSetupFile(file, {expectedName: basename})` başarılıysa normalize setup alanları (name, description, recommendedBy, tags, skills, agents, mcp); bozuk/geçersiz → atla. Ad sıralı.
    - Hiçbir okuma throw etmez (try/catch; dizin yoksa boş dizi).
  - `escapeHtml(s) → string` — `& < > " '` → `&amp; &lt; &gt; &quot; &#39;`.
  - `renderSiteHtml(data) → string` — tek HTML dokümanı:
    - `<!doctype html><html lang="${data.lang}">`, `<meta charset="utf-8">`, viewport, `<title>` (wise-skill-hub — hubName, escape'li).
    - Gömülü veri: `<script type="application/json" id="catalog-data">${escapeJsonForScript(data)}</script>` — `escapeJsonForScript` = `JSON.stringify(obj)` sonrası `<` → `\u003c` (ve `>` → `\u003e` güvenli olsun diye). Toplam `</script>` sayısı dokümanda tam **2** olmalı (veri script'i + istemci JS script'i).
    - Inline `<style>` (koyu/açık okunur sade kart düzeni, `.card`, `.tag`, `.hidden{display:none}` vb.) ve inline `<script>` (harici URL yok).
    - Başlık + hubName + `t(lang,'site.generated',{date})` + arama `<input id="search" placeholder="...">` + tag filtresi: setup'lardan toplanan benzersiz tag'ler (sıralı) `<button class="tag" data-tag="${escapeHtml(tag)}">` + "Tümü" butonu (`data-tag=""`).
    - **Setups bölümü:** `t(lang,'site.setups')` başlığı; her setup için `<article class="card setup" data-tags="${escapeHtml(tags.join(' '))}" data-text="${escapeHtml(searchText)}">`: `<h3>${escapeHtml(name)}</h3>`, açıklama, `recommendedBy` satırı, tag rozetleri, içerdiği skill/agent/mcp listeleri (escape'li), kurulum komutu `<code>wise-skill-hub setup install ${escapeHtml(name)}</code>` + `<button class="copy" data-copy="${escapeHtml('wise-skill-hub setup install ' + name)}">`. `searchText` = ad + açıklama + recommendedBy + tags + item adları, `.toLowerCase()`. Setup yoksa `<p class="empty">` boş durum mesajı.
    - **Skills / Agents / MCP bölümleri:** her öğe `<li class="item" data-text="${escapeHtml(searchText)}">` içinde escape'li ad + açıklama (+ MCP'de transport bilgisi, `sourceUrl` varsa düz metin olarak escape'li gösterilir, tıklanabilir link yok). Boşsa boş durum satırı.
    - **İstemci JS (statik metin):** `search` input → `.setup` ve `.item` öğelerini `data-text.includes(q)` ile `hidden` toggle; `.tag` tıklaması → aktif tag (tek seçim; aynı tag'e tekrar tıklama temizler) ve `.setup` öğelerini `data-tags` kelime eşleşmesi + arama ile filtrele; `.copy` tıklaması → `navigator.clipboard.writeText(btn.dataset.copy)` (yoksa sessizce yut). Veri içeren `innerHTML` kullanılmaz; JS kodu sabittir, veri interpolasyonu yapmaz.
  - `cmdSite({ out = null, resolved = resolveConfig(), log = console.log, err = console.error, now = new Date() } = {}) → number`:
    - `outDir = path.resolve(out || 'wise-skill-hub-site')`; `data = collectCatalogData({ resolved, now })`; `html = renderSiteHtml(data)`; `fs.mkdirSync(outDir, {recursive:true})`; `fs.writeFileSync(path.join(outDir,'index.html'), html, 'utf8')` (try/catch → `err(e.message)` + 1).
    - `log(t(data.lang, 'site.written', { file, setups: data.setups.length, skills: data.skills.length, agents: data.agents.length, mcp: data.mcp.length }))`; return 0.

- [ ] **Step 1: Başarısız testleri yaz — `test/site.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const {
  collectCatalogData, renderSiteHtml, escapeHtml, cmdSite, resolveConfig, t,
} = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-site-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function mkHub(home, hubRel = 'Şirket Hub/ai') {
  const company = path.join(home, hubRel);
  write(path.join(company, 'skills', 'pgskill', 'SKILL.md'), '---\nname: pgskill\ndescription: "Postgres best practices"\n---\n\nBody\n');
  write(path.join(company, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review.\n');
  writeJson(path.join(company, 'mcp', 'pgbot.json'), { command: 'npx', args: ['-y', '@pgbot/cli', 'mcp'], description: 'PG bot MCP', sourceUrl: 'https://github.com/pgrundev/pgbot' });
  writeJson(path.join(company, 'setups', 'postgres.json'), {
    name: 'postgres', description: 'Postgres setup', recommendedBy: 'ali', tags: ['postgres', 'sql'],
    skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'],
  });
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  return resolveConfig({ homeDir: home });
}

test('collectCatalogData: skills/agents/mcp/setups + bozuk dosyalar atlanır; Unicode yol + lang', () => {
  const home = tmpdir();
  const r = mkHub(home);
  writeJson(path.join(r.paths.setupsDir, 'bozuk.json'), { name: '../evil' });
  write(path.join(r.paths.agentsDir, 'kötü.md'), 'frontmatter yok');
  write(path.join(r.paths.mcpDir, 'kötü.json'), '{ bozuk');
  const data = collectCatalogData({ resolved: r, now: new Date('2026-12-18T10:00:00Z') });
  assert.equal(data.generatedAt, '2026-12-18T10:00:00.000Z');
  assert.equal(data.hubName, 'ai');
  assert.equal(data.lang, 'en');
  assert.deepEqual(data.skills, [{ name: 'pgskill', description: 'Postgres best practices' }]);
  assert.deepEqual(data.agents, [{ name: 'reviewer', description: 'Reviews code' }]);
  assert.deepEqual(data.mcp, [{ name: 'pgbot', description: 'PG bot MCP', sourceUrl: 'https://github.com/pgrundev/pgbot', transport: 'stdio' }]);
  assert.deepEqual(data.setups, [{
    name: 'postgres', description: 'Postgres setup', recommendedBy: 'ali', tags: ['postgres', 'sql'],
    skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'],
  }]);
});

test('escapeHtml + renderSiteHtml: içerik, komut, filtre, gömülü JSON parse edilebilir, XSS kaçışı (Review Focus 1)', () => {
  const evil = '</script><script>alert(1)</script><b>x & "y"</b>';
  const data = {
    generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'acme-hub', lang: 'en',
    skills: [{ name: 'pgskill', description: evil }],
    agents: [{ name: 'reviewer', description: 'Reviews' }],
    mcp: [{ name: 'pgbot', description: 'bot', sourceUrl: null, transport: 'http' }],
    setups: [{ name: 'postgres', description: evil, recommendedBy: 'ali', tags: ['postgres', 'sql'], skills: ['pgskill'], agents: ['reviewer'], mcp: ['pgbot'] }],
  };
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  const html = renderSiteHtml(data);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes('id="catalog-data"'));
  assert.ok(html.includes('wise-skill-hub setup install postgres'));
  assert.ok(html.includes('id="search"'));
  assert.ok(html.includes('data-tag="postgres"') && html.includes('data-tag="sql"'));
  assert.ok(html.includes('class="card setup"'));
  assert.ok(!html.includes('</script><script>alert(1)'), 'ham script enjeksiyonu yok');
  assert.ok(!html.includes('<b>x & "y"</b>'), 'ham HTML kaçışlandı');
  assert.ok(html.includes('&lt;b&gt;x &amp; &quot;y&quot;&lt;/b&gt;'));
  assert.equal((html.match(/<\/script>/g) || []).length, 2, 'yalnız 2 gerçek </script> (veri + istemci)');
  const m = /<script type="application\/json" id="catalog-data">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'gömülü veri scripti bulundu');
  assert.ok(!m[1].includes('<'), 'JSON script içinde ham < yok');
  assert.deepEqual(JSON.parse(m[1]), data);
});

test('renderSiteHtml: boş hub + tr etiketleri + html lang (Review Focus 4/5)', () => {
  const empty = { generatedAt: '2026-12-18T10:00:00.000Z', hubName: 'empty', lang: 'tr', skills: [], agents: [], mcp: [], setups: [] };
  const html = renderSiteHtml(empty);
  assert.ok(html.includes('<html lang="tr">'));
  assert.ok(html.includes(escapeHtml(t('tr', 'site.noSetups'))));
  assert.ok(html.includes(escapeHtml(t('tr', 'site.noSkills'))));
  assert.ok(!html.includes('class="card setup"'));
  // boş hub diskten de çalışır
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'Şirket Hub', 'ai') } });
  const r = resolveConfig({ homeDir: home });
  const data = collectCatalogData({ resolved: r });
  assert.deepEqual([data.skills, data.agents, data.mcp, data.setups], [[], [], [], []]);
  assert.ok(renderSiteHtml(data).startsWith('<!doctype html>'));
});

test('cmdSite: --out dizinine index.html yazar; dosya hedefinde hata 1 (Review Focus 3)', () => {
  const home = tmpdir();
  const r = mkHub(home);
  const outDir = path.join(tmpdir(), 'dist');
  const logs = [];
  assert.equal(cmdSite({ out: outDir, resolved: r, log: (...a) => logs.push(a.join(' ')), err: () => {} }), 0);
  const file = path.join(outDir, 'index.html');
  assert.ok(fs.existsSync(file));
  const html = fs.readFileSync(file, 'utf8');
  assert.ok(html.includes('postgres') && html.includes('pgskill'));
  assert.ok(logs.join('\n').includes('index.html'));
  const blocker = path.join(tmpdir(), 'coktan-dosya'); fs.writeFileSync(blocker, 'x');
  const errs = [];
  assert.equal(cmdSite({ out: path.join(blocker, 'sub'), resolved: r, log: () => {}, err: (...a) => errs.push(a.join(' ')) }), 1);
  assert.ok(errs.length > 0);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/site.test.js` → `collectCatalogData is not a function` → FAIL.

- [ ] **Step 3: `src/site.js` yaz; `src/messages.js`'e `site.*` anahtarlarını (en+tr) ekle; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `collectCatalogData, renderSiteHtml, escapeHtml, cmdSite` (ek yardımcılar public olmak zorunda değil). `site.*` gerekli anahtarlar: `site.title, site.generated, site.searchPlaceholder, site.allTags, site.setups, site.skills, site.agents, site.mcp, site.noSetups, site.noSkills, site.noAgents, site.noMcp, site.copy, site.recommendedBy, site.written`.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → 157 eski + 4 yeni test PASS.

- [ ] **Step 5: Commit**

```
git add src/site.js test/site.test.js src/messages.js wise-skill-hub.js
git commit -m "feat: statik katalog üretimi — collectCatalogData, renderSiteHtml, site komutu"
```

---

### Task 2: HTTP sunucusu (`src/serve.js`) — yalnız 127.0.0.1, salt-okunur

**Files:**
- Create: `src/serve.js`
- Create: `test/serve.test.js`
- Modify: `src/messages.js` (`serve.*` anahtarları en+tr)
- Modify: `wise-skill-hub.js` (re-export; main wiring Task 3'te)

**Interfaces:**
- Consumes: `node:http`; `collectCatalogData`, `renderSiteHtml` (site.js); `resolveConfig` (config.js); `t` (messages.js).
- Produces:
  - `createCatalogServer({ resolved = resolveConfig() } = {}) → http.Server` — `http.createServer` ile istek işleyicisi:
    - Yalnız `GET` ve `HEAD`; diğer metotlar → `405`, `Allow: GET, HEAD`, `Content-Type: text/plain; charset=utf-8`, gövde `Method Not Allowed`.
    - `new URL(req.url, 'http://127.0.0.1').pathname` `/` veya `/index.html` → `renderSiteHtml(collectCatalogData({ resolved }))` (her istekte taze; böylece hub güncellemeleri anında görünür) → `200`, `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; `HEAD` ise gövde yok (`res.end()`), değilse HTML gövde.
    - Diğer yollar → `404`, `text/plain; charset=utf-8`, `Not Found`.
    - İşleyici içinde beklenmedik hata → `500`, `text/plain; charset=utf-8`, `Internal Server Error` (çökmez).
    - `resolved` çağrı anında kullanılır (test enjeksiyonu için).
  - `parsePort(value) → number` — `Number(value)`; `/^\d+$/` ve integer 0..65535 değilse `EINVALID` Error (mesajda değer). `cmdServe` içinde kullanılır; dışa export edilir (testler için).
  - `cmdServe({ port = 4173, resolved = resolveConfig(), log = console.log, err = console.error, serverFactory = createCatalogServer } = {}) → Promise<number>`:
    - `parsePort` hata → `err(t(lang,'serve.invalidPort',{port}))` + resolve `1` (dinleme yok).
    - `server = serverFactory({ resolved })`; `server.listen(port, '127.0.0.1')`.
    - `'listening'` → `addr = server.address()`; `actualPort = addr && typeof addr === 'object' ? addr.port : port`; `log(t(lang, 'serve.listening', { url: `http://127.0.0.1:${actualPort}/` }))`; resolve `0`.
    - `'error'` → `err(t(lang,'serve.failed',{ message: e.message }))`; resolve `1`.
    - (`log`/`err`/`serverFactory` enjekteli testler için; gerçek CLI'da server handle'ı süreç ayakta tutar.)
  - `cmdServe` dil: `resolved.config.lang || 'en'`.

- [ ] **Step 1: Başarısız testleri yaz — `test/serve.test.js`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { createCatalogServer, cmdServe, parsePort, resolveConfig } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-serve-')); }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function mkResolved() {
  const home = tmpdir();
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  return { r: resolveConfig({ homeDir: home }), company };
}
function request(port, method, pathName) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathName }, (res) => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject); req.end();
  });
}
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('createCatalogServer: 127.0.0.1, GET/HEAD 200 HTML, canlı içerik, 404, 405 (Review Focus 2/5)', async () => {
  const { r, company } = mkResolved();
  const server = createCatalogServer({ resolved: r });
  const port = await listen(server);
  try {
    const addr = server.address();
    assert.equal(addr.address, '127.0.0.1');
    const ok = await request(port, 'GET', '/');
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-type'], /^text\/html; charset=utf-8/i);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.ok(ok.body.includes('postgres') && ok.body.includes('setup install postgres'));
    // canlı: hub'a yeni setup eklenince sonraki istek görür
    writeJson(path.join(company, 'setups', 'expo.json'), { name: 'expo', description: 'Expo', recommendedBy: 'ayse', tags: ['expo'], skills: [], agents: [], mcp: [] });
    const live = await request(port, 'GET', '/index.html');
    assert.equal(live.status, 200);
    assert.ok(live.body.includes('expo'));
    const head = await request(port, 'HEAD', '/');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    const notFound = await request(port, 'GET', '/yok');
    assert.equal(notFound.status, 404);
    const post = await request(port, 'POST', '/');
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    const del = await request(port, 'DELETE', '/');
    assert.equal(del.status, 405);
  } finally {
    await new Promise(res => server.close(res));
  }
});

test('createCatalogServer: boş hub da 200 döner (Review Focus 5)', async () => {
  const home = tmpdir();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: path.join(home, 'bos-hub') } });
  const r = resolveConfig({ homeDir: home });
  const server = createCatalogServer({ resolved: r });
  const port = await listen(server);
  try {
    const res = await request(port, 'GET', '/');
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('<!doctype html>'));
  } finally {
    await new Promise(res => server.close(res));
  }
});

function fakeServer(emitOnListen) {
  const s = new EventEmitter();
  s.calls = [];
  s.listen = (port, host) => { s.calls.push({ port, host }); if (emitOnListen === 'error') s.emit('error', Object.assign(new Error('address in use'), { code: 'EADDRINUSE' })); else s.emit('listening'); };
  s.address = () => ({ address: '127.0.0.1', port: 4321 });
  return s;
}

test('parsePort + cmdServe: doğrulama, 127.0.0.1 listen, hata yolları (Review Focus 3)', async () => {
  assert.equal(parsePort('4173'), 4173);
  assert.equal(parsePort(0), 0);
  assert.throws(() => parsePort('abc'), (e) => e.code === 'EINVALID');
  assert.throws(() => parsePort('70000'), (e) => e.code === 'EINVALID');
  assert.throws(() => parsePort('-1'), (e) => e.code === 'EINVALID');

  const { r } = mkResolved();
  const errs = [];
  const bad = await cmdServe({ port: 'abc', resolved: r, log: () => {}, err: (...a) => errs.push(a.join(' ')), serverFactory: () => { throw new Error('listen edilmemeli'); } });
  assert.equal(bad, 1);
  assert.ok(errs.join('\n').includes('abc'));

  const okSrv = fakeServer('listening');
  const logs = [];
  const code = await cmdServe({ port: 4173, resolved: r, serverFactory: () => okSrv, log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.deepEqual(okSrv.calls, [{ port: 4173, host: '127.0.0.1' }]);
  assert.ok(logs.join('\n').includes('http://127.0.0.1:4321/'));

  const errSrv = fakeServer('error');
  const errs2 = [];
  const code2 = await cmdServe({ port: 4173, resolved: r, serverFactory: () => errSrv, log: () => {}, err: (...a) => errs2.push(a.join(' ')) });
  assert.equal(code2, 1);
  assert.ok(errs2.join('\n').includes('address in use'));
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/serve.test.js` → `createCatalogServer is not a function` → FAIL.

- [ ] **Step 3: `src/serve.js` yaz; `src/messages.js`'e `serve.invalidPort`, `serve.listening`, `serve.failed` (en+tr) ekle; `wise-skill-hub.js`'ten re-export et**

Kurallar Interfaces'te. Export'a ekle: `createCatalogServer, parsePort, cmdServe`.

Not: `fakeServer.listen` senkron `emit('listening')` yapıyor; `cmdServe` `'listening'` dinleyicisini `listen()` çağrısından **önce** bağlamalı ve `listen` sonrası senkron emit'i yakalamalı (promise'i listen çağrısından önce kur). `serverFactory` tarafından dönen nesne `on`/`once`/`listen`/`address` destekler.

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS.

- [ ] **Step 5: Commit**

```
git add src/serve.js test/serve.test.js src/messages.js wise-skill-hub.js
git commit -m "feat: yerel katalog sunucusu — createCatalogServer + serve komutu (127.0.0.1)"
```

---

### Task 3: CLI bağlantısı + `SKILL.md` + README

**Files:**
- Modify: `wise-skill-hub.js` (VALUE_FLAGS, RESOLVED_COMMANDS, HELP, main `site`/`serve`, export kontrolü)
- Modify: `skill/wise-skill-hub/SKILL.md`
- Modify: `README.md`
- Modify: `test/cli.test.js`

**Interfaces:**
- Consumes: `cmdSite` (site.js), `cmdServe` (serve.js).
- Produces (`wise-skill-hub.js`):
  - `VALUE_FLAGS = new Set(['dir','harnesses','lang','md','source','out','port'])`.
  - `RESOLVED_COMMANDS`'a `'site'`, `'serve'` eklenir.
  - `main` switch:
    - `case 'site'`: `return await siteMod.cmdSite({ out: flags.out || rest[0] || null, resolved })`.
    - `case 'serve'`: `const rawPort = flags.port === undefined || flags.port === false ? 4173 : Number(flags.port); return await serveMod.cmdServe({ port: rawPort, resolved })`.
      (`--port abc` → `Number('abc')` = `NaN` → `parsePort(NaN)` → `EINVALID` → `cmdServe` `err` + 1; `--port` değersiz (false) → varsayılan 4173.)
  - `HELP`'e satırlar:
    ```
    wise-skill-hub site [--out <dizin>]     Hub içeriğinden statik web kataloğu üret (default: ./wise-skill-hub-site)
    wise-skill-hub serve [--port <port>]    Kataloğu localhost'ta aç (127.0.0.1, default port 4173)
    ```
    Not satırı: `Not: registry/portal M3'te gelecek.` (M2.5 notu kaldırılır).
  - `module.exports` Task 1/2 export'larının tamamını içerir: `collectCatalogData, renderSiteHtml, escapeHtml, cmdSite, createCatalogServer, parsePort, cmdServe`.
  - `skill/wise-skill-hub/SKILL.md`: komut tablosuna `site`, `serve` satırları; kurallar bölümüne: `serve` salt-okunur ve yalnız `127.0.0.1`; `site` statik çıktıyı paylaşmak için (GitHub Pages/intranet); tarayıcıdan katalogda arama/tag filtresi ve `setup install` komutu kopyalama.
  - `README.md`: "Web kataloğu (`site` / `serve`)" bölümü: `site` kullanımı + varsayılan çıktı dizini, statik host/GitHub Pages notu + örnek GitHub Actions workflow snippet'i (checkout → `npx wise-skill-hub site --out _site` → upload-pages-artifact/deploy-pages), `serve --port`, arama/filtre, dil (`lang`), güvenlik (salt-okunur, escape, 127.0.0.1); M2.5 durumu güncellenir (sıradaki M3 registry/portal).

- [ ] **Step 1: Başarısız testleri ekle — `test/cli.test.js`**

```js
test('parseCliArgs: out ve port değer bayrakları', () => {
  assert.deepEqual(parseCliArgs(['--out', 'dist', '--port', '8080']), { flags: { out: 'dist', port: '8080' }, rest: [] });
  assert.deepEqual(parseCliArgs(['--port=4173']), { flags: { port: '4173' }, rest: [] });
});

test('CLI --help: site ve serve listelenir (M2.5 notu kalktı)', () => {
  const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('site [--out'));
  assert.ok(r.stdout.includes('serve [--port'));
  assert.ok(!r.stdout.includes('M2.5\'te gelecek'));
});

test('CLI site/serve: geçici HOME ile site üretir, geçersiz port 1 döner', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-cli-m25-'));
  const company = path.join(home, 'company');
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company } });
  writeJson(path.join(company, 'setups', 'postgres.json'), { name: 'postgres', description: 'PG', recommendedBy: 'ali', tags: ['postgres'], skills: [], agents: [], mcp: [] });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const outDir = path.join(home, 'dist');
  const site = spawnSync(process.execPath, [BIN, 'site', '--out', outDir], { encoding: 'utf8', env });
  assert.equal(site.status, 0, site.stderr);
  const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.ok(html.includes('postgres'));
  const serve = spawnSync(process.execPath, [BIN, 'serve', '--port', 'abc'], { encoding: 'utf8', env });
  assert.equal(serve.status, 1);
  assert.ok(serve.stderr.length > 0);
});
```

- [ ] **Step 2: Testleri çalıştır — FAIL bekleniyor**

Run: `node --test test/cli.test.js` → `site` bilinmeyen komut / parseCliArgs out/port değer bayrağı değil → FAIL.

- [ ] **Step 3: `wise-skill-hub.js`, `SKILL.md`, `README.md` güncelle**

Interfaces'teki bağlantılar. `wise-skill-hub.js`'te `const siteMod = require('./src/site.js'); const serveMod = require('./src/serve.js');` eklenir. `SKILL.md` yalnız repo dosyası güncellenir (gerçek HOME'a kopyalanmaz).

- [ ] **Step 4: Tüm testleri çalıştır — PASS bekleniyor**

Run: `npm test` → tüm testler PASS; `node wise-skill-hub.js --help` site/serve satırlarını gösterir.

- [ ] **Step 5: Commit**

```
git add wise-skill-hub.js skill/wise-skill-hub/SKILL.md README.md test/cli.test.js
git commit -m "feat: CLI site/serve wiring + SKILL.md ve README web kataloğu bölümü"
```

---

## Self-Review Notları

- **Spec kapsaması (M2.5):** `site [--out]` tek dosya HTML + gömülü JSON, setup kartları (ad/açıklama/recommendedBy/tags/içerik/kopyalanabilir kurulum komutu), skill/agent/MCP dizini, arama + tag filtresi, `lang` tr/en, `serve [--port]` 127.0.0.1 salt-okunur, statik host + örnek CI workflow README'de, XSS escape + JSON güvenliği — T1/T2/T3.
- **Bilinçli kapsam dışı:** portal/login/rol/web'den yayınlama (M3), POST/DELETE uç noktaları, websocket canlı yenileme.
- **Tip tutarlılığı:** `CatalogData` alanları T1 testleri ve T2 `renderSiteHtml(collectCatalogData({resolved}))` kullanımıyla aynı; `parsePort`, `cmdServe` imzaları T2/T3'te birebir; CLI `site`/`serve` çağrıları bu imzalara uyar.
- **Proportion:** Plan spec'in ~1.5 katı; test kodları sözleşmeyi sabitler, gövdeler imza + kurallarla bırakıldı.
