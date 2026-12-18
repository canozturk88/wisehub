# Project Profiles — Tasarım

**Tarih:** 2026-12-18
**Durum:** Uygulandı (kalite katmanı 6/9)
**Komutlar:** `profile list | show <name> | match [dir] | create <name> [dir] [--apply]`

## Amaç

Hub'da yeniden kullanılabilir proje arketipleri (`profiles/<name>.json`) tanımlamak; bir projenin `scan` ile algılanan teknoloji etiketlerini profillerle eşleştirmek ve projeden yeni profil yakalamak (varsayılan önizleme, `--apply` ile yazma).

## Şema (`profiles/<name>.json`)

```json
{
  "version": 1,
  "name": "dotnet-api",
  "description": "ASP.NET Core backend service",
  "tags": ["dotnet", "postgres"],
  "setups": ["dotnet-backend"],
  "skills": ["hangisee-api"],
  "agents": ["reviewer"],
  "mcp": ["pgbot"],
  "notes": "Optional guidance"
}
```

- `version` zorunlu `1`; `name` `isValidName` ve dosya adıyla eşleşmeli; `description` boş olmayan string; `tags` boş olmayan dizi ve `scan.TAG_VOCABULARY` elemanları; `setups`/`skills`/`agents`/`mcp` isteğe bağlı geçerli ad dizileri (tekilleştirilir + sıralanır); `notes` isteğe bağlı string; bilinmeyen alan reddedilir.
- Hub okuma symlink'e uymaz: `profiles/` dizini veya `*.json` symlink/junction ya da düzenli dosya değilse atlanır ve hiç okunmaz.

## Komutlar ve sözleşmeler

- `profile list [--json]` → `{ profiles: [{ name, file, valid, profile, error }] }` (geçerli + geçersiz, ad sıralı); insan çıktısı satır satır özet.
- `profile show <name> [--json]` → `{ profile, missing }`; `missing` = `{ setups, skills, agents, mcp }` eksik hub referansları. Geçersiz ad/profil/eksik profil → mesaj + exit 1.
- `profile match [dir] [--json]` → `{ project, detectedTags, matches: [{ name, score, exact, matchedTags, missingTags, description, setups, skills, agents, mcp }] }`. `detectProjectTags` (scan.js) kullanılır; en az bir ortak etiket gerekir; sıralama `score` azalan, `exact` önce, `name` artan. Salt-okunur, çevrimdışı, exit 0.
- `profile create <name> [dir] [--apply] [--json]`: ad doğrulama; `detectProjectTags` boşsa exit 1; `buildRecommendations` setup adları (unique+sorted) profile yazılır; açıklama `Project profile for <tags> projects.`. Varsayılan önizleme hiçbir şey yazmaz (`applied:false, backup:null`); `--apply` `profiles/<name>.json` yazar, farklı mevcut dosyayı `~/wise-skill-hub-backup-<tarih>/hub/profiles/<name>.json` altına yedekler, symlink hedefini reddeder; aynı içerik varsa `applied:false` döner. JSON sonucu `{ name, file, applied, backup, profile }`.

## Modüller

`src/profiles.js` (+ `config.js` `profilesDir`, `messages.js` `profile.*`, `wise-skill-hub.js` CLI/export, `test/profiles.test.js`, `test/cli.test.js`). Snapshot kapsamına `profiles/` eklendi. Registry `profiles` items'ını içerir. Dokümanlar: README/README.tr, SKILL.md/SKILL.tr.md, docs/report*.
