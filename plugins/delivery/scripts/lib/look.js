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

const PARTS = { manifest: 'the team file', roles: 'which roles run', versions: 'the plugin versions', folder: 'the project folder', job: 'the automatic job', pause: "the owner's pause", ci: 'the main build', prs: 'the open pull requests', work: 'the work tracker', glass: 'what break glass may do' };
// what no command and no role may do today: the repair is not built, or a limit forbids it
const NOBODY = 'nobody may do this today';
const TERMINAL = 'a person at a terminal';

// A path as a shell takes it. In quotes "~" is only a letter, so "~/" stays outside them.
function q(p) {
  if (/^[\w./~@:+-]+$/.test(p)) return p;
  const quoted = (x) => `'${x.replace(/'/g, `'\\''`)}'`;
  return p.startsWith('~/') ? `~/${quoted(p.slice(2))}` : quoted(p);
}

// `file` kept under a name nothing else has, before a step replaces it: how = 'cp' or 'mv'. mktemp makes the name when the
// line is run, so running it twice keeps both; when it fails, what follows && is not done.
const keep = (how, file, now) => `${how} ${q(file)} "$(mktemp ${q(file)}.${new Date(now).toISOString().slice(0, 10)}.XXXXXX)"`;

// level: 1 the team does not work, 2 a part of it does not, 3 it works and this needs somebody
function teamProblems({ root, parts, now, scripts, tilde }) {
  const v = (k) => (parts[k] && parts[k].ok ? parts[k].v : null);
  const problems = [];
  const fine = [];
  const add = (level, what, cause, next, who, command) => problems.push({ level, what, cause, next, who, ...(command ? { command } : {}) });
  const cmd = (script, args) => ['node', q(tilde(path.join(scripts, script))), args, '--project', q(tilde(root))].filter(Boolean).join(' ');
  const start = (instance) => cmd('team-revive.js', `start --only ${instance}`);
  const m = v('manifest');
  const roles = v('roles');
  const job = v('job');
  const work = v('work');
  const pause = v('pause');
  const ver = v('versions');
  const glass = v('glass');
  const chief = roles && roles.chief;
  const chiefUp = Boolean(chief && chief.running);
  const boss = !roles ? `the Chief of Staff, or ${TERMINAL}` : chiefUp ? `the Chief of Staff of ${chief.project}, who is running` : `${TERMINAL} (${!chief ? 'this team has no Chief of Staff' : chief.unread ? `whether its Chief of Staff runs is not known: the team file of ${chief.project} cannot be read` : `the Chief of Staff of ${chief.project} is not running`})`;
  // who writes the owner's stop down (goal.js stop)
  const scribe = `the owner, to the Chief of Staff${chief ? ` of ${chief.project}` : ''}`;
  const alone = Boolean(roles && !chief);
  // a step only a role of the team may take waits for that role to run
  const runs = (id) => Boolean(roles && roles.roles.some((r) => r.role === id && r.running));
  const by = (...ids) => { const up = ids.find(runs); return up ? `the ${title(up)}, who is running` : `the ${ids.map(title).join(' or the ')}${roles ? `, once started (${ids.length > 1 ? 'neither runs' : 'not running'})` : ''}`; };

  // What help says in place of a step that installs the automatic job: today the job reads working sessions as silent,
  // so installing it is not offered to somebody who asks what to do.
  const instead = (next, who, command) => { Object.assign(problems[problems.length - 1], { instead: { next, who, ...(command ? { command } : {}) } }); };
  // left to a session of the team; with none running, the step is to start one. The team may be served by another
  // project's Chief of Staff, which `by` does not see.
  const leave = (what) => {
    if (!roles) return instead(what, boss);
    if (chiefUp) return instead(what, boss);
    const up = roles.roles.find((r) => r.role === 'delivery-lead' && r.running) || roles.roles.find((r) => r.running);
    if (up) return instead(what, `the ${title(up.instance)}, who is running`);
    const first = chief && !chief.unread ? { instance: chief.instance, root: chief.root, name: `Chief of Staff of ${chief.project}` } : null;
    const own = roles.roles.find((r) => r.role === 'delivery-lead') || roles.roles[0];
    const lead = first || (own && { instance: own.instance, root, name: title(own.instance) });
    if (!lead) return instead(`${what}: no role of this team runs on this machine, so start one where the team runs`, TERMINAL);
    return instead(`Start the ${lead.name}, and leave the rest to that session`, TERMINAL, ['node', q(tilde(path.join(scripts, 'team-revive.js'))), `start --only ${lead.instance}`, '--project', q(tilde(lead.root))].join(' '));
  };
  const byHand = 'The team does not wake by itself; leave it to a session of the team';
  // the job's own fault: nobody installs it today. With no session running, the step is to start one.
  const holdJob = () => {
    if (roles && !chiefUp && !roles.roles.some((r) => r.running)) return leave(byHand);
    instead('Putting the job back now would wake roles that are working: it can read a busy role as silent', NOBODY);
    problems[problems.length - 1].instead.meanwhile = `the team does not wake by itself; a session of the team starts roles${chiefUp ? ` (${boss})` : ''}`;
  };

  // ---- the team file ----
  if (m && m.gone) { add(1, 'The project folder is not on this machine.', `there is no folder ${tilde(root)}`, "Put the folder back, or correct the path. Taking a team off the machine's list has no command yet", TERMINAL); return { problems, fine, dead: true }; }
  if (m && m.none) { add(1, 'There is no team in this folder.', `${tilde(root)} has no .delivery folder`, 'Name the project folder of a team; without --project, look shows every team on this machine', 'you'); return { problems, fine, dead: true }; }
  const back = m && (m.inGit === 'good' ? `${m.absent ? '' : `${keep('cp', tilde(path.join(root, '.delivery', 'team', 'team.json')), now)} && `}git -C ${q(tilde(root))} checkout HEAD -- .delivery/team/team.json` : null);
  if (m && (m.absent || m.damaged)) {
    add(1, m.absent ? 'No role can work: the file that says who is on the team is gone.' : 'No role can work: the file that says who is on the team is damaged.', m.absent ? '.delivery/team/team.json is not in the project folder' : `.delivery/team/team.json cannot be read (${m.damaged})`,
      back ? `Put back git's last copy${m.absent ? '' : '; the damaged file is kept beside it, for changes that were never committed'}` : `Write it again: ${m.inGit === 'damaged' ? "git's last copy is damaged too" : 'git holds no copy of it'}`, back ? TERMINAL : `the owner with a new team file, at a terminal`, back);
  } else if (m && m.problems.length) add(2, `The team file has ${s(m.problems.length, 'mistake')}.`, m.problems[0], 'Correct .delivery/team/team.json', `the Chief of Staff, or ${TERMINAL}`);
  if (m && m.rosterDamaged) add(2, 'The record of which session holds which role is damaged.', `.delivery/team/roster.json: ${m.rosterDamaged}`, 'Nothing by hand: the next plugin script that reads it sets it aside, and each role writes its line again when it starts', 'the automatic job');

  // ---- the owner's pause ----
  // the reader of the roles asks about the pause as a start does: one of the two is enough to know of it
  const paused = Boolean((pause && pause.paused) || (roles && roles.paused));
  if (pause && pause.paused === null) add(1, 'No change is merged: the pause cannot be read.', `${pause.why}${pause.damaged ? '; the goal, the budget and the stops are in the same file' : ''}`,
    ...(pause.damaged && pause.inGit === 'good' ? ["Put back git's last copy; the damaged file is kept beside it. What was recorded since that commit is not in force then, so the owner says again at once whether the team is paused or stopped", `${TERMINAL}, then the owner`, `${keep('cp', tilde(path.join(root, '.delivery', 'goal.json')), now)} && git -C ${q(tilde(root))} checkout HEAD -- .delivery/goal.json`]
      : pause.damaged && alone ? ['Move the damaged file aside: the team then goes on without it. Every setting in it, and any stop, is then gone, and the owner says each again', `the owner, at a terminal (this team has no Chief of Staff)`, keep('mv', tilde(path.join(root, '.delivery', 'goal.json')), now)]
      : pause.damaged ? ['Keep a copy of the damaged file, then say again that the team is paused or stopped: that starts a new file. After it, say whether work resumes, and the goal and the budget', scribe, keep('cp', tilde(path.join(root, '.delivery', 'goal.json')), now)]
        : alone ? ['Mend what the reason names, then look again', TERMINAL]
        : ['Say again whether the team is paused; the team then records it', scribe]));

  // ---- the roles ----
  const down = roles ? roles.roles.filter((r) => !r.running) : [];
  const up = roles ? roles.roles.filter((r) => r.running) : [];
  const tracked = Boolean(work && work.tracker.ok);
  const busy = !tracked || (v('prs') ? (v('prs').open || []).length : 1) || work.open || work.inProgress || (roles && roles.waiting.length);
  if (roles && roles.none) add(1, 'No role of this team runs on this machine.', roles.none, 'Set DELIVERY_HOST to the name the team file gives this machine', TERMINAL);
  // whether a start of this role would be made now, and what to do when it would not: { why, step } or null
  const refused = (r) => {
    const f = ver ? ver.folders.find((x) => x.instance === r.instance) : null;
    if (r.skip) return { why: r.skip, step: ['Mend that; a start is refused until then', TERMINAL, null] };
    // the owner's own word lifts these, where a job is there to carry it out
    if (/most a day allows|one start an hour|by break glass/.test(r.held || '') && glass) return { why: r.held, say: true, step: glass.served ? ['Wait until then, or the owner has it started now', 'the owner', null] : ['Install the automatic job; through it the owner can have the role started before then', boss, cmd('watchdog.js', 'install --apply')] };
    if (r.held) return { why: r.held, step: [/most a day allows/.test(r.held) ? 'Wait: no command goes past the limit' : 'Wait until then, and look again', NOBODY, null] };
    if (r.version && f && f.state === 'ahead') return { why: `the folder of the ${title(r.instance)} has plugin ${f.installed}, which is newer than the release ${ver.reference}, and no session starts from another version`, step: ['Wait until that version is released; nothing takes it back', NOBODY, null] };
    if (/bypassPermissions/.test(r.version || '')) return { why: 'the team file newly lets every role work without asking (permission_mode bypassPermissions), and no role starts until a person has applied that', step: ['Apply it, or take that line out of the team file', TERMINAL, cmd('upgrade-teams.js')] };
    // an upgrade reads the same record, and mends none
    if (/(?:cannot|could not) be read/.test(r.version || '')) return { why: r.version, step: ['It needs a repair, and no command makes one', NOBODY, null] };
    if (r.version) return { why: f && f.state !== 'current' ? `the folder of the ${title(r.instance)} has ${f.installed ? `plugin ${f.installed}` : 'no plugin'}, the release is ${ver.reference}, and no session starts from another version` : r.version, step: ['Bring the team onto the release', boss, cmd('upgrade-teams.js')] };
    if (r.capacity) return { why: r.capacity, step: /could not be counted/.test(r.capacity) ? ['Look again from a normal login on this machine; no start is made without the count', TERMINAL, null] : ['End a role session that is not needed, or raise budget.role_servers_cap in the team file', 'the owner', null] };
    return null;
  };
  if (roles && down.length && !paused && busy) {
    const can = down.filter((r) => !refused(r));
    const pick = (l) => l.find((r) => r.role === 'delivery-lead') || l[0];
    const lead = pick(can) || pick(down);
    const no = refused(lead);
    const prs = v('prs');
    const open = (prs && prs.open) || [];
    // the job starts the roles when one of these is there, and says nothing when none could be read
    const flying = roles.waiting.length || open.length || (tracked && work.inProgress);
    const unsure = [tracked ? null : 'claimed items', prs ? null : 'open pull requests of the team'].filter(Boolean);
    const cause = (no && no.why)
      || (lead.failed ? `the last start of the ${title(lead.instance)} failed: ${lead.failed.why}${lead.failed.log ? `; its log is ${tilde(lead.failed.log)}` : ''}` : null)
      || (job && !job.installed ? 'no automatic job is installed to start them' : null)
      || (flying ? `the automatic job starts them while work is in progress (${roles.waiting[0] || (tracked && work.inProgress ? s(work.inProgress, 'item') : `pull request #${open[0]}`)}), and has not yet`
        : unsure.length ? `the automatic job starts roles only while work is in progress, and whether any is could not be read in full (${unsure.join(', ')})`
          : `the automatic job starts roles only while work is in progress, and there is none: no item is claimed${prs && prs.open ? ' and no pull request of the team is open' : ''}; open items alone start nobody`);
    const what = up.length ? `${down.length} of ${s(roles.roles.length, 'role')} ${down.length === 1 ? 'does' : 'do'} not run: ${some(down.map((r) => title(r.instance)), 6)}.` : `Nobody is working: none of the ${s(roles.roles.length, 'role')}${roles.elsewhere ? ' of this machine' : ''} runs.`;
    // the ones no start is made for, each with its own reason: "the others the same way" would send somebody into a refusal
    const rest = no ? [] : down.filter((r) => refused(r));
    const also = rest.length ? `; no start is made now for the ${some(rest.map((r) => `${title(r.instance)} (${refused(r).why})`), 2)}` : '';
    const step = no ? no.step : [`${lead.failed && lead.failed.log ? 'Read that log, then start' : 'Start'} the ${title(lead.instance)}${can.length > 1 ? ` first, then the ${some(can.filter((r) => r !== lead).map((r) => title(r.instance)), 6)} the same way` : ''}`, boss, start(lead.instance)];
    const room = !no && Number.isInteger(roles.room) && roles.room < can.length ? `; the limit on role sessions leaves room for ${roles.room} more` : '';
    add(!up.length || down.some((r) => r.role === 'delivery-lead') ? 1 : 2, what, `${cause}${also}${room}`, ...step);
    if (glass && glass.served && (!no || no.say)) problems[problems.length - 1].say = glass.say[lead.instance];
    if (no && no.say && !glass.served) instead('A limit on starts holds it until then; wait, and look again', NOBODY);
  } else if (roles && roles.roles.length) fine.push(down.length ? `${up.length} of ${s(roles.roles.length, 'role')}${roles.elsewhere ? ' of this machine' : ''} run${paused ? '' : ', and no work waits'}` : `all ${s(roles.roles.length, 'role')}${roles.elsewhere ? ' of this machine' : ''} run`);
  if (roles && roles.elsewhere) fine.push(`${s(roles.elsewhere, 'role')} of the team ${roles.elsewhere === 1 ? 'belongs' : 'belong'} to another machine, not read from here`);
  for (const r of up.filter((x) => x.twice)) add(2, `The ${title(r.instance)} runs twice.`, r.twice, 'Close one of the two sessions', TERMINAL);

  // ---- the automatic job ----
  if (job) {
    const silent = job.last !== null && now - job.last > Math.max(30 * MIN, 3 * job.every * 1000);
    const pass = job.last === null ? 'it has never run' : `its last run was ${ago(now - job.last)} ago`;
    const again = ['Install it', boss, cmd('watchdog.js', 'install --apply')];
    if (!job.installed) add(2, 'Nothing wakes, starts or upgrades this team by itself.', `${job.damaged ? 'the record of its automatic job is damaged' : 'its automatic job is not installed'}${job.last === null ? '' : `; ${pass}`}`, ...again);
    else if (job.timer && job.timer !== 'running') add(2, 'Nothing wakes, starts or upgrades this team by itself.', `the timer of its automatic job is ${job.timer === 'absent' ? 'not known to systemd' : 'stopped'}; ${pass}`, 'Install it again', ...again.slice(1));
    else if (silent || job.last === null) add(2, 'The automatic job does not run.', `${job.timer ? 'its timer is on, and ' : ''}${pass}`, 'Install it again', ...again.slice(1));
    else fine.push(`the automatic job ran ${ago(now - job.last)} ago`);
    if (!job.installed || silent || job.last === null || (job.timer && job.timer !== 'running')) holdJob();
    if (job.installed && job.timerWhy) add(3, 'Whether the timer of the automatic job is on could not be asked.', job.timerWhy, 'Look again from a normal login on this machine', TERMINAL);
    const u = job.upgrade;
    const record = parts.versions && !parts.versions.ok && /install record/.test(parts.versions.why);
    const looks = record ? ['The plugin install record needs a repair first, and no command makes one', NOBODY] : ['Run the upgrade by hand', boss, cmd('upgrade-teams.js')];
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
    const ahead = ver.folders.filter((x) => x.state === 'ahead');
    const bits = [];
    if (gone.length) bits.push(`no plugin in the folder of ${some(gone.map((x) => title(x.instance)))}`);
    if (off.length) bits.push(`an old one in the folder of ${some(off.map((x) => `${title(x.instance)} (${x.installed})`))}`);
    if (old.length) bits.push(`${some(old.map((x) => title(x.instance)))} still run${old.length === 1 ? 's' : ''} ${[...new Set(old.map((x) => x.session.loaded))].join(', ')}`);
    if (bits.length) add(gone.length || off.length ? 2 : 3, `Not everybody is on plugin ${ver.reference}.`, bits.join('; '), old.length && !gone.length && !off.length ? 'Restart onto the release; the job does it by itself when the session is idle' : 'Bring the team onto the release', boss, cmd('upgrade-teams.js'));
    if (ahead.length) add(2, 'A role folder is on a version that is not released.', `${some(ahead.map((x) => `${title(x.instance)} has ${x.installed}`))}, and the release is ${ver.reference}`, 'Wait until that version is released; nothing takes it back, and no session starts from it before', NOBODY);
    else if (!bits.length && ver.folders.length) fine.push(`every folder is on plugin ${ver.reference}, ${ver.released ? 'the newest this machine knows' : 'and which version is released could not be read'}${ver.released && job && job.upgrade.looked ? ` (it last looked ${ago(now - Date.parse(job.upgrade.looked))} ago)` : ''}`);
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
      if (!own && !fo.why && job && !job.installed) leave('Leave it to a session of the team, which brings it up to date');
    } else fine.push(`the project folder is up to date with its remote${at || ', as last fetched; when that was is not known'}`);
  }

  // ---- what holds work ----
  const ci = v('ci');
  if (ci && ci.red) add(1, 'No new build work may start: the build of the main branch is red.', `${some(ci.workflows) || 'a check'} fails on ${ci.branch}${ci.since ? ` since ${String(ci.since).slice(0, 16).replace('T', ' ')} UTC` : ''}`, 'Mend the build; everything else waits for it', by('delivery-lead'), ci.run && ci.repo ? `gh run view ${String(ci.run).replace(/\D/g, '')} -R ${ci.repo}` : null);
  else if (ci && ci.unwatched) fine.push('the main build is not watched: no GitHub repository is named');
  else if (ci) fine.push('the main build is not red');
  if (work) {
    const t = work.tracker;
    if (!t.ok) {
      const what = 'No work can be read, claimed or finished: the work tracker does not answer.';
      if (t.none) add(1, what, 'there is no .beads folder in the project', 'Put the folder back from a copy; no command does it', NOBODY);
      else if (t.missing) add(1, what, 'the program bd is not on this machine, or not on the PATH', 'Install bd, or put it on the PATH', TERMINAL);
      else if (t.timedOut) add(1, what, t.why, 'Look again in a minute: another program may hold it. If it stays, no command mends it', `${NOBODY}, if it stays`);
      else add(1, what, t.why, 'It needs a repair, and no command makes one', NOBODY);
    } else fine.push(`the tracker answers (${s(work.open, 'open item')}, ${work.inProgress} in progress${work.unheld ? `, ${work.unheld} of them with nobody named` : ''})`);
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
    } else if (t.ok && !(work.unread || []).length && !work.ledger) fine.push('no stop is in force');
    // a role whose server still runs has its session, listed or not
    const held = (work.claims || []).filter((c) => !up.some((r) => r.instance === c.holder));
    const away = held.filter((c) => c.onTeam);
    const never = held.filter((c) => !c.onTeam);
    if (away.length && paused) fine.push(`${s(away.length, 'claimed item')} ${away.length === 1 ? 'waits' : 'wait'} for the pause to end`);
    else if (away.length) {
      const h = [...new Set(away.map((c) => c.holder))];
      const listed = h.every((x) => down.some((r) => r.instance === x));
      // how a role comes back, or why it cannot now, is said once, with the roles that do not run
      add(2, `${s(away.length, 'item')} ${away.length === 1 ? 'waits' : 'wait'} for a role that does not run.`, `claimed by ${some(h.map(title))}: ${some(away.map((c) => c.id))}`, listed ? `Get the ${some(h.map(title))} running: see the roles that do not run, in this list` : 'Wait for its session; how to start it is not known from here', listed ? 'as said there' : boss);
    }
    if (never.length) {
      const last = never.map((c) => Date.parse(c.since)).filter(Number.isFinite).sort((x, y) => y - x)[0];
      add(3, `${s(never.length, 'item')} ${never.length === 1 ? 'is' : 'are'} held by somebody who is not on this team.`, `${some(never.map((c) => `${c.holder} holds ${c.id}`))}; there is no sign of life from there${last ? ` since ${ago(now - last)} ago` : ''}, and a person or a session elsewhere cannot be seen from here`,
        'Ask them first; release the item only when they no longer work on it', by('delivery-lead'), `bd -C ${q(tilde(root))} update ${q(never[0].id)} --append-notes 'released: its holder no longer works on it' --status open`);
    }
    if (work.away) fine.push(`${s(work.away, 'claimed item')} ${work.away === 1 ? 'is' : 'are'} held on another machine, not read from here`);
    if (work.claims && !held.length && work.inProgress > work.away + work.unheld) fine.push(`every item claimed ${work.away ? 'on this machine ' : ''}has a session behind it`);
  }
  return { problems, fine, paused: paused ? pause : null, used: glass ? glass.used : [] };
}

