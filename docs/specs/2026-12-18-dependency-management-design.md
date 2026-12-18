# Dependency Management + Version — Tasarım

**Tarih:** 2026-12-18
**Durum:** Onaylandı (revize yol haritası — kalite katmanı 5/9)
**Yol haritası:** Quality katmanı — Dependency Management (hafif `version` adımı + `deps` bağımlılık bildirimleri/denetimi)

## Amaç

Hub skill'lerinin dış bağımlılıklarını (diğer skill'ler, agent'lar, MCP sunucuları, PATH komutları, ortam değişkeni adları) isteğe bağlı `deps.json` dosyalarıyla bildirmesini sağlamak; bu bildirimleri doğrulamak, eksikleri/döngüleri raporlamak, geçişli bağımlılık ağacını çözmek ve CLI'nın hub'ın istediği en düşük sürümle uyumluluğunu kontrol etmek:

- `wise-skill-hub version [--json]`
- `wise-skill-hub deps list [--json]`
- `wise-skill-hub deps check [--strict] [--json]`
- `wise-skill-hub deps tree <skill> [--json]`

Statik/çevrimdışı, sıfır bağımlılık; kullanıcı ev dizinine yazmaz, hiçbir şey kurmaz/çalıştırmaz. `deps check` yalnız `PATH`'te komut varlığına bakar ve ortam değişkenlerinin **adını** kontrol eder; değerleri asla okumaz/yazdırmaz.

## Kapsam

**Dahil:** `deps.json` şeması/doğrulaması (`version: 1`), hub envanteri (skills/agents/mcp), eksik referanslar, skill→skill döngüleri, PATH komut kontrolü, env adı varlık kontrolü, `--strict`/`--json`, geçişli `deps tree`, `version` komutu + `hub.json` `minCliVersion` (basit `X.Y.Z` semver karşılaştırması), tr/en mesajlar, dokümanlar.

**Hariç:** otomatik kurulum/çalıştırma, paket yöneticisi entegrasyonu, semver aralıkları (`^`, `~`, `>=`), agent'ların bağımlılık bildirmesi (agent'lar hedef olabilir), setup bağımlılık çözümü (setup referansları `doctor` kapsamında), dış servis çağrıları, ortam değişkeni **değeri** okuma/yazdırma.

## Tasarım kararları

1. **Bildirim dosyası:** `skills/<skill>/deps.json` (opsiyonel). JSON seçildi (sıfır bağımlılık, YAML parser yok). Şema:
   ```json
   {
     "version": 1,
     "skills": ["other-skill"],
     "agents": ["reviewer"],
     "mcp": ["pgbot"],
     "commands": ["gh", "jq"],
     "env": ["GITHUB_TOKEN"]
   }
   ```
   - `version` zorunlu ve `1` olmalı; bilinmeyen alanlar reddedilir.
   - `skills`/`agents`/`mcp`: isim doğrulaması `setups.isValidName` (`^[a-z0-9][a-z0-9._-]*$`, `..` yasak); `commands`: `^[A-Za-z0-9][A-Za-z0-9._+-]*$`; `env`: `^[A-Za-z_][A-Za-z0-9_]*$`.
   - Alanlar dizi olmalı (yoksa `[]`); elemanlar tekilleştirilir ve alfabetik sıralanır. Geçersizlik `validateDeps` tarafından `{ ok:false, error }` döner.
