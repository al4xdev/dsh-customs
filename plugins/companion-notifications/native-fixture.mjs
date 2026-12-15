import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DSH_CLI_ANCHOR } from '../session/host-paths.mjs';

export const anchor = DSH_CLI_ANCHOR;
const require = createRequire(anchor);
export const load = name => import(require.resolve(`@deepseek-ai/${name}`));
export async function fixture({ installed = true, driver = false, instructions = false } = {}) {
  await mkdir('.dumps/tasks', { recursive: true });
  const root = await mkdtemp(resolve('.dumps/tasks/task99-sdk-'));
  const profileDirectory = join(root, 'profile'); await mkdir(profileDirectory);
  const cwd = join(root, 'workspace'); await mkdir(cwd);
  if (instructions) await mkdir(join(cwd, '.git'));
  // DSH 0.3 agent-instructions dropped its `dshHome` row field and also reads the shared agents
  // root; both resolve from the process env once per mount (upgrade guide v0.2.1-alpha.1
  // instruction-home-override, dsh-agent-instructions/src/config.ts). Point both at empty fixture
  // directories for the fixture's lifetime so no real home instruction file is read.
  const homes = instructions ? { DSH_HOME: join(root, 'empty-home'), DSH_AGENTS_HOME: join(root, 'empty-agents-home') } : {};
  const savedEnv = Object.fromEntries(Object.keys(homes).map(key => [key, process.env[key]]));
  const restoreEnv = () => { for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } };
  for (const [key, directory] of Object.entries(homes)) { await mkdir(directory); process.env[key] = directory; }
  const config = join(root, 'cordis.yml'); await writeFile(config, '[]\n');
  // DSH 0.3 layout, in dsh-base/cordis.patch.yml order: the store left dsh-session, agents.create
  // builds Sessions through ctx.sessionData, and tools dispatch through a root registry instead of
  // ToolRuntime's `mode`. No persistence backend is mounted, so (as on 0.2) every Session stays in
  // memory: dsh-session-data-persisted/src/index.ts createData keeps the log when
  // ctx.sessionPersistence is absent. agent-loop rejects any `agents` key (dsh-agent-loop/src/index.ts Config).
  const rows = [
    ['llm', 'dsh-llm'], ['session', 'dsh-session-store'], ['agent', 'dsh-agent'],
    ['session-data-persisted', 'dsh-session-data-persisted'], ['session-projection', 'dsh-session-projection'],
    // 0.3 agent-instructions injects workingDirectory, which reads the session cwd through ctx.fs.
    ...(instructions ? [['fs-local', 'dsh-fs-local', { cwd }], ['working-directory', 'dsh-working-directory', { defaultDirectory: cwd }]] : []),
    ['agent-preset-registry', 'dsh-agent-preset-registry', { default: 'companion' }],
    ['goal', 'dsh-goal'], ['commands', 'dsh-commands'],
    ...(driver ? [['goal-round-driver', 'dsh-goal-round-driver']] : []),
    ['tools', 'dsh-tools'], ['tool-registry-native', 'dsh-tool-registry-native'],
    ['system-prompt', 'dsh-system-prompt'], ['agent-loop', 'dsh-agent-loop', { maxParallelToolCalls: 2 }],
  ].map(([id, name, config]) => ({ id, name: require.resolve(`@deepseek-ai/${name}`), ...(config ? { config } : {}) }));
  rows.push({ id: 'preset-companion', name: require.resolve('@deepseek-ai/dsh-agent-preset'), config: {
    id: 'companion', name: 'Companion', description: 'owned isolated native SDK fixture', order: 0,
    plugins: [
      { id: 'tool-goal', name: require.resolve('@deepseek-ai/dsh-tool-goal'), config: { blockedAfterConsecutiveRounds: 3 } },
      { id: 'command-goal', name: require.resolve('@deepseek-ai/dsh-command-goal') },
      ...(instructions ? [{ id: 'agent-instructions', name: require.resolve('@deepseek-ai/dsh-agent-instructions'), config: { maxBytes: 65536 } }] : []),
      ...(installed ? [{ id: 'companion-notifications', name: resolve('plugins/companion-notifications/index.mjs'), config: { profile: 'companion' } }] : []),
    ],
  } });
  rows.push({ id: 'preset-other', name: require.resolve('@deepseek-ai/dsh-agent-preset'), config: {
    id: 'other', name: 'Other', description: 'no mock installed', order: 1, plugins: [],
  } });
  let app;
  try {
    const boot = await load('dsh-app-boot');
    app = await boot.boot('task99-isolated', config, [{ insert: rows }], ctx => {
      ctx.provide('profileContext', { name: 'companion', dir: profileDirectory });
    }, pathToFileURL(anchor).href);
  } catch (error) { restoreEnv(); throw error; }
  let modelCalls = 0;
  const { LlmAdapter } = await load('dsh-llm');
  class NoModel extends LlmAdapter {
    async resolveModel(provider, id) { return { provider, id, name: id, inputModalities: ['text'] }; }
    stream() { modelCalls++; throw new Error('task99 model dispatch forbidden'); }
  }
  await app.plugin({ name: 'task99-no-model', inject: ['llm'], apply(ctx) { ctx.effect(() => ctx.llm.registerAdapter(['task99-no-model'], new NoModel())); } });
  const agentOptions = { provider: 'task99-no-model', model: 'never' };
  const setup = preset => async ctx => { await app.agentPresets.mount(ctx, preset); };
  const create = async (preset = 'companion', extra = {}) => {
    const { meta = {}, ...options } = extra;
    const handle = await app.agents.create({ sessionId: `task99-${randomUUID()}`, meta: { cwd, agentPreset: preset, ...meta },
      agentOptions, ...options, setup: setup(preset),
    });
    return handle;
  };
  // DSH 0.3 ordinary fork (upgrade guide v0.2.3-alpha.3 session-construction-data): the source's data
  // view forks the child data at an explicit boundary (isSeeded, inherited prefix and parentSource
  // come from dsh-session-data/src/data.ts buildForkCreation) and agents.createFromData publishes it.
  const fork = async (source, preset = 'companion') => {
    const { SessionId, SessionSeq } = await load('dsh-session');
    const data = await source.session.readonlyView().fork(SessionId(`task99-${randomUUID()}`), { at: SessionSeq(source.session.seq - 1), meta: { agentPreset: preset } });
    return app.agents.createFromData(data, { mode: 'create', agentOptions, setup: setup(preset) });
  };
  return { app, root, cwd, profileDirectory, create, fork, get modelCalls() { return modelCalls; },
    close: async () => { try { await app.fiber.dispose(); } finally { restoreEnv(); } } };
}
