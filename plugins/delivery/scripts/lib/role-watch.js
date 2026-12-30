// scripts/lib/role-watch.js — the Delivery Manager's pass over the role instances holding work.
//
// A builder once spent its whole daily wake budget on beads that sat waiting for a review, so the
// review that came back for it went unread for over an hour, while merges queued on a quiet manager.
// The watchdog wakes sessions one at a time; nothing read the team as a whole and said who is stuck
// and what the Delivery Manager does about it (dec-chief-of-staff-000264, 000266). A pass does, in
// this order:
//   1. what waits on the Delivery Manager itself comes first: a handoff or message for it, a pull
//      request it has to get reviewed, merge or send back, a shipped bead it has to deploy or check.
//      A builder whose pull request sits in review is not stuck: that wait is the manager's own.
//   2. each instance with a bead in progress: is its session up, did its beads change within
//      stall_hours, and the count of today's wakes that found nothing to do.
//   3. one action for each instance that fails a check, and the team's: every free live builder is
//      given a ready builder item of its own that the claim check admits; when none is free, every
//      builder is stuck and top-priority work is ready, a builder is added through Staffing's roster
//      command (000265).
// Data it cannot read is said so, never shown as healthy. `record` keeps the pass in the watchdog's
// directory (passes.ndjson) and writes the action and its reason as a note on the held bead, once
// per change of action, so a stall the owner's briefing shows always has the note beside it.
const fs = require('fs');
const path = require('path');
const W = require('./watchdog.js');

const FILE = 'passes.ndjson';
// a session active this recently is running a turn (the watchdog's assigned-work rule uses the same gap)
const RUNNING_MIN = W.ASSIGNED_IDLE_MIN;
// wakes that found nothing to do: three in a day is a pattern, long before the 48-wake cap is spent
const WASTED_MAX = 3;
const DAY = 24 * 3600e3;
// the pull request states that wait on the Delivery Manager, not on the builder (lib/reviews.js stateOf)
const PR_DM = { waiting: 'get it reviewed (review.js request), then record the result', stale: 'ask for a review of its new head', changes: 'send it back to its owner (review.js send-back --reason changes)', failing: 'send it back to its owner (review.js send-back --reason ci)', passed: 'run the merge check and merge it (merge-gate.js check)', ready: 'merge it (merge-gate.js check, then gh pr merge)', damaged: 'restore its review record before anything merges' };

const ms = (x) => { const t = Date.parse(x); return Number.isNaN(t) ? -Infinity : t; };
const typeOf = (b) => b.type || b.issue_type || null;
const instanceOf = (assignee) => { const a = String(assignee || ''); return a.includes('/') ? a.split('/').pop() : a; };
// the bead a wake key names: assigned:<bead>, quiet:<bead>:<at>, evidence:<bead>:<at>
const beadOfKey = (k) => { const m = /^(assigned|quiet|evidence):([^:]+)/.exec(String(k || '')); return m ? m[2] : null; };

