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
  assert.ok(html.includes('Missing on This machine (portal host, live) — present on Windows 1'));
  assert.ok(html.includes('Only on This machine (portal host, live) — not on Windows 1'));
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
  assert.ok(trThis.includes('Yalnız adlar') && trThis.includes('portalı çalıştıran makineye aittir'));
  assert.ok(trThis.includes('CLOUDFLARE_API_TOKEN'));
});
