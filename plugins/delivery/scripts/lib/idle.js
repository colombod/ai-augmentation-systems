// scripts/lib/idle.js — idle with ready work is a defect (R-43).
//
// In the Vault the team sat idle for 4 days after the weekly usage reset (10-13 to 10-17) and GW1 for
// 4.5 hours waiting for a bead; nothing noticed. The team is idle when ready work exists, nothing is in
// progress, the last bead activity is older than idle_minutes (30; the owner may change it on the goal
// sheet), and no pause holds (a pause counts only while its owner record verifies). Ready work in an
// area stopped on a failed check (an open andon) does not count.
// "Waiting for the owner" excuses a ready bead only when an open owner-queue step names it.
const W = require('./warnings.js');

const stamp = (b) => Math.max(...['closed_at', 'updated_at', 'created_at'].map((k) => Date.parse(b && b[k])).filter((t) => !Number.isNaN(t)), -Infinity);

// A blocker is a note that starts "Blocked:", with or without a date and author before it. It stands until a
// later dated note, a line that starts "Unblocked:", or a new "Blocked:". An ordinary undated line cannot be
// told from the note's own second line, so it lifts nothing. The watchdog's pass notes are not the
// holder's: they neither set nor lift one. Matching the word anywhere caught prose ("no longer blocked").
const DATE = String.raw`\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?`;
const MARK = new RegExp(String.raw`^(?:[-*]\s+)?(?:\*\*)?(?:(${DATE})(?:\s+[^\s:][^:\n]*)?:\s*|(${DATE})\s+|[^\s:]+:\s*)?(?:\*\*)?(blocked|unblocked)(?:\*\*)?:(?:\*\*)?(.*)$`, 'i');
// "Blocked: none so far" and a count of 0 say there is no blocker, "Blocked: none of the keys work" names one
const NONE = /^(?:[-\u2013\u2014]+|n\/a[.!]?|(?:none|nothing|no blockers?|no|0(?: of \d+)?)(?:\s+(?:so far|yet|(?:right )?now|at the moment|at present|currently|today))?\s*(?:[.!]|[,;](?!\s*(?:but|except|only)\b).*)?)$/i;
// "Unblocked: no" answers a question and lifts nothing
const NOT_YET = /^(?:no|not yet)\s*(?:[.,;!].*)?$/i;
// Only the start is read, with each run of spaces as one: these patterns take time that grows with the square of a long run.
const START_CHARS = 200;
const plain = (w) => w.replace(/\s+/g, ' ').slice(0, START_CHARS).replace(/^[*_\s]+|[*_\s]+$/g, '');
const DATED = /^\d{4}-\d{2}-\d{2}/;
const PASS_NOTE = /^\d{4}-\d{2}-\d{2}\S*\s+[^\s:]+\s+pass:/;

// -> { words, text, at, passAt } | null. words: what the "Blocked:" line itself says, without date and author,
// so the same words noted again, or followed by further lines, are the same blocker; text adds those lines. at: the stamp of the first note of it (null when undated). passAt: the
// stamp of the first pass note after it, which bounds when an undated one was written.
function blockerOf(b) {
  let chain = [];
  let open = false;
  let inPass = false;
  for (const line of String((b && b.notes) || '').split('\n').map((x) => x.trim()).filter(Boolean)) {
    const read = MARK.exec(line);
    const answer = Boolean(read) && read[3].toLowerCase() === 'unblocked' && NOT_YET.test(plain(read[4]));
    const m = answer ? null : read;
    if (PASS_NOTE.test(line)) {
      inPass = true;
      const last = chain[chain.length - 1];
      if (last && !last.passAt) last.passAt = line.split(/\s/)[0].replace(/:$/, '');
      continue;
    }
    if (m && m[3].toLowerCase() === 'blocked' && !NONE.test(plain(m[4]))) {
      chain.push({ words: [m[4].trim()], at: m[1] || m[2] || null, passAt: null });
      open = true;
    } else if (m || (DATED.test(line) && !answer)) {
      chain = [];
      open = false;
    } else if (open && !inPass) {
      chain[chain.length - 1].words.push(line);
      continue;
    } else continue;
    inPass = false;
  }
  if (!chain.length) return null;
  // a "Blocked:" line with nothing after it says it on the next one
  const wordsOf = (e) => e.words.find(Boolean) || '';
  let i = chain.length - 1;
  const text = chain[i].words.filter(Boolean).join(' ');
  const words = wordsOf(chain[i]);
  while (i > 0 && wordsOf(chain[i - 1]) === words) i -= 1;
  return { words, text, at: chain[i].at, passAt: chain[i].passAt };
}

