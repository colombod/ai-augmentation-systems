#!/usr/bin/env node
// scripts/ready.js — the ready gate (R-10, R-19, R-35) on one story.
//   ready.js <bead> [--record [--owner-record dec-...]] [--json] [--project <root>]
//   ready.js <bead> --record --before-check dec-... --waits-for A-1,A-2 --check-on '<where the check runs before the release>'
//            the owner said "build now, release after the check" (lib/before-check.js): it may start, its merge waits
//   ready.js --story <story file> [--initiative <slug>] [--json] [--project <root>]
//   ready.js <bead> --draws-on <..> --leaves <..> --reaches <..> [--name <..>]   why it is worth doing now (lib/compounding.js)
//   ready.js --sprint <bead or story file>... [--project <root>]   what a sprint puts to the owner: its impact and, in a
//            role session, one line for each item. The Delivery Manager's run declares the sprint, once the last
//            one was looked back at (lib/look-back.js). Without a role session: story files, and their impact only
// Missing sections (but for Impact decisions, R-35) and mechanism-worded criteria are warnings, a divergence (D1, D2, D4) is a block:
// criteria resting on an external-host assumption still assumed, or on a spike result its decision
// owner has not acknowledged, or on a refuted assumption (the register, lib/assumptions.js).
// Without --record it only reports. The first --record of an open item is refused while an answer is missing. --record (the Delivery Manager's role session) stamps the hash of
// the agreed criteria and requirements that the claim and close checks compare, writes what is still
// wrong to the ledger and resolves what was fixed; re-recording changed criteria needs a verified
// owner record and drops an earlier state-verified.
// With the typed judge on, the story is also asked shippable_unit (advisory: a warning at most).
// Exit codes: 0 ready (warnings allowed); 1 blocked or refused; 2 usage.
const fs = require('fs');
const path = require('path');
const G = require('./lib/gates.js');
const W = require('./lib/warnings.js');
const { loadSurface } = require('./lib/surface.js');
const { whoAmI, gateInputs, writerProblem, citedFrom, whose } = require('./lib/gate-context.js');
const A = require('./lib/assumptions.js');
const ID = require('./lib/impact-decisions.js');
const CW = require('./lib/compounding.js');
const LB = require('./lib/look-back.js');
const BC = require('./lib/before-check.js');

// the warnings a ready check raises; --record resolves the ones it no longer finds
const READY_KINDS = ['owners-ask', 'surface-missing', 'surface-unnamed', 'placeholder', 'no-criteria', 'mechanism', 'probe', 'reality-check-required', 'measurement-plan', 'shippable-unit', 'shippable-judge', 'not-ready', 'child-scope', 'assumption-unobserved', 'spike-unacked', 'assumption-refuted', 'assumption-unverified', 'impact-undecided', 'impact-large', 'fence-missing', 'look-back-unread', 'before-check'];

// What a customer sees is asked only of a story with a customer surface: one it names, or its
// initiative's surface.json (a broken one still counts, so it is still reported)
const CUSTOMER_KINDS = ['surface-missing', 'mechanism', 'probe', 'measurement-plan', 'shippable-unit'];
function forSurface(findings, { root, initiative, story, bead }) {
  const declared = G.storySurface(story, bead, []).id || (initiative && fs.existsSync(require('./lib/surface.js').surfaceFile(root, initiative)));
  return declared ? findings : findings.filter((f) => !CUSTOMER_KINDS.includes(f.code));
}

const USAGE = 'usage: ready.js <bead> [--record [--owner-record dec-...] [--before-check dec-... --waits-for A-n,... --check-on <where>]] [--json] | ready.js --story <file> [--initiative <slug>] | ready.js <bead> --draws-on <..> --leaves <..> --reaches <..> [--name <..>] | ready.js --sprint <bead or story file>...';
const ANSWERS = { draws_on: 'draws_on', leaves: 'leaves_behind', reaches: 'reaches', name: 'name' }; // option -> key in metadata.answers

