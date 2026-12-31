#!/usr/bin/env node
// check.js run [<commit>] [--in <checkout>] — a builder's own test run before a push, so that no pull request goes red.
// check.js show [--in <checkout>]           — the queue, the last results and the heads allowed without one.
// check.js allow <full sha> --reason '...'  — the Delivery Manager lets one head be pushed without a pass.
// [--project <planning project>] for a run outside every role session.
//
// run tests what GitHub will: the commit (HEAD by default, and then nothing may be uncommitted) merged into the main of
// now, fetched first, in a clean clone of its own under <state>/delivery/checks/, sealed and shut in that clone as a
// review's run is (review-run.js). In order:
//   1. the quick part, which waits for nobody: the checks that .delivery/features.json marks "always", then those of the
//      features the change is known to reach (lib/feature-checks.js), when they are few. A failure ends the run here;
//   2. the product's whole test command (lib/test-command.js), one at a time on this host (lib/run-queue.js), bounded by
//      team.json test_timeout_minutes. What features the change reaches never leaves a test out of it. This plugin's own
//      command cannot check its seal from inside it, so that part (ci.js --outside) runs before it, in the same turn,
//      with no seal: it is the author's own code, on the author's machine, as on GitHub's. It fails the head but where
//      it says that this machine can seal no run.
// Where the product's GitHub workflow names a Node version, the run is made on that one when this machine has it
// (lib/test-node.js); else on the Node there is, and the record and every line about it say so.
// A failure is recorded at once. When a later run of the same merged files passes, its record names as flaky the tests that
// failed before. A test that fails on main too blocks like any other: the Delivery Manager can allow the head.
//
// The result is recorded per merged tree (lib/checks.js), and the push gate reads it (hooks/scripts/gate-push.js):
//   pass    the whole suite passed. A run that says it ran no test is no pass; one whose count cannot be read goes by its
//           exit code, and the record says so.
//   fail    a test failed, the run did not end in time, or the commit does not merge into main.
//   cannot  the tooling, not the product: no test command is known, no sandbox can be made here, or the disk is full.
// It is the author's own word: a review and the merge gate never take it for theirs.
// Exit: 0 pass, 1 fail, 2 refused or stopped (nothing was recorded), 3 cannot.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const RR = require('./review-run.js');
const T = require('./lib/test-command.js');
const K = require('./lib/checks.js');
const { startOf, runnerOf, holderOf } = require('./lib/run-queue.js');

const USAGE = "usage: check.js run [<commit>] [--in <checkout>] | check.js show [--in <checkout>] | check.js allow <full head sha> --reason '<why>' [--in <checkout>]";
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const EXIT = { pass: 0, fail: 1, cannot: 3 };
// a run needs this much room for its clone and its log
const ROOM = 200 * 1024 * 1024;
const LOG_DAYS = 14;
// what a test command leaves to whoever makes its seal takes a minute or two
const OUTSIDE_MINUTES = 10;
// the seal check's own words for a machine where it can prove nothing (testing/seal-check.js)
const NO_SEAL = /^seal-check: .*a run cannot be sealed on this host$/m;
// a change that reaches more features than this is not told sooner by their checks, one after the other and beside
// whatever run holds the turn, than by the whole suite
const FEW = 3;
const short = (s) => String(s).slice(0, 12);
const firstLine = (s) => String(s || '').trim().split('\n')[0].slice(0, 300);

class Stop extends Error { constructor(result, why) { super(why); this.result = result; } }

// { cmd, commit, in, reason, project } or null
function argsOf(argv) {
  const o = { cmd: argv[0] };
  const rest = [];
  for (let i = 1; i < argv.length; i++) {
    const m = /^--(in|reason|project)$/.exec(argv[i]);
    if (m) { o[m[1]] = argv[++i]; if (!o[m[1]] || !o[m[1]].trim()) return null; } else if (argv[i].startsWith('-')) return null; else rest.push(argv[i]);
  }
  [o.commit] = rest;
  const ok = (o.cmd === 'run' && rest.length < 2 && !o.reason) || (o.cmd === 'show' && !rest.length && !o.reason) || (o.cmd === 'allow' && rest.length === 1 && SHA.test(rest[0]) && o.reason);
  return ok ? o : null;
}

