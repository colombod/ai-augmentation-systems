// scripts/lib/look-parts.js — the reads behind look.js, one function per part. Each runs in a process of its own
// (look.js --part), so one that hangs, throws or has a damaged file under it costs its own answer only. A part returns
// facts, and throws when it cannot read what it is about; what the facts mean is lib/look.js's. The facts come from the
// libraries that already compute them; a library is loaded inside the part that uses it, so a broken one breaks that part.
const fs = require('fs');
const path = require('path');

// Nothing is written: some readers tidy up as they read (lib/roster.js moves a damaged roster aside, a gate records a
// warning), and here even that must not happen. Every way node writes a file fails in this process, whatever is loaded
// after; such a reader carries on as it does on a full disk.
function readOnly() {
  const no = (name) => () => { throw Object.assign(new Error(`look.js writes nothing (${name})`), { code: 'EROFS' }); };
  for (const name of ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rename', 'unlink', 'rm', 'rmdir', 'copyFile', 'cp', 'link', 'symlink', 'truncate', 'ftruncate', 'utimes', 'futimes', 'lutimes', 'chmod', 'fchmod', 'chown']) {
    if (fs[name]) fs[name] = no(name);
    if (fs[`${name}Sync`]) fs[`${name}Sync`] = no(name);
    if (fs.promises[name]) fs.promises[name] = async () => no(name)();
  }
  fs.createWriteStream = no('createWriteStream');
  for (const [o, name] of [[fs, 'openSync'], [fs, 'open'], [fs.promises, 'open']]) {
    const real = o[name];
    o[name] = function open(file, flags, ...rest) {
      if (typeof flags === 'string' ? flags !== 'r' : Number.isInteger(flags) && flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) no(name)();
      return real.call(this, file, flags, ...rest);
    };
  }
}

