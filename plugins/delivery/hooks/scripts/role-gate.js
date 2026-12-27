#!/usr/bin/env node
// hooks/scripts/role-gate.js — the gates a role session cannot skip by not calling a script. Run by the hook
// prepare-role.js registers in each role folder's own settings, through the project's stub (scripts/lib/role-hook.js):
//   role-gate.js pre    PreToolUse on a shell tool, stdin the hook event:
//     - a pull request is merged only by the Delivery Manager, never while the owner's pause is in force, and only
//       when the merge gate passes for that pull request at that head (scripts/merge-gate.js);
//     - the default branch of the product repository is not pushed to, by any role: it changes by a merge
//       (gate-push.js), and product code is pushed only when its tests passed on this host (scripts/check.js);
//     - a story bead is closed, or labelled state-verified, only when the evidence it needs exists
//       (scripts/evidence.js done, what `evidence.js check` prints);
//     - a bead is not claimed, or handed to somebody, while the owner's pause, a stop or an unready story holds it, and
//       another session's live claim is not taken, released or closed (scripts/lib/claim-gate.js).
//     What goes ahead without its check is told to the session in one line and recorded (goAhead).
//     - a deploy the project named (team.json deploy_command) is not run while the owner's pause is in force, unless the
//       call's description starts by saying it goes back or restarts (lib/deploy-command.js).
//   role-gate.js stop   Stop: a message of the owner's that may ask for a stop is not passed over (passed-stop.js); an
//                       answer a peer session asked for is sent (owed-reply.js); a message that sends
//                       the owner to another session has its link (owner-link.js). Each once.
// Which session runs it is read from the processes above it (scripts/lib/session-identity.js), never from the
// command. Outside a role session it says nothing. It never judges kill, systemctl, settings, or the plugin's own
// install or removal: the owner's stop path is not gated by any hook.
// When something cannot be read: the merge is refused, and a push whose repository or branch is not written out;
// a close or a claim whose beads are not written out too; everything else goes ahead. The stub holds the same rule for
// a crash or a time-out of this file.
const fs = require('fs');
const path = require('path');
const { readCalls, lineOf, base } = require('./gate-commands.js');
const { pushOf, pushProblem, testsProblem } = require('./gate-push.js');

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

// A merge the gate lets through that is not a call of its own: handed back as the command to run alone, then the record
// step. Built from the number, repository and head the gate has just checked.
function joinedProblem(merges, who, MG) {
  const R = lib('reviews.js');
  const L = require('./lane.js');
  const product = lib('gh-pr.js').productRepoOf(who.team, { roleDir: who.roleDir });
  const steps = merges.map((words) => {
    if (isRestMerge(words)) {
      const c = L.ghApiCall(words);
      const pr = L.MERGE_ENDPOINT.exec(c.endpoint)[2];
      return { pr, merge: MG.restMergeCmd(pr, product, c.fields.sha) };
    }
    const c = MG.ghPrCalls(lineOf(words)).find((x) => x.sub === 'merge');
    return { pr: c.pr, merge: MG.mergeCmd(c.pr, product, c.head) };
  });
  // one step for each pull request, however many times the call names it (`gh pr merge … || gh api …/merge`)
  const each = steps.filter((s, i) => steps.findIndex((x) => x.pr === s.pr) === i);
  const run = each.map(({ pr, merge }) => `${merge}, then as a second, separate call ${R.cmd('merge-gate.js', `merged ${pr}`, who.root)}`).join('; after that ');
  return `merge of PR ${each.map((s) => s.pr).join(' and ')} not run: a merge is a Bash call of its own, because a permission covers the command it names. Nothing in this call ran.\nRun this alone, with no other command, redirect or variable: ${run}. It squashes; add back any other option you need, with texts written out in single quotes.`;
}

// null, or why the merge is refused and what to do instead. lone (gate-commands.js readCalls): the call that is the whole
// command line
function mergeProblem(calls, who, { gh, verifyRecord, mcp = false, lone = null } = {}) {
  const merges = calls.filter(isMerge);
  if (!merges.length && !mcp) return null;
  const R = lib('reviews.js');
  if (who.roleId !== 'delivery-lead') return 'merging a pull request is the Delivery Manager\'s.\nMessage the Delivery Manager with the pull request and its review.';
  const paused = lib('goal.js').mergePause(who.root, { verifyRecord }); // merge-gate.js check reads it the same way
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
  // last, so that a merge refused for anything else is told that. The role's allow rule names `gh pr merge`; the merge
  // through `gh api` has none (lane-groups.json, native_allow false), so that one may still be asked about when alone
  const named = lone && merges.length === 1 && merges[0] === lone && lone[0] === 'gh' && (isRestMerge(lone) ? lone[1] === 'api' : lone[1] === 'pr' && lone[2] === 'merge');
  return named ? null : joinedProblem(merges, who, MG);
}

