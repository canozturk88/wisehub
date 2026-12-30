'use strict';
// wisehub — /machines portal sayfası: kayıtlı makineler + iki taraflı karşılaştırma (salt-okunur HTML).
// Sıfır bağımlılık, Node >= 22. İstemci JS yok; dış varlık yok; tüm dinamik metin escape edilir.

const path = require('path');
const { t } = require('./messages.js');
const { escapeHtml } = require('./site.js');

function findState(states, raw) {
  const needle = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!needle) return null;
  const lower = needle.toLowerCase();
  return states.find((s) => s && s.slug === needle)
    || states.find((s) => s && (s.slug === lower || String(s.name || '').toLowerCase() === lower))
    || null;
}

/**
 * İki taraflı seçimi çözer: a = 'this' (canlı) ya da kayıtlı makine; b = kayıtlı makine.
 * @returns {{ a: {kind:'this'}|{kind:'saved',slug:string}|null, b: {kind:'saved',slug:string}|null, notes: Array<object> }}
 */
function resolveMachinePair({ a = null, b = null, states = [], localSlug = null, liveAvailable = true } = {}) {
  const list = Array.isArray(states) ? states.filter((s) => s && typeof s.slug === 'string' && s.slug) : [];
  const notes = [];
  const rawB = b === null || b === undefined ? '' : String(b).trim();
  const defaultB = list.find((s) => s.slug !== localSlug) || list[0] || null;
  let bRes = null;
  if (rawB) {
    const found = findState(list, rawB);
    if (found) bRes = { kind: 'saved', slug: found.slug };
    else {
      notes.push({ code: 'unknown', value: rawB });
      bRes = defaultB ? { kind: 'saved', slug: defaultB.slug } : null;
    }
  } else {
    bRes = defaultB ? { kind: 'saved', slug: defaultB.slug } : null;
  }
  const bSlug = bRes ? bRes.slug : null;
  const defaultA = () => {
    if (liveAvailable) return { kind: 'this' };
    const pick = list.find((s) => s.slug !== bSlug) || list[0] || null;
    return pick ? { kind: 'saved', slug: pick.slug } : null;
  };
  const rawA = a === null || a === undefined ? '' : String(a).trim();
  let aRes;
  if (!rawA || rawA === 'this') {
    if (liveAvailable) aRes = { kind: 'this' };
    else {
      notes.push({ code: 'live-unavailable' });
      aRes = defaultA();
    }
  } else {
    const found = findState(list, rawA);
    if (found) aRes = { kind: 'saved', slug: found.slug };
    else {
      notes.push({ code: 'unknown', value: rawA });
      aRes = defaultA();
    }
  }
  if (aRes && aRes.kind === 'saved' && bRes && bRes.kind === 'saved' && aRes.slug === bRes.slug) {
    notes.push({ code: 'same-machine' });
  }
  return { a: aRes, b: bRes, notes };
}

function platformString(p) {
  return p && typeof p.os === 'string' && p.os ? `${p.os}/${p.arch || '?'}` : '-';
}

function versionText(lang, v) {
  return v ? String(v) : t(lang, 'machine.common.noVersion');
}

function enabledText(lang, v) {
  if (v === null || v === undefined) return t(lang, 'machine.compare.absent');
  return t(lang, v ? 'machine.compare.enabled' : 'machine.compare.disabled');
}

function stateCounts(s) {
  const sm = s && s.summary && typeof s.summary === 'object' ? s.summary : {};
  const count = (key, arr) => (Number.isFinite(sm[key]) ? sm[key] : (Array.isArray(arr) ? arr.length : 0));
  return {
    skills: count('skills', s && s.skills),
    agents: count('agents', s && s.agents),
    mcp: count('mcp', s && s.mcp),
    setups: count('setups', s && s.setups),
  };
}

