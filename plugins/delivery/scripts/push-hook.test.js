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
const { inTurn, NAME: TURN } = require('./lib/index-turn.js');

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

// The folder's hook run by real pushes with something done at a chosen moment of the next one: `git` is shell that stands
// in for git while the hook runs, `after` runs when it has ended and git has not moved the branch yet. `tool` commits a
// record; `tries` shortens how long the hook waits, where only its giving up matters.
function at(root, { git: standIn = '', after = '', tries = 30 }) {
  const hook = path.join(root, '.git', 'hooks', 'push-to-checkout');
  fs.writeFileSync(`${hook}.real`, fs.readFileSync(hook, 'utf8').replace('tries=30', `tries=${tries}`), { mode: 0o755 });
  fs.writeFileSync(hook, `#!/bin/sh
mv "$0.real" "$0.now"; cp "$0.now" "$0.next"; mv "$0.next" "$0"
tool() { echo '{}' >> '${root}/${EV}'; (unset GIT_DIR GIT_WORK_TREE; cd '${root}' && command git commit -qm records -- ${EV}); }
${standIn}
${after ? `( . "$0.now" ); code=$?; ${after}; exit $code` : '. "$0.now"'}
`, { mode: 0o755 });
}
const AFTER_READ_TREE = (then) => `git() { command git "$@" || return; if [ "$1" = read-tree ] && [ ! -e "$0.once" ]; then : > "$0.once"; ${then}
fi; }`;
// a push of a new, a changed and a removed file, and a name git would quote
function change(clone, text) {
  for (const f of ['plan.md', 'a.txt', 'd\u00e9 1.txt']) fs.appendFileSync(path.join(clone, f), text);
  fs.rmSync(path.join(clone, 'c.txt'), { force: true });
  git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'plan');
  return run(clone, 'push', 'origin', 'HEAD:main');
}
const state = (root) => run(root, 'status', '--porcelain').stdout + run(root, 'diff', 'HEAD').stdout;
const status = (root) => run(root, 'status', '--porcelain').stdout;
// a folder in which a push of change() was refused after its files were written, and what it brought
function refused(how = { after: 'tool' }) {
  const f = folder();
  at(f.root, how);
  assert.equal(change(f.clone, 'x\n').status, 1);
  f.sent = git(f.clone, 'rev-parse', 'HEAD');
  git(f.clone, 'pull', '-q', '--rebase');
  return f;
}
const record = (root) => path.join(root, '.git', 'delivery-push');

test('a push refused after it wrote its files leaves nothing: they are taken out at once, or by the next push', () => {
  const lock = '"$GIT_WORK_TREE/.git/index.lock"';
  const windows = {
    'HEAD moves after the last check': { after: 'tool', left: true },
    'the commit still holds the index for a moment': { git: AFTER_READ_TREE(`tool; : > ${lock}; (sleep 0.5; rm ${lock}) >/dev/null 2>&1 &`) },
    'the commit holds the index longer than the hook waits': { git: AFTER_READ_TREE(`tool; : > ${lock}`), after: `rm ${lock}`, left: true, tries: 2 },
    'the hook is killed': { git: AFTER_READ_TREE('kill -9 $$'), left: true },
  };
  const wrong = [];
  for (const [name, w] of Object.entries(windows)) {
    const { root, clone } = refused(w);
    fs.writeFileSync(path.join(root, 'b.txt'), 'mine\n');
    if (w.left) assert.notEqual(status(root), ' M b.txt\n', `${name}: the window was hit`);
    else if (status(root) !== ' M b.txt\n') wrong.push(`${name}: left ${status(root)}`);
    const q = change(clone, 'more\n');
    if (q.status !== 0 || status(root) !== ' M b.txt\n') { wrong.push(`${name}: next push ${q.stderr.trim()} left ${status(root)}`); continue; }
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'one\nx\nmore\n', name);
    assert.ok(!fs.existsSync(path.join(root, 'c.txt')), name);
    if (name !== 'the hook is killed') assert.equal(rows(root).length, 2, `${name}: the tool's commit is whole`);
  }
  assert.deepEqual(wrong, []);
});

test('a file of a refused push that was edited or deleted there since stays so, and is named with that push, also after a later one landed', () => {
  const edits = {
    edited: (root) => fs.appendFileSync(path.join(root, 'a.txt'), 'mine\n'),
    staged: (root) => { fs.appendFileSync(path.join(root, 'a.txt'), 'mine\n'); git(root, 'add', 'a.txt'); },
    deleted: (root) => fs.rmSync(path.join(root, 'a.txt')),
  };
  for (const [name, edit] of Object.entries(edits)) {
    const { base, root, sent } = refused();
    edit(root);
    const before = state(root);
    const other = path.join(base, 'other');
    git(base, 'clone', '-q', root, other); identify(other);
    const said = new RegExp(`: a\\.txt has changes there that nobody committed \\(the refused push ${sent} wrote it too\\), and`);
    const p = push(other, 'a.txt', 'theirs\n');
    assert.match(p.stderr, said, name);
    assert.equal(state(root), before, name);
    git(other, 'reset', '-q', '--hard', 'HEAD~1');
    assert.equal(push(other, 'other.md').status, 0, name);
    assert.equal(state(root), before, `${name}: a push of another file lands and leaves it`);
    assert.match(push(other, 'a.txt', 'theirs\n').stderr, said, `${name}: after a later push landed`);
    assert.equal(state(root), before, name);
    if (name !== 'edited') continue;
    // committed there, it is settled: a new edit is not put down to that push
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'settled');
    git(other, 'reset', '-q', '--hard', 'HEAD~1'); git(other, 'pull', '-q', '--rebase');
    assert.equal(push(other, 'other.md').status, 0, name);
    fs.writeFileSync(path.join(root, 'a.txt'), 'new\n'); git(root, 'add', 'a.txt');
    assert.match(push(other, 'a.txt', 'theirs\n').stderr, /a\.txt has changes there that nobody committed, and/, name);
  }
});

