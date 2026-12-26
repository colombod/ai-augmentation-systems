// scripts/lib/go-back.js — the owner's two requests about the whole machine: go back to an earlier version of the plugin
// that worked here, and install the newest one, which ends a hold. The words are judged, recorded and carried as for a
// role (lib/break-glass.js); the held version itself is lib/version-target.js's, and the installs are the upgrade's.
// The yes names the version that is gone to, and the job works out everything else in the question again.
// Either begins a damaged record anew. Where the newest runs already, that alone is what the request for it asks and does.
const fs = require('fs');
const path = require('path');
const BG = require('./break-glass.js');
const VT = require('./version-target.js');
const TV = require('./team-versions.js');

const LOCK_MS = 100e3; // under the time the command waits for its answer
const hostOf = (d) => ({ env: BG.envOf(d), home: BG.homeOf(d) });
const configOf = (d) => require('./team-revive.js').configDirOf(BG.envOf(d), BG.homeOf(d));
const iso = (t) => new Date(t).toISOString();
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
// the machine's own time zone, so that the command and the job word one question alike
const zone = () => { try { return /zoneinfo\/(.+)$/.exec(fs.realpathSync('/etc/localtime'))[1]; } catch (err) { return undefined; } };
const day = (t) => { const p = (o) => new Date(t).toLocaleString('en-GB', { timeZone: zone(), ...o }); return `${p({ day: 'numeric', month: 'short' })}, ${p({ hour: '2-digit', minute: '2-digit' })}`; };

// what the machine is held on: { version, since (ms), opening }, or null. A file that cannot be matched holds it too.
function holdOf(d) {
  const t = VT.readTarget(BG.envOf(d), BG.homeOf(d));
  return t && !t.ignored ? VT.targetFile(hostOf(d)) : null;
}
const snapshot = (d, live = [], more = {}) => TV.snapshot({ roots: BG.projects(d), config: configOf(d), live, ...hostOf(d), ...more });
const liveOf = (d) => (typeof d.live === 'function' ? d.live() : d.live !== undefined ? d.live : require('../watchdog.js').liveSessions(BG.envOf(d).DELIVERY_CLAUDE_BIN || 'claude', BG.envOf(d))) || [];
const foldersOf = (snap) => snap.products.flatMap((p) => p.folders.filter((f) => !f.retired).map((f) => ({ ...f, team: p.name, root: p.root })));
const isMachine = (o) => Boolean(o.target);

// ---- the question ----
const GO = 'Break glass: go back to the delivery plugin of ';
const NEWEST = 'Break glass: install the newest delivery plugin (';
const REASON = " The session's reason: ";
const RENEW = 'Break glass: begin the record of break glass anew? ';
const isBox = (text) => [GO, NEWEST, RENEW].some((x) => String(text).startsWith(x)) && String(text).includes(REASON);
const sentence = (action, version) => (action === 'go-back' ? `Break glass: go back to ${version}` : 'Break glass: install the newest version');
function saysIt(text, action, version) {
  const what = action === 'go-back' ? `go back to (?:version )?${version.replace(/\./g, '\\.')}` : 'install the newest(?: (?:version|delivery plugin))?';
  return new RegExp(`^(?:(?:please|yes|ok|okay)[,.:]? )*break (?:the )?glass[:,.]? ${what}(?:,? (?:now|please))*[.!]?$`, 'i').test(String(text).trim());
}
const oldFiles = (d) => BG.projects(d).flatMap((root) => require('./launcher.js').oldTexts(root).map((file) => ({ root, file })));
function goBox(g, r, d, mark) {
  const n = BG.projects(d).length;
  const made = require('./release-record.js').git(VT.keptIn(hostOf(d)), ['show', '-s', '--format=%cI', g.commit]);
  const old = oldFiles(d).length;
  return `${GO}${day(made)} (${g.version})? It ran here for ${many(Math.floor(g.ran / BG.HOUR), 'hour')} without a failure. ${n === 1 ? 'The one project here goes back and stays' : `All ${n} projects go back and stay`} there until you say "install the newest". Open sessions restart when idle.${old ? ` ${many(old, 'file')} of the plugin in these projects ${old === 1 ? 'was changed and is' : 'were changed and are'} written anew; the old text is kept beside it.` : ''}${BG.noDate(mark)}${REASON}${BG.plainWhy(r.why)}`;
}
const REVIEWED = { true: 'Its last change was reviewed.', false: 'It is not on record as reviewed.', null: 'Whether its last change was reviewed is not known here.' };
function newestBox(n, hold, reviewed, r, mark) {
  return `${NEWEST}${n.version}) now?${hold ? ` This ends the hold on ${hold.version || 'an earlier version'}.` : ''} ${REVIEWED[reviewed]}${BG.noDate(mark)}${REASON}${BG.plainWhy(r.why)}`;
}
const renewBox = (r, mark) => `${RENEW}It is damaged, and until then no role can be started, stopped or restarted by break glass. No version changes. Stops that can still be read stay in force, the damaged record is kept, and nothing you said before counts any more.${BG.noDate(mark)}${REASON}${BG.plainWhy(r.why)}`;

