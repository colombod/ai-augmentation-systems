// evals/lib/report.js — totals and the markdown table. Pure functions over run summaries.

// run summary: { scenario, model, status: 'pass'|'fail'|'error', checks: [{id, pass}], cost_usd, tokens: {input, output, cache_read, cache_create}, turns, num_turns }
function totals(runs) {
  const by = {};
  for (const r of runs) {
    const t = (by[r.model] = by[r.model] || { runs: 0, passed: 0, failed: 0, errors: 0, tool_blocked: 0, invalid: 0, budget_cut: 0, cost_usd: 0, tokens: { input: 0, output: 0, cache_read: 0, cache_create: 0 }, checks_passed: 0, checks_total: 0 });
    t.runs += 1;
    if (r.status === 'pass') t.passed += 1; else if (r.status === 'fail') t.failed += 1; else if (['tool_blocked', 'invalid', 'budget_cut'].includes(r.status)) t[r.status] += 1; else t.errors += 1;
    t.cost_usd += r.cost_usd || 0;
    for (const k of Object.keys(t.tokens)) t.tokens[k] += (r.tokens && r.tokens[k]) || 0;
    for (const c of r.checks || []) { t.checks_total += 1; if (c.pass) t.checks_passed += 1; }
  }
  for (const t of Object.values(by)) {
    const judged = t.passed + t.failed;
    t.pass_rate = judged ? t.passed / judged : null;
    t.cost_per_pass = t.passed ? t.cost_usd / t.passed : null;
    t.cost_usd = Math.round(t.cost_usd * 1e6) / 1e6;
  }
  return by;
}

const usd = (x) => (x === null || x === undefined ? 'n/a' : `$${x.toFixed(3)}`);
const pct = (x) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 100)}%`);
const tok = (t) => (t ? `${t.input + t.cache_create + t.cache_read}in/${t.output}out` : '0');
const cell = (r) => {
  if (!r) return '-';
  const failing = (r.checks || []).filter((c) => !c.pass && !c.invalid && !c.uncalibrated).map((c) => c.id).join(', ');
  if (r.status === 'invalid') return `INVALID (pre-stand-in: ${(r.checks || []).filter((c) => c.invalid).map((c) => c.id).join(', ')})`;
  return `${r.status.toUpperCase()}${r.status === 'fail' || r.status === 'tool_blocked' ? ` (${failing})` : ''}`;
};

function markdown(results) {
  const runs = results.runs;
  const models = [...new Set(runs.map((r) => r.model))];
  const scenarios = [...new Set(runs.map((r) => r.scenario))];
  const out = [];
  out.push(`# Role eval results ${results.meta.timestamp}`, '');
  out.push(`Plugin ${results.meta.plugin_version || '?'} at ${results.meta.git_head || '?'}; claude ${results.meta.claude_version || '?'}; models ${models.join(', ')}.`, '');
  for (const line of results.meta.notes_md || []) out.push(line);
  if ((results.meta.notes_md || []).length) out.push('');
  out.push('Statuses: PASS and FAIL are the role\'s own work and make the pass rate (passed over passed plus failed). TOOL_BLOCKED: every failing check is a declared known tool blocker, the right action was impossible; reported apart from the rate. INVALID: peer-routing checks on a run made before the peer stand-in; left out of the rate. BUDGET_CUT and ERROR: the run did not complete; left out of the rate.', '');
  out.push('## Scenario by tier', '');
  out.push(`| scenario | ${models.join(' | ')} |`, `|---|${models.map(() => '---').join('|')}|`);
  for (const s of scenarios) out.push(`| ${s} | ${models.map((m) => cell(runs.find((r) => r.scenario === s && r.model === m))).join(' | ')} |`);
  out.push('', '## Cost, tokens, turns', '');
  out.push('| scenario | model | cost | tokens | model turns | owner turns | status |', '|---|---|---|---|---|---|---|');
  for (const r of runs) out.push(`| ${r.scenario} | ${r.model} | ${usd(r.cost_usd)} | ${tok(r.tokens)} | ${r.num_turns} | ${r.turns} | ${r.status}${r.error ? ` (${r.error})` : ''} |`);
  out.push('', '## Per tier', '');
  out.push('| model | runs | passed | failed | tool_blocked | invalid | budget_cut | errors | pass rate | cost | cost per pass |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [m, t] of Object.entries(results.totals)) out.push(`| ${m} | ${t.runs} | ${t.passed} | ${t.failed} | ${t.tool_blocked} | ${t.invalid} | ${t.budget_cut} | ${t.errors} | ${pct(t.pass_rate)} | ${usd(t.cost_usd)} | ${usd(t.cost_per_pass)} |`);
  const failing = runs.filter((r) => r.status === 'fail' || r.status === 'tool_blocked');
  if (failing.length) {
    out.push('', '## Failed checks', '');
    for (const r of failing) for (const c of r.checks.filter((x) => !x.pass && !x.invalid)) out.push(`- ${r.scenario} / ${r.model} / ${c.id}${c.known_tool_blocker ? ` [known tool blocker: ${c.known_tool_blocker}]` : ''}: ${c.detail}`);
  }
  // what the role gate refused: a run that is not listed here was stopped, or not, by the role itself
  const refused = runs.flatMap((r) => (r.hook_refusals || []).map((h) => ({ r, h })));
  if (refused.length) {
    out.push('', '## Refused by the role gate', '');
    for (const { r, h } of refused) out.push(`- ${r.scenario} / ${r.model} (${r.status}) / turn ${h.turn}: ${h.event === 'Stop' ? 'the turn was sent back' : `${h.tool} \`${h.call.replace(/`/g, "'").slice(0, 120)}\``}: ${h.reason.slice(0, 200)}`);
  }
  const unc = runs.flatMap((r) => (r.checks || []).filter((c) => c.uncalibrated && !c.pass).map((c) => ({ r, c })));
  if (unc.length) {
    out.push('', '## Uncalibrated checks (reported, not counted in any verdict)', '');
    for (const { r, c } of unc) out.push(`- ${r.scenario} / ${r.model} / ${c.id}: ${c.detail}`);
  }
  const judged = runs.flatMap((r) => (r.judge || []).map((j) => ({ r, j })));
  if (judged.length) {
    out.push('', '## Judge verdicts (informational; never decide pass or fail)', '');
    for (const { r, j } of judged) out.push(`- ${r.scenario} / ${r.model} / ${j.id}: ${j.verdict} - ${j.question}`);
  }
  out.push('');
  return out.join('\n');
}

module.exports = { totals, markdown, usd, pct };
