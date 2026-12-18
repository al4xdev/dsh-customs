import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserError } from './errors.mjs';
import { normalizeConfig } from './config.mjs';
import { loadRuntime } from './deps.mjs';
import { FlowRunner, FlowStore, checkFlow, extractFields, render } from './flows.mjs';

const config = normalizeConfig({ allowHeaded: true, agentProfile: true });
const yaml = async () => { const loaded = await loadRuntime('yaml'); return loaded.parse ? loaded : loaded.default; };

const RECEITA = `
description: Situacao cadastral de um CNPJ
inputs:
  url: { description: pagina, required: true }
outputs: [situacao]
steps:
  - op: session.open
  - op: page.navigate
    args: { url: "{{inputs.url}}" }
  - handoff:
      message: "Resolva o captcha em {{inputs.url}}"
      ifTextIncludes: [captcha]
  - op: observe.text
    args: { target: { kind: testId, value: situacao } }
    extract:
      situacao: { regex: "SITUAÇÃO:\\\\s*(\\\\w+)" }
`;

/** A fake browser: records each call, answers by operation, and can fail one on demand. */
function fakeBrowser({ text = 'SITUAÇÃO: ATIVA', pageHas = '', failOnce } = {}) {
  const calls = [];
  let sessions = 0;
  let failed = false;
  const invoke = async input => {
    calls.push(input);
    if (failOnce && !failed && failOnce(input)) { failed = true; throw new BrowserError('TARGET_NOT_FOUND', 'No element matches #situacao.'); }
    const reply = data => ({ refs: {}, data });
    switch (input.operation) {
      case 'session.open': sessions++; return { refs: { sessionId: `bs_${sessions}` }, data: { sessionId: `bs_${sessions}`, state: 'ready', headless: input.args.headless !== false } };
      case 'page.navigate': return reply({ url: input.args.url });
      case 'observe.snapshot': return reply({ snapshotId: 's1', snapshot: `- main: ${pageHas}` });
      case 'observe.text': return reply({ text: text });
      default: return reply({});
    }
  };
  return { calls, invoke };
}

async function setup(options) {
  const root = await mkdtemp(join(tmpdir(), 'flows-'));
  const store = new FlowStore(root, yaml);
  await store.save('receita', RECEITA);
  const browser = fakeBrowser(options);
  const runner = new FlowRunner({ invoke: browser.invoke, store, config, sleep: async () => {} });
  return { root, store, browser, runner };
}

async function settle(runner, runId, states = ['succeeded', 'failed', 'waiting_human', 'cancelled']) {
  for (let i = 0; i < 200; i++) {
    const [run] = await runner.status(runId);
    if (states.includes(run.state)) return run;
    await new Promise(wake => setTimeout(wake, 5));
  }
  throw new Error('run did not settle');
}

test('checkFlow names every problem with its step', () => {
  const problems = checkFlow({ steps: [{ op: 'page.dialog.respond' }, { op: 'page.navigate', bogus: 1 }, { handoff: {} }], extra: true });
  assert.ok(problems.some(p => p.includes('unknown top-level key "extra"')));
  assert.ok(problems.some(p => p.startsWith('step 1: op must be one of')), 'approval-gated operations are not flow steps');
  assert.ok(problems.some(p => p === 'step 2: unknown key "bogus"'));
  assert.ok(problems.some(p => p === 'step 3: handoff needs a message for the owner'));
});

test('templates fill strings and refuse an unknown variable', () => {
  assert.deepEqual(render({ url: 'https://x/{{inputs.cnpj}}', n: 1 }, { inputs: { cnpj: '123' }, out: {} }), { url: 'https://x/123', n: 1 });
  assert.throws(() => render('{{out.nope}}', { inputs: {}, out: {} }), /has no value/);
});

