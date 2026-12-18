import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, normalizeConfig } from './config.mjs';
import { validateCall } from './validation.mjs';
import { catalogRevision } from './manifest.mjs';
import { FlowRunner } from './flows.mjs';
import { claimSystemFirefoxProfile, personalFirefoxProfiles, SessionManager, systemFirefoxLaunch } from './worker/sessions.mjs';

const scratch = fileURLToPath(new URL('../../.dumps/tasks/system-firefox/', import.meta.url));
mkdirSync(scratch, { recursive: true });
const open = args => ({ operation: 'session.open', args });
const enabled = normalizeConfig({ allowHeaded: true, systemFirefox: true });

test('the system Firefox is off by default, admin-only, and a project cannot turn it on', async () => {
  assert.equal(DEFAULT_CONFIG.systemFirefox, false);
  await assert.rejects(validateCall(open({ profile: 'system-firefox', headless: false }), { config: normalizeConfig({ allowHeaded: true }) }), { code: 'POLICY_DENIED' });
  assert.throws(() => normalizeConfig({}, { systemFirefox: true }), { code: 'BROWSER_CONFIG_INVALID' });
  assert.throws(() => normalizeConfig({ systemFirefox: true }, { systemFirefoxProfile: '/tmp/x' }), { code: 'BROWSER_CONFIG_INVALID' });
  assert.throws(() => normalizeConfig({ systemFirefoxProfile: 'relative' }), { code: 'BROWSER_CONFIG_INVALID' });
  assert.notEqual(catalogRevision(enabled), catalogRevision(normalizeConfig({ allowHeaded: true })));
});

test('system-firefox is a visible firefox session even when chromium is the only engine allowed', async () => {
  const { request } = await validateCall(open({ profile: 'system-firefox', headless: false }), { config: enabled });
  assert.equal(request.args.engine, 'firefox');
  await assert.rejects(validateCall(open({ profile: 'system-firefox' }), { config: enabled }), { code: 'INVALID_ARGS' });
  await assert.rejects(validateCall(open({ profile: 'system-firefox', headless: false, engine: 'chromium' }), { config: enabled }), { code: 'INVALID_ARGS' });
});

function fakeHome() {
  const home = mkdtempSync(join(scratch, 'home-'));
  const root = join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox');
  mkdirSync(join(root, 'abc.default'), { recursive: true });
  writeFileSync(join(root, 'abc.default', 'prefs.js'), '');
  writeFileSync(join(root, 'profiles.ini'), '[Profile0]\nName=default\nIsRelative=1\nPath=abc.default\nDefault=1\n\n[Profile1]\nIsRelative=0\nPath=/elsewhere/work\n');
  return { home, root };
}

test('a personal profile, its parent, or a foreign non-empty folder is never claimed', () => {
  const { home, root } = fakeHome();
  assert.deepEqual(personalFirefoxProfiles(home), [join(root, 'abc.default'), '/elsewhere/work', root]);
  assert.throws(() => claimSystemFirefoxProfile(join(root, 'abc.default'), home), { code: 'POLICY_DENIED' });
  assert.throws(() => claimSystemFirefoxProfile(join(root, 'abc.default', 'sub'), home), { code: 'POLICY_DENIED' });
  assert.throws(() => claimSystemFirefoxProfile(join(home, 'snap', 'firefox', 'common'), home), { code: 'POLICY_DENIED' });
  assert.throws(() => claimSystemFirefoxProfile('/elsewhere/work', home), { code: 'POLICY_DENIED' });
  const foreign = join(home, 'foreign');
  mkdirSync(foreign); writeFileSync(join(foreign, 'places.sqlite'), '');
  assert.throws(() => claimSystemFirefoxProfile(foreign, home), { code: 'POLICY_DENIED' });
  const dedicated = join(home, 'snap', 'firefox', 'common', 'dsh-browser-profile');
  assert.equal(claimSystemFirefoxProfile(dedicated, home), dedicated);
  assert.ok(existsSync(join(dedicated, '.dsh-browser-profile')));
  writeFileSync(join(dedicated, 'cookies.sqlite'), '');
  assert.equal(claimSystemFirefoxProfile(dedicated, home), dedicated); // ours: reused across runs
});

