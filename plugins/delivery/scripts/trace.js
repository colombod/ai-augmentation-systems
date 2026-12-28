#!/usr/bin/env node
// scripts/trace.js — every requirement of the product's plans, followed to its proof or shown as not built (lib/trace.js).
//   trace.js requirements [--initiative <name>] [--json]   one answer for each requirement, with the links it was read from
//   trace.js check [--initiative <name>] [--json]          exit 1 when a story names a requirement that is not there, a
//                                                          plan defines an id twice, two stories have one id, file name
//                                                          or item, a story names its requirements in a form the
//                                                          agreed scope does not cover, an entry of its `covers:` does
//                                                          not hold, or an item is closed with no proof
// A story may name an item of the tracker in place of a requirement; those are listed under that item, the ask. Finished
// work is tied to a requirement afterwards with `evidence.js tie`, which this only reads.
// Options: --project <root> (a role session reads only its own project and the products that one serves; any other is
// refused, exit 2, with the reason); --items <file>, the output of `bd list --all --limit 0 --json` in place of asking the tracker.
// Read only: nothing is written and nothing is fetched. Exit 2: nothing is said of any requirement, since the plans, the
// tracker or the project named could not be read.
const fs = require('fs');
const path = require('path');
const T = require('./lib/trace.js');
const { whoAmI, outsideWho } = require('./lib/gate-context.js');

const USAGE = 'usage: trace.js requirements | check [--initiative <name>] [--json] [--project <root>] [--items <file>]';

