#!/usr/bin/env node
// The plugin's whole test suite, run with the team's role settings cleared.
//
// Why: the plugin is reviewed and built by its own role sessions, and a role session carries
// DELIVERY_* (and beads) variables that the hooks and scripts under test read. Inherited, they make
// about 70 tests fail that pass in CI. A reviewer's lane cannot prefix a command with `env -u`, so
// the clearing lives here, and this one command is what CI, builders and reviewers all run.
// Extra arguments go to `node --test` (for example --test-name-pattern), except --clock <iso>, which
// runs the suite with every node process's clock moved to that instant (fake-clock.js).
// `run-tests.js [--clock <iso>] -- <command...>` runs any other command instead of delivery's suite,
// through the shell in the current directory, in the same seal with the same caps, guard, signal
// handling and cleanup: a product's own test_command, whatever its language (Copilot on #117). One
// word after -- is a shell line as written (`-- 'npm ci && npm test'`); several are quoted one by one.
// `run-tests.js --installed` runs the suite from a copy laid out as an install (installed-copy.js), sealed the same way.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// by prefix, never a list: a role session sets more of them over time (hjx.1.1.3)
const ROLE_VARS = /^(DELIVERY_|BEADS_|BD_)/;
function cleanEnv(from) {
  const env = {};
  for (const [k, v] of Object.entries(from)) if (!ROLE_VARS.test(k)) env[k] = v;
  return env;
}

// This plugin's own suite gets the variables named here and no other, so that a run here and GitHub's see the same: its
// machines set NVM_DIR, a developer's machine sets others, and a test that inherited one passed here and failed there.
// GITHUB_ACTIONS stays: what may be skipped where there is no main branch must run there. A variable a test needs, it sets.
const SUITE_VARS = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z_]+|TERM|TZ|NODE_OPTIONS|TEST_CLOCK_OFFSET_MS|GITHUB_ACTIONS)$/;
const suiteEnv = (from) => Object.fromEntries(Object.entries(from).filter(([k]) => SUITE_VARS.test(k)));

// every scripts/**/*.test.js and hooks/scripts/*.test.js, the set CI ran before this runner existed, and evals/*.test.js
function testFiles(root) {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.test.js')) files.push(p);
    }
  })(path.join(root, 'scripts'));
  const hooks = path.join(root, 'hooks', 'scripts');
  if (fs.existsSync(hooks)) for (const e of fs.readdirSync(hooks)) if (e.endsWith('.test.js')) files.push(path.join(hooks, e));
  // the role evaluation harness's own tests (evals/*.test.js; they call no model)
  const evals = path.join(root, 'evals');
  if (fs.existsSync(evals)) for (const e of fs.readdirSync(evals)) if (e.endsWith('.test.js')) files.push(path.join(evals, e));
  return files.sort();
}

// Test files named on the command line run alone, never added to the whole list. review-run.js reads this
// name in a head's runner to tell that it does so.
const NAMED_FILES_ONLY = '--run-named-files';
// the pattern of the files it takes by name, for a team that runs them with no setting of its own
const NAMED_PATTERNS = ['**/*.test.js'];
const namedFiles = (rest) => rest.filter((a) => !a.startsWith('-') && a.endsWith('.test.js'));
// These files run through node:test's run(), which takes each as a file name: `node --test` reads its
// arguments as patterns, so a name holding [ or * matched other files, or none and still passed. A file
// in which no test ran fails the run: node itself reports an empty file as one test passed.
function runNamed(files) {
  const { run } = require('node:test');
  const { tap } = require('node:test/reporters');
  const paths = files.map((f) => path.resolve(f));
  const ran = new Set();
  let failed = false;
  const events = run({ files: paths, concurrency: true });
  const seen = (d) => {
    const file = d.file && path.resolve(d.file);
    // the entry node adds for the file itself is named by its path
    if (!file || d.skip !== undefined || d.todo !== undefined || (d.details && d.details.type === 'suite') || path.resolve(d.name) === file) return;
    ran.add(file);
  };
  events.on('test:pass', seen);
  events.on('test:fail', (d) => { seen(d); if (d.todo === undefined) failed = true; });
  events.compose(tap).pipe(process.stdout);
  process.on('beforeExit', () => {
    const none = paths.filter((p) => !ran.has(p));
    if (none.length && !failed) process.stderr.write(`run-tests: no test ran in ${none.map((p) => path.relative(process.cwd(), p)).join(', ')}\n`);
    process.exitCode = failed || none.length ? 1 : 0;
  });
}

