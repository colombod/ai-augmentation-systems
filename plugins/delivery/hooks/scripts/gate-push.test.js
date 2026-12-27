// hooks/scripts/gate-push.test.js — a role session cannot push to the default branch of the product repository, round
// the merge gate; the plan's own pushes and every ordinary branch and tag still go. Real git folders, no network.
require('../../scripts/testing/role-env.js').clearRoleEnv();
require('../../scripts/testing/own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const S = path.join(__dirname, '..', '..', 'scripts');
const { makeProject } = require(path.join(S, 'testing', 'gate-fixture.js'));
const FP = require(path.join(S, 'testing', 'fake-procs.js'));
const SI = require(path.join(S, 'lib', 'session-identity.js'));
const RH = require(path.join(S, 'lib', 'role-hook.js'));
const RG = require('./role-gate.js');
const { readCalls } = require('./gate-commands.js');
const K = require(path.join(S, 'lib', 'checks.js'));
// the records of what was tested are read from here, never from the host's own
process.env.XDG_STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-push-state-'));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// a bare repository with one commit on main
function repository(base, name) {
  const bare = path.join(base, `${name}.git`);
  const seed = path.join(base, `${name}-seed`);
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  git(base, 'clone', '-q', bare, seed);
  git(seed, 'checkout', '-q', '-B', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'a\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-qm', 'a'); git(seed, 'push', '-q', 'origin', 'main');
  return bare;
}
// a project beside its product, each with a repository of its own, and one role folder per instance with a clone of both
// (prepare-role.js: product/ and project/). github: the product's remote is a GitHub address, as on a real team.
function world({ github = false, planOrigin = true } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-push-')));
  const root = path.join(base, 'example');
  const productBare = repository(base, 'product-repo');
  const planBare = repository(base, 'plan-repo');
  git(base, 'clone', '-q', planBare, root);
  const made = makeProject();
  fs.cpSync(made, root, { recursive: true });
  if (!planOrigin) git(root, 'remote', 'remove', 'origin');
  const teamFile = path.join(root, '.delivery', 'team', 'team.json');
  const team = { ...JSON.parse(fs.readFileSync(teamFile, 'utf8')), product_url: github ? 'https://github.com/example/example.git' : productBare };
  if (github) team.product_github = 'example/example'; else delete team.product_github;
  fs.writeFileSync(teamFile, JSON.stringify(team));
  const dir = (instance) => {
    const d = path.join(base, 'example-team', instance);
    if (fs.existsSync(d)) return d;
    fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(d, '.delivery-role.json'), JSON.stringify({ instance, role: instance.replace(/-\d+$/, ''), project_root: root, actor: `dev@pc/${instance}` }));
    git(d, 'clone', '-q', productBare, 'product');
    git(d, 'clone', '-q', planOrigin ? planBare : root, 'project');
    if (github) git(path.join(d, 'product'), 'remote', 'set-url', 'origin', 'git@github.com:Example/example.git');
    return d;
  };
  const answer = (out) => (out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason || null : null);
  // what the gate says to a command run by that instance in its product clone (at: a folder below the role folder)
  const said = (command, { by = 'builder-1', at = 'product', identity } = {}) => RG.pre({ tool_name: 'Bash', tool_input: { command }, cwd: path.join(dir(by), at) }, { identity: identity || SI.identify({ procs: FP.inSession(dir(by)) }) });
  const pre = (...a) => answer(said(...a));
  // what it tells the session when the push goes
  const told = (...a) => { const out = said(...a); return out ? JSON.parse(out).hookSpecificOutput.additionalContext || null : null; };
  return { base, root, dir, pre, told, productBare, planBare, teamFile };
}

const TO_MAIN = ['git push origin main', 'git push origin HEAD:main', 'git push origin +main', 'git push origin +HEAD:refs/heads/main', 'git push origin HEAD:heads/main', 'git push -f origin main', 'git push origin team/x main',
  'git push origin main:main --force-with-lease', "git push origin 'refs/heads/*'", 'git push origin :', 'git push --all', 'git push --al origin', 'git push --branches origin', 'git push --mirror origin', 'git push origin --delete main', 'git push -d origin main', 'git push origin :main',
  'git push', 'git push origin', 'git push origin HEAD', 'git push origin @', 'git push -u origin main', 'git push -o ci.skip origin main', 'git push --repo origin', 'git push --repo=origin', '"git" "push" origin "main"', '/usr/bin/git push origin main',
  'git -c a.b=c push origin main', 'git fetch && git push origin main', 'env A=1 git push origin main', 'timeout 60 git push origin main', "bash -c 'git push origin HEAD:main'", 'eval "git push origin main"', 'echo "$(git push origin main)"',
  'git push origin main 2>&1 | tail -3', 'if true; then git push origin main; fi', '(git push origin main)'];
const ORDINARY = ['git push origin HEAD:team/builder-1', 'git push -u origin team/x', 'git push origin main:team/x', 'git push origin maintenance', 'git push origin HEAD:refs/heads/feature/main', 'git push --tags', 'git push origin v1.2.3 tag main',
  'git push origin refs/tags/main', 'git push origin --delete team/x', 'git push origin :team/x', 'git push --dry-run origin main', 'git push -n origin main', 'git push origin team/x -o main',
  'git status', 'git stash push -m main', 'git commit -m "git push origin main"', 'echo git push origin main', '# git push origin main', 'git log --grep push main'];

test('a push that writes the product\'s default branch is refused, from every role, in every form the reader knows', () => {
  for (const github of [false, true]) {
    const w = world({ github });
    for (const c of TO_MAIN) assert.match(w.pre(c) || '', /^this push would update main of the product repository/, `${github ? 'github' : 'folder'}: ${c}`);
    for (const c of ORDINARY) assert.equal(w.pre(c), null, `${github ? 'github' : 'folder'}: ${c}`);
  }
  const w = world();
  for (const by of ['delivery-lead', 'chief-of-staff', 'product-manager', 'spike-researcher']) {
    const r = w.pre('git push origin HEAD:main', { by });
    assert.match(r || '', new RegExp(`merge gate\\.\\nPush your own branch \\(git push origin HEAD:team/${by}\\) and open a pull request`), by);
    assert.equal(r.split('\n').length, 2);
  }
});

