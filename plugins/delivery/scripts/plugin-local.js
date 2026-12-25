#!/usr/bin/env node
// scripts/plugin-local.js — install or update the delivery plugin for ONE folder, never for all projects.
// Role sessions may not run `claude plugin install|i|update|enable` themselves (prepare-role denies every
// such form natively); this is the one sanctioned way. It always passes `--scope local`, runs in the given
// role folder (default: the current one) and refuses any other scope. The scope is fixed in code. Which folders
// it may install into is judged for the role session that runs the command, read from the processes above it
// (lib/session-identity.js): the role variables dirProblem reads are rebuilt from that session, never taken from
// the command (`DELIVERY_ROLE_DIR=<another team's folder> plugin-local.js install` is still the caller's own).
// With no role session above, the command's role variables are dropped (they never grant), and only a caller that
// asks for it in code (upgrade-teams.js outside any role session) takes the outside rule.
//   plugin-local.js install|update [--dir <folder>] [--scope local]
// The uninstall for the folder of a retired role goes through here too, on the same terms, and only for
// upgrade-teams.js (plan below).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PLUGIN_ID = 'delivery@ai-augmentation-systems';

const real = (p) => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } };
const marker = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.delivery-role.json'), 'utf8')); } catch (e) { return null; } };

const callerIsHostManager = (env) => {
  try { return (env.DELIVERY_ROLE_ID || require('./lib/manifest.js').canonicalRoleId(env.DELIVERY_ROLE)) === 'host-manager'; } catch (e) { return false; }
};

// a project root: a folder with the team manifest and no role marker of its own
function projectFolder(dir) { try { return fs.existsSync(path.join(dir, '.delivery', 'team', 'team.json')); } catch (e) { return false; } }

// Which folders a role session may install into: its own role folder, or a role folder (one with a role
// marker) directly under a `<project>-team/` directory of its own project, or of a product whose team.json
// names the caller's project as served_by on its retired Chief of Staff. -> null when allowed, else the reason.
function dirProblem(dir, env, { outside = false } = {}) {
  const target = real(dir);
  const own = env.DELIVERY_ROLE_DIR ? real(env.DELIVERY_ROLE_DIR) : null;
  if (own && target === own && /-team$/.test(path.basename(path.dirname(target)))) return null;
  const callerProject = env.DELIVERY_PROJECT_ROOT ? real(env.DELIVERY_PROJECT_ROOT) : null;
  // Outside any role session (the host job, a terminal), a caller that asks for it (upgrade-teams.js: the first
  // rollout, and recovery when every role is down) may take any role folder: one with a role marker, directly under
  // a <project>-team directory, as start.js does outside a role session. A session's own environment never gets this.
  if (!callerProject && outside && !env.DELIVERY_ROLE && !env.DELIVERY_ROLE_DIR) {
    const om = marker(target);
    if (!om && projectFolder(target)) return null;
    if (!om || typeof om.project_root !== 'string') return `refused: ${target} is not a role folder (no role marker) or a project folder (no .delivery/team/team.json)`;
    if (!/-team$/.test(path.basename(path.dirname(target)))) return `refused: ${target} is not under a <project>-team directory`;
    return null;
  }
  if (!callerProject) return 'refused: not in a delivery role session (no DELIVERY_PROJECT_ROOT); run it from your own role folder';
  const m = marker(target);
  // a project folder: the project root itself, where the quickstart installs the plugin (no role marker, holds the team manifest)
  const asProject = !m && projectFolder(target);
  if (!asProject) {
    if (!m || typeof m.project_root !== 'string') return `refused: ${target} is not a role folder (no role marker) or a project folder (no .delivery/team/team.json)`;
    if (!/-team$/.test(path.basename(path.dirname(target)))) return `refused: ${target} is not under a <project>-team directory`;
  }
  const projectRoot = asProject ? target : real(m.project_root);
  if (projectRoot === callerProject) return null;
  // the host manager answers for every team on its machine (host-manager.js): any prepared role folder of a
  // project this host's team list names
  if (callerIsHostManager(env)) {
    try {
      const HM = require('./lib/host-manager.js');
      const teams = HM.teamRoots(HM.readHostTeams(HM.hostFile(env, env.HOME || require('os').homedir())).teams, []);
      if (teams.some((r) => real(r) === projectRoot)) return null;
    } catch (e) { /* the list is unreadable: judged as any caller's below */ }
  }
  try {
    const M = require('./lib/manifest.js');
    const by = M.servingProject(M.loadManifest(projectRoot).team);
    if (by && real(by) === callerProject) return null;
  } catch (e) { /* unreadable manifest: not a product the caller serves */ }
  return `refused: ${target} belongs to a project that is neither yours nor one you serve`;
}