function parse(argv) {
  const out = { _: [], flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--record' || a === '--json' || a === '--sprint') out.flags.add(a.slice(2));
    else if (['--owner-record', '--story', '--initiative', '--project', '--draws-on', '--leaves', '--reaches', '--name', '--before-check', '--waits-for', '--check-on'].includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2).replace(/-/g, '_')] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

async function judgeShippable(story, surface, who, deps) {
  if (deps.ask) return deps.ask('shippable_unit', G.shippableState(story, surface));
  const J = require('./lib/judge.js');
  const config = J.judgeConfig(who.team);
  return config.enabled ? J.ask('shippable_unit', G.shippableState(story, surface), { config, projectRoot: who.root, gate: 'ready' }) : null;
}

// the map's answer by capability for a story file, at the product's HEAD (lib/capabilities.js gateLines)
function mapLines(who, file) {
  return require('./lib/capabilities.js').gateLines(['--story', file, '--at', 'HEAD', '--repo', productRepo(who), '--project', who.root], { cwd: who.root });
}

function render(id, findings, extra, json) {
  if (json) return JSON.stringify({ id, ready: !findings.some((f) => f.level === 'block'), findings, ...extra }, null, 2);
  const blocks = findings.filter((f) => f.level === 'block');
  const head = blocks.length ? `${id}: not ready (${blocks.length} divergence(s))` : `${id}: ready${findings.length ? ` with ${findings.length} warning(s)` : ''}`;
  return [head, ...findings.map((f) => `  ${f.level} ${f.rule} ${f.code}: ${f.detail}${f.warning ? ` [${f.warning}]` : ''}`), ...(extra.impact ? [`  ${extra.impact}`] : []), ...(extra.map || []).map((l) => `  ${l}`), ...(extra.owner_record ? [`  under ${extra.owner_record}`] : []), ...(extra.recorded ? [`  recorded criteria hash ${extra.recorded}`] : []), ...(extra.owner ? [`The owner reads: ${extra.owner}`] : []), ...(extra.run ? [`Run: ${extra.run}`] : [])].join('\n');
}

// What the story's "Files and modules" reach, at the project's HEAD: { sha, features: [{ id, hops }],
// hubs, unreached, unknown } or { error }
// The product's code, where the story's files are: the role's product checkout, else a local
// product_url, else the project root. The project root alone is the planning repository on a team
// whose code lives elsewhere, and mapped there a story reached "no feature" (found on a real story).
function productRepo(who) {
  const isRepo = (d) => { try { return require('child_process').spawnSync('git', ['-C', d, 'rev-parse', '--git-dir'], { encoding: 'utf8', timeout: 5000 }).status === 0; } catch (err) { return false; } };
  const url = who.team && who.team.product_url;
  for (const d of [who.roleDir && path.join(who.roleDir, 'product'), typeof url === 'string' && path.isAbsolute(url) ? url : null, who.root]) {
    if (d && fs.existsSync(d) && isRepo(d)) return d;
  }
  return who.root;
}

function storyReach(root, text) {
  const paths = require('./map.js').storyPaths(text);
  if (!paths.length) return { error: 'the story names no files (its Files and modules table is empty)' };
  return reachOf(root, paths);
}

// What changing `paths` reaches at `ref`, in the same shape, or { error }
function reachOf(root, paths, ref = 'HEAD') {
  try {
    const C = require('./lib/codemap.js');
    const F = require('./lib/features.js');
    const map = C.buildMap(root, ref);
    const feats = F.featuresOf(map);
    const r = F.impact(map, feats, paths);
    // live: the declared features that have code at this commit; derived entry points are not counted.
    // A file the story adds counts for the features whose anchors claim it; what stays unplaced is named.
    const live = feats.filter((f) => f.kind === 'declared' && f.anchors.length).map((f) => f.id);
    const planned = F.plannedFor(feats, r.unknown);
    const hit = new Set([...r.reached.map((f) => f.id), ...planned.flatMap((p) => p.features.map((f) => f.id))]);
    const uncounted = [...r.unknown.filter((p) => !planned.some((x) => x.path === p)), ...r.ambiguous.map((a) => a.path)];
    return { sha: r.sha, live: { reached: live.filter((id) => hit.has(id)), ids: live, total: live.length, counted: r.changed.length + planned.length, uncounted }, features: r.reached.map((f) => ({ id: f.id, hops: f.hops })), hubs: r.hubs.map((h) => h.path), unreached: r.unreached.map((u) => u.path), unknown: r.unknown };
  } catch (err) {
    return { error: String(err.message).split('\n')[0] };
  }
}

// rows of "Files and modules" that name no single `path`: map.js storyPaths skips or half reads them
function unreadRows(text) {
  const sec = /^##\s+Files and modules\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(text);
  if (!sec) return 0;
  const rows = sec[1].split('\n').filter((l) => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]*$/.test(l)).slice(1); // after the header
  return rows.filter((l) => { const cell = l.split('|')[1].trim(); return !/^`[^`]+`$/.test(cell) || !/^\|/.test(l); }).length;
}

// the affected live features that declare no check at the product's HEAD must be fenced by the story
function fenceFindings(repo, reach, text, ownerRecord) {
  if (reach.error || !reach.live || !reach.live.reached.length) return [];
  const { checks } = require('./lib/feature-checks.js').declaredChecks(repo, 'HEAD');
  return ID.fences({ texts: [text], unfenced: reach.live.reached.filter((id) => !checks[id]), ownerRecord }).findings;
}

function reachLines(r) {
  if (r.error) return `Reach: reach-not-computed (${r.error})`;
  const lines = [`Reach at ${r.sha.slice(0, 12)}: ${r.features.length ? r.features.map((f) => `${f.id} (${f.hops} hop${f.hops === 1 ? '' : 's'})`).join(', ') : 'no feature'} (map.js impact --story for the chains)`];
  if (r.hubs.length) lines.push(`Reach: touches a hub (${r.hubs.join(', ')}): a change there reaches most of the product`);
  if (r.unreached.length) lines.push(`Reach: no feature reaches ${r.unreached.join(', ')}`);
  const { line } = ID.share(r);
  if (line) lines.push(line);
  return lines.join('\n');
}

// The features an answer may name. The map each merge writes into the project comes first: a role without a product checkout
// has nothing else to read. What it does not hold is looked for in the product's code, where the role has it.
function shippedFeatures(who) {
  const F = require('./lib/features.js');
  let kept = [];
  try { kept = JSON.parse(fs.readFileSync(path.join(who.root, require('./lib/plan-sync.js').MAP_JSON), 'utf8')).features || []; } catch (err) { /* no merge wrote one yet */ }
  const repo = productRepo(who);
  const live = () => (kept.length && repo === who.root ? [] : F.featuresOf(require('./lib/codemap.js').buildMap(repo, 'HEAD')));
  return { kept, live };
}
// one line of them: those the team declared, else what the code shows
function featureLine(who) {
  try {
    const { kept, live } = shippedFeatures(who);
    const all = kept.length ? kept : live();
    const own = all.filter((f) => f.source === 'declared');
    const ids = (own.length ? own : all).map((f) => f.id);
    return ids.length ? [`Features it may draw on: ${ids.slice(0, 12).join(', ')}${all.length > Math.min(ids.length, 12) ? ', or a skill, command or role by its name' : ''}`] : [];
  } catch (err) { return []; }
}

// What an answer may name, read once: every item, and the product's features only when a name is no item
function whatExists(who, store) {
  const beads = store.list({ all: true });
  const byId = new Map(beads.map((b) => [b.id, b]));
  let feats = null;
  let live = null;
  const ctx = { beads, beadOf: (id) => byId.get(id) || null, unread: '' };
  ctx.featureOf = (name) => {
    if (!feats) { const s = shippedFeatures(who); feats = s.kept; live = s.live; }
    const want = String(name).toLowerCase();
    const find = () => feats.find((x) => [x.id, x.name].some((n) => String(n || '').toLowerCase() === want) || String(x.id).toLowerCase().endsWith(`:${want}`));
    let f = find();
    if (!f && live) {
      try { feats = [...feats, ...live()]; } catch (err) { ctx.unread = ` (the product's features could not be read: ${String(err.message).split('\n')[0]})`; }
      live = null;
      f = find();
    }
    return f ? f.name || f.id : null;
  };
  return ctx;
}
const cmdOf = (who, line) => require('./lib/reviews.js').cmd('ready.js', line.replace(/^ready\.js /, ''), who.root);
const storyPath = (who, b) => { const f = (b.metadata || {}).story_file; return f ? path.join(who.root, '.delivery', 'stories', path.basename(String(f))) : null; };
// the item with its story's size: one made by hand has no size label
function sized(who, b) {
  try { return { ...b, size: G.parseStory(fs.readFileSync(storyPath(who, b), 'utf8')).meta.size }; } catch (err) { return b; }
}

