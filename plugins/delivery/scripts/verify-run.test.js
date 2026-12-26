// scripts/verify-run.test.js — the Reality Checker's runner for a command-line surface: the deployed sha
// in a scratch clone, one scripted command, the capture and the row written by the runner, never by hand.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const G = require('./lib/gates.js');
const { loadManifest } = require('./lib/manifest.js');
const { makeProject, storyBead, memBd, STORY, SURFACES } = require('./testing/gate-fixture.js');
const rc = require('./reality-check.js');
const evidence = require('./evidence.js');
const vr = require('./verify-run.js');
const { checkerSurfaces, validateSurface } = require('./lib/surface.js');

const ID = 'ex-vault-0n9-3';
const T = { plan: '2026-10-13T08:00:00Z', deploy: '2026-10-13T09:00:00Z', run: '2026-10-13T10:00:00Z' };
const CLI_SURFACES = { owner_record: 'dec-chief-of-staff-12', surfaces: [
  { id: 'S3', host: 'cloud', app: 'vault CLI', mode: 'terminal', install_artifact: 'the plugin at the deployed sha', scriptable: true, command_line: true, size_budgets: { tool_list_max: 20 } },
] };
const CLI_STORY = STORY.replace('surface: S1', 'surface: S3').replace(/where: S1; by: reality-check/g, 'where: S3; by: reality-check');

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// a product repository whose tool prints its version, with a second commit after the deployed one
function product({ makesPlugin = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-product-'));
  git(dir, 'init', '-q', '-b', 'main');
  if (makesPlugin) {
    fs.mkdirSync(path.join(dir, 'plugins', 'delivery', '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugins', 'delivery', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'delivery' }));
  }
  fs.writeFileSync(path.join(dir, 'tool.sh'), 'echo "tool v1 imported 212 cards"\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'v1');
  const deployed = git(dir, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'tool.sh'), 'echo "tool v2 imported 0 cards"\n');
  git(dir, 'commit', '-q', '-am', 'v2');
  return { dir, deployed };
}

function setup(of) {
  const prod = product(of);
  const root = makeProject({ story: CLI_STORY, surfaces: CLI_SURFACES });
  // the Reality Checker's folder, named for it (a stand-in session started there is that role's: rcSession below)
  const roleDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vr-role-')), 'reality-checker');
  fs.mkdirSync(path.join(roleDir, 'project'), { recursive: true });
  const bd = memBd([storyBead({ assignee: 't@pc/builder-1' })]);
  const team = { ...loadManifest(root).team, product_url: prod.dir };
  const whoFor = (instance) => ({ root, team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `t@pc/${instance}`, roleDir });
  const as = (mod, instance, argv, now) => mod.main(argv, { cwd: root, env: {}, bd, now, who: whoFor(instance) });
  const dm = (...argv) => as(rc, 'delivery-lead', argv, T.plan);
  // a match with regex characters in these tests is a pattern, so the refine says so (hjx.1.7)
  const refine = (n, command, match) => dm('refine', ID, '--criterion', String(n), '--step', '1', '--command', command, ...(match ? ['--match', match, ...(/[\\^$.*+?()[\]{}|]/.test(match) ? ['--regex'] : [])] : []));
  const deploy = () => as(evidence, 'delivery-lead', ['state', ID, 'deployed', '--sha', prod.deployed], T.deploy);
  const verify = (n, instance = 'reality-checker') => as(vr, instance, ['run', ID, '--criterion', String(n)], T.run);
  const rows = () => G.readEvidence(root, ID).filter((r) => r.type === 'row');
  return { prod, root, roleDir, bd, dm, refine, deploy, verify, rows };
}

// The operator.js step as refine stores it in any layout: through the project's launcher. In an installed
// plugin __dirname names one version (.../plugins/cache/<m>/delivery/<v>/), which refine refuses inside
// single quotes and rewrites to this form otherwise (8wz.6: these tests passed only from a checkout).
function opStep(s) {
  const L = require('./lib/launcher.js');
  assert.equal(L.ensureLauncher(s.root, path.join(__dirname, '..')), null);
  return L.launcherCommand(s.root, 'operator.js');
}

// planned and deployed: a command-line deploy needs a command on every step group first (7k3.1.1.1.6), so
// each criterion gets a placeholder the test refines to what it runs
function ready(of) {
  const s = setup(of);
  assert.equal(s.dm('plan', ID).code, 0);
  for (const n of [1, 2]) assert.equal(s.refine(n, 'true').code, 0);
  const d = s.deploy();
  assert.equal(d.code, 0, d.out);
  assert.equal(s.dm('plan', ID).code, 0);
  return s;
}

// 7k3.1.1.1.6: 17 checks at a6aecad were dispatched with scripts whose steps had no command, so the
// Reality Checker had nothing to run. On a command line, ready and deployed refuse such a script and name
// the criteria still without one.
test('7k3.1.1.1.6: on a command line, ready and deployed refuse a script whose step group has no command, naming the criterion', async () => {
  const s = setup();
  const readyNow = () => require('./ready.js').main([ID], { cwd: s.root, env: {}, bd: s.bd, now: T.plan, who: { root: s.root, team: loadManifest(s.root).team, instance: 'delivery-lead', roleId: 'delivery-lead', actor: 't@pc/delivery-lead' } });
  assert.equal(s.dm('plan', ID).code, 0);
  const pre = await readyNow();
  assert.equal(pre.code, 1, pre.out);
  assert.match(pre.out, /block R-33 reality-check-command: criteria 1, 2 are checked on S3, a command line, and their script steps carry no command/);
  const refused = s.deploy();
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /ex-vault-0n9-3 is not marked deployed: criteria 1, 2 are checked on S3, a command line, and their script steps carry no command.*reality-check\.js refine ex-vault-0n9-3 --criterion <n>/);
  assert.equal(s.bd.show(ID).metadata.deployed_sha, undefined, 'nothing recorded');
  assert.equal(s.bd.show(`${ID}-rc-${s.prod.deployed.slice(0, 7)}`), null, 'no check bead');
  // one refined: the other is still named, by both gates
  assert.equal(s.refine(1, 'sh tool.sh', 'imported').code, 0);
  assert.match((await readyNow()).out, /reality-check-command: criteria 2 are/);
  assert.match(s.deploy().out, /not marked deployed: criteria 2 are checked on S3/);
  // both refined: ready and deployed pass
  assert.equal(s.refine(2, 'sh tool.sh').code, 0);
  const post = await readyNow();
  assert.equal(post.code, 0, post.out);
  assert.doesNotMatch(post.out, /reality-check-command/);
  const ok = s.deploy();
  assert.equal(ok.code, 0, ok.out);
  assert.doesNotMatch(ok.out, /carry no command/);
});

// a bead that states its own criteria (no story file) is planned from them; on a command line its deploy
// is refused until the script is planned and each step carries a command, and no check bead is dispatched
test('7k3.1.1.1.6: a command-line bug with no story file is refused deployed unplanned and while its planned steps carry no command', () => {
  const s = setup();
  const FIX = 'ex-fix-9';
  s.bd.beads.set(FIX, storyBead({ id: FIX, title: 'The count is missing', labels: ['bug'], parent: ID, description: 'Done when: (1) the tool prints the card count; and (2) the tool prints the deck name.', metadata: { story_file: undefined, roadmap_ref: undefined, initiative: 'vault', surface: 'S3' } }));
  const lead = { root: s.root, team: loadManifest(s.root).team, instance: 'delivery-lead', roleId: 'delivery-lead', actor: 't@pc/delivery-lead' };
  const deploy = () => evidence.main(['state', FIX, 'deployed', '--sha', s.prod.deployed], { cwd: s.root, env: {}, bd: s.bd, now: T.deploy, who: lead });
  const noCheck = () => assert.deepEqual([...s.bd.beads.keys()].filter((k) => k.startsWith(`${FIX}-rc-`)), [], 'no check bead');
  // no script yet: refused, nothing recorded, nothing planned or dispatched
  const unplanned = deploy();
  assert.equal(unplanned.code, 1, unplanned.out);
  assert.match(unplanned.out, /ex-fix-9 is not marked deployed: criteria 1, 2 are checked on S3, a command line, and no reality-check script is planned.*reality-check\.js plan ex-fix-9/);
  assert.equal(s.bd.show(FIX).metadata.deployed_sha, undefined);
  assert.equal(fs.existsSync(path.join(s.root, rc.scriptRel(FIX))), false, 'no script written');
  noCheck();
  // planned before the deploy, steps without a command: refused naming both criteria
  assert.equal(s.dm('plan', FIX).code, 0);
  const bare = deploy();
  assert.equal(bare.code, 1, bare.out);
  assert.match(bare.out, /ex-fix-9 is not marked deployed: criteria 1, 2 are checked on S3, a command line, and their script steps carry no command/);
  assert.equal(s.bd.show(FIX).metadata.deployed_sha, undefined);
  noCheck();
  // refined: deployed, and the check bead is dispatched
  for (const n of [1, 2]) assert.equal(s.dm('refine', FIX, '--criterion', String(n), '--step', '1', '--command', 'sh tool.sh').code, 0);
  const ok = deploy();
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /ex-fix-9-rc-[0-9a-f]{7}: created for the Reality Checker/);
});

