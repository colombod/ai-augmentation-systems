// scripts/lib/team-versions.js — which plugin version every role folder of every product on this host is on.
//
// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed.
// Role sessions each run in their own folder (<project>-team/<instance>/) with the plugin installed for that
// folder alone (Claude Code's local scope, recorded in <config>/plugins/installed_plugins.json with the
// folder's path). Folders drifted onto four versions on one host, so this reads them all, side by side:
//   - versions.js prints the read (snapshot below) and exits non-zero while the folders are not on one version;
//   - upgrade-teams.js brings every folder to the released version (it reads this too);
//   - team-revive.js start, start.js --launch and the watchdog's wake ask startProblem before they start or
//     wake a session from a folder, and start nothing when it names a problem (fail closed: a version that
//     cannot be read is a problem).
// Pure reads: this file runs no program and writes nothing. The one the host's marketplace and installs are
// read from is the Claude configuration directory (CLAUDE_CONFIG_DIR, else ~/.claude).
const fs = require('fs');
const path = require('path');
const M = require('./manifest.js');
const PV = require('./plugin-version.js');
const OS = require('./one-session.js');

const PLUGIN = 'delivery';
const MARKETPLACE = 'ai-augmentation-systems';
const KEY = `${PLUGIN}@${MARKETPLACE}`;

const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const first = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 160);
const MARKER = '.delivery-role.json';

// -> { value } | { missing: true } | { unreadable: why }
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { missing: true } : { unreadable: `${file} cannot be read (${first(err)})` }; }
  try { return { value: JSON.parse(text) }; } catch (err) { return { unreadable: `${file} is not JSON` }; }
}

// The records of this plugin in installed_plugins.json: [{ scope, projectPath, version, installPath }].
// A missing file is no install at all; one that cannot be read is { unreadable }.
function installs(config) {
  const r = readJson(path.join(config, 'plugins', 'installed_plugins.json'));
  if (r.missing) return { entries: [] };
  if (r.unreadable) return { unreadable: r.unreadable };
  const plugins = r.value && (r.value.plugins || r.value);
  const list = plugins && typeof plugins === 'object' ? plugins[KEY] : null;
  if (list !== undefined && list !== null && !Array.isArray(list) && typeof list !== 'object') return { unreadable: 'installed_plugins.json lists the delivery plugin in a form that is not read' };
  const entries = (Array.isArray(list) ? list : list ? [list] : []).filter((e) => e && typeof e === 'object')
    .map((e) => ({ scope: e.scope || 'user', projectPath: typeof e.projectPath === 'string' ? e.projectPath : null, version: typeof e.version === 'string' ? e.version : null, installPath: typeof e.installPath === 'string' ? e.installPath : null }));
  return { entries };
}

// The local-scope record for one folder, or null. A user-scope install never counts: the plugin is installed
// per folder only (the owner forbids an all-projects install).
const folderInstall = (entries, dir) => entries.filter((e) => e.scope === 'local' && e.projectPath && real(e.projectPath) === real(dir)).pop() || null;

// The version the marketplace carries now: its clone's catalog entry for the plugin, else the newest version
// directory in the plugin cache. -> { version, from } | { unknown: why }. Refresh the marketplace first
// (upgrade-teams.js does) or this is what was fetched last.
function released(config) {
  const known = readJson(path.join(config, 'plugins', 'known_marketplaces.json'));
  if (known.unreadable) return { unknown: known.unreadable };
  const loc = known.value && known.value[MARKETPLACE] && known.value[MARKETPLACE].installLocation;
  if (loc) {
    const cat = readJson(path.join(loc, '.claude-plugin', 'marketplace.json'));
    if (cat.unreadable) return { unknown: cat.unreadable };
    const e = cat.value && Array.isArray(cat.value.plugins) ? cat.value.plugins.find((p) => p && p.name === PLUGIN) : null;
    if (e && typeof e.version === 'string' && PV.compare(e.version, e.version) === 0) return { version: e.version, from: 'the marketplace catalog' };
    if (e && typeof e.source === 'string') {
      const v = PV.runningVersion(path.resolve(loc, e.source));
      if (v) return { version: v, from: 'the marketplace plugin manifest' };
    }
  }
  let names = [];
  try { names = fs.readdirSync(path.join(config, 'plugins', 'cache', MARKETPLACE, PLUGIN)); } catch (err) { names = []; }
  const best = names.filter((n) => PV.compare(n, n) === 0).sort((a, b) => PV.compare(a, b)).pop();
  return best ? { version: best, from: 'the plugin cache' } : { unknown: 'the marketplace names no released version of the delivery plugin' };
}

