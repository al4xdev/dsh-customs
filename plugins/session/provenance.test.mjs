import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { hashValue, signPayload, verifyPayload, foldExecution, captureProvenance, readProvenance, atomicPrivate, executionProof, inboxPending, rootComposition } from './provenance.mjs';
import { prepareRoot } from './bridge-security.mjs';
import { assertSnapshot, preflightResume } from './resume-preflight.mjs';
import { consumeResumeGrant } from './resume-worker.mjs';
import { DSH_CLI_ANCHOR } from './host-paths.mjs';

test('canonical HMAC rejects altered destination, text, policy and checkpoint', () => {
  const key = Buffer.alloc(32, 7), payload = { sessionId: 'fixture', text: 'literal', execution: { approval: 'ask' } };
  const signed = signPayload(payload, key);
  assert.equal(verifyPayload(signed, key), true);
  for (const changed of [{ ...payload, text: 'changed' }, { ...payload, sessionId: 'other' }, { ...payload, execution: { approval: 'never' } }]) assert.equal(verifyPayload({ ...signed, payload: changed }, key), false);
  assert.equal(hashValue({ a: 1, b: 2 }), hashValue({ b: 2, a: 1 }));
});
test('durable last preset/model/policy wins without synthesizing a profile', () => {
  const events = [{ type: 'request/header', data: { header: { config: { provider: 'p', model: 'old', reasoningEffort: 'low' } } } }, { type: 'model/selection', data: { provider: 'p', model: 'new', reasoningEffort: 'high' } }, { type: 'agent-preset/selected', data: { agentPreset: 'selected' } }, { type: 'approval/policy', data: { policy: 'never' } }, { type: 'sandbox/mode', data: { mode: 'read-only' } }];
  assert.deepEqual(foldExecution({ agentPreset: 'initial' }, events), { preset: 'selected', model: { provider: 'p', model: 'new', reasoningEffort: 'high' }, sandbox: 'read-only', approval: 'never', team: false, openTurn: false });
  assert.equal(foldExecution({}, []).model, undefined);
});
test('durable Team mode folds like the agent-team projection and reads anything unclear as on', () => {
  const team = events => foldExecution({}, events).team;
  const mode = enabled => ({ type: 'team/mode', data: { enabled } }), task = { type: 'team/task', data: { version: 2, teamId: 'fixture', task: {} } };
  assert.equal(team([]), false);
  assert.equal(team([mode(true)]), true);
  assert.equal(team([mode(true), mode(false)]), false);
  // A historical task board without a saved selection is on; an explicit off before it stays off.
  assert.equal(team([task]), true);
  assert.equal(team([mode(false), task]), false);
  assert.equal(team([mode(false), task, mode(true)]), true);
  for (const data of [{}, { enabled: 'false' }, { enabled: 0 }, null]) assert.equal(team([{ type: 'team/mode', data }]), true, JSON.stringify(data));
});
test('missing metadata cannot mint provenance or acquire any writer', async () => {
  const agent = { id: 'old-session', status: 'idle' };
  const ctx = { agents: { get: () => agent, list: () => [agent] } };
  assert.equal((await captureProvenance(ctx, agent)).ok, false);
  let opens = 0;
  const result = await preflightResume({ ...ctx, agents: { get: () => undefined }, sessionPersistence: { open: () => { opens++; } } }, { sessionId: '../wrong', text: 'resume' });
  assert.equal(result.ok, false); assert.equal(opens, 0);
});
test('private provenance rejects changed HMAC and IDs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-provenance-'));
  const prepared = await prepareRoot(root);
  await mkdir(path.join(root, 'provenance'), { mode: 0o700 });
  const payload = { version: 1, kind: 'session-provenance', sessionId: 'fixture' };
  const file = path.join(root, 'provenance', 'fixture.json');
  await atomicPrivate(file, signPayload(payload, prepared.key));
  assert.deepEqual(await readProvenance(root, 'fixture'), payload);
  await atomicPrivate(file, { ...signPayload(payload, prepared.key), payload: { ...payload, sessionId: 'changed' } });
  await assert.rejects(readProvenance(root, 'fixture'), /signature|destination/);
  await assert.rejects(readProvenance(root, '../escape'), /Invalid/);
});
test('snapshot gate rejects any prefix or cwd drift', () => {
  const model = { provider: 'p', model: 'm' }, events = [{ type: 'request/header', data: { header: { config: model } } }];
  const snapshot = { header: { id: 'fixture', cwd: '/fixture' }, revision: 'r1', eventHash: hashValue(events), headerHash: 'h1', eventCount: 1, events };
  const checkpoint = { sessionId: 'fixture', cwd: '/fixture', log: { revision: 'r1', eventCount: 1, eventHash: snapshot.eventHash, headerHash: 'h1' }, execution: { preset: null, model, policies: { approval: 'ask', sandbox: 'read-only' } } };
  assert.doesNotThrow(() => assertSnapshot(checkpoint, snapshot));
  for (const changed of [{ ...snapshot, revision: 'r2' }, { ...snapshot, eventHash: 'changed' }, { ...snapshot, header: { ...snapshot.header, cwd: '/other' } }]) assert.throws(() => assertSnapshot(checkpoint, changed), /changed/);
});
test('snapshot gate refuses a log whose Team mode is on and admits it once turned off', () => {
  const model = { provider: 'p', model: 'm' };
  const gate = modes => {
    const events = [{ type: 'request/header', data: { header: { config: model } } }, ...modes.map(enabled => ({ type: 'team/mode', data: { enabled } }))];
    const snapshot = { header: { id: 'fixture', cwd: '/fixture' }, revision: 'r1', eventHash: hashValue(events), headerHash: 'h1', eventCount: events.length, events };
    const checkpoint = { sessionId: 'fixture', cwd: '/fixture', log: { revision: 'r1', eventCount: events.length, eventHash: snapshot.eventHash, headerHash: 'h1' }, execution: { preset: null, model, policies: { approval: 'ask', sandbox: 'read-only' } } };
    return () => assertSnapshot(checkpoint, snapshot);
  };
  assert.throws(gate([true]), /Agent Teams is on/);
  assert.doesNotThrow(gate([true, false]));
});
// The DSH 0.3 host states, read the way the SDK serves them: Session.readonlyView().getState(key).
const inboxState = ({ nextTurn = [], nextStep = [], pending = [], interrupted = [] } = {}) =>
  ({ queues: { 'next-turn': nextTurn, 'next-step': nextStep }, claim: { pending, interrupted } });
