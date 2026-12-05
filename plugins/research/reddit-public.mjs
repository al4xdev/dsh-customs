// Reddit without OAuth: threads are discovered through the public search engines, and
// a thread is read from Reddit's anonymous JSON only while Reddit allows it. Reddit
// refuses anonymous JSON and RSS from many addresses (verified 2026-12-05: 403 on JSON,
// login redirect on old.reddit, 429/404 on RSS), so one refusal pauses further read
// attempts instead of spending the run's budget on doomed requests.

const PAUSE_MS = 10 * 60_000;
const threadId = url => { try { return /\/comments\/([a-z0-9]{3,12})(?:\/|$)/i.exec(new URL(url).pathname)?.[1]?.toLowerCase(); } catch { return undefined; } };

function flatten(children, out, depth, budget) {
  // Depth bound: a chain of deleted replies would otherwise recurse without adding output.
  if (depth > 12) return;
  for (const child of Array.isArray(children) ? children : []) {
    if (out.length >= budget) return;
    if (child?.kind !== 't1' || !child.data) continue;
    const data = child.data;
    if (typeof data.body === 'string' && !['[deleted]', '[removed]'].includes(data.body)) {
      out.push({ id: String(data.id ?? ''), author: String(data.author ?? ''), score: Number.isFinite(data.score) ? data.score : null, depth, text: data.body.slice(0, 4000) });
    }
    if (data.replies && typeof data.replies === 'object') flatten(data.replies.data?.children, out, depth + 1, budget);
  }
}

export function parseRedditThread(payload, maxComments = 40) {
  if (!Array.isArray(payload) || payload.length < 2) throw new Error('Unexpected Reddit thread JSON');
  const post = payload[0]?.data?.children?.[0]?.data;
  if (!post) throw new Error('Reddit thread JSON without a post');
  const comments = [];
  flatten(payload[1]?.data?.children, comments, 0, maxComments);
  const body = [`# ${post.title ?? 'Reddit thread'}`, `r/${post.subreddit ?? '?'} · score ${post.score ?? '?'} · ${post.num_comments ?? '?'} comments`, '', String(post.selftext ?? '').trim(), '', '## Comments', ...comments.map(c => `${'  '.repeat(Math.min(c.depth, 4))}- [${c.score ?? '?'}] ${c.text.replace(/\n+/g, ' ')}`)].join('\n');
  return { title: String(post.title ?? 'Reddit thread').slice(0, 512), content: body, comments, commentCount: Number.isFinite(post.num_comments) ? post.num_comments : null };
}

export function createPublicReddit({ discover, json, discoveryResults, now = Date.now }) {
  let pausedUntil = 0;
  let pauseReason = '';
  return {
    capability: { mode: 'web-index', authentication: 'none', limitations: ['No Reddit API token: threads come from public search engines. Reddit often refuses anonymous reads, in which case only the search snippet is available.'] },
    async search(query, { limit, signal } = {}) {
      const result = await discover(query, { limit: Math.min(limit ?? 8, 20), signal });
      // Subreddit front pages and user profiles carry no discussion worth reading.
      return discoveryResults({ ...result, items: result.items.filter(item => threadId(item.url)) }, 'web-index');
    },
    async read(item, { signal, maxComments = 40 } = {}) {
      const id = threadId(item.url);
      if (!id) throw new Error('Not a Reddit thread URL');
      if (now() < pausedUntil) throw Object.assign(new Error(`Reddit anonymous reads paused: ${pauseReason}`), { code: 'BLOCKED' });
      try {
        const payload = await json(`https://www.reddit.com/comments/${id}.json?raw_json=1&sort=top&limit=${Math.min(maxComments, 100)}&depth=3`, signal);
        const thread = parseRedditThread(payload, maxComments);
        return { ...item, ...thread, url: `https://www.reddit.com/comments/${id}`, kind: 'reddit_thread', limitations: ['Anonymous Reddit JSON snapshot: top comments only, bounded depth.'] };
      } catch (error) {
        if (/\b(403|429|401)\b/.test(String(error?.message)) || error?.code === 'RATE_LIMIT') {
          pausedUntil = now() + PAUSE_MS;
          pauseReason = `Reddit refused an anonymous read (${String(error.message).slice(0, 80)}); retry after ${new Date(pausedUntil).toISOString()}`;
        }
        throw error;
      }
    },
  };
}
