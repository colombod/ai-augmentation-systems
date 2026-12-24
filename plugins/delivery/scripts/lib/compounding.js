// scripts/lib/compounding.js — why an item is worth doing now: what it draws on, what it leaves behind, how it reaches a
// customer. Three answers in the bead's own metadata (`answers`), written by `ready.js <bead> --draws-on ... --leaves ...
// --reaches ...`, asked for when an item is first made ready (`ready.js <bead> --record`) and at the claim of a
// story that was not (lib/waves.js gateBlocks), and ranked with by lib/waves.js.
// The owner chooses work that capitalises on earlier investment; size only breaks ties.
// A tool can check that what an answer names exists and that it is no placeholder, never that it is true or wise.
const G = require('./gates.js');

// none: how an answer that says there is none begins; it then gives its reason
const ASKS = [
  { key: 'draws_on', flag: '--draws-on', what: 'what it draws on', none: 'nothing|none', hint: "<id or feature it builds on or repairs>, or 'nothing: <why do it now>'" },
  { key: 'leaves_behind', flag: '--leaves', what: 'what it leaves behind', none: 'one[- ]?off|nothing|none', hint: "<queued ids that will use it>, or 'one-off: <what a customer gains by it alone>'" },
  { key: 'reaches', flag: '--reaches', what: 'how it reaches a customer', none: 'nobody|no[- ]?one|none|nothing|nowhere|never|not|no (?:customer|user)s?|internal|no', hint: "<where its use will be seen>, or 'ask <whom>', or 'nobody: <why not yet>'" },
];
const isBug = (b) => b.type === 'bug' || (b.labels || []).includes('bug');
// b.size: the story file's, for an item made by hand that has no size label
const isSmall = (b) => { const l = (b.labels || []).filter((x) => /^size-/.test(x)); return l.length ? l.includes('size-S') : /^s$/i.test(b.size || ''); };
// a small bug leaves nothing behind but the repair
const asksOf = (b) => ASKS.filter((a) => a.key !== 'leaves_behind' || !isBug(b) || !isSmall(b));
const answersOf = (b) => { const a = ((b && b.metadata) || {}).answers; return a && typeof a === 'object' && !Array.isArray(a) ? a : {}; };
// An item is asked once, before it is first made ready; what was made ready earlier or is under way goes on
const asked = (b) => !['in_progress', 'closed'].includes(b.status) && !(b.metadata || {}).ready_hash && !G.stateOf(b);

// ---- words ----
const FILLER = /\b(?:n\s*\/\s*a|not applicable|none|nothing|nobody|no|yet|tbd|tba|todo|to do|to be (?:decided|defined|determined)|unknown|later|same as above|as above|see (?:above|bead|story)|placeholder|test|ask|x+|lorem ipsum)\b/giu;
// a hint left as printed (<...>), or a TBD in it, says nothing
const says = (t) => !/<[^>]+>|\btb[da]\b/i.test(t) && new Set(String(t || '').replace(FILLER, ' ').toLowerCase().match(/[\p{L}\p{N}]/gu)).size > 1;
// what a customer would not say: an id, a file, a flag, code
const JARGON = /`|https?:|(?:^|\s)--?[a-z]|\b(?:dec|ev|in|rv|a3|q)-[\w-]*\d|\b[\w-]+\.(?:js|ts|tsx|jsx|py|go|rs|rb|java|cs|md|json|ya?ml|sh|sql)\b|\b[\w.-]+\/[\w./-]+\.\w+|\b(?:FR|NFR|PR|ADR)-?\d+|\w_\w|\w\(\)|[a-z]:[a-z]|\b(?=\d*[a-f])(?=[a-f]*\d)[0-9a-f]{7,40}\b/;
const jargon = (t) => JARGON.test(t);

// 'or-52 (recipe scaling), shopping-list' -> [{ ref, words }]
const refsOf = (t) => String(t || '').split(/,(?![^(]*\))/).map((x) => /^\s*(.*?)\s*(?:\(([^)]*)\))?\s*$/s.exec(x)).map((m) => ({ ref: m[1], words: (m[2] || '').trim() })).filter((r) => r.ref);
// Only the team, or only later: no customer yet
const NOT_YET = /\b(?:only|just) (?:for )?(?:the |our )?(?:team|staff|developers?|engineers?|us)\b|\b(?:team|staff|developers?|engineers?) only\b|^\W*(?:in |with |after )?(?:the |a )?(?:(?:next|later|future) (?:release|version|sprint|wave|week|month|quarter|year)|later\b)/i;
// Words for a use nobody sees. A word rule: it takes some answers that do name a place for one that names none, and the owner is then asked
const UNSEEN = /^\W*(?:nobody|no[- ]?one|none|nothing|nowhere|never|not|internal|no (?:customer|user|visible)s?)\b(?!-| (?:has|have|needs?) to\b)|^\W*(?:we (?:will )?)?ask\W+(?:nobody|no[- ]?one|none)\b|\b(?:not|never|cannot|\w+n['’]t)\b(?!-).*\b(?:see|seen?|sees|notice|reach|reaches|visible|shown|use)\b|\binvisible\b|\b(?:without|no) (?:any )?(?:visible|customer)\b/i;
// The reason in an answer that says there is none ('nobody yet, <why>'), all of it when it says so in other words, else null
function without(ask, t) {
  const m = new RegExp(`^["'\\s]*(?:${ask.none})(?![\\p{L}\\p{N}_])(?:\\s+yet\\b)?(.*)$`, 'isu').exec(String(t || ''));
  const mark = m && /^\s*(?:[:,;.–—]|-+(?=\s|$))\s*|^\s*$/.exec(m[1]);
  if (mark) return m[1].slice(mark[0].length).trim();
  return (ask.key === 'reaches' ? NOT_YET.test(t) || UNSEEN.test(t) : m) ? String(t).trim() : null;
}
const isDone = (b) => Boolean(b && (b.status === 'closed' || G.stateOf(b)));

