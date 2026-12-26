// scripts/check.test.js — the author's own run before a push: the head merged into the main of now, in a clean clone, with
// what it found on record. Real git and the sealed runner; state, home and product are temporary folders.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const check = require('./check.js');
const K = require('./lib/checks.js');

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const OK = "require('node:test')('fine', () => {});\n";
const BAD = "require('node:test')('broken thing', () => { throw new Error('no'); });\n";
const TEAM = { test_command: 'node --test --test-reporter=tap', test_files_command: 'node --test --test-reporter=tap', test_files: ['**/*.test.js'] };

function world(files = { 't/a.test.js': OK }, team = TEAM) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-')));
  const bare = path.join(base, 'shop.git');
  const seed = path.join(base, 'seed');
  const mine = path.join(base, 'mine');
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  git(base, 'clone', '-q', bare, seed);
  git(seed, 'checkout', '-q', '-B', 'main');
  const put = (dir, set) => { for (const [f, body] of Object.entries(set)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); } };
  const commit = (dir, set, what = 'x') => { put(dir, set); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', what); return git(dir, 'rev-parse', 'HEAD'); };
  const main = (set) => { const sha = commit(seed, set); git(seed, 'push', '-q', 'origin', 'main'); return sha; };
  main({ 'README.md': 'x\n', ...files });
  git(base, 'clone', '-q', bare, mine);
  git(mine, 'checkout', '-qb', 'team/builder-1');
  const env = { ...process.env, HOME: base, XDG_STATE_HOME: path.join(base, 'state') };
  const lines = [];
  const say = (l) => lines.push(String(l));
  const who = { root: base, roleDir: null, instance: 'builder-1', roleId: 'builder', team };
  const go = (argv, over = {}) => { lines.length = 0; const code = check.main(argv, { env, cwd: mine, who, out: say, err: say, ...over }); return { code, said: lines.join('\n') }; };
  const records = () => K.read(K.folderOf(env, `dir:${bare}`));
  return { base, bare, seed, mine, env, who, put, commit, main, go, records, team };
}

test('a head is tested merged into the main of now, and the record says what ran', () => {
  const w = world();
  const head = w.commit(w.mine, { 't/b.test.js': "require('node:test')('sees main', () => { require('fs').readFileSync('late.txt'); });\n" });
  // main moves after the branch was cut, and nobody fetched it here
  const base = w.main({ 'late.txt': 'x' });
  const r = w.go(['run']);
  assert.equal(r.code, 0, r.said);
  const [rec, ...more] = w.records();
  assert.equal(more.length, 0);
  assert.deepEqual([rec.result, rec.head, rec.base, rec.command, rec.ran, rec.failed, rec.by, rec.clock], ['pass', head, base, TEAM.test_command, 2, [], 'builder-1', 'now']);
  git(w.seed, 'fetch', '-q', w.mine, head);
  assert.equal(rec.tree, git(w.seed, 'merge-tree', '--write-tree', base, head));
  assert.ok(Date.parse(rec.at) && rec.seconds >= 0);
  assert.deepEqual(fs.readdirSync(path.join(K.folderOf(w.env, `dir:${w.bare}`), 'work')), [], 'the clone is gone');
  assert.equal(git(w.mine, 'status', '--porcelain'), '');
  // the same merged tree is not run again
  const again = w.go(['run'], { spawn: (c, a, o) => (c === 'git' ? spawnSync(c, a, o) : assert.fail('it ran again')) });
  assert.equal(again.code, 0, again.said);
  assert.match(again.said, /already passed/);
  assert.match(w.go(['show']).said, new RegExp(`pass.*${head.slice(0, 12)}`));
});

test('uncommitted changes are refused, a new file included; another commit can be named', () => {
  const w = world();
  const head = w.commit(w.mine, { 'a.txt': 'a' });
  w.put(w.mine, { 'new.test.js': BAD });
  const r = w.go(['run']);
  assert.equal(r.code, 2);
  assert.match(r.said, /not committed.*new\.test\.js/s);
  assert.equal(w.records().length, 0);
  w.put(w.mine, { 'a.txt': 'b' });
  w.commit(w.mine, {}, 'later');
  assert.equal(w.go(['run', head]).code, 0);
  assert.equal(w.records()[0].head, head);
});

test('a failing test, a run of no test, a timeout and a conflict with main are fails', () => {
  const w = world();
  w.commit(w.mine, { 't/b.test.js': BAD });
  const r = w.go(['run']);
  assert.equal(r.code, 1);
  assert.match(r.said, /broken thing/);
  assert.deepEqual([w.records()[0].result, w.records()[0].failed], ['fail', ['broken thing (t/b.test.js)']]);

  const none = world({}, { test_command: 'echo "# tests 0"' });
  none.commit(none.mine, { 'a.txt': 'a' });
  assert.equal(none.go(['run']).code, 1);
  assert.match(none.records()[0].why, /no test ran/);

  const slow = world({}, { test_command: 'sleep 30', test_timeout_minutes: 0.02 });
  slow.commit(slow.mine, { 'a.txt': 'a' });
  assert.equal(slow.go(['run']).code, 1);
  assert.deepEqual([slow.records()[0].result, /stopped after/.test(slow.records()[0].why)], ['fail', true]);

  const clash = world();
  const head = clash.commit(clash.mine, { 'README.md': 'mine\n' });
  clash.main({ 'README.md': 'theirs\n' });
  assert.equal(clash.go(['run']).code, 1);
  assert.deepEqual([clash.records()[0].head, clash.records()[0].result], [head, 'fail']);
  assert.match(clash.records()[0].why, /conflict.*README\.md/);
});

