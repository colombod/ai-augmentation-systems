// scripts/lib/compounding.js — why an item is worth doing now: what it draws on, what it leaves behind, how it reaches a
// customer. Three answers in the bead's own metadata (`answers`), written by `ready.js <bead> --draws-on ... --leaves ...
// --reaches ...`, ranked with by lib/waves.js, and asked of every item when a sprint is declared (`ready.js --sprint`).
// The owner chooses work that capitalises on earlier investment; size only breaks ties.
// A tool can check that what an answer names exists and that it says something, never that it is wise.
const fs = require('fs');
const G = require('./gates.js');

const ASKS = [
  { key: 'draws_on', flag: '--draws-on', what: 'what it draws on', none: 'nothing', hint: "<id or feature it builds on or puts in use>, or 'nothing: <why start something new>'" },
  { key: 'leaves_behind', flag: '--leaves', what: 'what it leaves behind', none: 'one-off', hint: "<queued ids that will use it>, or 'one-off: <what a customer gains by it alone>'" },
  { key: 'reaches', flag: '--reaches', what: 'how it reaches a customer', none: 'nobody', hint: "<where its use will be seen, or whom to ask>, or 'nobody: <why not yet>'" },
];
const MAX = 200; // characters of one answer's words: the owner reads them on a phone
const LETTERS = 10; // fewer letters than this say nothing

const isBug = (b) => b.type === 'bug' || (b.labels || []).includes('bug');
// a small bug leaves nothing behind but the repair
const asksOf = (b) => (isBug(b) && (b.labels || []).includes('size-S') ? ASKS.filter((a) => a.key !== 'leaves_behind') : ASKS);
const answersOf = (b) => { const a = ((b && b.metadata) || {}).answers; return a && typeof a === 'object' && !Array.isArray(a) ? a : {}; };

