# Skill Doctor — Tasarım

**Tarih:** 2026-12-18
**Durum:** Onaylandı (kullanıcı)
**Yol haritası:** Quality katmanı 1/9 — Skill Doctor (+ hafif Compatibility + `harnesses --json`)

## Amaç

Hub içeriğinin (skill, agent, MCP tanımı, setup) sağlığını ve kalitesini tek komutla, statik ve çevrimdışı olarak denetlemek:

- `wisehub doctor [--strict] [--json]`
- `wisehub harnesses --json` (makine-okunur uyumluluk matrisi)

Kullanıcıya "hub'ımda bozuk/eksik/çelişkili ne var?" sorusunun yanıtını kanıtla (kod + önem + ad) verir; CI ve ajanlar için kararlı bir `--json` sözleşmesi sunar.

## Kapsam

**Dahil:** hub kökündeki `skills/`, `agents/`, `mcp/`, `setups/` içeriği; config–harness uyumu; skor/grad; insan-okur ve JSON çıktı; exit kodları; `en`/`tr` mesajlar.

**Hariç (sonraki adımlar):** güvenlik/risk taraması (Security Scanner), canlı MCP bağlantı testi (`mcp doctor --live`), otomatik düzeltme (`--fix`), versioning/dependency, proje profilleri, registry.

## Tasarım kararları

1. **Toleranslı frontmatter parser (gerçek veri bulgusu):** Kullanıcının hub'ındaki 96 skill'in 22'si çok satırlı YAML kullanıyor (`description: >`, `description:` + girintili devam satırı, `allowed-tools:` listesi). `parseAgentMarkdown`'ın basit `key: value` parser'ı bunları reddeder. Doctor kendi toleranslı parser'ını kullanır: `--- ... ---` bloğu; sütun 0'daki `key: value` satırları; satır içi tek/çift tırnaklı skalar; `>`/`|` (ve `>-`/`|-`) blok skalar; girintili devam satırları ve `- item` listeleri (bilinmeyen anahtarlar yok sayılır, sadece `name` ve `description` çıkarılır; gövde ikinci `---` sonrası). Frontmatter bloğu yok/kapanmamışsa `skill.invalid-frontmatter`.
2. **Issue modeli (ortak, sonraki Scanner/MCP Doctor için de kullanılacak):**
   `{ severity: 'error'|'warn'|'info', code: string, scope: 'skill'|'agent'|'mcp'|'setup'|'hub'|'harness', name: string|null, message: string }`
   Kodlar stabil İngilizce; `message` etkin dile (`lang`) göre `messages.js` üzerinden yerelleştirilir. Sıralama: severity (error→warn→info), sonra scope, name, code.
3. **Skor/grad:** `score = max(0, 100 - 10*errors - 3*warnings - min(infos, 5))`; grad `A≥90, B≥80, C≥70, D≥60, aksi F`. Deterministik; subjektif değil. Bilgi bulguları en fazla 5 puan düşürür (v1.16.0).
4. **Exit kodları:** `errors > 0` → 1; `--strict` ve `warnings > 0` → 1; aksi halde 0. `info` asla başarısız etmez. `--json` modunda stdout yalnız JSON içerir.
5. **Statik / salt-okunur / offline:** hiçbir dosya yazılmaz; `.env*` okunmaz; ağ yok; symlink'li hub öğeleri `lstat` ile symlink olarak atlanır (doctor onları denetlemez; sync/install zaten korur).
6. **`harnesses --json`:** mevcut `harnesses` metin çıktısı değişmez; `--json` ile `resolveHarnesses` sonuç dizisi JSON basılır (id, label, enabled, detected, custom, skillsDir, agentsDir, mcp).
7. **Doküman/dil:** yeni komutlar `messages.js` tr/en kullanır; README/SKILL iki dilli güncellenir.

## Kontroller

