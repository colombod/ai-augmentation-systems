// scripts/lib/waves.js — compounding waves (R-36), the half-built check (D5), and compounding-first
// selection with fixes and security first (R-41). Pure over beads, story files and the budget state;
// wave.js and plan.js supply the reads.
//
// A wave is a set of story beads in one product area that together deliver a verified increment. It
// is a label, wave-<n>, that materialise stamps from the story's `wave:` frontmatter, not a wave epic:
// a story's one parent is its phase epic, which carries the phase-review chain and the phase labels,
// and re-parenting every story under a wave epic would break that chain. A label is additive, managed
// the way materialise already manages size labels, and readable with `bd list --label wave-2`.
// The current wave of an area is the lowest wave with a story neither verified nor cut. Owner ruling:
// the gates block only on serious divergence; everything else here is a warning.
const fs = require('fs');
const path = require('path');
const G = require('./gates.js');
const B = require('./budget.js');
const CW = require('./compounding.js');

const FIX_LABELS = ['bug', 'security'];
const waveOf = (b) => {
  const m = b && b.metadata && Number(b.metadata.wave);
  if (Number.isInteger(m) && m > 0) return m;
  const l = ((b && b.labels) || []).find((x) => /^wave-\d+$/.test(x));
  return l ? Number(l.slice(5)) : null;
};
const areaOf = (b) => G.areaOf(b);
// an item with no area of its own is grouped by its parent's id, or by none: that is no area anyone opened
const namesArea = (b) => Boolean(b.metadata && b.metadata.area);
const finished = (b) => ['verified', 'cut'].includes(G.stateOf(b));
// built: anything started, merged, deployed, verified or closed (a cut is not built)
const built = (b) => G.stateOf(b) !== 'cut' && (Boolean(G.stateOf(b)) || b.status === 'in_progress' || b.status === 'closed');

// Map area -> { waves: Map n -> beads, unwaved, current, built, verified }. `except` leaves out the
// bead being judged, so it does not count as work already built in its own area.
function areas(beads, { except } = {}) {
  const out = new Map();
  for (const b of beads) {
    if (!G.isStoryBead(b)) continue;
    const a = areaOf(b);
    if (!out.has(a)) out.set(a, { area: a, waves: new Map(), unwaved: [], current: null, built: false, verified: 0 });
    const x = out.get(a);
    const w = waveOf(b);
    if (w) (x.waves.get(w) || x.waves.set(w, []).get(w)).push(b); else x.unwaved.push(b);
    if (b.id !== except && built(b)) x.built = true;
    if (G.stateOf(b) === 'verified') x.verified++;
  }
  for (const x of out.values()) {
    const order = [...x.waves.keys()].sort((p, q) => p - q);
    x.order = order;
    x.current = order.find((n) => x.waves.get(n).some((b) => !finished(b))) || null;
  }
  return out;
}
const started = (stories, except) => stories.some((b) => b.id !== except && built(b));

// checked(b): an evidence-backed check (the daily plan's, from the done gate); by default the
// state-verified label. The current wave is the lowest with a story neither checked nor cut.
const isChecked = (checked) => checked || ((b) => G.stateOf(b) === 'verified');
function currentWave(x, { checked } = {}) {
  if (!checked) return x.current;
  return (x.order || []).find((n) => x.waves.get(n).some((b) => G.stateOf(b) !== 'cut' && !checked(b))) || null;
}
// "wave 2 of import: 3 of 5 stories checked on the customer's app"
function waveLine(x, { checked } = {}) {
  if (!x.order || !x.order.length) return null;
  const cur = currentWave(x, { checked });
  if (!cur) return `${x.area}: all ${x.order.length} wave(s) checked on the customer's app`;
  const s = x.waves.get(cur);
  const done = s.filter((b) => G.stateOf(b) !== 'cut' && isChecked(checked)(b)).length;
  const cut = s.filter((b) => G.stateOf(b) === 'cut').length;
  return `wave ${cur} of ${x.area}: ${done} of ${s.length - cut} stories checked on the customer's app${cut ? ` (${cut} cut)` : ''}`;
}

