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
  if (!res.sessions.length) return [`No session of ${res.instance} runs now, so a message to it is not delivered. The Chief of Staff starts it with team-revive.js start; until then write what it needs as a note on its bead.`];
  const say = (s, lead) => (s.to ? `${res.instance}: ${lead}send to "${s.to}"${s.status ? ` (${s.status})` : ''}${s.uds && s.uds !== s.to ? `, or to ${s.uds}` : ''}.` : `${res.instance}: a session runs (pid ${s.pid || 'unknown'}) but it has no name and no socket to send to.`);
  if (res.ambiguous) return [`${res.instance} runs ${res.sessions.length} sessions in its directory (${res.sessions.map((s) => s.name || s.sessionId || `pid ${s.pid}`).join(', ')}) and none is the roster's own, so no address is given: one per role is the rule; team-revive.js check names it.`];
  const out = [say(res.chosen, res.sessions.length > 1 ? `of its ${res.sessions.length} sessions the roster's own: ` : '')];
  out.push('Use it as printed, in this turn: Claude Code names a restarted session again, so a name from an earlier turn may reach nobody.');
  return out;
}

function main(argv, { cwd = process.cwd(), env = process.env, live, who: given, roster } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `session-address.js: ${err.message}\n${USAGE}` }; }
  if (o._.length !== 1) return { code: 2, out: USAGE };
  let who = given || whoAmI({ cwd, env, project: o.project });
  // inside a role session whoAmI takes the project from the marker, so --project is resolved here, and only
  // for the session's own project or a product its committed team.json says it serves
  const mark = given ? null : require('./lib/gate-context.js').sessionMarker(cwd, env);
  if (mark && mark.unreadable) return { code: 1, out: `session-address.js: the role marker ${mark.unreadable} cannot be read.` };
  if (mark && mark.disagrees && o.project) return { code: 1, out: `session-address.js: --project is refused: ${mark.disagrees}.` };
  if (mark && o.project) {
    // the marker's project, whether or not DELIVERY_ROLE makes it valid
    who = { ...who, root: mark.marker.project_root || who.root };
    const real = (p) => { try { return fs.realpathSync(path.resolve(cwd, p)); } catch (err) { return path.resolve(cwd, p); } };
    const target = real(o.project);
    if (target !== real(who.root)) {
      const OSTOP = require('./lib/owner-stop.js');
      let ok = false;
      for (const mine of [real(who.root), path.resolve(who.root)]) { try { if (OSTOP.servedBy(target, mine).ok) ok = true; } catch (err) { /* not served */ } }
      if (!ok) return { code: 1, out: `session-address.js: ${target} is neither this session's project nor a product it serves.` };
      let team = null;
      try { team = require('./lib/manifest.js').loadManifest(target).team; } catch (err) { return { code: 1, out: `session-address.js: the team.json of ${target} cannot be read.` }; }
      who = { ...who, root: target, team };
    }
  }
  if (!who.root || !who.team) return { code: 2, out: 'session-address.js: no project found; pass --project <root>' };
  let liveList = live;
  if (liveList === undefined) liveList = require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  let ro = roster;
  if (ro === undefined) { try { ro = require('./lib/roster.js').readRoster(who.root).instances || {}; } catch (err) { ro = {}; } }
  const res = resolve(who.root, who.team, o._[0], { live: liveList, roster: ro });
  const found = Boolean(res.chosen && res.chosen.to);
  return { code: found ? 0 : 1, out: o.json ? JSON.stringify(res, null, 2) : lines(res, o._[0]).join('\n') };
}

module.exports = { resolve, lines, main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `session-address.js: ${err.message}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