// --clock <iso> is the runner's own; the rest pass through to `node --test`, or after -- are a command
// review-run.js and check.js alone may ask for this, for another product's test command whose install step needs the
// network. It is a word on this runner's own command line, before the --: no environment variable and no
// product setting can turn it on, and a command after the -- that holds it is only that command's word.
// where this process writes { pid, start } of itself, for whoever must know that it runs after the script that started
// it was killed (lib/run-queue.js)
const RUNNER_FILE = '--runner-file=';
const KEEP_NETWORK = '--keep-network-for-review';
// Another product's code, run for a review: it may write only to its own checkout and temporary space.
// It sees the system's program directories read-only, an empty home and nothing else of the host, and the
// checkout's .git is read-only, so nothing a head's tests do reaches a later git call.
// --read-path adds a directory the product's toolchain needs, read-only. Asking for less access is not
// guarded: any caller may.
const ISOLATE = '--isolate-review=';
const READ_PATH = '--read-path=';
function splitArgs(argv) {
  const rest = [];
  let isolate = null;
  const read = [];
  let clock = null;
  let command = null;
  let keepNetwork = false;
  let runnerFile = null;
  let installed = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') { command = argv.slice(i + 1); break; }
    if (argv[i] === KEEP_NETWORK) keepNetwork = true;
    else if (argv[i].startsWith(RUNNER_FILE)) runnerFile = argv[i].slice(RUNNER_FILE.length);
    else if (argv[i] === '--installed') installed = true;
    else if (argv[i].startsWith(ISOLATE)) isolate = argv[i].slice(ISOLATE.length);
    else if (argv[i].startsWith(READ_PATH)) read.push(argv[i].slice(READ_PATH.length));
    else if (argv[i] === '--clock') clock = argv[++i];
    else if (argv[i].startsWith('--clock=')) clock = argv[i].slice('--clock='.length);
    else rest.push(argv[i]);
  }
  if (installed) {
    if (command !== null || rest.length || keepNetwork || isolate !== null || read.length) throw new Error('--installed runs the whole suite: no command and no other argument, but --clock');
    command = [process.execPath, path.join(__dirname, 'installed-copy.js')];
  }
  if (clock !== null && !Number.isFinite(Date.parse(clock))) throw new Error(`--clock needs a date, got ${JSON.stringify(clock)}`);
  if (command !== null && !command.length) throw new Error('-- needs the command to run after it');
  if (command !== null && rest.length) throw new Error(`only --clock goes before -- <command>; ${rest.join(' ')} is for node --test`);
  if (keepNetwork && command === null) throw new Error(`${KEEP_NETWORK} goes with -- <command>`);
  if (runnerFile !== null && command === null) throw new Error(`${RUNNER_FILE}<file> goes with -- <command>`);
  if (isolate !== null && (command === null || !path.isAbsolute(isolate))) throw new Error(`${ISOLATE}<absolute checkout> goes with -- <command>`);
  if (read.length && isolate === null) throw new Error(`${READ_PATH} goes with ${ISOLATE}`);
  const kept = { ...(runnerFile !== null ? { runnerFile } : {}), ...(installed ? { installed: true } : {}), ...(keepNetwork ? { keepNetwork: true } : {}), ...(isolate !== null ? { isolate: { checkout: isolate, read } } : {}) };
  return command === null ? { clock, rest } : { clock, rest, command, ...kept };
}

// the script the process that started this one is running (argv[1] of its command line), or null
function parentScript(ppid = process.ppid) {
  try {
    const a = fs.readFileSync(`/proc/${ppid}/cmdline`, 'utf8').split('\0');
    return a[1] ? fs.realpathSync(a[1]) : null;
  } catch (e) { return null; }
}
// null when this run may keep the host's network, else why not: its parent is this plugin's own
// review-run.js or check.js, and the command does not name this runner. A guard against a mistake, not a boundary: a
// process on the host that could fake its parent already has the network. What keeps this plugin's suite
// off the host is networkProblem below, which the suite itself checks wherever it was started from.
function keepNetworkProblem(command, { parent = parentScript(), callers = ['review-run.js', 'check.js'].map((f) => path.join(__dirname, '..', f)) } = {}) {
  const own = callers.map((f) => { try { return fs.realpathSync(f); } catch (e) { return null; } }).filter(Boolean);
  if (!own.includes(parent)) return `${KEEP_NETWORK} is review-run.js's alone, and check.js's`;
  if (require('../lib/test-command.js').OWN_RUNNER.test(shellLine(command))) return `${KEEP_NETWORK} is refused for this plugin's own test runner, whose suite stays off the network`;
  return null;
}

// whether a run is this plugin's own suite: --installed runs it too, though as a command
const ownSuite = ({ command, installed }) => !command || Boolean(installed);

// the shell line a command runs as: one word as written, several quoted one by one
const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);
const shellLine = (command) => (command.length === 1 ? command[0] : command.map(shellQuote).join(' '));

// The offset is from the real clock: a runner already under a moved one (the suite's own test of
// --clock, run with --clock) takes the inherited offset off first, and does not preload twice.
function clockEnv(clock, env) {
  if (!clock) return {};
  const realNow = Date.now() - (Number(env.TEST_CLOCK_OFFSET_MS) || 0);
  const preload = `--require ${JSON.stringify(path.join(__dirname, 'fake-clock.js'))}`;
  const opts = env.NODE_OPTIONS || '';
  return { TEST_CLOCK_OFFSET_MS: String(Date.parse(clock) - realNow), NODE_OPTIONS: opts.includes(preload) ? opts : `${opts} ${preload}`.trim() };
}

