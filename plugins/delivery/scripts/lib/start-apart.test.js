// scripts/lib/start-apart.test.js — a role session the plugin starts is that role from its first command, while the
// command that started it still runs; a session inside another one is still refused. The processes are real: stand-ins
// for Claude Code (testing/fake-procs.js) in the role folders of a scratch team.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { seatedTeam } = require('../testing/seated-team.js');
const { startInSession, standInFile } = require('../testing/fake-procs.js');
const { spawn } = require('./start-apart.js');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const until = async (f, ms = 40000) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 50)); } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (err) { return ''; } };

// a team, and a role command of any session: it writes who it is taken for, then stays as a session's does
function scratch() {
  const t = seatedTeam('example', { commit: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apart-'));
  const lib = (f) => JSON.stringify(path.join(__dirname, f));
  const file = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  const asks = file('asks.js', `const fs = require('fs');
    let said; try { const w = require(${lib('gate-context.js')}).whoAmI(); said = 'is ' + w.instance; } catch (err) { said = err.message; }
    fs.writeFileSync(process.argv[2] + '.part', said); fs.renameSync(process.argv[2] + '.part', process.argv[2]);
    setTimeout(() => {}, 60000);`);
  // starts a session of each named role, by one of the plugin's two ways, and waits as a start pass does
  const starts = file('starts.js', `const [way, ...roles] = process.argv.slice(2);
    for (const r of roles) {
      const [cwd, out] = r.split('=');
      const args = [${JSON.stringify(standInFile())}, cwd, process.execPath, ${JSON.stringify(asks)}, out];
      const o = { cwd, env: process.env, logPath: out + '.log' };
      const pid = way === 'pass' ? require(${lib('../team-revive.js')}).spawnRemote(process.execPath, args, o)
        : require(${lib('role-scope.js')}).startRole(process.execPath, args, { ...o, instance: 'x', systemdRun: null }).pid;
      require('fs').writeFileSync(out + '.pid', String(pid));
    }
    setTimeout(() => {}, 60000);`);
  const out = (n) => path.join(dir, n);
  const running = [];
  const start = (from, way, ...roles) => { const p = startInSession(t.dir(from), process.execPath, [starts, way, ...roles.map((r) => `${t.dir(r)}=${out(r)}`)], { detached: true, stdio: 'ignore' }); running.push(p.pid); return p; };
  const end = () => { for (const p of [...running, ...fs.readdirSync(dir).filter((f) => f.endsWith('.pid')).map((f) => Number(read(out(f))))]) { try { process.kill(-p, 'SIGKILL'); } catch (err) { /* gone */ } } };
  return { t, dir, asks, out, start, end, running };
}

test('a role that is started runs its commands as itself while the start still waits, whoever starts it and beside a second start', async () => {
  const s = scratch();
  try {
    const first = s.start('chief-of-staff', 'pass', 'builder-1', 'product-manager');
    const second = s.start('staffing', 'wake', 'delivery-lead');
    for (const r of ['builder-1', 'product-manager', 'delivery-lead']) assert.equal(await until(() => read(s.out(r))), `is ${r}`, r);
    assert.ok(alive(first.pid) && alive(second.pid), 'both starts still run');
    for (const r of ['builder-1', 'delivery-lead']) assert.ok(alive(Number(read(s.out(`${r}.pid`)))), 'the number given back is the session\'s own');
  } finally { s.end(); }
});

test('a session, a helper or a role command run inside another role\'s session is refused as before, and the refusal says when to try again', async () => {
  const s = scratch();
  try {
    // the Chief of Staff's session runs a session in the builder's folder and waits for it: one inside the other
    const p = startInSession(s.t.dir('chief-of-staff'), process.execPath, [standInFile(), s.t.dir('builder-1'), process.execPath, s.asks, s.out('inside')], { cmdCwd: s.t.dir('builder-1'), detached: true, stdio: 'ignore' });
    s.running.push(p.pid);
    const said = await until(() => read(s.out('inside')));
    assert.match(said, /more than one role folder .*one session inside another, so the role is not clear/);
    assert.match(said, /A session that was only just started can stand under the one that started it for a minute: run the same command again then, and tell the Chief of Staff if it is still refused/);
    // a role command from another role's folder is the caller's own
    const q = startInSession(s.t.dir('chief-of-staff'), process.execPath, [s.asks, s.out('visit')], { cmdCwd: s.t.dir('builder-1'), detached: true, stdio: 'ignore' });
    s.running.push(q.pid);
    assert.equal(await until(() => read(s.out('visit'))), 'is chief-of-staff');
  } finally { s.end(); }
});

test('spawn: the output goes to the log, a program that is not there and a folder that is not there are said', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apart-'));
  const log = path.join(dir, 'x.log');
  const fd = fs.openSync(log, 'a');
  const go = (bin, args, cwd = dir) => { let err = null; const c = spawn(bin, args, { cwd, env: { ...process.env, SAID: 'by env' }, stdio: ['ignore', fd, fd] }); c.on('error', (e) => { err = e.message; }); c.unref(); return { pid: c.pid, err }; };
  const ran = go(process.execPath, ['-e', 'console.log(process.cwd(), process.env.SAID, process.argv[1]); console.error("and this")', '--', 'one "two"  three']);
  assert.ok(ran.pid > 1 && ran.err === null);
  assert.ok(await until(() => /and this/.test(read(log))));
  assert.match(read(log), new RegExp(`^${fs.realpathSync(dir)} by env one "two"  three$`, 'm'));
  const gone = go(path.join(dir, 'no-such'), []);
  assert.equal(gone.pid, undefined);
  assert.match(gone.err, /ENOENT/);
  assert.equal(go(process.execPath, ['-e', '1'], path.join(dir, 'nowhere')).pid, undefined);
  fs.closeSync(fd);
  // the start that uses it logs the reason and gives no number back
  const start = path.join(dir, 'start.log');
  assert.equal(require('../team-revive.js').spawnRemote(path.join(dir, 'no-such'), [], { cwd: dir, env: process.env, logPath: start }), null);
  assert.match(read(start), /^team-revive: could not start .*ENOENT/);
});
