#!/usr/bin/env node
// scripts/team-status.js — roster versus manifest: who is live, who joined and is not running, who is missing,
// what drifted.
const path = require('path');
const { execFileSync } = require('child_process');
const B = require('./lib/bd.js');
const { findProjectRoot, loadManifest, expandInstances, manifestWarnings, roleRetired } = require('./lib/manifest.js');
const { current, isLive } = require('./lib/roster.js');
const fs = require('fs');

// Can bd find a database from the project root? Role directories need BEADS_DIR (prepare-role
// writes it when <project>/.beads exists); a failure here means a role session cannot see beads either.
function bdReachable(projectRoot) {
  try {
    execFileSync('bd', ['where'], { cwd: projectRoot, env: require('./lib/bd.js').bdEnv(projectRoot), stdio: ['ignore', 'ignore', 'ignore'], timeout: 10000 });
    return true;
  } catch (err) {
    return false;
  }
}

// Operator decisions at a glance: entries in this host's private operator store that the remote's
// delivery-operator branch does not hold yet ("no remote" without one), human inputs with no record or
// ack, inferred answers awaiting ratification. All zero when the operator directory does not exist.
// Read-only: no refresh, no network, no git writes; a failure becomes a note, never an exit code.
function operatorStatus(projectRoot, team, { host, deps = {} } = {}) {
  const res = { unpublished: 0, pending_inputs: [], unratified: [], notes: [] };
  const log = deps.log || require('./lib/operator-log.js');
  if (!fs.existsSync(log.opDir(projectRoot))) return res;
  const R = deps.records || require('./lib/operator-records.js');
  try {
    const h = host || process.env.DELIVERY_HOST;
    const instances = h ? expandInstances(team).filter((i) => i.role.host === h).map((i) => i.instance) : [];
    const u = log.unpublished(projectRoot, h ? { host: h, instances } : { all: true });
    res.unpublished = u.count || 0;
    if (u.no_remote && u.reason === 'no remote') res.no_remote = true;
    if (res.unpublished && u.oldest) res.unpublished_since = u.oldest;
    // a count that could not be taken (not a git repository, an error) is not "all published"
    if (!res.no_remote && u.reason && !/^not pushed/.test(u.reason)) res.unpublished_reason = u.reason;
  } catch (err) { res.notes.push(`unpublished count unavailable: ${err.message}`); }
  try {
    const p = R.pending(projectRoot, {});
    res.pending_inputs = (p.inputs || []).map((e) => e.id);
    res.unratified = (p.unratified_answers || []).map((a) => a.id);
    if ((p.problems || []).length) res.notes.push(`${p.problems.length} operator record problem(s): run operator.js problems`);
  } catch (err) { res.notes.push(`operator pending unavailable: ${err.message}`); }
  return res;
}

// The gates at a glance (R-12, ruling 3): open warnings by kind and those over 24 h, and the story
// states merged / deployed / verified with any area over the unverified cap. Read-only; a failed bead
// read becomes a note.
function gateStatus(projectRoot, team, { now, storyBeads, checkBeads, budget, budgetOpts, bd, store } = {}) {
  const read = store || B.onceBd(B.makeBd({ cwd: projectRoot }));
  const W = require('./lib/warnings.js');
  const G = require('./lib/gates.js');
  const { maxUnverified } = require('./lib/gate-context.js');
  const out = { warnings: W.summary(W.list(projectRoot), now), states: null, realityChecks: null, notes: [] };
  try {
    const beads = storyBeads ? storyBeads() : read.list({ label: 'story', all: true });
    // closed is not verified: a story counts by its state labels, open or closed
    out.states = G.stateCounts(beads, maxUnverified(team));
    // the current wave per area and the budget (R-36, R-34): plain words, owner-set figures only
    const W = require('./lib/waves.js');
    out.waves = [...W.areas(beads).values()].map(W.waveLine).filter(Boolean);
    // fix beads in flight count as in plan.js (re-review m-a); bd is read only when the caller gave none
    const fixBd = bd || (storyBeads ? null : read);
    const st = budget || W.contextFor(projectRoot, { bd: fixBd, team, beads, now, budgetOpts }).budget;
    out.budget = st.set ? { remaining: st.remaining, total: st.total, level: st.level, free: st.free, source: st.source, partial: Boolean(st.partial) } : { set: false };
  } catch (err) { out.notes.push(`story states unavailable: ${String(err.message).split('\n')[0]}`); }
  // reality checks dispatched and not yet closed (R-33); a caller that supplies the story beads
  // supplies these too, or they are not read
  if (out.states && (checkBeads || !storyBeads)) {
    try {
      const RC = require('./reality-check.js');
      out.realityChecks = RC.pending(checkBeads ? checkBeads() : read.list({ label: RC.LABEL }))
        .map((b) => ({ id: b.id, assignee: b.assignee || null }));
    } catch (err) { out.notes.push(`reality checks unavailable: ${String(err.message).split('\n')[0]}`); }
  }
  return out;
}

