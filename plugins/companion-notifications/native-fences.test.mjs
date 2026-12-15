import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, load } from './native-fixture.mjs';
import { MockSink } from './mock-sink.mjs';
import * as notifications from './index.mjs';
const ref = goal => ({ id: goal.id, revision: goal.revision });

test('actual SDK delegated Agent completion and seeded replay never notify the root Companion', async () => {
  const f = await fixture();
  try {
    const root = (await f.create()).agent;
    // DSH 0.3 removed create()'s parentAgent owner and AgentRegistry.roots() (upgrade guide v0.2.1-rc.3
    // subagent-runtime-ownership): the delegated child is a live listed Agent, fenced only by its header.
    const child = (await f.create('companion', { meta: { origin: 'subagent', parentSession: root.id, delegationDepth: 1 } })).agent;
    assert.equal(f.app.agents.roots, undefined);
    assert.ok(f.app.agents.list().includes(child));
    assert.equal(child.session.header.origin, 'subagent');
    const delegated = f.app.goals.create(child, { objective: 'owned delegated service fixture; not delegated tool authority' });
    f.app.goals.complete(child, ref(delegated));
    const sink = new MockSink(f.profileDirectory);
    assert.equal(sink.read().events.length, 0);
    let goal = f.app.goals.create(root, { objective: 'owned completed source for replay' });
    goal = f.app.goals.complete(root, ref(goal));
    assert.equal(sink.read().events.length, 1);
    const fork = (await f.fork(root)).agent;
    // A 0.3 ordinary fork is a listed Companion Agent with no parent or origin (upgrade guide
    // v0.2.1-rc.3 independent-session-forks): its seeded header (and the inherited end-seed marker
    // after the replayed completion) keeps it from notifying.
    assert.ok(f.app.agents.list().includes(fork));
    assert.equal(fork.session.header.isSeeded, true);
    assert.equal(fork.session.header.parentSession, undefined);
    assert.equal(fork.session.header.origin, undefined);
    assert.equal(fork.session.header.agentPreset, 'companion');
    assert.equal(f.app.agentPresets.composedPreset(fork.ctx), 'companion');
    assert.equal(f.app.goals.get(fork).id, goal.id);
    assert.equal(f.app.goals.get(fork).activation, 'disarmed');
    assert.equal(sink.read().events.length, 1, 'replay itself has no completion edge');
    const { agentEvents } = await load('dsh-agent');
    agentEvents(f.app, fork).emit('goal/changed', { agent: fork, change: { operation: 'complete', ref: ref(goal), goal: f.app.goals.get(fork) } });
    assert.equal(sink.read().events.length, 1);
    assert.equal(f.modelCalls, 0);
  } finally { await f.close(); }
});

test('non-Companion runtime rejects a companion string even with an actual SDK scope', async () => {
  const [{ Context }, { createScope }] = await Promise.all([load('cordis'), load('dsh-scope')]);
  const ctx = new Context();
  const f = await fixture({ installed: false });
  try {
    ctx.provide('profileContext', { name: 'dsh-tui', dir: f.profileDirectory });
    const owned = createScope(ctx, {});
    await assert.rejects(notifications.apply(owned.ctx, { profile: 'companion' }), /companion profile/);
    await assert.rejects(access(join(f.profileDirectory, 'companion-notifications')), { code: 'ENOENT' });
  } finally { await ctx.fiber.dispose(); await f.close(); }
});
