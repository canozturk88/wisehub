'use strict';
// Test yardımcısı: geçici klasör açar ve test süreci çıkarken açtığı her klasörü siler.
//
// `node --test` her test dosyasını ayrı süreçte çalıştırır; exit kancası dosya başına bir kez temizlik yapar.
// Testler doğrudan fs.mkdtempSync kullanmaz (test/tmp-dir.test.js denetler): 1.23.0'a kadar paket her tam koşuda
// %TEMP%'e yüzlerce wsh-* klasörü bırakıyordu. Test isterse klasörünü daha önce de silebilir (rmTree); exit
// kancası çoktan silinmiş olanı atlar. Süreç zorla sonlandırılırsa (SIGKILL) kanka çalışmaz.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmTree } = require('./rm-tree.js');

const created = [];

process.on('exit', () => {
  for (let i = created.length - 1; i >= 0; i -= 1) {
    const dir = created[i];
    try {
      if (fs.existsSync(dir)) rmTree(dir);
    } catch {
      /* en iyi çaba: kilitli kalan klasör kalır */
    }
  }
});

/** fs.mkdtempSync ile aynı davranış; oluşturulan klasör ayrıca süreç çıkışında kaldırılır. */
function mkdtemp(prefix) {
  const dir = fs.mkdtempSync(typeof prefix === 'string' && prefix ? prefix : path.join(os.tmpdir(), 'wsh-'));
  created.push(dir);
  return dir;
}

module.exports = { mkdtemp };
