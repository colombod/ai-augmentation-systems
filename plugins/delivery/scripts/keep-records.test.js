// scripts/keep-records.test.js — a tracked record a tool writes into the shared project folder is committed with it, that
// file alone. Where the project has no remote the role clones push into that folder, and git refuses the push of every
// role while a tracked file there is modified (dogfood run 2, finding 1).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeProject, storyBead, memBd } = require('./testing/gate-fixture.js');
const { keep } = require('./lib/publish-records.js');
const W = require('./lib/warnings.js');

const WHO = ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
const run = (cwd, ...args) => spawnSync('git', [...WHO, ...args], { cwd, encoding: 'utf8' });
const git = (cwd, ...args) => { const r = run(cwd, ...args); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
// a shared project folder as start.js leaves it, and one role's clone of it; no remote unless asked
function folder({ origin = false, identity = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-'));
  const root = path.join(base, 'example');
  fs.renameSync(makeProject(), root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'receive.denyCurrentBranch', 'updateInstead');
  if (identity) { git(root, 'config', 'user.name', 'T'); git(root, 'config', 'user.email', 't@example.com'); }
  for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(root, f), 'one\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'start');
  if (origin) { git(base, 'init', '-q', '--bare', '-b', 'main', 'o.git'); git(root, 'remote', 'add', 'origin', path.join(base, 'o.git')); git(root, 'push', '-q', 'origin', 'main'); }
  const clone = path.join(base, 'role', 'project');
  git(base, 'clone', '-q', root, clone);
  return { base, root, clone };
}
const modified = (root) => git(root, 'status', '--porcelain', '--untracked-files=no');
const last = (root) => git(root, 'show', '--name-only', '--format=', 'HEAD').split('\n');
// the role's own work, pushed into the shared folder after taking in what is there
const pushes = (clone) => {
  fs.appendFileSync(path.join(clone, 'plan.md'), 'x\n');
  git(clone, 'add', '-A'); git(clone, 'commit', '-qm', 'plan'); git(clone, 'pull', '-q', '--rebase');
  return run(clone, 'push', 'origin', 'HEAD:main');
};

test('every tracked record a tool writes in the shared folder is committed, and a role can still push there', async () => {
  const { root, clone } = folder();
  const by = { instance: 'delivery-lead' };
  const team = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
  let wave = 0;
  const steps = {
    '.delivery/warnings/delivery-lead.ndjson': () => W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', ...by }),
    '.delivery/evidence/ex-1.ndjson': () => require('./lib/gates.js').appendEvidence(root, 'ex-1', { type: 'row', criterion: 1, result: 'pass' }),
    '.delivery/team/denylist.txt': () => require('./materialise.js').writeDenylist(root, ['a phrase of the plan']),
    '.delivery/waves.ndjson': () => { const n = ++wave; const bd = memBd([{ id: 'ex-9', title: 'x', status: 'closed', labels: ['story', 'state-cut'], metadata: { area: 'import', wave: n } }]); const c = require('./wave.js').main(['close', 'import', String(n)], { who: { root, team, roleId: 'delivery-lead', instance: 'delivery-lead' }, bd }); assert.equal(c.code, 0, c.out); },
    '.delivery/goal.json': () => assert.ok(require('./lib/goal.js').commitOnce(root, 'note', { record: 'dec-1' }).ok),
  };
  steps['.delivery/andon/delivery-lead.ndjson'] = () => require('./lib/andon.js').append(root, { type: 'ci', result: 'red' }, 'delivery-lead');
  steps['.delivery/owner-queue/delivery-lead.ndjson'] = () => assert.ok(require('./lib/owner-queue.js').add(root, { kind: 'signin', what: 'Sign in to the provider', where: 'the browser', steps: 'open the page and sign in' }, by).ok);
  steps['.delivery/plans/2026-12-01.ndjson'] = () => { const DP = require('./lib/daily-plan.js'); DP.record(root, DP.facts(root, { bd: memBd([]), team, budget: { set: false }, ci: { red: false }, now: '2026-12-01T08:00:00Z' }), { now: '2026-12-01T08:00:00Z' }); };
  const story = storyBead();
  steps[`.delivery/reality-checks/${story.id}.json`] = () => require('./reality-check.js').writeScript(root, story, require('./lib/gate-context.js').gateInputs(root, story, {}), { at: '2026-12-01T00:00:00Z', by: 'delivery-lead' });
  for (const [file, write] of Object.entries(steps)) {
    // twice where it can be: the first write adds the file, the next modifies a tracked one
    for (const time of ['first', 'second']) {
      const before = git(root, 'rev-parse', 'HEAD');
      if (time === 'second') { if (/warnings/.test(file)) { W.record(root, { kind: 'probe', bead: 'ex-2', detail: 'none', ...by }); } else if (/\.ndjson$/.test(file)) write(); else continue; } else write();
      assert.notEqual(git(root, 'rev-parse', 'HEAD'), before, `${file}: ${time} write`);
      assert.deepEqual(last(root), [file], `${file}: ${time} write, that file alone`);
      assert.equal(modified(root), '', file);
    }
  }
  const p = pushes(clone);
  assert.equal(p.status, 0, p.stderr);
});

test('an acknowledged and a resolved warning are committed too', () => {
  const { root } = folder();
  const w = W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', instance: 'delivery-lead' });
  assert.ok(W.ack(root, { id: w.id, reason: 'fixed', by: 'delivery-lead', instance: 'delivery-lead' }).ok);
  const kept = () => git(root, 'show', 'HEAD:.delivery/warnings/delivery-lead.ndjson').split('\n').map((l) => JSON.parse(l).type);
  assert.deepEqual(kept(), ['warning', 'ack']);
  W.record(root, { kind: 'probe', bead: 'ex-2', detail: 'no probe', instance: 'delivery-lead' });
  assert.equal(W.resolve(root, { bead: 'ex-2', kinds: ['probe'], by: 'delivery-lead', instance: 'delivery-lead', reason: 'fixed' }).length, 1);
  assert.deepEqual(kept(), ['warning', 'ack', 'warning', 'ack']);
});

test('whatever else is staged, modified or new in the folder stays as it was, and no hook of the folder adds to the commit', () => {
  const { root } = folder();
  fs.writeFileSync(path.join(root, 'a.txt'), 'two\n'); git(root, 'add', 'a.txt');
  fs.writeFileSync(path.join(root, 'b.txt'), 'two\n');
  fs.writeFileSync(path.join(root, 'new.txt'), 'new\n');
  const hook = path.join(root, '.git', 'hooks', 'pre-commit'); // as beads' own does with its export
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\ngit add new.txt\n', { mode: 0o755 });
  const before = git(root, 'status', '--porcelain');
  W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', instance: 'delivery-lead' });
  assert.deepEqual(last(root), ['.delivery/warnings/delivery-lead.ndjson']);
  assert.equal(git(root, 'status', '--porcelain'), before);
  assert.match(before, /^M {2}a\.txt$/m);
});

test('a commit that fails loses no record, throws nothing and leaves nothing staged; the next write carries it', () => {
  const { root } = folder();
  const file = '.delivery/warnings/delivery-lead.ndjson';
  const lock = path.join(root, '.git', 'index.lock'); // another git at work, or one that died
  fs.writeFileSync(lock, '');
  assert.ok(W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'one', instance: 'delivery-lead' }));
  assert.equal(W.list(root).length, 1);
  fs.rmSync(lock);
  assert.equal(git(root, 'log', '--format=%s').split('\n').length, 1, 'nothing was committed');
  assert.equal(git(root, 'status', '--porcelain', '--', file).slice(0, 2), '??');
  W.record(root, { kind: 'probe', bead: 'ex-2', detail: 'two', instance: 'delivery-lead' });
  assert.equal(git(root, 'show', `HEAD:${file}`).split('\n').length, 2);
  // no identity to commit with: said, not thrown, and what it staged is taken back
  const other = folder({ identity: false });
  fs.writeFileSync(path.join(other.root, 'c.txt'), 'c\n');
  const env = { PATH: process.env.PATH, HOME: other.base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.useConfigOnly', GIT_CONFIG_VALUE_0: 'true' };
  const r = keep(other.root, ['c.txt'], { env });
  assert.equal(r.ok, false);
  assert.match(r.reason, /git commit failed/);
  assert.equal(git(other.root, 'status', '--porcelain', '--', 'c.txt'), '?? c.txt');
});

test('a folder with a remote, one that is no git checkout, and a detached one are left as they were', () => {
  // with a remote the roles push there, and a commit nobody pushes would keep the folder from following it
  const { root } = folder({ origin: true });
  W.record(root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', instance: 'delivery-lead' });
  assert.equal(git(root, 'rev-parse', 'HEAD'), git(root, 'rev-parse', 'origin/main'));
  assert.deepEqual(keep(makeProject(), ['x']), { ok: true, skipped: true });
  const d = folder();
  git(d.root, 'checkout', '-q', '--detach');
  W.record(d.root, { kind: 'probe', bead: 'ex-1', detail: 'no probe', instance: 'delivery-lead' });
  assert.equal(git(d.root, 'rev-parse', 'HEAD'), git(d.root, 'rev-parse', 'main'));
});
