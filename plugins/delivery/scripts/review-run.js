#!/usr/bin/env node
// review-run.js checkout <pr> <head> | test <pr> [<test file>...] — the reviewer's scratch clone and test run.
//
// Why a script: the reviewer must check out a head and run the tests of a product in any language,
// and git run by the reviewer was got past with a fake bare repository whose config pointed its work tree
// outside review/. So the reviewer is told to use only this script (a rule in agents/pr-reviewer.md, which
// nothing enforces), and it runs no git writes and names no paths: the clone is always
// review/pr-<n> of the role directory, made and reset here with git's repository discovery pinned
// to that clone.
//
// checkout: clone the product repository (team.json product_url, else the role's product worktree's
//   origin, else GitHub's product_github) into review/pr-<n> if absent, fetch <head>, and check it out
//   detached with every local change and untracked file removed (also how a mutation is undone).
// test: run the project's test command there (team.json test_command, or detected from the clone's
//   build files; any language), with the role's DELIVERY_* and beads variables cleared, bounded by
//   test_timeout_minutes (default 60), sealed by scripts/testing/run-tests.js -- <command> (a private,
//   capped /tmp the OS destroys) everywhere but Windows, and isolated: it writes only to the clone and
//   temporary space, sees an empty home directory and gets no credential variable (team.json
//   review_read_paths and review_keep_env name what a toolchain needs). No runner options: they can point it
//   outside the clone, and the whole suite is what a review quotes. It waits for its turn (lib/run-queue.js).
// test <pr> <file>...: the named test files alone, for a second look after a deliberate break, by
//   team.json test_files_command and test_files, in the same clone and seal. Refused until a whole run
//   has finished on the checked-out head, started while the clone held no change; a break is reported as
//   caught only when a test failed and as many tests ran as when the same files passed on the unchanged
//   head, else it cannot be judged. A team whose test command is this plugin's own runner needs neither
//   setting. What was run is recorded in review/pr-<n>.runs.json, outside the clone, which the isolated code cannot write.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { testCommandOf, FIX, namedTestsOf, isTestFile, testsReported, runnerProblem, OWN_RUNNER, NO_COUNT } = require('./lib/test-command.js');

const { isTestRun } = require('./lib/service-directory.js');

// by prefix, as the sealed runner clears them (hjx.1.1.3): a role session sets more of them over time
const ROLE_VARS = /^(DELIVERY_|BEADS_|BD_)/;
// git variables that would point git at another repository or config than the clone's
const GIT_REPO_VARS = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|CONFIG|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|CONFIG_PARAMETERS|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/;
const USAGE = 'usage: review-run.js checkout <pr number> <full head sha> | review-run.js test <pr number> [<test file>...]';
const NAMED = 'named files only, not the suite';
const PR = /^[1-9][0-9]{0,8}$/;
// the full head only: git resolves a ref name before an abbreviated object name, so a tag named
// like a short sha would check out other code under the reviewed head
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function cleanEnv(env) {
  const out = {};
  // DELIVERY_SEAL_ACTIVE is the sealed runner's, not a role's: kept, a run already inside a seal is not
  // sealed again (the host refuses a nested sandbox)
  for (const [k, v] of Object.entries(env)) if ((k === 'DELIVERY_SEAL_ACTIVE' || !ROLE_VARS.test(k)) && !GIT_REPO_VARS.test(k)) out[k] = v;
  return out;
}

// The role folder whose review/ scratch area this uses: the one of the role session that runs the command, read
// from the processes above it (lib/session-identity.js), never the command's own directory or DELIVERY_ROLE, so a
// command cannot clone into another role's folder. procs (tests): the processes above.
function roleOf({ cwd, roleDir, team, env = process.env, procs }) {
  if (roleDir && team) return { roleDir, team };
  try {
    const SI = require('./lib/session-identity.js');
    const j = SI.judge(SI.identify(procs ? { procs } : {}), cwd, env);
    if (j.role) return { roleDir: roleDir || j.role.roleDir, team: team || j.role.team };
  } catch (e) { /* no role: refused by the caller */ }
  return { roleDir: roleDir || null, team: team || null };
}