test('a push with no branch named is judged by the branch it is on and by what git is set to push', () => {
  const w = world();
  const p = path.join(w.dir('builder-1'), 'product');
  git(p, 'checkout', '-qb', 'team/builder-1');
  for (const c of ['git push', 'git push origin', 'git push origin HEAD', 'git push -u origin HEAD']) assert.equal(w.pre(c), null, c);
  // a branch that tracks main, pushed the way push.default says
  git(p, 'branch', '-q', '--set-upstream-to=origin/main');
  assert.equal(w.pre('git push'), null, 'git\'s own default pushes to the same name');
  git(p, 'config', 'push.default', 'upstream');
  assert.match(w.pre('git push') || '', /would update main/);
  git(p, 'config', 'push.default', 'matching');
  assert.match(w.pre('git push') || '', /would update main/);
  git(p, 'config', '--unset', 'push.default');
  git(p, 'config', 'remote.origin.push', 'HEAD:refs/heads/main');
  assert.match(w.pre('git push') || '', /would update main/);
  assert.equal(w.pre('git push origin team/builder-1'), null, 'a branch named on the command stands');
});

test('the repository decides, not the folder: the plan\'s own pushes go, a product address from anywhere does not', () => {
  for (const planOrigin of [true, false]) {
    const w = world({ planOrigin });
    for (const c of ['git push', 'git push origin main', 'git push origin HEAD:main', 'git push --all']) {
      assert.equal(w.pre(c, { at: 'project', by: 'delivery-lead' }), null, `planOrigin ${planOrigin}: ${c}`);
    }
    assert.equal(w.pre(`git -C ${w.root} push origin main`), null, 'the shared project folder');
    assert.equal(w.pre(`git push ${w.planBare} main`), null, 'the plan\'s address from the product clone');
    assert.match(w.pre(`git push ${w.productBare} HEAD:main`, { at: 'project' }) || '', /would update main/, 'the product\'s address from the plan clone');
  }
  const w = world();
  // another repository altogether is not this gate's
  const other = repository(w.base, 'other');
  assert.equal(w.pre(`git push ${other} main`), null);
  assert.equal(w.pre('git push nowhere main'), null, 'no such remote: git itself refuses');
  git(path.join(w.dir('builder-1'), 'product'), 'remote', 'add', 'up', w.productBare);
  assert.match(w.pre('git push up main') || '', /would update main/, 'a second name for the product');
});

test('a project whose plan lives in the product repository still publishes its plan', () => {
  const w = world();
  const teamFile = path.join(w.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(teamFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(teamFile, 'utf8')), product_url: w.planBare }));
  assert.equal(w.pre('git push origin main', { at: 'project', by: 'delivery-lead' }), null);
});

test('the folder a push runs in is followed: -C, cd, and a subshell\'s cd ends with it', () => {
  const w = world();
  const d = w.dir('builder-1');
  const at = '.';
  for (const c of ['git -C product push origin main', 'cd product && git push origin main', `cd ${d}/product; git push`, `(cd project && git push origin main); cd product; git push origin main`,
    'cd project && cd ../product && git push origin main', "cd product && bash -c 'git push origin main'"]) assert.match(w.pre(c, { at }) || '', /would update main/, c);
  for (const c of ['git -C project push origin main', 'cd project && git push origin main', '(cd product && git status); cd project; git push origin main', 'cd project && (cd ../product; git pull); git push origin main']) assert.equal(w.pre(c, { at }), null, c);
});

test('a push whose branch or repository is not written out is refused, unless what is written clears it', () => {
  const w = world();
  for (const c of ['git push origin "$BRANCH"', 'git push origin HEAD:$B', 'git push origin HEAD:$(cat b)', 'git push "$REMOTE" main', 'echo main | xargs git push origin', 'cd "$X" && git push origin main', 'cd "$X" && git push']) {
    const r = w.pre(c);
    assert.match(r || '', /^this push cannot be read: .* is not written out, and it could update main of the product repository\.\nWrite it out/, c);
  }
  for (const c of ['git push origin HEAD:team/$NAME', 'git push "$REMOTE" HEAD:team/x', 'cd "$X" && git push origin team/x', 'git push origin "refs/tags/$TAG"']) assert.equal(w.pre(c), null, c);
  assert.equal(w.pre('git push origin "$BRANCH"', { at: 'project' }), null, 'whatever it names, it goes to the plan');
});

test('a branch the command itself puts the folder on is the one its push writes', () => {
  const w = world();
  const p = path.join(w.dir('builder-1'), 'product');
  git(p, 'branch', 'team/y');
  // on main
  for (const c of ['git checkout -b team/x && git push -u origin HEAD', 'git checkout -qb team/x && git commit -am x && git push', 'git switch -c team/x && git push origin HEAD', 'git switch --create=team/x && git push', 'git checkout team/y && git push',
    'git switch team/y && git push origin HEAD', 'git checkout -B team/y && git push', 'git branch team/z && git checkout team/z && git push', 'git worktree add ../wt -b team/w && cd ../wt && git push -u origin HEAD', 'git worktree add ../wt -b team/w && git -C ../wt push -u origin HEAD',
    'git checkout -b team/x && git push -u origin "$(git branch --show-current)"', 'git branch -m team/x && git push origin HEAD']) assert.equal(w.pre(c), null, c);
  for (const c of ['git checkout -b team/x && git checkout main && git push', 'git checkout a.txt && git push', 'git checkout -- a.txt && git push', 'git checkout main -- a.txt && git push origin HEAD', 'git checkout . && git push', '(cd ../project && git checkout -b team/x); git push',
    'git -C ../project checkout -b team/x && git push', 'git worktree add ../wt -b team/w && git push']) assert.match(w.pre(c) || '', /would update main/, c);
  // it may not be on that branch when it pushes: a name git does not know, or one that is there already
  for (const c of ['git checkout nosuch; git push', 'git switch nosuch; git push origin HEAD', 'git checkout -b team/y; git push', 'git checkout "$B" && git push']) assert.match(w.pre(c) || '', /^this push cannot be read/, c);
  // from a feature branch
  git(p, 'checkout', '-q', 'team/y');
  for (const c of ['git checkout main && git merge team/y && git push', 'git switch main && git merge team/y && git push origin HEAD', 'git checkout -q main; git push', 'git branch -M main && git push', 'git branch -M main && git push -u origin HEAD', 'git branch -m team/y main && git push', "bash -c 'git checkout main && git push'",
    'git -C ../product checkout main && git push', 'git checkout main && git push origin "$(git branch --show-current)"', 'git checkout -B main && git push']) assert.match(w.pre(c) || '', /would update main/, c);
  assert.equal(w.pre('git checkout main && git pull && git checkout team/y && git merge main && git push'), null);
  assert.equal(w.pre('git checkout main && git push origin HEAD', { at: 'project' }), null, 'the plan');
});

