// scripts/lib/reviews.js — review records and the merge gate's rule (R-32, R-24).
//
// One file per pull request, <project>/.delivery/reviews/prs/<pr>.ndjson: append-only and chained the
// way evidence is (seq, prev = sha12 of the previous line), written only by review.js and merge-gate.js
// (every lane refuses a hand write). Rows: request (who is asked, at which head, the beads the pull
// request refs and their authors), review (pass or changes at a head, independent or advisory), ci
// (a recorded result where gh cannot read the checks), sent-back (a conflict, a finding or red CI sent
// to the owner) and merged. The rule: a passing independent review of the current head, recorded after
// the last send-back, with no newer "changes" on that head, CI green and no conflict.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { withLock } = require('./lock.js');
const G = require('./gates.js');

const REL = path.join('.delivery', 'reviews', 'prs');
const PR = /^[1-9]\d{0,8}$/;
const SHA = /^[0-9a-f]{7,40}$/i;
const FULL_SHA = /^[0-9a-f]{40}$/i;
// reviewers whose rows are advisory: bots (any [bot] or -bot name, Copilot, GitHub Actions and the like)
const BOT = /\[bot\]$|[-_]bot$|^bot[-_]|^(?:github-)?copilot\b|^gemini-code-assist|^claude$|^github-actions\b|^coderabbit|^dependabot|^renovate|^sonarcloud|^sonarqube|^codecov|^codex\b/i;
// generated files do not count toward a pull request's size (R-24)
const GENERATED = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|npm-shrinkwrap\.json|go\.sum|[^/]*\.lock)$|(?:^|\/)(?:dist|build|out|vendor|node_modules|generated|gen|__generated__|target|coverage)\/|\.min\.(?:js|css)$|\.(?:snap|map)$|\.pb\.go$|_pb2(?:_grpc)?\.py$|\.g\.dart$|\.generated\.[a-z]+$/;
// a builder works on team/<instance> (prepare-role's worktree branch): the pull request's author
const BRANCH = /^team\/([a-z0-9][a-z0-9-]*)$/i; // exactly prepare-role's branch, nothing under it
const DEFAULT_SIZE = 600;
const sha12 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
// a hint names the command as the session can run it (lib/launcher.js scriptCommand)
const cmd = (script, args, root) => `\`${require('./launcher.js').scriptCommand(script, root)} ${args}\``;

// One chain per writer (the session that ran the script), .delivery/reviews/prs/<pr>/<writer>.ndjson:
// sessions on different hosts each append to their own file, so their checkouts merge in git without
// forking a chain (as the operator store and the warnings ledger do). A reader merges every chain of a
// pull request in time order and numbers the rows in that order (seq); each file's own `n` and `prev`
// keep it tamper-evident. A file name that is not an instance id is still read (a copy from another host).
const WRITER = /^[a-z0-9][a-z0-9-]*$/;
const writerOf = (w) => (WRITER.test(String(w || '')) ? String(w) : 'local');
const dirOf = (root, pr) => path.join(root, REL, String(pr));
const fileOf = (root, pr, writer) => path.join(dirOf(root, pr), `${writerOf(writer)}.ndjson`);

const instanceOf = (actor) => String(actor || '').split('/').pop();
// one identity, whatever its form: Builder-1, dev@pc/builder-1, builder-1@pc and the Delivery Manager alias
function norm(id) {
  const s = String(id || '').trim().toLowerCase().split('/').pop().replace(/@.*$/, '').replace(/_/g, '-').replace(/[.,;:!?)\]'"`]+$/, '');
  return s.replace(/^delivery-manager(?=$|-\d+$)/, 'delivery-lead');
}
// a bot under any of its names (dev@pc/copilot, scan-bot@pc) stays a bot
const isBot = (id) => BOT.test(String(id || '').trim()) || BOT.test(norm(id));
const branchOwner = (ref) => { const m = BRANCH.exec(String(ref || '')); return m ? m[1].toLowerCase() : null; };


