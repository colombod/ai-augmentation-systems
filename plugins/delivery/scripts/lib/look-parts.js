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
// for a reader who knows no node: "spawnSync git ETIMEDOUT" is a program that did not answer
const plain = (t) => String(t).replace(/(?:Error: )?spawn(?:Sync)? (\S+) ETIMEDOUT/g, (x, c) => `${path.basename(c)} did not answer in time`).replace(/(?:Error: )?spawn(?:Sync)? (\S+) ENOENT/g, (x, c) => `${path.basename(c)} is not installed here`);
// Many readers take a file or folder they may not read for one that is not there. Asked first: null when it is absent
// or reads, else why it does not.
function shut(p) {
  try { const st = fs.statSync(p); if (st.isDirectory()) fs.readdirSync(p); else fs.closeSync(fs.openSync(p, 'r')); return null; } catch (err) { return ['ENOENT', 'ENOTDIR'].includes(err.code) ? null : `${path.basename(p)} cannot be read (${err.code})`; }
}
function shutIn(root, ...rels) {
  for (const rel of rels) {
    const dir = path.join(root, '.delivery', rel);
    const why = shut(dir);
    if (why) return why;
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /\.(ndjson|json|log)$/.test(n)); } catch (err) { names = []; }
    for (const n of names) { const w = shut(path.join(dir, n)); if (w) return `${rel}/${w}`; }
  }
  return null;
}
const owned = (p) => { try { return fs.statSync(p).uid === process.getuid(); } catch (err) { return false; } };
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
const TEAM = path.join('.delivery', 'team', 'team.json');
const GOAL = path.join('.delivery', 'goal.json');
// git's last copy of a file, the way back for one that is gone or damaged: 'good' (it parses, and ok() says it is one),
// 'damaged' (somebody committed it so), 'none'
function gitCopy(root, rel, ok) {
  let text;
  try { text = sh('git', ['--no-optional-locks', '-C', root, 'show', `HEAD:./${rel}`]); } catch (err) { return 'none'; }
  try { const j = JSON.parse(text); return j && ok(j) ? 'good' : 'damaged'; } catch (err) { return 'damaged'; }
}
const teamOf = (root) => require('./manifest.js').loadManifest(root).team;
const sh = (cmd, args, timeout = 5000, o = {}) => require('child_process').execFileSync(cmd, args, { killSignal: 'SIGKILL', ...o, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

// ---- the machine ----
const machine = {
  // the list of teams, its copies, and what the list has lost
  teams({ env, home }) {
    const HM = require('./host-manager.js');
    const file = HM.hostFile(env, home);
    const list = HM.readHostTeams(file);
    const state = list.unreadable ? 'unreadable' : !fs.existsSync(file) ? 'missing' : 'ok';
    const units = shut(HM.unitDir(home));
    if (units) throw new Error(`the folder of the automatic jobs: ${units}`);
    const backups = HM.hostTeamBackups(file);
    const jobs = HM.unitRoots(HM.unitDir(home));
    const there = (r) => fs.existsSync(path.join(r, TEAM));
    const has = new Set(list.teams.map(real));
    // a team counts as lost only while its project is still there: one that was deleted belongs on no list
    const absent = (roots) => roots.filter((r) => !has.has(real(r)) && there(r));
    // the copy to put back: the one that holds most of what is gone, the newest of those
    const best = backups.map((b) => ({ file: b.file, lost: absent(b.teams), size: b.teams.length })).filter((b) => (state === 'ok' ? b.lost.length : b.size)).sort((a, b) => b.lost.length - a.lost.length)[0] || null;
    const lost = [...new Set([...backups.flatMap((b) => absent(b.teams)), ...absent(jobs)])].sort();
    return { file, state, why: list.unreadable || null, denied: list.denied ? (owned(file) ? 'own' : 'other') : null, teams: list.teams, backups: backups.length, lost, restore: best ? best.file : null, roots: [...new Map([...list.teams, ...jobs, ...lost].map((r) => [real(r), path.resolve(r)])).values()].sort() };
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
    const inGit = () => gitCopy(root, TEAM, (t) => Array.isArray(t.roles));
    if (!fs.existsSync(path.join(root, TEAM))) return !fs.existsSync(path.join(root, '.delivery')) && inGit() === 'none' ? { none: true } : { absent: true, inGit: inGit() };
    const M = require('./manifest.js');
    let t;
    try { t = M.normalizeAliases(JSON.parse(fs.readFileSync(path.join(root, TEAM), 'utf8'))); if (!t || !Array.isArray(t.roles)) throw new Error('it has no list of roles'); } catch (err) { return { damaged: first(err), inGit: inGit() }; }
    const out = { name: t.project || null, problems: [] };
    try { const l = M.loadManifest(root); out.problems = M.validateManifest(l.team, l.hosts); } catch (err) { out.problems = [first(err)]; }
    // the record of which session holds which role: read here as it is, never through the reader that moves it aside
    const roster = path.join(root, '.delivery', 'team', 'roster.json');
    if (fs.existsSync(roster)) { try { JSON.parse(fs.readFileSync(roster, 'utf8')); } catch (err) { out.rosterDamaged = err.code ? `it cannot be read (${err.code})` : 'it is not JSON'; } }
    return out;
  },

  versions({ root, sessions, env, home }) {
    const TV = require('./team-versions.js');
    const R = require('./team-revive.js');
    const config = R.configDirOf(env, home);
    const { unreadable } = TV.installs(config);
    if (unreadable) throw new Error(`the plugin install record cannot be read (${unreadable})`);
    const loadedOf = TV.loadedVersion(config, { loadedInstalled: require('../team-revive.js').loadedInstalled });
    const s = TV.snapshot({ roots: [root], config, live: Array.isArray(sessions) ? sessions : null, loadedOf, unitOf: (d) => R.remoteControlUnitFor(d, { home }), narrow: true });
    const p = s.products[0] || { folders: [] };
    if (p.problem) throw new Error(p.problem);
    // a folder that is not on the release is what startProblem refuses to start a session from
    const folders = p.folders.filter((x) => !x.retired).map((x) => ({ instance: x.instance, installed: x.installed, state: x.state, session: x.session ? { loaded: x.session.loaded ? TV.loadedText(x.session.loaded) : null, old: x.session.old } : null }));
    if (!s.reference) throw new Error('neither the released version nor any installed one can be read');
    return { released: Boolean(s.released), reference: s.reference, folders, sessionsKnown: Array.isArray(sessions) };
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
    const running = HC.serversRunning();
    // what refuses a start of this role now, asked of the readers the start itself asks (team-revive.js revivePass)
    const config = R.configDirOf(env, home);
    const refusal = (i) => {
      if (i.running || i.skip || i.held) return {};
      try { const why = require('./team-versions.js').startProblem(root, i.roleDir, { config }); if (why) return { version: why.split('; fix: ')[0] }; } catch (err) { return { version: `its plugin version could not be read (${first(err)})` }; }
      const cap = HC.check({ team: t, running, what: i.instance, own: HC.ownServers(running, { dir: i.roleDir }) });
      return cap.ok ? {} : { capacity: cap.count === null ? 'how many role sessions run on this machine could not be counted' : `${cap.count} role session${cap.count === 1 ? ' runs' : 's run'} on this machine and ${cap.cap} is the most this team allows` };
    };
    const failed = (i) => { const r = i.failed ? R.ledger(root).filter((x) => x.type === 'failed' && x.instance === i.instance).pop() : null; return r ? { why: r.why || 'it ended at once', at: r.start_at || r.at, log: r.log || null } : null; };
    // who may start a role: this team's Chief of Staff, or the one of the project that answers for it
    const chiefRoot = M.servingProject(t) || root;
    let chief = null;
    try {
      const no = chiefRoot === root ? null : shut(path.join(chiefRoot, TEAM)) || (fs.existsSync(path.join(chiefRoot, TEAM)) ? null : 'it is not there');
      if (no) throw new Error(no);
      const c = chiefRoot === root ? t : teamOf(chiefRoot);
      const i = M.expandInstances(c).find((x) => M.canonicalRoleId(x.role.id) === 'chief-of-staff' && !x.role.retired);
      if (i) {
        const e = require('./roster.js').readRoster(chiefRoot).instances[i.instance] || {};
        chief = { root: chiefRoot, project: c.project, instance: i.instance, running: OS.liveOf(i.instance, { roleDir: e.role_dir || path.join(chiefRoot, '..', `${c.project}-team`, i.instance), live: sessions, prefix: c.prefix }).length > 0 };
      }
    } catch (err) { chief = { root: chiefRoot, project: path.basename(chiefRoot), unread: first(err) }; }
    const no = shutIn(root, 'watchdog', path.join('watchdog', 'inbox'));
    return {
      none: a.none || null, chief,
      roles: a.instances.map((i) => ({ instance: i.instance, role: M.canonicalRoleId((M.expandInstances(t).find((x) => x.instance === i.instance) || { role: {} }).role.id), running: Boolean(i.running), twice: i.twice || null, held: i.held || null, skip: i.skip || null, failed: failed(i), ...refusal(i) })),
      elsewhere: M.expandInstances(t).filter((i) => !i.role.retired && i.role.host !== a.host).length,
      waiting: a.work, // messages and steps handed over
      paused: a.paused,
      room: Number.isInteger(running.count) ? HC.capOf(t).cap - running.count : null,
      ...(no ? { unread: [{ what: 'the messages and starts of the team', why: no }] } : {}),
    };
  },

  // what the owner may have done at once, by break glass: the sentence for each role, whether a job here would answer it,
  // and what was opened in the last day
  glass({ root, env, home }) {
    const BG = require('./break-glass.js');
    const t = teamOf(root);
    const out = { served: Boolean(BG.servingJob(root, { env, home, exec: (c, a) => sh(c, a, 2500) })), say: Object.fromEntries(require('./manifest.js').expandInstances(t).map((i) => [i.instance, BG.sentence('start', t, i.instance, root)])), used: [] };
    try { out.used = BG.openings({ env, home }).filter((o) => real(o.project) === real(root) && Date.now() - Date.parse(o.at) < 24 * BG.HOUR).map(BG.told); } catch (err) { out.unread = [{ what: 'what was done by break glass', why: `${first(err)}${err.unread ? '; a stop made by break glass may not be holding' : ''}` }]; }
    return out;
  },

  // the shared project folder against the remote as it was last fetched: no fetch here
  folder({ root }) {
    if (!fs.existsSync(path.join(root, '.git'))) return { git: false };
    const git = (...a) => sh('git', ['--no-optional-locks', '-C', root, ...a]).trim();
    // git's exit 1 is its answer "no such thing"; any other failure is a read that failed
    const may = (...a) => { try { return git(...a); } catch (err) { if (err.status === 1) return ''; throw err; } };
    git('rev-parse', '--verify', 'HEAD^{commit}'); // throws with git's own reason
    if (!git('remote')) return { git: true, remote: false };
    const branch = may('symbolic-ref', '--quiet', '--short', 'HEAD');
    const main = may('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '') || (may('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main') ? 'main' : null);
    const said = main && git('rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${main}`);
    if (main && !/^\d+\s+\d+$/.test(said)) throw new Error('git did not say how the folder differs from its remote');
    const count = main && said.split(/\s+/).map(Number);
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
    const no = shutIn(root, 'watchdog');
    if (no) throw new Error(no);
    const inst = WD.installedJob(root);
    // its record is there and names no job: half a file, not a job that was never installed
    let damaged = false;
    if (!inst) { try { JSON.parse(fs.readFileSync(WD.installedFile(root), 'utf8')); } catch (err) { damaged = err.code !== 'ENOENT'; } }
    let last = null;
    try { last = fs.statSync(path.join(root, WD.REL, 'job.log')).mtimeMs; } catch (err) { last = null; }
    const out = { installed: Boolean(inst), damaged, every: (inst && inst.every_s) || 900, last, timer: null, timerWhy: null };
    if (process.platform === 'linux' && (!inst || inst.kind === 'systemd')) {
      const u = HMS.readUnit((c, a) => sh(c, a), HMS.jobUnits(root).timer);
      if (u.unavailable) out.timerWhy = /ENOENT/.test(u.unavailable) ? 'there is no systemd here' : u.unavailable; else { out.timer = u.loaded ? (u.running ? 'running' : 'stopped') : 'absent'; }
    }
    const AU = require('./auto-upgrade.js');
    const st = AU.read(env, home, new Date().toISOString());
    let stamp = null;
    try { JSON.parse(fs.readFileSync(AU.stampFile(env, home), 'utf8')); stamp = 'ok'; } catch (err) { stamp = err.code === 'ENOENT' ? 'none' : 'damaged'; }
    out.upgrade = { stamp, looked: st.lookedAt || null, failed: st.lastResult === 'failed', failures: st.failures || 0, next: st.nextAt || null };
    const shutW = shutIn(root, 'warnings');
    if (shutW) out.unread = [{ what: 'the warnings of the team', why: shutW }];
    out.warnings = W.list(root).filter((w) => !w.acked_by && ['project-held', 'upgrade'].includes(w.kind)).map((w) => ({ kind: w.kind, detail: w.detail, at: w.at }));
    out.refused = WD.refusedInstalls(WD.logRows(root), { installs: require('./self-update.js').installTargets('delivery') }).map((r) => ({ version: r.version, why: r.why }));
    return out;
  },

  pause({ root }) {
    const Goal = require('./goal.js');
    // stricter than activePause: a sheet that does not parse, or a pause that does not verify, is said and not taken as none
    const hold = Goal.mergePause(root, {});
    if (!hold) return { paused: false };
    const { damaged } = Goal.read(root);
    const p = Goal.activePause(root, { warn: false, maxLookups: 0 });
    if (damaged || !p.paused) return { paused: null, why: hold, damaged: / is not (?:JSON|a goal sheet)$/.test(damaged || ''), inGit: gitCopy(root, GOAL, (g) => typeof g === 'object') };
    const e = Goal.read(root).fields.pause || {};
    return { paused: true, stopped: e.value === 'stopped', since: e.at || null };
  },

  // a red main build holds every start that builds the product; read from GitHub, or from the record without it
  ci({ root }) {
    const AN = require('./andon.js');
    const t = teamOf(root);
    let gone = null;
    const no = shutIn(root, 'andon');
    const s = AN.ciState(root, { team: t, gh: (repo, branch) => { const r = AN.ghRuns(repo, branch, { cwd: root, timeoutMs: 8000 }); if (r.unavailable) gone = r.unavailable; return r; } });
    if (!s.red && !s.repo && !no) return { unwatched: true }; // nobody to ask, which is no failed read
    if (!s.red && gone) throw new Error(`GitHub gave no answer (${gone})`);
    if (!s.red && s.source !== 'gh') throw new Error(no || 'GitHub was not read');
    return { red: Boolean(s.red), repo: s.repo, branch: s.branch, since: s.since || null, run: s.run || null, workflows: s.workflows || [] };
  },

  // the open pull requests of the team: work in flight, on which the automatic job starts the roles
  prs({ root, env }) {
    const t = teamOf(root);
    if (!require('./gh-pr.js').productRepoOf(t)) return { open: null };
    const l = require('../team-revive.js').openPrs(t, env, 9000);
    if (l.unreadable) throw new Error(`GitHub gave no answer (${l.unreadable.replace(/^gh pr list --repo \S+ failed: /, '')})`);
    return { open: l.filter((p) => /^team\//.test(String(p.headRefName || ''))).map((p) => p.number) };
  },

  // the tracker, and what rests on it: the stops in force with the area each holds, and the claims of sessions that are
  // gone. The stops are answered without the tracker too: then their areas are not known.
  work({ root, sessions, env }) {
    const B = require('./bd.js');
    const AN = require('./andon.js');
    // no words at all is no answer: an empty tracker says []
    const said = (t) => { if (!t.trim()) throw new Error('bd gave an empty answer'); return t; };
    const benv = B.bdEnv(root, env);
    const bd = B.makeBd({ cwd: root, env: benv, run: (args) => said(sh('bd', ['--readonly', ...args], 9000, { cwd: root, env: benv, killSignal: 'SIGTERM' /* its database puts its files down */ })) });
    const out = { tracker: { ok: true }, stops: [], claims: null, open: null, inProgress: null };
    let beads = null;
    try { beads = bd.list({ all: true }) || []; } catch (err) { const why = B.readError(err, 9000); out.tracker = { ok: false, why, timedOut: /\(timed out\)$/.test(why), missing: err.code === 'ENOENT', none: !fs.existsSync(path.join(root, '.beads')) }; }
    const byId = new Map((beads || []).map((b) => [b.id, b]));
    // the stops are read from the goal sheet, the evidence and the records of causes: one of them unread hides a stop
    let sheet = null;
    try { sheet = JSON.parse(fs.readFileSync(path.join(root, GOAL), 'utf8')); } catch (err) { sheet = err.code === 'ENOENT' ? {} : null; }
    const no = sheet && typeof sheet === 'object' ? shutIn(root, 'andon', 'evidence') : `${GOAL} cannot be read`;
    if (no) out.unread = [{ what: 'every stop in force', why: no }];
    const ledger = AN.read(root);
    if (ledger.problem) out.ledger = ledger.problem;
    out.stops = AN.areaStops(root, { beadOf: (id) => byId.get(id) || null }).map((s) => ({ area: s.area, name: s.areaName, title: s.unreadable ? null : s.title, a3: Boolean(s.a3), missing: s.missing }));
    // an area is a bead id where nobody named it: its title says more. One with neither has no name to print
    for (const s of out.stops) { const a = s.name ? null : byId.get(s.area); s.label = s.name || (a && a.title) || null; if (s.label === 'none') s.label = null; }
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
    const known = require('./watchdog.js').sessions(root, { team: t, live: sessions, env });
    const mine = beads.filter((b) => b.status === 'in_progress' && b.assignee);
    out.away = 0;
    out.unheld = beads.filter((b) => b.status === 'in_progress' && !b.assignee).length;
    out.claims = mine.map((b) => {
      const holder = String(b.assignee).split('/').pop();
      const i = insts.find((x) => x.instance === holder);
      if (i && !i.role.retired && i.role.host !== R.hostOf(env)) { out.away++; return null; } // it runs on another machine
      const dir = (roster[holder] && roster[holder].role_dir) || path.join(root, '..', `${t.project}-team`, holder);
      if (OS.liveOf(holder, { roleDir: dir, live: sessions, prefix: t.prefix }).length || CG.liveClaim(b, { root, team: t, sessions: known })) return null;
      const onTeam = Boolean(i && !i.role.retired);
      return { id: b.id, holder: onTeam ? holder : String(b.assignee), onTeam, since: b.updated_at || b.started_at || null };
    }).filter(Boolean);
    return out;
  },
};

module.exports = { plain, first, readOnly, machine, team };