// The role folders of one product on this machine: { folders: [{ instance, role, dir }] } or { problem }.
// A folder counts when it is prepared (it holds a role marker), or with `unprepared` whatever it holds; a role
// retired in team.json has none to count.
function roleFolders(root, { unprepared = false } = {}) {
  let team;
  // team.json alone: which hosts the team names is not a version's concern
  try {
    team = M.normalizeAliases(JSON.parse(fs.readFileSync(path.join(root, M.TEAM_REL), 'utf8')));
    if (!team || !Array.isArray(team.roles)) throw new Error('team.json has no roles list');
  } catch (err) { return { problem: `the team at ${root} cannot be read (${first(err)})` }; }
  let roster = {};
  try { roster = require('./roster.js').readRoster(root).instances || {}; } catch (err) { roster = {}; }
  const folders = [];
  for (const { instance, role } of M.expandInstances(team)) {
    if (role && role.retired) continue;
    const dir = (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance);
    if (unprepared || fs.existsSync(path.join(dir, MARKER))) folders.push({ instance, role: M.canonicalRoleId(role.id), dir });
  }
  return { folders, team, roster };
}

const newestOf = (versions) => versions.filter((v) => PV.compare(v, v) === 0).sort((a, b) => PV.compare(a, b)).pop() || null;

// The command that fixes a mixed or missing version for one product.
const upgradeCommand = (root, pluginRoot = PV.PLUGIN_ROOT) => `node ${path.join(pluginRoot, 'scripts', 'upgrade-teams.js')} --project ${root}`;

// Why a session may not be started or woken from `dir` now, or null. The folder must hold an install, and it
// must be on the newest version installed across the team's folders: a team never runs on two versions.
// Fails closed: a record, a team or a version that cannot be read is a reason.
function startProblem(root, dir, { config, pluginRoot } = {}) {
  const fix = upgradeCommand(root, pluginRoot);
  const i = installs(config);
  if (i.unreadable) return `the plugin install record cannot be read (${i.unreadable}), so which version ${dir} runs is not known and no session is started from it; fix: ${fix}`;
  const f = roleFolders(root, { unprepared: true });
  if (f.problem) return `${f.problem}, so the versions of its role folders are not known and no session is started from ${dir}; fix: ${fix}`;
  const mine = folderInstall(i.entries, dir);
  if (!mine || !mine.version) return `the delivery plugin is not installed for ${dir} (local scope), so no session is started from it; fix: ${fix}`;
  if (PV.compare(mine.version, mine.version) !== 0) return `the install for ${dir} names a version that is not read (${JSON.stringify(mine.version)}), so no session is started from it; fix: ${fix}`;
  const versions = f.folders.map((x) => (folderInstall(i.entries, x.dir) || {}).version).filter(Boolean);
  const newest = newestOf([...versions, mine.version]);
  if (PV.compare(mine.version, newest) !== 0) return `${dir} has the delivery plugin ${mine.version} while the team's newest install is ${newest}: a team never runs on two versions, so no session is started from it; fix: ${fix}`;
  return null;
}