// ---- the judgement, in the session and again in the job ----
// -> { ok, target, session, proof } | { refused } | { box, why } | { under: the opening already being done }
// what the machine runs: the held version, else the newest that is installed
const runs = (hold, d) => (hold && hold.version) || TV.newestOf(foldersOf(snapshot(d)).map((f) => f.installed).filter(Boolean)) || 'the version it is on';
const NO_MARKET = 'Ask the host manager to add the marketplace of the plugin again; then say it once more';
const NO_RECORD = 'the record of break glass cannot be read, and without it nothing is done. Ask the host manager to look at it';
function judge(r, d = {}) {
  if (!r || !['go-back', 'newest'].includes(r.action) || typeof r.why !== 'string' || !(r.version === undefined || (r.action === 'go-back' && TV.validVersion(r.version)))) return { refused: 'the request is not complete' };
  const session = BG.sessionAt(r.pid, d);
  if (session.refused) return session;
  const host = hostOf(d);
  const hold = holdOf(d);
  // of a damaged record, what can still be read
  let rec;
  try { rec = BG.record(d); } catch (err) { return { refused: NO_RECORD }; }
  const rows = [...rec.list, ...rec.rest.filter((o) => o.type === 'open')];
  // words older than the last thing done to the machine began or ended something before it, and count no more; nor do
  // words from before a damaged record was begun anew. The file of a hold tells its date where its opening does not.
  const last = (key) => {
    const own = rows.some((o) => o.words_key === key);
    const dated = hold && rows.some((o) => o.id === hold.opening && !BG.latest([o], BG.at(d)).mark);
    const all = [[...(rec.renewed && !own ? [rec.renewed] : []), ...rows.filter((o) => isMachine(o) && o.words_key !== key)], hold && !dated ? [{ id: hold.opening, at: iso(hold.since) }] : []].map((l) => BG.latest(l, BG.at(d)));
    return { since: Math.max(...all.map((x) => x.since)), mark: all.map((x) => x.mark).filter(Boolean).join('-') || null };
  };
  const { mark } = last(null);
  const undated = mark && BG.NO_DATE;
  let options;
  let renews = false; // nothing to install, and a damaged record to begin anew
  try {
    // the same one, not over yet: how it goes is the answer, and no yes is used
    let doing = null;
    try { doing = current(d); } catch (err) { /* a damaged record tells nothing of it */ }
    if (doing && doing.action !== r.action) doing = null;
    if (r.action === 'go-back') {
      const none = VT.FLOOR ? null : VT.problem();
      if (none) return { refused: none };
      if (doing && (!r.version || r.version === doing.target.version)) return { under: doing };
      const now = runs(hold, d);
      if (!TV.validVersion(now)) return { refused: 'which version runs here cannot be read' };
      const lost = VT.lostOnes(now, host, configOf(d)).map((g) => g.version);
      const all = VT.goodOnes(now, host);
      if (lost.length && (r.version ? lost.includes(r.version) : !all.length)) return { refused: `version ${r.version || lost[0]} worked here, but the copy kept of it is gone and could not be fetched again. The machine stays on ${now}. Try again when the network is back, or ask for the newest version` };
      if (!all.length) {
        const oldest = `it already runs the oldest version kept here that worked (${now})`;
        if (VT.proven(now, host) && r.version && TV.compareVersions(r.version, now) === 1) return { refused: `${oldest}. From here only "install the newest" leads up again` };
        if (!hold && VT.belowFloor(now, host)) return { refused: `the earlier versions that worked here are from before "go back" existed, so there is none to go back to yet; it is possible from the next release on. It runs ${now}` };
        return { refused: VT.proven(now, host) ? oldest : `no earlier version has run here for an hour without a failure, so there is none to go back to. It runs ${now}` };
      }
      const list = all.filter((g) => !r.version || g.version === r.version);
      if (!list.length) return { refused: `${r.version} is not kept here as an earlier version that worked. Kept: ${all.map((g) => g.version).join(', ')}` };
      options = list.map((g) => ({ mine: { session, target: { commit: g.commit, version: g.version }, from: now }, box: goBox(g, r, d, mark), undated, says: (text) => saysIt(text, r.action, g.version) }));
    } else {
      const now = runs(hold, d);
      // a hold ends only with the newest version, never by losing the record it rests on
      const may = Boolean(rec.damaged) && !hold && TV.validVersion(now);
      let n = null;
      try { n = VT.newest(configOf(d), host); } catch (err) { if (!may) return { refused: err.market ? `${err.message}. The machine stays on ${now}. ${NO_MARKET}` : `the newest version could not be fetched. The machine stays on ${now}. Try again when the network is back` }; }
      if (n && doing && doing.target.version === n.version) return { under: doing };
      const on = hold ? [] : foldersOf(snapshot(d));
      const level = !n || (on.length && on.every((f) => f.installed && TV.compareVersions(f.installed, n.version) >= 0));
      if (level && !may) return { refused: `it runs the newest already (${n.version})` };
      renews = Boolean(level);
      const says = (text) => saysIt(text, r.action);
      if (renews) options = [{ mine: { session, target: { version: now }, renews }, box: renewBox(r, mark), undated, says, boxOnly: 'the record of break glass is damaged, and then the owner answers the box' }];
      else {
        const reviewed = require('./release-record.js').reviewed({ roots: BG.projects(d), repo: n.repo, dir: n.dir, sha: n.commit });
        options = [{ mine: { session, target: { commit: n.commit, version: n.version } }, box: newestBox(n, hold, reviewed, r, mark), undated, says, boxOnly: !reviewed && 'the newest version is not on record as reviewed, and then the owner answers the box' }];
      }
    }
  } catch (err) { return { refused: BG.first(err) }; }
  const j = BG.spoken(session, options, d, () => rows, (key) => (renews && rows.some((o) => o.words_key === key) ? Infinity : last(key).since)); // a yes that is on the damaged record was used
  if (j.refused || !j.target) return j;
  const why = r.action === 'go-back' ? VT.problem(configOf(d), j.target, host) : null;
  return why ? { refused: why.includes('marketplace that updates') ? `${why}. ${NO_MARKET}` : why } : j;
}

