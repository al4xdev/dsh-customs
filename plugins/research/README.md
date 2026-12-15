# Research

Native research orchestrator tool with parallel collection, mandatory reading, partial failure handling, and disk-persisted evidence. It is not a secondary agent: the turn's agent investigates and interprets evidence.

## Lifecycle

1. `research({action:"search", query:"…", queries:["alternate phrasing", "outra língua"], sources:["web","hackernews"], depth:"standard"})` searches, reads the best results and returns them ranked, each read page with its query-relevant passages.
2. `research({action:"inspect", run_id:"…", ref:"…", limit:6000})` retrieves the full saved text around a passage; `section:"comments"` returns comments separately.
3. `research({action:"continue", run_id:"…", query:"more specific follow-up"})` adds a round with the same budget and deduplication.

`action:"config"` still saves a reusable configuration for `config_id`, but a search no longer needs it: `sources` and `depth` go straight into `search`.

`sources`: `web` (default), `reddit`, `x`, `hackernews`, `grep`, `context7`. `context7` requires `library`; `grep` takes code patterns, with optional `filters` (`repo`, `path`, `language`, `matchCase`, `useRegexp`).

`depth`: `quick` 6 results and 3 reads per source, `standard` 10 and 5, `deep` 16 and 8, always within the owner ceilings.

## How a search works

- **Discovery** (`engines.mjs`): the profile's `ctx.web` search backend (the `google` engine; a model-written summary it returns, as Gemini grounding does, is stored as a `search_answer`), Brave, DuckDuckGo HTML and Bing RSS run in parallel for every phrasing. Results merge by canonical URL with reciprocal-rank fusion, so pages several engines and phrasings agree on rank first. A hit only Bing or DuckDuckGo returned that shares under a third of the query terms is dropped: anonymous Bing ignores terms freely.
- **Cost controls**: Google (with Gemini grounding, a model request of ~25 s that spends provider quota) runs for the first two phrasings of a `web` search and Brave for the first only; neither runs for site-restricted community lookups. Keyless engines start requests at least 0.5–1.5 s apart process-wide, and a block cools the engine for as long as it was observed to last (Brave 15 min, DuckDuckGo 30 min) instead of re-trying and extending it. Brave links through `/go/v1/` interstitials and blocks an address for minutes after about six requests in a burst, so its hits merge into other engines' URLs by host and title, and an interstitial is fetched only when a Brave-only page is chosen for reading.
- **Reading**: the top `readsPerSource` hits are read in parallel through `ctx.web.fetch`. Google grounding links (`vertexaisearch.cloud.google.com/grounding-api-redirect/…`) are resolved to the real page first; before this, every Google result failed as a cross-origin redirect and no page was ever read. A cross-origin redirect elsewhere is retried once on the named origin with the same path. An HTML page that converts to almost no text (JavaScript app shell) is a failed read, not a page.
- **Passages** (`passages.mjs`): BM25 over the page's paragraph blocks, accent- and plural-folded, English and Portuguese stop words removed, with link targets ignored and menus or share bars (mostly links) skipped. The result carries up to three passages per read page within a 14 000-character total; the full text stays on disk.

**Hacker News**: Algolia with `removeWordsIfNoResults=lastWords` (a full research-length query usually matches nothing), plus `site:news.ycombinator.com` through the keyless engines; a hit sharing fewer than two query terms is dropped. Threads are read through the official Firebase API, bounded by `maxComments`.

**Reddit**: with the owner's OAuth token, the official API ([REDDIT.md](REDDIT.md)). Without one, threads are found through the keyless engines and read from Reddit's anonymous JSON while Reddit allows it. Reddit refused anonymous JSON (403), old.reddit (login redirect) and RSS (404/429) from the owner's address on 2026-12-05, so the first refusal pauses reads for ten minutes and the hit stays a snippet.

**X**: found through the keyless engines with `site:x.com`; never read, because x.com needs JavaScript and a login. Snippets only.

