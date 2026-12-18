'use strict';
// wise-skill-hub — tr/en mesaj tablosu (M1: init, harnesses, config, hub pull).
// Sıfır bağımlılık, Node >= 18.

const MESSAGES = {
  en: {
    'init.configExists': 'Config already exists at {path}; not overwriting it.',
    'init.cloned': 'Hub cloned: {dir}',
    'init.personalUntouched': 'Personal hub detected: {count} personal skill(s) left untouched. To move them, use export-hub/import-hub or a PR.',
    'init.plan': 'Plan: {count} action(s)',
    'init.prompt': 'Apply these changes now? [y/N] ',
    'init.declined': 'Declined. Config was written; nothing was synced.',
    'init.done': 'Done: {count} action(s) applied across {harnesses} enabled harness(es), {failed} failed.',
    'init.defaultSetups': 'Suggested setup: {name} (install with "setup install <name>")',
    'init.nextSteps': 'Next: restart your harness to pick up the new skills. Run "wise-skill-hub sync --dry-run" to review, or "wise-skill-hub harnesses" to list harnesses.',
    'init.invalidLang': 'Invalid language "{lang}" (expected "tr" or "en").',
    'init.invalidHarness': 'Invalid harness selection: {message}',
    'init.unknownHarness': 'Unknown harness: {unknown} (valid: {valid})',
    'init.invalidHarnessType': 'Harness list must be an array or comma-separated text',
    'init.invalidHubConfig': 'Invalid hub config: {message}',
    'init.dirNotEmpty': 'Target directory already exists and is not empty: {dir}',
    'harnesses.header': 'Harnesses:',
    'hubPull.done': 'Hub updated: {root}',
    'hubPull.failed': 'Hub pull failed: {message}',
  },
  tr: {
    'init.configExists': 'Config zaten mevcut: {path}; üzerine yazılmadı.',
    'init.cloned': 'Hub klonlandı: {dir}',
    'init.personalUntouched': 'Kişisel hub algılandı: {count} kişisel skill dokunulmadan bırakıldı. Taşımak için export-hub/import-hub veya PR kullanın.',
    'init.plan': 'Plan: {count} işlem',
    'init.prompt': 'Bu değişiklikler uygulansın mı? [e/H] ',
    'init.declined': 'Vazgeçildi. Config yazıldı; senkron yapılmadı.',
    'init.done': 'Bitti: {harnesses} etkin harness üzerinde {count} işlem uygulandı, {failed} başarısız.',
    'init.defaultSetups': 'Önerilen setup: {name} ("setup install <ad>" ile kur)',
    'init.nextSteps': 'Sonraki adım: yeni skill\'lerin alınması için harness\'ı yeniden başlat. İncelemek için "wise-skill-hub sync --dry-run", harness listesi için "wise-skill-hub harnesses".',
    'init.invalidLang': 'Geçersiz dil "{lang}" ("tr" veya "en" olmalı).',
    'init.invalidHarness': 'Geçersiz harness seçimi: {message}',
    'init.unknownHarness': 'Bilinmeyen harness: {unknown} (geçerli: {valid})',
    'init.invalidHarnessType': 'Harness listesi dizi veya virgülle ayrılmış metin olmalı',
    'init.invalidHubConfig': 'Geçersiz hub config: {message}',
    'init.dirNotEmpty': 'Hedef dizin zaten var ve boş değil: {dir}',
    'harnesses.header': 'Harness\'lar:',
    'hubPull.done': 'Hub güncellendi: {root}',
    'hubPull.failed': 'Hub pull başarısız: {message}',
  },
};

function t(lang, key, params = {}) {
  const table = MESSAGES[lang] || MESSAGES.en;
  if (!Object.prototype.hasOwnProperty.call(table, key)) {
    throw new Error(`Bilinmeyen mesaj anahtarı: ${key}`);
  }
  const template = table[key];
  const p = params || {};
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(p, name) ? String(p[name]) : match
  );
}

module.exports = { MESSAGES, t };