test('the launch drives the system Firefox with Fission off, the real HOME, and webdriver hidden', async () => {
  const launch = systemFirefoxLaunch({ locale: 'pt-BR' }, '/home/someone');
  assert.equal(launch.channel, 'moz-firefox');
  assert.equal(launch.headless, false);
  assert.equal(launch.env.MOZ_FORCE_DISABLE_FISSION, '1');
  assert.equal(launch.env.HOME, '/home/someone');
  assert.equal(launch.locale, 'pt-BR');

  const { home } = fakeHome();
  const calls = [];
  const page = { on() {}, isClosed: () => false, evaluate: async () => 'Mozilla/5.0 Firefox/162.0', url: () => 'about:blank', frames: () => [], mainFrame: () => null };
  const context = {
    addInitScript: async script => calls.push(['init', String(script)]),
    setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, on() {},
    pages: () => [page], close: async () => calls.push(['close']),
  };
  const manager = new SessionManager({ config: { ...enabled, systemFirefoxProfile: join(home, 'dedicated') } });
  manager.library = async () => ({ devices: {}, firefox: { launchPersistentContext: async (dir, options) => { calls.push(['launch', dir, options.channel, options.env.MOZ_FORCE_DISABLE_FISSION]); return context; } } });
  const { session } = await manager.open({ profile: 'system-firefox', engine: 'firefox', headless: false });
  assert.equal(session.settings.profile, 'system-firefox');
  assert.deepEqual(calls[0], ['launch', join(home, 'dedicated'), 'moz-firefox', '1']);
  assert.match(calls[1][1], /webdriver/);
  await assert.rejects(manager.open({ profile: 'system-firefox', engine: 'firefox', headless: false }), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(manager.replace(session, {}), { code: 'INVALID_ARGS' });
  assert.equal(await manager.storageState(session), undefined); // nothing of it is ever exported
  clearTimeout(session.idleTimer);
});

test('flow steps are logged as the flow, hand-made calls on its session as the agent', () => {
  const runner = new FlowRunner({ invoke: async () => ({}), store: null, config: DEFAULT_CONFIG });
  const run = { runId: 'fr_x', sessionId: 'bs_1', log: [], state: 'failed' };
  runner.runs.set(run.runId, run);
  runner.note(run, { step: 1, op: 'page.navigate' });
  runner.agentAction('bs_1', 'interact.click');
  runner.agentAction('bs_other', 'interact.click');
  assert.deepEqual(run.log.map(entry => [entry.actor, entry.op]), [['flow', 'page.navigate'], ['agent', 'interact.click']]);
  assert.equal(readFileSync(new URL('./flows.mjs', import.meta.url), 'utf8').includes("actor: 'flow'"), true);
});

test('a flows result starts with the bot/agent line; other results do not', async () => {
  const { actorLine, renderBrowser } = await import('./render.mjs');
  const value = { operation: 'flows.status', data: { runs: [{ flow: 'receita-cnpj', state: 'succeeded', actors: { flow: 13, agent: 1 } }], batch: { flow: 'receita-cnpj', state: 'running', item: { index: 3, total: 9 }, counts: { succeeded: 2, skipped: 0, retried: 1 } } }, imageRefs: [] };
  assert.equal(actorLine(value), '[bot] lote receita-cnpj: running, item 3/9, 2 ok, 0 pulados, 1 repetidos\n[bot] receita-cnpj: succeeded, 13 passos do fluxo · [agente] 1 ações à mão\n');
  assert.match(renderBrowser({}, value)[0].text, /^\[bot\] lote/);
  assert.equal(actorLine({ operation: 'page.navigate', data: {} }), '');
});
