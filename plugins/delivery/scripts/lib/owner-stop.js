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
// exec (systemctl), unitOf(roleDir), settleMs (how long a stopped wake or unit is waited for), wakeRows(root), wakeAlive(row), stopWake(pid), ancestors (pids that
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

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const real_ = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const same_ = (a, b) => real_(a) === real_(b);

// One product: its pause is written by the caller; this stops what runs. -> { lines, asked, left }
// own: this product is the caller's own project (its Chief of Staff or host manager session is the caller's).
// only: the one instance to stop, the Chief of Staff too (lib/break-glass.js); the others are left as they are.
function stopProduct(root, { who, includeSelf, own, only, deps }) {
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
  const host = R.hostOf(env, deps.hostname !== undefined ? deps.hostname : os.hostname());
  const settleMs = deps.settleMs !== undefined ? deps.settleMs : 3000;
  const roster = (() => { try { return require('./roster.js').readRoster(root).instances || {}; } catch (err) { return {}; } })();
  const all = M.expandInstances(team).filter((i) => !(i.role && i.role.retired) && M.canonicalRoleId(i.role.id) !== 'host-manager' && (!only || i.instance === only));
  for (const i of all.filter((x) => x.role.host !== host)) left.push(`${i.instance}: not stopped here: on host ${i.role.host}; stop it from that host`);
  const instances = all.filter((i) => i.role.host === host)
    .map(({ instance, role }) => ({ instance, role: M.canonicalRoleId(role.id), roleDir: (roster[instance] && roster[instance].role_dir) || path.join(root, '..', `${team.project}-team`, instance) }));
  // the caller's own session, and every product's Chief of Staff: its owner channel stays up so the pause can be lifted
  const isCaller = (i) => Boolean(own && who.instance && i.instance === who.instance);
  const kept = (i) => isCaller(i) || i.role === 'chief-of-staff';
  const keepWhy = (i) => (isCaller(i) ? 'it is this session' : 'this product\'s Chief of Staff stays up so the owner can lift its pause');

  // the wakes in flight: the newest row of each supervisor still running, each checked again after its stop
  const alive = deps.wakeAlive || ((r) => WD.pidAlive(r.pid, { since: r.at }));
  const newest = new Map();
  for (const r of (deps.wakeRows ? deps.wakeRows(root) : WD.logRows(root))) if (r && r.type === 'wake' && Number.isInteger(r.pid) && r.pid > 0) newest.set(r.pid, r);
  const stoppedWakes = [];
  for (const r of newest.values()) {
    const inst = instances.find((i) => i.instance === r.instance);
    if (only && !inst) continue;
    if (inst && kept(inst) && !includeSelf) continue;
    if (!alive(r)) continue;
    const what = `wake of ${r.instance || 'a role'} (pid ${r.pid})`;
    try { (deps.stopWake || WD.stopWake)(r.pid); stoppedWakes.push({ r, what }); } catch (err) { left.push(`${what}: ${firstLine(err)}`); }
  }
  for (let waited = 0; stoppedWakes.some((x) => alive(x.r)) && waited < settleMs; waited += 250) wait(250);
  for (const { r, what } of stoppedWakes) { if (alive(r)) left.push(`${what}: still running after the stop`); else lines.push(`stopped the ${what}`); }

  const exec = deps.exec || ((c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }));
  const unitUp = (u) => { try { return /^active|activating|reloading/.test(String(exec('systemctl', ['--user', 'is-active', u])).trim()); } catch (err) { return false; } };
  const live = () => (typeof deps.live === 'function' ? deps.live() : deps.live !== undefined ? deps.live : require('../watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  const before = live();
  const sessionsKnown = Array.isArray(before);
  if (!sessionsKnown) left.push('the open sessions (claude agents --json could not list them), so which run is not known');
  const serverOf = deps.serverOf || require('../team-revive.js').serverOf;
  const stop = deps.stop || require('../team-revive.js').stopServer;
  const unitsDone = new Set();
  const order = [...instances].sort((a, b) => Number(Boolean(kept(a))) - Number(Boolean(kept(b))));
  for (const i of order) {
    const sessions = sessionsKnown ? (OS.liveOf(i.instance, { roleDir: i.roleDir, live: before, prefix: team.prefix }) || []) : [];
    const isSelf = (s) => isCaller(i) || Boolean(s.pid && self.has(s.pid));
    if (kept(i) && !includeSelf) { lines.push(`kept ${i.instance}: ${keepWhy(i)} (--include-self stops it too)`); continue; }
    // every unit the plugin wrote for this role, running or backing off to restart, is stopped; the session list does not show it
    const served = deps.unitOf ? deps.unitOf(i.roleDir) : R.unitServing(i.roleDir, { home: deps.home });
    const own_ = (served && (served.own || (served.written ? [served.unit] : []))) || [];
    const hand = (served && (served.hand || (served.written ? [] : [served.unit]))) || [];
    if (hand.length && sessions.length) left.push(`${i.instance}: served by ${hand.join(', ')}, a unit the plugin did not write and never changes; the owner stops it: systemctl --user stop ${hand.join(' ')}`);
    const unitSessions = new Set();
    for (const u of own_) {
      if (unitsDone.has(u)) continue;
      unitsDone.add(u);
      const what = `${i.instance} unit ${u}`;
      if (kept(i) && deps.say) deps.say([...lines, `stopping ${i.instance}, this session, now`]);
      asked.push({ what, match: () => false });
      try { exec('systemctl', ['--user', 'stop', u]); } catch (err) { left.push(`${what}: systemctl --user stop failed (${firstLine(err)})`); continue; }
      for (let waited = 0; unitUp(u) && waited < settleMs; waited += 250) wait(250);
      if (unitUp(u)) left.push(`${what}: still active after the stop`); else lines.push(`stopped ${what}`);
      sessions.forEach((s) => unitSessions.add(s));
    }
    for (const s of sessions) {
      if (unitSessions.has(s)) { asked.push({ what: `${i.instance} (${label(s)})`, match: (x) => same(x, s) }); continue; }
      const what = `${i.instance} (${label(s)})`;
      asked.push({ what, match: (x) => same(x, s) });
      if (hand.length) continue;
      if (isSelf(s) && deps.say) deps.say([...lines, `stopping ${what}, this session, now`]);
      if (!s.pid) { left.push(`${what}: the session list gives no process to stop`); continue; }
      const srv = serverOf(s.pid);
      if (srv && srv.unreadable) { left.push(`${what}: its server could not be read (${srv.unreadable})`); continue; }
      if (srv && srv.self && !isSelf(s)) { left.push(`${what}: it runs under the Remote Control server this command runs in`); continue; }
      if (stop(srv ? srv.pid : s.pid, s.pid)) lines.push(`stopped ${what}${srv ? ` (Remote Control server pid ${srv.pid})` : ''}`);
      else left.push(`${what}: did not stop (pid ${srv ? srv.pid : s.pid})`);
    }
  }
  // read again: anything asked for that is still listed is still running
  const after = live();
  if (!Array.isArray(after)) { if (sessionsKnown) left.push('the open sessions could not be listed again, so it is not known what still runs'); }
  else for (const a of asked) if (after.some(a.match) && !left.some((l) => l.startsWith(a.what))) left.push(`${a.what}: still running after the stop`);
  return { lines, asked, left };
}

// Whether root is a product `own` serves: its Chief of Staff role names own in served_by, read from the committed
// manifest (git show HEAD:...), never the working file, so an edit nobody committed cannot make a product served.
// -> { ok: true } | { why }
const TEAM_FILE = '.delivery/team/team.json';
// The team.json a project committed (git HEAD), parsed; throws when there is none to read.
function committedTeam(root, deps = {}) {
  // the git and the environment lib/session-identity.js reads a committed manifest with: no variable of the command's
  const show = deps.gitShow || ((r) => {
    const SI = require('./session-identity.js');
    const bin = SI.trustedGit(process.env.PATH);
    if (!bin) throw new Error('there is no git here');
    const out = SI.gitRunner(bin, { timeout: deps.gitTimeoutMs })(r, ['show', `HEAD:./${TEAM_FILE}`]);
    if (out.status !== 0) throw new Error(out.stderr.trim() || 'git did not run');
    return out.stdout;
  });
  const team = JSON.parse(show(root));
  if (!team || typeof team !== 'object' || Array.isArray(team)) throw new Error('not an object');
  return team;
}
function servedBy(root, own, deps = {}) {
  const M = require('./manifest.js');
  let team;
  try { team = committedTeam(root, deps); } catch (err) { return { why: `its committed ${TEAM_FILE} cannot be read (${firstLine(err)})` }; }
  const cos = ((team && team.roles) || []).find((r) => M.canonicalRoleId(r.id) === 'chief-of-staff');
  if (!cos || !cos.served_by) return { why: 'its committed team.json names no served_by on its chief-of-staff role, so it has its own Chief of Staff' };
  if (!M.servingProject(team)) return { why: `its committed team.json gives served_by ${cos.served_by} on a chief-of-staff role that ${cos.retired === true ? 'must name an absolute path' : 'is not retired, so it has its own Chief of Staff'}` };
  return same_(cos.served_by, own) ? { ok: true } : { why: `its Chief of Staff is served by ${cos.served_by}, not by ${own}` };
}

// The projects an owner stop covers. Its own; --project: a product its Chief of Staff serves; the words saying
// everything: its own and every product it serves; --all-products: every product on the host.
// -> { roots, left? } | { refused }. left: what could not be read, which makes the exit non-zero.
function targetsOf(o, own, w, deps) {
  const host = () => {
    const HM = require('./host-manager.js');
    const env = deps.env || process.env;
    const home = deps.home || os.homedir();
    if (deps.roots) return { roots: deps.roots };
    try {
      const f = HM.readHostTeams(HM.hostFile(env, home));
      return { roots: HM.teamRoots(f.teams, HM.unitRoots(HM.unitDir(home))), ...(f.unreadable ? { unreadable: f.unreadable } : {}) };
    } catch (err) { return { roots: [], unreadable: firstLine(err) }; }
  };
  if (o.project && !same_(o.project, own)) {
    const r = servedBy(o.project, own, deps);
    return r.ok ? { roots: [path.resolve(o.project)] } : { refused: `${o.project} is not a product ${own} serves: ${r.why}` };
  }
  if (!o.all && !w.all) return { roots: [path.resolve(own)] };
  const h = host();
  const left = h.unreadable ? [`the host's team list could not be read (${h.unreadable}), so the products it names were not looked for`] : [];
  const roots = [...new Set(h.roots.map((r) => path.resolve(r)))].filter((r) => !same_(r, own));
  return { roots: [path.resolve(own), ...(o.all ? roots : roots.filter((r) => servedBy(r, own, deps).ok)).sort()], left };
}

// -> { code, out }. o: { record, store, project, all, includeSelf }; who: { root (the caller's own project), roleId, instance }
function ownerStop(o, who, deps = {}) {
  const Goal = require('./goal.js');
  const OW = require('./owner-words.js');
  const refuse = (why) => ({ code: 1, out: `goal.js: refused: ${why}.\nNothing was written or stopped.` });
  const w = OW.stopRecordFor(o.record, o.store, { verifyRecord: deps.verifyRecord });
  if (!w.ok) return refuse(`${w.why.replace(/\.$/, '')}${/AskUserQuestion/.test(w.why) ? '' : ". A stop needs the owner's own words, recorded: operator.js record --cite <in-id> --quote '<their words>' --statement 'stop'"}`);
  if (!Goal.STOP_WRITERS.includes(who.roleId)) return refuse('an owner stop order is carried out by the Chief of Staff or the host manager');
  const t = targetsOf(o, who.root, w, deps);
  if (t.refused) return refuse(t.refused);
  const out = [`The owner's words in ${o.record}: "${w.quote}" -> ${w.value}${t.roots.length > 1 ? `, ${t.roots.length} products` : ''}.`];
  const left = [...(t.left || [])];
  const summary = [];
  const pausedRoots = [];
  for (const l of left) out.push(`COULD NOT CHECK ${l}`);
  for (const root of t.roots) {
    const tag = `[${path.basename(root)}]`;
    const r = Goal.stopOnOwnerWords({ root, who: { ...who, root }, record: o.record, store: w.store, verifyRecord: deps.verifyRecord, now: deps.now, includeSelf: o.includeSelf });
    if (!r.ok) { out.push(`${tag} not paused: ${r.error}`); left.push(`${tag} not paused`); summary.push(`${tag} NOT paused, nothing stopped`); continue; }
    pausedRoots.push(root);
    out.push(`${tag} ${w.value}${r.already ? ' (already)' : ''} under ${o.record}: no role session or wake is started while it holds`);
    const s = stopProduct(root, { who, includeSelf: o.includeSelf, own: same_(root, who.root), deps });
    out.push(...s.lines.map((l) => `${tag} ${l}`));
    if (!s.asked.length && !s.left.length) out.push(`${tag} no role session or wake was running`);
    for (const l of s.left) { out.push(`${tag} COULD NOT STOP ${l}`); left.push(`${tag} ${l}`); }
    summary.push(`${tag} ${w.value}; ${s.lines.filter((l) => /^stopped/.test(l)).length} stopped, ${s.left.length} not confirmed stopped`);
  }
  out.push(...summary);
  const paused = pausedRoots.length > 0;
  out.push(left.length ? `NOT everything is stopped: ${left.length} thing${left.length === 1 ? '' : 's'} above still run${left.length === 1 ? 's' : ''}, could not be stopped or could not be checked.` : 'Everything asked for is stopped.');
  // the last line: what the owner is told about resuming, as it is for the products paused here (the role passes it on and words nothing of its own)
  if (paused) out.push(`${toldLine(w, pausedRoots, who.root, left.length)} ${resumeLine(pausedRoots, { freeText: (r) => freeTextOn(r) && !servedElsewhere(r, deps) })}`);
  return { code: left.length ? 1 : 0, out: out.join('\n') };
}

// what was done and why, for the owner, before the way back
function toldLine(w, roots, own, left) {
  const which = roots.length === 1 && same_(roots[0], own) ? 'The team is' : `${roots.map((r) => path.basename(r)).join(', ')} ${roots.length > 1 ? 'are' : 'is'}`;
  return `${which} ${w.value} because you wrote "${require('./owner-words.js').shorten(w.quote, 120)}"${left ? ', but not everything is down yet' : ''}.`;
}

// How a resume really happens, said as it is for these products (lib/goal.js recordProblem and resolve):
//   - the owner's Yes in the question box goal.js words lifts the pause (goal.js ask pause off, then goal.js set
//     pause off --record), on every team;
//   - where team.json sets goal.free_text true, his typed words to resume lift it as well, once recorded and
//     read as that instruction by the typed judge (the same goal.js set pause off --record), so the sentence
//     never says "only" the click there;
//   - the pause is read from the record of the stop order each time: one that is revoked or no longer verifies
//     stops holding, with no click. So "nothing starts before the click" is not said: nothing starts while it holds.
//   - a product another project's Chief of Staff serves takes the Yes alone (goal.js ask pause off --project).
// Each product has its own question box.
// roots: the products paused; none given says it for a team with typed goal changes off (RESUME_LINE).
function resumeLine(roots = [], { freeText = freeTextOn } = {}) {
  const typed = roots.filter((r) => freeText(r));
  const where = !typed.length ? null : typed.length === roots.length ? (roots.length === 1 ? 'on this team' : 'for these products') : `for ${typed.map((r) => path.basename(r)).join(', ')}`;
  const box = roots.length > 1 ? 'one question box for each product, and a product\'s pause lifts when you click Yes in its box' : 'one question box, and the pause lifts when you click Yes in it';
  return `To resume, tell me to resume: I will then show you ${box}${where ? `; ${where} your typed words to resume lift it too, once the typed judge confirms them` : ''}. Nothing starts again while the pause holds, and it holds until then.`;
}
// whether the team at root takes the owner's typed words for a goal change (lib/goal.js: team.json goal.free_text)
const freeTextOn = (root) => require('./goal.js').freeTextOn(root);
const servedElsewhere = (root, deps) => { try { return committedTeam(root, deps).roles.some((r) => r.served_by && require('./manifest.js').canonicalRoleId(r.id) === 'chief-of-staff'); } catch (err) { return false; } };
const RESUME_LINE = resumeLine();

module.exports = { ownerStop, stopProduct, targetsOf, servedBy, committedTeam, RESUME_LINE, resumeLine };
