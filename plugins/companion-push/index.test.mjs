import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CompanionGoalPushService, contribution, parseGoalPushRequest } from './index.mjs';
import { fixture, sdk } from './test-fixture.mjs';

test('strict additive public Typert contribution declares only three non-model methods', () => {
  const c = contribution();
  assert.deepEqual(c.model, { services: [], events: [], objects: [] });
  assert.deepEqual(c.invocations.map(d => d.id), ['goalPush/register', 'goalPush/unregister', 'goalPush/status']);
  for (const d of c.invocations) {
    assert.equal(d.service, 'companionGoalPush'); assert.equal(d.namespace, 'goalPush');
    assert.equal(d.parameters.length, 1); assert.equal(d.parameters[0].name, 'request');
    assert.equal(d.parameters[0].codec.mode, 'strict'); assert.equal(d.result.mode, 'strict'); assert.equal(d.cancellation.parameter, 'signal');
  }
  const source = readFileSync(new URL('./index.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\.rpc\.(?:intercept|handle)\s*\(|\.fetch\.register\s*\(/);
  assert.doesNotMatch(source, /\.registerTool\s*\(|process\.env|\.fallback\s*=/);
});

test('public service refuses no invocation, wrong method/service/namespace and fake peer before source dispatch', async () => {
  // DSH 0.3: no Connection operator to compare with; the invocation must carry a genuine live owner Peer of
  // this root (actual SDK Peer, dsh-client-connection/src/peer.ts), and the base case must reach the source.
  const [{ Context }, { Peer }] = await Promise.all([sdk('cordis'), sdk('dsh-client-connection')]);
  const root = new Context(), other = new Context();
  try {
    let calls = 0;
    const peer = new Peer(root, { principal: { kind: 'owner' } }), source = { dispatch: async () => { calls++; return { ok: true, value: 'own-dispatched' }; } };
    const base = { service: 'companionGoalPush', request: { namespace: 'goalPush', method: 'register' }, peer };
    const invoke = invocation => CompanionGoalPushService.prototype.invokePush.call({ ctx: { invocation, [Context.root]: root }, source }, 'register', {}, undefined);
    for (const invocation of [undefined, { ...base, service: 'goals' }, { ...base, request: { namespace: 'goals', method: 'register' } },
      { ...base, request: { namespace: 'goalPush', method: 'status' } }, { ...base, peer: {} }, { ...base, peer: { ...peer } },
      { ...base, peer: new Peer(root, { principal: { kind: 'share-viewer' } }) }, { ...base, peer: new Peer(other, { principal: { kind: 'owner' } }) }]) {
      await assert.rejects(invoke(invocation), error => error.code === 'goalPush/operator-required');
    }
    assert.equal(calls, 0);
    assert.equal(await invoke(base), 'own-dispatched'); assert.equal(calls, 1);
    await peer.dispose(); await assert.rejects(invoke(base), error => error.code === 'goalPush/operator-required'); assert.equal(calls, 1);
  } finally { await root.fiber.dispose(); await other.fiber.dispose(); }
});

test('strict declared codecs reject extra caller claims and private response fields', async () => {
  const f = fixture();
  try {
    const request = f.request(); assert.equal(parseGoalPushRequest('register', request), request);
    assert.throws(() => parseGoalPushRequest('register', { ...request, profile: 'companion' }));
    const c = contribution(), descriptor = c.invocations[0];
    assert.throws(() => descriptor.parameters[0].codec.create().parse({ ...request, role: 'operator' }));
    const result = await f.call('register', request); assert.equal(result.ok, true);
    assert.deepEqual(descriptor.result.create().parse(result.value), result.value);
    assert.throws(() => descriptor.result.create().parse({ ...result.value, token: request.token }));
    assert.throws(() => parseGoalPushRequest('status', { version: 1, deviceId: request.deviceId, authGeneration: 1, role: 'operator' }));
  } finally { f.close(); }
});
