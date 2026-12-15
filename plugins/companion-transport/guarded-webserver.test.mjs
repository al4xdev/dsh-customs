import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import GuardedWebServer, { NativeWebServer } from './guarded-webserver.mjs';
import { PUBLIC_ORIGIN } from './origin-policy.mjs';
import { MAX_REQUEST_BYTES, MAX_UPLOAD_REQUEST_BYTES, UPLOAD_PATH } from './request-budget.mjs';
import { DSH_CLI_PACKAGE } from '../session/host-paths.mjs';

const sdk = createRequire(DSH_CLI_PACKAGE);
const load = name => import(pathToFileURL(sdk.resolve(name)).href);
// 0.3 moved token login out of Connection into its own plugin (guide
// v0.2.2-rc.2/connection-page-peer), and the Gateway now injects remoteAccess.
const [{ Context }, Connection, Token, { default: Gateway }, { default: Registry }, { default: RemoteAccess }] = await Promise.all([
  load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-client-connection'), load('@deepseek-ai/dsh-host-authentication-token'),
  load('@deepseek-ai/dsh-api-gateway'), load('@deepseek-ai/dsh-typert-registry'), load('@deepseek-ai/dsh-api-remote-access'),
]);
const authority = new URL(PUBLIC_ORIGIN).host;

