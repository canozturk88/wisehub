---
name: skill-sync
description: Üç coding ajanın (Claude Code, opencode, pi) skill hub'ını senkronlar ve güncelleme kontrolü yapar. Skill güncellemesi/senkronu istendiğinde, "skill'lerim güncel mi", "skill'leri eşitle" denildiğinde kullan.
---

# skill-sync

`skill-sync` CLI'ı Bash üzerinden çalıştırılır. Hub = `~/.agents/skills` (tek doğruluk kaynağı).

## Komutlar

| Komut | Ne yapar | Ne zaman |
|---|---|---|
| `skill-sync report` | Envanter matrix'i + drift/öksüz/kırık bulguları | Durum görmek için |
| `skill-sync check` | Salt-rapor güncelleme kontrolü (GitHub API + npm) | "Güncel mi?" sorusunda |
| `skill-sync sync` | Hub→3 ajan senkronu (eksik link, kopya→link) | Senkron bozulduğunda |
| `skill-sync apply [isim...]` | Güncellemeleri UYGULAR | **Yalnız kullanıcı onayıyla** |
| `skill-sync apply --bmad` | bmad reinstall (`@latest` pin — 7.x) | **Yalnız kullanıcı onayıyla** |

## Kurallar

1. `apply` ve migration (`sync`'in `move` action'ları) kullanıcı onayı olmadan ÇALIŞTIRILMAZ.
2. Önce `check`/`report`/`sync --dry-run` ile durum raporlanır, kullanıcı onaylar, sonra uygulanır.
3. DRIFT uyarısı (kopya ≠ hub) görünürse üzerine yazma — kullanıcıya bildir.
4. Çıkış kodu 0 = tamam; 1 = başarısız action var (çıktıdaki ✗ satırlarını göster).
