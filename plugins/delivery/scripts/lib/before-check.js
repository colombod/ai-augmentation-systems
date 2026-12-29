// scripts/lib/before-check.js — "build now, release after the check". The owner may let an item start while
// an assumption it rests on has not answered; its merge then waits for the answer.
//
// Two halves, kept apart on purpose. The permission is the owner's record, cited in the item's
// metadata.before_check { record, waits: [A-n], check_on } by `ready.js --record --before-check`: it turns the
// register's refusals for those assumptions into warnings, only while the record still verifies, names the item
// and carries the label before-check. The hold is what the merge gate asks: it covers every assumption the item
// waits for and every external-host one linked to it, and it stays when the record is withdrawn or a link is
// moved. Only an accepted answer lifts it, another record of the owner that waits for something else, or, for a
// refuted assumption, its retirement by the Product Manager once ready is recorded again on the changed design.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const G = require('./gates.js');
const A = require('./assumptions.js');

const LABEL = 'before-check';
const DEPTH = 6;

const permitOf = (bead) => {
  const p = bead && bead.metadata && bead.metadata.before_check;
  return p && typeof p === 'object' ? { record: String(p.record || ''), waits: Array.isArray(p.waits) ? p.waits.map(String) : [], checkOn: String(p.check_on || '') } : null;
};

// { ok } or { ok: false, why }: whether the owner's record still lets this item start early
function recordStands(root, bead, record, { verifyRecord, citing = bead } = {}) {
  const C = require('./gate-context.js');
  const r = C.ownerRecord(root, record, verifyRecord, { about: { items: [bead.id] }, citing, from: C.citedFrom(bead).record_from[record] });
  if (!r.ok) return r;
  const scope = (r.head && r.head.scope) || {};
  if (!(scope.beads || []).includes(bead.id)) return { ok: false, why: `${record} does not name ${bead.id}` };
  if (!(scope.labels || []).includes(LABEL)) return { ok: false, why: `${record} is not labelled ${LABEL}: only the owner's answer to "build now, release after the check" lets a start come before the check` };
  return r;
}

// the register's findings for an item the owner let start early: what the record covers only warns
function eased(root, bead, findings, { verifyRecord } = {}) {
  const p = permitOf(bead);
  if (!p) return findings;
  let stands;
  const covered = (f) => ['assumption-unobserved', 'spike-unacked'].includes(f.code) && p.waits.includes(f.assumption);
  return findings.map((f) => {
    if (f.level !== 'block' || !covered(f)) return f;
    stands = stands || recordStands(root, bead, p.record, { verifyRecord });
    if (!stands.ok) return { ...f, detail: `${f.detail} (${stands.why})` };
    return { level: 'warn', code: LABEL, rule: f.rule, assumption: f.assumption, detail: `${f.assumption} has no accepted answer; ${p.record} lets ${bead.id} start, and its merge waits for the answer` };
  });
}

const storyIdOf = (root, bead) => {
  const m = bead.metadata || {};
  if (m.story) return String(m.story);
  try { return String(G.parseStory(fs.readFileSync(path.join(root, '.delivery', 'stories', path.basename(String(m.story_file))), 'utf8')).meta.id || ''); } catch (err) { return ''; }
};

const hasRegister = (root) => {
  try { return fs.readdirSync(path.join(root, '.delivery', 'initiatives')).some((slug) => fs.existsSync(A.fileOf(root, slug))); } catch (err) { return false; }
};

// Why the register cannot be trusted to say what there is to wait for, or null: a damaged row read as no row would
// let a held change through
function damage(reg) {
  if (!reg.lines.join('').trim()) return 'it is empty';
  if (reg.problems.length) return reg.problems[0];
  const read = new Set(reg.rows.map((r) => r.id));
  const lost = reg.lines.map((l) => /^\s*\|?\s*(A-\d+)\s*\|/.exec(l)).filter(Boolean).find((m) => !read.has(m[1]));
  return lost ? `the row of ${lost[1]} is outside its table` : null;
}

// a refuted assumption the Product Manager retired (with the retire row behind it) no longer holds an item whose
// ready was recorded again since, as it no longer stops its start
const retiredFor = (bead, a) => a.status === 'refuted' && !a.unverified && (a.retired || []).length > 0 && !((bead.metadata || {}).ready_assumptions || []).includes(a.id);

