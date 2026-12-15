# dsh-customs — DSH Plugins, Forks & Companion

Plugins, pinned forks and install tooling for the DeepSeek Harness (DSH), plus the
native Android Companion app. The runtime is built from pinned sources by
`tools/clean-install/`; personal configuration lives in dotfiles, not here.

- **[DSH Plugins](plugins/README.md):** recoverable removal (`trash`), research
  (`research`), browser automation (`browser`), managed plans, cost-aware scheduling
  (`peak-gate`), LLM resilience and the Companion host plugins.
- **[Android Companion](android/companion/README.md):** Jetpack Compose client with
  token handshakes, protected downloads and live session interaction.
- **[Agent rules](AGENTS.md):** the repositories in this directory and the prompt audit.

---

## Current Runtime

| Component | Version / pin | Source |
| --- | --- | --- |
| DSH | `@deepseek-ai/dsh` 0.3.0-rc.1, `@deepseek-ai/cordis` 4.2.0 | npm; one Cordis copy enforced by override |
| pi-ai | `@earendil-works/pi-ai` `1.10.0+alex.codex-default.3e49b1f07999` | built by the installer from `sources/pi-ai`: upstream pi v1.10.0 (commit `23b38e60`) plus three owner patches |
| TUI | `@deepseek-harness-tui/dsh-tui` 0.21.2 | fork `al4xdev/dsh-TUI`, branch `custom` at `b7e5aabb`: upstream v0.21.2 plus the stack in `frontend/dsh-tui/FORK.md` |
| Node | `^24.22.3 \|\| >=26.13.1` (DSH 0.3 engines) | this machine runs 26.15.0 through nvm |
| Toolchain | npm 12.2.0, pnpm 11.21.0, esbuild 0.28.2, node-pty 1.2.0-beta.15 | `versions` in `tools/clean-install/install.mjs` |

The TUI pin lives in [`tools/clean-install/forks-manifest.json`](tools/clean-install/forks-manifest.json),
the only fork in it. The installer also applies two hash-guarded SDK patches, and refuses
an SDK build whose hashes it has not reviewed:

- `protocol.mjs`: the session event catalog accepts `agent/self-heal`, so sessions
  with self-heal audits reopen;
- `agent-instructions.mjs`: the owner's AGENTS/CLAUDE files are standing rules, not
  optional guidance.

## Why These Forks and Plugins Exist (Design Rationale)

### pi-ai (`sources/pi-ai`)

A verified source snapshot of upstream pi v1.10.0, not a Git checkout:
`SOURCE-PROVENANCE.json` records the upstream commit, the source digest and every
file that differs from upstream. The three owner patches:

- **No implicit `reasoning: none` for Codex.** DSH's summarizer omits
  `reasoningEffort`; upstream turns that absence into `reasoning: none`, which Codex
  models reject. The fork sends no field, so the backend default applies; only an
  explicit `off` maps to `none`.
- **Replay-safe Codex WebSocket fallback.** A failed WebSocket attempt falls back to
  SSE, or retries a missing continuation, only while no assistant output was
  observed and no frame is still decoding, including a normal close (`1000`) after
  metadata-only events.
- **Provider-failure observer** (`subscribeProviderFailures`): typed failure facts
  from ten instrumented APIs, which `codex-transient-close` hands to the resilience
  controller.

The model catalog is taken verbatim from the published `pi-ai@1.10.0`. See
[the pi-ai guide](tools/pi-ai-fork/README.md).

### TUI (`frontend/dsh-tui`)

Upstream plus a short stack of atomic commits, each droppable once upstream absorbs
it: background question ownership, `updateCheck: false`, Markdown and source-range
helpers for scenes, an external `/plan` command for managed plans, managed-plan tool
results as Markdown, `Ctrl+G` grammar correction through `grammar-fix`, and
`sendUnknownCommands: false`. `FORK.md` in the checkout describes each one.

### Managed plans (`.plan/`) instead of native plan mode

Native plan modes either run unreviewed or lock the agent into a permission state
that blocks the tools it needs.

