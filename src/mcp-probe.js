'use strict';
// wise-skill-hub — canlı MCP probu (stdio NDJSON JSON-RPC + HTTP/SSE Streamable HTTP).
// Sıfır bağımlılık, Node >= 18. Sunucu stderr'i asla okunmaz/yazdırılmaz; hata metinleri redakte edilir.
const { spawn } = require('child_process');

const PROTOCOL_VERSION = '2024-11-05';
const CLIENT_INFO = { name: 'wise-skill-hub', version: '0.1.0' };

function makeRedactor(server) {
  const secrets = [];
  const collect = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    try {
      for (const value of Object.values(obj)) {
        if (typeof value === 'string' && value.length >= 3) secrets.push(value);
      }
    } catch {
      // Toplama başarısızsa redaksiyon yapılmaz.
    }
  };
  collect(server && server.env);
  collect(server && server.headers);
  // Uzun sırlar önce maskelenir; kısa sır onların parçası olabilir.
  secrets.sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text == null ? '' : String(text);
    for (const secret of secrets) {
      if (secret) out = out.split(secret).join('***');
    }
    return out;
  };
}

function extractTools(result) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.tools)) return [];
  return result.tools
    .map((x) => (x && typeof x === 'object' ? x.name : undefined))
    .filter((n) => typeof n === 'string');
}

function rpcErrorMessage(error) {
  if (error && typeof error === 'object' && error.message != null) return String(error.message);
  return String(error);
}

function validateRpcResponse(msg, label) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new Error(`${label}: invalid response`);
  }
  if (msg.error) {
    throw new Error(`JSON-RPC error: ${rpcErrorMessage(msg.error)}`);
  }
  if (!Object.prototype.hasOwnProperty.call(msg, 'result') || msg.result == null) {
    throw new Error(`${label}: invalid response`);
  }
}

function pickRpcMessage(messages, expectedId) {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const idMatch = messages.find((m) => m && typeof m === 'object' &&
    (m.id === expectedId || m.id === String(expectedId)));
  if (idMatch) return idMatch;
  const errMsg = messages.find((m) => m && typeof m === 'object' && m.error);
  if (errMsg) return errMsg;
  return null;
}

function parseSseMessages(text) {
  const messages = [];
  const blocks = String(text == null ? '' : text).split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''));
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n');
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) messages.push(...parsed);
      else if (parsed && typeof parsed === 'object') messages.push(parsed);
    } catch {
      // Bozuk SSE data bloğu yok sayılır.
    }
  }
  return messages;
}

