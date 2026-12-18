# wise-skill-hub

_[English](README.md) · Türkçe_

Hub tabanlı skill senkronizasyonu + güncelleme kontrolü + setup (skill/agent/MCP) kataloğu + proje tarama (Claude Code / opencode / pi + 6 yerleşik harness).
Çapraz platform: Windows + macOS + Linux. Sıfır bağımlılık, Node ≥ 18.

- **Hub:** kişisel/legacy varsayılan `~/.agents/skills` + `~/.agents/.skill-lock.json`; şirket hub'ı `~/.wise-skill-hub/hub`
- **Ajanlar:** `~/.claude/skills` · `~/.config/opencode/skills` · `~/.pi/agent/skills` (+ codex, cursor, copilot)
- **Link türü:** Windows → junction (admin gerektirmez), macOS/Linux → symlink

## Kurulum

npm'e publish GEREKMEZ — dağıtım GitHub üzerinden yapılır (repo public olmalı):

```bash
# 1) Kalıcı kurulum (önerilen): clone + npm link (npm install gerekmez — sıfır bağımlılık)
git clone https://github.com/canozturk88/wise-skill-hub ~/wise-skill-hub    # Windows'ta: C:\Projects\wise-skill-hub
cd ~/wise-skill-hub
npm link
wise-skill-hub --help

# 2) Kurulum yapmadan tek seferlik (npx, doğrudan GitHub'dan; npm registry kullanılmaz)
npx -y github:canozturk88/wise-skill-hub --help
npx -y github:canozturk88/wise-skill-hub init <hub-url>
```

> `npx github:...` repo public olduğunda çalışır ve her seferinde GitHub'dan çeker; sürüm sabitlemek için `github:canozturk88/wise-skill-hub#v0.1.0` (tag/commit) yazılabilir. Repo private ise git kimlik doğrulaması gerekir veya clone + `npm link` kullanılır.

## Komutlar

