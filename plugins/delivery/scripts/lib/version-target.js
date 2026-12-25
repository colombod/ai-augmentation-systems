// scripts/lib/version-target.js — the one version every folder of this machine is held on after the owner said "go back",
// and the last versions that worked. With no target file everything is as without this module.
//   - the target (target.json, beside the upgrade's state) names a commit and a version, and counts only while an opening
//     of break glass on the chained record names the same two and is not closed: a file that anything else wrote is
//     ignored and said. One that cannot be read or matched stops every install, up and down, and refuses no start;
//   - no command writes it: setTarget and endTarget are for break glass, in the job, with the host's upgrade lock held;
//   - the versions that worked (good.json) are written by the job, each with a copy of its commit outside the plugin cache.
// host: { env, home } of the machine that is read and written, in every function here; the process's own when not given.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { canonicalize, canonical, hashEntry } = require('./chain.js');

// The machine cannot go back below this version, because an older one does not know the target, or has no way for the
// owner to end it. null: no version can be gone back to yet, and no target is taken up. A release that writes a file of
// the plugin in a form the versions before it cannot read raises this to its own number.
const FLOOR = '0.65.82';
const NO_FLOOR = 'no version of the plugin can be gone back to yet';

// -> null (no target) | { commit, version, reason, opening, since } | { ignored: why } | { bad: why }
// The one reader. Its source is copied into the launcher, the job's file and the role gate's stub (SOURCE below).
function readTarget(env = process.env, home = os.homedir()) {
  const base = path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'delivery');
  const file = path.join(base, 'host-manager', 'target.json');
  const bad = (why) => ({ bad: 'nothing is installed, because the file that says which version this machine is held on ' + why + ' (' + file + ')' });
  const ignored = (why) => ({ ignored: 'the file that says which version this machine is held on is ignored: ' + why + ' (' + file + ')' });
  let t;
  try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return err.code === 'ENOENT' ? null : bad('cannot be read'); }
  const num = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').reduce((n, x) => n * 1e5 + Number(x), 0) : null);
  if (!t || !/^[0-9a-f]{40}$/.test(t.commit) || num(t.version) === null || typeof t.opening !== 'string') return bad('is not whole');
  let text = '';
  try { text = fs.readFileSync(path.join(base, 'break-glass', 'ledger.ndjson'), 'utf8'); } catch (err) { if (err.code !== 'ENOENT') return bad('cannot be matched: the record of break glass cannot be read'); }
  let prev = '0';
  let row = null;
  let whole = true;
  for (const l of text.split('\n').filter((x) => x.trim())) {
    let r = null;
    try { r = JSON.parse(l); } catch (err) { r = null; }
    if (!r || r.prev !== prev || hashEntry(prev, r) !== r.hash) { whole = false; break; }
    prev = r.hash;
    if (r.id === t.opening && r.type === 'open' && r.action === 'go-back' && r.words_key) row = r;
    if (r.id === t.opening && r.type === 'close') return ignored('the owner ended it');
  }
  if (!row && !whole) return bad('cannot be matched: the record of break glass is damaged');
  if (!row || !row.target || row.target.commit !== t.commit || row.target.version !== t.version) return ignored('no opening of break glass on record names it');
  if (!FLOOR) return ignored(NO_FLOOR);
  if (num(t.version) < num(FLOOR)) return ignored('it names a version below ' + FLOOR + ', which cannot be gone back to');
  return { commit: t.commit, version: t.version, reason: String(t.reason || ''), opening: t.opening, since: t.since || row.at };
}
const SOURCE = [`const crypto = require('crypto');\nconst FLOOR = ${JSON.stringify(FLOOR)};\nconst NO_FLOOR = ${JSON.stringify(NO_FLOOR)};`, canonicalize, canonical, hashEntry, readTarget].map(String).join('\n');
// the version a session should run: the target's, else that of the plugin that runs this
const wanted = (env, home) => (readTarget(env, home) || {}).version || require('./plugin-version.js').runningVersion();