// The parts nobody could read, one line for each reason. What rests on the team file is not said again when that is it.
function unreadOf(parts, broken) {
  const byWhy = new Map();
  for (const [k, p] of Object.entries(parts)) if (!p.ok) { const why = broken && ['roles', 'versions', 'ci', 'prs', 'work', 'pause', 'job', 'glass'].includes(k) && !/no answer within/.test(p.why) ? 'the team file must be mended first' : p.why; byWhy.set(why, [...(byWhy.get(why) || []), k]); }
  const line = (what, why) => `Could not read ${what}: ${stopAt(why)}`;
  // and what a part could not read of its own: a file somebody may not read is not a file that is not there
  const inside = Object.entries(parts).flatMap(([k, p]) => (p.ok && p.v.unread ? p.v.unread.map((u) => ({ parts: [k], why: u.why, line: line(u.what, u.why) })) : []));
  return [...[...byWhy].map(([why, ks]) => ({ parts: ks, why, line: line(ks.map((k) => PARTS[k] || k).join(', '), why) })), ...inside];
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
  let state = worst === 1 ? `does not work: ${count}` : worst && unread.length ? `has ${count}` : worst === 2 ? `works only in part: ${count}` : worst === 3 ? `works; ${s(problems.length, 'thing')} to put right` : unread.length ? 'shows no problem in what could be read' : 'is fine';
  if (r.paused) state = `is ${r.paused.stopped ? 'stopped' : 'paused'} by the owner${since}, so nothing starts${problems.length ? `; ${count} besides` : ''}`;
  if (unread.length && problems.length) state += `, and ${s(unread.reduce((n, u) => n + u.parts.length, 0), 'part')} could not be read${worst === 1 || r.paused ? '' : ', so whether it works is not known'}`;
  return { root: t.root, name, headline: `${name} ${state}.`, level: worst, paused: Boolean(r.paused), problems, unread, fine: r.fine, used: r.used || [] };
}

