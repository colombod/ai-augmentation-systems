// scripts/lib/daily-plan.js — the Chief of Staff's day, computed from the record (R-01, R-02, R-06, R-45).
//
// In the Vault the Chief of Staff planned only at the end, relayed 44% of the owner's words verbatim,
// sent 65 messages to the Product Manager and 9 to the Delivery Manager, and never made the deciding
// unknown (the desktop app hands a local path, not a link) a blocker. Here the goal sheet, the day's
// ranked plan and the owner's briefing are assembled from records only: the owner queue and open owner
// questions, area stops, the assumption register and spike beads, plan.js select, pull request review
// records and reality-check beads. No agent judgement goes in; each item names the role it is routed to
// (the routing table below) and the one action, and carries the record id it came from.
//
// The plan is written to .delivery/plans/<date>.ndjson, append-only: a plan row per run (the latest of
// the day counts). noteSent below adds a sent row for a message that carries an item to a session, but nothing has
// called it since 0.44.0 (the hook that did was unregistered, and removed in 0.65.31), so `plan.js routed` lists every
// item as not sent. Yesterday's last plan row holds the story states the brief compares against. Nothing stops a role
// from writing the file by hand; rows are not chained (cooperative trust, like warnings).
const fs = require('fs');
const path = require('path');
const { withLock } = require('./lock.js');
const G = require('./gates.js');

const REL = path.join('.delivery', 'plans');
const SECTIONS = ['Owner steps due', 'Stops', 'Blocking unknowns', 'Next work', 'Pull requests waiting for review or merge', 'Reality checks pending'];
const COS = 'chief-of-staff';
const DM = 'delivery-lead';
const ROLE_WORD = { 'chief-of-staff': 'Chief of Staff', 'delivery-lead': 'Delivery Manager', 'product-manager': 'Product Manager', 'reality-checker': 'Reality Checker', 'spike-researcher': 'Spike Researcher', builder: 'builder', staffing: 'Staffing', 'progress-observer': 'Progress Observer', 'tech-writer': 'Technical Writer', 'host-manager': 'host manager' };

// ---- the routing table (R-06): one owning role per function ----
// fallback: the role that takes the function when the first is not on the team
const ROUTES = {
  owner_steps: [COS], owner_questions: [COS], decide_spike: [COS],
  stops: [DM], stall: [DM], probe: [DM], assign: [DM], review: [DM], merge: [DM], decide: [DM],
  design: ['product-manager'], decide_pm: ['product-manager'],
  spike: ['spike-researcher', DM], reality_check: ['reality-checker', DM],
};
// what is acceptance (the Delivery Manager's alone) and what is implementation (never the Product Manager's)
const ACCEPTANCE = new Set(['stops', 'review', 'merge', 'probe', 'decide']);
const IMPLEMENTATION = new Set(['assign', 'spike', 'reality_check']);

function instancesOf(team) {
  try { return require('./manifest.js').expandInstances(team).filter((i) => !i.role.retired); } catch (err) { return []; }
}
function routeOf(fn, team) {
  const inst = instancesOf(team);
  for (const role of ROUTES[fn] || [DM]) {
    const i = inst.find((x) => x.role.id === role);
    if (i) return { role, instance: i.instance };
  }
  const role = (ROUTES[fn] || [DM])[0];
  return { role, instance: role };
}

// ---- reading the record ----
const safe = (fn, dflt) => { try { const v = fn(); return v === undefined ? dflt : v; } catch (err) { return dflt; } };
const today = (now) => String(now || new Date().toISOString()).slice(0, 10);

function initiatives(root) {
  const dir = path.join(root, '.delivery', 'initiatives');
  return safe(() => fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory()).sort(), []);
}

// A read the views cannot do without: its failure is the command's, never an empty record (B2).
// hint: the command that shows the problem (bd where by default)
class ReadError extends Error { constructor(message, hint = 'bd where') { super(message); this.hint = hint; } }
function must(fn, what) {
  try { const v = fn(); return v === undefined || v === null ? [] : v; } catch (err) { throw new ReadError(`${what} could not be read (${String(err && err.message ? err.message : err).split('\n')[0]})`); }
}
// open owner questions; a broken or missing chain hides its questions, so it refuses the view (Copilot 741)
function ownerQuestions(root, pending) {
  const p = must(() => (pending || ((r) => require('./operator-records.js').pending(r, {})))(root), 'the operator records');
  const problems = p.problems || [];
  if (problems.length) {
    const first = problems[0];
    const text = typeof first === 'string' ? first : first.problem || first.error || first.message || JSON.stringify(first);
    throw new ReadError(`the operator records could not be read (${problems.length} problem${problems.length > 1 ? 's' : ''}: ${String(text).split('\n')[0]})`, 'operator.js problems');
  }
  return p.open_questions || [];
}

// The owner's new work switch (lib/goal.js newWork): off holds every item nobody has begun. -> (bead) => the finding, or
// null when new work is on or the item goes on. What goes on, since it is under way: an item the tracker says was started
// (also one released since), what hangs under a started story or fix, its review, deploy and check, the spike a started
// story waits for; and, urgent or asked for: a linked fix, a P0 bug, a security item, and one the owner names in a record
// newer than the switch (scope bead:<id>). all: the story beads; show(id): a bead; fixOf: lib/waves.js fixLink.
function newWorkHold(root, { bd, team, all, show, fixOf, regs, now, verifyRecord } = {}) {
  const Goal = require('./goal.js');
  let state = null;
  let stories = all || null;
  let fix = fixOf || null;
  let registers = regs || null;
  const list = () => stories || (stories = safe(() => bd.list({ label: 'story', all: true }), []) || []);
  const look = show || ((id) => list().find((b) => b.id === id) || safe(() => bd.show(id), null));
  const begun = (x) => Boolean(x && (x.started_at || x.status === 'in_progress' || G.stateOf(x)));
  const has = (x, label) => (x.labels || []).includes(label);
  const fixWork = (x) => require('./waves.js').FIX_LABELS.some((l) => has(x, l));
  const isFix = (x) => {
    if (!fix) fix = require('./waves.js').contextFor(root, { bd, team, beads: list(), now, verifyRecord, budget: { set: false } }).fixOf;
    return Boolean((safe(() => fix(x), null) || {}).ok);
  };
  const above = (b) => {
    const out = [];
    for (let x = b; x && x.parent && out.length < 6 && !out.some((y) => y.id === x.parent);) { x = look(x.parent); if (x) out.push(x); }
    return out;
  };
  // the check a held change waits for: an assumption a started story rests on in the register, or one a started item was
  // let start before (lib/before-check.js keeps it on the item, linked in the register or not)
  const waitedFor = (spike) => {
    if (!registers) registers = require('./assumptions.js').registers(root, { bd, verifyRecord });
    const A = require('./assumptions.js');
    const prefix = (team && team.prefix) || 'x';
    const BC = require('./before-check.js');
    let early = null;
    const startedEarly = () => early || (early = (safe(() => bd.list({ all: true }), null) || list()).filter((x) => begun(x) && BC.permitOf(x)));
    return initiatives(root).some((slug) => safe(() => registers.rowsFor(slug), []).some((a) => (a.spike === spike.id || A.spikeIdFor(prefix, slug, a.id) === spike.id)
      && (startedEarly().some((x) => G.initiativeOf(x) === slug && BC.permitOf(x).waits.includes(a.id)) || A.waiting(a, slug, list()).some((c) => list().some((s) => begun(s) && G.initiativeOf(s) === slug && String((s.metadata || {}).story) === c.story)))));
  };
  // a record of the owner's that names this item and was said after the switch admits it, and only it
  const named = (bead) => {
    const C = require('./gate-context.js');
    const OR = require('./operator-records.js');
    const since = Date.parse(state.said || state.since);
    const home = safe(() => require('./manifest.js').servingProject(require('./owner-stop.js').committedTeam(root)), null);
    const ids = [root, ...(home && path.resolve(home) !== path.resolve(root) ? [home] : [])]
      .flatMap((store) => safe(() => OR.listRecords(store), []).filter((r) => r.kind === 'decision' && ((r.scope || {}).beads || []).includes(bead.id)).map((r) => r.id));
    return [...new Set(ids)].some((id) => {
      const r = safe(() => C.ownerRecord(root, id, verifyRecord, { about: { items: [bead.id] } }), null);
      if (!r || !r.ok || r.goal || C.cannotAdd(id, r)) return false;
      return Date.parse(((r.inputs || [])[0] || {}).ts) > since;
    });
  };
  const goesOn = (bead) => {
    if (begun(bead) || has(bead, 'security') || (Number(bead.priority) === 0 && require('./compounding.js').isBug(bead))) return true;
    const up = above(bead);
    if (up.some((x) => (G.isStoryBead(x) || fixWork(x)) && begun(x))) return true;
    const checked = String((bead.metadata || {}).reality_check_for || bead.parent || '');
    if (has(bead, 'reality-check') && checked && begun(look(checked))) return true;
    if (isFix(bead) || up.some((x) => !G.isStoryBead(x) && isFix(x))) return true;
    if (has(bead, 'spike') && waitedFor(bead)) return true;
    return named(bead);
  };
  return (bead) => {
    if (!state) state = Goal.newWork(root, { verifyRecord });
    if (!state.off || !bead || goesOn(bead)) return null;
    return { level: 'block', code: 'new-work-off', damaged: Boolean(state.damaged), rule: 'R-42', detail: `${Goal.newWorkOffLine(state)}, and ${bead.id} has not started` };
  };
}

