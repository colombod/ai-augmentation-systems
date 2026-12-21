#!/usr/bin/env node
// scripts/versions.js — which delivery plugin version each role folder of this host's products is on.
//   versions.js [--json] [--all-products] [--project <root>]
// Lists, for the caller's own project and every product it serves (--all-products: every product on this host,
// found as goal.js stop --all-products finds them; --project: one), each role folder with the version installed
// for it (local scope, installed_plugins.json), the version its running session loaded when that is known, and the
// released version the marketplace carries. Exit 0 only when every folder is on one version, that version is the
// released one, and no running session loads an older one. Exit 1 prints each folder that differs, each with no
// install, and each session that restarts when idle; the line at the end names the command that fixes it
// (upgrade-teams.js). Exit 2 usage. Read-only: it changes nothing.
// Why its own script and not a start.js option: start.js is the owner's setup and --migrate report, and a role's
// lane names scripts, not flags of one big script; a small script is one lane entry (team-versions) and one
// thing to read when a team stops on a version.
// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed.
const path = require('path');
const os = require('os');
const TV = require('./lib/team-versions.js');
const R = require('./lib/team-revive.js');

const USAGE = 'usage: versions.js [--json] [--all-products] [--project <root>]';

function parse(argv) {
  const o = { json: false, all: false, project: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--all-products') o.all = true;
    else if (a === '--project') { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--project needs a root'); o.project = argv[++i]; }
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

// deps (tests): who, config, home, live (a list, or null), loadedOf, deps for productRoots
function main(argv, { cwd = process.cwd(), env = process.env, who: given, config, home = os.homedir(), live, loadedOf, rootDeps = {} } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `versions.js: ${err.message}\n${USAGE}` }; }
  const who = given || require('./lib/gate-context.js').whoAmI({ cwd, env, project: o.project || undefined });
  const own = who.root || (o.project ? path.resolve(o.project) : null);
  if (!own) return { code: 2, out: `versions.js: no project found; pass --project <root>\n${USAGE}` };
  const conf = config || R.configDirOf(env, home);
  const t = TV.productRoots({ own, project: o.project, all: o.all, hostManager: who.roleId === 'host-manager', deps: { env, home, ...rootDeps } });
  if (t.refused) return { code: 1, out: `versions.js: ${t.refused}` };
  const open = live !== undefined ? live : require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  const loaded = loadedOf || TV.loadedVersion(conf, { loadedInstalled: require('./team-revive.js').loadedInstalled });
  const s = TV.snapshot({ roots: t.roots, config: conf, live: open, loadedOf: loaded });
  for (const l of t.left) s.problems.push(l);
  s.ok = s.problems.length === 0;
  const fix = `node ${path.join(__dirname, 'upgrade-teams.js')}${o.all ? ' --all-products' : ''}${o.project ? ` --project ${path.resolve(o.project)}` : ''}`;
  if (o.json) return { code: s.ok ? 0 : 1, out: JSON.stringify({ ok: s.ok, released: s.released, reference: s.reference, problems: s.problems, fix: s.ok ? null : fix, products: s.products }, null, 2) };
  return { code: s.ok ? 0 : 1, out: TV.lines(s, { fix }).join('\n') };
}

module.exports = { main, parse };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 1, out: `versions.js: ${String(err.message || err).split('\n')[0]}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
