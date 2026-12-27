require('./role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { cleanEnv, suiteEnv, testFiles } = require('./run-tests.js');

// A role session's variables make the hooks under test act as that role; the runner must drop them
// and nothing else (PATH, HOME and the rest are what the tests need).
test('run-tests: clears the role and beads variables, keeps the rest', () => {
  const env = cleanEnv({ PATH: '/bin', HOME: '/h', DELIVERY_ROLE: 'x', DELIVERY_ROLE_DIR: '/r', BEADS_DIR: '/b', BEADS_ACTOR: 'a', BD_ACTOR: 'a', BD_NON_INTERACTIVE: '1', CLAUDE_PLUGIN_ROOT: '/p' });
  assert.deepStrictEqual(env, { PATH: '/bin', HOME: '/h', CLAUDE_PLUGIN_ROOT: '/p' });
});

// GitHub's machines set NVM_DIR: a test of the search for a Node looked there, passed here and failed there
test('run-tests: the suite is given named variables and no other, whatever the machine sets; another command keeps its own', async () => {
  assert.deepStrictEqual(suiteEnv({ PATH: '/bin', HOME: '/h', LC_ALL: 'C', GITHUB_ACTIONS: 'true', NVM_DIR: '/n', CI: 'true', DELIVERY_ROLE: 'x', XDG_CONFIG_HOME: '/x', ANY_NEW: 'z' }), { PATH: '/bin', HOME: '/h', LC_ALL: 'C', GITHUB_ACTIONS: 'true' });
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vars-'));
  const file = path.join(dir, 'vars.test.js');
  fs.writeFileSync(file, "require('node:test')('t', () => { console.log('nvm=' + process.env.NVM_DIR); });\n");
  const env = { ...process.env, NVM_DIR: '/n' };
  delete env.NODE_TEST_CONTEXT;
  const runner = path.join(__dirname, 'run-tests.js');
  assert.match((await nested([runner, file], { env })).stdout, /nvm=undefined/);
  assert.match((await nested([runner, '--', 'echo "nvm=$NVM_DIR"'], { env })).stdout, /nvm=\/n/);
});

test('run-tests: finds the suite CI ran (scripts/**, hooks/scripts), itself included', () => {
  const root = path.join(__dirname, '..', '..');
  const rel = testFiles(root).map((f) => path.relative(root, f));
  for (const f of ['scripts/start.test.js', 'scripts/lib/gate-context.test.js', 'scripts/testing/run-tests.test.js', 'hooks/scripts/lane.test.js', 'evals/checks.test.js']) assert.ok(rel.includes(f), f);
  assert.ok(rel.every((f) => f.endsWith('.test.js')));
  assert.ok(rel.length > 50);
});

// A nested run with no time limit hung once and held the whole suite open for 32 hours, with no
// test named and the capture cut off mid-run. A nested run is bounded: one that does not finish is
// stopped and fails as its own test, with the end of what it printed.
// It is stopped with SIGTERM, never SIGKILL first (rv-195): a nested runner starts its suite detached,
// in a process group of its own, and stops that group only from its SIGTERM handler (it escalates to
// SIGKILL five seconds on and lives until the group is gone). A SIGKILL to the runner skips that, and
// the nested suite and its children live on as orphans. Only a runner that has not exited
// NESTED_GRACE_MS after the SIGTERM gets a SIGKILL.
const NESTED_MS = 60000;
const NESTED_GRACE_MS = 15000;
function nested(args, opts = {}, timeout = NESTED_MS) {
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    let hung = false;
    let grace = null;
    const limit = setTimeout(() => {
      hung = true;
      child.kill('SIGTERM');
      grace = setTimeout(() => child.kill('SIGKILL'), NESTED_GRACE_MS);
    }, timeout);
    // settled on the runner's exit, not on its pipes closing: an orphan that outlives the runner holds
    // the pipes open, and waiting for them would turn a survivor into a hung case instead of a failed one
    let done = false;
    const settle = (status, signal) => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ status, signal, stdout, stderr, hung: hung ? `the nested run did not finish within ${timeout / 1000} s and was stopped; its output ends: ${stdout.slice(-400)}${stderr.slice(-400)}` : null });
    };
    child.on('close', settle);
    child.on('exit', (status, signal) => { setTimeout(() => settle(status, signal), 2000); });
  });
}

// a pid that runs: signal 0 answers for a zombie too (a pid 1 that does not reap), so a zombie counts as gone
function runs(pid) {
  try { process.kill(pid, 0); } catch (e) { return e.code === 'EPERM'; }
  try { return !/^State:\s+Z/m.test(require('fs').readFileSync(`/proc/${pid}/status`, 'utf8')); } catch (e) { return false; }
}

test('run-tests: a nested run that does not finish is stopped and named, never a hung suite', async () => {
  const t0 = Date.now();
  const r = await nested(['-e', 'console.log("started"); setTimeout(() => {}, 60000)'], {}, 500);
  assert.ok(Date.now() - t0 < 20000, 'stopped at its limit, not left to run');
  assert.match(String(r.hung), /did not finish within 0.5 s and was stopped; its output ends: started/);
  // the other direction: a run that finishes is not called hung
  const ok = await nested(['-e', 'console.log("done")'], {}, 20000);
  assert.equal(ok.hung, null);
  assert.equal(ok.status, 0);
});

