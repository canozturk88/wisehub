# Managed Hooks — Tasarım

**Tarih:** 2026-12-21
**Durum:** Uygulandı (v1.4.0)
**Kapsam:** Hub tanımlı hook'ların (`hooks/*.json`) Claude, Codex ve Cursor harness'larına güvenli kurulumu/kaldırılması (`hooks list|status|install|remove`), durum takibi, yedekleme, symlink/bozuk config reddi.

## 1. Hub hook tanımı (`hooks/<ad>.json`)

```json
{
  "name": "guard",
  "description": "Block destructive shell commands",
  "event": "PreToolUse",
  "matcher": "Bash",
  "command": "node /absolute/path/to/guard.js",
  "timeout": 10,
  "harnesses": ["claude", "codex", "cursor"]
}
```

- `name`: zorunlu, `isValidName`, dosya adıyla (`<ad>.json`) birebir eşleşmeli.
- `description`: isteğe bağlı metin.
- `event`: zorunlu kanonik olay: `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Notification`, `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`, `PreModelRequest`, `PostModelRequest`.
- `matcher`: isteğe bağlı boş olmayan metin.
- `command`: zorunlu boş olmayan tek satır komut (CR/LF/NUL yok).
- `timeout`: isteğe bağlı pozitif tam sayı saniye (1..3600).
- `harnesses`: isteğe bağlı boş olmayan harness id dizisi (hedef filtre).
- Bilinmeyen alanlar reddedilir. Tanım dosyası 64 KB sınırı, symlink/regular-file kontrolü ve hub `hooks/` dizini symlink reddi ile okunur.

## 2. Adaptörler

| Harness | Config | Şekil | Olay eşleme |
|---|---|---|---|
| `claude` | `~/.claude/settings.json` | `hooks.<Event>` → `{ matcher?, hooks: [{ type: "command", command, timeout? }] }` | Kanonik ad aynı |
| `codex` | `~/.codex/hooks.json` | Claude ile aynı iç içe grup | Kanonik ad aynı; Codex `/hooks` üzerinden inceleme/güven ister |
| `cursor` | `~/.cursor/hooks.json` | `{ version: 1, hooks: { <camelCaseEvent>: [{ command, matcher?, timeout? }] } }` | `SessionStart→sessionStart`, `SessionEnd→sessionEnd`, `UserPromptSubmit→beforeSubmitPrompt`, `PreToolUse→preToolUse`, `PostToolUse→postToolUse`, `PostToolUseFailure→postToolUseFailure`, `PreCompact→preCompact`, `SubagentStart→subagentStart`, `SubagentStop→subagentStop`, `Stop→stop` |

- `opencode` (`plugins`), `pi` (`extensions`), `copilot` (`none`) ve özel harness'lar bu sürümde yönetilen hook yazıcısına sahip değildir: `hooks-unsupported` (`harness-hooks-unsupported`).
- Desteklenmeyen olay/adaptör kombinasyonu `hooks-unsupported` (`event-unsupported`) üretir.
- Mevcut config'teki diğer tüm üst düzey anahtarlar, kullanıcı hook'ları ve Cursor `version` alanı korunur.

## 3. Komutlar ve JSON sözleşmeleri

- `hooks list [--json]` — tanımları listeler. JSON: `{ hooks: [{ name, file, valid, error, description, event, matcher, command, timeout, harnesses }] }`. Geçersiz dosyalar `valid:false,error` ile listelenir; symlink tanımlar okunmaz.
- `hooks status [--harness <id>] [--json]` — salt-okunur. Hedef harness'lar: varsayılan etkin olanlar, `--harness` verilirse virgülle ayrılmış id'ler. JSON: `{ hooks: [...], harnesses: [{ id, supported, status, configPath, installed, missing, error }] }`; `status` ∈ `ok|partial|missing|invalid|unsupported`. Config bozuk/symlink ise çıkış 1; aksi halde 0.
- `hooks install [ad...] [--harness <id>] [--apply] [--json]` — ad verilmezse tüm geçerli tanımlar; ad verilirse bilinmeyen/geçersiz ad çıkış 1. Varsayılan önizleme; `--apply` yazar. JSON: `{ applied, actions, hooks, done?, failed?, skipped?, stateFile?, stateWritten? }`; action alanları `{ kind, harness, name, event, oldEvent?, file, backup?, error?, reason? }`.
- `hooks remove [ad...] [--harness <id>] [--apply] [--json]` — ad verilmezse geçerli tanımlar + durumdaki kurulu adlar; ad verilirse bulunamayan ad çıkış 1. Durumdaki birebir kayıtları (durum yoksa mevcut tanımdan üretilen birebir kaydı) kaldırır.
- Action türleri: `hooks-add`, `hooks-update`, `hooks-remove`, `hooks-identical`, `hooks-absent`, `hooks-skip-link`, `hooks-config-invalid` (failure), `hooks-unsupported` (skip).

## 4. Sahiplik, durum ve güncelleme

- Hub tarafından kurulan her kayıt, `~/.wise-skill-hub/hooks-state.json` içinde `{ version: 1, installed: { <harness>: { <hook>: { event, entry } } } }` olarak saklanır (`entry` harness'a özgü tam üretilmiş girdi).
- Tanım değişince plan eski `entry`'yi eski event dizisinden (birebir eşleşme varsa) kaldırır ve yenisini ekler (`hooks-update`); iki event aynıysa sıra korunur.
- Aynı girdi config'te zaten varsa `hooks-identical`; `--apply` state'i günceller, config'e dokunmaz.
- `remove` yalnız birebir eşleşen hub girdilerini siler (kullanıcı girdiyi düzenlediyse dokunmaz, `hooks-absent` raporlar). Değişiklik yoksa state dosyası yazılmaz; kurulu kayıt kalmadığında silinir.
- Bozuk/şekli hatalı/symlink state dosyası planı `state-invalid` ile durdurur; hiçbir config yazılmaz.

## 5. Güvenlik ve yedekleme

- Varsayılan önizleme hiçbir dosya yazmaz (state dahil).
- `--apply` sırasında config yeniden symlink kontrolünden geçirilir; symlink hedefe yazılmaz (`hooks-skip-link`).
- Mevcut config ilk değişiklikten önce `~/wise-skill-hub-backup-<tarih>/hooks/<harness>/<dosya>` altına yedeklenir; aynı apply içindeki sonraki değişiklikler aynı yedeği ezmez.
- Config JSON nesnesi olmalı; `hooks` nesne, olay değerleri dizi olmalı; Cursor `version` tanımlıysa `1` olmalı (eksikse yazarken eklenir).
- Yazma hatası `failed` listesine düşer; state yalnız başarılı config yazımları için güncellenir. `hooks-config-invalid` çıkış 1 yapar; `hooks-unsupported`/`hooks-skip-link` çıkışı etkilemez.
- `doctor` geçersiz hook tanımlarını `hook.invalid` error issue'ı ile raporlar; `security scan` hook string değerlerini riskli komut/URL desenleriyle tarar; snapshot kapsamına `hooks/` eklendi.

## 6. Bilinen sınırlar

- `opencode` plugin, `pi` extension ve `copilot` için hook yazıcısı yoktur.
- Codex hook güveni otomatik yazılmaz; kullanıcı `/hooks` ekranından inceleyip güvenmelidir.
- Hook komutu çalıştırılmaz/doğrulanmaz; yalnız şema ve tek satır kuralı doğrulanır. Komutun çalışma dizini harness'a göre değişir; mutlak yol önerilir.
- State dosyası makineye özeldir ve hub'a/export'a dahil edilmez.