test('a runner whose count cannot be read passes on its exit code, and the record says so', () => {
  const w = world({}, { test_command: 'echo fine' });
  w.commit(w.mine, { 'a.txt': 'a' });
  assert.equal(w.go(['run']).code, 0);
  assert.deepEqual([w.records()[0].result, w.records()[0].ran], ['pass', null]);
  assert.match(w.records()[0].why, /could not be read/);
});

test('a test that fails once counts as flaky only after a second whole run that passes; until then nothing says the rest ran', () => {
  const w = world();
  // fails the first time it is run anywhere, by a mark outside the clone
  const once = (name) => `require('node:test')('${name}', () => { const fs = require('fs'); const f = ${JSON.stringify(path.join(w.base, name))}; if (!fs.existsSync(f)) { fs.writeFileSync(f, ''); throw new Error('first time'); } });\n`;
  w.commit(w.mine, { 't/b.test.js': once('once') });
  const r = w.go(['run']);
  assert.equal(r.code, 0, r.said);
  assert.deepEqual([w.records()[0].result, w.records()[0].flaky, w.records()[0].failed, w.records()[0].ran], ['pass', ['once (t/b.test.js)'], [], 2]);

  // the unit tests stop the chain before the integration tests, which are broken
  const chain = { ...TEAM, test_command: 'node --test --test-reporter=tap unit/*.test.js && node --test --test-reporter=tap late/*.test.js' };
  const u = world({ 'late/x.test.js': BAD }, chain);
  u.commit(u.mine, { 'unit/a.test.js': once('chained') });
  const no = u.go(['run']);
  assert.equal(no.code, 1, no.said);
  assert.equal(u.records()[0].result, 'fail');
  assert.match(u.records()[0].failed.join(), /broken thing/);
});

test('a failure that main has too blocks like any other, and the message names the way out', () => {
  const w = world({ 't/a.test.js': OK, 't/old.test.js': BAD });
  const head = w.commit(w.mine, { 'a.txt': 'a' });
  const r = w.go(['run']);
  assert.equal(r.code, 1, r.said);
  assert.deepEqual(w.records()[0].failed, ['broken thing (t/old.test.js)']);
  assert.match(r.said, new RegExp(`not this change.*Delivery Manager.*check\\.js allow ${head} --reason`));
});

test('where the tooling cannot run the record says cannot: no command, no sandbox', () => {
  const w = world({}, {});
  w.commit(w.mine, { 'a.txt': 'a' });
  assert.equal(w.go(['run']).code, 3);
  assert.deepEqual([w.records()[0].result, /test_command/.test(w.records()[0].why)], ['cannot', true]);
  const b = world();
  b.commit(b.mine, { 'a.txt': 'a' });
  const spawn = (c, a, o) => (c === 'git' ? spawnSync(c, a, o) : { status: 1, stdout: '', stderr: 'bwrap: No permissions to create a new namespace\n' });
  const r = b.go(['run'], { spawn });
  assert.equal(r.code, 3, r.said);
  assert.deepEqual([b.records()[0].result, /bwrap: No permissions/.test(b.records()[0].why)], ['cannot', true]);
});

test('a queue that cannot be kept is the tooling\'s: cannot, with the reason, and no whole run', () => {
  const w = world();
  w.commit(w.mine, { 'a.txt': 'a' });
  const r = w.go(['run'], { queue: { take: () => { throw new Error('EACCES: permission denied'); } } });
  assert.equal(r.code, 3, r.said);
  assert.deepEqual([w.records()[0].result, /queue.*EACCES/.test(w.records()[0].why)], ['cannot', true]);
});

test('files that passed, failed with another main and are back count again, newest of all', () => {
  const w = world();
  const head = w.commit(w.mine, { 't/b.test.js': "require('node:test')('main is fine', () => { if (require('fs').existsSync('broken.txt')) throw new Error('no'); });\n" });
  assert.equal(w.go(['run']).code, 0);
  w.main({ 'broken.txt': 'x' });
  assert.equal(w.go(['run']).code, 1);
  git(w.seed, 'revert', '--no-edit', 'HEAD'); git(w.seed, 'push', '-q', 'origin', 'main');
  assert.equal(w.go(['run']).code, 0);
  assert.equal(K.find(w.records(), head).result, 'pass');
});