test('run: the deployed sha, not the newest commit, runs the command, and the runner writes a pass row', () => {
  const s = ready();
  assert.equal(s.refine(1, 'sh tool.sh', 'imported \\d+ cards').code, 0);
  const r = s.verify(1);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`at ${s.prod.deployed}: pass \\(exit 0\\)`));
  const rows = s.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'pass');
  assert.equal(rows[0].by, 'reality-checker');
  assert.equal(rows[0].via, 'reality-check');
  assert.ok(G.shaMatch(rows[0].sha, s.prod.deployed));
  const cap = fs.readFileSync(path.join(s.root, '.delivery', 'evidence', rows[0].capture.path), 'utf8');
  assert.match(cap, /^\$ sh tool\.sh/);
  assert.match(cap, /tool v1 imported 212 cards/);
  // the newest commit's output, not any "v2": the capture also carries a random temp path, which once
  // read delivery-tests-2zv2TU and failed the test on an unrelated pull request
  assert.doesNotMatch(cap, /tool v2 imported/);
  assert.ok(fs.existsSync(path.join(s.roleDir, 'verify', `${ID}-${s.prod.deployed.slice(0, 12)}`, 'tool.sh')));
});

test('run: a failing exit, a missing match and a timeout are recorded as fail rows by the runner', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh; exit 3');
  const bad = s.verify(1);
  assert.match(bad.out, /: fail \(exit 3\)/);
  assert.equal(s.rows()[0].result, 'fail');
  s.refine(2, 'sh tool.sh', 'imported 0 cards');
  const nomatch = s.verify(2);
  assert.match(nomatch.out, /: fail \(exit 0 but stdout does not show the match \((?:literal|regex)\)/);
  assert.equal(s.rows().filter((x) => x.criterion === 2)[0].result, 'fail');
});

// hjx.1.7 (A3 a3-reality-checker-26, -11, -12): a match written as text with regex characters was read as
// a pattern, its parentheses became a group, and a passing run was recorded as a fail and stopped the
// line. A literal match is found as written; a step stored before modes passes on its text or its
// pattern; the capture names the mode.
test('run: a literal match with parentheses passes on the line it names, and a step stored with no mode passes on its text or its pattern', () => {
  const s = ready();
  const line = 'RD-C1 HOLDS: refine runs nothing (a refined touch leaves no file), and warns on a trailing pipe';
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--command', `echo "${line}"`, '--match', line, '--literal').code, 0);
  const lit = s.verify(1);
  assert.match(lit.out, /: pass \(exit 0\)/, lit.out);
  const cap = fs.readdirSync(path.join(s.roleDir, 'project', '.delivery', 'evidence', 'artifacts', ID)).map((f) => fs.readFileSync(path.join(s.roleDir, 'project', '.delivery', 'evidence', 'artifacts', ID, f), 'utf8')).join('\n');
  assert.ok(cap.includes(`match (literal): ${line}`), 'the capture names the mode');
  // stored before modes (no match_mode): the same text passes, and so does a real pattern
  const file = path.join(s.root, rc.scriptRel(ID));
  const stored = (match, command) => {
    const sc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const st = sc.criteria.find((g) => g.criterion === 2).steps[0];
    Object.assign(st, { command, match });
    delete st.match_mode;
    fs.writeFileSync(file, `${JSON.stringify(sc, null, 2)}\n`);
  };
  stored('Kicked: 1 (a message)', 'echo "Kicked: 1 (a message)"');
  assert.match(s.verify(2).out, /: pass \(exit 0\)/);
  stored('\\nok \\d+ - a case\\n[\\s\\S]*# fail 0', 'printf "x\\nok 7 - a case\\n# fail 0\\n"');
  const pat = s.verify(2);
  assert.match(pat.out, /: pass \(exit 0\)/, pat.out);
  // a no-mode step still FAILS when neither its text nor its pattern appears: it is not a blanket pass
  // (rv-223: a mutant making the no-mode branch return true survived without this). The match has regex
  // characters, so this also proves it is not read as a never-matching pattern by accident. A fresh world,
  // since criterion 2 above is at its run cap.
  const f = ready();
  const ffile = path.join(f.root, rc.scriptRel(ID));
  const fsc = JSON.parse(fs.readFileSync(ffile, 'utf8'));
  const fst = fsc.criteria.find((g) => g.criterion === 1).steps[0];
  Object.assign(fst, { command: 'echo "Kicked: 0"', match: 'Kicked: 1 (a message)' });
  delete fst.match_mode;
  fs.writeFileSync(ffile, `${JSON.stringify(fsc, null, 2)}\n`);
  const miss = f.verify(1);
  assert.match(miss.out, /: fail \(exit 0 but stdout does not show the match \(stored before modes, text or pattern\): Kicked: 1 \(a message\)\)/, miss.out);
  assert.equal(f.rows().filter((x) => x.criterion === 1).slice(-1)[0].result, 'fail');
  // the other direction: text the output never shows still fails, whatever the mode
  const r = ready();
  r.dm('refine', ID, '--criterion', '1', '--step', '1', '--command', 'echo "Kicked: 0"', '--match', 'Kicked: 1 (a message)', '--literal');
  assert.match(r.verify(1).out, /: fail \(exit 0 but stdout does not show the match \(literal\): Kicked: 1 \(a message\)\)/);
});

// hjx.1.6.14.1 (A3 a3-reality-checker-19): an anchored match on one line of several was tested against the whole
// output and could never hold.
test('match: an anchored pattern holds on a line of its own, and on the whole text as before', () => {
  const MM = require('./lib/match-mode.js');
  const out = 'building\nc1 parts 1-2 pass\ndone\n';
  for (const mode of ['regex', undefined]) {
    assert.equal(MM.matches('^c1 parts 1-2 pass$', mode, out), true, String(mode));
    assert.equal(MM.matches('^c1 parts 1-2 pass$', mode, 'building\r\nc1 parts 1-2 pass\r\n'), true, 'CRLF');
    assert.equal(MM.matches('^building[\\s\\S]*done\\n$', mode, out), true, 'the whole text');
    assert.equal(MM.matches('^parts 1-2 pass$', mode, out), false, 'not a whole line');
    // blank lines and the end of the last line are not lines of output: "printed nothing" stays about all of it
    assert.equal(MM.matches('^$', mode, 'x\n\ny\n'), false);
    assert.equal(MM.matches('^\\s*$', mode, 'x\n  \ny\n'), false);
    // "nowhere is there a failure" is about all of it too: one clean line must not answer for the rest
    assert.equal(MM.matches('^(?![\\s\\S]*FAIL)', mode, 'ok\nFAIL one\n'), false);
    assert.equal(MM.matches('(?<!FAIL[\\s\\S]*)^done$', mode, 'FAIL one\ndone\n'), false);
    // a pattern that speaks of the whole output is not answered by one line that happens to be clean
    for (const all of ['^[^F]*$', '^(?=ok)[^F]*$', '^\\S*$', '^\\D+$', '^\\W*$', '^ok\\n?$']) assert.equal(MM.matches(all, mode, all.includes('\\W') ? '--\nFAIL 1\n' : 'ok\nFAIL 1\n'), false, all);
    assert.equal(MM.matches('^\\[\\^x\\]$', mode, 'a\n[^x]\n'), true, 'an escaped bracket is not a class');
    assert.equal(MM.matches('^\\[ok\\]$', mode, 'a\n[ok]\n'), true);
    // a $ with no ^ is the end of the output, as before: an earlier line ending in "ok" does not answer it
    for (const end of ['ok$', 'ok\\n?$']) {
      assert.equal(MM.matches(end, mode, 'ok\nFAIL\n'), false, end);
      assert.equal(MM.matches(end, mode, 'FAIL\nok'), true, end);
    }
    for (const all of ['^(?!.*FAIL)done$', '^(?<!x)done$', '^done\n?$']) assert.equal(MM.matches(all, mode, 'x\nFAIL\ndone\nmore\n'), false, JSON.stringify(all));
    assert.equal(MM.matches('^a\\(?!$', mode, 'z\na!\n'), true, 'an escaped bracket opens no lookaround');
    // ^0$ means "some line is 0"
    assert.equal(MM.matches('^0$', mode, '3\n0\n'), true);
  }
  assert.match(MM.anchorNote('ok$', 'regex'), /the whole output only/);
  assert.equal(MM.matches('^c1 pass$', 'literal', 'c1 pass\n'), false, 'literal text holds no anchors');
});

