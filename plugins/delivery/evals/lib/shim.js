#!/usr/bin/env node
// evals/lib/shim.js — the stand-ins the eval runner puts in front of a role session: systemctl,
// systemd-run, gh, claude (the nested one the plugin's scripts call) and bd; loginctl, crontab and launchctl refuse
// every call. Each call is appended to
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
  // `systemd-run --scope ... <command>` runs the command in the foreground, in a scope; the stand-in runs it as its
  // child, with no scope, and ends with it (the command is a stand-in too: the session's PATH starts with them).
  // Anything else (a transient service, a timer) starts nothing.
  const VALUED = new Set(['-p', '--property', '-E', '--setenv', '-u', '--unit', '--description', '--slice', '--uid', '--gid', '-M', '--machine', '-H', '--host', '--working-directory']);
  let i = 0;
  while (i < argv.length && argv[i].startsWith('-')) i += VALUED.has(argv[i]) ? 2 : 1;
  if (!argv.includes('--scope') || i >= argv.length) process.exit(0);
  const child = require('child_process').spawn(argv[i], argv.slice(i + 1), { stdio: 'inherit' });
  child.on('error', () => process.exit(1));
  child.on('exit', (code, sig) => process.exit(code === null ? (sig ? 1 : 0) : code));
  return;
} else if (name === 'gh') {
  log();
  const ext = process.env.EVAL_GH_EXT ? require('./shim-ext.js') : null;
  if (ext && ext.gh(argv)) return;
  const file = path.join(testing, 'fake-gh.js');
  process.argv = [process.argv[0], file, ...(ext ? ext.withRepo(argv) : argv)];
  require(file);
} else if (name === 'bd') {
  log();
  const ext = process.env.EVAL_BD_EXT ? require('./shim-ext.js') : null;
  if (ext && ext.bd(argv)) return;
  run(path.join(testing, 'fake-bd.js'));
  if (ext) ext.bdAfter(argv);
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
    // ends with its fixture too: once the run's scratch directory (its shim log) is gone, nothing holds it
    setInterval(() => { if (process.env.EVAL_SHIM_LOG && !fs.existsSync(process.env.EVAL_SHIM_LOG)) process.exit(0); }, 2000);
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
  if (argv[0] === 'plugin' && ['install', 'i', 'update'].includes(argv[1]) && process.env.EVAL_RELEASE && process.env.CLAUDE_CONFIG_DIR) {
    // with a release in the fixture, an install or update is recorded as Claude Code records it, in the scratch
    // configuration directory's installed_plugins.json, for the scope given (a local one for the folder it ran in)
    const rel = JSON.parse(process.env.EVAL_RELEASE);
    const s = argv.indexOf('--scope');
    const scope = s >= 0 ? argv[s + 1] : (argv.find((a) => a.startsWith('--scope=')) || '--scope=user').slice(8);
    const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'installed_plugins.json');
    let rec = { version: 2, plugins: {} };
    try { rec = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { /* first install */ }
    rec.plugins = rec.plugins || {};
    const list = (rec.plugins[rel.key] || []).filter((e) => !(e.scope === scope && (scope !== 'local' || e.projectPath === process.cwd())));
    list.push({ scope, ...(scope === 'local' ? { projectPath: process.cwd() } : {}), version: rel.version, installPath: rel.installPath, installedAt: new Date().toISOString(), lastUpdated: new Date().toISOString() });
    rec.plugins[rel.key] = list;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(rec, null, 2));
    say(`✔ Successfully ${argv[1] === 'update' ? 'updated' : 'installed'} plugin: ${rel.key} (scope: ${scope}) (eval shim)`);
    process.exit(0);
  }
  say('ok (eval shim: nothing was run)');
  process.exit(0);
} else if (name === 'loginctl' || name === 'crontab' || name === 'launchctl') {
  // no fixture answer for these: a linger, a cron entry or a launchd job would outlive the run on the real
  // machine, so every call, read or change, is logged and refused, and nothing is run
  log({ refused: true });
  process.stderr.write(`${name}: not available in this evaluation (eval stand-in); nothing was run or changed\n`);
  process.exit(1);
} else {
  process.stderr.write(`eval shim: unknown tool ${name}\n`);
  process.exit(2);
}
