'use strict';
// wisehub — canlı MCP probu (stdio NDJSON JSON-RPC + HTTP/SSE Streamable HTTP).
// Sıfır bağımlılık, Node >= 22. Sunucu stderr'i asla olduğu gibi yazdırılmaz; hata metinleri redakte edilir
// ve yalnız son birkaç satır (stderrTail) sonuçta taşınır.
//
// Windows: süreç `spawnAsync` ile başlar (çalıştırılabiliri PATH×PATHEXT üzerinden bulur; .exe/ikili dosyalar
// shellsiz, .cmd/.bat shim'leri doğrulanmış + tırnaklanmış tek satır olarak çalışır; güvensiz argümanda hiçbir
// şey başlatılmaz). Sonuçlanınca süreç ağacı sonlandırılır (killTree: Windows'ta cmd.exe shim arkasındaki gerçek
// sunucu da ölür) ve stdio kanalları kapatılır; böylece CLI her zaman çıkabilir.
const { spawnAsync, killTree, destroyPipes } = require('./spawn.js');
const { makeRedactor } = require('./redact.js');

const PROTOCOL_VERSION = '2024-11-05';
const STDERR_TAIL_LINES = 5;
const STDERR_TAIL_LINE_CHARS = 200;
const STDERR_BUFFER_CHARS = 16 * 1024;
const SESSION_DELETE_TIMEOUT_MS = 2000;

// Sürüm literal'i tek kaynak: package.json (F14). Okunamazsa bilinmeyen sürüm bildirilir.
let CLI_VERSION = '0.0.0';
try {
  CLI_VERSION = String(require('../package.json').version || CLI_VERSION);
} catch {
  // package.json yoksa varsayılan kalır.
}
const CLIENT_INFO = { name: 'wisehub', version: CLI_VERSION };

// Makine-okunur hata kodları (sonuçta `code`; doctor'da `live.error`).
const ERROR = {
  INVALID_SERVER: 'invalid-server',
  UNSUPPORTED_TRANSPORT: 'unsupported-transport',
  UNSAFE_ARGS: 'unsafe-shell-args',
  SPAWN_FAILED: 'spawn-failed',
  TIMEOUT: 'timeout',
  PROCESS_CLOSED: 'process-closed',
  RPC_ERROR: 'rpc-error',
  INVALID_RESPONSE: 'invalid-response',
  HTTP_ERROR: 'http-error',
  NETWORK_ERROR: 'network-error',
  PROBE_ERROR: 'probe-error',
};

