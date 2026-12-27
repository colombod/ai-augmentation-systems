// scripts/lib/red-prs.js — the team's open pull requests whose checks failed, and whose first work each one is. Asked of
// GitHub by the watchdog's pass, which wakes that role (lib/watchdog.js), by the Delivery Manager's pass
// (lib/role-watch.js) and by the claim gate (lib/claim-gate.js), which holds its new claims.
//
// Red: a check of the newest head ended as failed, any check, as the merge gate counts them. One still running, cancelled
// or skipped is not, and of one check run twice on a head the later counts. A pull request the watchdog told somebody
// about stays theirs while a newer head is tested ("waiting"), until its checks are green or it is closed.
// Whose: the instance whose team/<instance> branch it is, unless a bead it names is with another one now (handed over).
// Nobody's when neither is on the roster, or it is the Delivery Manager's: that goes to them, and holds nobody. One from a
// fork is not the team's.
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

// the last run of each check
function newest(rollup) {
  const by = new Map();
  for (const c of Array.isArray(rollup) ? rollup : []) {
    const key = c.context ? `status ${c.context}` : `${c.workflowName || ''}/${c.name}`;
    const had = by.get(key);
    if (!had || String(c.startedAt || '') >= String(had.startedAt || '')) by.set(key, c);
  }
  return [...by.values()];
}
const failed = (c) => { const said = String(c.conclusion || c.state || '').toLowerCase(); return said === 'error' || require('./andon.js').FAILED.has(said); };
// a check's name is written by the pull request's own code: one short line, with nothing that reads as more
const plain = (s) => String(s).replace(/[^\p{L}\p{N} .,:;()[\]/_+@#-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// { prs: [{ pr, head, state: 'red' | 'waiting', names, branch, beads, owner }], green: [pr], unavailable }
// beadOf: id -> bead or null. green: those told about before whose checks have all passed since. ask (tests): the list
function read(root, { team, roleDir, beadOf = () => null, timeoutMs, list: ask = list } = {}) {
  const none = { prs: [], green: [] };
  const repo = require('./gh-pr.js').productRepoOf(team, { roleDir });
  if (!repo) return none; // no product on GitHub, so no pull request
  const got = ask(repo, { cwd: root, timeoutMs });
  if (!Array.isArray(got)) return { ...none, unavailable: got.unavailable };
  const R = require('./reviews.js');
  let instances = [];
  try { instances = require('./manifest.js').expandInstances(team).filter((i) => !i.role.retired && i.role.id !== 'delivery-lead').map((i) => i.instance); } catch (err) { instances = []; }
  const known = (i) => (instances.includes(i) ? i : null);
  // the last word on each pull request in the wake log: told, or green since
  const told = new Map();
  for (const r of require('./watchdog.js').logRows(root)) {
    if (r.type === 'red-over') told.delete(String(r.pr));
    else if (r.type === 'wake') for (const k of r.keys || []) { const m = /^red:(\d+):/.exec(String(k)); if (m) told.set(m[1], true); }
  }
  const out = { prs: [], green: [] };
  for (const p of got.filter((x) => x && x.number && !x.isCrossRepository)) {
    const checks = newest(p.statusCheckRollup);
    const names = [...new Set(R.ciOf(checks.filter(failed)).names.map(plain))];
    const now = R.ciOf(checks).state;
    if (!names.length) {
      if (!told.has(String(p.number)) || now === 'none') continue;
      if (now === 'green') { out.green.push(p.number); continue; }
    }
    const beads = R.refsOf(p.body);
    const holders = beads.map((id) => { let b = null; try { b = beadOf(id); } catch (err) { b = null; } return b && b.status !== 'closed' && b.assignee ? known(R.norm(b.assignee)) : null; }).filter(Boolean);
    const author = known(R.branchOwner(p.headRefName));
    out.prs.push({ pr: p.number, head: p.headRefOid, state: names.length ? 'red' : 'waiting', names, branch: plain(p.headRefName), beads, owner: !holders.length || holders.includes(author) ? author : holders[0] });
  }
  return out;
}

const some = (names) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
// "is red (unit, lint)", for a line about it
const how = (p) => (p.state === 'red' ? `is red (${some(p.names)})` : 'was red and its newest head is not green yet');

module.exports = { read, how };
