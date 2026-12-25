// The first setup CI runs for each release (first-setup.sh) and the checker of its run
// (first-setup-proof.js), with made-up tools served from a temporary folder.
require('./role-env.js').clearRoleEnv();
require('./own-tmp.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const P = require('./first-setup-proof.js');

// where the plugin sits in the made-up repository, as in the real one
const PLUGIN = ['plugins', 'delivery'].join('/');
const posix = { skip: process.platform !== 'linux' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'first-setup-test-'));
const put = (dir, f, text, mode) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text, mode ? { mode } : undefined); };

const START = `
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const PRESETS = { minimal: ['chief-of-staff', 'builder'] };
module.exports = { PRESETS };
if (require.main === module) {
  const P = process.argv[process.argv.indexOf('--project') + 1];
  if (spawn('uv') !== 0 && !process.env.FAKE_NO_REFUSAL) {
    if (process.env.FAKE_REFUSAL_WRITES) fs.mkdirSync(path.join(P, process.env.FAKE_REFUSAL_WRITES), { recursive: true });
    if (process.env.FAKE_REFUSAL_WRITES === 'stray') fs.writeFileSync(path.join(P, 'stray', 'f'), 'x');
    console.log('delivery start: refused: uv is missing (not found on PATH). ' + (process.env.FAKE_REFUSAL_BARE ? '' : 'Fix: install uv: see its page')); process.exit(1);
  }
  fs.mkdirSync(path.join(P, '.delivery/team'), { recursive: true });
  if (!process.env.FAKE_NO_TRACKER) fs.mkdirSync(path.join(P, '.beads'));
  fs.writeFileSync(path.join(P, '.delivery/team/team.json'), JSON.stringify({ roles: PRESETS.minimal.filter((r) => r !== process.env.FAKE_NOT_IN_TEAM).map((id) => ({ id })) }));
  fs.writeFileSync(path.join(P, '.delivery/team/hosts.json'), '{}');
  execFileSync('git', ['add', '.delivery'], { cwd: P }); execFileSync('git', ['commit', '-qm', 'team'], { cwd: P });
  // as the real setup leaves it: a file of its own beside the team file, not committed
  fs.writeFileSync(path.join(P, '.delivery/team/.gitignore'), 'x');
  if (process.env.FAKE_EDIT_AFTER) fs.appendFileSync(path.join(P, '.delivery/team/team.json'), ' ');
  for (const id of PRESETS.minimal.filter((r) => r !== process.env.FAKE_SKIP_ROLE)) { fs.mkdirSync(P + '-team/' + id, { recursive: true }); fs.writeFileSync(P + '-team/' + id + '/.delivery-role.json', '{}'); }
  if (process.env.FAKE_EXIT_AFTER) process.exit(1);
}
function spawn(c) { return require('child_process').spawnSync('sh', ['-c', 'command -v ' + c]).status; }
`;
// claude, as far as the script uses it: the marketplace is a folder, an install copies the plugin from it
const CLAUDE = `#!/bin/sh
[ "$2" = marketplace ] && { echo "$4" > "$HOME/market"; exit 0; }
src=$(cat "$HOME/market")/${PLUGIN}
to="$HOME/.claude/plugins/cache/ai-augmentation-systems/delivery/$(node -p 'require(process.argv[1]).version' "$src/.claude-plugin/plugin.json")"
mkdir -p "$to" && cp -R "$src/." "$to" && mkdir "$to/.in_use" && [ -z "$FAKE_ALTER" ] || echo altered >> "$to/scripts/start.js"
`;

