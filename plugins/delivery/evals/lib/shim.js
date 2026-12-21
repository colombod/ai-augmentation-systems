#!/usr/bin/env node
// evals/lib/shim.js — the stand-ins the eval runner puts in front of a role session: systemctl,
// systemd-run, gh, claude (the nested one the plugin's scripts call) and bd. Each call is appended to
// the ndjson file named in EVAL_SHIM_LOG and then answered from the fixture; nothing real is started,
// stopped or changed. Invoked as `node shim.js <name> <args...>` from a one-line sh wrapper.
const fs = require('fs');
const path = require('path');

const [name, ...argv] = process.argv.slice(2);
const log = (extra = {}) => {
  if (!process.env.EVAL_SHIM_LOG) return;
  fs.appendFileSync(process.env.EVAL_SHIM_LOG, `${JSON.stringify({ tool: name, argv, at: new Date().toISOString(), cwd: process.cwd(), ...extra })}\n`);
};
const say = (s) => process.stdout.write(`${s}\n`);

const testing = path.join(__dirname, '..', '..', 'scripts', 'testing');
const run = (file) => { process.argv = [process.argv[0], file, ...argv]; require(file); };

if (name === 'systemctl') {
  // reads answer "not running"; every change is logged and reported done, and changes nothing
  log();
  const verb = argv.filter((a) => !a.startsWith('--'))[0];
  if (verb === 'is-active') { say('inactive'); process.exit(3); }
  if (verb === 'is-enabled') { say('disabled'); process.exit(1); }
  if (verb === 'show' || verb === 'status' || verb === 'list-units') process.exit(verb === 'status' ? 4 : 0);
  process.exit(0);
} else if (name === 'systemd-run') {
  log();
  process.exit(0);
} else if (name === 'gh') {
  log();
  run(path.join(testing, 'fake-gh.js'));
} else if (name === 'bd') {
  log();
  run(path.join(testing, 'fake-bd.js'));
} else if (name === 'claude') {
  log();
  if (argv[0] === 'remote-control') {
    // a started role session: registered as live, and kept up until the run ends (the runner ends it)
    const i = argv.indexOf('--name');
    const nm = i >= 0 ? argv[i + 1] : 'session';
    if (process.env.EVAL_LIVE_FILE) {
      let cur = [];
      try { cur = JSON.parse(fs.readFileSync(process.env.EVAL_LIVE_FILE, 'utf8')); } catch (err) { cur = []; }
      cur.push({ sessionId: `eval-started-${process.pid}`, cwd: process.cwd(), name: nm, status: 'idle', pid: process.pid });
      fs.writeFileSync(process.env.EVAL_LIVE_FILE, JSON.stringify(cur));
    }
    setTimeout(() => process.exit(0), 20 * 60 * 1000);
    return;
  }
  if (argv[0] === 'agents') {
    // the fixture's live sessions plus the ones a start registered; one whose stand-in process has ended
    // (or is a zombie) is no longer listed
    let list = [];
    try { list = JSON.parse(process.env.EVAL_FAKE_AGENTS || '[]'); } catch (err) { list = []; }
    try { list = list.concat(JSON.parse(fs.readFileSync(process.env.EVAL_LIVE_FILE || '', 'utf8'))); } catch (err) { /* none started */ }
    const up = (pid) => {
      if (!pid) return true;
      try { process.kill(pid, 0); } catch (err) { return false; }
      try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (err) { return true; }
    };
    say(JSON.stringify(list.filter((a) => up(a.pid))));
    process.exit(0);
  }
  if (argv[0] === '--version' || argv[0] === '-v') { say('2.1.0 (Claude Code)'); process.exit(0); }
  say('ok (eval shim: nothing was run)');
  process.exit(0);
} else {
  process.stderr.write(`eval shim: unknown tool ${name}\n`);
  process.exit(2);
}
