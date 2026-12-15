import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildForks, loadForkManifest, validateForkManifest } from './forks.mjs';

async function fixture(overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-clean-forks-'));
  const sourcesRoot = join(root, 'sources'), artifactsRoot = join(root, 'artifacts'), toolchainRoot = join(root, 'tools');
  for (const directory of [sourcesRoot, artifactsRoot, toolchainRoot]) await mkdir(directory);
  const manifest = await loadForkManifest();
  const calls = [];
  async function spawn(command, args, options) {
    calls.push({ command, args, options });
    assert.equal(options.shell, false);
    assert.equal(options.env.HOME, join(root, 'isolated-home'));
    if (overrides.fail?.(command, args, options)) return { status: 1, stdout: '' };
    if (args[0] === '--version') {
      // pnpm is the only pinned tool the TUI build probes.
      assert(command.endsWith('pnpm'), `unexpected tool probe: ${command}`);
      return { status: 0, stdout: `${overrides.pnpmVersion ?? '11.21.0'}\n` };
    }
    if (args.includes('clone')) {
      const source = args.at(-1);
      await mkdir(join(source, '.git'));
      await mkdir(join(source, 'src'));
      await writeFile(join(source, 'src/index.ts'), 'export const retryPolicies = true;\n');
      await writeFile(join(source, 'package.json'), JSON.stringify({ name: manifest.components[0].package, version: '0.21.2', packageManager: 'pnpm@11.21.0' }));
      for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json']) await writeFile(join(source, name), '{}\n');
      await writeFile(join(source, '.gitmodules'), '[submodule "vendor/dsh-std"]\n path = vendor/dsh-std\n url = https://github.com/T-Auto/dsh-std.git\n');
      return { status: 0, stdout: '' };
    }
    if (args.includes('submodule')) {
      await mkdir(join(options.cwd, 'vendor/dsh-std'), { recursive: true });
      return { status: 0, stdout: '' };
    }
    if (args[0] === 'rev-parse') {
      const pin = options.cwd.endsWith('/vendor/dsh-std') ? manifest.components[0].submodule.commit : manifest.components[0].commit;
      return { status: 0, stdout: `${overrides.wrongHead ? '0'.repeat(40) : pin}\n` };
    }
    if (args[0] === 'status') return { status: 0, stdout: overrides.dirty ? ' M src/index.ts\n' : '' };
    if (args[0] === 'compile') {
      await mkdir(join(options.cwd, 'lib'));
      await writeFile(join(options.cwd, 'lib/index.js'), 'compiled TUI OAuth32');
      if (overrides.mutateSource) await writeFile(join(options.cwd, 'src/index.ts'), 'unexpected concurrent change');
      return { status: 0, stdout: '' };
    }
    if (args[0] === 'pack' || (args[0] === 'scripts/with-publish-manifest.mjs' && args[2] === 'pack')) {
      const metadata = JSON.parse(await readFile(join(options.cwd, 'package.json'), 'utf8'));
      const destination = args.at(-1), filename = overrides.filename ?? 'tui.tgz';
      if (!filename.includes('/')) await writeFile(join(destination, filename), 'synthetic tarball fixture, not a real build');
      const pack = { name: metadata.name, version: metadata.version, filename };
      return { status: 0, stdout: JSON.stringify(overrides.npm12 ? { [metadata.name]: pack } : [pack]) };
    }
    return { status: 0, stdout: '' };
  }
  return { sourcesRoot, artifactsRoot, toolchainRoot, spawn, env: { HOME: join(root, 'isolated-home'), PATH: '/synthetic-only' }, manifest, calls, root };
}

test('manifest pins the v0.21.2-based TUI fork as its only component rather than historical workshop', async () => {
  const manifest = await loadForkManifest();
  assert.deepEqual(manifest.components.map(component => component.id), ['tui']);
  assert.equal(manifest.components[0].commit, 'b7e5aabbc33b46b261c99188eb67c44935284942');
});

test('rejects credentials in manifest URLs, unreviewed strategy changes and extra components', async () => {
  const manifest = await loadForkManifest();
  const credentials = structuredClone(manifest);
  credentials.components[0].repository = 'https://user:secret@github.com/al4xdev/dsh-TUI.git';
  assert.throws(() => validateForkManifest(credentials), /credential-free/);
  const strategy = structuredClone(manifest);
  strategy.components[0].strategy = 'all-source-rebuilt';
  assert.throws(() => validateForkManifest(strategy));
  const extra = structuredClone(manifest);
  extra.components.push({ ...extra.components[0], id: 'unreviewed-fork' });
  assert.throws(() => validateForkManifest(extra));
});

