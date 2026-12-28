// scripts/lib/gate-context.js — the reads the gates need, shared by role-gate.js, ready.js and evidence.js:
// who is running (role, instance, actor) and, for a bead, its story, surface, evidence and manifest.
const fs = require('fs');
const path = require('path');
const { findProjectRoot, loadManifest, expandInstances } = require('./manifest.js');
const { loadSurface } = require('./surface.js');
const G = require('./gates.js');

// The gates read the project repo's root checkout, but role sessions commit in their own clones and push
// to its origin, and nothing else brings that work into the root: measured 2026-10-25, ready.js read a
// master four commits behind origin and reported "no readable story file" for a story already pushed.
// So before a gate reads, the root fast-forwards to origin's copy of its branch (lib/follow-main.js), at most once a
// minute, and every refusal is left as it is.
// The plugin's own scripts keep tracked records in the root (the warnings ledger, waves, bd's interactions log), so a
// root is rarely clean, and refusing on any change left the gates stale: only an overlapping change refuses.
// 'updated' | 'current' | 'no-remote' | 'dirty' | 'diverged' | 'recent' | 'skipped'
function freshRoot(root, { env = process.env, everyMs = 60e3, now = Date.now() } = {}) {
  try {
    if (!root || env.DELIVERY_NO_FRESH_ROOT === '1' || !fs.existsSync(path.join(root, '.git'))) return 'skipped';
    const g = require('child_process').spawnSync('git', ['-C', root, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', timeout: 8000, env });
    const stamp = path.join((g.stdout || '').trim() || path.join(root, '.git'), 'delivery-fresh-root');
    try { if (now - fs.statSync(stamp).mtimeMs < everyMs) return 'recent'; } catch (err) { /* never freshened */ }
    try { fs.writeFileSync(stamp, `${new Date(now).toISOString()}\n`); } catch (err) { /* best effort */ }
    const { state, why } = require('./follow-main.js').followMain(root, { env, anyBranch: true, netMs: 8000 });
    // files left half updated are said at once, not at the host's next look
    const W = require('./warnings.js');
    if (state === 'interrupted') W.record(root, { instance: W.JOB, kind: 'project-behind', rule: 'every project folder follows its main branch by itself', detail: `the project folder does not follow its remote: ${why}`, raisedBy: 'freshRoot' });
    return { updated: 'updated', current: 'current', ahead: 'current', 'no-remote': 'no-remote', overlap: 'dirty', diverged: 'diverged' }[state] || 'skipped';
  } catch (err) { return 'skipped'; }
}

// { root, roleId, instance, actor, team, roleDir } for this session; role fields are null outside a role session.
// Which role session runs the command is read from the processes above it (lib/session-identity.js), never from
// the command's own environment or working directory, which the caller sets: `cd <another role's folder> &&
// DELIVERY_ROLE=<its instance> node <script>` is still the caller's own session. A role session above: its role and
// its project, whatever the command, its directory or --project say. No role session above (a shell, the host job,
// a Claude Code session in no role folder): outside any role session, as before, whatever role the command's
// variables or directory name (they never grant one). Refused, with the reason (an Error whose code is
// IDENTITY_REFUSED): a session is above and its role cannot be established, or the processes cannot be read while
// the command names a role. procs (tests): the processes above; identity: one already read.
const IDENTITY_REFUSED = 'DELIVERY_IDENTITY_REFUSED';
function identityError(why) {
  const err = new Error(`which role session runs this command cannot be established, so nothing that needs a role is done: ${why}. Run it as a command of the role session itself, outside any sandbox, or from a shell outside every role folder with no DELIVERY_ROLE variable set.`);
  err.code = IDENTITY_REFUSED;
  return err;
}
function whoAmI({ cwd = process.cwd(), env = process.env, project, procs, identity } = {}) {
  const SI = require('./session-identity.js');
  const id = identity || SI.identify(procs ? { procs } : {});
  const j = SI.judge(id, cwd, env);
  // dropped: refused for that alone, a check step with its role dropped, and not for what is above it
  if (j.refused) throw Object.assign(identityError(j.refused), j.dropped ? { dropped: true } : {});
  if (j.role) {
    freshRoot(id.projectRoot, { env });
    return { root: id.projectRoot, team: id.team, roleId: id.roleId, instance: id.instance, actor: SI.sessionActor(id), roleDir: id.roleDir };
  }
  return outsideWho({ cwd, env, project });
}
// whoAmI outside any role session: the project named, else the one the directory is in. For a caller that makes
// its own refusal from the identity (watchdog.js) where whoAmI refuses.
function outsideWho({ cwd = process.cwd(), env = process.env, project } = {}) {
  const root = project ? path.resolve(project) : findProjectRoot(cwd);
  if (root) freshRoot(root, { env });
  let team = null;
  if (root) { try { team = loadManifest(root).team; } catch (err) { team = null; } }
  return { root, team, roleId: null, instance: null, actor: env.BEADS_ACTOR || null, roleDir: null };
}

function readStory(root, bead) {
  const file = bead && bead.metadata && bead.metadata.story_file;
  if (!root || !file || path.basename(String(file)) !== String(file)) return null;
  try { return G.parseStory(fs.readFileSync(path.join(root, '.delivery', 'stories', file), 'utf8')); } catch (err) { return null; }
}

// Everything a gate reads about one bead. Missing pieces stay null; nothing throws on a bad read.
function gateInputs(root, bead, { bd, team } = {}) {
  const story = readStory(root, bead);
  let parent = null;
  if (bead.parent && bd) { try { parent = bd.show(bead.parent); } catch (err) { parent = null; } }
  // a bead with no story file (a bug, a fix) and no roadmap_ref names its initiative in metadata, or
  // takes its parent's initiative and surface, else it has no declared surface and its check could never
  // be planned
  const bm = bead.metadata || {};
  const fileless = !bm.story_file;
  const namedOf = (b) => { const v = String((b && b.metadata && b.metadata.initiative) || ''); return /^[a-z0-9][a-z0-9-]*$/.test(v) ? v : null; };
  const named = namedOf(bead);
  const inherited = fileless && !G.initiativeOf(bead) && !named ? G.initiativeOf(parent) || namedOf(parent) : null;
  const initiative = G.initiativeOf(bead) || (fileless ? named || inherited : null);
  const s = initiative ? loadSurface(root, initiative) : { surfaces: [], missing: true, problems: [], warnings: [] };
  const { id: surfaceId, surface } = G.storySurface(story || { meta: inherited && !bm.surface ? { surface: (parent.metadata || {}).surface } : {} }, bead, s.surfaces);
  let instances = [];
  try { instances = team ? expandInstances(team) : []; } catch (err) { instances = []; }
  const ev = G.readEvidenceChecked(root, bead.id);
  // no surface declared for this story (no surface.json, no initiative, several and none named):
  // evidence counts without the surface check, with a warning (R-09 is warn-level)
  const noSurface = !s.surfaces.length || !surfaceId;
  // the planned reality-check script (reality-check.js scriptRel), null when there is none
  let checkScript = null;
  try { checkScript = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'reality-checks', `${bead.id}.json`), 'utf8')); } catch (err) { checkScript = null; }
  // what a reality check and its evidence rows are planned against: the story, or for a bead that names
  // no story file, the criteria it states itself (G.storyFromBead); the ready gate keeps `story`
  const checkStory = story || (fileless ? G.storyFromBead(bead) : null);
  return { checkScript, story, checkStory, initiative, surfaces: s.surfaces, surfaceMissing: s.missing || s.problems.length > 0, surfaceId, surface, noSurface,
    rows: ev.rows, evidenceProblem: G.headProblem(ev, bead), instances, parent, parentStory: parent ? readStory(root, parent) : null };
}