function request(port, { method = 'GET', pathname = '/', headers = {}, body, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: pathname, agent: false, headers: { host: authority, ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }); req.destroy(); });
      res.on('error', () => reject(new Error('fixture-response-failure')));
    });
    req.setTimeout(3000, () => req.destroy(new Error('fixture-timeout')));
    req.on('error', () => reject(new Error('fixture-request-failure')));
    if (chunked) { req.write(body ?? 'fixture-only'); req.end(); } else req.end(body);
  });
}
function upgrade(port, headers = {}, path = '/api/remote.mux') {
  const key = Buffer.alloc(16, 7).toString('base64');
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, agent: false, headers: {
      host: authority, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': key, ...headers,
    } });
    req.setTimeout(3000, () => req.destroy(new Error('fixture-upgrade-timeout')));
    req.on('upgrade', (res, socket) => {
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      // Only negotiation is tested: no remote stream, session or model invocation.
      socket.destroy(); resolve({ status: res.statusCode, accepted: res.headers['sec-websocket-accept'] === accept });
    });
    req.on('response', res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }); req.destroy(); });
    });
    req.on('error', () => reject(new Error('fixture-upgrade-failure')));
    req.end();
  });
}
async function host(t) {
  const ctx = new Context();
  const records = new Map(); const counts = { root: 0, rpc: 0, exact: 0 };
  const profile = { name: 'companion' }; ctx.provide('profileContext', profile);
  // Token receives only this public RAM capability: its signing secret and its
  // login journal (dsh-host-authentication-token/src/browser-auth.ts
  // initializeSecret, login-store.ts). No credential-local, paths, profile
  // boot, DSH_HOME state or real credentials provider is mounted.
  ctx.provide('credentials', {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, update) {
      const next = await update(records.get(key));
      if (next !== undefined) records.set(key, next);
      return records.get(key);
    },
  });
  // Exercise the native image-headroom check without any storage/image operation.
  const imageLimits = Object.freeze({ maxMessageImageBytes: 200 * 1024 * 1024 });
  ctx.provide('attachments', { imageLimits });
  t.after(async () => { await ctx.fiber.dispose(); records.clear(); });
  await ctx.plugin(GuardedWebServer, { host: '127.0.0.1', port: 0 });
  // 0.3 rpc.handle registers on the reader's own webServer, so Connection
  // needs no extra dependency (dsh-client-connection/src/rpc-host.ts register).
  await ctx.plugin(Connection, { trustedHosts: [authority] });
  await ctx.plugin(Token, {});
  await ctx.plugin(Registry); await ctx.plugin(RemoteAccess); await ctx.plugin(Gateway);
  await ctx.inject(['connection', 'webServer'], routeCtx => {
    routeCtx.connection.rpc.handle('/fixture', async () => { counts.rpc++; return { ok: true, value: { fixture: true } }; });
    // 0.3 routes default to auth 'required'; this one stays public so only the
    // guard decides it (dsh-host-webserver/src/index.ts WebRoute.auth).
    routeCtx.effect(() => routeCtx.webServer.register({ kind: 'exact', path: '/exact', auth: 'anonymous', handler(req, res) { assert.equal(req.httpVersionMajor, 1); counts.exact++; res.end('fixture-exact'); } }));
    // The omitted auth keeps the native 'required' default: Token admits the
    // cookie before the fallback runs, as 0.2's authorizeIndex did inside it.
    routeCtx.effect(() => routeCtx.webServer.registerFallback((req, res, peer) => {
      assert.ok(peer, 'fallback runs only for an admitted Peer');
      counts.root++; res.end('fixture-index');
    }));
  });
  return { ctx, port: ctx.get('webServer').port, counts, profile, records, imageLimits };
}
// The SDK's own lookup of the launch-token URL: Token contributes it to
// `webserver/entry-url` (dsh-client-remote-connection/src/index.ts tokenLoginUrl).
function tokenUrl(fixture, origin) {
  const root = new URL(`${origin}/`); const entries = [];
  fixture.ctx.emit(fixture.ctx.get('webServer'), 'webserver/entry-url', root.href, entries);
  const entry = entries.find(candidate => {
    const url = new URL(candidate.url);
    return url.origin === root.origin && url.pathname === root.pathname
      && url.searchParams.getAll('token').length === 1 && Boolean(url.searchParams.get('token'));
  });
  assert.ok(entry, 'Token contributes one launch-token entry URL');
  return new URL(entry.url);
}
async function authenticate(fixture, host = authority) {
  const origin = host === authority ? PUBLIC_ORIGIN : `http://${host}`;
  const tokenized = tokenUrl(fixture, origin);
  const response = await request(fixture.port, { pathname: tokenized.pathname + tokenized.search, headers: { host } });
  assert.equal(response.status, 303, 'native bootstrap redirect');
  assert.equal(response.headers.location, './');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  const issued = response.headers['set-cookie']?.[0];
  assert.ok(typeof issued === 'string' && issued.startsWith('dsh-auth-'), 'native fixture cookie issued');
  assert.ok(issued.includes('HttpOnly') && issued.includes('SameSite=Strict'), 'native cookie attributes');
  return issued.split(';', 1)[0];
}
function envelope(size) {
  const base = { type: 'client-request', rpcId: 'fixture-rpc', method: 'echo', payload: { padding: '' } };
  if (size !== undefined) base.payload.padding = 'x'.repeat(size - Buffer.byteLength(JSON.stringify(base)));
  return JSON.stringify(base);
}
function rpc(fixture, cookie, overrides = {}) {
  const body = envelope();
  return request(fixture.port, { method: 'POST', pathname: '/fixture/echo', body,
    headers: { origin: PUBLIC_ORIGIN, ...(cookie ? { cookie } : {}), 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...overrides },
  });
}

test('provider inherits native config and rejects an available foreign profile before registration', async t => {
  assert.equal(GuardedWebServer.Config, NativeWebServer.Config);
  assert.ok(GuardedWebServer.prototype instanceof NativeWebServer);
  const ctx = new Context(); t.after(() => ctx.fiber.dispose()); ctx.provide('profileContext', { name: 'web' });
  assert.throws(() => new GuardedWebServer(ctx, { host: '127.0.0.1', port: 0 }), /companion-profile-required/);
  assert.equal(ctx.get('webServer'), undefined);
});

// 0.3 Connection admission also answers 403 "forbidden" for a foreign Host,
// a cross-site marker or a foreign Origin (dsh-client-connection/src/rpc-host.ts
// `webserver/authorize`, api-request-trust.ts). The guard's own code in the
// body proves the guard, not native admission, answered first.
async function refused(response, status, code) {
  const answer = await response;
  assert.equal(answer.status, status);
  assert.equal(answer.body, code);
  return answer;
}
// Upgrade refusals come from native `deny` (fixed 403, body "forbidden") on 0.3:
// the route selector is the only public step before upgrade admission, and it
// cannot choose a status, body or header (dsh-host-webserver/src/index.ts
// authorize/upgrade dispatch). Ordering is proved by cases native would admit.
async function upgradeDenied(response) {
  const answer = await response;
  assert.equal(answer.status, 403);
  assert.equal(answer.body, 'forbidden');
  return answer;
}

