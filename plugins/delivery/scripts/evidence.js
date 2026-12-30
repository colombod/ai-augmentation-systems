#!/usr/bin/env node
// scripts/evidence.js — evidence rows (R-11) and the merged / deployed / verified states (R-12).
//   evidence.js add <bead> --criterion <n> --result pass|fail --surface <id> --sha <deployed sha>
//               [--run <run id, log query or URL>] [--host h] [--app a] [--mode m] [--install-artifact x]
//               [--record dec-...]   (a criterion a reality check verifies counts from a DM row only on the owner's record)
//   evidence.js state <bead> merged --pr <n> [--sha <its commit, where no merge is recorded>] | deployed --sha <sha> [--version <what the surface shows>]
//   evidence.js waive <bead> --criterion <n> --record <dec-...> --risk '<risk accepted>'
//   evidence.js cut <bead> --record <dec-...> --reason '<why the story is not delivered>'
//   evidence.js tie <bead> --requirement <initiative/id> --criterion <n[,n]> --reason '<why>'   finished work met a requirement
//               its story does not name: said afterwards, read by trace.js alone; no story, scope or check changes
//   evidence.js untie <bead> --requirement <initiative/id> --reason '<why>'                      takes that back
//   evidence.js list <bead> | evidence.js check <bead>       read only
//   evidence.js sprint-line [<item>]      the line the owner has not been told yet (lib/sprint-line.js); after closing an item
//   evidence.js told [<item> ...] [--merged <item>,...] [--ended <item>,...]   that line was sent
// Rows go to <project>/.delivery/evidence/<bead>.ndjson: append-only and hash-chained, with the
// writer's role (from the session marker), actor, time and the criterion's own hash. Writes need a
// role session: rows by the Delivery Manager, or by a Reality Checker through reality-check.js run-record
// (which checks the version on screen and the capture first), never by an author of the story;
// states, waivers and cuts by the Delivery Manager; ties by the Product Manager or the Delivery Manager. A row whose surface or observed tuple
// (--host/--app/--mode override the declared one) differs from the story's is kept as a side arm (D2);
// one on another sha than the deployed one is a side arm (D3). When every criterion has a counting row
// the bead gets state-verified. Exit codes: 0 done; 1 refused; 2 usage.
const G = require('./lib/gates.js');
const { tupleOf, sameTuple, describe, TUPLE } = require('./lib/surface.js');
const { whoAmI, gateInputs, writerProblem, recordChecker, EVIDENCE_WRITERS } = require('./lib/gate-context.js');

const USAGE = 'usage: evidence.js add <bead> --criterion <n> --result pass|fail --surface <id> --sha <sha> [--run <ref>] | state <bead> merged --pr <n> [--sha <sha>] | state <bead> deployed --sha <sha> [--version <v>] | waive <bead> --criterion <n> --record <dec-...> --risk <text> | cut <bead> --record <dec-...> --reason <text> | tie <bead> --requirement <initiative/id> --criterion <n[,n]> --reason <text> | untie <bead> --requirement <initiative/id> --reason <text> | list <bead> | check <bead> | sprint-line [<item>] | told [<item> ...] [--merged <item>,...] [--ended <item>,...]';
const VALUE = ['--criterion', '--result', '--surface', '--sha', '--run', '--pr', '--record', '--risk', '--reason', '--project', '--host', '--app', '--mode', '--install-artifact', '--version', '--ended', '--merged', '--requirement'];

function parse(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUE.includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2).replace('-', '_')] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

const refuse = (text) => ({ code: 1, out: `evidence.js: ${text}` });
// a flag whose value is missing or not one it accepts: usage (exit 2), the flag named first, then what it
// accepts, then the usage line, so a mistyped `--result passed` says which flag is wrong
const got = (v) => (v === undefined ? 'got nothing' : `got ${JSON.stringify(v)}`);
const badFlag = (text) => ({ code: 2, out: `evidence.js: ${text}\n${USAGE}` });
const SHA_FLAG = (v) => badFlag(`--sha must be a commit sha, 7 to 40 hexadecimal characters (${got(v)})`);
const SHA = /^[0-9a-f]{7,40}$/i; // as lib/reviews.js SHA

