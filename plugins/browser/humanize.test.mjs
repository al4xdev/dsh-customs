import test from 'node:test';
import assert from 'node:assert/strict';
import { bezierPath, checkPace, humanClick, humanType, lognormal, pickPoint, rng } from './humanize.mjs';

const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };

test('log-normal pauses: median near the target, always inside the bounds, with a tail, reproducible by seed', () => {
  const pace = { medianMs: 2500, sigma: 0.6, minMs: 800, maxMs: 12000 };
  const random = rng(42);
  const draws = Array.from({ length: 10000 }, () => lognormal(random, pace));
  assert.ok(Math.abs(median(draws) - 2500) / 2500 < 0.1, `median ${median(draws)}`);
  assert.ok(draws.every(ms => ms >= 800 && ms <= 12000 && Number.isInteger(ms)));
  assert.ok(draws.filter(ms => ms > 6000).length > 100, 'a right tail exists');
  assert.ok(new Set(draws).size > 3000, 'never a fixed interval');
  const again = rng(42);
  assert.deepEqual(Array.from({ length: 50 }, () => lognormal(again, pace)), draws.slice(0, 50));
  assert.deepEqual(checkPace({ medianMs: 1, minMs: 5, maxMs: 2 }), ['pace: minMs > maxMs']);
  assert.ok(checkPace({ sigma: 1 }).includes('pace.medianMs is required'));
});

test('the click point stays in the 15–85% band of the target and the path ends exactly on it', () => {
  const random = rng(7);
  const box = { x: 100, y: 200, width: 80, height: 30 };
  for (let i = 0; i < 2000; i++) {
    const p = pickPoint(random, box);
    assert.ok(p.x >= 112 && p.x <= 168 && p.y >= 204.5 && p.y <= 225.5, JSON.stringify(p));
  }
  const path = bezierPath(random, { x: 0, y: 0 }, { x: 300, y: 120 }, 20);
  assert.equal(path.length, 20);
  assert.deepEqual(path.at(-1), { x: 300, y: 120 });
});

function fakePage() {
  const events = [];
  let at = { x: 0, y: 0 };
  return {
    events,
    mouse: {
      move: async (x, y) => { at = { x, y }; events.push(['move', x, y]); },
      down: async () => events.push(['down', at.x, at.y]),
      up: async () => events.push(['up', at.x, at.y]),
    },
    keyboard: { type: async ch => events.push(['key', ch]) },
  };
}
function fakeHandle(box, { hit = true } = {}) {
  const calls = [];
  return {
    calls,
    scrollIntoViewIfNeeded: async () => {},
    boundingBox: async () => ({ ...box }),
    ownerFrame: async () => ({ parentFrame: () => null }),
    evaluate: async () => hit,
    click: async () => calls.push('plain-click'),
    fill: async value => calls.push(['fill', value]),
  };
}

test('humanize changes how, never which: every press lands inside the target; an unverified point clicks nothing', async () => {
  const box = { x: 400, y: 300, width: 60, height: 24 };
  for (let seed = 1; seed <= 200; seed++) {
    const page = fakePage();
    const sleeps = [];
    const ok = await humanClick({ page, handle: fakeHandle(box), random: rng(seed), sleep: async ms => sleeps.push(ms) });
    assert.equal(ok, true);
    const presses = page.events.filter(([kind]) => kind === 'down' || kind === 'up');
    assert.equal(presses.length, 2);
    for (const [, x, y] of presses) assert.ok(x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height, `seed ${seed}: ${x},${y}`);
    assert.ok(sleeps.some(ms => ms >= 150 && ms <= 900), 'a pause before the click');
  }
  const page = fakePage();
  assert.equal(await humanClick({ page, handle: fakeHandle(box, { hit: false }), random: rng(3), sleep: async () => {} }), false);
  assert.equal(page.events.some(([kind]) => kind === 'down'), false);
});

test('humanized typing types the exact value key by key, with varying gaps that fit the action budget', async () => {
  const page = fakePage();
  const handle = fakeHandle({ x: 10, y: 10, width: 200, height: 30 });
  const gaps = [];
  await humanType({ page, handle, random: rng(11), sleep: async ms => gaps.push(ms), value: '05480299000142', budgetMs: 5000 });
  assert.equal(page.events.filter(([kind]) => kind === 'key').map(([, ch]) => ch).join(''), '05480299000142');
  assert.deepEqual(handle.calls.find(call => Array.isArray(call)), ['fill', '']);
  const keyGaps = gaps.slice(-13);
  assert.ok(new Set(keyGaps).size >= 10, 'gaps vary');
  // A slow browser: each move and key costs a round trip. Everything must end inside the budget.
  for (const seed of [1, 2, 3, 4, 5]) {
    const clock = { t: 0 };
    const slow = fakePage();
    for (const kind of ['move', 'down', 'up']) { const real = slow.mouse[kind]; slow.mouse[kind] = async (...a) => { clock.t += 40; return real(...a); }; }
    const realType = slow.keyboard.type; slow.keyboard.type = async ch => { clock.t += 60; return realType(ch); };
    await humanType({ page: slow, handle: fakeHandle({ x: 10, y: 10, width: 200, height: 30 }), random: rng(seed), sleep: async ms => { clock.t += ms; }, now: () => clock.t, value: 'x'.repeat(40), budgetMs: 5000 });
    assert.equal(slow.events.filter(([kind]) => kind === 'key').length, 40);
    assert.ok(clock.t <= 4300, `seed ${seed}: typed in ${clock.t} ms of a 5000 ms budget`);
  }
});
