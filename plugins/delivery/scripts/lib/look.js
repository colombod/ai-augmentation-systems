// scripts/lib/look.js — what look.js says about the facts it read: the problems, worst first, each with what a person
// notices, the cause, the one next step, who may do it and the command. Nothing is read here (lib/look-parts.js reads).
const path = require('path');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ago = (t) => { const m = Math.max(0, Math.round(t / MIN)); return m < 90 ? s(m, 'minute') : m < 48 * 60 ? s(Math.round(m / 60), 'hour') : s(Math.round(m / 1440), 'day'); };
const some = (list, n = 4) => (list.length <= n ? list.join(', ') : `${list.slice(0, n).join(', ')} and ${list.length - n} more`);
const stopAt = (x) => (/[.!?]$/.test(x) ? x : `${x}.`);
const short = (x, n = 60) => (String(x).length <= n ? String(x) : `${String(x).slice(0, n - 3).trimEnd()}...`);
// 'builder-2' is Builder 2; the id 'delivery-lead' is the Delivery Manager
const title = (i) => String(i).replace(/^delivery-lead/, 'delivery-manager').split('-').map((w) => (w === 'of' ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

const PARTS = { manifest: 'the team file', roles: 'which roles run', versions: 'the plugin versions', folder: 'the project folder', job: 'the automatic job', pause: "the owner's pause", ci: 'the main build', work: 'the work tracker' };
// what no command and no role may do today: the repair is not built, or a limit forbids it
const NOBODY = 'nobody may do this today';
const TERMINAL = 'a person at a terminal';

// level: 1 the team does not work, 2 a part of it does not, 3 it works and this needs somebody
function teamProblems({ root, parts, now, scripts, tilde }) {
  const v = (k) => (parts[k] && parts[k].ok ? parts[k].v : null);
  const problems = [];
  const fine = [];
  const add = (level, what, cause, next, who, command) => problems.push({ level, what, cause, next, who, ...(command ? { command } : {}) });
  const q = (p) => (/^[\w./~@:+-]+$/.test(p) ? p : `'${p}'`);
  const cmd = (script, args) => `node ${q(tilde(path.join(scripts, script)))} ${args} --project ${q(tilde(root))}`;
  const m = v('manifest');
  const roles = v('roles');
  const job = v('job');
  const work = v('work');
  const pause = v('pause');
  const ver = v('versions');
  const chief = roles && roles.chief;
  const chiefUp = Boolean(chief && chief.running);
  const boss = !roles ? `the Chief of Staff, or ${TERMINAL}` : chiefUp ? `the Chief of Staff of ${chief.project}, who is running` : `${TERMINAL} (${chief ? `the Chief of Staff of ${chief.project} is not running` : 'this team has no Chief of Staff'})`;
  // a step only a role of the team may take waits for that role to run
  const runs = (id) => Boolean(roles && roles.roles.some((r) => r.role === id && r.running));
  const by = (...ids) => { const up = ids.find(runs); return up ? `the ${title(up)}, who is running` : `the ${ids.map(title).join(' or the ')}${roles ? `, once started (${ids.length > 1 ? 'neither runs' : 'not running'})` : ''}`; };

  // ---- the team file ----
  if (m && m.gone) { add(1, 'The project folder is not on this machine.', `there is no folder ${tilde(root)}`, "Put the folder back, or correct the path. Taking a team off the machine's list has no command yet", TERMINAL); return { problems, fine, dead: true }; }
  if (m && m.none) { add(1, 'There is no team in this folder.', `${tilde(root)} has no .delivery folder`, 'Name the project folder of a team; without --project, look shows every team on this machine', 'you'); return { problems, fine, dead: true }; }
  const back = m && (m.inGit ? `git -C ${q(tilde(root))} checkout HEAD -- .delivery/team/team.json` : null);
  if (m && (m.absent || m.damaged)) {
    add(1, m.absent ? 'No role can work: the file that says who is on the team is gone.' : 'No role can work: the file that says who is on the team is damaged.', m.absent ? '.delivery/team/team.json is not in the project folder' : `.delivery/team/team.json cannot be read (${m.damaged})`,
      m.inGit ? "Put back git's last copy" : 'Write it again: git holds no copy of it', m.inGit ? TERMINAL : `the owner with a new team file, at a terminal`, back);
  } else if (m && m.problems.length) add(2, `The team file has ${s(m.problems.length, 'mistake')}.`, m.problems[0], 'Correct .delivery/team/team.json', `the Chief of Staff, or ${TERMINAL}`);
  if (m && m.rosterDamaged) add(2, 'The record of which session holds which role is damaged.', '.delivery/team/roster.json is not JSON', 'Nothing by hand: the next plugin script that reads it sets it aside, and each role writes its line again when it starts', 'the automatic job');

  // ---- the owner's pause ----
  const paused = Boolean(pause && pause.paused);
  if (pause && pause.paused === null) add(1, 'No change is merged: the pause cannot be read.', pause.why, "Say again whether the team is paused; the team then records it", 'the owner, to the Product Manager');

  // ---- the roles ----
  const down = roles ? roles.roles.filter((r) => !r.running) : [];
  const up = roles ? roles.roles.filter((r) => r.running) : [];
  const busy = !work || !work.tracker.ok || work.open || work.inProgress || (roles && roles.waiting.length);
  if (roles && roles.none) add(1, 'No role of this team runs on this machine.', roles.none, 'Set DELIVERY_HOST to the name the team file gives this machine', TERMINAL);
  if (roles && down.length && !paused && busy) {
    const lead = down.find((r) => r.role === 'delivery-lead') || down[0];
    const folderOf = (i) => (ver ? ver.folders.find((x) => x.instance === i) : null);
    const f = folderOf(lead.instance);
    const oldFolder = f && f.state !== 'current';
    const flying = roles.waiting.length || (work && work.inProgress);
    const full = roles.servers !== null && roles.servers >= roles.cap;
    const dayFull = /most a day allows/.test(lead.held || '');
    const cause = lead.skip || lead.held || (full ? `${s(roles.servers, 'role session')} run on this machine and ${roles.cap} is the most this team allows` : null)
      || (oldFolder ? `the ${title(lead.instance)}'s folder has ${f.installed ? `plugin ${f.installed}` : 'no plugin'}, the release is ${ver.reference}, and no session starts from another version` : null)
      || (job && !job.installed ? 'no automatic job is installed to start them' : null)
      || (flying ? 'the automatic job has not started them yet' : 'the automatic job starts roles only while work is in progress, and no item is claimed: open items alone start nobody');
    const what = up.length ? `${down.length} of ${s(roles.roles.length, 'role')} ${down.length === 1 ? 'does' : 'do'} not run: ${some(down.map((r) => title(r.instance)), 6)}.` : `Nobody is working: none of the ${s(roles.roles.length, 'role')} runs.`;
    let step = [`Start the ${title(lead.instance)}${down.length > 1 ? ' first, then the others the same way' : ''}`, boss, cmd('team-revive.js', `start --only ${lead.instance}`)];
    if (lead.skip) step = ['Mend that; a start is refused until then', TERMINAL, null];
    else if (dayFull) step = ['Wait: no command goes past the limit', NOBODY, null];
    else if (lead.held) step = ['Wait until then, and look again', NOBODY, null];
    else if (full) step = ['End a role session that is not needed, or raise budget.role_servers_cap in the team file', 'the owner', null];
    else if (oldFolder) step = ['Bring the team onto the release', boss, cmd('upgrade-teams.js', '')];
    add(!up.length || down.some((r) => r.role === 'delivery-lead') ? 1 : 2, what, cause, ...step);
  } else if (roles && roles.roles.length) fine.push(down.length ? `${up.length} of ${s(roles.roles.length, 'role')} run${paused ? '' : ', and no work waits'}` : `all ${s(roles.roles.length, 'role')} run`);
  for (const r of up.filter((x) => x.twice)) add(2, `The ${title(r.instance)} runs twice.`, r.twice, 'Close one of the two sessions', TERMINAL);

  // ---- the automatic job ----
  if (job) {
    const silent = job.last !== null && now - job.last > Math.max(30 * MIN, 3 * job.every * 1000);
    const pass = job.last === null ? 'it has never run' : `its last run was ${ago(now - job.last)} ago`;
    const again = ['Install it', boss, cmd('watchdog.js', 'install --apply')];
    if (!job.installed) add(2, 'Nothing wakes, starts or upgrades this team by itself.', `its automatic job is not installed${job.last === null ? '' : `; ${pass}`}`, ...again);
    else if (job.timer && job.timer !== 'running') add(2, 'Nothing wakes, starts or upgrades this team by itself.', `the timer of its automatic job is ${job.timer === 'absent' ? 'not known to systemd' : 'stopped'}; ${pass}`, 'Install it again', ...again.slice(1));
    else if (silent || job.last === null) add(2, 'The automatic job does not run.', `${job.timer ? 'its timer is on, and ' : ''}${pass}`, 'Install it again', ...again.slice(1));
    else fine.push(`the automatic job ran ${ago(now - job.last)} ago`);
    if (job.installed && job.timerWhy) add(3, 'Whether the timer of the automatic job is on could not be asked.', job.timerWhy, 'Look again from a normal login on this machine', TERMINAL);
    const u = job.upgrade;
    const looks = ['Run the upgrade by hand', boss, cmd('upgrade-teams.js', '')];
    if (u.stamp === 'damaged') add(3, 'When the plugin last looked for a new version is not known.', 'its record is damaged', 'Nothing by hand: the next look writes it again', 'the automatic job');
    else if (u.failed) add(3, 'The plugin could not bring itself up to date.', `the last look for a new version failed (${s(u.failures, 'time')} in a row)${u.next ? `; the next try is after ${String(u.next).slice(0, 16).replace('T', ' ')} UTC` : ''}`, ...looks);
    else if (job.installed && u.looked && now - Date.parse(u.looked) > DAY) add(3, `No look for a new version for ${ago(now - Date.parse(u.looked))}.`, 'the automatic job makes one every hour, and did not', ...looks);
    for (const w of job.warnings) if (w.kind === 'project-held' || !u.failed) add(3, w.kind === 'project-held' ? 'This team is held back from upgrades.' : 'An upgrade of this team was not finished.', w.detail, ...(w.kind === 'project-held' ? ['Mend what it names; the next hourly look then goes on', TERMINAL] : looks));
    for (const r of job.refused.slice(0, 1)) add(3, `Version ${r.version} was not installed.`, r.why || 'the automatic job refused it', 'Merge the release through its review, so that the job may take it', 'the Delivery Manager of the plugin');
  }

  // ---- versions ----
  if (ver) {
    const gone = ver.folders.filter((x) => x.state === 'no install');
    const off = ver.folders.filter((x) => ['behind', 'unreadable'].includes(x.state));
    const old = ver.folders.filter((x) => x.session && x.session.old);
    const bits = [];
    if (gone.length) bits.push(`no plugin in the folder of ${some(gone.map((x) => title(x.instance)))}`);
    if (off.length) bits.push(`an old one in the folder of ${some(off.map((x) => `${title(x.instance)} (${x.installed})`))}`);
    if (old.length) bits.push(`${some(old.map((x) => title(x.instance)))} still run${old.length === 1 ? 's' : ''} ${[...new Set(old.map((x) => x.session.loaded))].join(', ')}`);
    if (bits.length) add(gone.length || off.length ? 2 : 3, `Not everybody is on plugin ${ver.reference}.`, bits.join('; '), old.length && !gone.length && !off.length ? 'Restart onto the release; the job does it by itself when the session is idle' : 'Bring the team onto the release', boss, cmd('upgrade-teams.js', ''));
    else if (ver.folders.length) fine.push(`every folder is on plugin ${ver.reference}, the newest this machine knows${job && job.upgrade.looked ? ` (it last looked ${ago(now - Date.parse(job.upgrade.looked))} ago)` : ''}`);
  }

  // ---- the project folder ----
  const fo = v('folder');
  if (fo) {
    const at = fo.fetched ? `, as fetched ${ago(now - fo.fetched)} ago` : '';
    const off = [];
    if (fo.git && fo.remote && fo.main && fo.branch !== fo.main) off.push(fo.branch ? `it is on the branch ${fo.branch}` : 'it is on no branch');
    if (fo.behind) off.push(`it is ${s(fo.behind, 'change')} behind`);
    if (fo.ahead) off.push(`it holds ${s(fo.ahead, 'change')} the remote does not have`);
    if (!fo.git) fine.push('the project folder is not a git repository');
    else if (!fo.remote) fine.push('the project folder has no remote');
    else if (!fo.main) add(3, 'The project folder cannot be compared with its remote.', 'its main branch was never fetched', 'Fetch it', TERMINAL, `git -C ${q(tilde(root))} fetch origin`);
    else if (off.length) {
      const own = fo.ahead || fo.branch !== fo.main;
      add(3, `The project folder is not the same as the remote's ${fo.main}.`, `${fo.why ? `${stopAt(fo.why)} Now ` : ''}${off.join(', ')}${at}`,
        own ? `Publish or set aside what is only here, then go back to ${fo.main}` : fo.why ? 'Clear what it names; the hourly look then brings it up to date' : job && !job.installed ? 'Install the automatic job, which brings it up to date' : 'Nothing by hand: the hourly look brings it up to date',
        own || fo.why ? TERMINAL : job && !job.installed ? boss : 'the automatic job', own || fo.why ? `git -C ${q(tilde(root))} status` : null);
    } else fine.push(`the project folder is up to date${at}`);
  }

  // ---- what holds work ----
  const ci = v('ci');
  if (ci && ci.red) add(1, 'No new build work may start: the build of the main branch is red.', `${some(ci.workflows) || 'a check'} fails on ${ci.branch}${ci.since ? ` since ${String(ci.since).slice(0, 16).replace('T', ' ')} UTC` : ''}`, 'Mend the build; everything else waits for it', by('delivery-lead'), ci.run && ci.repo ? `gh run view ${String(ci.run).replace(/\D/g, '')} -R ${ci.repo}` : null);
  else if (ci) fine.push('the main build is not red');
  if (work) {
    const t = work.tracker;
    if (!t.ok) {
      const what = 'No work can be read, claimed or finished: the work tracker does not answer.';
      if (t.none) add(1, what, 'there is no .beads folder in the project', 'Put the folder back from a copy; no command does it', NOBODY);
      else if (t.missing) add(1, what, 'the program bd is not on this machine, or not on the PATH', 'Install bd, or put it on the PATH', TERMINAL, 'bd version');
      else if (t.timedOut) add(1, what, t.why, 'Look again in a minute: another program may hold it. If it stays, no command mends it', `${NOBODY}, if it stays`);
      else add(1, what, t.why, 'It needs a repair, and no command makes one', NOBODY);
    } else fine.push(`the tracker answers (${s(work.open, 'open item')}, ${work.inProgress} in progress)`);
    if (work.ledger) add(2, 'The record of stops cannot be read in full.', work.ledger, 'It needs a repair, and no command makes one', NOBODY);
    if (work.stops.length) {
      const n = work.stops.length;
      const by1 = new Map();
      for (const x of work.stops) by1.set(x.label, (by1.get(x.label) || 0) + 1);
      const known = work.stops.filter((x) => x.title);
      const areas = [...by1].sort((a, b) => b[1] - a[1]).map(([k, c]) => `${short(k, 50)}${c > 1 ? ` (${c})` : ''}`);
      const noRecord = work.stops.filter((x) => !x.a3).length;
      // a later check passed (lib/goal.js andonState); a record can still ask for more than that, a merged guard or a
      // whole criterion proven, and only its reader can tell
      const mended = work.stops.filter((x) => x.missing === 'a closed A3').length;
      add(2, known.length ? `No new work may start in ${s(areas.length, 'area')}: ${some(areas, 3)}.` : `${s(n, 'stop')} ${n === 1 ? 'holds' : 'hold'} work; which areas is not known without the tracker.`,
        `${s(n, 'failed check')} stopped it, and each stop stays until its cause is recorded and a new check passes${noRecord ? `; ${noRecord === n ? (n === 1 ? 'it has' : 'all have') : `${noRecord} have`} no cause record yet` : ''}${mended ? `; a later check passed for ${mended}, whose ${mended === 1 ? 'record may still ask' : 'records may still ask'} for more` : ''}`,
        'Read each record, and close it only when what it asks for is met', by('delivery-lead', 'product-manager'), cmd('a3.js', 'list'));
    } else if (t.ok) fine.push('no stop is in force');
    const held = work.claims || [];
    const away = held.filter((c) => c.onTeam);
    const never = held.filter((c) => !c.onTeam);
    if (away.length && paused) fine.push(`${s(away.length, 'claimed item')} ${away.length === 1 ? 'waits' : 'wait'} for the pause to end`);
    else if (away.length) { const h = [...new Set(away.map((c) => c.holder))]; add(2, `${s(away.length, 'item')} ${away.length === 1 ? 'waits' : 'wait'} for a role that does not run.`, `claimed by ${some(h.map(title))}: ${some(away.map((c) => c.id))}`, `Start the ${title(h[0])}${h.length > 1 ? ', then the others the same way' : ''}, who then goes on`, boss, cmd('team-revive.js', `start --only ${h[0]}`)); }
    if (never.length) add(2, `${s(never.length, 'item')} ${never.length === 1 ? 'is' : 'are'} held by a session that no longer runs.`, `claimed by ${some([...new Set(never.map((c) => c.holder))])}, not on the team now: ${some(never.map((c) => c.id))}`, 'Release each one', by('delivery-lead'), `bd update ${never[0].id} --append-notes "its session is gone" --status open`);
    if (work.claims && !held.length && work.inProgress) fine.push('every claimed item has a session behind it');
  }
  return { problems, fine, paused: paused ? pause : null };
}

// The parts nobody could read, one line for each reason. What rests on the team file is not said again when that is it.
function unreadOf(parts, broken) {
  const byWhy = new Map();
  for (const [k, p] of Object.entries(parts)) if (!p.ok) { const why = broken && ['roles', 'versions', 'ci', 'work', 'pause', 'job'].includes(k) && !/no answer within/.test(p.why) ? 'the team file must be mended first' : p.why; byWhy.set(why, [...(byWhy.get(why) || []), k]); }
  return [...byWhy].map(([why, ks]) => ({ parts: ks, why, line: `Could not read ${ks.map((k) => PARTS[k] || k).join(', ')}: ${stopAt(why)}` }));
}

function lookTeam(t, ctx) {
  const m = t.parts.manifest && t.parts.manifest.ok ? t.parts.manifest.v : null;
  const name = (m && m.name) || path.basename(t.root);
  const r = teamProblems({ ...t, ...ctx });
  const problems = r.problems.sort((a, b) => a.level - b.level);
  const unread = r.dead ? [] : unreadOf(t.parts, Boolean(m && (m.absent || m.damaged)));
  const worst = problems.length ? problems[0].level : 0;
  const since = r.paused && r.paused.since ? ` since ${String(r.paused.since).slice(0, 10)}` : '';
  const count = problems.length ? `${s(problems.length, 'problem')}` : '';
  let state = worst === 1 ? `does not work: ${count}` : worst === 2 ? `works only in part: ${count}` : worst === 3 ? `works; ${s(problems.length, 'thing')} to put right` : unread.length ? 'shows no problem in what could be read' : 'is fine';
  if (r.paused) state = `is ${r.paused.stopped ? 'stopped' : 'paused'} by the owner${since}, so nothing starts${problems.length ? `; ${count} besides` : ''}`;
  if (unread.length && problems.length) state += `, and ${s(unread.reduce((n, u) => n + u.parts.length, 0), 'part')} could not be read`;
  return { root: t.root, name, headline: `${name} ${state}.`, level: worst, paused: Boolean(r.paused), problems, unread, fine: r.fine };
}

// The machine's own: the list of teams and its copies, and the list of open sessions.
function lookMachine({ teams, sessions }, { tilde, scripts }) {
  const problems = [];
  const unread = [];
  const fine = [];
  if (!teams.ok) unread.push({ parts: ['teams'], why: teams.why, line: `Could not read the machine's list of teams: ${stopAt(teams.why)}` });
  else {
    const t = teams.v;
    const names = t.lost.map((r) => path.basename(r));
    const put = t.restore ? `Put back the copy ${tilde(t.restore)}. There is no command for it yet` : 'Install the automatic job of each team again, which puts it on the list';
    const who = t.restore ? NOBODY : TERMINAL;
    const command = t.restore ? null : `node ${tilde(path.join(scripts, 'watchdog.js'))} install --apply --project ${t.lost[0] ? tilde(t.lost[0]) : '<project>'}`;
    const add = (level, what, cause) => problems.push({ level, what, cause, next: put, who, ...(command ? { command } : {}) });
    if (t.state === 'missing' && (t.backups.length || t.lost.length)) add(2, "The machine's list of teams is gone.", `${tilde(t.file)} is not there${names.length ? `; it would hold ${some(names)}` : ''}`);
    else if (t.state === 'unreadable') add(2, "The machine's list of teams is damaged.", `${tilde(t.file)} cannot be read${names.length ? `; it would hold ${some(names)}` : ''}`);
    else if (t.lost.length) add(2, `The machine's list of teams has lost ${some(names)}.`, `${tilde(t.file)} holds ${s(t.teams.length, 'team')}; ${t.restore ? 'a kept copy holds more' : 'more have an automatic job here'}`);
    else fine.push(t.state === 'missing' ? 'this machine has no list of teams, and nothing says it had one' : `the list of teams holds ${t.teams.length}, ${t.backups.length ? `with ${s(t.backups.length, 'copy', 'copies')} kept` : 'with no copy kept yet (the next team added makes one)'}`);
  }
  if (!sessions.ok) unread.push({ parts: ['sessions'], why: sessions.why, line: `Could not read which sessions are open: ${stopAt(sessions.why)}` });
  return { problems, unread, fine };
}

const problemLines = (p, n) => [`${n}. ${p.what}`, `   Why: ${stopAt(p.cause)}`, `   Next: ${stopAt(p.next)} Who: ${stopAt(p.who)}`, ...(p.command ? [`   ${p.command}`] : [])];

function render({ teams, machine, one, scripts, tilde }) {
  const out = [];
  let n = 0;
  if (one) {
    const t = teams[0];
    out.push(t.headline);
    for (const p of [...t.problems, ...machine.problems]) out.push('', ...problemLines(p, ++n));
    const unread = [...machine.unread, ...t.unread];
    if (unread.length) out.push('', ...unread.map((u) => u.line));
    const fine = [...t.fine, ...machine.fine];
    if (fine.length) out.push('', `Fine: ${fine.join('; ')}.`);
    return out.join('\n');
  }
  const bad = teams.filter((t) => t.level === 1).length;
  const some1 = teams.filter((t) => t.level > 1 || (!t.level && t.unread.length)).length;
  out.push(!teams.length ? 'No team is known on this machine.' : bad ? `${bad} of ${s(teams.length, 'team')} on this machine ${bad === 1 ? 'does' : 'do'} not work.` : some1 || machine.problems.length || machine.unread.length ? `No team on this machine is stopped, and something needs attention.` : `${teams.length === 1 ? 'The one team' : `All ${teams.length} teams`} on this machine ${teams.length === 1 ? 'is' : 'are'} fine.`);
  for (const t of [...teams].sort((a, b) => (a.level || 9) - (b.level || 9))) {
    out.push('', t.headline);
    if (t.problems.length) out.push(...problemLines(t.problems[0], 1));
    for (const u of t.unread) out.push(`   ${u.line}`);
    if (t.problems.length > 1 || t.unread.length) out.push(`   All of it: node ${tilde(path.join(scripts, 'look.js'))} --project ${tilde(t.root)}`);
  }
  if (machine.problems.length || machine.unread.length) out.push('', 'This machine:');
  for (const p of machine.problems) out.push(...problemLines(p, ++n));
  out.push(...machine.unread.map((u) => u.line));
  if (machine.fine.length) out.push('', `Fine: ${machine.fine.join('; ')}.`);
  return out.join('\n');
}

module.exports = { lookTeam, lookMachine, render, PARTS };
