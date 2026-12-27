# wisehub — Kalan İşler / Sonraki Oturum Planı

**Tarih:** 2026-12-25
**Sürüm:** 1.19.2 (npm + GitHub Release + Pages yayında) · **Dal:** `work/1.20-review-followups` → 1.20.0 hazır (552 test: 551 geçiyor, 1 atlandı; bkz. `docs/reviews/2026-12-25-design-review.md`)

## Mevcut Durum (özet)

- npm: `wisehub@1.19.2` yayında, `latest` = `1.19.2`, maintainer `wisebittech`.
- GitHub Release: `v1.19.2` (Latest); Pages: `https://canozturk88.github.io/wisehub/` (`v1.19.2`).
- CI: push/PR Ubuntu + Windows × Node 22/24/26 (6/6 yeşil); macOS Intel testi manuel `workflow_dispatch`.
- Testler: **344/344**.
- Hub: **19 koleksiyon kaynağı kontrol edildi, 0 outdated, 0 hata**.
- Doctor: **A (92)**, 0 error, 1 warning (`hangisee-eventbus` → `references/events.md` eksik).
- `wisehub` skill’i `1.19.2` ile eşitlendi; katalog `sourceVersion` = `1.19.2`.
- BMAD Method: `7.3.0` (27 skill güncellendi, 14 yerel skill arşivde yok / dokunulmadı).
- Marketing Skills: `2.14.65` güncellendi.
- Agent Browser: CLI `0.45.1` güncellendi, Chrome `159.0.8154.112` kuruldu.
- Yedekler: `C:\Users\Can\wise-skill-hub-backup-2026-12-25\...`
- Hub verisi repo dışındadır: `~/.agents/catalog.json` (81 kayıt), skill’ler `~/.agents/skills/`.

## Kalan İşler

### 1. Güvenlik — yüksek öncelik (kullanıcı aksiyonu)

- [ ] Sohbete yapıştırılan npm access token’ını **npmjs.com → Access Tokens** üzerinden revoke et.
- [ ] İleride publish gerekirse yeni granular token oluştur; token’ı sohbete yazma, `.npmrc`’e kullanıcı eklesin.
- Not: Publish sırasında token geçici npm config dosyasıyla kullanıldı ve silindi; yine de token ifşa olduğu için revoke önerilir.

### 2. BMAD v7.3.0’da bulunmayan 14 yerel skill

Bunlar BMAD v7.3.0 arşivinde yok; kullanıcı onayıyla temizlenebilir/migrate edilebilir:

- [ ] `bmad-ingest` → v7.3.0’da **`bmad-distill`** olarak yeniden adlandırılmış (aynı iş: transcript/thread/not çıkarma). Eski `bmad-ingest` kaldırılıp `bmad-distill` eklenebilir. 1.20.0 ile `collection update <ad> --add-new` arşivde yerelde olmayan skill’leri de ekler (`status: 'draft'` katalog girdisiyle); yeniden adlanma için `staleness`/`suggestions` ipuçları raporlanır.
- [ ] 10 × `bmad-cis-*` (eski v6 Creative Intelligence Suite kalıntıları; v7.3.0 core deposunda yok):
  - `bmad-cis-agent-brainstorming-coach`
  - `bmad-cis-agent-creative-problem-solver`
  - `bmad-cis-agent-design-thinking-coach`
  - `bmad-cis-agent-innovation-strategist`
  - `bmad-cis-agent-presentation-master`
  - `bmad-cis-agent-storyteller`
  - `bmad-cis-design-thinking`
  - `bmad-cis-innovation-strategy`
  - `bmad-cis-problem-solving`
  - `bmad-cis-storytelling`
- [ ] `bmad-qa-generate-e2e-tests` → upstream’den kaldırılmış; E2E rehberi artık `bmad-agent-dev` içinde. Kaldırılabilir.
- [ ] 2 × `source-command-bmad-core-tasks-*` (`index-docs`, `shard-doc`) → kullanıcının yerel migrated wrapper’ları; upstream’de yok, kullanılıyorsa kalsın.

### 3. `hangisee-eventbus` doctor uyarısı

- [ ] `~/.agents/skills/hangisee-eventbus/SKILL.md` satır 76 `hangisee-api → references/events.md` referansı veriyor; dosya yok.
- [ ] Hangisee kod tabanındaki integration event tanımlarından gerçek `references/events.md` taslağı çıkarılıp onayla yazılabilir; ya da referans mevcut doğru dokümana çevrilebilir.
- Bu düzelince doctor 0 warning / A(92+) olur.

### 4. Kaynağı belirsiz kalan 14 skill (opsiyonel)

Public repo/kaynak adresi bulunamadı; net URL verilirse `catalog.json`’a eklenir:

- 9 × şirket içi `hangisee-*` (`api`, `data`, `eventbus`, `frontend`, `mobile`, `security`, `signalr`, `storage`, `testing`)
- 3 × Orca stub (`orca-cli`, `orca-computer-use`, `orchestration`)
- `software-architecture` (kaynak `community`; canonical repo belirsiz)
- `reddit-search-api` (reddapi.dev API referansı; public GitHub repo yok)

### 5. Opsiyonel geliştirmeler (şart değil)

- [ ] Dashboard’a **token/2FA korumalı Apply butonu** eklemek; şu an dashboard salt-okunur, apply CLI’dan:
  `wisehub collection update "<ad>" --apply`
- [ ] `collection update` akışına **alias / sourcePath** eşlemesi eklemek: `~/.agents/skills/wise-skill-hub` klasörü repo’daki `skill/wisehub` ile eşleşmiyor (şu an her sürümde elle eşitleniyor). Örn. `catalog.json` `sourcePath` alanı veya eşleme tablosu.
- [x] `collection update`’e **yeni skill ekleme** desteği (ör. `bmad-distill`) veya ayrı bir `collection add` akışı. → 1.20.0: `collection update --add-new` ve `collection add <owner/repo>` (önizleme + yedekli/günlüklü apply); geri alma `collection update --restore`.
- [ ] `npm` paketinde `0.0.0-stage` placeholder versiyonu görünüyor (npm staged publishing ilk yayında otomatik oluşturdu); `latest` doğru `1.19.2`. Sorun değil, gerekirse npm desteğiyle temizlenebilir.
- [ ] Ara sürümler için (1.17.2–1.19.1) ayrı GitHub Release açılmadı; sadece `v1.19.2` Latest olarak açıldı. Tarihsel istenirse eklenebilir.

## Hızlı Komutlar

```bash
# Durum
wisehub check
wisehub doctor --json
wisehub version --json

# Koleksiyon önizleme / uygulama
wisehub collection update "Marketing Skills"          # önizleme
wisehub collection update "Marketing Skills" --apply  # yedekle + uygula

# Hub senkronu / rapor
wisehub sync
wisehub report
```

## Önemli Yollar

- Repo: `C:\Projects\wise-skill-hub`
- Hub (legacy): `C:\Users\Can\.agents`
- Katalog: `C:\Users\Can\.agents\catalog.json`
- Yedekler: `C:\Users\Can\wise-skill-hub-backup-2026-12-25\`
  - `collections\bmad-code-org-BMAD-METHOD\` (BMAD 27 skill yedeği)
  - `collections\coreyhaines31-marketingskills\` (Marketing yedeği)
  - `collections\canozturk88-wisehub\` (wisehub skill yedeği)
  - `collections\catalog-updates\` (catalog JSON yedekleri)
