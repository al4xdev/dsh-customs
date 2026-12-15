#!/usr/bin/env node
// Status and fast-forward for the git repositories inside this one.
//
// frontend/dsh-tui is an independent clone that this repo's .gitignore hides. It
// is not a submodule: its pin lives in tools/clean-install/forks-manifest.json,
// which the installer builds from. Since `git status` here never mentions it,
// "pull everything" kept being read as every repository under ~/git/my. This is
// the single command for exactly this repo and the checkouts in
// tools/clean-install/checkouts.mjs.
//
// Usage:
//   node tools/repos.mjs              # fetch, then report each repo
//   node tools/repos.mjs --pull       # also fast-forward the clean repos that are only behind
//   node tools/repos.mjs --no-fetch   # report from the refs already fetched
//   node tools/repos.mjs --root DIR   # another checkout of dsh-customs
//
// --pull never resets, rebases, stashes or deletes. A dirty or diverged repo is
// reported and left alone, because which side wins is the owner's decision.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkouts } from './clean-install/checkouts.mjs';

const REPO_ROOT_DEFAULT = dirname(dirname(fileURLToPath(import.meta.url)));

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() };
}

const short = sha => sha?.slice(0, 8);

function loadPins(root) {
  const file = join(root, 'tools/clean-install/forks-manifest.json');
  if (!existsSync(file)) return new Map();
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  return new Map(manifest.components.map(component => [component.id, component]));
}

export function inspect(dir) {
  const branch = git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const upstream = git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  let ahead = 0, behind = 0;
  if (upstream.ok) [ahead, behind] = git(dir, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']).out.split(/\s+/).map(Number);
  return {
    head: git(dir, ['rev-parse', 'HEAD']).out,
    branch: branch.ok ? branch.out : null,
    upstream: upstream.ok ? upstream.out : null,
    ahead, behind,
    dirty: git(dir, ['status', '--porcelain']).out.split('\n').filter(Boolean).length,
  };
}

// Where the checkout stands against the commit the runtime is built from. Ahead of
// the pin is the normal state of a fork under development; anything else is news.
function pinState(dir, head, pin) {
  if (head === pin) return 'at pin';
  if (!git(dir, ['cat-file', '-e', `${pin}^{commit}`]).ok) return `pin ${short(pin)} not in this clone`;
  if (git(dir, ['merge-base', '--is-ancestor', pin, head]).ok) return `pin ${short(pin)} + ${git(dir, ['rev-list', '--count', `${pin}..${head}`]).out}`;
  return `NOT descended from pin ${short(pin)}`;
}

// `git submodule status` marks a checkout that differs from its gitlink with "+"
// and an uninitialized one with "-".
function submoduleProblems(dir) {
  return git(dir, ['submodule', 'status', '--recursive']).out.split('\n').filter(Boolean)
    .filter(line => line[0] === '+' || line[0] === '-' || line[0] === 'U')
    .map(line => `${line.slice(1).split(' ')[1]} ${line[0] === '-' ? 'not initialized' : 'differs from the recorded commit'}`);
}

function pullBlocker(state) {
  if (!state.upstream) return 'no upstream branch';
  if (state.dirty) return `${state.dirty} uncommitted change(s)`;
  if (state.ahead && state.behind) return `diverged: ${state.ahead} local, ${state.behind} remote commit(s)`;
  return null;
}

export function run({ root = REPO_ROOT_DEFAULT, pull = false, fetch = true } = {}) {
  const pins = loadPins(root);
  const repos = [{ path: '.', branch: null }, ...checkouts];
  const reports = [];
  for (const repo of repos) {
    const dir = join(root, repo.path);
    const report = { path: repo.path, notes: [] };
    reports.push(report);
    if (!existsSync(join(dir, '.git'))) {
      report.missing = true;
      report.notes.push('missing; node tools/clean-install/host.mjs --fresh clones it');
      continue;
    }
    if (fetch) {
      const fetched = git(dir, ['fetch', '--prune', '--quiet']);
      if (!fetched.ok) report.notes.push(`fetch failed: ${fetched.err.split('\n').pop()}`);
    }
    let state = inspect(dir);
    if (pull && state.behind) {
      const blocker = pullBlocker(state);
      if (blocker) report.refused = blocker;
      else {
        const merged = git(dir, ['merge', '--ff-only', '--quiet', '@{u}']);
        if (!merged.ok) report.refused = merged.err.split('\n').pop();
        else {
          report.pulled = state.behind;
          if (existsSync(join(dir, '.gitmodules'))) git(dir, ['submodule', 'update', '--init', '--recursive', '--quiet']);
          state = inspect(dir);
        }
      }
    }
    Object.assign(report, state);
    if (repo.branch && state.branch !== repo.branch) report.notes.push(`expected branch ${repo.branch}`);
    const pin = pins.get(repo.id);
    if (pin) report.pin = pinState(dir, state.head, pin.commit);
    report.notes.push(...submoduleProblems(dir));
  }
  return reports;
}

function render(report) {
  if (report.missing) return `${report.path.padEnd(25)} ${report.notes.join('; ')}`;
  const sync = !report.upstream ? 'no upstream'
    : report.ahead || report.behind ? `ahead ${report.ahead}, behind ${report.behind} ${report.upstream}` : `= ${report.upstream}`;
  const parts = [report.branch ?? `detached ${short(report.head)}`, sync, report.dirty ? `${report.dirty} uncommitted` : 'clean'];
  if (report.pin) parts.push(report.pin);
  if (report.pulled) parts.push(`pulled ${report.pulled}`);
  if (report.refused) parts.push(`NOT pulled: ${report.refused}`);
  return `${report.path.padEnd(25)} ${[...parts, ...report.notes].join(' | ')}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = { pull: false, fetch: true };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--pull') options.pull = true;
    else if (args[i] === '--no-fetch') options.fetch = false;
    else if (args[i] === '--root') options.root = resolve(args[++i]);
    else { console.error(`Usage: node tools/repos.mjs [--pull] [--no-fetch] [--root DIR]; unknown: ${args[i]}`); process.exit(2); }
  }
  const reports = run(options);
  for (const report of reports) console.log(render(report));
  // A refused pull or a missing checkout needs someone to look; plain drift is information.
  if (reports.some(report => report.refused || report.missing)) process.exitCode = 1;
}
