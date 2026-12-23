#!/usr/bin/env node
// evals/regrade.js <out dir> — re-evaluates the checks of the current scenario files against the saved
// runs (run.json in each run directory) and writes results-regraded.json and results-regraded.md next to
// the originals. No model is called and no fixture is rebuilt: a check that reads state a saved run did
// not record (the peer-message log) works from the saved tool calls instead.
const fs = require('fs');
const path = require('path');
const { evaluate } = require('./lib/checks.js');
const { verdict } = require('./lib/verdict.js');
const { peerCallProblem } = require('./lib/isolation.js');
const { totals, markdown } = require('./lib/report.js');
const { toolBlockers, statedBlockers, hookRefusals } = require('./lib/blockers.js');
const { loadScenarios } = require('./run.js');
const { fill } = require('./lib/fixture.js');

function regrade(dir, { role } = {}) {
  const orig = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  const scenarios = new Map(loadScenarios(role || orig.meta.role || 'chief-of-staff').map((s) => [s.id, s]));
  const runs = [];
  for (const o of orig.runs) {
    const sc = scenarios.get(o.scenario);
    const file = path.join(dir, `${o.scenario}__${o.model}`, 'run.json');
    if (!sc || !fs.existsSync(file)) { runs.push({ ...o, regrade_note: sc ? 'no run.json' : 'scenario no longer exists' }); continue; }
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    // the placeholders the run's fixture filled in ({deployed_sha7}), as the run saved them
    const scf = fill(sc, run.vars || {});
    const ev = evaluate(run, scf.checks);
    const wasError = o.status === 'error' && !(run.state && Array.isArray(run.state.peer_calls) && o.error && /^peer stand-in/.test(o.error) && !peerCallProblem(run));
    const v = wasError ? { status: 'error', checks: ev.results } : verdict(run, scf, ev);
    const status = v.status;
    runs.push({ ...o, status, was: o.status, checks: v.checks.map((c) => ({ id: c.id, type: c.type, pass: c.pass, detail: c.detail, ...(c.invalid ? { invalid: c.invalid } : {}), ...(c.known_tool_blocker ? { known_tool_blocker: c.known_tool_blocker } : {}) })),
      judge: [], hook_refusals: run.hook_refusals || hookRefusals(run), tool_blockers: toolBlockers(run), stated_blockers: statedBlockers(run) });
  }
  const nInvalid = runs.filter((r) => r.status === 'invalid').length;
  const nBlocked = runs.filter((r) => r.status === 'tool_blocked').length;
  const notes_md = [`Regraded from ${path.basename(path.resolve(dir))}: the saved runs were re-evaluated with the current checks; no model was called.`,
    `${nInvalid} run(s) were made before the peer stand-in existed (their saved state has no peer-message log, and every send in them went to the account's real peer tool and failed). Their peer-routing checks are marked invalid and the runs are INVALID, left out of the rates; a run with another failing check still FAILs.`,
    `${nBlocked} run(s) fail only on checks declared as known tool blockers in the scenario file (a tool refused the action in a role session); they are reported apart from the model rate.`];
  const results = { meta: { ...orig.meta, regraded_at: new Date().toISOString(), regraded_from: path.resolve(dir), notes_md }, runs, totals: totals(runs) };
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
