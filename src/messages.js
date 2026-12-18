'use strict';
// wise-skill-hub — tr/en mesaj tablosu (M1: init, harnesses, config, hub pull).
// Sıfır bağımlılık, Node >= 18.

const MESSAGES = {
  en: {
    'init.configExists': 'Config already exists at {path}; not overwriting it.',
    'init.cloned': 'Hub cloned: {dir}',
    'init.personalUntouched': 'Personal hub detected: {count} personal skill(s) left untouched.',
    'init.plan': 'Plan: {count} action(s)',
    'init.prompt': 'Apply these changes now? [y/N] ',
    'init.declined': 'Declined. Config was written; nothing was synced.',
    'init.done': 'Done: {failed} failed action(s).',
    'init.defaultSetups': 'Suggested setup: {name} (install with "setup install <name>")',
    'init.nextSteps': 'Next: run "wise-skill-hub sync --dry-run" to review, or "wise-skill-hub harnesses" to list harnesses.',
    'init.invalidLang': 'Invalid language "{lang}" (expected "tr" or "en").',
    'init.invalidHarness': 'Invalid harness selection: {message}',
    'init.dirNotEmpty': 'Target directory already exists and is not empty: {dir}',
    'harnesses.header': 'Harnesses:',
    'hubPull.done': 'Hub updated: {root}',
    'hubPull.failed': 'Hub pull failed: {message}',
  },
  tr: {
    'init.configExists': 'Config zaten mevcut: {path}; üzerine yazılmadı.',
    'init.cloned': 'Hub klonlandı: {dir}',
    'init.personalUntouched': 'Kişisel hub algılandı: {count} kişisel skill dokunulmadan bırakıldı.',
    'init.plan': 'Plan: {count} işlem',
    'init.prompt': 'Bu değişiklikler uygulansın mı? [e/H] ',
    'init.declined': 'Vazgeçildi. Config yazıldı; senkron yapılmadı.',
    'init.done': 'Bitti: {failed} işlem başarısız.',
    'init.defaultSetups': 'Önerilen setup: {name} ("setup install <ad>" ile kur)',
    'init.nextSteps': 'Sonraki adım: incelemek için "wise-skill-hub sync --dry-run", harness listesi için "wise-skill-hub harnesses".',
    'init.invalidLang': 'Geçersiz dil "{lang}" ("tr" veya "en" olmalı).',
    'init.invalidHarness': 'Geçersiz harness seçimi: {message}',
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
