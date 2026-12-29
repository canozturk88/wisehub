'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtemp } = require('../scripts/tmp-dir.js');
const {
  resolveConfig, createRegistryServer, cmdRegistryServe, parseIp, parseCidr, parseTrustedProxies,
  ipInCidr, isTrustedProxyAddress, isLoopbackAddress, validateRolesConfig, loadRolesFile,
  resolveRole, roleCapabilities, hasCapability, validateJwks, loadJwksFile, verifyJwt,
  authenticateRequest, DEFAULT_ROLES, DEFAULT_TRUSTED_PROXIES,
} = require('../wisehub.js');

function tmpdir() { return mkdtemp(path.join(os.tmpdir(), 'wsh-auth-')); }
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2)); }

function mkHub() {
  const home = tmpdir();
  const hub = path.join(home, 'hub');
  writeJson(path.join(home, '.wise-skill-hub', 'config.json'), { version: 1, hub: { root: hub }, lang: 'en' });
  write(path.join(hub, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nBody\n');
  return { home, hub, resolved: resolveConfig({ homeDir: home }) };
}

function request(port, method, pathName, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathName, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body === null ? undefined : body);
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

const ROLES = {
  version: 1,
  defaultRole: 'reader',
  users: { 'direct-admin@example.test': 'admin' },
  groups: {
    publishers: 'publisher',
    reviewers: 'reviewer',
    admins: 'admin',
  },
};

function headersFor(user, groups = []) {
  const headers = {};
  if (user) headers['X-Forwarded-User'] = user;
  if (groups.length) headers['X-Forwarded-Groups'] = groups.join(',');
  return headers;
}

const SETUP_BODY = {
  name: 'api', description: 'API setup', recommendedBy: 'ali', tags: ['node'],
  skills: ['alpha'], agents: [], mcp: [],
};
const PROFILE_BODY = {
  version: 1, name: 'mobile', description: 'Mobile profile', tags: ['react'],
  setups: ['api'], skills: ['alpha'], agents: [], mcp: [],
};

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(JSON.stringify(input), 'utf8');
  return buf.toString('base64url');
}

function makeJwt({ privateKey, header = { alg: 'RS256', typ: 'JWT', kid: 'rsa1' }, payload }) {
  const h = base64url(header);
  const p = base64url(payload);
  const input = `${h}.${p}`;
  const sig = crypto.sign('sha256', Buffer.from(input, 'utf8'), privateKey);
  return `${input}.${sig.toString('base64url')}`;
}

test('auth: IP/CIDR, trusted proxies, rol eşlemesi ve yetenekler', () => {
  assert.equal(ipInCidr('127.0.0.1', '127.0.0.0/8'), true);
  assert.equal(ipInCidr('10.0.0.5', '10.0.0.0/8'), true);
  assert.equal(ipInCidr('11.0.0.1', '10.0.0.0/8'), false);
  assert.equal(ipInCidr('::1', '::1/128'), true);
  assert.equal(ipInCidr('::ffff:127.0.0.1', '127.0.0.0/8'), true);
  assert.equal(ipInCidr('2001:db8::1', '2001:db8::/32'), true);
  assert.equal(ipInCidr('2001:db9::1', '2001:db8::/32'), false);
  assert.equal(ipInCidr('bad-ip', '127.0.0.0/8'), false);
  assert.equal(parseIp('127.0.0.1').family, 4);
  assert.equal(parseIp('::1').family, 6);
  assert.equal(parseIp('::ffff:10.1.2.3').family, 4);
  assert.equal(parseCidr('127.0.0.0/33'), null);
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('10.0.0.1'), false);

  const def = parseTrustedProxies(undefined);
  assert.equal(def.ok, true);
  assert.equal(def.cidrs.length, DEFAULT_TRUSTED_PROXIES.length);
  assert.equal(isTrustedProxyAddress('127.0.0.1', def.cidrs), true);
  assert.equal(isTrustedProxyAddress('10.0.0.1', def.cidrs), false);
  const custom = parseTrustedProxies('10.0.0.0/8, 192.168.1.5');
  assert.equal(custom.ok, true);
  assert.equal(isTrustedProxyAddress('192.168.1.5', custom.cidrs), true);
  assert.equal(isTrustedProxyAddress('192.168.1.6', custom.cidrs), false);
  assert.equal(parseTrustedProxies('bad cidr', { useDefault: false }).ok, false);
  assert.equal(parseTrustedProxies('', { useDefault: false }).ok, false);

  const valid = validateRolesConfig(ROLES);
  assert.equal(valid.ok, true);
  assert.equal(valid.config.defaultRole, 'reader');
  assert.equal(validateRolesConfig({ version: 2 }).ok, false);
  assert.equal(validateRolesConfig({ version: 1, defaultRole: 'root' }).ok, false);
  assert.equal(validateRolesConfig({ version: 1, groups: { g: 'owner' } }).ok, false);
  assert.equal(validateRolesConfig({ version: 1, users: [] }).ok, false);
  assert.equal(validateRolesConfig({ version: 1, extra: true }).ok, false);
  assert.equal(resolveRole({ roles: ROLES, user: 'nobody@example.test', groups: [] }), 'reader');
  assert.equal(resolveRole({ roles: ROLES, user: 'p@example.test', groups: ['publishers'] }), 'publisher');
  assert.equal(resolveRole({ roles: ROLES, user: 'p@example.test', groups: ['publishers', 'reviewers'] }), 'reviewer');
  assert.equal(resolveRole({ roles: ROLES, user: 'direct-admin@example.test', groups: [] }), 'admin');
  assert.equal(resolveRole({ roles: ROLES, user: 'a@example.test', groups: ['admins'] }), 'admin');
  assert.equal(hasCapability('reader', 'read'), true);
  assert.equal(hasCapability('reader', 'publish'), false);
  assert.equal(hasCapability('publisher', 'publish'), true);
  assert.equal(hasCapability('publisher', 'queue:submit'), true);
  assert.equal(hasCapability('publisher', 'queue:read'), false);
  assert.equal(hasCapability('reviewer', 'queue:read'), true);
  assert.equal(hasCapability('reviewer', 'queue:decide'), true);
  assert.equal(hasCapability('reviewer', 'audit:read'), true);
  assert.equal(hasCapability('admin', 'audit:read'), true);
  assert.equal(hasCapability('unknown', 'read'), false);
  assert.deepEqual(roleCapabilities('publisher').sort(), ['publish', 'queue:submit', 'read']);
  assert.deepEqual(roleCapabilities('reviewer').sort(), ['audit:read', 'publish', 'queue:decide', 'queue:read', 'queue:submit', 'read']);

  const home = tmpdir();
  const file = path.join(home, 'roles.json');
  writeJson(file, ROLES);
  const loaded = loadRolesFile(file);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.config.groups.reviewers, 'reviewer');
  assert.equal(loadRolesFile(path.join(home, 'missing.json')).ok, false);
  write(file, '{bad');
  assert.equal(loadRolesFile(file).error, 'invalid-json');
  const symlink = path.join(home, 'roles-link.json');
  let linked = false;
  try {
    fs.symlinkSync(path.join(home, 'missing.json'), symlink, 'file');
    linked = true;
  } catch {
    try {
      fs.symlinkSync(home, symlink, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch { linked = false; }
  }
  if (linked) assert.equal(loadRolesFile(symlink).error, 'unsafe-file');
  // Depodaki örnek rol dosyası geçerli olmalı
  const template = loadRolesFile(path.join(__dirname, '..', 'docs', 'templates', 'registry-roles.json'));
  assert.equal(template.ok, true);
});

test('trusted-proxy HTTP: auth, roller, publish/queue uçları, güvenlik taraması, denetim', async () => {
  const { resolved, hub } = mkHub();
  const server = createRegistryServer({
    resolved, trustedProxy: true, roles: ROLES, now: () => new Date('2026-12-22T10:00:00.000Z'),
  });
  const port = await listen(server);
  try {
    const health = await request(port, 'GET', '/api/v1/health');
    assert.equal(health.status, 200);
    const unauth = await request(port, 'GET', '/api/v1/catalog');
    assert.equal(unauth.status, 401);
    assert.equal(JSON.parse(unauth.body).error, 'unauthenticated');
    // Gövde/başlık spoof: kullanıcı başlığı olmayan istek reddedilir, sağlık açık
    const spoofNoUser = await request(port, 'POST', '/api/v1/publish/setup', { body: JSON.stringify(SETUP_BODY) });
    assert.equal(spoofNoUser.status, 401);
    const spoofHeaderIgnored = await request(port, 'GET', '/api/v1/catalog', { headers: { 'X-Auth-Request-User': 'ghost@example.test' } });
    assert.equal(spoofHeaderIgnored.status, 200, 'X-Auth-Request-User da desteklenir');
    assert.ok(spoofHeaderIgnored.body.includes('alpha'));

    const reader = headersFor('reader@example.test');
    assert.equal((await request(port, 'GET', '/dashboard', { headers: reader })).status, 200);
    const dash = await request(port, 'GET', '/dashboard', { headers: reader });
    assert.ok(dash.body.includes('Writes: disabled'), 'reader yazamaz');
    assert.equal((await request(port, 'GET', '/api/v1/audit', { headers: reader })).status, 403);
    assert.equal((await request(port, 'GET', '/api/v1/queue', { headers: reader })).status, 403);
    assert.equal((await request(port, 'POST', '/api/v1/publish/setup', { headers: reader, body: JSON.stringify(SETUP_BODY) })).status, 403);
    assert.equal((await request(port, 'POST', '/api/v1/queue/submit', { headers: reader, body: JSON.stringify({ payload: SETUP_BODY }) })).status, 403);

    const publisher = headersFor('publisher@example.test', ['publishers']);
    const dashPub = await request(port, 'GET', '/dashboard', { headers: publisher });
    assert.equal(dashPub.status, 200);
    assert.ok(dashPub.body.includes('Writes: enabled'));
    assert.equal((await request(port, 'GET', '/api/v1/audit', { headers: publisher })).status, 403);
    const pubSetup = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: { ...publisher, 'Content-Type': 'application/json' }, body: JSON.stringify(SETUP_BODY),
    });
    assert.equal(pubSetup.status, 201, pubSetup.body);
    assert.deepEqual(JSON.parse(pubSetup.body).file, 'setups/api.json');
    assert.equal(fs.existsSync(path.join(hub, 'setups', 'api.json')), true);

    // HTTP kuyruk: publisher submit eder, list/decide edemez
    const submit1 = await request(port, 'POST', '/api/v1/queue/submit', {
      headers: publisher, body: JSON.stringify({ payload: PROFILE_BODY, note: 'http submit' }),
    });
    assert.equal(submit1.status, 201, submit1.body);
    const sub1Json = JSON.parse(submit1.body);
    assert.equal(sub1Json.submittedBy, undefined);
    assert.equal(sub1Json.submission.submittedBy, 'publisher@example.test');
    assert.equal(sub1Json.submission.status, 'pending');
    assert.equal(sub1Json.submission.file, 'profiles/mobile.json');
    const id1 = sub1Json.submission.id;
    assert.equal((await request(port, 'GET', '/api/v1/queue', { headers: publisher })).status, 403);
    assert.equal((await request(port, 'GET', `/api/v1/queue/${id1}`, { headers: publisher })).status, 403);
    assert.equal((await request(port, 'POST', `/api/v1/queue/approve/${id1}`, { headers: publisher, body: '{}' })).status, 403);

    const reviewer = headersFor('reviewer@example.test', ['reviewers']);
    assert.equal((await request(port, 'GET', '/api/v1/audit', { headers: reviewer })).status, 200);
    const list = await request(port, 'GET', '/api/v1/queue', { headers: reviewer });
    assert.equal(list.status, 200);
    const listJson = JSON.parse(list.body);
    assert.equal(listJson.total, 1);
    assert.equal(listJson.submissions[0].id, id1);
    assert.ok(!Object.prototype.hasOwnProperty.call(listJson.submissions[0], 'payload'));
    assert.equal((await request(port, 'GET', '/api/v1/queue?status=pending', { headers: reviewer })).status, 200);
    assert.equal((await request(port, 'GET', '/api/v1/queue?status=nope', { headers: reviewer })).status, 400);
    assert.equal((await request(port, 'GET', '/api/v1/queue?limit=0', { headers: reviewer })).status, 400);
    const shown = await request(port, 'GET', `/api/v1/queue/${id1}`, { headers: reviewer });
    assert.equal(shown.status, 200);
    assert.equal(JSON.parse(shown.body).submission.payload.name, 'mobile');
    assert.equal((await request(port, 'GET', '/api/v1/queue/bad-id', { headers: reviewer })).status, 400);
    assert.equal((await request(port, 'GET', '/api/v1/queue/sub-20261222-100000-ffffffff', { headers: reviewer })).status, 404);

    const approvePreview = await request(port, 'POST', `/api/v1/queue/approve/${id1}`, {
      headers: reviewer, body: JSON.stringify({}),
    });
    assert.equal(approvePreview.status, 200, approvePreview.body);
    assert.equal(JSON.parse(approvePreview.body).applied, false);
    assert.equal(fs.existsSync(path.join(hub, 'profiles', 'mobile.json')), false);
    const approveApply = await request(port, 'POST', `/api/v1/queue/approve/${id1}`, {
      headers: reviewer, body: JSON.stringify({ apply: true, reason: 'looks good' }),
    });
    assert.equal(approveApply.status, 200, approveApply.body);
    const approveJson = JSON.parse(approveApply.body);
    assert.equal(approveJson.applied, true);
    assert.equal(approveJson.status, 'approved');
    assert.equal(approveJson.reviewedBy, 'reviewer@example.test');
    assert.ok(!Object.prototype.hasOwnProperty.call(approveJson, 'lang'));
    assert.ok(fs.existsSync(path.join(hub, 'profiles', 'mobile.json')));
    const approveAgain = await request(port, 'POST', `/api/v1/queue/approve/${id1}`, {
      headers: reviewer, body: JSON.stringify({ apply: true }),
    });
    assert.equal(approveAgain.status, 409);
    assert.deepEqual(JSON.parse(approveAgain.body), { error: 'already-decided', status: 'approved' });

    // Red akışı: gerekçe zorunlu, önizleme yazmaz
    const submit2 = await request(port, 'POST', '/api/v1/queue/submit', {
      headers: publisher, body: JSON.stringify({ payload: { ...PROFILE_BODY, name: 'other' } }),
    });
    assert.equal(submit2.status, 201);
    const id2 = JSON.parse(submit2.body).submission.id;
    const rejectNoReason = await request(port, 'POST', `/api/v1/queue/reject/${id2}`, {
      headers: reviewer, body: JSON.stringify({ apply: true }),
    });
    assert.equal(rejectNoReason.status, 422);
    assert.equal(JSON.parse(rejectNoReason.body).error, 'invalid-reason');
    const rejectPreview = await request(port, 'POST', `/api/v1/queue/reject/${id2}`, {
      headers: reviewer, body: JSON.stringify({ reason: 'needs tests' }),
    });
    assert.equal(rejectPreview.status, 200);
    assert.equal(JSON.parse(rejectPreview.body).applied, false);
    const rejectApply = await request(port, 'POST', `/api/v1/queue/reject/${id2}`, {
      headers: reviewer, body: JSON.stringify({ reason: 'needs tests', apply: true }),
    });
    assert.equal(rejectApply.status, 200);
    assert.equal(JSON.parse(rejectApply.body).status, 'rejected');
    assert.equal(fs.existsSync(path.join(hub, 'profiles', 'other.json')), false);

    // Güvenlik bloğu + geçersiz gövde
    const secret = `ghp_${'D'.repeat(24)}`;
    const blocked = await request(port, 'POST', '/api/v1/queue/submit', {
      headers: publisher,
      body: JSON.stringify({ payload: { ...SETUP_BODY, name: 'leaky', description: `token ${secret}` } }),
    });
    assert.equal(blocked.status, 422);
    assert.equal(JSON.parse(blocked.body).error, 'security-blocked');
    assert.ok(!blocked.body.includes(secret));
    assert.equal((await request(port, 'POST', '/api/v1/queue/submit', { headers: publisher, body: JSON.stringify({}) })).status, 422);
    assert.equal((await request(port, 'POST', '/api/v1/queue/submit', { headers: publisher, body: '[]' })).status, 400);
    assert.equal((await request(port, 'POST', '/api/v1/queue/approve/bad-id', { headers: reviewer, body: '{}' })).status, 400);
    assert.equal((await request(port, 'POST', `/api/v1/queue/approve/${id2}`, { headers: reviewer, body: '{bad' })).status, 400);

    // Direct user admin override + audit satırları
    const admin = headersFor('direct-admin@example.test');
    assert.equal((await request(port, 'GET', '/api/v1/audit', { headers: admin })).status, 200);
    const audit = await request(port, 'GET', '/api/v1/audit?limit=20', { headers: admin });
    const auditJson = JSON.parse(audit.body);
    assert.ok(auditJson.entries.some((e) => e.event === 'queue' && e.outcome === 'approved'));
    assert.ok(auditJson.entries.some((e) => e.event === 'queue' && e.outcome === 'rejected'));
    assert.ok(auditJson.entries.some((e) => e.event === 'publish' && e.outcome === 'created'));
    assert.ok(!audit.body.includes('raw-secret-token'));
  } finally {
    await new Promise((r) => server.close(r));
  }

  // Trusted olmayan proxy adresinden gelen başlıklar yok sayılır
  const untrusted = createRegistryServer({
    resolved, trustedProxy: true, roles: ROLES, trustedProxies: ['10.0.0.0/8'],
  });
  const untrustedPort = await listen(untrusted);
  try {
    assert.equal((await request(untrustedPort, 'GET', '/api/v1/health')).status, 200);
    assert.equal((await request(untrustedPort, 'GET', '/api/v1/catalog', { headers: headersFor('direct-admin@example.test') })).status, 401);
    assert.equal((await request(untrustedPort, 'POST', '/api/v1/publish/setup', {
      headers: headersFor('direct-admin@example.test'), body: JSON.stringify(SETUP_BODY),
    })).status, 401);
  } finally {
    await new Promise((r) => untrusted.close(r));
  }

  // Proxy modu kapalıyken kuyruk HTTP uçları kapalıdır
  const local = createRegistryServer({ resolved, token: null, now: () => clock });
  const localPort = await listen(local);
  try {
    const q = await request(localPort, 'GET', '/api/v1/queue');
    assert.equal(q.status, 403);
    assert.equal(JSON.parse(q.body).error, 'auth-disabled');
    const qp = await request(localPort, 'POST', '/api/v1/queue/submit', { body: JSON.stringify({ payload: SETUP_BODY }) });
    assert.equal(qp.status, 403);
  } finally {
    await new Promise((r) => local.close(r));
  }
});

