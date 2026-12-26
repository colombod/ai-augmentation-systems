#!/usr/bin/env node
// scripts/verify-run.js run <bead> --criterion <n> — the Reality Checker's runner for a story whose
// customer surface is a command line (a CLI, a library, a service driven by commands).
//
// Why a script: the Reality Checker drives a screen; a terminal product has none, and the builder who
// wrote the story may not verify it. This runs the one command the Delivery Manager put in the
// criterion's script step (reality-check.js refine ... --command), against the DEPLOYED sha in a scratch
// clone (verify/<bead>-<sha> of the role directory, like review-run.js's review/pr-<n>), saves the
// command, sha, stdout, stderr and exit code as the capture under .delivery/evidence/artifacts/<bead>/,
// decides pass or fail itself (exit 0, and the step's `match` pattern found in stdout when it has one),
// and records the row through reality-check.js run-record, so every refusal there applies: the deployed
// sha, the run cap, a capture that backs one run. The agent running this never types a result.
// Every row says which machine ran it and what ran: the checker's host as team.json records it, the checkout's commit,
// and the version and commit of the plugin folder this runner uses. Which of the two the check is about is the Delivery
// Manager's declaration (refine --planned-as). For a step about the installed plugin (installed, both), a runner on
// another commit than the deployed one records nothing.
// A step that is a dry run (declared, or by its flags: lib/check-command.js dryRun) is not run and not recorded as a
// pass or a fail: the story bead gets one note that the criterion was not run and needs a real run.
//
// scripts/verify-run.js probe <spike> --step <file> [--minutes <n>] — the Reality Checker's runner for a
// spike about an external host. Why: assumptions.js probe takes an external-host probe from the Reality
// Checker only, whose lane runs commands only through this script, and a spike has no story, script or
// deploy for `run`. So this runs a step file committed in the project repository (the text at HEAD, so the
// capture names exactly what ran) with /bin/sh on the host, in a fresh temporary directory (a spike tests
// the host, not the product, so nothing is checked out), saves the capture and prints the
// assumptions.js probe command that records it. A non-zero exit is still a capture: it is what the host did.
// Exit codes: 0 the command ran and a row was recorded (a fail row is recorded too), or a probe ran and its
// capture was saved, whatever its exit; 1 refused; 2 usage.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const RR = require('./review-run.js');
const RC = require('./reality-check.js');
const MM = require('./lib/match-mode.js');
const L = require('./lib/launcher.js');
const PLUGIN_ROOT = path.join(__dirname, '..');
const G = require('./lib/gates.js');
const A = require('./lib/assumptions.js');
const { isSpike } = require('./assumptions.js');
const { whoAmI, writerProblem } = require('./lib/gate-context.js');

const USAGE = 'usage: verify-run.js run <bead> --criterion <n> | probe <spike> --step <file committed in the project repo> [--minutes <n>]';
// a host probe drives a real app (a sign-in, a model's reply), so its default is generous
const PROBE_MINUTES = 15;
const CAPTURE_MAX = 256 * 1024;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const refuse = (text) => ({ code: 1, out: `verify-run.js: ${text}` });

