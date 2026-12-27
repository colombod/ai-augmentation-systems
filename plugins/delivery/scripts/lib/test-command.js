// scripts/lib/test-command.js — the command that runs a product's tests, in any language.
//
// The reviewer (and anyone checking a head) must run the product's own tests, whatever the product is
// written in. The lane cannot know every toolchain's runner, so it does not try: it lets the reviewer
// run review-run.js, which runs this command. The Delivery Manager, or the owner, sets it once as `test_command` in team.json
// (team-role.js set-test-command; a shell command, run from the checkout's root); without it, it is read from the repository's own
// build files. Several candidates and no `make test` is refused with the candidates named, never
// guessed: running the wrong suite and reporting it green is worse than asking once.
const fs = require('fs');
const path = require('path');

const has = (dir, f) => fs.existsSync(path.join(dir, f));
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch (err) { return ''; } };
const anyFile = (dir, re) => { try { return fs.readdirSync(dir).some((f) => re.test(f)); } catch (err) { return false; } };

// One entry per ecosystem: the files that mark it, and its standard test command.
const ECOSYSTEMS = [
  { name: 'Node.js', marks: (d) => has(d, 'package.json') && /"test"\s*:/.test(read(d, 'package.json')),
    // a fresh clone has no dependencies: install from the lockfile first (`bun run test`, not `bun test`,
    // which is Bun's own runner rather than the package's test script)
    command: (d) => (has(d, 'pnpm-lock.yaml') ? 'pnpm install --frozen-lockfile && pnpm test' : has(d, 'yarn.lock') ? 'yarn install --frozen-lockfile && yarn test'
      : has(d, 'bun.lockb') || has(d, 'bun.lock') ? 'bun install --frozen-lockfile && bun run test' : has(d, 'package-lock.json') || has(d, 'npm-shrinkwrap.json') ? 'npm ci && npm test' : 'npm install && npm test') },
  { name: 'Deno', marks: (d) => has(d, 'deno.json') || has(d, 'deno.jsonc'), command: () => 'deno test' },
  { name: '.NET', marks: (d) => anyFile(d, /\.(sln|slnx|csproj|fsproj|vbproj)$/), command: () => 'dotnet test' },
  { name: 'Rust', marks: (d) => has(d, 'Cargo.toml'), command: () => 'cargo test' },
  { name: 'Go', marks: (d) => has(d, 'go.mod'), command: () => 'go test ./...' },
  { name: 'Java (Maven)', marks: (d) => has(d, 'pom.xml'), command: (d, win) => (has(d, 'mvnw') ? (win ? 'mvnw.cmd test' : './mvnw test') : 'mvn test') },
  { name: 'JVM (Gradle)', marks: (d) => has(d, 'build.gradle') || has(d, 'build.gradle.kts'), command: (d, win) => (has(d, 'gradlew') ? (win ? 'gradlew.bat test' : './gradlew test') : 'gradle test') },
  { name: 'Scala (sbt)', marks: (d) => has(d, 'build.sbt'), command: () => 'sbt test' },
  { name: 'Python', marks: (d) => has(d, 'pyproject.toml') || has(d, 'setup.py') || has(d, 'setup.cfg') || has(d, 'tox.ini') || has(d, 'pytest.ini'),
    // tox and uv set up their own environments; otherwise install the project before its tests
    command: (d) => (has(d, 'tox.ini') ? 'tox' : has(d, 'uv.lock') ? 'uv run pytest' : has(d, 'poetry.lock') ? 'poetry install && poetry run pytest'
      : has(d, 'requirements.txt') ? 'python -m pip install -r requirements.txt && python -m pytest' : 'python -m pip install -e . && python -m pytest') },
  { name: 'Ruby', marks: (d) => has(d, 'Gemfile'), command: (d) => `bundle install && ${has(d, '.rspec') || has(d, 'spec') ? 'bundle exec rspec' : 'bundle exec rake test'}` },
  { name: 'Elixir', marks: (d) => has(d, 'mix.exs'), command: () => 'mix deps.get && mix test' },
  { name: 'PHP', marks: (d) => has(d, 'composer.json'), command: (d) => `composer install && ${/"test"\s*:/.test(read(d, 'composer.json')) ? 'composer test' : 'vendor/bin/phpunit'}` },
  { name: 'Swift', marks: (d) => has(d, 'Package.swift'), command: () => 'swift test' },
  { name: 'Dart / Flutter', marks: (d) => has(d, 'pubspec.yaml'), command: (d) => (/\bflutter\s*:/.test(read(d, 'pubspec.yaml')) ? 'flutter pub get && flutter test' : 'dart pub get && dart test') },
  { name: 'Haskell', marks: (d) => has(d, 'stack.yaml') || anyFile(d, /\.cabal$/), command: (d) => (has(d, 'stack.yaml') ? 'stack test' : 'cabal test') },
  { name: 'Zig', marks: (d) => has(d, 'build.zig'), command: () => 'zig build test' },
  { name: 'C/C++ (CMake)', marks: (d) => has(d, 'CMakeLists.txt'), command: () => 'cmake -S . -B build && cmake --build build && ctest --test-dir build --no-tests=error' },
];

