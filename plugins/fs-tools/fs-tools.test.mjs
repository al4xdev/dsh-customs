import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveHost } from '../common.mjs';
import * as fsTools from './index.mjs';
import { isImagePath, mergeRead, READ_DESCRIPTION } from './index.mjs';

const { Context } = await import(resolveHost('@deepseek-ai/cordis'));
const { ToolRuntime } = await import(resolveHost('@deepseek-ai/dsh-tools'));
const NativeRegistry = await import(resolveHost('@deepseek-ai/dsh-tool-registry-native'));

const textDef = {
  name: 'read', description: 'stock', parameters: { type: 'object' },
  output: { schema: { type: 'object', properties: { lines: { type: 'array' } } }, render: (_a, v) => [{ type: 'text', text: `lines:${v.lines.length}` }], presentationMeta: () => ({ kind: 'text' }) },
  execute: async args => ({ path: args.file_path, offset: 1, lines: [{ number: 1, text: 'x' }], totalLines: 1 }),
  presentCall: () => ({ card: 'text-call' }),
  presentResult: () => ({ card: 'text-result' }),
};
const imageDef = {
  name: 'read_image',
  output: { schema: {}, render: (_a, v) => [{ type: 'text', text: v.path }, { type: 'image', attachment: v.image.attachmentId }], presentationMeta: (_a, v) => ({ path: v.path, kind: 'image' }) },
  execute: async args => ({ path: args.file_path, image: { attachmentId: 'att', mediaType: 'image/png', bytes: 1, width: 2, height: 3 }, seen: Object.keys(args) }),
  presentResult: () => ({ card: 'image-result' }),
};

test('image paths are recognised by extension, case-insensitively', () => {
  for (const path of ['a.png', 'b.JPG', 'c.jpeg', 'd.webp', 'e.gif']) assert.equal(isImagePath(path), true);
  for (const path of ['a.txt', 'png', 'a.png.txt', undefined]) assert.equal(isImagePath(path), false);
});

test('merged read dispatches text and images to the stock readers', async () => {
  const merged = mergeRead(textDef, () => imageDef);
  assert.equal(merged.name, 'read');
  assert.equal(merged.description, READ_DESCRIPTION);
  assert.equal(merged.output.schema.oneOf.length, 2);
  const text = await merged.execute({ file_path: 'a.txt', offset: 1 });
  assert.deepEqual(merged.output.render({ file_path: 'a.txt' }, text), [{ type: 'text', text: 'lines:1' }]);
  // Only file_path reaches the image reader, whose schema has no offset/limit.
  const image = await merged.execute({ file_path: 'shot.png', offset: 5, limit: 2 });
  assert.deepEqual(image.seen, ['file_path']);
  assert.equal(merged.output.render({ file_path: 'shot.png' }, image)[1].type, 'image');
  assert.deepEqual(merged.output.presentationMeta({ file_path: 'shot.png' }, image), { path: 'shot.png', kind: 'image' });
  assert.deepEqual(merged.presentResult({ file_path: 'shot.png' }, {}), { card: 'image-result' });
  assert.deepEqual(merged.presentResult({ file_path: 'a.txt' }, {}), { card: 'text-result' });
  assert.deepEqual(merged.presentCall({ file_path: 'a.txt' }), { card: 'text-call' });
});

test('without the attachments service an image read fails clearly and text still works', async () => {
  const merged = mergeRead(textDef, () => undefined);
  await assert.rejects(merged.execute({ file_path: 'shot.png' }), /no attachment service is mounted/);
  assert.equal((await merged.execute({ file_path: 'a.txt' })).lines.length, 1);
});

test('the merged read carries no guidance of its own', () => {
  const merged = mergeRead({ ...textDef, guidance: { order: 'TOOL_READ', text: 'Use the read tool' } }, () => imageDef);
  assert.equal('guidance' in merged, false);
});

// The real ToolsService, not a fake: since DSH 0.3 it turns a definition's `guidance` into the
// `tool:<name>` section itself, so only the sections it registers show what the model reads.
test('the stock plugin, run through the adapter, exposes read/write/edit only and drops the read/edit prose', async t => {
  const ctx = new Context();
  const sections = [];
  ctx.provide('systemPrompt', {
    tools() {}, getSectionOrder: () => 0,
    section(section) { sections.push(section); return () => { sections.splice(sections.indexOf(section), 1); }; },
  });
  new ToolRuntime(ctx);
  ctx.provide('fs', {});
  ctx.provide('workingDirectory', {});
  // A mounted attachment store is what makes the stock plugin define read_image.
  ctx.provide('attachments', {});
  await ctx.plugin(NativeRegistry);
  // An explicit applyPatch must not bring the retired stock apply_patch back either.
  const fiber = ctx.plugin(fsTools, { applyPatch: true });
  await fiber;
  t.after(() => fiber.dispose());
  assert.deepEqual(ctx.tools.getAll().map(d => d.name).sort(), ['edit', 'read', 'write']);
  const read = ctx.tools.get('read');
  assert.equal(read.description, READ_DESCRIPTION);
  assert.equal(read.guidance, undefined);
  assert.equal(ctx.tools.get('edit').guidance, undefined);
  assert.equal(read.output.schema.oneOf.length, 2);
  assert.deepEqual(sections.map(s => s.name), ['tool:write']);
});

test('without the attachments service the adapter still registers the text read', async t => {
  const ctx = new Context();
  ctx.provide('systemPrompt', { tools() {}, getSectionOrder: () => 0, section: () => () => {} });
  new ToolRuntime(ctx);
  ctx.provide('fs', {});
  ctx.provide('workingDirectory', {});
  await ctx.plugin(NativeRegistry);
  const fiber = ctx.plugin(fsTools, {});
  await fiber;
  t.after(() => fiber.dispose());
  assert.deepEqual(ctx.tools.getAll().map(d => d.name).sort(), ['edit', 'read', 'write']);
  await assert.rejects(ctx.tools.get('read').execute({ file_path: 'shot.png' }, {}), /no attachment service is mounted/);
});
