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
// gets this window and compacts in place: the same session, and the owner's link to it, stay (459t.76).
// Claude Code compacts about 33k tokens BELOW the window (220000 fires near 187k), and a Chief of Staff holds 88-95k
// right after a compaction: a smaller window would compact again and again, hence the minimum.
// team.json compact_at_tokens: COMPACT_MIN or more replaces the default, 0 takes the variable out, one inherited from the session
// that starts this one too, so Claude Code's own setting holds.
const COMPACT_AT = 220000;
const COMPACT_MIN = 180000;
const validCompactAt = (v) => v === 0 || (Number.isInteger(v) && v >= COMPACT_MIN);

function compactEnv(env, team) {
  const at = team && validCompactAt(team.compact_at_tokens) ? team.compact_at_tokens : COMPACT_AT;
  const out = { ...env };
  if (at) out.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(at); else delete out.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  return out;
}

module.exports = { freshSessionEnv, withoutTestRunMark, compactEnv, validCompactAt, COMPACT_AT, COMPACT_MIN, PARENT_SESSION_VARS };
