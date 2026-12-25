#!/usr/bin/env node
// version-moves.js <repository checkout> <full commit> — the plugin of that commit moves a whole machine from version to
// version with the real `claude plugin` commands, upgrade-teams.js and the watchdog's job file, each as a program: up, held
// on an earlier version, and up again. Run by CI on a new machine (.github/workflows/delivery-version-moves.yml), without a
// sign-in or a secret. It ends with one verdict line: "proven", "failed" (exit 1) or "not proven" (exit 0: claude could not
// be downloaded, which says nothing about the commit). What it prints is public: made-up names only.
// Its three versions are the commit with another number, and with a lowest version to go back to (FLOOR) set in the text:
// no command of the plugin sets a target, so this does, through lib/version-target.js.
// VERSION_MOVES_CLAUDE: another claude version than the pinned one, or "latest". VERSION_MOVES_PINS and VERSION_MOVES_WAIT
// are for its own tests.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const [checkout, SHA] = process.argv.slice(2);
const PLUGIN = path.join('plugins', 'delivery');
const MARKET = 'ai-augmentation-systems';
const ID = `delivery@${MARKET}`;
const [A, B, C] = ['9.9.1', '9.9.2', '9.9.3'];
const W = fs.realpathSync(fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'version-moves.')));
const at = (...p) => path.join(W, ...p);
const say = (s) => console.log(`version-moves: ${s}`);
class Verdict extends Error {}
const fail = (why) => { throw new Verdict(`failed for ${SHA}: ${why}`); };
const check = (ok, why) => { if (!ok) fail(why); };
const put = (f, v, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v), { mode }); };
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// a machine nobody has used: an empty home, and only these programs on PATH, so no service manager is reached
const env = { HOME: at('home'), PATH: at('bin'), TMPDIR: at('tmp'), LANG: 'C.UTF-8', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_PLUGIN_PREFER_HTTPS: '1', DELIVERY_HOST: 'pc', ...(process.env.VERSION_MOVES_PRELOAD ? { NODE_OPTIONS: `--require=${process.env.VERSION_MOVES_PRELOAD}` } : {}) };
const run = (cmd, args, { cwd = W, more = {}, quiet = false } = {}) => {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...more }, encoding: 'utf8', timeout: 600e3, maxBuffer: 64 << 20 });
  const out = `${r.stdout || ''}${r.stderr || ''}${r.error ? r.error.message : ''}`;
  if (!quiet) console.log(`$ ${path.basename(cmd)} ${args.map((a) => a.replace(`${W}/`, '')).join(' ')}\n${out.trim()}\nexit ${r.status}`);
  return { code: r.status, out };
};
const git = (cwd, ...a) => { const r = run('git', a, { cwd, quiet: true }); check(r.code === 0, `git ${a[0]} failed: ${r.out.trim()}`); return r.out.trim(); };
// Claude Code renews the marketplace's copy before an install when it last did so more than 30 seconds ago
const wait = () => spawnSync('sleep', [process.env.VERSION_MOVES_WAIT || '33']);

const clone = at('home', '.claude', 'plugins', 'marketplaces', MARKET);
const scripts = (v) => at('home', '.claude', 'plugins', 'cache', MARKET, 'delivery', v, 'scripts');
const commits = {};
const roots = { acme: at('acme'), garden: at('garden') };
const dirs = Object.fromEntries(Object.keys(roots).flatMap((p) => ['chief-of-staff', 'product-manager'].map((r) => [`${p}/${r}`, at(`${p}-team`, r)])));
const publish = (v) => git(at('src'), 'push', '-qf', at('up.git'), `${commits[v]}:refs/heads/main`);
const copyOn = () => git(clone, 'rev-parse', 'HEAD');
const installs = () => { try { return json(at('home', '.claude', 'plugins', 'installed_plugins.json')).plugins[ID] || []; } catch (err) { return []; } };
const of = (dir) => installs().find((e) => e.projectPath === dir) || {};
// every folder on `v`, from that version's own commit, but those named in `but`: { folder: version }
const all = (v, but = {}) => {
  for (const [k, dir] of Object.entries(dirs)) {
    const want = but[k] || v;
    check(of(dir).version === want && of(dir).gitCommitSha === commits[want], `${k} is on ${of(dir).version} (${of(dir).gitCommitSha}), not on ${want}`);
  }
};
// the library of the installed version, in a program of its own
const lib = (v, text) => { const r = run('node', ['-e', `const VT = require(${JSON.stringify(path.join(scripts(v), 'lib', 'version-target.js'))}); const S = ${JSON.stringify(scripts(v))}; ${text}`], { quiet: true }); check(r.code === 0, `the library of ${v} failed: ${r.out.trim()}`); return r.out.trim(); };
const LEDGER = at('home', '.local', 'state', 'delivery', 'break-glass', 'ledger.ndjson');
const TARGET = at('home', '.local', 'state', 'delivery', 'host-manager', 'target.json');
const row = (v, r) => lib(v, `require(S + '/lib/chain.js').appendEntry(${JSON.stringify(LEDGER)}, ${JSON.stringify(r)})`);
const hold = (runs, to, id) => {
  row(runs, { type: 'open', id, action: 'go-back', words_key: id, at: new Date().toISOString(), target: { commit: commits[to], version: to } });
  const why = lib(runs, `console.log(VT.setTarget(${JSON.stringify(at('home', '.claude'))}, ${JSON.stringify({ commit: commits[to], version: to, reason: 'made up', opening: id, since: new Date().toISOString() })}))`);
  check(why === 'null', `the target ${to} was not set: ${why}`);
};
const end = (runs, id) => { row(runs, { type: 'close', id, at: new Date().toISOString() }); lib(runs, 'VT.endTarget()'); };
const upgrade = (v) => run('node', [path.join(scripts(v), 'upgrade-teams.js')]);
const job = () => { const r = run('node', [path.join(roots.acme, '.delivery', 'watchdog', 'job.js')]); check(r.code === 0, `the automatic job failed, run by its job file: ${r.out.trim().slice(0, 600)}`); return r; };

