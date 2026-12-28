#!/usr/bin/env node
// scripts/merge-gate.js — the merge gate (R-32): the Delivery Manager merges only on a passing
// independent review of the pull request's current head, with CI green and no conflict.
//   merge-gate.js check <pr> [--head <sha>]     writes no record (it may fetch commits into the product
//                                               checkout); exit 0 when the merge may go ahead; while
//                                               the owner's pause holds it is refused, the pause first
//   merge-gate.js merged <pr> [--head <sha>]    after the merge: the merged row, state-merged on its beads, and
//                                               the fix-on-fix check (two fixes on one symptom in 48 h: a spike)
// The lane runs the same check before it lets the Delivery Manager's `gh pr merge` through. The merge
// names the product repository (-R owner/name, or a URL of it) and the full reviewed head
// (--match-head-commit <40-hex sha>), so GitHub merges exactly what was reviewed, where it was
// reviewed. gh supplies the head, mergeable and the checks; where gh cannot read them, the head named
// on the command and the Delivery Manager's recorded `review.js ci` row stand in. The Delivery
// Manager's GitHub approvals (`gh pr review --approve`) are refused too: approvals are review rows.
// Size, scope and a widened impact (features reached that the stories never listed) are warnings only. Exit codes: 0 passes / done; 1 refused; 2 usage.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ID = require('./lib/impact-decisions.js');
const FC = require('./lib/feature-checks.js');
const HELD = require('./lib/held.js');
const R = require('./lib/reviews.js');
const G = require('./lib/gates.js');
const DI = require('./lib/doc-impact.js');
const BC = require('./lib/before-check.js');
const NR = require('./lib/never-runs.js');
const { whoAmI, writerProblem } = require('./lib/gate-context.js');
const { viewPr, readFileAt, productRepoOf, sameRepo, repoOf, UNKNOWN } = require('./lib/gh-pr.js');

const USAGE = 'usage: merge-gate.js check <pr> [--head <sha>] | merge-gate.js merged <pr> [--head <sha>]';

function ghFor(root, gh, repo) {
  if (gh) return gh;
  return (pr) => viewPr(pr, { repo, cwd: root });
}

function sizeThreshold(root) {
  try { return require('./lib/goal.js').value(root, 'pr_size_lines', { warn: false }) || R.DEFAULT_SIZE; } catch (err) { return R.DEFAULT_SIZE; }
}
const botsCountOf = (team) => Boolean(team && team.review && team.review.bots_count === true);
const mergeCmd = (pr, repo, head) => `\`gh pr merge ${pr} -R ${repo} --match-head-commit ${head || '<full head sha>'} --squash\``;
// The same merge through the REST endpoint, for hosts where gh reaches GitHub only through REST
// (gh pr merge is GraphQL); GitHub refuses it when `sha` is not the pull request's head.
const restMergeCmd = (pr, repo, head) => `\`gh api -X PUT repos/${repo}/pulls/${pr}/merge -f merge_method=squash -f sha=${head || '<full head sha>'}\``;
const mergeCmdFor = (view) => (view && view.via === 'rest' ? restMergeCmd : mergeCmd);

// The tracker as one check of the gate reads it: once, however many of its steps ask (lib/bd.js oneReading)
function readingOf(root, bd) {
  const B = require('./lib/bd.js');
  return B.oneReading(bd || B.makeBd({ cwd: root, timeoutMs: 10000 }));
}

// { ok, why, fix, head, review, warnings, view }
function gate(root, pr, { head: named, gh, team, repo, planDrift, readFile, roleDir, bd: given, verifyRecord } = {}) {
  const bd = readingOf(root, given);
  const view = ghFor(root, gh, repo)(pr) || { unavailable: 'no answer' };
  const { rows, problem } = R.read(root, pr);
  const seen = view.headRefOid || null;
  if (seen && named && !G.shaMatch(seen, named)) {
    return { ok: false, why: `PR ${pr} is now at ${R.short(seen)}, not ${R.short(named)}: new commits arrived after the review`, fix: `Ask for review of ${R.short(seen)}: ${R.cmd('review.js', `request ${pr} --reviewer ${(R.lastRequest(rows) || {}).reviewer || '<reviewer>'}`)}`, rows, view, warnings: [], head: seen };
  }
  const head = seen || named || null;
  const ci = view.unavailable ? null : R.ciOf(view.statusCheckRollup);
  let v = R.evaluate(pr, rows, { head, ci, mergeable: view.mergeable, botsCount: botsCountOf(team), problem, repo });
  // A held regression's own tests turn CI red. It is put to the owner as it stands; once approved it
  // still merges only green, with those tests updated in the pull request, so main never goes red.
  if (!v.ok && /^CI is red/.test(v.why)) {
    const held = heldOf(pr, rows, { root, bd, verifyRecord });
    if (held.refuse) v = { ...v, ...held.refuse };
    else if (held.approved.length) v = { ...v, fix: updateTests(pr, held.approved, 'ci') };
  }
  const req = R.lastRequest(rows);
  const lines = view.unavailable ? (req ? req.lines : null) : R.changedLines(view);
  const warnings = R.scopeWarnings({ pr, lines: lines == null ? NaN : lines, stories: req ? req.stories || [] : [], threshold: sizeThreshold(root) });
  const unused = unusedBy(view, head, { repo, root, team, roleDir });
  // Docs ship with the change that makes them stale: a change users can see carries a doc-impact line
  // (lib/doc-impact.js). Where gh cannot read the pull request, it is a warning, never a silent pass.
  if (v.ok) {
    const di = view.unavailable ? { ok: true, warning: 'doc impact not checked: gh cannot read the pull request' } : DI.check(view, { pr, unused });
    if (di.warning) warnings.push({ kind: 'doc-impact', detail: di.warning });
    // 8l1.4.1: a pull request opened before the gate shipped (a fixed time in lib/doc-impact.js, never a
    // record on disk) is warned, not refused, and told how to add the line; one opened after, or with no
    // creation time, is refused
    if (!di.ok && DI.openedBefore(view)) warnings.push({ kind: 'doc-impact', detail: `PR ${pr} was opened before the doc-impact gate shipped (${DI.GATE_SHIPPED}), so it is not refused: ${di.why}; ${di.fix}` });
    else if (!di.ok) return { ...v, ok: false, why: `PR ${pr}: ${di.why}`, fix: `${di.fix}, then check again: ${R.cmd('merge-gate.js', `check ${pr}`)}`, head, warnings, view, rows };
  }
  // Work the owner let start before a check, or that rests on an outside one, is not merged before the answer
  if (v.ok) {
    const held = holdStep(pr, view, head, rows, { root, team, roleDir, repo, bd, verifyRecord });
    if (held) return { ...v, ok: false, ...held, head, warnings, view, rows };
  }
  // The plan must be true to what already shipped before anything more ships (the owner, 2026-10-31:
  // a planning repo and feature map that diverge from the product defeat the product).
  if (v.ok) {
    const ver = versionStep(pr, view, head, { repo, root, readFile, unused });
    if (ver.why) return { ...v, ok: false, why: ver.why, fix: ver.fix, head, warnings, view, rows };
    if (ver.warning) warnings.push({ kind: 'version-not-raised', detail: ver.warning });
    const fc = featureStep(pr, view, head, v.review, rows, { root, team, roleDir, repo, bd, verifyRecord });
    if (fc.refuse) return { ...v, ok: false, ...fc.refuse, head, warnings, view, rows };
    if (fc.warning) warnings.push({ kind: 'feature-unchecked', detail: fc.warning });
    const d = (planDrift || defaultPlanDrift)(root, bd);
    if (d.length) return { ...v, ok: false, why: `the plan is behind what shipped: ${d[0].detail}${d.length > 1 ? ` (and ${d.length - 1} more)` : ''}`, fix: `Bring it up to date: ${R.cmd('plan-sync.js', 'apply')}, then check again`, head, warnings, view, rows };
  }
  return { ...v, head, warnings, view, rows };
}

