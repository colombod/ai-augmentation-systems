#!/usr/bin/env node
// scripts/upgrade-teams.js — one step that brings every role folder of every product to the released plugin
// version, with no terminal and no typed yes.
//   upgrade-teams.js [--project <root>] [--dry-run] [--json]
// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed. That is
// standing policy, so this asks nobody; what only the owner can do (sign-in, consent, payment, a secret) is not in
// it. It covers the caller's own project and the products it serves (--all-products: every product on the host,
// the host manager's; --project: one). In order:
//   1. refresh the marketplace (claude plugin marketplace update), then read the released version;
//   2. for each role folder, install (no install yet) or update (an older one) the plugin for that folder alone,
//      through plugin-local.js, which always passes --scope local and judges the folder: never another scope;
//   3. prepare the folder again with the new version's own prepare-role.js, so its settings, lane rules and brief
//      match the version it now runs;
//   4. a running session on an old version is restarted onto the new one only when it is idle, through
//      team-revive's stale-session restart (its safeties and caps); a busy one is listed as "restarts when idle"
//      and versions.js reports it until it has; this session's own is never restarted here: the one command that
//      restarts it, last, is printed.
// It is safe to run again: a folder already on the release is left as it is (it is prepared again, which changes
// nothing a second time), an install that failed is tried again. If any folder fails, every one that failed is
// named, the exit is 1, and versions.js keeps failing until it is fixed.
// Exit codes: 0 every folder is on the release and no session waits; 1 a folder failed, or the release or a team
// could not be read; 2 usage; 3 every folder is on the release and some sessions restart when idle (run it again).
const fs = require('fs');
const path = require('path');
const os = require('os');
const TV = require('./lib/team-versions.js');
const PV = require('./lib/plugin-version.js');
const R = require('./lib/team-revive.js');
const PL = require('./plugin-local.js');

const USAGE = 'usage: upgrade-teams.js [--project <root>] [--dry-run] [--no-restart] [--json]   (--all-products is accepted: the whole host is the default)';

