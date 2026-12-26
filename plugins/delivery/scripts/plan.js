#!/usr/bin/env node
// scripts/plan.js — what the team can still finish, and what to start next (R-34, R-41, R-31).
//   plan.js budget [--json]            remaining against needed: the owner-set budget, spend so far,
//                                      in-flight work, and each area's current wave with its reserve
//   plan.js select [--record] [--json] ranks every open item that could be next, or says why it is left
//                                      out: linked fixes and security fixes first, then by what
//                                      each item draws on, leaves behind and brings to a customer
//                                      (lib/compounding.js), then priority, score and size; it asks for the
//                                      answers of a few unanswered items at a time; the budget decides
//                                      what may start now. --record (the Delivery Manager) writes the
//                                      score and reasons on the chosen bead and the warnings in the ledger
//   plan.js today [--json]             the Chief of Staff's ranked plan for the day, from the record only:
//                                      owner steps due, stops, blocking unknowns, the next work
//                                      (select), pull requests waiting, reality checks pending; each
//                                      item names its role and its one action. Appends the dated plan record
//   plan.js brief [--limit <n>]        the owner's briefing in plain words: outcome first, no ids, at most
//                                      briefing_lines, ending "Ask for details on any item"
//   plan.js routed [--json]            today's items not yet sent to their role, and any sent to the wrong one
// With the typed judge on, builds_on_verified and is_fix are asked as advisory input.
// Exit codes: 0 ok; 1 refused; 2 usage.
const W = require('./lib/waves.js');
const B = require('./lib/budget.js');
const U = require('./lib/usage.js');
const { whoAmI, writerProblem } = require('./lib/gate-context.js');

const USAGE = 'usage: plan.js budget [--json] | plan.js select [--record] [--json] | plan.js today [--json] | plan.js brief [--limit <lines>] | plan.js routed [--json]';
const n1 = B.n1;
const CW = require('./lib/compounding.js');
const SHOWN = 10; // ranked items told in full
const FEW = 5; // items with their answers that are enough to choose from

function budgetLines(st, A, team) {
  const t = st.table;
  const lines = [];
  if (st.set) {
    lines.push(`Budget: ${B.units(st.remaining)} of ${n1(st.total)} left (${n1(st.weeklyPct)}% of the week used; counted from ${st.source}); work already started holds ${n1(st.inflightNeed)}, so ${B.units(st.free)} free. Level: ${st.level}${st.leanAt !== null ? `; lean at ${st.leanAt}% of the week` : ''}.`);
    lines.push(B.BUDGET_SCOPE);
    if (st.partial) lines.push('The spend figure is partial: the transcript scan ran out of time and finishes on the next check.');
    if (st.nearLimit) lines.push('Near the limit: finish what is in flight; only linked fixes that fit start.');
    else if (st.lean) lines.push('Lean mode: one story at a time team-wide, no new builders, finish the current wave.');
  } else lines.push('Budget: not set by the owner, so budget checks only warn (the Chief of Staff asks: goal.js ask budget.weekly_units <n>).');
  lines.push(`Estimates: S ${t.units.S}, M ${t.units.M}, L ${t.units.L} units on sonnet (opus x${U.MODEL.opus}, haiku x${U.MODEL.haiku}), reserve ${Math.round(t.reserve * 100)}%${t.overridden.length ? ` (owner-set: ${t.overridden.join(', ')})` : ' (seed values)'}.`);
  for (const x of A.values()) {
    if (!x.current) continue;
    const stories = x.waves.get(x.current);
    const need = stories.reduce((m, b) => m + (B.inFlight(b) ? B.stillNeeds(b, B.estimate(b, { t, team }), t) : B.estimate(b, { t, team }).units * (1 + t.reserve) * (W.finished(b) ? 0 : 1)), 0);
    // what other areas' work in flight already holds is not available to this wave (Copilot 660)
    const own = stories.filter(B.inFlight).reduce((m, b) => m + B.stillNeeds(b, B.estimate(b, { t, team }), t), 0);
    const available = st.set ? st.remaining - (st.inflightNeed - own) : 0;
    const fit = !st.set ? '' : need <= available ? ': fits' : `: does not fit (short by ${n1(need - Math.max(0, available))})`;
    lines.push(`- ${W.waveLine(x)}; still needs ${n1(need)} units with the reserve${fit}`);
  }
  return lines;
}

