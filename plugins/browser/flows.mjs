/**
 * Saved flows: project YAML files of curated browser steps, run by the host as background jobs.
 *
 * A flow is data, never code: each step names one operation of the reviewed catalog (an
 * allowlist below) with JSON args, and the runner sends it through the same validated path as
 * a tool call (`invoke`, the broker's). What the YAML may add on top is small on purpose:
 * `{{inputs.x}}` / `{{out.x}}` string templates, `extract` (a field from a step's result, with
 * an optional regex), `retry`, and `handoff`, which moves the run to a visible agent-profile
 * window and waits for the owner (a captcha, a login).
 *
 * Self-healing loop: a failed step leaves the session open and the run `failed` with the step,
 * the error and a page snapshot. The agent edits the YAML (flows.save) and resumes with
 * flows.continue {reload:true}, which retries that step with the new definition. Every failure
 * is appended to `.journal.jsonl` next to the flows, the evidence for improving this plugin.
 */

import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { BrowserError, fail } from './errors.mjs';
import { validateCall } from './validation.mjs';
import { checkPace, lognormal, newSeed, rng } from './humanize.mjs';

export const FLOWS_DIR = join('.dsh', 'browser-flows');
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TEMPLATE = /\{\{\s*(inputs|out)\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;
const MAX_STEPS = 500;
const MAX_RUNS = 20;
const LOG_TAIL = 200;
const HANDOFF_WAIT_MS = 30 * 60 * 1000;
// Batches: one flow over a list of inputs, results as JSON lines under the flows directory.
export const BATCH_DIR = 'batches';
const MAX_BATCH_ITEMS = 200;
const MAX_LANES = 4;
// Between two items of a batch: short and irregular. The per-site breathing room comes from
// alternating lanes (the other site's run is this site's pause), not from long waits (owner,
// 2026-12-18: "só alternar, assim a gente cria uma latência").
export const DEFAULT_PACE = Object.freeze({ medianMs: 2500, sigma: 0.6, minMs: 800, maxMs: 12000 });
const DEFAULT_MAX_PER_HOUR = 120;
const HOUR_MS = 3600000;
const ACTIVE_BATCH = new Set(['running', 'pacing', 'paused']);
const HUMANIZED_OPS = new Set(['interact.click', 'interact.fill']);
// Failures worth one automatic retry with a fresh session (a widget that did not load, a slow
// page). Anything else pauses the batch for the agent at once.
const TRANSIENT = new Set(['TIMEOUT', 'DEADLINE_EXCEEDED', 'TARGET_NOT_FOUND', 'EXTRACT_FAILED', 'BACKEND_UNAVAILABLE', 'WORKER_DISCONNECTED', 'STALE_HANDLE', 'STALE_SNAPSHOT']);
const itemKey = inputs => JSON.stringify(Object.keys(inputs).sort().map(name => [name, String(inputs[name])]));

/**
 * Operations a step may name. Session/page ids are filled in by the runner. Left out on purpose:
 * anything sensitive or approval-gated (dialogs, uploads, exports, traces), captures, and the
 * disabled `advanced.*` branch: a background job has no owner at hand to approve them.
 */
export const FLOW_OPS = new Set([
  'session.open', 'session.close',
  'page.navigate', 'page.back', 'page.forward', 'page.reload', 'page.wait', 'page.frames',
  'observe.snapshot', 'observe.text', 'observe.attributes',
  'interact.click', 'interact.fill', 'interact.select', 'interact.check', 'interact.press', 'interact.hover', 'interact.scroll',
  'media.screenshot',
]);
const STEP_KEYS = new Set(['id', 'op', 'args', 'extract', 'retry', 'optional', 'note', 'pause', 'chance', 'humanize']);
const DEFAULT_KEYS = new Set(['retry', 'humanize', 'pace', 'minGapMs', 'maxPerHour']);
const HANDOFF_KEYS = new Set(['message', 'ifTextIncludes', 'url']);
const EXTRACT_KEYS = new Set(['from', 'regex', 'group', 'trim', 'required']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Structural check of a parsed flow; every problem is reported at once, with its step. */
export function checkFlow(flow) {
  const problems = [];
  if (!isObject(flow)) return ['the flow must be a YAML mapping'];
  for (const key of Object.keys(flow)) if (!['description', 'site', 'inputs', 'outputs', 'defaults', 'steps'].includes(key)) problems.push(`unknown top-level key "${key}"`);
  // site: which website the flow talks to; a batch never runs two lanes of one site.
  if (flow.site !== undefined && (typeof flow.site !== 'string' || !NAME.test(flow.site))) problems.push('site must match ^[a-z0-9][a-z0-9-]{0,63}$');
  if (flow.description !== undefined && typeof flow.description !== 'string') problems.push('description must be a string');
  if (flow.inputs !== undefined) {
    if (!isObject(flow.inputs)) problems.push('inputs must be a mapping of name -> {description, required, pattern}');
    else for (const [name, spec] of Object.entries(flow.inputs)) {
      if (!VAR.test(name)) problems.push(`input "${name}": invalid name`);
      if (spec !== null && !isObject(spec)) problems.push(`input "${name}": must be a mapping`);
      if (isObject(spec) && spec.pattern !== undefined) { try { new RegExp(spec.pattern); } catch { problems.push(`input "${name}": invalid pattern`); } }
    }
  }
  if (flow.outputs !== undefined && (!Array.isArray(flow.outputs) || flow.outputs.some(name => typeof name !== 'string' || !VAR.test(name)))) problems.push('outputs must be a list of field names');
  if (flow.defaults !== undefined) {
    if (!isObject(flow.defaults)) problems.push('defaults must be a mapping');
    else {
      for (const key of Object.keys(flow.defaults)) if (!DEFAULT_KEYS.has(key)) problems.push(`defaults: unknown key "${key}" (accepts ${[...DEFAULT_KEYS].join(', ')})`);
      const d = flow.defaults;
      if (d.humanize !== undefined && typeof d.humanize !== 'boolean') problems.push('defaults.humanize must be true or false');
      problems.push(...checkPace(d.pace, 'defaults.pace'));
      if (d.minGapMs !== undefined && !(Number.isInteger(d.minGapMs) && d.minGapMs >= 0 && d.minGapMs <= HOUR_MS)) problems.push('defaults.minGapMs must be an integer 0..3600000');
      if (d.maxPerHour !== undefined && !(Number.isInteger(d.maxPerHour) && d.maxPerHour >= 1 && d.maxPerHour <= 3600)) problems.push('defaults.maxPerHour must be an integer 1..3600');
    }
  }
  if (!Array.isArray(flow.steps) || flow.steps.length === 0) problems.push('steps must be a non-empty list');
  else if (flow.steps.length > MAX_STEPS) problems.push(`at most ${MAX_STEPS} steps`);
  else flow.steps.forEach((step, index) => {
    const at = `step ${index + 1}`;
    if (!isObject(step)) { problems.push(`${at}: must be a mapping`); return; }
    if ('handoff' in step) {
      const extra = Object.keys(step).filter(key => !['handoff', 'id', 'note'].includes(key));
      if (extra.length) problems.push(`${at}: a handoff step takes only handoff/id/note, not ${extra.join(', ')}`);
      const handoff = step.handoff;
      if (!isObject(handoff) || typeof handoff.message !== 'string' || !handoff.message) problems.push(`${at}: handoff needs a message for the owner`);
      else {
        for (const key of Object.keys(handoff)) if (!HANDOFF_KEYS.has(key)) problems.push(`${at}: unknown handoff key "${key}"`);
        if (handoff.ifTextIncludes !== undefined && (!Array.isArray(handoff.ifTextIncludes) || handoff.ifTextIncludes.some(text => typeof text !== 'string' || !text))) problems.push(`${at}: ifTextIncludes must be a list of strings`);
      }
      return;
    }
    for (const key of Object.keys(step)) if (!STEP_KEYS.has(key)) problems.push(`${at}: unknown key "${key}"`);
    if (typeof step.op !== 'string' || !FLOW_OPS.has(step.op)) problems.push(`${at}: op must be one of ${[...FLOW_OPS].join(', ')}`);
    if (step.args !== undefined && !isObject(step.args)) problems.push(`${at}: args must be a mapping`);
    if (step.retry !== undefined && (!Number.isInteger(step.retry) || step.retry < 0 || step.retry > 5)) problems.push(`${at}: retry must be an integer 0..5`);
    if (step.chance !== undefined && !(typeof step.chance === 'number' && step.chance > 0 && step.chance <= 1)) problems.push(`${at}: chance must be a number in (0, 1]`);
    if (step.humanize !== undefined && typeof step.humanize !== 'boolean') problems.push(`${at}: humanize must be true or false`);
    problems.push(...checkPace(step.pause, `${at}: pause`));
    if (step.extract !== undefined) {
      if (!isObject(step.extract)) problems.push(`${at}: extract must be a mapping of field -> {from, regex, group, trim, required}`);
      else for (const [field, spec] of Object.entries(step.extract)) {
        if (!VAR.test(field)) problems.push(`${at}: extract field "${field}": invalid name`);
        if (!isObject(spec)) { problems.push(`${at}: extract "${field}" must be a mapping`); continue; }
        for (const key of Object.keys(spec)) if (!EXTRACT_KEYS.has(key)) problems.push(`${at}: extract "${field}": unknown key "${key}"`);
        if (spec.regex !== undefined) { try { new RegExp(spec.regex); } catch { problems.push(`${at}: extract "${field}": invalid regex`); } }
      }
    }
  });
  return problems;
}

/** Replace templates inside every string of a JSON value; an unknown variable is an error. */
export function render(value, scope) {
  if (typeof value === 'string') {
    return value.replace(TEMPLATE, (_, kind, name) => {
      const source = scope[kind] ?? {};
      if (!(name in source)) fail('INVALID_ARGS', `Template {{${kind}.${name}}} has no value at this point of the flow.`);
      return String(source[name]);
    });
  }
  if (Array.isArray(value)) return value.map(item => render(item, scope));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, render(item, scope)]));
  return value;
}