// What is wrong with one answer, or null. ctx: beadOf(id) and featureOf(name) say what exists; left out, only the words
// are read. fresh: the answer is being given now, so later work it names must still be queued.
function problem(ask, text, bead, { beadOf, featureOf, fresh } = {}) {
  if (typeof text !== 'string' || !text.trim()) return 'missing';
  const why = without(ask, text);
  if (!says(why === null ? text : why)) return `"${text.trim().slice(0, 40)}" ${why === '' ? 'gives no reason' : 'says nothing'}`;
  if (why !== null || ask.key === 'reaches') return null;
  for (const { ref } of refsOf(text)) {
    if (ref === bead.id) return 'names the item itself';
    if (!beadOf) continue;
    const b = beadOf(ref);
    if (ask.key === 'draws_on' ? !b && !featureOf(ref) : !b) return `"${ref}" is not an item${ask.key === 'draws_on' ? ' or a feature' : ''} that exists`;
    if (fresh && ask.key === 'leaves_behind' && isDone(b)) return `${ref} is not queued: it is done`;
  }
  return null;
}

const titleOf = (b) => String(b.title || '').replace(/^(?:\s*\[[^\]]*\]\s*)+/, '').replace(/\.\s*$/, '').trim();
const nameOf = (b) => answersOf(b).name || titleOf(b);
// the name the owner reads: a technical title is never shown
const plainName = (b) => (jargon(nameOf(b)) ? 'A technical change' : nameOf(b));

// The names of several items the owner reads together: two that read the same are numbered. Map id -> name
function plainNames(items) {
  const all = items.map(plainName);
  return new Map(items.map((b, i) => [b.id, all.filter((n) => n === all[i]).length > 1 ? `${all[i]} (${all.slice(0, i + 1).filter((n) => n === all[i]).length})` : all[i]]));
}

// Everything an item still lacks: [{ ask, why }]; its own name last, when the owner could not read it.
function lacks(bead, ctx = {}) {
  const a = answersOf(bead);
  const out = asksOf(bead).map((ask) => ({ ask, why: problem(ask, a[ask.key], bead, ctx) })).filter((x) => x.why);
  if (jargon(nameOf(bead)) || !says(nameOf(bead))) out.push({ ask: { key: 'name', flag: '--name', what: 'its name in plain words', hint: '<what it is, as a customer says it>' }, why: 'the owner reads it: no file names or code' });
  return out;
}
// Work of a team that is no change to a product, or is built already
const NO_CHANGE = ['spike', 'phase-review', 'drift', 'docs', 'reality-check', 'decision', ...Object.values(G.STATE)];
// The command that answers for an item nothing else asks, or null: it has no story file, so it is never made ready. A bug starts at once.
function unasked(b) {
  if (!asked(b) || (b.metadata || {}).story_file || isBug(b) || ['epic', 'decision'].includes(b.type) || (b.labels || []).some((l) => NO_CHANGE.includes(l))) return null;
  const left = lacks(b);
  return unanswered(left) ? supply(b.id, left) : null;
}
const unanswered = (missing) => missing.some((m) => m.ask.key !== 'name'); // more than a plain name
const supply = (id, missing) => `ready.js ${id} ${missing.map((m) => `${m.ask.flag} "${m.ask.hint}"`).join(' ')}`;
const lackText = (missing) => missing.map((m) => `${m.ask.what}: ${m.why}`).join('; ');