test('match: refine says that an anchored pattern holds per line, and a run passes on that line', () => {
  const s = ready();
  const r = s.dm('refine', ID, '--criterion', '1', '--step', '1', '--command', 'printf "building\\nc1 parts 1-2 pass\\ndone\\n"', '--match', '^c1 parts 1-2 pass$', '--regex');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /anchored: .*any one line of it by itself/);
  assert.match(s.verify(1).out, /: pass \(exit 0\)/);
  for (const [match, flag] of [['c1 parts 1-2 pass', '--literal'], ['price \\$5 [^x]', '--regex'], ['^literal', '--literal']]) {
    const q = ready().dm('refine', ID, '--criterion', '1', '--step', '1', '--command', 'sh tool.sh', '--match', match, flag);
    assert.equal(q.code, 0, q.out);
    assert.doesNotMatch(q.out, /anchored/, match);
  }
});

// 8l1.4.1.2: a command that checks nothing is not a fail of the product: no row, no andon, back to refine.
// `true run-tests.js` stands for a command that runs the sealed runner (rv-217 F2: only such a command, or
// node --test, is judged by its test count)
test('run: a test run that finds no test, or no test file, is refused with no row; the same output from a command that runs no tests is recorded', () => {
  const s = ready();
  s.refine(1, "true run-tests.js; echo '# tests 0'");
  const none = s.verify(1);
  assert.equal(none.code, 1);
  assert.match(none.out, /criterion 1 step 1 ran no test \(its test run reports none, or found no test file\): the command checks nothing, so nothing is recorded and no andon is raised\. Message the Delivery Manager to refine it/);
  // F1: node's "Could not find" a test file is no test too
  s.refine(2, "true run-tests.js; echo 'Could not find /x/a.test.js'");
  assert.match(s.verify(2).out, /criterion 2 step 1 ran no test/);
  assert.deepEqual(s.rows(), [], 'nothing recorded');
  // the other direction: a command that runs no tests may print what it likes, and its run is recorded
  s.refine(1, "echo '# tests 0'");
  const plain = s.verify(1);
  assert.match(plain.out, /: pass \(exit 0\)/);
  assert.equal(s.rows().length, 1);
});

test('run: a step whose test files are not under the plugin root is refused before it runs, with no row', () => {
  const s = ready();
  const saved = s.dm('refine', ID, '--criterion', '1', '--step', '1', '--command', 'DELIVERY_TEST_FILES=checkout/x.test.js true run-tests.js', '--unchecked', 'test of the runner refusal');
  assert.equal(saved.code, 0, saved.out);
  const r = s.verify(1);
  assert.equal(r.code, 1);
  assert.match(r.out, /criterion 1 step 1 cannot check anything: checkout\/x\.test\.js is relative and no cd before it names where it runs/);
  assert.match(r.out, /Nothing is recorded\./);
  assert.deepEqual(s.rows(), []);
});

test('run: a dry-run step is not run and gives neither a pass nor a fail; the story gets one note that it needs a real run', () => {
  const s = ready();
  const notes = [];
  s.bd.update = ((was) => (id, o) => { if (o.appendNotes) { notes.push([id, o.appendNotes]); s.bd.beads.get(id).notes = notes.map((x) => x[1]).join('\n'); return; } was(id, o); })(s.bd.update);
  const saved = s.refine(1, 'sh tool.sh --dry-run cards.json');
  assert.equal(saved.code, 0, saved.out);
  assert.match(saved.out, /warning: criterion 1 step 1: it is a dry run \(--dry-run\)/);
  for (let i = 0; i < 2; i++) {
    const r = s.verify(1);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /criterion 1 step 1 was not run and needs a real run: it is a dry run \(--dry-run\)/);
    assert.match(r.out, /Message the Delivery Manager to give the step a command that really does the work/);
  }
  assert.deepEqual(s.rows(), []);
  assert.equal(notes.length, 1, 'said once on the bead, however often it is tried');
  assert.match(notes[0][1], /criterion 1 at [0-9a-f]{12}: not run, needs a real run/);
  assert.equal(fs.existsSync(path.join(s.roleDir, 'verify')), false, 'nothing was checked out');
  // the same command for real is recorded
  assert.equal(s.refine(1, 'sh tool.sh cards.json').code, 0);
  assert.match(s.verify(1).out, /: pass \(exit 0\)/);
});

test('run: a step the Delivery Manager declared a dry run is refused until it is declared one no more', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh');
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--dry-run').code, 0);
  assert.match(s.verify(1).out, /declared a dry run/);
  assert.deepEqual(s.rows(), []);
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--no-dry-run', 'it does the work after all').code, 0);
  assert.equal(s.verify(1).code, 0);
  assert.equal(s.rows().length, 1);
});

test('run-record: a pass typed for a dry-run step is refused', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh --dry-run');
  const file = path.join(s.roleDir, 'project', '.delivery', 'evidence', 'artifacts', ID, 'c.txt');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'would import 212 cards');
  const r = rc.main(['run-record', ID, '--criterion', '1', '--result', 'pass', '--artifact', file, '--observed-version', s.prod.deployed], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who: { root: s.root, team: loadManifest(s.root).team, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir } });
  assert.equal(r.code, 1);
  assert.match(r.out, /is a dry run \(--dry-run\), so it is no pass/);
  assert.deepEqual(s.rows(), []);
});

test('dryRun: the flags that make a step a dry run, and what is none', () => {
  const { dryRun } = require('./lib/check-command.js');
  const of = (command, text) => dryRun({ command }, text);
  for (const c of ['node bin/x.js --dry-run a.json', 'cd app && x --dry_run', 'x --dryrun | grep ok', "bash -c 'x --dry-run'", 'x --dry-run=client', 'npm publish -- --dry-run', 'DRY_RUN=1 ./deploy.sh', 'make -n all', 'rsync -avn a b', 'git push -n origin main', 'bash -n deploy.sh', 'apt-get -s install x']) assert.ok(of(c), c);
  for (const c of ['node bin/x.js a.json', 'x --dry-run=false', 'x --no-dry-run', 'x --help | grep -- --dry-run', "grep 'dry-run' README.md", 'head -n 5 a', 'sed -n 1p a', 'git log -n 1', 'DRY_RUN=0 ./deploy.sh', 'x --dry-run a && x a', '']) assert.equal(of(c), null, c);
  assert.equal(of('x --dry-run', 'A dry run lists the cards it would import and writes none'), null, 'the criterion is about the dry run itself');
});

test('dryRun: a flag\'s own value is no dry run, nor a syntax check before the real run, nor a step declared to be none', () => {
  const { dryRun } = require('./lib/check-command.js');
  const of = (command, more) => dryRun({ command, ...more });
  for (const c of ['make -Cfrontend test', 'make -fmain.mk all', 'make -j4 -C dotnet test', 'bash -n x.sh && bash x.sh', 'bash -n ./x.sh && ./x.sh', 'npm test -- --grep --dry-run', 'npm test -- -g --dry-run', 'rsync -aessh-n a b', "grep 'bash -n ' f"]) assert.equal(of(c), null, c);
  for (const c of ['make -kn all', 'make -k --dry-run', 'make -nC app all', 'bash -n x.sh && bash y.sh', 'bash -en x.sh', "bash -c 'sh -n x.sh'", 'npm install -g --dry-run']) assert.ok(of(c), c);
  assert.equal(of('bash -n x.sh', { dry_run: false, dry_run_why: 'a syntax check', dry_run_by: 'delivery-lead' }), null, 'declared the check itself');
  for (const more of [{}, { dry_run_why: ' ', dry_run_by: 'delivery-lead' }, { dry_run_why: 'x' }]) assert.equal(of('bash -n x.sh', { dry_run: false, ...more }), 'bash -n', 'no reason or no name overrides nothing');
  assert.equal(of('bash x.sh', { dry_run: true }), 'declared a dry run');
});