| Kod | Önem | Kapsam | Kural |
|---|---|---|---|
| `skill.missing-skill-md` | error | skill | Skill klasöründe `SKILL.md` yok |
| `skill.invalid-frontmatter` | error | skill | Frontmatter bloğu yok / kapanmamış / parse edilemiyor |
| `skill.missing-name` | error | skill | `name` boş/eksik |
| `skill.missing-description` | error | skill | `description` boş/eksik (blok skalar dahil) |
| `skill.name-mismatch` | warn | skill | Frontmatter `name` klasör adıyla farklı |
| `skill.broken-reference` | warn | skill | `SKILL.md` içindeki relative markdown link/görsel hedefi ya da `./`, `references/`, `scripts/`, `assets/`, `templates/` gibi relative kod-yolu token'ı skill dizininde yok; çitli kod blokları, `URL`/`PATH` gibi yer tutucu hedefler, tablo satırı kod aralıkları, `e.g.`/`for example`/`example`/`örnek` içeren örnek satırları ve `...`/`/` ile biten token'lar yok sayılır (v1.16.0 false-positive filtresi) |
| `skill.duplicate` | warn | skill | İki skill klasörü birebir aynı içerik (`dirHash` eşit); her ikisi için birer issue |
| `skill.unused-file` | info | skill | Skill dizinindeki `SKILL.md` dışı bir dosyanın relative yolu `SKILL.md` metninde hiç geçmiyor |
| `skill.empty-body` | warn | skill | Frontmatter sonrası gövde boş |
| `agent.invalid` | error | agent | `agents/*.md` doğrulanamadı (frontmatter/name/description) |
| `agent.name-mismatch` | warn | agent | Agent `name`'i dosya adıyla farklı |
| `mcp.invalid` | error | mcp | `mcp/*.json` okunamadı ya da `stripMcpDef` geçersiz (command/url yok vb.) |
| `setup.invalid` | error | setup | `setups/*.json` şeması geçersiz (ad dosya adıyla eşleşmiyor vb.) |
| `setup.missing-skill` / `setup.missing-agent` / `setup.missing-mcp` | error | setup | Setup'ın işaret ettiği öğe hub'da yok |
| `setup.missing-description` | warn | setup | `description` boş |
| `setup.missing-recommended-by` | warn | setup | `recommendedBy` boş/null |
| `setup.untagged` | warn | setup | `tags` boş |
| `hub.no-harness-enabled` | warn | hub | Etkin harness yok |
| `harness.agent-unsupported` | warn | harness | Hub'da agent tanımı var ama etkin harness'ların hiçbirinde `agentsDir` yok |
| `harness.mcp-unsupported` | warn | harness | Hub'da MCP tanımı var ama etkin harness'ların hiçbirinde JSON MCP desteği yok |

**Notlar:**
- Broken-reference sezgiseli: `http(s)://`, `mailto:`, `#anchor`, mutlak yollar, glob/şablon karakteri (`*?{}<>$`) içeren hedefler ve skill dizini dışına çıkan (`..`) relative yollar atlanır; `\` → `/` normalize edilir. Yanlış pozitif riski nedeniyle `warn`.
- Unused-file: gizli dosyalar (`.`) atlanır; bir dosyanın herhangi bir üst klasörü metinde geçiyorsa "kullanılıyor" sayılır. `info`.
- Duplicate: `dirHash` (sync.js) kullanılır; aynı hash'e sahip her skill için bir `skill.duplicate` issue'su (message diğer adı içerir).
- `SKILL.md` dışındaki dosyalar (agent/mcp/setup) yalnız ilgili uzantıda taranır; bozuk JSON/parse hataları ilgili `*.invalid` issue'suna dönüşür, doctor çökmez.

## Çıktı

`--json` (stdout yalnız JSON):
```json
{
  "score": 82,
  "grade": "B",
  "summary": { "errors": 1, "warnings": 4, "infos": 2, "skills": 12, "agents": 3, "mcp": 2, "setups": 2 },
  "issues": [
    { "severity": "warn", "code": "skill.broken-reference", "scope": "skill", "name": "postgres", "message": "..." }
  ]
}
```

İnsan-okur çıktı: başlık + hub yolu/özet sayaçları + her issue için `✗/⚠/ℹ [code] scope/name — message` satırı + `Health: <score>/100 (<grade>)` özeti (`messages.js` anahtarlarıyla en/tr).

## Modüller / dosyalar

- `src/doctor.js` — `parseSkillFrontmatter(text)`, `runDoctor({ resolved, env }) → { score, grade, summary, issues }`, `cmdDoctor({ resolved, strict, json, log }) → number`.
- `src/init.js` — `cmdHarnesses({ resolved, json, log })` (`--json` desteği).
- `wisehub.js` — `VALUE_FLAGS`/`RESOLVED_COMMANDS`/HELP/main (`doctor`, `harnesses --json`), export'lar.
- `src/messages.js` — `doctor.*` anahtarları en+tr.
- `test/doctor.test.js`, `test/cli.test.js` eklemeleri.
- `README.md`, `README.tr.md`, `skill/wisehub/SKILL.md`, `SKILL.tr.md`, `docs/report*.md` güncellemeleri.

## Test odağı

- Gerçek dünya frontmatter biçimleri: tek satır, tek/çift tırnaklı, `>` / `|` blokları, girintili devam, listeler; CRLF/BOM.
- Her issue kodunun en az bir pozitif testi; temiz hub'da 0 issue / score 100 / grade A / exit 0.
- `--strict` warn → exit 1; `--json` saf JSON + sözleşme alanları; skor/grad sınırları.
- Broken-reference yanlış pozitif korumaları (URL, anchor, glob, `..`).
- Symlink'li hub öğesi atlanır; bozuk dosyalar çökertmez; `.env` okunmaz.
- `harnesses --json` sözleşmesi + mevcut metin çıktının korunması.
