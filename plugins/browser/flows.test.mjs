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
  const runner = new FlowRunner({ invoke: browser.invoke, store, config });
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
