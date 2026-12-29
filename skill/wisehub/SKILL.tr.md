---
name: wisehub
description: Kullanıcı adına wisehub CLI'ını çalıştırır. Bir geliştiricinin AI kodlama araçlarını (skill'ler, agent'lar, MCP sunucuları, setup'lar, hook'lar) her bilgisayarda ve ekip genelinde aynı tutar - skill hub'ını eşitler, bilgisayarları eşleştirir (machine save/compare/push/pull), güncellemeleri kontrol eder, setup'ları listeler/kurar, projeye göre setup önerir ve wisehub agent skill'ini kurar. Skill güncellemesi/eşitleme, "skill'lerim güncel mi", "skill'leri eşitle", "bu bilgisayarı diğerine benzet", "bu bilgisayarı paylaş", "setup kur", "bu projeye ne lazım", "son değişikliği geri al" denildiğinde kullan (İngilizce "are my skills up to date", "sync my skills", "set up this computer like my other one"). Claude Code, opencode, pi, Codex, Cursor, Copilot.
---

# wisehub

> Türkçe sürüm. English: [SKILL.md](SKILL.md).

`wisehub`, bir geliştiricinin AI kodlama araçlarını — skill'ler, agent'lar, MCP sunucuları, setup'lar ve hook'lar — çalıştığı her bilgisayarda ve ekip genelinde aynı tutan bir CLI'dır. Doğruluğun tek kaynağı hub'dır (bir klasör ya da Git deposu); her aracın skill klasörü hub'a linklenir.

- **Hub:** `~/.agents` (kişisel, varsayılan) ya da `~/.wise-skill-hub/hub` altındaki şirket hub'ı. Durum ve yedekler `~/.wise-skill-hub/` altındadır. Etkin yolları görmek için `wisehub config` çalıştır.
- **Çalıştırma:** `wsh` kısa alias, `wise-skill-hub` legacy alias. PATH'te değilse `npm i -g wisehub` ile kur ya da `npx -y github:canozturk88/wisehub <komut>` ile çalıştır.
- **Dil:** çıktı config'deki `lang` değerini izler (config varken `en`; config yokken sistem dili; Türkçe için `"lang": "tr"`). `wisehub <komut> --help` bir komutun kullanımını çalıştırmadan basar.
- **Bu skill:** tam komut tablosu ve tüm kurallar [reference.tr.md](reference.tr.md) içinde — burada listelenmeyen bir komut gerekirse onu oku. İngilizce: [SKILL.md](SKILL.md) ve [reference.md](reference.md).

## Örnek kullanım

Kullanıcı "skill'lerimi Mac'ime eşitle" diyor:

```bash
wisehub machine compare          # diğer bilgisayarda olup burada olmayanlar
wisehub machine pull             # önizleme: burada ne değişirdi
wisehub machine pull --apply     # yalnız kullanıcı onayladıktan sonra
```

## Kullanıcı ne diyor → ne çalıştırılır

| Kullanıcı ne diyor? | Önce çalıştır (salt-okunur / önizleme) | Onaydan sonra |
|---|---|---|
| "Skill'lerim / araçlarım güncel mi?" | `wisehub check` | `wisehub apply` |
| "Skill'lerimi eşitle / düzelt" | `wisehub sync --dry-run` | `wisehub sync` |
| "Nelerim var? Gerçekte neleri kullanıyorum?" | `wisehub report`, `wisehub usage`, `wisehub context` | — |
| "Hub'ım sağlıklı / güvenli mi?" | `wisehub doctor`, `wisehub security scan` | `wisehub security accept <skill>` — yalnız kullanıcının inceleyip kabul ettiği bir bulgu |
| "Diğer bilgisayarımda ne var?" | `wisehub machine list`, `wisehub machine compare` | — |
| "Bu bilgisayarı diğerim gibi ayarla" | `wisehub machine pull` | `wisehub machine pull --apply`, ardından `wisehub setup install <ad>` (araçlara agent + MCP) |
| "Bu bilgisayarı paylaş / yedekle" | `wisehub machine push "Ad"` | `wisehub machine push "Ad" --apply` |
| "Bu projeye ne lazım?" / "Setup kur" | `wisehub scan`, `wisehub setup list`, `wisehub setup show <ad>` | `wisehub setup install <ad> --apply` |
| "MCP sunucularımı paylaş" | `wisehub mcp export` | `wisehub mcp export --apply` |
| "Son değişikliği geri al" | `wisehub backup list`, `wisehub backup undo --id <id>` | `wisehub backup undo --id <id> --apply` |
| "wisehub skill'ini güncelle / kur" | `wisehub skill install` | `wisehub skill install --apply` |
| "Şirket hub'ına katıl" | `wisehub init --dry-run` | `wisehub init <hub-url>` |

## En çok lazım olacak komutlar