// Pull requests by where they stand in review (R-32). With gh (the product repository known) the open
// ones are read live: a moved head needs review again, a red build is failing; without it, a passing
// review is only "review passed" (the merge gate is not known).
// A pull request that is not among the open ones on GitHub is closed there, whatever its record says.
const PR_CLOSED = 'closed on GitHub with no merge recorded';
const PR_BUCKETS = [['waiting for review', ['waiting', 'stale']], ['review passed', ['passed']], ['ready to merge', ['ready']], ['changes requested', ['changes']], ['build failing', ['failing']], ['sent back', ['sent-back']], ['review record damaged', []], [PR_CLOSED, []]];
function reviewStatus(projectRoot, { team, gh } = {}) {
  const R = require('./lib/reviews.js');
  const P = require('./lib/gh-pr.js');
  const liveRepo = P.productRepoOf(team);
  let live = gh || null;
  if (!live && liveRepo) live = (pr) => P.viewPr(pr, { repo: liveRepo, cwd: projectRoot });
  const out = Object.fromEntries(PR_BUCKETS.map(([name]) => [name, []]));
  for (const pr of R.listPrs(projectRoot)) {
    const { rows, problem } = R.read(projectRoot, pr);
    if (problem) { out['review record damaged'].push(pr); continue; }
    if (rows.some((r) => r.type === 'merged')) continue;
    const view = live ? live(pr) : null;
    if (view && view.notOpen) { out[PR_CLOSED].push(pr); continue; }
    const s = R.stateOf(rows, view, { botsCount: Boolean(team && team.review && team.review.bots_count === true), repo: liveRepo });
    const bucket = PR_BUCKETS.find(([, states]) => states.includes(s));
    if (bucket) out[bucket[0]].push(pr);
  }
  return out;
}

// Idle with ready work (R-43): read from bd and the goal sheet; an idle stretch is recorded once in the
// warnings ledger and heads the status. Fails open (not idle) when bd cannot be read.
function idleStatus(projectRoot, { now, idleBd } = {}) {
  const I = require('./lib/idle.js');
  const bd = idleBd || require('./lib/bd.js').makeBd({ cwd: projectRoot, timeoutMs: 10000 });
  const s = I.readIdle(projectRoot, { bd, now });
  if (s.idle) I.recordIdle(projectRoot, s, { now });
  return s;
}

// What stops the line (R-22) and the flow warnings (R-23, R-24). bd gives the beads (fail open); ciGh
// stands in for `gh run list`, and a caller that injects gh for the pull requests gets no live CI read.
const FLOW = ['wip', 'wip-session', 'lean-wip', 'file-overlap', 'open-prs', 'pr-scope', 'pr-size'];
function andonStatus(projectRoot, team, { bd, gh, ciGh, ci: given, now, reachable } = {}) {
  const AN = require('./lib/andon.js');
  const store = bd || (reachable ? B.onceBd(B.makeBd({ cwd: projectRoot, timeoutMs: 10000 })) : null);
  const beadOf = (id) => { try { return store ? store.show(id) : null; } catch (err) { return null; } };
  let fixBeads = [];
  try { fixBeads = store ? ['bug', 'security'].flatMap((l) => store.list({ label: l, all: true }) || []) : []; } catch (err) { fixBeads = []; }
  const ci = given || AN.ciState(projectRoot, { team, gh: ciGh || (gh ? () => ({ unavailable: 'not read here' }) : undefined) });
  const s = AN.summary(projectRoot, { beadOf, team, now, ci, fixBeads });
  const open = require('./lib/warnings.js').list(projectRoot).filter((w) => !w.acked_by && FLOW.includes(w.kind));
  const flow = {};
  for (const w of open) flow[w.kind] = (flow[w.kind] || 0) + 1;
  return { ...s, flow, plain: AN.plainLines(s) };
}