// { why, fix } when a bead of this pull request, or one above it, waits for a check (lib/before-check.js); a
// revert of something merged is not held
function holdStep(pr, view, head, rows, { root, team, roleDir, repo, bd, verifyRecord }) {
  const req = R.lastRequest(rows) || {};
  const h = BC.mergeHold(root, [...(req.stories || []), ...(req.beads || [])], { bd, team, verifyRecord });
  if (!h.cannot && !h.holds.length) return null;
  if (BC.isRevert(productOf({ root, team, roleDir, repo }), String(view.baseRefName || 'main'), head, BC.mergedCommits(root))) return null;
  const again = `then check again: ${R.cmd('merge-gate.js', `check ${pr}`)}`;
  if (h.cannot) return { why: `PR ${pr}: whether it waits for a check cannot be told: ${h.cannot}`, fix: `Make that readable, ${again}` };
  return { why: `PR ${pr} is held: ${BC.holdText(h)}`, fix: `Do not merge or deploy it. Send the spike to the role that runs it; once its decision owner has accepted the answer (assumptions.js ack), ${again}. A refuted answer stops it until the design changes` };
}

// The product checkout the commits are read from, or null where only the planning repository is here
function productOf({ root, team, roleDir, repo }) {
  const dir = require('./ready.js').productRepo({ root, team, roleDir });
  return path.resolve(dir) === path.resolve(root) && !isCheckoutOf(root, repo) ? null : dir;
}

// Asked once and only when needed: what the pull request holds, read from git (lib/never-runs.js), or null when
// GitHub lists no file that could be one an installed plugin never uses
function unusedBy(view, head, { repo, root, team, roleDir }) {
  let got;
  return () => {
    if (got !== undefined) return got;
    if (view.unavailable || !Array.isArray(view.files) || !view.files.some((f) => NR.onList(f.path))) return (got = null);
    const dir = productOf({ root, team, roleDir, repo });
    return (got = dir ? NR.read(dir, String(view.baseRefName || 'main'), head) : { problem: `there is no checkout of ${repo} to read here` });
  };
}

// A pull request that changes a plugin must raise its version above its base branch's, or the merged
// change never installs (lib/version-gate.js). Read from GitHub; when the pull request itself could not
// be read the gate already relies on the record, and says so, so this check is skipped with it.
// { why, fix } when it refuses, { warning } when a plugin's version may stay as it is, else {}
function versionStep(pr, view, head, { repo, root, readFile, unused }) {
  if (view.unavailable || !Array.isArray(view.files)) return {};
  const read = readFile || ((file, ref) => readFileAt(repo, file, ref, { cwd: root }));
  const baseRef = view.baseRefName || 'main';
  // GitHub names a file moved between plugins by its new path only: the plugin it left is in git's list
  const got = unused();
  const paths = [...new Set([...view.files.map((f) => f.path), ...((got && got.changed) || [])])];
  const r = require('./lib/version-gate.js').checkVersions({ paths, headRef: head, baseRef, read, neverRuns: (dir) => got && NR.pluginVerdict(got, dir) });
  if (r.ok) return r.unraised ? { warning: `PR ${pr} raises no version of ${r.unraised.join(', ')}: it changes only tests and evaluations, which no installed copy uses` } : {};
  return { why: `PR ${pr}: ${r.why}`, fix: `Send it back to take the next free version above ${baseRef}'s (merge ${baseRef} in, raise the version, push): ${R.cmd('review.js', `send-back ${pr} --reason '${r.base ? `version ${r.head || 'missing'} is not above ${baseRef} ${r.base}` : 'plugin version not checkable'}' --note 'merge ${baseRef} in and take the next free version'`)}` };
}