test('run-tests: a nested suite stopped at its limit leaves no test process or child of one running', { timeout: 120000 }, async () => {
  const fs = require('fs');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-hung-'));
  const pids = path.join(dir, 'pids');
  const fixture = path.join(dir, 'hung.test.js');
  // a test that starts a child and never ends, as the hung nested suite did
  fs.writeFileSync(fixture, [
    "const test = require('node:test');",
    "const { spawn } = require('child_process');",
    "test('hangs', async () => {",
    "  const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    `  require('fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid);`,
    '  await new Promise(() => {});',
    '});',
  ].join('\n'));
  try {
    // NODE_TEST_CONTEXT, which this test process carries, would make the nested node --test skip its files
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const r = await nested([path.join(__dirname, 'run-tests.js')], { env: { ...env, TMPDIR: dir, DELIVERY_TEST_FILES: fixture } }, 8000);
    assert.ok(r.hung, `the fixture never ends, so the run is stopped (status ${r.status}): ${r.stdout.slice(-300)} ${r.stderr.slice(-300)}`);
    assert.ok(fs.existsSync(pids), `the hung test started before the limit: ${r.stdout.slice(-300)}${r.stderr.slice(-300)}`);
    const [testPid, childPid] = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number);
    // the runner exits only once its suite's group is gone; allow the kernel a moment to reap
    const until = Date.now() + 5000;
    while ((runs(testPid) || runs(childPid)) && Date.now() < until) await new Promise((res) => setTimeout(res, 100));
    assert.equal(runs(testPid), false, `the hung test process ${testPid} still runs after the stop`);
    assert.equal(runs(childPid), false, `the hung test's child ${childPid} still runs after the stop`);
  } finally {
    try { const [a, b] = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number); for (const p of [a, b]) { try { process.kill(p, 'SIGKILL'); } catch (e) { /* gone */ } } } catch (e) { /* no pids */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A day of suite runs left 245,000 fixture directories in /tmp and filled the disk: the runner gives
// the suite a temporary directory of its own and removes it, whatever the run's result.
test('run-tests: the suite runs in a temporary directory of its own, removed afterwards', async () => {
  const fs = require('fs');
  const os = require('os');
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-outer-'));
  try {
    // a pattern no test has: every file loads, no test body runs (so this test does not run itself)
    const r = await nested([path.join(__dirname, 'run-tests.js'), '--test-name-pattern=^no test has this name$'], { env: { ...process.env, TMPDIR: outer } });
    assert.equal(r.hung, null, r.hung);
    assert.equal(r.status, 0, r.stderr.slice(-500));
    assert.deepEqual(fs.readdirSync(outer).filter((f) => f.startsWith('delivery-tests-')), [], 'its directory is gone');
  } finally { fs.rmSync(outer, { recursive: true, force: true }); }
});

// A test that named the current month in a path passed all month and failed everywhere on the 1st.
// --clock runs the suite in another month so that class fails the day it is written.
test('run-tests: --clock is the runner\'s own argument; a bad date is refused', () => {
  const { splitArgs } = require('./run-tests.js');
  assert.deepStrictEqual(splitArgs(['--clock', '2027-03-15T12:00:00Z', '--test-name-pattern=x']), { clock: '2027-03-15T12:00:00Z', rest: ['--test-name-pattern=x'] });
  assert.deepStrictEqual(splitArgs(['--clock=2027-03-15']), { clock: '2027-03-15', rest: [] });
  assert.deepStrictEqual(splitArgs(['--test-name-pattern=x']), { clock: null, rest: ['--test-name-pattern=x'] });
  assert.throws(() => splitArgs(['--clock', 'soon']), /--clock needs a date/);
  // -- <command>: a product's test command, run sealed instead of delivery's suite (Copilot on #117)
  assert.deepStrictEqual(splitArgs(['--clock', '2027-03-15', '--', 'node', '--test', '--clock']), { clock: '2027-03-15', rest: [], command: ['node', '--test', '--clock'] });
  assert.throws(() => splitArgs(['--']), /-- needs the command/);
  assert.throws(() => splitArgs(['--test-name-pattern=x', '--', 'make', 'test']), /only --clock goes before --/);
  const { shellLine } = require('./run-tests.js');
  assert.equal(shellLine(['npm ci && npm test']), 'npm ci && npm test');
  assert.equal(shellLine(['sh', '-c', 'echo "$1"', 'x', "it's"]), "sh -c 'echo \"$1\"' x 'it'\\''s'");
});

test('run-tests: under --clock, node children share one moved clock that runs on, and file times move with it', () => {
  const { spawnSync } = require('child_process');
  const { clockEnv } = require('./run-tests.js');
  const fs = require('fs');
  const os = require('os');
  const env = { ...process.env, ...clockEnv('2027-03-15T12:00:00Z', process.env) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-clock-'));
  try {
    // a child prints its clock, a file's age as it sees it, and the clock of a node process it spawns
    const f = path.join(dir, 'f');
    // (it waits 1.5 s first: a child whose clock restarted at the moved instant would read earlier)
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(f)},'x');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);const t=Date.now();
      const kid=Number(require('child_process').execFileSync(process.execPath,['-e','process.stdout.write(String(Date.now()))'],{encoding:'utf8'}));
      fs.utimesSync(${JSON.stringify(f)},new Date(t-60000),new Date(t-60000));
      console.log(JSON.stringify({iso:new Date(t).toISOString(),call:Date(),kid:kid-t,age:t-fs.statSync(${JSON.stringify(f)}).mtimeMs}));`;
    const r = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout);
    assert.match(o.iso, /^2027-03-15T12:0/);
    assert.match(o.call, /Mar 15 2027/);
    assert.ok(o.kid >= 0 && o.kid < 10000, `the spawned process's clock runs on from its parent's: ${o.kid} ms`);
    assert.ok(Math.abs(o.age - 60000) < 2000, `a time set on the moved clock reads back on it: ${o.age} ms`);
    // without --clock nothing is preloaded
    assert.deepStrictEqual(clockEnv(null, {}), {});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// an installed copy run under a checkout's moved clock preloads both copies of the helper, and moved the clock twice
test('run-tests: two copies of the clock helper move the clock once', () => {
  const fs = require('fs');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rt-clock-'));
  try {
    const copy = path.join(dir, 'fake-clock.js');
    fs.copyFileSync(path.join(__dirname, 'fake-clock.js'), copy);
    const DAY = 86400e3;
    const run = (args) => {
      const r = require('child_process').spawnSync(process.execPath, [...args, '-e', 'process.stdout.write(String(Date.now()))'], { env: { ...process.env, NODE_OPTIONS: '', TEST_CLOCK_OFFSET_MS: String(100 * DAY) }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return Number(r.stdout);
    };
    const once = run(['--require', path.join(__dirname, 'fake-clock.js')]);
    const twice = run(['--require', path.join(__dirname, 'fake-clock.js'), '--require', copy]);
    assert.ok(Math.abs(twice - once) < DAY, `moved once more: ${(twice - once) / DAY} days`);
    assert.ok(once - run([]) > 99 * DAY, 'the helper moves the clock at all');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// a pass with a moved clock lost a millisecond of a file's time at some offsets, and failed at random
test('run-tests: a file time set under a moved clock reads back to the same millisecond, as a number and as a date', () => {
  const fs = require('fs');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rt-clock-'));
  try {
    const f = path.join(dir, 'f');
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(f)},'x');let off=0;
      for(let i=0;i<1000;i++){const t=Date.parse('2026-11-20T11:59:00Z')+i;for(const v of [t/1000,new Date(t)]){fs.utimesSync(${JSON.stringify(f)},v,v);if(fs.statSync(${JSON.stringify(f)}).mtimeMs!==t)off++}}
      console.log(off);`;
    const r = require('child_process').spawnSync(process.execPath, ['--require', path.join(__dirname, 'fake-clock.js'), '-e', script], { env: { ...process.env, NODE_OPTIONS: '', TEST_CLOCK_OFFSET_MS: '3888000123' }, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), '0', r.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// hjx (dec-chief-of-staff-000014): a run seals itself in a private, capped /tmp the kernel removes
// when the run ends, even killed; seal-check.js proves the killed case from outside the suite (CI step).
test('run-tests: the seal is a private /tmp tmpfs, capped, gone with its parent, nothing relocated', () => {
  const R = require('./run-tests.js');
  const [cmd, args] = R.sealArgs('/usr/bin/bwrap', { bytes: 1024, inodes: 10 }, ['node', 'x.js']);
  assert.equal(cmd, '/usr/bin/bwrap');
  assert.deepEqual(args.slice(0, 5), ['--dev-bind', '/', '/', '--size', '1024']);
  assert.deepEqual(args.slice(5, 7), ['--tmpfs', '/tmp']);
  for (const f of ['--die-with-parent', '--unshare-pid', '--unshare-cgroup-try', '--unshare-net']) assert.ok(args.includes(f), f);
  assert.equal(args[args.indexOf('--proc') + 1], '/proc', 'its own /proc, so process lookups see the run\'s own pid namespace');
  assert.deepEqual(args.slice(-3), ['--', 'node', 'x.js']);
  // the token comes in on stdin and lands in the fresh tmpfs, so it follows --tmpfs /tmp
  const withToken = R.sealArgs('/usr/bin/bwrap', { bytes: 1024, inodes: 10 }, ['node', 'x.js'], [], true)[1];
  assert.deepEqual(withToken.slice(5, 10), ['--tmpfs', '/tmp', '--file', '0', `/tmp/${R.SEAL_FILE}`]);
  assert.equal(args.includes('--file'), false);
  // a checkout under /tmp is bound back after the tmpfs, so it shows through (Copilot on #117); a fresh
  // seal cannot start inside this one, so seal-check.js (CI step) proves it end to end
  const kept = R.sealArgs('/usr/bin/bwrap', { bytes: 1024, inodes: 10 }, ['node', 'x.js'], ['/tmp/co'])[1];
  assert.deepEqual(kept.slice(5, 10), ['--tmpfs', '/tmp', '--bind', '/tmp/co', '/tmp/co']);
  const fs = require('fs');
  const co = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', 'rt-keep-')));
  try {
    fs.mkdirSync(path.join(co, 'sub'));
    assert.deepEqual(R.keepPaths([co, path.join(co, 'sub'), __dirname, '/tmp', '/nonexistent']), /^\/tmp\//.test(__dirname) ? [co, fs.realpathSync(__dirname)] : [co]);
  } finally { fs.rmSync(co, { recursive: true, force: true }); }
  assert.deepEqual(R.caps({}), { bytes: 2048 * 1024 * 1024, inodes: 200000 });
  assert.deepEqual(R.caps({ DELIVERY_TEST_TMP_MB: '64', DELIVERY_TEST_TMP_INODES: '500' }), { bytes: 64 * 1024 * 1024, inodes: 500 });
});

test('run-tests: a run that passes its inode cap is stopped and says why', () => {
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.inode-cap-'));
  try {
    const fixture = path.join(dir, 'many-files.test.js');
    fs.writeFileSync(fixture, "const test = require('node:test'); const fs = require('fs'); const path = require('path'); const os = require('os');\n" +
      "test('makes files', async () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'many-')); for (let i = 0; i < 6000; i++) fs.writeFileSync(path.join(d, String(i)), ''); await new Promise((r) => setTimeout(r, 8000)); });\n");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // a node:test child of a test would otherwise skip its files
    const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js')], { env: { ...env, DELIVERY_SEAL_ACTIVE: process.env.DELIVERY_SEAL_ACTIVE || '0', DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: fixture, DELIVERY_TEST_TMP_INODES: '2000' }, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 1, r.stdout.slice(-300) + r.stderr.slice(-300));
    assert.match(r.stderr, /passed its inode cap \(\d+ > \d+\); stopping the suite/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// a pid that still runs code. Signal 0 answers for a zombie too, which an unsealed container whose PID 1
// does not reap keeps for ever (Copilot on #111), so where /proc exists its state is read; elsewhere
// (macOS) signal 0 alone.
function running(pid) {
  const fs = require('fs');
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^[^]*\) /, '')[0] !== 'Z'; } catch (e) { return !fs.existsSync('/proc/self/stat'); }
}

// Ctrl+C or a kill of the runner stops the whole suite and cleans up (Copilot on #111): the suite runs
// detached, so it would not get the terminal's signal on its own.
test('run-tests: SIGINT to the runner stops the suite\'s processes and removes the run\'s directory', async () => {
  const fs = require('fs');
  const os = require('os');
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.sigint-'));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sig-'));
  try {
    const fixture = path.join(dir, 'waits.test.js');
    fs.writeFileSync(fixture, "const test = require('node:test'); test('waits', async () => { require('fs').writeFileSync(" + JSON.stringify(path.join(dir, 'ready')) + ", String(process.pid)); await new Promise((r) => setTimeout(r, 60000)); });\n");
    const env = { ...process.env, TMPDIR: outer, DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: fixture };
    delete env.NODE_TEST_CONTEXT;
    const runner = spawn(process.execPath, [path.join(__dirname, 'run-tests.js')], { env, stdio: 'ignore' });
    for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'ready')); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(path.join(dir, 'ready')), 'the fixture started');
    // the fixture's own pid, checked with running(): it needs no /proc, so it holds on macOS's unsealed run too
    const pid = Number(fs.readFileSync(path.join(dir, 'ready'), 'utf8'));
    const alive = () => (running(pid) ? [pid] : []);
    assert.ok(pid > 0 && alive().length > 0);
    const exited = new Promise((r) => runner.on('exit', r));
    runner.kill('SIGINT');
    await exited;
    for (let i = 0; i < 60 && alive().length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(alive(), [], 'no process still runs the suite');
    assert.deepEqual(fs.readdirSync(outer).filter((f) => f.startsWith('delivery-tests-')), [], 'the run\'s directory is removed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outer, { recursive: true, force: true }); }
});

// Copilot on #111: the runner outlives the suite's leader until its whole group is gone, so a
// descendant that ignores SIGTERM still gets the SIGKILL, before the run's directory is removed.
test('run-tests: a suite process that ignores SIGTERM is killed before the runner exits', async () => {
  const fs = require('fs');
  const os = require('os');
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.sigterm-'));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-term-'));
  const pidFile = path.join(dir, 'stubborn');
  let pid = 0;
  const alive = () => running(pid);
  try {
    const fixture = path.join(dir, 'stubborn.test.js');
    // the child writes its pid only after its SIGTERM handler is in place
    const stubborn = `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
    fs.writeFileSync(fixture, "const test = require('node:test'); test('leaves a stubborn child', async () => { require('child_process').spawn(process.execPath, ['-e', " + JSON.stringify(stubborn) + "], { stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 60000)); });\n");
    const env = { ...process.env, TMPDIR: outer, DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: fixture };
    delete env.NODE_TEST_CONTEXT;
    const runner = spawn(process.execPath, [path.join(__dirname, 'run-tests.js')], { env, stdio: 'ignore' });
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 100)); // the pid is fully written
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(pid > 0 && alive(), 'the stubborn child started');
    const exited = new Promise((r) => runner.on('exit', r));
    runner.kill('SIGTERM');
    await exited;
    for (let i = 0; i < 10 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(), false, 'the child that ignored SIGTERM is gone when the runner exits');
    assert.deepEqual(fs.readdirSync(outer).filter((f) => f.startsWith('delivery-tests-')), [], 'the run\'s directory is removed');
  } finally {
    if (pid && alive()) try { process.kill(pid, 'SIGKILL'); } catch (e) { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outer, { recursive: true, force: true });
  }
});

// Copilot on #111: a zombie left in the suite's group (its parent outside the group never reaps it, as
// under a container PID 1 that does not reap) answers signal 0 for ever; the runner still exits.
const perl = ['/usr/bin/perl', '/bin/perl'].find((p) => require('fs').existsSync(p));
test('run-tests: a zombie left in the suite\'s group does not keep the runner waiting', { skip: !perl && 'no perl to make a zombie' }, async () => {
  const fs = require('fs');
  const os = require('os');
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.zombie-'));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-zombie-'));
  const pidFile = path.join(dir, 'pids');
  let parent = 0;
  let runner;
  try {
    const fixture = path.join(dir, 'zombie.test.js');
    // the forked child exits at once and stays a zombie in the suite's group; its parent moves to a
    // group of its own, out of the runner's reach, and never waits for it
    const script = `my $z = fork(); exit 0 unless $z; setpgrp(0, 0); open(my $f, '>', '${pidFile}.part') or die; print $f "$$ $z"; close $f; rename('${pidFile}.part', '${pidFile}'); sleep 60;`;
    fs.writeFileSync(fixture, "const test = require('node:test'); test('leaves a zombie', async () => { require('child_process').spawn(" + JSON.stringify(perl) + ", ['-e', " + JSON.stringify(script) + "], { stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 60000)); });\n");
    const env = { ...process.env, TMPDIR: outer, DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: fixture };
    delete env.NODE_TEST_CONTEXT;
    runner = spawn(process.execPath, [path.join(__dirname, 'run-tests.js')], { env, stdio: 'ignore' });
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 100));
    const [p, zombie] = fs.readFileSync(pidFile, 'utf8').split(' ').map(Number);
    parent = p;
    assert.ok(parent > 0 && zombie > 0, 'the zombie\'s parent started');
    // the liveness check the other tests use: signal 0 answers for the zombie, running() does not
    for (let i = 0; i < 20 && running(zombie); i++) await new Promise((r) => setTimeout(r, 50)); // it has exited
    assert.doesNotThrow(() => process.kill(zombie, 0));
    if (fs.existsSync('/proc/self/stat')) assert.equal(running(zombie), false, 'a zombie does not count as running');
    assert.equal(running(parent), true);
    const exited = new Promise((r) => runner.on('exit', () => r(true)));
    runner.kill('SIGTERM');
    const done = await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 15000))]);
    assert.equal(done, true, 'the runner exits with a zombie still in its group');
    assert.deepEqual(fs.readdirSync(outer).filter((f) => f.startsWith('delivery-tests-')), [], 'the run\'s directory is removed');
  } finally {
    if (runner && runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
    if (parent) try { process.kill(parent, 'SIGKILL'); } catch (e) { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outer, { recursive: true, force: true });
  }
});

// Copilot on #111: an unsealed run counts its own directory, not the shared filesystem's inodes, so a
// small run on a busy filesystem is not stopped.
test('run-tests: an unsealed run on a filesystem already past the cap is not stopped for others\' files', () => {
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const R = require('./run-tests.js');
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-busy-'));
  const dir = fs.mkdtempSync(path.join(__dirname, '.busy-'));
  try {
    // others' files on the same filesystem, more than the cap below
    for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(outer, `other-${i}`), '');
    // counted by walking, not by the mount's inode counters, which some filesystems (APFS) do not keep
    const used = R.entriesUnder(outer, 300);
    assert.ok(used > 300, `the run's temp dir already holds more than the cap (${used})`);
    const fixture = path.join(dir, 'small.test.js');
    fs.writeFileSync(fixture, "const test = require('node:test'); const fs = require('fs'); const path = require('path'); const os = require('os');\n" +
      "test('a few files', async () => { for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(os.tmpdir(), 'f' + i), ''); await new Promise((r) => setTimeout(r, 2500)); });\n");
    const env = { ...process.env, TMPDIR: outer, DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: fixture, DELIVERY_TEST_TMP_INODES: '300' };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js')], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, r.stderr.slice(-400));
    assert.doesNotMatch(r.stderr, /inode cap/);
  } finally { fs.rmSync(outer, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); }
});

// Copilot on #111: early Node 18 has neither Dirent.parentPath nor Dirent.path; the walk joins each
// name against the directory it read, so nested directories are counted without them.
test('run-tests: entriesUnder counts nested entries without Dirent.parentPath', () => {
  const fs = require('fs');
  const R = require('./run-tests.js');
  const dir = fs.mkdtempSync(path.join(__dirname, '.walk-'));
  const real = fs.readdirSync;
  try {
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a', 'b', 'f'), '');
    fs.writeFileSync(path.join(dir, 'g'), '');
    // what early Node 18 hands back: a name and a type, nothing about the parent
    fs.readdirSync = (d, o) => real(d, o).map((e) => ({ name: e.name, isDirectory: () => e.isDirectory() }));
    assert.equal(R.entriesUnder(dir, 100), 4);
  } finally { fs.readdirSync = real; fs.rmSync(dir, { recursive: true, force: true }); }
});

// Copilot on #111: without fs.statfsSync (Node 18 before 18.15), or when it fails, a sealed run's guard
// counts its directory's entries instead, so the inode cap is still enforced
test('run-tests: guardCount falls back to walking the directory when statfs is unavailable', () => {
  const fs = require('fs');
  const R = require('./run-tests.js');
  const dir = fs.mkdtempSync(path.join(__dirname, '.guard-'));
  const real = fs.statfsSync;
  try {
    for (let i = 0; i < 5; i += 1) fs.writeFileSync(path.join(dir, `f${i}`), '');
    fs.statfsSync = undefined;
    assert.equal(R.guardCount(dir, true, 100), 5);
    fs.statfsSync = () => { throw new Error('statfs failed'); };
    assert.equal(R.guardCount(dir, true, 100), 5);
  } finally { fs.statfsSync = real; fs.rmSync(dir, { recursive: true, force: true }); }
});

// Copilot on #111: a spawn that fails emits 'error', not 'exit'. A preload makes every spawn in the
// process fail (a command that does not exist), so the runner and seal-check meet a real spawn error.
function failingSpawnEnv(dir) {
  const fs = require('fs');
  const stub = path.join(dir, 'failing-spawn.js');
  fs.writeFileSync(stub, "const cp = require('child_process'); const real = cp.spawn; cp.spawn = (cmd, args, opts) => real('/nonexistent/delivery-spawn-fails', args, opts);\n");
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(stub)}`.trim() };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test('run-tests: a suite that cannot be started fails the run and removes its directory', () => {
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.nospawn-'));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-nospawn-'));
  try {
    const env = { ...failingSpawnEnv(dir), TMPDIR: outer, DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: path.join(dir, 'none.test.js') };
    const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js')], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1, r.stderr.slice(-400));
    assert.match(r.stderr, /run-tests: could not start the suite \(spawn \/nonexistent\/delivery-spawn-fails ENOENT\)/);
    assert.deepEqual(fs.readdirSync(outer), [], 'the run\'s directory is removed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outer, { recursive: true, force: true }); }
});

test('seal-check: a runner that cannot be started fails with the reason and removes its fixture', { skip: !require('./run-tests.js').bwrapPath(process.env) && 'seal-check needs bwrap on this host' }, () => {
  const fs = require('fs');
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.nospawn-'));
  const fixtures = () => fs.readdirSync(__dirname).filter((f) => f.startsWith('.seal-check-')).sort();
  const before = fixtures();
  try {
    // seal-check refuses to run inside a seal; here it gets no further than starting its runner
    const env = failingSpawnEnv(dir);
    delete env.DELIVERY_SEAL_ACTIVE;
    const r = spawnSync(process.execPath, [path.join(__dirname, 'seal-check.js')], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1, r.stderr.slice(-400));
    assert.match(r.stderr, /seal-check: could not start run-tests\.js \(spawn \/nonexistent\/delivery-spawn-fails ENOENT\); nothing proven/);
    assert.deepEqual(fixtures(), before, 'its .seal-check- directory is removed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Copilot on #117: `run-tests.js -- <command>` runs a product's own test command, not delivery's
// suite: through the shell, in the caller's directory, with the run's private temp dir, removed at
// the end, and the command's exit code
test('run-tests: -- <command> runs that command in the current directory with a private temp dir', () => {
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, '.cmd-')));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-cmd-'));
  try {
    const env = { ...process.env, TMPDIR: outer, DELIVERY_TEST_UNSEALED: '1', DELIVERY_ROLE: 'builder' };
    delete env.NODE_TEST_CONTEXT;
    const line = 'pwd > seen; echo "$TMPDIR" >> seen; echo "role=${DELIVERY_ROLE:-unset}" >> seen; touch "$TMPDIR/left"; exit 4';
    const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', line], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 4, r.stderr.slice(-400));
    const [cwd, tmp, role] = fs.readFileSync(path.join(dir, 'seen'), 'utf8').trim().split('\n');
    assert.equal(cwd, dir, 'the command runs where the runner was started');
    assert.match(tmp, /delivery-tests-/, 'the run\'s own temp dir');
    assert.equal(role, 'role=unset', 'role variables are cleared as for the suite');
    assert.deepEqual(fs.readdirSync(outer), [], 'the run\'s temp dir is removed at the end');
    // several words are quoted one by one, not re-split by the shell
    const q = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', 'sh', '-c', 'printf "%s|" "$@" > words', 'x', 'a b', "c'd"], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(q.status, 0, q.stderr.slice(-400));
    assert.equal(fs.readFileSync(path.join(dir, 'words'), 'utf8'), "a b|c'd|");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outer, { recursive: true, force: true }); }
});

// hjx.2 (dec-chief-of-staff-000014): a run that cannot be sealed is refused, never run in the host's
// /tmp; a seal is proven by the mount and its token, never taken from a flag.
const MOUNTINFO = (dir, fstype, id = '77') => [
  '22 1 8:1 / / rw - ext4 /dev/sda1 rw',
  `${id} 22 0:50 / ${dir} rw,nosuid - ${fstype} ${fstype} rw,size=2097152k`,
].join('\n');
test('run-tests: sealProblem accepts only a tmpfs /tmp apart from the host\'s, and a nested run only with its token', () => {
  const fs = require('fs');
  const os = require('os');
  const R = require('./run-tests.js');
  assert.deepEqual(R.mountAt('/tmp', MOUNTINFO('/tmp', 'tmpfs')), { id: '77', fstype: 'tmpfs' });
  assert.equal(R.mountAt('/tmp', MOUNTINFO('/var', 'tmpfs')), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seal-token-'));
  try {
    const info = MOUNTINFO(dir, 'tmpfs');
    const bwrap = () => 'bwrap';
    const host = () => 'systemd';
    // the sealed child: the runner's own claim, on a tmpfs that is not the host's mount, holding the
    // token bwrap wrote there; a claim with no matching token is refused even on a tmpfs /tmp, which is
    // what a host whose own /tmp is a tmpfs looks like (review of #125)
    const N = 'f'.repeat(32);
    assert.match(R.sealProblem({ sealedRun: `host-tmp:22:${N}`, tmpDir: dir, mountinfo: info }), /no seal token in .* matches DELIVERY_SEALED_RUN/);
    fs.writeFileSync(path.join(dir, R.SEAL_FILE), N);
    assert.equal(R.sealProblem({ sealedRun: `host-tmp:22:${N}`, tmpDir: dir, mountinfo: info }), null);
    assert.equal(R.sealProblem({ sealedRun: `host-tmp:none:${N}`, tmpDir: dir, mountinfo: info }), null);
    assert.match(R.sealProblem({ sealedRun: `host-tmp:22:${'e'.repeat(32)}`, tmpDir: dir, mountinfo: info }), /no seal token/);
    assert.match(R.sealProblem({ sealedRun: 'host-tmp:22', tmpDir: dir, mountinfo: info }), /DELIVERY_SEALED_RUN=host-tmp:22 is not one the runner set/);
    assert.match(R.sealProblem({ sealedRun: '1', tmpDir: dir, mountinfo: info }), /DELIVERY_SEALED_RUN=1 is not one the runner set/);
    assert.match(R.sealProblem({ sealedRun: `host-tmp:77:${N}`, tmpDir: dir, mountinfo: info }), /is the host's own mount/);
    assert.match(R.sealProblem({ sealedRun: `host-tmp:22:${N}`, tmpDir: dir, mountinfo: MOUNTINFO(dir, 'ext4') }), /is not a tmpfs mount/);
    assert.match(R.sealProblem({ sealedRun: `host-tmp:22:${N}`, tmpDir: dir, mountinfo: '' }), /is not a tmpfs mount/);
    fs.rmSync(path.join(dir, R.SEAL_FILE));
    // a nested run: the token file in a tmpfs /tmp must match the flag; 1 with no token file only in a
    // bubblewrap pid namespace, a seal of 0.43.18 or earlier (review of #125)
    assert.match(R.sealProblem({ sealActive: '1', tmpDir: dir, mountinfo: info, init: host }), /no seal token .* not a bubblewrap seal/);
    assert.equal(R.sealProblem({ sealActive: '1', tmpDir: dir, mountinfo: info, init: bwrap }), null);
    assert.match(R.sealProblem({ sealActive: '1', tmpDir: dir, mountinfo: MOUNTINFO(dir, 'ext4'), init: bwrap }), /is not a tmpfs mount/);
    fs.writeFileSync(path.join(dir, R.SEAL_FILE), 'abc123');
    assert.match(R.sealProblem({ sealActive: '1', tmpDir: dir, mountinfo: info, init: bwrap }), /no seal token/);
    assert.equal(R.sealProblem({ sealActive: 'abc123', tmpDir: dir, mountinfo: info }), null);
    assert.match(R.sealProblem({ sealActive: 'abc123', tmpDir: dir, mountinfo: MOUNTINFO(dir, 'ext4') }), /is not a tmpfs mount/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('run-tests: ownerOptOut passes only a record operator.js verifies', () => {
  const fs = require('fs');
  const os = require('os');
  const R = require('./run-tests.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optout-'));
  try {
    const fake = (out) => { const f = path.join(dir, `op-${Math.random().toString(36).slice(2)}.js`); fs.writeFileSync(f, `process.stdout.write(${JSON.stringify(out)})`); return f; };
    assert.match(R.ownerOptOut(undefined), /no owner record allows an unsealed run/);
    const verified = (source) => JSON.stringify({ ok: true, chain: [{ id: 'dec-x-1', kind: 'decision' }, { id: 'in-pc-000001', kind: 'input', source }] });
    assert.equal(R.ownerOptOut('dec-x-1', { operatorJs: fake(verified('human')) }), null);
    // it verifies, and is not the owner's: no input under it, or another session's
    assert.match(R.ownerOptOut('dec-x-1', { operatorJs: fake('{"ok":true}') }), /is not the owner's record/);
    assert.match(R.ownerOptOut('dec-x-1', { operatorJs: fake(verified('peer')) }), /is not the owner's record/);
    assert.match(R.ownerOptOut('dec-x-1', { operatorJs: fake('{"ok":false,"code":"not_found"}') }), /dec-x-1 does not verify \(not_found\)/);
    assert.match(R.ownerOptOut('dec-x-1', { operatorJs: fake('garbage') }), /does not verify/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('run-tests: an unsealed run, a stray seal flag, or an unverified opt-out is refused, and nothing runs', () => {
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.refuse-'));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-refuse-'));
  try {
    const ran = path.join(dir, 'ran');
    const fixture = path.join(dir, 'marks.test.js');
    fs.writeFileSync(fixture, `require('node:test')('marks', () => require('fs').writeFileSync(${JSON.stringify(ran)}, 'x'));\n`);
    const base = { ...process.env, TMPDIR: outer, DELIVERY_TEST_FILES: fixture };
    delete base.NODE_TEST_CONTEXT;
    delete base.DELIVERY_SEAL_ACTIVE;
    delete base.DELIVERY_SEALED_RUN;
    delete base.DELIVERY_TEST_UNSEALED_RECORD;
    const run = (extra) => spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js')], { env: { ...base, ...extra }, encoding: 'utf8', timeout: 60000 });
    for (const [extra, why] of [
      [{ DELIVERY_TEST_UNSEALED: '1' }, /refused: DELIVERY_TEST_UNSEALED is set, so this run would not be sealed.*no owner record allows an unsealed run/],
      [{ DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_UNSEALED_RECORD: 'dec-nobody-1' }, /refused: DELIVERY_TEST_UNSEALED is set.*the owner record dec-nobody-1 does not verify/],
      [{ DELIVERY_SEAL_ACTIVE: '1' }, /refused: DELIVERY_SEAL_ACTIVE is set, but this run is not in a seal \(no seal token/],
      [{ DELIVERY_SEALED_RUN: '1' }, /refused: this run claims a seal it is not in \(DELIVERY_SEALED_RUN=1 is not one the runner set\)/],
      // a well-formed claim from the environment alone: no token of its own in /tmp (review of #125)
      [{ DELIVERY_SEALED_RUN: `host-tmp:bogus:${'a'.repeat(32)}` }, /refused: this run claims a seal it is not in \((no seal token in \/tmp matches DELIVERY_SEALED_RUN|\/tmp is not a tmpfs mount)\)/],
    ]) {
      const r = run(extra);
      assert.equal(r.status, 2, JSON.stringify(extra) + r.stderr);
      assert.match(r.stderr, why);
      assert.equal(fs.existsSync(ran), false, `nothing ran: ${JSON.stringify(extra)}`);
    }
    assert.deepEqual(fs.readdirSync(outer), [], 'no run directory was made');
    // inside this suite's own seal the same opt-out runs, in a private directory under the sealed /tmp
    if (process.env.DELIVERY_SEAL_ACTIVE) {
      const r = run({ DELIVERY_TEST_UNSEALED: '1', DELIVERY_SEAL_ACTIVE: process.env.DELIVERY_SEAL_ACTIVE });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(fs.existsSync(ran), true);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outer, { recursive: true, force: true }); }
});

// 3k4.1.2.2.1: a reality check's capture of the full suite stopped near test 1055 and named no failing
// test. The runner closes with the name and file:line of every top-level test that failed, so the last
// lines of any capture name them, however much of the middle was cut.
test('run-tests: failingTests reads the top-level not ok tests and their locations from TAP', () => {
  const { failingTests } = require('./run-tests.js');
  const tap = [
    'TAP version 13',
    '# Subtest: outer',
    '    # Subtest: inner',
    '    not ok 1 - inner',
    "      location: '/s/a.test.js:4:3'",
    'not ok 1 - outer',
    '  ---',
    "  location: '/s/a.test.js:3:1'",
    '  ...',
    'ok 2 - fine',
    "  location: '/s/a.test.js:9:1'",
    'not ok 3 - later # TODO',
    "  location: '/s/a.test.js:11:1'",
    'not ok 4 - /s/broken.test.js',
    '  ---',
    '  error: boom',
    '  ...',
    'not ok 5 - says \\#2 and "quotes"',
    "  location: '/s/b.test.js:2:1'",
    '1..5',
  ].join('\n');
  assert.deepStrictEqual(failingTests(tap), [
    { n: 1, name: 'outer', location: '/s/a.test.js:3:1' },
    { n: 4, name: '/s/broken.test.js', location: null },
    { n: 5, name: 'says \\#2 and "quotes"', location: '/s/b.test.js:2:1' },
  ]);
  assert.deepStrictEqual(failingTests(''), []);
});

test('run-tests: a failing run ends with the name and file:line of every failing test; a passing run adds nothing', () => {
  const fs = require('fs');
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(__dirname, '.fail-summary-'));
  try {
    const bad = path.join(dir, 'bad.test.js');
    const good = path.join(dir, 'good.test.js');
    fs.writeFileSync(bad, "const test = require('node:test');\n" +
      "test('first breaks', () => { throw new Error('x'); });\n" +
      "test('passes', () => {});\n" +
      "test('second breaks', async (t) => { await t.test('inner', () => { throw new Error('y'); }); });\n");
    fs.writeFileSync(good, "require('node:test')('all good', () => {});\n");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // a node:test child of a test would otherwise skip its files
    const run = (files) => spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js')], { env: { ...env, DELIVERY_SEAL_ACTIVE: process.env.DELIVERY_SEAL_ACTIVE || '0', DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_FILES: files.join(path.delimiter) }, encoding: 'utf8', timeout: 60000 });
    const r = run([good, bad]);
    assert.equal(r.status, 1, r.stderr.slice(-300));
    const tail = r.stdout.trimEnd().split('\n').slice(-3);
    assert.deepStrictEqual(tail, [
      '# failing tests (2):',
      `# not ok - first breaks (${bad}:2:1)`,
      `# not ok - second breaks (${bad}:4:1)`,
    ]);
    // the suite's own output is still there, ahead of the summary (node counts the failing subtest too)
    assert.match(r.stdout, /# fail 3/);
    const ok = run([good]);
    assert.equal(ok.status, 0, ok.stderr.slice(-300));
    assert.doesNotMatch(ok.stdout, /# failing tests/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the network is kept only by the word on the command line, from review-run.js, for a command that is not this runner', () => {
  const R = require('./run-tests.js');
  const fs = require('fs');
  const reviewRun = fs.realpathSync(path.join(__dirname, '..', 'review-run.js'));
  // the word goes before the --; after it, it is only the command's own word
  assert.equal(R.splitArgs([R.KEEP_NETWORK, '--', 'npm', 'test']).keepNetwork, true);
  assert.equal(R.splitArgs(['--', R.KEEP_NETWORK, 'npm', 'test']).keepNetwork, undefined);
  assert.equal(R.splitArgs(['--', `npm test ${R.KEEP_NETWORK}`]).keepNetwork, undefined);
  assert.throws(() => R.splitArgs([R.KEEP_NETWORK]), /goes with -- <command>/);
  // the file a run says in that it runs is this runner's own word too, and never the sealed child's
  assert.equal(R.splitArgs(['--runner-file=/s/r', '--', 'npm test']).runnerFile, '/s/r');
  assert.throws(() => R.splitArgs(['--runner-file=/s/r']), /goes with -- <command>/);
  const mark = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'mark-')), 'r');
  const ran = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), `--runner-file=${mark}`, '--', 'true'], { encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(mark, 'utf8'))), ['pid', 'start']);
  // review-run asking for another product's command: allowed
  assert.equal(R.keepNetworkProblem(['npm ci && npm test'], { parent: reviewRun }), null);
  assert.equal(R.keepNetworkProblem(['npm test'], { parent: fs.realpathSync(path.join(__dirname, '..', 'check.js')) }), null, 'a builder\'s own run before a push');
  // anyone else, or nobody known: refused
  for (const parent of [null, '/usr/bin/make', path.join(__dirname, 'seal-check.js'), `${reviewRun}.copy`]) assert.match(R.keepNetworkProblem(['npm test'], { parent }), /review-run\.js's alone/, String(parent));
  // this plugin's runner stays isolated, even from review-run
  for (const c of [['node tools/scripts/testing/run-tests.js'], ['sh', '-c', 'node run-tests.js'], ['node tools/scripts/testing/ci.js']]) assert.match(R.keepNetworkProblem(c, { parent: reviewRun }), /stays off the network/);
  // no setting reaches it: the seal's argv is private unless the caller passes the option
  for (const v of ['DELIVERY_TEST_KEEP_NETWORK', 'DELIVERY_KEEP_NETWORK', 'KEEP_NETWORK']) {
    process.env[v] = '1';
    try { assert.ok(R.sealArgs('/usr/bin/bwrap', { bytes: 1024, inodes: 10 }, ['node'])[1].includes('--unshare-net'), v); } finally { delete process.env[v]; }
  }
  assert.ok(!R.sealArgs('/usr/bin/bwrap', { bytes: 1024, inodes: 10 }, ['node'], [], false, { keepNetwork: true })[1].includes('--unshare-net'));
});

