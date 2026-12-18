# wise-skill-hub — Proje Raporu

**Sürüm:** 0.1.0 · **Lisans:** MIT · **Platformlar:** Windows, macOS, Linux · **Çalışma ortamı:** Node.js ≥ 18, sıfır npm bağımlılığı

## Yönetici özeti

wise-skill-hub, AI kodlama ortamlarını ekip ölçeğinde yönetmek için geliştirilmiş bir komut satırı aracıdır. Skill'leri, agent tanımlarını, MCP sunucu yapılandırmalarını ve önerilen "setup" paketlerini tek bir Git tabanlı hub deposunda merkezileştirir; ardından bunları geliştiricilerin kullandığı kodlama harness'larına dağıtır: Claude Code, opencode, pi, Codex, Cursor, GitHub Copilot veya özel harness'lar.

Şirketler ve yazılım departmanları için tasarlanmıştır: AI araçları için tek bir şirket içi doğruluk kaynağı oluşturur. Yeni bir geliştirici yalnızca bir depo adresi alır, tek komut çalıştırır ve şirketin önerdiği ortamı makinesine kurar. Güncellemeler Git üzerinden akar (`hub pull`), öneriler incelenebilir ve sürümlenebilir; her kurulum önizlenir, yedeklenir ve geri alınabilir.

## Çözdüğü problem

AI kodlama asistanlarının skill ve araç ekosistemi parçalıdır:

- Her harness skill, agent ve MCP yapılandırmalarını farklı dizinlerde ve farklı biçimlerde saklar.
- Geliştiriciler makineler arasında (ör. Mac ve Windows) birbirinden sapan kişisel kopyalar tutar.
- Ekiplerin önerilen skill, agent ve MCP sunucularını paylaşacağı, incelenebilir bir dağıtım yolu yoktur.
- Elle kurulum hataya açıktır: mevcut yapılandırmaların ezilmesi, symlink'lerin bozulması veya özelleştirmelerin kaybolması.

wise-skill-hub bunu hub merkezli bir model, adaptör tabanlı harness desteği ve güvenlik öncelikli komut tasarımıyla çözer.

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
npx -y github:canozturk88/wise-skill-hub init <hub-url>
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

Komutlar: `setup list [--refresh] [--source]`, `setup show`, `setup install [--apply]`, `setup publish`.

- **Varsayılan önizleme:** `setup install` `--apply` olmadan hiçbir şey yazmaz.
- **Skill kurulumu:** eksik öğeler hub'a kopyalanır; aynı içerikli öğeler atlanır; farklı hub öğeleri yedeklenip üzerine yazılır; korunan isimlere ve yerel symlink'lere dokunulmaz.
- **Agent kurulumu:** kanonik Markdown tanımları Claude/opencode tarzı agent dizinlerine kopyalanır; Codex agent'ları TOML'a dönüştürülür.
- **MCP kurulumu:** JSON yapılandırmaları (`~/.claude.json`, `~/.cursor/mcp.json`) diğer tüm anahtarlar korunarak birleştirilir; metadata ayıklanır; `${VAR}` ortam yer tutucuları genişletilir, eksik değişken o yazımı iptal eder (`env-missing`). Bozuk harness config'leri asla ezilmez (`mcp-config-invalid`).
- **Kaynaklar:** `setupSources` ile ek Git depoları tanımlanabilir; yalnız `setup list --refresh` ağa çıkar, diğer her şey önbellekten çevrimdışı çalışır.
- **Köken ve lockfile:** setup'tan kopyalanan öğeler `.skill-lock.json` içine `sourceType: "setup"` ile kaydedilir; güncelleme kontrolleri bu girdileri atlar.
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
- Deterministik skor `max(0, 100 - 10×hata - 3×uyarı - 1×bilgi)` ve grad (A≥90, B≥80, C≥70, D≥60, aksi F); hata veya (`--strict`) uyarıda çıkış 1; `--json` kararlı `{ score, grade, summary, issues }` sözleşmesini sunar.
- `harnesses --json` harness uyumluluk matrisini JSON dizisi olarak sunar.

### 10. MCP sağlığı (`mcp list` / `mcp doctor` / `mcp test`)