// a program's own words before node's "Command failed"
const first = (err) => { const said = String((err && err.stderr) || '').split('\n').map((l) => l.trim()).filter(Boolean); return (said.find((l) => /^(fatal|error)/i.test(l)) || said[0] || String((err && err.message) || err).split('\n')[0]).slice(0, 300); };
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const TEAM = path.join('.delivery', 'team', 'team.json');
const teamOf = (root) => require('./manifest.js').loadManifest(root).team;
const sh = (cmd, args, timeout = 5000, o = {}) => require('child_process').execFileSync(cmd, args, { killSignal: 'SIGKILL', ...o, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

// ---- the machine ----
const machine = {
  // the list of teams, its copies, and what the list has lost
  teams({ env, home }) {
    const HM = require('./host-manager.js');
    const file = HM.hostFile(env, home);
    const list = HM.readHostTeams(file);
    const state = !fs.existsSync(file) ? 'missing' : list.unreadable ? 'unreadable' : 'ok';
    const backups = HM.hostTeamBackups(file);
    const jobs = HM.unitRoots(HM.unitDir(home));
    const there = (r) => fs.existsSync(path.join(r, TEAM));
    const has = new Set(list.teams.map(real));
    // a team counts as lost only while its project is still there: one that was deleted belongs on no list
    const absent = (roots) => roots.filter((r) => !has.has(real(r)) && there(r));
    // the copy to put back: the one that holds most of what is gone, the newest of those
    const best = backups.map((b) => ({ file: b.file, lost: absent(b.teams), size: b.teams.length })).filter((b) => (state === 'ok' ? b.lost.length : b.size)).sort((a, b) => b.lost.length - a.lost.length)[0] || null;
    const lost = [...new Set([...backups.flatMap((b) => absent(b.teams)), ...absent(jobs)])].sort();
    return { file, state, why: list.unreadable || null, teams: list.teams, jobs, backups: backups.map((b) => ({ file: b.file, teams: b.teams.length })), lost, restore: best ? best.file : null, roots: [...new Map([...list.teams, ...jobs, ...lost].map((r) => [real(r), path.resolve(r)])).values()].sort() };
  },
  sessions({ env }) {
    const s = require('../watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
    if (!s) throw new Error('claude agents --json gave no list');
    return s;
  },
};

// ---- one team ----
const need = (sessions) => { if (!Array.isArray(sessions)) throw new Error('the open sessions are not known'); return sessions; };
const team = {
  manifest({ root }) {
    if (!fs.existsSync(root)) return { gone: true };
    // git's copy is the way back for a file that is gone or damaged
    const inGit = () => { try { sh('git', ['--no-optional-locks', '-C', root, 'cat-file', '-e', `HEAD:${TEAM}`]); return true; } catch (err) { return false; } };
    if (!fs.existsSync(path.join(root, TEAM))) return !fs.existsSync(path.join(root, '.delivery')) && !inGit() ? { none: true } : { absent: true, inGit: inGit() };
    const M = require('./manifest.js');
    let t;
    try { t = M.normalizeAliases(JSON.parse(fs.readFileSync(path.join(root, TEAM), 'utf8'))); if (!t || !Array.isArray(t.roles)) throw new Error('it has no list of roles'); } catch (err) { return { damaged: first(err), inGit: inGit() }; }
    const out = { name: t.project || null, problems: [] };
    try { const l = M.loadManifest(root); out.problems = M.validateManifest(l.team, l.hosts); } catch (err) { out.problems = [first(err)]; }
    // the record of which session holds which role: read here as it is, never through the reader that moves it aside
    const roster = path.join(root, '.delivery', 'team', 'roster.json');
    if (fs.existsSync(roster)) { try { JSON.parse(fs.readFileSync(roster, 'utf8')); } catch (err) { out.rosterDamaged = true; } }
    return out;
  },

  versions({ root, sessions, env, home }) {
    const TV = require('./team-versions.js');
    const R = require('./team-revive.js');
    const config = R.configDirOf(env, home);
    const loadedOf = TV.loadedVersion(config, { loadedInstalled: require('../team-revive.js').loadedInstalled });
    const s = TV.snapshot({ roots: [root], config, live: Array.isArray(sessions) ? sessions : null, loadedOf, unitOf: (d) => R.remoteControlUnitFor(d, { home }), narrow: true });
    const p = s.products[0] || { folders: [] };
    if (p.problem) throw new Error(p.problem);
    // a folder that is not on the release is what startProblem refuses to start a session from
    const folders = p.folders.filter((x) => !x.retired).map((x) => ({ instance: x.instance, installed: x.installed, state: x.state, stale: x.state === 'current' && x.instance !== '(project folder)' && x.preparedWith !== x.installed, session: x.session ? { loaded: x.session.loaded ? TV.loadedText(x.session.loaded) : null, old: x.session.old, status: x.session.status } : null }));
    if (!s.reference) throw new Error('neither the released version nor any installed one can be read');
    return { released: s.released, reference: s.reference, folders, sessionsKnown: Array.isArray(sessions) };
  },

  // which roles run, and what holds a start of each that does not (lib/team-revive.js assess), without asking the
  // tracker or GitHub: the work in flight is the work part's
  roles({ root, sessions, env, home }) {
    need(sessions);
    const M = require('./manifest.js');
    const R = require('./team-revive.js');
    const OS = require('./one-session.js');
    const TR = require('../team-revive.js');
    const HC = require('./host-capacity.js');
    const t = teamOf(root);
    const a = R.assess(TR.gather(root, t, { env, home, live: sessions, bd: { list: () => [] }, prs: [] }));
    const servers = HC.serversRunning();
    const cap = HC.capOf(t);
    // who may start a role: this team's Chief of Staff, or the one of the project that answers for it
    const chiefRoot = M.servingProject(t) || root;
    let chief = null;
    try {
      const c = chiefRoot === root ? t : teamOf(chiefRoot);
      const i = M.expandInstances(c).find((x) => M.canonicalRoleId(x.role.id) === 'chief-of-staff' && !x.role.retired);
      if (i) {
        const e = require('./roster.js').readRoster(chiefRoot).instances[i.instance] || {};
        chief = { root: chiefRoot, project: c.project, instance: i.instance, running: OS.liveOf(i.instance, { roleDir: e.role_dir || path.join(chiefRoot, '..', `${c.project}-team`, i.instance), live: sessions, prefix: c.prefix }).length > 0 };
      }
    } catch (err) { chief = null; }
    return {
      host: a.host, none: a.none || null, chief,
      roles: a.instances.map((i) => ({ instance: i.instance, role: M.canonicalRoleId((M.expandInstances(t).find((x) => x.instance === i.instance) || { role: {} }).role.id), running: Boolean(i.running), twice: i.twice || null, held: i.held || null, skip: i.skip || null })),
      waiting: a.work, // messages and steps handed over
      servers: servers.count === undefined ? null : servers.count, cap: cap.cap,
    };
  },

  // the shared project folder against the remote as it was last fetched: no fetch here
  folder({ root }) {
    if (!fs.existsSync(path.join(root, '.git'))) return { git: false };
    const git = (...a) => sh('git', ['--no-optional-locks', '-C', root, ...a]).trim();
    const may = (...a) => { try { return git(...a); } catch (err) { return ''; } };
    git('rev-parse', '--verify', 'HEAD^{commit}'); // throws with git's own reason
    if (!may('remote')) return { git: true, remote: false };
    const branch = may('symbolic-ref', '--quiet', '--short', 'HEAD');
    const main = may('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '') || (may('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main') ? 'main' : null);
    const count = main && may('rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${main}`).split(/\s+/).map(Number);
    let fetched = null;
    try { fetched = fs.statSync(path.resolve(root, git('rev-parse', '--git-path', 'FETCH_HEAD'))).mtimeMs; } catch (err) { fetched = null; }
    const open = require('./warnings.js').list(root).filter((w) => !w.acked_by && w.kind === 'project-behind').pop();
    return { git: true, remote: true, branch: branch || null, main, ahead: count ? count[0] : null, behind: count ? count[1] : null, fetched, why: open ? open.detail : null };
  },

  // the automatic job: is it there, does it pass, what did its look for a new version give
  job({ root, env, home }) {
    const WD = require('./watchdog.js');
    const W = require('./warnings.js');
    const HMS = require('../host-manager.js');
    const inst = WD.installedJob(root);
    let last = null;
    try { last = fs.statSync(path.join(root, WD.REL, 'job.log')).mtimeMs; } catch (err) { last = null; }
    const out = { installed: Boolean(inst), kind: inst ? inst.kind : null, every: (inst && inst.every_s) || 900, last, timer: null, timerWhy: null };
    if (process.platform === 'linux' && (!inst || inst.kind === 'systemd')) {
      const u = HMS.readUnit((c, a) => sh(c, a), HMS.jobUnits(root).timer);
      if (u.unavailable) out.timerWhy = /ENOENT/.test(u.unavailable) ? 'there is no systemd here' : u.unavailable; else { out.timer = u.loaded ? (u.running ? 'running' : 'stopped') : 'absent'; out.stoppedAt = u.since; }
    }
    const AU = require('./auto-upgrade.js');
    const st = AU.read(env, home, new Date().toISOString());
    let stamp = null;
    try { JSON.parse(fs.readFileSync(AU.stampFile(env, home), 'utf8')); stamp = 'ok'; } catch (err) { stamp = err.code === 'ENOENT' ? 'none' : 'damaged'; }
    out.upgrade = { stamp, looked: st.lookedAt || null, failed: st.lastResult === 'failed', failures: st.failures || 0, next: st.nextAt || null };
    out.warnings = W.list(root).filter((w) => !w.acked_by && ['project-held', 'upgrade'].includes(w.kind)).map((w) => ({ kind: w.kind, detail: w.detail, at: w.at }));
    out.refused = WD.refusedInstalls(WD.logRows(root), { installs: require('./self-update.js').installTargets('delivery') }).map((r) => ({ version: r.version, why: r.why }));
    return out;
  },

  pause({ root }) {
    const Goal = require('./goal.js');
    // stricter than activePause: a sheet that does not parse, or a pause that does not verify, is said and not taken as none
    const hold = Goal.mergePause(root, {});
    if (!hold) return { paused: false };
    const p = Goal.activePause(root, { warn: false, maxLookups: 0 });
    if (!p.paused) return { paused: null, why: hold };
    const e = Goal.read(root).fields.pause || {};
    return { paused: true, stopped: e.value === 'stopped', since: e.at || null };
  },

  // a red main build holds every start that builds the product; read from GitHub, or from the record without it
  ci({ root }) {
    const AN = require('./andon.js');
    const t = teamOf(root);
    let gone = null;
    const s = AN.ciState(root, { team: t, gh: (repo, branch) => { const r = AN.ghRuns(repo, branch, { cwd: root, timeoutMs: 8000 }); if (r.unavailable) gone = r.unavailable; return r; } });
    if (gone && !s.red) throw new Error(`gh gave no answer (${gone})`);
    return { red: Boolean(s.red), repo: s.repo, branch: s.branch, since: s.since || null, run: s.run || null, workflows: s.workflows || [] };
  },

  // the tracker, and what rests on it: the stops in force with the area each holds, and the claims of sessions that are
  // gone. The stops are answered without the tracker too: then their areas are not known.
  work({ root, sessions, env }) {
    const B = require('./bd.js');
    const AN = require('./andon.js');
    const benv = B.bdEnv(root, env);
    const bd = B.makeBd({ cwd: root, env: benv, run: (args) => sh('bd', ['--readonly', ...args], 9000, { cwd: root, env: benv, killSignal: 'SIGTERM' /* its database puts its files down */ }) });
    const out = { tracker: { ok: true }, stops: [], claims: null, open: null, inProgress: null };
    let beads = null;
    try { beads = bd.list({ all: true }) || []; } catch (err) { out.tracker = { ok: false, why: B.readError(err, 9000), timedOut: err.code === 'ETIMEDOUT', missing: err.code === 'ENOENT', none: !fs.existsSync(path.join(root, '.beads')) }; }
    const byId = new Map((beads || []).map((b) => [b.id, b]));
    const ledger = AN.read(root);
    if (ledger.problem) out.ledger = ledger.problem;
    out.stops = AN.areaStops(root, { beadOf: (id) => byId.get(id) || null }).map((s) => ({ area: s.area, name: s.areaName, title: s.unreadable ? null : s.title, bead: s.bead, a3: s.a3 ? s.a3.id : null, missing: s.missing }));
    // an area is a bead id where nobody named it: its title says more
    for (const s of out.stops) { const a = s.name ? null : byId.get(s.area); s.label = s.name || (a && a.title) || s.area; }
    if (!beads) return out;
    out.open = beads.filter((b) => b.status === 'open').length;
    out.inProgress = beads.filter((b) => b.status === 'in_progress').length;
    if (!Array.isArray(sessions)) return out;
    const CG = require('./claim-gate.js');
    const M = require('./manifest.js');
    const OS = require('./one-session.js');
    const R = require('./team-revive.js');
    let t;
    try { t = teamOf(root); } catch (err) { return out; } // whose a claim is rests on the team file, and nothing else here does
    const insts = M.expandInstances(t);
    let roster = {};
    try { roster = require('./roster.js').readRoster(root).instances || {}; } catch (err) { roster = {}; }
    const known = require('./watchdog.js').sessions(root, { team: t });
    out.claims = beads.filter((b) => b.status === 'in_progress' && b.assignee).map((b) => {
      const holder = String(b.assignee).split('/').pop();
      const i = insts.find((x) => x.instance === holder);
      if (i && !i.role.retired && i.role.host !== R.hostOf(env)) return null; // it runs on another machine
      const dir = (roster[holder] && roster[holder].role_dir) || path.join(root, '..', `${t.project}-team`, holder);
      if (OS.liveOf(holder, { roleDir: dir, live: sessions, prefix: t.prefix }).length || CG.liveClaim(b, { root, team: t, sessions: known })) return null;
      return { id: b.id, holder, onTeam: Boolean(i && !i.role.retired) };
    }).filter(Boolean);
    return out;
  },
};

module.exports = { first, readOnly, machine, team };
