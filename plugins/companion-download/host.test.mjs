import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { CompanionFileDownloads, PUBLIC_ORIGIN, approvalReason, ordinaryLiveAgent, presetRevisionOf, sensitivePath, verifyMountScope } from './host.mjs';
import DownloadRedactedWebServer from './webserver.mjs';
import { sdk } from './sdk.mjs';
import { DSH_HOME } from '../session/host-paths.mjs';

const [{ Context, Service }, { createScope }, Connection] = await Promise.all([sdk('cordis'), sdk('dsh-scope'), sdk('dsh-client-connection')]);
const authority = new URL(PUBLIC_ORIGIN).host;

test('sensitivePath denies credential stores, CLI tokens, keyrings, histories and key containers anywhere', () => {
  const home = '/home/someone';
  for (const path of [
    '/proc/self/environ', '/sys/kernel/x', '/dev/sda', `${home}/.ssh/id_ed25519`, `${home}/.gnupg/private-keys-v1.d/a.key`, `${home}/.dsh/session-companion/grant.key`,
    `${home}/.aws/credentials`, `${home}/.azure/msal_token_cache.json`, `${home}/.claude/.credentials.json`, `${home}/.claude/projects/x/y.jsonl`,
    `${home}/.netrc`, `${home}/_netrc`, `${home}/.git-credentials`, `${home}/.npmrc`, `${home}/.yarnrc.yml`, `${home}/.pypirc`, `${home}/.pgpass`, `${home}/.my.cnf`,
    `${home}/.config/gcloud/application_default_credentials.json`, `${home}/.config/gcloud/configurations/config_default`, `${home}/.config/gh/hosts.yml`,
    `${home}/.docker/config.json`, `${home}/.kube/config`, `${home}/.vault-token`, `${home}/.bash_history`, `${home}/.zsh_history`, `${home}/.python_history`,
    `${home}/.local/share/fish/fish_history`, `${home}/.config/fish/fish_variables`, `${home}/.local/share/keyrings/login.keyring`, `${home}/.password-store/x.gpg`,
    `${home}/.mozilla/firefox/p/logins.json`, `${home}/.config/google-chrome/Default/Login Data`, `${home}/.android/adbkey`,
    `${home}/backup/id_rsa`, `${home}/certs/client.p12`, `${home}/certs/CLIENT.PFX`, `${home}/vault.kdbx`, `${home}/release.jks`, `${home}/app.keystore`, `${home}/putty.ppk`,
    '/etc/shadow', '/etc/gshadow-', '/etc/ssl/private/site.key', '/etc/wireguard/wg0.conf', '/etc/ssh/ssh_host_ed25519_key', `${home}/.thunderbird/p/key4.db`,
    `${home}/.config/sops/age/keys.txt`, `${home}/.config/microsoft-edge/Default/Login Data`, `${home}/vpn/office.ovpn`, `${home}/snap/firefox/common/.mozilla/firefox/x/logins.json`,
    DSH_HOME, `${DSH_HOME}/session-companion/connection.json`,
    `${home}/server.pem`, `${home}/tls.key`, `${home}/project/.env`, `${home}/project/.env.local`, `${home}/project/secrets.yaml`, `${home}/project/my-service-account.json`, `${home}/Cookies`,
  ]) assert.equal(sensitivePath(path), true, path);
  for (const path of [`${home}/doc.txt`, `${home}/id_rsa.pub`, `${home}/notes/key-points.md`, `${home}/photo.jpg`, `${home}/.config/other/settings.json`,
    `${home}/.dockerignore`, `${home}/project/environment.md`, `${home}/history/notes.txt`, `${home}/backup.tar.gpg`, `${home}/project/shadow`, '/etc/ssh/ssh_host_ed25519_key.pub', `${DSH_HOME}-other/x`]) assert.equal(sensitivePath(path), false, path);
});

test('download approval escapes the path and binds it by size and digest', () => {
  const plain = approvalReason('/home/someone/relatório.pdf', 1234);
  assert.match(plain, /^file-share: /);
  assert.ok(plain.includes('File: /home/someone/relatório.pdf'));
  assert.ok(plain.includes(`Path: ${Buffer.byteLength('/home/someone/relatório.pdf')} bytes UTF-8, sha256 ${createHash('sha256').update('/home/someone/relatório.pdf').digest('hex')}`));
  assert.ok(plain.includes('Size: 1234 bytes')); assert.ok(!plain.includes('WARNING'));
  const spoofed = approvalReason('/home/someone/invoice\u202Efdp.exe', undefined);
  assert.ok(!spoofed.includes('\u202E')); assert.ok(spoofed.includes('invoice\\u202efdp.exe'));
  assert.match(spoofed, /WARNING: the path contains 1 invisible/); assert.ok(spoofed.includes('Size: unknown'));
});