test('the branch before, and one only the remote has, are followed as git finds them', () => {
  const w = world();
  const p = path.join(w.dir('builder-1'), 'product');
  const unread = (c) => assert.match(w.pre(c) || '', /^this push cannot be read/, c);
  const main = (c) => assert.match(w.pre(c) || '', /would update main/, c);
  // no branch before this one: git says so and stays, and what follows `;` still pushes
  unread('git checkout -; git push');
  // within the command, whatever git itself remembers
  git(p, 'branch', 'team/y');
  assert.equal(w.pre('git checkout team/y && git checkout main && git pull && git checkout - && git merge main && git push'), null);
  main('git checkout team/y && git checkout - && git push');
  main('git checkout -b team/n && git switch - && git push origin HEAD');
  // git's own memory of it: team/y before main, then the other way round
  git(p, 'checkout', '-q', 'team/y'); git(p, 'checkout', '-q', 'main');
  for (const c of ['git checkout - && git push', 'git switch - && git push origin HEAD', 'git checkout - && git checkout - && git checkout - && git push']) assert.equal(w.pre(c), null, c);
  main('git switch - && git switch - && git push');
  git(p, 'checkout', '-q', 'team/y');
  main('git switch - && git push');
  // the call before may have failed: `-` then goes to the branch before it, here main
  for (const c of ['git checkout nosuch; git checkout -; git push', 'git checkout --orphan team/o; git checkout -; git push', 'git switch --orphan team/o; git switch -; git push', 'git checkout --orphan team/o && git checkout main && git checkout -; git push']) unread(c);
  // a branch before that is gone since cannot be gone back to
  git(p, 'checkout', '-q', '-b', 'team/gone'); git(p, 'checkout', '-q', 'main'); git(p, 'branch', '-q', '-D', 'team/gone');
  unread('git checkout -; git push');

  // on main, with branches only the remote has
  const seed = path.join(w.base, 'product-repo-seed');
  git(seed, 'push', '-q', 'origin', 'main:team/r', 'main:team/y', 'main:release');
  git(p, 'fetch', '-q');
  for (const c of ['git checkout team/r && git push', 'git switch team/r && git push origin HEAD', 'git checkout -t origin/team/r && git push', 'git switch --track origin/team/r && git push', 'git checkout --track=direct origin/release && git push']) assert.equal(w.pre(c), null, c);
  main('git checkout team/r && git checkout main && git push');
  // it stays on main where git refuses: the local branch is there, the remote has none, or guessing is off
  for (const c of ['git checkout -t origin/team/y; git push', 'git checkout -t origin/nosuch; git push', 'git checkout -t origin/HEAD; git push', 'git switch --track origin/HEAD; git push origin HEAD', 'git switch --no-guess team/r; git push']) unread(c);
  git(p, 'config', 'checkout.guess', 'false');
  unread('git checkout team/r; git push');
  git(p, 'config', '--unset', 'checkout.guess');
  // two remotes have it: git takes neither
  git(p, 'remote', 'add', 'fork', w.productBare); git(p, 'fetch', '-q', 'fork');
  unread('git checkout team/r; git push');
});

test('braces are read as the shell reads them', () => {
  const w = world();
  for (const c of ['git push origin HEAD:{main,x}', 'git push origin {team/x,main}', 'git push origin HEAD:{x,{y,main}}', 'git push {origin,main}', 'git push origin HEAD:ma{in,ny}']) assert.match(w.pre(c) || '', /would update main/, c);
  assert.match(w.pre('git push origin HEAD:mai{m..o}') || '', /cannot be read/);
  for (const c of ['git push origin HEAD:team/{x,y}', 'git push origin {team/x,team/main}']) assert.equal(w.pre(c), null, c);
});

test('the folder and the branch asked for in the usual ways are looked up, not refused', () => {
  const w = world();
  const at = '.';
  for (const c of ['git -C "$PWD/project" push origin main', 'git -C "${PWD}/project" push origin main', 'cd "$(pwd)/project" && git push origin main', 'git -C "$(pwd)/project" push', 'cd project && git -C "$PWD" push origin main']) assert.equal(w.pre(c, { at }), null, c);
  for (const c of ['git -C "$PWD/product" push origin main', 'cd "$(pwd)/product" && git push origin main', 'cd project && cd "$PWD/../product" && git push', 'cd product && git push origin "$(git branch --show-current)"', 'cd product && git push origin HEAD:$(git rev-parse --abbrev-ref HEAD)']) assert.match(w.pre(c, { at }) || '', /would update main/, c);
  git(path.join(w.dir('builder-1'), 'product'), 'checkout', '-qb', 'team/x');
  for (const c of ['git push -u origin "$(git branch --show-current)"', 'git push origin "$(git symbolic-ref --short HEAD)"']) assert.equal(w.pre(c), null, c);
  assert.match(w.pre('git push origin "$(git branch --show-current | sed s/team.//)"') || '', /cannot be read/);
});

