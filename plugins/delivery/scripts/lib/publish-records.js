// scripts/lib/publish-records.js — publish record files a script wrote into the project root.
//
// The gates read the project repo's root checkout, and a record written there but never committed
// stays on that host: the merge gate on another host, or after a container restart, does not see it.
// publish() commits exactly the named paths and pushes the current branch to origin, fast-forward
// only (on a rejected push: fetch, rebase the record commit onto origin, retry once). It never
// blocks the caller: every failure comes back as a reason, and the next publish carries what this
// one could not (the same paths are staged again, and earlier local commits go with the push).
//
// keep() is for the records written on every claim, check and warning: a commit in the folder itself, no network. Where
// the project has no origin its role clones push into this folder, and git refuses every such push while a tracked file
// here is modified, so whoever writes a record commits it. Where there is an origin nobody pushes here, and a commit
// left unpushed would keep the folder from following origin (gate-context.js freshRoot): there it does nothing.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// The named paths and nothing else, whatever else is staged or modified: null, or why there is no commit. A path that was
// not staged before is not left staged. A hook of the folder is not run: beads' own adds its export to any commit.
const FLAGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false'];
function commit(git, rel, message) {
  const add = git('add', '--', ...rel);
  if (add.status !== 0) return `git add failed: ${(add.stderr || add.stdout || '').trim().slice(0, 160)}`;
  const c = git(...FLAGS, 'commit', '-q', '-m', message, '--', ...rel);
  if (c.status === 0) return null;
  git('reset', '-q', '--', ...rel);
  return `git commit failed: ${(c.stderr || c.stdout || '').trim().slice(0, 160)}`;
}
const gitIn = (root, env, timeout) => (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', timeout, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
const within = (root, paths) => paths.map((p) => (path.isAbsolute(p) ? path.relative(root, p) : p)).filter((p) => fs.existsSync(path.join(root, p)));

// Commits the record files a tool just wrote in the shared folder. Never throws and never holds the writer up: what one
// commit could not take, the next write of the same file does. { ok: true, skipped? } | { ok: false, reason }
function keep(root, paths, { env = process.env } = {}) {
  try {
    if (!root || env.DELIVERY_NO_PUBLISH === '1' || !fs.existsSync(path.join(root, '.git'))) return { ok: true, skipped: true };
    const git = gitIn(root, env, 5000);
    if (git('symbolic-ref', '--quiet', 'HEAD').status !== 0 || git('remote', 'get-url', 'origin').status === 0) return { ok: true, skipped: true };
    const rel = within(root, paths);
    if (!rel.length || !(git('status', '--porcelain', '--', ...rel).stdout || '').trim()) return { ok: true, skipped: true };
    const message = `records: ${rel.map((p) => p.split(path.sep).join('/').replace(/^\.delivery\//, '')).join(', ')}`;
    let why = null;
    for (let i = 0; i < 4; i++) { // another git may hold the index for a moment
      if (i) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * i);
      why = commit(git, rel, message);
      if (!why || !/index\.lock|cannot lock ref/.test(why)) break;
    }
    return why ? { ok: false, reason: why } : { ok: true };
  } catch (err) { return { ok: false, reason: err.message }; }
}

// { ok: true } | { ok: false, reason }
function publish(root, paths, message, { env = process.env, timeoutMs = 20000 } = {}) {
  try {
    if (!root || env.DELIVERY_NO_PUBLISH === '1' || !fs.existsSync(path.join(root, '.git'))) return { ok: true, skipped: true }; // not a git checkout: nothing to publish to, as freshRoot skips it
    const git = gitIn(root, env, timeoutMs);
    const rel = within(root, paths);
    if (!rel.length) return { ok: false, reason: 'nothing was written' };
    // only the named paths are staged and committed; anything else staged or modified in the root stays as it is
    if (git('status', '--porcelain', '--', ...rel).stdout.trim()) {
      const why = commit(git, rel, message);
      if (why) return { ok: false, reason: why };
    }
    if (git('remote', 'get-url', 'origin').status !== 0) return { ok: false, reason: 'the project repo has no origin remote' };
    const branch = (git('rev-parse', '--abbrev-ref', 'HEAD').stdout || '').trim();
    if (!branch || branch === 'HEAD') return { ok: false, reason: 'the project root is not on a branch' };
    let push = git('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    if (push.status !== 0) {
      const f = git('fetch', '-q', 'origin', branch);
      if (f.status !== 0) return { ok: false, reason: `origin is not reachable: ${(f.stderr || f.stdout).trim().split('\n')[0].slice(0, 160)}` };
      const r = git('-c', 'rebase.autoStash=true', 'rebase', '-q', 'FETCH_HEAD');
      if (r.status !== 0) { git('rebase', '--abort'); return { ok: false, reason: `origin moved and the record commit does not rebase onto it: ${(r.stderr || r.stdout).trim().split('\n')[0].slice(0, 160)}` }; }
      push = git('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
      if (push.status !== 0) return { ok: false, reason: `push refused: ${(push.stderr || push.stdout).trim().split('\n')[0].slice(0, 160)}` };
    }
    return { ok: true };
  } catch (err) { return { ok: false, reason: err.message }; }
}

module.exports = { publish, keep };