- **Versioned project artifacts:** plans are Markdown files in `.plan/` (`tasks/`,
  `backlog/`, `blocked/`, `para-o-dono/`, `closed/`), not hidden state.
- **Compare-and-swap store:** every change goes through a SQLite registry
  (`.plan/.state/store.sqlite`) with content hashes and `expected_revision`
  matching, so concurrent sessions cannot overwrite each other.
- **Auditable checkpoints:** staged proposals stay separate from approved and closed
  work, with an immutable history of decisions and evidence.

### Bash-first tools and recoverable removal

The dsh-tui `standard` preset is bash-first (2026-11-13). Frontier models trained on
Claude Code read, list and search through the shell, so tools that duplicate it only
cost prompt prefix and steer against training.

- **`bash-tools` / `fs-tools`:** the stock tools through thin adapters. `bash` gains
  the frontier shell practice in its description; one `read` covers text and images.
  There are no glob/grep tools.
- **`tool-result-clearing`:** old tool output leaves the prompt when the cache is cold
  or under pressure, before any summary.
- **`file-observation-coverage`:** an `edit` needs no prior read (its exact context is
  the proof); a `write` still needs the whole file read at its current version.
- **`trash` instead of `rm`:** recoverable moves to `/tmp/alex-dsh-trash-*`.

### LLM resilience

`llm-resilience` (controller6), `codex-transient-close` and `agent-self-heal` (owner7)
form one recovery path with one scheduler. Transient failures have no retry count
limit: the first ten waits grow from 7.03125 s to 60 min, then stay at 60 min. Terminal
errors stay terminal, explicit finite caps are honored, and typed provider minima
(Retry-After) are waited up to 24 h. Each failure chain gets one short
`harness warning:` (a new one only when the error code changes). Native `llm-retry`
must not run alongside it.
`npm run resilience:doctor` checks the SDK bridge, bundles and profiles without
writing anything.

### Android Companion: a private assistant, not only a remote viewer

- **Private connection:** Tailscale or private HTTPS with token handshakes, HTTP-only
  cookies and workspace boundaries. No third-party relay sees the sessions.
- **Research from the phone:** questions from mobile run the `research` plugin, which
  reads full pages and threads (web, Hacker News, Reddit) instead of search snippets.
- **Local evidence:** collected pages are stored in `.dumps/research/`; the model
  answers from them or queries them again on demand.

---

## Separation of Responsibilities

| Location | Responsibility |
| --- | --- |
| **dsh-customs** | Plugins, versions/pins, patches, build tooling, and generated wiring |
| **dotfiles** | Personal `.dsh` configuration, providers, preferences, shell launchers, and services |
| **DSH installation** | CLI and dependency graph produced by the recipe (`~/.local/share/dsh-cli`) |
| **Private data** | Sessions, attachments, credentials, and OAuth; never in a manifest or install |

This directory holds two git repositories: this one and the TUI checkout at
`frontend/dsh-tui`, which `.gitignore` hides. `npm run repos` reports both; see
[AGENTS.md](AGENTS.md). Unpublished local changes do not appear in a remote clone.

## Host Installation (New Machine with Dotfiles)

Installs the runtime and `dsh-tui` on a machine whose `~/.dsh` is already restored from
dotfiles, without Companion, web or systemd. It is the same pinned recipe as Docker
(`host.mjs` composes stages exported by `install.mjs`), running on the active Node.
See [task 130](.plan/tasks/130-Instalar-dsh-tui-sem-companion-em-maquina-nova-e-portabilidade-de-home.md).

```fish
# Prerequisites: restored dotfiles, Node ^24.22.3 or >=26.13.1 (nvm works) with its
# headers, git, g++/make/python3, network (npm/GitHub)
git clone https://github.com/al4xdev/dsh-customs.git ~/git/my/dsh-customs
cd ~/git/my/dsh-customs
node tools/clean-install/host.mjs --fresh
dsh   # fish function from dotfiles → local-model-launch.mjs → --profile dsh-tui
```