function parse(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (['--criterion', '--step', '--minutes'].includes(argv[i])) { if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`); out[argv[i].slice(2)] = argv[++i]; }
    else if (argv[i].startsWith('--')) throw new Error(`unknown option ${argv[i]}`);
    else out._.push(argv[i]);
  }
  return out;
}

// verify/<bead>-<sha12> under the real role directory; refused when it is not a plain directory
function cloneDir(roleDir, bead, sha) {
  const scratch = path.join(fs.realpathSync(roleDir), 'verify');
  const dir = path.join(scratch, `${bead}-${sha.slice(0, 12)}`);
  for (const p of [scratch, dir]) {
    let st = null;
    try { st = fs.lstatSync(p); } catch (e) { st = null; }
    if (st && !st.isDirectory()) return { problem: `${path.relative(path.dirname(scratch), p)} is not a plain directory` };
  }
  return { scratch, dir };
}

// The clone at exactly the deployed sha, every local change and untracked file removed. Git is pinned
// to the clone as review-run.js pins it: no discovery, no hooks or fsmonitor from the clone's config.
function checkoutDeployed({ roleDir, team, sha, bead, env, spawn }) {
  const c = cloneDir(roleDir, bead, sha);
  if (c.problem) return { problem: c.problem };
  const url = RR.productUrl(team, roleDir);
  if (!url) return { problem: 'the product repository is not known. Set it: start.js --product-repo <checkout or URL>, or "product_url" in team.json' };
  fs.mkdirSync(c.scratch, { recursive: true });
  const genv = { ...RR.cleanEnv(env), GIT_CEILING_DIRECTORIES: c.scratch, GIT_TERMINAL_PROMPT: '0' };
  const pinned = [...RR.GIT_PINS, `--git-dir=${path.join(c.dir, '.git')}`, `--work-tree=${c.dir}`];
  const git = (args) => spawn('git', args, { env: genv, encoding: 'utf8', timeout: 600e3, cwd: c.scratch });
  const fail = (what, r) => ({ problem: `${what} failed: ${String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ').slice(0, 400)}` });
  if (!fs.existsSync(c.dir)) {
    const r = git(['-c', 'safe.bareRepository=explicit', 'clone', '--quiet', '--no-checkout', '--', url, c.dir]);
    if (r.status !== 0) return fail(`clone of ${url}`, r);
  }
  for (const [what, args] of [[`fetch of ${sha}`, ['fetch', '--quiet', 'origin', sha]], [`checkout of ${sha}`, ['checkout', '--quiet', '--force', '--detach', `${sha}^{commit}`]], ['clean', ['clean', '-ffdxq']]]) {
    const r = git([...pinned, ...args]);
    if (r.status !== 0) return fail(what, r);
  }
  const at = String(git([...pinned, 'rev-parse', 'HEAD']).stdout || '').trim();
  if (at !== sha) return { problem: `the clone is at ${at || 'nothing'}, not the deployed ${sha}` };
  return { dir: c.dir, sha: at, url };
}

// The step's environment. By default the role's DELIVERY_* and beads variables are cleared, and the step is started
// with its role dropped (DELIVERY_ROLE_DROPPED=1, lib/session-identity.js judge): the step runs under the Reality
// Checker's session, which is the role the plugin's scripts read from the processes above them, and the mark takes
// that role away, so a command cannot write as the checker by accident. A step marked as_role (reality-check.js
// refine --as-role) runs as the Reality Checker itself, with its variables and without the mark: a writer such as
// operator.js sync then records as the session above it, and the code it runs is the deployed sha, not a pull
// request. Git's repository variables are cleared either way.
// DELIVERY_PLUGIN_ROOT names the plugin this runner runs from (the launcher's installed one), so a step
// reaches plugin files version-free and survives the next install (lib/launcher.js versionFree).
function stepEnv(env, who, step) {
  const { DROPPED } = require('./lib/session-identity.js');
  const clean = { ...RR.cleanEnv(env), [L.ROOT_ENV]: PLUGIN_ROOT };
  delete clean[DROPPED];
  if (!step.as_role) return { ...clean, [DROPPED]: '1' };
  const role = Object.fromEntries(Object.entries(env).filter(([k]) => RR.ROLE_VARS.test(k) && k !== DROPPED));
  return { ...clean, ...role, DELIVERY_ROLE: who.instance, DELIVERY_ROLE_DIR: who.roleDir, BEADS_ACTOR: who.actor };
}

// the end is kept as well as the start: a test run prints its totals last
const CAPTURE_HEAD = 64 * 1024;
const clip = (t) => (t.length > CAPTURE_MAX ? `${t.slice(0, CAPTURE_HEAD)}\n[truncated: ${t.length - CAPTURE_MAX} characters not kept here]\n${t.slice(CAPTURE_HEAD - CAPTURE_MAX)}` : t);

// The version and commit of the plugin folder this runner uses, each 'not known' where nothing says it. The commit is
// Claude Code's own record of that folder; git is not asked, since a folder that is no checkout would answer with a
// repository around it.
function installedCopy(pluginRoot, env) {
  const TV = require('./lib/team-versions.js');
  const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } };
  const manifest = TV.readJson(path.join(pluginRoot, '.claude-plugin', 'plugin.json')).value;
  const config = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude');
  const mine = (TV.installs(config).entries || []).filter((e) => e.installPath && e.sha && real(e.installPath) === real(pluginRoot))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  return { version: (manifest && manifest.version) || 'not known', commit: mine ? mine.sha : 'not known' };
}

