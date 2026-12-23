// scripts/lib/gate-context.test.js — the project root a gate reads follows its origin (freshRoot).
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { freshRoot } = require('./gate-context.js');

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// a project root with an origin, and a role's clone that has pushed one more commit to it
function fixture() {
  const bare = mk('fresh-origin-');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const root = mk('fresh-root-');
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'plan.md'), 'v1\n');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'v1');
  git(root, 'remote', 'add', 'origin', bare); git(root, 'push', '-q', 'origin', 'main');
  const clone = mk('fresh-clone-');
  git(clone, 'clone', '-q', bare, '.');
  fs.mkdirSync(path.join(clone, '.delivery', 'stories'), { recursive: true });
  fs.writeFileSync(path.join(clone, '.delivery', 'stories', 's1.md'), '# story\n');
  git(clone, 'add', '-A'); git(clone, 'commit', '-q', '-m', 'story'); git(clone, 'push', '-q', 'origin', 'main');
  return { root, clone };
}

test('freshRoot: the root fast-forwards to what a role pushed, so a gate reads the story', () => {
  const { root, clone } = fixture();
  assert.ok(!fs.existsSync(path.join(root, '.delivery', 'stories', 's1.md')));
  assert.equal(freshRoot(root, { env, everyMs: 0 }), 'updated');
  assert.ok(fs.existsSync(path.join(root, '.delivery', 'stories', 's1.md')));
  assert.equal(git(root, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'HEAD'));
  assert.equal(freshRoot(root, { env, everyMs: 0 }), 'current');
});

test('freshRoot updates past an unrelated local change and keeps it, but never overwrites a changed file', () => {
  const a = fixture();
  fs.writeFileSync(path.join(a.root, 'plan.md'), 'edited, not committed\n');
  assert.equal(freshRoot(a.root, { env, everyMs: 0 }), 'updated');
  assert.equal(fs.readFileSync(path.join(a.root, 'plan.md'), 'utf8'), 'edited, not committed\n', 'the local edit is kept');
  assert.ok(fs.existsSync(path.join(a.root, '.delivery', 'stories', 's1.md')));
  const d = fixture();
  fs.mkdirSync(path.join(d.root, '.delivery', 'stories'), { recursive: true });
  git(d.clone, 'pull', '-q');
  fs.writeFileSync(path.join(d.clone, 'plan.md'), 'v2 from a role\n'); git(d.clone, 'commit', '-q', '-am', 'v2'); git(d.clone, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(d.root, 'plan.md'), 'local edit\n');
  assert.equal(freshRoot(d.root, { env, everyMs: 0 }), 'dirty');
  assert.equal(fs.readFileSync(path.join(d.root, 'plan.md'), 'utf8'), 'local edit\n', 'never overwritten');
});

test('freshRoot leaves a diverged root and a root with no origin as they are', () => {
  const b = fixture();
  fs.writeFileSync(path.join(b.root, 'local.md'), 'x\n'); git(b.root, 'add', '-A'); git(b.root, 'commit', '-q', '-m', 'local');
  const head = git(b.root, 'rev-parse', 'HEAD');
  assert.equal(freshRoot(b.root, { env, everyMs: 0 }), 'diverged');
  assert.equal(git(b.root, 'rev-parse', 'HEAD'), head, 'never merges or rewrites');
  const c = mk('fresh-noremote-'); git(c, 'init', '-q');
  assert.equal(freshRoot(c, { env, everyMs: 0 }), 'no-remote');
});

test('freshRoot says an update that stopped halfway where git does not see it', () => {
  const { root, clone } = fixture();
  fs.writeFileSync(path.join(clone, 'plan.md'), 'v2\n'); git(clone, 'commit', '-qam', 'v2'); git(clone, 'push', '-q', 'origin', 'main'); git(root, 'fetch', '-q');
  fs.writeFileSync(path.join(root, 'plan.md'), 'v2\n');
  fs.writeFileSync(path.join(root, '.git', 'delivery-follow-pending'), JSON.stringify({ from: git(root, 'rev-parse', 'HEAD'), to: git(root, 'rev-parse', 'origin/main'), paths: [{ path: 'plan.md' }] }));
  assert.equal(freshRoot(root, { env }), 'skipped');
  assert.match(require('./warnings.js').list(root).map((w) => w.detail).join(), /interrupted halfway/);
  assert.equal(git(root, 'status', '--porcelain', '-uall'), 'M plan.md');
});

