// scripts/lib/claim-gate.js — whether a role session may take, release or close the beads a bd command names. Asked by
// the role gate (hooks/scripts/role-gate.js), which reads the command line; no bd write happens here.
//
// Refused:
//   pause  a start of anything while the owner's pause is in force, read as for a merge (lib/goal.js mergePause);
//   hold   a start of what lib/daily-plan.js claimReader holds, so the gate and the plan are one reading: a stopped area, a
//          red main, a story not ready or changed since, an assumption that is refuted or not yet observed. The waves,
//          budget and new-area findings are the plan's alone, and so is a child naming a criterion its story lacks.
//          What a stop lets go on (a repair, work in progress that changes hands) is said there too;
//   red    a claim or start by which the session itself takes work while a pull request of theirs is red (lib/red-prs.js), but for a repair, the beads
//          a red pull request names and what the session holds already. The Delivery Manager's own commands are not held;
//   live   any claim, release or close of a bead another instance has in progress, while that claim is live (liveClaim).
// Not refused: a claim that changes nothing (the holder's own, again); under live, the Delivery Manager, whose brief is to
// assign, release and close.
// What cannot be read goes ahead (fail open), as a close does: a claim can be taken back, and bd hanging must not stop a
// team. What was not checked goes into notes, which the role gate says and records. The pause is the exception, as for a
// merge: it is read from a file, and a pause that is written and cannot be verified still holds. So is the switch for new
// work (lib/goal.js newWork): while it is off, a claim of an item that cannot be shown to go on is refused.
const fs = require('fs');
const G = require('./gates.js');

const DM = 'delivery-lead';
const BUDGET_MS = 9000; // all reads of one command; the stub ends the gate later (lib/role-hook.js LIMIT_MS.claim)
const CALL_MS = 4000;
const instanceOf = (assignee) => String(assignee || '').split('/').pop();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s);

// What the Delivery Manager runs to lift a finding. run(script, args): the command as this caller prints it.
function claimFix(f, id, run) {
  if (f.rule === 'D2') return `set the story's surface: to an id in surface.json, then ${run('ready.js', `${id} --record`)}`;
  if (f.code === 'outside-wave' || f.code === 'wave-half-built') return `${run('wave.js', 'show')}, then finish the current wave or cut its rest on the owner's record (evidence.js cut)`;
  if (f.code === 'budget-short' || f.code === 'fix-over-budget' || f.code === 'new-area-near-limit') return `${run('plan.js', 'budget')}, then re-cut ${id} smaller or defer it`;
  if (f.code === 'new-area') return `${run('plan.js', 'select')} for compounding work; a new area needs the owner's reason (the Chief of Staff: goal.js ask area_add ${f.area || '<area>'})`;
  if (f.code === 'assumption-unobserved') return `bd show ${f.spike}, then dispatch it to the Reality Checker to probe the real host (assumptions.js probe); where the owner said to build now and release after the check, ${run('ready.js', `${id} --record --before-check <dec-...> --waits-for ${f.assumption} --check-on '<where>'`)}`;
  if (f.code === 'spike-unacked') return `${run('assumptions.js', `ack ${f.spike} --result <ev-id> --decision '<the decision taken>'`)} (its decision owner)`;
  if (f.code === 'assumption-refuted' || f.code === 'area-andon') return `${run('ready.js', `${id} --record`)}, once the Product Manager has changed the design and the register`;
  if (f.code === 'area-stopped') return `${run('andon.js', 'show')}, then fix the failure (a bug bead with fixes: ${f.stop.row}), prove it on the deployed version and close its A3 (${run('a3.js', 'close <a3> --fix <bead> --proof <pass row>')})`;
  if (f.code === 'ci-red') return `${run('andon.js', 'show')}, then fix main (a bead with a3: <the ci:main A3>, or a linked bug bead) until CI is green`;
  if (f.code === 'flaky-overdue') return `${run('a3.js', 'new --trigger flaky:<test>')}, then close it with the fix and the run that proves it`;
  if (f.code === 'child-scope') return `bd update ${id} --metadata '{"criterion": <n>}' with a criterion its story has, or make the new scope its own story`;
  if (f.code === 'reality-check-command') return run('reality-check.js', `refine ${id} --criterion ${(/\d+/.exec(f.detail) || ['<n>'])[0]} --step 1 --command '<the command>' --match '<what stdout shows>'`);
  if (f.code === 'reality-check-script') return run('reality-check.js', `plan ${id}`);
  return `${run('ready.js', `${id} --record --owner-record <dec-...>`)} once the change is agreed`;
}

