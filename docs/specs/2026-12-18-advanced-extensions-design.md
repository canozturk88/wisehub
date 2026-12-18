# Advanced Extensions — Tasarım

**Tarih:** 2026-12-18
**Durum:** Uygulandı (v1.1.0)
**Kapsam:** skill sürümleme + semver aralıkları + hub lock/outdated, ortam snapshot'ları (`env`), proje bazlı `.wise/profile.json` (`project`), isteğe bağlı model incelemesi (`eval --model`), token'lı registry yayınlama + dashboard, `hooks` yetenek metadata'sı.

## 1. Skill sürümleme, `skillRanges`, `lock`, `outdated`

- **Skill sürümü:** `SKILL.md` frontmatter'ındaki isteğe bağlı `version: X.Y.Z`; `parseSkillFrontmatter` artık `version` alanını da döndürür; `readSkillVersion` yalnız geçerli `X.Y.Z` için string döner, aksi halde `null`.
- **Semver aralıkları (`src/versioning.js`):** `parseRangeTokens`, `isValidRange`, `satisfiesRange`. Desteklenen token'lar: `^`, `~`, `>=`, `<=`, `>`, `<`, `=`, tam `X.Y.Z`, `*`; boşlukla ayrılmış AND birleşimi (`>=1.2.0 <2.0.0`); operatör ile sürüm arasındaki boşluk normalize edilir. `^`: major>0 ise sonraki major, major=0 minor>0 ise sonraki minor, 0.0.x ise sonraki patch; `~`: sonraki minor.
- **`deps.json` `skillRanges`:** isteğe bağlı nesne; anahtarlar `isValidName`, değerler geçerli aralık; her anahtar `skills` dizisinde de bulunmalıdır. Normalize `deps` yalnız kısıt varsa `skillRanges` alanını içerir (geriye uyumlu). Hata mesajları `deps.validation.*` ile tr/en.
- **Kontroller:** `deps check` yeni `deps.version-unsatisfied` (`error`) ve `deps.missing-version` (`warn`) issue'larını üretir; `deps tree` ulaşılan skill'lerin `skillRanges` birleşimini (varsa) döndürür.
- **Lockfile (`hub.lock.json`):** `lock [--apply] [--json]` → `{ version: 1, generatedAt, skills: { <ad>: { version, sha256 } } }`; `sha256` skill klasöründeki gizli olmayan düzenli dosyaların `rel\0hash` listesinin SHA-256'sıdır. Varsayılan önizleme; `--apply` yazar; symlink/düzenli olmayan hedef reddedilir (exit 1). `hub.lock.json` snapshot kapsamına kök dosya olarak eklendi.
- **`outdated [--json]`:** `{ lockFile, locked, error, added, removed, changed: [{ skill, lockedVersion, currentVersion, lockedSha256, currentSha256 }], outdated, summary }`; lock yoksa/bozuksa `locked:false` + exit 1; sapmada exit 1, eşleşmede 0.

## 2. Ortam snapshot'ları (`src/env.js`)

- `collectEnvSnapshot({resolved, now})`: `{ version: 1, createdAt, cli: { version }, hub: { skills, agents, mcp, setups, profiles }, harnesses: [{ id, enabled, detected, skills, agents, mcp, mcpConfig }] }`. Harness'lar `resolveHarnesses` ile çözülür ve id'ye göre sıralanır; skill/agent adları dizinlerden, MCP adları yalnız JSON config anahtarlarından (env/header/URL değerleri olmadan) alınır. `mcpConfig`: `ok|missing|invalid|unsupported`.
- `env snapshot [--json] [--out <file>]`: `--out` hedefi symlink/düzenli değilse reddedilir; yazma hatası exit 1. `--json` belgeyi yazdırır; insan çıktısı özet + harness satırları.
- `diffEnvSnapshots(a,b)` / `env compare <file> [<file2>] [--json]`: iki dosyayı veya dosya↔güncel ortamı karşılaştırır; harness `added|removed|changed` + alan bazlı `added/removed` listeleri, hub alan bazlı diff, `summary: { changedHarnesses, hubChanged }`. Eksik dosya → `ENV_NOT_FOUND`, bozuk/şekil dışı → `ENV_INVALID`, exit 1. Fark olsa da exit 0.