test('freshRoot runs at most once a minute', () => {
  const { root } = fixture();
  assert.equal(freshRoot(root, { env, everyMs: 0 }), 'updated');
  assert.equal(freshRoot(root, { env }), 'recent');
});

test('whoAmI freshens the root it returns, so every gate script reads what the roles pushed', () => {
  const { root } = fixture();
  const { whoAmI } = require('./gate-context.js');
  assert.equal(whoAmI({ cwd: os.tmpdir(), env, project: root }).root, root);
  assert.ok(fs.existsSync(path.join(root, '.delivery', 'stories', 's1.md')));
});

// followMain: what the host's hourly look does to a project checkout (upgrade-teams.js followProjects). Real git.
const { followMain } = require('./follow-main.js');
const head = (d) => git(d, 'rev-parse', 'HEAD');
const status = (d) => git(d, 'status', '--porcelain', '--ignored', '--untracked-files=all');
const push = (clone, files, msg = 'more') => {
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(clone, f)), { recursive: true }); fs.writeFileSync(path.join(clone, f), text); }
  git(clone, 'add', '-f', '-A'); git(clone, 'commit', '-q', '-m', msg); git(clone, 'push', '-q', 'origin', 'HEAD:main');
};

test('followMain: a checkout with 119 local entries that are not in the way is brought up to date, and every one of them is as it was', () => {
  const { root, clone } = fixture();
  push(clone, { '.beads/interactions.jsonl': 'one\n', '.delivery/team/team.json': '{"v":1}\n' });
  assert.equal(followMain(root, { env }).state, 'updated');
  push(clone, { '.delivery/team/team.json': '{"v":2}\n' });
  fs.appendFileSync(path.join(root, '.beads', 'interactions.jsonl'), 'two\n');
  for (let i = 0; i < 118; i++) { const d = path.join(root, '.delivery', ['evidence', 'operator', 'reality-checks'][i % 3]); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `r${i}.json`), `${i}`); }
  const before = status(root);
  assert.equal(before.split('\n').length, 119);
  const r = followMain(root, { env });
  assert.equal(r.state, 'updated');
  assert.deepEqual([r.branch, r.to], ['main', head(clone)]);
  assert.equal(head(root), head(clone));
  assert.equal(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'), '{"v":2}\n');
  assert.equal(status(root), before);
  assert.equal(fs.readFileSync(path.join(root, '.beads', 'interactions.jsonl'), 'utf8'), 'one\ntwo\n');
  assert.equal(git(root, 'stash', 'list'), '');
  assert.equal(followMain(root, { env }).state, 'current');
});

test('followMain: a changed, an untracked or an ignored local file in the way refuses the whole update, names the file and leaves everything as it was, whatever merge.autoStash says', () => {
  for (const kind of ['changed', 'untracked', 'ignored']) {
    const { root, clone } = fixture();
    git(root, 'config', 'merge.autoStash', 'true');
    git(root, 'config', 'branch.main.mergeOptions', '--autostash');
    const file = kind === 'changed' ? 'plan.md' : 'notes/live.txt';
    push(clone, { [file]: 'theirs\n', 'other.txt': 'x\n' });
    fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(root, file), 'mine\n');
    if (kind === 'ignored') fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), 'notes/\n');
    const was = [head(root), status(root)];
    const r = followMain(root, { env });
    assert.equal(r.state, 'overlap', kind);
    assert.deepEqual(r.files, [file], kind);
    assert.match(r.why, new RegExp(`^local files are in the way of the update: ${file}$`));
    assert.deepEqual([head(root), status(root)], was, kind);
    assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), 'mine\n');
    assert.ok(!fs.existsSync(path.join(root, 'other.txt')), 'no part of the update is applied');
  }
});

