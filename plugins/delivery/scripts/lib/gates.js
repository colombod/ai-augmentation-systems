// scripts/lib/gates.js — the ready gate (R-10, R-19, R-35), the done gate (R-11, R-12) and the
// evidence rows they read. Pure functions over a story's text, its bead, the initiative's surface and
// the evidence rows; role-gate.js, ready.js and evidence.js supply the reads.
//
// Enforcement (ruling 3): a missing section or a mechanism-worded criterion is a finding with
// level 'warn' (recorded in the warnings ledger, never blocking); only a checkable divergence (D1 scope,
// D2 surface, D3 criteria) has level 'block'. D5 (half-built risk) lives in lib/waves.js with the
// budget; an area over the unverified cap is a warning here. The judge is advisory and never blocks.
//
// The done gate (doneCheck) asks every story for its evidence. One the Delivery Manager made ready
// (metadata.ready_hash) is also held to the criteria agreed then.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseFrontmatter } = require('./compose-brief.js');
const { tupleOf, sameTuple, describe } = require('./surface.js');
const { withLock } = require('./lock.js');

const STATE = { merged: 'state-merged', deployed: 'state-deployed', verified: 'state-verified', cut: 'state-cut' };
const DEFAULT_MAX_UNVERIFIED = 2;
// What a customer-observable outcome says: someone sees, reads, finds or finishes something.
const OUTCOME = /\b(sees?|seen|shown|shows|displays?|displayed|appears?|reads?|hears?|finds?|completes?|finishes|notices?|is told)\b/i;
const MECHANISM = /\b(tools?|endpoints?|api|tests?|links?|tickets?|pr|functions?|schema|tables?|returns?|handlers?|routes?|ci|migrations?|logs?)\b/gi;
const PLACEHOLDER = /<[^>\n]+>/;
const sha12 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

// ---- the story file ----
const placeholderFree = (s) => String(s || '').replace(/<[^>\n]*>/g, '').replace(/[`>*_\-|:—"“”()[\],.;\s]+/g, ' ').trim();

function sectionsOf(body) {
  const out = new Map();
  let name = null;
  for (const line of body.split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) { name = m[1].toLowerCase().replace(/[’]/g, "'"); out.set(name, []); continue; }
    if (name) out.get(name).push(line);
  }
  return new Map([...out].map(([k, v]) => [k, v.join('\n')]));
}

function probeOf(text) {
  const where = /\bwhere:\s*([^;]+)/i.exec(text);
  const by = /\bby:\s*(test|reality-check)\b/i.exec(text);
  return { text: text.trim(), where: where ? where[1].trim() : null, by: by ? by[1].toLowerCase() : null };
}

// numbered or bulleted items at column 0; an indented "Probe:" line belongs to the item above it.
// A template placeholder (<persona> ...) is not a criterion; it is counted so ready can say so.
function criteriaOf(section) {
  const out = [];
  let placeholders = 0;
  let last = null;
  for (const line of String(section || '').split(/\r?\n/)) {
    const item = /^(?:\d+[.)]|[-*](?:\s*\[[ xX]\])?)\s+(.*)$/.exec(line);
    if (item) {
      const text = item[1].trim();
      last = null;
      // `<...>` inside a code span is a command's argument (`bd update <a bead>`), not template text
      if (PLACEHOLDER.test(text.replace(/`[^`\n]*`/g, ''))) { placeholders++; continue; }
      if (placeholderFree(text.replace(/`?FR-\d+`?/g, ''))) { last = { n: out.length + 1, text, probe: null }; out.push(last); }
      continue;
    }
    const probe = /^\s+(?:[-*]\s+)?probe:\s*(.+)$/i.exec(line);
    if (probe && last) { last.probe = probeOf(probe[1]); continue; }
    // an indented continuation line is part of the criterion (its text and its hash)
    if (last && /^\s+\S/.test(line) && !last.probe) last.text = `${last.text} ${line.trim()}`;
  }
  return { criteria: out, placeholders };
}

// rows of the first table in the section, as objects keyed by lower-cased header; bullet lines
// written "signal: ...; threshold: ...; where: ..." count as rows too
function planRows(section) {
  const lines = String(section || '').split(/\r?\n/);
  const table = lines.filter((l) => l.trim().startsWith('|')).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const rows = [];
  if (table.length > 1) {
    const head = table[0].map((h) => h.toLowerCase());
    for (const cells of table.slice(1)) if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(Object.fromEntries(head.map((h, i) => [h, cells[i] || ''])));
  }
  for (const l of lines) {
    if (!/^\s*[-*]\s/.test(l)) continue;
    const get = (k) => { const m = new RegExp(`\\b${k}:\\s*([^;]+)`, 'i').exec(l); return m ? m[1].trim() : ''; };
    if (get('signal')) rows.push({ signal: get('signal'), threshold: get('threshold'), where: get('where') });
  }
  return rows.filter((r) => placeholderFree(r.signal) && /\d/.test(placeholderFree(r.threshold)) && placeholderFree(r.where));
}

