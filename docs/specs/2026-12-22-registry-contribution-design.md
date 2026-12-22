# Registry Katkı Akışı: Git PR/CI Kapısı + Opsiyonel Onay Kuyruğu — Tasarım

**Tarih:** 2026-12-22
**Durum:** Uygulandı (v1.9.0; madde 4 faz 4.2)
**Komutlar:** `registry gate`, `registry submit`, `registry queue list|show|approve|reject`

## Amaç

Kurumsal hub'a katkıyı denetlenebilir ve güvenli hale getirmek: birincil yol Git PR + CI kapısı; PR araçları olmayan yerel/iç akışlar için DB'siz, küçük JSON dosyalı opsiyonel onay kuyruğu. Hesap/rol/SSO bu fazda yoktur (faz 4.3).

## 1. Git PR + CI kapısı (`registry gate`)

`wise-skill-hub registry gate [--min-score <n>] [--strict] [--json]`

Salt-okunur, çevrimdışı; hata varsa çıkış 1. Kontroller:

| Kontrol | Varsayılan hata | `--strict` ek olarak |
|---|---|---|
| `catalog` (`catalog.json`) | `status invalid` → `catalog-invalid`, `unsafe` → `catalog-unsafe` | `orphans > 0` → `catalog-orphans` |
| `doctor` | `errors > 0` → `doctor-errors` | `warnings > 0` → `doctor-warnings` |
| `security` (`scanSecurity`) | `high > 0` → `security-high` | `medium > 0` → `security-medium` |
| `eval` | `--min-score` verilmişse `score < minScore` → `eval-below-min-score` | — |
| `deps` | `errors > 0` → `deps-errors` | `warnings > 0` → `deps-warnings` |
| `lock` (`hub.lock.json`) | yok → `lock-missing`, geçersiz → `lock-invalid`, güncel değil → `lock-outdated` | — |

- `--min-score` `parseMinScore` ile 0-100 tam sayı doğrulanır; geçersizse `eval.invalidMinScore` + exit 1. Verilmezse eval kontrolü geçer ama ortalama raporlanır.
- JSON çıktısı:
  ```json
  {
    "ok": false,
    "strict": true,
    "minScore": 60,
    "checks": {
      "catalog": { "ok": true, "status": "ok", "error": null, "count": 2, "orphans": [] },
      "doctor": { "ok": true, "score": 100, "grade": "A", "errors": 0, "warnings": 0, "infos": 0 },
      "security": { "ok": true, "high": 0, "medium": 0, "low": 0, "filesScanned": 2 },
      "eval": { "ok": true, "minScore": 60, "average": 80, "count": 1, "below": [] },
      "deps": { "ok": true, "errors": 0, "warnings": 0 },
      "lock": { "ok": true, "present": true, "valid": true, "outdated": false, "error": null, "added": 0, "removed": 0, "changed": 0 }
    },
    "failures": []
  }
  ```
- Lock hata kodu ham JSON parse mesajı içermez (`unsafe|invalid|invalid-json`). Bulgu mesajları ve secret değerleri yazdırılmaz.
- İnsan çıktısı her kontrol için `  <ad>: ok|failed (detay)` ve sonuç satırı (`Registry gate passed.` / `Registry gate failed: kodlar`) basar; durum etiketleri tr/en yerelleştirilir.
- Şablonlar: `docs/templates/hub-pr-ci.yml` (checkout, Node 22, bootstrap config, `npx -y github:canozturk88/wise-skill-hub#v1.9.0 registry gate --strict --min-score 60 --json`) ve `docs/templates/CODEOWNERS.example`; README akışı branch → PR → CI → CODEOWNERS onayı → merge → `hub pull`.

## 2. Gönderim doğrulama, tarama ve güvenli yazım (`src/submissions.js`)