// ---- words ----
const FILLER = /<[^>]*>|\b(?:n\s*\/\s*a|not applicable|none|nothing|nobody|no|tbd|tba|todo|to do|to be (?:decided|defined|determined)|unknown|later|same as above|as above|see (?:above|bead|story)|placeholder|test|xxx+|lorem ipsum)\b/giu;
const said = (t) => String(t || '').replace(FILLER, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// a letter of a script that writes a word in one or two of them counts for three
const letters = (t) => (t.match(/\p{L}/gu) || []).length + 2 * (t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
const says = (t) => letters(said(t)) >= LETTERS && new Set(said(t).toLowerCase().replace(/ /g, '')).size > 3;
// what a customer would not say: an id, a file, a flag, code
const JARGON = /`|https?:|(?:^|\s)--?[a-z]|\b(?:dec|ev|in|rv|a3|q)-[\w-]*\d|\b[\w-]+\.(?:js|ts|tsx|jsx|py|go|rs|rb|java|cs|md|json|ya?ml|sh|sql)\b|\b[\w.-]+\/[\w./-]+\.\w+|\b(?:FR|NFR|PR|ADR)-?\d+|\w_\w|\w\(\)|[a-z]:[a-z]|\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/;
const jargon = (t, ids = []) => JARGON.test(t) || ids.some((id) => String(t).split(/[^\w.-]+/).some((w) => w.replace(/\.+$/, '') === id));

// 'or-52 (recipe scaling), shopping-list' -> [{ ref, words }]
const refsOf = (t) => String(t || '').split(/,(?![^(]*\))/).map((x) => /^\s*(.*?)\s*(?:\(([^)]*)\))?\s*$/s.exec(x)).map((m) => ({ ref: m[1], words: (m[2] || '').trim() })).filter((r) => r.ref);
// an answer that says there is none, with its reason: 'one-off: <why>'
const without = (ask, t) => { const m = new RegExp(`^\\s*${ask.none}\\s*(?::|$)\\s*(.*)$`, 'is').exec(String(t || '')); return m ? m[1].trim() : null; };

// What is wrong with one answer, or null. ctx: beadOf(id) and featureOf(name) say what exists; left out, only the words are read.
function problem(ask, text, bead, { beadOf, featureOf, ids } = {}) {
  if (typeof text !== 'string' || !text.trim()) return 'missing';
  const why = without(ask, text);
  if (why !== null || ask.key === 'reaches') {
    const words = why === null ? text : why;
    if (!says(words)) return `"${text.trim().slice(0, 40)}" does not say anything`;
    if (words.length > MAX) return `longer than ${MAX} characters`;
    return jargon(words, ids) ? 'the owner reads it: no ids, file names or code' : null;
  }
  const refs = refsOf(text);
  if (!refs.length) return 'missing';
  for (const { ref, words } of refs) {
    if (ref === bead.id) return 'names the item itself';
    if (words && jargon(words, ids)) return `the words for ${ref} are read by the owner: no ids, file names or code`;
    if (!beadOf) { if (!said(ref)) return `"${ref}" names nothing`; continue; }
    const b = beadOf(ref);
    if (ask.key === 'draws_on') {
      if (b ? G.stateOf(b) === 'cut' : !featureOf(ref)) return b ? `${ref} was cut` : `"${ref}" is neither an item nor a feature that exists`;
    } else if (!b) return `"${ref}" is not an item that exists`;
    else if (b.status === 'closed' || G.stateOf(b)) return `${ref} is not queued: it is done`;
    const plain = words || (b ? titleOf(b) : featureOf(ref));
    if (jargon(plain, ids)) return `${ref} needs plain words for the owner: ${ref} (<what it is, as a customer says it>)`;
  }
  return null;
}

const titleOf = (b) => String(b.title || '').replace(/^(?:\s*\[[^\]]*\]\s*)+/, '').replace(/\.\s*$/, '').trim();
const nameOf = (b) => answersOf(b).name || titleOf(b);

// Everything an item still lacks: [{ ask, why }]; the item's own name last, when the owner could not read it.
function lacks(bead, ctx = {}) {
  const a = answersOf(bead);
  const out = asksOf(bead).map((ask) => ({ ask, why: problem(ask, a[ask.key], bead, ctx) })).filter((x) => x.why);
  if (ctx.beadOf && (jargon(nameOf(bead), ctx.ids) || !nameOf(bead))) out.push({ ask: { key: 'name', flag: '--name', what: 'its name in plain words', hint: '<what it is, as a customer says it>' }, why: 'the owner reads it: no ids, file names or code' });
  return out;
}
const supply = (id, missing) => `ready.js ${id} ${missing.map((m) => `${m.ask.flag} "${m.ask.hint}"`).join(' ')}`;
const lackText = (missing) => missing.map((m) => `${m.ask.what}: ${m.why}`).join('; ');

// The same words given for two items answer for neither: [{ ask, why }] per bead id.
function copied(beads) {
  const seen = new Map();
  const out = new Map();
  for (const b of beads) for (const ask of asksOf(b)) {
    const text = answersOf(b)[ask.key];
    const why = without(ask, text);
    if (why === null && ask.key !== 'reaches') continue; // two items may draw on the same thing
    const k = said(why === null ? text : why).toLowerCase();
    if (!k) continue;
    if (seen.has(k) && seen.get(k) !== b) out.set(b.id, [...(out.get(b.id) || []), { ask, why: `the same words as for ${seen.get(k).id}; say what is true of this one` }]);
    else seen.set(k, b);
  }
  return out;
}

const reachesCustomer = (b) => { const t = answersOf(b).reaches; return Boolean(says(t)) && without(ASKS[2], t) === null; };
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);
// One sentence for the owner, from the three answers
function sentence(bead, { beadOf, featureOf }) {
  const a = answersOf(bead);
  const names = (t) => list(refsOf(t).map(({ ref, words }) => { const b = beadOf(ref); const w = words || (b ? nameOf(b) : featureOf(ref)); return `"${w}"`; }));
  const end = (t) => String(t).trim().replace(/[.\s]+$/, '');
  const part = asksOf(bead).map((ask) => {
    const why = without(ask, a[ask.key]);
    if (ask.key === 'draws_on') return why === null ? `it builds on ${names(a.draws_on)}` : `it starts something new (${end(why)})`;
    if (ask.key === 'leaves_behind') return why === null ? `${names(a.leaves_behind)} will use it` : `it is worth doing by itself (${end(why)})`;
    return why === null ? `this is how we will see customers use it: ${end(a.reaches)}` : `no customer sees it yet (${end(why)})`;
  });
  return `${nameOf(bead)}: ${list(part)}.`;
}

// [draws, leaves, reaches], compared in that order by lib/waves.js rank, with the reasons. known(id): a story bead or null.
function worth(bead, known, built) {
  const a = answersOf(bead);
  const ok = (ask) => !problem(ask, a[ask.key], bead);
  const [draws, leaves] = ASKS;
  const reasons = [];
  let d = 0; let l = 0;
  if (ok(draws) && without(draws, a.draws_on) === null) {
    const there = refsOf(a.draws_on).filter((r) => { const b = known(r.ref); return !b || built(b); });
    d = there.length ? 2 : 1; // what is not built yet is no investment to draw on
    reasons.push(`draws on ${refsOf(a.draws_on).map((r) => r.ref).join(', ')}${there.length ? '' : ' (not built yet)'}`);
  }
  if (ok(leaves)) {
    const one = without(leaves, a.leaves_behind);
    l = one === null ? 2 : 1;
    reasons.push(one === null ? `${refsOf(a.leaves_behind).map((r) => r.ref).join(', ')} will use it` : 'one-off');
  }
  const r = reachesCustomer(bead) ? 1 : 0;
  if (r) reasons.push('reaches a customer');
  return { order: [d, l, r], reasons };
}

// ---- the sprint package: `.delivery/sprints/<n>-<slug>.md` ----
const PACKAGE = /(?:^|\/)\.delivery\/sprints\/\d+-(?!realign\.md$)(?!.*-review\.md$)[^/]+\.md$/;
const MARK = /<!-- delivery:declared ([0-9a-f]{12}) -->[\s\S]*?<!-- \/delivery:declared -->\n?/;
// the rows of the package's Scope table: [[cell]], the "Depends on" column left out
function scopeRows(text) {
  const sec = /^##\s+Scope\b.*$([\s\S]*?)(?=^##\s|^\*\*Deliberately excluded|(?![\s\S]))/im.exec(String(text || '').replace(/<!--[\s\S]*?-->/g, ''));
  const rows = (sec ? sec[1] : '').split('\n').filter((l) => /^\s*\|/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const skip = (rows[0] || []).findIndex((c) => /depend/i.test(c));
  return rows.slice(1).map((r) => r.filter((c, i) => i !== skip)).filter((r) => !r.every((c) => /^:?-*:?$/.test(c)));
}
const scopeHash = (text) => require('crypto').createHash('sha256').update(JSON.stringify(scopeRows(text))).digest('hex').slice(0, 12);
const declared = (text) => { const m = MARK.exec(String(text || '')); return Boolean(m && m[1] === scopeHash(text)); };
function declare(file, lines) {
  const text = fs.readFileSync(file, 'utf8');
  const block = `<!-- delivery:declared ${scopeHash(text)} -->\n${lines.join('\n')}\n<!-- /delivery:declared -->\n`;
  fs.writeFileSync(file, MARK.test(text) ? text.replace(MARK, () => block) : `${text.trimEnd()}\n\n## Declared\n\n${block}`);
}

module.exports = { ASKS, asksOf, answersOf, problem, lacks, supply, lackText, copied, reachesCustomer, sentence, nameOf, worth, PACKAGE, scopeRows, declared, declare };