// `make test` when the Makefile has a test target: the project's own entry point, which wins when
// several ecosystems are present (a polyglot repository usually has one for exactly that reason).
function makeTest(dir) {
  const mk = ['Makefile', 'makefile', 'GNUmakefile'].find((f) => has(dir, f));
  return mk && /^test\s*:/m.test(read(dir, mk)) ? 'make test' : null;
}

// { command, source } or { problem }. team: the parsed team.json (may be null).
// The project's own `make test` wins over an ecosystem's default: a repository that names a test
// target has said how its suite runs (build tags, integration setup) where `go test ./...` would not.
function testCommandOf(dir, team, { platform = process.platform } = {}) {
  const declared = team && typeof team.test_command === 'string' ? team.test_command.trim() : '';
  if (declared) return { command: declared, source: 'team.json test_command' };
  const win = platform === 'win32';
  const found = ECOSYSTEMS.filter((e) => { try { return e.marks(dir); } catch (err) { return false; } });
  const make = makeTest(dir);
  if (make) return { command: make, source: found.length ? `detected: Makefile test target (also ${found.map((e) => e.name).join(', ')})` : 'detected: Makefile test target' };
  if (found.length === 1) return { command: found[0].command(dir, win), source: `detected: ${found[0].name}` };
  if (found.length > 1) return { problem: `several test setups found (${found.map((e) => `${e.name}: ${e.command(dir, win)}`).join('; ')}), so which one is the suite is not known` };
  return { problem: 'no test setup found in the repository root' };
}

const FIX = 'Set it once (the Delivery Manager or the owner): team-role.js set-test-command \'<command>\', the one CI runs from the repository root on a fresh clone, install step included (for example "dotnet test", "./gradlew check", "npm ci && npm test", "make test")';

