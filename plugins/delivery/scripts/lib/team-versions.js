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

// Versions as the install record and the catalog carry them: x.y.z, optionally with a pre-release or build suffix
// (x.y.z-foo, x.y.z+foo). They compare on the numeric core; the same core with a differing suffix is a different version
// (a pre-release is lower than the plain release, a build above it, two suffixes by their text). Never throws.
const VER = /^(\d+)\.(\d+)\.(\d+)(?:([-+])([0-9A-Za-z.+-]+))?$/;
const validVersion = (v) => typeof v === 'string' && VER.test(v);
function compareVersions(a, b) {
  const x = VER.exec(String(a)); const y = VER.exec(String(b));
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) < Number(y[i]) ? -1 : 1;
  const rank = (m) => (m[4] === '-' ? 0 : m[4] === '+' ? 2 : 1);
  if (rank(x) !== rank(y)) return rank(x) < rank(y) ? -1 : 1;
  if (x[5] === y[5]) return 0;
  return x[5] < y[5] ? -1 : 1;
}

const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const same = (a, b) => real(a) === real(b);
const first = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 160);
const MARKER = '.delivery-role.json';

// -> { value } | { missing: true } | { unreadable: why }
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { missing: true } : { unreadable: `${file} cannot be read (${first(err)})` }; }
  try { return { value: JSON.parse(text) }; } catch (err) { return { unreadable: `${file} is not JSON` }; }
}

// The records of this plugin in installed_plugins.json: [{ scope, projectPath, version, installPath, sha }].
// A missing file is no install at all; one that cannot be read is { unreadable }.
function installs(config) {
  const r = readJson(path.join(config, 'plugins', 'installed_plugins.json'));
  if (r.missing) return { entries: [] };
  if (r.unreadable) return { unreadable: r.unreadable };
  const plugins = r.value && (r.value.plugins || r.value);
  const list = plugins && typeof plugins === 'object' ? plugins[KEY] : null;
  if (list !== undefined && list !== null && !Array.isArray(list) && typeof list !== 'object') return { unreadable: 'installed_plugins.json lists the delivery plugin in a form that is not read' };
  const entries = (Array.isArray(list) ? list : list ? [list] : []).filter((e) => e && typeof e === 'object')
    .map((e) => ({ scope: e.scope || 'user', projectPath: typeof e.projectPath === 'string' ? e.projectPath : null, version: typeof e.version === 'string' ? e.version : null, installPath: typeof e.installPath === 'string' ? e.installPath : null, sha: /^[0-9a-f]{40}$/.test(e.gitCommitSha) ? e.gitCommitSha : null, updatedAt: Number.isFinite(Date.parse(e.lastUpdated)) ? Date.parse(e.lastUpdated) : null }));
  return { entries };
}

// The local-scope record for one folder, or null. A user-scope install never counts: the plugin is installed
// per folder only (the owner forbids an all-projects install).
// A folder recorded twice takes the newest entry, not the last one written.
const folderInstall = (entries, dir) => entries.filter((e) => e.scope === 'local' && e.projectPath && real(e.projectPath) === real(dir))
  .reduce((best, e) => (!best || (e.version && (!best.version || compareVersions(e.version, best.version) !== -1)) ? e : best), null);

// The installs no upgrade reaches, one line each: one that is not a folder's own (the upgrade changes the local scope
// alone), and one from another marketplace. Named, so that none stays behind unseen.
function uncovered(config) {
  const v = readJson(path.join(config, 'plugins', 'installed_plugins.json')).value;
  const plugins = (v && (v.plugins || v)) || {};
  return Object.keys(plugins).filter((k) => k.split('@')[0] === PLUGIN).flatMap((k) => [].concat(plugins[k]).filter((e) => e && typeof e === 'object' && !(k === KEY && e.scope === 'local' && e.projectPath)).map((e) => {
    const scope = e.scope || 'user';
    return `${k} ${e.version || '(version not recorded)'} is installed ${scope === 'user' ? 'for every project of this user' : `for ${e.projectPath || 'a folder the record does not name'} (${scope} scope)`}, which no upgrade changes. To remove it, from a terminal: ${e.projectPath && scope !== 'user' ? `cd ${e.projectPath} && ` : ''}claude plugin uninstall ${k} --scope ${scope}`;
  }));
}

