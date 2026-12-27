'use strict';
// Mesaj parçası: usage (yerel skill kullanım analizi). Ana tablo src/messages.js; buradaki anahtarlar otomatik birleşir.
// Not: src/cli-spec.js içindeki CLI_TEXT 'usage.*' anahtarları ayrı bir tabladır; bunlarla çakışmaz.
module.exports = {
  en: {
    'usage.header': 'Skill usage — last {days} day(s) (since {since})',
    'usage.scanLine': '  {harness}: {files} session file(s) scanned, {lines} line(s), {skippedLines} skipped line(s), {skippedFiles} skipped file(s)',
    'usage.noSessions': '  {harness}: no session transcripts found',
    'usage.unsupportedHarness': '  {harness}: not supported yet (only claude)',
    'usage.mostUsedHeader': 'Most used hub skills:',
    'usage.mostUsedRow': '  {uses} use(s)  {name}  (last: {lastUsedAt})',
    'usage.noUsage': 'No hub skill usage recorded in the window.',
    'usage.unusedHeader': 'Unused in window: {unused} of {total} hub skill(s) ({neverSeen} never seen)',
    'usage.unusedNames': '  {names}',
    'usage.unusedMore': '  … and {count} more',
    'usage.privacy': 'Privacy: local only; nothing leaves this machine. Only skill names, counts and timestamps are kept; message text is never stored or printed.',
    'usage.invalidSince': 'Invalid --since value: {value} (expected an integer between {min} and {max} days).',
    'usage.error': 'Usage analysis failed: {message}',
  },
  tr: {
    'usage.header': 'Skill kullanımı — son {days} gün ({since} tarihinden itibaren)',
    'usage.scanLine': '  {harness}: {files} oturum dosyası tarandı, {lines} satır, {skippedLines} satır atlandı, {skippedFiles} dosya atlandı',
    'usage.noSessions': '  {harness}: oturum kaydı bulunamadı',
    'usage.unsupportedHarness': '  {harness}: henüz desteklenmiyor (yalnızca claude)',
    'usage.mostUsedHeader': 'En çok kullanılan hub skill\'leri:',
    'usage.mostUsedRow': '  {uses} kullanım  {name}  (son: {lastUsedAt})',
    'usage.noUsage': 'Pencerede kayıtlı hub skill kullanımı yok.',
    'usage.unusedHeader': 'Pencerede kullanılmayan: {total} hub skill içinden {unused} ({neverSeen} hiç görülmedi)',
    'usage.unusedNames': '  {names}',
    'usage.unusedMore': '  … ve {count} tane daha',
    'usage.privacy': 'Gizlilik: yalnızca yerel; hiçbir şey bu makineden çıkmaz. Yalnızca skill adları, sayılar ve zaman damgaları saklanır; mesaj metni asla saklanmaz veya yazdırılmaz.',
    'usage.invalidSince': 'Geçersiz --since değeri: {value} ({min}-{max} gün arası tam sayı bekleniyor).',
    'usage.error': 'Kullanım analizi başarısız: {message}',
  },
};
