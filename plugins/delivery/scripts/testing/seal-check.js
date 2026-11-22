#!/usr/bin/env node
// scripts/testing/seal-check.js — the proof that a test run leaves nothing in the host's /tmp, even
// when it is killed mid-way (hjx, dec-chief-of-staff-000014). Run it outside any sealed run (CI runs it
// as its own step): it starts run-tests.js on a fixture test that writes into /tmp and then waits,
// kills the runner with SIGKILL once the fixture is writing, and compares the host's /tmp before and
// after. Then it runs a command from a checkout under the host's /tmp in a fresh seal and checks that
// the checkout, and nothing else of /tmp, is visible. Then the caps, which only a run started from
// outside a seal can reach (the suite runs sealed, and a seal cannot be nested): a run capped at 8 MB
// whose fixture writes 16 MB into /tmp must get ENOSPC there with the host's /tmp unchanged, and a run
// capped at 500 inodes whose fixture makes 3000 files must be stopped by the inode guard reading the
// sealed tmpfs's own counters (statfs). Last, a run started inside a seal made the way delivery 0.43.18
// and earlier make it (DELIVERY_SEAL_ACTIVE=1, no token), as an installed plugin's review-run.js does with
// a pull request's own runner, must run, and a run nested in it must still be held to a token. Exit 0 when all hold; 1 with what failed; 2 when it cannot run
// here (no bwrap, or already inside a seal). It also proves a sealed process cannot reach the host's loopback
// and that a seal that cannot be created runs nothing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const R = require('./run-tests.js');

// pids whose command line names this file (host-visible, whatever pid namespace they run in)
function running(file) {
  const out = [];
  for (const p of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try { if (fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes(file)) out.push(p); } catch (e) { /* gone */ }
  }
  return out;
}