// ---- the job's side ----
// A new record in the place of a damaged one: the stops still in force go along, and the damaged file stays beside it.
// { file, swap }: swap puts it in place in one step and returns what undoes that.
function renew(rec, d) {
  const real = BG.ledgerFile(d);
  const stamp = iso(BG.at(d)).replace(/[:.]/g, '-');
  const file = `${real}.new-${process.pid}`;
  const aside = `${real}.damaged-${stamp}`;
  fs.rmSync(file, { force: true });
  const to = { ...d, ledger: file };
  BG.append(to, { type: 'renewed', at: iso(BG.at(d)), was: path.basename(aside), why: rec.broken });
  const bare = ({ hash, prev, tries, trying, last, how, done, closed, ...o }) => o;
  const ids = new Set();
  for (const o of [...rec.list, ...rec.rest]) {
    if (o.action !== 'stop' || !(Date.parse(o.ends) > BG.at(d)) || typeof o.project !== 'string' || !BG.stoppedUntil(o.project, o.role, d)) continue;
    // each an opening of its own there, whatever became of its type and its id. carried: written here alone, and its words
    // were used (lib/break-glass.js judge)
    const id = typeof o.id === 'string' && !ids.has(o.id) ? o.id : `bg-${require('crypto').randomBytes(4).toString('hex')}`;
    ids.add(id);
    BG.append(to, { ...bare(o), type: 'open', id, carried: true });
    if (o.last) BG.append(to, bare(o.last));
  }
  return { file, to, swap: () => { fs.copyFileSync(real, aside); fs.renameSync(file, real); return () => { fs.copyFileSync(aside, `${real}.tmp`); fs.renameSync(`${real}.tmp`, real); }; } };
}
// The files that would not know the hold are written anew by their own writers, each with its old text kept beside it.
function rewrite(d) {
  const { PLUGIN_ROOT } = require('./plugin-version.js');
  const config = BG.envOf(d).CLAUDE_CONFIG_DIR || null;
  for (const { root, file } of oldFiles(d)) {
    fs.copyFileSync(file, `${file}.old-${iso(BG.at(d)).replace(/[:.]/g, '-')}`);
    if (path.basename(file) === 'job.js') { fs.writeFileSync(`${file}.tmp`, require('../watchdog.js').shimBody(root, PLUGIN_ROOT, config), { mode: 0o755 }); fs.renameSync(`${file}.tmp`, file); } else {
      const why = path.basename(file) === 'role-gate.js' ? require('./role-hook.js').ensureStub(root, PLUGIN_ROOT, config) : require('./launcher.js').ensureLauncher(root, PLUGIN_ROOT, config);
      if (why) throw new Error(why);
    }
  }
  const left = oldFiles(d);
  if (left.length) throw new Error(`${left[0].file} does not know which version the machine is held on, and could not be written anew`);
}

