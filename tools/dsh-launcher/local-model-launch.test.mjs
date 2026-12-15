// Regression for the local compaction policy handoff. The bug: the launcher looked for
// the preset's include by a plugin id one level up, while research activation had made
// every preset's plugin list a chain of include derivatives. The policy then never left
// the root row, so each local model kept compaction-basic's 65k default headroom and a
// 128k model compacted at ~32k. This boots the launcher against a stubbed `dsh` (a copy
// under the temp dir, never the real profile) and inspects the overlay it emits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const REPO = resolve(import.meta.dirname, '../..');
const RUNTIME = process.env.DSH_INSTALL_ROOT ?? join(homedir(), '.local/share/dsh-cli');
const runtimeModules = join(RUNTIME, 'node_modules');
const skip = !existsSync(join(runtimeModules, '@deepseek-ai/cordis-plugin-include')) && 'installed DSH runtime not found';

const dump = `# Fixture: root compaction plus a preset whose plugin list is an include chain.
- id: compaction-basic
  name: '@deepseek-ai/dsh-compaction-basic'
  config:
    auto: true
    modelPolicies:
      - provider: openai-codex
        model: gpt-x
        thresholdRatio: 0.7
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: standard
    order: 1
    plugins:
      - id: tool-pwsh
        name: '@deepseek-ai/dsh-tool-pwsh'
        disabled: !!js process.platform !== 'win32'
      - id: research-plugins
        name: '@deepseek-ai/cordis-plugin-include'
        config:
          path: ./research.yml
`;

// research.yml -> managed.yml -> the compaction group holding compaction-basic, the
// same shape `tools/research-activation.mjs` leaves in the real profile.
const research = `- id: managed-plugins
  name: '@deepseek-ai/cordis-plugin-include'
  config:
    path: ./managed.yml
`;
const managed = `- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
  config:
    - id: compaction-basic
      name: '@deepseek-ai/dsh-compaction-basic'
      config:
        modelPolicies:
          - provider: openai-codex
            model: gpt-x
`;
const cycle = `- id: research-plugins
  name: '@deepseek-ai/cordis-plugin-include'
  config:
    path: ./research.yml
`;
const stub = `#!/usr/bin/env bash
for arg in "$@"; do
  if [ "$arg" = "--dump-config" ]; then cat "$LAUNCH_TEST_DUMP"; exit 0; fi
done
cat /dev/fd/3 > "$LAUNCH_TEST_PATCH"
exit 0
`;