// What holds a bead from being started, for the plan, the Delivery Manager's pass (lib/role-watch.js) and the role gate
// (lib/claim-gate.js): one reading, so the gate never refuses a claim of what the plan offers. Two parts:
//   holds(bead, { taker, role })  the stop-the-line findings (a stopped area and a red main take only fixes), the assumption gate, the area pause on a refuted external assumption, each story read
//                            against its own initiative (Copilot 778), and the ready gate (criteria changed since ready, an
//                            unknown surface, no planned check script). The role gate refuses a claim on these.
//   admits(bead, taken)      whether it is offered: no hold, and no waves, budget or new-area finding (waves.js
//                            claimFindings: wave-half-built, area-unchecked, new-area-near-limit, new-area; rv-221), which
//                            only the plan keeps to. taken lists the beads already given out in the same pass: each counts
//                            as in progress and its share comes off the free budget, so one pass never hands out more than
//                            the budget lets start.
//   refuses(bead, { taker, role })  holds, less what only the plan keeps to: what the role gate and the passes ask.
// taker and role: the instance that takes it and its role, when known. Never held: NOT_BUILDING and shipped beads; a check
// of shipped work the Reality Checker takes; a design change the Product Manager takes, which is the repair of a refuted
// assumption. A stop holds starts only: work in progress goes on and may change hands, so does the taker's own blocked
// bead, and work under a story the taker has in progress.
// Recovery work stays offered (Copilot 459).
const NOT_BUILDING = ['spike', 'phase-review', 'drift', 'docs']; // the first three are no builder's (lib/role-watch.js); docs is the Technical Writer's
const PLAN_ONLY = new Set(['child-scope']);
function claimReader(root, { bd, team, now, stories, beadOf, ctx, ci, verifyRecord } = {}) {
  const W = require('./waves.js');
  const A = require('./assumptions.js');
  const AN = require('./andon.js');
  const B = require('./budget.js');
  const all = stories || bd.list({ label: 'story', all: true }) || [];
  const known = new Map(all.map((b) => [b.id, b]));
  const show = beadOf || ((id) => known.get(id) || safe(() => bd.show(id), null));
  const c = ctx || W.contextFor(root, { bd, team, beads: all, now, verifyRecord });
  let ciRead = ci;
  const ciState = () => ciRead || (ciRead = AN.ciState(root, { team })); // asked of GitHub only once something may be held
  const regs = A.registers(root, { bd, verifyRecord });
  const base = c.budget || { set: false };
  // the share a start holds: none for a story already built
  const shareOf = (b) => (base.set && !W.built(b) ? B.estimate(b, { t: base.table, team }).units * (1 + base.table.reserve) : 0);
  const waveBlocks = (b, taken) => {
    const ids = new Set(taken.map((x) => x.id));
    const seen = all.map((s) => (ids.has(s.id) ? { ...s, status: 'in_progress' } : s));
    const extra = taken.reduce((n, x) => n + shareOf(x), 0);
    const st = base.set && extra ? { ...base, inflightNeed: base.inflightNeed + extra, free: base.free - extra, nearLimit: base.free - extra < base.table.units.S * (1 + base.table.reserve) } : base;
    return W.claimFindings(b, { ...c, beads: seen, budget: st, fix: c.fixOf(b), reason: c.reasonOf(G.areaOf(b)) }).filter((x) => x.level === 'block');
  };
  const rows = (s) => regs.rowsFor(G.initiativeOf(s));
  // the story id the register names: the bead's, else its story file's
  const storyIdOf = (s) => String((s.metadata || {}).story || ((c.storyOf && c.storyOf(s)) || { meta: {} }).meta.id || '');
  // a child of a story answers to its story's assumptions, for the criterion it serves (or, naming none,
  // for all), and to its story's area pause with its own labels counted (a fix label goes on)
  // (Copilot 911; rv-221 round 3)
  const parentGates = (b, parent, started) => {
    return [...A.forStory(root, parent, { bd, team, verifyRecord, atClaim: true, regs, storyId: storyIdOf(parent), criterion: (b.metadata || {}).criterion }).findings,
      started ? null : A.areaAndon({ ...parent, labels: [...(parent.labels || []), ...(b.labels || [])] }, all, rows)].filter(Boolean);
  };
  // the beads above, nearest first: work under a stopped story is held at any depth, and work under a repair goes on with it
  const above = (b) => {
    const out = [];
    for (let x = b; x && x.parent && out.length < 6 && !out.some((y) => y.id === x.parent);) { x = show(x.parent); if (x) out.push(x); }
    return out.map((x, i) => G.childAsRead(x, out[i + 1]));
  };
  let open = null;
  const isRepair = (x) => !G.isStoryBead(x) && AN.passesStops(x, c.fixOf(x), open || (open = AN.openA3s(root)));
  const instanceOf = (x) => String((x && x.assignee) || '').split('/').pop();
  const blocking = (list) => list.filter((x) => x.level === 'block');
  const off = newWorkHold(root, { bd, team, all, show, fixOf: c.fixOf, regs, now, verifyRecord });
  // what its taker holds already, blocked, or what is under a story it has in progress
  const same = (b, taker) => require('./reviews.js').norm(instanceOf(b)) === require('./reviews.js').norm(taker);
  const ownWork = (b, up, taker) => Boolean(taker) && ((b.status === 'blocked' && same(b, taker))
    || (!G.isStoryBead(b) && up.some((x) => G.isStoryBead(x) && x.status === 'in_progress' && same(x, taker))));
  // whether it goes on though its taker has a red pull request (lib/claim-gate.js): that, and any repair with what is under it
  const goesOn = (asked, taker) => {
    const up = above(asked);
    const b = G.childAsRead(asked, asked.parent ? show(asked.parent) : null);
    return ownWork(b, up, taker) || AN.passesStops(b, c.fixOf(b), open || (open = AN.openA3s(root))) || (!G.isStoryBead(b) && up.some(isRepair));
  };
  const holds = (asked, { taker = null, role = null } = {}) => {
    if (G.stateOf(asked)) return [];
    // the owner's switch holds every kind of item; what follows is for the ones that build
    const switched = [off(asked)].filter(Boolean);
    if ((asked.labels || []).some((l) => NOT_BUILDING.includes(l))) return switched;
    const prover = role === 'reality-checker';
    if (prover && AN.checksShipped(asked, show)) return switched;
    const up = above(asked);
    const b = G.childAsRead(asked, asked.parent ? show(asked.parent) : null);
    const story = G.isStoryBead(b);
    if (role === 'product-manager' && !story && !W.FIX_LABELS.some((l) => (b.labels || []).includes(l))) return switched;
    const started = b.status === 'in_progress' || ownWork(b, up, taker);
    const parent = story ? up[0] || null : up.find((x) => G.isStoryBead(x)) || up[0] || null;
    const stopsOf = (x) => blocking(AN.claimFindings(x, { root, parent, fix: c.fixOf(x), stories: all, beadOf: show, team, now, ci: ciState(), prover }));
    const stops = started || (!story && up.some(isRepair)) ? [] : stopsOf(b);
    return [...switched, ...stops, ...blocking([
      ...(story ? A.forStory(root, b, { bd, team, verifyRecord, atClaim: true, regs, storyId: storyIdOf(b) }).findings : []),
      ...(story && !started ? [A.areaAndon(b, all, rows)].filter(Boolean) : []),
      ...(!story && parent && G.isStoryBead(parent) ? parentGates(b, parent, started) : []),
      // the ready gate (lib/gates.js readyFindings and claimDivergence), as waves.rank reads it (rv-221 round 2)
      ...(c.gateBlocks ? c.gateBlocks(b).filter((f) => !started || f.code !== 'answers-missing') : [])])];
  };
  const refuses = (b, o) => holds(b, o).filter((f) => !PLAN_ONLY.has(f.code));
  return { holds, refuses, goesOn, unasked: (b) => (c.unasked ? c.unasked(b) : null), admits: (b, taken = []) => Boolean(b) && !holds(b).length && !waveBlocks(b, taken).length };
}
const claimAdmission = (root, deps) => claimReader(root, deps).admits;

