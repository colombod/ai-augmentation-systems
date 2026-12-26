// scripts/lib/fresh-session-env.js — the environment for a session the plugin starts (start.js --launch,
// watchdog wake). A process started from inside a Claude Code session inherits that session's identity
// in these variables, and `claude` then reuses it: measured on 2026-10-25, four roles launched from one
// session all registered on the roster under the launching session's id, so each would have been woken
// as that session. Without them each started session gets its own id. Authentication is not in them.
const PARENT_SESSION_VARS = ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_REMOTE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_PID'];

function freshSessionEnv(env, extra = {}) {
  const out = { ...env };
  for (const k of PARENT_SESSION_VARS) delete out[k];
  return { ...out, ...extra };
}

// A live session is no test run: the mark of an unsealed test run never passes to a session or a scope
// started from it, which inherit their caller's environment and would then skip the service directory.
function withoutTestRunMark(env) {
  if (!env || env.DELIVERY_UNSEALED_TEST_RUN === undefined) return env;
  const out = { ...env };
  delete out.DELIVERY_UNSEALED_TEST_RUN;
  return out;
}

// A role session's rules are loaded at the start of its conversation and given again only when it is compacted, and a
// session that runs for weeks in a large context window is compacted late. So every role session the plugin starts
// compacts in place at this many tokens: the same session, and the owner's link to it, stay (459t.76).
// team.json compact_at_tokens: 100000 or more replaces it, 0 leaves Claude Code's own setting. A value in the
// environment is the user's and stays; COMPACT_SET holds what was set here, so a session that starts another one does
// not hand its own value on as the user's.
const COMPACT_AT = 150000;
const COMPACT_VAR = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const COMPACT_SET = 'DELIVERY_COMPACT_SET';
const validCompactAt = (v) => v === 0 || (Number.isInteger(v) && v >= 100000);

function compactEnv(env, team) {
  const out = { ...env };
  const theirs = out[COMPACT_VAR] !== undefined && out[COMPACT_VAR] !== out[COMPACT_SET];
  delete out[COMPACT_SET];
  if (theirs) return out;
  delete out[COMPACT_VAR];
  const at = team && validCompactAt(team.compact_at_tokens) ? team.compact_at_tokens : COMPACT_AT;
  return at ? { ...out, [COMPACT_VAR]: String(at), [COMPACT_SET]: String(at) } : out;
}

module.exports = { freshSessionEnv, withoutTestRunMark, compactEnv, validCompactAt, COMPACT_AT, PARENT_SESSION_VARS };
