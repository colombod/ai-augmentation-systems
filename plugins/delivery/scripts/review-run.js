#!/usr/bin/env node
// review-run.js checkout <pr> <head> | test <pr> — the reviewer's scratch clone and test run.
//
// Why a script: the reviewer must check out a head and run the tests of a product in any language,
// and the lane cannot list every toolchain's runner without locking languages out or opening a hole
// (a wildcard was got past with `timeout ... git push`; git run by the reviewer was got past with a
// fake bare repository whose config pointed its work tree outside review/). So the lane admits only
// this script, and the reviewer runs no git writes and names no paths: the clone is always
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
//   review_read_paths and review_keep_env name what a toolchain needs). No extra arguments: a runner's own options can point it
//   outside the clone, and the whole suite is what a review quotes.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { testCommandOf, FIX } = require('./lib/test-command.js');

// by prefix, as the sealed runner clears them (hjx.1.1.3): a role session sets more of them over time
const ROLE_VARS = /^(DELIVERY_|BEADS_|BD_)/;
// git variables that would point git at another repository or config than the clone's
const GIT_REPO_VARS = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|CONFIG|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|CONFIG_PARAMETERS|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/;
const USAGE = 'usage: review-run.js checkout <pr number> <full head sha> | review-run.js test <pr number>';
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
const keepsNetwork = (command) => !/run-tests\.js/.test(command);

function test(pr, { roleDir, team, env, spawn, out, err, platform }) {
  const c = cloneDir(roleDir, pr, { mustExist: true });
  if (c.problem) { err(`review-run: refused: ${c.problem}.`); return 2; }
  const t = testCommandOf(c.dir, team, { platform });
  if (t.problem) { err(`review-run: refused: ${t.problem}.\n${FIX}`); return 2; }
  // the commit under test, read with git pinned to the clone: a refused checkout leaves the clone where
  // it was, and the review must quote what it actually ran
  const at = spawn('git', ['-c', 'safe.bareRepository=explicit', `--git-dir=${path.join(c.dir, '.git')}`, 'rev-parse', 'HEAD'], { env: cleanEnv(env), encoding: 'utf8', timeout: 30e3, cwd: c.scratch });
  const sha = at && at.status === 0 ? String(at.stdout || '').trim() : 'unknown';
  out(`review-run: ${t.command} (${t.source}) in review/pr-${pr} at ${sha}`);
  const started = Date.now();
  const minutes = team && Number.isFinite(Number(team.test_timeout_minutes)) && Number(team.test_timeout_minutes) > 0 ? Number(team.test_timeout_minutes) : 60;
  const win = platform === 'win32';
  // which checks the head needs is read before this run's suite, without a fetch. That is not a
  // boundary: the seal isolates /tmp and processes only, so an earlier run could have written anything
  const plan = checkPlan(c, sha, env);
  if (!win && !keepsNetwork(t.command)) out('review-run: the network is not kept for this run: its command names this plugin\'s test runner, which runs only in a private network');
  // elsewhere through the sealed runner: the product's suite gets a capped private /tmp the OS destroys,
  // as every test run does (Copilot on #117); the runner keeps this directory and runs the line in sh
  const shellFor = (command) => (win ? { cmd: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`] }
    : { cmd: process.execPath, args: [path.join(__dirname, 'testing', 'run-tests.js'), `--isolate-review=${c.dir}`, ...readPaths(team, env).map((p) => `--read-path=${p}`), ...(keepsNetwork(command) ? ['--keep-network-for-review'] : []), '--', command] });
  // the head's code gets no credential the reviewer's session holds
  const testEnv = sealedEnv(env, team);
  const shell = shellFor(t.command);
  // windowsVerbatimArguments: cmd.exe does not read Node's \" escaping (node's own shell: true sets it)
  const r = spawn(shell.cmd, shell.args, { cwd: c.dir, env: testEnv, stdio: 'inherit', timeout: minutes * 60e3, windowsVerbatimArguments: win });
  const secs = Math.round((Date.now() - started) / 1000);
  if (r.error && r.error.code === 'ETIMEDOUT') { out(`review-run: stopped after ${minutes} minutes (team.json test_timeout_minutes)`); return 1; }
  const code = r.status === null ? 1 : r.status;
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

function main(argv, { env = process.env, cwd = process.cwd(), team, roleDir, spawn = spawnSync, out = console.log, err = console.error, platform = process.platform, procs } = {}) {
  const [cmd, pr, head, ...rest] = argv;
  const ok = (cmd === 'checkout' && PR.test(pr || '') && SHA.test(head || '') && !rest.length) || (cmd === 'test' && PR.test(pr || '') && head === undefined);
  if (!ok) { err(USAGE); return 2; }
  const role = roleOf({ cwd, roleDir, team, env, procs });
  if (!role.roleDir) { err('review-run: refused: no role session runs this command (its role folder is not known), so the scratch area (review/) is not known.'); return 2; }
  const ctx = { ...role, env, spawn, out, err, platform };
  return cmd === 'checkout' ? checkout(pr, head, ctx) : test(pr, ctx);
}

module.exports = { main, keepsNetwork, cleanEnv, sealedEnv, readPaths, ROLE_VARS, productUrl, GIT_PINS: ['-c', 'safe.bareRepository=explicit', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] };
if (require.main === module) process.exit(main(process.argv.slice(2)));