**Pages research cannot read**: a hit whose read was refused (401/403/429, Reddit's pause), that is JavaScript-only or a challenge, and every X hit, carries `needs_browser` with its reason; the round result lists them with a `browser_next` hint. The agent can open them with the `browser` tool's agent profile (the owner solves a captcha or logs in once in a visible window, and the cookies persist), preferably one site search page instead of many threads, and save the text with `research {action:"import", run_id, url, content}`. Imported text becomes `browser_page` evidence of the run, with passages ranked against the run's last query (or `query`), up to 200 000 characters. A 404 or timeout is not marked.

## Limits and Failures

Owner ceilings: 180 cumulative seconds, 40 reads, 30 searches, six rounds, 16 results and 8 reads per source, 40 comments, 60 seconds per operation; per engine 45 s (Google), 30 s (Brave), 20 s (DuckDuckGo, Bing). MCP connectors have an internal 25-second deadline. The agent may lower limits, never raise them.

An engine that fails or throttles is reported in `errors` as `search_partial` with its `engine`; the source still delivers what the other engines found. Execution may complete with partial coverage or zero evidence; this does not prove the subject does not exist. Snippets are never reported as reads. No retries beyond the redirect retry.

Distinct research runs can execute concurrently. The shared in-process scheduler bounds each backend to 2 workers (owner can lower `providerWorkers` to 1), `morechildren` to 1, with a bounded queue and cooldown after a 429. Limits are not shared across independent DSH processes.

## Storage and Context

`.dumps/research/` must be gitignored in the project; the tool refuses to write if it cannot verify this. It does not automatically edit `.gitignore`. Session must permit `workspace-write` for its cwd or `danger-full-access`; no automatic escalation. In this version, even `inspect` requires this permission because opening storage prepares directories.

```text
.dumps/research/
├── configs/c-<uuid>.json
├── allocations/<counter>/
└── runs/r-<counter>-<topic>-<suffix>/
    ├── manifest.json
    ├── index.md
    ├── events/<id>.json
    └── evidence/e-<uuid>.json
```

Manifest aggregates configuration, budget, and coverage; each evidence entry stores text and metadata. Local files avoid dumping storage archives into conversation context. Search returns contain refs/index and bounded errors; `inspect` enforces its own limits. IDs are immutable and isolated per session. No implicit sharing across sessions or auto-cleanup. The folder is ephemeral, not a backup.

Continuation locks prevent two concurrent operations on the same research run. A stale lock after a crash requires manual recovery after confirming no active operation; the tool does not blindly remove locks.

## Security and Guarantees

- External URLs are read via DSH's secure HTTP service; MCP connectors use fixed targets and allowed tools.
- External data remains untrusted even when saved to local files.
- Never use browser credentials or bypass security blocks. Never enable paid APIs without owner configuration and authorization.
- Private files/directories, path validation, symlink rejection, atomic writes. Node does not offer portable openat/renameat: this is not a sandbox against a hostile local process racing ancestor directory swaps.
- Completed state signifies completion of a collection round, not factual verification or exhaustive coverage.
- `web` search reuses the profile-configured backend, which may be Google or another. Do not claim Google search in profiles where that backend is not installed.
- Keyless engines are fetched through `ctx.web` with its product User-Agent; no browser impersonation, cookies or CAPTCHA solving. A throttled engine is reported, not evaded.

## Activation

Replacement uses `tool-web.config.search:false`, preserving `fetch` and required `ctx.web` service. Profiles with presets require configuration inside the presets, not just on the host. Dedicated migrator records snapshots/recovery receipts and must not touch unrelated plugins.

Reopening DSH/profile may be required to load the new tool; saving YAML does not guarantee hot reload. Consult final activation report for verified profiles.

## Testing

`node --test plugins/research/*.test.mjs`

Connector tests use mocks and markup copied from live responses; distinguish real execution from fixtures. Live validation is recorded in [VALIDATION.md](VALIDATION.md).
