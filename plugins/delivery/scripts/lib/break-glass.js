// scripts/lib/break-glass.js — the owner names one action on one role (start, stop or restart), by a typed sentence or
// one tap, in any chat of theirs on this machine; the automatic job (watchdog.js run) checks those words again itself,
// does that one thing and records it. The power is in the owner's words, never in the session that carries them, so it
// works while the Chief of Staff is down. Only the caps on starts give way, for the named role; the owner's pause, the
// plugin version, the limit on sessions and everything else a start asks stay as they are. The two requests about the whole
// machine (go back to a version that worked, install the newest) are lib/go-back.js's, on the same words and record.
//
// What a session hands over is a pointer (action, role, project, its process), never a proof: judge() reads the
// session's own transcript, once in the session for a quick answer and again in the job, where it counts.
// The way a session was started is read too, and one a program drives is refused; that is a check of the start, not a
// proof of whose hand is at the keyboard.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const M = require('./manifest.js');
const SI = require('./session-identity.js');
const HM = require('./host-manager.js');
const { title, q } = require('./look.js');

const HOUR = 3600e3;
const TRIES = 3;
const ACTIONS = { start: 'started', stop: 'stopped', restart: 'restarted' };
const ACTORS = ['chief-of-staff', 'product-manager', 'host-manager'];
const REQUESTS = path.join('.delivery', 'watchdog', 'break-glass');
const IDLE = 'send it as a new message while this session is idle';
const first = (e) => String((e && e.message) || e).trim().split('\n')[0].slice(0, 200);
// room for a reason with two long folder names and the command that fixes it, which stands last
const LINE = 1000;
const short = (x, n) => (x.length <= n ? x : `${x.slice(0, n - 3).trimEnd()}...`);
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const at = (d) => (d.now ? Date.parse(d.now) : Date.now());
const hm = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const homeOf = (d) => d.home || os.homedir();
const envOf = (d) => d.env || process.env;

// ---- the record: one chained file on the machine, outside every project ----
// (d.ledger: the one being written to take a damaged one's place)
const ledgerFile = (d) => d.ledger || path.join(HM.stateHome(envOf(d), homeOf(d)), 'delivery', 'break-glass', 'ledger.ndjson');
// what the owner reads of a damaged one, with the way out (lib/go-back.js renewed)
const DAMAGED = 'the record of break glass is damaged. The owner says "install the newest" and answers the question box to put that right';
// Every opening with what became of it, up to where the record is whole; damaged: that it is not whole to the end, broken:
// where, and rest: the rows that can still be read after that. A torn last line is what a crash leaves, and the next write sets it
// aside. Throws when the file cannot be read.
function record(d) {
  const file = ledgerFile(d);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return { list: [], rest: [], renewed: null }; throw Object.assign(new Error(`the record of break glass cannot be read (${err.code || first(err)}: ${file})`), { unread: true }); }
  const lines = text.split('\n').filter((l) => l.trim());
  const v = require('./chain.js').verifyChain(file);
  const all = new Map();
  let renewed = null;
  for (const l of lines.slice(0, v.count)) {
    const r = JSON.parse(l);
    const o = all.get(r.id);
    if (r.type === 'renewed') renewed = r;
    else if (r.type === 'open') all.set(r.id, { ...r, tries: 1, trying: r.job, last: null, how: null, done: false, closed: false });
    else if (o && r.type === 'try') Object.assign(o, { tries: r.try, trying: r.job });
    // a later try that learned nothing of the role, or found it as the try before had left it, takes nothing back
    else if (o && ['done', 'refused'].includes(r.type)) Object.assign(o, { trying: null, last: r, done: r.type === 'done', how: r.type !== 'done' && o.how && (!r.after || (r.how === 'stayed_down' && o.how === 'left_down')) ? o.how : r.how });
    else if (o && r.type === 'close') o.closed = true;
  }
  const rest = lines.slice(v.count).flatMap((l) => { try { return [JSON.parse(l) || {}]; } catch (err) { return []; } });
  return { list: [...all.values()], rest, renewed, damaged: !v.ok && v.count < lines.length - 1 ? DAMAGED : null, broken: v.error || null };
}
function openings(d) {
  const r = record(d);
  if (r.damaged) throw new Error(r.damaged);
  return r.list;
}
// when an opening's hour is over; of one that carries no such date, an hour after it was written
const endOf = (o) => Date.parse(o.ends) || Date.parse(o.at) + HOUR;
const spent = (o, now) => o.done || o.closed || o.tries >= TRIES || !(now < endOf(o));
// The time that words must be later than: the last of `rows`, in the order they were written. mark: one after that has a
// date that is none, or is ahead of the clock. Nothing can be compared with it, so only a question that names the mark
// is asked: no answer from before those rows can have it.
function latest(rows, now) {
  let since = 0;
  let off = [];
  for (const { id, at: t } of rows) { if (Date.parse(t) - now < 60e3) { since = Math.max(since, Date.parse(t)); off = []; } else off.push([id, t]); }
  return { since, mark: off.length ? crypto.createHash('sha256').update(JSON.stringify(off)).digest('hex').slice(0, 8) : null };
}
const NO_DATE = 'the date of what was last done here cannot be used (there is none, or it is ahead of the clock), and then only an answer to this question counts';
const noDate = (mark) => (mark ? ` The date of what was last done here cannot be used, so only an answer to this question counts [${mark}].` : '');
const append = (d, row) => require('./chain.js').appendEntry(ledgerFile(d), row);

