import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { filterPreset } from './preset-filter.mjs';

// Runs against the official declarations of the installed runtime, the same files the
// Docker seed reads; skipped on a machine without one.
const runtime = join(homedir(), '.local/share/dsh-cli/package.json');
const runtimeRequire = existsSync(runtime) ? createRequire(runtime) : undefined;
const preset = id => readFileSync(runtimeRequire.resolve(`@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`), 'utf8');

test('official presets lose only native planning, keeping every other row and expression', { skip: !runtimeRequire && 'no local runtime' }, () => {
  const YAML = runtimeRequire('yaml');
  for (const id of ['standard', 'ptc', 'cordis']) {
    const source = preset(id);
    const result = filterPreset(source, id, YAML);
    assert.ok(!result.content.includes("name: '@deepseek-ai/dsh-plan-mode'"));
    assert.ok(result.content.includes('process.platform'));
    assert.ok(result.content.includes('tool-goal') && result.content.includes('tool-subagent'));
    assert.throws(() => filterPreset(source.replace("name: '@deepseek-ai/dsh-plan-mode'", "name: '@local/mixed-group'"), id, YAML), /mixed\/unknown/);
  }
  assert.equal(filterPreset(preset('minimal'), 'minimal', YAML).untouched, true);
});