function done(bead, inp) {
  if (inp.evidenceProblem) return { ok: false, criteria: [], problem: inp.evidenceProblem };
  const drift = G.scopeDrift(inp.story, bead);
  if (drift) return { ok: false, criteria: [], problem: `${drift.detail} (D1)` };
  const cut = G.beadCriteriaDrift(inp.checkStory, bead, inp.checkScript, inp.rows, inp.recordOk);
  if (cut) return { ok: false, criteria: [], problem: `${cut.detail} (D1)` };
  const d = G.doneCheck({ story: inp.checkStory, bead, rows: inp.rows, surface: inp.surface, noSurface: inp.noSurface, instances: inp.instances, recordOk: inp.recordOk, script: inp.checkScript });
  // beside a row that cites a record of the other project: which one (gate-context.js whose)
  const whose = (rowId) => { const r = rowId && inp.rows.find((x) => x.id === rowId); const w = r && r.record && inp.recordOk && inp.recordOk.whose ? inp.recordOk.whose(r.record) : ''; return w && `, ${r.record}${w}`; };
  // the row a line rests on, passed or failed, says where it ran
  for (const c of d.criteria) { const id = c.row || (/^(ev-\S+) is a /.exec(c.why || '') || [])[1]; const row = id && inp.rows.find((r) => r.id === id); if (row) c.where = whereText(row); }
  for (const x of [d, ...d.criteria]) { const w = whose(x.cut || x.row || x.waiver); if (w) x.whose = w; }
  return d;
}

// Append a row and record the new chain head in the bead (evidence_head), so the gate can tell a row
// written here from one written by hand, the last row included.
// A bead that cannot be read back is not written to: nothing says it is there, or what it holds.
// The row stands, the head is left unrecorded, and the caller says so (headProblem).
function record(store, root, id, row, recorded) {
  const full = G.appendEvidence(root, id, row, { recorded });
  const why = writeHead(store, id, full.head);
  if (why) G.noteUnrecorded(root, id, full.head);
  return why ? Object.assign(full, { headProblem: `warning: ${full.id} is written, but ${why}, so its evidence_head is not recorded: the next evidence.js command that writes to ${id} from this machine records it; if bd stays unanswering, message the Delivery Manager` }) : full;
}
// tried three times, since a busy tracker answers the next call: null, or why the head is not recorded
function writeHead(store, id, head) {
  const B = require('./lib/bd.js');
  let why = null;
  for (let i = 0; i < 3; i++) {
    const fresh = B.lookupBead(store, id);
    if (!fresh.bead) { why = B.lookupProblem(id, fresh); continue; }
    try { store.update(id, { metadata: { ...(fresh.bead.metadata || {}), evidence_head: head } }); return null; } catch (err) { why = `bd did not take the write (${B.readError(err)})`; }
  }
  return why;
}
// A head left behind by an earlier failed write is recorded before anything is added to the evidence.
function repairHead(store, root, bead) {
  const ev = G.readEvidenceChecked(root, bead.id);
  const want = (bead.metadata || {}).evidence_head;
  if (ev.problem || !ev.head || (want && want.hash === ev.head.hash) || G.headProblem(ev, bead)) return;
  if (!writeHead(store, bead.id, ev.head)) bead.metadata = { ...(bead.metadata || {}), evidence_head: ev.head };
}
// The same for a tie. Where the tracker did not take the new head, the row is taken out again, so that the pass rows beside
// it go on counting: { full } or { undone: why }. unsure: whether the tracker took it cannot be read, so the row stays.
function recordTie(store, root, id, row, recorded) {
  const B = require('./lib/bd.js');
  const fs = require('fs');
  const full = G.appendEvidence(root, id, row, { recorded });
  const undo = (why) => {
    const file = G.evidenceFile(root, id);
    const line = `${JSON.stringify(full)}\n`;
    return require('./lib/lock.js').withLock(`${file}.lock`, () => {
      const text = fs.readFileSync(file, 'utf8');
      if (!text.endsWith(line)) return { full, unsure: why };
      if (text === line) fs.rmSync(file); else fs.truncateSync(file, Buffer.byteLength(text) - Buffer.byteLength(line));
      return { undone: why };
    }, { strict: true, waitMs: 2000 });
  };
  const fresh = B.lookupBead(store, id);
  if (!fresh.bead) return undo(B.lookupProblem(id, fresh));
  try { store.update(id, { metadata: { ...(fresh.bead.metadata || {}), evidence_head: full.head } }); } catch (err) {
    const why = `the tracker did not take it: ${String(err.message).split('\n')[0]}`;
    const back = B.lookupBead(store, id);
    if (!back.bead) { G.noteUnrecorded(root, id, full.head); return { full, unsure: why }; }
    const head = (back.bead.metadata || {}).evidence_head;
    if (!head || head.hash !== full.head.hash) return undo(why);
  }
  return { full };
}
const headNote = (row) => (row.headProblem ? `\n${row.headProblem}` : '');

