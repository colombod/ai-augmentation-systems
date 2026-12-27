// scripts/review-run.test.js — the reviewer's one runner: the product's own test command, in any
// language, only inside review/, with the role's variables cleared.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { main } = require('./review-run.js');
const { testCommandOf } = require('./lib/test-command.js');

function repo(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-'));
  for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), body); }
  return d;
}

test('test command: one per ecosystem, from the repository\'s own build files', () => {
  const cases = [
    [{ 'App.sln': '' }, 'dotnet test'],
    [{ 'src/x.csproj': '', 'Api.csproj': '' }, 'dotnet test'],
    [{ 'Cargo.toml': '' }, 'cargo test'],
    [{ 'go.mod': '' }, 'go test ./...'],
    [{ 'pom.xml': '' }, 'mvn test'],
    [{ 'pom.xml': '', mvnw: '' }, './mvnw test'],
    [{ Gemfile: '' }, 'bundle install && bundle exec rake test'],
    [{ 'package.json': '{"scripts":{"test":"jest"}}', 'package-lock.json': '{}' }, 'npm ci && npm test'],
    [{ 'package.json': '{"scripts":{"test":"vitest"}}', 'bun.lock': '' }, 'bun install --frozen-lockfile && bun run test'],
    [{ 'CMakeLists.txt': '' }, 'cmake -S . -B build && cmake --build build && ctest --test-dir build --no-tests=error'],
    [{ 'build.gradle.kts': '', gradlew: '' }, './gradlew test'],
    [{ 'build.sbt': '' }, 'sbt test'],
    [{ 'pyproject.toml': '' }, 'python -m pip install -e . && python -m pytest'],
    [{ 'pyproject.toml': '', 'poetry.lock': '' }, 'poetry install && poetry run pytest'],
    [{ 'setup.cfg': '', 'requirements.txt': '' }, 'python -m pip install -r requirements.txt && python -m pytest'],
    [{ 'pyproject.toml': '', 'uv.lock': '' }, 'uv run pytest'],
    [{ 'tox.ini': '' }, 'tox'],
    [{ Gemfile: '', '.rspec': '' }, 'bundle install && bundle exec rspec'],
    [{ 'mix.exs': '' }, 'mix deps.get && mix test'],
    [{ 'composer.json': '{"scripts":{"test":"phpunit"}}' }, 'composer install && composer test'],
    [{ 'Package.swift': '' }, 'swift test'],
    [{ 'pubspec.yaml': 'dependencies:\n  flutter:\n    sdk: flutter\n' }, 'flutter pub get && flutter test'],
    [{ 'stack.yaml': '' }, 'stack test'],
    [{ 'build.zig': '' }, 'zig build test'],
    [{ 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': '' }, 'pnpm install --frozen-lockfile && pnpm test'],
    [{ 'deno.json': '{}' }, 'deno test'],
    [{ Makefile: 'test:\n\techo ok\n' }, 'make test'],
    // a Makefile test target is the project's own entry point (build tags, integration setup): it wins
    [{ 'go.mod': '', Makefile: 'test:\n\tgo test -tags integration ./...\n' }, 'make test'],
    // a polyglot repository with a make test target: the project's own entry point wins
    [{ 'go.mod': '', 'package.json': '{"scripts":{"test":"jest"}}', Makefile: 'build:\n\ttrue\ntest: build\n\tgo test ./...\n' }, 'make test'],
  ];
  for (const [files, want] of cases) assert.equal(testCommandOf(repo(files), null, { platform: 'linux' }).command, want, JSON.stringify(files));
  // Windows runs the wrappers' .cmd and .bat
  assert.equal(testCommandOf(repo({ 'pom.xml': '', mvnw: '' }), null, { platform: 'win32' }).command, 'mvnw.cmd test');
  assert.equal(testCommandOf(repo({ 'build.gradle': '', gradlew: '' }), null, { platform: 'win32' }).command, 'gradlew.bat test');
});

test('test command: the owner\'s test_command wins; several setups without one is refused, never guessed', () => {
  const d = repo({ 'go.mod': '', 'Cargo.toml': '' });
  const t = testCommandOf(d, null);
  assert.match(t.problem, /several test setups found \(Rust: cargo test; Go: go test \.\/\.\.\.\)/);
  assert.equal(testCommandOf(d, { test_command: 'make ci' }).command, 'make ci');
  assert.equal(testCommandOf(d, { test_command: 'make ci' }).source, 'team.json test_command');
  assert.match(testCommandOf(repo({ 'README.md': '' }), null).problem, /no test setup found/);
  // a package.json with no test script is not a test setup
  assert.match(testCommandOf(repo({ 'package.json': '{"name":"x"}' }), null).problem, /no test setup/);
});

const G = (cwd, ...a) => require('child_process').execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

// a product repository with two commits, and a role directory whose team names it
function setup(makefile = 'test:\n\t@echo "role=$${DELIVERY_ROLE:-unset}" > result.txt\n') {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-src-'));
  G(src, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(src, 'Makefile'), makefile);
  fs.writeFileSync(path.join(src, 'a.txt'), 'one\n');
  G(src, 'add', '-A'); G(src, 'commit', '-q', '-m', 'one');
  const first = G(src, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(src, 'a.txt'), 'two\n');
  G(src, 'commit', '-qam', 'two');
  const second = G(src, 'rev-parse', 'HEAD');
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-role-'));
  return { src, first, second, roleDir, team: { product_url: src } };
}
const capture = () => { const lines = []; return { lines, out: (l) => lines.push(String(l)), err: (l) => lines.push(String(l)) }; };

test('review-run checkout: clones the product into review/pr-<n> at exactly the head, and a second checkout undoes local edits', () => {
  const { roleDir, team, first, second } = setup();
  const c = capture();
  assert.equal(main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, ...c }), 0, c.lines.join('\n'));
  const clone = path.join(roleDir, 'review', 'pr-7');
  assert.equal(G(clone, 'rev-parse', 'HEAD'), first);
  assert.equal(fs.readFileSync(path.join(clone, 'a.txt'), 'utf8'), 'one\n');
  assert.match(c.lines.join('\n'), new RegExp(`review/pr-7 at ${first} .*clean`));
  // a mutation and a stray file, undone by checking out again (the second head)
  fs.writeFileSync(path.join(clone, 'a.txt'), 'mutated\n');
  fs.writeFileSync(path.join(clone, 'stray.txt'), 'x');
  assert.equal(main(['checkout', '7', second], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 0);
  assert.equal(fs.readFileSync(path.join(clone, 'a.txt'), 'utf8'), 'two\n');
  assert.ok(!fs.existsSync(path.join(clone, 'stray.txt')));
});

test('review-run test: runs the project command in the clone with the role variables cleared, and returns its exit code', () => {
  const { roleDir, team, first } = setup();
  main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, ...capture() });
  const c = capture();
  const code = main(['test', '7'], { env: { ...process.env, DELIVERY_ROLE: 'delivery-lead', GIT_DIR: '/elsewhere' }, cwd: roleDir, roleDir, team, ...c });
  assert.equal(code, 0, c.lines.join('\n'));
  assert.equal(fs.readFileSync(path.join(roleDir, 'review', 'pr-7', 'result.txt'), 'utf8').trim(), 'role=unset');
  assert.match(c.lines[0], new RegExp(`^review-run: make test \\(detected: Makefile test target\\) in review/pr-7 at ${first}$`));
  assert.match(c.lines[c.lines.length - 1], /^review-run: exit 0 after \d+s$/);
  // git variables that would point a test's git at another repository are cleared too
  assert.equal(main(['test', '7'], { env: { ...process.env, GIT_DIR: '/elsewhere', GIT_WORK_TREE: '/elsewhere' }, cwd: roleDir, roleDir, team: { ...team, test_command: 'test -z "$GIT_DIR$GIT_WORK_TREE"' }, ...capture() }), 0);
  const failing = capture();
  assert.equal(main(['test', '7'], { env: process.env, cwd: roleDir, roleDir, team: { ...team, test_command: 'exit 3' }, ...failing }), 3);
  assert.match(failing.lines.join('\n'), /review-run: exit 3/);
  // the product's suite runs through the sealed runner (Copilot on #117): a temp dir of its own,
  // gone when the run ends
  if (process.platform !== 'win32') {
    assert.equal(main(['test', '7'], { env: process.env, cwd: roleDir, roleDir, team: { ...team, test_command: 'echo "$TMPDIR" > tmpdir.txt' }, ...capture() }), 0);
    const tmp = fs.readFileSync(path.join(roleDir, 'review', 'pr-7', 'tmpdir.txt'), 'utf8').trim();
    assert.match(tmp, /delivery-tests-/, 'the run\'s own temp dir');
    assert.ok(!fs.existsSync(tmp), 'removed at the end');
  }
});

// the fourth review: a tag named like an abbreviated head checked out other code under that head
test('review-run checkout: only a full head; a tag named like the head does not redirect it', () => {
  const { roleDir, team, src, first, second } = setup();
  G(src, 'tag', first.slice(0, 7), second);
  G(src, 'tag', first, second);
  const c = capture();
  assert.equal(main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, ...c }), 0, c.lines.join('\n'));
  assert.equal(G(path.join(roleDir, 'review', 'pr-7'), 'rev-parse', 'HEAD'), first);
  assert.equal(main(['checkout', '7', first.slice(0, 7)], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 2);
  // and whatever git does, a clone that does not end at the head is refused, never reported clean
  const lying = (cmd, args, opts) => (args.includes('rev-parse') ? { status: 0, stdout: `${second}\n` } : require('child_process').spawnSync(cmd, args, opts));
  const l = capture();
  assert.equal(main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, spawn: lying, ...l }), 1);
  assert.match(l.lines.join('\n'), new RegExp(`refused: the clone is at ${second}, not ${first}`));
});