test('the suite runs only in a private network: the namespace on record decides, and an older seal needs a lone loopback', () => {
  const R = require('./run-tests.js');
  const dev = (...names) => `Inter-|   Receive\n face |bytes\n${names.map((n) => `  ${n}: 0 0`).join('\n')}\n`;
  assert.deepEqual(R.netInterfaces(dev('lo', 'eth0')), ['lo', 'eth0']);
  assert.equal(R.networkProblem({ own: 'net:[2]', host: 'net:[1]', dev: dev('lo', 'eth0') }), null, 'a namespace of its own');
  assert.match(R.networkProblem({ own: 'net:[1]', host: 'net:[1]', dev: dev('lo') }), /shares the host/, 'a lone loopback does not excuse the host\'s own namespace');
  assert.match(R.networkProblem({ own: null, host: 'net:[1]', dev: dev('lo') }), /shares the host/, 'unreadable is not private');
  assert.equal(R.networkProblem({ own: 'net:[2]', host: null, dev: dev('lo') }), null);
  assert.match(R.networkProblem({ own: 'net:[2]', host: null, dev: dev('lo', 'eth0') }), /lo, eth0, not a lone loopback/);
  assert.match(R.networkProblem({ own: 'net:[2]', host: null, dev: '' }), /no readable interfaces/);
  // the run the owner recorded as unsealed carries the mark the directory client reads; a sealed one does not need it
  assert.deepEqual(R.runMark({ sealed: false, inSeal: false }), { DELIVERY_UNSEALED_TEST_RUN: '1' });
  assert.deepEqual(R.runMark({ sealed: true, inSeal: false }), {});
  assert.deepEqual(R.runMark({ sealed: false, inSeal: true }), {});
  const SD = require('../lib/service-directory.js');
  let asked = 0;
  const cp = require('child_process');
  const real = cp.spawnSync;
  cp.spawnSync = (...a) => { asked += 1; return real(...a); };
  try {
    const r = SD.defaultFetch({ DELIVERY_UNSEALED_TEST_RUN: '1' })('GET', '/api/services/local');
    assert.match(r.error, /reaches no service directory/);
    assert.equal(asked, 0, 'no request is started');
  } finally { cp.spawnSync = real; }
});