// what one item itself waits for: { holds: [{ item, id, why, spike, external, statement }] } or { cannot }
function ownHolds(root, bead, { regs, team }) {
  const p = permitOf(bead);
  const slug = G.initiativeOf(bead);
  if (!slug) return p ? { cannot: `${bead.id} waits for a check, and no initiative names its register (metadata roadmap_ref)` } : { holds: [] };
  const reg = A.loadRegister(root, slug);
  if (reg.unreadable) return { cannot: `the register of ${slug} cannot be read (${reg.unreadable})` };
  if (reg.missing) return p ? { cannot: `${bead.id} waits for a check, and the register of ${slug} is not there` } : { holds: [] };
  const damaged = damage(reg);
  if (damaged) return { cannot: `the register of ${slug} is damaged: ${damaged}` };
  const rows = regs.rowsFor(slug);
  const linked = A.linksFor(rows, storyIdOf(root, bead)).filter((l) => l.a.kind === 'external-host').map((l) => l.a.id);
  const holds = [];
  for (const id of new Set([...(p ? p.waits : []), ...linked])) {
    const a = rows.find((r) => r.id === id);
    if (a && retiredFor(bead, a)) continue;
    const why = !a ? 'is not in the register' : a.status === 'refuted' ? 'was refuted' : a.status !== 'observed' ? 'has not been observed' : !a.acked ? 'has an answer its decision owner has not accepted' : null;
    if (why) holds.push({ item: bead.id, id, why, spike: (a && a.spike) || A.spikeIdFor(A.prefixOf(bead, team), slug, id), external: !a || a.kind === 'external-host', statement: a ? a.statement : '' });
  }
  return { holds };
}

// A repair of work that has shipped: a bug whose fixes link names a shipped story, or a failed check on one. An
// owner's report or a security finding shows no shipped work, and an item the owner let start early is never one.
function repairsShipped(root, bead, { read, store }) {
  if (permitOf(bead)) return false;
  const only = { ...bead, labels: (bead.labels || []).filter((l) => l === 'bug') };
  // no owner record is offered to the check, so a link to one (a report) shows no shipped work
  const fix = require('./waves.js').fixLink(only, null, { root, beadOf: read, byStoryId: (sid) => (store.list({ label: 'story', all: true }) || []).find((x) => String((x.metadata || {}).story || '') === sid) || null });
  if (!fix.ok) return false;
  const proof = /^ev-(.+)-\d+$/.exec(fix.link);
  return !proof || ['merged', 'deployed', 'verified'].includes(G.stateOf(read(proof[1]) || {}));
}

// What holds the merge of work on these beads: each bead and everything above it. A repair of shipped work is not
// held by what is above it, only by what it waits for itself. -> { holds, cannot } (cannot: why it could not be told, which refuses too)
// The tracker is read once (lib/bd.js oneReading): a bd call for each bead and each parent outlasted the merge hook's limit.
function mergeHold(root, ids, { bd, team, verifyRecord, regs } = {}) {
  const none = { holds: [], cannot: null };
  if (!ids || !ids.length) return none;
  const B = require('./bd.js');
  const store = B.oneReading(bd || B.makeBd({ cwd: root, timeoutMs: 10000 }));
  const R = regs || A.registers(root, { bd: store, verifyRecord });
  const read = (id) => {
    const found = B.lookupBead(store, id);
    if (found.bead) return found.bead;
    // a bead that does not exist holds nothing; one that could not be read might, where a project has assumptions
    if (found.error && hasRegister(root)) throw new Error(`${id} could not be read`);
    return null;
  };
  const holds = [];
  try {
    for (const id of new Set(ids)) {
      const bead = read(id);
      if (!bead) continue;
      const depth = repairsShipped(root, bead, { read, store }) ? 1 : DEPTH;
      for (let x = bead, n = 0; x && n < depth; n++, x = x.parent ? read(x.parent) : null) {
        const own = ownHolds(root, x, { regs: R, team });
        if (own.cannot) return { holds: [], cannot: own.cannot };
        holds.push(...own.holds.filter((h) => !holds.some((o) => o.item === h.item && o.id === h.id)));
      }
    }
  } catch (err) { return { holds: [], cannot: String(err.message).split('\n')[0] }; }
  return { holds, cannot: null };
}

const runner = (h) => (h.external ? 'the Reality Checker (assumptions.js probe, in the real host)' : 'a builder or the Spike Researcher (assumptions.js probe)');
const holdLine = (h) => `${h.item} waits for ${h.id}, which ${h.why}${h.statement ? ` ("${h.statement}")` : ''}: spike ${h.spike}, run by ${runner(h)}`;
const holdText = ({ holds, cannot }) => (cannot || holds.map(holdLine).join('; '));

