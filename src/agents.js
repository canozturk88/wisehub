'use strict';
// wise-skill-hub — agent primitifleri: Markdown frontmatter ayrıştırma, doğrulama, Codex TOML üretimi.
// Sıfır bağımlılık, Node >= 18. Dosya yazmaz.

const { isValidName } = require('./setups.js');

function invalidError(message) {
  const err = new Error(message);
  err.code = 'EINVALID';
  return err;
}

// CRLF → LF (yalnız \r\n; tek \r korunur).
function normalizeNewlines(s) {
  return typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s;
}

function sameText(a, b) {
  return normalizeNewlines(a) === normalizeNewlines(b);
}

// Metin '---' satırıyla başlar; ikinci '---' satırına kadar frontmatter.
function parseAgentMarkdown(text) {
  if (typeof text !== 'string') throw invalidError('Agent dosyası metin olmalı');
  const lines = normalizeNewlines(text).split('\n');
  if (lines[0] !== '---') throw invalidError('Agent dosyası frontmatter (---) ile başlamalı');
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) throw invalidError('Agent frontmatter kapanışı (---) bulunamadı');

  const fields = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const colon = line.indexOf(':');
    if (colon === -1) throw invalidError(`Geçersiz frontmatter satırı: ${JSON.stringify(line)}`);
    const key = line.slice(0, colon).trim();
    if (!key) throw invalidError(`Geçersiz frontmatter satırı: ${JSON.stringify(line)}`);
    let value = line.slice(colon + 1).trim();
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' || first === "'") && first === last) {
        value = value.slice(1, -1);
      }
    }
    fields[key] = value;
  }

  const name = fields.name === undefined ? '' : fields.name;
  const description = fields.description === undefined ? '' : fields.description;
  if (!name) throw invalidError('Agent frontmatter "name" alanı zorunlu');
  if (!description) throw invalidError('Agent frontmatter "description" alanı zorunlu');

  let body = lines.slice(end + 1).join('\n');
  if (body.startsWith('\n')) body = body.slice(1);
  body = body.replace(/\s+$/, '');
  return { name, description, body };
}

// parse + ad doğrulama + beklenen dosya adı eşleşmesi.
function validateAgentFile(text, opts = {}) {
  const expectedName = opts && opts.expectedName != null ? opts.expectedName : null;
  const parsed = parseAgentMarkdown(text);
  if (!isValidName(parsed.name)) {
    throw invalidError(`Geçersiz agent adı: ${JSON.stringify(parsed.name)}`);
  }
  if (expectedName != null && parsed.name !== expectedName) {
    throw invalidError(`Agent adı dosya adıyla eşleşmiyor: "${parsed.name}" ≠ "${expectedName}"`);
  }
  return parsed;
}

// Codex agent TOML'u: name/description JSON basic string, developer_instructions çok satırlı string.
function renderCodexAgent({ name, description, body } = {}) {
  const normalized = normalizeNewlines(typeof body === 'string' ? body : '');
  const escaped = normalized.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
  return `name = ${JSON.stringify(name)}\n`
    + `description = ${JSON.stringify(description)}\n`
    + `developer_instructions = """\n`
    + `${escaped}\n`
    + `"""\n`;
}

// Harness'a göre agent dosyası: codex → .toml, diğerleri → .md; agentsDir yoksa null.
function agentFileForHarness(harness, name, { text, parsed } = {}) {
  if (!harness || !harness.agentsDir) return null;
  if (harness.id === 'codex') {
    return { fileName: `${name}.toml`, content: renderCodexAgent(parsed) };
  }
  return { fileName: `${name}.md`, content: text };
}

module.exports = {
  parseAgentMarkdown,
  validateAgentFile,
  normalizeNewlines,
  sameText,
  renderCodexAgent,
  agentFileForHarness,
};
