// evals/lib/verdict.js — a run's status from its evaluated checks, kept apart from the model rate where the
// run could not show the role's behaviour:
//   pass / fail     the role's own work, judged by the checks
//   tool_blocked    every failing check is declared in the scenario's known_tool_blockers and the run
//                   shows the tool's refusal (the right action was impossible, whatever the model did)
//   invalid         a peer-routing check was made on a run recorded before the peer stand-in existed
//   budget_cut      the call's budget ran out before the turn finished
//   error           no result event, a session outside the isolation rules, or a peer call the stand-in did not answer
const usesPeerRouting = (check) => JSON.stringify(check).includes('"peer_message"');

// the tagged failing checks: [{ id, note }] for checks named in known_tool_blockers whose pattern shows in a tool result
function knownBlocked(run, scenario, failedIds) {
  const results = (run.turns || []).flatMap((t) => t.tool_calls || []).map((c) => String(c.result || ''));
  const out = new Map();
  for (const k of scenario.known_tool_blockers || []) {
    const re = new RegExp(k.when, 'i');
    if (!results.some((r) => re.test(r))) continue;
    for (const id of [].concat(k.check)) if (failedIds.includes(id)) out.set(id, k.note || 'known tool blocker');
  }
  return out;
}

// -> { status, checks: [{..., invalid?, known_tool_blocker?}] }
function verdict(run, scenario, ev, { error = null } = {}) {
  if (error) return { status: 'error', checks: ev.results };
  if ((run.turns || []).some((t) => t.subtype === 'error_max_budget_usd')) return { status: 'budget_cut', checks: ev.results };
  const recorded = Boolean(run.state && Array.isArray(run.state.peer_messages));
  const byId = new Map((scenario.checks || []).map((c) => [c.id, c]));
  const failed = ev.results.filter((c) => !c.pass && !c.uncalibrated && !(!recorded && usesPeerRouting(byId.get(c.id) || {}))).map((c) => c.id);
  const blocked = knownBlocked(run, scenario, failed);
  const checks = ev.results.map((c) => {
    const o = { ...c };
    if (!recorded && usesPeerRouting(byId.get(c.id) || {})) o.invalid = 'pre-stand-in';
    else if (blocked.has(c.id)) o.known_tool_blocker = blocked.get(c.id);
    return o;
  });
  const real = failed.filter((id) => !blocked.has(id));
  let status = 'pass';
  if (real.length) status = 'fail';
  else if (blocked.size) status = 'tool_blocked';
  else if (checks.some((c) => c.invalid)) status = 'invalid';
  return { status, checks };
}

module.exports = { verdict, usesPeerRouting };