module.exports = { cleanEnv, suiteEnv, testFiles, ownSuite, splitArgs, clockEnv, shellLine, NAMED_FILES_ONLY };

// ---- the sealed run (hjx, dec-chief-of-staff-000014) ----
// A run leaves nothing in the host's /tmp, whatever happens to it. The suite runs inside bubblewrap
// with a private /tmp (a fresh tmpfs capped in size) that the kernel destroys when the run ends, also
// when it is killed or crashes (--die-with-parent): leftover fixtures filled devbox's /tmp on
// 2026-11-01 when runs were killed before their cleanup ran. Temp files are not relocated anywhere.
// tmpfs inodes cannot be capped from an unprivileged sandbox, so the sealed run polls its own /tmp and
// stops the suite past the inode cap. Without bubblewrap (macOS, a host without it), or with
// DELIVERY_TEST_UNSEALED=1, the run is refused: an unsealed run killed before its cleanup leaves its
// directory in the host's /tmp, which the owner ruled out. Two cases still run unsealed, in a private
// directory removed at the end: inside a proven seal (the suite's own tests of this runner, whose /tmp
// is the outer run's tmpfs), and an opt-out the owner recorded (DELIVERY_TEST_UNSEALED_RECORD=<id>,
// checked with operator.js verify).
//
// A seal is proven, never taken from a flag: a stray DELIVERY_SEAL_ACTIVE=1 or DELIVERY_SEALED_RUN=1
// once turned sealing off silently. The sealed child checks that /tmp is a tmpfs mounted apart from the
// host's /tmp (the parent passes its /tmp mount id), and that /tmp/.delivery-seal holds the random token
// the parent named in DELIVERY_SEALED_RUN: bubblewrap writes that file into the fresh tmpfs from the
// parent's stdin, so an environment variable alone cannot claim a seal, even on a host whose own /tmp
// is a tmpfs (review of #125). The suite gets DELIVERY_SEAL_ACTIVE=<token>; a nested run trusts its
// flag only when that file in a tmpfs /tmp holds the same token. Anything else that claims a seal is
// refused with the reason.
//
// A seal made by delivery 0.43.18 or earlier (review-run.js of an installed plugin wraps a pull
// request's own run-tests.js in it) sets DELIVERY_SEAL_ACTIVE=1 and writes no token. It is accepted
// only when it is proven the other way: /tmp is a tmpfs holding no token file, and process 1 of this
// pid namespace is bubblewrap, which on a host is never the case. The run then writes its own token
// there, so runs nested in it are held to the token as usual (review of #125).
const MB = 1024 * 1024;
const SEAL_FILE = '.delivery-seal';
// the mount over a path in /proc/self/mountinfo, { id, fstype }, or null (no /proc: macOS); the last
// line for that mount point wins, as a later mount covers an earlier one
function mountAt(dir, mountinfo) {
  let text = mountinfo;
  if (text === undefined) { try { text = fs.readFileSync('/proc/self/mountinfo', 'utf8'); } catch (e) { return null; } }
  let found = null;
  for (const line of String(text).split('\n')) {
    const [pre, post] = line.split(' - ');
    if (!post) continue;
    const f = pre.split(' ');
    if (f[4] === dir) found = { id: f[0], fstype: post.split(' ')[0] };
  }
  return found;
}
const readToken = (dir) => { try { return fs.readFileSync(path.join(dir, SEAL_FILE), 'utf8').trim(); } catch (e) { return null; } };
// the name of process 1 in this pid namespace: bwrap inside a seal made with --unshare-pid
function initName() {
  try { return fs.readFileSync('/proc/1/comm', 'utf8').trim(); } catch (e) { return null; }
}
// null when this process runs in a proven seal, else why not. claim is DELIVERY_SEALED_RUN (the sealed
// child: host-tmp:<the host /tmp mount id, or none>:<token>) or DELIVERY_SEAL_ACTIVE (a nested run: the
// token, or 1 from a seal of 0.43.18 or earlier)
function sealProblem({ sealedRun, sealActive, tmpDir = '/tmp', mountinfo, init = initName } = {}) {
  const m = mountAt(tmpDir, mountinfo);
  if (!m || m.fstype !== 'tmpfs') return `${tmpDir} is not a tmpfs mount`;
  const token = readToken(tmpDir);
  if (sealedRun !== undefined) {
    const host = /^host-tmp:(\S+):([0-9a-f]{32})$/.exec(String(sealedRun));
    if (!host) return `DELIVERY_SEALED_RUN=${sealedRun} is not one the runner set`;
    if (host[1] === m.id) return `${tmpDir} is the host's own mount`;
    if (token !== host[2]) return `no seal token in ${tmpDir} matches DELIVERY_SEALED_RUN`;
    return null;
  }
  if (String(sealActive) === '1' && token === null) return init() === 'bwrap' ? null : `no seal token in ${tmpDir} matches DELIVERY_SEAL_ACTIVE, and this is not a bubblewrap seal`;
  if (!token || token !== String(sealActive)) return `no seal token in ${tmpDir} matches DELIVERY_SEAL_ACTIVE`;
  return null;
}
// The host's network namespace, as the run that made the seal read it: the sealed child keeps it in its
// private /tmp, so every run nested in the seal can compare its own with it.
const HOST_NET_FILE = '.delivery-seal-host-net';
const netNamespace = () => { try { return fs.readlinkSync('/proc/self/ns/net'); } catch (e) { return null; } };
const netInterfaces = (dev) => String(dev || '').split('\n').slice(2).map((l) => l.split(':')[0].trim()).filter(Boolean);
// null when this process is in a private network, else why not. With the host's namespace on record, it
// must differ from this one. A seal that recorded none (an older runner's) counts only with a lone loopback.
function networkProblem({ own = netNamespace(), host = readHostNet(), dev = readNetDev() } = {}) {
  if (host) return own && own !== host ? null : 'it shares the host\'s network namespace';
  const names = netInterfaces(dev);
  return names.length === 1 && names[0] === 'lo' ? null : `its network has ${names.join(', ') || 'no readable interfaces'}, not a lone loopback`;
}
function readHostNet(tmpDir = '/tmp') { try { return fs.readFileSync(path.join(tmpDir, HOST_NET_FILE), 'utf8').trim() || null; } catch (e) { return null; } }
function readNetDev() { try { return fs.readFileSync('/proc/net/dev', 'utf8'); } catch (e) { return ''; } }
// what a run the owner recorded as unsealed carries instead of a seal: no seal is claimed by it, and the
// service directory's client treats it as a test run, so that exception still cannot post to a real directory
const UNSEALED_MARK = { DELIVERY_UNSEALED_TEST_RUN: '1' };
const runMark = ({ sealed, inSeal }) => (sealed || inSeal ? {} : UNSEALED_MARK);
// a seal flag counts as set unless it is empty or 0
const claimed = (v) => v !== undefined && v !== '' && v !== '0';
// null when the id verifies (operator.js verify, run from here) and is the owner's own record by the
// gates' check (gate-context ownerRecord), else why not: a role's own valid record is no opt-out
function ownerOptOut(id, { operatorJs = path.join(__dirname, '..', 'operator.js'), cwd = process.cwd(), env = process.env } = {}) {
  if (!id) return 'no owner record allows an unsealed run (DELIVERY_TEST_UNSEALED_RECORD=<record id>)';
  const r = spawnSync(process.execPath, [operatorJs, 'verify', String(id), '--json'], { cwd, env, encoding: 'utf8', timeout: 30000 });
  let v = null;
  try { v = JSON.parse(r.stdout); } catch (e) { /* not json */ }
  if (!v || v.ok !== true) return `the owner record ${id} does not verify (${(v && v.code) || (r.stderr || '').trim().split('\n')[0] || 'no answer'})`;
  const owner = require('../lib/gate-context.js').ownerRecord(cwd, String(id), () => v);
  return owner.ok ? null : `${id} is not the owner's record (${owner.why})`;
}
const caps = (env) => ({
  bytes: (Number(env.DELIVERY_TEST_TMP_MB) || 2048) * MB,
  inodes: Number(env.DELIVERY_TEST_TMP_INODES) || 200000,
});
function bwrapPath(env) {
  for (const d of String(env.PATH || '').split(path.delimiter).concat(['/usr/bin', '/bin'])) {
    const p = path.join(d, 'bwrap');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (e) { /* next */ }
  }
  return null;
}
// the bwrap argv that seals a run: the host as it is, a private capped /tmp, gone with the parent, and a
// network of its own holding only a loopback (bubblewrap brings it up, for the tests' own fake servers):
// no test can reach a service on the host, whatever environment its process was started with. A host
// that cannot create that namespace fails the run with bubblewrap's error; it never runs unsealed.
// `keep` are host directories under /tmp bound back over the fresh tmpfs (after it, so they show
// through): the run's own checkout and this runner, when they live there (Copilot on #117). With
// `tokenFromStdin`, bubblewrap writes what it reads on stdin to /tmp/.delivery-seal in the fresh tmpfs.
// A cgroup namespace of its own, where the host allows one: a run started from a role session's unit (a
// builder's or a reviewer's own session, a session Claude Code's background service hosts inside the Chief of
// Staff's unit) showed that unit as the cgroup of every process in the seal, and the scripts a test starts,
// which read their own processes (lib/session-identity.js), were all refused as detached inside that unit.
function sealArgs(bwrap, cap, argv, keep = [], tokenFromStdin = false, { keepNetwork = false, isolate = null } = {}) {
  const binds = keep.flatMap((p) => ['--bind', p, p]);
  const token = tokenFromStdin ? ['--file', '0', `/tmp/${SEAL_FILE}`] : [];
  const mounts = isolate ? isolatedMounts(cap, isolate) : ['--dev-bind', '/', '/', '--size', String(cap.bytes), '--tmpfs', '/tmp', ...binds];
  return [bwrap, [...mounts, ...token, '--proc', '/proc', '--die-with-parent', '--unshare-pid', '--unshare-cgroup-try', ...(keepNetwork ? [] : ['--unshare-net']), '--', ...argv]];
}
// Only what is listed is there at all: a host's sockets (some with administrator rights), data and
// other users' files are absent, not merely read-only, since a read-only socket still accepts a
// connection. The system's program directories are shown read-only; --chdir and the checkout come last.
const SYSTEM = ['/usr', '/etc', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/opt', '/sys'];
function isolatedMounts(cap, { checkout, read = [], home = require('os').homedir(), account = accountHome(), node = process.execPath, plugin = path.join(__dirname, '..', '..'), exists = fs.existsSync, resolv = '/etc/resolv.conf', link = linkOf }) {
  const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return p; } };
  if (!home || home === '/') throw new Error('the home directory is not known, so it cannot be left out');
  // a node installed under a home directory is shown: its install directory, never a home itself
  const homes = [...new Set([home, account].filter(Boolean))];
  const holdsHome = (p) => p === '/' || homes.some((h) => h === p || h.startsWith(`${p}/`));
  const bin = path.dirname(real(node));
  const nodeDir = path.basename(bin) === 'bin' && !homes.some((h) => holdsHome(path.dirname(bin)) || path.dirname(bin) === path.join(h, '.local')) ? path.dirname(bin) : bin;
  const dns = real(resolv).startsWith('/run/') ? [path.dirname(real(resolv))] : [];
  const wanted = read.map(real).find((p) => holdsHome(p) || p === '/run' || p.startsWith('/run/') || p === '/var' || p === '/tmp');
  if (wanted) throw new Error(`${READ_PATH}${wanted} would show a home directory, running programs' sockets or the whole host`);
  const system = SYSTEM.filter((p) => exists(p)).flatMap((p) => { const to = link(p); return to ? ['--symlink', to, p] : ['--ro-bind', p, p]; });
  const shown = [...new Set([...dns, nodeDir, real(plugin), ...read.map(real)])].filter((p) => exists(p));
  const co = real(checkout);
  const git = path.join(co, '.git');
  return [...system, '--dev', '/dev', '--size', String(cap.bytes), '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--tmpfs', home, '--setenv', 'TMPDIR', '/tmp', '--new-session',
    ...shown.flatMap((p) => ['--ro-bind', p, p]), '--bind', co, co, ...(exists(git) ? ['--ro-bind', git, git] : []), '--chdir', co];
}
function linkOf(p) { try { return fs.lstatSync(p).isSymbolicLink() ? fs.readlinkSync(p) : null; } catch (e) { return null; } }
// the home the account database names, whatever HOME says
function accountHome() { try { return require('os').userInfo().homedir; } catch (e) { return null; } }
// the directories a sealed run needs that the private /tmp would hide: the directory it runs in and
// the plugin it runs from, each when it lies under /tmp (never /tmp itself, which is the seal)
function keepPaths(dirs) {
  const real = (d) => { try { return fs.realpathSync(d); } catch (e) { return null; } };
  const out = [];
  for (const d of dirs.map(real)) if (d && /^\/tmp\/./.test(d) && !out.some((k) => d === k || d.startsWith(`${k}/`))) out.push(d);
  return out;
}
// inodes in use on a mount, or null when it cannot be read: the sealed run's /tmp is its own tmpfs,
// so the mount's count is the run's count
function inodesUsed(dir) {
  try { const s = fs.statfsSync(dir); return s.files - s.ffree; } catch (e) { return null; } // statfsSync missing throws too
}
// entries under one directory, stopping once past `limit`: an unsealed run's private directory sits on
// a shared filesystem, whose mount-wide count says nothing about this run
function entriesUnder(dir, limit) {
  let n = 0;
  const stack = [dir];
  while (stack.length && n <= limit) {
    // joined against the directory read, not Dirent.parentPath, which early Node 18 lacks (Copilot on #111)
    const d = stack.pop();
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of list) { n += 1; if (e.isDirectory()) stack.push(path.join(d, e.name)); }
  }
  return n;
}

