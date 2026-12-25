// scripts/testing/role-env.js — clears a role session's own variables from a test file's process.env.
//
// Why: run-tests.js clears DELIVERY_*, BEADS_* and BD_ACTOR before it starts the suite, because the
// scripts under test read them (the watchdog takes the caller's role, project root and wake from them).
// A reality check runs a story's test files straight from its role session instead, with that role's
// variables set, and the watchdog tests then fail there while passing in CI (hjx.1.1.2: four not ok on
// 27b7b86). A test file that requires this first sees the environment CI sees, however it is started.
// The seal's own variables are kept: run-tests.js sets them for the run, and the sweep and the
// watchdog's sealed-run check read them.
const { cleanEnv } = require('./run-tests.js');

const SEAL_VARS = ['DELIVERY_SEAL_ACTIVE', 'DELIVERY_SEALED_RUN', 'DELIVERY_TMP_REGISTRY', 'DELIVERY_UNSEALED_TEST_RUN'];

// The Claude configuration becomes a fresh empty directory too (hjx.1.1.4). Run from the installed
// plugin, as a reality check runs it, this plugin sits under the host's <config>/plugins/cache, and every
// watchdog run a test made then ran the real self-update against the host's install (lib/self-update.js
// findInstall): it fetched the host's marketplace clone and read its installed versions, so a run woke
// differently whenever the host's main was ahead, and slowly. From a checkout (CI, the sealed runner)
// the plugin is under no configuration, which is what this makes every run see.
// Each call's configuration directory, removed when the test process exits (rv-220): an unsealed run from a
// role session, as a reality check runs one, has the host's /tmp, which would keep one per test file. One
// exit handler for all of them, so a file that calls this many times adds no listener per call.
const made = new Set();
let reaping = false;
function reapOnExit() {
  if (reaping) return;
  reaping = true;
  process.once('exit', () => { for (const d of made) { try { require('fs').rmSync(d, { recursive: true, force: true }); } catch (err) { /* gone already */ } } });
}

// True when this process runs inside a bubblewrap seal made around it (pid 1 is bubblewrap, /tmp a tmpfs of
// its own, the account's home directory not mounted), proven here and by run-tests.js's own check, and then carries the seal the way the
// runner hands it to a suite: a token in /tmp, named in DELIVERY_SEAL_ACTIVE. A token already there (an
// earlier test file's) is taken as it is, once it matches. False on a host, where nothing is claimed.
function adoptOuterSeal(env) {
  const fs = require('fs');
  const path = require('path');
  const R = require('./run-tests.js');
  const file = path.join('/tmp', R.SEAL_FILE);
  let token = null;
  try { token = fs.readFileSync(file, 'utf8').trim(); } catch (err) { token = null; }
  // Always, token or no token: pid 1 is bubblewrap and the account's own home directory is not mounted. A
  // token file alone proves nothing (a host with a tmpfs /tmp can hold a stale one), and a bubblewrap that
  // binds the real home (another tool's sandbox) is not a seal: a test there could reach the real machine.
  let init = null;
  try { init = fs.readFileSync('/proc/1/comm', 'utf8').trim(); } catch (err) { init = null; }
  if (init !== 'bwrap') return false;
  let home = null;
  try { home = require('os').userInfo().homedir; } catch (err) { return false; }
  if (!home || fs.existsSync(home)) return false;
  if (R.sealProblem({ sealActive: token || '1' })) return false;
  if (!token) {
    token = require('crypto').randomBytes(16).toString('hex');
    try { fs.writeFileSync(file, token, { flag: 'wx' }); } catch (err) { return false; }
  }
  env.DELIVERY_SEAL_ACTIVE = token;
  if (!env.DELIVERY_TMP_REGISTRY) env.DELIVERY_TMP_REGISTRY = path.join('/tmp', '.delivery-tmp-registry');
  return true;
}

