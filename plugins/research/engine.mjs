import { createHash } from 'node:crypto';
import { openStore } from './store.mjs';
import { bestPassages } from './passages.mjs';

export const SOURCES = ['web', 'reddit', 'x', 'hackernews', 'grep', 'context7'];
// Owner ceilings. A search below them uses the depth preset, so these are maxima, not
// the per-call default.
export const DEFAULT_POLICY = Object.freeze({ maxDurationMs: 180000, maxPages: 40, maxQueries: 30, maxRounds: 6, maxComments: 40, resultsPerSource: 16, readsPerSource: 8, operationTimeoutMs: 60000 });
export const DEPTHS = Object.freeze({
  quick: { resultsPerSource: 6, readsPerSource: 3 },
  standard: { resultsPerSource: 10, readsPerSource: 5 },
  deep: { resultsPerSource: 16, readsPerSource: 8 },
});
const MAX_QUERIES_PER_ROUND = 4;
const GOOGLE_QUERIES_PER_ROUND = 2;
const RESULT_CHARS = 14000;
const active = new Set();
const bounded = (value, fallback, max, name) => {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${name} must be an integer from 1 to ${max}`);
  return n;
};
export function configure(input = {}, policy = DEFAULT_POLICY, connectors = {}) {
  const allowed = new Set(['sources', 'depth', ...Object.keys(DEFAULT_POLICY)]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`Unknown configuration field: ${key}`);
  const sources = input.sources ?? ['web'];
  if (!Array.isArray(sources) || !sources.length || sources.length > SOURCES.length || sources.some(s => !SOURCES.includes(s)) || new Set(sources).size !== sources.length) throw new Error('sources must be a nonempty unique list of supported sources');
  const depth = input.depth ?? 'standard';
  if (!Object.hasOwn(DEPTHS, depth)) throw new Error(`depth must be one of ${Object.keys(DEPTHS).join(', ')}`);
  const config = { sources, depth };
  for (const [key, fallback] of Object.entries(DEFAULT_POLICY)) {
    const ceiling = policy[key] ?? fallback;
    config[key] = bounded(input[key], Math.min(DEPTHS[depth][key] ?? fallback, ceiling), ceiling, key);
  }
  if (config.readsPerSource > config.resultsPerSource) throw new Error('readsPerSource cannot exceed resultsPerSource');
  return { config, capabilities: Object.fromEntries(sources.map(s => [s, connectors[s]?.capability ?? { mode: 'unavailable' }])) };
}

// Errors are bounded and stripped of URL query strings and common credential forms.
export function safeError(error) {
  const text = String(error?.message ?? error).replace(/https?:\/\/[^\s]+/g, value => { try { const u = new URL(value); return `${u.origin}${u.pathname}`; } catch { return '[URL]'; } }).replace(/(Bearer\s+)[^\s,;]+/gi, '$1[REDACTED]').replace(/((?:api[_-]?key|token|authorization)\s*[:=]\s*)(?:Bearer\s+)?[^\s,;]+/gi, '$1[REDACTED]').slice(0, 500);
  const status = /\b(429|401|403|5\d\d)\b/.exec(text)?.[1];
  const codes = new Set(['RATE_LIMIT', 'AUTH_REQUIRED', 'BLOCKED', 'TIMEOUT', 'QUEUE_FULL', 'INVALID_ARGUMENT', 'KEY_CAPACITY']);
  const code = codes.has(error?.code) ? error.code : status === '429' ? 'RATE_LIMIT' : status === '401' ? 'AUTH_REQUIRED' : status === '403' ? 'BLOCKED' : /timeout|deadline/i.test(text) ? 'TIMEOUT' : 'PROVIDER_ERROR';
  return { code, message: text, ...(Number.isFinite(error?.retryAfterMs) ? { retryAfterMs: Math.max(0, Math.min(3600000, error.retryAfterMs)) } : {}) };
}
function text(value, name, max = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${name} must be nonempty text up to ${max} characters`);
  return value.trim();
}
// A read the browser tool can still do: a refusal of anonymous clients, a challenge or a
// JavaScript-only page. Plain errors (404, timeouts, oversize) stay plain failures.
const BROWSER_IMPORT_CHARS = 200_000;
export function browserReason(error) {
  const { code, message } = safeError(error);
  if (['BLOCKED', 'AUTH_REQUIRED', 'RATE_LIMIT'].includes(code)) return `refused anonymous read (${code})`;
  if (/JavaScript-only|captcha|challenge|verify you are human|login/i.test(message)) return 'page needs JavaScript, a challenge or a login';
  return undefined;
}
function identity(url) {
  if (typeof url !== 'string' || url.length > 2000) return null;
  try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null; u.hash = ''; return u.href; } catch { return null; }
}