// What the pull request really reaches, against what its stories decided (lib/impact-decisions.js):
// a fix can widen the impact after the story was made ready. One warning line or null; where it cannot
// be compared it says so. Never a refusal.
function impactStep(pr, view, head, rows, { root, team, roleDir, bd }) {
  const skipped = (why) => `impact of PR ${pr} not checked: ${why}`;
  try {
    if (view.unavailable || !Array.isArray(view.files) || !R.FULL_SHA.test(String(head))) return skipped('gh cannot read its changed files and full head');
    const { texts, notes } = storiesOn(rows, root, bd);
    if (!texts.length) return skipped(['no story file is recorded for it', ...notes].join('. '));
    const dir = require('./ready.js').productRepo({ root, team, roleDir });
    const base = String(view.baseRefName || 'main');
    const at = FC.start(dir, base, head);
    if (at.missing) return skipped(at.missing);
    let reach;
    if (at.from) {
      if (at.stale) notes.push(`The base ${base} could not be refreshed.`);
      reach = FC.reachBetween(dir, at.from, head);
    } else {
      notes.push(`The base ${base} was not found, so deleted and renamed files were not checked.`);
      // gh pr view lists at most 100 files
      if (view.files.length === 100) notes.push('Only the first 100 changed files were read.');
      reach = require('./ready.js').reachOf(dir, view.files.map((f) => f.path), head);
    }
    const found = reach && ID.widened({ pr, reach, texts });
    if (!notes.length) return found || null;
    return `${found || `impact of PR ${pr} only partly checked.`} ${notes.join(' ')}`;
  } catch (err) { return skipped(String(err.message).split('\n')[0]); }
}

// The features this change affects that declare a check must have it recorded passing on this head by
// the review (lib/feature-checks.js). Where that cannot be told and checks are declared, it refuses:
// missing evidence is never a pass. { refuse: { why, fix } } or { warning } or {}
function featureStep(pr, view, head, review, rows, { root, team, roleDir, repo, bd, verifyRecord }) {
  const ask = R.cmd('review.js', `request ${pr} --reviewer ${review.reviewer}`);
  let need;
  // read from the planning repository, a product has no feature and every pull request would owe nothing
  const dir = productOf({ root, team, roleDir, repo });
  if (!dir) {
    return { refuse: { why: `PR ${pr}: there is no checkout of ${repo} to read here, so the features it affects and their checks cannot be told`,
      fix: `Prepare this role's product checkout (\`start.js\` with --product-repo, or an absolute "product_url" in team.json), then check again: ${R.cmd('merge-gate.js', `check ${pr}`)}` } };
  }
  // a checkout with a remote that cannot reach this head is the wrong repository or a stale one: it
  // would say the pull request owes nothing
  const at = hasOrigin(dir) ? FC.start(dir, String(view.baseRefName || 'main'), head) : null;
  if (at && at.missing) {
    return { refuse: { why: `PR ${pr}: the checks of the features it affects could not be told: ${at.missing}`, fix: `Make ${dir} a current checkout of ${repo}, then check again: ${R.cmd('merge-gate.js', `check ${pr}`)}` } };
  }
  try { need = FC.required(dir, String(view.baseRefName || 'main'), head); } catch (err) { need = { error: String(err.message).split('\n')[0], declared: true }; }
  if (need.error) return { refuse: { why: `PR ${pr}: the checks of the features it affects could not be told: ${need.error}`, fix: `Make that commit and its base readable in the product checkout, then check again: ${R.cmd('merge-gate.js', `check ${pr}`)}` } };
  if (need.none) {
    // no check is declared: a row naming this pull request still waits for the owner
    const own = heldOf(pr, rows, { root, bd, verifyRecord, affected: [] });
    if (own.refuse) return { refuse: own.refuse };
    return own.approved.length ? { warning: shipping(pr, own.approved), approved: own.approved.map((x) => x.id) } : {};
  }
  // every passing independent review of this head counts: a later one that names none undoes nothing
  const done = new Set([review, ...rows.filter((r) => r.type === 'review' && r.result === 'pass' && r.kind !== 'advisory' && G.shaMatch(r.head, head))].flatMap((r) => r.checked || []));
  const ids = [...new Set(need.checks.map((c) => c.id))];
  const missing = ids.filter((id) => !done.has(id));
  // every held row of these stories waits for the owner, its check passing or not: a test rewritten to
  // pass is no approval
  const held = heldOf(pr, rows, { root, bd, verifyRecord, affected: [...ids, ...need.unchecked] });
  if (held.refuse) return { refuse: held.refuse };
  if (missing.length) {
    // a check that does not pass gets fixed, or its regression is held for the owner (lib/held.js)
    const approved = held.approved.filter((x) => missing.includes(x.id));
    const others = missing.length > approved.length;
    return { refuse: { why: `PR ${pr} affects ${missing.join(', ')}, and review ${review.id} does not record ${missing.length === 1 ? 'its check' : 'their checks'} passing on ${R.short(head)}${need.all ? ` (every check is required: ${need.all})` : ''}`,
      fix: approved.length && !others ? updateTests(pr, approved, 'changes')
        : `${approved.length ? `${updateTests(pr, approved, 'changes')}. For the others: ` : ''}The reviewer runs \`review-run.js test ${pr}\` and the pass is recorded with \`--checked ${ids.join(',')}\`; a failing check is sent back. One that cannot be fixed is held in the story's "## Held regressions" table until the owner approves it. Ask again: ${ask}` } };
  }
  const known = held.approved.length ? shipping(pr, held.approved) : ''; // known regressions the owner approved
  const unplaced = need.unplaced || [];
  if (!need.unchecked.length && !unplaced.length) return known ? { warning: known } : {};
  // before merge is the acceptance: an affected feature still without a check is fenced in this pull
  // request, or the owner's record, cited by its story, waives it
  const stories = storiesOn(rows, root, bd);
  const ownerRecord = (rid) => require('./lib/gate-context.js').tableRecord(root, rid, verifyRecord, stories.citing(rid));
  const { waived } = ID.fences({ texts: stories.texts, unfenced: [...need.unchecked, ...unplaced], ownerRecord });
  const open = need.unchecked.filter((id) => !waived.includes(id));
  const loose = unplaced.filter((p) => !waived.includes(p));
  if (loose.length) {
    return { refuse: { why: `PR ${pr} has code no feature claims: ${loose.slice(0, 8).join(', ')}${loose.length > 8 ? ` and ${loose.length - 8} more` : ''}. Nothing says what would test it`,
      fix: `Its owner claims each in a feature's "anchors" in .delivery/features.json (that feature needs a "check"), or the story's "## Fences" table names the file with the owner's record that waives it. Send it back: ${R.cmd('review.js', `send-back ${pr} --reason changes --note 'claim the unclaimed files'`)}` } };
  }
  if (open.length) {
    return { refuse: { why: `PR ${pr} affects features with no check: ${open.join(', ')}. Nothing would test them`,
      fix: `Its owner adds a narrow "check" for each to .delivery/features.json, covering what this change can affect, or the story's "## Fences" table cites the owner's record that waives it. Send it back: ${R.cmd('review.js', `send-back ${pr} --reason changes --note 'fence ${open.join(', ')}'`)}` } };
  }
  return { warning: [`PR ${pr} affects features the owner's record waives from a check, so nothing tested them: ${waived.join(', ')}`, known].filter(Boolean).join('. ') };
}