// The machine's own: the list of teams and its copies, and the list of open sessions.
function lookMachine({ teams, sessions }, { tilde, scripts, now }) {
  const problems = [];
  const unread = [];
  const fine = [];
  if (!teams.ok) unread.push({ parts: ['teams'], why: teams.why, line: `Could not read the machine's list of teams: ${stopAt(teams.why)}` });
  else {
    const t = teams.v;
    const names = t.lost.map((r) => path.basename(r));
    const look = (r) => `node ${q(tilde(path.join(scripts, 'watchdog.js')))} install --apply --project ${r}`;
    const first = t.state === 'unreadable' && (t.denied || !t.restore);
    const tell = 'tell the Chief of Staff of a team on this machine; no team wakes by itself';
    if (first) {
      // an install refuses a list it cannot read, so that comes first
      const each = `then install the automatic job of each team again, which puts it on a new list: ${look('<its project folder>')}`;
      problems.push(t.denied ? { level: 2, what: "The machine's list of teams cannot be read.", cause: `this user may not read ${tilde(t.file)}`, ...(t.denied === 'own' ? { next: 'Make it readable again', who: TERMINAL, command: `chmod u+rw ${q(tilde(t.file))}` } : { next: 'Make it readable again; it belongs to another user', who: 'that user, or an administrator of this machine' }) }
        : { level: 2, what: "The machine's list of teams is damaged.", cause: `${tilde(t.why)}, and no copy of it was kept${names.length ? `; it would hold ${some(names)}` : ''}`, next: `Move the damaged file aside, ${each}`, who: TERMINAL, command: keep('mv', tilde(t.file), now), instead: { next: `Move the damaged file aside, then ${tell}`, who: TERMINAL, command: keep('mv', tilde(t.file), now) } });
    }
    const put = t.restore ? `Put back the copy ${tilde(t.restore)}. There is no command for it yet` : 'Install the automatic job of each team again, which puts it on the list';
    const who = t.restore ? NOBODY : TERMINAL;
    const command = t.restore || !t.lost.length ? null : look(q(tilde(t.lost[0])));
    const add = (level, what, cause) => problems.push({ level, what, cause, next: put, who, ...(command ? { command } : {}), ...(t.restore ? {} : { instead: { next: `${tell.charAt(0).toUpperCase()}${tell.slice(1)}`, who: TERMINAL } }) });
    if (first) { /* said above */ } else if (t.state === 'missing' && (t.backups || t.lost.length)) add(2, "The machine's list of teams is gone.", `${tilde(t.file)} is not there${names.length ? `; it would hold ${some(names)}` : ''}`);
    else if (t.state === 'unreadable') add(2, "The machine's list of teams is damaged.", `${tilde(t.file)} cannot be read${names.length ? `; it would hold ${some(names)}` : ''}`);
    else if (t.lost.length) add(2, `The machine's list of teams has lost ${some(names)}.`, `${tilde(t.file)} holds ${s(t.teams.length, 'team')}; ${t.restore ? 'a kept copy holds more' : 'more have an automatic job here'}`);
    else fine.push(t.state === 'missing' ? 'this machine has no list of teams, and nothing says it had one' : `the list of teams holds ${t.teams.length}, ${t.backups ? `with ${s(t.backups, 'copy', 'copies')} kept` : 'with no copy kept yet (the next team added makes one)'}`);
  }
  if (!sessions.ok) unread.push({ parts: ['sessions'], why: sessions.why, line: `Could not read which sessions are open: ${stopAt(sessions.why)}` });
  return { problems, unread, fine };
}