test('run: a dry run counts only when declared the check itself with the reason, which the capture, the row and every reading of it carry', () => {
  const s = ready();
  const over = (...argv) => s.dm('refine', ID, '--criterion', '1', '--step', '1', ...argv);
  const check = () => evidence.main(['check', ID], { cwd: s.root, env: {}, bd: s.bd, who: { root: s.root, team: loadManifest(s.root).team, instance: 'delivery-lead', roleId: 'delivery-lead' } }).out;
  const warned = s.refine(1, 'sh -n tool.sh && echo ok').out;
  assert.match(warned, /dry run \(sh -n\).*Give the step a command that really does the work\. \(Only where the criterion is itself a syntax check/);
  assert.match(s.verify(1).out, /give the step a command that really does the work[\s\S]*Only a criterion that is itself a syntax check/);
  // no reason, no override; another role, none either
  for (const why of ['', '  ', '--step']) { const r = over('--no-dry-run', why); assert.equal(r.code, 1, JSON.stringify(why)); assert.match(r.out, /needs the reason/); }
  assert.throws(() => over('--no-dry-run'), /--no-dry-run needs a value/);
  const by = rc.main(['refine', ID, '--criterion', '1', '--step', '1', '--no-dry-run', 'x y'], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who: { root: s.root, team: loadManifest(s.root).team, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir } });
  assert.match(by.out, /this is the Delivery Manager's to do/);
  assert.match(s.verify(1).out, /was not run and needs a real run/);
  // declared: the flag it overrides is printed
  const r = over('--no-dry-run', 'the criterion is\n that the script parses');
  assert.equal(r.code, 0, r.out);
  const SAID = /a dry run \(sh -n\), counted because delivery-lead declared it the check itself at 2026-10-13T08:00:00Z: the criterion is that the script parses/;
  assert.match(r.out, SAID);
  const v = s.verify(1);
  assert.match(v.out, /: pass \(exit 0\)/);
  assert.match(v.out, SAID);
  const [row] = s.rows();
  assert.deepEqual(row.dry_run_overrides, [{ step: 1, flag: 'sh -n', why: 'the criterion is that the script parses', by: 'delivery-lead', at: T.plan }]);
  assert.match(fs.readFileSync(path.join(s.root, '.delivery', 'evidence', row.capture.path), 'utf8'), new RegExp(`^dry run: ${SAID.source}$`, 'm'));
  assert.match(check(), new RegExp(`criterion 1: pass ${row.id}, step 1: ${SAID.source}`));
  // another reason, or none any more: the pass no longer counts
  assert.equal(over('--no-dry-run', 'another reason').code, 0);
  assert.match(check(), /criterion 1: .*rests on a dry run declared the check itself, and the step or that declaration changed since/);
  assert.equal(over('--no-dry-run', 'the criterion is that the script parses').code, 0);
  assert.match(check(), new RegExp(`criterion 1: pass ${row.id}`));
  assert.match(s.refine(1, 'sh tool.sh --dry-run').out, /warning: .*dry run \(--dry-run\)/, 'a new command is looked at afresh');
  assert.match(check(), /criterion 1: .*changed since/);
});

test('refine: an override with nothing to override is not stored, a script file holding one without its reason overrides nothing, and --from needs the reason too', () => {
  const s = ready();
  const read = () => rc.readScript(s.root, ID).criteria[0];
  const plain = rc.stepHash(read());
  const none = s.dm('refine', ID, '--criterion', '1', '--step', '1', '--no-dry-run', 'not needed');
  assert.match(none.out, /it is no dry run, so --no-dry-run has nothing to override/);
  assert.equal(read().steps[0].dry_run, undefined);
  assert.equal(rc.stepHash(read()), plain);
  s.refine(1, 'sh tool.sh --dry-run');
  const file = path.join(s.root, rc.scriptRel(ID));
  const script = JSON.parse(fs.readFileSync(file, 'utf8'));
  script.criteria[0].steps[0].dry_run = false;
  fs.writeFileSync(file, JSON.stringify(script));
  assert.match(s.verify(1).out, /was not run and needs a real run/);
  assert.deepEqual(s.rows(), []);
  const from = (entry) => { fs.writeFileSync(path.join(s.root, 'c.json'), JSON.stringify({ 1: { command: 'sh -n tool.sh && echo ok', match: 'ok', ...entry } })); return s.dm('refine', ID, '--from', 'c.json'); };
  assert.match(from({ dry_run: false }).out, /dry_run false needs, in dry_run_why, the reason/);
  assert.match(from({ dry_run_why: 'x' }).out, /dry_run_why goes with "dry_run": false/);
  assert.match(from({ dry_run: false, dry_run_why: 'it must parse' }).out, /criterion 1 step 1: a dry run \(sh -n\), counted because delivery-lead declared it the check itself at .*: it must parse/);
  const g = read();
  const h = rc.stepHash(g);
  g.steps[0].dry_run_why = 'other';
  assert.notEqual(rc.stepHash(g), h);
  assert.match(s.verify(1).out, /: pass \(exit 0\)/);
  assert.equal(s.rows()[0].dry_run_overrides[0].why, 'it must parse');
});

test('run: only the Reality Checker runs it; the builder and the Delivery Manager are refused and no row is written', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh');
  for (const who of ['builder-1', 'delivery-lead']) {
    const r = s.verify(1, who);
    assert.equal(r.code, 1, who);
    assert.match(r.out, /this session is/);
  }
  assert.equal(s.rows().length, 0);
});

test('run: refused with the fix named when the step has no command, the script is for another deploy, or the sha is short', () => {
  const s = ready();
  // the deploy gate refuses a step group with no command; one emptied by hand afterwards is refused here
  const file = path.join(s.root, rc.scriptRel(ID));
  const script = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete script.criteria[0].steps[0].command;
  fs.writeFileSync(file, JSON.stringify(script));
  assert.match(s.verify(1).out, /no step with a command: the Delivery Manager adds it \(reality-check\.js refine/);
  assert.match(s.verify(7).out, /criterion 7 is not in the script/);
  const short = setup();
  short.dm('plan', ID);
  short.as = null;
  short.bd.beads.get(ID).metadata.deployed_sha = 'd478aa11';
  assert.match(short.verify(1).out, /no full deployed sha/);
  assert.equal(s.rows().length, 0);
});

test('run: the run cap of run-record still applies (a third run on the same deploy is refused)', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh');
  assert.equal(s.verify(1).code, 0);
  assert.equal(s.verify(1).code, 0);
  assert.match(s.verify(1).out, /already has 2 run\(s\)/);
});

// verify-run.main with an injected spawn, as the Reality Checker
function verifyWith(s, spawn) {
  const who = { root: s.root, team: { ...loadManifest(s.root).team, product_url: s.prod.dir }, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir };
  return vr.main(['run', ID, '--criterion', '1'], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who, spawn });
}

test('run: a timed-out command is a fail row naming the minutes', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh');
  const r = verifyWith(s, (cmd, args, opts) => (cmd === '/bin/sh' ? { status: null, error: { code: 'ETIMEDOUT' }, stdout: '', stderr: '' } : spawnSync(cmd, args, opts)));
  assert.match(r.out, /: fail \(stopped after \d+ minutes\)/);
  assert.equal(s.rows()[0].result, 'fail');
});

test('run: an over-cap run executes nothing and writes no capture', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh');
  assert.equal(s.verify(1).code, 0);
  assert.equal(s.verify(1).code, 0);
  const dir = path.join(s.roleDir, 'project', '.delivery', 'evidence', 'artifacts', ID);
  const before = fs.readdirSync(dir).length;
  let ran = 0;
  const r = verifyWith(s, (...a) => { ran++; return spawnSync(...a); });
  assert.equal(r.code, 1);
  assert.match(r.out, /already has 2 run\(s\)/);
  assert.equal(ran, 0);
  assert.equal(fs.readdirSync(dir).length, before);
});

test('run: a criterion with two command steps is refused, none silently ignored', () => {
  const s = ready();
  s.refine(1, 'sh tool.sh');
  const f = path.join(s.root, rc.scriptRel(ID));
  const script = JSON.parse(fs.readFileSync(f, 'utf8'));
  const g = script.criteria.find((x) => x.criterion === 1);
  g.steps.push({ ...g.steps[0], n: 2, command: 'echo second' });
  fs.writeFileSync(f, JSON.stringify(script));
  const r = s.verify(1);
  assert.equal(r.code, 1);
  assert.match(r.out, /2 steps with a command/);
  assert.equal(s.rows().length, 0);
});

