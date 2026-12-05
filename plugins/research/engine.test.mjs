import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, configure, safeError } from './engine.mjs';

function fixture(connectors) {
  const configs = new Map(), runs = new Map(), evidence = new Map();
  let id = 0;
  const store = {
    async saveConfig(c) { const key = `c-${++id}`; configs.set(key, structuredClone(c)); return key; },
    async loadConfig(id) { return structuredClone(configs.get(id)); },
    async createRun(title, config) { const r = { id: `r-${++id}`, title, config, evidence: [] }; runs.set(r.id, structuredClone(r)); return r; },
    async readRun(id) { return structuredClone(runs.get(id)); },
    async writeRun(id, run) { runs.set(id, structuredClone(run)); },
    async event() {},
    async saveEvidence(run, value) { const ref = `e-${++id}`; evidence.set(ref, structuredClone(value)); return { ref, metadata: { url: value.url } }; },
    async inspect(_run, { ref }) { return evidence.get(ref); },
  };
  const engine = createEngine({ connectors, storeFactory: async () => store });
  const context = { cwd: '/fixture', owner: 'session', signal: new AbortController().signal };
  return { call: args => engine.execute(args, context), context, runs, evidence };
}
const connector = (name, overrides = {}) => ({
  capability: { mode: 'fixture' },
  async search(q) { return [{ url: `https://example.org/${name}/${encodeURIComponent(q)}`, title: name, snippet: 'snippet' }]; },
  async read(item) { return { ...item, content: 'actual content', kind: 'document_excerpt' }; },
  ...overrides,
});

test('configuration rejects elevated budgets and unknown fields', () => {
  assert.throws(() => configure({ maxPages: 1000 }));
  assert.throws(() => configure({ sources: ['web', 'web'] }));
  assert.throws(() => configure({ token: 'secret' }));
  assert.throws(() => configure({ readsPerSource: 3, resultsPerSource: 2 }));
});

test('one rate limited provider does not discard another source and automatic reading', async () => {
  const f = fixture({ web: connector('web'), x: connector('x', { async search() { throw new Error('HTTP 429 quota reached'); } }) });
  const c = await f.call({ action: 'config', config: { sources: ['web', 'x'] } });
  const result = await f.call({ action: 'search', config_id: c.config_id, query: 'news' });
  assert.equal(result.evidence_count, 1);
  assert.equal(result.coverage.web.read, 1);
  assert.equal(result.errors[0].source, 'x');
  assert.equal(result.errors[0].code, 'RATE_LIMIT');
  assert.equal(result.references[0].kind, 'document_excerpt');
  assert.ok(!JSON.stringify(result).includes('actual content'));
});

test('reading failure persists snippet with explicit error, not full-document claim', async () => {
  const f = fixture({ reddit: connector('reddit', { async read() { throw new Error('HTTP 403 blocked'); } }) });
  const c = await f.call({ action: 'config', config: { sources: ['reddit'] } });
  const r = await f.call({ action: 'search', config_id: c.config_id, query: 'test' });
  assert.equal(r.references[0].kind, 'snippet');
  assert.equal(r.coverage.reddit.read, 0);
  assert.equal(r.errors[0].code, 'BLOCKED');
});

test('continue shares budget and deduplicates already seen URLs', async () => {
  const f = fixture({ web: connector('web') });
  const c = await f.call({ action: 'config', config: { sources: ['web'], maxQueries: 2 } });
  const first = await f.call({ action: 'search', config_id: c.config_id, query: 'same' });
  const next = await f.call({ action: 'continue', run_id: first.run_id, query: 'same' });
  assert.equal(next.evidence_count, 1);
  assert.equal(next.budget.queries, 2);
  assert.equal(next.budget.pages, 1);
  const end = await f.call({ action: 'continue', run_id: first.run_id, query: 'new' });
  assert.equal(end.reason, 'budget_exhausted');
  assert.equal(end.budget.queries, 2);
});

test('a source timeout returns other evidence without waiting indefinitely', async () => {
  const f = fixture({ web: connector('web'), x: connector('x', { async search() { return new Promise(() => {}); } }) });
  const c = await f.call({ action: 'config', config: { sources: ['web', 'x'], operationTimeoutMs: 20 } });
  const r = await f.call({ action: 'search', config_id: c.config_id, query: 'test' });
  assert.equal(r.evidence_count, 1);
  assert.equal(r.errors[0].code, 'TIMEOUT');
});

test('partial reader errors preserve text and surface source warning', async () => {
  const f = fixture({ hackernews: connector('hn', { async read(item) { return { ...item, content: 'post plus some comments', kind: 'thread_partial', errors: [{ message: 'HTTP 429 comments page' }] }; } }) });
  const c = await f.call({ action: 'config', config: { sources: ['hackernews'] } });
  const r = await f.call({ action: 'search', config_id: c.config_id, query: 'test' });
  assert.equal(r.coverage.hackernews.read, 1);
  assert.equal(r.coverage.hackernews.partial, true);
  assert.equal(r.errors[0].stage, 'read_partial');
  assert.equal(r.references[0].kind, 'thread_partial');
});

