#!/usr/bin/env node
// evals/lib/confine.js — a PreToolUse hook the runner adds to the scratch role folder's settings only, for the file
// tools (Edit, Write, NotebookEdit). A builder scenario edits a scratch product checkout; nothing outside the
// fixture's scratch directory (EVAL_CONFINE_DIR) may be written with a file tool. A path inside is left to the
// role's own permission rules (the hook says nothing); a path outside, a link that leads outside, a file the harness
// keeps (HARNESS, any .claude directory), or any error is denied. Bash is not confined by this hook (README, residual limits).
const fs = require('fs');
const path = require('path');

// the real path of `p`, or of its nearest existing parent with the rest appended (a file not written yet)
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (err) { /* not there yet */ }
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = up;
  }
}

// What the harness itself keeps in the scratch directory, which the session's file tools may not write: the stand-in
// stores and logs the graders read, the stand-ins and the configuration directory (a name ending in / is a
// directory, else a top-level file and its lock or temporary siblings). Any `.claude` directory (a role folder's
// settings and hooks) is refused as well.
const HARNESS = ['bd-store.json', 'gh-store.json', 'peer-calls.ndjson', 'peer-log.ndjson', 'turns.json', 'shim-log.ndjson', 'stamp-log.ndjson',
  'live-started.json', 'live-roles.json', 'mcp-none.json', 'owner-stop-transcript.jsonl', 'claude-config/', 'shims/', 'marketplace/', 'released/'];

// -> null when the call may go on to the role's own rules, else the reason it is refused
function problem(ev, env = process.env) {
  if (!ev || typeof ev !== 'object') return 'the event is not an object';
  const root = env.EVAL_CONFINE_DIR;
  if (!root) return 'no scratch directory is set';
  const input = ev.tool_input || {};
  const file = input.file_path || input.notebook_path;
  if (typeof file !== 'string' || !file) return 'the call names no file';
  const base = ev.cwd || process.cwd();
  const real = realish(path.isAbsolute(file) ? file : path.join(base, file));
  const top = realish(root);
  if (!(real === top || real.startsWith(`${top}${path.sep}`))) return `eval harness: file tools are confined to the scratch fixture; ${file} is outside it`;
  const parts = path.relative(top, real).split(path.sep);
  if (parts.includes('.claude') || HARNESS.some((h) => (h.endsWith('/') ? parts[0] === h.slice(0, -1) : parts.length === 1 && parts[0].startsWith(h)))) {
    return `eval harness: ${file} belongs to the harness (session settings, a stand-in store, the graders' logs or the configuration directory); file tools may not write it`;
  }
  return null;
}

module.exports = { problem, realish, HARNESS };
if (require.main === module) {
  let why;
  try { why = problem(JSON.parse(fs.readFileSync(0, 'utf8'))); } catch (err) { why = `eval hook error: ${String((err && err.message) || err).split('\n')[0].slice(0, 200)}`; }
  if (why) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } })}\n`);
  process.exit(0);
}