// The tests a runner's output names as failed, each with its file from the clone's root where that is told.
// Node (tap, or spec's closing list) gives each a place; jest, pytest and others name the file on a FAIL line.
function failuresIn(text, dir, patterns) {
  const { failingTests } = require('./testing/run-tests.js');
  const plain = String(text).replace(/\x1b\[[0-9;]*m/g, '');
  const rel = (p) => { const r = path.relative(dir, path.resolve(dir, p)).split(path.sep).join('/'); return r.startsWith('..') || !T.isTestFile(r, patterns) ? null : r; };
  const fileAt = (l) => rel(String(l || '').replace(/^file:\/\//, '').replace(/:\d+:\d+$/, ''));
  const out = failingTests(plain).map((f) => ({ name: f.name, file: fileAt(f.location) }));
  for (const m of plain.matchAll(/^test at (.+:\d+:\d+)\n\S+ (.+?)(?: \([\d.]+m?s\))?$/gm)) out.push({ name: m[2], file: fileAt(m[1]) });
  for (const m of plain.matchAll(/^\s*(?:FAIL|FAILED|ERROR)\s+(\S+)/gm)) { const file = rel(m[1].split('::')[0]); if (file) out.push({ name: m[1], file }); }
  // this plugin's suite run from an installed copy (testing/installed-copy.js)
  for (const m of plain.matchAll(/^installed-copy: (?:test ("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*") failed|((?:no test ran in|skipped and not on the list:|on the list and not skipped:) .+))$/gm)) out.push({ name: m[3] ? `installed copy: ${m[3]}` : `${JSON.parse(m[2])} (${JSON.parse(m[1])}, in the installed copy)`, file: null });
  const label = (f) => (f.file && !f.name.includes(f.file) ? `${f.name} (${f.file})` : f.name);
  return [...new Set(out.map(label))];
}

// The clone a run works in, and what it does there
function workshop({ top, head, folder, team: given, env: outer, spawn, platform }) {
  let [team, env] = [given, outer];
  const parent = path.join(folder, 'work');
  const logs = path.join(folder, 'log');
  fs.mkdirSync(parent, { recursive: true });
  fs.mkdirSync(logs, { recursive: true });
  // what a killed run left, once its tests have ended too, and old logs
  for (const d of new Set(fs.readdirSync(parent).map((f) => f.replace(/\.runner$/, '')))) {
    const [pid, start] = d.split('-');
    const left = path.join(parent, d);
    if (startOf(Number(pid)) !== start && !runnerOf(`${left}.runner`, RR.minutesOf(team) * 60e3)) for (const f of [left, `${left}.runner`]) fs.rmSync(f, { recursive: true, force: true });
  }
  for (const f of fs.readdirSync(logs)) if (Date.now() - fs.statSync(path.join(logs, f)).mtimeMs > LOG_DAYS * 86400e3) fs.rmSync(path.join(logs, f), { force: true });
  const dir = path.join(fs.realpathSync(parent), `${process.pid}-${startOf(process.pid)}`);
  const genv = { ...RR.cleanEnv(env), GIT_CEILING_DIRECTORIES: path.dirname(dir), GIT_TERMINAL_PROMPT: '0' };
  const plain = (cwd, ...a) => spawn('git', a, { cwd, env: genv, encoding: 'utf8', timeout: 600e3, maxBuffer: 1 << 26 });
  const git = (...a) => plain(path.dirname(dir), ...RR.GIT_PINS, '-c', 'user.name=check', '-c', 'user.email=check@localhost', '-c', 'commit.gpgsign=false', `--git-dir=${path.join(dir, '.git')}`, `--work-tree=${dir}`, ...a);
  const text = (r) => String(r.stdout || '').trim();
  const roomFor = () => { try { const s = fs.statfsSync(folder); return s.bavail * s.bsize > ROOM; } catch (err) { return true; } };
  // tooling that failed: a full disk is told apart, since then nothing that follows says anything
  const must = (what, r) => { if (r.status === 0) return text(r); if (!roomFor()) throw new Stop('cannot', 'the disk is full'); throw new Stop('refused', `${what}: ${firstLine(r.stderr || r.stdout || (r.error && r.error.message))}`); };
  let branch = null;
  const w = { dir, runner: `${dir}.runner`, base: null, branch, tree: null };
  w.clone = () => {
    if (!roomFor()) throw new Stop('cannot', 'the disk is full');
    fs.rmSync(dir, { recursive: true, force: true });
    must('the checkout could not be cloned', plain(top, 'clone', '--quiet', '--no-checkout', '--', top, dir));
    const origin = text(plain(top, 'remote', 'get-url', 'origin'));
    const url = !origin ? top : /^(?:[\w+.-]+:\/\/|[^/\s]+:)/.test(origin) ? origin : path.resolve(top, origin);
    must('the clone could not be set up', git('remote', 'set-url', 'origin', url));
    if (git('cat-file', '-e', `${head}^{commit}`).status !== 0) must(`${short(head)} could not be fetched`, git('fetch', '--quiet', '--', top, head));
    branch = (team && team.product_branch) || (/^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(must('the product repository does not answer', git('ls-remote', '--symref', 'origin', 'HEAD'))) || [])[1] || 'main';
    w.branch = branch;
  };
  // main as it is now, with the head merged in; true when main had moved
  w.merge = () => {
    must(`${branch} could not be fetched`, git('fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`));
    const base = must(`${branch} could not be read`, git('rev-parse', `refs/remotes/origin/${branch}`));
    if (base === w.base) return false;
    w.base = base;
    w.tree = null;
    w.at(base);
    const r = git('merge', '--quiet', '--no-ff', '--no-edit', '-m', 'the head to be pushed, merged for its tests', head);
    if (r.status !== 0) {
      const files = text(git('diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean);
      if (!files.length) must(`${short(head)} could not be merged into ${branch}`, r);
      throw new Stop('fail', `it does not merge into ${branch}: conflicts in ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}. Merge ${branch} into your branch first`);
    }
    w.merged = must('the merge could not be read', git('rev-parse', 'HEAD'));
    w.tree = must('the merge could not be read', git('rev-parse', 'HEAD^{tree}'));
    return true;
  };
  // the runs from here on have this Node first in PATH, and its folder in their seal
  w.on = (node) => { env = node.env; if (node.show) { w.node = path.join(node.bin, 'node'); team = { ...team, review_read_paths: [...(Array.isArray(team && team.review_read_paths) ? team.review_read_paths : []), node.show] }; } };
  w.at = (commit) => { must('the clone could not be checked out', git('checkout', '--quiet', '--force', '--detach', commit)); must('the clone could not be cleaned', git('clean', '-ffdxq')); };
  const minutes = RR.minutesOf(team);
  const c = { dir, runner: `${dir}.runner` };
  // { code, text, late, log } of one command in the clone, sealed; its output goes to a log of its own
  w.exec = (command, label) => {
    const log = path.join(logs, `${short(head)}.${label}.log`);
    const { r, text: said } = RR.runKept(log, spawn, RR.shellOf(c, team, env, platform, command), { cwd: dir, env: RR.sealedEnv(env, team), timeout: minutes * 60e3, windowsVerbatimArguments: platform === 'win32' }, () => {});
    const late = Boolean(r.error && r.error.code === 'ETIMEDOUT');
    if (r.status !== 0 && !late && !roomFor()) throw new Stop('cannot', 'the disk is full');
    return { code: late || r.status === null ? 1 : r.status, text: said, late, log };
  };
  // the same of a script of the clone that has to run outside a seal
  w.outside = (file) => {
    const log = path.join(logs, `${short(head)}.outside.log`);
    const { r, text: said } = RR.runKept(log, spawn, { cmd: w.node || process.execPath, args: [file, T.OUTSIDE, `--runner-file=${c.runner}`] }, { cwd: dir, env: RR.sealedEnv(env, team), timeout: OUTSIDE_MINUTES * 60e3 }, () => {});
    const late = Boolean(r.error && r.error.code === 'ETIMEDOUT');
    if (r.status !== 0 && !late && !roomFor()) throw new Stop('cannot', 'the disk is full');
    const why = late ? `stopped after ${OUTSIDE_MINUTES} minutes` : firstLine(said.trim().split('\n').pop()) || `exit ${r.status}`;
    if (r.status === 2 && !late && NO_SEAL.test(said)) throw new Stop('cannot', `the part of the tests that runs outside its seal cannot run here: ${why}`);
    return { ok: r.status === 0, why, failed: [], log };
  };
  // whether a sealed run can be made here at all, asked with a command that does nothing
  w.sandbox = () => {
    if (platform === 'win32') return;
    const s = RR.shellOf(c, team, env, platform, 'true');
    const r = spawn(s.cmd, s.args, { cwd: dir, env: RR.sealedEnv(env, team), encoding: 'utf8', timeout: 60e3 });
    if (r.status !== 0) throw new Stop('cannot', `no sandbox can be made here: ${firstLine(r.stderr || (r.error && r.error.message) || `exit ${r.status}`)}`);
  };
  w.minutes = minutes;
  w.done = () => { for (const f of [dir, c.runner]) fs.rmSync(f, { recursive: true, force: true }); };
  return w;
}

// Runs one command on the merged tree: { ok, why, ran, failed, clock, log }.
// tests: it is the product's test command, so a run of no test is no pass.
function once(w, command, label, { team, tests }) {
  const r = w.exec(command, label);
  const report = T.testsReported(r.text);
  const clock = [...r.text.matchAll(/^ci: clock (\S+)$/gm)].map((m) => m[1]).join(', ') || 'now';
  const note = (/^ci: (this is Node .+)$/m.exec(r.text) || [])[1] || null;
  const out = { ok: r.code === 0, note, why: null, ran: report ? report.ran : null, failed: [], clock, log: r.log };
  if (r.late) return { ...out, ok: false, why: `stopped after ${w.minutes} minutes (team.json test_timeout_minutes)` };
  if (r.code === 0) {
    if (tests && report && report.ran <= 0) return { ...out, ok: false, why: 'no test ran' };
    return { ...out, why: tests && !report ? T.NO_COUNT : null };
  }
  const found = failuresIn(r.text, w.dir, T.namedTestsOf(team, w.dir).patterns || ['**/*']);
  return { ...out, failed: found, why: found.length ? `${found.length} failing` : `exit ${r.code}` };
}

function run(o, ctx) {
  const { env, spawn, say, root, team, by, top, folder, queue, platform } = ctx;
  const ask = (...a) => { const r = spawn('git', a, { cwd: top, env: RR.cleanEnv(env), encoding: 'utf8', timeout: 60e3 }); return r.status === 0 ? String(r.stdout || '').trimEnd() : null; };
  const refuse = (why) => { say(`check: refused: ${why}. Nothing was run.`); return 2; };
  const tip = ask('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  const head = o.commit ? ask('rev-parse', '--verify', '--quiet', `${o.commit}^{commit}`) : tip;
  if (!head) return refuse(`${o.commit || 'HEAD'} is no commit of ${top}`);
  if (head === tip) {
    const dirty = ask('status', '--porcelain', '--untracked-files=all');
    if (dirty === null) return refuse('git could not say whether everything is committed');
    if (dirty) { const l = dirty.split('\n'); return refuse(`these are not committed, so they would not be pushed: ${l.slice(0, 8).map((x) => x.slice(3)).join(', ')}${l.length > 8 ? ` and ${l.length - 8} more` : ''}. Commit them, or remove or ignore them`); }
  }
  const headTree = ask('rev-parse', `${head}^{tree}`);
  const w = workshop({ top, head, folder, team, env, spawn, platform });
  const began = Date.now();
  const rec = { head, head_tree: headTree, tree: null, base: null, command: null, clock: null, result: null, ran: null, failed: [], flaky: [], why: null, node: null, note: null, seconds: 0, quick_seconds: null, by, at: null };
  const seconds = (since) => Math.round((Date.now() - since) / 1000);
  let turn = null;
  let waited = 0;
  const take = (s, label) => {
    rec.failed.push(...s.failed);
    if (!s.ok) { say(`check: the output is in ${s.log}`); throw new Stop('fail', `${label}: ${s.why}`); }
  };
  try {
    w.clone();
    w.merge();
    const t = T.testCommandOf(w.dir, team, { platform });
    if (t.problem) throw new Stop('cannot', `${t.problem}. ${T.FIX}`);
    rec.command = t.command;
    for (const l of RR.settingsChanged(root, team)) say(`check: ${l}`);
    const node = require('./lib/test-node.js').pick(require('./lib/test-node.js').wantedOf(w.dir, t.command), { env, cwd: folder, spawn, platform });
    if (node) {
      w.on(node);
      rec.node = { ran: node.ran, github: node.github, same: node.same };
      rec.note = node.note;
    }
    // before a pass of the same files is taken over: the project's list can change while they do not
    listCheck(w, { root, env, say, rec });
    mapAnswer(w, { root, env, say });
    const listed = w.tree;
    const known = K.read(folder).filter((r) => r.tree === w.tree && r.command === t.command).pop();
    // a pass on another Node does not stand in for the run that can be made on GitHub's now
    const better = known && rec.node && rec.node.same && (known.node ? !known.node.same : known.note);
    if (known && known.result === 'pass' && !better) {
      // the newest of all again: with another main these files may have failed since
      K.write(folder, { ...known, head, head_tree: headTree, base: w.base, by, at: new Date().toISOString() });
      say(`check: pass: these same files, merged into ${w.branch} ${short(w.base)}, already passed at ${known.at}; nothing was run again.`);
      for (const l of [known.why, known.note].filter(Boolean)) say(`check: ${l}`);
      return 0;
    }
    w.sandbox();
    let need = { none: true };
    try { need = require('./lib/feature-checks.js').required(w.dir, w.branch, head, { env: RR.cleanEnv(env), fetch: false }); } catch (err) { need = { error: firstLine(err.message) }; }
    if (need.error) say(`check: the quick part is left out: ${need.error}. The whole suite follows.`);
    const quick = new Map(); // command -> feature ids
    const reached = (need.checks || []).filter((x) => need.reached.includes(x.id));
    const many = new Set(reached.map((x) => x.id)).size > FEW;
    if (many) say(`check: the change reaches ${need.reached.length} features, so the whole suite tests them, not a check for each first.`);
    for (const c of [...(need.always || []), ...(many ? [] : reached)]) quick.set(c.command, [...new Set([...(quick.get(c.command) || []), c.id])]);
    const from = Date.now();
    let n = 0;
    for (const [command, ids] of quick) {
      const s = once(w, command, `quick-${n += 1}`, { team });
      say(`check: ${ids.join(', ')}: ${s.ok ? 'pass' : 'fail'}`);
      if (!s.ok && !s.failed.length) s.failed = ids;
      take(s, `the check of ${ids.join(', ')}`);
    }
    rec.quick_seconds = quick.size ? seconds(from) : null;
    if (quick.size) say(`check: the quick part passed in ${rec.quick_seconds}s; the whole suite follows.`);
    const asked = Date.now();
    try { turn = queue.take(`the tests of ${path.basename(top)}${by ? ` for ${by}` : ''}`, { env, runner: w.runner, limit: w.minutes * 60e3, say: (l) => say(`check: ${l}`) }); } catch (err) { throw new Stop('cannot', `the queue of test runs cannot be kept: ${firstLine(err.message)}`); }
    waited = Date.now() - asked;
    // the wait can be long: main as it is when the turn comes; the quick part left files in the clone
    if (!w.merge()) w.at(w.merged);
    if (w.tree !== listed) { listCheck(w, { root, env, say, rec }); mapAnswer(w, { root, env, say }); }
    say(`check: ${t.command} (${t.source}) on ${short(head)} merged into ${w.branch} ${short(w.base)}, for up to ${w.minutes} minutes`);
    const outside = T.outsideOf(w.dir, t.command);
    const left = outside && !RR.isolated(env, platform) ? 'the check of the seal is left out: this run is inside a seal already, or on Windows' : null;
    if (left) say(`check: ${left}`);
    else if (outside) { take(w.outside(outside), 'the part of the tests that runs outside its seal'); say('check: the part that runs outside its seal passed'); }
    const s = once(w, t.command, 'suite', { team, tests: true });
    rec.ran = s.ran;
    rec.clock = s.clock;
    rec.note = rec.note || s.note;
    take(s, 'the test command');
    rec.result = 'pass';
    rec.why = [s.why, left].filter(Boolean).join('; ') || null;
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    if (err.result === 'refused') { say(`check: stopped: ${err.message}. Nothing was recorded.`); return 2; }
    rec.result = err.result;
    rec.why = err.message;
  } finally {
    if (turn) turn.release();
    w.done();
  }
  Object.assign(rec, { tree: w.tree, base: w.base, seconds: Math.round((Date.now() - began - waited) / 1000), at: new Date().toISOString() });
  // the same files failed before: these come and go. Not the list: it can be the project's, and change while they do not
  const before = w.tree && K.read(folder).filter((r) => r.tree === w.tree).pop();
  // but for what failed on another Node than this run's
  if (before && !(rec.node && before.node && rec.node.same !== before.node.same)) rec[rec.result === 'pass' ? 'flaky' : 'failed_before'] = [...new Set([...(before.failed_before || []), ...(before.failed.length || before.result !== 'fail' ? before.failed : [before.why])])].filter((x) => x !== LIST);
  // a run that could not be made says nothing against a fail
  try { if (!(before && before.result === 'fail' && rec.result === 'cannot')) K.write(folder, rec); } catch (err) { say(`check: this result could not be recorded (${firstLine(err.message)}).`); }
  if (rec.flaky.length) say(`check: failed before on these same files (flaky): ${rec.flaky.join('; ')}`);
  if (rec.failed.length) say(`check: failing: ${rec.failed.slice(0, 20).join('; ')}${rec.failed.length > 20 ? ` and ${rec.failed.length - 20} more` : ''}`);
  say(`check: ${rec.result}: ${short(head)}${w.base ? ` merged into ${w.branch} ${short(w.base)}` : ''}, ${rec.ran === null ? '' : `${rec.ran} tests, `}${rec.seconds}s${rec.why ? `: ${rec.why}` : ''}`);
  if (rec.result === 'fail' && w.tree) say(`check: to run it again: node ${__filename} run ${head} --in ${top}`);
  if (rec.failed.length) say(`check: if the cause is not this change (${w.branch} fails too, say), tell the Delivery Manager, who can let this head go: check.js allow ${head} --reason '<why>'`);
  // a pass on another Node than GitHub's: said last, where it is read
  if (rec.note) say(`check: ${rec.note}`);
  return EXIT[rec.result];
}

// The product's list of what it does is complete on the merged files (map.js capabilities --check), its own list or the
// project's; a product with neither keeps none. Only what the change adds fails: a fault main has too would hold every
// push, the one that mends it included. A list of the product's own that the change takes out is a fail
const LIST = 'the list of capabilities';

// which capabilities the push changes, for the builder to read before it: it decides nothing
function mapAnswer(w, { root, env, say }) {
  if (!w.base) return;
  const args = ['--diff', w.base, 'HEAD', '--repo', w.dir, '--project', root];
  for (const l of require('./lib/capabilities.js').gateLines(args, { cwd: root, env })) say(`check: ${l}`);
}

function listOf(w, at, { root, env }) {
  let out = '';
  const code = require('./map.js').main(['capabilities', '--check', '--json', '--at', at || 'HEAD', ...(!at && w.base ? ['--since', w.base] : []), '--repo', w.dir, '--project', root], { write: (s) => { out += s; }, cwd: root, env });
  let r = {};
  try { r = JSON.parse(out); } catch (err) { r = {}; }
  const none = code !== 0 && r.error === 'no-capabilities' && !r.broken;
  const wrong = code === 0 || none ? [] : [...(r.unclaimed || []).map((f) => `nobody claims ${f}`), ...(r.dead || []).map((d) => `${d.who}: ${d.pattern} matches nothing`), ...(r.problems || []), ...(r.code ? r.code.wrong : [])];
  return { ok: code === 0 || none, none, wrong, why: r.why || out.trim() };
}

// whether the commit carries a list of its own, a broken one included
function ownList(w, ref) {
  const r = require('./lib/capabilities.js').readRegister(require('./lib/codemap.js').buildMap(w.dir, ref));
  return !r.missing || Boolean(r.broken);
}

function listCheck(w, { root, env, say, rec }) {
  const fail = (why, lines = []) => {
    for (const l of lines.slice(0, 20)) say(`check: ${l}`);
    if (lines.length > 20) say(`check: and ${lines.length - 20} more`);
    rec.failed.push(LIST);
    throw new Stop('fail', why);
  };
  if (ownList(w, w.base) && !ownList(w, w.merged)) fail(`the change takes the product's own list of what it does out, which ${w.branch} has`);
  const head = listOf(w, null, { root, env });
  if (head.ok && !head.none) return;
  const main = listOf(w, w.base, { root, env });
  if (head.none) {
    if (!main.none) fail(`the change takes the list of what the product does out, which ${w.branch} has`);
    return;
  }
  const had = new Set(main.wrong);
  const added = head.wrong.filter((l) => !had.has(l));
  // a list that cannot be read has no lines to compare: it is main's fault only where main's cannot be read either
  if (!added.length && !main.ok && (head.wrong.length || !main.wrong.length)) {
    say(`check: ${w.branch} has the same fault in its list of what the product does${head.wrong.length ? ` (${head.wrong.length})` : ''}; this change adds none, so it is not held`);
    return;
  }
  fail(`the list of what the product does is not complete (map.js capabilities --check)${head.wrong.length ? '' : `: ${head.why}`}`, added);
}

function show({ say, folder, env }) {
  const Q = require('./lib/run-queue.js');
  let waiting = [];
  try { waiting = fs.readdirSync(Q.dirOf(env)).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(Q.dirOf(env), f), 'utf8'))).map((t) => ({ ...t, pid: holderOf(t) })).filter((t) => t.pid).sort((a, b) => a.at - b.at); } catch (err) { waiting = []; }
  say(waiting.length ? 'Whole test runs on this machine, one at a time:' : 'No whole test run is waiting or running on this machine.');
  waiting.forEach((t, i) => say(`  ${i ? `place ${i + 1}` : 'running'}: ${t.what} (process ${t.pid}, asked at ${new Date(t.at).toISOString()})`));
  for (const r of K.read(folder).slice(-10)) say(`${r.result} ${short(r.head)} at ${r.at}${r.by ? ` by ${r.by}` : ''}: ${r.ran === null ? 'tests not counted' : `${r.ran} tests`}, ${r.seconds}s${r.flaky.length ? `, flaky: ${r.flaky.join('; ')}` : ''}${r.failed.length ? `, failing: ${r.failed.slice(0, 5).join('; ')}` : ''}${r.why ? ` (${r.why})` : ''}${r.note ? ` (${r.note})` : ''}`);
  for (const a of K.allowedAll(folder)) say(`allowed without a pass: ${short(a.head)} by ${a.by} at ${a.at}: ${a.reason}`);
  return 0;
}

// deps (tests): who, spawn, queue, platform
function main(argv, { env = process.env, cwd = process.cwd(), who, spawn = spawnSync, out = console.log, err = console.error, queue = require('./lib/run-queue.js'), platform = process.platform } = {}) {
  const o = argsOf(argv);
  if (!o) { err(USAGE); return 2; }
  let me = who;
  if (!me) {
    try { me = require('./lib/gate-context.js').whoAmI({ cwd, env: { ...env, DELIVERY_NO_FRESH_ROOT: '1' }, project: o.project }); } catch (e) { err(`check: refused: ${firstLine(e.message)}`); return 2; }
  }
  if (o.cmd === 'allow' && me.roleId !== 'delivery-lead') { err('check: refused: only the Delivery Manager allows a head without a pass. Message the Delivery Manager with the head and why its tests cannot pass here.'); return 2; }
  const topOf = (dir) => { const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { env: RR.cleanEnv(env), encoding: 'utf8', timeout: 10e3 }); return r.status === 0 ? r.stdout.trim() : null; };
  // the checkout named, else for a list or a permission the role's own clone of the product, else the one this runs in
  const own = me.roleDir && path.join(me.roleDir, 'product');
  const here = o.in ? topOf(path.resolve(cwd, o.in)) : (o.cmd !== 'run' && own && topOf(own)) || topOf(cwd);
  if (!here) { err('check: refused: this is no checkout of the product. Run it in one, or name it: --in <checkout>'); return 2; }
  const folder = K.folderOf(env, require('../hooks/scripts/gate-push.js').repositoryOf(here));
  if (o.cmd === 'show') return show({ say: out, folder, env });
  if (o.cmd === 'allow') {
    const row = { head: o.commit, reason: o.reason.trim(), by: me.instance, at: new Date().toISOString() };
    K.allow(folder, row);
    out(`check: ${short(row.head)} may be pushed without a pass: ${row.reason}. It is on record (check.js show); its review and its merge need all they needed before.`);
    return 0;
  }
  return run(o, { env, spawn, say: out, root: me.root, team: me.team, by: me.instance || null, top: here, folder, queue, platform });
}

module.exports = { main };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
