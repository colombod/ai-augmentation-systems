#!/usr/bin/env node
// first-setup-proof.js <full commit> [--repo owner/name] — does a finished CI run of first-setup.sh
// prove a first setup for this commit? Prints "proven" (exit 0), "failed" (exit 1) or "not proven"
// (exit 2), reading the runs with gh. Only a successful run of this very commit that shows every step
// and the proven line is proof; no run, one unfinished or cut short, or one of another commit is not
// proven, which is neither a pass nor a failure.
const { execFileSync } = require('child_process');

const WORKFLOW = 'delivery-first-setup.yml';
const STEPS = ['tools', 'installed', 'without-uv', 'with-uv', 'tracker'];

// runs: newest first, as gh lists them; logOf(run): its log
function verdict(sha, runs, logOf) {
  const no = (why, result = 'not proven') => ({ result, why });
  const run = runs.find((r) => r.headSha === sha);
  if (!run) return no('no run of this commit');
  if (run.status !== 'completed') return no('its run has not finished');
  if (run.conclusion === 'failure') return no(`its run failed: ${run.url}`, 'failed');
  if (run.conclusion !== 'success') return no(`its run ended as ${run.conclusion}: ${run.url}`);
  const log = String(logOf(run));
  const said = (re) => new RegExp(`first-setup: ${re}(?=$|[:\\r\\n])`, 'm').test(log);
  if (said(`not proven for ${sha}`)) return no(`the run says so: ${run.url}`);
  const missing = STEPS.filter((s) => !said(`step ${s} ok`));
  if (missing.length) return no(`the run does not show the step ${missing.join(', ')}: ${run.url}`);
  if (!said(`proven for ${sha}`)) return no(`the run has no proven line for this commit: ${run.url}`);
  return { result: 'proven', why: run.url };
}

function main(argv, { gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 << 20 }), out = console.log } = {}) {
  const [sha, flag, repo, ...rest] = argv;
  if (!/^[0-9a-f]{40}$/.test(sha || '') || (flag !== undefined && (flag !== '--repo' || !repo)) || rest.length) { out('usage: first-setup-proof.js <full commit sha> [--repo owner/name]'); return 3; }
  const where = repo ? ['-R', repo] : [];
  let v;
  try {
    const runs = JSON.parse(gh(['run', 'list', ...where, '--workflow', WORKFLOW, '--commit', sha, '--json', 'databaseId,status,conclusion,headSha,url', '--limit', '20']));
    v = verdict(sha, runs, (r) => gh(['run', 'view', String(r.databaseId), ...where, '--log']));
  } catch (err) { v = { result: 'not proven', why: `the runs could not be read: ${String(err.message).split('\n')[0]}` }; }
  out(`${v.result} for ${sha}: ${v.why}`);
  return { proven: 0, failed: 1, 'not proven': 2 }[v.result];
}

module.exports = { main, verdict, STEPS, WORKFLOW };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
