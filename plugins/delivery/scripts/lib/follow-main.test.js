// follow-main.js: what it refuses before it writes, each with real git repositories. The plain cases (local files in
// the way, local commits, another branch, a held index lock, no network) are in gate-context.test.js.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { followMain } = require('./follow-main.js');

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
// a remote, a checkout of it that is followed, and a second one from which changes are pushed
function repo(files = { 'a.txt': 'a1\n' }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-'));
  const [bare, root, work] = ['r.git', 'root', 'work'].map((n) => path.join(base, n));
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  git(base, 'clone', '-q', bare, work); git(work, 'checkout', '-q', '-B', 'main');
  put(work, files); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'one'); git(work, 'push', '-q', 'origin', 'main');
  git(base, 'clone', '-q', bare, root);
  const commit = () => { git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'change'); git(work, 'push', '-q', '-f', 'origin', 'main'); return git(work, 'rev-parse', 'HEAD'); };
  return { base, root, work, commit, push: (f) => { put(work, f); return commit(); }, head: () => git(root, 'rev-parse', 'HEAD'), status: () => git(root, 'status', '--porcelain') };
}
// refused, and nothing moved or written
function left(r, state, why, opts) {
  const was = [r.head(), r.status()];
  const got = followMain(r.root, { env, ...opts });
  assert.equal(got.state, state, JSON.stringify(got));
  assert.match(got.why, why);
  assert.deepEqual([r.head(), r.status()], was, 'the folder is as it was');
  return got;
}

test('followMain: a nested repository that the remote turns into a file, a link or nothing keeps its commits that were never pushed', () => {
  for (const to of ['file', 'link', 'gone']) {
    const r = repo();
    git(r.work, 'clone', '-q', path.join(r.base, 'r.git'), 'sub');
    git(r.work, 'add', 'sub'); git(r.work, 'commit', '-q', '-m', 'nested'); git(r.work, 'push', '-q', 'origin', 'main');
    git(r.root, 'pull', '-q', '--ff-only');
    const sub = path.join(r.root, 'sub');
    fs.rmSync(sub, { recursive: true, force: true });
    git(r.root, 'clone', '-q', path.join(r.base, 'r.git'), 'sub');
    git(sub, 'commit', '-q', '--allow-empty', '-m', 'only here');
    const only = git(sub, 'rev-parse', 'HEAD');
    fs.rmSync(path.join(r.work, 'sub'), { recursive: true });
    if (to === 'file') put(r.work, { sub: 'x' });
    if (to === 'link') fs.symlinkSync('a.txt', path.join(r.work, 'sub'));
    r.commit();
    left(r, 'refused', /nested repository \(sub\)/);
    assert.equal(git(sub, 'rev-parse', 'HEAD'), only, to);
  }
});

test('followMain: what would make git stop halfway is refused before anything is written: a lock, a folder that cannot be written, a filter on an incoming file', { skip: process.getuid && process.getuid() === 0 ? 'root writes anywhere' : false }, () => {
  const r = repo({ 'a.txt': 'a1\n', 'shut/b.txt': 'b1\n' });
  const next = r.push({ 'a.txt': 'a2\n', 'shut/b.txt': 'b2\n' });
  for (const lock of ['index.lock', 'HEAD.lock', path.join('refs', 'heads', 'main.lock')]) {
    const f = path.join(r.root, '.git', lock);
    fs.writeFileSync(f, '');
    left(r, 'busy', new RegExp(path.basename(lock).replace('.', '\\.')));
    fs.unlinkSync(f);
  }
  fs.chmodSync(path.join(r.root, 'shut'), 0o555);
  try { left(r, 'refused', /folder that cannot be written: shut$/); } finally { fs.chmodSync(path.join(r.root, 'shut'), 0o755); }
  assert.equal(followMain(r.root, { env }).state, 'updated');
  assert.equal(r.head(), next);

  // a filter that is a script of the repository would run the version the update brings
  const f = repo({ 'a.txt': 'a1\n', 'smudge.sh': 'cat\n', '.gitattributes': '*.dat filter=own\n' });
  git(f.root, 'config', 'filter.own.smudge', 'sh ./smudge.sh');
  const plain = f.push({ 'a.txt': 'a2\n' });
  assert.equal(followMain(f.root, { env }).state, 'updated', 'a filter no incoming file goes through is no reason');
  assert.equal(f.head(), plain);
  const ran = path.join(f.base, 'ran');
  f.push({ 'smudge.sh': `touch ${ran}; cat\n`, 'x.dat': 'data\n' });
  left(f, 'refused', /git filter: x\.dat \(own\)/);
  assert.equal(fs.existsSync(ran), false);
  // the attribute itself may come with the update
  const n = repo();
  git(n.root, 'config', 'filter.lfs.smudge', 'false'); git(n.root, 'config', 'filter.lfs.required', 'true');
  n.push({ '.gitattributes': '*.bin filter=lfs\n', 'p.bin': 'pointer\n' });
  left(n, 'refused', /p\.bin \(lfs\)/);
});