// Gate records are written only from a role session, and the role comes from its marker (an
// environment variable alone is not enough). Fails closed: no valid marker, no write.
const EVIDENCE_WRITERS = ['delivery-lead', 'reality-checker'];
function writerProblem(who, allowed = ['delivery-lead']) {
  if (!who.roleId) return 'this writes a gate record and needs the Delivery Manager\'s role session; none is active here.';
  if (!allowed.includes(who.roleId)) return `this is the Delivery Manager's to do (this session is ${who.roleId}); message the Delivery Manager.`;
  return null;
}

// Why a verified record no longer counts, or null: the owner took it, or one it rests on, back or replaced it since
// (operator-records.js verifyRecord's notes). The one check for every store and reader. done: when the work that cites
// it was closed; what the owner said after that does not reopen it.
function takenBack(id, v, { done = null } = {}) {
  for (const note of (v && v.ok && v.notes) || []) {
    const [, on, how, by, at] = /^(?:(\S+) was )?(revoked|superseded)(?: by (\S+))?(?: at (\S+))?/.exec(note) || [];
    if (!how || (done && at && Date.parse(at) > Date.parse(done))) continue;
    const it = on && on !== id ? `${id} rests on ${on}, which` : id;
    const later = by || 'a later record';
    return how === 'revoked' ? `${it} was taken back by the owner (${later})` : `${it} was replaced by a later decision of the owner's (${later}): cite that one if it says this too`;
  }
  return null;
}
// The record that replaced this one, or null: only where that is all that happened to it, and to what it rests on.
const replacedBy = (id, v) => {
  const said = ((v && v.ok && v.notes) || []).map((n) => /^(?:(\S+) was )?(revoked|superseded)(?: by (\S+))?/.exec(n)).filter(Boolean);
  return said.length && said.every(([, on, how]) => on === id && how === 'superseded') ? said[0][3] || null : null;
};
const doneAt = (bead) => (bead && bead.status === 'closed' && bead.closed_at) || null;

