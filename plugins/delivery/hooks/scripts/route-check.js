#!/usr/bin/env node
// hooks/scripts/route-check.js — the Chief of Staff's messages against the routing table (R-06).
// PostToolUse, matcher SendMessage|mcp__ccd_session_mgmt__send_message. In the Vault the Chief of Staff
// sent 65 messages to the Product Manager and 9 to the Delivery Manager, who owned acceptance and merging.
// After a sent message, each of today's plan items it carries (its reference) gets a sent row in the plan
// record (lib/daily-plan.js), and one sent to a role other than its owner is a warning in the ledger and
// a line of context: warn only, never a block. A send that fails because its target is not running is
// kept for the target in any role (keepUndelivered). Exit 0 always.
const TOOLS = new Set(['SendMessage', 'mcp__ccd_session_mgmt__send_message']);

// A send to a role whose session is not running is kept for it (lib/inbox.js), for every role: the
// watchdog wakes the target with it, and the sender is told so, instead of losing the message. A name
// that is no role on the team is not kept (no session would ever read it) and the sender is told whom
// it can reach; a role never started is kept, and the sender is told the watchdog cannot wake it.
function keepUndelivered(input, valid, now) {
  const IB = require('../../scripts/lib/inbox.js');
  const named = IB.unreachableTarget(input.tool_response);
  if (!named) return null;
  const host = valid.role && valid.role.host;
  const r = IB.resolveTarget(valid.team, named, host);
  // a role retired in team.json: somebody else answers for it, and the message is kept under its own name, where the
  // watchdog's pass finds it for whoever does (lib/watchdog.js stalls, lib/inbox.js forwardServed)
  const st = r.unknown ? IB.standIn(valid.team, named) : null;
  if (r.unknown && !(st && !st.none)) {
    const what = named === 'steward' ? `"steward" is a duty, not a session, and no role on host ${host || 'this host'} has it` : st ? `${st.instance} is retired and no live role answers for it` : `${named} is not a role on this team`;
    return `${what}, so the message was not kept: nobody would read it. Send it to one of: ${r.names.join(', ')}. A blocker nobody on the team can clear goes on its bead (bd update <id> --append-notes "Blocked: ...").`;
  }
  const ti = input.tool_input || {};
  const root = valid.marker.project_root;
  IB.queue(root, { to: st ? st.instance : r.to, from: valid.marker.instance, summary: ti.summary, message: ti.message, at: now });
  const label = r.via === 'steward' ? `${r.to} (this host's steward)` : r.to;
  // a message over the inbox's bound is kept only in part (rv-224): the sender is told, so it can send the rest
  const size = String(ti.message || '').length;
  const part = size > IB.MAX_TEXT ? ` Only its first ${IB.MAX_TEXT} of ${size} characters were kept: send the rest in another message, or put it in a file and name the file.` : '';
  if (st && st.served) return `${IB.retiredWord(st)}: the message is kept, and the watchdog hands it to that Chief of Staff at its next run.${part} Carry on; do not ask the operator to pass it on (team rule 0).`;
  const reader = st ? st.to : r.to;
  let started = true;
  try { started = Boolean(require('../../scripts/lib/roster.js').readRoster(root).instances[reader]); } catch (err) { /* unreadable: assume started */ }
  if (st && started) return `${IB.retiredWord(st)}: the message is kept, and the watchdog wakes ${st.to} with it at its next run.${part} Carry on; do not ask the operator to pass it on (team rule 0).`;
  if (!started) return `${st ? `${IB.retiredWord(st)}. ${st.to}` : label} has never been started on this team, so the message is kept for it but the watchdog cannot wake it: nobody reads it until ${reader} is started (start.js prints its command). Do not wait on it; record the blocker on its bead (bd update <id> --append-notes "Blocked: ...") and carry on.`;
  return `${label} is not running, so the message is kept for it: the watchdog wakes ${r.to} with it at its next run.${part} Carry on; do not ask the operator to pass it on (team rule 0).`;
}

// { context } or null. Never throws.
function check(input, { now } = {}) {
  try {
    if (!input || !TOOLS.has(input.tool_name)) return null;
    const { findRoleMarker, validMarker } = require('./role-context.js');
    const valid = validMarker(findRoleMarker(input.cwd));
    if (!valid || !valid.role) return null;
    const kept = keepUndelivered(input, valid, now);
    if (kept) return { context: kept };
    if (valid.role.id !== 'chief-of-staff') return null;
    const ti = input.tool_input || {};
    const r = require('../../scripts/lib/daily-plan.js').noteSent(valid.marker.project_root, { team: valid.team, to: ti.to || ti.session_id, message: ti.message, now, by: valid.marker.instance });
    if (!r.misroutes.length) return null;
    const m = r.misroutes[0];
    return { context: `Misrouted (recorded as a warning): ${m.detail}.\nSend it to ${m.item.instance}, with its reference [${m.item.ref}].` };
  } catch (err) { return null; }
}

module.exports = { check, TOOLS };

if (require.main === module) {
  try {
    const d = check(require('./role-context.js').readHookInput());
    if (d) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: d.context } }));
  } catch (err) { /* observe only */ }
  process.exit(0);
}