// --draws-on, --leaves, --reaches, --name: what is right is recorded, what is not is named with everything still missing
function answer(a, bead, who, store, now) {
  const p = writerProblem(who, ['product-manager', 'delivery-lead']);
  if (p) return { code: 1, out: `ready.js: ${p.replace("the Delivery Manager's", "the Product Manager's or the Delivery Manager's")}` };
  const ctx = whatExists(who, store);
  const given = Object.fromEntries(Object.entries(ANSWERS).filter(([k]) => a[k] !== undefined).map(([k, key]) => [key, a[k].trim()]));
  // plan.js prints ids without the project's prefix; an answer keeps the whole id
  const whole = (id) => (!ctx.beadOf(id) && ctx.beadOf(`${who.team && who.team.prefix}-${id}`) ? `${who.team.prefix}-${id}` : id);
  for (const k of ['draws_on', 'leaves_behind']) if (given[k]) given[k] = given[k].replace(/(^|,)(\s*)([^\s,(]+)(?=\s*(?:[(,]|$))/g, (m, sep, gap, id) => sep + gap + whole(id));
  const withAnswers = (answers) => sized(who, { ...bead, metadata: { ...(bead.metadata || {}), answers } });
  const wrong = CW.lacks(withAnswers({ ...CW.answersOf(bead), ...given }), { ...ctx, fresh: true }).filter((m) => given[m.ask.key] !== undefined);
  for (const m of wrong) delete given[m.ask.key];
  const next = withAnswers({ ...CW.answersOf(bead), ...given, at: now || new Date().toISOString(), by: who.instance });
  const kept = Object.keys(given).length > 0;
  if (kept) store.update(bead.id, { metadata: next.metadata });
  // a finished item is asked for nothing but its name, which the owner reads where other work builds on it
  const finished = bead.status === 'closed' || G.stateOf(bead);
  const left = [...wrong, ...CW.lacks(next, ctx).filter((m) => !wrong.some((w) => w.ask.key === m.ask.key) && (!finished || m.ask.key === 'name'))];
  if (!left.length) return { code: 0, out: `${bead.id}: complete.\nThe owner reads: ${finished ? CW.answersOf(next).name || next.title : CW.sentence(next, ctx)}` };
  return { code: wrong.length ? 1 : 0, out: [`${bead.id}: not complete. Still missing: ${left.map((m) => `${m.ask.what}${m.why === 'missing' ? '' : `: ${m.why}`}`).join('; ')}${ctx.unread}.`, ...(left.some((m) => m.ask.key === 'draws_on') ? featureLine(who) : []), `Run: ${cmdOf(who, CW.supply(bead.id, left))}`].join('\n') };
}

// --before-check: { permit, from } to store on the item, or { refused }. The record must stand now; the check has to be
// runnable before the release, since the hold is on the merge and a merge can reach the customer by itself.
function beforeCheck(a, bead, who, { verifyRecord, initiative }) {
  if (!a.flags.has('record') || !a.before_check || a.waits_for === undefined) return { refused: '--before-check, --waits-for and --check-on go together with --record' };
  if (!String(a.check_on || '').trim()) return { refused: "--check-on is missing: say where the check runs before the release. When it can only run on a released build, split the item, or ask the owner" };
  const waits = [...new Set(a.waits_for.split(/[\s,]+/).filter(Boolean))];
  const known = initiative ? A.loadRegister(who.root, initiative).rows.map((r) => r.id) : [];
  const unknown = waits.filter((w) => !known.includes(w));
  if (!waits.length || unknown.length) return { refused: `--waits-for names ${waits.length ? `${unknown.join(', ')}, which ${unknown.length > 1 ? 'are' : 'is'} not` : 'nothing'} in the assumption register${initiative ? ` of ${initiative}` : ''}` };
  const stands = BC.recordStands(who.root, bead, a.before_check, { verifyRecord, citing: bead });
  if (!stands.ok) return { refused: stands.why };
  // what the item waits for changes only on a record of the owner it has not used, or one yes would lift the hold
  const old = BC.permitOf(bead);
  const used = old ? [...new Set([...((bead.metadata.before_check || {}).records || []), old.record])] : [];
  const same = old && old.waits.length === waits.length && waits.every((w) => old.waits.includes(w));
  if (old && !same && used.includes(a.before_check)) return { refused: `${bead.id} already waits for ${old.waits.join(', ')}, and ${a.before_check} was used for it: changing that takes another record of the owner's words about it` };
  return { permit: { record: a.before_check, records: [...new Set([...used, a.before_check])], waits, check_on: a.check_on.trim() }, from: stands.from, ok: true };
}

// whether an item repairs shipped work (lib/waves.js fixLink)
const fixOf = (who, store, beads, verifyRecord) => require('./lib/waves.js').contextFor(who.root, { bd: store, team: who.team, beads, verifyRecord, budget: { set: false } }).fixOf;

// The items of a sprint in a team: { files, say, ask, declared }, or { refused } with every missing answer at once
function sprintItems(refs, who, store, { now = new Date().toISOString(), verifyRecord } = {}) {
  const ctx = whatExists(who, store);
  const short = require('./lib/bd.js').timedBd({ ...store, list: () => ctx.beads }, Date.now() + 20000);
  short.preload();
  const unread = [];
  const named = refs.map((ref) => {
    const base = path.basename(ref, '.md');
    return { ref, bead: ctx.beadOf(ref) || ctx.beads.find((b) => path.basename(String((b.metadata || {}).story_file || ''), '.md') === base) || require('./lib/bd.js').namedBead(short, ref, '', unread) };
  });
  const items = [...new Map(named.filter((n) => n.bead).map((n) => [n.bead.id, sized(who, n.bead)])).values()];
  const wanting = [...named.filter((n) => !n.bead).map((n) => `- ${n.ref}: ${(unread.find((x) => x.id === n.ref) || {}).why || 'no such item, or no item has this story'}`),
    ...items.filter(CW.asked).map((b) => ({ b, m: CW.lacks(b, ctx) })).filter((x) => x.m.length).map(({ b, m }) => `- ${b.id}: ${CW.lackText(m)}\n  Run: ${cmdOf(who, CW.supply(b.id, m))}`)];
  const past = LB.due(who.root, ctx.beads, { verifyRecord });
  const Goal = require('./lib/goal.js');
  const switched = Goal.newWork(who.root, { verifyRecord });
  // a sprint may be planned while new work is off, not started
  const list = writerProblem(who) ? { say: 'Not declared: that is done by the Delivery Manager\'s run.' } : switched.off ? { say: `Not declared: ${Goal.newWorkOffLine(switched)}. The sprint is planned; declare it once new work is on.` } : LB.declare(past, items, fixOf(who, store, ctx.beads, verifyRecord), now);
  if (wanting.length || list.held) return { refused: [...(list.held ? [`Not declared: ${LB.holdText(list.held, who.root, list.runs)}`] : []), ...(wanting.length ? [`Not ready to put to the owner${ctx.unread}:`, ...wanting] : [])].join('\n') };
  // written once every story could be read
  const declared = () => {
    const failed = list.at ? items.filter((b) => LB.stamp(b) !== list.at).filter((b) => { try { store.update(b.id, { metadata: { declared_at: list.at } }); return false; } catch (err) { return true; } }).map((b) => b.id) : [];
    return [list.say || (failed.length ? `Not written down as part of this sprint, so no look back will ask for them: ${failed.join(', ')} (bd refused the change).` : `Declared as one sprint${list.at === now ? '' : ', with what was declared before'}: ${items.map((b) => b.id).join(', ')}.`),
      ...(past.unread ? [`Whether the last sprint was looked back at was not checked: ${past.unread}.`] : [])];
  };
  const names = CW.plainNames(items);
  const none = items.every((b) => !CW.unanswered(CW.lacks(b)) && !CW.reachesCustomer(b));
  return { declared, items: items.filter((b) => storyPath(who, b)), names, bare: items.filter((b) => !storyPath(who, b)).map((b) => b.id), none, technical: items.filter(CW.technical).map((b) => b.id),
    say: [`The next sprint has ${items.length === 1 ? 'one change' : `${items.length} changes`}:`, ...items.map((b) => `- ${CW.sentence(b, ctx, names.get(b.id))}`), ...LB.told(past, ctx.beads, items, list.at || now),
      ...(none ? ['None of these reaches a customer yet. Go ahead, or first add something customers can use?'] : [])] };
}

// ready.js --sprint: what a sprint puts to the owner, and its declaration in the Delivery Manager's run
function runSprint(a, who, { cwd, bd, now, verifyRecord }) {
  if (!a._.length || a.story || a.flags.has('record')) return { code: 2, out: USAGE };
  const team = who.roleId ? sprintItems(a._, who, bd || require('./lib/bd.js').makeBd({ cwd: who.root }), { now, verifyRecord }) : null;
  if (team && team.refused) return { code: 1, out: team.refused };
  const stories = [];
  for (const file of team ? team.items.map((b) => storyPath(who, b)) : a._) {
    let text;
    try { text = fs.readFileSync(path.resolve(cwd, file), 'utf8'); } catch (err) { return { code: 1, out: `ready.js: cannot read ${file}: a sprint is not declared on a story that cannot be read` }; }
    const reach = storyReach(productRepo(who), text);
    // a row of the file table nobody could read would make the story look smaller than it is
    const unread = unreadRows(text);
    if (unread && reach.live) reach.live.uncounted = [...reach.live.uncounted, `${unread} row(s) of its file table`];
    stories.push({ name: path.relative(cwd, path.resolve(cwd, file)) || file, reach });
  }
  const r = ID.sprint(stories);
  const at = stories.map((x) => x.reach.sha).find(Boolean);
  if (at) r.lines.splice(1, 0, `Read at ${at.slice(0, 12)} of ${productRepo(who)}`);
  if (team) {
    const called = (names) => stories.flatMap((x, i) => (names.includes(x.name) ? [`"${team.names.get(team.items[i].id)}"`] : [])).join(', ');
    // with no feature map nothing could be worked out, and there is nothing to ask about it
    if (!fs.existsSync(path.join(productRepo(who), '.delivery', 'features.json'))) Object.assign(r, { unknown: [], lines: r.lines.filter((l) => !l.startsWith('Not fully known')), ask: Boolean(r.decide.length) });
    const together = r.ask && !r.decide.length && !r.unknown.length;
    const say = [...team.say, ...(r.decide.length || together ? [`${together ? 'Together these change half of the product or more' : `Half of the product or more would change with ${called(r.decide)}`}. Take on all that work, or simplify the product first?`] : []),
      ...(r.unknown.length ? [`We could not work out how much of the product these touch: ${called(r.unknown)}. Start anyway?`] : [])];
    Object.assign(r, { ask: r.ask || team.none, owner: say });
    r.lines.splice(-1, 1, ...team.declared(), ...(team.bare.length ? [`No story file, so reach not read: ${team.bare.join(', ')}`] : []), '', 'For the owner:', ...say, '',
      r.ask ? 'ASK THE OWNER before the sprint starts, with the lines "For the owner" and nothing added.' : 'Nothing to ask the owner. When the sprint is reported to them, use the lines "For the owner".',
      ...team.technical.map((id) => `The title of ${id} is technical, so the owner does not read it. Give it a plain one: ${cmdOf(who, `${id} --name "<what it is, as a customer says it>"`)}`));
  }
  return { code: 0, out: a.flags.has('json') ? JSON.stringify(r) : r.lines.join('\n') };
}

// the register too (D4): the story by its frontmatter id, in the named initiative (Copilot 964)
function registerFindings(a, story, who, { bd, verifyRecord }) {
  const sid = String(story.meta.id || '');
  if (!a.initiative || !sid) return [];
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root });
  return A.forStory(who.root, { id: sid, metadata: { story: sid } }, { bd: store, team: who.team, verifyRecord, initiative: a.initiative }).findings;
}

