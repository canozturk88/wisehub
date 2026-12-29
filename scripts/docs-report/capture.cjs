'use strict';
// Re-captures the README screenshots (docs/assets/report.png and report.tr.png) from REAL output.
//
//   node scripts/docs-report/capture.cjs            # 1) scenario + 2) pull in the Linux container + 3) report.src.html
//   powershell -File scripts/docs-report/render.ps1 # 4) render + crop the two PNGs (headless Edge, Windows)
//
// Scenario (the one the README shows): computer "Windows 1" published three skills, one agent and one MCP server
// that needs a local token; a Linux computer has an older pdf-toolkit and a tool of its own. Stage 1 pushes from a
// throwaway home with the current working tree (platform win32/x64). Stage 2 runs `machine pull` (preview only) in
// `node:22` with a throwaway HOME — once in English, once with a Turkish locale — so the header reads linux/x64.
// Stage 3 copies the captured lines into report.src.html, each only wrapped in a span by its kind (never retyped).
//
// Needs: Docker running, git, Node. Writes only under the OS temp folder (a new `wsh-docs-report-*` folder) and
// docs/assets/report.src.html. The lines shown in the README's alt texts must match the captured ones.
const { spawnSync } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');

const repoDir = path.resolve(__dirname, '..', '..');
const cli = path.join(repoDir, 'wisehub.js');
const target = path.join(repoDir, 'docs', 'assets', 'report.src.html');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-docs-report-'));
const winHome = path.join(scratch, 'home-win');
const linuxHome = path.join(scratch, 'home-linux');
const bare = path.join(scratch, 'you', 'ai-hub.git');

