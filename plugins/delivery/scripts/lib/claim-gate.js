// scripts/lib/claim-gate.js — whether a role session may take, release or close the beads a bd command names. Asked by
// the role gate (hooks/scripts/role-gate.js), which reads the command line; no bd write happens here.
//
// Refused:
//   pause  a start of anything while the owner's pause is in force, read as for a merge (lib/goal.js mergePause);
//   hold   a start of what lib/daily-plan.js claimReader holds, so the gate and the plan are one reading: a stopped area, a
//          red main, a story not ready or changed since, an assumption that is refuted or not yet observed. The waves,
//          budget and new-area findings are the plan's alone, and so is a child naming a criterion its story lacks;
//   live   any claim, release or close of a bead another instance has in progress, while that claim is live (liveClaim).
// Not refused: a claim that changes nothing (the holder's own, again); work on a bead already merged or beyond; under a hold,
// NOT_BUILDING beads, whose work a stop waits on, and a check of shipped work the Reality Checker takes; under live, the
// Delivery Manager, whose brief is to assign, release and close.
// What cannot be read goes ahead (fail open), as a close does: a claim can be taken back, and bd hanging must not stop a
// team. The pause is the exception, as for a merge: it is read from a file, and a pause that is written and cannot be
// verified still holds.
const G = require('./gates.js');

const DM = 'delivery-lead';
const BUDGET_MS = 9000; // all reads of one command; the stub ends the gate later (lib/role-hook.js LIMIT_MS.claim)
const CALL_MS = 4000;
// beads that build nothing (lib/role-watch.js keeps the first three from builders; docs is the Technical Writer's)
const NOT_BUILDING = ['spike', 'phase-review', 'drift', 'docs'];
const PLAN_ONLY = new Set(['child-scope']);
const instanceOf = (assignee) => String(assignee || '').split('/').pop();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s);

// What the Delivery Manager runs to lift a finding. run(script, args): the command as this caller prints it.
function claimFix(f, id, run) {
  if (f.rule === 'D2') return `set the story's surface: to an id in surface.json, then ${run('ready.js', `${id} --record`)}`;
  if (f.code === 'outside-wave' || f.code === 'wave-half-built') return `${run('wave.js', 'show')}, then finish the current wave or cut its rest on the owner's record (evidence.js cut)`;
  if (f.code === 'budget-short' || f.code === 'fix-over-budget' || f.code === 'new-area-near-limit') return `${run('plan.js', 'budget')}, then re-cut ${id} smaller or defer it`;
  if (f.code === 'new-area') return `${run('plan.js', 'select')} for compounding work; a new area needs the owner's reason (the Chief of Staff: goal.js ask area_add ${f.area || '<area>'})`;
  if (f.code === 'assumption-unobserved') return `bd show ${f.spike}, then dispatch it to the Reality Checker to probe the real host (assumptions.js probe)`;
  if (f.code === 'spike-unacked') return `${run('assumptions.js', `ack ${f.spike} --result <ev-id> --decision '<the decision taken>'`)} (its decision owner)`;
  if (f.code === 'assumption-refuted' || f.code === 'area-andon') return `${run('ready.js', `${id} --record`)}, once the Product Manager has changed the design and the register`;
  if (f.code === 'area-stopped') return `${run('andon.js', 'show')}, then fix the failure (a bug bead with fixes: ${f.stop.row}), prove it on the deployed version and close its A3 (${run('a3.js', 'close <a3> --fix <bead> --proof <pass row>')})`;
  if (f.code === 'ci-red') return `${run('andon.js', 'show')}, then fix main (a bead with a3: <the ci:main A3>, or a linked bug bead) until CI is green`;
  if (f.code === 'flaky-overdue') return `${run('a3.js', 'new --trigger flaky:<test>')}, then close it with the fix and the run that proves it`;
  if (f.code === 'child-scope') return `bd update ${id} --metadata '{"criterion": <n>}' with a criterion its story has, or make the new scope its own story`;
  if (f.code === 'reality-check-script' || f.code === 'reality-check-command') return run('reality-check.js', `plan ${id}`);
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
  'reality-check-script': 'its reality check has no planned script', 'reality-check-command': 'its reality check has no planned script',
};
const plainOf = (f) => (typeof PLAIN[f.code] === 'function' ? PLAIN[f.code](f) : PLAIN[f.code]);

// The manifest's staleness window; a configured 0 stays 0 (no claim is ever live).
const staleHoursOf = (team) => { const v = team && team.budget ? team.budget.staleness_hours : undefined; return v ?? 2; };

// The claim rule of the team rules and of team-status.js: a claim is live while its bead, or its holder's session, moved
// within staleness_hours; also while the holder waits in watch.js or for a usage limit to reset, as the watchdog reads
// them. -> null (not in progress, nobody's, or dead) or { holder, minutes: since the last move }
function liveClaim(bead, { root, team, now = Date.now(), sessions } = {}) {
  if (!bead || bead.status !== 'in_progress' || !bead.assignee) return null;
  const holder = instanceOf(bead.assignee);
  const window = staleHoursOf(team) * 3600e3;
  if (!window) return null;
  const moved = Date.parse(bead.updated_at);
  const live = (at) => ({ holder, minutes: Math.max(0, Math.round((now - at) / 60e3)) });
  if (now - moved < window) return live(moved); // no transcript is read for it
  let s = null;
  try { s = (sessions || require('./watchdog.js').sessions(root, { team })).find((x) => x.instance === holder) || null; } catch (err) { s = null; }
  if (!s) return null;
  if (now - s.lastActive < window) return live(s.lastActive);
  const resets = s.limit && s.lastActive <= Date.parse(s.limit.at) + 60e3 ? Date.parse(s.limit.resetsAt) : NaN;
  return s.waitUntil > now || resets > now ? live(Math.max(s.lastActive, moved || 0)) : null;
}

