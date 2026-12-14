import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './repos.mjs';

// Hermetic git: no global hooks, signing or identity from the machine running the test.
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'init.defaultBranch=main', '-c', 'protocol.file.allow=always', ...args], { cwd, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function commit(dir, file, text) {
  writeFileSync(join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-qm', text);
  return git(dir, 'rev-parse', 'HEAD');
}

// A remote with one commit, cloned at `path` on `branch`; `upstream` is a second
// clone that plays "someone else pushed".
function remote(base, name, branch) {
  const bare = join(base, `${name}.git`), seed = join(base, `${name}-seed`);
  git(base, 'init', '-q', '--bare', bare);
  git(base, 'clone', '-q', bare, seed);
  git(seed, 'checkout', '-qb', branch);
  const first = commit(seed, 'a.txt', `${name} 1`);
  git(seed, 'push', '-q', 'origin', branch);
  return { bare, seed, branch, first };
}

function layout() {
  const base = mkdtempSync(join(tmpdir(), 'repos-test-'));
  const root = remote(base, 'customs', 'master');
  const tui = remote(base, 'tui', 'custom');
  const agy = remote(base, 'agy', 'main');
  const dir = join(base, 'checkout');
  git(base, 'clone', '-q', '--branch', 'master', root.bare, dir);
  git(base, 'clone', '-q', '--branch', 'custom', tui.bare, join(dir, 'frontend/dsh-tui'));
  git(base, 'clone', '-q', '--branch', 'main', agy.bare, join(dir, 'plugins/dsh-antigravity'));
  mkdirSync(join(dir, 'tools/clean-install'), { recursive: true });
  writeFileSync(join(dir, 'tools/clean-install/forks-manifest.json'), JSON.stringify({ components: [
    { id: 'tui', commit: tui.first }, { id: 'antigravity', commit: agy.first },
  ] }));
  return { dir, root, tui, agy };
}
const byPath = (reports, path) => reports.find(report => report.path === path);

test('reports all three repositories and where each fork stands against its pin', () => {
  const l = layout();
  commit(l.tui.seed, 'b.txt', 'tui 2'); git(l.tui.seed, 'push', '-q', 'origin', 'custom');
  const reports = run({ root: l.dir });
  assert.deepEqual(reports.map(report => report.path), ['.', 'frontend/dsh-tui', 'plugins/dsh-antigravity']);
  const tui = byPath(reports, 'frontend/dsh-tui');
  assert.equal(tui.behind, 1);
  assert.equal(tui.pin, 'at pin');
  assert.equal(tui.pulled, undefined, 'status alone never moves a branch');
});

test('--pull fast-forwards a clean repo that is only behind, and refuses a diverged or dirty one', () => {
  const l = layout();
  commit(l.tui.seed, 'b.txt', 'tui 2'); git(l.tui.seed, 'push', '-q', 'origin', 'custom');
  commit(l.agy.seed, 'b.txt', 'agy remote'); git(l.agy.seed, 'push', '-q', 'origin', 'main');
  const agyDir = join(l.dir, 'plugins/dsh-antigravity');
  const local = commit(agyDir, 'c.txt', 'agy local');
  commit(l.root.seed, 'b.txt', 'customs 2'); git(l.root.seed, 'push', '-q', 'origin', 'master');
  writeFileSync(join(l.dir, 'untracked.txt'), 'dirt');

  const reports = run({ root: l.dir, pull: true });
  const tui = byPath(reports, 'frontend/dsh-tui');
  assert.equal(tui.pulled, 1);
  assert.equal(tui.behind, 0);
  assert.match(tui.pin, /\+ 1$/);
  const agy = byPath(reports, 'plugins/dsh-antigravity');
  assert.match(agy.refused, /diverged/);
  assert.equal(git(agyDir, 'rev-parse', 'HEAD'), local, 'a diverged repo is left exactly as it was');
  const root = byPath(reports, '.');
  assert.match(root.refused, /uncommitted/);
  assert.equal(readFileSync(join(l.dir, 'untracked.txt'), 'utf8'), 'dirt');
});

test('a fork that left its pin behind is reported, and a missing checkout is named', () => {
  const l = layout();
  const tuiDir = join(l.dir, 'frontend/dsh-tui');
  git(tuiDir, 'checkout', '-q', '--orphan', 'other');
  commit(tuiDir, 'z.txt', 'unrelated');
  spawnSync('mv', [join(l.dir, 'plugins/dsh-antigravity'), join(l.dir, 'moved')]);
  const reports = run({ root: l.dir, fetch: false });
  const tui = byPath(reports, 'frontend/dsh-tui');
  assert.match(tui.pin, /^NOT descended from pin/);
  assert(tui.notes.includes('expected branch custom'));
  assert.equal(byPath(reports, 'plugins/dsh-antigravity').missing, true);
});
