# Hub Snapshot — Tasarım

**Tarih:** 2026-12-18
**Durum:** Onaylandı (revize yol haritası — kalite katmanı 4/9)
**Yol haritası:** Quality katmanı — Snapshot (hub anlık görüntüsü + diff + doğrulama + geri yükleme)

## Amaç

Hub içeriğinin (skills, agents, MCP tanımları, setups, `hub.json`, `.skill-lock.json`) belirli bir andaki SHA-256 manifestini ve içerik kopyasını yerel olarak saklamak; sonraki değişiklikleri raporlamak, bütünlüğü doğrulamak ve istenirse güvenli biçimde geri yüklemek:

- `wise-skill-hub snapshot create [label] [--json]`
- `wise-skill-hub snapshot list [--json]`
- `wise-skill-hub snapshot show <id> [--json]`
- `wise-skill-hub snapshot diff [<id>] [--json]` (id verilmezse en yeni snapshot)
- `wise-skill-hub snapshot verify <id> [--json]`
- `wise-skill-hub snapshot restore <id> [--apply] [--json]` (varsayılan önizleme)

Statik/çevrimdışı, sıfır bağımlılık; ağ çağrısı yok, süreç başlatılmaz. Snapshot'lar hub deposunun dışında, kullanıcı ev dizininde saklanır: `~/.wise-skill-hub/snapshots/<id>/` (`manifest.json` + `content/`). Hub git deposu kirlenmez.

## Kapsam

**Dahil:** snapshot oluşturma/listeleme/gösterme/diff/verify/restore; SHA-256 manifest; preview-by-default restore + `~/wise-skill-hub-backup-<tarih>/hub/` yedeği; protected isim ve symlink güvenliği; path traversal reddi; tr/en mesajlar; `--json` sözleşmeleri; exit kodları; dokümanlar.

**Hariç:** otomatik zamanlanmış snapshot, snapshot'ları hub'a commit etme, uzak/cloud depolama, binary diff, iki snapshot arası doğrudan diff (yalnız snapshot ↔ güncel hub), `git` bağımlılığı.

## Tasarım kararları

