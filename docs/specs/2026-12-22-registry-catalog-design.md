# Registry Katalog Metadata + Güven Rozetleri + Arama + Denetim Günlüğü — Tasarım

**Tarih:** 2026-12-22
**Durum:** Uygulandı (v1.8.0; madde 4 faz 4.1)
**Komutlar:** `registry index [--json]`, `registry serve [--port <port>]`, `registry audit [--limit <n>] [--json]`

## Amaç

Hub deposunu şirket içi bir "AI geliştirme ortamı ansiklopedisi" olarak gezilebilir ve güvenilir hale getirmek: isteğe bağlı editoryal metadata, mevcut kalite komutlarından hesaplanan güven rozetleri, filtrelenebilir arama API'si, gelişmiş dashboard ve yerel yayın denetim günlüğü. Gerçek kaynak Git hub'ıdır; registry salt-okunur yerel ayna olarak kalır, hesap/DB/SSO bu fazda yoktur.

## Katalog metadata (`<hubRoot>/catalog.json`)

```json
{
  "version": 1,
  "items": {
    "skills/alpha": {
      "owner": "Platform Team",
      "team": "Core",
      "collection": "BMAD Method",
      "source": "https://github.com/bmad-code-org/BMAD-METHOD",
      "status": "approved",
      "tags": ["docs"],
      "notes": "Kısa kullanım notu",
      "changelog": "v1.2 örnekler iyileştirildi",
      "replacement": "skills/beta",
      "reviewedBy": "Ali",
      "updatedAt": "2026-12-22"
    }
  }
}
```