// the assumptions ready was recorded on: a later refutation holds the story until ready is re-recorded
function assumptionStamp(asm, bead) {
  const retired = (w) => asm.rows.some((r) => r.id === w && r.status === 'refuted' && r.retired.length && !r.unverified);
  // what the owner's permission waits for counts as recorded on too, linked or not, until it is retired
  const waits = (BC.permitOf(bead) || { waits: [] }).waits.filter((w) => !retired(w));
  return asm.links.length || waits.length || (bead.metadata || {}).ready_assumptions ? { ready_assumptions: [...new Set([...asm.links.map((l) => l.a.id), ...waits])] } : {};
}

// a story waits while the last sprint was not looked back at (lib/look-back.js)
function lookBackFindings(ctx, bead, who, store, { recording, verifyRecord }) {
  const findings = [];
  const past = LB.due(who.root, ctx.beads, { verifyRecord });
  const wait = LB.late(past, bead, fixOf(who, store, ctx.beads, verifyRecord));
  if (wait.length) findings.push({ level: recording ? 'block' : 'warn', code: 'look-back-due', rule: 'R-41', detail: `${LB.holdText(wait, who.root)}${recording ? '' : '\n(--record refuses it until then)'}` });
  if (past.unread) findings.push({ level: 'warn', code: 'look-back-unread', rule: 'R-41', detail: `whether the last sprint was looked back at was not checked: ${past.unread}` });
  return findings;
}