const RR = () => require('./release-record.js');
const stateDir = (host = {}) => require('./host-manager.js').stateDir(host.env, host.home);
const first = (err) => String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 200);
const load = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (err) { return {}; } };
const goodFile = (host) => path.join(stateDir(host), 'good.json');
const keptIn = (host) => path.join(stateDir(host), 'good.git');
// the jobs of two projects write these files at the same time
const locked = (host, fn) => require('./lock.js').withLock(`${goodFile(host)}.lock`, fn, { waitMs: 60e3, staleMs: 600e3, strict: true });
const save = (file, v) => { const tmp = `${file}.${process.pid}-${crypto.randomBytes(4).toString('hex')}`; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(v)); fs.renameSync(tmp, file); };

// the marketplace's copy: only a git copy Claude Code keeps itself, never a person's checkout named as a marketplace
function copyOf(config) {
  const m = RR().marketplace(config);
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  if (!m || !real(m.clone).startsWith(real(path.join(config, 'plugins', 'marketplaces')) + path.sep)) throw Object.assign(new Error('this machine has no copy of the plugin\'s marketplace that updates come from (none is on record, or it is a folder of somebody\'s own)'), { market: true });
  return m;
}
const store = (host) => { const to = keptIn(host); if (!fs.existsSync(path.join(to, 'HEAD'))) { fs.mkdirSync(to, { recursive: true }); RR().git(to, ['init', '--quiet', '--bare']); } return to; };
const originOf = (m) => RR().git(m.clone, ['config', '--get', 'remote.origin.url']).trim();
// Keeps a commit in the store of kept versions, one bare repository of its own: from the marketplace's copy when that has
// it, else from where the copy came from. The copy is only read: a commit fetched into it would hide the ones before it
// from the look at what changed on main (lib/release-record.js holds).
function keep(m, commit, host) {
  const to = store(host);
  const ref = `refs/good/${commit}`;
  try { RR().git(to, ['cat-file', '-e', `${ref}^{tree}`]); return; } catch (err) { /* not kept yet */ }
  let why = null;
  for (const from of [() => m.clone, () => originOf(m)]) {
    try { RR().git(to, ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', from(), `+${commit}:${ref}`], 120e3); return; } catch (err) { why = first(err); }
  }
  throw new Error(`commit ${commit.slice(0, 12)} could not be fetched (${why})`);
}
// The files of an installed copy that are not as the commit has them; with fix they are put back, and what still differs
// is returned. Claude Code reuses a cached copy of a version without looking at it. Its own two marks are left out.
function unlike(m, commit, dir, host, fix = false) {
  const index = path.join(os.tmpdir(), `delivery-index-${process.pid}`);
  const g = (...a) => RR().git(dir, [`--git-dir=${keptIn(host)}`, `--work-tree=${dir}`, '-c', 'core.fileMode=false', '-c', 'core.autocrlf=false', ...a], 60e3, { GIT_INDEX_FILE: index });
  const look = () => [g('diff', '--name-only'), g('clean', '-ndx', '-e', '/.in_use', '-e', '/.orphaned_at')].join('\n').split('\n').filter(Boolean);
  try {
    g('read-tree', `${commit}:${m.src}`);
    const off = look();
    if (!off.length || !fix) return off;
    g('checkout-index', '-a', '-f');
    g('clean', '-fdxq', '-e', '/.in_use', '-e', '/.orphaned_at');
    return look();
  } finally { fs.rmSync(index, { force: true }); }
}

// Why the target cannot be gone to, or null: its commit is kept here, holds that version, and no folder has the same
// version from another commit (the installer would do nothing there). Changes no install, and not the marketplace's copy.
function problem(config, t, host) {
  if (!FLOOR) return NO_FLOOR;
  try {
    const m = copyOf(config);
    locked(host, () => keep(m, t.commit, host));
    const v = JSON.parse(RR().git(keptIn(host), ['show', `${t.commit}:${m.src}/.claude-plugin/plugin.json`])).version;
    if (v !== t.version) return `commit ${t.commit.slice(0, 12)} holds version ${v}, not ${t.version}`;
    // held there, that version goes by its own text
    let floor = null;
    try { [, floor] = /^const FLOOR = '(\d+\.\d+\.\d+)';$/m.exec(RR().git(keptIn(host), ['show', `${t.commit}:${m.src}/scripts/lib/version-target.js`])); } catch (err) { /* none, or not a number */ }
    const TV = require('./team-versions.js');
    if (!floor || TV.compareVersions(t.version, floor) === -1) return `version ${t.version} does not know how to be held, so it cannot be gone back to`;
    const other = (TV.installs(config).entries || []).find((e) => e.version === t.version && e.sha !== t.commit && fs.existsSync(e.installPath || '') && unlike(m, t.commit, e.installPath, host).length);
    return other ? `${other.projectPath} has ${t.version} from another commit (${(other.sha || 'not recorded').slice(0, 12)}), and the installer does not tell two commits of one version apart: that commit needs a version number of its own` : null;
  } catch (err) { return first(err); }
}
// Asked before every install: the marketplace's copy stands on the target's commit, and a cached copy of that version is
// as the commit has it. -> why not, or null
function aim(config, t, host) {
  const why = problem(config, t, host);
  if (why) return why;
  try {
    const m = copyOf(config);
    try { RR().git(m.clone, ['cat-file', '-e', `${t.commit}^{commit}`]); } catch (err) { RR().git(m.clone, ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', keptIn(host), t.commit], 120e3); }
    if (RR().git(m.clone, ['rev-parse', 'HEAD']) !== t.commit || RR().git(m.clone, ['status', '--porcelain'])) RR().git(m.clone, ['reset', '--quiet', '--hard', t.commit]);
    const TV = require('./team-versions.js');
    const dir = path.join(config, 'plugins', 'cache', TV.MARKETPLACE, TV.PLUGIN, t.version);
    const off = fs.existsSync(dir) ? unlike(m, t.commit, dir, host, true) : [];
    return off.length ? `the installed files differ from commit ${t.commit.slice(0, 12)} (${off.slice(0, 3).join(', ')})` : null;
  } catch (err) { return first(err); }
}

// Both of claude's install verbs first renew the marketplace's copy, which would put it back on the newest: with no
// transport git leaves it as it is, and what it holds is installed.
const NO_TRANSPORT = { GIT_ALLOW_PROTOCOL: 'none' };
// Asked by an install outside the upgrade (plugin-local.js by hand, start.js): { env } to add to the installer's, with the
// marketplace's copy put on the target while one holds, or { why } when nothing may be installed.
function forInstall(config, host = {}) {
  const t = readTarget(host.env, host.home);
  if (!t || t.ignored) return { env: {} };
  const why = t.bad || aim(config, t, host);
  return why ? { why } : { env: NO_TRANSPORT };
}

// The newest version on the main branch the marketplace comes from: { version, commit, repo, dir (where its files can be
// read) }, fetched into the store of kept versions, or as last fetched. Throws when it cannot be read.
const NEWEST = 'refs/newest/main';
function newest(config, host = {}, { fetch = true } = {}) {
  const m = copyOf(config);
  const dir = store(host);
  if (fetch) {
    const branch = RR().git(m.clone, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    locked(host, () => RR().git(dir, ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', originOf(m), `+${branch === 'HEAD' ? '' : 'refs/heads/'}${branch}:${NEWEST}`], 45e3));
  }
  const commit = RR().git(dir, ['rev-parse', '--verify', `${NEWEST}^{commit}`]).trim();
  const { version } = JSON.parse(RR().git(dir, ['show', `${commit}:${m.src}/.claude-plugin/plugin.json`]));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('its number is not one');
  return { version, commit, repo: m.repo, dir };
}

// What the target file itself says, matched or not: { version, opening, since (ms) }, or null when there is none
function targetFile(host = {}) {
  const file = path.join(stateDir(host), 'target.json');
  let at;
  try { at = fs.statSync(file).mtimeMs; } catch (err) { return null; }
  const t = load(file);
  return { version: /^\d+\.\d+\.\d+$/.test(t.version) ? t.version : null, opening: t.opening || null, since: Date.parse(t.since) || at };
}

// For break glass in the job: after its opening, which carries target: { commit, version }, is on the record. An earlier
// target is replaced in one step, and put back when this one does not hold. swap: puts a new record in the place of a
// damaged one once the file is written, and returns what undoes that. -> why not, or null
function setTarget(config, { commit, version, reason, opening, since }, host = {}, swap = null) {
  const why = problem(config, { commit, version }, host);
  if (why) return why;
  const file = path.join(stateDir(host), 'target.json');
  // its own copy first: from here on it can be reached with no network
  let was = null;
  let undo = null;
  let no = null;
  try { was = fs.readFileSync(file); } catch (err) { if (err.code !== 'ENOENT') return first(err); }
  try {
    locked(host, () => { keep(copyOf(config), commit, host); save(file, { commit, version, reason, opening, since }); });
    if (swap) undo = swap();
    const t = readTarget(host.env, host.home);
    if (t && t.commit === commit && t.opening === opening) return null;
    no = (t && (t.ignored || t.bad)) || 'the target could not be read back';
  } catch (err) { no = first(err); }
  if (undo) undo();
  if (was) { fs.writeFileSync(`${file}.tmp`, was); fs.renameSync(`${file}.tmp`, file); } else fs.rmSync(file, { force: true });
  return no;
}
// For break glass in the job: after its opening is closed. The next look is due at once.
function endTarget({ env = process.env, home = os.homedir() } = {}) {
  const AU = require('./auto-upgrade.js');
  const { lookedAt, nextAt, failures, ...rest } = AU.read(env, home);
  AU.write(env, home, rest);
  fs.rmSync(path.join(stateDir({ env, home }), 'target.json'), { force: true });
}

// ---- the versions that worked ----
const HOUR = 3600e3;
const GAP = 2 * HOUR; // passes further apart than this (the machine slept) count for nothing between them
// One pass of a project's job, from its start: its mark is taken away at its end, so one that is found belongs to a pass
// that broke off.
function openPass(root, host) {
  const file = path.join(stateDir(host), 'passes', crypto.createHash('sha256').update(root).digest('hex').slice(0, 16));
  const broke = fs.existsSync(file);
  save(file, { root });
  return { broke, close: () => fs.rmSync(file, { force: true }) };
}
// A pass is over. snap: the read of the host; failed: an upgrade in it failed, or the pass before broke off. A version
// that every folder is level on is kept from its first such pass, once its files are compared with its commit, with the
// longest time it ran without a failure (ran). Kept: the present one, the newest earlier one that ran for an hour, and
// of the others the one that ran longest. -> [line]
const passed = (config, { snap, failed, at }, host = {}) => locked(host, () => {
  const s = load(goodFile(host));
  const list = s.list || [];
  const folders = snap ? (snap.products || []).flatMap((p) => p.folders) : [];
  const v = snap && snap.released;
  const level = !failed && v && folders.length && !snap.products.some((p) => p.problem || p.unready) && folders.every((x) => x.installed === v);
  if (!level) { if (s.now) save(goodFile(host), { ...s, now: null }); return []; }
  const TV = require('./team-versions.js');
  const here = TV.installs(config).entries.filter((e) => e.version === v && e.sha);
  const e = here.find((x) => x.sha === s.now) || here.pop();
  if (!e) return [];
  const out = [];
  let g = list.find((x) => x.commit === e.sha);
  if (!g) {
    try {
      const m = copyOf(config);
      keep(m, e.sha, host);
      const off = unlike(m, e.sha, e.installPath, host);
      if (off.length) throw new Error(`its installed files differ from commit ${e.sha.slice(0, 12)}: ${off.slice(0, 3).join(', ')}`);
      g = { version: v, commit: e.sha, src: m.src, since: at, ran: 0 };
      out.push(`A copy of version ${v} is kept: every folder is on it.`);
    } catch (err) { return [`No copy of version ${v} could be kept to go back to (${first(err)}); the next pass tries again.`]; }
  }
  const gap = s.now === g.commit ? Date.parse(at) - Date.parse(g.last) : 0;
  g.run = s.now === g.commit ? g.run + (gap > 0 && gap <= GAP ? gap : 0) : 0;
  Object.assign(g, { last: at, ran: Math.max(g.ran, g.run) });
  const earlier = list.filter((x) => TV.compareVersions(x.version, v) === -1).sort((a, b) => TV.compareVersions(b.version, a.version));
  const newest = earlier.find((x) => x.ran >= HOUR);
  const longest = earlier.filter((x) => x !== newest).sort((a, b) => b.ran - a.ran)[0];
  save(goodFile(host), { now: g.commit, list: [g, newest, longest].filter(Boolean) });
  const stay = [g, newest, longest, readTarget(host.env, host.home)].map((x) => x && x.commit);
  const gone = RR().git(keptIn(host), ['for-each-ref', '--format=%(refname)', 'refs/good']).split('\n').filter((r) => r && !stay.includes(path.basename(r)));
  for (const r of gone) RR().git(keptIn(host), ['update-ref', '-d', r]);
  if (gone.length) RR().git(keptIn(host), ['gc', '--quiet', '--prune=now'], 120e3);
  return out;
});
// The versions that can be gone back to from `now`, the newest first: earlier ones that ran here for an hour or more
// without a failure and whose copy is still kept: [{ version, commit, src, since, last, ran (ms) }]
function goodOnes(now, host = {}) {
  const TV = require('./team-versions.js');
  const has = (g) => { try { RR().git(keptIn(host), ['cat-file', '-e', `${g.commit}^{tree}`]); return true; } catch (err) { return false; } };
  return (load(goodFile(host)).list || []).filter((g) => g.ran >= HOUR && TV.compareVersions(g.version, now) === -1 && TV.compareVersions(g.version, FLOOR) !== -1)
    .sort((a, b) => TV.compareVersions(b.version, a.version)).filter(has);
}
// the newest of them, or { none: why }
// earlier ones that worked whose copy is gone; with config each is fetched again first, where that can be done
function lostOnes(now, host = {}, config = null) {
  const TV = require('./team-versions.js');
  const gone = () => { const has = goodOnes(now, host); return (load(goodFile(host)).list || []).filter((g) => g.ran >= HOUR && TV.compareVersions(g.version, now) === -1 && TV.compareVersions(g.version, FLOOR) !== -1 && !has.some((x) => x.commit === g.commit)); };
  const was = gone();
  if (!was.length || !config) return was;
  for (const g of was) { try { const m = copyOf(config); locked(host, () => keep(m, g.commit, host)); } catch (err) { /* it stays gone */ } }
  return gone();
}
const lastGood = (now, host) => goodOnes(now, host)[0] || { none: `no version earlier than ${now} has run here for an hour without a failure, so there is none to go back to` };
// whether an earlier one ran here for an hour and is below the lowest one that can be held
const belowFloor = (now, host = {}) => { const TV = require('./team-versions.js'); return (load(goodFile(host)).list || []).some((g) => g.ran >= HOUR && TV.compareVersions(g.version, now) === -1 && TV.compareVersions(g.version, FLOOR) === -1); };
// whether `version` itself ran here for an hour without a failure
const proven = (version, host = {}) => (load(goodFile(host)).list || []).some((g) => g.version === version && g.ran >= HOUR);

module.exports = { FLOOR, SOURCE, readTarget, wanted, problem, aim, NO_TRANSPORT, forInstall, newest, targetFile, setTarget, endTarget, openPass, passed, goodOnes, lostOnes, proven, belowFloor, keptIn, lastGood };
