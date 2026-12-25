#!/usr/bin/env node
// scripts/upgrade-teams.js — one step that brings every role folder of every product to the released plugin
// version, with no terminal and no typed yes.
//   upgrade-teams.js [--project <root>] [--dry-run] [--no-restart] [--json]
// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed. That is
// standing policy, so this asks nobody; what only the owner can do (sign-in, consent, payment, a secret) is not in
// it. The read (versions.js) is the whole host. This run acts on the whole host when it is the host manager's or runs
// outside a role session (the watchdog's host run, a terminal); from a Chief of Staff's session it acts on that
// project and the products it serves, and names the folders of other products as left to that product's own Chief of
// Staff or the watchdog's host run (exit 3, not 1). --project narrows to one product and says so. In order:
//   0. bring each project's shared checkout up to its remote's default branch, and the project checkouts of the roles
//      with no session open (followProjects): team.json and the briefs the steps below read are then the current ones;
//   1. refresh the marketplace (claude plugin marketplace update), then read the released version;
//      While the owner's "go back" holds the machine on a version (lib/version-target.js) there is no refresh: the
//      marketplace's copy is put on that commit, and every folder goes to it, down as well as up;
//   2. for each role folder, install (no install yet) or update (an older one) the plugin for that folder alone,
//      through plugin-local.js, which always passes --scope local and judges the folder: never another scope;
//   3. prepare the folder again with the new version's own prepare-role.js, so its settings, lane rules and brief
//      match the version it now runs;
//      The folder of a role retired in team.json, or taken out of it, is not prepared: its install is removed (claude plugin uninstall
//      --scope local, through plugin-local.js), once no session is open there; the folder and its records stay. Made
//      active again, the role's folder has no install, so step 2 installs it and step 3 prepares it;
//   4. a running session on an old version is restarted onto the new one only when it is idle, through
//      team-revive's stale-session restart (its safeties and caps); a busy one is listed as "restarts when idle"
//      and versions.js reports it until it has; this session's own is never restarted here: the one command that
//      restarts it, last, is printed.
// It is safe to run again: a folder already on the release is left as it is (it is prepared again, which changes
// nothing a second time), an install that failed is tried again. If any folder fails, every one that failed is
// named, the exit is 1, and versions.js keeps failing until it is fixed.
// Exit codes: 0 every folder is on the release and no session waits; 1 a folder failed, or the release or a team
// could not be read; 2 usage; 3 nothing failed, and some sessions restart when idle, a retired role's session is still open, or some folders of other products
// are left to their own Chief of Staff or the host run (run it again, or that run does); 4 is the read's (versions.js).
// Not throttled: a run by hand always goes ahead. The watchdog's automatic runs are throttled and backed off
// (lib/auto-upgrade.js) and may pass o.restartOnly (no refresh, install or prepare: only the idle-session restarts),
// o.unattended, o.changed (the roots whose team.json changed: only those are prepared again when they need no install) and
// o.budgetMs (stop starting new folders after that long).
const fs = require('fs');
const path = require('path');
const os = require('os');
const TV = require('./lib/team-versions.js');
const PV = require('./lib/plugin-version.js');
const R = require('./lib/team-revive.js');
const PL = require('./plugin-local.js');
const VT = require('./lib/version-target.js');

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
const first = (err) => String((err && err.message) || err).split('\n').slice(0, 4).map((l) => l.trim()).join(' ').slice(0, 320);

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

// What still runs in a role folder and may not be in the session list: a user unit that serves it and is active, and a
// Remote Control server started there that holds no session now. null: nothing found; else what it is, for the line.
// A unit whose state is not known counts as running. exec: systemctl; ps: every process's `pid args`; cwdOf(pid): its
// working directory, or null where the system does not tell (no /proc): such a server is not seen.
function runningIn(dir, { home, exec, ps = require('./team-revive.js').psAll, cwdOf = (pid) => { try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch (err) { return null; } } } = {}) {
  const { RC_SERVER } = require('./team-revive.js');
  const systemctl = exec || ((c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }));
  const own = R.unitDirOf(home) === R.unitDirOf() || exec; // systemctl answers for the user's own unit directory only
  for (const u of R.servingUnits(dir, { home, ...(exec ? { exec } : {}) })) {
    if (!own || R.unitActivity(u.unit, systemctl).active !== false) return `the unit ${u.unit} runs there: stop it with systemctl --user disable --now ${u.unit}`;
  }
  let rows;
  try { rows = String(ps()).split('\n'); } catch (err) { return `the running processes could not be listed (${first(err)}), so whether a Remote Control server runs there is not known`; }
  for (const row of rows) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(row);
    if (!m || !RC_SERVER.test(m[2])) continue;
    const at = cwdOf(Number(m[1]));
    if (at && require('./lib/one-session.js').inside(real(at), real(dir))) return `a Remote Control server runs there (pid ${m[1]}): end it`;
  }
  return null;
}

