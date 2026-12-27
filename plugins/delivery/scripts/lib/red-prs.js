// scripts/lib/red-prs.js — the team's open pull requests whose checks failed, and whose first work each one is. Asked of
// GitHub by the watchdog's pass, which wakes that role (lib/watchdog.js), by the Delivery Manager's pass
// (lib/role-watch.js) and by the claim gate (lib/claim-gate.js), which holds its new claims.
//
// Counted by lib/reviews.js ciOf, as the merge gate counts: every run on the newest head. Red: one of them ended as
// failed. One that ended without a result (cancelled, out of date, waiting for a person) holds nobody and is only told of
// (stopped). A pull request the watchdog told somebody about stays theirs while a newer head is tested ("waiting"), until
// its checks are green or it is closed.
// Whose: whoever holds the bead it names, else the instance whose team/<instance> branch it is. Held by the Delivery
// Manager, or by a name that is not on the roster, it holds nobody's claims and goes to the Delivery Manager. One from a
// fork is not the team's.
// One held for the owner's approval ("## Held regressions" of its story) is red on purpose, so the checks that had failed
// when its passing review was recorded do not count (merge-gate.js heldReview). One that failed later does, or whose time
// is not known; where the held state cannot be read all of them do.
// Where GitHub gives no answer nothing is red, and the caller says that it was not read.
const { spawnSync } = require('child_process');

const LIMIT = 200;
const FIELDS = 'number,headRefOid,headRefName,isCrossRepository,body,statusCheckRollup';

// the open pull requests with their checks, in one call, or { unavailable }
function list(repo, { cwd, timeoutMs = 8000 } = {}) {
  const r = spawnSync('gh', ['pr', 'list', '-R', repo, '--state', 'open', '--limit', String(LIMIT), '--json', FIELDS], { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { unavailable: r.error.code === 'ENOENT' ? 'gh is not installed' : r.error.message };
  if (r.status !== 0) return { unavailable: String(r.stderr || '').trim().split('\n')[0].slice(0, 160) || `gh exited ${r.status}` };
  try { const j = JSON.parse(r.stdout); if (Array.isArray(j)) return j; } catch (err) { /* said below */ }
  return { unavailable: 'gh gave no list of pull requests' };
}

const failed = (c) => { const said = String(c.conclusion || c.state || '').toLowerCase(); return said === 'error' || require('./andon.js').FAILED.has(said); };
// a check's or a branch's name is written by the pull request's own code: one short line, with no quotes to end the ones
// it is given in
const plain = (s) => String(s).replace(/[^\p{L}\p{N} .,:;()[\]/_+@#-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
// when a check ended, in ms; 0: not known
const endedAt = (c) => Math.max(0, Date.parse(c.completedAt || (c.__typename === 'StatusContext' && c.startedAt) || '') || 0);
const BEAD_MAX = 64;
const BEADS_MAX = 10;

// { prs: [{ pr, head, state: 'red' | 'waiting', names, branch, beads, owner }], stopped: [the same], green: [pr], unavailable }
// beads: the tracker's, all of them; what a pull request names beside them is not repeated. green: those told about before
// whose checks have all passed since, but for held ones. ask (tests): the list
function read(root, { team, roleDir, beads = [], timeoutMs, verifyRecord, list: ask = list } = {}) {
  const none = { prs: [], stopped: [], green: [] };
  const repo = require('./gh-pr.js').productRepoOf(team, { roleDir });
  if (!repo) return none; // no product on GitHub, so no pull request
  const got = ask(repo, { cwd: root, timeoutMs });
  if (!Array.isArray(got)) return { ...none, unavailable: got.unavailable };
  const R = require('./reviews.js');
  let instances = [];
  try { instances = require('./manifest.js').expandInstances(team).filter((i) => !i.role.retired && i.role.id !== 'delivery-lead').map((i) => i.instance); } catch (err) { instances = []; }
  const known = (i) => instances.find((x) => R.norm(x) === i) || null;
  // the last word on each pull request in the wake log: told, or green since
  const told = new Set();
  for (const r of require('./watchdog.js').logRows(root)) {
    if (r.type === 'red-over') told.delete(String(r.pr));
    else if (r.type === 'wake') for (const k of r.keys || []) { const m = /^red:(\d+):/.exec(String(k)); if (m) told.add(m[1]); }
  }
  const byId = new Map(beads.map((b) => [b.id, b]));
  const out = none;
  for (const p of got.filter((x) => x && x.number && !x.isCrossRepository)) {
    let checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
    let ci = R.ciOf(checks);
    const held = checks.some(failed) && require('../merge-gate.js').heldReview(root, p.number, { head: p.headRefOid, ci, team, repo, beads, verifyRecord });
    if (held) {
      checks = checks.filter((c) => !(failed(c) && endedAt(c) && endedAt(c) <= Date.parse(held.at)));
      ci = checks.length ? R.ciOf(checks) : { state: 'green', names: [] };
    }
    const fails = R.ciOf(checks.filter(failed)).names;
    const before = told.has(String(p.number));
    if (ci.state === 'green' && before) out.green.push(p.number);
    if (ci.state === 'none' || ci.state === 'green' || (ci.state === 'pending' && !before)) continue;
    const named = R.refsOf(p.body).filter((id) => id.length <= BEAD_MAX && byId.has(id)).slice(0, BEADS_MAX);
    const holders = named.map((id) => byId.get(id)).filter((b) => b.status !== 'closed' && b.assignee).map((b) => R.norm(b.assignee));
    const author = R.norm(R.branchOwner(p.headRefName));
    const row = { pr: p.number, head: p.headRefOid, state: ci.state === 'pending' ? 'waiting' : 'red', names: [...new Set((fails.length ? fails : ci.names).map(plain))], branch: plain(p.headRefName), beads: named,
      owner: !holders.length || holders.includes(author) ? known(author) : holders.map(known).find(Boolean) || null };
    (ci.state === 'red' && !fails.length ? out.stopped : out.prs).push(row);
  }
  return out;
}

// names from GitHub, in quotes; most: how many of them
const some = (names, most = 3) => `the names are GitHub's: ${names.slice(0, most).map((n) => `"${n}"`).join(', ')}${names.length > most ? ` and ${names.length - most} more` : ''}`;
// "is red (the names are GitHub's: "unit", "lint")", for a line about it
const how = (p, most) => (p.state === 'red' ? `is red (${some(p.names, most)})` : 'was red and its newest head is not green yet');

// The red pull request of taker's own that keeps it from starting this bead, or null. The one rule of the claim gate, the
// watchdog and the Delivery Manager's pass: a bead that a red pull request names goes on, and so does what goesOn(bead,
// taker) says (lib/daily-plan.js claimReader): any repair, and its own work.
const stopsStart = (bead, taker, prs, goesOn) => {
  const own = prs.find((r) => r.owner === taker);
  return own && !prs.some((r) => r.beads.includes(bead.id)) && !goesOn(bead, taker) ? own : null;
};

module.exports = { read, how, some, stopsStart };
