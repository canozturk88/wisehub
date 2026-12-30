'use strict';
const { test } = require('node:test');
const { rmTree } = require('../scripts/rm-tree.js');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const { MESSAGES, t } = require('../src/messages.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const SRC = path.join(__dirname, '..', 'src');

/** src/messages-<alan>.js parça dosyaları: her parça en/tr için aynı anahtar külesini tanımlamalı. */
function fragmentFiles() {
  return fs.readdirSync(SRC).filter((name) => /^messages-[a-z-]+\.js$/.test(name)).sort();
}

function keysOf(table) {
  return Object.keys(table || {}).sort();
}

test('mesaj parçaları: her parçada en/tr anahtar kümeleri aynı', () => {
  for (const name of fragmentFiles()) {
    // eslint-disable-next-line import/no-dynamic-require, global-require
    const fragment = require(path.join(SRC, name));
    assert.ok(fragment && typeof fragment === 'object', `${name} bir nesne döndürmeli`);
    assert.ok(fragment.en && typeof fragment.en === 'object', `${name}: en tablosu olmalı`);
    assert.ok(fragment.tr && typeof fragment.tr === 'object', `${name}: tr tablosu olmalı`);
    const en = keysOf(fragment.en);
    const tr = keysOf(fragment.tr);
    assert.deepEqual(tr, en, `${name}: en/tr anahtarları aynı olmalı`);
    for (const key of en) {
      assert.match(key, /^[a-z0-9]+(\.[a-zA-Z0-9_-]+)+$/, `${name}: anahtar adı alan.paper tarzında olmalı: ${key}`);
      assert.equal(typeof fragment.en[key], 'string', `${name}: en.${key} metin olmalı`);
      assert.equal(typeof fragment.tr[key], 'string', `${name}: tr.${key} metin olmalı`);
    }
  }
});

test('mesaj parçaları: ana tabloda parça anahtarları t() ile her iki dilde çözülür', () => {
  for (const name of fragmentFiles()) {
    // eslint-disable-next-line import/no-dynamic-require, global-require
    const fragment = require(path.join(SRC, name));
    for (const key of Object.keys(fragment.en)) {
      assert.equal(typeof t('en', key), 'string', `${name}: t('en', '${key}') çözümlenmeli`);
      assert.equal(typeof t('tr', key), 'string', `${name}: t('tr', '${key}') çözümlenmeli`);
      assert.equal(t('en', key), fragment.en[key]);
    }
  }
});

test('mesaj tablosu: en/tr anahtar kümeleri aynı ve {param} yer tutucuları eşleşiyor', () => {
  const en = keysOf(MESSAGES.en);
  const tr = keysOf(MESSAGES.tr);
  assert.deepEqual(tr, en);
  const params = (template) => (String(template).match(/\{(\w+)\}/g) || []).sort();
  for (const key of en) {
    assert.deepEqual(params(MESSAGES.tr[key]), params(MESSAGES.en[key]), `${key}: en/tr yer tutucuları aynı olmalı`);
  }
});

test('detectLocaleLang: Türkçe yerel ayarı tr, diğerleri en; açık config kazanır', () => {
  const { detectLocaleLang, mergeConfig, resolveConfig } = require('../src/config.js');
  assert.equal(detectLocaleLang({ env: { LC_ALL: 'tr_TR.UTF-8' } }), 'tr');
  assert.equal(detectLocaleLang({ env: { LANG: 'tr_TR' } }), 'tr');
  assert.equal(detectLocaleLang({ env: { LC_MESSAGES: 'tr-TR' } }), 'tr');
  assert.equal(detectLocaleLang({ env: { LC_ALL: 'C.UTF-8', LANG: 'tr_TR.UTF-8' } }), 'en', 'LC_ALL önceliklidir');
  assert.equal(detectLocaleLang({ env: { LANG: 'en_US.UTF-8' } }), 'en');
  assert.equal(detectLocaleLang({ env: { LANG: 'de_DE.UTF-8' } }), 'en');
  assert.equal(detectLocaleLang({ env: {} }).length, 2);
  const legacy = mergeConfig({ legacy: true, hubConfig: null, userConfig: null, env: { LANG: 'tr_TR.UTF-8' } });
  assert.equal(legacy.lang, 'tr');
  const legacyEn = mergeConfig({ legacy: true, hubConfig: null, userConfig: null, env: { LANG: 'en_US.UTF-8' } });
  assert.equal(legacyEn.lang, 'en');
  // Config varken açık lang kazanır; verilmediyse İngilizce (eski davranış).
  const homeDir = mkdtemp(path.join(require('os').tmpdir(), 'wsh-msg-'));
  try {
    const cfgDir = path.join(homeDir, '.wise-skill-hub');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ version: 1, hub: { root: path.join(homeDir, 'hub') }, lang: 'tr' }));
    assert.equal(resolveConfig({ homeDir }).config.lang, 'tr');
    fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ version: 1, hub: { root: path.join(homeDir, 'hub') } }));
    assert.equal(resolveConfig({ homeDir }).config.lang, 'en');
  } finally {
    rmTree(homeDir);
  }
});

test('machines mesajları: en/tr temel anahtarlar ve site.machines', () => {
  assert.equal(t('en', 'machines.heading'), 'Machines');
  assert.equal(t('tr', 'machines.heading'), 'Makineler');
  assert.equal(t('en', 'site.machines'), 'Machines');
  assert.equal(t('tr', 'site.machines'), 'Makineler');
  assert.equal(t('en', 'machines.note.unknown', { value: 'x' }), 'No machine named "x" was found; showing the default comparison.');
  assert.equal(t('en', 'machines.pick.this'), 'This machine (portal host, live)');
  assert.equal(t('tr', 'machines.pick.this'), 'Bu makine (portal sunucusu, canlı)');
});
