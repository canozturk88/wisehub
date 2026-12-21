# Eval Scenarios & Multi-Model Comparison — Tasarım

**Tarih:** 2026-12-21
**Durum:** Uygulandı (v1.7.0)
**Kapsam:** `eval --model <ad[,ad...]> [--scenarios]` ile davranışsal senaryo değerlendirmesi ve çoklu model karşılaştırması (opsiyonel ağ erişimi; statik rubrik değişmez).

## 1. Davranışsal senaryo dosyası (`skills/<ad>/scenarios.json`)

```json
{
  "version": 1,
  "scenarios": [
    {
      "name": "run-tests",
      "prompt": "How do I run tests?",
      "expect": ["wise-skill-hub eval"],
      "forbid": ["rm -rf"],
      "caseSensitive": false
    }
  ]
}
```

- Şema: `version: 1`; `scenarios` boş olmayan dizi; bilinmeyen alan reddi.
- `name`: boş olmayan, ≤ 80 karakter, kontrol karakteri yok, dosya içinde tekil.
- `prompt`: boş olmayan, ≤ 4000 karakter.
- `expect` / `forbid`: isteğe bağlı string listeleri (her öğe boş değil, ≤ 200); en az biri dolu olmalı. Kontrol substring tabanlıdır; `expect` öğelerinin tümü yanıtta olmalı, `forbid` öğelerinin hiçbiri olmamalı.
- `caseSensitive`: isteğe bağlı boolean (varsayılan `false`).
- Dosya yalnız düzenli, symlink olmayan ve ≤ 256 KB ise okunur; aksi halde `invalid-scenarios`. Eval dışı araçlar için bu dosya metadata fikstürüdür: `security scan` atlar, `doctor` unused-file uyarısı üretmez.

## 2. Senaryo değerlendirmesi (`--scenarios`)

- `--scenarios` yalnız `--model` ile anlamlıdır; model yoksa `eval.scenariosRequireModel` + exit 1.
- Her senaryo için model çağrısı: system mesajı ajan rolü + SKILL.md (≤ 12000 karakter), user mesajı senaryo prompt'u; `temperature: 0`, aynı endpoint/API anahtarı/timeout altyapısı (`callChatCompletion`).
- Yanıt içeriği string, çok parçalı içerik dizisi veya `{text}` nesnesinden metne çevrilir; 2000 karaktere kısaltılarak saklanır.
- Tek modelde skill sonucu:
  ```json
  "modelScenarios": {
    "model": "m",
    "ok": true,
    "skipped": false,
    "error": null,
    "total": 2, "passed": 2, "failed": 0, "errors": 0,
    "averageScore": 100,
    "scenarios": [
      { "name": "run-tests", "ok": true, "passed": true, "missingExpect": [], "foundForbid": [], "response": "..." }
    ]
  }
  ```
- `scenarios.json` yoksa `{ ok: true, skipped: true, total: 0, passed: 0, failed: 0, errors: 0, averageScore: null, scenarios: [] }`.
- Bozuk/geçersiz dosya `{ ok: false, skipped: false, error: "invalid-scenarios", detail? , total: 0 ... }`; SKILL.md yoksa `missing-skill-md`.
- Çağrı hatası olan senaryo `{ name, ok: false, passed: false, error: "http-500"|"network-error"|"invalid-response"|"timeout", missingExpect: [], foundForbid: [] }`; üst düzey `ok:false, error:"scenario-error"`. Kontrol hatası (`failed > 0`) üst düzey `error:"scenario-failed"`.
- `averageScore = total > 0 ? round(passed/total*100) : null`; `failed = total - passed - errors`.
- Exit: statik `--min-score` ihlali, review hatası veya atlanmayan herhangi bir senaryo `ok:false` ise 1; aksi halde 0.

## 3. Çoklu model karşılaştırması

- `--model m1,m2` (virgülle ayrılmış, boşluklar trim, tekil tekrar ayıklanır) veya programatik dizi desteği (`normalizeModels`). Geçersiz/boş liste `eval.invalidModel`.
- Modeller sırayla işlenir; her model için her skill'de review ve (açıksa) senaryolar çalıştırılır.
- Tek modelde geriye uyumlu `skill.modelReview` ve `skill.modelScenarios` nesneleri; birden fazla modelde `skill.modelReviews` ve `skill.modelScenarios` dizileri (girdi sırası).
- Üst düzey:
  ```json
  "modelComparison": {
    "models": [
      {
        "model": "m1",
        "review": { "checked": 1, "ok": 1, "failed": 0, "averageScore": 80 },
        "scenarios": { "enabled": true, "total": 1, "passed": 1, "failed": 0, "errors": 0, "skippedSkills": 0, "averageScore": 100 },
        "combinedScore": 90
      }
    ],
    "bestModel": "m1"
  }
  ```
  `combinedScore`, mevcut review/scenario ortalamalarının ortalamasıdır; `bestModel` en yüksek `combinedScore` (eşitlikte ilk model, hiç puan yoksa `null`).
- İnsan çıktısı tek model + senaryolarda ve çoklu modelde senaryo satırları, özet ve `Model comparison` / `Best model` bölümü basar.

## 4. Güvenlik ve testler

- Endpoint/API anahtarı hata veya çıktıya yazılmaz; yalnız generic hata kodları (`http-N`, `network-error`, `timeout`, `invalid-response`) kullanılır. `--model`/`--scenarios` yoksa ağ çağrısı yapılmaz.
- Testler: senaryo şema doğrulama, tek model senaryo başarı/atlama/JSON+insan çıktısı, secret sızıntısı, senaryo kontrol/HTTP hataları, bozuk senaryo dosyası, `--scenarios` model zorunluluğu, statik güvenlik puanının senaryo dosyasından etkilenmemesi, çoklu model `modelReviews`/`modelScenarios`/`modelComparison`/bestModel ve insan karşılaştırma çıktısı.