// the commits the recorded merges of pull requests put on the base
function mergedCommits(root) {
  const R = require('./reviews.js');
  return R.listPrs(root).flatMap((pr) => R.read(root, pr).rows || []).filter((r) => r.type === 'merged' && r.merge_commit).map((r) => r.merge_commit);
}

// Whether the pull request only takes a merged pull request back: its tree is exactly the base with the commit it
// names ("This reverts commit <sha>") undone, to the byte, and that commit is one of `merged` (mergedCommits). A
// merged commit that itself took one of those back, or restored an earlier state, brings work in when undone and is
// not one, whatever its message says. Anything that cannot be read is not a revert.
// A back-out is told two ways: undoing the earlier commit gives exactly its tree, or all that the earlier commit
// changed is gone after it though it changed more. The second is not told where it also edited one of the three
// lines beside a changed one, or wrote a new value (a version number) where the earlier commit had written one.
function isRevert(dir, base, head, merged = []) {
  if (!dir) return false;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revert-index-'));
  const git = (args, input) => spawnSync('git', ['-C', dir, '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'apply.ignoreWhitespace=no', ...args],
    { encoding: 'buffer', timeout: 10000, input, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') } });
  const out = (args) => { const r = git(args); return r.status === 0 ? String(r.stdout).trim() : ''; };
  const before = (a, b) => git(['merge-base', '--is-ancestor', a, b]).status === 0;
  const paths = (c) => out(['diff', '--name-only', '--no-renames', `${c}^`, c]);
  // what commit c changed, or null
  const patch = (c) => {
    const d = git(['diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', `${c}^`, c]);
    return d.status === 0 ? d.stdout : null;
  };
  // the tree of `onto` with commit c undone, or '' where it does not undo cleanly
  const undone = (c, onto) => {
    const diff = patch(c);
    if (!diff || git(['read-tree', onto]).status !== 0 || git(['apply', '--cached', '-R', '--whitespace=nowarn'], diff).status !== 0) return '';
    return out(['write-tree']);
  };
  try {
    const at = require('./feature-checks.js').start(dir, base, head);
    if (!at.from) return false;
    const [named] = [...out(['log', '--format=%B', `${at.from}..${head}`]).matchAll(/This reverts commit ([0-9a-f]{40})/g)].map((m) => m[1]);
    const shas = merged.map((s) => out(['rev-parse', '--verify', '-q', `${s}^{commit}`])).filter(Boolean);
    if (!named || !shas.includes(named) || !before(named, at.from)) return false;
    if (/revert|reapply/i.test(out(['log', '-1', '--format=%B', named]))) return false;
    const tree = out(['rev-parse', `${named}^{tree}`]);
    if (out(['log', '-n', '1000', '--format=%T', `${named}^`]).split('\n').includes(tree)) return false;
    // each way finds what the other cannot: a twin of the removed lines elsewhere in the file lets the patch still be
    // undone after an exact back-out, and other changes keep a back-out's tree from being the exact one
    const touched = paths(named);
    const all = new Set(touched.split('\n'));
    const applies = (diff, onto, ...how) => git(['read-tree', onto]).status === 0 && git(['apply', '--cached', '--check', '--whitespace=nowarn', ...how], diff).status === 0;
    const takenBack = (s) => {
      const mine = paths(s);
      if (s === named || !mine || !before(s, `${named}^`)) return false;
      if (mine === touched && undone(s, `${named}^`) === tree) return true;
      if (!mine.split('\n').every((p) => all.has(p))) return false;
      const diff = patch(s);
      return Boolean(diff) && applies(diff, `${named}^`, '-R') && !applies(diff, named, '-R') && applies(diff, named);
    };
    if (shas.some(takenBack)) return false;
    const result = undone(named, at.from);
    return Boolean(result) && result === out(['rev-parse', `${head}^{tree}`]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// mark the pull requests that would be offered for a merge with what holds them: prs [{ pr, state, beads }]
function markHeld(root, prs, deps) {
  return prs.map((p) => {
    if (!['passed', 'ready'].includes(p.state)) return p;
    const h = mergeHold(root, p.beads, deps);
    return h.cannot || h.holds.length ? { ...p, held: holdText(h) } : p;
  });
}

module.exports = { LABEL, permitOf, recordStands, eased, mergeHold, holdText, holdLine, mergedCommits, isRevert, markHeld };