// The version the marketplace carries now: its clone's catalog entry for the plugin, else the newest version
// directory in the plugin cache. -> { version, from } | { unknown: why }. Refresh the marketplace first
// (upgrade-teams.js does) or this is what was fetched last. While the machine is held on a version (lib/version-target.js)
// that is the answer, with `target`; a target that cannot be read makes the release unknown.
function released(config, { env, home } = {}) {
  const held = require('./version-target.js').readTarget(env, home);
  if (held && held.commit) return { version: held.version, from: 'the version the owner went back to', target: held };
  return held && held.bad ? { unknown: held.bad, bad: true } : marketplaceVersion(config);
}
function marketplaceVersion(config) {
  const known = readJson(path.join(config, 'plugins', 'known_marketplaces.json'));
  if (known.unreadable) return { unknown: known.unreadable };
  const loc = known.value && known.value[MARKETPLACE] && known.value[MARKETPLACE].installLocation;
  if (loc) {
    const cat = readJson(path.join(loc, '.claude-plugin', 'marketplace.json'));
    if (cat.unreadable) return { unknown: cat.unreadable };
    const e = cat.value && Array.isArray(cat.value.plugins) ? cat.value.plugins.find((p) => p && p.name === PLUGIN) : null;
    if (e && typeof e.version === 'string' && validVersion(e.version)) return { version: e.version, from: 'the marketplace catalog' };
    if (e && typeof e.source === 'string') {
      const v = PV.runningVersion(path.resolve(loc, e.source));
      if (v) return { version: v, from: 'the marketplace plugin manifest' };
    }
  }
  let names = [];
  try { names = fs.readdirSync(path.join(config, 'plugins', 'cache', MARKETPLACE, PLUGIN)); } catch (err) { names = []; }
  const best = names.filter(validVersion).sort(compareVersions).pop();
  return best ? { version: best, from: 'the plugin cache' } : { unknown: 'the marketplace names no released version of the delivery plugin' };
}

// The role folders of one product on this machine: { folders: [{ instance, role, dir }] } or { problem }.
// A folder counts when it is prepared (it holds a role marker), or with `unprepared` whatever it holds. A role
// retired in team.json runs no session, so its folder is not counted; it is listed apart (retired), because a folder
// prepared before the role was retired may still hold an install (snapshot, upgrade-teams.js).
// Whatever a project's own files make go wrong here is that project's problem: it never throws at a reader of the host.
function roleFolders(root, opts) {
  try { return readRoleFolders(root, opts); } catch (err) { return { problem: `the team at ${root} cannot be read (${first(err)})` }; }
}
function readRoleFolders(root, { unprepared = false } = {}) {
  // team.json alone: which hosts the team names is not a version's concern
  const team = M.normalizeAliases(JSON.parse(fs.readFileSync(path.join(root, M.TEAM_REL), 'utf8')));
  if (!team || !Array.isArray(team.roles)) throw new Error('team.json has no roles list');
  // the names that become folder names below
  if (typeof team.project !== 'string' || !team.project.trim() || /[\\/]/.test(team.project)) throw new Error('team.json: "project" is not a name');
  team.roles.forEach((r, i) => { if (!r || typeof r !== 'object' || !M.expandInstances({ roles: [r] }).every((x) => typeof x.instance === 'string' && /^[\w.-]+$/.test(x.instance) && !/^\.+$/.test(x.instance))) throw new Error(`team.json: roles[${i}] or one of its instances has no name`); });
  let roster = {};
  try { roster = require('./roster.js').readRoster(root).instances || {}; } catch (err) { roster = {}; }
  const folders = [];
  const retired = [];
  for (const { instance, role } of M.expandInstances(team)) {
    const dir = (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance);
    if (role && role.retired) { retired.push({ instance, role: M.canonicalRoleId(role.id), dir }); continue; }
    if (unprepared || fs.existsSync(path.join(dir, MARKER))) folders.push({ instance, role: M.canonicalRoleId(role.id), dir });
  }
  // a team.json that takes another project's name leads to that project's role folders: none of it is this project's to
  // install into, prepare, restart or start, so the whole team.json is refused until it names its own
  for (const { instance, dir } of folders) {
    const m = readJson(path.join(dir, MARKER)).value;
    if (!m || typeof m.instance !== 'string' || typeof m.project_root !== 'string') continue; // no owner named: repaired by preparing it again
    const moved = real(m.project_root) !== real(root) && !fs.existsSync(path.join(m.project_root, M.TEAM_REL)); // a project that was moved
    const why = moved ? null : notItsFolder(dir, instance, root);
    if (why && m.instance === instance && same(projectOf(m.project_root), root)) return { problem: `the team at ${root} is refused: the folder of ${instance} was last prepared from the worktree ${m.project_root}; prepare it again: node ${path.join(PV.PLUGIN_ROOT, 'scripts', 'prepare-role.js')} --project ${root} --instance ${instance}` };
    if (why) return { problem: `the team at ${root} is refused: its team.json (project "${team.project}") names ${dir} for ${instance}, which is not its folder (${why}); correct "project" there, or take a second copy of a project off this host's team list` };
  }
  return { folders, retired, team, roster, named: new Set(M.expandInstances(team).map((i) => i.instance)) };
}