// state-verified follows the rows: set when every criterion counts, removed when they no longer do
// again: the deploy recorded again is the one the bead already had. Where this host never had the evidence file, the
// label then rests on the recorded head (gates.js provenAt), and no missing row here takes it off.
function syncVerified(store, bead, inp, { root, again = false } = {}) {
  const has = (bead.labels || []).includes(G.STATE.verified);
  // the head vouches for the rows, not for the criteria: where those changed since, the label goes here as it does on
  // the host with the file. A story file that is not here tells nothing about them
  const changed = () => (inp.story && G.scopeDrift(inp.story, bead)) || G.beadCriteriaDrift(inp.checkStory, bead, inp.checkScript, inp.rows, inp.recordOk);
  if (has && again && !require('fs').existsSync(G.evidenceFile(root, bead.id)) && G.provenAt(root, bead) && !changed()) return { ok: true, criteria: [] };
  const d = done(bead, inp);
  if (d.ok && !d.cut && !has) store.update(bead.id, { addLabels: [G.STATE.verified] });
  if (!d.ok && has) store.update(bead.id, { removeLabels: [G.STATE.verified] });
  // marked: the verified mark was set or taken away just now
  return { ...d, marked: (d.ok && !d.cut && !has) || (!d.ok && has) };
}

// which machine a row ran on and what ran, in plain words; a row from before these were recorded says so
function whereText(row) {
  if (row.machine === undefined) return 'where it ran: not recorded';
  const rest = `what ran: ${row.ran}; planned as ${row.planned_as}`;
  const byHand = G.byHandText(row);
  if (byHand) return `${byHand}; ${rest}`;
  return `${row.machine === 'not known' ? 'machine not known' : `ran on this machine (${row.machine})`}; ${rest}`;
}

function doneText(d) {
  if (d.problem) return d.problem;
  if (d.cut) return `cut (${d.cut}${d.whose || ''}): closes without verification`;
  if (d.empty) return 'the story has no acceptance criteria';
  return d.criteria.map((c) => `criterion ${c.n}: ${c.row ? `pass ${c.row}${c.note ? `, ${c.note}` : ''}` : c.waiver ? `waived ${c.waiver}` : c.why}${c.whose || ''}${c.where ? ` [${c.where}]` : ''}`).join('\n') + (d.ok ? '\nall criteria verified: state-verified' : '');
}

// the owner's record a row is about to cite: { bad } or { whose }, with the project it was taken from kept on the item
function citedRecord(who, bead, record, verifyRecord, store) {
  const C = require('./lib/gate-context.js');
  const r = C.ownerRecord(who.root, record, verifyRecord, { about: { items: [bead.id] }, citing: bead });
  if (!r.ok) return { bad: `${r.why}: cite the owner's record` };
  if (r.from) { bead.metadata = { ...bead.metadata, ...C.citedFrom(bead, record, r) }; store.update(bead.id, { metadata: C.citedFrom(bead, record, r) }); }
  return { whose: C.whose(r) };
}

// Finished work tied to a requirement of a plan that its story does not name, or taken back. The row says who made it and
// when; lib/trace.js alone reads it, and judges it here before it is written as it does at each reading after.
function tie(cmd, a, { who, store, bead, inp, by, actor, at, verifyRecord }) {
  const T = require('./lib/trace.js');
  const id = bead.id;
  const reason = T.oneLine(a.reason);
  const requirement = String(a.requirement || '').trim();
  if (!/^[a-z0-9][a-z0-9-]*\/\S+$/.test(requirement)) return badFlag(`--requirement must name a requirement, or one point of it, with its initiative, as vault/FR-1 or vault/F1.2 (${got(a.requirement)})`);
  // a row beside a file that is on another machine, or was changed, would leave its rows without their proof
  if (inp.evidenceProblem) return refuse(`nothing is added to the evidence of ${id}: ${inp.evidenceProblem}. Do it on the machine that holds the file.`);
  // a label with no evidence behind it would get a recorded head from this row, which other machines take for the check
  if ((bead.labels || []).includes(G.STATE.verified) && !(bead.metadata || {}).evidence_head) return refuse(`${id} is labelled verified and has no evidence: settle that first (evidence.js check ${id}).`);
  const add = (row) => recordTie(store, who.root, id, { ...row, by, actor, at }, (bead.metadata || {}).evidence_head);
  const failed = (r) => (r.undone ? refuse(`nothing is changed for ${id}: ${r.undone}. Run the same command again once the tracker answers.`)
    : r.unsure ? refuse(`${r.full.id} is in the evidence file of ${id}, and whether the tracker recorded it is not known (${r.unsure}). Once the tracker answers, run evidence.js check ${id}: where it says that the file does not end at the recorded row, message the Delivery Manager; till then nothing of that file counts.`) : null);
  if (cmd === 'untie') {
    if (!reason) return badFlag("untie needs --reason '<why the tie is wrong>'");
    if (!T.tiesOf(who.root, bead).ties.some((r) => r.requirement === requirement)) return refuse(`${id} is not tied to ${requirement}.`);
    const r = add({ type: 'untie', requirement, reason });
    return failed(r) || { code: 0, out: `${r.full.id}: ${id} is no longer tied to ${requirement}` };
  }
  if (!/^\d{1,3}(?:\s*[,+]\s*\d{1,3})*$/.test(String(a.criterion || '').trim())) return badFlag(`--criterion must name the criteria of ${id} that show the requirement is met, by number, as 1 or 1,3 (${got(a.criterion)})`);
  if (!reason) return badFlag("tie needs --reason '<how those criteria show that the requirement is met>': it stands beside the tie wherever that is shown");
  const criteria = String(a.criterion).split(/[,+]/).map((n) => ({ n: Number(n) }));
  const { tied } = T.trace(who.root, { beads: store.list({ all: true }), team: who.team, verifyRecord, tie: { item: id, row: { requirement, criteria, reason, by, actor } } });
  if (tied.why) return refuse(`${id} is not tied to ${requirement}: ${tied.why}.`);
  const r = add({ type: 'tie', requirement, criteria: tied.row.criteria, words: tied.row.words, reason });
  if (failed(r)) return failed(r);
  const row = r.full;
  return { code: 0, out: [`${row.id}: ${id} is tied to ${requirement} by criteria ${row.criteria.map((c) => c.n).join(', ')}, as said by ${actor}. The scope of its story is as it was. trace.js requirements shows it.`,
    ...tied.said.map((c) => `  criterion ${c.n} says: "${c.text}"`), `Take it back with evidence.js untie where those words do not say what ${requirement} asks.`,
    ...(tied.builder ? [`You built ${id}, so this is shown as the builder's and proves nothing until somebody else ties it.`] : []), ...(tied.unsure ? [`Who built ${id} is not recorded, so this goes no further than live.`] : [])].join('\n') };
}