// -> { argv, cwd } or { error }. Pure: nothing is run.
function plan(args, cwd = process.cwd(), env = process.env, opts = {}) {
  const verb = args[0];
  // uninstall is upgrade-teams.js's alone (opts.retired, given in code): it has read that the role is retired and that
  // no session is open in the folder, which nobody who types the verb here has
  if (verb === 'uninstall' && !opts.retired) return { error: 'refused: uninstall is not run by hand; upgrade-teams.js removes the install of a role retired in team.json, once no session is open in its folder' };
  if (verb !== 'install' && verb !== 'update' && verb !== 'uninstall') return { error: 'usage: plugin-local.js install|update [--dir <folder>] [--scope local]' };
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
  const problem = dirProblem(dir, env, opts);
  if (problem) return { error: problem };
  return { argv: ['plugin', verb, PLUGIN_ID, '--scope', 'local'], cwd: dir };
}

// The marketplace the plugin comes from, refreshed before folders are updated (upgrade-teams.js): the catalog
// is a copy Claude Code keeps, and `plugin update` installs what it lists. -> { ok, why }
function refreshMarketplace({ run = spawnSync, env = process.env, bin = testBin(env), cwd = process.cwd() } = {}) {
  const r = run(bin, ['plugin', 'marketplace', 'update', PLUGIN_ID.split('@')[1]], { cwd, encoding: 'utf8', timeout: 180000 });
  return r && r.status === 0 ? { ok: true, said: String((r.stdout || '') + (r.stderr || '')).trim().split('\n').filter(Boolean).slice(-1)[0] || '' } : { ok: false, why: `${bin} plugin marketplace update failed${r && r.error ? ` (${r.error.message})` : r && r.status ? ` (exit ${r.status})` : ''}${r && r.stderr ? `: ${String(r.stderr).trim().split('\n')[0].slice(0, 200)}` : ''}` };
}

// the claude binary is `claude`; DELIVERY_CLAUDE_BIN (as the other scripts take it) is honoured only under node --test
const testBin = (env) => (env.NODE_TEST_CONTEXT && env.DELIVERY_CLAUDE_BIN) || 'claude';

// The role variables dirProblem reads, as the session that runs this has them: rebuilt from the role session above
// (lib/session-identity.js roleEnv), else dropped. -> { env } | { refused }. identity: one already read
// (upgrade-teams.js); procs (tests): the processes above.
const ROLE_VARS = ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR', 'DELIVERY_PROJECT_ROOT'];
function sessionEnv(env, cwd, { identity, procs } = {}) {
  const SI = require('./lib/session-identity.js');
  const id = identity || SI.identify(procs ? { procs } : {});
  // an install is a write: an "outside" that is not established is refused (lib/session-identity.js hidden)
  const j = SI.judge(id, cwd, env, { writes: true });
  if (j.refused) return { refused: `refused: which role session runs this command cannot be established: ${j.refused}` };
  if (j.role) return { env: SI.roleEnv(env, id) };
  const out = { ...env };
  for (const k of ROLE_VARS) delete out[k];
  return { env: out };
}

function main(args, { run = spawnSync, env: given = process.env, bin = testBin(given), cwd = process.cwd(), out = (s) => console.log(s), err = (s) => console.error(s), outside = false, retired = false, offline = false, identity, procs } = {}) {
  const se = sessionEnv(given, cwd, { identity, procs });
  if (se.refused) { err(se.refused); return 2; }
  const p = plan(args, cwd, se.env, { outside, retired });
  if (p.error) { err(p.error); return 2; }
  // offline (upgrade-teams.js, while the machine is held on a version): it has put the marketplace's copy on that version
  const VT = require('./lib/version-target.js');
  const home = given.HOME || require('os').homedir();
  const at = offline ? { env: VT.NO_TRANSPORT } : args[0] === 'uninstall' ? { env: {} } : VT.forInstall(require('./lib/team-revive.js').configDirOf(given, home), { env: given, home });
  if (at.why) { err(`refused: ${at.why}`); return 1; }
  out(`running in ${p.cwd}: ${bin} ${p.argv.join(' ')}`);
  const r = run(bin, p.argv, { cwd: p.cwd, stdio: 'inherit', timeout: 180000, env: { ...process.env, ...at.env } });
  return r.status === 0 ? 0 : (r.status || 1);
}

module.exports = { plan, main, dirProblem, sessionEnv, testBin, refreshMarketplace, PLUGIN_ID };
if (require.main === module) process.exit(main(process.argv.slice(2)));
