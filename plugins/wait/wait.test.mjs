import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseWaitArgs,
  waitDuration,
  formatDuration,
  apply,
  normalizeWaitConfig,
  hasPendingNotices,
  DEFAULT_IDLE_MAX_SECONDS,
  name,
  inject,
  DEFAULT_WAIT_SECONDS,
  MIN_WAIT_SECONDS,
  MAX_WAIT_SECONDS,
} from './index.mjs';

test('metadata exports match dsh plugin conventions', () => {
  assert.equal(name, 'alex-wait');
  assert.deepEqual(inject, ['tools']);
});

test('formatDuration formats seconds, minutes, and hours cleanly', () => {
  assert.equal(formatDuration(5), '5s');
  assert.equal(formatDuration(120), '120s (~2m)');
  assert.equal(formatDuration(3600), '3600s (~1h)');
  assert.equal(formatDuration(7200), '7200s (~2h)');
});

test('parseWaitArgs defaults and valid numeric inputs', () => {
  assert.deepEqual(parseWaitArgs({}), { seconds: DEFAULT_WAIT_SECONDS, reason: '' });
  assert.deepEqual(parseWaitArgs({ seconds: 2.5 }), { seconds: 2.5, reason: '' });
  assert.deepEqual(parseWaitArgs({ seconds: 5, reason: '  test reason  ' }), { seconds: 5, reason: 'test reason' });
});

test('parseWaitArgs accepts alternative naming aliases and time units', () => {
  assert.deepEqual(parseWaitArgs({ duration: 3 }), { seconds: 3, reason: '' });
  assert.deepEqual(parseWaitArgs({ ms: 2500 }), { seconds: 2.5, reason: '' });
  assert.deepEqual(parseWaitArgs({ duration_ms: 1000 }), { seconds: 1, reason: '' });
  assert.deepEqual(parseWaitArgs({ minutes: 5 }), { seconds: 300, reason: '' });
  assert.deepEqual(parseWaitArgs({ hours: 2 }), { seconds: 7200, reason: '' });
});

test('parseWaitArgs bounds validation', () => {
  assert.throws(() => parseWaitArgs({ seconds: 0 }), /must be at least/);
  assert.throws(() => parseWaitArgs({ seconds: -1 }), /must be at least/);
  assert.throws(() => parseWaitArgs({ seconds: MIN_WAIT_SECONDS - 0.001 }), /must be at least/);
  assert.throws(() => parseWaitArgs({ seconds: MAX_WAIT_SECONDS + 1 }), /cannot exceed/);
  assert.throws(() => parseWaitArgs({ hours: 25 }), /cannot exceed/);
  assert.throws(() => parseWaitArgs({ seconds: 'invalid' }), /must be a finite positive number/);
  assert.throws(() => parseWaitArgs({ seconds: Infinity }), /must be a finite positive number/);
  assert.throws(() => parseWaitArgs({ seconds: 1, reason: 123 }), /reason must be a string/);
});

test('waitDuration resolves with formatted duration and optional reason', async () => {
  const start = Date.now();
  const resWithReason = await waitDuration(0.05, 'Testing pause', undefined);
  const elapsed = Date.now() - start;

  assert.ok(elapsed >= 40, `Elapsed should be at least ~40ms, got ${elapsed}ms`);
  assert.equal(resWithReason, 'Waited 0.05s (Testing pause).');

  const resWithoutReason = await waitDuration(0.02, '', undefined);
  assert.equal(resWithoutReason, 'Waited 0.02s.');
});

test('waitDuration rejects immediately when signal is pre-aborted', async () => {
  const controller = new AbortController();
  const abortReason = new Error('Already cancelled');
  controller.abort(abortReason);

  await assert.rejects(
    waitDuration(1, 'Cancelled', controller.signal),
    error => error === abortReason
  );
});