test('extract reads a path, applies the regex group and fails a required miss', () => {
  const result = { data: { text: 'Porte:  ME \n Situação: ATIVA' } };
  assert.deepEqual(extractFields(result, { porte: { regex: 'Porte:\\s*(\\w+)' } }), { porte: 'ME' });
  assert.throws(() => extractFields(result, { x: { regex: 'Capital: (\\d+)' } }), err => err.code === 'EXTRACT_FAILED');
  assert.deepEqual(extractFields(result, { x: { regex: 'Capital: (\\d+)', required: false } }), {});
});

test('save refuses invalid YAML before writing anything', async () => {
  const { store } = await setup();
  await assert.rejects(store.save('bad', 'steps:\n  - op: shell.exec\n'), /op must be one of/);
  await assert.rejects(store.get('bad'), err => err.code === 'NOT_FOUND');
});

test('a run without captcha extracts its output and closes its agent-profile session', async () => {
  const { runner, browser } = await setup();
  const { runId } = await runner.start('receita', { url: 'https://example.test/cnpj' });
  const run = await settle(runner, runId);
  assert.equal(run.state, 'succeeded');
  assert.deepEqual(run.output, { situacao: 'ATIVA' });
  assert.equal(browser.calls[0].args.profile, 'agent', 'flows default to the persistent agent profile');
  assert.ok(browser.calls.slice(1).every(call => call.sessionId === 'bs_1'), 'the session id is filled in by the runner');
  assert.equal(browser.calls.at(-1).operation, 'session.close');
  assert.ok(run.log.some(entry => entry.handoff === 'skipped'));
});

test('a captcha hands off to a visible window and continue resumes after it', async () => {
  const { runner, browser } = await setup({ pageHas: 'hCaptcha: please solve the captcha' });
  const { runId } = await runner.start('receita', { url: 'https://example.test/cnpj' });
  let run = await settle(runner, runId);
  assert.equal(run.state, 'waiting_human');
  assert.match(run.handoff.message, /captcha em https:\/\/example.test\/cnpj/);
  const reopened = browser.calls.filter(call => call.operation === 'session.open').at(-1);
  assert.deepEqual(reopened.args, { profile: 'agent', headless: false });
  assert.equal(browser.calls.at(-1).args.url, 'https://example.test/cnpj', 'the same page opens for the owner');
  await runner.resume(runId);
  run = await settle(runner, runId, ['succeeded', 'failed']);
  assert.equal(run.state, 'succeeded');
  assert.deepEqual(run.output, { situacao: 'ATIVA' });
});

test('a second handoff in an already visible window pauses in place instead of reopening the page', async () => {
  const { runner, browser, store } = await setup();
  await store.save('botao', `
steps:
  - op: session.open
  - op: page.navigate
    args: { url: "https://example.test/form" }
  - handoff: { message: abrindo a janela }
  - op: interact.fill
    args: { target: { kind: role, role: textbox, name: CNPJ }, value: "123" }
  - handoff: { message: clique Consultar }
  - op: observe.text
    args: { target: { kind: testId, value: situacao } }
`);
  const { runId } = await runner.start('botao', {});
  let run = await settle(runner, runId);
  assert.equal(run.handoff.message, 'abrindo a janela');
  await runner.resume(runId);
  run = await settle(runner, runId);
  assert.equal(run.handoff.message, 'clique Consultar');
  const ops = browser.calls.map(call => call.operation);
  assert.equal(ops.filter(op => op === 'session.open').length, 2, 'only the first handoff switches to a visible window');
  assert.equal(ops.at(-1), 'interact.fill', 'the filled form is left as it is for the owner');
  await runner.resume(runId);
  run = await settle(runner, runId, ['succeeded', 'failed']);
  assert.equal(run.state, 'succeeded');
});