test('review-run: a fake bare repository planted in the clone cannot point its git outside review/', () => {
  const { roleDir, team, first } = setup();
  assert.equal(main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 0);
  const victim = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-victim-'));
  fs.writeFileSync(path.join(victim, 'important.txt'), 'keep');
  // the reviewer may edit files in its clone: it plants a bare repository whose work tree is the victim
  const clone = path.join(roleDir, 'review', 'pr-7');
  fs.mkdirSync(path.join(clone, 'objects'), { recursive: true });
  fs.mkdirSync(path.join(clone, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(clone, 'config'), `[core]\n\tbare = false\n\tworktree = ${victim}\n`);
  assert.equal(main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 0);
  assert.equal(fs.readFileSync(path.join(victim, 'important.txt'), 'utf8'), 'keep');
  // and a clone whose .git was replaced by a file or symlink is refused, not used
  fs.rmSync(path.join(clone, '.git'), { recursive: true, force: true });
  fs.symlinkSync(victim, path.join(clone, '.git'));
  const c = capture();
  assert.equal(main(['test', '7'], { env: process.env, cwd: roleDir, roleDir, team: { ...team, test_command: 'true' }, ...c }), 2);
  assert.match(c.lines.join('\n'), /holds no clone/);
});

test('review-run: refuses anything but its two forms; a missing clone or product and an unknown setup say how to fix them', () => {
  const { roleDir, team } = setup();
  const spawn = () => { throw new Error('must not run'); };
  for (const argv of [[], ['test'], ['test', '0'], ['test', '7', 'x'], ['test', '../7'], ['checkout', '7'], ['checkout', '7', 'HEAD'], ['checkout', '7', 'abc1234', 'x'], ['checkout', '-7', 'abc1234'], ['checkout', '7', 'abc1234'], ['checkout', '7', 'a'.repeat(39)], ['install', '7'], ['--help']]) {
    assert.equal(main(argv, { env: {}, cwd: roleDir, roleDir, team, spawn, ...capture() }), 2, argv.join(' '));
  }
  const c = capture();
  assert.equal(main(['test', '7'], { env: {}, cwd: roleDir, roleDir, team, spawn, ...c }), 2);
  assert.match(c.lines.join('\n'), /no clone yet\. Run: review-run\.js checkout 7 <head sha>/);
  const u = capture();
  assert.equal(main(['checkout', '7', 'a'.repeat(40)], { env: {}, cwd: path.join(os.tmpdir()), roleDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rr-none-')), team: {}, spawn, ...u }), 2);
  assert.match(u.lines.join('\n'), /product repository is not known/);
  // a repository with no test setup, after a real checkout
  const bare = setup('');
  fs.rmSync(path.join(bare.src, 'Makefile'));
  G(bare.src, 'commit', '-qam', 'no makefile');
  main(['checkout', '8', G(bare.src, 'rev-parse', 'HEAD')], { env: process.env, cwd: bare.roleDir, roleDir: bare.roleDir, team: bare.team, ...capture() });
  const n = capture();
  assert.equal(main(['test', '8'], { env: process.env, cwd: bare.roleDir, roleDir: bare.roleDir, team: bare.team, ...n }), 2);
  assert.match(n.lines.join('\n'), /no test setup found[\s\S]*team-role\.js set-test-command '<command>'/);
});

// rv-220 (3): the review runner clears a role's variables by prefix, as the sealed runner does, so the
// Windows path (which runs the product's command without the sealed runner) sees no BD_ variable either
test('review-run cleanEnv clears every DELIVERY_, BEADS_ and BD_ variable, keeps the seal marker and the rest', () => {
  const { cleanEnv } = require('./review-run.js');
  const out = cleanEnv({ PATH: '/bin', DELIVERY_ROLE: 'x', BEADS_ACTOR: 'a', BD_ACTOR: 'a', BD_NON_INTERACTIVE: '1', BD_ANY_NEW: 'z', DELIVERY_SEAL_ACTIVE: 't', BDX: 'kept', GIT_DIR: '/r' });
  assert.deepEqual(Object.keys(out).sort(), ['BDX', 'DELIVERY_SEAL_ACTIVE', 'PATH']);
});

test('review-run asks to keep the network for a product command, says when it does not, and team.json cannot ask for it', () => {
  const { keepsNetwork } = require('./review-run.js');
  assert.equal(keepsNetwork('npm ci && npm test'), true);
  assert.equal(keepsNetwork('node tools/scripts/testing/run-tests.js'), false);
  assert.equal(keepsNetwork('node tools/scripts/testing/ci.js'), false);
  const { roleDir, team, first } = setup();
  main(['checkout', '7', first], { env: process.env, cwd: roleDir, roleDir, team, ...capture() });
  const runs = [];
  const spawn = (cmd, args, o) => (cmd === 'git' ? require('child_process').spawnSync(cmd, args, o) : (runs.push(args), { status: 0 }));
  const product = capture();
  assert.equal(main(['test', '7'], { env: process.env, cwd: roleDir, roleDir, team: { ...team, test_command: 'npm test' }, spawn, ...product, platform: 'linux' }), 0);
  assert.deepEqual(runs[0].slice(1), [`--isolate-review=${path.join(fs.realpathSync(roleDir), 'review', 'pr-7')}`, '--keep-network-for-review', '--', 'npm test']);
  assert.doesNotMatch(product.lines.join('\n'), /network is not kept/);
  const own = capture();
  assert.equal(main(['test', '7'], { env: { ...process.env, DELIVERY_TEST_KEEP_NETWORK: '1' }, cwd: roleDir, roleDir, team: { ...team, keep_network: true, test_command: 'node x/run-tests.js' }, spawn, ...own, platform: 'linux' }), 0);
  assert.deepEqual(runs[1].slice(2), ['--', 'node x/run-tests.js']);
  assert.match(own.lines.join('\n'), /the network is not kept for this run: its command names this plugin's test runner/);
});

test('review-run test: a whole run takes its turn on this host and gives it back; named files and a run inside a seal take none', () => {
  const { roleDir, team, first } = setup();
  const env = { ...process.env };
  delete env.DELIVERY_SEAL_ACTIVE; delete env.DELIVERY_SEALED_RUN; delete env.DELIVERY_UNSEALED_TEST_RUN;
  main(['checkout', '7', first], { env, cwd: roleDir, roleDir, team, ...capture() });
  const order = [];
  let args = [];
  const spawn = (cmd, a, o) => (cmd === 'git' ? require('child_process').spawnSync(cmd, a, o) : (order.push('tests'), args = a, { status: 0 }));
  const queue = { take: (what) => { order.push(what); return { release: () => order.push('released') }; } };
  main(['test', '7'], { env, cwd: roleDir, roleDir, team, spawn, queue, ...capture(), platform: 'linux' });
  assert.deepEqual(order, ['the review of pull request 7', 'tests', 'released']);
  // the runner is told where to say that it runs, for whoever asks after this process was killed
  assert.match(args.join(' '), /--runner-file=\S+pr-7\.runner /);
  // a queue that cannot be kept is said, and the review goes on
  order.length = 0;
  const c = capture();
  main(['test', '7'], { env, cwd: roleDir, roleDir, team, spawn, queue: { take: () => { throw new Error('EACCES: permission denied'); } }, ...c, platform: 'linux' });
  assert.deepEqual(order, ['tests']);
  assert.match(c.lines.join('\n'), /queue.*EACCES.*does not wait/);
  order.length = 0;
  main(['test', '7'], { env: { ...env, DELIVERY_SEAL_ACTIVE: 'x' }, cwd: roleDir, roleDir, team, spawn, queue, ...capture(), platform: 'linux' });
  assert.deepEqual(order, ['tests']);
});

test('review-run test runs the check of every feature the head affects, the base\'s own check, and says which have none', () => {
  const { src, roleDir, team } = setup('test:\n\t@true\n');
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.writeFileSync(path.join(src, f), body); };
  const register = (checks) => put('.delivery/features.json', JSON.stringify({ features: Object.entries(checks).map(([id, check]) => ({ id, name: id, anchors: [`src/${id}.js`], ...(check ? { check } : {}) })) }));
  for (const f of ['good', 'bad', 'bare', 'idle']) put(`src/${f}.js`, '');
  register({ good: 'test -f src/good.js', bad: 'exit 7', bare: null, idle: 'exit 9' });
  G(src, 'add', '-A'); G(src, 'commit', '-qm', 'features');
  const change = (name, files) => { G(src, 'checkout', '-q', '-b', name, 'main'); for (const [f, body] of Object.entries(files)) put(f, body); G(src, 'add', '-A'); G(src, 'commit', '-qm', name); const sha = G(src, 'rev-parse', 'HEAD'); G(src, 'checkout', '-q', 'main'); return sha; };
  const run = (sha) => {
    const c = capture();
    assert.equal(main(['checkout', '8', sha], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 0);
    const code = main(['test', '8'], { env: process.env, cwd: roleDir, roleDir, team, ...c });
    return { code, text: c.lines.join('\n') };
  };
  const some = run(change('some', { 'src/good.js': '// changed\n', 'src/bare.js': '// changed\n' }));
  assert.equal(some.code, 0, some.text);
  assert.match(some.text, /\nfeature-check: good: test -f src\/good\.js\nfeature-check: good pass\nfeature-checks: passed good; failed none; affected without a check bare\nfeature-checks: not run bad,idle: no changed file reaches them \(src\/bare\.js, src\/good\.js\)$/);
  // a change cannot weaken its own check: the one the base declares is run
  const weakened = run(change('weakened', { 'src/bad.js': '// changed\n', '.delivery/features.json': JSON.stringify({ features: [{ id: 'bad', name: 'bad', anchors: ['src/bad.js'], check: 'true' }] }) }));
  assert.equal(weakened.code, 1, weakened.text);
  assert.match(weakened.text, /feature-check: bad: exit 7\nfeature-check: bad fail \(exit 7\)\n/);
  assert.match(weakened.text, /feature-checks: passed [^;]*; failed bad[,;]/);
});

test('review-run test: every check when the change cannot be placed; later and second registers count; the head\'s tests cannot steer the choice', () => {
  const { src, roleDir, team } = setup('test:\n\t@true\n');
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.writeFileSync(path.join(src, f), body); };
  const register = (list, file = '.delivery/features.json') => put(file, JSON.stringify({ features: list.map(([id, anchor, check]) => ({ id, name: id, anchors: [anchor], ...(check ? { check } : {}) })) }));
  put('cs/App.cs', 'x\n'); put('cs/Helper.cs', 'x\n'); put('src/other.js', '');
  register([['app', 'cs/App.cs', 'true'], ['other', 'src/other.js', null]]);
  register([], '+a/.delivery/features.json'); // listed before the one that declares the checks
  G(src, 'add', '-A'); G(src, 'commit', '-qm', 'features');
  const change = (name, edit) => { G(src, 'checkout', '-q', '-b', name, 'main'); edit(); G(src, 'add', '-A'); G(src, 'commit', '-qm', name); const sha = G(src, 'rev-parse', 'HEAD'); G(src, 'checkout', '-q', 'main'); return sha; };
  const helper = change('helper', () => put('cs/Helper.cs', 'y\n'));
  const second = change('second', () => { register([], '+b/.delivery/features.json'); put('cs/App.cs', 'z\n'); });
  const direct = change('direct', () => put('cs/App.cs', 'w\n'));
  const narrowed = change('narrowed', () => register([['app', 'src/other.js', 'exit 1']]));
  const late = change('late', () => put('src/other.js', '// changed\n'));
  register([['app', 'cs/App.cs', 'true'], ['other', 'src/other.js', 'exit 5']]);
  G(src, 'commit', '-qam', 'a check added on the base');
  const run = (sha, more = {}) => {
    assert.equal(main(['checkout', '9', sha], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 0);
    const c = capture();
    return { code: main(['test', '9'], { env: process.env, cwd: roleDir, roleDir, team: { ...team, ...more }, ...c }), text: c.lines.join('\n') };
  };
  assert.match(run(helper).text, /every declared check is run: no feature accounts for cs\/Helper\.cs[^\n]*\nfeature-check: app: true/);
  assert.match(run(second).text, /feature-check: app: true/);
  const one = run(direct).text;
  assert.match(one, /feature-check: app: true/);
  assert.doesNotMatch(one, /every declared check/, 'the feature of the second register accounts for it');
  assert.match(run(narrowed).text, /every declared check is run: the change edits \.delivery\/features\.json\nfeature-check: app: true/);
  assert.match(run(late).text, /feature-check: other: exit 5\nfeature-check: other fail/);
  // a test that rewrites the clone's git settings gets nothing run outside the seal by them
  const marker = path.join(roleDir, 'ran-outside');
  const steer = `git config core.sshCommand 'touch ${marker}' && git config remote.origin.url ssh://nowhere/x`;
  run(helper, { test_command: steer });
  const c = capture();
  main(['test', '9'], { env: process.env, cwd: roleDir, roleDir, team: { ...team, test_command: 'true' }, ...c });
  assert.ok(!fs.existsSync(marker), c.lines.join('\n'));
});

test('review-run test: a plugin\'s evaluations and tests run no feature check and the output says which and why; used by shipped code, they run every one', () => {
  const { src, roleDir, team } = setup('test:\n\t@true\n');
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.writeFileSync(path.join(src, f), body); };
  put('plugins/x/.claude-plugin/plugin.json', '{"name":"x","version":"1.0.0"}'); put('plugins/x/evals/s/a.json', '{}\n'); put('plugins/x/evals/run.js', 'x;\n');
  for (const id of ['one', 'two']) put(`plugins/x/scripts/${id}.js`, 'x;\n');
  put('.delivery/features.json', JSON.stringify({ features: ['one', 'two'].map((id) => ({ id, name: id, anchors: [`plugins/x/scripts/${id}.js`], check: 'true' })) }));
  G(src, 'add', '-A'); G(src, 'commit', '-qm', 'features');
  const run = (name, edit) => {
    G(src, 'checkout', '-q', '-b', name, 'main'); edit(); G(src, 'add', '-A'); G(src, 'commit', '-qm', name); const sha = G(src, 'rev-parse', 'HEAD'); G(src, 'checkout', '-q', 'main');
    assert.equal(main(['checkout', '9', sha], { env: process.env, cwd: roleDir, roleDir, team, ...capture() }), 0);
    const c = capture();
    main(['test', '9'], { env: process.env, cwd: roleDir, roleDir, team, ...c });
    return c.lines.join('\n');
  };
  const evals = run('evals', () => { put('plugins/x/evals/s/a.json', '{"a":1}\n'); put('plugins/x/evals/run.js', 'y;\n'); });
  assert.doesNotMatch(evals, /feature-check: /);
  assert.match(evals, /feature-checks: passed none; failed none; affected without a check none\nfeature-checks: not run one,two: no changed file reaches them \(plugins\/x\/evals\/run\.js, plugins\/x\/evals\/s\/a\.json\)$/);
  const mixed = run('mixed', () => { put('plugins/x/evals/run.js', 'y;\n'); put('plugins/x/scripts/one.js', 'y;\n'); });
  assert.match(mixed, /feature-check: one pass/);
  assert.match(mixed, /feature-checks: not run two: no changed file reaches it/);
  // shipped code that no feature claims, beside them or moved among them: every check, as before
  for (const [name, edit] of [['helper', () => { put('plugins/x/evals/run.js', 'y;\n'); put('plugins/x/scripts/loose.js', 'y;\n'); }],
    ['moved', () => { G(src, 'mv', 'plugins/x/scripts/one.js', 'plugins/x/evals/one.js'); put('plugins/x/hooks/h.js', 'z;\n'); }]]) {
    const text = run(name, edit);
    assert.match(text, /every declared check is run: no feature accounts for/, name);
    assert.match(text, /passed one,two/, name);
    assert.doesNotMatch(text, /not run/, name);
  }
  put('plugins/x/scripts/loader.js', "require('../evals/run.js');\n"); G(src, 'add', '-A'); G(src, 'commit', '-qm', 'loads them');
  assert.match(run('used', () => put('plugins/x/evals/run.js', 'y;\n')), /every declared check is run: no feature accounts for plugins\/x\/evals\/run\.js/);
});

test('review-run: the head\'s code gets only ordinary variables, and the toolchain paths the owner names', () => {
  const { sealedEnv, readPaths } = require('./review-run.js');
  const env = { PATH: '/bin', HOME: '/h', LANG: 'C', JAVA_HOME: '/opt/j', DELIVERY_ROLE: 'x', GH_TOKEN: 'a', NPM_CONFIG__AUTH: 'b', OPENAI_KEY: 'c', DATABASE_URL: 'd', MYSQL_PWD: 'e', GITHUB_PAT: 'f', PGPASSFILE: 'g', SSH_AUTH_SOCK: '/s', XDG_RUNTIME_DIR: '/run/user/1', TMPDIR: '/mnt/t', ANYTHING_NEW: 'z' };
  assert.deepEqual(Object.keys(sealedEnv(env, null)).sort(), ['HOME', 'JAVA_HOME', 'LANG', 'PATH']);
  assert.equal(sealedEnv(env, { review_keep_env: ['DATABASE_URL'] }).DATABASE_URL, 'd');
  assert.deepEqual(readPaths({ review_read_paths: ['~/.cargo', '/opt/sdk', 'relative', 7] }, env), ['/h/.cargo', '/opt/sdk']);
});

// ---- named test files (459t.14) ----
// The suite runs inside a seal, where a named run is refused as not isolated, so these cases give an
// environment without the seal's mark and stand for the sealed runner: the line after -- is run in sh.
const openEnv = () => { const e = { ...process.env }; delete e.DELIVERY_SEAL_ACTIVE; return e; };
const inSh = (cmd, args, o) => (cmd === process.execPath ? require('child_process').spawnSync('sh', ['-c', args[args.indexOf('--') + 1]], o) : require('child_process').spawnSync(cmd, args, o));
const RUN = `"${process.execPath}" --test --test-reporter=tap`;
function named({ files = {}, team = {} } = {}) {
  const s = setup(`test:\n\t@${RUN} t/*.test.js\n`);
  const all = { 'calc.js': 'exports.add = (a, b) => a + b;\n', 't/a.test.js': "require('node:test')('a', () => require('node:assert').equal(require(\"../calc.js\").add(2, 3), 5));\n", 't/b.test.js': "require('node:test')('b', () => {});\n", ...files };
  for (const [f, body] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(s.src, f)), { recursive: true }); fs.writeFileSync(path.join(s.src, f), body); }
  G(s.src, 'add', '-A'); G(s.src, 'commit', '-qm', 'tests');
  const head = G(s.src, 'rev-parse', 'HEAD');
  const full = { ...s.team, test_files_command: RUN, test_files: ['t/**/*.test.js'], ...team };
  const clone = path.join(s.roleDir, 'review', 'pr-7');
  const run = (argv, more = {}) => {
    const c = capture(); const kept = [];
    const code = main(argv, { env: openEnv(), cwd: s.roleDir, roleDir: s.roleDir, team: full, spawn: inSh, platform: 'linux', ...c, emit: (t) => kept.push(t), ...more });
    return { code, lines: c.lines, said: c.lines.join('\n'), output: kept.join('') };
  };
  const checkout = (sha = head) => assert.equal(run(['checkout', '7', sha]).code, 0);
  return { ...s, head, full, clone, run, checkout };
}
const PHRASE = 'named files only, not the suite';
const refusedRun = (r, why) => { assert.equal(r.code, 2, r.said); assert.match(r.said, why); assert.match(r.said, /Nothing was run\.$/m); assert.equal(r.output, ''); };

test('named files: refused until a whole run has finished on the head checked out; then run alone and say what they are', () => {
  const n = named();
  n.checkout();
  refusedRun(n.run(['test', '7', 't/a.test.js']), /no whole run has finished on/);
  const whole = n.run(['test', '7']);
  assert.equal(whole.code, 0, whole.said + whole.output);
  assert.match(whole.output, /# tests 2\b/);
  assert.doesNotMatch(whole.said, new RegExp(PHRASE));
  const one = n.run(['test', '7', 't/a.test.js']);
  assert.equal(one.code, 0, one.said + one.output);
  assert.match(one.output, /# tests 1\b/);
  assert.ok(one.lines[0].includes(PHRASE) && one.lines[one.lines.length - 1].includes(PHRASE), one.said);
  // another head: the record is of the one before
  n.checkout(n.second);
  refusedRun(n.run(['test', '7', 'a.txt']), /not a test file/);
  n.checkout(n.head);
  assert.equal(n.run(['test', '7', 't/a.test.js']).code, 0, 'back on the head that was run whole');
  G(n.src, 'commit', '-q', '--allow-empty', '-m', 'newer');
  n.checkout(G(n.src, 'rev-parse', 'HEAD'));
  refusedRun(n.run(['test', '7', 't/a.test.js']), /no whole run has finished on/);
});

test('named files: a whole run counts only when it finished, on a clone with no change; failures count', () => {
  const stopped = { status: null, error: { code: 'ETIMEDOUT' } };
  const n = named();
  const none = () => refusedRun(n.run(['test', '7', 't/a.test.js']), /no whole run/);
  n.checkout();
  n.run(['test', '7'], { team: { ...n.full, test_command: 'exit 1' } }); // a failed install: no test count
  none();
  n.run(['test', '7'], { spawn: (cmd, args, o) => { if (cmd !== process.execPath) return inSh(cmd, args, o); fs.writeSync(o.stdio[1], '# tests 2\n'); return stopped; } });
  none();
  fs.writeFileSync(path.join(n.clone, 'calc.js'), 'exports.add = () => 0;\n');
  assert.notEqual(n.run(['test', '7']).code, 0);
  none();
  n.checkout();
  fs.writeFileSync(path.join(n.clone, 'new.js'), '');
  n.run(['test', '7']);
  none();
  n.checkout();
  assert.equal(n.run(['test', '7'], { team: { ...n.full, test_command: "echo '# tests 2'; echo '# fail 1'; exit 1" } }).code, 1);
  assert.equal(n.run(['test', '7', 't/a.test.js']).code, 0, 'a finished run with failures counts');
});

test('named files: a record written by a run that was not shut in the clone is not believed, and none is kept', () => {
  const n = named();
  n.checkout();
  const record = path.join(n.roleDir, 'review', 'pr-7.runs.json');
  const forge = `printf '{"sha":"${n.head}","whole":true,"passed":[]}' > ../pr-7.runs.json; echo '# tests 1'`;
  n.run(['test', '7'], { team: { ...n.full, test_command: forge }, env: { ...openEnv(), DELIVERY_SEAL_ACTIVE: '1' } });
  assert.ok(!fs.existsSync(record));
  refusedRun(n.run(['test', '7', 't/a.test.js']), /no whole run/);
  for (const more of [{ env: { ...openEnv(), DELIVERY_SEAL_ACTIVE: 'token' } }, { platform: 'win32' }]) refusedRun(n.run(['test', '7', 't/a.test.js'], more), /only where the clone is isolated/);
});

test('named files: a break is caught only after the same files passed unchanged and a test then failed', () => {
  const n = named();
  const put = (body) => fs.writeFileSync(path.join(n.clone, 'calc.js'), body);
  const last = (r) => r.lines[r.lines.length - 1];
  n.checkout();
  n.run(['test', '7']);
  put('exports.add = (a, b) => a - b;\n');
  assert.match(last(n.run(['test', '7', 't/a.test.js'])), /cannot be judged: these files have not passed on the unchanged head/);
  n.checkout();
  assert.match(last(n.run(['test', '7', 't/a.test.js'])), /these files pass on the unchanged head/);
  put('exports.add = (a, b) => a - b;\n');
  const broken = n.run(['test', '7', 't/a.test.js']);
  assert.equal(broken.code, 1);
  assert.match(last(broken), /a test failed: the break is caught$/);
  // other files were not run unchanged, so they judge nothing
  assert.match(last(n.run(['test', '7', 't/a.test.js', 't/b.test.js'])), /cannot be judged/);
  // loaded inside a test's body, so that test failed: what its message says does not matter
  put("require('a-module-that-is-not-installed');\n");
  assert.match(last(n.run(['test', '7', 't/a.test.js'])), /the break is caught$/);
  // loaded by the file itself: no test failed, the file did
  n.checkout();
  fs.writeFileSync(path.join(n.clone, 't/a.test.js'), "require('a-module-that-is-not-installed');\n");
  assert.match(last(n.run(['test', '7', 't/a.test.js'])), /cannot be judged: 0 tests ran and 1 ran.*whole suite/);
  n.checkout();
  put('exports.add = (a, b) => a + b; // changed\n');
  const passed = n.run(['test', '7', 't/a.test.js']);
  assert.equal(passed.code, 0);
  assert.match(last(passed), /not shown to be caught: run the whole suite/);
});

test('named files: files that already fail on the unchanged head show nothing about a break', () => {
  const n = named({ files: { 't/red.test.js': "require('node:test')('red', () => { throw new Error('red'); });\n" }, team: { test_command: "echo '# tests 1'" } });
  n.checkout();
  n.run(['test', '7']);
  assert.match(n.run(['test', '7', 't/red.test.js']).said, /do not pass on the unchanged head/);
  fs.writeFileSync(path.join(n.clone, 'calc.js'), '// changed\n');
  assert.match(n.run(['test', '7', 't/red.test.js']).said, /cannot be judged/);
});

test('named files: a run that ran no test fails', () => {
  const n = named({ team: { test_files_command: "echo '# tests 0' #" } });
  n.checkout();
  n.run(['test', '7']);
  const r = n.run(['test', '7', 't/a.test.js']);
  assert.equal(r.code, 1, r.said);
});

test('named files: only an existing test file of the clone, passed as a file name and nothing else', () => {
  const n = named({ files: { 't/a;touch pwned;$(touch pwned2) \'q.test.js': "require('node:test')('s', () => {});\n", '--rc.test.js': '' }, team: { test_files: ['**/*.test.js'] } });
  n.checkout();
  n.run(['test', '7']);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-out-'));
  fs.writeFileSync(path.join(outside, 'o.test.js'), '');
  fs.symlinkSync(path.join(outside, 'o.test.js'), path.join(n.clone, 't/link.test.js'));
  fs.symlinkSync(outside, path.join(n.clone, 't/linked'));
  fs.mkdirSync(path.join(n.clone, 't/folder.test.js'));
  fs.writeFileSync(path.join(n.clone, '.git/x.test.js'), '');
  const cases = [['--test-name-pattern=x', /is an option/], ['--rc.test.js', /is an option/], ['../outside.test.js', /leaves the clone/],
    [path.join(n.clone, 't/a.test.js'), /is a full path/], ['t/link.test.js', /link that leaves/], ['t/linked/o.test.js', /link that leaves/],
    ['t/folder.test.js', /is not a file/], ['t/nope.test.js', /is not there/], ['calc.js', /not a test file/], ['.git/x.test.js', /leaves the clone/], ['', /is an option/]];
  for (const [name, why] of cases) refusedRun(n.run(['test', '7', 't/a.test.js', name]), why);
  const shell = n.run(['test', '7', 't/a;touch pwned;$(touch pwned2) \'q.test.js']);
  assert.equal(shell.code, 0, shell.said + shell.output);
  for (const f of ['pwned', 'pwned2']) assert.ok(!fs.existsSync(path.join(n.clone, f)), f);
});

test('named files: a product that does not say how, and a head whose plugin runner cannot, are refused; the whole suite stays', () => {
  const n = named({ files: { 'old/run-tests.js': '// DELIVERY_TEST_FILES\n' } });
  n.checkout();
  n.run(['test', '7']);
  for (const lacking of [{ test_files_command: undefined }, { test_files: undefined }, { test_files: [] }]) {
    refusedRun(n.run(['test', '7', 't/a.test.js'], { team: { ...n.full, ...lacking } }), /does not say how its named test files run[\s\S]*"test_files_command"[\s\S]*"test_files"[\s\S]*Delivery Manager[\s\S]*not the reviewer:\n  node [^\n]*team-role\.js set-named-tests --command '<[^>]*>' --files '<[^>]*>'\n/);
  }
  refusedRun(n.run(['test', '7', 't/a.test.js'], { team: { ...n.full, test_files_command: 'node old/run-tests.js' } }), /cannot run named files alone/);
  assert.equal(n.run(['test', '7'], { team: { ...n.full, test_files: undefined } }).code, 0);
});

// the plugin's own runner, nested in this suite's seal
const runner = (cwd, ...args) => require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'testing', 'run-tests.js'), ...args], { cwd, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')) });

test('run-tests: named files run alone, each as a file name whatever it holds, and one with no test fails', { skip: !process.env.DELIVERY_SEAL_ACTIVE && !process.env.DELIVERY_UNSEALED_TEST_RUN }, () => {
  const ok = "require('node:test')('t', () => {});\n";
  const d = repo({ 'x/b[1]*?{c,d}.test.js': ok, 'x/h|i\\j.test.js': ok, './--test-only.test.js': ok, 'x/empty.test.js': '// none\n', 'x/skip.test.js': "require('node:test').skip('s', () => {});\n", 'x/red.test.js': "require('node:test')('r', () => { throw new Error('r'); });\n" });
  for (const f of ['x/b[1]*?{c,d}.test.js', 'x/h|i\\j.test.js', './--test-only.test.js']) {
    const r = runner(d, `./${f}`);
    assert.equal(r.status, 0, `${f}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /# tests 1\b/, f);
  }
  for (const f of ['x/empty.test.js', 'x/skip.test.js']) {
    const r = runner(d, `./x/h|i\\j.test.js`, f);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, new RegExp(`no test ran in ${f.replace('.', '\\.')}`));
  }
  assert.equal(runner(d, 'x/red.test.js').status, 1);
  assert.match(runner(d, 'x/nope.test.js').stderr, /refused: no such test file/);
  assert.match(runner(d, 'x/red.test.js', '--test-only').stderr, /refused: named test files run alone/);
});

test('testsReported reads each runner\'s own count, and nothing where there is none', () => {
  const { testsReported } = require('./lib/test-command.js');
  const cases = [
    ['# tests 3\n# fail 1\n# skipped 1\n', { ran: 2, failed: 1 }],
    ['test result: ok. 4 passed; 0 failed; 0 ignored\ntest result: FAILED. 1 passed; 2 failed;', { ran: 7, failed: 2 }],
    ['Passed!  - Failed:     0, Passed:     5, Skipped:     0', { ran: 5, failed: 0 }],
    ['Tests run: 2, Failures: 1, Errors: 0, Skipped: 0\nTests run: 4, Failures: 1, Errors: 1, Skipped: 1', { ran: 3, failed: 2 }],
    ['Tests:       1 failed, 2 passed, 3 total', { ran: 3, failed: 1 }],
    ['===== 1 failed, 2 passed in 0.12s =====', { ran: 3, failed: 1 }],
    ['4 examples, 1 failure', { ran: 4, failed: 1 }],
    ['ok  \texample.com/a\t0.2s\n--- FAIL: TestX\n', { ran: 2, failed: 1, inexact: true }],
    ['ok  \texample.com/a\t0.2s [no tests to run]\n', { ran: 0, failed: 0, inexact: true }],
    ['=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n    --- FAIL: TestB/x (0.00s)\nFAIL\n', { ran: 2, failed: 1 }],
    ['npm ERR! code E404\nBUILD SUCCESSFUL in 3s\n', null],
  ];
  for (const [text, want] of cases) assert.deepEqual(testsReported(text), want, text);
});

// ---- the verdict, the plugin's own runner and the setting command (459t.19) ----
test('named files: a break is caught only when a test failed and as many ran as unchanged', () => {
  const two = (body) => `const test = require('node:test');\nconst calc = require("../calc.js");\nconst v = () => calc.add(2, 3);\n${body}\n`;
  const n = named({ files: {
    't/two.test.js': two("test('a', () => { const x = v(); if (x !== 5) throw new Error('SyntaxError ImportError Cannot find module [build failed] ' + x); });\ntest('b', () => {});"),
    't/one.test.js': "require(\"../one.js\");\nrequire('node:test')('one', () => {});\n",
    't/sub.test.js': two("test('p', async (t) => { if (v() !== 5) throw new Error('early'); await t.test('c', () => {}); });"),
    'one.js': '',
  } });
  const put = (f, body) => fs.writeFileSync(path.join(n.clone, f), body);
  const judge = (f, file, body) => {
    n.checkout();
    n.run(['test', '7']);
    assert.equal(n.run(['test', '7', f]).code, 0, f);
    put(file, body);
    const r = n.run(['test', '7', f]);
    return r.lines[r.lines.length - 1];
  };
  const unjudged = (line, why) => { assert.match(line, why); assert.match(line, /cannot be judged.*Run the whole suite/); assert.doesNotMatch(line, /caught/); };
  const wrong = 'exports.add = () => 0;\n';
  assert.match(judge('t/two.test.js', 'calc.js', wrong), /a test failed: the break is caught$/);
  unjudged(judge('t/one.test.js', 'one.js', '{;\n'), /0 tests ran and 1 ran/);
  unjudged(judge('t/one.test.js', 'one.js', "require('a-module-that-is-not-installed');\n"), /0 tests ran and 1 ran/);
  unjudged(judge('t/two.test.js', 'calc.js', '{;\n'), /0 tests ran and 2 ran on the unchanged head/);
  unjudged(judge('t/two.test.js', 'calc.js', 'exports.add = () => process.exit(1);\n'), /0 tests ran and 2/);
  unjudged(judge('t/sub.test.js', 'calc.js', wrong), /1 tests ran and 2/);
  unjudged(judge('t/two.test.js', 't/two.test.js', two("test('a', () => {});\ntest('b', () => {});\ntest('c', () => { throw new Error('c'); });")), /3 tests ran and 2/);
  unjudged(judge('t/two.test.js', 't/two.test.js', two("test('a', () => {});")), /1 tests ran and 2/);
});

test('named files: no count of tests, on either run, cannot be judged', () => {
  const n = named({ team: { test_files_command: 'sh t/count.sh' }, files: { 't/count.sh': "echo '# tests 1'\n" } });
  const last = () => { const r = n.run(['test', '7', 't/a.test.js']); return r.lines[r.lines.length - 1]; };
  const put = (body) => fs.writeFileSync(path.join(n.clone, 't/count.sh'), body);
  n.checkout();
  n.run(['test', '7']);
  last();
  put('exit 1\n');
  assert.match(last(), /cannot be judged: how many tests ran cannot be told/);
  // the same count, a failed run and no failed test
  put("echo '# tests 1'\nexit 1\n");
  assert.match(last(), /cannot be judged: the run failed and no test did.*whole suite/);
  // go without -v counts packages, not tests
  n.checkout();
  put("printf 'ok  \\texample.com/a\\t0.2s\\n'\n");
  const go = { team: { ...n.full, test_files_command: 'sh t/count.sh' } };
  n.run(['test', '7']);
  n.run(['test', '7', 't/a.test.js'], go);
  put("printf -- '--- FAIL: TestX\\n'\nexit 1\n");
  assert.match(last(), /cannot be judged: how many tests ran cannot be told/);
});

test('testsReported: a test file that failed to load is not a failed test, in node\'s tap or spec output', () => {
  const { testsReported } = require('./lib/test-command.js');
  const files = ['pkg/t/a#1.test.js'];
  for (const name of ['pkg/t/a\\#1.test.js', './pkg/t/a\\#1.test.js', '/w/pr-7/pkg/t/a\\#1.test.js', 't/a\\#1.test.js']) {
    assert.deepEqual(testsReported(`not ok 1 - ${name}\n# tests 1\n# fail 1\n`, files), { ran: 0, failed: 0 }, name);
  }
  const spec = '\u2716 pkg/t/a#1.test.js (29.5ms)\n\u2139 tests 2\n\u2139 fail 2\n\u2716 failing tests:\n\u2716 pkg/t/a#1.test.js (29.5ms)\n';
  assert.deepEqual(testsReported(spec, files), { ran: 1, failed: 1 });
  assert.deepEqual(testsReported('not ok 1 - adds\n# tests 1\n# fail 1\n', files), { ran: 1, failed: 1 });
  // a file whose tests never ran is reported as one passed test
  assert.deepEqual(testsReported('ok 1 - pkg/t/a\\#1.test.js\n# tests 1\n# pass 1\n', files), { ran: 0, failed: 0 });
  assert.deepEqual(testsReported('\u2714 ./pkg/t/a#1.test.js (90.1ms)\n\u2139 tests 1\n\u2139 pass 1\n', files), { ran: 0, failed: 0 });
  assert.deepEqual(testsReported('ok 1 - adds\n# tests 1\n# pass 1\n', files), { ran: 1, failed: 0 });
});

test('named files: this plugin\'s own runner needs no setting; another file of its name does', () => {
  const { namedTestsOf, runnerProblem } = require('./lib/test-command.js');
  const d = repo({ 'p/scripts/testing/run-tests.js': "'--run-named-files';\n", 'tools/run-tests.js': '// theirs\n', 'old/run-tests.js': '// DELIVERY_TEST_FILES\n', 'pkg/run-tests.js': '' });
  const own = 'node p/scripts/testing/run-tests.js';
  assert.deepEqual(namedTestsOf({ test_command: own }, d), { command: own, patterns: ['**/*.test.js'] });
  for (const t of [{ test_command: `${own} -- make test` }, { test_command: `npm ci && ${own}` }, { test_command: 'node tools/run-tests.js' }, { test_command: 'node gone/run-tests.js' },
    { test_command: own, test_files_command: own }, { test_command: own, test_files: ['a'] }, {}]) assert.ok(namedTestsOf(t, d).problem, JSON.stringify(t));
  // ci.js takes named files as the runner beside it does, and keeps the clock it runs with
  const ci = 'node p/scripts/testing/ci.js';
  assert.deepEqual(namedTestsOf({ test_command: ci }, d), { command: ci, patterns: ['**/*.test.js'] });
  for (const t of [{ test_command: 'node old/scripts/testing/ci.js && x' }, { test_command: 'node tools/ci.js' }]) assert.ok(namedTestsOf(t, d).problem, JSON.stringify(t));
  const gone = 'node q/scripts/testing/run-tests.js';
  assert.equal(namedTestsOf({ test_command: gone }, d).command, gone);
  assert.match(runnerProblem(d, gone), /cannot be read at this head/);
  assert.match(runnerProblem(d, 'cd q && node scripts/testing/run-tests.js'), /cannot be read/);
  assert.match(runnerProblem(d, 'node old/run-tests.js'), /cannot run named files alone/);
  for (const fine of [own, 'cd p && node scripts/testing/run-tests.js', 'cd pkg && node run-tests.js', 'node tools/run-tests.js', 'node gone/run-tests.js', 'pytest']) assert.equal(runnerProblem(d, fine), null, fine);
});

test('named files: a team with only this plugin\'s test command runs them; an unreadable runner is refused', () => {
  const own = 'node p/scripts/testing/run-tests.js';
  const runnerText = "// --run-named-files\nconsole.log('# tests 1', process.argv.slice(2).join(' '));\n";
  const n = named({ files: { 'p/scripts/testing/run-tests.js': runnerText }, team: { test_command: own, test_files_command: undefined, test_files: undefined } });
  n.checkout();
  n.run(['test', '7']);
  const r = n.run(['test', '7', 't/a.test.js']);
  assert.equal(r.code, 0, r.said);
  assert.match(r.output, /# tests 1 \.\/t\/a\.test\.js/);
  fs.rmSync(path.join(n.clone, 'p/scripts/testing/run-tests.js'));
  refusedRun(n.run(['test', '7', 't/a.test.js']), /cannot be read at this head/);
});

test('set-named-tests writes both values after checking them against the product, or nothing', () => {
  const product = repo({ 'tests/a_test.py': '', 'readme': '' });
  const roles = [{ id: 'delivery-lead', brief: 'delivery/delivery-lead', host: 'pc', model: 'opus' }];
  const project = repo({ '.delivery/team/team.json': JSON.stringify({ project: 'p', prefix: 'x', bd_host: 'pc', product_url: product, roles }), '.delivery/team/hosts.json': '{ "hosts": { "pc": { "kind": "pc", "bd": "native", "headless": false, "desktop_apps": true } } }' });
  for (const d of [product, project]) { G(d, 'init', '-q', '-b', 'main'); G(d, 'add', '-A'); G(d, 'commit', '-qm', 'one'); }
  G(project, 'config', 'user.name', 't'); G(project, 'config', 'user.email', 't@t');
  const file = path.join(project, '.delivery/team/team.json');
  const before = fs.readFileSync(file, 'utf8');
  const set = (...a) => require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'team-role.js'), 'set-named-tests', '--project', project, ...a], { cwd: project, encoding: 'utf8' });
  for (const [a, why] of [[['--command', 'pytest', '--files', 'nowhere/**'], /files: no file of the product matches "nowhere\/\*\*"/],
    [['--command', 'pytest', '--files', 'tests/*.py', '--files', 'x*'], /matches "x\*"/], [['--command', 'pytest'], /files: give --files/], [['--files', 'tests/*.py'], /command: give --command/],
    [['--command', '<command>', '--files', 'tests/*.py'], /command: give --command/]]) {
    const r = set(...a);
    assert.equal(r.status, 1, a.join(' '));
    assert.match(r.stderr, why);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
  for (const a of [['--command', 'pytest', '--files', 'readme', 'extra'], ['--command', 'pytest', '--files'], ['--command', '--files', 'readme'], ['--command', 'a', '--command', 'b', '--files', 'readme'],
    ['--command', 'pytest', '--files', 'readme', '--force', 'x'], ['--command', 'pytest', '--files', 'readme', '--files'], ['readme', '--command', 'pytest', '--files', 'readme'], ['--command=pytest', '--files', 'readme']]) {
    const r = set(...a);
    assert.equal(r.status, 2, a.join(' '));
    assert.match(r.stderr, /^usage:/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
  const lines = set('--command', 'pytest\nrm -rf x', '--files', 'readme');
  assert.match(lines.stderr, /command: give --command, the one line/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  const ok = set('--command', 'pytest', '--files', 'tests/**/*_test.py', '--files', 'readme');
  assert.equal(ok.status, 0, ok.stderr);
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([team.test_files_command, team.test_files], ['pytest', ['tests/**/*_test.py', 'readme']]);
  assert.equal(G(project, 'status', '--porcelain', '--', '.delivery/team/team.json'), '');
});

test('set-tested-docs adds a pattern checked against a real document; none says that no test reads one', () => {
  const { setTestedDocs } = require('./team-role.js');
  const roles = [{ id: 'delivery-lead', brief: 'delivery/delivery-lead', host: 'pc', model: 'opus' }];
  const project = repo({ '.delivery/team/team.json': JSON.stringify({ project: 'p', prefix: 'x', bd_host: 'pc', roles }), '.delivery/team/hosts.json': '{ "hosts": { "pc": { "kind": "pc", "bd": "native", "headless": false, "desktop_apps": true } } }' });
  G(project, 'init', '-q', '-b', 'main'); G(project, 'config', 'user.name', 't'); G(project, 'config', 'user.email', 't@t'); G(project, 'add', '-A'); G(project, 'commit', '-qm', 'one');
  const file = path.join(project, '.delivery', 'team', 'team.json');
  const now = () => JSON.parse(fs.readFileSync(file, 'utf8')).tested_docs;
  for (const [p, like, re] of [['', 'a.md', /pattern/], ['prompts/**', undefined, /like/], ['prompts/**', 'docs/a.md', /like.*does not match/], ['src/**', 'src/a.js', /like.*not a document/]]) {
    const r = setTestedDocs(project, p, { like });
    assert.equal(r.code, 1, p);
    assert.match(r.out, re);
  }
  assert.equal(now(), undefined);
  assert.equal(setTestedDocs(project, 'prompts/**', { like: 'prompts/a/b.md' }).code, 0);
  const cli = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'team-role.js'), 'set-tested-docs', 'README.md', '--like', 'README.md', '--project', project], { cwd: project, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(now(), ['prompts/**', 'README.md']);
  assert.match(setTestedDocs(project, 'README.md', { like: 'README.md' }).out, /nothing to change/);
  assert.equal(setTestedDocs(project, 'none').code, 0);
  assert.deepEqual(now(), []);
});

test('set-named-tests: an unknown or unreadable product is refused, and a change made while it is read is kept', () => {
  const { setNamedTests } = require('./team-role.js');
  const roles = [{ id: 'delivery-lead', brief: 'delivery/delivery-lead', host: 'pc', model: 'opus' }];
  const project = repo({ '.delivery/team/team.json': '{}', '.delivery/team/hosts.json': '{ "hosts": { "pc": { "kind": "pc", "bd": "native", "headless": false, "desktop_apps": true } } }' });
  G(project, 'init', '-q', '-b', 'main'); G(project, 'config', 'user.name', 't'); G(project, 'config', 'user.email', 't@t');
  const file = path.join(project, '.delivery/team/team.json');
  const write = (more) => { const t = { project: 'p', prefix: 'x', bd_host: 'pc', roles, ...more }; fs.writeFileSync(file, JSON.stringify(t)); return fs.readFileSync(file, 'utf8'); };
  const kept = (more, why) => {
    const before = write(more);
    const r = setNamedTests(project, 'pytest', ['a'], {});
    assert.match(r.out, why);
    assert.equal(r.code, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  };
  kept({}, /product repository is not known/);
  kept({ product_url: path.join(project, 'no-such-repository') }, /product could not be read to check the patterns/);
  write({ product_url: '/p' });
  const r = setNamedTests(project, 'pytest', ['a'], { listFiles: () => { write({ product_url: '/p', test_timeout_minutes: 7 }); return { files: ['a'] }; } });
  assert.equal(r.code, 0, r.out);
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([team.test_timeout_minutes, team.test_files_command], [7, 'pytest']);
  write({ product_url: '/p' });
  assert.match(setNamedTests(project, 'pytest', ['a'], { listFiles: () => { write({ product_url: '/other' }); return { files: ['a'] }; } }).out, /changed while it was being checked/);
});

test('named files: a one-test file whose test never ran is not a passed break, and a stopped run cannot be judged', () => {
  for (const reporter of ['tap', 'spec']) {
    const command = `"${process.execPath}" --test --test-reporter=${reporter}`;
    const n = named({ files: { 't/one.test.js': "require(\"../one.js\");\nrequire('node:test')('one', () => {});\n", 'one.js': '' }, team: { test_files_command: command } });
    n.checkout();
    n.run(['test', '7']);
    assert.equal(n.run(['test', '7', 't/one.test.js']).code, 0, reporter);
    fs.writeFileSync(path.join(n.clone, 'one.js'), 'process.exit(0);\n');
    const r = n.run(['test', '7', 't/one.test.js']);
    assert.equal(r.code, 1, `${reporter}\n${r.output}`);
    assert.match(r.lines[r.lines.length - 1], /cannot be judged: 0 tests ran and 1 ran on the unchanged head.*Run the whole suite/, reporter);
    const stopped = { status: null, error: { code: 'ETIMEDOUT' } };
    const t = n.run(['test', '7', 't/one.test.js'], { spawn: (cmd, args, o) => (cmd === process.execPath ? stopped : inSh(cmd, args, o)) });
    assert.match(t.lines[t.lines.length - 1], /cannot be judged: the run was stopped after 60 minutes.*Run the whole suite/);
    n.checkout();
    const c = n.run(['test', '7', 't/one.test.js'], { spawn: (cmd, args, o) => (cmd === process.execPath ? stopped : inSh(cmd, args, o)) });
    assert.match(c.lines[c.lines.length - 1], /stopped after 60 minutes, so it shows nothing/);
  }
});

// ---- set-test-command ----
const HOSTS = '{ "hosts": { "pc": { "kind": "pc", "bd": "native", "headless": false, "desktop_apps": true } } }';
function ownCommand(more = {}) {
  const product = repo({ Makefile: 'test:\n\ttrue\n', 'scripts/ci.js': '', 'gradlew': '', 'pkg/tests/run.sh': '' });
  const team = { project: 'p', prefix: 'x', bd_host: 'pc', product_url: product, roles: [{ id: 'delivery-lead', brief: 'delivery/delivery-lead', host: 'pc', model: 'opus' }, { id: 'builder', brief: 'delivery/builder', host: 'pc', model: 'sonnet' }], ...more };
  const project = repo({ '.delivery/team/team.json': JSON.stringify(team), '.delivery/team/hosts.json': HOSTS });
  for (const d of [product, project]) { G(d, 'init', '-q', '-b', 'main'); G(d, 'config', 'user.name', 't'); G(d, 'config', 'user.email', 't@t'); G(d, 'add', '-A'); G(d, 'commit', '-qm', 'one'); }
  const file = path.join(project, '.delivery', 'team', 'team.json');
  const set = (args, { cwd = project, at = ['--project', project] } = {}) => { const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'team-role.js'), 'set-test-command', ...args, ...at], { cwd, encoding: 'utf8' }); return { code: r.status, said: `${r.stdout}${r.stderr}`.trim() }; };
  return { product, project, file, team, set, now: () => { const t = JSON.parse(fs.readFileSync(file, 'utf8')); return [t.test_command, t.test_timeout_minutes]; } };
}

test('set-test-command writes the command and the time limit after checking both, says old and new, and commits who set it', () => {
  const w = ownCommand({ test_command: 'make test' });
  const dry = w.set(['node scripts/ci.js', '--timeout-minutes', '90', '--dry-run']);
  assert.deepEqual([dry.code, w.now()], [0, ['make test', undefined]], dry.said);
  assert.match(dry.said, /^team-role: would set the test command from "make test" to "node scripts\/ci\.js"\nteam-role: would set the time limit of a test run from 60 \(the default\) to 90 minutes$/);
  const r = w.set(['node scripts/ci.js', '--timeout-minutes', '90']);
  assert.deepEqual([r.code, w.now()], [0, ['node scripts/ci.js', 90]], r.said);
  assert.match(r.said, /set the test command from "make test" to "node scripts\/ci\.js"/);
  assert.equal(G(w.project, 'status', '--porcelain', '--', '.delivery/team/team.json'), '');
  const log = G(w.project, 'log', '-1', '--format=%B');
  assert.match(log, /^team: the test command \(team-role\.js\)\n\nset the test command from "make test" to "node scripts\/ci\.js"\nset the time limit of a test run from 60 \(the default\) to 90 minutes\nBy a session outside every role/);
  // the time limit alone
  const t = w.set(['--timeout-minutes', '45']);
  assert.deepEqual([t.code, w.now()], [0, ['node scripts/ci.js', 45]], t.said);
  assert.doesNotMatch(t.said, /test command/);
  assert.match(w.set(['node scripts/ci.js']).said, /nothing to change/);
  for (const c of ['./gradlew check', 'npm ci && node_modules/.bin/jest', 'cd pkg && CI=1 bash tests/run.sh --all', 'node --test "scripts/*.js"', 'npm ci && npm test', 'bash -c "x/y.sh && z"']) assert.equal(w.set([c, '--dry-run']).code, 0, c);
});

test('set-test-command: a bad value changes nothing and says why', () => {
  const w = ownCommand({ test_command: 'make test', test_timeout_minutes: 60 });
  const before = fs.readFileSync(w.file, 'utf8');
  for (const [a, re] of [[['node scripts/gone.js'], /command: scripts\/gone\.js is not in the product's main branch/], [['cd pkg && bash scripts/ci.js'], /pkg\/scripts\/ci\.js is not in/], [['./mvnw test'], /mvnw is not in/],
    [['npm test\nrm x'], /command: give the one line/], [['<command>'], /command: give the one line/], [['  '], /command: give the one line/],
    [[`true ${'x'.repeat(500)}`], /command: .*at most 500 characters/], ...['\u202e', '\u2066', '\u0007', '\u200b', '\t', '\u2028'].map((x) => [[`npm ${x}test`], /command: give the one line/]),
    ...['0', '-5', '1.5', 'x', '', '1441'].map((n) => [['node scripts/ci.js', '--timeout-minutes', n], /timeout-minutes: .*whole number of minutes from 1 to 1440/])]) {
    const r = w.set(a);
    assert.equal(r.code, 1, `${a.join(' ')}: ${r.said}`);
    assert.match(r.said, re);
  }
  for (const a of [[], ['node', 'scripts/ci.js'], ['node scripts/ci.js', '--force'], ['--timeout-minutes', '5', '--timeout-minutes', '6']]) { const r = w.set(a); assert.equal(r.code, 2, r.said); assert.match(r.said, /^usage:/); }
  assert.equal(fs.readFileSync(w.file, 'utf8'), before);
  // a product nobody can read checks nothing, so nothing is written
  const gone = ownCommand({ product_url: '/nowhere/at-all' });
  assert.match(gone.set(['node scripts/ci.js']).said, /command: the product could not be read/);
  assert.equal(gone.set(['--timeout-minutes', '5']).code, 0, 'the time limit needs no product');
});

test('set-test-command refuses a command that cannot fail, and none that can', () => {
  const { cannotFail } = require('./lib/test-command.js');
  const never = ['true', ':', '/bin/true', 'exit 0', 'exit', 'echo tests pass', "printf 'ok\\n'", 'npm test || true', 'npm test || :', 'npm test ||true', 'npm test; true', 'npm test;:', 'npm test; exit 0', 'exit 0; npm test', 'npm test || exit 0',
    'npm test; echo done', 'npm ci && npm test || echo failed', 'npm test 2>&1 | echo x', 'npm test > log 2>&1 || true', 'npm test || true # as CI has it', 'npm test; true;', 'npm test &', '(npm test || true)', '{ npm test; true; }', 'true && true', 'CI=1 true',
    'bash -c true', "sh -c 'npm test || true'", 'bash -c "npm test; exit 0"', 'npm ci; bash -lc "npm test || :"', '/bin/sh -c ":"', '(exit 3) || true'];
  const can = ['npm test', 'npm ci && npm test', 'npm test && echo ok', 'true && npm test', 'echo start; npm test', 'npm test | tee log', 'npm test # || true', "npm test -- '|| true'", 'npm test -- "; true"', 'exit 1', 'npm test; exit $?', 'npm test ; exit', 'npm test || exit', 'npm test || exit 1 || true', 'npm test; code=$?; echo done; exit $code', 'npm test || exit 1; true',
    'set -e; npm test; echo done', 'bash -ec "npm test; echo done"', "bash -eo pipefail -c 'npm test | echo x'", 'bash -c "x/y.sh && z"', 'node --test "scripts/*.js"', 'cd pkg && CI=1 bash tests/run.sh --all', 'make test 2>&1', 'npm test || npm run retry', 'npm test || (cat log; false)', 'if npm test; then echo ok; else exit 1; fi', 'if ! npm test; then exit 1; fi; echo ok', 'while ! npm test; do exit 1; done; true', 'exec npm test; true', 'trap "exit 1" ERR; npm test; true',
    'npm test & wait $!', 'echo.sh', './true.sh', 'sh true', 'npm test "', '(npm test'];
  assert.deepEqual([never.filter((c) => !cannotFail(c)), can.filter(cannotFail)], [[], []]);
  const w = ownCommand({ test_command: 'make test' });
  for (const c of ['npm test || true', "bash -c 'exit 0'"]) {
    const r = w.set([c]);
    assert.deepEqual([r.code, w.now()], [1, ['make test', undefined]], c);
    assert.match(r.said, /command: .*ends well whatever its tests do/);
  }
});

test('set-test-command: the Delivery Manager publishes it to the main branch, another role through the Delivery Manager', () => {
  const w = ownCommand();
  for (const [role, re] of [['delivery-lead', /push origin HEAD:main /], ['builder', /push origin HEAD:staffing\/test-command, then message the Delivery Manager/]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stc-role-'));
    fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ role, instance: role, project_root: w.project }));
    G(dir, 'clone', '-q', w.project, 'project');
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) G(path.join(dir, 'project'), 'config', k, v);
    const r = w.set(['node scripts/ci.js'], { cwd: dir, at: [] });
    assert.equal(r.code, 0, r.said);
    assert.match(r.said, re);
    assert.match(G(path.join(dir, 'project'), 'log', '-1', '--format=%b'), new RegExp(`from "none set" to "node scripts/ci.js"\nBy ${role}`));
    assert.deepEqual(w.now(), [undefined, undefined], 'the shared project is not written');
  }
});

// the line a review of the team's product says of its test command, or undefined
function reviewer(w) {
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stc-review-'));
  const head = G(w.product, 'rev-parse', 'HEAD');
  let first = true;
  let lines = [];
  const said = (project = w.project) => {
    fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), JSON.stringify({ role: 'delivery-lead', instance: 'delivery-lead', project_root: project }));
    const team = JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8'));
    const o = { env: process.env, cwd: roleDir, roleDir, team };
    if (first) main(['checkout', '7', head], { ...o, ...capture() });
    first = false;
    const c = capture();
    main(['test', '7'], { ...o, ...c });
    lines = c.lines;
    assert.match(lines[0], /^review-run: .* in review\/pr-7 at /);
    return c.lines.find((l, n) => { const about = l.startsWith('review-run: the test command'); if (about) assert.equal(n, 1); return about; });
  };
  return Object.assign(said, { all: () => lines });
}
const LAST = 'review-run: the test command was last changed on DAY \\(commit HASH of the plan\'s repository\\): from "exit 0" to "true"'.replace('DAY', '\\d{4}-\\d\\d-\\d\\d');
function historied() {
  const w = ownCommand({ test_command: 'exit 0' });
  w.edit = (t, indent = 2) => fs.writeFileSync(w.file, JSON.stringify({ ...JSON.parse(fs.readFileSync(w.file, 'utf8')), ...t }, null, indent));
  w.commit = () => { G(w.project, 'commit', '-qam', 'by hand'); return G(w.project, 'rev-parse', '--short', 'HEAD'); };
  w.is = (at, said) => assert.match(said || 'nothing said', new RegExp(`^${LAST.replace('HASH', at)}$`));
  return w;
}

