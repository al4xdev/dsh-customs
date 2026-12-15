import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { startBridge } from './bridge.mjs';
import { discoverBridges, sideQueryBridge } from './bridge-client.mjs';
import { preflightResume } from './resume-preflight.mjs';
import { executeResume, waitForResumeWorkers } from './resume-client.mjs';
import { persistedSnapshot } from './provenance.mjs';
import { DSH_CLI_ANCHOR, DSH_HOME } from './host-paths.mjs';
const anchor = DSH_CLI_ANCHOR;
const require = createRequire(anchor);
const load = name => import(require.resolve(`@deepseek-ai/${name}`));
const ROOT_CONFIG = '# dsh profile root — an empty entry list. The tree is composed as patches:\n# each bundle in package.json\'s dsh.profile.bundles, then cordis.patch.yml, then any\n# --patch overlays. Edit cordis.patch.yml, not this file.\n[]\n';

// Boots a synthetic profile on the stock dsh-base 0.3 rows, the way a running dsh boots one: tool-web and
// the Agent Teams rows (`agent-team`, `tool-agent-team`, Team mode off per Session) stay mounted.
async function bootSyntheticProfile() {
  const oldHome = process.env.DSH_HOME;
  await fs.mkdir('.dumps/session-tests', { recursive: true });
  const home = await fs.mkdtemp(path.resolve('.dumps/session-tests/resume-'));
  const resumeRoot = await fs.mkdtemp('/tmp/dshr-');
  const dir = path.join(home, 'profiles', 'synthetic-resume');
  await fs.mkdir(dir, { recursive: true });
  const adapter = path.join(home, 'fixture-adapter.mjs');
  await fs.writeFile(adapter, `import {createRequire} from 'node:module';\nconst r=createRequire(${JSON.stringify(anchor)});\nconst {LlmAdapter}=await import(r.resolve('@deepseek-ai/dsh-llm'));\nclass Fixture extends LlmAdapter { async *stream(){yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:'COLD_RESUME_OK'};yield {type:'block-end',index:0,block:{type:'text',text:'COLD_RESUME_OK'}};yield {type:'finish',reason:{kind:'stop'}};} }\nexport const inject=['llm']; export function apply(ctx){ctx.effect(()=>ctx.llm.registerAdapter(['resume-fixture'],new Fixture()));}\n`);
  const real = process.env.SESSION_RESUME_REAL === '1';
  const provider = real ? 'openai-codex' : 'resume-fixture', model = real ? 'gpt-6-sol' : 'fixture';
  const providerRow = real ? { id: 'fixture-oauth', name: path.resolve('frontend/dsh-tui/lib/types/dsh-adapter/oauth/index.js'), config: { providers: ['openai-codex'], credentialsFile: path.join(DSH_HOME, 'dsh-auth/credentials.json') } } : { id: 'fixture-adapter', name: adapter };
  const patches = [{ id: 'hmr', disabled: true }, { id: 'plugin-manager', disabled: true }, { id: 'config-editor', disabled: true }, { id: 'session-title-llm', disabled: true }, { id: 'session-telemetry-otel', disabled: true }, { id: 'session-persistence-jsonl', config: { root: path.join(home, 'sessions'), compression: 'none' } }, { id: 'agent-default-model', config: { provider, model } }, { insert: [providerRow] }];
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'synthetic-resume', private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }));
  await fs.writeFile(path.join(dir, 'cordis.patch.yml'), JSON.stringify(patches));
  await fs.writeFile(path.join(dir, 'cordis.yml'), ROOT_CONFIG);
  process.env.DSH_HOME = home;
  const boot = await load('dsh-app-boot');
  const profile = boot.loadProfileDirectory('resume-test', dir, anchor);
  // DSH 0.3 ProfileContext lists --patch overlays as files (`overlayPaths`, dsh-app-boot/src/profile-context.ts).
  const origin = { name: 'synthetic-resume', dir, patchPath: path.join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: home, home, startedBundles: ['@deepseek-ai/dsh-base'], overlayPaths: [], telemetryDisabledEnv: undefined };
  const restore = () => { if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome; };
  try {
    const resolution = await boot.createRuntimeResolution({ installAnchor: anchor, profile, home });
    const app = await boot.boot('resume-test', path.join(dir, 'cordis.yml'), boot.readProfilePatches('resume-test', origin, profile), async ctx => { ctx.provide('profileContext', origin); await ctx.plugin(boot.PluginPackages, { resolution }); });
    return { app, home, resumeRoot, provider, model, real, restore };
  } catch (error) { restore(); throw error; }
}
async function createAnswered(fixture, id) {
  const { app, home, provider, model, real } = fixture;
  const handle = await app.agents.create({ sessionId: id, meta: { cwd: home }, agentOptions: { provider, model, ...(real ? { reasoningEffort: 'low' } : {}), maxTokens: 256 } });
  handle.agent.send({ id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Responda apenas COLD_INITIAL_OK. Não use ferramentas nem acesse arquivos.' }] }, 'next-turn', true);
  await handle.agent.whenIdle();
  await app.sessions.flush(handle.agent.session);
  return handle;
}

test('public profile cold resume preserves same log/cwd/model/policies with a real isolated worker', { timeout: 120000 }, async () => {
  const fixture = await bootSyntheticProfile();
  const { app, home, resumeRoot, provider, model, real } = fixture;
  let bridge, handle;
  const id = `synthetic-cold-${randomUUID()}`;
  try {
    handle = await createAnswered(fixture, id);
    bridge = await startBridge(app, { root: resumeRoot });
    // Stock rows the worker must reproduce: Team mounted but off, and web_fetch published only after
    // tool-web's agent/created readiness check, which the checkpoint (a published Agent) includes.
    const active = [...app.loader.entries()].filter(entry => !entry.disabled).map(entry => entry.options?.name);
    for (const name of ['@deepseek-ai/dsh-agent-team', '@deepseek-ai/dsh-tool-agent-team', '@deepseek-ai/dsh-tool-web']) assert.ok(active.includes(name), name);
    assert.equal(app.agentTeams.isEnabled(handle.agent), false);
    const { scopeOf } = await load('dsh-scope');
    assert.ok(app.tools.getAll(scopeOf(handle.agent.ctx)).some(tool => tool.name === 'web_fetch'));
    // ask/recap through the real bridge, LLM runtime and session APIs: the live
    // agent's own route answers, and its log does not grow.
    if (!real) {
      const before = handle.agent.session.snapshotEvents().length;
      const live = (await discoverBridges({ root: resumeRoot })).bridges[0];
      const asked = await sideQueryBridge(live, { kind: 'ask', sessionId: id, question: 'What did you answer?', requestId: randomUUID() });
      assert.equal(asked.ok, true, JSON.stringify(asked));
      assert.deepEqual([asked.answer.text, asked.answer.route.provider, asked.answer.route.model], ['COLD_RESUME_OK', provider, model]);
      const recap = await sideQueryBridge(live, { kind: 'recap', sessionId: id, requestId: randomUUID() });
      assert.equal(recap.ok, true, JSON.stringify(recap)); assert.equal(recap.answer.summary, 'COLD_RESUME_OK');
      assert.equal(handle.agent.session.snapshotEvents().length, before, 'side queries never append to the session log');
    }
    const capture = await bridge.captureProvenance(handle.agent);
    assert.equal(capture.ok, true, capture.reason);
    const remoteView = { sessionPersistence: app.sessionPersistence, agents: { get: () => undefined } };
    const heldPreparation = await preflightResume(remoteView, { sessionId: id, text: 'This approved synthetic worker must not take over a live writer.', root: resumeRoot });
    assert.equal(heldPreparation.ok, true, heldPreparation.reason);
    const held = await executeResume(heldPreparation, { requestId: randomUUID() });
    assert.equal(held.ok, false); assert.equal(held.effect, 'none'); assert.equal(held.error.code, 'writer_held');
    assert.equal((await waitForResumeWorkers())[0]?.code, 1);
    await assert.rejects(app.sessionPersistence.open(id, 'write'), /owned|owner/i);
    // A proven no-effect refusal does not burn the checkpoint: a NEW approved
    // attempt runs (and is refused by the native writer guard again), not deduplicated.
    const again = await executeResume(heldPreparation, { requestId: randomUUID() });
    assert.equal(again.error.code, 'writer_held'); assert.equal(again.effect, 'none');
    assert.equal((await waitForResumeWorkers())[0]?.code, 1);
    // A fresh checkpoint must really come from the still-owned original agent;
    // failed-none receipts are kept as history and never become takeover rights.
    assert.equal((await bridge.captureProvenance(handle.agent)).ok, true);
    await bridge.close(); bridge = undefined;
    await handle.dispose(); handle = undefined;
    const prepared = await preflightResume(app, { sessionId: id, text: 'Responda apenas COLD_RESUME_OK. Não use ferramentas nem acesse arquivos.', root: resumeRoot });
    assert.equal(prepared.ok, true, prepared.reason);
    const result = await executeResume(prepared, { requestId: randomUUID() });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.effect, 'admitted'); assert.equal(result.ack.sessionId, id);
    const done = await waitForResumeWorkers();
    assert.equal(done[0]?.code, 0, JSON.stringify(done));
    const snapshot = await persistedSnapshot(app, id);
    assert.equal(snapshot.header.cwd, home);
    assert.ok(snapshot.events.some(event => event.type === 'user/message' && JSON.stringify(event.data).includes('COLD_RESUME_OK')));
    assert.ok(snapshot.events.some(event => event.type === 'assistant/message' && JSON.stringify(event.data).includes('COLD_RESUME_OK')));
    assert.equal(snapshot.events.filter(event => event.type === 'goal/change' && event.data.operation === 'resume').length, 0);
    const duplicate = await executeResume(prepared, { requestId: randomUUID() });
    assert.equal(duplicate.ok, false); assert.equal(duplicate.error.code, 'resume_deduplicated');
  } finally {
    await bridge?.close(); await handle?.dispose(); await waitForResumeWorkers(); await app.fiber.dispose();
    fixture.restore();
  }
});

test('cold resume refuses a session while its Agent Teams mode is on and admits it once turned off', { timeout: 120000 }, async () => {
  const fixture = await bootSyntheticProfile();
  const { app, resumeRoot } = fixture;
  let bridge, handle;
  const id = `synthetic-team-${randomUUID()}`;
  try {
    handle = await createAnswered(fixture, id);
    // Turned on through the 0.3 Team API (the TUI/Web "Use Agent Teams" toggle) before the bridge
    // starts, so its own startup capture sees it too: no checkpoint is minted.
    await app.agentTeams.setEnabled(handle.agent, true);
    bridge = await startBridge(app, { root: resumeRoot });
    const refused = await bridge.captureProvenance(handle.agent);
    assert.equal(refused.ok, false); assert.match(refused.reason, /Agent Teams is on/);
    // Off again: the log keeps both selections, and the Session resumes with the Team rows mounted.
    await app.agentTeams.setEnabled(handle.agent, false);
    const capture = await bridge.captureProvenance(handle.agent);
    assert.equal(capture.ok, true, capture.reason);
    await bridge.close(); bridge = undefined;
    await handle.dispose(); handle = undefined;
    const prepared = await preflightResume(app, { sessionId: id, text: 'Responda apenas COLD_RESUME_OK. Não use ferramentas nem acesse arquivos.', root: resumeRoot });
    assert.equal(prepared.ok, true, prepared.reason);
    const result = await executeResume(prepared, { requestId: randomUUID() });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal((await waitForResumeWorkers())[0]?.code, 0);
    const snapshot = await persistedSnapshot(app, id);
    assert.deepEqual(snapshot.events.filter(event => event.type === 'team/mode').map(event => event.data.enabled), [true, false]);
    assert.ok(snapshot.events.some(event => event.type === 'assistant/message' && JSON.stringify(event.data).includes('COLD_RESUME_OK')));
  } finally {
    await bridge?.close(); await handle?.dispose(); await waitForResumeWorkers(); await app.fiber.dispose();
    fixture.restore();
  }
});
