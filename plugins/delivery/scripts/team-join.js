#!/usr/bin/env node
// scripts/team-join.js register -- a role session records itself on the team roster.
//
// Why a command and not a hook: since 0.44.0 the plugin registers no hook (hooks/hooks.json holds only the
// ledger recorder), so nothing writes .delivery/team/roster.json for a session that starts. The role
// session runs this itself at its first step (skills/team, step 4) and then reads `team-status.js`, where
// its row shows `live` while it runs and last_seen is within the staleness window. It writes only the running
// session's own entry, through lib/roster.js and its lock, and changes nothing from a directory that is
// not a role directory. Running it again only moves last_seen and the session id (and is the cheap way for a long session to refresh them).
const fs = require('fs');
const path = require('path');
const { expandInstances } = require('./lib/manifest.js');
const { registerInstance, recordFork } = require('./lib/roster.js');
const PV = require('./lib/plugin-version.js');
const { ownTranscript } = require('./lib/transcript.js');

function fail(msg, code = 1) {
  console.error(`team-join: ${msg}`);
  process.exit(code);
}

// Which role this session is, read from the processes above the command (lib/session-identity.js): the role folder
// of the Claude Code session that runs it, never the command's own directory or DELIVERY_ROLE_DIR, which a command
// sets (`cd <the Chief of Staff's folder> && DELIVERY_ROLE= team-join.js register` from a builder's session would
// put the builder's session on the roster as the Chief of Staff's, and the watchdog would wake that session for it).
// -> { dir, marker }; refuses (fail) when no role session runs it, or which one cannot be established.
function sessionMarker(cwd, env, { procs } = {}) {
  const SI = require('./lib/session-identity.js');
  const id = SI.identify(procs ? { procs } : {});
  const j = SI.judge(id, cwd, env);
  if (j.refused) fail(`which role session runs this command cannot be established (${j.refused}); nothing was registered`);
  if (!j.role) fail(`no role session runs this command (${j.said ? `${j.said}, which names no session: ` : ''}a role session is a Claude Code session started in its role folder, and ${cwd} is not a role directory of one); nothing was registered`);
  return { dir: id.roleDir, marker: id.marker, team: id.team };
}

function register({ cwd = process.cwd(), env = process.env, procs } = {}) {
  const { dir, marker, team } = sessionMarker(cwd, env, { procs });
  const listed = expandInstances(team).find((i) => i.instance === marker.instance);
  if (!listed) fail(`instance "${marker.instance}" is not in team.json; nothing was registered`);
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (!session) fail('CLAUDE_CODE_SESSION_ID is not set, so there is no session to register; nothing was written');
  const now = new Date().toISOString();
  if (env.DELIVERY_WAKE === 'fork') {
    // a watchdog fork of an open session is recorded beside it; the open session stays the roster's entry
    recordFork(marker.project_root, { instance: marker.instance, session_id: session, now });
  } else {
    registerInstance(marker.project_root, {
      instance: marker.instance,
      session_id: session,
      host: marker.host,
      model: marker.model,
      role_dir: dir,
      now,
      // the session's own transcript: its modification time keeps the watchdog's and team-status's reading of
      // this session's activity fresh with no hook to refresh last_seen (null before the file exists)
      transcript_path: ownTranscript(env) || undefined,
      plugin_version: PV.runningVersion() || undefined,
    });
  }
  return { instance: marker.instance, session, role_dir: dir, project_root: marker.project_root };
}

module.exports = { register, sessionMarker };

if (require.main === module) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== 'register') {
    console.error('usage: node team-join.js register   (run by a role session, in its role directory)');
    process.exit(2);
  }
  const r = register();
  console.log(`registered ${r.instance} on the roster (session ${r.session}); check it shows live: node ${path.join(__dirname, 'team-status.js')} --project ${r.project_root}`);
}