// The projects follow their main branch by themselves (owner rule, 2026-12-23: whoever can update the folders does it,
// and no update waits for a person who types git). For each root: the shared project checkout, then the `project`
// checkout in each prepared role folder, which prepare-role.js clones once and nothing brought up to date after. Each
// is a fast-forward of the default branch and nothing else (lib/follow-main.js holds the rules).
// A role's checkout is touched only when no session is open for that role and no wake of it runs: under a session, its
// files would change while it reads them. When the sessions cannot be listed, none is.
// Under the owner's pause this runs, as the version upgrade does: it starts and wakes nobody and moves no work.
// live(): the open sessions, or null. -> { lines, projects: [{ root, state, behind }] }: behind, one line when the
// shared checkout stays behind until somebody acts; '' when it follows. passing: true for a state that usually ends by
// itself (no network, somebody at work there), which the watchdog warns of only when it lasts.
// allowBypass: a person's own run, which may bring in a team.json that gives every session bypassPermissions.
function followProjects(roots, { env = process.env, live = () => null, now, allowBypass = false, follow = require('./lib/follow-main.js').followMain } = {}) {
  const WD = require('./lib/watchdog.js');
  const OS = require('./lib/one-session.js');
  const out = { lines: [], projects: [] };
  const short = (r) => `${r.from.slice(0, 8)} to ${r.to.slice(0, 8)} on ${r.branch}`;
  let open;
  const seen = new Set();
  for (const root of roots) {
    if (seen.has(real(root))) continue;
    seen.add(real(root));
    // whatever goes wrong with one project is said of it, and the next one is looked at
    try { one(root); } catch (err) { const why = `${path.basename(root)}: the project folder could not be looked at (${first(err)})`; out.lines.push(why); out.projects.push({ root, state: 'failed', behind: why, passing: true }); }
  }
  function one(root) {
    const r = follow(root, { env, allowBypass });
    if (r.state === 'none') return;
    const f = TV.roleFolders(root); // read after the update: the roles team.json names now
    const name = (f.team && f.team.project) || path.basename(root);
    if (r.state === 'updated') out.lines.push(`${name}: the project folder is brought up to date, ${short(r)} (${root})`);
    else if (r.why) out.lines.push(`${name}: the project folder is left as it is (${root}): ${r.why}`);
    out.projects.push({ root, state: r.state, behind: r.why && r.state !== 'ahead' ? `${name}: the project folder does not follow its remote: ${r.why}` : '', passing: ['busy', 'failed', 'unreachable'].includes(r.state) });
    if (r.state === 'unreachable') return; // its roles' checkouts have the same remote
    const done = [];
    const left = [];
    for (const x of f.folders || []) {
      const dir = path.join(x.dir, 'project');
      if (!fs.existsSync(path.join(dir, '.git'))) continue;
      if (open === undefined) { open = live(); if (Array.isArray(open)) open = open.filter(Boolean).map((s) => (s.cwd ? { ...s, cwd: real(s.cwd) } : s)); }
      const sessions = Array.isArray(open) ? OS.liveOf(x.instance, { roleDir: real(x.dir), live: open, prefix: f.team.prefix }) : null;
      const wake = WD.logRows(root).filter((w) => w.type === 'wake' && w.instance === x.instance && w.pid).pop();
      if (!sessions || sessions.length || (wake && WD.pidAlive(wake.pid, { since: wake.at, ...(now ? { now } : {}) }))) { left.push(`${x.instance} (${sessions ? 'a session is open' : 'the open sessions could not be listed'})`); continue; }
      const c = follow(dir, { env, allowBypass: true }); // its team.json rules nobody: the shared one does
      if (c.state === 'updated') done.push(x.instance);
      else if (c.why) left.push(`${x.instance} (${c.why})`);
    }
    if (done.length) out.lines.push(`${name}: project checkouts of roles brought up to date: ${done.join(', ')}`);
    if (left.length) out.lines.push(`${name}: project checkouts of roles left as they are: ${left.join('; ')}`);
  }
  return out;
}

