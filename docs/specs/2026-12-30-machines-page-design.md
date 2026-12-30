# Makine Karşılaştırma — Web Portalı Tasarımı

**Tarih:** 2026-12-30
**Durum:** Öneri (kullanıcı onayı bekliyor)
**Kod tabanı:** wisehub 1.24.0 (`~/Projects/wisehub`)

## Amaç

İki bilgisayarı (ör. eski Windows makinesi ve yeni Mac) olan bir kullanıcının, web portalında tek bakışta görmesini sağlamak:

- **Bu makinede eksik olan** (diğer makinede olup bunda olmayan) skill / agent / MCP / setup,
- **sadece bu makinede olan** (fazla) içerik,
- **farklı / eski / yeni** olan skill'ler, harness farkları, işletim sistemi notları.

İki kullanım senaryosu da aynı sayfayla karşılanır:

1. **Lokal portal** (kullanıcının kendi makinesinde `registry serve`): "Bu makine (canlı)" ↔ kayıtlı diğer makine. Bilgisayar değiştiren kullanıcı neyin eksik kaldığını görür.
2. **Şirket / merkezi portal** (bir yerde çalışan `registry serve`): hub'a kaydedilmiş tüm makinelerin listesi ve **iki kayıtlı makine** arasında karşılaştırma; hangi makinede ne var, diğerinde ne yok.

Bugün bu bilgi yalnızca `wisehub machine compare` terminal çıktısında (metin/JSON/Markdown) var. Hub'daki `machines/<slug>.json` dosyaları secret-free durum kayıtlarıdır (ad, sayım, platform, harness, skill adı/sürümü/hash); bu makinenin durumu `collectMachineState` ile canlı hesaplanır. Portal (`registry serve`) şu an `/` hub kataloğu ve `/dashboard` (katalog + "This machine" özeti) sunar; makineler arası görünüm yoktur.

## Kapsam

**Dahil**

