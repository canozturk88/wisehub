# wisehub — Proje Raporu

**Sürüm:** 1.18.1 · **Lisans:** MIT · **Platformlar:** Windows, macOS, Linux · **Çalışma ortamı:** Node.js ≥ 22, sıfır npm bağımlılığı

## Yönetici özeti

wisehub, AI kodlama ortamlarını ekip ölçeğinde yönetmek için geliştirilmiş bir komut satırı aracıdır. Skill'leri, agent tanımlarını, MCP sunucu yapılandırmalarını ve önerilen "setup" paketlerini tek bir Git tabanlı hub deposunda merkezileştirir; ardından bunları geliştiricilerin kullandığı kodlama harness'larına dağıtır: Claude Code, opencode, pi, Codex, Cursor, GitHub Copilot veya özel harness'lar.

Şirketler ve yazılım departmanları için tasarlanmıştır: AI araçları için tek bir şirket içi doğruluk kaynağı oluşturur. Yeni bir geliştirici yalnızca bir depo adresi alır, tek komut çalıştırır ve şirketin önerdiği ortamı makinesine kurar. Güncellemeler Git üzerinden akar (`hub pull`), öneriler incelenebilir ve sürümlenebilir; her kurulum önizlenir, yedeklenir ve geri alınabilir.

## Çözdüğü problem

AI kodlama asistanlarının skill ve araç ekosistemi parçalıdır:

- Her harness skill, agent ve MCP yapılandırmalarını farklı dizinlerde ve farklı biçimlerde saklar.
- Geliştiriciler makineler arasında (ör. Mac ve Windows) birbirinden sapan kişisel kopyalar tutar.
- Ekiplerin önerilen skill, agent ve MCP sunucularını paylaşacağı, incelenebilir bir dağıtım yolu yoktur.
- Elle kurulum hataya açıktır: mevcut yapılandırmaların ezilmesi, symlink'lerin bozulması veya özelleştirmelerin kaybolması.

wisehub bunu hub merkezli bir model, adaptör tabanlı harness desteği ve güvenlik öncelikli komut tasarımıyla çözer.

## Neler yapıyor?

### 1. Tek hub, çoklu harness

- Hub bir dizindir (kişisel/legacy `~/.agents/skills` veya `~/.wise-skill-hub/hub` altına klonlanan şirket hub'ı).
- Skill'ler her etkin harness'a bağlanır: Windows'ta junction (yönetici izni gerekmez), macOS/Linux'ta symlink; bağlantı kurulamazsa kopyalama.
- Yerleşik harness adaptörleri: `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot`; özel harness'lar kendi dizinleriyle yapılandırılabilir.
- `sync` görünürlüğü zorlar: eksik linkleri oluşturur, özdeş kopyaları linke çevirir, hub dışındaki kopyaları hub'a taşır, ölü linkleri temizler ve drift'i üzerine yazmadan raporlar.

### 2. Güncelleme kontrolü ve kontrollü güncelleme

- `check`, güncelliği geçmiş skill'leri (lockfile ile GitHub commit tarihi/SHA karşılaştırması) ve yapılandırılmış sürümlü araçları (generic `updates` haritası ve npm üzerinden) salt-okunur raporlar.
- `apply`, hub'ı yedekler, legacy hub kökünde skills CLI güncellemesini çalıştırır (şirket hub'ında atlar), `--update <id>` ile yapılandırılmış güncelleme komutunu çalıştırır ve yeniden senkronlar.
- `hub pull`, şirket hub'ını `git pull --ff-only` ile günceller ve senkronlar.
- `report`, envanter matrisi (skill × harness) ile drift, öksüz, kırık link ve hub'sız skill bulgularını yazdırır.

### 3. Katmanlı yapılandırma ve güvenli varsayılanlar

- İki katman: kullanıcı config'i (`~/.wise-skill-hub/config.json`) ve şirket hub config'i (`<hubRoot>/hub.json`); CLI bayrakları her zaman önceliklidir.
- Skalar alanlar override eder; `protected` birleşimdir; `updates` anahtar bazında birleşir; `setupSources` tekilleştirilir; `defaultSetups` hub'dan gelir.
- Legacy mod: kullanıcı config'i yoksa davranış geriye uyumludur (kişisel hub `~/.agents`, üç eski ajan etkin, Türkçe mesajlar).
- Geçersiz JSON veya desteklenmeyen `lang` sessizce yok sayılmaz — net hata ve çıkış kodu 1.

### 4. Tek komutla şirket kurulumu (onboarding)

```bash
npx -y github:canozturk88/wisehub init <hub-url>
```

- Şirket hub'ını klonlar, kullanıcı config'ini yazar, kurulu harness'ları tespit eder, senkron planını önizler ve onay sonrası uygular (otomasyon için `--yes`).
- Mevcut kişisel hub (`~/.agents`) değiştirilmez; mevcut config'in üzerine yazılmaz.
- `hub.json` içindeki `defaultSetups` önizlenir ve onay sonrası kurulur.
- `--dir`, `--harnesses a,b`, `--lang tr|en` desteklenir.

### 5. Tavsiye katmanı: setup'lar

Setup, skill + agent + MCP sunucularından oluşan adlandırılmış bir tavsiye paketidir:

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

Komutlar: `setup list [--refresh] [--source]`, `setup show`, `setup install [--apply] [--locked]`, `setup publish`.

- **Varsayılan önizleme:** `setup install` `--apply` olmadan hiçbir şey yazmaz.
- **Skill kurulumu:** eksik öğeler hub'a kopyalanır; aynı içerikli öğeler atlanır; farklı hub öğeleri yedeklenip üzerine yazılır; korunan isimlere ve yerel symlink'lere dokunulmaz.
- **Agent kurulumu:** kanonik Markdown tanımları Claude/opencode tarzı agent dizinlerine kopyalanır; Codex agent'ları TOML'a dönüştürülür.
- **MCP kurulumu:** JSON yapılandırmaları (`~/.claude.json`, `~/.cursor/mcp.json`) diğer tüm anahtarlar korunarak birleştirilir; Codex MCP sunucuları `~/.codex/config.toml` içine `[mcp_servers.<ad>]` tabloları olarak birleştirilir (stdio: `command`/`args`/`env`; HTTP: `url`/`http_headers`) ve ilgisiz tablolar ile yorumlar korunur. Metadata ayıklanır; `${VAR}` ortam yer tutucuları genişletilir, eksik değişken o yazımı iptal eder (`env-missing`). Bozuk harness config'leri ve güvensiz inline/dotted Codex tanımları asla ezilmez (`mcp-config-invalid`).
- **Kaynaklar:** `setupSources` ile ek Git depoları tanımlanabilir; yalnız `setup list --refresh` ağa çıkar, diğer her şey önbellekten çevrimdışı çalışır.
- **Köken ve lockfile:** setup'tan kopyalanan öğeler `.skill-lock.json` içine `sourceType: "setup"` ile kaydedilir; güncelleme kontrolleri bu girdileri atlar.
- **Lock zorlaması (`--locked`):** geçerli `hub.lock.json` ister ve planlanan `hub-skill-copy`/`hub-skill-overwrite` kaynak parmak izleri/sürümleri dahil sonuç hub'ı kilitli skill'lere karşı simüle eder. Hatalar `lock-missing`, `lock-invalid` veya `lock-mismatch` (`unlocked` eklenen / `missing` silinen / `changed` sürüm veya hash) action'ları üretir, `plan.lockedBlocked` işaretler, önizleme ve `--apply` çıkışını 1 yapar, tüm yazımları (applyInstallPlan dahil) reddeder ve sync'i atlar; lock içeriğiyle eşleşen kaynak skill sapmayı kilitli içeriğe geri getirebilir. Eşleşen lock hub-dışı setup yazımlarına izin verir; locked apply sonrası `outdated` tekrar doğrulanır.
- **Yedekler:** tüm üzerine yazmalar `~/wise-skill-hub-backup-<tarih>/` altına yedeklenir.

### 6. Proje tarama