const CSS = `
:root{color-scheme:light dark;--bg:#f3f5fb;--surface:#ffffff;--surface-2:#f8fafc;--border:#e2e8f0;--text:#0f172a;--muted:#64748b;--accent:#2563eb;--warn:#b45309;--warn-bg:#fffbeb;--warn-border:#fde68a;--ok:#047857}
@media (prefers-color-scheme: dark){:root{--bg:#11161d;--surface:#1a222d;--surface-2:#141b24;--border:#2c3948;--text:#e6edf5;--muted:#9aa7b8;--accent:#7fb3f0;--warn:#fbbf24;--warn-bg:#3b2f12;--warn-border:#785a1a;--ok:#34d399}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
.wrap{max-width:960px;margin:0 auto;padding:24px}
header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:18px}
h1{margin:0 0 4px;font-size:24px}
h2{margin:0 0 10px;font-size:18px}
h3{margin:18px 0 8px;font-size:15.5px}
nav a{display:inline-block;margin-left:8px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--accent);text-decoration:none;font-size:13px;font-weight:600}
section{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:16px 18px;margin:0 0 16px}
ul{margin:0;padding:0;list-style:none}
li{padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);margin:6px 0;overflow-wrap:anywhere}
ul ul li{border:0;background:transparent;padding:2px 0;margin:2px 0 0}
code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px;color:var(--muted)}
.meta{display:block;color:var(--muted);font-size:12.5px;margin-top:2px}
.badge{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;background:var(--surface);border:1px solid var(--border);font-size:11.5px;font-weight:700;color:var(--ok)}
.empty{color:var(--muted);margin:6px 0;padding:8px 10px;border:1px dashed var(--border);border-radius:10px}
.note{padding:8px 12px;border:1px solid var(--warn-border);background:var(--warn-bg);color:var(--warn);border-radius:10px;margin:8px 0;font-size:13px;overflow-wrap:anywhere}
form{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin:0 0 16px}
label{display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--muted);font-weight:600}
select,button{font:inherit;padding:7px 10px;border-radius:9px;border:1px solid var(--border);background:var(--surface-2);color:var(--text)}
button{background:var(--accent);color:#ffffff;border-color:var(--accent);font-weight:700;cursor:pointer}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:12px 0}
.stat{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border:1px solid var(--border);border-radius:12px;background:var(--surface-2)}
.stat-value{font-size:22px;font-weight:800;line-height:1.1}
.stat-label{font-size:11.5px;color:var(--muted);font-weight:600}
.muted{color:var(--muted)}
.hint{color:var(--muted);font-size:12.5px;margin:6px 0 0}
.same{color:var(--ok);font-weight:600;margin:10px 0 0}
@media(max-width:640px){.wrap{padding:14px}form{flex-direction:column;align-items:stretch}}
`;

/**
 * @param {{ lang?: string, hubName?: string, states?: object[], warnings?: object[], pair?: object, plan?: object|null, liveAvailable?: boolean, localSlug?: string|null }} opts
 * @returns {string}
 */
