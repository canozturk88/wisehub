'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  cmdInit, cmdHarnesses, cmdConfig, buildInitConfig, buildHarnessOverrides, t, MESSAGES,
  resolveConfig, scanDir, planSync, cmdSync,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-init-')); }
function mkSkill(dir, name, content) { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), content); return d; }
function writeJson(file, v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function fakeClone(skills = { s1: 'S1' }, hubJson = null) {
  return (args) => {
    if (!args.includes('clone')) return { status: 1, stderr: 'unexpected ' + args.join(' ') };
    const dir = args[args.length - 1];
    fs.mkdirSync(dir, { recursive: true });
    for (const [n, c] of Object.entries(skills)) mkSkill(path.join(dir, 'skills'), n, c);
    if (hubJson) writeJson(path.join(dir, 'hub.json'), hubJson);
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('mesaj tablosu: en/tr aynı anahtar kümesi, {param} yerleştirme', () => {
  assert.deepEqual(Object.keys(MESSAGES.en).sort(), Object.keys(MESSAGES.tr).sort());
  assert.ok(t('en', 'init.personalUntouched', { count: 5 }).includes('5'));
  assert.ok(t('tr', 'init.personalUntouched', { count: 5 }).includes('5'));
  assert.throws(() => t('en', 'yok.anahtar'));
});

test('mesaj içerikleri: kişisel hub ipucu, done sayıları, yeniden başlat notu', () => {
  for (const lang of ['en', 'tr']) {
    const personal = t(lang, 'init.personalUntouched', { count: 3 });
    assert.ok(personal.includes('3'), personal);
    assert.ok(personal.includes('export-hub') && personal.includes('import-hub'), personal);
    const done = t(lang, 'init.done', { count: 4, harnesses: 2, failed: 1 });
    assert.ok(done.includes('4') && done.includes('2') && done.includes('1'), done);
  }
  assert.ok(/restart/i.test(t('en', 'init.nextSteps')));
  assert.ok(/yeniden başlat/i.test(t('tr', 'init.nextSteps')));
});

test('cmdInit: klonlanan hub.json bozuk → 1, config yok, hedef dizin silindi', async () => {
  const home = tmpdir();
  const errors = [];
  const gitImpl = (args) => {
    const dir = args[args.length - 1];
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hub.json'), '{ bozuk');
    return { status: 0, stdout: '', stderr: '' };
  };
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl, log: () => {}, err: (...a) => errors.push(a.join(' ')) },
  );
  assert.equal(code, 1);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hub')), 'klonlanan hedef silindi');
  assert.ok(errors.join('\n').includes('hub.json'), errors.join('\n'));

  // Silindikten sonra düzgün klonla tekrar init başarılı olmalı
  const retry = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} },
  );
  assert.equal(retry, 0);
  assert.ok(fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
});

test('cmdInit: klonlanan hub.json geçersiz lang → 1, config yok, hedef silindi', async () => {
  const home = tmpdir();
  const errors = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl: fakeClone({ s1: 'S1' }, { lang: 'de' }), log: () => {}, err: (...a) => errors.push(a.join(' ')) },
  );
  assert.equal(code, 1);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hub')));
  assert.ok(errors.join('\n').includes('lang'), errors.join('\n'));
});

test('cmdInit: dolu --dir hedefi → 1, config yazılmaz, klon çağrılmaz', async () => {
  const home = tmpdir();
  const target = path.join(home, 'dolu');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'x.txt'), 'x');
  let cloneCalls = 0;
  const errors = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', dir: target, yes: true },
    { homeDir: home, gitImpl: () => { cloneCalls++; return { status: 0 }; }, log: () => {}, err: (...a) => errors.push(a.join(' ')) },
  );
  assert.equal(code, 1);
  assert.equal(cloneCalls, 0);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
  assert.ok(errors.join('\n').includes(target), errors.join('\n'));
});

test('cmdInit: geçersiz --lang → 1, config yazılmaz, klon çağrılmaz', async () => {
  const home = tmpdir();
  let cloneCalls = 0;
  const errors = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', lang: 'xx', yes: true },
    { homeDir: home, gitImpl: () => { cloneCalls++; return { status: 0 }; }, log: () => {}, err: (...a) => errors.push(a.join(' ')) },
  );
  assert.equal(code, 1);
  assert.equal(cloneCalls, 0);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
  assert.ok(errors.join('\n').includes('xx'), errors.join('\n'));
});

test('cmdInit: klon stderr boşsa çıkış koduyla fallback hata mesajı yazar', async () => {
  const home = tmpdir();
  const errors = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl: () => ({ status: 128, stdout: '', stderr: '' }), log: () => {}, err: (...a) => errors.push(a.join(' ')) },
  );
  assert.equal(code, 1);
  assert.ok(errors.join('\n').includes('exit 128'), errors.join('\n'));
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
});

