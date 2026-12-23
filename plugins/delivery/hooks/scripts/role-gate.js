#!/usr/bin/env node
// hooks/scripts/role-gate.js — the gates a role session cannot skip by not calling a script. Run by the hook
// prepare-role.js registers in each role folder's own settings, through the project's stub (scripts/lib/role-hook.js):
//   role-gate.js pre    PreToolUse on a shell tool, stdin the hook event:
//     - a pull request is merged only by the Delivery Manager, never while the owner's pause is in force, and only
//       when the merge gate passes for that pull request at that head (scripts/merge-gate.js);
//     - a story bead is closed, or labelled state-verified, only when the evidence it needs exists
//       (scripts/evidence.js done, what `evidence.js check` prints).
//   role-gate.js stop   Stop: an answer a peer session asked for is sent, once (owed-reply.js).
// Which session runs it is read from the processes above it (scripts/lib/session-identity.js), never from the
// command. Outside a role session it says nothing. It never judges kill, systemctl, settings, or the plugin's own
// install or removal: the owner's stop path is not gated by any hook.
// When something cannot be read: the merge is refused, everything else goes ahead. The stub holds the same rule for
// a crash or a time-out of this file.
const fs = require('fs');
const path = require('path');
const { readCalls, lineOf, base } = require('./gate-commands.js');

const SCRIPTS = path.join(__dirname, '..', '..', 'scripts');
const lib = (name) => require(path.join(SCRIPTS, 'lib', name));
const oneLine = (x) => String((x && x.message) || x || '').split('\n')[0].slice(0, 200);