// Everything the sheet, the plan and the brief read. deps: bd (lib/bd.js store), team, now, gh (for
// pull requests), ci (the main build state), budget, verifyRecord. Throws a ReadError when bd, the owner
// queue, the operator records or the review records cannot be read, so no view stands on a guess.
function facts(root, { bd, team, now, gh, ci, budget, budgetOpts, verifyRecord, pending, places, live, env = process.env } = {}) {
  const W = require('./waves.js');
  const A = require('./assumptions.js');
  const AN = require('./andon.js');
  const C = require('./gate-context.js');
  const Q = require('./owner-queue.js');
  const stories = must(() => bd.list({ label: 'story', all: true }), 'bd');
  const known = new Map(stories.map((b) => [b.id, b]));
  const beadOf = (id) => known.get(id) || safe(() => bd.show(id), null);
  const spikes = must(() => bd.list({ label: 'spike', all: true }), 'bd');
  const checks = require('../reality-check.js').pending(must(() => bd.list({ label: 'reality-check' }), 'bd'));
  const fixBeads = ['bug', 'security'].flatMap((l) => must(() => bd.list({ label: l, all: true }), 'bd'));
  const ciState = ci || AN.ciState(root, { team });
  const andon = AN.summary(root, { beadOf, team, now, ci: ciState, fixBeads });
  const titles = new Map(require('./plan-docs.js').parseStories(path.join(root, '.delivery', 'stories')).map((s) => [s.id, s.title]));
  // what waits on the outside world: external-host assumptions not observed and acknowledged
  const regs = A.registers(root, { bd, verifyRecord });
  const unknowns = [];
  for (const slug of initiatives(root)) {
    for (const a of regs.rowsFor(slug).filter((x) => x.kind === 'external-host' && (x.status !== 'observed' || !x.acked) && A.waiting(x, slug, stories).length)) {
      const spike = a.spike || A.spikeIdFor((team && team.prefix) || 'x', slug, a.id);
      // assumption ids restart per initiative: the item is <initiative>/<id>, its spike an alias
      unknowns.push({ a, slug, spike, plain: A.waiting(a, slug, stories).map((c) => A.plainLine(titles.get(c.story) || 'A story not yet written up', a)) });
    }
  }
  const covered = new Set(unknowns.map((u) => u.spike));
  const openSpikes = spikes.filter((b) => b.status !== 'closed' && !covered.has(b.id));
  // the owner's switch: a spike or a probe nobody has begun is not asked for either
  const newWork = require('./goal.js').newWork(root, { verifyRecord });
  const switched = new Set();
  if (newWork.off) {
    const hold = newWorkHold(root, { bd, team, all: stories, show: beadOf, regs, now, verifyRecord });
    for (const id of new Set([...openSpikes.map((b) => b.id), ...unknowns.map((u) => u.spike)])) if (hold(beadOf(id) || { id, labels: ['spike'] })) switched.add(id);
  }
  // a step in a role's chat with the link to it as it is now; a test run that hands in no sessions reads none
  const queue = Q.withChats(root, must(() => Q.open(root), 'the owner queue'), { env, live: live === undefined && require('./service-directory.js').isTestRun(env) ? null : live });
  // a question is waiting on the owner while it is open (pending() drops answered and withdrawn ones)
  // and the work it is about is not finished: once every bead in its scope is closed, the question is
  // stale and the owner is not asked it again (dec-chief-of-staff-000221: 8 of 10 "decisions" were stale)
  const finished = (q) => {
    const ids = ((q && q.scope) || {}).beads || [];
    return ids.length > 0 && ids.every((id) => { const b = beadOf(id); return b && b.status === 'closed'; });
  };
  const questions = ownerQuestions(root, pending).filter((q) => !finished(q));
  const ctx = W.contextFor(root, { bd, team, beads: stories, now, verifyRecord, budget, budgetOpts });
  must(() => bd.ready && bd.ready(), 'bd');
  const { ranked, byId } = W.selectRanked(bd, stories, ctx);
  // claimAdmission: the stop-the-line findings and the assumption gate on top of select's own, so the plan offers no
  // story in a stopped area, nor hides recovery work (Copilot 459)
  const admits = claimAdmission(root, { bd, team, now, stories, beadOf, ctx, ci: ciState, verifyRecord });
  const admitted = (r) => {
    const b = byId.get(r.id) || known.get(r.id);
    return Boolean(b) && admits(b);
  };
  const next = ranked.filter((r) => W.offered(r, byId.get(r.id)) && admitted(r)).slice(0, 3);
  const prs = must(() => require('../team-status.js').reviewStatus(root, { team, gh }), 'the review records');
  // which pull requests offered for a merge are held until a check answers (lib/before-check.js)
  const held = safe(() => {
    const R = require('./reviews.js');
    const BC = require('./before-check.js');
    const offered = [...((prs || {})['ready to merge'] || []), ...((prs || {})['review passed'] || [])];
    const marked = BC.markHeld(root, offered.map((pr) => ({ pr, state: 'passed', beads: (R.lastRequest(R.read(root, pr).rows) || {}).beads || [] })), { bd, team, verifyRecord });
    return Object.fromEntries(marked.filter((p) => p.held).map((p) => [p.pr, p.held]));
  }, {});
  // checked on the customer's app: the done gate's own verdict on the evidence (B1)
  const checked = (b) => G.stateOf(b) === 'verified' && safe(() => {
    const recordOk = C.recordChecker(root, verifyRecord, b);
    const inp = C.gateInputs(root, b, { team });
    if (inp.evidenceProblem || G.scopeDrift(inp.story, b) || G.beadCriteriaDrift(inp.checkStory, b, inp.checkScript, inp.rows, recordOk)) return false;
    const d = G.doneCheck({ story: inp.checkStory, bead: b, rows: inp.rows, surface: inp.surface, noSurface: inp.noSurface, instances: inp.instances, recordOk, script: inp.checkScript });
    return d.ok && !d.cut;
  }, false);
  // stalls first (R-04, R-43): the watchdog's own reading of the record, with the open sessions as
  // `watchdog.js check` reads it (live), so the two say the same; it fails open, never refuses the view
  const watch = safe(() => require('./watchdog.js').read(root, { bd, now, team, live }), { stalls: [], unreadable: 'the watchdog could not run' });
  // what the watchdog recovered by itself, for the briefing to report (bqj): its restarts this week
  const restarts = safe(() => require('./watchdog.js').logRows(root).filter((r) => r && r.type === 'wake' && Array.isArray(r.keys) && r.keys.some(isRecovery)), []);
  const unreadableStalls = watch && (watch.unreadable || (watch.unreadableParts || []).join('; '));
  // the free session places per host (team-runtime-27): a list, or read here; never throws
  const hostPlaces = Array.isArray(places) ? places : safe(() => require('./host-capacity.js').teamPlaces(team), []);
  return { root, now, team, places: hostPlaces, stalls: (watch && watch.stalls) || [], stalls_paused: (watch && watch.paused) || null, stalls_unreadable: unreadableStalls || null, restarts, stories, fixes: fixBeads.filter((b) => !known.has(b.id)), titles, spikes: openSpikes, checks, andon, unknowns, queue, questions, map_failed: safe(() => require('./owner-map.js').failed(root), null), asks: asksRead(root, { bd, team, verifyRecord, now }), page: safe(() => require('./owner-map.js').pageRows(root, () => bd.list({ all: true }) || []), null), budget: ctx.budget, areas: W.areas(stories), next, known, prs, held, storyOf: ctx.storyOf, checked, newWork, switched };
}