function probeStdio(server, { env, timeoutMs, platform, spawnImpl, redact }) {
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let timer = null;
    let buffer = '';
    let phase = 'initialize';

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        if (child && typeof child.kill === 'function') child.kill();
      } catch {
        // Süreç zaten ölmüş olabilir.
      }
    };
    const succeed = (tools) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ok: true, tools, error: null });
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      const msg = err && err.message != null ? err.message : String(err == null ? '' : err);
      resolve({ ok: false, tools: [], error: redact(msg) });
    };

    const spawnFn = typeof spawnImpl === 'function' ? spawnImpl : spawn;
    const command = server.command;
    const args = Array.isArray(server.args) ? server.args : [];
    const shell = platform === 'win32' && !/\.exe$/i.test(String(command == null ? '' : command));
    const childEnv = { ...env, ...(server.env || {}) };

    try {
      child = spawnFn(command, args, {
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell,
      });
    } catch (err) {
      fail(err);
      return;
    }

    timer = setTimeout(() => fail(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);

    const send = (msg) => {
      try {
        if (child && child.stdin && !child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify(msg)}\n`);
        }
      } catch {
        // EPIPE / kapalı stdin yok sayılır.
      }
    };

    const handleMessage = (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const id = msg.id;
      if (phase === 'initialize' && (id === 1 || id === '1')) {
        try {
          validateRpcResponse(msg, 'initialize');
        } catch (err) {
          fail(err);
          return;
        }
        phase = 'tools';
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        return;
      }
      if (phase === 'tools' && (id === 2 || id === '2')) {
        try {
          validateRpcResponse(msg, 'tools/list');
        } catch (err) {
          fail(err);
          return;
        }
        succeed(extractTools(msg.result));
      }
    };

    const processLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      handleMessage(msg);
    };

    if (child && typeof child.on === 'function') {
      child.on('error', (err) => fail(err));
      child.on('exit', (code) => {
        if (!settled) fail(new Error(`process exited (code ${code})`));
      });
    }
    if (child && child.stdin) {
      if (typeof child.stdin.on === 'function') child.stdin.on('error', () => {});
    }
    if (child && child.stderr && typeof child.stderr.on === 'function') {
      // Sunucu stderr'i asla yazdırılmaz; yalnız tampon dolmasın diye tüketilir.
      child.stderr.on('data', () => {});
      child.stderr.on('error', () => {});
    }
    if (child && child.stdout) {
      if (typeof child.stdout.setEncoding === 'function') child.stdout.setEncoding('utf8');
      if (typeof child.stdout.on === 'function') {
        child.stdout.on('data', (chunk) => {
          buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          let idx;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            processLine(line);
            if (settled) return;
          }
        });
        child.stdout.on('error', () => {});
      }
    }

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
    });
  });
}

async function probeHttp(server, { timeoutMs, fetchImpl, redact }) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
  const url = server.url;
  const baseHeaders = server.headers && typeof server.headers === 'object' ? server.headers : {};
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;
  let rejectTimeout = null;
  const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
  timeoutPromise.catch(() => {});

  try {
    timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch { /* ignore */ }
      rejectTimeout(new Error(`timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const postRpc = async (body, sessionId) => {
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...baseHeaders,
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      };
      let res;
      try {
        res = await Promise.race([
          doFetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
          }),
          timeoutPromise,
        ]);
      } catch (err) {
        if (timedOut || controller.signal.aborted) {
          throw new Error(`timeout after ${timeoutMs}ms`);
        }
        throw err;
      }
      if (!res || !res.ok) {
        const status = res && res.status !== undefined ? res.status : 'error';
        throw new Error(`HTTP ${status}`);
      }
      const getHeader = (name) => (
        res.headers && typeof res.headers.get === 'function' ? res.headers.get(name) : null
      );
      const responseSessionId = getHeader('mcp-session-id');
      const contentType = getHeader('content-type') || '';
      let message;
      if (/text\/event-stream/i.test(contentType)) {
        const text = await Promise.race([res.text(), timeoutPromise]);
        message = pickRpcMessage(parseSseMessages(text), body.id);
      } else {
        const parsed = await Promise.race([res.json(), timeoutPromise]);
        message = Array.isArray(parsed) ? pickRpcMessage(parsed, body.id) : parsed;
      }
      return { message, sessionId: responseSessionId || null };
    };

    const initRes = await postRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
    }, null);
    let sessionId = initRes.sessionId;
    validateRpcResponse(initRes.message, 'initialize');

    try {
      const notifRes = await postRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId);
      if (notifRes && notifRes.sessionId) sessionId = sessionId || notifRes.sessionId;
    } catch {
      // notifications/initialized best-effort; hatalar yutulur.
    }

    const listRes = await postRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    }, sessionId);
    validateRpcResponse(listRes.message, 'tools/list');
    return { ok: true, tools: extractTools(listRes.message.result), error: null };
  } catch (err) {
    if (timedOut || controller.signal.aborted) {
      return { ok: false, tools: [], error: redact(`timeout after ${timeoutMs}ms`) };
    }
    const msg = err && err.message != null ? err.message : String(err == null ? '' : err);
    return { ok: false, tools: [], error: redact(msg) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeMcpServer(server, options = {}) {
  let redact = (text) => (text == null ? '' : String(text));
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const env = opts.env == null ? process.env : opts.env;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 10000;
    const platform = opts.platform || process.platform;
    redact = makeRedactor(server);
    if (!server || typeof server !== 'object' || Array.isArray(server)) {
      return { ok: false, tools: [], error: redact('invalid server definition') };
    }
    if (server.url) {
      return await probeHttp(server, { timeoutMs, fetchImpl: opts.fetchImpl, redact });
    }
    return await probeStdio(server, {
      env,
      timeoutMs,
      platform,
      spawnImpl: opts.spawnImpl,
      redact,
    });
  } catch (err) {
    const msg = err && err.message != null ? err.message : String(err == null ? '' : err);
    return { ok: false, tools: [], error: redact(msg) };
  }
}

module.exports = {
  probeMcpServer,
};
