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
| `skill-sync sync [--dry-run]` | Hub→3 ajan senkronu (eksik link, kopya→link, taşıma) |
| `skill-sync apply [isim...]` | Güncelleme uygular: hub yedeği + `npx skills update -g -y` + otomatik senkron |
| `skill-sync apply --bmad` | bmad reinstall (`npx bmad-method@6 install` — @6 pin; 7.x sıçraması bilinçli karar) |

> Not: `check`, bmad'yi npm **latest** (şu an 7.x) ile karşılaştırır; `apply --bmad` ise **@6 pinli** — 7.x kararı verilene kadar bmad satırındaki '⬆ GÜNCELLEME VAR' beklenen/daimi durumdur.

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

## Kurallar

- `apply`/migration yalnız kullanıcı manuel çalıştırır (raporla + onayla politikası).
- DRIFT kopyalar (kopya ≠ hub) asla üzerine yazılmaz — yalnız raporlanır.
- Korunan isimler: `aso`, `ego-browser` (plugin/system dizinlerine giden linkler — dokunulmaz).