test('run: a capture over the size cap says so, and keeps the start and the end, where a test run prints its totals', () => {
  const s = ready();
  s.refine(1, 'echo first-line; head -c 400000 /dev/zero | tr "\\0" x; echo; echo "# pass 2527"');
  const r = s.verify(1);
  assert.equal(r.code, 0, r.out);
  const cap = fs.readFileSync(path.join(s.root, '.delivery', 'evidence', s.rows()[0].capture.path), 'utf8');
  assert.match(cap, /--- stdout ---\nfirst-line\n/);
  assert.match(cap, /\n# pass 2527\n+--- stderr ---/);
  assert.match(cap, /x\n\[truncated: \d+ characters not kept here\]\nx/);
  assert.ok(cap.length < 300000);
});

test('plan: a command-line surface covers every criterion even when the probes say by: test', () => {
  const story = CLI_STORY.replace(/by: reality-check/g, 'by: test');
  const root = makeProject({ story, surfaces: CLI_SURFACES });
  const store = memBd([storyBead({ assignee: 't@pc/builder-1' })]);
  const who = { root, team: loadManifest(root).team, instance: 'delivery-lead', roleId: 'delivery-lead', actor: 't@pc/delivery-lead' };
  const r = rc.main(['plan', ID], { cwd: root, env: {}, bd: store, now: T.plan, who });
  assert.equal(r.code, 0, r.out);
  assert.ok(rc.readScript(root, ID).criteria.length >= 2);
  // a scriptable surface that is not a command line still leaves by: test probes to the tests
  const plain = makeProject({ story: story.replace('surface: S3', 'surface: S2').replace(/where: S3/g, 'where: S2') });
  const r2 = rc.main(['plan', ID], { cwd: plain, env: {}, bd: store, now: T.plan, who: { ...who, root: plain, team: loadManifest(plain).team } });
  assert.equal(r2.code, 1);
  assert.match(r2.out, /its probes run as tests/);
});

test('surface: command_line must be a boolean; checkerSurfaces lists command-line and unscriptable surfaces', () => {
  const bad = validateSurface({ surfaces: [{ ...CLI_SURFACES.surfaces[0], command_line: 'yes' }] });
  assert.match(bad.problems.join(), /"command_line" must be true or false/);
  const root = makeProject({ story: CLI_STORY, surfaces: CLI_SURFACES });
  assert.deepEqual(checkerSurfaces(root), ['vault/S3']);
  assert.deepEqual(checkerSurfaces(makeProject({ surfaces: { ...SURFACES } })), ['vault/S1']);
});

test('start.js: a command-line surface puts the Reality Checker in the minimal preset', () => {
  const { presetRoles, unscriptableSurfaces } = require('./start.js');
  const root = makeProject({ story: CLI_STORY, surfaces: CLI_SURFACES });
  assert.deepEqual(unscriptableSurfaces(root), ['vault/S3']);
  assert.ok(presetRoles('minimal', { unscriptable: unscriptableSurfaces(root) }).includes('reality-checker'));
  const plain = makeProject({ story: CLI_STORY, surfaces: { ...CLI_SURFACES, surfaces: [{ ...CLI_SURFACES.surfaces[0], command_line: undefined }] } });
  assert.deepEqual(unscriptableSurfaces(plain), []);
});

test('team-status: warns when a command-line surface has stories and the team has no Reality Checker, and not once it has one', () => {
  const { teamStatus } = require('./team-status.js');
  const root = makeProject({ story: CLI_STORY, surfaces: CLI_SURFACES });
  const warned = (r) => teamStatus(r, { now: '2026-10-12T12:00:00Z', staleHours: 2 }).warnings.filter((w) => /can never be verified/.test(w));
  assert.equal(warned(root).length, 1);
  assert.match(warned(root)[0], /vault\/S3 can only be verified by a Reality Checker/);
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles.push({ id: 'reality-checker', brief: 'delivery/reality-checker', host: team.roles[0].host, model: 'sonnet' });
  fs.writeFileSync(file, JSON.stringify(team));
  assert.equal(warned(root).length, 0);
});

test('verify-run.js run takes no typed result, the Reality Checker\'s included', () => {
  const typed = vr.main(['run', ID, '--criterion', '1', '--result', 'pass'], { cwd: os.tmpdir(), env: {}, who: { root: '/x', roleId: 'reality-checker' } });
  assert.equal(typed.code, 2);
  assert.match(typed.out, /unknown option --result/);
});

// A writer such as operator.js sync reads its role from the session above it (lib/session-identity.js): in
// production the runner runs inside the Reality Checker's session, so its steps do too (rcSession stands in for
// that session). The runner drops the role for a step by default (DELIVERY_ROLE_DROPPED=1); a step marked
// --as-role runs as the Reality Checker.
// spawn for vr.main: the step's shell runs as a command of the Reality Checker's session, the rest as it is
function rcSession(s) {
  const RO = require('./lib/roster.js');
  const ro = RO.readRoster(s.root);
  ro.instances['reality-checker'] = { ...(ro.instances['reality-checker'] || {}), role_dir: s.roleDir };
  RO.writeRoster(s.root, ro);
  const FP = require('./testing/fake-procs.js');
  return (file, args, o) => (file === '/bin/sh' ? FP.spawnInSession(s.roleDir, file, args, { ...o, cmdCwd: o.cwd }) : require('child_process').spawnSync(file, args, o));
}
test('run: operator.js sync in the role directory is refused not_allowed without --as-role, and passes with it', () => {
  const s = ready();
  const tj = path.join(s.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(tj, 'utf8'));
  if (!team.roles.some((r) => r.id === 'reality-checker')) team.roles.push({ id: 'reality-checker', brief: 'delivery/reality-checker', host: 'pc', model: 'sonnet' });
  fs.writeFileSync(tj, JSON.stringify(team, null, 2));
  fs.writeFileSync(path.join(s.roleDir, '.delivery-role.json'), JSON.stringify({ instance: 'reality-checker', role: 'reality-checker', host: 'pc', project_root: s.root, actor: 't@pc/reality-checker' }));
  fs.writeFileSync(path.join(s.roleDir, '.delivery-session'), 'sess-rc');
  const tr = path.join(s.roleDir, 't.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p1', uuid: 'u1', timestamp: '2099-10-13T10:00:01.000Z', sessionId: 'sess-rc', message: { role: 'user', content: 'ship it' } })}\n`);
  fs.writeFileSync(path.join(s.roleDir, '.delivery-transcript'), tr);
  const env = { ...process.env, DELIVERY_ROLE: 'reality-checker', DELIVERY_ROLE_DIR: s.roleDir, BEADS_ACTOR: 't@pc/reality-checker' };
  delete env.DELIVERY_PROJECT_ROOT;
  const who = { root: s.root, team: { ...loadManifest(s.root).team, product_url: s.prod.dir }, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir };
  const spawn = rcSession(s);
  const verify = () => vr.main(['run', ID, '--criterion', '1'], { cwd: s.root, env, bd: s.bd, now: T.run, who, spawn });
  const command = `cd '${s.roleDir}' && ${opStep(s)} sync --format-check`;
  assert.equal(s.refine(1, command).code, 0);
  const without = verify();
  assert.equal(without.code, 0, without.out);
  assert.match(without.out, /: fail \(exit 1\)/);
  assert.match(without.out, /--step 1 --as-role/);
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--as-role').code, 0);
  assert.equal(rc.readScript(s.root, ID).criteria.find((g) => g.criterion === 1).steps[0].as_role, true);
  const withRole = verify();
  assert.equal(withRole.code, 0, withRole.out);
  assert.match(withRole.out, /: pass \(exit 0\)/);
  const rows = s.rows();
  assert.deepEqual(rows.map((r) => r.result), ['fail', 'pass']);
  const cap = fs.readFileSync(path.join(s.root, '.delivery', 'evidence', rows[1].capture.path), 'utf8');
  assert.match(cap, /as role: reality-checker/);
  assert.match(cap, /added 1 \(ok\)/);
  // a re-plan keeps the refined step, its mark included
  assert.equal(s.dm('plan', ID).code, 0);
  assert.equal(rc.readScript(s.root, ID).criteria.find((g) => g.criterion === 1).steps[0].as_role, true);
  // --no-as-role takes it back
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--no-as-role').code, 0);
  assert.equal(rc.readScript(s.root, ID).criteria.find((g) => g.criterion === 1).steps[0].as_role, undefined);
});

// The checker's identity in a step is outside its lane hook, so only operator.js sync may run with it:
// a writer of rows, reviews or beads there would write the done gate in the checker's name.
test('refine: --as-role is refused for any command but operator.js sync, and the runner refuses a hand-edited one', () => {
  const s = ready();
  const step = () => rc.readScript(s.root, ID).criteria.find((g) => g.criterion === 1).steps[0];
  const abs = `'${path.join(__dirname, 'operator.js')}'`;
  for (const ok of [`node ${abs} sync`, `cd '/r d/rc' && node ${abs} sync --format-check`, `'${process.execPath}' ${abs} sync --all --json`]) {
    assert.equal(rc.asRoleProblem(ok), null, ok);
  }
  // what refine stores: the launcher form (an absolute path inside an installed plugin names its version)
  const op = opStep(s).replace(/^node /, '');
  for (const bad of [
    `node /p/reality-check.js run-record ${ID} --criterion 1 --result pass`,
    `node /p/evidence.js add ${ID} --criterion 1 --result pass`,
    'bd update x --append-notes y', 'node /p/review.js record 1 --result pass',
    `node ${op} record --cite x --quote y --statement z`,
    `node ${op} sync; node /p/evidence.js add x`, `node ${op} sync && bd close x`, `node ${op} sync | sh`,
    `node ${op} sync $(bd close x)`, `node ${op} sync \`bd close x\``, `FOO=1 node ${op} sync`, `node -r /x.js ${op} sync`,
    `node ${op} sync > /p/rows.ndjson`, `node "${op}$X" sync`, `node ${op}'' sync`, 'sh tool.sh', '',
  ]) {
    assert.ok(rc.asRoleProblem(bad), `not refused: ${bad}`);
    assert.equal(s.refine(1, bad).code, 0);
    const r = s.dm('refine', ID, '--criterion', '1', '--step', '1', '--as-role');
    assert.equal(r.code, 1, bad);
    assert.match(r.out, /--as-role is only for the form/);
    assert.equal(step().as_role, undefined, bad);
  }
  // a command changed under an existing mark is refused too
  assert.equal(s.refine(1, `node ${op} sync`).code, 0);
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--as-role').code, 0);
  assert.equal(s.refine(1, 'node /p/evidence.js add x').code, 1);
  assert.equal(step().command, `node ${op} sync`);
  // a script edited by hand: the runner refuses before any checkout or spawn, and writes no row
  const file = path.join(s.root, rc.scriptRel(ID));
  const script = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(script.criteria.find((g) => g.criterion === 1).steps[0], { command: 'node /p/evidence.js add x', as_role: true });
  fs.writeFileSync(file, JSON.stringify(script));
  const r = s.verify(1);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--as-role is only for the form/);
  assert.equal(s.rows().length, 0);
  assert.ok(!fs.existsSync(path.join(s.roleDir, 'verify')));
});

