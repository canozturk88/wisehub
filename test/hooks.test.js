'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('node:child_process');
const {
  resolveConfig, validateHookDefinition, collectHookDefinitions, buildHooksPlan, applyHooksPlan,
  cmdHooksList, cmdHooksStatus, cmdHooksInstall, cmdHooksRemove, HOOK_EVENTS, MANAGED_HARNESS_IDS,
  runDoctor, runRegistryGate,
} = require('../wisehub.js');
// Henüz facade'e eklenmemiş yeni export'lar (INTEGRATION NOTE: wisehub.js'a eklenecek).
const { hasRelativeCommand, hubSignatureState } = require('../src/hooks.js');
const { readJournal } = require('../src/safe-write.js');
const { mkdtemp } = require('../scripts/tmp-dir.js');

const BIN = path.join(__dirname, '..', 'wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-hooks-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2) + '\n'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function logsOf(fn) { const out = []; const err = []; const code = fn(out, err); return { code, out: out.join('\n'), err: err.join('\n') }; }
const silent = { log: () => {}, errorLog: () => {} };

function mkHome({ dirs = ['.claude', '.codex', '.cursor'], hooks = {}, lang = 'en' } = {}) {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang });
  for (const d of dirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  for (const [name, value] of Object.entries(hooks)) {
    if (typeof value === 'string') write(path.join(hub, 'hooks', `${name}.json`), value);
    else writeJson(path.join(hub, 'hooks', `${name}.json`), value);
  }
  return { home, hub, resolved: resolveConfig({ homeDir: home }) };
}

// Env-anchored paths are accepted; CWD-relative commands (`node guard.js`) are refused unless --allow-relative.
const GUARD_CMD = 'node "$WISE_SKILL_HUB/hooks/guard.js"';
const NOTICE_CMD = 'node "$WISE_SKILL_HUB/hooks/notice.js"';
const GUARD = {
  name: 'guard', description: 'Guard destructive commands', event: 'PreToolUse',
  matcher: 'Bash', command: GUARD_CMD, timeout: 10,
};
const NOTICE = {
  name: 'notice', description: 'Session start notice', event: 'SessionStart',
  command: NOTICE_CMD,
};
const RELATIVE_GUARD = { ...GUARD, name: 'relative-guard', command: 'node guard.js' };

test('validateHookDefinition: geçerli normalizasyon + geçersiz alanlar + relativeCommand', () => {
  const ok = validateHookDefinition({
    name: 'guard', description: '  desc  ', event: 'PreToolUse', matcher: ' Bash ',
    command: `  ${GUARD_CMD}  `, timeout: 10, harnesses: ['claude', 'codex', 'claude'],
  }, 'guard');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.hook, {
    name: 'guard', description: 'desc', event: 'PreToolUse', matcher: 'Bash',
    command: GUARD_CMD, relativeCommand: false, timeout: 10, harnesses: ['claude', 'codex'],
  });
  const minimal = validateHookDefinition({ name: 'a', event: 'Stop', command: 'echo ok' });
  assert.deepEqual(minimal.hook, { name: 'a', description: '', event: 'Stop', command: 'echo ok', relativeCommand: false });
  const relative = validateHookDefinition({ name: 'a', event: 'Stop', command: 'node guard.js' });
  assert.equal(relative.hook.relativeCommand, true, 'göreli komut işaretlenir (tanım geçerli kalır)');
  for (const bad of [
    null,
    { name: 'guard', event: 'PreToolUse', command: 'x', extra: true },
    { name: 'Bad Name', event: 'PreToolUse', command: 'x' },
    { name: 'other', event: 'PreToolUse', command: 'x' },
    { name: 'a', event: 'Nope', command: 'x' },
    { name: 'a', event: 'PreToolUse', command: '' },
    { name: 'a', event: 'PreToolUse', command: 'x\ny' },
    { name: 'a', event: 'PreToolUse', command: 'x', matcher: '' },
    { name: 'a', event: 'PreToolUse', command: 'x', timeout: 0 },
    { name: 'a', event: 'PreToolUse', command: 'x', timeout: 1.5 },
    { name: 'a', event: 'PreToolUse', command: 'x', harnesses: [] },
    { name: 'a', event: 'PreToolUse', command: 'x', harnesses: [''] },
    { name: 'a', event: 'PreToolUse', command: 'x', description: 1 },
  ]) {
    const res = validateHookDefinition(bad, bad && bad.name === 'other' ? 'guard' : undefined);
    assert.equal(res.ok, false, JSON.stringify(bad));
  }
  assert.ok(HOOK_EVENTS.includes('PreToolUse') && HOOK_EVENTS.includes('SessionStart'));
  assert.deepEqual(MANAGED_HARNESS_IDS, ['claude', 'codex', 'cursor']);
});

