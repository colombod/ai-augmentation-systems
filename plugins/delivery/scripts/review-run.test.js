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