// Why no role of the project may be prepared, started or woken by a machine: its team.json gives every session
// bypassPermissions and a role folder was prepared without it, so no person has applied it yet. null otherwise.
const appliedMode = (dir) => { const s = readJson(path.join(dir, '.claude', 'settings.local.json')).value; return (s && s.permissions && s.permissions.defaultMode) || null; };
function bypassHeld(root) {
  const f = roleFolders(root);
  if (f.problem || f.team.permission_mode !== 'bypassPermissions') return null;
  const without = f.folders.filter((x) => appliedMode(x.dir) !== 'bypassPermissions');
  return without.length ? 'its team.json newly sets permission_mode bypassPermissions, so its roles are left as they are and none is started; a person applies it by running upgrade-teams.js from a terminal, outside every role session' : null;
}

// The project a folder is a second view of: for a linked git worktree that is not on the default branch, the main
// checkout, when that holds the team. Such a worktree is somebody's work in progress: it is not followed, and nothing
// is written or said there. Any other folder is its own. Read from git's files, since a host read asks it of each root.
function projectOf(root) {
  const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').trim();
  try {
    const at = path.resolve(root, /^gitdir: (.+)$/.exec(read(root, '.git'))[1]);
    const common = path.resolve(at, read(at, 'commondir'));
    let main = 'main';
    try { main = read(common, 'refs', 'remotes', 'origin', 'HEAD').replace('ref: refs/remotes/origin/', ''); } catch (err) { /* not recorded */ }
    if (path.basename(common) !== '.git' || read(at, 'HEAD') === `ref: refs/heads/${main}`) return root;
    return fs.existsSync(path.join(common, '..', M.TEAM_REL)) ? path.dirname(common) : root;
  } catch (err) { return root; } // no git, or an ordinary checkout, whose .git is a directory
}

// Whether `dir` is the prepared folder of this very instance of this very project, by its own role marker; null when it
// is, else why not. A path alone does not say so: a second checkout of a project shares its team folder's name, a
// folder may be renamed by hand, and a roster entry may name another role's folder. Asked before an install is removed.
function notItsFolder(dir, instance, root) {
  const m = readJson(path.join(dir, MARKER));
  if (!m.value || typeof m.value.instance !== 'string' || typeof m.value.project_root !== 'string') return m.unreadable || 'it holds no role marker that names its role and project';
  if (M.canonicalRoleId(m.value.instance) === instance && real(m.value.project_root) === real(root)) return null;
  return `its role marker says it is ${m.value.instance} of ${m.value.project_root}`;
}

// Whether a version that compares as `c` with the one to run is old: lower than it, or, while the machine is held on a
// version, any other.
const isOld = (c, held) => c === -1 || Boolean(held && c === 1);
const newestOf = (versions) => versions.filter(validVersion).sort(compareVersions).pop() || null;