// Why a role is kept down: the owner stopped it by break glass, and that holds until the hour ends or until a later
// start by break glass. In a damaged record every stop that can still be read holds, and only what stands before the
// damage lifts one (look.js names the damage). Null when nothing holds it, or when the file cannot be read.
function stoppedUntil(root, instance, d = {}) {
  let hold = null;
  try {
    const r = record(d);
    for (const o of [...r.list, ...r.rest]) {
      if (o.role !== instance || typeof o.project !== 'string' || real(o.project) !== real(root)) continue;
      if (o.action === 'stop') hold = Math.max(hold, Date.parse(o.ends) || 0); else if (o.done) hold = null;
    }
  } catch (err) { return null; }
  return hold && at(d) < hold ? `the owner stopped it by break glass, and it stays down until ${hm(hold)}` : null;
}

// ---- the words ----
// what a role may be called: "the Builder" only where the team has one
function namesOf(team, instance) {
  const all = M.expandInstances(team).filter((x) => !x.role.retired);
  const id = M.canonicalRoleId((all.find((x) => x.instance === instance) || { role: {} }).role.id);
  return [...(all.filter((x) => M.canonicalRoleId(x.role.id) === id).length === 1 ? [title(id), id] : []), title(instance), instance];
}
const sentence = (action, team, instance, root) => `Break glass: ${action} the ${namesOf(team, instance)[0]} of ${team.project || path.basename(root)}`;
// The whole message must be the sentence: anything more, less or different is not it, and the box is shown instead.
function saysIt(text, action, roles, projects) {
  const any = (l) => `(?:${l.map((x) => String(x).replace(/[^A-Za-z0-9 ]/g, '\\$&')).join('|')})`;
  return new RegExp(`^(?:(?:please|yes|ok|okay)[,.:]? )*break (?:the )?glass[:,.]? ${action} (?:the )?${any(roles)} (?:of|for|in) ${any(projects)}(?:,? (?:now|please))*[.!]?$`, 'i').test(String(text).trim());
}
const place = (root, d) => { const h = homeOf(d); return root.startsWith(`${h}/`) ? `~${root.slice(h.length)}` : root; };
const HOW = { start: ', once, within the hour, past the limits on starts?', stop: ' now? It is cut off in what it does, and stays down until the hour ends.', restart: ', once, within the hour, past the limits on starts? It is cut off in what it does.' };
function question({ action, team, instance, root, why, mark }, d) {
  return `Break glass: ${action} the ${title(instance)} (${instance}) of ${team.project} (${place(root, d)})${HOW[action]}${noDate(mark)} The session's reason: ${why}`;
}
const isBox = (text) => require('./go-back.js').isBox(text) || Object.keys(HOW).some((a) => String(text).startsWith(`Break glass: ${a} the `) && String(text).includes(`)${HOW[a]} `) && String(text).includes(" The session's reason: "));