// failed: { folder, why } is the host's (the release, the install record, its team list) and holds everything.
// With `team`, a project's root, it is that project's: whatever goes wrong in what is done for a project holds its own
// sessions and no other project (uninstall: not even those, it is a retired role's). With `loose`, no project's.
// unreached: the time ran out before that folder; the project is not restarted now, and nothing is held against it.
// -> { code, lines, failed: [{ folder, why, team?, uninstall?, loose? }], waiting: [line], selfRestart }
function upgrade(o, { clock = Date.now, env = process.env, cwd = process.cwd(), home = os.homedir(), config, who = {}, run, bin, live, relist, prepare = preparerOf, revive, reviveDeps = {}, runDeps = {}, rootDeps = {}, inRole = false, identity } = {}) {
  const lines = [];
  const failed = [];
  const waiting = [];
  const say = (s) => lines.push(s);
  const conf = config || R.configDirOf(env, home);
  const own = who.root || (o.project ? path.resolve(o.project) : null);
  // outside any role session: the host job, a terminal; plugin-local.js is asked to judge a folder as start.js does
  // outside a role session. Never when a role session runs this (inRole: main reads that from the processes above
  // the command, lib/session-identity.js); the role variables being blank can only be believed with none above.
  const outside = !inRole && !env.DELIVERY_ROLE && !env.DELIVERY_PROJECT_ROOT && !who.roleId;
  if (outside) say('running outside a role session: any role folder with a role marker under a <project>-team directory may be installed into');
  // a role session runs this as a matter of routine, so only a run outside one is a person's own
  const unattended = Boolean(o.unattended || inRole);
  const narrow = Boolean(o.project);
  const t = TV.productRoots({ own, project: o.project, all: !narrow, hostManager: who.roleId === 'host-manager' || outside, deps: { env, home, ...rootDeps } });
  if (t.refused) return { code: 1, lines: [`upgrade-teams.js: ${t.refused}`], failed, waiting };
  for (const l of t.left) { failed.push({ folder: 'host team list', why: l }); say(`COULD NOT CHECK ${l}`); }
  if (narrow) say(`NARROWED to ${path.resolve(o.project)}: the rest of the host is not upgraded by this run`);
  const callerDir = who.roleDir || env.DELIVERY_ROLE_DIR || null;
  const runOpts = { ...(run ? { run } : {}), ...(bin ? { bin } : {}), outside, ...(identity ? { identity } : {}) };

  // 1. the release, or the version the owner went back to
  const hold = VT.readTarget(env, home);
  const target = hold && hold.commit ? hold : null;
  if (hold && hold.ignored) say(hold.ignored);
  if (o.dryRun) say('dry run: the marketplace is not refreshed and nothing is installed, prepared or restarted');
  else if (o.restartOnly) say('restart pass: no refresh, install or prepare, only the sessions on an older version');
  else if (target || (hold && hold.bad)) {
    const why = target && VT.aim(conf, target, { env, home });
    if (why) { say(`the machine is to be on ${target.version} and cannot be brought there: ${why}; no folder was changed`); return { code: 1, lines, failed: [...failed, { folder: `go back to ${target.version}`, why }], waiting }; }
    say('the marketplace is not refreshed while the machine is held on a version');
  } else {
    const rf = PL.refreshMarketplace({ env, cwd, ...(run ? { run } : {}), ...(bin ? { bin } : {}) });
    if (!rf.ok) { say(`the marketplace was not refreshed: ${rf.why}; no folder was changed, so what is released is not known`); return { code: 1, lines, failed: [...failed, { folder: 'marketplace', why: rf.why }], waiting }; }
    say(`marketplace refreshed${rf.said ? `: ${rf.said}` : ''}`);
  }
  const rel = TV.released(conf, { env, home });
  if (rel.unknown) { say(`the released version cannot be read: ${rel.unknown}; no folder was changed`); return { code: 1, lines, failed: [...failed, { folder: 'marketplace', why: rel.unknown }], waiting }; }
  say(`released: ${rel.version} (${rel.from})`);

  // 2. and 3. each role folder the host holds, the caller's own last: the manifests' and every one the install record lists
  const items = [];
  const left = [];
  let found = TV.snapshot({ roots: t.roots, config: conf, env, home, live: [], narrow });
  // the host manager's run, and one outside a role session, act on everything; a Chief of Staff's on its own project
  // and the products it serves: the rest is named and left to that product's own Chief of Staff or the host run
  const actsOnAll = narrow || outside || who.roleId === 'host-manager';
  const mine = actsOnAll ? null : new Set(TV.productRoots({ own, all: false, deps: { env, home, ...rootDeps } }).roots.map(real));
  const liveNow = () => (typeof live === 'function' ? live() : live !== undefined ? live : require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  // 0. the projects this run acts on, before their team.json is read for the folders (o.followed: the watchdog did it)
  if (!o.dryRun && !o.restartOnly && !o.followed) {
    const fp = followProjects(found.products.map((p) => p.root).filter((r) => !mine || mine.has(real(r))), { env, live: liveNow, allowBypass: !unattended });
    fp.lines.forEach(say);
    if (fp.projects.some((p) => p.state === 'updated')) found = TV.snapshot({ roots: t.roots, config: conf, env, home, live: [], narrow });
  }
  const leftTo = 'left to that product\'s own Chief of Staff or the watchdog\'s host run';
  for (const u of found.unresolved || []) {
    if (mine) { left.push(u.dir); say(`${u.dir}: listed in the install record, and ${u.why}; ${leftTo}`); continue; }
    failed.push({ folder: u.dir, why: `listed in the install record, and ${u.why}`, loose: true }); say(`${u.dir}: listed in the install record, and ${u.why}`);
  }
  for (const pr of found.products) {
    if (mine && !mine.has(real(pr.root))) {
      const off = pr.folders.filter((x) => (x.retired ? x.installed !== rel.version : x.state !== 'current') || (!x.retired && x.kind !== 'project' && x.preparedWith !== x.installed));
      if (off.length || pr.problem) { left.push(pr.name); say(`${pr.name}: ${off.length || 'its'} folder${off.length === 1 ? '' : 's'} not on ${rel.version}: ${leftTo}`); }
      continue;
    }
    if (pr.problem) { failed.push({ folder: pr.root, why: pr.problem, team: pr.root }); say(`${pr.name}: ${pr.problem}`); continue; }
    for (const x of pr.folders) items.push({ instance: x.instance, role: x.role, dir: x.dir, root: pr.root, product: pr.name, project: x.kind === 'project', retired: Boolean(x.retired), gone: Boolean(x.gone) });
  }
  for (const x of found.strays || []) say(`${x.dir}: the plugin ${x.version || ''} is installed there, outside any onboarded product; it is not changed here, and the host manager can remove it with: ${x.remove}, if the owner asks for it`);
  for (const l of found.uncovered || []) say(l);
  for (const x of found.mismatched || []) if (!mine || mine.has(real(x.root))) say(TV.mismatchLine(x));
  if (found.stale && found.stale.length) say(`stale records (listed in the install record, folder gone; not a failure): ${found.stale.join(', ')}`);
  const began = clock();
  // a project the last run held back comes after the others, so that one whose installs hang does not use up their time
  const before = new Set((o.held || []).map(real));
  const late = (x) => (same(x.dir, callerDir) ? 2 : before.has(real(x.root)) ? 1 : 0);
  items.sort((a, b) => late(a) - late(b));
  // the sessions open in a retired role's folder, listed at the moment its install would be removed; null: not listed
  const openIn = (it) => {
    const now = liveNow();
    if (!Array.isArray(now)) return null;
    const f = TV.roleFolders(it.root);
    return require('./lib/one-session.js').liveOf(it.instance, { roleDir: real(it.dir), live: now.filter(Boolean).map((s) => (s.cwd ? { ...s, cwd: real(s.cwd) } : s)), prefix: (f.team && f.team.prefix) || null });
  };
  const heldBy = new Map(); // a retired role's folder -> what runs there besides a listed session
  const outLine = (s) => { say(`    ${s}`); };
  const held = (root) => failed.some((f) => f.team === root && !f.uninstall) || Boolean(o.restartOnly && before.has(real(root)));
  const stopped = new Set(); // the projects whose install failed: the next one there would most likely fail, or hang, as well
  const stop = (root) => { if (!target) stopped.add(root); }; // going back, every folder is tried
  // asked before each install: the target is still the one this run began with, and the marketplace's copy stands on it
  const offTarget = () => (JSON.stringify(VT.readTarget(env, home)) !== JSON.stringify(hold) ? 'which version this machine is held on changed during this run' : target && VT.aim(conf, target, { env, home }));
  // a team.json that newly gives every session bypassPermissions is applied by a person's own run, never by the watchdog's or a role session's
  if (unattended) for (const root of new Set(items.map((x) => x.root))) { const why = TV.bypassHeld(root); if (why) { failed.push({ folder: root, why, team: root }); say(`${root}: ${why}`); } }
  const whole = new Set(failed.map((f) => f.team));
  let step; // what was being done when something threw
  for (const it of o.restartOnly ? [] : items.filter((x) => !whole.has(x.root))) {
    const tag = `${it.product}/${it.instance}`;
    if (stopped.has(it.root)) continue;
    step = 'the install';
    try {
      // one automatic attempt has an overall time budget: no new folder is started past it; the next attempt takes up the rest
      if (o.budgetMs && clock() - began > o.budgetMs) { failed.push({ folder: tag, why: `the time budget of this attempt (${Math.round(o.budgetMs / 60000)} min) was used up before this folder`, team: it.root, unreached: true }); say(`${tag}: not reached: the time budget of this attempt was used up`); continue; }
      const i0 = TV.installs(conf);
      if (i0.unreadable) { failed.push({ folder: tag, why: i0.unreadable }); say(`${tag}: ${i0.unreadable}`); continue; }
      const rec = TV.folderInstall(i0.entries, it.dir);
      // a retired role runs no session: there is nothing to prepare, and an install left there would be a version nobody
      // upgrades. Its install is removed, never under an open session, and the folder and its records stay.
      if (it.retired) {
        if (!rec) continue;
        const open = openIn(it);
        if (open === null || open.length) {
          say(`${tag}: ${TV.retiredText(it)}; ${open === null ? 'the open sessions could not be listed, so its plugin install is left' : `a session is open in its folder (${require('./lib/one-session.js').described(open)}), so its plugin install is left until that session is gone`}`);
          continue;
        }
        const runs = runningIn(it.dir, { home, ...runDeps });
        if (runs) { heldBy.set(real(it.dir), runs); say(`${tag}: ${TV.retiredText(it)}; ${runs}; its plugin install is left until then`); continue; }
        // read again at the last moment: an install is removed from this role's own folder only
        const other = TV.notItsFolder(it.dir, it.instance, it.root);
        if (other) { say(`${tag}: ${it.dir} is not its folder (${other}): the install there is left as it is`); continue; }
        if (o.dryRun) { say(`${tag}: ${TV.retiredText(it)}: would remove its plugin install (${rec.version || 'version not recorded'}); the folder and its records stay`); continue; }
        const code = PL.main(['uninstall', '--dir', it.dir], { env, cwd, out: outLine, err: outLine, ...runOpts, retired: true });
        const i1 = code ? null : TV.installs(conf);
        const why = code ? `plugin-local.js uninstall exited ${code}` : !i1.entries ? i1.unreadable : TV.folderInstall(i1.entries, it.dir) ? 'after the uninstall the folder still holds an install' : null;
        if (why) { failed.push({ folder: tag, why, team: it.root, uninstall: true }); say(`${tag}: ${TV.retiredText(it)}; uninstall FAILED: ${why}`); continue; }
        say(`${tag}: ${TV.retiredText(it)}: its plugin install is removed; the folder and its records stay`);
        continue;
      }
      const cmp = rec && rec.version ? TV.compareVersions(rec.version, rel.version) : null;
      const verb = !rec ? 'install' : cmp === 0 || (cmp === 1 && !target) ? null : 'update';
      if (rec && cmp === 1 && !target) { failed.push({ folder: tag, why: `installed ${rec.version}, which is newer than the released ${rel.version}; it is not downgraded`, team: it.root }); say(`${tag}: installed ${rec.version} is newer than the released ${rel.version}; left as it is`); continue; }
      if (o.dryRun) { say(`${tag}: ${verb ? `would ${verb} ${rel.version} (${rec ? `now ${rec.version}` : 'no install'})` : `already on ${rel.version}`}, then prepare again`); continue; }
      if (verb) {
        const off = offTarget();
        if (off) { failed.push({ folder: tag, why: off, team: it.root }); say(`${tag}: not changed: ${off}`); continue; }
        const code = PL.main([verb, '--dir', it.dir], { env, cwd, out: outLine, err: outLine, ...runOpts, offline: Boolean(target) });
        if (code) { failed.push({ folder: tag, why: `plugin-local.js ${verb} exited ${code}`, team: it.root }); stop(it.root); say(`${tag}: ${verb} FAILED (exit ${code})`); continue; }
        const i1 = TV.installs(conf);
        const r1 = i1.entries ? TV.folderInstall(i1.entries, it.dir) : null;
        if (!r1 || r1.version !== rel.version) { failed.push({ folder: tag, why: `after the ${verb} the folder holds ${r1 && r1.version ? r1.version : 'no install'}, not ${rel.version}`, team: it.root }); stop(it.root); say(`${tag}: ${verb} ran but the folder holds ${r1 && r1.version ? r1.version : 'no install'}, not ${rel.version}`); continue; }
        const unlike = target && VT.aim(conf, target, { env, home });
        if (unlike) { failed.push({ folder: tag, why: unlike, team: it.root }); say(`${tag}: ${verb} FAILED: ${unlike}`); continue; }
        say(`${tag}: ${verb === 'install' ? 'installed' : cmp === 1 ? 'taken back to' : 'updated'} ${rel.version}`);
      } else say(`${tag}: already on ${rel.version}`);
      // a project folder holds the plugin only: there is no role to prepare
      if (it.project) continue;
      // the watchdog's run prepares again only what needs it: another version, or a project whose team.json changed
      if (o.changed && !verb && !o.changed.includes(it.root) && TV.preparedWith(it.dir) === rel.version) continue;
      const now = TV.folderInstall(TV.installs(conf).entries || [], it.dir);
      step = 'prepare-role';
      const p = prepare(now && now.installPath);
      const done = p.prepareRole({ projectRoot: it.root, instance: it.instance, teamDir: path.dirname(it.dir), pluginRoot: p.pluginRoot, env, refresh: true, ...(identity ? { identity } : {}) });
      for (const w of ((done && done.files) || []).filter((x) => /^warning: /.test(x))) say(`${tag}: ${w}`);
      const pw = TV.preparedWith(it.dir);
      // prepare-role runs from the copy Claude Code loads in that folder, whose rules must be the ones written; when that
      // copy is not the released content (an old copy filed under the same version) the marker shows it, and it is said
      if (pw !== rel.version) throw new Error(`the installed copy at ${p.pluginRoot} did not record ${rel.version} (it recorded ${pw || 'none'}): an old copy of the same version?`);
      say(`${tag}: prepared for ${rel.version}`);
    } catch (err) { if (step === 'the install') stop(it.root); failed.push({ folder: tag, why: `${step} failed: ${first(err)}`, team: it.root }); say(`${tag}: ${step} FAILED: ${first(err)}`); }
  }

  if (o.dryRun) return { code: 0, lines, failed, waiting, left };
  const hostLikely = stopped.size > 0 && items.every((x) => whole.has(x.root) || stopped.has(x.root));
  if (hostLikely) say('the plugin install failed in every project: the cause is probably this host, not a project');
  const notUpgraded = (more = {}) => {
    say('');
    say(`NOT upgraded: ${failed.length} failed`);
    for (const f of failed) say(`  ${f.folder}: ${f.why}`);
    say('versions.js keeps reporting until this is fixed; run this command again once it is.');
    return { code: 1, lines, failed, waiting, hostLikely, ...more };
  };
  if (failed.some((f) => !f.team && !f.loose)) return notUpgraded();

  // 4. the sessions on an old version: restarted when idle, the caller's own never here
  const unitOf = reviveDeps.unitOf || ((d) => R.remoteControlUnitFor(d, { home }));
  const now = liveNow();
  const snap = TV.snapshot({ roots: t.roots, config: conf, env, home, live: now, narrow, unitOf, loadedOf: reviveDeps.loadedOf || TV.loadedVersion(conf, { loadedInstalled: require('./team-revive.js').loadedInstalled, env, home }) });
  // going back: every folder that still has another version, whatever held it, with the sessions open in it
  const inside = require('./lib/one-session.js').inside;
  const remains = !target ? [] : (TV.installs(conf).entries || []).filter((e) => e.scope === 'local' && e.projectPath && e.version !== target.version && fs.existsSync(e.projectPath) && !(found.strays || []).some((x) => same(x.dir, e.projectPath))).map((e) => {
    const at = now && now.filter((s) => s && s.cwd && inside(real(s.cwd), real(e.projectPath)));
    return `still on ${e.version}: ${e.projectPath} (${!at ? 'the open sessions could not be listed' : at.length ? `a session is open there: ${at.map((s) => `${s.status || 'status not known'}${s.pid ? `, pid ${s.pid}` : ''}`).join('; ')}` : 'no session is open there'}; none is started from it)`;
  });
  remains.forEach(say);
  const pausedOf = reviveDeps.pausedOf || ((root) => { try { return Boolean(require('./lib/goal.js').activePause(root, { warn: false }).paused); } catch (err) { return true; } });
  let selfLine = null;
  // a retired role's folder that still holds its install: never restarted, named until its session is gone
  const kept = [];
  for (const p of snap.products.filter((x) => !mine || mine.has(real(x.root)))) {
    for (const x of p.folders.filter((y) => y.retired && !failed.some((f) => f.folder === `${p.name}/${y.instance}`))) {
      const line = `${p.name}/${x.instance}: ${x.gone ? 'no longer in team.json' : 'retired'}, and its plugin install is still there: ${TV.retiredHeld(x) || heldBy.get(real(x.dir)) || (snap.liveKnown ? 'the next run removes it' : 'the open sessions could not be listed')}`;
      kept.push(line); waiting.push(line); say(line);
    }
  }
  for (const p of snap.products.filter((x) => (!mine || mine.has(real(x.root))) && !held(x.root) && !x.unready)) {
    const old = p.folders.filter((x) => !x.retired && x.session && x.session.old);
    if (!old.length) continue;
    const mine = old.filter((x) => same(x.dir, callerDir));
    for (const x of mine) { selfLine = selfRestart(x.dir, p.root, { home, unitOf: reviveDeps.unitOf }); say(`${p.name}/${x.instance}: this session loaded ${x.session.loaded}; it is not restarted here`); }
    const others = old.filter((x) => !same(x.dir, callerDir));
    if (!others.length) continue;
    let restarted = {};
    // the owner's pause (lib/team-revive.js assess): no session is started or woken, but one already running and
    // idle on an older plugin, served by the plugin's own unit, is restarted onto the release through that unit
    // (it starts no work); every other restart waits for the pause to lift, with the reason the pass gives
    const held = o.noRestart ? 'restarts are not made by this run' : null;
    const paused = !held && pausedOf(p.root);
    if (held) for (const x of others) restarted[x.instance] = { why: held };
    else try {
      const f = TV.roleFolders(p.root);
      const go = revive || require('./team-revive.js').revive;
      const r = go(p.root, f.team, { start: true, restartOnly: others.map((x) => x.instance), installed: rel.version, cwd, env, relist: relist || liveNow, live: liveNow(), ...reviveDeps.opts });
      restarted = r.restarted || {};
      // a restart the pass did not make says the pass's own reason (busy, a cap, the pause), never a bare "not restarted"
      for (const st of ((r.a && r.a.stale) || [])) {
        if (restarted[st.instance] || !st.stale) continue;
        const why = st.stale.skip || st.stale.held || (r.a.restart ? null : r.a.pauseUnreadable ? 'the owner\'s pause could not be read' : 'the open sessions could not be read');
        if (why) restarted[st.instance] = { why };
      }
    } catch (err) { for (const x of others) restarted[x.instance] = { why: first(err) }; }
    for (const x of others) {
      const r = restarted[x.instance];
      if (r && !r.why) say(`${p.name}/${x.instance}: restarted onto ${rel.version}${paused ? ' (under the owner\'s pause: it was running and idle, and the restart starts no work)' : ''}`);
      else {
        const why = r ? r.why : 'not restarted';
        const unit = x.session && x.session.unit;
        const how = unit ? `; the watchdog's next pass restarts it through ${unit} when it is idle (by hand: systemctl --user restart ${unit})` : '';
        waiting.push(`${p.name}/${x.instance}: restarts when idle (${why})${how}`);
        say(`${p.name}/${x.instance}: restarts when idle: ${why}${how}`);
      }
    }
  }
  if (selfLine) { waiting.push('this session restarts last'); say(`This session runs an older version. It is restarted last, when it is idle, by: ${selfLine}`); }
  const keptText = kept.length ? `${kept.length} retired role${kept.length === 1 ? ' keeps its install' : 's keep their installs'} ${snap.liveKnown ? 'until no session or server runs there' : 'because the open sessions could not be listed'}` : null;
  if (failed.length) return notUpgraded({ remains, kept, keptText, left, selfRestart: selfLine });
  if (waiting.length) {
    say('');
    const n = waiting.length - kept.length;
    say(`Every role folder${kept.length ? ' of a role that is not retired' : ''} is on ${rel.version}.${n ? ` ${n} session${n === 1 ? '' : 's'} still run${n === 1 ? 's' : ''} an older one and restart${n === 1 ? 's' : ''} when idle.` : ''}${keptText ? ` ${keptText}.` : ''} versions.js reports it until done: run this command again later.`);
    return { code: 3, lines, failed, waiting, remains, kept, keptText, left, selfRestart: selfLine };
  }
  say('');
  if (left.length) {
    say(`This run's folders are on ${rel.version}. ${left.length} other product${left.length === 1 ? ' is' : 's are'} ${leftTo} (exit 3, not a failure): ${left.join(', ')}.`);
    return { code: 3, lines, failed, waiting, left, selfRestart: selfLine };
  }
  say(`Every role folder is on ${rel.version}.`);
  return { code: 0, lines, failed, waiting, left, selfRestart: selfLine };
}

// Which session runs this decides how far it acts (the header), so it is read from the processes above the command
// (lib/session-identity.js), never from its environment: with DELIVERY_ROLE and DELIVERY_PROJECT_ROOT blanked on the
// command line, a builder's run used to count as one outside any role session and acted on the whole host. In a
// role session the role and project are the session's own, and the role variables handed on (plugin-local.js,
// prepare-role.js read them) are rebuilt from it. procs (tests): the processes above this command.
function main(argv, { cwd = process.cwd(), env = process.env, who: given, procs, ...deps } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `upgrade-teams.js: ${err.message}\n${USAGE}` }; }
  let who = given;
  let inRole = false;
  let id;
  if (!given) {
    const SI = require('./lib/session-identity.js');
    id = SI.identify(procs ? { procs } : {});
    if (id.kind === 'unclear') return { code: 1, out: `upgrade-teams.js: refused: ${id.why}. Run it as a command of the Chief of Staff's or the host manager's own session, or leave it to the watchdog's host run.` };
    if (id.kind === 'role') {
      who = SI.whoOf(id);
      env = SI.roleEnv(env, id);
      inRole = true;
    } else {
      const said = SI.signs(cwd, env);
      if (said && id.kind === 'unknown') return { code: 1, out: `upgrade-teams.js: refused: ${said}, and whether a role session runs this command cannot be read (${id.why}). A role is never taken from a command's environment or directory; run it as a command of the role session itself, outside any sandbox, or from a shell with no DELIVERY_ROLE variable set.` };
      // a sandbox any session can make around a command hides the session that made it: not a run from outside
      // nor is a session hosted inside a role session's unit (lib/session-identity.js hidden). A dry run changes nothing
      const h = SI.hidden(id);
      if (h && !o.dryRun) return { code: 1, out: `upgrade-teams.js: refused: ${h}. ${id.kind === 'unknown' ? 'Run it outside the sandbox.' : 'Run it from a terminal, or leave it to the watchdog\'s host run.'}` };
      who = require('./lib/gate-context.js').whoAmI({ cwd, env, project: o.project || undefined, identity: id });
    }
  }
  // prepare-role and plugin-local judge the same session (the identity read here), not one they read again; a who
  // given in code (tests) stands for the session it names
  if (given) id = given.roleId ? { kind: 'role', instance: given.instance, roleId: given.roleId, roleDir: given.roleDir, projectRoot: given.root, env: null } : { kind: 'none' };
  const r = upgrade(o, { cwd, env, who, inRole, identity: id, ...deps });
  return { code: r.code, out: o.json ? JSON.stringify({ code: r.code, failed: r.failed, waiting: r.waiting, selfRestart: r.selfRestart || null, lines: r.lines }, null, 2) : r.lines.join('\n') };
}

module.exports = { main, runningIn, followProjects, upgrade, parse, selfRestart };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2), { procs: require('./lib/session-identity.js').realProcs() }); } catch (err) { r = { code: 1, out: `upgrade-teams.js: ${first(err)}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
