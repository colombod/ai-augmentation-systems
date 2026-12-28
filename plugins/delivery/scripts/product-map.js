#!/usr/bin/env node
// scripts/product-map.js — the page that says what the product does for its owner (lib/owner-map.js).
//   product-map.js check                        read only: what the Product Manager has to settle; exit 1 when anything
//   product-map.js apply                        bring State, Since and Proof up to date, as a merge and a deploy do
//   product-map.js none <item> --why '<reason>'  the item changes nothing a customer sees: not asked about again
//   product-map.js settle <item> | text         the records' state from then on for the item's rows, whose Note has
//                                               been read; `text`: the text around the tables has been read
//   product-map.js settle <item>                an ask whose row is gone was a mistake: no words of the owner's were ever
//                                               behind it
// none and settle are the Product Manager's.
const M = require('./lib/owner-map.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = "usage: product-map.js check | apply | none <item> --why '<reason>' | settle <item>|text [--project <root>]";

// one line for each ask to settle ("You asked, not working yet")
const SRC = '; src=dec-..., or ; src=issue-<n> for a public issue the owner opened';
const ASK = {
  'no source': () => `its row names none of the owner's words behind it: add them to its comment (${SRC}); with none it is no ask, and belongs under what is planned`,
  'bad source': (x) => `its source ${x.name} does not hold (${x.why || 'it is no record and no issue'}): name the owner's words behind it (${SRC}); with none it belongs under what is planned`,
  planned: (x) => `it stands under what is planned too (line ${x.lines.join(', ')}): leave it in one of the two`,
  'not in the tracker': (x) => `${x.id} is not in the tracker: name the ask's own item first in the row's <!-- items: --> comment`,
  shared: (x) => `${x.id} stands for another ask too: give each its own item`,
  works: (x) => `${x.id} and every piece are proven: move the row up to what the owner has, once you have looked that nothing is still to be switched on, which no record says`,
  'in both': (x) => `${x.id} is proven and stands in what the owner has: take it out of this part`,
  'no record': (x) => `${x.id} is cut and no word of the owner's says so: cut it on their record (evidence.js cut), or open it again`,
  'no plan': (x) => `${x.later}, which it is put off by, was not found here: name the plan's folder or the owner's decision`,
  'not your word': (x) => `${x.later} is no word of the owner's that holds (${x.why}): name the record that is, or the plan's folder`,
  'not dropped': (x) => `${x.later} does not take it back (${x.why || 'only a record of the owner\'s words does'}): it stays among the asks`,
  piece: (x) => `${x.id} was taken out of its row and is not proven: put it back; it leaves only with its own proof, or cut on the owner's record (evidence.js cut)`,
  'cut piece': (x) => `${x.id} is cut on ${x.later}, which takes nothing away (${x.why}): cut it on another word of the owner's about it, or open it again`,
  'source elsewhere': (x) => `its source ${x.name} does not name it: ${x.why}`,
  'unread issue': (x) => `nobody has said that they read ${x.name}: look that it exists and was opened from the owner's account, and add the day to the row's comment (; read=YYYY-MM-DD)`,
  file: (x) => `${x.criteria} of ${x.id} passed only by reading a file, which is no look at the product: have it checked where the owner would see it; where the text itself is what was asked for, the row stays, and that is for you to settle with the owner`,
  tests: (x) => `${x.criteria} of ${x.id} passed only in a test run, which is no look at the product: have it checked where the owner would see it`,
  untold: (x) => `of ${x.id}, ${x.missing.join('; ')}: have it checked where the owner would see it, by a command that asks the product, with its output kept`,
  'has it too': (x) => `it stands in what the owner has too (${x.features.map((f) => `"${f}"`).join(', ')}), and is not proven: leave it in one of the two, here until it is`,
  day: (x) => `${x.odd ? `Asked says "${x.odd}"` : 'what stood under Asked is in the Note'}: write the day as YYYY-MM-DD, not after the owner's words or its item and not to come${x.id ? `, or product-map.js settle ${x.id}` : ''}`,
  'no day': () => 'nothing says when it was asked: write the day under Asked as YYYY-MM-DD',
  'label on a piece': (x) => `${x.id} is a piece of it and carries the label ${M.LABEL}: that is for the ask's own item, the first in the row's comment`,
};
const LINE = {
  heading: (x) => `the part for what was asked stands under ${x.title ? `"${x.title}"` : 'no heading'}: make it exactly "## ${M.ASKS}"`,
  split: (x) => `${M.ASKS}: line ${x.line} goes on with the table after an empty line: take the empty line out`,
  removed: (x) => `${x.id} ${x.words}: its row was taken out of "${M.ASKS}" with no proof that it works: put it back; it leaves only with its proof, or on the owner's own record about it; where it never had the owner's words behind it, product-map.js settle ${x.id}`,
  'no row': (x) => `${x.id} ${x.words}: it carries the label ${M.LABEL} and no row of "${M.ASKS}" names it first: give it a row`,
};
const askLine = (x) => (LINE[x.kind] ? LINE[x.kind](x) : `${M.ASKS}: "${x.words}": ${ASK[x.kind](x)}`);
// what check adds and nobody has to settle: what it could not look at
const NOTE = {
  unread: (x) => `"${x.words}": ${x.name} was not checked: ${x.why}`,
  issue: (x) => `"${x.words}": its source ${x.name} is as written: somebody read it on ${x.on}, and no record here says more`,
  about: (x) => `"${x.words}": it has no item, so whether its source ${x.name}, which is about ${x.about.join(', ') || 'no item'}, is about it was not checked`,
  'by words': (x) => `"${x.words}": ${x.name} counts by its words, which ${x.id} holds; it was recorded for ${x.about.join(', ') || 'no item'}`,
  older: (x) => `"${x.words}": ${x.id} was made on ${x.made}, before the owner's words of ${x.on}: look for earlier words`,
  'no item': (x) => `"${x.words}": it has no item yet`,
  proof: (x) => `"${x.words}": what the passes of ${x.id} lack to count: ${x.missing.join('; ')}`,
  blind: () => `an ask that never got an item or a row cannot be found by this check: it sees the rows of the page and the items labelled ${M.LABEL}, and no more`,
};
const noteLine = (x) => `${M.ASKS}: ${NOTE[x.kind](x)}.`;

const said = (n) => [
  ...n.asks.map(askLine),
  ...n.unnamed.map((b) => `${b.id} ${b.title}: shipped, and no row of what the owner has names it: add it to a row's <!-- items: --> comment, or product-map.js none ${b.id} --why '<reason>'`),
  ...n.planned.map((x) => `"${x.feature}" (planned): ${{ cut: 'every item of this row is cut', same: 'it is built, but what the owner has holds a row with the same Feature', column: `it is built, but the first table has no ${(x.lost || []).join(', ')} column for its words` }[x.why]} (${x.items.join(', ')})`),
  ...(n.damaged ? [`no planned row is moved: ${n.damaged}`] : []),
  ...n.cut.map((x) => `"${x.feature}": every item of this row is cut (${x.items.join(', ')}): take the row out, or name what stands in its place`),
  ...n.since.map((d) => `"${d.feature}": Since says ${d.page}, the records say ${d.records} (${d.items.join(', ')}): left as it is until product-map.js settle ${d.items[0]}`),
  ...n.differs.map((d) => `"${d.feature}": the page says ${d.page}, the records say ${d.records} (${d.items.join(', ')}): the row is left alone until product-map.js settle ${d.items[0]}`),
  ...n.notes.map((x) => `"${x.feature}": its state changed beside the Note "${x.note}": change the Note, or product-map.js settle ${x.items[0]}`),
  ...n.unread.map((x) => `"${x.feature}": no mark on ${x.items.join(', ')}, so the row is left as it is`),
  ...(n.around ? ['read the text around the tables, which may say what runs: change it, or product-map.js settle text'] : []),
];
const lines = (list) => list.map((l) => `product map: ${l}`).join('\n');

function main(argv, { cwd = process.cwd(), env = process.env, bd, who: given, now, verifyRecord } = {}) {
  const args = argv.slice();
  const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const project = flag('--project');
  const why = flag('--why');
  const [cmd, id] = args;
  const takes = { check: 1, apply: 1, none: 2, settle: 2 }[cmd];
  if (args.length !== takes || (cmd === 'none' && !String(why || '').trim())) return { code: 2, out: USAGE };
  const who = given || whoAmI({ cwd, env, project });
  if (!who.root) return { code: 2, out: 'product-map.js: no project found; pass --project <root>' };
  const o = { bd, team: who.team, env, now, verifyRecord };
  const no = (text) => ({ code: 1, out: `product-map.js: ${text}` });
  const noPage = { code: 1, out: lines([`there is no page (${M.PAGE}), so nothing is written.`]) };
  if (cmd === 'check') {
    const r = M.look(who.root, o);
    if (r.none) return noPage;
    const out = [...(r.why ? [`not brought up to date: ${r.why}`] : []), ...(r.named ? said(r.named) : [])];
    const notes = r.named ? r.named.askNotes.map(noteLine) : [];
    return out.length ? { code: 1, out: lines([...out, ...notes]) } : { code: 0, out: lines(['nothing needs the Product Manager.', ...notes]) };
  }
  if (cmd !== 'apply' && who.roleId !== 'product-manager') return no(`${cmd} is the Product Manager's; message the Product Manager.`);
  if (cmd === 'none') {
    const B = require('./lib/bd.js');
    const store = bd || B.makeBd({ cwd: who.root });
    const found = B.lookupBead(store, id);
    if (!found.bead) return no(B.lookupProblem(id, found));
    store.update(id, { metadata: { ...(found.bead.metadata || {}), [M.NOTHING]: why.trim() } });
    return { code: 0, out: lines([`${id} is marked as nothing a customer sees.`]) };
  }
  const r = M.update(who.root, { ...o, ...(cmd === 'settle' ? { settle: id } : {}) });
  if (r.none) return noPage;
  if (!r.ok) return r.unknown ? no(r.why) : { code: 1, out: M.said(r).join('\n') };
  if (cmd === 'settle') return { code: 0, out: lines([`${id} is settled.`]) };
  return { code: 0, out: lines([r.changed ? 'brought up to date' : 'it was already up to date', ...(r.named ? said(r.named) : [])]) };
}

module.exports = { main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `product-map.js: ${err.message}\n${USAGE}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