test('fixture build verifies the Git pins, compiles the TUI and packs it through the publish wrapper', async () => {
  const input = await fixture();
  const result = await buildForks(input);
  assert.deepEqual(Object.keys(result.components), ['tui']);
  assert.equal(result.components.tui.sourceCommit, input.manifest.components[0].commit);
  assert.deepEqual(Object.keys(result.components.tui.compiledFiles), ['index.js']);
  assert.equal(result.components.tui.profileActivated, false);
  assert(input.calls.some(call => call.args[0] === 'verify:oauth'));
  // npm cannot install the TUI's raw workspace:* bundles, so it never packs it directly.
  assert(input.calls.some(call => call.args[0] === 'scripts/with-publish-manifest.mjs' && call.options.cwd.endsWith('/tui')));
  assert(!input.calls.some(call => call.args[0] === 'pack' && call.options.cwd.endsWith('/tui')));
  assert.equal(result.components.tui.artifactSha256.length, 64);
});

test('accepts npm12 pack name-keyed result without trusting arbitrary filenames', async () => {
  const result = await buildForks(await fixture({ npm12: true }));
  assert(result.components.tui.artifact.endsWith('/tui.tgz'));
  await assert.rejects(buildForks(await fixture({ filename: '../escape.tgz' })), /Unsafe tarball/);
});

test('requires explicit runner/environment; library import never starts a command', async () => {
  await assert.rejects(buildForks(), /runner required/);
  await assert.rejects(buildForks({ spawn: () => { throw new Error('must not run'); } }), /environment required/);
});

test('refuses wrong cached tool versions before reserving source or artifact output', async () => {
  const input = await fixture({ pnpmVersion: '11.21.1' });
  await assert.rejects(buildForks(input), /Pinned pnpm/);
  assert.deepEqual(await readdir(input.sourcesRoot), []);
  assert.deepEqual(await readdir(input.artifactsRoot), []);
});

test('refuses reused successful outputs without overwriting receipts or cloning again', async () => {
  const input = await fixture();
  await buildForks(input);
  const receipt = await readFile(join(input.artifactsRoot, 'tui/receipt.json'));
  const clones = input.calls.filter(call => call.args.includes('clone')).length;
  await assert.rejects(buildForks(input), { code: 'EEXIST' });
  assert.equal(input.calls.filter(call => call.args.includes('clone')).length, clones);
  assert.deepEqual(await readFile(join(input.artifactsRoot, 'tui/receipt.json')), receipt);
});

test('failed clone retains exclusive source/artifact directories; no retry reuse', async () => {
  const input = await fixture({ fail: (_command, args) => args.includes('clone') });
  await assert.rejects(buildForks(input), /subprocess failed/);
  assert.deepEqual(await readdir(input.sourcesRoot), ['tui']);
  assert.deepEqual(await readdir(input.artifactsRoot), ['tui']);
  await assert.rejects(buildForks(input), { code: 'EEXIST' });
});

test('wrong source pin and dirty source fail before dependency installation', async () => {
  for (const overrides of [{ wrongHead: true }, { dirty: true }]) {
    const input = await fixture(overrides);
    await assert.rejects(buildForks(input), /pin differs|must be clean/);
    assert(!input.calls.some(call => call.args[0] === 'install'));
  }
});

test('concurrent source changes fail before packing or claiming immutable provenance', async () => {
  const input = await fixture({ mutateSource: true });
  await assert.rejects(buildForks(input), /Source changed during compilation/);
  assert(!input.calls.some(call => call.args[0] === 'pack'));
});

test('symlink root and overlapping source/artifact roots are refused', async () => {
  const input = await fixture();
  const link = join(input.root, 'source-link');
  await symlink(input.sourcesRoot, link);
  await assert.rejects(buildForks({ ...input, sourcesRoot: link }), /Symlink/);
  await assert.rejects(buildForks({ ...input, artifactsRoot: input.sourcesRoot }), /disjoint/);
  assert.equal(input.calls.length, 0);
});