## 3. Proje bazlı profiller (`src/project.js`)

- `.wise/profile.json` şeması: `{ version: 1, profile: <isValidName>, tags: [TAG_VOCABULARY...], setups, skills, agents, mcp: [isValidName...] }`; bilinmeyen alan reddedilir. `.wise` veya `profile.json` symlink/düzenli değilse okunmaz (`symlink-or-non-directory`/`symlink-or-non-regular`); bozuk JSON `invalid-json`.
- `project detect [dir] [--json]` → `{ project, detectedTags, matches, localProfile }`.
- `project apply <profile> [dir] [--apply] [--json]` → hub profilinden `{ version:1, profile, tags, setups, skills, agents, mcp }` üretir; varsayılan önizleme; `--apply` farklı mevcut dosyayı `<backupDir>/projects/<sha256(projectDir)[0..12]>/profile.json` altına yedekler, symlink `.wise`/hedef reddeder, aynı içerikte `applied:false` döner; sonuç `{ project, profile, file, applied, backup, data }`.
- `project report [dir] [--json]` → `{ project, detectedTags, localProfile, profileStatus: none|invalid|not-found|ok, hubProfile: { profile, missing } | null, matches, recommendedSetups }`.

## 4. Model incelemesi (`eval --model`)

- `eval` opsiyonel `--model <ad>` alır; endpoint `WISE_SKILL_HUB_EVAL_ENDPOINT` (OpenAI uyumlu chat completions URL'si), API anahtarı `WISE_SKILL_HUB_EVAL_API_KEY` (Bearer; asla yazdırılmaz). Endpoint yoksa `eval.modelEndpointMissing` + exit 1; `--model` yoksa ağ kullanılmaz.
- `reviewSkillWithModel` SKILL.md metnini (en fazla 12000 karakter) `{ model, temperature: 0, messages }` gövdesiyle POST eder; yanıt `choices[0].message.content` (veya doğrudan nesne) içindeki JSON'dan `{score, summary}` çıkarır (kod fence desteklenir); hata kodları: `http-<status>`, `invalid-response`, `network-error`, `timeout`.
- Her skill sonucuna `modelReview: { model, ok, score, summary }` veya `{ model, ok: false, error }` eklenir; herhangi bir inceleme başarısızsa veya eşik altındaysa exit 1. `fetchImpl` test için enjekte edilebilir.

## 5. Registry dashboard + token'lı yayınlama

- `registry serve` opsiyonel `WISE_SKILL_HUB_REGISTRY_TOKEN` (veya `createRegistryServer({ token })`) ile yazma açar; yoksa yazma kapalıdır (`403 write-disabled`).
- `GET /dashboard`: HTML; sayımlar + `Writes: enabled|disabled`; token asla gösterilmez.
- `POST /api/v1/publish/setup|profile`: `Authorization: Bearer <token>` zorunlu (`401`), gövde sınırı 64 KB (`413`), JSON hatası `400`, `validateSetup`/`validateProfile` hatası `422`, symlink/düzenli olmayan hedef `409`, aynı içerik `200 {unchanged:true}`, farklı mevcut dosya `~/wise-skill-hub-backup-<tarih>/hub/<tür>/<ad>.json` altına yedeklenip `201` döner. Yazma API'si yalnız yerel hub'a yazar; onay Git/GitHub PR'larındadır.

## 6. Hooks yetenek metadata'sı

- `BUILTIN_HARNESSES` ve `resolveHarnesses` çıktısı `hooks` alanı içerir (`claude`: `hooks`, `opencode`: `plugins`, `pi`: `extensions`, `cursor`: `hooks`, `codex`/`copilot`: `none`; custom varsayılan `unknown`, override edilebilir). `harnesses --json` ve insan çıktısı bunu gösterir; yalnız bilgilendirici metadata'dır, hook kurulumu/doğrulaması yapmaz.
