# MCP Doctor — Tasarım

**Tarih:** 2026-12-18
**Durum:** Onaylandı (kullanıcı)
**Yol haritası:** Quality katmanı 2/9 — MCP Doctor (statik + opsiyonel canlı bağlantı testi)

## Amaç

Hub'daki MCP sunucu tanımlarının ve etkin harness'ların MCP yapılandırmalarının çalışabilirliğini denetlemek:

- `wise-skill-hub mcp list [--json]` — hub MCP kataloğu (env değerleri asla yazılmaz)
- `wise-skill-hub mcp doctor [--json]` — statik sağlık raporu (ağ yok, süreç başlatmaz)
- `wise-skill-hub mcp test <ad> [--live] [--timeout <ms>] [--json]` — tek sunucu testi; `--live` ile gerçek initialize + tools/list

## Kapsam

**Dahil:** hub `mcp/<ad>.json` tanımları; etkin harness'ların JSON MCP config'leri (`claude`, `cursor`, custom; `keyPath`); statik kontroller (şema, ortam değişkeni adları, executable çözümleme, URL geçerliliği); `--live` stdio (newline-delimited JSON-RPC) ve HTTP (Streamable HTTP: JSON veya SSE yanıtı, `Mcp-Session-Id`) probu; secret redaksiyonu; tr/en mesajlar; JSON sözleşmeleri; exit kodları.

**Hariç:** kaynak indirme/`npx` paket doğrulama (ağ), otomatik düzeltme, sürekli izleme, MCP tool çağırma (yalnız `tools/list`), TOML/JSONC harness config yazımı, Security Scanner.

## Tasarım kararları

1. **Statik varsayılan:** `mcp doctor` ve `mcp test` (bayraksız) hiçbir süreç başlatmaz, ağa çıkmaz. `--live` açıkça istenir.
2. **Secret güvenliği:** env değerleri, header değerleri, sunucu stderr'i asla yazdırılmaz; liste/raporda yalnız env değişken **adları** görünür. Sunucu hata mesajlarındaki bilinen hassas değerler (`server.env`/`server.headers` değerleri, uzunluk ≥ 3) `***` ile maskelenir. URL gösterimi userinfo/query/fragment'sız (`protocol//host + pathname`).
3. **Executable çözümleme:** `resolveExecutable(command, {env, platform})`: yol ayırıcı içeren komutlarda doğrudan dosya (Windows'ta PATHEXT uzantıları da denenir); aksi halde `PATH` (Windows'ta `PATHEXT` ile `.cmd/.exe/.bat/.com`) taranır; Unix'te `X_OK` aranır.
4. **Durum modeli:** her sunucu için `status`: `failed` (en az bir `error` issue), `warning` (error yok, en az bir `warn`), `healthy` (issue yok). `mcp doctor` exit kodu: failed > 0 → 1, aksi 0. `mcp test` exit kodu: test edilen sunucu failed ise 1.
5. **Issue kodları (stabil İngilizce, mesajlar tr/en):**

| Kod | Önem | Kapsam | Kural |
|---|---|---|---|
| `mcp.invalid` | error | hub | `mcp/*.json` okunamadı veya `stripMcpDef` geçersiz |
| `mcp.env-missing` | error | hub + harness | `${VAR}` yer tutucuları ortamda yok (yalnız adlar yazılır) |
| `mcp.command-not-found` | error | hub + harness | stdio `command` PATH'te çözülemiyor |
| `mcp.invalid-url` | error | hub + harness | http sunucu URL'i geçersiz / http(s) değil |
| `mcp.insecure-url` | warn | hub + harness | URL `http://` (şifresiz) |
| `mcp.no-description` | warn | hub | Hub tanımında `description` yok |
| `harness.mcp-config-invalid` | error | harness | Etkin harness MCP config JSON'u bozuk/nesne değil (config düzeyinde sentetik sunucu kaydı, transport `config`) |
| `harness.mcp-server-invalid` | error | harness | Config'teki sunucu girdisi nesne değil ya da command/url'i yok |
| `mcp.live-failed` | error | hub (live) | `--live` probu başarısız (timeout, spawn hatası, HTTP hatası, JSON-RPC error, geçersiz yanıt) |

6. **`mcp doctor` JSON sözleşmesi:**
   ```json
   {
     "summary": { "healthy": 1, "warning": 0, "failed": 1, "servers": 2 },
     "servers": [
       { "name": "pgbot", "source": "hub", "transport": "stdio", "status": "failed",
         "issues": [{ "severity": "error", "code": "mcp.env-missing", "message": "..." }] },
       { "name": "exa", "source": "claude", "transport": "http", "status": "healthy", "issues": [] }
     ]
   }
   ```
   `source`: `hub` ya da harness id'si. `transport`: `stdio` | `http` | `unknown` | `config`. Sıralama: status (failed→warning→healthy), sonra `source`, `name`.
