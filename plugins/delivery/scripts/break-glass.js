#!/usr/bin/env node
// scripts/break-glass.js — the owner has one role started, stopped or restarted, or the version of the plugin on the whole
// machine changed, from any chat of theirs on this machine.
//   break-glass.js start|stop|restart <role> --project <root> --why "<reason>"
//   break-glass.js go-back [<version>] --why "<reason>"   every project to an earlier version that worked, and held there
//   break-glass.js newest --why "<reason>"                every project to the newest version; ends a hold. A damaged record
//                                                        is begun anew with it, also when the newest runs already
//   break-glass.js status             what was opened in the last day
//   break-glass.js close <id>         ends an opening before its hour (never what a stop holds down, nor a held version)
// Run by the session the owner speaks to, from the installed plugin. With the owner's words in that chat it hands the
// request to the automatic job, waits for its answer and prints it; without them it does nothing, prints the question
// box to show, and is run again after the Yes. The rules are lib/break-glass.js's and, for the
// version, lib/go-back.js's.
// Exit codes: 0 done; 1 not done; 2 usage; 3 not done yet: show the box, or look again later.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BG = require('./lib/break-glass.js');
const GB = require('./lib/go-back.js');
const SI = require('./lib/session-identity.js');

const USAGE = 'usage: break-glass.js start|stop|restart <role> --project <root> --why "<reason>" | go-back [<version>] --why "<reason>" | newest --why "<reason>" | status | close <id>';
const WAIT_MS = 110000; // under the two minutes a session gives a command

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (['--project', '--why'].includes(argv[i])) { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${argv[i]} needs a value`); o[argv[i].slice(2)] = argv[++i]; } else if (argv[i].startsWith('--')) throw new Error(`unknown option ${argv[i]}`);
    else o._.push(argv[i]);
  }
  return o;
}

function status(d) {
  const now = BG.at(d);
  // no path and no raw error: the owner reads this
  try {
    if (BG.record(d).damaged) { const held = GB.heldLine(d); return { code: 1, out: `${held ? `${held}\n` : ''}The record of break glass is damaged, so what was done is not listed. ${held ? 'A Yes to installing the newest also begins a new record and keeps the damaged one; stops that can still be read stay in force.' : 'The owner says "install the newest" to put that right: after a Yes in the question box a new record is begun and the damaged one is kept; stops that can still be read stay in force.'}` }; }
  } catch (err) { return { code: 1, out: 'The record of break glass cannot be read, so what was done is not known. Ask the host manager to look at it.' }; }
  const list = BG.openings(d).filter((o) => now - Date.parse(o.at) < 24 * BG.HOUR);
  // still being done: look again later
  const held = GB.heldLine(d);
  return { code: GB.current(d) ? 3 : 0, out: (held ? `${held}\n` : '') + (list.length ? list.map((o) => `${o.id}: ${BG.told(o)}${o.target || BG.spent(o, now) ? '' : `; open until ${BG.hm(Date.parse(o.ends))}`}`).join('\n') : 'Break glass was not used in the last day.') };
}
function close(id, d) {
  const o = BG.openings(d).find((x) => x.id === id);
  if (!o) return { code: 1, out: `There is no opening ${id}.` };
  if (o.action === 'go-back') return { code: 1, out: 'Not closed: only the owner ends it, with the request for the newest version (break-glass.js newest).' };
  if (o.action === 'stop') return { code: 1, out: BG.stoppedUntil(o.project, o.role, d) ? `Not closed: the ${o.name} is kept from being started until ${BG.hm(Date.parse(o.ends))}, or until the owner has it started by break glass.` : `Nothing to close: ${id} keeps nothing down any more.` };
  if (!BG.spent(o, BG.at(d))) BG.append(d, { type: 'close', id, at: new Date(BG.at(d)).toISOString(), why: 'asked' });
  return { code: 0, out: `Closed: ${id}.` };
}

// the session this command belongs to, from the processes above it: its process number, or { refused }
function caller(procs, role) {
  const id = SI.identify({ procs });
  if (id.kind === 'none') return { refused: `there is no chat here that could hold the owner\'s words${role ? '. A person at this terminal starts a role with team-revive.js start --only <role>' : ''}` };
  if (!['role', 'plain'].includes(id.kind)) return { refused: `which session runs this cannot be told: ${id.why}` };
  const above = BG.sessionsFrom(procs, (procs.read(procs.self) || {}).ppid);
  return above.length === 1 ? { pid: above[0].pid } : { refused: 'one Claude session runs inside another here, and only one the owner opened may carry it' };
}