// whether the checked out product is where this plugin is made: it holds the plugin's own manifest
function buildsPlugin(dir, pluginRoot) {
  const TV = require('./lib/team-versions.js');
  const name = (d) => ((TV.readJson(path.join(d, '.claude-plugin', 'plugin.json')).value) || {}).name;
  const mine = name(pluginRoot);
  return Boolean(mine) && [dir, path.join(dir, 'plugins', mine)].some((d) => name(d) === mine);
}

// the host name team.json records for the checker who runs this
function machineOf(who) {
  try {
    const i = require('./lib/manifest.js').expandInstances(who.team).find((x) => x.instance === who.instance);
    return (i && i.role.host) || 'not known';
  } catch (e) { return 'not known'; }
}

// what ran, in the words a row keeps: only what the step was declared to be about, never a guess at it
function whatRan(plannedAs, checkout, installed) {
  const of = { checkout: `checkout of ${checkout}`, installed: `installed ${installed.version}, commit ${installed.commit}` };
  if (plannedAs === 'both') return `${of.checkout}; ${of.installed}`;
  if (plannedAs === 'neither') return 'neither the checkout nor the installed plugin';
  return of[plannedAs] || 'not known';
}

// operator.js's refusal without a role (its code, and the message's words); either names the fix
const NO_ROLE = /not_allowed|no valid role marker|role dropped/;

