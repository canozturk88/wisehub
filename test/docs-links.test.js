'use strict';
// Doküman sağlığı: npm paket sayfası README.md'i (neredeyse) olduğu gibi gösterir. Bu test, sayfayı bozan
// bilinen durumları engeller: sayfa içi #başlık linkleri (npm başlıklara id vermez → ölü link), npm'in
// ~82 kolonluk kod bloğu genişliğini aşan satırlar, 64 KiB'de kesilen registry readme'i, shields.io'nun
// zaman aşımına düşen dinamik rozetleri ve göreli resim yolları. İki dilin yapısı da paralel kalmalı.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const README = ['README.md', 'README.tr.md'];
const REFERENCE = ['docs/reference.md', 'docs/reference.tr.md'];
const DOCS = [...README, ...REFERENCE];

// npm sayfasında kod bloğunun görünür genişliği (~82 monospace kolon); güvenli sınır.
const MAX_CODE_LINE = 72;
// Registry packument'ındaki readme alanı 65.536 karakterde kesilir.
const MAX_README_CHARS = 60000;
const RAW_ASSETS = 'https://raw.githubusercontent.com/canozturk88/wisehub/';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

// GitHub başlık id'si (github.com): küçük harf, noktalama/semboller atılır, birleştirici işaretler KALIR
// ("İ" → "i̇": i + U+0307), boşluk → "-"; baştaki/sondaki tire atılmaz ("MCP health (`mcp ...`)" → mcp-health-mcp-).
// 2026-12-27'de github.com'un gerçek ürettiği 146 başlık id'siyle birebir doğrulandı.
function slugify(title, seen) {
  let s = title.trim().toLowerCase();
  s = s.replace(/<[^>]+>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`/g, '');
  s = s.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '');
  s = s.replace(/ /g, '-');
  const base = s || 'section';
  const n = seen.get(base) || 0;
  seen.set(base, n + 1);
  return n ? `${base}-${n}` : base;
}

/** { ids: Set, codeLines: string[], lines: string[] } — çit içindeki satırlar kod, oradaki `#` başlık sayılmaz. */
function parse(text) {
  const seen = new Map();
  const ids = new Set();
  const codeLines = [];
  const lines = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) { codeLines.push(line); continue; }
    lines.push(line);
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (m) ids.add(slugify(m[1], seen));
  }
  return { ids, codeLines, lines };
}

const cache = new Map();
function doc(rel) {
  if (!cache.has(rel)) cache.set(rel, parse(read(rel)));
  return cache.get(rel);
}

// "docs/reference.md#makineler-eşleştirme" → { file: 'docs/reference.md', anchor: '…' | null }; "LICENSE" → aynı klasör.
function resolveLink(from, target) {
  const [filePart, anchor] = target.split('#');
  const file = path.posix.normalize(path.posix.join(path.posix.dirname(from), decodeURIComponent(filePart)));
  return { file, anchor: anchor ? decodeURIComponent(anchor) : null };
}

