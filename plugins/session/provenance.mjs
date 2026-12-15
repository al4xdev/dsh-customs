import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prepareRoot, readKey, privateStat, validId } from './bridge-security.mjs';

export const EXCLUDED_RUNNERS = new Set(['@deepseek-ai/dsh-headless', '@deepseek-ai/dsh-headless/startup']);
// DSH 0.3 dsh-base mounts Agent Teams (rows `agent-team`, `tool-agent-team`). Team mode is chosen per
// root Session and starts off; while it is off the rows add no tool or guidance. Owner decision
// (2026-12-15): these exact modules are admitted, and executionProof refuses a Session whose Team
// mode is on. Any other module whose name matches the autonomous pattern is still refused.
export const AGENT_TEAM_MODULES = new Set(['@deepseek-ai/dsh-agent-team', '@deepseek-ai/dsh-tool-agent-team']);
const MAX_LOG_EVENTS = 20_000;
export function canonical(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
export const hashValue = value => createHash('sha256').update(canonical(value)).digest('hex');
export function signPayload(payload, key) { return { payload, mac: createHmac('sha256', key).update(canonical(payload)).digest('hex') }; }
export function verifyPayload(signed, key) {
  if (!signed?.payload || !/^[a-f0-9]{64}$/.test(signed.mac ?? '')) return false;
  return timingSafeEqual(Buffer.from(signed.mac, 'hex'), Buffer.from(signPayload(signed.payload, key).mac, 'hex'));
}
export async function atomicPrivate(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(tmp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
  finally { await handle.close(); }
  await fs.rename(tmp, file);
}
export async function privateDirectory(root, child) {
  const dir = path.join(root, child);
  await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await privateStat(dir, 'dir', 0o700);
  return dir;
}
export async function readPrivateJson(file) {
  await privateStat(file, 'file', 0o600);
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (stat.size > 1024 * 1024 || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600) throw new Error('Unsafe private document');
    return JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}
export async function runtimeModules(installAnchor) {
  const require = createRequire(installAnchor);
  return { boot: await import(require.resolve('@deepseek-ai/dsh-app-boot')), scope: await import(require.resolve('@deepseek-ai/dsh-scope')), agents: await import(require.resolve('@deepseek-ai/dsh-agent')), bundles: await import(require.resolve('@deepseek-ai/dsh-official-bundles')) };
}
export async function profileFingerprint(origin) {
  if (!origin || !validId(origin.name) || origin.name === 'companion' || !['dir', 'patchPath', 'installAnchor', 'home'].every(key => typeof origin[key] === 'string' && path.isAbsolute(origin[key]))) throw new Error('Original profile context unavailable');
  // DSH 0.3 ProfileContext lists command-line overlays as files (`overlayPaths`), no longer parsed `overlays`.
  if (!Array.isArray(origin.overlayPaths) || origin.overlayPaths.length !== 0 || !Array.isArray(origin.startedBundles)) throw new Error('Original overlay and bundle metadata are not admitted or proven');
  const { boot, bundles } = await runtimeModules(origin.installAnchor);
  const dir = await fs.realpath(origin.dir), installAnchor = await fs.realpath(origin.installAnchor), home = await fs.realpath(origin.home);
  if (dir !== path.join(home, 'profiles', origin.name) || path.resolve(origin.patchPath) !== path.join(origin.dir, 'cordis.patch.yml')) throw new Error('Profile root identity changed');
  // A fingerprint only reads. 0.3 loadProfileDirectory first drops retired bundles and rewrites the
  // profile's package.json when it lists one (dsh-app-boot profile.ts dropRetiredBundles); refuse
  // such a profile here instead. A running profile already had them dropped at its own boot.
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
  const listed = manifest?.dsh?.profile?.bundles ?? [];
  if (!Array.isArray(listed) || listed.some(bundle => bundles.RETIRED_BUNDLES.has(bundle))) throw new Error('Profile lists a retired bundle; start it once so DSH normalizes its manifest');
  const profile = boot.loadProfileDirectory('session-resume', dir, installAnchor);
  if (profile.skippedBundles.length || profile.layers.some(layer => /tui|web|acp|sdk|schedule|team/i.test(layer.packageName))) throw new Error('Only proven noninteractive headless composition is admitted');
  if (canonical(profile.layers.map(layer => layer.packageName)) !== canonical(origin.startedBundles)) throw new Error('Profile bundle order changed');
  const files = [installAnchor, path.join(dir, 'package.json'), path.join(dir, 'cordis.yml'), path.join(dir, 'cordis.patch.yml'), path.join(home, 'cordis.patch.yml'), path.join(home, 'profile-compatibility.json')];
  for (const layer of profile.layers) files.push(path.join(layer.packageDir, 'package.json'), ...layer.patchPaths);
  const hashes = [];
  for (const file of [...new Set(files)]) {
    try { hashes.push({ path: file, realpath: await fs.realpath(file), hash: createHash('sha256').update(await fs.readFile(file)).digest('hex') }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; hashes.push({ path: file, absent: true }); }
  }
  const current = { name: origin.name, dir, patchPath: path.join(dir, 'cordis.patch.yml'), installAnchor, home, cwd: origin.cwd, startedBundles: profile.layers.map(layer => layer.packageName), overlayPaths: [], telemetryDisabledEnv: origin.telemetryDisabledEnv ? '1' : undefined };
  return { origin: current, files: hashes, fingerprint: hashValue({ current, hashes }) };
}
export function rootComposition(ctx) {
  if (!ctx.loader?.entries) throw new Error('Public Loader composition unavailable');
  const entries = [...ctx.loader.entries()];
  const active = entries.filter(entry => !entry.disabled && !entry.options?.group && entry.options?.name !== 'cordis:include');
  if (active.some(entry => /tui|web-app|api-session|schedule|sdk|acp|agent-team/.test(entry.options.name ?? '') && !String(entry.options.name).endsWith('/dsh-adapter/oauth/index.js') && !AGENT_TEAM_MODULES.has(entry.options.name))) throw new Error('Interactive or autonomous composition not admitted');
  const loop = active.find(entry => entry.options.name === '@deepseek-ai/dsh-agent-loop');
  // The factory must exist. Since DSH 0.3 agent-loop has no declarative agents: its Config
  // rejects any `agents` key, even an empty list (dsh-agent-loop index.ts, `agents: z.never()`),
  // so a loaded loop starts no Agent by itself.
  if (!loop || loop.fiber?.config?.agents !== undefined) throw new Error('Agent loop factory unavailable or declares startup agents');
  const resolveModule = specifier => {
    if (specifier.startsWith('file:')) return fileURLToPath(specifier);
    if (path.isAbsolute(specifier)) return specifier;
    for (const anchor of [path.join(ctx.profileContext.dir, 'package.json'), ctx.profileContext.installAnchor]) {
      try { return createRequire(anchor).resolve(specifier); } catch {}
    }
    throw new Error('Current plugin module cannot be fingerprinted');
  };
  const rows = active.filter(entry => !EXCLUDED_RUNNERS.has(entry.options.name) && entry.options.name !== import.meta.url && !String(entry.options.name).endsWith('/resume-worker.mjs'))
    .map(entry => {
      const modulePath = realpathSync(resolveModule(entry.options.name));
      return { id: entry.id, name: entry.options.name, configHash: hashValue(entry.options.config), modulePath, moduleHash: createHash('sha256').update(readFileSync(modulePath)).digest('hex'), isolate: entry.options.isolate, intercept: entry.options.intercept };
    });
  return { rows, hash: hashValue(rows), excluded: active.filter(entry => EXCLUDED_RUNNERS.has(entry.options.name)).map(entry => ({ id: entry.id, name: entry.options.name })) };
}
export async function persistedSnapshot(ctx, sessionId, signal) {
  signal?.throwIfAborted();
  const before = await ctx.sessionPersistence.stat(sessionId, { signal });
  if (!before) throw new Error('Session not found');
  const handle = await ctx.sessionPersistence.open(sessionId, 'read', { signal });
  const read = { events: [] };
  let bytes = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const page = await handle.read(read.events.length, 128, { signal });
      for (const event of page.events) {
        bytes += Buffer.byteLength(JSON.stringify(event));
        if (bytes > 8 * 1024 * 1024 || read.events.length >= MAX_LOG_EVENTS) throw new Error('Session exceeds provenance read budget');
        read.events.push(event);
      }
      if (page.events.length < 128) break;
    }
  } finally { await handle.close(); }
  const after = await ctx.sessionPersistence.stat(sessionId, { signal });
  if (before.revision !== after?.revision) throw new Error('Session changed during provenance read');
  return { header: before.header, revision: before.revision, events: read.events, eventCount: read.events.length, eventHash: hashValue(read.events), headerHash: hashValue(before.header) };
}
export function foldExecution(header, events) {
  let preset = header.agentPreset ?? null, model, sandbox, approval, team;
  let openTurn = false;
  for (const event of events) {
    const data = event.data ?? {};
    if (event.type === 'agent-preset/selected') preset = data.agentPreset;
    if (event.type === 'request/header') {
      const config = data.config ?? data.header?.config;
      if (config?.provider && config?.model) model = { provider: config.provider, model: config.model, ...(config.reasoningEffort === undefined || (data.header ?? data).adapterDefaults?.reasoningEffort === true ? {} : { reasoningEffort: config.reasoningEffort }) };
    }
    if (event.type === 'model/selection') model = { provider: data.provider, model: data.model, ...(data.reasoningEffort === undefined ? {} : { reasoningEffort: data.reasoningEffort }) };
    if (event.type === 'sandbox/mode') sandbox = data.mode;
    if (event.type === 'approval/policy') approval = data.policy;
    // Team mode as dsh-agent-team's projection folds it: the last `team/mode` selection wins, and a
    // task board with no earlier selection turns it on. A selection that is not exactly
    // `enabled: false` counts as on, and so does a task of another board, which keeps this fold
    // at least as strict as the projection.
    if (event.type === 'team/mode') team = data.enabled !== false;
    if (event.type === 'team/task') team ??= true;
    if (event.type === 'turn/start') openTurn = true;
    if (event.type === 'turn/end') openTurn = false;
  }
  if (preset !== null && (typeof preset !== 'string' || !preset)) throw new Error('Recorded preset invalid');
  return { preset, model, sandbox, approval, team: team === true, openTurn };
}
/**
 * Whether the Session's durable inbox holds input. The 0.3 state is `{ queues: { 'next-turn',
 * 'next-step' }, claim: { pending, interrupted } }` (dsh-agent-loop inbox.ts); a claim is input a
 * turn took but has not opened, or left behind interrupted, and counts as pending too. Reads the
 * host state through the Session's data view (`readonlyView().getState`, dsh-session-data); the
 * registry's `stateOf(session, key)` is deprecated. Any other shape or a stopped fold throws, so
 * the guard never passes on a state it cannot read.
 */
export function inboxPending(session) {
  const entry = session?.readonlyView?.().getState('inbox');
  const inbox = entry?.value;
  const lists = [inbox?.queues?.['next-turn'], inbox?.queues?.['next-step'], inbox?.claim?.pending, inbox?.claim?.interrupted];
  if (!entry || entry.meta?.error || !lists.every(Array.isArray)) throw new Error('Inbox proof unavailable');
  return lists.some(list => list.length > 0);
}
export async function executionProof(ctx, agent, snapshot) {
  const fold = foldExecution(snapshot.header, snapshot.events);
  if (!fold.model?.provider || !fold.model?.model) throw new Error('No durable model route');
  // Both readings must say off: the durable log, and the live Team owner when it is mounted
  // (agentTeams.isEnabled reads the root Session's `agentTeam` projection).
  const teams = agent.ctx.get('agentTeams') ?? ctx.get?.('agentTeams');
  if (fold.team || teams !== undefined && (typeof teams?.isEnabled !== 'function' || teams.isEnabled(agent) !== false)) throw new Error('Agent Teams is on for this session; resume is admitted only while it is off');
  if (inboxPending(agent.session)) throw new Error('Pending inbox input');
  if (fold.openTurn) throw new Error('Unsettled turn');
  const jobs = agent.ctx.get('jobs') ?? ctx.get?.('jobs');
  if (typeof jobs?.list !== 'function' || jobs.list(agent.id).some(job => job.status === 'running' || job.status === 'stopping')) throw new Error('Pending background work or job owner unavailable');
  const goalEntry = agent.session.readonlyView?.().getState('goal');
  const goalState = goalEntry?.meta?.error ? undefined : goalEntry?.value;
  if (!goalState || goalState.failure !== null) throw new Error('Durable goal state unavailable');
  const sandbox = agent.ctx.get('sandboxPolicy') ?? ctx.get?.('sandboxPolicy');
  const approval = agent.ctx.get('approval') ?? ctx.get?.('approval');
  // 0.3 made the approval service's effectivePolicy private; this is its public composition
  // (dsh-user-approval: the Session's logged override, else the configured default).
  const approvalPolicy = typeof approval?.overrideOf === 'function' ? approval.overrideOf(agent.session) ?? approval.config?.policy ?? 'ask' : undefined;
  const policies = { sandbox: sandbox?.resolve?.({ session: agent.session }).mode, approval: approvalPolicy };
  if (!['read-only', 'workspace-write', 'danger-full-access'].includes(policies.sandbox) || !['ask', 'never'].includes(policies.approval)) throw new Error('Policy owners unavailable');
  const { scope } = await runtimeModules(ctx.profileContext.installAnchor);
  if (!ctx.tools?.getAll) throw new Error('Scoped tools unavailable');
  const key = scope.scopeOf(agent.ctx);
  if (!key) throw new Error('Agent scope unavailable');
  // 0.3 removed tools.schemas(scope): getAll lists the entries the agent's root offers (definitions
  // with functions), projected here like dsh-tools projectToolSchema projects them for the model.
  const schemas = ctx.tools.getAll(key).map(({ name, description, parameters, deferLoading }) => ({ name, description, parameters, ...(deferLoading === true ? { deferLoading } : {}) }));
  if (schemas.some(tool => tool.name === 'run_code')) throw new Error('Initial resume support requires a proven native tool presentation');
  const catalogHash = hashValue(schemas);
  let presetHash = null;
  if (fold.preset !== null) {
    if (ctx.agentPresets?.composedPreset(agent.ctx) !== fold.preset) throw new Error('Live preset disagrees with durable fold');
    const resolved = await ctx.agentPresets.resolve(fold.preset);
    if (resolved.broken) throw new Error('Recorded preset is broken');
    presetHash = hashValue((await ctx.agentPresets.readDocument(fold.preset)).content);
  } else if (ctx.get?.('agentPresets')) throw new Error('Presetless session in roster profile is not admitted');
  return { preset: fold.preset, model: fold.model, policies, catalogHash, presetHash, goalHash: hashValue(goalState), pendingWork: false };
}
export async function captureProvenance(ctx, agent, options = {}) {
  if (agent.status !== 'idle' || ctx.agents.get(agent.id) !== agent || !ctx.agents.list().includes(agent) || !agent.runMaintenance || !ctx.sessions?.flush || !ctx.profileContext) return { ok: false, reason: 'Idle public agent/profile/flush proof unavailable' };
  try {
    return await agent.runMaintenance(async signal => {
      const config = await profileFingerprint(ctx.profileContext);
      const root = rootComposition(ctx);
      await ctx.sessions.flush(agent.session);
      const snapshot = await persistedSnapshot(ctx, agent.id, signal);
      const execution = await executionProof(ctx, agent, snapshot);
      const cwd = snapshot.header.cwd;
      if (!cwd || !path.isAbsolute(cwd) || await fs.realpath(cwd) !== cwd) throw new Error('Original cwd must be absolute canonical directory');
      if (snapshot.header.parentSession || snapshot.header.isSeeded || (snapshot.header.delegationDepth ?? 0) > 0) throw new Error('Child and fork sessions are not admitted');
      const prepared = await prepareRoot(options.root);
      const directory = await privateDirectory(prepared.root, 'provenance');
      const payload = { version: 1, kind: 'session-provenance', sessionId: agent.id, capturedAt: Date.now(), cwd, origin: config.origin, configFingerprint: config.fingerprint, files: config.files, rootComposition: root, execution, log: { revision: snapshot.revision, eventCount: snapshot.eventCount, eventHash: snapshot.eventHash, headerHash: snapshot.headerHash }, bridgeIdentity: options.bridgeIdentity };
      await atomicPrivate(path.join(directory, `${agent.id}.json`), signPayload(payload, prepared.key));
      return { ok: true, sessionId: agent.id, fingerprint: config.fingerprint };
    });
  } catch (error) { return { ok: false, reason: error.message }; }
}
export async function readProvenance(root, sessionId) {
  if (!validId(sessionId)) throw new Error('Invalid session ID');
  const key = await readKey(root);
  await privateStat(path.join(root, 'provenance'), 'dir', 0o700);
  const signed = await readPrivateJson(path.join(root, 'provenance', `${sessionId}.json`));
  if (!verifyPayload(signed, key) || signed.payload.version !== 1 || signed.payload.kind !== 'session-provenance' || signed.payload.sessionId !== sessionId) throw new Error('Provenance signature or destination invalid');
  return signed.payload;
}
