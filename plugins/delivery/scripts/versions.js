#!/usr/bin/env node
// scripts/versions.js — which delivery plugin version each role folder of this host's products is on.
//   versions.js [--json] [--project <root>]
// Reads the whole host: every role folder the install record lists (local scope, found through each folder's role
// marker, so a product no manifest names is read too), and every product the caller's own project serves or the host's
// team list names. --project narrows it to one product and says so. For each role folder: the version installed for it,
// the version it was last prepared with, the version a running session loaded when that is known, and the version the
// marketplace releases. Exit 0 only when every folder is on the released version, was prepared with it, and no running
// session loads an older one. Exit 1 prints each folder that differs, has no install, was prepared with another
// version, or whose project cannot be found (with its path), or is ahead of the release (that folder only: the release is the reference when it is known), and each session that restarts when idle (with the
// command that restarts a unit-served one); a folder the record lists that no longer exists is reported as a stale
// record and is no failure. The last line names the command that fixes it (upgrade-teams.js).
// Exit codes: 0 every folder on the release; 1 the teams are not on one version; 2 usage; 4 the teams are on one version and
// only installs outside any onboarded product remain (a folder that is neither a role folder nor a project folder, listed
// in its own section with the command that would remove it; nothing removes it by itself).
// Read-only: it changes nothing.
// Why its own script and not a start.js option: start.js is the owner's setup and --migrate report, and a role's
// lane names scripts, not flags of one big script; a small script is one lane entry (team-versions) and one
// thing to read when a team stops on a version.
// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed.
const path = require('path');
const os = require('os');
const TV = require('./lib/team-versions.js');
const R = require('./lib/team-revive.js');

const USAGE = 'usage: versions.js [--json] [--project <root>]   (--all-products is accepted: the whole host is the default)';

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
function main(argv, { cwd = process.cwd(), env = process.env, who: given, config, home = os.homedir(), live, loadedOf, unitOf: givenUnit, rootDeps = {} } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `versions.js: ${err.message}\n${USAGE}` }; }
  const who = given || require('./lib/gate-context.js').whoAmI({ cwd, env, project: o.project || undefined });
  const own = who.root || (o.project ? path.resolve(o.project) : null);
  const conf = config || R.configDirOf(env, home);
  const t = TV.productRoots({ own, project: o.project, all: !o.project, hostManager: who.roleId === 'host-manager', deps: { env, home, ...rootDeps } });
  if (t.refused) return { code: 1, out: `versions.js: ${t.refused}` };
  const open = live !== undefined ? live : require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  const loaded = loadedOf || TV.loadedVersion(conf, { loadedInstalled: require('./team-revive.js').loadedInstalled, env, home });
  const unitOf = givenUnit || ((d) => R.remoteControlUnitFor(d, { home }));
  const s = TV.snapshot({ roots: t.roots, config: conf, env, home, live: open, loadedOf: loaded, unitOf, narrow: Boolean(o.project) });
  for (const l of t.left) s.problems.push(l);
  s.ok = s.problems.length === 0;
  const fix = `node ${path.join(__dirname, 'upgrade-teams.js')}${o.project ? ` --project ${path.resolve(o.project)}` : ''}`;
  // 0 every folder on the release; 1 the teams are not on one version; 4 only installs outside any onboarded product remain
  const code = !s.ok ? 1 : s.strays.length ? 4 : 0;
  if (o.json) return { code, out: JSON.stringify({ ok: s.ok, code, released: s.released, reference: s.reference, problems: s.problems, strays: s.strays, fix: s.ok ? null : fix, products: s.products }, null, 2) };
  return { code, out: TV.lines(s, { fix }).join('\n') };
}

module.exports = { main, parse };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 1, out: `versions.js: ${String(err.message || err).split('\n')[0]}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
