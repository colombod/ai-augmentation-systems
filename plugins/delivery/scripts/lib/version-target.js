// scripts/lib/version-target.js — the one version every folder of this machine is held on after the owner said "go back".
// With no target file everything is as without this module.
//   - the target (target.json, beside the upgrade's state) names a commit and a version, and counts only while an opening
//     of break glass on the chained record names the same two and is not closed: a file that anything else wrote is
//     ignored and said. One that cannot be read or matched stops every install, up and down, and refuses no start;
//   - no command writes it: setTarget and endTarget are for break glass, in the job, with the host's upgrade lock held.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { canonicalize, canonical, hashEntry } = require('./chain.js');

// The machine cannot go back below this version, because an older one does not know the target and would install the
// newest again. PLACEHOLDER: set it to the version that ships this file.
const FLOOR = '0.65.72';

// -> null (no target) | { commit, version, reason, opening, since } | { ignored: why } | { bad: why }
// The one reader. Its source is copied into the launcher, the job's file and the role gate's stub (SOURCE below).
function readTarget() {
  const base = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'delivery');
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
    if (r.id === t.opening && r.type === 'open') row = r;
    if (r.id === t.opening && r.type === 'close') return ignored('the owner ended it');
  }
  if (!row && !whole) return bad('cannot be matched: the record of break glass is damaged');
  if (!row || !row.target || row.target.commit !== t.commit || row.target.version !== t.version) return ignored('no opening of break glass on record names it');
  if (num(t.version) < num(FLOOR)) return ignored('it names a version below ' + FLOOR + ', which cannot be gone back to');
  return { commit: t.commit, version: t.version, reason: String(t.reason || ''), opening: t.opening, since: t.since || row.at };
}
const SOURCE = [`const crypto = require('crypto');\nconst FLOOR = ${JSON.stringify(FLOOR)};`, canonicalize, canonical, hashEntry, readTarget].map(String).join('\n');
// the version a session should run: the target's, else that of the plugin that runs this
const wanted = () => (readTarget() || {}).version || require('./plugin-version.js').runningVersion();

const RR = () => require('./release-record.js');
const stateDir = () => require('./host-manager.js').stateDir(process.env, os.homedir());
const first = (err) => String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 200);
const save = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(v)); fs.renameSync(`${file}.tmp`, file); };

// the marketplace's copy: only a git copy Claude Code keeps itself, never a person's checkout named as a marketplace
function copyOf(config) {
  const m = RR().marketplace(config);
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  if (!m || !real(m.clone).startsWith(real(path.join(config, 'plugins', 'marketplaces')) + path.sep)) throw new Error('the marketplace is not a copy that Claude Code keeps from a git repository');
  return m;
}
// brings a commit into the copy, from the network where it is not there yet
function bring(m, commit) {
  let why = null;
  for (const from of ['origin', null]) {
    try { RR().git(m.clone, ['cat-file', '-e', `${commit}^{commit}`]); return; } catch (err) { if (!from) throw new Error(`commit ${commit.slice(0, 12)} could not be fetched (${why})`); }
    try { RR().git(m.clone, ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', from, commit], 120e3); } catch (err) { why = first(err); }
  }
}
// The files of an installed copy that are not as the commit has them; with fix they are put back, and what still differs
// is returned. Claude Code reuses a cached copy of a version without looking at it. Its own two marks are left out.
function unlike(m, commit, dir, fix = false) {
  const index = path.join(os.tmpdir(), `delivery-index-${process.pid}`);
  const g = (...a) => RR().git(dir, [`--git-dir=${path.join(m.clone, '.git')}`, `--work-tree=${dir}`, '-c', 'core.fileMode=false', '-c', 'core.autocrlf=false', ...a], 60e3, { GIT_INDEX_FILE: index });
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

// Why the target cannot be gone to, or null: its commit is here, holds that version, and no folder has the same version
// from another commit (the installer would do nothing there). Changes no install.
function problem(config, t) {
  try {
    const m = copyOf(config);
    bring(m, t.commit);
    const v = JSON.parse(RR().git(m.clone, ['show', `${t.commit}:${m.src}/.claude-plugin/plugin.json`])).version;
    if (v !== t.version) return `commit ${t.commit.slice(0, 12)} holds version ${v}, not ${t.version}`;
    const TV = require('./team-versions.js');
    const other = (TV.installs(config).entries || []).find((e) => e.version === t.version && e.sha !== t.commit && fs.existsSync(e.installPath || '') && unlike(m, t.commit, e.installPath).length);
    return other ? `${other.projectPath} has ${t.version} from another commit (${(other.sha || 'not recorded').slice(0, 12)}), and the installer does not tell two commits of one version apart: that commit needs a version number of its own` : null;
  } catch (err) { return first(err); }
}
// Asked before every install: the marketplace's copy stands on the target's commit, and a cached copy of that version is
// as the commit has it. -> why not, or null
function aim(config, t) {
  const why = problem(config, t);
  if (why) return why;
  try {
    const m = copyOf(config);
    if (RR().git(m.clone, ['rev-parse', 'HEAD']) !== t.commit || RR().git(m.clone, ['status', '--porcelain'])) RR().git(m.clone, ['reset', '--quiet', '--hard', t.commit]);
    const TV = require('./team-versions.js');
    const dir = path.join(config, 'plugins', 'cache', TV.MARKETPLACE, TV.PLUGIN, t.version);
    const off = fs.existsSync(dir) ? unlike(m, t.commit, dir, true) : [];
    return off.length ? `the installed files differ from commit ${t.commit.slice(0, 12)} (${off.slice(0, 3).join(', ')})` : null;
  } catch (err) { return first(err); }
}

// For break glass in the job: after its opening, which carries target: { commit, version }, is on the record. -> why not, or null
function setTarget(config, { commit, version, reason, opening, since }) {
  const why = problem(config, { commit, version });
  if (why) return why;
  const file = path.join(stateDir(), 'target.json');
  save(file, { commit, version, reason, opening, since });
  const t = readTarget();
  if (t && t.commit === commit) return null;
  fs.rmSync(file, { force: true });
  return (t && (t.ignored || t.bad)) || 'the target could not be read back';
}
// For break glass in the job: after its opening is closed. The next look is due at once.
function endTarget() {
  fs.rmSync(path.join(stateDir(), 'target.json'), { force: true });
  const AU = require('./auto-upgrade.js');
  const { lookedAt, nextAt, failures, ...rest } = AU.read(process.env, os.homedir());
  AU.write(process.env, os.homedir(), rest);
}

module.exports = { FLOOR, SOURCE, readTarget, wanted, problem, aim, setTarget, endTarget };