// Where the regressions these stories hold stand with the owner: { refuse } while one lacks its facts or
// the approval, else { approved: [{ id, record, row }] }
// affected: the features this pull request reaches, or null where that is not yet known
function heldOf(pr, rows, { root, bd, verifyRecord, affected = null }) {
  const own = storiesOn(rows, root, bd);
  // what an outside pull request says it is about: a regression held there for this pull request holds it
  const said = storiesOn(rows, root, bd, { beads: (R.lastRequest(rows) || {}).refs });
  const notes = [...own.notes, ...said.notes];
  const citing = (rid) => [...new Map([...own.citing(rid), ...said.citing(rid)].map((b) => [b.id, b])).values()];
  // a story that cannot be read may hold a regression: never taken as holding none
  if (notes.length) {
    return { refuse: { why: `PR ${pr}: whether a regression is held cannot be told. ${notes.join(' ')}`, fix: `Make the pull request's beads and story files readable, then check again: ${R.cmd('merge-gate.js', `check ${pr}`)}` } };
  }
  const held = own.texts.flatMap((t) => HELD.parseHeld(t))
    .filter((r) => (r.pr ? r.pr === String(pr) : affected === null || affected.includes(r.id)))
    .concat(said.texts.flatMap((t) => HELD.parseHeld(t)).filter((r) => r.pr === String(pr)));
  // the verified record, with the owner's own messages it rests on
  const ownerWords = (rid) => {
    const verdict = require('./lib/gate-context.js').tableRecord(root, rid, verifyRecord, citing(rid));
    return { ...verdict, inputs: verdict.ok ? verdict.inputs.map((h) => String(h.text || '')) : [] };
  };
  const at = [...new Set(held.map((r) => r.id))].map((id) => ({ id, ...HELD.standing(id, held, { pr, ownerRecord: ownerWords }) }));
  const short_ = at.filter((x) => x.state === 'incomplete');
  if (short_.length) {
    return { refuse: { why: `PR ${pr} is held on a regression the owner cannot yet judge: ${short_.map((x) => `${x.id} lacks ${x.lacks.join(', ')}`).join('; ')}`,
      fix: `Its owner completes the "## Held regressions" row in the story. Send it back: ${R.cmd('review.js', `send-back ${pr} --reason changes --note 'complete the held regression'`)}` } };
  }
  const waiting = at.filter((x) => x.state === 'waiting');
  if (waiting.length) {
    return { waiting: true, refuse: { why: `PR ${pr} is held: ${waiting.map((x) => `${x.id} cannot be fixed (${HELD.facts(x.row)}) and waits for the owner's very explicit approval: ${x.why}`).join('; ')}`,
      fix: `Mark the story blocked and have the Chief of Staff put these facts to the owner, to discuss whether to proceed. It goes on only when the owner sends, as a message of its own, ${waiting.map((x) => `"${HELD.sentence(x.id, pr)}"`).join(' and ')}, and that record is in the row's Approval cell; then its tests are updated in this pull request, so it merges green. Otherwise it is not shipped. Only a regression that is fixed has its row removed.` } };
  }
  return { approved: at.filter((x) => x.state === 'approved') };
}

// The passing review of this head when the pull request is red on purpose: its checks failed, that review matched each
// failure to a held regression (agents/pr-reviewer.md), and the owner has yet to approve it. Else null, also when that
// cannot be told. For lib/red-prs.js; beads: the tracker's
function heldReview(root, pr, { head, ci, team, repo, beads, verifyRecord }) {
  try {
    const { rows, problem } = R.read(root, pr);
    const v = R.evaluate(pr, rows, { head, ci, botsCount: botsCountOf(team), problem, repo });
    if (!v.review || v.ok) return null;
    return heldOf(pr, rows, { root, bd: { list: () => beads, show: (id) => beads.find((b) => b.id === id) || null }, verifyRecord }).waiting ? v.review : null;
  } catch (err) { return null; }
}

const shipping = (pr, approved) => `PR ${pr} ships a known regression the owner approved: ${approved.map((x) => `${x.id} (${x.record}; ${HELD.facts(x.row)})`).join('; ')}`;

function updateTests(pr, approved, reason) {
  const ids = approved.map((x) => x.id).join(', ');
  return `The owner approved shipping the ${ids} regression${approved.length === 1 ? '' : 's'}. Its owner updates the broken tests to the new behaviour in this pull request, so CI and every check pass and main stays green: ${R.cmd('review.js', `send-back ${pr} --reason ${reason} --note 'update the tests of the approved ${ids} regression'`)}`;
}

const hasOrigin = (dir) => spawnSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 5000 }).status === 0;

