// scripts/lib/start-apart.js — starts a role session's command so that it is nobody's child. A session started
// straight from a command stays that command's child until it returns, and a start waits a minute to see its sessions
// up: for that minute the new session stood under the session that started it, and every command of its own that needs
// its role was refused ("more than one role folder", lib/session-identity.js). So a program of its own (this file)
// starts it and ends at once, and the service manager is its parent from its first moment, as it is for every start once
// the pass has returned. Who counts as whom is not changed by it: a session run inside another one still is inside it.
//
// spawn(bin, args, { cwd, env, stdio: ['ignore', fd, fd] }) is called as child_process.spawn is (testing/role-spawns.js
// reads it as that), for a detached child whose output goes to one open file: -> { pid, on('error', f), unref() }.
// pid is that of bin; undefined when it could not be started, and then on('error') is told why.
const cp = require('child_process');

const STARTER_MS = 20000; // the starter only starts one program; a machine under load has been slow to do that
const LOG_FD = 3;

function spawn(bin, args, { cwd, env, stdio } = {}) {
  const r = cp.spawnSync(process.execPath, [__filename, bin, ...args], { cwd, env, encoding: 'utf8', timeout: STARTER_MS, stdio: ['ignore', 'pipe', 'ignore', stdio[1]] });
  let said = null;
  try { said = JSON.parse(r.stdout); } catch (err) { said = null; }
  const pid = said && Number.isInteger(said.pid) ? said.pid : undefined;
  const error = pid ? null : new Error((said && said.error) || (r.error && r.error.message) || 'its starter ended without a word');
  return { pid, on(what, f) { if (what === 'error' && error) f(error); return this; }, unref() {} };
}

module.exports = { spawn };

if (require.main === module) {
  const [bin, ...args] = process.argv.slice(2);
  const say = (x) => require('fs').writeSync(1, JSON.stringify(x));
  const child = cp.spawn(bin, args, { detached: true, stdio: ['ignore', LOG_FD, LOG_FD] });
  child.on('error', (err) => { say({ error: err.message }); process.exit(1); });
  if (child.pid) { say({ pid: child.pid }); process.exit(0); }
}