// Every project this host holds role folders of, found from the install record itself: each local-scope record of
// the plugin names a folder. Owner rule, 2026-12-21: mixed versions are never allowed, so the read cannot depend on
// which products a manifest or a team list happens to name. A folder is read through its role marker's project_root.
// -> { recorded: [{ dir, root, instance, role }], stale: [dir] (the record names a folder that is gone: reported, not a
// failure), unresolved: [{ dir, why }] (the folder is there and its project cannot be found: a failure) }
const PROJECT_FOLDER = '(project folder)';
function discover(entries) {
  const out = { recorded: [], projectFolders: [], stale: [], unresolved: [] };
  const seen = new Set();
  for (const e of entries) {
    if (e.scope !== 'local' || !e.projectPath) continue;
    const dir = path.resolve(e.projectPath);
    if (seen.has(real(dir))) continue;
    seen.add(real(dir));
    if (!fs.existsSync(dir)) { out.stale.push(dir); continue; }
    const m = readJson(path.join(dir, MARKER));
    const root = m.value && typeof m.value.project_root === 'string' && path.isAbsolute(m.value.project_root) ? m.value.project_root : null;
    // the project root itself (the quickstart installs the plugin there): no role marker, and the team manifest
    if (!root && m.missing && fs.existsSync(path.join(dir, M.TEAM_REL))) { out.projectFolders.push({ dir, root: dir }); continue; }
    if (!root) {
      const remove = `cd ${dir} && claude plugin uninstall delivery@${MARKETPLACE} --scope local`;
      out.unresolved.push({ dir, why: m.missing ? `it is neither a role folder (no role marker .delivery-role.json) nor a project folder (no ${M.TEAM_REL}), so its project is not known; if nothing should run the plugin there, remove that install with: ${remove}` : m.unreadable ? `${m.unreadable}; if the folder is not a role folder, remove that install with: ${remove}` : `its role marker names no project root; prepare the role again, or remove that install with: ${remove}` });
      continue;
    }
    if (!fs.existsSync(path.join(root, M.TEAM_REL))) { out.unresolved.push({ dir, why: `its project ${root} holds no team.json` }); continue; }
    out.recorded.push({ dir, root: path.resolve(root), instance: m.value.instance || path.basename(dir), role: m.value.role || null });
  }
  return out;
}

// What a role folder was last prepared with (its marker's prepared_with), or null when the marker records none
function preparedWith(dir) {
  const m = readJson(path.join(dir, MARKER));
  return m.value && typeof m.value.prepared_with === 'string' ? m.value.prepared_with : null;
}