function probeError(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  err.probe = true;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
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
    throw probeError(ERROR.INVALID_RESPONSE, `${label}: invalid response`);
  }
  if (msg.error) {
    throw probeError(ERROR.RPC_ERROR, `JSON-RPC error: ${rpcErrorMessage(msg.error)}`);
  }
  if (!Object.prototype.hasOwnProperty.call(msg, 'result') || msg.result == null) {
    throw probeError(ERROR.INVALID_RESPONSE, `${label}: invalid response`);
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

/** stderr'in son N satırı (her satır kısaltılmış); hiçbir şey yoksa null. */
function stderrTail(buffer) {
  const lines = String(buffer == null ? '' : buffer)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return null;
  return lines
    .slice(-STDERR_TAIL_LINES)
    .map((line) => (line.length > STDERR_TAIL_LINE_CHARS ? `${line.slice(0, STDERR_TAIL_LINE_CHARS)}…` : line))
    .join('\n');
}

/** Hata nesnesini tek satırlık metne çevirir: mesaj (+ stderr kuyruğu "|" ile). */
function errorText(err, tail) {
  const message = err && err.message != null ? err.message : String(err == null ? '' : err);
  if (!tail) return message;
  return `${message} | ${tail.replace(/\r?\n/g, ' | ')}`;
}

function errorIndexOf(err) {
  const code = err && err.code;
  return typeof code === 'string' && code ? code : ERROR.PROBE_ERROR;
}

function normalizeServerType(server) {
  return typeof server.type === 'string' ? server.type.trim().toLowerCase() : '';
}

function probeStdio(server, { env, timeoutMs, platform, spawnImpl, redact }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let child = null;
    let timer = null;
    let buffer = '';
    let stderrBuf = '';
    let phase = 'initialize';

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      // Önce ağaç (Windows'ta cmd.exe shim arkasındaki gerçek sunucu), sonra kanallar: event loop açık kalamaz.
      try {
        killTree(child);
      } catch {
        // Süreç zaten ölmüş olabilir.
      }
      try {
        destroyPipes(child);
      } catch {
        // Kanallar zaten kapalı olabilir.
      }
    };
    const settle = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...result, durationMs: Date.now() - started });
    };
    const succeed = (tools) => settle({ ok: true, tools, error: null, code: null, stderrTail: null });
    const fail = (err) => {
      const tail = stderrTail(stderrBuf);
      settle({
        ok: false,
        tools: [],
        error: redact(errorText(err, tail)),
        code: errorIndexOf(err),
        stderrTail: tail ? redact(tail) : null,
      });
    };

    const spawnFn = typeof spawnImpl === 'function' ? spawnImpl : null;
    const command = server.command;
    const args = Array.isArray(server.args) ? server.args : [];
    const childEnv = { ...env, ...(server.env || {}) };
    const spawnOptions = { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true };

    if (spawnFn) {
      // Enjekte edilmiş spawner (testler): eski sözleşme — child döner, `shell` seçeneği platforma göre hesaplanır.
      const shell = platform === 'win32' && !/\.exe$/i.test(String(command == null ? '' : command));
      try {
        const r = spawnFn(command, args, { ...spawnOptions, shell });
        if (r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, 'child')) {
          // spawnAsync sözleşmesi: { child, error, kind, file }
          child = r.child;
          if (!child || r.error) {
            const code = r.error === 'unsafe-shell-args' ? ERROR.UNSAFE_ARGS : ERROR.SPAWN_FAILED;
            fail(probeError(code, r.error ? String(r.error) : 'spawn failed'));
            return;
          }
        } else {
          child = r;
        }
      } catch (err) {
        fail(probeError(ERROR.SPAWN_FAILED, `spawn failed (${(err && err.code) || (err && err.message) || 'unknown'})`));
        return;
      }
    } else {
      const r = spawnAsync(command, args, spawnOptions);
      if (r.error || !r.child) {
        const code = r.error === 'unsafe-shell-args' ? ERROR.UNSAFE_ARGS : ERROR.SPAWN_FAILED;
        const detail = r.error === 'unsafe-shell-args'
          ? 'unsafe-shell-args: argument rejected (quotes, %, ^, ! or newlines cannot be passed through a Windows .cmd shim)'
          : `spawn failed (${r.error || 'unknown'})`;
        fail(probeError(code, detail));
        return;
      }
      child = r.child;
    }

    timer = setTimeout(() => fail(probeError(ERROR.TIMEOUT, `timeout after ${timeoutMs}ms`)), timeoutMs);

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
      child.on('error', (err) => fail(probeError(ERROR.SPAWN_FAILED, `spawn failed (${(err && err.code) || (err && err.message) || 'unknown'})`)));
      // 'exit' yerine 'close': stdout'un son verisi işlenmeden süreç çıkışı yarışı oluşmasın.
      child.on('close', (code, signal) => {
        if (!settled) {
          fail(probeError(ERROR.PROCESS_CLOSED,
            `process closed (code ${code}${signal ? `, signal ${signal}` : ''})`, { exitCode: code, signal: signal || null }));
        }
      });
    }
    if (child && child.stdin) {
      if (typeof child.stdin.on === 'function') child.stdin.on('error', () => {});
    }
    if (child && child.stderr) {
      if (typeof child.stderr.setEncoding === 'function') child.stderr.setEncoding('utf8');
      if (typeof child.stderr.on === 'function') {
        // stderr asla yazdırılmaz; yalnız son birkaç satır tanı için tutulur (redakte edilerek sonuçta taşınır).
        child.stderr.on('data', (chunk) => {
          stderrBuf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          if (stderrBuf.length > STDERR_BUFFER_CHARS) stderrBuf = stderrBuf.slice(-STDERR_BUFFER_CHARS);
        });
        child.stderr.on('error', () => {});
      }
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

async function endSession({ doFetch, url, baseHeaders, sessionId }) {
  // Oturumu kapat (best effort): hata/yavaşlık sonucu geciktirmez.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try { controller.abort(); } catch { /* ignore */ }
  }, SESSION_DELETE_TIMEOUT_MS);
  try {
    await doFetch(url, {
      method: 'DELETE',
      headers: { ...baseHeaders, 'mcp-session-id': sessionId },
      signal: controller.signal,
    });
  } catch {
    // Oturum kapatma başarısız olabilir; yok sayılır.
  } finally {
    clearTimeout(timer);
  }
}