// ---- the session ----
const words = (p) => { const a = Array.isArray(p.argv) ? p.argv.map(String) : []; return a.length === 1 ? a[0].split(/\s+/) : a; };
const isServer = (p) => { const w = p && SI.isSession(p) ? words(p) : []; return w[/^(?:node|nodejs|bun)$/.test(path.basename(w[0] || '')) ? 2 : 1] === 'remote-control'; };
// the Claude sessions from process `pid` upwards; a server or the background service holds sessions and is none
function sessionsFrom(procs, pid) {
  const out = [];
  for (let n = 0, p = procs.read(pid); p && n < 64; n++, p = procs.read(p.ppid)) if (SI.isSession(p) && !SI.isService(p) && !isServer(p)) out.push(p);
  return out;
}
// Whether a program, not a person, is at the other end, as far as the way it was started shows. Remote Control hands
// its sessions to the owner's app, and its own server is their parent.
function driven(procs, p) {
  if (!Array.isArray(p.argv) || !p.argv.length) return 'how it was started cannot be read';
  const w = words(p).slice(1);
  const flag = (re) => w.some((x) => re.test(x.split('=')[0]));
  if (flag(/^--permission-prompt-tool$/)) return 'its questions are answered by a program';
  if (isServer(procs.read(p.ppid))) return null;
  if (flag(/^(?:--print|-[A-Za-z]*p)$/)) return 'it is a run a program started, with nobody at it';
  return flag(/^--(?:input-format|sdk-url)$/) ? 'its messages come from a program' : null;
}
// field 22 of /proc/<pid>/stat, so that a number the system gave to another program since is not taken for the session
const startOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^[\s\S]*\) /, '').split(' ')[19]; } catch (err) { return null; } };
// -> { pid, id, role, file } or { refused }
function sessionAt(pid, d) {
  const no = (why) => ({ refused: `this session may not carry it: ${why}` });
  const procs = d.procs || SI.realProcs();
  const self = Number.isInteger(pid) && pid > 1 ? procs.read(pid) : null;
  if (!self || !SI.isSession(self)) return { refused: 'the session that asked is no longer open' };
  // read as a command of that session is
  const id = SI.identify({ procs: { ...procs, self: -1, read: (p) => (p === -1 ? { ...self, pid: -1, ppid: pid, sid: -1 } : procs.read(p)), cgroup: (p) => procs.cgroup(p === -1 ? pid : p) } });
  if (!['role', 'plain'].includes(id.kind)) return no(id.why || 'what it is cannot be read');
  if (sessionsFrom(procs, pid).length !== 1) return no('another Claude session started it');
  if (id.kind === 'role' && !ACTORS.includes(id.roleId)) return no(`it is the ${title(id.instance)}'s. The Chief of Staff's, the Product Manager's, the host manager's and any session without a role may`);
  const by = driven(procs, self);
  if (by) return no(`${by}. The owner says it in a terminal chat, or in the Claude app through Remote Control`);
  const config = require('./team-revive.js').configDirOf(envOf(d), homeOf(d));
  let j;
  try { j = JSON.parse(fs.readFileSync(path.join(config, 'sessions', `${pid}.json`), 'utf8')); } catch (err) { return no(`which conversation it holds cannot be read (${first(err)})`); }
  const began = (d.startOf || startOf)(pid);
  if (!j || j.pid !== pid || (began && String(j.procStart) !== began)) return no('the record of its conversation belongs to another program');
  const file = require('./transcript.js').ownTranscript({ CLAUDE_CODE_SESSION_ID: j.sessionId, CLAUDE_CONFIG_DIR: config });
  return file ? { pid, id: j.sessionId, name: j.name || null, role: id.kind === 'role' ? id.instance : null, file } : no('its conversation is not kept on this machine');
}

// the projects of this machine; where the list is gone or damaged, its kept copies
function projects(d) {
  const file = HM.hostFile(envOf(d), homeOf(d));
  const list = HM.readHostTeams(file).teams;
  return HM.teamRoots(list.length ? list : HM.hostTeamBackups(file).flatMap((b) => b.teams), HM.unitRoots(HM.unitDir(homeOf(d))));
}
const teamAt = (root) => { try { const { team } = M.loadManifest(root); return team && Array.isArray(team.roles) ? team : null; } catch (err) { return null; } };

