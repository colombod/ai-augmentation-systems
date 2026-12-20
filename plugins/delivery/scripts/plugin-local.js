#!/usr/bin/env node
// scripts/plugin-local.js — install or update the delivery plugin for ONE folder, never for all projects.
// Role sessions may not run `claude plugin install|i|update|enable` themselves (prepare-role denies every
// such form natively); this is the one sanctioned way. It always passes `--scope local`, runs in the given
// role folder (default: the current one) and refuses any other scope.
//   plugin-local.js install|update [--dir <folder>] [--scope local]
const path = require('path');
const { spawnSync } = require('child_process');

const PLUGIN_ID = 'delivery@ai-augmentation-systems';

// -> { argv, cwd } or { error }. Pure: nothing is run.
function plan(args, cwd = process.cwd()) {
  const verb = args[0];
  if (verb !== 'install' && verb !== 'update') return { error: 'usage: plugin-local.js install|update [--dir <folder>] [--scope local]' };
  let dir = cwd;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    let m;
    if (a === '--dir') { if (!args[i + 1]) return { error: '--dir needs a folder' }; dir = path.resolve(cwd, args[++i]); }
    else if (a === '--scope' || a === '-s') {
      const v = args[++i];
      if (v !== 'local') return { error: `refused: scope "${v}" is not allowed; this installs for one folder only (--scope local)` };
    } else if ((m = /^--scope=(.*)$/.exec(a))) {
      if (m[1] !== 'local') return { error: `refused: scope "${m[1]}" is not allowed; this installs for one folder only (--scope local)` };
    } else return { error: `refused: unknown argument "${a}"` };
  }
  return { argv: ['plugin', verb, PLUGIN_ID, '--scope', 'local'], cwd: dir };
}

function main(args, { run = spawnSync, bin = process.env.CLAUDE_BIN || 'claude', cwd = process.cwd(), out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  const p = plan(args, cwd);
  if (p.error) { err(p.error); return 2; }
  out(`running in ${p.cwd}: ${bin} ${p.argv.join(' ')}`);
  const r = run(bin, p.argv, { cwd: p.cwd, stdio: 'inherit', timeout: 180000 });
  return r.status === 0 ? 0 : (r.status || 1);
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { plan, main, PLUGIN_ID };
