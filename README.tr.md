# wisehub

**AI kodlama ortamınız her bilgisayarda hazır.**

[![CI](https://github.com/canozturk88/wisehub/actions/workflows/ci.yml/badge.svg)](https://github.com/canozturk88/wisehub/actions/workflows/ci.yml)

<img src="https://raw.githubusercontent.com/canozturk88/wisehub/main/docs/assets/hero.tr.png" alt="wisehub: Windows 1, Mac ve Linux PC adlı bilgisayarlar skill'lerini, agent'larını, MCP sunucularını ve setup'larını taşıyan tek bir Git hub deposuna push eder ve pull yapar; her bilgisayar için küçük bir durum dosyası bulunur. Secret taşınmaz: token'lar kendi makinesinde kalır." width="800">

wisehub, bir geliştiricinin AI kodlama araçlarını — **skill'ler, agent'lar, MCP sunucuları, setup'lar ve hook'lar** — çalıştığı her makinede ve ekip genelinde aynı tutar. "Cihaz eşleştirme" gibi çalışır: her bilgisayar bir ad alır, hepsi size ait tek bir Git deposunu paylaşır ve başka bir makinede tek komut neyin kurulacağını ve neyin güncelleneceğini gösterir — sonra yedekleyerek yapar.

Claude Code, Codex, opencode, Cursor, GitHub Copilot, pi ve özel araçları Windows, macOS ve Linux üzerinde destekler. Sıfır npm bağımlılığı · Node.js ≥ 22 · MIT.

_[English](README.md) · [Türkçe](README.tr.md)_ · _[Eksiksiz referans](docs/reference.tr.md) · [Değişiklik günlüğü](CHANGELOG.md)_

## Neden

- **Yeni bir PC ya da Mac sıfırdan başlar.** Düzinelerce skill, agent ve MCP sunucusunu hafızadan yeniden kurmak gerekir — ve yeni makinenin eskisiyle gerçekten aynı olduğunu söyleyen hiçbir şey yoktur.
- **Makineler zamanla birbirinden sapar.** Bir skill burada güncellenir, orada farklı bir kopya durur. Hangi sürümün daha yeni olduğunu ya da neyin eksik olduğunu söyleyen yoktur.
- **Ekiplerin paylaşılan bir listesi yoktur.** Hangi araçları kullanıyoruz, kim öneriyor, hangi sürüm onaylı, yeni bir geliştirici ne kurmalı?

## Fikir: bilgisayarlarınızı eşleştirin

wisehub'un doğruluk kaynağı tek bir klasördür: **hub** — varsayılan olarak `~/.agents` — içinde `skills/`, `agents/`, `mcp/` ve `setups/` bulunur. `wisehub sync` hub'ı kullandığınız her araca bağlar; böylece her araç aynı dosyaları görür. Hub bir Git deposunda yaşar ve her bilgisayar oraya küçük bir durum dosyası kaydeder:

```text
  Windows 1                Mac                  Linux PC
  machine push "Windows 1" machine push "Mac"    machine push "Linux PC"
       |                        |                      |
       +------------------------+----------------------+
                                |
                                v
                   +------------------------------+
                   |       Git hub deposu         |
                   |  skills/  agents/  mcp/      |
                   |  setups/  hooks/             |
                   |  machines/<ad>.json          |
                   |  (ad, sürüm, hash)           |
                   +------------------------------+
                                |
          machine pull          -> rapor: ne farklı?
          machine pull --apply  -> kur, güncelle, araçlara bağla
```

Durum dosyaları ad, sürüm ve içerik hash'i taşır — asla dosya içeriği ya da secret değil. Başka herhangi bir bilgisayarda pull yapın; wisehub ikisini iki yönlü karşılaştırır. Bilgisayar sayısının sınırı yoktur.

## Hızlı başlangıç

Her bilgisayara kurun (Node.js 22 veya daha yeni):

```bash
npm i -g wisehub
```

Kurulum yapmak istemiyor musunuz? Herhangi bir komutu `npx -y github:canozturk88/wisehub` ile ön ekleyin.

Bilgisayarlarınızın erişebileceği bir Git deposu oluşturun — örneğin GitHub'da boş ve özel bir `ai-hub` deposu — ve aşağıdaki `<hub-url>` yerine adresini yazın.

```bash
# 1. bilgisayar, örn. "Windows 1": elinizde olanı yayınlayın
wisehub mcp export --apply
wisehub machine push "Windows 1" --apply --setup --repo <hub-url>

# 2. bilgisayar, örn. "Mac": raporu görün, hazır olun, geri paylaşın
wisehub machine pull --repo <hub-url>           # yalnız rapor
wisehub machine pull --repo <hub-url> --apply   # raporu uygula
wisehub setup install <ad>     # araçlara agent + MCP kur
wisehub machine save "Mac"
wisehub machine push "Mac" --apply --repo <hub-url>
```

- `mcp export` bu makinenin MCP sunucularını hub'a yazar; her secret `${VAR}` yer tutucusuna dönüşür.
- `machine push` hub içeriğini ve bu makinenin durumunu commit'ler, sonra push eder. `--apply` verilmedikçe hiçbir şey yazılmaz.
- `machine pull` diğer bilgisayarla karşılaştırır ve raporu yazar. `--apply` yedekleyerek kurar ve günceller, gelen içeriği tarar, sonra her şeyi araçlarınıza bağlar. Yalnız diğer bilgisayarda olanları da getirir — agent'lar, MCP sunucu tanımları, setup'lar ve `catalog.json` girdileri; yani yalnız skill'ler değil, hub'ın tamamı gelir. Agent'ları ve MCP sunucularını araçlarınıza kurmak için ardından `wisehub setup install <ad>` çalıştırın.

`--repo`'yu tekrarlamamak için `~/.wise-skill-hub/config.json` içine `"machine": { "repo": "<hub-url>" }` yazın. Her pull ve push açık bir komuttur — arka planda hiçbir şey senkron olmaz. Ayrıntılar: [Makineler (eşleştirme)](docs/reference.tr.md#makineler-eşleştirme).

### Ekip / şirket hub'ı

```bash
# yeni geliştirici: tek komut
npx -y github:canozturk88/wisehub init <hub-url>
wisehub hub pull                               # sonra: pull + senkron
```

`init` ekip hub'ını klonlar, config'i yazar, planı gösterir — tespit edilen araçlar, varsayılan setup'lar — ve yalnız onaydan sonra harekete geçer. Ayrıntılar: [Şirket kurulumu (onboarding)](docs/reference.tr.md#şirket-kurulumu-onboarding).

## Rapor

Hiçbir şey değiştirilmeden önce, ikinci bilgisayarda `wisehub machine pull`. Gerçek çıktı:

<img src="https://raw.githubusercontent.com/canozturk88/wisehub/main/docs/assets/report.tr.png" alt="wisehub machine pull komutunun terminal çıktısı: bu makine Windows 1 ile karşılaştırılıyor. Kurulacak (2): geo-audit ve hyperframes. Güncellenecek (1): pdf-toolkit 1.0.0 -> 1.2.0. Sadece bende var (1): my-local-tool. Yalnız Windows 1 üzerinde bir agent ve bir MCP sunucusu (apply bunları depodan getirir). Linux ile Windows için işletim sistemi notları. Eksik yerel değişkenler (1): CLOUDFLARE_API_TOKEN. --apply depodan ayrıca 1 agent ve 1 MCP sunucusu getirir. Son satır: Önizleme — hiçbir şey değişmedi." width="742">

_Linux bir bilgisayarda yakalanmıştır; Mac'te başlık `darwin/arm64` okunur, notlar aynıdır._

| Bölüm | Anlamı | Ne yaparsınız |
|---|---|---|
| **Kurulacak** | paylaşılan depoda var, burada yok | `machine pull --apply` kurar |
| **Güncellenecek** | içerik farklı, diğer bilgisayarda daha yeni sürüm var | `machine pull --apply` günceller; eski kopya yedeklenir |
| **Sadece bende var** | bu bilgisayarda var, diğerinde yok | `machine push --apply` paylaşır |
| **Bende daha yeni** | bu bilgisayarda daha yeni sürüm var | `machine push --apply`, sonra diğer bilgisayarda `pull` |
| **Farklı — karar gerekli** | içerik farklı, hangisinin yeni olduğunu söyleyen sürüm yok | hangi kopyanın kalacağına karar verin; `machine sync <hedef> --force --apply` diğerinin kopyasını alır |
| **Agent'lar · MCP sunucuları · Setup'lar** | yalnız bir tarafta bulunan tanımlar | `machine pull --apply` bunları depodan getirir; `wisehub setup install <ad>` agent'ları ve MCP sunucularını araçlarınıza kurar — bkz. [İki hub modu](docs/reference.tr.md#i%CC%87ki-hub-modu) |
| **İşletim sistemi notları** | iki bilgisayar farklı sistem çalıştırıyor | kontrol edilmesi gerekenlerin kısa listesi |
| **Eksik yerel değişkenler** | MCP sunucularının ihtiyaç duyduğu, burada ayarlanmamış değişken adları | bu makinede ayarlayın — yalnız adlar listelenir, değerler asla |

Hiçbir şey silinmez; önizleme `--apply`'ın tam olarak ne yapacağını gösterir. Ayrıntılar: [Raporu okumak](docs/reference.tr.md#raporu-okumak).

## Ne senkron olur, ne asla olmaz

| Öğe | Hub üzerinden taşınır mı? |
|---|---|
| Skill'ler | ✓ ad, sürüm ve içerik |
| Agent'lar | ✓ |
| MCP sunucu tanımları | ✓ — her secret `${VAR}` yer tutucusuna dönüşür (`mcp export`) |
| Setup'lar (skill + agent + MCP öneri paketleri) | ✓ |
| Hub'da tanımlı hook'lar | ✓ |
| **Secret'lar** — token'lar, API anahtarları, env değerleri | ✗ asla; yalnız **ad olarak** listelenir — her makinede ayrıca ayarlayın |
| Makineye özgü ayarlar — araç config'i, `machine.name`, `machine.exclude` | ✗ `~/.wise-skill-hub/config.json` içinde kalır |

## Varsayılan olarak güvenli

> - **Her değişiklik öncesi önizleme** — `machine pull`, `machine push`, `mcp export`, `setup install`, `collection update` ve `hooks install` önce planı yazar; yalnız `--apply` ile yazar; `sync` önce planı yazar ve `--dry-run` destekler.
> - **Tarihli yedekler + geri alma** — her yazma `~/wise-skill-hub-backup-<tarih>/` altına yedeklenir; `wisehub backup undo` son günlüklü işlemi yedeğinden geri yükler.
> - **Gelen içerik taranır** — `machine sync --apply` / `machine pull --apply` bir skill'i, agent'ı, MCP sunucu tanımını ya da setup'ı kopyalamadan önce üzerinde `security scan` çalışır; `high` bulgusu `--allow-insecure` verilmedikçe engeller. İncelediğin bir bulguyu `wisehub security accept <skill> --apply` ile bir kez kabul edebilirsin; not hub'ın `catalog.json`'ında durur, yani hub'la birlikte taşınır — ve `machine pull --apply` o dosyayı da getirir.
> - **Secret içermeyen makine durumları** — `machines/<slug>.json` yalnız ad, sayım ve içerik hash'i taşır; MCP tanımları `${VAR}` yer tutucu içerir ve rapor eksik değişkenlerin yalnız *adlarını* listeler, değerleri asla.
> - **Hesap yok, telemetri yok** — ağ erişimi yalnız bir komutun ihtiyaç duymasıyla olur: Git deponuz; güncelleme ve kurulum için GitHub ile npm; ve sizin yapılandırdığınız isteğe bağlı `eval --model` uç noktası.

## wisehub neler yapar?

| Alan | Ne elde edersiniz |
|---|---|
| **Cihaz eşleştirme** | `machine save`, `list`, `compare`, `sync`, `push`, `pull` — istediğiniz kadar bilgisayar, tek depo, tek simetrik rapor |
| **Secret'suz MCP** | `mcp export`, `mcp list`, `mcp doctor`, `mcp test`, `mcp remove` |
| **Ekip önerileri** | `setup list`, `show`, `install`, `publish`; `scan` projenin teknolojisine göre setup önerir |
| **Sağlık ve güvenlik** | `doctor` (skorlu hub denetimi), `security scan`, `eval` (skill kalite rubriği), `deps check`, `context` (araç başına context bütçesi) |
| **Güncellemeler** | skill'ler, koleksiyonlar, araçlar ve wisehub'ın kendisi için `check` ve `outdated`; `apply`; GitHub depolarından skill içe aktarmak için `collection add` / `update` |
| **Şirket kataloğu** | `registry index`, `serve`, `gate`; güven rozetli, filtrelenebilir `/dashboard` ve `/machines` karşılaştırma sayfası; statik web kataloğu için `site` / `serve` |
| **Tasarımı gereği geri alınabilir** | varsayılan olarak önizleme, tarihli yedekler, `backup undo`, hub'ın tamamı için `snapshot` |
| **Kurulumunuza uyar** | config'de özel araçlar, skill setleri (`sync --set`), proje profilleri, ortam snapshot'ları, lockfile, `marketplace` dışa aktarımı |

### Bir bakışta komutlar

| Komut | Ne yapar |
|---|---|
| `machine save [ad]` | bu bilgisayarı bir adla hatırlar |
| `machine list` | eşleştirilmiş tüm bilgisayarlar |
| `machine compare [hedef]` | iki bilgisayar arasında simetrik rapor |
| `machine pull [--repo <url>] [--apply]` | paylaşılan depoyu günceller, raporu gösterir, uygular — skill'ler, agent'lar, MCP sunucuları, setup'lar ve katalog girdileri |
| `machine push [ad] [--repo <url>] [--apply]` | hub içeriğini ve bu makinenin durumunu commit'ler, push eder |
| `machine sync [hedef] [--apply]` | paylaşılan depodan skill kurar ve günceller |
| `mcp export` · `mcp list` · `mcp doctor` · `mcp test` | MCP tanımları, sağlık ve problar — secret'suz |
| `sync [--dry-run] [--set <ad>]` | hub'ı araçlarınıza bağlar |
| `skill install [--apply]` | wisehub ile gelen agent skill'i — kodlama agent'ınız wisehub'ı sizin için çalıştırsın |
| `harnesses` | hangi araçlar etkin ve tespit edilmiş |
| `init [hub-url>]` · `hub pull` | ekip kurulumu ve güncellemeler |
| `setup list` · `show` · `install` · `publish` | skill, agent ve MCP'den oluşan öneri paketleri |
| `scan` | proje için setup önerir |
| `doctor` · `security scan` · `eval` · `deps check` | sağlık ve güvenlik raporları |
| `check` · `outdated` · `apply` | skill'ler, koleksiyonlar ve araçlar için güncellemeler |
| `collection add` · `collection update` | GitHub depolarından skill içe aktarır |
| `backup list` · `backup undo` · `backup prune` | yedekler ve geri alma |
| `snapshot create` · `diff` · `restore` | hub'ın tamamının snapshot'ları |
| `registry index` · `serve` · `gate` | şirket kataloğu, dashboard, makineler, CI kapısı |
| `site` · `serve` | statik web kataloğu |
| `report` · `usage` · `context` | envanter, gerçekte ne kullanılıyor, context bütçesi |
| `marketplace` | her setup'ı eklenti olarak dışa aktarır |
| `profile` · `project` · `env` · `lock` · `version` | proje profilleri, ortam snapshot'ları, lockfile, sürüm kontrolü |

Tüm komutlar, bayraklar ve çıkış kodları: [Komutlar](docs/reference.tr.md#komutlar).

### Desteklenen araçlar

| Araç | Skill'ler | Agent'lar | MCP sunucuları | Hook'lar |
|---|---|---|---|---|
| Claude Code (`claude`) | ✓ | ✓ | ✓ | ✓ |
| Codex (`codex`) | ✓ | ✓ | ✓ | ✓ |
| Cursor (`cursor`) | ✓ | — | ✓ | ✓ |
| opencode | ✓ | ✓ | — | yalnız metadata |
| pi | ✓ | — | — | yalnız metadata |
| GitHub Copilot (`copilot`) | ✓ | — | — | — |

Özel araçlar `~/.wise-skill-hub/config.json` içine eklenebilir. Skill linkleri Windows'ta junction (yönetici hakkı gerekmez), macOS ve Linux'ta symlink kullanır. Ayrıntılar: [Desteklenen harness'lar](docs/reference.tr.md#desteklenen-harnesslar).

## Kurulum

```bash
npm i -g wisehub    # npm paketi: `wisehub` komutunu PATH'e ekler
npx -y github:canozturk88/wisehub --help   # kurmadan çalıştırın
```

Sürüm sabitlemek için `wisehub@1.24.0` ya da `github:canozturk88/wisehub#v1.24.0`. `wsh` kısa bir takma addır; eski `wise-skill-hub` komutu da çalışmaya devam eder: durum dizini (`~/.wise-skill-hub/`), yedek klasörleri ve `WISE_SKILL_HUB_*` değişkenleri adlarını korur, mevcut kurulumlar taşıma gerektirmeden çalışır.

## Agent'ına wisehub'ı öğret

wisehub, birlikte gelen bir agent skill'i ile gelir. Hub'ına bir kez kurulunca Claude Code, Codex, Cursor ya da opencode wisehub'ı senin yerine çalıştırır: "skill'lerim güncel mi?", "diğer bilgisayarımda ne var?", "bu bilgisayarı Mac'im gibi ayarla".

```bash
wisehub skill install --apply
```

Günlük dille sor. Skill önce raporu gösterir; bir şeyi yalnız sen onayladıktan sonra değiştirir. wisehub'ı yükselttikten sonra aynı komutu yeniden çalıştır; skill'i günceller.

## Sık sorulan sorular

**GitHub şart mı?**
Hayır. Hub, bilgisayarlarınızın erişebileceği herhangi bir Git deposudur: GitHub, GitLab, Bitbucket, kendi sunucunuz ya da yerel bir bare depo. Özel depo olur — push etmediğiniz hiçbir yere hiçbir şey yayınlanmaz.

**Skill'lerim zaten bir aracın kendi klasöründe duruyor.**
Bir kez hub'a kopyalayın — örneğin `cp -R ~/.claude/skills/* ~/.agents/skills/` — ve `wisehub sync` çalıştırın: özdeş kopya hub'a bir linke dönüşür. Hub'dan farklı olan kopyalar raporlanır, asla üzerine yazılmaz.

**Token'larım ve API anahtarlarım nereye gidiyor?**
Hiçbir yere. Makine durumları ad, sayım ve hash taşır; `mcp export` her secret'ı `${VAR}` yer tutucusuna çevirir; rapor bir tanımın ihtiyaç duyduğu değişkenlerin *adlarını* listeler, değerlerini asla.

**Arka planda çalışıyor mu, telemetri gönderiyor mu?**
Hayır ve hayır. Her pull ve push açık bir komuttur; telemetri yoktur. Tek ağ erişimi için yukarıdaki "Varsayılan olarak güvenli" bölümüne bakın.

**İki kopya farklıysa ne olur?**
Rapor skill'i "Farklı — karar gerekli" altında listeler ve hiçbir şeyi değiştirmez. Hangi kopyanın kalacağına karar verin ya da `wisehub machine sync <hedef> --force --apply` ile diğer bilgisayarın kopyasını alın.

**Bir şeyi nasıl geri alırım?**
`wisehub backup undo` son günlüklü işlemi geri yükler; `wisehub snapshot` hub'ın tamamını kaydeder ve geri yükler. `machine sync` asla bir şey silmez.

**Hangi hub'ı kullanmalıyım — `~/.agents` mı, Git-backed mi?**
İkisi de aynı depoyu paylaşır. Varsayılan `~/.agents` hub'ında `--repo` verirsiniz (ya da `machine.repo` ayarlarsınız) ve `machine pull` eksiksiz raporu gösterir; `--apply` ardından depodaki skill'leri, agent'ları, MCP sunucularını, setup'ları ve katalog girdilerini hub'ınıza kopyalar. `wisehub init <hub-url>` ile hub *bizzat* deponun klonudur: içerik `git pull` ile gelir ve `wisehub sync` onu araçlarınıza bağlar. Ayrıntılar: [İki hub modu](docs/reference.tr.md#i%CC%87ki-hub-modu).

## Dokümantasyon

| Nerede | Ne bulursunuz |
|---|---|
| [Eksiksiz referans](docs/reference.tr.md) | tüm komutlar ve bayraklar, yapılandırma, setup'lar, registry ve dashboard, imzalama, platform notları |
| [Makineler (eşleştirme)](docs/reference.tr.md#makineler-eşleştirme) · [MCP dışa aktarımı](docs/reference.tr.md#mcp-dışa-aktarımı-mcp-export) | eşleştirme ayrıntıları: güvenlik kapısı, `machine.exclude`, satır sonları, hub modları |
| [Yapılandırma](docs/reference.tr.md#yapılandırma) · [Şirket kurulumu](docs/reference.tr.md#şirket-kurulumu-onboarding) | kullanıcı config'i, `hub.json`, `init <hub-url>`, depo yapısı |
| [Setup'lar](docs/reference.tr.md#setuplar-tavsiye) · [Registry](docs/reference.tr.md#registry-registry) | öneriler, katalog metadata'sı, dashboard, API, yayınlama, imzalama |
| [Yedekleme ve geri alma](docs/reference.tr.md#yedekleme-ve-geri-alma) · [Platform notları](docs/reference.tr.md#platform-notları) | yedekler, günlük, geri alma; Windows / macOS / Linux ayrıntıları |
| [Test](docs/reference.tr.md#test) · [Sürüm çıkarma süreci](docs/reference.tr.md#sürüm-çıkarma-süreci-bakımcılar) | `npm test`, CI matrisi, sürümler nasıl çıkar |
| [Değişiklik günlüğü](CHANGELOG.md) · [Proje sitesi](https://canozturk88.github.io/wisehub/) · [Sorunlar](https://github.com/canozturk88/wisehub/issues) | ne değişti, web genel bakışı, hata bildirimi |

## Lisans

MIT — bkz. [LICENSE](LICENSE).

## Politikalar

- `apply` ve geçişler kullanıcı tarafından elle çalıştırılır: önce rapor, onay, sonra eylem.
- Hub'daki halinden farklılaşan skill kopyasının ("drift") üzerine asla otomatik yazılmaz — yalnız raporlanır.
- wisehub yalnız kendi yönettiğine dokunur. Klasörünü kendi yöneten skill'ler (varsayılan `aso`, `ego-browser`; liste config'deki `protected` ile genişletilir) ve hub'ın dışına işaret eden linkler — başka araçlar ya da elle oluşturulanlar — olduğu gibi bırakılır. Tek istisna ölü linklerdir: `sync` bunları kaldırır ya da hub'da skill varsa onarır.