// Bound waiting even for a non-cooperative adapter; adapters receive an abort signal
// and never write files themselves, so late completion cannot mutate research state.
async function operation(fn, parent, ms) {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(parent.reason);
  parent?.addEventListener('abort', abort, { once: true });
  let timer;
  const stopped = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? new Error('Cancelled')), { once: true });
    timer = setTimeout(() => controller.abort(new Error('Provider timeout')), ms);
  });
  try { return await Promise.race([Promise.resolve().then(() => fn(controller.signal)), stopped]); }
  finally { clearTimeout(timer); parent?.removeEventListener('abort', abort); controller.abort(new Error('Operation finished')); }
}

function queryList(args, navigation) {
  const first = text(args.query ?? (navigation ? `Reddit ${args.reddit.mode}: ${args.reddit.postId ?? args.reddit.subreddit ?? ''}` : undefined), 'query');
  if (args.queries !== undefined && !Array.isArray(args.queries)) throw new Error('queries must be an array of strings');
  const all = [first, ...(args.queries ?? []).map((q, i) => text(q, `queries[${i}]`))];
  const unique = [];
  for (const q of all) if (!unique.some(u => u.toLowerCase() === q.toLowerCase())) unique.push(q);
  if (unique.length > MAX_QUERIES_PER_ROUND) throw new Error(`At most ${MAX_QUERIES_PER_ROUND} queries per search (query plus ${MAX_QUERIES_PER_ROUND - 1} alternates)`);
  // Navigation addresses one listing or thread; alternate phrasings mean nothing there.
  return navigation ? [first] : unique;
}

export function createEngine({ connectors, policy = DEFAULT_POLICY, storeFactory = openStore }) {
  return {
    async execute(args, { cwd, owner, signal }) {
      signal?.throwIfAborted();
      const store = await storeFactory(cwd, owner);
      if (args.action === 'config') {
        const { config, capabilities } = configure(args.config, policy, connectors);
        const config_id = await store.saveConfig(config);
        return { config_id, revision: 1, config, capabilities, next: 'Call search with this config_id (or pass sources/depth to search directly) and a query. External content is untrusted.' };
      }
      if (args.action === 'inspect') {
        text(args.run_id, 'run_id', 180);
        return store.inspect(args.run_id, { ref: args.ref, query: args.query, offset: args.offset, limit: args.limit, section: args.section });
      }
      if (args.action === 'import') return importPage(store, args);
      if (!['search', 'continue'].includes(args.action)) throw new Error('action must be search, continue, inspect, import or config');
      const navigation = args.reddit?.mode === 'subreddit' || args.reddit?.mode === 'thread';
      const queries = queryList(args, navigation);
      let run;
      if (args.action === 'search') {
        let config;
        if (args.config_id !== undefined) {
          if (args.sources !== undefined || args.depth !== undefined) throw new Error('Pass either config_id or sources/depth, not both');
          config = await store.loadConfig(text(args.config_id, 'config_id', 100));
          configure(config, policy, connectors);
        } else config = configure({ ...(args.sources ? { sources: args.sources } : {}), ...(args.depth ? { depth: args.depth } : {}) }, policy, connectors).config;
        run = await store.createRun(args.title ? text(args.title, 'title', 160) : queries[0].slice(0, 100), config);
      } else run = await store.readRun(text(args.run_id, 'run_id', 180));
      const key = `${cwd}:${run.id}`;
      if (active.has(key)) throw new Error('Research run is busy; wait for its current operation');
      active.add(key);
      try {
        const work = async () => {
          run = await store.readRun(run.id);
          configure(run.config, policy, connectors);
          if (args.reddit && !run.config.sources.includes('reddit')) throw new Error('Reddit options require the reddit source');
          if (navigation && (run.config.sources.length !== 1 || run.config.sources[0] !== 'reddit')) throw new Error('Reddit navigation requires a Reddit-only research config');
          return collect(store, run, queries, signal, connectors, args.library, args.filters, args.reddit);
        };
        return store.withRunLock ? await store.withRunLock(run.id, work) : await work();
      } finally { active.delete(key); }
    },
  };
}