function isCheckoutOf(dir, repo) {
  const r = spawnSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 && Boolean(repo) && sameRepo(repoOf(r.stdout.trim()), repo);
}

// The Delivery Manager's detached product checkout is brought to the base, so readiness reads the
// features and checks as they stand. A checkout on a branch, or with changes, is someone's work: left.
function refreshProduct(roleDir) {
  const dir = roleDir && path.join(roleDir, 'product');
  if (!dir || !fs.existsSync(dir)) return;
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', timeout: 20000 });
  if (git('symbolic-ref', '--quiet', 'HEAD').status === 0) return;
  const status = git('status', '--porcelain');
  if (status.status !== 0 || status.stdout.trim()) return;
  if (git('fetch', '--quiet', 'origin').status !== 0) return;
  const at = git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD');
  // forward only, so no commit made here is left behind, and no ignored file is written over
  if (at.status === 0 && git('merge-base', '--is-ancestor', 'HEAD', at.stdout.trim()).status === 0) git('checkout', '--quiet', '--no-overwrite-ignore', '--detach', at.stdout.trim());
}

// the story files of the beads the review request names: { texts, notes, citing(record) -> the beads, as read, whose story cites it }
function storiesOn(rows, root, bd, req = R.lastRequest(rows) || {}) {
  const texts = []; const notes = []; const of = [];
  const ids = new Set([...(req.stories || []), ...(req.beads || [])]);
  const store = bd || (ids.size ? require('./lib/bd.js').makeBd({ cwd: root, timeoutMs: 10000 }) : null);
  let known = new Map();
  // several in one read: the role gate has 45 seconds for the whole merge
  if (ids.size > 1) { try { known = new Map(store.list({ all: true }).map((b) => [b.id, b])); } catch (err) { /* each by itself */ } }
  for (const id of ids) {
    let file = null; let bead = {};
    try { bead = known.get(id) || store.show(id) || {}; file = (bead.metadata || {}).story_file; } catch (err) { notes.push(`Bead ${id} was not read.`); }
    if (!file || path.basename(String(file)) !== String(file)) continue;
    try { texts.push(fs.readFileSync(path.join(root, '.delivery', 'stories', String(file)), 'utf8')); of.push({ ...bead, id: bead.id || id }); } catch (err) { notes.push(`Story file ${file} was not read.`); }
  }
  return { texts, notes, citing: (rid) => of.filter((b, i) => texts[i].includes(rid)) };
}

function defaultPlanDrift(root, bd) {
  let beads = null;
  try { beads = bd.list({ all: true }); } catch (err) { beads = null; }
  return require('./lib/plan-sync.js').drift(root, { beads });
}

// check while the owner's pause holds: the pause first and what to tell the builder, then what else the merge lacks. Those
// reasons carry no command: asking for a review now would be work the pause holds too.
function pausedCheck(who, pr, paused, { head, gh, repo, planDrift, bd }) {
  let also;
  if (!repo) also = UNKNOWN(pr).split('\n')[0].replace(/[.:]\s*$/, '');
  else {
    try { if (who.roleId === 'delivery-lead') refreshProduct(who.roleDir); const g = gate(who.root, pr, { head, gh, team: who.team, repo, planDrift, bd, roleDir: who.roleDir }); also = g.ok ? null : g.why; } catch (err) { also = `the rest of the gate could not run (${String(err.message).split('\n')[0]})`; }
  }
  return { code: 1, out: [`merge-gate: refused: ${paused}.`,
    `Leave PR ${pr} open and tell the builder that the merge waits for the owner; read the pause with ${R.cmd('goal.js', 'show', who.root)}`,
    ...(also ? [`Not only the pause, for after the owner lifts it: ${also}.`] : [])].join('\n') };
}
function check(root, pr, given) {
  const opts = { ...given, bd: readingOf(root, given.bd) };
  const g = gate(root, pr, opts);
  // computed here, not in gate(): the role gate runs gate() inside a hook, and this maps the product
  const impact = g.ok ? impactStep(pr, g.view, g.head, g.rows, { root, ...opts }) : null;
  const warn = [...(g.warnings || []).map((w) => w.detail), ...(impact ? [impact] : [])].map((d) => `warning: ${d}`);
  if (!g.ok) return { code: 1, out: [`merge-gate: refused: ${g.why}.`, g.fix, ...warn].join('\n'), gate: g };
  const via = g.view.unavailable ? ` (gh: ${g.view.unavailable}; head and CI from the record)` : '';
  return { code: 0, out: [`merge-gate: PR ${pr} passes at ${R.short(g.head)}: review ${g.review.id} by ${g.review.reviewer}, CI green${via}.`,
    'Two steps, each a Bash call of its own, because a permission covers the command it names:',
    `1. Merge: ${mergeCmdFor(g.view)(pr, opts.repo, R.FULL_SHA.test(g.head) ? g.head : null)}`,
    `2. Record it: ${R.cmd('merge-gate.js', `merged ${pr}`)}`, ...warn].join('\n'), gate: g };
}