test('a review says when the test command was last changed, and from what, whichever way it was changed', () => {
  const w = historied();
  const said = reviewer(w);
  assert.equal(said(), undefined, 'never changed since the team began');
  w.edit({ test_command: 'true' });
  assert.equal(said(), 'review-run: the test command was changed and that change is not committed in the plan\'s repository: from "exit 0" to "true"');
  const at = w.commit();
  w.is(at, said());
  w.edit({ test_command: 'true ' });
  w.commit();
  w.is(at, said());
  for (let i = 0; i < 21; i++) { w.edit({}, i % 2 ? 2 : 4); w.commit(); }
  w.is(at, said());
  w.edit({ test_command: undefined });
  assert.match(said(), /from "true" to "none set"$/);
});

test('a review says it of every setting that decides what it runs, one line each, and nothing of one never changed', () => {
  const w = historied();
  const said = reviewer(w);
  w.edit({ test_timeout_minutes: 5, test_files: ['a/*.js'], note: 'x' });
  const at = w.commit();
  w.edit({ test_files_command: 'node --test', review_read_paths: ['~/x'], review_keep_env: [], test_command: 'true' });
  const day = G(w.project, 'log', '-1', '--format=%cs');
  const past = `last changed on ${day} (commit ${at} of the plan's repository)`;
  const now = "changed and that change is not committed in the plan's repository";
  said();
  assert.deepEqual(said.all().filter((l) => / changed /.test(l)), [
    `the test command was ${now}: from "exit 0" to "true"`,
    `the time limit of a test run (test_timeout_minutes) was ${past}: from "none set" to 5`,
    `the list of test files (test_files) was ${past}: from "none set" to ["a/*.js"]`,
    `the command for named test files (test_files_command) was ${now}: from "none set" to "node --test"`,
    `the list of folders a test run may read (review_read_paths) was ${now}: from "none set" to ["~/x"]`,
  ].map((l) => `review-run: ${l}`));
  w.edit({ review_keep_env: ['TOKEN'] });
  said();
  assert.match(said.all().join('\n'), /^review-run: the list of variables a test run keeps \(review_keep_env\) was changed .*: from "none set" to \["TOKEN"\]$/m);
});

