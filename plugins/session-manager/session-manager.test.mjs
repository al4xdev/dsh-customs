import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from './index.mjs';

function setup(controller) {
  const tools = new Map();
  apply({ tools: { register: tool => tools.set(tool.name, tool) }, sessionController: controller });
  const exec = cwd => ({ signal: new AbortController().signal, agent: { id: 'self', session: { header: { cwd } } } });
  return { run: (name, args, cwd = '/w') => tools.get(name).execute(args, exec(cwd)) };
}
const row = (id, cwd, extra = {}) => ({ sessionId: id, cwd, updatedAt: Date.UTC(2026, 11, 15), running: false, blank: false, ...extra });

test('session_list spans directories and drops self, subagents and blanks', async () => {
  const { run } = setup({
    list: async () => ({ items: [row('a', '/p/pelicano'), row('self', '/w'), row('s', '/p', { origin: 'subagent' }), row('b', '/q', { blank: true }), row('c', '/p/other')] }),
    search: async ({ query }) => ({ items: query === 'codinome' ? [{ sessionId: 'c', snippet: 'codinome X' }] : [] }),
  });
  const all = await run('session_list', {});
  assert.match(all, /- a\n/); assert.match(all, /- c\n/);
  assert.doesNotMatch(all, /- (self|s|b)\n/);
  const hit = await run('session_list', { query: 'pelicano' });
  assert.match(hit, /- a\n/); assert.doesNotMatch(hit, /- c\n/);
  assert.match(await run('session_list', { query: 'codinome' }), /- c\n[\s\S]*match: codinome X/);
});

test('session_start makes a scratch folder and queues the message', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sm-'));
  const calls = [];
  const { run } = setup({ create: async r => (calls.push(['create', r]), { sessionId: 'n1' }), prompt: async r => (calls.push(['prompt', r]), { accepted: true }) });
  const out = await run('session_start', { message: 'faz X', folder_name: 'Meu Job!' }, root);
  const cwd = calls[0][1].cwd;
  assert.match(cwd, /\/jobs\/\d{4}-\d\d-\d\d-meu-job-[0-9a-f]{4}$/);
  assert.ok((await stat(cwd)).isDirectory());
  assert.equal(calls[1][1].sessionId, 'n1'); assert.equal(calls[1][1].mode, 'queue');
  assert.match(out, /n1/);
  await assert.rejects(run('session_start', { message: 'x', directory: 'rel' }), /absolute/);
});

test('session_wait returns the latest assistant text', async () => {
  const { run } = setup({ wait: async () => ({ reason: 'timeout', state: {}, output: { records: [{ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'hm' }, { type: 'text', text: 'feito' }] } } }] } }) });
  const out = await run('session_wait', { session_id: 'a', timeout_seconds: 1 });
  assert.match(out, /still working/); assert.match(out, /Latest answer:\nfeito/);
});
