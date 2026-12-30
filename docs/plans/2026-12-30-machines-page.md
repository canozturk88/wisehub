# Machines Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `/machines` page to the `registry serve` portal that lists saved machine states and compares this machine (live) or any two saved machines — showing what is missing here, what is only here, and what differs.

**Architecture:** A pure renderer module (`src/machines-page.js`) builds the HTML from a machine-state list and a compare plan; `src/registry.js` adds the `GET /machines` route, collects data (using `resolveMachineSource` + `planMachineCompare` + `attachExtras`), and links the page from `/` and `/dashboard`. `planMachineCompare` gains an optional `hereState` so two saved states can be compared without a live machine.

**Tech Stack:** Node >= 22, CommonJS, zero dependencies, `node:test`, server-side HTML with inline CSS (no external assets, no client JS).

**Spec:** `docs/specs/2026-12-30-machines-page-design.md`

## Global Constraints

- Node >= 22, CommonJS, zero dependencies; no external scripts/assets; no new client-side JS.
- Read-only page: no writes, no network, no git fetch. Saved states read via `resolveMachineSource({ resolved })` (`fetch: false`), like the CLI.
- Same behavior everywhere — no local/central mode flag. `a=this` (live, "This machine (live)") is offered only when `resolved.paths.skillsDir` is a real directory (lstat exists, `isDirectory()`, not symlink).
- Secrets never appear: only state-file fields (names, counts, hashes, versions, platform, timestamps), env **names**, and skill/agent/MCP/setup names. All dynamic text is HTML-escaped (`escapeHtml`).
- Every message key exists in `en` and `tr` with identical `{param}` placeholders (`test/messages.test.js`).
- Route `GET /machines` (+ `HEAD`) returns `HTML_HEADERS`; other methods keep the existing 405 behavior.
- Release metadata: `package.json` version `1.25.0`, CHANGELOG entry `## [1.25.0] - 2026-12-30`.
- README DOCS rules (`test/docs-links.test.js`): EN/TR heading and code-block parity, code lines <= 72 visible columns, total README <= 60000 chars.
- Run tests with `npm test` (or `node --test test/<file>.test.js` for one file).

## Review Focus

- **HTML-bearing names or query values** (skill/agent names, machine names, unknown `?a=`/`?b=` values) must be escaped everywhere — no raw `<...>` from state files or query in the page.
- **Secrets**: an MCP env value in `mcp/*.json` (e.g. `API_TOKEN: registry-secret-value`) never appears; missing-env rendering shows only the variable name, and only when A is the live machine.
- **Legacy hub with `machine.repo`**: `machines/*.json` live in the managed clone (`~/.wise-skill-hub/repos/<slug>`), not `hubRoot`; the page must show them (same source as CLI).
- **No live machine** (central server / hub without `skills/` directory): the "This machine (live)" option is disabled, defaults compare two saved machines, no crash, explanatory note shown.
- **Corrupt state file / unknown target**: invalid `machines/*.json` is skipped with a visible warning (basename only); unknown `?a=`/`?b=` keeps the page at 200 with a note and default selection.

---

### Task 1: Compare two saved machine states (`hereState`)

**Files:**
- Modify: `src/machine.js` (function `planMachineCompare`, lines 545-629; `module.exports`, lines 1506-1531)
- Test: `test/machine.test.js`

**Interfaces:**
- Consumes: existing `normalizeState`, `collectMachineState`, `machineError` in `src/machine.js`.
- Produces:
  - `planMachineCompare({ resolved, other, hereState = null, dirs = null, sourceDir = null, checkUpstream = false, name = null, now = new Date(), exclude = null } = {})` — when `hereState` is provided, `plan.here` is the normalized saved state (no live `collectMachineState`, no `resolved.paths.skillsDir` requirement); invalid `hereState` throws `machineError('invalid-here', ...)` (`e.code === 'EMACHINE'`). When `hereState` is null/undefined, behavior is unchanged.
  - Export `attachExtras` from `src/machine.js` (already defined at line 959; add it to `module.exports`).

- [ ] **Step 1: Write the failing test** — append to `test/machine.test.js`:

```js
test('planMachineCompare: hereState iki kayıtlı durumu karşılaştırır, geçersiz hereState reddedilir', () => {
  const m = twoMachines();
  try {
    const { states } = machine.listMachineStates({ dirs: [m.repo] });
    const mac = states.find((s) => s.slug === 'mac');
    const win = states.find((s) => s.slug === 'windows-1');
    const live = machine.planMachineCompare({ resolved: m.B, other: win, dirs: [m.repo], sourceDir: m.repo, now: m.t1 });
    const saved = machine.planMachineCompare({ resolved: m.B, other: win, hereState: mac, dirs: [m.repo], sourceDir: m.repo, now: m.t1 });
    assert.equal(saved.ok, true);
    assert.equal(saved.here.name, 'Mac');
    assert.equal(saved.here.savedAt, mac.savedAt);
    assert.deepEqual(names(saved.skills.onlyHere), names(live.skills.onlyHere));
    assert.deepEqual(names(saved.skills.install), names(live.skills.install));
    assert.deepEqual(names(saved.skills.ahead), names(live.skills.ahead));
    assert.deepEqual(saved.agents, live.agents);
    assert.deepEqual(saved.harnesses, live.harnesses);
    const reversed = machine.planMachineCompare({ resolved: m.A, other: mac, hereState: win, dirs: [m.repo], sourceDir: m.repo });
    assert.deepEqual(names(reversed.skills.onlyHere), ['x']);
    assert.deepEqual(names(reversed.skills.install), ['z']);
    assert.throws(
      () => machine.planMachineCompare({ resolved: m.B, other: win, hereState: { version: 2 } }),
      (e) => e.code === 'EMACHINE',
    );
    assert.equal(typeof machine.attachExtras, 'function');
  } finally {
    m.cleanup();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/machine.test.js`