const totals = (t) => T.ANSWERS.filter((a) => t[a]).map((a) => `${t[a]} ${a}`).join(', ') || 'none';
const short = (sha) => String(sha).slice(0, 12);
const tieText = (t) => `tied to it afterwards by ${t.by}${t.builder ? ', who built it,' : ''} on ${String(t.at).slice(0, 10)} (criteria ${t.criteria.join(', ')}; "${T.oneLine(t.reason)}")`;
function pieceText(p) {
  const out = [p.tie ? tieText(p.tie) : null, p.note ? `its done-when was extended to it by a note of ${p.note.at} (${p.note.by})` : null, p.story ? `story ${p.story}${p.points.length ? ` (${p.points.join(', ')}${p.covers ? '; points named in covers' : ''})` : ''}` : null, p.item ? `item ${p.item}` : null].filter(Boolean);
  if (p.merge) out.push(p.merge.commit ? `merge ${short(p.merge.commit)}${p.merge.pr ? ` (PR ${p.merge.pr})` : ''}` : `merged${p.merge.pr ? ` in PR ${p.merge.pr}` : ''}, its commit not recorded`);
  if (p.deploy) out.push(`live at ${short(p.deploy.commit)}`);
  if (p.far === 'proven') out.push(`proof ${p.proof.rows.join(', ')} (${p.proof.passed} of ${p.proof.total} criteria${p.proof.waived ? `, ${p.proof.waived} waived` : ''})`);
  // what the criteria of a tie say, to be read against the requirement above it
  const words = p.tie ? p.tie.words.map((c) => `\n      criterion ${c.n} says: "${c.text}"`).join('') : '';
  return `    ${p.far}: ${out.join(' -> ')}${p.missing ? ` -> missing: ${p.missing}` : ''}${words}`;
}
function requirementText(r) {
  const out = [`  ${r.id}  ${r.answer}  ${r.text.length > 110 ? `${r.text.slice(0, 107)}...` : r.text}  [${r.at.split('/').pop()}]`];
  if (r.dropped) out.push(`    the plan says it is not done: ${r.dropped}`);
  if (!r.pieces.length && r.missing && r.missing !== r.answer) out.push(`    missing: ${r.missing}`);
  out.push(...r.pieces.map(pieceText));
  if (r.points) {
    const none = r.points.filter((p) => p.answer === 'no story');
    if (none.length < r.points.length) out.push(`    points: ${r.points.filter((p) => p.answer !== 'no story').map((p) => `${p.id} ${p.answer}`).join(', ')}`);
    if (none.length && r.pieces.length) out.push(`    points with no story: ${none.map((p) => p.id).join(', ')}`);
  }
  for (const a of r.also || []) out.push(`    also defined as: ${a.text}  [${a.at.split('/').pop()}]`);
  for (const a of r.second || []) out.push(`    also written as: ${a.text.length > 110 ? `${a.text.slice(0, 107)}...` : a.text}  [${a.at.split('/').pop()}]`);
  if (r.pieces.length) for (const d of r.doubts || []) out.push(`    not proven while: ${d}`);
  const names = (keys) => keys.map((k) => (k.startsWith(`${r.key.split('/')[0]}/`) ? k.split('/')[1] : k)).join(', ');
  if (r.sharesProof) out.push(`    shares its proof with ${names(r.sharesProof)}`);
  if (r.sharesCriteria) out.push(`    shares criteria not yet passed with ${names(r.sharesCriteria)}`);
  if (r.mentioned) out.push(`    written in passing, not named, in ${r.mentioned.map((m) => m.split('/').pop()).join(', ')}`);
  return out;
}
const where = (t) => `read at ${t.commit ? `commit ${short(t.commit)}` : 'no commit'}${t.changed.length ? `, with ${t.changed.length} plan and story files changed since` : ''}; plans and stories ${t.texts}, records ${t.records}; ${t.stories.read} stories read from ${t.stories.from}`;
const notRead = (t) => (t.notRead.length ? [`Not read (${t.notRead.length}):`, ...t.notRead.map((n) => `  ${n.file}: ${n.why}${n.ids && n.kind !== 'names no plan' ? ` [${n.ids.join(', ')}]` : ''}`), ''] : []);
// what an answer that is only about the records does not say
const legend = (n) => (n ? [`"${T.UNNAMED}" is about the records alone: the thing may be built all the same, and has to be looked at to know.`] : []);
// the stories that come from an item of the tracker, each under it
function askText(a) {
  const out = [`  ${a.id}  ${a.answer}  ${a.text.length > 110 ? `${a.text.slice(0, 107)}...` : a.text}  [item, ${a.status}]`];
  out.push(...a.pieces.map(pieceText));
  for (const d of a.doubts || []) out.push(`    not proven while: ${d}`);
  return out;
}
const asksLine = (t) => `${t.asks.length} asks kept on items (${totals(t.asksTotals.asks)}), named by ${t.asksTotals.stories.all} stories (${totals(t.asksTotals.stories)})`;
// stories whose requirements field holds something that is neither a requirement nor an item
const labels = (t) => t.notRead.filter((n) => n.kind === 'label');
const labelled = (t) => (labels(t).length ? [`Stories whose requirements field names no requirement and no item (${labels(t).length}), so nothing is followed from them:`, ...labels(t).map((n) => `  ${n.file}: ${n.why}`), ''] : []);
const cannot = (t) => ['What this cannot know:', ...t.limits.map((l) => `  - ${l}`)];

// Who asks. A check step (verify-run.js) runs under a role session with its role dropped, so it acts for no role and
// whoAmI refuses it. Both commands only read, so on that refusal, and on no other that whoAmI makes, they read as from
// outside any role session, as watchdog.js check does: any project the step names. The project has to be named: the step
// stands in a checkout of the product.
function asker({ cwd, env, project, procs }) {
  const o = { cwd, env: { ...env, DELIVERY_NO_FRESH_ROOT: '1' }, project };
  try { return whoAmI({ ...o, procs }); } catch (err) {
    if (!err.dropped) throw err;
    if (!project) return { root: null, step: true };
    return outsideWho(o);
  }
}

// A role session's project is read from the session, so whoAmI drops a --project. The one asked is read where it is a
// product that project serves, as goal.js show and owner-queue.js do; else it is refused, as they do: an answer about
// another folder than the one named would be taken for it. -> { who, unused?: { given, read, why } }
function projectAsked(who, given, cwd, deps) {
  if (!who.roleId || !given) return { who };
  const real = (p) => { const at = path.resolve(cwd, p); try { return fs.realpathSync(at); } catch (err) { return at; } };
  const asked = real(given);
  if (asked === real(who.root)) return { who };
  const sv = require('./lib/owner-stop.js').servedBy(asked, who.root, deps);
  if (!sv.ok) return { who, unused: { given, read: who.root, why: sv.why } };
  let team = null;
  try { team = require('./lib/manifest.js').loadManifest(asked).team; } catch (err) { team = null; }
  return { who: { ...who, root: asked, team } };
}