// Why an answer is not the owner's yes, or null. Typed in the chat: the words the record quotes. Tapped: read whole, with what the owner added to it. Where the logged question
// says which options approve, one of those was chosen in the box with that question's words; else a plain no is no yes.
function answerProblem(id, input, citer) {
  if (!input.asked || typeof input.asked !== 'object') {
    const qs = (citer && citer.answers_questions) || [];
    const words = (citer && citer.quote) || input.text;
    const said = require('./operator-records.js').typedWords(words, { answered: qs.length > 0, approves: qs.flatMap((x) => x.approves || []) });
    return said && said.no ? `the owner's words in ${id} ("${words}") are ${said.no}, which authorises nothing` : null;
  }
  const C = require('./confirmation.js');
  const why = C.unread(input.asked);
  if (why) return `${id} rests on ${input.id}, which does not count by itself: ${why}. ${C.ASK_AGAIN}`;
  const R = require('./operator-records.js');
  const q = ((citer && citer.answers_questions) || []).find((x) => Array.isArray(x.approves));
  const said = `the owner's answer in ${id} ("${R.flatOption(input.text)}")`;
  if (!q) return R.plainNo(input.text) ? `${said} is a no` : null;
  if (q.shown) return `${id} answers ${q.id}, and the box the owner tapped had other words`;
  return R.saysYes(q.approves, input) ? null : `${said} is not one of the options of ${q.id} that approve (${q.approves.join(', ')})`;
}

// Why the words typed for a record (ownerRecord's result) cannot raise a limit or open something, or null: "do not ..." may
// leave something out or lower it, and never adds.
function cannotAdd(id, r) {
  const words = r.quote || ((r.inputs || [])[0] || {}).text;
  const typed = !(r.inputs || []).some((h) => h.asked) && require('./operator-records.js').typedWords(words);
  return typed && typed.order ? `the owner's words in ${id} ("${words}") say what not to do, so they add nothing: ask the owner for this in its own question and cite that answer` : null;
}

