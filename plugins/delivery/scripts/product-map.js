#!/usr/bin/env node
// scripts/product-map.js — the page that says what the product does for its owner (lib/owner-map.js).
//   product-map.js check                        read only: what the Product Manager has to settle; exit 1 when anything
//   product-map.js apply                        bring State, Since and Proof up to date, as a merge and a deploy do
//   product-map.js none <item> --why '<reason>'  the item changes nothing a customer sees: not asked about again
//   product-map.js settle <item> | text         the records' state from then on for the item's rows, whose Note has
//                                               been read, or that it is no ask or no part of one; `text`: the text around the tables has been read
// none and settle are the Product Manager's.
const M = require('./lib/owner-map.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = "usage: product-map.js check | apply | none <item> --why '<reason>' | settle <item>|text [--project <root>]";

// one line for each ask to settle ("You asked, not working yet")
const ASK = {
  'no item': () => 'it names no item: give the ask an item of its own and name it first in the row\'s <!-- items: --> comment',
  'not in the tracker': (x) => `${x.id} is not in the tracker: name the ask's own item first in the row's <!-- items: --> comment`,
  shared: (x) => `${x.id} stands for another ask too: give each its own item`,
  works: (x) => `${x.id} is checked: move the row up to what the owner has`,
  'in both': (x) => `${x.id} is checked and stands in what the owner has: take it out of this part`,
  'no record': (x) => `${x.id} is ${x.how} and nothing says why: add the plan or the owner's decision to the row's comment (; later=<plan or dec-...>)`,
  'not found': (x) => `${x.later}, which it is ${x.how} by, was not found here: name the plan's folder or the owner's decision`,
};
const LINE = {
  heading: (x) => `the part for what was asked stands under ${x.title ? `"${x.title}"` : 'no heading'}: make it exactly "## ${M.ASKS}"`,
  split: (x) => `${M.ASKS}: line ${x.line} goes on with the table after an empty line: take the empty line out`,
  piece: (x) => `${M.ASKS}: "${x.words}": ${x.id} was taken out of its row and is not proven: put it back, or, when it is no part of this ask, product-map.js settle ${x.id}`,
  day: (x) => `${M.ASKS}: "${x.words}": ${x.odd ? `Asked says "${x.odd}"` : 'what stood under Asked is in the Note'}: write the day as YYYY-MM-DD, not after its item's and not to come${x.id ? `, or product-map.js settle ${x.id}` : ''}`,
};
const askLine = (x) => (LINE[x.kind] ? LINE[x.kind](x) : x.kind === 'removed' ? `${x.id} ${x.words}: its row was taken out of "${M.ASKS}" with no proof that it works: put it back, or, when the row now names the right item or this was no ask, product-map.js settle ${x.id}` : `${M.ASKS}: "${x.words}": ${ASK[x.kind](x)}`);

const said = (n) => [
  ...n.asks.map(askLine),
  ...n.unnamed.map((b) => `${b.id} ${b.title}: shipped, and no row of what the owner has names it: add it to a row's <!-- items: --> comment, or product-map.js none ${b.id} --why '<reason>'`),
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
    return out.length ? { code: 1, out: lines(out) } : { code: 0, out: lines(['nothing needs the Product Manager.']) };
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