test('waitDuration aborts cleanly in-flight when signal fires', async () => {
  const controller = new AbortController();
  const abortReason = new Error('Interrupted in flight');

  const promise = waitDuration(2, 'Long wait', controller.signal);
  setTimeout(() => controller.abort(abortReason), 50);

  await assert.rejects(promise, error => error === abortReason);
});

test('a plain-object abort reason (dsh turn abort) becomes a readable Error', async () => {
  const controller = new AbortController();
  const promise = waitDuration(2, 'Long wait', controller.signal);
  setTimeout(() => controller.abort({ kind: 'user' }), 50);
  await assert.rejects(promise, error => error instanceof Error && /^Wait interrupted after \S+ \(user\)\.$/.test(error.message)
    && error.cause?.kind === 'user' && !error.message.includes('[object Object]'));

  const pre = new AbortController();
  pre.abort({ kind: 'user' });
  await assert.rejects(waitDuration(1, undefined, pre.signal), error => error.message === 'Wait interrupted (user).');
});

test('apply registers the wait tool in the context', async () => {
  let registeredTool = null;
  const ctx = {
    tools: {
      register(tool) {
        registeredTool = tool;
      },
    },
  };

  apply(ctx);
  assert.ok(registeredTool, 'Tool should be registered');
  assert.equal(registeredTool.name, 'wait');
  assert.ok(registeredTool.description.includes('ends the wait at once'));
  assert.ok(registeredTool.description.includes('background job that exits when it is done'));
  assert.ok(registeredTool.description.includes(`capped at ${DEFAULT_IDLE_MAX_SECONDS}s`));
  assert.ok(registeredTool.parameters.properties.seconds);
  assert.ok(registeredTool.parameters.properties.minutes);
  assert.ok(registeredTool.parameters.properties.hours);
  assert.equal(registeredTool.parameters.properties.until, undefined);
  assert.equal(registeredTool.parameters.properties.untilOffPeak, undefined);
  assert.ok(registeredTool.parameters.properties.reason);

  const exec = { signal: new AbortController().signal };
  const result = await registeredTool.execute({ seconds: 0.02, reason: 'test execute' }, exec);
  assert.equal(result, 'Waited 0.02s (test execute).');
});

// A host with the job, subagent and agent services, holding `jobs` and `children`
// (each child `{ id, status }`) for the agent `me`.
function hostWith({ jobs = [], children = [] } = {}) {
  const me = { id: 'me' };
  const services = {
    jobs: { list: owner => (owner === 'me' ? jobs : []) },
    subagents: { listChildren: async owner => (owner === 'me' ? children.map(({ id }) => ({ kind: 'child', id })) : []) },
    agents: { get: id => children.find(child => child.id === id) },
  };
  let tool;
  const ctx = { tools: { register(t) { tool = t; } }, on() {}, get: key => services[key] };
  return { ctx, me, services, tool: () => tool };
}

test('normalizeWaitConfig defaults the idle cap and validates overrides', () => {
  assert.deepEqual(normalizeWaitConfig(), { idleMaxSeconds: DEFAULT_IDLE_MAX_SECONDS });
  assert.deepEqual(normalizeWaitConfig({ idleMaxSeconds: 30, timeZone: 'America/Sao_Paulo' }), { idleMaxSeconds: 30 });
  assert.throws(() => normalizeWaitConfig({ idleMaxSeconds: 0 }), /idleMaxSeconds/);
  assert.throws(() => normalizeWaitConfig({ idleMaxSeconds: '60' }), /idleMaxSeconds/);
});

