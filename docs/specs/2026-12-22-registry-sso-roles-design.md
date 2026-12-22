# Registry Trusted-Proxy SSO, Roller, JWKS ve Hız Sınırı — Tasarım

**Tarih:** 2026-12-22
**Durum:** Uygulandı (v1.11.0; madde 4 faz 4.3)
**Komutlar:** `registry serve [--bind] [--trusted-proxy] [--trusted-proxies] [--roles-file] [--jwks-file] [--jwt-issuer] [--jwt-audience] [--rate-limit]`

## Amaç

Registry'yi şirket içi ağda SSO'lu ters proxy arkasında yayınlanabilir hale getirmek: uygulama içinde hesap/parola/oturum/DB yok; kimlik ve gruplar ters proxy'den veya doğrulanmış JWT'den gelir; grup→rol eşlemesi yetkilendirmeyi belirler; isteğe bağlı yerel JWKS doğrulaması ve bellek içi hız sınırı eklenir; kuyruk/yayın/audit HTTP uçları yetkilendirilir. Varsayılan davranış değişmez: `127.0.0.1:4180`, kimlik doğrulamasız/salt-okunur, token yalnız ortam değişkeniyle.

## 1. Trusted-proxy modu ve güven sınırı

- `registry serve --trusted-proxy`:
  - Varsayılan bind `127.0.0.1`; `--bind <addr>` açıkça verilebilir (hostname/IP/IPv6; `^[A-Za-z0-9.:_%\[\]-]+$`). `--trusted-proxy` olmadan loopback dışı bind uyarı loglar (`registry.auth.bindWarning`). Varsayılan `server.listen(port, bind)`.
  - `--trusted-proxies <cidr[,cidr...]>` (varsayılan `127.0.0.0/8,::1/128`): IPv4, IPv6, CIDR ve IPv4-mapped IPv6 (`::ffff:a.b.c.d` → IPv4) desteği; geçersiz/boş liste startup hatası. Yalnız peer `req.socket.remoteAddress` bu CIDR'lerden birine giriyorsa kimlik başlıkları okunur; diğer kaynaklarda başlıklar yok sayılır ve istek `401 { error: "unauthenticated" }` olur.
  - Proxy modunda `GET /api/v1/health` dışındaki tüm yollar kimlik doğrulama ister (HTML `/`, `/dashboard` dahil). Paylaşılan token'lı yayın devre dışıdır (`writeToken` yok sayılır).
  - Header modu: kullanıcı `X-Forwarded-User` veya `X-Auth-Request-User`; gruplar `X-Forwarded-Groups` veya `X-Auth-Request-Groups` (virgül/boşlukla ayrılmış, en fazla 100, her biri ≤ 200, kontrol karakteri yok). Kullanıcı 1-200 karakter, kontrol karakteri ve virgül içermez; çoklu başlık dizisi reddedilir. Kimlik/başlıklar asla loglanmaz.
  - Auth seçenekleri (`--trusted-proxies`, `--roles-file`, `--jwks-file`, `--jwt-issuer`, `--jwt-audience`) `--trusted-proxy` olmadan verilirse startup hatası (`registry.auth.flagNeedsProxy`). JWT seçenekleri `--jwks-file` ister (`registry.auth.jwtNeedsJwks`). Dosya/option hataları yerelleştirilmiş mesaj + exit 1.
- Ters proxy'nin TLS'i sonlandırması, kullanıcıyı IdP ile doğrulaması, istemcinin gönderdiği forwarding başlıklarını silmesi/ezmesi ve registry'ye yalnız iç arayüzden erişmesi beklenir; uygulama yalnız güvenilen peer CIDR'lerine ve (JWKS modunda) imzalı JWT'ye güvenir.

## 2. Rol eşlemesi ve yetenekler

- `--roles-file <file>`: düzenli, symlink olmayan, ≤ 64 KB JSON; yoksa `DEFAULT_ROLES = { version: 1, defaultRole: "reader", users: {}, groups: {} }`.
  ```json
  {
    "version": 1,
    "defaultRole": "reader",
    "users": { "admin@example.com": "admin" },
    "groups": { "ai-platform-admins": "admin", "ai-platform-reviewers": "reviewer", "ai-platform-publishers": "publisher", "employees": "reader" }
  }
  ```
