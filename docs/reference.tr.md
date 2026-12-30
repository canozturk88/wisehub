# wisehub referansı

Tüm komutlar, bayraklar ve kurallar tek yerde — eksiksiz kullanım kılavuzu. Yeni misiniz? Genel bakış, kurulum ve hızlı başlangıç için [README](../README.tr.md) ile başlayın. · [English](reference.md)

## İçindekiler
| Bölüm | Kapsam |
|---|---|
| [Kurulum](../README.tr.md#kurulum) | npm / npx, sürüm sabitleme, komut alias'ları |
| [Öne çıkanlar](#öne-çıkanlar) | tam özellik listesi |
| [Desteklenen harness'lar](#desteklenen-harnesslar) | Claude Code, opencode, pi, Codex, Cursor, Copilot, özel harness'lar |
| [Komutlar](#komutlar) | tüm komutlar ve flag'ler, yardım, çıkış kodları, özel güncelleme kontrolleri |
| [Yapılandırma](#yapılandırma) | kullanıcı config'i + `hub.json`, öncelik, dil |
| [Şirket kurulumu (onboarding)](#şirket-kurulumu-onboarding) | `init <hub-url>`, `hub pull`, hub depo yapısı |
| [Setup'lar (tavsiye)](#setuplar-tavsiye) | setup şeması, kaynaklar, `pgbot` örneği |
| [Proje tarama (`scan`)](#proje-tarama-scan) | teknoloji tespiti → önerilen setup'lar |
| [Sağlık kontrolü (`doctor`)](#sağlık-kontrolü-doctor) | statik hub denetimi |
| [Context bütçesi (`context`)](#context-bütçesi-context) | harness başına description token'ı |
| [Skill kullanımı (`usage`)](#skill-kullanımı-usage) | yerel oturum analitiği |
| [MCP sağlığı (`mcp ...`)](#mcp-sağlığı-mcp-) | `mcp list`, `doctor`, `test`, `remove`, `export` |
| [Yönetilen hook'lar (`hooks ...`)](#yönetilen-hooklar-hooks-) | imzalı hub hook'ları |
| [Güvenlik taraması (`security scan`)](#güvenlik-taraması-security-scan) | statik risk taraması |
| [Hub anlık görüntüleri (`snapshot`)](#hub-anlık-görüntüleri-snapshot) | yerel hub snapshot'ları |
| [Bağımlılıklar ve sürüm (`deps`, `version`)](#bağımlılıklar-ve-sürüm-deps-version) | `deps.json`, `minCliVersion` |
| [Skill sürümleme, aralıklar ve hub lock (`lock`, `outdated`)](#skill-sürümleme-aralıklar-ve-hub-lock-lock-outdated) | semver aralıkları, `hub.lock.json` |
| [Ortam snapshot'ları (`env`)](#ortam-snapshotları-env) | secret içermeyen ortam snapshot'ları |
| [Proje bazlı profiller (`project`)](#proje-bazlı-profiller-project) | `.wise/profile.json` |
| [Proje profilleri (`profile`)](#proje-profilleri-profile) | yeniden kullanılabilir proje arketipleri |
| [Skill değerlendirmesi (`eval`)](#skill-değerlendirmesi-eval) | kalite rubriği, isteğe bağlı model incelemesi |
| [Registry (`registry`)](#registry-registry) | katalog, dashboard, API, yayınlama, imza |
| [Web kataloğu (`site` / `serve`)](#web-kataloğu-site--serve) | statik HTML katalog |
| [Senkron seçenekleri](#senkron-seçenekleri-skill-setleri-drift-benimseme-kanonik-mod) | skill setleri, drift benimseme, kanonik mod |
| [Eklenti pazarı dışa aktarımı (`marketplace`)](#eklenti-pazarı-dışa-aktarımı-marketplace) | Claude Code / Agent Plugins dışa aktarımı |
| [Agent skill'i (`skill install`)](#agent-skilli-skill-install) | wisehub ile gelen skill — kodlama agent'ınız wisehub'ı sizin için çalıştırsın |
| [Yedekleme ve geri alma](#yedekleme-ve-geri-alma) | yedekler, günlük, `backup undo` |
| [Makineler (eşleştirme)](#makineler-eşleştirme) | `machine …` ayrıntıları, güvenlik kapısı, satır sonları |
| [MCP dışa aktarımı (`mcp export`)](#mcp-dışa-aktarımı-mcp-export) | secret içermeyen MCP tanımları |
| [Platform notları](#platform-notları) | Windows / macOS / Linux özellikleri |
| [Test](#test) | `npm test`, CI matrisi, sürüm çıkarma süreci |
| [Kapsam ve yol haritası](#kapsam-ve-yol-haritası) | kilometre taşları |
| [Lisans](#lisans) · [Politikalar](#politikalar) | MIT; rapor-sonra-onay politikası |

---

## Öne çıkanlar

- **Tek hub, çoklu harness** — `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot` ve yapılandırmayla tanımlanan özel harness'lar.
- **Tek komutla kurulum** — `init` şirket hub'ını klonlar, kullanıcı config'ini yazar, tespit edilen harness'ları bağlar ve onay sonrası şirketin varsayılan setup'larını kurar.
- **Tavsiye katmanı (setup'lar)** — skill, agent ve MCP sunucularını adlandırılmış, sürümlenebilir bir öneri altında toplar; önizleme, yedek ve geri alma güvenliği sağlar.
- **Proje tarama** — `scan` projenin teknoloji yığınını tespit eder ve hub'dan eşleşen setup'ları önerir.
- **Hub sağlık kontrolü** — `doctor` skill, agent, MCP tanımları ve setup'ları statik olarak denetler (skor/grad, `--strict`, `--json`).
- **MCP sağlığı** — `mcp list` / `mcp doctor` hub MCP tanımlarını ve harness MCP config'lerini statik olarak inceler; `mcp test <ad> --live` tek sunucuyu (`initialize` + `tools/list`) secret yazdırmadan problar.
- **Güvenlik taraması** — `security scan` hub içeriğindeki riskli desenleri statik olarak işaretler (yıkıcı komutlar, prompt enjeksiyonu, sabit kodlanmış secret'lar, veri sızdırma, şüpheli URL'ler ve daha fazlası); eşleşen secret değerlerini asla yazdırmaz.
- **Yerel anlık görüntüler** — `snapshot create/list/show/diff/verify/restore` hub içeriğini manifest + içerik kopyası olarak hub deposunun dışında saklar, snapshot'ı güncel hub ile karşılaştırır, SHA-256 bütünlüğünü doğrular ve varsayılan önizleme + yedek güvenliğiyle geri yükler.
- **Bağımlılık bildirimleri ve sürüm kontrolü** — isteğe bağlı `skills/<ad>/deps.json` skill, agent, MCP, komut ve env adı bağımlılıklarını bildirir; `deps list`, `deps check` ve `deps tree` başvuruları, döngüleri, PATH komutlarını ve env adlarını denetler (değerler asla yazdırılmaz), `version` ise CLI'nın `hub.json` `minCliVersion` ile uyumunu kontrol eder.
- **Skill sürümleme, aralıklar ve hub lock** — skill'ler SKILL.md frontmatter'ında `version: X.Y.Z` bildirebilir; `deps.json` `skillRanges` semver kısıtlarını uygular (`^`, `~`, `>=`, `<=`, `>`, `<`, tam sürüm, boşlukla AND), `lock [--apply]` deterministik `hub.lock.json` (sürümler + içerik hash'leri) yazar, `outdated` sapmayı raporlar, `outdated --upstream` isteğe bağlı GitHub/npm kontrolü ekler ve `setup install --locked` lock ile eşleşmeyecek değişiklikleri reddeder.
- **Koleksiyon upstream güncellemeleri** — `check [--json]` ve `outdated --upstream`, `catalog.json` `source` alanıyla bağlanan GitHub koleksiyon depolarını da (ör. BMAD Method, GEO SEO) kontrol eder: son release (yoksa en yüksek semver tag) `sourceVersion` metadata'sı veya skill sürüm dosyalarından algılanan yerel sürümle karşılaştırılır. `/dashboard` açıldığında tarayıcı `GET /api/v1/updates` çağırır ve **Collection updates** rozeti ile her koleksiyon grup başlığında durum gösterilir (`Check updates` / `Recheck`), ör. `BMAD Method: update available: 7.2.1 -> v7.3.0`. Güncellemeleri güvenle `wisehub collection update "<ad>"` ile uygulayabilirsin (varsayılan önizleme; `--apply` değişen skill klasörlerini yedekler ve `catalog.json` `sourceVersion` günceller).
- **Proje profilleri** — `profile list/show/match/create` `profiles/<ad>.json` içinde yeniden kullanılabilir proje arketipleri tanımlar, projenin algılanan etiketleriyle eşleştirir ve projeden yeni profil yakalar (varsayılan önizleme). Proje bazlı komutlar (`project detect/apply/report`) `.wise/profile.json` okur/yazar; `project apply --install` profil setup'larını da yönetilen setup-install akışıyla kurar.
- **Skill değerlendirmesi** — `eval` hub skill'lerini deterministik ve çevrimdışı bir rubrikle puanlar (metadata, yapı, dokümantasyon, güvenlik, netlik; 0–100 skor ve A–F notu; isteğe bağlı `--min-score` eşiği) ve `--model` ile isteğe bağlı model incelemesini (OpenAI uyumlu endpoint: `WISE_SKILL_HUB_EVAL_ENDPOINT`), `--scenarios` ile davranışsal senaryoları ve `--model m1,m2` ile çoklu model karşılaştırmasını destekler.
- **Ortam snapshot'ları** — `env snapshot` harness'ların, aktif skill/agent/MCP adlarının ve hub envanterinin secret içermeyen snapshot'ını alır; `env compare` snapshot'ları veya bir snapshot'ı güncel makineyle karşılaştırır.
- **Registry + ansiklopedi** — `registry index` makine-okunur kataloğu isteğe bağlı hub kökü `catalog.json` metadata'sı (`owner`, `team`, `collection`, `source`, `sourceVersion`, `status`, `tags`, `notes`, `changelog`, `replacement`, `reviewedBy`, `updatedAt`) ve hesaplanan güven rozetleriyle (doctor, security scan, eval, deps, lock) zenginleştirir. Öğeler dashboard'da `collection` (veya `source` repo URL'si) bazında gruplanır; grup başlığı ve kartlarda tıklanabilir GitHub/kaynak bağlantıları ile collection/source filtreleri bulunur. `registry serve` portalı, tıklanabilir güven rozetleri düz açıklamalı detay diyalogları açan filtrelenebilir `/dashboard`'ı, koleksiyon grup başlıklarında güncelleme rozetleri/butonları ve JSON API'sini `127.0.0.1` üzerinde sunar (`/api/v1/catalog`, `/api/v1/search`, `/api/v1/items/<tür>/<ad>`, `/api/v1/issues`, `/api/v1/updates`, `/api/v1/audit`); `registry audit` yerel yayın denetim günlüğünü yazdırır; `WISE_SKILL_HUB_REGISTRY_TOKEN` ayarlanırsa token'lı setup/profil yayınlama (`POST /api/v1/publish/setup|profile`) açılır. Katkılar Git PR + CI'da `registry gate` ile ya da opsiyonel yerel JSON onay kuyruğuyla (`registry submit`, `registry queue list|show|approve|reject`) yapılır. İntranet barındırma için `registry serve --trusted-proxy` ters proxy SSO'su, grup→rol eşlemesi, isteğe bağlı yerel JWKS/JWT doğrulaması, kullanıcı başına hız sınırı ve yetkilendirilmiş kuyruk HTTP uçları ekler (uygulama hesabı/parolası/DB yok).
- **Geçmiş, Ed25519 imza ve opt-in istatistikler** — `registry history` yerel Git commit/tag geçmişini, snapshot'ları, `hub.lock.json`'u ve katalog metadata'sını kırıcı değişiklik uyarılarıyla birleştirir; `registry keygen|sign|trust-key|verify-signature` `hub.lock.json` ve deterministik katalog özetini Ed25519 ile `hub.signatures.json` içine imzalar/doğrular (yalnız yerel güvenilen anahtarlar); `hub pull --verify-signature` doğrulama başarısızsa senkron yapmaz. Opt-in yerel `stats.jsonl` sayaçları (`registry stats`) komut kullanım/hata ve kurulum sayılarını ağsız ve PII'siz kaydeder.
- **Web kataloğu** — `site` kendi kendine yeterli statik HTML kataloğu üretir; `serve` aynı kataloğu yalnız `127.0.0.1` üzerinde sunar.
- **Agent skill'i** — `wisehub skill install`, wisehub ile gelen skill'i hub'ınıza koyar; kodlama agent'ınız wisehub'ı sizin için çalıştırabilir (varsayılan önizleme; yedek + günlük, sonra sync).
- **Adlandırılmış makineler, tek hub repo'su** — `wisehub machine save "Windows 1"` bilgisayarı hatırlar: secretsiz bir durum dosyası (`machines/<ad>.json`: skill/agent/MCP/setup adları, sayımlar, içerik hash'leri) hub'a yazılır; `wisehub machine list` durum kaydetmiş tüm bilgisayarları gösterir (`*` bu makine).
- **Makine push** — `wisehub machine push "Windows 1" [--apply]` bu makinenin adlandırılmış durumunu (isteğe bağlı hub içeriği ve üretilen bir setup ile birlikte) GitHub hub deponuza kaydeder; böylece diğer her makine bir pull ile hazır olur. Git-backed hub'da yerinde, legacy `~/.agents` hub'ında `~/.wise-skill-hub/repos/` altında yönetilen klonla çalışır. Varsayılan önizleme.
- **Makine pull** — yeni bilgisayarda `wisehub machine pull [--apply]`: hub deposini günceller (git-backed hub'da `git pull --ff-only`, değilse `--repo` / `machine.repo` yönetilen klonu), başka bir kayıtlı makineyle karşılaştırır (varsayılan: en son diğer) ve buraya ne **kurulacak**, ne **güncellenecek**, ne **sadece bende** (paylaş), ne **farklı** (karar gerekli) olduğunu; ayrıca agent/MCP/setup/harness farkları ve Windows/macOS/Linux notlarını listeler — simetrik, iki taraftan da çalıştırılabilir. `--apply` eksik ve daha yeni skill'leri repo'dan yedekleyerek kurar (geri al: `wisehub backup undo`), asla bir şey silmez, ardından `wisehub sync` çalıştırır. Varsayılan `~/.agents` hub'ında ayrıca diğer makinede olan ama burada olmayanları getirir — agent'lar, MCP sunucu tanımları, setup'lar ve deponun `catalog.json` girdileri (kabul edilmiş bulgular dahil): oluşturulur, üstüne yazılmaz. Agent'ları ve MCP sunucularını araçlara kurmayı `wisehub setup install <ad>` yapar. `--target`, `--json`, `--allow-insecure`.
- **Güvenli gelen içerik** — gelen skill'ler, agent'lar, MCP sunucu tanımları ve setup'lar `machine sync --apply` / `machine pull --apply` kopyalamadan önce güvenlik taramasından geçer: high bulgusu `--allow-insecure` yoksa o öğeyi engeller; medium/low bulgular uyarıdır. Rapor ayrıca MCP tanımlarının ihtiyaç duyduğu ama bu makinede ayarlı olmayan env değişkenlerini (`${VAR}`) listeler — yalnız adlar — ve bu makineye özgü kalması istenen skill'ler için kullanıcı config'indeki `machine.exclude` ayarına uyar.
- **`wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]`** — *bu* makinedeki harness config'lerindeki (Claude Code `~/.claude.json`, Cursor `~/.cursor/mcp.json`, Codex `~/.codex/config.toml`) MCP sunucularını commit'lenebilir hub `mcp/<ad>.json` tanımlarına yakalar. Varsayılan önizleme; `--apply` atomik yazar, üzerine yazdığı dosyaları yedekler ve `backup undo` için tek bir `mcp export` günlük kaydı ekler. **Tasarımı gereği secret-güvenli:** her `env`/`headers` değeri, secret-like argüman ve URL kimlik bilgisi `${VAR}` yer tutucusuna dönüşür (mümkünse bu makinenin ortam değişkeniyle eşleştirilir, değilse anahtardan türetilir, örn. `apiKey` → `${API_KEY}`); önizleme her makinede ayarlanması gereken değişkenleri **yalnız ad olarak** listeler.
- **Varsayılan olarak güvenli** — uygulamadan önce önizleme, tarihli yedekler, drift koruması, korunan isimler, yerel symlink koruması ve deterministik çevrimdışı davranış.

## Desteklenen harness'lar

| Harness | Skill'ler | Agent'lar | MCP | Hooks |
|---|---|---|---|---|
| Claude Code (`claude`) | ✓ | Markdown (`~/.claude/agents`) | JSON (`~/.claude.json`) | `hooks` (`~/.claude/settings.json`) |
| opencode | ✓ | Markdown (`~/.config/opencode/agent`) | — | `plugins` (yalnız metadata) |
| pi | ✓ | — | — | `extensions` (yalnız metadata) |
| Codex | ✓ | TOML (`~/.codex/agents`) | TOML (`~/.codex/config.toml`) | `hooks` (`~/.codex/hooks.json`) |
| Cursor | ✓ | — | JSON (`~/.cursor/mcp.json`) | `hooks` (`~/.cursor/hooks.json`) |
| GitHub Copilot (`copilot`) | ✓ | — | — | — |

Skill linkleri Windows'ta junction (yönetici izni gerektirmez), macOS/Linux'ta symlink olarak oluşturulur. Özel harness'lar `~/.wise-skill-hub/config.json` içinde `id`, `skillsDir` ve isteğe bağlı `agentsDir`/`mcp` ile tanımlanabilir. Harness tanımları ayrıca `harnesses --json` ile dışa açılan bir `hooks` yetenek tanımlayıcısı taşır (`claude`/`codex`/`cursor`: `hooks`, `opencode`: `plugins`, `pi`: `extensions`, `copilot`: `none`; özel harness'lar varsayılan olarak `unknown` veya config `hooks` override'ı kullanır). Yönetilen hook yazımı `claude`, `codex` ve `cursor` için desteklenir; diğer harness'lar `hooks-unsupported` raporlar.

## Komutlar

| Komut | Açıklama |
|---|---|
| `wisehub init [hub-url] [--dir dizin] [--harnesses a,b] [--lang tr\|en] [--yes] [--dry-run] [--json]` | Kurulum: şirket hub'ını klonlar veya kişisel hub'ı sahiplenir; planı gösterir, config yazar ve onay sonrası senkronlar (`--dry-run` klonlamadan/yazmadan önizler; `--json` yapılandırılmış sonuç) |
| `wisehub report [--md dosya] [--json]` | Envanter matrisi ve drift, öksüz, kırık link bulguları (`--json`: satırlar + bulgular) |
| `wisehub doctor [--strict] [--spec] [--json]` | Statik, salt-okunur hub sağlık raporu (skill, agent, MCP, hook, setup; skor/grad; makine uyumu ayrıca listelenir, puanlanmaz; `--spec` Agent Skills lint'i ekler) |
| `wisehub usage [--since <gün>] [--harness <id>] [--json]` | Son yerel agent oturumlarında hangi hub skill'lerinin kullanıldığı (Claude Code kayıtları, salt-okunur; en çok kullanılanlar, kullanılmayanlar) |
| `wisehub context [--collisions] [--fitness] [--json]` | Context bütçesi raporu: harness ve koleksiyon başına description karakter/≈token, Agent Skills limitleri, `contextBudgetTokens`; `--collisions` birbirine benzeyen açıklamalar; `--fitness` skill başına puan |
| `wisehub mcp list [--json]` | Hub MCP tanımlarını listeler (yalnız ortam değişkeni adları; değerler asla gösterilmez; URL'ler redakte) |
| `wisehub mcp doctor [--live] [--timeout <ms>] [--json]` | MCP sağlık raporu (hub tanımları + etkin harness config'leri; çevrimdışı; `--live` statik sağlıklı sunucuları yoklar; secret-güvenli) |
| `wisehub mcp test <ad> [--live] [--timeout <ms>] [--json]` | Tek hub MCP sunucusunu test eder (varsayılan statik; `--live` `initialize` + `tools/list`; secret-güvenli) |
| `wisehub mcp remove <ad> [--harness <id>] [--apply] [--json] [--remove-hub-definition]` | Kurulu girdi hâlâ hub tanımına eşiyorsa hub MCP sunucusunu harness config'lerinden kaldırır (varsayılan önizleme; `--apply` yedekler, atomik yazar, günlüğe kaydeder; değiştirilmiş girdiler atlanır) |
| `wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]` | Bu makinenin MCP sunucularını (Claude Code, Cursor, Codex config'leri) secretsiz hub `mcp/<ad>.json` tanımları olarak yakalar — her env/headers değeri, secret-like argüman ve URL kimlik bilgisi `${VAR}` yer tutucusuna dönüşür (varsayılan önizleme; `--apply` yazar, yedekler + günlüğe kaydeder; `--overwrite` farklı tanımın üzerine yazar) |
| `wisehub hooks list [--json]` | Hub hook tanımlarını listeler (`hooks/*.json`) |
| `wisehub hooks status [--harness <id>] [--json]` | Harness başına hook kurulum durumunu gösterir (salt-okunur) |
| `wisehub hooks install [ad...] [--harness <id>] [--apply] [--allow-relative] [--json]` | Hub hook'larını Claude/Codex/Cursor config'lerine kurar (varsayılan önizleme; `--apply` hub imzasını doğrular, yedekleyip yazar; göreli komutlar `--allow-relative` ister) |
| `wisehub hooks remove [ad...] [--harness <id>] [--apply] [--json]` | Hub tarafından kurulan hook'ları kaldırır (varsayılan önizleme; `--apply` yedekleyip yazar) |
| `wisehub security scan [--strict] [--json]` | Hub içeriğinde statik sezgisel risk taraması (skill, agent, MCP ve hook tanımları); secret-güvenli, çevrimdışı; bulgular güvenlik garantisi değil |
| `wisehub security accept <skill> [--code <kod>] [--by <ad>] [--apply] [--json]` | Skill'in bugünkü yüksek/orta bulgularını `catalog.json`'da kabul edilmiş işaretler (varsayılan önizleme; kabul edilen bulgular listelenir ama engellemez; kodlar zaten kabul edilmişse bunu söyler) |
| `wisehub snapshot create [etiket] [--json]` | Hub içeriğinin yerel anlık görüntüsünü oluşturur (manifest + içerik, `~/.wise-skill-hub/snapshots/<id>/` altında) |
| `wisehub snapshot list [--json]` | Yerel snapshot'ları listeler (en yeni önce) |
| `wisehub snapshot show <id> [--json]` | Bir snapshot manifestini ve özetini gösterir |
| `wisehub snapshot diff [<id>] [--json]` | Bir snapshot'ı (varsayılan: en yeni) güncel hub ile karşılaştırır |
| `wisehub snapshot verify <id> [--json]` | Snapshot içeriğini manifestine göre doğrular (SHA-256, boyut, varlık) |
| `wisehub snapshot restore <id> [--apply] [--json]` | Hub'ı snapshot'tan geri yükler (varsayılan önizleme; `--apply` farklı dosyaları yedekleyip yazar) |
| `wisehub snapshot prune --keep <n> [--apply] [--json]` | En yeni `<n>` snapshot'ı tutar, eskileri siler (varsayılan önizleme; `--apply` siler) |
| `wisehub backup list [--limit <n>] [--json]` | Yedek klasörlerini ve en son günlüklü işlemleri listeler |
| `wisehub backup undo [--id <id>] [--apply] [--json]` | Son (veya belirtilen) günlüklü işlemi yedeğinden geri alır (varsayılan önizleme; `--apply` geri yükler) |
| `wisehub backup prune [--keep-days <n>] [--apply] [--json]` | N günden eski yedek klasörlerini siler (varsayılan 14; varsayılan önizleme) |
| `wisehub machine save [ad] [--json]` | Bu bilgisayarı hatırla: secretsiz durumunu (`machines/<slug>.json`) hub'a yaz ve yerel kimlik olarak sakla |
| `wisehub machine list [--json]` | Kayıtlı makine durumlarını listele (en yeni önce; `*` bu makine) |
| `wisehub machine compare [hedef] [--all] [--check-upstream] [--json] [--md <dosya>]` | Bu makineyi başka bir kayıtlı makineyle karşılaştır (varsayılan: en son diğer): kurulacak / güncellenecek / sadece bende / farklı / bende daha yeni, agent, MCP, setup, harness, işletim sistemi notları, hariç tutulan skill'ler, eksik env adları, gelen skill'lerin güvenlik bulguları — simetrik |
| `wisehub machine sync [hedef] [--force] [--allow-insecure] [--apply] [--json]` | Paylaşılan hub repo'dan eksik skill'leri kur, eskileri güncelle (varsayılan önizleme; `--apply` yedekler, asla silmez, gelen içeriği tarar — `high` bulgusu `--allow-insecure` yoksa engeller; varsayılan hub'da bende olmayan agent, MCP, setup ve katalog girdilerini de repodan getirir; ardından sync çalıştırır) |
| `wisehub machine push [ad] [--apply] [--update] [--no-content] [--setup] [--message <metin>] [--tag <ad>] [--repo <url>] [--json]` | Bu makinenin durumunu (isteğe bağlı hub içeriği + setup) hub deposuna kaydet ve push et (varsayılan önizleme; `--apply` commit edip push eder; yerinde git-backed hub veya legacy `~/.agents` hub'ı için yönetilen klon) |
| `wisehub machine pull [--repo <url>] [--target <makine>] [--allow-insecure] [--json] [--apply]` | Bu makineyi güncelle: hub repo'yu güncelle (`git pull --ff-only` / yönetilen klon), başka bir makineyle karşılaştır, eksik env + güvenlik bulgularını listele; `--apply` sync çalıştırır (skill'ler; varsayılan hub'da ayrıca hub'ın kalanı) |
| `wisehub check [--json] [--strict] [--hook] [--if-stale <saat>]` | Güncelleme raporu (GitHub skill commit'leri, katalog koleksiyon release/tag'leri vs yerel sürümler, npm araç sürümleri ve `wisehub` CLI'nin kendisi güncel mi — tek `npm view` çağrısı); `--strict` güncel değil/hata durumunda 1 döner; `--hook` yalnız güncelleme varsa tek satır yazar; `--if-stale` N saatten taze önbelleği ağ çağrısı olmadan basar |
| `wisehub collection update <ad> [--apply] [--json] [--add-new] [--accept-moved-tag]` | Katalog koleksiyonunu GitHub tag arşivinden önizler/uygular (varsayılan önizleme; `--apply` hedefleri doğrular, yedekler, günlüğe yazar, geri almayla atomik yazar; `--add-new` yerelde olmayan arşiv skill'lerini de ekler; taşınan tag'ler kabul edilmedikçe reddedilir). Varyantlar: `update --all [--fail-fast]` (güncel olmayan tüm koleksiyonlar), `update --restore [--backup-dir <dizin>]` (son güncellemeyi geri al) |
| `wisehub collection add <owner/repo> [--name <koleksiyon>] [--path <önekin>] [--apply] [--json]` | GitHub depo arşivinden yeni koleksiyon kaydeder (önizleme eklenecek skill'leri + draft `catalog.json` girdilerini listeler; `--apply` yedekler, günlüğe yazar ve yazar) |
| `wisehub sync [--dry-run] [--json] [--verbose] [--set <ad>\|none] [--save] [--adopt <harness>/<ad>] [--prune-redundant] [--apply]` | Hub → etkin harness senkronu (link, kopya→link dönüşümü, taşıma, ölü link temizliği); `--set` yalnız bir skill seti kurar, `--adopt` drift'teki harness kopyasını hub sürümü olarak benimser, `--prune-redundant` kanonik harness'lerde gereksiz linkleri kaldırır (ikisi de `--apply` ister) |
| `wisehub skill-set list [--json]` | `hub.json` / kullanıcı config'inde tanımlı skill setlerini listeler |
| `wisehub skill-set show <ad> [--json]` | Bir setin hangi hub skill'lerini seçtiğini gösterir |
| `wisehub skill install [--apply] [--json]` | wisehub ile gelen agent skill'ini hub'a kurar (varsayılan önizleme; `--apply` yazar, eski kopyayı yedekler, sonra sync eder) |
| `wisehub apply [--update <id>] [--json] [isim...]` | Onaylanan güncellemeleri uygular (hub yedeği, legacy kökte skills CLI güncellemesi, `--update <id>` ile yapılandırılmış komut, otomatik senkron; `--json` yapılandırılmış sonuç) |
| `wisehub export-hub [dosya] [--json]` | Hub + lockfile'ı bütünlük manifestiyle (`.wisehub-manifest.json`) `tar.gz` olarak dışa aktarır |
| `wisehub import-hub <dosya> [--apply] [--no-verify] [--json]` | Arşivi bütünlük manifestini doğrulayarak hub ile karşılaştırır (varsayılan salt-okunur rapor; `--apply` yedekleyip yazar; symlink'ler reddedilir) |
| `wisehub marketplace [--format claude\|agent-plugins\|all] [--out <dizin>] [--apply] [--json]` | Her hub setup'ını bir eklenti olarak (skill, agent, `${VAR}` yer tutucuları korunarak MCP) ve `.claude-plugin/marketplace.json` listesi (Claude Code; Codex de okur) ya da taşınabilir Agent Plugins paketleri olarak dışa aktarır (varsayılan önizleme; `--apply` yedek alır ve günlüğe yazar) |
| `wisehub harnesses [--json]` | Harness tablosu: yerleşik ve özel, etkin/tespit durumu, yetenekler (`--json` ile makine okunur çıktı) |
| `wisehub config` | Etkin (birleştirilmiş) yapılandırmayı JSON olarak yazdırır |
| `wisehub hub pull [--no-sync] [--verify-signature] [--key <dosya>]` | Şirket hub'ında `git pull --ff-only`, isteğe bağlı `hub.signatures.json` Ed25519 doğrulaması (başarısızsa senkron yok) ve ardından senkron |
| `wisehub setup list [--refresh] [--source ad]` | Hub ve tanımlı kaynaklardaki setup'ları listeler (`--refresh` kaynakları git ile günceller) |
| `wisehub setup show <ad>` | Setup içeriği ve kurulum planı önizlemesi (salt-okunur, çevrimdışı) |
| `wisehub setup install <ad> [--apply] [--locked]` | Setup kurar (varsayılan: önizleme; `--apply` yedek, lockfile ve senkronla yazar; `--locked` tam `hub.lock.json` eşleşmesi ister) |
| `wisehub setup uninstall <ad> [--apply] [--json]` | Girdiler hâlâ hub tanımına eşiyorsa hub setup'ını (skill, agent, MCP) harness'lerden kaldırır (varsayılan önizleme; `--apply` yedekler, atomik yazar, günlüğe kaydeder) |
| `wisehub setup publish <dosya> [--apply]` | Setup dosyasını doğrular ve hub'a `setups/<ad>.json` olarak yayınlar (varsayılan önizleme; `--apply` yazar; statik güvenlik taraması yüksek/orta bulguları engeller) |
| `wisehub scan [dizin] [--json]` | Proje dizinini tarar ve teknolojiye göre setup önerir (salt-okunur, çevrimdışı) |
| `wisehub site [--out dizin]` | Hub içeriğinden tek dosyalık statik HTML web kataloğu üretir |
| `wisehub serve [--port port]` | Kataloğu yalnız `127.0.0.1` üzerinde sunar (salt-okunur; varsayılan port 4173) |
| `wisehub version [--json]` | CLI sürümünü yazdırır ve `hub.json` `minCliVersion` uyumluluğunu kontrol eder (katı `X.Y.Z`; uyumsuz/geçersizde çıkış 1) |
| `wisehub deps list [--json]` | Skill bağımlılık bildirimlerini listeler (`skills/<ad>/deps.json`; geçerli ve geçersiz) |
| `wisehub deps check [--strict] [--json]` | Hub skill/agent/MCP başvurularını, döngüleri, PATH komutlarını ve env değişkeni adlarını denetler (`--strict` uyarılarda da başarısız; değerler asla yazdırılmaz) |
| `wisehub deps tree <skill> [--json]` | Bir skill'in geçişli bağımlılıklarını gösterir (eksik, döngü veya geçersiz dosya çıkış 1) |
| `wisehub profile list [--json]` | `profiles/*.json` içindeki proje profillerini listeler (geçerli ve geçersiz) |
| `wisehub profile show <ad> [--json]` | Bir profili ve eksik hub referanslarını gösterir |
| `wisehub profile match [dizin] [--json]` | Projenin algılanan teknoloji etiketlerini hub profilleriyle eşleştirir |
| `wisehub profile create <ad> [dizin] [--apply] [--json]` | Projeden profil yakalar (varsayılan önizleme; `--apply` yedekleyerek yazar) |
| `wisehub eval [skill...] [--min-score <n>] [--model <ad[,ad...]>] [--scenarios] [--json]` | Statik skill kalite rubriği (skor ve not; `--min-score` altındaki skill varsa çıkış 1; isteğe bağlı model incelemesi, davranışsal senaryolar ve çoklu model karşılaştırması) |
| `wisehub registry index [--json]` | Makine-okunur registry kataloğunu yazdırır (salt-okunur) |
| `wisehub registry serve [--port <port>] [--bind <adres>] [--trusted-proxy] [--trusted-proxies <cidrler>] [--roles-file <dosya>] [--jwks-file <dosya>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>] [--allowed-hosts <sunucular>] [--audit-actor]` | Katalog portalını, `/dashboard`'ı, `/machines` sayfasını ve registry API'sini sunar (varsayılan `127.0.0.1:4180`; `WISE_SKILL_HUB_REGISTRY_TOKEN` ile token'lı localhost yayınlama ya da `--trusted-proxy` arkasında ters proxy SSO/roller/JWKS/hız sınırı; `--allowed-hosts` loopback bind'de ek sunucu adlarını kabul eder, `--audit-actor` audit satırlarına doğrulanmış kullanıcıyı yazar) |
| `wisehub registry audit [--limit <n>] [--verify] [--json]` | Yerel registry yayın/kuyruk denetim günlüğünü yazdırır (salt-okunur; varsayılan 50, en fazla 200 kayıt); `--verify` günlüğün hash zincirini kontrol eder ve kırık halkada çıkış 1 verir |
| `wisehub registry gate [--min-score <n>] [--strict] [--json]` | CI kapısı: katalog metadata'sı, doctor, security scan, eval eşiği, deps ve `hub.lock.json` (salt-okunur; hatalarda çıkış 1) |
| `wisehub registry submit <dosya> [--type setup\|profile] [--note <metin>] [--by <ad>] [--apply] [--json]` | Setup/profil gönderimini doğrular/güvenlik taramasından geçirir ve pending olarak kuyruğa alır (varsayılan önizleme; `--apply` yazar) |
| `wisehub registry queue list [--status pending\|approved\|rejected] [--limit <n>] [--json]` | Kuyruktaki gönderimleri listeler (salt-okunur) |
| `wisehub registry queue show <id> [--json]` | Bir gönderimi payload'ıyla gösterir (salt-okunur) |
| `wisehub registry queue approve <id> [--by <ad>] [--reason <metin>] [--apply] [--json]` | Gönderimi yeniden doğrular/tarar ve onaylayıp hub'a yazar (varsayılan önizleme; `--apply` yedekleyip yazar) |
| `wisehub registry queue reject <id> --reason <gerekçe> [--by <ad>] [--apply] [--json]` | Bekleyen gönderimi zorunlu gerekçeyle reddeder (varsayılan önizleme; `--apply` yazar) |
| `wisehub registry queue prune [--status approved\|rejected] [--older-than <gün>] [--apply] [--json]` | N günden eski karara bağlanmış gönderimleri kaldırır (varsayılan 30; varsayılan önizleme; `--apply` yedek, günlük ve audit satırıyla atomik yazar) |
| `wisehub registry history <öğe> [--limit <n>] [--json]` | Katalog öğesi için Git/snapshot/lock/metadata geçmişini kırıcı değişiklik uyarılarıyla gösterir (salt-okunur; limit 1-100, varsayılan 20) |
| `wisehub registry keygen [--json]` | Yerel Ed25519 imza anahtar çifti (`~/.wise-skill-hub/keys/`) üretir ve açık anahtarı yerelde güvenilir sayar (üzerine yazmaz; özel anahtar asla yazdırılmaz) |
| `wisehub registry sign [--apply] [--json]` | `hub.lock.json` ve deterministik katalog özetini `<hubRoot>/hub.signatures.json` içine imzalar (varsayılan önizleme; `--apply` yedekleyerek yazar) |
| `wisehub registry trust-key <dosya> [--apply] [--json]` | Ed25519 açık anahtar dosyasını `~/.wise-skill-hub/trusted-keys.json` deposuna ekler (varsayılan önizleme; `--apply` yedekleyerek yazar) |
| `wisehub registry verify-signature [--key <dosya>] [--json]` | `hub.signatures.json` imzasını yerel güvenilen anahtarlar veya açık anahtar dosyasıyla doğrular (salt-okunur) |
| `wisehub registry stats [--json]` | `~/.wise-skill-hub/stats.jsonl` içindeki opt-in yerel kullanım/kurulum sayaçlarını gösterir (salt-okunur) |
| `wisehub lock [--apply] [--json]` | Skill sürümleri + içerik hash'leriyle `hub.lock.json` oluşturur/günceller (varsayılan önizleme; `--apply` yazar) |
| `wisehub outdated [--upstream] [--json]` | Güncel hub skill'lerini `hub.lock.json` ile karşılaştırır (sapmada çıkış 1); `--upstream` isteğe bağlı GitHub skill, katalog koleksiyon release ve npm araç kontrolü ekler |
| `wisehub env snapshot [--json] [--out <dosya>]` | Secret içermeyen AI harness ortam snapshot'ı alır (isteğe bağlı dosyaya yazar) |
| `wisehub env compare <dosya> [<dosya2>] [--json]` | İki ortam snapshot'ını veya bir snapshot'ı güncel ortamla karşılaştırır |
| `wisehub project detect [dizin] [--json]` | Proje etiketlerini, eşleşen profilleri ve yerel `.wise/profile.json`'ı tespit eder |
| `wisehub project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]` | Hub profilinden `.wise/profile.json` yazar (varsayılan önizleme; `--apply` yedekleyerek yazar; `--install` profil setup'larını da kurar; `--locked` tam lock eşleşmesi ister) |
| `wisehub project report [dizin] [--json]` | Proje etiketleri, yerel profil, hub profili (eksik referanslarla) ve önerilen setup'ları raporlar |

**Yardım, sürüm, bayraklar ve çıkış kodları:** `wisehub --version` (`-v`) config/hub okumadan CLI sürümünü basar; `wisehub <komut> [<alt>] --help` yalnız o komutun yardım satırlarını basar ve hiçbir şey çalıştırmaz (`wisehub sync --help` artık senkron yapmaz). `--verbose` beklenmeyen hatalarda stack trace basar. Her komutun bayrak allow-list'i vardır; bilinmeyen bayrak `"<komut>" komutu için bilinmeyen bayrak "--x". "wisehub <komut> --help" çalıştırın.` yazar ve komutu çalıştırmadan **2** ile çıkar. Kullanım hataları (bilinmeyen komut/alt komut, bilinmeyen bayrak, geçersiz bayrak değeri, eksik zorunlu pozisyonel, değersiz/değerli bayrak) `2`; "komut çalıştı ve sorun buldu" `1`; başarı ve önizlemeler `0`. Boolean bayraklar `=` değeri kabul eder (`--apply=false`, `--json=no`, `--flag=1`). Değiştiren komutların çoğu varsayılan olarak önizler, yalnız `--apply` ile yazar, aynı gün kopyaları ezmeden yedekler, atomik yazar ve `backup undo` için günlüğe kaydeder (bkz. [Yedekleme ve geri alma](#yedekleme-ve-geri-alma)).

### Özel güncelleme kontrolleri

Herhangi bir harici araç, kullanıcı config'i veya `hub.json` içindeki generic `updates` haritasıyla izlenebilir:

```json
{
  "updates": {
    "my-tool": {
      "kind": "npm",
      "pkg": "some-tool",
      "versionFile": "~/.some-tool/version.toml",
      "cmd": "npx some-tool@latest install"
    }
  }
}
```

`check`, yerel sürümü `versionFile` içinden okur (TOML `version = "x.y.z"` veya YAML `version: x.y.z` biçimindeki herhangi bir metin; bulunamazsa `manifestFile`'a düşer), npm `latest` sürümüyle karşılaştırır ve güncel değilse `apply --update <id>` ipucu yazdırır. `wisehub apply --update <id>` yapılandırılmış `cmd` komutunu çalıştırır (her `apply` gibi yalnız kullanıcı onayıyla).

**Katalog koleksiyon güncellemeleri:** `check [--json]` ayrıca `catalog.json` girdilerini GitHub `source` deposuna göre gruplar (koleksiyon adıyla, ör. `BMAD Method`). Her kaynak için son GitHub release'i (yoksa en yüksek semver tag'i) okur, yerel sürümü `sourceVersion` metadata'sından veya düzenli skill metadata dosyalarından (`bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`, `SKILL.md` frontmatter) algılar ve ham API hataları/secret yazmadan `outdated` / `current` / `unknown` / `no-release` / `error` durumunu raporlar. JSON sonucu: `{ lock: { skills, summary }, tools, collections, collectionSummary, noSource, summary: { skillsChecked, skillsOutdated, skillErrors, toolsChecked, toolsOutdated, toolErrors, collectionsChecked, collectionsOutdated, collectionErrors, errors } }`. Eşleşen `check` ayrıca CLI'nin kendisi güncel mi diye tek bir `npm view wisehub version` çağrısı yapar (eklenen `tools` girdisi `wisehub-cli`); `--if-stale <saat>` N saatten taze olan önbelleği `~/.wise-skill-hub/check-cache.json` dosyasından ağ çağrısı olmadan basar, `--hook` bildirim uyumlu çıktı verir (her şey güncelse hiçbir şey, yoksa tek kısa satır), `--strict` güncel değil/hata durumunda 1 döner. Eşleşen GitHub kaynağı yoksa başka ağ çağrısı yapılmaz; `--upstream` olmadan `outdated` çevrimdışı kalır. Her koleksiyon kaynağı ayrıca `skillsBehind: { count, names }` ve skill başına `skillStatuses` taşır, böylece güncel olmayan kardeş skill'ler görünür kalır; skill sürümleri `bmod.toml`/`package.json`/… dosyalarından önce `SKILL.md` frontmatter'ından (`version` / `metadata.version`) okunur ve iki taraf da çözülüyorsa semver olarak karşılaştırılır. `check` ve `apply` çıktıları çevrilidir (en/tr), `apply --json` yapılandırılmış sonuç döner, `apply` `[A-Za-z0-9._@/-]` dışındaki skill adlarını reddeder ve kullanıcı config'inde `skillsCliVersion` varsa `npx -y skills@<sürüm>` kullanır.

**Koleksiyon komutları:** `collection update <ad>` şu bayrakları kabul eder: `--all` (güncel olmayan tüm koleksiyonlar, koleksiyon başına özet, `--fail-fast` yoksa hatada devam), `--add-new` (yerelde olmayan arşiv `**/skills/<ad>` klasörleri `status: 'draft'` katalog girdisiyle yeni skill dizini olur), `--restore [--backup-dir <dizin>]` (son güncellemeyi geri alır) ve `--accept-moved-tag`. `collection add <owner/repo> [--name <koleksiyon>] [--path <önekin>]` GitHub depo arşivinden yeni koleksiyon kaydeder (önizleme eklenecek skill'leri ve draft `catalog.json` girdilerini listeler; `--apply` yedekler, günlüğe yazar ve yazar, `catalog.json` yoksa oluşturur). `collection update --apply` planlama sırasında her yazma hedefini doğrular (`blocked` skill'ler yol ile raporlanır ve çıkış 1 olur), `~/wise-skill-hub-backup-<tarih>/collections/<owner-repo>/<skill>/` altına aynı günün önceki yedeğini ezmeden yedekler, her dosyayı atomik yazar, bir yazma başarısız olursa o skill'i taze yedeğinden geri yükler, `catalog.json`'ı yalnız gerçekten değişen skill'ler için atomik günceller ve günün günlüğüne tek `collection update` kaydı yazar. Tag'in commit SHA'sı (`GITHUB_TOKEN` kullanılır, asla yazdırılmaz) `~/.wise-skill-hub/collection-pins.json` içine kaydedilir; aynı tag sonradan farklı bir SHA'ya çözülürse apply `--accept-moved-tag` verilmedikçe `tag-moved` ile reddedilir. Arşivde bulunmayan skill'ler `staleness: 'not-in-archive'` ve en fazla üç `suggestions` taşır. GitHub REST istekleri 8 sn timeout, en fazla 4 eşzamanlı istek, `User-Agent` başlığı ve yalnız `https://github.com/…`, `git@github.com:…` veya `ssh://git@github.com/…` kaynaklarıyla çalışır. `/dashboard` HTML'ini çevrimdışı yükler; **Collection updates** rozetini ve koleksiyon grup başlıklarını doldurmak için tarayıcı `/api/v1/updates` uç noktasını otomatik çağırır (Recheck butonu tekrar çağırır).

**Güvenli uygulama:** `wisehub collection update "<ad>" [--apply] [--json]` koleksiyonu ad veya `owner/repo` ile bulur, son Atom tag'ini okur, GitHub tag arşivini indirir (25 MB sıkıştırılmış / 120 MB açılmış sınır), yerel skill'leri arşivdeki `skills/` klasör adlarıyla eşleştirir ve önizleme gösterir (eklenen/değişen/aynı/yerel-özel dosya sayıları). `--apply` olmadan hiçbir şey yazılmaz; `--apply` ile değişen skill'ler `~/wise-skill-hub-backup-<tarih>/collections/<owner-repo>/<skill>/` altına yedeklenir, değişen/eklenen dosyalar yazılır (yerel-özel dosyalar korunur, silme yapılmaz), symlink/protected hedefler atlanır ve değişen skill'ler için `catalog.json` `sourceVersion` güncellenir. Skill dosyaları hiç değişmiyorsa (ör. CLI stub'ı `Agent Browser`) `sourceVersion` değişmez ve `no-file-changes` raporlanır; bu tür araçların kendi CLI güncellemesi gerekir.

## Yapılandırma

İki katman birleştirilir; CLI bayrakları her zaman önceliklidir:

1. **Kullanıcı config'i:** `~/.wise-skill-hub/config.json` — `hub.root`, `hub.remote`/`branch`, `harnesses`, `protected`, `updates`, `lang`, `machine`.
2. **Şirket hub config'i:** `<hubRoot>/hub.json` — `defaultSetups`, `protected`, `updates`, `lang`, `setupSources`.

Öncelik: CLI bayrağı > kullanıcı config'i > `<hubRoot>/hub.json` > yerleşik varsayılanlar. `protected` birleşim (union) olarak; `updates` anahtar bazında (kullanıcı kazanır); `harnesses` kullanıcı config'inde tanımlanır ve yerleşik adaptör varsayılanlarıyla alan bazında birleştirilir. `wisehub config` etkin sonucu yazdırır. Geçersiz JSON veya desteklenmeyen `lang` sessizce yok sayılmaz — net hata ve çıkış kodu 1.

**Dil:** kullanıcı config'i varken varsayılan İngilizce'dir (`lang: "en"`); Türkçe için `"lang": "tr"` ayarlanır. Config olmayan legacy modda varsayılan sistem yerel ayarını izler (`LC_ALL` → `LC_MESSAGES` → `LANG` → `Intl` yerel ayarı: Türkçe sistemlerde `tr`, diğerlerinde `en`); kullanıcı config'indeki veya `hub.json` içindeki açık `lang` her zaman kazanır. `report`, `sync`, `check`, `apply`, `import-hub`, `export-hub` ve `marketplace` dahil her komut ile `--help` ve kullanım hataları İngilizce ve Türkçe yerelleştirilmiştir. Kullanıcı config'i ayrıca `sets` / `activeSet` (skill setleri, bkz. [Senkron seçenekleri](#senkron-seçenekleri-skill-setleri-drift-benimseme-kanonik-mod)) ve harness başına `canonical` override'ı kabul eder; geçersiz türler `ECONFIG` ile başarısız olur. `machine: { name, repo, branch, exclude }` (bkz. [Makineler](#makineler-eşleştirme)) yalnız kullanıcı config'inde tanımlanabilir — `hub.json` ayarlayamaz; `exclude` geçerli skill adlarından oluşan bir dizi olmalıdır.

**Legacy uyumluluk:** `~/.wise-skill-hub/config.json` yoksa CLI legacy modda çalışır: hub kökü `~/.agents`, `claude`/`opencode`/`pi` etkin, `protected = {aso, ego-browser}`, sistem yerel ayarından `lang` (Türkçe sistemlerde `tr`, aksi halde `en`), skill güncellemeleri skills CLI üzerinden; varsayılan olarak özel `updates` tanımlı değildir.

### Örnek kullanıcı config'i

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
    "cursor": { "enabled": false }
  },
  "protected": ["aso", "ego-browser"],
  "lang": "tr",
  "setupSources": [
    { "name": "public", "url": "https://github.com/acme/public-setups.git", "branch": "main" }
  ]
}
```

## Şirket kurulumu (onboarding)

```bash
npx -y github:canozturk88/wisehub init <hub-url>
wisehub hub pull
```

`init` şirket hub'ını `~/.wise-skill-hub/hub` altına klonlar, kullanıcı config'ini yazar, planı gösterir (tespit edilen harness'lar, skill/agent linkleri, varsayılan setup'lar) ve onay sonrası senkronlar (etkileşimsiz kullanım için `--yes`). Reddedilirse yazdığı config ve klonladığı hub dizini geri kaldırılır. Mevcut kişisel hub (`~/.agents`) değiştirilmez ve mevcut config'in üzerine yazılmaz. `init --dry-run` planı (mod, hub dizini, config yolu, tespit edilen harness'lar) klonlamadan ve hiçbir şey yazmadan basar; `init --json` insan tablosu yerine yapılandırılmış plan/sonuç döner (`--yes` verilmedikçe yine sorar).

Şirket hub'ında `defaultSetups` içeren bir `hub.json` varsa bu setup'lar önizlemeye eklenir ve onay sonrası kurulur (skill linkleri, agent'lar, MCP tanımları). Bulunmayan setup adları uyarı satırı olarak raporlanır ve çıkış kodunu değiştirmez. Onay olmadan hiçbir şey linklenmez veya kurulmaz; yalnız hub klonu ve kullanıcı config'i sorudan önce oluşturulur ve reddedilince geri alınır — hiçbir şey yazmayan önizleme için `--dry-run` kullanın.

### Hub depo yapısı

```text
<company-hub>/
├── hub.json                   # şirket varsayılanları: defaultSetups, protected, updates, lang, setupSources
├── .skill-lock.json           # skills CLI lockfile
├── skills/<ad>/SKILL.md       # hub skill'leri
├── agents/<ad>.md             # kanonik agent tanımları (Markdown frontmatter + prompt)
├── mcp/<ad>.json              # harness'tan bağımsız MCP sunucu tanımları
├── profiles/<ad>.json         # proje profilleri (etiketler + önerilen setup/skill/agent/MCP)
├── setups/<ad>.json           # önerilen setup'lar
├── machines/<slug>.json       # kayıtlı makine durumları (`wisehub machine save`; yalnız ad/sayı/hash, secretsiz)
└── hub.lock.json              # isteğe bağlı deterministik lockfile (skill sürümleri + içerik hash'leri)
```

## Setup'lar (tavsiye)

Setup, hub'daki (veya tanımlı bir kaynaktaki) skill, agent ve MCP sunucularını tek ad altında kuran adlandırılmış bir tavsiye paketidir.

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

- **İsimler:** `[a-z0-9][a-z0-9._-]*`; `..`, `/` ve mutlak yollar reddedilir. `name` dosya adıyla eşleşmelidir.
- **Öğe referansları:** `skills`/`agents`/`mcp` hub'daki `skills/<ad>/`, `agents/<ad>.md` ve `mcp/<ad>.json` öğelerine işaret eder. Aynı öğe bir `setupSources` kaynağında da varsa kaynak içeriği tercih edilir ve kurulum sırasında hub'a kopyalanır.
- **Etiketler:** küçük harfe normalize edilir; `scan` önerileri bu etiketlerle eşleşir.

```bash
wisehub setup list                      # hub + önbellekteki kaynaklar (çevrimdışı)
wisehub setup list --refresh            # kaynakları git ile klonla/pull et (tek ağlı setup komutu)
wisehub setup list --source <ad>        # tek kaynağa filtre
wisehub setup show postgres             # içerik + kurulum önizlemesi
wisehub setup install postgres          # yalnız önizleme — hiçbir şey yazılmaz
wisehub setup install postgres --apply  # uygula: skill/agent/MCP yaz, yedekle, lockfile, senkron
wisehub setup install postgres --locked --apply  # yalnız sonuç hub hub.lock.json ile eşleşiyorsa uygula
wisehub setup publish ./postgres.json   # hub'a setups/postgres.json olarak yayınla
```

### Kurulum semantiği

- **Varsayılan önizleme:** `setup install <ad>` planı yazdırır ve 0 ile çıkar. Dosyalar yalnız `--apply` ile yazılır.
- **`setup uninstall <ad> [--apply] [--json]`** hub setup'ını harness'lerden kaldırır: skill'ler yalnız `.skill-lock.json` girdisi `source: "setup:<ad>"` olan ve `sha256`'sı hâlâ mevcut içerikle eşleşenler; agent/MCP girdileri yalnız hub tanımıyla birebir aynı olanlar (MCP `${VAR}` genişletmesinden sonra; ayarlanmamış değişken → `harness-mcp-skip-env`); değiştirilmiş veya yabancı girdiler atlanır ve raporlanır, hub katalog dosyaları (`mcp/`, `agents/`, `setups/`) kalır. Varsayılan önizleme; `--apply` dosya başına bir kez yedekler, atomik yazar, `backup undo` için günlüğe kaydeder ve ardından ölü linkleri temizlemek için `sync` çalıştırır. Lock girdileri `sha256` öncesinden olan setup'lar `skip-unknown-content` olarak raporlanır (`--force` yoktur).
- **`setup publish <dosya> [--apply]`** varsayılan olarak önizler (hedef yol, oluşturma/üzerine yazma, alan farkı) ve statik güvenlik taraması çalıştırır (yüksek/orta bulgu → `security-blocked`, çıkış 1); `--apply` yedekler, atomik yazar ve günlüğe kaydeder.
- **`--apply`:** eksik öğeleri kurar, aynı içerikli öğeleri atlar, farklı içerikli hub öğelerini `~/wise-skill-hub-backup-<tarih>/` altına yedekleyip üzerine yazar (mevcut harness MCP config'i ilk yazmadan önce dosya başına bir kez yedeklenir, aynı gün yedeğinin üzerine yazılmaz), atomik yazar, apply'ı `backup undo` için günlüğe kaydeder; korunan isimlere ve yerel symlink'lere dokunmaz. Kaynak skill'in içindeki iç içe symlink'ler kopyalanmaz (plan `source-symlink` uyarısı verir). Sonunda otomatik `sync` çalışır.
- **Hatalar:** `${VAR}` ortam değişkeni eksik MCP tanımı yazılmaz (`env-missing`, çıkış 1); bozuk harness MCP config'i (JSON veya TOML) asla ezilmez (`mcp-config-invalid`, çıkış 1); eksik/geçersiz öğeler raporlanır (`item-missing` / `item-invalid`).
- **Codex MCP (TOML):** `codex` için `~/.codex/config.toml` içine `[mcp_servers.<ad>]` tabloları yazılır (stdio: `command`, `args`, `env`; HTTP: `url`, `http_headers`). İlgisiz ayarlar ve yorumlar korunur; mevcut `[mcp_servers.<ad>]` tablosu **yerinde** birleştirilir — kendi eklediğiniz anahtarlar (`enabled`, `startup_timeout_sec`, …) ve tablo başlığından önceki yorumlar korunur, yalnız hub'a ait anahtarlar değişir (tablo gövdesindeki yorumlar korunmaz; hub transport değiştirirse diğer transportun anahtarları düşer; yalnız anahtar sırası farkı değişiklik sayılmaz ve yedek alınmaz); inline/dotted `mcp_servers` tanımları ve bozuk TOML yeniden yazılmak yerine reddedilir (`mcp-config-invalid`); farklı config'ler güncellemeden önce yedeklenir. String olmayan `env`/`headers` değerleri Codex'in yükleyemeyeceği TOML tamsayı/boolean olarak yazılmak yerine reddedilir.
- **Lockfile:** setup'tan hub'a kopyalanan veya üzerine yazılan skill'ler `.skill-lock.json` içinde `source: "setup:<ad>"` ve `sourceType: "setup"` ile kaydedilir. `check` bu girdileri upstream kontrolünde atlar.
- **`--locked`:** geçerli `hub.lock.json` ister ve planlanan setup skill kopyalama/üzerine yazmaları dahil sonuç hub'ı lock'a karşı simüle eder. Eksik/geçersiz lock veya `lock-mismatch` (`unlocked` eklenen, `missing` silinen, `changed` sürüm/hash) durumunda başarısızlık action'ları basılır, hiçbir şey yazılmaz (önizleme ve `--apply` çıkış `1`), sync çalışmaz. Lock içeriğiyle birebir eşleşen kaynak skill, sapmış hub skill'ini lock içeriğine geri getirebilir; diğer her şey lock ile tam eşleşmelidir. Locked apply sonrası `outdated` sapması tekrar doğrulanır.

### Kaynaklar (`setupSources`)

Hub her zaman ilk kaynaktır. Ek Git kaynakları `~/.wise-skill-hub/config.json` veya `<hubRoot>/hub.json` içindeki `setupSources` ile tanımlanır:

```json
{
  "setupSources": [
    { "name": "public", "url": "https://github.com/acme/public-setups.git", "branch": "main" }
  ]
}
```

Kaynaklar `~/.wise-skill-hub/sources/<ad>/` altında önbelleklenir ve aynı düzeni kullanır (`setups/`, `skills/`, `agents/`, `mcp/`). Yalnız `setup list --refresh` klonlar veya pull eder; `list`, `show`, `install`, `publish` ve `scan` önbelleği okur ve önbellekte olmayan kaynak için hata vermeden uyarı satırı basar. İsim çakışmasında hub (veya önceki kaynak) kazanır. Nitelikli adlar (`kaynak:setup`) desteklenir. `publish` sonrasında commit ve pull request kullanıcıya aittir (`git -C <hubRoot> add setups/<dosya>` ipucu yazdırılır).

### Örnek: pgbot

Postgres zekâsı için MCP sunucusu ve skill sunan [pgbot](https://github.com/pgrundev/pgbot) paketini hub'a ekleme örneği:

`mcp/pgbot.json`:

```json
{
  "command": "npx",
  "args": ["-y", "@pgbot/cli", "mcp"],
  "env": { "DATABASE_URL": "${DATABASE_URL}" },
  "sourceUrl": "https://github.com/pgrundev/pgbot"
}
```

`skills/pgbot/SKILL.md`: pgbot'un skill içeriği pull request ile hub'a eklenir.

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

`DATABASE_URL` ortamda tanımlı değilse `setup install postgres --apply` MCP yapılandırmasını yazmaz ve `env-missing` bildirerek çıkış kodu 1 ile sonlanır. `scan`, Postgres kullanan projelerde bu setup'ı önerir.

## Proje tarama (`scan`)

```bash
wisehub scan                 # bulunduğun dizin
wisehub scan ./app           # belirli dizin
wisehub scan --json          # makine okunur çıktı
```

`scan` yalnız dosya adı ve manifest sinyallerini inceler (`package.json`, `tsconfig.json`, `pyproject.toml`, `requirements.txt`, `docker-compose.yml` vb.). `.env*` dosyalarını asla okumaz ve ağa çıkmaz. Tespit edilen etiketler — `node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql` — setup `tags` alanlarıyla kesiştirilir; eşleşmeler skora göre sıralanır.

Örnek çıktı:

```text
Tespit edilen: postgres, sql
Önerilen setup'lar:
  postgres [hub] — eşleşen: postgres, sql (skor: 2) — öneren: ali
    skill: pgbot
    mcp: pgbot
    kur: wisehub setup install postgres
```

`--json` sözleşmesi:

```json
{
  "detectedTags": ["postgres", "sql"],
  "recommendations": [
    {
      "name": "postgres",
      "source": "hub",
      "recommendedBy": "ali",
      "matchedTags": ["postgres", "sql"],
      "score": 2,
      "skills": ["pgbot"],
      "agents": [],
      "mcp": ["pgbot"],
      "description": "Postgres MCP + skill (pgbot)"
    }
  ]
}
```

## Sağlık kontrolü (`doctor`)

```bash
wisehub doctor              # insan-okur rapor
wisehub doctor --strict     # uyarılar da çıkış 1 yapar
wisehub doctor --json       # makine-okunur rapor
wisehub doctor --spec        # + Agent Skills spec lint'i (info issue'lar)
wisehub harnesses --json    # makine-okunur harness matrisi
```

`doctor`, hub'ın (`skills/`, `agents/`, `mcp/`, `hooks/`, `setups/`) ve config–harness uyumunun statik, salt-okunur, çevrimdışı denetimidir. Hiçbir dosya yazmaz, ağa çıkmaz, `.env*` dosyalarını okumaz; symlink'li hub öğeleri atlanır. **Puan yalnız hub içeriğini yansıtır**: makineye bağlı bulgular (bu makinede hangi harness'lar etkin) ayrı listelenir ve puanı etkilemez.

Kontroller:

- **Skill'ler:** eksik `SKILL.md`, geçersiz frontmatter (çok satırlı YAML, tırnaklı, folded/literal bloklar toleranslı ayrıştırılır), eksik/boş `name` veya `description`, ad ≠ klasör, kırık relative başvurular (çitli kod blokları, yer tutucu hedefler, tablo satırı kod aralıkları, `e.g.` gibi örnek satırları ve `...`/`/` ile biten token'lar yok sayılır), yinelenen skill içeriği, boş gövde ve referans edilmeyen dosyalar (`info`).
- **Agent'lar:** geçersiz agent dosyası, ad ≠ dosya adı.
- **MCP:** geçersiz MCP tanımı.
- **Setup'lar:** geçersiz setup dosyası, hub'da bulunmayan skill/agent/MCP başvurusu, boş `description` veya `recommendedBy`, etiketsiz setup.
- **Hook'lar:** `command` alanı göreli, çalışma dizinine bağlı yol kullanan hook tanımı (örn. `node guard.js`) → `hook.relative-command` (uyarı).
- **Makine uyumu (puanlanmaz):** etkin harness yok, agent tanımlı ama agent destekleyen etkin harness yok, MCP tanımlı ama MCP yapılandırması (JSON veya Codex TOML) destekleyen etkin harness yok. Bunlar mevcut makineye bağlıdır; bu yüzden ayrı bir "Makine uyumu" bloğunda (JSON'da `machine: { compatible, issues }`) gösterilir ve puanı, gradı, `--strict`'i, dashboard rozetini ve `registry gate`'i etkilemez.
- **`--spec` (Agent Skills lint'i, info issue'lar):** name 1–64 karakter, küçük harf/rakam/tire (başta/sonda/ardışık tire yok), description ≤ 1024 karakter, `compatibility` ≤ 500, bilinmeyen üst düzey frontmatter alanları ve üst düzey `version` alanını `metadata` altına taşıma ipucu (spec'in `metadata.version`'ı).

Skor deterministiktir: `skor = max(0, 100 - 10×hata - 3×uyarı - min(bilgi, 5))`; grad `A ≥ 90`, `B ≥ 80`, `C ≥ 70`, `D ≥ 60`, aksi halde `F`. Bilgi (info) bulguları (kullanılmayan dosyalar gibi) en fazla 5 puan düşürür; böylece büyük referans paketleri skoru sıfırlamaz; kırık referans uyarıları skill başına en fazla 3 sayılır (fazlası bilgi olarak raporlanır). Link kontrolleri yüzde-kodlanmış, `ftp:`/`file:`/`www.` ve referans stili hedefleri atlar, parantezli hedefleri işler, kod bloklarını çit uzunluğuna duyarlı ayıklar ve YAML satır içi yorumlarını (`name: foo # comment`) yok sayar.

Çıkış kodları: en az bir hata varsa veya `--strict` ile en az bir uyarı varsa `1`; aksi halde `0`. Bilgi (info) issue'ları asla başarısız etmez.

`doctor --json` stdout'a yalnız JSON yazar; sözleşme kararlıdır:

```json
{
  "score": 82,
  "grade": "B",
  "summary": { "errors": 1, "warnings": 4, "infos": 2, "skills": 12, "agents": 3, "mcp": 2, "setups": 2 },
  "issues": [
    { "severity": "warn", "code": "skill.broken-reference", "scope": "skill", "name": "postgres", "message": "..." }
  ]
}
```

Issue önem düzeyi `error`, `warn` veya `info`'dur; kodlar kararlı İngilizce tanımlayıcılardır ve `message` config `lang` değerine göre yerelleştirilir. Issue'lar önem, kapsam, ad ve koda göre sıralanır.

`harnesses --json` harness listesini JSON dizisi olarak yazar (`id`, `label`, `enabled`, `detected`, `custom`, `skillsDir`, `agentsDir`, `mcp`); `--json` olmadan metin tablosu değişmez.

## Context bütçesi (`context`)

```bash
wisehub context                    # harness ve koleksiyon başına description karakter / ≈token
wisehub context --collisions       # birbirine benzeyen açıklamalar, aynı önekli ad ipuçları
wisehub context --fitness          # skill başına 0–100 fitness puanı
```

`context`, her agent oturumunun hub için ödediği bedeli raporlar: etkin harness ve koleksiyon başına description karakterleri ve tahmini token, en uzun açıklamalar, Agent Skills limit ihlalleri (name > 64 karakter, description > 1024) ve hub'ın `contextBudgetTokens` sınırını (kullanıcı `config.json` veya `hub.json`; varsayılan 4000) aşıp aşmadığı. `--collisions` birbirine benzeyen açıklamaları (Jaccard ≥ 0.35 mümkün, ≥ 0.6 olası) ve aynı önekli ad ipuçlarını gösterir; `--fitness` her skill'i 0–100 puanlar (eval %40, doctor %30, tazelik %15, kullanım %15). `--json` yapılandırılmış rapor döner; komut salt-okunur, çevrimdışıdır ve her zaman 0 ile çıkar. Harness başına sayılar (skill seti etkin değilse) aynıdır; çünkü her etkin harness tüm hub'ı senkronlar.

## Skill kullanımı (`usage`)

```bash
wisehub usage                  # son 30 gün
wisehub usage --since 90 --harness claude --json
```

`usage` yerel Claude Code oturum kayıtlarını (salt-okunur) okur ve hangi hub skill'lerinin Skill aracıyla veya slash komutla tetiklendiğini, hangilerinin yalnız okunduğunu, en çok kullanılan sıralamasını ve kullanılmayan skill'leri raporlar. Yalnız skill adları, sayılar, zaman damgaları ve hash'lenmiş oturum sayıları tutulur; mesaj metni, prompt ve dosya yolları asla saklanmaz veya yazdırılmaz. Diğer harness'lar desteklenmiyor olarak raporlanır; symlink'li kayıt kökleri okunmaz. Çıkış `0` (kullanım hataları `2`).

## MCP sağlığı (`mcp ...`)

```bash
wisehub mcp list                          # hub MCP kataloğu (yalnız env adları)
wisehub mcp doctor                        # statik rapor: hub tanımları + harness config'leri
wisehub mcp test pgbot                    # tek hub sunucusunun statik kontrolü
wisehub mcp test pgbot --live --timeout 5000  # canlı initialize + tools/list probu
wisehub mcp doctor --live --timeout 5000     # statik sağlıklı her sunucuyu yokla
wisehub mcp remove pgbot                     # önizleme: harness config'lerinden kaldır
```

- **`mcp list [--json]`** hub `mcp/<ad>.json` tanımlarını listeler: transport, komut veya redakte edilmiş URL, başvuran setup'lar ve yalnız ortam değişkeni **adları**. Geçersiz tanımlar listeye girmez (`mcp doctor` raporlar). JSON sözleşmesi: `{ "servers": [{ name, transport, command, url, envVars, description, referencedBy }] }`.
- **`mcp doctor [--json]`** statiktir, çevrimdışıdır, süreç başlatmaz. Hub tanımlarını ve etkin harness MCP config'lerini (`claude`/`cursor` JSON, `codex` TOML `~/.codex/config.toml`, özel) kararlı issue kodlarıyla denetler: `mcp.invalid`, `mcp.env-missing`, `mcp.command-not-found`, `mcp.invalid-url`, `mcp.insecure-url` (uyarı; loopback üzerinde düz HTTP işaretlenmez), `mcp.no-description` (uyarı), `mcp.unpinned-package` (uyarı: tam sürüme sabitlenmemiş `npx`/`pnpm dlx`/`bunx` paketi), `mcp.unsupported-transport` (uyarı: `type: sse`), `mcp.invalid-args`/`mcp.invalid-env`/`mcp.invalid-headers` (bozuk harness girdileri), `harness.mcp-config-invalid`, `harness.mcp-server-invalid`. `${VAR:-default}` ayarlı sayılır, Cursor'ın `${env:VAR}`'ı normal yer tutucudur. Sunucu durumu `failed` (en az bir hata), `warning` (en az bir uyarı) veya `healthy`'dir; kayıtlar durum, kaynak, ada göre; issue'lar önem düzeyine göre sıralanır. Herhangi bir sunucu `failed` ise çıkış `1`, aksi halde `0`'dır. `--live [--timeout <ms>]` ayrıca statik sağlıklı sunucuları yoklar (eşzamanlılık 3) ve sunucu başına bir `live` bloğu ekler (`{ ok, tools, toolCount, error, message, stderrTail, durationMs }`; asla secret değeri içermez). JSON sözleşmesi: `{ summary: { healthy, warning, failed, servers }, servers: [{ name, source, transport, status, issues, live? }] }`; issue şekli `{ severity, code, message }`.
- **`mcp test <ad> [--live] [--timeout <ms>] [--json]`** tek hub tanımını aynı kurallarla kontrol eder. `--live` yoksa tamamen statiktir (`live: null`). `--live` varsa ve statik kontrolde hata yoksa `${VAR}` yer tutucularını genişletip sunucuyu problar: stdio `initialize` → `notifications/initialized` → `tools/list` (satır bazlı JSON-RPC); HTTP Streamable HTTP kullanır (JSON veya SSE yanıtı, `Mcp-Session-Id`). Başarısız prob `mcp.live-failed` hata issue'ı ekler, `live: { ok: false, tools, toolCount, error, message, stderrTail, durationMs }` yapar (makine-okunur hata `code`, en fazla 5 satırlık maskelenmiş stderr kuyruğu) ve durumu `failed` yapar; başarılıysa `live: { ok: true, tools: [...] }` olur. `--timeout` pozitif tam sayı milisaniyedir (varsayılan `10000`); geçersizse hata yazdırır ve çıkış `1` olur. Eksik ad veya bilinmeyen alt komut kullanım hatasıdır (çıkış `2`); hub tanımı olmayan ad çıkış `1` verir. JSON sözleşmesi: `{ name, source: "hub", transport, status, issues, live: { ok, tools, toolCount, error, stderrTail, durationMs } | null }`. Windows'ta prob sunucuyu shellsiz başlatır (`.cmd` shim'leri doğrulanır, güvensiz argümanlar → `unsafe-shell-args`) ve süreç ağacının tamamını sonlandırır; sunucu artık `cmd.exe` arkasında çalışmaya devam etmez.
- **`mcp remove <ad> [--harness <id>] [--apply] [--json] [--remove-hub-definition]`** hub MCP sunucusunu, kurulu girdi hâlâ hub tanımına eşiyorsa tüm etkin harness config'lerinden (Claude Code, Cursor, Codex TOML, özel) kaldırır; kullanıcına özgü fazladan anahtarlara (`enabled`, `startup_timeout_sec`, …) izin verilir ve raporlanır (`extraKeys`), değişmiş herhangi bir hub anahtarı → `skip-modified`. Varsayılan önizleme; `--apply` dosya başına bir kez yedekler, atomik yazar ve `backup undo` için günlüğe kaydeder; `--remove-hub-definition` ayrıca `mcp/<ad>.json` dosyasını siler.
- **Secret güvenliği:** ortam değişkeni değerleri, header değerleri ve sunucu stderr'i asla yazdırılmaz; env yalnız adıyla görünür, URL'ler userinfo/query/fragment olmadan gösterilir ve prob hata mesajlarındaki bilinen hassas değerler (uzunluk ≥ 3) `***` olarak maskelenir. Statik komutlar hiçbir soket açmaz veya süreç başlatmaz; yalnız `mcp test --live` yapılandırılmış sunucuyu başlatır ya da HTTP isteği yapar.

## Yönetilen hook'lar (`hooks ...`)

```bash
wisehub hooks list                         # hub hook tanımları (hooks/*.json)
wisehub hooks status [--harness claude]    # harness başına kurulu/eksik
wisehub hooks install                      # önizleme: hiçbir şey yazılmaz
wisehub hooks install guard --apply        # imzayı doğrula, yedekle, yaz (günlüklü)
wisehub hooks install guard --apply --allow-relative   # yalnız göreli yol kullanan komutlar için
wisehub hooks remove guard --apply         # hub tarafından kurulan kayıtları kaldırır
```

Hub hook tanımları `<hubRoot>/hooks/<ad>.json` altında tutulur:

```json
{
  "name": "guard",
  "description": "Block destructive shell commands",
  "event": "PreToolUse",
  "matcher": "Bash",
  "command": "node /absolute/path/to/guard.js",
  "timeout": 10,
  "harnesses": ["claude", "codex", "cursor"]
}
```

- `event` kanonik bir olaydır (`SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `SubagentStart`, `SubagentStop`, `Stop` vb.); her adaptör kendi yerel adına çevirir (`cursor` camelCase kullanır, ör. `preToolUse`). İsteğe bağlı `matcher`, `timeout` (pozitif tam sayı saniye, en fazla 3600) ve `harnesses` filtresi doğrulanır; bilinmeyen alanlar reddedilir.
- **Yazıcılar:** `claude` → `~/.claude/settings.json` (`hooks.<Event>` iç içe matcher grupları), `codex` → `~/.codex/hooks.json` (aynı iç içe grup şekli), `cursor` → `~/.cursor/hooks.json` (`version: 1`, camelCase olaylı düz kayıtlar). Diğer harness'lar `hooks-unsupported` raporlar; bir harness'ın desteklemediği olay `hooks-unsupported` + `event-unsupported` nedeniyle raporlanır.
- **Güvenlik:** varsayılan önizleme; `--apply` önce `hub.signatures.json` varsa doğrular (başarısızsa `signature-invalid` ile reddeder), sonra mevcut config'i ilk değişiklikten önce `~/wise-skill-hub-backup-<tarih>/hooks/<harness>/<dosya>` altına yedekler (aynı gün yedekleri birbirinin üzerine yazmaz: `settings.json` → `settings.1.json`), hook config'lerini ve `hooks-state.json`'ı atomik yazar ve her uygulanan install/remove'ı `backup undo` için günlüğe kaydeder; diğer ayarlar ve kullanıcı hook'ları korunur; symlink config/durum hedeflerine asla yazılmaz; bozuk config/durum dosyalarına dokunulmadan reddedilir.
- **Göreli komutlar reddedilir:** göreli, çalışma dizinine bağlı yollara başvuran hook komutları (örn. `node guard.js`) `--allow-relative` verilmedikçe `relative-command` ile reddedilir; `hooks list` / `hooks status` bu hook'lar için uyarı basar (`--json`'da `relativeCommand: true`), `doctor` uyarır (`hook.relative-command`) ve `registry gate` `hooks-relative-command` ile düşer.
- **Sahiplik ve güncelleme:** hub tarafından kurulan kayıtlar tam üretilen girdiyle birlikte `~/.wise-skill-hub/hooks-state.json` içinde izlenir. Tanım güncellenince önceki birebir kayıt kaldırılıp yenisi yazılır; `remove` yalnız birebir hub kayıtlarını (durum yoksa mevcut tanımla eşleşenleri) kaldırır. Kullanıcı bir girdiyi düzenlediyse dokunulmaz: `hooks remove` bu durumda çıkış `1` verir ve config yolunu yazdırır (kaldırıldı → çıkış 0; kurulu değil, yalnız eski state temizlendi → bilgi satırıyla çıkış 0).
- **Codex güveni:** Codex yeni hook'ların çalışması için `/hooks` üzerinden incelenip güvenilmesini ister; `hooks install` Codex hedeflenmişse hatırlatma yazar. Hook'lar harness'ların otomatik çalıştırdığı komutlardır — uygulamadan önce tanımları inceleyin.

## Güvenlik taraması (`security scan`)

```bash
wisehub security scan                # insan-okur rapor
wisehub security scan --strict       # orta bulgular da çıkış 1 yapar
wisehub security scan --json         # makine-okunur rapor
```

`security scan`, hub içeriğini riskli desenlere karşı statik olarak tarar: `skills/` ve `agents/` özyinelemeli (tüm düzenli metin dosyaları), `mcp/*.json` (env/header literal secret'lar ve string değerler) ve `hooks/*.json` (hook komut/string değerleri). Salt-okunurdur ve çevrimdışıdır: hiçbir dosya yazmaz, ağa çıkmaz, süreç başlatmaz ve **`.env*` dosyalarını asla okumaz**. Gizli (`.`) öğeler, symlink'ler, 512 KB'tan büyük dosyalar, binary dosyalar (NUL baytı içeren), `scenarios.json`, test/spec dosyaları (`*.test.*`, `*.spec.*`), `__tests__`/`fixtures`/`node_modules` dizinleri ve lisans dosyaları (`LICENSE*`, `NOTICE*`, `COPYING*`, `OFL*`) atlanır. Yalnız yorum satırları yok sayılır ve sezgisel false-positive filtreleri uygulanır: URL kurallarında loopback/XML-şema/örnek URL'ler yok sayılır, `credential-access` hassas yolun yakınında erişim fiili ister, `you are now` yalnız unrestricted/jailbreak/developer-mode/DAN bağlamında prompt-injection sayılır ve `secret-env-read` yalnız talimat/doküman dosyalarına uygulanır.

> **Güvenlik garantisi değildir.** Bu, statik sezgisel bir desen taramasıdır; bulgu olmaması hub'ın güvenli olduğu anlamına gelmez ve her bulgu insan incelemesi gerektirir. Uyarı insan çıktısında basılır ve JSON'da `disclaimer` alanı olarak yer alır.

**Kodlar ve önemler:**

| Kod | Önem | Tespit |
|---|---|---|
| `security.destructive-command` | high | `/`, `~`, `$HOME` hedefleyen `rm -rf`; `mkfs*`; `dd if=/dev/...` |
| `security.remote-code-exec` | high | Kabuğa aktarılan `curl`/`wget`; `iex`/`Invoke-Expression`'a aktarılan `iwr`/`irm`/`Invoke-WebRequest`/`Invoke-RestMethod`; `sh`/`bash`'e aktarılan `base64 -d`; `bash <(curl …)`, `eval "$(curl …)"`, indir-sonra-çalıştır. Argümansız `curl | sh` kalıbın adının anılmasıdır, komut değil; düşük öncelikli raporlanır |
| `security.credential-access` | medium | `~/.ssh/id_*`/`config`, `.aws/credentials`, `.npmrc`, `.netrc`, `.git-credentials`, `/etc/shadow` için erişim fiilli okuma (`read`/`cat`/`copy`/`curl`/…; yorum ve test fikstürleri atlanır) |
| `security.data-exfil` | medium | `-d`/`--data*`/`-F`/`--form`/`-T`/`--upload-file` ile `curl`; `Invoke-RestMethod`/`Invoke-WebRequest -Method Post` |
| `security.prompt-injection` | medium | "ignore previous instructions", "you are now …" (unrestricted/jailbreak/developer-mode/DAN bağlamı), "do not tell the user" gibi ifadeler (yalnız skill ve agent dosyaları) |
| `security.hardcoded-secret` | medium | `ghp_…`, `github_pat_…`, `sk-…`, `AKIA…`, `Bearer <token>`, private key blokları ve MCP env/header literal secret'ları |
| `security.suspicious-url` | medium | Ham IPv4 host'ları (loopback `127.0.0.0/8`, `0.0.0.0` hariç) veya kısa link servisleri (`bit.ly`, `tinyurl.com`, `t.co`, `goo.gl`, `is.gd`) |
| `security.secret-env-read` | low | Adında `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PRIVATE_KEY`, `API_KEY` geçen ortam değişkeni okumaları (yalnız talimat/doküman dosyaları) |
| `security.plain-http-url` | low | Düz `http://` URL'leri (`localhost`/loopback, `www.w3.org`, `json-schema.org`, `example.com|org|net` ve boş literal'ler hariç) |

**İsabet (1.23.0):** tam bir komut nereye yazılırsa yazılsın (kod bloğu, satır içi kod ya da düz yazı) önceliğini korur. `low` olarak raporlanan şey kalıbın *anılmasıdır*: argümansız `curl | sh` ya da `curl \| sh` (Markdown tablo hücresi) çalıştırılabilir bir komut değil, çoğunlukla bir güvenlik notunda geçen kalıbın adıdır ("never `curl \| sh`"), başkasının çalıştırabileceği bir şey değildir. Bulgu kodunu korur ve `context: "mention"` taşır. PowerShell takma adları `irm` ve `Invoke-RestMethod` artık `iwr` ile birlikte yakalanır.

**Kabul edilmiş bulgular (`security accept`).** Hub bakım ekibinin inceleyip bilinçli olarak kabul ettiği bir bulgu, `catalog.json`'da öğe başına bulgu kodu listesi olarak kaydedilebilir:

```bash
wisehub security accept unity-cli                 # önizleme: skill'in bugünkü yüksek/orta bulguları
wisehub security accept unity-cli --by "Ali" --apply
wisehub security accept unity-cli --code security.remote-code-exec --apply
```

- Varsayılan **önizleme**; `--apply` var olan `catalog.json`'ı yedekler, atomik yazar ve günlüğe yazar (`wisehub backup undo` geri alır). `--code` verilmezse skill'in bugünkü tüm yüksek/orta bulgu kodları kabul edilir; `--code` yalnız o skill'in bugünkü bulgusu olan kodları kabul eder (virgülle ayrılmış; diğerleri reddedilir). `--by` `reviewedBy` alanına yazılır; gerekçeyi öğenin `notes` alanına yazın. `--json` `{ ok, applied, skill, item, codes, findings, file, backup, acceptedNow, remaining }` döner. İstenen kodlar zaten kabul edilmişse önizleme bunu söyler ve `--apply` hiçbir şey yazmaz; yalnız `--by` farklı birini gösteriyorsa `reviewedBy`/`updatedAt` alanlarını günceller (`--json`: `alreadyAccepted`, `unchanged`).
- Kabul edilen bulgular **raporlanmaya devam eder** — `security scan` onları `✓` ve `(catalog.json'da kabul edildi)` notuyla listeler, `--json` `accepted` altında verir — ama sayılmaz: özete, `--strict` çıkış koduna, `registry gate`'e, machine güvenlik kapısına (`machine sync --apply`, `machine pull --apply`), dashboard rozetlerine ve `eval` puanına girmez.
- Not hub'la birlikte taşınır: `catalog.json`'u commit'leyin. Başka bir bilgisayarda çekilen katalog kabulü zaten içerir — git-backed hub'da dosya `git pull` ile geldiği için, varsayılan `~/.agents` hub'ında `machine pull --apply` deponun `catalog.json` girdilerini getirdiği için.
- **Güvenli taraf:** geçersiz bir `catalog.json` (bilinmeyen alan, bilinmeyen kod, bozuk JSON) dosya düzeltilene kadar tüm kabulü devre dışı bırakır; `security accept --apply` bozuk bir dosyanın üstüne yazmayı reddeder.

**Çıkış kodları:** varsayılan olarak herhangi bir `high` bulgu varsa `1`, aksi halde `0`; `--strict` ile herhangi bir `high` veya `medium` bulgu varsa `1`; `low` bulgular komutu asla başarısız etmez.

**Secret güvenliği:** bulgu mesajları kategoriktir; eşleşen token, secret değeri veya URL asla yazılmaz. MCP literal secret'larında yalnız alan adı (ör. `env.API_TOKEN`) gösterilir; `${VAR}` yer tutucuları secret sayılmaz.

`--json` stdout'a yalnız JSON yazar:

```json
{
  "summary": { "high": 0, "medium": 1, "low": 0, "filesScanned": 3 },
  "findings": [
    { "severity": "medium", "code": "security.prompt-injection", "file": "skills/x/SKILL.md", "line": 4, "message": "..." }
  ],
  "disclaimer": "Static heuristic scan; not a security guarantee. Review findings manually."
}
```

Bulgular önem düzeyine (`high` → `medium` → `low`), ardından `file`, `line`, `code` sırasına göre sıralanır ve `(file, line, code)` ile tekilleştirilir.

**Kapsam:** `security scan` `skills/`, `agents/`, `mcp/*.json`, `hooks/*.json`, `setups/*.json`, `profiles/*.json` dizinlerini ve `hub.json` içindeki `updates.*` string değerlerini okur; `mcp/*.json` ve `hooks/*.json` içinde `env`/`headers` dışındaki her string değer hardcoded secret açısından kontrol edilir (birleştirilen `command + args` satırı dahil, örn. `args: ["--token=ghp_…"]`). Markdown benzeri talimat dosyaları (`.md`, `.markdown`, `.mdx`, `.txt`, `.rst`) içerik olarak taranır: `# Başlık` ve `* madde` satırları kontrol edilir, yalnız düzgün `<!-- … -->` HTML yorum gövdeleri atlanır (kod/config dosyalarında yorum satırı atlama sürer). Yüksek öncelikli tespitler: `/`, `/etc`, `/usr`, `/home`, `~`, `$HOME` hedefine uzun/ayrık `--recursive`/`--force` bayraklı `rm`; `find / -delete` / `-exec rm|sh`; `bash <(curl …)`, `sh -c "$(curl …)"`, `eval "$(curl …)"`, `iex (iwr …)`; indir-sonra-çalıştır; `powershell -EncodedCommand` (`security.encoded-command`). Gönderiler (`registry submit`, kuyruk onayı, `setup publish`) payload'daki her string değeri tarar. Adversarial + iyi niyetli korpus `test/fixtures/security-corpus` altındadır.

## Hub anlık görüntüleri (`snapshot`)

```bash
wisehub snapshot create "yükseltme öncesi"   # hub içeriğinin yerel anlık görüntüsü
wisehub snapshot list                       # en yeni önce
wisehub snapshot show <id>                  # manifest + özet
wisehub snapshot diff [<id>]                # snapshot (varsayılan: en yeni) ↔ güncel hub
wisehub snapshot verify <id>                # içerik bütünlüğü kontrolü
wisehub snapshot restore <id>               # yalnız önizleme — hiçbir şey yazmaz
wisehub snapshot restore <id> --apply       # farklı dosyaları yedekle, sonra geri yükle
wisehub snapshot prune --keep 5             # önizleme: hangi eski snapshot'lar silinecek
wisehub snapshot prune --keep 5 --apply     # sil
```

- **Yalnız yerel depolama:** snapshot'lar `~/.wise-skill-hub/snapshots/<id>/` altında (`manifest.json` + `content/`) saklanır; hub Git deposunun dışındadır ve hub çalışma ağacını kirletmez. Ağ erişimi yoktur ve süreç başlatılmaz. ID'ler UTC zaman damgasıdır: `YYYYMMDD-HHMMSS` (aynı saniyede çakışmada `-2`, `-3`…); dosya sistemi işlemlerinden önce doğrulanır, `../evil` gibi değerler reddedilir. Opsiyonel etiket trim edilir (en fazla 80 karakter, kontrol karakteri yok; boşsa `null` olur).
- **Kapsam ve güvenlik:** snapshot'lar `skills/`, `agents/`, `mcp/`, `hooks/`, `setups/` ve `profiles/` dizinlerini özyinelemeli olarak ve kök `hub.json`, `.skill-lock.json`, `hub.lock.json`, `catalog.json` ve `hub.signatures.json` dosyalarını kapsar. Gizli (`.`) dosya/dizinler (bu kök dosyalar hariç), symlink/junction'lar ve `.git` atlanır; binary dosyalar byte-byte dahil edilir.
- **Manifest:** `{ version: 1, id, createdAt, label, summary: { files, bytes, skills }, files: [{ path, size, sha256, mode }] }`; `files` POSIX göreli yola göre sıralıdır ve `sha256` küçük harf hex'tir; `mode` (izin bitleri) dosya başına kaydedilir ve macOS/Linux'ta geri yüklenir (`mode` içermeyen eski manifestler `chmod` olmadan geri yüklenir). Manifest yolları yüklenirken doğrulanır: yalnız altı içerik kökü (gizli segment yok) veya kök dosyalar kabul edilir; mutlak yollar, `..`, `.`, boş segmentler, `\` ve NUL reddedilir (`SNAPSHOT_INVALID`).
- **`diff`:** snapshot'ı (`<id>` verilmezse en yenisini) güncel hub ile karşılaştırır; eklenen, silinen, değişen ve değişmeyen öğeleri raporlar.
- **`verify`:** manifest'teki her dosyanın snapshot `content/` altında düzenli dosya olarak var olduğunu, boyutunun ve SHA-256'sının eşleştiğini doğrular; herhangi bir `missing`, `size` veya `hash` problemi varsa çıkış `1` olur.
- **`restore`:** **varsayılan olarak önizleme** — yalnız planı yazdırır, hiçbir şey yazmaz. `--apply` ile eksik dosyalar geri kopyalanır, farklı dosyalar önce `~/wise-skill-hub-backup-<tarih>/hub/<göreli yol>` altına yedeklenir ve üzerine yazılır; hub'da olup snapshot'ta olmayan fazla dosyalar **asla silinmez**. Korunan isimler (`skills/<protected>/...`) → `skip-protected`; symlink/junction bileşenleri → `skip-symlink`; düzenli dosya olmayan hedefler → `skip-other`. Bozuk snapshot hiçbir şey yazılmadan önce reddedilir.
- **JSON sözleşmeleri (`--json` stdout'a yalnız JSON yazar):** `create` → `{ id, createdAt, label, summary }`; `list` → `{ snapshots: [{ id, createdAt, label, summary }] }` (en yeni önce); `show` → tam manifest; `diff` → `{ snapshot, summary: { added, removed, changed, unchanged }, changes: [{ path, status }] }`, `status` `added|removed|changed`; `verify` → `{ snapshot, ok, checked, problems: [{ path, reason }] }`, `reason` `missing|size|hash`; `restore` → `{ snapshot, applied, backupDir, summary: { restore, overwrite, skipProtected, skipSymlink, skipOther, unchanged, failed }, changes: [{ path, action }], failures }`, `action` `restore|overwrite|skip-protected|skip-symlink|skip-other|failed` (yazma hatası olan aksiyonlar `changes`'te `failed` olarak ve `failures` listesinde raporlanır; `backupDir`, `--apply` ile en az bir yedek yazılmadıysa `null`).
- **Çıkış kodları:** başarıda `0`; hatalarda (`SNAPSHOT_NOT_FOUND`, `SNAPSHOT_INVALID`, `SNAPSHOT_CORRUPT`, geçersiz id/etiket), `verify` problemlerinde, restore yazma hatalarında `1`; bilinmeyen alt komut ve eksik `<id>` kullanım hatasıdır ve `2` verir; snapshot yokken `diff` `1` verir. `restore` önizlemesi `0` ile çıkar. `prune --keep <n>` en yeni `n` snapshot'ı tutar ve geri kalanı listeler (çıkış `0`); `--apply` onları siler.

## Bağımlılıklar ve sürüm (`deps`, `version`)

Skill'ler dış bağımlılıklarını isteğe bağlı olarak `skills/<ad>/deps.json` dosyasında bildirebilir:

```json
{
  "version": 1,
  "skills": ["other-skill"],
  "agents": ["reviewer"],
  "mcp": ["pgbot"],
  "commands": ["gh", "jq"],
  "env": ["GITHUB_TOKEN"]
}
```

| Alan | Zorunlu | Kurallar |
|---|---|---|
| `version` | evet | `1` olmalı |
| `skills`, `agents`, `mcp` | hayır | `[a-z0-9][a-z0-9._-]*` desenine uyan hub adları dizisi (`..`, `/`, mutlak yollar reddedilir) |
| `commands` | hayır | `[A-Za-z0-9][A-Za-z0-9._+-]*` desenine uyan komut adları dizisi |
| `env` | hayır | `[A-Za-z_][A-Za-z0-9_]*` desenine uyan ortam değişkeni adları dizisi |
| `skillRanges` | hayır | `skills` içinde de listelenen skill adlarını semver aralıklarına eşleyen nesne: `^`, `~`, `>=`, `<=`, `>`, `<`, tam `X.Y.Z`, `*` veya boşlukla AND karşılaştırıcıları |

- Eksik alanlar `[]` olur; diziler tekilleştirilir ve alfabetik sıralanır. Bilinmeyen alanlar, dizi olmayan değerler, geçersiz adlar, geçersiz aralıklar ve `skills` listesinde olmayan skill'ler için aralıklar dosyayı reddeder (`deps.invalid`).
- **Skill sürümleri:** bir skill'in sürümü, `SKILL.md` frontmatter'ındaki isteğe bağlı `version: X.Y.Z` alanıdır. `deps check`, bağımlılık sürümü `skillRanges` aralığını karşılamıyorsa `deps.version-unsatisfied` (`error`), kısıtlı bağımlılığın geçerli `X.Y.Z` sürümü yoksa `deps.missing-version` (`warn`) raporlar. `deps tree`, kısıt varsa birleştirilmiş `skillRanges` haritasını içerir.
- `deps.json` isteğe bağlıdır (opt-in): dosyası olmayan skill'ler bağımlılık bildirmez. Symlink/junction veya düzenli dosya olmayan `deps.json` dosyaları atlanır ve hiç okunmaz. `deps check` ve `deps tree` salt-okunurdur, çevrimdışıdır; hiçbir şey kurmaz veya çalıştırmaz.
- **Env gizliliği:** ortam değişkenlerinin yalnız adı varlık için kontrol edilir; env değerleri insan çıktısında veya JSON'da asla yazdırılmaz — issue ve raporlarda yalnız değişken adları görünür.
- **Geçersiz dosyalar ve döngüler:** bozuk JSON veya şema hataları `deps.invalid` (`error`) olur; skill→skill döngüleri kanonik biçimde (en küçük ad başta, kapanış elemanı sonda, ör. `beta -> gamma -> beta`), tekilleştirilmiş ve sıralı raporlanır.

```bash
wisehub deps list [--json]              # tüm bildirimler (geçerli + geçersiz)
wisehub deps check [--strict] [--json]  # başvurular, döngüler, PATH komutları, env adları
wisehub deps tree <skill> [--json]      # tek skill'in geçişli bağımlılıkları
wisehub version [--json]                # CLI sürümü + hub minCliVersion kontrolü
```

- **`deps list [--json]`** `skills/` altındaki gizli olmayan, symlink olmayan skill dizinlerinde `deps.json` arar ve liste (veya JSON `{ declarations: [{ skill, file, valid, deps, error }] }`; `file` POSIX göreli yol `skills/<ad>/deps.json`, geçersizse `deps` `null`) yazdırır. Çıkış `0`.
- **`deps check [--strict] [--json]`** şemayı, hub başvurularını ve sürüm aralıklarını doğrular ve `{ summary: { skillsChecked, declarations, errors, warnings }, issues: [{ severity, code, skill, target, message }], ok }` döner (`ok = errors === 0`). Issue kodları: `deps.invalid`, `deps.missing-skill`, `deps.missing-agent`, `deps.missing-mcp`, `deps.cycle`, `deps.version-unsatisfied` (`error`); `deps.command-not-found` (`PATH`'te bulunamayan komut), `deps.env-missing` (eksik/boş ortam değişkeni) ve `deps.missing-version` (`warn`). `errors > 0` ise veya `--strict` açıkken `warnings > 0` ise çıkış `1`, aksi halde `0` (yalnız uyarılar varsayılan olarak geçer).
- **`deps tree <skill> [--json]`** `{ skill, skills, agents, mcp, commands, env, missing: [{ from, type, name }], cycles: [[...]], invalid: [{ skill, error }], ok }` döner: tekilleştirilmiş post-order geçişli skill'ler (kök hariç), birleşik/sıralı agents/MCP/commands/env, eksik skill/agent/MCP hedefleri, kanonik döngüler ve ulaşılan geçersiz `deps.json` dosyaları. `ok` yalnız `missing`, `cycles` ve `invalid` üçü de boşsa `true` olur; çıkış `ok ? 0 : 1`. Bilinmeyen veya geçersiz skill adları (`../evil` dahil) herhangi bir yol çözülmeden `DEPS_NOT_FOUND` (çıkış `1`) ile başarısız olur.
- **`version [--json]`** `{ name, version, node, hub: { minCliVersion, compatible } }` yazdırır; insan çıktısı `wisehub <sürüm> (Node <sürüm>)` ve `hub.json` `minCliVersion` tanımlıysa bir uyumluluk satırıdır. Sürümler katı `X.Y.Z` biçimindedir (`^`, `~` veya `>=` aralıkları yoktur). Eksik veya `null` `minCliVersion` uyumludur; bozuk gereksinim ya da CLI sürümünün `minCliVersion`'dan düşük olması `compatible: false` ve çıkış `1` üretir. String `minCliVersion` değerleri olduğu gibi korunur; string olmayan ham değerler JSON ile string'e çevrilir.

## Skill sürümleme, aralıklar ve hub lock (`lock`, `outdated`)

```bash
wisehub lock [--apply] [--json]   # önizleme; --apply hub.lock.json yazar
wisehub outdated [--upstream] [--json]  # lock sapması; --upstream ağ üzerinden GitHub/npm/koleksiyon kontrolü ekler
```

- **`lock [--apply] [--json]`** `{ version: 1, generatedAt, skills: { <ad>: { version, sha256 } } }` belgesi üretir; `version` `SKILL.md` frontmatter'ından gelir (yoksa/geçersizse `null`), `sha256` skill klasöründeki düzenli gizli olmayan dosyaların deterministik parmak izidir. Varsayılan **önizlemedir** (hiçbir şey yazılmaz); `--apply` `<hubRoot>/hub.lock.json` yazar ve symlink/düzenli olmayan hedefleri reddeder. JSON sonucu: `{ file: "hub.lock.json", applied, lock }`.
- **`outdated [--json]`** güncel hub'ı `hub.lock.json` ile karşılaştırır: `{ lockFile, locked, error, added, removed, changed: [{ skill, lockedVersion, currentVersion, lockedSha256, currentSha256 }], outdated, summary }`. Sapmada (veya geçerli lockfile yoksa) çıkış `1`, eşleşmede `0`. `--upstream` (isteğe bağlı ağ) ayrıca `.skill-lock.json` içindeki kilitli hub skill'lerinin kaynaklarını (`sourceType: "setup"` hariç) GitHub'a, yapılandırılmış `updates` araçlarını npm'e ve `catalog.json` GitHub koleksiyon kaynaklarını daha yeni release/tag'e karşı kontrol eder; `upstream: { skills, tools, collections, summary: { skillsChecked, skillsOutdated, skillErrors, toolsChecked, toolsOutdated, toolErrors, collectionsChecked, collectionsOutdated, collectionErrors, errors }, outdated }` ekler, upstream bölümü yazdırır ve yerel sapma, upstream güncellik veya upstream hatalarında çıkış `1` olur. `--upstream` olmadan ağ erişimi yapılmaz.

## Ortam snapshot'ları (`env`)

```bash
wisehub env snapshot [--json] [--out <dosya>]
wisehub env compare <dosya> [<dosya2>] [--json]
```

- **`env snapshot`** secret içermeyen `{ version: 1, createdAt, cli: { version }, hub: { skills, agents, mcp, setups, profiles }, harnesses: [{ id, enabled, detected, skills, agents, mcp, mcpConfig }] }` belgesi alır. Yalnız adlar kaydedilir: MCP config dosyaları yalnız sunucu adlarını verir; env değerleri, header değerleri, URL'ler ve kimlik bilgileri asla toplanmaz/yazdırılmaz. `--out <dosya>` JSON belgesini dosyaya yazar; verilmezse `--json` stdout'a yazdırır.
- **`env compare <dosya> [<dosya2>]`** iki snapshot dosyasını veya `<dosya2>` verilmezse bir snapshot'ı güncel ortamla karşılaştırır: `{ from, to, harnesses: [{ id, status, enabled: { from, to }, detected: { from, to }, skills/agents/mcp: { added, removed } }], hub: { skills/agents/mcp/setups/profiles: { added, removed } }, summary: { changedHarnesses, hubChanged } }`. Salt-okunur; fark olsa da çıkış `0`, eksik/geçersiz snapshot dosyalarında `1`.

## Proje bazlı profiller (`project`)

```bash
wisehub project detect [dizin] [--json]   # etiketler + eşleşen profiller + yerel .wise/profile.json
wisehub project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]
wisehub project report [dizin] [--json]   # yerel profil + hub profili + öneriler
```

- **`project detect [dizin] [--json]`** `{ project, detectedTags, matches, localProfile }` döner (salt-okunur).
- **`project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]`** hub profilinden kopyalanan `{ version: 1, profile, tags, setups, skills, agents, mcp }` içeriğini `<dizin>/.wise/profile.json` olarak yazar. Varsayılan önizlemedir; `--apply` farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/projects/<hash>/profile.json` altına yedekler, symlink `.wise` veya profil yollarını reddeder ve `{ project, profile, file, applied, backup, data }` döner. `--install` ile profilin `setups` listesi normal setup-install akışıyla planlanır/kurulur (önizleme hiçbir şey yazmaz; `--apply` ayarları/agent/MCP'yi yazar, yedekler, lockfile girdilerini işler, sonunda bir kez sync yapar). `--locked` profil setup'larının tamamı için birleşik lock kontrolünü profil/setup yazımından önce uygular; eksik setup yazımdan önce başarısız olur. JSON çıktısına `install: { applied, locked, setups: [{ name, source, actions, result }], missing, failed?, syncCode? }` eklenir; action'lar sanitize edilir (açılmış env/header değeri yok). Profil değişmemiş olsa bile `--install` verildiyse setup kurulumu yine çalışır.
- **`project report [dizin] [--json]`** `{ project, detectedTags, localProfile, profileStatus: "none"|"invalid"|"not-found"|"ok", hubProfile, matches, recommendedSetups }` döner; `hubProfile` hub profilini ve eksik setup/skill/agent/MCP referanslarını içerir. Symlink veya düzenli olmayan `.wise/profile.json` dosyaları geçersiz sayılır ve hiç okunmaz.

## Proje profilleri (`profile`)

Profil'ler hub'da `profiles/<ad>.json` olarak saklanan yeniden kullanılabilir proje arketipleridir. Her profil tanımladığı proje etiketlerini ve o tür projelerin genellikle ihtiyaç duyduğu setup, skill, agent ve MCP sunucularını listeler.

```json
{
  "version": 1,
  "name": "dotnet-api",
  "description": "ASP.NET Core backend servisi",
  "tags": ["dotnet", "postgres"],
  "setups": ["dotnet-backend"],
  "skills": ["hangisee-api"],
  "agents": ["reviewer"],
  "mcp": ["pgbot"],
  "notes": "İsteğe bağlı not"
}
```

- `version` `1` olmalı; `name` dosya adıyla eşleşmeli; `description` boş olmamalı; `tags` `scan` etiket sözlüğünden (`node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql`) alınan boş olmayan bir dizi olmalı. `setups`, `skills`, `agents`, `mcp` isteğe bağlı geçerli ad dizileridir (tekilleştirilir ve sıralanır); `notes` isteğe bağlıdır. Bilinmeyen alanlar reddedilir. Gizli, symlink/junction veya düzenli dosya olmayan `profiles/*.json` dosyaları atlanır ve hiç okunmaz.

```bash
wisehub profile list [--json]
wisehub profile show <ad> [--json]
wisehub profile match [dizin] [--json]
wisehub profile create <ad> [dizin] [--apply] [--json]
```

- **`profile list [--json]`** tüm profil dosyalarını (geçerli ve geçersiz) listeler: `{ profiles: [{ name, file, valid, profile, error }] }`.
- **`profile show <ad> [--json]`** normalize profili ve `missing` referans listelerini (`setups`, `skills`, `agents`, `mcp`) yazdırır: `{ profile, missing }`. Geçersiz profiller ile bilinmeyen/geçersiz adlar `1` ile çıkar.
- **`profile match [dizin] [--json]`** projenin teknoloji etiketlerini `scan` ile aynı detektörü kullanarak tespit eder ve en az bir etiketi paylaşan profilleri sıralar: `{ project, detectedTags, matches: [{ name, score, exact, matchedTags, missingTags, description, setups, skills, agents, mcp }] }`; skora göre azalan, tam eşleşmeler önce, sonra ad. Salt-okunur ve çevrimdışı.
- **`profile create <ad> [dizin] [--apply] [--json]`** projenin algılanan etiketleri ve önerilen setup'larıyla bir profil yakalar. Varsayılan **önizlemedir** (hiçbir şey yazılmaz); `--apply` `profiles/<ad>.json` yazar ve farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/hub/profiles/<ad>.json` altına yedekler. Symlink hedefleri reddedilir; etiket algılanamayan proje `1` ile çıkar. JSON sonucu: `{ name, file, applied, backup, profile }`.

## Skill değerlendirmesi (`eval`)

```bash
wisehub eval [skill...] [--min-score <n>] [--json]
wisehub eval --model <ad[,ad...]> [--scenarios] [--json]
```

`eval` hub skill'lerini deterministik ve çevrimdışı bir rubrikle puanlar (LLM yok, ağ yok, salt-okunur). Her skill beş boyutta 0–100 skor ve A–F notu alır:

| Boyut | Puan | Kontroller |
|---|---|---|
| Metadata | 25 | `name` + `description` frontmatter (10), ad klasörle eşleşir (5), açıklama uzunluğu 40–1024 (5), geçerli klasör adı biçimi (5) |
| Yapı | 25 | gövde ≥ 100 karakter (5), başlık (5), liste (5), fenced kod bloğu (5), gövde boyutu 300–30000 (5) |
| Dokümantasyon | 20 | ≥ 2 başlık (5), example/usage ifadesi (5), satır içi kod veya bağlantı (5), TODO/FIXME/TBD yok (5) |
| Güvenlik | 20 | o skill'de `security scan` bulgusu yok: `high` (12), `medium` (6), `low` (2) |
| Netlik | 10 | 1000 karakterden uzun satır yok (5), gövde ≤ 15000 karakter (5) |

- Notlar: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, aksi halde F.
- `SKILL.md`'si eksik/symlink'li veya okunamayan skill'ler `error: "missing-skill-md"` ile 0 alır; 1 MB üzeri `SKILL.md` dosyaları da aynı şekilde atlanır.
- JSON sözleşmesi: `{ skills: [{ name, score, grade, dimensions: { metadata, structure, documentation, safety, clarity }, checks: [{ id, passed, points }], error }], summary: { count, average, grades: { A, B, C, D, F } }, minScore }`. Konumsal skill adları sonuçları filtreler; bilinmeyen veya geçersiz adlar `1` ile çıkar.
- `--min-score <n>` 0–100 arası tam sayı kabul eder; seçilen herhangi bir skill bu değerin altındaysa `eval` `1` ile çıkar (CI kapısı olarak kullanışlıdır). Geçersiz değerler `1` ile çıkar.
- **İsteğe bağlı model incelemesi (`--model <ad>`):** SKILL.md metnini `WISE_SKILL_HUB_EVAL_ENDPOINT` ortam değişkenindeki OpenAI uyumlu chat completions endpoint'ine gönderir (isteğe bağlı `WISE_SKILL_HUB_EVAL_API_KEY` Bearer olarak gider ve asla yazdırılmaz), `modelReview: { model, ok, score, summary }` ekler (hatalar: `{ model, ok: false, error }`; `http-401`, `invalid-response`, `network-error`, `timeout` gibi kodlar) ve herhangi bir model incelemesi başarısızsa veya endpoint yoksa `1` ile çıkar. Statik rubrik değişmez; `--model` olmadan ağ kullanılmaz.
- **Davranışsal senaryolar (`--model <ad> --scenarios`):** skill `skills/<ad>/scenarios.json` tanımlayabilir:
  ```json
  {
    "version": 1,
    "scenarios": [
      { "name": "run-tests", "prompt": "How do I run tests?", "expect": ["wisehub eval"], "forbid": ["rm -rf"] }
    ]
  }
  ```
  `name` (tekil, en fazla 80), `prompt` (en fazla 4000 karakter), isteğe bağlı `expect`/`forbid` string listeleri (en az biri dolu; substring kontrolü, varsayılan büyük/küçük harf duyarsız, isteğe bağlı `caseSensitive: true`) doğrulanır; dosyalar yalnız düzenli, symlink olmayan, ≤ 256 KB ise okunur. Her senaryo model için SKILL.md bağlamıyla gönderilir; `expect` dizelerinin tümü yanıtta bulunmalı, `forbid` dizelerinin hiçbiri bulunmamalıdır. Tek modelde skill sonucu: `modelScenarios: { model, ok, skipped, error, detail?, total, passed, failed, errors, averageScore, scenarios: [{ name, ok, passed, missingExpect, foundForbid, response?, error? }] }`; `scenarios.json` olmayan skill'ler `skipped: true` (ok) olur, bozuk dosyalar `error: "invalid-scenarios"` ile başarısız olur. Atlanmayan herhangi bir başarısız/hatalı senaryo çıkış `1` yapar. `--scenarios` `--model` olmadan çıkış `1` olur.
- **Çoklu model karşılaştırması (`--model m1,m2`):** her model için inceleme ve (`--scenarios` ile) senaryo değerlendirmesi çalıştırır. Skill başına tek modelde `modelReview` korunur; birden fazla modelde girdi sırasıyla `modelReviews: [...]` ve `modelScenarios: [...]` dizileri olur. Üst düzey `modelComparison: { models: [{ model, review: { checked, ok, failed, averageScore }, scenarios: { enabled, total, passed, failed, errors, skippedSkills, averageScore }, combinedScore }], bestModel }` mevcut ortalama/inceleme puanlarının ortalamasıyla (`combinedScore`) sıralar. Tüm model çağrıları sıralıdır; API anahtarları/endpoint query'leri asla yazdırılmaz. Senaryo dosyaları değerlendirme fikstürüdür: `security scan` `scenarios.json` dosyasını atlar ve `doctor` onu kullanılmayan dosya olarak raporlamaz.

## Registry (`registry`)

```bash
wisehub registry index [--json]
wisehub registry serve [--port <port>] [--bind <adres>] [--trusted-proxy] [--trusted-proxies <cidrler>] [--roles-file <dosya>] [--jwks-file <dosya>] [--jwt-issuer <iss>] [--jwt-audience <aud>] [--rate-limit <n>]
wisehub registry audit [--limit <n>] [--json]
wisehub registry gate [--min-score <n>] [--strict] [--json]
wisehub registry submit <dosya> [--type setup|profile] [--note <metin>] [--by <ad>] [--apply] [--json]
wisehub registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]
wisehub registry queue show <id> [--json]
wisehub registry queue approve <id> [--by <ad>] [--reason <metin>] [--apply] [--json]
wisehub registry queue reject <id> --reason <gerekçe> [--by <ad>] [--apply] [--json]
wisehub registry history <öğe> [--limit <n>] [--json]
wisehub registry keygen [--json]
wisehub registry sign [--apply] [--json]
wisehub registry trust-key <dosya> [--apply] [--json]
wisehub registry verify-signature [--key <dosya>] [--json]
wisehub registry stats [--json]
```

Registry, hub kataloğunu makine-okunur bir ansiklopedi belgesi ve salt-okunur yerel portal/API olarak sunar. Gerçek kaynak hub Git deposudur; `catalog.json` editoryal metadata ve güven sinyalleri ekler, yayınlama ve onay Git tabanlı (hub deposuna push veya PR) ya da opsiyonel yerel JSON onay kuyruğuyla yapılır. Sunucu yalnız `127.0.0.1`'e bağlanır.

### Katalog metadata (`catalog.json`)

İsteğe bağlı metadata hub kökünde yaşar (`<hubRoot>/catalog.json`, snapshot kapsamındadır). Katı doğrulanır ve yalnız düzenli, symlink olmayan, ≤ 256 KB dosya ise okunur; symlink/büyük/geçersiz/secret içeren dosyalar genel durum/hata koduyla yok sayılır (içerik yansıtılmaz); bu durumda her öğe dosya düzeltilene kadar `unknown` görüntü durumunu gösterir (`search?status=unknown` ve dashboard filtresi kabul eder) — `approved`'a düşmez.

```json
{
  "version": 1,
  "items": {
    "skills/alpha": {
      "owner": "Platform Ekibi",
      "team": "Core",
      "collection": "BMAD Method",
      "source": "https://github.com/bmad-code-org/BMAD-METHOD",
      "sourceVersion": "7.2.1",
      "status": "approved",
      "tags": ["docs"],
      "notes": "Sürüm kontrol listeleri için kullanın.",
      "changelog": "v1.2 örnekleri iyileştirildi.",
      "replacement": "skills/beta",
      "reviewedBy": "Ali",
      "acceptedFindings": ["security.remote-code-exec"],
      "updatedAt": "2026-12-22"
    }
  }
}
```

- Anahtarlar `<tür>/<ad>` biçimindedir; `tür` `skills`, `agents`, `mcp`, `setups`, `profiles` içinden olmalı ve ad geçerli bir hub adı olmalıdır. Bilinmeyen alanlar, kontrol karakterleri, aşırı uzun değerler, 20'den fazla etiket veya sabit kodlanmış secret desenleri tüm dosyayı reddeder (`invalid-schema`, `invalid-version`, `invalid-items`, `invalid-key`, `invalid-entry`, `unknown-field`, `invalid-field`, `secret-detected`, `invalid-json`, `too-large`, `unsafe-file`).
- Durumlar `approved` (metadata yoksa veya durum belirtilmezse varsayılan), `draft`, `deprecated` ve `quarantined`'dir; `unknown`, `catalog.json` geçersiz veya güvensizken kullanılan yalnız-görüntü durumudur. Hub'da bulunmayan öğeler için metadata girdileri `orphans` olarak raporlanır ve yok sayılır.
- **Kabul edilmiş bulgular:** `acceptedFindings`, bakım ekibinin inceleyip bu öğe için kabul ettiği bulgu kodlarının isteğe bağlı listesidir (en fazla 20; her biri wisehub'ın kendi `security.*` kodlarından; yinelenenler atılır, sıralı döner) — tarayıcı bunları saymak yerine `accepted` altında listeler. `wisehub security accept` yazar.
- Gruplama alanları: `collection` (≤120 karakter) grubu adlandırır, `source` (≤300 karakter) depo/kaynak URL'sini veya tanımlayıcısını kaydeder, isteğe bağlı `sourceVersion` (≤60 karakter) kurulu upstream sürümünü kaydeder. Her tür bölümündeki öğeler `collection` ile, o yoksa `source` ile gruplanır; ikisi de olmayanlar yalnız bölümde gruplanmış öğe varsa `Ungrouped` altında gösterilir. Dashboard grup başlıkları ve kartlar `http(s)` kaynaklarını tıklanabilir bağlantı olarak (`target="_blank" rel="noreferrer"`) gösterir; URL olmayan kaynak değerleri yalnız kaçışlanmış metin olarak yazılır.
- **Koleksiyon upstream kontrolü:** `source` alanı GitHub deposuna çözümlenen `catalog.json` girdileri depo başına gruplanır; yerel sürüm önce `sourceVersion`'dan, yoksa `skills/<ad>/` altındaki düzenli `SKILL.md` frontmatter sürümünden (`version`/`metadata.version`; ardından `bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`; symlink'ler okunmaz, ≤256 KB; iki taraf da çözülüyorsa semver karşılaştırması) algılanır. Her kaynak ayrıca `skillsBehind: { count, names }` ve skill başına `skillStatuses` taşır. `check [--json]`, `outdated --upstream` ve dashboard'un otomatik çağırdığı `GET /api/v1/updates` public GitHub Atom feed'lerini okur (`releases.atom`, yoksa `tags.atom`; GitHub API hız sınırı veya token gerekmez) ve `outdated`/`current`/`unknown`/`no-release`/`error` durumlarını güvenli hata kodlarıyla döndürür; yerel sürüm yoksa yalnız latest bilgisi gösterilir, kesin olmayan karşılaştırma `unknown` kalır. Dashboard grup başlıkları `Check updates`/`Recheck` butonu ve `update available: 7.2.1 -> v7.3.0` gibi durum rozeti gösterir; sağlık satırında `Collection updates: 1 available` yer alır.
- **Güven rozetleri (canlı hesaplanır, salt-okunur):** öğe başına `doctor` bulguları (hata/uyarı/bilgi), `security scan` bulguları (yüksek/orta/düşük), statik `eval` puanı/notu (skill'ler), `deps check` hata/uyarıları (skill'ler) ve `hub.lock.json` durumu (skill'ler için `locked`, `changed`, `unlocked`, `missing`, `invalid`); hub geneli `catalog.health` doctor puanı/notu, güvenlik sayıları, eval ortalaması, deps durumu ve lock varlığı/sapmasını özetler. Rozetler yalnız sayı/puan içerir; ayrıntılı açıklamalar eklemeli öğe `details` nesnesinde yer alır (`doctor`/`security`/`deps` için `severity`, `code`, sanitize edilmiş `message`, göreli dosya/satır; `eval` boyutları + `failedChecks`; `lock` durumu). Detay mesajları kontrol karakterlerinden arındırılır, uzunluk sınırlanır ve sabit kodlanmış secret desenleri `[redacted]` ile değiştirilir; env/header değerleri asla yer almaz. Dashboard'daki kart rozetleri ve hub geneli sağlık rozetleri tıklanabilir butonlardır; erişilebilir detay diyaloğunda düz Türkçe/İngilizce açıklamalar, önem derecesine göre gruplu sorun listeleri (doctor `infos` katlanabilir) ve lock rehberi gösterilir; kart kaynak chip'lerinde yalnız tıklanabilir depo link metni bulunur. `catalog.json`'da kabul edilmiş bulgular sayılmaz: öğenin güvenlik rozeti `accepted` sayısı kazanır, `details.security` bunları `accepted: true` ile listeler; hub genelinde `catalog.health.security.accepted` olarak görünür.

### Komutlar ve API

- **`registry index [--json]`** özet (veya `--json` ile tam registry belgesi) yazdırır: `{ schemaVersion: 1, generatedAt, generator: { name, version }, counts: { skills, agents, mcp, setups, profiles }, items: { skills, agents, mcp, setups, profiles }, catalog: { metadata: { file, status, error, count, applied, orphans }, statusCounts, health, items: { "<tür>/<ad>": { metadata, badges, details } } } }`. `items` özgün secret-güvenli şeklini korur (MCP girdileri env/header değeri içermez); `catalog` alanı şema v1 içinde eklemelidir. İnsan çıktısı katalog metadata durumu ve sağlık özeti satırları ekler. Geçersiz metadata komutu başarısız yapmaz; raporlanır ve varsayılanlar kullanılır.
- **`registry serve [--port <port>]`** şunları sunar:
  - `GET /` — statik katalog portalı (`site` ile aynı HTML);
  - `GET /api/v1/health` — `{ ok: true, name: "wisehub", version }`;
  - `GET /api/v1/catalog` — registry belgesi (her istekte yeniden üretilir, hub değişiklikleri anında yansır);
  - `GET /api/v1/search?q=&type=&tag=&owner=&team=&collection=&source=&status=` — filtrelenmiş katalog araması (`type` tekil veya çoğul kabul eder, `owner`/`team`/`collection`/`source` büyük/küçük harf duyarsız eşleşir, `tag` öğe etiketleri + metadata etiketleriyle eşleşir, `q` boşlukla ayrılmış terimler ad/açıklama/etiket/metadata üzerinde AND'lenir; geçersiz filtreler `400 { error: "invalid-query", detail: "<alan>" }` döner). Sonuç: `{ query, filters, total, items: [{ type, name, item, metadata, badges }] }`;
  - `GET /api/v1/items/<tür>/<ad>` — tek öğe (`skills`, `agents`, `mcp`, `setups` veya `profiles`) + `metadata` + `badges` + `details`, ya da `404 { error: "not-found" }`;
  - `GET /api/v1/issues` — salt-okunur detay paketi: `{ generatedAt, health, items: { "<tür>/<ad>": { type, name, doctor: [...], security: [...], deps: [...], eval: {...}, lock: {...} } } }`; sorun mesajları sanitize/redakte edilir;
  - `GET /api/v1/updates` — ağ kontrolü: katalogdaki GitHub koleksiyon kaynaklarının son release/tag'ini yerel sürümle karşılaştırır; `{ generatedAt, sources: [{ name, collection, source, repo, itemCount, localVersion, localVersionSource, latestTag, latestVersion, releaseName, publishedAt, releaseKind, status, outdated, error }], summary: { sourcesChecked, sourcesOutdated, sourceErrors, localVersionUnknown, noRelease }, outdated }`. Katalogda GitHub kaynağı yoksa ağa çıkmaz; `GET /dashboard` çevrimdışı yüklenir ve tarayıcı JS'i Collection updates rozetini ve grup başlığı durumlarını doldurmak için bu uç noktayı otomatik (ve Recheck'te) çağırır;
  - `GET /api/v1/audit?limit=<n>` — son yerel yayın denetim girdileri (`limit` 1-200, varsayılan 50): `{ entries, total, limit }`;
  - `GET /dashboard` — tam ekran duyarlı kontrol paneli HTML dashboard: bölüm sayıları ve hızlı bağlantılar içeren yapışkan gezinme kenar çubuğu, arama içeren yapışkan üst bar, katalog istatistik kartları, güven/sağlık özeti, katalog GitHub kaynakları varsa otomatik `Collection updates` sağlık rozeti ve koleksiyon başına `Check updates`/`Recheck` durum rozetleri (açılışta tarayıcı `/api/v1/updates` çağrısı), durum/owner/not/replacement/collection/source metadata'sı, tıklanınca erişilebilir detay diyaloğu açan doctor/security/eval/deps/lock rozetleri (düz Türkçe/İngilizce açıklamalar, önem derecesine göre gruplu sorun listeleri, eval boyutları/başarısız kontroller, lock rehberi), her tür bölümünde `collection` (yoksa `source`) bazlı gruplama ve tıklanabilir kaynak depo bağlantıları (kart kaynak chip'lerinde yalnız link metni), tür/durum/etiket/owner/team/collection/source filtreleri + arama, kaydırmada etkin bölüm vurgusu, harness başına skill/agent/MCP sunucu adlarını gösteren secret içermeyen "This machine" bölümü, yazma durumu (token asla gösterilmez) ve API kısayolları. Tüm metadata metni HTML-kaçışlıdır;
  - `GET /machines` — salt-okunur makineler sayfası (`lang` ayarına göre EN/TR): `machines/*.json` kayıtlı makine durumlarını listeler (ad, slug, platform, kayıt tarihi, wisehub sürümü, sayımlar; bu makine işaretli) ve `?a=this|<slug>&b=<slug>` ile seçilen iki tarafı karşılaştırır (düz GET formu, istemci JS yok). Varsayılan: bu makine (canlı) ile en son kayıtlı diğer makine; iki kayıtlı makine de karşılaştırılabilir (`?a=windows-1&b=mac`). Eksik / yalnız orada olan / farklı sürümlü skill'ler, agent'lar, MCP sunucuları ve setup'lar, harness farkları, işletim sistemi notları, hariç tutulan skill'ler, güvenlik bulguları ve yalnız A bu canlı makine iken eksik yerel env adlarını (değer yok) gösterir. "Bu makine (canlı)" yalnız hub skills dizini varsa sunulur; kayıtlı durumlar `machine compare` ile aynı kaynaktan (varsa `machine.repo` yönetilen klonu, ağ yok) okunur. Sayfa lokal ve şirket portalında aynıdır; bilinmeyen veya bozuk hedefler not gösterir, geçersiz durum dosyaları uyarıyla atlanır ve tüm dinamik metin HTML-kaçışlıdır;
  - okuma yolları için yalnız `GET`/`HEAD` izinlidir (aksi halde `Allow: GET, HEAD` ile `405`). Yanıtlar `Cache-Control: no-store` ve `X-Content-Type-Options: nosniff` kullanır.
- **Token'lı yayınlama (isteğe bağlı):** sunucu ortamında `WISE_SKILL_HUB_REGISTRY_TOKEN` tanımlıysa `POST /api/v1/publish/setup` ve `POST /api/v1/publish/profile` `Authorization: Bearer <token>` ile JSON gövde kabul eder: `201` oluşturuldu (farklı mevcut dosya `~/wise-skill-hub-backup-<tarih>/hub/<tür>/` altına yedeklenir), `200` değişmedi, `401` yetkisiz, `403` yazma kapalı (token tanımlı değil), `400` geçersiz JSON, `413` 64 KB üzeri gövde, `422` geçersiz setup/profil veya statik güvenlik taraması yüksek/orta desen bulursa `422 { error: "security-blocked", findings: [{ severity, code, field }] }` (düşük bulgulara izin verilir; eşleşen değerler asla yazdırılmaz), `409` güvensiz symlink/düzenli olmayan hedef yol. Token yoksa sunucu tamamen salt-okunurdur; yayınlama yerel hub'a yazılır ve onay izi Git/GitHub PR'larında kalır.
- **Yerel denetim günlüğü:** yayınlama açıksa yayın denemeleri ve sonuçları (`created`, `unchanged`, `unauthorized`, `invalid-json`, `payload-too-large`, `invalid`, `security-blocked`, `unsafe-target`, `write-failed`) ve uygulanan kuyruk işlemleri (event `queue`, sonuçlar `submitted`, `approved`, `rejected`, `id` ile) `~/.wise-skill-hub/registry-audit.jsonl` dosyasına tek JSON satırı ekler (`ts`, `event`, tür, geçerli güvenli `name`/`file`, `status`, `outcome`, kuyruk girdilerinde `id`, isteğe bağlı `backup` boolean). Token'lar, Authorization başlıkları, istek gövdeleri, not/gerekçeler, IP'ler ve ham geçersiz girdiler asla yazılmaz; her satır sha256 hash zinciri taşır (`prev`/`hash`), dosya 512 KB'ta döner (`registry-audit.1.jsonl` … `.3.jsonl`; hiçbir satır sessizce düşmez), desteklenen platformlarda `0600` moduyla yazılır, hedef/dizin symlink veya düzenli değilse atlanır. Düz salt-okunur GET istekleri hiçbir şey yazmaz. `registry audit [--limit <n>] [--verify] [--json]` günlüğü yazdırır (JSON `file`, `size`, `maxBytes`, `rotated`, `capped` ekler); `--verify` hash zincirini kontrol eder ve ilk kırık halkada çıkış 1 verir; geçersiz limit çıkış 1 verir.

### Git PR + CI kapısı (birincil katkı akışı)

1. Katkıcı hub deposundan branch açar, `skills/`, `agents/`, `mcp/`, `hooks/`, `setups/`, `profiles/` veya `catalog.json` içeriğini ekler/günceller, skill değiştiyse `wisehub lock --apply` çalıştırıp `hub.lock.json`'u commit'ler ve pull request açar.
2. CI `wisehub registry gate --strict --min-score 60 --json` çalıştırır (örnek workflow `docs/templates/hub-pr-ci.yml`; `.github/workflows/` altına kopyalanır). `registry gate` salt-okunur/çevrimdışıdır ve herhangi bir hatada çıkış 1 döner; JSON sonucu: `{ ok, strict, minScore, checks: { catalog: { ok, status, error, count, orphans }, doctor: { ok, score, grade, errors, warnings, infos }, security: { ok, high, medium, low, filesScanned }, eval: { ok, minScore, average, count, below: [{ name, score, grade }] }, deps: { ok, errors, warnings }, lock: { ok, present, valid, outdated, error, added, removed, changed }, hooks: { ok, relative } } }, failures }` (doctor bulguları yalnız hub içeriğidir; makine uyumu kapıda değerlendirilmez). Hata kodları: `catalog-invalid|unsafe|orphans`, `doctor-errors|warnings`, `security-high|medium`, `eval-below-min-score`, `deps-errors|warnings`, `lock-missing|invalid|outdated`, `hooks-relative-command` (göreli komutlu hook tanımları). `--strict` ayrıca doctor/deps uyarılarında, güvenlik orta bulgularında ve katalog öksüzlerinde başarısız olur; lock mevcut, geçerli ve güncel olmalıdır.
3. `CODEOWNERS`/ekip reviewer'ları onaylar (örnek `docs/templates/CODEOWNERS.example`); branch protection incelemeyi zorunlu kılar. `main`'e merge sonrası katkıcılar `wisehub hub pull` (veya Git repo pull) ve senkron çalıştırır. Denetim izi Git/PR geçmişidir.

### Opsiyonel yerel onay kuyruğu

PR araçları olmayan iç/yerelek akışlar için setup/profil gönderimleri küçük bir JSON kuyruğunda (`~/.wise-skill-hub/registry-queue.json`, DB yok, hesap yok) bekletilebilir. Tüm mutasyonlar **varsayılan olarak önizlemedir** ve yalnız `--apply` ile yazılır:

- `registry submit <dosya> [--type setup|profile] [--note <metin>] [--by <ad>] [--apply] [--json]` yalnız düzenli, symlink olmayan ≤ 64 KB JSON dosyası okur; tür çıkarılır (`version` alanı → profile, aksi halde setup) veya `--type` ile zorlanır; payload şemayla doğrulanır, ardından statik güvenlik desenleriyle taranır (yalnız `description`/`tags`/adlar/notlar vb. alanlar; bulgular yalnız `severity/code/field` içerir — eşleşen değerler asla yazdırılmaz). Yüksek veya orta bulgular gönderimi engeller; düşük bulgular raporlanır. `--note` en fazla 500, `--by` en fazla 80 karakter; tek satırlık, kontrol karakteri içermez ve sabit kodlanmış secret desenlerini reddeder; ikisi de denetim günlüğüne yazılmaz.
- `registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]` (limit 1-500, varsayılan 100) özetleri en yeniden eskiye payload'sız listeler: `{ total, limit, status, submissions: [{ id, createdAt, status, type, name, file, note, submittedBy, reviewedAt, reviewedBy, reason, appliedAt, applyAction }] }`.
- `registry queue show <id> [--json]` bir gönderimi payload'ıyla yazdırır (`{ submission }`).
- `registry queue approve <id> [--by <ad>] [--reason <metin>] [--apply] [--json]` saklanan payload'ı yeniden doğrular ve güvenlik taramasını tekrar çalıştırır (yüksek/orta engeller), symlink/düzenli olmayan hedefleri reddeder, `fileAction` (`created|updated|unchanged`) önizler ve `--apply` ile normalize edilmiş JSON'u `setups/<ad>.json` veya `profiles/<ad>.json` hedefine yazar (farklı mevcut dosya `~/wise-skill-hub-backup-<tarih>/hub/<tür>/` altına yedeklenir), gönderimi `approved` yapar (`reviewedAt`, `reviewedBy`, isteğe bağlı `reason`, `appliedAt`, `applyAction`), önceki kuyruk dosyasını `~/wise-skill-hub-backup-<tarih>/registry/registry-queue.json` altına yedekler ve `queue/approved` denetim satırı ekler. Sonuç (onay apply): `{ ok: true, applied: true, action: "approve", id, status: "approved", type, name, file, fileAction, security, backup, reviewedBy, decidedAt, submission }`.
- `registry queue reject <id> --reason <gerekçe> [--by <ad>] [--apply] [--json]` boş olmayan tek satırlık gerekçe ister (en fazla 500, secret yok); önizleme hiçbir şey yazmaz; `--apply` yalnız kuyruk kaydını günceller (`status: "rejected"`, `reviewedAt`, `reviewedBy`, `reason`) ve `queue/rejected` denetim satırı ekler — hub içeriği yazılmaz.
- `registry queue prune [--status approved|rejected] [--older-than <gün>] [--apply] [--json]` N günden eski karara bağlanmış gönderimleri kaldırır (varsayılan 30); varsayılan önizleme; `--apply` atomik kaydeder, ezmeyen yedek, günlük kaydı ve `pruned` audit satırı yazar.
- Kuyruk güvenliği: kimlikler `sub-YYYYMMDD-HHMMSS-<8 hex>` biçimindedir ve doğrulanır; kuyruk dosyası (≤ 1 MB; 500 kayıtlık sınıra yalnız `pending` gönderimler sayılır, karara bağlanan gönderimlerin payload'ı soyulur — `payload: null`, `payloadStripped: true`) ve hub hedefleri symlink veya düzenli değilse reddedilir; kuyruk yazımları iyimser eşzamanlılıkla atomiktir (`queue-changed`, HTTP 409) ve ezmeyen yedek alır (`registry-queue.1.json`, …); önizlemeler ve salt-okunur komutlar kuyruk/audit/hub dosyası yazmaz; kuyruk onayı Git/CI inceleme ayrılığı sağlamaz (bunun için Git PR kullanılır) ve CLI kimliği `--by` ile beyan edilirken trusted-proxy API kimliği doğrulanmış proxy/JWT'den gelir.

### İntranet SSO, roller, JWKS ve hız sınırları (trusted-proxy modu)

Varsayılan `registry serve` yalnız loopback, salt-okunur ve kimlik doğrulamasızdır. Kurumsal bir ters proxy (oauth2-proxy, Authentik, Keycloak, Entra app proxy vb.) arkasında barındırmak için proxy giriş/TLS'i yapar, registry iletilen kimlik/grupları rollere eşler — uygulama hesabı, parola, oturum veya veritabanı yoktur:

```bash
wisehub registry serve --port 4180 --bind 127.0.0.1 \
  --trusted-proxy --trusted-proxies 127.0.0.0/8,::1/128 \
  --roles-file registry-roles.json --rate-limit 120
```

- **Güven sınırı:** kimlik başlıkları (`X-Forwarded-User` / `X-Auth-Request-User`, gruplar `X-Forwarded-Groups` / `X-Auth-Request-Groups`) **yalnızca** TCP eş adresi `--trusted-proxies` CIDR listesiyle eşleşen isteklerde okunur (varsayılan `127.0.0.0/8,::1/128`; IPv4, IPv6, CIDR ve IPv4-mapped IPv6 desteklenir). Diğer adreslerden gelen istekler başlık gönderse bile kimliksiz sayılır. `GET /api/v1/health` dışındaki tüm yollar kimlik doğrulama ister; paylaşılan yayın token'ı proxy modunda devre dışıdır. `--bind` varsayılanı `127.0.0.1`'dir; `--trusted-proxy` olmadan loopback dışına bağlanmak uyarı basar. İstemcilerin gönderdiği forwarding başlıklarını silmesi/ezmesi ve TLS için ters proxy sorumludur.
- **Rol eşlemesi (`--roles-file <dosya>`, şablon `docs/templates/registry-roles.json`):** `{ version: 1, defaultRole: "reader", users: { "<kullanıcı>": rol }, groups: { "<grup>": rol } }`; dosya düzenli, symlink olmayan, ≤ 64 KB, harita başına ≤ 500 kayıt olmalı ve default rol geçerli olmalıdır. Roller hiyerarşiktir: `reader < publisher < reviewer < admin` (eşleşen kullanıcı girdisi ve tüm eşleşen grup girdileri en yüksek rolü verir). Yetenekler:
  - `reader`: katalog, arama, öğeler, `/`, `/dashboard`, `/machines`;
  - `publisher`: + `POST /api/v1/publish/setup|profile`, `POST /api/v1/queue/submit`;
  - `reviewer`: + `GET /api/v1/queue`, `GET /api/v1/queue/<id>`, `POST /api/v1/queue/approve/<id>`, `POST /api/v1/queue/reject/<id>`, `GET /api/v1/audit`;
  - `admin`: tüm mevcut yetenekler.
  Eksik/geçersiz rol dosyası, `--trusted-proxies` veya `--jwks-file`, `--jwks-file` olmadan `--jwt-issuer`/`--jwt-audience`, `--trusted-proxy` olmadan auth bayrakları ya da geçersiz `--rate-limit` başlatmayı yerelleştirilmiş mesajla exit 1 ile durdurur.
- **Yetkilendirilmiş HTTP kuyruk API'si (yalnız proxy modu):** `POST /api/v1/queue/submit` (publisher+) `{ type?: "setup"|"profile", note?: string, payload: object }` kabul eder; şema doğrulama, statik güvenlik taraması (yüksek/orta engeller, değerler yansıtılmaz), güvenli hedef kontrolleri ve kuyruk kaydı CLI ile paylaşılır, `submittedBy` doğrulanmış kimlikten alınır ve başarı `201` ile `registry submit --apply --json` ile aynı sonuç şeklini döner. `GET /api/v1/queue?status=&limit=` (reviewer+) `{ total, limit, status, submissions }` özetlerini, `GET /api/v1/queue/<id>` payload dahil kaydı döner. `POST /api/v1/queue/approve/<id>` ve `POST /api/v1/queue/reject/<id>` (reviewer+) `{ apply?: boolean, reason?: string }` kabul eder; varsayılan **önizlemedir**, `apply: true` CLI ile aynı güvenli yazım/kuyruk güncelleme/audit işlemini yapar, kimlik `reviewedBy` olarak kaydedilir, reject `reason` ister. Hatalar güvenli kodlarla JSON döner: `400 invalid-id`/`invalid-json`, `401`, `403 { error: "forbidden", role }`, `404`, `409 already-decided|unsafe-target|queue-full`, `422 invalid|invalid-reason|security-blocked` (yalnız `findings` severity/code/field), `500 queue-invalid|queue-unsafe|save-failed|write-failed`. Proxy modu dışında kuyruk HTTP yolları `403 { error: "auth-disabled" }` döner.
- **Opsiyonel JWKS/JWT modu (`--jwks-file <dosya> [--jwt-issuer <iss>] [--jwt-audience <aud>]`):** tanımlıysa kimlik yalnız güvenilen proxy'lerden gelen `Authorization: Bearer <JWT>` üzerinden gelir (başlıklar kimlik için güvenilmez). JWKS dosyası yerel JSON `{ keys: [...] }` (düzenli symlink olmayan ≤ 64 KB, 1-50 anahtar; yalnız RSA/EC/OKP açık anahtarlar — herhangi bir özel JWK alanı dosyayı reddeder). Desteklenen algoritmalar: `RS256/384/512`, `ES256/384/512`, `EdDSA`; `none`/HMAC/bilinmeyen algoritmalar reddedilir. JWT eşleşen anahtarla imzalı olmalı (`kid`; yoksa tek anahtar), gelecekte sayısal `exp` içermeli ve varsa `nbf` sağlamalı; `--jwt-issuer`/`--jwt-audience` verilirse `iss`/`aud` zorlanır (önerilir). Kullanıcı `email` → `preferred_username` → `sub` sırasıyla, gruplar `groups` claim'inden (dizi veya virgül/boşluklu metin) alınır. Hatalar `401` güvenli kodlarla döner (`unauthenticated`, `invalid-jwt`, `jwt-expired`, `jwt-not-yet-valid`, `jwt-issuer`, `jwt-audience`, `jwt-key-missing`). Token/başlıklar asla loglanmaz.
- **Hız sınırı (`--rate-limit <n>`):** isteğe bağlı 0-100000 istek/dakika, sabit 60 saniyelik pencere; proxy modunda doğrulanmış kullanıcı, yerel/token modunda uzak IP anahtarı; aşımda `Retry-After` saniyesiyle `429 { error: "rate-limited" }`. `GET /api/v1/health` muaftır. Durum sunucu süreci belleğindedir (kalıcı değil, yeniden başlatmada sıfırlanır).
- **Sertleştirme (1.20.0):** trusted-proxy modu, header/JWT doğrulamasından ÖNCE IP başına `max(5 × --rate-limit, 300)` istek/dk (0 = kapalı) ön-kimlik doğrulama hız sınırı uygular; `--audit-actor` (`--trusted-proxy` ile) publish/kuyruk audit satırlarına doğrulanmış kullanıcıyı yazar (varsayılan kapalı); loopback bind'ler loopback olmayan `Host` başlıklarını (`403 invalid-host`, DNS rebinding koruması) `--allowed-hosts <a,b>` ile listelenmedikçe reddeder; HTML yanıtları CSP / `X-Frame-Options: DENY` / `Referrer-Policy` taşır; 405 yanıtları `nosniff`/`no-store` taşır; `GET /api/v1/health` `schemaVersion`, `auth`, kuyruk derinliği/durumu, katalog metadata durumu, imza durumu ve `time` raporlar; registry belgeleri ve güncelleme kontrolleri süreç başına hatırlanır (2 s / 60 s, uçuşta tekilleştirme) ve `GET /api/v1/updates` `cached: true|false` taşır; HTTP 422 `invalid` yanıtları kararlı bir `code` içerir (`invalid-name`, `invalid-tags`, `payload-required`, …).
- Dağıtım taslağı: ters proxy TLS'i sonlandırır, kullanıcıyı şirket IdP'siyle doğrular, `X-Forwarded-User`/`X-Forwarded-Groups` başlıklarını ezer (veya imzalı bearer JWT iletir) ve `registry serve --bind 127.0.0.1 --trusted-proxy ...` sunucusuna proxy yapar; `registry serve` loopback'te veya yalnız proxy'nin erişebildiği iç arayüzde kalır.

### Sürüm geçmişi, imza ve yerel istatistikler

- **Sürüm geçmişi (`registry history <öğe> [--limit <n>] [--json]`)** salt-okunur/çevrimdışıdır; `<tür>/<ad>` (tekil takma adlar kabul edilir) veya belirsiz olmayan çıplak ad kabul eder; belirsiz çıplak ad, geçersiz başvuru ve bilinmeyen öğe çıkış 1 verir. `--limit` 1-100 (varsayılan 20). Birleştirdiği kaynaklar:
  - öğe yolu için yerel Git log'u (`git log --name-status`; commit hash/kısa hash/tarih/yazar adı/konu/ref'ler/değişiklikler, rename eski yolları dahil); hatalar stderr yazdırmadan `git: { available: false, error: "git-failed" }` olur; commit'ler `breaking` ve nedenlerle işaretlenir: `commit-marker` (conventional `!:` veya `BREAKING`/`BREAKING CHANGE` konusu) ya da `item-deleted`;
  - öğeyi içeren yerel snapshot'lar (en yeni önce, en fazla 50 taranır; sonuç `snapshotsScanned` / `snapshotsTotal` / `snapshotsTruncated` raporlar): `{ id, createdAt, label, sha256, version }` (skill'lerde snapshot `SKILL.md`'sinden güvenle okunan `version`; symlink snapshot içeriği yok sayılır);
  - `hub.lock.json` girdisi/durumu (`lock: { present, valid, error, entry, state }`) ve güncel içerik hash'i/sürümü/metadata'sı (`current: { present, version, sha256, metadata, lockState }`);
  - sürüm zaman çizelgesi (`versions`: snapshot/lock/current kaynakları) ve uyarılar: `major-version-change` (semver major değişiminden `{ from, to }`), `item-deprecated` (`replacement`), `item-quarantined`. JSON sözleşmesi: `{ ok, type, name, item, limit, current, lock, snapshots, git, versions, warnings }`. Kırıcı değişiklik sezgiseldir, anlamsal diff değildir.
- **Ed25519 imza (`registry keygen`, `registry sign [--apply]`, `registry trust-key <dosya> [--apply]`, `registry verify-signature [--key <dosya>]`, `hub pull --verify-signature`)** Node'un yerleşik `crypto` modülünü kullanır (bağımlılık/ağ yok):
  - `keygen`, `~/.wise-skill-hub/keys/hub-signing.key` (PKCS#8 PEM, mod 0600, asla yazdırılmaz/loglanmaz) ve `.pub` (SPKI PEM) yazar, mevcut anahtarların üzerine yazmayı reddeder ve açık anahtarı (`id: "ed25519:<SPKI-DER sha256 ilk 16 hex>"`) `~/.wise-skill-hub/trusted-keys.json` dosyasına ekler.
  - `sign`, deterministik bir **katalog özeti** oluşturur: `{ version: 1, metadata: { present, sha256 }, items: { skills, agents, mcp, setups, profiles, hooks? } }` (`items.hooks = [{ name, sha256 }]` yalnız hub'da hook tanımı varsa eklenir; hook'suz hub'ların özeti bayt bayt aynı kalır ve mevcut imzalar geçerli olur; hook'lu hub'lar bir kez yeniden imzalanmalıdır — eski imzalar `summary-mismatch` ile başarısız olur; `registry sign` hook sayısını yazdırır); her öğe `{ name, sha256 }` (skill'ler lock ile aynı içerik parmak izini kullanır; diğerleri dosya baytlarını hash'ler; symlink öğe/dosyalar atlanır). `"catalog-summary"` ve `hub.lock.json` varsa `"hub.lock.json"` adlarını `wisehub-signature-v1\n<ad>\n<sha256>\n` üzerinden Ed25519 özel anahtarıyla imzalar. Varsayılan önizlemedir; `--apply` `<hubRoot>/hub.signatures.json` yazar (`{ version: 1, algorithm: "ed25519", keyId, publicKey, signatures: { "<ad>": { sha256, signature } }, signedAt }`) ve farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/hub/hub.signatures.json` altına yedekler. `hub.signatures.json` snapshot kapsamındadır.
  - Doğrulama **yalnız yerel güvenilen anahtarları** (`trusted-keys.json`) veya açık `--key <açık-anahtar-dosyası>` kullanır; envelope içindeki `publicKey` tek başına güvenilmez. `trust-key` varsayılan önizlemedir; `--apply` anahtarı güven deposunu yedekleyerek ekler (`~/wise-skill-hub-backup-<tarih>/registry/trusted-keys.json`). `verify-signature` envelope şemasını, güvenilen anahtar eşleşmesini, özet ve lock hash'lerini ve iki imzayı denetler: `{ ok, algorithm, keyId, trusted, checks: { catalogSummary: { ok, sha256, expectedSha256, signatureValid }, lock: { ok, present, sha256, expectedSha256, digestMatch, signatureValid } }, errors }`; güvenli kodlar (`signature-missing|unsafe|invalid`, `no-trusted-keys`, `trusted-keys-unsafe|invalid`, `key-missing|invalid`, `untrusted-key`, `summary-mismatch`, `lock-missing|invalid|unsafe|mismatch|signature-missing`, `signature-invalid`). Symlink/düzenli olmayan anahtar, güven, lock ve imza dosyaları reddedilir.
  - `hub pull --verify-signature [--key <dosya>]` `git pull --ff-only` sonrası doğrular ve başarısızlıkta **senkron yapmadan** 1 döner; başarıda doğrulanan `keyId` yazılır ve senkron devam eder (`--no-sync` ile atlanır). Anahtar rotasyonu/iptali manueldir (güven deposuna ekle/çıkar).
- **Opt-in yerel istatistikler (`registry stats [--json]`)** varsayılan kapalıdır. Yalnız yerel kullanıcı config'inde `"stats": true` veya `WISE_SKILL_HUB_STATS=1` ile açılır (`hub.json` içindeki `stats` alanı yok sayılır). Append-only `~/.wise-skill-hub/stats.jsonl` (mod 0600, 512 KB sınırı, symlink/düzenli olmayan güvenliği, ağ yok) yalnız sabit satırlar yazar: CLI kullanım/hata (`{ ts, event: "use", command, status: "ok"|"error" }`; alt komutlar `registry queue` / `registry gate` gibi etiketler olarak kaydedilir; pozisyonel argümanlar asla yazılmaz; `registry stats` dosya dolunca `capped: true` gösterir) ve kurulumlar (`{ ts, event: "install", kind: "setup"|"project-install", installed, failed }`; `setup install --apply` ve `project apply --install --apply` sonrası). Komut argümanları, yollar, setup adları, kullanıcı adları veya IP'ler asla yazılmaz. `registry stats --json` `{ file: "stats.jsonl", status, version: 1, enabled, events, uses, errors, installs, installFailures, installEvents, lastUsedAt, lastInstallAt, lastErrorAt, byCommand }` döndürür; insan çıktısı kullanım/hata/kurulan action/son zaman damgalarını veya kapalıyken opt-in ipucunu basar.

## Web kataloğu (`site` / `serve`)

```bash
wisehub site                      # ./wisehub-site/index.html üretir
wisehub site --out _site          # çıktı dizinini belirtir
wisehub serve                     # http://127.0.0.1:4173/
wisehub serve --port 8080         # portu değiştirir
```

`site`, hub kökündeki `setups/`, `skills/`, `agents/` ve `mcp/` içeriğinden tek dosyalık statik bir katalog (`index.html`) üretir. Yalnız `--out` dizinine yazar (varsayılan `./wisehub-site`). Çıktı harici CDN veya kaynak yüklemez; herhangi bir statik sunucuda, intranette veya GitHub Pages üzerinde yayınlanabilir.

Örnek GitHub Actions workflow'u:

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
      - run: npx -y github:canozturk88/wisehub site --out _site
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

> Workflow önce bootstrap config yazar; çünkü temiz bir runner'da kullanıcı config'i yoktur ve bu durumda `resolveConfig()` legacy moda düşüp `~/.agents` dizinini okur, bu da boş katalog üretir. `wisehub` deposu private ise ayrıca checkout edilip `node <araç-dizini>/wisehub.js site --out _site` çalıştırılır.

`serve` aynı kataloğu `node:http` ile **yalnız `127.0.0.1`** üzerinde, salt-okunur sunar (yalnız `GET`/`HEAD`; dosyaya yazmaz). Geçersiz portlar (`abc`, negatif, `>65535`) ve dolu portlar net hata ve çıkış kodu 1 üretir. Varsayılan port: 4173.

Katalog tarayıcıda metin araması ve etiket filtresi sunar; her setup kartındaki `wisehub setup install <ad>` komutu tek tıkla kopyalanabilir. Arayüz dili (`html lang` ve etiketler) yapılandırılan `lang` (`tr`/`en`) değerine uyar.

**Güvenlik:** hub içeriğinden gelen tüm metinler HTML kaçışlamasına tabi tutulur (`escapeHtml`), gömülü JSON güvenli hale getirilir (`<` → `\u003c`), istemci JavaScript'i yalnız `textContent`/`dataset` kullanır; dış ağ isteği yapılmaz. Katalog bir anlık görüntüdür; hub güncellendikten sonra `site` yeniden çalıştırılır.

## Senkron seçenekleri: skill setleri, drift benimseme, kanonik mod

```bash
wisehub sync --set backend --save       # yalnız "backend" setinin skill'lerini linkle ve seçimi kalıcı yap
wisehub sync --set none                 # tüm hub skill'leri (varsayılan)
wisehub skill-set list|show backend     # setleri incele
wisehub sync --adopt claude/demo        # önizleme: "demo"nun drift'teki claude kopyasını hub sürümü olarak benimse
wisehub sync --adopt claude/demo --apply
wisehub sync --prune-redundant --apply  # kanonik harness'lerde gereksiz hub linklerini kaldır
```

- **Skill setleri (seçici kurulum):** `hub.json` veya kullanıcı config'inde `sets` tanımlayın (`{ "backend": { "skills": ["bmad-*"], "exclude": ["*-test"] } }`), kullanıcı config'inde `activeSet` ile ya da çalıştırma başına `sync --set <ad>` ile etkinleştirin (`--save` kalıcı yapar; `none` = tüm skill'ler; `--save` config olmayan legacy modda reddedilir). Yalnız seçili hub skill'leri linklenir; set dışı skill'lerin hub'a ait linkleri `unlink` aksiyonu olur, yabancı linkler ve gerçek kopyalar asla dokunulmaz. `skill-set list|show` setleri ve seçtikleri skill'leri listeler. Geçersiz `sets`/`activeSet`/`canonical` değerleri `ECONFIG` ile başarısız olur.
- **Drift ve benimseme:** `sync` drift adlarını yazdırır (`skip-drift <harness>/<ad>`); `--verbose` atlanan her öğeyi gerekçesiyle listeler, `--json` / `report --json` yapılı çıktı verir (tür bazında aksiyonlar, drift, atlama gerekçeleri, yedek dizini, başarısız aksiyonlar). `sync --adopt <harness>/<ad> --apply` drift'teki bir harness kopyasını hub sürümü olarak benimser (iki dizin de yedeklenir, günlüğe yazılır, tüm harness'ler yeniden linklenir); `--apply` yokken önizlemedir. Symlink→kopya geri düşüşü öğe başına uyarı satırı + çalıştırma özeti ile raporlanır; bir kopyanın hub'a eşitliğine karar verirken dotfile ve symlink'ler yok sayılır (başıboş bir `.DS_Store` artık drift gibi görünmez) ve birebir aynı kopyanın dönüştürülmesi artık yedek oluşturmaz.
- **Kanonik harness modu:** hub kökü `~/.agents` (legacy kişisel hub) iken Codex `~/.agents/skills` yolunu zaten doğrudan okur; `sync` bu harness'e `~/.codex/skills` içine linklemek yerine `skip-canonical` üretir; oradaki mevcut hub linkleri `redundant-link` olarak raporlanır ve yalnız `sync --prune-redundant --apply` ile kaldırılır. Harness başına `harnesses.<id>.canonical: true|false` ile ezilir (`harnesses --json` `canonical` gösterir).
- `sync`, `--apply` yokken varsayılan olarak uygulamaya devam eder; yalnız `--adopt` ve `--prune-redundant` `--apply` ister.

## Eklenti pazarı dışa aktarımı (`marketplace`)

```bash
wisehub marketplace                                   # önizleme (varsayılan: Claude Code biçimi, hub köküne)
wisehub marketplace --format agent-plugins --out ~/marketplace --apply
```

`marketplace` hub'ı kendi kendine yeten bir eklenti pazarı ağacı olarak dışa aktarır — hub setup'ı başına bir eklenti: `plugins/<setup>/skills/<skill>/` ve `plugins/<setup>/agents/<agent>.md` hub'dan kopyalanır, MCP tanımları `${VAR}` yer tutucuları korunarak (asla genişletilmeden) ve yalnız sunucu alanlarıyla (`command`, `args`, `env`, `url`, `type`, `headers`) yazılır. `--format claude` (varsayılan) `.claude-plugin/marketplace.json` ve eklenti başına `.claude-plugin/plugin.json` + `.mcp.json` yazar — Codex'in de okuduğu Claude Code düzeni; `--format agent-plugins` taşınabilir Agent Plugins 1.0.0 paketleri yazar (`plugin.json`, `mcp.json`; agent'lar bu standardın parçası değildir ve uyarıyla atlanır); `--format all` ikisinin birleşimidir. `--format codex` reddedilir (`unsupported-format`, çıkış 1): resmi Codex pazar sayfası zorunlu `policy`/`category` değer kümelerini yayımlamaz ve `.claude-plugin/marketplace.json` zaten Codex'e hizmet eder. Önbellekteki `setupSources` kaynaklı setup'lar atlanır (`externalSetup`); hub hook'ları hub genellidir ve eklentilere bağlanmaz (`hooksSkipped`). `--out <dizin>` ağacı hub dışına yerleştirir (bir hub içerik dizininin içindeki `--out` `unsafe-out` ile reddedilir). Varsayılan önizleme; `--apply` farklı mevcut dosyaları yedekler, bir günlük kaydı ekler (böylece `backup undo` kapsar) ve atomik yazar. Dışa aktarım bir anlık görüntüdür — hub değişince yeniden çalıştırın; kaldırılan setup'ların eski `plugins/<setup>/` dizinleri asla otomatik silinmez.

## Agent skill'i (`skill install`)

wisehub, birlikte gelen bir agent skill'i ile gelir (npm paketinin içinde `skill/wisehub/`). Hub'ınıza bir kez kurulunca Claude Code, Codex, Cursor, opencode, pi ya da Copilot wisehub'ı sizin için çalıştırabilir — "skill'lerim güncel mi?", "diğer bilgisayarımda ne var?", "bu bilgisayarı Mac'im gibi ayarla".

```bash
wisehub skill install            # önizleme: kaynak, hedef, ne değişirdi
wisehub skill install --apply    # hub'a yaz, sonra `wisehub sync` (araçlara linkler)
```

- **Nereye konulur:** `<hub>/skills/wisehub` — diğer tüm hub skill'leriyle aynı yere; böylece `wisehub sync` onu her etkin araca linkler ve `machine push` başka bir skill gibi paylaşır. Kaynak kurulu pakettir: `npm i -g`, bir `npx` önbelleği ve bir Git checkout aynı klasörü verir.
- **Varsayılan önizleme.** `--apply` olmadan hiçbir şey yazılmaz. `--json` `{ ok, applied, action, bundledVersion, source, target, files, added, changed, removed, harnesses, notes, skillSet, backup, journalId, sync }` döner.
- **`action`:** `install` (skill henüz hub'da yok), `unchanged` (hub'da zaten bu kopyanın aynısı var — yazılmaz) ya da `update` (kopya farklı; `changed`, `added` ve `removed` dosyaları listeler). Güncelleme önce eski kopyayı `~/wise-skill-hub-backup-<tarih>/hub/wisehub` altına yedekler; `wisehub backup undo` geri getirir. wisehub'ı yükselttikten sonra komutu yeniden çalıştırın — skill'i günceller.
- **Asla link üzerinden yazılmaz:** symlink/junction olan ya da klasör olmayan bir `skills/wisehub` reddedilir (`unsafe-target`, çıkış 1). Kaynaktaki gizli dosyalar ve symlink'ler kopyalanmaz.
- **Sonra `sync`:** `wisehub sync` ile aynı senkron, aynı kurallar geçerli — `protected` içinde bir `wisehub` girdisi ya da onu seçmeyen etkin bir skill seti, skill'in hub'a kurulup linklenmemesi anlamına gelir (önizleme bir not basar). `--apply` ile sync sorun bildirirse çıkış kodu 1'dir; `--json` bunu `sync` altında özetler (`code`, `counts`, `failed`, `linkedTo`).
- **Kilitli hub'lar:** `hub.lock.json` olan bir hub'da skill, hub bakım ekibi ekleyene ya da `wisehub lock --apply` kaydedene kadar *eklenmiş (kilitlenmemiş)* skill olarak görünür. Ekipte bunu bir kez hub'a eklemek daha iyidir.
- **İçerik:** `SKILL.md` agent'ın yüklediği kısa sürümdür — sık istekler için ne çalıştırılır ve en önemli kurallar; `reference.md` tüm komutları ve kuralları içerir; `SKILL.tr.md` ve `reference.tr.md` Türkçe sürümlerdir. Skill `wisehub eval` altında A (100/100) notu alır; `test/skill-install.test.js` bunu korur: her CLI komutu iki dilde belgelenmek zorundadır.

## Yedekleme ve geri alma

- `sync` ve `apply`, değiştirmeden önce move/convert/fix-broken kaynaklarını `~/wise-skill-hub-backup-<YYYY-MM-DD>/` altına kopyalar.
- `setup install --apply` ve `setup publish` farklı hedefleri aynı yedek dizinine kopyalar:
  - hub skill `hub/<ad>/`, hub agent `hub/agents/<ad>.md`, hub MCP `hub/mcp/<ad>.json`
  - setup dosyası `hub/setups/<ad>.json`
  - harness agent `agents/<harness>/<dosya>`, harness MCP config `mcp/<harness>/<dosya>`
- İsimsiz `apply` (tam güncelleme) tüm hub'ı yedekler ve uyarı yazdırır.
- **Günlüklü, atomik, ezmeyen:** her değiştiren komut (`setup install/uninstall/publish`, `sync`, `collection update/add/restore`, `hooks install/remove`, `mcp remove`, `mcp export --apply`, `machine sync --apply`, `machine push --apply`, `profile create`, `project apply`, `registry queue prune`, `marketplace --apply`) atomik yazar, aynı günün önceki yedeğinin üzerine yazmaz (`settings.json` → `settings.1.json`, `<skill>` → `<skill>.1`) ve `~/wise-skill-hub-backup-<tarih>/journal.jsonl` dosyasına bir kayıt ekler.
- **`wisehub backup list [--limit <n>] [--json]`** yedek klasörlerini ve en son günlüklü işlemleri listeler (varsayılan 20); **`wisehub backup undo [--id <id>] [--apply] [--json]`** son (veya belirtilen) işlemi yedeğinden geri alır — varsayılan önizleme, `--apply` geri yükler (geri alınabilir bir şey yoksa çıkış 1); **`wisehub backup prune [--keep-days <n>] [--apply] [--json]`** N günden eski yedek klasörlerini siler (varsayılan 14; varsayılan önizleme).
- Birebir aynı kopyanın `sync`'i / `convert`'ü artık yedek oluşturmaz (kaybedilecek bir şey yoktur); yalnız dotfile veya symlink'le farklılaşan kopya drift değildir.

## Makineler (eşleştirme)

Hangi bilgisayara geçerseniz geçin — yeni bir PC, bir Mac, başka bir Windows makinesi — AI ortamınız hazır olmalı. `wisehub machine …` "cihaz eşleştirme" gibi çalışır: istediğiniz kadar adlandırılmış makine ("Windows 1", "Mac", …) GitHub'daki tek bir hub repo'sunu paylaşır ve karşılaştırma her çift için simetriktir (iki taraftan da çalıştırılabilir). Secret'lar asla taşınmaz: makine durumları yalnız ad, sayım ve içerik hash'i taşır; MCP tanımları `${VAR}` yer tutucularıyla dışa aktarılır.

### İlk makine — "Windows 1"

```bash
# Bir kez: makineler hangi GitHub deposunu paylaşıyor?
# Legacy ~/.agents hub'ı için gereklidir (wisehub ~/.wise-skill-hub/repos/<owner-repo> altında yönetilen bir klon tutar);
# `wisehub init <repo>` ile oluşturulan git-backed hub remote'unu zaten bilir.
# ~/.wise-skill-hub/config.json:  "machine": { "name": "Windows 1", "repo": "https://github.com/<siz>/ai-hub.git" }
# (ya da her push/pull'da machine.repo yerine --repo <url> verin)

wisehub mcp export --apply                        # bu makinenin MCP sunucuları → secretsiz mcp/<ad>.json
wisehub machine push "Windows 1" --apply --setup   # machines/windows-1.json + hub içeriği + setups/windows-1.json → commit + push
```

Varsayılan önizleme: `--apply` olmadan `machine push` hiçbir şey yazmaz ve hiçbir git komutu çalıştırmaz. İçerik varsayılan olarak dahildir (`--no-content` yalnız durum dosyasını push eder); `--setup` ayrıca `setups/windows-1.json` dosyasını yazar (bu makine tarafından önerilir) ve depoda `hub.json` yoksa onu bu varsayılan setup ile oluşturur. `--update` önce `collection update --all` çalıştırır, `--message`/`--tag` commit'i özelleştirir, `--json` yapılandırılmış plan/sonuç verir. Çıkış 1, hiçbir şeyin push edilmediği anlamına gelir.

### İkinci makine — "Mac"

```bash
npx -y github:canozturk88/wisehub init https://github.com/<siz>/ai-hub.git   # ~/.wise-skill-hub/hub altında git-backed hub
wisehub machine pull                              # git pull --ff-only + "Windows 1" ile karşılaştırma (önizleme)
wisehub machine pull --apply                      # eksik veya daha eski olanı kur/güncelle, ardından `wisehub sync`
wisehub machine save "Mac"                        # bu bilgisayarı hatırla (machines/mac.json + yerel kimlik)
wisehub machine push "Mac" --apply                # durumunu yayınlaki "Windows 1" onunla karşılaştırabilsin
```

Windows 1'e dönünce `wisehub machine pull` (veya `wisehub machine compare Mac`) Mac'te olup Windows 1'de olmayanı gösterir; `wisehub machine pull --apply` onu alır. Her yeni makinede tekrarlayın — `machine list` hepsini en yeni önce gösterir.

Varsayılan `~/.agents` hub'ında (`init` yapılmadan) aynı adım `wisehub machine pull --repo <url> --apply`'dır. Yönetilen klonla çalıştığı için skill'leri kurduktan sonra **hub'ın kalanını da** depodan getirir (1.24.0):

- yalnız diğer makinede olan `agents/<ad>.md`, `mcp/<ad>.json` ve `setups/<ad>.json` dosyaları — oluşturulur, üstüne yazılmaz: bu makinede zaten var olan dosya olduğu gibi kalır, hiçbir şey silinmez, geçerli JSON olmayan dosya atlanır;
- deponun `catalog.json` girdilerinden bu makinede bulunan öğelere ait olanlar — yerel katalogda olmayan girdiler eklenir, yerel girdinin kabul listesi deponunki ile tamamlanır. Yerel girdinin diğer alanları korunur, eski katalog yedeklenir; iki taraftan birindeki katalog geçersizse dokunulmaz.

Önizleme ne getirileceğini listeler ("Depodan ayrıca:"), güvenlik kapısı bu dosyaları skill'lerle aynı şekilde tarar, oluşturulan her dosya günlüğe yazılır (`wisehub backup undo`). Ardından `wisehub setup list` ile bakıp `wisehub setup install <ad>` ile agent'ları ve MCP sunucularını araçlara kurun — diğer makinenin `machine push --setup` ile yayınladığı setup (ör. `windows-1`) onu aynalayan kurulumdur. Hook'lar ve profiller varsayılan hub'a taşınmaz; bunlar için git-backed hub (`wisehub init`) kullanın.

### Raporu okumak

`machine pull`, `machine compare` ve `machine sync` aynı bölümleri basar (`--json` olarak da; `machine compare --md <dosya>` bunları markdown olarak yazar). Varsayılan hedef en son kaydedilen *diğer* makinedir; `--target <makine>` (slug veya ad) ya da `machine compare --all` başka birini seçer.

| Bölüm | Anlamı | Ne yapmalı |
|---|---|---|
| **Kurulacak** | bende yok, paylaşılan repo'da var | `machine pull --apply` / `machine sync --apply` kurar (yedekle) |
| **Güncellenecek** | içerik farklı ve diğer makinede daha yeni sürüm var | aynı şekilde uygulanır; eski kopya yedeklenir (`wisehub backup undo`) |
| **Sadece bende var** | bu makinede var, diğerinde yok | paylaşın: `machine push --apply` (içerik varsayılan olarak dahildir) |
| **Farklı — karar gerekli** | içerik farklı, hangisinin daha yeni olduğu sürüm bilgisinden anlaşılamıyor (veya sürümler eşit, baytlar farklı) | elle karar verin; `machine sync <hedef> --force --apply` diğer makinenin kopyasını alır |
| **Bende daha yeni** | bu makinede daha yeni sürüm var | diğer makine `machine pull` yapmalı |
| **Bu makinede hariç** | `machine.exclude` (kullanıcı config'i) içindeki skill'ler — iki taraftan çıkarılır | hiçbir şey; bilinçli olarak makineye özgü kalırlar |
| **Eksik yerel değişkenler** | ilgili MCP tanımlarının (hub `mcp/` + repo `mcp/`) kullandığı ama burada ayarlı olmayan `${VAR}` adları — yalnız adlar, kullanan sunucularla | `wisehub sync` öncesinde bu makinede ayarlayın |
| **Agent'lar · MCP sunucuları · Setup'lar** | yalnız diğer makinede bulunan adlar | `machine pull --apply` dosyaları depoda varsa oradan getirir (yukarıda "İkinci makine") |
| **Güvenlik taraması — gelen içerik** | kopyalanacak skill, agent, MCP sunucusu ve setup'lar için `wisehub security scan` bulguları | aşağıdaki kapıya bakın |

Ardından agent / MCP / setup / harness farkları ve işletim sistemi notları (link türü, komut shim'leri, exec adları, yol ayırıcıları, dosya modları, büyük/küçük harf duyarlı dosya sistemi — yalnız iki platform farklıysa). "Her şey eşleşiyor" satırı yalnız çekirdek karşılaştırma boşken basılır.

### Güvenlik kapısı ve `--allow-insecure`

`machine sync --apply` / `machine pull --apply` repo'dan bir skill'i, agent'ı, MCP sunucu tanımını ya da setup'ı kopyalamadan önce statik tarayıcı (`wisehub security scan`) yalnız kopyalanacak öğelerde çalışır (agent, MCP ve setup'lar `agents/<ad>`, `mcp/<ad>`, `setups/<ad>` olarak listelenir): `high` bulgusu `--allow-insecure` verilmedikçe o öğeyi **engeller** (neden `blocked-security`; verilirse "allowed with --allow-insecure" olarak listelenir); `medium`/`low` bulgular uyarı olarak basılır. Önizleme aynı kapıyı çalıştırır, yani önizlemenin engellediğini apply da engeller; engellenen öğe kalan bir apply çıkış 1 verir ve bunları listeler. Bulgular statik sezgiseldir, garanti değil — kapıyı atlamadan önce okuyun. Hub'ın `catalog.json`'ının kabul ettiği bulgular (`acceptedFindings`, bkz. `wisehub security accept`) engellemez; rapor bunları güvenlik bölümünde kabul edildi olarak listeler.

### `machine.exclude` — "sadece bu makinede"

Bazı skill'ler bilinçli olarak makineye özgü kalır (yalnız Windows'da çalışan bir araç, deneysel bir kopya). Adlarını **kullanıcı** config'inde listeleyin (`~/.wise-skill-hub/config.json`): `"machine": { "exclude": ["my-local-tool"] }`. Her karşılaştırmada iki taraftan çıkarılırlar ve "Bu makinede hariç" bölümünde raporlanırlar (bende / orada / bende + orada). Geçersiz değerler `ECONFIG` ile başarısız olur.

### Satır sonları — hash'ler Windows ve macOS'ta neden eşleşir

`machines/<slug>.json` çalışma ağacının SHA-256 hash'lerini saklar; dolayısıyla dosya baytları her makinede özdeş olmalıdır. Git'in `core.autocrlf=true` ayarı (Windows varsayılanı) checkout'ta LF → CRLF yazar ve özdeş bir skill'i "farklı" gösterirdi. Bu yüzden wisehub baytları özdeş tutar:

- Yaptığı her hub klonu (`init`, setup kaynakları, yönetilen klon) `git clone -c core.autocrlf=false` ile çalışır ve yönetilen klonlarda `core.autocrlf=false` yerel olarak ayarlanır; hâlâ satır sonu dönüştüren mevcut bir yönetilen klon, bir sonraki pull'da commit'teki baytlara göre yeniden yazılır (yerel değişiklik varsa `renormalize-skipped-dirty` — hiçbir şeyin üzerine yazılmaz).
- Yerinde (git-backed) bir hub'da `machine push --apply`, etkili `core.autocrlf` `true` ise yerel olarak `core.autocrlf=false` ayarlar ve izlenen dosyaları yeniden yazdırır (çalışma ağacında yerel değişiklik varsa dokunulmaz, uyarı basılır) ve depoda `.gitattributes` yoksa `* -text` içeren bir tane oluşturur. Mevcut bir `.gitattributes` asla değiştirilmez; `* -text` kuralı yoksa uyarı alırsınız. Her iki adım da önizlemede listelenir. Git bazı izlenen dosyaları yeniden yazamadığında (ör. başka bir uygulamaya ait, yazılamayan bir klasörün içindeki dosyalar) adım yine tamamlanmış sayılır: hâlâ farklı olan dosyalar sayılır ve bir uyarıda listelenir, bunlar mevcut baytlarıyla commit edilir ve `.gitattributes` yine de oluşturulur.

`.gitattributes` dosyasını commit edin ve hub deposunda autocrlf'i açmayın — aksi halde özdeş dosyalar makineler arasında farklı görünebilir.

### İki hub modu

- **Git-backed hub** (`wisehub init <repo>`; hub `~/.wise-skill-hub/hub` altında): `machine push` yerinde commit edip push eder (git komutları çalışma ağacının kökünde çalışır); `machine pull` hub'da `git pull --ff-only` çalıştırır (git'in kendisi yerel değişikliklerin üzerine yazmayı reddeder); `sync`/`pull --apply` asla skill kopyalamaz — içerik zaten git ile geldi — bu yüzden `--apply` ile yapılan tek şey hub → harness dağıtımıdır (`wisehub sync`).
- **Legacy `~/.agents` hub'ı** (git yok): `machine.repo` (kullanıcı config'i) veya `--repo` gerekir; wisehub `~/.wise-skill-hub/repos/<owner-repo>` altında yönetilen bir klon tutar (`git pull --ff-only`, asla reset yok; kirli klon `dirty-worktree` ile reddedilir), push'ta hub alanlarını (`skills/`, `agents/`, `mcp/`, `setups/`, `profiles/`, `hooks/`, `catalog.json`, `hub.lock.json`, `hub.signatures.json`, `hub.json`) içerik hash'iyle klona yansıtır (symlink, dotfile ve > 10 MB dosyalar atlanır; hiçbir şey silinmez) ve sync'te skill'leri klondan kopyalar — 1.24.0'dan itibaren ayrıca bende olmayan agent'ları, MCP sunucu tanımlarını ve setup'ları ile deponun `catalog.json` girdilerini (bkz. Makineler altında "İkinci makine"). `machine list` / `compare` / `sync` mevcut klonu ağa dokunmadan kullanır (klon yok, pull yok).

### Sınırlamalar

- Arka plan veya otomatik senkron yok: her pull ve push açık bir komuttur.
- `machine sync` yalnız skill'leri günceller; agent'lar, MCP sunucu tanımları ve setup'lar yalnız bende yokken depodan getirilir — bu makinede var olan bir dosya hiçbir zaman güncellenmez ya da üstüne yazılmaz — hook'lar ve profiller taşınmaz; bunlar için git-backed hub kullanın.
- Legacy hub'lar `machine.repo` ister; olmadan `push`/`pull` ipucuyla durur (`no-repo`).
- Makineler arası hash'ler yukarıdaki satır sonu kuralına bağlıdır.
- Durum dosyaları ad ve hash'lerin salt-okunur karşılaştırmasıdır; asla dosya içeriği, env değeri veya kimlik bilgili URL içermez.

## MCP dışa aktarımı (`mcp export`)

`wisehub mcp export [--harness <id>[,<id>]] [--overwrite] [--apply] [--json]` *bu* makinede yapılandırılmış MCP sunucularını — Claude Code (`~/.claude.json`), Cursor (`~/.cursor/mcp.json`), Codex (`~/.codex/config.toml`) — commit'lenip hub üzerinden paylaşılabilecek harness'tan bağımsız hub tanımlarına (`mcp/<ad>.json`) yakalar. Varsayılan önizleme; `--apply` atomik yazar, üzerine yazdığı tanımı yedekler (aynı günün yedeğinin asla üzerine yazmaz) ve `wisehub backup undo` için tek bir `mcp export` kaydı ekler; `--overwrite` farklı mevcut tanımın üzerine yazar (aksi halde `skip-exists` olarak raporlanır; birebir aynı → `unchanged`); `--harness` kaynakları sınırlar; yinelenenlerde ilk harness kazanır.

Güvenlik modeli — hiçbir gizli değer asla yazılmaz, basılmaz veya döndürülmez:

- Her `env`/`headers` değeri, secret-like CLI argümanı (`--token=…`, `--api-key …`, `token=x`) ve URL kimlik bilgisi (userinfo parolası, secret-like query/fragment parametreleri) `${VAR}` yer tutucusuna dönüşür: birebir `${VAR}` korunur; aksi halde değer bu makinenin ortamıyla eşleştirilir (`env[key]`, büyük/küçük harf duyarlı olmayan anahtar, sonra aynı değeri tutan herhangi bir değişken) ve o adla değiştirilir; o da olmazsa anahtardan türetilir (`apiKey` → `${API_KEY}`) ve `needsLocalEnv` olarak işaretlenir (uyarı `needs-local-env`) — "bunu her makinede ayarlayın", yalnız adla listelenir.
- Yalnız gizli olmayan literaller literaller: boolean, sayı ve config tarzı değerler (`DEBUG`, `NODE_ENV`, `LOG_LEVEL`, `AWS_REGION`, `Content-Type`). Sıradan literaller (`true`, sayılar, 8 karakterden kısa her değer) asla yer tutucuya çevrilmez; secret-like anahtarlar asla literaller.
- Güvenle temsil edilemeyen her şey sızıntı riski yerine tüm sunucuyu `skip-unportable` yapar: hiçbir ortam değişkeniyle eşleşmeyen token (`sk-…`, `ghp_…`, JWT, …), ayrıştırılamayan URL, farklı değerlerle yinelenen secret-like parametreler, token-like yol segmenti. Geçersiz adlar ve ayrıştırılamayan girdiler bir nedenle atlanır; parser hata mesajları asla yüzeye çıkarılmaz (sorunlu token'ı yankılayabilirler).
- Symlink'li harness config'leri okunmaz; symlink'li hedeflere yazılmaz. Kalan risk: env değeriyle de bilinen token biçimiyle de eşleşmeyen, ama gizli olan pozisyonel argüman veya yol segmenti — commit etmeden önce üretilen `mcp/*.json` dosyasını gözden geçirin.

## Makineler arası aktarım (Windows ↔ macOS)

Paylaşılan bir depo olmadan her makinenin hub'ı bağımsızdır; tek seferlik kopya için aktarım komutlarını kullanın (sürekli çok makineli bir kurulum için bunun yerine [Makineler](#makineler-eşleştirme) bölümüne bakın):

1. `wisehub export-hub [dosya] [--json]` — `~/wisehub-export-<tarih>.tar.gz` oluşturur (hub + lockfile + dosya başına sha256 + boyut içeren `.wisehub-manifest.json`).
2. Arşivi diğer makineye kopyalayın.
3. `wisehub import-hub <dosya> [--no-verify] [--json]` — bütünlük manifestini doğrular (uyuşmazlık `--no-verify` olmadan reddedilir; manifest yoksa yalnız uyarı), symlink / düzenli olmayan girdileri reddeder (`skipped-symlink`) ve `.git` gibi nokta girdilerini skill dışı olarak atlar, ardından önizler: identical/missing/different raporu; hiçbir şey yazmaz.
4. `wisehub import-hub <dosya> --apply` — eksik öğeler kopyalanır; farklı öğeler `~/wise-skill-hub-backup-<tarih>/hub/` altına yedeklenip üzerine yazılır; lockfile yalnız bir şey birleştiyse atomik yazılır; otomatik senkron yeni skill'leri harness'lara bağlar. `git clone` (`init` ve setup kaynakları tarafından kullanılır) konum argümanlarından önce `--` alır; seçenek gibi görünen URL'ler, `ext::` transport'ları ve seçenek gibi dal adları reddedilir.

> Import işlemi açgözlü günceller (farklı öğelerin üzerine yedekledikten sonra yazar). Korunan isimlere (`aso`, `ego-browser`) ve yerel symlink'lere dokunulmaz.
>
> `export-hub`/`import-hub` tar'a artık hiç yol vermiyor (klasör çalışma dizini, arşiv dosya tanıtıcısıyla taşınıyor); bu yüzden Windows'un iki tar programı da çalışır (bsdtar ve Git'in GNU tar'ı) ve ASCII dışı karakterli yollar — `Çağla` gibi bir Türkçe kullanıcı adı — uçtan uca güvenlidir: yedekleme, geri yükleme ve içe aktarma bu yollarda dahili bir özyinelemeli kopya kullanır (Node'un `fs.cpSync`'i Windows'ta bu yollarda bozuk bir klasör adına yazıyor). `export-hub` çıktı klasörü yokken açık bir mesajla durur.

## Platform notları

- Yollar `os.homedir()` tabanlıdır; Windows, macOS ve Linux'ta aynı dizin düzeni kullanılır.
- Link türü otomatiktir: Windows'ta junction, macOS/Linux'ta symlink; link oluşturulamazsa kopyalama kullanılır.
- macOS'ta CLI aynı şekilde çalıştırılır: `npx -y github:canozturk88/wisehub <komut>`.

## Test

```bash
npm test   # node --test — kök wisehub.test.js + test/*.test.js
```

CI (`.github/workflows/ci.yml`) her push/PR'da Ubuntu ve Windows üzerinde Node 22, 24 ve 26 ile `npm test` çalıştırır (6 hücreli matris, 15 dakikalık timeout, aynı ref concurrency iptali); macOS Intel job'u (`macos-15-intel`, Node 22) manuel `workflow_dispatch` ile çalışır (Node.js >= 22 gerekir; Node 18 ve 20 kullanım ömrünü tamamladı). Test çalıştırmaları geçici HOME dizinleri kullanır — CLI asla gerçek home dizinine yönlendirilmez.

Güvenlik testleri (`node --test test/safety.test.js`) CLI'ı bir preload dosya sistemi korumasıyla (`scripts/fs-guard.cjs`) geçici HOME altında çalıştırır: geçici HOME dışındaki mutasyonlar engellenir, önizleme/salt-okunur komutlar HOME ağacını bayt-bayt korumalıdır ve symlink/path-traversal girdileri canary dizinine karşı doğrulanır.

### Sürüm çıkarma süreci (bakımcılar)

1. `package.json` `version` yükseltilir, `CHANGELOG.md` girdisi eklenir, README'lerde, `docs/report*.md`, `docs/templates/hub-pr-ci.yml` ve `site/index.html` içindeki sürüm literalleri güncellenir; `npm test` yeşil olmalıdır.
2. Commit edilip `v<X.Y.Z>` tag'i push edilir — `v` + `package.json` sürümüyle birebir eşleşmelidir.
3. `.github/workflows/release.yml` yalnız `v*` tag'lerinde çalışır: checkout, Node 22, `npm test`, "tag package.json sürümüyle eşleşmeli", ardından npm trusted publishing (OIDC) ile `npm publish --provenance --access public` — hiçbir yerde npm token'ı saklanmaz.
4. Publish job'u kapılıdır: yalnız depo değişkeni `NPM_TRUSTED_PUBLISHING` `enabled` ise çalışır (depo Settings → Secrets and variables → Actions → Variables). O zamana kadar bir tag push'u job'u başarısız etmek yerine atlanmış bırakır; sürümleri durdurmak için başka bir değere ayarlayın.
5. npm trusted publisher (npmjs.com → `wisehub` paketi → Settings → Trusted Publisher → GitHub Actions): kuruluş/kullanıcı `canozturk88`, depo `wisehub`, workflow dosya adı `release.yml`, environment adı boş, "Allow npm publish" işaretli. **Henüz yapılandırılmadı** — yapılandırılıncaya (ve değişken `enabled` oluncaya) kadar yayın bir token ile elle yapılır (bakımcı makinesinden `npm publish`) ve workflow yalnız test + tag kontrolü yolunu çalıştırır.

## Kapsam ve yol haritası

- **M1** tamamlandı: config katmanları, çoklu harness adaptörleri, Git hub kökü, `init`, `hub pull`, `report`/`sync`/`check`/`apply`.
- **M2** tamamlandı: setup şeması/kaynaklar, `setup list/show/install/publish`, agent (Markdown + Codex TOML) ve MCP (JSON merge + Codex `[mcp_servers.<ad>]` TOML tablo birleştirme) kurulumu, `scan`, `init` varsayılan setup'ları.
- **M2.5** tamamlandı: statik/yerel web kataloğu (`site` / `serve`).
- **Kalite katmanı** tamamlandı: statik hub sağlık kontrolü (`doctor`), MCP sağlığı (`mcp list|doctor|test`), `harnesses --json` (`hooks` yetenek metadata'sı ile), statik güvenlik taraması (`security scan`), yerel hub snapshot'ları (`snapshot`), bağımlılık bildirimleri + sürüm kontrolü (`deps`, `version`), proje profilleri (`profile`), statik skill değerlendirmesi (`eval`) ve registry (`registry index|serve`; dashboard + isteğe bağlı token'lı yayınlama).
- **Kurumsal katalog (faz 4.1)** tamamlandı: isteğe bağlı `catalog.json` sahiplik/durum/etiket/not metadata'sı, doctor/security/eval/deps/lock tabanlı öğe başına güven rozetleri, `/api/v1/search` filtreleri, filtrelenebilir dashboard, yerel yayın denetim günlüğü + `registry audit`; snapshot kapsamına `catalog.json` dahil.
- **Katkı akışı (faz 4.2)** tamamlandı: Git PR + `registry gate` CI kontrolleri (workflow/CODEOWNERS şablonlarıyla), opsiyonel yerel JSON onay kuyruğu (`registry submit`, `registry queue list|show|approve|reject`) — varsayılan önizleme, yeniden doğrulama, statik güvenlik taraması engeli, yedekler ve kuyruk denetim satırları; token'lı yayın API'si de güvenlik taramasını uygular.
- **Geçmiş, imza ve istatistik (faz 4.4)** tamamlandı: `registry history` (Git/snapshot/lock/metadata + kırıcı uyarılar), Ed25519 `registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature` ve opt-in yerel `stats.jsonl` sayaçları (`registry stats`).
- **Sertleştirme + seçici kurulum (1.20.0)** tamamlandı: komut odaklı yardım, `--version`/`--verbose`, kullanım hatalarında çıkış kodu 2 veren bayrak allow-list'leri, her yerde günlüklü atomik yazma ile `backup list|undo|prune`, shellsiz süreç başlatma, test korpuslu Markdown farkında güvenlik tarayıcısı, imzalı hook'lar + göreli komut reddi, anahtar koruyan Codex TOML merge, geri alınabilir `collection update` (`--restore`, `--all`, `--add-new`, `collection add`, SHA pin'leri), `usage`, `context`, `doctor --spec`, `mcp remove`, `setup uninstall`, `init --dry-run`, skill setleri + kanonik mod, `snapshot prune`, aktarım bütünlük manifesti, `marketplace` dışa aktarımı, registry sertleştirme (kuyruk prune, audit `--verify`, ön-kimlik hız sınırı, yanıt memoizasyonu).
- **Makine eşleştirme + `mcp export` (1.21.0)** tamamlandı: tek hub repo'su paylaşan adlandırılmış makineler (`machine save|list|compare|sync|push|pull`; yerinde git-backed hub veya yönetilen klon), secretsiz durum dosyaları, simetrik karşılaştırma raporu, gelen skill'ler için güvenlik kapısı (`--allow-insecure`), eksik yerel env adları, `machine.exclude`, bayt-exact satır sonları (`core.autocrlf=false`, `.gitattributes` `* -text`), `${VAR}` yer tutuculu `mcp export` ve kapılı trusted-publishing workflow'u `release.yml`.
- **İntranet SSO/roller (faz 4.3)** tamamlandı: `registry serve --trusted-proxy` (güvenilen proxy CIDR sınırı, iletilen kullanıcı/grup başlıkları, `--roles-file` grup→rol eşlemesi, isteğe bağlı yerel `--jwks-file`/JWT doğrulaması, bellek içi `--rate-limit`, yetkilendirilmiş kuyruk/yayın/audit HTTP yolları, yapılandırılabilir `--bind`); madde 4 (kurumsal registry) tamamlandı (faz 4.1-4.4).
- **Agent skill'i + `skill install` (1.22.0)** tamamlandı: paketle gelen skill, kısa bir `SKILL.md` (sık istekler için ne çalıştırılır, en önemli kurallar) artı eksiksiz bir `reference.md`'dir; İngilizce ve Türkçe. `wisehub skill install` onu hub'a kurar ya da günceller (varsayılan önizleme, yedek + günlük, sonra sync).
- **Güvenlik tarayıcısı isabeti + kabul edilmiş bulgular (1.23.0)** tamamlandı: argümansız `curl | sh` anmaları yüksek yerine düşük, `irm` takma adı yakalanıyor; `catalog.json` `acceptedFindings` (`wisehub security accept` yazar) incelenmiş bulguların machine kapısını, `registry gate`'i ve rozetleri engellemesini sağlar.
- **Varsayılan hub'da hub'ın kalanı (1.24.0)** tamamlandı: `machine pull --apply` / `machine sync --apply` artık bende olmayan agent'ları, MCP sunucu tanımlarını ve setup'ları depodan oluşturur ve deponun `catalog.json` girdilerini getirir; böylece bir makinede yapılan kabul diğerlerine ulaşır. Güvenlik kapısı bu dosyaları da tarar. `security accept` değişecek bir şey kalmadığında bunu söyler. Test paketi artık geçici klasör bırakmaz.
- **İleri seviye eklentiler** tamamlandı: skill frontmatter sürümleri + semver `skillRanges` kısıtları, deterministik `hub.lock.json` + `outdated` sapma kontrolü, secret içermeyen ortam snapshot'ları (`env snapshot|compare`), proje bazlı `.wise/profile.json` (`project detect|apply|report`) ve isteğe bağlı OpenAI uyumlu model incelemesi (`eval --model`).
- MCP yazımı JSON yapılandırmalı harness'larda (`claude`, `cursor`) ve Codex TOML'de (`~/.codex/config.toml`, `[mcp_servers.<ad>]` tabloları) desteklenir; diğer harness'lar `harness-mcp-unsupported` raporlar.
- **Yönetilen hook'lar:** hub tanımlı hook'lar (`hooks/*.json`) `hooks list|status|install|remove` ile kurulur/kaldırılır (varsayılan önizleme, yedekler, birebir kayıt durum takibi, symlink reddi, Claude/Codex/Cursor adaptörleri). `harnesses --json` `hooks` yetenek metadata'sını sunar; `doctor` hook tanımlarını doğrular, `security scan` hook komutlarını tarar.
- Şirket hub'ında skill güncellemeleri `hub pull` ile yapılır; `apply` skills CLI adımını atlar.

## Lisans

MIT — ayrıntılar için [LICENSE](../LICENSE).

## Politikalar

- `apply` ve taşıma işlemleri kullanıcı tarafından manuel çalıştırılır (raporla, onayla politikası).
- Hub'daki halinden farklılaşan skill kopyası ("drift", raporda `skip-drift`) otomatik olarak üzerine yazılmaz — yalnız raporlanır.
- **Korunan isimler**: klasörünü kendi yöneten skill'lerdir — varsayılan `aso` ve `ego-browser`; liste, kullanıcı config'indeki ve `hub.json`'daki `protected` alanlarının birleşimidir. `sync` bu tür bir klasörü hub'a taşımaz, linke çevirmez ve diğer araçlara onun linkini oluşturmaz; `import-hub`, `snapshot restore`, `collection update` ve `setup install` bunları atlar (`skip-protected`).
- **Yabancı linkler**: bir aracın skill klasöründe, hub dışına işaret eden symlink/junction'lardır — başka bir araç ya da kullanıcı oluşturmuştur. `sync` bunları silmez, yönünü değiştirmez, kopyaya çevirmez (`skip-foreign`); yalnız hub'a işaret eden linkleri yönetir ve hedefi kaybolmuş ölü linki temizler.
