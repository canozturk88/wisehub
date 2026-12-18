'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const { parseSkillFrontmatter, runDoctor, resolveConfig, t } = require('../wise-skill-hub.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-doctor-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, v) { write(file, JSON.stringify(v, null, 2)); }
function mkHub(files = {}, { homeDirs = ['.claude'], cfg = {} } = {}) {
  const home = tmpdir();
  for (const d of homeDirs) fs.mkdirSync(path.join(home, d), { recursive: true });
  const company = path.join(home, 'company');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: company }, ...cfg });
  for (const [rel, content] of Object.entries(files)) write(path.join(company, rel), content);
  return resolveConfig({ homeDir: home });
}
const skillMd = (name, desc = 'A skill', body = '\n# Body\n\nUseful content.\n') => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}`;
const setup = (name, over = {}) => ({ name, description: 'S', recommendedBy: 'ali', tags: ['node'], skills: [], agents: [], mcp: [], ...over });

test('parseSkillFrontmatter: tek satır, tırnak, blok skalar, devam satırı, liste, CRLF/BOM', () => {
  const a = parseSkillFrontmatter(skillMd('alpha', 'Simple desc'));
  assert.equal(a.ok, true); assert.equal(a.fields.name, 'alpha'); assert.equal(a.fields.description, 'Simple desc');
  assert.ok(a.body.includes('# Body'));
  const b = parseSkillFrontmatter("\uFEFF---\r\nname: b\r\ndescription: 'Quoted: with colon'\r\nallowed-tools:\r\n  - Bash\r\n---\r\nbody\r\n");
  assert.equal(b.ok, true); assert.equal(b.fields.name, 'b'); assert.equal(b.fields.description, 'Quoted: with colon');
  const c = parseSkillFrontmatter('---\nname: c\ndescription: >\n  Folded line one\n  line two\n---\nbody\n');
  assert.equal(c.fields.description, 'Folded line one line two');
  const d = parseSkillFrontmatter('---\nname: d\ndescription: |\n  Literal line one\n  line two\n---\nbody\n');
  assert.equal(d.fields.description, 'Literal line one\nline two');
  const e = parseSkillFrontmatter('---\nname: e\ndescription: first line\n  continued line\n---\nbody\n');
  assert.equal(e.fields.description, 'first line continued line');
  assert.equal(parseSkillFrontmatter('no frontmatter').ok, false);
  assert.equal(parseSkillFrontmatter('---\nname: x\n---\nbody').ok, true, 'description yoksa ok ama alan boş');
  assert.equal(parseSkillFrontmatter('---\nname x\n---\nbody').ok, false, 'bozuk satır');
});

test('runDoctor: temiz hub — 0 issue, skor 100, grade A', () => {
  const r = mkHub({
    'skills/clean/SKILL.md': skillMd('clean', 'Clean skill', '\nSee [docs](references/api.md).\n'),
    'skills/clean/references/api.md': '# API\n',
    'setups/basic.json': JSON.stringify(setup('basic', { skills: ['clean'] })),
  });
  const res = runDoctor({ resolved: r });
  assert.deepEqual(res.summary, { errors: 0, warnings: 0, infos: 0, skills: 1, agents: 0, mcp: 0, setups: 1 });
  assert.deepEqual(res.issues, []);
  assert.equal(res.score, 100); assert.equal(res.grade, 'A');
});

test('runDoctor: skill sorunları — missing/invalid/eksik alan/mismatch/empty-body/broken-ref/unused/duplicate', () => {
  const r = mkHub({
    'skills/no-md/.keep': '',
    'skills/bad-fm/SKILL.md': 'frontmatter yok',
    'skills/no-desc/SKILL.md': '---\nname: no-desc\ndescription:\n---\n\nSome body\n',
    'skills/mismatch/SKILL.md': skillMd('other-name', 'Desc'),
    'skills/empty-body/SKILL.md': '---\nname: empty-body\ndescription: D\n---\n\n',
    'skills/refs/SKILL.md': skillMd('refs', 'R', '\n[api](references/ok.md) [missing](references/nope.md) `scripts/run.sh` [ext](https://x/y.md) [anchor](#top) `../outside.md` `tmp/*.js`\n'),
    'skills/refs/references/ok.md': 'ok',
    'skills/refs/references/unused.md': 'unused',
    'skills/dup-a/SKILL.md': skillMd('dup', 'Same'),
    'skills/dup-b/SKILL.md': skillMd('dup', 'Same'),
  });
  const res = runDoctor({ resolved: r });
  const has = (code, name) => res.issues.some(i => i.code === code && (name === undefined || i.name === name));
  assert.ok(has('skill.missing-skill-md', 'no-md'));
  assert.ok(has('skill.invalid-frontmatter', 'bad-fm'));
  assert.ok(has('skill.missing-description', 'no-desc'));
  assert.ok(has('skill.name-mismatch', 'mismatch'));
  assert.ok(has('skill.empty-body', 'empty-body'));
  const broken = res.issues.filter(i => i.code === 'skill.broken-reference' && i.name === 'refs');
  assert.equal(broken.length, 2, 'yalnız references/nope.md ve scripts/run.sh');
  assert.ok(broken.every(i => i.severity === 'warn'));
  assert.ok(res.issues.some(i => i.code === 'skill.unused-file' && i.name === 'refs' && i.severity === 'info' && i.message.includes('references/unused.md')));
  assert.ok(res.issues.some(i => i.code === 'skill.duplicate' && i.name === 'dup-a'));
  assert.ok(res.issues.some(i => i.code === 'skill.duplicate' && i.name === 'dup-b'));
  // sıralama: error'lar warn'lardan önce
  const sev = res.issues.map(i => i.severity);
  assert.equal(sev[0], 'error');
  assert.ok(sev.lastIndexOf('error') < sev.indexOf('warn'));
});

test('runDoctor: agent/mcp/setup sorunları + harness uyumu', () => {
  const r = mkHub({
    'skills/ok/SKILL.md': skillMd('ok'),
    'agents/bad.md': 'frontmatter yok',
    'agents/good.md': '---\nname: baska\ndescription: Good\n---\n\nBody\n',
    'mcp/broken.json': '{ bozuk',
    'mcp/nocmd.json': JSON.stringify({ description: 'only meta' }),
    'setups/invalid.json': JSON.stringify({ name: 'farkli' }),
    'setups/refs.json': JSON.stringify(setup('refs', { skills: ['missing-skill'], agents: ['missing-agent'], mcp: ['missing-mcp'], description: '', recommendedBy: null, tags: [] })),
  });
  const res = runDoctor({ resolved: r });
  const has = (code, name) => res.issues.some(i => i.code === code && (name === undefined || i.name === name));
  assert.ok(has('agent.invalid', 'bad'));
  assert.ok(has('agent.name-mismatch', 'good'));
  assert.ok(has('mcp.invalid', 'broken'));
  assert.ok(has('mcp.invalid', 'nocmd'));
  assert.ok(has('setup.invalid', 'invalid'));
  assert.ok(has('setup.missing-skill', 'refs'));
  assert.ok(has('setup.missing-agent', 'refs'));
  assert.ok(has('setup.missing-mcp', 'refs'));
  assert.ok(has('setup.missing-description', 'refs'));
  assert.ok(has('setup.missing-recommended-by', 'refs'));
  assert.ok(has('setup.untagged', 'refs'));
  assert.ok(res.summary.agents === 2 && res.summary.mcp === 2 && res.summary.setups === 2);
});

test('runDoctor: harness uyarıları (boş/kısmi hub) + scoring/grad sınırları', () => {
  const empty = mkHub({}, { homeDirs: [] });
  const e = runDoctor({ resolved: empty });
  assert.ok(e.issues.some(i => i.code === 'hub.no-harness-enabled' && i.scope === 'hub'));
  assert.equal(e.summary.skills, 0);
  const score0 = e.score;
  assert.ok(score0 >= 0 && score0 <= 100);
  // pi-only: agents/mcp desteklenmez
  const pi = mkHub({
    'skills/ok/SKILL.md': skillMd('ok'),
    'agents/a.md': '---\nname: a\ndescription: A\n---\n\nBody\n',
    'mcp/m.json': JSON.stringify({ command: 'npx', args: ['x'] }),
  }, { homeDirs: ['.pi/agent'] });
  const p = runDoctor({ resolved: pi });
  assert.ok(p.issues.some(i => i.code === 'harness.agent-unsupported'));
  assert.ok(p.issues.some(i => i.code === 'harness.mcp-unsupported'));
  // skor formülü: 2 warn + 1 info → 100-6-1 = 93 grade A; 1 error + 7 warn → 100-10-21=69 grade D
  const twoWarnOneInfo = mkHub({
    'skills/s/SKILL.md': skillMd('other', 'D', '\nBody\n'),
    'skills/s/references/unused.md': 'x',
    'setups/w.json': JSON.stringify(setup('w', { description: '', recommendedBy: null })),
  });
  const r2 = runDoctor({ resolved: twoWarnOneInfo });
  // name-mismatch warn + missing-description warn + missing-recommended-by warn + unused info = 3 warn + 1 info → 100-9-1=90
  assert.equal(r2.summary.warnings, 3); assert.equal(r2.summary.infos, 1);
  assert.equal(r2.score, 90); assert.equal(r2.grade, 'A');
});
