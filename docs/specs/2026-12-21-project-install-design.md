# Project Apply Install — Tasarım

**Tarih:** 2026-12-21
**Durum:** Uygulandı (v1.6.0)
**Kapsam:** `project apply <profile> [dir] --install [--locked]` ile profil setup'larının setup-install motoru üzerinden planlanması/kurulması ve JSON/güvenlik sözleşmesi.

## 1. Komut ve bayraklar

```bash
wise-skill-hub project apply <profile> [dir] [--apply] [--install] [--locked] [--json]
```

- `--install`: profilin `setups` listesindeki her setup için `loadCatalog` + `findCatalogEntry` + `buildInstallPlan({entry, resolved, env, locked:false})` ile setup-install planı üretir.
- Varsayılan önizleme: hiçbir dosya yazılmaz (`.wise/profile.json` ve setup hedefleri dahil).
- `--apply --install`: önce `.wise/profile.json` (değişmişse; mevcut davranış ve yedekleme aynı) yazılır, ardından her setup planı `applyInstallPlan` ile uygulanır, sonunda bir kez `cmdSync` çalışır. Profil değişmemiş olsa bile `--install` verildiyse setup kurulumu yine çalışır.
- `--locked`: tüm profil setup planlarının action'ları birleştirilir ve `lockVerificationActions` ile tek seferde `hub.lock.json`'a karşı doğrulanır (lock yok/bozuk veya `lock-missing`/`lock-invalid`/`lock-mismatch` varsa). Hata halinde profil dosyası dahil hiçbir şey yazılmaz, `setup.lockedBlocked` + failure action satırları stderr'e yazılır, çıkış `1`. Apply sonrası `computeOutdated` ile drift tekrar doğrulanır; sapma `setup.lockedDrift` + çıkış `1`.

## 2. Hata ve eksik referans davranışı

- Profildeki setup adı katalogda bulunamazsa `project.installSetupMissing` ile çıkış `1`; `.wise/profile.json` ve hiçbir setup hedefi yazılmaz.
- `missingReferences({resolved, profile})` sonucu `install.missing` olarak JSON'a girer; setup dışı eksik `skills`/`agents`/`mcp` referansları insan çıktısında `project.installMissingRefs` uyarısı olarak basılır (kurulumu engellemez).
- Setup planlarında `env-missing`, `mcp-config-invalid`, `item-missing` gibi failure action'ları normal setup-install davranışıyla `applyInstallPlan` üzerinden raporlanır; herhangi bir setup'ta failure veya sync hatası varsa komut çıkışı `1` olur (profil dosyası ve başarılı action'lar yazılmış olabilir).
- `--apply --install` `syncImpl` ve `env` enjeksiyonunu destekler (testlerde gerçek home/sync etkileşimi olmadan doğrulama).

## 3. JSON sözleşmesi

- `--install` yoksa mevcut sözleşme değişmez: `{ project, profile, file, applied, backup, data }`.
- `--install` varsa `install` alanı eklenir:
  ```json
  "install": {
    "applied": true,
    "locked": false,
    "setups": [
      {
        "name": "web",
        "source": "hub",
        "actions": [{ "kind": "harness-agent-write", "harness": "claude", "name": "reviewer" }],
        "result": { "done": [], "failed": [], "skipped": [] }
      }
    ],
    "missing": { "setups": [], "skills": [], "agents": [], "mcp": [] },
    "failed": 0,
    "syncCode": 0
  }
  ```
  Önizlemede `install.applied=false`, `result: null`, `failed`/`syncCode` yoktur. Apply'da `result` `applyInstallPlan` çıktısının sanitize edilmiş kopyasıdır.
- **Secret güvenliği:** JSON'daki tüm action'lar `sanitizeInstallAction` ile yalnız `{ kind, harness, name, type, vars, reason, error, message, file }` alanlarına indirgenir; `config`, `content`, `fromDir`, `fromFile`, `toDir`, `toFile` ve açılmış MCP env/header değerleri asla JSON'a yazılmaz. İnsan action satırları mevcut `setup.action` mesajını kullanır.

## 4. Testler ve sınırlar

- Testler: preview yazmaz + JSON `install` sözleşmesi; apply'da profil + agent/MCP yazımı, tek sync çağrısı, env secret'ının JSON'da bulunmaması, ikinci apply idempotentliği; `--locked` eksik lock engeli, eşleşen lock ile başarı, eksik setup reddi; CLI `--install` preview/apply.
- Sınırlar: Profil setup'ları sıralı önceden hesaplanan planlarla uygulanır; birden fazla setup aynı hub skill'ini hedefliyorsa ikinci planın aynı/skip davranışı ilk apply sonrası duruma göre yeniden hesaplanmaz (setup-install idempotent skip'leri ve aynı içerik kopyaları sorun çıkarmaz). Profildeki `skills`/`agents`/`mcp` listeleri doğrudan kurulmaz; kurulum setup'lar üzerinden yapılır.
