# pi-ai fork recipes

`sources/pi-ai/` holds the vendored pi-ai snapshot. This directory holds the source recipes that
`preparePi` (`tools/clean-install/pi.mjs`) applies to it while building the installed
`@earendil-works/pi-ai`, plus their offline tests. Nothing here installs, promotes or activates
anything: the clean install (`tools/clean-install/`) owns the build, the pack and the host install.

## The snapshot and the installed build

`sources/pi-ai/` is the upstream [earendil-works/pi](https://github.com/earendil-works/pi) monorepo at
tag `v1.10.0` (commit `23b38e60…`, the release that published `@earendil-works/pi-ai@1.10.0`), without its
desktop `apps/`, plus the Codex fork. It is a verified **source snapshot, not a Git checkout**:
`SOURCE-PROVENANCE.json` records the upstream commit, the inventory digest (`snapshotDigest` in
`tools/clean-install/install.mjs`) and every file that differs from upstream (`forkChanges`).

The snapshot's fork changes touch only `packages/ai/src/api/openai-codex-responses.ts`, its tests and a
README note:

- An omitted reasoning effort sends no `reasoning` field, so the backend default applies. Only an
  explicit `off` maps to `none` (or to the model's `thinkingLevelMap.off`). Upstream 1.10 also sends
  `none` for an omitted effort, which Codex models reject; DSH's summarizer omits the effort.
- WebSocket replay safety: a failed WebSocket attempt falls back to SSE, or retries a missing
  continuation, only while no assistant output was observed and no frame is still decoding. That
  includes a raw normal close (`1000`) after metadata-only events. Only a `1009` close keeps the
  session on SSE.

`preparePi` copies the snapshot, applies the two recipes below (the provider-failure observer, the third
patch), compiles pi-telemetry, pi-schema and pi-ai with the locked TypeScript `tsc`, takes the model
catalog verbatim from the published `pi-ai@1.10.0` donor, and packs
`1.10.0+alex.codex-default.3e49b1f07999`. Both recipes refuse any source that is not the reviewed
baseline, so a new upstream snapshot needs a new review of every anchor.

## Files

| File | Role | Used by |
|---|---|---|
| `codex-failure-categories.mjs` | Codex recipe: structured `CodexApiError` facts, terminal reporter, HTTP headers and timeout codes. Pinned by `baselineCodexHash`. | `tools/clean-install/pi.mjs`, inventory fingerprint |
| `generalized-failure-categories.mjs` | Observer recipe for the ten instrumented APIs and the Responses shared module; adds the public export. | `tools/clean-install/pi.mjs` |
| `generalized-failure-baseline.json` | SHA-256 of every source input the generalized recipe accepts, including `provider-failure.ts`. | `generalized-failure-categories.mjs` |
| `provider-failure.ts` | Portable helper copied to `packages/ai/src/utils/provider-failure.ts`: classifier, reporter and `subscribeProviderFailures`. | `preparePi`, clean-install smoke test, inventory fingerprint |
| `generalized-failure-capabilities.json` | Per-API facts each instrumented path can and cannot expose. | SDK fixtures in `generalized-failure-categories.test.mjs` |
| `long-retry-policy.mjs` | The long Codex retry intent (normal mode, 9 retries, 5 s to 20 min backoff). | `plugins/codex-transient-close/runtime-fixture.mjs` |
| `*.test.mjs` | Offline tests for the files above. | `node --test tools/pi-ai-fork/*.test.mjs` |

## Provider-failure observer

The observer is what `plugins/codex-transient-close` subscribes to (see its
[README](../../plugins/codex-transient-close/README.md#public-sdk-contract-and-capability-gate)); the SDK
owns no AsyncLocalStorage, scheduler or retry.

- `PROVIDER_FAILURE_OBSERVER_VERSION` is 1. `PROVIDER_FAILURE_APIS` is a frozen array of the ten
  instrumented API ids. `subscribeProviderFailures`, `classifyCodexFailure`, `reportCodexFailure` and
  `codexHttpFailureFacts` stay exported; the final Codex catch reports once, through the generic reporter.
- `classifyProviderFailure(error, provider, api, aborted = false)` returns `undefined` for unknown
  facts; `reportProviderFailure` emits only classified terminal facts. Recovered WebSocket/SSE attempts
  report nothing.
- The DTO is frozen and detached: `{ provider, api?, code, message, status?, requestId?,
  providerRetryAfterMs? }`. Codes are neutral and messages are fixed safe strings. Display text,
  stacks and arbitrary getters are never evidence; reads of own data are bounded.
- Permanent and cancellation facts outrank transient status, including nested statuses. A generic 429
  is `RATE_LIMIT`; only a named quota or billing code is `QUOTA`. Retry-After hints are finite
  (0..2147483647) and the official retry policy still decides whether to honour them.
- Capability means instrumented coverage, not classification of every opaque error. Google and Vertex
  expose only the HTTP status (no quota name, request id or hint); Bedrock has no retry-after headers;
  pi wire errors keep only explicit cancellation. `generalized-failure-capabilities.json` lists the
  per-API limits.

## Tests

```fish
node --test tools/pi-ai-fork/*.test.mjs
```

Without a built package only the source-recipe tests run: they patch the snapshot's sources in memory
and check the result against the baselines. The SDK fixtures need a built pi-ai installed with its
dependencies, such as the artifact `preparePi` packs:

```fish
env CODEX_FAILURE_CANDIDATE=/absolute/node_modules/@earendil-works/pi-ai node --test tools/pi-ai-fork/codex-failure-categories.test.mjs
env GENERALIZED_FAILURE_CANDIDATE=/absolute/node_modules/@earendil-works/pi-ai node --test tools/pi-ai-fork/generalized-failure-categories.test.mjs
```

The fixtures block every socket, TLS connection, fetch and WebSocket outside their in-memory mocks.
`long-retry-check.test.mjs` runs the codex-transient-close fixture in a Worker and checks the real
5 s to 20 min delays without waiting for them.

## Removed 0.87.1 tooling

The pi-ai 0.87.1 / DSH 0.2 tools (`prepare.mjs`, `runtime.mjs`, `verify.mjs`, `activate.mjs`,
`host-install.mjs` and its rehearsal, the Codex and generalized candidate promoters and checks,
`resilience-check.mjs`, `live-check.mjs` and `tui-oauth-check.mjs`) were removed on 2026-12-15 with the
owner's approval. They pinned the 0.87.1 artifacts, the 0.2 adapter and the old workshop. Git history
keeps them; their receipts and artifacts are not used by the 1.10 build.

## Upstream references

- [Compaction fails with GPT-5 models, #3342](https://github.com/earendil-works/pi/issues/3342): the same
  class of `none` rejection, fixed in Pi's coding agent by inheriting the session's thinking level; DSH
  uses its own summarizer.
- [Codex adapter](https://github.com/earendil-works/pi/blob/main/packages/ai/src/api/openai-codex-responses.ts):
  the omitted-effort fallback was still present when inspected.