// What a verified record rests on: every captured input is the owner's own words (source human). A peer agent's
// message is captured as an input too and verifies as one, but it is never the owner.
function ownersWords(id, v, { stop = false, done = null } = {}) {
  const unproven = Boolean(stop && v && !v.ok && v.code === 'not_by_person' && v.stop_quote);
  if (!v || !(v.ok || unproven)) return { ok: false, why: `${id} does not verify (${v ? v.error || v.code : 'no result'})` };
  const chain = Array.isArray(v.chain) ? v.chain : [];
  const inputs = chain.filter((h) => h && h.kind === 'input');
  const notOwner = inputs.find((h) => h.source !== 'human');
  if (!inputs.length) return { ok: false, why: `${id} rests on no captured input from the owner` };
  if (notOwner) return { ok: false, why: `${id} rests on a ${notOwner.source || 'unknown'} message, not the owner's words` };
  const head = chain[0] || {};
  // an order to stop holds until the owner says to go on (lib/goal.js), whatever became of its record
  const back = stop ? null : takenBack(id, v, { done });
  if (back) return { ok: false, takenBack: true, replacedBy: replacedBy(id, v), head, why: back };
  const order = !stop && chain.find((h) => h && require('./operator-records.js').stopOrder(h));
  if (order) return { ok: false, head, why: `${id} ${order === head ? 'is' : `rests on ${order.id},`} an order to stop, which authorises nothing else: record the owner's words about this item in their own record` };
  const other = !stop && chain.find((h) => h && h.scope && (h.scope.labels || []).includes(require('./operator-records.js').OTHER_WORDS));
  if (other) return { ok: false, head, why: `${id} rests on ${other === head ? 'an answer' : `${other.id}, an answer`} to a question box with other words than the logged question: put that question to the owner in its logged words` };
  const no = stop ? null : inputs.map((h) => answerProblem(id, h, chain.find((c) => c && c.id === h.cited_by))).find(Boolean);
  if (no) return { ok: false, head, why: no };
  const labels = (head.scope && head.scope.labels) || [];
  // only the owner's own words: the verified quote and the captured input, never the statement or the
  // scope the recording agent wrote (PR 54 re-review I-a)
  // quote alone is the span the store checked against the input for a negation around it; text adds the
  // whole captured inputs, which may say anything else (PR 184 re-review: "never let builders run X")
  return { ok: true, head, inputs, quote: String((unproven ? v.stop_quote : head.quote) || ''), text: [head.quote, ...inputs.map((h) => h.text)].filter(Boolean).join(' '), goal: labels.some((l) => /^goal:/.test(String(l))) };
}

