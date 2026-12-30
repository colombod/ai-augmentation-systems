// scripts/lib/index-turn.js — one writer of a shared project folder's index at a time: the plugin's own commits there and
// its push-to-checkout hook (lib/push-hook.js). `git commit -- <paths>` and `git reset -- <paths>` read the index before
// they lock it, so one that runs while a push lands writes the old index back over the push. git's lock cannot help, so
// every such command of the plugin runs in a turn: a file in the git directory holding the process that has it.
const fs = require('fs');
const path = require('path');

const NAME = 'delivery-turn';
const WAIT_MS = 10000, OLD_MS = 60000;

function gone(file) {
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > OLD_MS) return true;
    const pid = Number(fs.readFileSync(file, 'utf8'));
    if (pid > 0) process.kill(pid, 0);
    return false;
  } catch (err) { return err.code === 'ESRCH'; }
}

// Runs fn in the folder's turn. Never blocks the caller for good: a turn not had in time is done without, and the hook
// puts right what that leaves. A folder that is no plain checkout takes no push, so it needs no turn.
function inTurn(root, fn, { waitMs = WAIT_MS } = {}) {
  const file = path.join(root, '.git', NAME);
  let had = false;
  for (const end = Date.now() + waitMs; ;) {
    try { fs.writeFileSync(file, `${process.pid}\n`, { flag: 'wx' }); had = true; break; } catch (err) {
      if (err.code !== 'EEXIST') break;
    }
    if (gone(file)) { fs.rmSync(file, { force: true }); continue; }
    if (Date.now() >= end) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  try { return fn(); } finally { if (had) fs.rmSync(file, { force: true }); }
}

module.exports = { inTurn, NAME };