function run(who, store, bead, a, { cwd, env, now, spawn, verifyRecord, pluginRoot }) {
  const wp = writerProblem(who, ['reality-checker']);
  if (wp) return refuse(wp.replace("the Delivery Manager's", "the Reality Checker's"));
  const n = Number(a.criterion);
  if (!Number.isInteger(n) || n < 1) return { code: 2, out: USAGE };
  const found = require('./lib/bd.js').lookupBead(store, bead);
  if (!found.bead) return refuse(require('./lib/bd.js').lookupProblem(bead, found));
  const b = found.bead;
  const m = b.metadata || {};
  const sha = String(m.deployed_sha || '');
  if (!SHA.test(sha)) return refuse(`${bead} has no full deployed sha (it has "${sha || 'none'}"): a check runs on a deploy recorded with the full sha (evidence.js state ${bead} deployed --sha <full sha>)`);
  const script = RC.readScript(who.root, bead);
  if (!script) return refuse(`no reality-check script for ${bead}: the Delivery Manager writes it (reality-check.js plan ${bead})`);
  if (!G.shaMatch(script.artifact && script.artifact.deployed_sha, sha)) return refuse(`the script is for ${(script.artifact && script.artifact.deployed_sha) || 'no deploy'}, not the deployed ${sha}: message the Delivery Manager to plan it again`);
  const group = (script.criteria || []).find((g) => g.criterion === n);
  if (!group) return refuse(`criterion ${n} is not in the script (${(script.criteria || []).map((g) => g.criterion).join(', ') || 'none'})`);
  const withCommand = (group.steps || []).filter((s) => typeof s.command === 'string' && s.command.trim());
  if (withCommand.length > 1) return refuse(`criterion ${n} has ${withCommand.length} steps with a command (steps ${withCommand.map((s) => s.n).join(', ')}): the runner runs exactly one, so none is silently ignored. The Delivery Manager keeps one command on the criterion (reality-check.js refine ${bead} --criterion ${n} --step <k> --command '<the one command>') and splits the rest into criteria`);
  const step = withCommand[0];
  if (!step) return refuse(`criterion ${n} has no step with a command: the Delivery Manager adds it (reality-check.js refine ${bead} --criterion ${n} --step 1 --command '<the command>' [--match '<pattern stdout must show>'])`);
  // a path into one installed version is gone after the next install: refused before any checkout, with the fix
  const vf = L.versionFree(step.command, who.root);
  if (vf.problem) return refuse(`criterion ${n} step ${step.n}: ${vf.problem}. Message the Delivery Manager to refine it (reality-check.js refine ${bead} --criterion ${n} --step ${step.n} --command ...)`);
  if (vf.command !== step.command) return refuse(`criterion ${n} step ${step.n}: the command names one installed version of the plugin, which the next install deletes. Message the Delivery Manager to refine it to: ${vf.command}`);
  // a command whose test files are not where it runs them checks nothing: refused before any checkout,
  // with no row and no andon, since the fault is the command's, not the product's (8l1.4.1.2)
  const CC = require('./lib/check-command.js');
  const paths = CC.testFileProblems(step.command, PLUGIN_ROOT);
  if (paths.length) return refuse(`criterion ${n} step ${step.n} cannot check anything: ${paths.join('; ')}. Nothing is recorded. Message the Delivery Manager to refine it (reality-check.js refine ${bead} --criterion ${n} --step ${step.n} --command ...)`);
  // a dry run prints and exits 0 without doing what the criterion says: no pass can rest on it
  const dry = CC.dryRun(step, group.text);
  if (dry) {
    const note = `reality check ${bead} criterion ${n} at ${sha.slice(0, 12)}: not run, needs a real run (step ${step.n} is a dry run: ${dry})`;
    let noted = String(b.notes || '').includes(note);
    if (!noted) { try { store.update(bead, { appendNotes: note }); noted = true; } catch (err) { noted = false; } }
    return refuse(`criterion ${n} step ${step.n} was not run and needs a real run: it is a dry run (${dry}), which does not do what the criterion says. No pass and no fail is recorded${noted ? `; ${bead} has a note saying so` : ''}.\nMessage the Delivery Manager to give the step a command that really does the work (reality-check.js refine ${bead} --criterion ${n} --step ${step.n} --command '<the command, for real>'), and leave the check open. (Only a criterion that is itself a syntax check or about a dry run is declared so, by the Delivery Manager, with the reason: --no-dry-run '<why>'.)`);
  }
  const override = CC.overrideOf(step);
  const allowed = override ? CC.overrideText(override) : null;
  if (!who.roleDir) return refuse('not in a role directory, so the scratch area (verify/) is not known.');
  // refine refuses --as-role on any other command; checked again here for a script edited by hand, and
  // here alone with the checker's role directory, the only directory a cd in such a step may enter
  const roleProblem = step.as_role ? RC.asRoleProblem(step.command, { roleDir: who.roleDir, projectRoot: who.root }) : null;
  if (roleProblem) return refuse(`criterion ${n} step ${step.n}: ${roleProblem}. Message the Delivery Manager`);
  const minutes = Number(script.cap && script.cap.minutes) > 0 ? Number(script.cap.minutes) : RC.DEFAULT_CAP.minutes;
  // the run cap is checked before any checkout or spawn: an over-cap run executes nothing and leaves no capture
  const attempts = (script.cap && script.cap.attempts) || RC.DEFAULT_CAP.attempts;
  const spent = G.readEvidence(who.root, bead).filter((r) => r.type === 'row' && r.via === 'reality-check' && r.arm !== 'side' && Number(r.criterion) === n && G.shaMatch(r.sha, sha));
  if (spent.length >= attempts) return refuse(`criterion ${n} already has ${spent.length} run(s) on ${sha.slice(0, 12)}, the script's cap.\nStop and message the Delivery Manager: a new run needs a new deploy or a new script`);
  const co = checkoutDeployed({ roleDir: who.roleDir, team: who.team, sha, bead, env, spawn });
  if (co.problem) return refuse(co.problem);
  const plannedAs = step.planned_as || 'not known';
  // "installed" is this plugin only where it is the product being checked: of another product's, the runner knows nothing
  const own = buildsPlugin(co.dir, pluginRoot);
  const installed = own ? installedCopy(pluginRoot, env) : { version: 'not known', commit: 'not known' };
  const runner = installedCopy(pluginRoot, env);
  // compared once, before the run: an update installed beside this folder while the check runs changes nothing here
  if (['installed', 'both'].includes(plannedAs) && installed.commit !== 'not known' && !G.shaMatch(installed.commit, sha)) {
    return refuse(`criterion ${n} step ${step.n} is about the installed plugin, and this runner's copy (${installed.version}) is at commit ${installed.commit}, not the deployed ${sha}. Nothing is recorded and no try is used.\nWhere this copy is older than the deploy: update the plugin and restart the Reality Checker, then run this again. Where a newer one is live than the deploy recorded: message the Delivery Manager to record the deploy again at what is live now; every criterion is then checked again. Never record the deploy at an older commit.`);
  }
  const started = Date.now();
  const r = spawn('/bin/sh', ['-c', step.command], { cwd: co.dir, env: stepEnv(env, who, step), encoding: 'utf8', timeout: minutes * 60e3, maxBuffer: 16 * 1024 * 1024 });
  const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
  const code = r.status === null ? null : r.status;
  const stdout = String(r.stdout || '');
  // a test run that found no test checked nothing: no row, no andon, the command goes back to refine
  if (CC.zeroTests(step.command, `${stdout}\n${r.stderr || ''}`)) return refuse(`criterion ${n} step ${step.n} ran no test (its test run reports none, or found no test file): the command checks nothing, so nothing is recorded and no andon is raised. Message the Delivery Manager to refine it (reality-check.js refine ${bead} --criterion ${n} --step ${step.n} --command ...)`);
  // the match is read in the mode refine stored with it: literal text, or a pattern (lib/match-mode.js);
  // a step stored before modes passes on either, so regex characters in it can never fail a passing run
  let matched = true;
  const mode = step.match_mode;
  if (step.match) {
    if (mode !== undefined && !MM.MODES.includes(mode)) return refuse(`step ${step.n} has match_mode ${JSON.stringify(mode)}, which is neither literal nor regex: message the Delivery Manager to refine it`);
    if (mode === 'regex') { try { new RegExp(step.match); } catch (err) { return refuse(`step ${step.n} has a match that is not a pattern (${err.message})`); } }
    matched = MM.matches(step.match, mode, stdout);
  }
  const pass = !timedOut && code === 0 && matched;
  const why = timedOut ? `stopped after ${minutes} minutes` : code !== 0 ? `exit ${code === null ? 'by signal' : code}` : matched ? 'exit 0' : `exit 0 but stdout does not show the ${MM.describe(step.match, mode)}`;
  // the refusal of a role-scoped writer run without the role: name the fix, so the fail is not read as the product's
  const hint = !pass && !step.as_role && NO_ROLE.test(`${stdout}${r.stderr || ''}`) && !RC.asRoleProblem(step.command, { roleDir: who.roleDir, projectRoot: who.root })
    ? `\nthe command needs a role identity, which this step does not keep: the Delivery Manager marks it (reality-check.js refine ${bead} --criterion ${n} --step ${step.n} --as-role) and plans a new run` : '';
  // the capture sits in the checker's own project clone, where its lane writes; run-record publishes it
  const base = path.join(who.roleDir, 'project');
  const dir = path.join(base, '.delivery', 'evidence', 'artifacts', bead);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `verify-c${n}-${sha.slice(0, 7)}-${Date.parse(now) || started}.txt`);
  fs.writeFileSync(file, [`$ ${step.command}`, `sha: ${co.sha}`, `repo: ${co.url}`, `machine: ${machineOf(who)}`, `runner's plugin: ${runner.version}, commit ${runner.commit}`, `planned as: ${plannedAs}`, `at: ${now}`, `criterion: ${n} step ${step.n}`, step.match ? MM.describe(step.match, mode) : 'match: none', `as role: ${step.as_role ? who.instance : 'no'}`, ...(allowed ? [`dry run: ${allowed}`] : []), `result: ${pass ? 'pass' : 'fail'} (${why})`, '', '--- stdout ---', clip(stdout), '--- stderr ---', clip(String(r.stderr || '')), `--- exit ${code === null ? 'signal' : code} after ${Math.round((Date.now() - started) / 1000)}s ---`, ''].join('\n'));
  const rec = RC.main(['run-record', bead, '--criterion', String(n), '--result', pass ? 'pass' : 'fail', '--artifact', file, '--observed-version', co.sha], { cwd, env, bd: store, now, verifyRecord, who, where: { machine: machineOf(who), ran: whatRan(plannedAs, co.sha, installed), planned_as: plannedAs } });
  return { code: rec.code, out: `verify-run.js: criterion ${n} of ${bead}: \`${step.command}\` in verify/${bead}-${sha.slice(0, 12)} at ${co.sha}: ${pass ? 'pass' : 'fail'} (${why})${allowed ? `\nthe step is ${allowed}` : ''}${hint}\n${rec.out}`, row: rec.row };
}