// what the owner asked for and does not have (lib/owner-map.js)
function asksRead(root, { bd, team, verifyRecord, now }) {
  try { return require('./owner-map.js').asksNow(root, () => bd.list({ all: true }) || [], { team, verifyRecord, now }); } catch (err) { return { unread: true }; }
}

// ---- the plan for the day ----
const item = (section, kind, fn, ref, action, plain, team, match = [ref]) => ({ section, kind, fn, ref, key: `${kind}:${ref}`, ...routeOf(fn, team), action, plain, match });

// the role of an instance named by the watchdog (a builder's own session, or the Delivery Manager)
function roleOfInstance(team, instance) {
  const i = instancesOf(team).find((x) => x.instance === instance);
  return i ? i.role.id : DM;
}
// section 0: stalls due now, each routed to the session the watchdog wakes for it
const stallRef = (s) => s.bead || (['limit', 'waits'].includes(s.kind) ? `${s.kind}:${s.target}` : s.kind);
function stallItems(f) {
  return (f.stalls || []).filter((s) => !s.scheduled).map((s) => ({ section: 0, kind: 'stall', fn: 'stall', ref: stallRef(s), key: `stall:${stallRef(s)}`, role: roleOfInstance(f.team, s.target), instance: s.target, action: s.line, plain: s.plain, match: [stallRef(s)] }));
}
// A wake that recovered a stall, as against a routine handover (a message, a handoff, assigned work):
// the watchdog restarted a stopped session because work waited on it
const isRecovery = (k) => /^(?:manager|quiet|evidence|idle|p0|limit):/.test(String(k));
// "The plugin restarted ..." for the briefing: the recoveries since the last plan (a day when none),
// the Delivery Manager named, any other role counted
function restartLine(f, prev) {
  const from = prev && prev.at ? Date.parse(prev.at) : Date.parse(f.now || new Date().toISOString()) - DAY;
  const rows = (f.restarts || []).filter((r) => Date.parse(r.at) > from);
  if (!rows.length) return null;
  // the Delivery Manager by the team's own instances: an instance the team does not list is another member
  const dms = new Set(instancesOf(f.team).filter((i) => i.role.id === DM).map((i) => i.instance));
  const dm = rows.filter((r) => dms.has(r.instance));
  const others = new Set(rows.filter((r) => !dm.includes(r)).map((r) => r.instance)).size;
  const waited = dm.some((r) => r.keys.some((k) => /^manager:/.test(k))) ? ' when a merge or review waited on it' : ' when work waited on it';
  const parts = [];
  if (dm.length) parts.push(`the Delivery Manager ${dm.length === 1 ? 'once' : `${dm.length} times`}${waited}`);
  if (others) parts.push(plural(others, 'other team member'));
  return `The plugin restarted stopped sessions on its own: ${parts.join(', and ')}.`;
}
// when the team resumes after a usage limit: the earliest scheduled wake
function resumesAt(f) {
  const w = (f.stalls || []).filter((s) => s.kind === 'limit' && s.scheduled).map((s) => s.wakeAt).sort();
  return w.length ? w[0] : null;
}

function items(f) {
  const t = f.team;
  const out = [...stallItems(f)];
  const W = require('./waves.js');
  for (const s of f.queue) out.push(item(1, 'owner-step', 'owner_steps', s.id, `give the owner today's batch (owner-queue.js list): ${s.what}`, s.what, t));
  for (const q of f.questions) out.push(item(1, 'owner-question', 'owner_questions', q.id, q.put_at ? `wait for the owner's answer, do not ask again (it is offered in a box once their next message is answered): ${q.text}` : `put the question to the owner once, with options: ${q.text}`, q.text, t));
  const AN = require('./andon.js');
  for (const s of f.andon.stops) {
    const what = s.unreadable ? `a stop on ${s.row} could not be read: check it (bd show ${s.bead})` : `the ${s.areaName || s.area} area is stopped on ${s.row}: ${s.a3 ? `finish A3 ${s.a3.id}` : 'open the A3'} and route the linked fix (a3.js, andon.js show)`;
    out.push(item(2, 'stop', 'stops', s.row, what, AN.plainLines({ stops: [s], ci: {}, flaky: [], chains: [] })[0], t, [s.row, s.bead]));
  }
  if (f.andon.ci && f.andon.ci.red) out.push(item(2, 'stop', 'stops', 'ci:main', `main is red since ${String(f.andon.ci.since).slice(0, 16)}: fixes only, A3 on ci:main`, 'The main build is failing; only fixes go on.', t));
  for (const u of f.unknowns) {
    const a = u.a;
    const ref = `${u.slug}/${a.id}`;
    if (a.status === 'refuted') out.push(item(3, 'unknown', 'design', ref, `${a.id} of ${u.slug} was refuted: change the design (assumptions.js add, retire, relink --initiative ${u.slug}), then ask the Delivery Manager to materialise`, u.plain[0], t, [ref, u.spike]));
    else if (a.status === 'observed' && a.owner === 'owner') {
      // the owner decides: the Chief of Staff asks in the question box and records it; the Delivery
      // Manager, who can run assumptions.js ack, acknowledges citing that record (Copilot 800)
      out.push(item(3, 'owner-decision', 'decide_spike', ref, `ask the owner to decide on the result of ${a.id} of ${u.slug} in a question box (operator.js ask with --approves for the options that let the work go on), record the answer scoped to ${u.spike}, then send the record to the Delivery Manager`, u.plain[0], t, [ref, u.spike]));
      out.push(item(3, 'unknown', 'decide', ref, `once the Chief of Staff sends the owner's record: assumptions.js ack ${u.spike} --result ${a.evidence} --decision '<the owner's decision>' --record <dec-id>`, u.plain[0], t, [ref, u.spike]));
    } else if (a.status === 'observed') {
      const fn = a.owner === 'product-manager' ? 'decide_pm' : 'decide';
      out.push(item(3, 'unknown', fn, ref, `${a.id} of ${u.slug} was observed on ${u.spike}: its decision owner acknowledges the result (assumptions.js ack ${u.spike} --result ${a.evidence} --decision '<decision>')`, u.plain[0], t, [ref, u.spike]));
    } else if (!(f.switched || new Set()).has(u.spike)) out.push(item(3, 'unknown', 'probe', ref, `${a.id} of ${u.slug} is still assumed: dispatch the Reality Checker's probe in the real host on spike ${u.spike} before any story on it`, u.plain[0], t, [ref, u.spike]));
  }
  for (const b of f.spikes.filter((x) => !(f.switched || new Set()).has(x.id))) out.push(item(3, 'spike', 'spike', b.id, `run spike ${b.id}: ${b.title || ''}`.trim(), `${b.title || 'A technical question'}: being checked`, t));
  // why the plan offers no new work: the owner's switch
  if (f.newWork && f.newWork.off) out.push(item(4, 'new-work', 'assign', 'new-work', `start nothing new (${require('./goal.js').newWorkOffLine(f.newWork)}): only what is under way, urgent repairs and items the owner names`, 'New work is switched off: the team finishes what it has', t));
  for (const r of f.next) {
    const b = f.known.get(r.id) || {};
    const w = W.waveOf(b);
    out.push(item(4, 'story', 'assign', r.id, `assign ${r.id} to a builder${w ? ` (wave ${w} of ${G.areaOf(b)})` : ''}`, r.name || f.titles.get(String((b.metadata || {}).story || '')) || r.title || b.title || 'a story', t));
  }
  const prs = f.prs || {};
  for (const n of [...(prs['waiting for review'] || [])]) out.push(item(5, 'pr', 'review', `#${n}`, `dispatch an independent review of PR #${n} (review.js request)`, 'a change waiting for review', t));
  for (const n of [...(prs['ready to merge'] || []), ...(prs['review passed'] || [])]) out.push((f.held || {})[n]
    ? item(5, 'pr', 'probe', `#${n}`, `do not merge PR #${n}, it is held: ${f.held[n]}. Send that check to the role that runs it`, 'a reviewed change held until a check answers', t)
    : item(5, 'pr', 'merge', `#${n}`, `merge PR #${n} through the merge gate`, 'a reviewed change waiting to be merged', t));
  for (const n of prs['changes requested'] || []) out.push(item(5, 'pr', 'review', `#${n}`, `PR #${n} has changes requested: send the findings to its builder (review.js send-back)`, 'a change going back to its builder', t));
  for (const n of prs['build failing'] || []) out.push(item(5, 'pr', 'review', `#${n}`, `the build of PR #${n} is failing: route it to its builder`, 'a change whose build is failing', t));
  for (const n of prs['review record damaged'] || []) out.push(item(5, 'pr', 'review', `#${n}`, `the review record of PR #${n} is damaged: check it (review.js show ${n})`, 'a change whose review record needs a check', t));
  for (const b of f.checks) out.push(item(6, 'check', 'reality_check', b.id, `run the reality check ${b.id}`, b.title || 'a check on the customer\'s app', t));
  return out;
}

