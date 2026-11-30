#!/usr/bin/env node
// scripts/ready.js — the ready gate (R-10, R-19, R-35) on one story.
//   ready.js <bead> [--record [--owner-record dec-...]] [--json] [--project <root>]
//   ready.js --story <story file> [--initiative <slug>] [--json] [--project <root>]
//   ready.js --sprint <story file>... [--project <root>]   the impact a sprint declaration puts to the owner
// Missing sections (but for Impact decisions, R-35) and mechanism-worded criteria are warnings, a divergence (D1, D2, D4) is a block:
// criteria resting on an external-host assumption still assumed, or on a spike result its decision
// owner has not acknowledged, or on a refuted assumption (the register, lib/assumptions.js).
// Without --record it only reports. --record (the Delivery Manager's role session) stamps the hash of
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
const { whoAmI, gateInputs, writerProblem } = require('./lib/gate-context.js');
const A = require('./lib/assumptions.js');
const ID = require('./lib/impact-decisions.js');

// the warnings a ready check raises; --record resolves the ones it no longer finds
const READY_KINDS = ['owners-ask', 'surface-missing', 'surface-unnamed', 'placeholder', 'no-criteria', 'mechanism', 'probe', 'reality-check-required', 'measurement-plan', 'shippable-unit', 'shippable-judge', 'not-ready', 'child-scope', 'assumption-unobserved', 'spike-unacked', 'assumption-refuted', 'assumption-unverified', 'impact-undecided', 'impact-large', 'fence-missing'];

// What a customer sees is asked only of a story with a customer surface: one it names, or its
// initiative's surface.json (a broken one still counts, so it is still reported)
const CUSTOMER_KINDS = ['surface-missing', 'mechanism', 'probe', 'measurement-plan', 'shippable-unit'];
function forSurface(findings, { root, initiative, story, bead }) {
  const declared = G.storySurface(story, bead, []).id || (initiative && fs.existsSync(require('./lib/surface.js').surfaceFile(root, initiative)));
  return declared ? findings : findings.filter((f) => !CUSTOMER_KINDS.includes(f.code));
}

const USAGE = 'usage: ready.js <bead> [--record [--owner-record dec-...]] [--json] | ready.js --story <file> [--initiative <slug>] | ready.js --sprint <file>...';

function parse(argv) {
  const out = { _: [], flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--record' || a === '--json' || a === '--sprint') out.flags.add(a.slice(2));
    else if (['--owner-record', '--story', '--initiative', '--project'].includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2).replace('-', '_')] = argv[++i]; }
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

