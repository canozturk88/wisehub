# wise-skill-hub

Hub tabanlı skill senkronizasyonu + güncelleme kontrolü (Claude Code / opencode / pi).
Çapraz platform: Windows + macOS. Sıfır bağımlılık, Node ≥ 18.

- **Hub:** `~/.agents/skills` (tek doğruluk kaynağı) + `~/.agents/.skill-lock.json`
- **Ajanlar:** `~/.claude/skills` · `~/.config/opencode/skills` · `~/.pi/agent/skills`
- **Link türü:** Windows → junction (admin gerektirmez), macOS/Linux → symlink

## Kurulum

```bash
git clone https://github.com/canozturk88/wise-skill-hub ~/wise-skill-hub    # Windows'ta: C:\Projects\wise-skill-hub
cd ~/wise-skill-hub
npm link                             # npm install GEREKMEZ — sıfır bağımlılık
wise-skill-hub --help
```

## Komutlar

| Komut | Ne yapar |
|---|---|
| `wise-skill-hub report [--md dosya]` | Envanter matrix'i + drift/öksüz/kırık bulguları |
| `wise-skill-hub check` | Salt-rapor güncelleme kontrolü (GitHub API tarih/SHA + bmad npm sürümü) |
| `wise-skill-hub sync [--dry-run]` | Hub→3 ajan senkronu (eksik link, kopya→link, taşıma, ölü link temizliği) |
| `wise-skill-hub apply [isim...]` | Güncelleme uygular: hub yedeği + `npx skills update -g -y` + otomatik senkron |
| `wise-skill-hub apply --bmad` | bmad reinstall (`npx bmad-method@latest install` — 7.x'e geçildi, 2026-12-11) |
| `wise-skill-hub export-hub [dosya]` | Hub + lock'u tar.gz olarak dışa aktar (default: `~/wise-skill-hub-export-<tarih>.tar.gz`) |
| `wise-skill-hub import-hub <dosya> [--apply]` | Archive'dan hub'ı karşılaştırmalı kur — default salt-rapor; `--apply` different'i yedekleyip üzerine yazar |

> Not: `check` ile `apply --bmad` artık aynı hedefte: npm **latest** (7.x — geçiş 2026-12-11). v7'de yerel sürüm işareti `~/.agents/skills/bmod-core-tools/bmod.toml` (`[bmod] version`); eski `~/_bmad/_config/manifest.yaml` yalnız v6 yedeği olarak okunur.
>
> Not (uv/Python): v7 installer `uv run setup.py` çağırır. uv'nin yönettiği Python TLS'te çökerse (`OPENSSL_Uplink … no OPENSSL_Applink`) `UV_PYTHON` ile çalışan bir sistem Python'u seçin — bu makinede kalıcı çözüm: kullanıcı ortam değişkeni `UV_PYTHON=3.14`.

## Skill sarmalayıcı

```bash
cp -R skill/wise-skill-hub ~/.agents/skills/    # hub'a kopyala
wise-skill-hub sync                              # üç ajanda linkle
```

## Yedek / rollback

- `sync` ve `apply`, değiştirmeden önce `~/wise-skill-hub-backup-<YYYY-MM-DD>/` altına
  move/convert/fix-broken kaynaklarını kopyalar.
- `apply` isimsiz çalışınca (full update) tüm hub yedeklenir + uyarı basar.

## Testler

```bash
npm test   # node --test wise-skill-hub.test.js
```

## Mac kurulumu

1. `git clone https://github.com/canozturk88/wise-skill-hub ~/wise-skill-hub && cd ~/wise-skill-hub`
2. `npm link`
3. `wise-skill-hub check && wise-skill-hub report` — yollar `os.homedir()` tabanlı; Mac'te aynı dizinler kullanılır
4. Link türü otomatik: macOS'ta normal symlink (junction yalnız Windows'ta kullanılır)
5. `wise-skill-hub sync --dry-run` → onay → `wise-skill-hub sync`
6. Skill sarmalayıcı: `cp -R skill/wise-skill-hub ~/.agents/skills/` sonra `wise-skill-hub sync`

## Makinelar arası aktarım (Windows ↔ Mac)

Makineların hub'ları bağımsızdır; skill'ler makine başına kurulur. Tek komutla transfer:

1. `wise-skill-hub export-hub` — `~/wise-skill-hub-export-<tarih>.tar.gz` üretir (hub + lockfile).
2. Dosyayı diğer makineye taşı (scp / usb / airdrop — size ne varsa).
3. `wise-skill-hub import-hub <dosya>` — **önizleme**: identical/missing/different raporu (hiçbir şey yazmaz).
4. `wise-skill-hub import-hub <dosya> --apply` — missing → kopyalar, different → `~/wise-skill-hub-backup-<tarih>/hub/` altına yedekleyip üzerine yazar; lockfile merge eder; sonunda otomatik senkron (yeni hub skill'leri ajanlara linkler).

> Not: import hub'ı **GREWTLİ günceller** (different üzerine yedekleyerek yazar); PROTECTED isimlere (`aso`, `ego-browser`) ve local symlink'lere dokunmaz.

## Kurallar

- `apply`/migration yalnız kullanıcı manuel çalıştırır (raporla + onayla politikası).
- DRIFT kopyalar (kopya ≠ hub) asla üzerine yazılmaz — yalnız raporlanır.
- Korunan isimler: `aso`, `ego-browser` (plugin/system dizinlerine giden linkler — dokunulmaz).