// the state of each story and fix on the record; fixes are tracked since the briefing first said what
// shipped (a plan row without them names no fix, so none counts as shipped against it)
function snapshot(stories, fixes = []) {
  return Object.fromEntries([...stories, ...fixes].map((b) => [b.id, G.viewState(b) || (b.status === 'closed' ? 'closed' : 'open')]));
}

// ---- the append-only record ----
const fileOf = (root, date) => path.join(root, REL, `${date}.ndjson`);
function rowsOf(root, date) {
  return safe(() => fs.readFileSync(fileOf(root, date), 'utf8').split('\n').filter(Boolean).map((l) => safe(() => JSON.parse(l), null)).filter(Boolean), []);
}
function append(root, date, row) {
  fs.mkdirSync(path.join(root, REL), { recursive: true });
  return withLock(path.join(root, REL, '.lock'), () => {
    const seq = rowsOf(root, date).length + 1;
    const r = { seq, ...row };
    fs.appendFileSync(fileOf(root, date), `${JSON.stringify(r)}\n`);
    return r;
  }, { strict: true });
}
const dates = (root) => safe(() => fs.readdirSync(path.join(root, REL)).filter((n) => /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(n)).map((n) => n.slice(0, 10)).sort(), []);
const lastPlan = (rows) => [...rows].reverse().find((r) => r.type === 'plan') || null;
function latest(root, date) { return lastPlan(rowsOf(root, date)); }
// the last plan of the latest earlier day
function previous(root, date) {
  for (const d of dates(root).filter((x) => x < date).reverse()) { const p = latest(root, d); if (p) return p; }
  return null;
}

function record(root, f, { by, now } = {}) {
  const at = now || new Date().toISOString();
  const page = f.page && pageNow(f.page, previous(root, today(at))).map((r) => ({ state: r.state, items: r.items }));
  return append(root, today(at), { type: 'plan', at, by: by || null, items: items(f), states: snapshot(f.stories, f.fixes), tracks: ['story', 'fix', 'record'], ...(page ? { page } : {}), ...asksKept(root, f, at) });
}