function clearRoleEnv(env = process.env, { outerSeal = env === process.env ? adoptOuterSeal : () => true, ownTmp = env === process.env } = {}) {
  const keep = new Set(Object.keys(cleanEnv(env)));
  for (const k of Object.keys(env)) if (!keep.has(k) && !SEAL_VARS.includes(k)) delete env[k];
  // No test reaches the host's own systemd user manager (hjx.1.6.10.1.2): a wake or a start would put
  // its process in a real scope, and under the sealed runner's own process namespace systemd cannot see
  // the process, so the scope fails and the test's fake session never runs. A test that means a manager
  // gives one of its own (a runtime directory and a fake systemd-run).
  delete env.XDG_RUNTIME_DIR;
  // nor reads the transcript of the session running it
  delete env.CLAUDE_CODE_SESSION_ID;
  // A test file started on its own (node --test <file>), not by run-tests.js, carries no seal variable.
  // Inside a bubblewrap sandbox the caller made around it, the seal is proven here as run-tests.js proves
  // it, and the file then sees what the suite gives it. With no seal at all it is still a test run, and
  // the code that keeps a test off the machine (the watchdog's host jobs and revive, the service
  // directory) goes by the run's mark, so it gets the mark an unsealed run carries. Without either, such
  // a file read the machine's real sessions and units, and gave one result on a host and another in a
  // clean sandbox. A seal the runner made (its variables are set) is left as it is.
  const fs = require('fs');
  if (!SEAL_VARS.some((k) => env[k] !== undefined) && !outerSeal(env)) {
    env.DELIVERY_UNSEALED_TEST_RUN = '1';
  }
  // Every test process gets one temporary directory of its own, which every fixture of this process and of the
  // processes it starts lands in (os.tmpdir() reads TMPDIR), removed when it exits. An unsealed run has no
  // private /tmp to be thrown away with it: run file by file on a host, the suite used up every inode of its
  // /tmp. A sealed run's /tmp has a cap on inodes, and with every file's folders kept to the end of the run the
  // suite passed it as it grew; now only the files running at the same time count. What must stay in /tmp
  // itself (the seal's token, the sweep's registry) is named there in full and does not follow TMPDIR.
  // A process started by a test process inherits the directory and makes none of its own. One that is killed
  // leaves its directory to the run's /tmp, or on a host to whoever clears that.
  if (ownTmp && !/(^|\/)delivery-test-[^/]+(\/|$)/.test(String(env.TMPDIR || ''))) {
    const own = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'delivery-test-'));
    env.TMPDIR = own;
    made.add(own);
  }
  // Nor is a test file's process a command of the session that started the run: which session runs a command is
  // read from the processes above it (lib/session-identity.js), and a test file started from a role session would
  // have that session above it. A test that means a session gives its own process tree (testing/fake-procs.js).
  // Set in code, for this process only, and honoured only while node runs a test file.
  if (env === process.env) require('../lib/session-identity.js').useProcsForTests(require('./fake-procs.js').noSession());
  // Nor does a test file start the host's `claude` or read its open sessions: a result then depended on who worked on
  // the machine, and on there being a `claude` at all (CI has none). A stand-in comes first on the PATH; a test that
  // means another puts its own before it.
  const bin = require('path').join(__dirname, 'bin');
  const sep = require('path').delimiter;
  if (env === process.env && !String(env.PATH || '').split(sep).includes(bin)) env.PATH = `${bin}${sep}${env.PATH || ''}`;
  env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'claude-config-'));
  made.add(env.CLAUDE_CONFIG_DIR);
  reapOnExit();
  return env;
}

// Whether a test file's first statement is the call to clearRoleEnv() from this file (hjx.1.1.3). Every
// test file makes it, not only those whose code reads a role variable today: which of them does changes
// with any require, and one require that loads a reader ahead of the call is enough to see the role's
// variables. Leading comments, blank lines, a shebang and 'use strict' may come first.
const CALL = /^require\((['"])([^'"]+)\1\)\.clearRoleEnv\(\);/;
function firstStatementClears(text, fromDir) {
  const path = require('path');
  let rest = String(text);
  for (;;) {
    const before = rest;
    rest = rest.replace(/^\s+/, '').replace(/^#![^\n]*/, '').replace(/^\/\/[^\n]*/, '').replace(/^\/\*[\s\S]*?\*\//, '').replace(/^(['"])use strict\1;?/, '');
    if (rest === before) break;
  }
  const m = CALL.exec(rest);
  return Boolean(m) && path.resolve(fromDir, m[2]) === __filename;
}

module.exports = { clearRoleEnv, firstStatementClears, SEAL_VARS };