- `mcp list [--json]`, hub `mcp/<ad>.json` tanımlarını listeler: transport, komut veya redakte URL, yalnız ortam değişkeni **adları**, açıklama ve başvuran setup'lar. JSON sözleşmesi: `{ servers: [{ name, transport, command, url, envVars, description, referencedBy }] }`.
- `mcp doctor [--json]`, hub MCP tanımları ve etkin harness'ların JSON MCP config'lerini (`claude`, `cursor`, özel) kararlı issue kodlarıyla (`mcp.invalid`, `mcp.env-missing`, `mcp.command-not-found`, `mcp.invalid-url`, `mcp.insecure-url`, `mcp.no-description`, `harness.mcp-config-invalid`, `harness.mcp-server-invalid`) statik ve çevrimdışı denetler; durumlar `failed`/`warning`/`healthy`'dir ve herhangi bir sunucu failed ise çıkış 1'dir. JSON sözleşmesi: `{ summary: { healthy, warning, failed, servers }, servers: [{ name, source, transport, status, issues }] }`.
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
- **Kapsam:** `skills/`, `agents/`, `mcp/` ve `setups/` özyinelemeli olarak ve kök `hub.json` ile `.skill-lock.json`; gizli (`.`) girdiler (iki kök dosya hariç), symlink/junction'lar ve `.git` atlanır; binary dosyalar byte-byte kopyalanır.
- **Manifest:** `{ version: 1, id, createdAt, label, summary: { files, bytes, skills }, files: [{ path, size, sha256 }] }`; yollar sıralı POSIX göreli yollardır, SHA-256 küçük harf hex'tir; ID'ler doğrulanan UTC zaman damgalarıdır (`YYYYMMDD-HHMMSS`, çakışmada `-2`…), etiketler trim edilir (en fazla 80 karakter, kontrol karakteri yok). Manifest yolları yüklenirken path traversal'a karşı doğrulanır (yalnız dört kök veya iki kök dosya; mutlak yol, `..`, `.`, boş segment, `\` veya NUL yok) → `SNAPSHOT_INVALID`.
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
- Tüm `deps` ve `version` komutları salt-okunur ve çevrimdışıdır: hiçbir şey kurulmaz veya çalıştırılmaz, hiçbir dosya yazılmaz.

## Desteklenen harness'lar

| Harness | Skill'ler | Agent'lar | MCP |
|---|---|---|---|
| Claude Code (`claude`) | ✓ | Markdown | JSON (`~/.claude.json`) |
| opencode | ✓ | Markdown | — |
| pi | ✓ | — | — |
| Codex | ✓ | TOML | — |
| Cursor | ✓ | — | JSON (`~/.cursor/mcp.json`) |
| GitHub Copilot (`copilot`) | ✓ | — | — |

MCP yazımı JSON yapılandırmalı harness'larda uygulanmıştır; diğerleri `harness-mcp-unsupported` raporlar. Codex TOML MCP yazıcısı sonraki bir milestone için planlanmıştır.

## Mimari

```text
wise-skill-hub/
├── wise-skill-hub.js        # ince CLI girişi (argüman ayrıştırma, yardım, yönlendirme, re-export)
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
│   ├── setup-install.js     # kurulum planı/uygulama, yedekler, lockfile, show/install
│   ├── scan.js              # deterministik proje dedektörleri + öneriler
│   ├── doctor.js            # statik hub sağlık motoru, toleranslı frontmatter, skorlama
│   ├── mcp-doctor.js        # statik MCP sağlık motoru, mcp list/doctor/test komutları
│   ├── mcp-probe.js         # canlı MCP probu (stdio NDJSON + HTTP/SSE), secret redaksiyonu
│   ├── security.js          # statik güvenlik tarama motoru, secret-güvenli bulgular, cmdSecurityScan
│   ├── snapshot.js          # yerel hub snapshot'ları: manifest, diff, verify, güvenli restore
│   ├── deps.js              # deps.json şema/denetim motoru (başvurular, döngüler, PATH/env adları) + deps komutları
│   ├── version.js           # CLI sürümü + hub.json minCliVersion uyumluluğu
│   ├── site.js              # katalog verisi + statik HTML üretimi
│   └── serve.js             # salt-okunur yerel HTTP sunucusu (127.0.0.1)
├── skill/wise-skill-hub/    # ajan skill sarmalayıcısı (SKILL.md + SKILL.tr.md)
├── test/                    # birim ve CLI testleri (node:test)
└── docs/                    # tasarım spec'i, uygulama planları, bu rapor
```