function tools() {
  let bin = process.env.VERSION_MOVES_CLAUDE;
  const pins = process.env.VERSION_MOVES_PINS || path.join(__dirname, 'first-setup-pins.txt');
  let [, version, sum, , url] = fs.readFileSync(pins, 'utf8').split('\n').find((l) => l.startsWith('claude ')).split(' ');
  const curl = (...a) => spawnSync('curl', ['-fsSL', '--retry', '2', '--connect-timeout', '30', '--max-time', '900', ...a], { encoding: 'utf8' });
  const got = (r, what) => { if (r.status !== 0) throw new Verdict(`not proven for ${SHA}: ${what} could not be downloaded`); return r.stdout; };
  if (bin) {
    const base = url.split(`/${version}/`)[0];
    if (bin === 'latest') bin = got(curl(`${base}/latest`), 'the number of the latest claude').trim();
    check(/^\d+\.\d+\.\d+$/.test(bin), `${JSON.stringify(bin)} is no version of claude`);
    sum = JSON.parse(got(curl(`${base}/${bin}/manifest.json`), `the checksums of claude ${bin}`)).platforms['linux-x64'].checksum;
    url = url.replace(version, bin);
    version = bin;
  }
  fs.mkdirSync(at('real'), { recursive: true });
  got(curl('-o', at('real', 'claude'), url), `claude ${version}`);
  check(crypto.createHash('sha256').update(fs.readFileSync(at('real', 'claude'))).digest('hex') === sum, `claude ${version} does not match its checksum`);
  fs.chmodSync(at('real', 'claude'), 0o755);
  for (const d of ['bin', 'home', 'tmp']) fs.mkdirSync(at(d));
  for (const t of ['git', 'sh', 'bash', 'env', 'ps', 'cat', 'sleep', 'uname', 'which']) { const r = spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim(); if (r) fs.symlinkSync(r, at('bin', t)); }
  fs.symlinkSync(process.execPath, at('bin', 'node'));
  // the real claude for its plugin commands and the list of sessions. A folder named in no-install fails there; anything
  // else is a session, and none may be started here
  put(at('bin', 'claude'), `#!/bin/sh\ncase "$1" in\n  plugin) [ -f "${at('no-install')}" ] && [ "$(cat "${at('no-install')}")" = "$PWD" ] && exit 1; exec "${at('real', 'claude')}" "$@" ;;\n  agents) exec "${at('real', 'claude')}" "$@" ;;\nesac\necho "$*" >> "${at('sessions')}"; exit 1\n`, 0o755);
  say(`claude ${version}, checksum ok`);
}