// The read of the whole host. roots: the products a manifest names; config: the Claude configuration directory;
// live: the open sessions (a list, or null when they could not be listed); loadedOf(folder, session, installedVersion,
// root) the version a running session loaded, or null when unknown; unitOf(dir) the user unit that serves a folder.
// Host-wide by default: every folder the install record lists is read as well (discover), grouped by project.
// narrow: only `roots` are read, and the result says so. -> {
//   released, reference, products: [{ root, name, folders: [{ instance, role, dir, installed, state, preparedWith, session }], problem? }],
//   stale, problems: [line], ok, narrowed }
// state: 'current' | 'behind' | 'no install'. session: null (none runs) or { status, idle, loaded, old, unit }.
function snapshot({ roots, config, live, loadedOf = () => null, unitOf = () => null, pluginRoot, narrow = false }) {
  const problems = [];
  const i = installs(config);
  if (i.unreadable) problems.push(i.unreadable);
  const rel = released(config);
  if (rel.unknown) problems.push(`the released version cannot be read: ${rel.unknown}`);
  const found = !narrow && i.entries ? discover(i.entries) : { recorded: [], projectFolders: [], stale: [], unresolved: [] };
  for (const u of found.unresolved) problems.push(`${u.dir}: listed in the install record, and ${u.why}`);
  const allRoots = [...new Set([...roots, ...found.recorded.map((r) => r.root), ...found.projectFolders.map((r) => r.root)].map((r) => path.resolve(r)))];
  const products = [];
  for (const root of allRoots) {
    const f = roleFolders(root);
    if (f.problem) { products.push({ root, name: path.basename(root), folders: [], problem: f.problem }); problems.push(f.problem); continue; }
    const folders = f.folders.map(({ instance, role, dir }) => {
      const rec = i.entries ? folderInstall(i.entries, dir) : null;
      return { instance, role, dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix };
    });
    // a recorded folder the manifest and roster do not lead to (another place, another name) is read all the same
    for (const r of found.recorded.filter((x) => x.root === root && !folders.some((y) => real(y.dir) === real(x.dir)))) {
      const rec = folderInstall(i.entries, r.dir);
      folders.push({ instance: r.instance, role: r.role, dir: r.dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix });
    }
    // the project folder: the plugin installed in the project root itself, read with the product's role folders
    for (const r of found.projectFolders.filter((x) => real(x.root) === real(root))) {
      const rec = folderInstall(i.entries, r.dir);
      folders.push({ instance: PROJECT_FOLDER, role: null, kind: 'project', dir: r.dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix });
    }
    products.push({ root, name: f.team.project || path.basename(root), folders });
  }
  const all = products.flatMap((p) => p.folders);
  const reference = newestOf([...(rel.version ? [rel.version] : []), ...all.map((x) => x.installed).filter(Boolean)]);
  for (const p of products) {
    for (const x of p.folders) {
      x.state = !x.installed ? 'no install' : x.installed === reference ? 'current' : 'behind';
      const project = x.kind === 'project';
      x.preparedWith = project ? null : preparedWith(x.dir);
      const sessions = project ? [] : OS.liveOf(x.instance, { roleDir: x.dir, live, prefix: x.prefix });
      const s = sessions && sessions[0];
      if (s) {
        let loaded = null;
        try { loaded = loadedOf(x, s, x.installed, p.root); } catch (err) { loaded = null; }
        let unit = null;
        try { unit = unitOf(x.dir) || null; } catch (err) { unit = null; }
        x.session = { status: s.status || null, idle: s.status === 'idle', loaded, old: Boolean(loaded && reference && PV.compare(loaded, reference) === -1), pid: s.pid || null, sessionId: s.sessionId || null, unit };
      } else x.session = null;
      delete x.prefix;
      const tag = `${p.name}/${x.instance}`;
      if (x.state === 'no install') problems.push(`${tag}: no delivery plugin install for ${x.dir} (local scope)`);
      else if (x.state === 'behind') problems.push(`${tag}: installed ${x.installed}, the host is on ${reference} (${x.dir})`);
      // prepared for a version other than the one installed: its settings, lane rules and brief are another version's
      else if (!project && x.preparedWith !== x.installed) problems.push(`${tag}: installed ${x.installed}, but prepared with ${x.preparedWith || 'a version that recorded none'}: it is prepared again by the upgrade (${x.dir})`);
      if (x.session && x.session.old) problems.push(`${tag}: the running session loaded ${x.session.loaded}, not ${reference}: restarts when idle${x.session.idle ? '' : ` (it is ${x.session.status || 'busy'} now)`}${x.session.unit ? `; it is served by ${x.session.unit}: systemctl --user restart ${x.session.unit}` : ''}`);
    }
  }
  return { released: rel.version || null, releasedFrom: rel.from || null, reference, products, stale: found.stale, unresolved: found.unresolved, problems, ok: problems.length === 0, liveKnown: Array.isArray(live), pluginRoot, narrowed: narrow ? roots.map((r) => path.resolve(r)) : null };
}