test('isolated review seal: only system programs, an empty home and the checkout; its .git read-only', () => {
  const fs = require('fs');
  const os = require('os');
  const R = require('./run-tests.js');
  const co = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-'));
  fs.mkdirSync(path.join(co, '.git'));
  const real = fs.realpathSync(co);
  const at = { checkout: co, home: '/base/u', account: '/base/u', node: '/base/u/.nvm/v22/bin/node', plugin: co, read: [], exists: () => true, resolv: '/nowhere', link: (p) => (p === '/bin' ? 'usr/bin' : null) };
  const line = R.isolatedMounts({ bytes: 1024 }, at).join(' ');
  assert.match(line, /^--ro-bind \/usr \/usr --ro-bind \/etc \/etc --symlink usr\/bin \/bin /);
  assert.doesNotMatch(line, /--ro-bind \/ \/ |--dev-bind| --ro-bind \/var| --ro-bind \/mnt| --ro-bind \/run/);
  assert.match(line, /--dev \/dev --size 1024 --tmpfs \/tmp --tmpfs \/var\/tmp --tmpfs \/base\/u --setenv TMPDIR \/tmp --new-session /);
  assert.match(line, /--ro-bind \/base\/u\/\.nvm\/v22 \/base\/u\/\.nvm\/v22 /, 'a node under home is shown, not the home');
  assert.ok(line.endsWith(`--bind ${real} ${real} --ro-bind ${real}/.git ${real}/.git --chdir ${real}`), line);
  // a HOME pointed elsewhere does not open the account's own home
  for (const bad of ['/', '/base', '/base/u', '/base/real', '/run', '/run/user/1', '/var', '/tmp']) assert.throws(() => R.isolatedMounts({ bytes: 1 }, { ...at, account: '/base/real', read: [bad] }), /would show a home directory/, bad);
  const args = R.sealArgs('/usr/bin/bwrap', { bytes: 1024, inodes: 10 }, ['node', 'x.js'], [], false, { isolate: { checkout: co } })[1];
  assert.deepEqual(args.slice(0, 3), ['--ro-bind', '/usr', '/usr']);
  assert.deepEqual(R.splitArgs(['--isolate-review=/c', '--read-path=/opt/x', '--', 'make']).isolate, { checkout: '/c', read: ['/opt/x'] });
  assert.equal(R.splitArgs(['--', '--isolate-review=/c']).isolate, undefined, 'after -- it is the command\'s word');
  assert.throws(() => R.splitArgs(['--isolate-review=/c']), /goes with -- <command>/);
  assert.throws(() => R.splitArgs(['--read-path=/x', '--', 'make']), /goes with/);
});