// ---- the merge ----
const MCP_MERGE = /^mcp__.*merge_(?:pull|merge)_?request|^mcp__.*auto_?merge/i;
const isRestMerge = (words) => {
  const L = require('./lane.js');
  const c = L.ghApiCall(words);
  return Boolean(c && c.method === 'PUT' && L.MERGE_ENDPOINT.test(c.endpoint || ''));
};
// curl or wget writing to GitHub's merge endpoint, or a GraphQL merge through them
const isHttpMerge = (words) => ['curl', 'wget'].includes(base(words[0])) && /github/i.test(words.join(' '))
  && ((/\/pulls\/[^/\s]+\/merge\b/i.test(words.join(' ')) && /(?:^|\s)(?:-X\s*|--request[\s=]|--method[\s=])['"]?PUT\b/i.test(words.join(' ')))
    || /mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest/i.test(words.join(' ')));
// `gh api .../pulls/N/merge` with no method and no field only asks whether N is merged
const isRead = (words) => {
  const L = require('./lane.js');
  const c = L.ghApiCall(words);
  return Boolean(c && !c.bad && L.MERGE_ENDPOINT.test(c.endpoint || '') && (c.method === 'GET' || (!c.method && !Object.keys(c.fields).length)) && !words.some((w) => /^--input\b/.test(w)));
};
// `gh pr merge [n] --help` prints, and `--disable-auto` takes an auto-merge back: the whole call, nothing else in it (a
// flag that takes a value could take "--help" as that value)
const NO_MERGE = /^gh(?: (?:-R|--repo)[ =]\S+)? pr(?: (?:-R|--repo)[ =]\S+)? merge(?: (?:-R|--repo)[ =]\S+| \d+| https:\/\/\S+)* (?:--help|-h|--disable-auto)(?: (?:-R|--repo)[ =]\S+| \d+)*$/;
const isMerge = (words) => (base(words[0]) === 'gh' && !NO_MERGE.test(words.join(' ')) && require('./lane.js').mergeAttempt(lineOf(words)) && !isRead(words)) || isHttpMerge(words);

// Whether the owner's pause holds the merge: the reason, or null. Read as goal.js reads it, and stricter where that
// reading would call a pause it cannot check "off": a goal sheet that is there and does not parse, and a pause whose
// own record cannot be verified now. An entry with no record at all was never the owner's and pauses nothing.
function pauseProblem(root, { verifyRecord } = {}) {
  const Goal = lib('goal.js');
  let text = null;
  try { text = fs.readFileSync(path.join(root, Goal.GOAL_REL), 'utf8'); } catch (err) { if (err.code !== 'ENOENT') return `the owner's pause cannot be read (${oneLine(err)})`; }
  if (text === null) return null;
  let sheet;
  try { sheet = JSON.parse(text); } catch (err) { return `the owner's pause cannot be read (${Goal.GOAL_REL} is not JSON)`; }
  if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) return `the owner's pause cannot be read (${Goal.GOAL_REL} is not a goal sheet)`;
  const p = Goal.activePause(root, { verifyRecord, warn: false, maxLookups: 0 });
  if (p.paused) return `the owner's pause is in force (${p.by})`;
  const e = sheet.fields && sheet.fields.pause;
  if (e && e.record && ['paused', 'stopped'].includes(e.value)) return `a pause of the owner's is written and cannot be verified (${oneLine(Goal.resolve(root, 'pause', { verifyRecord, warn: false }).ignored || e.record)})`;
  return null;
}

// null, or why the merge is refused and what to do instead
function mergeProblem(calls, who, { gh, verifyRecord, mcp = false } = {}) {
  const merges = calls.filter(isMerge);
  if (!merges.length && !mcp) return null;
  const R = lib('reviews.js');
  if (who.roleId !== 'delivery-lead') return 'merging a pull request is the Delivery Manager\'s.\nMessage the Delivery Manager with the pull request and its review.';
  const paused = pauseProblem(who.root, { verifyRecord });
  if (paused) return `no merge now: ${paused}.\nLeave the pull request open and tell whoever asked that it waits for the owner; read it with ${R.cmd('goal.js', 'show', who.root)}`;
  const other = `this form of merge cannot be checked against the review.\nRun ${R.cmd('merge-gate.js', 'check <pr>', who.root)} and the merge command it prints.`;
  if (mcp) return other;
  const MG = require(path.join(SCRIPTS, 'merge-gate.js'));
  for (const words of merges) {
    const line = lineOf(words);
    const p = MG.mergeCommandProblem(line, { root: who.root, team: who.team, gh, roleDir: who.roleDir });
    if (p) return p;
    // only the two forms the gate parses were checked: auto-merge, GraphQL, curl and the rest were not
    if (!isRestMerge(words) && !MG.ghPrCalls(line).some((c) => c.sub === 'merge')) return other;
  }
  return null;
}

// ---- the close ----
// what a close call names: { ids, verified, named } where verified means the write marks it state-verified, and named
// is false when the beads are not all written out (a variable, a substitution, none at all, more fed by xargs)
const LITERAL_ID = /^[A-Za-z0-9][\w.:-]*$/;
const target = (words, ids, verified) => ({ ids, verified, named: !words.fed && ids.length > 0 && ids.every((x) => LITERAL_ID.test(x)) });
// The flags of each verb that take a value, and bd's global ones (bd --help): any other flag takes none, so the word after
// it is a bead. bd-guard's parseBd guesses the other way round, which hid the id in `bd close -q <id>`.
const BD_VALUES = {
  global: ['--actor', '--db', '-C', '--directory', '--dolt-auto-commit'],
  close: ['-r', '--reason', '--reason-file', '--session'],
  'gate resolve': ['-r', '--reason'],
  duplicate: ['--of'],
  supersede: ['--with'],
  update: ['--acceptance', '--add-label', '--append-notes', '-a', '--assignee', '--await-id', '--body-file', '--defer', '-d', '--description', '--design', '--design-file', '--due', '-e', '--estimate', '--external-ref',
    '--metadata', '--notes', '--parent', '-p', '--priority', '--remove-label', '--session', '--set-labels', '--set-metadata', '--spec-id', '-s', '--status', '--title', '-t', '--type', '--unset-metadata'],
};
BD_VALUES.done = BD_VALUES.close;
// the operands and the flags' values after the verb: { ids, values: Map flag -> [value] }
function bdOperands(sub, rest) {
  const valued = new Set([...BD_VALUES.global, ...(BD_VALUES[sub] || [])]);
  const ids = [];
  const values = new Map();
  const put = (k, v) => values.set(k, [...(values.get(k) || []), v]);
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === '--') { ids.push(...rest.slice(i + 1)); break; }
    if (w.length < 2 || !w.startsWith('-')) { ids.push(w); continue; }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      if (eq > 0) put(w.slice(0, eq), w.slice(eq + 1)); else if (valued.has(w)) put(w, rest[++i]);
      continue;
    }
    // one-letter flags may stand together (-qf); the first that takes a value takes the rest of the word, or the next one
    for (let k = 1; k < w.length; k++) {
      if (!valued.has(`-${w[k]}`)) continue;
      put(`-${w[k]}`, k + 1 < w.length ? w.slice(k + 1).replace(/^=/, '') : rest[++i]);
      break;
    }
  }
  return { ids, values };
}
function closeOf(words) {
  if (!/^bd(?:\.exe)?$/.test(base(words[0]))) return null;
  const B = require('./bd-guard.js');
  const bd = ['bd', ...words.slice(1)];
  const p = B.parseBd(bd);
  if (!p || words.some((w) => w === '--help' || w === '-h')) return null;
  const VERIFIED = lib('gates.js').STATE.verified;
  const names = (v) => typeof v === 'string' && v.split(',').some((l) => l.trim() === VERIFIED);
  const { ids, values } = bdOperands(p.sub, require('./lane.js').splitBdGlobals(bd).rest.slice(p.sub.split(' ').length));
  const all = (...flags) => flags.flatMap((f) => values.get(f) || []);
  if (p.sub === 'update' ? all('--status', '-s').includes('closed') : B.CLOSES(p)) return target(words, ids, false);
  if (['label add', 'tag'].includes(p.sub) && ids.some(names)) return target(words, ids.filter((x) => !names(x)), true);
  if (p.sub === 'update' && all('--add-label', '--set-labels').some(names)) return target(words, ids, true);
  return null;
}

