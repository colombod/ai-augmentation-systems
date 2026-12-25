// scripts/lib/before-check.js — "build now, release after the check". The owner may let an item start while
// an assumption it rests on has not answered; its merge then waits for the answer.
//
// Two halves, kept apart on purpose. The permission is the owner's record, cited in the item's
// metadata.before_check { record, waits: [A-n], check_on } by `ready.js --record --before-check`: it turns the
// register's refusals for those assumptions into warnings, only while the record still verifies, names the item
// and carries the label before-check. The hold is what the merge gate asks: it covers every assumption the item
// waits for and every external-host one linked to it, and it stays when the record is withdrawn or a link is
// moved. Only an accepted answer lifts it (or a later record of the owner that waits for something else).
const fs = require('fs');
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

// what one item itself waits for: { holds: [{ item, id, why, spike, external, statement }] } or { cannot }
function ownHolds(root, bead, { regs, team }) {
  const p = permitOf(bead);
  const slug = G.initiativeOf(bead);
  if (!slug) return p ? { cannot: `${bead.id} waits for a check, and no initiative names its register (metadata roadmap_ref)` } : { holds: [] };
  const reg = A.loadRegister(root, slug);
  if (reg.unreadable) return { cannot: `the register of ${slug} cannot be read (${reg.unreadable})` };
  if (reg.missing) return p ? { cannot: `${bead.id} waits for a check, and the register of ${slug} is not there` } : { holds: [] };
  const rows = regs.rowsFor(slug);
  const linked = A.linksFor(rows, storyIdOf(root, bead)).filter((l) => l.a.kind === 'external-host').map((l) => l.a.id);
  const holds = [];
  for (const id of new Set([...(p ? p.waits : []), ...linked])) {
    const a = rows.find((r) => r.id === id);
    const why = !a ? 'is not in the register' : a.status === 'refuted' ? 'was refuted' : a.status !== 'observed' ? 'has not been observed' : !a.acked ? 'has an answer its decision owner has not accepted' : null;
    if (why) holds.push({ item: bead.id, id, why, spike: (a && a.spike) || A.spikeIdFor(A.prefixOf(bead, team), slug, id), external: !a || a.kind === 'external-host', statement: a ? a.statement : '' });
  }
  return { holds };
}

// What holds the merge of work on these beads: each bead and everything above it. A linked repair of something
// already shipped is not held. -> { holds, cannot } (cannot: why it could not be told, which refuses too)
function mergeHold(root, ids, { bd, team, verifyRecord, regs } = {}) {
  const none = { holds: [], cannot: null };
  if (!ids || !ids.length) return none;
  const B = require('./bd.js');
  const store = bd || B.makeBd({ cwd: root, timeoutMs: 10000 });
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
    const W = require('./waves.js');
    for (const id of new Set(ids)) {
      const bead = read(id);
      if (!bead) continue;
      const fix = W.fixLink(bead, null, { root, beadOf: read, ownerRecord: (rec, item) => require('./gate-context.js').ownerRecord(root, rec, verifyRecord, { about: { items: [item.id] } }),
        byStoryId: (sid) => (store.list({ label: 'story', all: true }) || []).find((x) => String((x.metadata || {}).story || '') === sid) || null });
      if (fix.ok) continue;
      for (let x = bead, n = 0; x && n < DEPTH; n++, x = x.parent ? read(x.parent) : null) {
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

// Whether the pull request only takes a merged commit back: the same change as the reverse of the commit it
// names ("This reverts commit <sha>"), read from git. Anything that cannot be read is not a revert.
function isRevert(dir, base, head) {
  if (!dir) return false;
  const git = (args, input) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 10000, input, maxBuffer: 64 * 1024 * 1024 });
  const at = require('./feature-checks.js').start(dir, base, head);
  if (!at.from) return false;
  const named = [...new Set([...String(git(['log', '--format=%B', `${at.from}..${head}`]).stdout || '').matchAll(/This reverts commit ([0-9a-f]{40})/g)].map((m) => m[1]))];
  if (!named.length || git(['merge-base', '--is-ancestor', named[0], at.from]).status !== 0) return false;
  const patch = (args) => {
    const diff = git(args);
    return diff.status === 0 && diff.stdout ? String(git(['patch-id', '--stable'], diff.stdout).stdout || '').split(' ')[0] : '';
  };
  const mine = patch(['diff', '--no-color', '--binary', at.from, head]);
  return Boolean(mine) && mine === patch(['diff', '--no-color', '--binary', named[0], `${named[0]}^`]);
}

// mark the pull requests that would be offered for a merge with what holds them: prs [{ pr, state, beads }]
function markHeld(root, prs, deps) {
  return prs.map((p) => {
    if (!['passed', 'ready'].includes(p.state)) return p;
    const h = mergeHold(root, p.beads, deps);
    return h.cannot || h.holds.length ? { ...p, held: holdText(h) } : p;
  });
}

module.exports = { LABEL, permitOf, recordStands, eased, mergeHold, holdText, holdLine, isRevert, markHeld };
