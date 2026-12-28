#!/usr/bin/env node
// scripts/trace.js — every requirement of the product's plans, followed to its proof or shown as not built (lib/trace.js).
//   trace.js requirements [--initiative <name>] [--json]   one answer for each requirement, with the links it was read from
//   trace.js check [--initiative <name>] [--json]          exit 1 when a story names a requirement that is not there, a
//                                                          plan defines an id twice, or an item is closed with no proof
// Options: --project <root>; --items <file>, the output of `bd list --all --limit 0 --json` in place of asking the tracker.
// Read only: nothing is written and nothing is fetched. Exit 2: the plans or the tracker could not be read.
const fs = require('fs');
const T = require('./lib/trace.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = 'usage: trace.js requirements | check [--initiative <name>] [--json] [--project <root>] [--items <file>]';

const inPoints = (n) => (n ? ` (${n} written in several points, and whether the stories cover them all is not recorded)` : '');
const totals = (t) => T.ANSWERS.filter((a) => t[a]).map((a) => `${t[a]} ${a}${a === 'proven' ? inPoints(t.provenInPoints) : ''}`).join(', ') || 'none';
const short = (sha) => String(sha).slice(0, 12);
function pieceText(p) {
  const out = [p.story ? `story ${p.story}` : null, p.item ? `item ${p.item}` : null].filter(Boolean);
  if (p.merge) out.push(p.merge.commit ? `merge ${short(p.merge.commit)}${p.merge.pr ? ` (PR ${p.merge.pr})` : ''}` : `merged${p.merge.pr ? ` in PR ${p.merge.pr}` : ''}, its commit not recorded`);
  if (p.deploy) out.push(`live at ${short(p.deploy.commit)}`);
  if (p.far === 'proven') out.push(`proof ${p.proof.rows.join(', ')} (${p.proof.passed} of ${p.proof.total} criteria${p.proof.waived ? `, ${p.proof.waived} waived` : ''})`);
  return `    ${p.far}: ${out.join(' -> ')}${p.missing ? ` -> missing: ${p.missing}` : ''}${p.waits ? `; ${p.waits}` : ''}`;
}
function requirementText(r) {
  const out = [`  ${r.id}  ${r.answer}  ${r.text.length > 110 ? `${r.text.slice(0, 107)}...` : r.text}  [${r.at.split('/').pop()}]`];
  if (r.dropped) out.push(`    the plan says it is not done: ${r.dropped}`);
  if (!r.pieces.length && r.missing) out.push(`    missing: ${r.missing}`);
  out.push(...r.pieces.map(pieceText));
  if (r.points && r.answer === 'proven') out.push(`    the plan lists ${r.points} points under it; which of them the stories cover is not recorded`);
  if (r.mentioned && !r.pieces.length) out.push(`    written in passing, not named, in ${r.mentioned.map((m) => m.split('/').pop()).join(', ')}`);
  return out;
}
const where = (t) => `read at ${t.commit ? `commit ${short(t.commit)}` : 'no commit'}${t.changed.length ? `, with ${t.changed.length} plan and story files changed since` : ''}; records ${t.records}`;
const notRead = (t) => (t.notRead.length ? [`Not read (${t.notRead.length}):`, ...t.notRead.map((n) => `  ${n.file}: ${n.why}${n.ids ? ` [${n.ids.join(', ')}]` : ''}`), ''] : []);
const cannot = (t) => ['What this cannot know:', ...t.limits.map((l) => `  - ${l}`)];

function main(argv, { cwd = process.cwd(), env = process.env, bd, who: given, verifyRecord } = {}) {
  const args = argv.slice();
  const usage = { code: 2, out: USAGE };
  const opts = {};
  for (const name of ['--initiative', '--project', '--items']) {
    const i = args.indexOf(name);
    if (i < 0) continue;
    const [, value] = args.splice(i, 2);
    if (!value || value.startsWith('--')) return usage;
    opts[name.slice(2)] = value;
  }
  const json = args.includes('--json') && Boolean(args.splice(args.indexOf('--json'), 1));
  const [cmd] = args;
  if (args.length !== 1 || !['requirements', 'check'].includes(cmd)) return usage;
  // the project folder as it stands: it is not brought up to date first, which would write and use the network
  const who = given || whoAmI({ cwd, env: { ...env, DELIVERY_NO_FRESH_ROOT: '1' }, project: opts.project });
  if (!who.root) return { code: 2, out: 'trace.js: no project found; pass --project <root>' };
  const B = require('./lib/bd.js');
  const store = bd || B.makeBd({ cwd: who.root, ...(opts.items ? { run: () => fs.readFileSync(opts.items, 'utf8') } : {}) });
  let beads;
  try { beads = store.list({ all: true }); } catch (err) { return { code: 2, out: `trace.js: the tracker did not answer, so nothing is said of any requirement: ${B.readError(err)}` }; }
  const t = T.trace(who.root, { beads, team: who.team, verifyRecord, initiative: opts.initiative });
  const code = cmd === 'check' && t.problems.length ? 1 : 0;
  if (json) return { code, out: JSON.stringify(cmd === 'check' ? { commit: t.commit, changed: t.changed, records: t.records, problems: t.problems, totals: t.totals, notRead: t.notRead, limits: t.limits } : t, null, 2) };
  if (cmd === 'check') return { code, out: [t.problems.length ? `${t.problems.length} to put right:` : 'Every requirement a story names is there once, and no item is closed without proof.', ...t.problems.map((p) => `  ${p.text}`), '', `${t.totals.all} requirements: ${totals(t.totals)}; ${where(t)}`, '', ...notRead(t), ...cannot(t)].join('\n') };
  const out = [`Requirements of the plans, ${where(t)}`, ''];
  for (const i of t.initiatives) out.push(`${i.name}: ${i.totals.all} requirements: ${totals(i.totals)}`, ...i.requirements.flatMap(requirementText), '');
  out.push(`Overall: ${t.totals.all} requirements: ${totals(t.totals)}`, '', ...notRead(t), ...cannot(t));
  return { code, out: out.join('\n') };
}

module.exports = { main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `trace.js: ${err.message}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
