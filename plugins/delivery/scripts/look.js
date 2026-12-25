#!/usr/bin/env node
// scripts/look.js — what is wrong with a team, what holds it, and what would put it right. Read only.
//   look.js [--project <root>] [--json | --answer [--all]]
// --answer: one answer for somebody who asks what to do, about the worst thing found (lib/look.js answer); with --all
// the other problems follow in the same words.
// Run from the installed plugin, in any folder, by anybody: no role, no project stub. Without --project: every team on
// this machine, in short. It writes nothing and starts nothing. Each part is read by a process of its own with its own
// time limit, all beside each other, so a part that hangs, is missing or is damaged is named ("Could not read ...") and
// the others answer; the whole ends within LIMIT_MS. This file loads only node's own modules and two small files, so it
// still runs when a library of the plugin does not load.
// Exit codes: 0 nothing wrong; 1 a problem, or a part that could not be read; 2 usage.
const os = require('os');
const path = require('path');
const { run, secs } = require('./lib/timed.js');
const L = require('./lib/look.js');

const USAGE = 'usage: look.js [--project <root>] [--json | --answer [--all]]';
const LIMIT_MS = 18000;
// the sessions are asked first, since three parts need them; then the rest, all at once
const FIRST_MS = 6000;
const PART_MS = 11000;
const AT_ONCE = 24;
const PARTS = Object.keys(L.PARTS);

function parse(argv) {
  const o = { json: false, answer: false, all: false, project: null, part: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') o.json = true;
    else if (argv[i] === '--answer') o.answer = true;
    else if (argv[i] === '--all') { o.answer = true; o.all = true; }
    else if (['--project', '--part'].includes(argv[i]) && argv[i + 1] && !argv[i + 1].startsWith('--')) { o[argv[i].slice(2)] = argv[i + 1]; i++; } else if (['-h', '--help'].includes(argv[i])) o.help = true;
    else throw new Error(`${argv[i]} is not understood`);
  }
  return o;
}

// one part, in a process of its own: { ok, v } or { ok: false, why }
async function part(name, { root, sessions, ms, env }) {
  const r = await run(process.execPath, [__filename, '--part', name], { ms, env, input: JSON.stringify({ root, sessions }) });
  if (!r.ok) return { ok: false, why: r.why };
  try { return JSON.parse(r.out); } catch (err) { return { ok: false, why: 'its answer was not understood' }; }
}

async function look({ project = null, all = false, env = process.env, home = os.homedir(), scripts = __dirname } = {}) {
  const from = Date.now();
  const left = () => LIMIT_MS - (Date.now() - from);
  const [teams, sessions, held] = await Promise.all(['teams', 'sessions', 'held'].map((name) => part(name, { env, ms: FIRST_MS })));
  const roots = project ? [path.resolve(project)] : teams.ok ? teams.v.roots : [];
  const jobs = roots.flatMap((root) => PARTS.map((name) => ({ root, name })));
  const got = new Map(roots.map((r) => [r, {}]));
  const next = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const ms = Math.min(PART_MS, left());
      got.get(j.root)[j.name] = ms < 300 ? { ok: false, why: `no time was left for it within ${secs(LIMIT_MS)}; look at this team alone with --project` } : await part(j.name, { root: j.root, sessions: sessions.ok ? sessions.v : null, ms, env });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  const tilde = (p) => (p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);
  // the home folder in a reason some library gave; in quotes a shell would not take "~" for it, so there it stays
  const inHome = new RegExp(`(^|[\\s(=])${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, 'gm');
  const ctx = { now: Date.now(), scripts, tilde };
  const machine = L.lookMachine({ teams, sessions, held }, ctx);
  // in the order of PARTS, whichever answered first
  const out = roots.map((root) => L.lookTeam({ root, parts: Object.fromEntries(PARTS.map((k) => [k, got.get(root)[k]])) }, ctx));
  const ok = [machine, ...out].every((x) => !x.problems.length && !x.unread.length);
  const said = L.answer({ teams: out, machine });
  const home2tilde = (text) => text.replace(inHome, '$1~/');
  const first = (text) => (held.ok && held.v ? `${held.v}\n${text}` : text);
  return { ok, ms: Date.now() - from, teams: out, machine, answer: said, answerText: first(home2tilde(L.renderAnswer(said, { all }))), text: first(home2tilde(L.render({ teams: out, machine, one: Boolean(project), scripts, tilde }))) };
}

// the child: reads its one part and prints it. Nothing in this process can write a file.
function child(name) {
  const P = require('./lib/look-parts.js');
  P.readOnly();
  const { root, sessions } = JSON.parse(require('fs').readFileSync(0, 'utf8') || '{}');
  const say = console.log;
  console.log = console.error; // a library that talks does not spoil the answer
  let r;
  try { r = { ok: true, v: (P.machine[name] || P.team[name])({ root, sessions, env: process.env, home: os.homedir() }) }; } catch (err) { r = { ok: false, why: P.first(err) }; }
  say(JSON.stringify(r, (k, x) => (typeof x === 'string' ? P.plain(x) : x)));
}

module.exports = { look, parse, LIMIT_MS };

if (require.main === module) {
  let o = null;
  try { o = parse(process.argv.slice(2)); } catch (err) { console.error(`look.js: ${err.message}\n${USAGE}`); process.exitCode = 2; }
  if (o && o.help) console.log(USAGE);
  else if (o && o.part) child(o.part);
  else if (o) {
    // read only: git takes no lock of its own to refresh what it knows, and gh keeps no note of its own version
    look({ project: o.project, all: o.all, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GH_NO_UPDATE_NOTIFIER: '1' } }).then((r) => {
      const { text, answerText, ...facts } = r;
      console.log(o.json ? JSON.stringify(facts, null, 2) : o.answer ? answerText : text);
      process.exitCode = r.ok ? 0 : 1;
    }, (err) => { console.error(`look.js: ${err.message}`); process.exitCode = 1; });
  }
}
