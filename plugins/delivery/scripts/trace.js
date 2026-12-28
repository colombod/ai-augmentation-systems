#!/usr/bin/env node
// scripts/trace.js — every requirement of the product's plans, followed to its proof or shown as not built (lib/trace.js).
//   trace.js requirements [--initiative <name>] [--json]   one answer for each requirement, with the links it was read from
//   trace.js check [--initiative <name>] [--json]          exit 1 when a story names a requirement that is not there, a
//                                                          plan defines an id twice, two stories have one id, file name
//                                                          or item, a story names its requirements in a form the
//                                                          agreed scope does not cover, an entry of its `covers:` does
//                                                          not hold, or an item is closed with no proof
// Options: --project <root> (a role session reads only its own project and the products that one serves, and says so when
// --project names another); --items <file>, the output of `bd list --all --limit 0 --json` in place of asking the tracker.
// Read only: nothing is written and nothing is fetched. Exit 2: the plans or the tracker could not be read.
const fs = require('fs');
const path = require('path');
const T = require('./lib/trace.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = 'usage: trace.js requirements | check [--initiative <name>] [--json] [--project <root>] [--items <file>]';

const totals = (t) => T.ANSWERS.filter((a) => t[a]).map((a) => `${t[a]} ${a}`).join(', ') || 'none';
const short = (sha) => String(sha).slice(0, 12);
function pieceText(p) {
  const out = [p.story ? `story ${p.story}${p.points.length ? ` (${p.points.join(', ')}${p.covers ? '; points named in covers' : ''})` : ''}` : null, p.item ? `item ${p.item}` : null].filter(Boolean);
  if (p.merge) out.push(p.merge.commit ? `merge ${short(p.merge.commit)}${p.merge.pr ? ` (PR ${p.merge.pr})` : ''}` : `merged${p.merge.pr ? ` in PR ${p.merge.pr}` : ''}, its commit not recorded`);
  if (p.deploy) out.push(`live at ${short(p.deploy.commit)}`);
  if (p.far === 'proven') out.push(`proof ${p.proof.rows.join(', ')} (${p.proof.passed} of ${p.proof.total} criteria${p.proof.waived ? `, ${p.proof.waived} waived` : ''})`);
  return `    ${p.far}: ${out.join(' -> ')}${p.missing ? ` -> missing: ${p.missing}` : ''}`;
}
function requirementText(r) {
  const out = [`  ${r.id}  ${r.answer}  ${r.text.length > 110 ? `${r.text.slice(0, 107)}...` : r.text}  [${r.at.split('/').pop()}]`];
  if (r.dropped) out.push(`    the plan says it is not done: ${r.dropped}`);
  if (!r.pieces.length && r.missing) out.push(`    missing: ${r.missing}`);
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
const notRead = (t) => (t.notRead.length ? [`Not read (${t.notRead.length}):`, ...t.notRead.map((n) => `  ${n.file}: ${n.why}${n.ids ? ` [${n.ids.join(', ')}]` : ''}`), ''] : []);
// stories whose requirements field holds the id of an item, or another label
const labels = (t) => t.notRead.filter((n) => n.kind === 'label');
const labelled = (t) => (labels(t).length ? [`Stories whose requirements field names no requirement (${labels(t).length}), so nothing is followed from them:`, ...labels(t).map((n) => `  ${n.file}: ${n.why}`), ''] : []);
const cannot = (t) => ['What this cannot know:', ...t.limits.map((l) => `  - ${l}`)];

// A role session's project is read from the session, so whoAmI drops a --project. The one asked is read where it is a
// product that project serves, as goal.js show and owner-queue.js do; else the answer says that it was not used.
// -> { who, unused?: { given, read, why } }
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

function main(argv, { cwd = process.cwd(), env = process.env, bd, who: given, verifyRecord, servedDeps = {} } = {}) {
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
  const session = given || whoAmI({ cwd, env: { ...env, DELIVERY_NO_FRESH_ROOT: '1' }, project: opts.project });
  if (!session.root) return { code: 2, out: 'trace.js: no project found; pass --project <root>' };
  const { who, unused } = projectAsked(session, opts.project, cwd, servedDeps);
  const r = answer({ cmd, json, opts, who, bd, verifyRecord, unused });
  // an error is text with --json too, so it is said there as well; an answer in JSON carries project_not_used
  if (!unused || (json && r.code !== 2)) return r;
  return { code: r.code, out: `--project ${unused.given} was not used: a role session reads its own project and the products it serves (${unused.why}).\nRead instead: ${unused.read}\n\n${r.out}` };
}

function answer({ cmd, json, opts, who, bd, verifyRecord, unused }) {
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
  const told = unused ? { project_not_used: unused } : {};
  if (json) return { code, out: JSON.stringify({ ...told, ...(cmd === 'check' ? { commit: t.commit, changed: t.changed, texts: t.texts, records: t.records, stories: t.stories, problems: t.problems, labels: labels(t), totals: t.totals, notRead: t.notRead, limits: t.limits } : t) }, null, 2) };
  if (cmd === 'check') return { code, out: [t.problems.length ? `${t.problems.length} to put right:` : 'Every requirement and point a story names is there once, each story has its own id, file name and item, and no item is closed without proof.', ...t.problems.map((p) => `  ${p.text}`), '', `${t.totals.all} requirements: ${totals(t.totals)}; ${where(t)}`, '', ...labelled(t), ...notRead({ notRead: t.notRead.filter((n) => n.kind !== 'label') }), ...cannot(t)].join('\n') };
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
