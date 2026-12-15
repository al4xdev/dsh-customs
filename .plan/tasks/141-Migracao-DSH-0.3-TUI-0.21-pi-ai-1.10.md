# 141 — Migration to DSH 0.3.0-rc.1, TUI 0.21.2 and pi-ai 1.10

Started 2026-12-14. Owner decisions, all made on 2026-12-14:

- Kernel **@deepseek-ai/dsh 0.3.0-rc.1**. This is the version upstream TUI v0.21.2 validated, and its range lists it. 0.3.0-rc.2 is not in that range. Cordis becomes 4.2.0.
- **pi-ai 1.10**, with the three patches from the 0.87.1 fork ported:
  - the Codex WebSocket replay/normal-close fallback;
  - Codex not sending an implicit `reasoning: none`;
  - the provider-failure observer (`subscribeProviderFailures`) that `codex-transient-close` uses.
  The 0.87.1 catalog overlay is dropped: it uses the old format, and 409 of its ids no longer exist in 1.10.
- **Antigravity**: the fork is ported, and its web faces (`client`, `typert`, `remote`, `invariant`) are removed. Only the retired web app used them; the TUI login uses `lib/index.js`.
- **Node 26.15.0 LTS** through nvm. 0.3 requires `^24.22.3 || >=26.13.1`; v25.7.0 does not satisfy it.
- Nothing from the old version is kept. Temporary migration artifacts go in `/tmp` only.

## Measured impact (2026-12-14, scratch install of 0.3.0-rc.1)

- **SDK patches.** `agent-instructions.mjs` and `protocol.mjs` apply cleanly to 0.3; only the hashes change.
- **TUI.** Upstream has 19 commits (v0.21.0–v0.21.2). The 9 fork commits rebased with conflicts in `update.ts`, `plugin.ts` and `Chat.tsx`.
- **Antigravity.**
  - `mapStopReasonString` is gone from pi-ai, so the module does not load.
  - `assertUsableApiKey` and `normalizeApiKey` left `dsh-llm`.
  - The provider profile requires three image-budget fields.
  - Custom codes go through `LlmError.fromFailure`.
  - `dsh-invariants` was removed.
  - Peers are pinned to 0.2.
- **dsh-customs plugins.** Immutable recovery artifacts do not need a rebuild, as long as `plugins/common.mjs` is not touched.
  - `fs-tools`: read/edit guidance now arrives through `defineTool({guidance})`, and `apply_patch` is registered by default again.
  - `managed-plans`: `refreshContext` blanks the long-goal context, and `agents.roots()` was removed.
  - `session`: `tools.schemas`, `config.agents`, `overlays`→`overlayPaths`, the `inbox` shape, `cachedSnapshot`, and the persistence `name`.
  - `research`/`browser`: `tools.get` behaves differently under an execution host.

## Steps

- [x] 1. Node 26.15.0 through nvm, set as `nvm_default_version` (v25.7.0 is still installed: ask the owner at the end)
- [x] 2. TUI: rebase `custom` onto `upstream/main` (v0.21.2), compile, fork regressions
- [x] 3. TUI: 106/106 gates in `verify:build`. `verify:image-preview` passes its checks but never exits; pristine upstream behaves the same, so it is not the fork. Pushed `custom` = `b7e5aabb`, pinned in the manifest
- [x] 4. pi-ai: snapshot of upstream `v1.10.0` (`23b38e60`) with the three patches; `preparePi` produces `1.10.0+alex.codex-default.3e49b1f07999`; overlay and `export-catalog` removed
- [x] 5. Antigravity: port to 0.3/cordis 4.2/pi-ai 1.10, web faces removed, 378/378 tests. Pushed `main` = `19d81bc`; installer (`forks.mjs`, test, manifest) adjusted
- [x] 6. dsh-customs plugins:
  - [x] fs-tools, managed-plans, session, session-create, research and browser ported: 514 tests pass on 0.3. Not run: `resume-runtime`, `read-scoped.integration` and `session-create/native-runtime`, which boot dsh.
  - [x] Companion modules (companion-api, workspace, native-host, push, notifications, download, list, tools/session-companion, profile.mjs): 429/430 tests on 0.3. The remaining failure is the Worker resolving 0.2 through the link.
  - [x] After the reinstall (real 0.3 runtime with the protocol patch):
    - `agent-self-heal` and `llm-resilience` tests: 50 fail in scratch, mostly because the protocol patch is missing there; the 0.2-style fixtures are in non-hashed tests (aux-native, persistence, main-driver);
    - `session-create/native-runtime.test.mjs` was not ported.
- [x] 7. Installer:
  - `versions`, the pi seed, `profile.mjs`;
  - the agent-instructions and protocol hashes;
  - `forks-manifest.json`, `forks.mjs` and `forks.test.mjs`;
  - inventory, smoke, workshop, tests.
- [x] 8. Reinstall on Node 26 (0.3.0-rc.1 / cordis 4.2.0 / pi 1.10.0+alex / TUI 0.21.2). `capture.mjs` moved to `overlayPaths`. dsh-tui baseline accepted.
  - [x] Reinstall without antigravity, re-audit (`read_video` leaves, baseline accepted), remaining test fixtures ported
- [x] 9. Commit and push dsh-customs (2026-12-15)

## Owner decisions raised by the port (Companion, lab)

1. In 0.3, `agent-instructions` ignores `dshHome`, so Companion would read `~/.dsh/AGENTS.md` and `~/.agents/AGENTS.md` instead of `~/.dsh/Companion/AGENTS.md`. The row is marked `OWNER DECISION PENDING` in `tools/session-companion/profile.mjs`.
2. With no single `connection.operator`, any live owner Peer counts as the operator (app-models, native-host, download). The phone may see `stale-control` until it reads again.
3. Refusals from the guarded transport are now a native 403 (0.2 gave 413/411/400). A row patch with a different `name` is skipped, so the opt-in `webserver` replacement may never have applied, on 0.2 either.