// What the step file says an exit code means ("Exit 0 = answered; 2 = not signed in (owner step)"), so
// the output can repeat it without this runner knowing any one host
function exitMeaning(text, code) {
  for (const line of text.split('\n').filter((l) => /\bexit\b/i.test(l))) {
    for (const piece of line.split(';')) {
      const m = /(?:^|[\s#])(\d{1,3})\s*=\s*(.+?)\.?\s*$/.exec(piece);
      if (m && Number(m[1]) === code) return m[2];
    }
  }
  return null;
}

// The step file as committed at the project's HEAD; refused when untracked or changed, since the capture
// must name the exact text that ran
function committedStep(root, rel, { env, spawn }) {
  const genv = { ...RR.cleanEnv(env), GIT_TERMINAL_PROMPT: '0' };
  const git = (...args) => spawn('git', ['-C', root, ...args], { env: genv, encoding: 'utf8', timeout: 60e3 });
  if (git('ls-files', '--error-unmatch', '--', rel).status !== 0) return { problem: `${rel} is not committed in the project repository: commit it, then probe` };
  const st = git('status', '--porcelain', '--', rel);
  if (st.status !== 0 || String(st.stdout || '').trim()) return { problem: `${rel} differs from its committed text: commit or restore it, then probe` };
  const commit = String(git('rev-parse', 'HEAD').stdout || '').trim();
  const blob = String(git('rev-parse', `HEAD:./${rel}`).stdout || '').trim();
  const shown = git('show', `HEAD:./${rel}`);
  if (!SHA.test(commit) || !SHA.test(blob) || shown.status !== 0) return { problem: `${rel} could not be read at HEAD of the project repository` };
  return { commit, blob, text: String(shown.stdout) };
}

function probe(who, store, id, a, { env, now, spawn }) {
  const wp = writerProblem(who, ['reality-checker']);
  if (wp) return refuse(wp.replace("the Delivery Manager's", "the Reality Checker's"));
  const minutes = a.minutes === undefined ? PROBE_MINUTES : Number(a.minutes);
  if (!(minutes > 0)) return { code: 2, out: USAGE };
  const found = require('./lib/bd.js').lookupBead(store, id);
  if (!found.bead) return refuse(require('./lib/bd.js').lookupProblem(id, found));
  const b = found.bead;
  if (!isSpike(b)) return refuse(`${id} is not a spike bead: a story is checked with verify-run.js run ${id} --criterion <n>`);
  const m = b.metadata || {};
  const slug = G.initiativeOf(b);
  const asm = slug && m.assumption ? A.loadRegister(who.root, slug).rows.find((r) => r.id === m.assumption) || null : null;
  // only an external host needs the Reality Checker; other kinds are probed by the Spike Researcher or a builder
  if (!asm || asm.kind !== 'external-host') return refuse(`${id} has no external-host assumption in its register (${asm ? `${asm.id} is ${asm.kind}` : `${m.assumption || 'none'} not found`}): message the Delivery Manager`);
  const rel = path.normalize(String(a.step));
  if (path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') return refuse(`--step names a file in the project repository, relative to its root (got ${a.step})`);
  if (!who.roleDir) return refuse('not in a role directory, so the capture area (the project clone of the role directory) is not known.');
  const step = committedStep(who.root, rel, { env, spawn });
  if (step.problem) return refuse(step.problem);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const started = Date.now();
  let r;
  try { r = spawn('/bin/sh', ['-c', step.text], { cwd: work, env: RR.cleanEnv(env), encoding: 'utf8', timeout: minutes * 60e3, maxBuffer: 16 * 1024 * 1024 }); } finally { fs.rmSync(work, { recursive: true, force: true }); }
  const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
  const code = r.status === null ? null : r.status;
  const meaning = timedOut || code === null ? null : exitMeaning(step.text, code);
  const why = timedOut ? `stopped after ${minutes} minutes` : `exit ${code === null ? 'by signal' : code}${meaning ? ` (the step says: ${meaning})` : ''}`;
  // the capture sits in the checker's own project clone, where its lane writes, as for run
  const dir = path.join(who.roleDir, 'project', '.delivery', 'evidence', 'artifacts', id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `probe-${step.blob.slice(0, 7)}-${Date.parse(now) || started}.txt`);
  fs.writeFileSync(file, [`$ /bin/sh -c "$(git show ${step.commit}:${rel})"`, `step: ${rel}`, `project commit: ${step.commit}`, `step blob: ${step.blob}`, `at: ${now}`, `spike: ${id} (${asm.id})`, `result: ${why}`, '',
    '--- step ---', step.text, '--- stdout ---', clip(String(r.stdout || '')), '--- stderr ---', clip(String(r.stderr || '')), `--- exit ${code === null ? 'signal' : code} after ${Math.round((Date.now() - started) / 1000)}s ---`, ''].join('\n'));
  const owner = meaning && /\bowner\b/i.test(meaning) ? '\nthe host needs an owner step: message the Delivery Manager with this capture' : '';
  const next = `node ${path.join(__dirname, 'assumptions.js')} probe ${id} --host '<app and mode>' --observed '<what the capture shows>' --artifact ${file}`;
  return { code: 0, file, out: `verify-run.js: ${rel} at ${step.commit.slice(0, 12)} on ${id}: ${why}${owner}\ncapture: ${file}\nNext: ${next}` };
}

function main(argv, { cwd = process.cwd(), env = process.env, bd, now, who: given, spawn = spawnSync, verifyRecord, pluginRoot = PLUGIN_ROOT } = {}) {
  let a;
  try { a = parse(argv); } catch (err) { return { code: 2, out: `verify-run.js: ${err.message}\n${USAGE}` }; }
  const [cmd, id] = a._;
  const shape = cmd === 'run' ? a.criterion !== undefined && a.step === undefined && a.minutes === undefined
    : cmd === 'probe' ? a.step !== undefined && a.criterion === undefined : false;
  if (!shape || !id || a._.length !== 2) return { code: 2, out: USAGE };
  const who = given || whoAmI({ cwd, env });
  if (!who.root) return { code: 2, out: 'verify-run.js: no project found; run it from the role directory' };
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root });
  if (cmd === 'probe') return probe(who, store, id, a, { env, now: now || new Date().toISOString(), spawn });
  return run(who, store, id, a, { cwd, env, now: now || new Date().toISOString(), spawn, verifyRecord, pluginRoot });
}

module.exports = { main, checkoutDeployed };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `verify-run.js: ${err.message}\n${USAGE}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