test('a run that ends well with no test count in its output says that only the exit code decided, before its exit line', () => {
  const w = ownCommand({ test_command: 'make test' });
  const said = reviewer(w);
  said();
  const at = said.all().findIndex((l) => l === 'review-run: no test count was seen in its output, so only the exit code decided');
  assert.ok(at > 0, said.all().join('\n'));
  assert.match(said.all()[at + 1], /^review-run: exit 0 after/);
  for (const c of ['node -e "console.log(\'# tests 3\')"', 'exit 3']) { fs.writeFileSync(w.file, JSON.stringify({ ...w.team, test_command: c })); said(); assert.doesNotMatch(said.all().join('\n'), /no test count/, c); }
});

test('a review tells of a test command changed after a team.json nobody could read, and in a merge', () => {
  const w = historied();
  const good = fs.readFileSync(w.file, 'utf8');
  fs.writeFileSync(w.file, '{ "test_command": "true", ');
  w.commit();
  fs.writeFileSync(w.file, good);
  w.edit({ test_command: 'true' });
  w.is(w.commit(), reviewer(w)());
  const m = historied();
  G(m.project, 'checkout', '-q', '-b', 'side');
  fs.writeFileSync(path.join(m.project, 'other'), ''); G(m.project, 'add', '-A'); m.commit();
  G(m.project, 'checkout', '-q', 'main');
  G(m.project, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  m.edit({ test_command: 'true' });
  m.is(m.commit(), reviewer(m)());
});

test('a review says that the last change of the test command cannot be told where the history is cut short or not there', () => {
  const w = historied();
  w.edit({ test_command: 'true' });
  w.commit();
  w.edit({}, 4);
  w.commit();
  const short = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stc-short-')), 'project');
  G(w.project, 'clone', '-q', '--depth', '1', `file://${w.project}`, short);
  const said = reviewer(w);
  assert.match(said(short) || '', /^review-run: the test command is "true", and whether it was changed cannot be told/);
  assert.match(said.all()[2], /^review-run: whether these were changed cannot be told either: the time limit of a test run \(test_timeout_minutes\), .*review_keep_env/);
  fs.rmSync(path.join(short, '.git'), { recursive: true });
  assert.match(said(short) || '', /cannot be told/);
});

test('a review finds a change of the test command far back, and shows no character that turns a line round', () => {
  const w = historied();
  w.edit({ test_command: 'true # \u202egnihton' });
  const at = w.commit();
  const text = [fs.readFileSync(w.file, 'utf8'), `${fs.readFileSync(w.file, 'utf8')}\n`];
  // fast: one import of many commits
  const stream = Array.from({ length: 450 }, (x, i) => `commit refs/heads/main\ncommitter t <t@t> ${1700000000 + i} +0000\ndata 1\nx\n${i ? '' : `from ${G(w.project, 'rev-parse', 'HEAD')}\n`}M 100644 inline .delivery/team/team.json\ndata ${Buffer.byteLength(text[i % 2])}\n${text[i % 2]}\n`).join('');
  require('child_process').execFileSync('git', ['-C', w.project, 'fast-import', '--quiet'], { input: stream });
  G(w.project, 'reset', '-q', '--hard', 'main');
  assert.match(reviewer(w)() || '', new RegExp(`commit ${at} .*to "true # \\\\u202egnihton"$`));
});

test('set-test-command: a role that is not the Delivery Manager writes its own clone, also when it names the shared project', () => {
  const w = ownCommand();
  // the folder this team keeps its builder in
  const dir = path.join(path.dirname(w.project), `${w.team.project}-team`, 'builder');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ role: 'builder', instance: 'builder', project_root: w.project }));
  G(dir, 'clone', '-q', w.project, 'project');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) G(path.join(dir, 'project'), 'config', k, v);
  const head = G(w.project, 'rev-parse', 'HEAD');
  const r = w.set(['node scripts/ci.js'], { cwd: dir });
  assert.equal(r.code, 0, r.said);
  assert.match(r.said, /committed in your clone.*staffing\/test-command, then message the Delivery Manager/);
  assert.deepEqual([w.now(), G(w.project, 'rev-parse', 'HEAD')], [[undefined, undefined], head]);
  // nor is it what that role's own runs use before it is merged, wherever they are started (check.js reads it here)
  for (const cwd of [dir, path.join(dir, 'project')]) assert.equal(require('./lib/gate-context.js').whoAmI({ cwd, procs: require('./testing/fake-procs.js').inSession(dir, { cmdCwd: cwd }), env: { DELIVERY_NO_FRESH_ROOT: '1' }, project: path.join(dir, 'project') }).team.test_command, undefined, cwd);
});