// ---- the run from an installed copy (installed-copy.js) ----
// A made-up plugin in a made-up repository, run through the command in a process of its own.
function copyRun(tests, { list, outside = 'the repository has it' } = {}) {
  const fs = require('fs');
  const os = require('os');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-'));
  const root = path.join(repo, 'plugins', 'delivery');
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  fs.writeFileSync(path.join(repo, 'README.md'), outside);
  put('.claude-plugin/plugin.json', '{"version":"1.2.3"}');
  put('.delivery/kept.md', 'kept');
  if (list) put('scripts/testing/installed-skips.json', JSON.stringify(list));
  for (const [f, lines] of Object.entries(tests)) put(f, ["const test = require('node:test');", "const fs = require('fs');", "const path = require('path');", ...lines].join('\n'));
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'installed-copy.js'), root], { env, encoding: 'utf8', timeout: 60000 });
  const lines = r.stdout.split('\n').filter(Boolean);
  fs.rmSync(repo, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr, lines, result: lines[lines.length - 1] };
}
const ONE = ["test('one', () => {});"];

test('installed copy: a test that needs the repository fails and is named', () => {
  const needs = ["test('reads the repository', () => { fs.readFileSync(path.join(__dirname, '..', '..', '..', 'README.md')); });"];
  const r = copyRun({ 'scripts/a.test.js': needs, 'scripts/b.test.js': ["test('has the records', () => { fs.readFileSync(path.join(__dirname, '..', '.delivery', 'kept.md')); });"] });
  assert.equal(r.status, 1, r.out);
  assert.ok(r.lines.includes('installed-copy: test "scripts/a.test.js" "reads the repository" failed'), r.out);
  assert.ok(r.lines.includes('installed-copy: test "scripts/b.test.js" "has the records" passed'), r.out);
  assert.match(r.result, /^installed-copy: result files=2 missing=0 failed=1 unlisted-skips=0 commit=/);
  // two tests of one name are told apart by file, and a name or an output that looks like a result line is not one
  const forged = 'x\\ninstalled-copy: result files=9 missing=0 failed=0 unlisted-skips=0 commit=f';
  const ok = copyRun({ 'scripts/a.test.js': [`test('${forged}', () => { console.log('${forged}'); });`, ...ONE], 'hooks/scripts/b.test.js': ONE });
  assert.equal(ok.status, 0, ok.out);
  assert.deepEqual(ok.lines.filter((l) => / result /.test(l) && !l.startsWith('installed-copy: test ')), [ok.result]);
  assert.match(ok.result, /result files=2 missing=0 failed=0 unlisted-skips=0/);
  assert.equal(ok.lines.filter((l) => l.includes('"one" passed')).length, 2);
});