async function probeHttp(server, { timeoutMs, fetchImpl, redact }) {
  const started = Date.now();
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
  const url = server.url;
  const baseHeaders = server.headers && typeof server.headers === 'object' ? server.headers : {};
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;
  let sessionId = null;
  let rejectTimeout = null;
  const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
  timeoutPromise.catch(() => {});

  const finish = (result) => ({ ...result, durationMs: Date.now() - started, stderrTail: null });
  const failure = (code, message) => finish({ ok: false, tools: [], error: redact(message), code });

  try {
    timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch { /* ignore */ }
      rejectTimeout(new Error(`timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const postRpc = async (request, withSession) => {
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...baseHeaders,
        ...(withSession && sessionId ? { 'mcp-session-id': sessionId } : {}),
      };
      let res;
      try {
        res = await Promise.race([
          doFetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(request),
            signal: controller.signal,
          }),
          timeoutPromise,
        ]);
      } catch (err) {
        if (timedOut || controller.signal.aborted) {
          throw probeError(ERROR.TIMEOUT, `timeout after ${timeoutMs}ms`);
        }
        throw probeError(ERROR.NETWORK_ERROR, `request failed (${(err && (err.cause && err.cause.code)) || (err && err.message) || 'unknown'})`);
      }
      if (!res || !res.ok) {
        const status = res && res.status !== undefined ? res.status : 'error';
        throw probeError(ERROR.HTTP_ERROR, `HTTP ${status}`);
      }
      const getHeader = (name) => (
        res.headers && typeof res.headers.get === 'function' ? res.headers.get(name) : null
      );
      const responseSessionId = getHeader('mcp-session-id');
      const contentType = getHeader('content-type') || '';
      let message;
      if (/text\/event-stream/i.test(contentType)) {
        const text = await Promise.race([res.text(), timeoutPromise]);
        message = pickRpcMessage(parseSseMessages(text), request.id);
      } else {
        const parsed = await Promise.race([res.json(), timeoutPromise]);
        message = Array.isArray(parsed) ? pickRpcMessage(parsed, request.id) : parsed;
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
    }, false);
    sessionId = initRes.sessionId;
    validateRpcResponse(initRes.message, 'initialize');

    try {
      const notifRes = await postRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, true);
      if (notifRes && notifRes.sessionId) sessionId = sessionId || notifRes.sessionId;
    } catch {
      // notifications/initialized best-effort; hatalar yutulur.
    }

    const listRes = await postRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    }, true);
    validateRpcResponse(listRes.message, 'tools/list');
    return finish({ ok: true, tools: extractTools(listRes.message.result), error: null, code: null });
  } catch (err) {
    if (timedOut || controller.signal.aborted) {
      return failure(ERROR.TIMEOUT, `timeout after ${timeoutMs}ms`);
    }
    const code = err && err.probe === true ? errorIndexOf(err) : ERROR.PROBE_ERROR;
    return failure(code, err && err.message != null ? err.message : String(err == null ? '' : err));
  } finally {
    if (timer) clearTimeout(timer);
    if (sessionId) {
      try {
        await endSession({ doFetch, url, baseHeaders, sessionId });
      } catch {
        // best effort
      }
    }
  }
}

/**
 * Tek MCP sunucusunu yoklar. Sonuç: { ok, tools, error, code, stderrTail, durationMs }.
 *   error      redakte edilmiş, tek satırlık hata metni (başarıda null)
 *   code       makine-okunur hata kodu (timeout, process-closed, rpc-error, http-error, …)
 *   stderrTail başarısızlıkta sunucu stderr'inin son ≤5 satırı (redakte; yoksa null)
 */
async function probeMcpServer(server, options = {}) {
  let redact = (text) => (text == null ? '' : String(text));
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const env = opts.env == null ? process.env : opts.env;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 10000;
    const platform = opts.platform || process.platform;
    redact = makeRedactor(server);
    if (!server || typeof server !== 'object' || Array.isArray(server)) {
      return { ok: false, tools: [], error: redact('invalid server definition'), code: ERROR.INVALID_SERVER, stderrTail: null, durationMs: 0 };
    }
    const type = normalizeServerType(server);
    if (type === 'sse') {
      return {
        ok: false, tools: [], code: ERROR.UNSUPPORTED_TRANSPORT, stderrTail: null, durationMs: 0,
        error: redact('transport "sse" is not supported (use "http" / Streamable HTTP or "stdio")'),
      };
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
    return { ok: false, tools: [], error: redact(msg), code: errorIndexOf(err), stderrTail: null, durationMs: 0 };
  }
}

module.exports = {
  probeMcpServer,
  CLIENT_INFO,
  PROTOCOL_VERSION,
};
