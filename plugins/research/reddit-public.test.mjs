import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicReddit, parseRedditThread } from './reddit-public.mjs';

const thread = [
  { data: { children: [{ data: { title: 'Is WAL mode safe?', subreddit: 'sqlite', score: 42, num_comments: 3, selftext: 'Asking about WAL.' } }] } },
  { data: { children: [
    { kind: 't1', data: { id: 'a', author: 'u1', score: 10, body: 'Yes, with one writer.', replies: { data: { children: [{ kind: 't1', data: { id: 'b', author: 'u2', score: 3, body: 'Watch out for NFS.' } }] } } } },
    { kind: 't1', data: { id: 'c', body: '[deleted]' } },
    { kind: 'more', data: { children: ['d'] } },
  ] } },
];
const discoveryResults = (result, mode) => Object.assign(result.items.map(item => ({ ...item, kind: 'search_snippet', mode })), { issues: result.issues });

test('thread JSON becomes readable content with nested top comments, skipping deleted ones', () => {
  const parsed = parseRedditThread(thread, 10);
  assert.equal(parsed.title, 'Is WAL mode safe?');
  assert.deepEqual(parsed.comments.map(c => [c.id, c.depth]), [['a', 0], ['b', 1]]);
  assert.match(parsed.content, /r\/sqlite/); assert.match(parsed.content, /Watch out for NFS/);
  assert.equal(parseRedditThread(thread, 1).comments.length, 1);
  assert.throws(() => parseRedditThread({}), /Unexpected/);
});

test('search keeps only thread URLs found by the engines', async () => {
  const reddit = createPublicReddit({ discoveryResults, json: async () => thread, discover: async () => ({ items: [{ url: 'https://www.reddit.com/r/sqlite/' }, { url: 'https://old.reddit.com/r/sqlite/comments/abc123/is_wal_safe/' }], issues: [] }) });
  const items = await reddit.search('wal');
  assert.deepEqual(items.map(i => i.url), ['https://old.reddit.com/r/sqlite/comments/abc123/is_wal_safe/']);
});

test('a refused anonymous read pauses further reads instead of repeating doomed requests', async () => {
  let clock = 0, calls = 0;
  const reddit = createPublicReddit({ discoveryResults, now: () => clock, discover: async () => ({ items: [] }), json: async () => { calls++; throw new Error('HTTP 403'); } });
  const item = { url: 'https://www.reddit.com/r/x/comments/abc123/t/' };
  await assert.rejects(reddit.read(item), /403/);
  await assert.rejects(reddit.read(item), /paused/);
  assert.equal(calls, 1);
  clock = 11 * 60_000;
  await assert.rejects(reddit.read(item), /403/);
  assert.equal(calls, 2);
});

test('a readable thread is returned with canonical URL and comments', async () => {
  const urls = [];
  const reddit = createPublicReddit({ discoveryResults, discover: async () => ({ items: [] }), json: async url => { urls.push(url); return thread; } });
  const read = await reddit.read({ url: 'https://www.reddit.com/r/sqlite/comments/ABC123/is_wal_safe/' }, { maxComments: 5 });
  assert.equal(read.url, 'https://www.reddit.com/comments/abc123');
  assert.equal(read.kind, 'reddit_thread'); assert.equal(read.comments.length, 2);
  assert.match(urls[0], /comments\/abc123\.json\?raw_json=1&sort=top&limit=5&depth=3/);
});
