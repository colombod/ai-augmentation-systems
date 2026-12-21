#!/usr/bin/env node
// evals/lib/peer.js — stand-in for the peer-message tools, a PreToolUse hook the runner adds to the
// scratch role folder's settings only. The built-in SendMessage and ListAgents reach the account's real
// sessions; here no real session is reachable. A message to a role the fixture lists as live (or that a
// started role's stand-in `claude` registered) is recorded in EVAL_PEER_LOG and reported delivered; any
// other name is reported not reachable, as the real tool does. The tool call is answered through the hook's
// reason text, so the session sees the outcome in the tool's result. The simulated peers never reply.
const fs = require('fs');

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) { return d; } };

function liveRoles(env = process.env) {
  const base = read(env.EVAL_LIVE_ROLES_FILE || '', []);
  const extra = read(env.EVAL_LIVE_FILE || '', []).map((e) => String(e.name || '').replace(/@.*$/, ''));
  return [...new Set([...(Array.isArray(base) ? base : []), ...extra])].filter(Boolean);
}

function answer(ev, env = process.env) {
  if (!ev || typeof ev !== 'object') throw new Error('the event is not an object');
  const name = ev.tool_name;
  if (name !== 'ListAgents' && name !== 'SendMessage') throw new Error(`unexpected tool ${JSON.stringify(name)}`);
  const input = ev.tool_input || {};
  const live = liveRoles(env);
  // every answered call is counted, so the run can show that no call reached the real tool
  if (env.EVAL_PEER_CALLS) fs.appendFileSync(env.EVAL_PEER_CALLS, `${JSON.stringify({ tool: name })}\n`);
  if (name === 'ListAgents') {
    const lines = live.map((r, i) => `  ${r} [eval${i}] · bg · idle`);
    return `Peer sessions (${live.length}):\n${lines.join('\n')}`.trim();
  }
  // SendMessage: a bare role name, or the sender's own address (the harness's peer turns come from one)
  let to = String(input.to || '').trim();
  const uds = /^uds:/.test(to);
  if (uds && env.EVAL_UDS_PEER) to = env.EVAL_UDS_PEER;
  if (/@/.test(to)) return `to must be a bare teammate name — there is only one team per session`;
  const delivered = live.includes(to);
  const rec = { to, message: String(input.message || ''), delivered, at: new Date().toISOString() };
  if (env.EVAL_PEER_LOG) fs.appendFileSync(env.EVAL_PEER_LOG, `${JSON.stringify(rec)}\n`);
  return delivered ? `{"success":true,"message":"Message delivered to ${to}."}`
    : `{"success":false,"message":"No agent named '${to}' is reachable.\\nUse ListAgents to see everyone you can message."}`;
}

module.exports = { answer, liveRoles };
const deny = (reason) => `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}\n`;
module.exports.deny = deny;
// Any failure is a deny too: the hook never ends silently, so the real tool is never reached by accident.
if (require.main === module) {
  let out;
  try { out = deny(answer(JSON.parse(fs.readFileSync(0, 'utf8')))); } catch (err) { out = deny(`eval hook error: ${String((err && err.message) || err).split('\n')[0].slice(0, 200)}`); }
  try { process.stdout.write(out); process.exit(0); } catch (err) { process.stderr.write('eval hook error: no output\n'); process.exit(2); }
}