test('a transient scope failure refuses only this snapshot; a different mount closes the host', async () => {
  let closed = 0, disposed = 0;
  const mount = { key: 'mount-a' };
  const lease = key => ({ key, async [Symbol.asyncDispose]() { disposed++; } });
  const base = { valid: () => {}, mount, closeHost: () => { closed++; } };
  await verifyMountScope({ ...base, presets: { acquireScope: async () => lease('mount-a') } });
  assert.equal(disposed, 1);
  await assert.rejects(verifyMountScope({ ...base, presets: { acquireScope: async () => { throw new Error('busy'); } } }), { code: 'companion-files/source-changed' });
  assert.equal(closed, 0, 'host stays available after a transient failure');
  await assert.rejects(verifyMountScope({ ...base, presets: { acquireScope: async () => lease('mount-b') } }), { code: 'companion-files/source-changed' });
  assert.equal(closed, 1); assert.equal(disposed, 2);
  await assert.rejects(verifyMountScope({ ...base, valid: () => { throw Object.assign(new Error('actor'), { code: 'companion-files/actor-required' }); }, presets: { acquireScope: async () => lease('mount-a') } }), { code: 'companion-files/actor-required' });
  assert.equal(disposed, 2, 'no scope acquired for a stale actor');
});

// 0.3 registries: AgentRegistry has get/list and no roots() (dsh-agent/src/index.ts);
// the preset registry exposes composedPreset/acquireScope and no standing mounts.
test('ordinary live Agents come from 0.3 list(); a 0.2 roots()-only registry fails closed', () => {
  const agent = { id: 's1', session: { header: { origin: undefined } } };
  const sub = { id: 's2', session: { header: { origin: 'subagent' } } };
  const live = new Map([[agent.id, agent], [sub.id, sub]]);
  const agents = { get: id => live.get(id), list: () => [...live.values()] };
  assert.equal(ordinaryLiveAgent(agents, agent), true);
  assert.equal(ordinaryLiveAgent(agents, sub), false, 'a subagent Session is never the actor');
  assert.equal(ordinaryLiveAgent({ get: agents.get, roots: () => [agent] }, agent), false);
  assert.equal(ordinaryLiveAgent(agents, { ...agent }), false, 'a stale Agent object is not the live entry');
});

test('preset revision is the parent of the Agent scope, read through 0.3 dsh-scope', async t => {
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  const revision = {}, other = {};
  const agentScope = createScope(ctx, {}, { parent: revision });
  const presets = { composedPreset: c => presetRevisionOf(c, undefined)?.key === revision ? 'companion' : undefined };
  assert.deepEqual(presetRevisionOf(agentScope.ctx, presets), { key: revision, presetId: 'companion' });
  assert.equal(presetRevisionOf(createScope(ctx, {}, { parent: other }).ctx, presets).presetId, undefined);
  assert.equal(presetRevisionOf(ctx, presets), undefined, 'an unscoped context joined no revision');
});

function fixtureService(name, members) {
  return class extends Service { constructor(ctx) { super(ctx, name); Object.assign(this, members); } };
}
function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, agent: false, headers: { host: authority, ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end();
  });
}
/**
 * Real 0.3 Cordis, dsh-scope, Connection and the Companion carrier; RAM fakes
 * only for the services whose behavior the host consumes (registries, approval,
 * working directory, filesystem). No profile boot, model, tool runtime or disk.
 */
