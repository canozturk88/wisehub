'use strict';
// wisehub — doctor / eval / context mesaj parçası (tr/en). src/messages.js tarafından otomatik birleştirilir.
// Ana tabloda zaten var olan doctor.* anahtarları (doctor.header, doctor.issueLine, ...) burada YİNENMEZ:
// parça anahtarları ana tabloyu ezmez. Burada yalnız yeni anahtarlar vardır; {param} yer tutucuları iki dilde aynıdır.

module.exports = {
  en: {
    // --- doctor: makine uyumu bloğu (H15) ---
    'doctor.machineHeader': 'Machine compatibility (not scored):',
    'doctor.machineOk': '  OK — enabled harnesses cover the hub content.',
    // --- doctor: yeni bulgu kodları ---
    'doctor.issue.hook.relative-command': 'Hook command uses a relative path; it may fail when run from another working directory (hooks install refuses relative commands unless explicitly allowed).',
    'doctor.issue.spec.name-length': 'Spec: name must be at most 64 characters (current: {length}).',
    'doctor.issue.spec.name-format': 'Spec: name may only contain lowercase letters, digits and hyphens: "{value}".',
    'doctor.issue.spec.name-hyphens': 'Spec: name must not start or end with a hyphen or contain consecutive hyphens: "{value}".',
    'doctor.issue.spec.description-length': 'Spec: description must be at most 1024 characters (current: {length}).',
    'doctor.issue.spec.compatibility-length': 'Spec: compatibility must be at most 500 characters (current: {length}).',
    'doctor.issue.spec.unknown-field': 'Spec: unknown top-level frontmatter field "{field}" (allowed: name, description, license, compatibility, metadata, allowed-tools).',
    'doctor.issue.spec.version-field': 'Spec: top-level "version" is not part of the Agent Skills spec; move it under metadata (metadata.version).',
    // --- context: bütçe (F01) ---
    'context.header': 'Context budget: {skills} skill(s), {chars} chars ≈ {tokens} tokens ({charsPerToken} chars/token) — budget {limit} tokens{state}',
    'context.over': ' — OVER by {tokens} tokens ({pct}% of budget)',
    'context.within': ' — within budget ({pct}% used)',
    'context.harnessLine': '  {harness}: {skills} skill(s), {chars} chars ≈ {tokens} tokens',
    'context.harnessesNone': '  (no enabled harness)',
    'context.collectionsHeader': 'By collection:',
    'context.collectionLine': '  {collection}: {skills} skill(s), {chars} chars ≈ {tokens} tokens',
    'context.largestHeader': 'Largest descriptions (top {count}):',
    'context.largestLine': '  {name}: {chars} chars ≈ {tokens} tokens',
    'context.violationsHeader': 'Agent Skills limit violations:',
    'context.violationLine': '  {skill}: {field} is {length} characters (limit {limit})',
    'context.violationsNone': 'No name/description limit violations.',
    // --- context: çakışma ---
    'context.collisionsHeader': 'Description collisions: {likely} likely, {possible} possible',
    'context.collisionLine': '  {a} <-> {b} — jaccard {score} ({level})',
    'context.collisionsNone': 'No description collisions found.',
    'context.prefixHint': '  prefix "{prefix}": {count} skill(s) — {skills}',
    // --- context: fitness (F13) ---
    'context.fitnessHeader': 'Fitness: {count} skill(s) — average {average}/100 · grades A:{A} B:{B} C:{C} D:{D} F:{F}',
    'context.fitnessLine': '  {name}: {score}/100 ({grade}) — eval {eval}, doctor {doctor}, freshness {freshness}, usage {usage}',
    'context.fitnessUsageNote': '  (no usage data: usage component is neutral at 50)',
    'context.noSkills': 'No skills found in hub.',
  },
  tr: {
    // --- doctor: makine uyumu bloğu (H15) ---
    'doctor.machineHeader': 'Makine uyumu (puanlanmaz):',
    'doctor.machineOk': '  Tamam — etkin harness\'lar hub içeriğini karşılıyor.',
    // --- doctor: yeni bulgu kodları ---
    'doctor.issue.hook.relative-command': 'Hook komutu göreli yol kullanıyor; başka bir çalışma dizininden çalıştırıldığında başarısız olabilir (hooks install göreli komutları açıkça izin verilmedikçe reddeder).',
    'doctor.issue.spec.name-length': 'Spec: name en fazla 64 karakter olmalı (mevcut: {length}).',
    'doctor.issue.spec.name-format': 'Spec: name yalnız küçük harf, rakam ve tire içerebilir: "{value}".',
    'doctor.issue.spec.name-hyphens': 'Spec: name tire ile başlayamaz/bitmez ve ardışık tire içeremez: "{value}".',
    'doctor.issue.spec.description-length': 'Spec: description en fazla 1024 karakter olmalı (mevcut: {length}).',
    'doctor.issue.spec.compatibility-length': 'Spec: compatibility en fazla 500 karakter olmalı (mevcut: {length}).',
    'doctor.issue.spec.unknown-field': 'Spec: bilinmeyen üst düzey frontmatter alanı "{field}" (izin verilen: name, description, license, compatibility, metadata, allowed-tools).',
    'doctor.issue.spec.version-field': 'Spec: üst düzey "version" Agent Skills spec\'inin parçası değil; metadata altına taşıyın (metadata.version).',
    // --- context: bütçe (F01) ---
    'context.header': 'Context bütçesi: {skills} skill, {chars} karakter ≈ {tokens} token ({charsPerToken} karakter/token) — bütçe {limit} token{state}',
    'context.over': ' — BÜTÇEYİ {tokens} token AŞIYOR (bütçenin %{pct}\'i)',
    'context.within': ' — bütçe içinde (%{pct} kullanıldı)',
    'context.harnessLine': '  {harness}: {skills} skill, {chars} karakter ≈ {tokens} token',
    'context.harnessesNone': '  (etkin harness yok)',
    'context.collectionsHeader': 'Koleksiyona göre:',
    'context.collectionLine': '  {collection}: {skills} skill, {chars} karakter ≈ {tokens} token',
    'context.largestHeader': 'En uzun açıklamalar (ilk {count}):',
    'context.largestLine': '  {name}: {chars} karakter ≈ {tokens} token',
    'context.violationsHeader': 'Agent Skills limit ihlalleri:',
    'context.violationLine': '  {skill}: {field} {length} karakter (limit {limit})',
    'context.violationsNone': 'Name/description limit ihlali yok.',
    // --- context: çakışma ---
    'context.collisionsHeader': 'Açıklama çakışmaları: {likely} olası, {possible} mümkün',
    'context.collisionLine': '  {a} <-> {b} — jaccard {score} ({level})',
    'context.collisionsNone': 'Açıklama çakışması bulunamadı.',
    'context.prefixHint': '  önek "{prefix}": {count} skill — {skills}',
    // --- context: fitness (F13) ---
    'context.fitnessHeader': 'Fitness: {count} skill — ortalama {average}/100 · notlar A:{A} B:{B} C:{C} D:{D} F:{F}',
    'context.fitnessLine': '  {name}: {score}/100 ({grade}) — eval {eval}, doctor {doctor}, tazelik {freshness}, kullanım {usage}',
    'context.fitnessUsageNote': '  (kullanım verisi yok: kullanım bileşeni 50 ile nötr)',
    'context.noSkills': 'Hub\'da skill bulunamadı.',
  },
};