- Anahtar `<tür>/<ad>`: `tür` ∈ `skills|agents|mcp|setups|profiles`, `ad` `isValidName`; en fazla 200 karakter, en fazla 5000 girdi.
- İzinli alanlar: `owner`/`team`/`reviewedBy` (≤80, tek satır), `collection` (≤120, tek satır), `source` (≤300, tek satır; depo/kaynak URL'si veya tanımlayıcı), `replacement` (≤120), `notes` (≤2000, çok satır), `changelog` (≤4000, çok satır), `status` (`approved|draft|deprecated|quarantined`), `tags` (≤20 adet, trim+lowercase, tekil, her biri ≤40), `updatedAt` (`YYYY-MM-DD` veya ISO datetime). Bilinmeyen alanlar reddedilir; kontrol karakterleri (çok satırlılarda `\n`/`\r`/`\t` hariç) reddedilir.
- Secret koruması: ham değerler `security.hardcoded-secret` desenine karşı taranır; eşleşme tüm dosyayı `secret-detected` ile reddeder ve değer asla raporlanmaz.
- Dosya güvenliği: `lstat` düzenli dosya değilse/symlink ise `unsafe`/`unsafe-file`; >256 KB `invalid`/`too-large`; parse hatası `invalid-json`; şema hataları `invalid-schema|invalid-version|invalid-items|invalid-key|invalid-entry|unknown-field|invalid-field`. Bozuk metadata registry'yi çökertmez, varsayılan durumlar kullanılır; ham içerik/hata detayı yansıtılmaz.
- Varsayılan durum `approved`'dur. Hub'da bulunmayan anahtarlar `catalog.metadata.orphans` olarak raporlanır.
- `catalog.json`, `SNAPSHOT_ROOT_FILES` kapsamındadır (snapshot create/restore/diff otomatik kapsar).

## Registry belgesi (additive, `schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "generatedAt": "...",
  "generator": { "name": "wisehub", "version": "1.8.0" },
  "counts": { "skills": 1, "agents": 1, "mcp": 1, "setups": 1, "profiles": 1 },
  "items": { "skills": [], "agents": [], "mcp": [], "setups": [], "profiles": [] },
  "catalog": {
    "metadata": { "file": "catalog.json", "status": "ok", "error": null, "count": 1, "applied": 1, "orphans": [] },
    "statusCounts": { "approved": 1, "draft": 0, "deprecated": 0, "quarantined": 0 },
    "health": {
      "doctor": { "score": 95, "grade": "A", "errors": 0, "warnings": 1, "infos": 0 },
      "security": { "high": 0, "medium": 0, "low": 0, "filesScanned": 2 },
      "eval": { "average": 72.5, "count": 1, "grades": { "A": 0, "B": 0, "C": 1, "D": 0, "F": 0 } },
      "deps": { "ok": true, "errors": 0, "warnings": 0, "declarations": 0, "skillsChecked": 1 },
      "lock": { "present": false, "valid": false, "error": null, "outdated": false, "added": 0, "removed": 0, "changed": 0 }
    },
    "items": {
      "skills/alpha": {
        "metadata": { "status": "approved" },
        "badges": {
          "doctor": { "status": "ok", "errors": 0, "warnings": 0, "infos": 0 },
          "security": { "status": "ok", "high": 0, "medium": 0, "low": 0 },
          "eval": { "status": "warn", "score": 72, "grade": "C" },
          "deps": { "status": "ok", "errors": 0, "warnings": 0 },
          "lock": { "state": "missing" }
        },
        "details": {
          "doctor": [{ "severity": "info", "code": "skill.unused-file", "message": "File is not referenced in SKILL.md: extra.txt" }],
          "security": [],
          "deps": [],
          "eval": { "score": 72, "grade": "C", "dimensions": { "metadata": 25, "structure": 20, "documentation": 12, "safety": 10, "clarity": 5 }, "failedChecks": [{ "id": "structure.code", "points": 0 }] },
          "lock": { "state": "missing" }
        }
      }
    }
  }
}
```

- `items` alanları özgün secret-güvenli şekillerini korur; `catalog` eklemelidir.
- Rozetler `src/catalog.js` içinde `runDoctor`, `scanSecurity`, `evaluateSkills`, `checkDeps`, `readHubLock`, `computeOutdated` ile bir kez hesaplanır; herhangi biri hata verirse ilgili rozet/health alanı `null` olur, registry çalışmaya devam eder.
- Rozetlerde yalnız sayı/puan/durum vardır; ayrıntılar `details` alanındadır (doctor/security/deps sorun listeleri `severity/code/message` ve güvenli göreli `file`/`line`; eval `dimensions` + `failedChecks`; lock `state`). Detay mesajları kontrol karakterlerinden arındırılır, 600 karakterle sınırlanır ve `security.hardcoded-secret` desenleri `[redacted]` ile değiştirilir; env/header değerleri asla yer almaz.
- Yeni `GET /api/v1/issues` salt-okunur uç noktası `{ generatedAt, health, items: { "<tür>/<ad>": { type, name, doctor, security, deps, eval, lock } } }` döner; `/api/v1/items/<tür>/<ad>` yanıtına `details` eklenir.
- Doctor eşlemesi `scope` → tür (`skill|agent|mcp|setup`); security eşlemesi `skills/<ad>/...`, `agents/<ad>.md`, `mcp/<ad>.json`; deps `issue.skill`; lock skill bazında `missing|invalid|unlocked|changed|locked`.

## Arama API'si

`GET /api/v1/search?q=&type=&tag=&owner=&team=&collection=&source=&status=`

- `q`: trim, ≤200; boşlukla ayrılan terimlerin tümü (AND) ad/açıklama/etiket/metadata alanlarında (case-insensitive) bulunmalı.
- `type`: tekil veya çoğul (`skill|skills`, ...); `status`: dört durumdan biri; `owner`/`team` (≤80), `collection` (≤120), `source` (≤300): trim+lowercase, tam eşleşme; `tag`: lowercase, öğe etiketleri ∪ metadata etiketleri; geçersizler `400 { error: "invalid-query", detail: "<alan>" }`.
- Sonuç: `{ query, filters: { type, tag, owner, team, collection, source, status }, total, items: [{ type, name, item, metadata, badges }] }`; tip sırası `skills, agents, mcp, setups, profiles`, isimler sıralı.
- `/api/v1/items/<tür>/<ad>` yanıtına `metadata` ve `badges` eklenir; bulunamazsa `404 { error: "not-found" }`.

## Dashboard

- Sağlık rozeti satırı (`doctor`, `security`, `eval`, `deps`, `lock`), metadata durum uyarısı veya öksüz özeti.
- Filtre çubuğu: tür, durum, etiket, owner, team, collection, source seçimleri + temizle + görünür sayım; hero'daki arama `q` terimleriyle AND'lenir. Harness kartları yalnız aramadan etkilenir.
- Gruplama: her tür bölümünde öğeler `collection` ile (yoksa `source` ile) gruplanır; grup başlığında ad + varsa `http(s)` kaynak linki + öğe sayısı bulunur. Hiçbir öğede collection/source yoksa eski düz grid korunur; varsa gruplanmamış öğeler `Ungrouped` altında en sonda gösterilir. `javascript:` gibi URL olmayan kaynaklar link olarak değil kaçışlanmış metin olarak yazılır.
- Kart: metadata durum rozeti + güven rozetleri (doctor/security/eval/deps/lock), etiket/owner/team/collection/source/öneren/transport chip'leri, `reviewedBy`/`updatedAt`, replacement, notes, changelog.
- Düzen (v1.14.0): tam ekran kontrol paneli; solda yapışkan koyu gezinme kenar çubuğu (Overview, This machine, tür bölümleri + canlı sayılar, Catalog portal/JSON/Search API bağlantıları, yazma durumu), üstte arama içeren yapışkan üst bar, tam genişlikte istatistik/filtre/grup/kart ızgaraları; kaydırmada etkin bölüm kenar çubuğunda vurgulanır; mobilde kenar çubuğu yatay kaydırılabilir üst şeride dönüşür ve yatay taşma olmaz.
- Açıklanabilir detaylar (v1.15.0): kart güven rozetleri ve üst sağlık rozetleri tıklanabilir butonlardır; `/api/v1/issues` üzerinden yüklenen erişilebilir `<dialog>` içinde düz İngilizce/Türkçe açıklama, önem derecesine göre gruplu sorun listeleri (doctor `infos` katlanabilir `<details>`), eval boyutları/başarısız kontroller ve lock rehberi gösterilir; kartlarda `Details` linki bulunur. Tüm veri DOM'a `textContent` ile yazılır; kaynak chip'lerinde yalnız link metni gösterilir.
- Tüm metadata `escapeHtml` ile kaçışlanır; istemci JS `textContent`/`dataset` kullanır, `innerHTML` yoktur, harici kaynak yüklenmez.

## Denetim günlüğü

- Dosya: `<home>/.wise-skill-hub/registry-audit.jsonl` (`paths.auditLogFile`), yalnız token tanımlı sunucuda yayın denemelerinde yazılır (GET/HEAD ve `write-disabled` 403 yazmaz).
- Girdi alanları: `ts`, `event: "publish"`, `type`, geçerli `name`/`file` (aksi halde `null`), `status`, güvenli `outcome` (`^[a-z0-9-]{1,40}$`), isteğe bağlı `backup: true`. `sanitizeEntry` yalnız bu alanları tutar; token, Authorization, gövde, IP, user-agent, ham girdi asla eklenmez.
- Güvenlik/sınırlar: satır ≤8 KB, dosya ≤512 KB (aşımda ekleme atlanır), dizin/hedef symlink veya düzenli değilse yazma yok, `mode: 0o600`, hata yutulur (yanıtı etkilemez).
- Okuma: `readAuditLog({ resolved, limit })` son `limit` (1-200, varsayılan 50) geçerli JSON satırını döner; bozuk satırlar atlanır; symlink/düzenli olmayan dosya boş kabul edilir; >2 MB okuma reddi (`error: "too-large"`).
- `GET /api/v1/audit?limit=<n>` → `{ entries, total, limit }`; geçersiz limit `400 { error: "invalid-query", detail: "limit" }`.
- `registry audit [--limit <n>] [--json]` salt-okunur; `--json` → `{ entries, total, limit }`; geçersiz limit yerelleştirilmiş hata + exit 1.

## Modüller ve testler

`src/catalog-meta.js` (doğrulama/yükleme), `src/catalog.js` (zenginleştirme + arama), `src/audit.js` (günlük), `src/registry.js` (belge/API/dashboard/komutlar), `src/config.js` (`catalogFile`, `auditLogFile`), `src/snapshot.js` (`catalog.json`), `src/messages.js` (tr/en anahtar eşliği), `wisehub.js` (CLI/export/help).

Testler: `test/catalog.test.js` (metadata doğrulama/symlink/boyut/secret, rozetler, durum, arama filtreleri, snapshot kapsamı, audit birim/symlink), `test/registry.test.js` (search/items/audit API, dashboard escaping/filtreler, publish audit token/body sızıntısı, read-only yazmama), `test/safety.test.js` (`registry audit` salt-okunur + symlink `catalog.json` canary), `test/cli.test.js` (`registry audit`, help).