async function main(argv, { cwd = process.cwd(), env = process.env, who: given, bd: givenBd, now, budget, budgetOpts, ask, gh, ci, pending, building } = {}) {
  const args = argv.filter((a) => !['--json', '--record'].includes(a));
  const json = argv.includes('--json');
  const recordIt = argv.includes('--record');
  const pi = args.indexOf('--project');
  const project = pi >= 0 ? args.splice(pi, 2)[1] : undefined;
  const li = args.indexOf('--limit');
  const limit = li >= 0 ? Number(args.splice(li, 2)[1]) : undefined;
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) return { code: 2, out: `plan.js: --limit needs a whole number of lines\n${USAGE}` };
  const [cmd] = args;
  const who = given || whoAmI({ cwd, env, project });
  if (!who.root) return { code: 2, out: 'plan.js: no project found; pass --project <root>' };
  // the day's plan is the Chief of Staff's own project's: never another one named on the command line
  if (cmd === 'today' && project !== undefined && require('path').resolve(project) !== require('path').resolve(who.root)) return { code: 1, out: 'plan.js: the plan is for your own project.\nRun it there: `plan.js today`' };
  if (['today', 'brief', 'routed'].includes(cmd)) return daily(cmd, who, { bd: givenBd, now, budget, budgetOpts, gh, ci, json, limit, pending, building, env });
  if (!['budget', 'select'].includes(cmd)) return { code: 2, out: USAGE };
  if (recordIt) { const p = writerProblem(who); if (p) return { code: 1, out: `plan.js: ${p}` }; }
  const store = givenBd || require('./lib/bd.js').makeBd({ cwd: who.root });
  const bd = givenBd || require('./lib/bd.js').onceBd(store); // a bd call for each bead took minutes on several hundred
  let stories;
  try { stories = bd.list({ label: 'story', all: true }); } catch (err) { return { code: 1, out: `plan.js: bd could not be read (${String(err.message).split('\n')[0]}).\nCheck: \`bd where\`` }; }
  const ctx = W.contextFor(who.root, { bd, team: who.team, beads: stories, budget, now, budgetOpts });
  const st = ctx.budget;
  const A = W.areas(stories);

  if (cmd === 'budget') {
    if (json) return { code: 0, out: JSON.stringify({ ...st, waves: [...A.values()].filter((x) => x.current).map((x) => ({ area: x.area, wave: x.current, line: W.waveLine(x) })) }, null, 2) };
    return { code: 0, out: budgetLines(st, A, who.team).join('\n') };
  }

  // select
  let sel;
  try { sel = W.selectRanked(bd, stories, ctx); } catch (err) { return { code: 1, out: `plan.js: bd could not be read (${String(err.message).split('\n')[0]}).\nCheck: \`bd where\`` }; }
  const { ranked, left, deferred, byId } = sel;
  // the typed judge, advisory: is_fix on labelled fixes, builds_on_verified on the top three
  const J = require('./lib/judge.js');
  const cfg = J.judgeConfig(who.team, env);
  const asker = ask || (cfg.enabled ? (q, state) => J.ask(q, state, { config: cfg, env, projectRoot: who.root, gate: 'plan.js' }) : null);
  if (asker) {
    const verified = stories.filter((b) => require('./lib/gates.js').stateOf(b) === 'verified').slice(0, 20).map((b) => `${b.id}: ${b.title}`).join('\n') || 'none';
    for (const r of ranked.filter((x) => !x.refused).slice(0, 3)) {
      const b = byId.get(r.id);
      const fix = ctx.fixOf(b);
      try {
        const j = await asker('builds_on_verified', { candidate: `${b.id}: ${b.title}`, labels: (b.labels || []).join(', '), linked_item: fix.link || 'none', context: r.reasons.join('; ') || 'none', verified_work: verified });
        if (j && j.answer) { r.judge = { builds_on_verified: j.answer, confidence: j.confidence ?? null }; r.reasons.push(`judge: ${j.answer} (advisory)`); }
      } catch (err) { /* advisory */ }
    }
    for (const r of ranked.filter((x) => { const b = byId.get(x.id); return W.FIX_LABELS.some((l) => (b.labels || []).includes(l)); })) {
      const b = byId.get(r.id);
      const fix = ctx.fixOf(b);
      try {
        const j = await asker('is_fix', { candidate: `${b.id}: ${b.title}`, linked_item: fix.link || 'none', context: r.reasons.join('; ') || 'none' });
        if (j && typeof j.p === 'number') {
          r.judge = { ...(r.judge || {}), is_fix: j.p };
          if (j.p < 0.5) r.warnings.push(`the typed judge reads this as not a fix (p ${j.p.toFixed(2)}, advisory)`);
        }
      } catch (err) { /* advisory */ }
    }
  }
  const chosen = ranked.find((r) => W.offered(r, byId.get(r.id))) || null;
  let recorded = null;
  if (recordIt) {
    const Wn = require('./lib/warnings.js');
    for (const r of ranked.filter((x) => W.planned(byId.get(x.id)))) for (const w of r.warnings) Wn.record(who.root, { kind: 'selection', rule: 'R-41', bead: r.id, detail: w, raisedBy: who.instance, instance: who.instance, now });
    if (chosen) {
      const b = byId.get(chosen.id);
      const selection = { tier: chosen.tier, score: chosen.score, reasons: chosen.reasons, ...(chosen.judge ? { judge: chosen.judge } : {}), budget: st.set ? st.level : 'not set', at: now || new Date().toISOString(), by: who.instance || null };
      try { store.update(chosen.id, { metadata: { ...(b.metadata || {}), selection } }); recorded = chosen.id; } catch (err) { return { code: 1, out: `plan.js: the selection was not recorded on ${chosen.id} (${String(err.message).split('\n')[0]}).\nRetry: \`plan.js select --record\`` }; }
    }
  }
  if (json) return { code: 0, out: JSON.stringify({ budget: st.set ? { level: st.level, remaining: st.remaining, free: st.free } : null, chosen: chosen && chosen.id, recorded, ranked, left: Object.fromEntries(Object.entries(left).map(([k, v]) => [k, v.map((b) => b.id)])), deferred: deferred.map((b) => b.id) }, null, 2) };
  const lines = [`Selection (${st.set ? `budget ${st.level}, ${B.units(st.free)} free` : 'no owner-set budget: nothing is refused on budget'}):`];
  const G = require('./lib/goal.js');
  const switched = G.newWork(who.root);
  if (switched.off) lines.push(`New work is off: ${G.newWorkOffLine(switched)}. Only what is under way, urgent repairs and items the owner names are offered.`);
  const own = who.team && who.team.prefix ? `${who.team.prefix}-` : '';
  const ids = (list) => list.map((b) => (own && b.id.startsWith(own) ? b.id.slice(own.length) : b.id)).join(', ');
  const called = (r) => `${r.id} "${r.title}" (${[...(r.tier === 1 ? ['fix'] : r.tier === 3 ? ['new area'] : []), `P${r.priority}`].join(', ')})`;
  const next = ranked.filter((r) => !r.refused && !r.ask);
  next.slice(0, SHOWN).forEach((r, i) => lines.push(`${i + 1}. ${called(r)}${r.reasons.length ? `: ${r.reasons.join('; ')}` : ''}`));
  if (next.length > SHOWN) lines.push(`Then: ${ids(next.slice(SHOWN))}`);
  const asks = ranked.filter((r) => r.ask && !r.held);
  // a few are enough to choose from: while they wait nobody is asked about more, but for the most urgent
  const few = asks.filter((r, i) => i < FEW - next.filter((x) => x.tier !== 1).length || r.priority === 0);
  if (few.length) {
    lines.push(`${next.length ? '' : 'No item has its answers yet. '}Answer these next (the Product Manager); the answers rank them:`);
    for (const r of few) {
      const say = r.worth.some(Boolean) ? [r.lacks] : [...(r.supply.includes('--leaves') ? [] : ['a small bug needs no --leaves']), ...(r.supply.includes('--name') ? ['its title is technical: add --name "<what it is, as a customer says it>"'] : [])];
      lines.push(`- ${called(r)}${say.length ? `: ${say.join('; ')}` : ''}`);
    }
    lines.push(`  Run for each: ${require('./lib/reviews.js').cmd('ready.js', CW.supply('<item>', CW.ASKS.map((ask) => ({ ask }))).replace(/^ready\.js /, ''), who.root)}`, ...require('./ready.js').featureLine(who).map((l) => `  ${l}`));
  }
  const later = asks.filter((r) => !few.includes(r));
  if (later.length) lines.push(`Not asked about yet (${later.length}): ${[...new Set(later.map((r) => r.priority))].sort().map((p) => `P${p}: ${ids(later.filter((r) => r.priority === p))}`).join('; ')}`);
  const refused = ranked.filter((r) => r.held);
  if (refused.length) { lines.push('Not now:'); for (const r of refused) lines.push(`- ${r.id}: ${r.refused}`); }
  const out = Object.keys(W.LEFT).filter((k) => left[k]);
  const parked = deferred.filter((b) => !CW.unanswered(CW.lacks(b)));
  if (out.length || deferred.length) lines.push('Left out:', ...out.map((k) => `- ${W.LEFT[k]} (${left[k].length}): ${ids(left[k])}`), ...(deferred.length ? [`- deferred (${deferred.length})${parked.length ? `, with their answers: ${ids(parked)}` : ''}`] : []));
  lines.push(...require('./lib/warnings.js').uncheckedLines(who.root));
  const warns = [...next.slice(0, SHOWN), ...few].flatMap((r) => r.warnings.map((w) => `${r.id}: ${w}`));
  if (warns.length) { lines.push('Warnings:'); for (const w of warns) lines.push(`- ${w}`); }
  if (!ranked.length) lines.push('Nothing ready.');
  if (recorded) lines.push(`Recorded the selection on ${recorded}.`);
  return { code: 0, out: lines.join('\n') };
}