/** A dotted path into a result (`data.text`, `refs.pageId`). */
function pick(value, path) {
  return String(path).split('.').reduce((current, key) => (current === null || current === undefined ? undefined : current[key]), value);
}

/** Fields a step extracts from its tool result; a required field that is missing fails the step. */
export function extractFields(result, extract = {}) {
  const fields = {};
  for (const [field, spec] of Object.entries(extract)) {
    let found = pick(result, spec.from ?? 'data.text');
    if (found !== undefined && found !== null && typeof found !== 'string') found = typeof found === 'object' ? JSON.stringify(found) : String(found);
    if (typeof found === 'string' && spec.regex !== undefined) {
      const match = new RegExp(spec.regex, 'm').exec(found);
      found = match ? (match[spec.group ?? (match.length > 1 ? 1 : 0)] ?? undefined) : undefined;
    }
    if (typeof found === 'string' && spec.trim !== false) found = found.replace(/\s+/g, ' ').trim();
    if ((found === undefined || found === '') && spec.required !== false) fail('EXTRACT_FAILED', `Field "${field}" was not found${spec.regex ? ` by /${spec.regex}/` : ''} in ${spec.from ?? 'data.text'}.`);
    if (found !== undefined) fields[field] = found;
  }
  return fields;
}

/** Inputs checked against the flow's declaration. */
export function checkInputs(flow, inputs = {}) {
  const declared = flow.inputs ?? {};
  const unknown = Object.keys(inputs).filter(name => !(name in declared));
  if (unknown.length) fail('INVALID_ARGS', `Unknown flow inputs: ${unknown.join(', ')}. Declared: ${Object.keys(declared).join(', ') || 'none'}.`);
  const values = {};
  for (const [name, spec] of Object.entries(declared)) {
    const value = inputs[name];
    if (value === undefined || value === null || value === '') {
      if (spec?.required !== false) fail('INVALID_ARGS', `Flow input "${name}" is required${spec?.description ? ` (${spec.description})` : ''}.`);
      continue;
    }
    if (!['string', 'number', 'boolean'].includes(typeof value)) fail('INVALID_ARGS', `Flow input "${name}" must be a string, number or boolean.`);
    if (spec?.pattern && !new RegExp(spec.pattern).test(String(value))) fail('INVALID_ARGS', `Flow input "${name}" does not match ${spec.pattern}.`);
    values[name] = value;
  }
  return values;
}

