// Human-like timing and pointer movement for RPA flows (plan 26, 2026-12-18).
//
// Why: a flow that clicks the exact centre of every target after the same delay and pastes whole
// values is easy to tell from a person; captcha vendors weigh that against the IP's reputation.
// Every latency here is drawn from a log-normal (most short, a few long, never the same twice),
// every random choice comes from a seeded generator, so a batch can be replayed.
//
// Hard rule: humanize changes only *how* a target is reached, never *which* target. A click
// lands strictly inside the target's box and is checked against elementFromPoint first; when
// the check fails the caller falls back to the plain Playwright click.

/** Seeded PRNG (mulberry32): fast, 32-bit state, good enough for timing jitter. */
export function rng(seed) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const newSeed = () => Math.floor(Math.random() * 2 ** 31);

/** Standard normal by Box-Muller from a uniform source. */
export function normal(random) {
  const u = Math.max(random(), Number.EPSILON);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** A log-normal draw with the given median and sigma, clamped to [minMs, maxMs]; integer ms. */
export function lognormal(random, { medianMs, sigma = 0.5, minMs = 0, maxMs = Infinity }) {
  const value = medianMs * Math.exp(sigma * normal(random));
  return Math.round(Math.min(maxMs, Math.max(minMs, value)));
}

export function checkPace(pace, where = 'pace') {
  const problems = [];
  if (pace === undefined) return problems;
  if (pace === null || typeof pace !== 'object' || Array.isArray(pace)) return [`${where} must be a mapping {medianMs, sigma, minMs, maxMs}`];
  for (const key of Object.keys(pace)) if (!['medianMs', 'sigma', 'minMs', 'maxMs'].includes(key)) problems.push(`${where}: unknown key "${key}"`);
  for (const key of ['medianMs', 'minMs', 'maxMs']) if (pace[key] !== undefined && !(Number.isFinite(pace[key]) && pace[key] >= 0 && pace[key] <= 600000)) problems.push(`${where}.${key} must be 0..600000 ms`);
  if (pace.sigma !== undefined && !(Number.isFinite(pace.sigma) && pace.sigma >= 0 && pace.sigma <= 3)) problems.push(`${where}.sigma must be 0..3`);
  if (pace.minMs !== undefined && pace.maxMs !== undefined && pace.minMs > pace.maxMs) problems.push(`${where}: minMs > maxMs`);
  if (pace.medianMs === undefined) problems.push(`${where}.medianMs is required`);
  return problems;
}

// Micro-latencies of one interaction (ms).
export const TIMING = Object.freeze({
  beforeClick: { medianMs: 350, sigma: 0.45, minMs: 150, maxMs: 900 },
  press: { medianMs: 70, sigma: 0.3, minMs: 40, maxMs: 120 },
  key: { medianMs: 115, sigma: 0.35, minMs: 60, maxMs: 220 },
  moveStep: { medianMs: 9, sigma: 0.5, minMs: 3, maxMs: 30 },
  nearMiss: { medianMs: 180, sigma: 0.4, minMs: 80, maxMs: 450 },
});

/** A point inside the box: normal around the centre, truncated to the 15–85% band of each side. */
export function pickPoint(random, box) {
  const along = () => Math.min(0.85, Math.max(0.15, 0.5 + 0.17 * normal(random)));
  return { x: box.x + box.width * along(), y: box.y + box.height * along() };
}

/** Cubic Bézier from `from` to `to` with two jittered control points; `steps` points, ending at `to`. */
export function bezierPath(random, from, to, steps) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const span = Math.hypot(dx, dy) || 1;
  const bend = () => (random() - 0.5) * Math.min(120, span * 0.4);
  const c1 = { x: from.x + dx * 0.3 + bend(), y: from.y + dy * 0.3 + bend() };
  const c2 = { x: from.x + dx * 0.7 + bend(), y: from.y + dy * 0.7 + bend() };
  const points = [];
  for (let i = 1; i <= steps; i++) {
    // Ease in-out: slow start, fast middle, slow arrival, like a hand.
    const s = i / steps, t = s < 0.5 ? 2 * s * s : 1 - (-2 * s + 2) ** 2 / 2;
    const u = 1 - t;
    points.push({
      x: u ** 3 * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * to.x,
      y: u ** 3 * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * to.y,
    });
  }
  points[points.length - 1] = { ...to };
  return points;
}

const inside = (box, p) => p.x > box.x && p.y > box.y && p.x < box.x + box.width && p.y < box.y + box.height;

