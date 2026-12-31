#!/usr/bin/env node
// scripts/testing/ci.js [--clock ahead|now|both] [<test file>...] — what GitHub runs to test this plugin, in one place, so
// that a builder's run before a push is the same (the delivery-tests workflow calls this and runs no test itself).
//   the seal check, where this is not already inside a seal (from inside one it cannot be made);
//   the check that the list of what the product does is complete (map.js capabilities --check);
//   the whole suite through run-tests.js with the clock as it is (now);
//   the whole suite again from a copy laid out as an install (installed-copy.js) and 45 days from now (ahead), so always in
//     another month: a test that writes the current month into a path or a fixture fails the day it is written, not on the
//     1st of the next month on every branch at once. One run for both: the few tests a copy leaves out read the repository
//     and no date (installed-skips.json).
// With no option it is all of them, one after the other, about 24 minutes on four cores: a builder's run. GitHub shares
// them between two jobs, --clock now and --installed. Files that are named run once, with the clock ahead.
// ci.js --outside runs only what has to be outside a seal: check.js, which seals the rest, runs that first. With
// --runner-file=<file> it writes itself there as run-tests.js does, so that its turn is held while it runs
// (lib/run-queue.js).
// The first step that fails ends it. GitHub runs all of it on Node NODE_MAJOR; on another version the run says so.
const path = require('path');
const { spawnSync } = require('child_process');

const AHEAD_DAYS = 45;
const NODE_MAJOR = 24;
const USAGE = 'usage: ci.js [--clock ahead|now|both] [<test file>...] | ci.js --installed | ci.js --outside [--runner-file=<file>]';
const RUNNER_FILE = '--runner-file=';
// a little less than check.js gives it, so that it is stopped by what started it
const OUTSIDE_MS = 9 * 60e3;
const at = (name) => path.join(__dirname, name);

// [{ args, clock }]: what node is run with
function stepsOf(argv, { now = new Date(), sealed = Boolean(process.env.DELIVERY_SEAL_ACTIVE) } = {}) {
  const outside = [{ args: [at('seal-check.js')], timeout: OUTSIDE_MS }];
  if (argv[0] === '--outside' && argv.slice(1).every((a, i) => !i && a.startsWith(RUNNER_FILE))) return outside;
  const ahead = `${new Date(now.getTime() + AHEAD_DAYS * 86400e3).toISOString().slice(0, 10)}T12:00:00Z`;
  const installed = [{ clock: ahead, args: [at('run-tests.js'), '--installed', '--clock', ahead] }];
  if (argv.length === 1 && argv[0] === '--installed') return installed;
  let which = argv.length ? 'ahead' : 'now';
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--clock') which = argv[++i];
    else if (argv[i].startsWith('-')) throw new Error(USAGE);
    else files.push(argv[i]);
  }
  if (!['ahead', 'now', 'both'].includes(which)) throw new Error(USAGE);
  const run = (clock) => ({ clock, args: [at('run-tests.js'), ...(clock === 'now' ? [] : ['--clock', clock]), ...files] });
  // the product's list of what it does is complete: asked once on the whole tree, so with the suite as it is now
  const list = { args: [at('../map.js'), 'capabilities', '--check', '--at', 'HEAD', '--since', 'HEAD^1', '--repo', at('../../../..')] };
  return [
    ...(files.length || sealed ? [] : outside),
    ...(files.length || which === 'ahead' ? [] : [list]),
    ...(which === 'ahead' ? [] : [run('now')]),
    ...(which === 'now' ? [] : [run(ahead)]),
    ...(argv.length ? [] : installed),
  ];
}

// a pass on another Node than GitHub's is not GitHub's pass: file times, for one, are read differently
const nodeNote = (version = process.versions.node) => (Number(version.split('.')[0]) === NODE_MAJOR ? ''
  : `ci: this is Node ${version} and GitHub tests on Node ${NODE_MAJOR}: a pass here can still fail there. Put a Node ${NODE_MAJOR} first in PATH and run again.\n`);

module.exports = { stepsOf, nodeNote, AHEAD_DAYS, NODE_MAJOR };

if (require.main === module) {
  let steps = [];
  try { steps = stepsOf(process.argv.slice(2)); } catch (err) { process.stderr.write(`${err.message}\n`); process.exit(2); }
  const file = process.argv[2] === '--outside' && process.argv[3] ? process.argv[3].slice(RUNNER_FILE.length) : null;
  if (file) require('fs').writeFileSync(file, JSON.stringify({ pid: process.pid, start: require('../lib/run-queue.js').startOf(process.pid) }));
  process.stdout.write(nodeNote());
  if (process.argv.length === 2 && process.env.DELIVERY_SEAL_ACTIVE) process.stdout.write('ci: inside a seal, so the seal check is left to what made it (check.js runs it first)\n');
  for (const s of steps) {
    // check.js reads this line for its record
    if (s.clock) process.stdout.write(`ci: clock ${s.clock}\n`);
    const r = spawnSync(process.execPath, s.args, { stdio: 'inherit', timeout: s.timeout });
    if (r.error) process.stderr.write(`ci: ${path.basename(s.args[0])} did not end: ${r.error.message}\n`);
    if (r.status !== 0) process.exit(r.status === null ? 1 : r.status);
  }
  process.stdout.write(nodeNote());
}
