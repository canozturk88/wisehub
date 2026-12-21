# Lock Enforcement & Upstream Outdated — Tasarım

**Tarih:** 2026-12-21
**Durum:** Uygulandı (v1.5.0)
**Kapsam:** `setup install --locked` ile `hub.lock.json` zorlaması ve `outdated --upstream` ile isteğe bağlı GitHub/npm güncellik kontrolü.

## 1. `setup install --locked`

- **Amaç:** Setup kurulumunun sonuç hub'ını `hub.lock.json` ile birebir eşleşmeye zorlamak; lock dosyası asla otomatik güncellenmez.
- **Planlama (`buildInstallPlan({locked:true})`):**
  1. `readHubLock({resolved})` ile lock okunur. Yoksa `lock-missing`, bozuk/geçersiz/symlink ise `lock-invalid` failure action'ı eklenir.
  2. Geçerli lock varsa mevcut hub `buildLock()` ile parmak izlenir; planlanan `hub-skill-copy` / `hub-skill-overwrite` action'ları için kaynak klasörün `fingerprintSkillDir` + `readSkillVersionFromDir` değerleri simüle edilen skill haritasına yazılır.
  3. `diffLockSkills(simulated, lock.skills)` sonucu `added` → `lock-mismatch:unlocked`, `removed` → `lock-mismatch:missing`, `changed` → `lock-mismatch:changed` (locked/current sürüm alanlarıyla) action'larına dönüşür.
  4. Herhangi bir lock failure varsa `plan.locked = true, plan.lockedBlocked = true`; action'lar normal plan action'larının sonuna eklenir.
- **Davranış:**
  - `cmdSetupInstall` lock failure'larını `✗` ile basar, `setup.lockedBlocked` mesajı yazar ve önizleme/`--apply` fark etmeksizin çıkış `1` döner; hiçbir dosya yazılmaz, sync çalışmaz.
  - `applyInstallPlan` `plan.lockedBlocked` veya `lock-*` action'ı görürse erken döner (`done: []`, `failed` lock/failure action'ları, `skipped: []`, `lockedBlocked: true`); hiçbir yazma/backup yapılmaz.
  - Lock ile birebir eşleşen kaynak skill, sapmış hub skill'ini lock içeriğine geri getirebilir (`hub-skill-overwrite` simülasyonu lock'a uyar); lock'ta olmayan yeni skill eklemek veya farklı içerik/sürüm yazmak engellenir.
  - Lock eşleşiyorsa hub skill'lerine dokunmayan agent/MCP/link yazımları normal `--apply` akışıyla yapılabilir.
  - Locked `--apply` sonrası `computeOutdated()` tekrar çalıştırılır; sapma oluştuysa `setup.lockedDrift` ile çıkış `1`.
- **Yeni action türleri:** `lock-missing`, `lock-invalid`, `lock-mismatch` (hepsi `FAILURE_KINDS` içinde; `actionDetail` kısa neden/eksik lock mesajı verir).

## 2. `outdated --upstream`

- **Varsayılan `outdated` değişmez:** yalnız yerel drift karşılaştırması, çevrimdışı; `fetch`/`npm` çağrılmaz, JSON'da `upstream` alanı olmaz. `cmdOutdated` offline çağrıda senkron sayı döndürür (geriye uyumlu); `upstream:true` verildiğinde Promise döner (CLI `await` eder).
- **Veri kaynakları:**
  - `.skill-lock.json` (`resolved.paths.lockFile`) içindeki geçerli nesne girdilerinden adı `hub.lock.json` skill'lerinde bulunanlar ve `sourceType !== "setup"` olanlar `checkUpstream` ile GitHub API'ye (`commits?per_page=1&path=<skill dir>/`) sorulur; `updatedAt`/`commit` karşılaştırması mevcut `checkUpstream` mantığıyla yapılır.
  - `resolved.config.updates` haritasındaki her araç `checkUpdate` ile npm `latest` / `versionFile` karşılaştırmasına sokulur (`runImpl` test enjeksiyonu için geçirilebilir).
- **JSON çıktısı:** Mevcut alanlar korunur; ek olarak:
  ```json
  "upstream": {
    "skills": [{ "name": "...", "source": "...", "outdated": true, "...": "checkUpstream alanları" }],
    "tools": [{ "id": "...", "local": "1.0.0", "latest": "2.0.0", "npmError": null, "outdated": true }],
    "summary": {
      "skillsChecked": 1, "skillsOutdated": 1, "skillErrors": 0,
      "toolsChecked": 1, "toolsOutdated": 1, "toolErrors": 0, "errors": 0
    },
    "outdated": true
  }
  ```
- **İnsan çıktısı:** Mevcut yerel drift satırlarının ardından `outdated.upstreamHeader` altında güncel olmayan skill/araç, hata ve not satırları ile `outdated.upstreamSummary` yazılır.
- **Çıkış kodu:** `locked:false` (lock yok/bozuk) → `1`; aksi halde yerel `outdated` **veya** `upstream.outdated` **veya** `upstream.summary.errors > 0` ise `1`, değilse `0`.
- **Ağ güvenliği:** Yalnız `--upstream` açıkça verilince ağa çıkılır; GitHub API auth token kullanılmaz; `checkUpstream` hataları (limit/HTTP/ağ) `errors` sayılır, ham secret basılmaz.

## 3. Yardımcı API'ler

- `readSkillVersionFromDir(skillDir)` / `fingerprintSkillDir(dir)`: keyfi skill klasörü için sürüm ve içerik parmak izi (`skillFingerprint`/`readSkillVersion` bunları sarar).
- `diffLockSkills(currentSkills, lockedSkills)`: `computeOutdated` ve lock simülasyonu tarafından paylaşılan `{ added, removed, changed }` hesabı.
- `collectUpstreamOutdated({resolved, lock, fetchImpl, runImpl})`: upstream skill/araç sonuçlarını ve özetini üretir.

## 4. Testler ve sınırlar

- Testler: eksik/bozuk/eşleşen lock, hub drifti, unlocked yeni skill, eşleşen kaynakla drift geri getirme, `applyInstallPlan` erken dönüş, CLI `--locked` preview/apply; `outdated --upstream` GitHub+npm güncel/güncel değil, `.skill-lock` filtreleme, insan/JSON çıktısı, offline `fetch` çağrılmaması, CLI `--upstream --json`.
- Sınırlar: Upstream GitHub kontrolü `.skill-lock.json` kaynak metadata'sına bağlıdır; auth token/rate-limit yönetimi yoktur (403/429 hata olarak raporlanır). `hub.lock.json` dış araç sürümlerini kilitlemez; yalnız hub skill içerik/sürümlerini kapsar.
