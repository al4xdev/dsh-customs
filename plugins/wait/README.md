# Wait Plugin (`alex-wait`)

A native, cancellation-aware pause and synchronization tool for DSH agents.

## Why this tool exists

In autonomous agent workflows, models often need to wait for asynchronous external events:
- A local dev server (e.g. Vite, Next.js, FastAPI, Docker) spinning up and binding to a port.
- A build watcher or compiler emitting output bundles.
- External webhook, database migration, or hardware/device state transitions.
- Debounce intervals or controlled rate pacing.

### The anti-patterns it solves

Without a native `wait` tool, LLMs fall into destructive patterns:
1. **`bash -c "sleep N"`**:
   Spawns an unnecessary shell subprocess, pollutes command history, risks tripping sandbox or security reconsiderations, and freezes the terminal output without visual progress.
2. **Busy-polling across turns**:
   The model issues rapid `curl` or `read` calls across dozens of turns, burning hundreds of thousands of tokens, flooding session logs, and frequently provoking the user to hit interrupt (`Interrupted · What should DeepSeek do instead?`).
3. **Shell while-loops**:
   Running scripts like `while ! nc -z ...; do sleep 1; done` in the foreground, where they hang invisibly until killed. As a background job the same loop is the right tool: its exit notice ends a `wait` the moment the port opens.

### Ends at the first message for the agent (2026-11-13)

A wait ends as soon as anything is queued in the waiting agent's inbox: a subagent
report or message, a background job notice, the owner writing, a plan review or an
approval (`agent/inbox/inserted`). Goal rounds and AGENTS-file refreshes do not end it.
Before this, the wait slept through the very report it was holding for: in 158 of 639
waits across 200 sessions such a message arrived during the wait, and the model sat on
for 1 475 minutes in total, until the timer ran out or the owner pressed Esc.

This is what makes `wait` the right call under an active goal: ending the turn there
starts the next goal round at once (the round driver does not look at running children),
so a model holding for subagents would otherwise burn empty rounds.

### Capped when nothing can end it (2026-12-04)

A wait longer than `idleMaxSeconds` (default `120`) is cut to that cap when the waiting
agent has no running background job and no running child agent: nothing could post a
notice, so only the timer or the owner would end it. The result says so and points the
model to the event-driven form: run the awaited process as a background job that exits
when it is done (`gh run watch`, `until curl -sf URL; do sleep 2; done`) and wait for its
notice. When the host cannot tell (no `jobs`/`subagents`/`agents` service, no calling
agent, a failed query) the wait stays uncapped.

Why: in the month before this change (208 sessions, 77 waits), waits that a notice could
end used 22% of the requested time on average, but the 8 waits the owner cut with Esc
were all long timers on outside processes: release workflows (480-600s), Gradle and
Docker builds (900-1200s), model downloads.

The clock targets `until` and `untilOffPeak` were removed in the same change: no call
used them that month, and `alex-peak-gate` already holds DeepSeek requests during peak
hours. `schedule.mjs` stays here as the schedule module of `plugins/peak-gate`.

---

## Tool Specification

- **Tool Name**: `wait`
- **Profiles**: `dsh-tui`, `companion`.
- **Parameters**:
  - `seconds` (`number`, optional): Longest time to wait, in seconds (e.g. `10`, `300`). Defaults to `1`.
  - `minutes` (`number`, optional): Alternative longest time in minutes.
  - `hours` (`number`, optional): Alternative longest time in hours, up to `24`.
  - `reason` (`string`, optional): Human-readable explanation of why the wait is occurring (e.g. `"Waiting for Vite server on port 5173"`).
- **Config**: `idleMaxSeconds` (default `120`), the cap described above.
- **Execution bounds**:
  - Minimum: `0.01s` (10ms)
  - Maximum: `86400s` (24 hours), or `idleMaxSeconds` with nothing running
- **Output**:
  - `Waited 5s (Waiting for Vite server on port 5173).`
  - `Wait ended early after 42s: a subagent message arrived for you and follows (critic running).`
  - `Waited 120s (~2m) (Gradle build). Capped from 1200s (~20m): nothing you started is running, ...`
- **Cancellation**:
  - Directly bound to the turn's `AbortSignal` (`exec.signal`).
  - If the user presses `Esc` or `Ctrl+C`, the timer is immediately cleared and the call is rejected with the abort reason without leaving hanging timers or orphan processes.

---

## Guide for Large Models: Future DSH TUI Visual Integration

> **ATTENTION (FOR LARGER MODELS / FUTURE ARCHITECTURAL IMPLEMENTATION)**:  
> When tasked with integrating this tool into the DSH TUI (`packages/tui` / Ink React terminal interface), read this section carefully before editing UI components. The TUI is highly sensitive to layout jitter, re-render thrashing, and terminal cursor desynchronization.

### 1. The UX Objective
When the model invokes `wait`:
- **Do not** display a generic spinner that looks identical to a hung command.
- **Do not** clear or overwrite historical terminal output.
- **Do**:
  1. Render a dedicated countdown indicator: e.g. `⏳ Waiting: 3.4s / 5.0s remaining...` (or a compact progress bar `[████░░░░░░] 40%`).
  2. Display the `reason` field prominently in the active activity line (e.g., `Reason: Waiting for Vite server on port 5173`).
  3. When completed, collapse cleanly into the standard completed tool card: `✔ wait 5s (Waiting for Vite server on port 5173)`.

### 2. Ink / React Architecture in DSH TUI
The TUI is implemented in React with Ink (`react-ink`). Ink transforms JSX nodes into ANSI escape sequences printed to `stdout`.

Key architectural principles when touching TUI code:
- **TUI state is delicate**:
  Uncontrolled re-renders at high frequency (e.g., 60fps or 10ms intervals) will overwhelm the terminal emulator, trigger screen flickering, and cause cursor jump bugs.
- **Throttled tick rate**:
  Any countdown hook or component must throttle UI updates to at most **4 Hz to 10 Hz** (every 100ms to 250ms), or 1 Hz (once per second) for durations longer than 10 seconds.
- **Strict cleanup on unmount**:
  Always clear timers (`clearInterval`, `clearTimeout`) in `useEffect` cleanup return functions. If an agent run is interrupted or cancelled, unmounting an active countdown component must never attempt state updates on unmounted Ink components.

### 3. Handling User Interruption (Esc / Ctrl+C)
- When the user interrupts via `Esc` or `Ctrl+C`, the DSH runtime aborts `exec.signal`.
- The `wait` tool immediately stops and rejects.
- The TUI component must catch the abort state gracefully:
  - Transition immediately to an `Interrupted` or `Cancelled` badge.
  - Display the time elapsed before cancellation (e.g., `Cancelled after 2.1s of 10.0s`).
  - Clean up all intervals without throwing React state warnings.

### 4. Component Placement Checklist
When implementing the visual component in the TUI:
1. Locate the tool execution renderer component (typically where `bash`, `read`, and `browser` tool calls render active spinners).
2. Check if `exec.name === 'wait'`.
3. Read `exec.arguments.seconds` (or normalized seconds) and `exec.arguments.reason`.
4. Render a specialized `WaitActivityView` component containing:
   - Remaining time countdown.
   - Total expected time.
   - Descriptive reason tag.
5. Ensure fallbacks exist when `reason` is omitted or empty.
6. Verify terminal width constraints (`stdout.columns`): if width is under 60 columns, truncate or wrap the reason gracefully without breaking Ink flex layout.
