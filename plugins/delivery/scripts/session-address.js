#!/usr/bin/env node
// scripts/session-address.js — who a role is, as `SendMessage` can reach it now. Read only.
//   session-address.js <role|instance|instance@team> [--project <root>] [--json]
//
// A role session is named <instance>@<team> when the plugin starts it, but Claude Code names a session
// by what started it: `claude remote-control --name X --spawn same-dir` (the Chief of Staff's unit, a
// team-revive start) names its environment X and starts the session in it with no name, so the session is
// listed under a name Claude Code derives from the directory ("chief-of-staff-7f"), and a restart of the
// unit derives another. A name remembered from before the restart then reaches nobody ("No agent named
// ... is reachable"). The role's directory does not change: this reads the open sessions (claude agents
// --json) and says which one runs in it, by the name ListAgents shows, or by its socket (uds:<path>) when
// that name holds an "@", which SendMessage refuses. Run it before a send, never send to a remembered name.
// Exit codes: 0 a session found; 1 none runs now or the sessions cannot be read; 2 usage.
const fs = require('fs');
const path = require('path');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = 'usage: session-address.js <role|instance|instance@team> [--project <root>] [--json]';

function parse(argv) {
  const o = { _: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--project') { if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a value`); o.project = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else o._.push(a);
  }
  return o;
}

// -> { instance, sessions: [{ name, to, status, pid, sessionId, cwd }] } | { error } | { unknown, names }
// live: `claude agents --json`'s list (null: unreadable); socketOf(pid): the session's socket path
function resolve(root, team, want, { live, roster = {}, socketOf = require('./lib/session-message.js').socketOf } = {}) {
  const IB = require('./lib/inbox.js');
  const OS = require('./lib/one-session.js');
  const r = IB.resolveTarget(team, want);
  if (r.unknown) return { unknown: true, names: r.names };
  const e = roster[r.to] || {};
  const roleDir = e.role_dir || path.join(root, '..', `${team.project}-team`, r.to);
  const mine = OS.liveOf(r.to, { roleDir, live, prefix: team.prefix });
  if (mine === null) return { error: 'the open sessions could not be read (`claude agents --json` failed), so which session runs is not known' };
  const sessions = mine.map((s) => {
    const name = s.name ? String(s.name) : '';
    const sock = socketOf(s.pid);
    return { name: name || null, uds: sock ? `uds:${sock}` : null, to: name && !name.includes('@') ? name : sock ? `uds:${sock}` : null, status: s.status || null, pid: s.pid || null, sessionId: s.sessionId || null, cwd: s.cwd || null };
  });
  // two sessions in one role directory: the roster's own session when it names one of them, else none is chosen
  let chosen = null;
  if (sessions.length > 1) {
    const own = sessions.filter((x) => x.sessionId && (e.session_id === x.sessionId || e.remote_session_id === x.sessionId));
    if (own.length === 1) chosen = own[0];
    return { instance: r.to, sessions, ...(chosen ? { chosen } : { ambiguous: true }) };
  }
  return { instance: r.to, sessions, chosen: sessions[0] || null };
}

function lines(res, want) {
  if (res.error) return [`Unreadable: ${res.error}.`];
  if (res.unknown) return [`No role "${want}" on this team (instances: ${res.names.join(', ')}).`];
  if (!res.sessions.length) return [`No session of ${res.instance} runs now, so a send to it finds nobody. If the answer to the send says the message is kept, the watchdog wakes ${res.instance} with it; if it says nothing of the kind, write what it needs as a note on its bead. The Chief of Staff starts it with team-revive.js start.`];
  const say = (s, lead) => (s.to ? `${res.instance}: ${lead}send to "${s.to}"${s.status ? ` (${s.status})` : ''}${s.uds && s.uds !== s.to ? `, or to ${s.uds}` : ''}.` : `${res.instance}: a session runs (pid ${s.pid || 'unknown'}) but it has no name and no socket to send to.`);
  if (res.ambiguous) return [`${res.instance} runs ${res.sessions.length} sessions in its directory (${res.sessions.map((s) => s.name || s.sessionId || `pid ${s.pid}`).join(', ')}) and none is the roster's own, so no address is given: one per role is the rule; team-revive.js check names it.`];
  const out = [say(res.chosen, res.sessions.length > 1 ? `of its ${res.sessions.length} sessions the roster's own: ` : '')];
  out.push('Use it as printed, in this turn: Claude Code names a restarted session again, so a name from an earlier turn may reach nobody.');
  return out;
}

