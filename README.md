# skill-sync

Hub tabanlı skill senkronizasyonu + güncelleme kontrolü (Claude Code / opencode / pi).
Çapraz platform: Windows + macOS. Sıfır bağımlılık, Node ≥ 18.

- **Hub:** `~/.agents/skills` (tek doğruluk kaynağı) + `~/.agents/.skill-lock.json`
- **Ajanlar:** `~/.claude/skills` · `~/.config/opencode/skills` · `~/.pi/agent/skills`
- **Link türü:** Windows → junction (admin gerektirmez), macOS/Linux → symlink

## Kurulum

```bash
git clone <repo-url> ~/skill-sync    # Windows'ta: C:\Users\Can\skill-sync
cd ~/skill-sync
npm link                             # npm install GEREKMEZ — sıfır bağımlılık
skill-sync --help
```

## Komutlar

| Komut | Ne yapar |
|---|---|
| `skill-sync report [--md dosya]` | Envanter matrix'i + drift/öksüz/kırık bulguları |
| `skill-sync check` | Salt-rapor güncelleme kontrolü (GitHub API tarih/SHA + bmad npm sürümü) |
| `skill-sync sync [--dry-run]` | Hub→3 ajan senkronu (eksik link, kopya→link, taşıma, ölü link temizliği) |
| `skill-sync apply [isim...]` | Güncelleme uygular: hub yedeği + `npx skills update -g -y` + otomatik senkron |
| `skill-sync apply --bmad` | bmad reinstall (`npx bmad-method@latest install` — 7.x'e geçildi, 2026-12-11) |
| `skill-sync export-hub [dosya]` | Hub + lock'u tar.gz olarak dışa aktar (default: `~/skill-hub-export-<tarih>.tar.gz`) |
| `skill-sync import-hub <dosya> [--apply]` | Archive'dan hub'ı karşılaştırmalı kur — default salt-rapor; `--apply` different'i yedekleyip üzerine yazar |

> Not: `check` ile `apply --bmad` artık aynı hedefte: npm **latest** (7.x — geçiş 2026-12-11). v7'de yerel sürüm işareti `~/.agents/skills/bmod-core-tools/bmod.toml` (`[bmod] version`); eski `~/_bmad/_config/manifest.yaml` yalnız v6 yedeği olarak okunur.
>
> Not (uv/Python): v7 installer `uv run setup.py` çağırır. uv'nin yönettiği Python TLS'te çökerse (`OPENSSL_Uplink … no OPENSSL_Applink`) `UV_PYTHON` ile çalışan bir sistem Python'u seçin — bu makinede kalıcı çözüm: kullanıcı ortam değişkeni `UV_PYTHON=3.14`.

## Skill sarmalayıcı

```bash
cp -R skill/skill-sync ~/.agents/skills/    # hub'a kopyala
skill-sync sync                              # üç ajanda linkle
```

## Yedek / rollback

- `sync` ve `apply`, değiştirmeden önce `~/skill-sync-backup-<YYYY-MM-DD>/` altına
  move/convert/fix-broken kaynaklarını kopyalar.
- `apply` isimsiz çalışınca (full update) tüm hub yedeklenir + uyarı basar.

## Testler

```bash
npm test   # node --test skill-sync.test.js
```

## Mac kurulumu

1. `git clone <repo-url> ~/skill-sync && cd ~/skill-sync`
2. `npm link`
3. `skill-sync check && skill-sync report` — yollar `os.homedir()` tabanlı; Mac'te aynı dizinler kullanılır
4. Link türü otomatik: macOS'ta normal symlink (junction yalnız Windows'ta kullanılır)
5. `skill-sync sync --dry-run` → onay → `skill-sync sync`
6. Skill sarmalayıcı: `cp -R skill/skill-sync ~/.agents/skills/` sonra `skill-sync sync`

## Makinelar arası aktarım (Windows ↔ Mac)

Makineların hub'ları bağımsızdır; skill'ler makine başına kurulur. Tek komutla transfer:

1. `skill-sync export-hub` — `~/skill-hub-export-<tarih>.tar.gz` üretir (hub + lockfile).
2. Dosyayı diğer makineye taşı (scp / usb / airdrop — size ne varsa).
3. `skill-sync import-hub <dosya>` — **önizleme**: identical/missing/different raporu (hiçbir şey yazmaz).
4. `skill-sync import-hub <dosya> --apply` — missing → kopyalar, different → `~/skill-sync-backup-<tarih>/hub/` altına yedekleyip üzerine yazar; lockfile merge eder; sonunda otomatik senkron (yeni hub skill'leri ajanlara linkler).

> Not: import hub'ı **GREWTLİ günceller** (different üzerine yedekleyerek yazar); PROTECTED isimlere (`aso`, `ego-browser`) ve local symlink'lere dokunmaz.

## Kurallar

- `apply`/migration yalnız kullanıcı manuel çalıştırır (raporla + onayla politikası).
- DRIFT kopyalar (kopya ≠ hub) asla üzerine yazılmaz — yalnız raporlanır.
- Korunan isimler: `aso`, `ego-browser` (plugin/system dizinlerine giden linkler — dokunulmaz).