// ---- the record of a Chief of Staff who serves this project from another one ----
// The project is the one the committed team.json names in served_by (lib/owner-stop.js committedTeam), nothing else.
// Record ids are unique within one store only, so a record read there also has to say what it is about, by the item's
// full id or this project's name in its scope (aboutProblem). -> null when no other project serves this one, else
// { home, missing } | { home, why } | { home, raw, team, own, damaged }; only a record of its Chief of Staff's is read.
function servingEntry(root, id) {
  const M = require('./manifest.js');
  const R = require('./operator-records.js');
  const p = R.parseRecordId(id);
  let own; let home = null;
  try { own = p && require('./owner-stop.js').committedTeam(root); home = own && M.servingProject(own); } catch (err) { return null; }
  if (!home || path.resolve(home) === path.resolve(root)) return null;
  const unread = (err) => ({ home, unread: true, why: `the operator records of ${home}, whose Chief of Staff serves this project, could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 160)})` });
  try {
    if (!fs.existsSync(home)) return unread('it is not there');
    const team = loadManifest(home).team;
    const there = fs.readdirSync(path.join(require('./operator-log.js').opDir(home), 'records')).includes(`${p.instance}.ndjson`);
    if (!there) return { home, missing: true };
    // the whole chain is read only where it decides: the id is not in it, or its record is about to be taken
    const damaged = () => { const v = R.verifyRecordsFile(home, p.instance, { setHead: false }); return v.ok ? null : unread(v.error || v.code); };
    const raw = R.getRecord(home, id);
    if (!raw) return damaged() || { home, missing: true };
    const writer = expandInstances(team).find((i) => i.instance === p.instance);
    if (!writer || M.canonicalRoleId(writer.role.id) !== 'chief-of-staff') return { home, why: `${id} is not a record of the Chief of Staff of ${home}, and only theirs count here` };
    return { home, raw, team, own, damaged: () => { try { return damaged(); } catch (err) { return unread(err); } } };
  } catch (err) { return unread(err); }
}
// about: { items: [bead ids] }, all of which the record has to name; { project: true }, a setting of the whole project;
// { not: why }, a use only this project's own records serve. -> null, or what the record would have to name
function aboutProblem({ home, raw, team, own }, id, about) {
  const from = `${id}, recorded by the Chief of Staff of ${home},`;
  if (about.not) return `${from} does not count here: ${about.not}`;
  const scope = raw.scope || {};
  if (about.project) {
    if (!own.project || own.project === team.project) return `${from} does not count here: both projects are named ${own.project}, so it cannot say which one it is about`;
    const label = `project:${own.project}`;
    return (scope.labels || []).includes(label) ? null : `${from} is not about this project: its scope has to name ${label} (record the owner's words again with --scope label:${label} beside the labels it has)`;
  }
  const items = (about.items || []).filter(Boolean).map(String);
  if (!items.length) return `${from} counts only for an item it names, and no item is known here`;
  if (!own.prefix || own.prefix === team.prefix) return `${from} does not count here: both projects give their items the prefix ${own.prefix}, so it cannot say whose item it is about`;
  const foreign = items.find((i) => !i.startsWith(`${own.prefix}-`));
  if (foreign) return `${from} does not count here: ${foreign} does not carry this project's prefix (${own.prefix}-)`;
  const lacks = unnamed(scope, items);
  return lacks.length ? `${from} is not about ${lacks.join(', ')}: its scope has to name it (record the owner's words again with --scope ${beadScope(lacks)})` : null;
}
const unnamed = (scope, items) => items.filter((i) => !((scope && scope.beads) || []).includes(i));
const beadScope = (items) => items.map((i) => `bead:${i}`).join(',');
// A record of this project's own that is cited now, while the serving project's store has the id too (or cannot be read,
// so that nobody can tell): only one that names the items is taken, for the number alone may be an old yes to something
// else. e: servingRecord's answer. -> null, or why not
function citedProblem(id, head, items, e) {
  const lacks = e && !e.missing ? unnamed(head.scope, items) : [];
  if (!lacks.length) return null;
  return `${id} of this project is not about ${lacks.join(', ')}, and ${e.unread ? `whether ${e.home} has a record with that number too is not known: ${e.why}` : `${e.home}, whose Chief of Staff serves this project, has a record with that number too, so the number does not say which was meant`}. Ask that Chief of Staff to record the owner's words about it with --scope ${beadScope(lacks)}, and cite the id that gives`;
}
// The record of that Chief of Staff, verified in the store it is in and standing. -> null when no other project serves
// this one, else ownersWords' answer with home, or { ok: false, home, why, missing? }. Without about (look-back.js, which
// asks only whether a decision was made) what it is about is not asked.
function servingRecord(root, id, verifyRecord, about = null, done = null) {
  const e = servingEntry(root, id);
  if (!e || !e.raw) return e && { ok: false, home: e.home, missing: e.missing, unread: e.unread, why: e.why || `${id} is not in the operator records of ${e.home} either, whose Chief of Staff serves this project` };
  const not = (why) => ({ ok: false, home: e.home, why });
  const off = about && aboutProblem(e, id, about);
  const bad = off ? null : e.damaged();
  if (off || bad) return { ...not(off || bad.why), unread: Boolean(bad) };
  let v;
  try { v = (verifyRecord || require('./operator-records.js').verifyRecord)(e.home, id); } catch (err) { v = null; }
  const w = ownersWords(id, v, { done });
  return w.ok ? { ...w, home: e.home, from: e.team.prefix } : { ...not(`${w.why}, in the operator records of ${e.home}`), from: e.team.prefix, replacedBy: w.replacedBy };
}
// whether this project's own store is whole and holds no such record ({ absent }), or cannot be read whole ({ damaged: why }):
// a record here that does not hold, or records here that cannot be read, are never answered from another store
function notHere(root, id) {
  const R = require('./operator-records.js');
  const p = R.parseRecordId(id);
  try {
    if (!p || R.getRecord(root, id)) return {};
    const file = `records/${p.instance}`;
    const v = R.verifyRecordsFile(root, p.instance, { setHead: false });
    if (v.code === 'not_found' && require('./operator-log.js').readHeads(root)[file]) return { damaged: `${file}: the file is missing, and records were in it` };
    return v.ok || v.code === 'not_found' ? { absent: true } : { damaged: v.error || v.code };
  } catch (err) { return { damaged: String(err.message).split('\n')[0].slice(0, 160) }; }
}

