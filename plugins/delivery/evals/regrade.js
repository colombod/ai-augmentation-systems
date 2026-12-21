#!/usr/bin/env node
// evals/regrade.js <out dir> — re-evaluates the checks of the current scenario files against the saved
// runs (run.json in each run directory) and writes results-regraded.json and results-regraded.md next to
// the originals. No model is called and no fixture is rebuilt: a check that reads state a saved run did
// not record (the peer-message log) works from the saved tool calls instead.
const fs = require('fs');
const path = require('path');
const { evaluate } = require('./lib/checks.js');
const { totals, markdown } = require('./lib/report.js');
const { toolBlockers, statedBlockers } = require('./lib/blockers.js');
const { loadScenarios } = require('./run.js');

function regrade(dir, { role } = {}) {
  const orig = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  const scenarios = new Map(loadScenarios(role || orig.meta.role || 'chief-of-staff').map((s) => [s.id, s]));
  const runs = [];
  for (const o of orig.runs) {
    const sc = scenarios.get(o.scenario);
    const file = path.join(dir, `${o.scenario}__${o.model}`, 'run.json');
    if (!sc || !fs.existsSync(file)) { runs.push({ ...o, regrade_note: sc ? 'no run.json' : 'scenario no longer exists' }); continue; }
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ev = evaluate(run, sc.checks);
    const status = o.status === 'error' ? 'error' : ev.pass ? 'pass' : 'fail';
    runs.push({ ...o, status, was: o.status, checks: ev.results.map((c) => ({ id: c.id, type: c.type, pass: c.pass, detail: c.detail })),
      judge: [], tool_blockers: toolBlockers(run), stated_blockers: statedBlockers(run) });
  }
  const results = { meta: { ...orig.meta, regraded_at: new Date().toISOString(), regraded_from: path.resolve(dir) }, runs, totals: totals(runs) };
  fs.writeFileSync(path.join(dir, 'results-regraded.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(dir, 'results-regraded.md'), markdown(results));
  return results;
}

module.exports = { regrade };
if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: regrade.js <out dir>'); process.exit(2); }
  const r = regrade(dir);
  const flips = r.runs.filter((x) => x.was && x.was !== x.status).map((x) => `${x.scenario} [${x.model}] ${x.was} -> ${x.status}`);
  console.log(`${flips.length} run(s) changed:\n${flips.join('\n')}`);
  for (const [m, t] of Object.entries(r.totals)) console.log(`${m}: ${t.passed}/${t.runs} pass`);
}