// { idle, since?, minutes?, ready?, paused?, why? }
function idleState({ beads = [], ready = [], now, idleMinutes = 30, pause = { paused: false }, openSteps = [] }) {
  if (beads.some((b) => b && b.status === 'in_progress')) return { idle: false, why: 'in-progress' };
  const owners = new Set(openSteps.map((s) => s && s.bead).filter(Boolean));
  const open = ready.filter((b) => b && b.id && !owners.has(b.id) && b.status !== 'closed');
  if (!open.length) return { idle: false, why: ready.length ? 'waiting-owner' : 'no-ready-work' };
  // ready work written as blocked cannot be started either
  const byId = new Map(beads.filter(Boolean).map((b) => [b.id, b]));
  const free = open.filter((b) => !blockerOf(byId.get(b.id) || b));
  if (!free.length) return { idle: false, why: 'blocked' };
  // ready work in an area stopped on a failed check waits for its fix (R-22); other areas still count
  const stopped = new Set((pause.stops || []).map((s) => s.area).filter(Boolean));
  const work = free.filter((b) => !stopped.has(require('./gates.js').areaOf(b)));
  if (!work.length) return { idle: false, why: 'stopped' };
  const last = Math.max(...[...beads, ...ready].map(stamp));
  const t = Date.parse(now || new Date().toISOString());
  const minutes = Number.isFinite(last) ? Math.floor((t - last) / 60000) : Infinity;
  if (minutes <= idleMinutes) return { idle: false, why: 'recent' };
  if (pause.paused) return { idle: false, why: 'paused', paused: pause.by };
  return { idle: true, since: Number.isFinite(last) ? new Date(last).toISOString() : null, minutes, ready: work.map((b) => b.id) };
}

const hours = (m) => (m === Infinity ? 'a long time' : m >= 120 ? `${(m / 60).toFixed(1)} h` : `${m} min`);

// One plain line for the top of the status and the plan, and the next step.
function idleLine(s) {
  return `Idle: ${s.ready.length} ready item${s.ready.length > 1 ? 's' : ''} and nothing in progress for ${hours(s.minutes)}, with no owner pause.\nThe Delivery Manager starts the next one now: bd ready.`;
}

// Records one warning per idle stretch (the detail names its start, so a re-check does not repeat it).
function recordIdle(root, s, { instance, now } = {}) {
  if (!s || !s.idle) return null;
  return W.record(root, { kind: 'idle', rule: 'R-43', detail: `ready work (${s.ready.slice(0, 3).join(', ')}) and nothing in progress since ${s.since || 'unknown'}`, raisedBy: instance, instance, now });
}

// the ready items the owner's new work switch lets start (lib/daily-plan.js newWorkHold)
function newOnly(root, { bd, beads, beadOf, now, call }, ready) {
  // every read of the tracker keeps to the idle check's deadline
  const timed = (store) => ({ ...store, show: (id) => call(() => store.show(id)), list: (o) => call(() => store.list(o)) });
  let team = null;
  try { team = require('./manifest.js').loadManifest(root).team; } catch (err) { team = null; }
  const byId = new Map(beads.map((b) => [b.id, b]));
  const hold = require('./daily-plan.js').newWorkHold(root, { bd: timed(bd), team, now, all: beads.filter(require('./gates.js').isStoryBead), show: (id) => byId.get(id) || beadOf(id) });
  return ready.filter((b) => !hold(byId.get(b.id) || b));
}

// Read the beads and the pause for a project; bd is a lib/bd.js store. Fails open (not idle).
// deadline (ms): every bd call, the trigger lookups included, gets only what is left of it (Copilot
// round 4), and none starts with less than 300 ms left.
function readIdle(root, { bd, now, deadline = Infinity } = {}) {
  try {
    const Goal = require('./goal.js');
    const Q = require('./owner-queue.js');
    const call = (fn) => {
      const left = deadline - Date.now();
      if (left < 300) throw new Error('idle check out of time');
      if (Number.isFinite(left) && typeof bd.setTimeout === 'function') bd.setTimeout(Math.min(3000, left - 200));
      return fn();
    };
    const beads = call(() => bd.list({ all: true }));
    const ready = call(() => bd.ready());
    const beadOf = (id) => { try { return call(() => bd.show(id)); } catch (err) { return null; } };
    // the owner switched new work off: nobody is told to start what it holds
    const startable = Goal.newWork(root).off ? newOnly(root, { bd, beads, beadOf, now, call }, ready) : ready;
    if (ready.length && !startable.length) return { idle: false, why: 'new-work-off' };
    return idleState({ beads, ready: startable, now, idleMinutes: Goal.value(root, 'idle_minutes'), pause: Goal.activePause(root, { beadOf, maxLookups: 2 }), openSteps: Q.open(root) });
  } catch (err) { return { idle: false, why: 'unreadable' }; }
}

module.exports = { blockerOf, idleState, idleLine, recordIdle, readIdle };
