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

test('a list of what the product does that is not complete on the merged files is a fail; a product with none keeps none', () => {
  const list = JSON.stringify({ capabilities: [{ id: 'pay', name: 'pays', anchors: ['pay.js'], tests: ['t/a.test.js'] }], shared: { why: 'the list and the page', anchors: ['README.md', 'util.js', '.delivery/**'] } });
  const w = world({ 't/a.test.js': OK, 'pay.js': '', 'util.js': '', '.delivery/features.json': list });
  w.commit(w.mine, { 'pay.js': 'module.exports = 1;\n' });
  const ok = w.go(['run']);
  assert.equal(ok.code, 0, ok.said);
  // and the push check prints what the change edits, and the shared code, for the builder to read
  assert.match(ok.said, /\ncheck: Map: changed \(1\)\ncheck:   pay: pays\ncheck: Map: shared code changed \(0\): none/);
  w.commit(w.mine, { 'util.js': 'module.exports = 2;\n' });
  assert.match(w.go(['run']).said, /\ncheck: Map: shared code changed \(1\): util\.js/);
  w.commit(w.mine, { 'stray.js': '' });
  const no = w.go(['run']);
  assert.equal(no.code, 1, no.said);
  assert.match(no.said, /nobody claims stray\.js/);
  assert.deepEqual(w.records().find((x) => x.result === 'fail').failed, ['the list of capabilities']);

  // of a file the map cannot judge the push check says the same as the ready gate: here main has it unclaimed too
  const both = world({ 't/a.test.js': OK, 'pay.js': '', 'stray.js': '', 'util.js': '', '.delivery/features.json': list });
  both.commit(both.mine, { 'stray.js': 'module.exports = 1;\n' });
  const told = both.go(['run']);
  assert.equal(told.code, 0, told.said);
  assert.match(told.said, /\ncheck: Map: changed \(0\): cannot tell\ncheck: Map: shared code changed \(0\): cannot tell\ncheck: Map: not judged \(1\): stray\.js \(no feature claims it\)/);

  // a shared brief: words that name a capability's script are told, and words that name none are not judged
  const briefs = list.replace('"util.js"', '"util.js","brief.md"');
  const words = world({ 't/a.test.js': OK, 'pay.js': '', 'util.js': '', 'brief.md': 'Lead.\n', '.delivery/features.json': briefs });
  words.commit(words.mine, { 'brief.md': 'Lead. Be short.\n' });
  assert.match(words.go(['run']).said, /\ncheck: Map: changed \(0\): cannot tell\ncheck: Map: shared code changed \(0\): cannot tell\ncheck: Map: not judged \(1\): brief\.md \(a shared brief/);
  words.commit(words.mine, { 'brief.md': 'Lead. Run pay.js.\n' });
  const named = words.go(['run']).said;
  assert.match(named, /\ncheck: Map: changed \(0\): cannot tell\ncheck: Map: shared code changed \(0\): cannot tell\ncheck: Map: named by the changed words of a brief or a role row, not edited \(1\)\ncheck:   pay: pays/);
  assert.doesNotMatch(named, /not judged/);

  const broken = world({ 't/a.test.js': OK, '.delivery/features.json': '{' });
  broken.commit(broken.mine, { 'a.txt': 'a' });
  const held = broken.go(['run']);
  assert.equal(held.code, 0, held.said);
  assert.match(held.said, /main has the same fault/);
  // the change that breaks it is the one that fails
  const breaks = world({ 't/a.test.js': OK, '.delivery/features.json': list });
  breaks.commit(breaks.mine, { '.delivery/features.json': '{' });
  const r = breaks.go(['run']);
  assert.equal(r.code, 1, r.said);
  assert.match(r.said, /cannot be read/);

  // main moves while the run waits for its turn, and only the two together leave a file unclaimed
  const moved = world({ 't/a.test.js': OK, 'pay.js': '', 's/a.js': '', '.delivery/features.json': list.replace('"pay.js"', '"pay.js","s/**"') });
  moved.commit(moved.mine, { '.delivery/features.json': list.replace('"pay.js"', '"pay.js","s/a.js"') });
  const m = moved.go(['run'], { queue: { take: () => { moved.main({ 's/late.js': '' }); return { release() {} }; } } });
  assert.equal(m.code, 1, m.said);
  assert.match(m.said, /nobody claims s\/late\.js/);

  // the project's list, for a product that carries none, can change while the files do not
  const home = world();
  home.commit(home.mine, { 'stray.js': '' });
  assert.equal(home.go(['run']).code, 0);
  home.put(home.base, { '.delivery/capabilities.json': JSON.stringify({ capabilities: [{ id: 'pay', anchors: ['gone.js'] }] }), '.delivery/product-map.md': '| Feature | State | Since | Proof |\n|---|---|---|---|\n| Pay <!-- cap=pay --> | live | 2026-01-01 | x |\n' });
  const later = home.go(['run']);
  assert.equal(later.code, 1, later.said);
  // the fault of the list itself is main's too; the file the change left unclaimed is its own
  assert.match(later.said, /nobody claims stray\.js/);
  assert.doesNotMatch(later.said, /gone\.js matches nothing/);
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

  // a pass of the same files names what kept the run from ending
  const K2 = K.folderOf(slow.env, `dir:${slow.bare}`);
  K.write(K2, { ...slow.records()[0], command: 'another' });
  slow.who.team.test_command = 'true'; slow.who.team.test_timeout_minutes = 5;
  assert.equal(slow.go(['run']).code, 0);
  assert.match(slow.records()[0].flaky.join(), /stopped after/);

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
  const first = w.go(['run']);
  assert.equal(first.code, 0);
  assert.deepEqual([w.records()[0].result, w.records()[0].ran], ['pass', null]);
  const seen = /no test count was seen in its output, so only the exit code decided/;
  assert.match(w.records()[0].why, seen);
  assert.match(first.said.split('\n').pop(), seen);
  assert.match(w.go(['show']).said, seen);
  assert.match(w.go(['run']).said, /already passed[^]*no test count was seen/);
});

test('a run says which settings of the team\'s test runs were last changed, as a review does, also when nothing is run again', () => {
  const w = world(undefined, { ...TEAM });
  const plan = path.join(w.base, 'plan');
  const set = (t) => w.put(plan, { '.delivery/team/team.json': JSON.stringify({ ...TEAM, ...t }) });
  set({ test_command: 'true' });
  git(plan, 'init', '-q', '-b', 'main'); git(plan, 'add', '-A'); git(plan, 'commit', '-qm', 'one');
  set({});
  git(plan, 'commit', '-qam', 'two');
  set({ test_timeout_minutes: 7 });
  w.who.root = plan;
  Object.assign(w.team, { test_timeout_minutes: 7 });
  w.commit(w.mine, { 'a.txt': 'a' });
  for (const re of [/^check: the test command was last changed on \S+ \(commit [0-9a-f]+ of the plan's repository\): from "true" to "node --test --test-reporter=tap"\ncheck: the time limit of a test run \(test_timeout_minutes\) was changed and that change is not committed in the plan's repository: from "none set" to 7$/m, /already passed/]) {
    const r = w.go(['run']);
    assert.equal(r.code, 0, r.said);
    assert.match(r.said, re);
    assert.equal(r.said.split('\n').filter((l) => / changed /.test(l)).length, 2, r.said);
  }
});

test('the list: a fault main has already holds nothing, a new one fails, a list taken out fails, and curing it is no flaky test', () => {
  const list = JSON.stringify({ capabilities: [{ id: 'pay', name: 'pays', anchors: ['pay.js'], tests: ['t/a.test.js'] }], shared: { why: 'the list and the page', anchors: ['README.md', '.delivery/**'] } });
  const w = world({ 't/a.test.js': OK, 'pay.js': '', 'old.js': '', '.delivery/features.json': list });
  w.commit(w.mine, { 'pay.js': '// x\n' });
  const kept = w.go(['run']);
  assert.equal(kept.code, 0, kept.said);
  assert.match(kept.said, /main has the same fault[^\n]*\(1\); this change adds none/);
  w.commit(w.mine, { 'stray.js': '' });
  const added = w.go(['run']);
  assert.equal(added.code, 1, added.said);
  assert.match(added.said, /nobody claims stray\.js/);
  assert.doesNotMatch(added.said, /nobody claims old\.js/);
  git(w.mine, 'rm', '-q', 'stray.js', '.delivery/features.json');
  git(w.mine, 'commit', '-qm', 'no list');
  const out = w.go(['run']);
  assert.equal(out.code, 1, out.said);
  assert.match(out.said, /takes the product's own list[^\n]*out/);

  // the project's list is mended while the files stay: the fail before is not a test that comes and goes
  const home = world();
  const page = '| Feature | State | Since | Proof |\n|---|---|---|---|\n| Pay <!-- cap=pay --> | live | 2026-01-01 | x |\n';
  const put = (anchors) => home.put(home.base, { '.delivery/capabilities.json': JSON.stringify({ capabilities: [{ id: 'pay', anchors }] }), '.delivery/product-map.md': page });
  home.commit(home.mine, { 'stray.js': '' });
  put(['gone.js']);
  assert.equal(home.go(['run']).code, 1);
  put(['**']);
  const cured = home.go(['run']);
  assert.equal(cured.code, 0, cured.said);
  assert.doesNotMatch(cured.said, /flaky/);
  assert.deepEqual(home.records().pop().flaky, []);
});

test('the list of code no entry names may not grow in a push', () => {
  const list = (unowned) => JSON.stringify({ capabilities: [{ id: 'pay', name: 'pays', anchors: ['pay.js'], tests: ['t/a.test.js'] }], shared: { why: 'the list and the page', anchors: ['util.js', 'README.md', '.delivery/**'] }, unowned });
  const w = world({ 't/a.test.js': OK, 'pay.js': '', 'util.js': 'function a() {}\n', '.delivery/features.json': list(['util.js#a']) });
  w.commit(w.mine, { 'util.js': 'function a() {}\nfunction b() {}\n', '.delivery/features.json': list(['util.js#a', 'util.js#b']) });
  const r = w.go(['run']);
  assert.equal(r.code, 1, r.said);
  assert.match(r.said, /util\.js#b/);
});

test('a failure is recorded at once with the command to run again; a later pass of the same files names it as flaky', () => {
  const w = world();
  // fails the first time it is run anywhere, by a count outside the clone
  const body = `require('node:test')('first', () => { const fs = require('fs'); const f = ${JSON.stringify(path.join(w.base, 'count'))}; fs.appendFileSync(f, 'x'); if (fs.readFileSync(f, 'utf8') === 'x') throw new Error('now and then'); });\n`;
  const head = w.commit(w.mine, { 't/b.test.js': body });
  const no = w.go(['run']);
  assert.equal(no.code, 1, no.said);
  assert.equal(fs.readFileSync(path.join(w.base, 'count'), 'utf8').length, 1, 'run once, not again by itself');
  assert.deepEqual([w.records()[0].result, w.records()[0].failed, w.records()[0].flaky], ['fail', ['first (t/b.test.js)'], []]);
  assert.match(no.said, new RegExp(`failing: first \\(t/b\\.test\\.js\\)[^]*check\\.js run ${head} --in ${w.mine}`));
  // a run that fails otherwise in between does not lose the first failure
  const folder = K.folderOf(w.env, `dir:${w.bare}`);
  K.write(folder, { ...w.records()[0], failed: ['second'], failed_before: w.records()[0].failed });
  const r = w.go(['run']);
  assert.equal(r.code, 0, r.said);
  assert.equal(w.records().length, 1);
  assert.deepEqual([w.records()[0].result, w.records()[0].flaky, w.records()[0].failed], ['pass', ['first (t/b.test.js)', 'second'], []]);
  assert.match(w.go(['show']).said, /flaky: first \(t\/b\.test\.js\); second/);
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
  assert.deepEqual([w.records()[0].result, /set-test-command/.test(w.records()[0].why)], ['cannot', true]);
  const b = world();
  b.commit(b.mine, { 'a.txt': 'a' });
  const spawn = (c, a, o) => (c === 'git' ? spawnSync(c, a, o) : { status: 1, stdout: '', stderr: 'bwrap: No permissions to create a new namespace\n' });
  // it never takes the place of a fail of the same files
  const f = world();
  f.commit(f.mine, { 't/b.test.js': BAD });
  f.go(['run']);
  assert.equal(f.go(['run'], { spawn }).code, 3);
  assert.deepEqual([f.records().length, f.records()[0].result], [1, 'fail']);
  const r = b.go(['run'], { spawn });
  assert.equal(r.code, 3, r.said);
  assert.deepEqual([b.records()[0].result, /bwrap: No permissions/.test(b.records()[0].why)], ['cannot', true]);
});

test('a queue that cannot be kept is the tooling\'s: cannot, with the reason, and no whole run', () => {
  const w = world();
  w.commit(w.mine, { 'a.txt': 'a' });
  let limit = 0;
  assert.equal(w.go(['run'], { queue: { take: (what, o) => { limit = o.limit; return { release() {} }; } } }).code, 0);
  assert.equal(limit, 60 * 60e3, 'the ticket says how long the tests may take');
  w.commit(w.mine, { 'a.txt': 'b' });
  const r = w.go(['run'], { queue: { take: () => { throw new Error('EACCES: permission denied'); } } });
  assert.equal(r.code, 3, r.said);
  assert.deepEqual([w.records()[1].result, /queue.*EACCES/.test(w.records()[1].why)], ['cannot', true]);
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

test('what a test command leaves to whoever makes its seal is run outside it first, within the turn: a failure is a fail, and it is said where it cannot be made', () => {
  const ci = (over = {}) => {
    const c = { outside: 0, suite: 0, leak: 'the seal leaks', say: 'ci: this is Node 1.0.0 and GitHub tests on Node 24: a pass here can still fail there.\\nci: clock now\\n# tests 2\\nci: clock 2027-02-09T12:00:00Z\\n# tests 2', ...over };
    return `const o = process.argv[2] === '--outside'; require('fs').appendFileSync(process.env.HOME + '/ran', (o ? 'outside' : 'suite') + ' '); if (o) require('fs').writeFileSync(process.env.HOME + '/argv', process.argv[3]); console.log(o ? '${c.leak}' : '${c.say}'); process.exit(o ? ${c.outside} : ${c.suite});\n`;
  };
  const FILE = 'p/scripts/testing/ci.js';
  const w = world({ [FILE]: ci() }, { test_command: `node ${FILE}` });
  const env = { ...w.env };
  delete env.DELIVERY_SEAL_ACTIVE;
  const order = [];
  // a seal cannot be made inside this one: its command is run as it is
  const spawn = (c, a, o) => (a.some((x) => String(x).startsWith('--isolate-review=')) ? spawnSync('sh', ['-c', a[a.indexOf('--') + 1]], o) : spawnSync(c, a, o));
  const queue = { take: () => { order.push(ran()); return { release: () => order.push(ran()) }; } };
  const ran = () => { try { return fs.readFileSync(path.join(w.base, 'ran'), 'utf8').trim(); } catch (err) { return ''; } };
  const go = (over = {}) => { fs.rmSync(path.join(w.base, 'ran'), { force: true }); order.length = 0; return w.go(['run'], { env, spawn, queue, ...over }); };
  const last = (head) => w.records().find((r) => r.head === head);
  let head = w.commit(w.mine, { 'a.txt': 'a' });
  let r = go();
  assert.equal(r.code, 0, r.said);
  assert.deepEqual(order, ['', 'outside suite']);
  // the queue finds this part's process where it looks for the runner's
  assert.match(fs.readFileSync(path.join(w.base, 'argv'), 'utf8'), new RegExp(`^--runner-file=${K.folderOf(w.env, `dir:${w.bare}`)}/work/\\d+-\\d+\\.runner$`));
  // another Node than GitHub's is said last, and stays on record
  assert.match(r.said, /check: pass:.*\ncheck: this is Node 1\.0\.0 and GitHub tests on Node 24[^\n]*$/);
  assert.match(last(head).note, /^this is Node 1\.0\.0/);
  assert.match(w.go(['show']).said, /this is Node 1\.0\.0/);
  assert.match(go().said, /already passed[^]*this is Node 1\.0\.0/);
  assert.deepEqual([last(head).result, last(head).ran, last(head).clock], ['pass', 4, 'now, 2027-02-09T12:00:00Z']);

  head = w.commit(w.mine, { [FILE]: ci({ outside: 1 }) });
  r = go();
  assert.equal(r.code, 1, r.said);
  assert.equal(ran(), 'outside', 'the suite is not begun');
  assert.match(last(head).why, /outside its seal.*the seal leaks/);
  head = w.commit(w.mine, { [FILE]: ci({ outside: 2 }) });
  assert.equal(go().code, 1, 'a word it does not know, or a crash, is the change');
  assert.equal(last(head).result, 'fail');
  head = w.commit(w.mine, { [FILE]: ci({ outside: 2, leak: 'seal-check: no tool: a run cannot be sealed on this host' }) });
  assert.equal(go().code, 3);
  assert.deepEqual([last(head).result, /cannot be sealed on this host/.test(last(head).why)], ['cannot', true]);

  // the installed copy names its failures its own way
  const said = ['installed-copy: test "scripts/x.test.js" "it \\\\"works\\\\"" failed', 'installed-copy: test "scripts/x.test.js" "fine" passed', 'installed-copy: no test ran in "scripts/y.test.js"', 'installed-copy: skipped and not on the list: "a" "b"'].join('\\n');
  head = w.commit(w.mine, { [FILE]: ci({ suite: 1, say: said }) });
  assert.equal(go().code, 1);
  assert.deepEqual(last(head).failed, ['it "works" (scripts/x.test.js, in the installed copy)', 'installed copy: no test ran in "scripts/y.test.js"', 'installed copy: skipped and not on the list: "a" "b"']);

  // inside a seal it cannot be made, and an older ci.js, or a file of that name elsewhere, knows no such word
  head = w.commit(w.mine, { [FILE]: ci() , 'b.txt': 'b' });
  assert.equal(go({ env: { ...env, DELIVERY_SEAL_ACTIVE: 'x' } }).code, 0);
  assert.equal(ran(), 'suite');
  assert.match(last(head).why, /left out.*inside a seal/);
  w.commit(w.mine, { [FILE]: ci().replace('--outside', '--other') });
  assert.equal(go().code, 0);
  assert.equal(ran(), 'suite');
});

test('usage: anything else is refused', () => {
  const w = world();
  for (const a of [[], ['go'], ['run', 'x', 'y'], ['run', '--fast'], ['allow']]) assert.equal(w.go(a).code, 2, a.join(' '));
});

// ---- the Node the run is made on (lib/test-node.js) ----
const TN = require('./lib/test-node.js');
const onPulls = (steps) => `on:\n  pull_request:\njobs:\n  t:\n    steps:\n${steps}\n      - run: node --whoami\n`;
// a Node of any version, as far as the run can tell: it says its version, and which one ran the tests
function fakeNode(dir, version) {
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'node'), `#!/bin/sh\n[ "$1" = -p ] && echo '["${version}","${path.join(dir, 'bin', 'node')}"]' || echo "tests on ${version}"\n`, { mode: 0o755 });
}

test('the version is read from the workflow that runs the tests: a value, a list, a matrix, a .nvmrc; else none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
  const at = path.join(dir, '.github', 'workflows');
  fs.mkdirSync(at, { recursive: true });
  const put = (files) => { fs.rmSync(at, { recursive: true }); fs.mkdirSync(at); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(at, f), t); };
  const of = (steps, command = 'npm ci && node --whoami') => { put({ 'a.yml': onPulls(steps) }); return TN.wantedOf(dir, command); };
  for (const v of ["'24'", '24', '"24.x"', 'v24.1.0', '24 # as deployed']) assert.deepEqual(of(`      - with:\n          node-version: ${v}`), [24], v);
  assert.deepEqual(of('      - with:\n          node-version: [20, 22]'), [22, 20]);
  assert.deepEqual(of('        node: [22, "24"]\n      - with:\n          node-version: ${{ matrix.node }}'), [24, 22]);
  assert.deepEqual(of('        node:\n          - 22\n          - 24\n      - with:\n          node-version: ${{ matrix.node }}'), [24, 22]);
  fs.writeFileSync(path.join(dir, '.nvmrc'), 'v24.3.0\n');
  assert.deepEqual(of('      - with:\n          node-version-file: .nvmrc'), [24]);
  for (const v of ['{ node-version: 24 }', '{ cache: npm, node-version: "24" }', '{node-version: [24]}']) assert.deepEqual(of(`      - with: ${v}`), [24], v);
  assert.deepEqual(of('        matrix: { os: [a, b], node: [22, 24] }\n      - with: { node-version: ${{ matrix.node }} }'), [24, 22]);
  assert.deepEqual(of('    strategy: { matrix: { node: [22, 24] } }\n      - with:\n          node-version: ${{ matrix.node }}'), [24, 22]);
  for (const none of ['', '      - with:\n          node-version: lts/*', '      # node-version: 24']) assert.deepEqual(of(none), [], none);
  // the workflow that runs the test command, not another plugin's beside it
  put({ 'a.yml': onPulls('      - with:\n          node-version: 24'), 'b.yml': onPulls('      - with:\n          node-version: 22').replace('node --whoami', 'node other.js') });
  assert.deepEqual([TN.wantedOf(dir, 'node --whoami'), TN.wantedOf(dir, 'npm test')], [[24], [24, 22]]);
  assert.deepEqual(TN.wantedOf(dir, 'cargo test'), [], 'no Node product');
});

test('the tests run on the Node GitHub names: the first in PATH, the plugin\'s own folder, then a version manager\'s', () => {
  const w = world({ '.github/workflows/t.yml': onPulls('      - with:\n          node-version: 98') }, { test_command: 'node --whoami' });
  const folder = K.folderOf(w.env, `dir:${w.bare}`);
  const ranOn = (over) => { w.commit(w.mine, { 'a.txt': String(Math.random()) }); const r = w.go(['run'], over); assert.equal(r.code, 0, r.said); const rec = w.records().pop(); return [fs.readFileSync(path.join(folder, 'log', `${rec.head.slice(0, 12)}.suite.log`), 'utf8').trim().split('\n').pop(), rec.node, rec.note]; };
  const own = path.join(w.base, 'state', 'delivery', 'node');
  fakeNode(path.join(w.base, '.nvm', 'versions', 'node', 'v98.1.0'), '98.1.0');
  assert.deepEqual(ranOn(), ['tests on 98.1.0', { ran: '98.1.0', github: [98], same: true }, null]);
  fakeNode(path.join(own, 'node-v98.2.0-linux-x64'), '98.2.0');
  fakeNode(path.join(own, 'node-v98.10.0-linux-x64'), '98.10.0');
  fakeNode(path.join(own, 'node-v98.11.0-linux-x64'), '97.0.0'); // not what its folder says
  fakeNode(path.join(own, 'node-v99.0.0-linux-x64'), '99.0.0');
  assert.equal(ranOn()[0], 'tests on 98.10.0');
  const first = path.join(w.base, 'first');
  fakeNode(first, '98.0.1');
  assert.equal(ranOn({ env: { ...w.env, PATH: `${path.join(first, 'bin')}${path.delimiter}${w.env.PATH}` } })[0], 'tests on 98.0.1');
});

test('with no such Node the run is made on the one there is, and says so; once there is one, a pass on another does not stand in for it', () => {
  const w = world({ 't/a.test.js': OK, '.github/workflows/t.yml': onPulls('      - with:\n          node-version: 98') });
  w.commit(w.mine, { 'a.txt': 'a' });
  const r = w.go(['run']);
  assert.equal(r.code, 0, r.said);
  const [rec] = w.records();
  assert.deepEqual([rec.result, rec.node], ['pass', { ran: process.versions.node, github: [98], same: false }]);
  const said = r.said.split('\n').pop();
  assert.match(said, new RegExp(`made on Node ${process.versions.node} and GitHub tests on Node 98, so the result there can differ\\. Put a Node 98 .* in ${w.base}/state/delivery/node`));
  assert.match(w.go(['show']).said, /GitHub tests on Node 98/);
  assert.match(w.go(['run']).said, /already passed[^]*GitHub tests on Node 98/);
  w.team.test_command = 'node --whoami';
  K.write(K.folderOf(w.env, `dir:${w.bare}`), { ...rec, command: 'node --whoami' });
  fakeNode(path.join(w.base, 'state', 'delivery', 'node', 'v98.0.0'), '98.0.0');
  const again = w.go(['run']);
  assert.doesNotMatch(again.said, /already passed|can differ/);
  assert.equal(w.records()[0].node.same, true);
  // what failed on the other version alone does not come and go
  K.write(K.folderOf(w.env, `dir:${w.bare}`), { ...rec, result: 'fail', failed: ['broken there'] });
  assert.equal(w.go(['run']).code, 0);
  assert.deepEqual(w.records()[0].flaky, []);
});

test('where GitHub tests on several versions the run says which it was made on; a product that names none is run as before', () => {
  const w = world({ '.github/workflows/t.yml': onPulls('      - with:\n          node-version: [97, 98]') }, { test_command: 'node --whoami' });
  fakeNode(path.join(w.base, '.nvm', 'versions', 'node', 'v97.0.0'), '97.0.0');
  w.commit(w.mine, { 'a.txt': 'a' });
  assert.match(w.go(['run']).said, /check: GitHub also tests on Node 98; this run was made on Node 97\.0\.0 alone\.$/);
  assert.equal(w.records()[0].node.same, true);
  const plain = world();
  plain.commit(plain.mine, { 'a.txt': 'a' });
  plain.go(['run'], { spawn: (c, a, o) => (a[0] === '-p' ? assert.fail('a Node was looked for') : spawnSync(c, a, o)) });
  assert.deepEqual([plain.records()[0].node, plain.records()[0].note], [null, null]);
});

test('a Node is asked for its version without the options of the session; no whole home folder is shown to the sealed run', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-')));
  const home = path.join(base, 'link');
  fs.mkdirSync(path.join(base, 'real'));
  fs.symlinkSync(path.join(base, 'real'), home);
  fakeNode(path.join(base, 'real'), '98.0.0');
  const asked = [];
  const spawn = (c, a, o) => { asked.push(o.env.NODE_OPTIONS); return spawnSync(c, a, o); };
  const env = { HOME: home, NODE_OPTIONS: '--require ./gone.js', PATH: `${path.join(home, 'bin')}${path.delimiter}${process.env.PATH}` };
  const got = TN.pick([98], { env, cwd: base, spawn });
  assert.deepEqual([got.same, got.show, asked], [true, path.join(base, 'real', 'bin'), [undefined]]);
  assert.equal(got.env.NODE_OPTIONS, env.NODE_OPTIONS);
});
