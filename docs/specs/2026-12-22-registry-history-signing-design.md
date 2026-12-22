# Registry Geçmiş + Ed25519 İmza + Opt-in İstatistikler — Tasarım

**Tarih:** 2026-12-22
**Durum:** Uygulandı (v1.10.0; madde 4 faz 4.4)
**Komutlar:** `registry history`, `registry keygen`, `registry sign`, `registry trust-key`, `registry verify-signature`, `registry stats`, `hub pull --verify-signature`

## Amaç

Ansiklopedi katmanına güven ve yaşam döngüsü görünürlüğü eklemek: öğe başına sürüm geçmişi/uyarılar, `hub.lock.json` ve katalog özeti için bağımlılıksız Ed25519 imza/doğrulama, ve tamamen opt-in, ağsız/PII'siz yerel kullanım sayaçları. Hesap/rol/SSO (faz 4.3) kapsam dışıdır.

## 1. Sürüm geçmişi (`registry history <item> [--limit <n>] [--json]`)

- Salt-okunur, çevrimdışı; yalnız yerel `git log` çağrısı (ağ yok).
- Öğe başvurusu: `<tür>/<ad>` (`skills|agents|mcp|setups|profiles`, tekil takma adlar `skill/agent/setup/profile` kabul) veya belirsiz olmayan çıplak ad. Belirsiz çıplak ad `matches` listesiyle hata; geçersiz ad/`..`/eksik tür `invalid-item`; bulunamayan öğe (güncel + snapshot + git + lock kanıtı yoksa) `not-found`; çıkış 1.
- `--limit` 1-100 (varsayılan 20). Geçersiz limit `registry.history.invalidLimit` + çıkış 1.
- Kaynaklar:
  - **Git:** `git -C <hubRoot> -c core.quotepath=false log --format=%x1e%H%x1f%h%x1f%aI%x1f%an%x1f%s%x1f%D --name-status -n <limit> -- <itemPath>`. `%an` yalnız ad (e-posta yok). Kayıtlar `\x1e` ile ayrılır; başlık alanları `\x1f`; değişiklik satırları `status\tpath` (rename için `status\told\tnew` → `{ status, path, oldPath }`). `refs` virgülle ayrılmış `%D` parçaları.
  - **Kırıcı işaretler (sezgisel):** commit konusu `BREAKING CHANGE`/`BREAKING:` veya conventional `type(scope)!:` → `reasons: ['commit-marker']`; değişikliklerde `D`/`D...` → `item-deleted`. `breaking = reasons.length > 0`.
  - **Snapshot'lar:** `listSnapshots` yeniden eskiye, en fazla 50 taranır; `loadManifest` (symlink/schema doğrulamalı) ile öğe yolları (`skills/<ad>/...`, tam dosya) filtrelenir; `sha256 = sha256(path\0sha256 satırları)`; skill'lerde snapshot `content/.../SKILL.md` yalnız tüm ara dizinler gerçek dizin ise okunur ve `version` frontmatter'dan alınır. Yalnız öğeyi içeren snapshot'lar listelenir: `{ id, createdAt, label, sha256, version }`.
  - **Lock:** `readHubLock`; `{ present, valid, error, entry: { version, sha256 }|null, state }`; skill durumu `missing|invalid|unlocked|changed|locked` (güncel `skillFingerprint` lock sha ile karşılaştırılır); diğer türlerde state/entry null.
  - **Güncel:** `{ present, version (skills), sha256 (öğe yolları hash'i), metadata (catalog.json girdisi + varsayılan status), lockState }`.
  - **Sürüm zaman çizelgesi:** snapshot'lar eski→yeni + lock + current (varsa sürümler); `versions: [{ source: snapshot|lock|current, version, id?, at? }]`.
  - **Uyarılar:** ardışık farklı sürümler arasında semver major değişimi → `major-version-change` `{ from, to }`; metadata `deprecated` → `item-deprecated` (`replacement?`); `quarantined` → `item-quarantined`.
