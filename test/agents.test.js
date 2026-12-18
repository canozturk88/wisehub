'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const {
  parseAgentMarkdown, validateAgentFile, renderCodexAgent, agentFileForHarness, sameText,
  normalizeNewlines,
} = require('../wise-skill-hub.js');

const SAMPLE = `---
name: code-reviewer
description: Reviews pull requests
model: opus
---

# Reviewer

Check \\ and """ quotes.
`;

test('parseAgentMarkdown: frontmatter + body; eksik alan EINVALID', () => {
  const p = parseAgentMarkdown(SAMPLE);
  assert.equal(p.name, 'code-reviewer');
  assert.equal(p.description, 'Reviews pull requests');
  assert.ok(p.body.startsWith('# Reviewer'));
  assert.throws(() => parseAgentMarkdown('no frontmatter'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseAgentMarkdown('---\nname: x\n---\nbody'), (e) => e.code === 'EINVALID');
  assert.throws(() => validateAgentFile(SAMPLE, { expectedName: 'baska' }), (e) => e.code === 'EINVALID');
  assert.equal(validateAgentFile(SAMPLE, { expectedName: 'code-reviewer' }).name, 'code-reviewer');
});

test('renderCodexAgent: TOML kaçışları + deterministik çıktı; sameText CRLF normalize', () => {
  const parsed = parseAgentMarkdown(SAMPLE);
  const toml = renderCodexAgent(parsed);
  assert.ok(toml.startsWith('name = "code-reviewer"\ndescription = "Reviews pull requests"\ndeveloper_instructions = """\n'));
  assert.ok(toml.includes('Check \\\\ and \\"\\"\\" quotes.'));
  assert.ok(toml.endsWith('\n"""\n'));
  assert.equal(sameText('a\r\nb', 'a\nb'), true);
  assert.equal(sameText('a', 'b'), false);
});

test('agentFileForHarness: markdown vs codex toml, agentsDir yoksa null', () => {
  const parsed = parseAgentMarkdown(SAMPLE);
  const claude = agentFileForHarness({ id: 'claude', agentsDir: '/x' }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.equal(claude.fileName, 'code-reviewer.md');
  assert.equal(claude.content, SAMPLE);
  const codex = agentFileForHarness({ id: 'codex', agentsDir: '/y' }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.equal(codex.fileName, 'code-reviewer.toml');
  assert.ok(codex.content.includes('developer_instructions'));
  const pi = agentFileForHarness({ id: 'pi', agentsDir: null }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.equal(pi, null);
});

test('parseAgentMarkdown: CRLF, tırnak soyma, bilinmeyen alanlar ve bozuk frontmatter', () => {
  const crlf = '---\r\nname: "my-agent"\r\ndescription: \'Does things\'\r\nmodel: opus\r\n---\r\n\r\nBody line\r\n';
  const p = parseAgentMarkdown(crlf);
  assert.equal(p.name, 'my-agent');
  assert.equal(p.description, 'Does things');
  assert.equal(p.body, 'Body line');
  assert.equal(normalizeNewlines('a\r\nb\rc'), 'a\nb\rc');
  assert.throws(() => parseAgentMarkdown('---\nname: x\ndescription: d\n'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseAgentMarkdown('---\nname x\ndescription: d\n---\nbody'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseAgentMarkdown('---\nname: x\ndescription:   \n---\nbody'), (e) => e.code === 'EINVALID');
  assert.throws(() => parseAgentMarkdown(null), (e) => e.code === 'EINVALID');
});

test('validateAgentFile: geçersiz agent adı EINVALID', () => {
  const text = '---\nname: ../evil\ndescription: d\n---\nbody';
  assert.throws(() => validateAgentFile(text), (e) => e.code === 'EINVALID');
  assert.throws(() => validateAgentFile(text, { expectedName: '../evil' }), (e) => e.code === 'EINVALID');
});

test('renderCodexAgent: name/description JSON kaçışları ve body normalize', () => {
  const toml = renderCodexAgent({
    name: 'a"b\\c',
    description: 'line "quoted"',
    body: 'x\r\ny \\ """z"""',
  });
  assert.ok(toml.startsWith('name = "a\\"b\\\\c"\ndescription = "line \\"quoted\\""\ndeveloper_instructions = """\n'));
  assert.ok(toml.includes('x\ny \\\\ \\"\\"\\"z\\"\\"\\"'));
  assert.ok(toml.endsWith('\n"""\n'));
});

test('agentFileForHarness: agentsDir undefined → null; diger harness .md', () => {
  const parsed = parseAgentMarkdown(SAMPLE);
  assert.equal(agentFileForHarness({ id: 'claude' }, 'code-reviewer', { text: SAMPLE, parsed }), null);
  assert.equal(agentFileForHarness(null, 'code-reviewer', { text: SAMPLE, parsed }), null);
  const opencode = agentFileForHarness({ id: 'opencode', agentsDir: '/o' }, 'code-reviewer', { text: SAMPLE, parsed });
  assert.deepEqual(opencode, { fileName: 'code-reviewer.md', content: SAMPLE });
});
