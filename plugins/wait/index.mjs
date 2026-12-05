import { defineTool, stringOutput, assertActive } from '../common.mjs';

export const name = 'alex-wait';
export const inject = ['tools'];

export const DEFAULT_WAIT_SECONDS = 1;
export const MIN_WAIT_SECONDS = 0.01;
export const MAX_WAIT_SECONDS = 86400; // 24 hours (1 day maximum)

/**
 * Formats a duration in seconds into a friendly string (e.g. "5s", "120s (~2.0m)", "7200s (~2.0h)").
 */
export function formatDuration(seconds) {
  if (seconds >= 3600) {
    const hours = (seconds / 3600).toFixed(1).replace(/\.0$/, '');
    return `${seconds}s (~${hours}h)`;
  }
  if (seconds >= 60) {
    const mins = (seconds / 60).toFixed(1).replace(/\.0$/, '');
    return `${seconds}s (~${mins}m)`;
  }
  return `${seconds}s`;
}

/**
 * Validates and normalizes parameters for the wait tool.
 * Accepts `seconds` as primary, but also supports `minutes`, `hours`, `duration`,
 * or millisecond variants (`ms`, `duration_ms`) to be resilient.
 */
export function parseWaitArgs(args = {}) {
  let totalSeconds;

  if (args.hours !== undefined) {
    const hrs = Number(args.hours);
    if (!Number.isFinite(hrs) || Number.isNaN(hrs)) {
      throw new Error(`hours must be a finite positive number; received: ${args.hours}`);
    }
    totalSeconds = hrs * 3600;
  } else if (args.minutes !== undefined) {
    const mins = Number(args.minutes);
    if (!Number.isFinite(mins) || Number.isNaN(mins)) {
      throw new Error(`minutes must be a finite positive number; received: ${args.minutes}`);
    }
    totalSeconds = mins * 60;
  } else {
    let rawSec = args.seconds;
    if (rawSec === undefined && args.duration !== undefined) rawSec = args.duration;
    if (rawSec === undefined && (args.ms !== undefined || args.duration_ms !== undefined)) {
      rawSec = (args.ms ?? args.duration_ms) / 1000;
    }
    if (rawSec === undefined) {
      rawSec = DEFAULT_WAIT_SECONDS;
    }
    totalSeconds = Number(rawSec);
  }

  if (!Number.isFinite(totalSeconds) || Number.isNaN(totalSeconds)) {
    throw new Error(`seconds must be a finite positive number; received: ${args.seconds}`);
  }
  if (totalSeconds < MIN_WAIT_SECONDS) {
    throw new Error(`Duration must be at least ${MIN_WAIT_SECONDS}s; received: ${totalSeconds}s`);
  }
  if (totalSeconds > MAX_WAIT_SECONDS) {
    throw new Error(`Duration cannot exceed ${MAX_WAIT_SECONDS}s (24 hours); received: ${totalSeconds}s`);
  }

  let reason = '';
  if (args.reason !== undefined && args.reason !== null) {
    if (typeof args.reason !== 'string') {
      throw new Error('reason must be a string if provided');
    }
    reason = args.reason.trim();
  }

  return { seconds: totalSeconds, reason };
}

export const DEFAULT_IDLE_MAX_SECONDS = 120;

/**
 * Validate the plugin config. `idleMaxSeconds` caps a wait that nothing but the timer
 * (or the owner) can end; the clock-target keys of older configs are ignored.
 */
export function normalizeWaitConfig(config = {}) {
  const idleMaxSeconds = config.idleMaxSeconds ?? DEFAULT_IDLE_MAX_SECONDS;
  if (typeof idleMaxSeconds !== 'number' || !Number.isFinite(idleMaxSeconds)
    || idleMaxSeconds < MIN_WAIT_SECONDS || idleMaxSeconds > MAX_WAIT_SECONDS) {
    throw new Error(`wait: idleMaxSeconds must be a number between ${MIN_WAIT_SECONDS} and ${MAX_WAIT_SECONDS}`);
  }
  return { idleMaxSeconds };
}

/**
 * Whether something the waiting agent started can still end the wait with a notice:
 * a running background job it owns, or a running child agent.
 * @param ctx - plugin context; services are looked up lazily, as dsh-tool-jobs does.
 * @param agent - `exec.agent` of the waiting call.
 * @param signal - the turn's abort signal, forwarded to the child listing.
 * @returns `true`/`false`, or `undefined` when the host cannot tell (no agent, a
 * missing service or a failed query): then the wait is left uncapped.
 */
export async function hasPendingNotices(ctx, agent, signal) {
  const id = agent?.id;
  if (id === undefined) return undefined;
  const jobs = ctx.get?.('jobs'), subagents = ctx.get?.('subagents'), agents = ctx.get?.('agents');
  if (jobs === undefined || (subagents !== undefined && agents === undefined)) return undefined;
  try {
    if (jobs.list(id).some(job => job.status === 'running' || job.status === 'stopping')) return true;
    if (subagents === undefined) return false;
    // One-shot children are listed too; list_agents only hides them from the model.
    const children = await subagents.listChildren(id, signal);
    return children.some(child => child.kind !== 'diagnostic' && agents.get(child.id)?.status === 'running');
  } catch {
    return undefined;
  }
}