// ---- the one judgement ----
// -> { ok, team, root, instance, session, proof } | { refused } | { box: question, why } (no words that count: ask)
function judge(r, d = {}) {
  if (!r || !Object.hasOwn(ACTIONS, r.action) || typeof r.role !== 'string' || typeof r.project !== 'string' || !path.isAbsolute(r.project) || typeof r.why !== 'string') return { refused: 'the request is not complete' };
  const session = sessionAt(r.pid, d);
  if (session.refused) return session;
  const roots = projects(d);
  const root = roots.find((x) => real(x) === real(r.project));
  if (!root) return { refused: `${r.project} is not a project of a team on this machine` };
  const team = teamAt(root);
  if (!team) return { refused: 'the file that says who is on the team cannot be read' };
  const instance = M.canonicalRoleId(r.role);
  const R = require('./team-revive.js');
  const no = require('../team-revive.js').namedProblem(team, instance, R.hostOf(envOf(d), d.hostname || os.hostname()));
  if (no) return { refused: no };
  const pause = r.action === 'stop' ? null : require('./goal.js').mergePause(root, {});
  if (pause) return { refused: `${pause}, and break glass does not lift it` };
  const mine = { team, root, instance, session };
  // two projects of one name: the sentence does not say which
  const names = (x, t) => [t && t.project, path.basename(x)].filter(Boolean).map((n) => n.toLowerCase());
  const own = names(root, team);
  const twin = roots.some((x) => x !== root && names(x, teamAt(x)).some((n) => own.includes(n)));
  // words from before a damaged record was begun anew may have been used already: what it held is not all known
  let since = { since: 0, mark: null };
  try { const { damaged, renewed } = record(d); if (damaged) return { refused: damaged }; if (renewed) since = latest([renewed], at(d)); } catch (err) { return { refused: first(err) }; }
  // a further try is one of an opening made in this record, not of a stop that was carried over into it
  const again = (key) => openings(d).some((o) => o.words_key === key && !o.carried);
  return spoken(session, [{ mine, box: question({ ...r, ...mine, why: plainWhy(r.why), mark: since.mark }, d), says: (text) => saysIt(text, r.action, namesOf(team, instance), own), undated: since.mark && NO_DATE, boxOnly: twin && 'two projects here have that name' }], d, () => openings(d), (key) => (again(key) ? 0 : since.since));
}
const plainWhy = (why) => short(why.replace(/\s+/g, ' ').trim(), 200);
// Whether the owner's latest message in the session is a yes to one of `options`: { mine, box: its question, says(text): the
// sentence typed, boxOnly: why the sentence is not enough, undated: the same, for want of a date to compare with }. rows: the openings on record. since: words up to that time
// do not count, but for a further try of the opening they were first used for.
function spoken(session, options, d, rows, since = () => 0) {
  const now = at(d);
  const T = require('./transcript.js');
  const { inputs } = T.readHumanInputs(session.file);
  // typed words in a background session bring the box; a tap counts there as anywhere
  const background = inputs.some((i) => i.background || i.how === 'background');
  const last = inputs.filter((i) => i.source === 'human').pop();
  const a = last && last.asked;
  const yes = (o) => Boolean(a) && !require('./confirmation.js').unread(a) && a.question === o.box && a.answer === 'Yes' && !a.multi_select && String(a.choices) === 'Yes,No';
  const chosen = (last && options.find((o) => o.says(last.text) || yes(o))) || options[0];
  const { mine, box } = chosen;
  const ask = (why) => ({ ...mine, box, why, typed: !background && !chosen.boxOnly && !chosen.undated });
  if (!last) return ask('the owner has said nothing in this chat');
  const says = chosen.says(last.text);
  if (!says && !yes(chosen)) return ask(`the owner's latest message in this chat is not these words${chosen.undated ? `; ${chosen.undated}` : ''}`);
  if (says && chosen.undated) return ask(chosen.undated);
  if (says && chosen.boxOnly) return ask(chosen.boxOnly);
  if (says && (last.background || (background && last.how === 'mid_turn'))) return ask('this session runs in the background, and there the owner answers the box');
  if (says && last.how === 'mid_turn') return ask(`the owner's words came while this session was at work, and then nothing shows that a person typed them. Or the owner may ${IDLE}`);
  if (!last.by_person || (says && last.how !== 'typed')) return ask('nothing shows that a person typed those words');
  const said = Date.parse(last.timestamp);
  const born = Date.parse(T.startedAt(session.file));
  if (!(said >= born)) return ask("the owner's words were said in an earlier conversation");
  if (!(now - said < HOUR && said - now < 60e3)) return ask("the owner's words are more than an hour old");
  const key = crypto.createHash('sha256').update(JSON.stringify([last.timestamp, last.text, a ? a.question : null])).digest('hex');
  let used;
  try { used = rows().find((o) => o.words_key === key); } catch (err) { return { refused: first(err) }; }
  if (used && spent(used, now)) return ask("the owner's words were used already");
  if (!(said > since(key))) return ask("the owner's words are older than what was last done on this machine");
  return { ok: true, ...mine, proof: { by: a ? 'box' : 'typed', quote: a ? `${a.question} ${a.answer}` : last.text, said_at: last.timestamp, words_key: key } };
}
// j.target: a request about the whole machine, which names a version and no role; j.from: what it ran before
const sameAct = (o, action, j) => o.action === action && (j.target ? Boolean(o.target) && o.target.version === j.target.version : o.role === j.instance && real(o.project || '') === real(j.root));