- **Sıfır npm bağımlılığı**, CommonJS, yalnız Node gömülü modülleri.
- Tüm kullanıcıya dönük değişiklikler önce planlanır (saf plan nesneleri), sonra uygulanır; dosya sistemi, git, ağ ve sorular enjekte edilebilir — gerçek ana dizine dokunmadan izole testler mümkündür.

## Dağıtım ve kullanım

- Doğrudan GitHub üzerinden dağıtılır; npm yayını gerekmez: `npx -y github:canozturk88/wise-skill-hub <komut>`.
- Sürüm sabitleme: `github:canozturk88/wise-skill-hub#v0.2.0`.
- Lisans: MIT. Paket metadata'sı (`repository`, `homepage`, `bugs`, `files`, `keywords`) ileride npm yayını istenirse hazırdır.

## Kalite ve mevcut durum

- **227 test geçiyor** (`node --test`): config çözümleme, harness tespiti, senkron planlama, setup kurulumu, MCP birleştirme, tarama, statik hub doctor kontrolleri, canlı stdio ve HTTP problu MCP doctor/list/test, statik güvenlik taraması (secret-güvenli bulgular ve CLI sözleşmesi), yerel hub snapshot'ları (manifest bütünlüğü, path traversal, diff/verify, önizleme + yedekli restore), bağımlılık bildirimleri ve sürüm uyumluluğu (`deps list/check/tree`, `minCliVersion`), site üretimi, HTTP sunumu ve CLI alt süreç davranışı.
- **Tamamlanan milestone'lar:** M1 (config, çoklu harness, Git hub, onboarding), M2 (setup'lar, kaynaklar, agent/MCP kurulumu, scan), M2.5 (statik/yerel web kataloğu). Kalite katmanı başladı: statik `doctor` sağlık kontrolü, MCP sağlığı (`mcp list|doctor|test`), `harnesses --json`, statik güvenlik taraması (`security scan`), yerel hub snapshot'ları (`snapshot`) ve bağımlılık bildirimleri + sürüm kontrolü (`deps`, `version`).
- **Sıradaki milestone (M3):** merkezi registry/portal — katalog API'si, kimlik doğrulama ve roller, web'den yayınlama ve onay.

## Bilinen sınırlar

- Eski komut çıktıları (`report`, `sync`, `check`, `apply`, `export-hub`, `import-hub`) Türkçedir; yeni komutlar ile yardım/kullanım iki dillidir (İngilizce/Türkçe, `lang` ile).
- MCP yazımı yalnız JSON yapılandırmalı harness'larda (`claude`, `cursor`) desteklenir; Codex TOML MCP yazıcısı henüz yoktur.
- Şirket hub'larında skill güncellemeleri Git tabanlıdır (`hub pull`); `apply` skills CLI adımını atlar.
- Katalog bir anlık görüntüdür: hub güncellendikten sonra `site` yeniden çalıştırılmalıdır.
- Hub snapshot'ları yalnız yereldir (`~/.wise-skill-hub/snapshots`); zamanlama veya bulut depolama yoktur ve `diff` yalnız bir snapshot'ı güncel hub ile (iki snapshot'ı değil) karşılaştırır.
- Bağımlılık bildirimleri isteğe bağlıdır (`skills/<ad>/deps.json`): otomatik kurulum veya setup bağımlılık çözümü yoktur, agent'lar bağımlılık bildiremez (yalnız bağımlılık hedefi olabilir) ve semver aralıkları (`^`, `~`, `>=`) desteklenmez — `minCliVersion` tam `X.Y.Z` gerektirir.

## Dokümantasyon

- `README.md` (İngilizce) ve `README.tr.md` (Türkçe): kurulum, komutlar, yapılandırma, setup'lar, tarama, web kataloğu, GitHub Actions örneği, yedekleme/geri alma, politikalar.
- `skill/wise-skill-hub/SKILL.md` ve `SKILL.tr.md`: ajanlara yönelik kullanım rehberi.
- `docs/specs/2026-12-18-company-skill-hub-design.md`: ürün tasarım spesifikasyonu.
- `docs/specs/2026-12-18-dependency-management-design.md`: bağımlılık bildirimleri ve sürüm uyumluluğu tasarımı.
- `docs/plans/`: M1, M2, M2.5, Skill Doctor, MCP Doctor, Security Scanner, Snapshot ve Dependency Management uygulama planları.