// via: { by: 'reality-check', capture, observed_version, step_hash, run_steps, overrides } when reality-check.js run-record writes the row
function main(argv, opts) {
  try { return run(argv, opts); } catch (err) { if (err.code === 'EVIDENCE_CHANGED') return refuse(err.message); throw err; }
}
function run(argv, { cwd = process.cwd(), env = process.env, bd, storeFor, now, verifyRecord, who: given, via, live, roster } = {}) {
  const a = parse(argv);
  const [cmd, id, word] = a._;
  const sprint = cmd === 'sprint-line' || cmd === 'told';
  if (!cmd || (!id && !sprint)) return { code: 2, out: USAGE };
  let who = given || whoAmI({ cwd, env, project: a.project });
  if (!who.root) return { code: 2, out: 'evidence.js: no project found; pass --project <root>' };
  // a role session's --project is not what who.root reads: the Chief of Staff names with it a product they serve, whose
  // sprint lines they print and mark
  const real = (p) => { const at = require('path').resolve(cwd, p); try { return require('fs').realpathSync(at); } catch (err) { return at; } };
  if (sprint && a.project && real(a.project) !== real(who.root)) {
    const asked = real(a.project);
    const sv = who.roleId === 'chief-of-staff' ? require('./lib/owner-stop.js').servedBy(asked, who.root) : { why: 'only the Chief of Staff works on another project\'s sprint lines' };
    if (!sv.ok) return refuse(`${asked} is not a product ${who.root} serves: ${sv.why}. Nothing is read or marked.`);
    who = { ...who, root: asked, team: require('./lib/manifest.js').loadManifest(asked).team };
  }
  // writes fail closed: the role comes from the session marker, and no marker means no write
  const reading = cmd === 'list' || cmd === 'check';
  const tying = cmd === 'tie' || cmd === 'untie';
  if (tying && who.roleId && !require('./lib/trace.js').TIERS.includes(who.roleId)) return refuse(`a tie is made, or taken back, by the Product Manager or the Delivery Manager (this session is ${who.roleId}); message the Product Manager.`);
  // a role session acts on its own project: a tie meant for the one it named is not written here in its place
  if (tying && who.roleId && a.project && real(a.project) !== real(who.root)) return refuse(`--project ${a.project} was not used, and nothing is written: a role session ties work in its own project alone (${who.root}), not in a product that project serves. A role of that product makes the tie there.`);
  const wp = reading ? null : tying && who.roleId ? null : writerProblem(who, cmd === 'add' ? EVIDENCE_WRITERS : sprint ? ['delivery-lead', 'chief-of-staff'] : ['delivery-lead']);
  if (wp) return refuse(wp);
  const store = bd || (storeFor || require('./lib/bd.js').makeBd)({ cwd: who.root });
  const at = now || new Date().toISOString();
  const SL = require('./lib/sprint-line.js');
  // the line for the owner, after the step `about` belongs to; a fault in it never undoes what the step recorded
  const sprintLine = (about) => {
    try {
      return SL.message(who.root, store, { about, team: who.team, at, verifyRecord, env, ...(live === undefined ? {} : { address: (r, t) => SL.chief(r, t, { live, roster }) }) });
    } catch (err) { return [`warning: the line for the owner about this sprint was not made (${String(err.message).split('\n')[0]}): ${require('./lib/reviews.js').cmd('evidence.js', 'sprint-line', who.root)}`]; }
  };
  if (cmd === 'told') {
    const items = a._.slice(1);
    const ended = a.ended ? a.ended.split(',').filter(Boolean) : [];
    const merged = a.merged ? a.merged.split(',').filter(Boolean) : [];
    if (!items.length && !ended.length && !merged.length) return { code: 2, out: USAGE };
    const r = SL.told(store, items, ended, at, merged);
    const hint = who.roleId === 'chief-of-staff' && !a.project ? '. For a product you serve, add --project <its root>' : '';
    return r.unknown ? refuse(`nothing is marked: not an item of a sprint: ${r.unknown.join(', ')}${hint}`) : { code: 0, out: `marked as told: ${r.marked.join(', ')}` };
  }
  const found = id ? require('./lib/bd.js').lookupBead(store, id) : {};
  if (id && !found.bead) return refuse(require('./lib/bd.js').lookupProblem(id, found));
  const bead = found.bead;
  if (cmd === 'sprint-line') return { code: 0, out: sprintLine(bead).join('\n') || 'nothing to tell the owner' };
  const inp = { ...gateInputs(who.root, bead, { bd: store, team: who.team }), recordOk: recordChecker(who.root, verifyRecord, bead) };

  if (cmd === 'list') return { code: 0, out: inp.rows.map((r) => JSON.stringify(r)).join('\n') || `no evidence for ${id}` };
  if (cmd === 'check') { const d = done(bead, inp); return { code: d.ok ? 0 : 1, out: doneText(d) }; }
  repairHead(store, who.root, bead);
  const m = bead.metadata || {};

  const by = who.roleId;
  const actor = who.actor || who.instance;
  if (tying) return tie(cmd, a, { who, store, bead, inp, by, actor, at, verifyRecord });
  // the page for the owner follows a deploy mark and a changed verified mark; it never changes how the command ends
  const mapped = () => { const M = require('./lib/owner-map.js'); return M.said(M.update(who.root, { bd, team: who.team, env, now: at, verifyRecord })); };

  if (cmd === 'state') {
    const under = ['merged', 'deployed'].includes(word) ? G.openUnder(bead, store.list({ all: true })) : [];
    if (under.length) return refuse(`${id} is not marked ${word}: it is a group with open items under it (${under.join(', ')}). A merge or deploy is recorded on the item that shipped, not on its group: record it there.`);
    if (word === 'merged') {
      // merged_at: when this merge was recorded, so a deploy before it (a follow-up PR on a story already
      // deployed) is told from the deploy of this merge (lib/handoff.js, merge-gate.js handOver)
      const R = require('./lib/reviews.js');
      const n = (/(\d+)\/?$/.exec(a.pr || '') || [])[1];
      if (!R.PR.test(n || '')) return badFlag(`--pr must name the merged pull request (${got(a.pr)})`);
      if (a.sha !== undefined && !SHA.test(a.sha)) return SHA_FLAG(a.sha);
      const row = [...(R.read(who.root, n).rows || [])].reverse().find((r) => r.type === 'merged') || {};
      const sha = a.sha || row.merge_commit || row.head;
      if (!sha) return refuse(`${id} is not marked merged: no merge of pull request ${n} is recorded, so its commit is not known. Record the merge (merge-gate.js merged ${n}), or name the commit it put on the base (--sha <commit>).`);
      const again = String(m.merged_pr || '') === String(a.pr) && m.merged_at;
      // the pull requests it was merged by before this one: who built them counts too (lib/trace.js buildersOf)
      const last = String(m.merged_pr || '');
      const before = last && (/(\d+)\/?$/.exec(last) || [])[1] !== n ? { merged_before: [...new Set([...(Array.isArray(m.merged_before) ? m.merged_before : []), last])] } : {};
      store.update(id, { addLabels: [G.STATE.merged], metadata: { ...m, ...before, merged_pr: a.pr, merged_sha: sha, merged_at: again ? m.merged_at : at } });
      return { code: 0, out: `${id}: merged (${a.pr}), not verified` };
    }
    if (word === 'deployed' && !SHA.test(a.sha || '')) return SHA_FLAG(a.sha);
    if (word === 'deployed') {
      // without a name, nothing checks a deploy against the owner's pause; "merge" and "none" are names too
      let team = who.team;
      if (!team || !team.deploy_command) { // it may have been named a moment ago: the shared folder is brought up now, and read again
        require('./lib/gate-context.js').freshRoot(who.root, { env, everyMs: -Infinity });
        try { team = require('./lib/manifest.js').loadManifest(who.root).team; } catch (err) { /* as it was read */ }
      }
      if (!team || !team.deploy_command) return refuse(`${id} is not marked deployed: the project has not named its deploy command, so nothing checks a deploy against the owner's pause. Name it once: ${require('./lib/deploy-command.js').how(who.root)}. Publish that change as it says, then record the deploy again.`);
      // criteria the bead states itself are pinned at deploy, so cutting one later cannot verify it. Every
      // deploy, the first and any again, checks them against what was recorded: the pin, the script's step
      // groups and the evidence rows; on drift nothing is marked, and no script is rewritten from the cut list
      // or dispatched. A pinned bead that now names a story file is held the same way (gates.js).
      if (inp.checkStory) {
        const lost = G.beadCriteriaDrift(inp.checkStory, bead, inp.checkScript, inp.rows, inp.recordOk);
        if (lost) return refuse(`${id} is not marked deployed: ${lost.detail} (D1). Restore the criteria it stated, or change them under the owner's record (${inp.checkStory.fromBead ? `reality-check.js plan ${id} --owner-record <dec-...>` : `ready.js ${id} --record --owner-record <dec-...>`}), then record the deploy again.`);
      }
      // a story the Reality Checker verifies is deployed only with its check planned: otherwise the deploy
      // leaves a check nobody can run (R-33)
      const gap = G.checkScriptGap(inp.story, inp.surface, inp.checkScript);
      if (gap.length) return refuse(`${id} is not marked deployed: criteria ${gap.map((c) => c.n).join(', ')} are checked on ${inp.surface.id} by the Reality Checker and ${inp.checkScript ? 'its script has no step group for their current wording' : 'no reality-check script is planned'}. Plan it (reality-check.js plan ${id}), then record the deploy again.`);
      // on a command line the planned steps must also carry a command: verify-run.js runs nothing else, and a
      // script of actions alone dispatched 17 checks at a6aecad that could not run (7k3.1.1.1.6)
      // a bead with no script yet (one that states its own criteria) would be planned at this deploy with
      // actions only, so on a command line it is refused the same way: plan and refine it first
      const unplanned = !inp.checkScript && inp.surface && inp.surface.command_line === true ? G.checkCovered(inp.checkStory, inp.surface) : [];
      if (unplanned.length) return refuse(`${id} is not marked deployed: criteria ${unplanned.map((c) => c.n).join(', ')} are checked on ${inp.surface.id}, a command line, and no reality-check script is planned, so the Reality Checker would have nothing to run. Plan it (reality-check.js plan ${id}), write each step's command (reality-check.js refine ${id} --criterion <n> --step 1 --command '<the command>' --match '<what stdout shows>', or refine ${id} --from <file>), then record the deploy again.`);
      const bare = G.checkScriptCommandless(inp.checkStory, inp.surface, inp.checkScript);
      if (bare.length) return refuse(`${id} is not marked deployed: criteria ${bare.map((c) => c.n).join(', ')} are checked on ${inp.surface.id}, a command line, and their script steps carry no command, so the Reality Checker has nothing to run. Write each one (reality-check.js refine ${id} --criterion <n> --step 1 --command '<the command>' --match '<what stdout shows>', or refine ${id} --from <file>), then record the deploy again.`);
      // the same sha again keeps its deploy time, so its rows still count
      const same = G.shaMatch(m.deployed_sha, a.sha);
      const meta = { ...m, deployed_sha: same ? m.deployed_sha : a.sha, deployed_at: same && m.deployed_at ? m.deployed_at : at };
      if (inp.checkStory && inp.checkStory.fromBead && !meta.criteria_hash) Object.assign(meta, { criteria_hash: G.storyHash(inp.checkStory), criteria_pinned_at: at });
      if (a.version) meta.deployed_version = a.version;
      // bd merges metadata, so the last build's version has to be taken off by name
      const gone = !a.version && !same && m.deployed_version !== undefined ? ['deployed_version'] : [];
      for (const k of gone) delete meta[k];
      store.update(id, { addLabels: [G.STATE.merged, G.STATE.deployed], metadata: meta, unsetMetadata: gone });
      // read back for the verified label and the check: a failed read is reported, never a throw on null
      const back = require('./lib/bd.js').lookupBead(store, id);
      if (!back.bead) return refuse(`${id} is recorded deployed at ${meta.deployed_sha}, but ${require('./lib/bd.js').lookupProblem(id, back)}, so its verified label and its check were not set up: record the deploy again once bd answers (evidence.js state ${id} deployed --sha ${meta.deployed_sha})`);
      const d = syncVerified(store, back.bead, inp, { root: who.root, again: same });
      // the check on the customer's app is the next step: handed to the watchdog (lib/handoff.js), which
      // wakes the Delivery Manager for it at its next pass if this turn ends first
      let handed = '';
      if (!d.ok && !same) {
        try { handed = require('./lib/handoff.js').queue(who.root, { bead: id, step: 'check', to: who.instance, from: who.instance, sha: meta.deployed_sha, at }) ? '; its reality check is handed to the watchdog' : ''; } catch (err) { handed = `; its reality check was not handed to the watchdog (${String(err.message).split('\n')[0]}): dispatch it in this turn`; }
      }
      // the check bead for this sha, with the script stamped with it, so the Reality Checker has both
      const checks = [];
      if (!d.ok && G.checkCovered(inp.checkStory, inp.surface).length) {
        const rc = require('./reality-check.js');
        const again = require('./lib/bd.js').lookupBead(store, id);
        if (!again.bead) checks.push(`warning: ${require('./lib/bd.js').lookupProblem(id, again)}, so its reality-check script was not stamped and its check was not dispatched: record the deploy again once bd answers`);
        else {
          rc.writeScript(who.root, again.bead, inp, { at, by: who.instance });
          checks.push(...rc.dispatch(who, store, again.bead, inp, meta.deployed_sha));
        }
      }
      // a bead checked on a surface with no story to plan from (a bug or a fix): no script can be planned
      // for it, so nothing would ever run its check; say so rather than pass in silence (7k3.1.1)
      if (!d.ok && !inp.checkStory && inp.surface) checks.push(`warning: ${id} names surface ${inp.surface.id} but has no readable story file and states no criteria of its own (a "Done when:" paragraph in its description), so no reality-check script can be planned for it and its check on the customer's app cannot run. Give it a story file (story_file), or check it by hand with evidence.js add`);
      return { code: 0, out: [`${id}: deployed at ${meta.deployed_sha}, ${d.ok ? 'verified' : 'not verified'}${handed}`, ...checks, ...sprintLine(back.bead), ...mapped()].join('\n') };
    }
    return badFlag(`state must be merged or deployed (${got(word)})`);
  }

  if (cmd === 'cut') {
    if (!a.record || !a.reason) return { code: 2, out: 'evidence.js: a cut needs --record <dec-...> and --reason <why>' };
    const cited = citedRecord(who, bead, a.record, verifyRecord, store);
    if (cited.bad) return refuse(cited.bad);
    const row = record(store, who.root, id, { type: 'cut', record: a.record, reason: a.reason, by, actor, at }, m.evidence_head);
    store.update(id, { addLabels: [G.STATE.cut], removeLabels: [G.STATE.verified] });
    const said = [...sprintLine(require('./lib/bd.js').lookupBead(store, id).bead || bead), ...((bead.labels || []).includes(G.STATE.verified) ? mapped() : [])];
    return { code: 0, out: [`${row.id}: ${id} cut under ${a.record}${cited.whose}; it may close without verification${headNote(row)}`, ...said].join('\n') };
  }

  const criteria = inp.checkStory ? inp.checkStory.criteria : [];
  const listed = `criteria: ${criteria.map((x) => x.n).join(', ') || 'none'}`;
  if (a.criterion === undefined) return badFlag(`--criterion must name one of ${id}'s criteria (${listed}); none was given`);
  const c = criteria.find((x) => x.n === Number(a.criterion));
  if (!c) return badFlag(`--criterion must name one of ${id}'s criteria: ${id} has no criterion ${a.criterion} (${listed})`);

  if (cmd === 'waive') {
    const late = ['deployed', 'verified'].includes(G.stateOf(bead)) || bead.status === 'closed';
    const given = G.waiversOf(inp.rows, c, m, inp.recordOk);
    if (late && (bead.status === 'closed' || !a.record || !given.renews(a.record))) return refuse(`criterion ${c.n} of ${id} is past its gate (D3); a waiver comes before the deploy${given.early.length ? ', and after it only under the record that replaced the one it was given on, where that names the item' : ''}. To stop the story: evidence.js cut ${id} --record <dec-...> --reason '<why>'`);
    if (!a.record || !a.risk) return { code: 2, out: 'evidence.js: a waiver needs --record <dec-...> and --risk <the risk accepted>' };
    const cited = citedRecord(who, bead, a.record, verifyRecord, store);
    if (cited.bad) return refuse(cited.bad);
    const row = record(store, who.root, id, { type: 'waiver', criterion: c.n, criterion_hash: G.criterionHash(c), record: a.record, risk: a.risk, by, actor, at }, m.evidence_head);
    const d = late ? syncVerified(store, bead, { ...inp, rows: [...inp.rows, row] }) : {};
    return { code: 0, out: [`${row.id}: criterion ${c.n} waived under ${a.record}${cited.whose}${headNote(row)}`, ...(d.marked ? mapped() : [])].join('\n') };
  }

  if (cmd !== 'add') return { code: 2, out: USAGE };
  if (!['pass', 'fail'].includes(a.result)) return badFlag(`--result must be pass or fail (${got(a.result)})`);
  if (!a.surface) return badFlag(`--surface must name the customer surface the run was on (${got(a.surface)})`);
  if (!SHA.test(a.sha || '')) return SHA_FLAG(a.sha);
  if (by === 'reality-checker' && !via) return refuse('a Reality Checker records through the script, which checks the version on screen and the capture: reality-check.js run-record <bead> --criterion <n> --result pass|fail --artifact <path> --observed-version <v>');
  const authors = G.authorsOf(bead, inp.instances);
  if (authors.actors.includes(actor) || authors.roles.includes(by)) return refuse(`${actor} (${by}) is among the authors of ${id}, so its rows do not count: the builder is not its own inspector.`);
  if (!m.deployed_sha) return refuse(`${id} has no deployed sha: record the deploy first (evidence.js state ${id} deployed --sha <sha>), then the run.`);
  const declared = inp.surfaces.find((s) => s.id === a.surface) || null;
  const observed = { ...tupleOf(declared) };
  for (const k of TUPLE) if (a[k] !== undefined) observed[k] = a[k];
  let why = null;
  let gate = 'D2';
  if (!inp.noSurface) {
    if (!inp.surface) return refuse(`${id} names surface ${inp.surfaceId}, which is not in surface.json (D2): fix the story's surface: line, then record the run.`);
    if (!declared) why = `${a.surface} is not in surface.json`;
    else if (a.surface !== inp.surface.id || !sameTuple(observed, tupleOf(inp.surface))) why = `observed on ${observed.app}, ${observed.mode} (${observed.host}), not ${describe(inp.surface)}`;
  }
  if (!why && !G.shaMatch(a.sha, m.deployed_sha)) { why = `on ${a.sha}, not the deployed ${m.deployed_sha}`; gate = 'D3'; }
  // R-33: a criterion verified on the surface counts from the Reality Checker's run, or on the owner's record
  if (a.record) { const { bad } = citedRecord(who, bead, a.record, verifyRecord, store); if (bad) return refuse(bad); }
  if (!why && !via && !a.record && G.byRealityCheck(c, inp.surface)) { why = `criterion ${c.n} is verified by a reality check (R-33): reality-check.js plan ${id}, then the Reality Checker runs it; or cite the owner's record (--record dec-...)`; gate = 'R-33'; }
  const row = record(store, who.root, id, { type: 'row', criterion: c.n, criterion_hash: G.criterionHash(c), result: a.result, surface: a.surface, tuple: observed, sha: a.sha, run: a.run || null, by, actor, at, arm: why ? 'side' : 'main', machine: 'not known', ran: 'not known', planned_as: 'not known', ...((via && via.where) || {}), ...(via && via.where && via.where.machine !== undefined ? {} : G.recordedOn(who)), ...(why ? { why } : {}), ...(a.record ? { record: a.record } : {}), ...(via ? { via: via.by, capture: via.capture, observed_version: via.observed_version, ...(via.step_hash ? { step_hash: via.step_hash } : {}), ...(via.run_steps ? { run_steps: via.run_steps } : {}), ...(via.overrides && via.overrides.length ? { dry_run_overrides: via.overrides } : {}) } : {}) }, m.evidence_head);
  if (why) return { ...refuse(`not verification of ${id} (${gate}): ${why}. Kept as side arm ${row.id}.${headNote(row)}`), row };
  // the row is on disk by now: a bd that fails here is a warning, never an error in place of what was recorded
  let said, d = {};
  try { d = syncVerified(store, bead, { ...inp, rows: [...inp.rows, row] }); said = doneText(d); } catch (err) {
    said = `warning: ${row.id} is written, but the verified label of ${id} was not updated (${require('./lib/bd.js').readError(err)}): once bd answers, the Delivery Manager records the deploy again (evidence.js state ${id} deployed --sha ${m.deployed_sha})`;
  }
  const note = inp.noSurface ? '\nwarning: the story declares no customer surface, so the surface was not checked (R-09)' : '';
  return { code: 0, row, out: [`${row.id}: criterion ${c.n} ${a.result} at ${a.sha}${note}${headNote(row)}\n${said}`, ...(d.marked ? mapped() : [])].join('\n') };
}

module.exports = { main, done, whereText };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `evidence.js: ${err.message}\n${USAGE}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