// what a builder tells the Delivery Manager, in plain words rather than a check's code name (review m-3)
const PLAIN = {
  'wave-half-built': 'it would leave the current wave half-built', 'outside-wave': 'its wave has not started',
  'budget-short': 'it does not fit the budget left', 'fix-over-budget': 'the fix does not fit the budget left',
  'new-area': "a new area needs the owner's reason", 'new-area-near-limit': 'the budget is near its limit',
  'assumption-unobserved': (f) => `it waits on spike ${f.spike}, a check of the real host`,
  'spike-unacked': (f) => `spike ${f.spike} needs its decision owner's acknowledgement`,
  'assumption-refuted': (f) => `${f.assumption} was refuted, so its design changes first`,
  'area-andon': (f) => `its area is paused on refuted ${f.assumption}`,
  'area-stopped': (f) => `area ${f.stop.area} is stopped until the failed check's cause is fixed and proved`,
  'ci-red': 'the main build is red, so only fixes start', 'flaky-overdue': "a flaky test's root-cause note is late",
  'reality-check-script': 'its reality check has no planned script', 'reality-check-command': 'the steps of its reality check name no command to run',
};
const plainOf = (f) => (typeof PLAIN[f.code] === 'function' ? PLAIN[f.code](f) : PLAIN[f.code]);

// New work is off and the tracker did not say enough: the switch is read from a file, so the claim is refused unless the
// item still shows that it goes on (lib/daily-plan.js newWorkHold; a read that fails there admits nothing). -> refusal | null
function offUnread(id, bead, why, who, { store, verifyRecord, now, run }) {
  const Goal = require('./goal.js');
  const state = Goal.newWork(who.root, { verifyRecord });
  if (!state.off) return null;
  try {
    if (bead && !require('./daily-plan.js').newWorkHold(who.root, { bd: store, team: who.team, now: new Date(now).toISOString(), verifyRecord })(bead)) return null;
  } catch (err) { /* what cannot be read admits nothing */ }
  const next = who.roleId === DM
    ? (state.damaged ? `The goal sheet has to be put back first: ${run('look.js', '--answer')}` : `Claim it again once the tracker answers, or switch new work on: ${run('goal.js', 'show')}`)
    : 'Claim it again once the tracker answers; if it is still refused, take other work and message the Delivery Manager';
  return `claim of ${id} refused: ${clip(Goal.newWorkOffLine(state), 150)}, and whether ${id} may start was not read (${clip(why || 'the tracker did not answer in time', 60).replace(/[.\s]+$/, '')}).\n${next}.`;
}

// The manifest's staleness window; a configured 0 stays 0 (no claim is ever live).
const staleHoursOf = (team) => { const v = team && team.budget ? team.budget.staleness_hours : undefined; return v ?? 2; };

// The claim rule of the team rules: a claim is live while its holder moved within staleness_hours; also while the holder
// waits in watch.js or for a usage limit to reset, as the watchdog reads them. Where the holder's transcript is on this
// host, its session and its own start of the work say so, and a note somebody else wrote on the bead does not; bd names no
// author of a change, so with no transcript to read the bead's last update stands for the holder's. A time that lies ahead
// of now (another host's clock) says nothing.
// -> null (not in progress, nobody's, or dead) or { holder, minutes: since the last move }
const AHEAD_MS = 10 * 60e3; // clocks of two hosts this far apart are still one time
function liveClaim(bead, { root, team, now = Date.now(), sessions } = {}) {
  if (!bead || bead.status !== 'in_progress' || !bead.assignee) return null;
  const holder = instanceOf(bead.assignee);
  const window = staleHoursOf(team) * 3600e3;
  if (!window) return null;
  const past = (x) => { const at = typeof x === 'number' ? x : Date.parse(x); return at <= now + AHEAD_MS ? at : -Infinity; };
  const live = (at) => ({ holder, minutes: Math.max(0, Math.round((now - at) / 60e3)) });
  let s = null;
  try { s = (sessions || require('./watchdog.js').sessions(root, { team })).find((x) => x.instance === holder) || null; } catch (err) { s = null; }
  const seen = s && s.transcript && fs.existsSync(s.transcript);
  const moved = Math.max(past(seen ? bead.started_at : bead.updated_at), s ? past(s.lastActive) : -Infinity);
  if (now - moved < window) return live(moved);
  if (!s) return null;
  const resets = s.limit && s.lastActive <= Date.parse(s.limit.at) + 60e3 ? Date.parse(s.limit.resetsAt) : NaN;
  return s.waitUntil > now || resets > now ? live(Math.max(moved, past(bead.updated_at), 0)) : null;
}