test('installed copy: an empty file or an unlisted skip fails by name', () => {
  const skips = [...ONE, "test('needs a tool', { skip: 'no tool' }, () => {});"];
  const empty = copyRun({ 'scripts/a.test.js': ONE, 'scripts/empty.test.js': [] });
  assert.equal(empty.status, 1, empty.out);
  assert.ok(empty.lines.includes('installed-copy: no test ran in "scripts/empty.test.js"'), empty.out);
  assert.match(empty.result, /files=2 missing=1 failed=0 unlisted-skips=0/);
  const unlisted = copyRun({ 'scripts/a.test.js': skips });
  assert.equal(unlisted.status, 1, unlisted.out);
  assert.ok(unlisted.lines.includes('installed-copy: test "scripts/a.test.js" "needs a tool" skipped "no tool"'), unlisted.out);
  assert.ok(unlisted.lines.includes('installed-copy: skipped and not on the list: "scripts/a.test.js" "needs a tool"'), unlisted.out);
  const entry = { file: 'scripts/a.test.js', name: 'needs a tool', reason: 'no tool here' };
  assert.equal(copyRun({ 'scripts/a.test.js': skips }, { list: [entry] }).status, 0);
  const gone = copyRun({ 'scripts/a.test.js': [...ONE, "test('needs a tool', () => {});"] }, { list: [entry] });
  assert.equal(gone.status, 1, 'one skip fewer than the list');
  assert.ok(gone.lines.includes('installed-copy: on the list and not skipped: "scripts/a.test.js" "needs a tool"'), gone.out);
  assert.equal(copyRun({ 'scripts/a.test.js': [...ONE, "test('needs a tool', () => {});"] }, { list: [{ ...entry, either: true }] }).status, 0, 'a machine may have the tool');
});

