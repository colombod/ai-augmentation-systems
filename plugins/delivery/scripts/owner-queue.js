#!/usr/bin/env node
// scripts/owner-queue.js — the owner queue (lib/owner-queue.js) at the command line (R-07, R-44).
//   owner-queue.js add --kind signin|consent|payment|secret|account|decision --what '<one action>'
//     --where '<app or place>' --steps '<exact steps>' [--expect '<what they see>'] [--check '<read-back command>']
//     [--bead <id>] [--about scope|money|irreversible --question q-...]   (decision steps)
//   owner-queue.js add --kind consent --what '<the change>' --role <role> --refusal '<exact text>' [--record <dec-id>] --bead <id>
//     a step Claude Code's permission check refused in that role's session: the plugin writes --where and --steps
//     (a refusal by a deny rule in the settings, usually that role folder's own, is never listed)
//   owner-queue.js list [--all] [--json]      the daily batch: every open step with its exact steps,
//                                             and the link to the chat it waits in, as that chat is now
//   owner-queue.js done <o-id>                after the owner says done; prints the read-back to run
//   owner-queue.js withdraw <o-id> --reason '<why>'   a step no longer right; `list --all` keeps it
//   [--project <root>] on each: a product this project serves (its team.json names it in served_by)
// Only the Chief of Staff adds or closes steps, from its role session; whoever added a step may also withdraw it.
// Exit codes: 0 ok; 1 refused; 2 usage.
const fs = require('fs');
const path = require('path');
const Q = require('./lib/owner-queue.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = "usage: owner-queue.js add --kind <kind> --what '<one action>' --where '<place>' --steps '<exact steps>' [--expect ..] [--check ..] [--bead ..] [--about .. --question q-..] | add --kind consent --what '<the change>' --role <role> --refusal '<exact text>' [--record <dec-id>] --bead <id> | list [--all] [--json] | done <o-id> | withdraw <o-id> --reason '<why>'   (each: [--project <a product you serve>])";
const VALUE = ['--kind', '--what', '--where', '--steps', '--expect', '--check', '--bead', '--about', '--question', '--role', '--refusal', '--record', '--reason', '--project'];

function parse(argv) {
  const out = { _: [], all: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all' || a === '--json') out[a.slice(2)] = true;
    else if (VALUE.includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2)] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };

// a decision step's question is one its Chief of Staff asked, so it is in the store of that session's own project; for a
// served product (--project) that is the serving project's store. The product's own store counts too: what its Chief of
// Staff asked before it was retired is still open there.
function questionChecker(root) {
  return (id) => {
    try { const r = require('./lib/operator-records.js').getRecord(root, id); return Boolean(r && r.kind === 'question'); } catch (err) { return false; }
  };
}

function main(argv, { cwd = process.cwd(), env = process.env, now, who: given, questionExists, deps = {} } = {}) {
  const a = parse(argv);
  let who = given || whoAmI({ cwd, env, project: a.project });
  const own = who.root;
  // a role session's own project is read from the session, so a --project naming another one was dropped and the
  // caller's own queue shown (or written) in its place. It is honoured for a product this project serves: that
  // product's Chief of Staff is this one, and its open steps are closed from here
  const asked = a.project ? path.resolve(cwd, a.project) : null;
  if (who.root && asked && real(asked) !== real(who.root)) {
    const sv = require('./lib/owner-stop.js').servedBy(asked, who.root, deps);
    if (!sv.ok) return { code: 1, out: `owner-queue.js: ${asked} is not a product ${who.root} serves: ${sv.why}.\nNothing was read or written.` };
    who = { ...who, root: asked };
  }
  if (!who.root) return { code: 2, out: 'owner-queue.js: no project found; pass --project <root>' };
  const [cmd, id] = a._;
  if (cmd === 'list') {
    const steps = Q.withChats(who.root, a.all ? Q.list(who.root) : Q.open(who.root), { env, live: deps.live });
    if (a.json) return { code: 0, out: JSON.stringify(steps, null, 2) };
    return { code: 0, out: (a.all ? steps.map((s) => `${s.id}  ${s.kind}  ${s.withdrawn_at ? `withdrawn ${s.withdrawn_at} by ${s.withdrawn_by}: ${s.withdrawn_why}` : s.done_at ? `done ${s.done_at}` : `open ${Q.age(s.at, now)}`}  ${s.what}${s.chat ? ` (${s.chat})` : ''}${!s.done_at && !s.withdrawn_at && Q.needsTerminal(s) ? Q.TERMINAL_MARK : ''}`) : Q.batchLines(steps, now)).join('\n') };
  }
  if (cmd !== 'add' && !(['done', 'withdraw'].includes(cmd) && id)) return { code: 2, out: USAGE };
  if (cmd === 'withdraw' && who.roleId) {
    const w = Q.withdraw(who.root, id, a.reason, { instance: who.instance, now, chief: who.roleId === 'chief-of-staff' });
    return w.ok ? { code: 0, out: `${id} withdrawn` } : { code: 1, out: `owner-queue.js: ${w.error}.\nSee the steps: \`owner-queue.js list --all\`` };
  }
  if (who.roleId !== 'chief-of-staff') return { code: 1, out: 'owner-queue.js: the Chief of Staff keeps the owner queue.\nMessage the Chief of Staff with the exact step.' };
  if (cmd === 'add') {
    const r = Q.add(who.root, a, { instance: who.instance, now, env, verifyRecord: deps.verifyRecord, live: deps.live, questionExists: questionExists || ((q) => [...new Set([own, who.root])].some((root) => questionChecker(root)(q))) });
    if (r.ok) return { code: 0, out: r.row.refusal ? `${r.row.id}: queued. Tell the owner now: ${r.row.steps} (${r.row.where})\nFor their phone: ${r.row.phone}\n${r.checked}\nWhen ${r.row.role} reports it done: owner-queue.js done ${r.row.id}` : `${r.row.id}: queued for the owner's daily batch` };
    return { code: 1, out: `owner-queue.js: refused: ${r.error}.${r.team === 'refused' ? '' : `\n${r.team === 'check' ? 'Message the Delivery Manager: it plans a reality check (`reality-check.js plan <bead>`) and the Reality Checker runs it.' : r.team ? 'Message the Delivery Manager: the team does it.' : "Queue it with exact steps: `owner-queue.js add --kind <kind> --what '<one action>' --where '<place>' --steps '<exact steps>'`"}`}` };
  }
  const r = Q.done(who.root, id, { instance: who.instance, now });
  if (!r.ok) return { code: 1, out: `owner-queue.js: ${r.error}.\nSee the open steps: \`owner-queue.js list --all\`` };
  return { code: 0, out: r.step.check ? `${id} done. Check it now: ${r.step.check}` : `${id} done` };
}

module.exports = { main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `owner-queue.js: ${err.message}\n${USAGE}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}