`--fresh` refuses an existing runtime or build. Besides the runtime in
`~/.local/share/dsh-cli`, it creates only what dotfiles does not carry, and only where
missing: the `frontend/dsh-tui` checkout (branch `custom`), the
`~/.dsh/profiles/{,dsh-tui/}node_modules` links to the runtime, a copy of
`tools/dsh-launcher/local-model-launch.mjs` in the runtime, and `bin/node`, a link to
the Node that built it. node-pty is compiled for that Node, so the fish `dsh` puts
`bin/` first on PATH: an nvm default change cannot move the TUI to another Node. It writes
`host-install-receipt.json` there. OAuth login is manual in the TUI; the first launch
shows the welcome guide (`Esc` skips). After installing, run the prompt audit
(see [AGENTS.md](AGENTS.md)).

The launcher adds the local NInfer server (`DSH_LOCAL_URL`) as the `strata-local`
route and bounds automatic compaction for each local model: `headroomTokens` is 8000,
or half of the room left after the output reservation when that is smaller, because
the shipped 65k default makes a local model compact far below its window. Presets
mount their own compaction service, so the policy is carried down the
`alex-research-*.yml` include chain instead of a single known include id.

**Portable profiles.** DSH anchors the loader `baseUrl` to the profile directory, and
`name:`/`path:` starting with `./` or `../` resolve relative to it. The `dsh-tui`
profile therefore uses relative paths (`../../../git/my/dsh-customs/plugins/...`) and
works under any HOME with the same layout. `node tools/profile-portable.mjs --profile NAME
[--from-home DIR] [--write]` converts a profile with absolute paths, proves the
structural equivalence and cascades renames of `alex-research-<hash>.yml`.

**Machine-only configuration** (corporate providers, default model) goes into
`~/.dsh/cordis.patch.yml`: a DSH layer applied after the profile and ignored by
dotfiles, so machine-specific data never reaches Git or another host.

## Profiles

Two profiles exist, both owned by dotfiles; propose profile changes to the owner
instead of editing them.

- **`dsh-tui`**: the terminal profile. Its `standard` preset is bash-first (see the
  comments in `~/.dsh/profiles/dsh-tui/cordis.patch.yml`), the subagent row uses
  `modelSelection` and `modelDiscovery`, and `fs-observation-policy` is re-enabled
  because DSH 0.3 ships it disabled.
- **`companion`**: the isolated backend for the Android app, generated by
  `tools/session-companion/profile.mjs`. Default model
  `deepseek-official/deepseek-flash` (`low` effort). Its instructions come from the
  project `AGENTS.md` of the Companion workspace (`~/git/my/dsh-companion-workspace`).
  The profile still names lab-only `/home/alex` paths.

## Clean Installation in Docker

[DOCKER-DSH.md](DOCKER-DSH.md) describes the isolated Docker recipe (`install.sh --fresh`,
Docker-only; no host OAuth or history enters the image). It has **not been re-verified
on DSH 0.3**; the host installation above is the verified path.

## Plugin Activation

After installing and restoring profiles via dotfiles:

```fish
node tools/activate.mjs --check --profile dsh-tui
# Review drift before writing:
node tools/activate.mjs --write --profile dsh-tui
```

Generation resolves paths from the current checkout and writes them **relative to the
profile directory**. The repository overlay uses the same spelling, because `--patch`
rows anchor in the profile that receives them, so it is identical on every machine with
the standard layout. Generation preserves the bytes outside the managed block, including
per-machine comments and config. It does not clone forks, build, install bundles, or
create missing profiles. The `yaml` dependency is pinned in this repository's lock.

Options: `--profile NAME` (repeatable), `--root DIR`, `--json`, `--check`, `--write`.
Without `--profile`, a sync can also update the repository overlay. Invalid manifests,
missing modules and multiple separated managed blocks are reported; nothing is guessed.
Lines within `# BEGIN/END alex-research activation` belong to `research-activation` and
are not part of the managed run; an isolated `- insert:` containing only `alex-*` lines
(the format the resilience migrator appends) is folded into the managed block.