// why GitHub was not read, for a note: null for want of time
const noAnswer = (why) => (/no time left|ETIMEDOUT/.test(why) ? null : `GitHub gave no answer (${why.replace(/[.\s]+$/, '')})`);

// a note of one's own may be the last move: written first, it holds the release up for the whole window
const ONE = 'Of a dead claim, write the note in the release itself: bd update <id> --append-notes "<why>" --status open.';
const ME = Symbol('the session itself');
// moves: [{ kind: 'claim' | 'release' | 'close', ids, to }] in the command's order; to: the assignee a claim names, ME for
// the session's own, null when it names none. who: lib/gate-context.js whoAmI. null, or the refusal: what holds it, then what to do
// instead (R-46). chained: the line runs more than the moves, so the way through may stand in it already, not yet run.
// notes: gets { id, unchecked: what was not checked, why: null for want of time } or { id, tell: a line for whoever claims it }.
function claimProblem(moves, who, { bd, verifyRecord, ghRuns, now = Date.now(), started = Date.now(), sessions, chained = false, notes = [], store: given, readReds } = {}) {
  const run = (script, args) => require('./reviews.js').cmd(script, args, who.root);
  const { norm } = require('./reviews.js');
  const LB = require('./look-back.js');
  const deadline = started + BUDGET_MS;
  const store = given || require('./bd.js').timedBd(bd || require('./bd.js').makeBd({ cwd: who.root, timeoutMs: CALL_MS }), deadline);
  const dm = who.roleId === DM;
  let paused;
  let plan = null;
  let past = {}; // what waits for a look back
  let reds = null; // the red pull requests, asked once
  let ciWhy; // why GitHub gave no answer, null for want of time
  if (moves.some((m) => m.kind === 'claim') || new Set(moves.flatMap((m) => m.ids)).size > 4) store.preload();
  for (const { kind, ids, to } of moves) {
    for (const id of ids) {
      const bead = require('./bd.js').namedBead(store, id, `whether another session has it${kind === 'claim' ? ', or something holds it' : ''}`, notes);
      const holder = bead && bead.status === 'in_progress' && bead.assignee ? instanceOf(bead.assignee) : null;
      const target = to === ME ? who.instance : to ? instanceOf(to) : null;
      if (kind === 'claim') {
        if (holder && (target === null || target === holder)) continue; // nothing changes hands
        if (paused === undefined) paused = require('./goal.js').mergePause(who.root, { verifyRecord });
        if (paused) return `claim of ${id} refused: ${paused}.\nStart nothing new until the owner resumes the work: ${run('goal.js', 'show')}.`;
      }
      if (!bead) {
        const off = kind === 'claim' && offUnread(id, null, (notes.find((n) => n.id === id) || {}).why, who, { store, verifyRecord, now, run });
        if (off) return off;
        continue;
      }
      const live = !dm && holder && holder !== who.instance ? liveClaim(bead, { root: who.root, team: who.team, now, sessions }) : null;
      if (live) return `${kind} of ${id} refused: ${live.holder} has it in progress and is live (last move ${live.minutes} min ago).\n${kind === 'claim' ? 'Take other work' : 'Leave it as it is'}, or message the Delivery Manager, who releases and reassigns claims.${kind === 'claim' ? '' : ` ${ONE}`}`;
      if (kind !== 'claim') continue;
      let held = [];
      let ask = null;
      try {
        if (!plan) {
          const AN = require('./andon.js');
          const team = who.team;
          const stories = store.list({ label: 'story', all: true });
          const gh = (...a) => {
            const left = deadline - Date.now();
            const r = ghRuns ? ghRuns(...a) : left > 500 ? AN.ghRuns(...a, { cwd: who.root, timeoutMs: Math.min(CALL_MS, left) }) : { unavailable: 'no time left' };
            if (r.unavailable) ciWhy = noAnswer(r.unavailable);
            return r;
          };
          // no budget reading: it decides nothing here, and it reads every transcript
          const ctx = require('./waves.js').contextFor(who.root, { bd: store, team, beads: stories, verifyRecord, budget: { set: false } });
          past = { ...LB.due(who.root, store.list({ all: true }), { verifyRecord }), fixOf: ctx.fixOf };
          const ci = AN.ciState(who.root, { team, gh });
          if (ciWhy && ci.source === 'recorded') ciWhy = undefined; // the Delivery Manager's record of the build stands in
          plan = require('./daily-plan.js').claimReader(who.root, { bd: store, team, now: new Date(now).toISOString(), stories, ctx, ci, verifyRecord });
        }
        let instances = [];
        try { instances = require('./manifest.js').expandInstances(who.team); } catch (err) { instances = []; }
        const taker = target || instanceOf(bead.assignee) || who.instance;
        held = plan.refuses(bead, { taker, role: taker === who.instance ? who.roleId : G.roleOfActor(taker, instances) });
        ask = held.length ? null : plan.unasked(bead);
      } catch (err) { if (!store.missed) store.fail(err); }
      if (store.missed) { // a hold read from half the record may be none
        const off = offUnread(id, bead, store.why, who, { store, verifyRecord, now, run });
        if (off) return off;
        notes.push({ id, unchecked: 'whether a stop, a red main, changed criteria or a missing answer holds it', why: store.why });
        continue;
      }
      if (ciWhy !== undefined && !held.length) notes.push({ id, unchecked: 'whether the main build is red', why: ciWhy });
      if (past.unread) notes.push({ id, unchecked: 'whether the last sprint was looked back at', why: past.unread });
      const wait = held.length ? [] : LB.late(past, bead, past.fixOf);
      if (wait.length) notes.push({ id, tell: `${dm ? '' : 'Go on, and send this to the Delivery Manager: '}${LB.holdText(wait, who.root)}` });
      if (ask) notes.push({ id, tell: `${id} has no story file and does not say why it is worth doing now. ${dm ? 'Supply it' : 'Go on, and send the Delivery Manager the command that supplies it'}: ${run('ready.js', ask.replace(/^ready\.js /, ''))}` });
      // whoever would have it, as for the holds above, in any spelling
      if (!held.length && !dm && norm(target || instanceOf(bead.assignee) || who.instance) === norm(who.instance)) {
        if (!reds) {
          const left = deadline - Date.now();
          // a GitHub that just gave no answer about the main build is not asked again
          try { reds = ciWhy !== undefined ? { prs: [], why: ciWhy } : left > 500 ? (readReds || require('./red-prs.js').read)(who.root, { team: who.team, roleDir: who.roleDir, beads: store.list({ all: true }), timeoutMs: Math.min(CALL_MS, left) }) : { prs: [], unavailable: 'no time left' }; } catch (err) { reds = { prs: [], unavailable: String(err.message).split('\n')[0] }; }
        }
        if (reds.unavailable) reds.why = noAnswer(reds.unavailable);
        if (reds.why !== undefined) notes.push({ id, unchecked: 'whether a pull request of yours is red', why: reds.why });
        const own = reds.prs.find((r) => r.owner === who.instance);
        if (own && !reds.prs.some((r) => r.beads.includes(id)) && !plan.goesOn(bead, who.instance)) return `claim of ${id} refused: your pull request ${own.pr} ${require('./red-prs.js').how(own, 1)}, and it comes before new work.\n${own.state === 'red' ? `Fix it first (\`gh pr checks ${own.pr}\` names the runs)` : 'Wait for its checks'}: green or closed, it holds nothing. If you cannot fix it, message the Delivery Manager, who can hand it to somebody else.`;
      }
      if (!held.length) continue;
      // changed criteria leave the check script behind too: name the change, not what follows from it
      const f = held.find((x) => !x.code.startsWith('reality-check-')) || held[0];
      // no record of the owner's can admit an item while the sheet cannot be read
      if (f.code === 'new-work-off' && f.damaged) return `claim of ${id} refused: ${clip(f.detail, 240)}.\n${dm ? `The goal sheet has to be put back first: ${run('look.js', '--answer')}` : 'Take other work and message the Delivery Manager: the goal sheet has to be put back first'}.`;
      if (f.code === 'new-work-off') return `claim of ${id} refused: ${f.detail}.\n${dm ? `Start nothing new: the owner can admit it in a record with --scope bead:${id}, or switch new work on: ${run('goal.js', 'show')}` : `Take other work and message the Delivery Manager: ${id} waits for the owner to name it (--scope bead:${id}) or switch new work on`}.`;
      if (f.code === 'answers-missing') return `claim of ${id} refused: ${f.detail}.\n${dm ? 'Run' : 'Take other work, and send the Delivery Manager the command that supplies it:'} ${run('ready.js', f.supply.replace(/^ready\.js /, ''))}, then ${run('ready.js', `${id} --record`)}.`;
      const plain = plainOf(f);
      return `claim of ${id} refused: ${clip(f.detail, 240)}.\n${dm ? `Run ${claimFix(f, id, run)}${chained ? '. Run it as a command of its own, then the claim' : ''}` : `Take other work and message the Delivery Manager: ${id} cannot start${plain ? `, ${plain}` : ' until it is made ready again'}`}.`;
    }
  }
  return null;
}

module.exports = { ME, BUDGET_MS, claimProblem, liveClaim, staleHoursOf, claimFix, plainOf };