Expected: FAIL — the new test fails (saved.here.name is not `'Mac'` because `hereState` is ignored; `machine.attachExtras` undefined).

- [ ] **Step 3: Implement `hereState` and export `attachExtras` in `src/machine.js`**

In `planMachineCompare`, add `hereState = null` to the destructured options and replace the live collection line:
```js
let here;
if (hereState) {
  const normalizedHere = normalizeState(hereState);
  if (!normalizedHere.ok) throw machineError('invalid-here', `planMachineCompare: invalid here state (${normalizedHere.error})`);
  here = normalizedHere.state;
} else {
  here = collectMachineState({ resolved, name: name || localMachineName(resolved), now });
}
```
Add `attachExtras,` to `module.exports`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/machine.test.js`
Expected: PASS (all tests in the file).

- [ ] **Step 5: Commit**

```bash
git add src/machine.js test/machine.test.js
git commit -m "feat: compare two saved machine states in planMachineCompare"
```

---

### Task 2: Messages (en/tr)

**Files:**
- Create: `src/messages-machines.js`
- Modify: `src/messages.js` — add `'messages-machines'` to `MESSAGE_FRAGMENTS` (line ~959); add `'site.machines'` to the `en` table near the `site.*` keys (line ~66-81) and to the `tr` table near its `site.*` keys (line ~538).
- Test: `test/messages.test.js`

**Interfaces:**
- Consumes: `t(lang, key, params)` from `src/messages.js`; fragment format `{ en: {...}, tr: {...} }`.
- Produces: `site.machines` and the `machines.*` keys below (exact strings; `{param}` placeholders identical in both languages).

Message table (`en` | `tr`):

```
site.machines                     Machines | Makineler
machines.title                    wisehub — Machines | wisehub — Makineler
machines.heading                  Machines | Makineler
machines.nav.dashboard            ← Dashboard | ← Dashboard
machines.nav.catalog              Catalog | Katalog
machines.list.heading             Saved machines ({count}) | Kayıtlı makineler ({count})
machines.list.empty               No saved machines yet. Save one with `wisehub machine save "<name>"` and share it with `wisehub machine push "<name>" --apply`. | Henüz kayıtlı makine yok. `wisehub machine save "<ad>"` ile kaydedin ve `wisehub machine push "<ad>" --apply` ile paylaşın.
machines.list.this                this machine | bu makine
machines.list.row                 {platform} · saved {savedAt} · wisehub {version} · skills {skills} · agents {agents} · MCP {mcp} · setups {setups} | {platform} · kayıt {savedAt} · wisehub {version} · skill {skills} · agent {agents} · MCP {mcp} · setup {setups}
machines.warn.invalidState        Skipped invalid machine state file: {file} ({error}) | Geçersiz makine durum dosyası atlandı: {file} ({error})
machines.pick.this                This machine (live) | Bu makine (canlı)
machines.compare.submit           Compare | Karşılaştır
machines.pick.labelA              A | A
machines.pick.labelB              B | B
machines.note.unknown             No machine named "{value}" was found; showing the default comparison. | "{value}" adlı makine bulunamadı; varsayılan karşılaştırma gösteriliyor.
machines.note.sameMachine         A and B are the same machine; the comparison shows no differences. | A ve B aynı makine; karşılaştırma fark göstermiyor.
machines.note.liveUnavailable     Live state of this machine is unavailable (no skills directory); showing saved machines only. | Bu makinenin canlı durumu kullanılamıyor (skills dizini yok); yalnız kayıtlı makineler gösteriliyor.
machines.summary.install          Missing on {a} | {a} tarafında eksik
machines.summary.update           Older on {a} | {a} tarafında eski
machines.summary.ahead            Newer on {a} | {a} tarafında yeni
machines.summary.conflict         Differs | Farklı
machines.summary.onlyHere         Only on {a} | Yalnızca {a} tarafında
machines.summary.same             Identical | Aynı
machines.section.missing          Missing on {a} — present on {b} ({count}) | {a} tarafında eksik — {b} tarafında var ({count})
machines.section.onlyHere         Only on {a} — not on {b} ({count}) | Yalnızca {a} tarafında var — {b} tarafında yok ({count})
machines.section.diff             Different versions ({count}) | Farklı sürümler ({count})
machines.line.none                None | Yok
machines.line.update              {name}: {here} ({a}) → {there} ({b}, newer) | {name}: {here} ({a}) → {there} ({b}, daha yeni)
machines.line.ahead               {name}: {here} ({a}, newer) → {there} ({b}) | {name}: {here} ({a}, daha yeni) → {there} ({b})
machines.line.conflict            {name}: {here} ({a}) vs {there} ({b}) — different content | {name}: {here} ({a}) ile {there} ({b}) — içerik farklı
machines.line.available           available from the hub | hub'dan alınabilir
machines.line.unavailable         content only on {b} — push it from there | içerik yalnızca {b} tarafında — oradan push edin
machines.kind.skill               Skill | Skill
machines.kind.agent               Agent | Agent
machines.kind.mcp                 MCP | MCP
machines.kind.setup               Setup | Setup
machines.line.item                {kind}: {name} | {kind}: {name}
machines.line.harness             {id}: {a} {here} · {b} {there} | {id}: {a} {here} · {b} {there}
machines.line.excluded            {name} ({sides}) | {name} ({sides})
machines.side.a                   only {a} | yalnız {a}
machines.side.b                   only {b} | yalnız {b}
machines.side.both                both | ikisinde de
machines.line.securityBlocked     {name}: {count} high-severity finding(s) | {name}: {count} yüksek önem bulgusu
machines.line.securityWarn        {name}: {count} finding(s) — medium {medium}, low {low} | {name}: {count} bulgu — orta {medium}, düşük {low}
machines.line.securityAccepted    {name}: {count} accepted finding(s) | {name}: {count} kabul edilmiş bulgu
machines.line.finding             {severity} · {code} · {file}:{line} | {severity} · {code} · {file}:{line}
machines.line.missingEnv          {name} (used by: {servers}) | {name} (kullanan: {servers})
machines.hint.missingEnv          Names only — values are never read or shown. | Yalnız adlar — değerler asla okunmaz veya gösterilmez.
```

Existing keys reused by the page (do not duplicate): `machine.common.noVersion`, `machine.compare.enabled`, `machine.compare.disabled`, `machine.compare.absent`, `machine.compare.same`, `machine.section.harnesses`, `machine.section.os`, `machine.section.excluded`, `machine.section.missingEnv`, `machine.section.security`, `machine.os.*`.

- [ ] **Step 1: Write the failing test** — append to `test/messages.test.js`:

```js
test('machines mesajları: en/tr temel anahtarlar ve site.machines', () => {
  assert.equal(t('en', 'machines.heading'), 'Machines');
  assert.equal(t('tr', 'machines.heading'), 'Makineler');
  assert.equal(t('en', 'site.machines'), 'Machines');
  assert.equal(t('tr', 'site.machines'), 'Makineler');
  assert.equal(t('en', 'machines.note.unknown', { value: 'x' }), 'No machine named "x" was found; showing the default comparison.');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/messages.test.js`
Expected: FAIL — unknown message key `machines.heading`.

- [ ] **Step 3: Implement** `src/messages-machines.js` with the `en`/`tr` tables above (module comment like the other fragments), register `'messages-machines'` in `MESSAGE_FRAGMENTS`, add `'site.machines'` to both main tables.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/messages.test.js`
Expected: PASS (including the generic en/tr parity and placeholder checks).

- [ ] **Step 5: Commit**

```bash
git add src/messages-machines.js src/messages.js test/messages.test.js
git commit -m "feat: machines page messages (en/tr)"
```

---

### Task 3: `src/machines-page.js` — pair selection + HTML renderer

**Files:**
- Create: `src/machines-page.js`
- Test: create `test/machines-page.test.js`

**Interfaces:**
- Consumes: `t` from `./messages.js`, `escapeHtml` from `./site.js`, `path.basename` for warning file names.
- Produces:
  - `resolveMachinePair({ a = null, b = null, states = [], localSlug = null, liveAvailable = true } = {})` → `{ a, b, notes }` where `a` is `{ kind: 'this' } | { kind: 'saved', slug } | null`, `b` is `{ kind: 'saved', slug } | null`, `notes` is an array of `{ code: 'unknown', value } | { code: 'same-machine' } | { code: 'live-unavailable' }`.
  - `renderMachinesPage({ lang = 'en', hubName = '', states = [], warnings = [], pair, plan = null, liveAvailable = false, localSlug = null } = {})` → full HTML document string.

`resolveMachinePair` rules (tested):
1. Lookup saved target: trim; match `slug === needle`, then case-insensitive `slug` or `name` (same as CLI `findMachine`).
2. Default `b`: first state in `states` (already savedAt-desc) whose slug !== `localSlug`; if none, `states[0]`; else `null`.
3. `b` param: found → `{ kind: 'saved', slug }`; unknown → note `{ code: 'unknown', value: raw }` then default `b`.
4. `a` param: `null`/`''`/`'this'` → `{ kind: 'this' }` if `liveAvailable`, else note `{ code: 'live-unavailable' }` and default `a`; saved found → `{ kind: 'saved', slug }`; unknown → note `{ code: 'unknown', value: raw }` then default `a`.
5. Default `a`: `{ kind: 'this' }` when `liveAvailable`; otherwise first state whose slug !== resolved `b`'s slug, else `states[0]`, else `null` (as `{ kind: 'saved', slug }`).
6. If `a` and `b` are both saved with the same slug → append note `{ code: 'same-machine' }` (once).

`renderMachinesPage` contract (exact strings the tests assert):
- `<!doctype html>` first; `<html lang="${escapeHtml(lang)}">`; `<title>${escapeHtml(t(lang,'machines.title'))}</title>`; inline `<style>` only; no `<script>`; nav links `<a href="/dashboard">…</a>` and `<a href="/">…</a>` using the nav messages; `<h1>` = `machines.heading`.
- Warnings list: each `warnings` entry as `t(lang,'machines.warn.invalidState',{file: path.basename(String(w.file||'')), error: String(w.error||'invalid')})`.
- `pair.notes` rendered as notes: `unknown` → `machines.note.unknown` with `{value}`, `same-machine` → `machines.note.sameMachine`, `live-unavailable` → `machines.note.liveUnavailable` (all escaped).
- Machines list inside `<section id="machines-list">`: `<h2>` = `machines.list.heading` with `{count: states.length}`; empty → `<p class="empty">` with `machines.list.empty`; rows:
  `<li class="machine" data-slug="${escapeHtml(s.slug)}"${s.slug === localSlug ? ' data-this="1"' : ''}>` containing escaped name, `<code>slug</code>`, badge `machines.list.this` when local, and one meta line `t(lang,'machines.list.row', { platform: `${(s.platform&&s.platform.os)||'-'}/${(s.platform&&s.platform.arch)||'?'}`, savedAt: s.savedAt||'-', version: s.wisehub||'-', skills: n, agents: n, mcp: n, setups: n })` (counts from `s.summary` or array lengths).
- When `states.length > 0`: `<form method="get" action="/machines">` with `<select id="a" name="a">` and `<select id="b" name="b">`, labels `machines.pick.labelA` / `machines.pick.labelB`, submit button `machines.compare.submit`. Select `a` starts with `<option value="this"` + ` selected` if `pair.a.kind === 'this'` + ` disabled` if `!liveAvailable`, label `machines.pick.this`; then one `<option value="${escapeHtml(s.slug)}"` per state (selected when `pair.a.kind === 'saved' && pair.a.slug === s.slug`), text = escaped `s.name`. Select `b`: saved options only (selected when `pair.b && pair.b.slug === s.slug`).
- When `plan` is non-null, `<section id="compare">`:
  - `<h2>` = `${labelA} ⇄ ${labelB}` (escaped), where `labelA` = `machines.pick.this` for `this`, else the state name matching `pair.a.slug` (fallback slug); `labelB` = state name for `pair.b.slug` (fallback slug).
  - Summary: for keys `install`, `update`, `ahead`, `conflict`, `onlyHere`, `same` render `<div class="stat" data-stat="${key}"><span class="stat-value">${n}</span><span class="stat-label">${escapeHtml(t(lang,`machines.summary.${key}`,{a:labelA}))}</span></div>`; `n` from `plan.skills[key].length` (`same` from `plan.skills.same.length`).
  - **Missing** section always rendered: `<h3>` = `machines.section.missing` `{a:labelA,b:labelB,count}`; count = `skills.install.length + agents.missingHere.length + mcp.missingHere.length + setups.missingHere.length`; items: each install skill `<li>` with `machines.line.item` `{kind: machines.kind.skill, name}` + escaped version (`s.version || t(lang,'machine.common.noVersion')`) + availability (`machines.line.available` if `s.available`, else `machines.line.unavailable` with `{b:labelB}`); then agents/MCP/setups `missingHere` as `machines.line.item` with their kind labels. If count 0 → `<p class="empty">` with `machines.line.none`.
  - **Only on A** section always rendered: `<h3>` = `machines.section.onlyHere` `{a:labelA,b:labelB,count}`; count = `skills.onlyHere.length + agents.missingThere.length + mcp.missingThere.length + setups.missingThere.length`; items: onlyHere skills as item lines with version, then agents/MCP/setups `missingThere`; count 0 → `machines.line.none`.
  - **Different versions** (only if `update+ahead+conflict` non-empty): `<h3>` = `machines.section.diff` `{count}`; each update → `machines.line.update`, ahead → `machines.line.ahead`, conflict → `machines.line.conflict` with `{name, a:labelA, b:labelB, here: version||noVersion, there: version||noVersion}`.
  - **Harnesses** (only if `Object.keys(plan.harnesses).length`): `<h3>` = `machine.section.harnesses`; per entry `<li>` = `machines.line.harness` `{id, a:labelA, b:labelB, here, there}` where `here`/`there` null → `machine.compare.absent`, true → `machine.compare.enabled`, false → `machine.compare.disabled`.
  - **OS notes** (only if `plan.osNotes.length`): `<h3>` = `machine.section.os` with `{here: platformString(plan.platform.here), there: platformString(plan.platform.there)}` (`"${os}/${arch}"` or `'-'`); lines = `t(lang, 'machine.os.' + code)`.
  - **Excluded** (only if `plan.excluded.length`): `<h3>` = `machine.section.excluded` `{count}`; lines `machines.line.excluded` `{name, sides}` where sides = `both` if `e.here && e.there`, else `a` if `e.here`, else `b`, rendered through `machines.side.*` with `{a:labelA,b:labelB}`.
  - **Security** (only if `plan.security` and any of blocked/warnings/accepted non-empty): `<h3>` = `machine.section.security` `{count: plan.security.scanned || 0}`; blocked entries → `machines.line.securityBlocked` `{name, count:b.high}` + each finding `machines.line.finding` `{severity,code,file,line}`; warnings → `machines.line.securityWarn` `{name, count:w.findings.length, medium:w.medium, low:w.low}` + findings; accepted → `machines.line.securityAccepted` `{name, count:a.count}`.
  - **Missing local env** (only if `pair.a.kind === 'this'` AND `plan.missingEnv.length`): `<h3>` = `machine.section.missingEnv` `{count}`; lines `machines.line.missingEnv` `{name, servers: (plan.missingEnvFrom[name]||[]).join(', ')}`; hint `machines.hint.missingEnv`.
  - If every core diff list is empty and there are no excluded/security/missingEnv lines → `<p class="same">` with `machine.compare.same` `{count: plan.skills.same.length}`.
- `plan === null` (no saved machines or no pair): render list + form only (no compare section).

- [ ] **Step 1: Write the failing tests** — create `test/machines-page.test.js`:

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { resolveMachinePair, renderMachinesPage } = require('../src/machines-page.js');

const MAC = { name: 'Mac', slug: 'mac', savedAt: '2026-12-28T10:00:00.000Z', wisehub: '1.25.0', platform: { os: 'darwin', arch: 'x64' }, summary: { skills: 1, agents: 0, mcp: 0, setups: 0 } };
const WIN = { name: 'Windows 1', slug: 'windows-1', savedAt: '2026-12-29T12:32:05.689Z', wisehub: '1.24.0', platform: { os: 'win32', arch: 'x64' }, summary: { skills: 1, agents: 0, mcp: 0, setups: 0 } };

function fixturePlan(over = {}) {
  return {
    skills: {
      install: [{ name: 'beta', version: '1.0.0', available: true, here: null, there: { version: '1.0.0', sha256: 'b' } }],
      update: [{ name: 's', here: { version: '1.0.0', sha256: 'a' }, there: { version: '2.0.0', sha256: 'b' }, version: '2.0.0' }],
      ahead: [],
      conflict: [],
      onlyHere: [{ name: 'gamma', version: null, here: { version: null, sha256: 'c' }, there: null }],
      same: [{ name: 'alpha', version: '1.0.0', here: { version: '1.0.0', sha256: 'x' }, there: { version: '1.0.0', sha256: 'x' } }],
    },
    agents: { missingHere: ['reviewer'], missingThere: [] },
    mcp: { missingHere: [], missingThere: ['fs'] },
    setups: { missingHere: [], missingThere: [] },
    harnesses: { claude: { here: true, there: false } },
    osNotes: ['link-type'],
    platform: { here: { os: 'darwin', arch: 'x64' }, there: { os: 'win32', arch: 'x64' } },
    excluded: [{ name: 'secret-skill', here: true, there: false }],
    security: { scanned: 1, blocked: [], warnings: [{ name: 'beta', high: 0, medium: 1, low: 0, findings: [{ severity: 'medium', code: 'security.foo', file: 'skills/beta/SKILL.md', line: 3 }] }], accepted: [] },
    missingEnv: ['CLOUDFLARE_API_TOKEN'],
    missingEnvFrom: { CLOUDFLARE_API_TOKEN: ['cloudflare'] },
    ...over,
  };
}

test('resolveMachinePair: varsayılanlar, yerel slug dışlama, bilinmeyen, aynı makine, canlı yok', () => {
  assert.deepEqual(resolveMachinePair({ states: [MAC, WIN], localSlug: 'mac', liveAvailable: true }), {
    a: { kind: 'this' }, b: { kind: 'saved', slug: 'windows-1' }, notes: [],
  });
  // en son kayıtlı yerel makine olsa bile b diğerini seçer
  assert.deepEqual(resolveMachinePair({ states: [MAC, WIN], localSlug: 'windows-1', liveAvailable: true }).b, { kind: 'saved', slug: 'mac' });
  // tek kayıtlı makine yerel olsa bile b = o makine
  assert.deepEqual(resolveMachinePair({ states: [MAC], localSlug: 'mac', liveAvailable: true }).b, { kind: 'saved', slug: 'mac' });
  assert.deepEqual(resolveMachinePair({ states: [MAC, WIN], localSlug: 'mac', liveAvailable: true, a: 'Windows 1', b: 'windows-1' }).notes, [{ code: 'same-machine' }]);
  const unknown = resolveMachinePair({ states: [MAC, WIN], localSlug: 'mac', liveAvailable: true, a: 'nope' });
  assert.deepEqual(unknown.a, { kind: 'this' });
  assert.deepEqual(unknown.notes, [{ code: 'unknown', value: 'nope' }]);
  const noLive = resolveMachinePair({ states: [MAC, WIN], localSlug: 'mac', liveAvailable: false });
  assert.deepEqual(noLive.a, { kind: 'saved', slug: 'mac' });
  assert.deepEqual(noLive.b, { kind: 'saved', slug: 'windows-1' });
  assert.deepEqual(noLive.notes, [{ code: 'live-unavailable' }]);
  assert.deepEqual(resolveMachinePair({ states: [], localSlug: 'mac', liveAvailable: false }), {
    a: null, b: null, notes: [{ code: 'live-unavailable' }],
  });
});

test('renderMachinesPage: liste, seçiciler, eksik/fazla/farklı, escape ve secret yok', () => {
  const pair = { a: { kind: 'this' }, b: { kind: 'saved', slug: 'windows-1' }, notes: [{ code: 'unknown', value: '<b>x</b>' }] };
  const states = [WIN, MAC, { ...MAC, name: '<img src=x onerror=alert(1)>', slug: 'evil', summary: { skills: 0, agents: 0, mcp: 0, setups: 0 } }];
  const html = renderMachinesPage({
    lang: 'en', hubName: 'hub', states, warnings: [{ file: '/tmp/hub/machines/bad.json', error: 'invalid-state' }],
    pair, plan: fixturePlan(), liveAvailable: true, localSlug: 'mac',
  });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes('<title>wisehub — Machines</title>'));
  assert.ok(html.includes('href="/dashboard"') && html.includes('href="/"'));
  assert.ok(html.includes('<form method="get" action="/machines">'));
  assert.ok(html.includes('<option value="this" selected'));
  assert.ok(html.includes('data-slug="windows-1"') && html.includes('data-slug="mac"'));
  assert.ok(html.includes('data-slug="mac" data-this="1"'));
  assert.ok(html.includes('this machine'));
  assert.ok(html.includes('data-stat="install"') && html.includes('data-stat="onlyHere"'));
  assert.ok(html.includes('Missing on This machine (live) — present on Windows 1'));
  assert.ok(html.includes('Only on This machine (live) — not on Windows 1'));
  assert.ok(html.includes('beta') && html.includes('gamma') && html.includes('reviewer') && html.includes('fs'));
  assert.ok(html.includes('CLOUDFLARE_API_TOKEN') && html.includes('cloudflare'));
  assert.ok(html.includes('secret-skill'));
  assert.ok(html.includes('bad.json') && html.includes('invalid-state'));
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img src=x') && !html.includes('<b>x</b>'));
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('secret-value'));
});