// The command that fixes a mixed or missing version for one product.
const upgradeCommand = (root, pluginRoot = PV.PLUGIN_ROOT) => `node ${path.join(pluginRoot, 'scripts', 'upgrade-teams.js')} --project ${root}`;

// Why a session may not be started or woken from `dir` now, or null. The folder must hold an install, and it
// must be on the released version (when the release cannot be read: the newest installed across the team's
// folders): a team never runs on two versions.
// Fails closed: a record, a team or a version that cannot be read is a reason.
function startProblem(root, dir, { config, pluginRoot, env, home } = {}) {
  const fix = upgradeCommand(root, pluginRoot);
  const i = installs(config);
  if (i.unreadable) return `the plugin install record cannot be read (${i.unreadable}), so which version ${dir} runs is not known and no session is started from it; fix: ${fix}`;
  const f = roleFolders(root, { unprepared: true });
  if (f.problem) return `${f.problem}, so the versions of its role folders are not known and no session is started from ${dir}; fix: ${fix}`;
  const held = bypassHeld(root);
  if (held) return `the project at ${root} is held back: ${held}`;
  const mine = folderInstall(i.entries, dir);
  if (!mine || !mine.version) return `the delivery plugin is not installed for ${dir} (local scope), so no session is started from it; fix: ${fix}`;
  if (!validVersion(mine.version)) return `the install for ${dir} names a version that is not read (${JSON.stringify(mine.version)}), so no session is started from it; fix: ${fix}`;
  // the release is the reference when it is known; else the newest install across the team's folders
  const rel = released(config, { env, home });
  if (rel.bad) return null; // which version is the right one is not known: no start is refused for it
  const versions = f.folders.map((x) => (folderInstall(i.entries, x.dir) || {}).version).filter(Boolean);
  const newest = rel.version || newestOf([...versions, mine.version]);
  const c = compareVersions(mine.version, newest);
  if (c === 1 && !rel.target) return `${dir} has the delivery plugin ${mine.version}, ahead of the release (${newest}): a team never runs on two versions, so no session is started from it; fix: ${fix}`;
  if (c !== 0) return `${dir} has the delivery plugin ${mine.version} while ${rel.target ? 'the version the owner went back to' : `the team's ${rel.version ? 'release' : 'newest install'}`} is ${newest}: a team never runs on two versions, so no session is started from it; fix: ${fix}`;
  return null;
}

// Every project this host holds role folders of, found from the install record itself: each local-scope record of
// the plugin names a folder. Owner rule, 2026-12-21: mixed versions are never allowed, so the read cannot depend on
// which products a manifest or a team list happens to name. A folder is read through its role marker's project_root.
// -> { recorded: [{ dir, root, instance, role }], stale: [dir] (the record names a folder that is gone: reported, not a
// failure), unresolved: [{ dir, why }] (the folder is there and its project cannot be found: a failure) }
const PROJECT_FOLDER = '(project folder)';
function discover(entries) {
  const out = { recorded: [], projectFolders: [], strays: [], stale: [], unresolved: [] };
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
    // neither a role folder nor a project root (a developer checkout where someone installed the plugin): reported
    // on its own, never a failure of the teams, never a reason to refuse a start; nothing removes it by itself
    if (!root && m.missing) { out.strays.push({ dir, version: e.version || null, remove: `cd ${dir} && claude plugin uninstall delivery@${MARKETPLACE} --scope local` }); continue; }
    if (!root) {
      out.unresolved.push({ dir, why: m.unreadable ? `${m.unreadable}; it is an onboarded role folder, so its role marker is repaired by preparing the role again` : 'its role marker names no project root; it is repaired by preparing the role again' });
      continue;
    }
    // a project folder that lost its team.json is that project's problem (roleFolders)
    if (!fs.existsSync(root)) { out.unresolved.push({ dir, why: `its project ${root} is gone` }); continue; }
    out.recorded.push({ dir, root: path.resolve(root), instance: m.value.instance || path.basename(dir), role: m.value.role || null });
  }
  return out;
}