// ---- routing: which plan items a message carries, and to whom ----
// display names and the short names the register uses (DM, PM)
const NAMES = { ...Object.fromEntries(Object.entries(ROLE_WORD).map(([id, w]) => [w.toLowerCase(), id])), dm: DM, pm: 'product-manager', cos: COS, rc: 'reality-checker' };
// { instance, role } for a SendMessage `to` or a session id, from the manifest and the roster
// A session name <instance>@<team> (lib/session-name.js) is its instance when the team is this one; with
// another team's prefix it is no role here.
function recipient(root, team, to) {
  const SN = require('./session-name.js');
  const parsed = SN.parseSessionName(to);
  if (parsed.prefix !== null && !SN.samePrefix(parsed.prefix, team && team.prefix)) return { instance: SN.bareTarget(to) || null, role: null };
  const name = parsed.instance;
  const inst = instancesOf(team);
  const hit = inst.find((i) => i.instance === name) || inst.find((i) => name.toLowerCase() === i.instance.toLowerCase());
  if (hit) return { instance: hit.instance, role: hit.role.id };
  const roster = safe(() => require('./roster.js').readRoster(root).instances, {}) || {};
  const bySession = Object.entries(roster).find(([, e]) => e && e.session_id && e.session_id === name);
  if (bySession) { const i = inst.find((x) => x.instance === bySession[0]); if (i) return { instance: i.instance, role: i.role.id }; }
  const role = NAMES[name.toLowerCase()];
  if (role) { const i = inst.find((x) => x.role.id === role); return { instance: i ? i.instance : role, role }; }
  return { instance: name || null, role: null };
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// only a reference written as [ref] carries an item: a plain mention for context is no send (I2)
const carries = (message, it) => (it.match || [it.ref]).some((m) => m && new RegExp(`\\[\\s*${esc(m)}\\s*\\]`, 'i').test(String(message || '')));

function misrouteText(it, to) {
  const owner = ROLE_WORD[it.role] || it.role;
  const sent = ROLE_WORD[to.role] || to.instance || 'an unknown session';
  const what = ACCEPTANCE.has(it.fn) ? 'acceptance work' : IMPLEMENTATION.has(it.fn) ? 'implementation work' : 'this item';
  return `${it.key} is ${what}, routed to the ${owner}; it was sent to the ${sent}`;
}

// After the Chief of Staff's message: a sent row for each of today's items it carries, and a warning for
// each sent to a role other than its owner. { sent: [...], misroutes: [...] }
function noteSent(root, { team, to, message, now, by } = {}) {
  const at = now || new Date().toISOString();
  const plan = latest(root, today(at));
  if (!plan) return { sent: [], misroutes: [], noPlan: true };
  const r = recipient(root, team, to);
  const sent = [];
  const misroutes = [];
  for (const it of plan.items.filter((x) => x.role !== COS && carries(message, x))) {
    // a stall names its session: another instance of the same role is not it (review on aaea37c)
    const wrong = r.role !== it.role || (it.kind === 'stall' && r.instance !== it.instance);
    sent.push(append(root, today(at), { type: 'sent', at, by: by || null, plan: plan.seq, key: it.key, to: r.instance, role: r.role, ...(wrong ? { misroute: true } : {}) }));
    if (wrong) {
      const detail = misrouteText(it, r);
      misroutes.push({ item: it, to: r, detail });
      safe(() => require('./warnings.js').record(root, { kind: 'misroute', rule: 'R-06', bead: /^[a-z0-9]/i.test(it.ref) && !/^(?:A-|ci:|#)/.test(it.ref) ? it.ref : undefined, detail, raisedBy: by, instance: by, now: at }));
    }
  }
  return { sent, misroutes };
}

// Today's items the Chief of Staff has not yet sent to their owning role (its own items excepted).
function unrouted(root, { now } = {}) {
  const d = today(now);
  const rows = rowsOf(root, d);
  const plan = lastPlan(rows);
  if (!plan) return { plan: null, open: [], misroutes: [] };
  const sent = rows.filter((r) => r.type === 'sent' && r.seq > plan.seq);
  const ok = (it) => sent.some((s) => s.key === it.key && s.role === it.role && (it.kind !== 'stall' || s.to === it.instance));
  const routed = plan.items.filter((x) => x.role !== COS);
  return { plan, open: routed.filter((x) => !ok(x)), misroutes: sent.filter((s) => s.misroute), total: routed.length };
}

// ---- the owner's briefing (R-45): outcome first, plain words, no ids, at most briefing_lines ----
const RANK = { open: 0, closed: 0, merged: 1, deployed: 2, verified: 3, cut: -1 };
const DAY = 86400e3;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// the owner asked for progress and read the briefing as "issues and blocked work" (dec-chief-of-staff-000221):
// it leads with what shipped since the last plan, one plain line per change marked from the record
// (merged, live, checked on the customer's app), and only then the open problems
const SHIPPED_LINES = 4;
const WORD = { 1: 'merged', 2: 'live', 3: 'checked on the customer\'s app' };
const plainTitle = (t) => String(t || '').replace(/^(?:\s*\[[^\]]*\]\s*)+/, '').replace(/^Build [\w-]+:\s*/, '').trim();
const named = (b) => require('./compounding.js').answersOf(b).name; // the plain name the Product Manager wrote
function shipped(f, prev) {
  const before = (prev && prev.states) || {};
  // a plan row from before fixes were tracked names none, so no fix counts as shipped against it
  const fixesTracked = !prev || (prev.tracks || []).includes('fix');
  // a row from before the records counted called an item with its label off open: that is not news now
  const labelled = Boolean(prev) && !(prev.tracks || []).includes('record');
  // (a merge or deploy recorded after that row is news all the same)
  const newSince = (b) => ['merged_at', 'deployed_at'].some((k) => Date.parse((b.metadata || {})[k]) > Date.parse(prev.at));
  const known = (b) => labelled && !G.stateOf(b) && b.id in before && !newSince(b);
  const out = [];
  for (const b of f.stories) {
    if (known(b)) continue;
    const now = RANK[G.viewState(b) || 'open'];
    const was = RANK[before[b.id] || 'open'] || 0;
    // checked only by the done gate's own verdict on the evidence (B1); otherwise it is at most live
    const reached = now === 3 && !f.checked(b) ? Math.min(now, 2) : now;
    if (now >= 1 && was < reached) out.push({ id: b.id, title: named(b) || f.titles.get(String((b.metadata || {}).story || '')) || plainTitle(b.title), now, was, reached });
  }
  for (const b of f.fixes || []) {
    if (known(b) || (!fixesTracked && !(b.id in before))) continue;
    const now = RANK[G.viewState(b) || 'open'];
    const was = RANK[before[b.id] || 'open'] || 0;
    if (now >= 1 && was < now) out.push({ id: b.id, title: named(b) || plainTitle(b.title), now, was, reached: now });
  }
  return out.sort((a, b) => b.reached - a.reached);
}

// What a plan row holds of the asks: { asks: Map(id -> { state, words, items }), odd }. odd: it holds something that is not
// what this writes, so that what changed since cannot be told.
function asksIn(plan) {
  const kept = plan && plan.asks;
  if (kept === undefined || kept === null) return { asks: new Map(), odd: false, none: true };
  const all = typeof kept === 'object' && !Array.isArray(kept) ? Object.entries(kept) : [];
  const good = all.filter(([, x]) => x && typeof x.state === 'string' && typeof x.words === 'string' && Array.isArray(x.items) && x.items.length && x.items.every((i) => typeof i === 'string'));
  return { asks: new Map(good), odd: typeof kept !== 'object' || Array.isArray(kept) || good.length < all.length };
}

// The asks against an earlier plan row: dropped (settled by the Product Manager as no ask), up (moved off the part, and their whole row works or was taken back by the owner) and gone (off the page without
// that: those the page still knows of, and those only the plan row does).
function asksSince(a, before) {
  const { LEFT } = require('./owner-map.js');
  const off = [...before].filter(([id, x]) => x.state !== 'works' && x.state !== LEFT && !a.rows.some((r) => r.id === id || r.was === id || r.words === x.words) && !a.removed.some((r) => r.id === id)).map(([id, x]) => ({ id, ...x, dropped: a.settled.includes(id), leaves: a.leaves(x.items, x.src) }));
  return { dropped: off.filter((x) => x.dropped), up: off.filter((x) => !x.dropped && x.leaves), gone: [...a.removed.map((r) => ({ ...r, words: (before.get(r.id) || r).words })), ...off.filter((x) => !x.dropped && !x.leaves)] };
}

// What today's row keeps of them. One gone without proof is carried on, and so is the whole list while it cannot be read or
// the page is gone, so that the next briefing still says it.
const GONE = 'gone from the page';
const source = (r) => (r.src && r.src.length ? { src: r.src } : {});
function asksKept(root, f, at) {
  const before = asksIn(latest(root, today(at)) || previous(root, today(at))).asks;
  const kept = (list) => (list.length ? { asks: Object.fromEntries(list) } : {});
  try {
    if (!f.asks || f.asks.unread || !f.asks.page) return kept([...before]);
    const { gone } = asksSince(f.asks, before);
    return kept([...f.asks.rows.filter((r) => r.id).map((r) => [r.id, { state: r.state, words: r.words, items: r.items, ...source(r) }]), ...gone.map((r) => [r.id, { state: GONE, words: r.words, items: r.items, ...source(r) }])]);
  } catch (err) { return kept([...before]); }
}

// What was asked and does not work yet, on one line: how many, the oldest three with their age, what is gone from the page
// without proof, and what changed since the last plan. Said for as long as there is any, also when nothing changed.
const OLDEST = 3;
function asksLine(f, prev) {
  const { ASKS } = require('./owner-map.js');
  try { return asksText(f, asksIn(prev), ASKS); } catch (err) { return `${ASKS}: the list could not be read.`; }
}
function asksText(f, { asks: before, odd, none }, ASKS) {
  const { LEFT } = require('./owner-map.js');
  const a = f.asks;
  const untold = odd ? ' What changed since the last briefing cannot be told: its record is damaged.' : '';
  if (!a || a.unread) return a ? `${ASKS}: the list could not be read.` : null;
  if (!a.page) {
    const n = [...before.values()].filter((x) => x.state !== 'works' && x.state !== LEFT).length;
    return n ? `${ASKS}: the page that says it is gone; it held ${n} at the last briefing.${untold}` : odd ? `${ASKS}: the page that says it is gone.${untold}` : null;
  }
  const open = a.rows.filter((r) => !r.works && !r.dropped);
  const { up, gone, dropped } = asksSince(a, before);
  const words = (r) => r.words.replace(/[*_`]/g, '').replace(/[.\s]+$/, '');
  const few = (list) => `${list.slice(0, OLDEST).join('; ')}${list.length > OLDEST ? `; and ${list.length - OLDEST} more` : ''}`;
  const how = (r) => r.state.replace(/; /g, ', ');
  const age = (r) => { const n = Math.round((Date.parse(today(f.now)) - Date.parse(r.day)) / DAY); return `${n > 0 ? `asked ${plural(n, 'day')} ago` : 'asked today'}${r.written ? ', as written' : ''}`; };
  const oldest = [...open].sort((x, y) => String(x.day || '9').localeCompare(String(y.day || '9'))).slice(0, OLDEST);
  const old = (r) => before.get(r.id) || before.get(r.was);
  const changed = a.rows.filter((r) => old(r) && old(r).state !== r.state).map((r) => `${words(r)} (${r.works ? 'works now' : `now ${how(r)}`})`);
  // a row moved up since then, with its proof, is said once here
  const moves = [...up.map((x) => `${words(x)} (${x.leaves === 'works' ? 'works now' : `now ${LEFT}`})`), ...changed, ...dropped.map((x) => `${words(x)} (taken off the list by the Product Manager)`)];
  if (!a.rows.length && !gone.length && !moves.length && !odd) return null;
  const parts = [`${ASKS}: ${open.length + gone.length || 'nothing'}.`];
  if (oldest.length) parts.push(`${open.length > oldest.length ? 'The oldest: ' : ''}${oldest.map((r) => `${words(r)} (${[r.day ? age(r) : '', r.state === 'not known' ? 'where it stands is not known' : how(r)].filter(Boolean).join(', ')})`).join('; ')}.`);
  if (gone.length) parts.push(`Gone from the page with no proof: ${few(gone.map(words))}.`);
  if (moves.length) parts.push(`Changed: ${few(moves)}.`);
  else if (!none && !odd && open.length) parts.push('None of them changed since the last briefing.');
  return parts.join(' ') + untold;
}

// ---- what is new on the page of what the product does (lib/owner-map.js), in the page's words ----
const RUNS = ['live', 'tests only', 'checked'];
const BUILT = ['merged', ...RUNS];
const NAMED = 2;
// a row of `page` in one of these states holding one of these items
const stood = (page, states, ids) => page.some((r) => states.includes(r.state) && ids.some((id) => id in r.items));

// The page's rows as a plan row keeps them. Half installed is not new: a row that was never told as running, and
// still has an item that is only merged, counts as merged whatever its State says. Without a last plan that holds
// the page there is nothing to tell it against, so the states are kept as the page has them.
function pageNow(rows, prev) {
  const before = prev && prev.page;
  return rows.map((r) => {
    const half = before && RUNS.includes(r.state) && Object.values(r.items).includes('merged') && !stood(before, RUNS, Object.keys(r.items));
    return half ? { ...r, state: 'merged' } : r;
  });
}

// -> [{ text, items }], at most two: what runs or waits to be installed, then what has to be checked again.
// items: those of the rows the line names, which get no line of their own.
function pageLines(f, prev) {
  if (!f.page || !prev || !prev.page) return [];
  const before = prev.page;
  const rows = pageNow(f.page, prev).filter((r) => r.state !== 'planned');
  // a row the last plan knew nothing of is news only when its day is not older than that plan
  const recent = (r) => before.some((b) => Object.keys(r.items).some((id) => id in b.items)) || Boolean(r.since && r.since >= today(prev.at));
  const news = (states, notIn) => rows.filter((r) => states.includes(r.state) && !stood(before, notIn, Object.keys(r.items)) && recent(r));
  const wasChecked = (id) => before.some((b) => b.items[id] === 'checked');
  const again = rows.filter((r) => Object.entries(r.items).some(([id, st]) => st !== 'checked' && st !== 'cut' && wasChecked(id)));
  const say = (parts) => {
    const used = parts.filter(([, list]) => list.length);
    if (!used.length) return [];
    const names = (list) => `${list.slice(0, NAMED).map((r) => r.feature.replace(/\.$/, '')).join(', ')}${list.length > NAMED ? ` and ${list.length - NAMED} more` : ''}`;
    return [{ text: used.map(([label, list]) => `${label}: ${names(list)}.`).join(' '), items: used.flatMap(([, list]) => list.slice(0, NAMED).flatMap((r) => Object.keys(r.items))) }];
  };
  return [...say([['New in your product', news(RUNS, RUNS)], ['Built, waits to be installed', news(['merged'], BUILT)]]), ...say([['To be checked again', again]])];
}

function brief(f, { prev, limit = 12 } = {}) {
  const lines = [];
  const AN = require('./andon.js');
  // what shipped first, by the story and fix states on the record against the last plan
  const changes = shipped(f, prev);
  const merged = changes.filter((c) => c.now >= 1 && c.was < 1).length;
  const live = changes.filter((c) => c.now >= 2 && c.was < 2).length;
  const done = changes.filter((c) => c.reached === 3 && c.was < 3).length;
  // a plan more than a day before today is named by its date (M1)
  const gap = prev ? Date.parse(today(f.now)) - Date.parse(today(prev.at)) : 0;
  const since = !prev ? 'So far' : gap <= DAY ? 'Since yesterday' : `Since ${today(prev.at)}`;
  lines.push(merged || live || done
    ? `${since}: ${plural(merged, 'change')} merged, ${live} live, ${done} checked on the customer's app.`
    : `${since}: nothing new merged, live or checked on the customer's app.`);
  // then what was asked and does not work yet; with room for one or two lines its count goes on the first
  const asked = asksLine(f, prev);
  if (asked && limit <= 2) lines[0] += ` ${asked.split('. ')[0].replace(/\.$/, '')}.`;
  // then the open problems: the resume time and stalls lead them (R-43)
  const problems = asked && limit > 2 ? [asked] : [];
  const r = resumesAt(f);
  if (r) problems.push(`The team resumes at ${require('./watchdog.js').clock(Date.parse(r))}, when the usage limit resets (restart scheduled).`);
  problems.push(...[...new Set(stallItems(f).map((x) => x.plain))].slice(0, r ? 1 : 2));
  // a stall the plugin recovered by itself is still reported; a record it could not read is never healthy
  const restarted = restartLine(f, prev);
  if (restarted) problems.push(restarted);
  if (f.stalls_unreadable) problems.push('The plugin could not read part of the team\'s record, so a stall there is not known yet.');
  if (f.map_failed) problems.push(`The page of what your product does could not be brought up to date${f.map_failed.asOf ? `; it is true as of ${f.map_failed.asOf}` : ''}.`);
  problems.push(...AN.plainLines(f.andon).slice(0, 2));
  // the plan's blocking unknowns in the owner's words: assumptions and open technical spikes (Copilot 509)
  for (const p of items(f).filter((x) => x.section === 3).map((x) => x.plain).slice(0, 2)) problems.push(`${p}.`);
  // one line per host on its free session places (team-runtime-27), before what waits on the owner so
  // the limit never drops it
  problems.push(...require('./host-capacity.js').briefLines(f.places));
  const waits = [];
  if (f.queue.length) waits.push(`${plural(f.queue.length, 'step')} only you can take, in one list`);
  // a step held for a yes is named, with how long it has been open
  const served = f.served || { held: [], unread: [] };
  const held = [...f.queue.filter((x) => x.refusal), ...served.held];
  for (const s of held.slice(0, 2)) waits.push(`your yes for: ${s.product ? `${s.product}: ` : ''}${s.what}${s.chat ? `, in ${s.chat}` : ''} (open ${require('./owner-queue.js').age(s.at, f.now)})`);
  // the rest is a count, with each chat they wait in once
  const rest = held.slice(2);
  const inChats = [...new Set(rest.map((s) => s.chat || s.where).filter(Boolean))];
  if (rest.length) waits.push(`${rest.length} more held for your yes${inChats.length ? `, in ${inChats.join(' and ')}` : ''}`);
  if (f.questions.length) waits.push(`${plural(f.questions.length, 'decision')} for you`);
  // a served product's queue that cannot be read is said on the same line, so no limit on lines drops it
  const unread = served.unread.length ? `; whether ${served.unread.join(', ')} holds a step for you could not be read` : '';
  problems.push(waits.length ? `Waiting on you: ${waits.join('; ')}${unread}.` : `Nothing is waiting on you${unread ? ` here${unread}` : ''}.`);
  // it never costs the line on what waits on the owner: on a full day it stands on the first line
  if (asked && problems[0] === asked && problems.length > limit - 2) lines[0] += ` ${problems.shift()}`;
  const waitsAt = problems.length;
  const next = items(f).filter((x) => x.section === 4).map((x) => x.plain);
  if (next.length) problems.push(`Today the team works on: ${next.slice(0, 2).join('; ')}${next.length > 2 ? `, and ${next.length - 2} more` : ''}.`);
  const prs = ['waiting for review', 'ready to merge', 'review passed'].reduce((n, k) => n + ((f.prs || {})[k] || []).length, 0);
  if (prs) problems.push(`${plural(prs, 'change')} waiting for review or merge.`);
  if (f.checks.length) problems.push(`${plural(f.checks.length, 'check')} on the customer's app planned.`);
  // one line per change, up to four, but never so many that the line on what waits on the owner falls
  // past the limit: on a busy day the rest of what shipped is a count ("And N more changes"), and with
  // room for one line only the count line above stands for them all
  // The page's lines come first of these, and what they name gets no line of its own.
  const room = Math.max(0, limit - 2 - waitsAt);
  const onPage = pageLines(f, prev).slice(0, room);
  lines.push(...onPage.map((l) => l.text));
  const saidThere = new Set(onPage.flatMap((l) => l.items));
  const unsaid = changes.filter((c) => !saidThere.has(c.id));
  const budget = room - onPage.length;
  const shown = unsaid.length <= Math.min(SHIPPED_LINES, budget) ? unsaid.length : Math.max(0, Math.min(SHIPPED_LINES, budget - 1));
  for (const c of unsaid.slice(0, shown)) lines.push(`${c.title}: ${WORD[c.reached]}.`);
  if (shown && unsaid.length > shown) lines.push(`And ${plural(unsaid.length - shown, 'more change')}.`);
  lines.push(...problems);
  const end = 'Ask for details on any item';
  // one line: the most important one, ending with the offer
  if (limit <= 1) return [`${lines[0]} ${end}`];
  return [...lines.slice(0, limit - 1), end];
}

// ---- the goal sheet (R-01): one page from the records, each line with the ids it comes from ----
function firstSentence(file, heading) {
  const text = safe(() => fs.readFileSync(file, 'utf8'), '');
  const m = new RegExp(`^##\\s+${esc(heading)}\\s*$([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, 'mi').exec(text);
  if (!m) return null;
  const body = m[1].replace(/<!--[\s\S]*?-->/g, ' ').split('\n').map((l) => l.trim()).filter((l) => l && !/^[|>#-]/.test(l)).join(' ');
  const s = (/^.*?[.!?](?=\s|$)/.exec(body) || [body])[0].trim();
  return s && !/^<.*>$/.test(s) ? s : null;
}

function sheet(f, { verifyRecord } = {}) {
  const Goal = require('./goal.js');
  const S = require('./surface.js');
  const W = require('./waves.js');
  const AN = require('./andon.js');
  const root = f.root;
  const out = [];
  const line = (section, text, sources) => out.push({ section, text, sources: sources.filter(Boolean) });
  for (const slug of initiatives(root)) {
    const dir = path.join(root, '.delivery', 'initiatives', slug);
    const fromBrief = firstSentence(path.join(dir, 'brief.md'), 'What changes if we solve it');
    const outcome = fromBrief || firstSentence(path.join(dir, 'prd.md'), 'Summary');
    if (outcome) line('Outcome', outcome, [`${slug}/${fromBrief ? 'brief.md' : 'prd.md'}`]);
    const sf = S.loadSurface(root, slug);
    const used = new Set(f.stories.filter((b) => G.initiativeOf(b) === slug || !G.initiativeOf(b)).map((b) => (b.metadata || {}).surface).filter(Boolean));
    for (const s of sf.surfaces.filter((x) => !used.size || used.has(x.id))) line('Customer surface', `${s.app} in ${s.mode}, on ${s.host}`, [sf.doc && sf.doc.owner_record, `surface ${s.id}`]);
  }
  const scope = Goal.resolve(root, 'scope', { verifyRecord, warn: false });
  if (scope.value && scope.value.length) line('Outcome', `In scope, on the owner's word: ${scope.value.join(', ')}`, [...new Set(Goal.read(root).history.filter((h) => h.field === 'scope_log').map((h) => h.record))]);
  if (!out.some((x) => x.section === 'Outcome')) line('Outcome', 'Not written yet: the brief has no outcome.', []);
  // done: every criterion of every story passes on the customer's app
  const crit = f.stories.filter((b) => G.stateOf(b) !== 'cut').map((b) => ({ b, n: ((f.storyOf(b) || {}).criteria || []).length }));
  const n = crit.reduce((m, x) => m + x.n, 0);
  const verified = f.stories.filter(f.checked);
  line('Done means', crit.length ? `each of ${plural(n, 'criterion', 'criteria')} across ${plural(crit.length, 'story', 'stories')} passes on the customer's app; ${verified.length} ${verified.length === 1 ? 'story is' : 'stories are'} checked so far` : 'no stories yet, so nothing defines done', crit.map((x) => x.b.id));
  const units = Goal.resolve(root, 'budget.weekly_units', { verifyRecord, warn: false });
  line('Budget', units.value !== null ? `${units.value} units a week, set by the owner${f.budget && f.budget.set ? `; ${require('./budget.js').units(f.budget.remaining)} left` : ''}` : 'not set by the owner, so budget checks only warn', [units.value !== null ? units.from : null]);
  const env = Goal.resolve(root, 'budget.usage_envelope', { verifyRecord, warn: false });
  if (env.value !== null) line('Budget', `at most ${env.value}% of the weekly allowance, set by the owner`, [env.from]);
  // waves counted by the same evidence-backed rule as "checked" above (Copilot 810)
  for (const x of f.areas.values()) {
    const w = W.waveLine(x, { checked: f.checked });
    const cur = W.currentWave(x, { checked: f.checked });
    if (w) line('Current wave', w, cur ? x.waves.get(cur).map((b) => b.id) : []);
  }
  for (const u of f.unknowns) for (const p of u.plain) line('Blocking unknowns', p, [u.a.id, u.spike]);
  for (const b of f.spikes) line('Blocking unknowns', `${b.title || 'A technical question'}: being checked`, [b.id]);
  for (const s of f.andon.stops) line('Blocking unknowns', AN.plainLines({ stops: [s], ci: {}, flaky: [], chains: [] })[0], [s.row, s.a3 && s.a3.id]);
  if (!out.some((x) => x.section === 'Blocking unknowns')) line('Blocking unknowns', 'none on the record', []);
  for (const s of f.queue) line('Waiting on the owner', `${s.what} (${s.chat || s.where})`, [s.id]);
  for (const q of f.questions) line('Waiting on the owner', q.text, [q.id]);
  if (!out.some((x) => x.section === 'Waiting on the owner')) line('Waiting on the owner', 'nothing', []);
  return out;
}

module.exports = { newWorkHold, claimReader, claimAdmission, ownerQuestions, restartLine, isRecovery, resumesAt, stallItems, ReadError, REL, SECTIONS, ROUTES, ACCEPTANCE, IMPLEMENTATION, ROLE_WORD, routeOf, facts, items, record, latest, previous, rowsOf, recipient, carries, noteSent, unrouted, brief, sheet, today };