test('a staged change that is just what a refused push brought is taken out; one that a landed push brought stays', () => {
  const one = folder();
  fs.writeFileSync(path.join(one.root, 'a.txt'), 'one\nx\n'); git(one.root, 'add', 'a.txt');
  at(one.root, { git: AFTER_READ_TREE('tool') });
  assert.equal(change(one.clone, 'x\n').status, 1);
  assert.equal(status(one.root), '');
  assert.equal(git(one.clone, 'show', 'HEAD:a.txt'), 'one\nx', 'the pusher has it');
  // it landed and was taken back there, its change kept staged
  const two = folder();
  assert.equal(push(two.clone, 'a.txt', 'x\n').status, 0);
  git(two.root, 'reset', '-q', '--soft', 'HEAD~1');
  git(two.clone, 'reset', '-q', '--hard', 'HEAD~1');
  const p = push(two.clone);
  assert.equal(p.status, 0, p.stderr);
  assert.equal(status(two.root), 'M  a.txt\n');
});

test('what somebody staged in a file the refused push never touched stays staged, also when that push had it so', () => {
  for (const name of ['an older text', 'a file brought back']) {
    const { base, root, clone } = folder();
    at(root, { after: 'tool' });
    assert.equal(push(clone, 'a.txt', 'x\n').status, 1);
    fs.appendFileSync(path.join(root, 'a.txt'), 'mine\n'); // so what that push left stays
    const other = path.join(base, 'other');
    git(base, 'clone', '-q', root, other); identify(other);
    if (name === 'an older text') fs.writeFileSync(path.join(other, 'b.txt'), 'two\n');
    else fs.rmSync(path.join(other, 'b.txt'));
    assert.equal(push(other, 'other.md').status, 0, name);
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\nx\n'); // the edit is put back
    fs.writeFileSync(path.join(root, 'b.txt'), 'one\n'); git(root, 'add', 'b.txt');
    const before = state(root);
    assert.equal(push(other, 'other.md').status, 0, name);
    assert.equal(state(root), before, name);
    git(root, 'commit', '-qm', 'mine', '--', 'b.txt');
    git(other, 'pull', '-q', '--rebase');
    assert.equal(push(other, 'other.md').status, 0, name);
    assert.equal(status(root), '', `${name}: once it is committed, what the refused push left is taken out`);
  }
});

test('a refused push whose commit git has since thrown away is forgotten without a word', () => {
  const { root, clone, sent } = refused();
  git(root, 'reflog', 'expire', '--expire=now', '--all'); git(root, 'prune', '--expire=now');
  assert.notEqual(run(root, 'cat-file', '-e', sent).status, 0);
  const p = run(clone, 'push', 'origin', 'HEAD:main');
  assert.equal(p.status, 0, p.stderr);
  assert.doesNotMatch(p.stderr, /fatal|bad object/);
  assert.ok(!fs.readFileSync(record(root), 'utf8').includes(sent));
});

// What `git commit -- <paths>` does when a push lands between its read of the index and its lock: the commit is made and
// the index it read is written back. Here the copy is taken before the push writes and put back over it.
const STALE = (keep) => ({
  git: `git() { if [ "$1" = read-tree ] && [ ! -e "$0.once" ]; then cp "$GIT_DIR/index" "$0.idx"; command git "$@" || return; : > "$0.once"; cp "$0.idx" "$GIT_DIR/index"; ${keep}
else command git "$@"; fi; }`,
});

test('an index that a commit there wrote back over a push is put right by the next push, refused or landed', () => {
  for (const how of ['refused', 'landed']) {
    const { root, clone } = folder();
    at(root, STALE(how === 'refused' ? 'tool' : ''));
    assert.equal(change(clone, 'x\n').status, how === 'refused' ? 1 : 0, how);
    assert.notEqual(status(root), '', `${how}: the window was hit`);
    git(clone, 'pull', '-q', '--rebase');
    const q = change(clone, 'more\n');
    assert.equal(q.status, 0, `${how}: ${q.stderr}`);
    assert.equal(status(root), '', how);
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'one\nx\nmore\n', how);
    assert.ok(!fs.existsSync(path.join(root, 'c.txt')), how);
  }
});