const sessionWith = states => ({ readonlyView: () => ({ getState: key => key in states ? { value: states[key], meta: { error: false } } : undefined }) });
test('inbox proof reads the 0.3 queues and claims and fails closed on any other shape', () => {
  assert.equal(inboxPending(sessionWith({ inbox: inboxState() })), false);
  for (const pending of [{ nextTurn: [{ id: 'q' }] }, { nextStep: [{ id: 'q' }] }, { pending: [{ id: 'claimed' }] }, { interrupted: [{ id: 'left' }] }]) {
    assert.equal(inboxPending(sessionWith({ inbox: inboxState(pending) })), true, JSON.stringify(pending));
  }
  // The 0.2 flat shape, a missing state, a stopped fold or a session without data never pass.
  for (const session of [sessionWith({ inbox: { 'next-turn': [], 'next-step': [] } }), sessionWith({}), {},
    { readonlyView: () => ({ getState: () => ({ value: inboxState(), meta: { error: true } }) }) }]) {
    assert.throws(() => inboxPending(session), /Inbox proof unavailable/);
  }
});
test('pending inbox, background jobs and absent goal proof fail before any catalog admission', async () => {
  const snapshot = { header: {}, events: [{ type: 'request/header', data: { header: { config: { provider: 'fixture', model: 'fixture' } } } }] };
  const agent = states => ({ id: 'fixture', session: sessionWith(states), ctx: { get: () => undefined } });
  await assert.rejects(executionProof({}, agent({ inbox: inboxState({ nextTurn: [{ id: 'queued' }] }) }), snapshot), /Pending inbox/);
  await assert.rejects(executionProof({}, agent({ inbox: inboxState({ interrupted: [{ id: 'claimed' }] }) }), snapshot), /Pending inbox/);
  const jobs = list => ({ get: key => key === 'jobs' ? { list: () => list } : undefined });
  await assert.rejects(executionProof(jobs([{ status: 'running' }]), agent({ inbox: inboxState() }), snapshot), /Pending background/);
  await assert.rejects(executionProof(jobs([]), agent({ inbox: inboxState() }), snapshot), /goal state unavailable/);
  await assert.rejects(executionProof(jobs([]), agent({ inbox: inboxState(), goal: { current: null, seenGoalIds: [], failure: 'corrupt' } }), snapshot), /goal state unavailable/);
});
test('Agent Teams is admitted only while both the durable log and the live Team owner say off', async () => {
  const route = { type: 'request/header', data: { header: { config: { provider: 'fixture', model: 'fixture' } } } };
  const snapshot = (...events) => ({ header: {}, events: [route, ...events] });
  // A queued inbox item is the next gate: reaching it proves the Team gate admitted the Session.
  const agent = teams => ({ id: 'fixture', session: sessionWith({ inbox: inboxState({ nextTurn: [{ id: 'queued' }] }) }), ctx: { get: key => key === 'agentTeams' ? teams : undefined } });
  const owner = enabled => ({ isEnabled: () => enabled });
  await assert.rejects(executionProof({}, agent(undefined), snapshot()), /Pending inbox/);
  await assert.rejects(executionProof({}, agent(owner(false)), snapshot({ type: 'team/mode', data: { enabled: true } }, { type: 'team/mode', data: { enabled: false } })), /Pending inbox/);
  // Turned on in the log, even with no Team owner mounted.
  await assert.rejects(executionProof({}, agent(undefined), snapshot({ type: 'team/mode', data: { enabled: true } })), /Agent Teams is on/);
  // Turned on in the live owner (its projection), or an owner that cannot answer.
  await assert.rejects(executionProof({}, agent(owner(true)), snapshot()), /Agent Teams is on/);
  await assert.rejects(executionProof({}, agent(owner(undefined)), snapshot()), /Agent Teams is on/);
  await assert.rejects(executionProof({}, agent({}), snapshot()), /Agent Teams is on/);
  await assert.rejects(executionProof({}, agent({ isEnabled: () => { throw new Error('mode unreadable'); } }), snapshot()), /mode unreadable/);
});
test('root composition proves the agent loop factory without the removed declarative agents', () => {
  const entry = (name, config = {}) => ({ id: name, disabled: false, options: { name, config }, fiber: { config } });
  const ctx = entries => ({ loader: { entries: () => entries }, profileContext: { dir: '/nonexistent', installAnchor: '/nonexistent/package.json' } });
  assert.throws(() => rootComposition(ctx([])), /Agent loop factory unavailable/);
  // 0.3 agent-loop rejects any `agents` key at load; a row that still carries one is never admitted.
  assert.throws(() => rootComposition(ctx([entry('@deepseek-ai/dsh-agent-loop', { agents: [] })])), /declares startup agents/);
  assert.throws(() => rootComposition(ctx([entry('@deepseek-ai/dsh-agent-loop')])), /cannot be fingerprinted/);
});
test('root composition admits the exact dsh-base Agent Teams modules and still refuses other autonomous rows', () => {
  const entry = (name, config = {}) => ({ id: name, disabled: false, options: { name, config }, fiber: { config } });
  const ctx = entries => ({ loader: { entries: () => entries }, profileContext: { dir: '/nonexistent', installAnchor: DSH_CLI_ANCHOR } });
  const base = [entry('@deepseek-ai/dsh-agent-loop'), entry('@deepseek-ai/dsh-agent-team', { maxTasks: 256 }), entry('@deepseek-ai/dsh-tool-agent-team')];
  const composed = rootComposition(ctx(base));
  assert.deepEqual(composed.rows.map(row => row.name), base.map(row => row.options.name));
  for (const name of ['@deepseek-ai/dsh-client-ui-agent-team', '/fixture/my-agent-team.mjs', '@deepseek-ai/dsh-schedule']) {
    assert.throws(() => rootComposition(ctx([...base, entry(name)])), /Interactive or autonomous composition not admitted/, name);
  }
});
test('expired or malformed resume grant never consumes a nonce', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-resume-grant-'));
  const prepared = await prepareRoot(root);
  await mkdir(path.join(root, 'resume-requests'), { mode: 0o700 });
  const requestPath = path.join(root, 'resume-requests', 'fixture.json');
  await writeFile(requestPath, JSON.stringify(signPayload({ version: 1, kind: 'session-resume-grant', operation: 'resume', requestId: 'fixture', plan: { root, sessionId: 'fixture' }, nonce: 'a'.repeat(48), issuedAt: 10, expiresAt: 20 }, prepared.key)), { mode: 0o600 });
  await assert.rejects(consumeResumeGrant(root, requestPath, { now: 21 }), /expired/);
});