1. **Snapshots dizini:** `path.join(home, '.wise-skill-hub', 'snapshots')` — `configPaths()` çıktısına `snapshotsDir` alanı eklenir. Her snapshot `<snapshotsDir>/<id>/` altında `manifest.json` ve `content/<hubRoot'a göre göreli yol>` içerir.
2. **ID ve etiket:** ID UTC zaman damgasıdır: `YYYYMMDD-HHMMSS` (ör. `20261218-172530`); aynı saniyede çakışma olursa `-2`, `-3`… sırasıyla eklenir. Dosya sistemi işlemlerinden önce ID formatı doğrulanır (`/^\d{8}-\d{6}(?:-\d+)?$/`) — `../` gibi değerler reddedilir. Opsiyonel etiket trim edilir; en fazla 80 karakter, kontrol karakteri içeremez; boş/whitespace ise `null` olur. Etiket yalnız `manifest.json`'dır, yol adında kullanılmaz.
3. **Kapsam (snapshot'a girenler):** `hubRoot` altındaki `skills/`, `agents/`, `mcp/`, `setups/` dizinleri (recursive, düzenli dosyalar) + kök dosyalar `hub.json` ve `.skill-lock.json` (varsa). Gizli (`.` ile başlayan) dosya/dizinler (kök dosyalar hariç), symlink/junction'lar ve `.git` atlanır. Binary dosyalar byte-byte dahil edilir. Boş dizinler kaydedilmez. Manifest yolları POSIX göreli (`skills/foo/SKILL.md`), sıralıdır.
4. **Manifest şeması:**
   ```json
   {
     "version": 1,
     "id": "20261218-172530",
     "createdAt": "2026-12-18T17:25:30.000Z",
     "label": "before upgrade",
     "summary": { "files": 12, "bytes": 3456, "skills": 2 },
     "files": [{ "path": "skills/foo/SKILL.md", "size": 123, "sha256": "…64 hex…" }]
   }
   ```
   - `files`: `path`'e göre sıralı; her girişte `size` (bayt) ve `sha256` (küçük harf hex).
   - `summary.skills`: `skills/<ad>/...` altında en az bir dosyası olan farklı `<ad>` sayısı.
   - İçerik okuma + hash + yazma aynı buffer üzerinden yapılır; hata olursa yarım snapshot dizini temizlenir.
5. **Güvenlik / doğrulama:**
   - Manifest okunurken şema + yol güvenliği doğrulanır: yalnız `skills/|agents/|mcp/|setups/` altında (alt segmentlerde `.` ile başlayamaz) veya kök `hub.json` / `.skill-lock.json`; mutlak yol, `..`, `.`, boş segment, `\`, NUL reddedilir → `SNAPSHOT_INVALID`.
   - `verify`: manifest'teki her dosyanın snapshot `content/` kopyası düzenli dosya mı, boyut ve SHA-256 eşleşiyor mu; problemler `{ path, reason: 'missing'|'size'|'hash' }`. `verify` exit 1 eğer problem varsa.
   - `restore` başlamadan snapshot içeriğini verify eder; bozuksa `SNAPSHOT_CORRUPT` (hiçbir şey yazılmaz).
   - `restore` mevcut hub'da protected isim (`skills/<protected>/...`) → `skip-protected`; hedef veya üst dizin bileşeni symlink/junction → `skip-symlink`; hedef var ama düzenli dosya değil → `skip-other`. Bunlara asla yazılmaz.
   - `restore` snapshot'ta olmayan fazla güncel dosyaları **silmez**; yalnız eksikleri geri koyar ve farklıları üzerine yazar. `--apply` öncesi üzerine yazılacak mevcut dosyalar `<backupDir>/hub/<göreli yol>` altına yedeklenir (`backupDir` varsayılanı `resolved.paths.backupDir`).
6. **Hata kodları (engine):** `EINVALID` (geçersiz ID/etiket), `SNAPSHOT_NOT_FOUND`, `SNAPSHOT_INVALID` (bozuk/şema dışı manifest), `SNAPSHOT_CORRUPT` (`.count` = problem sayısı). Komutlar bunları etkin dile göre (`messages.js`) yazdırır ve 1 döner; `diff`/`list`/`show`/`create` başarıda 0.
7. **`--json` sözleşmeleri (stdout yalnız JSON):**
   - `create`: `{ id, createdAt, label, summary }`
   - `list`: `{ snapshots: [{ id, createdAt, label, summary }] }` (yeni → eski, id'ye göre azalan)
   - `show`: tam manifest (`version, id, createdAt, label, summary, files`)
   - `diff`: `{ snapshot, summary: { added, removed, changed, unchanged }, changes: [{ path, status: 'added'|'removed'|'changed' }] }` (`path` sıralı)
   - `verify`: `{ snapshot, ok, checked, problems: [{ path, reason }] }`
   - `restore`: `{ snapshot, applied, backupDir, summary: { restore, overwrite, skipProtected, skipSymlink, skipOther, unchanged, failed }, changes: [{ path, action }], failures: [] }` (`action`: `restore|overwrite|skip-protected|skip-symlink|skip-other|failed` (yazma hatası alan giriş `changes`'te `failed` olarak raporlanır); `backupDir` yalnız uygulandıysa ve en az bir yedek yazıldıysa dolu, aksi `null`)
8. **Çıkış kodları:** `create/list/show/diff` başarıda 0, hata 1; `verify` problem varsa 1; `restore` preview her zaman 0 (hata yoksa), `--apply` yazma hatası (`failures.length > 0`) varsa 1; bilinmeyen alt komut / eksik argüman usage + 1.
9. **Dil:** tüm insan çıktıları ve hatalar `messages.js` (`snapshot.*`) üzerinden tr/en; test anahtar eşitliği korunur.

## Modüller

- `src/snapshot.js` — motor + komutlar: `SNAPSHOT_VERSION`, `SNAPSHOT_ROOTS`, `SNAPSHOT_ROOT_FILES`, `isValidSnapshotId`, `validateSnapshotLabel`, `collectHubFiles`, `createSnapshot`, `listSnapshots`, `diffSnapshot`, `verifySnapshot`, `restoreSnapshot`, `cmdSnapshotCreate`, `cmdSnapshotList`, `cmdSnapshotShow`, `cmdSnapshotDiff`, `cmdSnapshotVerify`, `cmdSnapshotRestore`.
- `src/config.js` — `configPaths()` + `Paths` typedef: `snapshotsDir`.
- `src/messages.js` — `snapshot.*` anahtarları en+tr.
- `wise-skill-hub.js` — `RESOLVED_COMMANDS`, main `snapshot` switch'i, HELP_EN/HELP_TR satırları, re-export'lar.
- `test/snapshot.test.js`, `test/cli.test.js` eklemeleri; README/README.tr, SKILL.md/SKILL.tr.md, docs/report.md/docs/report.tr.md güncellemeleri.

## Test odağı

1. **Manifest doğruluğu:** sıralı yollar, SHA-256/boyut, binary içerik byte-byte kopya, özet sayıları, label trim/doğrulama, ID çakışma soneki (`-2`).
2. **Kapsam güvenliği:** gizli dosyalar (`.secret.txt`), `.git`, symlink/junction'lar snapshot'a girmez; kök `hub.json` ve `.skill-lock.json` girer; `content/` dışına yazılmaz.
3. **Path traversal:** geçersiz ID (`../evil`) ve manifest içindeki `../evil.txt` / mutlak yol reddedilir; hiçbir dosya hub dışına yazılmaz.
4. **Diff + verify:** eklenen/silinen/değişen/değişmeyen sayıları; varsayılan `latest`; boş hub'da uygun hata; tamper edilen snapshot `hash`/`size`/`missing` problemleri ve exit 1.
5. **Restore güvenliği:** preview hiçbir şey yazmaz; `--apply` eksikleri koyar, farklıları üstüne yazar ve önce yedekler; fazla güncel dosyayı silmez; protected + symlink hedefleri atlanır; bozuk snapshot hiçbir şey yazmadan reddedilir.
6. **CLI + JSON + dil:** alt komut akışı, `--json` sözleşmeleri, usage/help, bilinmeyen alt komut, tr/en mesaj anahtarları.
