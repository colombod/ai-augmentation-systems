// scripts/push-hook.test.js — a role's push into a shared project folder with no remote, while the tools write their
// records there (dogfood run 2, finding 1). Real git throughout: what is under test is what git does with the hook.
require('./testing/role-env.js').clearRoleEnv();
require('./testing/own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { makeProject } = require('./testing/gate-fixture.js');
const G = require('./lib/gates.js');
const W = require('./lib/warnings.js');
const { ensurePushHook } = require('./lib/push-hook.js');
const { publish } = require('./lib/publish-records.js');

const run = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const git = (cwd, ...args) => { const r = run(cwd, ...args); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const quiet = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const identify = (dir) => { git(dir, 'config', 'user.name', 'T'); git(dir, 'config', 'user.email', 't@example.com'); git(dir, 'config', 'commit.gpgsign', 'false'); };
const EV = '.delivery/evidence/ex-1.ndjson';
const row = (root, result = 'pass') => G.appendEvidence(root, 'ex-1', { type: 'row', criterion: 1, result });
const rows = (root) => fs.readFileSync(path.join(root, EV), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// a shared folder with one tracked evidence row, the way bd leaves its hooks when asked, and one role's clone
function folder({ hooksPath = null, hook = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'push-hook-'));
  const root = path.join(base, 'example');
  fs.renameSync(makeProject(), root);
  git(root, 'init', '-q', '-b', 'main');
  identify(root);
  git(root, 'config', 'receive.denyCurrentBranch', 'updateInstead');
  row(root);
  for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(root, f), 'one\n');
  if (hooksPath) { fs.mkdirSync(path.join(root, hooksPath), { recursive: true }); fs.writeFileSync(path.join(root, hooksPath, 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 }); git(root, 'config', 'core.hooksPath', path.join(root, hooksPath)); }
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'start');
  if (hook) assert.equal(ensurePushHook(root, quiet), null);
  const clone = path.join(base, 'role');
  git(base, 'clone', '-q', root, clone);
  identify(clone);
  return { base, root, clone };
}
const push = (clone, file = 'plan.md', text = 'x\n') => {
  fs.appendFileSync(path.join(clone, file), text);
  git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'plan');
  return run(clone, 'push', 'origin', 'HEAD:main');
};

test('git by itself refuses the push while a record is modified there; with the hook it passes and the record is untouched', () => {
  const bare = folder({ hook: false });
  row(bare.root);
  assert.match(push(bare.clone).stderr, /unstaged changes/, 'what the hook is for');
  const { root, clone } = folder();
  row(root, 'fail');
  W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', instance: 'delivery-lead' });
  fs.writeFileSync(path.join(root, 'a.txt'), 'staged\n'); git(root, 'add', 'a.txt');
  fs.writeFileSync(path.join(root, 'b.txt'), 'modified\n');
  const before = git(root, 'status', '--porcelain');
  const p = push(clone);
  assert.equal(p.status, 0, p.stderr);
  assert.equal(git(root, 'status', '--porcelain'), before, 'nothing else staged, unstaged or gone');
  assert.equal(fs.readFileSync(path.join(root, 'plan.md'), 'utf8'), 'x\n');
  assert.deepEqual(rows(root).map((r) => r.result), ['pass', 'fail']);
  assert.equal(git(root, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'HEAD'));
});

test('a push that changes a file modified, staged or new there is refused in one line: which file, and what to do', () => {
  const cases = {
    modified: (root) => fs.writeFileSync(path.join(root, 'a.txt'), 'mine\n'),
    staged: (root) => { fs.writeFileSync(path.join(root, 'a.txt'), 'mine\n'); git(root, 'add', 'a.txt'); },
    new: (root) => fs.writeFileSync(path.join(root, 'new file.txt'), 'mine\n'),
  };
  for (const [name, change] of Object.entries(cases)) {
    const { root, clone } = folder();
    change(root);
    const file = name === 'new' ? 'new file.txt' : 'a.txt';
    const before = [git(root, 'rev-parse', 'HEAD'), git(root, 'status', '--porcelain')];
    const p = push(clone, file, 'theirs\n');
    assert.equal(p.status, 1, name);
    const said = p.stderr.split('\n').filter((l) => /refused by the shared project folder/.test(l));
    assert.equal(said.length, 1, p.stderr);
    assert.ok(said[0].includes(`: ${file} has changes there that nobody committed`), said[0]);
    assert.ok(said[0].includes(`git -C '${fs.realpathSync(root)}' add`), said[0]);
    assert.match(said[0], /: ask the team whose edit it is before anything else, then have it committed there \(git -C '.*' add -- '.*' && git -C .* commit .*\), then git pull --rebase/);
    assert.deepEqual([git(root, 'rev-parse', 'HEAD'), git(root, 'status', '--porcelain')], before, name);
    // the way it names works, up to the conflict that is really there
    git(root, 'add', '--', file); git(root, 'commit', '-qm', 'records', '--', file);
    assert.match(push(clone).stderr, /fetch first|non-fast-forward/, name);
  }
});