7. **`mcp list --json` sözleşmesi:** `{ "servers": [{ name, transport, command, url, envVars, description, referencedBy }] }` — `url` redakte edilmiş; `envVars` benzersiz değişken adları (env değerleri + header değerlerindeki `${VAR}`); `referencedBy` hub setup adları; ad sıralı. Geçersiz tanımlar listeye girmez (doctor raporlar).
8. **`mcp test` JSON sözleşmesi:** `{ name, source: 'hub', transport, status, issues, live: { ok: boolean, tools: string[] } | null }`. `--live` verilmemişse `live: null`. Statik `error` issue varsa live atlanır (`live: null`). `--live` başarısızsa `mcp.live-failed` error issue eklenir, `live: { ok:false, tools: [] }`; başarılıysa `live: { ok:true, tools:[...] }`.
9. **Canlı prob (`probeMcpServer(server, {env, timeoutMs, platform, spawnImpl, fetchImpl}) → Promise<{ok, tools, error}>`):**
   - **stdio:** `spawn(command, args, { env: {...env, ...server.env}, stdio: ['pipe','pipe','pipe'], shell: platform === 'win32' })`; newline-delimited JSON-RPC: `initialize` (id 1, protocolVersion `2024-11-05`, clientInfo `{name:'wise-skill-hub', version:'0.1.0'}`) → yanıt → `notifications/initialized` → `tools/list` (id 2) → `result.tools[].name`. Toplam `timeoutMs` (varsayılan 10000) aşılırsa `timeout after <ms>ms`; spawn `error` / erken `exit` / JSON-RPC `error` → başarısız; süreç her durumda `kill()` ile kapatılır. Sunucu stderr'i okunmaz/yazdırılmaz.
   - **http:** `fetch(url, { method:'POST', headers: { 'content-type':'application/json', accept:'application/json, text/event-stream', ...server.headers }, body: JSON.stringify(rpc), signal })`; yanıt `text/event-stream` ise `data:` satırlarından JSON-RPC mesajı çıkarılır, `application/json` ise gövde parse edilir; `Mcp-Session-Id` yanıt header'ı sonraki isteklerde `mcp-session-id` olarak gönderilir; `initialize` → notifications/initialized (best-effort) → `tools/list`. Non-2xx → `HTTP <status>`; abort → timeout hatası.
   - Hata metinleri `redactSecrets` ile maskelenir; prob asla throw etmez.
10. **`mcp test --timeout <ms>`:** pozitif tam sayı; geçersizse net hata + exit 1. Varsayılan 10000 ms.
11. **Dil:** yeni mesajlar `messages.js` tr/en (`mcp.*`); README/SKILL/report iki dilli güncellenir.

## Modüller

- `src/mcp-doctor.js` — `resolveExecutable`, `redactUrl`, `isValidHttpUrl`, `runMcpDoctor`, `cmdMcpList`, `cmdMcpDoctor`, `cmdMcpTest` (+ iç yardımcılar).
- `src/mcp-probe.js` — `probeMcpServer` (stdio + HTTP), secret redaksiyonu.
- `wise-skill-hub.js` — `RESOLVED_COMMANDS`/`VALUE_FLAGS` (`timeout`)/HELP/main (`mcp list|doctor|test`), export'lar.
- `src/messages.js`, testler, README/SKILL/report.

## Test odağı

- Remark: env değerleri ve header'lar hiçbir çıktıda/JSON'da yok; sunucu hata mesajındaki secret `***` olur.
- `mcp list/doctor` statik: gerçek süreç/ağ yok (testlerde probe çağrılmaz).
- `--live` stdio: sahte MCP script'i (initialize/tools/list yanıtı); timeout; erken çıkış/JSON-RPC error; komut yok.
- `--live` http: sahte HTTP MCP sunucusu (JSON yanıt + `Mcp-Session-Id`, SSE yanıtı, HTTP 500); timeout/abort.
- Statik hata varken `--live` atlanır; `--timeout` doğrulaması; `--json` saflığı; exit kodları; boş hub.
- Harness config: bozuk JSON (`harness.mcp-config-invalid`), geçersiz sunucu girdisi, placeholder env, komut yok; hub dışı source adları (`claude:server`).
- Windows/Unix executable çözümleme (platform enjeksiyonlu birim testleri).