// The allowlist compares real paths, the exact program and the checker's own role directory, never a
// basename: each refused form below once passed a basename check, and two of them ran as the checker.
test('as-role: only the real operator.js, run by node, from the checker\'s role directory; each bypass is refused', () => {
  const OP = path.join(__dirname, 'operator.js');
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-asrole-'));
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-asrole-other-'));
  // a file named operator.js that is not this plugin's, and a link that resolves to the real one
  const evil = path.join(elsewhere, 'operator.js');
  fs.writeFileSync(evil, 'process.exit(0)\n');
  const link = path.join(elsewhere, 'linked.js');
  fs.symlinkSync(OP, link);
  const ctx = { roleDir };
  for (const ok of [
    `node '${OP}' sync`, `node '${link}' sync --json`, `'${process.execPath}' '${OP}' sync --format-check`,
    `cd '${roleDir}' && node '${OP}' sync --all`,
  ]) assert.equal(rc.asRoleProblem(ok, ctx), null, ok);
  for (const [bad, why] of [
    [`node '${evil}' sync`, /is not this plugin's operator\.js/],
    [`node ../../../evil/operator.js sync`, /absolute path/],
    [`cd '${elsewhere}' && node ./operator.js sync`, /role directory|absolute path/],
    [`cd '${elsewhere}' && node '${OP}' sync`, /not the Reality Checker's role directory/],
    [`cd /nonexistent-dir && node '${OP}' sync`, /not the Reality Checker's role directory/],
    [`cd rel && node '${OP}' sync`, /cd target must be an absolute path/],
    [`cd '${roleDir}' && ./node '${OP}' sync`, /program must be node/],
    [`/usr/local/bin/not-node '${OP}' sync`, /program must be node/],
    [`node ~/operator.js sync`, /absolute path/],
    [`cd\n/evil/payload.sh && node '${OP}' sync`, /control character/],
    [`node '${OP}' sync\nbd close x`, /control character/],
    [`node '${OP}' sync\rbd close x`, /control character/],
    [`node\t'${OP}' sync`, /control character/],
    [`node '${OP}' sync`, /plain command/],
    [`node '${OP}' record --cite x`, /only subcommand allowed is sync/],
    [`node '${OP}' sync --project /x`, /sync takes only/],
  ]) {
    const p = rc.asRoleProblem(bad, ctx);
    assert.ok(p, `not refused: ${JSON.stringify(bad)}`);
    assert.match(p, why, JSON.stringify(bad));
  }
  // refine does not know the checker's directory: an absolute cd target passes there, and the runner refuses it
  assert.equal(rc.asRoleProblem(`cd '${elsewhere}' && node '${OP}' sync`), null);
  assert.ok(rc.asRoleProblem(`cd '${elsewhere}' && node '${OP}' sync`, { roleDir: null }));
  const s = ready();
  assert.equal(s.refine(1, `cd '${elsewhere}' && ${opStep(s)} sync`).code, 0);
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--as-role').code, 0);
  const r = s.verify(1);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not the Reality Checker's role directory/);
  assert.equal(s.rows().length, 0);
  assert.ok(!fs.existsSync(path.join(s.roleDir, 'verify')));
  // and the same step with a cd into the checker's own role directory gets past the check to the run
  assert.equal(s.refine(1, `cd '${s.roleDir}' && ${opStep(s)} sync --format-check`).code, 0);
  assert.doesNotMatch(s.verify(1).out, /--as-role is only for the form/);
});

// operator.js names its refusal two ways (the code not_allowed, and the words "no valid role marker");
// either one, alone, makes the runner name the --as-role fix, and other failures do not.
test('run: the hint names --as-role on either wording of the role refusal, and not on another failure', () => {
  const OP = path.join(__dirname, 'operator.js');
  const hinted = (stderr) => {
    const s = ready();
    assert.equal(s.refine(1, `${opStep(s)} sync`).code, 0);
    const r = verifyWith(s, (cmd, args, opts) => (cmd === '/bin/sh' ? { status: 1, stdout: '', stderr } : spawnSync(cmd, args, opts)));
    assert.match(r.out, /: fail \(exit 1\)/);
    return /--step 1 --as-role/.test(r.out);
  };
  assert.equal(hinted('operator.js: no valid role marker for this session\n'), true);
  assert.equal(hinted('operator.js: not_allowed\n'), true);
  assert.equal(hinted('operator.js: disk full\n'), false);
});

// delivery-plugin-planning-8wz.1: a step names operator.js through the project's launcher, so it survives
// plugin installs; only this project's unedited launcher, running this very plugin's operator.js sync.
test('as-role: the project launcher form is accepted only when it runs this plugin\'s operator.js sync', () => {
  const L = require('./lib/launcher.js');
  const PLUGIN = path.join(__dirname, '..');
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-launch-cfg-'));
  const cache = path.join(cfg, 'plugins', 'cache', 'm', 'delivery');
  fs.mkdirSync(cache, { recursive: true });
  const list = (installPath) => fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'delivery@m': [{ installPath, version: '9.9.9', scope: 'user' }] } }));
  // a cache install that is this plugin (a link to it), and one that is another plugin with its own operator.js
  const same = path.join(cache, '9.9.9');
  fs.symlinkSync(PLUGIN, same);
  const other = path.join(cache, '9.9.8');
  fs.mkdirSync(path.join(other, 'scripts'), { recursive: true });
  for (const f of ['watchdog.js', 'operator.js']) fs.writeFileSync(path.join(other, 'scripts', f), '');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-launch-proj-'));
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-launch-role-'));
  const lp = L.launcherPath(proj);
  const opts = { roleDir, projectRoot: proj, pluginRoot: same, configDir: cfg };
  list(same);
  assert.equal(L.ensureLauncher(proj, same, cfg), null);
  for (const ok of [`node '${lp}' operator.js sync`, `cd '${roleDir}' && node '${lp}' operator.js sync --format-check --json`, `'${process.execPath}' ${lp} operator.js sync --all`]) {
    assert.equal(rc.asRoleProblem(ok, opts), null, ok);
  }
  for (const [bad, why, o] of [
    [`node '${lp}' evidence.js add x --criterion 1 --result pass`, /may run only operator\.js/],
    [`node '${lp}' operator.js record --cite x`, /only subcommand allowed is sync/],
    [`node '${lp}' operator.js sync --project /x`, /sync takes only/],
    [`node '${lp}' operator.js`, /only subcommand allowed is sync/],
    [`node '${lp}' operator.js sync`, /is not this plugin's operator\.js/, { ...opts, projectRoot: undefined }],
    [`node '${L.launcherPath(roleDir)}' operator.js sync`, /is not this plugin's operator\.js/],
  ]) {
    const p = rc.asRoleProblem(bad, o || opts);
    assert.ok(p, `not refused: ${bad}`);
    assert.match(p, why, bad);
  }
  // the launcher resolves to another plugin: refused, and accepted again once it resolves to this one
  list(other);
  assert.match(rc.asRoleProblem(`node '${lp}' operator.js sync`, opts) || '', /runs the plugin at .*9\.9\.8, not this plugin's operator\.js/);
  list(same);
  assert.equal(rc.asRoleProblem(`node '${lp}' operator.js sync`, opts), null);
  // an edited launcher is never trusted
  fs.appendFileSync(lp, '// edited\n');
  assert.match(rc.asRoleProblem(`node '${lp}' operator.js sync`, opts) || '', /not the launcher the plugin writes/);
});

test('run: a step naming operator.js sync through the project launcher is refined --as-role and runs as the checker', () => {
  const L = require('./lib/launcher.js');
  const s = ready();
  const tj = path.join(s.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(tj, 'utf8'));
  if (!team.roles.some((r) => r.id === 'reality-checker')) team.roles.push({ id: 'reality-checker', brief: 'delivery/reality-checker', host: 'pc', model: 'sonnet' });
  fs.writeFileSync(tj, JSON.stringify(team, null, 2));
  fs.writeFileSync(path.join(s.roleDir, '.delivery-role.json'), JSON.stringify({ instance: 'reality-checker', role: 'reality-checker', host: 'pc', project_root: s.root, actor: 't@pc/reality-checker' }));
  fs.writeFileSync(path.join(s.roleDir, '.delivery-session'), 'sess-rc');
  const tr = path.join(s.roleDir, 't.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p1', uuid: 'u1', timestamp: '2099-10-13T10:00:01.000Z', sessionId: 'sess-rc', message: { role: 'user', content: 'ship it' } })}\n`);
  fs.writeFileSync(path.join(s.roleDir, '.delivery-transcript'), tr);
  assert.equal(L.ensureLauncher(s.root, path.join(__dirname, '..')), null);
  const command = `cd '${s.roleDir}' && ${L.launcherCommand(s.root, 'operator.js')} sync --format-check`;
  assert.equal(s.refine(1, command).code, 0);
  assert.equal(s.dm('refine', ID, '--criterion', '1', '--step', '1', '--as-role').code, 0);
  const env = { ...process.env, DELIVERY_ROLE: 'reality-checker', DELIVERY_ROLE_DIR: s.roleDir, BEADS_ACTOR: 't@pc/reality-checker' };
  delete env.DELIVERY_PROJECT_ROOT;
  const who = { root: s.root, team: { ...loadManifest(s.root).team, product_url: s.prod.dir }, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir };
  const spawn = rcSession(s);
  const r = vr.main(['run', ID, '--criterion', '1'], { cwd: s.root, env, bd: s.bd, now: T.run, who, spawn });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /: pass \(exit 0\)/);
  // the same step through a launcher edited after the refine: the runner refuses it before running anything
  fs.appendFileSync(L.launcherPath(s.root), '// edited\n');
  const edited = vr.main(['run', ID, '--criterion', '1'], { cwd: s.root, env, bd: s.bd, now: T.run, who, spawn });
  assert.equal(edited.code, 1, edited.out);
  assert.match(edited.out, /not the launcher the plugin writes/);
});

// 8wz.4: a check written at one plugin version runs unchanged after the next install. A command that names
// .../plugins/cache/<m>/delivery/<version>/ is made version-free when it is stored, or refused; the runner
// names the plugin it runs from in DELIVERY_PLUGIN_ROOT, and refuses a stored versioned path with the fix.
const VCACHE = (v) => `/srv/u/.claude/plugins/cache/m/delivery/${v}`;

test('8wz.4 refine: a versioned plugin path is stored version-free: the launcher for a script, DELIVERY_PLUGIN_ROOT for any other path', () => {
  const L = require('./lib/launcher.js');
  const s = setup();
  s.dm('plan', ID);
  const step = (n) => JSON.parse(fs.readFileSync(path.join(s.root, rc.scriptRel(ID)), 'utf8')).criteria.find((g) => g.criterion === n).steps[0];
  const lp = L.launcherPath(s.root);
  for (const [command, stored] of [
    [`cd /tmp && node ${VCACHE('0.43.13')}/scripts/operator.js pending --json`, `cd /tmp && node ${lp} operator.js pending --json`],
    ['node ~/.claude/plugins/cache/m/delivery/0.43.20/scripts/start.js --check 2>&1', `node ${lp} start.js --check 2>&1`],
    [`DELIVERY_SEAL_ACTIVE=1 node ${VCACHE('0.43.20')}/scripts/testing/run-tests.js; echo exit=$?`, 'DELIVERY_SEAL_ACTIVE=1 node ${DELIVERY_PLUGIN_ROOT}/scripts/testing/run-tests.js; echo exit=$?'],
    [`test -f "${VCACHE('0.43.20')}/scripts/operator.js" && echo found`, 'test -f "${DELIVERY_PLUGIN_ROOT}/scripts/operator.js" && echo found'],
    ['echo plain', 'echo plain'],
  ]) {
    const r = s.refine(1, command, '.');
    assert.equal(r.code, 0, r.out);
    assert.equal(step(1).command, stored, command);
    assert.doesNotMatch(step(1).command, L.VERSIONED);
  }
  // refine --from rewrites the same way
  const f = path.join(s.root, 'cmds.json');
  fs.writeFileSync(f, JSON.stringify({ 2: { command: `node ${VCACHE('0.43.3')}/scripts/team-status.js --json`, match: '.', match_mode: 'regex' } }));
  assert.equal(s.dm('refine', ID, '--from', f).code, 0);
  assert.equal(step(2).command, `node ${lp} team-status.js --json`);
  // a path the shell cannot fill in (inside node -e '...', or built in code) is refused, and nothing is written
  const before = fs.readFileSync(path.join(s.root, rc.scriptRel(ID)), 'utf8');
  for (const bad of [
    `node -e 'require("${VCACHE('0.43.24')}/scripts/lib/goal.js")'`,
    'node -e "require(p.join(o.homedir(),\\".claude/plugins/cache/m/delivery/0.43.17/scripts\\"))"',
  ]) {
    const r = s.refine(1, bad, '.');
    assert.equal(r.code, 1, bad);
    assert.match(r.out, /names one installed version of the plugin.*process\.env\.DELIVERY_PLUGIN_ROOT/s);
    fs.writeFileSync(f, JSON.stringify({ 1: { command: bad, match: '.', match_mode: 'regex' } }));
    const rf = s.dm('refine', ID, '--from', f);
    assert.equal(rf.code, 1, bad);
    assert.match(rf.out, /criterion 1: the command names one installed version/);
  }
  assert.equal(fs.readFileSync(path.join(s.root, rc.scriptRel(ID)), 'utf8'), before);
});

test('8wz.4 run: the step sees DELIVERY_PLUGIN_ROOT; a versioned command left in a script is refused with the version-free one, and plan warns of it', () => {
  const s = ready();
  assert.equal(s.refine(1, 'test -f "${DELIVERY_PLUGIN_ROOT}/scripts/verify-run.js" && echo "root=$DELIVERY_PLUGIN_ROOT"', 'root=').code, 0);
  const r = s.verify(1);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /: pass \(exit 0\)/);
  const dir = path.join(s.root, rc.artifactsRel(ID));
  const cap = fs.readdirSync(dir, { recursive: true }).filter((x) => fs.statSync(path.join(dir, x)).isFile()).map((x) => fs.readFileSync(path.join(dir, x), 'utf8')).join('');
  assert.ok(cap.includes(`root=${path.join(__dirname, '..')}`), cap);
  // a script edited by hand back to a versioned path: refused before any checkout, with the fix
  const file = path.join(s.root, rc.scriptRel(ID));
  const sc = JSON.parse(fs.readFileSync(file, 'utf8'));
  sc.criteria.find((g) => g.criterion === 2).steps[0].command = `node ${VCACHE('0.43.20')}/scripts/testing/sweep.js --dry-run`;
  fs.writeFileSync(file, JSON.stringify(sc));
  let spawned = 0;
  const who = { root: s.root, team: { ...loadManifest(s.root).team, product_url: s.prod.dir }, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir };
  const v = vr.main(['run', ID, '--criterion', '2'], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who, spawn: (...a) => { spawned++; return spawnSync(...a); } });
  assert.equal(v.code, 1, v.out);
  assert.equal(spawned, 0);
  assert.ok(v.out.includes('refine it to: node ${DELIVERY_PLUGIN_ROOT}/scripts/testing/sweep.js --dry-run'), v.out);
  const p = s.dm('plan', ID);
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /warning: criterion 2 step 1 names one installed version of the plugin/);
});

test('8wz.4: a step refined at one installed version runs unchanged after the next install deletes it', () => {
  const L = require('./lib/launcher.js');
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-8wz4-cfg-'));
  const install = (v) => {
    const dir = path.join(cfg, 'plugins', 'cache', 'm', 'delivery', v);
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'watchdog.js'), '');
    fs.writeFileSync(path.join(dir, 'scripts', 'probe.js'), `console.log('probe ${v}')\n`);
    fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'delivery@m': [{ installPath: dir, version: v, scope: 'user' }] } }));
    return dir;
  };
  const s = setup();
  s.dm('plan', ID);
  const old = install('9.9.8');
  assert.equal(L.ensureLauncher(s.root, old, cfg), null);
  assert.equal(s.refine(1, `node ${old}/scripts/probe.js`, 'probe').code, 0);
  const stored = JSON.parse(fs.readFileSync(path.join(s.root, rc.scriptRel(ID)), 'utf8')).criteria[0].steps[0].command;
  assert.equal(stored, `node ${L.launcherPath(s.root)} probe.js`);
  const runIt = () => spawnSync('/bin/sh', ['-c', stored], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: cfg } });
  assert.equal(runIt().stdout.trim(), 'probe 9.9.8');
  // the next install: a new version directory, the old one deleted, the launcher left as it was
  install('9.9.9');
  fs.rmSync(old, { recursive: true, force: true });
  const r = runIt();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'probe 9.9.9');
});

// Claude Code's record of the folder the runner runs from: its version and the commit it was installed from
function installedAt(commit, version = '0.0.7') {
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-plugin-'));
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-config-'));
  fs.mkdirSync(path.join(pluginRoot, '.claude-plugin'));
  fs.writeFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'delivery', version }));
  fs.mkdirSync(path.join(config, 'plugins'));
  const record = (entries) => fs.writeFileSync(path.join(config, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'delivery@ai-augmentation-systems': entries.map(([at, sha]) => ({ scope: 'local', projectPath: at, installPath: at, version, gitCommitSha: sha })) } }));
  if (commit) record([[pluginRoot, commit]]);
  return { pluginRoot, config, record, env: { CLAUDE_CONFIG_DIR: config } };
}
const checkText = (s) => evidence.main(['check', ID], { bd: s.bd, env: {}, who: { root: s.root, team: loadManifest(s.root).team, roleId: 'delivery-lead', instance: 'delivery-lead' } }).out;
const CHECKER_HOST = 'buildbox';
const withChecker = (root) => { const t = loadManifest(root).team; return { ...t, roles: [...t.roles, { id: 'reality-checker', brief: 'delivery/reality-checker', host: CHECKER_HOST, model: 'sonnet' }] }; };
const runWith = (s, copy, n) => vr.main(['run', ID, '--criterion', String(n)], { cwd: s.root, env: copy.env, pluginRoot: copy.pluginRoot, bd: s.bd, now: T.run,
  who: { root: s.root, team: { ...withChecker(s.root), product_url: s.prod.dir }, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir } });
const declare = (s, n, command, as) => assert.equal(s.dm('refine', ID, '--criterion', String(n), '--step', '1', '--command', command, '--planned-as', as).code, 0);

test('where it ran: another installed version records nothing', () => {
  const s = ready();
  const other = 'f'.repeat(40);
  for (const as of ['installed', 'both']) {
    declare(s, 1, 'sh tool.sh', as);
    const r = runWith(s, installedAt(other), 1);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`at commit ${other}, not the deployed ${s.prod.deployed}`));
    assert.match(r.out, /record the deploy again[\s\S]*every criterion is then checked again/);
    assert.deepEqual(s.rows(), []);
  }
  // the deployed one is recorded, and an update installed beside it while it runs changes nothing
  const copy = installedAt(s.prod.deployed);
  copy.record([[path.join(copy.config, 'newer'), other], [copy.pluginRoot, s.prod.deployed]]);
  declare(s, 1, 'printf "%s" "$DELIVERY_PLUGIN_ROOT"', 'installed');
  assert.equal(runWith(s, copy, 1).code, 0);
  const [row] = s.rows();
  assert.equal(row.ran, `installed 0.0.7, commit ${s.prod.deployed}`);
  assert.equal(row.machine, CHECKER_HOST);
  assert.equal(row.planned_as, 'installed');
  assert.match(checkText(s), new RegExp(`criterion 1: pass \\S+ \\[ran on this machine \\(${CHECKER_HOST}\\); what ran: installed 0\\.0\\.7, commit ${s.prod.deployed}; planned as installed\\]`));
  // a step about the checkout runs whatever the runner's own copy is
  declare(s, 2, 'sh tool.sh', 'checkout');
  assert.equal(runWith(s, installedAt(other), 2).code, 0);
  assert.equal(s.rows()[1].ran, `checkout of ${s.prod.deployed}`);
});

test('where it ran: unknown is said, old rows still count', () => {
  const s = ready();
  // planned with no declaration, and with a commit nothing records
  assert.equal(s.refine(1, 'sh tool.sh').code, 0);
  assert.equal(runWith(s, installedAt(null), 1).code, 0);
  assert.equal(s.rows()[0].ran, 'not known');
  assert.equal(s.rows()[0].planned_as, 'not known');
  assert.equal(s.rows()[0].machine, CHECKER_HOST);
  declare(s, 2, 'sh tool.sh', 'both');
  assert.equal(runWith(s, installedAt(null), 2).code, 0);
  assert.equal(s.rows()[1].ran, `checkout of ${s.prod.deployed}; installed 0.0.7, commit not known`);
  // a new command is declared again
  assert.equal(s.refine(2, 'true').code, 0);
  assert.equal(rc.readScript(s.root, ID).criteria[1].steps[0].planned_as, undefined);
  const bad = s.dm('refine', ID, '--criterion', '2', '--step', '1', '--planned-as', 'clean');
  assert.equal(bad.code, 1);
  // a row from before these were recorded counts as it did
  const before = checkText(s);
  assert.match(before, /criterion 1: pass/);
  const old = G.readEvidence(s.root, ID).map((r) => { const { machine, ran, planned_as, ...rest } = r; return rest; });
  const where = require('./evidence.js').whereText;
  assert.equal(where(old.find((r) => r.type === 'row')), 'where it ran: not recorded');
  const d = G.doneCheck({ story: G.parseStory(CLI_STORY), bead: s.bd.show(ID), rows: old, surface: CLI_SURFACES.surfaces[0] });
  assert.equal(d.ok, true, JSON.stringify(d.criteria));
});

test('where it ran: of another product the installed one is not known, and nothing is refused', () => {
  const s = ready({ makesPlugin: false });
  declare(s, 1, 'sh tool.sh', 'installed');
  const r = runWith(s, installedAt('f'.repeat(40)), 1);
  assert.equal(r.code, 0, r.out);
  assert.equal(s.rows()[0].ran, 'installed not known, commit not known');
});

test('where it ran: a refused older copy is never offered as the deploy', () => {
  const s = ready();
  declare(s, 1, 'sh tool.sh', 'installed');
  const r = runWith(s, installedAt('f'.repeat(40)), 1);
  assert.match(r.out, /update the plugin and restart the Reality Checker/);
  assert.match(r.out, /Never record the deploy at an older commit/);
  assert.doesNotMatch(r.out, /--sha/);
});

test('where it ran: a failed result says it too, and neither is said', () => {
  const s = ready();
  declare(s, 1, 'false', 'neither');
  runWith(s, installedAt(null), 1);
  assert.equal(s.rows()[0].ran, 'neither the checkout nor the installed plugin');
  assert.match(checkText(s), new RegExp(`criterion 1: \\S+ is a fail[^\\n]*\\[ran on this machine \\(${CHECKER_HOST}\\); what ran: neither the checkout nor the installed plugin; planned as neither\\]`));
});

test('where it ran: a row by hand with no host in team.json says why no machine is named', () => {
  const s = ready();
  const team = withChecker(s.root);
  delete team.roles[team.roles.length - 1].host;
  const capture = path.join(s.roleDir, 'project', '.delivery', 'evidence', 'artifacts', ID, 'hand.txt');
  fs.mkdirSync(path.dirname(capture), { recursive: true });
  fs.writeFileSync(capture, 'typed by hand\n');
  const r = rc.main(['run-record', ID, '--criterion', '1', '--result', 'pass', '--artifact', capture, '--observed-version', s.prod.deployed], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who: { root: s.root, team, instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir } });
  assert.equal(r.code, 0, r.out);
  const [row] = s.rows();
  assert.equal(row.recorded_on, undefined);
  assert.equal(require('./evidence.js').whereText(row), 'no machine declared: recorded by hand, and team.json names no host for reality-checker; what ran: not known; planned as not known');
});

test('where it ran: a result typed by hand keeps what was declared, and a file of commands declares it too', () => {
  const s = ready();
  const file = path.join(s.roleDir, 'from.json');
  fs.writeFileSync(file, JSON.stringify({ 1: { command: 'sh tool.sh', match: 'tool', planned_as: 'both' } }));
  assert.equal(s.dm('refine', ID, '--from', file).code, 0);
  assert.equal(rc.readScript(s.root, ID).criteria[0].steps[0].planned_as, 'both');
  const capture = path.join(s.roleDir, 'project', '.delivery', 'evidence', 'artifacts', ID, 'hand.txt');
  fs.mkdirSync(path.dirname(capture), { recursive: true });
  fs.writeFileSync(capture, 'typed by hand\n');
  const r = rc.main(['run-record', ID, '--criterion', '1', '--result', 'pass', '--artifact', capture, '--observed-version', s.prod.deployed], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who: { root: s.root, team: withChecker(s.root), instance: 'reality-checker', roleId: 'reality-checker', actor: 't@pc/reality-checker', roleDir: s.roleDir } });
  assert.equal(r.code, 0, r.out);
  const [row] = s.rows();
  assert.deepEqual([row.machine, row.ran, row.planned_as], ['not known', 'not known', 'both']);
  // the machine it was recorded on, which is not said to be where the step ran (459t.80)
  assert.equal(row.recorded_on, CHECKER_HOST);
  const { whereText } = require('./evidence.js');
  assert.equal(whereText(row), `recorded by hand on this machine (${CHECKER_HOST}); what ran: not known; planned as both`);
  assert.match(checkText(s), new RegExp(`\\[recorded by hand on this machine \\(${CHECKER_HOST}\\); what ran: not known`));
  // the Delivery Manager's own add is by hand too
  const team = withChecker(s.root);
  team.roles = team.roles.map((x) => (x.id === 'delivery-lead' ? { ...x, host: 'deskbox' } : x));
  require('./evidence.js').main(['add', ID, '--criterion', '2', '--result', 'fail', '--surface', row.surface, '--sha', s.prod.deployed], { cwd: s.root, env: {}, bd: s.bd, now: T.run, who: { root: s.root, team, instance: 'delivery-lead', roleId: 'delivery-lead', actor: 't@pc/delivery-lead' } });
  assert.equal(s.rows()[1].recorded_on, 'deskbox');
  // the same file again with another command and no declaration: declared afresh
  fs.writeFileSync(file, JSON.stringify({ 1: { command: 'true', match: 'tool' } }));
  assert.equal(s.dm('refine', ID, '--from', file).code, 0);
  assert.equal(rc.readScript(s.root, ID).criteria[0].steps[0].planned_as, undefined);
});