// bd held to a deadline. A read that failed or ran out of time sets missed: what follows from it is no ground to refuse.
function reader(bd, deadline) {
  const seen = new Map();
  const r = { missed: false };
  const call = (fn) => {
    const left = deadline - Date.now();
    if (left < 100) { r.missed = true; throw new Error('the claim check ran out of time'); }
    if (typeof bd.setTimeout === 'function') bd.setTimeout(Math.min(CALL_MS, left));
    try { return fn(); } catch (err) { r.missed = true; throw err; }
  };
  r.show = (id) => {
    if (!seen.has(id)) seen.set(id, call(() => { const x = require('./bd.js').lookupBead(bd, id); if (x.error) throw new Error(x.error); return x.bead || null; }));
    return seen.get(id);
  };
  r.list = (o) => call(() => bd.list(o));
  return r;
}

// moves: [{ kind: 'claim' | 'release' | 'close', ids, to }] in the command's order; to: the assignee a claim names, ME for
// the session's own, null when it names none. who: lib/gate-context.js whoAmI. null, or the refusal: what holds it, then what to do
// instead (R-46).
const ME = Symbol('the session itself');
function claimProblem(moves, who, { bd, verifyRecord, ghRuns, now = Date.now(), started = Date.now(), sessions } = {}) {
  const run = (script, args) => require('./reviews.js').cmd(script, args, who.root);
  const deadline = started + BUDGET_MS;
  const store = reader(bd || require('./bd.js').makeBd({ cwd: who.root, timeoutMs: CALL_MS }), deadline);
  const dm = who.roleId === DM;
  let paused;
  let plan = null;
  for (const { kind, ids, to } of moves) {
    if (kind !== 'claim' && dm) continue;
    for (const id of ids) {
      let bead = null;
      try { bead = store.show(id); } catch (err) { bead = null; }
      const holder = bead && bead.status === 'in_progress' && bead.assignee ? instanceOf(bead.assignee) : null;
      const target = to === ME ? who.instance : to ? instanceOf(to) : null;
      if (kind === 'claim') {
        if (holder && (target === null || target === holder)) continue; // nothing changes hands
        if (paused === undefined) paused = require('./goal.js').mergePause(who.root, { verifyRecord });
        if (paused) return `claim of ${id} refused: ${paused}.\nStart nothing new until the owner resumes the work: ${run('goal.js', 'show')}.`;
      }
      if (!bead) continue;
      const live = !dm && holder && holder !== who.instance ? liveClaim(bead, { root: who.root, team: who.team, now, sessions }) : null;
      if (live) return `${kind} of ${id} refused: ${live.holder} has it in progress and is live (last move ${live.minutes} min ago).\n${kind === 'claim' ? 'Take other work' : 'Leave it as it is'}, or message the Delivery Manager, who releases and reassigns claims.`;
      if (kind !== 'claim' || store.missed || G.stateOf(bead) || (bead.labels || []).some((l) => NOT_BUILDING.includes(l))) continue;
      let held = [];
      try {
        if (!plan) {
          const AN = require('./andon.js');
          const team = who.team;
          const stories = store.list({ label: 'story', all: true });
          const gh = ghRuns || ((repo, branch) => { const left = deadline - Date.now(); return left > 500 ? AN.ghRuns(repo, branch, { cwd: who.root, timeoutMs: Math.min(CALL_MS, left) }) : { unavailable: 'no time left' }; });
          // no budget reading: it decides nothing here, and it reads every transcript
          const ctx = require('./waves.js').contextFor(who.root, { bd: store, team, beads: stories, verifyRecord, budget: { set: false } });
          plan = require('./daily-plan.js').claimReader(who.root, { bd: store, team, now: new Date(now).toISOString(), stories, ctx, ci: AN.ciState(who.root, { team, gh }), verifyRecord });
        }
        let instances = [];
        try { instances = require('./manifest.js').expandInstances(who.team); } catch (err) { instances = []; }
        held = plan.holds(bead, { prover: target !== null && G.roleOfActor(target, instances) === 'reality-checker' }).filter((f) => !PLAN_ONLY.has(f.code));
      } catch (err) { store.missed = true; }
      if (store.missed || !held.length) continue; // a hold read from half the record may be none
      // changed criteria leave the check script behind too: name the change, not what follows from it
      const f = held.find((x) => !x.code.startsWith('reality-check-')) || held[0];
      const plain = plainOf(f);
      return `claim of ${id} refused: ${clip(f.detail, 240)}.\n${dm ? `Run ${claimFix(f, id, run)}` : `Take other work and message the Delivery Manager: ${id} cannot start${plain ? `, ${plain}` : ' until it is made ready again'}`}.`;
    }
  }
  return null;
}

module.exports = { ME, NOT_BUILDING, BUDGET_MS, claimProblem, liveClaim, staleHoursOf, claimFix, plainOf };
