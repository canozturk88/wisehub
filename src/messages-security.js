'use strict';
// wisehub — güvenlik/güven katmanı mesaj parçası (security, hooks, signing, gate).
// src/messages.js bu dosyayı otomatik birleştirir; ana tabloda var olan anahtarlar ezilmez.
// Kural: en/tr aynı anahtar kümesi, aynı {param} yer tutucuları (test/messages.test.js zorunlu kılar).
module.exports = {
  en: {
    // security scanner
    'security.msg.security.encoded-command': 'Encoded/obfuscated command execution (e.g. PowerShell -EncodedCommand).',

    // hooks: relative command rule
    'hooks.error.relativeCommand': 'Refusing to install: hook command(s) use relative paths that resolve against the working directory: {names}. Use absolute or env-anchored paths, or pass --allow-relative.',
    'hooks.relativeWarning': '  ! {name}: command uses a relative path (depends on the working directory); install requires --allow-relative',

    // hooks: signature verification before --apply
    'hooks.error.signatureInvalid': 'Hub signature verification failed ({errors}); hooks were not installed. Review hooks/ and re-run: wisehub registry sign --apply',
    'hooks.warn.signatureInvalid': 'Warning: hub signature verification failed ({errors}); --apply will be refused until the hub is re-signed.',

    // hooks: honest remove
    'hooks.detail.edited': 'entry was edited by the user and was left untouched; remove it manually from {file}',
    'hooks.detail.absentStale': 'not installed; stale state cleared',
    'hooks.detail.absent': 'not installed',
    'hooks.remove.staleState': 'Cleared stale hooks state for: {names} (entries were not installed).',
    'hooks.remove.edited': '{count} entry(ies) were edited by the user and were left untouched; remove them manually (exit 1).',

    // registry sign
    'registry.sign.itemsLine': '  catalog summary items: skills {skills}, agents {agents}, mcp {mcp}, setups {setups}, profiles {profiles}, hooks {hooks}',
  },
  tr: {
    // güvenlik tarayıcısı
    'security.msg.security.encoded-command': 'Kodlanmış/şifrelenmiş komut çalıştırma (örn. PowerShell -EncodedCommand).',

    // hooks: göreli komut kuralı
    'hooks.error.relativeCommand': 'Kurulum reddedildi: hook komutu çalışma dizinine göre çözülen göreli yol kullanıyor: {names}. Mutlak veya ortam değişkenine bağlı yol kullanın ya da --allow-relative verin.',
    'hooks.relativeWarning': '  ! {name}: komut göreli yol kullanıyor (çalışma dizinine bağlıdır); kurulum için --allow-relative gerekir',

    // hooks: --apply öncesi imza doğrulaması
    'hooks.error.signatureInvalid': 'Hub imza doğrulaması başarısız ({errors}); hook\'lar kurulmadı. hooks/ içeriğini inceleyip yeniden çalıştırın: wisehub registry sign --apply',
    'hooks.warn.signatureInvalid': 'Uyarı: hub imza doğrulaması başarısız ({errors}); hub yeniden imzalanana kadar --apply reddedilir.',

    // hooks: dürüst kaldırma
    'hooks.detail.edited': 'kayıt kullanıcı tarafından düzenlenmiş, dokunulmadı; elle kaldırın: {file}',
    'hooks.detail.absentStale': 'kurulu değil; eski durum temizlendi',
    'hooks.detail.absent': 'kurulu değil',
    'hooks.remove.staleState': 'Kurulu olmayan hook\'ların eski durumu temizlendi: {names}.',
    'hooks.remove.edited': '{count} kayıt kullanıcı tarafından düzenlenmiş ve dokunulmadı; bunları elle kaldırın (çıkış 1).',

    // registry sign
    'registry.sign.itemsLine': '  katalog özeti öğeleri: skill {skills}, agent {agents}, mcp {mcp}, setup {setups}, profil {profiles}, hook {hooks}',
  },
};