| Komut | Ne yapar |
|---|---|
| `wise-skill-hub init [hub-url] [--dir dizin] [--harnesses a,b] [--lang tr\|en] [--yes]` | Kurulum/onboarding: şirket hub'ını klonlar veya kişisel hub'ı sahiplenir; config yazar, onayla senkronlar |
| `wise-skill-hub report [--md dosya]` | Envanter matrix'i + drift/öksüz/kırık bulguları |
| `wise-skill-hub check` | Salt-rapor güncelleme kontrolü (GitHub API tarih/SHA + bmad npm sürümü) |
| `wise-skill-hub sync [--dry-run]` | Hub→etkin harness senkronu (eksik link, kopya→link, taşıma, ölü link temizliği) |
| `wise-skill-hub apply [isim...]` | Güncelleme uygular: hub yedeği + `npx skills update -g -y` + otomatik senkron (şirket kökünde skills CLI atlanır) |
| `wise-skill-hub apply --bmad` | bmad reinstall (`npx bmad-method@latest install` — 7.x'e geçildi, 2026-12-11) |
| `wise-skill-hub export-hub [dosya]` | Hub + lock'u tar.gz olarak dışa aktar (default: `~/wise-skill-hub-export-<tarih>.tar.gz`) |
| `wise-skill-hub import-hub <dosya> [--apply]` | Archive'dan hub'ı karşılaştırmalı kur — default salt-rapor; `--apply` different'i yedekleyip üzerine yazar |
| `wise-skill-hub harnesses` | Harness tablosu: 6 yerleşik + custom, etkin/tespit durumu ve yetenekler |
| `wise-skill-hub config` | Etkin (katmanları birleşmiş) config'i JSON olarak yazar |
| `wise-skill-hub hub pull [--no-sync]` | Şirket hub'ı dizininde `git pull --ff-only` + senkron (`--no-sync` ile yalnız pull) |
| `wise-skill-hub setup list [--refresh] [--source <ad>]` | Hub + `setupSources` kaynaklarındaki setup'ları listeler (`--refresh` kaynakları git ile klonlar/pull eder) |
| `wise-skill-hub setup show <ad>` | Setup içeriği + kurulum planı önizlemesi (hangi harness'a ne yazılacak; ağsız) |
| `wise-skill-hub setup install <ad> [--apply]` | Varsayılan **önizleme**; `--apply` skill/agent/MCP kurar (backup + lockfile + otomatik sync) |
| `wise-skill-hub setup publish <dosya>` | Setup dosyasını doğrular, hub'a `setups/<ad>.json` olarak kopyalar (çakışmada mevcut dosya yedeklenir) |
| `wise-skill-hub scan [dizin] [--json]` | Proje dizinini (varsayılan `.`) tarar, teknolojilere göre setup önerir (salt-okunur, ağsız) |
| `wise-skill-hub site [--out <dizin>]` | Hub içeriğinden tek dosyalık statik HTML web kataloğu üretir (default: `./wise-skill-hub-site`) |
| `wise-skill-hub serve [--port <port>]` | Kataloğu yalnız `127.0.0.1` üzerinde yerelde sunar (salt-okunur; default port 4173) |

> Not: `check` ile `apply --bmad` artık aynı hedefte: npm **latest** (7.x — geçiş 2026-12-11). v7'de yerel sürüm işareti `~/.agents/skills/bmod-core-tools/bmod.toml` (`[bmod] version`); eski `~/_bmad/_config/manifest.yaml` yalnız v6 yedeği olarak okunur.
>
> Not (uv/Python): v7 installer `uv run setup.py` çağırır. uv'nin yönettiği Python TLS'te çökerse (`OPENSSL_Uplink … no OPENSSL_Applink`) `UV_PYTHON` ile çalışan bir sistem Python'u seçin — bu makinede kalıcı çözüm: kullanıcı ortam değişkeni `UV_PYTHON=3.14`.

## Config katmanları

İki dosya katmanı birleştirilir; CLI bayrakları her zaman en üsttedir:

1. **Kullanıcı config'i:** `~/.wise-skill-hub/config.json` (`hub.root`, `hub.remote`/`branch`, `harnesses`, `protected`, `updates`, `lang`).
2. **Şirket hub config'i:** `<hubRoot>/hub.json` (`defaultSetups`, `protected`, `updates`, `lang`, `setupSources`).

Öncelik: CLI flag > kullanıcı config > `<hubRoot>/hub.json` > yerleşik varsayılan. `protected` birleşim (union), `updates` ve `harnesses` anahtar bazında merge (kullanıcı kazanır). `wise-skill-hub config` etkin sonucu JSON olarak gösterir; bozuk JSON veya geçersiz `lang` sessizce yok sayılmaz — net hata + çıkış kodu 1.

**Legacy uyumluluk:** `~/.wise-skill-hub/config.json` yoksa davranış eskisiyle aynıdır (legacy mod): hub kökü `~/.agents`, yalnız `claude`/`opencode`/`pi` etkin, `protected = {aso, ego-browser}`, `lang = tr`, güncellemeler `updates.bmad` / skills CLI üzerinden.

## Çoklu harness

6 yerleşik harness: `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot`. Legacy modda yalnız ilk üçü etkindir; config varken dizini tespit edilen harness'lar etkinleşir (`--harnesses claude,cursor` ile zorlanabilir). `~/.wise-skill-hub/config.json` içindeki `harnesses.<id>` ile `enabled` kapatılabilir veya bilinmeyen bir id + `skillsDir`/`agentsDir` ile custom harness tanımlanabilir (`~` genişletilir). `wise-skill-hub harnesses` tüm tabloyu listeler. `sync` yalnız skill'lere dokunur; agent/MCP yazımı yalnız `setup install --apply` ile ve kullanıcı onayıyla olur.

## Şirket onboarding'i

```bash
# Kurulum yapmadan (GitHub'dan, npm publish gerekmez):
npx -y github:canozturk88/wise-skill-hub init <hub-url>   # hub'ı ~/.wise-skill-hub/hub'e klonlar, config yazar, onayla senkronlar
# (clone + npm link kurulumunda kısaca: wise-skill-hub init <hub-url>)
wise-skill-hub hub pull                      # güncellemeleri çek + senkronla
```

`init` mevcut kişisel hub'a (`~/.agents`) dokunmaz; kişisel skill'ler yerinde kalır. Mevcut config varsa üzerine yazmaz. Onaysız mutation yoktur: plan önizlenir ve onay istenir (`--yes` ile otomatik). Şirket hub'ında `hub.json` varsa `defaultSetups` planı önizlemeye eklenir ve onaydan sonra kurulur (skill linki + agent + MCP; bulunmayan setup adı uyarı satırıyla atlanır, çıkış kodunu değiştirmez).

## Setup'lar (tavsiye)

Setup, bir tavsiye paketidir: hub'daki (veya bir `setupSources` kaynağındaki) skill + agent + MCP öğelerini tek adla kurar. Şema (`setups/<name>.json`):

```json
{
  "name": "postgres",
  "description": "Postgres geliştirme için pgbot MCP + skill",
  "recommendedBy": "ali",
  "tags": ["postgres", "sql"],
  "skills": ["pgbot"],
  "agents": [],
  "mcp": ["pgbot"]
}
```

- Ad kuralı: `[a-z0-9][a-z0-9._-]*`; `..`, `/`, mutlak yol reddedilir. `name` dosya adıyla eşleşmelidir.
- `skills`/`agents`/`mcp` listeleri hub'daki `skills/<ad>/`, `agents/<ad>.md`, `mcp/<ad>.json` öğelerine işaret eder; aynı ad bir `setupSources` kaynağında varsa kaynaktaki içerik tercih edilir ve kurulum sırasında hub'a kopyalanır (hub tek doğruluk kaynağı kalır).
- `tags` küçük harfe normalize edilir; `scan` önerileri bu etiketlerle eşleşir.

Komutlar:

```bash
wise-skill-hub setup list                      # hub + önbellekteki kaynaklar (yalnız önbellek; ağ yok)
wise-skill-hub setup list --refresh            # kaynakları git ile klonla/pull et (tek ağlı komut)
wise-skill-hub setup list --source <ad>        # tek kaynağa filtre
wise-skill-hub setup show postgres             # içerik + kurulum önizlemesi
wise-skill-hub setup install postgres          # yalnız önizleme — hiçbir şey yazılmaz
wise-skill-hub setup install postgres --apply  # uygula: skill/agent/MCP yaz, backup al, sync et
wise-skill-hub setup publish ./postgres.json   # setup dosyasını hub'a setups/postgres.json olarak kopyala
```

Kurulum semantiği:

- **Önizleme varsayılan:** `setup install <ad>` yalnız planı (`•` / `✗` satırları) yazar, exit 0. Yazma yalnız `--apply` ile.
- **`--apply`:** eksik öğeleri kurar, aynı içerikli öğeleri atlar, farklı içerikli hub öğelerini `~/wise-skill-hub-backup-<tarih>/` altına yedekleyip üzerine yazar; PROTECTED isimlere ve local symlink'lere dokunmaz. Sonunda otomatik `sync` çalışır.
- **Hatalar:** `${VAR}` ortam değişkeni eksik MCP tanımı harness config'ine hiç yazılmaz (`env-missing`, exit 1); bozuk mevcut harness config JSON'u asla ezilmez (`mcp-config-invalid`, exit 1); eksik/geçersiz kaynak öğesi (`item-missing`/`item-invalid`) raporlanır.
- **Lockfile:** setup'tan hub'a kopyalanan/üzerine yazılan skill'ler `.skill-lock.json`'da `source: "setup:<ad>"`, `sourceType: "setup"` ile kaydedilir; `check` bu girdileri upstream kontrolüne sokmaz.

### Kaynaklar (`setupSources`)

Hub her zaman ilk kaynaktır. Ek git kaynakları `~/.wise-skill-hub/config.json` veya `<hubRoot>/hub.json` içindeki `setupSources` ile tanımlanır:

```json
{
  "setupSources": [
    { "name": "public", "url": "https://github.com/some/agent-setups.git", "branch": "main" }
  ]
}
```

Kaynaklar `~/.wise-skill-hub/sources/<ad>/` altına önbelleklenir ve aynı layoutu kullanır (`setups/`, `skills/`, `agents/`, `mcp/`). Yalnız `setup list --refresh` klon/pull yapar; `list`/`show`/`install`/`publish`/`scan` önbelleği okur, önbellekte olmayan kaynak için uyarı satırı basıp devam eder. Aynı setup adı birden fazla kaynakta varsa hub (veya önceki kaynak) kazanır. Nitelikli ad (`kaynak:setup`) desteklenir; `publish` sonrası commit/PR kullanıcıdadır (`git -C <hubRoot> add setups/<dosya>` ipucu verilir).

### pgbot örneği

Postgres zekâsı için MCP sunucusu + skill sunan pgbot'u hub'a vendor etme örneği:

`mcp/pgbot.json`:

```json
{
  "command": "npx",
  "args": ["-y", "@pgbot/cli", "mcp"],
  "env": { "DATABASE_URL": "${DATABASE_URL}" },
  "sourceUrl": "https://github.com/pgrundev/pgbot"
}
```

`skills/pgbot/SKILL.md`: pgbot'un skill içeriği hub'a PR ile kopyalanır.

`setups/postgres.json`:

```json
{
  "name": "postgres",
  "description": "Postgres MCP + skill (pgbot)",
  "recommendedBy": "ali",
  "tags": ["postgres", "sql"],
  "skills": ["pgbot"],
  "agents": [],
  "mcp": ["pgbot"]
}
```

`DATABASE_URL` ortamda yoksa `setup install postgres --apply` MCP'yi yazmaz ve `env-missing` ile başarısız olur; `scan`, Postgres kullanan bir projede bu setup'ı önerir.

## Proje tarama (`scan`)

```bash
wise-skill-hub scan                 # bulunduğun dizin
wise-skill-hub scan ./uygulama      # dizin belirt
wise-skill-hub scan --json          # makine okunur çıktı
```

`scan` yalnız dosya adı/manifest sinyallerine bakar (`package.json`, `tsconfig.json`, `pyproject.toml`, `requirements.txt`, `docker-compose.yml`, vb.); **`.env*` dosyalarını asla okumaz** ve ağa çıkmaz. Tespit edilen etiketler (`node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql`) hub + kaynak setup'larının `tags` alanıyla kesiştirilir; eşleşen setup'lar skora göre sıralanır.

Örnek çıktı:

```text
Tespit edilen: node, postgres, sql
Önerilen setup'lar:
  postgres [hub] — eşleşen: postgres, sql (skor: 2) — öneren: ali
    kur: wise-skill-hub setup install postgres
```

`--json` sözleşmesi: `{ "detectedTags": [...], "recommendations": [{ "name", "source", "recommendedBy", "matchedTags", "score", "skills", "agents", "mcp", "description" }] }`.

## Web kataloğu (`site` / `serve`)

```bash
wise-skill-hub site                      # ./wise-skill-hub-site/index.html üretir
wise-skill-hub site --out _site          # çıktı dizinini belirt
wise-skill-hub serve                     # http://127.0.0.1:4173/ (varsayılan port)
wise-skill-hub serve --port 8080         # portu değiştir
```

`site`, hub kökündeki `setups/`, `skills/`, `agents/` ve `mcp/` içeriğinden tek dosyalık statik bir katalog (`index.html`) üretir; yalnız `--out` dizinine yazar (varsayılan `./wise-skill-hub-site`). Çıktı harici CDN/kaynak yüklemez; herhangi bir statik host'a veya intranet'e kopyalanabilir, GitHub Pages ile yayınlanabilir. Örnek GitHub Actions workflow'u:

```yaml
name: catalog
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: |
          mkdir -p ~/.wise-skill-hub
          printf '{"version":1,"hub":{"root":"%s"}}' "$GITHUB_WORKSPACE" > ~/.wise-skill-hub/config.json
      - run: npx -y github:canozturk88/wise-skill-hub site --out _site
      - uses: actions/upload-pages-artifact@v3
        with:
          path: _site
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

> Not: `site` kataloğu `hub.root` altındaki `setups/`, `skills/`, `agents/` ve `mcp/` dizinlerini okur. Temiz bir GitHub Actions runner'ında kullanıcı config'i yoksa `resolveConfig()` legacy moda düşer ve `~/.agents` dizinini okur; bu yüzden workflow önce `hub.root`'u checkout dizinine (`$GITHUB_WORKSPACE`) işaret eden bir bootstrap config yazar. Aksi halde boş bir katalog yayınlanır. `npx -y github:...` repo public olduğunda npm publish gerektirmez; `wise-skill-hub` reposu private ise onu ayrıca checkout edip `node <tool-dizini>/wise-skill-hub.js site --out _site` çalıştırın.

`serve` aynı kataloğu `node:http` ile **yalnız `127.0.0.1`** üzerinde, salt-okunur sunar (yalnız `GET`/`HEAD`; hiçbir dosyaya yazmaz). Geçersiz port (`abc`, negatif, `>65535`) veya dolu port net hata + çıkış kodu 1 verir; `--port` verilmezse 4173 kullanılır.

Tarayıcıda katalog üstündeki arama kutusu ve tag düğmeleriyle metin araması + tag filtresi çalışır; her setup kartındaki `wise-skill-hub setup install <ad>` komutu tek tıkla kopyalanabilir. Arayüz dili (`html lang` ve etiketler) config'teki `lang` (`tr`/`en`) değerine uyar.

Güvenlik: hub içeriğinden gelen tüm metinler HTML'e yazılırken kaçışlanır (`escapeHtml`), gömülü JSON `<` → `\u003c` ile güvenli hale getirilir, istemci JS'i veriyi `textContent`/`dataset` ile kullanır; dış ağa çıkılmaz. Katalog bir anlık görüntüdür — hub güncellenince `site` yeniden çalıştırılır.

## Bilinen sınır (M2.5)

- M2 tamam: setup şeması/kaynaklar/`setup list/show/install/publish`, agent (Markdown + codex TOML) ve MCP (JSON merge) kurulumu, `scan`, `init` `defaultSetups` kurulumu.
- M2.5 tamam: `site`/`serve` web kataloğu (`src/site.js` + `src/serve.js`, CLI `site`/`serve`). Sıradaki M3: merkezi registry/portal (auth/roller, web'den yayınlama).
- MCP yazımı yalnız JSON destekleyen harness'larda (`claude`, `cursor`) yapılır; codex/opencode/copilot/pi MCP için `harness-mcp-unsupported` satırı raporlanır. Codex TOML MCP yazıcısı M2'de yok.
- Yeni komutlar (`init`, `harnesses`, `config`, `hub pull`, `setup`, `scan`, `site`, `serve`) tr/en mesaj tablosunu kullanır; eski komut çıktıları Türkçe kalır.
- Şirket hub'ında skill güncellemeleri `hub pull` iledir; `apply` skills CLI adımını atlar.

## Skill sarmalayıcı

```bash
cp -R skill/wise-skill-hub ~/.agents/skills/    # hub'a kopyala
wise-skill-hub sync                              # üç ajanda linkle
```

## Yedek / rollback

- `sync` ve `apply`, değiştirmeden önce `~/wise-skill-hub-backup-<YYYY-MM-DD>/` altına
  move/convert/fix-broken kaynaklarını kopyalar.
- `setup install --apply` ve `setup publish` farklı içerikli hedefleri aynı backup dizinine yedekler:
  hub skill `hub/<ad>/`, hub agent `hub/agents/<ad>.md`, hub MCP `hub/mcp/<ad>.json`,
  setup dosyası `hub/setups/<ad>.json`, harness agent `agents/<harness>/<dosya>`,
  harness MCP config `mcp/<harness>/<dosya>`.
- `apply` isimsiz çalışınca (full update) tüm hub yedeklenir + uyarı basar.

## Testler

```bash
npm test   # node --test (kök wise-skill-hub.test.js + test/*.test.js)
```

## Mac kurulumu

1. `git clone https://github.com/canozturk88/wise-skill-hub ~/wise-skill-hub && cd ~/wise-skill-hub`
2. `npm link`
3. `wise-skill-hub check && wise-skill-hub report` — yollar `os.homedir()` tabanlı; Mac'te aynı dizinler kullanılır
4. Link türü otomatik: macOS'ta normal symlink (junction yalnız Windows'ta kullanılır)
5. `wise-skill-hub sync --dry-run` → onay → `wise-skill-hub sync`
6. Skill sarmalayıcı: `cp -R skill/wise-skill-hub ~/.agents/skills/` sonra `wise-skill-hub sync`

## Makinelar arası aktarım (Windows ↔ Mac)

Makineların hub'ları bağımsızdır; skill'ler makine başına kurulur. Tek komutla transfer:

1. `wise-skill-hub export-hub` — `~/wise-skill-hub-export-<tarih>.tar.gz` üretir (hub + lockfile).
2. Dosyayı diğer makineye taşı (scp / usb / airdrop — size ne varsa).
3. `wise-skill-hub import-hub <dosya>` — **önizleme**: identical/missing/different raporu (hiçbir şey yazmaz).
4. `wise-skill-hub import-hub <dosya> --apply` — missing → kopyalar, different → `~/wise-skill-hub-backup-<tarih>/hub/` altına yedekleyip üzerine yazar; lockfile merge eder; sonunda otomatik senkron (yeni hub skill'leri ajanlara linkler).

> Not: import hub'ı **GREWTLİ günceller** (different üzerine yedekleyerek yazar); PROTECTED isimlere (`aso`, `ego-browser`) ve local symlink'lere dokunmaz.

## Lisans

MIT — ayrıntılar için [LICENSE](LICENSE).

## Kurallar

- `apply`/migration yalnız kullanıcı manuel çalıştırır (raporla + onayla politikası).
- DRIFT kopyalar (kopya ≠ hub) asla üzerine yazılmaz — yalnız raporlanır.
- Korunan isimler: `aso`, `ego-browser` (plugin/system dizinlerine giden linkler — dokunulmaz).