test('a file whose time changed and nothing else does not stand in the way', () => {
  const { root, clone } = folder();
  fs.utimesSync(path.join(root, 'a.txt'), new Date(1e12), new Date(1e12));
  const p = push(clone, 'a.txt', 'two\n');
  assert.equal(p.status, 0, p.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'one\ntwo\n');
});

test('a push that would take commits away from the folder is refused, forced or not; another git at work is said', () => {
  const { root, clone } = folder();
  fs.writeFileSync(path.join(root, 'a.txt'), 'two\n'); git(root, 'commit', '-qam', 'theirs');
  fs.writeFileSync(path.join(clone, 'plan.md'), 'x\n'); git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'plan');
  const p = run(clone, 'push', '--force', 'origin', 'HEAD:main');
  assert.equal(p.status, 1);
  assert.match(p.stderr, /it has commits yours does not: git pull --rebase/);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'two\n');
  git(clone, 'pull', '-q', '--rebase');
  const lock = path.join(root, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  assert.match(run(clone, 'push', 'origin', 'HEAD:main').stderr, /another git is at work there/);
  fs.rmSync(lock);
  assert.equal(run(clone, 'push', 'origin', 'HEAD:main').status, 0);
});

test('rows written all through many pushes are all there, and no push is refused for them', async () => {
  const { base, root, clone } = folder();
  fs.writeFileSync(path.join(root, 'b.txt'), 'staged\n'); git(root, 'add', 'b.txt');
  const stop = path.join(base, 'stop');
  const writer = spawn(process.execPath, ['-e', `const G=require(${JSON.stringify(path.join(__dirname, 'lib', 'gates.js'))}),W=require(${JSON.stringify(path.join(__dirname, 'lib', 'warnings.js'))}),fs=require('fs');let n=0;
while(!fs.existsSync(${JSON.stringify(stop)})){G.appendEvidence(${JSON.stringify(root)},'ex-1',{type:'row',criterion:1,result:n%2?'pass':'fail'});W.record(${JSON.stringify(root)},{kind:'probe',bead:'ex-'+n,detail:'d',instance:'dl'});n++}
process.stdout.write(String(n))`], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  writer.stdout.on('data', (d) => { out += d; });
  const ended = new Promise((r) => { writer.on('close', r); });
  try {
    while (rows(root).length < 2) await new Promise((r) => { setTimeout(r, 5); });
    for (let i = 0; i < 15; i++) { const p = push(clone, `plan-${i % 3}.md`); assert.equal(p.status, 0, `push ${i}: ${p.stderr}`); }
  } finally { fs.writeFileSync(stop, ''); await ended; }
  assert.equal(rows(root).length, 1 + Number(out), 'every row is on disk');
  assert.equal(G.readEvidenceChecked(root, 'ex-1').problem || null, null, 'and the chain holds');
  assert.equal(W.list(root).length, Number(out));
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'b.txt', 'only what was staged before');
});

test('a review record committed there during pushes loses nothing and blocks no later push', async () => {
  const { base, root, clone } = folder();
  const rec = '.delivery/reviews/1/dl.ndjson';
  const stop = path.join(base, 'stop');
  const writer = spawn(process.execPath, ['-e', `const P=require(${JSON.stringify(path.join(__dirname, 'lib', 'publish-records.js'))}),fs=require('fs'),path=require('path');const f=path.join(${JSON.stringify(root)},${JSON.stringify(rec)});fs.mkdirSync(path.dirname(f),{recursive:true});let n=0;
while(!fs.existsSync(${JSON.stringify(stop)})){fs.appendFileSync(f,n+'\\n');n++;P.publish(${JSON.stringify(root)},[f],'reviews: '+n);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,150)}
process.stdout.write(String(n))`], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  writer.stdout.on('data', (d) => { out += d; });
  const ended = new Promise((r) => { writer.on('close', r); });
  try {
    for (let i = 0; i < 12; i++) {
      fs.appendFileSync(path.join(clone, 'plan.md'), 'x\n'); git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'plan');
      for (let k = 0; k < 6; k++) { git(clone, 'pull', '-q', '--rebase'); if (run(clone, 'push', 'origin', 'HEAD:main').status === 0) break; }
    }
  } finally { fs.writeFileSync(stop, ''); await ended; }
  assert.equal(fs.readFileSync(path.join(root, rec), 'utf8').trim().split('\n').length, Number(out), 'every record is on disk');
  publish(root, [path.join(root, rec)], 'reviews: the rest');
  git(clone, 'pull', '-q', '--rebase');
  const p = push(clone);
  assert.equal(p.status, 0, p.stderr);
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '', 'nothing of a push is left half done');
});