// The owner's record: { ok, why, head, inputs, quote, text, goal } (ownersWords) where head is the record (or the
// input) itself, and home the project it was read from when that is not this one.
// stop: read for an order to stop only, which holds on words no person is shown to have typed (stop_quote).
// about: what the record is used for (aboutProblem). Given, a record that is not in this project's store is looked for
// in that of the Chief of Staff who serves it; without it only this project's own store is read.
// citing: the item whose record is cited now, by the command that asks. Where both stores have the number, the one record
// that names the item is taken (this project's own, or else the serving one), and the answer's from says which project's
// it is: the command keeps that on the item (citedFrom).
// from: that mark, read back: the record of that project and no other. A stored citation without one is read as it was
// before there were marks, so a record made later in the other store never changes what it rests on.
// done: takenBack.
function ownerRecord(root, id, verifyRecord, { stop = false, about = null, citing = null, from = null, done = null } = {}) {
  let v;
  try { v = (verifyRecord || require('./operator-records.js').verifyRecord)(root, id); } catch (err) { v = null; }
  const own = ownersWords(id, v, { stop, done });
  if (!about || from === HERE) return own;
  if (from) {
    const r = servingRecord(root, id, verifyRecord, about, done);
    return r && r.ok && r.from === from ? r : { ok: false, replacedBy: r && r.from === from ? r.replacedBy : null, why: `${id} was taken from the records of the project ${from}, and ${!r ? 'no other project serves this one now' : r.ok ? `${r.home} serves this one now` : r.why}` };
  }
  if (own.ok || own.takenBack) {
    if (about.not) return own;
    const other = servingRecord(root, id, verifyRecord, about, done);
    if (other && other.ok && citing && about.items && unnamed(own.head.scope, about.items).length) {
      // an earlier citation on this item means this project's record, and one number has one meaning on an item
      return citedFrom(citing).record_from[id] !== other.from && JSON.stringify([citing.metadata, G.readEvidence(root, citing.id)]).includes(id)
        ? { ok: false, home: other.home, why: `${citing.id} already cites ${id} as this project's own record, and the one that names it is in ${other.home}: record the owner's words again there, and cite the id that gives` } : other;
    }
    if (own.takenBack) return own;
    if (other && other.ok) return { ok: false, home: other.home, why: `${id} is a record of this project and another one in ${other.home}, and either could be meant: record the owner's words again, for an id that only one of them has (the same input may be recorded more than once; where the next id is in both too, once more)` };
    const why = citing && citedProblem(id, own.head, about.items || [], other);
    return why ? { ok: false, home: other.home, why } : citing && other ? { ...own, from: HERE, ...(other.missing || other.unread ? {} : { alsoIn: other.home }) } : own;
  }
  const here = v && v.ok ? {} : notHere(root, id);
  if (!here.absent && !here.damaged) return own;
  const other = servingRecord(root, id, verifyRecord, about, done);
  if (other && here.damaged) return { ok: false, why: `${own.why}: this project's own operator records could not be read whole (${here.damaged}), so those of ${other.home} are not asked` };
  return !other ? own : other.missing ? { ...other, why: `${own.why}; ${other.why}` } : other;
}

// The item's metadata record_from: { <record id>: the prefix of the project it was taken from, or HERE for this one's own }.
// With an id and ownerRecord's answer, that citation is added.
const HERE = '.';
const citedFrom = (bead, id, v) => ({ record_from: { ...(bead.metadata || {}).record_from, ...(v && v.ok && v.from ? { [id]: v.from } : {}) } });
// Which project's record was taken, for beside its id: a reader who looks the number up has to find the right one
const whose = (v) => (!v || !v.ok ? '' : v.home ? ` (in the operator records of ${v.home}, whose Chief of Staff serves this project)` : v.alsoIn ? ` (this project's own record; ${v.alsoIn} has another with that number)` : '');

// A record cited in a row of a story's tables, for the items that story belongs to. It is cited now, not stored, when an
// item carries no mark for it and ready never saw it there (metadata ready_cited); an item made ready before that list
// was kept has its rows read as stored.
function tableRecord(root, id, verifyRecord, beads) {
  const from = beads.map((b) => citedFrom(b).record_from[id]).find(Boolean) || null;
  const newTo = (b) => { const m = b.metadata || {}; return m.ready_cited ? !m.ready_cited.includes(id) : !m.ready_hash; };
  return ownerRecord(root, id, verifyRecord, { about: { items: beads.map((b) => b.id) }, from, citing: from ? null : beads.find(newTo) || null });
}