2. **`validateDeps(raw)` → `{ ok:true, deps } | { ok:false, error }`:** normalize edilmiş `{ version:1, skills, agents, mcp, commands, env }`.
3. **`collectDeps({ resolved })` → `[{ skill, file, valid, deps, error }]`:** `skills/` altındaki gizli olmayan, symlink olmayan skill dizinlerinde `deps.json` aranır (sıralı). `deps.json` yolu okunmadan önce `lstat` ile denetlenir; symlink/junction veya düzenli dosya olmayan (`!isFile()`) `deps.json` dosyaları tamamen atlanır, hiç açılmaz/okunmaz ve listeye/`declarations`'a girmez. `deps.json` olmayan skill'ler listeye girmez. `file` = `skills/<skill>/deps.json` (POSIX). Geçersiz JSON/şema → `valid:false, deps:null, error`.
4. **`checkDeps({ resolved, env = process.env, platform = process.platform, commandExists } = {})` → `{ summary: { skillsChecked, declarations, errors, warnings }, issues, ok }`:**
   - Hub envanteri: skill'ler (`skills/` dizinleri), agent'lar (`agents/*.md`, ad = taban ad), MCP'ler (`mcp/*.json`, ad = taban ad); gizli/symlink öğeler atlanır.
   - Issue: `{ severity: 'error'|'warn', code, skill, target, message }` — `message` etkin dile göre (`messages.js` `deps.msg.*`).
   - Kontroller: geçersiz `deps.json` → `deps.invalid` (error); eksik skill/agent/MCP → `deps.missing-skill` / `deps.missing-agent` / `deps.missing-mcp` (error); PATH'te bulunamayan komut (`mcp-doctor.resolveExecutable`, `{ env, platform }`) → `deps.command-not-found` (warn); değeri boş/olmaya ortam değişkeni (`typeof env[name] === 'string' && env[name].trim() !== ''` değilse) → `deps.env-missing` (warn). `commandExists(cmd, env, platform)` enjekte edilebilir; varsayılan `resolveExecutable`.
   - Döngü: yalnız hub'da var olan skill'ler arası kenarlar; deterministik DFS; döngü en küçük isimden başlayacak şekilde döndürülür, kapanış elemanı tekrar eder (`['beta','gamma','beta']` → `target: 'beta -> gamma -> beta'`); tekilleştirilir; her döngü `deps.cycle` (error, `skill = cycle[0]`).
   - `summary.skillsChecked` taranan hub skill dizini sayısı; `declarations` geçerli `deps.json` sayısı; `errors`/`warnings` issue sayıları; `ok = errors === 0`.
   - Sıralama: error önce warn; sonra `skill`, `code`, `target` (null → ''), `message` (alfabetik).
5. **`depsTree({ resolved, skill })` → `{ skill, skills, agents, mcp, commands, env, missing, cycles, invalid, ok }`:**
   - `skill` hub'da yoksa veya geçersiz isimse `DEPS_NOT_FOUND` throw eder (yol güvenliği: `isValidName` kontrolü; `../` gibi değerler asla path'e girmez).
   - Kök skill (deps.json yoksa boş bağımlılık) ve ulaşılan diğer hub skill'leri gezinilir; skill bağımlılıkları post-order (bağımlılıklar önce) tekilleştirilmiş `skills` listesine eklenir (kök hariç).
   - Ulaşılan tüm skill'lerin `agents`/`mcp`/`commands`/`env` bildirimleri birleştirilip sıralanır; hub'da olmayan agent/MCP/skill hedefleri `missing: [{ from, type: 'skill'|'agent'|'mcp', name }]` (from, type, name sıralı).
   - Döngüler `cycles: [[...]]` (kanonik, tekilleştirilmiş, sıralı); geçersiz deps.json'lı ulaşılan skill'ler `invalid: [{ skill, error }]` (sıralı). `ok = missing.length === 0 && cycles.length === 0 && invalid.length === 0`.
   - Eksik skill'lere (hub'da olmayan) geçilmez; kendi deps.json'u yoksa yaprak sayılır.
6. **`deps.json` gizliliği:** `deps.json` yalnız adlar içerir; `checkDeps` env değerlerini okumaz/yazdırmaz, hata mesajlarında yalnız değişken adı/komut adı/hub adı geçer.
7. **Sürüm adımı:**
   - `package.json` `version` okunur (`readPackageInfo`; okunamazsa `0.0.0` fallback).
   - `parseSemver(v)` → `[major,minor,patch]` veya `null` (yalnız `^\d+\.\d+\.\d+$`); `compareSemver(a,b)` → `-1|0|1` veya geçersizse `null`.
   - `getVersionInfo({ resolved })` → `{ name: 'wise-skill-hub', version, node: process.version, hub: { minCliVersion, compatible } }`:
     - `hub.json` içinde `minCliVersion` yoksa/null ise `minCliVersion: null, compatible: true`.
     - Varsa ham değer string ise aynen, değilse JSON temsili `minCliVersion`; `compatible` yalnız geçerli semver, CLI sürümü geçerli ve `compareSemver(cli, min) >= 0` ise `true`.