function readChain(file, pr) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return { rows: [], problem: null }; }
  const rows = [];
  let prev = 'start';
  const name = path.basename(file);
  for (const line of text.split('\n').filter((l) => l.trim())) {
    let r;
    try { r = JSON.parse(line); } catch (err) { return { rows, problem: `line ${rows.length + 1} of PR ${pr}'s review chain ${name} is not a row` }; }
    if (!r || r.n !== rows.length + 1 || r.prev !== prev) return { rows, problem: `row ${(r && r.id) || rows.length + 1} breaks PR ${pr}'s review chain ${name} (edited or deleted line)` };
    rows.push(r);
    prev = sha12(line);
  }
  return { rows, problem: null };
}

// { rows, problem }: every chain of the pull request merged in time order; a broken chain is a problem
// (the gate refuses on it, and status reports it), never a shorter history
function read(root, pr) {
  let files = [];
  try { files = fs.readdirSync(dirOf(root, pr)).filter((f) => f.endsWith('.ndjson')).sort(); } catch (err) { return { rows: [], problem: null }; }
  const chains = [];
  for (const f of files) {
    const c = readChain(path.join(dirOf(root, pr), f), pr);
    if (c.problem) return { rows: [], problem: c.problem };
    chains.push(c.rows);
  }
  // k-way merge by time: each chain keeps its own order
  const out = [];
  const at = chains.map(() => 0);
  for (;;) {
    let best = -1;
    for (let c = 0; c < chains.length; c++) {
      const r = chains[c][at[c]];
      if (r && (best < 0 || String(r.at) < String(chains[best][at[best]].at))) best = c;
    }
    if (best < 0) break;
    out.push({ ...chains[best][at[best]++], seq: out.length + 1 });
  }
  return { rows: out, problem: null };
}

function append(root, pr, row, writer) {
  const file = fileOf(root, pr, writer);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(`${file}.lock`, () => {
    let lines = [];
    try { lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()); } catch (err) { lines = []; }
    const n = lines.length + 1;
    const full = { id: `rv-${pr}-${writerOf(writer)}-${n}`, pr: Number(pr), n, prev: lines.length ? sha12(lines[lines.length - 1]) : 'start', ...require('./pii.js').scrubDeep(row) };
    fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
    return full;
  }, { strict: true, waitMs: 2000 });
}

// Publish the writer's chain file for a pull request to the project repo's origin, so the gate on
// another host reads the same rows. Returns the line to print when it did not publish, else ''.
function publish(root, pr, writer, event, { env = process.env } = {}) {
  const res = require('./publish-records.js').publish(root, [path.join(REL, String(pr), `${writerOf(writer)}.ndjson`)], `reviews: PR ${pr} ${event} (${writerOf(writer)})`, { env });
  return res.ok ? '' : `review rows for PR ${pr} not published: ${res.reason}`;
}

function listPrs(root) {
  try { return fs.readdirSync(path.join(root, REL)).filter((f) => /^\d+$/.test(f)).sort((a, b) => a - b); } catch (err) { return []; }
}