// null, or why the story may not close. A bead or story file that cannot be read goes ahead (fail open).
function closeProblem(calls, who, { bd, verifyRecord } = {}) {
  const wanted = calls.map(closeOf).filter(Boolean);
  if (!wanted.length) return null;
  const blind = wanted.filter((w) => !w.named);
  if (blind.length) {
    const label = blind.every((w) => w.verified);
    return `which beads this ${label ? 'marks verified' : 'closes'} cannot be read, so their evidence cannot be checked.\nWrite the bead ids out in the command (${label ? 'bd label add <id> state-verified' : 'bd close <id> <id> ...'}): no variable, no $(...), no xargs.`;
  }
  const G = lib('gates.js');
  const C = lib('gate-context.js');
  const R = lib('reviews.js');
  const store = bd || lib('bd.js').makeBd({ cwd: who.root, timeoutMs: 5000 });
  for (const { ids, verified } of wanted) {
    for (const id of ids) {
      let bead = null;
      try { bead = store.show(id); } catch (err) { bead = null; }
      if (!bead || !G.isStoryBead(bead) || (bead.status === 'closed' && !verified)) continue;
      const inp = { ...C.gateInputs(who.root, bead, { bd: store, team: who.team }), recordOk: C.recordChecker(who.root, verifyRecord) };
      if ((bead.metadata || {}).story_file && !inp.story) continue;
      const d = require(path.join(SCRIPTS, 'evidence.js')).done(bead, inp);
      if (d.ok) continue;
      const open = (d.criteria || []).filter((c) => !c.row && !c.waiver);
      const why = d.problem || (d.empty ? 'it has no acceptance criteria to show evidence for' : `${open.slice(0, 3).map((c) => `criterion ${c.n}: ${c.why}`).join('; ')}${open.length > 3 ? `; and ${open.length - 3} more` : ''}`);
      const next = who.roleId === 'delivery-lead'
        ? `Leave it open and tell whoever asked what it waits for: ${R.cmd('evidence.js', `check ${id}`, who.root)}. A story not to be delivered is cut on the owner's record (evidence.js cut).`
        : `Leave it open and message the Delivery Manager: ${id} needs its evidence rows.`;
      return `${verified ? `${id} may not be marked verified` : `close of story ${id} refused`}: ${String(why).slice(0, 400)}.\n${next}`;
    }
  }
  return null;
}