// facts: { now, dm, staffing, builders, beads, ready, sessions (lib/watchdog sessions()), wakes (wake rows),
// prs: [{ pr, state, beads, sentBackAt, note }], handoffs, messages, stallHours, alive, cap (budget.builders_cap), chief,
// live (`claude agents --json` rows, null when unreadable, undefined to judge by the roster alone), prefix
// (the team's, for its session names), claimable (bead) => boolean: the claim check (daily-plan claimAdmission),
// mayTake (bead) => boolean: whether another builder may take it over, as the role gate answers the reassignment,
// goesOn (bead, taker) => boolean: whether it may take this bead though it has a red pull request }
// the items a builder takes: stories and fixes; never another role's (a reality check, a phase review, a
// drift item, a spike) nor an epic
const BUILDER_LABELS = ['story', 'bug', 'security'];
const OTHER_LANES = ['reality-check', 'phase-review', 'drift', 'spike'];
function pass({ now, dm = 'delivery-lead', staffing = 'staffing', chief = 'chief-of-staff', cap, builders = [], beads = [], ready = [], sessions = [], wakes = [], prs = [], handoffs = [], messages = [], stallHours = 2, alive = () => false, caps = W.capsOf, live, prefix = null, claimable = () => true, mayTake = () => true, claimProblem = null, openSteps = [], pause = null, passes = () => false, prLimit = 2, retired = {}, roster = null, unread = [], uncheckable = () => false, pm = null, reds = [], goesOn = () => false } = {}) {
  const t = ms(now || new Date().toISOString());
  const byId = new Map(beads.filter(Boolean).map((b) => [b.id, b]));
  const G = require('./gates.js');
  // work written as blocked, or named by an open owner step, is neither offered nor counted as a builder's next
  const stepped = new Set(openSteps.map((x) => x && x.bead).filter(Boolean));
  const blocked = (b) => stepped.has(b.id) || Boolean(require('./idle.js').blockerOf(byId.get(b.id) || b));
  const shipped = (b) => ['merged', 'deployed'].includes(G.viewState(b));
  const openPrOf = (id) => prs.find((p) => p.state !== 'merged' && (p.beads || []).includes(id)) || null;

  // ---- 1. the Delivery Manager's own waiting work ----
  const own = [];
  // no reality check can be planned of an item without criteria, so what is asked for is the criteria
  // a group with open items under it is asked for no deploy and no check
  const groupLine = (id) => (G.openUnder(byId.get(id), [...byId.values()]).length ? 'it is a group with open items under it, so it is not checked itself: record the merge or deploy on the item that shipped' : null);
  const asks = (id, check) => groupLine(id) || (uncheckable(byId.get(id)) ? `it has no criteria, so no reality check can be planned: ask ${pm || 'the owner'} to write them ("Done when:" in its description)` : check);
  const known = new Set(sessions.map((s) => s.instance));
  for (const h of handoffs.filter((r) => r && (r.to === dm || !known.has(r.to)))) own.push({ kind: 'handoff', ref: h.bead, line: `${h.bead}: ${h.step === 'deploy' ? `PR ${h.pr || '?'} is merged; ${groupLine(h.bead) || 'deploy it and record it'}` : `deployed; ${asks(h.bead, 'dispatch its reality check')}`}` });
  for (const m of messages.filter((x) => x && (x.to === dm || retired[x.to] === dm) && x.entries && x.entries.length)) own.push({ kind: 'message', ref: m.to, line: `${m.entries.length} message${m.entries.length > 1 ? 's' : ''} waiting for ${m.to === dm ? 'you' : `${m.to}, which is retired: you answer for it`}; read and act on them` });
  for (const r of reds.filter((x) => !x.owner)) own.push({ kind: 'red', ref: `PR ${r.pr}`, line: `PR ${r.pr} (branch "${r.branch}") ${require('./red-prs.js').how(r)} and no role that could mend it has it: hand it to a role, close it or settle why the check fails` });
  for (const p of prs.filter((x) => PR_DM[x.state])) own.push({ kind: 'pr', ref: `PR ${p.pr}`, line: `PR ${p.pr} (${(p.beads || []).join(', ') || 'no bead'}) is ${p.state}${p.held ? ` and held, not to be merged: ${p.held}. Send that check to the role that runs it` : `: ${PR_DM[p.state]}`}` });
  for (const b of beads.filter((x) => x && x.status === 'in_progress' && shipped(x) && !blocked(x)).filter((x) => !own.some((o) => o.ref === x.id))) own.push({ kind: 'evidence', ref: b.id, line: `${b.id} is ${G.viewState(b)}: ${G.viewState(b) === 'merged' ? groupLine(b.id) || 'deploy it and record it' : asks(b.id, 'dispatch its reality check or record its evidence')}` });

  // ---- 2. every role instance holding in-progress work ----
  const holding = new Map();
  for (const b of beads.filter((x) => x && x.status === 'in_progress' && x.assignee && typeOf(x) !== 'epic')) {
    const i = instanceOf(b.assignee);
    if (!i || i === dm) continue;
    if (!holding.has(i)) holding.set(i, []);
    holding.get(i).push(b);
  }
  const instances = [];
  for (const [instance, held] of [...holding.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const s = sessions.find((x) => x.instance === instance) || null;
    const mine = wakes.filter((r) => r && r.type === 'wake' && r.instance === instance).sort((a, b) => ms(a.at) - ms(b.at));
    const last = mine[mine.length - 1];
    const lastActive = s && Number.isFinite(s.lastActive) ? s.lastActive : -Infinity;
    const limit = s && s.limit && lastActive <= ms(s.limit.at) + 60e3 ? s.limit : null;
    // what it did last could not be read: it is neither called idle nor restarted (459t.29)
    const dark = Boolean(s && s.unread) && !(t - lastActive <= RUNNING_MIN * 60e3);
    const running = Boolean(s) && !limit && ((last && alive(last.pid, last.at)) || t - lastActive <= RUNNING_MIN * 60e3);
    // held work that waits on the Delivery Manager (a review, a merge, a deploy or a check) is not the holder's to move
    // blocked work is nobody's to move: it is never restarted or reassigned (the watchdog reports it)
    const active = held.filter((b) => !blocked(b));
    const onDm = active.filter((b) => shipped(b) || (openPrOf(b.id) && !['changes', 'sent-back'].includes(openPrOf(b.id).state)));
    const movable = active.filter((b) => !onDm.includes(b));
    // what the role gate would let another builder have: the pass names no reassignment that is then refused
    const giving = (list) => list.filter((b) => { try { return mayTake(b); } catch (err) { return true; } }).map((b) => b.id);
    const lastMove = Math.max(...(active.length ? active : held).map((b) => Math.max(ms(b.updated_at), ms(b.created_at))));
    // at work: waiting for something, or active in the last minutes (a turn that runs is activity now, lib/watchdog.js). Its item says nothing until its next
    // step is recorded, and work given to another meanwhile would be done twice
    const moving = Boolean(s && !limit && (s.waitUntil > t || t - lastActive <= RUNNING_MIN * 60e3)) || t - lastMove <= stallHours * 3600e3;
    // it works on, and an item of its own says nothing: said (lib/watchdog.js), and no action is taken
    const unmoved = !s || !moving || s.waits || limit || dark || t - lastActive > stallHours * 3600e3 ? [] : movable.map((b) => ({ id: b.id, min: (t - Math.max(ms(b.updated_at), ms(b.created_at))) / 60000 })).filter((x) => x.min > W.UNMOVED_TIMES * stallHours * 60);
    // a wake that named beads none of which was updated after it found nothing to do; message, handoff
    // and usage-limit wakes carry their own work and never count
    const today = mine.filter((r) => t - ms(r.at) < DAY);
    const wasted = today.filter((r) => {
      const named = (r.keys || []).map(beadOfKey).filter(Boolean);
      return named.length > 0 && named.every((id) => { const b = byId.get(id); return !b || ms(b.updated_at) < ms(r.at); });
    }).length;
    // a send-back the holder has not acted on since: a review result waiting for it
    const sentBack = prs.filter((p) => p.state === 'sent-back' && (p.beads || []).some((id) => held.some((b) => b.id === id)) && ms(p.sentBackAt) > Math.max(lastMove, lastActive));
    // held work quiet past stall_hours that only the manager can move: the watchdog raises it as a quiet
    // stall, so the pass names it too, and the note beside it says the wait is the manager's
    const quietOnDm = onDm.filter((b) => t - Math.max(ms(b.updated_at), ms(b.created_at)) > stallHours * 3600e3);
    const blockedOnly = !active.length && !sentBack.length && !limit;
    const fails = [];
    if (!s && !blockedOnly) fails.push(instance in retired ? 'retired in team.json, so it runs no session' : 'not on this host\'s roster');
    if (limit) fails.push(`stopped on the usage limit${limit.resetsAt ? `, resumes ${W.clock(ms(limit.resetsAt))}` : ', reset time unknown'}`);
    if (sentBack.length) fails.push(`a review result waits for it (PR ${sentBack.map((p) => p.pr).join(', ')} sent back)`);
    if (wasted >= WASTED_MAX && !blockedOnly && !(s && (s.busy || s.waits))) fails.push(`${wasted} wakes today found nothing to do (cap ${caps(instance).messages})`);
    if (movable.length && !moving && !limit && !dark) fails.push(`nothing moved for ${W.span((t - lastMove) / 60000)} (limit ${stallHours} h)`);
    // only when nothing else fails: any other failure already notes every held bead
    const quietOnly = !fails.length && quietOnDm.length > 0;
    if (quietOnly) fails.push(`${quietOnDm.map((b) => b.id).join(', ')} wait on ${dm} past ${stallHours} h`);
    instances.push({ instance, dark: dark ? s.unread : null, open: Boolean(s && s.open), waits: s && s.waits ? W.span((t - lastActive) / 60000) : null, retired: instance in retired, blockedOnly, beads: (active.length ? active : held).map((b) => b.id), onDm: onDm.map((b) => b.id), quietOnDm: quietOnDm.map((b) => b.id), quietOnly, movable: movable.map((b) => b.id), give: giving(movable), giveAll: giving(active.length ? active : held), running, moving, unmoved, wasted, wakesToday: today.length, limit, sentBack, fails });
  }

  // ---- 3. one action for each failing instance, and the team's ----
  const top = (ids) => ids.map((id) => byId.get(id)).filter(Boolean).some((b) => Number(b.priority) === 0);
  // busy: holding work in progress that is its own to move (not shipped, under review or blocked), or assigned a
  // ready item it has not claimed yet (rv-203: an assigned, unclaimed builder read as free got the next item every pass)
  // and that no stop holds back
  const { held: stopHeld } = W.stopHolds(pause, beads, passes);
  const busy = new Set(instances.filter((x) => x.movable.length || x.sentBack.length).map((x) => x.instance));
  const readyIds = new Set(ready.filter(Boolean).map((b) => b.id));
  for (const b of beads.filter((x) => x && x.assignee && x.status === 'open' && typeOf(x) !== 'epic' && readyIds.has(x.id) && !shipped(x) && !blocked(x) && !stopHeld(x))) busy.add(instanceOf(b.assignee));
  // live: a session of it is open on this host (lib/one-session.js liveOf, by its role directory or its
  // team's session name), not only a roster entry; an unreadable session list makes no builder free
  const OS = require('./one-session.js');
  const liveUnknown = live === null;
  const isLive = (i) => {
    const s = sessions.find((x) => x.instance === i);
    if (!s) return false;
    if (live === undefined) return true;
    if (live === null) return false;
    return OS.liveOf(i, { roleDir: s.roleDir, live, prefix }).length > 0;
  };
  // a free builder is a live one holding nothing and not stopped on the usage limit: work assigned to a
  // builder with no session would only wait for it
  // one with a red pull request comes after the others, and only for what may start before that is green (lib/red-prs.js)
  const idle = builders.filter((i) => !busy.has(i) && isLive(i) && !W.atPrLimit(prs, i, prLimit) && !(sessions.find((s) => s.instance === i) || {}).limit);
  const isRed = (i) => reds.some((r) => r.owner === i);
  const free = [...idle.filter((i) => !isRed(i)), ...idle.filter(isRed)];
  const mayHave = (b, i) => !require('./red-prs.js').stopsStart(b, i, reds, goesOn);
  // each reassign target is taken from the free builders before the next action and before the team's
  // pairs, so no builder is told two items in one pass (rv-203)
  for (const x of instances.filter((y) => y.fails.length)) {
    const give = (x.retired ? x.giveAll : x.give).map((id) => byId.get(id));
    x.action = actionOf(x, { free: free.filter((i) => (give.length ? give.every((b) => mayHave(b, i)) : !isRed(i))), top, dm });
    if (x.action && x.action.to && free.includes(x.action.to)) free.splice(free.indexOf(x.action.to), 1);
  }
  // the claim check, asked once per item: an item it cannot read is reported by name and not offered,
  // never a thrown pass (rv-221)
  const claimErrors = [];
  const admits = (b, taken = []) => {
    try { return Boolean(claimable(b, taken)); } catch (err) {
      if (!claimErrors.some((x) => x.bead === b.id)) claimErrors.push({ bead: b.id, error: String(err && err.message ? err.message : err).split('\n')[0] });
      return false;
    }
  };
  const p0 = ready.filter((b) => b && Number(b.priority) === 0 && !b.assignee && typeOf(b) !== 'epic' && !shipped(b) && !blocked(b) && admits(b));
  const holdingBuilders = instances.filter((x) => builders.includes(x.instance));
  // hjx.1.6.12.1: every free builder is paired with a ready item of its own, highest priority first (bd
  // ready's order within a priority), P0 or not; an epic, a spike (the Spike Researcher's), an assigned or
  // a shipped item is never offered. One pass assigns them all, so no free builder waits a pass per item.
  const prio = (b) => (Number.isFinite(Number(b.priority)) && b.priority !== null && b.priority !== '' ? Number(b.priority) : 4);
  const has = (b, l) => (b.labels || []).includes(l);
  const offer = ready.filter((b) => b && b.status !== 'closed' && !b.assignee && typeOf(b) !== 'epic' && !shipped(b) && !blocked(b)
    && BUILDER_LABELS.some((l) => has(b, l)) && !OTHER_LANES.some((l) => has(b, l)) && admits(b))
    .map((b, i) => ({ b, i })).sort((x, y) => prio(x.b) - prio(y.b) || x.i - y.i).map((x) => x.b);
  // each pair is admitted with the ones before it counted as started, so the pass never gives out more than the
  // budget lets start
  const given = [];
  const pairs = [];
  for (const b of offer) {
    if (!free.length) break;
    const k = free.findIndex((i) => mayHave(b, i));
    if (k < 0 || (given.length && !admits(b, given))) continue;
    given.push(b);
    pairs.push({ bead: b.id, to: free.splice(k, 1)[0], priority: prio(b) });
  }
  let team = null;
  if (pairs.length) {
    team = { kind: 'assign', bead: pairs[0].bead, to: pairs[0].to, pairs,
      why: `${pairs.map((x) => `${x.bead} to ${x.to}`).join(', ')}: ready, and ${pairs.length === 1 ? 'that builder holds' : 'those builders hold'} no work they can move`,
      command: `${pairs.map((x) => `bd update ${x.bead} --assignee <actor>/${x.to}`).join('; ')}, then message each (--record does both)` };
  }
  // a builder whose only failure is work waiting on the manager is not stuck: that wait is the manager's,
  // and another builder would only queue behind the same review. One holding only blocked work is stuck once nothing
  // has moved for stall_hours, as with any other work
  else if (p0.length && builders.length && holdingBuilders.length === builders.length && holdingBuilders.every((x) => (x.blockedOnly ? !x.moving : x.fails.length && !x.quietOnly))) {
    const why = `every builder (${builders.join(', ')}) holds stuck work and top-priority ${p0[0].id} is ready`;
    // at budget.builders_cap the roster command refuses: raising the cap is the owner's, asked once through the Chief of Staff
    if (Number.isFinite(Number(cap)) && cap !== null && builders.length + 1 > Number(cap)) team = { kind: 'raise-cap', bead: p0[0].id, count: builders.length + 1, to: chief, why: `${why}, and builders_cap ${cap} is reached`,
      command: `Message ${chief} once: one more builder needs the owner to raise builders_cap to ${builders.length + 1} (team-role.js set-cap builders ${builders.length + 1} --record <dec-id>; ${require('../team-role.js').raiseNeeds(builders.length + 1)})${roster && roster.cap ? `. ${roster.cap}` : ''} (--record queues the message)`, roster };
    // nobody in Staffing's seat: no other role may change the roster (hooks/lane-groups.json team-write), so the pass says who can and how
    else if (roster) team = { kind: 'add-builder', bead: p0[0].id, count: builders.length + 1, to: chief, roster, why: `${why}; ${roster.why}`,
      command: `${roster.how(builders.length + 1)} Then assign ${p0[0].id} to the new builder (--record tells ${chief}; the pass after the builder registers assigns it)` };
    else team = { kind: 'add-builder', bead: p0[0].id, count: builders.length + 1, to: staffing,
      why, command: `Message ${staffing} to add one with its roster command (approved, dec-chief-of-staff-000265; the owner is not asked): ${require('./launcher.js').scriptCommand('team-role.js')} add builder --count ${builders.length + 1}; then assign ${p0[0].id} to the new builder (--record queues the message; the pass after the builder registers assigns it)` };
  }
  return { at: new Date(t).toISOString(), dm, own, instances, team, liveUnknown: liveUnknown && !team && offer.length > 0, unread,
    claimProblem: claimProblem || null, claimErrors };
}

// the one action for an instance that fails a check, most specific first
// give and giveAll: what of movable and beads another builder may take (mayTake); all of it where nobody asked
function actionOf(x, { free, top, dm }) {
  const { give = x.movable, giveAll = x.beads } = x;
  // first, whatever else is true of it: a retired role runs no session, so it is never started, waited for or messaged
  if (x.retired) {
    const back = x.sentBack.length ? `; PR ${x.sentBack[0].pr} was sent back, and whoever takes the work takes its branch over` : '';
    return free.length && giveAll.length ? { kind: 'reassign', beads: giveAll, to: free[0], why: `${x.instance} is retired in team.json; ${free[0]} is free${back}` }
      : { kind: 'release', beads: x.beads, why: `${x.instance} is retired in team.json and ${free.length ? 'what it holds may not start now' : 'no builder is free'}: release it, or reassign it to the builder that takes it next${back}` };
  }
  if (x.limit) {
    const moveTo = top(give) && free.length ? free[0] : null;
    return moveTo ? { kind: 'reassign', beads: give, to: moveTo, why: `it is stopped on the usage limit and holds top-priority work; ${moveTo} is free` }
      : { kind: 'report', beads: x.beads, why: `stopped on the usage limit; it is not restarted, the watchdog resumes it ${x.limit.resetsAt ? `at ${W.clock(ms(x.limit.resetsAt))}` : 'once the reset is known'}` };
  }
  if (x.sentBack.length) {
    const p = x.sentBack[0];
    return { kind: 'unblock', beads: p.beads.filter((id) => x.beads.includes(id)), pr: p.pr, why: `PR ${p.pr} was sent back${p.note ? ` (${p.note})` : ''} and ${x.instance} has not taken it`,
      message: `PR ${p.pr} was sent back to you${p.note ? `: ${p.note}` : ''}. Fix it on your branch, push, and tell ${dm}; a new review follows.` };
  }
  if (x.wasted >= WASTED_MAX && x.onDm.length) return { kind: 'note-block', beads: x.onDm, why: `${x.instance} is woken for work that waits on ${dm} (${x.onDm.join(', ')}); ${dm} moves it, so the wakes stop` };
  if (x.quietOnly) return { kind: 'note-block', beads: x.quietOnDm, why: `${x.quietOnDm.join(', ')} wait${x.quietOnDm.length > 1 ? '' : 's'} on ${dm}, not on ${x.instance}; ${dm} takes it from its own list first` };
  if (!x.running && !x.moving && !x.dark) return { kind: 'restart', beads: x.movable.length ? x.movable : x.beads, why: `${x.instance} is ${x.open ? 'idle' : 'not running'} and its work has not moved; start it on ${x.movable[0] || x.beads[0]}` };
  const moveTo = free[0] || null;
  if (moveTo && give.length) return { kind: 'reassign', beads: give, to: moveTo, why: `${x.instance} is not moving its work; ${moveTo} is free` };
  return { kind: 'raise', beads: x.movable.length ? x.movable : x.beads, why: `${x.fails.join('; ')}; ${moveTo ? 'it may not start with another builder now' : 'no builder is free'}, so it goes to the Chief of Staff once, by message, with this note as the record` };
}

// ---- reading the record ----
function prsOf(root) {
  const R = require('./reviews.js');
  return R.listPrs(root).map((pr) => {
    const { rows, problem } = R.read(root, pr);
    const req = R.lastRequest(rows);
    const sent = [...rows].reverse().find((r) => r.type === 'sent-back') || null;
    return { pr: Number(pr), state: problem ? 'damaged' : R.stateOf(rows, null), beads: (req && req.beads) || [], sentBackAt: sent && sent.at, sentHead: (sent && sent.head) || (req && req.head) || null, note: sent && sent.note, owners: W.ownersOf(rows, req) };
  });
}

// Who can add a builder when the team has no live Staffing. The roster command is Staffing's lane alone and a new role
// folder is Staffing's to prepare, so a request sent to any other role would be refused there: it is run from a shell
// outside every role session. A retired builder whose folder is still prepared is brought back rather than a new one
// added: the Chief of Staff's own upgrade installs and prepares that folder again.
// -> null while Staffing is live; else { why, how(count), cap (null, or why the owner's word cannot raise the cap) }
function rosterByHand(root, expanded) {
  if (expanded.some((i) => i.role.id === 'staffing' && !i.role.retired)) return null;
  const { scriptCommand } = require('./launcher.js');
  const at = `--project ${require('./plugin-root.js').shellPath(root)}`;
  const cos = expanded.find((i) => i.role.id === 'chief-of-staff');
  const served = cos && cos.role.retired && cos.role.served_by ? cos.role.served_by : null;
  const chief = served ? `the Chief of Staff of ${served}, which serves this project,` : 'the Chief of Staff';
  let folders = [];
  const TV = require('./team-versions.js');
  try { folders = TV.roleFolders(root).retired || []; } catch (err) { folders = []; }
  const back = folders.find((f) => f.role === 'builder' && !TV.notItsFolder(f.dir, f.instance, root));
  const push = `\`git -C ${require('./plugin-root.js').shellPath(root)} push origin HEAD\``;
  const start = `\`${scriptCommand('team-revive.js', root)} start ${at}\``;
  return {
    why: `${expanded.some((i) => i.role.id === 'staffing') ? 'Staffing is retired' : 'the team has no Staffing'}, and no other role may change the roster`,
    how: (n) => (back
      ? `From a shell outside every role session: \`${scriptCommand('team-role.js', root)} change ${back.instance} --retired false ${at}\`, then ${push}. Then ${chief} runs \`${scriptCommand('upgrade-teams.js', root)} ${at}\` (it installs and prepares ${back.instance}'s folder again) and ${start}.`
      : `From a shell outside every role session: \`${scriptCommand('team-role.js', root)} add builder --count ${n} ${at}\`, then ${push}, then \`${scriptCommand('start.js', root)} ${at}\` (it prepares the new folder). Then ${chief} runs ${start}.`),
    cap: served ? `The owner's record for it must be in this project's own records, which only its own Chief of Staff writes, and that one is served by ${served}: the cap cannot be raised from there. Free a builder instead, or bring this project's Chief of Staff back first (from a shell outside every role session: \`${scriptCommand('team-role.js', root)} change ${cos.instance} --retired false ${at}\`)` : null,
  };
}

// facts from the project's record, or { unreadable } with what could not be read
function read(root, { bd, now, team, rows, live, pulls, reds } = {}) {
  try {
    const M = require('./manifest.js');
    const t = team || M.loadManifest(root).team;
    const expanded = M.expandInstances(t);
    const dm = (expanded.find((i) => i.role.id === 'delivery-lead' && !i.role.retired) || {}).instance || 'delivery-lead';
    const chief = (expanded.find((i) => i.role.id === 'chief-of-staff' && !i.role.retired) || {}).instance || 'chief-of-staff';
    const staffing = (expanded.find((i) => i.role.id === 'staffing' && !i.role.retired) || {}).instance || 'staffing';
    const roster = rosterByHand(root, expanded);
    const sessions = W.sessions(root, { team: t, rows, live, now });
    const pm = (expanded.find((i) => i.role.id === 'product-manager' && !i.role.retired) || {}).instance || null;
    const uncheckable = (b) => !((b && b.metadata) || {}).story_file && !require('./gates.js').storyFromBead(b);
    const cap = t.budget && t.budget.builders_cap !== undefined ? t.budget.builders_cap : undefined;
    const builders = expanded.filter((i) => i.role.id === 'builder' && !i.role.retired).map((i) => i.instance);
    const beads = bd.list({ all: true }) || [];
    const ready = bd.ready() || [];
    // a closed pull request is no work, and one whose state cannot be read is said, not offered (lib/watchdog.js openOnly)
    const unread = [];
    const open = W.openOnly({ prs: prsOf(root) }, { root, team: t, beads, pulls, parts: unread, sessions }).prs;
    const prs = require('./before-check.js').markHeld(root, open, { bd, team: t });
    const red = (reds && !require('./goal.js').activePause(root, { warn: false }).paused && reds({ team: t, beads, roleDir: (sessions.find((s) => s.roleDir) || {}).roleDir })) || { prs: [] };
    if (red.unavailable) unread.push(`which open pull requests have failed checks (${red.unavailable})`);
    // the claim check the plan uses: an item it refuses is never offered; one it cannot read offers nothing
    let claimable = () => false;
    let mayTake = () => true;
    let goesOn = () => false;
    let claimProblem = null;
    let passes = () => false;
    // the items in hand: a bd process for each made one pass take minutes
    const byId = new Map(beads.map((b) => [b.id, b]));
    try { const r = require('./daily-plan.js').claimReader(root, { bd, team: t, now, beadOf: (id) => byId.get(id) || bd.show(id) || null }); claimable = r.admits; mayTake = (b) => !r.refuses(b, { role: 'builder' }).length; goesOn = (b, taker) => { try { return r.goesOn(b, taker); } catch (err) { return false; } }; passes = (b) => { try { return !r.refuses(b, { taker: instanceOf(b.assignee), role: 'builder' }).length; } catch (err) { return false; } }; } catch (err) { claimProblem = String(err.message).split('\n')[0]; }
    // each retired instance and the live role of this team that answers for it, or null (lib/inbox.js standIn)
    const retired = Object.fromEntries(expanded.filter((i) => i.role.retired).map((i) => [i.instance, (require('./inbox.js').standIn(t, i.instance) || {}).to || null]));
    const pause = W.withA3s(root, require('./goal.js').activePause(root, { beadOf: (id) => byId.get(id) || bd.show(id) || null, maxLookups: 4 }));
    return { pause, passes, prLimit: W.prLimitOf(t), reds: red.prs, retired, roster, now, dm, staffing, chief, cap, builders, beads, ready, sessions, wakes: W.logRows(root).filter((r) => r.type === 'wake'), prs, unread, uncheckable, pm,
      handoffs: require('./handoff.js').pending(root), messages: require('./inbox.js').pending(root), stallHours: require('./goal.js').value(root, 'stall_hours'), alive: (pid, since) => W.pidAlive(pid, { since, now }),
      live, prefix: t.prefix || null, claimable, mayTake, goesOn, claimProblem, openSteps: require('./owner-queue.js').open(root) };
  } catch (err) { return { unreadable: String(err.message).split('\n')[0] }; }
}

// ---- the pass in lines: the Delivery Manager's own work first, then each instance ----
function lines(res) {
  if (res.unreadable) return [`The record could not be read (${res.unreadable}): no role instance is reported healthy. Check: bd where, then watchdog.js pass again.`];
  const out = [`Pass at ${res.at}`];
  out.push(res.own.length ? `1. Yours first (${res.own.length}):` : '1. Yours first: nothing waits on you.');
  out.push(...res.own.map((o) => `   - ${o.line}`));
  out.push(res.instances.length ? `2. Role instances holding work (${res.instances.length}):` : '2. Role instances holding work: none.');
  for (const x of res.instances) {
    out.push(`   - ${x.instance}: running ${x.dark ? `not known (${x.dark})` : x.waits ? `yes, has waited ${x.waits} for an answer` : x.running ? 'yes' : x.open ? 'yes, idle' : 'no'}, moving ${x.waits ? 'once it is answered' : x.moving ? 'yes' : 'no'}, wasted wakes ${x.wasted} of ${x.wakesToday} today; holds ${x.beads.join(', ')}${x.onDm.length ? ` (waiting on you: ${x.onDm.join(', ')})` : ''}`);
    for (const u of x.unmoved || []) out.push(`     ${W.unmovedLine(x.instance, u.id, u.min)}`);
    if (x.action) out.push(`     fails: ${x.fails.join('; ')}`, `     action: ${x.action.kind}${x.action.to ? ` to ${x.action.to}` : ''}: ${x.action.why}${x.action.message ? `. Message ${x.instance}: "${x.action.message}"` : ''}`);
  }
  if (res.team) out.push(`3. Team: ${res.team.kind}: ${res.team.why}. ${res.team.command}`);
  else if (res.liveUnknown) out.push('3. Team: ready work waits, but no builder is called free: the open sessions could not be read (`claude agents --json`); check them, then pass again.');
  for (const p of res.unread || []) out.push(`   Unreadable: ${p}; what waits on it is not known.`);
  // the claim check could not be built: nothing is offered, and the pass says why (rv-221)
  if (res.claimProblem) out.push(`   No ready item is offered: the claim check could not be read (${res.claimProblem}); check it with plan.js today, then pass again.`);
  for (const e of res.claimErrors || []) out.push(`   ${e.bead} is not offered: the claim check could not read it (${e.error}).`);
  return out;
}

// ---- recording: the pass row, and a note on each held bead an action names (once per change) ----
const file = (root) => path.join(root, W.REL, FILE);
function previous(root) {
  let text = '';
  try { text = fs.readFileSync(file(root), 'utf8'); } catch (err) { return []; }
  const out = [];
  // a torn line (two writers, a crash) is skipped: one bad row never hides the rest
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch (err) { /* skipped */ } }
  return out;
}
// the same action on the same beads for the same reasons is noted once; a count in a reason may grow
const actionKey = (x) => (x.action ? `${x.action.kind}:${x.action.to || ''}:${(x.action.beads || []).join(',')}:${x.fails.map((f) => f.replace(/\d+(\.\d+)?/g, 'n')).join('|')}` : null);
// the team's action, once per change: the same kind on the same bead to the same instance
const teamKey = (t) => (t ? `${t.kind}:${(t.pairs || [{ bead: t.bead, to: t.to || '' }]).map((x) => `${x.bead}>${x.to}`).join(',')}:${t.count || ''}` : null);
// the bead's assignee for an instance, in the recording actor's form (<user>@<host>/<instance>)
const assigneeFor = (actor, to) => (actor ? `${String(actor).replace(/\/[^/]*$/, '')}/${to}` : to);
function record(root, res, { bd, actor } = {}) {
  if (res.unreadable) return { noted: [] };
  const dm = res.dm || 'delivery-lead';
  const before = previous(root);
  const lastFor = (i) => { for (let k = before.length - 1; k >= 0; k--) { const r = (before[k].instances || []).find((x) => x.instance === i); if (r) return r; } return null; };
  const noted = [];
  for (const x of res.instances.filter((y) => y.action)) {
    const prev = lastFor(x.instance);
    if (prev && prev.key === actionKey(x)) continue;
    const text = `${res.at.slice(0, 10)} ${dm} pass: ${x.instance} fails (${x.fails.join('; ')}); action ${x.action.kind}${x.action.to ? ` to ${x.action.to}` : ''}: ${x.action.why}`;
    // on every bead it holds: whichever of them a stall line names, the note is beside it
    for (const id of x.beads) {
      try { bd.update(id, { appendNotes: text }); noted.push(id); } catch (err) { /* the pass row still records the action */ }
    }
  }
  // the team's action is carried out, not only printed: a free builder is assigned the top-priority bead
  // and told; with every builder stuck, Staffing (the one lane that runs the roster command) is sent the
  // command to add one, and the pass after the new builder registers assigns the bead to it (TR-6)
  let teamDone = null;
  // against the last row that carried a team action: a quiet pass in between does not queue it again
  const lastTeam = (before.slice().reverse().find((r) => r.teamKey) || {}).teamKey || null;
  if (res.team && teamKey(res.team) !== lastTeam) {
    const T = res.team;
    const I = require('./inbox.js');
    try {
      if (T.kind === 'assign') {
        for (const x of T.pairs || [{ bead: T.bead, to: T.to, priority: 0 }]) {
          const what = x.priority === 0 ? `top-priority ${x.bead}` : `ready ${x.bead} (P${x.priority})`;
          bd.update(x.bead, { assignee: assigneeFor(actor, x.to), appendNotes: `${res.at.slice(0, 10)} ${dm} pass: assigned to ${x.to}: ${what} is ready and ${x.to} holds no work` });
          I.queue(root, { to: x.to, from: dm, summary: `${x.bead} assigned to you`, message: `${dm} here: ${what} is assigned to you (${x.to} holds no work). Claim it and build it.`, at: res.at });
        }
      } else if (T.kind === 'raise-cap') {
        bd.update(T.bead, { appendNotes: `${res.at.slice(0, 10)} ${dm} pass: ${T.why}; asked ${T.to} once for the owner to raise builders_cap to ${T.count}` });
        I.queue(root, { to: T.to, from: dm, summary: `builders_cap for ${T.bead}`, message: `${dm} here: ${T.why}. One more builder needs the owner to raise builders_cap to ${T.count} (team-role.js set-cap builders ${T.count} --record <dec-id>; ${require('../team-role.js').raiseNeeds(T.count)}); ${T.roster && T.roster.cap ? T.roster.cap : `please put it in the owner queue once. ${T.roster ? `Then, since ${T.roster.why}: ${T.roster.how(T.count)}` : 'Staffing adds the builder after it.'}`}`, at: res.at });
      } else if (T.kind === 'add-builder') {
        bd.update(T.bead, { appendNotes: `${res.at.slice(0, 10)} ${dm} pass: ${T.why}; ${T.roster ? `told ${T.to} how builder ${T.count} is added` : `asked ${T.to} to add builder ${T.count} through its roster command`}; the pass after it registers assigns this bead` });
        I.queue(root, { to: T.to, from: dm, summary: `add a builder for ${T.bead}`, message: `${dm} here: ${T.why}. ${T.roster ? `One more builder is within the cap (approved, dec-chief-of-staff-000265), and the roster step is one no role session may take: put it in the owner queue once. ${T.roster.how(T.count)}` : `Add one builder with your roster command (approved, dec-chief-of-staff-000265): ${require('./launcher.js').scriptCommand('team-role.js')} add builder --count ${T.count}.`} My next pass assigns ${T.bead} to it.`, at: res.at });
      }
      teamDone = T.kind;
      noted.push(...(T.pairs ? T.pairs.map((x) => x.bead) : [T.bead]));
    } catch (err) { /* the pass row keeps the action; the next pass tries again */ }
  }
  W.ensureDir(root);
  const row = { type: 'pass', at: res.at, own: res.own.map((o) => `${o.kind}:${o.ref}`), team: res.team, teamKey: !res.team ? null : teamDone ? teamKey(res.team) : lastTeam,
    instances: res.instances.map((x) => ({ instance: x.instance, beads: x.beads, running: x.running, moving: x.moving, wasted: x.wasted, fails: x.fails, action: x.action || null, key: actionKey(x) })) };
  W.rotate(file(root));
  fs.appendFileSync(file(root), `${JSON.stringify(row)}\n`);
  return { noted, row, team: teamDone };
}

module.exports = { FILE, RUNNING_MIN, WASTED_MAX, pass, actionOf, read, lines, record, previous, prsOf, file };