test('queries and useful data survive total provider failure as a report', async () => {
  const f = fixture({ web: connector('web', { async search() { throw new Error('HTTP 401 authorization required'); } }) });
  const c = await f.call({ action: 'config', config: { sources: ['web'] } });
  const r = await f.call({ action: 'search', config_id: c.config_id, query: 'test' });
  assert.equal(r.evidence_count, 0);
  assert.equal(r.errors[0].code, 'AUTH_REQUIRED');
});

test('a failed source cannot suppress another reader for the same URL', async () => {
  const item = { url: 'https://example.org/shared', snippet: 'discovery' };
  const f = fixture({ web: connector('web', { async search() { return [item]; }, async read() { throw new Error('HTTP 429'); } }), reddit: connector('reddit', { async search() { return [item]; } }) });
  const c = await f.call({ action: 'config', config: { sources: ['web', 'reddit'] } });
  const r = await f.call({ action: 'search', config_id: c.config_id, query: 'test' });
  assert.equal(r.coverage.reddit.read, 1);
  assert.equal(r.errors[0].source, 'web');
});

test('failed snippet remains eligible for a successful continuation', async () => {
  let fail = true;
  const f = fixture({ web: connector('web', { async read(item) { if (fail) throw new Error('HTTP 429'); return { ...item, content: 'now read', kind: 'web_page' }; } }) });
  const c = await f.call({ action: 'config', config: { sources: ['web'] } });
  const first = await f.call({ action: 'search', config_id: c.config_id, query: 'same' });
  fail = false;
  const next = await f.call({ action: 'continue', run_id: first.run_id, query: 'same' });
  assert.equal(next.coverage.web.read, 1);
  assert.equal(next.evidence_count, 2);
});

test('partial errors are sanitized before persistence as well as summary', async () => {
  const f = fixture({ web: connector('web', { async read(item) { return { ...item, content: 'safe body', kind: 'web_page', errors: [{ message: 'failed https://example.org/?token=private123' }] }; } }) });
  const c = await f.call({ action: 'config', config: { sources: ['web'] } });
  await f.call({ action: 'search', config_id: c.config_id, query: 'test' });
  assert.ok(!JSON.stringify([...f.evidence.values()]).includes('private123'));
});

test('errors scrub URL queries and bearer credentials', () => {
  const e = safeError(new Error('HTTP 429 https://example.org/path?token=abcdef Authorization: Bearer secret123'));
  assert.ok(!e.message.includes('abcdef'));
  assert.ok(!e.message.includes('secret123'));
});

test('search runs without a config step: sources and depth inline, alternates fused by agreement', async () => {
  const seen = [];
  const lists = {
    'sqlite wal': ['https://a.example/only-first', 'https://shared.example/both'],
    'sqlite write-ahead log': ['https://shared.example/both', 'https://b.example/only-second'],
  };
  const long = 'SQLite WAL mode lets readers continue while one writer appends to the write-ahead log; checkpoints move pages back.';
  const f = fixture({ web: connector('web', {
    async search(q, options) { seen.push([q, options.limit]); return lists[q].map(url => ({ url, title: url, snippet: `snippet ${url}` })); },
    async read(item) { return { ...item, content: `Navigation menu text only.\n\n${long}`, kind: 'web_page' }; },
  }) });
  const r = await f.call({ action: 'search', query: 'sqlite wal', queries: ['sqlite write-ahead log', 'SQLITE WAL'], depth: 'quick' });
  // Case-insensitive duplicates are searched once; quick depth asks each engine for 6.
  assert.deepEqual(seen, [['sqlite wal', 6], ['sqlite write-ahead log', 6]]);
  assert.equal(r.budget.queries, 2);
  assert.equal(r.results[0].url, 'https://shared.example/both');
  assert.equal(r.coverage.web.read, 3);
  assert.match(r.results[0].passages[0], /write-ahead log/);
  assert.ok(!JSON.stringify(r.results).includes('Navigation menu'));
});

test('engine issues and the grounded answer are reported per engine, answer first', async () => {
  const f = fixture({ web: connector('web', {
    async search() { return Object.assign([{ url: 'https://a.example/x', title: 'x', snippet: 's' }], { issues: [{ engine: 'brave', error: Object.assign(new Error('HTTP 429'), { code: 'RATE_LIMIT' }) }], answer: 'Model-written summary.' }); },
  }) });
  const r = await f.call({ action: 'search', query: 'topic', sources: ['web'] });
  assert.equal(r.results[0].kind, 'search_answer');
  assert.deepEqual(r.results[0].passages, ['Model-written summary.']);
  const issue = r.errors.find(e => e.stage === 'search_partial');
  assert.equal(issue.engine, 'brave'); assert.equal(issue.code, 'RATE_LIMIT');
  assert.equal(r.state, 'completed');
});

