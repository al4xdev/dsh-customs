// Session manager tools for the Companion: the native session_search/session_trace tools
// only see sessions whose cwd equals the caller's (exact-string authority), and
// session_send_message needs an id and never waits. These tools use the Host's own
// sessionController (the same API the Web session list uses) to list sessions of every
// directory, start a session in a directory, and wait for a session's answer.
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { defineTool, stringOutput, cwdOf, assertActive } from '../common.mjs';

export const name = 'alex-session-manager';
export const inject = ['tools', 'sessionController'];

const MAX_LIST = 50;
const MAX_WAIT_S = 600;
// Wait records are Session event entries: the assistant message sits under data.message.
const textOf = record => ((record.event ?? record).data?.message?.content ?? [])
  .filter(part => part.type === 'text').map(part => part.text).join('').trim();
const titleOf = item => {
  const values = item.projections?.values ?? {};
  const title = values.title ?? values.sessionTitle ?? values.sessionListMetadata?.title;
  return typeof title === 'string' ? title : (title?.text ?? title?.value ?? null);
};
const when = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const fail = result => { if (result && typeof result === 'object' && 'error' in result && !('items' in result)) throw result.error; return result; };

export function apply(ctx, config = {}) {
  const controller = () => ctx.sessionController;

  ctx.tools.register(defineTool({
    name: 'session_list',
    description: 'List the user\'s sessions in every directory, newest first: id, directory, title, last activity, running. Optional `query` filters by title/directory text and also searches message content. Use it to find the session a request is about before session_send_message or session_wait.',
    parameters: {
      query: { type: 'string', description: 'Words to match in title, directory or message content. Omit to list the most recent sessions.' },
      directory: { type: 'string', description: 'Only sessions whose directory contains this text.' },
      limit: { type: 'integer', description: `Rows to return, at most ${MAX_LIST} (default 15).` },
    },
    output: stringOutput,
    async execute({ query, directory, limit }, exec) {
      assertActive(exec);
      const self = exec.agent?.id;
      const all = fail(await controller().list({}, exec.signal)).items
        .filter(item => item.origin !== 'subagent' && item.origin !== 'side' && !item.blank && item.sessionId !== self);
      const snippets = new Map();
      if (query?.trim()) {
        const hits = await controller().search({ query: query.trim() }, exec.signal).catch(() => ({ items: [] }));
        for (const hit of hits.items ?? []) snippets.set(hit.sessionId, hit.snippet);
      }
      const needle = query?.trim().toLowerCase();
      const rows = all.filter(item => {
        if (directory && !(item.cwd ?? '').includes(directory)) return false;
        if (!needle) return true;
        return snippets.has(item.sessionId) || `${titleOf(item) ?? ''} ${item.cwd ?? ''}`.toLowerCase().includes(needle);
      }).slice(0, Math.min(Math.max(limit ?? 15, 1), MAX_LIST));
      if (!rows.length) return needle ? `No session matches "${query}".` : 'No sessions.';
      return rows.map(item => [
        `- ${item.sessionId}`,
        `  directory: ${item.cwd ?? '(none)'}`,
        `  title: ${titleOf(item) ?? '(untitled)'}`,
        `  last activity: ${when(item.updatedAt)}${item.running ? ' (running now)' : ''}`,
        ...snippets.has(item.sessionId) ? [`  match: ${snippets.get(item.sessionId)}`] : [],
      ].join('\n')).join('\n');
    },
  }));

  ctx.tools.register(defineTool({
    name: 'session_start',
    description: 'Start a new session in a directory with a first message, for work that deserves its own session (a project task, a long job). Returns its id; follow up with session_wait. Without `directory`, a fresh folder is made under your own workspace.',
    parameters: {
      message: { type: 'string', required: true, description: 'The task for the new session, self-contained: it does not see this conversation.' },
      directory: { type: 'string', description: 'Absolute path of an existing project directory. Omit for a new scratch folder in your workspace.' },
      folder_name: { type: 'string', description: 'Name of the scratch folder when `directory` is omitted (letters, digits, dashes).' },
    },
    output: stringOutput,
    async execute({ message, directory, folder_name }, exec) {
      assertActive(exec);
      if (!message?.trim()) throw new Error('message must contain text.');
      let cwd = directory;
      if (cwd === undefined) {
        const slug = (folder_name ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'job';
        cwd = join(config.jobsRoot ?? join(cwdOf(exec), 'jobs'), `${new Date().toISOString().slice(0, 10)}-${slug}-${crypto.randomUUID().slice(0, 4)}`);
        await mkdir(cwd, { recursive: true });
      } else if (!isAbsolute(cwd)) throw new Error('directory must be an absolute path.');
      const created = fail(await controller().create({ cwd }));
      fail(await controller().prompt({ requestId: crypto.randomUUID(), sessionId: created.sessionId, mode: 'queue',
        content: [{ type: 'text', text: message }] }, exec.signal));
      return `Started session ${created.sessionId} in ${cwd}. Use session_wait to collect its answer.`;
    },
  }));

  ctx.tools.register(defineTool({
    name: 'session_wait',
    description: 'Wait until a session finishes its turn (or asks for input) and return its latest answer. Use after session_start or session_send_message. Returns early on timeout with the state so far; call again to keep waiting.',
    parameters: {
      session_id: { type: 'string', required: true, description: 'The session to wait for.' },
      timeout_seconds: { type: 'integer', description: `How long to wait, at most ${MAX_WAIT_S} (default 120).` },
    },
    output: stringOutput,
    async execute({ session_id, timeout_seconds }, exec) {
      assertActive(exec);
      const timeoutMs = Math.min(Math.max(timeout_seconds ?? 120, 1), MAX_WAIT_S) * 1000;
      const wait = () => controller().wait({ sessionId: session_id, timeoutMs, maxMessages: 1 }, exec.signal).then(fail);
      let result = await wait();
      // A message just sent to an idle session may not have started its turn yet, so an
      // immediate "idle" can be the state before the turn: look again once after a moment.
      if (result.reason === 'idle') {
        await new Promise(resolve => setTimeout(resolve, 1500));
        assertActive(exec);
        result = await wait();
      }
      const latest = result.output?.records?.[0];
      const answer = latest ? textOf(latest) : '';
      const status = { idle: 'finished its turn', 'input-required': 'is waiting for input (an approval or question in its own session)', timeout: 'is still working' }[result.reason] ?? result.reason;
      return `Session ${session_id} ${status}.\n${answer ? `Latest answer:\n${answer}` : 'No answer yet.'}`;
    },
  }));
}