test('hasRelativeCommand: göreli yol kuralları (ayırıcı yok / mutlak / env-anchored / URL / uzun seçenek)', () => {
  for (const cmd of ['git rev-parse HEAD', 'echo ok', 'python3 -m http.server', 'node -e "console.log(1)"',
    'node /opt/wisehub/hooks/guard.js', '"$WISE_SKILL_HUB/bin/wisehub" guard --mode strict', 'node "$HOME/.agents/hooks/guard.js"',
    'node ~/bin/guard.js', 'node C:\\Tools\\guard.py', 'curl -s https://example.com/x', 'FOO=/tmp/x cmd', '--config=/etc/x cmd',
    'node %USERPROFILE%\\hooks\\guard.ps1']) {
    assert.equal(hasRelativeCommand(cmd), false, `göreli olmamalı: ${cmd}`);
  }
  for (const cmd of ['node guard.js', './run.sh', '../hooks/run.sh', 'node scripts/guard.js', 'bash -c "cd ../x && ./run.sh"',
    'node guard.mjs; ', '"./hook.sh"', '--config=./x.json cmd', 'node dist/', 'node hooks\\guard.ps1', 'x.sh && node y.ts']) {
    assert.equal(hasRelativeCommand(cmd), true, `göreli olmalı: ${cmd}`);
  }
  assert.equal(hasRelativeCommand(''), false);
  assert.equal(hasRelativeCommand(null), false);
});

test('collectHookDefinitions: geçerli/bozuk/yanlış ad/symlink; cmdHooksList insan+JSON + göreli komut uyarısı', () => {
  const { home, hub, resolved } = mkHome({
    hooks: {
      guard: GUARD,
      'relative-guard': RELATIVE_GUARD,
      broken: '{ bozuk',
      mismatch: { ...GUARD, name: 'other' },
    },
  });
  const outside = path.join(home, 'outside-hook.json');
  writeJson(outside, GUARD);
  fs.symlinkSync(outside, path.join(hub, 'hooks', 'linked.json'), 'file');
  const entries = collectHookDefinitions({ resolved });
  const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
  assert.equal(byName.guard.valid, true);
  assert.equal(byName['relative-guard'].valid, true);
  assert.equal(byName['relative-guard'].hook.relativeCommand, true);
  assert.equal(byName.broken.valid, false);
  assert.equal(byName.mismatch.valid, false);
  assert.equal(byName.linked.valid, false);
  assert.equal(byName.linked.error, 'symlink-or-non-regular');

  const human = logsOf((out, err) => cmdHooksList({ resolved, log: (x) => out.push(x), errorLog: (x) => err.push(x) }));
  assert.equal(human.code, 0);
  assert.ok(human.out.includes('guard') && human.out.includes('PreToolUse') && human.out.includes(GUARD_CMD));
  assert.ok(human.out.includes('broken') && human.out.includes('geçersiz') || human.out.includes('invalid'));
  assert.ok(human.out.includes('relative-guard') && human.out.includes('--allow-relative'), 'göreli komut uyarısı');
  assert.equal(human.out.split('\n').filter((l) => l.includes('relative path')).length, 1, 'yalnız göreli hook için uyarı');
  const json = logsOf((out) => cmdHooksList({ resolved, json: true, log: (x) => out.push(x) }));
  assert.equal(json.code, 0);
  const parsed = JSON.parse(json.out);
  assert.equal(parsed.hooks.length, 5);
  assert.equal(parsed.hooks.find((h) => h.name === 'guard').valid, true);
  assert.equal(parsed.hooks.find((h) => h.name === 'guard').relativeCommand, false);
  assert.equal(parsed.hooks.find((h) => h.name === 'relative-guard').relativeCommand, true);
  assert.equal(parsed.hooks.find((h) => h.name === 'broken').valid, false);
  assert.ok(!JSON.stringify(parsed).includes('outside-hook'));

  const empty = mkHome({ hooks: {} });
  const emptyOut = logsOf((out) => cmdHooksList({ resolved: empty.resolved, log: (x) => out.push(x) }));
  assert.equal(emptyOut.code, 0);
  assert.ok(emptyOut.out.includes('No hook definitions'));
});