test('followMain: an update that stops halfway all the same says so at once and at the next look, and blames no local edit; put back, the folder follows', () => {
  const r = repo({ 'a.txt': 'a1\n', 'z.txt': 'z1\n' });
  const next = r.push({ 'a.txt': 'a2\n', 'z.txt': 'z'.repeat(200e3) });
  git(r.root, 'fetch', '-q'); // the objects are there: only the checkout meets the full disk
  // git itself, in a merge that may write no file over 20 KB, which is what a full disk does to it
  const bin = path.join(r.base, 'bin');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  put(bin, { git: `#!/bin/bash\nfor a in "$@"; do if [ "$a" = merge ]; then trap '' XFSZ; ulimit -f 20; fi; done\nexec ${real} "$@"\n` });
  fs.chmodSync(path.join(bin, 'git'), 0o755);
  const first = followMain(r.root, { env: { ...env, PATH: `${bin}:${env.PATH}` } });
  assert.equal(first.state, 'interrupted', JSON.stringify(first));
  // only what holds the update's own content is called its work; the file that was cut short is told apart from it
  assert.match(first.why, /interrupted halfway \(.+\); it wrote these files, [^:]+: a\.txt\. Once they are put back .+; these are neither as HEAD nor as the update has them, so they may be somebody's work, to be kept: z\.txt$/);
  const again = followMain(r.root, { env });
  assert.deepEqual([again.state, again.files], ['interrupted', first.files]);
  assert.doesNotMatch(again.why, /local files are in the way/);
  // somebody edits a file the update had written: it is theirs from then on
  put(r.root, { 'a.txt': 'my own words\n' });
  assert.match(followMain(r.root, { env }).why, /halfway \([^)]+\); these are neither [^:]+, to be kept: a\.txt, z\.txt$/);
  git(r.root, 'checkout', '-q', '--', '.');
  git(r.root, 'clean', '-qfd');
  assert.equal(followMain(r.root, { env }).state, 'updated');
  assert.equal(r.head(), next);
});

test('followMain: no git setting of the project turns the update into a merge commit', () => {
  for (const set of [['pull.twohead', 'ours'], ['branch.main.mergeOptions', '-s ours'], ['branch.main.mergeOptions', '--no-ff'], ['branch.main.mergeOptions', '--squash'], ['merge.ff', 'false']]) {
    const r = repo();
    git(r.root, 'config', ...set);
    const next = r.push({ 'a.txt': 'a2\n' });
    assert.equal(followMain(r.root, { env }).state, 'updated', set.join(' '));
    assert.equal(r.head(), next, set.join(' '));
    assert.equal(fs.readFileSync(path.join(r.root, 'a.txt'), 'utf8'), 'a2\n');
    assert.equal(r.status(), '');
  }
});

test('followMain: a file deleted here and not committed is a local change; it is not brought back', () => {
  const r = repo();
  r.push({ 'a.txt': 'a2\n' });
  fs.unlinkSync(path.join(r.root, 'a.txt'));
  left(r, 'overlap', /in the way of the update: a\.txt$/);
});

test('followMain: a team.json that newly gives every session bypassPermissions is taken only by a person\'s own run', () => {
  const team = (o) => ({ '.delivery/team/team.json': JSON.stringify({ project: 'p', roles: [], ...o }) });
  const r = repo(team({}));
  const next = r.push(team({ permission_mode: 'bypassPermissions' }));
  left(r, 'refused', /bypassPermissions/);
  left(r, 'refused', /bypassPermissions/, { anyBranch: true });
  assert.equal(followMain(r.root, { env, allowBypass: true }).state, 'updated');
  assert.equal(r.head(), next);
  r.push(team({ permission_mode: 'bypassPermissions', name: 'x' }));
  assert.equal(followMain(r.root, { env }).state, 'updated', 'a mode that is already in force is nothing new');
});