test('cmdInit: lang en iken bilinmeyen harness mesajı İngilizce (Türkçe iç içe metin yok)', async () => {
  const home = tmpdir();
  const errors = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', harnesses: 'claude,nope', lang: 'en', yes: true },
    { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: (...a) => errors.push(a.join(' ')) },
  );
  assert.equal(code, 1);
  const msg = errors.join('\n');
  assert.ok(msg.includes('Unknown harness'), msg);
  assert.ok(!msg.includes('Bilinmeyen'), msg);
  assert.throws(() => buildHarnessOverrides('nope', 'tr'), /Bilinmeyen harness/);
  assert.throws(() => buildHarnessOverrides('nope'), /Unknown harness/);
});

test('cmdInit: done özeti aksiyon + harness sayısı içerir; kişisel not export/import ipucu verir', async () => {
  const home = tmpdir();
  mkSkill(path.join(home, '.agents', 'skills'), 'personal', 'P');
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl: fakeClone({ a: 'A', b: 'B' }), log: (...a) => logs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(code, 0);
  const text = logs.join('\n');
  assert.ok(text.includes('export-hub') && text.includes('import-hub'), text);
  assert.ok(/restart/i.test(text), text);
  const doneLine = logs.find(l => l.startsWith('Done:'));
  assert.ok(doneLine, text);
  assert.ok(doneLine.includes('2') && doneLine.includes('1') && doneLine.includes('0'), doneLine);
});

test('cmdInit: fresh makine + URL → klon, config, algılanan harness linkleri (--yes)', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const code = await cmdInit(
    { hubUrl: 'https://github.com/acme/ai-hub.git', yes: true },
    { homeDir: home, gitImpl: fakeClone(), log: (...a) => logs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(code, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, path.join(home, '.wise-skill-hub', 'hub'));
  assert.equal(cfg.hub.remote, 'https://github.com/acme/ai-hub.git');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 's1', 'SKILL.md'), 'utf8'), 'S1');
  assert.ok(!fs.existsSync(path.join(home, '.cursor')), 'algılanmayan harness oluşturulmadı');
});

test('cmdInit: --dir boşluk/Unicode içeren yol + --harnesses kısıtı (Review Focus 1)', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.cursor')); fs.mkdirSync(path.join(home, '.codex'));
  const dir = path.join(home, 'Şirket Hub', 'ai');
  const code = await cmdInit(
    { hubUrl: 'https://github.com/acme/ai-hub.git', dir, harnesses: 'claude,cursor', yes: true },
    { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} },
  );
  assert.equal(code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'skills', 's1', 'SKILL.md')));
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, dir);
  assert.deepEqual(cfg.harnesses.claude, { enabled: true });
  assert.deepEqual(cfg.harnesses.cursor, { enabled: true });
  assert.deepEqual(cfg.harnesses.codex, { enabled: false });
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 's1')));
  assert.ok(fs.existsSync(path.join(home, '.cursor', 'skills', 's1')));
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'skills', 's1')), 'kısıt dışı harness linklenmedi');
});

test('cmdInit: kişisel hub + URL → şirket aktif, kişisel dokunulmaz; eski link skip-foreign (Review Focus 2)', async () => {
  const home = tmpdir();
  const personal = path.join(home, '.agents', 'skills');
  mkSkill(personal, 'personal', 'P');
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(personal, 'personal'), path.join(home, '.claude', 'skills', 'personal'), process.platform === 'win32' ? 'junction' : 'dir');
  const oldTarget = fs.readlinkSync(path.join(home, '.claude', 'skills', 'personal'));
  const code = await cmdInit(
    { hubUrl: 'https://github.com/acme/ai-hub.git', yes: true },
    { homeDir: home, gitImpl: fakeClone({ team: 'T' }), log: () => {}, err: () => {} },
  );
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(personal, 'personal', 'SKILL.md'), 'utf8'), 'P', 'kişisel hub dokunulmadı');
  assert.equal(fs.readlinkSync(path.join(home, '.claude', 'skills', 'personal')), oldTarget, 'eski link korundu');
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'team', 'SKILL.md'), 'utf8'), 'T', 'yeni şirket skill linklendi');
  const r = resolveConfig({ homeDir: home });
  assert.equal(r.config.hub.root, path.join(home, '.wise-skill-hub', 'hub'));
  assert.equal(cmdSync({ resolved: r, log: () => {} }), 0, 'sync yeniden foreign linke dokunmaz');
  assert.equal(fs.readlinkSync(path.join(home, '.claude', 'skills', 'personal')), oldTarget);
});

