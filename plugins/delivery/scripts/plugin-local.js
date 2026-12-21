#!/usr/bin/env node
// scripts/plugin-local.js — install or update the delivery plugin for ONE folder, never for all projects.
// Role sessions may not run `claude plugin install|i|update|enable` themselves (prepare-role denies every
// such form natively); this is the one sanctioned way. It always passes `--scope local`, runs in the given
// role folder (default: the current one) and refuses any other scope. The scope is fixed in code. The folder
// limit is a check against mistakes, not a barrier: it reads the session's environment and the role marker,
// both of which a session can change; the worst it then does is a local-scope install in a folder it chose.
//   plugin-local.js install|update [--dir <folder>] [--scope local]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PLUGIN_ID = 'delivery@ai-augmentation-systems';

const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } };
const marker = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.delivery-role.json'), 'utf8')); } catch (e) { return null; } };

// Which folders a role session may install into: its own role folder, or a role folder (one with a role
// marker) directly under a `<project>-team/` directory of its own project, or of a product whose team.json
// names the caller's project as served_by. -> null when allowed, else the reason.
function dirProblem(dir, env) {
  const target = real(dir);
  const own = env.DELIVERY_ROLE_DIR ? real(env.DELIVERY_ROLE_DIR) : null;
  if (own && target === own && /-team$/.test(path.basename(path.dirname(target)))) return null;
  const callerProject = env.DELIVERY_PROJECT_ROOT ? real(env.DELIVERY_PROJECT_ROOT) : null;
  if (!callerProject) return 'refused: not in a delivery role session (no DELIVERY_PROJECT_ROOT); run it from your own role folder';
  const m = marker(target);
  if (!m || typeof m.project_root !== 'string') return `refused: ${target} is not a role folder (no role marker)`;
  if (!/-team$/.test(path.basename(path.dirname(target)))) return `refused: ${target} is not under a <project>-team directory`;
  const projectRoot = real(m.project_root);
  if (projectRoot === callerProject) return null;
  try {
    const { team } = require('./lib/manifest.js').loadManifest(projectRoot);
    if ((team.roles || []).some((r) => r.served_by && real(r.served_by) === callerProject)) return null;
  } catch (e) { /* unreadable manifest: not a product the caller serves */ }
  return `refused: ${target} belongs to a project that is neither yours nor one you serve`;
}

// -> { argv, cwd } or { error }. Pure: nothing is run.
function plan(args, cwd = process.cwd(), env = process.env) {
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
  const problem = dirProblem(dir, env);
  if (problem) return { error: problem };
  return { argv: ['plugin', verb, PLUGIN_ID, '--scope', 'local'], cwd: dir };
}

// the claude binary is `claude`; DELIVERY_CLAUDE_BIN (as the other scripts take it) is honoured only under node --test
const testBin = (env) => (env.NODE_TEST_CONTEXT && env.DELIVERY_CLAUDE_BIN) || 'claude';

function main(args, { run = spawnSync, env = process.env, bin = testBin(env), cwd = process.cwd(), out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  const p = plan(args, cwd, env);
  if (p.error) { err(p.error); return 2; }
  out(`running in ${p.cwd}: ${bin} ${p.argv.join(' ')}`);
  const r = run(bin, p.argv, { cwd: p.cwd, stdio: 'inherit', timeout: 180000 });
  return r.status === 0 ? 0 : (r.status || 1);
}

module.exports = { plan, main, dirProblem, testBin, PLUGIN_ID };
if (require.main === module) process.exit(main(process.argv.slice(2)));
