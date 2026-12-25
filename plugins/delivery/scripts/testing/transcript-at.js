// scripts/testing/transcript-at.js — a session's transcript as Claude Code keeps it, last written at a given time:
// when a role last did something is read there (lib/roster.js current), not from what it registered.
const fs = require('fs');
const path = require('path');

// config: the Claude configuration folder the code under test reads; at: ms; sub: a folder inside the role's
function transcriptAt(config, roleDir, id, at, { rows = [{}], sub = '' } = {}) {
  const dir = path.join(config, 'projects', path.join(fs.realpathSync(roleDir), sub).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  fs.utimesSync(f, at / 1000, at / 1000);
  return f;
}

module.exports = { transcriptAt };
