'use strict';
// wise-skill-hub — salt-okunur registry + isteğe bağlı token'lı publish API'si ve portal/dashboard.
// Sıfır bağımlılık, Node >= 22. Sunucu yalnız 127.0.0.1'e bağlanır; token yoksa yazma kapalıdır.
const http = require('node:http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveConfig, loadJsonFile } = require('./config.js');
const { collectCatalogData, renderSiteHtml, escapeHtml } = require('./site.js');
const { collectProfiles, validateProfile } = require('./profiles.js');
const { validateSetup } = require('./setups.js');
const { getVersionInfo } = require('./version.js');
const { isValidName } = require('./setups.js');
const { parsePort } = require('./serve.js');
const { t } = require('./messages.js');

const REGISTRY_SCHEMA_VERSION = 1;
const ITEM_TYPES = ['skills', 'agents', 'mcp', 'setups', 'profiles'];
const MAX_BODY_BYTES = 64 * 1024;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const TEXT_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8' };

function buildRegistry({ resolved = resolveConfig(), now = new Date() } = {}) {
  const catalog = collectCatalogData({ resolved, now });
  const versionInfo = getVersionInfo({ resolved });
  const profiles = collectProfiles({ resolved })
    .filter((entry) => entry.valid)
    .map((entry) => ({
      name: entry.profile.name,
      description: entry.profile.description,
      tags: entry.profile.tags,
      setups: entry.profile.setups,
      skills: entry.profile.skills,
      agents: entry.profile.agents,
      mcp: entry.profile.mcp,
    }));
  const items = {
    skills: catalog.skills,
    agents: catalog.agents,
    mcp: catalog.mcp,
    setups: catalog.setups,
    profiles,
  };
  const counts = {
    skills: items.skills.length,
    agents: items.agents.length,
    mcp: items.mcp.length,
    setups: items.setups.length,
    profiles: items.profiles.length,
  };
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    generatedAt: catalog.generatedAt,
    generator: { name: 'wise-skill-hub', version: versionInfo.version },
    counts,
    items,
  };
}

function send(res, method, status, headers, body) {
  res.writeHead(status, headers);
  if (method === 'HEAD') res.end();
  else res.end(body);
}

function sendJson(res, method, status, obj, extraHeaders) {
  send(res, method, status, { ...JSON_HEADERS, ...(extraHeaders || {}) }, JSON.stringify(obj, null, 2));
}

function findItem(registry, type, name) {
  if (!ITEM_TYPES.includes(type) || !isValidName(name)) return null;
  const list = registry.items[type];
  if (!Array.isArray(list)) return null;
  const item = list.find((x) => x && x.name === name);
  return item || null;
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish({ ok: false, error: 'payload-too-large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish({ ok: true, body: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => finish({ ok: false, error: 'read-error' }));
  });
}

function publishItem({ resolved, type, raw }) {
  const paths = resolved.paths;
  let normalized;
  let name;
  if (type === 'setup') {
    try {
      normalized = validateSetup(raw);
    } catch (err) {
      return { status: 422, body: { error: 'invalid', detail: err && err.message ? err.message : 'invalid setup' } };
    }
    name = normalized.name;
  } else {
    const nameCandidate = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.name : undefined;
    const validated = validateProfile(raw, { expectedName: isValidName(nameCandidate) ? nameCandidate : null });
    if (!validated.ok) return { status: 422, body: { error: 'invalid', detail: validated.error } };
    normalized = validated.profile;
    name = normalized.name;
  }
  const dirName = type === 'setup' ? 'setups' : 'profiles';
  const dir = dirName === 'setups' ? paths.setupsDir : paths.profilesDir;
  const relFile = `${dirName}/${name}.json`;
  const dirStat = lstatOrNull(dir);
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
    return { status: 409, body: { error: 'unsafe-target' } };
  }
  const target = path.join(dir, `${name}.json`);
  const targetStat = lstatOrNull(target);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    return { status: 409, body: { error: 'unsafe-target' } };
  }
  const content = JSON.stringify(normalized, null, 2) + '\n';
  if (targetStat) {
    try {
      if (fs.readFileSync(target, 'utf8') === content) {
        return { status: 200, body: { ok: true, type: dirName, name, file: relFile, unchanged: true, backup: null } };
      }
    } catch {
      // okunamayan hedef yedeklenip üzerine yazılır (safety: regular dosya doğrulandı)
    }
  }
  let backup = null;
  try {
    if (targetStat && paths.backupDir) {
      const backupTarget = path.join(paths.backupDir, 'hub', dirName, `${name}.json`);
      fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
      fs.copyFileSync(target, backupTarget);
      backup = backupTarget;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(target, content);
  } catch (err) {
    return { status: 500, body: { error: 'write-failed' } };
  }
  return { status: 201, body: { ok: true, type: dirName, name, file: relFile, unchanged: false, backup } };
}