## Native Browser

`plugins/browser` implements a single hierarchical tool `browser`, with public
Playwright 1.64.0 and a private SDK worker. Sessions and pages belong to the Agent;
screenshots, mobile, video and trace use dedicated artifacts, without arbitrary LLM code
execution. See [contract and setup](plugins/browser/README.md). Module presence or a
passing doctor does not prove a live rollout.

## Prompt Audit

After updating DSH, the TUI fork, plugins, presets or profiles, or reinstalling the
runtime, run `npm run prompt:audit`. It composes offline (no network, credentials or
model calls) the first request of a fresh session, fails if the harness text contains a
denylisted phrase ("playful" status line, "powered by DeepSeek Harness" identity,
preset personas, the AGENTS wrapper as "guidance"), and diffs the harness text against
`tools/prompt-audit/baseline/<profile>.txt`. `audit.mjs` audits `dsh-tui` when no
`--profile` is given. `capture.mjs` passes its overlays as files (DSH 0.3
`overlayPaths`) and boots a copy of the profile under `/tmp`, never the live profile:
rewriting a live `cordis.yml` reloads the lab Companion. AGENTS/CLAUDE files and owner
skills enter only as placeholders. Handling failures and approving `--update` is in
[AGENTS.md](AGENTS.md).

## Environment Configuration

The template [`.env.example`](.env.example) lists the configurable variables:

| Variable | Default / Fallback | Description | Scope |
| --- | --- | --- | --- |
| `DSH_HOME` | `~/.dsh` | Base directory for DSH profiles and runtime configs | Core |
| `XDG_DATA_HOME` | `~/.local/share` | Data root for the DSH CLI install and runtime packages | Core |
| `XDG_CACHE_HOME` | `~/.cache` | Cache directory (Playwright browsers, models) | Core |
| `DSH_COMPANION_ORIGIN` | `https://dsh.tail37b3d7.ts.net:8443` | Public HTTPS origin for Companion and mobile pairing | Companion / Network |
| `DSH_COMPANION_HOST` | `dsh.tail37b3d7.ts.net:8443` | Expected `Host:` header authority | Companion / Network |
| `DSH_COMPANION_CLI` | `$XDG_DATA_HOME/dsh-cli/node_modules/@deepseek-ai/dsh/lib/bin.js` | DSH CLI used to provision the Companion profile | Companion |
| `DSH_LOCAL_URL` | `http://127.0.0.1:8080/v1` | Local OpenAI-compatible server for the `strata-local` route | Launcher |
| `DSH_LOCAL_MODEL` | *(the single advertised model)* | Local model ID; required when the server advertises several | Launcher |
| `DSH_DEFAULT_MODEL` | *(unset: the profile decides)* | Pins the default model for one launch | Launcher |
| `DSH_DEFAULT_PROVIDER` | `openai-codex` | Provider for `DSH_DEFAULT_MODEL` | Launcher |
| `DSH_DEFAULT_EFFORT` | `low` | Reasoning effort for `DSH_DEFAULT_MODEL` | Launcher |
| `CONTEXT7_API_KEY` | *(none)* | Bearer token for Context7 library queries in `research` | Plugin: `research` |
| `KIOSKTUNES_PROJECT` | `~/git/my/kiosktunes-mcp` | Path to the KioskTunes music project (`SIMP_MCP_PROJECT` also accepted) | Plugin: `music` |
| `SIMP_MCP_UV` | `uv` | Path to the uv executable for the music environment | Plugin: `music` |
| `GRAMMAR_GPT_MODEL` | `openai-codex/gpt-6-sol` | GPT route for the live grammar check | Plugin: `grammar-fix` |
| `GRAMMAR_LOCAL_MODEL` | *(single advertised model)* | Local route for the live grammar check | Plugin: `grammar-fix` |
| `LLAMACPP_BASE_URL` | `http://127.0.0.1:8080` | Local server queried by the live grammar check | Plugin: `grammar-fix` |
| `DSH_PEAK_GATE` | *(unset)* | `off` bypasses the DeepSeek peak-hour hold for that process | Plugin: `peak-gate` |