// The product a retired role's served_by names: { name } (its project name), with a warning when it has no
// readable manifest or no Chief of Staff that runs. Read only.
function servedBy(root, instance) {
  let team;
  try { ({ team } = loadManifest(root)); } catch (err) {
    return { name: root, warning: `${instance} is served by ${root}, which has no readable team manifest (${String((err && err.message) || err).split('\n')[0]}): no Chief of Staff answers for this product` };
  }
  const name = (team && team.project) || root;
  const cos = expandInstances(team).filter((i) => i.role.id === 'chief-of-staff' && !i.role.retired);
  if (!cos.length) return { name, warning: `${instance} is served by ${name} (${root}), whose Chief of Staff is retired or absent: no Chief of Staff answers for this product` };
  return { name };
}

// open: the sessions open on this host (`claude agents --json`), null when they could not be listed, left out by
// a caller that did not ask (the roster's times alone are read then). self: the id of the session that runs
// this, which is running whether or not the list names it. store: the tracker as already read (lib/bd.js onceBd); unread:
// what the caller could not read in time, a line each.
function teamStatus(projectRoot, { now, staleHours, open, self, bdCheck, host, operatorDeps, storyBeads, checkBeads, idleBd, budget, budgetOpts, bd, gh, ciGh, places, store: given, unread = [] } = {}) {
  const { team, hosts } = loadManifest(projectRoot);
  // the session each role runs now, and when it last did something, as this host shows them (lib/roster.js current)
  const roster = current(projectRoot, { team, live: open });
  const nowMs = Date.parse(now || new Date().toISOString());
  const staleMs = (staleHours ?? (team.budget && team.budget.staleness_hours) ?? 2) * 3600 * 1000;
  const drift = { missing: [], extra: [], wrong_model: [], stale: [] };
  const rows = [];
  const expected = expandInstances(team);
  const expectedIds = new Set(expected.map((i) => i.instance));
  const served = [];
  // this host as team.json names it; a name it does not know tells nothing about where a role runs
  const here = [host, process.env.DELIVERY_HOST, require('os').hostname().split('.')[0]].find((h) => h && expected.some((i) => i.role.host === h));
  const isOpen = (instance, entry) => !Array.isArray(open) || Boolean(here && entry.host !== here) // another host's sessions are not in this list
    || Boolean(self && entry.session_id === self)
    || open.some((s) => s && s.sessionId && (s.sessionId === entry.session_id || s.sessionId === entry.remote_session_id))
    || require('./lib/one-session.js').liveOf(instance, { roleDir: entry.role_dir, live: open, prefix: team.prefix }).length > 0;

  for (const { instance, role } of expected) {
    const entry = roster.instances[instance];
    // a retired role stays listed so its operator records keep verifying on every host; it is not
    // expected to run, so it is never missing, stale or drift
    if (role.retired) {
      // retired because another product's Chief of Staff answers for this one (served_by): named, and a
      // warning when no working Chief of Staff is there to answer
      const by = role.served_by ? servedBy(role.served_by, instance) : null;
      if (by && by.warning) served.push(by.warning);
      rows.push({ instance, role: role.id, host: role.host, model: role.model, session_id: entry ? entry.session_id : '', last_seen: entry ? entry.last_seen : '', state: by ? `served by ${by.name}` : 'retired' });
      continue;
    }
    if (!entry) {
      drift.missing.push(instance);
      rows.push({ instance, role: role.id, host: role.host, model: role.model, session_id: '', last_seen: '', state: 'missing' });
      continue;
    }
    // last_seen or the session's own transcript within the window (lib/roster.js isLive)
    // and a session of the role open now: a role joins, and is woken, in a print-mode run that ends with its turn,
    // so an entry minutes old says it was there, not that it runs
    const state = !isLive(entry, { now: nowMs, staleMs }) ? 'stale' : isOpen(instance, entry) ? 'live' : 'not running';
    if (state === 'stale') drift.stale.push(instance);
    if (entry.model !== undefined && entry.model !== role.model) {
      // the roster keeps the model the session started with, which stays true until it restarts;
      // the marker says whether prepare-role has already fixed it, so the step left is a restart
      const marker = markerModel(entry.role_dir);
      drift.wrong_model.push(marker === undefined ? { instance, expected: role.model, actual: entry.model } : { instance, expected: role.model, actual: entry.model, marker });
    }
    rows.push({ instance, role: role.id, host: entry.host, model: entry.model || 'not recorded', session_id: entry.session_id, last_seen: entry.last_seen, state });
  }
  for (const instance of Object.keys(roster.instances)) {
    if (!expectedIds.has(instance)) drift.extra.push(instance);
  }
  let bd_reachable = false;
  try { bd_reachable = Boolean((bdCheck || bdReachable)(projectRoot)); } catch (err) { bd_reachable = false; }
  const operator = operatorStatus(projectRoot, team, { host, deps: operatorDeps });
  // every part below reads the tracker, and the main build, through the same one reading
  const store = given || B.onceBd(B.makeBd({ cwd: projectRoot, timeoutMs: 10000 }));
  let ci;
  try { ci = require('./lib/andon.js').ciState(projectRoot, { team, gh: ciGh || (gh ? () => ({ unavailable: 'not read here' }) : undefined) }); } catch (err) { ci = undefined; }
  const gates = gateStatus(projectRoot, team, { now, checkBeads, budget, budgetOpts, bd, store, storyBeads: storyBeads || (bd_reachable || given ? undefined : () => { throw new Error('bd unreachable'); }) });
  const idle = bd_reachable || idleBd ? idleStatus(projectRoot, { now, idleBd: idleBd || store }) : { idle: false, why: 'bd-unreachable' };
  // the other stalls (R-04): a bead in progress with nothing moving, a P0 unclaimed, a usage limit and its resume time
  let stalls = [];
  if (bd_reachable || idleBd) {
    try {
      const WD = require('./lib/watchdog.js');
      const res = WD.read(projectRoot, { bd: idleBd || store, now, team, ci, live: open });
      if (!res.unreadable) WD.recordAll(projectRoot, res, res.polls, { now });
      stalls = [...res.stalls.filter((s) => s.kind !== 'idle').map((s) => s.line), ...res.polls.map((p) => p.line), ...WD.unreadLines(res), ...(res.paused || res.unreadable ? [] : require('./lib/inbox.js').forwardServed(projectRoot, team, { dryRun: true }))];
    } catch (err) { stalls = []; }
  }
  // R-33: the Reality Checker drives a browser or desktop app, which a headless host cannot run
  const placement = team.roles.filter((r) => r.id === 'reality-checker' && !roleRetired(r) && ((hosts && hosts.hosts) || {})[r.host] && hosts.hosts[r.host].headless)
    .map((r) => `the Reality Checker is on ${r.host}, a headless host: it cannot drive a browser or desktop app there; move it to a host with desktop apps (hosts.json)`);
  // a story on a surface only the Reality Checker can verify, with no Reality Checker on the team, can never reach verified
  let unverifiable = [];
  try {
    const need = require('./lib/surface.js').checkerSurfaces(projectRoot);
    if (need.length && !team.roles.some((r) => r.id === 'reality-checker' && !roleRetired(r))) unverifiable = [`${need.join(', ')} can only be verified by a Reality Checker (not scriptable, or a command line) and the team has none: its stories can never be verified; add {"id": "reality-checker", "brief": "delivery/reality-checker", "host": "<a host>"} to roles in team.json`];
  } catch (err) { unverifiable = []; }
  let reviews = null;
  try { reviews = reviewStatus(projectRoot, { team, gh }); } catch (err) { reviews = null; }
  let andon = null;
  try { andon = andonStatus(projectRoot, team, { bd: bd || (bd_reachable ? store : null), ci, now, reachable: bd_reachable }); } catch (err) { andon = null; }
  // where a session can start from the Claude app on this host, and how many are free (team-runtime-27);
  // places: a list (tests) or a function of the team; read here, it changes nothing
  let hostPlaces = null;
  try { hostPlaces = Array.isArray(places) ? places : (typeof places === 'function' ? places : (t) => require('./lib/host-capacity.js').teamPlaces(t, { host, ...(open !== undefined ? { live: open } : {}) }))(team); } catch (err) { hostPlaces = [{ host: host || 'this host', unreadable: String((err && err.message) || err).split('\n')[0] }]; }
  return { rows, drift, recovered_from: roster.recovered_from, bd_reachable, operator, gates, idle, stalls, reviews, andon, places: hostPlaces, unread, warnings: [...(open === null ? ['the open sessions could not be listed (claude agents --json), so live means only seen on the roster lately'] : []), ...manifestWarnings(team), ...served, ...placement, ...unverifiable] };
}