// ---- files touched (parallel builders take file-disjoint stories, R-23) ----
const norm = (p) => String(p).replace(/\/\*\*.*$|\/\*$/, '/').replace(/^\.\//, '');
function overlap(a, b) {
  const hit = [];
  for (const x of a || []) for (const y of b || []) {
    const p = norm(x.path);
    const q = norm(y.path);
    if (p === q || (p.endsWith('/') && q.startsWith(p)) || (q.endsWith('/') && p.startsWith(q))) hit.push(p.length <= q.length ? p : q);
  }
  return [...new Set(hit)];
}

// ---- fixes and security fixes (R-41 tier 1) ----
// { labelled, kind, link, ok, why }. Tier 1 skips the wave, lean and new-area rules, so the link must
// name something a builder cannot make up (PR 54 review B-1):
// - a `bug` with `fixes:` naming a merged, deployed or verified story; a failed check row that counts
//   (written by the Delivery Manager or a Reality Checker, on the declared surface, in an intact
//   chain); or the owner's own report of the defect (a record resting only on the owner's words, not a
//   goal decision, scoped to this bead or naming it);
// - a `security` bead with `finding:` naming a review finding by id (.delivery/reviews/<file>#<id>)
//   or a finding bead (labelled security and finding).
// Never the bead itself. The labels and links are the Delivery Manager's and Product Manager's to set, a rule the
// roles keep: nothing refuses another role. The label alone is ordinary work.
const STOP = new Set('after before every again from with this that when then them they their there have been into onto over under about fix fixes bug the and for'.split(' '));
const words = (t) => new Set((String(t || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) || []).filter((w) => w.length >= 4 && !STOP.has(w)).map((w) => w.replace(/s$/, '')));
const namesBead = (r, b) => [...words(b.title)].filter((w) => words(r.text).has(w)).length >= 2;
const EV_WRITERS = ['delivery-lead', 'reality-checker'];

// One link of one kind; { kind, link, ok, why }.
function oneLink(bead, kind, { root, beadOf, ownerRecord, byStoryId = () => null }) {
  const key = kind === 'bug' ? 'fixes' : 'finding';
  // the bead's metadata only, which the Delivery Manager or Product Manager sets; a story file is the
  // builder's to edit, so its fixes:/finding: lines are notes and never make a fix (re-review B-a)
  const link = String(((bead && bead.metadata) || {})[key] || '').replace(/\s+#.*$/, '').trim();
  const no = (why) => ({ kind, link, ok: false, why });
  const yes = () => ({ kind, link, ok: true });
  if (!link) return no(`labelled ${kind} with no ${key} link in the bead`);
  if (link === bead.id) return no(`${key} names the bead itself`);
  if (kind === 'bug') {
    if (/^(dec|in)-/.test(link)) {
      const r = ownerRecord(link, bead);
      if (!r.ok) return no(`fixes ${r.why}`);
      if (r.goal) return no(`fixes ${link}, a goal decision, not a report of this defect`);
      return namesBead(r, bead) ? yes() : no(`fixes ${link}, whose owner's words do not name this defect`);
    }
    const ev = /^ev-(.+)-\d+$/.exec(link);
    if (ev) {
      const chk = root ? G.readEvidenceChecked(root, ev[1]) : { rows: [], problem: 'no project' };
      // the file must match the head evidence.js recorded in its bead, as the done gate requires
      const problem = chk.problem || G.headProblem(chk, beadOf(ev[1]));
      const row = chk.rows.find((r) => r.id === link);
      if (problem || !row || row.type !== 'row' || row.result !== 'fail' || row.arm === 'side' || !EV_WRITERS.includes(row.by)) return no(`fixes ${link}, which is not a counting failed check row`);
      return yes();
    }
    // a story bead by its id, or by its story id (fixes: vault-0n9-3 for bead ex-vault-0n9-3)
    const target = beadOf(link) || byStoryId(link);
    if (!target || !G.isStoryBead(target)) return no(`fixes ${link}, which is not a story`);
    return ['merged', 'deployed', 'verified'].includes(G.stateOf(target)) ? yes() : no(`fixes ${link}, which is not shipped (merged, deployed or verified)`);
  }
  const at = /^(\.delivery\/reviews\/[^#]+)#([A-Za-z][\w.-]*)$/.exec(link);
  if (at) {
    const rel = path.posix.normalize(at[1]);
    if (!root || !rel.startsWith('.delivery/reviews/') || rel.includes('..')) return no(`finding ${link} is not a review finding`);
    let text = '';
    try { text = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (err) { return no(`finding ${link} does not exist`); }
    const esc = at[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\w.-])${esc}(?![\\w-])`).test(text) ? yes() : no(`finding ${link}: the review holds no finding ${at[2]}`);
  }
  const target = beadOf(link);
  const tl = (target && target.labels) || [];
  return target && tl.includes('security') && tl.includes('finding') ? yes() : no(`finding ${link} is neither a review finding (.delivery/reviews/<file>#<id>) nor a finding bead`);
}

// { labelled, kind, link, ok, why }: a bead with both labels counts when either link holds (Copilot 915).
// `story` is accepted for the callers' shape and ignored.
function fixLink(bead, story, { root, beadOf = () => null, ownerRecord = () => ({ ok: false, why: 'no record check' }), byStoryId } = {}) {
  const labels = (bead && bead.labels) || [];
  const kinds = FIX_LABELS.filter((l) => labels.includes(l));
  if (!kinds.length) return { labelled: false, ok: false };
  const results = kinds.map((k) => oneLink(bead, k, { root, beadOf, ownerRecord, byStoryId }));
  const hit = results.find((r) => r.ok);
  return { labelled: true, ...(hit || results[0]), ...(hit ? {} : { why: results.map((r) => r.why).join('; ') }) };
}

// ---- the recorded reason for a new area (R-41) ----
// The owner's yes to "Open <area> as a new product area?" (goal.js area_add), or a row of a roadmap's
// "## Areas" table (| Area | Reason | Record |) citing an owner record that verifies.
function roadmapAreas(root) {
  const out = [];
  let inits = [];
  try { inits = fs.readdirSync(path.join(root, '.delivery', 'initiatives')); } catch (err) { return out; }
  for (const i of inits) {
    let text = '';
    try { text = fs.readFileSync(path.join(root, '.delivery', 'initiatives', i, 'roadmap.md'), 'utf8'); } catch (err) { continue; }
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => /^##\s+Areas\b/i.test(l));
    if (at < 0) continue;
    for (const l of lines.slice(at + 1)) {
      if (/^#{1,2}\s/.test(l)) break;
      if (!l.trim().startsWith('|')) continue;
      const c = l.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.replace(/`/g, '').trim());
      if (!c[0] || /^:?-+:?$/.test(c[0]) || /^area$/i.test(c[0])) continue;
      out.push({ area: c[0], reason: c[1] || '', record: (/\bdec-[\w-]+/.exec(c.slice(1).join(' ')) || [null])[0], initiative: i });
    }
  }
  return out;
}

// the roadmap row's record must be the owner's and must name the area it is cited for (review m-6)
const recordNames = (r, area) => new RegExp(`(?<![\\p{L}\\p{N}])${String(area).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(r.text || '');
function areaReason(root, area, { ownerRecord = () => ({ ok: false }), ownerAreas } = {}) {
  const want = String(area).toLowerCase();
  let owned = ownerAreas;
  if (owned === undefined) { try { owned = require('./goal.js').value(root, 'areas', { warn: false }); } catch (err) { owned = null; } }
  if ((owned || []).some((a) => String(a).toLowerCase() === want)) return { by: 'the owner (goal.js area_add)' };
  let no = null;
  const row = roadmapAreas(root).find((r) => { if (r.area.toLowerCase() !== want || !r.reason || !r.record) return false; const rec = ownerRecord(r.record); if (!rec.ok || !recordNames(rec, area)) return false; const why = require('./gate-context.js').cannotAdd(r.record, rec); no = no || why; return !why; });
  return row ? { by: `the ${row.initiative} roadmap, citing ${row.record}` } : no ? { no } : null;
}

// ---- what the plan holds or notes; the role gate refuses no claim for these ----
const warn = (code, rule, detail) => ({ level: 'warn', code, rule, detail });
const block = (code, rule, detail) => ({ level: 'block', code, rule, detail });
const u = B.n1;

// Findings for starting `bead`. ctx: { beads (story beads), budget (B.state), team, fix (fixLink),
// reason (areaReason: { by }, { no: why its record is none } or null), filesOf(bead) -> [{ path }], builders, checkedAreas (G.checkedAreas, or
// null when not read), needsCheck(bead) -> whether the Reality Checker checks any of its criteria }.
function claimFindings(bead, { beads = [], budget = { set: false }, team, fix = { ok: false }, reason = null, filesOf = () => [], builders = 1, checkedAreas = null, needsCheck = () => false } = {}) {
  const no = reason && reason.no ? `: ${reason.no}` : '';
  if (no) reason = null;
  const f = [];
  const t = budget.table || B.table(null);
  const est = B.estimate(bead, { t, team });
  const need = est.units * (1 + t.reserve);
  const tier1 = Boolean(fix.ok);
  if (fix.labelled && !fix.ok) f.push(warn('fix-unlinked', 'R-41', `${fix.why}: checked and ranked as ordinary work`));
  if (budget.set && budget.partial) f.push(warn('spend-partial', 'R-34', 'the spend reading is partial (the transcript scan ran out of time); the budget checks used what was read'));
  // a story already started (the Delivery Manager handing it to another builder) is not a new start:
  // its share is held, and it counts as built in its own area and wave (Copilot 449)
  const already = built(bead);
  const A = areas(beads, { except: already ? null : bead.id });
  const area = areaOf(bead);
  const x = A.get(area) || { waves: new Map(), order: [], current: null, built: false };
  const w = waveOf(bead);
  const own = w ? (x.waves.get(w) || []) : [];
  // the bead's own wave has begun (in-flight work to finish) when another of its stories is built
  const waveStarted = already || started(own, bead.id);
  const others = beads.filter((b) => b.id !== bead.id && G.isStoryBead(b) && b.status === 'in_progress');

  // waves (R-36, D5)
  const fullNeed = (list) => list.filter((b) => !finished(b)).reduce((n, b) => n + B.estimate(b, { t, team }).units * (1 + t.reserve), 0);
  if (x.order.length && !tier1 && !already && (w || area !== 'none')) {
    const cur = x.current;
    if (cur && (!w || w > cur)) {
      const curStories = x.waves.get(cur);
      const halfBuilt = started(curStories, bead.id);
      const curNeed = curStories.reduce((n, b) => n + B.stillNeeds(b, B.estimate(b, { t, team }), t), 0);
      // what the current wave's own in-flight stories hold is already in inflightNeed: count it once
      const curHeld = curStories.filter(B.inFlight).reduce((n, b) => n + B.stillNeeds(b, B.estimate(b, { t, team }), t), 0);
      // the later wave this claim starts, whole (Copilot 896)
      const laterNeed = w && !waveStarted ? fullNeed(own) : need;
      const available = budget.set ? budget.remaining - (budget.inflightNeed - curHeld) : 0;
      const open = curStories.filter((b) => !finished(b)).map((b) => b.id);
      const what = `${w ? `wave ${w}` : 'no wave'}, while wave ${cur} of ${area} is not verified (${open.slice(0, 3).join(', ')}${open.length > 3 ? ', ...' : ''})`;
      if (halfBuilt && budget.set && laterNeed + curNeed > available) f.push(block('wave-half-built', 'D5', `${w ? `wave ${w}` : 'unwaved work'} while wave ${cur} of ${area} is unfinished: ${B.units(available)} available, wave ${cur} needs ${u(curNeed)}, ${w ? `wave ${w}` : 'this'} needs ${u(laterNeed)}; it would leave wave ${cur} half-built`));
      else f.push(warn('outside-wave', 'D5', `${what}: finish or cut wave ${cur} first`));
    }
  }
  // no product stories in an area before its reality check has passed end to end there (R-33). One story
  // that needs the check may start, since its deploy is where the first run happens; the rest wait for a
  // pass row. A linked fix is exempt: fixing the check itself is how an area gets one.
  if (checkedAreas && !tier1 && !already && G.isStoryBead(bead) && !checkedAreas.has(area) && needsCheck(bead)) {
    const pilot = beads.find((b) => b.id !== bead.id && G.isStoryBead(b) && areaOf(b) === area && built(b) && needsCheck(b));
    if (pilot) f.push(block('area-unchecked', 'R-33', `no reality check has passed end to end in area ${area} yet, and ${pilot.id} there already needs one: run its check (reality-check.js run-record ${pilot.id}) before more stories start in ${area}`));
  }
  // file-disjoint parallel builders and WIP (R-23, R-31)
  const mine = filesOf(bead);
  for (const o of others) {
    const hit = overlap(mine, filesOf(o));
    if (hit.length) f.push(warn('file-overlap', 'R-23', `touches ${hit.slice(0, 3).join(', ')}, as ${o.id} in progress does: parallel builders take file-disjoint stories`));
  }
  if (budget.lean && others.length && !tier1) f.push(warn('lean-wip', 'R-31', `lean mode (${u(budget.weeklyPct)}% of the week used, lean at ${budget.leanAt}%): one story at a time team-wide; ${others.length} already in progress`));
  else if (others.length >= builders) f.push(warn('wip', 'R-23', `${others.length} stories in progress for ${builders} builder(s)`));

  const areaF = [];
  // new areas (R-41): only when other areas already hold built work (front-hopping)
  const elsewhere = [...A.values()].some((y) => y.area !== area && y.built);
  if (namesArea(bead) && !x.built && elsewhere && !tier1 && !already) {
    if (budget.set && budget.nearLimit) areaF.push(block('new-area-near-limit', 'D5', `${area} is a new area and the budget is near the limit (${B.units(budget.remaining)} of ${u(budget.total)} left): only linked fixes start`));
    else if (!reason && budget.set && budget.half) areaF.push({ ...block('new-area', 'D1', `${area} is a new area with no recorded reason and half or less of the budget is left (${B.units(budget.remaining)} of ${u(budget.total)})${no}`), area });
    else if (!reason) areaF.push(warn('new-area', 'R-41', `${area} is a new area with no recorded reason (goal.js ask area_add ${area}, or a roadmap Areas row citing an owner record)${no}`));
    else if (budget.lean) areaF.push(warn('new-area-lean', 'R-31', `${area} is a new area (reason: ${reason.by}) started in lean mode`));
  }
  // budget-aware start (R-34): only an owner-set budget can refuse
  if (budget.set && !already) {
    if (est.unsized) f.push(warn('no-size', 'R-34', `no size label: estimated as ${est.size} (${u(est.units)} units)`));
    const pct = Math.round(t.reserve * 100);
    const free = `${B.units(budget.free)} are free after in-flight work`;
    if (tier1) {
      // a linked fix may use what in-flight work holds, but it must fit what is left (review I-2)
      if (need > budget.remaining) f.push(block('fix-over-budget', 'D5', `the linked fix needs ${u(need)} units with the ${pct}% reserve; ${B.units(budget.remaining)} are left`));
    } else if (![...f, ...areaF].some((y) => y.level === 'block')) {
      if (waveStarted) {
        if (need > budget.free) f.push(warn('budget-short', 'R-34', `needs ${u(need)} units with the ${pct}% reserve; ${free}: wave ${w} is under way, so finish it and start nothing new`));
      } else if (w) {
        // this claim starts its wave: the whole wave must fit, or it ends half-built (review I-1)
        const waveNeed = fullNeed(own);
        if (waveNeed > budget.free) f.push(block('budget-short', 'D5', `wave ${w} of ${area} needs ${u(waveNeed)} units with the ${pct}% reserve to finish; ${free}: starting it risks half-built work`));
      } else if (need > budget.free) f.push(block('budget-short', 'D5', `needs ${u(need)} units with the ${pct}% reserve; ${free}: starting it risks half-built work`));
    }
  }

  f.push(...areaF);
  return f;
}

// ---- selection (R-41) ----
// Ranks ready candidates: tier 1 linked fixes, then what has its answers, by what it draws on, leaves behind and brings to
// a customer (lib/compounding.js), then what has not, but for a P0, which waits for no
// question; a later wave after the current one; equal there, the Product Manager's
// priority, tier 2 before tier 3 (new areas), score, size;
// budget-scaled admission holds what may not start now. ctx as claimFindings plus storyOf(bead),
// fixOf(bead), reasonOf(area). Returns [{ id, tier, score, reasons, refused, warnings }];
// ask: it lacks an answer it is ranked by, held: something else than that refuses it. beadOf: any item, story or not.
function rank(candidates, { beads = [], budget = { set: false }, team, storyOf = () => null, fixOf = () => ({ ok: false }), reasonOf = () => null, gateBlocks = () => [], startHeld = () => null, checkedAreas = null, needsCheck, beadOf = (id) => beads.find((b) => b.id === id) || null } = {}) {
  const t = budget.table || B.table(null);
  const A = areas(beads);
  const verified = beads.filter((b) => G.stateOf(b) === 'verified');
  const vSurfaces = new Set(verified.map((b) => b.metadata && b.metadata.surface).filter(Boolean));
  const byStory = new Map(beads.map((b) => [String((b.metadata && b.metadata.story) || b.id), b]));
  const builtAny = [...A.values()].some((y) => y.built);
  const out = candidates.map((c) => {
    const story = storyOf(c);
    const fix = fixOf(c, story);
    const reasons = [];
    const warnings = [];
    if (fix.labelled && !fix.ok) warnings.push(`${fix.why}: ranked as ordinary work`);
    // work under a story with an area is in that area
    let at = c;
    for (let i = 0; at && !namesArea(at) && i < 6; i++) at = at.parent ? beadOf(at.parent) : null;
    const area = areaOf(at || c);
    const x = (area !== 'none' && A.get(area)) || { built: false, current: null, waves: new Map() };
    const isNew = namesArea(c) && !x.built && builtAny;
    const tier = fix.ok ? 1 : isNew ? 3 : 2;
    if (fix.ok) reasons.push(`${fix.kind} with ${fix.kind === 'bug' ? 'fixes' : 'finding'} ${fix.link}`);
    let score = 0;
    const deps = require('./plan-docs.js').listValue(story && story.meta && story.meta.depends_on);
    const vdeps = deps.filter((d) => G.stateOf(byStory.get(d) || {}) === 'verified');
    if (vdeps.length) { score += 3 * vdeps.length; reasons.push(`builds on verified ${vdeps.join(', ')}`); }
    if (x.verified) { score += 2; if (at) reasons.push(`area ${area} has ${x.verified} verified`); }
    if (c.metadata && vSurfaces.has(c.metadata.surface)) { score += 1; reasons.push(`same surface ${c.metadata.surface} as verified work`); }
    const w = waveOf(c);
    let waveStarted = false;
    if (w && x.current === w) {
      score += 2;
      waveStarted = started(x.waves.get(w), c.id);
      if (waveStarted) score += 1;
      reasons.push(`current wave ${w} of ${area}${waveStarted ? ', under way' : ''}`);
    } else if (w && x.current && w > x.current && !fix.ok) { score -= 3; reasons.push(`waits for wave ${x.current} of ${area}`); }
    const modified = ((story && story.files) || []).filter((f) => f.action === 'modify').length;
    if (modified) { score += 1; reasons.push(`changes ${modified} existing file(s)`); }
    const reuses = require('./plan-docs.js').listValue(story && story.meta && story.meta.reuses);
    if (reuses.length) { score += Math.min(2, reuses.length); reasons.push(`reuses ${reuses.join(', ')}`); }
    if (isNew) reasons.push(`new area ${area}`);
    // what it draws on, leaves behind and brings to a customer (R-41), compared in that order; size only breaks ties
    const w3 = CW.worth({ ...c, size: story && story.meta && story.meta.size }, beadOf, built);
    reasons.push(...w3.reasons);
    const lacks = CW.lacks({ ...c, size: story && story.meta && story.meta.size });
    // admission: the same findings lib/daily-plan.js claimAdmission reads, so select and the Delivery
    // Manager's pass offer the same work (review I-5)
    const reason = isNew ? reasonOf(area) : null;
    const found = claimFindings(c, { beads, budget, team, fix, reason, builders: Infinity, checkedAreas, needsCheck });
    const blocks = [...[startHeld(c)].filter(Boolean), ...gateBlocks(c), ...found.filter((x) => x.level === 'block')];
    const ask = tier !== 1 && CW.unanswered(lacks);
    const refused = blocks.length ? blocks.map((x) => `${x.detail} (${x.rule})`).join('; ') : null;
    if (!refused) for (const x of found) if (['new-area', 'new-area-lean', 'outside-wave'].includes(x.code)) warnings.push(x.detail);
    if (reason && reason.by) reasons.push(`area reason: ${reason.by}`);
    const est = B.estimate(c, { t, team });
    return { id: c.id, title: c.title, name: CW.answersOf(c).name, priority: c.priority ?? 2, tier, score, reasons, refused, held: blocks.some((x) => x.code !== 'answers-missing'), ask, warnings, estimate: est.units, worth: w3.order, ...(lacks.length ? { lacks: CW.lackText(lacks), supply: CW.supply(c.id, lacks) } : {}), waits: Boolean(w && x.current && w > x.current) };
  });
  const turn = (r) => (!r.ask ? 1 : r.priority === 0 ? 0 : 2);
  const by = (p, q) => q.worth.reduce((n, v, i) => n || v - p.worth[i], 0);
  return out.sort((p, q) => (p.held - q.held) || ((q.tier === 1) - (p.tier === 1)) || (p.waits - q.waits) || (turn(p) - turn(q)) || by(p, q) || (p.priority - q.priority) || (p.tier - q.tier) || (q.score - p.score) || (p.estimate - q.estimate) || String(p.id).localeCompare(String(q.id)));
}

// Fix beads in progress that are not stories: they hold budget too (Copilot 726)
// in progress, or closed merged or deployed and not yet verified (Copilot 947)
function activeFixes(bd, known) {
  if (!bd) return [];
  const out = new Map();
  for (const label of FIX_LABELS) {
    let list = [];
    try { list = bd.list({ label, all: true }) || []; } catch (err) { list = []; }
    for (const b of list) if (!known.has(b.id) && !G.isStoryBead(b) && B.inFlight(b)) out.set(b.id, b);
  }
  return [...out.values()];
}

// The reads claimFindings and rank need, from the project: story files, owner records, the budget.
// budget: a precomputed B.state (tests, a caller that has one) or undefined to compute it.
function contextFor(root, { bd, team, beads = [], verifyRecord, budget, now, deadline, budgetOpts = {} } = {}) {
  const C = require('./gate-context.js');
  const stories = new Map();
  const storyOf = (b) => { if (!stories.has(b.id)) stories.set(b.id, C.readStory(root, b)); return stories.get(b.id); };
  const known = new Map(beads.map((b) => [b.id, b]));
  const beadOf = (id) => known.get(id) || (bd ? (() => { try { return bd.show(id); } catch (err) { return null; } })() : null);
  let builders = 1;
  try { builders = require('./manifest.js').expandInstances(team).filter((i) => i.role.id === 'builder' && !i.role.retired).length || 1; } catch (err) { builders = 1; }
  let ownerAreas = null;
  try { ownerAreas = require('./goal.js').value(root, 'areas', { warn: false, verifyRecord }); } catch (err) { ownerAreas = null; }
  const covers = new Map();
  const needsCheck = (b) => {
    if (!covers.has(b.id)) {
      try { const inp = C.gateInputs(root, b, { bd, team }); covers.set(b.id, G.checkCovered(inp.story, inp.surface).length > 0); } catch (err) { covers.set(b.id, true); } // unreadable: fail closed, the area gate holds
    }
    return covers.get(b.id);
  };
  const fixOf = (b, story) => fixLink(b, story === undefined ? storyOf(b) : story, { root, beadOf, ownerRecord: (id, item) => C.ownerRecord(root, id, verifyRecord, { about: { items: [item.id] } }), byStoryId: (sid) => beads.find((x) => G.isStoryBead(x) && String((x.metadata || {}).story || '') === sid) || null });
  let hold = null;
  return {
    beads, team, builders, storyOf, needsCheck, beadOf,
    // the owner's new work switch (lib/daily-plan.js newWorkHold), so select says why nothing is offered
    startHeld: (b) => (hold || (hold = require('./daily-plan.js').newWorkHold(root, { bd, team, all: beads, show: beadOf, fixOf, now, verifyRecord })))(b),
    checkedAreas: G.checkedAreas(root, beads),
    budget: budget || B.state(root, { team, beads: [...beads, ...activeFixes(bd, known)], now, verifyRecord, deadline, ...budgetOpts }),
    // the readiness blocks (changed criteria, an unknown surface), so select
    // lists such work under Not now (Copilot 929)
    gateBlocks: (b) => {
      try {
        const inp = C.gateInputs(root, b, { bd, team });
        const isStory = G.isStoryBead(b);
        // never made ready, and it does not say why it is worth doing now; a linked fix does not wait for that
        const left = isStory && inp.story && CW.asked(b) && !fixOf(b).ok ? CW.lacks({ ...b, size: inp.story.meta.size }) : [];
        return [...(CW.unanswered(left) ? [{ level: 'block', code: 'answers-missing', rule: 'R-41', detail: `it lacks an answer (${CW.lackText(left)})`, supply: CW.supply(b.id, left) }] : []),
          ...(isStory && inp.story ? G.readyFindings({ story: inp.story, surfaces: inp.surfaces, surfaceMissing: inp.surfaceMissing, bead: b, checkScript: inp.checkScript }) : []),
          ...G.claimDivergence({ story: isStory ? inp.story : null, isStory, bead: b, parent: inp.parent, parentStory: inp.parentStory })].filter((x) => x.level === 'block');
      } catch (err) { return []; }
    },
    fixOf,
    // the command that answers for an item no gate asks (lib/compounding.js), or null
    unasked: (b) => { const cmd = CW.unasked(b); return cmd && !fixOf(b).ok ? cmd : null; },
    reasonOf: (area) => areaReason(root, area, { ownerRecord: (id) => C.ownerRecord(root, id, verifyRecord, { about: { project: true } }), ownerAreas }),
    filesOf: (b) => ((storyOf(b) || {}).files || []),
  };
}

// A story, or work labelled a fix: what the plan offers unasked, as it does an urgent bug. Anything else is offered once it
// has its answers.
const planned = (b) => G.isStoryBead(b) || FIX_LABELS.some((l) => (b.labels || []).includes(l));
const offered = (r, b) => !r.refused && (!r.ask || planned(b) || (r.priority === 0 && CW.isBug(b)));

// Why an open item is not next work, or null. bd copies a parent's labels to a new child, so under a parent that carries
// one of a kind it is no word on the child: a follow-up of shipped work is work. A state on record always counts.
const LEFT = { shipped: 'shipped, only a check or its close is left', held: 'held by someone', role: 'a spike, a check, a decision or docs, which its own role takes', parts: 'a group, or work with open work under it, which is listed by itself', waits: 'waits for other work' };
function leftOut(b, { parent, hasParts, ready }) {
  const own = (list) => (b.labels || []).some((l) => list.includes(l)) && !((parent && parent.labels) || []).some((l) => list.includes(l));
  const states = Object.values(G.STATE);
  if (G.stateOf(b) || own(states)) return 'shipped';
  if (b.assignee) return 'held';
  if (['epic', 'decision'].includes(b.type) || (!(b.metadata || {}).story_file && hasParts)) return b.type === 'decision' ? 'role' : 'parts';
  if (!planned(b) && own(CW.NO_CHANGE.filter((l) => !states.includes(l)))) return 'role';
  return ready ? null : 'waits';
}

// Every open item is ranked or left out by a reason: { ranked, left: { reason: [bead] }, deferred: [bead], byId }.
// plan.js select and the daily plan (lib/daily-plan.js) read the same ranking. ready: bd's own (no open blocker).
function selectRanked(bd, stories, ctx) {
  const known = new Map([...bd.list({ all: true }), ...stories].map((b) => [b.id, b]));
  const readyIds = typeof bd.ready === 'function' ? new Set(bd.ready().map((b) => b.id)) : null;
  const all = [...known.values()];
  const parents = new Set(all.filter((b) => ['open', 'in_progress', 'blocked'].includes(b.status)).map((b) => b.parent));
  const candidates = [];
  const left = {};
  for (const b of all.filter((x) => ['open', 'blocked'].includes(x.status))) {
    const why = leftOut(b, { parent: known.get(b.parent), hasParts: parents.has(b.id), ready: b.status === 'open' && (!readyIds || readyIds.has(b.id)) });
    if (why) (left[why] = left[why] || []).push(b); else candidates.push(b);
  }
  return { ranked: rank(candidates, ctx), left, deferred: all.filter((b) => b.status === 'deferred'), byId: new Map(candidates.map((b) => [b.id, b])) };
}

module.exports = { currentWave, selectRanked, contextFor, waveOf, areas, waveLine, overlap, fixLink, roadmapAreas, areaReason, claimFindings, rank, planned, offered, LEFT, FIX_LABELS, finished, built };