// ---- the hook ----
const deny = (reason) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
// a session whose role cannot be read is refused by every script that needs a role, the merge check included
// (what it says to do instead is left out: in a container that is refused the same way)
const noRole = (reason) => { const why = String(reason).replace(/[.;,]?\s*Run it as\b.*$/s, ''); return `the merge is refused: which role this session has cannot be established here (${why}).\nLeave the pull request open and message the Delivery Manager with it; the Delivery Manager merges from its own role session, outside any container.`; };
const unread = (why) => `the merge is refused because the merge gate could not run (${why}).\nRun merge-gate.js check <pr> to see why, then the merge command it prints.`;

// deps (tests): identity, gh, bd, verifyRecord
function pre(event, deps = {}) {
  const name = String((event && event.tool_name) || '');
  const mcp = MCP_MERGE.test(name);
  const command = mcp ? '' : require('./lane.js').shellCommandOf(name, (event && event.tool_input) || {});
  if (command === null) return '';
  const { calls, unread: broken } = readCalls(command);
  // a line whose quotes do not close is not run by a shell either; when it plainly holds a merge, it is not guessed at
  const RH = lib('role-hook.js');
  const lost = broken && !calls.some(isMerge) && RH.plainMerge(RH.flat(command));
  const merging = mcp || lost || calls.some(isMerge);
  const closing = calls.some(closeOf);
  if (!merging && !closing) return '';
  // The session's own identity, from the processes above this hook (session-identity.js), its subagents' and background
  // commands' included: they are the same session. No variable counts, neither one on the command nor one the session
  // carries. A role session is gated; a plain session, hosted by the background service or not, and no session are not.
  // Anything else cannot be decided: a merge is refused and a close goes ahead.
  let who;
  try {
    const SI = lib('session-identity.js');
    const id = deps.identity || SI.identify();
    if (id.kind === 'plain' || id.kind === 'none') return '';
    if (id.kind !== 'role') throw new Error(id.why || 'the processes above it do not say');
    const env = { ...process.env };
    delete env[SI.DROPPED]; // for a check step (verify-run.js); on a session it would take its gate away
    who = lib('gate-context.js').whoAmI({ identity: id, env });
  } catch (err) { return merging ? deny(noRole(oneLine(err))) : ''; }
  if (lost) return deny('this command names a merge and cannot be read: a quote, a bracket or a here-document in it does not close.\nRun the merge as a command of its own, as merge-gate.js check <pr> prints it.');
  if (merging) {
    let p;
    try { p = mergeProblem(calls, who, { ...deps, mcp }); } catch (err) { p = unread(oneLine(err)); }
    if (p) return deny(p);
  }
  if (closing) {
    let p = null;
    try { p = closeProblem(calls, who, deps); } catch (err) { p = null; }
    if (p) return deny(p);
  }
  return '';
}

function stop(event, deps = {}) {
  try {
    if (!event || event.stop_hook_active) return '';
    const owed = require('./owed-reply.js').owedReply(event.transcript_path);
    if (!owed) return '';
    const SI = lib('session-identity.js');
    if ((deps.identity || SI.identify()).kind !== 'role') return '';
    return JSON.stringify({ decision: 'block', reason: owed.reason });
  } catch (err) { return ''; }
}

module.exports = { pre, stop, pauseProblem, mergeProblem, closeProblem, isMerge, closeOf };

if (require.main === module) {
  // a throw here is a non-zero exit, which the stub answers (the merge refused, anything else let through)
  const event = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(process.argv[2] === 'stop' ? stop(event) : pre(event));
}