// The model a role directory's marker names now, or undefined when there is none to read. A missing
// or malformed marker must never throw: the status covers the whole team.
function markerModel(roleDir) {
  try {
    if (typeof roleDir !== 'string' || !roleDir) return undefined;
    const m = JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8'));
    return m && typeof m.model === 'string' && m.model ? m.model : undefined;
  } catch (err) {
    return undefined;
  }
}

function hasDrift(drift) {
  return Boolean(drift.missing.length || drift.extra.length || drift.wrong_model.length || drift.stale.length);
}

function manifestRev(projectRoot) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: projectRoot, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'not a git repo';
  } catch (err) {
    return 'not a git repo';
  }
}

const firstIds = (ids) => (ids.length ? ` (${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', ...' : ''})` : '');

function renderStatus({ rows, drift, recovered_from, bd_reachable, operator, gates, idle, stalls, reviews, andon, places, unread, warnings }, projectRoot) {
  const lines = [];
  // what is missing below comes before everything: a part left out must never read as a part with nothing to say
  if (unread && unread.length) lines.push(...unread.map((u) => `Not read: ${u}`), '');
  // idle with ready work is the first line: nothing else matters while nobody works
  if (idle && idle.idle) { lines.push(...require('./lib/idle.js').idleLine(idle).split('\n')); lines.push(''); }
  if (stalls && stalls.length) lines.push(...stalls, '');
  // a stopped line comes next: what is stopped, why, and where its fix stands (R-22)
  if (andon) {
    const out = [];
    for (const x of andon.stops.filter((y) => y.unreadable)) out.push(`Stopped: ${x.row} failed, but bead ${x.bead} could not be read, so its area is not known; check it: bd show ${x.bead}`);
    for (const x of andon.stops.filter((y) => !y.unreadable)) out.push(`Stopped: area ${x.area} (${x.row} failed on the customer's app); needs ${x.missing}; ${x.a3 ? `A3 ${x.a3.id} open` : 'no A3 yet'}; ${x.stage}`);
    if (andon.ci.red) out.push(`Stopped: CI on ${andon.ci.repo ? `${andon.ci.repo} ` : ''}${andon.ci.branch} red since ${String(andon.ci.since).slice(0, 16)}${andon.ci.workflows && andon.ci.workflows.length ? ` (${andon.ci.workflows.join(', ')})` : ''}; fixes only until every required workflow is green`);
    for (const r of andon.flaky) out.push(`Flaky: ${r.test}; A3 due ${r.due.slice(0, 16)}${r.overdue && r.area && r.confirmed && !r.a3Opened ? ' (late: the plan holds new work there)' : r.overdue ? ' (late)' : ''}`);
    const a3 = andon.a3s.map((a) => a.id);
    if (a3.length) out.push(`A3 open: ${a3.length} (${a3.slice(0, 5).join(', ')}${a3.length > 5 ? ', ...' : ''})`);
    for (const c of andon.chains) out.push(`Fix on fix: ${c.symptom} (PRs ${c.prs.join(', ')}): spike ${c.spike} before another fix`);
    const flow = Object.entries(andon.flow).map(([k, n]) => `${k} ${n}`).join(', ');
    if (flow) out.push(`Flow warnings open: ${flow}`);
    if (andon.problem) out.push(`Warning: ${andon.problem}`);
    if (out.length) lines.push(...out, '');
  }
  // unacknowledged warnings older than 24 h come first: they head the Chief of Staff's plan
  if (gates && gates.warnings.overdue.length) {
    lines.push(`Warnings unacknowledged over 24 h: ${gates.warnings.overdue.length} (the Delivery Manager resolves or acks each: warnings.js ack <id> --reason '...')`);
    for (const w of gates.warnings.overdue.slice(0, 10)) lines.push(`- ${w.id} ${w.rule || ''} ${w.bead || '-'}: ${w.detail}`);
    lines.push('');
  }
  lines.push('| Instance | Role | Host | Model | Session | State |', '|---|---|---|---|---|---|');
  for (const r of rows) lines.push(`| ${r.instance} | ${r.role} | ${r.host} | ${r.model} | ${r.session_id} | ${r.state} |`);
  if (rows.some((r) => r.state === 'not running')) lines.push('', 'not running: the role joined and its session has ended. The watchdog job (start.js --keep-alive) starts it again when its work is due; to open it yourself, run claude --resume <its Session> in its role folder.');
  lines.push('');
  if (places && places.length) lines.push(...require('./lib/host-capacity.js').placeLines(places), '');
  if (projectRoot) { lines.push(`Manifest: ${projectRoot} at ${manifestRev(projectRoot)}`); lines.push(''); }
  if (operator) {
    const why = operator.no_remote ? ' (no remote: the operator store is local only)'
      : operator.unpublished_reason === 'not a git repository' ? ' (not a git repository: the records stay on this host)'
        : operator.unpublished_reason ? ` (count unavailable: ${operator.unpublished_reason})` : '';
    lines.push(`Operator entries unpublished: ${operator.unpublished}${why}`);
    const hours = operator.unpublished_since ? Math.floor((Date.now() - Date.parse(operator.unpublished_since)) / 3600e3) : 0;
    if (hours >= 24 && !operator.no_remote) lines.push(`Warning: operator entries unpublished for ${hours} hours: run operator.js publish, or check the remote (push access, the delivery-operator branch rules)`);
    lines.push(`Operator inputs pending a record: ${operator.pending_inputs.length}${firstIds(operator.pending_inputs)}`);
    lines.push(`Inferred answers awaiting ratification: ${operator.unratified.length}${firstIds(operator.unratified)}`);
    for (const n of operator.notes) lines.push(`Note: ${n}`);
    lines.push('');
  }
  if (gates) {
    const kinds = Object.entries(gates.warnings.byKind).map(([k, n]) => `${k} ${n}`).join(', ');
    lines.push(`Warnings open: ${gates.warnings.open}${kinds ? ` (${kinds})` : ''}; acknowledged: ${gates.warnings.acked}`);
    if (projectRoot) lines.push(...require('./lib/warnings.js').uncheckedLines(projectRoot));
    if (gates.states) {
      lines.push(`Stories: merged ${gates.states.merged}, deployed ${gates.states.deployed}, verified ${gates.states.verified} (merged and deployed are not verified)`);
      const bare = gates.states.unrecorded || [];
      if (bare.length) lines.push(`Not proven: ${bare.length} ${bare.length === 1 ? 'story carries' : 'stories carry'} a state label the record does not bear out, counted only for what it shows: ${bare.slice(0, 5).join('; ')}${bare.length > 5 ? '; ...' : ''}`);
      if (gates.realityChecks) {
        const rc = gates.realityChecks;
        lines.push(`Reality checks pending: ${rc.length}${rc.length ? ` (${rc.slice(0, 5).map((c) => `${c.id}${c.assignee ? ` with ${c.assignee}` : ', unclaimed'}`).join(', ')}${rc.length > 5 ? ', ...' : ''})` : ''}`);
      }
      const B = gates.budget;
      const U = require('./lib/budget.js').units;
      if (B) lines.push(B.set === false ? 'Budget: not set by the owner (budget checks only warn)' : `Budget: ${U(B.remaining)} of ${B.total.toFixed(1)} left, ${U(B.free)} free after work already started (${B.level}; counted ${B.source})${B.partial ? '; the spend reading is partial, the scan finishes on the next check' : ''}`);
      for (const w of gates.waves || []) lines.push(`Wave: ${w}`);
      for (const o of gates.states.overCap) lines.push(`Warning: area ${o.area} has ${o.count} merged-but-unverified stories (cap ${o.cap}): ${o.ids.join(', ')}; verify them before new work there`);
    }
    for (const n of gates.notes) lines.push(`Note: ${n}`);
    lines.push('');
  }
  const prs = reviews ? Object.entries(reviews).filter(([, ids]) => ids.length) : [];
  if (prs.length) {
    const n = (ids) => `${ids.length} (${ids.slice(0, 5).map((x) => `#${x}`).join(', ')}${ids.length > 5 ? ', ...' : ''})`;
    lines.push(`Pull requests: ${prs.map(([name, ids]) => `${name} ${n(ids)}`).join('; ')}`, '');
  }
  if (bd_reachable === false && !(unread || []).some((u) => /^the work tracker/.test(u))) { lines.push('Warning: bd unreachable from role directories: run bd init in the project root, then rerun prepare-role so the roles get BEADS_DIR'); lines.push(''); }
  if (recovered_from) { lines.push(`Note: roster.json was unreadable and moved to ${recovered_from}; the roster restarts empty.`); lines.push(''); }
  for (const w of warnings || []) lines.push(`Warning: ${w}`);
  lines.push('To change a model: edit roles[].model in .delivery/team/team.json, rerun prepare-role for that instance, restart its session.');
  lines.push('');
  if (!hasDrift(drift)) { lines.push('No drift.'); return lines.join('\n'); }
  lines.push('## Roster drift');
  if (drift.missing.length) lines.push(`Missing: ${drift.missing.join(', ')}`);
  if (drift.stale.length) lines.push(`Stale: ${drift.stale.join(', ')}`);
  if (drift.extra.length) lines.push(`Extra (not in team.json): ${drift.extra.join(', ')}`);
  for (const w of drift.wrong_model) {
    lines.push(w.marker === w.expected
      ? `Restart pending: ${w.instance} runs ${w.actual}; its marker already says ${w.expected}, restart its session`
      : `Wrong model: ${w.instance} expected ${w.expected}, running ${w.actual}`);
  }
  return lines.join('\n');
}

