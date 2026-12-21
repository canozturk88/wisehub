---
name: wise-skill-hub
description: Kodlama ajanı harness'larının (Claude Code, opencode, pi, Codex, Cursor, Copilot) skill hub'ını senkronlar, güncellemeleri kontrol eder, setup'ları (skill + agent + MCP) listeler/kurar ve projeye göre setup önerir. Skill güncellemesi/senkronu, "skill'lerim güncel mi", "skill'leri eşitle", "setup kur", "bu projeye ne lazım" denildiğinde kullan.
---

# wise-skill-hub

> Türkçe sürüm. English: [SKILL.md](SKILL.md).

`wise-skill-hub` CLI'ı Bash üzerinden çalıştırılır. Hub = `~/.agents/skills` (kişisel/legacy) veya şirket hub'ı (`~/.wise-skill-hub/hub`, config'e göre).

`wise-skill-hub` komutu PATH'te değilse aynı komutları `npx -y github:canozturk88/wise-skill-hub <komut>` ile çalıştır (depo public olmalıdır; npm yayını gerekmez).

## Komutlar

| Komut | Ne yapar | Ne zaman |
|---|---|---|
| `wise-skill-hub report` | Envanter matrix'i + drift/öksüz/kırık bulguları | Durum görmek için |
| `wise-skill-hub doctor [--strict] [--json]` | Statik, salt-okunur hub sağlık raporu (skill, agent, MCP, setup; skor/grad + issue'lar) | "Hub'ım sağlıklı mı?" sorusunda veya hub düzenlemeleri öncesi/sonrası |
| `wise-skill-hub mcp list [--json]` | Hub MCP tanımlarını listeler (transport, komut/redakte URL, yalnız ortam değişkeni adları — değerler asla gösterilmez) | Tanımlı MCP sunucularını görmek için |
| `wise-skill-hub mcp doctor [--json]` | Statik MCP sağlık raporu (hub tanımları + etkin harness config'leri; çevrimdışı, süreç başlatmaz) | Hub düzenlemeleri öncesi/sonrası MCP kurulumunu doğrulamak için |
| `wise-skill-hub mcp test <ad> [--live] [--timeout <ms>] [--json]` | Tek hub MCP sunucusunu test eder: varsayılan statik kontrol; `--live` `initialize` + `tools/list` çalıştırır (secret-güvenli) | Tek MCP sunucusunu doğrulamak için; **`--live` yalnız kullanıcı isteği/onayıyla** |
| `wise-skill-hub hooks list [--json]` | Hub hook tanımlarını (`hooks/*.json`) ve doğrulama hatalarını listeler | Yönetilen hook'ları incelemek için |
| `wise-skill-hub hooks status [--harness <id>] [--json]` | Harness başına kurulu/eksik hook kayıtlarını gösterir (salt-okunur) | Hook sapmasını kontrol etmek için |
| `wise-skill-hub hooks install [ad...] [--harness <id>] [--apply] [--json]` | Varsayılan **önizleme**; `--apply` hook config'lerini yedek + durum takibiyle yazar (Claude/Codex/Cursor) | **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub hooks remove [ad...] [--harness <id>] [--apply] [--json]` | Varsayılan **önizleme**; `--apply` birebir hub kayıtlı hook'ları kaldırır | **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub security scan [--strict] [--json]` | Hub içeriğinde statik risk deseni taraması (skill, agent, MCP tanımları; secret-güvenli, salt-okunur, çevrimdışı; bulgular sezgisel, garanti değil) | "Hub'ım güvenli mi?" sorusunda veya hub içeriğini paylaşmadan önce |
| `wise-skill-hub snapshot create [etiket] [--json]` | Hub içeriğinin yerel anlık görüntüsü (manifest + içerik, `~/.wise-skill-hub/snapshots/<id>/` altında; ağ yok, süreç yok) | Riskli hub düzenlemeleri öncesi |
| `wise-skill-hub snapshot list [--json]` | Yerel snapshot'ları listeler (en yeni önce) | Snapshot seçmek için |
| `wise-skill-hub snapshot show <id> [--json]` | Bir snapshot manifestini ve özetini gösterir | Snapshot'ı incelemek için |
| `wise-skill-hub snapshot diff [<id>] [--json]` | Bir snapshot'ı (varsayılan: en yeni) güncel hub ile karşılaştırır | Snapshot'tan bu yana ne değiştiğini görmek için |
| `wise-skill-hub snapshot verify <id> [--json]` | Snapshot içeriğini manifestine göre doğrular (problem varsa çıkış 1) | Snapshot'a güvenmeden/geri yüklemeden önce |
| `wise-skill-hub snapshot restore <id> [--apply] [--json]` | Varsayılan **önizleme**; `--apply` farklı dosyaları yedekleyip yazar (fazla hub dosyalarını asla silmez) | **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub check` | Salt-rapor güncelleme kontrolü (GitHub API + npm) | "Güncel mi?" sorusunda |
| `wise-skill-hub sync` | Hub→ajan senkronu (eksik link, kopya→link) | Senkron bozulduğunda |
| `wise-skill-hub apply [--update <id>] [isim...]` | Güncellemeleri UYGULAR (skill güncellemesi ve `--update <id>` ile yapılandırılmış güncelleyici) | **Yalnız kullanıcı onayıyla** |
| `wise-skill-hub setup list [--refresh] [--source <ad>]` | Hub + kaynaklardaki setup'ları listeler (`--refresh` kaynakları git ile günceller) | Setup keşfi |
| `wise-skill-hub setup show <ad>` | Setup içeriği + kurulum önizlemesi (salt-önizleme) | Kullanıcı bir setup'ı incelemek istediğinde |
| `wise-skill-hub setup install <ad> [--apply] [--locked]` | Varsayılan **önizleme**; `--apply` yazar (skill/agent/MCP; JSON veya Codex TOML config, backup, lockfile, sonunda sync); `--locked` tam `hub.lock.json` eşleşmesi ister ve uyuşmazlıkta yazmayı reddeder | **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub setup publish <dosya>` | Setup dosyasını doğrulayıp hub'a `setups/<ad>.json` olarak kopyalar | Kullanıcı setup yayınlamak istediğinde |
| `wise-skill-hub scan [dizin] [--json]` | Projeyi tarar, teknoloji etiketleri + önerilen setup'ları raporlar (salt-okunur, ağsız) | "Bu projeye ne lazım?" sorusunda |
| `wise-skill-hub site [--out <dizin>]` | Hub içeriğinden tek dosyalık statik HTML web kataloğu üretir (default: `./wise-skill-hub-site`) | Kataloğu paylaşmak için (GitHub Pages/intranet) |
| `wise-skill-hub serve [--port <port>]` | Kataloğu yalnız `127.0.0.1` üzerinde yerelde sunar (salt-okunur, default port 4173) | Kataloğa tarayıcıdan bakmak için |
| `wise-skill-hub version [--json]` | CLI sürümünü yazdırır ve `hub.json` `minCliVersion` uyumluluğunu kontrol eder (katı `X.Y.Z`; uyumsuz/geçersizde çıkış 1) | Sürüm bildirmeden önce veya hub en düşük CLI sürümü istediğinde |
| `wise-skill-hub deps list [--json]` | İsteğe bağlı `skills/<ad>/deps.json` bildirimlerini listeler | Bildirilen skill bağımlılıklarını görmek için |
| `wise-skill-hub deps check [--strict] [--json]` | Hub başvuruları, döngüler, PATH komutları ve env değişkeni adlarını salt-okunur denetler (`--strict` uyarılarda da başarısız; env değerleri asla yazdırılmaz) | Hub düzenlemeleri öncesi/sonrası veya eksik bağımlılıkları ayıklarken |
| `wise-skill-hub deps tree <skill> [--json]` | Bir skill'in geçişli bağımlılıklarını gösterir (eksik, döngü veya geçersiz dosya çıkış 1) | Bir skill'in neye ihtiyacı olduğunu incelemek için |
| `wise-skill-hub profile list [--json]` | Proje profillerini listeler (`profiles/*.json`; geçerli ve geçersiz) | Hub'daki proje arketiplerini keşfetmek için |
| `wise-skill-hub profile show <ad> [--json]` | Bir profili ve eksik hub referanslarını gösterir | Önermeden önce profili incelemek için |
| `wise-skill-hub profile match [dizin] [--json]` | Projenin algılanan etiketlerini hub profilleriyle eşleştirir (salt-okunur, çevrimdışı) | "Bu projeye hangi profil uyar?" sorusunda |
| `wise-skill-hub profile create <ad> [dizin] [--apply] [--json]` | Projeden profil yakalar (varsayılan **önizleme**; `--apply` yedekleyerek yazar) | **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub eval [skill...] [--min-score <n>] [--model <ad[,ad...]>] [--scenarios] [--json]` | Statik skill kalite rubriği (0–100 skor, A–F notu; `--min-score` altında kalan skill varsa çıkış 1); `--model` env endpoint'i üzerinden isteğe bağlı OpenAI uyumlu model incelemesi ekler; `--scenarios` `scenarios.json` davranışsal senaryolarını çalıştırır; virgülle ayrılmış modeller karşılaştırılır ve `bestModel` yazdırılır | Skill kalitesini puanlamak veya kapı olarak kullanmak istendiğinde; **`--model`/`--scenarios` yalnız kullanıcı isterse** |
| `wise-skill-hub registry index [--json]` | Makine-okunur registry kataloğunu yazdırır (salt-okunur) | Katalog verisini dışa aktarmak/paylaşmak veya CI beslemek için |
| `wise-skill-hub registry serve [--port <port>]` | Katalog portalını, `/dashboard`'ı ve JSON API'sini `127.0.0.1` üzerinde sunar (varsayılan port 4180; token'lı yayınlama yalnız `WISE_SKILL_HUB_REGISTRY_TOKEN` tanımlıysa) | Registry'yi yerelde taramak veya sorgulamak için |
| `wise-skill-hub lock [--apply] [--json]` | Skill sürümleri + içerik hash'leriyle `hub.lock.json` oluşturur/günceller (varsayılan **önizleme**) | Hub değişiklikleri öncesi/sonrası; **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub outdated [--upstream] [--json]` | Hub skill'lerini `hub.lock.json` ile karşılaştırır (sapmada çıkış 1); `--upstream` isteğe bağlı ağ üzerinden GitHub/npm kontrolü ekler | Kaydedilmemiş hub değişikliklerini veya upstream güncellemelerini görmek için |
| `wise-skill-hub env snapshot [--json] [--out <dosya>]` | Secret içermeyen AI harness ortam snapshot'ı alır (yalnız adlar; isteğe bağlı dosyaya yazar) | Makineleri karşılaştırmak veya aktif ortamı denetlemek için |
| `wise-skill-hub env compare <dosya> [<dosya2>] [--json]` | İki ortam snapshot'ını veya bir snapshot'ı güncel ortamla karşılaştırır (salt-okunur) | Makineler/snapshot'lar arasında ne değiştiğini görmek için |
| `wise-skill-hub project detect [dizin] [--json]` | Proje etiketlerini, eşleşen profilleri ve yerel `.wise/profile.json`'ı tespit eder (salt-okunur) | Projenin AI ortam uyumunu incelemek için |
| `wise-skill-hub project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]` | Hub profilinden `.wise/profile.json` yazar (varsayılan **önizleme**; `--apply` yedekleyip yazar; `--install` profil setup'larını da kurar; `--locked` tam lock eşleşmesi ister) | **`--apply` yalnız kullanıcı onayıyla** |
| `wise-skill-hub project report [dizin] [--json]` | Proje etiketleri, yerel profil, hub profili (eksik referanslarla) ve önerilen setup'ları raporlar (salt-okunur) | Proje profil sağlığını incelemek için |

## Kurallar

1. `apply`, migration (`sync`'in `move` action'ları) ve `setup install --apply` kullanıcı onayı olmadan ÇALIŞTIRILMAZ.
2. Önce `check`/`report`/`sync --dry-run`/`setup show`/`setup install` (önizleme) ile durum raporlanır, kullanıcı onaylar, sonra uygulanır.
3. Proje önerisi için `wise-skill-hub scan --json` çalıştırılır; sonuç (tespit edilen etiketler + önerilen setup'lar ve eşleşen etiketler) kullanıcıya özetlenir, kurulum için onay istenir; onaydan sonra `setup install <ad> --apply` çalıştırılır.
4. `setup list --refresh` dışında setup komutları (`list`/`show`/`install`/`publish`) ve `scan` ağa çıkmaz; önbellekte olmayan kaynak uyarı satırı basar (çökmemesi normaldir). `scan` `.env*` dosyalarını okumaz.
5. DRIFT uyarısı (kopya ≠ hub) görünürse üzerine yazma — kullanıcıya bildir.
6. Korunan isimler (`aso`, `ego-browser` gibi `protected`) ve yabancı/local symlink'lere `setup install --apply` dahil dokunulmaz; bunlar raporda atlama satırı olarak görünür.
7. Çıkış kodu 0 = tamam; 1 = başarısız action var (çıktıdaki ✗ satırlarını göster). Önizleme komutları 0 döner.
8. `site` statik çıktıyı yalnız `--out` dizinine yazar; çıktıyı paylaşmak için (GitHub Pages/intranet) kullanılır. `serve` salt-okunur ve yalnız `127.0.0.1` üzerinde dinler; hiçbir dosyaya yazmaz.
9. Tarayıcıdan katalogda metin araması + tag filtresi çalışır; setup kartındaki `wise-skill-hub setup install <ad>` komutu kopyalanabilir.
10. `doctor` salt-okunur ve çevrimdışıdır (dosya yazmaz, `.env*` okumaz); makine-okunur özet için `wise-skill-hub doctor --json` (ve `harnesses --json`) çalıştır (skor, grad, issue'lar; hata varsa veya `--strict` ile uyarı varsa çıkış 1).
11. `mcp list`, `mcp doctor` ve `mcp test` (`--live` olmadan) statik ve çevrimdışıdır (süreç başlatmaz, ağa çıkmaz). `mcp test --live` yapılandırılmış MCP komutunu başlatır veya HTTP ile bağlanır — yalnız kullanıcı istediğinde/onayladığında çalıştır. Env/header değerlerini ve sunucu stderr'ini asla yazdırma (env yalnız adıyla görünür); prob hataları secret'ları `***` yapar ve URL'ler redakte edilir. `--timeout <ms>` pozitif tam sayı olmalıdır (varsayılan 10000).
12. `security scan` salt-okunur, statik ve çevrimdışıdır (dosya yazmaz, `.env*` okumaz; gizli/symlink/binary/büyük dosyalar atlanır). Bulgular sezgisel göstergelerdir, güvenlik garantisi değildir. Bulguları kullanıcıya özetle (önem, kod, dosya:satır) ve otomatik düzeltme yapma. Secret'lar çıktıda asla görünmez (yalnız alan adları/kodlar).
13. Snapshot'lar yalnız yereldir: `~/.wise-skill-hub/snapshots/` altında saklanır (ağ yok, süreç yok); gizli dosyalar (kök `hub.json`/`.skill-lock.json` hariç), symlink/junction'lar ve `.git` atlanır. `snapshot restore <id>` varsayılan olarak yalnız önizlemedir — önizlemeyi kullanıcıya göster ve `snapshot restore <id> --apply` komutunu ancak kullanıcı onayıyla çalıştır. `--apply` fazla hub dosyalarını silmez; korunan isimleri, symlink'leri ve düzenli dosya olmayan hedefleri atlar; bozuk snapshot hiçbir şey yazılmadan reddedilir.
14. `deps check` ve `deps tree` salt-okunur ve statiktir; hiçbir şey kurmaz veya çalıştırmaz (`.env*` dosyalarını da okumaz). Ortam değişkenleri yalnız adıyla kontrol edilir — env değerleri insan çıktısında veya JSON'da asla yazdırılmaz. `version`, `hub.json` `minCliVersion` bozuk veya CLI'dan yeni olduğunda çıkış 1 döner (yalnız katı `X.Y.Z`; semver aralığı yok). Bağımlılıklar `skills/<ad>/deps.json` ile isteğe bağlıdır; otomatik kurulum yoktur. Symlink/junction veya düzenli dosya olmayan `deps.json` dosyaları atlanır ve hiç okunmaz.
15. `profile list`, `profile show` ve `profile match` salt-okunur ve çevrimdışıdır. `profile create` varsayılan olarak yalnız önizlemedir — önizlemeyi göster ve `profile create <ad> [dizin] --apply` komutunu ancak kullanıcı onayıyla çalıştır. `--apply` symlink hedeflerini reddeder ve farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/hub/profiles/` altına yedekler. Symlink/junction veya düzenli dosya olmayan profil dosyaları yok sayılır.
16. `eval` salt-okunur, statik ve çevrimdışıdır (deterministik rubrik; LLM yok, ağ yok). İsteğe bağlı kalite kapısı olarak `--min-score <n>` kullan; bilinmeyen skill adları veya geçersiz eşikler çıkış 1 döner.
17. `registry index` ve `registry serve` yalnız `127.0.0.1`'e bağlanır (asla dışarıya açma). API, sunucu ortamında `WISE_SKILL_HUB_REGISTRY_TOKEN` tanımlı değilse salt-okunurdur; token varsa `POST /api/v1/publish/setup|profile` `Authorization: Bearer <token>` gerektirir. Token'ı asla yazdırma veya dashboard'da gösterme; yayınlama yerel hub'a yazılır ve onay izi Git/GitHub PR'larında kalır. Registry çıktısı env/header değerleri içermez.
18. `lock` varsayılan olarak yalnız önizlemedir — `lock --apply` komutunu ancak kullanıcı onayıyla çalıştır; `hub.lock.json` yazar (symlink/düzenli olmayan hedefleri reddeder). `outdated` salt-okunur, çevrimdışıdır ve sapmada çıkış 1 döner; `outdated --upstream` yalnız açıkça istendiğinde ağı kullanır (GitHub commit + npm sürümleri; sapma, upstream güncellik veya upstream hatasında çıkış 1). `setup install --locked` tam `hub.lock.json` uyumluluğu ister ve `lock-missing`/`lock-invalid`/`lock-mismatch` durumunda tüm yazımları reddeder.
19. `env snapshot`/`env compare` secret içermez: yalnız adlar kaydedilir; env değerleri, header değerleri, URL'ler ve kimlik bilgileri asla toplanmaz/yazdırılmaz. `--out` yalnız kullanıcı istediğinde snapshot dosyası yazar; `env compare` salt-okunurdur.
20. `project detect`/`project report` salt-okunur ve çevrimdışıdır. `project apply` varsayılan olarak yalnız önizlemedir - önizlemeyi göster ve `--apply` komutunu ancak kullanıcı onayıyla çalıştır; `--apply` symlink `.wise`/profil yollarını reddeder ve farklı mevcut dosyayı yedekler. `--install` profil setup'larını setup-install üzerinden planlar/uygular (önizleme hiçbir şey yazmaz; eksik setup yazımdan önce başarısız olur; `--locked` yazımdan önce birleşik lock kontrolü yapar); JSON `install` action'ları sanitizedır ve açılmış env/header değeri içermez.
21. `eval --model <ad>` ve `--scenarios` ağı kullanır: SKILL.md (ve isteğe bağlı `scenarios.json` prompt'ları) `WISE_SKILL_HUB_EVAL_ENDPOINT` içindeki OpenAI uyumlu endpoint'e gönderilir (isteğe bağlı `WISE_SKILL_HUB_EVAL_API_KEY`). Yalnız kullanıcı istediğinde çalıştır; API anahtarını veya endpoint query'sini asla yazdırma. Virgülle ayrılmış modeller karşılaştırma için sıralı çalışır; senaryo dosyaları değerlendirme fikstürüdür (güvenlik taraması/kullanılmayan dosya kontrolünden hariç). Endpoint yoksa, herhangi bir model incelemesi başarısızsa veya atlanmayan herhangi bir senaryo başarısız/hatalıysa çıkış 1 döner.
22. `harnesses --json` bilgilendirici bir `hooks` yetenek tanımlayıcısı içerir; yalnız metadata'dır, hook kurulumu değildir. `deps` sürüm aralıkları (`skillRanges`) ve SKILL.md `version: X.Y.Z` statik ve salt-okunur doğrulanır.
