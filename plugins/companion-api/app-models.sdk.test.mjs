import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveHost } from '../common.mjs';
import { apply } from './index.mjs';
import { mountGateway, mountSessionStore, ownerPeer } from './sdk-fixture.mjs';
const [{ Context }, { Peer }] = await Promise.all([
  import(resolveHost('@deepseek-ai/cordis')), import(resolveHost('@deepseek-ai/dsh-client-connection')),
]);

// Real Cordis, Gateway and Session store; synthetic model/default/Agent providers. No model call or Session resume.
async function host(t) {
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  await mountGateway(ctx);
  await mountSessionStore(ctx);
  ctx.provide('profileContext', { name: 'companion', dir: '/synthetic/companion-profile' });
  ctx.provide('sessionPersistence', { list: async () => [], stat: async () => undefined });
  let selected = { provider: 'synthetic', model: 'model/a', reasoningEffort: 'low' };
  const calls = { save: 0, list: 0 };
  await ctx.plugin({ name: 'synthetic-app-model-providers', apply: provider => {
    provider.provide('modelController', { async catalog() {
      return { default: { ...selected }, routableProviders: ['synthetic'], failures: [], groups: [{ id: 'synthetic', name: 'Synthetic', models: [
        { id: 'model/a', name: 'A', reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' } },
        { id: 'model/b', name: 'B', reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' } }] }] };
    } });
    provider.provide('agentDefaultModel', { currentSelection: () => ({ ...selected }), async saveSelection(next) { calls.save++; selected = { ...next }; } });
    provider.provide('llm', { async resolveCallConfig(choice) { return { ...choice }; } });
    provider.provide('settings', { writable: true });
    provider.provide('configEditor', {});
    // 0.3 Connection has no `operator` Peer; this service is only an identity the owner pins.
    provider.provide('connection', {});
    provider.provide('sessionController', { resolveAgent() { assert.fail('No Session is resumed'); } });
    provider.provide('sessionQuery', { observeSession() { assert.fail('No Session is observed'); } });
    // 0.3 AgentRegistry has list() and no roots() (upgrade guide v0.2.1-rc.3/subagent-runtime-ownership).
    provider.provide('agents', { list() { calls.list++; return []; }, get: () => undefined });
  } });
  await ctx.plugin({ name: 'synthetic-app-model-owner', inject: ['typert', 'sessionPersistence'], apply: scoped => apply(scoped) });
  const invoke = (peer, request) => ctx.typertGateway.invoke({ namespace: 'companion', method: 'selectAppModel', args: { request }, peer, signal: new AbortController().signal });
  return { ctx, calls, invoke, current: () => ({ ...selected }) };
}
const choose = (model, expectedCurrent) => ({ provider: 'synthetic', model, reasoningEffort: 'low', expectedCurrent });

test('installed SDK: every live owner Peer may select the app model; logins are separate Peers', async t => {
  const f = await host(t);
  const first = ownerPeer(f.ctx), second = ownerPeer(f.ctx);
  const a = await f.invoke(first, choose('model/b', f.current()));
  assert.deepEqual(a.current, { provider: 'synthetic', model: 'model/b', reasoningEffort: 'low' });
  assert.deepEqual([a.applied, a.failed], [[], []]);
  // A second login is a different owner Peer, never a changed source.
  const b = await f.invoke(second, choose('model/a', f.current()));
  assert.equal(b.current.model, 'model/a');
  // Each selection saves the intent before and after its per-Session pass (app-models barrier).
  assert.equal(f.calls.save, 4); assert.equal(f.calls.list, 2);
});

test('installed SDK: a disposed or non-owner Peer cannot select, and does not poison later owners', async t => {
  const f = await host(t);
  const gone = ownerPeer(f.ctx); await gone.dispose();
  await assert.rejects(f.invoke(gone, choose('model/b', f.current())), error => error.code === 'gateway/peer-disposed');
  const reader = new Peer(f.ctx, { principal: { kind: 'synthetic-reader' } });
  await assert.rejects(f.invoke(reader, choose('model/b', f.current())));
  assert.equal(f.calls.save, 0);
  assert.equal((await f.invoke(ownerPeer(f.ctx), choose('model/b', f.current()))).current.model, 'model/b');
});