test('a git that does not answer holds a push no longer than the hook has, and what it did not say is not taken as clear', () => {
  const w = world();
  const cwd = path.join(w.dir('builder-1'), 'product');
  const bin = path.join(w.base, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
  const ask = (command) => {
    const code = `const {pushProblem}=require(${JSON.stringify(path.join(__dirname, 'gate-push.js'))}),{readCalls}=require(${JSON.stringify(path.join(__dirname, 'gate-commands.js'))});process.stdout.write(String(pushProblem(readCalls(${JSON.stringify(command)}).calls,{root:${JSON.stringify(w.root)},team:{product_url:${JSON.stringify(w.productBare)}},roleDir:${JSON.stringify(w.dir('builder-1'))},instance:'builder-1'},{cwd:${JSON.stringify(cwd)}})))`;
    const began = Date.now();
    const out = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    return { out, ms: Date.now() - began };
  };
  const r = ask('git checkout team/x && git push');
  assert.match(r.out, /^this push cannot be read: git did not answer in time/);
  assert.ok(r.ms < RH.LIMIT_MS.push * 0.75, `${r.ms} ms`);
  assert.equal(ask('git push origin HEAD:team/x').out, 'null', 'a branch written out is clear without git');
});

test('the default branch is the one the product has, and a team that names another is believed', () => {
  const w = world();
  const p = path.join(w.dir('builder-1'), 'product');
  git(p, 'push', '-q', 'origin', 'main:trunk');
  git(p, 'fetch', '-q'); git(p, 'remote', 'set-head', 'origin', 'trunk');
  assert.match(w.pre('git push origin trunk') || '', /would update trunk/);
  assert.equal(w.pre('git push origin main'), null);
});

test('only a role session is judged: a plain session, none, and one that cannot be read push as before', () => {
  const w = world();
  for (const identity of [{ kind: 'plain' }, { kind: 'none' }, { kind: 'unknown', why: 'no processes' }]) assert.equal(w.pre('git push origin main', { identity }), null, identity.kind);
});

test('the stub hands a push to the gate, which reads the session from its processes and the folder from the event', () => {
  for (const c of ['git push', 'git -C x push origin main', '"git" push']) assert.equal(RH.gated(RH.flat(c)), 'push', c);
  for (const c of ['git status', 'git pull', 'npm run push', 'docker push x']) assert.equal(RH.gated(RH.flat(c)), null, c);
  const w = world();
  const config = path.join(w.base, 'config');
  fs.mkdirSync(config);
  assert.equal(RH.ensureStub(w.root, path.join(__dirname, '..', '..'), config), null);
  const say = (command, at, first = null) => {
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: path.join(w.dir('builder-1'), at) });
    const r = FP.spawnInSession(w.dir('builder-1'), process.execPath, [RH.stubPath(w.root), 'pre'], { env: { PATH: `${first ? `${first}${path.delimiter}` : ''}${process.env.PATH}`, HOME: w.base, CLAUDE_CONFIG_DIR: config, TMPDIR: os.tmpdir() }, input, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason || null : null;
  };
  assert.match(say('git push origin HEAD:main', 'product') || '', /would update main of the product repository/);
  assert.equal(say('git push origin HEAD:main', 'project'), null);
  assert.equal(say('git push origin HEAD:team/builder-1', 'product'), null);
  // a git that hangs: the whole gate answers inside the limit after which the stub would let the push through
  const hung = path.join(w.base, 'hung');
  fs.mkdirSync(hung);
  fs.writeFileSync(path.join(hung, 'git'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
  const began = Date.now();
  assert.match(say('git push origin HEAD:main', 'product', hung) || '', /git did not answer in time/);
  assert.ok(Date.now() - began < RH.LIMIT_MS.push / 2, `${Date.now() - began} ms`);
});

test('the reader says which folders cd was given before a call, and lists the words as before', () => {
  const at = (c) => readCalls(c).calls.map((w) => w.cds || []);
  assert.deepEqual(at('cd a && x; (cd b; y); z; cd; w; cd - ; v').slice(0, 12).filter((x) => x.length), [['a'], ['a', 'b'], ['a'], ['a', '~'], ['a', '~', '-']]);
  assert.deepEqual(readCalls('cd a && (x; y)').calls, [['cd', 'a'], ['x'], ['y']]);
});

// ---- the tests before the push ----
// a builder's clone on its own branch with one commit of product code; pass() records a run of a head
function tested() {
  const w = world();
  const p = path.join(w.dir('builder-1'), 'product');
  git(p, 'checkout', '-qb', 'team/builder-1');
  const commit = (file, body = 'x\n') => { fs.mkdirSync(path.dirname(path.join(p, file)), { recursive: true }); fs.writeFileSync(path.join(p, file), body); git(p, 'add', '-A'); git(p, 'commit', '-qm', file); return git(p, 'rev-parse', 'HEAD'); };
  const folder = K.folderOf(process.env, `dir:${w.productBare}`);
  const record = (head, over = {}) => K.write(folder, { head, head_tree: git(p, 'rev-parse', `${head}^{tree}`), tree: `t${head.slice(1)}`, base: git(p, 'rev-parse', 'origin/main'), result: 'pass', failed: [], at: new Date().toISOString(), ...over });
  return { ...w, p, commit, folder, record };
}
const PUSH = 'git push origin HEAD:team/builder-1';

test('a push of product code whose head has no pass is refused with the command to run, once this host has a pass for the product', () => {
  const w = tested();
  const one = w.commit('src/a.js');
  assert.equal(w.pre(PUSH), null, 'no pass on this host yet');
  assert.match(w.told(PUSH) || '', /no tests of .* are on record.*check\.js run/s, 'it is told what is coming');
  w.record(one);
  assert.equal(w.pre(PUSH), null);
  assert.equal(w.told(PUSH), null);
  const two = w.commit('src/b.js');
  for (const c of [PUSH, 'git push origin HEAD', 'git push', 'git push -u origin team/builder-1', 'git push origin HEAD:team/$NAME', `git push origin ${two}:refs/heads/team/x`]) {
    const r = w.pre(c) || '';
    assert.match(r, new RegExp(`^no passing test run of ${two.slice(0, 12)}`), c);
    assert.match(r, new RegExp(`\`node [^\`]*check\\.js run --in ${w.p}\``), c);
  }
  // another commit than the one checked out is named
  git(w.p, 'checkout', '-q', '--detach', one);
  assert.match(w.pre('git push origin team/builder-1') || '', new RegExp(`check\\.js run ${two} --in`));
  git(w.p, 'checkout', '-q', 'team/builder-1');
  w.record(two, { result: 'fail', failed: ['broken thing (t/b.test.js)'] });
  assert.match(w.pre(PUSH) || '', /failed.*broken thing/s);
});

test('a pass made on another Node than GitHub\'s lets the push go, and that is said each time; one made on GitHub\'s says nothing', () => {
  const w = tested();
  w.record(w.commit('src/b.js'));
  const one = w.commit('src/a.js');
  const note = 'this run was made on Node 22.1.0 and GitHub tests on Node 24, so the result there can differ. Put a Node 24 in place.';
  w.record(one, { node: { ran: '22.1.0', github: [24], same: false }, note });
  assert.equal(w.pre(PUSH), null);
  for (let i = 0; i < 2; i++) assert.match(w.told(PUSH) || '', new RegExp(`${one.slice(0, 12)} passed its tests, but ${note}`));
  w.record(one, { node: { ran: '24.1.0', github: [24], same: true } });
  assert.equal(w.told(PUSH), null);
  w.record(one, { result: 'fail', failed: ['x'], node: { ran: '22.1.0', github: [24], same: false }, note });
  assert.match(w.pre(PUSH) || '', /^no passing test run/);
});

test('the same files under another commit count, and a pass stands when only main moved, which is said', () => {
  const w = tested();
  const one = w.commit('src/a.js');
  w.record(one);
  git(w.p, 'commit', '-q', '--amend', '-m', 'better words');
  assert.notEqual(git(w.p, 'rev-parse', 'HEAD'), one);
  assert.equal(w.pre(PUSH), null);
  assert.equal(w.told(PUSH), null);
  const seed = path.join(w.base, 'product-repo-seed');
  fs.writeFileSync(path.join(seed, 'later.txt'), 'x'); git(seed, 'add', '-A'); git(seed, 'commit', '-qm', 'later'); git(seed, 'push', '-q', 'origin', 'main');
  git(w.p, 'fetch', '-q');
  assert.equal(w.pre(PUSH), null);
  assert.match(w.told(PUSH) || '', /main has moved since/);
  // the run saw a newer main than this checkout has: nothing moved since
  const newer = git(w.p, 'rev-parse', 'origin/main');
  w.record(one, { base: newer });
  git(w.p, 'update-ref', 'refs/remotes/origin/main', `${newer}~1`);
  assert.equal(w.told(PUSH), null);
  git(w.p, 'update-ref', 'refs/remotes/origin/main', newer);
  w.record(one);
  // main merged into the branch makes the very files that were tested
  git(w.p, 'merge', '-q', '--no-edit', 'origin/main');
  assert.match(w.pre(PUSH) || '', /no passing test run/);
  w.record(one, { tree: git(w.p, 'rev-parse', 'HEAD^{tree}') });
  assert.equal(w.pre(PUSH), null);
});

test('what is free stays free: the plan, wip branches, deletes, tags, and documents the team does not test', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  const two = w.commit('src/b.js');
  git(w.p, 'tag', 'v1');
  for (const c of ['git push origin HEAD:wip/x', 'git push origin HEAD:refs/heads/wip/x', 'git push origin --delete team/x', 'git push origin :team/x', 'git push --tags', 'git push origin v1', 'git push origin HEAD:refs/tags/v2', 'git push --dry-run origin HEAD:team/x', 'git push origin origin/main:refs/heads/team/fresh']) assert.equal(w.pre(c), null, c);
  assert.equal(w.pre('git push origin HEAD:team/builder-1', { at: 'project' }), null, 'the plan');
  assert.ok(w.pre('git push origin HEAD:wip/x HEAD:team/x'), 'one of two is not free');
  git(w.p, 'checkout', '-q', '-b', 'team/docs', 'origin/main');
  w.commit('docs/a.md');
  assert.equal(w.pre('git push origin HEAD'), null);
  assert.equal(w.told('git push origin HEAD'), null);
  fs.writeFileSync(w.teamFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(w.teamFile, 'utf8')), tested_docs: ['docs/**'] }));
  assert.match(w.pre('git push origin HEAD') || '', /no passing test run/);
  assert.ok(two);
});