// A product checkout under the host's /tmp (a review clone, a CI workspace) stays visible in a fresh
// seal, while the rest of the host's /tmp stays hidden (Copilot on #117): the runner binds the
// directory it runs in back over its private /tmp.
function checkoutVisible() {
  const dir = fs.mkdtempSync(path.join('/tmp', 'seal-check-checkout-'));
  try {
    fs.writeFileSync(path.join(dir, 'marker'), 'checkout\n');
    const env = { ...process.env };
    delete env.DELIVERY_SEAL_ACTIVE;
    const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', 'cat marker && ls -A /tmp'], { cwd: dir, env, encoding: 'utf8', timeout: 60000 });
    const lines = String(r.stdout || '').trim().split('\n');
    if (r.status !== 0 || lines[0] !== 'checkout') { console.error(`seal-check: FAILED, a checkout under /tmp is not visible in a fresh seal (exit ${r.status}): ${String(r.stderr || '').slice(-300)}`); return 1; }
    // what the seal may show of /tmp: the top-level entries of the paths the runner keeps, this
    // checkout and the plugin itself when it lives under /tmp too (Copilot on #117); nothing else
    const expected = [...new Set(R.keepPaths([dir, path.join(__dirname, '..', '..')]).map((p) => p.split('/')[2]))].sort();
    // the runner's own seal token lives on the private tmpfs, not the host's /tmp
    const seen = lines.slice(1).filter((f) => f && f !== R.SEAL_FILE && f !== R.HOST_NET_FILE && f !== path.basename(R.SEAL_HOME)).sort();
    if (seen.join(' ') !== expected.join(' ')) { console.error(`seal-check: FAILED, the seal shows ${seen.join(' ') || 'nothing'} of the host's /tmp, not just ${expected.join(' ')}`); return 1; }
    console.log('seal-check: a checkout under /tmp is visible in a fresh seal, and nothing else of the host\'s /tmp is');
    return 0;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// the host's /tmp itself, whatever TMPDIR says: it is the mount the seal hides
const host = '/tmp';

// one sealed run of a fixture test, to its end: { status, stderr, result } where result is what the
// fixture wrote to its result file (outside /tmp, which the sealed run cannot share)
function sealedRun(body, extraEnv) {
  const dir = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  const fixture = path.join(dir, 'cap.test.js');
  const result = path.join(dir, 'result');
  fs.writeFileSync(fixture, `const test = require('node:test');\nconst fs = require('fs');\nconst path = require('path');\nconst RESULT = ${JSON.stringify(result)};\n${body}\n`);
  return new Promise((resolve) => {
    let stderr = '';
    const runner = spawn(process.execPath, [path.join(__dirname, 'run-tests.js')], { env: { ...process.env, DELIVERY_TEST_FILES: fixture, ...extraEnv }, stdio: ['ignore', 'ignore', 'pipe'] });
    runner.stderr.on('data', (d) => { stderr += d; });
    const done = (status, err) => {
      let out = null;
      try { out = fs.readFileSync(result, 'utf8'); } catch (e) { /* none */ }
      fs.rmSync(dir, { recursive: true, force: true });
      resolve({ status, stderr: err ? `${stderr}${err.message}` : stderr, result: out });
    };
    runner.on('error', (err) => done(null, err));
    runner.on('exit', (code) => done(code));
  });
}

// the size cap: writing past it fails with ENOSPC inside the run, and nothing reaches the host's /tmp
async function sizeCapCheck() {
  const marker = `seal-cap-${process.pid}-${Date.now()}`;
  const before = fs.readdirSync(host).filter((f) => f.startsWith(marker)).length;
  const r = await sealedRun(`test('fills /tmp past its cap', () => {
  const chunk = Buffer.alloc(1024 * 1024, 1);
  let code = 'no error';
  let mb = 0;
  try { for (; mb < 16; mb++) fs.appendFileSync(path.join('/tmp', ${JSON.stringify(marker)}), chunk); } catch (e) { code = e.code; }
  fs.writeFileSync(RESULT, JSON.stringify({ code, mb }));
});`, { DELIVERY_TEST_TMP_MB: '8' });
  const after = fs.readdirSync(host).filter((f) => f.startsWith(marker)).length;
  let o = null;
  try { o = JSON.parse(r.result); } catch (e) { /* none */ }
  if (!o) return `the size-cap fixture never reported (exit ${r.status}: ${r.stderr.trim().slice(-200)})`;
  if (o.code !== 'ENOSPC') return `writing 16 MB into a run capped at 8 MB ended with ${o.code} after ${o.mb} MB, not ENOSPC`;
  if (after !== before) return `the size-cap run left its file in ${host}`;
  console.log(`seal-check: a run capped at 8 MB got ENOSPC after ${o.mb} MB in its /tmp; ${host} unchanged`);
  return null;
}

// the inode cap: the guard reads the sealed tmpfs's own counters and stops the suite past the cap
async function inodeCapCheck() {
  const r = await sealedRun(`test('makes files past the inode cap', async () => {
  const d = fs.mkdtempSync(path.join('/tmp', 'many-'));
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(d, String(i)), '');
  fs.writeFileSync(RESULT, 'made');
  await new Promise((r) => setTimeout(r, 15000));
});`, { DELIVERY_TEST_TMP_INODES: '500' });
  if (r.result !== 'made') return `the inode-cap fixture never made its files (exit ${r.status}: ${r.stderr.trim().slice(-200)})`;
  if (r.status !== 1 || !/passed its inode cap \(\d+ > 500\); stopping the suite/.test(r.stderr)) return `a sealed run past 500 inodes was not stopped by the guard (exit ${r.status}: ${r.stderr.trim().slice(-200)})`;
  console.log('seal-check: a sealed run past its 500-inode cap was stopped by the guard on its tmpfs counters');
  return null;
}

// a seal of 0.43.18 or earlier: bwrap with the old argv and DELIVERY_SEAL_ACTIVE=1, no token file. This
// runner inside it runs its command, and its nested run with a stray DELIVERY_SEAL_ACTIVE=1 is refused
// (review of #125)
async function olderSealCheck() {
  const env = { ...process.env, DELIVERY_SEAL_ACTIVE: '1' };
  delete env.DELIVERY_SEALED_RUN;
  const runner = path.join(__dirname, 'run-tests.js');
  const nested = `DELIVERY_SEAL_ACTIVE=1 ${JSON.stringify(process.execPath)} ${JSON.stringify(runner)} -- true; echo "nested:$?"`;
  const [cmd, args] = R.sealArgs(R.bwrapPath(process.env), R.caps({}), [process.execPath, runner, '--', `echo ran; ${nested}`], R.keepPaths([process.cwd(), path.join(__dirname, '..', '..')]));
  const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 60000 });
  const out = String(r.stdout || '');
  if (r.status !== 0 || !/^ran$/m.test(out)) return `a run inside a 0.43.18 seal did not run its command (exit ${r.status}: ${String(r.stderr || '').trim().slice(-300)})`;
  if (!/^nested:2$/m.test(out) || !/DELIVERY_SEAL_ACTIVE is set, but this run is not in a seal/.test(r.stderr)) return `a nested run with a stray DELIVERY_SEAL_ACTIVE=1 inside a 0.43.18 seal was not refused (${out.trim()})`;
  console.log('seal-check: a run inside a 0.43.18 seal ran its command, and a stray DELIVERY_SEAL_ACTIVE=1 nested in it was refused');
  return null;
}