test('JWKS/JWT modu: RS256 doğrulama, claim kontrolleri, hatalar ve dosya güvenliği', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'rsa1', alg: 'RS256', use: 'sig' };
  const jwksValid = validateJwks({ keys: [jwk] });
  assert.equal(jwksValid.ok, true);
  const privateJwk = { ...jwk, d: 'private-material' };
  const rejected = validateJwks({ keys: [privateJwk] });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'private-key-not-allowed');
  assert.equal(validateJwks({ keys: [] }).ok, false);
  assert.equal(validateJwks({ keys: [{ kty: 'RSA', kid: 'x' }] }).ok, false);

  const home = tmpdir();
  const jwksFile = path.join(home, 'jwks.json');
  writeJson(jwksFile, { keys: [jwk] });
  const loaded = loadJwksFile(jwksFile);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.jwks.keys[0].kid, 'rsa1');
  assert.equal(loadJwksFile(path.join(home, 'missing.json')).ok, false);
  write(jwksFile, '{bad');
  assert.equal(loadJwksFile(jwksFile).error, 'invalid-json');
  writeJson(jwksFile, { keys: [jwk] });

  const now = new Date('2026-12-22T10:00:00.000Z');
  const nowSec = Math.floor(now.getTime() / 1000);
  const basePayload = {
    iss: 'https://issuer.example.test', aud: 'wisehub',
    exp: nowSec + 300, nbf: nowSec - 10, sub: 'jwt-user',
    email: 'jwt-reviewer@example.test', groups: ['reviewers'],
  };
  const goodToken = makeJwt({ privateKey, payload: basePayload });
  const okVerify = verifyJwt({ token: goodToken, jwks: jwksValid.jwks, issuer: basePayload.iss, audience: basePayload.aud, now });
  assert.equal(okVerify.ok, true);
  assert.equal(okVerify.user, 'jwt-reviewer@example.test');
  assert.deepEqual(okVerify.groups, ['reviewers']);
  assert.equal(verifyJwt({ token: goodToken, jwks: jwksValid.jwks, now: new Date((nowSec + 400) * 1000) }).error, 'jwt-expired');
  assert.equal(verifyJwt({ token: goodToken, jwks: jwksValid.jwks, issuer: 'https://other.test', now }).error, 'jwt-issuer');
  assert.equal(verifyJwt({ token: goodToken, jwks: jwksValid.jwks, audience: 'other', now }).error, 'jwt-audience');
  assert.equal(verifyJwt({ token: makeJwt({ privateKey, payload: { ...basePayload, nbf: nowSec + 60 } }), jwks: jwksValid.jwks, now }).error, 'jwt-not-yet-valid');
  assert.equal(verifyJwt({ token: makeJwt({ privateKey, payload: { ...basePayload, exp: undefined } }), jwks: jwksValid.jwks, now }).error, 'invalid-jwt');
  assert.equal(verifyJwt({ token: makeJwt({ privateKey, header: { alg: 'none', kid: 'rsa1' }, payload: basePayload }), jwks: jwksValid.jwks, now }).error, 'invalid-jwt');
  const badSig = goodToken.slice(0, -4) + 'AAAA';
  assert.equal(verifyJwt({ token: badSig, jwks: jwksValid.jwks, now }).error, 'invalid-jwt');
  assert.equal(verifyJwt({ token: makeJwt({ privateKey, header: { alg: 'RS256', kid: 'nope' }, payload: basePayload }), jwks: jwksValid.jwks, now }).error, 'jwt-key-missing');

  const server = createRegistryServer({
    resolved: mkHub().resolved,
    trustedProxy: true,
    roles: ROLES,
    jwks: jwksValid.jwks,
    jwtIssuer: basePayload.iss,
    jwtAudience: basePayload.aud,
    now: () => now,
  });
  const port = await listen(server);
  try {
    assert.equal((await request(port, 'GET', '/api/v1/catalog')).status, 401);
    assert.equal((await request(port, 'GET', '/api/v1/catalog', {
      headers: headersFor('direct-admin@example.test'),
    })).status, 401, 'JWKS modunda proxy başlıkları kimlik sayılmaz');
    const ok = await request(port, 'GET', '/api/v1/catalog', { headers: { Authorization: `Bearer ${goodToken}` } });
    assert.equal(ok.status, 200);
    const rev = await request(port, 'GET', '/api/v1/queue', { headers: { Authorization: `Bearer ${goodToken}` } });
    assert.equal(rev.status, 200);
    const pubToken = makeJwt({ privateKey, payload: { ...basePayload, email: 'jwt-publisher@example.test', groups: ['publishers'] } });
    const pub = await request(port, 'POST', '/api/v1/queue/submit', {
      headers: { Authorization: `Bearer ${pubToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: SETUP_BODY }),
    });
    assert.equal(pub.status, 201, pub.body);
    assert.equal(JSON.parse(pub.body).submission.submittedBy, 'jwt-publisher@example.test');
    assert.equal((await request(port, 'GET', '/api/v1/audit', { headers: { Authorization: `Bearer ${pubToken}` } })).status, 403);
    const expiredToken = makeJwt({ privateKey, payload: { ...basePayload, exp: nowSec - 1 } });
    const expired = await request(port, 'GET', '/api/v1/catalog', { headers: { Authorization: `Bearer ${expiredToken}` } });
    assert.equal(expired.status, 401);
    assert.equal(JSON.parse(expired.body).error, 'jwt-expired');
  } finally {
    await new Promise((r) => server.close(r));
  }

  // Untrusted proxy adresinden geçerli JWT bile kabul edilmez
  const untrusted = createRegistryServer({
    resolved: mkHub().resolved, trustedProxy: true, roles: ROLES, trustedProxies: ['10.0.0.0/8'],
    jwks: jwksValid.jwks, jwtIssuer: basePayload.iss, jwtAudience: basePayload.aud, now: () => now,
  });
  const untrustedPort = await listen(untrusted);
  try {
    assert.equal((await request(untrustedPort, 'GET', '/api/v1/catalog', { headers: { Authorization: `Bearer ${goodToken}` } })).status, 401);
  } finally {
    await new Promise((r) => untrusted.close(r));
  }
});

test('rate limit: pencere başına istek sınırı, 429 + Retry-After, pencere sıfırlanması, health muaf', async () => {
  const { resolved } = mkHub();
  let clock = new Date('2026-12-22T10:00:00.000Z');
  const server = createRegistryServer({
    resolved, trustedProxy: true, roles: ROLES, rateLimit: 2, now: () => clock,
  });
  const port = await listen(server);
  try {
    const pub = headersFor('publisher@example.test', ['publishers']);
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: pub })).status, 200);
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: pub })).status, 200);
    const limited = await request(port, 'GET', '/api/v1/catalog', { headers: pub });
    assert.equal(limited.status, 429);
    assert.equal(JSON.parse(limited.body).error, 'rate-limited');
    assert.ok(Number(limited.headers['retry-after']) >= 1);
    // Sağlık uç noktası muaf
    assert.equal((await request(port, 'GET', '/api/v1/health')).status, 200);
    assert.equal((await request(port, 'GET', '/api/v1/health')).status, 200);
    // Farklı kullanıcı kendi kovasına sahip
    const rev = headersFor('reviewer@example.test', ['reviewers']);
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: rev })).status, 200);
    clock = new Date('2026-12-22T10:01:05.000Z');
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: pub })).status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('cmdRegistryServe auth seçenekleri: doğrulama, dosya yükleme ve bind iletimi', async () => {
  const { resolved } = mkHub();
  const home = tmpdir();
  const rolesFile = path.join(home, 'roles.json');
  writeJson(rolesFile, ROLES);
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'rsa1', alg: 'RS256' };
  const jwksFile = path.join(home, 'jwks.json');
  writeJson(jwksFile, { keys: [jwk] });

  const runErr = async (opts) => {
    const errs = [];
    const logs = [];
    const code = await cmdRegistryServe({
      port: 0, resolved, serverFactory: () => new EventEmitter(), log: (...a) => logs.push(a.join(' ')),
      err: (...a) => errs.push(a.join(' ')), ...opts,
    });
    return { code, errs: errs.join('\n'), logs: logs.join('\n') };
  };
  assert.equal((await runErr({ bind: 'bad host' })).code, 1);
  assert.ok((await runErr({ bind: 'bad host' })).errs.length > 0);
  assert.equal((await runErr({ rolesFile })).code, 1, 'trusted-proxy olmadan roles-file reddedilir');
  assert.ok((await runErr({ rolesFile })).errs.includes('--trusted-proxy'));
  const badProxy = await runErr({ trustedProxy: true, trustedProxies: 'bad' });
  assert.equal(badProxy.code, 1);
  assert.ok(badProxy.errs.includes('--trusted-proxies'));
  assert.equal((await runErr({ trustedProxy: true, rolesFile: path.join(home, 'missing.json') })).code, 1);
  assert.equal((await runErr({ trustedProxy: true, jwksFile: path.join(home, 'missing.json') })).code, 1);
  assert.equal((await runErr({ trustedProxy: true, jwtIssuer: 'iss' })).code, 1, 'jwks olmadan jwt-issuer reddedilir');
  assert.equal((await runErr({ trustedProxy: true, jwksFile, jwtIssuer: false })).code, 1);
  const badRate = await runErr({ rateLimit: 'abc' });
  assert.equal(badRate.code, 1);
  assert.ok(badRate.errs.includes('--rate-limit'));

  class FakeServer extends EventEmitter {
    constructor() { super(); this.listenArgs = null; }
    listen(port, host) { this.listenArgs = [port, host]; process.nextTick(() => this.emit('listening')); }
    address() { return { port: 4997 }; }
  }
  let seenOpts = null;
  let fake = null;
  const logs = [];
  const code = await cmdRegistryServe({
    port: 0,
    bind: '127.0.0.1',
    resolved,
    trustedProxy: true,
    trustedProxies: '10.0.0.0/8',
    rolesFile,
    jwksFile,
    jwtIssuer: 'https://issuer.example.test',
    jwtAudience: 'wisehub',
    rateLimit: '60',
    serverFactory: (opts) => { seenOpts = opts; fake = new FakeServer(); return fake; },
    log: (...a) => logs.push(a.join(' ')),
    err: () => {},
  });
  assert.equal(code, 0);
  assert.equal(seenOpts.trustedProxy, true);
  assert.equal(seenOpts.trustedProxies.length, 1);
  assert.equal(seenOpts.roles.groups.reviewers, 'reviewer');
  assert.equal(seenOpts.jwks.keys[0].kid, 'rsa1');
  assert.equal(seenOpts.jwtIssuer, 'https://issuer.example.test');
  assert.equal(seenOpts.jwtAudience, 'wisehub');
  assert.equal(seenOpts.rateLimit, 60);
  assert.deepEqual(fake.listenArgs, [0, '127.0.0.1']);
  assert.ok(logs.join('\n').includes('127.0.0.1:4997'));
  assert.equal(DEFAULT_ROLES.defaultRole, 'reader');
});

test('pre-auth rate limit + kimlik + audit actor + host kontrolü + HTTP sertleştirme', async () => {
  const { resolved, hub } = mkHub();
  let clock = new Date('2026-12-22T10:00:00.000Z');
  // rateLimit 1 → pre-auth IP kovası max(5×1, 300) = 300/dk; audit actor açık
  const server = createRegistryServer({ resolved, trustedProxy: true, roles: ROLES, rateLimit: 1, auditActor: true, now: () => clock });
  assert.equal(server.requestTimeout, 30000);
  assert.equal(server.headersTimeout, 15000);
  assert.equal(server.keepAliveTimeout, 5000);
  const port = await listen(server);
  try {
    // 300 kimliksiz istek 401; 301. 429 + Retry-After; health muaf
    for (let i = 0; i < 300; i += 1) assert.equal((await request(port, 'GET', '/api/v1/catalog')).status, 401);
    const limited = await request(port, 'GET', '/api/v1/catalog');
    assert.equal(limited.status, 429);
    assert.equal(JSON.parse(limited.body).error, 'rate-limited');
    assert.ok(Number(limited.headers['retry-after']) >= 1);
    assert.equal((await request(port, 'GET', '/api/v1/health')).status, 200);
    // IP kovası kimlik doğrulanmış istekleri de sayar: aynı IP'den publisher da 429 alır
    const publisher = headersFor('publisher@example.test', ['publishers']);
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: publisher })).status, 429);
    clock = new Date('2026-12-22T10:01:30.000Z');
    assert.equal((await request(port, 'GET', '/api/v1/catalog')).status, 401, 'pencere sıfırlanınca 401');
    // kullanıcı kovası ayrı: rateLimit 1 → ikinci istek 429
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: publisher })).status, 200);
    assert.equal((await request(port, 'GET', '/api/v1/catalog', { headers: publisher })).status, 429);

    // R5: uzun e-posta / servis kimliği / secret benzeri kimlik → 201 (eski: 422 invalid-by)
    clock = new Date('2026-12-22T10:02:30.000Z');
    const longMail = `${'u'.repeat(150)}@example.test`;
    const svc = `svc_${'t'.repeat(120)}`;
    for (const [idx, user] of [longMail, svc].entries()) {
      const res = await request(port, 'POST', '/api/v1/queue/submit', {
        headers: { ...headersFor(user, ['publishers']), 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { ...SETUP_BODY, name: `svc${idx}` } }),
      });
      assert.equal(res.status, 201, res.body);
      assert.equal(JSON.parse(res.body).submission.submittedBy, user);
    }
    // audit actor: publish/kuyruk satırlarında kimlik (yalnız --audit-actor ile)
    clock = new Date('2026-12-22T10:03:30.000Z');
    const pub = await request(port, 'POST', '/api/v1/publish/setup', {
      headers: { ...headersFor(svc, ['publishers']), 'Content-Type': 'application/json' }, body: JSON.stringify(SETUP_BODY),
    });
    assert.equal(pub.status, 201, pub.body);
    const admin = headersFor('direct-admin@example.test');
    const audit = JSON.parse((await request(port, 'GET', '/api/v1/audit?limit=20', { headers: admin })).body);
    assert.ok(audit.entries.some((e) => e.event === 'publish' && e.outcome === 'created' && e.actor === svc));
    assert.ok(audit.entries.some((e) => e.event === 'queue' && e.outcome === 'submitted' && e.actor === longMail));
    assert.ok(audit.entries.every((e) => typeof e.hash === 'string' && (e.prev === null || typeof e.prev === 'string')));
    assert.equal(audit.entries[0].prev, null, 'ilk satır zincirin başı');
    assert.equal(fs.readFileSync(resolved.paths.auditLogFile, 'utf8').includes('Bearer'), false);
    // Publish sonrası katalog cache'si geçersiz: yeni setup hemen görünür (yeni pencere: rateLimit 1)
    clock = new Date('2026-12-22T10:04:30.000Z');
    const cat = JSON.parse((await request(port, 'GET', '/api/v1/catalog', { headers: admin })).body);
    assert.equal(cat.counts.setups, 1);
    assert.ok(server.registryCache && server.registryCache.stats().builds >= 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.ok(hub);

  // Varsayılan audit actor kapalı: kimlik yazılmaz
  const plain = createRegistryServer({ resolved, trustedProxy: true, roles: ROLES });
  const plainPort = await listen(plain);
  try {
    const pub = headersFor('publisher@example.test', ['publishers']);
    const res = await request(plainPort, 'POST', '/api/v1/queue/submit', {
      headers: { ...pub, 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: { ...SETUP_BODY, name: 'plainq' } }),
    });
    assert.equal(res.status, 201, res.body);
    const lastRow = fs.readFileSync(resolved.paths.auditLogFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)).pop();
    assert.equal(lastRow.event, 'queue');
    assert.equal(lastRow.outcome, 'submitted');
    assert.equal(Object.prototype.hasOwnProperty.call(lastRow, 'actor'), false);
  } finally {
    await new Promise((r) => plain.close(r));
  }

  // Host kontrolü (DNS rebinding): proxy olmayan sunucuda Host loopback olmalı
  const local = createRegistryServer({ resolved, token: null });
  const localPort = await listen(local);
  try {
    const evil = await request(localPort, 'GET', '/api/v1/catalog', { headers: { Host: 'evil.example' } });
    assert.equal(evil.status, 403);
    assert.deepEqual(JSON.parse(evil.body), { error: 'invalid-host' });
    assert.equal((await request(localPort, 'GET', '/api/v1/health', { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await request(localPort, 'GET', '/api/v1/catalog', { headers: { Host: `localhost:${localPort}` } })).status, 200);
    assert.equal((await request(localPort, 'GET', '/api/v1/catalog', { headers: { Host: `[::1]:${localPort}` } })).status, 200);
    assert.equal((await request(localPort, 'GET', '/api/v1/catalog', { headers: { Host: `127.0.0.1:${localPort}` } })).status, 200);
    assert.equal((await request(localPort, 'GET', '/api/v1/catalog', { headers: { Host: '127.0.0.2' } })).status, 200, '127.0.0.0/8 loopback');
    // HTTP sertleştirme: 405 nosniff/no-store; HTML CSP + frame/referrer; JSON frame/referrer
    const method = await request(localPort, 'DELETE', '/');
    assert.equal(method.status, 405);
    assert.equal(method.headers['x-content-type-options'], 'nosniff');
    assert.equal(method.headers['cache-control'], 'no-store');
    assert.equal(method.headers.allow, 'GET, HEAD');
    const page = await request(localPort, 'GET', '/dashboard');
    assert.equal(page.headers['content-security-policy'], "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'");
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    const json = await request(localPort, 'GET', '/api/v1/catalog');
    assert.equal(json.headers['x-frame-options'], 'DENY');
    assert.equal(json.headers['referrer-policy'], 'no-referrer');
    assert.equal(json.headers['content-security-policy'], undefined);
    const portal = await request(localPort, 'GET', '/');
    assert.equal(portal.headers['content-security-policy'], page.headers['content-security-policy']);
    // Bozuk istek hedefi → 400 (eski: 500)
    const net = require('node:net');
    const rawRes = await new Promise((resolve, reject) => {
      const s = net.connect(localPort, '127.0.0.1', () => s.write('GET //[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'));
      let out = '';
      s.on('data', (d) => { out += d.toString(); });
      s.on('end', () => resolve(out));
      s.on('error', reject);
    });
    assert.match(rawRes, /^HTTP\/1\.1 400/);
    assert.ok(rawRes.includes('"invalid-request-target"'));
    // items/<type>/<name> build'den önce doğrulanır: geçersiz istek build tetiklemez
    const before = local.registryCache.stats().builds;
    local.registryCache.invalidate();
    assert.equal((await request(localPort, 'GET', '/api/v1/items/unknown/alpha')).status, 404);
    assert.equal((await request(localPort, 'GET', '/api/v1/items/skills/..%2Fx')).status, 404);
    assert.equal(local.registryCache.stats().builds, before);
    assert.equal((await request(localPort, 'GET', '/api/v1/items/skills/alpha')).status, 200);
    assert.equal(local.registryCache.stats().builds, before + 1, 'geçerli tip/ad build eder');
    assert.equal((await request(localPort, 'GET', '/api/v1/catalog')).status, 200);
    assert.equal(local.registryCache.stats().builds, before + 1, 'aynı parmak izi + TTL → memo');
  } finally {
    await new Promise((r) => local.close(r));
  }
  // allowedHosts: ek ana bilgisayar adları; proxy modunda host kontrolü varsayılan kapalı
  const allowed = createRegistryServer({ resolved, token: null, allowedHosts: 'wiki.corp.local, Other.Corp' });
  const allowedPort = await listen(allowed);
  try {
    assert.equal((await request(allowedPort, 'GET', '/api/v1/health', { headers: { Host: 'wiki.corp.local' } })).status, 200);
    assert.equal((await request(allowedPort, 'GET', '/api/v1/health', { headers: { Host: 'other.corp:4180' } })).status, 200);
    assert.equal((await request(allowedPort, 'GET', '/api/v1/health', { headers: { Host: 'evil.example' } })).status, 403);
  } finally {
    await new Promise((r) => allowed.close(r));
  }
  const proxySrv = createRegistryServer({ resolved, trustedProxy: true, roles: ROLES });
  const proxyPort = await listen(proxySrv);
  try {
    assert.equal((await request(proxyPort, 'GET', '/api/v1/health', { headers: { Host: 'corp-wiki.example' } })).status, 200, 'proxy modunda host kontrolü kapalı');
  } finally {
    await new Promise((r) => proxySrv.close(r));
  }
  const enforced = createRegistryServer({ resolved, trustedProxy: true, roles: ROLES, hostCheck: true });
  const enforcedPort = await listen(enforced);
  try {
    assert.equal((await request(enforcedPort, 'GET', '/api/v1/health', { headers: { Host: 'corp-wiki.example' } })).status, 403);
  } finally {
    await new Promise((r) => enforced.close(r));
  }
  // cmdRegistryServe: --allowed-hosts doğrulaması ve --audit-actor yalnız proxy ile
  const { cmdRegistryServe: serve } = require('../wisehub.js');
  const errs = [];
  const run = (opts) => serve({ port: 0, resolved, serverFactory: () => new EventEmitter(), log: () => {}, err: (...a) => errs.push(a.join(' ')), ...opts });
  assert.equal(await run({ allowedHosts: 'bad host!' }), 1);
  assert.ok(errs[errs.length - 1].includes('--allowed-hosts'));
  assert.equal(await run({ auditActor: true }), 1);
  assert.ok(errs[errs.length - 1].includes('--audit-actor'));
  class FakeSrv extends EventEmitter {
    listen() { process.nextTick(() => this.emit('listening')); }
    address() { return { port: 4996 }; }
  }
  let seen = null;
  assert.equal(await serve({
    port: 0, resolved, trustedProxy: true, allowedHosts: 'a.corp,b.corp', auditActor: true,
    serverFactory: (o) => { seen = o; return new FakeSrv(); }, log: () => {}, err: () => {},
  }), 0);
  assert.deepEqual(seen.allowedHosts, ['a.corp', 'b.corp']);
  assert.equal(seen.auditActor, true);
  assert.equal(seen.hostCheck, false);
});