const undone = (o) => Boolean(o.last && o.last.changed === false); // refused before anything was changed
const began = (o) => `${o.action === 'go-back' ? 'Going back to' : 'Installing'} ${o.target.version} began, ${BG.hm(Date.parse(o.at))}.`;
// With the host's upgrade lock held. The opening is on record before anything is changed. The new hold stands before an
// earlier one is closed, so that no moment is without one.
function begin(j, r, d) {
  const host = hostOf(d);
  const now = iso(BG.at(d));
  const rec = BG.record(d);
  const fresh = rec.damaged ? renew(rec, d) : null;
  const to = fresh ? fresh.to : d;
  try {
    const o = BG.open(j, r, to);
    if (o.refused) return { ok: false, text: `Not done: ${o.refused}.` };
    const back = r.action === 'go-back';
    const end = (list) => { for (const x of list) if (x.action === 'go-back' && !x.closed && x.id !== o.id) BG.append(to, { type: 'close', id: x.id, at: now, by: o.id }); };
    let why = null;
    try {
      if (back) {
        rewrite(d);
        why = VT.setTarget(configOf(d), { ...j.target, reason: BG.plainWhy(r.why), opening: o.id, since: now }, host, fresh && fresh.swap);
        if (!why && !fresh) end(BG.openings(d));
      } else {
        end(BG.openings(to));
        if (fresh) fresh.swap();
        VT.endTarget(host);
      }
    } catch (err) { why = BG.first(err); }
    // what holds the machine now says whether it began, not which step failed
    if (why && (back ? (VT.readTarget(host.env, host.home) || {}).opening !== o.id : holdOf(d))) {
      const text = `Not done: ${why.replace(/\.$/, '')}. The version stays as it was.`;
      if (!fresh) BG.append(d, { type: 'refused', id: o.id, try: o.try, at: now, changed: false, text });
      return { ok: false, text };
    }
    if (d.asked) d.asked.machine = true;
    return { ok: true, began: true, id: o.id, text: [began({ ...j, action: r.action, at: now }), fresh ? 'The record of break glass was damaged: a new one is begun, and the old one is kept beside it.' : '', why ? `One step after it is left (${why}); it changes nothing of this, and every pass goes on with the installs.` : ''].filter(Boolean).join(' ') };
  } finally { if (fresh) fs.rmSync(fresh.file, { force: true }); }
}
// The record alone, on the same words and under the same lock. Its end is written before it takes the damaged one's place,
// so that there is no moment with the one and not the other. No install follows, and what the upgrade knows stays.
const RENEWED = 'renewed';
function renewed(j, r, d) {
  let fresh = null;
  try {
    fresh = renew(BG.record(d), d);
    const o = BG.open(j, r, fresh.to);
    if (o.refused) return { ok: false, text: `Not done: ${o.refused}.` };
    const text = `Done: the record of break glass is begun anew, ${BG.hm(BG.at(d))}. The damaged one is kept, and stops that can still be read stay in force. No version was changed. What the owner said before this counts no more.`;
    BG.append(fresh.to, { type: 'done', id: o.id, try: o.try, at: iso(BG.at(d)), how: RENEWED, text });
    fresh.swap();
    return { ok: true, id: o.id, text };
  } catch (err) { return { ok: false, text: 'Not done: a new record of break glass could not be written, and the damaged one stays as it was. Ask the host manager whether the disk of this machine is full.' }; } finally { if (fresh) fs.rmSync(fresh.file, { force: true }); }
}
function handle(r, d) {
  const AU = require('./auto-upgrade.js');
  const { env, home } = hostOf(d);
  const no = (why) => ({ ok: false, text: `Not done: ${why}.` });
  const again = (j) => (j.under ? { ok: true, began: true, id: j.under.id, text: began(j.under) } : no(j.refused || `the automatic job looked again, and ${j.why}`));
  let j = judge(r, d);
  if (!j.ok) return again(j);
  const sleep = d.sleep || ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  const take = () => AU.take(env, home, { now: iso(BG.at(d)) });
  let lock = take();
  for (let waited = 0; lock.held && waited < LOCK_MS; waited += 2000) { sleep(2000); lock = take(); }
  if (lock.held) return no('an update is under way. The yes was not used: ask again in some minutes');
  try {
    // what the upgrade before it changed is read again
    j = judge(r, d);
    return j.ok ? (j.renews ? renewed : begin)(j, r, d) : again(j);
  } catch (err) { return no(BG.first(err)); } finally { try { lock.release(); } catch (err) { /* it is over by itself in time */ } }
}