test('README: npm sayfası için güvenli — sayfa içi link yok, kod satırları sığar, 64 KiB altı, güvenilir görseller', () => {
  for (const rel of README) {
    const text = read(rel);
    const { codeLines } = doc(rel);
    const where = rel;

    assert.ok(!/\]\(#[^)]*\)/.test(text), `${where}: sayfa içi "#başlık" linkleri npm'de çalışmaz (başlıklara id verilmez)`);
    const wide = codeLines.filter((l) => l.length > MAX_CODE_LINE);
    assert.deepEqual(wide.map((l) => `${l.length}: ${l.slice(0, 60)}`), [], `${where}: kod bloğu satırları ${MAX_CODE_LINE} kolonu aşmamalı (npm'de sağdan kesilir)`);
    assert.ok(text.length < MAX_README_CHARS, `${where}: ${text.length} karakter; registry readme'i 65.536'da kesilir`);

    assert.ok(!/img\.shields\.io\/npm\//.test(text), `${where}: shields.io/npm/* rozetleri npm sayfasında zaman aşımına düşüp kırık görünüyor`);
    const images = [...text.matchAll(/<img\s+[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(images.length >= 2, `${where}: hero ve rapor görseli bekleniyor`);
    for (const src of images) {
      assert.ok(src.startsWith(RAW_ASSETS), `${where}: resim yolu mutlak raw URL olmalı (göreli yol npm'de açılmaz): ${src}`);
      const local = src.slice(RAW_ASSETS.length).replace(/^main\//, '');
      assert.ok(fs.existsSync(path.join(ROOT, local)), `${where}: resim dosyası repoda yok: ${local}`);
    }
  }
});

test('doküman linkleri: sayfa içi ve dosya#başlık linkleri hedefi bulur; göreli dosyalar mevcut', () => {
  const problems = [];
  for (const rel of DOCS) {
    const text = read(rel);
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1])
      .concat([...text.matchAll(/\]\(([^)\s]+)\s+"[^"]*"\)/g)].map((m) => m[1]))
      .filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t) && !t.startsWith('//'));
    for (const target of targets) {
      const { file, anchor } = resolveLink(rel, target);
      if (file === '' || file === path.posix.basename(rel)) {
        if (anchor && !doc(rel).ids.has(anchor)) problems.push(`${rel}: ölü başlık linki #${anchor}`);
        continue;
      }
      if (!fs.existsSync(path.join(ROOT, file))) { problems.push(`${rel}: dosya yok → ${target}`); continue; }
      if (anchor) {
        if (!/\.md$/i.test(file)) continue;
        if (!doc(file).ids.has(anchor)) problems.push(`${rel}: başlık yok → ${target}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('README: iki dil aynı yapıda; kod bloklarında ve geri işaretli adımlarda geçen her komut CLI belirtiminde var', () => {
  const count = (rel, re) => (read(rel).match(re) || []).length;
  for (const re of [/^#{1,3} /gm, /^```/gm, /^\| /gm]) {
    assert.equal(count('README.md', re), count('README.tr.md', re), `başlık / kod bloğu / tablo satırı sayısı EN ≠ TR (${re})`);
  }
  assert.equal(count('docs/reference.md', /^#{1,6} /gm), count('docs/reference.tr.md', /^#{1,6} /gm), 'referans başlık sayısı EN ≠ TR');

  // Komut adları dilden bağımsız: `wisehub <komut …>` ve geri işaretin içinde komutla başlayan adımlar.
  const { COMMANDS } = require('../src/cli-spec.js');
  const TOP = new Set(COMMANDS.map((c) => c.path[0]));
  function mentionedCommands(rel) {
    const text = read(rel);
    const spans = [...doc(rel).codeLines, ...[...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])];
    const out = [];
    for (const span of spans) {
      for (const m of span.matchAll(/\bwisehub ([a-z][a-z-]*(?: [a-z][a-z-]*)*)/g)) out.push(m[1].split(' '));
      const lead = /^([a-z][a-z-]*(?: [a-z][a-z-]*)*)/.exec(span.trim());
      if (lead && TOP.has(lead[1].split(' ')[0])) out.push(lead[1].split(' '));
    }
    return out;
  }
  const unique = (paths) => [...new Set(paths.map((p) => p.join(' ')))].sort();
  const en = unique(mentionedCommands('README.md'));
  const tr = unique(mentionedCommands('README.tr.md'));
  assert.ok(en.length >= 20, `README'de yeterince komut örneği bekleniyor (${en.length})`);
  assert.deepEqual(tr, en, 'iki dilde geçen komutlar aynı olmalı');
  for (const parts of mentionedCommands('README.md')) {
    assert.ok(COMMANDS.some((c) => parts.every((w, i) => c.path[i] === w)), `CLI belirtiminde olmayan komut → wisehub ${parts.join(' ')}`);
  }
});