- `inferSubmissionType(raw)`: `version` alanı varsa `profile`, aksi halde `setup`; `--type` açıkça verilebilir (`invalid-type`).
- `validateSubmission(raw, { type })`: setup için `validateSetup`, profile için `validateProfile` (normalize edilmiş kopya döner; hata mesajı `error`).
- `scanSubmission(payload)`: normalize payload içindeki tüm string değerleri `SECURITY_PATTERNS` (`scope: "text"`) ile tarar; bulgular `{ severity, code, field }` (alan yolu `description`, `tags[1]`, `notes` gibi; ham değer yok). `ok = high === 0 && medium === 0`; düşük bulgular raporlanır ama engellemez. Aynı alan/kod tekilleştirilir, sıralama önem/alan/kod.
- `inspectSubmissionTarget(resolved, type, name)`: hedef dizin (`setups`/`profiles`) veya dosya symlink/düzenli değilse `unsafe-target`.
- `writeSubmissionToHub({ resolved, type, normalized })`: hedef güvenliğini kontrol eder; içerik aynıysa `unchanged` (200); farklı mevcut dosyayı `~/wise-skill-hub-backup-<date>/hub/<type>/<name>.json` altına yedekler (yedek yolu symlink/düzenli değilse reddeder), normalize JSON + newline yazar; sonuç `{ ok, status, file, action: created|updated|unchanged, backup }`.
- `readSubmissionJsonFile(file)`: yalnız düzenli, symlink olmayan, ≤ 64 KB dosyayı okur; `missing|unsafe-file|too-large|unreadable|invalid-json`.
- Registry HTTP `publishItem` bu modülü kullanır: şema hatası `422 { error: "invalid", detail }`; güvenlik yüksek/orta bulgusu `422 { error: "security-blocked", findings: [{ severity, code, field }] }`; düşük bulgularla yazım serbest; hedef güvenliği `409 { error: "unsafe-target" }`; yedek/yanıt şekli önceki sözleşmeyle aynıdır (`201/200`).

## 3. Opsiyonel yerel onay kuyruğu (`src/registry-queue.js`)

### Depolama ve şema

- Dosya: `~/.wise-skill-hub/registry-queue.json` (`paths.queueFile`), `version: 1`, `submissions: [...]`; en fazla 500 kayıt, 1 MB; dosya yalnız düzenli/symlink olmayan ise okunur (`missing|ok|unsafe|invalid`, hata kodları `unsafe-file|too-large|unreadable|invalid-json|invalid-schema|invalid-version|invalid-submissions|invalid-record|duplicate-id`).
- Kayıt alanları:
  ```json
  {
    "id": "sub-20261222-100000-a1b2c3d4",
    "createdAt": "2026-12-22T10:00:00.000Z",
    "status": "pending",
    "type": "setup",
    "name": "api",
    "file": "setups/api.json",
    "note": "please review",
    "submittedBy": "alice",
    "payload": { "name": "api", "description": "...", "recommendedBy": "ali", "tags": ["node"], "skills": ["alpha"], "agents": [], "mcp": [] },
    "reviewedAt": null,
    "reviewedBy": null,
    "reason": null,
    "appliedAt": null,
    "applyAction": null
  }
  ```
- `id` regex `^sub-\d{8}-\d{6}-[0-9a-f]{8}$`; `file` tür+ada göre türetilir; `payload` yüklenirken yeniden doğrulanır (ad eşleşmeli). Durum tutarlılığı: `pending` → karar/apply alanları `null`; `rejected` → `reviewedAt` + zorunlu `reason`, `appliedAt/applyAction` `null`; `approved` → `reviewedAt` + `appliedAt` + `applyAction ∈ created|updated|unchanged`, `reason` isteğe bağlı. Bilinmeyen alan/bozuk kayıt tüm kuyruğu `invalid` yapar; komutlar exit 1 döner.
- Yazım: önce mevcut kuyruk dosyası `~/wise-skill-hub-backup-<date>/registry/registry-queue.json` altına yedeklenir (farklıysa; yedek zinciri symlink/düzenli değilse reddedilir), yeni içerik `mode: 0o600` ile yazılır. Dizin/kuyruk dosyası symlink veya düzenli değilse yazma yok.

### Komutlar (hepsi varsayılan önizleme; `--apply` yazar)

- `registry submit <file> [--type setup|profile] [--note <text>] [--by <name>] [--apply] [--json]`
  - `--note` ≤ 500, `--by` ≤ 80; trim, tek satır (kontrol karakteri yok), sabit kodlanmış secret deseni yok; boş → `null`.
  - Dosya oku → doğrula → tara (yüksek/orta engel; hata yalnız kod listesi, değer yok) → hedef güvenliği → kuyruk yükle (bozuk/güvensiz kuyrukta hata) → kapasite/boyut kontrolü.
  - Önizleme JSON: `{ applied: false, action: "submit", type, name, file, security: { ok, high, medium, low, findings }, submission: null }`.
  - Apply JSON: aynı alanlar + `applied: true`, `submission: {...özet, status: "pending"}`; kuyruğa ekler, audit `queue/submitted` (id dahil).