test('a team.json change whose commit is refused leaves the file as it was, and nothing staged', () => {
  const w = ownCommand();
  const before = fs.readFileSync(w.file, 'utf8');
  fs.writeFileSync(path.join(w.project, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho no commits today >&2\nexit 1\n', { mode: 0o755 });
  const r = w.set(['node scripts/ci.js']);
  assert.equal(r.code, 1);
  assert.match(r.said, /^team-role: nothing was changed, since the commit failed: no commits today$/);
  assert.deepEqual([fs.readFileSync(w.file, 'utf8'), G(w.project, 'status', '--porcelain')], [before, '']);
});

test('set-test-command says how a reviewer names test files, unless that is set or the command takes them itself', () => {
  const follow = /team-role\.js set-named-tests --command '<command that runs named test files, install step included>' --files '<pattern of the test files>'/;
  const w = ownCommand();
  assert.match(w.set(['node scripts/ci.js']).said, follow);
  assert.doesNotMatch(w.set(['--timeout-minutes', '45']).said, follow);
  assert.doesNotMatch(ownCommand({ test_files_command: 'x', test_files: ['y'] }).set(['node scripts/ci.js']).said, follow);
  fs.mkdirSync(path.join(w.product, 'p', 'scripts', 'testing'), { recursive: true });
  for (const f of ['ci.js', 'run-tests.js']) fs.writeFileSync(path.join(w.product, 'p', 'scripts', 'testing', f), '');
  G(w.product, 'add', '-A'); G(w.product, 'commit', '-qm', 'runner');
  const own = w.set(['node p/scripts/testing/ci.js']);
  assert.equal(own.code, 0, own.said);
  assert.doesNotMatch(own.said, follow);
});