// ---- how it went ----
// The last request about the machine that is not over: a hold that is not level yet, or an install that is not done
function current(d) {
  const o = BG.openings(d).filter(isMachine).pop();
  if (!o || o.done || o.closed) return null;
  const hold = holdOf(d);
  return (o.action === 'go-back' ? hold && hold.opening === o.id : !hold && BG.at(d) - Date.parse(o.at) < 24 * BG.HOUR) ? o : null;
}
// After each pass's upgrade, whichever project's: the end is recorded once. failed: ["<project>/<instance>: why"] of
// that upgrade, and of no earlier one. -> lines for the job's log
function finish(d, failed = []) {
  const o = current(d);
  if (!o) return [];
  const R = require('./team-revive.js');
  const host = hostOf(d);
  const snap = snapshot(d, liveOf(d), { loadedOf: d.loadedOf || TV.loadedVersion(configOf(d), { loadedInstalled: R.loadedInstalled, ...host }) });
  const all = foldersOf(snap);
  const there = (f) => { const c = f.installed ? TV.compareVersions(f.installed, o.target.version) : null; return c === 0 || (c === 1 && o.action === 'newest'); };
  const left = all.filter((f) => !there(f));
  const unread = snap.products.filter((p) => p.problem).map((p) => p.problem);
  const done = all.length > 0 && !left.length && !unread.length;
  const v = done && o.action === 'newest' ? TV.newestOf(all.map((f) => f.installed)) : o.target.version;
  const { title } = require('./look.js');
  const count = `${all.length - left.length} of ${many(all.length, 'folder')}`;
  let text;
  if (done) {
    const old = all.map((f) => f.session).filter((s) => s && s.old);
    const idle = old.filter((s) => s.idle).length;
    const was = [...new Set(old.map((s) => s.loaded))];
    const parts = [idle && `${idle} ${idle === 1 ? 'restarts' : 'restart'} when idle`, old.length - idle && `${old.length - idle} ${old.length - idle === 1 ? 'is' : 'are'} at work`].filter(Boolean).join(', ');
    text = `Done: ${v} on ${count}.${old.length ? ` ${many(old.length, 'session')} still ${old.length === 1 ? 'runs' : 'run'} ${was.length === 1 && TV.validVersion(was[0]) ? was[0] : 'another version'}: ${parts}.` : ''}${o.action === 'go-back' ? ' It is held until you say: install the newest.' : ''}`;
  } else {
    if (!failed.length && !unread.length) return []; // the upgrade has not come to them yet
    const x = left[0];
    const why = x && (failed.find((f) => f.startsWith(`${x.team}/${x.instance}: `)) || failed.find((f) => f.startsWith(`${x.root}: `)) || '').replace(/^\S+: /, '');
    text = `Not done: ${count}.${x ? ` The ${title(x.instance)}'s of ${x.team} failed${why ? ` (${BG.short(why, 160)})` : ''}; it starts nothing, and every pass tries again.` : ` ${BG.short(unread[0], 200)}.`}${left.length > 1 ? ` So did ${left.length - 1} more.` : ''}`;
  }
  let wrote = null;
  BG.append(d, () => { const now = BG.openings(d).find((y) => y.id === o.id); return now.done || now.closed || (now.last && now.last.text === text) ? null : (wrote = { type: done ? 'done' : 'refused', id: o.id, at: iso(BG.at(d)), text }); });
  return wrote ? [`Break glass: ${text}`] : [];
}
// what became of the opening `id`: { text, done } once the job has said it, else null
function endOf(id, d) {
  const o = BG.openings(d).find((x) => x.id === id);
  return o && o.last && !o.trying ? { text: o.last.text, done: o.done } : null; // the end of an earlier try is not this one's
}
// ---- what the owner hears ----
// The one line said while the machine is held, or null. The newest is the one the hourly look read last: nothing is fetched.
function heldLine(d) {
  const hold = holdOf(d);
  if (!hold) return null;
  const t = VT.readTarget(BG.envOf(d), BG.homeOf(d));
  if (t && t.bad) return 'Which version this machine is held on cannot be read, so nothing is installed. The owner says "install the newest" to put that right.';
  let newer = '';
  try { const n = VT.newest(configOf(d), hostOf(d), { fetch: false }).version; if (TV.compareVersions(n, hold.version) === 1) newer = `; the newest is ${n}`; } catch (err) { /* not read yet */ }
  return `Held on ${hold.version} since ${day(hold.since).split(',')[0]}, on your word${newer}.`;
}
// The one project whose Chief of Staff tells the owner of this machine's version: { root, chief }, or null
function teller(d) {
  const M = require('./manifest.js');
  const { chiefOf } = require('./watchdog.js');
  const all = BG.projects(d).map((root) => ({ root, team: BG.teamAt(root) })).filter((x) => x.team).map((x) => ({ root: x.root, chief: chiefOf(x.team), served: M.servingProject(x.team) })).filter((x) => x.chief);
  return all.find((x) => !x.served) || all[0] || null;
}
// the held line for the one project that tells it, else null
const heldFor = (root, d) => { const line = heldLine(d); const to = line && teller(d); return !to || BG.real(to.root) === BG.real(root) ? line : null; };
// After each pass: each begin and end is told to the owner once, whoever asked for it; and while the machine is held, a
// version newer than the one that was left is asked about, once for each and at most once a day. -> lines for the log
function tell(d) {
  const rows = BG.openings(d).filter(isMachine);
  const o = rows[rows.length - 1];
  const to = o && teller(d);
  if (!to) return [];
  const file = path.join(require('./host-manager.js').stateDir(BG.envOf(d), BG.homeOf(d)), 'version-told.json');
  const now = BG.at(d);
  // a role that is open is woken with it; one that is not is not started for it, nor its team: the briefing and look.js say it
  const send = (summary, message) => require('./inbox.js').queue(to.root, { to: to.chief, from: 'break glass (host job)', at: iso(now), summary, message, quiet: !foldersOf(snapshot(d, liveOf(d))).some((f) => f.root === to.root && f.instance === to.chief && f.session) });
  // the jobs of two projects end at the same time
  return require('./lock.js').withLock(`${file}.lock`, () => {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (err) { s = {}; }
    const out = [];
    const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(s)); fs.renameSync(`${file}.tmp`, file); };
    const text = o.last && !o.trying ? o.last.text : began(o);
    if (!(s.id === o.id && s.text === text) && (current(d) || now - Date.parse(o.last ? o.last.at : o.at) < 24 * BG.HOUR)) {
      send(o.how === RENEWED ? 'the record of break glass is begun anew' : `the version of the plugin on this machine: ${o.action}`, `Tell the owner now, in one line: ${s.id === o.id || o.how === RENEWED || !o.last || o.trying || undone(o) ? '' : `${began(o)} `}${text} It was asked for in ${o.session_role ? `the session of ${o.session_role}` : 'a session without a role'}, on the owner's words "${o.quote}". If the owner says they did not ask for it, tell the host manager.`);
      Object.assign(s, { id: o.id, text });
      save();
      out.push(`Break glass: ${to.chief} is told to pass it on to the owner.`);
    }
    const hold = holdOf(d);
    if (hold && o.done && !(s.asked && Math.abs(now - Date.parse(s.asked.at)) < 24 * BG.HOUR)) {
      const from = rows.map((x) => x.action).lastIndexOf('newest') + 1;
      const left = TV.newestOf(rows.slice(from).map((x) => x.from).filter(Boolean));
      let n = null;
      try { n = VT.newest(configOf(d), hostOf(d), { fetch: false }); } catch (err) { n = null; }
      if (n && left && TV.compareVersions(n.version, left) === 1 && (s.asked || {}).version !== n.version) {
        const reviewed = require('./release-record.js').reviewed({ roots: BG.projects(d), repo: n.repo, dir: n.dir, sha: n.commit });
        if (reviewed !== false) {
          send(`version ${n.version} is out while this machine is held on ${hold.version}`, `Ask the owner once whether to install version ${n.version} of the plugin. It is newer than ${left}, which the owner left; the machine is held on ${hold.version}. ${REVIEWED[reviewed]} Run ${require('./launcher.js').scriptCommand('break-glass.js', to.root)} newest --why 'a newer version is out', and show the owner the question box it prints, word for word. Until the owner answers Yes nothing newer is installed.`);
          s.asked = { version: n.version, at: iso(now) };
          save();
          out.push(`Break glass: ${to.chief} is told to ask the owner about version ${n.version}.`);
        }
      }
    }
    return out;
  }, { waitMs: 10e3, staleMs: 60e3, strict: true });
}
// one plain clause for status, the briefing and look
function told(o) {
  const v = o.target.version;
  const at_ = BG.hm(Date.parse(o.at));
  if (o.how === RENEWED) return `began the damaged record of break glass anew at ${at_}`;
  if (undone(o) && !o.trying) return `tried to ${o.action === 'go-back' ? `go back to version ${v}` : `install the newest version, ${v},`} at ${at_}, and nothing was changed`;
  const how = o.done ? '' : o.last && !o.trying && !undone(o) ? ', and it is not done everywhere yet' : ', and how it ended is not recorded yet';
  return o.action === 'go-back' ? `${o.done ? 'went' : 'began to go'} back to version ${v} at ${at_}${how}` : `${o.done ? 'installed' : 'began to install'} the newest version, ${v}, at ${at_}${how}`;
}

module.exports = { judge, handle, finish, tell, teller, heldLine, heldFor, current, endOf, holdOf, told, began, sentence, saysIt, isBox };
