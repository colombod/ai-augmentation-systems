// hooks/scripts/turn.js — a turn that holds a claim leaves a note.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Per-turn stop state: which kinds of block this turn has already shown.
const STOP_STATE = '.delivery-stop-state.json';

// bd records updated_at to the second, so the start is truncated to the second: a note appended
// in the same second as the prompt still counts as this turn's.
function toSecond(now) {
  const ms = Date.parse(now || new Date().toISOString());
  return Number.isNaN(ms) ? String(now) : new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// A new prompt starts a new turn. The session's stop state is cleared; a first stop would reset it
// anyway, so this only tidies up.
function markTurnStart(roleDir, now, sessionId) {
  try { fs.writeFileSync(path.join(roleDir, '.delivery-turn'), `${toSecond(now)}\n`); } catch (err) { /* ignore */ }
  if (sessionId) { try { fs.rmSync(stopStateFile(roleDir, sessionId), { force: true }); } catch (err) { /* ignore */ } }
}

function readTurnStart(roleDir) {
  try { return fs.readFileSync(path.join(roleDir, '.delivery-turn'), 'utf8').trim(); } catch (err) { return null; }
}

function decideStop({ input, roleDir, actor, bd }) {
  if (input && input.stop_hook_active) return null;
  const start = readTurnStart(roleDir);
  if (!start || !actor) return null;
  let held;
  try { held = bd.list({ assignee: actor, status: 'in_progress' }) || []; } catch (err) { return null; }
  if (!held.length) return null;
  const stale = held.filter((b) => !b.updated_at || Date.parse(b.updated_at) < Date.parse(start));
  if (!stale.length) return null;
  const id = stale[0].id;
  // a plain dated note lifts a noted blocker (lib/idle.js), so a blocked bead is given the note that keeps it
  const blocked = require('../../scripts/lib/idle.js').blockerOf(stale[0]);
  return { reason: `You hold ${id} and this turn left no note in it (or release the claim if you stopped).\nAppend one: \`bd update ${id} --append-notes "<date>: ${blocked ? 'Blocked: what it waits for, what was done' : 'what was done, where, proof'}"\`. Start the note with "Blocked:" while a blocker still stands: any other dated note lifts it.` };
}

// Joins every applicable stop reason into one block, limited per turn and per session so a stop
// always ends:
// - each kind (unrecorded, integrity, relay, claim, ...) blocks at most LIMITS[kind] times per turn
//   (default once; relay twice; a reason that does not quote its clause gets it quoted the second time);
// - at most two stops per turn block; the third always passes.
// State is per session (input.session_id) in its own file, written atomically. A first stop
// (stop_hook_active false) starts a fresh state. On a continuation, a missing, unreadable or
// foreign state counts as exhausted and the stop passes, and so does a state that cannot be saved.
// candidates: [{ kind, reason, detail? }]; judge: an optional summary kept in the state. Returns null or { reason, kinds }.
const LIMITS = { relay: 2 };
const MAX_BLOCKING_STOPS = 2;

function stopStateFile(roleDir, sessionId) {
  const key = String(sessionId || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  return path.join(roleDir, `${STOP_STATE.replace(/\.json$/, '')}-${key}.json`);
}

function readStopState(file, sessionId) {
  try {
    const st = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!st || typeof st !== 'object' || st.session_id !== sessionId || !st.blocks || typeof st.blocks !== 'object'
      || !Number.isInteger(st.blocking_stops) || st.blocking_stops < 0) return null;
    return st;
  } catch (err) { return null; }
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* ignore */ }
    return false;
  }
}

// sessionId is a fallback for callers whose input carries no session_id; the hook input wins. It is
// never .delivery-session, which capture rewrites on every stop of any session in the role dir.
function composeStop({ input, roleDir, candidates, sessionId: fallbackSession, judge }) {
  const active = !!(input && input.stop_hook_active);
  const sessionId = (input && typeof input.session_id === 'string' && input.session_id)
    || (typeof fallbackSession === 'string' && fallbackSession) || 'unknown';
  const file = stopStateFile(roleDir, sessionId);
  let st;
  if (active) {
    st = readStopState(file, sessionId);
    if (!st) return null; // nothing trustworthy about this turn: exhausted
  } else {
    st = { session_id: sessionId, turn: readTurnStart(roleDir), blocks: {}, blocking_stops: 0 };
  }
  // the typed judge's answer on this stop, for diagnostics only (it does not change the limits)
  if (judge) st.judge = judge; else delete st.judge;
  st.last_message_hash = crypto.createHash('sha256').update(String((input && input.last_assistant_message) || '')).digest('hex');
  const fresh = st.blocking_stops >= MAX_BLOCKING_STOPS ? []
    : (candidates || []).filter((c) => c && c.kind && c.reason && (Number(st.blocks[c.kind]) || 0) < (LIMITS[c.kind] || 1));
  const reasons = fresh.map((c) => {
    const seen = Number(st.blocks[c.kind]) || 0;
    // a reason that already quotes the clause (the relay reason does from the first block) is not quoted twice
    return seen > 0 && c.detail && !String(c.reason).includes('You wrote:') ? `${c.reason} You wrote: "${String(c.detail).slice(0, 160)}".` : c.reason;
  });
  if (fresh.length) {
    for (const c of fresh) st.blocks[c.kind] = (Number(st.blocks[c.kind]) || 0) + 1;
    st.blocking_stops += 1;
  }
  const saved = writeAtomic(file, `${JSON.stringify(st)}\n`);
  if (!fresh.length || !saved) return null;
  return { reason: reasons.join('\n\n'), kinds: fresh.map((c) => c.kind) };
}

// True on a continuation whose turn can no longer block a relay (state missing, two blocking stops
// already, or the relay limit reached): the typed judge is then not asked at all.
function relayBudgetSpent({ input, roleDir }) {
  if (!(input && input.stop_hook_active)) return false;
  const sessionId = (typeof input.session_id === 'string' && input.session_id) || 'unknown';
  const st = readStopState(stopStateFile(roleDir, sessionId), sessionId);
  return !st || st.blocking_stops >= MAX_BLOCKING_STOPS || (Number(st.blocks.relay) || 0) >= LIMITS.relay;
}

// The Stop hook's time budget (review I1). The harness kills a Stop hook at 15 s and a killed hook loses
// the block it computed: keep 12 s, give the claim read at most 4 s of what is left, run the idle check
// only with 4 s left, and split what remains between its two bd reads (at most 3 s each).
// The idle check runs only with 5 s left and must finish by 9.5 s, so the worst stop stays under 10 s.
const STOP_DEADLINE_MS = 12000;
const IDLE_MIN_MS = 5000;
const IDLE_DEADLINE_MS = 9500;
function stopBudget(elapsedMs) {
  const left = STOP_DEADLINE_MS - elapsedMs;
  return { left, claimMs: Math.max(200, Math.min(4000, left - 1000)), idle: left >= IDLE_MIN_MS, idleMs: Math.max(200, Math.min(3000, Math.floor((IDLE_DEADLINE_MS - elapsedMs - 500) / 2))) };
}

module.exports = { stopBudget, STOP_DEADLINE_MS, IDLE_DEADLINE_MS, markTurnStart, readTurnStart, decideStop, composeStop, relayBudgetSpent, stopStateFile, STOP_STATE };
