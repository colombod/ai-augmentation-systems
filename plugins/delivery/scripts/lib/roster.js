// scripts/lib/roster.js — .delivery/team/roster.json: which session holds which role instance.
const fs = require('fs');
const path = require('path');

const ROSTER_REL = path.join('.delivery', 'team', 'roster.json');
const LOCK_STALE_MS = 10 * 1000;
const LOCK_TIMEOUT_MS = 2 * 1000;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readRoster(projectRoot) {
  const file = path.join(projectRoot, ROSTER_REL);
  if (!fs.existsSync(file)) return { instances: {} };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
  } catch (err) {
    const aside = `${file}.corrupt-${Date.now()}`;
    try { fs.renameSync(file, aside); } catch (e) { /* another process moved it already */ }
    return { instances: {}, recovered_from: aside };
  }
  if (!parsed.instances) parsed.instances = {};
  return parsed;
}

function writeRoster(projectRoot, roster) {
  const file = path.join(projectRoot, ROSTER_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const { recovered_from, ...clean } = roster;
  fs.writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function withRosterLock(projectRoot, fn) {
  const lock = `${path.join(projectRoot, ROSTER_REL)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const start = Date.now();
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx');
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch (e) { continue; }
      if (age > LOCK_STALE_MS) {
        try { fs.unlinkSync(lock); } catch (e) { /* lost the race; retry */ }
        continue;
      }
      if (Date.now() - start > LOCK_TIMEOUT_MS) throw new Error('roster: lock timeout');
      sleepSync(20 + Math.floor(Math.random() * 30));
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(lock); } catch (e) { /* ignore */ }
  }
}

function registerInstance(projectRoot, { instance, session_id, host, model, role_dir, now, transcript_path, plugin_version, remote_session_id }) {
  return withRosterLock(projectRoot, () => {
    const roster = readRoster(projectRoot);
    const existing = roster.instances[instance] || {};
    roster.instances[instance] = {
      session_id,
      host,
      model,
      role_dir,
      joined_at: existing.joined_at || now,
      last_seen: now,
    };
    // the plugin version this session started or resumed under: the watchdog wakes it fresh rather than
    // resume a conversation that remembers an older version's script paths (lib/plugin-version.js)
    if (typeof plugin_version === 'string' && plugin_version) roster.instances[instance].plugin_version = plugin_version;
    // the Remote Control session the owner follows (lib/team-revive.js): kept across a start that is not
    // under Remote Control, so the next revive reattaches the owner's link instead of making a new one
    const remote = (typeof remote_session_id === 'string' && remote_session_id) || existing.remote_session_id;
    if (remote) roster.instances[instance].remote_session_id = remote;
    // the capture hook may have recorded this session's transcript first: keep it for the same session
    if (typeof transcript_path === 'string' && transcript_path) roster.instances[instance].transcript_path = transcript_path;
    else if (existing.transcript_path && existing.session_id === session_id) roster.instances[instance].transcript_path = existing.transcript_path;
    writeRoster(projectRoot, roster);
    return roster;
  });
}

// Where prepare-role.js put an instance's folder, when that is not the default place (<project>-team beside the
// project): kept beside the instances (role_dirs), never as an entry among them, since an entry there means a
// session has registered. The session in that folder is recognised as the instance's by this record
// (lib/session-identity.js placed) before it has registered, and registering is what a session does first.
// role_dir null (the folder is in the default place) removes the record. Writes only a change.
function setPreparedDir(projectRoot, { instance, role_dir }) {
  const cur = preparedDir(projectRoot, instance);
  if ((role_dir || null) === cur) return false;
  return withRosterLock(projectRoot, () => {
    const roster = readRoster(projectRoot);
    const dirs = roster.role_dirs && typeof roster.role_dirs === 'object' && !Array.isArray(roster.role_dirs) ? roster.role_dirs : {};
    if (role_dir) dirs[instance] = role_dir; else delete dirs[instance];
    if (Object.keys(dirs).length) roster.role_dirs = dirs; else delete roster.role_dirs;
    writeRoster(projectRoot, roster);
    return true;
  });
}
function preparedDir(projectRoot, instance) {
  const dirs = readRoster(projectRoot).role_dirs;
  const d = dirs && typeof dirs === 'object' && Object.prototype.hasOwnProperty.call(dirs, instance) ? dirs[instance] : null;
  return typeof d === 'string' && path.isAbsolute(d) ? d : null;
}

// Record where this instance's session transcript lives (operator.js sync --all reads it).
// Writes only when something changed. An instance not registered yet is left to registerInstance
// (team-join.js register), which records the transcript with the full entry; returns false then.
function setTranscriptPath(projectRoot, { instance, session_id, transcript_path }) {
  const cur = readRoster(projectRoot).instances[instance];
  if (!cur) return false;
  if (cur.transcript_path === transcript_path && (!session_id || cur.session_id === session_id)) return false;
  return withRosterLock(projectRoot, () => {
    const roster = readRoster(projectRoot);
    const existing = roster.instances[instance];
    if (!existing) return false;
    existing.transcript_path = transcript_path;
    if (session_id) existing.session_id = session_id;
    writeRoster(projectRoot, roster);
    return true;
  });
}

// Where a session's own id and transcript are kept in its role directory: .delivery-session and
// .delivery-transcript for the owner's session; a watchdog fork (DELIVERY_WAKE=fork with its
// DELIVERY_WAKE_ID) has its own pair, so its records, syncs and acks are its own (Copilot 583).
function sessionLocator(roleDir, env = process.env) {
  const id = env && env.DELIVERY_WAKE === 'fork' && /^[A-Za-z0-9-]{1,64}$/.test(String(env.DELIVERY_WAKE_ID || '')) ? env.DELIVERY_WAKE_ID : null;
  const tag = id ? `.fork-${id}` : '';
  return { fork: Boolean(id), session: path.join(roleDir, `.delivery-session${tag}`), transcript: path.join(roleDir, `.delivery-transcript${tag}`) };
}

// A copy of an open session the watchdog started (`--fork-session`, DELIVERY_WAKE=fork) is recorded
// beside the instance, never in its place: the owner's open session stays the one the roster reads.
// Copies older than a day are dropped from the list (their transcripts stay on disk).
const FORK_KEEP_MS = 24 * 3600e3;
function recordFork(projectRoot, { instance, session_id, transcript_path, now }) {
  return withRosterLock(projectRoot, () => {
    const roster = readRoster(projectRoot);
    const cur = roster.instances[instance];
    if (!cur) return false;
    const t = Date.parse(now || new Date().toISOString());
    const forks = (Array.isArray(cur.forks) ? cur.forks : []).filter((f) => f && f.session_id !== session_id && t - Date.parse(f.at) < FORK_KEEP_MS);
    forks.push({ session_id, ...(transcript_path ? { transcript_path } : {}), at: now || new Date(t).toISOString() });
    cur.forks = forks;
    writeRoster(projectRoot, roster);
    return true;
  });
}

// Record the Remote Control session id seen for an instance (lib/team-revive.js reads it from claude's
// own files each pass). Writes only a change, and only on an instance already registered.
function setRemoteSession(projectRoot, { instance, remote_session_id }) {
  const cur = readRoster(projectRoot).instances[instance];
  if (!cur || !remote_session_id || cur.remote_session_id === remote_session_id) return false;
  return withRosterLock(projectRoot, () => {
    const roster = readRoster(projectRoot);
    if (!roster.instances[instance]) return false;
    roster.instances[instance].remote_session_id = remote_session_id;
    writeRoster(projectRoot, roster);
    return true;
  });
}

function touchInstance(projectRoot, { instance, now }) {
  return withRosterLock(projectRoot, () => {
    const roster = readRoster(projectRoot);
    if (!roster.instances[instance]) return roster;
    roster.instances[instance].last_seen = now;
    writeRoster(projectRoot, roster);
    return roster;
  });
}

// Whether a roster entry is live: its last_seen, or its session's transcript file (which Claude Code writes
// every turn, while no hook refreshes last_seen), is within staleMs of now. One rule for team-status.js's
// live/stale column and for a stale holder (lib/one-session.js holders): an entry with neither readable
// is not live.
function isLive(entry, { now = Date.now(), staleMs } = {}) {
  if (!entry || typeof entry !== 'object') return false;
  let seen = Date.parse(entry.last_seen);
  try {
    if (typeof entry.transcript_path === 'string' && entry.transcript_path) seen = Math.max(Number.isFinite(seen) ? seen : -Infinity, fs.statSync(entry.transcript_path).mtimeMs);
  } catch (err) { /* no such file: last_seen alone */ }
  const at = typeof now === 'number' ? now : Date.parse(now);
  return Number.isFinite(seen) && at - seen <= staleMs;
}

// ---- who runs now, read and not registered ----
// The roster is written only when a session registers itself, a command its brief tells it to run; none did for
// weeks, and the watchdog called working roles silent (459t.29). So a reader that asks who runs, or when a role
// last did something, asks here: the roster, with each live role's entry replaced by what this host shows of the
// session in its folder. Claude Code keeps a session's transcript under projects/<its folder, signs as '-'>.
const projectsDir = (env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || require('os').homedir(), '.claude'), 'projects');
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return p; } };
// where the sessions of a role folder keep their transcripts: started in it, or in its product checkout
function transcriptDirs(roleDir, env = process.env) {
  const at = [roleDir, path.join(roleDir, 'product')].flatMap((d) => [path.resolve(d), real(d)]);
  return [...new Set(at)].map((d) => path.join(projectsDir(env), d.replace(/[^A-Za-z0-9]/g, '-')));
}
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch (err) { return -Infinity; } };
// a session's last write, its subagents' included: a role that waits for its own reviewer is not idle
function lastWrite(file) {
  const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  let names = [];
  try { names = fs.readdirSync(sub); } catch (err) { /* it has none */ }
  return Math.max(mtime(file), ...names.filter((n) => n.endsWith('.jsonl')).map((n) => mtime(path.join(sub, n))));
}
// live: `claude agents --json` rows; null when they could not be read; undefined when the caller did not ask, and
// the newest transcript then says which session is the role's. Nothing is written. An entry read here carries, beside
// the roster's fields: read (true), status (its running session's, null when none runs, undefined when not asked),
// and unread, what could not be read of it: such a role is neither idle nor at work, and a reader says so.
// What was recorded of another session (its model, its plugin version) is left out, never passed on as this one's.
function current(projectRoot, { team, live, env = process.env } = {}) {
  const roster = readRoster(projectRoot);
  let t = team;
  let expanded = [];
  try { const M = require('./manifest.js'); t = t || M.loadManifest(projectRoot).team; expanded = M.expandInstances(t); } catch (err) { return roster; }
  const instances = { ...roster.instances };
  for (const { instance, role } of expanded.filter((i) => !i.role.retired)) {
    const e = instances[instance] && typeof instances[instance] === 'object' ? instances[instance] : null;
    const dirs = roster.role_dirs && typeof roster.role_dirs === 'object' ? roster.role_dirs : {};
    const roleDir = (e && e.role_dir) || (typeof dirs[instance] === 'string' && dirs[instance]) || path.join(projectRoot, '..', `${t.project}-team`, instance);
    if (!fs.existsSync(roleDir)) continue; // another host's role, or one never prepared: the roster is all there is
    let unread = null;
    let found = 0;
    const forks = new Set((Array.isArray(e && e.forks) ? e.forks : []).map((f) => f && f.session_id));
    const files = [];
    const open = require('./one-session.js').liveOf(instance, { roleDir, live, prefix: t.prefix });
    const own = (open || []).filter((s) => s.sessionId && !forks.has(s.sessionId));
    const at = transcriptDirs(roleDir, env);
    for (const dir of at) {
      try { for (const n of fs.readdirSync(dir)) if (n.endsWith('.jsonl')) files.push({ id: n.slice(0, -6), file: path.join(dir, n) }); found++; } catch (err) {
        if (err.code !== 'ENOENT') unread = `the folder of its transcripts could not be read (${err.code})`;
      }
    }
    // a session started in another folder of the role keeps its transcript under that folder's name
    for (const s of own.filter((x) => x.cwd && !files.some((f) => f.id === x.sessionId))) {
      const dir = transcriptDirs(s.cwd, env).find((d) => !at.includes(d) && fs.existsSync(path.join(d, `${s.sessionId}.jsonl`)));
      if (dir) files.push({ id: s.sessionId, file: path.join(dir, `${s.sessionId}.jsonl`) });
    }
    if (e && typeof e.transcript_path === 'string' && e.transcript_path && !files.some((f) => f.file === e.transcript_path)) files.push({ id: e.session_id, file: e.transcript_path });
    let pick = null;
    if (own.length) {
      pick = own.map((s) => {
        const f = files.find((x) => x.id === s.sessionId);
        return { id: s.sessionId, file: f ? f.file : null, at: Math.max(f ? lastWrite(f.file) : -Infinity, Number(s.startedAt) || -Infinity), status: s.status || 'unknown' };
      }).sort((a, b) => (b.status === 'busy') - (a.status === 'busy') || (a.at === b.at ? (b.id === (e || {}).session_id) - (a.id === (e || {}).session_id) : b.at > a.at ? 1 : -1))[0];
      // a folder that is there and holds no file of it says the session has had no turn yet; no folder says nothing
      if (!pick.file && !found) unread = unread || 'its session runs, and no transcript of it was found';
    } else {
      const last = files.filter((f) => !forks.has(f.id)).map((f) => ({ ...f, at: mtime(f.file) })).filter((f) => Number.isFinite(f.at)).sort((a, b) => b.at - a.at)[0];
      // a session registered since then has written nothing yet: it is the newer one
      if (last && !(e && e.session_id !== last.id && Date.parse(e.last_seen) > last.at)) pick = { ...last, at: lastWrite(last.file) };
    }
    if (live === null) unread = 'the open sessions could not be listed (claude agents --json)';
    if (!pick && !e) continue; // nothing on this host says it ever ran
    const same = Boolean(e) && (!pick || e.session_id === pick.id);
    const seen = Math.max(same && Number.isFinite(Date.parse(e.last_seen)) ? Date.parse(e.last_seen) : -Infinity, pick ? pick.at : -Infinity);
    const { model, plugin_version, session_id, transcript_path, last_seen, ...rest } = e || { host: role.host };
    instances[instance] = { ...rest, role_dir: roleDir, ...(same ? { model, plugin_version } : {}), session_id: pick ? pick.id : session_id,
      transcript_path: pick ? pick.file : transcript_path, last_seen: Number.isFinite(seen) ? new Date(seen).toISOString() : last_seen,
      read: true, registered: same, status: Array.isArray(live) ? (own.length ? pick.status : null) : undefined, ...(unread ? { unread } : {}) };
  }
  return { ...roster, instances };
}

module.exports = { current, transcriptDirs, isLive, setRemoteSession, sessionLocator, recordFork, readRoster, writeRoster, registerInstance, touchInstance, setTranscriptPath, withRosterLock, ROSTER_REL, setPreparedDir, preparedDir };