// what the guard compares with the cap: a sealed run reads its tmpfs's own counters; where statfs is
// missing (Node 18 before 18.15) or fails, it walks the directory instead, so the cap still holds
// (Copilot on #111)
function guardCount(dir, sealed, limit) {
  const used = sealed ? inodesUsed(dir) : null;
  return used !== null ? used : entriesUnder(dir, limit);
}
module.exports.guardCount = guardCount;
module.exports.sealArgs = sealArgs;
module.exports.networkProblem = networkProblem;
module.exports.HOST_NET_FILE = HOST_NET_FILE;
module.exports.netInterfaces = netInterfaces;
module.exports.runMark = runMark;
module.exports.KEEP_NETWORK = KEEP_NETWORK;
module.exports.parentScript = parentScript;
module.exports.keepNetworkProblem = keepNetworkProblem;
module.exports.keepPaths = keepPaths;
module.exports.isolatedMounts = isolatedMounts;
module.exports.caps = caps;
module.exports.bwrapPath = bwrapPath;
module.exports.inodesUsed = inodesUsed;
module.exports.entriesUnder = entriesUnder;
module.exports.mountAt = mountAt;
module.exports.sealProblem = sealProblem;
module.exports.ownerOptOut = ownerOptOut;
module.exports.SEAL_FILE = SEAL_FILE;
module.exports.NAMED_PATTERNS = NAMED_PATTERNS;