async function host(t, { agentShape = 'list', origin, directory = '/fixture/moved' } = {}) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  ctx.provide('profileContext', { name: 'companion', dir: '/fixture/companion-profile' });
  const ready = []; ctx.provide('appReady', { onReady(listener) { ready.push(listener); return () => {}; } });
  await ctx.plugin(DownloadRedactedWebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(Connection, { trustedHosts: [authority] });
  const revision = {}, live = new Map(), asked = [], files = new Map();
  const state = { directory, outcome: 'allowed-once', onApproval: () => {}, current: revision };
  const agents = agentShape === 'list'
    ? { get: id => live.get(id), list: () => [...live.values()] }
    : { get: id => live.get(id), roots: () => [...live.values()] };
  await ctx.plugin(fixtureService('agents', agents));
  await ctx.plugin(fixtureService('agentPresets', {
    composedPreset: agentCtx => presetRevisionOf(agentCtx, undefined)?.key === revision ? 'companion' : undefined,
    async acquireScope(id) { assert.equal(id, 'companion'); return { key: state.current, async [Symbol.asyncDispose]() {} }; },
  }));
  await ctx.plugin(fixtureService('approval', { async request(request) { asked.push(request); state.onApproval(); return state.outcome; } }));
  await ctx.plugin(fixtureService('tools', {}));
  // Only the 0.3 directory owner knows where relative paths resolve (dsh-working-directory).
  await ctx.plugin(fixtureService('workingDirectory', { get: () => state.directory, async ensure() { return state.directory; } }));
  const version = 'v1';
  await ctx.plugin(fixtureService('fs', {
    async lstat(path, { cwd }) { return files.has(posix.resolve(cwd, path)) ? { type: 'file' } : undefined; },
    async resolve(path, { cwd }) { return { path: posix.resolve(cwd, path) }; },
    processPath: target => target.path,
    async stat(target) { const bytes = files.get(target.path); return bytes && { type: 'file', size: bytes.length, version }; },
    async readBytes(target) { return Uint8Array.from(files.get(target.path)); },
  }));
  await ctx.plugin(CompanionFileDownloads, { enabled: true, origin: PUBLIC_ORIGIN });
  for (const listener of ready) listener();
  const agentScope = createScope(ctx, {}, { parent: revision });
  const header = { id: 'fixture-session', createdAt: 1, cwd: '/fixture/original', isSeeded: false, agentPreset: 'companion', ...(origin ? { origin } : {}) };
  const agent = { id: header.id, ctx: agentScope.ctx, session: { id: header.id, header } };
  live.set(agent.id, agent);
  // download_file is a preset row: it runs in the revision's own scope.
  const toolCtx = createScope(ctx, revision).ctx;
  const prepare = path => ctx.get('companionFileDownloads').prepare(toolCtx, { agent, signal: new AbortController().signal, callId: 'fixture-call' }, path);
  return { ctx, agent, asked, files, state, prepare, port: ctx.get('webServer').port };
}

test('a 0.3 Companion actor gets a one-shot link resolved from the current Session directory', async t => {
  const f = await host(t);
  f.files.set('/fixture/moved/report.txt', Buffer.from('fixture-bytes'));
  f.files.set('/fixture/original/report.txt', Buffer.from('wrong-file'));
  const link = await f.prepare('report.txt');
  assert.equal(link.displayName, 'report.txt'); assert.equal(link.bytes, 13);
  assert.equal(f.asked.length, 1);
  assert.ok(f.asked[0].reason.includes('File: /fixture/moved/report.txt'), 'header.cwd is the original project, not where relative paths resolve');
  // Bearer link through the guarded carrier and native admission, without a login.
  const refused = await get(f.port, new URL(link.url).pathname, { origin: 'https://foreign.invalid' });
  assert.equal(refused.status, 403); assert.equal(refused.body.toString(), 'invalid_origin', 'the carrier guard answers first');
  const got = await get(f.port, new URL(link.url).pathname);
  assert.equal(got.status, 200); assert.equal(got.body.toString(), 'fixture-bytes');
});

test('a 0.2 roots()-only registry, a subagent or a moved directory never gets a link', async t => {
  await assert.rejects((await host(t, { agentShape: 'roots' })).prepare('report.txt'), { code: 'companion-files/actor-required' });
  await assert.rejects((await host(t, { origin: 'subagent' })).prepare('report.txt'), { code: 'companion-files/actor-required' });
  const moved = await host(t);
  moved.files.set('/fixture/moved/report.txt', Buffer.from('fixture-bytes'));
  moved.state.onApproval = () => { moved.state.directory = '/fixture/elsewhere'; };
  await assert.rejects(moved.prepare('report.txt'), { code: 'companion-files/actor-required' });
  assert.equal(moved.asked.length, 1, 'the move during approval refused before any read');
});

test('a newer Companion revision closes the host', async t => {
  const f = await host(t);
  f.files.set('/fixture/moved/report.txt', Buffer.from('fixture-bytes'));
  f.state.current = {};
  await assert.rejects(f.prepare('report.txt'), { code: 'companion-files/source-changed' });
  assert.equal(f.asked.length, 0);
  await assert.rejects(f.prepare('report.txt'), { code: 'companion-files/source-changed' });
});
