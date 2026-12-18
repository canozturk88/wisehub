# wise-skill-hub

Hub tabanlı skill senkronizasyonu + güncelleme kontrolü (Claude Code / opencode / pi + 6 yerleşik harness).
Çapraz platform: Windows + macOS + Linux. Sıfır bağımlılık, Node ≥ 18.

- **Hub:** kişisel/legacy varsayılan `~/.agents/skills` + `~/.agents/.skill-lock.json`; şirket hub'ı `~/.wise-skill-hub/hub`
- **Ajanlar:** `~/.claude/skills` · `~/.config/opencode/skills` · `~/.pi/agent/skills` (+ codex, cursor, copilot)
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
| `wise-skill-hub init [hub-url] [--dir dizin] [--harnesses a,b] [--lang tr\|en] [--yes]` | Kurulum/onboarding: şirket hub'ını klonlar veya kişisel hub'ı sahiplenir; config yazar, onayla senkronlar |
| `wise-skill-hub report [--md dosya]` | Envanter matrix'i + drift/öksüz/kırık bulguları |
| `wise-skill-hub check` | Salt-rapor güncelleme kontrolü (GitHub API tarih/SHA + bmad npm sürümü) |
| `wise-skill-hub sync [--dry-run]` | Hub→etkin harness senkronu (eksik link, kopya→link, taşıma, ölü link temizliği) |
| `wise-skill-hub apply [isim...]` | Güncelleme uygular: hub yedeği + `npx skills update -g -y` + otomatik senkron (şirket kökünde skills CLI atlanır) |
| `wise-skill-hub apply --bmad` | bmad reinstall (`npx bmad-method@latest install` — 7.x'e geçildi, 2026-12-11) |
| `wise-skill-hub export-hub [dosya]` | Hub + lock'u tar.gz olarak dışa aktar (default: `~/wise-skill-hub-export-<tarih>.tar.gz`) |
| `wise-skill-hub import-hub <dosya> [--apply]` | Archive'dan hub'ı karşılaştırmalı kur — default salt-rapor; `--apply` different'i yedekleyip üzerine yazar |
| `wise-skill-hub harnesses` | Harness tablosu: 6 yerleşik + custom, etkin/tespit durumu ve yetenekler |
| `wise-skill-hub config` | Etkin (katmanları birleşmiş) config'i JSON olarak yazar |
| `wise-skill-hub hub pull [--no-sync]` | Şirket hub'ı dizininde `git pull --ff-only` + senkron (`--no-sync` ile yalnız pull) |

> Not: `check` ile `apply --bmad` artık aynı hedefte: npm **latest** (7.x — geçiş 2026-12-11). v7'de yerel sürüm işareti `~/.agents/skills/bmod-core-tools/bmod.toml` (`[bmod] version`); eski `~/_bmad/_config/manifest.yaml` yalnız v6 yedeği olarak okunur.
>
> Not (uv/Python): v7 installer `uv run setup.py` çağırır. uv'nin yönettiği Python TLS'te çökerse (`OPENSSL_Uplink … no OPENSSL_Applink`) `UV_PYTHON` ile çalışan bir sistem Python'u seçin — bu makinede kalıcı çözüm: kullanıcı ortam değişkeni `UV_PYTHON=3.14`.

## Config katmanları

İki dosya katmanı birleştirilir; CLI bayrakları her zaman en üsttedir:

1. **Kullanıcı config'i:** `~/.wise-skill-hub/config.json` (`hub.root`, `hub.remote`/`branch`, `harnesses`, `protected`, `updates`, `lang`).
2. **Şirket hub config'i:** `<hubRoot>/hub.json` (`defaultSetups`, `protected`, `updates`, `lang`, `setupSources`).

Öncelik: CLI flag > kullanıcı config > `<hubRoot>/hub.json` > yerleşik varsayılan. `protected` birleşim (union), `updates` ve `harnesses` anahtar bazında merge (kullanıcı kazanır). `wise-skill-hub config` etkin sonucu JSON olarak gösterir; bozuk JSON veya geçersiz `lang` sessizce yok sayılmaz — net hata + çıkış kodu 1.

**Legacy uyumluluk:** `~/.wise-skill-hub/config.json` yoksa davranış eskisiyle aynıdır (legacy mod): hub kökü `~/.agents`, yalnız `claude`/`opencode`/`pi` etkin, `protected = {aso, ego-browser}`, `lang = tr`, güncellemeler `updates.bmad` / skills CLI üzerinden.

## Çoklu harness

6 yerleşik harness: `claude`, `opencode`, `pi`, `codex`, `cursor`, `copilot`. Legacy modda yalnız ilk üçü etkindir; config varken dizini tespit edilen harness'lar etkinleşir (`--harnesses claude,cursor` ile zorlanabilir). `~/.wise-skill-hub/config.json` içindeki `harnesses.<id>` ile `enabled` kapatılabilir veya bilinmeyen bir id + `skillsDir`/`agentsDir` ile custom harness tanımlanabilir (`~` genişletilir). `wise-skill-hub harnesses` tüm tabloyu listeler. M1'de yalnız skill senkronu yapılır (agent/MCP yazımı M2'de).

## Şirket onboarding'i

```bash
npx wise-skill-hub init <hub-url>            # hub'ı ~/.wise-skill-hub/hub'e klonlar, config yazar, onayla senkronlar
wise-skill-hub hub pull                      # güncellemeleri çek + senkronla
```

`init` mevcut kişisel hub'a (`~/.agents`) dokunmaz; kişisel skill'ler yerinde kalır. Mevcut config varsa üzerine yazmaz. Onaysız mutation yoktur: plan önizlenir ve onay istenir (`--yes` ile otomatik). Şirket hub'ında `hub.json` varsa `defaultSetups` "setup install <ad>" ipucuyla listelenir.

## Bilinen sınır (M1)

- `setup`/`scan`/`site` komutları ve MCP/agent yazımı **M2** (web kataloğu M2.5, registry M3) kapsamındadır.
- Yeni komutlar (`init`, `harnesses`, `config`, `hub pull`) tr/en mesaj tablosunu kullanır; mevcut komut çıktıları M1'de Türkçe kalır (tam çeviri M2).
- Şirket hub'ında skill güncellemeleri `hub pull` iledir; `apply` skills CLI adımını atlar.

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
npm test   # node --test (kök wise-skill-hub.test.js + test/*.test.js)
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