// a made-up repository, the pinned tools as files here, and the script run on them
function world({ uvOnPath = false, broken = [] } = {}) {
  const d = tmp();
  const src = path.join(d, 'src');
  put(src, `${PLUGIN}/.claude-plugin/plugin.json`, '{ "version": "9.9.9" }');
  put(src, `${PLUGIN}/scripts/start.js`, START);
  put(src, `${PLUGIN}/scripts/lib/manifest.js`, 'module.exports.expandInstances = (t) => t.roles.map((r) => ({ instance: r.id, role: r }));');
  const git = (...a) => execFileSync('git', a, { cwd: src, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'one');
  const tools = { claude: CLAUDE, bd: '#!/bin/sh\necho "bd $*: 0 issues"\n[ -z "$FAKE_BD_FAILS" ]\n', dolt: '#!/bin/sh\n', uv: '#!/bin/sh\necho uv 0\n' };
  const pins = {};
  for (const [name, body] of Object.entries(tools)) {
    put(d, `dl/${name}`, body, 0o755);
    pins[name] = `${name} 1 ${crypto.createHash('sha256').update(body).digest('hex')} - file://${path.join(d, 'dl', name)}`;
  }
  if (uvOnPath) put(d, 'host/uv', tools.uv, 0o755);
  const sha = git('rev-parse', 'HEAD');
  const run = ({ commit = sha, env = {} } = {}) => {
    put(d, 'pins', `# made up\n${Object.values(pins).join('\n')}\n`);
    // no uv of this machine's, and only what the script itself needs
    const bin = path.join(d, 'sys');
    fs.mkdirSync(bin, { recursive: true });
    for (const t of ['bash', 'sh', 'git', 'curl', 'sha256sum', 'tar', 'install', 'diff', 'grep', 'head', 'cat', 'mkdir', 'mktemp', 'rm', 'cp', 'dirname', 'sleep', 'gzip']) {
      const real = spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim();
      if (broken.includes(t)) put(bin, t, '#!/bin/sh\nexit 2\n', 0o755);
      else if (real && !fs.existsSync(path.join(bin, t))) fs.symlinkSync(real, path.join(bin, t));
    }
    if (!fs.existsSync(path.join(bin, 'node'))) fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    const r = spawnSync('bash', [path.join(__dirname, 'first-setup.sh'), src, commit], { encoding: 'utf8', env: { PATH: uvOnPath ? `${path.join(d, 'host')}:${bin}` : bin, TMPDIR: d, FIRST_SETUP_PINS: path.join(d, 'pins'), FIRST_SETUP_WAIT: '0', ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { d, src, sha, pins, run };
}
const last = (r) => r.out.split('\n').filter((l) => l.startsWith('first-setup:')).pop();

test('first-setup: refused without uv, finished with it, under a made-up git identity, and proven', posix, () => {
  const w = world();
  const r = w.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(last(r), `first-setup: proven for ${w.sha}`);
  for (const s of P.STEPS) assert.match(r.out, new RegExp(`^first-setup: step ${s} ok$`, 'm'));
  assert.match(r.out, new RegExp(`^first-setup: installed commit ${w.sha} version 9\\.9\\.9$`, 'm'));
  assert.match(r.out, /uv is missing[\s\S]*install uv:[\s\S]*part 2/);
  assert.doesNotMatch(r.out, /not proven/i);
  assert.equal(P.verdict(w.sha, [{ headSha: w.sha, status: 'completed', conclusion: 'success' }], () => r.out).result, 'proven');
});

test('first-setup: a commit that is not the one under test, or other installed files, fail the run', posix, () => {
  const w = world();
  const other = w.run({ commit: 'a'.repeat(40) });
  assert.equal(other.code, 1, other.out);
  assert.match(last(other), /^first-setup: failed for a{40}: the checkout is at [0-9a-f]{40}, not the commit under test$/);
  const altered = w.run({ env: { FAKE_ALTER: '1' } });
  assert.equal(altered.code, 1, altered.out);
  assert.match(last(altered), /the installed files are not those of the commit/);
});

test('first-setup: a wrong checksum fails and names the tool; a download that keeps failing is not proven', posix, () => {
  const w = world();
  const good = w.pins.dolt;
  w.pins.dolt = good.replace(/ [0-9a-f]{64} /, ` ${'0'.repeat(64)} `);
  const sum = w.run();
  assert.equal(sum.code, 1, sum.out);
  assert.match(last(sum), /failed for .*: dolt 1 does not match its checksum$/);
  w.pins.dolt = `${good}-gone`;
  const gone = w.run();
  assert.equal(gone.code, 0, gone.out);
  assert.equal((gone.out.match(/download of dolt failed \(try \d of 3\)/g) || []).length, 3);
  assert.equal(last(gone), `first-setup: not proven for ${w.sha}: dolt 1 could not be downloaded in 3 tries`);
});

test('first-setup: uv found in the part without it, no refusal, or a missing role folder fail the run', posix, () => {
  assert.match(last(world({ uvOnPath: true }).run()), /failed for .*: uv is found in the part without uv$/);
  assert.match(last(world().run({ env: { FAKE_NO_REFUSAL: '1' } })), /failed for .*: setup without uv did not refuse$/);
  assert.match(last(world().run({ env: { FAKE_EDIT_AFTER: '1' } })), /failed for .*: the team file is not committed$/);
  const r = world().run({ env: { FAKE_SKIP_ROLE: 'builder' } });
  assert.equal(r.code, 1, r.out);
  assert.match(last(r), /the role folder of builder is missing$/);
});

test('first-setup: a setup or a tracker that does not do its part fails the run, and says which', posix, () => {
  for (const [env, why] of [
    [{ FAKE_REFUSAL_BARE: '1' }, /the refusal without uv does not name uv and how to install it$/],
    [{ FAKE_REFUSAL_WRITES: '.delivery' }, /setup without uv wrote first-project\/\.delivery$/],
    [{ FAKE_REFUSAL_WRITES: 'stray' }, /setup without uv changed the project$/],
    [{ FAKE_EXIT_AFTER: '1' }, /setup with uv did not finish$/],
    [{ FAKE_NOT_IN_TEAM: 'builder' }, /the team does not hold every role of the preset$/],
    [{ FAKE_NO_TRACKER: '1' }, /there is no work tracker$/],
    [{ FAKE_BD_FAILS: '1' }, /the work tracker does not answer$/],
  ]) {
    const r = world().run({ env });
    assert.equal(r.code, 1, r.out);
    assert.match(last(r), why);
  }
  const r = world({ broken: ['diff'] }).run();
  assert.equal(r.code, 1, r.out);
  assert.match(last(r), /the installed files could not be compared with the commit$/);
});

test('first-setup: another commit, a failed run and a missing step are no proof', () => {
  const sha = 'b'.repeat(40);
  const other = 'c'.repeat(40);
  const done = { headSha: sha, status: 'completed', conclusion: 'success', url: 'u' };
  const log = (lines) => lines.map((l) => `job\tstep\t2030-01-01T00:00:00Z first-setup: ${l}`).join('\n');
  const full = [...P.STEPS.map((s) => `step ${s} ok`), `proven for ${sha}`];
  const of = (runs, lines = full) => P.verdict(sha, runs, () => log(lines)).result;
  assert.equal(of([done]), 'proven');
  assert.equal(of([]), 'not proven');
  assert.equal(of([{ ...done, headSha: other }]), 'not proven');
  assert.equal(of([{ ...done, status: 'in_progress', conclusion: '' }]), 'not proven');
  assert.match(P.verdict(sha, [{ ...done, status: 'in_progress', conclusion: '' }], () => '').why, /has not finished/);
  for (const conclusion of ['cancelled', 'timed_out', 'skipped']) assert.equal(of([{ ...done, conclusion }]), 'not proven', conclusion);
  assert.equal(of([{ ...done, conclusion: 'failure' }]), 'failed');
  // the newest run of the commit speaks for it
  assert.equal(of([{ ...done, conclusion: 'failure' }, done]), 'failed');
  for (const s of P.STEPS) assert.equal(of([done], full.filter((l) => l !== `step ${s} ok`)), 'not proven', s);
  assert.equal(of([done], full.slice(0, -1)), 'not proven');
  assert.equal(of([done], [...full.slice(0, -1), `proven for ${other}`]), 'not proven');
  assert.equal(of([done], [...full, `not proven for ${sha}: uv could not be downloaded`]), 'not proven');
  const said = [];
  const gh = (a) => (a[1] === 'list' ? JSON.stringify([done]) : log(full));
  assert.equal(P.main([sha], { gh, out: (l) => said.push(l) }), 0);
  assert.equal(P.main([other], { gh, out: (l) => said.push(l) }), 2);
  assert.equal(P.main([sha], { gh: () => { throw new Error('offline'); }, out: (l) => said.push(l) }), 2);
  assert.deepEqual(said.map((l) => l.split(':')[0]), [`proven for ${sha}`, `not proven for ${other}`, `not proven for ${sha}`]);
});

const WORKFLOW = path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows', P.WORKFLOW);
test('first-setup: the job asks for no secret and no write access', { skip: !fs.existsSync(WORKFLOW) && 'not a checkout of the repository' }, () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(text, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal((text.match(/^\s*permissions:/gm) || []).length, 1);
  assert.doesNotMatch(text, /secrets\b|github\.token|GITHUB_TOKEN|: *write\b|write-all|pull_request_target/);
  assert.match(text, /persist-credentials: false/);
  // a pull request that changes the job, its script or its pins runs it before the merge
  assert.match(text, /^ {2}pull_request:\n {4}paths:\n(?: {6}- .*\n)* {6}- 'plugins\/delivery\/scripts\/testing\/first-setup\*'$/m);
});