test('hooks install: göreli komut reddedilir (preview + --apply, JSON + insan); --allow-relative kurar; status uyarır', () => {
  const { home, resolved } = mkHome({ hooks: { 'relative-guard': RELATIVE_GUARD, notice: NOTICE } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const preview = logsOf((out, err) => cmdHooksInstall({ resolved, json: true, log: (x) => out.push(x), errorLog: (x) => err.push(x) }));
  assert.equal(preview.code, 1);
  assert.equal(preview.out, '', 'JSON modunda hata stderr\'de');
  assert.ok(preview.err.includes('relative-guard') && preview.err.includes('--allow-relative'), preview.err);
  const applied = logsOf((out, err) => cmdHooksInstall({ resolved, apply: true, log: (x) => out.push(x), errorLog: (x) => err.push(x) }));
  assert.equal(applied.code, 1);
  assert.ok(applied.err.includes('relative-guard'));
  assert.ok(!fs.existsSync(claudeFile), 'ret durumunda hiçbir config yazılmaz');
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')));
  // Tek hook seçilince de reddedilir; göreli olmayan hook tek başına kurulur.
  const one = logsOf((out, err) => cmdHooksInstall({ resolved, names: ['relative-guard'], log: () => {}, errorLog: (x) => err.push(x) }));
  assert.equal(one.code, 1);
  const noticeOnly = logsOf((out) => cmdHooksInstall({ resolved, names: ['notice'], json: true, log: (x) => out.push(x) }));
  assert.equal(noticeOnly.code, 0);

  // allowRelative: önizleme plan verir, --apply yazar (yedek + günlük).
  const allowed = logsOf((out) => cmdHooksInstall({ resolved, allowRelative: true, json: true, log: (x) => out.push(x) }));
  assert.equal(allowed.code, 0);
  const allowedPlan = JSON.parse(allowed.out);
  assert.equal(allowedPlan.actions.filter((a) => a.kind === 'hooks-add').length, 6);
  const allowedApply = logsOf((out) => cmdHooksInstall({ resolved, allowRelative: true, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(allowedApply.code, 0, allowedApply.out);
  assert.equal(readJson(claudeFile).hooks.PreToolUse[0].hooks[0].command, 'node guard.js');

  const statusHuman = logsOf((out) => cmdHooksStatus({ resolved, log: (x) => out.push(x) }));
  assert.equal(statusHuman.code, 0);
  assert.ok(statusHuman.out.includes('relative-guard') && statusHuman.out.includes('--allow-relative'));
  assert.equal(statusHuman.out.split('\n').filter((l) => l.includes('relative path')).length, 1);
  const statusJson = logsOf((out) => cmdHooksStatus({ resolved, json: true, log: (x) => out.push(x) }));
  assert.equal(statusJson.code, 0);
  assert.equal(JSON.parse(statusJson.out).hooks.find((h) => h.name === 'relative-guard').relativeCommand, true);

  // registry gate: göreli komut hook tanımı kapıyı `hooks-relative-command` ile düşürür.
  const gate = runRegistryGate({ resolved });
  assert.equal(gate.checks.hooks.ok, false);
  assert.deepEqual(gate.checks.hooks.relative, ['relative-guard']);
  assert.ok(gate.failures.includes('hooks-relative-command'));
  const clean = mkHome({ hooks: { guard: GUARD } });
  const cleanGate = runRegistryGate({ resolved: clean.resolved });
  assert.deepEqual(cleanGate.checks.hooks, { ok: true, relative: [] });
  assert.ok(!cleanGate.failures.includes('hooks-relative-command'));
  const none = mkHome({ hooks: {} });
  assert.deepEqual(runRegistryGate({ resolved: none.resolved }).checks.hooks, { ok: true, relative: [] });
});

test('hooks install: preview yazmaz; --apply üç harness formatına yazar; ikinci kez idempotent; status', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD, notice: NOTICE } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const codexFile = path.join(home, '.codex', 'hooks.json');
  const cursorFile = path.join(home, '.cursor', 'hooks.json');

  const preview = logsOf((out) => cmdHooksInstall({ resolved, json: true, log: (x) => out.push(x) }));
  assert.equal(preview.code, 0);
  const plan = JSON.parse(preview.out);
  assert.equal(plan.applied, false);
  assert.equal(plan.actions.filter((a) => a.kind === 'hooks-add').length, 6, '2 hook x 3 harness');
  assert.equal(plan.signature, undefined, 'hub.signatures.json yokken alan eklenmez');
  assert.ok(!fs.existsSync(claudeFile) && !fs.existsSync(codexFile) && !fs.existsSync(cursorFile));

  const applied = logsOf((out) => cmdHooksInstall({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(applied.code, 0, applied.out);
  const appliedJson = JSON.parse(applied.out);
  assert.equal(appliedJson.applied, true);
  assert.equal(appliedJson.failed.length, 0);
  assert.equal(appliedJson.done.filter((a) => a.kind === 'hooks-add').length, 6);
  assert.equal(appliedJson.journal.ok, true);

  const claude = readJson(claudeFile);
  const codex = readJson(codexFile);
  const cursor = readJson(cursorFile);
  const nestedGuard = { matcher: 'Bash', hooks: [{ type: 'command', command: GUARD_CMD, timeout: 10 }] };
  const nestedNotice = { hooks: [{ type: 'command', command: NOTICE_CMD }] };
  assert.deepEqual(claude.hooks.PreToolUse, [nestedGuard]);
  assert.deepEqual(claude.hooks.SessionStart, [nestedNotice]);
  assert.deepEqual(codex.hooks.PreToolUse, [nestedGuard]);
  assert.deepEqual(codex.hooks.SessionStart, [nestedNotice]);
  assert.equal(cursor.version, 1);
  assert.deepEqual(cursor.hooks.preToolUse, [{ command: GUARD_CMD, matcher: 'Bash', timeout: 10 }]);
  assert.deepEqual(cursor.hooks.sessionStart, [{ command: NOTICE_CMD }]);
  const stateFile = path.join(home, '.wise-skill-hub', 'hooks-state.json');
  const state = readJson(stateFile);
  assert.equal(state.version, 1);
  assert.equal(state.installed.claude.guard.event, 'PreToolUse');
  assert.equal(state.installed.codex.guard.event, 'PreToolUse');
  assert.equal(state.installed.cursor.guard.event, 'preToolUse');

  // Geri alma günlüğü: ilk kurulum için tek kayıt; oluşturulan dosyalar `created` altında.
  const backupDir = path.join(home, `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
  const journal = readJournal({ backupDir });
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].command, 'hooks install');
  assert.deepEqual(journal.entries[0].entries, [], 'ilk kurulumda üzerine yazılan dosya yok');
  const created = journal.entries[0].created.map((p) => path.relative(home, p)).sort();
  assert.deepEqual(created, [
    path.join('.claude', 'settings.json'), path.join('.codex', 'hooks.json'), path.join('.cursor', 'hooks.json'),
    path.join('.wise-skill-hub', 'hooks-state.json'),
  ].sort());

  const statusBefore = logsOf((out) => cmdHooksStatus({ resolved, json: true, log: (x) => out.push(x) }));
  assert.equal(statusBefore.code, 0);
  const status = JSON.parse(statusBefore.out);
  for (const id of ['claude', 'codex', 'cursor']) {
    const row = status.harnesses.find((h) => h.id === id);
    assert.equal(row.status, 'ok');
    assert.deepEqual(row.installed.sort(), ['guard', 'notice']);
    assert.deepEqual(row.missing, []);
  }

  const again = logsOf((out) => cmdHooksInstall({ resolved, json: true, log: (x) => out.push(x) }));
  const againJson = JSON.parse(again.out);
  assert.equal(againJson.actions.every((a) => a.kind === 'hooks-identical'), true);
  const againApply = logsOf((out) => cmdHooksInstall({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(againApply.code, 0);
  assert.deepEqual(readJson(claudeFile), claude);
  assert.deepEqual(readJson(codexFile), codex);
  assert.deepEqual(readJson(cursorFile), cursor);
});

test('hooks install: mevcut kullanıcı ayarları/yorumları korunur, update+remove yedeklenir (aynı gün ezilmez)', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const codexFile = path.join(home, '.codex', 'hooks.json');
  const cursorFile = path.join(home, '.cursor', 'hooks.json');
  const existingClaude = {
    model: 'gpt-5',
    permissions: { allow: ['Bash(ls)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'user-claude-hook' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'user-stop-hook' }] }],
    },
  };
  const existingCodex = {
    description: 'user hooks',
    hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'user-codex-hook' }] }] },
  };
  const existingCursor = {
    version: 1,
    hooks: { afterFileEdit: [{ command: 'user-cursor-hook' }] },
  };
  writeJson(claudeFile, existingClaude);
  writeJson(codexFile, existingCodex);
  writeJson(cursorFile, existingCursor);

  const install = logsOf((out) => cmdHooksInstall({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(install.code, 0, install.out);
  const claude = readJson(claudeFile);
  assert.equal(claude.model, 'gpt-5');
  assert.deepEqual(claude.permissions, existingClaude.permissions);
  assert.equal(claude.hooks.PreToolUse.length, 2);
  assert.equal(claude.hooks.PreToolUse[0].hooks[0].command, 'user-claude-hook');
  assert.equal(claude.hooks.PreToolUse[1].hooks[0].command, GUARD_CMD);
  assert.equal(claude.hooks.Stop[0].hooks[0].command, 'user-stop-hook');
  const codex = readJson(codexFile);
  assert.equal(codex.description, 'user hooks');
  assert.equal(codex.hooks.SessionEnd[0].hooks[0].command, 'user-codex-hook');
  assert.equal(codex.hooks.PreToolUse.length, 1);
  const cursor = readJson(cursorFile);
  assert.equal(cursor.hooks.afterFileEdit[0].command, 'user-cursor-hook');
  assert.equal(cursor.hooks.preToolUse.length, 1);
  const backupDir = path.join(home, `wise-skill-hub-backup-${new Date().toISOString().slice(0, 10)}`);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.json')), existingClaude);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'codex', 'hooks.json')), existingCodex);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'cursor', 'hooks.json')), existingCursor);
  // Günlük: yedeklenen mevcut config'ler + oluşturulan state dosyası.
  const journal1 = readJournal({ backupDir }).entries[0];
  assert.equal(journal1.command, 'hooks install');
  assert.deepEqual(journal1.entries.map((e) => e.original).sort(), [claudeFile, codexFile, cursorFile].sort());
  assert.deepEqual(journal1.created, [path.join(home, '.wise-skill-hub', 'hooks-state.json')]);
  for (const e of journal1.entries) assert.ok(fs.existsSync(e.backup));

  // Tanım değişir: event + komut + matcher + timeout güncellenir.
  const updatedDef = {
    ...GUARD, event: 'PostToolUse', matcher: 'Write|Edit', command: 'node "$WISE_SKILL_HUB/hooks/guard-v2.js"', timeout: 20,
  };
  writeJson(path.join(home, 'hub', 'hooks', 'guard.json'), updatedDef);
  const beforeUpdate = { claude: readJson(claudeFile), codex: readJson(codexFile), cursor: readJson(cursorFile) };
  const updatePlan = logsOf((out) => cmdHooksInstall({ resolved, json: true, log: (x) => out.push(x) }));
  const updateActions = JSON.parse(updatePlan.out).actions;
  for (const id of ['claude', 'codex', 'cursor']) {
    const act = updateActions.find((a) => a.harness === id);
    assert.equal(act.kind, 'hooks-update', id);
  }
  const updateApply = logsOf((out) => cmdHooksInstall({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(updateApply.code, 0, updateApply.out);
  assert.deepEqual(readJson(claudeFile).hooks.PreToolUse, [
    { matcher: 'Write', hooks: [{ type: 'command', command: 'user-claude-hook' }] },
  ]);
  assert.deepEqual(readJson(claudeFile).hooks.PostToolUse, [
    { matcher: 'Write|Edit', hooks: [{ type: 'command', command: updatedDef.command, timeout: 20 }] },
  ]);
  assert.deepEqual(readJson(cursorFile).hooks.postToolUse, [
    { command: updatedDef.command, matcher: 'Write|Edit', timeout: 20 },
  ]);
  assert.ok(!readJson(cursorFile).hooks.preToolUse);
  // Aynı gün yedek ezilmez: ilk yedek (kullanıcı config) yerinde kalır, güncelleme öncesi durum sayı ekli yuvaya gider.
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.json')), existingClaude);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.1.json')), beforeUpdate.claude);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'codex', 'hooks.1.json')), beforeUpdate.codex);
  const journal = readJournal({ backupDir });
  assert.equal(journal.entries.length, 2, 'her uygulanan işlem tek günlük kaydı');
  assert.equal(journal.entries[0].command, 'hooks install');
  assert.ok(journal.entries[0].entries.some((e) => e.original === claudeFile && e.backup.endsWith('settings.1.json')));

  const afterUpdateClaude = readJson(claudeFile);
  const removePreview = logsOf((out) => cmdHooksRemove({ resolved, json: true, log: (x) => out.push(x) }));
  const removePlan = JSON.parse(removePreview.out);
  assert.equal(removePreview.code, 0);
  assert.equal(removePlan.actions.filter((a) => a.kind === 'hooks-remove').length, 3);
  assert.ok(fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')), 'preview silmedi');
  const removeApply = logsOf((out) => cmdHooksRemove({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(removeApply.code, 0, removeApply.out);
  const claudeAfter = readJson(claudeFile);
  assert.deepEqual(claudeAfter.hooks.PreToolUse, existingClaude.hooks.PreToolUse);
  assert.deepEqual(claudeAfter.hooks.Stop, existingClaude.hooks.Stop);
  assert.equal(claudeAfter.hooks.PostToolUse, undefined);
  assert.equal(readJson(codexFile).description, 'user hooks');
  assert.deepEqual(readJson(codexFile).hooks.SessionEnd, existingCodex.hooks.SessionEnd);
  assert.equal(readJson(codexFile).hooks.PostToolUse, undefined);
  assert.deepEqual(readJson(cursorFile).hooks.afterFileEdit, existingCursor.hooks.afterFileEdit);
  assert.equal(readJson(cursorFile).hooks.postToolUse, undefined);
  assert.equal(readJson(cursorFile).version, 1);
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')), 'boş state dosyası temizlendi');
  // Kaldırma da günlüklenir: config'ler + silinmeden önce yedeklenen state dosyası.
  const journal3 = readJournal({ backupDir });
  assert.equal(journal3.entries.length, 3);
  assert.equal(journal3.entries[0].command, 'hooks remove');
  const originals = journal3.entries[0].entries.map((e) => e.original);
  assert.ok(originals.includes(claudeFile) && originals.includes(path.join(home, '.wise-skill-hub', 'hooks-state.json')));
  // Kaldırma öncesi (güncelleme sonrası) config üçüncü yuvaya gider; ilk iki yedek yerinde kalır.
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.2.json')), afterUpdateClaude);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.json')), existingClaude);
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.1.json')), beforeUpdate.claude);
});

test('hooks: fresh install+remove config dosyalarını temizler; state kaybı identical ile onarılır', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const codexFile = path.join(home, '.codex', 'hooks.json');
  const cursorFile = path.join(home, '.cursor', 'hooks.json');
  assert.equal(cmdHooksInstall({ resolved, apply: true, ...silent }), 0);
  assert.equal(cmdHooksRemove({ resolved, apply: true, ...silent }), 0);
  assert.deepEqual(readJson(claudeFile), {});
  assert.deepEqual(readJson(codexFile), {});
  assert.deepEqual(readJson(cursorFile), { version: 1 });
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')));

  // State yokken config'te birebir aynı kayıt varsa: identical + apply state'i kaydeder, config'e dokunmaz.
  writeJson(claudeFile, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: GUARD_CMD, timeout: 10 }] }] } });
  const preview = logsOf((out) => cmdHooksInstall({ resolved, json: true, harnessIds: 'claude', log: (x) => out.push(x) }));
  const pj = JSON.parse(preview.out);
  assert.equal(pj.actions.length, 1);
  assert.equal(pj.actions[0].kind, 'hooks-identical');
  const before = fs.readFileSync(claudeFile, 'utf8');
  assert.equal(cmdHooksInstall({ resolved, apply: true, harnessIds: 'claude', ...silent }), 0);
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), before);
  const state = readJson(path.join(home, '.wise-skill-hub', 'hooks-state.json'));
  assert.equal(state.installed.claude.guard.event, 'PreToolUse');
});

test('hooks: harness/event filtreleri, unsupported harness, JSON hata durumları', () => {
  const { home, resolved } = mkHome({
    dirs: ['.claude', '.codex', '.cursor', '.copilot'],
    hooks: {
      guard: { ...GUARD, harnesses: ['cursor'] },
      interrupt: { name: 'interrupt', event: 'Interrupt', command: 'node "$WISE_SKILL_HUB/hooks/interrupt.js"' },
      'copilot-only': { name: 'copilot-only', event: 'PreToolUse', command: 'node "$WISE_SKILL_HUB/hooks/cp.js"', harnesses: ['copilot'] },
    },
  });
  const plan = buildHooksPlan({ resolved });
  assert.equal(plan.ok, true);
  const guardActions = plan.actions.filter((a) => a.name === 'guard');
  assert.equal(guardActions.length, 1);
  assert.equal(guardActions[0].harness, 'cursor');
  assert.equal(guardActions[0].kind, 'hooks-add');
  const interruptActions = plan.actions.filter((a) => a.name === 'interrupt');
  assert.equal(interruptActions.find((a) => a.harness === 'claude').kind, 'hooks-unsupported');
  assert.equal(interruptActions.find((a) => a.harness === 'cursor').kind, 'hooks-unsupported');
  assert.equal(interruptActions.find((a) => a.harness === 'codex').kind, 'hooks-add');
  const copilotActions = plan.actions.filter((a) => a.name === 'copilot-only');
  assert.equal(copilotActions.length, 1);
  assert.equal(copilotActions[0].kind, 'hooks-unsupported');
  assert.ok(!fs.existsSync(path.join(home, '.cursor', 'hooks.json')));
  assert.equal(cmdHooksInstall({ resolved, apply: true, ...silent }), 0);
  assert.ok(fs.existsSync(path.join(home, '.cursor', 'hooks.json')));
  assert.ok(!fs.existsSync(path.join(home, '.copilot', 'hooks.json')));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'settings.json')), 'sadece cursor hook kuruldu');

  const status = logsOf((out) => cmdHooksStatus({ resolved, json: true, log: (x) => out.push(x) }));
  assert.equal(status.code, 0);
  const sj = JSON.parse(status.out);
  assert.equal(sj.harnesses.find((h) => h.id === 'copilot').status, 'unsupported');

  const errors = [];
  const errLogger = (x) => errors.push(x);
  assert.equal(cmdHooksInstall({ resolved, names: ['missing'], log: () => {}, errorLog: errLogger }), 1);
  assert.equal(cmdHooksInstall({ resolved, names: ['Bad Name'], log: () => {}, errorLog: errLogger }), 1);
  assert.equal(cmdHooksInstall({ resolved, names: ['guard'], harnessIds: 'nope', log: () => {}, errorLog: errLogger }), 1);
  const brokenHome = mkHome({ hooks: { broken: '{ bozuk' } });
  assert.equal(cmdHooksInstall({ resolved: brokenHome.resolved, names: ['broken'], log: () => {}, errorLog: errLogger }), 1);
  assert.equal(errors.length, 4);
});

test('hooks: geçersiz/bozuk harness config yazılmaz; symlink atlanır; bozuk state planı durdurur', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const codexFile = path.join(home, '.codex', 'hooks.json');
  const cursorFile = path.join(home, '.cursor', 'hooks.json');
  write(claudeFile, '{ bozuk');
  const plan = buildHooksPlan({ resolved });
  assert.equal(plan.ok, true);
  assert.ok(plan.actions.some((a) => a.kind === 'hooks-config-invalid' && a.harness === 'claude'));
  assert.ok(plan.actions.some((a) => a.kind === 'hooks-add' && a.harness === 'codex'));
  const jsonApply = logsOf((out) => cmdHooksInstall({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(jsonApply.code, 1);
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), '{ bozuk');
  assert.ok(readJson(codexFile).hooks.PreToolUse);
  assert.ok(readJson(cursorFile).hooks.preToolUse);

  // Symlink hedef: takip edilmez, dış dosya değişmez.
  const home2 = mkHome({ hooks: { guard: GUARD } });
  const outside = path.join(home2.home, 'outside-settings.json');
  writeJson(outside, { model: 'outside' });
  fs.symlinkSync(outside, path.join(home2.home, '.claude', 'settings.json'), 'file');
  const symlinkPlan = buildHooksPlan({ resolved: home2.resolved, harnessIds: 'claude' });
  assert.equal(symlinkPlan.actions[0].kind, 'hooks-skip-link');
  assert.equal(cmdHooksInstall({ resolved: home2.resolved, harnessIds: 'claude', apply: true, ...silent }), 0);
  assert.deepEqual(readJson(outside), { model: 'outside' });
  assert.ok(fs.lstatSync(path.join(home2.home, '.claude', 'settings.json')).isSymbolicLink());

  // Bozuk veya symlink state dosyası: plan hata verir, hiçbir config yazılmaz.
  const home3 = mkHome({ hooks: { guard: GUARD } });
  write(path.join(home3.home, '.wise-skill-hub', 'hooks-state.json'), '{ bozuk');
  const errs = [];
  const code = cmdHooksInstall({ resolved: home3.resolved, apply: true, log: () => {}, errorLog: (x) => errs.push(x) });
  assert.equal(code, 1);
  assert.ok(errs.join('\n').includes('hooks durum') || errs.join('\n').includes('hooks state'));
  assert.ok(!fs.existsSync(path.join(home3.home, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(home3.home, '.codex', 'hooks.json')));
});

test('hooks install --apply: hub.signatures.json varsa önce doğrulanır; başarısızsa signature-invalid ile reddedilir', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const sigFile = path.join(home, 'hub', 'hub.signatures.json');
  // Dosya yok: doğrulama çağrılmaz.
  let calls = 0;
  const verifyImpl = () => { calls += 1; return { ok: false, errors: ['summary-mismatch'] }; };
  assert.equal(cmdHooksInstall({ resolved, apply: true, verifyImpl, ...silent }), 0);
  assert.equal(calls, 0);
  assert.equal(readJson(claudeFile).hooks.PreToolUse[0].hooks[0].command, GUARD_CMD);
  fs.rmSync(claudeFile);
  fs.rmSync(path.join(home, '.wise-skill-hub', 'hooks-state.json'));

  // Dosya var + doğrulama başarısız: --apply yazar değil, exit 1; önizleme uyarı verir (exit 0).
  write(sigFile, '{"version":1}');
  assert.deepEqual(hubSignatureState({ resolved, verifyImpl }), { present: true, ok: false, errors: ['summary-mismatch'], file: sigFile });
  const refused = logsOf((out, err) => cmdHooksInstall({ resolved, apply: true, verifyImpl, log: (x) => out.push(x), errorLog: (x) => err.push(x) }));
  assert.equal(refused.code, 1);
  assert.ok(refused.err.includes('summary-mismatch') && refused.err.includes('signature'), refused.err);
  assert.ok(!fs.existsSync(claudeFile), 'imza geçersizken config yazılmaz');
  assert.equal(calls, 2);
  const previewHuman = logsOf((out) => cmdHooksInstall({ resolved, verifyImpl, log: (x) => out.push(x) }));
  assert.equal(previewHuman.code, 0);
  assert.ok(previewHuman.out.includes('Warning') && previewHuman.out.includes('summary-mismatch'), previewHuman.out);
  const previewJson = logsOf((out) => cmdHooksInstall({ resolved, verifyImpl, json: true, log: (x) => out.push(x) }));
  assert.equal(previewJson.code, 0);
  assert.deepEqual(JSON.parse(previewJson.out).signature, { ok: false, errors: ['summary-mismatch'] });

  // Doğrulama başarılı: kurulur; verifyImpl verilmezse gerçek verifyHubSignatures çalışır (geçersiz dosya → reddedilir).
  const okVerify = () => ({ ok: true, errors: [] });
  const okApply = logsOf((out) => cmdHooksInstall({ resolved, apply: true, verifyImpl: okVerify, json: true, log: (x) => out.push(x) }));
  assert.equal(okApply.code, 0, okApply.out);
  assert.deepEqual(JSON.parse(okApply.out).signature, { ok: true, errors: [] });
  assert.ok(readJson(claudeFile).hooks.PreToolUse);
  fs.rmSync(claudeFile);
  fs.rmSync(path.join(home, '.wise-skill-hub', 'hooks-state.json'));
  const real = logsOf((out, err) => cmdHooksInstall({ resolved, apply: true, log: (x) => out.push(x), errorLog: (x) => err.push(x) }));
  assert.equal(real.code, 1);
  assert.ok(real.err.includes('signature-invalid'), real.err);
  assert.ok(!fs.existsSync(claudeFile));
  // Symlink imza dosyası: unsafe sayılır, reddedilir.
  fs.rmSync(sigFile);
  const outsideSig = path.join(home, 'outside-signatures.json');
  write(outsideSig, '{"version":1}');
  fs.symlinkSync(outsideSig, sigFile, 'file');
  const linked = logsOf((out, err) => cmdHooksInstall({ resolved, apply: true, log: () => {}, errorLog: (x) => err.push(x) }));
  assert.equal(linked.code, 1);
  assert.ok(linked.err.includes('signature-unsafe'), linked.err);
});

test('hooks remove: tanım silinmiş olsa bile state üzerinden kaldırır; olmayan ad hata verir', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  assert.equal(cmdHooksInstall({ resolved, apply: true, ...silent }), 0);
  fs.rmSync(path.join(home, 'hub', 'hooks', 'guard.json'));
  const preview = buildHooksPlan({ resolved, mode: 'remove' });
  assert.equal(preview.ok, true);
  assert.equal(preview.actions.filter((a) => a.kind === 'hooks-remove').length, 3);
  assert.equal(cmdHooksRemove({ resolved, apply: true, ...silent }), 0);
  assert.deepEqual(readJson(path.join(home, '.claude', 'settings.json')), {});
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')));
  const errs = [];
  assert.equal(cmdHooksRemove({ resolved, names: ['ghost'], log: () => {}, errorLog: (x) => errs.push(x) }), 1);
  assert.ok(errs.length > 0);
});

test('hooks remove: kullanıcı düzenlemiş kayda dokunulmaz (exit 1, state korunur); eski state temizlenir (exit 0, bilgi satırı)', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD, notice: NOTICE } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const stateFile = path.join(home, '.wise-skill-hub', 'hooks-state.json');
  assert.equal(cmdHooksInstall({ resolved, apply: true, ...silent }), 0);
  // Kullanıcı guard komutunu ve matcher'ı düzenledi; notice'a dokunmadı.
  const edited = readJson(claudeFile);
  edited.hooks.PreToolUse = [{ matcher: 'Bash|Write', hooks: [{ type: 'command', command: 'node "$HOME/hub/hooks/guard.js" --strict', timeout: 10 }] }];
  writeJson(claudeFile, edited);
  const untouched = fs.readFileSync(claudeFile, 'utf8');
  const stateBefore = readJson(stateFile);

  const preview = logsOf((out) => cmdHooksRemove({ resolved, names: ['guard'], harnessIds: 'claude', log: (x) => out.push(x) }));
  assert.equal(preview.code, 1, 'önizleme de dürüst: 1');
  assert.ok(preview.out.includes('hooks-edited') && preview.out.includes(claudeFile), preview.out);
  assert.ok(preview.out.includes('manually') || preview.out.includes('elle'));
  const previewJson = logsOf((out) => cmdHooksRemove({ resolved, names: ['guard'], harnessIds: 'claude', json: true, log: (x) => out.push(x) }));
  assert.equal(previewJson.code, 1);
  const pj = JSON.parse(previewJson.out);
  assert.equal(pj.edited, 1);
  assert.equal(pj.actions[0].kind, 'hooks-edited');
  assert.equal(pj.actions[0].file, claudeFile);

  const applied = logsOf((out) => cmdHooksRemove({ resolved, names: ['guard'], harnessIds: 'claude', apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(applied.code, 1, applied.out);
  const aj = JSON.parse(applied.out);
  assert.deepEqual(aj.done, []);
  assert.equal(aj.failed.length, 1);
  assert.equal(aj.failed[0].kind, 'hooks-edited');
  assert.equal(aj.stateWritten, false);
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), untouched, 'düzenlenmiş kayıt olduğu gibi kalır');
  assert.deepEqual(readJson(stateFile), stateBefore, 'state korunur (sonraki remove yine hatırlatır)');

  // İnsan modunda apply: bilgi satırı + özet.
  const human = logsOf((out) => cmdHooksRemove({ resolved, names: ['guard'], harnessIds: 'claude', apply: true, log: (x) => out.push(x) }));
  assert.equal(human.code, 1);
  assert.ok(human.out.includes('hooks-edited') && human.out.includes('left untouched'));

  // Eski state (kayıt config'te hiç yok, kullanıcı sildi): exit 0, state temizlenir, bilgi satırı.
  const home2 = mkHome({ hooks: { guard: GUARD } });
  assert.equal(cmdHooksInstall({ resolved: home2.resolved, apply: true, ...silent }), 0);
  writeJson(path.join(home2.home, '.claude', 'settings.json'), {});
  const stalePreview = logsOf((out) => cmdHooksRemove({ resolved: home2.resolved, harnessIds: 'claude', log: (x) => out.push(x) }));
  assert.equal(stalePreview.code, 0);
  assert.ok(stalePreview.out.includes('hooks-absent') && stalePreview.out.includes('stale state'));
  const stale = logsOf((out) => cmdHooksRemove({ resolved: home2.resolved, harnessIds: 'claude', apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(stale.code, 0);
  const sj = JSON.parse(stale.out);
  assert.deepEqual(sj.done, []);
  assert.equal(sj.failed.length, 0);
  assert.deepEqual(sj.clearedStale, ['claude/guard']);
  assert.equal(sj.stateWritten, true);
  const state2 = readJson(path.join(home2.home, '.wise-skill-hub', 'hooks-state.json'));
  assert.equal(state2.installed.claude, undefined, 'yalnız claude/guard state temizlendi');
  assert.ok(state2.installed.codex.guard);
  const staleHuman = logsOf((out) => cmdHooksRemove({ resolved: home2.resolved, harnessIds: 'claude', log: (x) => out.push(x) }));
  // İkinci çağrıda state'te claude/guard yok: aksiyon yok, "nothing to process".
  assert.equal(staleHuman.code, 0);
  // Gerçek kayıt kaldırma exit 0.
  assert.equal(cmdHooksRemove({ resolved: home2.resolved, apply: true, ...silent }), 0);
  assert.deepEqual(readJson(path.join(home2.home, '.codex', 'hooks.json')), {});
});

test('CLI hooks: list/status/install preview+apply/remove --json ve help', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  void resolved;
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: path.join(__dirname, '..') });
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('wisehub hooks list'));
  const listed = run('hooks', 'list', '--json');
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).hooks[0].name, 'guard');
  assert.equal(JSON.parse(listed.stdout).hooks[0].relativeCommand, false);
  const preview = run('hooks', 'install', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).actions.filter((a) => a.kind === 'hooks-add').length, 3);
  const applied = run('hooks', 'install', '--apply', '--json');
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).done.length, 3);
  const status = run('hooks', 'status', '--json');
  assert.equal(status.status, 0, status.stderr);
  assert.ok(JSON.parse(status.stdout).harnesses.every((h) => h.status === 'ok'));
  const removed = run('hooks', 'remove', '--apply', '--json');
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(readJson(path.join(home, '.cursor', 'hooks.json')), { version: 1 });
});

test('CLI hooks: göreli komut CLI üzerinden reddedilir (exit 1, yazmaz)', () => {
  const { home } = mkHome({ hooks: { 'relative-guard': RELATIVE_GUARD } });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: path.join(__dirname, '..') });
  const preview = run('hooks', 'install', '--json');
  assert.equal(preview.status, 1);
  assert.ok(preview.stderr.includes('relative') && preview.stderr.includes('relative-guard'), preview.stderr);
  const applied = run('hooks', 'install', '--apply', '--json');
  assert.equal(applied.status, 1);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'settings.json')));
});

test('doctor: geçersiz hook tanımı hook.invalid error üretir; geçerli tanım temizdir', () => {
  const bad = mkHome({ hooks: { broken: '{ bozuk' } });
  const badRes = runDoctor({ resolved: bad.resolved });
  assert.ok(badRes.issues.some((i) => i.code === 'hook.invalid' && i.name === 'broken' && i.severity === 'error'));
  const good = mkHome({ hooks: { guard: GUARD } });
  const goodRes = runDoctor({ resolved: good.resolved });
  assert.ok(!goodRes.issues.some((i) => i.code === 'hook.invalid'));
});