// What the head's code is given: only these, which carry no credential, so a variable nobody thought of
// is not passed. Locale, terminal and where common toolchains live.
const PASSED = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z_]+|TERM|TZ|CI|FORCE_COLOR|NO_COLOR|NODE_ENV|JAVA_HOME|GOPATH|GOROOT|CARGO_HOME|RUSTUP_HOME|DOTNET_ROOT|ANDROID_HOME|ANDROID_SDK_ROOT|VIRTUAL_ENV|NVM_DIR|PYENV_ROOT|DELIVERY_SEAL_ACTIVE)$/;
// the environment the head's code runs in, plus what team.json "review_keep_env" names for its tests
function sealedEnv(env, team) {
  const keep = new Set(Array.isArray(team && team.review_keep_env) ? team.review_keep_env : []);
  return Object.fromEntries(Object.entries(cleanEnv(env)).filter(([k]) => keep.has(k) || PASSED.test(k)));
}
// team.json "review_read_paths": directories the product's toolchain needs, shown read-only ("~/" is the home)
function readPaths(team, env) {
  const home = env.HOME || require('os').homedir();
  return (Array.isArray(team && team.review_read_paths) ? team.review_read_paths : [])
    .filter((p) => typeof p === 'string' && p).map((p) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p)).filter((p) => path.isAbsolute(p));
}

// review/pr-<n> under the real role directory, refused when it (or review/) is not a plain
// directory, or when a clone's .git is not a real directory
function cloneDir(roleDir, pr, { mustExist }) {
  const scratch = path.join(fs.realpathSync(roleDir), 'review');
  const dir = path.join(scratch, `pr-${pr}`);
  for (const p of [scratch, dir]) {
    let st = null;
    try { st = fs.lstatSync(p); } catch (e) { st = null; }
    if (st && !st.isDirectory()) return { problem: `${path.relative(path.dirname(scratch), p)} is not a plain directory` };
  }
  if (mustExist) {
    let g = null;
    try { g = fs.lstatSync(path.join(dir, '.git')); } catch (e) { g = null; }
    if (!g || !g.isDirectory()) return { problem: `review/pr-${pr} holds no clone yet. Run: review-run.js checkout ${pr} <head sha>` };
  }
  return { scratch, dir };
}

function productUrl(team, roleDir) {
  if (team && typeof team.product_url === 'string' && /^(https?:\/\/|ssh:\/\/|git@|file:\/\/|\/)/.test(team.product_url)) return team.product_url;
  const r = spawnSync('git', ['-C', path.join(roleDir, 'product'), 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 5000 });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  if (team && typeof team.product_github === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(team.product_github)) return `https://github.com/${team.product_github}.git`;
  return null;
}

function checkout(pr, head, { roleDir, team, env, spawn, out, err }) {
  const c = cloneDir(roleDir, pr, { mustExist: false });
  if (c.problem) { err(`review-run: refused: ${c.problem}.`); return 2; }
  const url = productUrl(team, roleDir);
  if (!url) { err('review-run: refused: the product repository is not known. Set it: start.js --product-repo <checkout or URL>, or "product_url" in team.json'); return 2; }
  fs.mkdirSync(c.scratch, { recursive: true });
  const genv = { ...cleanEnv(env), GIT_CEILING_DIRECTORIES: c.scratch, GIT_TERMINAL_PROMPT: '0' };
  // every git call names its repository and work tree: no discovery, no bare repository found by
  // walking up, no hooks or fsmonitor from the clone's config
  const pinned = ['-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', `--git-dir=${path.join(c.dir, '.git')}`, `--work-tree=${c.dir}`];
  const git = (args, timeout = 600e3) => spawn('git', args, { env: genv, encoding: 'utf8', timeout, cwd: c.scratch });
  const step = (what, r) => { if (r.status !== 0) { err(`review-run: ${what} failed: ${String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`); return false; } return true; };
  if (!fs.existsSync(c.dir)) {
    if (!step(`clone of ${url}`, git(['-c', 'safe.bareRepository=explicit', 'clone', '--quiet', '--no-checkout', '--', url, c.dir]))) return 1;
  }
  const g = cloneDir(roleDir, pr, { mustExist: true });
  if (g.problem) { err(`review-run: refused: ${g.problem}.`); return 2; }
  // the head itself, or the pull request's head ref where a server will not serve an unadvertised sha
  let f = git([...pinned, 'fetch', '--quiet', 'origin', head]);
  if (f.status !== 0) f = git([...pinned, 'fetch', '--quiet', 'origin', `+refs/pull/${pr}/head:refs/remotes/origin/pr-${pr}`]);
  if (!step(`fetch of ${head}`, f)) return 1;
  git([...pinned, 'fetch', '--quiet', 'origin']); // the base as it stands, for the checks; a failure leaves it as cloned
  if (!step(`checkout of ${head}`, git([...pinned, 'checkout', '--quiet', '--force', '--detach', `${head}^{commit}`]))) return 1;
  if (!step('clean', git([...pinned, 'clean', '-ffdxq']))) return 1;
  const at = String(git([...pinned, 'rev-parse', 'HEAD']).stdout || '').trim();
  if (at !== head) { err(`review-run: refused: the clone is at ${at || 'nothing'}, not ${head}.`); return 1; }
  out(`review-run: review/pr-${pr} at ${at} (from ${url}), clean`);
  return 0;
}