function machine() {
  const src = path.resolve(checkout);
  check(git(src, 'rev-parse', 'HEAD') === SHA, 'the checkout is not at the commit under test');
  put(at('home', '.gitconfig'), `[user]\n\tname = Version Moves\n\temail = version-moves@localhost\n[init]\n\tdefaultBranch = main\n[url "file://${at('up.git')}"]\n\tinsteadOf = https://github.com/example/market.git\n`);
  git(W, 'init', '-q', '--bare', at('up.git'));
  git(at('up.git'), 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  // CI checks out one commit without its history
  git(at('up.git'), 'config', 'receive.shallowUpdate', 'true');
  git(W, 'clone', '-q', '--no-hardlinks', `file://${src}`, at('src'));
  const edit = (f, re, to) => { const p = at('src', f); const s = fs.readFileSync(p, 'utf8'); check(re.test(s), `${f} has no ${re}`); fs.writeFileSync(p, s.replace(re, to)); };
  edit(path.join(PLUGIN, 'scripts', 'lib', 'version-target.js'), /^const FLOOR = .*;$/m, `const FLOOR = '${A}';`);
  for (const v of [A, B, C]) {
    edit(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), /"version": *"[^"]*"/, `"version": "${v}"`);
    const f = at('src', '.claude-plugin', 'marketplace.json');
    const m = json(f);
    m.plugins.find((p) => p.name === 'delivery').version = v;
    fs.writeFileSync(f, JSON.stringify(m, null, 2));
    git(at('src'), 'commit', '-qam', `version ${v}`);
    commits[v] = git(at('src'), 'rev-parse', 'HEAD');
  }
  const kit = at('src', PLUGIN, 'scripts', 'testing', 'manifest');
  const team = json(path.join(kit, 'team.json'));
  for (const [name, root] of Object.entries(roots)) {
    put(path.join(root, '.delivery', 'team', 'team.json'), { ...team, project: name, prefix: name, roles: team.roles.filter((r) => ['chief-of-staff', 'product-manager'].includes(r.id)) });
    fs.copyFileSync(path.join(kit, 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
    git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'team');
  }
  for (const [k, dir] of Object.entries(dirs)) put(path.join(dir, '.delivery-role.json'), { instance: k.split('/')[1], role: k.split('/')[1], project_root: roots[k.split('/')[0]] });
  put(at('home', '.config', 'delivery', 'host-teams.json'), { teams: Object.values(roots) });
  publish(A);
}

const steps = {
  // what the plugin rests on in claude itself: when this changes, plugin-local.js has to be looked at again
  tool() {
    const dir = at('plain');
    fs.mkdirSync(dir);
    git(dir, 'init', '-q');
    const plugin = (verb, more) => run('claude', ['plugin', verb, ID, '--scope', 'local'], { cwd: dir, more });
    const none = { GIT_ALLOW_PROTOCOL: 'none' };
    check(run('claude', ['plugin', 'marketplace', 'add', 'https://github.com/example/market.git']).code === 0, 'claude plugin marketplace add failed');
    check(plugin('install').code === 0 && of(dir).version === A, 'claude plugin install failed');
    publish(B); wait();
    check(plugin('update').code === 0, 'claude plugin update failed');
    check(of(dir).version === B && copyOn() === commits[B], 'claude plugin update no longer renews the marketplace\'s copy first: whether a held machine still needs its installs without a git transport is to be decided again');
    const back = () => { git(clone, 'fetch', '-q', '--depth', '1', 'origin', commits[A]); git(clone, 'reset', '-q', '--hard', commits[A]); wait(); };
    const held = (verb) => check(plugin(verb, none).code === 0 && of(dir).version === A && of(dir).gitCommitSha === commits[A] && copyOn() === commits[A], `claude plugin ${verb} without a git transport no longer installs what the marketplace's copy holds: a held machine would leave its version`);
    back(); held('update');
    check(plugin('uninstall').code === 0 && !of(dir).version, 'claude plugin uninstall failed');
    wait(); held('install');
    check(plugin('uninstall').code === 0, 'claude plugin uninstall failed');
    fs.rmSync(dir, { recursive: true });
    publish(A);
  },
  // the two programs a wrong release is left with, from the installed copy: when one does not load, only a terminal helps
  'the-way-back-loads': () => {
    const program = (what, file, args, says) => { const r = run('node', [path.join(scripts(A), file), ...args], { cwd: roots.acme }); check(r.code === 0 && says.test(r.out), `${what} (scripts/${file}) of this commit does not load or answer: ${r.out.trim().slice(0, 600)}`); };
    program('the break glass command', 'break-glass.js', ['status'], /^Break glass was not used in the last day\.$/m);
    program('the automatic job', 'watchdog.js', ['check'], /^No stall|^Watchdog: /m);
  },
  'up-without-a-target': () => {
    check(run('node', [path.join(clone, PLUGIN, 'scripts', 'upgrade-teams.js')]).code === 0, 'the first install by upgrade-teams.js failed');
    all(A);
    publish(B); wait();
    check(upgrade(A).code === 0, 'the upgrade failed');
    all(B);
  },
  'a-target-nobody-opened': () => {
    put(TARGET, { commit: commits[A], version: A, reason: 'made up', opening: 'nobody', since: new Date().toISOString() });
    publish(C); wait();
    const r = upgrade(B);
    check(r.code === 0 && /is ignored: no opening of break glass on record names it/.test(r.out), 'a target nobody opened was not ignored and said');
    all(C);
    fs.rmSync(TARGET);
  },
  'down-with-one-folder-failing': () => {
    hold(C, A, 'one'); wait();
    put(at('no-install'), dirs['garden/product-manager']);
    const r = upgrade(C);
    check(r.code === 1 && /garden\/product-manager: update FAILED/.test(r.out), 'the folder that failed is not named');
    all(A, { 'garden/product-manager': C });
    const why = (k) => lib(A, `console.log(require(S + '/lib/team-versions.js').startProblem(${JSON.stringify(roots.garden)}, ${JSON.stringify(dirs[k])}, { config: ${JSON.stringify(at('home', '.claude'))} }))`);
    check(/the version the owner went back to is 9\.9\.1/.test(why('garden/product-manager')) && why('garden/chief-of-staff') === 'null', 'a start is not refused from the folder left behind, or from one that is level');
    const v = run('node', [path.join(roots.garden, '.delivery', 'bin', 'delivery.js'), 'versions.js']);
    check(v.code === 1 && /9\.9\.1 \(the version the owner went back to\)/.test(v.out) && v.out.includes(scripts(A)), 'the launcher does not run the version the machine is held on');
    fs.rmSync(at('no-install')); wait();
    job();
    all(A);
  },
  // a later pass, long after claude would renew the marketplace's copy, and a folder made meanwhile
  'held-over-a-later-pass': () => {
    wait();
    job();
    all(A);
    check(copyOn() === commits[A], 'a later pass moved the marketplace\'s copy off the version the machine is held on');
    const f = path.join(roots.acme, '.delivery', 'team', 'team.json');
    const role = json(path.join(scripts(A), 'testing', 'manifest', 'team.json')).roles.find((r) => r.id === 'spike-researcher');
    put(f, { ...json(f), roles: [...json(f).roles, role] });
    git(roots.acme, 'commit', '-qam', 'one more role');
    const dir = at('acme-team', role.id);
    put(path.join(dir, '.delivery-role.json'), { instance: role.id, role: role.id, project_root: roots.acme });
    wait();
    // the install a setup makes for a new role folder
    const r = lib(A, `console.log(JSON.stringify(require(S + '/start.js').installForFolder(${JSON.stringify(dir)})))`);
    check(JSON.parse(r).ok, `the install of a new folder failed: ${r}`);
    dirs[`acme/${role.id}`] = dir;
    all(A);
    check(upgrade(A).code === 0, 'the new folder was not prepared');
    all(A);
  },
  'a-held-project': () => {
    const f = path.join(roots.garden, '.delivery', 'team', 'team.json');
    put(f, { ...json(f), permission_mode: 'bypassPermissions' });
    end(A, 'one'); hold(A, B, 'two'); wait();
    const r = job();
    all(B, { 'garden/chief-of-staff': A, 'garden/product-manager': A });
    for (const k of ['chief-of-staff', 'product-manager']) check(r.out.includes(`still on ${A}: ${dirs[`garden/${k}`]} (no session is open there`), `the held folder of ${k} is not named`);
    // a person's own run applies it
    check(upgrade(B).code === 0, 'the upgrade by hand did not take up the held project');
    all(B);
  },
  'no-network': () => {
    end(B, 'two'); hold(B, A, 'three');
    fs.renameSync(at('up.git'), at('gone.git')); wait();
    check(upgrade(B).code === 0, 'a machine without a network did not go back');
    all(A);
    end(A, 'three');
    const r = upgrade(A);
    check(r.code === 1 && /the marketplace was not refreshed/.test(r.out), 'an upgrade without a network is not said');
    all(A);
    fs.renameSync(at('gone.git'), at('up.git'));
  },
  'up-by-the-job': () => {
    wait();
    job();
    all(C);
    check(copyOn() === commits[C], 'the marketplace\'s copy is not on the newest');
    check(!fs.existsSync(at('sessions')), `a session was asked for: ${fs.existsSync(at('sessions')) && fs.readFileSync(at('sessions'), 'utf8')}`);
  },
};

let verdict;
try {
  check(checkout && /^[0-9a-f]{40}$/.test(SHA || ''), 'usage: version-moves.js <repository checkout> <full commit>');
  tools();
  machine();
  for (const [name, step] of Object.entries(steps)) {
    say(`step ${name}`);
    step();
    // the job's own file, as the watchdog's install writes it
    if (name === 'up-without-a-target') lib(B, `const f = ${JSON.stringify(path.join(roots.acme, '.delivery', 'watchdog', 'job.js'))}; const fs = require('fs'); fs.mkdirSync(require('path').dirname(f), { recursive: true }); fs.writeFileSync(f, require(S + '/watchdog.js').shimBody(${JSON.stringify(roots.acme)}, require('path').dirname(S), null))`);
    say(`step ${name} ok`);
  }
  verdict = `proven for ${SHA}`;
} catch (err) { verdict = err instanceof Verdict ? err.message : `failed for ${SHA}: ${err.stack}`; }
say(verdict);
fs.rmSync(W, { recursive: true, force: true });
process.exitCode = verdict.startsWith('failed') ? 1 : 0;