test('a failed step keeps the session, journals, and resumes at that step after an edit', async () => {
  const { runner, browser, store, root } = await setup({ failOnce: input => input.operation === 'observe.text' && input.args.target.value === 'situacao' });
  const { runId } = await runner.start('receita', { url: 'https://example.test/cnpj' });
  let run = await settle(runner, runId);
  assert.equal(run.state, 'failed');
  assert.equal(run.failure.step, 4);
  assert.equal(run.failure.code, 'TARGET_NOT_FOUND');
  assert.equal(run.failure.sessionOpen, true);
  assert.ok(run.failure.snapshot.includes('- main:'), 'the failure carries the page for the agent to fix the step');
  const journal = (await readFile(join(root, '.dsh/browser-flows/.journal.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(journal[0].code, 'TARGET_NOT_FOUND');
  await store.save('receita', RECEITA.replace('value: situacao', 'value: situacao-cadastral'));
  const opened = browser.calls.filter(call => call.operation === 'session.open').length;
  await runner.resume(runId, { reload: true });
  run = await settle(runner, runId, ['succeeded', 'failed']);
  assert.equal(run.state, 'succeeded');
  assert.equal(browser.calls.filter(call => call.operation === 'session.open').length, opened, 'resume reuses the open session');
  assert.ok(browser.calls.some(call => call.args?.target?.value === 'situacao-cadastral'), 'the edited step ran');
});

test('inputs are checked against the declaration', async () => {
  const { runner } = await setup();
  await assert.rejects(runner.start('receita', {}), /input "url" is required/);
  await assert.rejects(runner.start('receita', { url: 'x', other: 1 }), /Unknown flow inputs: other/);
});

async function settleBatch(runner, states = ['succeeded', 'paused', 'failed', 'cancelled'], also = () => true) {
  for (let i = 0; i < 1000; i++) {
    const batch = runner.batchView();
    if (batch && states.includes(batch.state) && also(batch)) return batch;
    await new Promise(wake => setTimeout(wake, 5));
  }
  throw new Error('batch did not settle');
}
const lines = async path => (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.type !== 'batch');

test('a batch runs every item, writes one JSON line each, and a rerun with the same output resumes', async () => {
  const { runner } = await setup();
  const items = [{ url: 'https://a.test/' }, { url: 'https://b.test/' }];
  const batch = await runner.startBatch({ lanes: [{ name: 'receita', items: items, output: 'receita-x' }] });
  const done = await settleBatch(runner);
  assert.equal(done.state, 'succeeded');
  assert.deepEqual(done.counts, { succeeded: 2, skipped: 0, reused: 0, retried: 0 });
  const written = await lines(batch.lanes[0].path);
  assert.deepEqual(written.map(entry => [entry.inputs.url, entry.state, entry.output.situacao]), [['https://a.test/', 'succeeded', 'ATIVA'], ['https://b.test/', 'succeeded', 'ATIVA']]);
  await runner.startBatch({ lanes: [{ name: 'receita', items: [...items, { url: 'https://c.test/' }], output: 'receita-x' }] });
  const again = await settleBatch(runner);
  assert.deepEqual(again.counts, { succeeded: 1, skipped: 0, reused: 2, retried: 0 });
  assert.equal((await lines(batch.lanes[0].path)).length, 3);
  await assert.rejects(runner.startBatch({ lanes: [{ name: 'receita', items: [{ nope: 1 }] }] }), /Batch item 1/);
  await assert.rejects(runner.startBatch({ lanes: [{ name: 'receita', items, output: '../escape' }] }), { code: 'INVALID_ARGS' });
});

test('a transient failure is retried once with a fresh session; the run log tells flow from agent', async () => {
  const { runner, browser } = await setup({ failOnce: input => input.operation === 'observe.text' });
  await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://a.test/' }], output: 'retry' }] });
  const done = await settleBatch(runner);
  assert.equal(done.state, 'succeeded');
  assert.equal(done.counts.retried, 1);
  assert.equal(browser.calls.filter(call => call.operation === 'session.open').length, 2);
  const [run] = await runner.status(done.runId);
  assert.deepEqual(run.actors, { flow: run.log.length, agent: 0 });
  assert.equal(run.batchId, done.batchId);
});

test('a handoff pauses the batch; resuming continues it, cancelling the run skips the item', async () => {
  const { runner } = await setup({ pageHas: 'captcha' });
  const batch = await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://a.test/' }, { url: 'https://b.test/' }], output: 'paused' }] });
  let view = await settleBatch(runner, ['paused']);
  assert.match(view.next, /flows.continue/);
  await runner.resume(view.runId);
  view = await settleBatch(runner, ['paused'], batch => batch.item.index === 2);
  assert.equal(view.item.index, 2);
  await runner.cancel(view.runId);
  view = await settleBatch(runner, ['succeeded', 'failed', 'cancelled']);
  assert.equal(view.state, 'succeeded');
  assert.deepEqual(view.counts, { succeeded: 1, skipped: 1, reused: 0, retried: 0 });
  assert.deepEqual((await lines(batch.lanes[0].path)).map(entry => entry.state), ['succeeded', 'skipped']);
});

test('cancelling a batch stops it and its current run', async () => {
  const { runner } = await setup({ pageHas: 'captcha' });
  const batch = await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://a.test/' }, { url: 'https://b.test/' }], output: 'stop' }] });
  const paused = await settleBatch(runner, ['paused']);
  await runner.cancelBatch(batch.batchId);
  const view = await settleBatch(runner, ['cancelled']);
  assert.equal(view.state, 'cancelled');
  const [run] = await runner.status(paused.runId);
  assert.equal(run.state, 'cancelled');
  await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://c.test/' }], output: 'stop2' }] }); // a new batch is allowed after
  await runner.cancelBatch(runner.batch.batchId);
});

// Regressions found by the batch critic (2026-12-18): races between a batch and manual calls.
async function hooked(hook) {
  const root = await mkdtemp(join(tmpdir(), 'flows-hook-'));
  const store = new FlowStore(root, yaml);
  await store.save('receita', RECEITA);
  const ctx = { pageHas: '' }; let sessions = 0; let runner;
  const invoke = async input => {
    const early = await hook?.(input, ctx, runner); if (early) return early;
    switch (input.operation) {
      case 'session.open': sessions++; return { refs: { sessionId: `bs_${sessions}` }, data: { sessionId: `bs_${sessions}` } };
      case 'page.navigate': return { refs: {}, data: { url: input.args.url } };
      case 'observe.snapshot': return { refs: {}, data: { snapshot: `- main: ${ctx.pageHas}` } };
      case 'observe.text': return { refs: {}, data: { text: 'SITUAÇÃO: ATIVA' } };
      default: return { refs: {}, data: {} };
    }
  };
  runner = new FlowRunner({ invoke, store, config, sleep: async () => {} });
  return { runner, store };
}
const sleep = ms => new Promise(wake => setTimeout(wake, ms));
const alive = runner => [...runner.runs.values()].filter(run => ['running', 'waiting_human'].includes(run.state));

test('cancelling a batch during its retry leaves no orphan run', async () => {
  let navFailed = false, closes = 0;
  const { runner } = await hooked(async (input, ctx, r) => {
    if (input.operation === 'page.navigate' && !navFailed) { navFailed = true; ctx.pageHas = 'captcha'; throw new BrowserError('TIMEOUT', 'slow'); }
    if (input.operation === 'session.close' && ++closes === 1) await r.cancelBatch(r.batch.batchId);
  });
  await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://a.test/' }], output: 'a' }] });
  await sleep(300);
  assert.equal(runner.batchView().state, 'cancelled');
  assert.equal(alive(runner).length, 0);
});

test('while a batch is active a manual run is refused, and a resume never runs beside another run', async () => {
  let failOnce = true;
  const { runner } = await hooked(async input => { if (input.operation === 'observe.text' && failOnce) { failOnce = false; throw new BrowserError('POLICY_DENIED', 'nope'); } });
  await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://a.test/' }, { url: 'https://b.test/' }], output: 'd' }] });
  const paused = await settleBatch(runner, ['paused']);
  await assert.rejects(runner.start('receita', { url: 'https://z.test/' }), /A batch is active/);
  for (let i = 0; i < 25; i++) { const run = await runner.start('receita', { url: 'https://y.test/' }, { batch: { batchId: 'fb_other' } }).catch(() => null); if (run) await settle(runner, run.runId); }
  assert.ok(runner.runs.has(paused.runId), 'the paused batch run is never evicted');
  await runner.resume(paused.runId);
  const done = await settleBatch(runner, ['succeeded', 'failed', 'cancelled']);
  assert.deepEqual(done.counts, { succeeded: 2, skipped: 0, reused: 0, retried: 0 });
});

test('a cancel during the failure snapshot wins, and a reload that cannot read the flow leaves the run as it was', async () => {
  let release; const gate = new Promise(wake => (release = wake)); let failed = false;
  const { runner, store } = await hooked(async input => {
    if (input.operation === 'observe.text') { failed = true; throw new BrowserError('POLICY_DENIED', 'nope'); }
    if (input.operation === 'observe.snapshot' && failed) await gate;
  });
  const run = await runner.start('receita', { url: 'https://a.test/' });
  for (let i = 0; i < 200 && !failed; i++) await sleep(5);
  await sleep(10);
  await runner.cancel(run.runId);
  release(); await sleep(50);
  assert.equal(run.state, 'cancelled');

  const again = await runner.start('receita', { url: 'https://b.test/' });
  await settle(runner, again.runId);
  assert.equal(again.state, 'failed');
  const { rm } = await import('node:fs/promises');
  await rm(store.path('receita'));
  await assert.rejects(runner.resume(again.runId, { reload: true }), { code: 'NOT_FOUND' });
  assert.equal(again.state, 'failed');
});

// Plan 26: lanes alternate sites, log-normal pacing, per-step chance/pause, humanize defaults.
const SIMPLES = RECEITA.replace('description: Situacao cadastral de um CNPJ', 'description: Simples\nsite: simples');
async function lanesSetup({ sleepReal = false, extraFlows = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'flows-lanes-'));
  const store = new FlowStore(root, yaml);
  await store.save('receita', RECEITA);
  await store.save('simples', SIMPLES);
  for (const [name, source] of Object.entries(extraFlows)) await store.save(name, source);
  const browser = fakeBrowser();
  const clock = { now: 1_000_000, sleeps: [] };
  const runner = new FlowRunner({ invoke: browser.invoke, store, config, now: () => clock.now, ...(sleepReal ? {} : { sleep: async ms => { clock.sleeps.push(ms); clock.now += ms; } }) });
  return { runner, browser, clock, store };
}
const urls = (...names) => names.map(name => ({ url: `https://${name}.test/` }));

test('lanes alternate the sites item by item and the longer lane finishes alone', async () => {
  const { runner, browser } = await lanesSetup();
  const batch = await runner.startBatch({ lanes: [{ name: 'receita', items: urls('r1', 'r2', 'r3'), output: 'l-r' }, { name: 'simples', items: urls('s1'), output: 'l-s' }], seed: 5 });
  const done = await settleBatch(runner, ['succeeded', 'failed']);
  assert.equal(done.state, 'succeeded');
  const order = browser.calls.filter(call => call.operation === 'page.navigate').map(call => new URL(call.args.url).hostname.split('.')[0]);
  assert.deepEqual(order, ['r1', 's1', 'r2', 'r3']);
  assert.deepEqual(done.lanes.map(lane => [lane.flow, lane.counts.succeeded]), [['receita', 3], ['simples', 1]]);
  const header = JSON.parse((await readFile(batch.lanes[0].path, 'utf8')).split('\n')[0]);
  assert.deepEqual([header.type, header.seed, header.site], ['batch', 5, 'receita']);
});

test('two lanes of one site, or a bad pace, are refused before anything runs', async () => {
  const twin = RECEITA.replace('description: Situacao cadastral de um CNPJ', 'description: outra\nsite: receita');
  const { runner } = await lanesSetup({ extraFlows: { 'receita-dois': twin } });
  await assert.rejects(runner.startBatch({ lanes: [{ name: 'receita', items: urls('a') }, { name: 'receita-dois', items: urls('b') }] }), /Two lanes on site "receita"/);
  await assert.rejects(runner.startBatch({ lanes: [{ name: 'receita', items: urls('a') }], pace: { medianMs: 10, minMs: 50, maxMs: 5 } }), /minMs > maxMs/);
  assert.equal(runner.batch, undefined);
});

test('pauses between items are seeded log-normal draws inside the pace; the hourly ceiling makes the batch wait', async () => {
  const { runner, clock } = await lanesSetup();
  await runner.startBatch({ lanes: [{ name: 'receita', items: urls('a', 'b', 'c') }], pace: { medianMs: 2000, sigma: 0.5, minMs: 900, maxMs: 9000 }, seed: 9 });
  await settleBatch(runner, ['succeeded']);
  const first = [...clock.sleeps];
  assert.equal(first.length, 2);
  assert.ok(first.every(ms => ms >= 900 && ms <= 9000));
  const again = await lanesSetup();
  await again.runner.startBatch({ lanes: [{ name: 'receita', items: urls('a', 'b', 'c') }], pace: { medianMs: 2000, sigma: 0.5, minMs: 900, maxMs: 9000 }, seed: 9 });
  await settleBatch(again.runner, ['succeeded']);
  assert.deepEqual(again.clock.sleeps, first, 'same seed, same pauses');

  const capped = RECEITA.replace('description: Situacao cadastral de um CNPJ', 'description: capped\ndefaults: { maxPerHour: 2, minGapMs: 5000 }');
  const slow = await lanesSetup({ extraFlows: { capped } });
  await slow.runner.startBatch({ lanes: [{ name: 'capped', items: urls('a', 'b', 'c') }], seed: 1 });
  await settleBatch(slow.runner, ['succeeded']);
  assert.ok(slow.clock.sleeps.some(ms => ms > 3_500_000), `waited for the hourly window: ${slow.clock.sleeps}`);
});

test('cancelling during a long pause stops the batch at once', async () => {
  const { runner } = await lanesSetup({ sleepReal: true });
  const batch = await runner.startBatch({ lanes: [{ name: 'receita', items: urls('a', 'b') }], pace: { medianMs: 60000, minMs: 60000, maxMs: 60000 } });
  await settleBatch(runner, ['running'], view => view.counts.succeeded === 1);
  const t0 = Date.now();
  await runner.cancelBatch(batch.batchId);
  const view = await settleBatch(runner, ['cancelled']);
  assert.equal(view.counts.succeeded, 1);
  await sleep(50);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(runner.waiters.size, 0, 'no sleeper left behind');
});

test('per-step chance and pause, and humanize defaults reaching click and fill', async () => {
  const flow = `
site: humano
defaults: { humanize: true }
steps:
  - op: session.open
  - op: page.navigate
    args: { url: "https://home.test/" }
    chance: 0.5
  - op: interact.fill
    args: { target: { kind: role, role: textbox, name: "" }, value: "123" }
    pause: { medianMs: 400, minMs: 200, maxMs: 900 }
  - op: interact.click
    args: { target: { kind: role, role: button, name: Ok } }
    humanize: false
`;
  const { runner, browser, clock } = await lanesSetup({ extraFlows: { humano: flow } });
  const skipped = [];
  for (let seed = 1; seed <= 20; seed++) {
    const run = await runner.start('humano', {}, { seed });
    await settle(runner, run.runId);
    skipped.push(run.log.some(entry => entry.skipped === 'CHANCE'));
  }
  assert.ok(skipped.includes(true) && skipped.includes(false), 'chance sometimes runs the step, sometimes not');
  assert.ok(clock.sleeps.filter(ms => ms >= 200 && ms <= 900).length >= 20, 'pause before the fill, every run');
  const fill = browser.calls.find(call => call.operation === 'interact.fill');
  assert.equal(fill.args.humanize, true);
  assert.ok(Number.isInteger(fill.args.humanizeSeed));
  const click = browser.calls.find(call => call.operation === 'interact.click');
  assert.equal(click.args.humanize, undefined, 'a step can turn humanize off');
  assert.ok(checkFlow({ steps: [{ op: 'page.wait', chance: 2 }], defaults: { pace: { sigma: 1 } } }).some(p => /chance/.test(p)));
});

// Regressions found by the lanes critic (2026-12-18).
test('a resumed batch keeps the site pacing of the earlier one, and wastes no pause on a reused tail', async () => {
  const capped = RECEITA.replace('description: Situacao cadastral de um CNPJ', 'description: capped\ndefaults: { maxPerHour: 1 }');
  const { runner, clock } = await lanesSetup({ extraFlows: { capped } });
  await runner.startBatch({ lanes: [{ name: 'capped', items: urls('a'), output: 'cap' }] });
  await settleBatch(runner, ['succeeded']);
  clock.sleeps.length = 0;
  await runner.startBatch({ lanes: [{ name: 'capped', items: urls('a', 'b'), output: 'cap' }] });
  await settleBatch(runner, ['succeeded'], view => view.counts.succeeded === 1);
  assert.ok(clock.sleeps.some(ms => ms > 3_000_000), `the hourly ceiling carried over: ${clock.sleeps}`);

  const tail = await lanesSetup();
  await tail.runner.startBatch({ lanes: [{ name: 'receita', items: urls('b'), output: 'tail' }] });
  await settleBatch(tail.runner, ['succeeded']);
  tail.clock.sleeps.length = 0;
  await tail.runner.startBatch({ lanes: [{ name: 'receita', items: urls('a', 'b'), output: 'tail' }] });
  const done = await settleBatch(tail.runner, ['succeeded'], view => view.counts.succeeded === 1);
  assert.equal(done.counts.reused, 1);
  assert.deepEqual(tail.clock.sleeps, [], 'no pace nap after the last real item');
});

test('status polls leave no waiter; dispose stops a pausing batch and wakes its sleeper', async () => {
  const { runner } = await lanesSetup({ sleepReal: true });
  const batch = await runner.startBatch({ lanes: [{ name: 'receita', items: urls('a', 'b') }], pace: { medianMs: 60000, minMs: 60000, maxMs: 60000 } });
  await settleBatch(runner, ['running'], view => view.counts.succeeded === 1);
  await sleep(20);
  const before = runner.waiters.size;
  for (let i = 0; i < 5; i++) await runner.status(undefined, 10);
  assert.equal(runner.waiters.size, before);
  runner.dispose();
  await sleep(20);
  assert.equal(runner.batchView().state, 'cancelled');
  assert.equal(runner.waiters.size, 0);
  assert.equal(batch.state, 'cancelled');
});

test('after flows.continue the batch reads running again, not paused', async () => {
  let release; const gate = new Promise(wake => (release = wake)); let failOnce = true;
  const { runner } = await hooked(async input => {
    if (input.operation === 'observe.text' && failOnce) { failOnce = false; throw new BrowserError('POLICY_DENIED', 'nope'); }
    if (input.operation === 'observe.text') await gate;
  });
  await runner.startBatch({ lanes: [{ name: 'receita', items: [{ url: 'https://a.test/' }] }] });
  const paused = await settleBatch(runner, ['paused']);
  await runner.resume(paused.runId);
  await sleep(30);
  assert.equal(runner.batchView().state, 'running');
  release();
  assert.equal((await settleBatch(runner, ['succeeded', 'failed'])).state, 'succeeded');
});