/**
 * Moves the mouse like a hand and clicks inside `handle`. Returns false (nothing clicked) when
 * the target cannot be verified at the chosen point, so the caller uses the plain click.
 * `state.mouse` keeps the last pointer position across calls of one page.
 */
export async function humanClick({ page, handle, random, sleep, state = {}, button = 'left', clickCount = 1, deadline = Infinity, now = () => Date.now() }) {
  // Each mouse.move is a browser round trip (tens of ms on Firefox BiDi): the path and the pauses
  // shrink against the real clock so the whole click ends before `deadline`, never after.
  const budget = () => deadline - now();
  const nap = async ms => { const left = budget(); if (left > 400) await sleep(Math.min(ms, Math.floor((left - 400) / 4))); };
  await handle.scrollIntoViewIfNeeded?.().catch?.(() => {});
  const box = await handle.boundingBox();
  if (!box || box.width < 2 || box.height < 2) return false;
  const target = pickPoint(random, box);
  const start = state.mouse ?? { x: Math.max(1, target.x - 150 - random() * 250), y: Math.max(1, target.y + (random() - 0.3) * 200) };
  const travel = async (from, to) => {
    const steps = budget() < 2500 ? 4 + Math.floor(random() * 4) : 12 + Math.floor(random() * 19);
    for (const [i, point] of bezierPath(random, from, to, steps).entries()) {
      // Out of time: jump to the end of the path (the press point itself is never skipped).
      if (budget() < 1200 && i < steps - 1) continue;
      await page.mouse.move(point.x, point.y);
      await nap(lognormal(random, TIMING.moveStep));
    }
    state.mouse = { ...to };
  };
  let from = start;
  if (random() < 0.2 && budget() > 3000) {
    // Pass near the target first, never pressing: 10–40 px outside one side of the box.
    const gap = 10 + random() * 30, side = Math.floor(random() * 4);
    const near = side === 0 ? { x: box.x - gap, y: target.y } : side === 1 ? { x: box.x + box.width + gap, y: target.y } : side === 2 ? { x: target.x, y: box.y - gap } : { x: target.x, y: box.y + box.height + gap };
    await travel(from, near);
    await nap(lognormal(random, TIMING.nearMiss));
    from = near;
  }
  await travel(from, target);
  await nap(lognormal(random, TIMING.beforeClick));
  // Verify, in the target's own frame, that the topmost element at the point is the target (or
  // inside it), and that the box did not move meanwhile.
  const settled = await handle.boundingBox();
  if (!settled || !inside(settled, target)) return false;
  // The point relative to the box maps onto the element's own client rect inside its frame, at
  // any iframe depth (borders and padding included), without summing frame offsets.
  const hit = await handle.evaluate((element, rel) => {
    const rect = element.getBoundingClientRect();
    const found = document.elementFromPoint(rect.x + rel.x * rect.width, rect.y + rel.y * rect.height);
    return Boolean(found && (found === element || element.contains(found)));
  }, { x: (target.x - settled.x) / settled.width, y: (target.y - settled.y) / settled.height });
  if (!hit) return false;
  for (let i = 0; i < clickCount; i++) {
    await page.mouse.down({ button });
    await nap(lognormal(random, TIMING.press));
    await page.mouse.up({ button });
    if (i + 1 < clickCount) await nap(lognormal(random, { medianMs: 110, sigma: 0.2, minMs: 70, maxMs: 160 }));
  }
  return true;
}

/**
 * Types `value` into `handle` key by key with log-normal gaps. The field is focused by a human
 * click when possible and emptied first. Everything runs against the real clock: the click gets
 * at most 40% of the budget, and each gap shrinks to what is left for the remaining keys (a key
 * costs a browser round trip, measured as it goes), so a long value or a slow browser is typed
 * faster instead of timing out.
 */
export async function humanType({ page, handle, random, sleep, state = {}, value, budgetMs = 5000, now = () => Date.now() }) {
  const start = now();
  const deadline = start + budgetMs - 800; // margin for the worker's own reply
  if (!(await humanClick({ page, handle, random, sleep, state, deadline: start + budgetMs * 0.4, now }))) await handle.click();
  await handle.fill('');
  const chars = [...String(value)];
  let typed = 0, cost = 0;
  for (let i = 0; i < chars.length; i++) {
    const before = now();
    await page.keyboard.type(chars[i]);
    cost += now() - before; typed += 1;
    if (i + 1 === chars.length) break;
    const keysLeft = chars.length - typed;
    const spare = deadline - now() - keysLeft * (cost / typed);
    const gap = Math.min(lognormal(random, TIMING.key), Math.max(0, Math.floor(spare / keysLeft)));
    if (gap > 0) await sleep(gap);
  }
}