const problemLines = (p, n) => [`${n}. ${p.what}`, `   Why: ${stopAt(p.cause)}`, `   Next: ${stopAt(p.next)} Who: ${stopAt(p.who)}`, ...(p.command ? [`   ${p.command}`] : []), ...(p.say ? ['   Or the owner types this, as a new message to the Chief of Staff, the Product Manager or any session without a role on this machine, while it is idle:', `   ${p.say}`] : [])];
const usedLine = (t) => (t.used.length ? [`Break glass in the last day: ${t.used.join('; ')}.`] : []);

function render({ teams, machine, one, scripts, tilde }) {
  const out = [];
  let n = 0;
  if (one) {
    const t = teams[0];
    out.push(t.headline);
    for (const p of [...t.problems, ...machine.problems]) out.push('', ...problemLines(p, ++n));
    const unread = [...machine.unread, ...t.unread];
    if (unread.length) out.push('', ...unread.map((u) => u.line));
    if (t.used.length) out.push('', ...usedLine(t));
    const fine = [...t.fine, ...machine.fine];
    if (fine.length) out.push('', `Fine: ${fine.join('; ')}.`);
    return out.join('\n');
  }
  const bad = teams.filter((t) => t.level === 1).length;
  const some1 = teams.filter((t) => t.level > 1).length;
  const unsure = machine.unread.length || teams.some((t) => t.unread.length);
  out.push(!teams.length ? (machine.unread.some((u) => u.parts.includes('teams')) || machine.problems.length ? 'Which teams are on this machine is not known.' : 'No team is known on this machine.') : bad ? `${bad} of ${s(teams.length, 'team')} on this machine ${bad === 1 ? 'does' : 'do'} not work.` : unsure ? `Not everything could be read, so whether every team on this machine works is not known.` : some1 || machine.problems.length ? `No team on this machine is stopped, and something needs attention.` : `${teams.length === 1 ? 'The one team' : `All ${teams.length} teams`} on this machine ${teams.length === 1 ? 'is' : 'are'} fine.`);
  for (const t of [...teams].sort((a, b) => (a.level || 9) - (b.level || 9))) {
    out.push('', t.headline);
    if (t.problems.length) out.push(...problemLines(t.problems[0], 1));
    for (const u of t.unread) out.push(`   ${u.line}`);
    out.push(...usedLine(t).map((l) => `   ${l}`));
    if (t.problems.length > 1 || t.unread.length) out.push(`   All of it: node ${q(tilde(path.join(scripts, 'look.js')))} --project ${q(tilde(t.root))}`);
  }
  if (machine.problems.length || machine.unread.length) out.push('', 'This machine:');
  for (const p of machine.problems) out.push(...problemLines(p, ++n));
  out.push(...machine.unread.map((u) => u.line));
  if (machine.fine.length) out.push('', `Fine: ${machine.fine.join('; ')}.`);
  return out.join('\n');
}