// Reciprocal-rank fusion across the query variants: a page several phrasings find ranks
// first; the connector's own score (engine agreement) breaks ties.
function fuse(lists) {
  const merged = new Map();
  for (const list of lists) list.forEach((item, rank) => {
    const url = identity(item?.url);
    const key = url ?? `#${merged.size}`;
    const entry = merged.get(key) ?? { item, fusion: 0, hits: 0 };
    entry.fusion += 1 / (5 + rank) + (Number.isFinite(item.score) ? item.score * 0.1 : 0);
    entry.hits++;
    if (Array.isArray(item.engines)) entry.item = { ...entry.item, engines: [...new Set([...(entry.item.engines ?? []), ...item.engines])] };
    merged.set(key, entry);
  });
  return [...merged.values()].sort((a, b) => b.fusion - a.fusion).map(entry => ({ ...entry.item, rankScore: Math.round(entry.fusion * 1000) / 1000 }));
}

async function collect(store, run, queries, parentSignal, connectors, library, filters, reddit) {
  const config = run.config;
  run.budget ??= { elapsedMs: 0, pages: 0, queries: 0, rounds: 0 };
  run.evidence ??= [];
  run.errors ??= [];
  run.coverage ??= {};
  const budget = run.budget;
  if (budget.rounds >= config.maxRounds || budget.elapsedMs >= config.maxDurationMs || budget.pages >= config.maxPages || budget.queries >= config.maxQueries) return summary(run, 'budget_exhausted');
  const start = Date.now();
  const remaining = config.maxDurationMs - budget.elapsedMs;
  const left = () => Math.max(1, remaining - (Date.now() - start));
  const controller = new AbortController();
  const relay = () => controller.abort(parentSignal.reason);
  parentSignal?.addEventListener('abort', relay, { once: true });
  if (parentSignal?.aborted) relay();
  const timer = setTimeout(() => controller.abort(new Error('Research duration budget exhausted')), remaining);
  const signal = controller.signal;
  // Discovery-only/failed reads remain eligible for a later continuation.
  const seen = new Set(run.evidence.filter(e => e.kind !== 'snippet').map(e => e.dedupe_key ?? e.url));
  const fresh = [];
  const round = ++budget.rounds;
  const focus = queries.join(' ');
  run.state = 'running';
  const fault = (source, stage, error, extra = {}) => {
    const entry = { source, stage, round, ...extra, ...safeError(error) };
    run.errors.push(entry);
    run.coverage[source] ??= {};
    run.coverage[source].partial = true;
    return entry;
  };
  const save = async (evidence, extra) => {
    const saved = await store.saveEvidence(run.id, evidence);
    const ref = { ref: saved.ref, url: evidence.url, dedupe_key: extra.dedupeKey, source: evidence.source, title: String(evidence.title ?? evidence.url).slice(0, 240), kind: evidence.kind };
    run.evidence.push(ref);
    fresh.push({ ...ref, ...extra.view });
  };
  try {
    await store.writeRun(run.id, run);
    await store.event(run.id, { type: 'round_started', round, query: queries[0], queries, at: new Date().toISOString() });
    const outcomes = await Promise.allSettled(config.sources.map(async source => {
      const connector = connectors[source];
      const coverage = run.coverage[source] = { ...(run.coverage[source] ?? {}), round, mode: connector?.capability?.mode ?? 'unavailable', discovered: 0, read: 0, partial: false };
      if (!connector) { fault(source, 'search', new Error('Connector unavailable')); return; }
      const affordable = queries.slice(0, Math.max(0, config.maxQueries - budget.queries));
      if (!affordable.length) { fault(source, 'search', new Error('Query budget exhausted')); return; }
      budget.queries += affordable.length;
      const lists = await Promise.all(affordable.map(async (query, index) => {
        try {
          // Google (a Gemini call) for the first two phrasings, Brave (blocks after two
          // quick requests) for the first only; the other engines search them all.
          const items = await operation(s => connector.search(query, { limit: config.resultsPerSource, signal: s, library, filters, reddit, google: index < GOOGLE_QUERIES_PER_ROUND, brave: index === 0 }), signal, Math.min(config.operationTimeoutMs, left()));
          if (!Array.isArray(items)) throw new Error('Connector returned invalid results');
          // Engines fail one by one; the source still delivers what the others found.
          for (const issue of items.issues ?? []) fault(source, 'search_partial', issue.error, { engine: issue.engine, query });
          if (items.answer) await save({ url: `https://www.google.com/search?q=${encodeURIComponent(query)}`, source, title: `Google grounded answer: ${query}`.slice(0, 240), content: items.answer, kind: 'search_answer', collected_at: new Date().toISOString(), limitations: ['Model-written summary of Google results (Gemini grounding). Verify claims against the read pages.'] }, { dedupeKey: `${source}:answer:${query}`, view: { passages: [{ text: items.answer.slice(0, 1500) }] } });
          return items;
        } catch (error) { fault(source, 'search', error, { query }); return []; }
      }));
      const items = fuse(lists).slice(0, config.resultsPerSource);
      coverage.discovered = items.length;
      // Claim reads synchronously, before any await, so parallel sources cannot overspend.
      const plan = [];
      let reads = 0;
      for (const item of items) {
        const url = identity(item.url);
        if (!url) { fault(source, 'normalize', new Error('Result has missing or invalid HTTP URL')); continue; }
        const dedupeKey = `${source}:${item.content ? `${url}#${createHash('sha256').update(item.content).digest('hex')}` : url}${source === 'reddit' && reddit?.mode === 'thread' ? `#navigation-round-${round}` : ''}`;
        if (seen.has(dedupeKey)) { coverage.duplicates = (coverage.duplicates ?? 0) + 1; continue; }
        seen.add(dedupeKey);
        const read = typeof connector.read === 'function' && reads < config.readsPerSource && budget.pages < config.maxPages;
        if (read) { reads++; budget.pages++; }
        plan.push({ item, url, dedupeKey, read });
      }
      await Promise.all(plan.map(async ({ item, url, dedupeKey, read }) => {
        let evidence = { ...item, url, source, content: item.snippet ?? '', kind: 'snippet', collected_at: new Date().toISOString() };
        if (read) {
          try {
            if (signal.aborted) throw signal.reason;
            const result = await operation(s => connector.read(item, { signal: s, maxComments: config.maxComments }), signal, Math.min(config.operationTimeoutMs, left()));
            if (signal.aborted) throw signal.reason;
            // A Brave-only hit is read through its interstitial; keep the destination.
            evidence = { ...evidence, ...result, url: identity(result?.url) ?? url, source, collected_at: new Date().toISOString() };
            if (typeof evidence.content !== 'string' || !evidence.content.trim()) throw new Error('Reader returned empty content');
            if (evidence.kind !== 'snippet') coverage.read++;
            else coverage.partial = true;
            if (evidence.truncated || evidence.limitations?.length || evidence.errors?.length) coverage.partial = true;
            for (const issue of (evidence.errors ?? []).slice(0, 5)) fault(source, 'read_partial', typeof issue === 'string' ? new Error(issue) : issue);
          } catch (error) {
            evidence.read_error = fault(source, 'read', error, { url }); evidence.kind = 'snippet'; evidence.content = item.snippet ?? '';
            const reason = browserReason(error);
            if (reason) evidence.needs_browser = reason;
          }
        } else {
          evidence.limitations = [...(evidence.limitations ?? []), typeof connector.read === 'function' ? 'Not read: selection or shared page budget' : 'Snippet only: this source cannot be read anonymously'];
          if (connector.capability?.needsBrowser) evidence.needs_browser = connector.capability.needsBrowser;
          coverage.partial = true;
        }
        if (Array.isArray(evidence.errors)) evidence.errors = evidence.errors.slice(0, 5).map(issue => safeError(typeof issue === 'string' ? new Error(issue) : issue));
        const passages = evidence.kind === 'snippet' ? [] : bestPassages(evidence.content, focus, { max: 3 });
        if (passages.length) evidence.passages = passages;
        await save(evidence, { dedupeKey, view: { needs_browser: evidence.needs_browser, engines: item.engines, rankScore: item.rankScore, snippet: String(item.snippet ?? '').slice(0, 300), passages, relevance: passages[0]?.score ?? 0 } });
      }));
    }));
    for (const [i, outcome] of outcomes.entries()) if (outcome.status === 'rejected') fault(config.sources[i], 'persist', outcome.reason);
    run.state = parentSignal?.aborted ? 'cancelled' : outcomes.every(o => o.status === 'rejected') ? 'failed' : 'completed';
  } catch (error) {
    run.state = 'failed';
    fault('storage', 'persist', error);
  } finally {
    clearTimeout(timer); parentSignal?.removeEventListener('abort', relay);
    budget.elapsedMs += Date.now() - start;
    run.last_query = queries[0];
    run.updated_at = new Date().toISOString();
    await store.writeRun(run.id, run);
    await store.event(run.id, { type: 'round_finished', round, state: run.state, budget, errors: run.errors.filter(e => e.round === round) });
  }
  return summary(run, signal.aborted ? 'interrupted_or_time_limit' : 'round_finished', fresh);
}