8. **Komut sözleşmeleri:**
   - `cmdVersion({ resolved, json, log }) → number`: JSON `getVersionInfo` çıktısı (tek `log(JSON.stringify(..., null, 2))`); insan `version.line` (`wise-skill-hub {version} (Node {node})`) + `minCliVersion` varsa uygun mesaj (`version.hubCompatible` / `version.hubIncompatible` / `version.hubInvalidRequirement`). Exit: `compatible ? 0 : 1`.
   - `cmdDepsList({ resolved, json, log }) → 0`: JSON `{ declarations }` (`collectDeps` çıktısı); insan boşsa `deps.listEmpty`, değilse `deps.listHeader` + geçerli için `deps.listRow` (boş alanlar `-`), geçersiz için `deps.listInvalidRow`.
   - `cmdDepsCheck({ resolved, strict, json, log, env, platform, commandExists }) → number`: JSON `checkDeps` sonucu; insan `deps.header`, issue yoksa `deps.noIssues`, her issue `deps.issueLine` (`icon`: error `✗`, warn `⚠`), `deps.summary`. Exit: `errors > 0 || (strict && warnings > 0) ? 1 : 0`.
   - `cmdDepsTree({ skill, resolved, json, log, errorLog }) → number`: `DEPS_NOT_FOUND` → `deps.notFound` + 1; JSON `depsTree` sonucu; insan `deps.treeHeader`, 5 alan satırı (`deps.treeField` + `deps.field.*`, boş `-`), `missing`/`cycles`/`invalid` satırları (`deps.treeMissing`/`deps.treeCycle`/`deps.treeInvalid`). Exit: `ok ? 0 : 1`.

## Modüller

- `src/deps.js` — sabitler + `validateDeps`, `collectDeps`, `checkDeps`, `depsTree`, `cmdDepsList`, `cmdDepsCheck`, `cmdDepsTree`.
- `src/version.js` — `readPackageInfo`, `parseSemver`, `compareSemver`, `getVersionInfo`, `cmdVersion`.
- `src/messages.js` — `version.*` ve `deps.*` anahtarları en+tr.
- `wise-skill-hub.js` — re-export'lar (Task 1); `version` + `deps` CLI wiring, `RESOLVED_COMMANDS`, HELP_EN/HELP_TR (Task 2).
- `test/deps.test.js`, `test/version.test.js`, `test/cli.test.js` eklemesi; README/README.tr, SKILL.md/SKILL.tr.md, docs/report.md/report.tr.md.

## Test odağı

1. **Şema + normalizasyon:** `validateDeps` geçerli/geçersiz örnekler (version eksik/yanlış, bilinmeyen alan, hatalı isim/env/komut, dizi olmayan alan); dedupe + sıralama; `collectDeps` sıralı ve geçersiz JSON'u raporlar.
2. **Gizlilik:** `checkDeps` env değerini çıktıya/JSON'a asla yazmaz; yalnız env adı ve komut adı geçer.
3. **Referans + döngü:** eksik skill/agent/mcp, skill→skill döngüsü (kanonik `beta -> gamma -> beta`), bozuk deps.json; `ok:false`, exit 1.
4. **`--strict` + exit:** yalnız uyarılarda (eksik komut/env) default exit 0, `--strict` exit 1; `deps tree` eksik/döngü/bozukta exit 1; `deps tree` bilinmeyen skill 1.
5. **Geçişli ağaç:** post-order `skills`, birleştirilmiş/sıralı agents/mcp/commands/env, eksik hedef `{from,type,name}`, `../evil` reddi.
6. **Sürüm:** semver parse/compare; `minCliVersion` yok/uyumlu/uyumsuz/geçersiz → JSON alanları + exit 0/1; human mesajlar.
7. **CLI:** `version --json`, `deps list/check/tree --json`, `--strict`, usage/help, eksik argüman.