// The files of the repository a test command names as what it runs: a program given by its path, and the file an
// interpreter is given. Not what an install or a build makes first, nor what only the shell can work out.
const MADE = /(?:^|\/)(?:node_modules|vendor|\.?venv|build|target|dist|out)\//;
function scriptsIn(command) {
  const out = [];
  let dir = '';
  for (const step of command.split(/&&|\|\||[;|]/)) {
    const words = (step.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'));
    while (/^\w+=/.test(words[0] || '')) words.shift();
    const [program = '', ...rest] = words;
    if (program === 'cd') { dir = path.posix.join(dir, rest[0] || ''); continue; }
    const file = program.includes('/') ? program : /^(?:node|bun|bash|sh|python3?|ruby|perl)$/.test(program) && !rest.some((w) => /^(?:-[a-z]*[cepm]|--eval|--print)$/.test(w)) ? rest.find((w) => !w.startsWith('-')) : null;
    if (file && /[./]/.test(file) && !/["'$~`]/.test(file) && !path.isAbsolute(file) && !path.isAbsolute(dir) && !MADE.test(file)) out.push(path.posix.join(dir, file));
  }
  return out;
}

// Whether a command, by what is written in it, ends without an error whatever happens before: its last part is `true` or
// `echo`, say, also in a shell it starts (sh -c). Only plain forms are told; for the rest a run says when it saw no test
// count (NO_COUNT). What cannot be taken apart here is not called one.
const NO_COUNT = 'no test count was seen in its output, so only the exit code decided';
const PART = /\s+|#.*|(?:\d*|&)(?:>>?|<)&?\s*(?:"[^"]*"|'[^']*'|[^\s;&|()'"])+|(&&|\|\||\|&|[;&|()])|((?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|\$\([^()]*\)|[^\s;&|()<>'"\\])+)/gy;
const unquoted = (w) => w.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (m, d, s, c) => (d !== undefined ? d.replace(/\\(["\\$`])/g, '$1') : s !== undefined ? s : c));
function cannotFail(command, { errexit = false, pipefail = false } = {}) {
  const parts = [];
  for (PART.lastIndex = 0; PART.lastIndex < command.length;) {
    const m = PART.exec(command);
    if (!m) return false;
    if (m[1] || m[2]) parts.push(m[1] ? { op: m[1] } : { word: m[2] });
  }
  const at = (...ops) => parts.length > 0 && ops.includes(parts[0].op);
  const ENDS = { '(': ')', '{': '}' };
  // of each piece: ok, it cannot end with an error; stops, nothing after it runs; bad, it may stop everything with an error
  const simple = (before) => {
    const open = at('(') ? '(' : parts[0] && parts[0].word === '{' ? '{' : null;
    if (open) {
      parts.shift();
      const kept = { errexit, pipefail };
      const r = list(ENDS[open]);
      const end = parts.shift();
      if (!end || (end.op || end.word) !== ENDS[open]) throw new Error('not closed');
      if (open === '{') return r;
      ({ errexit, pipefail } = kept);
      return { ok: r.ok && !r.bad, stops: false, bad: false };
    }
    const words = [];
    while (parts.length && parts[0].word) words.push(unquoted(parts.shift().word));
    if (!words.length || at('(')) throw new Error('no command');
    while (/^\w+=/.test(words[0] || '')) words.shift();
    const [program = '', ...rest] = words;
    if (/^(?:!|\[\[|if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function|trap|exec|eval|source|\.|return|kill)$/.test(program)) throw new Error('not taken apart');
    if (program === 'exit') { const ok = !rest.length || rest[0] === '$?' ? before : rest[0] === '0'; return { ok, stops: true, bad: !ok }; }
    if (program === 'set') { const s = shellSet(rest); errexit = errexit || s.errexit; pipefail = pipefail || s.pipefail; }
    if (/^(?:\/(?:usr\/)?bin\/)?(?:ba|da|z|k)?sh$/.test(program)) { const s = shellSet(rest); return { ok: s.command !== null && cannotFail(s.command, s), stops: false, bad: false }; }
    return { ok: /^(?::|(?:\/(?:usr\/)?bin\/)?(?:true|echo|printf))$/.test(program), stops: false, bad: false };
  };
  const pipe = (before) => {
    let r = simple(before);
    while (at('|', '|&')) { parts.shift(); const next = simple(true); r = { ok: next.ok && (r.ok || !pipefail), stops: false, bad: false }; }
    return r;
  };
  const chain = (before) => {
    let r = pipe(before);
    while (at('&&', '||')) {
      const and = parts.shift().op === '&&';
      const next = pipe(and ? r.ok : false);
      if (!r.stops) r = { ok: and ? r.ok && next.ok : r.ok || next.ok, stops: and ? r.ok && next.stops : false, bad: r.bad || (next.bad && (and || !r.ok)) };
    }
    return r;
  };
  const list = (end) => {
    let r = { ok: true, stops: false, bad: false };
    const over = () => !parts.length || at(')') || (end === '}' && parts[0].word === end);
    while (!over()) {
      const next = chain(r.ok);
      const apart = at('&');
      if (at(';', '&')) parts.shift(); else if (!over()) throw new Error('not taken apart');
      if (!r.stops) r = apart ? { ok: true, stops: false, bad: r.bad } : { ok: next.ok, stops: next.stops, bad: r.bad || next.bad || (errexit && !next.ok) };
    }
    return r;
  };
  try { const r = list(); return !parts.length && r.ok && !r.bad; } catch (err) { return false; }
}
// what the words after `sh` or `set` switch on, and the command given with -c
function shellSet(words) {
  const s = { errexit: false, pipefail: false, command: null };
  for (let i = 0, c = false; i < words.length; i++) {
    const w = words[i];
    if (!/^[-+]/.test(w)) { if (c) s.command = w; break; }
    if (w.startsWith('--')) continue;
    if (w.startsWith('-') && w.includes('e')) s.errexit = true;
    if (w.includes('c')) c = true;
    if (/^[-+]\w*o$/.test(w)) { i += 1; if (w.startsWith('-') && ['errexit', 'pipefail'].includes(words[i])) s[words[i]] = true; }
  }
  return s;
}

// A reviewer's narrower run (review-run.js test <pr> <file>...). The owner states, beside test_command,
// how named files run (team.json test_files_command: install step included, the names added at its end)
// and which files are tests (team.json test_files: patterns). Neither is guessed: many runners do not
// choose tests by file, and a command that ignored the names would run everything under their label.
// A command ready to fill in: the values are checked before they are written (team-role.js).
const SETTER = path.join(__dirname, '..', 'team-role.js');
const NAMED_HOW = `node ${/\s/.test(SETTER) ? `"${SETTER}"` : SETTER} set-named-tests --command '<command that runs named test files, install step included>' --files '<pattern of the test files>'`;
const NAMED_FIX = `this product does not say how its named test files run ("test_files_command" and "test_files" in team.json). The Delivery Manager sets both with this one command, not the reviewer:\n  ${NAMED_HOW}\nA language with no test files to name keeps the whole suite: review-run.js test <pr>\n`;

// This plugin's own runner takes named files, and so does ci.js, which runs it. A test command that is exactly one of
// them needs no setting.
const NAMED_FLAG = '--run-named-files';
const OWN_COMMAND = /^node\s+((?:[^\s'"=;&|<>$`()]*\/)?(?:run-tests|scripts\/testing\/ci)\.js)$/;
// What this plugin's ci.js leaves to whoever makes its seal: its file in the clone, when that is the test command and it
// knows the word (an older head does not), or null
const OUTSIDE = '--outside';
function outsideOf(dir, command) {
  const own = OWN_COMMAND.exec(String(command).trim());
  if (!own || !/\/ci\.js$/.test(own[1]) || /(?:^|\/)\.\.(?:\/|$)/.test(own[1]) || path.isAbsolute(own[1])) return null;
  const file = path.join(dir, own[1]);
  return (fileText(file) || '').includes(`'${OUTSIDE}'`) ? file : null;
}
// a command that names either runs only in a private network
const OWN_RUNNER = /run-tests\.js|scripts\/testing\/ci\.js/;
const OWN_PATH = /(?:^|\/)scripts\/testing\/run-tests\.js$/;
const fileText = (file) => { try { return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null; } catch (err) { return null; } };
// Why the runner a named command starts at this head cannot be given file names, or null. Another product's
// file that only shares the name is left alone.
function runnerProblem(dir, command) {
  const script = /[^\s'"=]*run-tests\.js/.exec(command);
  if (!script) return null;
  const cd = /^\s*cd\s+([^\s'"&;|]+)\s*&&/.exec(command);
  const rel = path.join(cd ? cd[1] : '', script[0]);
  const text = fileText(path.resolve(dir, rel));
  if (text === null) return OWN_PATH.test(rel.split(path.sep).join('/')) ? 'this plugin\'s test runner cannot be read at this head, so it cannot be told to run named files alone' : null;
  // an older head of this plugin adds named files to the whole list
  return text.includes('DELIVERY_TEST_FILES') && !text.includes(NAMED_FLAG) ? 'the test runner of this head cannot run named files alone' : null;
}

function namedTestsOf(team, dir) {
  const command = team && typeof team.test_files_command === 'string' ? team.test_files_command.trim() : '';
  const patterns = (team && Array.isArray(team.test_files) ? team.test_files : []).filter((p) => typeof p === 'string' && p);
  if (command && patterns.length) return { command, patterns };
  const suite = team && typeof team.test_command === 'string' ? team.test_command.trim() : '';
  const own = !command && !patterns.length && dir ? OWN_COMMAND.exec(suite) : null;
  if (own) {
    const text = fileText(path.join(path.dirname(path.resolve(dir, own[1])), 'run-tests.js'));
    // unreadable at the plugin's own place: runnerProblem says so
    if (text === null ? OWN_PATH.test(own[1].replace(/ci\.js$/, 'run-tests.js')) : text.includes(NAMED_FLAG)) return { command: suite, patterns: require('../testing/run-tests.js').NAMED_PATTERNS };
  }
  return { problem: NAMED_FIX };
}
// whether a reviewer can name test files for this team: it is set, or the command is this plugin's own, with the runner that
// takes names beside it (files: the product's)
const takesNames = (team, files) => {
  if (team.test_files_command && team.test_files) return true;
  const own = OWN_COMMAND.exec(String(team.test_command).trim());
  return Boolean(own) && !team.test_files_command && !team.test_files && files.includes(path.posix.normalize(path.posix.join(path.posix.dirname(own[1]), 'run-tests.js')));
};
// "**/" is any number of folders, "*" and "?" stay inside one
function globToRegExp(glob) {
  const body = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (m) => (m === '**/' ? '(?:[\\s\\S]*/)?' : m === '**' ? '[\\s\\S]*' : m === '*' ? '[^/]*' : m === '?' ? '[^/]' : `\\${m}`));
  return new RegExp(`^${body}$`);
}
// a document by its name: a change to these alone is pushed without a test run, but for those a test reads
const DOC = /\.(?:md|markdown|rst|adoc)$/i;
const isTestFile = (rel, patterns) => patterns.some((p) => globToRegExp(p).test(rel));

// How many top-level entries of node's output (tap or spec) are a test file itself, by its name
function fileEntries(text, files) {
  const passed = new Set();
  const failed = new Set();
  for (const m of text.matchAll(/^(?:(not )?ok \d+ - (.+?)|([\u2714\u2716]) (.+?) \([\d.]+m?s\))\s*$/gm)) {
    const name = (m[2] ? m[2].replace(/\\([\\#])/g, '$1') : m[4]).split(path.sep).join('/').replace(/^\.\//, '');
    if (files.some((f) => name === f || name.endsWith(`/${f}`) || (/\.[cm]?[jt]s$/.test(name) && f.endsWith(`/${name}`)))) (m[1] || m[3] === '\u2716' ? failed : passed).add(name);
  }
  return { passed: passed.size, failed: failed.size };
}

// What a test runner's output says it ran: { ran, failed }, or null when no runner's summary is in it.
// ran leaves out skipped and todo tests; inexact marks an output that does not count its tests. files: the
// test files named. Node reports a file that does not load as a failed test, and one whose tests never ran
// as a passed test, each under the file's own name: neither is a test.
function testsReported(output, files = []) {
  const text = String(output).replace(/\x1b\[[0-9;]*m/g, '');
  const all = (re) => [...text.matchAll(re)];
  const sum = (ms, i) => ms.reduce((n, m) => n + Number(m[i] || 0), 0);
  const count = (re) => sum(all(re), 1);
  let m = all(/^(?:#|\u2139) tests (\d+)\s*$/gm); // node
  if (m.length) {
    const own = fileEntries(text, files);
    const less = (n, by) => Math.max(0, n - by);
    return { ran: less(sum(m, 1) - count(/^(?:#|\u2139) skipped (\d+)/gm) - count(/^(?:#|\u2139) todo (\d+)/gm), own.passed + own.failed), failed: less(count(/^(?:#|\u2139) fail (\d+)/gm), own.failed) };
  }
  m = all(/test result: \w+\. (\d+) passed; (\d+) failed/g); // cargo
  if (m.length) return { ran: sum(m, 1) + sum(m, 2), failed: sum(m, 2) };
  m = all(/(?:Passed|Failed)!\s+- Failed:\s+(\d+), Passed:\s+(\d+)/g); // dotnet
  if (m.length) return { ran: sum(m, 1) + sum(m, 2), failed: sum(m, 1) };
  m = all(/Tests run: (\d+), Failures: (\d+), Errors: (\d+)(?:, Skipped: (\d+))?/g).slice(-1); // maven: the last is the total
  if (m.length) return { ran: sum(m, 1) - sum(m, 4), failed: sum(m, 2) + sum(m, 3) };
  m = all(/^Tests:\s+(.*\btotal)\s*$|^\s*Tests\s{2,}(.*\(\d+\))\s*$/gm); // jest, vitest
  if (m.length) { const line = m.map((x) => x[1] || x[2]).join(' '); const n = (w) => sum([...line.matchAll(new RegExp(`(\\d+) ${w}`, 'g'))], 1); return { ran: n('passed') + n('failed'), failed: n('failed') }; }
  m = all(/^=*\s*((?:\d+ [a-z]+, )*\d+ [a-z]+) in [\d.]+s\b/gm); // pytest
  if (m.length) { const line = m.map((x) => x[1]).join(', '); const n = (w) => sum([...line.matchAll(new RegExp(`(\\d+) ${w}`, 'g'))], 1); return { ran: n('passed') + n('failed'), failed: n('failed') }; }
  m = all(/(\d+) (?:examples?|tests?|runs?), (?:\d+ assertions, )?(\d+) failures?/g); // rspec, minitest, ExUnit
  if (m.length) return { ran: sum(m, 1), failed: sum(m, 2) };
  m = all(/Executed (\d+) tests?, with (\d+) failures?/g).slice(-1); // swift
  if (m.length) return { ran: sum(m, 1), failed: sum(m, 2) };
  m = all(/(\d+) tests failed out of (\d+)/g); // ctest
  if (m.length) return { ran: sum(m, 2), failed: sum(m, 1) };
  m = all(/^OK \((\d+) tests?, \d+ assertions?\)|^Tests: (\d+), Assertions: \d+(?:, Errors: (\d+))?(?:, Failures: (\d+))?/gm); // phpunit
  if (m.length) return { ran: sum(m, 1) + sum(m, 2), failed: sum(m, 3) + sum(m, 4) };
  // go counts packages unless -v lists each test
  if (/^=== RUN /m.test(text)) return { ran: all(/^\s*--- (?:PASS|FAIL): /gm).length, failed: all(/^\s*--- FAIL: /gm).length };
  const ok = all(/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))(.*)$/gm).filter((x) => !/\[no tests/.test(x[1])); // go
  const failed = all(/^\s*--- FAIL: /gm).length;
  if (ok.length || failed || /^\?\s+\S+\s+\[no test files\]|\[no tests to run\]/m.test(text)) return { ran: ok.length + failed, failed, inexact: true };
  return null;
}

module.exports = { testCommandOf, cannotFail, NO_COUNT, scriptsIn, OUTSIDE, outsideOf, ECOSYSTEMS, FIX, namedTestsOf, takesNames, NAMED_HOW, DOC, isTestFile, testsReported, runnerProblem, NAMED_FIX, OWN_RUNNER };