// ---- one answer, for somebody who asks what to do (look.js --answer, the help skill) ----
// The choice among the five is made here, not by the model that words it.
const ANSWERS = {
  normal: 'This is normal.',
  do: 'Do this one thing.',
  session: 'A session of the team does this.',
  nobody: 'There is nothing you can do about this yet.',
  unread: 'I could not read part of this, so whether anything is wrong is not known.',
  nothing: 'I found nothing wrong in what I could read.',
};
const NOT_PROOF = 'That is not a proof that nothing is wrong, and reporting a fault from here is not possible yet.';

// who takes the step: nobody, a session or the job of the team, or a person
function kindOf(who) {
  if (who.startsWith(NOBODY)) return 'nobody';
  if (who === 'the automatic job') return 'normal';
  return /^(the (Chief of Staff|Delivery Manager|Product Manager)\b|as said there)/.test(who) ? 'session' : 'do';
}

// a problem as this answer says it: the step that replaces one it does not offer
function told({ instead, ...p }) {
  if (!instead) return p;
  const { command, say, ...rest } = p;
  return { ...rest, ...instead };
}

// From what lookTeam and lookMachine found: { kind, team, problem, rest, pauses, others, unread, read }. The worst
// problem leads, the machine's beside the teams'. What needs nothing from anybody comes after every problem that does
// and after what was not read. A pause the owner gave outranks what its own team shows, short of that team not working.
function answer({ teams, machine }) {
  const many = teams.length > 1;
  const found = [...teams.flatMap((t) => t.problems.map((p) => ({ p: told(p), t }))), ...machine.problems.map((p) => ({ p: told(p), t: null }))].sort((a, b) => a.p.level - b.p.level || (kindOf(a.p.who) === 'nobody') - (kindOf(b.p.who) === 'nobody'));
  const unread = [...machine.unread.map((u) => u.line), ...teams.flatMap((t) => t.unread.map((u) => (many ? `${t.name}: ${u.line}` : u.line)))];
  const paused = teams.filter((t) => t.paused);
  const counted = found.filter((x) => !(x.t && x.t.paused && x.p.level > 1));
  const top = counted.find((x) => kindOf(x.p.who) !== 'normal') || (unread.length || paused.length ? undefined : counted[0]);
  const kind = top ? kindOf(top.p.who) : unread.length ? 'unread' : paused.length ? 'normal' : 'nothing';
  const named = (x) => ({ ...x.p, ...(many && x.t ? { team: x.t.name } : {}) });
  const read = kind === 'nothing' ? [...teams.flatMap((t) => (many ? [`${t.name}: ${t.fine.join('; ')}`] : t.fine)), ...machine.fine] : [];
  const team = top && top.t ? top.t.name : teams.length === 1 ? teams[0].name : null;
  // what was read and is in order, in the team the answer is about
  const about = top && top.t ? [top.t] : teams;
  const works = [...about.flatMap((t) => t.fine), ...machine.fine].join('; ') || 'nothing that was read is known to work';
  return { kind, team, teams: teams.length, problem: top ? top.p : null, rest: found.filter((x) => x !== top).map(named), pauses: paused.map((t) => t.headline), others: found.length - (top ? 1 : 0), unread, read, works };
}

