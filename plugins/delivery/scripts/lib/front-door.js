// scripts/lib/front-door.js — the front door (team-runtime-28): the one plugin-kept Remote Control server on
// a host that belongs to no role and takes the new sessions the owner starts from the Claude app, each in a
// worktree of its own. Without it a host whose role servers are all full has no place left to start a
// session from the phone (dec-chief-of-staff-000044, hazard b).
//
// It runs as the user unit delivery-front-door.service: `claude remote-control --name <host> --spawn
// worktree --capacity 4` (the owner's 4, dec-chief-of-staff-000075), in a directory of its own under the
// plugin's state directory, outside every role directory. Worktree mode needs a git repository there, so
// the directory is made one with a single empty commit. It is installed only on the owner's typed yes
// (start.js --migrate --apply), through host-manager.js install-front-door, and never counted as a role
// server (lib/host-capacity.js). A listener unit the plugin did not write (a hand-written
// claude-rc.service) is named and never edited, stopped or disabled.
//
// This file only reads and describes, and runs git in the front door's own directory (ensureDir); the
// unit is written and started by host-manager.js.
const fs = require('fs');
const path = require('path');
const HM = require('./host-manager.js');

const UNIT = 'delivery-front-door.service';
const CAPACITY = 4;
// bounded restarts, as the host manager's own unit (host-manager.js unitFiles)
const RESTART = { sec: 30, steps: 5, maxDelay: '30min', interval: '15min', burst: 5 };
// what a delivery service allows at least (lib/service-limits.js MIN_TASKS): four sessions fit in it
const TASKS_MAX = 4096;

// where it lives and what it runs: { unit, file, dir, host, args }
function spec({ host, env = process.env, home } = {}) {
  const dir = path.join(HM.stateHome(env, home), 'delivery', 'front-door');
  return { unit: UNIT, file: path.join(HM.unitDir(home), UNIT), dir, host, args: ['remote-control', '--name', host, '--spawn', 'worktree', '--capacity', String(CAPACITY)] };
}

// The unit's text. sdq/sdPct quote for systemd (watchdog.js), jobPath is the PATH a user unit runs with.
function unitBody(s, { sdq, sdPct, path: PATH, config } = {}) {
  const vars = [`PATH=${PATH}`, ...(config ? [`CLAUDE_CONFIG_DIR=${config}`] : [])];
  return `[Unit]\nDescription=delivery front door: the Remote Control server ${String(s.host).replace(/%/g, '%%')} takes new sessions from the Claude app, each in its own worktree (no role)\nAfter=network-online.target\nWants=network-online.target\nStartLimitIntervalSec=${RESTART.interval}\nStartLimitBurst=${RESTART.burst}\n\n[Service]\nType=simple\nWorkingDirectory=${sdPct(s.dir)}\n${vars.map((v) => `Environment=${sdq(v)}\n`).join('')}ExecStart=/usr/bin/env ${['claude', ...s.args].map(sdq).join(' ')}\nRestart=always\nRestartSec=${RESTART.sec}\nRestartSteps=${RESTART.steps}\nRestartMaxDelaySec=${RESTART.maxDelay}\nTasksMax=${TASKS_MAX}\n\n[Install]\nWantedBy=default.target\n`;
}

// The commands that take it away again, in order: [cmd, args] each, printed before the owner is asked.
function undo(s) {
  return [['systemctl', ['--user', 'disable', '--now', s.unit]], ['rm', ['-f', s.file]], ['systemctl', ['--user', 'daemon-reload']], ['rm', ['-rf', s.dir]]];
}
const q = (x) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(String(x)) ? String(x) : `'${String(x).replace(/'/g, `'\\''`)}'`);
const commandLine = ([c, a]) => [c, ...a].map(q).join(' ');

// The directory a server in worktree mode needs: a git repository with one empty commit. Made once; one
// that is already a repository is left as it is. run(cmd, args, opts) runs git (child_process here).
function ensureDir(dir, { run } = {}) {
  const git = run || ((c, a, o) => require('child_process').execFileSync(c, a, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, ...o }));
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(path.join(dir, '.git'))) return { made: false };
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k))), GIT_AUTHOR_NAME: 'delivery front door', GIT_AUTHOR_EMAIL: 'front-door@localhost', GIT_COMMITTER_NAME: 'delivery front door', GIT_COMMITTER_EMAIL: 'front-door@localhost' };
  git('git', ['init', '-q', dir], { env });
  git('git', ['-C', dir, 'commit', '-q', '--allow-empty', '-m', 'front door: the directory new sessions from the Claude app start in'], { env });
  return { made: true };
}

// The listener units on this host the plugin did not write: a *.service in the user unit directory whose
// ExecStart runs claude remote-control (the plugin's role units run host-manager.js run-session instead).
// -> [unit] sorted, or { unreadable }
function handWritten({ home, readdir = fs.readdirSync, readFile = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const dir = HM.unitDir(home);
  let names;
  try { names = readdir(dir); } catch (err) { if (err.code === 'ENOENT') return []; return { unreadable: `${dir} cannot be read (${err.code || err.message})` }; }
  const out = [];
  for (const n of names.filter((x) => /\.service$/.test(x) && x !== UNIT).sort()) {
    let text;
    try { text = readFile(path.join(dir, n)); } catch (err) { continue; }
    if (/^\s*ExecStart\s*=.*\bclaude\b.*\bremote-control\b/m.test(text)) out.push(n);
  }
  return out;
}

// What is on the host now: { state: 'absent' | 'installed' | 'out of date' | 'unknown', hand: [unit],
// detail }. body: the text this version writes; installed means the unit file is that text.
function state(s, body, deps = {}) {
  const hand = handWritten(deps);
  if (hand.unreadable) return { state: 'unknown', hand: [], detail: hand.unreadable };
  const readFile = deps.readFile || ((f) => fs.readFileSync(f, 'utf8'));
  let disk = null;
  try { disk = readFile(s.file); } catch (err) { if (err.code !== 'ENOENT') return { state: 'unknown', hand, detail: `${s.file} cannot be read (${err.code || err.message})` }; }
  if (disk === null) return { state: 'absent', hand };
  return { state: disk === body ? 'installed' : 'out of date', hand };
}

// The migrate report's words for it: 'absent', 'installed', or 'a hand-written listener (<unit>), left alone'.
function label(st) {
  if (st.state === 'absent' && st.hand.length) return `a hand-written listener (${st.hand.join(', ')}), left alone`;
  return st.state;
}

// Everything the install, its dry run and the migrate report read: { FD, s, body, command, hand, handUnreadable, undo }
function plan({ env = process.env, home = require('os').homedir(), hostname } = {}) {
  const W = require('../watchdog.js');
  const host = require('./team-revive.js').hostOf(env, hostname !== undefined ? hostname : require('os').hostname());
  const s = spec({ host, env, home });
  const body = unitBody(s, { sdq: W.sdq, sdPct: W.sdPct, path: W.jobPath(env, home), config: env.CLAUDE_CONFIG_DIR || null });
  const hand = handWritten({ home });
  return { FD: module.exports, s, body, command: ['claude', ...s.args].map(q).join(' '), hand: Array.isArray(hand) ? hand : [], handUnreadable: hand.unreadable || null, undo: undo(s).map(commandLine) };
}

module.exports = { plan, UNIT, CAPACITY, TASKS_MAX, spec, unitBody, undo, commandLine, ensureDir, handWritten, state, label };
