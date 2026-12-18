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
    'setup.list.row': '{name} [{source}]{recommended} | tags: {tags} | skills: {skills} agents: {agents} mcp: {mcp} | {description}',
    'setup.list.recommendedBy': ' (recommended by {name})',
    'setup.warn.invalid-setup': 'Warning: invalid setup {name} ({source}): {detail}',
    'setup.warn.invalid-source': 'Warning: invalid setup source "{source}" skipped.',
    'setup.warn.source-not-cached': 'Warning: source "{source}" is not cached yet; run "wise-skill-hub setup list --refresh".',
    'setup.warn.duplicate-setup': 'Warning: duplicate setup "{name}" from source "{source}" skipped (earlier source wins).',
    'setup.refresh.failed': 'Warning: source "{name}" refresh failed: {detail}',
    'setup.publish.fileMissing': 'Setup file not found: {path}',
    'setup.publish.invalid': 'Invalid setup file: {message}',
    'setup.publish.identical': 'Setup "{name}" is already identical in hub: {target}',
    'setup.publish.backedUp': 'Existing setup backed up: {backup}',
    'setup.publish.done': 'Setup published: {target}',
    'setup.publish.gitHint': 'Commit it with git: git -C {hubRoot} add setups/{file}',
    'setup.notFound': 'Setup not found: {name}',
    'setup.previewHint': 'Preview only — nothing was written. Apply with: wise-skill-hub setup install {name} --apply',
    'setup.show.header': 'Setup: {name} [{source}]',
    'setup.show.description': 'Description: {description}',
    'setup.show.recommendedBy': 'Recommended by: {name}',
    'setup.show.tags': 'Tags: {tags}',
    'setup.show.source': 'Source: {source}',
    'setup.show.sourceUrl': 'Source URL: {url}',
    'setup.show.items': 'Items: {skills} skill(s), {agents} agent(s), {mcp} MCP server(s)',
    'setup.show.mcpSourceUrl': '  MCP {name}: {url}',
    'setup.show.actions': 'Actions:',
    'setup.action': '  {icon} {kind}{harness} {name}{detail}',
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
    'setup.list.row': '{name} [{source}]{recommended} | etiketler: {tags} | skill: {skills} agent: {agents} mcp: {mcp} | {description}',
    'setup.list.recommendedBy': ' ({name} önerdi)',
    'setup.warn.invalid-setup': 'Uyarı: geçersiz setup {name} ({source}): {detail}',
    'setup.warn.invalid-source': 'Uyarı: geçersiz setup kaynağı "{source}" atlandı.',
    'setup.warn.source-not-cached': 'Uyarı: "{source}" kaynağı henüz önbellekte yok; "wise-skill-hub setup list --refresh" çalıştırın.',
    'setup.warn.duplicate-setup': 'Uyarı: "{name}" setup\'ı "{source}" kaynağında yineleniyor; atlandı (önceki kaynak kazanır).',
    'setup.refresh.failed': 'Uyarı: "{name}" kaynağı yenilenemedi: {detail}',
    'setup.publish.fileMissing': 'Setup dosyası bulunamadı: {path}',
    'setup.publish.invalid': 'Geçersiz setup dosyası: {message}',
    'setup.publish.identical': '"{name}" setup\'ı hub\'da zaten aynı: {target}',
    'setup.publish.backedUp': 'Mevcut setup yedeklendi: {backup}',
    'setup.publish.done': 'Setup yayınlandı: {target}',
    'setup.publish.gitHint': 'Git ile işleyin: git -C {hubRoot} add setups/{file}',
    'setup.notFound': 'Setup bulunamadı: {name}',
    'setup.previewHint': 'Yalnızca önizleme — hiçbir şey yazılmadı. Uygulamak için: wise-skill-hub setup install {name} --apply',
    'setup.show.header': 'Setup: {name} [{source}]',
    'setup.show.description': 'Açıklama: {description}',
    'setup.show.recommendedBy': 'Öneren: {name}',
    'setup.show.tags': 'Etiketler: {tags}',
    'setup.show.source': 'Kaynak: {source}',
    'setup.show.sourceUrl': 'Kaynak URL: {url}',
    'setup.show.items': 'İçerik: {skills} skill, {agents} agent, {mcp} MCP sunucusu',
    'setup.show.mcpSourceUrl': '  MCP {name}: {url}',
    'setup.show.actions': 'İşlemler:',
    'setup.action': '  {icon} {kind}{harness} {name}{detail}',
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