- JSON sözleşmesi:
  ```json
  {
    "ok": true,
    "type": "skills",
    "name": "alpha",
    "item": "skills/alpha",
    "limit": 20,
    "current": { "present": true, "version": "2.0.0", "sha256": "...", "metadata": { "status": "deprecated", "replacement": "skills/beta" }, "lockState": "locked" },
    "lock": { "present": true, "valid": true, "error": null, "entry": { "version": "2.0.0", "sha256": "..." }, "state": "locked" },
    "snapshots": [{ "id": "20261221-100000", "createdAt": "...", "label": "v2", "sha256": "...", "version": "2.0.0" }],
    "git": { "available": true, "error": null, "commits": [{ "commit": "...", "shortCommit": "1111111", "date": "...", "author": "Alice", "subject": "feat!: ...", "refs": ["HEAD -> main"], "breaking": true, "reasons": ["commit-marker"], "changes": [{ "status": "M", "path": "skills/alpha/SKILL.md" }] }] },
    "versions": [{ "source": "snapshot", "version": "1.0.0", "id": "..." }],
    "warnings": [{ "code": "major-version-change", "severity": "warn", "from": "1.0.0", "to": "2.0.0" }]
  }
  ```
- Git yoksa/başarısızsa `git: { available: false, error: "git-failed", commits: [] }`; stderr gizlenir, komut diğer kaynaklarla devam eder. İnsan çıktısı tr/en başlık, sürüm listesi, snapshot/commit/değişiklik ve uyarı satırları basar.

## 2. Ed25519 imza

### Anahtarlar ve güven deposu