/** Saved flow files of one workspace, confined to `<workspace>/.dsh/browser-flows`. */
export class FlowStore {
  constructor(root, loadYaml) { this.root = root; this.dir = resolve(root, FLOWS_DIR); this.loadYaml = loadYaml; }

  path(name) {
    if (!NAME.test(name)) fail('INVALID_ARGS', 'Flow name must match ^[a-z0-9][a-z0-9-]{0,63}$.');
    const target = resolve(this.dir, `${name}.yml`);
    if (!target.startsWith(this.dir + sep)) fail('POLICY_DENIED', 'Flow path escapes the flows directory.');
    return target;
  }

  async parse(source) {
    const YAML = await this.loadYaml();
    let flow;
    try { flow = YAML.parse(source, { maxAliasCount: 0 }); }
    catch (error) { fail('INVALID_ARGS', `Flow YAML does not parse: ${String(error.message).split('\n')[0]}`); }
    const problems = checkFlow(flow);
    if (problems.length) fail('INVALID_ARGS', `Flow is invalid:\n- ${problems.slice(0, 20).join('\n- ')}`);
    return flow;
  }

  async list() {
    let names;
    try { names = (await readdir(this.dir)).filter(file => file.endsWith('.yml')).map(file => file.slice(0, -4)).filter(name => NAME.test(name)).sort(); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const flows = [];
    for (const name of names.slice(0, 200)) {
      try {
        const flow = await this.parse(await readFile(this.path(name), 'utf8'));
        flows.push({ name, description: flow.description ?? '', inputs: Object.keys(flow.inputs ?? {}), steps: flow.steps.length });
      } catch (error) { flows.push({ name, invalid: error.message.slice(0, 500) }); }
    }
    return flows;
  }

  async get(name) {
    let source;
    try { source = await readFile(this.path(name), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') fail('NOT_FOUND', `No saved flow "${name}" in ${relative(this.root, this.dir)}.`); throw error; }
    return { name, source, flow: await this.parse(source) };
  }

  async save(name, source) {
    const flow = await this.parse(source);
    const target = this.path(name);
    await mkdir(this.dir, { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, source.endsWith('\n') ? source : `${source}\n`, { mode: 0o644 });
    await rename(temporary, target);
    return { name, path: relative(this.root, target), flow };
  }

  /** One JSON line per failure: the raw material for refining the flow and the plugin. */
  async journal(entry) {
    try {
      await mkdir(this.dir, { recursive: true });
      await appendFile(join(this.dir, '.journal.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch { /* the journal is best-effort evidence, never a reason to fail a run */ }
  }
}

/**
 * Background runs of saved flows for one owner. `invoke(input, signal, callId)` performs one
 * browser operation exactly like a tool call and returns its canonical result.
 */
export class FlowRunner {
  constructor({ invoke, store, config, now = () => Date.now(), sleep }) {
    this.invoke = invoke; this.store = store; this.config = config;
    // Injectable clock and sleep, so pacing is testable; the default sleep wakes on every
    // changed() and re-checks its stop condition, so a cancel never waits out a pause.
    this.now = now; this.sleepImpl = sleep;
    this.runs = new Map();
    this.waiters = new Set();
    this.batch = undefined;
  }

  /** Resolves when the run's state satisfies `done`; every state change goes through changed(). */
  async until(run, done, stop = () => false) {
    while (!done(run.state) && !stop()) await new Promise(wake => this.waiters.add(wake));
    return run.state;
  }

  /** Sleeps up to `ms`; returns early once `stop()` is true (re-checked on every changed()). */
  async nap(ms, stop = () => false) {
    if (ms <= 0 || stop()) return;
    if (this.sleepImpl) return this.sleepImpl(ms);
    const end = this.now() + ms;
    while (!stop()) {
      const left = end - this.now();
      if (left <= 0) return;
      await new Promise(wake => {
        const done = () => { clearTimeout(timer); this.waiters.delete(done); wake(); };
        const timer = setTimeout(done, left);
        timer.unref?.();
        this.waiters.add(done);
      });
    }
  }

  batchPath(output) {
    if (!NAME.test(output)) fail('INVALID_ARGS', 'Batch output must match ^[a-z0-9][a-z0-9-]{0,63}$ (a file name, no path).');
    return join(this.store.dir, BATCH_DIR, `${output}.jsonl`);
  }

  /**
   * Saved flows over lists of inputs, as one background job. Each lane is one flow (one site)
   * with its items; the scheduler runs one item at a time, always from the lane that waited the
   * longest, so sites alternate and each one breathes while the other runs. Each item is an
   * ordinary run (same log, actors, handoff). A transient failure is retried once with a fresh
   * session; any other failure, or a handoff, pauses the whole batch (one run at a time, on
   * purpose): the agent fixes the run (flows.continue) or skips the item (flows.cancel {runId}).
   * Each finished item is one JSON line in its lane's output, after a header line with the seed;
   * a new batch with the same outputs skips the items already succeeded there, so it resumes.
   */
  async startBatch({ lanes, pace, seed } = {}) {
    if (!Array.isArray(lanes) || !lanes.length || lanes.length > MAX_LANES) fail('INVALID_ARGS', `A batch takes 1 to ${MAX_LANES} lanes.`);
    const paceProblems = checkPace(pace, 'pace');
    if (paceProblems.length) fail('INVALID_ARGS', paceProblems.join('; '));
    if (seed !== undefined && !(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 31)) fail('INVALID_ARGS', 'seed must be an integer 0..2147483647.');
    if (this.batch && ACTIVE_BATCH.has(this.batch.state)) fail('INVALID_STATE', 'A batch is already active for this agent; follow it with flows.status or stop it with flows.cancel {batchId}.');
    if ([...this.runs.values()].some(run => ['running', 'waiting_human'].includes(run.state))) fail('INVALID_STATE', 'A flow run is active for this agent; finish or cancel it before a batch.');
    const built = [];
    let total = 0;
    for (const [number, lane] of lanes.entries()) {
      if (!isObject(lane) || typeof lane.name !== 'string') fail('INVALID_ARGS', `Lane ${number + 1} needs a flow name.`);
      const items = lane.items;
      if (!Array.isArray(items) || !items.length) fail('INVALID_ARGS', `Lane ${number + 1} (${lane.name}) needs at least one item.`);
      total += items.length;
      const { flow } = await this.store.get(lane.name);
      const checked = items.map((item, index) => {
        try { return checkInputs(flow, item ?? {}); }
        catch (error) { fail('INVALID_ARGS', `Batch item ${index + 1} of ${lane.name}: ${error.message}`); }
      });
      const site = flow.site ?? lane.name;
      const path = this.batchPath(lane.output ?? lane.name);
      if (built.some(other => other.site === site)) fail('INVALID_ARGS', `Two lanes on site "${site}": a batch alternates between different sites, never two at once on one.`);
      if (built.some(other => other.path === path)) fail('INVALID_ARGS', `Two lanes write the same output ${relative(this.store.root, path)}.`);
      const done = new Set();
      // Items finished on this output by an earlier batch still count for minGapMs and
      // maxPerHour: a resume must not reset the site's pacing.
      const past = [];
      try {
        for (const line of (await readFile(path, 'utf8')).split('\n')) {
          if (!line.trim()) continue;
          try {
            const entry = JSON.parse(line);
            if (entry.state === 'succeeded' && entry.inputs) done.add(itemKey(entry.inputs));
            if (['succeeded', 'skipped'].includes(entry.state) && Date.parse(entry.at)) past.push(Date.parse(entry.at));
          } catch { /* a torn last line */ }
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const nowMs = this.now();
      const recent = past.filter(at => at > nowMs - HOUR_MS && at <= nowMs).sort((a, b) => a - b);
      const defaults = flow.defaults ?? {};
      built.push({
        name: lane.name, site, items: checked, path, done, index: 0,
        pace: pace ?? defaults.pace ?? DEFAULT_PACE, minGapMs: defaults.minGapMs ?? 0, maxPerHour: defaults.maxPerHour ?? DEFAULT_MAX_PER_HOUR,
        counts: { succeeded: 0, skipped: 0, reused: 0, retried: 0 }, lastAt: recent.at(-1), recent,
      });
    }
    if (total > MAX_BATCH_ITEMS) fail('INVALID_ARGS', `A batch takes at most ${MAX_BATCH_ITEMS} items across its lanes.`);
    const chosen = seed ?? newSeed();
    const batch = {
      batchId: `fb_${randomUUID()}`, seed: chosen, random: rng(chosen), lanes: built, state: 'running', lane: 0,
      runId: undefined, pacingUntil: undefined, startedAt: new Date().toISOString(), finishedAt: undefined, error: undefined,
    };
    this.batch = batch;
    void this.driveBatch(batch);
    return batch;
  }

  /** When a lane may run next: after its minimum gap and under its hourly ceiling. */
  readyAt(lane, now) {
    lane.recent = lane.recent.filter(at => at > now - HOUR_MS);
    const gap = lane.lastAt === undefined ? now : lane.lastAt + lane.minGapMs;
    const ceiling = lane.recent.length >= lane.maxPerHour ? lane.recent[lane.recent.length - lane.maxPerHour] + HOUR_MS : now;
    return Math.max(now, gap, ceiling);
  }

  async driveBatch(batch) {
    const stopped = () => batch.state === 'cancelled';
    try {
      await mkdir(join(this.store.dir, BATCH_DIR), { recursive: true });
      for (const lane of batch.lanes) {
        await appendFile(lane.path, `${JSON.stringify({ type: 'batch', at: new Date().toISOString(), batchId: batch.batchId, flow: lane.name, site: lane.site, seed: batch.seed, pace: lane.pace })}\n`);
      }
      for (;;) {
        if (stopped()) return;
        for (const lane of batch.lanes) {
          while (lane.index < lane.items.length && lane.done.has(itemKey(lane.items[lane.index]))) { lane.counts.reused += 1; lane.index += 1; }
        }
        const open = batch.lanes.filter(lane => lane.index < lane.items.length);
        if (!open.length) break;
        const now = this.now();
        // Earliest ready first; on a tie, the lane idle the longest (a lane never run counts as
        // idle forever): with no gaps configured this alternates the sites item by item.
        const lane = open.map(item => ({ item, at: this.readyAt(item, now) }))
          .sort((a, b) => a.at - b.at || (a.item.lastAt ?? -Infinity) - (b.item.lastAt ?? -Infinity))[0].item;
        const wait = this.readyAt(lane, now) - now;
        if (wait > 0) {
          batch.state = 'pacing'; batch.pacingUntil = new Date(Date.now() + wait).toISOString(); this.changed();
          await this.nap(wait, stopped);
          if (stopped()) return;
          batch.state = 'running'; batch.pacingUntil = undefined; this.changed();
          continue;
        }
        batch.lane = batch.lanes.indexOf(lane);
        const item = lane.items[lane.index];
        let run;
        for (let attempt = 0; ; attempt++) {
          if (stopped()) return;
          run = await this.start(lane.name, item, { batch, seed: Math.floor(batch.random() * 2 ** 31) });
          batch.runId = run.runId; this.changed();
          // cancelBatch may have landed while start() awaited: it saw the previous run, not this one.
          if (stopped()) { await this.cancel(run.runId); return; }
          await this.until(run, state => state !== 'running', stopped);
          if (run.state === 'failed' && attempt === 0 && TRANSIENT.has(run.failure?.code) && !stopped()) {
            lane.counts.retried += 1;
            await this.cancel(run.runId);
            continue;
          }
          break;
        }
        // Paused while the run waits on a person or on the agent's fix.
        while (['failed', 'waiting_human'].includes(run.state) && !stopped()) {
          batch.state = 'paused'; this.changed();
          await this.until(run, state => !['failed', 'waiting_human'].includes(state), stopped);
          if (!stopped()) { batch.state = 'running'; this.changed(); }
          await this.until(run, state => state !== 'running', stopped);
        }
        if (stopped()) return;
        batch.state = 'running';
        lane.lastAt = this.now(); lane.recent.push(lane.lastAt);
        const succeeded = run.state === 'succeeded';
        lane.counts[succeeded ? 'succeeded' : 'skipped'] += 1;
        const entry = { at: new Date(lane.lastAt).toISOString(), flow: lane.name, inputs: item, state: succeeded ? 'succeeded' : 'skipped', runId: run.runId, ...(succeeded ? { output: run.out } : { failure: run.failure ? { code: run.failure.code, message: run.failure.message.slice(0, 500) } : { code: 'CANCELLED' } }) };
        await appendFile(lane.path, `${JSON.stringify(entry)}\n`);
        lane.index += 1;
        this.changed();
        for (const other of batch.lanes) {
          while (other.index < other.items.length && other.done.has(itemKey(other.items[other.index]))) { other.counts.reused += 1; other.index += 1; }
        }
        if (batch.lanes.some(other => other.index < other.items.length)) await this.nap(lognormal(batch.random, lane.pace), stopped);
      }
      batch.state = 'succeeded';
    } catch (error) {
      if (batch.state !== 'cancelled') { batch.state = 'failed'; batch.error = String(error.message).slice(0, 500); }
    } finally {
      batch.finishedAt ??= new Date().toISOString();
      this.changed();
    }
  }

  async cancelBatch(batchId) {
    const batch = this.batch;
    if (!batch || batch.batchId !== batchId) fail('NOT_FOUND', 'No batch with this batchId (only the latest batch is kept).');
    if (ACTIVE_BATCH.has(batch.state)) {
      batch.state = 'cancelled'; batch.finishedAt = new Date().toISOString(); batch.pacingUntil = undefined;
      const run = batch.runId && this.runs.get(batch.runId);
      if (run && ['running', 'waiting_human', 'failed'].includes(run.state)) await this.cancel(run.runId);
      this.changed();
    }
    return batch;
  }

  changed() { for (const wake of this.waiters) wake(); this.waiters.clear(); }

  async start(name, inputs = {}, { keepSession = false, batch, seed } = {}) {
    // While a batch is active only the batch starts runs: a manual run would race its browser.
    if (!batch && this.batch && ACTIVE_BATCH.has(this.batch.state)) fail('INVALID_STATE', 'A batch is active for this agent; fix or skip its current run (flows.status), or stop it with flows.cancel {batchId}.');
    const { flow } = await this.store.get(name);
    const values = checkInputs(flow, inputs);
    if ([...this.runs.values()].some(run => ['running', 'waiting_human'].includes(run.state))) fail('INVALID_STATE', 'Another flow run is active for this agent; follow it with flows.status or stop it with flows.cancel.');
    const run = {
      runId: `fr_${randomUUID()}`, name, flow, inputs: values, out: {}, state: 'running', index: 0,
      sessionId: undefined, lastUrl: undefined, keepSession, log: [], failure: undefined, handoff: undefined,
      startedAt: new Date().toISOString(), finishedAt: undefined, controller: new AbortController(), calls: 0,
      ...(batch ? { batchId: batch.batchId } : {}),
      // Randomness of this run (chance, pause, humanize seeds): from the batch's seed when in one.
      random: rng(seed ?? newSeed()),
    };
    this.runs.set(run.runId, run);
    while (this.runs.size > MAX_RUNS) {
      const active = this.batch && ACTIVE_BATCH.has(this.batch.state) ? this.batch.batchId : undefined;
      const oldest = [...this.runs.values()].find(item => !['running', 'waiting_human'].includes(item.state) && !(active && item.batchId === active && ['failed'].includes(item.state)));
      if (!oldest) break;
      this.runs.delete(oldest.runId);
    }
    void this.drive(run);
    return run;
  }

  // actor: who did it. "flow" is a step of the saved flow (automatic); "agent" is a call the
  // agent made by hand on the run's session (self-healing), so the owner can tell them apart.
  note(run, entry) {
    run.log.push({ at: new Date().toISOString(), actor: 'flow', ...entry });
    if (run.log.length > LOG_TAIL) run.log.splice(0, run.log.length - LOG_TAIL);
    this.changed();
  }

  /** A tool call the agent made on a session a run owns: logged in that run as the agent's. */
  agentAction(sessionId, operation) {
    if (!sessionId) return;
    const run = [...this.runs.values()].find(item => item.sessionId === sessionId);
    if (run) this.note(run, { actor: 'agent', op: operation });
  }

  async call(run, op, args = {}) {
    const input = { operation: op, args };
    if (op !== 'session.open' && run.sessionId) input.sessionId = run.sessionId;
    // validateCall here gives the exact schema error (and the sensitive flag) before any effect.
    const { descriptor } = await validateCall(input, { config: this.config });
    if (descriptor.sensitive) fail('POLICY_DENIED', `${op} with these arguments needs the owner's approval; a flow cannot run it unattended.`);
    const result = await this.invoke(input, run.controller.signal, `${run.runId}:${++run.calls}`);
    if (op === 'session.open') { run.sessionId = result.refs?.sessionId ?? result.data?.sessionId; run.headed = args.headless === false; }
    if (op === 'session.close') { run.sessionId = undefined; run.headed = false; }
    const url = result.data?.url ?? (op === 'page.navigate' ? args.url : undefined);
    if (typeof url === 'string' && /^https?:/.test(url)) run.lastUrl = url;
    return result;
  }

  async pageText(run) {
    let text = '';
    try { text += (await this.call(run, 'observe.snapshot', { limit: 200 })).data?.snapshot ?? ''; } catch { /* page may be mid-navigation */ }
    // The ARIA snapshot already names iframes (an hCaptcha widget, say); body text needs the
    // CSS escape hatch, which is off unless the profile allows it.
    if (this.config.allowCss) {
      try { text += `\n${(await this.call(run, 'observe.text', { target: { kind: 'css', value: 'body' }, maxChars: 65536 })).data?.text ?? ''}`; } catch { /* idem */ }
    }
    return text;
  }

  async drive(run) {
    try {
      while (run.state === 'running' && run.index < run.flow.steps.length) {
        const step = run.flow.steps[run.index];
        if ('handoff' in step) {
          if (await this.handoff(run, step)) return; // waiting on the owner; flows.continue resumes
        } else {
          await this.step(run, step);
        }
        run.index += 1;
      }
      if (run.state !== 'running') return;
      const missing = (run.flow.outputs ?? []).filter(field => !(field in run.out));
      if (missing.length) fail('EXTRACT_FAILED', `The flow ended without its declared outputs: ${missing.join(', ')}.`);
      if (run.sessionId && !run.keepSession) await this.call(run, 'session.close').catch(() => {});
      run.state = 'succeeded'; run.finishedAt = new Date().toISOString();
      this.note(run, { event: 'succeeded', output: run.out });
    } catch (error) {
      await this.failed(run, error);
    }
  }

  async step(run, step) {
    const retries = step.retry ?? run.flow.defaults?.retry ?? 0;
    if (step.chance !== undefined) {
      const draw = run.random();
      if (draw >= step.chance) { this.note(run, { step: run.index + 1, op: step.op, skipped: 'CHANCE', draw: Math.round(draw * 1000) / 1000 }); return; }
    }
    // A short human look at the page before the step; a cancel ends it at once.
    if (step.pause) await this.nap(lognormal(run.random, step.pause), () => run.controller.signal.aborted || run.state !== 'running');
    for (let attempt = 0; ; attempt++) {
      if (run.controller.signal.aborted) fail('CANCELLED', 'Flow run cancelled.');
      try {
        const args = render(step.args ?? {}, { inputs: run.inputs, out: run.out });
        // A flow opens agent-profile sessions unless it says otherwise, so cookies and solved
        // challenges carry from one run (and one handoff) to the next.
        if (step.op === 'session.open' && args.profile === undefined && this.config.agentProfile) args.profile = 'agent';
        if (HUMANIZED_OPS.has(step.op) && (step.humanize ?? run.flow.defaults?.humanize) === true && args.humanize === undefined) {
          args.humanize = true; args.humanizeSeed = Math.floor(run.random() * 2 ** 31);
        }
        const result = await this.call(run, step.op, args);
        const fields = extractFields(result, step.extract);
        Object.assign(run.out, fields);
        this.note(run, { step: run.index + 1, op: step.op, ...(step.id ? { id: step.id } : {}), ...(Object.keys(fields).length ? { extracted: Object.keys(fields) } : {}) });
        return;
      } catch (error) {
        if (step.optional) { this.note(run, { step: run.index + 1, op: step.op, skipped: error.code ?? 'ERROR', message: String(error.message).slice(0, 300) }); return; }
        const permanent = ['INVALID_ARGS', 'POLICY_DENIED', 'UNKNOWN_OPERATION', 'CANCELLED'].includes(error.code);
        if (permanent || attempt >= retries) throw error;
        this.note(run, { step: run.index + 1, op: step.op, retry: attempt + 1, code: error.code ?? 'ERROR' });
        await new Promise(wake => setTimeout(wake, 1000 * (attempt + 1)));
      }
    }
  }

  /** Returns true when the run now waits on the owner. */
  async handoff(run, step) {
    const { message, ifTextIncludes, url } = step.handoff;
    if (ifTextIncludes?.length) {
      const text = (await this.pageText(run)).toLowerCase();
      if (!ifTextIncludes.some(needle => text.includes(needle.toLowerCase()))) {
        this.note(run, { step: run.index + 1, handoff: 'skipped', reason: 'none of ifTextIncludes on the page' });
        return false;
      }
    }
    const target = url ? render(url, { inputs: run.inputs, out: run.out }) : run.lastUrl;
    // Headed mode is a browser-wide setting: the headless session closes first (its cookies are
    // saved: agent profile), then the same URL opens in a visible window for the owner. When the
    // window is already visible the run just pauses in place: reopening would discard what the
    // flow filled in (a later handoff that asks the owner to press a captcha-guarded button).
    if (!(run.headed && run.sessionId)) {
      if (run.sessionId) await this.call(run, 'session.close');
      await this.call(run, 'session.open', { profile: 'agent', headless: false });
      if (target) await this.call(run, 'page.navigate', { url: target, waitUntil: 'domcontentloaded' });
    } else if (url) await this.call(run, 'page.navigate', { url: target, waitUntil: 'domcontentloaded' });
    run.state = 'waiting_human';
    run.handoff = { message: render(message, { inputs: run.inputs, out: run.out }), url: target, since: new Date().toISOString() };
    run.handoffTimer = setTimeout(() => {
      if (run.state === 'waiting_human') void this.failed(run, new BrowserError('DEADLINE_EXCEEDED', 'Nobody resumed the handoff in 30 minutes.'));
    }, HANDOFF_WAIT_MS);
    run.handoffTimer.unref?.();
    this.note(run, { step: run.index + 1, handoff: 'waiting', message: run.handoff.message });
    return true;
  }

  async failed(run, error) {
    if (['cancelled', 'succeeded'].includes(run.state)) return;
    const before = run.state;
    const step = run.flow.steps[run.index];
    const snapshot = run.sessionId && error.code !== 'CANCELLED' ? (await this.pageText(run)).slice(0, 8000) : undefined;
    // A cancel or a resume during the snapshot wins: never overwrite it with this failure.
    if (run.state !== before) return;
    run.state = error.code === 'CANCELLED' ? 'cancelled' : 'failed';
    run.finishedAt = new Date().toISOString();
    run.failure = {
      step: run.index + 1, op: step?.op ?? (step && 'handoff' in step ? 'handoff' : undefined), id: step?.id,
      code: error.code ?? 'ERROR', message: String(error.message).slice(0, 2000), url: run.lastUrl, snapshot,
      sessionOpen: Boolean(run.sessionId),
      next: run.sessionId
        ? 'Fix the step in the YAML (flows.get, then flows.save) and resume here with flows.continue {runId, reload:true}; or flows.cancel.'
        : (run.batchId ? 'The session is gone: fix the YAML, then flows.continue {runId, reload:true}, or skip the item with flows.cancel {runId}.' : 'The session is gone: fix the YAML and start again with flows.run.'),
    };
    this.note(run, { event: run.state, step: run.failure.step, code: run.failure.code, message: run.failure.message.slice(0, 300) });
    if (run.state === 'failed') await this.store.journal({ flow: run.name, step: run.failure.step, op: run.failure.op, code: run.failure.code, message: run.failure.message.slice(0, 500), url: run.lastUrl });
  }

  async resume(runId, { reload = false } = {}) {
    const run = this.get(runId);
    if (['waiting_human', 'failed'].includes(run.state) && [...this.runs.values()].some(item => item !== run && ['running', 'waiting_human'].includes(item.state))) fail('INVALID_STATE', 'Another flow run is active for this agent; finish or cancel it first.');
    // Load before touching the state: a flow that no longer parses leaves the run as it was.
    const reloaded = reload && ['waiting_human', 'failed'].includes(run.state) ? (await this.store.get(run.name)).flow : undefined;
    if (run.state === 'waiting_human') {
      clearTimeout(run.handoffTimer);
      this.note(run, { step: run.index + 1, handoff: 'resumed' });
      run.handoff = undefined; run.state = 'running'; run.index += 1;
    } else if (run.state === 'failed') {
      if (!run.sessionId) fail('INVALID_STATE', 'This run has no open session left; start it again with flows.run.');
      this.note(run, { step: run.index + 1, event: 'resumed', reload });
      run.failure = undefined; run.finishedAt = undefined; run.state = 'running';
      run.controller = new AbortController();
    } else fail('INVALID_STATE', `Run is ${run.state}; only waiting_human or failed runs resume.`);
    if (reloaded) run.flow = reloaded;
    void this.drive(run);
    return run;
  }

  async cancel(runId) {
    const run = this.get(runId);
    clearTimeout(run.handoffTimer);
    if (['running', 'waiting_human', 'failed'].includes(run.state)) {
      const wasRunning = run.state === 'running';
      run.state = 'cancelled'; run.finishedAt = new Date().toISOString();
      if (wasRunning) run.controller.abort();
      else if (run.sessionId) await this.call(run, 'session.close').catch(() => {});
      run.sessionId = undefined;
      this.note(run, { event: 'cancelled' });
    }
    return run;
  }

  get(runId) {
    const run = this.runs.get(runId);
    if (!run) fail('NOT_FOUND', 'No flow run with this runId (runs are kept in memory, the last 20).');
    return run;
  }

  async status(runId, waitMs = 0) {
    const pick = () => (runId ? [this.get(runId)] : [...this.runs.values()].slice(-MAX_RUNS));
    const busy = () => pick().some(run => run.state === 'running') || (!runId && ['running', 'pacing'].includes(this.batch?.state));
    if (waitMs > 0 && busy()) {
      await new Promise(wake => {
        const done = () => { clearTimeout(timer); this.waiters.delete(done); wake(); };
        const timer = setTimeout(done, waitMs);
        this.waiters.add(done);
      });
    }
    return pick().map(view);
  }

  batchView() { return this.batch ? batchView(this.batch) : undefined; }

  dispose() {
    // Stop the batch too and wake every sleeper (nap, status), or a pause keeps the process alive.
    if (this.batch && ACTIVE_BATCH.has(this.batch.state)) { this.batch.state = 'cancelled'; this.batch.finishedAt = new Date().toISOString(); }
    for (const run of this.runs.values()) { clearTimeout(run.handoffTimer); if (run.state === 'running') run.controller.abort(); }
    this.changed();
  }
}

/** What a run shows: never the controller, the flow object, or more than the log tail. */
export function view(run) {
  const total = run.flow.steps.length;
  const step = run.flow.steps[Math.min(run.index, total - 1)];
  return {
    runId: run.runId, flow: run.name, state: run.state,
    step: { index: Math.min(run.index + 1, total), total, op: step?.op ?? ('handoff' in (step ?? {}) ? 'handoff' : undefined), id: step?.id },
    output: run.out, sessionId: run.sessionId, startedAt: run.startedAt, finishedAt: run.finishedAt,
    ...(run.handoff ? { handoff: { ...run.handoff, next: 'Ask the owner (ask_user_question) to solve it in the visible window, then flows.continue {runId}.' } } : {}),
    ...(run.failure ? { failure: run.failure } : {}),
    // Who did what in this run: the saved flow (bot) or the agent by hand (self-healing).
    actors: run.log.reduce((count, entry) => { count[entry.actor === 'agent' ? 'agent' : 'flow'] += 1; return count; }, { flow: 0, agent: 0 }),
    ...(run.batchId ? { batchId: run.batchId } : {}),
    log: run.log.slice(-20),
  };
}

export function batchView(batch) {
  const sum = key => batch.lanes.reduce((total, lane) => total + lane.counts[key], 0);
  const current = batch.lanes[batch.lane] ?? batch.lanes[0];
  return {
    batchId: batch.batchId, state: batch.state, seed: batch.seed,
    flow: current.name, item: { index: Math.min(current.index + 1, current.items.length), total: current.items.length, inputs: current.items[Math.min(current.index, current.items.length - 1)] },
    lanes: batch.lanes.map(lane => ({ flow: lane.name, site: lane.site, item: { index: Math.min(lane.index + (lane.index < lane.items.length ? 1 : 0), lane.items.length), total: lane.items.length }, counts: lane.counts, output: lane.path })),
    counts: { succeeded: sum('succeeded'), skipped: sum('skipped'), reused: sum('reused'), retried: sum('retried') },
    runId: batch.runId, output: current.path, startedAt: batch.startedAt, finishedAt: batch.finishedAt,
    ...(batch.pacingUntil ? { pacingUntil: batch.pacingUntil } : {}),
    ...(batch.error ? { error: batch.error } : {}),
    ...(batch.state === 'paused' ? { next: 'The current run needs you: flows.status {runId} shows its failure or handoff. Fix it (flows.save, then flows.continue {runId, reload:true}), or skip the item with flows.cancel {runId}; flows.cancel {batchId} stops the batch.' } : {}),
  };
}
