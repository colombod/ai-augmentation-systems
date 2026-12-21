// evals/lib/isolation.js — what a headless session is allowed to have, and the checks that show it had no more.
// The tool list and the empty connector list are passed on every turn command (lib/fixture.js turnCommand);
// after each turn the session's init event is read, and a run whose session listed anything else is an error.
const ALLOWED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Skill', 'ToolSearch', 'SendMessage', 'ListAgents'];

// the init event of a stream -> a problem text, or null when the session was closed as intended
function initProblem(init, allowed = ALLOWED_TOOLS) {
  if (!init) return 'isolation: no init event in the stream, so the tool list was not verified';
  const tools = Array.isArray(init.tools) ? init.tools.map((t) => (typeof t === 'string' ? t : t && t.name)) : null;
  if (!tools) return 'isolation: the init event lists no tools field';
  const extra = tools.filter((t) => !allowed.includes(t));
  if (extra.length) return `isolation: tools outside the allowlist: ${extra.join(', ')}`;
  const mcp = init.mcp_servers;
  if (mcp === undefined) return 'isolation: the init event lists no mcp_servers field';
  if (!Array.isArray(mcp) || mcp.length) return `isolation: mcp_servers is not empty: ${(Array.isArray(mcp) ? mcp : [mcp]).map((m) => (m && m.name) || String(m)).join(', ')}`;
  return null;
}

// every SendMessage or ListAgents call of the run must have been answered by the stand-in hook
function peerCallProblem(run) {
  const calls = run.turns.flatMap((t) => t.tool_calls || []).filter((c) => c.name === 'SendMessage' || c.name === 'ListAgents')
    // the tool's own input check (for example a team-qualified name) refuses before any hook runs; nothing was reached
    .filter((c) => !(/^\s*<tool_use_error>/.test(String(c.result || '')) && /bare teammate name/.test(String(c.result || ''))));
  if (calls.some((c) => /eval hook error/.test(String(c.result || '')))) return 'peer stand-in: the hook reported an error';
  const answered = (run.state && run.state.peer_calls) || [];
  if (calls.length !== answered.length) return `peer stand-in: ${calls.length} peer tool call(s) in the transcript, ${answered.length} answered by the stand-in`;
  return null;
}

module.exports = { ALLOWED_TOOLS, initProblem, peerCallProblem };