const say = (text) => console.log(text);
function step(label, r) {
  if (r.status !== 0) {
    say(`${label} FAILED (exit ${r.status})\n${r.stdout || ''}${r.stderr || ''}`);
    process.exit(1);
  }
}
const skill = (root, name, version, description) => {
  const dir = path.join(root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\nversion: ${version}\ndescription: ${description}\n---\n\n# ${name}\n\n${description}\n`);
};
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

// --- 1) "Windows 1" publishes into a local bare repository ---
const winHub = path.join(winHome, '.agents');
skill(winHub, 'geo-audit', '1.2.0', 'Audit a website for AI search visibility.');
skill(winHub, 'hyperframes', '1.4.1', 'Render HTML to video with HyperFrames.');
skill(winHub, 'pdf-toolkit', '1.2.0', 'Extract, merge and fill PDF files.');
write(path.join(winHub, 'agents', 'code-reviewer.md'), '# code-reviewer\n\nReviews pull requests and reports findings.\n');
write(path.join(winHub, 'mcp', 'cloudflare.json'), `${JSON.stringify({ command: 'npx', args: ['-y', 'cloudflare-mcp'], env: { CLOUDFLARE_API_TOKEN: '${CLOUDFLARE_API_TOKEN}' } }, null, 2)}\n`);
const linuxHub = path.join(linuxHome, '.agents');
skill(linuxHub, 'pdf-toolkit', '1.0.0', 'Extract text from PDF files.');
skill(linuxHub, 'my-local-tool', '0.3.0', 'A tool that stays on this computer only.');

const env = { ...process.env, HOME: winHome, USERPROFILE: winHome, TEMP: scratch, TMP: scratch, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };
for (const key of Object.keys(env)) {
  if (/^WISEHUB/i.test(key)) delete env[key];
}
const gitEnv = { ...env, GIT_AUTHOR_NAME: 'wisehub docs', GIT_AUTHOR_EMAIL: 'docs@example.invalid', GIT_COMMITTER_NAME: 'wisehub docs', GIT_COMMITTER_EMAIL: 'docs@example.invalid' };
step('git init --bare', spawnSync('git', ['init', '--bare', bare], { env: gitEnv, encoding: 'utf8' }));
step('machine push', spawnSync(process.execPath, [cli, 'machine', 'push', 'Windows 1', '--repo', bare, '--apply', '--json'], { env: gitEnv, encoding: 'utf8', cwd: winHome }));
say(`1) Windows 1 published (${scratch})`);

// --- 2) the Linux computer pulls (preview only), in English and in Turkish ---
write(path.join(scratch, 'run.sh'), [
  'set -eu',
  'for lang in en tr; do',
  '  export HOME=/tmp/home',
  '  rm -rf /tmp/home',
  '  mkdir -p /tmp/home && cp -r /work/home-linux/. /tmp/home/',
  '  cd /tmp/home',
  '  if [ "$lang" = tr ]; then export LC_ALL=tr_TR.UTF-8 LANG=tr_TR.UTF-8; else export LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8; fi',
  '  node /app/wisehub.js machine pull --repo /you/ai-hub.git > /work/pull-$lang.txt',
  'done',
  '',
].join('\n'));
const toWin = (p) => p.replace(/\\/g, '/');
const docker = spawnSync('docker', [
  'run', '--rm',
  '-v', `${toWin(repoDir)}:/app:ro`,
  '-v', `${toWin(path.join(scratch, 'you'))}:/you`,
  '-v', `${toWin(scratch)}:/work`,
  'node:22', 'sh', '/work/run.sh',
], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' });
step('docker run (is Docker Desktop running?)', docker);
const captured = {};
for (const lang of ['en', 'tr']) {
  captured[lang] = fs.readFileSync(path.join(scratch, `pull-${lang}.txt`), 'utf8').split('\n').filter((l, i, all) => !(i === all.length - 1 && l === ''));
}
say(`2) pulled in node:22 (${captured.en.length} English / ${captured.tr.length} Turkish lines)`);

// --- 3) report.src.html: every captured line is wrapped in a span by its kind ---
const original = fs.readFileSync(target, 'utf8');
const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const wrap = (cls, inner) => `<span class="${cls}">${inner}</span>`;
function lineHtml(line) {
  const text = esc(line);
  if (/^Hub (repository|deposu): /.test(line)) return wrap('dim', text);
  if (/^(Comparing with|Windows 1 ile karşılaştırılıyor)/.test(line)) return wrap('head', text);
  if (/^(Preview only|Önizleme —)/.test(line)) return wrap('final', text);
  if (/^`--apply` (also brings|depodan)/.test(line)) return wrap('carry', text);
  if (/^  -> /.test(line)) return wrap('hint', text);
  if (/^  - /.test(line)) return wrap('note', text);
  if (/^  \S/.test(line)) {
    // Item line: the name in amber, versions in purple, spacing kept as captured.
    const only = /^(\s+(?:only on .*|yalnız .*): )(\S+)$/.exec(line);
    if (only) return wrap('item', `${esc(only[1])}${wrap('name', esc(only[2]))}`);
    const parts = line.replace(/^\s+/, '').split(/(\s+)/);
    let inner = '';
    let named = false;
    for (let i = 0; i < parts.length; i += 2) {
      const token = parts[i];
      if (token) {
        if (!named) {
          inner += wrap('name', esc(token));
          named = true;
        } else if (/^v\d/.test(token)) inner += wrap('ver', esc(token));
        else if (token === '->') inner += wrap('ver', '-&gt;');
        else inner += esc(token);
      }
      inner += parts[i + 1] || '';
    }
    return wrap('item', `  ${inner}`);
  }
  return wrap('sec', text); // section title
}
let html = original;
for (const [lang, cls] of [['en', 'i18n-en'], ['tr', 'i18n-tr']]) {
  const re = new RegExp(`(<div class="term ${cls}">\\n[\\s\\S]*?<pre><span class="cmd">[^\\n]*\\n)[\\s\\S]*?(</pre>)`);
  if (!re.test(html)) {
    say(`report.src.html has no ${cls} block`);
    process.exit(1);
  }
  html = html.replace(re, (m, open, close) => `${open}${captured[lang].map(lineHtml).join('\n')}${close}`);
  const render = html
    .replace('<html lang="en">', lang === 'tr' ? '<html lang="tr" class="tr">' : '<html lang="en">')
    .replace('html, body { margin: 0; background: #0d1528; }', 'html, body { margin: 0; background: #ff00ff; }');
  write(path.join(scratch, `render-${lang}.html`), render);
}
fs.writeFileSync(target, html);
write(path.join(scratch, 'scratch-path.txt'), scratch);
say(`3) wrote docs/assets/report.src.html`);
say(`next: powershell -NoProfile -File scripts/docs-report/render.ps1 -Scratch "${scratch}"`);
