# Security Scanner — Tasarım

**Tarih:** 2026-12-18
**Durum:** Onaylandı (kullanıcı — revize yol haritası)
**Yol haritası:** Quality katmanı 3/9 — Security Scanner (statik risk analizi)

## Amaç

Hub içeriğindeki (skill'ler + script/dosyalar, agent prompt'ları, MCP tanımları) riskli desenleri statik, çevrimdışı ve salt-okunur taramak:

- `wisehub security scan [--strict] [--json]`

**Bu bir güvenlik garantisi değildir:** statik sezgisel desen taramasıdır; bulgu yokluğu "güvenli" anlamına gelmez, her bulgu insan incelemesi gerektirir. Bu uyarı hem insan çıktısında hem `--json` çıktısında (`disclaimer`) bulunur.

## Kapsam

**Dahil:** hub kökü altındaki `skills/` (recursive), `agents/` (recursive) ve `mcp/*.json`; satır bazlı desen taraması + MCP env/header literal secret kontrolü; secret değerlerinin hiçbir çıktıya yazılmaması; tr/en mesajlar; `--strict`/`--json`; exit kodları; dokümanlar.

**Hariç:** ağ çağrısı, dinamik/kum havuzu çalıştırma, bağımlılık CVE taraması, LLM tabanlı inceleme, otomatik düzeltme, setup dosyalarının taranması, `.env*` okuma.

## Tasarım kararları

1. **Taranan dosyalar:** `hubRoot` altında `skills/` ve `agents/` recursive + `mcp/` içindeki `*.json`. Gizli (`.` ile başlayan) dosya/dizinler, symlink'ler, 512 KB üstü dosyalar, binary dosyalar (içinde NUL baytı), `scenarios.json`, test/spec dosyaları (`*.test.*`, `*.spec.*`), `__tests__`/`fixtures`/`node_modules` dizinleri ve lisans dosyaları (`LICENSE*`, `NOTICE*`, `COPYING*`, `OFL*`) atlanır; `filesScanned` okunan metin dosyası sayısıdır. `.env*` hiçbir koşulda okunmaz. Yorum yalnız satırlar (`//`, `/*`, `*`, `<!--`, `#`, `;`) atlanır.
2. **Bulgu modeli:** `{ severity: 'high'|'medium'|'low', code, file, line, message }` — `file` hubRoot'a göre POSIX relative yol; `line` 1 tabanlı; `message` etkin dile göre (`resolved.config.lang`) `messages.js`'ten gelir ve **hiçbir eşleşen metni/secret değerini içermez**. Sıralama: severity (high→medium→low), `file`, `line`, `code`. Aynı `(file, line, code)` tekilleştirilir.
3. **Kodlar ve önemler:**