## Owner decisions on 2026-12-15 (after the reinstall)

- dsh-tui profile:
  - the retired `tool-subagent-list-agents` row is removed;
  - `tool-subagent` gets `modelSelection: true` + `modelDiscovery: true` (`modelSelectionSettings` and `backgroundMode` were removed in 0.3);
  - `fs-observation-policy` is re-enabled.
- `wait_agent` (SDK 0.3) stays.
- The dsh-tui prompt-audit baseline is accepted on 0.3.
- Removed as past artifacts:
  - `tools/workshop`;
  - the October migration (`tools/installation-consolidation`, `MIGRACAO-DSH.md`, `LOCAIS-DSH.md`);
  - the 0.87.1-only tools in `tools/pi-ai-fork`;
  - Node v25.7.0;
  - old `.dumps` leftovers.
- **Antigravity removed from dsh-customs** because Google is banning that route. The fork `al4xdev/dsh-antigravity` gets a note that its development has stopped. Later, the owner will do something based on the Claude route, which Google recommends. Exception: the immutable recovery artifacts (`llm-resilience` v6, `agent-self-heal` v7) still classify `google-antigravity` inside hashed sources. That path is inert and is not edited without a new reviewed build.

## Progress 2026-12-15

- Profiles:
  - dsh-tui: AG rows removed (allowedModels, `web.searchProvider`, `llm-pi-ai-antigravity`, `antigravity-tui-login`).
  - companion: default model is now `deepseek-official/deepseek-flash` (low), AG policies and rows removed; the `tools/session-companion/profile.mjs` generator follows the same default.
- Removed: `tools/workshop`, `tools/installation-consolidation`, `MIGRACAO-DSH.md`, `LOCAIS-DSH.md`, Node v25.7.0, and 904 pre-2026-12-15 `.dumps` leftovers (now in `/tmp`).
- Still to do:
  - prune the 0.87.1-only tools in `tools/pi-ai-fork` (after the fixtures port);
  - rewrite the docs (the README still describes the workshop, 0.2.0-rc.2 and AG).

## Answers to the Companion decisions (owner, 2026-12-15)

1. Companion instructions: they go into the companion workspace's project `AGENTS.md` (`~/git/my/dsh-companion-workspace`), which 0.3 reads through project discovery. **Lab task:** move the content of `~/.dsh/Companion/AGENTS.md` there.
2. Operator = any live owner Peer: accepted.
3. Native 403 from the guarded transport: accepted.
4. Agent Teams: cold resume admits its rows when the session has the team off, and refuses (fail-closed) when it was turned on.

## Test fixtures ported (2026-12-15)

- Suites on the real 0.3 runtime: resilience 408/410 (2 intentional skips), project-mcp 29/29, session-create 69/69.
- The reviewed recovery artifacts are compatible with 0.3; their hashes match.
- Real bug found: cold resume compared the catalog before `web_fetch` became ready in 0.3. Being fixed together with the Agent Teams admission.

## Final state (2026-12-15)

- Runtime: DSH 0.3.0-rc.1, cordis 4.2.0, pi-ai `1.10.0+alex.codex-default.3e49b1f07999`, TUI 0.21.2 (`b7e5aabb`), Node 26.15.0, no antigravity.
- prompt-audit dsh-tui OK (31 tools). All suites pass on the real runtime except `test:browser`: 11 cases need the test Chromium (`npm run browser:install`), which already failed on 0.2.
- Cold resume fixed: the catalog proof now runs after publication and stays fail-closed. Agent Teams is admitted only when it is off.
- Also removed: `tools/task10-frontend`, `tools/provision-task10.mjs` and the promotion CLI. `filterPreset` moved to `tools/clean-install/preset-filter.mjs`.

## Remaining (lab / owner)

- [ ] Lab: move the content of `~/.dsh/Companion/AGENTS.md` into `~/git/my/dsh-companion-workspace/AGENTS.md`. In 0.3, a cwd inside a child project with its own `.git` does not read the workspace file.
- [ ] Lab: `npm run prompt:audit -- --profile companion`, review it, then `--update` with the owner's OK. The Companion profile on disk still exposes the `chat` preset and `apply_patch`, which the generator turns off; regenerate it on the lab.
- [ ] Docker recipe not re-verified on 0.3: the image pins node:24 and 0.3 needs >=24.22.3.

## Post-migration fixes (2026-12-15)

- `dsh` did not start: the launcher imported `entryListSchema`, which cordis-plugin-include 1.2 removed. It now uses `parseEntryYaml`/`stringifyEntryYaml` (the overlay keeps `!!js`). Its tests used to look for the runtime under `/home/alex` and skipped; they now run (6/6).
- `dsh` was running on the system Node 18: the systemd environment had inherited `nvm_default_version=v25.7.0`. Fixed there, and the runtime now carries `bin/node` (a link to the Node that built it; node-pty is compiled for it). `~/.config/fish/functions/dsh.fish` puts `bin/` first on PATH. **Lab:** after reinstalling, update the same `dsh.fish` there (it is in the dotfiles).
- Browser tests pointed at a cache that no longer exists (`task05-stable`): 112 pass now. The 2 `workspace-write` cases fail on this host because `kernel.apparmor_restrict_unprivileged_userns=1` blocks the bwrap network namespace (environment, not 0.3; the profile uses danger-full-access).