test('an index written back over the undoing of a refused push is put right too; a landed change undone in a file there stays unstaged', () => {
  const one = refused();
  // the files were taken out, and then the index the push had written came back
  git(one.root, 'restore', '--source=HEAD', '--worktree', '--', 'a.txt', 'c.txt', 'plan.md', 'd\u00e9 1.txt');
  assert.match(status(one.root), /^MM a\.txt$/m);
  assert.equal(run(one.clone, 'push', 'origin', 'HEAD:main').status, 0);
  assert.equal(status(one.root), '');
  const two = folder();
  assert.equal(push(two.clone, 'a.txt', 'x\n').status, 0);
  fs.writeFileSync(path.join(two.root, 'a.txt'), 'one\n');
  assert.equal(push(two.clone, 'other.md').status, 0);
  assert.equal(status(two.root), ' M a.txt\n');
});

test('the push and the plugin\'s commits there write the index in turns', () => {
  const { base, root, clone } = folder();
  const turn = path.join(root, '.git', TURN);
  at(root, { git: AFTER_READ_TREE(`cp '${turn}' '${base}/held'`) });
  assert.equal(push(clone).status, 0);
  assert.match(fs.readFileSync(path.join(base, 'held'), 'utf8'), /^\d+\n$/, 'held while the hook writes');
  assert.ok(!fs.existsSync(turn), 'and given back');
  // held by a live process, a commit waits its time; left by a dead one, or too old, it is taken at once
  const waited = (waitMs) => { const t = Date.now(); inTurn(root, () => null, { waitMs }); return Date.now() - t; };
  fs.writeFileSync(turn, `${process.pid}\n`);
  assert.ok(waited(300) >= 300);
  assert.ok(fs.existsSync(turn), 'somebody else\'s is left');
  fs.utimesSync(turn, new Date(1e12), new Date(1e12));
  assert.ok(waited(5000) < 4000);
  fs.writeFileSync(turn, `${spawnSync(process.execPath, ['-e', '0']).pid}\n`);
  assert.ok(waited(5000) < 4000);
  assert.ok(!fs.existsSync(turn));
  // the push itself takes one left behind
  fs.writeFileSync(turn, `${spawnSync(process.execPath, ['-e', '0']).pid}\n`);
  assert.equal(push(clone).status, 0);
  assert.ok(!fs.existsSync(turn));
});

test('every commit and reset of named paths in the shared folder runs in a turn', () => {
  const dir = __dirname;
  const files = ['start.js', 'team-role.js', 'lib/publish-records.js', 'lib/owner-map.js'];
  // these commit in a directory of their own that nobody pushes into
  const own = ['lib/front-door.js', 'check.js'];
  const all = [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, 'lib')).map((f) => `lib/${f}`)].filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
  const commits = all.filter((f) => /['"](commit)['"],/.test(fs.readFileSync(path.join(dir, f), 'utf8')) && !own.includes(f));
  assert.deepEqual(commits.sort(), files.sort(), 'a new one runs in lib/index-turn.js inTurn, and is listed here');
  for (const f of files) assert.match(fs.readFileSync(path.join(dir, f), 'utf8'), /inTurn\(/, f);
});

test('a damaged or unreadable record of a refused push means that nothing is touched', () => {
  const damage = {
    cut: (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, -3)),
    'cut in a commit': (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, 60)),
    'one bad line': (f) => fs.appendFileSync(f, 'x\n'),
    empty: (f) => fs.writeFileSync(f, ''),
    unreadable: (f) => { fs.rmSync(f); fs.symlinkSync('nowhere', f); },
  };
  const { root, clone } = refused();
  const [whole, before] = [fs.readFileSync(record(root), 'utf8'), state(root)];
  for (const [name, spoil] of Object.entries(damage)) {
    fs.rmSync(record(root));
    fs.writeFileSync(record(root), whole);
    spoil(record(root));
    assert.match(change(clone, 'more\n').stderr, /has changes there that nobody committed, and/, name);
    assert.equal(state(root), before, name);
  }
  fs.writeFileSync(record(root), whole);
  assert.equal(run(clone, 'push', 'origin', 'HEAD:main').status, 0, 'the whole one is acted on');
});

test('a push that comes while another is landing waits, is refused, and leaves the files of that one', () => {
  const { base, root, clone } = folder();
  const other = path.join(base, 'other');
  git(base, 'clone', '-q', root, other); identify(other);
  fs.writeFileSync(path.join(other, 'other.md'), 'y\n'); git(other, 'add', '-A'); git(other, 'commit', '-qm', 'other');
  at(root, { tries: 3, after: `(unset GIT_DIR GIT_WORK_TREE; cd '${other}' && git push origin HEAD:main) > '${base}/said' 2>&1` });
  const p = change(clone, 'x\n');
  assert.equal(p.status, 0, p.stderr);
  assert.match(fs.readFileSync(path.join(base, 'said'), 'utf8'), /another push is landing there: push again in a moment/);
  assert.equal(status(root), '');
  git(other, 'pull', '-q', '--rebase');
  assert.equal(run(other, 'push', 'origin', 'HEAD:main').status, 0);
  assert.equal(status(root), '');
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
