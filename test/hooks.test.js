'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('node:child_process');
const {
  resolveConfig, validateHookDefinition, collectHookDefinitions, buildHooksPlan, applyHooksPlan,
  cmdHooksList, cmdHooksStatus, cmdHooksInstall, cmdHooksRemove, HOOK_EVENTS, MANAGED_HARNESS_IDS,
  runDoctor,
} = require('../wise-skill-hub.js');

const BIN = path.join(__dirname, '..', 'wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-hooks-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2) + '\n'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function logsOf(fn) { const out = []; const err = []; const code = fn(out, err); return { code, out: out.join('\n'), err: err.join('\n') }; }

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

const GUARD = {
  name: 'guard', description: 'Guard destructive commands', event: 'PreToolUse',
  matcher: 'Bash', command: 'node guard.js', timeout: 10,
};
const NOTICE = {
  name: 'notice', description: 'Session start notice', event: 'SessionStart',
  command: 'node notice.js',
};

test('validateHookDefinition: geçerli normalizasyon + geçersiz alanlar', () => {
  const ok = validateHookDefinition({
    name: 'guard', description: '  desc  ', event: 'PreToolUse', matcher: ' Bash ',
    command: '  node guard.js  ', timeout: 10, harnesses: ['claude', 'codex', 'claude'],
  }, 'guard');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.hook, {
    name: 'guard', description: 'desc', event: 'PreToolUse', matcher: 'Bash',
    command: 'node guard.js', timeout: 10, harnesses: ['claude', 'codex'],
  });
  const minimal = validateHookDefinition({ name: 'a', event: 'Stop', command: 'echo ok' });
  assert.deepEqual(minimal.hook, { name: 'a', description: '', event: 'Stop', command: 'echo ok' });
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

test('collectHookDefinitions: geçerli/bozuk/yanlış ad/symlink; cmdHooksList insan+JSON', () => {
  const { home, hub, resolved } = mkHome({
    hooks: {
      guard: GUARD,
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
  assert.equal(byName.broken.valid, false);
  assert.equal(byName.mismatch.valid, false);
  assert.equal(byName.linked.valid, false);
  assert.equal(byName.linked.error, 'symlink-or-non-regular');

  const human = logsOf((out, err) => cmdHooksList({ resolved, log: (x) => out.push(x), errorLog: (x) => err.push(x) }));
  assert.equal(human.code, 0);
  assert.ok(human.out.includes('guard') && human.out.includes('PreToolUse') && human.out.includes('node guard.js'));
  assert.ok(human.out.includes('broken') && human.out.includes('geçersiz') || human.out.includes('invalid'));
  const json = logsOf((out) => cmdHooksList({ resolved, json: true, log: (x) => out.push(x) }));
  assert.equal(json.code, 0);
  const parsed = JSON.parse(json.out);
  assert.equal(parsed.hooks.length, 4);
  assert.equal(parsed.hooks.find((h) => h.name === 'guard').valid, true);
  assert.equal(parsed.hooks.find((h) => h.name === 'broken').valid, false);
  assert.ok(!JSON.stringify(parsed).includes('outside-hook'));

  const empty = mkHome({ hooks: {} });
  const emptyOut = logsOf((out) => cmdHooksList({ resolved: empty.resolved, log: (x) => out.push(x) }));
  assert.equal(emptyOut.code, 0);
  assert.ok(emptyOut.out.includes('No hook definitions'));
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
  assert.ok(!fs.existsSync(claudeFile) && !fs.existsSync(codexFile) && !fs.existsSync(cursorFile));

  const applied = logsOf((out) => cmdHooksInstall({ resolved, apply: true, json: true, log: (x) => out.push(x) }));
  assert.equal(applied.code, 0, applied.out);
  const appliedJson = JSON.parse(applied.out);
  assert.equal(appliedJson.applied, true);
  assert.equal(appliedJson.failed.length, 0);
  assert.equal(appliedJson.done.filter((a) => a.kind === 'hooks-add').length, 6);

  const claude = readJson(claudeFile);
  const codex = readJson(codexFile);
  const cursor = readJson(cursorFile);
  const nestedGuard = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js', timeout: 10 }] };
  const nestedNotice = { hooks: [{ type: 'command', command: 'node notice.js' }] };
  assert.deepEqual(claude.hooks.PreToolUse, [nestedGuard]);
  assert.deepEqual(claude.hooks.SessionStart, [nestedNotice]);
  assert.deepEqual(codex.hooks.PreToolUse, [nestedGuard]);
  assert.deepEqual(codex.hooks.SessionStart, [nestedNotice]);
  assert.equal(cursor.version, 1);
  assert.deepEqual(cursor.hooks.preToolUse, [{ command: 'node guard.js', matcher: 'Bash', timeout: 10 }]);
  assert.deepEqual(cursor.hooks.sessionStart, [{ command: 'node notice.js' }]);
  const stateFile = path.join(home, '.wise-skill-hub', 'hooks-state.json');
  const state = readJson(stateFile);
  assert.equal(state.version, 1);
  assert.equal(state.installed.claude.guard.event, 'PreToolUse');
  assert.equal(state.installed.codex.guard.event, 'PreToolUse');
  assert.equal(state.installed.cursor.guard.event, 'preToolUse');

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

test('hooks install: mevcut kullanıcı ayarları/yorumları korunur, update+remove yedeklenir', () => {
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
  assert.equal(claude.hooks.PreToolUse[1].hooks[0].command, 'node guard.js');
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

  // Tanım değişir: event + komut + matcher + timeout güncellenir.
  const updatedDef = {
    ...GUARD, event: 'PostToolUse', matcher: 'Write|Edit', command: 'node guard-v2.js', timeout: 20,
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
    { matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'node guard-v2.js', timeout: 20 }] },
  ]);
  assert.deepEqual(readJson(cursorFile).hooks.postToolUse, [
    { command: 'node guard-v2.js', matcher: 'Write|Edit', timeout: 20 },
  ]);
  assert.ok(!readJson(cursorFile).hooks.preToolUse);
  // Update backup'i bir önceki (kurulu) config'i taşır.
  assert.deepEqual(readJson(path.join(backupDir, 'hooks', 'claude', 'settings.json')), beforeUpdate.claude);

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
});

test('hooks: fresh install+remove config dosyalarını temizler; state kaybı identical ile onarılır', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  const claudeFile = path.join(home, '.claude', 'settings.json');
  const codexFile = path.join(home, '.codex', 'hooks.json');
  const cursorFile = path.join(home, '.cursor', 'hooks.json');
  assert.equal(cmdHooksInstall({ resolved, apply: true, log: () => {}, errorLog: () => {} }), 0);
  assert.equal(cmdHooksRemove({ resolved, apply: true, log: () => {}, errorLog: () => {} }), 0);
  assert.deepEqual(readJson(claudeFile), {});
  assert.deepEqual(readJson(codexFile), {});
  assert.deepEqual(readJson(cursorFile), { version: 1 });
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')));

  // State yokken config'te birebir aynı kayıt varsa: identical + apply state'i kaydeder, config'e dokunmaz.
  writeJson(claudeFile, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js', timeout: 10 }] }] } });
  const preview = logsOf((out) => cmdHooksInstall({ resolved, json: true, harnessIds: 'claude', log: (x) => out.push(x) }));
  const pj = JSON.parse(preview.out);
  assert.equal(pj.actions.length, 1);
  assert.equal(pj.actions[0].kind, 'hooks-identical');
  const before = fs.readFileSync(claudeFile, 'utf8');
  assert.equal(cmdHooksInstall({ resolved, apply: true, harnessIds: 'claude', log: () => {}, errorLog: () => {} }), 0);
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), before);
  const state = readJson(path.join(home, '.wise-skill-hub', 'hooks-state.json'));
  assert.equal(state.installed.claude.guard.event, 'PreToolUse');
});

test('hooks: harness/event filtreleri, unsupported harness, JSON hata durumları', () => {
  const { home, resolved } = mkHome({
    dirs: ['.claude', '.codex', '.cursor', '.copilot'],
    hooks: {
      guard: { ...GUARD, harnesses: ['cursor'] },
      interrupt: { name: 'interrupt', event: 'Interrupt', command: 'node interrupt.js' },
      'copilot-only': { name: 'copilot-only', event: 'PreToolUse', command: 'node cp.js', harnesses: ['copilot'] },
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
  assert.equal(cmdHooksInstall({ resolved, apply: true, log: () => {}, errorLog: () => {} }), 0);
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
  assert.equal(cmdHooksInstall({ resolved: home2.resolved, harnessIds: 'claude', apply: true, log: () => {}, errorLog: () => {} }), 0);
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

test('hooks remove: tanım silinmiş olsa bile state üzerinden kaldırır; olmayan ad hata verir', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  assert.equal(cmdHooksInstall({ resolved, apply: true, log: () => {}, errorLog: () => {} }), 0);
  fs.rmSync(path.join(home, 'hub', 'hooks', 'guard.json'));
  const preview = buildHooksPlan({ resolved, mode: 'remove' });
  assert.equal(preview.ok, true);
  assert.equal(preview.actions.filter((a) => a.kind === 'hooks-remove').length, 3);
  assert.equal(cmdHooksRemove({ resolved, apply: true, log: () => {}, errorLog: () => {} }), 0);
  assert.deepEqual(readJson(path.join(home, '.claude', 'settings.json')), {});
  assert.ok(!fs.existsSync(path.join(home, '.wise-skill-hub', 'hooks-state.json')));
  const errs = [];
  assert.equal(cmdHooksRemove({ resolved, names: ['ghost'], log: () => {}, errorLog: (x) => errs.push(x) }), 1);
  assert.ok(errs.length > 0);
});

test('CLI hooks: list/status/install preview+apply/remove --json ve help', () => {
  const { home, resolved } = mkHome({ hooks: { guard: GUARD } });
  void resolved;
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: path.join(__dirname, '..') });
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('wise-skill-hub hooks list'));
  const listed = run('hooks', 'list', '--json');
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).hooks[0].name, 'guard');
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

test('doctor: geçersiz hook tanımı hook.invalid error üretir; geçerli tanım temizdir', () => {
  const bad = mkHome({ hooks: { broken: '{ bozuk' } });
  const badRes = runDoctor({ resolved: bad.resolved });
  assert.ok(badRes.issues.some((i) => i.code === 'hook.invalid' && i.name === 'broken' && i.severity === 'error'));
  const good = mkHome({ hooks: { guard: GUARD } });
  const goodRes = runDoctor({ resolved: good.resolved });
  assert.ok(!goodRes.issues.some((i) => i.code === 'hook.invalid'));
});
