#!/usr/bin/env node
// evals/compare.js <baseline dir> <new dir> — what flipped between two result sets, and the change in
// pass rate and cost per pass. Keep a change to a brief, skill or tool only when the pass rate rises and
// the cost per pass does not.
const fs = require('fs');
const path = require('path');
const { totals, usd, pct } = require('./lib/report.js');

const load = (dir) => {
  const f = fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? path.join(dir, 'results.json') : dir;
  return JSON.parse(fs.readFileSync(f, 'utf8'));
};
const key = (r) => `${r.scenario}\u0000${r.model}`;

function compare(a, b) {
  const A = new Map(a.runs.map((r) => [key(r), r]));
  const B = new Map(b.runs.map((r) => [key(r), r]));
  const flips = { pass_to_fail: [], fail_to_pass: [], check_flips: [], only_in_baseline: [], only_in_new: [] };
  for (const [k, ra] of A) {
    const rb = B.get(k);
    if (!rb) { flips.only_in_baseline.push({ scenario: ra.scenario, model: ra.model }); continue; }
    if (ra.status === 'pass' && rb.status !== 'pass') flips.pass_to_fail.push({ scenario: ra.scenario, model: ra.model, now: rb.status });
    if (ra.status !== 'pass' && rb.status === 'pass') flips.fail_to_pass.push({ scenario: ra.scenario, model: ra.model, was: ra.status });
    const ca = new Map((ra.checks || []).map((c) => [c.id, c.pass]));
    for (const c of rb.checks || []) if (ca.has(c.id) && ca.get(c.id) !== c.pass) flips.check_flips.push({ scenario: ra.scenario, model: ra.model, check: c.id, from: ca.get(c.id) ? 'pass' : 'fail', to: c.pass ? 'pass' : 'fail' });
  }
  for (const [k, rb] of B) if (!A.has(k)) flips.only_in_new.push({ scenario: rb.scenario, model: rb.model });
  const ta = totals(a.runs);
  const tb = totals(b.runs);
  const tiers = {};
  for (const m of new Set([...Object.keys(ta), ...Object.keys(tb)])) {
    const x = ta[m] || null;
    const y = tb[m] || null;
    const dRate = x && y && x.pass_rate !== null && y.pass_rate !== null ? y.pass_rate - x.pass_rate : null;
    const dCpp = x && y && x.cost_per_pass !== null && y.cost_per_pass !== null ? y.cost_per_pass - x.cost_per_pass : null;
    tiers[m] = { baseline: x, new: y, pass_rate_change: dRate, cost_per_pass_change: dCpp,
      keep: dRate !== null && dRate > 0 && (dCpp === null || dCpp <= 0) };
  }
  return { flips, tiers };
}

function render(c) {
  const out = [];
  const f = c.flips;
  out.push('Pass -> fail:'); for (const x of f.pass_to_fail) out.push(`  ${x.scenario} [${x.model}] now ${x.now}`); if (!f.pass_to_fail.length) out.push('  none');
  out.push('Fail -> pass:'); for (const x of f.fail_to_pass) out.push(`  ${x.scenario} [${x.model}] was ${x.was}`); if (!f.fail_to_pass.length) out.push('  none');
  out.push('Check flips:'); for (const x of f.check_flips) out.push(`  ${x.scenario} [${x.model}] ${x.check}: ${x.from} -> ${x.to}`); if (!f.check_flips.length) out.push('  none');
  if (f.only_in_baseline.length || f.only_in_new.length) out.push(`Not in both: ${f.only_in_baseline.length} only in baseline, ${f.only_in_new.length} only in new`);
  out.push('Per tier:');
  for (const [m, t] of Object.entries(c.tiers)) {
    const d = (x, fmt) => (x === null ? 'n/a' : `${x >= 0 ? '+' : ''}${fmt(x)}`);
    out.push(`  ${m}: pass rate ${t.baseline ? pct(t.baseline.pass_rate) : '-'} -> ${t.new ? pct(t.new.pass_rate) : '-'} (${d(t.pass_rate_change, (x) => `${Math.round(x * 100)} pts`)}); cost per pass ${t.baseline ? usd(t.baseline.cost_per_pass) : '-'} -> ${t.new ? usd(t.new.cost_per_pass) : '-'} (${d(t.cost_per_pass_change, (x) => x.toFixed(3))}); ${t.keep ? 'keep the change' : 'do not keep on this evidence'}`);
  }
  return out.join('\n');
}

module.exports = { compare, render };
if (require.main === module) {
  const [a, b] = process.argv.slice(2);
  if (!a || !b) { console.error('usage: compare.js <baseline dir> <new dir>'); process.exit(2); }
  console.log(render(compare(load(a), load(b))));
}