test('a commit made by the command that pushes it cannot have been tested', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  assert.equal(w.pre(PUSH), null);
  for (const c of [`git commit -am x && ${PUSH}`, `git merge origin/main && ${PUSH}`, `git add -A; git commit -m x; ${PUSH}`]) assert.match(w.pre(c) || '', /makes or moves the commit it pushes/, c);
  for (const c of ['git commit -am x && git push origin HEAD:wip/x', `cd ../project && git commit --allow-empty -m x; cd ../product && ${PUSH}`, `git fetch && ${PUSH}`]) assert.equal(w.pre(c), null, c);
});

test('where the tooling cannot run the push goes with a warning on record; a head the Delivery Manager allowed goes and says so', () => {
  const W = require(path.join(S, 'lib', 'warnings.js'));
  const w = tested();
  w.record(w.commit('src/a.js'));
  const two = w.commit('src/b.js');
  w.record(two, { result: 'cannot', why: 'no sandbox can be made here' });
  assert.equal(w.pre(PUSH), null);
  assert.match(w.told(PUSH) || '', /Not checked, since the tests could not run on this host \(no sandbox can be made here\)/);
  assert.equal(W.list(w.root).filter((x) => x.kind === W.UNCHECKED).length, 1);
  const three = w.commit('src/c.js');
  assert.ok(w.pre(PUSH));
  K.allow(w.folder, { head: three, reason: 'the runner is broken', by: 'delivery-lead', at: new Date().toISOString() });
  assert.equal(w.pre(PUSH), null);
  assert.match(w.told(PUSH) || '', /delivery-lead allowed.*the runner is broken/);
});

test('a pass is found whatever address the push goes by', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  const team = JSON.parse(fs.readFileSync(w.teamFile, 'utf8'));
  fs.writeFileSync(w.teamFile, JSON.stringify({ ...team, product_github: 'example/example' }));
  git(w.p, 'config', 'remote.origin.pushurl', 'git@github.com:example/example.git');
  const elsewhere = K.folderOf(process.env, 'repo:example/example');
  K.write(elsewhere, { head: 'f'.repeat(40), tree: 'f'.repeat(40), result: 'pass', failed: [], at: new Date().toISOString() });
  assert.equal(w.pre(PUSH), null, 'another push address');
  assert.equal(w.told(PUSH), null);
  w.commit('src/b.js');
  assert.match(w.pre(PUSH) || '', /no passing test run/);
});

test('untested code does not go as a document, a tag, a moved branch or a wildcard', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  git(w.p, 'push', '-q', 'origin', 'HEAD:main'); git(w.p, 'fetch', '-q');
  // code taken away under a document's name
  git(w.p, 'mv', 'src/a.js', 'notes.md'); git(w.p, 'commit', '-qm', 'renamed');
  assert.match(w.pre(PUSH) || '', /no passing test run/, 'a rename is a removal of code');
  // a tag as the source of a branch
  git(w.p, 'tag', 'v1');
  assert.equal(w.pre('git push origin v1'), null);
  for (const c of ['git push origin v1:refs/heads/team/x', 'git push origin refs/tags/v1:refs/heads/team/x']) assert.match(w.pre(c) || '', /no passing test run/, c);
  // from a commit that passed, to one that did not
  const bad = git(w.p, 'rev-parse', 'HEAD');
  git(w.p, 'branch', 'team/new'); git(w.p, 'push', '-q', 'origin', 'team/new:team/there');
  git(w.p, 'fetch', '-q');
  git(w.p, 'checkout', '-q', '-B', 'team/builder-1', 'origin/main');
  assert.equal(w.pre(PUSH), null);
  for (const c of [`git reset --hard team/new && ${PUSH}`, 'git checkout -b team/z team/new && git push origin HEAD', 'git checkout -B team/builder-1 team/new && git push origin HEAD', 'git switch -c team/z team/new && git push -u origin team/z', 'git switch --create=team/z team/new && git push origin team/z',
    'git branch team/z team/new && git push origin team/z', 'git branch -f team/builder-1 team/new && git push origin team/builder-1', `git checkout --detach team/new && ${PUSH}`, 'git checkout team/there && git push origin HEAD:team/z', 'git checkout -t origin/team/there && git push origin HEAD:team/z', 'git worktree add ../wt -b team/z team/new && git -C ../wt push origin team/z',
    'git update-ref refs/heads/team/z team/new && git push origin team/z', `git update-ref HEAD team/new && ${PUSH}`, 'git reset --hard team/new && git branch -m team/y && git push origin HEAD']) assert.match(w.pre(c) || '', new RegExp(`no passing test run of ${bad.slice(0, 12)}`), c);
  // what the call puts there is not to be read beforehand
  for (const c of ['git fetch origin team/there:team/z && git push origin team/z', 'git fetch origin +team/there:refs/heads/team/z; git push origin team/z:refs/heads/team/y', `git fetch && git reset --hard origin/team/there && ${PUSH}`, `git reset --hard $B && ${PUSH}`, 'git checkout $B && git push origin HEAD:team/z', `git update-ref --stdin < f && ${PUSH}`]) assert.match(w.pre(c) || '', /makes or moves the commit it pushes/, c);
  assert.equal(w.pre('git push origin origin/main:refs/heads/team/z && git branch -f team/z team/new'), null, 'what comes after the push does not count');
  assert.equal(w.pre('git checkout -b team/z && git push origin HEAD'), null, 'no start point: where the folder stands');
  // several branches at once
  for (const c of ["git push origin 'refs/heads/team/*'", "git push origin 'refs/heads/*:refs/heads/team/all/*'"]) assert.match(w.pre(c) || '', /^this push sends every branch .* matches/, c);
  for (const c of ["git push origin 'refs/heads/wip/*'", "git push origin 'refs/tags/*'"]) assert.equal(w.pre(c), null, c);
});