const reachesCustomer = (b) => { const t = answersOf(b).reaches; return !problem(ASKS[2], t, b) && without(ASKS[2], t) === null; };
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);
// What the owner reads of one item, from its answers. An id in the words becomes that item's name.
function sentence(bead, { beadOf, featureOf }, name = plainName(bead)) {
  const a = answersOf(bead);
  if (unanswered(lacks(bead))) return `${name}: no reason is recorded for this one.`;
  const called = (b) => (jargon(nameOf(b)) ? 'other work' : `"${nameOf(b)}"`);
  const words = (t) => t.trim().replace(/[.\s]+$/, '').replace(/\b(?:dec|ev|rv|a3)-[\w-]*\d/g, 'our notes').replace(/[\w-]+(?:\.\w+)*/g, (w) => { const b = beadOf(w); return b ? called(b) : w; });
  const names = (refs, other) => list([...new Set(refs.map(({ ref, words: w }) => { const b = beadOf(ref); const n = w || (b ? nameOf(b) : featureOf(ref)) || ''; return `${!n || jargon(n) ? other : `"${n}"`}${other === 'earlier work' && b && !isBug(bead) && !(isDone(b) && G.stateOf(b) !== 'cut') ? ' (not built yet)' : ''}`; }))]);
  const parts = asksOf(bead).filter((x) => x.key !== 'reaches').map((ask) => {
    const why = without(ask, a[ask.key]);
    if (ask.key === 'draws_on') return why === null ? `it ${isBug(bead) ? 'repairs' : 'builds on'} ${names(refsOf(a.draws_on), 'earlier work')}` : `it ${isBug(bead) ? 'repairs a fault' : 'is new'} (${words(why)})`;
    const next = why === null ? refsOf(a.leaves_behind).filter((r) => !isDone(beadOf(r.ref))) : [];
    return why !== null ? `worth doing by itself: ${words(why)}` : next.length ? `${names(next, 'later work')} will use it` : null;
  }).filter(Boolean);
  const none = without(ASKS[2], a.reaches);
  const whom = /^\s*(?:we (?:will )?)?ask(?:ing)?:?\s+(.+)$/is.exec(a.reaches);
  const all = none !== null && none === a.reaches.trim() && !NOT_YET.test(none);
  const seen = all ? words(none).replace(/^./u, (c) => c.toUpperCase()) : none !== null ? `No customer will see it yet: ${words(none)}` : whom ? `We will ask: ${words(whom[1])}` : `Seen in: ${words(a.reaches.replace(/^\s*(?:in|on|at)\s+/i, ''))}`;
  return `${name}: ${parts.join('; ')}. ${seen}.`;
}

// [draws, leaves, reaches], compared in that order by lib/waves.js rank, with the reasons. known(id): a bead or null.
function worth(bead, known, built) {
  const a = answersOf(bead);
  const [draws, leaves] = ASKS;
  const refs = (ask) => (problem(ask, a[ask.key], bead) || without(ask, a[ask.key]) !== null ? [] : refsOf(a[ask.key]).map((r) => r.ref));
  const reasons = [];
  const on = refs(draws);
  const there = on.some((id) => { const b = known(id); return !b || built(b); }); // what is not built yet is no investment to draw on
  if (on.length) reasons.push(`draws on ${on.join(', ')}${there ? '' : ' (not built yet)'}`);
  const next = refs(leaves).filter((id) => { const b = known(id); return !isDone(b) && !(b && b.status === 'deferred'); });
  const alone = !next.length && !problem(leaves, a.leaves_behind, bead);
  if (next.length) reasons.push(`${next.join(', ')} will use it`); else if (alone) reasons.push('one-off');
  const spared = !asksOf(bead).includes(leaves) && !unanswered(lacks(bead)); // a small bug is not asked, and scores as a one-off
  const seen = reachesCustomer(bead);
  if (seen) reasons.push('reaches a customer');
  return { order: [there ? 2 : 0, next.length ? 2 : Number(alone || spared), Number(seen)], reasons };
}

module.exports = { isBug, ASKS, NO_CHANGE, says, jargon, answersOf, asked, problem, lacks, unanswered, unasked, supply, lackText, reachesCustomer, sentence, plainNames, technical: (b) => jargon(nameOf(b)), worth };
