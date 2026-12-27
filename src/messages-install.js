'use strict';
// wisehub — setup install/uninstall/publish + init + profile/project apply mesaj parçası (en + tr).
// Her anahtar iki dilde de aynı yer tutucuları taşır (test/messages.test.js parity denetler).
// Ana tabloda (messages.js) zaten var olan anahtarlar burada tekrar tanımlanmaz.

module.exports = {
  en: {
    // --- setup install (H05/I1, I8) ---
    'setup.warn.source-symlink': 'Warning: nested symlink(s) inside source skill "{name}" are not copied into the hub: {paths}',
    'setup2.journal': 'Undo record: {id} ({file})',
    'setup2.journalFailed': 'Warning: undo journal could not be written ({error}).',
    // --- setup uninstall (F04/I5) ---
    'setup2.uninstall.previewHint': 'Preview only — nothing was removed. Apply with: wisehub setup uninstall {name} --apply',
    'setup2.uninstall.applied': 'Uninstalled {name}: {done} removed, {failed} failed, {skipped} skipped.',
    'setup2.uninstall.lockUpdate': 'Lock entries removed: {names}',
    'setup2.uninstall.detail.modified': ': modified since install',
    'setup2.uninstall.detail.unknown': ': no content fingerprint recorded',
    'setup2.uninstall.detail.env': ': unset env {vars}',
    'setup2.uninstall.detail.foreign': ': owned by {source}',
    'setup2.uninstall.detail.reason': ': {reason}',
    'setup2.uninstall.detail.error': ': {error}',
    // --- setup publish (H14/I4) ---
    'setup2.publish.previewCreate': 'Would create: {target}',
    'setup2.publish.previewOverwrite': 'Would overwrite: {target}',
    'setup2.publish.changeHeader': 'Changes vs. hub:',
    'setup2.publish.changeField': '  {field}: {before} -> {after}',
    'setup2.publish.noFieldChanges': '  (no field changes)',
    'setup2.publish.previewHint': 'Preview only — nothing was written. Apply with: wisehub setup publish {file} --apply',
    'setup2.publish.writeFailed': 'Publish failed: {message}',
    'setup2.publish.securityBlocked': 'Publish blocked: static security scan found {high} high / {medium} medium finding(s) (security-blocked).',
    'setup2.publish.securityFinding': '  {severity} {code} ({field})',
    'setup2.publish.securityLow': 'Warning: {low} low-severity security finding(s):',
    'setup2.publish.securityClean': 'Security scan: clean ({scanned} value(s) scanned).',
    // --- init (H08/I3) ---
    'init2.declined': 'Declined. Nothing was left behind; rolled back: {items}.',
    'init2.rolledBack.config': 'config removed',
    'init2.rolledBack.hub': 'hub clone removed',
    'init2.rolledBack.dir': 'empty ~/.wise-skill-hub removed',
    'init2.dryRun.header': 'Dry run — nothing is cloned or written.',
    'init2.dryRun.mode': 'Mode: {mode}',
    'init2.dryRun.hub': 'Hub directory: {dir}',
    'init2.dryRun.config': 'Config path: {path}',
    'init2.dryRun.harnesses': 'Harnesses: {list}',
    'init2.dryRun.defaultSetups': 'Default setups: {list}',
    'init2.dryRun.none': '(none)',
    'init2.defaultSetupNames': 'Default setups: {list}',
  },
  tr: {
    // --- setup install (H05/I1, I8) ---
    'setup.warn.source-symlink': 'Uyarı: kaynak skill "{name}" içindeki iç symlink(ler) hub\'a kopyalanmadı: {paths}',
    'setup2.journal': 'Geri alma kaydı: {id} ({file})',
    'setup2.journalFailed': 'Uyarı: geri alma günlüğü yazılamadı ({error}).',
    // --- setup uninstall (F04/I5) ---
    'setup2.uninstall.previewHint': 'Yalnızca önizleme — hiçbir şey kaldırılmadı. Uygulamak için: wisehub setup uninstall {name} --apply',
    'setup2.uninstall.applied': '{name} kaldırıldı: {done} silindi, {failed} başarısız, {skipped} atlandı.',
    'setup2.uninstall.lockUpdate': 'Lock girdileri kaldırıldı: {names}',
    'setup2.uninstall.detail.modified': ': kurululumdan sonra değiştirilmiş',
    'setup2.uninstall.detail.unknown': ': içerik parmak izi kayıtlı değil',
    'setup2.uninstall.detail.env': ': tanımsız env {vars}',
    'setup2.uninstall.detail.foreign': ': sahibi {source}',
    'setup2.uninstall.detail.reason': ': {reason}',
    'setup2.uninstall.detail.error': ': {error}',
    // --- setup publish (H14/I4) ---
    'setup2.publish.previewCreate': 'Oluşturulacak: {target}',
    'setup2.publish.previewOverwrite': 'Üzerine yazılacak: {target}',
    'setup2.publish.changeHeader': 'Hub\'a göre değişiklikler:',
    'setup2.publish.changeField': '  {field}: {before} -> {after}',
    'setup2.publish.noFieldChanges': '  (alan değişikliği yok)',
    'setup2.publish.previewHint': 'Yalnızca önizleme — hiçbir şey yazılmadı. Uygulamak için: wisehub setup publish {file} --apply',
    'setup2.publish.writeFailed': 'Yayın başarısız: {message}',
    'setup2.publish.securityBlocked': 'Yayın engellendi: statik güvenlik taraması {high} yüksek / {medium} orta bulgu saptadı (security-blocked).',
    'setup2.publish.securityFinding': '  {severity} {code} ({field})',
    'setup2.publish.securityLow': 'Uyarı: {low} düşük öncelikli güvenlik bulgusu:',
    'setup2.publish.securityClean': 'Güvenlik taraması: temiz ({scanned} değer tarandı).',
    // --- init (H08/I3) ---
    'init2.declined': 'Vazgeçildi. Hiçbir şey bırakılmadı; geri alındı: {items}.',
    'init2.rolledBack.config': 'config silindi',
    'init2.rolledBack.hub': 'hub klonu silindi',
    'init2.rolledBack.dir': 'boş ~/.wise-skill-hub silindi',
    'init2.dryRun.header': 'Kuru çalıştırma — hiçbir şey klonlanmaz veya yazılmaz.',
    'init2.dryRun.mode': 'Mod: {mode}',
    'init2.dryRun.hub': 'Hub dizini: {dir}',
    'init2.dryRun.config': 'Config yolu: {path}',
    'init2.dryRun.harnesses': 'Harness\'ler: {list}',
    'init2.dryRun.defaultSetups': 'Varsayılan setup\'lar: {list}',
    'init2.dryRun.none': '(yok)',
    'init2.defaultSetupNames': 'Varsayılan setup\'lar: {list}',
  },
};
