'use strict';
// wise-skill-hub — yerel katalog HTTP sunucusu (yalnız 127.0.0.1, salt-okunur).
// Sıfır bağımlılık, Node >= 22.
const http = require('node:http');
const { collectCatalogData, renderSiteHtml } = require('./site.js');
const { resolveConfig } = require('./config.js');
const { t } = require('./messages.js');

const TEXT_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8' };

function createCatalogServer({ resolved = resolveConfig() } = {}) {
  return http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...TEXT_HEADERS, Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (pathname === '/' || pathname === '/index.html') {
        const html = renderSiteHtml(collectCatalogData({ resolved }));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(html);
        return;
      }
      res.writeHead(404, TEXT_HEADERS);
      res.end('Not Found');
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, TEXT_HEADERS);
      res.end('Internal Server Error');
    }
  });
}

function parsePort(value) {
  const str = typeof value === 'number' ? String(value) : (typeof value === 'string' ? value : '');
  const num = Number(value);
  if (!/^\d+$/.test(str) || !Number.isInteger(num) || num < 0 || num > 65535) {
    const e = new Error(`Geçersiz port: ${value}`);
    e.code = 'EINVALID';
    throw e;
  }
  return num;
}

function cmdServe({ port = 4173, resolved = resolveConfig(), log = console.log, err = console.error, serverFactory = createCatalogServer } = {}) {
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
      err(t(lang, 'serve.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
      return;
    }
    server.once('listening', () => {
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : parsedPort;
      log(t(lang, 'serve.listening', { url: `http://127.0.0.1:${actualPort}/` }));
      finish(0);
    });
    server.once('error', (e) => {
      err(t(lang, 'serve.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    });
    try {
      server.listen(parsedPort, '127.0.0.1');
    } catch (e) {
      err(t(lang, 'serve.failed', { message: e && e.message ? e.message : String(e) }));
      finish(1);
    }
  });
}

module.exports = {
  createCatalogServer,
  parsePort,
  cmdServe,
};
