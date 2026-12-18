'use strict';
// wise-skill-hub — salt-okunur registry: makine-okunur katalog belgesi + yerel HTTP API/portal.
// Sıfır bağımlılık, Node >= 18. Ağ yalnız 127.0.0.1'e bağlanır; yazma/publish API'si yoktur (Git PR akışı).
const http = require('node:http');
const { resolveConfig } = require('./config.js');
const { collectCatalogData, renderSiteHtml } = require('./site.js');
const { collectProfiles } = require('./profiles.js');
const { getVersionInfo } = require('./version.js');
const { isValidName } = require('./setups.js');
const { parsePort } = require('./serve.js');
const { t } = require('./messages.js');

const REGISTRY_SCHEMA_VERSION = 1;
const ITEM_TYPES = ['skills', 'agents', 'mcp', 'setups', 'profiles'];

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

function findItem(registry, type, name) {
  if (!ITEM_TYPES.includes(type) || !isValidName(name)) return null;
  const list = registry.items[type];
  if (!Array.isArray(list)) return null;
  const item = list.find((x) => x && x.name === name);
  return item || null;
}

function createRegistryServer({ resolved = resolveConfig(), now = () => new Date() } = {}) {
  return http.createServer((req, res) => {
    const method = req.method || 'GET';
    try {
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
        send(res, method, 404, JSON_HEADERS, JSON.stringify({ error: 'not-found' }));
        return;
      }

      send(res, method, 404, JSON_HEADERS, JSON.stringify({ error: 'not-found' }));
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
