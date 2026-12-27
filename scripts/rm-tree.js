'use strict';
// Test yardımcıları: özyinelemeli silme. Windows'ta az önce kullanılan bir dizin kısa süreliğine
// "meşgul" (EBUSY) olabildiği için test temizlikleri ürününkiyle aynı yeniden denemeyi kullanır.
const { removeTree } = require('../src/safe-write.js');

module.exports = { rmTree: removeTree };
