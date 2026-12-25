// scripts/lib/one-session.js — one live session per role instance: the guard every path that starts a
// role session asks first (the watchdog's wake, team-revive's start, its stale restart and its plain
// fallback).
//
// After the 0.43.94 install a role could run twice: the wake forked the role's open idle session on
// purpose, and it looked for the role's session only under the id the roster recorded, so a session the
// role ran under any other id (a hand-made unit, a Remote Control start, a fresh session) was not seen
// and the wake resumed a second one beside it. Two sessions of one instance claim and push as one actor
// and cannot tell their work apart.
//
// A live session is the instance's when its working directory is the instance's role directory or a
// directory inside it (a builder runs in role-dir/product), or its name is the instance's own session
// name (<instance>@<team>, lib/session-name.js). The session list is `claude agents --json`; a list that
// could not be read is not "none": the caller starts nothing.
const path = require('path');
const SN = require('./session-name.js');

const inside = (dir, root) => {
  if (!dir || !root) return false;
  const rel = path.relative(path.resolve(root), path.resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// The live sessions of instance: [] for none, null when live is null (the list could not be read).
// live: [{ sessionId, cwd, name, status, pid }]; prefix: the team's bead prefix (its session names).
function liveOf(instance, { roleDir, live, prefix = null } = {}) {
  if (live === null || live === undefined) return null;
  // the name counts only when it is the team's own <instance>@<team>: without a prefix the bare
  // instance name is shared by every team on the host
  const name = prefix ? SN.sessionName(instance, prefix) : null;
  return live.filter((s) => s && (inside(s.cwd, roleDir) || (name && s.name === name)));
}

// One line naming them, for a held start or a wake not taken.
function described(sessions) {
  return sessions.map((s) => `${s.name || s.sessionId || 'a session'}${s.status ? ` (${s.status})` : ''}${s.cwd ? ` in ${s.cwd}` : ''}`).join(', ');
}

// Stale holder (team-runtime-25): an open session of the instance that is idle and has no live roster entry
// (the roster names another session, or its entry was last seen longer ago than the window), so it takes
// the role's one Remote Control place without doing the team's work. Each open session of the instance as
// { session, kind }: 'busy' (not idle between turns), 'live' (idle, its roster entry live) or 'stale'.
// null when the open sessions could not be listed: nothing is a stale holder then.
// An entry that could not be read (unread) is never stale: nothing is stopped on a guess.
// roster: the roster's instances map, as lib/roster.js current reads it (what is registered may be weeks old); staleMs: the window (staleMsOf); now: ms or an ISO time; sessions:
// the instance's open sessions when the caller matched them itself (run-session matches by its unit's
// session name too), in place of liveOf over live.
function holders(instance, { roleDir, live, prefix = null, roster = {}, staleMs, now = Date.now(), sessions } = {}) {
  const mine = sessions !== undefined ? sessions : liveOf(instance, { roleDir, live, prefix });
  if (!Array.isArray(mine)) return null;
  const e = roster && roster[instance];
  const RO = require('./roster.js');
  return mine.map((s) => {
    if (s.status !== 'idle') return { session: s, kind: 'busy' };
    const own = Boolean(e) && Boolean(s.sessionId) && (e.session_id === s.sessionId || e.remote_session_id === s.sessionId);
    return { session: s, kind: (own && RO.isLive(e, { now, staleMs })) || (e && e.unread) ? 'live' : 'stale' };
  });
}

// The one stale holder that blocks a start: the instance's only open session, idle and not live on the
// roster; null for anything else (none, two or more, busy, live, or a list that could not be read).
function staleHolder(instance, o) {
  const h = holders(instance, o);
  return h && h.length === 1 && h[0].kind === 'stale' ? h[0].session : null;
}

// The window a roster entry must have been seen within for its idle session to keep its place: the
// team's quiet time, stall_hours (an owner-set goal field, 2 hours by default; lib/goal.js), read, never
// fixed here, so the owner's change to it applies.
function staleMsOf(root) {
  let h = null;
  try { h = Number(require('./goal.js').value(root, 'stall_hours')); } catch (err) { h = null; }
  return (Number.isFinite(h) && h > 0 ? h : 2) * 3600 * 1000;
}

// Said to the owner before a stale holder is stopped: what a replace loses (bead eer).
const lostWarning = (instance) => `Messages sent to ${instance} that it has not read yet are lost when it is replaced; the new session starts without them.`;

module.exports = { liveOf, described, inside, holders, staleHolder, staleMsOf, lostWarning };
