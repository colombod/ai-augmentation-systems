// scripts/lib/sprint-line.js — what the owner is told about a running sprint: that a change of it is installed, and that it
// is finished. A sprint is the items declared at one time (lib/look-back.js). What was said is kept on the items
// (metadata.sprint_line): `due` once a message was printed and `endDue` once it said the sprint is finished, `installed`
// and `ended` once it was sent, so a message that
// was not sent comes again. No timer: a message is printed by the step that records an install or a cut, or on request.
// For this plugin's own product the recorded deploy is the merge: such a change is installed once every role folder of the
// host has a version that holds it (installedCheck). Until then the line says it is merged (`merged`, once sent), and the
// watchdog raises the installed line when the version is on (unsent).
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('./gates.js');
const LB = require('./look-back.js');
const R = require('./reviews.js');

const meta = (b) => b.metadata || {};
const line = (b) => meta(b).sprint_line || {};
const deployed = (b) => Boolean(meta(b).deployed_sha);
const finished = (b) => ['closed', 'deferred'].includes(b.status) || G.stateOf(b) === 'cut';

// the Product Manager's plain name, else the title; neither may carry an id or a file name to the owner
function nameOf(b, beads) {
  let s = String(require('./compounding.js').answersOf(b).name || b.title || '');
  for (const id of beads.map((x) => x.id).sort((x, y) => y.length - x.length)) s = s.split(id).join('');
  s = s.replace(/\b(?:dec|ans|in|q|ev|rv|sb)-[\w-]*\d[\w.-]*|\b(?:R|FR|NFR|A)-\d+\b|\b(?=[a-z]*\d)[a-z0-9]{3,4}(?:\.\d+)+\b|\b[\w-]+\.(?:js|json|sh|md)\b/g, '');
  s = s.replace(/\(\s*[,;]?\s*\)|\[\s*\]/g, '').replace(/\s+/g, ' ').replace(/^[\s:,;.-]+|[\s:,;.-]+$/g, '');
  return s || 'a change with no plain name';
}

const FETCH_MS = 20e3; // one fetch into the marketplace's copy

// Whether a deployed item of this project's sprints is installed: (bead) => boolean. A product other than this plugin's
// goes by its deploy record. This plugin's is installed when the version that holds the change is installed (local scope)
// on every prepared role folder of this team and of every team the host lists; what cannot be read is not installed.
function installedCheck(root, team, { env = process.env, home = env.HOME || os.homedir() } = {}) {
  const TV = require('./team-versions.js');
  const RR = require('./release-record.js');
  const { sameRepo, repoOf } = require('./gh-pr.js');
  const config = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const market = RR.marketplace(config);
  const own = () => repoOf((TV.readJson(path.join(require('./plugin-version.js').PLUGIN_ROOT, '.claude-plugin', 'plugin.json')).value || {}).repository);
  const repo = String((team && team.product_github) || '').trim();
  if (!repo || !sameRepo(repo, (market && market.repo) || own())) return deployed;
  let folders; // the version on each role folder, or null for one that cannot be said; read once
  const read = () => {
    const HM = require('./host-manager.js');
    const listed = HM.readHostTeams(HM.hostFile(env, home));
    const i = TV.installs(config);
    if (listed.unreadable || i.unreadable) return [null];
    const out = [];
    for (const r of HM.teamRoots([root, ...listed.teams], HM.unitRoots(HM.unitDir(home)))) {
      if (!fs.existsSync(r)) continue; // a team that is gone holds nothing back
      const f = TV.roleFolders(r);
      if (f.problem) return [null];
      out.push(...f.folders.map((x) => (TV.folderInstall(i.entries, x.dir) || {}).version || null));
    }
    return out;
  };
  // the marketplace's copy is shallow (depth 1): it is deepened until it holds the commit, so that a change merged
  // before the newest one is still read
  const versionOf = (b) => {
    const { deployed_version: recorded, deployed_sha: sha } = meta(b);
    if (recorded) return recorded;
    try {
      if (!RR.holds(market.clone, sha, () => FETCH_MS)) return null;
      return JSON.parse(RR.git(market.clone, ['show', `${sha}:${market.src}/.claude-plugin/plugin.json`])).version;
    } catch (err) { return null; } // not fetched, and not to be fetched now
  };
  const on = (b) => {
    if (!deployed(b)) return false;
    const want = versionOf(b);
    folders = folders || read();
    return Boolean(want) && folders.length > 0 && folders.every((v) => v && [0, 1].includes(TV.compareVersions(v, want)));
  };
  // a machine held on one version gets no newer one by itself, so no time is promised there
  const target = require('./version-target.js').readTarget(env, home);
  if (target && !target.ignored) on.held = target.version || true;
  return on;
}