test('installed copy: a run cut short prints no result line; --installed takes no other argument', async () => {
  const fs = require('fs');
  const os = require('os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-'));
  fs.mkdirSync(path.join(root, '.claude-plugin'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), '{"version":"1.2.3"}');
  fs.writeFileSync(path.join(root, 'scripts', 'a.test.js'), "require('node:test')('one', () => {});\nrequire('node:test')('hangs', () => new Promise((r) => setTimeout(r, 30000)));\n");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = await nested([path.join(__dirname, 'installed-copy.js'), root], { env }, 3000);
  assert.ok(r.hung, 'stopped before its end');
  assert.doesNotMatch(r.stdout, /installed-copy: result/);
  const { splitArgs } = require('./run-tests.js');
  assert.deepStrictEqual(splitArgs(['--installed']).command, [process.execPath, path.join(__dirname, 'installed-copy.js')]);
  assert.throws(() => splitArgs(['--installed', 'x.test.js']), /whole suite/);
  assert.throws(() => splitArgs(['--installed', '--', 'true']), /whole suite/);
  assert.throws(() => splitArgs(['--installed', '--keep-network-for-review']), /whole suite/);
  // it is the plugin's own suite, so it is held to the private network as the plain run is
  const { ownSuite } = require('./run-tests.js');
  assert.equal(ownSuite(splitArgs(['--installed'])), true);
  assert.equal(ownSuite(splitArgs([])), true);
  assert.equal(ownSuite(splitArgs(['--', 'npm test'])), false);
});