test('HTTP guards origin and host before native authentication or generic RPC ownership', async t => {
  const fixture = await host(t);
  assert.equal((await rpc(fixture)).status, 401);
  for (const [origin, code] of [[undefined, 'origin_required'], ['http://' + authority, 'invalid_origin'], [PUBLIC_ORIGIN + '/', 'invalid_origin'], ['null', 'invalid_origin'], ['https://foreign.invalid', 'invalid_origin']]) {
    const body = envelope(); const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) };
    if (origin !== undefined) headers.origin = origin;
    await refused(request(fixture.port, { method: 'POST', pathname: '/fixture/echo', body, headers }), 403, code);
  }
  await refused(rpc(fixture, null, { host: 'foreign.invalid' }), 403, 'invalid_host');
  await refused(rpc(fixture, null, { 'sec-fetch-site': 'cross-site' }), 403, 'invalid_origin');
  assert.equal(fixture.counts.rpc, 0);
});

test('unchanged native bootstrap and authority-bound RAM cookie admit only a fixed-length fixture RPC', async t => {
  const fixture = await host(t); const cookie = await authenticate(fixture);
  // Token keeps its signing secret and, since 0.3, a login journal: both RAM records.
  assert.deepEqual([...fixture.records.keys()].map(key => key.slice(0, key.indexOf('/'))).sort(), ['client-connection', 'host-authentication-token']);
  assert.equal((await rpc(fixture, cookie)).status, 200);
  assert.equal(fixture.counts.rpc, 1);
  // Native trust compares only the parsed Origin host and would admit this one.
  await refused(rpc(fixture, cookie, { origin: 'http://' + authority }), 403, 'invalid_origin');
  assert.equal(fixture.counts.rpc, 1);
  const local = `127.0.0.1:${fixture.port}`;
  assert.equal((await rpc(fixture, cookie, { host: local, origin: `http://${local}` })).status, 401, 'public cookie cannot authenticate a different authority');
});

test('public fallback is fenced before the native token exchange without reflecting token inputs', async t => {
  const fixture = await host(t);
  const tokenized = tokenUrl(fixture, PUBLIC_ORIGIN);
  const refusal = await refused(request(fixture.port, { pathname: tokenized.pathname + tokenized.search, headers: { host: 'foreign.invalid' } }), 403, 'invalid_host');
  assert.equal(refusal.headers['set-cookie'], undefined);
  assert.equal(fixture.records.size, 1, 'Token recorded no login: only its signing secret exists');
  assert.equal(fixture.counts.root, 0);
  await refused(request(fixture.port, { headers: { origin: 'http://' + authority } }), 403, 'invalid_origin');
  assert.equal(fixture.counts.root, 0);
});

test('proper native mux handshakes preserve 403 priority, native 401, and authenticated 101', async t => {
  const fixture = await host(t); const cookie = await authenticate(fixture);
  await upgradeDenied(upgrade(fixture.port));
  // Native trust admits an absent or host-equal Origin with a valid cookie: 403 here is the guard.
  await upgradeDenied(upgrade(fixture.port, { cookie }));
  // The route keeps its declared 'required' policy behind the guard.
  assert.equal((await upgrade(fixture.port, { origin: PUBLIC_ORIGIN })).status, 401);
  await upgradeDenied(upgrade(fixture.port, { origin: 'http://' + authority, cookie }));
  await upgradeDenied(upgrade(fixture.port, { origin: PUBLIC_ORIGIN, host: 'foreign.invalid', cookie }));
  await upgradeDenied(upgrade(fixture.port, { origin: PUBLIC_ORIGIN, 'sec-fetch-site': 'cross-site', cookie }));
  const admitted = await upgrade(fixture.port, { origin: PUBLIC_ORIGIN, cookie });
  assert.equal(admitted.status, 101); assert.equal(admitted.accepted, true);
});