function renderDashboard({ registry, writesEnabled }) {
  const counts = registry.counts;
  const rows = ['skills', 'agents', 'mcp', 'setups', 'profiles']
    .map((k) => `<li>${escapeHtml(k)}: ${Number(counts[k]) || 0}</li>`)
    .join('');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>wise-skill-hub registry</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px}code{background:#eef;padding:2px 5px;border-radius:4px}</style></head>
<body>
<h1>wise-skill-hub registry</h1>
<p>Generator: ${escapeHtml(registry.generator.name)} ${escapeHtml(registry.generator.version)} · Generated: ${escapeHtml(registry.generatedAt)}</p>
<h2>Catalog</h2>
<ul>${rows}</ul>
<p>Writes: <strong>${writesEnabled ? 'enabled' : 'disabled'}</strong></p>
<p><a href="/">Catalog portal</a> · <a href="/api/v1/catalog">/api/v1/catalog</a> · <a href="/api/v1/health">/api/v1/health</a></p>
</body>
</html>`;
}

function createRegistryServer({ resolved = resolveConfig(), now = () => new Date(), token } = {}) {
  const writeToken = token !== undefined ? token : (process.env.WISE_SKILL_HUB_REGISTRY_TOKEN || null);
  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    try {
      if (method === 'POST') {
        const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        let type = null;
        if (pathname === '/api/v1/publish/setup') type = 'setup';
        else if (pathname === '/api/v1/publish/profile') type = 'profile';
        if (!type) {
          res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
          res.end('Method Not Allowed');
          return;
        }
        if (!writeToken) {
          sendJson(res, method, 403, { error: 'write-disabled' });
          return;
        }
        const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
        const expected = `Bearer ${writeToken}`;
        if (!safeEqual(auth, expected)) {
          sendJson(res, method, 401, { error: 'unauthorized' });
          return;
        }
        const body = await readBody(req);
        if (!body.ok) {
          sendJson(res, method, body.error === 'payload-too-large' ? 413 : 400, { error: body.error });
          return;
        }
        let raw;
        try {
          raw = JSON.parse(body.body);
        } catch {
          sendJson(res, method, 400, { error: 'invalid-json' });
          return;
        }
        const result = publishItem({ resolved, type, raw });
        sendJson(res, method, result.status, result.body);
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;

      if (pathname === '/' || pathname === '/index.html') {
        const html = renderSiteHtml(collectCatalogData({ resolved, now: now() }));
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/dashboard') {
        const html = renderDashboard({ registry: buildRegistry({ resolved, now: now() }), writesEnabled: !!writeToken });
        send(res, method, 200, HTML_HEADERS, html);
        return;
      }

      if (pathname === '/api/v1/health') {
        const info = getVersionInfo({ resolved });
        send(res, method, 200, JSON_HEADERS, JSON.stringify({ ok: true, name: 'wise-skill-hub', version: info.version }));
        return;
      }

      if (pathname === '/api/v1/catalog') {
        const registry = buildRegistry({ resolved, now: now() });
        send(res, method, 200, JSON_HEADERS, JSON.stringify(registry, null, 2));
        return;
      }

      if (pathname.startsWith('/api/v1/items/')) {
        const rest = pathname.slice('/api/v1/items/'.length).split('/');
        if (rest.length === 2 && rest[0] && rest[1]) {
          let type;
          let name;
          try {
            type = decodeURIComponent(rest[0]);
            name = decodeURIComponent(rest[1]);
          } catch {
            type = '';
            name = '';
          }
          const registry = buildRegistry({ resolved, now: now() });
          const item = findItem(registry, type, name);
          if (item) {
            send(res, method, 200, JSON_HEADERS, JSON.stringify({ type, name, item }, null, 2));
            return;
          }
        }
        sendJson(res, method, 404, { error: 'not-found' });
        return;
      }

      sendJson(res, method, 404, { error: 'not-found' });
    } catch {
      if (!res.headersSent) res.writeHead(500, JSON_HEADERS);
      if (method === 'HEAD') res.end();
      else res.end(JSON.stringify({ error: 'internal-error' }));
    }
  });
}

function cmdRegistryIndex({ resolved = resolveConfig(), json = false, log = console.log, now = new Date() } = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  const registry = buildRegistry({ resolved, now });
  if (json) {
    log(JSON.stringify(registry, null, 2));
    return 0;
  }
  log(t(lang, 'registry.header', {
    schemaVersion: registry.schemaVersion,
    skills: registry.counts.skills,
    agents: registry.counts.agents,
    mcp: registry.counts.mcp,
    setups: registry.counts.setups,
    profiles: registry.counts.profiles,
  }));
  log(t(lang, 'registry.generated', { date: registry.generatedAt }));
  return 0;
}

function cmdRegistryServe({
  port = 4180,
  resolved = resolveConfig(),
  log = console.log,
  err = console.error,
  serverFactory = createRegistryServer,
} = {}) {
  const lang = (resolved && resolved.config && resolved.config.lang) || 'en';
  let parsedPort;
  try {
    parsedPort = parsePort(port);
  } catch (e) {
    err(t(lang, 'serve.invalidPort', { port }));
    return Promise.resolve(1);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    let server;
    try {
      server = serverFactory({ resolved });
    } catch (e) {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
      return;
    }
    server.once('listening', () => {
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : parsedPort;
      log(t(lang, 'registry.listening', { url: `http://127.0.0.1:${actualPort}/` }));
      finish(0);
    });
    server.once('error', (e) => {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    });
    try {
      server.listen(parsedPort, '127.0.0.1');
    } catch (e) {
      err(t(lang, 'registry.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    }
  });
}

module.exports = {
  REGISTRY_SCHEMA_VERSION,
  ITEM_TYPES,
  buildRegistry,
  createRegistryServer,
  cmdRegistryIndex,
  cmdRegistryServe,
};