| Komut | Ne yapar |
|---|---|
| `wisehub report` / `wisehub usage` / `wisehub context` | envanter, gerçekte kullanılanlar, context bütçesi (salt-okunur) |
| `wisehub doctor` / `wisehub security scan` / `wisehub eval` | sağlık puanı, risk bulguları, skill kalitesi (salt-okunur) |
| `wisehub sync [--dry-run]` | hub skill'lerini etkin her araca linkler; farklılaşan kopya raporlanır, asla üzerine yazılmaz |
| `wisehub check` / `wisehub apply` | skill'ler, koleksiyonlar, araçlar ve wisehub'ın kendisi için güncelleme raporu; uygula |
| `wisehub machine save [ad]` | bu bilgisayarı bir adla hatırlar |
| `wisehub machine list` / `wisehub machine compare [hedef]` | eşleşmiş bilgisayarlar; simetrik kurulacak / güncellenecek / sadece bende / farklı raporu |
| `wisehub machine pull [--apply]` | paylaşılan depoyu günceller, raporu basar, uygular: skill'ler, agent'lar, MCP sunucuları, setup'lar ve katalog girdileri |
| `wisehub machine push [ad] [--apply]` | hub içeriğini ve bu bilgisayarın durumunu commit'leyip push eder |
| `wisehub mcp export [--apply]` | bu bilgisayarın MCP sunucuları → gizlisiz `mcp/<ad>.json` dosyaları (`${VAR}` yer tutucuları) |
| `wisehub setup list` / `wisehub setup show <ad>` / `wisehub setup install <ad> [--apply]` | önerilen skill + agent + MCP paketleri |
| `wisehub scan [dizin]` | projenin teknolojisine göre setup önerir (salt-okunur) |
| `wisehub skill install [--apply]` | bu skill'i hub'a kurar, sonra sync eder |
| `wisehub backup list` / `wisehub backup undo [--apply]` | her yazma yedeklenir ve günlüğe yazılır; undo geri getirir |
| `wisehub init [<hub-url>]` / `wisehub hub pull` / `wisehub harnesses` / `wisehub config` | şirket hub'ı kurulumu, hub güncellemesi, araçlar, etkin config |

## Kurallar

1. **Önce önizle, sonra eyle.** Raporu ya da önizlemeyi göster (`check`, `report`, `sync --dry-run`, `machine pull`, `setup show`, `skill install`); `--apply` biçimini yalnız kullanıcı onayladıktan sonra çalıştır. `apply`, `setup install --apply`, `machine push --apply` ya da `backup undo --apply` komutlarını kendi başına asla çalıştırma.
2. **Farklılaşan kopyanın üzerine asla yazma.** DRIFT uyarısı (kopya ≠ hub) kullanıcıya bildirilir, düzeltilmez. Korunan adlar (varsayılan `aso`, `ego-browser`) ve hub'ın dışına işaret eden linkler olduğu gibi bırakılır.
3. **Gizliler gizli kalır.** Makine durumları ve `mcp export` çıktısı yalnız adlar taşır: env değerleri `${VAR}` yer tutucusuna dönüşür, "Eksik yerel değişkenler" bölümü değişken adlarını listeler. Env değerlerini, token'ları ve API anahtarlarını asla yazdırma.
4. **Ağ ve git yalnız kullanıcı istediğinde.** `check`, `apply`, `collection add` / `collection update`, `setup list --refresh`, `init`, `hub pull`, `machine pull`, `machine push --apply`, `eval --model`, `mcp test --live` ve registry sunucusu ağa ya da git'e dokunur; `--upstream`, `--check-upstream` ya da `--live` bayrağı da isteğe bağlı ağ açar. Gerisi çevrimdışıdır. `scan`, `doctor`, `security scan` ve `deps` asla `.env*` dosyalarını okumaz.
5. **Güvenlik kapısı.** Yüksek şiddette bulgusu olan bir skill `machine sync --apply` / `machine pull --apply` tarafından engellenir; `--allow-insecure` bayrağını yalnız kullanıcı bulguları açıkça kabul ettiyse kullan; incelenmiş bir bulgu `wisehub security accept <skill> --apply` ile bir kez kaydedilebilir (`catalog.json`'a yazar).
6. **Paylaşılan depolar.** Makineler arasında paylaşılan bir hub deposunda asla `core.autocrlf` açma: wisehub `core.autocrlf=false` ile klonlar ve içerik hash'leri Windows ile macOS'ta eşleşsin diye `.gitattributes` (`* -text`) yazar.
7. **Sunucular yerelde kalır.** `registry serve` ve `serve` yalnız `127.0.0.1` dinler; asla dışarıya açma ve registry token'ını asla yazdırma.
8. **Çıkış kodları.** 0 = tamam (önizlemeler dahil); 1 = komut çalıştı ve sorun buldu (✗ satırlarını göster); 2 = kullanım hatası — hiçbir şey çalışmadı; `wisehub <komut> --help` ile çağrıyı düzelt.

Kalan kurallar (registry, hook'lar, snapshot'lar, profiller, imzalama, onay kuyruğu) [reference.tr.md](reference.tr.md) içinde.