// `Refs <bead>` lines in a pull request body (the builder brief's form; "Refs: <id>" too)
function refsOf(body) {
  const out = [];
  const re = /\bRefs:?\s+([A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9])/g;
  let m;
  while ((m = re.exec(String(body || '')))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

// The stories a set of beads belong to: a story bead itself, else its parent
function storiesOf(beads) {
  return [...new Set(beads.map((b) => ((b.labels || []).includes('story') || !b.parent ? b.id : b.parent)))];
}

// Every actor stamped on the beads (and their stories) as an author, as actors and instances
function authorsOfBeads(beads, instances = []) {
  const actors = new Set();
  for (const b of beads) for (const a of G.authorsOf(b, instances).actors) actors.add(a);
  return [...actors];
}
const isAuthor = (authors, id) => !!id && authors.some((a) => norm(a) === norm(id));

// Changed lines that count toward the size cap: generated files are left out
function changedLines(pr) {
  if (Array.isArray(pr.files) && pr.files.length) return pr.files.filter((f) => !GENERATED.test(String(f.path || ''))).reduce((n, f) => n + (Number(f.additions) || 0) + (Number(f.deletions) || 0), 0);
  return (Number(pr.additions) || 0) + (Number(pr.deletions) || 0);
}

// Size and scope warnings (R-24, R-23): never a refusal
function scopeWarnings({ pr, lines, stories, threshold }) {
  const out = [];
  if (Number.isFinite(lines) && lines > threshold) out.push({ kind: 'pr-size', rule: 'R-24', detail: `PR ${pr} changes ${lines} lines, over ${threshold}: split it, or say in the review request why it is one change` });
  if (stories.length > 1) out.push({ kind: 'pr-scope', rule: 'R-24', detail: `PR ${pr} touches ${stories.length} stories (${stories.join(', ')}): one story per pull request` });
  return out;
}

// GitHub lists every run of a check on a head, so a failure that passed on a new run is still listed. A
// check is its workflow name, its own name and the event that started it: a push run and a pull request
// run test different code. A run stops counting only for a SUCCESS of the same check that started after
// it had finished, in another workflow run (one run can hold two jobs of one name). Anything that cannot be told leaves both counting. Commit statuses and runs without a
// workflow name always count. gh's list has no event, so it is read from the run its detailsUrl names,
// and only when that decides something.
const PASSED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];
const RUN_URL = /^https:\/\/github\.com\/((?!\.\.?\/)[\w.-]+\/(?!\.\.?\/)[\w.-]+)\/actions\/runs\/(\d+)(?:\/|$)/;
const up = (x) => String(x || '').toUpperCase();
const runId = (c) => (RUN_URL.exec(String(c.detailsUrl || '')) || [])[2];

// The reads of one ciOf call share a time limit: the gate runs inside a hook, which has its own.
function eventReader({ readMs = 5000, totalMs = 10000 } = {}) {
  const seen = new Map();
  const until = Date.now() + totalMs;
  return (c) => {
    const [, repo, id] = RUN_URL.exec(String(c.detailsUrl || '')) || [];
    if (!id) return null;
    if (!seen.has(id)) {
      const left = until - Date.now();
      let event = null;
      if (left > 0) {
        try {
          const r = spawnSync('gh', ['api', `repos/${repo}/actions/runs/${id}`], { encoding: 'utf8', timeout: Math.min(left, readMs) });
          if (r.status === 0) event = JSON.parse(r.stdout).event || null;
        } catch (err) { event = null; }
      }
      seen.set(id, event);
    }
    return seen.get(id);
  };
}

// { replaced: true } when a later success stands for this failed run; else why it could not be told, if so.
function replacement(c, rollup, eventOf) {
  if (!c.workflowName || !c.name || up(c.status) !== 'COMPLETED' || PASSED.includes(up(c.conclusion))) return {};
  const successes = rollup.filter((n) => n.workflowName === c.workflowName && n.name === c.name && up(n.status) === 'COMPLETED' && up(n.conclusion) === 'SUCCESS' && runId(n) && runId(n) !== runId(c));
  if (!successes.length) return {};
  const end = Date.parse(c.completedAt); // gh prints year 1 for a time that is not there
  const starts = successes.map((n) => Date.parse(n.startedAt));
  const after = successes.filter((n, i) => end > 0 && starts[i] > end);
  if (!after.length) {
    if (!(end > 0) || starts.some((t) => !(t > 0))) return { unread: 'when it ran could not be read' };
    return starts.includes(end) ? { unread: 'the times do not say which run came first' } : {};
  }
  const mine = eventOf(c);
  const theirs = after.map(eventOf);
  if (mine && theirs.includes(mine)) return { replaced: true };
  return !mine || theirs.some((e) => !e) ? { unread: 'the event that started it could not be read' } : {};
}

// The checks gh reports, as green / pending / red with the names that are not green; none when empty
function ciOf(rollup, { eventOf = eventReader() } = {}) {
  if (!Array.isArray(rollup) || !rollup.length) return { state: 'none', names: [] };
  const red = [];
  const pending = [];
  for (const c of rollup) {
    const name = c.name || c.context || 'check';
    if (c.__typename === 'StatusContext' || (c.state && !c.status)) {
      const s = String(c.state || '').toUpperCase();
      if (s === 'SUCCESS') continue;
      (['PENDING', 'EXPECTED'].includes(s) ? pending : red).push(name);
      continue;
    }
    if (String(c.status || '').toUpperCase() !== 'COMPLETED') { pending.push(name); continue; }
    if (PASSED.includes(up(c.conclusion))) continue;
    const { replaced, unread } = replacement(c, rollup, eventOf);
    if (!replaced) red.push(unread ? `${name}: ${unread}` : name);
  }
  if (red.length) return { state: 'red', names: red };
  if (pending.length) return { state: 'pending', names: pending };
  return { state: 'green', names: [] };
}

// The latest request's beads, authors and title (the review rows are checked against them)
function lastRequest(rows) { return [...rows].reverse().find((r) => r.type === 'request') || null; }
const cutOf = (rows) => rows.reduce((n, r) => (r.type === 'sent-back' ? r.seq : n), 0);

// The merge gate's rule. ctx: { head, ci: { state, names } | null (gh not readable), mergeable, botsCount }.
// { ok, review, why, fix } — why and fix are the two lines of a refusal.
// rows recorded for another repository never count (a changed product_github, a fork's equal heads)
const ofRepo = (rows, repo) => (repo ? rows.filter((r) => r.repo && String(r.repo).toLowerCase() === String(repo).toLowerCase()) : rows);
const counter = (botsCount) => (r) => r.kind === 'independent' || (botsCount && r.kind === 'advisory');

function evaluate(pr, allRows, { head, ci, mergeable, botsCount = false, problem, repo } = {}) {
  const rows = ofRepo(allRows, repo);
  const req = lastRequest(rows);
  const R_ = repo ? ` -R ${repo}` : '';
  const reviewer = req ? req.reviewer : '<reviewer>';
  const again = cmd('review.js', `request ${pr} --reviewer ${reviewer}`);
  const sendBack = (reason) => cmd('review.js', `send-back ${pr} --reason ${reason}`);
  if (problem) return { ok: false, why: problem, fix: `Restore the record from git (\`git log -p -- ${REL}/${pr}/\`) or ask for a fresh review: ${again}` };
  if (!head) return { ok: false, why: `PR ${pr}'s current head is not known (gh could not read it)`, fix: `Name it: \`gh pr merge ${pr}${repo ? ` -R ${repo}` : ''} --match-head-commit <full head sha>\`` };
  if (String(mergeable || '').toUpperCase() === 'UNKNOWN') return { ok: false, why: `GitHub is still computing whether PR ${pr} merges cleanly; try again in a minute`, fix: `Then: ${cmd('merge-gate.js', `check ${pr}`)}` };
  if (String(mergeable || '').toUpperCase() === 'CONFLICTING') return { ok: false, why: `PR ${pr} has conflicts with its base: its owner resolves them, never the Delivery Manager`, fix: `Send it back: ${sendBack('conflict')}; once the owner pushes the fix, ask for review again` };
  const cut = cutOf(rows);
  const live = rows.filter((r) => r.type === 'review' && r.seq > cut);
  const onHead = live.filter((r) => G.shaMatch(r.head, head));
  const counts = counter(botsCount);
  const pass = [...onHead].reverse().find((r) => counts(r) && r.result === 'pass');
  const changes = [...onHead].reverse().find((r) => counts(r) && r.result === 'changes');
  if (changes && (!pass || changes.seq > pass.seq)) return { ok: false, why: `review ${changes.id} by ${changes.reviewer} asked for changes on ${short(head)}: ${String(changes.summary || '').slice(0, 120)}`, fix: `Send it back to its owner: ${sendBack('changes')}; after the fix, ask for review again: ${again}` };
  if (!pass) {
    const older = [...live].reverse().find((r) => counts(r) && r.result === 'pass');
    if (older) return { ok: false, why: `the review is for an older head (${short(older.head)}); PR ${pr} is now at ${short(head)}`, fix: `Ask for review of ${short(head)}: ${again}` };
    const advisory = onHead.find((r) => r.kind === 'advisory');
    if (advisory) return { ok: false, why: `PR ${pr} has only advisory reviews (${advisory.reviewer}) on ${short(head)}; they do not count alone`, fix: `Ask an independent reviewer: ${again}` };
    const resent = cut && rows.some((r) => r.type === 'review' && r.seq < cut);
    return { ok: false, why: resent ? `PR ${pr} was sent back, so its earlier reviews no longer count` : `PR ${pr} has no independent review`, fix: `Ask for one: ${again}` };
  }
  let ciState = ci;
  if (!ciState || ciState.state === 'none') {
    // gh could not read the checks, or none are configured: the Delivery Manager's recorded result
    const row = [...rows].reverse().find((r) => r.type === 'ci' && r.seq > cut && G.shaMatch(r.head, head));
    ciState = row ? { state: row.result === 'pass' ? 'green' : 'red', names: row.result === 'pass' ? [] : [row.run || 'recorded run'], row: row.id } : null;
  }
  if (!ciState) return { ok: false, why: `no CI result for ${short(head)}${ci ? ' (the pull request reports no checks)' : ' (gh could not read the checks)'}`, fix: `Record the run: ${cmd('review.js', `ci ${pr} --head ${head} --result pass|fail --run <run id or URL>`)}` };
  if (ciState.state === 'pending') return { ok: false, why: `CI is still running on ${short(head)} (${ciState.names.slice(0, 3).join(', ')})`, fix: `Wait for it: \`gh pr checks ${pr}${R_} --watch\`, then ${cmd('merge-gate.js', `check ${pr}`)}` };
  if (ciState.state !== 'green') return { ok: false, why: `CI is red on ${short(head)} (${ciState.names.slice(0, 3).join(', ')})`, fix: `Send it back to its owner: ${sendBack('ci')}; after the fix, ask for review again` };
  return { ok: true, review: pass, ci: ciState };
}
const short = (s) => String(s || '').slice(0, 12);

// Where a pull request stands. From the rows alone the head is the latest requested one (a late review
// of an older head never makes it ready), and a passing review is only "passed": the gate is not
// known. With live gh facts (view): the head moved ("stale"), the build failing, or ready to merge.
function stateOf(allRows, live, { botsCount = false, repo } = {}) {
  const rows = ofRepo(allRows, repo);
  if (rows.some((r) => r.type === 'merged')) return 'merged';
  const cut = cutOf(rows);
  const last = [...rows].reverse().find((r) => ['request', 'review', 'sent-back'].includes(r.type));
  if (!last) return 'waiting';
  if (last.type === 'sent-back') return 'sent-back';
  const req = lastRequest(rows);
  const view = live && !live.unavailable && live.headRefOid ? live : null;
  if (view && req && !G.shaMatch(view.headRefOid, req.head)) return 'stale';
  const head = view ? view.headRefOid : req && req.head;
  if (!head) return 'waiting';
  const counts = counter(botsCount);
  const onHead = rows.filter((r) => r.type === 'review' && r.seq > cut && counts(r) && G.shaMatch(r.head, head));
  const pass = [...onHead].reverse().find((r) => r.result === 'pass');
  const changes = [...onHead].reverse().find((r) => r.result === 'changes');
  if (changes && (!pass || changes.seq > pass.seq)) return 'changes';
  if (!pass) return 'waiting';
  let ci = view ? ciOf(view.statusCheckRollup) : { state: 'none' };
  if (ci.state === 'none') {
    const row = [...rows].reverse().find((r) => r.type === 'ci' && r.seq > cut && G.shaMatch(r.head, head));
    ci = row ? { state: row.result === 'pass' ? 'green' : 'red' } : { state: 'none' };
  }
  if (ci.state === 'red') return 'failing';
  return view && ci.state === 'green' && String(view.mergeable || '').toUpperCase() === 'MERGEABLE' ? 'ready' : 'passed';
}

module.exports = { WRITER, writerOf, dirOf, norm, branchOwner, BRANCH, FULL_SHA, REL, PR, SHA, DEFAULT_SIZE, fileOf, read, append, publish, listPrs, refsOf, storiesOf, authorsOfBeads, isAuthor, isBot, instanceOf, changedLines, GENERATED, scopeWarnings, ciOf, evaluate, lastRequest, stateOf, cmd, short };