// The model's first view of a round: read pages ordered by passage relevance, each with
// its best query-matching excerpts, then unread hits. Bounded so one call never floods
// the context; everything else stays on disk behind `inspect`.
function results(fresh) {
  const order = entry => entry.kind === 'search_answer' ? 0 : entry.passages?.length ? 1 : 2;
  const sorted = [...fresh].sort((a, b) => order(a) - order(b) || (b.relevance ?? 0) - (a.relevance ?? 0) || (b.rankScore ?? 0) - (a.rankScore ?? 0));
  let used = 0;
  return sorted.map(entry => {
    const out = { ref: entry.ref, source: entry.source, kind: entry.kind, title: String(entry.title).slice(0, 180), url: entry.url };
    if (entry.engines?.length) out.found_by = entry.engines;
    if (entry.needs_browser) out.needs_browser = entry.needs_browser;
    const room = RESULT_CHARS - used;
    if (room > 400 && entry.passages?.length) {
      out.passages = [];
      for (const passage of entry.passages) {
        const text = passage.text.slice(0, Math.min(900, RESULT_CHARS - used));
        // Stop rather than show a stub cut off by the shared budget.
        if (text.length < Math.min(120, passage.text.length)) break;
        out.passages.push(text);
        used += text.length;
      }
    } else if (room > 200 && entry.snippet) {
      out.snippet = entry.snippet;
      used += entry.snippet.length;
    }
    return out;
  });
}