// --project names another product's team. Which session asks is read from the processes above this command
// (lib/session-identity.js), never from its environment or directory: a role session asks for its own project, or
// for a product that its committed team.json says its project serves AND that this host knows (watchdog.js
// knownProduct: on the host's team list, or with a prepared team folder), the rule watchdog.js install follows.
// With no role session above, what the command's own environment and directory say can only refuse.
// procs (tests): the processes above this command; home: where the host's team list is read from.
function main(argv, { cwd = process.cwd(), env = process.env, procs, live, who: given, roster, home: givenHome } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `session-address.js: ${err.message}\n${USAGE}` }; }
  if (o._.length !== 1) return { code: 2, out: USAGE };
  // where whoAmI refuses (a session above whose role is not clear, or the processes unread while the command names
  // a role), this read-only command reads as from outside, and --project is refused below on the same identity
  let who = given;
  if (!given) { try { who = whoAmI({ cwd, env, project: o.project, procs }); } catch (err) { if (err.code !== require('./lib/gate-context.js').IDENTITY_REFUSED) throw err; who = require('./lib/gate-context.js').outsideWho({ cwd, env, project: o.project }); } }
  if (!given) {
    const SI = require('./lib/session-identity.js');
    const os = require('os');
    const id = SI.identify(procs ? { procs } : {});
    const real = (p) => { try { return fs.realpathSync(path.resolve(cwd, p)); } catch (err) { return path.resolve(cwd, p); } };
    // the product asked for, judged against the asking session's own project `own`: -> null | a refusal
    const other = (own, known) => {
      const target = real(o.project);
      if (target === real(own)) return null;
      const OSTOP = require('./lib/owner-stop.js');
      let ok = false;
      for (const mine of [real(own), path.resolve(own)]) { try { if (OSTOP.servedBy(target, mine).ok) ok = true; } catch (err) { /* not served */ } }
      if (!ok) return { code: 1, out: `session-address.js: ${target} is neither this session's project nor a product it serves.` };
      if (!require('./watchdog.js').knownProduct(target, { ...known, real })) return { code: 1, out: `session-address.js: ${target} is neither this session's project nor a product it serves: it names this project, but it is not a known product (not on this host's team list, and no prepared team folder points at it).` };
      let team = null;
      try { team = require('./lib/manifest.js').loadManifest(target).team; } catch (err) { return { code: 1, out: `session-address.js: the team.json of ${target} cannot be read.` }; }
      who = { ...who, root: target, team };
      return null;
    };
    if (id.kind === 'unclear' && o.project) return { code: 1, out: `session-address.js: --project is refused: ${id.why}.` };
    if (id.kind === 'role') {
      // the session's own project, whatever the command's directory or variables name
      who = SI.whoOf(id);
      if (o.project) {
        const t = SI.trustedEnv(id, env);
        const no = other(who.root, { env: t.env, home: givenHome || t.home || os.homedir() });
        if (no) return no;
      }
    } else {
      const said = SI.signs(cwd, env);
      if (said && o.project && id.kind === 'unknown') return { code: 1, out: `session-address.js: --project is refused: ${said}, and whether a role session runs this command cannot be read (${id.why}). A role is never taken from a command's environment or directory.` };
      // inside a role directory whoAmI takes the project from the marker, so --project is resolved here
      const mark = require('./lib/gate-context.js').sessionMarker(cwd, env);
      if (mark && mark.unreadable) return { code: 1, out: `session-address.js: the role marker ${mark.unreadable} cannot be read.` };
      if (mark && mark.disagrees && o.project) return { code: 1, out: `session-address.js: --project is refused: ${mark.disagrees}.` };
      if (mark && o.project) {
        // the marker's project, whether or not DELIVERY_ROLE makes it valid
        who = { ...who, root: mark.marker.project_root || who.root };
        const no = other(who.root, { env, home: givenHome || os.homedir() });
        if (no) return no;
      }
    }
  }
  if (!who.root || !who.team) return { code: 2, out: 'session-address.js: no project found; pass --project <root>' };
  // a role retired in team.json runs no session: who answers for it is found instead (lib/inbox.js standIn), a served
  // product's Chief of Staff in the project that serves it, by the product's committed team.json only
  let want = o._[0];
  let note = null;
  const st = require('./lib/inbox.js').standIn(who.team, want);
  if (st && st.to) { note = `${require('./lib/inbox.js').retiredWord(st)}.`; want = st.to; } else if (st && st.served) {
    const ok = require('./lib/owner-stop.js').servedBy(who.root, st.served);
    let there = null;
    try { there = ok.ok ? require('./lib/manifest.js').loadManifest(st.served).team : null; } catch (err) { there = null; }
    if (!there) return { code: 1, out: `session-address.js: ${st.instance} is retired and served by ${st.served}, ${ok.ok ? 'whose team.json cannot be read' : `but ${ok.why}`}.` };
    note = `${require('./lib/inbox.js').retiredWord(st)}.`;
    who = { ...who, root: st.served, team: there };
    want = 'chief-of-staff';
    roster = undefined;
  } else if (st) return { code: 1, out: `${st.instance} is retired, and no live role of this team answers for it.` };
  let liveList = live;
  if (liveList === undefined) liveList = require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  let ro = roster;
  if (ro === undefined) { try { ro = require('./lib/roster.js').readRoster(who.root).instances || {}; } catch (err) { ro = {}; } }
  const res = resolve(who.root, who.team, want, { live: liveList, roster: ro });
  const found = Boolean(res.chosen && res.chosen.to);
  return { code: found ? 0 : 1, out: o.json ? JSON.stringify({ ...res, ...(note ? { note } : {}) }, null, 2) : [...(note ? [note] : []), ...lines(res, want)].join('\n') };
}

module.exports = { resolve, lines, main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2), { procs: require('./lib/session-identity.js').realProcs() }); } catch (err) { r = { code: 2, out: `session-address.js: ${err.message}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
