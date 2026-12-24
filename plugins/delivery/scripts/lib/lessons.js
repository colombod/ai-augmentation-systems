// scripts/lib/lessons.js — what becomes of a lesson of a look back (lib/look-back.js). Its item carries it as a note. Each later
// look back prints the open ones and records one answer to each, in its own row (`judged`): no earlier row is changed.
// Nothing here holds work or decides anything from what a lesson says: it is advice, and its change is made by its item.
const G = require('./gates.js');

const ANSWERS = ['kept', 'changed', 'dropped', 'not made yet', 'too early'];
const SETTLED = ['kept', 'dropped'];
const TELLS = ['kept', 'changed', 'dropped']; // the owner reads these
const CHANCES = 3; // finished items that could have shown the sign: then "too early" is no answer any more
const OWNER_MAX = 200; // characters of the owner's sentence: a longer one is refused, for a cut one can say the opposite
const time = (x) => Date.parse(x) || 0;
const meta = (b) => (b && b.metadata) || {};
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);
const plain = (role) => { const r = flat(role); return { 'delivery-lead': 'Delivery Manager', 'product-manager': 'Product Manager', 'reality-checker': 'Reality Checker', 'chief-of-staff': 'Chief of Staff', builder: 'Builder' }[r.toLowerCase()] || r; };
const closed = (b) => Boolean(b) && (b.status === 'closed' || G.stateOf(b) === 'cut');
// when the change an item carries reached the product, by the record, or 0; and from when on an item can show the sign: an
// item closed with no merge on record may have made its change elsewhere
const shipped = (b) => (b && G.stateOf(b) !== 'cut' ? time(meta(b).deployed_at || meta(b).merged_at) : 0);
const from = (b) => shipped(b) || (b && b.status === 'closed' && G.stateOf(b) !== 'cut' ? time(b.closed_at) : 0);

// Every lesson as it stands after the answers given since, oldest first: { id, at, cause.., item, cases?, open, could: the
// items named as chances since its change last changed }
function all(rows) {
  const out = new Map();
  for (const r of rows) {
    for (const j of r.judged || []) {
      const l = out.get(j.lesson);
      if (!l) continue;
      if (SETTLED.includes(j.now)) l.open = false;
      if (j.now === 'too early') l.could = [...new Set([...l.could, ...(j.could || [])])];
      if (j.now === 'changed') { for (const f of ['change', 'sign', 'item']) if (j[f]) l[f] = j[f]; l.could = []; }
    }
    (r.lessons || []).forEach((l, n) => { const id = `${r.id}/${n + 1}`; out.set(id, { ...l, id, at: r.at, open: true, could: [] }); });
  }
  return [...out.values()];
}
const open = (rows) => all(rows).filter((l) => l.open);
// the chances: finished after it, and neither the item itself nor a reality check, which are no later work
const later = (beads, own) => beads.filter((b) => b.status === 'closed' && b.started_at && time(b.closed_at) > from(own) && b.id !== own.id && !(b.labels || []).includes('reality-check') && !meta(b).reality_check_for);
const minute = (t) => new Date(t).toISOString().slice(0, 16);
const cases = (n) => (n ? `, rests on ${n} case${n === 1 ? '' : 's'}` : '');