// ---- the job's side ----
// The opening is written before anything is changed, under the record's own lock: of two requests on the same words one
// goes on. { id, ends, try } or { refused }. A try whose job died is over; its number still counts.
function open(j, r, d) {
  const now = at(d);
  const alive = d.alive || ((pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } });
  let out;
  append(d, () => {
    const o = openings(d).find((x) => x.words_key === j.proof.words_key);
    if (o && (spent(o, now) || !sameAct(o, r.action, j))) { out = { refused: "the owner's words were used already" }; return null; }
    if (o && o.trying && alive(o.trying)) { out = { refused: 'the same request is being done now' }; return null; }
    const job = process.pid;
    out = o ? { id: o.id, ends: o.ends, try: o.tries + 1 } : { id: `bg-${crypto.randomBytes(4).toString('hex')}`, ends: new Date(Date.parse(j.proof.said_at) + HOUR).toISOString(), try: 1 };
    if (o) return { type: 'try', id: o.id, try: out.try, at: new Date(now).toISOString(), job };
    return { type: 'open', id: out.id, at: new Date(now).toISOString(), ends: out.ends, action: r.action, ...(j.target ? { target: j.target, ...(j.from ? { from: j.from } : {}) } : { role: j.instance, name: title(j.instance), project: j.root, team: j.team.project || null }), why: short(r.why, 200), ...j.proof, session: j.session.id, session_role: j.session.role, version: require('./plugin-version.js').runningVersion(), job };
  });
  return out;
}

// How a try can end: what the owner reads first (who: "the Builder of garden"), and what told() adds in status, the
// briefing and look. The record keeps the name, so all of them say the same.
const ENDS = {
  done: [(who, a) => `${title(ACTIONS[a])}: ${who}`, ''],
  unseen: [(who, a) => `${title(ACTIONS[a])}: ${who}`, ', and whether it still ran a minute later could not be read'],
  was_down: [(who) => `Down already: ${who} did not run`, ', which was down already'],
  in_vain: [(who, a) => `Not ${ACTIONS[a]}: ${who}`, ', without success'],
  runs: [(who, a) => `Not ${ACTIONS[a]}: ${who}`, ', and it was running'],
  left_down: [(who) => `Down: ${who} was stopped and did not start again`, ', and left it down: it was stopped and did not start again'],
  stayed_down: [(who) => `Down: ${who} was not running, and did not start`, ', and it stayed down: it was not running, and did not start'],
  unclean: [(who) => `Down, but the stop did not end cleanly: ${who}`, ', and it went down, but the stop did not end cleanly'],
  runs_again: [(who) => `Stopped, but running again, started by something else: ${who}`, ', and it was stopped, but ran again, started by something else'],
  still_unknown: [(who) => `Not known whether ${who} still runs`, ', and whether it still runs is not known'],
  came_unknown: [(who) => `Not known whether ${who} came up`, ', and whether it came up is not known'],
};
// a restart of a role that was not running is a start
const verb = (action, before) => (action === 'restart' && before !== 'running' ? 'start' : action);

