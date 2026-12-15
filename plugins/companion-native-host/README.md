# Companion native host

Default `enabled !== true` returns disabled before context reads, frozen entry imports, leases, listeners or files. Deployment is a separate owner-approved Companion operation; tests do not authorize runtime/profile/SDK changes. NativeGoals and GoalPush changed only for the DSH 0.3 API port (root key, `agents.list()`, `getProjections`, owner-Peer authority below).

## Public composition and authority

The installed SDK rejects root-realm service leaks from standing presets. Isolating those services instead hides them from the frozen descriptors' root Gateway `invocation.kind:'direct'` receivers. The adapter therefore owns a HOST-plane sibling fiber carrying the **genuine retained Companion preset key**.

Public `agentPresets.acquireScope('companion')` returns `{key,[Symbol.asyncDispose]()}`; holding it keeps that revision mounted (the registry collects a retired revision only at zero users). DSH 0.3 no longer exports `livePresetMounts`/`standingMountFor`, so the key is confirmed against the registry itself: a throwaway scope parented to the key must be reported `composedPreset(...) === 'companion'`, which the registry answers from its live revision map of this root. Public `createScope(hostCtx, lease.key)` creates the host-owned service fiber; actual native agents join that standing key through the real registry (an Agent's standing key is `scopeParentOf(scopeOf(agent.ctx))`). No fabricated key, copied goal state, claim-based ownership or second `/api` interceptor is used.

Every Remote operation obtains a fresh actual lease and compares its key before delegating to the native operation, codecs, actual invocation Peer and HUMAN/CAS checks. No await separates the final key comparison from the native synchronous operation. Root (`ctx[Context.root]`)/profile identity, native service identities and the lifetime of Connection's own owner Peer (`browserPeer`) must remain stable.

### DSH 0.3 authority model (owner decision)

DSH 0.3 removed `connection.operator`, the single Peer that HUMAN authority used to mean. Every Token browser login, API connect and in-process caller now gets its own Peer with principal `owner`, and the SDK itself authorizes by that principal. The port therefore accepts, per call, any live genuine owner Peer of this root (`principal.kind === 'owner'`, signal not aborted, `scopeOf(peer.ctx) === peer`, same root); permits stay bound to the exact Peer that read them, so another owner Peer cannot spend them. Consequences to confirm:

- HUMAN widens from "the one kernel operator" to "any authenticated owner login" of this Host.
- A Token login Peer lives as long as one of its HTTP connections or requests; when all close, the Peer is disposed and a later control from the same phone fails `stale-control` until it reads again.
- The push outbox (no caller) proves ownership with Connection's in-process `browserPeer`, the only Host-wide owner Peer left.
- The Gateway now refuses a non-owner Peer (`remote-access/denied`) or a disposed Peer (`gateway/peer-disposed`) before any of these Services runs.

## Startup lifecycle

- `pending`: startup has not committed, or the first actual preset acquisition is unavailable. **Before successful startup there is no NativeGoals/GoalPush receiver, scope or retained lease.** Early authenticated Gateway calls are unavailable, not successful reads/controls; `agent/created` does not attempt acquisition.
- `staged`: the genuine scope/services have been installed but fresh commit revalidation is incomplete. All operations and host-only `ownsSession` deny.
- `ready`: successful startup plus actual current-lease/profile/service revalidation. Without a real owned root, reads honestly refuse `nativeGoals/not-live-owned` rather than inventing a projection or idle state.
- `stale`: permanent lifecycle failure; no silent rearm/remount.
- `closed`: disposed; callbacks, sources, host scope and retained leases are released.

Preferred successful-startup capability: PUBLIC `ctx.get('appReady').onReady(callback)`. Only successful startup triggers first acquisition. Neither first-lease work nor an already-committed callback task is awaited by the host row initializer. A real postcommit `agent/created` may join the same finite startup task; a precommit event must not start it.

**Why this ordering matters:** the registry's (now private) `diagnostic()`, reached through `acquireScope`, explicitly warns against calls inside a Host row's own activation. If any preset row is temporarily pending, `acquireScope → retain → diagnostic` awaits the root `loader.await()`. Awaiting acquisition from that same host initializer deadlocks even after every preset row later becomes active. Initializer return, not a made-up key or weakened diagnostic, breaks this cycle.

When AppReady is absent, ONE owned Promise continuation awaits PUBLIC `loader.await()` and PUBLIC `dsh-app-boot.auditStartupEntries(ctx[Context.root],...)` before commit. Loader settlement alone does not reject required startup failures. The initializer/teardown never await their own Loader settlement. There are no runtime timers, polling/retry loops, private SDK hooks or invented native readiness events. Without a supported successful-startup path, the adapter stays pending without receivers.

`startupCommitted` is set synchronously BEFORE async acquisition/revalidation. ANY subsequent public Loader entry/context/config/partial-dispose/volatile-update mutation conservatively latches stale, even during that async handshake. Initial precommit rows are not mistaken for runtime HMR. A fresh reviewed reload is required after the latch. Arbitrary trusted registry unregister bypassing Loader is detected on the next guarded RPC; the SDK has no dedicated synchronous public generation-change event. Do not perform out-of-Loader preset mutations with this host active, particularly with push enabled.

The adapter creates no agent, goal, user message, session load, round driver or model.

## Push remains separate and off

NativeGoals does not require GoalPush. The GoalPush entry/service/store/timer is not loaded before successful startup or unless `push.enabled === true`, complete public project/app/sender/package config validates, and an absolute explicit private service-account path is supplied. Partial/absent push configuration creates no push store or namespace. Complete configuration delegates validation/readiness to the frozen implementation; the host itself reads no credentials or tokens and performs no OAuth/network request.

The frozen receipts, persisted auth epochs, private outbox and exact FCM envelope remain documented in `plugins/companion-push/README.md`. Missing push methods mean unavailable/unconfigured, never successful registration.

## Configuration boundary

Keep NativeGoals/GoalPush service entries OUT of the preset plugin list. Use one host row with `config:{enabled:true}` after the real Connection, Typert/Gateway, native Agent/Goal/projection services and Companion declaration. Keep the actual `@deepseek-ai/dsh-tool-todo` row inside Companion with the intended existing policy; missing native TODO projection fails closed, without inventing a standing list. A host-last row is not a substitute for successful startup.

Leave push absent unless separately authorized. Credential/cloud/account/login/phone changes are outside this adapter.

The host's own Loader row is compared exactly (on Cordis 4 its running fiber is `entry.fiber.ctx.fiber`: `registry.plugin` returns a thenable wrapper), except that `name` is compared as the module the Loader imports (absolute path, `file:` URL or profile-relative path of the same file are equal). SDK 0.2.0-rc.2's ConfigEditor (the app's model picker, Settings) reconciles the profile layer with raw paths (the HMR watcher may re-anchor them to file URLs afterwards); the Loader never restarts a row for that, so a raw comparison latched the running assembly stale until a service restart. A row naming a different module, or any other changed field, still latches stale (`lifecycle.test.mjs`, "in-profile host").

## Verification

`node --test plugins/companion-native-host/host.test.mjs plugins/companion-native-host/full-preset.test.mjs`

Fourteen host tests cover disabled no-touch behavior, genuine retained native scope after startup and before agents, precommit absence/no effects, native HUMAN pause/resume CAS, foreign/direct/stale rejection, actual Loader HMR, profile/generation drift, the commit-race fence, configured push isolation and root cancellation/release. Auth is authored memory: on 0.3 the real Token plugin mints its cookie over a loopback WebServer on an OS-assigned port (node:http, one request), then RPCs are admitted in-process. RSA material is throwaway, never an owner/cloud key. Models/round drivers and external requests remain zero.

Two full-preset cold-start regressions mount all twelve actual Companion preset implementations plus the real isolated compaction group. A public initial dependency temporarily holds the actual TODO row pending; an early real agent event cannot reintroduce acquisition. Both AppReady and public Loader-audit fallback must return the host initializer, finish native startup, preserve ordinary authenticated RPC, and pass actual native catalog/read/HUMAN pause with zero rounds. Unused host support capabilities are explicit DENY-only fixtures, not substitutes for native leases/scopes/agents/goals/Peers/codecs. Native persistence/files operate only in the authored `.dumps/task104-*` sandbox.

Historical Task101 FREEZE1/FREEZE2 artifacts remain archived. Their old declarative helpers assume precommit staged receivers and must be adapted to the new pending/no-receiver contract before reuse; do not report an old 28-test result as validation of this lifecycle fix. Task104's copied-source proofs distinguish offline authored-goal HUMAN control from separately owner-executed deployed empty/native-read/follow checks. In-memory native RPC is not Android/FCM E2E proof.

Public SDK references (DSH 0.3.0-rc.1 sources): registry `dsh-agent-preset-registry/src/index.ts` (`acquireScope`, `composedPreset`/`generationFor`, `collect`, private `diagnostic`, `compositionInventory`/`inspectCompositions`); scope parents `dsh-scope/src/index.ts`; Peers `dsh-client-connection/src/peer.ts`, `src/rpc-host.ts` (`browserPeer`, `createPeer`, `admit`); Token `dsh-host-authentication-token/src/index.ts`; public AppReady `dsh-cmdline/src/index.ts:44–53`; startup audit `dsh-app-boot/src/index.ts` `auditStartupEntries`; Loader events `cordis-plugin-loader/src/index.ts:26–41`; root key guide `v0.2.2-rc.2/cordis-root-and-intercept-metadata`. No SDK installation edits are required.