// ---- the Chief of Staff's day (lib/daily-plan.js) ----
// The headline of building.js for what this Chief of Staff answers for: its own project and each product it serves
// (the products on this host's list whose committed team.json names it in served_by, as upgrade-teams.js and the
// owner's stop read them): beads in progress against the sessions that are open (open: the list, as daily() read it). "Nothing is being built" said of
// the caller's project alone was false while a served product's builder worked. With more than one product the
// line names them; when the served products could not be listed it names the one project it read and says why.
// A read that fails is said, never skipped. building: { live, roots, rootDeps, ...deps } for a test (roots: the
// products to read, the caller's own first; rootDeps: the host list to find them in; neither: the caller's own
// alone); a test run without `building` has no line.
// the caller's own project and the products it serves; unlisted: why those could not be listed
function productsOf(who, { building = {}, env }) {
  if (building.roots) return { roots: building.roots, unlisted: null };
  // a test that hands in the open sessions reads no host list: it names the products itself (roots), gives the
  // host list to read (rootDeps, as lib/team-versions.js productRoots takes it), or reads its own alone
  if (building.live !== undefined && !building.rootDeps) return { roots: [who.root], unlisted: null };
  try {
    const t = require('./lib/team-versions.js').productRoots({ own: who.root, all: false, deps: { env, ...(building.rootDeps || {}) } });
    return { roots: t.roots && t.roots.length ? t.roots : [who.root], unlisted: t.refused || (t.left && t.left[0]) || null };
  } catch (err) { return { roots: [who.root], unlisted: String(err && err.message).split('\n')[0].slice(0, 100) }; }
}