test('a commit made there while the hook is at work, before or after it updates the files, stays whole', () => {
  for (const when of ['before', 'after']) {
    const { base, root, clone } = folder();
    fs.writeFileSync(path.join(clone, 'plan.md'), 'x\n'); git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'plan');
    git(root, 'fetch', '-q', clone, 'HEAD'); // the pushed commit is there before the hook runs
    row(root, 'fail');
    // the hook run by hand, with a git that commits the record at the chosen moment
    const real = quiet(root, '--exec-path');
    const bin = path.join(base, 'bin'); fs.mkdirSync(bin);
    const commit = `[ -e ${base}/once ] || { touch ${base}/once; ${real}/git commit -qm records -- ${EV}; }`;
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$1" = read-tree ] || exec ${real}/git "$@"\n${when === 'before' ? commit : ''}\n${real}/git "$@"; code=$?\n${when === 'after' ? commit : ''}\nexit $code\n`, { mode: 0o755 });
    const r = spawnSync('sh', [path.join(root, '.git', 'hooks', 'push-to-checkout'), git(clone, 'rev-parse', 'HEAD')], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    assert.equal(r.status, 1, `${when}: ${r.stderr}`);
    assert.match(r.stderr, /it has commits yours does not/);
    assert.deepEqual(rows(root).map((x) => x.result), ['pass', 'fail'], when);
    assert.equal(git(root, 'status', '--porcelain'), '', `${when}: nothing of the refused push is left`);
  }
});

test('the hook goes where git looks, is not listed as a change there, and is put back or brought up to date', () => {
  const { root, clone } = folder({ hooksPath: '.beads/hooks' });
  const file = path.join(root, '.beads', 'hooks', 'push-to-checkout');
  assert.ok(fs.statSync(file).mode & 0o100);
  assert.ok(!fs.existsSync(path.join(root, '.git', 'hooks', 'push-to-checkout')));
  assert.equal(git(root, 'status', '--porcelain'), '', 'the hooks folder is tracked');
  const exclude = () => fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8').split('\n').filter((l) => /push-to-checkout/.test(l));
  const ours = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, `${ours}\n# an older version\n`);
  assert.equal(ensurePushHook(root, quiet), null);
  assert.equal(fs.readFileSync(file, 'utf8'), ours);
  assert.deepEqual(exclude(), ['/.beads/hooks/push-to-checkout'], 'told once');
  row(root);
  assert.equal(push(clone).status, 0);
  // bd moves core.hooksPath after the fact: the next preparation follows it
  git(root, 'config', '--unset', 'core.hooksPath');
  assert.equal(ensurePushHook(root, quiet), null);
  assert.ok(fs.existsSync(path.join(root, '.git', 'hooks', 'push-to-checkout')));
});

test('a hook that is not the plugin\'s, and a hooks folder other projects share, are left alone and said', () => {
  const { root } = folder({ hook: false });
  const file = path.join(root, '.git', 'hooks', 'push-to-checkout');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.match(ensurePushHook(root, quiet), /push-to-checkout is not the plugin's and was left as it is/);
  assert.equal(fs.readFileSync(file, 'utf8'), '#!/bin/sh\nexit 0\n');
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-hooks-'));
  git(root, 'config', 'core.hooksPath', shared);
  assert.match(ensurePushHook(root, quiet), /outside the project, so no push-to-checkout hook was added/);
  assert.deepEqual(fs.readdirSync(shared), []);
  assert.equal(ensurePushHook(fs.mkdtempSync(path.join(os.tmpdir(), 'no-git-')), quiet), null);
});

test('a relative core.hooksPath is said with its fix, since git does not find the hook there', () => {
  const { root, clone } = folder({ hooksPath: '.beads/hooks' });
  git(root, 'config', 'core.hooksPath', '.beads/hooks');
  // the hook is in place, and git really does not run it
  assert.ok(fs.existsSync(path.join(root, '.beads', 'hooks', 'push-to-checkout')));
  row(root);
  const p = push(clone);
  assert.equal(p.status, 1);
  assert.doesNotMatch(p.stderr, /refused by the shared project folder/);
  const said = ensurePushHook(root, quiet);
  assert.match(said, /core\.hooksPath is \.beads\/hooks here, a relative path.*a push here is refused/);
  const fix = /config core\.hooksPath '([^']+)'/.exec(said)[1];
  git(root, 'config', 'core.hooksPath', fix);
  assert.equal(ensurePushHook(root, quiet), null);
  assert.equal(run(clone, 'push', 'origin', 'HEAD:main').status, 0);
});

test('evidence is not added to a file that lost the row the bead recorded; no file, or one ahead of the bead, is', () => {
  const root = makeProject();
  const add = (recorded) => G.appendEvidence(root, 'ex-1', { type: 'row', criterion: 1, result: 'pass' }, { recorded });
  const file = path.join(root, EV);
  const one = add(null).head;
  const two = add(one).head;
  assert.equal(add(one).seq, 3, 'the head of the second could not be recorded');
  const all = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, `${all.split('\n')[0]}\n`);
  assert.throws(() => add(two), /no longer holds row 2 as the bead recorded it \(it has 1\).*another host recorded them.*restore this one.*move the file aside/);
  fs.writeFileSync(file, all.replace(/"result":"pass"/g, '"result":"fail"'));
  assert.throws(() => add(two), /no longer holds row 2/);
  fs.writeFileSync(file, '');
  assert.throws(() => add(two), /it has 0/);
  fs.rmSync(file);
  assert.equal(add(two).seq, 1, 'this host never had the file');
});