// The open lessons, for whoever looks back
function lines(list, beads, itemOf) {
  return list.flatMap((l) => {
    const b = itemOf(l.item);
    const since = from(b) ? later(beads, b).map((x) => x.id) : [];
    const why = b && flat(b.close_reason);
    const when = shipped(b) ? `Shipped ${minute(shipped(b))}` : `Closed ${minute(from(b))}, no merge on record${why ? ` (reason given: ${clip(why, 200)})` : ''}`;
    const state = b && G.stateOf(b);
    return [`- ${l.id} (${l.at.slice(0, 10)}, for the ${plain(l.role)}${cases(l.cases)}): ${flat(l.change)}`,
      `  Its sign: ${flat(l.sign)}`,
      `  Its item: ${b ? `${b.id} "${b.title}", ${b.status}${state && state !== b.status ? `, ${state}` : ''}` : `${l.item}, which the tracker does not show`}. ${from(b) ? `${when}; finished since: ${since.length ? `${since.slice(-20).join(', ')}${since.length > 20 ? ` and ${since.length - 20} before them` : ''}` : 'nothing'}` : 'Nothing of it has shipped'}.`,
      ...(l.could.length ? [`  Named before as chances to show the sign: ${l.could.join(', ')}`] : [])];
  });
}
const HOW = ['Give each one answer in "judged". Look at its item and at what was finished since; do not take its text for proof.',
  '- {"lesson": "<id>", "now": "kept", "evidence": ["<ids>"], "owner": "<one plain sentence>"}: its sign shows',
  '- {"lesson": "<id>", "now": "changed", "evidence": ["<ids>"], "owner": "<one plain sentence>", "change": "", "sign": "", "item": "<another item that carries it now>"}: at least one of the last three',
  '- {"lesson": "<id>", "now": "dropped", "why": "", "owner": "<one plain sentence>"}',
  '- {"lesson": "<id>", "now": "not made yet", "why": ""}: only while its item is open',
  `- {"lesson": "<id>", "now": "too early", "missing": "<what would show it>", "could": ["<each later item listed as finished since that could have shown the sign>"]}: only until ${CHANCES} such items are named, with those named before`,
  `In "judged", evidence is an id printed here or any item; in "read" and "lessons" only an id printed here. The owner reads "owner": say what the lesson was and what became of it, in at most ${OWNER_MAX} characters, with no id, file name or term of ours.`];

// What is wrong with the answers, all at once. known(id): it was printed, or is an item
function problems(judged, list, { itemOf, known }) {
  const { says, jargon } = require('./compounding.js');
  const said = (t) => typeof t === 'string' && says(t);
  if (!Array.isArray(judged)) return list.length ? [`"judged" is missing: one answer for each open lesson (${list.map((l) => l.id).join(', ')})`] : [];
  const out = [];
  const given = judged.map((j) => j || {});
  for (const j of given) if (!list.some((l) => l.id === j.lesson)) out.push(`judged names ${JSON.stringify(j.lesson)}, which is no open lesson`);
  for (const l of list) {
    const mine = given.filter((j) => j.lesson === l.id);
    if (mine.length !== 1) { out.push(`${l.id} has ${mine.length ? `${mine.length} answers` : 'no answer'} in "judged": give one`); continue; }
    const [j] = mine;
    const bad = (t) => out.push(`${l.id}: ${t}`);
    const b = itemOf(l.item);
    if (!ANSWERS.includes(j.now)) { bad(`"now" is one of ${ANSWERS.join(', ')}`); continue; }
    if (['kept', 'changed'].includes(j.now)) {
      const ev = Array.isArray(j.evidence) ? j.evidence : [];
      const no = ev.filter((i) => !known(i));
      if (!ev.length || no.length) bad(ev.length ? `its evidence names what does not exist here: ${no.join(', ')}` : `"${j.now}" needs evidence`);
    }
    if (j.now === 'changed') {
      const other = (f) => j[f] && (f === 'item' ? (itemOf(j.item) || {}).id !== l.item : flat(j[f]) !== flat(l[f]));
      if (!['change', 'sign', 'item'].some(other)) bad('"changed" says what changed: a "change", "sign" or "item" that is not the one it has');
      for (const f of ['change', 'sign']) if (j[f] && !said(j[f])) bad(`"${f}" says nothing`);
      if (j.item && !itemOf(j.item)) bad(`"item" ${JSON.stringify(j.item)} is no item`);
    }
    if (['dropped', 'not made yet'].includes(j.now) && !said(j.why)) bad(`"${j.now}" needs "why"`);
    if (j.now === 'not made yet' && (!b || closed(b))) bad(`${l.item} is ${b ? 'closed' : 'gone'}, so "not made yet" is no answer: if it closed without the change, say "changed" with the item that carries it now, or "dropped"`);
    if (TELLS.includes(j.now) && (!said(j.owner) || jargon(j.owner))) bad('"owner" is one plain sentence for the owner, with no id, file name or code');
    else if (TELLS.includes(j.now) && flat(j.owner).length > OWNER_MAX) bad(`"owner" has ${flat(j.owner).length} characters: at most ${OWNER_MAX}, so that they read it whole`);
    if (j.now === 'too early') {
      if (!said(j.missing)) bad('"too early" needs "missing"');
      if (!from(b)) { bad(`nothing of ${l.item} has shipped: say ${b && !closed(b) ? '"not made yet", ' : ''}"changed" or "dropped"`); continue; }
      if (!Array.isArray(j.could)) { bad('"could" lists the later items that could have shown the sign, or is empty'); continue; }
      const not = j.could.filter((i) => { const x = itemOf(i); return !x || !later([x], b).length; });
      if (not.length) bad(`"could" names what is no later work (finished after ${l.item}, not that item, not a reality check): ${not.join(', ')}`);
      const n = new Set([...l.could, ...j.could.filter((i) => !not.includes(i)).map((i) => itemOf(i).id)]);
      if (n.size >= CHANCES) bad(`${n.size} finished items could have shown its sign (${[...n].join(', ')}), so it is not too early: kept, changed or dropped`);
    }
  }
  return out;
}
// The answers as they are stored: only what belongs to each
const FIELDS = { kept: ['evidence', 'owner'], changed: ['evidence', 'owner', 'change', 'sign', 'item'], dropped: ['why', 'owner'], 'not made yet': ['why'], 'too early': ['missing', 'could'] };
const stored = (judged, itemOf) => (judged || []).map((j) => ({ lesson: j.lesson, now: j.now, ...Object.fromEntries(FIELDS[j.now].filter((f) => j[f] !== undefined && j[f] !== '').map((f) => [f, f === 'item' ? itemOf(j[f]).id : f === 'could' ? j[f].map((i) => itemOf(i).id) : j[f]])) }));

