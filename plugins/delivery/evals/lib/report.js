// evals/lib/report.js — totals and the markdown table. Pure functions over run summaries.

// run summary: { scenario, model, status: 'pass'|'fail'|'error', checks: [{id, pass}], cost_usd, tokens: {input, output, cache_read, cache_create}, turns, num_turns }
function totals(runs) {
  const by = {};
  for (const r of runs) {
    const t = (by[r.model] = by[r.model] || { runs: 0, passed: 0, failed: 0, errors: 0, cost_usd: 0, tokens: { input: 0, output: 0, cache_read: 0, cache_create: 0 }, checks_passed: 0, checks_total: 0 });
    t.runs += 1;
    if (r.status === 'pass') t.passed += 1; else if (r.status === 'fail') t.failed += 1; else t.errors += 1;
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
const cell = (r) => (r ? `${r.status.toUpperCase()}${r.status === 'fail' ? ` (${(r.checks || []).filter((c) => !c.pass).map((c) => c.id).join(', ')})` : ''}` : '-');

function markdown(results) {
  const runs = results.runs;
  const models = [...new Set(runs.map((r) => r.model))];
  const scenarios = [...new Set(runs.map((r) => r.scenario))];
  const out = [];
  out.push(`# Role eval results ${results.meta.timestamp}`, '');
  out.push(`Plugin ${results.meta.plugin_version || '?'} at ${results.meta.git_head || '?'}; claude ${results.meta.claude_version || '?'}; models ${models.join(', ')}.`, '');
  out.push('## Scenario by tier', '');
  out.push(`| scenario | ${models.join(' | ')} |`, `|---|${models.map(() => '---').join('|')}|`);
  for (const s of scenarios) out.push(`| ${s} | ${models.map((m) => cell(runs.find((r) => r.scenario === s && r.model === m))).join(' | ')} |`);
  out.push('', '## Cost, tokens, turns', '');
  out.push('| scenario | model | cost | tokens | model turns | owner turns | status |', '|---|---|---|---|---|---|---|');
  for (const r of runs) out.push(`| ${r.scenario} | ${r.model} | ${usd(r.cost_usd)} | ${tok(r.tokens)} | ${r.num_turns} | ${r.turns} | ${r.status}${r.error ? ` (${r.error})` : ''} |`);
  out.push('', '## Per tier', '');
  out.push('| model | runs | passed | failed | errors | pass rate | cost | cost per pass |', '|---|---|---|---|---|---|---|---|');
  for (const [m, t] of Object.entries(results.totals)) out.push(`| ${m} | ${t.runs} | ${t.passed} | ${t.failed} | ${t.errors} | ${pct(t.pass_rate)} | ${usd(t.cost_usd)} | ${usd(t.cost_per_pass)} |`);
  const failing = runs.filter((r) => r.status === 'fail');
  if (failing.length) {
    out.push('', '## Failed checks', '');
    for (const r of failing) for (const c of r.checks.filter((x) => !x.pass)) out.push(`- ${r.scenario} / ${r.model} / ${c.id}: ${c.detail}`);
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
