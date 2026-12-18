# Skill Evaluation — Tasarım

**Tarih:** 2026-12-18
**Durum:** Uygulandı (kalite katmanı 7/9)
**Komut:** `eval [skill...] [--min-score <n>] [--json]`

## Amaç

Hub skill'lerini deterministik, çevrimdışı ve LLM'siz bir statik rubrikle 0–100 puanlamak ve A–F notu vermek; isteğe bağlı `--min-score` ile CI kalite kapısı olarak kullanılabilmek. Salt-okunur; hiçbir dosya yazılmaz, ağ/süreç yoktur.

## Rubrik (toplam 100 puan)

| Boyut | Puan | Kontroller (id / puan) |
|---|---|---|
| metadata | 25 | `metadata.frontmatter` (10): frontmatter parse + name & description dolu; `metadata.name-match` (5): frontmatter adı klasör adıyla aynı; `metadata.description-length` (5): 40–1024 karakter; `metadata.name-format` (5): `isValidName(name)` |
| structure | 25 | `structure.body` (5): body ≥100; `structure.heading` (5); `structure.list` (5); `structure.code` (5): ≥2 ``` fence; `structure.body-size` (5): 300–30000 karakter |
| documentation | 20 | `documentation.sections` (5): ≥2 başlık; `documentation.example` (5): `/example|usage|örnek|kullanım/i`; `documentation.command` (5): satır içi `` `...` `` veya markdown link; `documentation.no-placeholders` (5): TODO/FIXME/TBD yok |
| safety | 20 | `safety.high` (12), `safety.medium` (6), `safety.low` (2): o skill'in `skills/<name>/` dosyalarında `security scan` bulgusu yok |
| clarity | 10 | `clarity.no-long-line` (5): >1000 karakter satır yok; `clarity.concise` (5): body ≤15000 |

- Not: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, aksi halde F.
- `SKILL.md` yok / symlink / düzenli değil / >1 MB / okunamıyor → tüm kontroller başarısız, skor 0, `error: "missing-skill-md"` (veya boyut/okuma hatası durumunda ilgili hata kodu; okunamayan içerik için tüm puanlar 0).
- Security bulguları tek `scanSecurity({ resolved })` çağrısından `skills/<name>/` önekiyle gruplanır.

## Çıktı ve sözleşmeler

- Skill başına: `{ name, score, grade, dimensions: { metadata, structure, documentation, safety, clarity }, checks: [{ id, passed, points }], error }`; `checks[].points` kazanılan puandır; skor = boyut toplamı = check toplamı.
- `evaluateSkills({ resolved })` → `{ skills, summary: { count, average, grades: { A, B, C, D, F } } }` (ad sıralı; `average` 1 ondalık).
- `cmdEval({ skillNames, resolved, json, minScore, log, errorLog })` → JSON `{ skills, summary, minScore }`; insan başlık + satırlar + özet; konumsal adlar filtreler; bilinmeyen/geçersiz ad `eval.notFound` + exit 1; `--min-score` 0–100 tam sayı dışı `eval.invalidMinScore` + exit 1; seçili herhangi bir skill eşiğin altındaysa exit 1, değilse 0. Boş hub exit 0.
- `--min-score` `VALUE_FLAGS`'a eklendi (`--min-score 80` ve `--min-score=80`).

## Modüller

`src/eval.js` (+ `messages.js` `eval.*`, `wise-skill-hub.js` CLI/export, `test/eval.test.js`, `test/cli.test.js`). `doctor.parseSkillFrontmatter` ve `security.scanSecurity` yeniden kullanılır. Dokümanlar: README/README.tr, SKILL.md/SKILL.tr.md, docs/report*.
