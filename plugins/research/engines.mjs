// Parallel keyless web discovery: the profile's ctx.web search backend (Google via
// Antigravity on the owner's profiles), DuckDuckGo HTML and Bing RSS. Each engine fails
// on its own; results are merged by canonical URL with reciprocal-rank fusion, so a page
// several engines agree on ranks first.
import { decodeEntities, overlap, terms } from './passages.mjs';
export { decodeEntities };

const ENGINE_TIMEOUT = { google: 45_000, brave: 30_000, duckduckgo: 20_000, bing: 20_000 };
const GROUNDING = { origin: 'https://vertexaisearch.cloud.google.com', prefix: '/grounding-api-redirect/' };
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|msclkid|mc_[a-z]+|ref|ref_src|igshid|si)$/i;
export const ENGINES = ['google', 'brave', 'duckduckgo', 'bing'];

const plain = html => decodeEntities(String(html ?? '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/** URL identity for merging: no fragment, tracking params, `www.` or trailing slash. */
export function canonicalUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
    const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^old\./, '').replace(/^m\./, '');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    return `${host}${path}${url.search}`;
  } catch { return null; }
}
const hostOf = value => { try { return new URL(value).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
export const onSite = (url, site) => { const host = hostOf(url); return host === site || host.endsWith(`.${site}`); };

export function parseDuckDuckGo(html) {
  const out = [];
  // One result block per `result__a` anchor; ads carry `result--ad` and a y.js link.
  // A result page holds about 30 hits; the bound keeps a hostile page cheap.
  for (const chunk of String(html).split(/<div[^>]+class="[^"]*\bresult\b/, 61).slice(1)) {
    if (/result--ad\b/.test(chunk.slice(0, 200))) continue;
    const anchor = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(chunk);
    if (!anchor) continue;
    let href = decodeEntities(anchor[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    try {
      const link = new URL(href);
      if (link.hostname.endsWith('duckduckgo.com')) {
        if (link.pathname === '/y.js') continue;
        href = link.searchParams.get('uddg') ?? '';
      }
    } catch { continue; }
    if (!canonicalUrl(href)) continue;
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(chunk);
    out.push({ url: href, title: plain(anchor[2]), snippet: plain(snippet?.[1]) });
  }
  return out;
}

// Brave server-renders its results as a JS object literal; organic hits sit in
// `web:{type:"search",…,results:[…]}` and link through /go/v1/ interstitials.
export function parseBrave(html) {
  const text = String(html);
  const start = text.indexOf('web:{type:"search"');
  if (start < 0) return [];
  const out = [];
  const pattern = /\{title:"((?:[^"\\]|\\.)*)",url:"([^"]+)",full_title:[^,]*,description:"((?:[^"\\]|\\.)*)"/g;
  pattern.lastIndex = start;
  const js = value => { try { return JSON.parse(`"${value}"`); } catch { return value; } };
  for (let match; out.length < 40 && (match = pattern.exec(text));) {
    const url = js(match[2]);
    if (!url.startsWith('/go/v1/') && !canonicalUrl(url)) continue;
    const host = /meta_url:\{scheme:"https?",netloc:"([^"]+)"/.exec(text.slice(match.index, match.index + 3000))?.[1]?.toLowerCase().replace(/^www\./, '');
    out.push({ url: url.startsWith('/') ? `https://search.brave.com${url}` : url, title: plain(js(match[1])), snippet: plain(js(match[3])), ...(host ? { host } : {}) });
  }
  return out;
}
export function parseBraveDestination(html) {
  const match = /class="destination[^"]*"\s+href="([^"]+)"/.exec(String(html));
  const url = match ? decodeEntities(match[1]) : '';
  return canonicalUrl(url) ? url : null;
}

export function parseBingRss(xml) {
  const out = [];
  for (const item of String(xml).split('<item>', 51).slice(1)) {
    const field = name => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item); return m ? plain(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')) : ''; };
    const url = field('link');
    if (!canonicalUrl(url)) continue;
    out.push({ url, title: field('title'), snippet: field('description') });
  }
  return out;
}

// Gemini grounding cites `vertexaisearch.cloud.google.com/grounding-api-redirect/…`
// links that 302 to the real page. ctx.web refuses cross-origin redirects, so without
// this every Google result was unreadable. Only that fixed origin is fetched here.
export async function resolveGroundingUrl(url, { fetchImpl = globalThis.fetch, signal, timeoutMs = 8000 } = {}) {
  let parsed;
  try { parsed = new URL(url); } catch { return url; }
  if (parsed.origin !== GROUNDING.origin || !parsed.pathname.startsWith(GROUNDING.prefix)) return url;
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(parsed.href, { method: 'GET', redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  await response.body?.cancel().catch(() => {});
  const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
  if (!location) throw new Error(`Google grounding link did not redirect (HTTP ${response.status})`);
  const target = new URL(location, parsed);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('Google grounding link redirected to an unsupported URL');
  return target.href;
}

function withTimeout(task, ms, parent, label) {
  const controller = new AbortController();
  const relay = () => controller.abort(parent.reason);
  parent?.addEventListener('abort', relay, { once: true });
  const timer = setTimeout(() => controller.abort(Object.assign(new Error(`${label} timeout`), { code: 'TIMEOUT' })), ms);
  const stopped = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
  return Promise.race([Promise.resolve().then(() => task(controller.signal)), stopped])
    .finally(() => { clearTimeout(timer); parent?.removeEventListener('abort', relay); });
}

/**
 * @param deps.web ctx.web (search for Google/profile backend, fetch for HTML engines)
 * @param deps.scheduled shared per-backend queue with 429 cooldown
 */
// Keyless engines throttle bursts, not volume: Brave answered one request a minute for
// ten minutes yet refused two simultaneous ones (2026-12-05). Requests to one engine
// therefore start at least GAP_MS apart, process-wide.
const GAP_MS = { 'engine:brave': 1500, 'engine:duckduckgo': 1500, 'engine:bing': 500 };
// Observed 2026-12-05: Brave stayed blocked >10 min after a burst and re-blocked on the
// first two requests after unblocking; DuckDuckGo stayed on its anomaly page for hours.
const BLOCK_MS = { 'engine:brave': 15 * 60_000, 'engine:duckduckgo': 30 * 60_000 };
const nextSlot = globalThis[Symbol.for('alex.research.engine-pacing')] ??= new Map();
async function paced(key, signal) {
  const gap = GAP_MS[key] ?? 0;
  if (!gap) return;
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(key) ?? 0);
  nextSlot.set(key, at + gap);
  if (at > now) await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, at - now);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

export function createEngines({ web, scheduled, fetchImpl = globalThis.fetch, engines = ENGINES, pace = paced }) {
  async function page(key, url, signal) {
    await pace(key, signal);
    return scheduled(key, signal, async () => {
      const response = await web.fetch({ url }, signal);
      // DuckDuckGo answers 202 with an anomaly page when it throttles an address. Both
      // engines keep an address blocked for many minutes and each new request extends it,
      // so the shared cooldown matches the observed block instead of retrying each minute.
      if (response.statusCode === 202 || response.statusCode === 429) throw Object.assign(new Error(`HTTP 429 (${key} throttled with ${response.statusCode})`), { code: 'RATE_LIMIT', retryAfterMs: BLOCK_MS[key] ?? 60000 });
      if (response.statusCode < 200 || response.statusCode >= 300) throw new Error(`HTTP ${response.statusCode}`);
      return response.body.content;
    });
  }
  const run = {
    async google(query, limit, signal) {
      const result = await scheduled('web-search', signal, () => web.search({ query, maxResults: Math.min(limit, 10) }, signal));
      const sources = (result?.sources ?? []).slice(0, limit);
      const resolved = await Promise.all(sources.map(async source => {
        try { return { ...source, url: await resolveGroundingUrl(source.url, { fetchImpl, signal }) }; }
        catch { return source; }
      }));
      // The grounding title is usually the bare domain; keep it as a fallback only.
      const items = resolved.map(source => ({ url: source.url, title: source.title && source.title !== hostOf(source.url) ? source.title : '', site: source.title ?? hostOf(source.url), snippet: source.snippet ?? '' }));
      return { items, answer: typeof result?.content === 'string' ? result.content.trim() : '' };
    },
    async brave(query, limit, signal) {
      // Brave links through /go/v1/ interstitials, one request each, and blocks the
      // address for minutes after a burst of about six (2026-12-05). Results keep the
      // interstitial plus the host; merging matches them to other engines' URLs and
      // `resolveBrave` runs only for a Brave-only page chosen for reading.
      const html = await page('engine:brave', `https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`, signal);
      return { items: parseBrave(html).slice(0, limit) };
    },
    async duckduckgo(query, limit, signal) {
      const html = await page('engine:duckduckgo', `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, signal);
      const items = parseDuckDuckGo(html);
      if (!items.length && /anomaly|challenge/i.test(html)) throw Object.assign(new Error('HTTP 429 (DuckDuckGo anomaly page)'), { code: 'RATE_LIMIT', retryAfterMs: BLOCK_MS['engine:duckduckgo'] });
      return { items: items.slice(0, limit) };
    },
    async bing(query, limit, signal) {
      // Without an explicit market Bing localizes by IP and returns unrelated popular
      // sites (verified 2026-12-05); en-US also served Portuguese queries well.
      const xml = await page('engine:bing', `https://www.bing.com/search?format=rss&mkt=en-US&setlang=en&count=${Math.min(limit, 20)}&q=${encodeURIComponent(query)}`, signal);
      return { items: parseBingRss(xml).slice(0, limit) };
    },
  };

  /**
   * Search every engine at once; never rejects for a single engine. Returns merged
   * results, the Google grounded answer if any, and per-engine issues.
   */
  async function resolveBrave(url, signal) {
    if (!isBraveInterstitial(url)) return url;
    const target = parseBraveDestination(await page('engine:brave', url, signal));
    if (!target) throw new Error('Brave link page named no destination');
    return target;
  }

  async function discover(query, { limit = 10, site, signal, google = !site, brave = google } = {}) {
    const text = site ? `site:${site} ${query}` : query;
    // Each Google search is a Gemini request (~25 s, counts against the owner's
    // Antigravity quota) and Brave blocks bursts: site-restricted community lookups use
    // DuckDuckGo and Bing, which honour `site:`, and the same flag gates both.
    const chosen = engines.filter(engine => (engine !== 'google' || google) && (engine !== 'brave' || (brave && !site)));
    const settled = await Promise.all(chosen.map(async engine => {
      try { return { engine, ...(await withTimeout(s => run[engine](text, limit, s), ENGINE_TIMEOUT[engine], signal, engine)) }; }
      catch (error) { return { engine, error }; }
    }));
    const merged = new Map();
    const issues = [];
    let answer = '';
    // Brave last: its interstitial links can only join an entry the others created.
    settled.sort((a, b) => (a.engine === 'brave') - (b.engine === 'brave'));
    for (const outcome of settled) {
      if (outcome.error) { issues.push({ engine: outcome.engine, error: outcome.error }); continue; }
      if (outcome.answer) answer = outcome.answer;
      outcome.items.forEach((item, rank) => {
        if (site && !onSite(item.url, site)) return;
        const key = isBraveInterstitial(item.url) ? matchBrave(merged, item) ?? `brave:${item.url}` : canonicalUrl(item.url);
        if (!key) return;
        const entry = merged.get(key) ?? { url: item.url, urlEngine: outcome.engine, title: '', snippet: '', engines: [], fusion: 0 };
        // A text engine's URL is the one users see; a resolved Google link may be a
        // redirect target with extra parameters.
        if (entry.urlEngine === 'google' && outcome.engine !== 'google') Object.assign(entry, { url: item.url, urlEngine: outcome.engine });
        entry.engines.push(outcome.engine);
        entry.fusion += 1 / (10 + rank);
        if (item.title && item.title.length > entry.title.length) entry.title = item.title;
        if (item.snippet && item.snippet.length > entry.snippet.length) entry.snippet = item.snippet;
        if (!entry.title && item.site) entry.site = item.site;
        if (item.host) entry.host ??= item.host;
        merged.set(key, entry);
      });
    }
    const ranked = [...merged.values()].map(entry => {
      const relevance = overlap(query, `${entry.title} ${entry.snippet} ${entry.url}`);
      // Lexical relevance breaks ties and demotes off-topic pages that one engine
      // returned for a single generic word; Google's semantic picks carry no snippet.
      const { urlEngine: _, site: __, host: ___, ...rest } = entry;
      return { ...rest, title: entry.title || entry.site || entry.host || hostOf(entry.url), relevance: Math.round(relevance * 100) / 100, score: entry.fusion + 0.08 * relevance };
    })
      // A hit no engine but loose Bing/DDG matching found, sharing under a third of
      // the query terms, is noise (Bing anonymous search drops terms freely).
      .filter(entry => entry.engines.some(engine => engine === 'google' || engine === 'brave') || entry.engines.length > 1 || entry.relevance >= 0.34 || terms(query).length < 3)
      .sort((x, y) => y.score - x.score);
    return { items: ranked.slice(0, limit), answer, issues };
  }
  return Object.assign(discover, { resolveBrave });
}

export const isBraveInterstitial = url => typeof url === 'string' && url.startsWith('https://search.brave.com/go/');

// A Brave hit joins an entry on the same host whose title it resembles, or whose title
// is only a domain (Google grounding) when that host has a single entry.
function matchBrave(merged, item) {
  if (!item.host) return undefined;
  const sameHost = [...merged.entries()].filter(([, entry]) => !isBraveInterstitial(entry.url) && hostOf(entry.url) === item.host);
  const similar = sameHost.find(([, entry]) => entry.title && overlap(item.title, entry.title) >= 0.5);
  if (similar) return similar[0];
  const domainOnly = sameHost.filter(([, entry]) => !entry.title);
  return sameHost.length === 1 && domainOnly.length === 1 ? domainOnly[0][0] : undefined;
}