// A sealed run has a network of its own: a process in it, even one started with an empty environment (which
// loses the seal's mark), cannot reach a listener on the host's loopback, and its own loopback works for a
// test's fake server. The same probe run outside the seal reaches the listener, so the refusal means something.
async function networkCheck() {
  const net = require('net');
  const dir = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  const probe = path.join(dir, 'probe.js');
  fs.writeFileSync(probe, `const net = require('net');
const port = Number(process.argv[2]);
const own = process.argv[3] === 'own';
const go = (done) => { const c = net.connect(port, '127.0.0.1'); c.on('connect', () => { console.log('reached'); c.destroy(); done(); }); c.on('error', (e) => { console.log('refused ' + e.code); done(); }); };
if (own) { const s = net.createServer((x) => x.destroy()); s.on('error', (e) => { console.log('no loopback ' + e.code); }); s.listen(port, '127.0.0.1', () => go(() => s.close())); } else go(() => {});
`);
  const host = net.createServer((c) => c.destroy());
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
  const { port } = host.address();
  try {
    const env = { ...process.env };
    delete env.DELIVERY_SEAL_ACTIVE;
    const outside = await new Promise((resolve) => { const p = spawn(process.execPath, [probe, String(port)], { env }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('close', () => resolve(o.trim())); });
    if (outside !== 'reached') return `the probe outside a seal did not reach the host listener (${outside})`;
    const sealed = (mode) => new Promise((resolve) => {
      const p = spawn(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', `env -i ${process.execPath} ${probe} ${port}${mode}`], { cwd: dir, env });
      let o = '';
      p.stdout.on('data', (d) => { o += d; });
      p.on('close', (status) => resolve({ status, out: o.trim() }));
    });
    const reach = await sealed('');
    if (!/^refused /m.test(reach.out)) return `a process with an empty environment inside a seal was not refused the host's loopback (${reach.out || `exit ${reach.status}`})`;
    // the seal keeps the host's namespace on record: on a host with a lone loopback, the only proof of a private one
    const recorded = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', `cat /tmp/${R.HOST_NET_FILE}; echo; readlink /proc/self/ns/net`], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    const [onRecord, inSeal] = String(recorded.stdout || '').trim().split('\n');
    if (onRecord !== fs.readlinkSync('/proc/self/ns/net') || !inSeal || inSeal === onRecord) return `the seal did not record the host's network namespace (on record ${onRecord}, in the seal ${inSeal})`;
    // no environment variable keeps the network, whatever it is called
    for (const k of ['DELIVERY_TEST_KEEP_NETWORK', 'DELIVERY_KEEP_NETWORK', 'KEEP_NETWORK', 'DELIVERY_TEST_NETWORK']) {
      const asked = await new Promise((resolve) => {
        const p = spawn(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', `${process.execPath} ${probe} ${port}`], { cwd: dir, env: { ...env, [k]: '1' } });
        let o = '';
        p.stdout.on('data', (d) => { o += d; });
        p.on('close', () => resolve(o.trim()));
      });
      if (!/^refused /m.test(asked)) return `${k}=1 kept the network for a sealed run (${asked})`;
    }
    const own = await sealed(' own');
    if (!/^reached$/m.test(own.out)) return `a test server on the seal's own loopback could not be reached (${own.out || `exit ${own.status}`})`;
  } finally {
    host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('seal-check: a process with an empty environment in a seal cannot reach the host loopback, and its own loopback works');
  return null;
}

// Where the seal cannot be created (a host that refuses the namespaces), the run fails with bubblewrap's
// error: the command is never run unsealed, where it could reach a service on the host.
function noSealCheck() {
  const dir = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  try {
    const fake = path.join(dir, 'bwrap');
    fs.writeFileSync(fake, '#!/bin/sh\necho "bwrap: No permissions to create a new namespace" >&2\nexit 1\n', { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    delete env.DELIVERY_SEAL_ACTIVE;
    const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', 'echo ran-without-a-seal'], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    if (r.status === 0 || /ran-without-a-seal/.test(String(r.stdout))) return `a run whose seal could not be created went ahead (exit ${r.status}: ${String(r.stdout).trim().slice(0, 100)})`;
    if (!/No permissions to create a new namespace/.test(String(r.stderr))) return `a run whose seal could not be created did not say why (${String(r.stderr).trim().slice(0, 120)})`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('seal-check: a run whose seal cannot be created fails with the reason and runs nothing');
  return null;
}

// The one way to keep the network, end to end: a copy of the runner beside a review-run.js of its own reaches
// the host listener and says so; the same word from any other parent is refused and runs nothing.
async function keepNetworkCheck() {
  const net = require('net');
  const dir = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  const host = net.createServer((c) => c.destroy());
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
  const { port } = host.address();
  try {
    const scripts = path.join(dir, 'scripts');
    fs.mkdirSync(path.join(scripts, 'testing'), { recursive: true });
    for (const f of ['run-tests.js', 'sweep.js']) fs.copyFileSync(path.join(__dirname, f), path.join(scripts, 'testing', f));
    const probe = path.join(dir, 'probe.js');
    fs.writeFileSync(probe, `const c = require('net').connect(${port}, '127.0.0.1'); c.on('connect', () => { console.log('reached'); c.destroy(); }); c.on('error', (e) => console.log('refused ' + e.code));\n`);
    const line = `${process.execPath} ${probe}`;
    fs.writeFileSync(path.join(scripts, 'review-run.js'), `const r = require('child_process').spawn(process.execPath, [${JSON.stringify(path.join(scripts, 'testing', 'run-tests.js'))}, '--keep-network-for-review', '--', process.argv[2] || ${JSON.stringify(line)}], { stdio: 'inherit' });\nr.on('close', (c) => process.exit(c === null ? 1 : c));\n`);
    const env = { ...process.env };
    delete env.DELIVERY_SEAL_ACTIVE;
    const run = (args) => new Promise((resolve) => {
      const p = spawn(process.execPath, args, { cwd: dir, env });
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (status) => resolve({ status, out, err }));
    });
    const kept = await run([path.join(scripts, 'review-run.js')]);
    if (kept.status !== 0 || !/^reached$/m.test(kept.out)) return `review-run's run did not keep the network (exit ${kept.status}: ${kept.out.trim()} ${kept.err.trim().slice(0, 160)})`;
    if (!/the network is KEPT/.test(kept.err)) return 'a run that kept the network did not say so';
    // this plugin's suite, started under another name so nothing in the line gives it away, stops in that seal
    const ranMark = path.join(dir, 'suite-ran');
    const fixture = path.join(dir, 'fixture.test.js');
    fs.writeFileSync(fixture, `require('fs').writeFileSync(${JSON.stringify(ranMark)}, 'ran');\nrequire('node:test')('x', () => {});\n`);
    const renamed = path.join(scripts, 'testing', 'renamed-runner.js');
    fs.copyFileSync(path.join(__dirname, 'run-tests.js'), renamed);
    fs.writeFileSync(path.join(dir, 'suite.sh'), `DELIVERY_TEST_FILES=${fixture} exec ${process.execPath} ${renamed}\n`);
    const suite = await run([path.join(scripts, 'review-run.js'), `sh ${path.join(dir, 'suite.sh')}`]);
    if (suite.status === 0 || fs.existsSync(ranMark) || !/runs only in a private network/.test(suite.err)) return `the suite ran in a seal that kept the network (exit ${suite.status}: ${suite.err.trim().slice(0, 160)})`;
    const other = await run([path.join(scripts, 'testing', 'run-tests.js'), '--keep-network-for-review', '--', line]);
    if (other.status !== 2 || /reached/.test(other.out) || !/review-run\.js's alone/.test(other.err)) return `the word from another parent was not refused (exit ${other.status}: ${other.out.trim()})`;
  } finally {
    host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('seal-check: only review-run.js keeps the network, and the run says so; the suite under another name stops in that seal; the same word from another parent runs nothing');
  return null;
}

// The run the owner recorded as unsealed, end to end with a stand-in for the record's check: a process in it
// has the mark, and still has it after clearRoleEnv, the first statement of every test file.
function unsealedMarkCheck() {
  const dir = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  try {
    const scripts = path.join(dir, 'scripts');
    fs.mkdirSync(path.join(scripts, 'testing'), { recursive: true });
    for (const f of ['run-tests.js', 'sweep.js', 'role-env.js']) fs.copyFileSync(path.join(__dirname, f), path.join(scripts, 'testing', f));
    // the opt-out reads the verified chain through the gates' owner check, so the copy carries lib/ and
    // the stand-in answers as verify does for a decision resting on the owner's own input
    fs.cpSync(path.join(__dirname, '..', 'lib'), path.join(scripts, 'lib'), { recursive: true });
    const standIn = (source) => `console.log(JSON.stringify({ ok: true, chain: [{ id: 'dec-seal-check-1', kind: 'decision' }, { id: 'in-seal-000001', kind: 'input', source: '${source}' }] }));\n`;
    fs.writeFileSync(path.join(scripts, 'operator.js'), standIn('human'));
    const show = path.join(dir, 'show.js');
    fs.writeFileSync(show, `console.log('before=' + process.env.DELIVERY_UNSEALED_TEST_RUN);\nrequire(${JSON.stringify(path.join(scripts, 'testing', 'role-env.js'))}).clearRoleEnv();\nconsole.log('after=' + process.env.DELIVERY_UNSEALED_TEST_RUN);\n`);
    const env = { ...process.env, DELIVERY_TEST_UNSEALED: '1', DELIVERY_TEST_UNSEALED_RECORD: 'dec-seal-check-1' };
    delete env.DELIVERY_SEAL_ACTIVE;
    const r = spawnSync(process.execPath, [path.join(scripts, 'testing', 'run-tests.js'), '--', `${process.execPath} ${show}`], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    // a record that verifies and rests on another session's message is no opt-out: nothing runs
    fs.writeFileSync(path.join(scripts, 'operator.js'), standIn('peer'));
    const refused = spawnSync(process.execPath, [path.join(scripts, 'testing', 'run-tests.js'), '--', `${process.execPath} ${show}`], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    if (refused.status === 0 || /^before=/m.test(refused.stdout)) return `a run on a record that is not the owner's was not refused (exit ${refused.status})`;
    if (r.status !== 0 || !/^before=1$/m.test(r.stdout) || !/^after=1$/m.test(r.stdout)) return `the owner-recorded unsealed run lost its mark (exit ${r.status}: ${String(r.stdout).trim().replace(/\n/g, ' ')} ${String(r.stderr).trim().slice(0, 120)})`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('seal-check: a run the owner recorded as unsealed carries its mark, and clearRoleEnv keeps it; a record that is not the owner\'s runs nothing');
  return null;
}

// A process in a seal, even with an empty environment (which resolves the real home from the password
// database), cannot write to the real home or see the user's sockets, and can still write to its own
// checkout. It asks with access(2) and a directory listing: if the seal were broken, this check must not
// be what writes to the owner's home or connects to a live service.
function homeCheck() {
  const home = os.userInfo().homedir;
  const runtime = `/run/user/${process.getuid()}`;
  try { fs.accessSync(home, fs.constants.W_OK); } catch (e) { return `the real home ${home} is not writable outside a seal (${e.code}), so a refusal inside one proves nothing`; }
  const dir = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  try {
    const probe = path.join(dir, 'probe.js');
    fs.writeFileSync(probe, `const fs = require('fs');
const os = require('os');
const path = require('path');
const [home, runtime, own] = process.argv.slice(2);
const can = (p) => { try { fs.accessSync(p, fs.constants.W_OK); return 'writable'; } catch (e) { return e.code; } };
let entries = [];
try { entries = fs.readdirSync(runtime); } catch (e) { /* absent */ }
let wrote = false;
try { fs.writeFileSync(path.join(own, 'wrote'), 'x'); wrote = true; } catch (e) { /* reported */ }
console.log(JSON.stringify({ homedir: os.homedir(), home: can(home), entries, wrote }));
`);
    const line = `${JSON.stringify(process.execPath)} ${JSON.stringify(probe)} ${JSON.stringify(home)} ${JSON.stringify(runtime)} ${JSON.stringify(dir)}`;
    const env = { ...process.env };
    delete env.DELIVERY_SEAL_ACTIVE;
    for (const [name, cmd] of [['its environment', line], ['an empty environment', `env -i ${line}`]]) {
      const r = spawnSync(process.execPath, [path.join(__dirname, 'run-tests.js'), '--', cmd], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
      let o = null;
      try { o = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch (e) { /* reported */ }
      if (!o) return `the home probe with ${name} never reported (exit ${r.status}: ${String(r.stderr).trim().slice(-200)})`;
      if (o.home !== 'EROFS') return `a process with ${name} in a seal found the real home ${o.home}, not read-only`;
      if (o.entries.length) return `a process with ${name} in a seal can see ${o.entries.join(' ')} in the user's runtime directory`;
      if (!o.wrote) return `a process with ${name} in a seal could not write to its own checkout`;
      if (name === 'its environment' && o.homedir !== R.SEAL_HOME) return `a sealed run's home is ${o.homedir}, not its private ${R.SEAL_HOME}`;
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('seal-check: a process in a seal, with or without its environment, cannot write to the real home or see the user\'s sockets, and can write to its checkout');
  return null;
}

async function main() {
  if (process.env.DELIVERY_SEAL_ACTIVE && process.env.DELIVERY_SEAL_ACTIVE !== '0') { console.error('seal-check: run it outside a sealed run'); return 2; }
  if (!R.bwrapPath(process.env)) { console.error('seal-check: bubblewrap (bwrap) not found: a run cannot be sealed on this host'); return 2; }
  const killed = await killCheck();
  if (killed !== 0) return killed;
  const visible = checkoutVisible();
  if (visible !== 0) return visible;
  for (const check of [homeCheck, sizeCapCheck, inodeCapCheck, olderSealCheck, networkCheck, noSealCheck, keepNetworkCheck, unsealedMarkCheck]) {
    const problem = await check();
    if (problem) { console.error(`seal-check: FAILED, ${problem}`); return 1; }
  }
  return 0;
}

// a run killed while writing into /tmp dies with its parent and leaves nothing there
function killCheck() {
  // the fixture and its ready signal live outside /tmp, which the sealed run cannot see: a directory
  // beside this check, created here and removed at the end
  const signal = fs.mkdtempSync(path.join(__dirname, '.seal-check-'));
  const marker = `sealed-marker-${process.pid}-${Date.now()}`;
  const fixture = path.join(signal, 'writes-and-waits.test.js');
  fs.writeFileSync(fixture, `const test = require('node:test');
const fs = require('fs');
const path = require('path');
test('writes into /tmp and waits', async () => {
  for (let i = 0; i < 50; i++) fs.mkdirSync(path.join('/tmp', ${JSON.stringify(marker)} + '-' + i), { recursive: true });
  fs.writeFileSync(${JSON.stringify(path.join(signal, 'ready'))}, 'ready');
  await new Promise((r) => setTimeout(r, 60000));
});
`);
  const runner = spawn(process.execPath, [path.join(__dirname, 'run-tests.js')], { env: { ...process.env, DELIVERY_TEST_FILES: fixture }, stdio: 'ignore' });
  return new Promise((resolve) => {
    const started = Date.now();
    // a runner that cannot start (EAGAIN under process pressure) emits 'error', not 'exit': stop
    // polling, remove the fixture directory and fail with the reason (Copilot on #111)
    runner.on('error', (err) => {
      clearInterval(poll);
      fs.rmSync(signal, { recursive: true, force: true });
      console.error(`seal-check: could not start run-tests.js (${err.message}); nothing proven`);
      resolve(1);
    });
    const poll = setInterval(() => {
      if (fs.existsSync(path.join(signal, 'ready')) || Date.now() - started > 30000) {
        clearInterval(poll);
        const wasReady = fs.existsSync(path.join(signal, 'ready'));
        const aliveBefore = running(fixture);
        runner.kill('SIGKILL');
        setTimeout(() => {
          // the sandbox died with its parent: no process still runs the fixture (an unchanged /tmp alone
          // would not prove it; a live sandbox hides its files too)
          const aliveAfter = running(fixture);
          fs.rmSync(signal, { recursive: true, force: true });
          // this invocation's own markers only: other processes may use /tmp meanwhile
          const markers = fs.readdirSync(host).filter((f) => f.startsWith(marker));
          if (!wasReady || !aliveBefore.length) { console.error('seal-check: the fixture never started writing; nothing proven'); return resolve(1); }
          if (aliveAfter.length) { console.error(`seal-check: FAILED, the sandboxed run outlived its killed parent (pids ${aliveAfter.join(', ')})`); for (const p of aliveAfter) { try { process.kill(Number(p), 'SIGKILL'); } catch (e) { /* gone */ } } return resolve(1); }
          if (markers.length) { console.error(`seal-check: FAILED, ${markers.length} of this run's markers left in ${host}`); return resolve(1); }
          console.log(`seal-check: a run killed while writing 50 directories into /tmp died with its parent and left nothing in ${host}`);
          return resolve(0);
        }, 2500);
      }
    }, 200);
  });
}

module.exports = { main, checkoutVisible };
if (require.main === module) main().then((code) => process.exit(code));
