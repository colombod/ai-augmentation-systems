// scripts/lib/owner-stop.js — the owner's order to stop, carried out (goal.js stop). The order is the owner's own
// recorded words (lib/owner-words.js stopRecordFor); it sets each product's pause (lib/goal.js stopOnOwnerWords,
// no click) and then stops what runs: the products' wakes in flight and their role sessions. The pause is what
// keeps them down: the start pass, its restarts and the watchdog's wakes all read it (lib/team-revive.js assess,
// lib/watchdog.js stalls and wake).
//
// A session is stopped as the plugin already stops one: a Remote Control session by stopping its server
// (team-revive.js stopServer), a plain session by ending its process, a session a unit the plugin wrote serves by
// stopping that unit (Restart=always would bring a killed one back), a wake by its supervisor (watchdog stopWake).
// A unit the plugin did not write is never changed: it is named, with its owner's fix. The calling session is kept
// unless includeSelf. Everything asked for that still runs afterwards is said and makes the exit non-zero.
//
// deps (tests): live (the open sessions: a list or a function), roots (the products for all), serverOf, stop,
// exec (systemctl), unitOf(roleDir), wakeRows(root), wakeAlive(row), stopWake(pid), ancestors (pids that
// are this process or above it), verifyRecord, home, hostname, now, say(lines) before the caller stops itself.
const fs = require('fs');
const os = require('os');
const path = require('path');

