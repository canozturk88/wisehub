# skill-sync — Tasarım Spec

**Tarih:** 2026-12-11
**Durum:** Tasarım onaylandı (kullanıcı), implementasyon planı bekleniyor
**Hedef platformlar:** Windows 11 + macOS (aynı kod tabanı)

## Problem

Kullanıcı bu PC'de üç coding agent kullanıyor: **Claude Code**, **opencode**, **pi**. Kurulu skill'ler
farklı kanallardan geliyor (skills CLI hub'ı, manuel kopyalar, Claude plugin'leri, npm paketleri) ve
sürekli güncelleme alıyor. Şu an:

- Hub (`~/.agents/skills`, gsd temizliği sonrası ~30 skill) `skills` CLI ile yönetiliyor;
  `.skill-lock.json`'da GitHub kaynak + hash kayıtlı (27 girdi).
- `~/.claude/skills`: 21 symlink (hub'a) + ~77 kopya (bmad-* 44, geo-* 16, hangisee-*, hyperframes×6, ui-ux-pro-max, learned).
- `~/.config/opencode/skills`: 8 kalem (hyperframes×6 kopya, 2 symlink).
- `~/.pi/agent/skills`: 7 kalem (hyperframes×6 kopya, ego-browser symlink).
- Hyperframes üç ajanda da **aynı kopya** (drift 0 doğrulandı) ama kopya olduğu için her güncelleme 3 yerde elle yapılmalı.
- bmad-* ve geo-* vb. gruplar **yalnız Claude'da** görünüyor.

Kullanıcı bunu yönetemiyor; tek bir "hepsini senkronla + güncellemeleri kontrol et" aracı istiyor.

## Kararlar (kullanıcı onaylı)

| Karar | Seçim |
|---|---|
| Kapsam (ajanlar) | Claude Code, opencode, pi — Codex yok |
| Güncelleme politikası | **Raporla + onayla** (sessiz otomatik güncelleme yok) |
| Görünürlük modeli | Hub'daki **tüm** skill'ler üç ajanda da görünür |
| gsd | Komple kaldırıldı ✅ (2026-12-11; yedek: `~/gsd-yedek-2026-12-11.tar.gz`) |
| bmad-* | Hub'a taşınacak, güncellenebilir olacak (kullanıcı: "hatta bmadı update edebilirısn") |
| Tetikleme | Manuel komut (scheduled/hook yok) |
| Yaklaşım | A — ince sarmalayıcı (skills CLI + npm mekanizmalarını orkestre et; kendi update mantığını yazma) |
| Form | CLI + skill sarmalayıcı (Claude Code'da `/skill-sync`) |
| Platform | **Çapraz platform: Windows + macOS** |

## Mimari

```
<tool-dizin>/                 # C:\Users\Can\skill-sync  (Windows) · ~/skill-sync (Mac)
├── package.json              # bin: skill-sync → npm link
├── skill-sync.js             # TEK dosya CLI (~350-400 satır), Node ≥ 18, sıfır bağımlılık
├── README.md
└── docs/specs/               # bu spec (repo'ya taşınır)
```

- Dağıtım: `npm link` (her iki platformda PATH'e `skill-sync` komutunu koyar).
- **Repo:** `skill-sync` klasörü kendi git reposu olur (özel GitHub repo); Mac'te `git clone` + `npm link`,
  sonraki güncellemeler `git pull`.
- Yol sabitleri (kod içinde, `os.homedir()` + `path.join` ile platform-bağımsız):
  - hub: `~/.agents/skills` (+ `~/.agents/.skill-lock.json`)
  - claude: `~/.claude/skills`
  - opencode: `~/.config/opencode/skills`
  - pi: `~/.pi/agent/skills`
- **Link türü:** Windows → `fs.symlinkSync(target, path, 'junction')` (admin/developer mode gerektirmez);
  macOS/Linux → normal `fs.symlinkSync(target, path)` (Unix'te admin gerekmez). Mevcut symlink'ler olduğu gibi korunur.

## Komutlar

### `skill-sync report`
Envanter matrix'i + bulgular (bugün üretilen `skill-envanteri-raporu.md` mantığı, tek dosyaya entegre):
- Her skill adı × {claude, opencode, pi, hub} hücreleri: 🔗 symlink / 📁 kopya / 📁=aynı / 📁⚠FARKLI / 💀kırık / —
- Bulgular: drift kopyalar, öksüz hub skill'leri, kırık symlink'ler, hub'suz ajan-skill'leri.
- Çıktı: terminal özeti + isteğe bağlı `--md <dosya>` markdown raporu.

### `skill-sync check`
**Yalnız rapor** — hiçbir şey değiştirmez:
1. Hub skill'leri: `.skill-lock.json` girdileri için upstream GitHub deposunun son commit tarihi
   (GitHub API `repos/{owner}/{repo}/commits?path=...&per_page=1`, auth'suz ~60 istek/saat — 27 kayıt yeter)
   ile lock `updatedAt` karşılaştırması → "güncel değil" listesi.
   *Not:* Plan fazında `skills` CLI'ın salt-çekim (check/dry-run) modunun olup olmadığı doğrulanacak;
   varsa CLI'ın kendi mekanizması tercih edilir (daha isabetli).
2. bmad: `npm view bmad-method version` vs yerel sürüm işareti (yerel işaret plan fazında araştırılacak;
   yoksa "yerel: bilinmiyor, en güncel: X" raporlanır).
3. Hyperframes: lock'taki `heygen-com/hyperframes` kaydı üzerinden aynı GitHub kontrolü.
Çıktı: güncellenebilir skill listesi + `apply` için örnek komut.

### `skill-sync apply [isim...]`
Onaylanan güncellemeleri uygular:
1. Hub: `npx skills update -g -y` (skills CLI hash karşılaştırma + skills.sh güvenlik denetimi yapar;
   isim filtresi destekleniyorsa isim argümanları kullanılır — plan fazında doğrulanacak).
2. bmad: yeniden kurulum (komut config'te tutulur; plan fazında BMAD 6.12.4 kurulum mekanizması araştırılır).
3. Uygulamadan önce hub'ın güncellenecek skill klasörleri `skill-sync-backup-<tarih>/` altına kopyalanır.
4. Bitişte otomatik `sync` adımı çalışır (junction'ler tazelensin diye).

### `skill-sync sync [--dry-run]`
Görünürlük modelini zorlar (hub = tek doğruluk kaynağı):
1. Hub'daki her skill için üç ajan dizininde **eksik linki oluştur** (junction/symlink).
2. Ajan dizinindeki **gerçek klasör (kopya)**:
   - İçerik hub kopyasıyla birebir → diff doğrulaması sonrası **symlink'e çevir** (önce kopyayı sil).
   - Farklı (DRIFT) → **DOKUNMA**, raporda listele (kullanıcı kararı bekler).
3. Migration (ilk çalıştırma, `--dry-run` ile önce göster): bmad-* (44), geo-* (16), hangisee-* (8),
   hyperframes×6 (kanonik hub'a), ui-ux-pro-max, `learned` → hub'a **taşı** + üç ajanda junction.
4. Dokunulmayanlar: `aso` (opencode→Claude plugin cache symlink'i, plugin sistemi yönetir),
   `ego-browser` (→ `~/.local/share/ego/ego-skills`).
5. Taşıma öncesi tüm değiştirilecekler `skill-sync-backup-<tarih>/` altına yedeklenir.

## Hata yönetimi

- `skills` CLI / npm komutu başarısız → stderr yazdır, diğer adımlarla devam et, çıkış kodu 1.
- DRIFT kopya → asla otomatik üzerine yazma; yalnız rapor.
- Junction/symlink oluşturma hatası → kopyaya fallback + uyarı (link kurulamasa da skill görünsün).
- GitHub API rate limit → "check edilemedi" satırı, sessiz geçme.
- Güncelleme yoksa → "hepsi güncel", exit 0.
- Hiçbir komut ağ yokken çökmemeli: check ağ hatasında net mesaj verip mevcut envanteri raporlar.

## Test

1. `skill-sync sync --dry-run` gerçek ortamda → plan doğrulama (kullanıcı onayı).
2. Gerçek migration + link kurulumu → `skill-sync report`: 0 drift, 0 öksüz, 0 kırık;
   hub'daki her skill üç ajanda da görünür.
3. `check` gerçek GitHub karşılaştırması ile duman testi.
4. Mac tarafı: aynı betiklerin `git clone` + `npm link` ile çalıştığı elle doğrulanır
   (kullanıcı Mac'te; plan fazında kontrol listesi çıkarılır).

## Skill sarmalayıcı

`skill-sync` skill'i de hub'a konur (üç ajan görür):
- `SKILL.md`: ne zaman kullanılır (skill güncellemesi/senkronu istendiğinde),
  komutlar (`report`/`check`/`apply`/`sync`), çıktının nasıl yorumlanacağı,
  **onay kuralı:** `apply`/migration yalnız kullanıcı onayıyla.
- Ajanlar Bash üzerinden `skill-sync <komut>` çalıştırır.

## Plan fazında araştırılacaklar (açık maddeler)

1. `skills` CLI'da salt-çekim/dry-run check modu var mı (`update --dry-run` benzeri)?
2. bmad 6.12.4'ün yerel kurulum mekanizması ve sürüm işareti nerede (`_bmad`? npm? `bmad-method` CLI?) — update komutu buna göre config'e yazılacak.
3. `learned` skill'inin içeriği/kaynağı (otomatik üretim mi?) — hub'a taşınmaya uygun mu?
4. Hyperframes lock kaydının durumu (hub'da yok ama lock'ta upstream var) — `skills add` ile hub'a geri koymak mı, kopyadan taşımak mı?
5. Windows'ta mevcut symlink'lerin junction'a çevrilmesi gerekiyor mu (okuyucu uyumu) — şu an olduğu gibi bırakıldı.

## Kapsam dışı (YAGNI)

- Codex/GitHub Copilot desteği (kullanılmıyor).
- Scheduled/hook otomasyonu (manuel komutla başlanacak; ileriye bırakıldı).
- Plugin-kanal skill'lerinin (superpowers, ecc, marketing-skills, claude-seo...) senkronu — marketplace kendi güncelliyor.
- Proje-seviye skill'ler (yalnız global `~/.agents` ve ajan dizinleri).