test('cmdInit: kişisel hub var, URL yok → legacy-adopt; onay red → config geri alınır (hiçbir şey kalmaz); onayla legacy 3 ajan linklenir', async () => {
  const home = tmpdir();
  mkSkill(path.join(home, '.agents', 'skills'), 'personal', 'P');
  const logs = [];
  const tr = { LC_ALL: 'tr_TR.UTF-8' };
  const declined = await cmdInit({ yes: false }, { homeDir: home, promptImpl: async () => 'n', log: (...a) => logs.push(a.join(' ')), err: () => {}, env: tr });
  assert.equal(declined, 0);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')), 'onay red → yazılan config silindi');
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub')), 'boş ~/.wise-skill-hub kaldırıldı');
  assert.ok(logs.join('\n').includes('config'), 'geri alma özeti loglandı: ' + logs.join('\n'));
  assert.ok(!logs.join('\n').includes('Config was written'), 'eski "config yazıldı" mesajı yok');
  assert.ok(!fs.existsSync(path.join(home, '.pi', 'agent', 'skills', 'personal')), 'onaysız sync yok');
  // reddedilen init tekrar çalıştırılabilir (config yok)
  assert.equal(await cmdInit({ yes: false }, { homeDir: home, promptImpl: async () => 'n', log: () => {}, err: () => {}, env: tr }), 0);

  const home2 = tmpdir();
  mkSkill(path.join(home2, '.agents', 'skills'), 'personal', 'P');
  fs.mkdirSync(path.join(home2, '.claude'));
  fs.mkdirSync(path.join(home2, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(path.join(home2, '.pi', 'agent'), { recursive: true });
  const accepted = await cmdInit({ yes: true }, { homeDir: home2, log: () => {}, err: () => {}, env: tr });
  assert.equal(accepted, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home2, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, path.join(home2, '.agents'));
  assert.deepEqual(cfg.protected, ['aso', 'ego-browser']);
  assert.deepEqual(cfg.updates, {});
  assert.equal(cfg.lang, 'tr', 'dil env yerel ayarından (deterministik)');
  for (const p of ['.claude/skills', '.config/opencode/skills', '.pi/agent/skills']) {
    assert.equal(fs.readFileSync(path.join(home2, p, 'personal', 'SKILL.md'), 'utf8'), 'P', p);
  }
  // İngilizce sistem yerel ayarı → lang en
  const home3 = tmpdir();
  mkSkill(path.join(home3, '.agents', 'skills'), 'personal', 'P');
  assert.equal(await cmdInit({ yes: true }, { homeDir: home3, log: () => {}, err: () => {}, env: { LC_ALL: 'en_US.UTF-8' } }), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home3, '.wise-skill-hub', 'config.json'), 'utf8')).lang, 'en');
});

test('cmdInit --dry-run: klon yok, yazma yok; mod/hub/config/harness satırları; --json tek JSON', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  let cloneCalls = 0;
  const logs = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true, dryRun: true },
    { homeDir: home, gitImpl: () => { cloneCalls++; return { status: 0 }; }, log: (...a) => logs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(code, 0);
  assert.equal(cloneCalls, 0, 'dry-run klonlamaz');
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub')), 'dry-run hiçbir dizin/dosya oluşturmaz');
  const text = logs.join('\n');
  for (const needle of ['company', path.join(home, '.wise-skill-hub', 'hub'), path.join(home, '.wise-skill-hub', 'config.json'), 'claude']) {
    assert.ok(text.includes(needle), `dry-run çıktısı ${needle} içerir:\n${text}`);
  }
  assert.ok(!text.includes('cursor'), 'algılanmayan harness listelenmez');

  const jLogs = [];
  const jCode = await cmdInit(
    { hubUrl: 'https://x/y.git', dryRun: true, json: true },
    { homeDir: home, gitImpl: () => { cloneCalls++; return { status: 0 }; }, log: (...a) => jLogs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(jCode, 0);
  const parsed = JSON.parse(jLogs.join('\n'));
  assert.equal(jLogs.length, 1, 'json modda stdout tek parça');
  assert.equal(parsed.mode, 'company');
  assert.equal(parsed.hubRoot, path.join(home, '.wise-skill-hub', 'hub'));
  assert.equal(parsed.configPath, path.join(home, '.wise-skill-hub', 'config.json'));
  assert.deepEqual(parsed.harnesses.find(h => h.id === 'claude'), { id: 'claude', enabled: true, detected: true });
  assert.deepEqual(parsed.plan, []);
  assert.deepEqual(parsed.defaultSetups, []);
  assert.equal(parsed.applied, 0);
  assert.equal(cloneCalls, 0);
});

test('cmdInit --json: tek JSON nesnesi (mode/hubRoot/configPath/harnesses/plan/defaultSetups/applied/failed); onay red → klon + config geri alınır', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const jLogs = [];
  const declined = await cmdInit(
    { hubUrl: 'https://x/y.git', json: true },
    { homeDir: home, gitImpl: fakeClone(), promptImpl: async () => 'no', log: (...a) => jLogs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(declined, 0);
  const parsed = JSON.parse(jLogs.join('\n'));
  assert.equal(parsed.applied, 0);
  assert.equal(parsed.mode, 'company');
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub')), 'onay red → klon ve config kaldırıldı');

  const home2 = tmpdir();
  fs.mkdirSync(path.join(home2, '.claude'));
  const jLogs2 = [];
  const accepted = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true, json: true },
    { homeDir: home2, gitImpl: fakeClone({ a: 'A', b: 'B' }), log: (...a) => jLogs2.push(a.join(' ')), err: () => {} },
  );
  assert.equal(accepted, 0);
  const res = JSON.parse(jLogs2.join('\n'));
  assert.equal(res.mode, 'company');
  assert.equal(res.applied, 2);
  assert.equal(res.failed, 0);
  assert.deepEqual(res.plan.map(a => `${a.kind} ${a.agent}/${a.name}`), ['link claude/a', 'link claude/b']);
  assert.deepEqual(res.defaultSetups, []);
  assert.ok(fs.existsSync(path.join(home2, '.claude', 'skills', 'a', 'SKILL.md')));
});