- `registry queue list [--status pending|approved|rejected] [--limit <n>] [--json]`
  - Limit 1-500 (varsayılan 100), durum doğrulaması; en yeni önce (createdAt desc, id desc); payload döndürülmez; JSON `{ total, limit, status, submissions: [summary] }`.
- `registry queue show <id> [--json]`
  - ID doğrulaması; bulunamazsa exit 1; JSON `{ submission: <tam kayıt + payload> }`; insan çıktısı alanlar + payload JSON.
- `registry queue approve <id> [--by <name>] [--reason <text>] [--apply] [--json]`
  - ID doğrula, kaydı bul, `pending` olmalı (`already-decided`), `--by`/`--reason` doğrula.
  - Payload'ı yeniden doğrula, güvenlik taramasını yeniden çalıştır (yüksek/orta → `security-blocked`), hedef güvenliğini kontrol et, mevcut hedefle karşılaştırıp `fileAction` (`created|updated|unchanged`) hesapla.
  - Önizleme: `{ ok: true, applied: false, action: "approve", id, status: "pending", willStatus: "approved", type, name, file, fileAction, security, backup: null, reviewedBy, reviewedAt: null }`; hiçbir dosya yazılmaz.
  - Apply: `writeSubmissionToHub` ile yaz (farklı hedef yedeklenir), kaydı `approved` + `reviewedAt/reviewedBy/reason/appliedAt/applyAction` güncelle, kuyruğu yedekleyerek kaydet, audit `queue/approved`; JSON `{ ok: true, applied: true, action: "approve", id, status: "approved", type, name, file, fileAction, security, backup, reviewedBy, decidedAt, submission }`.
  - Kuyruk kaydı yazımı hub yazımından sonra gelir (işlemsel değil); hata durumunda `save-failed` raporlanır.
- `registry queue reject <id> --reason <text> [--by <name>] [--apply] [--json]`
  - Gerekçe zorunlu, boş olmayan tek satır ≤ 500, kontrol karakteri/secret deseni yok.
  - Önizleme: `{ ok: true, applied: false, action: "reject", id, status: "pending", willStatus: "rejected", type, name, file, reason, reviewedBy, reviewedAt: null, backup: null }`.
  - Apply: yalnız kuyruk kaydını `rejected` + `reviewedAt/reviewedBy/reason` yapar, kuyruğu yedekleyerek kaydeder, audit `queue/rejected`; hub içeriği yazılmaz. JSON `{ ok: true, applied: true, action: "reject", id, status: "rejected", type, name, file, reason, reviewedBy, decidedAt, backup: null, submission }`.
- Hatalar yerelleştirilmiş mesajla `errorLog`'a yazılır, exit 1. Audit satırları `event: "queue"`, `type`, `name`, `file`, `id`, `status`, `outcome` (`submitted|approved|rejected`) içerir; `note`, `reason`, `--by`, token, gövde asla audit'e yazılmaz.

## 4. Audit güncellemeleri

- `src/audit.js` izinli alanlara `id` eklenir; queue satırları `event: "queue"` ile yazılır.
- `registry audit` insan satırı `[{id}]` içerir (`-` publish satırlarında); `GET /api/v1/audit` aynı kayıtları döner.
- Publish audit `outcome` listesine `security-blocked` eklenir (HTTP güvenlik kapısı).

## 5. Modüller, testler, dokümanlar

- Modüller: `src/submissions.js`, `src/registry-queue.js`, `src/registry-gate.js`, `src/registry.js` (publishItem refactor + audit row), `src/config.js` (`queueFile`), `src/audit.js` (`id`), `src/messages.js` (tr/en eşliği), `wise-skill-hub.js` (CLI rotaları/help/export, değer flag'leri `type/note/by/reason/status/limit`).
- Testler: `test/registry-queue.test.js` (doğrulama/tarama, submit→queue→approve/reject akışı, önizleme/apply, yedekler, audit, bozuk/symlink kuyruk/hedef, gate senaryoları), `test/registry.test.js` (HTTP publish security-blocked), `test/safety.test.js` (preview/read-only değişmezliği + queue mutasyon izolasyonu + symlink reddi), `test/cli.test.js` (CLI rotaları/help/TR help).
- Dokümanlar: README/README.tr, SKILL/SKILL.tr, report/report.tr, CHANGELOG, bu spec, `docs/templates/hub-pr-ci.yml`, `docs/templates/CODEOWNERS.example`.