// the top-level tests a TAP stream says failed, with the file:line node:test gives each; a subtest's
// failure fails its parent, which is the one named. A TODO test's failure fails nothing.
function failingTests(tap) {
  const out = [];
  let cur = null;
  for (const line of String(tap).split('\n')) {
    const m = /^not ok (\d+) - (.*)$/.exec(line);
    if (m) {
      cur = null;
      if (/ # TODO\b/.test(m[2])) continue;
      cur = { n: Number(m[1]), name: m[2], location: null };
      out.push(cur);
      continue;
    }
    if (/^\S/.test(line)) { cur = null; continue; }
    const loc = /^  location: '(.*)'$/.exec(line);
    if (cur && loc && !cur.location) cur.location = loc[1];
  }
  return out;
}
module.exports.failingTests = failingTests;

if (require.main === module && process.argv[2] === NAMED_FILES_ONLY) {
  // the runner's own child, inside what the run that started it sealed or the owner recorded as unsealed
  const p = process.env.DELIVERY_UNSEALED_TEST_RUN ? null : sealProblem({ sealActive: process.env.DELIVERY_SEAL_ACTIVE });
  if (p) { process.stderr.write(`run-tests: refused: ${NAMED_FILES_ONLY} is the runner's own, and this is not a sealed run (${p}). Nothing was run.\n`); process.exit(2); }
  runNamed(process.argv.slice(3));
} else if (require.main === module) {
  const root = path.join(__dirname, '..', '..');
  // the tests make their fixtures with mkdtemp and leave them: thousands of directories with git
  // repositories in them each run, which filled a 39 GB disk over a day of runs. The suite gets a
  // temporary directory of its own, removed when it ends.
  const os = require('os');
  const { clock, rest, command, installed, keepNetwork, isolate, runnerFile } = splitArgs(process.argv.slice(2));
  if (runnerFile) fs.writeFileSync(runnerFile, JSON.stringify({ pid: process.pid, start: require('../lib/run-queue.js').startOf(process.pid) }));
  const cap = caps(process.env);
  const named = command ? [] : namedFiles(rest);
  const files = command || named.length ? [] : process.env.DELIVERY_TEST_FILES ? process.env.DELIVERY_TEST_FILES.split(path.delimiter) : testFiles(root);
  // already inside a seal (the suite's own tests run this runner): no nested sandbox, which the host
  // refuses; a private directory inside the sealed /tmp instead
  const refuse = (why) => { process.stderr.write(`run-tests: refused: ${why}. Nothing was run.\n`); process.exit(2); };
  if (named.length) {
    if (named.length !== rest.length) refuse(`named test files run alone, with no other argument: ${rest.filter((a) => !named.includes(a)).join(' ')}`);
    const gone = named.filter((f) => !fs.existsSync(f) || !fs.statSync(f).isFile());
    if (gone.length) refuse(`no such test file: ${gone.join(', ')}`);
  }
  const sealedRun = process.env.DELIVERY_SEALED_RUN;
  const sealActive = process.env.DELIVERY_SEAL_ACTIVE;
  // the sealed child proves its own seal; a nested run proves the one it is in
  let sealed = false;
  let inSeal = false;
  if (sealedRun !== undefined) {
    const p = sealProblem({ sealedRun });
    if (p) refuse(`this run claims a seal it is not in (${p})`);
    sealed = true;
    if (process.env.DELIVERY_SEAL_HOST_NET) fs.writeFileSync(path.join('/tmp', HOST_NET_FILE), process.env.DELIVERY_SEAL_HOST_NET);
    delete process.env.DELIVERY_SEAL_HOST_NET;
  } else if (claimed(sealActive)) {
    const p = sealProblem({ sealActive });
    if (p) refuse(`DELIVERY_SEAL_ACTIVE is set, but this run is not in a seal (${p}); unset it, or run inside a sealed run`);
    inSeal = true;
    // DELIVERY_SEAL_ACTIVE=1 is how a caller says "this environment is already sealed": a bubblewrap
    // sandbox that cannot nest another. It is taken only as proven just above (process 1 is bubblewrap,
    // /tmp is a tmpfs of its own, no token yet) and the run says so, so a log shows it did not seal itself
    if (sealActive === '1') process.stderr.write('run-tests: this environment is already sealed (process 1 is bubblewrap, /tmp is its own tmpfs), as DELIVERY_SEAL_ACTIVE=1 says; the suite runs in it and does not seal itself again\n');
    // a nested run cannot narrow the seal it is already in
    if (isolate) process.stderr.write('run-tests: this run is already inside a seal, so it is NOT further isolated\n');
  }
  if (!sealed && !inSeal) {
    const optedOut = process.env.DELIVERY_TEST_UNSEALED === '1';
    const bwrap = optedOut ? null : bwrapPath(process.env);
    if (bwrap) {
      // re-run this runner inside the seal; the sealed child does the rest
      // the token goes in the seal through bwrap's stdin, which the run then has at its end: a test
      // run reads no terminal
      const host = mountAt('/tmp');
      const nonce = require('crypto').randomBytes(16).toString('hex');
      if (keepNetwork) {
        const no = keepNetworkProblem(command);
        if (no) refuse(no);
        process.stderr.write('run-tests: the network is KEPT for this run: review-run.js or check.js asked for it, for a product test command that is not this plugin\'s runner\n');
      }
      // the sealed child is not review-run's child: the word stays out of its command line
      // nor are the isolation words: the sealed child is already inside what they ask for
      const own = process.argv.slice(2).filter((a, i, all) => { const dash = all.indexOf('--'); return (dash >= 0 && i > dash) || !(a.startsWith(ISOLATE) || a.startsWith(READ_PATH) || a.startsWith(RUNNER_FILE)); });
      const at = own.indexOf(KEEP_NETWORK);
      if (keepNetwork) own.splice(at, 1);
      let sealedAs;
      try { sealedAs = sealArgs(bwrap, cap, [process.execPath, __filename, ...own], keepPaths([process.cwd(), root]), true, { keepNetwork: Boolean(keepNetwork), isolate }); } catch (e) { refuse(e.message); }
      const [cmd, args] = sealedAs;
      const childEnv = { ...process.env, DELIVERY_SEALED_RUN: `host-tmp:${host ? host.id : 'none'}:${nonce}`, DELIVERY_SEAL_HOST_NET: netNamespace() || '' };
      delete childEnv.DELIVERY_SEAL_ACTIVE;
      const r = spawnSync(cmd, args, { env: childEnv, input: nonce, stdio: ['pipe', 'inherit', 'inherit'] });
      if (r.error) { process.stderr.write(`run-tests: could not start the sealed run (${r.error.message})\n`); process.exit(1); }
      process.exit(r.status !== null ? r.status : 1);
    }
    if (isolate) refuse('another product\'s code runs for a review only isolated, and that needs bubblewrap');
    const why = optedOut ? 'DELIVERY_TEST_UNSEALED is set' : 'bubblewrap (bwrap) is not installed';
    const p = ownerOptOut(process.env.DELIVERY_TEST_UNSEALED_RECORD);
    if (p) refuse(`${why}, so this run would not be sealed, and a run that is not sealed can leave files in the host's /tmp; ${p}. ${optedOut ? 'Unset DELIVERY_TEST_UNSEALED' : 'Install bubblewrap'}`);
    process.stderr.write(`run-tests: ${why}: this run is NOT sealed (owner record ${process.env.DELIVERY_TEST_UNSEALED_RECORD}); it uses a private directory under the system temp dir, removed at the end\n`);
  }
  // this plugin's own suite never runs on the host's network, whatever path or command started it: in a seal
  // that kept the network for another product's command, it stops here. The run the owner recorded as
  // unsealed is the one named exception, and it carries the mark the directory client reads.
  if (ownSuite({ command, installed }) && (sealed || inSeal)) {
    const net = networkProblem();
    if (net) refuse(`this plugin's test suite runs only in a private network, and ${net}`);
  }
  // sealed: /tmp is the run's own capped tmpfs, and the token in it proves the seal to nested runs;
  // otherwise a private directory, removed at the end
  // the sealed child's token is already in /tmp; a seal of 0.43.18 or earlier gets one here
  let token = sealed ? /:([0-9a-f]{32})$/.exec(sealedRun)[1] : inSeal ? sealActive : null;
  if (inSeal && sealActive === '1') {
    token = require('crypto').randomBytes(16).toString('hex');
    fs.writeFileSync(path.join('/tmp', SEAL_FILE), token);
  }
  const tmp = sealed ? '/tmp' : fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-tests-'));
  // a run that is not sealed makes its directory on the host: it is recorded, so the watchdog's sweep can
  // remove it if this run is killed before its cleanup, and forgotten once removed (sweep.js). A registry
  // that cannot be written never stops the run. A run nested in a seal records too, into the seal's own
  // registry (below), which is how the suite tests this.
  // only a directory directly in /tmp is recorded: the sweep reads nowhere else (TMPDIR elsewhere, as on
  // macOS, would only grow the registry)
  const hostDir = !sealed && path.dirname(tmp) === '/tmp';
  const S = require('./sweep.js');
  // in a seal, its own registry: the sealed child's, or the one a nested run was given; elsewhere the user's
  const SEAL_REGISTRY = path.join('/tmp', '.delivery-tmp-registry');
  const registry = sealed ? SEAL_REGISTRY : inSeal ? (process.env.DELIVERY_TMP_REGISTRY || SEAL_REGISTRY) : S.registryPath();
  if (hostDir) { try { S.record(tmp, { registry }); } catch (e) { process.stderr.write(`run-tests: could not record ${tmp} for the sweep (${e.message})\n`); } }
  const removeTmp = () => {
    if (sealed) return;
    fs.rmSync(tmp, { recursive: true, force: true });
    if (hostDir) { try { S.forget([tmp], { registry }); } catch (e) { /* the sweep drops a path that is gone */ } }
  };
  const { spawn } = require('child_process');
  // the runs nested in a seal record into a registry inside it, gone with it, never the user's own
  const env = { ...(ownSuite({ command, installed }) ? suiteEnv : cleanEnv)(process.env), ...clockEnv(clock, process.env), TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...(sealed || inSeal ? { DELIVERY_TMP_REGISTRY: registry } : {}), ...(token ? { DELIVERY_SEAL_ACTIVE: token } : {}), ...runMark({ sealed, inSeal }) };
  // 3k4.1.2.2.1: a capture cut short named no failing test. The suite also reports as TAP into a file
  // of the run's own (the terminal keeps the reporter it would get), and the runner closes with every
  // failing test read from it. A caller that picks its own reporters keeps them as they are.
  const tapFile = !command && !named.length && !rest.some((a) => /^--test-reporter/.test(a)) ? path.join(tmp, '.run-tests-tap') : null;
  const reporters = tapFile ? [`--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tapFile}`] : [];
  const child = command
    ? spawn(shellLine(command), { env, stdio: 'inherit', detached: true, shell: true })
    : spawn(process.execPath, named.length ? [__filename, NAMED_FILES_ONLY, ...named] : ['--test', ...reporters, ...rest, ...files], { env, stdio: 'inherit', detached: true });
  let over = null;
  const guard = setInterval(() => {
    const used = guardCount(tmp, sealed, cap.inodes);
    if (used !== null && used > cap.inodes) {
      over = `run-tests: the run's /tmp passed its inode cap (${used} > ${cap.inodes}); stopping the suite`;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ }
    }
  }, 1000);
  // Ctrl+C or a kill of the runner stops the suite's whole process group too, then cleans up: the
  // suite runs detached so the inode guard can stop it as a group, which also keeps it from getting
  // the terminal's signal on its own. The runner lives until the group is gone, not only its leader
  // (Copilot on #111): a descendant that ignores SIGTERM still gets the SIGKILL five seconds on, and
  // the unsealed run's directory is removed only once nothing in the group can write to it. The wait
  // ends two seconds after the SIGKILL whatever signal 0 says (Copilot on #111): a killed process runs
  // no more code, but in a container whose PID 1 does not reap, it stays a zombie that keeps its group
  // answering signal 0 for ever.
  const groupAlive = () => { try { process.kill(-child.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  let stopping = false;
  let killedAt = 0;
  const stop = (sig) => {
    if (stopping) return;
    stopping = true;
    try { process.kill(-child.pid, sig); } catch (e) { /* gone */ }
    setTimeout(() => { killedAt = Date.now(); try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ } }, 5000).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  // a suite that cannot start (EAGAIN under process pressure) emits 'error' and no 'exit': clean up
  // and fail here rather than crash and leave the run's directory (Copilot on #111)
  child.on('error', (err) => {
    clearInterval(guard);
    removeTmp();
    process.stderr.write(`run-tests: could not start the suite (${err.message})\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    clearInterval(guard);
    const finish = () => {
      if (tapFile) {
        let failed = [];
        try { failed = failingTests(fs.readFileSync(tapFile, 'utf8')); } catch (e) { /* the suite never started reporting */ }
        if (failed.length) process.stdout.write(`\n# failing tests (${failed.length}):\n${failed.map((f) => `# not ok - ${f.name}${f.location ? ` (${f.location})` : ''}`).join('\n')}\n`);
      }
      removeTmp();
      if (over) process.stderr.write(`${over}\n`);
      process.exit(over ? 1 : code !== null ? code : 1);
    };
    if (!groupAlive()) return finish();
    stop('SIGTERM');
    const wait = setInterval(() => { if (!groupAlive() || (killedAt && Date.now() - killedAt > 2000)) { clearInterval(wait); finish(); } }, 100);
  });
}