// Every program this status asks, started together, each with one time limit: the open sessions, the tracker (every bead,
// and what is ready), the product's open pull requests in one call, and the runs of its main build. Asked one by one, and
// a pull request at a time, they took over a minute on a project with a long history. -> what teamStatus takes; what gave
// no answer is a line in `unread`, and the rest of the status is printed without it.
const READ_MS = 10000;
const PR_FIELDS = 'number,state,headRefOid,mergeable,statusCheckRollup';
async function readAhead(root, { env = process.env, ms = READ_MS } = {}) {
  const T = require('./lib/timed.js');
  const P = require('./lib/gh-pr.js');
  const AN = require('./lib/andon.js');
  const { team } = loadManifest(root);
  const unread = [];
  const repo = P.productRepoOf(team);
  const branch = (team && typeof team.product_branch === 'string' && team.product_branch) || 'main';
  const bdRun = (args) => T.run('bd', args, { cwd: root, env: B.bdEnv(root, env), ms });
  const LIST = ['list', '--json', '--limit', '0', '--all'];
  const READY = ['ready', '--json', '--limit', '0'];
  // the pull requests are asked about only when a review record waits on one
  const R = require('./lib/reviews.js');
  let waits = false;
  try { waits = R.listPrs(root).some((pr) => !R.read(root, pr).rows.some((r) => r.type === 'merged')); } catch (err) { waits = false; }
  const [agents, where, list, ready, prs, runs] = await Promise.all([
    T.run(env.DELIVERY_CLAUDE_BIN || 'claude', ['agents', '--json'], { env, ms }),
    bdRun(['where']), bdRun(LIST), bdRun(READY),
    repo && waits ? T.run('gh', ['pr', 'list', '-R', repo, '--state', 'open', '--limit', '200', '--json', PR_FIELDS], { cwd: root, env, ms }) : null,
    repo ? T.run('gh', AN.runsArgs(repo, branch), { cwd: root, env, ms }) : null,
  ]);
  const json = (r) => { try { const j = JSON.parse(r.out); return Array.isArray(j) ? j : null; } catch (err) { return null; } };
  const reachable = where.ok || list.ok;
  if (reachable && !list.ok) unread.push(`the work tracker (bd list: ${list.why}); stories, stops, stalls and idle time are left out or incomplete below`);
  else if (!reachable && (where.timedOut || list.timedOut)) unread.push(`the work tracker (bd: ${list.why}); stories, stops, stalls and idle time are left out or incomplete below`);
  else if (reachable && !ready.ok) unread.push(`what is ready in the work tracker (bd ready: ${ready.why}); idle time and stalls are left out`);
  const got = new Map([[LIST.join(' '), list], [READY.join(' '), ready]]);
  const store = B.onceBd(B.makeBd({ cwd: root, run: (args) => {
    const r = got.get(args.join(' '));
    if (!r) return execFileSync('bd', args, { cwd: root, env: B.bdEnv(root, env), stdio: ['ignore', 'pipe', 'pipe'], timeout: 3000, maxBuffer: 256 * 1024 * 1024 });
    if (!r.ok) throw new Error(r.why);
    return r.out;
  } }));
  const open = json(agents);
  const openPrs = prs && prs.ok ? json(prs) : null;
  if (prs && !openPrs) unread.push(`the open pull requests on GitHub (${prs.why || 'no list'}); where they stand is from the review records alone`);
  const runList = runs && runs.ok ? json(runs) : null;
  if (runs && !runList) unread.push(`the main build on GitHub (${runs.why || 'no list'}); whether it is red is from the record alone`);
  const byNumber = new Map((openPrs || []).map((p) => [String(p.number), p]));
  return {
    open, store, unread, bdCheck: () => reachable,
    ciGh: () => (runList ? { runs: runList } : { unavailable: 'not read' }),
    // a list cut at its limit cannot say a pull request is closed
    gh: openPrs ? (pr) => byNumber.get(String(pr)) || (openPrs.length < 200 ? { notOpen: true } : null) : () => null,
  };
}

module.exports = { readAhead, teamStatus, renderStatus, operatorStatus, gateStatus, idleStatus, reviewStatus, andonStatus };

if (require.main === module) {
  const idx = process.argv.indexOf('--project');
  if (idx >= 0 && (process.argv[idx + 1] === undefined || process.argv[idx + 1].startsWith('--'))) {
    console.error('team-status: --project needs a path'); process.exit(2);
  }
  const root = idx >= 0 ? path.resolve(process.argv[idx + 1]) : findProjectRoot(process.cwd());
  if (!root) { console.error('team-status: no .delivery/team/team.json found from here; pass --project <root>'); process.exit(2); }
  (async () => {
    const status = teamStatus(root, { ...(await readAhead(root)), self: process.env.CLAUDE_CODE_SESSION_ID });
    // written whole before the exit: a pipe takes a long status in parts
    process.exitCode = hasDrift(status.drift) ? 1 : 0;
    process.stdout.write(`${renderStatus(status, root)}\n`);
  })().catch((err) => { console.error(`team-status: ${err.message}`); process.exitCode = 2; });
}