// -> { how (ENDS), done, why, lines, before, after }: the one action, by the code that starts and stops roles every
// day. before and after: running, down or unknown; after is null where nothing new was learned of the role. Each end
// that is not clean is judged by a new look at the role, never by which step failed.
function act(action, { root, team, instance }, d) {
  const R = require('./team-revive.js');
  const TR = require('../team-revive.js');
  const HC = require('./host-capacity.js');
  const env = envOf(d);
  const given = d.revive || {};
  const exec = d.exec || ((c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }));
  const live = () => (typeof d.live === 'function' ? d.live() : d.live !== undefined ? d.live : require('../watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  // whether the look a minute after a start gave an answer (team-revive.js unitSettleOf gives none when systemd does not)
  let seen = true;
  const settle = given.unitSettle || TR.unitSettleOf(exec, d.sleep);
  const unitSettle = (unit) => { seen = false; const up = settle(unit); seen = up === true; return up; };
  // whether a process was launched, or a unit asked to start
  let launched = false;
  const ops = TR.unitOps(root, { exec, now: d.now, sdFetch: d.sdFetch });
  const spawn = (...a) => { const pid = (given.spawn || TR.spawnRemote)(...a); launched = Boolean(pid); return pid; };
  const startUnit = (unit) => { launched = true; try { return (given.startUnit || ops.startUnit)(unit); } catch (err) { if (err && err.refused) launched = false; throw err; } };
  const base = (list) => ({ start: true, one: instance, pastCap: true, cwd: root, env, home: d.home, now: d.now, bd: { list: () => [] }, prs: [], live: list, relist: live, hostname: d.hostname, procs: d.procs, ...ops, settle: TR.settleStarts, ...given, spawn, startUnit, unitSettle });
  const sessions = (list) => require('./one-session.js').liveOf(instance, { roleDir: it.roleDir, live: list, prefix: team.prefix }).map((x) => x.sessionId || x.pid);
  // the role as it is now: { is: 'running' | 'down' | 'unknown', why, open: its sessions }, by them, its last server and its unit
  const look = () => {
    try {
      const list = live();
      if (!Array.isArray(list)) return { is: 'unknown', why: 'the open sessions could not be read' };
      let blind = false;
      const alive = (pid) => { const a = (given.alive || TR.serverAlive)(pid); blind = blind || a === null; return a; };
      const i = TR.revive(root, team, { ...base(list), dryRun: true, alive }).a.instances[0];
      if (i.running) return { is: 'running', open: sessions(list), why: `${i.running}${/still runs$/.test(i.running) ? '' : ' is open'}` };
      if (blind) return { is: 'unknown', why: 'the process list could not be read' };
      if (!i.unit) return { is: 'down' };
      let state;
      try { state = String(exec('systemctl', ['--user', 'is-active', i.unit]) || ''); } catch (err) { state = String((err && err.stdout) || ''); }
      state = state.trim().split('\n')[0];
      return /^(?:inactive|failed)$/.test(state) ? { is: 'down' } : { is: state === 'active' ? 'running' : 'unknown', why: /^[a-z]+$/.test(state) ? `its unit ${i.unit} is ${state}` : `the state of its unit ${i.unit} could not be read` };
    } catch (err) { return { is: 'unknown', why: first(err) }; }
  };

  // every check a start makes, with the role taken as not running
  const it = TR.revive(root, team, { ...base([]), dryRun: true, alive: () => false }).a.instances[0];
  const open_ = live();
  if (!it || !Array.isArray(open_)) return { how: 'in_vain', done: false, why: 'the open sessions could not be read', lines: [] };
  const mine = sessions(open_);
  const before = look().is;
  const end = (how, after, why, lines = []) => ({ how, done: ['done', 'unseen', 'was_down'].includes(how), why: why || null, lines: lines.map((l) => short(l, LINE)).slice(0, 12), before, after });

  // the stop: { ok, now, why, lines }; ok only where nothing is left to say and the role is seen down
  const stop = () => {
    let s;
    try { s = require('./owner-stop.js').stopProduct(root, { who: {}, includeSelf: true, only: instance, deps: { env, home: d.home, hostname: d.hostname, exec, live, ...d.stop } }); } catch (err) { s = { lines: [], left: [`the stop broke off: ${first(err)}`] }; }
    const now = look();
    // what was there is gone, or nothing was, and a session of it is open: something else started it meanwhile
    const again = !s.left.length && (now.open || []).length > 0 && (mine.length ? 'runs_again' : before === 'down' ? 'runs' : null);
    return { ok: !s.left.length && now.is === 'down', now: now.is, again, why: s.left[0] || (again === 'runs' ? `something else started it meanwhile: ${now.why}` : now.why), lines: s.lines, all: [...s.lines, ...s.left] };
  };
  const start = () => {
    let r = null;
    let why;
    try { r = TR.revive(root, team, base(live())); } catch (err) { why = `the start broke off: ${first(err)}`; }
    const lines = r ? r.lines : [why];
    const s = (r && r.started[instance]) || null;
    if (s && !s.why && !s.failed && !s.fallbackHeld) return end(seen ? 'done' : 'unseen', seen ? 'running' : 'unknown', null, lines);
    const i = (r && r.a.instances[0]) || {};
    why = why || (s && (s.why || s.fallbackHeld)) || (s && s.failed ? (s.pid ? 'it ended within a minute of its start' : 'its program could not be launched') : null) || (i.running ? 'it runs already' : null) || i.skip || i.held || (r.a.locked ? 'another start is under way' : r.a.unreadable[0]) || 'the start did not go through';
    const now = look().is;
    // systemd refused that start before the program ran
    if (s && s.fallbackHeld) launched = false;
    // it broke off, and the role runs now and did not before: started
    if (!r && launched && now === 'running') return end('unseen', 'unknown', null, lines);
    // launched, and neither seen to end nor seen to run
    if (launched && (!r || now !== 'down')) return end('came_unknown', 'unknown', why, lines);
    if (now === 'unknown') return action === 'start' ? end('in_vain', null, why, lines) : end('still_unknown', now, why, lines);
    if (now === 'running') return end(action === 'restart' && before === 'running' ? 'runs_again' : 'runs', now, why, lines);
    return end(action === 'start' ? 'in_vain' : before === 'running' ? 'left_down' : 'stayed_down', now, why, lines);
  };

  if (action === 'start') return start();
  if (action === 'stop') {
    const s = stop();
    if (s.ok) return end(before !== 'running' && !s.lines.length ? 'was_down' : 'done', 'down', null, s.all);
    return end(s.again ? s.again : s.now === 'unknown' ? 'still_unknown' : s.now === 'down' && before !== 'down' ? 'unclean' : 'in_vain', s.now, s.why, s.all);
  }
  const count = HC.serversRunning({ ps: given.ps, cwdOf: given.cwdOf });
  const room = HC.check({ team, running: Number.isInteger(count.count) ? { count: count.count - HC.ownServers(count, { dir: it.roleDir, cwdOf: given.cwdOf }).length } : count, what: instance });
  // the start's own refusals, asked while the role still runs: which session or job this is, and another start at work
  const barred = () => {
    const by = TR.callerRefusal(process.cwd(), process.env) || TR.callerRefusal(root, env);
    if (by) return by;
    const lock = R.startLock(root);
    if (lock.held) return 'another start is under way';
    lock.release();
    return null;
  };
  const no = it.skip || it.held || barred() || (mine.length > 1 ? 'it runs twice, and one session must end first' : null) || (room.ok ? null : room.line) || (before === 'unknown' ? 'whether it runs could not be read' : null);
  if (no) return before === 'down' ? end('stayed_down', before, no) : end('in_vain', before === 'running' ? before : null, no);
  const s = stop();
  if (s.ok) return start();
  if (s.again) return end(s.again, s.now, s.why, s.all);
  if (s.now === 'running') return end('in_vain', s.now, `it could not be stopped: ${s.why}`, s.all);
  return end(s.now === 'unknown' ? 'still_unknown' : before === 'running' ? 'left_down' : 'stayed_down', s.now, `the stop did not end cleanly, so no start was made: ${s.why}`, s.all);
}

// What the owner reads, on a phone
function reply(action, j, o, r, now) {
  const lead = ENDS[r.how][0](`the ${title(j.instance)} of ${j.team.project || path.basename(j.root)}`, verb(action, r.done ? r.before : 'running'));
  const ends = Date.parse(o.ends);
  const over = now >= ends;
  if (r.done) return `${lead}, ${hm(now)}. ${action === 'stop' ? (over ? 'The hour of this yes is over, so it may be started again.' : `It stays down until ${hm(ends)}.`) : r.how === 'unseen' ? 'Whether it still runs a minute later could not be read.' : 'It still runs a minute later.'}`;
  const left = TRIES - o.try;
  const again = over ? ' The hour of this yes is over.' : left > 0 ? ` The yes stays good until ${hm(ends)}, or until the owner's next message here, for ${left} more ${left === 1 ? 'try' : 'tries'}.` : ' That was the last try on this yes.';
  const why = `${r.why.charAt(0).toUpperCase()}${r.why.slice(1).replace(/\.$/, '')}`;
  const kept = action === 'stop' && !over ? ` It is still kept from being started or woken until ${hm(ends)}.` : '';
  return `${lead}. ${short(why, LINE)}.${kept}${again}`;
}

function handle(r, d) {
  if (r && r.kind === 'machine') return require('./go-back.js').handle(r, d);
  const j = judge(r, d);
  if (j.refused || j.box) return { ok: false, text: `Not done: ${j.refused || `the automatic job looked again, and ${j.why}`}.` };
  let o;
  try { o = open(j, r, d); } catch (err) { return { ok: false, text: `Not done: the record of break glass could not be written, and without it nothing is done (${first(err)}).` }; }
  if (o.refused) return { ok: false, text: `Not done: ${o.refused}.` };
  let done;
  try { done = act(r.action, j, d); } catch (err) { done = { how: 'in_vain', done: false, why: first(err), lines: [] }; } // before any change: what changes something answers for itself
  const now = at(d);
  const text = reply(r.action, j, o, done, now);
  const extra = [];
  try { append(d, { type: done.done ? 'done' : 'refused', id: o.id, try: o.try, at: new Date(now).toISOString(), how: done.how, before: done.before || null, after: done.after || null, why: done.why, lines: done.lines }); } catch (err) { extra.push(`How it ended could not be recorded (${first(err)}).`); }
  // told to the Chief of Staff as well, which shows a use the owner did not ask for; quiet: it goes with its next wake,
  // and is itself no reason to wake or start anybody, since one yes touches only the role it names
  try {
    const home = M.servingProject(j.team) || j.root;
    require('./inbox.js').queue(home, { to: require('./watchdog.js').chiefOf(teamAt(home)), from: 'break glass (host job)', quiet: true, summary: `break glass: ${r.action} ${j.instance}`, at: new Date(now).toISOString(), message: `Break glass was used in ${j.session.role ? `the session of ${j.session.role}` : `the session ${j.session.name || j.session.id}`}, on the owner's words "${j.proof.quote}". ${text} The owner was told there. If the owner says they did not ask for it, tell the host manager.` });
  } catch (err) { extra.push(`The Chief of Staff was not told (${first(err)}).`); }
  return { ok: done.done, text: [text, ...extra].join(' '), id: o.id };
}

// The requests waiting in this job's folder, oldest first, each taken before it is judged. -> lines for the job's log
function serve(root, d = {}) {
  const dir = path.join(root, REQUESTS);
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch (err) { return []; }
  const out = [];
  for (const n of names) {
    const file = path.join(dir, n);
    // an answer nobody fetched
    if (/\.answer$/.test(n)) { try { if (Date.now() - fs.statSync(file).mtimeMs > 24 * HOUR) fs.unlinkSync(file); } catch (err) { /* fetched now */ } continue; }
    if (!/^[0-9a-z-]+\.json$/.test(n)) continue;
    let r;
    try { const text = fs.readFileSync(file, 'utf8'); fs.unlinkSync(file); r = JSON.parse(text); } catch (err) { r = null; }
    let a;
    try { a = handle(r, d); } catch (err) { a = { ok: false, text: `Not done: ${first(err)}.` }; }
    out.push(`Break glass: ${a.text}`);
    try { put(file.replace(/json$/, 'answer'), a); } catch (err) { out.push(`Break glass: the answer could not be written (${first(err)})`); }
  }
  return out;
}
function put(file, value) { fs.writeFileSync(`${file}.tmp`, JSON.stringify(value)); fs.renameSync(`${file}.tmp`, file); }

// The job that answers: the project's own when it is active, else any other active one here. { root, later } (later: it
// is not started by a request, and takes it at its next pass) or null.
function servingJob(project, d) {
  const HMS = require('../host-manager.js');
  const exec = d.exec || ((c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }));
  const roots = projects(d);
  let later = null;
  for (const root of [...roots.filter((x) => real(x) === real(project)), ...roots.filter((x) => real(x) !== real(project))]) {
    const j = require('./watchdog.js').installedJob(root);
    if (j && j.kind !== 'systemd') later = later || { root, later: true };
    else if (j && HMS.readUnit(exec, HMS.jobUnits(root).path).running) return { root };
  }
  return later;
}

