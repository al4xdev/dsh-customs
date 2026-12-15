import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveHost } from '../../../plugins/common.mjs';

// Public package imports only: no Context, App boot, host socket, Agent, GoalService instance or model.
const goal = await import(resolveHost('@deepseek-ai/dsh-goal'));
const todo = await import(resolveHost('@deepseek-ai/dsh-tool-todo'));

test('PUBLIC rc2 goal fold has exactly ONE current goal; projection does not grant activation', () => {
  const definition = goal.goalProjectionDefinition;
  assert.equal(definition.key, 'goal');
  let state = definition.init();
  const snapshot = { id: 'fixture-goal', revision: 1, objective: 'Authored SDK fixture', phase: 'active', maxGoalRounds: 4 };
  state = definition.apply(state, { type: 'goal/change', seq: 0, time: 1, data: {
    kind: 'goal/change', version: 1, operation: 'create', goal: snapshot, roundsStarted: 0, createdAt: 1, updatedAt: 1,
  } });
  const view = definition.wire.view(state);
  assert.deepEqual(view, { goal: snapshot, roundsStarted: 0, createdAt: 1, updatedAt: 1 });
  assert.equal(Object.hasOwn(view, 'activation'), false);
  assert.equal(Array.isArray(view), false);
});
// DSH 0.3 projection registration returns a thenable handle the plugins await
// (guide v0.2.3-alpha.4/session-state-map); the double answers with the registered definition's own fold.
const registry = definitions => ({ register(definition) {
  definitions.push(definition);
  const handle = { stateOf: session => session.snapshotEvents().reduce(definition.apply, definition.init()) };
  return Object.assign(Promise.resolve(handle), handle);
} });
test('PUBLIC rc2 native TODO actual implementation clears standing list on turn/start, not turn/end', async () => {
  const definitions = [], tools = [];
  // 0.3 apply is async (it awaits its projection registration) and reads the optional reminder policy.
  await todo.apply({ sessionProjections: registry(definitions), tools: { register: value => tools.push(value) } }, { allowParallelInProgress: true, reminder: { enabled: false } });
  const projection = definitions.find(definition => definition.key === 'todos');
  assert.equal(projection.key, 'todos'); assert.equal(projection.stateVersion, 2);
  const list = [{ content: 'Authored fixture step', status: 'in_progress' }];
  let state = projection.apply(projection.init(), { type: 'todo/write', data: { todos: list } });
  assert.equal(state, list);
  assert.equal(projection.apply(state, { type: 'turn/end' }), list);
  assert.equal(projection.apply(state, { type: 'turn/start' }), null);
  assert.equal(tools.length, 1);
});
test('PUBLIC rc2 model goal tool cannot resume paused goal even with a direct human message in its fake driver cut', async () => {
  const toolGoal = await import(resolveHost('@deepseek-ai/dsh-tool-goal'));
  const tools = [];
  let mutations = 0;
  const agent = { id: 'fixture-agent', status: 'running', session: { header: {}, snapshotEvents: () => [
    { type: 'turn/start' }, { type: 'user/message', data: { source: { kind: 'user' } } },
  ] } };
  // 0.3 reads the open turn's direct-human input from its own `goalToolTurn` unit (dsh-tool-goal/src/projection.ts),
  // folded here by the real definition over the fake driver cut.
  await toolGoal.apply({ systemPrompt: { section() {}, getSectionOrder: () => 1 }, tools: { register: value => tools.push(value) },
    agents: { get: id => id === agent.id ? agent : undefined, list: () => [agent], currentInitiator: () => agent },
    sessionProjections: registry([]), goals: {
      get: () => ({ id: 'fixture-goal', revision: 2, phase: 'paused' }), resume: () => { mutations++; assert.fail('Model resume bypass forbidden'); },
    } }, { blockedAfterConsecutiveRounds: 3 });
  assert.deepEqual(tools.map(tool => tool.name), ['get_goal', 'create_goal', 'update_goal']);
  await assert.rejects(() => tools.find(tool => tool.name === 'update_goal').execute({ goal_id: 'fixture-goal', revision: 2, action: 'resume' }, { agent }),
    error => error.code === 'GOAL_TOOL_RESUME_PAUSED');
  assert.equal(mutations, 0);
});
test('proposal uses public Gateway contribution only; no second shared interceptor or model tool', async () => {
  const entry = await readFile(new URL('./index.mjs', import.meta.url), 'utf8');
  assert.match(entry, /extends TypertRemoteService/);
  assert.match(entry, /ctx\.typert\.register\(contribution\(\)\)/);
  assert.match(entry, /this\.ctx\.invocation/);
  assert.doesNotMatch(entry, /\.rpc\.(?:intercept|handle)\s*\(/);
  assert.doesNotMatch(entry, /\.tools\.register\s*\(|\.prompt\s*\(|\.followup\s*\(/);
});