// the steps the served products hold for a yes, each with its product, and the products whose queue cannot be read
function servedHeld(who, roots, { env, live }) {
  const path = require('path');
  const Q = require('./lib/owner-queue.js');
  const held = [];
  const unread = [];
  for (const r of roots.filter((x) => path.resolve(x) !== path.resolve(who.root))) {
    let product = path.basename(r);
    try {
      product = require('./lib/manifest.js').loadManifest(r).team.project;
      // the queue's reader takes a folder it cannot list as empty, so that is asked first
      try { require('fs').readdirSync(Q.dirOf(r)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      held.push(...Q.withChats(r, Q.open(r).filter((s) => s.refusal), { env, live }).map((s) => ({ ...s, product })));
    } catch (err) { unread.push(product); }
  }
  return { held, unread };
}

function buildingLine(who, { bd, now, building = {}, open, env }) {
  const B = require('./building.js');
  const path = require('path');
  try {
    const live = building.live !== undefined ? building.live : open;
    const at = now ? Date.parse(now) : Date.now();
    const { roots, unlisted } = productsOf(who, { building, env });
    // the caller's own project reads through the store the brief already holds; a served product through its own
    const products = roots.map((r) => B.readProduct(r, live, at, { bd: (x) => (path.resolve(x) === path.resolve(who.root) ? bd : require('./lib/bd.js').makeBd({ cwd: x, timeoutMs: 15000 })), ...building }));
    const head = B.headline(products);
    if (products.length > 1) return `${head} That covers ${products[0].product} and the ${products.length - 1 === 1 ? 'product' : `${products.length - 1} products`} it serves (${products.slice(1).map((p) => p.product).join(', ')}).`;
    return unlisted ? `${head} That covers ${products[0].product} only: the products it serves could not be listed (${unlisted}).` : head;
  } catch (err) { return `Not known what is being built: could not read it (${String(err && err.message).split('\n')[0].slice(0, 100)}).`; }
}

// the owner's break glass since the last briefing, his team's and those it serves, and the version the machine is held on
// (said in one project of the machine); '' when there is neither
function glassLine(root, prev, { now, env }) {
  let held = '';
  try { held = require('./lib/go-back.js').heldFor(root, { now, env }) || ''; } catch (err) { held = `Whether this machine is held on a version is not known: ${String(err && err.message).split('\n')[0].slice(0, 160)}.`; }
  if (held) held = ` ${held}`;
  try {
    const BG = require('./lib/break-glass.js');
    const t = now ? Date.parse(now) : Date.now();
    const l = BG.toldSince(root, (prev && Date.parse(prev.at)) || t - 24 * BG.HOUR, { now, env });
    return l.length ? `${held} Break glass, on your word: ${l.join('; ')}.` : held;
  } catch (err) { return `${held} Whether break glass was used is not known: ${String(err && err.message).split('\n')[0].slice(0, 160)}.`; }
}

const ROUTE_HINT = 'Send each item to its role with SendMessage, carrying its reference in [brackets]; `plan.js routed` lists what is not sent yet.';
function daily(cmd, who, { bd: givenBd, now, budget, budgetOpts, gh, ci, json, limit: asked, pending, building, env = process.env }) {
  const DP = require('./lib/daily-plan.js');
  if (cmd === 'routed') {
    const u = DP.unrouted(who.root, { now });
    if (json) return { code: 0, out: JSON.stringify(u, null, 2) };
    if (!u.plan) return { code: 0, out: 'No plan for today yet: `plan.js today`' };
    const lines = [u.open.length ? `${u.open.length} of ${u.total} items not sent yet:` : `All ${u.total} items sent to their roles.`];
    for (const it of u.open) lines.push(`- ${DP.ROLE_WORD[it.role] || it.role} (${it.instance}): ${it.action} [${it.ref}]`);
    for (const m of u.misroutes) lines.push(`Misrouted: ${m.key} went to ${m.to || 'an unknown session'}; send it to its role.`);
    return { code: 0, out: lines.join('\n') };
  }
  if (cmd === 'today' && who.roleId !== 'chief-of-staff') return { code: 1, out: 'plan.js: the Chief of Staff writes the day\'s plan.\nMessage the Chief of Staff, or read it: `plan.js routed`' };
  const bd = givenBd || require('./lib/bd.js').onceBd(require('./lib/bd.js').makeBd({ cwd: who.root }));
  // the open sessions, read once: for the stalls, and for what is being built. A test run that hands in none reads none
  // (it would read this host's real ones).
  const quietRun = building === undefined && require('./lib/service-directory.js').isTestRun(env);
  const live = building && building.live !== undefined ? building.live : quietRun ? undefined : require('./watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  let f;
  // a record that cannot be read refuses the plan and the brief: no snapshot from a failed read (B2)
  try { f = DP.facts(who.root, { bd, team: who.team, now, gh, ci, budget, budgetOpts, pending, live, env }); } catch (err) {
    if (!(err instanceof DP.ReadError)) throw err;
    return { code: 1, out: `plan.js: ${err.message}.\nCheck: \`${err.hint}\`` };
  }
  if (cmd === 'brief') {
    const own = require('./lib/goal.js').value(who.root, 'briefing_lines', { warn: false }) || 12;
    const limit = asked ? Math.min(asked, own) : own;
    // on the first line, so that no limit on lines drops it
    const withGlass = (l) => [`${l[0]}${glassLine(who.root, DP.previous(who.root, DP.today(now)), { now, env })}`, ...l.slice(1)];
    // what is really running now (building.js's first line) is part of the brief, so the reply is the brief as
    // printed and nothing about what is being built is added from memory; it takes one of the lines. A test run
    // that does not inject `building` gets the brief without it (it would read this host's real sessions).
    if (quietRun) return { code: 0, out: withGlass(DP.brief(f, { prev: DP.previous(who.root, DP.today(now)), limit })).join('\n') };
    // The limit is the number of lines printed, the line on what is running included. One line: the outcome
    // line with the offer, and nothing on what is running (there is no line for it, and none is added). Two: the
    // outcome, then what is running with the offer on the same line. Three and more: outcome, what is running,
    // then the rest, the offer last.
    const prev = DP.previous(who.root, DP.today(now));
    if (limit === 1) return { code: 0, out: withGlass(DP.brief(f, { prev, limit: 1 })).join('\n') };
    f.served = servedHeld(who, productsOf(who, { building: building || {}, env }).roots, { env, live });
    const say = buildingLine(who, { bd, now, building: building || {}, open: live, env });
    const lines = withGlass(DP.brief(f, { prev, limit: Math.max(2, limit - 1) }));
    if (limit === 2) return { code: 0, out: [lines[0], `${say} ${lines[lines.length - 1]}`].join('\n') };
    return { code: 0, out: [lines[0], say, ...lines.slice(1)].join('\n') };
  }
  let row;
  try { row = DP.record(who.root, f, { by: who.instance, now }); } catch (err) { return { code: 1, out: `plan.js: the plan was not recorded (${String(err.message).split('\n')[0]}).\nRetry: \`plan.js today\`` }; }
  if (json) return { code: 0, out: JSON.stringify(row, null, 2) };
  const lines = [`Plan for ${DP.today(row.at)}: ${row.items.length} item${row.items.length === 1 ? '' : 's'}, from the record.`];
  // stalls first, and when the team resumes after a usage limit (R-04, R-43); the plan never pauses work
  const resumes = DP.resumesAt(f);
  if (resumes) lines.push(`The team resumes at ${require('./lib/watchdog.js').clock(Date.parse(resumes))}, when the usage limit resets (restart scheduled: the watchdog wakes each stopped session then).`);
  const stalls = row.items.filter((x) => x.section === 0);
  if (stalls.length) {
    lines.push('0. Stalls first:');
    for (const it of stalls) lines.push(`   - ${DP.ROLE_WORD[it.role] || it.role} (${it.instance}): ${it.action} [${it.ref}]`);
  }
  DP.SECTIONS.forEach((name, i) => {
    const its = row.items.filter((x) => x.section === i + 1);
    lines.push(`${i + 1}. ${name}: ${its.length ? '' : 'none'}`.trimEnd());
    for (const it of its) lines.push(`   - ${it.role === 'chief-of-staff' ? 'you' : `${DP.ROLE_WORD[it.role] || it.role} (${it.instance})`}: ${it.action} [${it.ref}]`);
  });
  lines.push(ROUTE_HINT);
  return { code: 0, out: lines.join('\n') };
}

module.exports = { main };

if (require.main === module) {
  main(process.argv.slice(2)).then((r) => r, (err) => ({ code: 2, out: `plan.js: ${err.message}\n${USAGE}` })).then((r) => {
    (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
    process.exitCode = r.code;
  });
}