// dsh aborts a turn with a plain reason object (`{ kind: 'user' }` when the owner
// interrupts), not an Error, and the tool result then read "Error: [object Object]".
// Error reasons pass through untouched; anything else becomes a readable Error.
function abortError(reason, elapsedSeconds) {
  if (reason instanceof Error) return reason;
  const kind = typeof reason?.kind === 'string' ? reason.kind : typeof reason === 'string' ? reason : 'aborted';
  const rounded = elapsedSeconds >= 10 ? Math.round(elapsedSeconds) : Math.round(elapsedSeconds * 10) / 10;
  const elapsed = rounded > 0 ? ` after ${formatDuration(rounded)}` : '';
  return new Error(`Wait interrupted${elapsed} (${kind}).`, { cause: reason });
}

const elapsedText = startedMs => {
  const seconds = (Date.now() - startedMs) / 1000;
  return formatDuration(seconds >= 10 ? Math.round(seconds) : Math.round(seconds * 10) / 10);
};

/**
 * Pauses execution for the requested duration.
 * Hooks into AbortSignal for immediate, graceful cancellation. `onWake(callback)`, when
 * given, subscribes to "something arrived for this agent" and returns its unsubscribe; the
 * wait then ends at the first such arrival instead of at the timer.
 */
export async function waitDuration(seconds, reason, signal, onWake) {
  if (signal?.aborted) throw abortError(signal.reason, 0);
  const ms = Math.round(seconds * 1000);
  const started = Date.now();
  const suffix = reason ? ` (${reason})` : '';

  return new Promise((resolve, reject) => {
    let timer, unsubscribe;
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      unsubscribe?.();
    };
    const onAbort = () => {
      settle();
      reject(abortError(signal.reason, (Date.now() - started) / 1000));
    };

    timer = setTimeout(() => {
      settle();
      resolve(`Waited ${formatDuration(seconds)}${suffix}.`);
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
    unsubscribe = onWake?.(kind => {
      settle();
      resolve(`Wait ended early after ${elapsedText(started)}: a ${kind} message arrived for you and follows${suffix}.`);
    });
  });
}

// Inbox sources that do not end a wait: goal rounds are only queued while the agent is
// idle, and agent-instructions is a refresh of the owner's AGENTS files, not news.
const QUIET_SOURCES = new Set(['goal', 'agent-instructions']);
// Who sent an inbox message, in words the model can act on (kinds seen in real sessions).
const SENDERS = { user: 'user', 'agent-message': 'subagent', 'subagent-settled': 'subagent', 'tool-jobs': 'background job', 'managed-plan': 'plan review', 'user-approval': 'approval' };
function senderOf(message) {
  const kind = message?.source?.kind;
  if (QUIET_SOURCES.has(kind)) return undefined;
  return SENDERS[kind] ?? (typeof kind === 'string' && kind ? kind : 'new');
}

export function apply(ctx, config = {}) {
  const settings = normalizeWaitConfig(config);
  // The wait used to sleep through the very message it was waiting for: in 158 of 639
  // waits (200 sessions) a subagent report, job notice or owner message arrived during
  // the wait and the model sat on, 1 475 minutes in total, until the timer or an Esc.
  // Now any message queued for the waiting agent ends the wait at once.
  const wakers = new Map();
  ctx.on?.('agent/inbox/inserted', ({ agent, message }) => {
    const sender = senderOf(message);
    if (sender === undefined) return;
    for (const wake of [...(wakers.get(agent) ?? [])]) wake(sender);
  });
  const onWakeFor = agent => (agent === undefined ? undefined : callback => {
    const set = wakers.get(agent) ?? new Set();
    set.add(callback);
    wakers.set(agent, set);
    return () => { set.delete(callback); if (!set.size) wakers.delete(agent); };
  });

  ctx.tools.register(
    defineTool({
      name: 'wait',
      description:
        'Pause until a message arrives for you or the timer runs out. A subagent report, a background job notice or the user ends the wait at once, so it is how to hold while your subagents or jobs run when a goal is active: ending the turn then starts another goal round at once. '
        + 'To wait for something outside this session (a build, a CI run, a download, a server starting), start a background job that exits when it is done (`gh run watch`, `until curl -sf URL; do sleep 2; done`) and wait for its notice; a guessed duration is either too short or keeps the user waiting. '
        + `With nothing you started still running, a wait is capped at ${settings.idleMaxSeconds}s.`,
      parameters: {
        seconds: {
          type: 'number',
          description: `Longest time to wait, in seconds (e.g. 10, 300). Minimum ${MIN_WAIT_SECONDS}s, maximum ${MAX_WAIT_SECONDS}s (24h). Defaults to ${DEFAULT_WAIT_SECONDS}s.`,
        },
        minutes: {
          type: 'number',
          description: 'Alternative longest time in minutes (e.g. 5, 30, 60).',
        },
        hours: {
          type: 'number',
          description: 'Alternative longest time in hours (e.g. 1, 8). Up to 24.',
        },
        reason: {
          type: 'string',
          description: 'Optional description of what is being waited for (e.g. "Waiting for Vite dev server on port 5173").',
        },
      },
      output: stringOutput,
      async execute(args, exec) {
        assertActive(exec);
        const { seconds, reason } = parseWaitArgs(args);
        // Long timer-only waits were the ones the owner cut with Esc (release workflows,
        // Gradle and Docker builds asked for 8-20 min): with no job or child to post a
        // notice, cap them so the agent checks back instead of parking the session.
        const capped = seconds > settings.idleMaxSeconds
          && await hasPendingNotices(ctx, exec.agent, exec.signal) === false;
        const text = await waitDuration(capped ? settings.idleMaxSeconds : seconds, reason, exec.signal, onWakeFor(exec.agent));
        if (!capped || !text.startsWith('Waited ')) return text;
        return `${text} Capped from ${formatDuration(seconds)}: nothing you started is running, so no notice could end this wait. To wait for an outside process, run it as a background job and wait for its notice.`;
      },
    })
  );
}