test('followMain: local commits, another branch, a detached head, work under way and a held index lock are each left alone, with the reason', () => {
  const left = (prepare, state, why) => {
    const f = fixture();
    prepare(f);
    const was = [head(f.root), status(f.root)];
    const r = followMain(f.root, { env });
    assert.equal(r.state, state, JSON.stringify(r));
    assert.match(r.why, why);
    assert.deepEqual([head(f.root), status(f.root)], was);
  };
  const commit = (root) => { fs.writeFileSync(path.join(root, 'mine.md'), 'm\n'); git(root, 'add', 'mine.md'); git(root, 'commit', '-q', '-m', 'mine'); };
  left(({ root }) => commit(root), 'diverged', /^1 local commit is not on the remote, and the remote has commits it does not have$/);
  left(({ root }) => { git(root, 'pull', '-q', '--ff-only', 'origin', 'main'); commit(root); }, 'ahead', /^1 local commit is not on the remote$/);
  left(({ root }) => git(root, 'checkout', '-q', '-b', 'work'), 'branch', /^the branch work is checked out there, not main$/);
  left(({ root }) => git(root, 'checkout', '-q', '--detach'), 'branch', /^no branch is checked out there, not main$/);
  left(({ root }) => fs.writeFileSync(path.join(root, '.git', 'index.lock'), ''), 'busy', /index\.lock/);
  left(({ root }) => fs.writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), `${head(root)}\n`), 'busy', /^a merge is under way there$/);
  left(({ root }) => fs.mkdirSync(path.join(root, '.git', 'rebase-merge')), 'busy', /^a rebase is under way there$/);
  left(({ root }) => fs.writeFileSync(path.join(root, '.git', 'CHERRY_PICK_HEAD'), `${head(root)}\n`), 'busy', /^a cherry-pick is under way there$/);
});

test('followMain: the default branch is the one the remote names now, whatever it is called; no hook of the project runs', () => {
  const { root, clone } = fixture();
  const bare = git(root, 'remote', 'get-url', 'origin');
  git(clone, 'push', '-q', 'origin', 'HEAD:trunk'); git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  assert.match(followMain(root, { env }).why, /the branch main is checked out there, not trunk/);
  git(root, 'branch', '-m', 'main', 'trunk');
  const ran = path.join(mk('hook-ran-'), 'ran');
  fs.mkdirSync(path.join(root, 'hooks'));
  for (const h of ['post-merge', 'post-checkout', 'reference-transaction', 'post-index-change']) fs.writeFileSync(path.join(root, 'hooks', h), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
  git(root, 'config', 'core.hooksPath', path.join(root, 'hooks'));
  assert.equal(followMain(root, { env }).state, 'updated');
  assert.equal(head(root), head(clone));
  assert.ok(!fs.existsSync(ran), 'the project\'s hooks did not run');
});

test('followMain: no checkout and no remote are quiet; a remote that cannot be reached says so within the limit, asks nobody and never repeats a login', () => {
  assert.deepEqual(followMain(mk('no-git-'), { env }), { state: 'none' });
  const { root } = fixture();
  git(root, 'remote', 'set-url', 'origin', path.join(os.tmpdir(), 'gone', 'nowhere.git'));
  assert.equal(followMain(root, { env }).state, 'unreachable');
  git(root, 'remote', 'set-url', 'origin', 'https://someone:secretword@127.0.0.1:1/x.git');
  const r = followMain(root, { env });
  assert.equal(r.state, 'unreachable');
  assert.doesNotMatch(r.why, /secretword/);
  // a transport that never answers is stopped at the limit
  const slow = path.join(mk('slow-'), 'ssh'); fs.writeFileSync(slow, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  git(root, 'remote', 'set-url', 'origin', 'ssh://host.invalid/x.git');
  const t = Date.now();
  const s = followMain(root, { env: { ...env, GIT_SSH_COMMAND: slow }, netMs: 500 });
  assert.deepEqual([s.state, /did not finish within/.test(s.why)], ['unreachable', true]);
  assert.ok(Date.now() - t < 15e3);
  git(root, 'remote', 'remove', 'origin');
  assert.deepEqual(followMain(root, { env }), { state: 'no-remote' });
});
