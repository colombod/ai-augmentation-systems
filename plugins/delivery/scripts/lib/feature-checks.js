// scripts/lib/feature-checks.js — which features a change affects, and the check each declares. The
// owner's ask: "the other feature impacted by new work must be clearly tested for any regression". A
// declared feature names its check in the product's own register (.delivery/features.json):
//   { "id": "checkout", "anchors": ["src/checkout/**"], "check": "npm run test:checkout" }
// any command, any language, run from the repository root. The reviewer runs the affected ones
// (review-run.js test) and the merge gate refuses until the review records them passing.
const { spawnSync } = require('child_process');
const F = require('./features.js');

const PINS = ['-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const gitIn = (dir) => (...a) => spawnSync('git', [...PINS, '-C', dir, ...a], { encoding: 'utf8', timeout: 20000, maxBuffer: 1 << 26 });
const short = (s) => String(s).slice(0, 12);

// feature id -> check command, from the register at `ref` (the one the map reads: the first)
function declaredChecks(dir, ref) {
  const git = gitIn(dir);
  const tree = git('ls-tree', '-r', '--full-tree', '--name-only', ref);
  if (tree.status !== 0) return { checks: {} };
  const file = tree.stdout.split('\n').find((x) => x === F.REGISTER || x.endsWith(`/${F.REGISTER}`));
  if (!file) return { checks: {} };
  let list;
  try { list = JSON.parse(git('show', `${ref}:${file}`).stdout).features || []; } catch (err) { return { checks: {}, unreadable: file }; }
  return { checks: Object.fromEntries(list.filter((x) => x && x.id && typeof x.check === 'string' && x.check.trim()).map((x) => [x.id, x.check.trim()])) };
}

// one reach from several sides
function union(sides) {
  const bad = sides.find((x) => x.error);
  if (bad || sides.length < 2) return bad || sides[0] || null;
  const all = (f) => [...new Set(sides.flatMap(f))];
  const ids = all((x) => x.live.ids);
  return { features: all((x) => x.features.map((y) => y.id)).map((id) => ({ id })), live: { reached: all((x) => x.live.reached), ids, total: ids.length, uncounted: all((x) => x.live.uncounted) } };
}

// Fetches what is missing (objects and remote refs only, never the checkout) and returns where the
// change starts: { from } or { from: null }, with whether the base could be refreshed
function start(dir, base, head) {
  const git = gitIn(dir);
  const named = /^(?!-)[\w./-]+$/.test(base);
  const remote = git('remote', 'get-url', 'origin').status === 0;
  const fetched = named && git('fetch', '--quiet', '--no-write-fetch-head', 'origin', base).status === 0;
  const has = () => git('cat-file', '-e', `${head}^{commit}`).status === 0;
  if (!has()) git('fetch', '--quiet', '--no-write-fetch-head', 'origin', head);
  if (!has()) return { missing: `commit ${short(head)} is not in ${dir}; fetch it there and check again` };
  let from = null;
  for (const ref of named ? [`refs/remotes/origin/${base}`, `refs/heads/${base}`] : []) {
    const m = git('merge-base', ref, head);
    if (m.status === 0) { from = m.stdout.trim(); break; }
  }
  // with no remote the local base is the base; with one, an unrefreshed copy may be stale
  return { from, stale: Boolean(from && remote && !fetched) };
}

// What the commits from `from` to `head` reach: changed files at the head, and the files they changed
// or removed also where they stood before, so a change that drops a feature or its link still counts it.
// Renames read as a removal and an addition.
function reachBetween(dir, from, head) {
  const diff = gitIn(dir)('diff', '--name-status', '--no-renames', '-z', from, head);
  if (diff.status !== 0) return { error: `git could not compare ${short(from)} and ${short(head)}` };
  const parts = diff.stdout.split('\0').filter(Boolean);
  const kept = []; const before = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== 'D') kept.push(parts[i + 1]);
    if (parts[i] !== 'A') before.push(parts[i + 1]);
  }
  const { reachOf } = require('../ready.js');
  return union([kept.length ? reachOf(dir, kept, head) : null, before.length ? reachOf(dir, before, from) : null].filter(Boolean));
}

// The checks a pull request must pass: { none } when the product declares none; { error, declared }
// when it cannot be told; else { checks: [{ id, command }], unchecked: [ids] }. A check the base
// declares is the one run, so a change cannot weaken its own.
function required(dir, base, head) {
  const s = start(dir, base, head);
  if (s.missing) {
    const here = declaredChecks(dir, 'HEAD');
    return Object.keys(here.checks).length || here.unreadable ? { error: s.missing, declared: true } : { none: true };
  }
  const now = declaredChecks(dir, head);
  const was = s.from ? declaredChecks(dir, s.from) : { checks: {} };
  const checks = { ...now.checks, ...was.checks };
  const unreadable = now.unreadable || was.unreadable;
  if (!Object.keys(checks).length && !unreadable) return { none: true };
  if (unreadable) return { error: `${unreadable} cannot be read, so the checks are not known`, declared: true };
  if (!s.from) return { error: `the base ${base} was not found in ${dir}`, declared: true };
  if (s.stale) return { error: `the base ${base} could not be refreshed, so what changed is not certain`, declared: true };
  const reach = reachBetween(dir, s.from, head);
  if (!reach) return { checks: [], unchecked: [] };
  if (reach.error) return { error: reach.error, declared: true };
  const hit = reach.live.reached;
  return { checks: hit.filter((id) => checks[id]).map((id) => ({ id, command: checks[id] })), unchecked: hit.filter((id) => !checks[id]) };
}

module.exports = { declaredChecks, union, start, reachBetween, required };