function render(id, findings, extra, json) {
  if (json) return JSON.stringify({ id, ready: !findings.some((f) => f.level === 'block'), findings, ...extra }, null, 2);
  const blocks = findings.filter((f) => f.level === 'block');
  const head = blocks.length ? `${id}: not ready (${blocks.length} divergence(s))` : `${id}: ready${findings.length ? ` with ${findings.length} warning(s)` : ''}`;
  return [head, ...findings.map((f) => `  ${f.level} ${f.rule} ${f.code}: ${f.detail}${f.warning ? ` [${f.warning}]` : ''}`), ...(extra.impact ? [`  ${extra.impact}`] : []), ...(extra.recorded ? [`  recorded criteria hash ${extra.recorded}`] : [])].join('\n');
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

async function main(argv, { cwd = process.cwd(), env = process.env, bd, now, verifyRecord, ask, who: given } = {}) {
  const a = parse(argv);
  const who = given || whoAmI({ cwd, env, project: a.project });
  if (!who.root) return { code: 2, out: 'ready.js: no project found; pass --project <root>' };
  const deps = { ask };
  if (a.flags.has('sprint')) {
    if (!a._.length || a.story || a.flags.has('record')) return { code: 2, out: USAGE };
    const stories = [];
    for (const file of a._) {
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
    return { code: 0, out: a.flags.has('json') ? JSON.stringify(r) : r.lines.join('\n') };
  }
  if (a.story) {
    const story = G.parseStory(fs.readFileSync(path.resolve(cwd, a.story), 'utf8'));
    const s = a.initiative ? loadSurface(who.root, a.initiative) : { surfaces: [], missing: true, problems: [] };
    const { surface } = G.storySurface(story, null, s.surfaces);
    const judged = await judgeShippable(story, surface, who, deps).catch(() => null);
    const findings = forSurface(G.readyFindings({ story, surfaces: s.surfaces, surfaceMissing: s.missing || s.problems.length > 0, judged }), { root: who.root, initiative: a.initiative, story });
    // the register too (D4): the story by its frontmatter id, in the named initiative (Copilot 964)
    const sid = String(story.meta.id || '');
    if (a.initiative && sid) {
      const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root });
      findings.push(...A.forStory(who.root, { id: sid, metadata: { story: sid } }, { bd: store, team: who.team, verifyRecord, initiative: a.initiative }).findings);
    }
    // the feature map (blast radius from the feature's side, before code): reached features must be
    // decided (R-35); a fault in the map reads reach-not-computed
    const storyText = fs.readFileSync(path.resolve(cwd, a.story), 'utf8');
    const reach = storyReach(productRepo(who), storyText);
    const ownerRecord = (rid) => require('./lib/gate-context.js').ownerRecord(who.root, rid, verifyRecord);
    findings.push(...ID.check({ text: storyText, reach, root: who.root, ownerRecord }), ...ID.share(reach).findings, ...fenceFindings(productRepo(who), reach, storyText, ownerRecord));
    const out = render(path.basename(a.story), findings, { hash: G.storyHash(story) }, a.flags.has('json'));
    return { code: findings.some((f) => f.level === 'block') ? 1 : 0, out: a.flags.has('json') ? JSON.stringify({ ...JSON.parse(out), reach }) : `${out}\n${reachLines(reach)}` };
  }
  const id = a._[0];
  if (!id) return { code: 2, out: USAGE };
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root });
  const found = require('./lib/bd.js').lookupBead(store, id);
  if (!found.bead) return { code: 1, out: `ready.js: ${require('./lib/bd.js').lookupProblem(id, found)}` };
  const bead = found.bead;
  const inp = gateInputs(who.root, bead, { bd: store, team: who.team });
  if (!inp.story) return { code: 1, out: `ready.js: ${id} has no readable story file (metadata story_file under .delivery/stories/)` };
  const judged = await judgeShippable(inp.story, inp.surface, who, deps).catch(() => null);
  const record = a.flags.has('record');
  // the pre-check reports only; nothing was claimed, so not-ready and scope drift are not findings here
  const findings = [...forSurface(G.readyFindings({ story: inp.story, surfaces: inp.surfaces, surfaceMissing: inp.surfaceMissing, bead, judged, checkScript: inp.checkScript }), { root: who.root, initiative: inp.initiative, story: inp.story, bead }),
    ...G.claimDivergence({ story: inp.story, bead, parent: inp.parent, parentStory: inp.parentStory }).filter((f) => f.code !== 'not-ready' && f.code !== 'criteria-changed')];
  const asm = A.forStory(who.root, bead, { bd: store, team: who.team, verifyRecord, storyId: (bead.metadata || {}).story || String(inp.story.meta.id || '') });
  findings.push(...asm.findings);
  // what the story does to the features it reaches: each decided before it is ready
  const sf = (bead.metadata || {}).story_file;
  let storyText = '';
  try { storyText = fs.readFileSync(path.join(who.root, '.delivery', 'stories', String(sf)), 'utf8'); } catch (err) { storyText = ''; }
  const reach = storyReach(productRepo(who), storyText);
  const impact = ID.share(reach);
  const ownerRecord = (rid) => require('./lib/gate-context.js').ownerRecord(who.root, rid, verifyRecord);
  findings.push(...ID.check({ text: storyText, reach, root: who.root, ownerRecord }), ...impact.findings, ...fenceFindings(productRepo(who), reach, storyText, ownerRecord));
  const extra = impact.line ? { impact: impact.line } : {};
  if (record && !findings.some((f) => f.level === 'block')) {
    const wp = writerProblem(who);
    if (wp) return { code: 1, out: `ready.js: ${wp}` };
    const hash = G.storyHash(inp.story);
    const m = bead.metadata || {};
    const changed = m.ready_hash && m.ready_hash !== hash;
    if (changed) {
      // the owner's record: a peer agent's message is never one (PR 54 review B-1)
      const v = a.owner_record ? require('./lib/gate-context.js').ownerRecord(who.root, a.owner_record, verifyRecord) : null;
      if (!v || !v.ok) return { code: 1, out: `ready.js: ${id}'s criteria changed since they were made ready (D1).\nRe-record with an owner record: ready.js ${id} --record --owner-record <dec-...>${v ? ` (${v.why})` : ''}` };
    }
    // the assumptions ready was recorded on: a later refutation holds the story until ready is re-recorded
    const stamp = asm.links.length || m.ready_assumptions ? { ready_assumptions: [...new Set(asm.links.map((l) => l.a.id))] } : {};
    store.update(id, { metadata: { ...m, ready_hash: hash, ready_at: now || new Date().toISOString(), ...(a.owner_record ? { ready_record: a.owner_record } : {}), ...stamp } });
    // new agreed criteria need new evidence: an earlier verification no longer stands
    if (changed && (bead.labels || []).includes(G.STATE.verified)) store.update(id, { removeLabels: [G.STATE.verified] });
    // what is still wrong stays in the ledger; what was fixed is resolved
    const warns = findings.filter((x) => x.level === 'warn');
    for (const f of warns) {
      const row = W.record(who.root, { kind: f.code, rule: f.rule, bead: id, detail: f.detail, raisedBy: who.instance, instance: who.instance, now });
      if (row) f.warning = row.id;
    }
    W.resolve(who.root, { bead: id, kinds: READY_KINDS, still: warns.map((f) => f.detail), by: who.instance, instance: who.instance, reason: 'resolved: ready.js --record found it fixed', now });
    extra.recorded = hash;
  }
  return { code: findings.some((f) => f.level === 'block') ? 1 : 0, out: render(id, findings, extra, a.flags.has('json')) };
}

module.exports = { main, productRepo, reachOf };

if (require.main === module) {
  main(process.argv.slice(2)).then((r) => { process.stdout.write(`${r.out}\n`); process.exitCode = r.code; },
    (err) => { process.stderr.write(`ready.js: ${err.message}\n${USAGE}\n`); process.exitCode = 2; });
}