// The story's "Files and modules" table: { path, action } per row (paths in backticks or plain).
function filesOf(section) {
  const out = [];
  for (const l of String(section || '').split(/\r?\n/)) {
    if (!l.trim().startsWith('|')) continue;
    const cells = l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const p = (cells[0] || '').replace(/`/g, '').trim();
    if (!p || /^:?-+:?$/.test(p) || /^path$/i.test(p) || p.includes('...') || PLACEHOLDER.test(p)) continue;
    out.push({ path: p.replace(/^\.\//, ''), action: (/^(modify|create|delete|add|edit)/i.exec(cells[1] || '') || [''])[0].toLowerCase() });
  }
  return out;
}

function parseStory(text) {
  const raw = String(text || '').replace(/^<!--[\s\S]*?-->\s*/, '');
  const { meta, body } = parseFrontmatter(raw);
  const s = sectionsOf(body || raw);
  const c = criteriaOf(s.get('acceptance criteria'));
  return {
    meta: meta || {},
    ownersAsk: s.get("owner's ask"),
    surfaceSection: s.get('customer surface'),
    criteria: c.criteria,
    placeholders: c.placeholders,
    measurement: s.has('measurement plan') ? planRows(s.get('measurement plan')) : null,
    shippable: s.get('shippable unit'),
    goal: s.get('goal'),
    files: filesOf(s.get('files and modules')),
  };
}

// A bead with no story file (a bug, a fix) states its criteria in its own words: metadata.criteria (a
// list), else the description's first "Done when:" paragraph, split at (1) (2) or (a) (b) markers, with any
// lead-in kept on each item. They carry no probe line, so on a scriptable surface a plain test is not
// asked of them: the check on the customer's surface is what they wait for (byRealityCheck below).
// null when the bead states no criteria.
function storyFromBead(bead) {
  if (!bead) return null;
  const m = bead.metadata || {};
  let items = Array.isArray(m.criteria) ? m.criteria.map((x) => normText(x)).filter(Boolean) : null;
  if (!items) {
    const d = String(bead.description || '');
    const at = /\bdone when\s*:?\s*/i.exec(d);
    if (!at) return null;
    const body = normText(d.slice(at.index + at[0].length).replace(/^\s+/, '').split(/\n\s*\n/)[0]);
    const parts = body.split(/(?:^|\s)\((?:\d{1,2}|[a-h])\)\s+/i);
    const lead = parts.length > 1 ? parts.shift().trim() : '';
    // the last item ends at its first sentence, or where "Depends on" / "Related:" starts: the prose after
    // the list is not a criterion
    if (parts.length) parts[parts.length - 1] = lastItem(parts[parts.length - 1]);
    items = parts.map((p) => p.replace(/[\s;,]*(?:\band)?[\s;,]*$/i, '').trim()).filter(Boolean).map((p) => (lead ? `${lead} ${p}` : p));
  }
  if (!items.length) return null;
  return { meta: { id: bead.id, title: bead.title || bead.id, ...(m.surface ? { surface: m.surface } : {}) }, fromBead: true, placeholders: 0,
    criteria: items.map((text, i) => ({ n: i + 1, text, probe: { text: 'stated in the bead, no probe line', where: m.surface || null, by: 'reality-check' } })) };
}

const lastItem = (p) => {
  const cut = /\b(?:depends on|related\s*:)/i.exec(p);
  const t = cut ? p.slice(0, cut.index) : p;
  // a full stop after a common abbreviation (e.g. Done, i.e. One, etc. Also, X vs. Y) ends no sentence
  const end = /(?<!\b(?:[Ee]\.[Gg]|[Ii]\.[Ee]|[Ee]tc|[Vv]s))[.!?](?=\s+[A-Z])/.exec(t);
  return (end ? t.slice(0, end.index + 1) : t).trim();
};

// A bead-stated criteria list is pinned by its hash (metadata.criteria_hash, stamped by the first plan or
// at deploy, and after the deploy only again under the owner's record, metadata.criteria_record): a
// criterion cut from the description or metadata.criteria afterwards would otherwise let the bead verify
// on fewer criteria. A bead deployed before the stamp existed is held by what was recorded for it: its
// check script's step groups and its evidence rows (those before an owner's re-pin are void), each of
// which names a criterion the bead must still state. A re-pin counts only while the owner's record it
// cites still verifies (recordOk). A pinned bead that later names a story file keeps its pin: the
// story's criteria replace the pinned ones only when the story was made ready under the owner's record
// after the pin (ready.js --record --owner-record), else naming a shorter story would verify the bead on
// fewer criteria. null when nothing recorded is lost.
function beadCriteriaDrift(checkStory, bead, checkScript, rows = [], recordOk = () => false) {
  if (!checkStory) return null;
  const m = (bead && bead.metadata) || {};
  const pinned = m.criteria_hash;
  if (m.criteria_restamped_at && !recordOk(m.criteria_record)) return block('criteria-changed', 'D1', `the criteria were re-pinned under ${m.criteria_record || 'no record'}, which no longer verifies as the owner's record`);
  if (!checkStory.fromBead) {
    if (!pinned || storyFileReplacesPin(m, recordOk)) return null;
    return block('criteria-changed', 'D1', `the bead's own criteria were pinned (${pinned}) and it now names story file ${m.story_file}, which was not made ready under the owner's record after the pin`);
  }
  if (pinned) {
    const now = storyHash(checkStory);
    if (pinned !== now) return block('criteria-changed', 'D1', `the criteria stated on the bead changed since its check was pinned (${pinned}, now ${now}); a criterion cut after deploy does not count as met`);
  }
  const have = new Set(checkStory.criteria.map((c) => criterionHash(c)));
  const groups = (checkScript && Array.isArray(checkScript.criteria)) ? checkScript.criteria : [];
  const lost = groups.filter((g) => !have.has(g.criterion_hash)).map((g) => g.criterion);
  if (lost.length) return block('criteria-changed', 'D1', `the criteria stated on the bead no longer include planned criteria ${lost.join(', ')} of its check script`);
  const since = m.criteria_restamped_at;
  const traced = [...new Set((rows || []).filter((r) => r && r.type === 'row' && r.criterion_hash && !have.has(r.criterion_hash) && !(since && String(r.at) < String(since))).map((r) => Number(r.criterion)))];
  return traced.length ? block('criteria-changed', 'D1', `evidence rows were recorded for criteria ${traced.join(', ')} in a wording the bead no longer states`) : null;
}

// The pin's time: the owner's re-pin, else the first stamp, else (a pin from before the stamp had a time)
// the deploy.
const pinnedAt = (m) => m.criteria_restamped_at || m.criteria_pinned_at || m.deployed_at || '';
const storyFileReplacesPin = (m, recordOk) => Boolean(m.ready_record && m.ready_at && recordOk(m.ready_record) && String(m.ready_record_at || m.ready_at) >= String(pinnedAt(m)));

const normText = (t) => String(t || '').replace(/\s+/g, ' ').trim();
// One criterion's own hash: evidence and waivers bind to it, so a reworded or reordered criterion
// needs new evidence.
const criterionHash = (c) => c.hash || sha12(normText(c.text)); // hash: a wording the file no longer has (closedWith)
// The agreed scope (D1): the criteria and the story's requirements.
function storyHash(story) {
  const req = normText(story.meta && story.meta.requirements).replace(/\s*,\s*/g, ',');
  return sha12(JSON.stringify({ criteria: story.criteria.map((c) => normText(c.text)), requirements: req }));
}

// The story's surface: frontmatter `surface:`, else the bead's stamped id, else the only one declared.
function storySurface(story, bead, surfaces) {
  const clean = (v) => String(v || '').replace(/\s+#.*$/, '').replace(/<[^>]*>/g, '').trim();
  const id = clean(story && story.meta.surface) || clean(bead && bead.metadata && bead.metadata.surface);
  if (id) return { id, surface: surfaces.find((s) => s.id === id) || null };
  return surfaces.length === 1 ? { id: surfaces[0].id, surface: surfaces[0] } : { id: null, surface: null };
}

// The open items under a group (an epic): [] for anything else. A merge or deploy is the item's that shipped, never its
// group's, which no one check can answer for.
const openUnder = (b, beads) => (b && (b.type || b.issue_type) === 'epic' ? beads.filter((x) => x.parent === b.id && !['closed', 'deferred'].includes(x.status)).map((x) => x.id) : []);

// A story bead: labelled story, or stamped by materialise (story_file). A label alone cannot be
// removed to switch the gate off.
const isStoryBead = (b) => Boolean(b && ((b.labels || []).includes('story') || (b.metadata && b.metadata.story_file)));
// `bd create --parent` copies the parent's labels, `story` with them: a bead under a story that names no story file is work
// under it, whatever its labels say. childAsRead: that bead without the label it only inherited, any other as it is.
const isStoryChild = (b, parent) => Boolean(b && b.parent && parent && parent.id === b.parent && isStoryBead(parent) && !(b.metadata && b.metadata.story_file));
const childAsRead = (b, parent) => (isStoryChild(b, parent) && (b.labels || []).includes('story') ? { ...b, labels: b.labels.filter((l) => l !== 'story') } : b);

// ---- the ready gate ----
const warn = (code, rule, detail) => ({ level: 'warn', code, rule, detail });
const block = (code, rule, detail) => ({ level: 'block', code, rule, detail });

// Findings for a story at ready or claim time. judged: the judge's shippable_unit answer, or null.
function readyFindings({ story, surfaces = [], surfaceMissing = false, bead = null, judged = null, checkScript }) {
  const f = [];
  const ask = story.ownersAsk === undefined ? null : placeholderFree(story.ownersAsk);
  if (!ask || !/(^|\n)\s*>|["“]/.test(story.ownersAsk)) f.push(warn('owners-ask', 'R-10', "no Owner's ask: quote the owner's words, with the dec- record id when there is one"));
  const { id: sid, surface } = storySurface(story, bead, surfaces);
  if (surfaceMissing || !surfaces.length) f.push(warn('surface-missing', 'R-09', 'no valid surface.json for the initiative: declare the customer surface'));
  else if (!sid) f.push(warn('surface-unnamed', 'R-09', `the story names no surface: add surface: to its frontmatter (${surfaces.map((s) => s.id).join(', ')})`));
  else if (!surface) f.push(block('surface-unknown', 'D2', `surface ${sid} is not in surface.json (${surfaces.map((s) => s.id).join(', ')})`));
  if (story.placeholders) f.push(warn('placeholder', 'R-10', `${story.placeholders} criterion line(s) still hold a template <placeholder>; they do not count`));
  if (!story.criteria.length) f.push(warn('no-criteria', 'R-10', 'no acceptance criteria: write each as "<persona> in <surface> does X and sees Y"'));
  for (const c of story.criteria) {
    if (!OUTCOME.test(c.text)) {
      const named = [...new Set((c.text.match(MECHANISM) || []).map((m) => m.toLowerCase()))];
      f.push(warn('mechanism', 'R-10', `criterion ${c.n} names a mechanism${named.length ? ` (${named.join(', ')})` : ''}; say what the customer sees on ${surface ? surface.app : 'the surface'}`));
    }
    if (!c.probe || !c.probe.by) f.push(warn('probe', 'R-10', `criterion ${c.n} has no probe line (Probe: what is observed; where: <surface>; by: test | reality-check)`));
    else if (surface && surface.scriptable === false && c.probe.by === 'test') f.push(warn('reality-check-required', 'R-33', `criterion ${c.n}: ${surface.id} is not scriptable, so its probe needs a reality check, not a test`));
  }
  if (story.measurement === null) f.push(warn('measurement-plan', 'R-19', 'no Measurement plan: per criterion a signal, a numeric threshold and where'));
  else if (!story.measurement.length) f.push(warn('measurement-plan', 'R-19', 'the Measurement plan has no row with a signal, a numeric threshold and where'));
  if (!placeholderFree(story.shippable)) f.push(warn('shippable-unit', 'R-35', 'no Shippable unit: what a person on the surface can do after this story alone ships'));
  // checkScript: the planned script, null when none; undefined when the caller has no bead to look it up for
  if (checkScript !== undefined && surface) {
    const gap = checkScriptGap(story, surface, checkScript);
    if (gap.length) f.push(block('reality-check-script', 'R-33', `criteria ${gap.map((c) => c.n).join(', ')} are checked on ${surface.id} by the Reality Checker, and ${checkScript ? 'the script has no step group for their current wording' : 'no reality-check script is planned'}: materialise the initiative again, or reality-check.js plan <bead>`));
    const bare = checkScriptCommandless(story, surface, checkScript);
    if (bare.length) f.push(block('reality-check-command', 'R-33', `criteria ${bare.map((c) => c.n).join(', ')} are checked on ${surface.id}, a command line, and their script steps carry no command, so verify-run.js has nothing to run: reality-check.js refine <bead> --criterion <n> --step 1 --command '<the command>' --match '<what stdout shows>' (or refine --from <file>)`));
  }
  if (judged && !judged.skipped && !judged.error && (judged.answer === 'no' || judged.answer === 'partial')) {
    f.push(warn('shippable-judge', 'R-35', `the typed judge rates this story "${judged.answer}" as a shippable unit (confidence ${Number(judged.confidence).toFixed(2)}, advisory)`));
  }
  return f;
}

// The judge's state for shippable_unit (declared fields only).
function shippableState(story, surface) {
  return { story: String(story.meta.title || story.meta.id || ''), customer_surface: surface ? `${surface.app}, ${surface.mode}` : 'not declared',
    description: [placeholderFree(story.goal), placeholderFree(story.shippable)].filter(Boolean).join('\n') || 'none' };
}

// D1 for a story made ready: the agreed scope (criteria and requirements) is unchanged, including
// when every criterion was deleted. null when it holds or the story was never made ready.
function scopeDrift(story, bead) {
  const recorded = bead && bead.metadata && bead.metadata.ready_hash;
  if (!recorded) return null;
  if (!story) return block('criteria-changed', 'D1', `the story file is missing or unreadable, so the agreed criteria (${recorded}) cannot be checked`);
  const now = storyHash(story);
  return recorded === now ? null : block('criteria-changed', 'D1', `the agreed criteria changed since ready (${recorded}, now ${now})`);
}

// Read by the plan, beyond readyFindings: D1 (scope drift; a child naming a criterion its story does
// not have) and the unverified cap (a warning until waves arrive in phase 2).
function claimDivergence({ story, bead, isStory = Boolean(story), parent = null, parentStory = null, overCap = null }) {
  const f = [];
  const m = (bead && bead.metadata) || {};
  if (isStory) {
    if (!m.ready_hash) { if (story) f.push(warn('not-ready', 'R-10', 'claimed before the Delivery Manager made it ready')); }
    else { const d = scopeDrift(story, bead); if (d) f.push(d); }
  }
  // a reality-check bead checks its story's criteria; it adds no scope (R-33)
  if (parent && parentStory && isStoryBead(parent) && !(bead.labels || []).includes('reality-check')) {
    const n = m.criterion;
    if (n === undefined || n === null || n === '') f.push(warn('child-scope', 'D1', `child of ${parent.id} names no criterion it serves (metadata criterion)`));
    else if (!parentStory.criteria.some((c) => c.n === Number(n))) f.push(block('child-scope', 'D1', `names criterion ${n}, which ${parent.id} does not have (1..${parentStory.criteria.length}): new scope needs its own story`));
  }
  const fix = (bead.labels || []).some((l) => l === 'bug' || l === 'security');
  if (overCap && !fix) f.push(warn('unverified-cap', 'R-12', `area ${overCap.area} has ${overCap.count} merged-but-unverified stories (cap ${overCap.cap})`));
  return f;
}

// ---- states (R-12) ----
// A label is a claim, and bd copies a parent's labels onto a new child: a state counts only with its record.
//   merged    the pull request (merged_pr) and its commit (merged_sha). Before 0.65.28 the commit stayed in the
//             review record; merged_at, which only evidence.js writes, stands for it on those beads.
//   deployed  the deployed commit (deployed_sha)
//   verified  what the done gate asks, a pass or a waiver per criterion at that commit: `proven`, which lib/bd.js
//             sets when it reads the bead (provenAt below). A bead nobody read the rows of is not verified.
const RECORDED = {
  merged: (b, m) => Boolean(m.merged_pr && (m.merged_sha || m.merged_at)),
  deployed: (b, m) => Boolean(m.deployed_sha),
  verified: (b, m) => Boolean(m.deployed_sha && b.proven === true),
};
const claimed = (bead) => ['verified', 'deployed', 'merged'].filter((s) => ((bead && bead.labels) || []).includes(STATE[s]));
function stateOf(bead) {
  if (((bead && bead.labels) || []).includes(STATE.cut)) return 'cut';
  return claimed(bead).find((s) => RECORDED[s](bead, bead.metadata || {})) || null;
}
// How far a view says an item is: stateOf, and where no label says more than merged, what the item itself records. A label taken off
// (more work waits under the item) does not undo the merge: merged_pr with merged_at is its record, and a deploy that is
// not older than it says the change is live. For what a view prints only: no gate, claim or count reads it.
function viewState(bead) {
  const s = stateOf(bead);
  const m = (bead && bead.metadata) || {};
  if (s ? s !== 'merged' : !(m.merged_pr && m.merged_at)) return s;
  return m.deployed_sha && Date.parse(m.deployed_at) >= Date.parse(m.merged_at) ? 'deployed' : 'merged';
}
// "labelled merged, no record": the highest state a label claims beyond what the record shows, or null. A verified label
// with evidence written for the bead, though not enough of it, says that instead
function unrecorded(bead) {
  const s = stateOf(bead);
  const top = claimed(bead)[0];
  return s === 'cut' || !top || top === s ? null : `labelled ${top}, ${top === 'verified' && (bead.metadata || {}).evidence_head ? 'evidence incomplete' : 'no record'}`;
}
// the state in words, for whoever reads it: "deployed", "labelled merged, no record", or both; null for neither
const stateText = (bead) => [viewState(bead), unrecorded(bead)].filter(Boolean).join(', ') || null;

// Whether a verified label holds: the done gate's own judgement (doneCheck) on what this host can read.
//   - The evidence files of a project with a remote stay on the host that wrote them: where the file is not here, the
//     head recorded on the bead stands, which only evidence.js writes. A file that is here has to match it.
//   - The owner's record behind a waiver was checked when evidence.js wrote the row; it is not looked up again here.
//   - A closed story is judged on what it was closed with, not on the surface or the story file as they are now.
function provenAt(root, bead) {
  const m = bead.metadata || {};
  if (!m.deployed_sha) return false;
  if (!fs.existsSync(evidenceFile(root, bead.id))) return Boolean(m.evidence_head);
  const C = require('./gate-context.js');
  let team = null;
  try { team = require('./manifest.js').loadManifest(root).team; } catch (err) { team = null; }
  const inp = C.gateInputs(root, bead, { team });
  if (inp.evidenceProblem) return false;
  const judged = { story: inp.checkStory, bead, rows: inp.rows, surface: inp.surface, noSurface: inp.noSurface, instances: inp.instances, script: inp.checkScript };
  if (bead.status === 'closed') Object.assign(judged, { story: closedWith(inp.checkStory, m, inp.rows), rows: inp.rows.map((r) => ({ ...r, dry_run_overrides: null })), surface: null, noSurface: true });
  const d = doneCheck(judged);
  return d.ok && !d.cut;
}
// The story a closed bead was closed with. A scope other than the one the bead was made ready or pinned with changed
// after the close (the gates hold a change before it): a criterion with no row was added since, and each of the others
// is taken in the wording its last row or waiver names.
function closedWith(story, m, rows) {
  const made = story && (story.fromBead ? m.criteria_hash : m.ready_hash);
  if (!made || made === storyHash(story)) return story;
  const criteria = story.criteria.map((c) => {
    const last = rows.filter((r) => Number(r.criterion) === c.n && (r.type === 'waiver' || (r.type === 'row' && r.arm !== 'side' && shaMatch(r.sha, m.deployed_sha)))).pop();
    return last && { ...c, hash: last.criterion_hash };
  }).filter(Boolean);
  return { ...story, criteria };
}
const areaOf = (b) => String((b.metadata && b.metadata.area) || b.parent || 'none');
// open or closed, a story counts by its labels: closed is not verified
const unverified = (b) => isStoryBead(b) && ['merged', 'deployed'].includes(stateOf(b));

// { area, count, cap, ids } when the area of `bead` holds more merged-but-unverified stories than the cap
function unverifiedOver(beads, bead, cap = DEFAULT_MAX_UNVERIFIED) {
  const area = areaOf(bead);
  const ids = beads.filter((b) => b.id !== bead.id && areaOf(b) === area && unverified(b)).map((b) => b.id);
  return ids.length > cap ? { area, count: ids.length, cap, ids } : null;
}

function stateCounts(beads, cap = DEFAULT_MAX_UNVERIFIED) {
  const out = { merged: 0, deployed: 0, verified: 0, cut: 0, unrecorded: [], overCap: [] };
  const byArea = new Map();
  for (const b of beads) {
    if (unrecorded(b)) out.unrecorded.push(`${b.id} ${stateText(b)}`);
    const s = stateOf(b);
    if (!s) continue;
    out[s]++;
    if (unverified(b)) (byArea.get(areaOf(b)) || byArea.set(areaOf(b), []).get(areaOf(b))).push(b.id);
  }
  for (const [area, ids] of byArea) if (ids.length > cap) out.overCap.push({ area, count: ids.length, cap, ids });
  return out;
}

// ---- evidence rows: .delivery/evidence/<bead>.ndjson, append-only, hash-chained ----
// Each row carries seq (1..n) and prev, a hash of the line before it, and evidence.js records the
// head (seq and the last line's hash) in the bead's metadata (evidence_head, a protected field). An
// edited, inserted, deleted or appended line, the last one included, no longer matches. A writer
// that can also set bead metadata could still forge both: cooperative trust.
const evidenceFile = (root, bead) => path.join(root, '.delivery', 'evidence', `${bead}.ndjson`);

// { rows, problem, head }: problem names the first line that breaks the chain; head is { seq, hash }
function readEvidenceChecked(root, bead) {
  let text = '';
  try { text = fs.readFileSync(evidenceFile(root, bead), 'utf8'); } catch (err) { return { rows: [], problem: null, head: null }; }
  const rows = [];
  let prev = 'start';
  for (const line of text.split('\n').filter((l) => l.trim())) {
    let r;
    try { r = JSON.parse(line); } catch (err) { return { rows, problem: `line ${rows.length + 1} is not a row`, head: null }; }
    if (r.seq !== rows.length + 1 || r.prev !== prev) return { rows, problem: `row ${r.id || rows.length + 1} breaks the chain (edited or deleted line)`, head: null };
    rows.push(r);
    prev = sha12(line);
  }
  return { rows, problem: null, head: rows.length ? { seq: rows.length, hash: prev } : null };
}
const readEvidence = (root, bead) => readEvidenceChecked(root, bead).rows;

// The recorded head is only behind: the file ends at the row a script told the bead it was about to append
// (evidence_pending, a protected field like evidence_head) and still holds the recorded row.
function headBehind(checked, want, pending) {
  const { head, rows } = checked;
  if (!head || !pending || pending.seq !== head.seq || pending.hash !== head.hash) return false;
  return !want || (Boolean(rows[want.seq]) && rows[want.seq].prev === want.hash);
}

// The file against the head recorded in the bead: rows with no recorded head, or a different head,
// were written or changed outside evidence.js, unless the head is only behind (headBehind).
function headProblem(checked, bead) {
  if (checked.problem) return checked.problem;
  const want = bead && bead.metadata && bead.metadata.evidence_head;
  const have = checked.head;
  if (!have && !want) return null;
  if (headBehind(checked, want, bead && bead.metadata && bead.metadata.evidence_pending)) return null;
  if (!want) return 'rows exist that evidence.js did not write (no recorded head)';
  if (!have || have.seq !== want.seq || have.hash !== want.hash) return `the file ends at row ${have ? have.seq : 0}, not the recorded row ${want.seq} (rows added, removed or edited by hand)`;
  return null;
}

// One writer at a time, from the announcement of a row to the record of its head, so that a later head is never
// overwritten by an earlier one. The tracker is written while the lock is held, which can take minutes, so the lock is
// the holder's for as long as its process runs.
const ledgerLock = (root, bead, fn) => withLock(`${evidenceFile(root, bead)}.lock`, fn, { strict: true, waitMs: 60000, staleMs: 30 * 60000, owner: true });

// A field of the bead's metadata written from a fresh read, tried three times since a busy tracker answers the next
// call: null, or why it was not written.
function writeHeadField(store, id, key, head) {
  const B = require('./bd.js');
  let why = null;
  for (let i = 0; i < 3; i++) {
    const fresh = B.lookupBead(store, id);
    if (!fresh.bead) { why = B.lookupProblem(id, fresh); continue; }
    try { store.update(id, { metadata: { ...(fresh.bead.metadata || {}), [key]: head } }); return null; } catch (err) {
      why = `bd did not take the write (${B.readError(err)})`;
      // a write that timed out may have landed
      const back = B.lookupBead(store, id).bead;
      if (back && back.metadata && back.metadata[key] && back.metadata[key].hash === head.hash) return null;
    }
  }
  return why;
}

// Records a head that is behind the file only by an announced row: { head } as recorded, {} where there is nothing to
// record, { failed: true } where the tracker could not be read or written.
function catchUp(store, root, id) {
  const bead = require('./bd.js').lookupBead(store, id).bead;
  if (!bead) return { failed: true };
  const m = bead.metadata || {};
  const checked = readEvidenceChecked(root, id);
  if (!headBehind(checked, m.evidence_head, m.evidence_pending) || (m.evidence_head && m.evidence_head.hash === checked.head.hash)) return {};
  return writeHeadField(store, id, 'evidence_head', checked.head) ? { failed: true } : { head: checked.head };
}

// appendEvidence for a script that records the head in the tracker: the row to come is announced first, so that a head
// left behind it is not taken for a change by hand (headBehind). The row is appended whether or not the tracker takes
// the announcement: a result is never lost to a busy tracker. An announcement that still stands in for an unrecorded
// head is not replaced. after(full) runs under the same lock; without one the head is written, and full.unrecorded says
// why where it was not.
function appendRecorded(store, root, id, row, { recorded = null, after = null } = {}) {
  const announce = (head) => { if (!catchUp(store, root, id).failed) writeHeadField(store, id, 'evidence_pending', head); };
  const record = (full) => {
    const why = writeHeadField(store, id, 'evidence_head', full.head);
    return why ? Object.assign(full, { unrecorded: why }) : full;
  };
  return appendEvidence(root, id, row, { recorded, announce, after: after || record });
}

// Append one row under a per-bead lock (strict: never two writers on one chain); returns the row and
// the new head for the caller to record in the bead. recorded: the head the bead holds. A file that no longer has that
// row lost rows or was changed, and a row added to it would make it look whole again, so it is refused. No file at all is
// another host's case (provenAt), and rows after the recorded one are an append whose head could not be recorded.
function appendEvidence(root, bead, row, { recorded = null, announce = null, after = null } = {}) {
  const file = evidenceFile(root, bead);
  return ledgerLock(root, bead, () => {
    let lines = [];
    let there = true;
    try { lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()); } catch (err) { there = err.code !== 'ENOENT'; }
    if (there && recorded && sha12(lines[recorded.seq - 1] || '') !== recorded.hash) {
      const err = new Error(`${file} no longer holds row ${recorded.seq} as the bead recorded it (it has ${lines.length}): rows were removed or changed here, or another host recorded them and holds the file with that row, so nothing is added to it. Bring that file here, or restore this one from git or a backup; if the rows are gone for good, move the file aside and record every check again`);
      err.code = 'EVIDENCE_CHANGED';
      throw err;
    }
    const seq = lines.length + 1;
    const full = { id: `ev-${bead}-${seq}`, bead, seq, prev: lines.length ? sha12(lines[lines.length - 1]) : 'start', ...require('./pii.js').scrubDeep(row) };
    const line = JSON.stringify(full);
    const head = { seq, hash: sha12(line) };
    if (announce) announce(head);
    fs.appendFileSync(file, `${line}\n`);
    // the new head travels with the row, not in it
    Object.defineProperty(full, 'head', { value: head, enumerable: false });
    return after ? after(full) : full;
  });
}

// The role of an actor string (user@host/instance): the manifest's role for that instance, else the
// instance with its counter dropped.
function roleOfActor(actor, instances = []) {
  const inst = String(actor || '').split('/').pop();
  if (!inst) return null;
  const hit = instances.find((i) => i.instance === inst);
  return hit ? hit.role.id : inst.replace(/-\d+$/, '');
}

// Who built the story: every actor in metadata.authors, and the assignee. Nothing stamps authors at a claim
// any more, so on a new bead it is the assignee alone.
function authorsOf(bead, instances = []) {
  const m = (bead && bead.metadata) || {};
  const list = Array.isArray(m.authors) ? m.authors.filter((a) => a && a.actor) : [];
  if (bead && bead.assignee && !list.some((a) => a.actor === bead.assignee)) list.push({ actor: bead.assignee, role: roleOfActor(bead.assignee, instances) });
  return { actors: list.map((a) => a.actor), roles: [...new Set(list.map((a) => a.role || roleOfActor(a.actor, instances)).filter(Boolean))] };
}

// Lower case; equal, or one a prefix of the other of at least 7 characters.
function shaMatch(a, b) {
  const x = String(a || '').trim().toLowerCase();
  const y = String(b || '').trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  return Math.min(x.length, y.length) >= 7 && (x.startsWith(y) || y.startsWith(x));
}

// A criterion a reality check verifies (R-33): its probe says so, or no test reaches its surface.
const byRealityCheck = (c, surface) => Boolean((c.probe && c.probe.by === 'reality-check') || (surface && surface.scriptable === false));

// The criteria a reality-check script covers: those whose probe says `by: reality-check`, and on a
// surface that is not scriptable, or is a command line (verify-run.js runs its commands), every one.
const checkCovered = (story, surface) => (story && surface ? story.criteria.filter((c) => (c.probe && c.probe.by === 'reality-check') || surface.scriptable === false || surface.command_line === true) : []);

// The areas where a reality check has worked end to end: a story there holds a pass row the Reality
// Checker recorded through reality-check.js run-record on a real target (no side arm, as rowProblem). The operator's ruling on
// 7k3.1.1.1 (2026-11-01): the plan starts no more product stories in an area until this holds.
function checkedAreas(root, beads) {
  const out = new Set();
  for (const b of beads) {
    if (!isStoryBead(b) || out.has(areaOf(b))) continue;
    if (readEvidence(root, b.id).some((r) => r.type === 'row' && r.via === 'reality-check' && r.by === 'reality-checker' && r.result === 'pass' && r.arm !== 'side')) out.add(areaOf(b));
  }
  return out;
}

// The covered criteria that the planned script (reality-check.js scriptRel) has no step group
// for at their current wording. A story with any of them cannot be checked, so it is neither ready nor
// deployed (R-33): the Reality Checker would have nothing to run.
const checkScriptGap = (story, surface, script) => {
  const planned = new Set(((script && script.criteria) || []).map((g) => g.criterion_hash));
  return checkCovered(story, surface).filter((c) => !planned.has(criterionHash(c)));
};

// On a command-line surface, the covered criteria whose step group (at their current wording) has no step
// carrying a command. verify-run.js runs only a step's command, so a group of actions alone is a check the
// Reality Checker cannot run: 17 checks at a6aecad were planned this way and every one was blocked. Kept
// apart from checkScriptGap because planning again cannot fill it: only refine writes a command.
const checkScriptCommandless = (story, surface, script) => {
  if (!surface || surface.command_line !== true) return [];
  const groups = new Map(((script && script.criteria) || []).map((g) => [g.criterion_hash, g]));
  return checkCovered(story, surface).filter((c) => {
    const g = groups.get(criterionHash(c));
    return g && !(g.steps || []).some((s) => typeof s.command === 'string' && s.command.trim());
  });
};

// Why a row does not count for criterion c, or null when it does (D2, D3, R-33).
const overridden = (row) => Array.isArray(row.dry_run_overrides) && row.dry_run_overrides.length > 0;
function rowProblem(row, { c, script = null, surface, noSurface, sha, deployedAt, repinnedAt = null, repinnedBy = null, authors, recordOk = () => false }) {
  if (row.type !== 'row' || Number(row.criterion) !== c.n) return 'not this criterion';
  if (row.criterion_hash !== criterionHash(c)) return `${row.id} checked another wording of criterion ${c.n}`;
  if (row.result !== 'pass') return `${row.id} is a ${row.result}`;
  if (row.arm === 'side') return `${row.id} is a side arm (${row.why || 'not the declared surface'})`;
  if (!noSurface && (!surface || row.surface !== surface.id || !sameTuple(row.tuple, tupleOf(surface)))) return `${row.id} ran on ${row.surface}${row.tuple ? ` (${row.tuple.app}, ${row.tuple.mode})` : ''}, not ${describe(surface)}`;
  if (!sha) return 'no deployed sha recorded';
  if (!shaMatch(row.sha, sha)) return `${row.id} is on ${String(row.sha).slice(0, 12)}, not the deployed ${String(sha).slice(0, 12)}`;
  if (deployedAt && String(row.at) < String(deployedAt)) return `${row.id} was recorded before the deploy`;
  // criteria re-pinned under the owner's record (reality-check.js plan --owner-record): what was checked
  // before was checked against another list
  if (repinnedAt && String(row.at) < String(repinnedAt)) return `${row.id} was recorded before the criteria were re-pinned under ${repinnedBy}`;
  if (authors.actors.includes(row.actor) || authors.roles.includes(row.by)) return `${row.id} was recorded by the author (${row.by})`;
  // a dry run counted on the Delivery Manager's word counts while the step and that word are the ones it ran on
  if (overridden(row)) {
    const group = ((script && script.criteria) || []).find((g) => Number(g.criterion) === c.n);
    if (!group || require('../reality-check.js').stepHash(group) !== row.step_hash) return `${row.id} rests on a dry run declared the check itself, and the step or that declaration changed since`;
  }
  // the Reality Checker's run through reality-check.js, or a row that cites the owner's record
  if (byRealityCheck(c, surface) && !(row.via === 'reality-check' && row.by === 'reality-checker') && !(row.record && recordOk(row.record))) return `${row.id} is not a reality check (R-33): criterion ${c.n} is verified on the surface by the Reality Checker`;
  return null;
}

// A criterion's waivers in its present wording, those from before the deploy, and whether one under `record` renews one
// of these: a waiver comes before the deploy, and after it only under the record that replaced the one it was given on.
function waiversOf(rows, c, m, recordOk) {
  const all = rows.filter((r) => r.type === 'waiver' && Number(r.criterion) === c.n && r.criterion_hash === criterionHash(c));
  const early = all.filter((r) => !m.deployed_at || r.at < m.deployed_at);
  return { all, early, renews: (record) => Boolean(recordOk.replacement) && early.some((r) => recordOk.replacement(r.record) === record) };
}

// The done gate: { ok, criteria: [{ n, row|waiver, why }], cut?, noSurface? }.
// recordOk(id): whether an owner record still verifies; a cut or waiver citing one that does not is
// ignored (re-verified at the gate, not only when it was written).
// script: the criterion's reality-check script (gateInputs checkScript), which a row that rests on a declared override
// (a dry run counted as the check itself) is held to; out.criteria[].note says so for whoever reads the row back
function doneCheck({ story, bead, rows = [], surface, noSurface = false, instances = [], recordOk = () => true, script = null }) {
  const m = bead.metadata || {};
  const cut = rows.find((r) => r.type === 'cut' && recordOk(r.record));
  if (cut) return { ok: true, cut: cut.id, criteria: [] };
  if (!story || !story.criteria.length) return { ok: false, criteria: [], empty: true };
  const ctx = { surface, noSurface, sha: m.deployed_sha || null, deployedAt: m.deployed_at || null, ...(m.criteria_hash && !story.fromBead ? { repinnedAt: m.ready_at || null, repinnedBy: m.ready_record || null } : { repinnedAt: m.criteria_restamped_at || null, repinnedBy: m.criteria_record || null }), authors: authorsOf(bead, instances), recordOk, script };
  const out = story.criteria.map((c) => {
    const w = waiversOf(rows, c, m, recordOk);
    const waiver = w.all.find((r) => recordOk(r.record) && (w.early.includes(r) || w.renews(r.record)));
    if (waiver) return { n: c.n, waiver: waiver.id };
    const mine = rows.filter((r) => r.type === 'row' && Number(r.criterion) === c.n);
    // the latest row that would count as a pass decides: a fail after a pass un-verifies (and no later change to a
    // declared override takes a fail away)
    const live = mine.filter((r) => !rowProblem({ ...r, result: 'pass', ...(r.result === 'pass' ? {} : { dry_run_overrides: null }) }, { ...ctx, c }));
    const last = live[live.length - 1];
    if (last && last.result !== 'pass') return { n: c.n, why: `${last.id} is a ${last.result}, the latest run on the deployed sha` };
    if (last) return { n: c.n, row: last.id, ...(overridden(last) ? { note: last.dry_run_overrides.map((o) => `step ${o.step}: ${require('./check-command.js').overrideText(o)}`).join('; ') } : {}) };
    const why = mine.length ? rowProblem(mine[mine.length - 1], { ...ctx, c }) : `no pass row${ctx.sha ? '' : ', no deployed sha'}`;
    const off = !mine.length && recordOk.why && w.early[w.early.length - 1];
    return { n: c.n, why: off ? `${why}; the waiver ${off.id} does not count: ${recordOk.why(off.record)}` : why };
  });
  return { ok: out.every((x) => x.row || x.waiver), criteria: out, noSurface };
}

const initiativeOf = (bead) => { const m = /^([a-z0-9][a-z0-9-]*)\//.exec(String((bead && bead.metadata && bead.metadata.roadmap_ref) || '')); return m ? m[1] : null; };

// A row no runner made was recorded by hand: the machine is the one team.json names for the instance recording it, which
// says where it was recorded, not where the step ran.
function recordedOn(who) {
  let host = null;
  try { host = require('./manifest.js').expandInstances(who.team).find((i) => i.instance === who.instance).role.host; } catch (err) { host = null; }
  return host ? { recorded_on: host } : { no_machine: `recorded by hand, and team.json names no host for ${who.instance}` };
}
const byHandText = (row) => (row.recorded_on ? `recorded by hand on this machine (${row.recorded_on})` : row.no_machine ? `no machine declared: ${row.no_machine}` : null);

module.exports = { recordedOn, byHandText, byRealityCheck, checkCovered, checkedAreas, checkScriptGap, checkScriptCommandless, parseStory, storyFromBead, beadCriteriaDrift, storyHash, criterionHash, storySurface, isStoryBead, isStoryChild, openUnder, childAsRead, readyFindings, shippableState, scopeDrift, claimDivergence, stateOf, viewState, unrecorded, stateText, provenAt, stateCounts, unverifiedOver, areaOf,
  readEvidence, readEvidenceChecked, headProblem, appendEvidence, appendRecorded, ledgerLock, catchUp, headBehind, evidenceFile, roleOfActor, authorsOf, shaMatch, rowProblem, waiversOf, doneCheck, initiativeOf, STATE, DEFAULT_MAX_UNVERIFIED };