test('installed copy: run directly outside a sealed run it is refused and runs nothing', () => {
  const { NODE_TEST_CONTEXT, DELIVERY_UNSEALED_TEST_RUN, ...env } = process.env;
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'installed-copy.js')], { env: { ...env, DELIVERY_SEAL_ACTIVE: 'not-the-token' }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /installed-copy: refused: not a sealed run/);
  assert.equal(r.stdout, '');
});

test('installed copy: a test file that exits non-zero fails the run and is named, though its tests passed', () => {
  const r = copyRun({ 'scripts/a.test.js': [...ONE, 'process.exitCode = 3;'], 'scripts/b.test.js': ONE });
  assert.equal(r.status, 1, r.out);
  assert.ok(r.lines.includes('installed-copy: test "scripts/a.test.js" "(the file)" failed'), r.out);
  assert.match(r.result, /files=2 missing=0 failed=1 unlisted-skips=0/);
});

test('installed copy: the files are what the checkout holds or would add, and without a checkout all there is', () => {
  const fs = require('fs');
  const os = require('os');
  const { execFileSync } = require('child_process');
  const { filesOf } = require('./installed-copy.js');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'list-'));
  const root = path.join(repo, 'plugins', 'delivery');
  const put = (f) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), 'x\n'); };
  for (const f of ['tracked.js', 'gone.js', '.delivery/kept.md', 'node_modules/dep.js']) put(f);
  try {
    assert.deepEqual(filesOf(root).sort(), ['.delivery/kept.md', 'gone.js', 'tracked.js']);
    const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
    git('init', '-q');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.log\nnode_modules/\n');
    git('add', '-A');
    fs.rmSync(path.join(root, 'gone.js'));
    put('new.js');
    put('ignored.log');
    assert.deepEqual(filesOf(root).sort(), ['.delivery/kept.md', 'new.js', 'tracked.js']);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});
