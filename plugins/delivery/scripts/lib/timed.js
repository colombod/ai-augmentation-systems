// scripts/lib/timed.js — run a program beside others, each with its own time limit.
//
// A status that asks its sources one after the other is as slow as all of them together, and one that hangs keeps the
// rest unsaid. run() never throws and ends half a second past its limit at most: the program's whole process group is stopped then
// (what it started goes with it), and the answer says why there is none. Only node's own modules are used, so it works
// when the rest of the plugin does not.
const { spawn } = require('child_process');

const live = new Set();
const signal = (child, s) => { try { process.kill(-child.pid, s); } catch (err) { /* gone */ } };
const stop = (child) => { signal(child, 'SIGKILL'); live.delete(child); };
// asked to end first, so a database can put its files down, and stopped this much later when it did not
const GRACE_MS = 500;
// a caller that ends early (Ctrl-C, a killed session) leaves nothing running: a group of its own does not end with it
let watching = false;
function watchEnd() {
  if (watching) return;
  watching = true;
  process.on('exit', () => { for (const c of [...live]) stop(c); });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => process.exit(1));
}

const secs = (ms) => (ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`);

// -> { ok, out, why?, timedOut?, missing? }
function run(cmd, args, { ms = 10000, cwd, env = process.env, input = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let late = false;
    let child;
    const out = [];
    const err = [];
    const text = (x) => Buffer.concat(x).toString('utf8');
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const failed = (e) => end({ ok: false, out: '', why: e.code === 'ENOENT' ? `${cmd} is not installed here, or its folder is gone` : String(e.message).split('\n')[0].slice(0, 200), missing: e.code === 'ENOENT' });
    try { child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { failed(e); return; }
    watchEnd();
    live.add(child);
    const over = () => { stop(child); child.stdout.destroy(); child.stderr.destroy(); end({ ok: false, out: text(out), why: `no answer within ${secs(ms)}`, timedOut: true }); };
    timer = setTimeout(() => { late = true; signal(child, 'SIGTERM'); timer = setTimeout(over, GRACE_MS); }, ms);
    child.on('error', (e) => { live.delete(child); failed(e); });
    child.stdin.on('error', () => { /* it did not read its input */ });
    child.stdin.end(input === null ? '' : input);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('close', (code, by) => {
      if (late) { over(); return; }
      stop(child); // what it left running behind it goes too
      const said = text(err).split('\n').map((l) => l.trim()).filter((l) => l && !/^(warning:|Fix:|Or:|Hint:)/i.test(l));
      if (code === 0) end({ ok: true, out: text(out) });
      else end({ ok: false, out: text(out), why: (said.find((l) => /error/i.test(l)) || said[0] || (by ? `stopped by ${by}` : `exit ${code}`)).slice(0, 200), stderr: text(err) });
    });
  });
}

module.exports = { run, secs };