test('a document with an accent in its name and an empty commit change nothing that is tested', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  git(w.p, 'checkout', '-q', '-b', 'team/docs', 'origin/main');
  git(w.p, 'commit', '-q', '--allow-empty', '-m', 'empty');
  assert.equal(w.pre('git push origin HEAD'), null);
  w.commit('docs/caf\u00e9 r\u00e9sum\u00e9.md');
  assert.equal(w.pre('git push origin HEAD'), null);
  assert.equal(w.told('git push origin HEAD'), null);
});

test('a checkout, reset or branch that leads to a commit that is tested or on main holds nobody up', () => {
  const w = tested();
  const good = w.commit('src/a.js');
  w.record(good);
  for (const c of ['git checkout -b team/x origin/main && git push origin team/x', 'git fetch && git checkout -b team/x origin/main && git push -u origin HEAD', `git reset src/a.js; ${PUSH}`, `git reset HEAD src/a.js && ${PUSH}`, `git reset -- src/a.js && ${PUSH}`, `git reset --hard @ && ${PUSH}`, `git reset --hard && ${PUSH}`,
    `git checkout HEAD && ${PUSH}`, `git checkout src/a.js && ${PUSH}`, `git checkout ${good} && ${PUSH}`, `git checkout --detach ${good} && ${PUSH}`, `git reset --hard ${good} && ${PUSH}`, `git checkout -B team/builder-1 && ${PUSH}`, `git branch team/z ${good} && git push origin team/z`, `git update-ref refs/heads/team/z ${good} && git push origin team/z`]) assert.equal(w.pre(c), null, c);
  // the commit before it was never tested, and is judged as the one named
  w.record(w.commit('src/b.js')); w.commit('src/c.js');
  assert.match(w.pre(PUSH) || '', /no passing test run/);
  assert.equal(w.pre(`git reset --hard HEAD~1 && ${PUSH}`), null);
});

test('a branch moved in one repository says nothing of the same name in another', () => {
  const w = tested();
  const plan = path.join(w.dir('builder-1'), 'project');
  git(plan, 'commit', '-q', '--allow-empty', '-m', 'plan');
  w.record(w.commit('src/a.js'));
  const c = `git -C ${plan} checkout -b team/builder-1 && ${PUSH}`;
  assert.equal(w.pre(c), null, 'tested');
  assert.equal(w.told(c), null);
  const bad = w.commit('src/b.js');
  for (const x of [c, `git -C ${plan} branch -f team/builder-1 HEAD~1 && ${PUSH}`, `git -C ${plan} commit --allow-empty -m x && ${PUSH}`]) assert.match(w.pre(x) || '', new RegExp(`no passing test run of ${bad.slice(0, 12)}`), x);
  // folders of one repository share their branches
  git(w.p, 'worktree', 'add', '-q', '--detach', '../wt', 'origin/main');
  assert.match(w.pre('git branch team/z origin/main && git -C ../wt reset --hard team/builder-1 && git -C ../wt branch -f team/z && git push origin team/z') || '', /no passing test run/);
  // a commit that is named and cannot be read
  assert.match(w.pre('git branch team/z origin/main && git push origin team/z~50:refs/heads/team/z') || '', /makes or moves the commit it pushes/);
});

test('a tag in a variable is told the form that goes, and a branch made here follows what git lets it follow', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  for (const [c, form] of [['git push origin "v$V"', 'refs/tags/v$V'], ['git push origin "$V"', 'refs/tags/$V'], ['git push origin "$(cat VERSION)"', 'refs/tags/<tag>']]) {
    const r = w.pre(c) || '';
    assert.ok(r.endsWith(`For a tag: git push <remote> "${form}".`), `${c}: ${r}`);
    assert.equal(r.split('\n').length, 2, c);
  }
  for (const c of ['git push origin "refs/tags/v$V"', 'git push origin tag "v$V"']) assert.equal(w.pre(c), null, c);
  // a new branch that follows none goes under its own name; the remote it follows is the one a bare push takes
  git(w.p, 'config', 'push.default', 'upstream');
  assert.equal(w.pre('git checkout -b team/n && git push -u origin team/n'), null);
  assert.match(w.pre('git checkout -b team/n origin/main && git push origin team/n') || '', /would update main/);
  git(w.p, 'remote', 'add', 'two', w.productBare); git(w.p, 'fetch', '-q', 'two');
  git(w.p, 'remote', 'set-url', 'origin', path.join(w.base, 'nowhere.git'));
  assert.match(w.pre('git checkout -b team/n two/main && git push') || '', /would update main/);
  const bad = w.commit('src/b.js');
  assert.match(w.pre('git checkout -b team/n && git push -u two team/n') || '', new RegExp(`no passing test run of ${bad.slice(0, 12)}`));
});