test('the clone of a run that was killed stays while its tests still run, and goes after', () => {
  const w = world();
  w.commit(w.mine, { 'a.txt': 'a' });
  const work = path.join(K.folderOf(w.env, `dir:${w.bare}`), 'work');
  const left = path.join(work, '4194311-1');
  fs.mkdirSync(left, { recursive: true });
  const { startOf } = require('./lib/run-queue.js');
  fs.writeFileSync(`${left}.runner`, JSON.stringify({ pid: process.pid, start: startOf(process.pid) }));
  assert.equal(w.go(['run']).code, 0);
  assert.ok(fs.existsSync(left));
  fs.writeFileSync(`${left}.runner`, JSON.stringify({ pid: process.pid, start: 'another' }));
  w.commit(w.mine, { 'a.txt': 'b' });
  assert.equal(w.go(['run']).code, 0);
  assert.deepEqual(fs.readdirSync(work), []);
});

test('the first check of a product whose tests read documents outside docs says how to name them, once', () => {
  const files = { 't/a.test.js': "require('node:test')('reads', () => { require('fs').readFileSync('prompts/hello.md'); });\n", 'prompts/hello.md': 'x\n' };
  const w = world(files);
  w.commit(w.mine, { 'a.txt': 'a' });
  assert.match(w.go(['run']).said, /hello\.md.*Delivery Manager.*team-role\.js set-tested-docs/);
  w.commit(w.mine, { 'a.txt': 'b' });
  assert.doesNotMatch(w.go(['run']).said, /set-tested-docs/);
  for (const [f, team] of [[files, { ...TEAM, tested_docs: [] }], [{ 't/a.test.js': files['t/a.test.js'].replace('prompts', 'docs'), 'docs/hello.md': 'x\n' }, TEAM]]) {
    const q = world(f, team);
    q.commit(q.mine, { 'a.txt': 'a' });
    assert.doesNotMatch(q.go(['run']).said, /set-tested-docs/);
  }
});

test('the checks that always run and those of the features the change reaches come first, before the queue', () => {
  const features = { features: [
    { id: 'rules', always: true, check: 'test ! -f forbidden.txt' },
    { id: 'pay', anchors: ['src/pay.js'], check: 'test -f src/pay.js' },
    { id: 'idle', anchors: ['src/idle.js'], check: 'exit 9' }] };
  const w = world({ 't/a.test.js': OK, 'src/pay.js': '', 'src/idle.js': '', '.delivery/features.json': JSON.stringify(features) });
  w.commit(w.mine, { 'src/pay.js': '// x\n' });
  const order = [];
  const queue = { take: () => { order.push('queue'); return { release: () => order.push('released') }; } };
  const seen = (r) => [r.said.indexOf('rules'), r.said.indexOf('pay'), r.said.indexOf('idle')];
  const r = w.go(['run'], { queue });
  assert.equal(r.code, 0, r.said);
  assert.ok(seen(r)[0] >= 0 && seen(r)[1] > seen(r)[0] && seen(r)[2] === -1, r.said);
  assert.deepEqual(order, ['queue', 'released']);
  w.commit(w.mine, { 'forbidden.txt': 'x' });
  order.length = 0;
  const no = w.go(['run'], { queue });
  assert.equal(no.code, 1);
  assert.deepEqual(order, [], 'it failed before it asked for a turn');
  assert.deepEqual(w.records().find((x) => x.result === 'fail').failed, ['rules']);
});

test('a change that reaches many features leaves their checks to the whole suite; the rules that always run still come first', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const features = { features: [{ id: 'rules', always: true, check: 'true' }, ...ids.map((id) => ({ id, anchors: ['src/all.js'], check: 'exit 9' }))] };
  const w = world({ 't/a.test.js': OK, 'src/all.js': '', '.delivery/features.json': JSON.stringify(features) });
  w.commit(w.mine, { 'src/all.js': '// x\n' });
  const r = w.go(['run']);
  assert.equal(r.code, 0, r.said);
  assert.match(r.said, /reaches 4 features.*\n.*rules: pass/);
});

test('only the Delivery Manager allows a head without a pass, with a reason, and it is listed', () => {
  const w = world();
  const head = w.commit(w.mine, { 'a.txt': 'a' });
  const dm = { ...w.who, instance: 'delivery-lead', roleId: 'delivery-lead' };
  assert.equal(w.go(['allow', head, '--reason', 'the runner is broken']).code, 2);
  assert.equal(w.go(['allow', head], { who: dm }).code, 2, 'no reason');
  assert.equal(w.go(['allow', head.slice(0, 9), '--reason', 'x'], { who: dm }).code, 2, 'not a full sha');
  assert.equal(K.allowed(K.folderOf(w.env, `dir:${w.bare}`), head), null);
  assert.equal(w.go(['allow', head, '--reason', 'the runner is broken'], { who: dm }).code, 0);
  assert.equal(K.allowed(K.folderOf(w.env, `dir:${w.bare}`), head).reason, 'the runner is broken');
  assert.match(w.go(['show']).said, new RegExp(`allowed.*${head.slice(0, 12)}.*the runner is broken`));
});

test('usage: anything else is refused', () => {
  const w = world();
  for (const a of [[], ['go'], ['run', 'x', 'y'], ['run', '--fast'], ['allow']]) assert.equal(w.go(a).code, 2, a.join(' '));
});