- Şema: yalnız `version`, `defaultRole`, `users`, `groups`; `version: 1`; `defaultRole ∈ reader|publisher|reviewer|admin`; `users`/`groups` düz nesne, ≤ 500 anahtar, anahtar 1-200 karakter kontrolsüz, değer geçerli rol. Bilinmeyen alan/rol/anahtar reddedilir. Yerel dosyadır; `hub.json`'dan okunmaz.
- Roller hiyerarşik: `reader(0) < publisher(1) < reviewer(2) < admin(3)`. Çözümleme: `defaultRole` ile başla; kullanıcı doğrudan `users[user]` eşleşirse ve daha yüksekse yükselt; eşleşen tüm grupların en yüksek rolüyle yükselt.
- Yetenekler (`CAPABILITY_MIN_ROLE`):
  | Yetenek | Minimum rol | Kullanım |
  |---|---|---|
  | `read` | reader | `/`, `/dashboard`, `/api/v1/catalog`, `/api/v1/search`, `/api/v1/items/*` |
  | `publish` | publisher | `POST /api/v1/publish/setup|profile` |
  | `queue:submit` | publisher | `POST /api/v1/queue/submit` |
  | `queue:read` | reviewer | `GET /api/v1/queue`, `GET /api/v1/queue/<id>` |
  | `queue:decide` | reviewer | `POST /api/v1/queue/approve|reject/<id>` |
  | `audit:read` | reviewer | `GET /api/v1/audit` |
- Yetkisiz erişim `403 { error: "forbidden", role }`; kullanıcı/grup bilgisi yanıta yazılmaz. Dashboard `Writes` göstergesi proxy modunda kullanıcının `publish` yeteneğine göre hesaplanır.

## 3. Yetkilendirilmiş HTTP kuyruk API'si

Proxy modu dışında `/api/v1/queue*` yolları `403 { error: "auth-disabled" }` döner. Proxy modunda:

- `POST /api/v1/queue/submit` (`queue:submit`): gövde JSON nesnesi `{ type?: "setup"|"profile", note?: string, payload: object }` (en fazla 64 KB; boş/geçersiz JSON `400 invalid-json`; `payload` yoksa `422 invalid`). `submittedBy` doğrulanmış kimlikten gelir; istemci `submittedBy`/`by` alanları yok sayılır. Paylaşılan `submitQueuePayload` doğrulama + güvenlik taraması + güvenli hedef + kuyruk yazımı + `queue/submitted` audit çalıştırır; `201` ile CLI `--apply --json` sonucu döner (`applied: true`, `submission` özeti).
- `GET /api/v1/queue?status=pending|approved|rejected&limit=<1-500>` (`queue:read`): geçersiz status/limit `400 { error: "invalid-query", detail: "status"|"limit" }`; kuyruk bozuk/güvensizse `500 queue-invalid|queue-unsafe`; sonuç `{ total, limit, status, submissions: [summary] }` (payload yok, en yeni önce).
- `GET /api/v1/queue/<id>` (`queue:read`): geçersiz id `400 invalid-id`; bulunamazsa `404 not-found`; `{ submission: <tam kayıt + payload> }`.
- `POST /api/v1/queue/approve/<id>` ve `POST /api/v1/queue/reject/<id>` (`queue:decide`): gövde boş olabilir veya `{ apply?: boolean, reason?: string }`; `apply === true` değilse yalnız önizleme döner (dosya/kuyruk yazılmaz). `by` doğrulanmış kimlikten gelir. Paylaşılan `decideQueueSubmission` yeniden doğrulama, güvenlik taraması, güvenli yazım, yedekler, kuyruk güncellemesi ve audit'i çalıştırır; sonuçtan `lang` alanı çıkarılır. Hata eşlemesi: `400 invalid-id`/`invalid-json`; `404 not-found`; `409 already-decided` (`status`), `unsafe-target`, `queue-full`; `422 invalid-reason`, `invalid-by`, `invalid-payload` (`{error:"invalid", detail}`), `security-blocked` (`findings: [{severity, code, field}]` — değer yok); `500 queue-invalid|queue-unsafe|save-failed|write-failed`.
- Direct publish (`queue:submit` değil `publish`): proxy modunda `publish` yeteneği ister; yetkisiz deneme `403` + audit `outcome: "forbidden"`; gövde/şema/güvenlik taraması/yedek davranışı öncekiyle aynıdır.

## 4. Opsiyonel JWKS/JWT modu

