// scripts/testing/ci.test.js — GitHub runs this plugin's tests through ci.js alone, so what a builder ran before the push
// is what GitHub runs after it.
require('./role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { stepsOf, nodeNote, AHEAD_DAYS, NODE_MAJOR } = require('./ci.js');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'delivery-tests.yml');

// the commands of a workflow's run: steps, block scalars included
function runLines(text) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (!/^[|>]/.test(m[2])) { out.push(m[2]); continue; }
    while (i + 1 < lines.length && (/^\s*$/.test(lines[i + 1]) || /^\s*/.exec(lines[i + 1])[0].length > m[1].length)) out.push(lines[++i].trim());
  }
  return out.filter(Boolean);
}

test('the workflow runs no test outside ci.js, and runs it now and as an installed copy', { skip: !fs.existsSync(WORKFLOW) && 'an installed copy has no workflow' }, () => {
  assert.deepEqual(runLines('a:\n  - run: |\n      x\n      y\n  - name: z\n    run: w\n'), ['x', 'y', 'w']);
  const lines = runLines(fs.readFileSync(WORKFLOW, 'utf8'));
  const own = `node ${path.relative(ROOT, path.join(__dirname, 'ci.js')).split(path.sep).join('/')} --clock now`;
  assert.equal(lines.filter((l) => l === own).length, 1, lines.join('\n'));
  const installed = own.replace('--clock now', '--installed');
  assert.equal(lines.filter((l) => l === installed).length, 1, lines.join('\n'));
  const nodes = fs.readFileSync(WORKFLOW, 'utf8').match(/node-version: .*/g);
  assert.deepEqual([...new Set(nodes)], [`node-version: '${NODE_MAJOR}'`], 'the Node ci.js names is the one GitHub runs');
  // a proof that needs a machine outside every seal, which the suite never has; no test of the plugin's own
  const yml = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(yml.slice(yml.indexOf('\n  check-proof:')), /timeout-minutes: 5\n    permissions:\n      contents: read\n/);
  const proof = own.replace('ci.js --clock now', 'check-proof.js');
  assert.equal(lines.filter((l) => l === proof).length, 1, lines.join('\n'));
  for (const l of lines.filter((x) => ![own, installed, proof].includes(x))) assert.match(l, /^(?:sudo apt-get update -q && sudo apt-get install -y -q bubblewrap|git fetch [^&|;]*)$/, 'a step that installs or fetches; tests go in ci.js');
});

test('check-proof.js, which the workflow runs on a clean machine, holds from inside a seal too, but for the isolation', () => {
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'check-proof.js')], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /check-proof: a pass is let through, a fail is refused/);
});

const NOW = new Date('2026-01-20T08:00:00Z');
const stepsFor = (argv, opts) => stepsOf(argv, { now: NOW, sealed: false, ...opts }).map((s) => s.args.map((a) => path.basename(a)).join(' '));

test('ci.js: with no option all that GitHub runs, one after the other; named files once, with the clock ahead', () => {
  const [seal, now, ahead, installed] = ['seal-check.js', 'run-tests.js', 'run-tests.js --clock 2026-03-06T12:00:00Z', 'run-tests.js --installed --clock 2026-03-06T12:00:00Z'];
  assert.equal(AHEAD_DAYS, 45);
  const list = `map.js capabilities --check --at HEAD --since HEAD^1 --repo ${path.basename(ROOT)}`;
  assert.deepEqual(stepsFor([]), [seal, list, now, installed]);
  assert.deepEqual(stepsFor([], { sealed: true }), [list, now, installed], 'a seal cannot be checked from inside one');
  assert.deepEqual(stepsFor(['--outside'], { sealed: true }), [seal], 'what check.js runs before it seals the rest');
  assert.deepEqual(stepsFor(['--clock', 'both']), [seal, list, now, ahead]);
  assert.deepEqual(stepsFor(['--clock', 'now'], { sealed: true }), [list, now]);
  assert.deepEqual(stepsFor(['./a.test.js']), [`${ahead} a.test.js`]);
  assert.deepEqual(stepsFor(['--installed']), [installed]);
  for (const bad of [['--installed', './a.test.js'], ['--outside', './a.test.js'], ['--clock', 'later'], ['--clock'], ['--test-name-pattern', 'x']]) assert.throws(() => stepsOf(bad, { now: NOW }), /usage/);
});

test('ci.js: the list step passes on the real list and fails on one that is not complete', { skip: !fs.existsSync(WORKFLOW) && 'an installed copy has no list of its own' }, () => {
  const { spawnSync } = require('child_process');
  const [step] = stepsOf(['--clock', 'now'], { now: NOW, sealed: true });
  const on = (repo) => spawnSync(process.execPath, [...step.args.slice(0, -1), repo], { encoding: 'utf8', timeout: 120000 });
  const real = on(step.args.at(-1));
  assert.equal(real.status, 0, real.stdout);
  const repo = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ci-list-'));
  const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  fs.mkdirSync(path.join(repo, '.delivery'));
  fs.writeFileSync(path.join(repo, '.delivery', 'features.json'), JSON.stringify({ capabilities: [{ id: 'pay', name: 'pays', anchors: ['pay.js'] }] }));
  fs.writeFileSync(path.join(repo, 'pay.js'), '');
  fs.writeFileSync(path.join(repo, 'stray.js'), '');
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x');
  const r = on(repo);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /stray\.js/);
});

test('ci.js --outside writes its process into the file it is given, which holds its turn while it runs', () => {
  const file = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'ci-')), 'runner');
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'ci.js'), '--outside', `--runner-file=${file}`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DELIVERY_SEAL_ACTIVE: process.env.DELIVERY_SEAL_ACTIVE || '1' } });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /seal-check: run it outside a sealed run/);
  const { pid, start } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([pid, typeof start], [r.pid, 'string']);
});

test('a builder\'s run leaves out no step of the workflow', { skip: !fs.existsSync(WORKFLOW) && 'an installed copy has no workflow' }, () => {
  const lines = runLines(fs.readFileSync(WORKFLOW, 'utf8')).map((l) => /^node \S*\/ci\.js(.*)$/.exec(l)).filter(Boolean);
  const github = lines.flatMap((m) => stepsFor(m[1].split(' ').filter(Boolean)));
  assert.ok(github.length > 2, github.join('\n'));
  assert.deepEqual([...new Set(github)].sort(), [...stepsFor([])].sort());
  // sealed, as check.js runs it, with what it runs before that
  assert.deepEqual([...stepsFor(['--outside']), ...stepsFor([], { sealed: true })], stepsFor([]));
});

test('ci.js: a run on another Node than GitHub\'s says so, one on the same says nothing', () => {
  assert.equal(nodeNote(`${NODE_MAJOR}.1.0`), '');
  assert.match(nodeNote('22.23.3'), /Node 22\.23\.3 and GitHub tests on Node \d+: a pass here can still fail there/);
});
