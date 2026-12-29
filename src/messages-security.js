'use strict';
// wisehub — güvenlik/güven katmanı mesaj parçası (security, hooks, signing, gate).
// src/messages.js bu dosyayı otomatik birleştirir; ana tabloda var olan anahtarlar ezilmez.
// Kural: en/tr aynı anahtar kümesi, aynı {param} yer tutucuları (test/messages.test.js zorunlu kılar).
module.exports = {
  en: {
    // security scanner
    'security.msg.security.encoded-command': 'Encoded/obfuscated command execution (e.g. PowerShell -EncodedCommand).',
    'security.msg.security.remote-code-exec.mention': 'Mentions the `curl | sh` pattern in passing (not a complete command).',
    'security.findingLineAccepted': '{icon} [{code}] {file}:{line} — {message} (accepted in catalog.json)',
    'security.summaryAccepted': ' · {count} accepted',

    // security accept: bulguyu catalog.json'da kabul edilmiş işaretle
    'security.accept.preview': 'wisehub security accept — preview for {skill}',
    'security.accept.line': '  {code}  ({count} finding(s): {where})',
    'security.accept.lineAccepted': '  {code}  ({count} finding(s): {where}) — already accepted',
    'security.accept.unchanged': 'Nothing to change — catalog.json already holds this acceptance; no file was written.',
    'security.accept.onlyReviewer': 'These codes are already accepted; --apply only updates who reviewed the acceptance and when.',
    'security.accept.target': '  write: {file} → {item}.acceptedFindings{reviewer}',
    'security.accept.reviewer': ' · reviewed by {name}',
    'security.accept.previewHint': 'Preview only — nothing was written. Apply with: wisehub security accept {args} --apply',
    'security.accept.applied': '  ✓ {item}.acceptedFindings = {codes}',
    'security.accept.done': 'wisehub security accept: done — {skill} now has {high} high, {medium} medium finding(s); {accepted} accepted. The note travels with the hub: commit catalog.json.',
    'security.accept.unknownSkill': 'wisehub security accept: skill not found in the hub: {skill}',
    'security.accept.unknownCode': 'wisehub security accept: not a current finding of this skill: {codes} — current codes: {present}',
    'security.accept.nothingToAccept': 'wisehub security accept: {skill} has no high or medium finding to accept — nothing to do',
    'security.accept.invalidBy': 'wisehub security accept: --by must be a single line of at most 80 characters',
    'security.accept.catalogUnsafe': 'wisehub security accept: refused — {file} is a link or not a regular file',
    'security.accept.catalogInvalid': 'wisehub security accept: catalog.json is missing or invalid ({detail}) — fix it first; nothing was written',
    'security.accept.backupFailed': 'wisehub security accept: could not back up catalog.json ({status}) — nothing was written',
    'security.accept.writeFailed': 'wisehub security accept: could not write catalog.json — {message}',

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
    'security.msg.security.remote-code-exec.mention': '`curl | sh` kalıbına değiniliyor (tam bir komut değil).',
    'security.findingLineAccepted': '{icon} [{code}] {file}:{line} — {message} (catalog.json\'da kabul edildi)',
    'security.summaryAccepted': ' · {count} kabul edildi',

    // security accept: bulguyu catalog.json'da kabul edilmiş işaretle
    'security.accept.preview': 'wisehub security accept — {skill} için önizleme',
    'security.accept.line': '  {code}  ({count} bulgu: {where})',
    'security.accept.lineAccepted': '  {code}  ({count} bulgu: {where}) — zaten kabul edilmiş',
    'security.accept.unchanged': 'Değişecek bir şey yok — catalog.json bu kabulü zaten içeriyor; hiçbir dosya yazılmadı.',
    'security.accept.onlyReviewer': 'Bu kodlar zaten kabul edilmiş; --apply yalnızca kabulü inceleyen kişiyi ve tarihi günceller.',
    'security.accept.target': '  yazılacak: {file} → {item}.acceptedFindings{reviewer}',
    'security.accept.reviewer': ' · inceleyen: {name}',
    'security.accept.previewHint': 'Yalnızca önizleme — hiçbir şey yazılmadı. Uygulamak için: wisehub security accept {args} --apply',
    'security.accept.applied': '  ✓ {item}.acceptedFindings = {codes}',
    'security.accept.done': 'wisehub security accept: tamam — {skill} artık {high} yüksek, {medium} orta bulgu içeriyor; {accepted} kabul edildi. Not hub\'la birlikte taşınır: catalog.json\'u commit\'leyin.',
    'security.accept.unknownSkill': 'wisehub security accept: hub\'da skill bulunamadı: {skill}',
    'security.accept.unknownCode': 'wisehub security accept: bu skill\'in bugünkü bulgusu değil: {codes} — bugünkü kodlar: {present}',
    'security.accept.nothingToAccept': 'wisehub security accept: {skill} kabul edilecek yüksek/orta bulgu içermiyor — yapılacak bir şey yok',
    'security.accept.invalidBy': 'wisehub security accept: --by en fazla 80 karakterlik tek bir satır olmalı',
    'security.accept.catalogUnsafe': 'wisehub security accept: reddedildi — {file} bir link ya da düzenli dosya değil',
    'security.accept.catalogInvalid': 'wisehub security accept: catalog.json eksik ya da geçersiz ({detail}) — önce düzeltin; hiçbir şey yazılmadı',
    'security.accept.backupFailed': 'wisehub security accept: catalog.json yedeklenemedi ({status}) — hiçbir şey yazılmadı',
    'security.accept.writeFailed': 'wisehub security accept: catalog.json yazılamadı — {message}',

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