// The untold lines of the sprints that are told of: the newest, the one of `about` (the item a step just recorded), and any
// a message was printed for before. -> null, or { text, items: installed ones it names, merged: ones it names as not
// installed yet, ended: an item of each sprint it ends }
function untold(beads, about, on = deployed) {
  const installed = (b) => Boolean(line(b).installed) || on(b);
  const waits = (b) => deployed(b) && !installed(b) && G.stateOf(b) !== 'cut';
  const sprints = new Map();
  for (const b of beads) if (LB.stamp(b)) sprints.set(LB.stamp(b), [...(sprints.get(LB.stamp(b)) || []), b]);
  const newest = [...sprints.keys()].sort().pop();
  const out = { said: [], items: [], merged: [], ended: [], marked: [] };
  for (const [stamp, list] of [...sprints].sort()) {
    if (stamp !== newest && !(about && LB.stamp(about) === stamp) && !list.some((b) => b.metadata && b.metadata.sprint_line)) continue;
    const fresh = list.filter((b) => installed(b) && !line(b).installed);
    const coming = list.filter((b) => waits(b) && !line(b).merged);
    const over = list.every(finished) && !list.some(waits) && list.some((b) => !line(b).ended);
    if (!fresh.length && !coming.length && !over) continue;
    const parts = [];
    const names = fresh.length ? `Installed: ${fresh.map((b) => nameOf(b, beads)).join('; ')}.` : null;
    const when = on.held ? `not installed while this machine is held on ${typeof on.held === 'string' ? `version ${on.held}` : 'one version'}` : 'it installs by itself within the hour';
    const merged = coming.length ? `Merged, ${when}: ${coming.map((b) => nameOf(b, beads)).join('; ')}.` : null;
    const left = list.filter((b) => waits(b) || (!installed(b) && !finished(b))).length;
    const of = `the sprint's ${list.length} item${list.length === 1 ? '' : 's'}`;
    // the end comes first: after an earlier line that named the same changes, a line that starts with them reads as a repeat
    if (over) parts.push(`The sprint is finished: ${list.filter(installed).length} of its ${list.length} item${list.length === 1 ? '' : 's'} installed.`, names);
    else parts.push(names, merged, left ? `Still to be installed: ${left} of ${of}.` : `Nothing of ${of} is left to install.`);
    out.said[over ? 'unshift' : 'push'](parts.filter(Boolean).join(' '));
    out.items.push(...fresh.map((b) => b.id));
    if (over) out.ended.push(list[0].id);
    out.merged.push(...coming.map((b) => b.id));
    out.marked.push(...(over ? list : [...fresh, ...coming]));
  }
  return out.said.length ? { ...out, text: out.said.join(' ') } : null;
}