// files: profile-relative fixture files, so a test can replace an include with a cycle.
// url: the local server the launcher discovers; the default port refuses, so the catalog
// stays offline.
async function runLauncher(files = { 'research.yml': research, 'managed.yml': managed }, url = 'http://127.0.0.1:9/v1') {
    const scratch = await mkdtemp(join(tmpdir(), 'dsh-launcher-test-'));
    const install = join(scratch, 'install');
    await mkdir(join(install, 'node_modules', '.bin'), { recursive: true });
    await copyFile(resolve(REPO, 'tools/dsh-launcher/local-model-launch.mjs'), join(install, 'local-model-launch.mjs'));
    await symlink(join(runtimeModules, 'js-yaml'), join(install, 'node_modules/js-yaml'));
    await symlink(join(runtimeModules, '@deepseek-ai'), join(install, 'node_modules/@deepseek-ai'));
    const executable = join(install, 'node_modules/.bin/dsh');
    await writeFile(executable, stub);
    await chmod(executable, 0o755);
    const dshHome = join(scratch, 'home/.dsh');
    const profileDir = join(dshHome, 'profiles/dsh-tui');
    await mkdir(profileDir, { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(profileDir, name), text);
    const dumpPath = join(scratch, 'dump.yml');
    await writeFile(dumpPath, dump);
    const patchPath = join(scratch, 'patch.json');
    const run = spawnSync(process.execPath, [join(install, 'local-model-launch.mjs')], {
        encoding: 'utf8', timeout: 30000,
        env: { ...process.env, DSH_HOME: dshHome, DSH_LOCAL_URL: url,
            LAUNCH_TEST_DUMP: dumpPath, LAUNCH_TEST_PATCH: patchPath },
    });
    assert.equal(run.status, 0, run.stderr || 'launcher exited non-zero');
    // The overlay is Include YAML (stringifyEntryYaml), so `!!js` expressions survive it.
    const { parseEntryYaml } = await import(join(runtimeModules, '@deepseek-ai/cordis-plugin-include/lib/index.js'));
    const text = await readFile(patchPath, 'utf8');
    return Object.assign(parseEntryYaml(text), { text });
}

// A server in a child process: runLauncher blocks this one's event loop while it waits.
async function fakeServer(listing) {
    const source = `const http = require('node:http');
const body = ${JSON.stringify(JSON.stringify(listing))};
http.createServer((req, res) => {
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(body); }
    else { res.statusCode = 404; res.end(); }
}).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await new Promise((resolve, reject) => {
        child.stdout.once('data', chunk => resolve(Number(String(chunk).trim())));
        child.once('exit', code => reject(new Error(`fake server exited with ${code}`)));
    });
    return { child, url: `http://127.0.0.1:${port}/v1` };
}

function localModel(patch, id) {
    const provider = patch.find(row => row.id === 'llm-pi-ai').config.providers['strata-local'];
    return provider.models.find(model => model.id === id);
}

test('carries the local compaction policy down the preset include chain', { skip }, async () => {
    const patch = await runLauncher();
    const root = patch.find(row => row.id === 'compaction-basic');
    assert.deepEqual(root.config.modelPolicies.find(policy => policy.model === 'Ternary-Bonsai-2-27B-PQ2_0'),
        // A fixed 8k headroom: with the 16k output reservation the session may fill
        // 106.688 of its 131.072 tokens before the summarizer is invoked.
        { provider: 'strata-local', model: 'Ternary-Bonsai-2-27B-PQ2_0', headroomTokens: 8000, maxTokens: 16384 });
    assert.ok(root.config.modelPolicies.some(policy => policy.model === 'gpt-x'), 'existing root policies survive');

    const preset = patch.find(row => row.id === 'preset-standard');
    // A JSON overlay flattened `!!js` rows the launcher re-emits; Include YAML keeps them.
    assert.match(patch.text, /disabled: !!js process\.platform !== ["']win32["']/);
    const [, outer] = preset.config.plugins;
    assert.equal(outer.id, 'research-plugins');
    const [carried] = outer.config.patches;
    assert.equal(carried.id, 'managed-plugins');
    const [inner] = carried.config.patches;
    assert.equal(inner.id, 'compaction-basic');
    const bonsai = inner.config.modelPolicies.find(policy => policy.model === 'Ternary-Bonsai-2-27B-PQ2_0');
    assert.equal(bonsai.headroomTokens, 8000, 'policy reaches the row the preset actually mounts');
    assert.ok(inner.config.modelPolicies.some(policy => policy.model === 'gpt-x'), 'the scoped row keeps its own policies');
    // The Gemma and Qwen entries get the same 8k headroom, so the policy must reach them too.
    for (const id of ['gemma4-26b-a4b', 'qwen3.6-35b-a3b', 'qwen4-35b-a3b']) {
        assert.ok(inner.config.modelPolicies.some(policy => policy.provider === 'strata-local' && policy.model === id && policy.headroomTokens === 8000),
            `every local model gets a policy (${id}), not only the bonsai`);
    }
});

test('an include cycle ends the walk instead of recursing forever', { skip }, async () => {
    const patch = await runLauncher({ 'research.yml': research, 'managed.yml': cycle });
    assert.deepEqual(patch.map(row => row.id), ['llm-pi-ai', 'compaction-basic'], 'root policy only, no preset patch');
});

test('the bonsai catalog offers only reasoning levels its template accepts', { skip }, async () => {
    const patch = await runLauncher();
    const provider = patch.find(row => row.id === 'llm-pi-ai').config.providers['strata-local'];
    const bonsai = provider.models.find(model => model.id === 'Ternary-Bonsai-2-27B-PQ2_0');
    // The template resolves xhigh (its own default), medium and low, renders the
    // value into the prompt head, and raises on anything else. A rejected level is
    // a Jinja 500; a changed one costs the whole prefix cache.
    assert.deepEqual(Object.keys(bonsai.reasoningEfforts).sort(), ['high', 'low', 'medium', 'xhigh']);
    for (const [id, wire] of Object.entries(bonsai.reasoningEfforts)) {
        assert.ok(['xhigh', 'medium', 'low'].includes(wire), `level ${id} sends "${wire}", which the template rejects`);
    }
    assert.equal(bonsai.reasoningEfforts.low, 'low', 'low stays selectable: this model over-thinks at xhigh');
});

test('qwen4 sends the four levels its template accepts, offline and live', { skip }, async () => {
    // The template renders xhigh|high|low|off into the prompt's first system message and
    // the server rounds anything else (medium to high), which would merge two TUI levels
    // and leave xhigh unreachable.
    const levels = { off: 'off', low: 'low', medium: 'high', high: 'xhigh' };
    assert.deepEqual(localModel(await runLauncher(), 'qwen4-35b-a3b').reasoningEfforts, levels);
    // Discovery rebuilds the entry from the server's listing; the known map must survive it.
    const server = await fakeServer({ data: [{ id: 'qwen4-35b-a3b', context_window: 262144, modalities: { vision: true } }] });
    try {
        const live = localModel(await runLauncher(undefined, server.url), 'qwen4-35b-a3b');
        assert.deepEqual(live.reasoningEfforts, levels);
        assert.equal(live.contextWindow, 262144);
        assert.deepEqual(live.input, ['text', 'image'], 'a server started with --vision advertises images');
    } finally {
        server.child.kill();
    }
});

test('local routes reserve 16k of output and leave 8k to the summarizer', { skip }, async () => {
    const patch = await runLauncher();
    const provider = patch.find(row => row.id === 'llm-pi-ai').config.providers['strata-local'];
    const policies = patch.find(row => row.id === 'compaction-basic').config.modelPolicies;
    assert.ok(provider.models.length > 0, 'the fixture catalog has booted routes');
    for (const model of provider.models) {
        assert.ok(model.maxTokens <= 16384, `${model.name} reserves ${model.maxTokens} output tokens`);
        const policy = policies.find(candidate => candidate.model === model.id);
        assert.ok(policy, `${model.name} has a compaction policy`);
        // The harness reads the trigger as context - maxTokens - headroomTokens, so the
        // headroom is what is left for the summarizer: a fifth of the window, which
        // keeps the session well past the old 62% trigger without starving compaction.
        assert.equal(policy.headroomTokens, Math.min(8000, Math.floor((model.contextWindow - model.maxTokens) / 2)),
            `${model.name} keeps ${policy.headroomTokens} tokens for the summarizer`);
        const trigger = model.contextWindow - model.maxTokens - policy.headroomTokens;
        assert.ok(trigger >= model.contextWindow * 0.6,
            `${model.name} triggers compaction at ${trigger} of ${model.contextWindow}`);
    }
});

test('an include wrapped in a group is still reached', { skip }, async () => {
    const grouped = `- id: wrapper
  name: cordis:group
  group: true
  config:
    - id: managed-plugins
      name: '@deepseek-ai/cordis-plugin-include'
      config:
        path: ./managed.yml
`;
    const patch = await runLauncher({ 'research.yml': grouped, 'managed.yml': managed });
    const [carried] = patch.find(row => row.id === 'preset-standard').config.plugins.find(row => row.id === 'research-plugins').config.patches;
    assert.equal(carried.id, 'managed-plugins');
    assert.equal(carried.config.patches[0].id, 'compaction-basic');
});
