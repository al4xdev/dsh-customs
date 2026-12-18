// Regression of the lanes critic (2026-12-18): humanClick verified the point with summed frame
// offsets, which double-counted nested iframes and ignored borders; every press must land and verify.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { humanClick, rng } from './humanize.mjs';
// Real Chromium from the plugin's own runtime: the iframe geometry is what a fake cannot model.
const require = createRequire(new URL('./runtime/', import.meta.url));
const { chromium } = require('playwright-core');
const inner = `<body style="margin:0"><button id=b style="position:absolute;left:20px;top:30px;width:120px;height:50px" onclick="parent.postMessage('hit','*')">x</button><script>window.hits=0;b.onclick=()=>{window.hits++}</script>`;
const mid = `<body style="margin:0"><iframe id=f srcdoc='${inner.replace(/'/g,'&#39;')}' style="position:absolute;left:100px;top:80px;width:400px;height:300px;border:${'BORDER'}px solid red;padding:0"></iframe>`;
for (const [label, border, nested] of [['single, no border',0,false],['single, 10px border',10,false],['nested 2 levels',0,true]]) {
test(label, async () => {
  const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const innerDoc = inner;
  const html = nested
    ? `<body style="margin:0"><iframe style="position:absolute;left:200px;top:100px;width:600px;height:500px;border:0" srcdoc="${('<body style=\'margin:0\'><iframe style=\'position:absolute;left:100px;top:80px;width:400px;height:300px;border:0\' srcdoc=\''+innerDoc.replace(/'/g,'&#39;')+'\'></iframe>').replace(/&/g,'&amp;').replace(/"/g,'&quot;')}"></iframe>`
    : `<body style="margin:0"><iframe style="position:absolute;left:100px;top:80px;width:400px;height:300px;border:${border}px solid red" srcdoc="${innerDoc.replace(/"/g,'&quot;')}"></iframe>`;
  await page.setContent(html);
  await page.waitForTimeout(500);
  let frame = page.frames().find(f => f !== page.mainFrame() && !f.childFrames().length);
  const handle = await frame.locator('#b').elementHandle();
  const hits = [];
  // spy on the evaluate coordinates
  const orig = handle.evaluate.bind(handle);
  handle.evaluate = async (fn, arg) => { const r = await orig(fn, arg); hits.push([arg, r]); return r; };
  let pressed = 0; const om = page.mouse.down.bind(page.mouse); page.mouse.down = async (...a) => { pressed++; return om(...a); };
  let fallbacks = 0, ok = 0;
  for (let i = 0; i < 20; i++) { const r = await humanClick({ page, handle, random: rng(i + 1), sleep: async () => {}, state: {} }); r ? ok++ : fallbacks++; }
  const clicks = await frame.evaluate(() => window.hits);
  console.log(label, { ok, fallbacks, clicks, pressed });
  await browser.close();
  assert.equal(fallbacks, 0, 'verification should pass for a correct offset');
  assert.equal(clicks, ok);
});}