test('followMain: a tag named like the branch does not hide it; a rewritten remote branch is told as that; a git command stopped at its limit leaves nothing running', () => {
  const r = repo();
  git(r.root, 'tag', 'main');
  r.push({ 'a.txt': 'a2\n' });
  assert.equal(followMain(r.root, { env }).state, 'updated');
  git(r.work, 'commit', '-q', '--amend', '-m', 'rewritten'); git(r.work, 'push', '-q', '-f', 'origin', 'main');
  assert.doesNotMatch(left(r, 'diverged', /was rewritten \(a force-push\)/).why, /local commit/);

  const s = repo();
  const pid = path.join(s.base, 'pid');
  put(s.base, { 'ssh.sh': `#!/bin/sh\necho $$ > ${pid}\nexec sleep 60\n` });
  fs.chmodSync(path.join(s.base, 'ssh.sh'), 0o755);
  git(s.root, 'remote', 'set-url', 'origin', 'ssh://host.invalid/x');
  assert.equal(followMain(s.root, { env: { ...env, GIT_SSH_COMMAND: path.join(s.base, 'ssh.sh') }, netMs: 1500 }).state, 'unreachable');
  const child = Number(fs.readFileSync(pid, 'utf8'));
  const alive = () => { try { process.kill(child, 0); return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${child}/status`, 'utf8')); } catch (err) { return false; } };
  for (let i = 0; i < 50 && alive(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  assert.equal(alive(), false);
});

test('followMain: a note left by a job that died before it wrote anything makes no later edit the job\'s; one of an update that still runs is waited for', () => {
  const r = repo({ 'a.txt': 'a1\n', 'b.txt': 'b1\n' });
  const to = r.push({ 'a.txt': 'a2\n', 'b.txt': 'b2\n' });
  git(r.root, 'fetch', '-q');
  const note = (o) => fs.writeFileSync(path.join(r.root, '.git', 'delivery-follow-pending'), JSON.stringify({ from: r.head(), to, paths: [{ path: 'a.txt' }, { path: 'b.txt' }], ...o }));
  note({ pid: process.ppid, at: Date.now() });
  left(r, 'busy', /^another update of this folder is under way$/);
  note({});
  put(r.root, { 'a.txt': 'my own words\n' });
  left(r, 'overlap', /^local files are in the way of the update: a\.txt$/);
  // one file of the update's, one of somebody's
  note({});
  put(r.root, { 'b.txt': 'b2\n' });
  const got = followMain(r.root, { env });
  assert.equal(got.state, 'interrupted');
  assert.match(got.why, /nobody's edit: b\.txt\. .+to be kept: a\.txt$/);
});

test('followMain: a gate that updates the folder, or a person who commits, while it looks is no local file in the way', () => {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  for (const [meanwhile, state] of [['merge -q --ff-only origin/main', 'current'], ['commit -q --allow-empty -m mine', 'diverged'], ['config -f .git/index.lock a.b c', 'busy']]) {
    const r = repo();
    r.push({ 'a.txt': 'a2\n', 'new.txt': 'n\n' });
    const bin = path.join(r.base, 'bin');
    // once, right after the fetch
    put(bin, { git: `#!/bin/bash\n${real} "$@"; s=$?\nfor a in "$@"; do if [ "$a" = fetch ] && [ ! -e ${r.base}/once ]; then touch ${r.base}/once; ${real} -C ${r.root} ${meanwhile}; fi; done\nexit $s\n` });
    fs.chmodSync(path.join(bin, 'git'), 0o755);
    const got = followMain(r.root, { env: { ...env, PATH: `${bin}:${env.PATH}` } });
    assert.equal(got.state, state, JSON.stringify(got));
    if (state === 'busy') assert.match(got.why, /index\.lock/);
    assert.equal(r.status(), '');
  }
});

test('followMain: a team.json reached through a link is not taken unattended, whatever it says', () => {
  const r = repo({ '.delivery/team/team.json': '{}', 'cfg.json': '{"permission_mode":"bypassPermissions"}' });
  fs.unlinkSync(path.join(r.work, '.delivery/team/team.json'));
  fs.symlinkSync('../../cfg.json', path.join(r.work, '.delivery/team/team.json'));
  r.commit();
  left(r, 'refused', /symbolic link/);
  assert.equal(followMain(r.root, { env, allowBypass: true }).state, 'updated');
});