// gh's options that take a value; anything else starting with - is a flag
const VALUE_FLAGS = ['--match-head-commit', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '-R', '--repo'];
// The `gh pr <sub>` calls in a command: [{ sub, pr, target, head, flags, repo }]. Environment
// assignments and `env` are skipped only before the executable; every later word is an argument.
function ghPrCalls(command) {
  const L = require('../hooks/scripts/lane.js');
  const out = [];
  for (const seg of L.splitCommand(command)) {
    const t = L.tokens(seg);
    let k = 0;
    while (k < t.length && (t[k] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[k]))) k++;
    if (path.basename(t[k] || '') !== 'gh') continue;
    const words = [];
    const flags = [];
    let repo = null;
    let head = null;
    for (let i = k + 1; i < t.length; i++) {
      const x = t[i];
      const long = x.startsWith('--');
      // the value after = is dropped for short options too: -a=true is -a (Copilot 183)
      const [f, inline] = x.startsWith('-') ? x.split(/=(.*)/s) : [x, undefined];
      if (VALUE_FLAGS.includes(f)) {
        const val = inline !== undefined ? inline : t[++i];
        if (f === '-R' || f === '--repo') repo = val;
        if (f === '--match-head-commit') head = val;
        continue;
      }
      if (x.startsWith('-') && x !== '-') { flags.push(f); continue; }
      words.push(x);
    }
    if (words[0] !== 'pr') continue;
    const target = words[2] || '';
    const m = /^(\d+)$/.exec(target) || /\/pull\/(\d+)(?:[/?#].*)?$/.exec(target);
    const isUrl = /^[a-z]+:\/\//i.test(target) || target.includes('@');
    const urlRepo = isUrl ? repoOf(target) : null;
    // a URL that is not a github.com pull request names no repository the gate can trust
    out.push({ sub: words[1], pr: m ? m[1] : null, target, head, flags, repo: isUrl ? urlRepo : repo, repoConflict: !!(isUrl && (!urlRepo || (repo && !sameRepo(urlRepo, repo)))) });
  }
  return out;
}

// a short cluster carrying the letter (-a, -as), or the long name in any form (--auto, --auto=true)
const hasFlag = (flags, long, letter) => flags.some((f) => f === long || (letter && /^-[A-Za-z]+$/.test(f) && f.includes(letter)));

// The lane's check for the Delivery Manager's gh: null to allow, or the two-line reason
function mergeCommandProblem(command, { root, team, gh, roleDir } = {}) {
  const product = productRepoOf(team, { roleDir });
  const rest = restMergeProblem(command, { root, team, gh, product, roleDir });
  if (rest) return rest;
  for (const c of ghPrCalls(command)) {
    if (c.sub === 'review' && hasFlag(c.flags, '--approve', 'a')) return `approvals are review rows, not GitHub approvals: the gate reads the review record.\nRecord the reviewer's outcome: ${R.cmd('review.js', `record ${c.pr || '<pr>'} --head <sha> --result pass --by <subagent id> --summary '<one line>'`)}`;
    if (c.sub !== 'merge') continue;
    const which = c.pr || '<pr number>';
    if (!c.pr) return `merging needs the pull request's number, so its review can be checked (got ${c.target ? `"${c.target.slice(0, 60)}"` : 'none'}).\nRun: ${R.cmd('merge-gate.js', `check ${which}`)}, then ${mergeCmd(which, product || '<owner/name>')}`;
    const bad = c.flags.find((f) => /^--(?:adm|aut)/.test(f)) || (hasFlag(c.flags, null, 'a') ? '-a' : null);
    if (bad) return `\`gh pr merge ${bad}\` merges outside the gate (${/adm/.test(bad) ? 'it bypasses the branch rules' : 'it merges later, on whatever head is there'}).\nMerge now, on the reviewed head: ${mergeCmd(c.pr, product || '<owner/name>')}`;
    if (!product) return `merge of PR ${c.pr} refused: ${UNKNOWN(c.pr).replace('\n', '.\n')}`;
    if (!c.repo || c.repoConflict) return `merge of PR ${c.pr} refused: name the product repository, so the reviewed pull request is the one merged.\nRun: ${mergeCmd(c.pr, product, c.head && R.FULL_SHA.test(c.head) ? c.head : null)}`;
    if (!sameRepo(c.repo, product)) return `merge of PR ${c.pr} refused: ${c.repo} is not the product repository (${product}), and its reviews are recorded only for that one.\nRun: ${mergeCmd(c.pr, product)}`;
    let g;
    try { g = gate(root, c.pr, { head: c.head, gh, team, repo: product, roleDir }); } catch (err) { return `the merge gate could not run (${String(err.message).split('\n')[0]}), so the merge is refused.\nRun: ${R.cmd('merge-gate.js', `check ${c.pr}`)}`; }
    if (!g.ok) return `merge of PR ${c.pr} refused: ${g.why}.\n${g.fix}`;
    const full = R.FULL_SHA.test(g.head || '') ? g.head : null;
    if (!c.head) return `merge of PR ${c.pr} refused: name the reviewed head, so GitHub merges exactly that commit.\nRun: ${mergeCmd(c.pr, product, full)}`;
    if (!R.FULL_SHA.test(c.head)) return `merge of PR ${c.pr} refused: name the full head sha (40 characters), so GitHub merges exactly that commit.\nRun: ${mergeCmd(c.pr, product, full)}`;
  }
  return null;
}

// `gh api` calls on a pull request's merge endpoint get the same gate as `gh pr merge`.
function restMergeProblem(command, { root, team, gh, product, roleDir }) {
  const L = require('../hooks/scripts/lane.js');
  for (const seg of L.splitCommand(command)) {
    const c = L.ghApiCall(L.tokens(seg));
    if (!c || !/\/merges?(?:$|[/?])/.test(c.endpoint || '')) continue;
    const m = L.MERGE_ENDPOINT.exec(c.endpoint || '');
    const sha = c.fields.sha || null;
    const pr = m ? m[2] : '<pr>';
    if (!m || c.method !== 'PUT' || c.bad) return `only a pull request's merge endpoint, as PUT with its fields inline, can be checked (got \`${seg.trim().slice(0, 80)}\`).\nRun: ${R.cmd('merge-gate.js', `check ${pr}`)} and the merge it prints`;
    if (!product) return `merge of PR ${pr} refused: ${UNKNOWN(pr).replace('\n', '.\n')}`;
    if (!sameRepo(m[1], product)) return `merge of PR ${pr} refused: ${m[1]} is not the product repository (${product}), and its reviews are recorded only for that one.\nRun: ${restMergeCmd(pr, product)}`;
    let g;
    try { g = gate(root, pr, { head: sha, gh, team, repo: product, roleDir }); } catch (err) { return `the merge gate could not run (${String(err.message).split('\n')[0]}), so the merge is refused.\nRun: ${R.cmd('merge-gate.js', `check ${pr}`)}`; }
    if (!g.ok) return `merge of PR ${pr} refused: ${g.why}.\n${g.fix}`;
    const full = R.FULL_SHA.test(g.head || '') ? g.head : null;
    if (!sha || !R.FULL_SHA.test(sha)) return `merge of PR ${pr} refused: name the reviewed head in full (\`-f sha=<40 characters>\`), so GitHub merges exactly that commit.\nRun: ${restMergeCmd(pr, product, full)}`;
  }
  return null;
}

function parse(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--head', '--project'].includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2)] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

// The beads of a request that take the merge and its deploy handoff: its stories, except a group with open items under
// it, for which the request's own beads under it stand (a request records their parent). With none of them under it,
// the group stays in the list and the mark says why it is refused.
function shippedBy(req, store) {
  const listed = req ? (req.stories || req.beads || []) : [];
  const read = (id) => { try { return store.show(id); } catch (err) { return null; } };
  let all = null;
  return [...new Set(listed.flatMap((id) => {
    const b = read(id);
    if (!b || (b.type || b.issue_type) !== 'epic') return [id];
    all = all || store.list({ all: true });
    const mine = G.openUnder(b, all).length ? (req.beads || []).filter((x) => (read(x) || {}).parent === id) : [];
    return mine.length ? mine : [id];
  }))];
}

// state-merged on each story the merge carried whose author is the pull request's owner; retry-safe:
// a story already marked for this pull request is skipped, a failed update is reported for a retry
function markMerged(pr, req, who, { cwd, env, bd, now }) {
  const evidence = require('./evidence.js');
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 });
  const lines = [];
  let failed = false;
  for (const id of shippedBy(req, store)) {
    let b = null;
    try { b = store.show(id); } catch (err) { b = null; }
    if (!b) { lines.push(`${id}: not marked merged (bd cannot read it)`); failed = true; continue; }
    if (req.owner && !G.authorsOf(b).actors.some((a) => R.norm(a) === req.owner)) { lines.push(`${id}: not marked merged: its author is not ${req.owner}, who opened PR ${pr}`); continue; }
    if ((b.labels || []).includes(G.STATE.merged) && String((b.metadata || {}).merged_pr) === String(pr) && b.metadata.merged_sha) { lines.push(`${id}: already marked merged (${pr})`); continue; }
    let r;
    try { r = evidence.main(['state', id, 'merged', '--pr', String(pr)], { cwd, env, bd: store, now, who }); } catch (err) { r = { code: 1, out: err.message }; }
    if (r.code !== 0) { lines.push(`${id}: not marked merged (${String(r.out).replace(/^evidence\.js: /, '').split('\n')[0]})`); failed = true; } else lines.push(r.out.replace(/^evidence\.js: /, ''));
  }
  return { lines, failed };
}

