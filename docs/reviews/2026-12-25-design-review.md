# wisehub — Tasarım İncelemesi ve Uygulama Planı

**Tarih:** 2026-12-25
**İncelenen sürüm:** 1.19.2 (344 test yeşil)
**Yöntem:** Kaynak kodunun tamamı (src, wisehub.js, testler, dokümanlar) paralel incelemelerle okundu. 🔴 bulguların tamamı koddan ayrıca doğrulandı; altısı bu makinede deneylerle tekrar edildi (geçici dizin / sahte HOME; gerçek hub'a yalnız salt-okunur komutlar değdi).

## Özet

- Tasarım hatasının üç kök nedeni var: (1) Windows'ta `shell:true` kullanımı, (2) ortak bir "güvenli yazma" modülünün olmaması, (3) güven katmanının rozet üretip dağıtımı yönetmemesi.
- Özellik tarafındaki en büyük boşluk seçici kurulum: hub'daki tüm skill'ler her harness'e linkleniyor. Örnek gerçek hub: 94 skill, ~29,7K karakter açıklama (≈7,4K token), her oturumda her harness'te (claude 95, opencode 97, pi 96 girdi).

## Bulgular — Yanlış / riskli tasarım

### 🔴 Yüksek

1. **Alt komuttan sonra `--help` yutuluyor, komut çalışıyor** — `wisehub.js` `parseCliArgs`/`runCli`. `--help` yalnız ilk argüman olarak tanınıyor; `sync --help` gerçek sync yapıyor. Bilinmeyen bayraklar yok sayılıyor (`--dryrun` → gerçek sync); `--apply=false` doğru sayılıyor (`"false"` string). `--version` yok.
2. **Windows'ta `shell:true` — tek kök neden, dört belirti**
   - `src/updates.js` `checkUpdate`: `hub.json` `updates.*.pkg` doğrudan cmd.exe'ye gidiyor; salt-okunur `check` komutunda komut çalıştırılabiliyor.
   - `src/transfer.js` `defaultTarImpl`: `export-hub`/`import-hub` yolda boşluk olunca bozuk.
   - `src/mcp-probe.js`: `mcp test --live` yalnız `cmd.exe`'yi öldürüyor; sunucu yaşıyor, CLI kapanmıyor.
   - `src/updates.js` `cmdApply`: `apply --update` komutu boşlukla bölünüyor (tırnaklar bozuluyor).
3. **Güvenlik tarayıcısı Markdown başlık/madde satırlarını atlıyor** — `src/security.js` `COMMENT_LINE_RE` (`#`, `*`). Aynı zararlı satırlar düz yazıda bulgu veriyor, `# ` / `* ` önekiyle 0 bulgu. `setups/` ve `profiles/` hiç taranmıyor; MCP/hook JSON değerlerinde `hardcoded-secret` kapsam dışı.
4. **Hook'lar imzanın ve lock'un dışında** — `src/signing.js` `buildCatalogSummary` `hooks/` kapsamıyor; `hooks install` adsız çağrıda tüm tanımları kuruyor; göreli komut yollarına izin var.
5. **Harness MCP config'e ilk yazışta yedek yok** — `src/setup-install.js` `harness-mcp-add` (sunucu adı yoksa dosya var olsa da yedeksiz yazılıyor); aynı dosyaya iki güncelleme birbirinin yedeğini eziyor.
6. **Codex TOML tablosu merge değil replace** — `src/toml.js` `mergeTomlMcpServer`: kullanıcının ek anahtarları ve yorumları düşüyor.
7. **`collection update --apply` atomik değil, geri alma yok** — `src/collection-update.js`; yedekler aynı gün üzerine yazıyor; `catalog.json` doğrudan yazılıyor (yarım kalırsa tüm öğeler `approved`'a düşüyor, karantina dahil); arşiv yolu Windows'a göre zayıf (`SKILL.md:ads`, `C:/x`).

### 🟡 Orta

- `init` onaydan önce klonluyor ve config yazıyor; README bunun tersini söylüyor.
- Onay kuyruğu karara bağlı kayıtları da 500 sınırına sayıyor ve hiç temizlenmiyor.
- `quarantined`/`deprecated` yalnız rozet; `sync` her skill'i linkliyor.
- Yazmalar atomik değil; yedekler temizlenmiyor ve çözülmüş MCP secret'larını içeriyor.
- Doctor puanı makinedeki harness'lere göre değişiyor; eval salt biçim regex'i.
- Registry her istekte tam tarama yapıyor; proxy modunda rate limit kimlik doğrulamasından sonra; audit log 512 KB'ta sessizce duruyor.
- Config yokken dil sabit Türkçe; İngilizce kullanıcı Türkçe çıktı alıyor.
- Spawn testleri `shell:true` yollarını hiç koşmuyor; `test/cli.test.js` gerçek HOME'a bağlı.
- Ekosistem: Agent Skills spec'inde sürüm `metadata.version` altında; `isValidName` spec'ten gevşek; Codex'in kullanıcı yolu `$HOME/.agents/skills`.

### Mimari

- Döngüsel bağımlılık: `agents → setups → git → signing → versioning → doctor → agents`.
- `src/registry.js` 2442 satır (büyük bölümü dashboard şablonu); komut yüzeyi altı yerde elle senkronize.
- Durum beş dosyaya dağılmış; `collection update --apply` review edilen `catalog.json`'ı yerelde değiştiriyor.

### Sağlam olanlar

- Web katmanında XSS bulunamadı; TOML parser'ı yorumları koruyan parça değiştirme yaklaşımıyla gerekçeli; symlink/traversal guard'ları tutarlı; `docs/report.md` sınırlamaları dürüstçe listeliyor.

## Uygulama Planı

Dal: `work/1.20-review-followups`. Hedef sürüm: 1.20.0.

### Temel (hardening)

| ID | Görev | Durum |
|---|---|---|
| H01 | CLI çerçevesi: alt komut `--help`, bilinmeyen bayrak reddi, `--flag=false`, `--version`, `--verbose`, kullanım hatalarında exit 2 | [x] |
| H02 | `src/spawn.js`: shellsiz çalıştırma, .cmd shim güvenliği, süreç ağacı sonlandırma; updates/transfer/mcp-probe geçişi | [x] |
| H03 | Tarayıcı: Markdown satır filtresi, setups/profiles/hub.json taraması, JSON değerlerinde secret, kötü niyetli test korpusu | [x] |
| H04 | Hook'lar imza kapsamında; göreli komut kuralı; yedek çakışması | [x] |
| H05 | MCP yazma güvenliği: ilk yazışta yedek, dosya başına tek yedek, atomik yazma | [x] |
| H06 | Codex TOML anahtar koruyan merge | [x] (tablo gövdesindeki yorumlar korunmaz) |
| H07 | `collection update`: atomik + geri alma, önizleme/uygulama tutarlılığı, Windows yol denetimi | [x] |
| H08 | `init`: onaydan önce mutasyon yok, plan yeniden hesaplama, `--dry-run`, `--json` | [x] (red halinde klon/config geri alınır; geri alma günlüğe yazmaz) |
| H09 | Registry: kuyruk sayımı/prune/atomik, ön-kimlik rate limit, audit döndürme, istek önbelleği | [~] `registry serve` tamam; `src/serve.js` sertleştirilmedi |
| H10 | `src/safe-write.js` her yerde + `backup list\|undo\|prune` | [x] |
| H11 | Dil: yerel ayarı varsayılanı; legacy Türkçe sabitlerin `t()` yoluna alınması | [~] varsayılan dil yerel ayarı + sync/report/transfer çevrildi; `usage()` literalleri spec'ten üretilmiyor |
| H12 | Testler hermetik + Windows gerçek spawn testleri | [x] |
| H13 | `apply`: `npx skills` çağrısının doğrulanması / isteğe bağlı sürüm sabitleme | [x] |
| H14 | `setup publish`: önizleme varsayılan + güvenlik taraması | [x] |
| H15 | Doctor: hub skoru ile makine uyumu ayrı | [x] |
| H16 | Eval: kod çitlerinin dışında ölçüm | [x] |
| H17 | Upstream kontrolü: timeout, eşzamanlılık, semver, lstat, skill başına sağlık | [x] |
| H18 | Katalog fail-open: geçersiz `catalog.json` → durum `unknown` | [x] |
| H19 | Snapshot mod koruma, `snapshot prune`, history `truncated` | [x] |
| H20 | `import-hub`: symlink reddi + bütünlük manifesti | [x] |
| H21 | Sync: kopya fallback uyarısı, hash uyumu, düşük şiddetli düzeltmeler | [x] |

### Özellikler

| ID | Görev | Durum |
|---|---|---|
| F01 | Context bütçesi raporu + description çakışma tespiti + doctor bütçe uyarısı | [~] `context` + `--collisions` var; doctor bütçe uyarısı eklenmedi |
| F02 | Skill setleri (seçici kurulum) + kanonik mod | [x] |
| F03 | Eskime / yeniden adlanma önerisi | [x] |
| F04 | `setup uninstall`, `mcp remove` | [x] |
| F05 | `collection update --all`, `--add-new`, `--restore`, `collection add` | [x] |
| F06 | Sync drift adları + `sync --adopt` | [x] |
| F07 | `registry queue prune` + dashboard/updates önbelleği | [x] |
| F08 | Spec lint (`doctor --spec`) | [x] |
| F09 | Marketplace dışa aktarımı | [x] `codex` pazar dosyası hariç |
| F10 | Kullanım analizi (`usage`) | [~] yalnız Claude Code kayıtları |
| F11 | Koleksiyon kaynakları için SHA pinleme | [x] |
| F12 | Güncelleme bildirimi hook'u (`check --if-stale`) | [x] |
| F13 | Skill başına fitness skoru | [x] |
| F14 | DX: self-update kontrolü, sürüm literalinin tek kaynağı, CI iyileştirmeleri | [~] self-update yalnız `check`'te (`outdated --upstream` değil); sürüm literal'i tek kaynaktan okunmuyor |

### Dokümantasyon

| ID | Görev | Durum |
|---|---|---|
| D01 | README EN/TR, CHANGELOG, SKILL.md ×2, `docs/report(.tr).md`, sürüm 1.20.0 | [x] |

### Kalan işler (1.20.0 sonrası)

- `outdated --upstream` `wisehub-cli` self-update girdisini listelemiyor (yalnız `check` raporluyor).
- `src/serve.js` (`wisehub serve`) 405 `nosniff`/`no-store`, CSP/frame başlıkları, bozuk hedefte 400 ve açık timeout sertleştirmesini almadı.
- `src/catalog.js` `setups/*.json` / `profiles/*.json` güvenlik bulgularını katalog öğelerine bağlamıyor.
- `contextBudgetTokens` `wisehub config` çıktısında yok (`context` ham config/hub.json okur); doctor bütçe uyarısı yok; `context` harness sayıları skill seti farkında değil.
- `usage` yalnız Claude Code; `Skill` + `<command-name>` kayıtları tekilleştirilmiyor; gerçek kayıt yapısı canlı dizine karşı doğrulanmadı.
- CLI: fazladan pozisyonel argüman reddi (`wisehub sync extra`), tüm değer bayrakları için değersiz reddi, `wisehub help <komut>`, `-h`/`-v` dışı kısa bayrak doğrulaması, `usage()` literallerinin spec'ten üretilmesi.
- `setup uninstall`: `sha256` öncesi lock girdileri `skip-unknown-content` (`--force` yok); `setup install --json` yok; `init --json` `--yes` olmadan sorar; `init` geri alma günlüğe yazmaz.
- `collection add` SHA pin kaydetmez (ilk `collection update --apply` kaydeder); pin sorgusu her çalıştırmada bir REST çağrısı.
- `mcp remove --force` yok; Codex TOML merge tablo gövdesindeki yorumları korumaz.
- Marketplace: `codex` pazar dosyası yok (resmi değer kümeleri yayımlanmamış); hook'lar eklentiye bağlanmaz; `marketplace --prune` yok; çıktı biçimleri canlı kurulumla test edilmedi.
- Skill setleri: `env snapshot` `canonical` kaydetmez; `sync --save` legacy modda reddedilir.
- Mimari: `agents → setups → git → signing → versioning → doctor → agents` döngüsü ve `src/registry.js` boyutu (dashboard şablonu) değişmedi.
