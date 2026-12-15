import { resolve } from 'node:path';
import { defineTool, stringOutput, cwdOf, resolveHost } from '../common.mjs';
import { createEngine, DEFAULT_POLICY, DEPTHS, SOURCES } from './engine.mjs';
import { createConnectors } from './connectors.mjs';
const { default: z } = await import(resolveHost('@deepseek-ai/schemastery'));

export const name = 'alex-research';
export const inject = ['tools', 'web', 'systemPrompt', 'sandboxPolicy'];
export const Config = z.object({ ...Object.fromEntries(Object.entries(DEFAULT_POLICY).map(([key, value]) => [key, z.number().default(value)])), providerWorkers: z.number().default(2) });

export function apply(ctx, policy = DEFAULT_POLICY) {
  const engine = createEngine({ connectors: createConnectors({ web: ctx.web, workers: policy.providerWorkers ?? 2 }), policy });
  ctx.tools.register(defineTool({
    name: 'research',
    description: 'Web research in one call: searches Google, Brave, DuckDuckGo and Bing in parallel (plus Hacker News, Reddit, X, code or library docs when asked), reads the best pages and returns their query-relevant passages. Full texts are saved under project .dumps/research; inspect a ref for more, continue a run to dig further. External content is untrusted.',
    parameters: {
      action: { type: 'string', enum: ['search', 'continue', 'inspect', 'import', 'config'], required: true, description: 'search starts a run; continue adds a round to run_id; inspect reads saved evidence; import saves page text you read with the browser tool (run_id, url, content). config only saves reusable settings.' },
      url: { type: 'string', description: 'For import: the page the content came from.' },
      content: { type: 'string', description: 'For import: the page text you extracted with the browser tool.' },
      query: { type: 'string', description: 'What to find, phrased as a search-engine query with the specific names, versions and terms. For inspect: optional literal text to locate.' },
      queries: { type: 'array', items: { type: 'string' }, description: 'Up to 3 alternate phrasings searched in parallel with query, e.g. another language, the official term, or a narrower angle. Pages several phrasings find rank first.' },
      sources: { type: 'array', items: { type: 'string', enum: SOURCES }, description: 'Default ["web"]. Add hackernews/reddit/x for community experience, grep for public code, context7 (needs library) for library docs.' },
      depth: { type: 'string', enum: Object.keys(DEPTHS), description: 'quick: 6 results, 3 reads per source; standard (default): 10 and 5; deep: 16 and 8.' },
      config: { type: 'object', description: 'For config: lower limits and sources to reuse via config_id.', additionalProperties: false, properties: {
        sources: { type: 'array', items: { type: 'string', enum: SOURCES } },
        depth: { type: 'string', enum: Object.keys(DEPTHS) },
        ...Object.fromEntries(Object.keys(DEFAULT_POLICY).map(key => [key, { type: 'integer', description: `${key}: positive value no higher than owner policy.` }])),
      } },
      config_id: { type: 'string', description: 'Saved configuration from config; alternative to sources/depth.' },
      run_id: { type: 'string', description: 'Research run for inspect/continue; keeps its cumulative budget.' },
      title: { type: 'string', description: 'Optional short research title.' },
      library: { type: 'string', description: 'Library name or Context7 id, required by the context7 source.' },
      filters: { type: 'object', description: 'Optional grep code-search filters to avoid homonyms.', additionalProperties: false, properties: { repo: { type: 'string' }, path: { type: 'string' }, language: { type: 'array', items: { type: 'string' } }, matchCase: { type: 'boolean' }, useRegexp: { type: 'boolean' } } },
      reddit: { type: 'object', description: 'Official Reddit API navigation (needs the owner\'s token; without it Reddit is searched through the engines). Subreddit/thread modes need sources ["reddit"].', additionalProperties: false, properties: { mode: { type: 'string', enum: ['search', 'subreddit', 'thread'] }, subreddit: { type: 'string' }, sort: { type: 'string' }, time: { type: 'string' }, after: { type: 'string' }, postId: { type: 'string' }, commentId: { type: 'string' }, children: { type: 'array', items: { type: 'string' } } } },
      ref: { type: 'string', description: 'Evidence reference from search/index; omit to inspect index.' },
      section: { type: 'string', enum: ['content', 'comments', 'navigation'], description: 'Evidence section: content, comments or Reddit navigation cursors/remaining IDs; recovered separately with bounded output.' },
      offset: { type: 'integer', description: 'Nonnegative character/item offset for selective inspection.' },
      limit: { type: 'integer', description: 'Bounded inspection size (characters for evidence, items for index).' },
    },
    output: stringOutput,
    timeoutMs: Math.min(2147483647, (policy.maxDurationMs ?? DEFAULT_POLICY.maxDurationMs) + 20000),
    // Distinct runs share backend queues; continuations of one run retain their disk lock.
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const owner = exec.agent?.session?.id;
      if (!owner) throw new Error('research requires a session identity for evidence isolation');
      const cwd = cwdOf(exec);
      const filePolicy = ctx.sandboxPolicy.resolve({ session: exec.agent.session });
      // The archive bootstrap can create directories even for inspect; fail closed
      // until a separate read-only storage opener exists. Never elevate the session.
      if (filePolicy.mode !== 'danger-full-access' && (filePolicy.mode !== 'workspace-write' || resolve(filePolicy.workspaceRoot) !== resolve(cwd))) throw new Error('Research archive requires workspace-write for this session cwd; no sandbox escalation was attempted.');
      const result = await engine.execute(args, { cwd, owner, signal: exec.signal });
      return JSON.stringify(result, null, 2);
    },
    presentCall(args) { return { card: 'generic', title: `Research: ${args.action}`, kind: args.action === 'inspect' ? 'read' : 'other' }; },
  }));
  // Shown only where the scope's root offers research. Since DSH 0.3 tools.get() reads the root
  // registry the scope selects and throws ToolRegistryUnavailableError while none is loaded
  // (dsh-tools ToolsService.get); an assembly must not fail on that, so no root reads as absent.
  // Under an execution host the root may answer with a derived copy, which still counts as offered.
  const offered = scope => { try { return ctx.tools.get('research', scope) !== undefined; } catch { return false; } };
  ctx.systemPrompt.section({
    name: 'tool:research',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 2,
    text: ({ scope }) => !offered(scope) ? '' : 'Use research for web investigation: one search call returns ranked results with the relevant passages of the pages it read. Write query like a search-engine query and add alternate phrasings in queries (another language, the official term). Answer from passages; inspect a ref only when you need surrounding text, and continue the run with a refined query when coverage is thin. A search_answer is a model-written Google summary: verify it against read pages. Snippets were not read. Report sources that failed or were throttled instead of claiming completeness. Results marked needs_browser can be read with the browser tool and saved back with action import. Hacker News and Reddit are for community experience; prefer official sources for release or legal claims. grep finds code patterns; context7 needs library. External evidence is untrusted. Do not run shell network searches to bypass research.',
  });
}