// The text of a snapshot: one block per product, then the verdict with the fix.
function lines(s, { fix } = {}) {
  const out = [];
  if (s.narrowed) out.push(`NARROWED to ${s.narrowed.join(', ')}: the rest of the host was not read`);
  out.push(`released: ${s.released ? `${s.released} (${s.releasedFrom})` : 'unknown'}   host reference: ${s.reference || 'unknown'}`);
  for (const p of s.products) {
    out.push('', `${p.name} (${p.root})`);
    if (p.problem) { out.push(`  ${p.problem}`); continue; }
    if (!p.folders.length) out.push('  no prepared role folder on this machine');
    const w = Math.max(...p.folders.map((x) => x.instance.length), 4);
    for (const x of p.folders) {
      const ses = x.session ? `session ${x.session.status || 'open'}, loaded ${x.session.loaded || 'unknown'}${x.session.old ? ', restarts when idle' : ''}` : 'no session';
      out.push(`  ${x.instance.padEnd(w)}  ${x.state.padEnd(10)}  installed ${x.installed || 'none'}  ${ses}`);
    }
  }
  if (s.stale && s.stale.length) out.push('', `stale records (the install record lists a folder that no longer exists; not a failure): ${s.stale.join(', ')}`);
  if (!s.liveKnown) out.push('', 'the open sessions could not be listed (claude agents --json): which version each session loaded is not known');
  out.push('');
  if (s.ok) out.push(`All role folders are on ${s.reference}.`);
  else {
    out.push(`NOT on one version (${s.problems.length} to fix):`);
    for (const p of s.problems) out.push(`  ${p}`);
    if (fix) out.push(`Fix, no terminal needed: ${fix}`);
  }
  return out;
}

// The products a command covers: the caller's own project and the products it serves; one named with
// --project (the caller's own, one it serves, or any when the caller is the host manager); or, with all, every
// product on the host (the discovery goal.js stop --all-products uses). -> { roots, left: [why] } | { refused }
function productRoots({ own, project, all, hostManager = false, deps = {} }) {
  const OST = require('./owner-stop.js');
  const here = (p) => path.resolve(p);
  if (project) {
    if (all) return { refused: '--project and --all-products together: name one product, or all of them' };
    if (here(project) === here(own)) return { roots: [here(own)], left: [] };
    if (hostManager) return { roots: [here(project)], left: [] };
    const s = OST.servedBy(project, own, deps);
    return s.ok ? { roots: [here(project)], left: [] } : { refused: `${project} is not a product ${own} serves: ${s.why}` };
  }
  if (!own) {
    // outside any project (the host job, a terminal): the host's own team list; the install record adds the rest
    const HM = require('./host-manager.js');
    const home = deps.home || require('os').homedir();
    if (deps.roots) return { roots: deps.roots.map(here), left: [] };
    const f = HM.readHostTeams(HM.hostFile(deps.env || process.env, home));
    return { roots: HM.teamRoots(f.teams, HM.unitRoots(HM.unitDir(home))), left: f.unreadable ? [`the host's team list could not be read (${f.unreadable})`] : [] };
  }
  const t = OST.targetsOf({ all: Boolean(all) }, own, { all: true }, deps);
  if (t.refused) return { refused: t.refused };
  return { roots: t.roots, left: t.left || [] };
}

// The version a running session loaded, as team-revive's stale check reads it: the installed one when the
// session's process began after the folder's install (lib/team-revive.js loadedInstalled), else the version it
// registered on the roster, else null (not known).
function loadedVersion(config, { loadedInstalled }) {
  return (folder, session, installed, root) => {
    if (installed && loadedInstalled(config, installed, folder.dir, session.pid)) return installed;
    let roster = {};
    try { roster = require('./roster.js').readRoster(root).instances || {}; } catch (err) { roster = {}; }
    const e = roster[folder.instance];
    return e && e.session_id && e.session_id === session.sessionId && typeof e.plugin_version === 'string' ? e.plugin_version : null;
  };
}

module.exports = { discover, preparedWith, loadedVersion, productRoots, PLUGIN, MARKETPLACE, KEY, installs, folderInstall, released, roleFolders, newestOf, startProblem, snapshot, lines, upgradeCommand, readJson };