// ---- the deploy ----
// at the start of the description, so that a sentence which only mentions going back is none; the version is a word with a
// digit, however it is quoted
const GOING_BACK = /^\s*(?:going back to|restarting)\s+(?:(?:the|version|commit|image|build)\s+)*[`"'<#]?(?=[^\s`"'>]*\d)\w[\w.:\/+-]*/i;

// null, or why a deploy the project named is refused: only while the owner's pause is in force or cannot be verified. The
// way through is in the call's description, so the command stays the one the owner said yes to; it goes on record.
function deployProblem(deploys, who, { description, verifyRecord, notes = [] } = {}) {
  const paused = lib('goal.js').mergePause(who.root, { verifyRecord });
  if (!paused) return null;
  const said = (GOING_BACK.exec(String(description || '')) || [''])[0].trim();
  if (!said) return `no deploy now: ${paused}.\nLeave what runs as it is${who.roleId === 'delivery-lead' ? '' : ' and tell the Delivery Manager'}: the deploy waits for the owner. If you are putting back a version that already ran live, or starting the present one again, run the same command again, unchanged, with the Bash call's DESCRIPTION starting with \`going back to <that version>\` or \`restarting <that version>\`, for example \`going back to 620beb7\`.`;
  // written when the whole command goes ahead (goAhead): a chain refused for something else runs no deploy
  notes.push({ deployed: `${who.instance} ran a deploy (${deploys.map((d) => d.words).join(', ')}) under the owner's pause, saying "${said}", at ${new Date().toISOString()}`, tell: `It goes ahead under the owner's pause as "${said}", and the Delivery Manager's plan lists it.` });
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
  const flags = new Set(); // the long flags that take no value
  const put = (k, v) => values.set(k, [...(values.get(k) || []), v]);
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === '--') { ids.push(...rest.slice(i + 1)); break; }
    if (w.length < 2 || !w.startsWith('-')) { ids.push(w); continue; }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      if (eq > 0 && !valued.has(w.slice(0, eq)) && /^(?:1|t|true)$/i.test(w.slice(eq + 1))) flags.add(w.slice(0, eq)); // --claim=true
      else if (eq > 0) put(w.slice(0, eq), w.slice(eq + 1)); else if (valued.has(w)) put(w, rest[++i]); else flags.add(w);
      continue;
    }
    // one-letter flags may stand together (-qf); the first that takes a value takes the rest of the word, or the next one
    for (let k = 1; k < w.length; k++) {
      if (!valued.has(`-${w[k]}`)) continue;
      put(`-${w[k]}`, k + 1 < w.length ? w.slice(k + 1).replace(/^=/, '') : rest[++i]);
      break;
    }
  }
  return { ids, values, flags };
}
// a bd call read whole, or null: another command, a bd that names no verb, a call that only prints its help
function bdCall(words) {
  if (!/^bd(?:\.exe)?$/.test(base(words[0]))) return null;
  const B = require('./bd-guard.js');
  const bd = ['bd', ...words.slice(1)];
  const p = B.parseBd(bd);
  if (!p || words.some((w) => w === '--help' || w === '-h')) return null;
  const { ids, values, flags } = bdOperands(p.sub, require('./lane.js').splitBdGlobals(bd).rest.slice(p.sub.split(' ').length));
  return { p, closes: B.CLOSES(p), ids, flags, all: (...names) => names.flatMap((f) => values.get(f) || []) };
}
function closeOf(words) {
  const c = bdCall(words);
  if (!c) return null;
  const { p, ids, all } = c;
  const VERIFIED = lib('gates.js').STATE.verified;
  const names = (v) => typeof v === 'string' && v.split(',').some((l) => l.trim() === VERIFIED);
  if (p.sub === 'update' ? all('--status', '-s').includes('closed') : c.closes) return target(words, ids, false);
  if (['label add', 'tag'].includes(p.sub) && ids.some(names)) return target(words, ids.filter((x) => !names(x)), true);
  if (p.sub === 'update' && all('--add-label', '--set-labels').some(names)) return target(words, ids, true);
  return null;
}