// meanwhile: what works while nobody may take the step; said only for that
const stepLines = (p, team, meanwhile) => [`${team ? `${team}: ` : ''}${p.what}`, `Why: ${stopAt(p.cause)}`,
  ...(kindOf(p.who) === 'nobody' ? [`Why nobody should take the step now: ${stopAt(p.next)}`, `Meanwhile: ${stopAt(p.meanwhile || meanwhile)}`]
    : [`Next: ${stopAt(p.next)} Who: ${stopAt(p.who)}`, ...(p.command ? [`  ${p.command}`] : []), ...(p.say ? ['Or the owner types this, as a new message to the Chief of Staff, the Product Manager or any session without a role on this machine, while it is idle:', `  ${p.say}`] : [])])];

// all: every other problem too, in the same words
function renderAnswer(a, { all = false } = {}) {
  const out = [ANSWERS[a.kind]];
  for (const headline of a.pauses) out.push(a.kind === 'normal' && !a.problem ? `${headline} That is the owner's own word, and the team waits until the owner lifts it.` : `${headline} The pause itself is normal.`);
  if (a.problem) out.push(...stepLines(a.problem, a.team, a.works));
  if (a.others) out.push(`${s(a.others, 'other problem')} ${a.others === 1 ? 'was' : 'were'} found.`);
  if (all) for (const p of a.rest) out.push('', ...stepLines(p, p.team, a.works));
  if (a.unread.length) out.push(...(all ? [''] : []), ...a.unread);
  if (a.kind === 'nothing') out.push(...(a.teams ? [`Read: ${a.read.join('; ')}.`] : ['No team is known on this machine.']), NOT_PROOF);
  return out.join('\n');
}

module.exports = { q, title, lookTeam, lookMachine, render, answer, renderAnswer, PARTS };