// Written on the items that carry the new lessons and the changed ones of this row. What bd refuses is said, with the
// command that writes it: the record stands
const NOTE_MS = 30000; // for each bd call
function note(row, rows, update) {
  const { shellPath } = require('./plugin-root.js');
  const changed = (row.judged || []).filter((j) => j.now === 'changed').map((j) => j.lesson);
  let late = false; // bd did not answer in time once: it is not waited for again
  return all(rows).filter((l) => l.open && (l.id.startsWith(`${row.id}/`) || changed.includes(l.id))).flatMap((l) => {
    const text = `Lesson ${l.id} (advice: it changes no rule${cases(l.cases)}): ${flat(l.change).replace(/\.$/, '')}. It helped if: ${flat(l.sign)}`;
    const byHand = `The record stands. To add it: bd update ${l.item} --append-notes ${shellPath(text)}`;
    if (late) return [`Not noted on ${l.item}: not tried after that. ${byHand}`];
    try { update(l.item, { appendNotes: text }); return [`Noted on ${l.item}: lesson ${l.id}.`]; } catch (err) {
      // bd's error repeats the command, note and all: only what follows it is the reason
      const e = Object.assign(new Error(String(err.message).split(`${text}: `).pop()), { code: err.code, signal: err.signal });
      const why = require('./bd.js').readError(e, NOTE_MS);
      late = /timed out/.test(why);
      return [`Not noted on ${l.item}: bd refused it (${why}). ${byHand}`];
    }
  });
}
// For the owner: what was kept, changed or dropped after `since` and until `until`, in one line, or []
function told(rows, since, until = Infinity) {
  const j = rows.filter((r) => time(r.at) > since && time(r.at) <= until).flatMap((r) => r.judged || []).filter((x) => TELLS.includes(x.now));
  return j.length ? [`What the team learned from earlier sprints: ${j.map((x) => `${x.now}: ${flat(x.owner).replace(/[.\s]+$/, '')}`).join('; ')}.`] : [];
}

module.exports = { NOTE_MS, all, open, lines, HOW, problems, stored, note, told, plain };
