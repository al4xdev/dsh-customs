import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveHost } from '../common.mjs';
import { createInteractionHeads } from './interaction-heads.mjs';
import { apply } from './index.mjs';
import { liveSession, mountGateway, mountJsonlSessions, ownerPeer } from './sdk-fixture.mjs';
const [{ Context }, llm, questions] = await Promise.all([
  import(resolveHost('@deepseek-ai/cordis')), import(resolveHost('@deepseek-ai/dsh-llm')), import(resolveHost('@deepseek-ai/dsh-user-questions')),
]);

// Real 0.3 Session stack and the real userQuestions projection, live Sessions only: no Agent, model or network.
async function host(t) {
  const scratch = resolve(import.meta.dirname, '../../.dumps/tasks');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(resolve(scratch, 'interaction-heads-sdk-'));
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  await mountGateway(ctx);
  await mountJsonlSessions(ctx, { root, compression: 'none' });
  await ctx.plugin(questions.default);
  ctx.provide('profileContext', { name: 'companion', dir: resolve(root, 'profile') });
  return { ctx, root };
}
// A timed ask_user_question call whose recorded result is the pending payload: the fold marks it `continued`.
function askPending(session, id) {
  const callId = llm.ToolCallId(id);
  session.append('request/header', { header: { tools: [{ name: 'ask_user_question', description: 'synthetic', parameters: {
    type: 'object', properties: { [questions.TIMED_WAIT_PARAMETER]: { type: 'number' }, questions: { type: 'array' } } } }] }, reason: { kind: 'initial' } });
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'q', question: 'synthetic private question' }] }) });
  session.append('tool/result', { turn: 1, step: 1, message: llm.createToolResultMessage({ callId,
    content: [{ type: 'text', text: JSON.stringify({ pending: true, callId }) }], isError: false }) }, { surfaceOp: 'append' });
}

test('installed SDK: live userQuestions state reports continued candidates; cold, foreign and absent ids stay unknown', async t => {
  const { ctx, root } = await host(t);
  // 0.3 removed the registry's cachedSnapshot; the heads read the live State Map through getProjections.
  assert.equal(ctx.sessionProjections.cachedSnapshot, undefined);
  let heads;
  await ctx.plugin({ name: 'synthetic-interaction-owner', inject: ['sessions', 'sessionProjections'], apply: scoped => { heads = createInteractionHeads(scoped); } });
  const owned = await liveSession(ctx, 'synthetic-asking', { createdAt: 7, cwd: root, agentPreset: 'companion' }); t.after(owned.leave);
  const foreign = await liveSession(ctx, 'synthetic-foreign', { createdAt: 8, cwd: root, agentPreset: 'standard' }); t.after(foreign.leave);
  askPending(owned.session, 'synthetic-call'); askPending(foreign.session, 'foreign-call');
  const output = heads.read({ sessionIds: ['synthetic-asking', 'synthetic-foreign', 'synthetic-absent'] });
  assert.deepEqual(output.heads[0], { sessionId: 'synthetic-asking', createdAt: 7, knowledge: 'current', asOfSeq: 2, continuedCallIds: ['synthetic-call'] });
  assert.deepEqual(output.heads[1], { sessionId: 'synthetic-foreign', createdAt: null, knowledge: 'unknown', asOfSeq: null, continuedCallIds: null });
  assert.equal(output.heads[2].knowledge, 'unknown');
  // Question bodies never reach this wire.
  assert.equal(JSON.stringify(output).includes('synthetic private question'), false);
  // A new event moves the cut with the live seq; nothing is cached or replayed from history.
  owned.session.append('user/message', llm.createUserMessage({ content: [{ type: 'text', text: 'synthetic' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
  assert.equal(heads.read({ sessionIds: ['synthetic-asking'] }).heads[0].asOfSeq, 3);
  heads.close();
  assert.throws(() => heads.read({ sessionIds: [] }), error => error.code === 'companion/metadata-unavailable');
});

test('installed SDK: the Gateway interactionHeads method reads the same live state for an owner Peer', async t => {
  const { ctx, root } = await host(t);
  await ctx.plugin({ name: 'synthetic-catalog-owner', inject: ['typert', 'sessionPersistence'], apply: scoped => apply(scoped) });
  const owned = await liveSession(ctx, 'synthetic-gateway', { createdAt: 9, cwd: root, agentPreset: 'companion' }); t.after(owned.leave);
  askPending(owned.session, 'gateway-call');
  const result = await ctx.typertGateway.invoke({ namespace: 'companion', method: 'interactionHeads', args: { request: { sessionIds: ['synthetic-gateway'] } },
    peer: ownerPeer(ctx), signal: new AbortController().signal });
  assert.deepEqual(result.heads[0].continuedCallIds, ['gateway-call']);
});