- `registry keygen [--json]`: `~/.wise-skill-hub/keys/hub-signing.key` (PKCS#8 PEM, mod 0600) + `hub-signing.pub` (SPKI PEM, mod 0644) üretir; dosyalardan biri varsa `key-exists` ile reddeder (üzerine yazmaz); dizin/anahtar yolu symlink veya düzenli değilse `key-unsafe`; özel anahtar asla stdout/JSON/log'a yazılmaz. Açık anahtarı `~/.wise-skill-hub/trusted-keys.json` deposuna ekler.
- Anahtar kimliği: `ed25519:<sha256(SPKI DER) ilk 16 hex>`.
- Güven deposu `{ version: 1, keys: [{ id, publicKey (SPKI PEM), addedAt (ISO) }] }`; ≤ 50 anahtar, ≤ 64 KB, düzenli/symlink olmayan dosya; her anahtarın PEM'i geçerli Ed25519 ve türetilen id ile eşleşmeli; duplicate id reddedilir. Yazımda mevcut farklı depo `~/wise-skill-hub-backup-<date>/registry/trusted-keys.json` altına yedeklenir (yedek zinciri symlink kontrolü), `mode: 0600`.
- `registry trust-key <file> [--apply] [--json]`: açık anahtar dosyası düzenli, symlink olmayan ≤ 16 KB olmalı; PEM Ed25519 doğrulanır. Önizleme yazmaz (`{ ok:true, applied:false, keyId, trusted:false, existing:false, backup:null }`); `--apply` ekler (`applied:true, trusted:true, backup`), aynı anahtar zaten varsa `existing:true` (yazım yok). Hatalar `errorLog` + çıkış 1.

### Katalog özeti ve imzalama

- Deterministik `buildCatalogSummary`:
  ```json
  {
    "version": 1,
    "metadata": { "present": true, "sha256": "..." },
    "items": {
      "skills": [{ "name": "alpha", "sha256": "..." }],
      "agents": [{ "name": "reviewer", "sha256": "..." }],
      "mcp": [],
      "setups": [],
      "profiles": []
    }
  }
  ```
  - skills: `skills/` altındaki gerçek (symlink olmayan, nokta ile başlamayan) dizinler, `fingerprintSkillDir` ile (lock ile aynı algoritma).
  - agents/mcp/setups/profiles: ilgili dizindeki gerçek `.md`/`.json` dosyaları; dosya baytlarının sha256'sı.
  - `metadata`: `catalog.json` yoksa `{present:false, sha256:null}`; düzenli dosyaysa bayt hash'i; symlink/özel dosyaysa `{present:true, sha256:null}`.
  - Tüm listeler isim sıralı, alan sırası sabit → `sha256(JSON.stringify(summary))` deterministik.
- İmzalanan yük: `Buffer.from("wise-skill-hub-signature-v1\n" + name + "\n" + sha256 + "\n", "utf8")`; `name ∈ {"catalog-summary","hub.lock.json"}`; Ed25519 `crypto.sign(null, payload, privateKey)` → base64.
- `registry sign [--apply] [--json]`: yerel özel anahtar yoksa `key-missing`; `hub.lock.json` symlink/düzenli değilse `lock-unsafe`; varsa ham baytların sha256'sı imzalanır, yoksa yalnız `catalog-summary` imzalanır.
- Envelope `<hubRoot>/hub.signatures.json`:
  ```json
  {
    "version": 1,
    "algorithm": "ed25519",
    "keyId": "ed25519:...",
    "publicKey": "-----BEGIN PUBLIC KEY-----\n...",
    "signatures": {
      "catalog-summary": { "sha256": "...", "signature": "base64-64-byte" },
      "hub.lock.json": { "sha256": "...", "signature": "base64-64-byte" }
    },
    "signedAt": "2026-12-22T10:00:00.000Z"
  }
  ```
  Envelope şema doğrulaması: bilinmeyen alan yok; `version:1`, `algorithm:"ed25519"`, `keyId` formatı, `publicKey` geçerli Ed25519 ve türetilen id `keyId` ile eşleşmeli, `signedAt` ISO, `signatures` yalnız izinli adlar, `catalog-summary` zorunlu, her imza `sha256` 64 hex + 64 baytlık base64. Dosya ≤ 64 KB, symlink/düzenli değilse `signature-unsafe`.
- Önizleme (`applied:false`) hiçbir şey yazmaz; `--apply` mevcut farklı imza dosyasını `~/wise-skill-hub-backup-<date>/hub/hub.signatures.json` altına yedekleyip yazar (`mode: 0644`). Sonuç: `{ ok, applied, algorithm, keyId, signaturesFile: "hub.signatures.json", summary: { version, sha256, items: { skills, agents, mcp, setups, profiles } }, lock: { present, sha256 }, backup }`.
- `hub.signatures.json` `SNAPSHOT_ROOT_FILES` kapsamındadır.

### Doğrulama

- `registry verify-signature [--key <file>] [--json]`: salt-okunur. Güvenilen anahtar kaynağı:
  - `--key <file>` verilmişse yalnız o dosya (düzenli/symlink olmayan ≤ 16 KB, Ed25519 PEM); güven deposu okunmaz.
  - Aksi halde `~/.wise-skill-hub/trusted-keys.json`; boşsa `no-trusted-keys`; bozuk/güvensizse `trusted-keys-invalid|unsafe`.
  - Envelope içindeki `publicKey` doğrulama için asla tek başına güven kaynağı değildir; yalnız şema tutarlılığı için kontrol edilir.
- Kontroller: envelope varlığı/şeması; `keyId` güvenilen anahtarda var mı (`untrusted-key`); güncel `catalog-summary` digest'i imzalı digest ile eşleşiyor mu (`summary-mismatch`); imza güvenilen açık anahtarla doğrulanıyor mu (`signature-invalid`); lock varsa digest (`lock-mismatch`) ve imza; lock varsa ve envelope'da lock imzası yoksa `lock-signature-missing`; lock imzası var ama dosya yoksa `lock-missing`; lock symlink/düzenli değilse `lock-unsafe`; envelope yoksa `signature-missing`; bozuk JSON/şema `signature-invalid`.
- Sonuç: `{ ok, algorithm, keyId, trusted, signaturesFile, checks: { catalogSummary: { ok, sha256, expectedSha256, signatureValid }, lock: { ok, present, sha256, expectedSha256, digestMatch, signatureValid } }, errors }`; `ok = errors.length === 0`; errors güvenli kodlardan oluşur, dosya içeriği/secret yansıtılmaz. İnsan çıktısı başarıda `keyId` + summary sha, başarısızlıkta kod listesi basar; çıkış 0/1.
- `hub pull --verify-signature [--key <file>]`: `gitPull` başarısından sonra doğrulama çağrılır; başarısızsa `hubPull.verifyFailed` hatası + çıkış 1, **senkron çağrılmaz** (pull geri alınmaz). Başarıda `hubPull.verified` loglanır, `--no-sync` değilse senkron sürer. Testler için `verifyImpl({resolved, keyFile})` enjekte edilebilir.

## 3. Opt-in yerel istatistikler

- Etkinleştirme: yalnız yerel kullanıcı config'i `stats: true` veya ortam `WISE_SKILL_HUB_STATS=1|true`; `hub.json` `stats` alanı `mergeConfig` tarafından yok sayılır (uzak hub izlemeyi açamaz). Varsayılan `false` (legacy dahil).
- Dosya: `~/.wise-skill-hub/stats.jsonl` (`paths.statsFile`), append-only, satır ≤ 512 B, dosya ≤ 512 KB (aşımda ekleme atlanır), `mode: 0600`, dizin/dosya symlink veya düzenli değilse yazma yok; ağ yok, backup gerekmez (append-only).
- Olay satırları (yalnız sabit alanlar):
  - CLI kullanımı: `{ ts, event: "use", command, status: "ok"|"error" }` — `main` sarmalayıcısı komut adını (`[a-z][a-z0-9-]*`, değilse `help`) ve çıkış durumunu yazar; argv/bayraklar/alt komutlar/yollar yazılmaz.
  - Kurulum: `{ ts, event: "install", kind: "setup"|"project-install", installed, failed }` — `setup install --apply` (`applyInstallPlan` sonrası done/failed sayıları) ve `project apply --install --apply` sonrası yazılır; setup/skill adları yazılmaz.
- `readStats`: eksik → boş; symlink/düzenli değil → `unsafe`; > 512 KB → `too-large`; geçersiz JSON satırları atlanır. `aggregateStats`: `{ version: 1, enabled, events, uses, errors, installs, installFailures, installEvents, lastUsedAt, lastInstallAt, lastErrorAt, byCommand }` (`byCommand` sıralı anahtar).
- `registry stats [--json]`: salt-okunur; JSON `{ file: "stats.jsonl", status, ...aggregate }`; insan çıktısı etkinse kullanım/hata/kurulan action/son kullanım/son kurulum satırları, kapalıysa opt-in ipucu. Bozuk/güvensiz dosyada `registry.stats.failed` + çıkış 1.

## 4. Modüller, testler, dokümanlar

- Modüller: `src/history.js`, `src/signing.js`, `src/stats.js`; `src/config.js` (`stats`, `signaturesFile`, `signingKeyFile`, `signingPublicKeyFile`, `trustedKeysFile`, `statsFile`); `src/snapshot.js` (`hub.signatures.json`, `loadManifest` export); `src/git.js` (`--verify-signature`/`--key` + lazy signing require); `src/setup-install.js`/`src/project.js` (install stats); `src/messages.js` (tr/en eşliği); `wise-skill-hub.js` (CLI rotaları/help/`main` stats sarmalayıcısı/export).
- Testler: `test/history.test.js`, `test/signing.test.js`, `test/stats.test.js`, `test/cli.test.js` (CLI rotaları/help/TR help), `test/safety.test.js` (salt-okunur komut değişmezliği: history/stats/verify-signature).
- Dokümanlar: README/README.tr, SKILL/SKILL.tr, report/report.tr, CHANGELOG, bu spec, `docs/templates/hub-pr-ci.yml` sürüm pini.