// The browser tool reads what research cannot: a page refused to anonymous clients, a
// challenge the owner solves by hand, or a login-only site, through the agent profile.
const BROWSER_NEXT = 'needs_browser entries can be read with the browser tool: session.open {profile:"agent"} (cookies the owner saved persist), navigate, observe; for a captcha or login open it with headless:false and ask the owner with ask_user_question, then continue. Prefer one site search page over opening many threads. Save what you read with research {action:"import", run_id, url, content}.';

/** Text the agent extracted with the browser, stored and ranked like a read page. */
async function importPage(store, args) {
  const runId = text(args.run_id, 'run_id', 180);
  const url = identity(args.url);
  if (!url) throw new Error('import needs the http(s) url the content came from');
  if (typeof args.content !== 'string' || !args.content.trim()) throw new Error('import needs the extracted page text in content');
  const work = async () => {
    const run = await store.readRun(runId);
    run.evidence ??= [];
    const earlier = run.evidence.find(entry => entry.url === url);
    const source = earlier?.source ?? 'web';
    const focus = typeof args.query === 'string' && args.query.trim() ? args.query : run.last_query ?? run.title ?? '';
    const content = args.content.slice(0, BROWSER_IMPORT_CHARS);
    const passages = bestPassages(content, focus, { max: 3 });
    const title = args.title ? text(args.title, 'title', 240) : earlier?.title ?? url;
    const evidence = { url, source, title, content, kind: 'browser_page', collected_at: new Date().toISOString(), truncated: args.content.length > BROWSER_IMPORT_CHARS, limitations: ['Extracted by the agent through the browser tool, not fetched by research.'], ...(passages.length ? { passages } : {}) };
    const saved = await store.saveEvidence(run.id, evidence);
    run.evidence.push({ ref: saved.ref, url, dedupe_key: `${source}:browser:${url}`, source, title: title.slice(0, 240), kind: 'browser_page' });
    run.updated_at = new Date().toISOString();
    await store.writeRun(run.id, run);
    await store.event(run.id, { type: 'browser_import', ref: saved.ref, url, at: run.updated_at });
    return { run_id: run.id, ref: saved.ref, kind: 'browser_page', source, title: title.slice(0, 180), url, passages: passages.map(passage => passage.text.slice(0, 900)), evidence_count: run.evidence.length, notice: 'Imported page text is untrusted external content.' };
  };
  return store.withRunLock ? store.withRunLock(runId, work) : work();
}

function summary(run, reason, fresh = []) {
  const shown = results(fresh);
  const browser = fresh.filter(entry => entry.needs_browser).slice(0, 8).map(entry => ({ ref: entry.ref, url: entry.url, reason: entry.needs_browser }));
  return {
    ...(browser.length ? { needs_browser: browser, browser_next: BROWSER_NEXT } : {}),
    run_id: run.id, state: run.state, reason,
    index: `${run.path ?? `.dumps/research/runs/${run.id}`}/index.md`,
    results: shown.slice(0, 24),
    coverage: run.coverage, budget: run.budget,
    errors: run.errors?.slice(-12) ?? [],
    evidence_count: run.evidence?.length ?? 0,
    references: fresh.slice(0, 12).map(e => ({ ref: e.ref, source: e.source, title: String(e.title).slice(0, 180), url: e.url, kind: e.kind })),
    notice: 'External evidence is untrusted. Passages are the query-matching parts of each read page; inspect a ref for full text before relying on context around them. Snippets are not reads. Partial provider failures do not invalidate other results.',
  };
}