const firstLine = (x) => String((x && (x.stderr || x.message)) || x || '').trim().split('\n')[0].slice(0, 160);
const ancestorsNow = () => {
  const out = new Set();
  let pid = process.pid;
  for (let n = 0; n < 32 && pid > 1; n++) {
    out.add(pid);
    try { pid = Number(/^\d+ \(.*\) \S (\d+) /s.exec(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'))[1]); } catch (err) { break; }
  }
  return out;
};
const same = (a, b) => (a.sessionId && a.sessionId === b.sessionId) || (a.pid && a.pid === b.pid);
const label = (s) => s.name || s.sessionId || `pid ${s.pid}`;

// One product: its pause is written by the caller; this stops what runs. -> { lines, asked, left }
function stopProduct(root, { who, includeSelf, deps }) {
  const M = require('./manifest.js');
  const R = require('./team-revive.js');
  const WD = require('./watchdog.js');
  const OS = require('./one-session.js');
  const lines = [];
  const asked = [];
  const left = [];
  const env = deps.env || process.env;
  let team;
  try { team = M.loadManifest(root).team; } catch (err) { return { lines: [`could not read the team (${firstLine(err)}); nothing of it was stopped`], asked, left: ['its team.json'] }; }
  const self = deps.ancestors || ancestorsNow();
  const mine = (i) => who.instance && i === who.instance;
  const host = R.hostOf(env, deps.hostname !== undefined ? deps.hostname : os.hostname());
  const roster = (() => { try { return require('./roster.js').readRoster(root).instances || {}; } catch (err) { return {}; } })();
  const instances = M.expandInstances(team).filter((i) => !(i.role && i.role.retired) && i.role.host === host && M.canonicalRoleId(i.role.id) !== 'host-manager')
    .map(({ instance }) => ({ instance, roleDir: (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance) }));

  // the wakes in flight: the newest row of each supervisor still running
  const alive = deps.wakeAlive || ((r) => WD.pidAlive(r.pid, { since: r.at }));
  const newest = new Map();
  for (const r of (deps.wakeRows ? deps.wakeRows(root) : WD.logRows(root))) if (r && r.type === 'wake' && Number.isInteger(r.pid) && r.pid > 0) newest.set(r.pid, r);
  for (const r of newest.values()) {
    if (mine(r.instance) && !includeSelf) continue;
    if (!alive(r)) continue;
    asked.push({ what: `wake of ${r.instance || 'a role'} (pid ${r.pid})`, match: (s) => s.pid === r.pid });
    try { (deps.stopWake || WD.stopWake)(r.pid); lines.push(`stopped the wake of ${r.instance || 'a role'} (pid ${r.pid})`); } catch (err) { left.push(`wake of ${r.instance || 'a role'} (pid ${r.pid}): ${firstLine(err)}`); }
  }

  const live = () => (typeof deps.live === 'function' ? deps.live() : deps.live !== undefined ? deps.live : require('../watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  const before = live();
  if (!Array.isArray(before)) return { lines: [...lines, 'the open sessions could not be listed (claude agents --json), so no session was stopped'], asked, left: [...left, 'the open sessions (not listed)'] };
  const exec = deps.exec || ((c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }));
  const serverOf = deps.serverOf || R.serverOf;
  const stop = deps.stop || require('../team-revive.js').stopServer;
  const unitsDone = new Set();
  const targets = [];
  for (const { instance, roleDir } of instances) {
    for (const s of OS.liveOf(instance, { roleDir, live: before, prefix: team.prefix }) || []) {
      const it = { s, instance, roleDir, what: `${instance} (${label(s)})` };
      if (mine(instance) || (s.pid && self.has(s.pid))) it.self = true;
      targets.push(it);
    }
  }
  // the caller last, so what it did is said before it goes
  targets.sort((a, b) => Number(Boolean(a.self)) - Number(Boolean(b.self)));
  for (const t of targets) {
    if (t.self && !includeSelf) { lines.push(`kept ${t.what}: it is this session (--include-self stops it; then nobody is left to take the owner's word to resume)`); continue; }
    asked.push({ what: t.what, match: (s) => same(s, t.s) });
    if (t.self && deps.say) deps.say([...lines, `stopping ${t.what}, this session, now`]);
    const served = deps.unitOf ? deps.unitOf(t.roleDir) : R.unitServing(t.roleDir, { home: deps.home });
    if (served && (served.unit || (served.own || []).length)) {
      const own = served.own || (served.written ? [served.unit] : []);
      const hand = served.hand || (served.written ? [] : [served.unit]);
      if (hand.length) left.push(`${t.what}: served by ${hand.join(', ')}, a unit the plugin did not write and never changes; the owner stops it: systemctl --user stop ${hand.join(' ')}`);
      for (const u of own) {
        if (unitsDone.has(u)) continue;
        unitsDone.add(u);
        try { exec('systemctl', ['--user', 'stop', u]); lines.push(`stopped ${t.what} by stopping its unit ${u}`); } catch (err) { left.push(`${t.what}: systemctl --user stop ${u} failed (${firstLine(err)})`); }
      }
      continue;
    }
    if (!t.s.pid) { left.push(`${t.what}: the session list gives no process to stop`); continue; }
    const srv = serverOf(t.s.pid);
    if (srv && srv.unreadable) { left.push(`${t.what}: its server could not be read (${srv.unreadable})`); continue; }
    if (srv && srv.self && !t.self) { left.push(`${t.what}: it runs under the Remote Control server this command runs in`); continue; }
    if (stop(srv ? srv.pid : t.s.pid, t.s.pid)) lines.push(`stopped ${t.what}${srv ? ` (Remote Control server pid ${srv.pid})` : ''}`);
    else left.push(`${t.what}: did not stop (pid ${srv ? srv.pid : t.s.pid})`);
  }

  // read again: anything asked for that is still listed, or whose wake still runs, is still running
  const after = live();
  for (const a of asked) {
    if (Array.isArray(after) ? after.some(a.match) : false) { if (!left.some((l) => l.startsWith(a.what))) left.push(`${a.what}: still running after the stop`); }
  }
  if (!Array.isArray(after)) left.push('the open sessions could not be listed again, so it is not known what still runs');
  return { lines, asked, left };
}

// -> { code, out }. o: { record, store, all, includeSelf }; who: { root, roleId, instance }
function ownerStop(o, who, deps = {}) {
  const Goal = require('./goal.js');
  const OW = require('./owner-words.js');
  const env = deps.env || process.env;
  const w = OW.stopRecordFor(o.record, o.store, { verifyRecord: deps.verifyRecord });
  if (!w.ok) return { code: 1, out: `goal.js: refused: ${w.why}.\nNothing was written or stopped. A stop needs the owner's own words, recorded: operator.js record --cite <in-id> --quote '<their words>' --statement 'stop'` };
  if (!Goal.STOP_WRITERS.includes(who.roleId)) return { code: 1, out: 'goal.js: an owner stop order is carried out by the Chief of Staff or the host manager.\nNothing was written or stopped.' };
  if (o.all && !w.all) return { code: 1, out: `goal.js: refused: the owner's words in ${o.record} ("${w.quote}") do not say everything, so they stop this product only.\nNothing was written or stopped. Drop --all-products, or record the owner's words for everything.` };
  let roots = [who.root];
  if (o.all) {
    const HM = require('./host-manager.js');
    const home = deps.home || os.homedir();
    try { roots = deps.roots || HM.teamRoots(HM.readHostTeams(HM.hostFile(env, home)).teams, HM.unitRoots(HM.unitDir(home))); } catch (err) { roots = []; }
    roots = [...new Set([who.root, ...roots].map((r) => path.resolve(r)))].sort();
  }
  const out = [`The owner's words in ${o.record}: "${w.quote}" -> ${w.value}${o.all ? ', every product' : ''}.`];
  const left = [];
  for (const root of roots) {
    const tag = `[${path.basename(root)}]`;
    const r = Goal.stopOnOwnerWords({ root, who: { ...who, root }, record: o.record, store: w.store, verifyRecord: deps.verifyRecord, now: deps.now });
    if (!r.ok) { out.push(`${tag} not paused: ${r.error}`); left.push(`${tag} not paused`); continue; }
    out.push(`${tag} ${w.value}${r.already ? ' (already)' : ''} under ${o.record}: no role session or wake is started while it holds; resuming needs the owner's Yes in a question box`);
    const s = stopProduct(root, { who, includeSelf: o.includeSelf, deps });
    out.push(...s.lines.map((l) => `${tag} ${l}`));
    if (!s.asked.length && !s.left.length) out.push(`${tag} no role session or wake was running`);
    for (const l of s.left) { out.push(`${tag} COULD NOT STOP ${l}`); left.push(`${tag} ${l}`); }
  }
  out.push(left.length ? `NOT everything is stopped: ${left.length} thing${left.length === 1 ? '' : 's'} above still run${left.length === 1 ? 's' : ''} or could not be paused.` : 'Everything asked for is stopped.');
  return { code: left.length ? 1 : 0, out: out.join('\n') };
}

module.exports = { ownerStop, stopProduct };
