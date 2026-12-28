// scripts/lib/feature-checks.js — which features a change affects, and the check each declares. The
// owner's ask: "the other feature impacted by new work must be clearly tested for any regression". A
// declared feature names its check in the product's own register (.delivery/features.json):
//   { "id": "checkout", "anchors": ["src/checkout/**"], "check": "npm run test:checkout" }
// any command, any language, run from the repository root. The reviewer runs the affected ones
// (review-run.js test) and the merge gate refuses until the review records them passing. A feature may say
// "always": true beside its check: a rule over the whole repository, which any change can break. check.js runs
// those before a push, whatever changed; the review and the merge gate go by what the change reaches, as before.
const { spawnSync } = require('child_process');
const F = require('./features.js');

const C = require('./codemap.js');

const PINS = ['-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const gitIn = (dir, env) => (...a) => spawnSync('git', [...PINS, '-C', dir, ...a], { encoding: 'utf8', timeout: 20000, maxBuffer: 1 << 26, ...(env ? { env } : {}) });
const short = (s) => String(s).slice(0, 12);
const isRegister = (f) => f === F.REGISTER || f.endsWith(`/${F.REGISTER}`);
// files whose change cannot break a feature's check, or that the checks themselves are
const HARMLESS = /(?:^|\/)(?:tests?|testing|__tests__|spec)\/|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$|(?:^|\/)\.delivery\//;

// files that carry no behaviour of their own: nothing to claim in a feature
const ASSET = /\.(?:png|jpe?g|gif|svg|ico|webp|pdf|woff2?|ttf|eot|zip|gz|lock|map|txt|ndjson|log|csv)$|(?:^|\/)(?:LICENSE[^/]*|NOTICE|\.gitignore|\.gitattributes|\.editorconfig)$/i;

// feature id -> its check commands at `ref`, from every register there: a second register never hides
// another's checks
function declaredChecks(dir, ref, env) {
  const git = gitIn(dir, env);
  const tree = git('ls-tree', '-r', '--full-tree', '--name-only', ref);
  if (tree.status !== 0) return { checks: {}, registers: [] };
  const registers = tree.stdout.split('\n').filter(isRegister);
  const checks = {}; let unreadable; let declares = false; const always = new Set();
  for (const file of registers) {
    let list;
    try { list = JSON.parse(git('show', `${ref}:${file}`).stdout).features || []; if (!Array.isArray(list)) throw new Error('not a list'); } catch (err) { unreadable = file; continue; }
    for (const x of list) {
      if (x && x.id) declares = true;
      if (!x || !x.id || typeof x.check !== 'string' || !x.check.trim()) continue;
      if (x.always === true) always.add(x.id);
      if (!checks[x.id]) checks[x.id] = [];
      if (!checks[x.id].includes(x.check.trim())) checks[x.id].push(x.check.trim());
    }
  }
  return { checks, registers, declares, always, ...(unreadable ? { unreadable } : {}) };
}

// one reach from several sides
function union(sides) {
  const bad = sides.find((x) => x.error);
  if (bad || sides.length < 2) return bad || sides[0] || null;
  const all = (f) => [...new Set(sides.flatMap(f))];
  const ids = all((x) => x.live.ids);
  return { features: all((x) => x.features.map((y) => y.id)).map((id) => ({ id })), live: { reached: all((x) => x.live.reached), ids, total: ids.length, uncounted: all((x) => x.live.uncounted) } };
}

// Fetches what is missing (objects and remote refs only, never the checkout; not at all with
// `fetch: false`) and returns where the change starts and the base as it stands: { from, tip, stale }
function start(dir, base, head, { env, fetch = true } = {}) {
  const git = gitIn(dir, env);
  const named = /^(?!-)[\w./-]+$/.test(base);
  const remote = git('remote', 'get-url', 'origin').status === 0;
  const fetched = !fetch || (named && git('fetch', '--quiet', '--no-write-fetch-head', 'origin', base).status === 0);
  const has = () => git('cat-file', '-e', `${head}^{commit}`).status === 0;
  if (fetch && !has()) git('fetch', '--quiet', '--no-write-fetch-head', 'origin', head);
  if (!has()) return { missing: `commit ${short(head)} is not in ${dir}; fetch it there and check again` };
  let from = null; let tip = null;
  for (const ref of named ? [`refs/remotes/origin/${base}`, `refs/heads/${base}`] : []) {
    const m = git('merge-base', ref, head);
    if (m.status === 0) { from = m.stdout.trim(); tip = ref; break; }
  }
  // with no remote the local base is the base; with one, an unrefreshed copy may be stale
  return { from, tip, stale: Boolean(from && remote && !fetched) };
}

// [status, path] of every file the commits changed; renames read as a removal and an addition
function changedBetween(dir, from, head, env) {
  const diff = gitIn(dir, env)('diff', '--name-status', '--no-renames', '-z', from, head);
  if (diff.status !== 0) return null;
  const parts = diff.stdout.split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push([parts[i], parts[i + 1]]);
  return out;
}

// What the commits from `from` to `head` reach: changed files at the head, and the files they changed
// or removed also where they stood before, so a change that drops a feature or its link still counts it.
function reachBetween(dir, from, head) {
  const changed = changedBetween(dir, from, head);
  if (!changed) return { error: `git could not compare ${short(from)} and ${short(head)}` };
  const kept = changed.filter(([s]) => s !== 'D').map(([, f]) => f);
  const before = changed.filter(([s]) => s !== 'A').map(([, f]) => f);
  const { reachOf } = require('../ready.js');
  return union([kept.length ? reachOf(dir, kept, head) : null, before.length ? reachOf(dir, before, from) : null].filter(Boolean));
}

// the declared features any register at `ref` says `paths` reach, and the paths some feature accounts for
function affectedAt(dir, ref, paths, hit, accounted) {
  const map = C.buildMap(dir, ref);
  const present = new Set(map.files);
  for (const register of map.files.filter(isRegister)) {
    // the map reads the first register it lists: put each first in turn
    const view = { ...map, files: [register, ...map.files.filter((f) => f !== register)] };
    const feats = F.featuresOf(view).filter((f) => f.kind === 'declared');
    for (const f of feats.filter((x) => x.anchors.length)) {
      const files = C.reach(view, f.anchors);
      for (const p of paths) if (files.has(p)) { hit.add(f.id); accounted.add(p); }
    }
    for (const p of F.plannedFor(feats, paths.filter((x) => !present.has(x)))) { p.features.forEach((f) => hit.add(f.id)); accounted.add(p.path); }
  }
}

// The checks a pull request must pass: { none } when the product declares no feature; { error, declared }
// when it cannot be told; else { checks: [{ id, command }], unchecked: [ids], all: why or null, notRun:
// { ids, why } or null, always: [ids that run whatever changed], reached: [ids the change is known to reach] }. The check the base declares is the one run, so a change cannot weaken its own. Where
// what a change affects cannot be told (a file no feature accounts for, an edited register), every check is
// required. A plugin's evaluations that no installed copy uses (lib/never-runs.js) affect no feature, as tests do.
function required(dir, base, head, opts = {}) {
  const { env } = opts;
  const s = start(dir, base, head, opts);
  if (s.missing) {
    const here = declaredChecks(dir, 'HEAD', env);
    return here.declares || here.unreadable ? { error: s.missing, declared: true } : { none: true };
  }
  // the base as it stands, then where the change started, then the change itself; a branch cut from the newest base
  // makes the first two one commit, read once
  const refs = [...new Map([s.tip, s.from, head].filter(Boolean).map((r) => [C.resolveCommit(dir, r), r])).values()];
  const sides = refs.map((ref) => declaredChecks(dir, ref, env));
  const checks = {};
  for (const side of sides) for (const [id, commands] of Object.entries(side.checks)) if (!checks[id]) checks[id] = commands;
  const unreadable = sides.map((x) => x.unreadable).find(Boolean);
  if (!sides.some((x) => x.declares) && !unreadable) return { none: true };
  if (unreadable) return { error: `${unreadable} cannot be read, so the checks are not known`, declared: true };
  if (!s.from) return { error: `the base ${base} was not found in ${dir}`, declared: true };
  if (s.stale) return { error: `the base ${base} could not be refreshed, so what changed is not certain`, declared: true };
  const changed = changedBetween(dir, s.from, head, env);
  if (!changed) return { error: `git could not compare ${short(s.from)} and ${short(head)}`, declared: true };
  const paths = changed.map(([, f]) => f);
  const hit = new Set(); const accounted = new Set();
  for (const ref of refs) affectedAt(dir, ref, paths, hit, accounted);
  const registers = paths.filter(isRegister);
  const NR = require('./never-runs.js');
  const loose = paths.filter((p) => !accounted.has(p) && !HARMLESS.test(p) && C.langOf(p) !== 'doc');
  const used = NR.usedOf(dir, refs, loose.filter(NR.onList));
  const unknown = loose.filter((p) => !NR.onList(p) || used.has(p));
  const all = registers.length ? `the change edits ${registers.join(', ')}`
    : unknown.length ? `no feature accounts for ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''}, so what they affect is not known` : null;
  const wanted = all ? [...new Set([...hit, ...Object.keys(checks)])] : [...hit];
  // code that exists after the change and that no feature claims: nothing can say what would test it
  const gone = new Set(changed.filter(([s_]) => s_ === 'D').map(([, f]) => f));
  const unplaced = unknown.filter((p) => !gone.has(p) && !isRegister(p) && C.langOf(p) !== 'conf' && !ASSET.test(p));
  const idle = Object.keys(checks).filter((id) => !wanted.includes(id));
  const notRun = idle.length ? { ids: idle, why: `no changed file reaches ${idle.length === 1 ? 'it' : 'them'} (${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''})` } : null;
  return { checks: wanted.filter((id) => checks[id]).flatMap((id) => checks[id].map((command) => ({ id, command }))), unchecked: [...hit].filter((id) => !checks[id]), unplaced, all, notRun, always: [...new Set(sides.flatMap((x) => [...x.always]))].flatMap((id) => checks[id].map((command) => ({ id, command }))), reached: [...hit] };
}

module.exports = { ASSET, declaredChecks, union, start, changedBetween, reachBetween, required };