function parse(argv) {
  const o = { all: false, project: null, dryRun: false, json: false, noRestart: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all-products') o.all = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--no-restart') o.noRestart = true;
    else if (a === '--json') o.json = true;
    else if (a === '--project') { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--project needs a root'); o.project = argv[++i]; }
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const same = (a, b) => Boolean(a) && Boolean(b) && real(a) === real(b);
const first = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 320);

// The new version's own prepare-role.js, from the folder's install: the rules it writes are that version's.
function preparerOf(installPath) {
  if (!installPath || !fs.existsSync(path.join(installPath, 'scripts', 'prepare-role.js'))) throw new Error(`the install at ${installPath || '(no path recorded)'} holds no scripts/prepare-role.js`);
  return { prepareRole: require(path.join(installPath, 'scripts', 'prepare-role.js')).prepareRole, pluginRoot: installPath };
}

// The one command that restarts the caller's own session, last, when it is idle
function selfRestart(dir, root, { home, unitOf }) {
  let unit = null;
  try { unit = unitOf ? unitOf(dir) : R.remoteControlUnitFor(dir, { home }); } catch (err) { unit = null; }
  return unit
    ? `systemctl --user restart ${unit}`
    : `end this session, then: node ${path.join(PV.PLUGIN_ROOT, 'scripts', 'team-revive.js')} start --project ${root}`;
}

// -> { code, lines, failed: [{ folder, why }], waiting: [line], selfRestart }
function upgrade(o, { env = process.env, cwd = process.cwd(), home = os.homedir(), config, who = {}, run, bin, live, relist, prepare = preparerOf, revive, reviveDeps = {}, rootDeps = {} } = {}) {
  const lines = [];
  const failed = [];
  const waiting = [];
  const say = (s) => lines.push(s);
  const conf = config || R.configDirOf(env, home);
  const own = who.root || (o.project ? path.resolve(o.project) : null);
  // outside any role session (no role in the environment): the host job, a terminal; plugin-local.js is asked to
  // judge a folder as start.js does outside a role session
  const outside = !env.DELIVERY_ROLE && !env.DELIVERY_PROJECT_ROOT && !who.roleId;
  if (outside) say('running outside a role session: any role folder with a role marker under a <project>-team directory may be installed into');
  const narrow = Boolean(o.project);
  const t = TV.productRoots({ own, project: o.project, all: !narrow, hostManager: who.roleId === 'host-manager' || outside, deps: { env, home, ...rootDeps } });
  if (t.refused) return { code: 1, lines: [`upgrade-teams.js: ${t.refused}`], failed, waiting };
  for (const l of t.left) { failed.push({ folder: 'host team list', why: l }); say(`COULD NOT CHECK ${l}`); }
  if (narrow) say(`NARROWED to ${path.resolve(o.project)}: the rest of the host is not upgraded by this run`);
  const callerDir = who.roleDir || env.DELIVERY_ROLE_DIR || null;
  const runOpts = { ...(run ? { run } : {}), ...(bin ? { bin } : {}), outside };

  // 1. the release
  if (o.dryRun) say('dry run: the marketplace is not refreshed and nothing is installed, prepared or restarted');
  else {
    const rf = PL.refreshMarketplace({ env, cwd, ...(run ? { run } : {}), ...(bin ? { bin } : {}) });
    if (!rf.ok) { say(`the marketplace was not refreshed: ${rf.why}; no folder was changed, so what is released is not known`); return { code: 1, lines, failed: [...failed, { folder: 'marketplace', why: rf.why }], waiting }; }
    say(`marketplace refreshed${rf.said ? `: ${rf.said}` : ''}`);
  }
  const rel = TV.released(conf);
  if (rel.unknown) { say(`the released version cannot be read: ${rel.unknown}; no folder was changed`); return { code: 1, lines, failed: [...failed, { folder: 'marketplace', why: rel.unknown }], waiting }; }
  say(`released: ${rel.version} (${rel.from})`);

  // 2. and 3. each role folder the host holds, the caller's own last: the manifests' and every one the install record lists
  const items = [];
  const found = TV.snapshot({ roots: t.roots, config: conf, live: [], narrow });
  for (const u of found.unresolved || []) { failed.push({ folder: u.dir, why: `listed in the install record, and ${u.why}` }); say(`${u.dir}: listed in the install record, and ${u.why}`); }
  for (const pr of found.products) {
    if (pr.problem) { failed.push({ folder: pr.root, why: pr.problem }); say(`${pr.name}: ${pr.problem}`); continue; }
    for (const x of pr.folders) items.push({ instance: x.instance, role: x.role, dir: x.dir, root: pr.root, product: pr.name, project: x.kind === 'project' });
  }
  if (found.stale && found.stale.length) say(`stale records (listed in the install record, folder gone; not a failure): ${found.stale.join(', ')}`);
  items.sort((a, b) => Number(same(a.dir, callerDir)) - Number(same(b.dir, callerDir)));
  const outLine = (s) => { say(`    ${s}`); };
  for (const it of items) {
    const tag = `${it.product}/${it.instance}`;
    const i0 = TV.installs(conf);
    if (i0.unreadable) { failed.push({ folder: tag, why: i0.unreadable }); say(`${tag}: ${i0.unreadable}`); continue; }
    const rec = TV.folderInstall(i0.entries, it.dir);
    const cmp = rec && rec.version ? PV.compare(rec.version, rel.version) : null;
    const verb = !rec ? 'install' : cmp === 0 ? null : cmp === 1 ? null : 'update';
    if (rec && cmp === 1) { failed.push({ folder: tag, why: `installed ${rec.version}, which is newer than the released ${rel.version}; it is not downgraded` }); say(`${tag}: installed ${rec.version} is newer than the released ${rel.version}; left as it is`); continue; }
    if (o.dryRun) { say(`${tag}: ${verb ? `would ${verb} ${rel.version} (${rec ? `now ${rec.version}` : 'no install'})` : `already on ${rel.version}`}, then prepare again`); continue; }
    if (verb) {
      const code = PL.main([verb, '--dir', it.dir], { env, cwd, out: outLine, err: outLine, ...runOpts });
      if (code) { failed.push({ folder: tag, why: `plugin-local.js ${verb} exited ${code}` }); say(`${tag}: ${verb} FAILED (exit ${code})`); continue; }
      const i1 = TV.installs(conf);
      const r1 = i1.entries ? TV.folderInstall(i1.entries, it.dir) : null;
      if (!r1 || r1.version !== rel.version) { failed.push({ folder: tag, why: `after the ${verb} the folder holds ${r1 && r1.version ? r1.version : 'no install'}, not ${rel.version}` }); say(`${tag}: ${verb} ran but the folder holds ${r1 && r1.version ? r1.version : 'no install'}, not ${rel.version}`); continue; }
      say(`${tag}: ${verb === 'install' ? 'installed' : 'updated'} ${rel.version}`);
    } else say(`${tag}: already on ${rel.version}`);
    // a project folder holds the plugin only: there is no role to prepare
    if (it.project) continue;
    const now = TV.folderInstall(TV.installs(conf).entries || [], it.dir);
    try {
      const p = prepare(now && now.installPath);
      p.prepareRole({ projectRoot: it.root, instance: it.instance, teamDir: path.dirname(it.dir), pluginRoot: p.pluginRoot, env, refresh: true });
      const pw = TV.preparedWith(it.dir);
      // prepare-role runs from the copy Claude Code loads in that folder, whose rules must be the ones written; when that
      // copy is not the released content (an old copy filed under the same version) the marker shows it, and it is said
      if (pw !== rel.version) throw new Error(`the installed copy at ${p.pluginRoot} did not record ${rel.version} (it recorded ${pw || 'none'}): an old copy of the same version?`);
      say(`${tag}: prepared for ${rel.version}`);
    } catch (err) { failed.push({ folder: tag, why: `prepare-role failed: ${first(err)}` }); say(`${tag}: prepare FAILED: ${first(err)}`); }
  }

  if (o.dryRun) return { code: 0, lines, failed, waiting };
  if (failed.length) {
    say('');
    say(`NOT upgraded: ${failed.length} failed`);
    for (const f of failed) say(`  ${f.folder}: ${f.why}`);
    say('versions.js keeps reporting until this is fixed; run this command again once it is.');
    return { code: 1, lines, failed, waiting };
  }

  // 4. the sessions on an old version: restarted when idle, the caller's own never here
  const liveNow = () => (typeof live === 'function' ? live() : live !== undefined ? live : require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  const unitOf = reviveDeps.unitOf || ((d) => R.remoteControlUnitFor(d, { home }));
  const snap = TV.snapshot({ roots: t.roots, config: conf, live: liveNow(), narrow, unitOf, loadedOf: reviveDeps.loadedOf || TV.loadedVersion(conf, { loadedInstalled: require('./team-revive.js').loadedInstalled }) });
  const pausedOf = reviveDeps.pausedOf || ((root) => { try { return Boolean(require('./lib/goal.js').activePause(root, { warn: false }).paused); } catch (err) { return true; } });
  let selfLine = null;
  for (const p of snap.products) {
    const old = p.folders.filter((x) => x.session && x.session.old);
    if (!old.length) continue;
    const mine = old.filter((x) => same(x.dir, callerDir));
    for (const x of mine) { selfLine = selfRestart(x.dir, p.root, { home, unitOf: reviveDeps.unitOf }); say(`${p.name}/${x.instance}: this session loaded ${x.session.loaded}; it is not restarted here`); }
    const others = old.filter((x) => !same(x.dir, callerDir));
    if (!others.length) continue;
    let restarted = {};
    // the owner's stop holds: installs went ahead, no session is restarted while it holds (or when o.noRestart)
    const held = o.noRestart ? 'restarts are not made by this run' : pausedOf(p.root) ? 'the owner has paused the work' : null;
    if (held) for (const x of others) restarted[x.instance] = { why: held };
    else try {
      const f = TV.roleFolders(p.root);
      const go = revive || require('./team-revive.js').revive;
      const r = go(p.root, f.team, { start: true, restartOnly: others.map((x) => x.instance), installed: rel.version, cwd, env, relist: relist || liveNow, live: liveNow(), ...reviveDeps.opts });
      restarted = r.restarted || {};
    } catch (err) { for (const x of others) restarted[x.instance] = { why: first(err) }; }
    for (const x of others) {
      const r = restarted[x.instance];
      if (r && !r.why) say(`${p.name}/${x.instance}: restarted onto ${rel.version}`);
      else {
        const why = r ? r.why : 'not restarted';
        const unit = x.session && x.session.unit;
        const how = unit ? `; restart it when idle with: systemctl --user restart ${unit}` : '';
        waiting.push(`${p.name}/${x.instance}: restarts when idle (${why})${how}`);
        say(`${p.name}/${x.instance}: restarts when idle: ${why}${how}`);
      }
    }
  }
  if (selfLine) { waiting.push('this session restarts last'); say(`This session runs an older version. Restart it last, when it is idle, with: ${selfLine}`); }
  if (waiting.length) {
    say('');
    say(`Every role folder is on ${rel.version}. ${waiting.length} session${waiting.length === 1 ? '' : 's'} still run${waiting.length === 1 ? 's' : ''} an older one and restart${waiting.length === 1 ? 's' : ''} when idle; versions.js reports it until done: run this command again later.`);
    return { code: 3, lines, failed, waiting, selfRestart: selfLine };
  }
  say('');
  say(`Every role folder is on ${rel.version}.`);
  return { code: 0, lines, failed, waiting, selfRestart: selfLine };
}

function main(argv, { cwd = process.cwd(), env = process.env, who: given, ...deps } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `upgrade-teams.js: ${err.message}\n${USAGE}` }; }
  const who = given || require('./lib/gate-context.js').whoAmI({ cwd, env, project: o.project || undefined });
  const r = upgrade(o, { cwd, env, who, ...deps });
  return { code: r.code, out: o.json ? JSON.stringify({ code: r.code, failed: r.failed, waiting: r.waiting, selfRestart: r.selfRestart || null, lines: r.lines }, null, 2) : r.lines.join('\n') };
}

module.exports = { main, upgrade, parse, selfRestart };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 1, out: `upgrade-teams.js: ${first(err)}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