test('cmdInit onay red (fresh-local): oluşturulan boş hub + config + ~/.wise-skill-hub kaldırılır', async () => {
  const home = tmpdir();
  const logs = [];
  const code = await cmdInit({ yes: false, lang: 'tr' }, { homeDir: home, promptImpl: async () => '', log: (...a) => logs.push(a.join(' ')), err: () => {} });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub')), 'hiçbir şey bırakılmadı');
  assert.ok(logs.join('\n').includes('Vazgeçildi'), logs.join('\n'));
});

test('cmdInit: ne kişisel hub ne URL → boş fresh-local hub (~/.wise-skill-hub/hub), config yazılır', async () => {
  const home = tmpdir();
  const code = await cmdInit({ yes: true }, { homeDir: home, log: () => {}, err: () => {} });
  assert.equal(code, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.wise-skill-hub', 'config.json'), 'utf8'));
  assert.equal(cfg.hub.root, path.join(home, '.wise-skill-hub', 'hub'));
  assert.ok(fs.existsSync(cfg.hub.root));
});

test('cmdInit: mevcut config varken üzerine yazmaz (exit 1) (Review Focus 5)', async () => {
  const home = tmpdir();
  const cfgPath = path.join(home, '.wise-skill-hub', 'config.json');
  writeJson(cfgPath, { version: 1, hub: { root: 'mevcut' } });
  const before = fs.readFileSync(cfgPath, 'utf8');
  const code = await cmdInit({ hubUrl: 'https://x/y.git', yes: true }, { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} });
  assert.equal(code, 1);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), before);
});

test('cmdInit: bilinmeyen harness ve başarısız klon → 1, config yazılmaz (Review Focus 4)', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const bad1 = await cmdInit({ hubUrl: 'https://x/y.git', harnesses: 'claude,nope', yes: true }, { homeDir: home, gitImpl: fakeClone(), log: () => {}, err: () => {} });
  assert.equal(bad1, 1);
  const bad2 = await cmdInit({ hubUrl: 'https://x/y.git', yes: true }, { homeDir: home, gitImpl: () => ({ status: 128, stdout: '', stderr: 'fatal: could not read' }), log: () => {}, err: () => {} });
  assert.equal(bad2, 1);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'config.json')));
});

test('cmdInit: hub.json defaultSetups ipucu + cmdHarnesses/cmdConfig çıktısı', async () => {
  const home = tmpdir();
  fs.mkdirSync(path.join(home, '.claude'));
  const logs = [];
  const code = await cmdInit(
    { hubUrl: 'https://x/y.git', yes: true },
    { homeDir: home, gitImpl: fakeClone({ s1: 'S1' }, { defaultSetups: ['frontend'] }), log: (...a) => logs.push(a.join(' ')), err: () => {} },
  );
  assert.equal(code, 0);
  assert.ok(logs.join('\n').includes('frontend'), 'defaultSetups ipucu loglandı');
  const r = resolveConfig({ homeDir: home });
  const hLogs = [];
  cmdHarnesses({ resolved: r, log: (...a) => hLogs.push(a.join(' ')) });
  const hText = hLogs.join('\n');
  assert.ok(hText.includes('claude') && hText.includes('codex') && hText.includes('cursor'));
  const cLogs = [];
  cmdConfig({ resolved: r, log: (...a) => cLogs.push(a.join(' ')) });
  assert.deepEqual(JSON.parse(cLogs.join('\n')), r.config);
});
