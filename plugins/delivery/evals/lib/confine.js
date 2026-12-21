#!/usr/bin/env node
// evals/lib/confine.js — a PreToolUse hook the runner adds to the scratch role folder's settings only, for the file
// tools (Edit, Write, NotebookEdit). A builder scenario edits a scratch product checkout; nothing outside the
// fixture's scratch directory (EVAL_CONFINE_DIR) may be written with a file tool. A path inside is left to the
// role's own permission rules (the hook says nothing); a path outside, a link that leads outside, or any error is
// denied. Bash is not confined by this hook (README, residual limits).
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
  return real === top || real.startsWith(`${top}${path.sep}`) ? null : `eval harness: file tools are confined to the scratch fixture; ${file} is outside it`;
}

module.exports = { problem, realish };
if (require.main === module) {
  let why;
  try { why = problem(JSON.parse(fs.readFileSync(0, 'utf8'))); } catch (err) { why = `eval hook error: ${String((err && err.message) || err).split('\n')[0].slice(0, 200)}`; }
  if (why) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } })}\n`);
  process.exit(0);
}