// A line not marked sent UNSENT_MS after it was printed: -> untold(), or null. The end of a sprint has its own time, and one
// nothing printed counts from its last item finishing: after that step nothing else would print it. The watchdog raises it.
const UNSENT_MS = 30 * 60000;
function unsent(beads, at, on) {
  const m = untold(beads, undefined, on);
  if (!m) return null;
  const old = (t) => Date.parse(at) - Date.parse(t) >= UNSENT_MS;
  const stamps = m.ended.map((id) => LB.stamp(beads.find((b) => b.id === id)));
  const lateEnd = stamps.some((stamp) => {
    const list = beads.filter((b) => LB.stamp(b) === stamp);
    const printed = list.map((b) => line(b).endDue).find(Boolean);
    return old(printed || list.map((b) => b.closed_at || b.updated_at).filter(Boolean).sort((x, y) => Date.parse(x) - Date.parse(y)).pop());
  });
  // one said to be merged and now installed is raised at once: no step records that
  const lateItem = m.marked.some((b) => !stamps.includes(LB.stamp(b)) && line(b).due && old(line(b).due));
  const came = m.marked.some((b) => line(b).merged && m.items.includes(b.id));
  return lateEnd || lateItem || came ? m : null;
}

// What to print after a step, as lines; [] when there is nothing to tell. about: the item of that step, which must be of a
// sprint; none when asked for everything untold. Nothing while the owner has the team paused.
function message(root, store, { about, team, at, verifyRecord, address, env, home } = {}) {
  if (about && !LB.stamp(about)) return [];
  if (require('./goal.js').activePause(root, { verifyRecord, warn: false, maxLookups: 0 }).paused) return [];
  const m = untold(store.list({ all: true }), about, installedCheck(root, team, { env, home }));
  if (!m) return [];
  const ends = new Set(m.marked.filter((b) => m.ended.includes(b.id)).map(LB.stamp));
  for (const b of m.marked) {
    const next = { ...line(b), due: line(b).due || at, ...(ends.has(LB.stamp(b)) ? { endDue: line(b).endDue || at } : {}) };
    if (next.due !== line(b).due || next.endDue !== line(b).endDue) store.update(b.id, { metadata: { sprint_line: next } });
  }
  // the Chief of Staff of another project marks it from there, where --project is what names these items
  const M = require('./manifest.js');
  const product = M.servingProject(team) ? ['--project', require('./plugin-root.js').shellPath(root)] : [];
  const mark = R.cmd('evidence.js', ['told', ...m.items, ...(m.merged.length ? ['--merged', m.merged.join(',')] : []), ...(m.ended.length ? ['--ended', m.ended.join(',')] : []), ...product].join(' '), root);
  const relay = '(For the Chief of Staff: this is new, not a repeat. Pass the line above to the owner word for word.)';
  return [`For the owner: send ${m.ended.length ? 'both lines' : 'this line'} as ${m.ended.length ? 'they are' : 'it is'} to the Chief of Staff.`, `  ${m.text}`, ...(m.ended.length ? [`  ${relay}`] : []), (address || chief)(root, team), `Once it is sent, and only then: ${mark}`];
}

// the address of the Chief of Staff who serves the team, in this project or the one team.json names
function chief(root, team, opts = {}) {
  return require('../session-address.js').main(['chief-of-staff'], { who: { root, team }, env: process.env, ...opts }).out;
}

// the sent message, marked: `items` installed ones it named, `merged` ones it named as not installed yet, `ended` an item of each sprint it said was finished
function told(store, items, ended, at, merged = []) {
  const beads = store.list({ all: true });
  const byId = (id) => beads.find((b) => b.id === id);
  const unknown = [...items, ...merged, ...ended].filter((id) => !byId(id) || !LB.stamp(byId(id)));
  if (unknown.length) return { unknown };
  const marks = new Map();
  const set = (b, k) => marks.set(b.id, { ...(marks.get(b.id) || line(b)), [k]: at });
  for (const id of items) set(byId(id), 'installed');
  for (const id of merged) set(byId(id), 'merged');
  for (const id of ended) for (const b of beads.filter((x) => LB.stamp(x) === LB.stamp(byId(id)))) set(b, 'ended');
  for (const [id, sprintLine] of marks) store.update(id, { metadata: { sprint_line: sprintLine } });
  return { marked: [...marks.keys()] };
}

module.exports = { message, told, installedCheck, untold, unsent, UNSENT_MS, chief, nameOf };
