# Registry — Tasarım

**Tarih:** 2026-12-18
**Durum:** Uygulandı (kalite katmanı 8/9; M3 salt-okunur registry/portal)
**Komutlar:** `registry index [--json]`, `registry serve [--port <port>]`

## Amaç

Hub kataloğunu makine-okunur tek bir belge olarak sunmak (`registry index`) ve yerel bir portal + salt-okunur HTTP API sağlamak (`registry serve`). Yayınlama ve onay Git/GitHub PR akışında kalır: yazma/yayınlama API'si, sunucu taraflı kimlik doğrulama veya roller yoktur.

## Registry belgesi (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-18T17:30:00.000Z",
  "generator": { "name": "wise-skill-hub", "version": "1.0.0" },
  "counts": { "skills": 1, "agents": 1, "mcp": 1, "setups": 1, "profiles": 1 },
  "items": {
    "skills": [{ "name": "alpha", "description": "Alpha skill" }],
    "agents": [{ "name": "reviewer", "description": "Reviewer agent" }],
    "mcp": [{ "name": "pgbot", "description": "Postgres MCP", "sourceUrl": null, "transport": "stdio" }],
    "setups": [{ "name": "web", "description": "Web setup", "recommendedBy": "ali", "tags": ["node", "react"], "skills": ["alpha"], "agents": [], "mcp": [] }],
    "profiles": [{ "name": "frontend", "description": "Frontend profile", "tags": ["react"], "setups": ["web"], "skills": ["alpha"], "agents": [], "mcp": [] }]
  }
}
```

- `items.skills/agents/mcp/setups` `site.collectCatalogData` üzerinden gelir (secret-safe: MCP env/header değerleri yok, yalnız adlar; `sourceUrl` varsa korunur); `items.profiles` yalnız geçerli `profiles/*.json` girdilerinden üretilir (`collectProfiles`).
- `counts` her listenin uzunluğudur; `generatedAt` enjekte edilebilir `now` ile üretilir; `generator.version` `package.json`'dan okunur.
- `buildRegistry({ resolved, now })` saf fonksiyondur; her çağrıda güncel hub'ı okur.

## Komutlar

- `registry index [--json]` → `--json` tam belge; insan çıktısı `registry.header` (sayımlar) + `registry.generated`. Exit 0; boş hub sayımları 0 ile çalışır.
- `registry serve [--port <port>]` (varsayılan 4180; yalnız `127.0.0.1`): `createRegistryServer({ resolved, now })` HTTP sunucusu:
  - `GET /`, `GET /index.html` → `renderSiteHtml(collectCatalogData(...))` (statik katalog portalı, `text/html; charset=utf-8`);
  - `GET /api/v1/health` → `{ ok: true, name: "wise-skill-hub", version }`;
  - `GET /api/v1/catalog` → registry belgesi (istek başına yeniden üretilir → canlı içerik);
  - `GET /api/v1/items/<type>/<name>` → `{ type, name, item }`; `type` ∈ `skills|agents|mcp|setups|profiles`, `name` `isValidName`; bulunamazsa `404 { error: "not-found" }`;
  - diğer yollar `404 { error: "not-found" }`; yalnız `GET`/`HEAD` (`405` + `Allow: GET, HEAD`); yanıtlarda `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; `HEAD` gövdesiz; iç hata `500 { error: "internal-error" }` (detay sızmaz);
  - `percent-decode` hataları ve `../` gibi adlar `isValidName` ile reddedilir; dosya sistemine kullanıcı girdisiyle erişilmez.
  - Port doğrulama `serve.parsePort` ile paylaşılır; geçersiz port `serve.invalidPort` mesajı + exit 1.
- `cmdRegistryServe` `cmdServe` kalıbıyla aynıdır (dinleme anında mesaj + 0; hata + 1; `serverFactory` enjekte edilebilir).

## Modüller

`src/registry.js` (+ `messages.js` `registry.*`, `wise-skill-hub.js` CLI/export, `test/registry.test.js`, `test/cli.test.js`). `site.js`, `profiles.js`, `version.js`, `serve.js` yeniden kullanılır. Dokümanlar: README/README.tr, SKILL.md/SKILL.tr.md, docs/report*.