// one plain clause for status, the briefing and look, in the words of ENDS
function told(o) {
  if (o.target) return require('./go-back.js').told(o);
  const open_ = !o.done && (!o.last || o.trying);
  const how = Object.hasOwn(ENDS, o.how || '') ? o.how : o.done ? 'done' : 'in_vain';
  const did = how === 'was_down' ? 'asked to stop' : o.done ? ACTIONS[verb(o.action, o.last.before || 'running')] : `${open_ ? 'began' : 'tried'} to ${o.action}`;
  return `${did} the ${o.name || title(o.role)} of ${o.team || path.basename(o.project)} at ${hm(Date.parse(o.at))}${open_ ? ', and how it ended is not recorded yet' : ENDS[how][1]}`;
}

// what was opened since `since` for this project or one its Chief of Staff answers for; what was done to the whole
// machine is told in one project
function toldSince(root, since, d = {}) {
  return openings(d).filter((o) => Date.parse(o.at) >= since && (o.target ? ((require('./go-back.js').teller(d) || {}).root || root) === root : [o.project, M.servingProject(teamAt(o.project))].some((x) => x && real(x) === real(root)))).map(told);
}

module.exports = { open, record, latest, NO_DATE, noDate, spoken, plainWhy, projects, real, append, first, homeOf, envOf, short, place, toldSince, teamAt, HOUR, IDLE, REQUESTS, ACTIONS, judge, serve, servingJob, sessionsFrom, sessionAt, openings, spent, stoppedUntil, sentence, saysIt, namesOf, question, isBox, put, told, at, hm, ledgerFile, q };