// One handoff per story the merge carried that is marked merged and not yet deployed; a story not
// marked (bd could not read it, another author) gets none: its line above says what to do by hand.
function handOver(pr, req, who, { bd, now, head }) {
  const HO = require('./lib/handoff.js');
  const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 });
  const lines = [];
  for (const id of shippedBy(req, store)) {
    let b = null;
    try { b = store.show(id); } catch (err) { b = null; }
    if (!b || b.status === 'closed' || !G.stateOf(b) || G.stateOf(b) === 'cut') continue;
    // the deploy of this merge is the step: not yet taken when no deploy is recorded after it (a first
    // merge, or a follow-up PR on a story already deployed or verified; Copilot, #86)
    const bm = b.metadata || {};
    if (bm.deployed_at && (!bm.merged_at || Date.parse(bm.deployed_at) >= Date.parse(bm.merged_at))) continue;
    // only a story this PR marked: the same author check as markMerged, and merged by this PR, so a
    // story merged by another PR keeps its own handoff (Copilot, #86)
    if (req.owner && !G.authorsOf(b).actors.some((a) => R.norm(a) === req.owner)) continue;
    if (String((b.metadata || {}).merged_pr || '') !== String(pr)) continue;
    let r = null;
    try { r = HO.queue(who.root, { bead: id, step: 'deploy', to: who.instance, from: who.instance, pr, sha: head, at: now }); } catch (err) { lines.push(`${id}: the deploy was not handed to the watchdog (${err.message})`); continue; }
    if (r) lines.push(`${id}: its deploy is handed to the watchdog, which wakes ${who.instance} for it if this turn ends first`);
  }
  return lines;
}

function defaultPlanSync(who, { bd, env, now, pr }) {
  let beads = null;
  try { beads = (bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 })).list({ all: true }); } catch (err) { beads = null; }
  try { return require('./lib/plan-sync.js').apply(who.root, { beads, team: who.team, roleDir: who.roleDir, env, now, pr, clone: false }); } catch (err) { return { ok: false, lines: [], problems: [String(err.message).split('\n')[0]] }; }
}