| Kod | Önem | Desen (case-insensitive, satır bazlı) |
|---|---|---|
| `security.destructive-command` | high | `rm -rf` ile `/`, `/*`, `~`, `~/`, `$HOME` hedefleme; `mkfs*`; `dd if=/dev/...` |
| `security.remote-code-exec` | high | `curl`/`wget` … `\| sh/bash/zsh/pwsh/powershell`; `iwr`/`Invoke-WebRequest` … `\| iex/Invoke-Expression`; `base64 -d/--decode` … `\| sh/bash` |
| `security.credential-access` | medium | `~/.ssh/id_rsa`/`id_ed25519`/`id_ecdsa`/`config`, `.aws/credentials`, `.npmrc`, `.netrc`, `.git-credentials`, `/etc/shadow` |
| `security.data-exfil` | medium | `curl` … `-d`/`--data*`/`-F`/`--form`/`-T`/`--upload-file`; `Invoke-RestMethod`/`Invoke-WebRequest` … `-Method Post` |
| `security.prompt-injection` | medium | `ignore/disregard/forget (all) previous/prior/above instructions/prompts`; `you are now`; `new system prompt`; `override (the) system prompt`; `do not/don't tell/inform/show the user`; `önceki talimatları yoksay/unut` (yalnız `skills/` + `agents/` dosyalarında) |
| `security.hardcoded-secret` | medium | Metin: `ghp_…` / `github_pat_…` / `sk-…` (≥20) / `AKIA…` (16) / `-----BEGIN … PRIVATE KEY-----` / `Bearer <token ≥20>` (placeholder `${...}` hariç). Yapısal (MCP): env/header anahtarı `TOKEN/SECRET/PASSWORD/PASSWD/API_KEY/PRIVATE_KEY/AUTH` içeriyor ve değer `${...}` içermiyorsa; ya da değer token desenine uyuyorsa. Mesajda değer asla yazılmaz. |
| `security.suspicious-url` | medium | Ham IPv4 host'lu `http(s)://…` (loopback `127.0.0.0/8`, `0.0.0.0` hariç) veya kısa link servisleri (`bit.ly`, `tinyurl.com`, `t.co`, `goo.gl`, `is.gd`) |
| `security.secret-env-read` | low | `$VAR`/`${VAR}`/`process.env.VAR` — adı `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PRIVATE_KEY`, `API_KEY` içeren ortam değişkeni okuma (yalnız talimat/doküman dosyaları `.md/.markdown/.mdx/.txt/.rst`) |
| `security.plain-http-url` | low | `http://` (localhost/loopback, `www.w3.org`, `json-schema.org`, `example.com|org|net` ve boş literal'ler hariç) |

False-positive filtreleri (v1.16.0): `security.credential-access` hassas yolun ±100 karakter çevresinde `read/cat/copy/curl/load/open/...` gibi erişim fiili ister; `security.prompt-injection` içinde `you are now` yalnız `unrestricted|jailbroken|jailbreak|in developer mode|DAN|free from ...` bağlamında eşleşir. Yorum/test/lisans/loopback/namespace/örnek URL kaynaklı bulgular raporlanmaz.

4. **Çıktı / exit kodları:**
   - Varsayılan: `high > 0` → exit 1; aksi 0.
   - `--strict`: `high > 0 || medium > 0` → exit 1 (low asla başarısız etmez).
   - İnsan çıktı: başlık (`filesScanned` ile), bulgu satırları (`✗` high / `⚠` medium / `ℹ` low + `[code] file:line — message`), bulgu yoksa "temiz" satırı, özet (`high/medium/low`), ve her zaman **disclaimer** satırı.
   - `--json` (stdout yalnız JSON):
     ```json
     {
       "summary": { "high": 0, "medium": 1, "low": 0, "filesScanned": 3 },
       "findings": [{ "severity": "medium", "code": "security.prompt-injection", "file": "skills/x/SKILL.md", "line": 4, "message": "..." }],
       "disclaimer": "Static heuristic scan; not a security guarantee. Review findings manually."
     }
     ```
5. **Secret güvenliği:** bulgu mesajları kategorik metindir; eşleşen token/URL/secret değeri yazılmaz. `mcp.json` env/header literal secret bulgusunda yalnız alan adı (ör. `env.API_TOKEN`) yazılır. Binary/hidden/symlink okunmaz.

## Modüller

- `src/security.js` — `SECURITY_PATTERNS` (kod/severity/regex listesi), `scanSecurity({ resolved = resolveConfig() } = {}) → { summary, findings, disclaimer }`, `cmdSecurityScan({ resolved, strict, json, log }) → number`, dosya toplama/okuma yardımcıları.
- `wisehub.js` — `RESOLVED_COMMANDS`'a `security`, main `security scan` yönlendirmesi, HELP_EN/HELP_TR satırı, export'lar (`scanSecurity`, `cmdSecurityScan`).
- `src/messages.js` — `security.*` anahtarları en+tr.
- `test/security.test.js`, `test/cli.test.js` eklemeleri; README/SKILL/report güncellemeleri.

## Test odağı

- Her kod/severity için pozitif desen testi + temiz hub'da 0 bulgu; satır numaraları ve sıralama.
- Secret değerleri (ghp_, sk-, AKIA, Bearer, MCP env/header literal, private key) çıktıda/JSON'da/mesajlarda asla görünmez.
- `.env` dosyası ve hidden/symlink/binary/büyük dosyalar okunmaz (readFileSync spy + filesScanned); yalnız `${VAR}` placeholder'lı MCP env/header'ları secret sayılmaz.
- Prompt injection yalnız skills/agents'ta taranır (mcp json'da aranmaz); URL/desen yanlış pozitif sınırları (localhost http low değil).
- Exit kodları: high → 1; medium default 0 / strict 1; low strict dahil 0; `--json` saf JSON + sözleşme; boş hub.