test('upgrade guard runs before a declared selector and keeps its decision', async t => {
  const fixture = await host(t); const server = fixture.ctx.get('webServer');
  const seen = []; let handled = 0;
  const dispose = server.registerUpgrade({ path: '/fixture.upgrade', auth(request) { seen.push(request.transport); return 'deny'; }, handler(req, socket) { handled++; socket.destroy(); } });
  t.after(dispose);
  await upgradeDenied(upgrade(fixture.port, {}, '/fixture.upgrade'));
  assert.deepEqual(seen, [], 'a guard refusal never consults the route selector');
  await upgradeDenied(upgrade(fixture.port, { origin: PUBLIC_ORIGIN }, '/fixture.upgrade'));
  assert.deepEqual(seen, ['upgrade'], 'an admitted request is decided by the route selector');
  assert.equal(handled, 0);
});

test('HTTP1 wire budget rejects oversized declarations and chunked bodies before ownership without reducing native image limits', async t => {
  const fixture = await host(t); const cookie = await authenticate(fixture);
  assert.equal(fixture.ctx.get('attachments').imageLimits, fixture.imageLimits);
  await refused(request(fixture.port, { method: 'POST', pathname: '/fixture/echo', headers: { origin: PUBLIC_ORIGIN, cookie, 'content-length': MAX_REQUEST_BYTES + 1 } }), 413, 'request_too_large');
  await refused(request(fixture.port, { method: 'POST', pathname: '/fixture/echo', chunked: true, headers: { origin: PUBLIC_ORIGIN, cookie, 'transfer-encoding': 'chunked' }, body: 'fixture-only' }), 411, 'known_body_length_required');
  await refused(request(fixture.port, { method: 'POST', pathname: '/fixture/echo', chunked: true, headers: { cookie, 'transfer-encoding': 'chunked' }, body: 'fixture-only' }), 403, 'origin_required');
  assert.equal(fixture.counts.rpc, 0);
  const body = envelope(MAX_REQUEST_BYTES);
  assert.equal(Buffer.byteLength(body), MAX_REQUEST_BYTES);
  assert.equal((await request(fixture.port, { method: 'POST', pathname: '/fixture/echo', headers: { origin: PUBLIC_ORIGIN, cookie, 'content-type': 'application/json', 'content-length': MAX_REQUEST_BYTES }, body })).status, 200);
  assert.equal(fixture.counts.rpc, 1);
});

test('upload route passes a declared multi-MiB file to native ownership; unknown length stays 411', async t => {
  const fixture = await host(t); const cookie = await authenticate(fixture);
  const pathname = `${UPLOAD_PATH}?sessionId=fixture-session&name=fixture.bin`;
  const headers = { origin: PUBLIC_ORIGIN, cookie, 'content-type': 'application/octet-stream' };
  const body = Buffer.alloc(2 * 1024 * 1024 + 1, 7);
  // No upload service is mounted here: any native answer proves the wire guard admitted it.
  const admitted = await request(fixture.port, { method: 'POST', pathname, headers: { ...headers, 'content-length': body.length }, body });
  assert.ok(![411, 413].includes(admitted.status), `guard admitted the declared upload (${admitted.status})`);
  await refused(request(fixture.port, { method: 'POST', pathname, chunked: true, headers: { ...headers, 'transfer-encoding': 'chunked' }, body: 'fixture-only' }), 411, 'known_body_length_required');
  await refused(request(fixture.port, { method: 'POST', pathname, headers: { ...headers, 'content-length': MAX_UPLOAD_REQUEST_BYTES + 1 } }), 413, 'request_too_large');
  await refused(request(fixture.port, { method: 'POST', pathname: '/fixture/echo', headers: { ...headers, 'content-length': body.length } }), 413, 'request_too_large');
  assert.equal(fixture.counts.rpc, 0);
});