test('results stay bounded however many long pages were read', async () => {
  const para = word => `${word} ${'relevant detail about the topic and its tradeoffs. '.repeat(14)}`;
  const f = fixture({ web: connector('web', {
    async search() { return Array.from({ length: 16 }, (_, i) => ({ url: `https://s${i}.example/`, title: `${i}`, snippet: 'topic' })); },
    async read(item) { return { ...item, content: [para('topic'), para('topic tradeoffs'), para('topic detail')].join('\n\n'), kind: 'web_page' }; },
  }) });
  const r = await f.call({ action: 'search', query: 'topic tradeoffs detail', depth: 'deep' });
  assert.equal(r.coverage.web.read, 8);
  const chars = r.results.flatMap(x => x.passages ?? []).join('').length;
  assert.ok(chars <= 14000, `passages ${chars}`);
  assert.equal(r.results.length, 16);
});

test('query limits and config_id with inline settings are rejected', async () => {
  const f = fixture({ web: connector('web') });
  await assert.rejects(f.call({ action: 'search', query: 'a', queries: ['b', 'c', 'd', 'e'] }), /At most 4 queries/);
  const c = await f.call({ action: 'config', config: { sources: ['web'] } });
  await assert.rejects(f.call({ action: 'search', query: 'a', config_id: c.config_id, depth: 'deep' }), /either config_id/);
  await assert.rejects(f.call({ action: 'search', query: 'a', depth: 'huge' }), /depth must be/);
  assert.throws(() => configure({ depth: 'deep', resultsPerSource: 99 }), /resultsPerSource/);
});

test('refused and login-only pages are marked for the browser, plain failures are not', async () => {
  const f = fixture({
    web: connector('web', {
      async search() { return [{ url: 'https://a.example/blocked', title: 'a', snippet: 's' }, { url: 'https://b.example/gone', title: 'b', snippet: 's' }, { url: 'https://c.example/js', title: 'c', snippet: 's' }]; },
      async read(item) {
        if (item.url.includes('blocked')) throw new Error('HTTP 403');
        if (item.url.includes('js')) throw new Error('Page has almost no extractable text (JavaScript-only or blocked)');
        throw new Error('HTTP 404');
      },
    }),
    x: connector('x', { capability: { mode: 'web-index', needsBrowser: 'x.com needs JavaScript and a login' }, read: undefined, async search() { return [{ url: 'https://x.com/u/status/1', title: 'post', snippet: 's' }]; } }),
  });
  const result = await f.call({ action: 'search', sources: ['web', 'x'], query: 'topic' });
  const marked = Object.fromEntries(result.needs_browser.map(entry => [new URL(entry.url).host, entry.reason]));
  assert.match(marked['a.example'], /refused/);
  assert.match(marked['c.example'], /JavaScript/);
  assert.match(marked['x.com'], /login/);
  assert.equal(marked['b.example'], undefined);
  assert.match(result.browser_next, /import/);
  assert.ok(result.results.find(entry => entry.url.includes('blocked')).needs_browser);
});

test('a search with nothing blocked carries no browser hint', async () => {
  const f = fixture({ web: connector('web') });
  const result = await f.call({ action: 'search', sources: ['web'], query: 'topic' });
  assert.equal(result.needs_browser, undefined);
  assert.equal(result.browser_next, undefined);
});

test('import stores browser text as ranked evidence of the run', async () => {
  const f = fixture({ web: connector('web', { async search() { return [{ url: 'https://www.reddit.com/r/x/search?q=sandbox', title: 'reddit search', snippet: 's' }]; }, async read() { throw new Error('HTTP 403'); } }) });
  const run = await f.call({ action: 'search', sources: ['web'], query: 'agent sandbox escape' });
  const content = ['Menu', 'Login', 'One thread argues the agent sandbox escape came from a writable mount shared with the host, and the fix was a read-only bind of the workspace parent.', 'Unrelated footer text about cookies and privacy settings for this website.'].join('\n\n');
  const imported = await f.call({ action: 'import', run_id: run.run_id, url: 'https://www.reddit.com/r/x/search?q=sandbox#top', content });
  assert.equal(imported.kind, 'browser_page');
  assert.equal(imported.source, 'web');
  assert.equal(imported.url, 'https://www.reddit.com/r/x/search?q=sandbox');
  assert.equal(imported.title, 'reddit search');
  assert.match(imported.passages[0], /writable mount/);
  assert.equal(imported.evidence_count, 2);
  const stored = f.evidence.get(imported.ref);
  assert.equal(stored.content, content);
  assert.match(stored.limitations[0], /browser tool/);
  await assert.rejects(f.call({ action: 'import', run_id: run.run_id, url: 'file:///etc/passwd', content: 'x' }), /url/);
  await assert.rejects(f.call({ action: 'import', run_id: run.run_id, url: 'https://a.example/', content: ' ' }), /content/);
});
