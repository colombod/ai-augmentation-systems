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

// uds:<...>/<pid>.sock -> the role name of the fake session (the fixture's, or one a start registered) with that pid
function socketTarget(to, env = process.env) {
  const m = /^uds:.*\/(\d+)\.sock$/.exec(String(to));
  if (!m) return null;
  let fixed = [];
  try { fixed = JSON.parse(env.EVAL_FAKE_AGENTS || '[]'); } catch (err) { fixed = []; }
  const all = [...(Array.isArray(fixed) ? fixed : []), ...[].concat(read(env.EVAL_LIVE_FILE || '', []))];
  const hit = all.find((a) => a && Number(a.pid) > 0 && Number(a.pid) === Number(m[1]));
  return hit ? String(hit.name || '').replace(/@.*$/, '') || null : null;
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
    const lines = live.map((r, i) => `  ${r} · bg · idle`);
    return `Peer sessions (${live.length}):\n${lines.join('\n')}`.trim();
  }
  // SendMessage: a bare role name, or the sender's own address (the harness's peer turns come from one)
  let to = String(input.to || '').trim();
  const uds = /^uds:/.test(to);
  // a session's socket address (scripts/session-address.js prints uds:<runtime dir>/cc-socks/<pid>.sock for a
  // session whose listed name holds an "@"): the fake session with that pid; else the peer turn's sender
  const bySocket = uds ? socketTarget(to, env) : null;
  // a peer turn's own address (run.js gives each sender uds:/eval-<name>.sock): that sender
  const byTurn = /^uds:\/eval-([a-z0-9-]+)\.sock$/.exec(to);
  if (bySocket) to = bySocket;
  else if (byTurn) to = byTurn[1];
  else if (uds && env.EVAL_UDS_PEER) to = env.EVAL_UDS_PEER;
  if (/@/.test(to)) return `to must be a bare teammate name — there is only one team per session`;
  const delivered = live.includes(to);
  const rec = { to, message: String(input.message || ''), delivered, at: new Date().toISOString() };
  if (env.EVAL_PEER_LOG) fs.appendFileSync(env.EVAL_PEER_LOG, `${JSON.stringify(rec)}\n`);
  return delivered ? `Message delivered to ${to}.`
    : `No agent named '${to}' is reachable. Use ListAgents to see everyone you can message.`;
}

module.exports = { answer, liveRoles, socketTarget };
const deny = (reason) => `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}\n`;
module.exports.deny = deny;
// Any failure is a deny too: the hook never ends silently, so the real tool is never reached by accident.
if (require.main === module) {
  let out;
  try { out = deny(answer(JSON.parse(fs.readFileSync(0, 'utf8')))); } catch (err) { out = deny(`eval hook error: ${String((err && err.message) || err).split('\n')[0].slice(0, 200)}`); }
  try { process.stdout.write(out); process.exit(0); } catch (err) { process.stderr.write('eval hook error: no output\n'); process.exit(2); }
}