// what a story file by itself lacks, before the register and the feature map are asked
async function fileFindings(a, who, deps, cwd) {
  const story = G.parseStory(fs.readFileSync(path.resolve(cwd, a.story), 'utf8'));
  const s = a.initiative ? loadSurface(who.root, a.initiative) : { surfaces: [], missing: true, problems: [] };
  const { surface } = G.storySurface(story, null, s.surfaces);
  const judged = await judgeShippable(story, surface, who, deps).catch(() => null);
  const findings = forSurface(G.readyFindings({ story, surfaces: s.surfaces, surfaceMissing: s.missing || s.problems.length > 0, judged }), { root: who.root, initiative: a.initiative, story });
  return { story, findings };
}

async function main(argv, { cwd = process.cwd(), env = process.env, bd, now, verifyRecord, ask, who: given } = {}) {
  const a = parse(argv);
  const who = given || whoAmI({ cwd, env, project: a.project });
  if (!who.root) return { code: 2, out: 'ready.js: no project found; pass --project <root>' };
  const deps = { ask };
  // the steps of a sprint, of the assumptions and of a check before the release stand on lines of their own here, so the list of capabilities can name them
  const sub = a.flags.has('sprint') ? 'sprint' : null;
  if (sub === 'sprint') return runSprint(a, who, { cwd, bd, now, verifyRecord });
  const file = a.story ? await fileFindings(a, who, deps, cwd) : null;
  const register = file && file.findings.push(...registerFindings(a, file.story, who, { bd, verifyRecord }));
  if (file) {
    const { story, findings } = file;
    // the feature map (blast radius from the feature's side, before code): reached features must be
    // decided (R-35); a fault in the map reads reach-not-computed
    const storyText = fs.readFileSync(path.resolve(cwd, a.story), 'utf8');
    const reach = storyReach(productRepo(who), storyText);
    const ownerRecord = (rid) => require('./lib/gate-context.js').ownerRecord(who.root, rid, verifyRecord, { about: { items: [] } });
    findings.push(...ID.check({ text: storyText, reach, root: who.root, ownerRecord }), ...ID.share(reach).findings, ...fenceFindings(productRepo(who), reach, storyText, ownerRecord));
    const map = mapLines(who, path.resolve(cwd, a.story));
    const out = render(path.basename(a.story), findings, { hash: G.storyHash(story) }, a.flags.has('json'));
    return { code: findings.some((f) => f.level === 'block') ? 1 : 0, out: a.flags.has('json') ? JSON.stringify({ ...JSON.parse(out), reach, map }) : `${out}\n${reachLines(reach)}\n${map.join('\n')}` };
  }
  const id = a._[0];
  if (!id) return { code: 2, out: USAGE };
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root });
  const found = require('./lib/bd.js').lookupBead(store, id);
  if (!found.bead) return { code: 1, out: `ready.js: ${require('./lib/bd.js').lookupProblem(id, found)}` };
  let bead = found.bead;
  if (Object.keys(ANSWERS).some((k) => a[k] !== undefined)) {
    const given = answer(a, bead, who, store, now);
    if (given.code || !a.flags.has('record')) return given;
    bead = store.show(id); // --record with it: what still lacks is refused below
  }
  const inp = gateInputs(who.root, bead, { bd: store, team: who.team });
  if (!inp.story) return { code: 1, out: `ready.js: ${id} has no readable story file (metadata story_file under .delivery/stories/)` };
  const judged = await judgeShippable(inp.story, inp.surface, who, deps).catch(() => null);
  const record = a.flags.has('record');
  // the pre-check reports only; nothing was claimed, so not-ready and scope drift are not findings here
  const findings = [...forSurface(G.readyFindings({ story: inp.story, surfaces: inp.surfaces, surfaceMissing: inp.surfaceMissing, bead, judged, checkScript: inp.checkScript }), { root: who.root, initiative: inp.initiative, story: inp.story, bead }),
    ...G.claimDivergence({ story: inp.story, bead, parent: inp.parent, parentStory: inp.parentStory }).filter((f) => f.code !== 'not-ready' && f.code !== 'criteria-changed')];
  const early = [a.before_check, a.waits_for, a.check_on].some((x) => x !== undefined) ? beforeCheck(a, bead, who, { verifyRecord, initiative: inp.initiative }) : null;
  const action = early && early.refused ? 'refuse' : null;
  if (action === 'refuse') return { code: 1, out: `ready.js: ${id} is not recorded: ${early.refused}` };
  // the item as it is read from here on: with the owner's permission on it, where one was given now
  const current = early ? { ...bead, metadata: { ...(bead.metadata || {}), before_check: early.permit } } : bead;
  const asm = A.forStory(who.root, current, { bd: store, team: who.team, verifyRecord, storyId: (current.metadata || {}).story || String(inp.story.meta.id || '') });
  const assumed = findings.push(...asm.findings);
  // what the story does to the features it reaches: each decided before it is ready
  const sf = (current.metadata || {}).story_file;
  let storyText = '';
  try { storyText = fs.readFileSync(path.join(who.root, '.delivery', 'stories', String(sf)), 'utf8'); } catch (err) { storyText = ''; }
  const reach = storyReach(productRepo(who), storyText);
  const impact = ID.share(reach);
  const about = { items: [current.id] };
  const inTables = new Map(); // the records the story's rows cite, with their answers: kept on the item at --record
  const ownerRecord = (rid) => {
    const v = require('./lib/gate-context.js').tableRecord(who.root, rid, verifyRecord, [current]);
    if (v.ok) inTables.set(rid, v);
    return v;
  };
  findings.push(...ID.check({ text: storyText, reach, root: who.root, ownerRecord }), ...impact.findings, ...fenceFindings(productRepo(who), reach, storyText, ownerRecord));
  const extra = impact.line ? { impact: impact.line } : {};
  extra.map = mapLines(who, path.join(who.root, '.delivery', 'stories', String(sf)));
  // why it is worth doing now, asked once: at the first record of an open item, the step every item with a story passes
  const recording = record && !writerProblem(who);
  const ctx = CW.asked(current) ? whatExists(who, store) : null;
  if (ctx) {
    const item = { ...current, size: inp.story.meta.size };
    const left = CW.lacks(item, ctx);
    if (left.length) {
      findings.push({ level: recording ? 'block' : 'warn', code: 'answers-missing', rule: 'R-41', detail: `${CW.lackText(left)}${ctx.unread}${recording ? '' : ' (--record refuses it)'}` });
      extra.run = cmdOf(who, CW.supply(id, left));
    } else extra.owner = CW.sentence(item, ctx);
  }
  const lookBack = ctx && findings.push(...lookBackFindings(ctx, current, who, store, { recording, verifyRecord }));
  const m = current.metadata || {};
  // whose records the citations are (lib/gate-context.js citedFrom): the tables', the owner's for changed criteria, and the permission's
  const marks = (v) => {
    const kept = [...inTables, ...(v ? [[a.owner_record, v]] : []), ...(early && early.from ? [[early.permit.record, early]] : [])]
      .reduce((b, [rid, verdict]) => (verdict.from ? { metadata: citedFrom(b, rid, verdict) } : b), current);
    return kept === current ? {} : kept.metadata;
  };
  const write = (cited, v, rest) => store.update(id, { metadata: { ...m, ...cited, ...marks(v), ...rest, ...assumptionStamp(asm, current) } });
  if (record && !findings.some((f) => f.level === 'block')) {
    const wp = writerProblem(who);
    if (wp) return { code: 1, out: `ready.js: ${wp}` };
    const hash = G.storyHash(inp.story);
    const changed = m.ready_hash && m.ready_hash !== hash;
    let v = null;
    // a record given with unchanged criteria is stored as theirs too, so it is checked as well
    if (changed || (a.owner_record && a.owner_record !== m.ready_record)) {
      // the owner's record: a peer agent's message is never one (PR 54 review B-1)
      v = a.owner_record ? require('./lib/gate-context.js').ownerRecord(who.root, a.owner_record, verifyRecord, { about, citing: current }) : null;
      if (!v || !v.ok) return { code: 1, out: !changed ? `ready.js: ${id} is not recorded: ${v.why}.\nCite a record of the owner's words about it, or none: ${cmdOf(who, `${id} --record`)}` : `ready.js: ${id}'s criteria changed since they were made ready (D1).\nRe-record with an owner record: ${cmdOf(who, `${id} --record --owner-record <dec-...>`)}${v ? ` (${v.why})` : ''}` };
    }
    const cited = [...new Set([...(m.ready_cited || []), ...inTables.keys()])];
    // when the owner's record was given, which is what a pin is compared with: a plain re-record keeps the old
    // record but moves ready_at, and must not make an old record read as newer than the pin
    const at = now || new Date().toISOString();
    const recordAt = v ? at : m.ready_record && (m.ready_record_at || m.ready_at);
    write({ ready_cited: cited }, v, { ready_hash: hash, ready_at: at, ...(a.owner_record ? { ready_record: a.owner_record } : {}), ...(recordAt ? { ready_record_at: recordAt } : {}) });
    // new agreed criteria need new evidence: an earlier verification no longer stands
    if (changed && (current.labels || []).includes(G.STATE.verified)) store.update(id, { removeLabels: [G.STATE.verified] });
    // what is still wrong stays in the ledger; what was fixed is resolved
    const warns = findings.filter((x) => x.level === 'warn');
    for (const f of warns) {
      const row = W.record(who.root, { kind: f.code, rule: f.rule, bead: id, detail: f.detail, raisedBy: who.instance, instance: who.instance, now });
      if (row) f.warning = row.id;
    }
    W.resolve(who.root, { bead: id, kinds: READY_KINDS, still: warns.map((f) => f.detail), by: who.instance, instance: who.instance, reason: 'resolved: ready.js --record found it fixed', now });
    extra.recorded = hash;
    if (whose(v)) extra.owner_record = `${a.owner_record}${whose(v)}`;
  }
  return { code: findings.some((f) => f.level === 'block') ? 1 : 0, out: render(id, findings, extra, a.flags.has('json')) };
}

module.exports = { main, productRepo, reachOf, featureLine };

if (require.main === module) {
  main(process.argv.slice(2)).then((r) => { process.stdout.write(`${r.out}\n`); process.exitCode = r.code; },
    (err) => { process.stderr.write(`ready.js: ${err.message}\n${USAGE}\n`); process.exitCode = 2; });
}
