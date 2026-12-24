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
  assert.match(n.lines.join('\n'), /no test setup found[\s\S]*"test_command" in \.delivery\/team\/team\.json/);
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
  put("require('a-module-that-is-not-installed');\n");
  assert.match(last(n.run(['test', '7', 't/a.test.js'])), /the break is not caught: the run failed without a test failing/);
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
    refusedRun(n.run(['test', '7', 't/a.test.js'], { team: { ...n.full, ...lacking } }), /does not say how its named test files run\. State it once in team\.json: "test_files_command"[\s\S]*"test_files"/);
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
    ['ok  \texample.com/a\t0.2s\n--- FAIL: TestX\n', { ran: 2, failed: 1 }],
    ['ok  \texample.com/a\t0.2s [no tests to run]\n', { ran: 0, failed: 0 }],
    ['npm ERR! code E404\nBUILD SUCCESSFUL in 3s\n', null],
  ];
  for (const [text, want] of cases) assert.deepEqual(testsReported(text), want, text);
});