function main(argv, { cwd = process.cwd(), env = process.env, bd, who: given, verifyRecord, servedDeps = {}, procs } = {}) {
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
  const session = given || asker({ cwd, env, project: opts.project, procs });
  if (session.step) return { code: 2, out: 'trace.js: a check step names the project whose plans it asks about: pass --project <root>' };
  if (!session.root) return { code: 2, out: 'trace.js: no project found; pass --project <root>' };
  const { who, unused } = projectAsked(session, opts.project, cwd, servedDeps);
  if (unused && json) return { code: 2, out: JSON.stringify({ project_not_used: unused }, null, 2) };
  if (unused) return { code: 2, out: `--project ${unused.given} was not used: a role session reads its own project and the products it serves (${unused.why}).\nNothing is said of any requirement. Without --project this reads ${unused.read}.` };
  return answer({ cmd, json, opts, who, bd, verifyRecord });
}

function answer({ cmd, json, opts, who, bd, verifyRecord }) {
  const B = require('./lib/bd.js');
  let saved = null;
  if (opts.items) {
    // what is wrong with the file is said without a word of what is in it
    try { saved = fs.readFileSync(opts.items, 'utf8'); } catch (err) { return { code: 2, out: `trace.js: the file given with --items cannot be read (${err.code || 'no reason given'}), so nothing is said of any requirement` }; }
    let list = null;
    try { list = JSON.parse(saved); } catch (err) { list = null; }
    if (!Array.isArray(list) || !list.every((b) => b && typeof b.id === 'string')) return { code: 2, out: 'trace.js: the file given with --items is not a list of items as `bd list --json` writes it, so nothing is said of any requirement' };
  }
  const store = bd || B.makeBd({ cwd: who.root, ...(opts.items ? { run: () => saved } : {}) });
  let beads;
  try { beads = store.list({ all: true }); } catch (err) { return { code: 2, out: `trace.js: the tracker did not answer, so nothing is said of any requirement: ${B.readError(err)}` }; }
  const t = T.trace(who.root, { beads, team: who.team, verifyRecord, initiative: opts.initiative });
  const code = cmd === 'check' && t.problems.length ? 1 : 0;
  if (json) return { code, out: JSON.stringify(cmd === 'check' ? { commit: t.commit, changed: t.changed, texts: t.texts, records: t.records, stories: t.stories, problems: t.problems, labels: labels(t), asks: t.asksTotals, totals: t.totals, notRead: t.notRead, limits: t.limits } : t, null, 2) };
  if (cmd === 'check') return { code, out: [t.problems.length ? `${t.problems.length} to put right:` : 'Every requirement and point a story names is there once, each story has its own id, file name and item, and no item is closed without proof.', ...t.problems.map((p) => `  ${p.text}`), '', `${t.totals.all} requirements: ${totals(t.totals)}; ${where(t)}`, ...legend(t.totals[T.UNNAMED]), ...(t.asks.length ? [`${asksLine(t)}; see trace.js requirements`] : []), '', ...labelled(t), ...notRead({ notRead: t.notRead.filter((n) => n.kind !== 'label') }), ...cannot(t)].join('\n') };
  const out = [`Requirements of the plans, ${where(t)}`, ''];
  for (const i of t.initiatives) out.push(`${i.name}: ${i.totals.all} requirements: ${totals(i.totals)}`, ...i.requirements.flatMap(requirementText), '');
  out.push(`Overall: ${t.totals.all} requirements: ${totals(t.totals)}`, ...legend(t.totals[T.UNNAMED]), '', ...(t.asks.length ? [asksLine(t), ...t.asks.flatMap(askText), ''] : []), ...notRead(t), ...cannot(t));
  return { code, out: out.join('\n') };
}

module.exports = { main };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `trace.js: ${err.message}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
