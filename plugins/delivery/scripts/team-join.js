#!/usr/bin/env node
// scripts/team-join.js register -- a role session records itself on the team roster.
//
// Why a command and not a hook: since 0.44.0 the plugin registers no hook (hooks/hooks.json holds only the
// ledger recorder), so nothing writes .delivery/team/roster.json for a session that starts. The role
// session runs this itself at its first step (skills/team, step 4) and then reads `team-status.js`, where
// its row shows `live` while last_seen is within the staleness window. It writes only the running
// session's own entry, through lib/roster.js and its lock, and changes nothing from a directory that is
// not a role directory. Running it again only moves last_seen and the session id (and is the cheap way for a long session to refresh them).
const fs = require('fs');
const path = require('path');
const { loadManifest, expandInstances } = require('./lib/manifest.js');
const { registerInstance, recordFork } = require('./lib/roster.js');
const PV = require('./lib/plugin-version.js');
const { ownTranscript } = require('./lib/transcript.js');

function fail(msg, code = 1) {
  console.error(`team-join: ${msg}`);
  process.exit(code);
}

// DELIVERY_ROLE_DIR (written by prepare-role) wins, so the marker is found after the session leaves its
// role tree; otherwise the nearest .delivery-role.json from cwd upwards.
function findMarker(cwd, env) {
  const dirs = [];
  if (env.DELIVERY_ROLE_DIR && path.isAbsolute(env.DELIVERY_ROLE_DIR)) dirs.push(env.DELIVERY_ROLE_DIR);
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    dirs.push(d);
    if (path.dirname(d) === d) break;
  }
  for (const dir of dirs) {
    const file = path.join(dir, '.delivery-role.json');
    if (!fs.existsSync(file)) continue;
    try { return { dir, marker: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (err) { fail(`${file} is not readable JSON`); }
  }
  return null;
}

function register({ cwd = process.cwd(), env = process.env } = {}) {
  const found = findMarker(cwd, env);
  if (!found) fail(`${cwd} is not a role directory (no .delivery-role.json here or above it); nothing was registered`);
  const { dir, marker } = found;
  if (typeof marker.instance !== 'string' || !marker.instance || typeof marker.project_root !== 'string' || !path.isAbsolute(marker.project_root)) {
    fail(`${path.join(dir, '.delivery-role.json')} names no instance or no absolute project_root; a steward re-prepares it with prepare-role.js`);
  }
  if (env.DELIVERY_ROLE && env.DELIVERY_ROLE !== marker.instance) fail(`this session is ${env.DELIVERY_ROLE} but the role directory is ${marker.instance}'s; nothing was registered`);
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (!session) fail('CLAUDE_CODE_SESSION_ID is not set, so there is no session to register; nothing was written');
  let listed;
  try { listed = expandInstances(loadManifest(marker.project_root).team).find((i) => i.instance === marker.instance); } catch (err) { fail(`the team manifest could not be read: ${err.message}`); }
  if (!listed) fail(`instance "${marker.instance}" is not in team.json; nothing was registered`);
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

module.exports = { register, findMarker };

if (require.main === module) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== 'register') {
    console.error('usage: node team-join.js register   (run by a role session, in its role directory)');
    process.exit(2);
  }
  const r = register();
  console.log(`registered ${r.instance} on the roster (session ${r.session}); check it shows live: node ${path.join(__dirname, 'team-status.js')} --project ${r.project_root}`);
}