test('hasPendingNotices sees running jobs and running children, and admits when it cannot tell', async () => {
  const signal = new AbortController().signal;
  const idle = hostWith({ jobs: [{ status: 'exited' }], children: [{ id: 'c1', status: 'idle' }] });
  assert.equal(await hasPendingNotices(idle.ctx, idle.me, signal), false);
  const job = hostWith({ jobs: [{ status: 'running' }] });
  assert.equal(await hasPendingNotices(job.ctx, job.me, signal), true);
  const stopping = hostWith({ jobs: [{ status: 'stopping' }] });
  assert.equal(await hasPendingNotices(stopping.ctx, stopping.me, signal), true);
  const child = hostWith({ children: [{ id: 'c1', status: 'running' }] });
  assert.equal(await hasPendingNotices(child.ctx, child.me, signal), true);
  // No agent, no services, or a failing query: unknown, so the wait stays uncapped.
  assert.equal(await hasPendingNotices(idle.ctx, undefined, signal), undefined);
  assert.equal(await hasPendingNotices({ get: () => undefined }, idle.me, signal), undefined);
  const broken = hostWith();
  broken.services.subagents.listChildren = async () => { throw new Error('gone'); };
  assert.equal(await hasPendingNotices(broken.ctx, broken.me, signal), undefined);
});

test('a long wait with nothing running is capped and says how to wait instead', async () => {
  const host = hostWith({ jobs: [{ status: 'exited' }] });
  apply(host.ctx, { idleMaxSeconds: 0.05 });
  const started = Date.now();
  const text = await host.tool().execute({ minutes: 20, reason: 'Gradle build' }, { agent: host.me, signal: new AbortController().signal });
  assert.ok(Date.now() - started < 2000, 'capped, not 20 minutes');
  assert.match(text, /^Waited 0\.05s \(Gradle build\)\. Capped from 1200s \(~20m\): nothing you started is running/);
  assert.match(text, /background job/);
});

test('a running job or child keeps the long wait, and a wait under the cap is untouched', async () => {
  for (const state of [{ jobs: [{ status: 'running' }] }, { children: [{ id: 'c1', status: 'running' }] }]) {
    const host = hostWith(state);
    apply(host.ctx, { idleMaxSeconds: 0.01 });
    const controller = new AbortController();
    const pending = host.tool().execute({ seconds: 0.2 }, { agent: host.me, signal: controller.signal });
    assert.equal(await pending, 'Waited 0.2s.');
  }
  const host = hostWith();
  apply(host.ctx, { idleMaxSeconds: 0.5 });
  assert.equal(await host.tool().execute({ seconds: 0.05 }, { agent: host.me, signal: new AbortController().signal }), 'Waited 0.05s.');
});

test('a message queued for the waiting agent ends the wait at once; other agents and quiet sources do not', async () => {
  let tool, onInserted;
  apply({ tools: { register(t) { tool = t; } }, on(event, listener) { if (event === 'agent/inbox/inserted') onInserted = listener; } });
  const me = {}, other = {};
  const exec = { agent: me, signal: new AbortController().signal };
  const started = Date.now();
  const pending = tool.execute({ minutes: 30, reason: 'critic running' }, exec);
  setTimeout(() => {
    onInserted({ agent: other, message: { source: { kind: 'subagent-settled' } } });
    onInserted({ agent: me, message: { source: { kind: 'agent-instructions' } } });
    onInserted({ agent: me, message: { source: { kind: 'goal' } } });
  }, 20);
  setTimeout(() => onInserted({ agent: me, message: { source: { kind: 'subagent-settled' } } }), 60);
  const text = await pending;
  assert.ok(Date.now() - started < 5000, 'woken, not timed out');
  assert.match(text, /^Wait ended early after \S+: a subagent message arrived for you and follows \(critic running\)\.$/);
  // A later message finds no waiter left behind.
  assert.doesNotThrow(() => onInserted({ agent: me, message: { source: { kind: 'user' } } }));
});

test('without an agent (a direct call) the wait is a plain timer', async () => {
  let tool;
  apply({ tools: { register(t) { tool = t; } }, on() {} });
  assert.equal(await tool.execute({ seconds: 0.05 }, { signal: new AbortController().signal }), 'Waited 0.05s.');
});