// recordOk(id) for the gates: a cut, waiver or reason must cite the owner's record, still verifying. bead: the item
// the gate asks about, with its marks. recordOk.whose(id): whose(). recordOk.why(id): why it does not count.
// recordOk.replacement(id): the record that replaced it since, in the project it was read from, the last where that was
// replaced too; null unless it counts and names the item.
function recordChecker(root, verifyRecord, bead) {
  const seen = new Map();
  const read = (id) => {
    const from = citedFrom(bead || {}).record_from[id];
    const key = `${id} ${from}`;
    if (!seen.has(key)) seen.set(key, ownerRecord(root, id, verifyRecord, { about: { items: [bead && bead.id] }, from, done: doneAt(bead) }));
    return seen.get(key);
  };
  const replacement = (id) => {
    let r = read(id);
    const from = citedFrom(bead || {}).record_from[id] || (r.home ? r.from : HERE);
    let last = null;
    while (!r.ok && r.replacedBy && r.replacedBy !== last) { last = r.replacedBy; r = ownerRecord(root, last, verifyRecord, { about: { items: [bead && bead.id] }, from, done: doneAt(bead) }); }
    return last && r.ok && !unnamed(r.head.scope, [bead && bead.id]).length ? last : null;
  };
  return Object.assign((id) => Boolean(id) && read(id).ok, { whose: (id) => (id ? whose(read(id)) : ''), why: (id) => read(id).why, replacement });
}

const maxUnverified = (team) => { const v = team && team.budget ? team.budget.max_unverified : undefined; return Number.isInteger(v) && v >= 0 ? v : G.DEFAULT_MAX_UNVERIFIED; };

// The role marker in or above cwd, found by walking up from cwd only (never the environment's role directory,
// which a session sets), valid or not: { marker } | { unreadable } | null when there is none. A marker is valid
// only while DELIVERY_ROLE names its instance (hooks/scripts/role-context.js), so a command can unmake that;
// a caller that decides who may act reads the marker this way, and the environment only where there is none.
function markerAt(cwd) {
  for (let d = path.resolve(cwd); ;) {
    const f = path.join(d, '.delivery-role.json');
    if (fs.existsSync(f)) {
      try { const m = JSON.parse(fs.readFileSync(f, 'utf8')); return m && typeof m === 'object' ? { marker: m, file: f } : { unreadable: f }; } catch (err) { return { unreadable: f }; }
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

// The marker of the role session that runs now. With DELIVERY_ROLE or DELIVERY_ROLE_DIR set (a role session)
// the role is the marker in DELIVERY_ROLE_DIR (else the one found from cwd); a marker found from cwd that is
// another directory than DELIVERY_ROLE_DIR, or another instance than DELIVERY_ROLE, is not this session's:
// { disagrees: text } and nothing it names may be acted on. With neither set, the marker found from cwd.
// -> { marker, file } | { unreadable } | { disagrees, marker } | null
function sessionMarker(cwd, env = process.env) {
  const near = markerAt(cwd);
  const role = env.DELIVERY_ROLE || null;
  const envDir = env.DELIVERY_ROLE_DIR && path.isAbsolute(env.DELIVERY_ROLE_DIR) ? env.DELIVERY_ROLE_DIR : null;
  if (!role && !envDir) return near;
  if (near && near.unreadable) return near;
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  let own = near;
  if (envDir) {
    const file = path.join(envDir, '.delivery-role.json');
    try { own = { marker: JSON.parse(fs.readFileSync(file, 'utf8')), file }; } catch (err) { return { unreadable: file }; }
    if (!own.marker || typeof own.marker !== 'object') return { unreadable: file };
    if (near && real(path.dirname(near.file)) !== real(envDir)) return { disagrees: `the working directory is the role directory ${path.dirname(near.file)}, not this session's own (${envDir})`, marker: near.marker };
  }
  if (!own) return null;
  if (role && own.marker.instance !== role) return { disagrees: `the role marker names ${own.marker.instance}, this session is ${role}`, marker: own.marker };
  return own;
}

module.exports = { unnamed, sessionMarker, markerAt, freshRoot, whoAmI, outsideWho, identityError, IDENTITY_REFUSED, readStory, gateInputs, maxUnverified, writerProblem, recordChecker, cannotAdd, ownerRecord, tableRecord, servingRecord, takenBack, doneAt, citedFrom, whose, EVIDENCE_WRITERS };