- `--jwks-file <file>` verildiğinde kimlik **yalnız** güvenilen proxy isteklerindeki `Authorization: Bearer <JWT>` üzerinden gelir; proxy başlıkları kimlik doğrulamaz. Token yoksa `401 unauthenticated`.
- JWKS dosyası: düzenli, symlink olmayan, ≤ 64 KB JSON `{ keys: [...] }`; 1-50 anahtar; `kty ∈ RSA|EC|OKP`; `use` varsa `sig`; `alg` varsa desteklenen ve `kty` ile uyumlu; `kid` varsa tekil/≤200/kontrolsüz; özel JWK alanları (`d,p,q,dp,dq,qi,oth`) yasak (`private-key-not-allowed`); `crypto.createPublicKey({format:"jwk"})` ile doğrulanır ve anahtar tipi eşleşmeli; yalnız açık alanlar (`kty,kid,use,alg,n,e,crv,x,y`) saklanır.
- Desteklenen algoritmalar: `RS256/384/512` (RSA + sha*), `ES256/384/512` (EC + P1363 ham imza), `EdDSA` (OKP Ed25519/Ed448). `none`, HS* ve bilinmeyen algoritmalar reddedilir.
- Anahtar seçimi: header `kid` varsa eşleşen anahtar(lar); yoksa yalnız tek anahtar varsa o; yoksa `jwt-key-missing`. JWK `alg`/`kty` uyumsuz adaylar atlanır; imza `header.payload` üzerinde doğrulanır; hiçbiri doğrulamazsa `invalid-jwt`.
- Claim kontrolleri: `exp` sayısal ve gelecekte zorunlu (`jwt-expired`); `nbf` varsa sayısal ve geçmiş olmalı (`jwt-not-yet-valid`); `--jwt-issuer` verilirse `iss` tam eşleşmeli (`jwt-issuer`); `--jwt-audience` verilirse `aud` string eşleşmesi veya dizi içermeli (`jwt-audience`).
- Kimlik: `email` → `preferred_username` → `sub` (geçerli tek satır ≤200, virgül/kontrol yok); gruplar `groups` claim'i (string dizisi veya virgül/boşlukla ayrılmış metin; ≤100). Geçersizse `invalid-jwt`. Token, claim'ler ve Authorization başlığı asla loglanmaz.
- Auth hataları HTTP `401 { error: "<kod>" }` (`unauthenticated`, `invalid-jwt`, `jwt-expired`, `jwt-not-yet-valid`, `jwt-issuer`, `jwt-audience`, `jwt-key-missing`). Ağ çağrısı yoktur; JWKS yerel dosyadır (uzak JWKS çekme/rotasyon kapsam dışıdır).

## 5. Hız sınırı

- `--rate-limit <n>`: 0-100000 tam sayı/dakika; yoksa 0 (kapalı). Proxy modunda anahtar doğrulanmış kullanıcı; proxy'siz modda uzak IP. Sabit 60 saniyelik pencere, enjekte edilebilir `now()` saati. `GET /api/v1/health` muaf.
- Aşımda `429 { error: "rate-limited" }` + `Retry-After` (saniye, en az 1). Eşik aşımından sonra pencere içindeki istekler de 429 döner; yeni pencerede sıfırlanır. Kova haritası 5000'i aşınca eski pencereler temizlenir. Bellek içi; kalıcı değil, çoklu örnekte paylaşılmaz.

## 6. Modüller, testler, dokümanlar

- Modüller: `src/registry-auth.js` (IP/CIDR ayrıştırma/eşleme, roll/roles doğrulama+çözümleme+yetenekler, roles/JWKS dosya yükleyicileri, JWT doğrulama, istek kimlik doğrulama), `src/registry.js` (auth akışı, rate limit, yetkilendirilmiş publish/queue/audit uçları, `cmdRegistryServe` seçenek doğrulama + bind + startup mesajı), `src/registry-queue.js` (`submitQueuePayload` paylaşımlı çekirdek + `isValidSubmissionId`/`summarizeSubmission` export), `src/messages.js` tr/en anahtar eşliği, `wise-skill-hub.js` CLI bayrakları/rotaları/help/export.
- Testler: `test/registry-auth.test.js` (IP/CIDR, trusted proxy sınırı, rol/yetenek, roles dosyası, header modu HTTP rol akışı, HTTP kuyruk yaşam döngüsü + hata kodları, JWKS/JWT RS256 + claim/alg hataları, rate limit, `cmdRegistryServe` doğrulama/bind), `test/cli.test.js` (help/flag reddi), mevcut registry/queue testleri.
- Dokümanlar: README/README.tr, SKILL/SKILL.tr, report/report.tr, CHANGELOG, `docs/templates/registry-roles.json`, bu spec.
