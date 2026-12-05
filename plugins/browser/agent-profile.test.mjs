import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, normalizeConfig } from './config.mjs';
import { validateCall } from './validation.mjs';
import { catalogRevision } from './manifest.mjs';
import { loadAgentState, saveAgentState } from './broker.mjs';

const scratch = fileURLToPath(new URL('../../.dumps/tasks/agent-profile/', import.meta.url));
const open = args => ({ operation: 'session.open', args });

test('headed windows and the agent profile are off unless the profile enables them', async () => {
  assert.equal(DEFAULT_CONFIG.allowHeaded, false);
  assert.equal(DEFAULT_CONFIG.agentProfile, false);
  await assert.rejects(validateCall(open({ headless: false })), { code: 'POLICY_DENIED' });
  await assert.rejects(validateCall(open({ profile: 'agent' })), { code: 'POLICY_DENIED' });
  const config = normalizeConfig({ allowHeaded: true, agentProfile: true });
  const { request } = await validateCall(open({ profile: 'agent', headless: false }), { config });
  assert.equal(request.args.profile, 'agent');
  await assert.rejects(validateCall(open({ profile: 'other' }), { config }), { code: 'INVALID_ARGS' });
});

test('a project can disable but never enable headed windows, the agent profile or its path', () => {
  assert.throws(() => normalizeConfig({}, { allowHeaded: true }), { code: 'BROWSER_CONFIG_INVALID' });
  assert.throws(() => normalizeConfig({}, { agentProfile: true }), { code: 'BROWSER_CONFIG_INVALID' });
  assert.throws(() => normalizeConfig({ agentProfile: true }, { agentProfileState: '/tmp/x.json' }), { code: 'BROWSER_CONFIG_INVALID' });
  assert.equal(normalizeConfig({ agentProfile: true }, { agentProfile: false }).agentProfile, false);
  assert.throws(() => normalizeConfig({ agentProfileState: 'relative.json' }), { code: 'BROWSER_CONFIG_INVALID' });
});

test('enabling the agent profile changes the model-visible catalog revision', () => {
  assert.notEqual(catalogRevision(normalizeConfig({ agentProfile: true })), catalogRevision(normalizeConfig({})));
});

test('agent state is written owner-only and atomically, and bad files read as absent', async () => {
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'state-'));
  const path = join(dir, 'nested', 'storage-state.json');
  assert.equal(await loadAgentState(path), undefined);
  const state = { cookies: [{ name: 'cf_clearance', value: 'v', domain: '.example.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'None' }], origins: [] };
  await saveAgentState(path, state);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(join(dir, 'nested'))).mode & 0o777, 0o700);
  assert.deepEqual(await loadAgentState(path), state);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), state);
  await writeFile(path, '{"cookies":"no"}');
  assert.equal(await loadAgentState(path), undefined);
  await writeFile(path, 'not json');
  assert.equal(await loadAgentState(path), undefined);
});
