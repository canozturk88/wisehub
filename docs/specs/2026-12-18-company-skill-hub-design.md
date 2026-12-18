# company-skill-hub — Tasarım Spec'i

**Tarih:** 2026-12-18
**Durum:** Onay bekliyor (brainstorming tamamlandı, yaklaşım seçildi: C — Hibrit; reviewer check tamamlandı, kararlar işlendi)
**Hedef platformlar:** Windows + macOS + Linux (aynı kod tabanı)
**Önceki spec:** `docs/specs/2026-12-11-skill-sync-design.md` (kişisel sürüm, v0.1.0)

## Vizyon

wise-skill-hub'ı kişisel bir araçtan çıkarıp, **şirketlerin/ekiplerin kendi AI coding ortamlarını (skill, agent, MCP, hazır setup'lar) kendi git hub'larında yönettiği çok-harness'lı bir hub** haline getirmek. Şirket yeni bir geliştiriciye tek bir repo/URL verir; geliştirici tek komutla kendi makinesine (Mac / Windows / Linux) ve kullandığı her harness'a (Claude Code, opencode, pi, Codex, Cursor, Copilot + özel) otomatik kurar. Tavsiye edilen setup'lar hem şirket içi özel hub'dan hem herkese açık repolardan gelebilir. Şirket çalışanları hub'ı **hem CLI'dan hem web'den** kullanır: hub içeriğinden üretilen statik katalog tarayıcıdan gezilir; sunuculu portal (login, web'den yayınlama/onay) M3'te gelir. Merkezi registry sonradan eklenebilecek şekilde tasarlanır.

## Problem

- Bugünkü araç (v0.1.0) kişisel: `AGENTS` (claude/opencode/pi), `PROTECTED` (`aso`, `ego-browser`), `BMAD_UPDATE_CMD`, Türkçe çıktı ve `~/.agents` yolları koda gömülü; makineler arası aktarım `export-hub`/`import-hub` ile elle tar taşıma.
- Şirket senaryosu: yeni geliştirici işe başlar; şirket ona bir repo/URL/komut verir; geliştirici tek komutla kurar. Ekip ortak skill/agent/MCP/setup'ları merkezden günceller, katkı PR ile olur.
- Aynı ihtiyaç boyut atlıyor: 3 sabit harness yerine şirketin kullandığı tüm harness'lar; yalnız skill değil agent + MCP + "tavsiye edilen setup" paketleri.

## Kullanıcı senaryoları

1. **Onboarding (yeni geliştirici):** `npx wise-skill-hub init <hub-url>` → OS/harness tespiti, hub klonu, config, sync, şirketin `defaultSetups` kurulumu (özet + onay; `--yes` ile otomatik).
2. **Günlük kullanım:** `report`, `check`, `sync`, `hub pull` (git pull + sync), `apply [isim...]`.
3. **Tavsiye/setup paylaşımı:** Ali `setups/frontend-setup.json` ekler (PR) veya `setup publish <dosya>`; başkası `setup list` / `setup show` / `setup install` ile inceler ve kurar.
4. **Katkı:** geliştirici skill'ini hub reposuna `skills/<ad>/SKILL.md` olarak PR ile ekler.
5. **Kişisel eski kullanım:** config dosyası yoksa bugünkü davranış aynen sürer.
6. **Projeye göre öneri:** geliştirici projesini taratır (`scan`); projede kullanılan teknolojiler (ör. React Native + Expo, .NET, Python, Postgres) tespit edilir ve hub'daki etiketli setup'lar önerilir; isterse tek komutla kurar.
7. **Web'den keşif:** çalışan tarayıcıdan şirket hub kataloğunu açar (statik host / GitHub Pages veya `wise-skill-hub serve`); setup/skill/agent/MCP'leri arar, filtreler, detayı ve kurulum komutunu görür.

## Hedefler / Hedef olmayanlar / Anti-hedefler

**Hedefler**
- G1. Koddaki kişisel varsayımları config'e taşı; yeni şirket kurulumunda hiçbir kişisel isim/komut gömülü olmasın.
- G2. Çoklu harness: adapter tabanlı; yerleşik claude, opencode, pi, codex, cursor, copilot + kullanıcı tanımlı custom harness. Yetenek matrisi: `skills` / `agents` / `mcp`.
- G3. Şirket hub'ı = git reposu (layout aşağıda); `init` + `hub pull`; kişisel hub (`~/.agents`) ile geriye uyum.
- G4. Setup (tavsiye) katmanı: skills + agents + mcp; kaynaklar: hub + `setupSources` (public/private git). `list` / `show` / `install` / `publish`.
- G5. Tek komut onboarding: Windows, macOS, Linux.
- G6. Güvenlik: preview/onay, backup, drift'e dokunmama, MCP merge çakışma tespiti, kaynak (provenance) gösterimi.
- G7. Merkezi registry'ye (sunucu/API) genişleyebilir veri modeli (yaklaşım C).
- G8. Proje tarama: projenin teknoloji yığınını tespit edip ilgili setup'ları (skill/agent/MCP içerebilen) önerir (`scan [path]`); öneri kural tabanlıdır, ağ gerektirmez.
- G9. Web kataloğu: hub içeriğinden sıfır bağımlılıkla statik HTML kataloğu üretilir (`site`), yerelde önizlenir (`serve`); arama/filtre, detay, kurulum komutu. Sunucu gerektirmez.

**Hedef olmayanlar (v1)**
- Sunuculu portal/registry: API, login, roller, web'den yayınlama/onay (M3).
- Proje-seviye skill'ler; plugin marketplace senkronu.
- Windows servisi/GUI; otomatik git push/commit.

**Anti-hedefler**
- Kullanıcının mevcut MCP/agent dosyalarını sessizce ezmek yasak.
- Mevcut kişisel kurulumu bozmak yasak (config'siz mod bugünküyle aynı davranır).
- Ağ yokken çökmek yasak (check/envanter çalışmaya devam eder).

## Kararlar (kullanıcı onaylı)

| Karar | Seçim |
|---|---|
| Yaklaşım | **C — Hibrit:** bugün git tabanlı hub + CLI, registry kapısı açık |
| Setup kaynakları | **İkisi birden:** şirket gizli hub'ı + public repo, aynı format |
| Setup içeriği | skill + agent + MCP (MCP en hassas parça: harness config merge) |
| Harness kapsamı | Mevcut 3'ün ötesi (bu makinede Codex, Cursor, Copilot dizinleri var) + config'le custom |
| Onboarding | Şirket verir (repo/URL), geliştirici tek komutla Mac/Windows/Linux'a otomatik kurar |
| Referans model | BMAD v7 dağıtımı: git repo + `skills/` layout + çoklu tool hedefi + modül paylaşımı |
| Kişisel hub + şirket `init` | **A:** şirket klonu aktif hub olur; `~/.agents` kişisel hub'ı dokunulmadan kalır (otomatik merge yok) |
| `scan` öneri birimi | Yalnız **setup**'lar (skill/agent/MCP setup içinde gelir) |
| Web yüzeyi | **C — Kademeli:** CLI çekirdeği → setup/scan → statik/yerel katalog (`site`/`serve`) → sunuculu portal (M3) |

## Yaklaşımlar (özet)

- **A — Git tabanlı hub + CLI:** sunucu yok; şirket reposu hub olur. En basit, mevcut mimarinin doğal devamı.
- **B — Merkezi sunucu/registry:** API, web katalog, auth, sürüm/onay. Daha çok ürün ama backend + hosting yükü.
- **C — Hibrit (seçilen):** A ile başla; manifest, kaynak (source) ve setup modellerini B'ye genişleyebilecek şekilde tasarla. Registry (M3) sonradan aynı veri modelini sunar.

## Mimari

### Hub kökü ve yollar

- `hubRoot` = hub deposunun kökü.
- Bugünkü kişisel hub: `hubRoot = ~/.agents` (içinde `skills/` ve `.skill-lock.json` zaten var → birebir uyumlu).
- Yeni şirket hub'ı klonu: `~/.wise-skill-hub/hub` (init `--dir` ile değiştirilebilir).
- Türetilen yollar: `skillsDir = <hubRoot>/skills`, `lockFile = <hubRoot>/.skill-lock.json`, `agentsDir = <hubRoot>/agents`, `mcpDir = <hubRoot>/mcp`, `setupsDir = <hubRoot>/setups`, şirket ayarları `<hubRoot>/hub.json`.
- Kullanıcı config: `~/.wise-skill-hub/config.json`.
- Öncelik: CLI flag > kullanıcı config > `<hubRoot>/hub.json` > yerleşik varsayılan.

**Şirket hub repo layoutu** (git repo; private ya da public):

```
<company-hub>/
├── hub.json                   # şirket varsayılanları: defaultSetups, protected, updates, lang
├── .skill-lock.json           # skills CLI lockfile (mevcut format)
├── skills/<name>/SKILL.md     # hub skill'leri
├── agents/<name>.md           # kanonik agent tanımları (frontmatter + prompt)
├── mcp/<name>.json            # MCP sunucu tanımları (adapter-bağımsız)
└── setups/<name>.json         # tavsiye setup'ları
```

### Config şeması

`~/.wise-skill-hub/config.json`:

```json
{
  "version": 1,
  "hub": {
    "root": "~/.wise-skill-hub/hub",
    "remote": "git@github.com:acme/ai-hub.git",
    "branch": "main"
  },
  "harnesses": {
    "claude": { "enabled": true },
    "codex": { "enabled": true },
    "cursor": { "enabled": false },
    "myagent": { "skillsDir": "~/myagent/skills", "agentsDir": null, "mcp": null }
  },
  "protected": ["aso", "ego-browser"],
  "updates": {
    "bmad": {
      "kind": "npm",
      "pkg": "bmad-method",
      "versionFile": "~/.agents/skills/bmod-core-tools/bmod.toml",
      "cmd": "npx bmad-method@latest install"
    }
  },
  "setupSources": [
    { "name": "public", "url": "https://github.com/some/agent-setups.git", "branch": "main" }
  ],
  "lang": "tr"
}
```

- `harnesses.<id>.enabled: false` → atlanır. Bilinmeyen id + path'lerle custom harness tanımlanır (`~` genişletilir).
- Yerleşik adapter tanımları (yollar + yetenekler) kodda; config yalnız override/ekler.
- `protected`: sync/convert/import/setup install'da dokunulmayan skill isimleri.
- `updates`: `check`/`apply`'in özel güncelleyicileri (bugünkü bmad özel mantığı buraya taşınır; generic `npm` + `versionFile` desteği).
- `lang`: `tr` | `en` mesaj tablosu. Config yoksa (legacy mod) bugünkü gibi `tr`; config varsa ve hiçbir katman `lang` vermediyse varsayılan `en`. `init` yalnız `--lang` verildiyse yazar (aksi halde `hub.json` ya da varsayılan geçerli).
- `setupSources`: git URL'leri; önbellek `~/.wise-skill-hub/sources/<name>/`; yalnız `setup list --refresh` (veya `setup source refresh`) klonlar/fetch eder; diğer komutlar önbelleği okur.
- **Katmanlama ve birleştirme:** skalar alanlarda (ör. `lang`, `hub.root`) user config > `hub.json` > varsayılan (tam değer). `protected`: birleşim (union). `setupSources`: önce hub listesi, sonra user listesi; aynı ad/url tekilleştirilir. `updates`: anahtar bazında merge, çakışmada user kazanır. `harnesses`: harness bazında alan merge'i, user kazanır. `hub.json` şunları tanımlayabilir: `defaultSetups`, `protected`, `updates`, `lang`, `setupSources`; harness yolları makineye özgü olduğundan yalnız user config'de olur.
- **`init` ne yazar:** minimal user config — `version`, `hub.root` (klonlandıysa `remote`/`branch`), tespit edilen harness'lar; `lang` yalnız `--lang` verildiyse; legacy-adopt modunda davranışı korumak için `protected` + `updates` (legacy değerler) açıkça yazılır. Diğer her şey `hub.json`/varsayılandan gelir.

### Harness adapter modeli

```
Adapter {
  id: string
  capabilities: { skills: bool, agents: bool, mcp: false | 'json' | 'toml' }
  skillsDir, agentsDir?, mcpConfig? (+ format/keyPath)
  detect(): bool
}
```

Yerleşik tablo (yeni harness yolları/formatları plan fazında bu makinede + resmi dokümanlarda doğrulanacak):

| id | skillsDir | agentsDir | MCP |
|---|---|---|---|
| claude | `~/.claude/skills` | `~/.claude/agents` | `~/.claude.json` → `mcpServers` (JSON) |
| opencode | `~/.config/opencode/skills` | doğrulanacak | doğrulanacak |
| pi | `~/.pi/agent/skills` | doğrulanacak | doğrulanacak (olmayabilir) |
| codex | `~/.codex/skills` | `~/.codex/agents` | `~/.codex/config.toml` (TOML; desteklenmezse raporlanır) |
| cursor | `~/.cursor/skills` | doğrulanacak | `~/.cursor/mcp.json` (JSON) |
| copilot | `~/.copilot/skills` | doğrulanacak | doğrulanacak |

Kurallar:
- **Skills:** bugünkü mekanizma — Windows'ta junction, macOS/Linux'ta symlink, olmazsa kopya fallback. `report` / `sync` / `planSync` mantığı korunur.
- **Agents:** kanonik dosya `agents/<name>.md` (Claude-style frontmatter: `name`, `description`; gövde: prompt). Adapter destekliyorsa harness'ın agents dizinine **kopyalanır** (link değil). Missing → yaz; identical → atla; different → yedekle + üzerine yaz (`--apply` onayıyla). Desteklemeyen harness için önizlemede "desteklenmiyor" satırı.
- **MCP:** yalnız `mcp` yeteneği olan adapter'lara. JSON ise: oku → anahtarı merge et → yedekle → yaz (diğer anahtarlar korunur). TOML (codex) v1'de desteklenmiyorsa net şekilde raporlanır; güvenli minimal yazıcı plan fazında değerlendirilir.

### Setup (tavsiye) formatı

`setups/<name>.json` — **JSON** seçildi (sıfır bağımlılık korunur, YAML parser yazılmaz):

```json
{
  "name": "frontend-setup",
  "description": "Frontend geliştirme için önerilen kurulum",
  "recommendedBy": "ali",
  "tags": ["react", "nextjs", "typescript"],
  "skills": ["ui-ux-pro-max", "frontend-design"],
  "agents": ["code-reviewer"],
  "mcp": ["github", "playwright"]
}
```

- `tags`: öneri eşleştirmesi için teknoloji etiketleri (opsiyonel; yoksa setup yine listelenir, `scan` eşleştirmez).
- `skills`: hub'da ya da kaynak repoda `skills/<name>/` çözülür; kaynakta varsa hub'a kopyalanır (missing); hub'da farklıysa yedek + üzerine (`--apply`).
- `agents`: hub/kaynak `agents/<name>.md`.
- `mcp`: hub/kaynak `mcp/<name>.json`:

```json
{
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-github"],
  "env": { "GITHUB_TOKEN": "${GITHUB_TOKEN}" },
  "description": "GitHub MCP sunucusu",
  "sourceUrl": "https://github.com/github/github-mcp-server"
}
```

- `${VAR}` apply anında ortamdan çözülür; eksikse o sunucu atlanır + hata mesajı (yarım config yazılmaz).
- Metadata alanları (`description`, `sourceUrl`, `tags`) **harness config'ine yazılmaz**; yalnız sunucu tanımı (`command`, `args`, `env`, `url`, `type`, `headers`) merge edilir. `sourceUrl` provenance içindir.

**Dış araç örneği (pgbot):** Postgres zekâsı için MCP sunucusu + skill + plugin sunan bir araç (`pgrundev/pgbot`). Şirket/curator bunu hub'a vendor eder:
- `mcp/pgbot.json` → `{ "command": "npx", "args": ["-y", "@pgbot/cli", "mcp"], "env": { "DATABASE_URL": "${DATABASE_URL}" }, "sourceUrl": "https://github.com/pgrundev/pgbot" }` (kesin komut/argüman pgbot dokümanından doğrulanır)
- `skills/pgbot/` → pgbot'un `skills/` içeriği hub'a kopyalanır (PR ile incelenir)
- `setups/postgres.json` → `{ "name": "postgres", "tags": ["postgres", "sql"], "recommendedBy": "ali", "skills": ["pgbot"], "mcp": ["pgbot"] }`

Böylece `scan`, Postgres kullanan bir projede bu setup'ı önerir: "Postgres tespit edildi → pgbot MCP + skill kurulsun mu?" (`setup install postgres`).
- `recommendedBy` ve `description` önerilir (zorunlu değil); `name` dosya adıyla eşleşmeli (doğrulama).
- İsim doğrulama: `[a-z0-9][a-z0-9._-]*`; `..` ve mutlak yollar reddedilir.

### Kaynaklar (sources)

- Hub her zaman ilk kaynaktır.
- `setupSources`: `{name, url, branch?}`; önbellek `~/.wise-skill-hub/sources/<name>`; yalnız `setup list --refresh` (veya `setup source refresh`) → git clone/fetch/pull. Önbellekte olmayan kaynak için diğer komutlar "kaynak henüz çekilmemiş" satırı basıp devam eder (ağa çıkmaz).
- Aynı isim çakışırsa hub önceliklidir; `list` kaynağı gösterir; `install` hangi kaynaktan geldiğini yazar; `source:setup` qualified adı opsiyonel desteklenir.
- Bir kaynak repo aynı layoutu kullanır: `setups/`, `skills/`, `agents/`, `mcp/`. BMAD modülleri gibi `skills/` içeren repolar da bu düzene oturur (BMAD'ın `npx skills add` ile eklenen skill'leri hub'da zaten mevcut).
- **Provenance:** `show`/`install` önizlemesinde her kalemin kaynağı (`hub`, `<source>/<setup>`, `recommendedBy`) yazılır.

### Proje tarama ve öneri (scan)

- Dedektörler yerleşik ve deterministiktir: dosya varlığı (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `*.csproj`, `Dockerfile`, `docker-compose.yml`, `.github/workflows/`) + manifest içeriği (`dependencies`/`devDependencies` ad eşleşmeleri, `requires-python`, compose servis imajları vb.).
- Örnek: `docker-compose.yml`'de `image: postgres`, `package.json`'da `pg` / `prisma` / `drizzle-orm` / `typeorm` gibi sürücüler → `postgres`, `sql` etiketleri.
- Etiketler normalize edilir (küçük harf, `-`); setup'ların `tags` alanıyla kesişim skora göre sıralanır (kaç etiket eşleşti).
- **Setup tek kalemlik olabilir:** yalnız MCP, yalnız skill ya da ikisini birden içerebilir. Ör. `setups/postgres.json` → `mcp: ["pgbot"]` + `skills: ["pgbot"]`; böylece `scan`, Postgres kullanan bir projeye "Postgres MCP / skill öneriliyor" diyebilir.
- Çıktı örneği:
  ```
  Tespit edilen: typescript, node, postgres
  Önerilen setup'lar:
    ⭐ postgres (2 eşleşme: postgres, sql) — ali · mcp: pgbot, skills: pgbot
       kur: wise-skill-hub setup install postgres
    ⭐ expo-mobile-setup (2 eşleşme: react-native, expo) — ayse · skills: ui-ux-pro-max, ...
  ```
- Gizlilik: `.env` gibi dosyaların içeriği okunmaz/yazdırılmaz; yalnız dosya adı ve manifest sinyalleri kullanılır.
- `--json` çıktısı ajan/otomasyon içindir (tespit edilen etiketler + önerilen setup'lar + eşleşen etiketler).
- Ajan destekli akış: `skill/wise-skill-hub/SKILL.md` güncellenir — ajan `scan --json` çalıştırıp kullanıcıya öneri sunar, kurulum için onay ister.
- v1 bilinçli olarak LLM'siz ve kural tabanlıdır; ağ çağrısı yapmaz. AI destekli sıralama ileride (M3) opsiyoneldir.

### Web yüzeyi (katalog + portal)

**Kademe 1 — Statik/yerel katalog (M2.5):**

- **`wise-skill-hub site [--out <dizin>]`** — hub kökündeki `skills/` (SKILL.md ad + description), `agents/`, `mcp/`, `setups/` ve `hub.json`'dan tek sayfalık statik HTML (+ gömülü JSON veri) üretir (varsayılan çıktı `./wise-skill-hub-site/`). Vanilla HTML/CSS/JS; harici CDN yok; sıfır bağımlılık.
- İçerik: setup kartları (ad, açıklama, `recommendedBy`, `tags`, içerdiği skill/agent/MCP, kopyalanabilir kurulum komutu `wise-skill-hub setup install <ad>`), skill/agent/MCP dizini, metin arama + tag filtresi. Dil `lang` config'ine göre tr/en.
- **`wise-skill-hub serve [--port <port>]`** — aynı kataloğu `node:http` ile yalnız `127.0.0.1` üzerinde sunar (varsayılan port 4173); terminale URL basar; salt-okunur.
- Yayınlama: statik çıktı herhangi bir statik host'a (GitHub Pages / GitLab Pages / intranet) konur; hub reposunda CI ile üretim opsiyonel örnek workflow olarak dokümante edilir.
- Güvenlik: kullanıcı girdisi yok, salt-okunur; SKILL.md/setup açıklamalarından gelen metinler HTML'e yazılırken escape edilir (XSS).

**Kademe 2 — Sunuculu portal (M3):** registry API + auth + roller + web'den yayınlama/onay; CLI'ın konuştuğu aynı veri modeli.

### Komut yüzeyi

Mevcut komutlar korunur ve config'e duyarlı hale gelir: `report`, `check`, `sync [--dry-run]`, `apply [--bmad] [isim...]`, `export-hub`, `import-hub`.

Yeni komutlar:

- **`init [<hub-url|path>] [--dir <yol>] [--harnesses a,b] [--lang tr|en] [--yes]`**
  1. OS + mevcut harness tespiti; hub kaynağı verilmişse klonla (yoksa mevcut/boş hub).
  2. `~/.wise-skill-hub/config.json` yaz (varsa üzerine yazma → hata + öneri).
  3. **Kişisel hub kuralı (kullanıcı kararı A):** `~/.agents/skills` dolu ve `<url>` verilmişse → şirket reposu `~/.wise-skill-hub/hub`'a klonlanır ve **aktif hub** olur; `~/.agents` kişisel hub'ı olduğu gibi kalır, otomatik merge/taşıma yapılmaz (rapor: "kişisel hub'da N skill dokunulmadan duruyor; taşımak için export-hub/import-hub veya PR"). `<url>` verilmemişse mevcut `~/.agents` aktif hub olarak benimsenir (legacy-adopt). Eski hub'a bakan canlı linkler `skip-foreign` olarak raporlanır, dokunulmaz.
  4. `hub.json` varsa `defaultSetups` için önizleme → onay (veya `--yes`) → install + sync.
  5. Özet rapor + "harness'ı yeniden başlat" notu.
- **`harnesses`** — tespit edilen/yapılandırılan harness'lar + yetenekleri (salt-okunur).
- **`hub pull [--no-sync]`** — hub git reposunda `git pull --ff-only` + sync. Kirli çalışma ağacında net hata mesajı verir (git davranışı).
- **`config`** — etkin (birleştirilmiş) config'i yazar (debug).
- **`setup list [--refresh] [--source <ad>]`**
- **`setup show <name>`** — içerik + kurulum önizlemesi (harness başına ne olacak).
- **`setup install <name> [--apply]`** — varsayılan önizleme; `--apply` uygular, sonunda sync.
- **`setup publish <dosya>`** — doğrular, `setups/<name>.json` olarak hub'a kopyalar; commit/push kullanıcıda (v1: yalnız kopyalar + git komutunu önerir).
- **`scan [path] [--json]`** — proje dizinini (varsayılan `.`) tarar, teknoloji etiketlerini çıkarır ve `tags` eşleşen setup'ları önerir (salt-okunur, ağsız).
- **`site [--out <dizin>]`** — hub içeriğinden statik HTML kataloğu üretir (M2.5).
- **`serve [--port <port>]`** — kataloğu `127.0.0.1`'de localhost'ta açığa çıkarır (M2.5, salt-okunur).

Çıktı / exit kodları: 0 = başarı, 1 = başarısız action var; önizleme komutları 0.

### Onboarding akışı (şirket → geliştirici)

```bash
# Şirketin onboarding README'sindeki tek satır:
npx wise-skill-hub init https://github.com/acme/ai-hub
```

1. OS tespiti (win32 / darwin / linux) — link türü otomatik.
2. Harness tespiti: dizinler var mı; olanlar enabled, olmayanlar not edilir (`--harnesses` ile zorlanabilir).
3. Hub clone → `~/.wise-skill-hub/hub`; `hub.json` okunur (`defaultSetups`, `protected`, `updates`, `lang`).
4. Config yazılır.
5. Plan gösterilir: skills link planı + default setup'lar (skill/agent/MCP). Onay (`[y/N]` veya `--yes`) → sync + setup install.
6. Özet: kaç skill, hangi harness, ne kuruldu; sonraki komutlar (`hub pull`, `setup install ...`).

Linux: symlink + `~` yolları aynı; tar/platform davranışı mevcut; yollar `os.homedir()` + `path.join` ile platform bağımsız kalır.

### Güvenlik ve kurallar

- Onaysız mutation yok: `setup install` preview ister (`--apply`); `init` interactive onay (`--yes` ile otomatik); MCP config yazımı her zaman backup'lı; `sync` mevcut davranışını korur (`--dry-run` var).
- Backup: `~/wise-skill-hub-backup-<tarih>/` — alt klasörler `hub/`, `agents/<harness>/`, `mcp/<harness>/`.
- DRIFT: sync kuralı aynı (dokunma, raporla). Setup install'da `--apply` kullanıcı onayıdır: missing kur, identical atla, different yedekle + üzerine yaz (import-hub semantiğiyle tutarlı); PROTECTED ve local symlink'e dokunma.
- MCP: config yedeklenmeden yazılmaz; aynı ad farklı tanım → önizlemede ⚠, apply'da yedek + üzerine yaz; diğer anahtarlar korunur.
- Setup'tan gelen skill'ler lockfile'a `sourceType: "setup"` ile yazılır; `check` bu girdileri upstream kontrolüne sokmaz.
- Kaynak repolardan gelen isimler doğrulanır (path traversal yok); repodaki symlink'ler kopyalanmaz/atlanır.
- `setup install --apply` sonunda `sync` otomatik çalışır.

### Davranış netleştirmeleri (reviewer soruları sonrası)

- **`apply` ve hub kökü:** `npx skills update -g -y` yalnız `hub.root === ~/.agents` (legacy/kişisel) iken çalışır. Şirket klonu (veya farklı kök) aktifken `apply` skills CLI'yı çağırmaz; yalnız yapılandırılmış `updates` (ör. bmad) çalışır + sync. Skill güncellemeleri `hub pull` (git) ve PR akışıyladır. `check` aktif hub kökünün `.skill-lock.json` dosyasını okur.
- **`sync` yalnız skill'lere dokunur.** Hub'daki `agents/` ve `mcp/` birer katalogdur; harness'lara yazılmaları yalnız `setup install --apply` ile ve kullanıcı onayıyla olur (`sync`/`hub pull` MCP/agent yazmaz). `report` skill envanterini raporlar; agent/MCP önizlemesi `setup show/install` çıktısındadır.
- **Setup kaynak çözümlemesi:** `setup install --apply` bir kalemi önce hub'da arar; yalnız setupSource'ta varsa tanımı hub'a kopyalar (`skills/`, `agents/`, `mcp/`) — hub tek doğruluk kaynağı kalır. Git klonunda bu değişiklikler untracked kalır; çıktı "commit/PR etmeyi düşün" notu verir.
- **Lockfile:** yalnız setupSource'tan hub'a kopyalanan (veya hub'daki farklı içerikli bir skill'in üzerine yazılan) skill'ler için `sourceType: "setup"`, `source: "setup:<ad>"` yazılır; bu girdileri `check` upstream kontrolüne sokmaz. Hub'da zaten olan ve dokunulmayan skill'lerin mevcut lock kayıtları korunur.
- **Setup kaynakları ağ davranışı:** kaynak repolar yalnız `setup list --refresh` (veya `setup source refresh`) ile klonlanır/güncellenir. `list/show/install/scan` yalnız önbelleği okur; önbellekte olmayan kaynak için "kaynak henüz çekilmemiş: setup list --refresh" satırı basılır ve diğer kaynaklarla devam edilir. `scan` hiçbir koşulda ağa çıkmaz.
- **`scan` yalnız setup önerir** (skill/agent/MCP item'ları setup içinde gelir); `--json` sözleşmesi: `{ detectedTags: [...], recommendations: [{ name, source, recommendedBy, matchedTags, score, skills, agents, mcp }] }`.
- **Yabancı symlink:** harness'ta canlı duran ama hedefi aktif `skillsDir` dışında olan linkler (`~/.agents` kişisel hub'ına bakan eski linkler gibi) `skip-foreign` action'ı ile raporlanır; `sync` bunları dönüştürmez/silmez, kullanıcı kararı bekler.

### Geriye uyumluluk

- Config dosyası yoksa: bugünkü davranış aynen (3 ajan, PROTECTED 2 isim, BMAD komutu, hub `~/.agents`, Türkçe).
- Mevcut testler regresyonsuz geçmeli; yeni davranışlar testlerle gelir.
- `export-hub` / `import-hub` korunur (eski makineler arası transfer).

### Kod düzeni

- Sıfır bağımlılık ve CommonJS kalır; ancak tek dosya büyümeyi taşıyamaz → `src/` altında modüller: `config.js`, `harnesses.js`, `sync.js`, `setups.js`, `mcp.js`, `hub-git.js`, `messages.js` (tr/en). `wise-skill-hub.js` ince bin girişi olur, mevcut export'lar korunur (testler kırılmasın).
- Testler `node --test` ile; mevcut `wise-skill-hub.test.js` yeşil kalır.

### Test stratejisi

- Birim: config merge/öncelik (skalar/union/anahtar merge), adapter tespiti/yolları (tmp home), JSON MCP merge (yeni/aynı/çakışma/backup/diğer anahtarlar korunur, `${VAR}` eksik), setup doğrulama/çözümleme/kaynak önceliği, path traversal reddi, agent install (missing/identical/different), init akışı (fake git/tar/spawn; kişisel hub + URL → karar A; `skip-foreign`), hub pull, şirket kökünde `apply`'ın skills CLI çağırmaması, lockfile `sourceType: "setup"` davranışı, önbelleksiz kaynakta ağsız davranış, `scan --json` sözleşmesi, legacy config'siz davranış (mevcut testler).
- Platform: `process.platform` enjeksiyonlu birim testleri; bu makinede (Windows) gerçek duman testi; Mac/Linux elle kontrol listesi.
- Çıktı testleri davranış odaklı (string'lere aşırı bağlanmadan).

### Fazlar

Bu bir **proje** — 3 milestone:

- **M1 — Çekirdek çok-harness + config + git hub + onboarding:** config altyapısı; adapter tablosu (claude/opencode/pi/codex/cursor/copilot + custom); mevcut komutların config'e taşınması; `init`, `harnesses`, `hub pull`, `config`; git klon; legacy uyum; modülerleşme. Skills seviyesinde onboarding burada çalışır.
- **M2 — Setup/tavsiye katmanı + proje tarama:** setup şeması (`tags` dahil), kaynaklar, `setup list/show/install/publish`; agent kurulumu; JSON MCP merge; provenance; backup; `scan [path] [--json]` (teknoloji tespiti → setup önerisi); SKILL.md sarmalayıcı güncellemesi.
- **M2.5 — Web kataloğu (statik/yerel):** `site [--out]` + `serve [--port]`; arama/filtre, setup detayı + kurulum komutu, XSS escape, tr/en; örnek CI workflow'u.
- **M3 — Registry + portal (opsiyonel/sonraki):** merkezi katalog API'si, auth/roller, web'den yayınlama/onay, kurumsal yönetim; ticari paketleme.

## Plan fazında araştırılacaklar (açık maddeler)

1. Yeni harness'ların (opencode, pi, codex, cursor, copilot) agent ve MCP yolları/formatları — bu makinede canlı inceleme + resmi dokümanlar.
2. Codex TOML MCP yazımı: v1'de destekle ya da raporla; güvenli minimal yazıcı değerlendirmesi.
3. `skills` CLI'ın çoklu hedef desteğiyle ilişki (hub tek kaynak; `skills add` ile kaynak ekleme).
4. npm paket adı/yayın (`wise-skill-hub`), lisans/ticari model, marka adı.
5. Agent formatlarının harness'lar arası taşınabilirliği (hangi harness agent'ı nasıl tanımlıyor).
6. `init` sonrası harness yeniden başlatma dışında ek adım gerekli mi.
7. `scan` dedektör kapsamı ve etiket sözlüğü (v1: node, typescript, react, nextjs, react-native, expo, python, dotnet, go, rust, docker, github-actions, postgres, sql; genişletme config'ten mi kodla mı).
8. Web kataloğu: statik çıktı tek dosya HTML mi ayrı varlıklar mı; SKILL.md frontmatter `description` ayıklama; örnek CI workflow'u.
9. **Bilinen kırık (plan fazında düzeltilecek):** mevcut `export-hub`/`import-hub` testlerinin 4'ü bu Windows makinesinde kırık — `tar --force-local` bu makinedeki bsdtar tarafından desteklenmiyor; tar uyumluluğu (destek tespiti/fallback) düzeltilmeli.

## Kapsam dışı (YAGNI)

- Web UI, auth, RBAC, hosted SaaS (M3'e kadar).
- Scheduler / hook otomasyonu.
- Otomatik git commit/push.
- Plugin-kanal skill'lerinin senkronu (marketplace kendi günceller).
- Proje-seviye skill'ler (yalnız global kullanıcı dizinleri).
