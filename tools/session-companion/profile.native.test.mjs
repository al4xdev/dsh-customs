import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { lstat, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { profileFiles, YAML } from './profile.mjs';
import { DSH_CLI_ANCHOR } from '../../plugins/session/host-paths.mjs';

const require = createRequire(DSH_CLI_ANCHOR);
const load = name => import(require.resolve(`@deepseek-ai/${name}`));

// Boots the generated Companion composition on the installed SDK, keeping the host rows the live
// profile mounts at the root (private link, catalog API). Only the OAuth row (TUI fork build),
// credential stores, account models and history readers are replaced; no model request is made.
test('installed SDK: companion host rows boot; private link and catalog answer for the owner', { timeout: 60000 }, async () => {
  await mkdir('.dumps/tasks', { recursive: true });
  const home = await mkdtemp(resolve('.dumps/tasks/companion-profile-native-'));
  const dir = join(home, 'profiles', 'companion');
  await mkdir(dir, { recursive: true });
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const files = profileFiles(process.cwd());
  const patch = YAML.parse(files['cordis.patch.yml']);
  patch.find(row => row.id === 'session-persistence-jsonl').config = { root: join(home, 'sessions'), compression: 'none' };
  const inserted = patch.find(row => row.insert);
  inserted.insert = inserted.insert.filter(row => row.id !== 'companion-oauth');
  inserted.insert.find(row => row.id === 'preset-companion').config.plugins.find(row => row.id === 'companion-session').config = { profile: 'companion', root: join(home, 'bridge'), ledgerPath: join(home, 'no-ledger') };
  for (const id of ['hmr', 'plugin-manager', 'config-editor', 'settings', 'session-telemetry-otel', 'desktop-product-telemetry', 'product-analytics', 'credentials', 'authorization', 'deepseek-account', 'llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'agent-instructions', 'skill-filesystem', 'client-hmr', 'open-in-app']) patch.push({ id, disabled: true });
  patch.push(
    { id: 'credentials', disabled: false, config: { path: join(home, 'own-transport-credentials.yaml'), dshHome: home, watch: false } },
    { id: 'storage-json', config: { root: join(home, 'storage') } },
    { id: 'spill-local', config: { root: join(home, 'spill') } },
    { id: 'attachment-local', config: { root: join(home, 'attachments') } },
    { id: 'webserver', config: { host: '127.0.0.1', port: 0, compression: 'gzip', compressionLevel: 1, compressionThresholdBytes: 1024 } },
    { id: 'web-runtime', config: { openBrowser: false, printUrl: false, surfaceContext: false } },
  );
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), name === 'cordis.patch.yml' ? YAML.stringify(patch) : content);
  const boot = await load('dsh-app-boot');
  const profile = boot.loadProfileDirectory('companion-profile-native', dir, DSH_CLI_ANCHOR);
  const origin = { name: 'companion', dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: DSH_CLI_ANCHOR, cwd: process.cwd(), home,
    startedBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'], overlayPaths: [] };
  let app;
  try {
    const resolution = await boot.createRuntimeResolution({ installAnchor: DSH_CLI_ANCHOR, profile, home });
    app = await boot.boot('companion-profile-native', join(dir, 'cordis.yml'), boot.readProfilePatches('companion-profile-native', origin, profile), async ctx => {
      ctx.provide('profileContext', origin);
      const { provideCmdline } = await load('dsh-cmdline');
      provideCmdline(ctx, { args: ['--no-open', '--port', '0'], exit: () => {} });
      await ctx.plugin(boot.PluginPackages, { resolution });
    });
    // The private link is written once startup settles; 0.3 takes the token URL from the token provider.
    const file = join(home, 'session-companion', 'connection.json');
    for (let tries = 0; tries < 100 && !(await lstat(file).catch(() => undefined)); tries++) await delay(20);
    assert.equal((await lstat(file)).mode & 0o777, 0o600);
    const link = JSON.parse(await readFile(file, 'utf8'));
    const local = new URL(link.local), remote = new URL(link.tailscale);
    assert.equal(local.origin, `http://127.0.0.1:${app.webServer.port}`); assert.equal(remote.origin, 'https://dsh.tail37b3d7.ts.net:8443');
    for (const url of [local, remote]) { assert.equal(url.pathname, '/'); assert.equal(url.searchParams.getAll('token').length, 1); }
    assert.equal(local.searchParams.get('token'), remote.searchParams.get('token'));
    // The live catalog row: Gateway calls speak for an owner Peer (browserPeer is Connection's in-process owner).
    const call = (method, request) => app.typertGateway.invoke({ namespace: method.split('/')[0], method: method.split('/')[1], args: { request },
      peer: app.connection.browserPeer, signal: new AbortController().signal });
    const receipt = await call('session/create', { agentPreset: 'companion' });
    const chats = await call('companion/listChats', {});
    assert.deepEqual(chats.chats.map(chat => chat.id), [receipt.sessionId]);
    assert.equal((await call('companion/catalogState', {})).profile, 'companion');
    const interaction = await call('companion/interactionHeads', { sessionIds: [receipt.sessionId] });
    assert.deepEqual(interaction.heads[0], { sessionId: receipt.sessionId, createdAt: chats.chats[0].createdAt, knowledge: 'current', asOfSeq: interaction.heads[0].asOfSeq, continuedCallIds: [] });
    // A Companion model turn passes the catalog row's agent/request policy and reaches only the fixture
    // adapter; a strata-local route is fenced by that policy before any request. In 0.3 the policy reads
    // preset revisions through dsh-scope (the registry no longer exports standingMountFor) and the root
    // through Context.root, either of which made it fail every turn or silently not install.
    const streamed = [];
    const { LlmAdapter, createUserMessage } = await load('dsh-llm');
    await app.plugin({ name: 'companion-profile-native-model', inject: ['llm'], apply: ctx => { ctx.effect(() => ctx.llm.registerAdapter(['deepseek-official', 'strata-local'], new class extends LlmAdapter {
      resolveModel(provider, model) { return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'], context: { contextWindow: 200000 },
        reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' } }); }
      async *stream(options) {
        streamed.push(options.provider);
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'fixture reply' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'fixture reply' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }())); } });
    const agent = app.agents.get(receipt.sessionId);
    const lastTurnEnd = () => agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason;
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'fixture' }], source: { kind: 'user' } }));
    await agent.whenIdle();
    assert.deepEqual(lastTurnEnd(), { kind: 'completed' }); assert.deepEqual(streamed, ['deepseek-official']);
    agent.model.select({ provider: 'strata-local', model: 'fixture-local', reasoningEffort: 'low' });
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'fixture local' }], source: { kind: 'user' } }));
    await agent.whenIdle();
    assert.equal(lastTurnEnd().kind, 'error'); assert.match(lastTurnEnd().error.message, /App model operation was refused/); assert.deepEqual(streamed, ['deepseek-official']);
    // 0.3 serves the model catalog from the `models` owner; the companion view reads it, never mutates it.
    const models = await call('companion/modelCatalog', {});
    assert.equal(models.profile, 'companion'); assert.equal(models.current.provider, 'deepseek-official');
  } finally {
    await app?.fiber.dispose();
    if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome;
  }
});