test('renderMachinesPage: kayıtlı-kayıtlı karşılaştırmada eksik env yok, canlı yokken this pasif, tr', () => {
  const pair = { a: { kind: 'saved', slug: 'windows-1' }, b: { kind: 'saved', slug: 'mac' }, notes: [{ code: 'same-machine' }, { code: 'live-unavailable' }] };
  const html = renderMachinesPage({
    lang: 'tr', states: [WIN, MAC], warnings: [], pair, plan: fixturePlan({ excluded: [], security: null, missingEnv: [], missingEnvFrom: {} }),
    liveAvailable: false, localSlug: 'mac',
  });
  assert.ok(html.includes('<html lang="tr">'));
  assert.ok(html.includes('<option value="this" disabled>'));
  assert.ok(html.includes('Bu makinenin canlı durumu kullanılamıyor'));
  assert.ok(!html.includes('CLOUDFLARE_API_TOKEN'), 'A kayıtlı makine iken eksik env gösterilmez');
  assert.ok(html.includes('A ve B aynı makine'));
  const trThis = renderMachinesPage({
    lang: 'tr', states: [WIN, MAC], warnings: [], pair: { a: { kind: 'this' }, b: { kind: 'saved', slug: 'mac' }, notes: [] },
    plan: fixturePlan({ missingEnv: ['CLOUDFLARE_API_TOKEN'], missingEnvFrom: { CLOUDFLARE_API_TOKEN: ['cloudflare'] } }),
    liveAvailable: true, localSlug: 'mac',
  });
  assert.ok(trThis.includes('<option value="this" selected>'));
  assert.ok(trThis.includes('CLOUDFLARE_API_TOKEN') && trThis.includes('Yalnız adlar'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/machines-page.test.js`
Expected: FAIL — `Cannot find module '../src/machines-page.js'`.

- [ ] **Step 3: Implement `src/machines-page.js`**

Export `{ resolveMachinePair, renderMachinesPage }`. Self-contained CSS (reuse dashboard palette: light/dark via `prefers-color-scheme`, max-width ~960px container, cards, muted text, warning note style) inside `<style>`; all text through `t(lang, ...)`; every interpolated value through `escapeHtml`. No client JS. Keep the exact markers/attributes/strings listed in the contract above so the tests pass.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/machines-page.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/machines-page.js test/machines-page.test.js
git commit -m "feat: machines portal page renderer"
```

---

### Task 4: Route `/machines` + navigation links

**Files:**
- Modify: `src/registry.js` — imports (add `const fs = require('fs');`), machine/page requires, new `/machines` route after the `/dashboard` block (line ~2225), `/` render call (line ~2205), dashboard sidebar footer (line ~939-946).
- Modify: `src/site.js` — `renderSiteHtml` options (lines 404-435).
- Tests: `test/registry.test.js`, `test/site.test.js`

**Interfaces:**
- Consumes: Task 1 `resolveMachineSource`, `listMachineStates`, `localMachineSlug`, `planMachineCompare`, `attachExtras` from `./machine.js`; Task 3 `resolveMachinePair`, `renderMachinesPage` from `./machines-page.js`; Task 2 `site.machines` key; existing `currentDate()` and `send()` in `createRegistryServer`.
- Route algorithm in `createRegistryServer` handler:
  ```js
  if (pathname === '/machines') {
    let source = null;
    try { source = resolveMachineSource({ resolved }); } catch { source = null; }
    const src = source && source.ok ? source.dir : resolved.paths.hubRoot;
    const searchDirs = [src];
    const { states, warnings } = listMachineStates({ dirs: searchDirs });
    const localSlug = localMachineSlug(resolved);
    let liveAvailable = false;
    try {
      const st = fs.lstatSync(resolved.paths.skillsDir);
      liveAvailable = !st.isSymbolicLink() && st.isDirectory();
    } catch { liveAvailable = false; }
    const pair = resolveMachinePair({
      a: url.searchParams.get('a'), b: url.searchParams.get('b'), states, localSlug, liveAvailable,
    });
    let plan = null;
    if (pair.a && pair.b) {
      const stateForA = pair.a.kind === 'saved' ? states.find((s) => s.slug === pair.a.slug) : null;
      const stateForB = states.find((s) => s.slug === pair.b.slug);
      if (stateForB && (pair.a.kind === 'this' || stateForA)) {
        plan = attachExtras(planMachineCompare({
          resolved, other: stateForB,
          ...(pair.a.kind === 'saved' ? { hereState: stateForA } : {}),
          dirs: searchDirs, sourceDir: src, now: currentDate(),
        }), { resolved, env: process.env });
      }
    }
    const html = renderMachinesPage({
      lang: resolved.config && resolved.config.lang ? resolved.config.lang : 'en',
      hubName: path.basename(resolved.paths.hubRoot || 'hub'),
      states, warnings, pair, plan, liveAvailable, localSlug,
    });
    send(res, method, 200, HTML_HEADERS, html);
    return;
  }
  ```
- `/` route call becomes `renderSiteHtml(collectCatalogData({ resolved, now: currentDate() }), { dashboardHref: '/dashboard', machinesHref: '/machines' })`.
- `renderDashboard` sidebar footer adds `<a class="side-link" href="/machines"><span>Machines</span></a>` (with the other registry links).
- `src/site.js`: in `renderSiteHtml`, read `machinesHref` like `dashboardHref`; when set append `<a class="portal-link" href="${escapeHtml(machinesHref)}">${escapeHtml(t(lang, 'site.machines'))}</a>` in the portal header.

- [ ] **Step 1: Write the failing tests**

Append to `test/registry.test.js`:

```js
function savedMachineState(name, slug, savedAt, extra = {}) {
  return {
    version: 1, name, slug, savedAt, wisehub: '1.24.0',
    platform: { os: 'win32', arch: 'x64' },
    harnesses: [{ id: 'claude', enabled: true, skills: 1 }],
    skills: [{ name: 'beta', sha256: 'b1', version: '1.0.0', collection: null, source: null }],
    agents: [], mcp: [], setups: [],
    summary: { skills: 1, agents: 0, mcp: 0, setups: 0 },
    ...extra,
  };
}

test('registry /machines: liste + varsayılan canlı karşılaştırma + navigasyon + HEAD/POST', async () => {
  const { home, hub } = mkHub();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1, hub: { root: hub }, lang: 'en', machine: { name: 'Mac' },
  });
  const resolved = resolveConfig({ homeDir: home });
  writeJson(path.join(hub, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const page = await request(port, 'GET', '/machines');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /^text\/html; charset=utf-8/i);
    assert.ok(page.body.startsWith('<!doctype html>'));
    assert.ok(page.body.includes('data-slug="windows-1"'));
    assert.ok(page.body.includes('<option value="this" selected'));
    assert.ok(page.body.includes('<form method="get" action="/machines">'));
    assert.ok(page.body.includes('Missing on This machine (live) — present on Windows 1'));
    assert.ok(page.body.includes('Only on This machine (live) — not on Windows 1'));
    assert.ok(page.body.includes('beta') && page.body.includes('alpha'));
    assert.ok(!page.body.includes('registry-secret-value'));
    const head = await request(port, 'HEAD', '/machines');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    const post = await request(port, 'POST', '/machines');
    assert.equal(post.status, 405);
    const portal = await request(port, 'GET', '/');
    assert.ok(portal.body.includes('href="/machines"'), 'portal sayfasında machines linki olmalı');
    const dash = await request(port, 'GET', '/dashboard');
    assert.ok(dash.body.includes('href="/machines"'), 'dashboard yan menüsünde machines linki olmalı');
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('registry /machines: kayıtlı-kayıtlı karşılaştırma, bilinmeyen hedef, bozuk state, boş liste', async () => {
  const { home, hub } = mkHub();
  const resolved = resolveConfig({ homeDir: home });
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const empty = await request(port, 'GET', '/machines');
    assert.equal(empty.status, 200);
    assert.ok(empty.body.includes('No saved machines yet'));
    assert.ok(!empty.body.includes('<form method="get" action="/machines">'));

    writeJson(path.join(hub, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
    writeJson(path.join(hub, 'machines', 'mac.json'), savedMachineState('Mac', 'mac', '2026-12-28T09:00:00.000Z', {
      platform: { os: 'darwin', arch: 'x64' },
      skills: [{ name: 'alpha', sha256: 'a1', version: '1.0.0', collection: null, source: null }],
      agents: ['reviewer'],
    }));
    write(path.join(hub, 'machines', 'bad.json'), '{not json');

    const pair = await request(port, 'GET', '/machines?a=windows-1&b=mac');
    assert.equal(pair.status, 200);
    assert.ok(pair.body.includes('Windows 1 ⇄ Mac'));
    assert.ok(pair.body.includes('data-stat="install"'));
    assert.ok(pair.body.includes('reviewer'));
    assert.ok(pair.body.includes('bad.json'));
    assert.ok(pair.body.includes('Skipped invalid machine state file'));

    const unknown = await request(port, 'GET', '/machines?a=%3Cb%3Ex%3C%2Fb%3E');
    assert.equal(unknown.status, 200);
    assert.ok(unknown.body.includes('&quot;&lt;b&gt;x&lt;/b&gt;&quot;') || unknown.body.includes('&lt;b&gt;x&lt;/b&gt;'));
    assert.ok(!unknown.body.includes('<b>x</b>'));

    const same = await request(port, 'GET', '/machines?a=mac&b=mac');
    assert.equal(same.status, 200);
    assert.ok(same.body.includes('same machine'));
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('registry /machines: skills dizini yoksa canlı seçenek pasif, kayıtlı-kayıtlı varsayılan', async () => {
  const { home, hub } = mkHub();
  fs.rmSync(path.join(hub, 'skills'), { recursive: true, force: true });
  const resolved = resolveConfig({ homeDir: home });
  writeJson(path.join(hub, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
  writeJson(path.join(hub, 'machines', 'mac.json'), savedMachineState('Mac', 'mac', '2026-12-28T09:00:00.000Z'));
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const page = await request(port, 'GET', '/machines');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('<option value="this" disabled>'));
    assert.ok(page.body.includes('Live state of this machine is unavailable'));
    assert.ok(page.body.includes('data-stat="install"'), 'kayıtlı-kayıtlı karşılaştırma varsayılan olmalı');
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('registry /machines: machine.repo yönetilen klonu varsa durumlar klondan okunur', async () => {
  const { home, hub } = mkHub();
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), {
    version: 1, hub: { root: hub }, lang: 'en',
    machine: { repo: 'https://github.com/acme/team-hub.git' },
  });
  const resolved = resolveConfig({ homeDir: home });
  const clone = path.join(home, '.wise-skill-hub', 'repos', 'acme-team-hub');
  fs.mkdirSync(path.join(clone, '.git'), { recursive: true });
  writeJson(path.join(clone, 'machines', 'windows-1.json'), savedMachineState('Windows 1', 'windows-1', '2026-12-29T12:32:05.689Z'));
  const server = createRegistryServer({ resolved, token: null, now: () => new Date('2026-12-30T10:00:00.000Z') });
  const port = await listen(server);
  try {
    const page = await request(port, 'GET', '/machines');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('data-slug="windows-1"'), 'durum yönetilen klondan okunmalı');
  } finally {
    await new Promise((res) => server.close(res));
  }
});
```

Append to `test/site.test.js` (inside/after the dashboard link test):

```js
test('renderSiteHtml: machinesHref verilince portal başlığında Makineler linki çıkar', () => {
  const data = { lang: 'tr', hubName: 'hub', generatedAt: '2026-12-30T00:00:00.000Z', skills: [], agents: [], mcp: [], setups: [] };
  const withLinks = renderSiteHtml(data, { dashboardHref: '/dashboard', machinesHref: '/machines' });
  assert.ok(withLinks.includes('href="/machines"'));
  assert.ok(withLinks.includes('Makineler'));
  assert.ok(!renderSiteHtml(data).includes('href="/machines"'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/registry.test.js test/site.test.js`
Expected: FAIL — `/machines` returns 404 / no links.

- [ ] **Step 3: Implement the route and links** in `src/registry.js` and `src/site.js` exactly as in Interfaces.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/registry.test.js test/site.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/registry.js src/site.js test/registry.test.js test/site.test.js
git commit -m "feat: registry portal /machines route and navigation"
```

---

### Task 5: Docs, version bump, full test suite

**Files:**
- Modify: `package.json` (`"version": "1.25.0"`)
- Modify: `CHANGELOG.md` — new `## [1.25.0] - 2026-12-30` section at the top with an `### Added` entry: the `/machines` portal page (saved machine list; live-this vs saved or saved-vs-saved comparison of missing/only-here/differs skills, agents, MCP, setups, harnesses, OS notes; same data as `machine compare`, read-only, EN/TR; linked from `/` and `/dashboard`).
- Modify: `README.md`, `README.tr.md` — mention the `/machines` page in the registry/portal section (one short sentence each; keep EN/TR structure parity and code lines <= 72 columns).
- Modify: `docs/reference.md`, `docs/reference.tr.md` — in the registry/dashboard section document `GET /machines` (+ `?a=this|<slug>&b=<slug>` selectors, defaults, live-only-when-skillsDir-exists, saved states read via `machine.repo` clone when present) as a short parallel EN/TR subsection/paragraph with matching headings.
- Test: existing `test/docs-links.test.js` + full `npm test`.

- [ ] **Step 1: Bump version and write CHANGELOG entry** in `package.json` and `CHANGELOG.md` (Keep a Changelog style matching existing entries; describe user-visible behavior, local + company portal, tests total not required to be stated unless verified).
- [ ] **Step 2: Update README (EN + TR) and reference manual (EN + TR)** in parallel structure; run the docs guard first:

Run: `node --test test/docs-links.test.js`
Expected: PASS (heading/code-line/parity/document link checks).

- [ ] **Step 3: Run the full suite**

Run: `npm test`
Expected: all tests pass (no failures; platform-only skips allowed). If any existing test asserts the old portal header link set or dashboard sidebar HTML, update it to include the new `/machines` link without weakening its assertions.

- [ ] **Step 4: Commit**

```bash
git add package.json CHANGELOG.md README.md README.tr.md docs/reference.md docs/reference.tr.md docs/specs/2026-12-30-machines-page-design.md docs/plans/2026-12-30-machines-page.md
git commit -m "docs: machines page (1.25.0)"
```