test('upgrade and fallback cannot bypass request framing limits', async t => {
  const fixture = await host(t); const cookie = await authenticate(fixture);
  // 0.2 answered 413/411 here. On 0.3 they are the native 403 (see upgradeDenied):
  // not 401 without a cookie, and not 101 with a valid one, so the budget still runs first.
  for (const framing of [{ 'content-length': MAX_REQUEST_BYTES + 1 }, { 'transfer-encoding': 'chunked' }]) {
    await upgradeDenied(upgrade(fixture.port, { origin: PUBLIC_ORIGIN, ...framing }));
    await upgradeDenied(upgrade(fixture.port, { origin: PUBLIC_ORIGIN, cookie, ...framing }));
  }
  await refused(request(fixture.port, { pathname: '/unclaimed', headers: { 'content-length': MAX_REQUEST_BYTES + 1 } }), 413, 'request_too_large');
  await refused(request(fixture.port, { pathname: '/unclaimed', headers: { cookie, 'content-length': MAX_REQUEST_BYTES + 1 } }), 413, 'request_too_large');
  assert.equal(fixture.counts.root, 0);
});

test('bound local port is evaluated lazily and native public route disposers retain ownership', async t => {
  const fixture = await host(t); const local = `127.0.0.1:${fixture.port}`;
  const cookie = await authenticate(fixture, local);
  assert.equal((await rpc(fixture, cookie, { host: local, origin: `http://${local}` })).status, 200);
  const server = fixture.ctx.get('webServer'); let delegated = 0;
  const dispose = server.register({ kind: 'exact', path: '/temporary', auth: 'anonymous', handler(req, res) { assert.equal(req.httpVersionMajor, 1); delegated++; res.end('fixture-only'); } });
  assert.equal((await request(fixture.port, { pathname: '/temporary' })).status, 200);
  await refused(request(fixture.port, { pathname: '/temporary', headers: { origin: 'https://foreign.invalid' } }), 403, 'invalid_origin');
  assert.equal(delegated, 1); dispose();
  // The fallback that now answers keeps the native 'required' default.
  assert.equal((await request(fixture.port, { pathname: '/temporary' })).status, 401);
  assert.equal(delegated, 1);
});

test('every named route and runtime profile change remain fenced', async t => {
  const fixture = await host(t);
  await refused(request(fixture.port, { pathname: '/exact', headers: { origin: 'https://foreign.invalid' } }), 403, 'invalid_origin');
  assert.equal(fixture.counts.exact, 0);
  assert.equal((await request(fixture.port, { pathname: '/exact' })).status, 200);
  assert.equal(fixture.counts.exact, 1);
  fixture.profile.name = 'web';
  await refused(request(fixture.port, { pathname: '/exact' }), 403, 'profile_mismatch');
  await upgradeDenied(upgrade(fixture.port, { origin: PUBLIC_ORIGIN }));
  assert.equal(fixture.counts.exact, 1);
});

test('HTTP refusals have fixed anti-sniff/referrer headers; neither refusal reflects startup inputs', async t => {
  const fixture = await host(t);
  const httpRefusal = await refused(request(fixture.port, { pathname: '/?token=synthetic-private-input', headers: { host: 'foreign.invalid' } }), 403, 'invalid_host');
  const wsRefusal = await upgradeDenied(upgrade(fixture.port, {}, '/api/remote.mux?token=synthetic-private-input'));
  for (const refusal of [httpRefusal, wsRefusal]) {
    assert.equal(refusal.headers['cache-control'], 'no-store');
    assert.equal(refusal.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(refusal.body.includes('synthetic-private-input'), false);
  }
  assert.equal(httpRefusal.headers['x-content-type-options'], 'nosniff');
  assert.equal(httpRefusal.headers['referrer-policy'], 'no-referrer');
  // 0.3 writes upgrade refusals itself; a selector cannot add headers to them.
  assert.equal(wsRefusal.headers['x-content-type-options'], undefined);
  assert.equal(wsRefusal.headers['referrer-policy'], undefined);
  assert.equal(fixture.counts.root, 0);
});