function renderMachinesPage({
  lang = 'en', hubName = '', states = [], warnings = [], pair, plan = null, liveAvailable = false, localSlug = null,
} = {}) {
  const T = (key, params) => t(lang, key, params || {});
  const esc = escapeHtml;
  const list = Array.isArray(states) ? states.filter((s) => s && typeof s.slug === 'string' && s.slug) : [];
  const pr = pair && typeof pair === 'object' ? pair : { a: null, b: null, notes: [] };
  const warnList = Array.isArray(warnings) ? warnings : [];
  const stateBySlug = new Map(list.map((s) => [s.slug, s]));
  const nameFor = (slug) => {
    const st = stateBySlug.get(slug);
    return st && typeof st.name === 'string' && st.name ? st.name : String(slug || '');
  };

  const out = [];
  out.push('<!doctype html>');
  out.push(`<html lang="${esc(lang)}">`);
  out.push('<head>');
  out.push('<meta charset="utf-8">');
  out.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  out.push(`<title>${esc(T('machines.title'))}</title>`);
  out.push(`<style>${CSS}</style>`);
  out.push('</head>');
  out.push('<body>');
  out.push('<div class="wrap">');
  out.push('<header>');
  out.push(`<div><h1>${esc(T('machines.heading'))}</h1>${hubName ? `<span class="meta">hub: ${esc(hubName)}</span>` : ''}</div>`);
  out.push(`<nav><a href="/dashboard">${esc(T('machines.nav.dashboard'))}</a><a href="/">${esc(T('machines.nav.catalog'))}</a></nav>`);
  out.push('</header>');

  // Uyarılar + notlar
  for (const w of warnList) {
    const file = path.basename(String((w && w.file) || ''));
    const error = String((w && w.error) || 'invalid');
    out.push(`<p class="note">${esc(T('machines.warn.invalidState', { file, error }))}</p>`);
  }
  for (const n of (Array.isArray(pr.notes) ? pr.notes : [])) {
    let text = '';
    if (n && n.code === 'unknown') text = T('machines.note.unknown', { value: String(n.value === null || n.value === undefined ? '' : n.value) });
    else if (n && n.code === 'same-machine') text = T('machines.note.sameMachine');
    else if (n && n.code === 'live-unavailable') text = T('machines.note.liveUnavailable');
    if (text) out.push(`<p class="note">${esc(text)}</p>`);
  }

  // Makineler listesi
  out.push('<section id="machines-list">');
  out.push(`<h2>${esc(T('machines.list.heading', { count: list.length }))}</h2>`);
  if (!list.length) {
    out.push(`<p class="empty">${esc(T('machines.list.empty'))}</p>`);
  } else {
    out.push('<ul>');
    for (const s of list) {
      const isThis = s.slug === localSlug;
      const c = stateCounts(s);
      const row = T('machines.list.row', {
        platform: `${(s.platform && s.platform.os) || '-'}/${(s.platform && s.platform.arch) || '?'}`,
        savedAt: s.savedAt || '-',
        version: s.wisehub || '-',
        skills: c.skills,
        agents: c.agents,
        mcp: c.mcp,
        setups: c.setups,
      });
      out.push(`<li class="machine" data-slug="${esc(s.slug)}"${isThis ? ' data-this="1"' : ''}><strong>${esc(s.name)}</strong> <code>${esc(s.slug)}</code>${isThis ? ` <span class="badge">${esc(T('machines.list.this'))}</span>` : ''}<span class="meta">${esc(row)}</span></li>`);
    }
    out.push('</ul>');
  }
  out.push('</section>');

  // Karşılaştırma formu (kayıtlı makine varsa)
  if (list.length) {
    const optA = [`<option value="this"${pr.a && pr.a.kind === 'this' ? ' selected' : ''}${liveAvailable ? '' : ' disabled'}>${esc(T('machines.pick.this'))}</option>`];
    const optB = [];
    for (const s of list) {
      optA.push(`<option value="${esc(s.slug)}"${pr.a && pr.a.kind === 'saved' && pr.a.slug === s.slug ? ' selected' : ''}>${esc(s.name)}</option>`);
      optB.push(`<option value="${esc(s.slug)}"${pr.b && pr.b.kind === 'saved' && pr.b.slug === s.slug ? ' selected' : ''}>${esc(s.name)}</option>`);
    }
    out.push('<form method="get" action="/machines">');
    out.push(`<label for="a">${esc(T('machines.pick.labelA'))}<select id="a" name="a">${optA.join('')}</select></label>`);
    out.push(`<label for="b">${esc(T('machines.pick.labelB'))}<select id="b" name="b">${optB.join('')}</select></label>`);
    out.push(`<button type="submit">${esc(T('machines.compare.submit'))}</button>`);
    out.push('</form>');
  }

  if (plan) {
    const S = plan.skills && typeof plan.skills === 'object' ? plan.skills : {};
    const install = Array.isArray(S.install) ? S.install : [];
    const update = Array.isArray(S.update) ? S.update : [];
    const ahead = Array.isArray(S.ahead) ? S.ahead : [];
    const conflict = Array.isArray(S.conflict) ? S.conflict : [];
    const onlyHere = Array.isArray(S.onlyHere) ? S.onlyHere : [];
    const same = Array.isArray(S.same) ? S.same : [];
    const diffOf = (kind) => {
      const d = plan[kind] && typeof plan[kind] === 'object' ? plan[kind] : {};
      return {
        missingHere: Array.isArray(d.missingHere) ? d.missingHere : [],
        missingThere: Array.isArray(d.missingThere) ? d.missingThere : [],
      };
    };
    const agents = diffOf('agents');
    const mcp = diffOf('mcp');
    const setups = diffOf('setups');
    const labelA = pr.a && pr.a.kind === 'this' ? T('machines.pick.this') : nameFor(pr.a && pr.a.slug);
    const labelB = nameFor(pr.b && pr.b.slug);

    out.push('<section id="compare">');
    out.push(`<h2>${esc(labelA)} ⇄ ${esc(labelB)}</h2>`);
    out.push('<div class="stats">');
    for (const [key, n] of [['install', install.length], ['update', update.length], ['ahead', ahead.length], ['conflict', conflict.length], ['onlyHere', onlyHere.length], ['same', same.length]]) {
      out.push(`<div class="stat" data-stat="${key}"><span class="stat-value">${n}</span><span class="stat-label">${esc(T(`machines.summary.${key}`, { a: labelA }))}</span></div>`);
    }
    out.push('</div>');

    // A'da eksik
    const missingItems = [];
    for (const s of install) {
      const name = String((s && s.name) || '');
      const version = esc(versionText(lang, s && s.version));
      const avail = s && s.available ? T('machines.line.available') : T('machines.line.unavailable', { b: labelB });
      missingItems.push(`<li>${esc(T('machines.line.item', { kind: T('machines.kind.skill'), name }))} <span class="muted">${version}</span> <span class="muted">— ${esc(avail)}</span></li>`);
    }
    for (const [kind, items] of [['agent', agents.missingHere], ['mcp', mcp.missingHere], ['setup', setups.missingHere]]) {
      for (const name of items) missingItems.push(`<li>${esc(T('machines.line.item', { kind: T(`machines.kind.${kind}`), name: String(name) }))}</li>`);
    }
    out.push(`<h3>${esc(T('machines.section.missing', { a: labelA, b: labelB, count: missingItems.length }))}</h3>`);
    out.push(missingItems.length ? `<ul>${missingItems.join('')}</ul>` : `<p class="empty">${esc(T('machines.line.none'))}</p>`);

    // Sadece A'da
    const onlyHereItems = [];
    for (const s of onlyHere) {
      const name = String((s && s.name) || '');
      const version = esc(versionText(lang, s && s.version));
      onlyHereItems.push(`<li>${esc(T('machines.line.item', { kind: T('machines.kind.skill'), name }))} <span class="muted">${version}</span></li>`);
    }
    for (const [kind, items] of [['agent', agents.missingThere], ['mcp', mcp.missingThere], ['setup', setups.missingThere]]) {
      for (const name of items) onlyHereItems.push(`<li>${esc(T('machines.line.item', { kind: T(`machines.kind.${kind}`), name: String(name) }))}</li>`);
    }
    out.push(`<h3>${esc(T('machines.section.onlyHere', { a: labelA, b: labelB, count: onlyHereItems.length }))}</h3>`);
    out.push(onlyHereItems.length ? `<ul>${onlyHereItems.join('')}</ul>` : `<p class="empty">${esc(T('machines.line.none'))}</p>`);

    // Farklı sürümler
    const diffItems = [];
    for (const s of update) {
      const name = String((s && s.name) || '');
      diffItems.push(`<li>${esc(T('machines.line.update', { name, a: labelA, b: labelB, here: versionText(lang, s && s.here && s.here.version), there: versionText(lang, s && s.there && s.there.version) }))}</li>`);
    }
    for (const s of ahead) {
      const name = String((s && s.name) || '');
      diffItems.push(`<li>${esc(T('machines.line.ahead', { name, a: labelA, b: labelB, here: versionText(lang, s && s.here && s.here.version), there: versionText(lang, s && s.there && s.there.version) }))}</li>`);
    }
    for (const s of conflict) {
      const name = String((s && s.name) || '');
      diffItems.push(`<li>${esc(T('machines.line.conflict', { name, a: labelA, b: labelB, here: versionText(lang, s && s.here && s.here.version), there: versionText(lang, s && s.there && s.there.version) }))}</li>`);
    }
    if (diffItems.length) {
      out.push(`<h3>${esc(T('machines.section.diff', { count: diffItems.length }))}</h3>`);
      out.push(`<ul>${diffItems.join('')}</ul>`);
    }

    // Harness farkları
    const harnessEntries = plan.harnesses && typeof plan.harnesses === 'object' ? Object.entries(plan.harnesses) : [];
    if (harnessEntries.length) {
      out.push(`<h3>${esc(T('machine.section.harnesses'))}</h3>`);
      out.push('<ul>');
      for (const [id, h] of harnessEntries) {
        out.push(`<li>${esc(T('machines.line.harness', { id: String(id), a: labelA, b: labelB, here: enabledText(lang, h && h.here), there: enabledText(lang, h && h.there) }))}</li>`);
      }
      out.push('</ul>');
    }

    // İşletim sistemi notları
    const osNotes = Array.isArray(plan.osNotes) ? plan.osNotes : [];
    if (osNotes.length) {
      const hereP = platformString(plan.platform && plan.platform.here);
      const thereP = platformString(plan.platform && plan.platform.there);
      out.push(`<h3>${esc(T('machine.section.os', { here: hereP, there: thereP }))}</h3>`);
      out.push('<ul>');
      for (const code of osNotes) out.push(`<li>${esc(T(`machine.os.${String(code)}`))}</li>`);
      out.push('</ul>');
    }

    // Hariç tutulanlar
    const excluded = Array.isArray(plan.excluded) ? plan.excluded : [];
    if (excluded.length) {
      out.push(`<h3>${esc(T('machine.section.excluded', { count: excluded.length }))}</h3>`);
      out.push('<ul>');
      for (const e of excluded) {
        const sideKey = e && e.here && e.there ? 'both' : (e && e.here ? 'a' : 'b');
        const sides = T(`machines.side.${sideKey}`, { a: labelA, b: labelB });
        out.push(`<li>${esc(T('machines.line.excluded', { name: String((e && e.name) || ''), sides }))}</li>`);
      }
      out.push('</ul>');
    }

    // Güvenlik bulguları
    const sec = plan.security && typeof plan.security === 'object' ? plan.security : null;
    const blocked = sec && Array.isArray(sec.blocked) ? sec.blocked : [];
    const secWarnings = sec && Array.isArray(sec.warnings) ? sec.warnings : [];
    const accepted = sec && Array.isArray(sec.accepted) ? sec.accepted : [];
    const securityItems = [];
    const addFindings = (findings) => {
      const fs = Array.isArray(findings) ? findings : [];
      if (!fs.length) return '';
      const inner = fs.map((f) => `<li>${esc(T('machines.line.finding', { severity: String((f && f.severity) || ''), code: String((f && f.code) || ''), file: String((f && f.file) || ''), line: String((f && f.line) || '') }))}</li>`).join('');
      return `<ul>${inner}</ul>`;
    };
    for (const b of blocked) {
      securityItems.push(`<li>${esc(T('machines.line.securityBlocked', { name: String((b && b.name) || ''), count: Number(b && b.high) || 0 }))}${addFindings(b && b.findings)}</li>`);
    }
    for (const w of secWarnings) {
      const findings = Array.isArray(w && w.findings) ? w.findings : [];
      securityItems.push(`<li>${esc(T('machines.line.securityWarn', { name: String((w && w.name) || ''), count: findings.length, medium: Number(w && w.medium) || 0, low: Number(w && w.low) || 0 }))}${addFindings(findings)}</li>`);
    }
    for (const a of accepted) {
      securityItems.push(`<li>${esc(T('machines.line.securityAccepted', { name: String((a && a.name) || ''), count: Number(a && a.count) || 0 }))}</li>`);
    }
    if (securityItems.length) {
      out.push(`<h3>${esc(T('machine.section.security', { count: Number(sec.scanned) || 0 }))}</h3>`);
      out.push(`<ul>${securityItems.join('')}</ul>`);
    }

    // Eksik yerel ortam değişkenleri (yalnız A = canlı bu makine)
    const missingEnv = Array.isArray(plan.missingEnv) ? plan.missingEnv.filter((n) => typeof n === 'string' && n) : [];
    const showEnv = pr.a && pr.a.kind === 'this' && missingEnv.length > 0;
    if (showEnv) {
      const from = plan.missingEnvFrom && typeof plan.missingEnvFrom === 'object' ? plan.missingEnvFrom : {};
      out.push(`<h3>${esc(T('machine.section.missingEnv', { count: missingEnv.length }))}</h3>`);
      out.push('<ul>');
      for (const name of missingEnv) {
        const servers = Array.isArray(from[name]) ? from[name].map(String).join(', ') : '';
        out.push(`<li>${esc(T('machines.line.missingEnv', { name, servers }))}</li>`);
      }
      out.push('</ul>');
      out.push(`<p class="hint">${esc(T('machines.hint.missingEnv'))}</p>`);
    }

    // Hiç fark yoksa
    const coreEmpty = !install.length && !update.length && !ahead.length && !conflict.length && !onlyHere.length
      && !agents.missingHere.length && !agents.missingThere.length
      && !mcp.missingHere.length && !mcp.missingThere.length
      && !setups.missingHere.length && !setups.missingThere.length
      && !harnessEntries.length && !osNotes.length;
    const extrasEmpty = !excluded.length && !securityItems.length && !showEnv;
    if (coreEmpty && extrasEmpty) {
      out.push(`<p class="same">${esc(T('machine.compare.same', { count: same.length }))}</p>`);
    }
    out.push('</section>');
  }

  out.push('</div>');
  out.push('</body>');
  out.push('</html>');
  return `${out.join('\n')}\n`;
}

module.exports = { resolveMachinePair, renderMachinesPage };