test('a command that changes where git\'s pushes go before its own push waits until that is done, once this host has a pass', () => {
  const w = tested();
  const head = w.commit('src/a.js');
  const cases = ['git config push.default upstream && git push', 'git config --add remote.origin.push HEAD:refs/heads/x; git push', 'git config set push.default current && git push', 'git remote set-url origin x && git push origin HEAD:team/x', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.default GIT_CONFIG_VALUE_0=upstream git push', 'export GIT_CONFIG_COUNT=1; git push', 'env GIT_DIR=x git push'];
  for (const c of cases) assert.equal(w.pre(c), null, `no pass on this host yet: ${c}`);
  assert.match(w.told(cases[0]) || '', /Not checked/);
  w.record(head);
  for (const c of cases) assert.match(w.pre(c) || '', /^this command changes git's settings for its own push, .*\nMake the change first, on its own/, c);
  for (const c of ['git config user.name x && git push', 'git config push.default && git push', 'git config --get remote.origin.url; git push', 'git remote -v && git push', 'GIT_TERMINAL_PROMPT=0 git push', 'git push && git config push.default upstream', 'git config push.default upstream && git push origin --delete team/x', 'git config push.default upstream && git push -n']) assert.equal(w.pre(c), null, c);
  assert.equal(w.pre(cases[0], { at: 'project' }), null, 'the plan');
});

test('a folder given to env, a HEAD moved by symbolic-ref and git send-pack are no way past the gate', () => {
  const w = tested();
  const one = w.commit('src/a.js');
  git(w.p, 'worktree', 'add', '-q', '-b', 'work', '../wt');
  const wt = path.join(w.dir('builder-1'), 'wt');
  fs.writeFileSync(path.join(wt, 'b.js'), 'x\n'); git(wt, 'add', '-A'); git(wt, 'commit', '-qm', 'b');
  const bad = git(wt, 'rev-parse', 'HEAD');
  const PACK = 'git send-pack origin work:refs/heads/team/x';
  assert.equal(w.pre(PACK), null, 'no pass on this host yet');
  w.record(one);
  const is = (c, re) => assert.match(w.pre(c) || '', re, c);
  const no = new RegExp(`no passing test run of ${bad.slice(0, 12)}`);
  const to = 'git push origin HEAD:team/x';
  for (const c of [`env -C ../wt ${to}`, `env -C${wt} ${to}`, `env A=1 --chdir=../wt ${to}`, `env --chdir ../wt bash -c '${to}'`, `cd .. && env -C wt ${to}`, `git symbolic-ref HEAD refs/heads/work && ${to}`, `git symbolic-ref -m why HEAD refs/heads/work && ${to}`, 'git symbolic-ref refs/heads/z refs/heads/work && git push origin z:team/x']) is(c, no);
  is(`env -C "$D" ${to}`, /the folder it runs in is not written out/);
  is(`git symbolic-ref HEAD "$B" && ${to}`, /makes or moves the commit it pushes/);
  is('git symbolic-ref HEAD refs/heads/main && git push origin HEAD', /would update main/);
  for (const c of [`env -C . ${to}`, `(env -C ../wt git status); ${to}`, `git symbolic-ref HEAD && ${to}`, `git symbolic-ref --short HEAD; ${to}`, 'env -C ../project git push origin HEAD:team/x']) assert.equal(w.pre(c), null, c);
  for (const c of [PACK, `git send-pack ${w.productBare} HEAD:refs/heads/team/x`, 'git send-pack "$R" HEAD:refs/heads/team/x', `env -C ../wt ${PACK}`]) is(c, /^git send-pack .*\n.*git push <remote> HEAD:<branch>/);
  for (const c of ['git send-pack origin HEAD:refs/heads/main', 'git send-pack origin main', `git send-pack --force ${w.productBare} work:main`, 'git send-pack --all origin', 'git send-pack origin']) is(c, /would update main/);
  is('echo HEAD:refs/heads/main | git send-pack --stdin origin', /could update main/);
  for (const c of [`git send-pack ${w.planBare} HEAD:refs/heads/main`, 'git send-pack --dry-run origin work:refs/heads/team/x']) assert.equal(w.pre(c), null, c);
  assert.equal(RH.gated(RH.flat(PACK)), 'push');
});

test('a run that could not be made does not clear a head that failed', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  const two = w.commit('src/b.js');
  w.record(two, { result: 'fail', failed: ['broken thing'], at: '2026-01-01T00:00:00Z' });
  w.record(two, { result: 'cannot', why: 'the disk is full', tree: null });
  assert.match(w.pre(PUSH) || '', /no passing test run.*broken thing/s);
});

test('a bare push and a named branch are judged by the commit and the branch git itself takes', () => {
  const w = tested();
  w.record(w.commit('src/a.js'));
  // origin has team/there at main; the branch checked out follows it and is ahead of it, untested
  git(w.p, 'push', '-q', 'origin', 'origin/main:refs/heads/team/there'); git(w.p, 'fetch', '-q');
  git(w.p, 'branch', '-q', 'team/there', 'origin/main');
  git(w.p, 'branch', '-q', '--set-upstream-to=origin/team/there');
  const bad = w.commit('src/b.js');
  const is = (c, re = new RegExp(`no passing test run of ${bad.slice(0, 12)}`)) => assert.match(w.pre(c) || '', re, c);
  // what git says it would send and where, against what the gate reads
  const sent = (...a) => /^.\t(\S+)\t/m.exec(git(w.p, 'push', '--dry-run', '--porcelain', ...a))[1];
  for (const how of ['upstream', 'tracking']) {
    git(w.p, 'config', 'push.default', how);
    assert.equal(sent(), 'refs/heads/team/builder-1:refs/heads/team/there');
    for (const c of ['git push', 'git push origin', 'git push origin team/builder-1', 'git push origin HEAD']) is(c);
  }
  // the branch a push names goes to the one it follows, also when that is the default branch or a wip one
  git(w.p, 'branch', '-q', '--set-upstream-to=origin/main');
  assert.equal(sent('origin', 'team/builder-1'), 'refs/heads/team/builder-1:refs/heads/main');
  for (const c of ['git push', 'git push origin team/builder-1', 'git push origin refs/heads/team/builder-1', 'git checkout -b team/n origin/main && git push']) is(c, /could update main|would update main/);
  is('git push origin HEAD');
  git(w.p, 'branch', '-q', 'wip/x'); git(w.p, 'branch', '-q', '--set-upstream-to=origin/main', 'wip/x');
  is('git push origin wip/x', /would update main/);
  assert.equal(w.pre('git push origin --delete team/builder-1'), null);
  // the other ways git is told what a bare push sends
  git(w.p, 'branch', '-q', '--set-upstream-to=origin/team/there');
  for (const how of ['simple', 'current']) { git(w.p, 'config', 'push.default', how); for (const c of ['git push', 'git push origin', 'git push origin team/builder-1']) is(c); }
  git(w.p, 'remote', 'add', 'two', w.productBare);
  git(w.p, 'config', 'branch.team/builder-1.pushremote', 'two');
  is('git push');
  git(w.p, 'config', 'push.default', 'upstream');
  is('git push'); is('git push two team/builder-1');
  git(w.p, 'config', '--unset', 'push.default');
  git(w.p, 'config', 'remote.two.push', 'refs/heads/team/builder-1:refs/heads/main');
  is('git push two team/builder-1', /would update main/);
  git(w.p, 'config', 'remote.two.push', 'refs/heads/team/builder-1:refs/heads/team/y');
  assert.equal(sent('two', 'team/builder-1'), 'refs/heads/team/builder-1:refs/heads/team/y');
  is('git push'); is('git push two team/builder-1');
  git(w.p, 'config', 'remote.two.push', 'refs/heads/team/*:refs/tags/*');
  assert.equal(sent('two', 'team/builder-1'), 'refs/heads/team/builder-1:refs/tags/builder-1');
  assert.equal(w.pre('git push two team/builder-1'), null);
  git(w.p, 'config', 'remote.two.push', 'HEAD:refs/heads/team/y');
  is('git push');
  git(w.p, 'checkout', '-q', '--detach');
  is('git push two');
});

test('where a push goes is where git itself says it goes, whatever is set', () => {
  const w = tested();
  // team/good is tested and follows main; team/bad, which is checked out, is not and follows a wip branch
  git(w.p, 'push', '-q', 'origin', 'origin/main:refs/heads/wip/up'); git(w.p, 'fetch', '-q');
  w.record(w.commit('src/a.js'));
  git(w.p, 'branch', '-qm', 'team/good'); git(w.p, 'branch', '-q', '--set-upstream-to=origin/main');
  git(w.p, 'checkout', '-qb', 'team/bad'); git(w.p, 'branch', '-q', '--set-upstream-to=origin/wip/up');
  const bad = w.commit('src/b.js');
  git(w.p, 'tag', 'v1'); git(w.p, 'config', 'core.hooksPath', '/dev/null');
  const up = ['push.default', 'upstream'];
  const to = (x) => ['remote.origin.push', x];
  const SETTINGS = [[up], [up, ['branch.team/bad.merge', 'refs/heads/wip/two']], [up, ['branch.autosetupmerge', 'always']], [to('team/bad:refs/tags/tt')], [to('+refs/heads/team/bad:refs/heads/main')],
    [to('refs/heads/team/*:refs/heads/wip/*')], [to('refs/tags/v1:refs/heads/team/t')]];
  const COMMANDS = ['git push', 'git push origin team/bad', 'git push origin +team/bad', 'git push origin +team/good', 'git push origin v1',
    'git branch -u origin/wip/up && git push origin team/bad', 'git branch -m team/n && git push origin team/n', 'git checkout -b team/n && git push -u origin team/n', 'git checkout -b team/n origin/wip/up && git reset --hard team/bad && git push origin team/n', 'git checkout team/good && git checkout -b team/n && git push -u origin team/n'];
  const config = path.join(w.p, '.git', 'config');
  const plain = fs.readFileSync(config, 'utf8');
  const who = { root: w.root, team: JSON.parse(fs.readFileSync(w.teamFile, 'utf8')), roleDir: w.dir('builder-1'), instance: 'builder-1' };
  const { pushProblem, testsProblem } = require('./gate-push.js');
  const judged = (c) => { const pushes = []; return pushProblem(readCalls(c).calls, who, { cwd: w.p, pushes }) || testsProblem(pushes, who); };
  const wrong = [];
  let asked = 0;
  for (const set of SETTINGS) {
    fs.writeFileSync(config, plain);
    for (const [k, v] of set) git(w.p, 'config', '--add', k, v);
    for (const c of COMMANDS) {
      // done for real up to the push, in a copy
      let dir = w.p;
      if (c.includes('&&')) { dir = path.join(w.base, 'copy'); fs.rmSync(dir, { recursive: true, force: true }); fs.cpSync(w.p, dir, { recursive: true }); }
      const r = spawnSync('sh', ['-c', c.replace('git push', 'git push --dry-run --porcelain')], { cwd: dir, encoding: 'utf8' });
      const sent = [...r.stdout.matchAll(/^[^=]\t(\S+):(\S+)\t/gm)];
      if (!sent.length) continue; // git refuses it, or has nothing to send
      asked += 1;
      const held = sent.some(([, src, dst]) => dst === 'refs/heads/main' || (/^refs\/heads\/(?!wip\/)/.test(dst) && git(dir, 'rev-parse', `${src}^{commit}`) === bad));
      if (Boolean(judged(c)) !== held) wrong.push(`${held ? 'let through' : 'refused'}: ${JSON.stringify(set)} ${c} (${sent.map((m) => `${m[1]}:${m[2]}`)})`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(asked > 40, `${asked} asked`);
});

test('a push whose commit, remote or folder is not written out is refused once this host has a pass, and says how to write it', () => {
  const w = tested();
  const one = w.commit('src/a.js');
  const cases = ['git push origin $SHA:team/x', 'git push origin $(git rev-parse HEAD):team/x', 'git push origin "$(git rev-parse HEAD)":refs/heads/team/x', 'git push origin `git rev-parse HEAD`:team/x', 'git push origin ${B}~1:team/x', 'git push $R HEAD:team/x', 'cd $DIR && git push origin HEAD:team/x', 'git -C $DIR push origin team/x'];
  for (const c of cases) { assert.equal(w.pre(c), null, `no pass on this host yet: ${c}`); assert.match(w.told(c) || '', /Not checked|no tests of/, c); }
  w.record(one);
  assert.equal(w.pre('git push $R HEAD:team/x'), null, 'this commit has a pass wherever it goes');
  const two = w.commit('src/b.js');
  for (const c of cases) {
    const r = w.pre(c) || '';
    assert.match(r, /^this push cannot be read: the (?:commit it sends|repository it goes to|folder it runs in) is not written out/, c);
    assert.match(r, /\nWrite .* out, with no variable and no \$\(\.\.\.\): git (?:-C <folder> )?push /, c);
    assert.equal(r.split('\n').length, 2, c);
  }
  // written out, it is judged; what was free is free
  assert.equal(w.pre(`git push origin ${one}:refs/heads/team/x`), null);
  assert.match(w.pre(`git push origin ${two}:refs/heads/team/x`) || '', /no passing test run/);
  for (const c of ['git push origin $SHA:wip/x', 'git push origin $SHA:refs/tags/v3', 'git push origin :team/x', 'git push origin --delete team/x', 'git push $R HEAD:wip/x']) assert.equal(w.pre(c), null, c);
  assert.equal(w.pre('git push origin $SHA:team/x', { at: 'project' }), null, 'the plan');
  const plan = path.join(w.dir('builder-1'), 'project');
  fs.writeFileSync(path.join(plan, 'plan.json'), '{}'); git(plan, 'add', '-A'); git(plan, 'commit', '-qm', 'plan');
  assert.equal(w.pre('git push $R HEAD:team/x', { at: 'project' }), null, 'a commit of the plan');
  w.record(two, { result: 'cannot', why: 'no sandbox can be made here' });
  assert.equal(w.pre('git push $R HEAD:team/x'), null);
});