- `scan [dizin] [--json]`, projenin teknoloji yığınını yalnız dosya adı ve manifest sinyallerinden tespit eder (`package.json`, `tsconfig.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, Dockerfile'lar, Compose dosyaları vb.).
- `.env*` dosyalarını asla okumaz; ağ erişimi yapmaz.
- Tespit edilen etiketler (`node`, `typescript`, `react`, `nextjs`, `react-native`, `expo`, `python`, `dotnet`, `go`, `rust`, `docker`, `github-actions`, `postgres`, `sql`) setup etiketleriyle eşleştirilir; eşleşmeler skora göre sıralanır.
- `--json` ajanlar ve otomasyon için kararlı bir sözleşme döner: `{ detectedTags, recommendations }`.

### 7. Web kataloğu

- `site [--out <dizin>]`, hub içeriğinden kendi kendine yeterli statik bir HTML kataloğu (`index.html`) üretir: gömülü JSON, sunucu-taraflı kartlar, metin araması, etiket filtreleri ve kurulum komutunu tek tıkla kopyalama. CDN veya harici kaynak yoktur.
- `serve [--port]`, aynı kataloğu yalnız `127.0.0.1` üzerinde salt-okunur sunar (yalnız GET/HEAD, varsayılan port 4173, geçersiz/dolu portlar için net hata).
- Çıktı statik barındırmaya (GitHub Pages, intranet) uygundur; örnek GitHub Actions workflow'u README'dedir.
- Hub'dan gelen tüm metinler kaçışlanır (XSS güvenli), gömülü JSON yükü dahil.

### 8. Makineler arası aktarım ve yedekleme

- `export-hub` / `import-hub`, hub ve lockfile'ı taşınabilir bir arşive paketler; fark önizlemesi ve uygulamada yedekleme sunar.
- Yedekleme ve geri alma yolları deterministiktir: `~/wise-skill-hub-backup-<YYYY-MM-DD>/` ve tür bazlı alt dizinler.

### 9. Statik hub sağlık kontrolü (`doctor`)

- `doctor [--strict] [--json]` hub'daki skill, agent, MCP tanımı, setup ve harness uyumunu statik, salt-okunur ve çevrimdışı denetler (dosya yazmaz, `.env*` okumaz; symlink'li öğeler atlanır).
- Toleranslı SKILL.md frontmatter ayrıştırması çok satırlı YAML, tırnaklı değerler, folded/literal bloklar, devam satırları ve CRLF/BOM'u destekler.
- Eksik/geçersiz metadata, kırık relative başvurular, yinelenen skill'ler, kullanılmayan dosyalar (`info`), geçersiz agent/MCP/setup'lar, var olmayan setup başvuruları ve desteklenmeyen harness yetenekleri tespit edilir.
- Deterministik skor `max(0, 100 - 10×hata - 3×uyarı - min(bilgi, 5))` ve grad (A≥90, B≥80, C≥70, D≥60, aksi F); hata veya (`--strict`) uyarıda çıkış 1; `--json` kararlı `{ score, grade, summary, issues }` sözleşmesini sunar.
- `harnesses --json` harness uyumluluk matrisini JSON dizisi olarak sunar.

### 10. MCP sağlığı (`mcp list` / `mcp doctor` / `mcp test`)

- `mcp list [--json]`, hub `mcp/<ad>.json` tanımlarını listeler: transport, komut veya redakte URL, yalnız ortam değişkeni **adları**, açıklama ve başvuran setup'lar. JSON sözleşmesi: `{ servers: [{ name, transport, command, url, envVars, description, referencedBy }] }`.
- `mcp doctor [--json]`, hub MCP tanımları ve etkin harness MCP config'lerini (`claude`/`cursor` JSON, `codex` TOML `~/.codex/config.toml`, özel) kararlı issue kodlarıyla (`mcp.invalid`, `mcp.env-missing`, `mcp.command-not-found`, `mcp.invalid-url`, `mcp.insecure-url`, `mcp.no-description`, `harness.mcp-config-invalid`, `harness.mcp-server-invalid`) statik ve çevrimdışı denetler; durumlar `failed`/`warning`/`healthy`'dir ve herhangi bir sunucu failed ise çıkış 1'dir. JSON sözleşmesi: `{ summary: { healthy, warning, failed, servers }, servers: [{ name, source, transport, status, issues }] }`.
- `mcp test <ad> [--live] [--timeout <ms>] [--json]` aynı statik kuralları tek sunucu için uygular; `--live` (yalnız statik kontrolde hata yoksa) `${VAR}` yer tutucularını genişletip sunucuyu stdio NDJSON veya Streamable HTTP (JSON/SSE, `Mcp-Session-Id`) üzerinden `initialize` + `tools/list` ile problar; başarısızlıkta `mcp.live-failed` ekler. `--timeout` pozitif tam sayı milisaniye olmalıdır (varsayılan 10000). JSON sözleşmesi: `{ name, source: "hub", transport, status, issues, live: { ok, tools } | null }`.
- **Secret-güvenli:** env/header değerleri ve sunucu stderr'i asla yazdırılmaz; env yalnız adıyla görünür, URL'ler redakte edilir (userinfo/query/fragment yok) ve prob hatalarındaki bilinen hassas değerler (uzunluk ≥ 3) `***` olarak maskelenir. Statik komutlar hiçbir soket açmaz veya süreç başlatmaz; yalnız `mcp test --live` yapılandırılmış sunucuyu çalıştırır ya da HTTP isteği yapar.

### 11. Güvenlik taraması (`security scan`)

- `security scan [--strict] [--json]`, hub içeriğini (`skills/` ve `agents/` özyinelemeli + `mcp/*.json`) riskli desenlere karşı statik olarak tarar: yıkıcı komutlar, uzaktan kod çalıştırma, kimlik bilgisi erişimi, veri sızdırma, prompt enjeksiyonu (yalnız skill/agent), sabit kodlanmış secret'lar, şüpheli URL'ler, gizli ortam değişkeni okumaları ve düz HTTP URL'leri.
- Salt-okunur, çevrimdışı ve sezgiseldir: dosya yazmaz, `.env*` okumaz; gizli öğeleri, symlink'leri, binary dosyaları ve 512 KB üstü dosyaları atlar; bulgular güvenlik garantisi olmadığı için insan çıktısında ve JSON `disclaimer` alanında uyarı basar.
- Bulgu şekli `{ severity, code, file, line, message }`; sıralama high→medium→low, file, line, code; `--json` sözleşmesi `{ summary: { high, medium, low, filesScanned }, findings, disclaimer }`.
- Çıkış kodu herhangi bir high bulguda 1; `--strict` ile herhangi bir medium bulguda da 1; low asla başarısız etmez.
- Secret-güvenli: mesajlar eşleşen token, secret değeri veya URL içermez; MCP literal secret'larında yalnız alan adı görünür ve `${VAR}` yer tutucuları secret sayılmaz.

### 12. Hub anlık görüntüleri (`snapshot`)

- `snapshot create [etiket] [--json]`, `snapshot list [--json]`, `snapshot show <id> [--json]`, `snapshot diff [<id>] [--json]`, `snapshot verify <id> [--json]` ve `snapshot restore <id> [--apply] [--json]` yerel snapshot'lar üzerinde çalışır: `~/.wise-skill-hub/snapshots/<id>/` (`manifest.json` + `content/`), hub Git deposunun dışında. Ağ erişimi yoktur ve süreç başlatılmaz.
- **Kapsam:** `skills/`, `agents/`, `mcp/`, `setups/` ve `profiles/` özyinelemeli olarak ve kök `hub.json`, `.skill-lock.json` ve `hub.lock.json`; gizli (`.`) girdiler (bu kök dosyalar hariç), symlink/junction'lar ve `.git` atlanır; binary dosyalar byte-byte kopyalanır.
- **Manifest:** `{ version: 1, id, createdAt, label, summary: { files, bytes, skills }, files: [{ path, size, sha256 }] }`; yollar sıralı POSIX göreli yollardır, SHA-256 küçük harf hex'tir; ID'ler doğrulanan UTC zaman damgalarıdır (`YYYYMMDD-HHMMSS`, çakışmada `-2`…), etiketler trim edilir (en fazla 80 karakter, kontrol karakteri yok). Manifest yolları yüklenirken path traversal'a karşı doğrulanır (yalnız beş kök veya kök dosyalar; mutlak yol, `..`, `.`, boş segment, `\` veya NUL yok) → `SNAPSHOT_INVALID`. Snapshot yükleme/verify ayrıca symlink'li snapshot kökünü, symlink'li snapshot dizinini ve symlink'li ara içerik dizinlerini reddeder.
- **`diff`:** bir snapshot'ı (varsayılan: en yeni) güncel hub ile karşılaştırır; JSON sözleşmesi `{ snapshot, summary: { added, removed, changed, unchanged }, changes: [{ path, status }] }`.
- **`verify`:** manifest'teki her girdinin `content/` altında varlığını, boyutunu ve SHA-256'sını doğrular; JSON sözleşmesi `{ snapshot, ok, checked, problems: [{ path, reason }] }`; herhangi bir problemde çıkış 1.
- **`restore`:** varsayılan olarak önizleme (hiçbir şey yazmaz). `--apply` eksik dosyaları kopyalar, farklı dosyaları üzerine yazmadan önce `~/wise-skill-hub-backup-<tarih>/hub/<göreli yol>` altına yedekler; fazla hub dosyaları asla silinmez; korunan isimler (`skip-protected`), symlink/junction hedefleri (`skip-symlink`) ve düzenli dosya olmayan hedefler (`skip-other`) atlanır; bozuk snapshot'lar hiçbir şey yazılmadan reddedilir. JSON sözleşmesi `{ snapshot, applied, backupDir, summary: { restore, overwrite, skipProtected, skipSymlink, skipOther, unchanged, failed }, changes: [{ path, action }], failures }`.
- **Çıkış kodları:** başarıda `0`; hatalarda (`SNAPSHOT_NOT_FOUND`, `SNAPSHOT_INVALID`, `SNAPSHOT_CORRUPT`, geçersiz id/etiket), verify problemlerinde, restore yazma hatalarında, bilinmeyen alt komut veya eksik `<id>` durumunda ve snapshot yokken `diff` komutunda `1`.

### 13. Bağımlılık bildirimleri ve sürüm (`deps` / `version`)

- İsteğe bağlı `skills/<ad>/deps.json` dış bağımlılıkları `version: 1` ve `skills`, `agents`, `mcp`, `commands`, `env` dizileriyle bildirir (eksik alanlar `[]` olur; diziler tekilleştirilir ve sıralanır). Bilinmeyen alanlar, dizi olmayan değerler, geçersiz adlar ve `1` dışı sürümler reddedilir. Hub adları `[a-z0-9][a-z0-9._-]*` (`..`, `/`, mutlak yollar reddedilir), komutlar `[A-Za-z0-9][A-Za-z0-9._+-]*`, env adları `[A-Za-z_][A-Za-z0-9_]*` desenini kullanır.
- `deps list [--json]` gizli olmayan, symlink olmayan skill dizinlerinde `deps.json` arar; symlink/junction veya düzenli dosya olmayan `deps.json` dosyaları atlanır ve hiç açılmaz/okunmaz; JSON sözleşmesi `{ declarations: [{ skill, file, valid, deps, error }] }` (POSIX göreli `file`).
- `deps check [--strict] [--json]` şemayı ve hub başvurularını (skill'ler, `agents/*.md`, `mcp/*.json`), skill→skill döngülerini (kanonik, tekilleştirilmiş, sıralı), PATH komut varlığını ve env değişkeni varlığını doğrular. Issue şekli `{ severity, code, skill, target, message }`; kodlar `deps.invalid`, `deps.missing-skill`, `deps.missing-agent`, `deps.missing-mcp`, `deps.cycle` (`error`) ve `deps.command-not-found`, `deps.env-missing` (`warn`). JSON sözleşmesi `{ summary: { skillsChecked, declarations, errors, warnings }, issues, ok }`, `ok = errors === 0`; hatalarda veya `--strict` ile uyarılarda çıkış 1.
- `deps tree <skill> [--json]` geçişli bağımlılıkları çözer: tekilleştirilmiş post-order `skills` (kök hariç), birleşik/sıralı `agents`/`mcp`/`commands`/`env`, sıralı `missing: [{ from, type, name }]`, kanonik `cycles: [[...]]` ve `invalid: [{ skill, error }]`. `ok` yalnız üçü de boşsa true olur; çıkış `ok ? 0 : 1`. Geçersiz veya bilinmeyen skill adları (`../evil` dahil) yol çözümünden önce `DEPS_NOT_FOUND` (çıkış 1) ile başarısız olur.
- **Env gizliliği:** ortam değişkenleri yalnız adıyla kontrol edilir ve raporlanır; env değerleri insan çıktısında veya JSON'da asla yazdırılmaz.
- `version [--json]`, `package.json` CLI sürümünü `hub.json` `minCliVersion` ile katı `X.Y.Z` semver kullanarak karşılaştırır (aralık yok); JSON sözleşmesi `{ name, version, node, hub: { minCliVersion, compatible } }`. Eksik/`null` `minCliVersion` uyumludur; bozuk veya daha yeni gereksinimler `compatible: false` ve çıkış 1 üretir; string `minCliVersion` değerleri olduğu gibi korunur, string olmayan ham değerler JSON ile string'e çevrilir.
- **Skill sürümleri + aralıklar:** SKILL.md frontmatter'ında isteğe bağlı `version: X.Y.Z`; `deps.json` `skillRanges` (aynı zamanda `skills` içinde listelenen) skill'leri semver aralıklarına eşler (`^`, `~`, `>=`, `<=`, `>`, `<`, tam sürüm, `*`, boşlukla AND). `deps check` `deps.version-unsatisfied` (`error`) ve `deps.missing-version` (`warn`) ekler; `deps tree` varsa birleşik `skillRanges` içerir.
- **`lock [--apply] [--json]`** `{ version: 1, generatedAt, skills: { <ad>: { version, sha256 } } }` üretir (gizli olmayan düzenli skill dosyaları üzerinden parmak izi); varsayılan önizleme, `--apply` `<hubRoot>/hub.lock.json` yazar (symlink/düzenli olmayan hedefleri reddeder). **`outdated [--json]`** güncel hub'ı `hub.lock.json` ile karşılaştırır; `added`, `removed`, `changed` (sürüm/hash) raporlar; sapmada veya lock yoksa çıkış 1. **`outdated --upstream`** isteğe bağlı ağ kontrolü ekler: kilitli hub skill'lerinin `.skill-lock.json` girdileri (`sourceType: "setup"` hariç) GitHub (`checkUpstream`), yapılandırılmış `updates` araçları `checkUpdate` (npm) ve `catalog.json` GitHub koleksiyon kaynakları `checkCatalogUpstream` (son release/tag vs algılanan yerel sürüm) ile sorgulanır; sonuç `upstream: { skills, tools, collections, summary: { skillsChecked, skillsOutdated, skillErrors, toolsChecked, toolsOutdated, toolErrors, collectionsChecked, collectionsOutdated, collectionErrors, errors }, outdated }` alanını kazanır ve yerel sapma, upstream güncellik veya upstream hatalarında çıkış 1 olur. Varsayılan `outdated` çevrimdışı kalır; `fetch`/`npm` çağırmaz. `check [--json]` aynı kaynakları `hub.lock.json` gerektirmeden raporlar (JSON: `{ lock, tools, collections, collectionSummary, noSource, summary }`); `check` salt-okunur kalır ve tavsiye bulgularla çıkış 0 verir.
- Tüm `deps` ve `version` komutları salt-okunur ve çevrimdışıdır: hiçbir şey kurulmaz veya çalıştırılmaz (`lock --apply` tek yazma işlemidir ve açıktır).

### 14. Proje profilleri (`profile`)

- `profiles/<ad>.json` bir proje arketipi tanımlar: `version: 1`, `name` (dosya adıyla eşleşir), boş olmayan `description`, `scan` etiket sözlüğünden boş olmayan `tags`, isteğe bağlı `setups`/`skills`/`agents`/`mcp` ad dizileri (tekilleştirilir ve sıralanır) ve isteğe bağlı `notes`; bilinmeyen alanlar reddedilir. Gizli, symlink/junction veya düzenli dosya olmayan profil dosyaları atlanır ve hiç okunmaz.
- `profile list [--json]` `{ profiles: [{ name, file, valid, profile, error }] }` döner.
- `profile show <ad> [--json]` `{ profile, missing }` döner; `missing` çözülemeyen `setups`, `skills`, `agents` ve `mcp` referanslarını listeler. Bilinmeyen/geçersiz adlar ve geçersiz profiller çıkış 1 verir.
- `profile match [dizin] [--json]` proje etiketlerini `scan` ile aynı detektörle tespit eder ve en az bir etiketi paylaşan profilleri sıralar (`score`, `exact`, `matchedTags`, `missingTags`, profil alanları): skora göre azalan, tam eşleşmeler önce, sonra ad. Salt-okunur ve çevrimdışı.
- `profile create <ad> [dizin] [--apply] [--json]` algılanan etiketleri ve önerilen setup adlarını yakalar. Varsayılan önizlemedir; `--apply` `profiles/<ad>.json` yazar, farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/hub/profiles/<ad>.json` altına yedekler, symlink hedeflerini reddeder; etiket algılanamazsa veya ad geçersizse çıkış 1 verir. JSON sonucu `{ name, file, applied, backup, profile }`.

### 15. Skill değerlendirmesi (`eval`)

- `eval [skill...] [--min-score <n>] [--json]` hub skill'lerini deterministik ve çevrimdışı bir rubrikle puanlar (LLM yok, salt-okunur): metadata 25, yapı 25, dokümantasyon 20, güvenlik 20 (`security scan` bulgularından skill başına: high −12, medium −6, low −2), netlik 10; toplam 0–100, notlar A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, aksi halde F.
- Skill başına sonuç `{ name, score, grade, dimensions: { metadata, structure, documentation, safety, clarity }, checks: [{ id, passed, points }], error }`; eksik/symlink'li/okunamayan `SKILL.md` 0 alır ve `error: "missing-skill-md"` olur; 1 MB üzeri dosyalar atlanır.
- JSON sözleşmesi `{ skills, summary: { count, average, grades: { A, B, C, D, F } }, minScore }`; konumsal skill adları sonuçları filtreler, bilinmeyen/geçersiz adlar çıkış 1 verir; `--min-score` 0–100 arası tam sayı kabul eder ve seçilen herhangi bir skill altındaysa çıkış 1 verir.
- **İsteğe bağlı model incelemesi:** `--model <ad>` SKILL.md metnini `WISE_SKILL_HUB_EVAL_ENDPOINT` OpenAI uyumlu endpoint'ine gönderir (isteğe bağlı `WISE_SKILL_HUB_EVAL_API_KEY` Bearer, asla yazdırılmaz), `modelReview: { model, ok, score, summary }` ekler (hatalarda `{ model, ok: false, error }`; `http-401`, `invalid-response`, `network-error`, `timeout` gibi kodlar) ve endpoint yoksa veya herhangi bir inceleme başarısızsa çıkış 1 verir. `--model` yoksa ağ kullanılmaz.
- **Davranışsal senaryolar:** `--model <ad> --scenarios` isteğe bağlı `skills/<ad>/scenarios.json` dosyasını okur (`version: 1`, `scenarios: [{ name, prompt, expect?, forbid?, caseSensitive? }]`; tekil ad ≤ 80, prompt ≤ 4000, en az bir expect/forbid string; düzenli symlink olmayan dosya ≤ 256 KB). Her senaryo SKILL.md ajan bağlamı + prompt ile gönderilir; `expect` alt dizelerinin tümü bulunmalı, `forbid` alt dizelerinin hiçbiri bulunmamalıdır (varsayılan büyük/küçük harf duyarsız). Tek model sonucu `modelScenarios: { model, ok, skipped, error, detail?, total, passed, failed, errors, averageScore, scenarios: [{ name, ok, passed, missingExpect, foundForbid, response?, error? }] }`; dosya yoksa skipped/ok, bozuk dosya `invalid-scenarios`, atlanmayan herhangi bir başarısız/hatalı senaryo çıkış 1; `--scenarios` `--model` ister. Yanıtlar 2000 karaktere kısaltılır; API anahtarı/endpoint query'si yazdırılmaz. Senaryo dosyaları `security scan` ve `doctor` kullanılmayan dosya kontrolünden hariç tutulur.
- **Çoklu model karşılaştırması:** `--model m1,m2` her model için inceleme ve senaryoları sıralı çalıştırır; tek modelde `modelReview` korunur, çoklu modelde her skill için `modelReviews` ve `modelScenarios` dizileri oluşur. Üst düzey `modelComparison: { models: [{ model, review: { checked, ok, failed, averageScore }, scenarios: { enabled, total, passed, failed, errors, skippedSkills, averageScore }, combinedScore }], bestModel }`; insan çıktısına model karşılaştırma satırları ve `En iyi model` eklenir.

### 16. Registry (`registry`)

- `registry index [--json]` özet veya tam makine-okunur katalog yazdırır. Temel belge: `{ schemaVersion: 1, generatedAt, generator: { name, version }, counts: { skills, agents, mcp, setups, profiles }, items: { skills, agents, mcp, setups, profiles }, catalog }`. `items` özgün secret-güvenli şeklini korur (MCP girdileri env/header değeri içermez). `catalog` şema v1 içinde eklemelidir: `{ metadata: { file: "catalog.json", status: "ok|missing|invalid|unsafe", error, count, applied, orphans }, statusCounts: { approved, draft, deprecated, quarantined }, health: { doctor: { score, grade, errors, warnings, infos }, security: { high, medium, low, filesScanned }, eval: { average, count, grades }, deps: { ok, errors, warnings, declarations, skillsChecked }, lock: { present, valid, error, outdated, added, removed, changed } }, items: { "<tür>/<ad>": { metadata, badges } } }`. İnsan çıktısı metadata durumu ve sağlık özeti satırları ekler.
- **Katalog metadata (`<hubRoot>/catalog.json`):** isteğe bağlı `{ version: 1, items: { "<tür>/<ad>": { owner?, team?, collection?, source?, sourceVersion?, status?, tags?, notes?, changelog?, replacement?, reviewedBy?, updatedAt? } } }`; anahtarlar registry türlerini (`skills`, `agents`, `mcp`, `setups`, `profiles`) ve geçerli hub adlarını kullanır; durumlar `approved` (varsayılan), `draft`, `deprecated`, `quarantined`'dir. Katı doğrulama bilinmeyen üst/öğe alanlarını, geçersiz anahtarları, aşırı uzun/kontrol karakterli metinleri (`sourceVersion` en fazla 60 karakter), 20'den fazla etiketi, geçersiz tarih/durumları ve sabit kodlanmış secret desenlerini reddeder (`invalid-schema`, `invalid-version`, `invalid-items`, `invalid-key`, `invalid-entry`, `unknown-field`, `invalid-field`, `secret-detected`). Dosya yalnız düzenli, symlink olmayan ve ≤ 256 KB ise okunur (`unsafe-file`, `too-large`, `invalid-json`); geçersiz/güvensiz metadata genel durum/hata koduyla yok sayılır ve varsayılan durumlar kullanılır, ham içerik asla yansıtılmaz. Hub'da olmayan öğelerin girdileri `orphans` olarak raporlanır. `catalog.json` snapshot kök dosyalarına dahildir.
- **Koleksiyon upstream kontrolü (`check`, `outdated --upstream`, `/api/v1/updates`):** GitHub deposuna çözümlenen `source` değerleri depo başına gruplanır (koleksiyon adı etiketi, öğe sayısı); yerel sürüm önce `sourceVersion`'dan, yoksa `skills/<ad>/` altındaki düzenli kök metadata dosyalarından (`bmod.toml`, `plugin.json`, `package.json`, `manifest.json`, `skill.json`, `SKILL.md` frontmatter; symlink atlanır, dosya başına ≤256 KB) algılanır. Önce public GitHub Atom feed'leri okunur (`releases.atom`, yoksa `tags.atom`; tag adları `/releases/tag/<tag>` linkinden, yoksa başlıktan alınır); böylece GitHub API token'ı veya 60/saat API sınırı gerekmez; release/tag yoksa `no-release` olur. Durum yalnız iki sürüm karşılaştırılabiliyor (semver veya eşit string) ve yerel < latest ise `outdated`, eşit/ilerideyse `current`, yerel sürüm yoksa veya karşılaştırma belirsizse `unknown`, hata varsa güvenli kodlarla (`HTTP <durum>`, `GitHub rate limit (<durum>)`, `network-error`, `invalid-response`) `error` olur. Katalogda GitHub kaynağı yoksa ağ çağrısı yapılmaz. `/dashboard` çevrimdışı yüklenir; tarayıcı JS'i açılışta ve **Recheck**'te `/api/v1/updates` çağırır, `Collection updates` sağlık rozetini ve her koleksiyon grup başlığındaki `Check updates` butonu + durum rozetini (`update available: 7.2.1 -> v7.3.0`) günceller; değerler `textContent` ile yazılır.
- **Güven rozetleri (salt-okunur hesaplanır):** mevcut her öğe için `doctor` bulgu sayıları (`status` error/warn/ok), `security scan` yüksek/orta/düşük sayıları (skill/agent/mcp), statik `eval` puanı/notu/durumu (skill'ler), `deps check` hata/uyarı/durumu (skill'ler) ve lock durumu `locked|changed|unlocked|missing|invalid` (skill'ler). Rozetler yalnız sayı/puan/durum içerir; eklemeli öğe `details` alanı (doctor/security/deps sorunları, eval boyutları/başarısız kontroller, lock durumu) sanitize/redakte edilmiş mesajlarla tıklanabilir dashboard detay diyaloğunu ve `GET /api/v1/issues` uç noktasını besler; env/header veya secret değerleri asla yer almaz.
- `registry serve [--port <port>]` (varsayılan port 4180, yalnız `127.0.0.1`) `/` altında statik katalog portalını, geliştirilmiş `/dashboard`'ı ve JSON API'sini sunar. Dashboard: istatistik kartları, sağlık rozeti satırı, metadata/durum/owner/team/etiket/not/replacement/changelog gösterimi, güven rozetleri, tür/durum/etiket/owner/team filtreleri + arama, secret içermeyen "This machine" harness bölümü, yazma durumu (token asla gösterilmez) ve API kısayolları; tüm metadata HTML-kaçışlıdır ve istemci JS yalnız `textContent`/`dataset` kullanır. API okuma yolları (yalnız `GET`/`HEAD`; aksi halde `405` + `Allow: GET, HEAD`; `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`): `GET /api/v1/health`, `GET /api/v1/catalog` (her istekte yeniden üretilir), `GET /api/v1/search?q=&type=&tag=&owner=&team=&status=` (`type` tekil/çoğul, `owner`/`team` büyük/küçük harf duyarsız tam eşleşme, `tag` öğe + metadata etiketleriyle eşleşir, boşlukla ayrılmış `q` terimleri ad/açıklama/etiket/metadata üzerinde AND'lenir; geçersiz filtre → `400 { error: "invalid-query", detail }`; sonuç `{ query, filters, total, items: [{ type, name, item, metadata, badges }] }`), `GET /api/v1/items/<tür>/<ad>` (`{ type, name, item, metadata, badges }` veya `404 { error: "not-found" }`), `GET /api/v1/updates` (ağ kontrolü: `{ generatedAt, sources, summary: { sourcesChecked, sourcesOutdated, sourceErrors, localVersionUnknown, noRelease }, outdated }`; dashboard HTML'i çevrimdışı yüklenir, tarayıcı JS'i `Collection updates` rozeti ve koleksiyon grup başlığı durumları için açılışta çağırır) ve `GET /api/v1/audit?limit=<n>` (`limit` 1-200, varsayılan 50; `{ entries, total, limit }`; geçersiz limit `400`).
- **Token'lı yayınlama (isteğe bağlı):** `WISE_SKILL_HUB_REGISTRY_TOKEN` tanımlıysa `POST /api/v1/publish/setup` ve `POST /api/v1/publish/profile` `Authorization: Bearer <token>` ister (`401` uyuşmazlık, token yoksa `403` yazma kapalı) ve JSON gövde kabul eder (en fazla 64 KB: `413`, `400` geçersiz JSON, `422` geçersiz setup/profil veya statik güvenlik taraması yüksek/orta desen bulursa `422 { error: "security-blocked", findings: [{ severity, code, field }] }`; düşük bulgulara izin verilir ve eşleşen değerler asla döndürülmez, `409` güvensiz symlink/düzenli olmayan hedef). `201` oluşturur (farklı mevcut dosya `~/wise-skill-hub-backup-<tarih>/hub/<tür>/` altına yedeklenir), `200` değişmedi der. Token yoksa registry tamamen salt-okunurdur; yayınlama yerel hub'a yazılır, onay Git/GitHub PR'larında kalır.
- **Yerel denetim günlüğü:** token tanımlıyken yayın denemeleri ve uygulanan kuyruk işlemleri `~/.wise-skill-hub/registry-audit.jsonl` dosyasına JSONL satırları ekler (`ts`, `event`, `type`, geçerli `name`/`file`, `status`, `outcome`, `event: "queue"` için `id`, isteğe bağlı `backup`). Yayın sonuçları: `created|unchanged|unauthorized|invalid-json|payload-too-large|invalid|security-blocked|unsafe-target|write-failed|read-error`; kuyruk sonuçları: `submitted|approved|rejected`. Token'lar, Authorization başlıkları, gövdeler, not/gerekçeler, IP'ler ve ham geçersiz girdiler asla yazılmaz; girdiler alan bazında sanitize edilir, 512 KB / satır başına 8 KB ile sınırlıdır, desteklenen platformlarda `0600` moduyla yazılır, symlink/düzenli olmayan hedef veya dizinlerde atlanır. Düz salt-okunur GET istekleri/önizlemeler hiçbir şey yazmaz. `registry audit [--limit <n>] [--json]` son girdileri yazdırır (salt-okunur; geçersiz limit çıkış 1).
- **Git PR + CI kapısı (`registry gate`):** birincil katkı akışı Git branch/PR + CI'da `registry gate [--min-score <n>] [--strict] [--json]` (salt-okunur/çevrimdışı; hatalarda çıkış 1): `catalog.json` doğrulaması (`invalid|unsafe` hata; `orphans` `--strict` altında hata), `doctor` hataları (`warnings` strict), `security scan` yüksek (`medium` strict), `eval` min-score eşiği, `deps` hataları (`warnings` strict) ve `hub.lock.json` varlığı/geçerliliği/güncelliği (`lock-missing|invalid|outdated` her zaman hata). JSON: `{ ok, strict, minScore, checks: { catalog, doctor, security, eval: { ok, minScore, average, count, below: [{ name, score, grade }] }, deps, lock }, failures }`; hata kodları `catalog-invalid|unsafe|orphans`, `doctor-errors|warnings`, `security-high|medium`, `eval-below-min-score`, `deps-errors|warnings`, `lock-missing|invalid|outdated`. Şablonlar: `docs/templates/hub-pr-ci.yml` ve `docs/templates/CODEOWNERS.example`; branch protection + CODEOWNERS incelemesi denetim izini sağlar.
- **Opsiyonel yerel onay kuyruğu (`registry submit`, `registry queue list|show|approve|reject`):** `~/.wise-skill-hub/registry-queue.json` konumunda JSON kuyruk (`version: 1`, gönderimler `sub-YYYYMMDD-HHMMSS-<8 hex>` kimliği, `pending|approved|rejected`, tür `setup|profile`, normalize payload, not/submittedBy, karar alanları; ≤ 500 kayıt, ≤ 1 MB, dosya yalnız düzenli/symlink olmayan ise okunur). `registry submit <dosya> [--type setup|profile] [--note <metin>] [--by <ad>] [--apply] [--json]` düzenli symlink olmayan ≤ 64 KB JSON okur, türü `version` alanından çıkarır veya `--type` kabul eder, şemayı doğrular, statik güvenlik taraması yapar (payload metinleri üzerinde metin desenleri; bulgular `{ severity, code, field }`; yüksek/orta engeller, düşük izinli; değerler yazdırılmaz) ve `--apply` ile pending kayıt ekler (önizleme hiçbir şey yazmaz; değişimde kuyruk dosyası `~/wise-skill-hub-backup-<tarih>/registry/registry-queue.json` altına yedeklenir; audit `queue/submitted`). `registry queue list` (durum/limit 1-500 varsayılan 100, yalnız özetler, en yeni önce), `registry queue show <id>` (payload dahil). `registry queue approve <id> [--by <ad>] [--reason <metin>] [--apply] [--json]` yeniden doğrular + tarar, hedef symlink/düzenli olmayan güvenliğini denetler, `fileAction` (`created|updated|unchanged`) önizler ve `--apply` ile normalize JSON'u paylaşılan güvenli yazıcıyla yazar (farklı hedefte hub yedeği), kaydı `approved` yapar (`reviewedAt`, `reviewedBy`, isteğe bağlı `reason`, `appliedAt`, `applyAction`), kuyruğu yedekler ve `queue/approved` audit ekler. `registry queue reject <id> --reason <gerekçe> [--by <ad>] [--apply] [--json]` boş olmayan tek satırlık gerekçe ister (en fazla 500, secret deseni yok) ve `--apply` ile yalnız kuyruğu `rejected` yapıp `queue/rejected` audit ekler (hub yazımı yok). Kimlik faz 4.3 roller/SSO'ya kadar `--by` ile beyan edilir; kuyruk PR inceleme ayrılığının yerini almaz.
- **Sürüm geçmişi (`registry history <öğe> [--limit <n>] [--json]`):** `skills|agents|mcp|setups|profiles` için salt-okunur/çevrimdışı öğe geçmişi (`<tür>/<ad>` tekil takma adlarla veya belirsiz olmayan çıplak ad; limit 1-100 varsayılan 20): yerel Git log'u (`commit`, `shortCommit`, `date`, yalnız `author` adı, `subject`, `refs`, rename eski yolları dahil `changes`; kırıcı nedenler `commit-marker`/`item-deleted`; hatalar stderr'sız `git: { available: false, error: "git-failed" }`), eşleşen snapshot'lar en yeni önce en fazla 50 (`id`, `createdAt`, `label`, `sha256`, güvenli skill `version`), `hub.lock.json` girdisi/durumu, güncel hash/sürüm/metadata, sürüm zaman çizelgesi ve uyarılar (`major-version-change`, `item-deprecated`, `item-quarantined`). JSON: `{ ok, type, name, item, limit, current, lock, snapshots, git, versions, warnings }`.
- **Ed25519 imza (`registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature`):** sıfır bağımlılıkla Node `crypto`. `keygen`, `~/.wise-skill-hub/keys/hub-signing.key` (PKCS#8 PEM, mod 0600, asla yazdırılmaz) + `.pub` yazar, üzerine yazmayı reddeder ve açık anahtarı `~/.wise-skill-hub/trusted-keys.json` dosyasına ekler (`id: ed25519:<16 hex SPKI-DER sha256>`). Deterministik katalog özeti `{ version: 1, metadata: { present, sha256 }, items: { skills, agents, mcp, setups, profiles } }` (sıralı `{ name, sha256 }`; skill'ler lock ile aynı parmak izi, diğerleri dosya hash'i; symlink atlanır) ve `hub.lock.json`, `wisehub-signature-v1\n<ad>\n<sha256>\n` üzerinden `<hubRoot>/hub.signatures.json` içine imzalanır (`version`, `algorithm`, `keyId`, `publicKey`, `signatures: { "catalog-summary", "hub.lock.json" }` içinde `sha256`/`signature`, `signedAt`). `sign` varsayılan önizlemedir; `--apply` farklı mevcut imza dosyasını `~/wise-skill-hub-backup-<tarih>/hub/` altına yedekleyip yazar; `hub.signatures.json` snapshot kapsamındadır. Doğrulama yalnız yerel güvenilen anahtarlara veya açık `--key <açık-anahtar-dosyası>` seçeneğine güvenir (envelope içindeki açık anahtar tek başına güvenilmez); envelope şeması, anahtar eşleşmesi, özet/lock hash'leri ve imzaları denetler: `{ ok, algorithm, keyId, trusted, checks: { catalogSummary, lock }, errors }` ve güvenli kodlar. Symlink/düzenli olmayan anahtar/güven/lock/imza dosyaları reddedilir. `trust-key` varsayılan önizlemedir; `--apply` güven deposunu (`.../registry/trusted-keys.json`) yedekleyip ekler. `hub pull --verify-signature [--key <dosya>]` başarısızlıkta senkron yapmadan çıkış 1 verir; başarıda doğrulanan `keyId` yazılır ve `--no-sync` değilse senkron sürer.
- **Opt-in yerel istatistikler (`registry stats [--json]`):** varsayılan kapalı; yalnız yerel kullanıcı config'i `"stats": true` (hub.json yok sayılır) veya `WISE_SKILL_HUB_STATS=1` ile açılır. Append-only `~/.wise-skill-hub/stats.jsonl` (mod 0600, 512 KB sınırı, symlink/düzenli olmayan güvenliği, ağ yok) yalnız sabit satırlar yazar: CLI kullanım/hata (`{ ts, event: "use", command, status }`, yalnız komut adı) ve `setup install --apply` / `project apply --install --apply` kurulumları (`{ ts, event: "install", kind, installed, failed }`); argv/yol/ad/kullanıcı adı/IP yok. `registry stats --json` `{ file, status, version: 1, enabled, events, uses, errors, installs, installFailures, installEvents, lastUsedAt, lastInstallAt, lastErrorAt, byCommand }` döndürür; insan çıktısı toplamlar/son damgalar veya opt-in ipucunu basar.
- **Trusted-proxy SSO, roller, JWKS, hız sınırı (`registry serve --trusted-proxy`, faz 4.3):** giriş/TLS'i ters proxy yapar; registry varsayılan `127.0.0.1:4180` dinler (`--bind <adres>` açık; `--trusted-proxy` olmadan loopback dışı uyarı basar). Kimlik başlıkları `X-Forwarded-User`/`X-Auth-Request-User` ve gruplar `X-Forwarded-Groups`/`X-Auth-Request-Groups` yalnız peer adresi `--trusted-proxies` CIDR'leriyle eşleşen isteklerde kabul edilir (varsayılan `127.0.0.0/8,::1/128`; IPv4/IPv6/mapped desteklenir); diğer kaynaklar kimliksizdir. Proxy modunda `GET /api/v1/health` dışındaki tüm yollar kimlik ister; paylaşılan token'lı yayın devre dışıdır. `--roles-file <dosya>` (`docs/templates/registry-roles.json`, katı JSON `{ version: 1, defaultRole, users, groups }`, düzenli symlink olmayan ≤ 64 KB, harita başına ≤ 500 kayıt) kullanıcı/grupları hiyerarşik `reader < publisher < reviewer < admin` rollerine eşler; yetenekler `read`, `publish`, `queue:submit`, `queue:read`, `queue:decide`, `audit:read` (en yüksek eşleşen rol kazanır). Proxy modunda yetkilendirilmiş HTTP kuyruk API'si: `POST /api/v1/queue/submit` (publisher+; `{ type?, note?, payload }`, `submittedBy` kimlikten, paylaşılan doğrulama/tarama/kuyruk/audit) → `201`; `GET /api/v1/queue?status=&limit=` ve `GET /api/v1/queue/<id>` (reviewer+); `POST /api/v1/queue/approve/<id>` ve `/reject/<id>` (reviewer+; `{ apply?, reason? }`, `apply: true` değilse önizleme, `reviewedBy` kimlikten, paylaşılan karar/audit); `GET /api/v1/audit` reviewer+; doğrudan yayın uçları `publish` ister; proxy modu dışında kuyruk HTTP yolları `403 { error: "auth-disabled" }` döner. Güvenli JSON hataları: `400`, `401` auth kodları, `403 { error: "forbidden", role }`, `404`, `409 already-decided|unsafe-target|queue-full`, `422 invalid|invalid-reason|security-blocked` (yalnız findings severity/code/field), `500 queue-*|save-failed|write-failed`.
- **Opsiyonel yerel JWKS/JWT (`--jwks-file <dosya> [--jwt-issuer] [--jwt-audience]`):** tanımlıysa kimlik yalnız güvenilen proxy isteklerindeki `Authorization: Bearer <JWT>` üzerinden gelir (başlıklar artık kimlik doğrulamaz). Yerel JWKS `{ keys: [...] }` (düzenli symlink olmayan ≤ 64 KB, 1-50 açık RSA/EC/OKP anahtar; herhangi bir özel JWK alanı dosyayı reddeder); yalnız `RS256/384/512`, `ES256/384/512`, `EdDSA` (`none`/HMAC reddedilir); gelecekte sayısal `exp` zorunlu, `nbf` kontrol edilir, isteğe bağlı issuer/audience; kullanıcı `email`/`preferred_username`/`sub`, gruplar `groups` claim'inden; güvenli `401` kodları (`unauthenticated`, `invalid-jwt`, `jwt-expired`, `jwt-not-yet-valid`, `jwt-issuer`, `jwt-audience`, `jwt-key-missing`). Auth seçenekleri `--trusted-proxy`, JWT seçenekleri `--jwks-file` ister.
- **Hız sınırı (`--rate-limit <n>`):** isteğe bağlı 0-100000 istek/dakika, doğrulanmış kullanıcı (proxy modu) ya da uzak IP (proxy'siz) başına, enjekte edilen saatle sabit 60 saniyelik pencere; `429 { error: "rate-limited" }` + `Retry-After`; `GET /api/v1/health` muaf; süreç belleğinde, temizlemeli, kalıcı değil.

### 17. Ortam snapshot'ları (`env`)

- `env snapshot [--json] [--out <dosya>]` secret içermeyen `{ version: 1, createdAt, cli: { version }, hub: { skills, agents, mcp, setups, profiles }, harnesses: [{ id, enabled, detected, skills, agents, mcp, mcpConfig }] }` belgesi alır; yalnız adlar toplanır (MCP sunucu adları; env/header değerleri, URL'ler ve kimlik bilgileri asla görünmez).
- `env compare <dosya> [<dosya2>] [--json]` iki dosyayı veya bir dosyayı güncel ortamla karşılaştırır: `{ from, to, harnesses: [{ id, status, enabled: { from, to }, detected: { from, to }, skills/agents/mcp: { added, removed } }], hub: { ...: { added, removed } }, summary: { changedHarnesses, hubChanged } }`. Salt-okunur; yalnız eksik/geçersiz dosyada çıkış 1.

### 18. Proje bazlı profiller (`project`)

- `project detect [dizin] [--json]` etiketleri, eşleşmeleri ve yerel `.wise/profile.json` durumunu döner (salt-okunur).
- `project apply <profil> [dizin] [--apply] [--install] [--locked] [--json]` hub profilinden `<dizin>/.wise/profile.json` (`{ version: 1, profile, tags, setups, skills, agents, mcp }`) yazar; varsayılan önizleme, `--apply` farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/projects/<hash>/profile.json` altına yedekler, symlink `.wise`/profil hedeflerini reddeder ve `{ project, profile, file, applied, backup, data }` döner. `--install` ile profil setup'ları ortak setup-install motoruyla planlanır (önizleme hiçbir şey yazmaz; `--apply` önce profili yazar, sonra setup planlarını normal yedek/lockfile girdileriyle uygular ve sonunda bir kez sync yapar; profil değişmemiş olsa bile setup'lar kurulur). JSON action'ları sanitize edilir (yalnız `kind`, `harness`, `name`, `type`, `vars`, `reason`, `error`, `message`, `file` — açılmış MCP env/header değerleri veya config gövdesi asla yok); `install` alanı `{ applied, locked, setups: [{ name, source, actions, result }], missing, failed?, syncCode? }` şeklindedir. Eksik profil setup'ı herhangi bir yazımdan önce başarısız olur; `--locked` tüm profil setup action'ları için profil/setup yazımından önce tek birleşik lock doğrulaması yapar ve apply sonrası `outdated` kontrol eder. Setup dışı eksik profil referansları `install.missing` ve insan uyarı satırlarında raporlanır.
- `project report [dizin] [--json]` etiketleri, yerel profil durumunu, `profileStatus` (`none|invalid|not-found|ok`), eksik referanslı hub profilini, eşleşmeleri ve önerilen setup'ları döner. Symlink/düzenli olmayan yerel profil dosyaları geçersiz sayılır ve hiç okunmaz.

### 19. Yönetilen hook'lar (`hooks`)

- Hub hook tanımları `<hubRoot>/hooks/<ad>.json` altında tutulur: `{ name, description?, event, matcher?, command, timeout?, harnesses? }`; `name` dosya adıyla eşleşmeli, `event` kanonik bir olay olmalı, `timeout` pozitif tam sayı saniyedir (en fazla 3600), bilinmeyen alanlar reddedilir. `hooks list --json` çıktısı `{ hooks: [{ name, file, valid, error, description, event, matcher, command, timeout, harnesses }] }` şeklindedir.
- `hooks status [--harness <id>] [--json]` salt-okunurdur ve harness başına `supported`, `status` (`ok|partial|missing|invalid|unsupported`), `configPath`, `installed`, `missing`, `error` raporlar.
- `hooks install [ad...] [--harness <id>] [--apply] [--json]` ve `hooks remove [...]` önce plan üretir (önizleme hiçbir şey yazmaz); `--apply` JSON config'lerini yazar ve mevcut config'i ilk değişiklikte `~/wise-skill-hub-backup-<tarih>/hooks/<harness>/<dosya>` altına yedekler. Adaptörler: `claude` → `~/.claude/settings.json` (iç içe `hooks.<Event>` matcher grupları), `codex` → `~/.codex/hooks.json` (aynı iç içe şekil; Codex yeni hook'ların çalışması için `/hooks` üzerinden incelenip güvenilmesini ister), `cursor` → `~/.cursor/hooks.json` (`version: 1`, düz kayıtlar, camelCase olaylar). Diğer harness'lar/olaylar `hooks-unsupported` raporlar; symlink config'ler atlanır; bozuk config/durum dosyaları yazmadan `hooks-config-invalid`/durum hatası verir.
- Hub tarafından kurulan kayıtlar tam üretilen girdiyle `~/.wise-skill-hub/hooks-state.json` içinde izlenir; güncelleme önceki birebir kaydı değiştirir, kaldırma yalnız durumdaki birebir hub kayıtlarını (durum yoksa mevcut tanımla eşleşenleri) siler ve kullanıcı tarafından düzenlenmiş girdilere dokunulmaz. Yönetilen kayıt kalmadığında durum dosyası silinir.
- `doctor` `hooks/*.json` tanımlarını doğrular (`hook.invalid` hata issue'ları), `security scan` hook string değerlerini riskli komut/URL desenleriyle tarar; snapshot'lar `hooks/` kökünü içerir; `harnesses --json` Codex `hooks` yeteneğini `hooks` olarak raporlar.

## Desteklenen harness'lar

| Harness | Skill'ler | Agent'lar | MCP | Hooks |
|---|---|---|---|---|
| Claude Code (`claude`) | ✓ | Markdown | JSON (`~/.claude.json`) | `hooks` (`~/.claude/settings.json`) |
| opencode | ✓ | Markdown | — | `plugins` (yalnız metadata) |
| pi | ✓ | — | — | `extensions` (yalnız metadata) |
| Codex | ✓ | TOML | TOML (`~/.codex/config.toml`) | `hooks` (`~/.codex/hooks.json`) |
| Cursor | ✓ | — | JSON (`~/.cursor/mcp.json`) | `hooks` (`~/.cursor/hooks.json`) |
| GitHub Copilot (`copilot`) | ✓ | — | — | — |

MCP yazımı JSON yapılandırmalı harness'larda (`claude`, `cursor`) ve Codex TOML'de (`mcp_servers` tabloları) uygulanmıştır; diğerleri `harness-mcp-unsupported` raporlar. Yönetilen hook yazımı `claude`, `codex` ve `cursor` için uygulanmıştır; diğerleri `hooks-unsupported` raporlar.

## Mimari

```text
wisehub/
├── wisehub.js        # ince CLI girişi (argüman ayrıştırma, yardım, yönlendirme, re-export)
├── src/
│   ├── config.js            # katmanlı config, legacy mod, yol çözümleme
│   ├── harnesses.js         # yerleşik + özel harness adaptörleri, tespit
│   ├── sync.js              # tarama, hash, linkler, senkron planlama/uygulama, rapor
│   ├── updates.js           # check/apply, güncelleme tanımları
│   ├── transfer.js          # export-hub / import-hub (platform fallback'li tar)
│   ├── git.js               # clone/pull, hub pull
│   ├── init.js              # init, harnesses, config komutları
│   ├── messages.js          # yeni komutlar için tr/en mesaj tablosu
│   ├── setups.js            # setup şeması, kaynak önbelleği, katalog, list/publish
│   ├── agents.js            # agent Markdown ayrıştırma, Codex TOML üretimi
│   ├── mcp.js               # MCP tanımları, ${VAR} genişletme, JSON merge
│   ├── toml.js              # Codex MCP TOML tablo okuyucu/yazıcı (sıfır bağımlılık)
│   ├── hooks.js             # hub hook tanımları + yönetilen hook yazıcıları (Claude/Codex/Cursor)
│   ├── setup-install.js     # kurulum planı/uygulama, yedekler, lockfile, show/install
│   ├── scan.js              # deterministik proje dedektörleri + öneriler
│   ├── doctor.js            # statik hub sağlık motoru, toleranslı frontmatter, skorlama
│   ├── mcp-doctor.js        # statik MCP sağlık motoru, mcp list/doctor/test komutları
│   ├── mcp-probe.js         # canlı MCP probu (stdio NDJSON + HTTP/SSE), secret redaksiyonu
│   ├── security.js          # statik güvenlik tarama motoru, secret-güvenli bulgular, cmdSecurityScan
│   ├── snapshot.js          # yerel hub snapshot'ları: manifest, diff, verify, güvenli restore
│   ├── deps.js              # deps.json şema/denetim motoru (başvurular, döngüler, PATH/env adları) + deps komutları
│   ├── version.js           # CLI sürümü + hub.json minCliVersion uyumluluğu
│   ├── profiles.js          # proje profilleri: şema, toplama, etiket eşleştirme, yakalama
│   ├── eval.js              # deterministik çevrimdışı skill kalite rubriği + isteğe bağlı model incelemesi
│   ├── catalog-meta.js      # catalog.json metadata yükleyici/doğrulayıcı (katı, symlink/secret-güvenli)
│   ├── catalog.js           # katalog zenginleştirme: güven rozetleri + arama/filtre motoru
│   ├── audit.js             # yerel registry yayın/kuyruk denetim günlüğü (JSONL, alan-sanitize, sınırlı)
│   ├── submissions.js       # setup/profile gönderim doğrulama, statik güvenlik taraması, güvenli hub yazıcı
│   ├── registry-queue.js    # opsiyonel yerel JSON onay kuyruğu (önizleme/apply, yedekler, kararlar)
│   ├── registry-gate.js     # CI kapısı: catalog + doctor + security + eval + deps + lock
│   ├── history.js           # öğe sürüm geçmişi: yerel Git log + snapshot'lar + lock + metadata uyarıları
│   ├── signing.js           # lock + katalog özeti için Ed25519 keygen/sign/trust/verify
│   ├── stats.js             # opt-in yerel stats.jsonl kullanım/hata/kurulum sayaçları
│   ├── registry-auth.js     # trusted-proxy IP/CIDR kimlik doğrulama, roller, JWKS/JWT doğrulama
│   ├── registry.js          # registry kataloğu + portal/API/dashboard + auth/kuyruk HTTP + token'lı yayınlama
│   ├── versioning.js        # semver aralıkları, skill sürümleri, hub lock + outdated
│   ├── env.js               # secret içermeyen ortam snapshot'ı + fark
│   ├── project.js           # proje bazlı .wise/profile.json komutları
│   ├── site.js              # katalog verisi + statik HTML üretimi
│   └── serve.js             # salt-okunur yerel HTTP sunucusu (127.0.0.1)
├── skill/wisehub/    # ajan skill sarmalayıcısı (SKILL.md + SKILL.tr.md)
├── test/                    # birim ve CLI testleri (node:test)
└── docs/                    # tasarım spec'i, uygulama planları, bu rapor
```

- **Sıfır npm bağımlılığı**, CommonJS, yalnız Node gömülü modülleri.
- Tüm kullanıcıya dönük değişiklikler önce planlanır (saf plan nesneleri), sonra uygulanır; dosya sistemi, git, ağ ve sorular enjekte edilebilir — gerçek ana dizine dokunmadan izole testler mümkündür.

## Dağıtım ve kullanım

- Doğrudan GitHub üzerinden dağıtılır; npm yayını gerekmez: `npx -y github:canozturk88/wisehub <komut>`. Ana komut `wisehub`; `wsh` kısa alias, `wise-skill-hub` ise legacy alias olarak çalışır.
- Sürüm sabitleme: `github:canozturk88/wisehub#v1.18.1`.
- Proje sitesi: <https://canozturk88.github.io/wisehub/> (`site/` altındaki statik kaynak, `.github/workflows/pages.yml` ile dağıtılır; EN/TR, harici varlık yok).
- Lisans: MIT. Paket metadata'sı (`repository`, `homepage`, `bugs`, `files`, `keywords`) ileride npm yayını istenirse hazırdır. Sürüm geçmişi için `CHANGELOG.md`'ye bakın.

## Kalite ve mevcut durum

- **340 test geçiyor** (`node --test`, FS-guard güvenlik test paketi dahil): config çözümleme, harness tespiti (`hooks` yetenek metadata'sı dahil), senkron planlama, setup kurulumu (JSON + Codex TOML MCP merge, `--locked` simülasyonu/engelleme/geri getirme), MCP birleştirme, yönetilen hook'lar (şema doğrulama, önizleme/uygulama, yedekler, birebir kayıt güncelleme/kaldırma, durum takibi, symlink/bozuk config reddi), tarama, statik hub doctor kontrolleri, canlı stdio ve HTTP problu MCP doctor/list/test, statik güvenlik taraması (secret-güvenli bulgular, false-positive filtreleri ve CLI sözleşmesi), yerel hub snapshot'ları (manifest bütünlüğü, path traversal, diff/verify, önizleme + yedekli restore, symlink sertleştirmesi, `catalog.json`/`hub.signatures.json` kapsamı), bağımlılık bildirimleri, semver `skillRanges` kısıtları, sürüm uyumluluğu (`deps list/check/tree`, `minCliVersion`), `lock`/`outdated`/`outdated --upstream` GitHub+npm+koleksiyon kontrolleri, katalog GitHub release/tag vs yerel sürüm algılama (`check --json`, `/api/v1/updates`), proje profilleri (`profile list/show/match/create`) ve proje bazlı `.wise/profile.json` (`project detect/apply/report`, `apply --install/--locked`), statik skill değerlendirmesi (`eval` + isteğe bağlı model incelemesi/senaryolar/çoklu model karşılaştırması), ortam snapshot'ları (`env snapshot/compare`), registry index/API/dashboard + token'lı yayınlama (`registry`), katalog metadata doğrulama/güven rozetleri/arama filtreleri/gruplama/detay diyaloğu/dashboard kaçışı/yayın denetim günlüğü (`catalog.json`, `/api/v1/search`, `/api/v1/issues`, `/api/v1/updates`, `/api/v1/audit`, `registry audit`), gönderim doğrulama/güvenlik taraması/güvenli yazıcı + yerel onay kuyruğu önizleme/apply/yedek/audit (`registry submit`, `registry queue`), CI kapısı (`registry gate`), öğe geçmişi (`registry history`), Ed25519 keygen/sign/trust/verify + `hub pull --verify-signature` (`hub.signatures.json`), opt-in yerel istatistikler (`registry stats`), trusted-proxy SSO/roller/JWKS/hız sınırı + yetkilendirilmiş kuyruk HTTP API'si (`registry serve`), CLI alias/paket metadata'sı, site üretimi, HTTP sunumu ve CLI alt süreç davranışı.
- **CI:** `.github/workflows/ci.yml` `npm test` komutunu Ubuntu, Windows ve `macos-15-intel` (x64; arm64 kapasite sıkışıklığını önler) üzerinde Node 22, 24 ve 26 ile çalıştırır (9 hücreli matris); aynı ref üzerindeki eski run'ları iptal eden concurrency ayarı vardır; `engines.node` `>=22` gerektirir (Node 18 ve 20 kullanım ömrünü tamamladı).
- **Tamamlanan milestone'lar:** M1 (config, çoklu harness, Git hub, onboarding), M2 (setup'lar, kaynaklar, agent/MCP kurulumu, scan), M2.5 (statik/yerel web kataloğu) ve tam kalite katmanı: statik `doctor` sağlık kontrolü, MCP sağlığı (`mcp list|doctor|test`), `harnesses --json` (`hooks` yetenek metadata'sı ile), statik güvenlik taraması (`security scan`), yerel hub snapshot'ları (`snapshot`), bağımlılık bildirimleri + sürüm kontrolü (`deps`, `version`), proje profilleri (`profile`), statik skill değerlendirmesi (`eval`) ve registry (`registry index|serve`) (dashboard + isteğe bağlı token'lı yayınlama).
- **İleri seviye eklentiler:** skill frontmatter sürümleri + semver `skillRanges`, deterministik `hub.lock.json` + `outdated`, secret içermeyen ortam snapshot'ları (`env snapshot|compare`), proje bazlı `.wise/profile.json` (`project detect|apply|report`) ve isteğe bağlı OpenAI uyumlu model incelemesi (`eval --model`).
- **Kurumsal katalog (faz 4.1):** isteğe bağlı `catalog.json` metadata'sı, öğe başına güven rozetleri (doctor/security/eval/deps/lock), `/api/v1/search` filtreleri, filtrelenebilir dashboard, yerel yayın denetim günlüğü + `registry audit`; `catalog.json` snapshot kapsamında.
- **Katkı akışı (faz 4.2):** Git PR + `registry gate` CI kontrolleri (`docs/templates/hub-pr-ci.yml`, `CODEOWNERS.example`), opsiyonel yerel JSON onay kuyruğu (`registry submit`, `registry queue list|show|approve|reject`) — varsayılan önizleme, yeniden doğrulama, statik güvenlik taraması engeli, yedekler ve kuyruk audit olayları; token'lı yayın API'si de güvenlik taramasını uygular.
- **Geçmiş, imza ve istatistik (faz 4.4):** `registry history` (yerel Git/snapshot/lock/metadata + kırıcı uyarılar), Ed25519 `registry keygen|sign|trust-key|verify-signature`, `hub pull --verify-signature` ve opt-in yerel `stats.jsonl` sayaçları (`registry stats`).
- **İntranet SSO/roller (faz 4.3):** `registry serve --trusted-proxy` (güvenilen proxy CIDR sınırı, iletilen kullanıcı/grup başlıkları, `--roles-file` hiyerarşisi, yerel `--jwks-file`/JWT doğrulaması, bellek içi `--rate-limit`, yetkilendirilmiş kuyruk/yayın/audit HTTP yolları, yapılandırılabilir `--bind`). Madde 4 tamamlandı (faz 4.1-4.4).
- **CLI yeniden adlandırma (1.12.0):** paket ve ana komut `wisehub` oldu; `wsh` kısa alias, `wise-skill-hub` legacy alias olarak kalır. Durum/yedek dizinleri ve `WISE_SKILL_HUB_*` ortam değişkenleri uyumluluk için eski adlarını korur.
- **Katalog gruplama (1.13.0):** genel `collection` + `source` katalog metadata'sı dashboard'da öğeleri tıklanabilir GitHub/kaynak bağlantılarıyla gruplar; collection/source filtreleri ve `/api/v1/search` filtreleri eklenir; URL olmayan kaynaklar yalnız kaçışlanmış metin olarak gösterilir.
- **Dashboard panel düzeni (1.14.0):** tam ekran dashboard; yapışkan gezinme kenar çubuğu, arama içeren yapışkan üst bar, tam genişlikte istatistik/filtre/grup/kart ızgaraları, kaydırmada etkin bölüm vurgusu ve mobil uyumlu yatay gezinme.
- **Açıklanabilir rozet detayları (1.15.0):** öğe başına secret-güvenli `details` (doctor/security/deps sorunları, eval boyutları + başarısız kontroller, lock durumu), yeni `GET /api/v1/issues` ve dashboard'da düz Türkçe/İngilizce açıklamalı, önem derecesine göre gruplu sorun listeleri ve katlanabilir doctor bilgileri sunan detay diyaloğu.
- **False-positive azaltma (1.16.0):** güvenlik tarayıcısı yorum/test/fikstür/lisans dosyalarını atlar, loopback/namespace/örnek URL'leri yok sayar, credential-access için erişim bağlamı ister, prompt-injection rol yazımını sıkılaştırır ve secret-env okumalarını dokümanlarla sınırlar; doctor çitli/örnek/tablo referanslarını atlar ve bilgi cezasını 5 puanla sınırlar; dashboard sağlık rozeti güvenlik önem dağılımını ve yalnız-low için muted “advisory” tonunu gösterir.
- **Koleksiyon upstream güncellemeleri (1.17.0):** `catalog.json` isteğe bağlı `sourceVersion` alanını kazanır; `check [--json]`, `outdated --upstream` ve `GET /api/v1/updates` GitHub koleksiyon release/tag'lerini metadata veya skill dosyalarından algılanan yerel sürümle karşılaştırır.
- **Görünür koleksiyon güncelleme rozetleri (1.17.1):** `/dashboard` açılışta `/api/v1/updates` uç noktasını otomatik çağırır (HTML'in kendisi çevrimdışı kalır), sağlık satırında `Collection updates: N available` gösterir ve koleksiyon grup başlıklarına `Check updates`/`Recheck` + durum rozeti koyar (ör. BMAD Method `update available: 7.2.1 -> v7.3.0`).
- **Portal gezinmesi (1.17.2):** `registry serve` tarafından sunulan `GET /` portal başlığı `← Dashboard` linki içerir; üretilen statik siteler değişmez.
- **Çok satırlı skill açıklamaları (1.17.3):** `parseSkillDescription` YAML blok skalerlerini (`>`, `>-`, `|`, `|-`) çözer; kartlarda/aramada `>-` yerine gerçek açıklama görünür.
- **Dashboard rozet rehberi (1.17.4):** `/dashboard` üzerinde varsayılan açık İngilizce `Info — what do the badges mean?` paneli ve kenar çubuğunda `Info` linki.
- **Gruplu kart temizliği (1.17.5):** koleksiyon grubu içindeki kartlarda kaynak link chip'i tekrarlanmaz (grup başlığında vardır); düz kartlarda kalır.
- **Atom feed güncellemeleri (1.18.0):** katalog upstream kontrolleri rate-limit'li REST API yerine public GitHub `releases.atom`/`tags.atom` feed'lerini kullanır.
- **CI runner düzeltmesi (1.18.1):** `macos-latest` → `macos-15-intel`, aynı ref concurrency iptali, 15 dakikalık job timeout.
- **Sürüm:** `1.18.1` (`CHANGELOG.md`).

## Bilinen sınırlar

- Eski komut çıktıları (`report`, `sync`, `check`, `apply`, `export-hub`, `import-hub`) Türkçedir; yeni komutlar ile yardım/kullanım iki dillidir (İngilizce/Türkçe, `lang` ile).
- MCP yazımı JSON yapılandırmalı harness'larda (`claude`, `cursor`) ve Codex TOML'de (`~/.codex/config.toml`) desteklenir; diğer harness'lar `harness-mcp-unsupported` raporlar. Codex TOML yazımı stdio (`command`, `args`, `env`) ve HTTP (`url`, `http_headers`) alanlarını eşler, ilgisiz ayar/yorumları korur, inline/dotted `mcp_servers` tanımlarını ve bozuk TOML'u reddeder; HTTP `env` veya stdio `headers` kombinasyonlarını kabul etmez.
- Şirket hub'larında skill güncellemeleri Git tabanlıdır (`hub pull`); `apply` skills CLI adımını atlar.
- Katalog bir anlık görüntüdür: hub güncellendikten sonra `site` yeniden çalıştırılmalıdır.
- Hub snapshot'ları yalnız yereldir (`~/.wise-skill-hub/snapshots`); zamanlama veya bulut depolama yoktur ve `diff` yalnız bir snapshot'ı güncel hub ile (iki snapshot'ı değil) karşılaştırır.
- Bağımlılık bildirimleri isteğe bağlıdır (`skills/<ad>/deps.json`): otomatik kurulum veya setup bağımlılık çözümü yoktur, agent'lar bağımlılık bildiremez (yalnız bağımlılık hedefi olabilir) ve semver aralıkları (`^`, `~`, `>=`) desteklenmez — `minCliVersion` tam `X.Y.Z` gerektirir.
- Proje profili etiketleri `scan` etiket sözlüğüyle sınırlıdır; profil oluşturma setup'ları mevcut scan önerilerinden türetir ve otomatik setup üretmez.
- Skill değerlendirmesi sezgisel statik bir rubriktir (LLM veya anlamsal analiz yok); puanlar yol göstericidir, skill kalitesi garantisi değildir.
- Yerel/token'lı registry yayınlama isteğe bağlıdır ve tek paylaşılan bearer token (`WISE_SKILL_HUB_REGISTRY_TOKEN`) ile korunur; uygulama içi kullanıcı hesabı, parola, oturum veya veritabanı yoktur. Trusted-proxy SSO (faz 4.3) kimlik doğrulamayı ters proxy/IdP'ye devreder: `X-Forwarded-User`/`X-Forwarded-Groups` (veya `X-Auth-Request-*`) başlıklarına yalnız yapılandırılmış proxy CIDR'lerinden güvenir ya da bearer JWT'yi yerel bir JWKS dosyasıyla doğrular — uzak JWKS çekme/anahtar rotasyonu, uygulama içi SAML/OAuth akışları, token iptali/sona erme yönetimi ve ayrıntılı admin işlemleri yoktur. Roller elle yönetilen yerel rol dosyasından gelir; hız sınırı süreç belleğindedir (tek örnek); kuyruk `submittedBy`/`reviewedBy` alanları doğrulanmış kimlik dizesini (çoğunlukla e-posta) yerel kuyruk JSON'unda saklar, denetim günlüğü hâlâ kimlik yazmaz (yalnız işlem/sonuç). Opsiyonel yerel onay kuyruğu (faz 4.2) tek makineye özgü/işlemsel değildir (hub yazımı ardından kuyruk kaydı) ve Git PR + CODEOWNERS + `registry gate` inceleme ayrılığının yerini almaz. Katalog metadata durumları (`approved|draft|deprecated|quarantined`) ve güven rozetleri bilgilendiricidir: `sync`/`setup install` karantinalı/eskimiş öğeleri henüz reddetmez; denetim günlüğü yayın denemelerini ve uygulanan kuyruk işlemlerini kaydeder (okuma/görüntüleme istatistiği yoktur).
- Model incelemesi (`eval --model`) ve davranışsal senaryolar (`--scenarios`) OpenAI uyumlu chat completions endpoint'ine isteğe bağlı ağ erişimidir; yol göstericidir ve deterministik statik rubriğin yerini almaz. Senaryo kontrolleri substring tabanlıdır (anlamsal yargıç yok), yanıtlar 2000 karaktere kısaltılır ve çağrılar sıralı çalışır.
- Ortam snapshot'ları dosya tabanlı JSON belgeleridir ve istek üzerine karşılaştırılır; uzak senkron veya otomatik zamanlama yoktur ve MCP config'leri yalnız sunucu adlarını verir.
- `hub.lock.json` yalnız hub skill'lerini (sürümler + içerik hash'leri) kapsar; dış araçlar için paket yöneticisi lockfile'ı değildir. `outdated --upstream` yalnız `hub.lock.json` içinde de bulunan `.skill-lock.json` skill'lerini (GitHub API, auth token yok), yapılandırılmış `updates` araçlarını npm üzerinden ve `catalog.json` GitHub koleksiyon kaynaklarını kontrol eder; kaynak metadata'sı olmayan skill'ler atlanır. Koleksiyon upstream kontrolleri yalnız güncelleme varlığını bildirir — indirme/kurulum yapmaz, public GitHub Atom feed'lerini kullanır (API token/hız sınırı yok) ve yerel sürüm algılama sezgiseldir (`sourceVersion` önceliklidir; yoksa düzenli `bmod.toml`/JSON/`SKILL.md` frontmatter işaretleri). Release/tag olmayan repolar `no-release` kalır; yerel sürüm yoksa `outdated` iddia edilmeden yalnız latest bilgisi gösterilir.
- Yönetilen hook yazımı `claude` (`~/.claude/settings.json`), `codex` (`~/.codex/hooks.json`) ve `cursor` (`~/.cursor/hooks.json`) için desteklenir; `opencode` plugin'leri, `pi` extension'ları ve `copilot` yalnız yetenek metadata'sıdır ve `hooks-unsupported` raporlar. Codex yeni hook'ların çalışması için `/hooks` incelemesi/güveni ister; hub sahiplik durumu `~/.wise-skill-hub/hooks-state.json` içinde tutulur ve kaldırma yalnız birebir üretilen kayıtlarla eşleşir.
- `project apply` `--install` olmadan yalnız `.wise/profile.json` yazar; setup/skill/agent/MCP kurmaz. `--install` ile profil `setups` listesini setup-install motoruyla kurar; profildeki `skills`/`agents`/`mcp` girdileri referans metadata'sı olarak kalır ve doğrudan kurulmaz (yalnız eksikse raporlanır).
- İmzalama tek bir yerel Ed25519 anahtar/güven deposu kullanır; rotasyon/iptal manueldir (süre sonu, iptal listesi, Sigstore/cosign entegrasyonu veya dosya başına imza yoktur); `hub.signatures.json` her hub dosyasını değil `hub.lock.json` ve deterministik katalog özetini (`catalog.json` metadata hash'i dahil) kapsar. `hub pull --verify-signature` doğrulamayı `git pull --ff-only` sonrası yapar; başarısızlıkta senkronu atlar ama pull'u geri almaz. Sürüm geçmişi yalnız yereldir (uzak Git fetch yok): kırıcı değişiklik işaretleri sezgiseldir ve snapshot taraması en yeni 50 snapshot ile sınırlıdır.
- Opt-in yerel istatistikler (`stats.jsonl`) append-only/512 KB sınırlıdır (rollover veya sıfırlama komutu yok), tek makineye özgüdür ve yalnız sabit olay satırlarını kaydeder (komut adı/durumu, kurulum sayıları); ağ yüklemesi veya görüntüleme analitiği yoktur.

## Dokümantasyon

- `README.md` (İngilizce) ve `README.tr.md` (Türkçe): kurulum, komutlar, yapılandırma, setup'lar, tarama, web kataloğu, GitHub Actions örneği, yedekleme/geri alma, politikalar.
- `skill/wisehub/SKILL.md` ve `SKILL.tr.md`: ajanlara yönelik kullanım rehberi.
- `docs/specs/2026-12-18-company-skill-hub-design.md`: ürün tasarım spesifikasyonu.
- `docs/specs/2026-12-18-dependency-management-design.md`: bağımlılık bildirimleri ve sürüm uyumluluğu tasarımı.
- `docs/specs/2026-12-18-profiles-design.md`: proje profilleri tasarımı.
- `docs/specs/2026-12-18-eval-design.md`: skill değerlendirme rubriği tasarımı.
- `docs/specs/2026-12-18-registry-design.md`: salt-okunur registry tasarımı.
- `docs/specs/2026-12-18-advanced-extensions-design.md`: sürümleme/lock, ortam snapshot'ları, proje bazlı profiller, model incelemesi, registry yayınlama/dashboard ve hooks metadata tasarımı.
- `docs/specs/2026-12-21-hooks-design.md`: yönetilen hook şeması, adaptörler, durum takibi ve güvenlik kuralları.
- `docs/specs/2026-12-21-lock-enforcement-design.md`: `setup install --locked` simülasyon kuralları ve `outdated --upstream` ağ kontrolleri.
- `docs/specs/2026-12-21-project-install-design.md`: `project apply --install` profil setup kurulum akışı ve güvenlik kuralları.
- `docs/specs/2026-12-21-eval-scenarios-design.md`: davranışsal senaryo şeması, model çağrıları ve çoklu model karşılaştırma sözleşmesi.
- `docs/specs/2026-12-22-registry-catalog-design.md`: faz 4.1 katalog metadata'sı, güven rozetleri, arama API'si, dashboard ve denetim günlüğü tasarımı.
- `docs/specs/2026-12-22-registry-contribution-design.md`: faz 4.2 Git PR/CI kapısı, gönderim taraması/yazıcısı ve yerel onay kuyruğu tasarımı.
- `docs/specs/2026-12-22-registry-history-signing-design.md`: faz 4.4 sürüm geçmişi, Ed25519 imza/doğrulama ve opt-in yerel istatistik tasarımı.
- `docs/specs/2026-12-22-registry-sso-roles-design.md`: faz 4.3 trusted-proxy SSO, rol eşlemesi, yerel JWKS/JWT doğrulama, hız sınırı ve yetkilendirilmiş kuyruk HTTP API tasarımı.
- `docs/templates/hub-pr-ci.yml`, `docs/templates/CODEOWNERS.example` ve `docs/templates/registry-roles.json`: hub deposu CI kapısı, reviewer sahiplik ve registry rol eşleme şablonları.
- `docs/plans/`: M1, M2, M2.5, Skill Doctor, MCP Doctor, Security Scanner, Snapshot ve Dependency Management uygulama planları.