- `GET /machines` (ve `HEAD`) — sunucu tarafında render edilen, kendi kendine yeten HTML sayfa (dış varlık/JS yok, dashboard ile aynı görsel dil, açık/koyu tema, mobil).
- **Makineler listesi:** hub'daki `machines/*.json` durumları — ad, slug, platform (os/arch), kayıt tarihi, wisehub sürümü, sayımlar (skill/agent/MCP/setup); bu makineye ait kayıt "bu makine" rozetiyle işaretlenir (`localMachineSlug` eşleşmesi).
- **Karşılaştırma:** sol taraf `Bu makine (canlı)` ya da kayıtlı bir makine; sağ taraf kayıtlı bir makine. Varsayılan: `Bu makine (canlı)` ⇄ en son kayıtlı **diğer** makine (yerel slug hariç; CLI `machine compare` varsayılanıyla aynı). Seçim `?a=this|<slug>&b=<slug>` query parametreleriyle yapılır; form + "Karşılaştır" düğmesi (JS gerekmez).
- **Sonuç bölümleri** (CLI `machine compare` ile aynı hesap ve terimler):
  - özet sayaçlar: A'da eksik / A'da eski / A'da yeni / farklı / sadece A'da, aynı olan skill sayısı;
  - A'da eksik olan skill'ler (sürüm, hub'dan alınabilir mi), aynı başlık altında agent / MCP / setup eksikleri;
  - sadece A'da olan skill / agent / MCP / setup;
  - A'da eski / A'da yeni / farklı (conflict) skill'ler (sürüm bilgisiyle);
  - harness farkları (etkin / devre dışı / yok);
  - işletim sistemi farklıysa OS notları (`machine.os.*` metinleri);
  - `machine.exclude` ile hariç tutulan skill'ler (ad + hangi tarafta);
  - güvenlik bulguları (varsa; CLI'daki `attachExtras` çıktısı);
  - eksik yerel ortam değişkeni **adları** (yalnızca A = bu makine canlı iken; değerler asla).
- **Boş/bozuk durumlar:** hiç kayıtlı makine yoksa sayfa açıklayıcı bir mesaj + komut ipucu (`wisehub machine save "<ad>"`, `wisehub machine push "<ad>" --apply`) gösterir; geçersiz/bozuk state dosyaları atlanır, uyarı satırı olarak listelenir; canlı durum alınamıyorsa (ör. ev dizini yok) "bu makine" seçeneği pasif olur, kayıtlı-kayıtlı karşılaştırma yine çalışır.
- **Navigasyon:** portal `/` başlığında `Makineler` linki ve `/dashboard` yan menüsünde `Machines` linki; `/machines` sayfasından dashboard ve katalog linkleri.

**Hariç (bilinçli olarak yapılmayacak)**

- Yazma/uygulama yok: `machine pull --apply`, `machine sync`, `machine push` butonları yok (portal salt-okunur kalır); yalnız komut ipucu metinleri.
- Yeni JSON API yok (ihtiyaç sonra `/api/v1/machines` olarak eklenebilir).
- Canlı uzak makine durumu toplanmaz: merkezi portalda yalnız hub'a push edilmiş `machines/*.json` görünür. İki kayıtlı makine karşılaştırmasında "eksik" hub kaynağına göre değil, iki durumun hash/sürüm bilgisine göre hesaplanır; `available` alanı yine hub'daki `skills/<ad>` dizinine bakar.
- `wisehub site` statik çıktısına makine bölümü eklenmez; kimlik doğrulama/rol modeli değişmez (sayfa `/dashboard` ile aynı erişim kurallarına tabidir).

## Yaklaşımlar (kullanıcı seçimi)

- **A — Tek `/machines` sayfası, iki görünüm** *(seçildi)*: liste + iki taraflı karşılaştırma aynı sayfada; lokal ve merkezi senaryoyu birlikte karşılar.
- **B — İki ayrı yer** (dashboard içi lokal bölüm + ayrı merkezi sayfa): daha çok kod yolu ve "nerede bakacağım" karışıklığı; reddedildi.
- **C — Yalnız kayıtlı-kayıtlı karşılaştırma** (`machine save` şartı): en basiti ama Mac'te "şu an bende eksik ne" akışını zayıflatıyor; reddedildi.

## Tasarım kararları

1. **Rota ve davranış:** `registry serve` içinde `GET /machines`; `HTML_HEADERS` (mevcut güvenlik başlıkları) ile 200; `HEAD` gövdesiz; diğer metotlar mevcut 405 davranışı. Sayfa her istekte taze hesaplanır (önbellek yok). Kayıtlı durumlar CLI `machine compare` ile **aynı kaynaktan** okunur: `resolveMachineSource({ resolved })` (ağ yok, `fetch:false` — yerinde hub ise `hubRoot`, `machine.repo` yönetilen klonu varsa klon dizini, yoksa `hubRoot`'a düşer); `listMachineStates({ dirs: searchDirs })` ve `planMachineCompare({ ..., sourceDir: src, dirs: searchDirs })` bu kaynakla beslenir. Canlı durum `collectMachineState` (karşılaştırma içinde) ile alınır.
2. **Karşılaştırma çekirdeği:** `planMachineCompare` opsiyonel `hereState` parametresi kazanır. Verilirse `collectMachineState` çağrılmaz, `here` bu kayıttan `normalizeState` ile kurulur; tüm alanlar (`skills`, `agents`, `mcp`, `setups`, `harnesses`, `osNotes`, `platform`, `excluded`, `summary`) aynı şekilde doldurulur. Böylece iki **kayıtlı** durum için de aynı plan üretilir; `hereState` yokken davranış ve dönüş sözleşmesi bugünküyle birebir aynıdır (CLI, `machine pull/sync`, mevcut testler değişmez).
3. **Ekler:** `attachExtras(plan, { resolved, env })` CLI ile aynı şekilde çağrılır (güvenlik + eksik env adları). Sayfada:
   - güvenlik bulguları her iki modda (varsa) gösterilir;
   - eksik yerel env adları **yalnız** sol taraf canlı "bu makine" iken gösterilir (merkezi portalda sunucunun env'i yanıltıcı olur); değerler hiçbir koşulda okunmaz/yazılmaz.
4. **Seçim kuralları:**
   - `a` yoksa ve canlı durum kullanılabilirse `this`; `b` yoksa CLI'daki gibi yerel slug dışındaki en son kayıtlı makine; böyle biri yoksa en son kayıtlı makine. Hiç kayıtlı makine yoksa karşılaştırma bölümü gösterilmez, ipucu gösterilir.
   - **Canlı durum kullanılabilirliği:** `a=this` yalnız `resolved.paths.skillsDir` gerçek bir dizin olarak varsa (ve `collectMachineState` hata vermiyorsa) sunulur. Dizin yoksa/okunamıyorsa canlı seçenek pasif olur; varsayılan `a`, `b`'den farklı en son kayıtlı makine (yoksa `b` ile aynı olmayan başka aday; tek makine varsa karşılaştırma yine o makineyle hesaplanır) olur ve açıklayıcı not eklenir. Bu kontrol, kayıtlı makinesi olmayan/boş bir merkezi sunucuda yanıltıcı "0 skill'li bu makine" görünümünü önler.
   - Bilinmeyen `a`/`b` değeri → sayfa 200 kalır, seçiciler gösterilir, açık bir hata notu ("bilinmeyen makine: x") çıkar.
   - `a` ile `b` aynı kayıtlı slug ise "aynı makine seçildi" notu gösterilir; karşılaştırma yine hesaplanır, farklar boş çıkar.
   - Aynı slug'lı kayıt birden çoksa `listMachineStates` kuralı geçerli (sonraki dizin kazanır).
   - **Mod ayrımı yok:** Sayfa her yerde aynı davranır; sunucunun kendi makinesi de "Bu makine (canlı)" olarak sunulur (etiket "bu portal'ı çalıştıran makine"). Merkezi şirket portalında operatör/kullanıcı iki kayıtlı makineyi seçer veya `?a=<slug>&b=<slug>` linki paylaşılır; ayrı bir config/flag/mode tespiti yoktur. Merkezi sunucuda `a=this` seçilirse görülen "eksik env" sunucunun env'idir; sayfa bunu etiketinde açıkça belirtir.
5. **Hedef eşleme:** `?a=` / `?b=` değerleri slug (`windows-1`) veya görünen ad (`Windows 1`) olabilir; `findMachine` benzeri büyük/küçük harf duyarsız eşleşme kullanılır (`this` özel değeri ayrı tutulur). State dosyalarındaki ad/slug `normalizeState` ile doğrulanmıştır.
6. **Secret güvenliği:** Sayfada yalnız state dosyalarının secret-free alanları, skill/agent/MCP/setup **adları**, env **adları** ve hash/sürüm bilgisi bulunur; token/değer yoktur. Dosya içeriğinden gelen tüm dinamik metinler HTML-escape edilir (skill adı, platform, harness id, uyarı dosya yolu vb.). Bilinmeyen query değerleri de escape edilerek hata notunda gösterilir.
7. **Dil:** Sayfa etiketleri `resolved.config.lang` (en/tr, varsayılan en) ile `messages.js` üzerinden çevrilir; yeni `machines.*` anahtarları en+tr eklenir. Bölüm başlıklarında eldeki `machine.section.*` / `machine.os.*` / `machine.compare.*` metinleri uygun yerde yeniden kullanılır; makine/skill adları veri olarak kalır.
8. **Görsel dil:** Dashboard ile aynı CSS değişkenleri/kart düzeni; ≤1000px genişlikte tek sütun, mobil uyumlu; sayfa içi bağlantılar (`← Dashboard`, `Katalog`). Yeni istemci tarafı JS gerekmez (form GET ile çalışır).
9. **Navigasyon:** `renderSiteHtml(options)` yeni `machinesHref` opsiyonu alır; `registry serve` `/machines` geçirir, statik `wisehub site` çıktısı mountsuz kalır. `renderDashboard` yan menüsüne `/machines` linki eklenir.
10. **Modül düzeni:** Yeni `src/machines-page.js`: hedef seçim çözümleyici + `renderMachinesPage(...)` (plan çağırmaz; hazır plan/durum listesini işler ya da seçimi çözer — plan çözümü `registry.js` rotasında `machine.js` + `attachExtras` ile yapılır). `src/registry.js` yalnız rota + veri toplama + nav linki ekler. `src/machine.js` yalnız `hereState` desteği alır.

## Arayüz taslağı (metin)

```
Makineler                                        ← Dashboard · Katalog
Kayıtlı makineler
  ● Bu makine (Mac)   darwin/x64   bugün      skill 147 · agent 1 · MCP 2 · setup 2
    Windows 1         win32/x64    2026-12-29 skill 145 · agent 1 · MCP 2 · setup 2

Karşılaştır: [Bu makine (canlı) ▾] ⇄ [Windows 1 ▾]  (Karşılaştır)

Özet: A'da eksik 0 · A'da eski 0 · A'da yeni 0 · Farklı 0 · Sadece A'da 2 · Aynı 145

Bu Mac'te eksik (Windows 1'de var)
  (yok)
Sadece bu Mac'te (Windows 1'de yok)
  Skill: computer-use, ego-browser
A'da eski / A'da yeni / Farklı
  (yok)
Harness'ler
  codex: etkin ⇄ devre dışı · copilot: etkin ⇄ devre dışı
İşletim sistemi notları (darwin/x64 ⇄ win32/x64)
  - ...
Eksik yerel değişkenler (1)
  CLOUDFLARE_API_TOKEN (cloudflare) — yalnız ad
```

Merkezi portalda aynı sayfa: liste hub'a push edilmiş makineleri gösterir; karşılaştırmada kullanıcı iki kayıtlı makineyi seçer (`a=windows-1&b=mac`).

## Modüller / dosyalar

- `src/machine.js` — `planMachineCompare({ ..., hereState })`; `hereState` verilince normalize + canlı toplama yok. Dönüş şekli değişmez.
- `src/machines-page.js` — hedef seçimi yardımcıları (`resolvePair` vb.) + `renderMachinesPage({ resolved, states, warnings, pair, plan, liveAvailable, lang, ... })`.
- `src/registry.js` — `/machines` rotası (veri toplama: `listMachineStates`, `localMachineSlug`, hedef seçimi, `planMachineCompare` + `attachExtras`, render); `/` için `machinesHref`; dashboard yan menüsü linki.
- `src/site.js` — `renderSiteHtml` `machinesHref` opsiyonu.
- `src/messages.js` — `machines.*` en/tr anahtarları (mevcut `machine.*` anahtarlarıyla çakışmadan).
- `test/machine.test.js`, `test/registry.test.js`, `test/site.test.js`, gerekirse yeni `test/machines-page.test.js`.
- `README.md`, `README.tr.md`, `docs/reference.md`, `docs/reference.tr.md`, `CHANGELOG.md` (portal bölümüne `/machines`; iki dilli).

## Test odağı

- `hereState`: iki kayıtlı durum karşılaştırması (A⇄B ters çevirince "eksik"/"sadece" yer değiştirir, aynı/farklı doğru); `hereState` yokken plan çıktısı değişmez (mevcut testler).
- `/machines` HTTP: liste + "bu makine" işareti; varsayılan karşılaştırma (this ⇄ en son diğer); `?a=&b=` ile kayıtlı-kayıtlı; ad/slug eşleşmesi; bilinmeyen hedef notu; kayıtlı makine yokken boş durum + ipucu; bozuk state dosyası uyarısıyla atlanır; `a=this` canlı durum yokken pasif; `HEAD` 200 gövdesiz; `POST` 405.
- Güvenlik: state/skill adlarındaki `<script>` escape edilir; eksik env değeri sayfada asla görünmez (yalnız ad); `a`/`b` query değeri escape edilir.
- Navigasyon: `/` portal sayfasında `/machines` linki; `/dashboard`'da link; statik `wisehub site` çıktısında makine linki/çıktısı yok.
- Görsel/işlevsel regresyon: mevcut `/`, `/dashboard`, API testleri geçer; `registry serve` auth/rol davranışı değişmez.

## Açık sorular (onay öncesi)

- Yayın akışı: sürüm 1.25.0'a yükseltilsin mi (package.json + CHANGELOG girdisi), yoksa yalnız bu özellik dosyaları mı eklensin? (Öneri: normal akış — 1.25.0, CHANGELOG girdisi.)

*İnceleme sonrası netleşenler (tasarımcı kararı):* sayfa mod ayrımı yapmaz (karar 4); canlı durum kullanılabilirliği `skillsDir` gerçek dizin kontrolüne bağlandı (karar 4); kayıtlı makine durumları CLI ile aynı kaynaktan (`resolveMachineSource`, ağsız) okunur (karar 1); sayfa adı `Makineler`/`Machines`, yol `/machines`.