// The tracker for one command, held to a deadline that the stub's own limit leaves room for (lib/role-hook.js LIMIT_MS)
const CLOSE_MS = 14000;
const storeFor = (who, bd, started, closing) => { const B = lib('bd.js'); return B.timedBd(bd || B.makeBd({ cwd: who.root }), started + (closing ? CLOSE_MS : lib('claim-gate.js').BUDGET_MS)); };

// null, or why the story may not close. A bead or story file that cannot be read goes ahead (fail open).
function closeProblem(calls, who, { bd, verifyRecord, started = Date.now(), notes = [], store = storeFor(who, bd, started, true) } = {}) {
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
  store.preload();
  for (const { ids, verified } of wanted) {
    for (const id of ids) {
      const what = 'whether it has the evidence its close needs';
      let bead = lib('bd.js').namedBead(store, id, what, notes);
      // a child takes its parent's labels from bd create --parent, and is no story for it
      if (bead && bead.parent && G.isStoryBead(bead) && !(bead.metadata || {}).story_file) { let up = null; try { up = store.show(bead.parent); } catch (err) { up = null; } bead = G.childAsRead(bead, up); }
      if (!bead || !G.isStoryBead(bead) || (bead.status === 'closed' && !verified)) continue;
      const inp = { ...C.gateInputs(who.root, bead, { bd: store, team: who.team }), recordOk: C.recordChecker(who.root, verifyRecord, bead) };
      if ((bead.metadata || {}).story_file && !inp.story) continue;
      const d = require(path.join(SCRIPTS, 'evidence.js')).done(bead, inp);
      if (d.ok) { if (store.missed) notes.push({ id, unchecked: what, why: store.why }); continue; }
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

// ---- the claim ----
// what a call does to who holds a bead: { kind: 'claim' | 'release' | 'close', ids, to, named } (named as for a close; to as
// lib/claim-gate.js reads it), or null. A status held in a variable is read as a release: it moves the bead either way.
const OWN_ACTOR = /^\$(?:BEADS_ACTOR|\{BEADS_ACTOR\})$/;
function moveOf(words) {
  const c = bdCall(words);
  if (!c) return null;
  const { p, ids, flags, all } = c;
  const { ME } = lib('claim-gate.js');
  const person = (x) => (x === undefined || x === '' ? null : OWN_ACTOR.test(x) ? ME : x);
  // these two take a bead bd picks, which no command names
  if ((p.sub === 'ready' && flags.has('--claim')) || (p.sub === 'close' && flags.has('--claim-next'))) return { kind: 'claim', ids: [], to: ME, named: false };
  const move = (kind, list, to = null) => ({ kind, to, ...target(words, list) });
  if (p.sub === 'assign') return ids.length < 2 ? null : move(person(ids[1]) ? 'claim' : 'release', ids.slice(0, 1), person(ids[1]));
  if (p.sub !== 'update') return c.closes ? move('close', ids) : null;
  const status = all('--status', '-s').pop();
  const assignee = all('--assignee', '-a').pop();
  if (status === 'closed') return move('close', ids);
  if (flags.has('--claim') || status === 'in_progress' || person(assignee)) return move('claim', ids, person(assignee) || (flags.has('--claim') ? ME : null));
  return status !== undefined || assignee !== undefined ? move('release', ids) : null;
}

// null, or why a bead may not be taken, released or closed by this session
function claimProblem(calls, who, deps = {}) {
  const moves = calls.map(moveOf).filter((m) => m && (m.kind === 'claim' || who.roleId !== 'delivery-lead'));
  if (!moves.length) return null;
  // a close that names no bead was refused above
  if (moves.some((m) => !m.named && m.kind !== 'close')) return 'which beads this claims or releases cannot be read, so whether one is held or stopped cannot be checked.\nWrite the bead ids out in the command (bd update <id> <id> --claim): no variable, no $(...), no xargs, no bead left for bd to pick.';
  return lib('claim-gate.js').claimProblem(moves, who, { ...deps, chained: calls.length > moves.length });
}

// ---- the hook ----
const deny = (reason) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
// a session whose role cannot be read is refused by every script that needs a role, the merge check included
// (what it says to do instead is left out: in a container that is refused the same way)
const noRole = (reason) => { const why = String(reason).replace(/[.;,]?\s*Run it as\b.*$/s, ''); return `the merge is refused: which role this session has cannot be established here (${why}).\nLeave the pull request open and message the Delivery Manager with it; the Delivery Manager merges from its own role session, outside any container.`; };
const unread = (why) => `the merge is refused because the merge gate could not run (${why}).\nRun merge-gate.js check <pr> to see why, then the merge command it prints.`;

// A question box holds its session until the owner answers, so the Chief of Staff's opens only while the owner is there
// and has read the words that are logged (lib/open-questions.js). Whatever cannot be told, the records that cannot be read
// included, lets it open: a question that is lost is worse than a held session.
function question(event, deps) {
  try {
    const id = deps.identity || lib('session-identity.js').identify();
    if (id.kind !== 'role' || id.roleId !== 'chief-of-staff') return '';
    const asked = ((event.tool_input || {}).questions || []).filter((q) => q && typeof q.question === 'string' && q.question.trim());
    const OQ = lib('open-questions.js');
    if (asked.length && lib('transcript.js').ownerHere(event.transcript_path) === false) return deny(OQ.refusal(id.projectRoot, asked));
    let logged = null;
    try { logged = OQ.loggedOf(id.projectRoot, asked); } catch (err) { /* it opens */ }
    if (logged && logged.missing.length) return deny(OQ.logFirst(id.projectRoot, logged.missing, id.instance));
    for (const q of asked) OQ.mark(id.projectRoot, q.question, 'box', { id: logged && logged.id(q), instance: id.instance });
  } catch (err) { /* it opens */ }
  return '';
}

// deps (tests): identity, gh, bd, verifyRecord, ghRuns, sessions
function pre(event, deps = {}) {
  const started = Date.now();
  const name = String((event && event.tool_name) || '');
  if (name === 'AskUserQuestion') return question(event, deps);
  const mcp = MCP_MERGE.test(name);
  const command = mcp ? '' : require('./lane.js').shellCommandOf(name, (event && event.tool_input) || {});
  if (command === null) return '';
  const { calls, unread: broken, lone } = readCalls(command);
  // a line whose quotes do not close is not run by a shell either; when it plainly holds a merge, it is not guessed at
  const RH = lib('role-hook.js');
  const lost = broken && !calls.some(isMerge) && RH.plainMerge(RH.flat(command));
  const merging = mcp || lost || calls.some(isMerge);
  const closing = calls.some(closeOf);
  const pushing = calls.some(pushOf);
  const moving = calls.some(moveOf);
  const other = merging || closing || pushing || moving;
  // The session's own identity, from the processes above this hook (session-identity.js), its subagents' and background
  // commands' included: they are the same session. No variable counts, neither one on the command nor one the session
  // carries. A role session is gated; a plain session, hosted by the background service or not, and no session are not.
  // Anything else cannot be decided: a merge is refused, a close, a claim and a push go ahead.
  let who;
  let deploys = [];
  let at = null; // whose deploy, should who.* not be readable
  try {
    const SI = lib('session-identity.js');
    const id = deps.identity || SI.identify();
    // the words that make a deploy are the project's own, so which project it is comes first
    if (id.kind === 'role' && command) {
      let team = null;
      try { team = lib('manifest.js').loadManifest(id.projectRoot).team; } catch (err) { team = null; } // the stub records it
      at = { root: id.projectRoot, instance: id.instance };
      if (team) deploys = lib('deploy-command.js').deploysIn(command, team.deploy_command);
    }
    if (!other && !deploys.length) return '';
    if (id.kind === 'plain' || id.kind === 'none') return '';
    if (id.kind !== 'role') throw new Error(id.why || 'the processes above it do not say');
    const env = { ...process.env };
    delete env[SI.DROPPED]; // for a check step (verify-run.js); on a session it would take its gate away
    // a push is judged by git's own configuration: bringing the project up to its origin first would only hold it
    if (!merging && !closing && !moving && !deploys.length) env.DELIVERY_NO_FRESH_ROOT = '1';
    who = lib('gate-context.js').whoAmI({ identity: id, env });
  } catch (err) {
    if (merging) return deny(noRole(oneLine(err)));
    return deploys.length ? goAhead([{ id: 'this deploy', unchecked: 'whether it may go ahead', why: oneLine(err) }], at) : '';
  }
  if (lost) return deny('this command names a merge and cannot be read: a quote, a bracket or a here-document in it does not close.\nRun the merge as a command of its own, as merge-gate.js check <pr> prints it.');
  if (merging) {
    let p;
    try { p = mergeProblem(calls, who, { ...deps, mcp, lone }); } catch (err) { p = unread(oneLine(err)); }
    if (p) return deny(p);
  }
  const notes = [];
  const broke = (what, err) => { notes.push({ id: `this ${what}`, unchecked: 'whether it may go ahead', why: oneLine(err) }); return null; };
  if (deploys.length) {
    let p = null;
    try { p = deployProblem(deploys, who, { ...deps, notes, description: event.tool_input.description }); } catch (err) { p = broke('deploy', err); }
    if (p) return deny(p);
  }
  if (pushing) {
    let p = null;
    const pushes = [];
    try { p = pushProblem(calls, who, { cwd: event.cwd, pushes }) || testsProblem(pushes, who, { notes }); } catch (err) { p = broke('push', err); }
    if (p) return deny(p);
  }
  // one reading of the tracker for both
  const asked = { ...deps, started, notes, store: storeFor(who, deps.bd, started, closing) };
  if (closing) {
    let p = null;
    try { p = closeProblem(calls, who, asked); } catch (err) { p = broke('close', err); }
    if (p) return deny(p);
  }
  if (moving) {
    let p = null;
    try { p = claimProblem(calls, who, asked); } catch (err) { p = broke('claim', err); }
    if (p) return deny(p);
  }
  return goAhead(notes, who);
}

// The command goes ahead. What was not checked is said to the session in one line and recorded, where the Delivery
// Manager's plan and the team status show it (lib/warnings.js uncheckedLines).
function goAhead(notes, who) {
  const by = new Map(); // why -> what -> ids
  for (const n of notes.filter((x) => x.unchecked)) {
    const why = String(n.why || 'it could not be read in time').replace(/[.\s]+$/, '');
    const texts = by.get(why) || by.set(why, new Map()).get(why);
    texts.set(n.unchecked, new Set(texts.get(n.unchecked)).add(n.id));
  }
  const named = (ids) => `${[...ids].slice(0, 5).join(', ')}${ids.size > 5 ? ` and ${ids.size - 5} more` : ''}`;
  const what = [...by].map(([why, texts]) => `since ${why}: ${[...texts].map(([text, ids]) => `${named(ids)}: ${text}`).join('; ')}`).join('; ');
  const beads = new Set(notes.filter((n) => n.unchecked).map((n) => n.id));
  const lines = [...new Set(notes.map((n) => n.tell).filter(Boolean))];
  for (const { deployed } of notes.filter((n) => n.deployed)) {
    const W = lib('warnings.js');
    W.record(who.root, { kind: W.UNDER_PAUSE, detail: deployed, raisedBy: who.instance, instance: who.instance });
  }
  if (what) {
    lines.unshift(`Not checked, ${what}. It goes ahead, and the Delivery Manager's plan lists it.`);
    const W = lib('warnings.js');
    W.record(who.root, { kind: W.UNCHECKED, bead: beads.size === 1 ? [...beads][0] : null, detail: `${who.instance} went ahead unchecked, ${what}`, raisedBy: who.instance, instance: who.instance });
  }
  return lines.length ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: lines.join('\n') } }) : '';
}

