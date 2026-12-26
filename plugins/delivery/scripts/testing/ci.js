#!/usr/bin/env node
// scripts/testing/ci.js [--clock ahead|now|both] [<test file>...] — what GitHub runs to test this plugin, in one place, so
// that a builder's run before a push is the same (the delivery-tests workflow calls this and runs no test itself).
//   the seal check, where this is not already inside a seal (from inside one it cannot be made);
//   the whole suite, or the files named, through run-tests.js, once for each clock asked for:
//     ahead  45 days from now, so always in another month: a test that writes the current month into a path or a fixture
//            fails the day it is written, not on the 1st of the next month on every branch at once. The default, and
//            what a builder's run uses: one pass, about ten minutes.
//     now    the clock as it is. GitHub runs both.
// ci.js --installed runs the suite from a copy laid out as an install instead (installed-copy.js), GitHub's other job.
// The first step that fails ends it. GitHub runs all of it on Node NODE_MAJOR; on another version the run says so.
const path = require('path');
const { spawnSync } = require('child_process');

const AHEAD_DAYS = 45;
const NODE_MAJOR = 24;
const USAGE = 'usage: ci.js [--clock ahead|now|both] [<test file>...] | ci.js --installed';
const at = (name) => path.join(__dirname, name);

// [{ args, clock }]: what node is run with
function stepsOf(argv, { now = new Date(), sealed = Boolean(process.env.DELIVERY_SEAL_ACTIVE) } = {}) {
  if (argv.length === 1 && argv[0] === '--installed') return [{ args: [at('run-tests.js'), '--installed'] }];
  let which = 'ahead';
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--clock') which = argv[++i];
    else if (argv[i].startsWith('-')) throw new Error(USAGE);
    else files.push(argv[i]);
  }
  if (!['ahead', 'now', 'both'].includes(which)) throw new Error(USAGE);
  const ahead = `${new Date(now.getTime() + AHEAD_DAYS * 86400e3).toISOString().slice(0, 10)}T12:00:00Z`;
  const run = (clock) => ({ clock, args: [at('run-tests.js'), ...(clock === 'now' ? [] : ['--clock', clock]), ...files] });
  return [
    ...(files.length || sealed ? [] : [{ args: [at('seal-check.js')] }]),
    ...(which === 'ahead' ? [] : [run('now')]),
    ...(which === 'now' ? [] : [run(ahead)]),
  ];
}

// a pass on another Node than GitHub's is not GitHub's pass: file times, for one, are read differently
const nodeNote = (version = process.versions.node) => (Number(version.split('.')[0]) === NODE_MAJOR ? ''
  : `ci: this is Node ${version} and GitHub tests on Node ${NODE_MAJOR}: a pass here can still fail there. Put a Node ${NODE_MAJOR} first in PATH and run again.\n`);

module.exports = { stepsOf, nodeNote, AHEAD_DAYS, NODE_MAJOR };

if (require.main === module) {
  let steps = [];
  try { steps = stepsOf(process.argv.slice(2)); } catch (err) { process.stderr.write(`${err.message}\n`); process.exit(2); }
  process.stdout.write(nodeNote());
  for (const s of steps) {
    // check.js reads this line for its record
    if (s.clock) process.stdout.write(`ci: clock ${s.clock}\n`);
    const r = spawnSync(process.execPath, s.args, { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status === null ? 1 : r.status);
  }
  process.stdout.write(nodeNote());
}