function main(argv, d = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `break-glass.js: ${err.message}\n${USAGE}` }; }
  const [action, role] = o._;
  if (action === 'status' && o._.length === 1) return status(d);
  if (action === 'close' && o._.length === 2) return close(role, d);
  const machine = (action === 'go-back' && o._.length <= 2) || (action === 'newest' && o._.length === 1);
  if (!o.why || (machine ? o.project : !Object.keys(BG.ACTIONS).includes(action) || o._.length !== 2 || !o.project)) return { code: 2, out: USAGE };
  const no = (why) => ({ code: 1, out: `Not done: ${why}.` });
  const project = machine ? BG.projects(d)[0] : path.resolve(d.cwd || process.cwd(), o.project);
  if (!project) return no('no team is on this machine');
  const who = caller(d.procs || SI.realProcs(), !machine);
  if (who.refused) return no(who.refused);
  const r = machine ? { kind: 'machine', action, version: role, pid: who.pid, why: o.why } : { action, role, project, pid: who.pid, why: o.why };
  const j = (machine ? GB : BG).judge(r, d);
  const sleep = d.sleep || ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  let waited = 0;
  // a request about the version goes on after its answer, with the installs: their end is waited for as well
  const ending = (id, text) => {
    for (; waited < (d.waitMs || WAIT_MS); waited += 500) {
      const e = GB.endOf(id, d);
      if (e) return { code: e.done ? 0 : 1, out: `${text}\n${e.text}` };
      sleep(500);
    }
    return { code: 3, out: `${text} It is not over yet. In a minute, break-glass.js status says how it ended.` };
  };
  if (j.under) return ending(j.under.id, GB.began(j.under));
  if (j.refused) return no(j.refused);
  const job = BG.servingJob(project, d);
  if (!job) return no(`no automatic job is active on this machine, and only that job does it. The Chief of Staff installs one: node ${BG.q(path.join(__dirname, 'watchdog.js'))} install --apply --project ${BG.q(project)}`);
  if (j.box) return { code: 3, out: `Nothing was done: ${j.why}.\nShow the owner this question box, alone and word for word, then run this same command again:\nQuestion: ${j.box}\nChoices: Yes, No${j.typed ? `\nOr the owner types, as a new message while this session is idle:\n${machine ? GB.sentence(action, j.target.version) : BG.sentence(action, j.team, j.instance, j.root)}` : ''}` };

  const dir = path.join(job.root, BG.REQUESTS);
  const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.json`);
  const answer = file.replace(/json$/, 'answer');
  try { fs.mkdirSync(dir, { recursive: true }); BG.put(file, r); } catch (err) { return no(`the request could not be handed to the automatic job (${BG.first(err)})`); }
  require('./lib/kick.js').kick(job.root, 'break glass');
  if (job.later) return { code: 3, out: 'Handed over. The automatic job of this machine takes it at its next pass, within a quarter of an hour; break-glass.js status then says how it ended.' };
  for (; waited < (d.waitMs || WAIT_MS); waited += 500) {
    if (fs.existsSync(answer)) { const a = JSON.parse(fs.readFileSync(answer, 'utf8')); fs.unlinkSync(answer); if (a.began) return ending(a.id, a.text); return { code: a.ok ? 0 : 1, out: a.text }; }
    sleep(500);
  }
  // taken back, so that nothing happens after the owner was told it did not; a request already taken is being done
  try { fs.unlinkSync(file); } catch (err) { return { code: 3, out: 'The automatic job is still at it. In a minute, break-glass.js status says how it ended.' }; }
  return no(`the automatic job did not answer, and the request was taken back. Its log is ${path.join(job.root, '.delivery', 'watchdog', 'job.log')}`);
}

module.exports = { main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2), { procs: SI.realProcs() }); } catch (err) { r = { code: 1, out: `Not done: ${BG.first(err)}.` }; }
  (r.code === 2 ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