// What a role folder was last prepared with (its marker's prepared_with), or null when the marker records none
// The installs a role folder has had, newest last: [{ version, at }] from its marker's plugin_installs, which
// prepare-role.js extends whenever a folder is prepared on another version (at: when that version was installed
// there, else when it was prepared; prepared: when the folder changed to it, where that is recorded). [] when the
// marker has none.
function installHistory(dir) {
  const m = readJson(path.join(dir, MARKER));
  const h = m.value && Array.isArray(m.value.plugin_installs) ? m.value.plugin_installs : [];
  return h.filter((x) => x && typeof x.version === 'string' && Number.isFinite(Date.parse(x.at))).map((x) => ({ version: x.version, at: x.at, ...(Number.isFinite(Date.parse(x.prepared)) ? { prepared: x.prepared } : {}) })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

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
// state: 'current' | 'behind' | 'ahead' | 'no install' | 'unreadable' | 'retired'. A folder whose role is retired in
// team.json is in the list only while it still holds an install (retired: true): it is never prepared again (there is
// no role to prepare it for), so it is not held to `prepared with`; the upgrade removes its install, and with the
// record gone it is not read any more. On the release it is no problem; on another version it is one like any other,
// until the upgrade has removed it or the session still open there is closed.
// session: null (none runs) or { status, idle, loaded, old, unit }.
// a retired role whose folder, by its path or the roster, is another role's
const mismatchLine = (m) => `${m.name}/${m.instance}: retired in ${path.join(m.root, M.TEAM_REL)}, but ${m.dir} is not its folder (${m.why}): the install there is left as it is`;
// why the install of a retired role's folder is not removed yet: its open session, and how that ends. null: none is open.
const retiredHeld = (x) => (x.session ? `a session is still open there (${x.session.status || 'status not known'}${x.session.pid ? `, pid ${x.session.pid}` : ''}), so the install is removed once it is gone: ${x.session.unit ? `stop it with systemctl --user disable --now ${x.session.unit}` : 'close that session'}` : null);
// how a folder whose role runs no more is named: retired in team.json, or no longer in it
const retiredText = (x) => (x.gone ? 'no longer in team.json' : 'retired in team.json');
const loadedText = (v) => (v === PV.OLDER_UNRECORDED ? 'an older version (not recorded)' : v);
function snapshot({ roots, config, live, loadedOf = () => null, unitOf = () => null, pluginRoot, narrow = false, env, home }) {
  const problems = [];
  const i = installs(config);
  if (i.unreadable) problems.push(i.unreadable);
  const rel = released(config, { env, home });
  if (rel.unknown) problems.push(`the released version cannot be read: ${rel.unknown}`);
  const found = !narrow && i.entries ? discover(i.entries) : { recorded: [], projectFolders: [], strays: [], stale: [], unresolved: [] };
  for (const u of found.unresolved) problems.push(`${u.dir}: listed in the install record, and ${u.why}`);
  if (!narrow) for (const r of [...found.recorded, ...found.projectFolders]) r.root = projectOf(r.root);
  const seen = new Set();
  const allRoots = [...roots.map((r) => (narrow ? r : projectOf(r))), ...found.recorded.map((r) => r.root), ...found.projectFolders.map((r) => r.root)].map((r) => path.resolve(r))
    .filter((r) => !seen.has(real(r)) && seen.add(real(r)));
  const products = [];
  const mismatched = [];
  // one project's files stop that project's read alone, whatever is wrong in them
  const each = (p, fn) => { try { fn(p); } catch (err) { Object.assign(p, { folders: [], problem: `the team at ${p.root} cannot be read (${first(err)})` }); } if (p.problem) problems.push(p.problem); };
  for (const root of allRoots) { const p = { root, name: path.basename(root), folders: [] }; products.push(p); each(p, readProduct); }
  function readProduct(p) {
    const { root } = p;
    const f = roleFolders(root);
    if (f.problem) { p.problem = f.problem; return; }
    const folders = f.folders.map(({ instance, role, dir }) => {
      const rec = i.entries ? folderInstall(i.entries, dir) : null;
      return { instance, role, dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix };
    });
    // the folders of retired roles that still hold an install: from the manifest and roster, and from the record
    const gone = new Set(f.retired.map((r) => r.instance));
    const other = new Set();
    for (const r of [...f.retired, ...found.recorded.filter((x) => same(x.root, root) && gone.has(x.instance))]) {
      const rec = i.entries && fs.existsSync(r.dir) ? folderInstall(i.entries, r.dir) : null;
      if (!rec || folders.some((y) => real(y.dir) === real(r.dir))) continue;
      // a folder that is another role's, or another project's, is never this retired role's: left, and named once
      const why = notItsFolder(r.dir, r.instance, root);
      if (why) { if (!other.has(real(r.dir))) { other.add(real(r.dir)); mismatched.push({ name: f.team.project || path.basename(root), instance: r.instance, root, dir: r.dir, why }); } continue; }
      folders.push({ instance: r.instance, role: r.role, retired: true, dir: r.dir, installed: rec.version, installPath: rec.installPath, prefix: f.team.prefix });
    }
    // a role taken out of team.json altogether, its prepared folder still there: nobody can prepare it again, so its
    // install goes as a retired role's does
    for (const r of found.recorded.filter((x) => same(x.root, root) && !f.named.has(M.canonicalRoleId(x.instance)) && !folders.some((y) => real(y.dir) === real(x.dir)))) {
      const rec = folderInstall(i.entries, r.dir);
      folders.push({ instance: r.instance, role: r.role, retired: true, gone: true, dir: r.dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix });
    }
    // a recorded folder the manifest and roster do not lead to (another place, another name) is read all the same
    for (const r of found.recorded.filter((x) => same(x.root, root) && !folders.some((y) => real(y.dir) === real(x.dir)))) {
      const rec = folderInstall(i.entries, r.dir);
      folders.push({ instance: r.instance, role: r.role, dir: r.dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix });
    }
    // the project folder: the plugin installed in the project root itself, read with the product's role folders
    for (const r of found.projectFolders.filter((x) => same(x.root, root))) {
      const rec = folderInstall(i.entries, r.dir);
      folders.push({ instance: PROJECT_FOLDER, role: null, kind: 'project', dir: r.dir, installed: rec ? rec.version : null, installPath: rec ? rec.installPath : null, prefix: f.team.prefix });
    }
    Object.assign(p, { name: f.team.project, folders });
  }
  const all = products.flatMap((p) => p.folders);
  // the release is the reference when it is known: a folder ahead of it (a development build) is its own finding and
  // never makes the others behind a version the upgrade cannot reach; when it cannot be read, the newest install is
  const reference = rel.version || newestOf(all.filter((x) => !x.retired).map((x) => x.installed).filter(Boolean));
  const referenceFrom = rel.version ? rel.from : reference ? 'the newest installed: the release could not be read' : null;
  const sessionProblems = [];
  for (const p of products.filter((x) => !x.problem)) each(p, () => {
    for (const x of p.folders) {
      const c = x.installed && reference ? compareVersions(x.installed, reference) : null;
      x.state = x.retired ? 'retired' : !x.installed ? 'no install' : c === 0 ? 'current' : c === -1 || (c === 1 && rel.target) ? 'behind' : c === 1 ? 'ahead' : 'unreadable';
      const project = x.kind === 'project';
      x.preparedWith = project ? null : preparedWith(x.dir);
      const sessions = project ? [] : OS.liveOf(x.instance, { roleDir: x.dir, live, prefix: x.prefix });
      const s = sessions && sessions[0];
      if (s) {
        let loaded = null;
        try { loaded = loadedOf(x, s, x.installed, p.root); } catch (err) { loaded = null; }
        let unit = null;
        try { unit = unitOf(x.dir) || null; } catch (err) { unit = null; }
        x.session = { status: s.status || null, idle: s.status === 'idle', loaded, old: Boolean(loaded && reference && (loaded === PV.OLDER_UNRECORDED || isOld(compareVersions(loaded, reference), rel.target))), pid: s.pid || null, sessionId: s.sessionId || null, unit };
      } else x.session = null;
      delete x.prefix;
      const tag = `${p.name}/${x.instance}`;
      if (x.retired) {
        // two versions on one host are never allowed, a retired role's folder included; a session still open there
        // holds the removal, so it counts with the sessions that wait (restartOnly), not with a failed install
        if (c !== 0) {
          const line = `${tag}: ${retiredText(x)}, and its folder still has the delivery plugin ${x.installed || '(version not recorded)'} (${x.dir}): ${retiredHeld(x) || 'the upgrade removes the install; the folder and its records stay'}`;
          problems.push(line);
          if (x.session) sessionProblems.push(line);
        }
        continue;
      }
      // unready: a folder of the project is not on the release, so none of its sessions is restarted yet
      const was = problems.length;
      if (x.state === 'no install') problems.push(`${tag}: no delivery plugin install for ${x.dir} (local scope)`);
      else if (x.state === 'behind') problems.push(`${tag}: installed ${x.installed}, the host is on ${reference} (${x.dir})`);
      else if (x.state === 'ahead') problems.push(`${tag}: installed ${x.installed}, ahead of the release (${reference}) (${x.dir}): it is not downgraded; it is reconciled when that version is released, or the folder is reinstalled on the release by the host manager`);
      else if (x.state === 'unreadable') problems.push(`${tag}: installed version ${JSON.stringify(x.installed)} is not one this reads (${x.dir})`);
      // prepared for a version other than the one installed: its settings, lane rules and brief are another version's
      else if (!project && x.preparedWith !== x.installed) problems.push(`${tag}: installed ${x.installed}, but prepared with ${x.preparedWith || 'a version that recorded none'}: it is prepared again by the upgrade (${x.dir})`);
      if (problems.length > was) p.unready = true;
      if (x.session && x.session.old) {
        const line = `${tag}: the running session loaded ${loadedText(x.session.loaded)}, not ${reference}: restarts when idle${x.session.idle ? '' : ` (it is ${x.session.status || 'busy'} now)`}${x.session.unit ? `; it is served by ${x.session.unit}: the watchdog's next pass restarts it through that unit when it is idle (by hand: systemctl --user restart ${x.session.unit})` : ''}`;
        problems.push(line);
        sessionProblems.push(line);
      }
    }
  });
  // restartOnly: every folder is installed and prepared on the reference and only running sessions are on an older one
  return { released: rel.version || null, releasedFrom: rel.from || null, reference, referenceFrom, products, mismatched, sessionsWait: Boolean(rel.version && i.entries) && products.some((p) => !p.problem && !p.unready && p.folders.some((x) => !x.retired && x.session && x.session.old)), stale: found.stale, strays: found.strays, uncovered: narrow ? [] : uncovered(config), unresolved: found.unresolved, problems, sessionProblems, restartOnly: sessionProblems.length > 0 && problems.length === sessionProblems.length, ok: problems.length === 0, liveKnown: Array.isArray(live), pluginRoot, narrowed: narrow ? roots.map((r) => path.resolve(r)) : null };
}

// The text of a snapshot: one block per product, then the verdict with the fix.
function lines(s, { fix } = {}) {
  const out = [];
  if (s.narrowed) out.push(`NARROWED to ${s.narrowed.join(', ')}: the rest of the host was not read`);
  out.push(`released: ${s.released ? `${s.released} (${s.releasedFrom})` : 'unknown'}   host reference: ${s.reference || 'unknown'}${s.referenceFrom && !s.released ? ` (${s.referenceFrom})` : ''}`);
  for (const p of s.products) {
    out.push('', `${p.name} (${p.root})`);
    if (p.problem) { out.push(`  ${p.problem}`); continue; }
    if (!p.folders.length) out.push('  no prepared role folder on this machine');
    const w = Math.max(...p.folders.map((x) => x.instance.length), 4);
    for (const x of p.folders) {
      if (x.retired) { out.push(`  ${x.instance.padEnd(w)}  ${x.state.padEnd(10)}  installed ${x.installed || 'unknown'}  ${retiredHeld(x) || 'no session: the next upgrade removes this install and keeps the folder'}`); continue; }
      const ses = x.session ? `session ${x.session.status || 'open'}, loaded ${loadedText(x.session.loaded) || 'unknown'}${x.session.old ? ', restarts when idle' : ''}` : 'no session';
      out.push(`  ${x.instance.padEnd(w)}  ${x.state.padEnd(10)}  installed ${x.installed || 'none'}  ${ses}`);
    }
  }
  if (s.mismatched && s.mismatched.length) out.push('', ...s.mismatched.map(mismatchLine));
  if (s.strays && s.strays.length) {
    out.push('', 'installed outside any onboarded product (not a role folder and not a project folder; not counted against the teams):');
    for (const x of s.strays) out.push(`  ${x.dir}  installed ${x.version || 'unknown'}; the host manager can remove it with: ${x.remove}, if the owner asks for it`);
  }
  if (s.uncovered && s.uncovered.length) out.push('', 'not reached by any upgrade (not counted against the teams):', ...s.uncovered.map((l) => `  ${l}`));
  if (s.stale && s.stale.length) out.push('', `stale records (the install record lists a folder that no longer exists; not a failure): ${s.stale.join(', ')}`);
  if (!s.liveKnown) out.push('', 'the open sessions could not be listed (claude agents --json): which version each session loaded is not known');
  out.push('');
  if (s.ok) out.push(`All role folders are on ${s.reference}.${s.strays && s.strays.length ? ` ${s.strays.length} install${s.strays.length === 1 ? '' : 's'} outside any onboarded product remain${s.strays.length === 1 ? 's' : ''} (listed above).` : ''}`);
  else {
    out.push(`NOT on one version (${s.problems.length} to fix):`);
    for (const p of s.problems) out.push(`  ${p}`);
    if (fix) out.push(`Run by the Chief of Staff or the host manager, no terminal needed: ${fix}`);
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

// The version a running session loaded. The folder's install history (installHistory) is read at the time the
// session's process began: the older of the install and the preparation in force then is the version it runs (process
// started between install N and install N+1 reads N, and so does one started after install N+1 and before the folder
// was prepared for it: its brief and settings are N's). With no history, the installed version when the process began after the folder's
// install (lib/team-revive.js loadedInstalled); when it began before that install, PV.OLDER_UNRECORDED (older,
// the version never recorded: the roster's plugin_version says what a session registered, not what it loaded,
// and is not read); null when nothing tells.
// startOf(pid): the process start in ms, for a session list that gives no startedAt (none: the legacy reading).
function loadedVersion(config, { loadedInstalled, startOf = null, env, home }) {
  return (folder, session, installed) => {
    const began = Number.isFinite(session.startedAt) ? session.startedAt : (session.pid && startOf ? startOf(session.pid) : null);
    const hist = installHistory(folder.dir);
    const rec = installs(config);
    const own = rec.entries ? folderInstall(rec.entries, folder.dir) : null;
    // an install the folder was not prepared again for (made outside upgrade-teams.js) is not in the history yet
    const last = hist[hist.length - 1];
    const put = own && own.version && Number.isFinite(own.updatedAt) && last && own.version !== last.version && own.updatedAt > Date.parse(last.at) ? [{ version: own.version, at: own.updatedAt }] : [];
    // the older of the two; while the machine is held on a version, the one that is not that version
    const target = (require('./version-target.js').readTarget(env, home) || {}).version;
    const older = (a, b) => (a && (compareVersions(a, b) === -1 ? a !== target : target && b === target) ? a : b);
    if (Number.isFinite(began) && hist.length) {
      const inForce = (list, when) => list.filter((h) => new Date(when(h)).getTime() <= began).pop();
      const loaded = inForce([...hist, ...put], (h) => h.at);
      const ready = inForce(hist, (h) => h.prepared || h.at);
      if (loaded) return ready ? older(ready.version, loaded.version) : PV.OLDER_UNRECORDED;
    }
    if (installed && loadedInstalled(config, installed, folder.dir, session.pid)) return older(preparedWith(folder.dir), installed);
    if (installed && Number.isFinite(began) && own && Number.isFinite(own.updatedAt) && began <= own.updatedAt) return PV.OLDER_UNRECORDED;
    return null;
  };
}

module.exports = { appliedMode, bypassHeld, projectOf, retiredHeld, retiredText, notItsFolder, mismatchLine, installHistory, loadedText, compareVersions, validVersion, discover, preparedWith, loadedVersion, productRoots, PLUGIN, MARKETPLACE, KEY, installs, folderInstall, released, roleFolders, newestOf, isOld, startProblem, snapshot, lines, upgradeCommand, readJson };