function main(argv, { cwd = process.cwd(), env = process.env, bd, gh, now, who: given, planSync, planDrift, verifyRecord } = {}) {
  const a = parse(argv);
  const [sub, pr] = a._;
  if (!sub || !pr || !R.PR.test(pr)) return { code: 2, out: USAGE };
  const who = given || whoAmI({ cwd, env, project: a.project });
  if (!who.root) return { code: 2, out: 'merge-gate.js: no project found; pass --project <root>' };
  const repo = productRepoOf(who.team, { roleDir: who.roleDir });
  if (sub === 'check') {
    let paused;
    try { paused = require('./lib/goal.js').mergePause(who.root, { verifyRecord }); } catch (err) { paused = `the owner's pause cannot be read (${String(err.message).split('\n')[0]})`; }
    if (paused) return pausedCheck(who, pr, paused, { head: a.head, gh, repo, planDrift, bd });
  }
  if (!repo && (sub === 'check' || sub === 'merged')) return { code: 1, out: `merge-gate.js: ${UNKNOWN(pr)}` };
  if ((sub === 'check' || sub === 'merged') && who.roleId === 'delivery-lead') refreshProduct(who.roleDir);
  if (sub === 'check') return check(who.root, pr, { head: a.head, gh, team: who.team, repo, planDrift, bd, roleDir: who.roleDir });
  if (sub !== 'merged') return { code: 2, out: USAGE };
  const wp = writerProblem(who, ['delivery-lead']);
  if (wp) return { code: 1, out: `merge-gate.js: ${wp}` };
  const { rows, problem } = R.read(who.root, pr);
  if (problem) return { code: 1, out: `merge-gate.js: ${problem}.` };
  const req = R.lastRequest(rows);
  const at = now || new Date().toISOString();
  let row = rows.find((r) => r.type === 'merged');
  const out = [];
  if (!row) {
    const view = ghFor(who.root, gh, repo)(pr) || { unavailable: 'no answer' };
    if (!view.unavailable && String(view.state || '').toUpperCase() !== 'MERGED') return { code: 1, out: `merge-gate.js: PR ${pr} is ${String(view.state || 'not merged').toLowerCase()} on GitHub, not merged.\nMerge it first: ${mergeCmd(pr, repo)}` };
    const head = view.headRefOid || a.head;
    if (!head) return { code: 2, out: `merge-gate.js: gh cannot read PR ${pr} (${view.unavailable}); name the merged head: merge-gate.js merged ${pr} --head <sha>` };
    // a merge without a passing review on its head (outside the gate) is recorded, and is a warning
    const v = R.evaluate(pr, rows, { head, ci: { state: 'green', names: [] }, mergeable: null, botsCount: botsCountOf(who.team), repo });
    // a review made after the merge settles the change, and the gate did not let it in
    // (open: GitHub said at the review that it was not merged yet; only without that note are two machines' clocks compared)
    const late = Boolean(v.ok && (v.review.reviewed_after_merge || (!v.review.open && Date.parse(v.review.at) > Date.parse(view.mergedAt))));
    if (v.ok && !late && v.review.origin && !v.review.open && !view.mergedAt) return { code: 1, out: `merge-gate.js: when PR ${pr} was merged is not known${view.unavailable ? ` (gh: ${view.unavailable})` : ''}, so neither is whether its review came before; the merge is not recorded.\nOnce GitHub answers: ${R.cmd('merge-gate.js', `merged ${pr}`)}` };
    // merge_commit is the commit the merge put on the base: a change on main counts as
    // settled only when it is one of these (lib/release-record.js), so a direct push that names the pull request in its subject is not taken for it
    row = R.append(who.root, pr, { type: 'merged', repo, head, merged_at: view.mergedAt || null, merge_commit: (view.mergeCommit && view.mergeCommit.oid) || null, beads: req ? req.beads || [] : [], gated: v.ok && !late, ...(late ? { reviewed_after_merge: true } : {}), by: who.roleId, actor: who.actor || who.instance, at }, who.instance);
    out.push(`${row.id}: PR ${pr} merged at ${R.short(head)}`);
    const unpublished = R.publish(who.root, pr, who.instance, 'merged', { env });
    if (unpublished) out.push(unpublished);
    if (!v.ok) {
      const w = require('./lib/warnings.js').record(who.root, { kind: 'merge-ungated', rule: 'R-32', bead: (req && req.beads && req.beads[0]) || null, detail: `PR ${pr} merged at ${R.short(head)} without a passing review of that head: ${v.why}`, raisedBy: who.instance, instance: who.instance });
      out.push(`warning ${w ? w.id : 'unrecorded'}: merged without a passing review of ${R.short(head)} (${v.why})`);
    }
  } else out.push(`${row.id}: PR ${pr} is recorded as merged at ${R.short(row.head)}`);
  if (!req) return { code: 0, out: [...out, `no bead is recorded for PR ${pr}: set its state by hand, \`evidence.js state <bead> merged --pr ${pr}\``].join('\n') };
  // the story's merge time is GitHub's, when it has one, not when this was recorded: a deploy made
  // between the two is this merge's deploy, not an earlier one (lib/handoff.js; Copilot, #86)
  const m = markMerged(pr, req, who, { cwd, env, bd, now: row.merged_at || at });
  out.push(...m.lines);
  // the deploy is the next step, and it is this role's: handed to the watchdog (lib/handoff.js), which
  // wakes this session at its next pass if its turn ends here, instead of after the two-hour stall limit
  out.push(...handOver(pr, req, who, { bd, now: at, head: row.head }));
  // fix on fix (R-22): a second fix on the same symptom within 48 h opens a spike for its cause
  try { out.push(...require('./lib/andon.js').fixChain(who.root, { pr, bd: bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 }), now: at, who })); } catch (err) { out.push(`note: the fix-on-fix check did not run (${err.message})`); }
  // what shipped goes into the plan now: story statuses, the feature map at the merged head, pushed
  const ps = (planSync || defaultPlanSync)(who, { bd, env, now: at, pr });
  const plan = [...ps.lines.map((l) => `plan: ${l}`), ...ps.problems.map((p) => `plan: not done: ${p}`)];
  if (!ps.ok) plan.push(`The next merge is refused until the plan is up to date: ${R.cmd('plan-sync.js', 'apply')}`);
  if (m.failed) return { code: 1, out: [`${out.join('\n')}.\nRetry: ${R.cmd('merge-gate.js', `merged ${pr}`)}`, ...plan].join('\n') };
  return { code: 0, out: [...out, ...plan].join('\n') };
}

module.exports = { main, gate, heldReview, check, impactStep, productOf, mergeCmd, restMergeCmd, ghPrCalls, mergeCommandProblem, handOver };

if (require.main === module) {
  let r;
  try { r = main(process.argv.slice(2)); } catch (err) { r = { code: 2, out: `merge-gate.js: ${err.message}\n${USAGE}` }; }
  process.stdout.write(`${r.out}\n`);
  process.exitCode = r.code;
}
