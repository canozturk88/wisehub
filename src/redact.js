'use strict';
// Shared secret redaction helpers for MCP doctor and probe.
function collectSecrets(server) {
  const set = new Set();
  const addFrom = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    try {
      for (const value of Object.values(obj)) {
        if (typeof value !== 'string' || value.length < 3) continue;
        set.add(value);
        // "Bearer <token>"/"Basic <token>" değerlerinde token kısmını da maskele.
        const auth = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value);
        if (auth && auth[1].trim().length >= 3) set.add(auth[1].trim());
      }
    } catch {
      // ignore
    }
  };
  if (server && typeof server === 'object' && !Array.isArray(server)) {
    addFrom(server.env);
    addFrom(server.headers);
  }
  return [...set].sort((a, b) => b.length - a.length);
}

function maskSecrets(text, secrets) {
  let out = text == null ? '' : String(text);
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***');
  }
  return out;
}

function redactServerSecrets(text, server) {
  return maskSecrets(text, collectSecrets(server));
}

function makeRedactor(server) {
  const secrets = collectSecrets(server);
  return (text) => maskSecrets(text, secrets);
}

module.exports = {
  collectSecrets,
  maskSecrets,
  redactServerSecrets,
  makeRedactor,
};