// the stub ends this file 8 seconds after its start (scripts/lib/role-hook.js LIMIT_MS.stop), and what it found is lost:
// the link check is over before that
const STOP_MS = 6000;
function stop(event, deps = {}) {
  try {
    if (!event || !event.transcript_path) return '';
    const id = deps.identity || lib('session-identity.js').identify();
    if (id.kind !== 'role') return '';
    // the owner's words come before a peer's
    const reason = require('./passed-stop.js').passedStop(event, { mayStopTeam: lib('goal.js').STOP_WRITERS.includes(id.roleId) })
      || (event.stop_hook_active ? null : (require('./owed-reply.js').owedReply(event.transcript_path) || {}).reason);
    // last and within a time of its own, so the two before it stand; said together, since a turn comes back once
    const link = event.stop_hook_active ? null : require('./owner-link.js').ownerLink(event, id, deps);
    const all = [reason, link].filter(Boolean).join('\n\n');
    return all ? JSON.stringify({ decision: 'block', reason: all }) : '';
  } catch (err) { return ''; }
}

// the Chief of Staff's core rules, again with each prompt (role-context.js CORE_RULES)
function prompt(event, deps = {}) {
  try {
    const id = deps.identity || lib('session-identity.js').identify();
    if (id.kind !== 'role' || id.roleId !== 'chief-of-staff') return '';
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: require('./role-context.js').CORE_RULES } });
  } catch (err) { return ''; }
}

module.exports = { prompt, pre, stop, deployProblem, mergeProblem, closeProblem, claimProblem, isMerge, closeOf, moveOf };

if (require.main === module) {
  // a throw here is a non-zero exit, which the stub answers (the merge refused, anything else let through)
  const event = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(process.argv[2] === 'prompt' ? prompt(event) : process.argv[2] === 'stop' ? stop(event, { until: Date.now() - process.uptime() * 1000 + STOP_MS }) : pre(event));
}