## Documentation Map

| Path | Topic |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Repositories in this directory, prompt-audit rules |
| [`plugins/README.md`](plugins/README.md) | Plugin catalog, coupling matrix, activation model |
| [`plugins/browser/README.md`](plugins/browser/README.md) | Browser automation, Playwright, screenshots |
| [`plugins/research/README.md`](plugins/research/README.md) | Research tool, evidence dumps, connectors |
| [`plugins/research/REDDIT.md`](plugins/research/REDDIT.md) | Reddit read-only OAuth connector |
| [`plugins/peak-gate/README.md`](plugins/peak-gate/README.md) | DeepSeek peak/off-peak hold, `npm run peak:plan` |
| [`plugins/session/README.md`](plugins/session/README.md) | Session reader API and JSONL discovery |
| [`android/companion/README.md`](android/companion/README.md) | Android Companion architecture, UI and security |
| [`android/companion/NOTIFICATIONS.md`](android/companion/NOTIFICATIONS.md) | Android FCM push and background notifications |
| [`frontend/mobile-companion/README.md`](frontend/mobile-companion/README.md) | Mobile web frontend and the 3082 HTTP proxy |
| [`tools/companion-android/README.md`](tools/companion-android/README.md) | Android build, test, install and login scripts |
| [`tools/pi-ai-fork/README.md`](tools/pi-ai-fork/README.md) | pi-ai snapshot, patches and build |
| [`tools/task10-profile/README.md`](tools/task10-profile/README.md) | Base patch for the Docker profile seed, managed-plans UI checks |
| [`tools/anthropic-proxy/README.md`](tools/anthropic-proxy/README.md) | Capture of the exact Claude Code API request |
| [`DOCKER-DSH.md`](DOCKER-DSH.md) | Clean Docker install recipe and its status |

## Repository Map

- `plugins/`: local plugins. `plugins/activation.json` is the single activation list.
- `tools/activate.mjs`: generates only the managed `alex-*` blocks in profiles.
- `tools/clean-install/`: the install recipe. `host.mjs` for a host with dotfiles,
  `install.mjs` for Docker; `forks-manifest.json` pins the TUI, `checkouts.mjs` lists
  the dev checkouts, `pi.mjs` builds pi-ai.
- `tools/repos.mjs`: status and fast-forward for the repositories in this directory.
- `tools/resilience/`: recovery bundle builds, profile migration and `doctor.mjs`.
- `tools/session-companion/`: Companion profile generator, provisioning and pairing link.
- `tools/profile-portable.mjs` + `tools/profile-paths.mjs`: paths relative to the profile.
- `tools/dsh-launcher/local-model-launch.mjs`: launcher invoked by `dsh.fish` in dotfiles.
- `tools/prompt-audit/`: offline audit of the text the harness sends to the model.
- `tools/pi-ai-fork/`: pi-ai patch recipes and their checks.
- `sources/pi-ai/`: vendored pi-ai source snapshot.
- `docker/`: the clean-install image and the Android build/emulator images.
- `android/companion/`: Android app; `frontend/mobile-companion/`: web frontend and proxy.
- `frontend/dsh-tui/`: TUI fork checkout, gitignored.
- `.plan/`: task history. `.dumps/`: local evidence and fixtures, gitignored.

## Validation

```fish
npm run test:clean-install
npm run test:prompt-audit
npm run test:launcher
npm run test:portable
npm run test:resilience
npm run resilience:doctor
npm run test:lts:contracts
npm run test:peak-gate
npm run peak:plan
npm run test:project-mcp
npm run test:managed-plans
npm run test:session
npm run browser:doctor
npm run test:browser
npm run test:browser:live
```

Tests use isolated fixtures and controlled commands; they do not replace a real build or
an interactive check of the profile.