// Another product's test command may install its dependencies, so its seal keeps the network. A line that
// names this plugin's runner does not ask for it. That is a convenience: however this plugin's suite is
// started, the runner itself refuses to run it in a seal that kept the network.
const keepsNetwork = (command) => !OWN_RUNNER.test(command);

// git on the clone, pinned to it
function gitIn(c, spawn, env, args) {
  return spawn('git', ['-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', `--git-dir=${path.join(c.dir, '.git')}`, `--work-tree=${c.dir}`, ...args],
    { env: { ...cleanEnv(env), GIT_CEILING_DIRECTORIES: c.scratch }, encoding: 'utf8', timeout: 60e3, cwd: c.scratch });
}
// the clone holds no change: nothing tracked is edited and nothing that is not ignored was added
function unchanged(c, spawn, env) {
  const r = gitIn(c, spawn, env, ['status', '--porcelain', '--untracked-files=all']);
  return Boolean(r) && r.status === 0 && !String(r.stdout || '').trim();
}

// What was run on a head, in review/pr-<n>.runs.json: { sha, whole, counts: { named command line that
// passed on the unchanged head: how many tests ran, or null when the output did not say } }
const logFile = (c, pr) => path.join(c.scratch, `pr-${pr}.log`);
const recordFile = (c, pr) => path.join(c.scratch, `pr-${pr}.runs.json`);
function readRecord(c, pr, sha) {
  let r = null;
  try { const f = recordFile(c, pr); if (fs.lstatSync(f).isFile()) r = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { r = null; }
  if (!r || r.sha !== sha) return { sha, whole: false, counts: {} };
  return { sha, whole: r.whole === true, counts: r.counts && typeof r.counts === 'object' ? r.counts : {} };
}
function writeRecord(c, pr, record) {
  fs.rmSync(recordFile(c, pr), { recursive: true, force: true });
  if (record) fs.writeFileSync(recordFile(c, pr), `${JSON.stringify(record)}\n`, { flag: 'wx' });
}

// The head's code writes to a file outside the clone, printed once it ends and read for what it ran.
// { r, text }
function runKept(log, spawn, shell, options, emit) {
  fs.rmSync(log, { recursive: true, force: true });
  const fd = fs.openSync(log, 'wx');
  let r;
  try { r = spawn(shell.cmd, shell.args, { ...options, stdio: ['inherit', fd, fd] }); } finally { fs.closeSync(fd); }
  let text = '';
  try { if (fs.lstatSync(log).isFile()) text = fs.readFileSync(log, 'utf8'); } catch (e) { text = ''; }
  if (text) emit(text.endsWith('\n') ? text : `${text}\n`);
  return { r, text };
}

// The named files as paths inside the clone, or { problem } for the first that is not an existing test
// file there. A name is only ever a file: no option, and no path or link that leaves the clone.
function testFilesIn(dir, names, patterns) {
  const root = fs.realpathSync(dir);
  const inside = (p) => p.startsWith(`${root}${path.sep}`) && !path.relative(root, p).split(path.sep).includes('.git');
  const files = new Set();
  for (const name of names) {
    const no = (why) => ({ problem: `${JSON.stringify(name)} ${why}` });
    if (!name || name.startsWith('-')) return no('is an option, not a test file');
    if (path.isAbsolute(name)) return no('is a full path: name a file from the clone\'s root');
    const file = path.resolve(root, name);
    if (!inside(file)) return no('leaves the clone');
    let real = null;
    try { real = fs.realpathSync(file); } catch (e) { return no('is not there'); }
    if (!inside(real)) return no('is a link that leaves the clone');
    if (!fs.statSync(real).isFile()) return no('is not a file');
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (!isTestFile(rel, patterns)) return no('is not a test file (team.json test_files)');
    files.add(rel);
  }
  return { files: [...files].sort() };
}

const fileWord = (f) => `'./${f.replace(/'/g, "'\\''")}'`;
const minutesOf = (team) => (team && Number.isFinite(Number(team.test_timeout_minutes)) && Number(team.test_timeout_minutes) > 0 ? Number(team.test_timeout_minutes) : 60);
// the run is shut in the clone: not on Windows, and not inside a seal that cannot be narrowed
const isolated = (env, platform) => platform !== 'win32' && !(env.DELIVERY_SEAL_ACTIVE && env.DELIVERY_SEAL_ACTIVE !== '0');
// the head's code runs elsewhere than Windows through the sealed runner (below)
function shellOf(c, team, env, platform, command) {
  return platform === 'win32' ? { cmd: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`] }
    : { cmd: process.execPath, args: [path.join(__dirname, 'testing', 'run-tests.js'), `--isolate-review=${c.dir}`, ...(c.runner ? [`--runner-file=${c.runner}`] : []), ...readPaths(team, env).map((p) => `--read-path=${p}`), ...(keepsNetwork(command) ? ['--keep-network-for-review'] : []), '--', command] };
}
const headOf = (c, spawn, env) => {
  const at = spawn('git', ['-c', 'safe.bareRepository=explicit', `--git-dir=${path.join(c.dir, '.git')}`, 'rev-parse', 'HEAD'], { env: cleanEnv(env), encoding: 'utf8', timeout: 30e3, cwd: c.scratch });
  return at && at.status === 0 ? String(at.stdout || '').trim() : 'unknown';
};

function namedTest(pr, c, names, { team, env, spawn, out, err, platform, emit }) {
  const no = (why) => { err(`review-run: refused: ${why}${why.endsWith('\n') ? '' : '. '}Nothing was run.`); return 2; };
  if (!isolated(env, platform)) return no('named files run only where the clone is isolated, and here it is not (Windows, or a run already inside a seal). The whole suite stays available');
  const how = namedTestsOf(team, c.dir);
  if (how.problem) return no(how.problem);
  const found = testFilesIn(c.dir, names, how.patterns);
  if (found.problem) return no(found.problem);
  const runner = runnerProblem(c.dir, how.command);
  if (runner) return no(`${runner}. The whole suite stays available`);
  const sha = headOf(c, spawn, env);
  const record = readRecord(c, pr, sha);
  if (!record.whole) return no(`no whole run has finished on ${sha}. Run it first, on the clone as checked out: review-run.js test ${pr}`);
  const command = `${how.command} ${found.files.map(fileWord).join(' ')}`;
  const clean = unchanged(c, spawn, env);
  out(`review-run: ${NAMED}: ${command} in review/pr-${pr} at ${sha}, ${clean ? 'the unchanged head' : 'with changes in the clone'}`);
  const started = Date.now();
  const minutes = minutesOf(team);
  const { r, text } = runKept(logFile(c, pr), spawn, shellOf(c, team, env, platform, command), { cwd: c.dir, env: sealedEnv(env, team), timeout: minutes * 60e3 }, emit);
  const timedOut = Boolean(r.error && r.error.code === 'ETIMEDOUT');
  const report = testsReported(text, found.files);
  let code = timedOut || r.status === null ? 1 : r.status;
  if (code === 0 && report && report.ran <= 0) code = 1;
  const passed = code === 0;
  let verdict;
  if (clean && timedOut) verdict = `stopped after ${minutes} minutes, so it shows nothing`;
  else if (clean) {
    delete record.counts[command];
    if (passed && report) record.counts[command] = report.inexact ? null : report.ran;
    writeRecord(c, pr, record);
    verdict = passed ? (report ? 'these files pass on the unchanged head: break a line and run them again' : 'no count of tests run was read, so no break can be judged by these files')
      : 'these files do not pass on the unchanged head, so they cannot show that a break is noticed';
  } else if (!Object.prototype.hasOwnProperty.call(record.counts, command)) {
    verdict = `the break cannot be judged: these files have not passed on the unchanged head. Run review-run.js checkout ${pr} ${sha}, run them, then break the line again`;
  } else {
    // a test caught it only when the same tests ran as before and one of them failed
    const before = record.counts[command];
    let why = null;
    if (timedOut) why = `the run was stopped after ${minutes} minutes`;
    else if (before === null || !report || report.inexact) why = 'how many tests ran cannot be told';
    else if (report.ran !== before) why = `${report.ran} tests ran and ${before} ran on the unchanged head`;
    else if (!passed && !report.failed) why = 'the run failed and no test did (a file that does not load, a missing module or a failed install)';
    if (why) verdict = `the break cannot be judged: ${why}. Run the whole suite (review-run.js test ${pr})`;
    else if (passed) verdict = `the break passed these files, so it is not shown to be caught: run the whole suite (review-run.js test ${pr}) before saying no test catches it`;
    else verdict = 'a test failed: the break is caught';
  }
  out(`review-run: ${NAMED}: exit ${code} after ${Math.round((Date.now() - started) / 1000)}s; ${verdict}`);
  return code;
}

// What the plan's repository says of the last change of each team.json setting that decides what a run does, as lines for the
// review and for check.js: the value this run uses against each committed one, newest first along the main line, to the
// first that differs, however it came there. No line for one never changed. A history that ends before a different value
// and may be cut short, or cannot be read, tells nothing, and that is said.
const SETTINGS = [['test_command', 'the test command'], ['test_timeout_minutes', 'the time limit of a test run'], ['test_files', 'the list of test files'], ['test_files_command', 'the command for named test files'],
  ['review_read_paths', 'the list of folders a test run may read'], ['review_keep_env', 'the list of variables a test run keeps']]
  .map(([key, name], i) => ({ key, name: i ? `${name} (${key})` : name }));
const VERSIONS = 200; // read in one git call
const HISTORY_MS = 10e3;
function settingsChanged(root, team) {
  const valueOf = (t, key) => { const v = t && typeof t[key] === 'string' ? t[key].trim() : t && t[key]; return v && !(Array.isArray(v) && !v.length) ? v : 'none set'; };
  // a control or direction character is shown by its number
  const show = (v) => JSON.stringify(v).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (x) => [...Array(x.length)].map((_, k) => `\\u${x.charCodeAt(k).toString(16).padStart(4, '0')}`).join(''));
  // since: the oldest commit that has today's value
  const all = SETTINGS.map((s) => ({ ...s, now: show(valueOf(team, s.key)), since: null, line: null }));
  const open = () => all.filter((s) => !s.line);
  let whole = false;
  try {
    const until = Date.now() + HISTORY_MS;
    const git = (args, input) => {
      const r = spawnSync('git', ['-C', root, ...args], { env: cleanEnv(process.env), input, timeout: Math.max(1, until - Date.now()), maxBuffer: 256 * 1024 * 1024 });
      if (r.error || r.status !== 0) throw new Error('git gave no answer');
      return r.stdout;
    };
    const file = '.delivery/team/team.json';
    const commits = git(['log', '--first-parent', '--format=%h %cs', '--', file]).toString().split('\n').filter((l) => /^[0-9a-f]+ \S+$/.test(l)).map((l) => l.split(' '));
    for (let i = 0; i < commits.length && open().length; i += VERSIONS) {
      const some = commits.slice(i, i + VERSIONS);
      const text = git(['cat-file', '--batch'], some.map(([c]) => `${c}:./${file}\n`).join(''));
      let at = 0;
      for (const commit of some) {
        const end = text.indexOf(10, at);
        const size = /^\S+ blob (\d+)$/.exec(text.toString('utf8', at, end));
        at = end + 1;
        if (!size) continue; // not there in that commit
        const body = text.toString('utf8', at, at + Number(size[1]));
        at += Number(size[1]) + 1;
        let then;
        try { then = JSON.parse(body); } catch (e) { continue; } // nobody could read that one
        for (const s of open()) {
          const was = show(valueOf(then, s.key));
          if (was === s.now) s.since = commit;
          else s.line = `${s.name} was ${s.since ? `last changed on ${s.since[1]} (commit ${s.since[0]} of the plan's repository)` : 'changed and that change is not committed in the plan\'s repository'}: from ${was} to ${s.now}`;
        }
      }
    }
    whole = open().every((s) => s.since) && git(['rev-parse', '--is-shallow-repository']).toString().trim() === 'false';
  } catch (e) { whole = false; }
  const untold = whole ? [] : open();
  const why = 'the history of the plan\'s repository is cut short or was not read';
  if (untold[0] === all[0]) untold.shift().line = `${all[0].name} is ${all[0].now}, and whether it was changed cannot be told: ${why}`;
  return [...all.filter((s) => s.line).map((s) => s.line), ...(untold.length ? [`whether these were changed cannot be told${all[0].line && all[0].line.includes('cannot be told') ? ' either' : ''}: ${untold.map((s) => s.name).join(', ')} (${why})`] : [])];
}

function test(pr, names, ctx) {
  const { roleDir, team, env, spawn, out, err, platform, emit, queue } = ctx;
  const c = cloneDir(roleDir, pr, { mustExist: true });
  if (c.problem) { err(`review-run: refused: ${c.problem}.`); return 2; }
  if (names.length) return namedTest(pr, c, names, ctx);
  const t = testCommandOf(c.dir, team, { platform });
  if (t.problem) { err(`review-run: refused: ${t.problem}.\n${FIX}`); return 2; }
  // the commit under test, read with git pinned to the clone: a refused checkout leaves the clone where
  // it was, and the review must quote what it actually ran
  const sha = headOf(c, spawn, env);
  out(`review-run: ${t.command} (${t.source}) in review/pr-${pr} at ${sha}`);
  let planRoot = null;
  try { planRoot = JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')).project_root; } catch (e) { /* said as history not read */ }
  for (const l of settingsChanged(planRoot, team)) out(`review-run: ${l}`);
  const clean = unchanged(c, spawn, env);
  // one whole run at a time on this host (lib/run-queue.js); a run inside a seal is part of the run that made it
  let turn = { release() {} };
  if (!isTestRun(env)) {
    c.runner = path.join(c.scratch, `pr-${pr}.runner`);
    try { turn = queue.take(`the review of pull request ${pr}`, { env, runner: c.runner, limit: minutesOf(team) * 60e3, say: (l) => out(`review-run: ${l}`) }); } catch (e) { out(`review-run: the queue of test runs cannot be kept (${e.message.split('\n')[0]}), so this run does not wait for others`); }
  }
  const started = Date.now();
  const minutes = minutesOf(team);
  const win = platform === 'win32';
  // which checks the head needs is read before this run's suite, without a fetch. That is not a
  // boundary: the seal isolates /tmp and processes only, so an earlier run could have written anything
  const plan = checkPlan(c, sha, env);
  if (!win && !keepsNetwork(t.command)) out('review-run: the network is not kept for this run: its command names this plugin\'s test runner, which runs only in a private network');
  // elsewhere through the sealed runner: the product's suite gets a capped private /tmp the OS destroys,
  // as every test run does (Copilot on #117); the runner keeps this directory and runs the line in sh
  const shellFor = (command) => shellOf(c, team, env, platform, command);
  // the head's code gets no credential the reviewer's session holds
  const testEnv = sealedEnv(env, team);
  const shell = shellFor(t.command);
  // windowsVerbatimArguments: cmd.exe does not read Node's \" escaping (node's own shell: true sets it)
  let kept;
  try { kept = runKept(logFile(c, pr), spawn, shell, { cwd: c.dir, env: testEnv, timeout: minutes * 60e3, windowsVerbatimArguments: win }, emit); } finally { turn.release(); }
  const { r, text } = kept;
  // the record a named run asks for, written after the run and only for one shut in the clone: code that
  // ran outside that could have written one itself, so none is kept after it
  const report = testsReported(text);
  if (!isolated(env, platform)) writeRecord(c, pr, null);
  else if (clean && !(r.error && r.error.code === 'ETIMEDOUT') && report && report.ran > 0) writeRecord(c, pr, { ...readRecord(c, pr, sha), whole: true });
  const secs = Math.round((Date.now() - started) / 1000);
  if (r.error && r.error.code === 'ETIMEDOUT') { out(`review-run: stopped after ${minutes} minutes (team.json test_timeout_minutes)`); return 1; }
  const code = r.status === null ? 1 : r.status;
  if (code === 0 && !report) out(`review-run: ${NO_COUNT}`);
  out(`review-run: exit ${code} after ${secs}s`);
  const checks = featureChecks(plan, (command) => {
    const run = shellFor(command);
    const x = spawn(run.cmd, run.args, { cwd: c.dir, env: testEnv, stdio: 'inherit', timeout: minutes * 60e3, windowsVerbatimArguments: win });
    return x.status === null ? 1 : x.status;
  }, out);
  return code || checks;
}

// What lib/feature-checks.js says the checked-out head must pass, against the product's default branch
function checkPlan(c, head, env) {
  const genv = { ...cleanEnv(env), GIT_CEILING_DIRECTORIES: c.scratch, GIT_TERMINAL_PROMPT: '0' };
  const base = spawnSync('git', ['-c', 'safe.bareRepository=explicit', `--git-dir=${path.join(c.dir, '.git')}`, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { encoding: 'utf8', timeout: 5000, env: genv });
  try { return require('./lib/feature-checks.js').required(c.dir, base.status === 0 ? base.stdout.trim().replace(/^origin\//, '') : 'main', head, { env: genv, fetch: false }); } catch (err) { return { error: String(err.message).split('\n')[0] }; }
}

// Each check on its own line, then the summary the review quotes. 0, or 1 when one failed or they could
// not be told.
function featureChecks(need, run, out) {
  if (need.none) return 0;
  if (need.error) { out(`feature-checks: could not tell which features are affected: ${need.error}`); return 1; }
  if (need.all) out(`feature-checks: every declared check is run: ${need.all}`);
  const ran = new Set(); const failed = new Set();
  for (const c of need.checks) {
    out(`feature-check: ${c.id}: ${c.command}`);
    const code = run(c.command);
    ran.add(c.id);
    if (code !== 0) failed.add(c.id);
    out(`feature-check: ${c.id} ${code === 0 ? 'pass' : `fail (exit ${code})`}`);
  }
  const list = (x) => x.join(',') || 'none';
  out(`feature-checks: passed ${list([...ran].filter((id) => !failed.has(id)))}; failed ${list([...failed])}; affected without a check ${list(need.unchecked)}`);
  if (need.notRun) out(`feature-checks: not run ${list(need.notRun.ids)}: ${need.notRun.why}`);
  return failed.size ? 1 : 0;
}

function main(argv, { env = process.env, cwd = process.cwd(), team, roleDir, spawn = spawnSync, out = console.log, err = console.error, emit = (s) => process.stdout.write(s), platform = process.platform, procs, queue = require('./lib/run-queue.js') } = {}) {
  const [cmd, pr, head, ...rest] = argv;
  const ok = (cmd === 'checkout' && PR.test(pr || '') && SHA.test(head || '') && !rest.length) || (cmd === 'test' && PR.test(pr || ''));
  if (!ok) { err(USAGE); return 2; }
  const role = roleOf({ cwd, roleDir, team, env, procs });
  if (!role.roleDir) { err('review-run: refused: no role session runs this command (its role folder is not known), so the scratch area (review/) is not known.'); return 2; }
  const ctx = { ...role, env, spawn, out, err, emit, platform, queue };
  return cmd === 'checkout' ? checkout(pr, head, ctx) : test(pr, argv.slice(2), ctx);
}

module.exports = { main, settingsChanged, runKept, shellOf, minutesOf, isolated, keepsNetwork, cleanEnv, sealedEnv, readPaths, ROLE_VARS, productUrl, GIT_PINS: ['-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] };
// exitCode, not exit: a run's kept output may still be on its way into a pipe
if (require.main === module) process.exitCode = main(process.argv.slice(2));
