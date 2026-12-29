// scripts/lib/trace.js — from each requirement of a product's plans to its proof, by script. Read only: the plans and
// stories in the project folder, the tracker's items with their marks, and the evidence rows. No clock, no network, no
// model: the same files and records give the same answer.
//
// The chain: requirement (a plan's prd.md, lib/trace-plan.js) -> story (its `requirements:` field) -> item
// (metadata.story_file) -> merge -> deploy -> pass rows that count (evidence.js, as owner-map.js proofOf counts them).
// Two more ways in: a story may name an item of the tracker, which holds what was asked, in place of a requirement (an
// ask); and finished work may be tied to a requirement afterwards, by a row in the item's evidence (evidence.js tie).
//
// "Proven" means: every piece of work that names the requirement is checked now, by a pass on each criterion that carries
// it and no waiver among them; each point the plan writes it in is named and proven; and nothing else names it that is
// unfinished, cut or not read. In every doubt it is not proven, and the doubt is said on its lines.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const G = require('./gates.js');
const P = require('./trace-plan.js');
const R = require('./reviews.js');
const { listValue } = require('./plan-docs.js');
const { parseFrontmatter } = require('./compose-brief.js');
const { proofOf } = require('./owner-map.js');
const { expandInstances } = require('./manifest.js');

const { idsIn, leading, whole, canon, speller, plainOf, prefixOf, byText, byId, uniq, bare, ONE, SPAN, OTHER } = P;
const INITIATIVES = '.delivery/initiatives';
const STORIES = '.delivery/stories';
// what is said where no story that stands, no item and no tie names it: of the records alone, never of what is built
const UNNAMED = 'no story names it';
const ANSWERS = ['proven', 'in part', 'live', 'merged', 'started', 'no record', UNNAMED, 'dropped', 'not read'];
// how far one piece of work is
const FAR = { 'no record': 0, started: 0, merged: 1, live: 2, proven: 3 };

const LIMITS = [
  'that a check tests the right thing: a pass row says the story\'s criteria held, not that they are what the requirement asks',
  'whether a story that names a requirement, or a point of one, builds all that its words ask',
  'requirements written only as prose with no id, and points of a requirement that carry no number or letter, or whose numbers stand unmarked inside a sentence',
  'every wording of a denial: that something is not built here is read from a list of phrases, and an unusual wording can pass',
  `work done before the tracker kept merges, deploys and checks: at most "no record", and "${UNNAMED}" where none tells of it: neither says that the thing is not built`,
  'whether a tie made after the fact is right: it says who made it and why, with the words of the criteria it names, and that those passed: read them against the requirement',
  'whether the stories that name an ask build all that its item asks, and a tie or a pass row whose evidence file is on another machine',
  'the list of capabilities: the chain goes from a requirement to its stories, items, merges and pass rows, and does not pass through the files and tests a capability is tied to',
];

// how the reason of a superseded story begins where the work was already there
const SHIPPED = /^\W*(?:already\s+(?:shipped|delivered|released|built)|shipped|delivered|released)\b/i;
// words that say an item is about the requirements after them
const ASKS = new RegExp(`\\b(?:criteri(?:on|a)|requirements?)\\b:?\\s+${SPAN}(?:\\s*(?:,|/|&|and)\\s*${SPAN})*`, 'gi');
// what may not follow the ids a criterion begins with: their owner's mark, or words that say it is not about building them
const NOT_ABOUT = /^(?!['’]|\s*(?:(?:is|are|was|were|stays?|remains?|does|do|will)\s+)?(?:not\b|unchanged|untouched|out of scope))/i;
// Words that say of an id that it is not built here. A denial stands after the id in its sentence, before it in its clause,
// or begins what is said after a colon or a dash.
// BEFORE: such words in the clause before it. AFTER: those that deny it wherever they stand after it; "never", "no" and
// "without" there may say what it does ("F1 never loses a note"), so they count only where the sentence starts (DENIED).
const LEFT = 'unchanged|untouched|unaffected|excluded|omitted|skipped|deferred|postponed|dropped|later|elsewhere|(?:stays?|left|leaves?|keeps?|remains?|is|are) (?:out|as (?:it|they))|out of (?:scope|this)|no (?:part|point|piece) of|(?:an)?other (?:story|item|sprint|release)|next (?:story|item|sprint|release)';
const AFTER = new RegExp(`\\b(?:not|cannot|${LEFT})\\b|n['’]t\\b`, 'i');
const BEFORE = new RegExp(`\\b(?:not|cannot|never|nothing|neither|nor|none|without|except|instead of|${LEFT})\\b|n['’]t\\b`, 'i');
const DENIED = new RegExp(`^(?:(?:is|are|was|were|will|has|have|been|stays?|remains?|be|still|for|now)\\s+)*(?:not\\b(?!-)|never\\s+(?:built|done|covered|touched|part|in|for)\\b|nothing\\b|none\\b|no\\s*(?:$|[.;,)]|(?:part|point|piece|work|proof)\\b)|${LEFT})`, 'i');
// and after a colon or a dash, wherever they stand: "F1: the page, not built here"; also in a sentence that names no id,
// for the ids the criterion ends with: "The page is not built here. `F1`"
const PLAINLY = /(?:\b(?:not|never)|n['’]t|\bnothing (?:of (?:it|this) )?is)\s+(?:(?:yet|be|been|being)\s+)*(?:built|covered|included|implemented|delivered|finished|touched|in scope|part of|in this (?:story|item|sprint|release)|(?:\w+\s+)?here)\b|\bout of scope\b|\b(?:deferred|postponed)\b|\b(?:in|to|for) (?:an?other|a later|the next) (?:story|item|sprint|release)\b/i;
// the code marks a criterion ends with, after its last sentence
const ENDS = /[.!?)"”]\s*((?:`[^`]+`[,\s]*)+)\.?\s*$/;
const NAMED = `(?:[a-z0-9][a-z0-9-]*/)?${SPAN}`;
const RUN = new RegExp(`${NAMED}(?:\\s*(?:,|/|&|and|or|nor)\\s*${NAMED})*`, 'g');
// the parts of a criterion that name an id and deny it, each as the ids it names; text: with its ids as the plan writes them
function denials(text) {
  const out = [];
  // ids in code marks after the last sentence say which one the criterion is for: each mark is read by itself
  const end = ENDS.exec(text);
  const sentences = plainOf(end ? String(text).slice(0, end.index + 1) : text).split(/(?<=[.;!?])\s+|\n/);
  const marks = end ? [...end[1].matchAll(/`([^`]+)`/g)].map((m) => plainOf(m[1])) : [];
  const alone = sentences.filter((x) => new RegExp(`^\\W*${RUN.source}\\W*$`).test(x)); // a sentence of ids alone
  if (sentences.some((x) => PLAINLY.test(x) && !idsIn(x).length)) for (const x of [...marks, ...alone]) out.push(...(x.match(RUN) || []));
  for (const part of [...sentences, ...marks]) {
    const runs = [...part.matchAll(RUN)];
    runs.forEach((m, i) => {
      const next = runs[i + 1];
      let after = part.slice(m.index + m[0].length, next ? next.index : undefined);
      if (next) after = after.replace(/(?:,|\b(?:and|but)\b)[^,]*$/, ''); // the clause of the next one
      const before = part.slice(runs[i - 1] ? runs[i - 1].index + runs[i - 1][0].length : 0, m.index);
      const [, mark] = /^\s*[)\]]?\s*(?:\([^)]*\)\s*)?(:|\p{Pd}(?=\s)|\()?/u.exec(after);
      const said = after.replace(/^[^\p{L}]+/u, '');
      const denied = mark ? DENIED.test(said) || DENIED.test(after.replace(/^\s*\([^)]*\)[^\p{L}]*/u, '')) || PLAINLY.test(said) : DENIED.test(said) || AFTER.test(after.split(/[:(]|\s\p{Pd}\s/u)[0]);
      const clause = before.split(/[,(—–]|\s-\s/).pop();
      const cited = /(?:\(|\b(?:per|as|see))\s*$/i.test(before);
      if (denied || (!cited && (BEFORE.test(clause) || /\bno\s+$/i.test(clause))) || (cited && PLAINLY.test(before))) out.push(m[0]);
    });
  }
  return out;
}
// "FR-1 to FR-4, FR-9", of ids in their order
function spanOf(ids) {
  const out = [];
  for (const id of ids) {
    const m = /^(.*?)(\d+)$/.exec(id);
    const last = out[out.length - 1];
    if (m && last && last.head === m[1] && last.to + 1 === +m[2]) { last.to += 1; last.end = id; } else out.push({ head: m ? m[1] : null, to: m ? +m[2] : 0, from: id, end: id });
  }
  return out.map((x) => (x.from === x.end ? x.from : `${x.from} to ${x.end}`)).join(', ');
}
// one line of plain text, whatever was typed: no line break or control character, so it cannot look like another line
const oneLine = (v) => String(v === undefined || v === null ? '' : v).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const low = (v) => String(v === undefined || v === null ? '' : v).trim().toLowerCase();

function namesIn(dir) { try { return fs.readdirSync(dir).sort(byText); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return []; throw err; } }
const readIf = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };
// whether a path is a folder; null where it is a link that leads nowhere
const isFolder = (file) => { try { return fs.statSync(file).isDirectory(); } catch (err) { if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(err.code)) return null; throw err; } };
// every .md file under a folder, by its path from there; broken: told of each link that leads nowhere
function filesUnder(root, dir, broken) {
  return namesIn(path.join(root, dir)).flatMap((n) => { const rel = `${dir}/${n}`; const folder = isFolder(path.join(root, rel)); if (folder === null) broken(rel); return folder ? filesUnder(root, rel, broken) : folder === false && n.endsWith('.md') ? [rel] : []; });
}
// a time counts as recorded only with its zone: without one it is another moment on another machine
const timeOf = (v) => (/T\d\d:\d\d.*(?:Z|[+-]\d\d:?\d\d)$/i.test(String(v || '').trim()) ? Date.parse(String(v).trim()) : NaN);

// ---------- what a story names ----------

const QUALIFIED = `[\`*]*(?:([a-z0-9][a-z0-9-]*)/)?(${SPAN})`;
// the ids a criterion carries: those it begins with, and those that code marks at its end begin with -> [{ init, id }], init null for
// the story's own initiative
function tagsOf(text) {
  const out = [];
  let rest = String(text).replace(/^\s*(?:\[[ xX]\]\s*)?/, '');
  for (let first = true; ; first = false) {
    const m = new RegExp(`^${first ? '' : '\\s*(?:,|/|&|and)\\s*'}${QUALIFIED}`).exec(rest);
    if (!m) break;
    out.push(...idsIn(m[2]).map((id) => ({ init: m[1] || null, id })));
    rest = rest.slice(m[0].length);
  }
  const tags = NOT_ABOUT.test(rest) ? out : [];
  // each code mark at its end that begins with ids: `FR-1`, `FR-1, FR-2`, `FR-1 failure path`
  const end = ENDS.exec(text);
  for (const [, mark] of end ? end[1].matchAll(/`([^`]+)`/g) : []) for (const part of mark.split(/\s*,\s*/)) {
    const m = new RegExp(`^${QUALIFIED}`).exec(part);
    if (m) tags.push(...idsIn(m[2]).map((id) => ({ init: m[1] || null, id })));
  }
  return tags;
}

// { field: [{ init, id }] of what the story says it builds, odd: [what stands there and is not read], loose: the ids
//   those look like, criteria: [{ n, text, tags }], told: the field says all the story names, hashed: it says so in the one
//   form the gates' hash of the story covers (gates.js storyHash), asked: its criteria's words, text: its words without
//   code, comments, quotations and what it leaves out, left: the lines of what it leaves out, covers: [{ init, point, criteria, said }], hash: storyHash's }
function namedBy(text) {
  const raw = String(text).replace(/^<!--[\s\S]*?-->\s*/, '');
  const { meta, body } = parseFrontmatter(raw);
  const front = raw.slice(0, raw.length - body.length).split(/\r?\n/);
  const at = front.findIndex((l) => /^\s*requirements\s*:/i.test(l));
  let values = [];
  if (at >= 0) {
    let value = front[at].replace(/^\s*requirements\s*:/i, '');
    // a list left open on its line goes on below it
    for (let i = at + 1; /^\s*\[[^\]]*$/.test(value) && i < front.length && !/^(?:---|[A-Za-z0-9_-]+:)/.test(front[i]); i++) value += ` ${front[i].trim()}`;
    values = listValue(value);
    if (!values.length && !/\S/.test(value.replace(/\s#.*$/, ''))) for (let i = at + 1; i < front.length && /^\s*-\s+\S/.test(front[i]); i++) values.push(...listValue(front[i].replace(/^\s*-\s+/, '')));
  }
  const lines = P.linesOf(body).filter((l) => !l.code && !l.not && !/^\s*>/.test(l.line));
  // the same field written in the body, where the frontmatter has none
  const inBody = at >= 0 ? [] : lines.map((l) => /^[\s*_-]*Requirements?(?:\s+covered)?[*_]*:[*_]*[ \t]+(\S.*)$/i.exec(l.line)).filter(Boolean);
  for (const m of inBody) values.push(...m[1].split(',').map((x) => x.trim().replace(/\.$/, '')));
  const field = []; const odd = [];
  for (const v of values) {
    const [, init, id] = /^(?:([a-z0-9][a-z0-9-]*)\/)?(.*)$/i.exec(v);
    const ids = whole(id) && !OTHER.test(bare(id)) ? idsIn(id) : null;
    if (ids && !ids.odd) field.push(...ids.map((x) => ({ init: init ? init.toLowerCase() : null, id: x }))); else odd.push(v);
  }
  const parsed = G.parseStory(raw);
  const criteria = parsed.criteria.map((c) => ({ n: c.n, text: c.text, tags: tagsOf(c.text) }));
  const hashed = JSON.stringify(values) === JSON.stringify(listValue(meta.requirements));
  const covers = coversOf(meta, front);
  return { meta, field, odd, loose: odd.flatMap((v) => [...idsIn(v), ...P.likeIds(v)]), criteria, left: P.linesOf(body).filter((l) => l.not && !l.code).map((l) => l.line).join('\n'), told: !odd.length && (at >= 0 || inBody.length > 0), hashed, covers, hash: G.storyHash(parsed), asked: criteria.map((c) => c.text).join('\n'), text: [meta.title || '', ...lines.map((l) => l.line)].join('\n') };
}

// `covers: [F13.1=1, F13.2=2+3]`: the criteria that stand for each point, named after the work was agreed. Only this file
// reads it. -> [{ init, point, criteria: [n], said }], point null where it is not read
function coversOf(meta, front) {
  const values = listValue(meta.covers);
  if (!values.length && front.some((l, i) => /^\s*covers\s*:/i.test(l) && (!/^covers:/.test(l) || /^\s*-\s/.test(front[i + 1] || '')))) return [{ init: null, point: null, criteria: [], said: 'the field, which is not one line "covers: [...]"' }];
  return values.map((said) => {
    const m = new RegExp(`^(?:([a-z0-9][a-z0-9-]*)/)?(${ONE})\\s*=\\s*(\\d{1,3}(?:\\s*\\+\\s*\\d{1,3})*)$`).exec(said);
    return m ? { init: m[1] || null, point: m[2], criteria: uniq(m[3].split('+').map(Number)), said } : { init: null, point: null, criteria: [], said };
  });
}

// Every story, with the folder it came from. The gates read a story from .delivery/stories alone (gate-context.js
// readStory), so one from anywhere else is `aside`: what it names is told, and proves nothing.
function storiesOf(root, initiatives, read, broken) {
  const out = [];
  for (const file of [...filesUnder(root, STORIES, broken), ...initiatives.flatMap((i) => filesUnder(root, `${INITIATIVES}/${i}/stories`, broken))]) {
    const name = path.basename(file);
    if (/^(?:readme|index)\.md$/i.test(name)) continue;
    const s = namedBy(read(file));
    const own = file.startsWith(`${INITIATIVES}/`) ? file.split('/')[2] : null;
    const epic = low(listValue(s.meta.epic)[0]);
    const id = s.meta.id ? String(listValue(s.meta.id)[0] || '') : '';
    const initiative = own || initiatives.find((i) => low(i) === epic) || initiatives.filter((i) => low(id).startsWith(`${low(i)}-`)).sort((a, b) => b.length - a.length)[0] || null;
    out.push({ ...s, id: id || name, noId: !id, file, name, aside: path.dirname(file) !== STORIES, initiative, status: low(listValue(s.meta.status)[0]), bead: listValue(s.meta.bead)[0] || null, by: listValue(s.meta.superseded_by) });
  }
  return out;
}
const CUT = ['cut', 'dropped', 'withdrawn', 'rejected', 'cancelled'];

// ---------- one piece of work ----------

// How far an item is, and the link that is missing next. state 'cut' counts for nothing.
function pieceOf(root, bead, ctx) {
  const m = bead.metadata || {};
  const state = G.viewState(bead);
  const p = { item: bead.id, status: bead.status, merge: null, deploy: null, proof: null, missing: null };
  if (state === 'cut') return { ...p, far: 'cut' };
  if (m.merged_sha || m.merged_pr || m.merged_at) p.merge = { commit: m.merged_sha || null, pr: m.merged_pr ? String(m.merged_pr) : null };
  if (m.deployed_sha) p.deploy = { commit: m.deployed_sha };
  const pr = m.merged_pr || (low(bead.status) === 'closed' && m.pr);
  const off = G.unrecorded(bead) ? ` (${G.unrecorded(bead)})` : '';
  if (!state && pr) return { ...p, far: 'no record', missing: `item ${bead.id} names pull request ${pr} and has no merge recorded${off}` };
  if (!state) return { ...p, far: 'started', missing: `item ${bead.id} has no merge recorded${off}` };
  if (state === 'merged') return { ...p, far: 'merged', missing: `item ${bead.id} is merged and has no deploy ${p.deploy ? 'of that merge ' : ''}recorded` };
  const c = proofOf(root, bead, ctx);
  p.proof = { rows: c.rows, waivers: c.waivers || [], passed: c.passed || 0, waived: c.waived || 0, total: c.total };
  if (state === 'deployed') return { ...p, far: 'live', missing: `item ${bead.id} is live and not marked checked${c.why ? ` (${c.why})` : ''}` };
  if (c.unknown || !c.passed || c.passed + c.waived !== c.total) return { ...p, far: 'live', missing: `item ${bead.id} is marked checked, and no pass rows here count for it: ${c.why || (c.waived ? 'every criterion was waived' : 'it states no criteria')}` };
  // checked once, and not as it stands now
  const [merged, deployed] = [timeOf(m.merged_at), timeOf(m.deployed_at)];
  p.since = low(bead.status) !== 'closed' ? `item ${bead.id} is checked and is not closed: it is not finished, or was opened again after its check`
    : !(merged <= deployed) ? (merged > deployed ? `a later change of item ${bead.id} is merged and not deployed` : `item ${bead.id} is checked, and when it was merged and deployed is not recorded with a time and its zone, so whether its last change is live is not known`) : null;
  return { ...p, far: 'proven' };
}

// The same piece for one requirement: proven only by its own criteria. carried: [{ point, id, criteria }], the names it is
// under and the criteria that carry each; why: what keeps the whole piece from proving anything.
function forRequirement(base, carried, who, why = []) {
  const criteria = uniq(carried.flatMap((c) => c.criteria)).sort((a, b) => a - b);
  const p = { ...base, points: carried.filter((c) => c.point).map((c) => c.point), ...(carried.some((c) => c.covers) ? { covers: carried.filter((c) => c.covers).map((c) => c.point) } : {}), at: {} };
  delete p.since;
  if (base.proof) {
    const rows = base.proof.rows.filter((r) => criteria.includes(r.criterion));
    p.proof = { rows: rows.map((r) => r.id), passed: rows.length, waived: base.proof.waivers.filter((n) => criteria.includes(n)).length, total: criteria.length };
  }
  if (base.far !== 'proven') { for (const c of carried) p.at[c.point] = base.far; return p; }
  // each criterion of a proven item has a pass row or a waiver, so those that carry the name and are not waived have one
  const all = [...why, base.since].filter(Boolean);
  const each = carried.map((c) => {
    const waived = c.criteria.filter((n) => base.proof.waivers.includes(n));
    const no = c.denied ? `criterion ${c.denied} of ${who} says that ${c.id} is not built there` : !c.criteria.length ? `no criterion of ${who} carries ${c.id}, while others carry an id` : waived.length ? `criterion ${waived.join(', ')} of ${who} was waived, which is no pass` : null;
    p.at[c.point] = no || all.length ? 'live' : 'proven';
    return no;
  });
  const missing = uniq([...all, ...each.filter(Boolean)]);
  return missing.length ? { ...p, far: 'live', missing: missing.join('; ') } : p;
}

// ---------- the short id of an item ----------

// What the tracker puts after the project's prefix: three to eight letters and digits, and a number for each level under
// it (459t, 0y8, hjx.1.6). Letters alone or digits alone may be any word or number, so those need the number under them.
function shortId(id) {
  const [, head, under] = /^([a-z0-9]{3,8})((?:\.\d+)*)$/.exec(id) || [];
  return Boolean(head) && (Boolean(under) || (/[a-z]/.test(head) && /\d/.test(head)));
}
// the project's prefix: the words that every id begins with, or, where some came from elsewhere, that most do; '' for none
function prefixIn(ids) {
  const counts = new Map();
  for (const id of ids) { const parts = id.split('-'); for (let n = 1; n < parts.length; n++) { const p = parts.slice(0, n).join('-'); counts.set(p, (counts.get(p) || 0) + 1); } }
  const of = (enough) => [...counts].filter(([, n]) => enough(n)).map(([p]) => p).sort((a, b) => b.length - a.length)[0];
  return of((n) => n === ids.length) || of((n) => n > ids.length / 2) || '';
}

// ---------- finished work tied to a requirement afterwards ----------

// A tie is a row of the item's evidence file, written by `evidence.js tie`: { type: 'tie', requirement: 'initiative/id',
// criteria: [{ n, hash }], words, reason, by, actor, at }; an `untie` row takes it back. The last row of a requirement
// stands. The file is chained and its head is on the item, so a row written by hand, edited or copied is not one.
const TIERS = ['product-manager', 'delivery-lead'];
function tiesOf(root, bead) {
  const file = G.readEvidenceChecked(root, bead.id);
  const last = new Map();
  for (const r of file.rows) if (r.type === 'tie' || r.type === 'untie') last.set(String(r.requirement), r);
  const ties = [...last.values()].filter((r) => r.type === 'tie').map((r) => ({ ...r, ...Object.fromEntries(['requirement', 'reason', 'by', 'actor', 'at'].map((k) => [k, oneLine(r[k])])) }));
  const problem = ties.length ? G.headProblem(file, bead) : null;
  return { ties: problem ? [] : ties, problem };
}
// All the plan writes under a requirement (trace-plan.js blockOf), and which point of it: a tie holds while the plan says
// what it said then. A line added, taken away or changed anywhere under it is another requirement.
const wordsHash = (plan, q, point) => crypto.createHash('sha1').update(JSON.stringify([plan.blocks.get(q.id) || bare(q.text), point ? [point, bare((q.points.find((x) => x.id === point) || {}).text)] : null])).digest('hex').slice(0, 12);

// Who built an item, as recorded when its work was reviewed: the owner of each pull request that a review request names it
// for, and the authors that request took down (reviews.js, chained rows). The authors stamped on the item and who it is
// assigned to now only add a name. unknown: the merged pull requests of the item with no such request, where nobody can say
// that whoever ties it did not build it: the last (merged_pr), those before it (merged_before, which evidence.js keeps),
// those whose recorded merge names it, and those its notes or its close say were merged, unless a request names them for
// other items.
const SAID_MERGED = [/\b(?:PRs?|pull requests?) #?(\d+)\b[^.;\n]{0,40}\bmerged\b/gi, /\bmerged\b[^.;\n]{0,40}?\b(?:PRs?|pull requests?) #?(\d+)\b/gi];
const numberOf = (pr) => (/(\d+)\/?$/.exec(String(pr || '')) || [])[1] || null;
function buildersOf(root, instances) {
  let prs = null; // pull request -> { by: Map item -> [who built it], merged: Set of the items its merge names }
  const load = () => {
    prs = new Map();
    for (const pr of R.listPrs(root)) {
      const x = { by: new Map(), merged: new Set() };
      prs.set(pr, x);
      for (const row of R.read(root, pr).rows) {
        const items = (Array.isArray(row.beads) ? row.beads : []).map(low);
        if (row.type === 'merged') items.forEach((id) => x.merged.add(id));
        const who = row.type === 'request' ? [row.owner, ...(row.origin === 'outside' && !row.owner ? [] : Array.isArray(row.authors) ? row.authors : [])].filter(Boolean) : [];
        if (who.length) for (const id of items) x.by.set(id, [...(x.by.get(id) || []), ...who]);
      }
    }
  };
  return (bead) => {
    if (!prs) load();
    const m = bead.metadata || {};
    const id = low(bead.id);
    const on = [...prs].filter(([, x]) => x.by.has(id));
    const stamped = G.authorsOf(bead, instances);
    const actors = uniq([...stamped.actors, ...on.flatMap(([, x]) => x.by.get(id))]);
    const own = [m.merged_pr, ...(Array.isArray(m.merged_before) ? m.merged_before : [])].map(numberOf).concat([...prs].filter(([, x]) => x.merged.has(id)).map(([pr]) => pr));
    const text = [bead.notes, bead.close_reason].filter(Boolean).join('\n');
    const said = SAID_MERGED.flatMap((re) => [...text.matchAll(re)].map((x) => x[1])).filter((pr) => !(prs.has(pr) && prs.get(pr).by.size));
    const unknown = uniq([...own.filter((pr) => !pr || !prs.has(pr) || !prs.get(pr).by.has(id)), ...said]);
    return { actors, roles: uniq([...stamped.roles, ...actors.map((a) => G.roleOfActor(R.norm(a), instances)).filter(Boolean)]), unknown };
  };
}

// ---------- a done-when that a note extended ----------

// The ids an item's done-when holds since a dated note of the Delivery Manager or the Product Manager said so:
// "2026-10-09 delivery-lead: ... Done-when is now FR-1 and FR-2." -> { at, by, said } of the last such line, or null. The
// sentence says that and nothing else. A note is plain text and its writer is not verified, so it names a requirement and
// never proves one. It counts where it stands in its place: no earlier line has a later day or tells of the merge, and its
// day is not after the merge or the close.
const DONE_WHEN = /^(?:the\s+|its\s+)?done[- ]when(?:\s+(?:for|of)\s+(\S+))?\s+(?:is\s+now|now\s+(?:also\s+)?(?:includes|covers|holds))\s*:?\s+(.+?)[.;]?$/i;
function extendedBy(bead) {
  const m = bead.metadata || {};
  const ends = [m.merged_at, bead.closed_at].filter(Boolean).map((x) => String(x).slice(0, 10)).sort()[0] || null;
  const merged = m.merged_pr ? new RegExp(`\\b(?:PR|pull request) #?${String(m.merged_pr).replace(/\D/g, '') || '0'} (?:is |was )?merged\\b|\\bmerged (?:PR|pull request) #?${String(m.merged_pr).replace(/\D/g, '') || '0'}\\b`, 'i') : null;
  let last = ''; let shut = false; let out = null;
  for (const line of String(bead.notes || '').split(/\r?\n/)) {
    const [, at, by, text] = /^(\d{4}-\d{2}-\d{2})\s*:?\s*([a-z][\w-]*)?(?:\s*:)\s*(.*)$/.exec(line) || [];
    if (at && at >= last && !shut && !(ends && at > ends) && TIERS.includes(by)) for (const x of text.split(/(?<=[.;!?])\s+/)) {
      const [, item, ids] = DONE_WHEN.exec(x.trim()) || [];
      const said = ids && ids.replace(/\s+(?:plus|as well as)\s+/g, ', ');
      if (said && (!item || low(item) === low(bead.id) || low(bead.id).endsWith(`-${low(item)}`)) && new RegExp(`^${RUN.source}$`).test(said)) out = { at, by, said };
    }
    const day = (/^\d{4}-\d{2}-\d{2}/.exec(line) || [''])[0];
    if (day > last) last = day;
    if (merged && merged.test(line)) shut = true;
  }
  return out;
}

// ---------- the whole trace ----------

const flat = (v) => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' ? Object.keys(v).sort(byText).map((k) => [k, flat(v[k])]) : v);
const hashOf = (list) => { const h = crypto.createHash('sha1'); for (const x of list) h.update(`${JSON.stringify(flat(x))}\n`); return h.digest('hex').slice(0, 12); };
function commitOf(root) {
  // no lock taken: a reader changes nothing, git's own index included
  const git = (...a) => spawnSync('git', ['--no-optional-locks', '-C', root, ...a], { encoding: 'utf8', timeout: 20000 });
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0) return { commit: null, changed: [] };
  return { commit: head.stdout.trim(), changed: git('status', '--porcelain', '--untracked-files=all', '--', INITIATIVES, STORIES).stdout.split('\n').filter(Boolean).map((l) => l.slice(3)).sort(byText) };
}

// trace(root, { beads, team, verifyRecord, initiative }) -> the answer for every requirement, the problems and what was
// not read. beads: every item of the tracker (lib/bd.js list({ all: true })).
//
// `texts` is a digest of every plan and story file read, `records` one of every item as the tracker gave it and, for each
// item that carries a requirement, of what the evidence rules said of it: the rows, the surface, the team, the check
// scripts and the owner's records come into an answer only through that.
//
// tie: { item, row }, one that evidence.js is about to write: `tied` then says why it would not count, or null, and holds
// the row with the hashes it needs.
function trace(root, { beads, team = null, verifyRecord, initiative = null, tie = null } = {}) {
  if (!Array.isArray(beads)) throw new Error('the tracker did not answer, so nothing is said of any requirement');
  const lost = [];
  const broken = (file) => lost.push({ initiative: null, file, why: 'a link that leads nowhere, so it is not read' });
  const all = namesIn(path.join(root, INITIATIVES)).filter((d) => { const is = isFolder(path.join(root, INITIATIVES, d)); if (is === null) broken(`${INITIATIVES}/${d}`); return is; });
  if (initiative && !all.includes(initiative)) throw new Error(`no initiative ${initiative} (there are: ${all.join(', ') || 'none'})`);
  const texts = [all];
  const read = (file) => { const text = readIf(path.join(root, file)); texts.push([file, text]); return text; };
  const notRead = lost; const problems = []; const plans = new Map();
  for (const name of all) {
    const file = `${INITIATIVES}/${name}/prd.md`;
    // a plan in more than one file: only prd.md is read
    for (const f of filesUnder(root, `${INITIATIVES}/${name}`, broken)) if (f !== file && /(?:^|\/)prd(?:[-/.]|$)/i.test(f.slice(INITIATIVES.length + name.length + 2))) { texts.push(f); notRead.push({ initiative: name, file: f, why: 'a plan file that is not read: requirements are read from the initiative\'s own prd.md' }); }
    const text = read(file);
    if (text === null) { notRead.push({ initiative: name, file: `${INITIATIVES}/${name}`, why: 'the initiative has no prd.md, so it has no requirements to follow' }); continue; }
    const p = { file, ...P.requirementsOf(text, { names: all.filter((n) => n !== name) }), dropped: new Map() };
    p.ids = new Set(p.reqs.map((r) => r.id));
    p.told = new Map(p.unread.filter((u) => u.key).map((u) => [u.key, u]));
    p.spell = speller(p.prefixes);
    p.pointOf = new Map(p.reqs.flatMap((q) => q.points.map((x) => [x.id, q.id])));
    p.spelled = new Map([...p.pointOf.keys(), ...p.ids].map((id) => [canon(id), id]));
    if (!p.reqs.length) notRead.push({ initiative: name, file, why: 'no requirement in a form that is read (a table with the columns ID and Requirement, a list line "- FR-1 — text", a heading "### F1. Title")' });
    // the ids of one line together
    for (const u of p.unread) { const same = notRead.find((x) => u.id && x.ids && x.file === `${file}:${u.line}` && x.why === u.why); if (same) same.ids.push(u.id); else notRead.push({ initiative: name, file: `${file}:${u.line}`, ...(u.id ? { ids: [u.id] } : {}), why: u.why }); }
    const kinds = Object.keys(p.others).sort(byText);
    if (kinds.length) notRead.push({ initiative: name, file, why: `lines that begin with the id of something else than a requirement (scenarios, questions, decisions and the like), and are no requirements: ${kinds.map((k) => `${k} ${p.others[k]}`).join(', ')}` });
    for (const q of p.reqs.filter((x) => x.again)) notRead.push({ initiative: name, file: `${file}:${q.again}`, ids: [q.id], why: `points under ${q.id} that are not followed (a second list, one inside another, or a line that begins with a number, a letter or an id and is no point that is followed): ${q.id} is never called proven${q.wrap ? `. Line ${q.again} begins with a date, right under a line of text: if it is only a wrapped line of the sentence above, join it to line ${q.again - 1} (move the line break), and it no longer counts` : ''}` });
    for (const q of p.reqs.filter((x) => x.also)) problems.push({ kind: 'duplicate', initiative: name, id: q.id, text: `${name}/${q.id} is defined more than once in ${file} (lines ${[q, ...q.also].map((x) => x.line).join(', ')}): "${[q, ...q.also].map((x) => x.text.slice(0, 60)).join('" and "')}"` });
    for (const doc of ['prd.md', 'prioritization.md', 'roadmap.md']) {
      const d = doc === 'prd.md' ? text : read(`${INITIATIVES}/${name}/${doc}`);
      if (d === null) continue;
      const got = P.droppedOf(`${INITIATIVES}/${name}/${doc}`, d);
      for (const [id, at] of got.dropped) {
        if (!p.dropped.has(id)) p.dropped.set(id, at);
        if (p.pointOf.has(id) && !p.ids.has(id)) notRead.push({ initiative: name, file: at, ids: [id], why: 'the plan leaves out one point; the requirement keeps it, and is in part until the plan takes the point away' });
      }
      for (const u of got.unread) { const ids = u.ids.filter((i) => p.ids.has(i)); if (ids.length) notRead.push({ initiative: name, file: `${INITIATIVES}/${name}/${doc}:${u.line}`, ids, why: u.why }); }
    }
    plans.set(name, p);
  }

  // "initiative/id" -> { stories, items, gone, cut, unclear, passing, maybe, denied }. denied: [why]; passing: [{ who, state }], state the word for
  // a story or item that is not finished; unclear: named in a form that is not read;
  // maybe: named by something that does not say whose requirement it is; vague: the same by an item, told once and not on
  // each requirement; ties: { bead, row, name, why }, untied: [why a tie to it does not count];
  // noted: { bead, note, name, id }, items whose done-when a note extended to it
  const claims = new Map();
  const empty = () => ({ stories: [], items: [], gone: [], cut: [], unclear: [], passing: [], maybe: [], vague: [], denied: [], ties: [], untied: [], noted: [] });
  const slot = (key) => claims.get(key) || claims.set(key, empty()).get(key);
  // a name as written -> { key, point }, or null where that plan has no such requirement or point. point: null for a
  // name that says no point; a part that has points of its own says none of them.
  const nameOf = (init, id) => {
    const p = plans.get(init);
    if (!p) return null;
    if (p.ids.has(id)) return { key: `${init}/${id}`, point: null };
    if (p.pointOf.has(id)) return { key: `${init}/${p.pointOf.get(id)}`, point: id };
    return p.parts.has(id) && p.ids.has(p.parts.get(id)) ? { key: `${init}/${p.parts.get(id)}`, point: null } : null;
  };
  const keyOf = (init, id) => (nameOf(init, id) || { key: null }).key;
  // the same, for an id in another spelling: { id as the plan writes it, key }
  const likeOf = (init, id) => { const p = plans.get(init); const real = p && p.spelled.get(canon(id)); return real ? { id: real, key: keyOf(init, real) } : null; };
  const whose = (id) => [...plans.keys()].filter((n) => keyOf(n, id));
  // Every requirement a text names, in any spelling its plan uses: "other/FR-1" is that initiative's, any other id is of
  // `init`; with no `init`, of the one plan that has it, or of several -> [{ id, key }], key a list where there are several
  const heads = new RegExp(`(?<![\\w-])(${[...plans.keys()].join('|') || '(?!)'})/`, 'g');
  const of = (n, text) => uniq(idsIn(plans.get(n).spell.text(text)).map((id) => (nameOf(n, id) ? id : (likeOf(n, id) || {}).id)).filter(Boolean));
  const mentions = (init, said) => {
    const text = plainOf(said); const out = [];
    const rest = text.replace(heads, (m, n) => `\u0001${n}/`).split('\u0001').map((x, i) => {
      const m = i && new RegExp(`^(${[...plans.keys()].join('|')})/(\\S+)`).exec(x);
      if (!m) return x;
      of(m[1], m[2]).forEach((id) => out.push({ id, keys: [keyOf(m[1], id)], own: true }));
      return ` ${x.slice(m[0].length)}`;
    }).join('');
    if (plans.has(init)) of(init, rest).forEach((id) => out.push({ id, keys: [keyOf(init, id)] }));
    else if (!init) for (const id of uniq([...plans.keys()].flatMap((n) => of(n, rest)))) out.push({ id, keys: whose(id).map((n) => keyOf(n, id)) });
    return out;
  };

  // ---- the stories
  const stories = storiesOf(root, all, read, broken);
  const items = new Map(beads.map((b) => [low(b.id), b]));
  const evidence = new Set(namesIn(path.join(root, '.delivery', 'evidence')));
  const sorted = [...beads].sort((x, y) => byText(x.id, y.id));
  // the item an entry of a story's field names: by its id, or by its short id (shortId) where the whole id is the project's
  // prefix and that, and no other item ends so; "<item>-R2" is what that item's text numbers 2 -> { bead, point } or { why }.
  // A word or a number that an item's id happens to end with names nothing.
  const prefix = prefixIn(beads.map((b) => low(b.id)));
  const itemOf = (id) => {
    if (items.has(id)) return { bead: items.get(id), point: null };
    const ends = beads.filter((b) => low(b.id).endsWith(`-${id}`));
    if (ends.length > 1) return { why: `the end of the ids of ${ends.length} items` };
    if (!ends.length) return null;
    return shortId(id) && prefix && low(ends[0].id) === `${prefix}-${id}` ? { bead: ends[0], point: null } : { why: `${id} is only how the id of item ${ends[0].id} ends; if that item is meant, write its whole id` };
  };
  const askOf = (said) => {
    const id = low(bare(said));
    if (!id) return {};
    const whole = itemOf(id);
    if (whole) return whole;
    const [, head, n] = /^(.+)-r(\d{1,2})$/.exec(id) || [];
    const on = head && itemOf(head);
    if (!on || !on.bead) return on || {};
    const text = [on.bead.description, on.bead.design, on.bead.acceptance_criteria].filter(Boolean).join('\n');
    return new RegExp(`(?:^|\\s)(?:\\(${n}\\)|${n}[.)])\\s|\\bR${n}\\b`).test(text) ? { bead: on.bead, point: `R${n}` } : { why: `item ${on.bead.id} has nothing numbered ${n}` };
  };
  const asked = new Map(); // item id -> { bead, by: [{ s, points }] }: the stories that name it as what they come from
  const twin = new Map(); // a story file -> why it is not known which story it is
  for (const [what, of] of [['the id', (s) => (s.noId ? null : low(s.id))], ['the file name', (s) => s.name]]) {
    const groups = new Map();
    for (const s of stories) if (of(s)) groups.set(of(s), [...(groups.get(of(s)) || []), s]);
    for (const [k, list] of groups) if (list.length > 1) {
      const files = list.map((s) => s.file);
      for (const s of list) if (!twin.has(s.file)) twin.set(s.file, `${files.length} stories have ${what} ${k}`);
      problems.push({ kind: 'duplicate story', initiative: list[0].initiative, text: `${files.join(' and ')} have ${what} ${k}, so which of them its item proves is not known` });
    }
  }
  const here = stories.filter((s) => !s.aside);
  const byFile = new Map(here.map((s) => [s.name, s]));
  const byName = new Map(here.flatMap((s) => [[low(s.name), s], [low(s.id), s]]));
  const carriedBy = new Map(); // story -> [{ bead, why: what keeps the item from proving the story }]
  const linked = new Map(); // item id -> its story
  const link = (s, b, why) => { carriedBy.set(s, [...(carriedBy.get(s) || []), { bead: b, why }]); linked.set(b.id, s); };
  for (const b of sorted) {
    const m = b.metadata || {};
    if (m.reality_check_for) continue;
    // the gates check an item against the story its story_file names, and against its own words where it names none
    if (m.story_file) { const s = byFile.get(String(m.story_file)); if (s) link(s, b, null); else if (G.stateOf(b) !== 'cut') notRead.push({ initiative: null, file: `item ${b.id}`, why: `it names the story file ${m.story_file}, which is not in ${STORIES}` }); continue; }
    const s = [m.story, m.doc_id].map((k) => k && byName.get(low(k))).find(Boolean);
    if (s) link(s, b, `item ${b.id} names story ${s.id} and not its file (story_file), so it was not checked against the story's criteria`);
  }
  const shares = new Map(); // story -> the item its bead field names, which carries another story
  for (const s of here) {
    const b = s.bead && items.get(low(s.bead));
    if (!b || (carriedBy.get(s) || []).some((x) => x.bead === b)) continue;
    const other = linked.get(b.id);
    if (!other) { link(s, b, `item ${b.id} does not name story ${s.id}'s file (story_file), so it was not checked against the story's criteria`); continue; }
    shares.set(s, `item ${b.id}, which it names, carries story ${other.id}`);
    problems.push({ kind: 'shared item', initiative: s.initiative, story: s.file, item: b.id, text: `${s.file} names item ${b.id}, which carries another story, ${other.file}: an item proves only its own story` });
  }

  // a story is finished when each item that carries it is closed, or, where none does, when it says it is done
  const finished = (s) => { const on = (carriedBy.get(s) || []).map((x) => x.bead); return on.length ? on.every((b) => low(b.status) === 'closed') : s.status === 'done'; };
  // What each criterion is for. denies: the ids each says are not built here, so it carries none of them; tags: the ids it
  // carries, a point in another spelling only where `field` names that point itself; about: of one that carries none, what
  // it names somewhere in its words: it is about that, and proves no other alone.
  const readCriteria = (criteria, initiative, field = []) => {
    const own = plans.get(initiative);
    const denies = new Map(criteria.map((c) => [c.n, denials(own ? own.spell.text(c.text) : c.text).flatMap((x) => mentions(initiative, x))]));
    const denied = (n, key, id) => denies.get(n).some((x) => x.keys.includes(key) && x.id === id);
    const tags = criteria.flatMap((c) => {
      const plain = tagsOf(c.text);
      const plainly = plain.map((t) => `${t.init || ''}/${t.id}`);
      return (own ? tagsOf(own.spell.text(c.text)) : plain).map((t) => {
        const init = t.init || initiative; const p = plans.get(init);
        const like = nameOf(init, t.id) ? { id: t.id, key: keyOf(init, t.id) } : likeOf(init, t.id);
        const name = like ? nameOf(init, like.id) : null;
        const odd = Boolean(like) && (like.id !== t.id || !plainly.includes(`${t.init || ''}/${t.id}`));
        if (!name && !t.init && !(p ? p.prefixes : new Set(['FR', 'NFR'])).has(prefixOf(t.id))) return null;
        return { n: c.n, key: name ? name.key : null, at: name ? name.point : null, point: name && (!odd || field.some((f) => f.point === name.point)) ? name.point : null, id: t.id };
      }).filter((t) => t && !(t.key && denied(t.n, t.key, t.at || t.key.split('/')[1])));
    });
    const about = new Map(criteria.filter((c) => !tags.some((t) => t.n === c.n)).map((c) => [c.n, mentions(initiative, c.text).filter((x) => !x.keys.some((k) => denied(c.n, k, x.id)))]).filter(([, on]) => on.length));
    return { denies, tags, about };
  };
  // why the criteria `ns` do not stand for `name`, a requirement or a point of one, whatever passed; or null
  const contrary = ({ denies, tags, about }, ns, name) => {
    const no = ns.filter((n) => denies.get(n) && denies.get(n).length);
    if (no.length) return `criterion ${no.join(', ')} says that ${uniq(no.flatMap((n) => denies.get(n).map((x) => x.id))).join(', ')} is not built there`;
    const against = ns.filter((n) => { const on = [...tags.filter((t) => t.n === n).map((t) => ({ keys: [t.key], id: t.at || (t.key || '').split('/')[1] })), ...(about.get(n) || [])]; return on.length > 0 && !on.some((x) => x.keys.includes(name.key) && [name.point, name.key.split('/')[1]].includes(x.id)); });
    return against.length ? `criterion ${against.join(', ')} carries another id` : null;
  };
  // why the scope an item was made ready with is not the one its story states now: then what the story names was not agreed
  const unagreed = (s, b) => { const made = (b.metadata || {}).ready_hash; return !made ? `item ${b.id} has no record of the scope it was made ready with, so whether that named it is not known` : made !== s.hash ? `story ${s.id} is not as it was when item ${b.id} was made ready` : null; };
  for (const s of stories) {
    s.carries = new Map(); // key -> [{ point, id, criteria }]
    const over = s.status === 'superseded';
    const cut = CUT.includes(s.status);
    const how = s.aside ? `it is not in ${STORIES}, where the gates read stories, so it proves nothing` : s.noId ? 'a story with no id in its frontmatter' : null;
    if (how) notRead.push({ initiative: s.initiative, file: s.file, why: how });
    s.how = how;
    const odd = [];
    const comesFrom = ({ bead, point }) => {
      const e = asked.get(bead.id) || asked.set(bead.id, { bead, by: [] }).get(bead.id);
      const on = e.by.find((x) => x.s === s) || e.by[e.by.push({ s, points: [] }) - 1];
      if (!point) on.whole = true; else if (!on.points.includes(point)) on.points.push(point);
    };
    for (const said of s.odd) { const a = askOf(said); if (a.bead) comesFrom(a); else odd.push({ said, why: a.why }); }
    if (odd.length) notRead.push({ kind: 'label', initiative: s.initiative, file: s.file, why: `requirements: ${odd.map((o) => o.said).join(', ')} (no requirement id${odd.filter((o) => o.why).map((o) => `: ${o.why}`).join('')})` });
    if (!s.initiative) {
      const ids = uniq([...s.field.filter((f) => !f.init).map((f) => f.id), ...s.loose]);
      if (s.field.some((f) => !f.init)) notRead.push({ initiative: null, file: s.file, ids: s.field.map((f) => f.id), why: 'its epic names no initiative, so whose requirements these are is not known' });
      if (!over) for (const id of ids) for (const n of whose(id)) slot(keyOf(n, id)).maybe.push(s.file);
    }
    const doubt = (key, why, carried) => { if (!over) slot(key).unclear.push({ file: s.file, ...(why ? { why } : {}), ...(carried || !why ? { plain: true } : {}) }); };
    const field = [];
    for (const f of s.field) {
      const init = f.init || s.initiative;
      if (!init) continue;
      const name = nameOf(init, f.id);
      if (name) { field.push({ ...name, id: f.id }); continue; }
      const like = likeOf(init, f.id);
      if (like) { notRead.push({ kind: 'label', initiative: s.initiative, file: s.file, ids: [f.id], why: `it names ${f.id}, which is not read: the plan writes ${like.id}` }); doubt(like.key, `it writes ${f.id}`); continue; }
      const p = plans.get(init);
      const told = p && p.told.get(canon(f.id));
      if (told) { notRead.push({ kind: 'label', initiative: s.initiative, file: s.file, ids: [f.id], why: `it names ${f.id}, which ${p.file}:${told.line} writes in a form that is not read` }); continue; }
      const known = (p ? p.prefixes : new Set(['FR', 'NFR'])).has(prefixOf(f.id));
      // a tracker whose ids are in capitals: ABC-12
      if (!known && !f.init && items.has(low(f.id))) { comesFrom({ bead: items.get(low(f.id)), point: null }); continue; }
      const why = p ? `${p.file} has no such ${p.ids.has(f.id.replace(/\.\w+$/, '')) ? 'point' : 'requirement'}` : `the initiative ${init} has no plan with requirements`;
      if (known && !over && !cut) problems.push({ kind: 'missing', initiative: s.initiative, id: f.id, story: s.file, text: `${s.file} names ${init}/${f.id}, and ${why}` });
      else notRead.push({ ...(known ? {} : { kind: 'label' }), initiative: s.initiative, file: s.file, ids: [f.id], why: `it names ${f.id}, and ${why}${over ? ' (the story is superseded)' : ''}` });
    }
    for (const id of s.initiative ? s.loose : []) { const like = likeOf(s.initiative, id); if (like) doubt(like.key, `its requirements field writes ${s.odd.join(', ')}`); }
    if (field.length && !s.hashed && !over && !cut) problems.push({ kind: 'not covered', initiative: s.initiative, story: s.file, ids: uniq(field.map((f) => f.key)), text: `${s.file} names ${uniq(field.map((f) => f.id)).join(', ')} in a form that the story's agreed scope does not cover, so it proves none of them: write one line, requirements: [${uniq(field.map((f) => (f.init ? `${f.init}/${f.id}` : f.id))).join(', ')}]` });
    // A criterion that begins or ends with ids proves those alone. A story none of whose criteria carries one stands with
    // all of them for all it names. An id in another spelling is carried too: as the requirement, and as a point only
    // where the story names that point itself.
    const names = (key) => field.some((f) => f.key === key);
    const reading = readCriteria(s.criteria, s.initiative, field);
    const { denies, tags, about } = reading;
    const tagged = tags.length > 0;
    const every = (key, point) => (s.criteria.some((c) => !about.has(c.n) || about.get(c.n).some((x) => x.keys.includes(key) && (!point || [point, key.split('/')[1]].includes(x.id)))) ? s.criteria.map((c) => c.n) : []);
    for (const t of tags) {
      if (!t.key || names(t.key)) continue;
      doubt(t.key, `criterion ${t.n} carries ${t.id}, and its requirements field does not name it`, true);
    }
    // the points named in `covers`, each with its criteria, where the scope that was agreed holds them
    const covered = new Map(); // point key -> [criteria]
    const carrying = (carriedBy.get(s) || []).filter((x) => G.stateOf(x.bead) !== 'cut');
    const agreed = carrying.length > 0 && carrying.every((x) => !unagreed(s, x.bead));
    for (const c of over || cut ? [] : s.covers) {
      const refuse = (why) => problems.push({ kind: 'covers', initiative: s.initiative, story: s.file, text: `${s.file} says covers: ${c.said}, and ${why}, so that is not counted` });
      const name = c.point && nameOf(c.init || s.initiative, c.point);
      const none = c.criteria.filter((n) => !s.criteria.some((x) => x.n === n));
      const no = name && !none.length && contrary(reading, c.criteria, name);
      if (!c.point) refuse('it is not read: write a point and its criteria, F1.2=3 or F1.2=3+4');
      else if (!name || !name.point) refuse(`the plan has no such point`);
      else if (none.length) refuse(`the story has no criterion ${none.join(', ')}`);
      else if (!s.hashed || !field.some((f) => f.key === name.key && (!f.point || f.point === name.point))) refuse(`its line "requirements: [...]" does not name ${name.key.split('/')[1]}`);
      else if (no) refuse(no);
      else if (!agreed) notRead.push({ initiative: s.initiative, file: s.file, ids: [c.point], why: `its covers names ${c.point}, and ${carrying.length ? unagreed(s, carrying.find((x) => unagreed(s, x.bead)).bead) : 'no item carries the story'}, so that is not counted` });
      else covered.set(`${name.key} ${name.point}`, uniq([...(covered.get(`${name.key} ${name.point}`) || []), ...c.criteria]));
    }
    for (const key of uniq(field.map((f) => f.key))) {
      const mine = field.filter((f) => f.key === key);
      const bareName = mine.find((f) => !f.point);
      const said = (id) => covered.get(`${key} ${id}`) || [];
      const of = tags.filter((t) => t.key === key);
      const points = uniq([...mine.map((x) => x.point), ...(bareName ? of.map((x) => x.point) : []), ...[...covered.keys()].filter((k) => k.startsWith(`${key} `)).map((k) => k.slice(key.length + 1))].filter(Boolean)).sort(byText);
      // a point named in `covers` stands on those criteria, and on every other that carries it
      s.carries.set(key, [...points.map((id) => ({ point: id, id, ...(said(id).length ? { covers: true } : {}), criteria: said(id).length ? uniq([...said(id), ...of.filter((t) => t.at === id).map((t) => t.n)]) : tagged ? uniq(of.filter((t) => t.point === id).map((t) => t.n)) : every(key, id) })),
        ...(bareName ? [{ point: null, id: bareName.id, criteria: tagged ? uniq(of.map((t) => t.n)) : every(key) }] : [])]);
      const c = slot(key);
      // what it names, and one of its criteria denies
      if (!over && !cut) for (const x of s.criteria) for (const y of denies.get(x.n)) if (y.keys.includes(key) && s.carries.get(key).some((z) => z.id === y.id || y.id === key.split('/')[1])) {
        c.denied.push(`criterion ${x.n} of story ${s.id} says that ${y.id} is not built there`);
        s.carries.get(key).forEach((z) => { if (z.id === y.id || y.id === key.split('/')[1]) z.denied = x.n; });
      }
      if (over) c.gone.push(s); else if (cut) c.cut.push(`story ${s.id} is ${s.status}`); else if (how) doubt(key, how); else c.stories.push(s);
    }
    if (!s.initiative) continue;
    // Elsewhere in its text: in passing, where the field says what the story names or the story does not stand; else a name
    // that is not read. In passing is said on the requirement's lines, and is a doubt while the story is not finished.
    const asks = new Set(over || cut || (s.told && s.field.length) ? [] : mentions(s.initiative, s.asked).flatMap((x) => x.keys));
    const state = cut ? s.status : over || finished(s) ? null : 'not finished';
    for (const key of uniq(mentions(s.initiative, s.text).flatMap((x) => x.keys))) {
      if (s.carries.has(key) || slot(key).unclear.some((u) => u.file === s.file)) continue;
      if (over || cut || (s.told && !asks.has(key))) slot(key).passing.push({ who: s.file, state }); else doubt(key);
    }
  }

  // ---- the items with no story of their own: their criteria may begin with the requirement they stand for
  const initiativeOf = (b, depth = 0) => {
    const own = low(G.initiativeOf(b) || (b.metadata || {}).initiative);
    const found = own && all.find((i) => low(i) === own);
    if (found) return found;
    return b.parent && depth < 12 && items.has(low(b.parent)) ? initiativeOf(items.get(low(b.parent)), depth + 1) : null;
  };
  const notedOn = new Set();
  const direct = new Map(); // item id -> Map key -> [{ point, id, criteria }]
  for (const b of sorted) {
    const off = (b.metadata || {}).reality_check_for || G.stateOf(b) === 'cut'; // no work of its own
    const state = G.stateOf(b) === 'cut' ? 'cut' : low(b.status) === 'closed' ? null : 'open';
    const s = linked.get(b.id);
    const standing = s && s.status !== 'superseded' ? s : null;
    // the notes of an open epic are a diary of its work: what they mention is in passing, and no doubt
    const diary = state === 'open' && low(b.issue_type) === 'epic' ? b.notes || '' : '';
    const bead = diary ? { ...b, notes: '' } : b;
    const words = [b.title, b.description, b.design, b.acceptance_criteria, bead.notes].filter(Boolean).join('\n');
    const init = (standing && standing.initiative) || initiativeOf(b);
    const own = off || (b.metadata || {}).story_file ? null : G.storyFromBead(bead);
    const mine = new Map();
    for (const c of own && init && !standing ? own.criteria : []) for (const id of c.text.split(/;\s+|\.\s+(?=[A-Z])/).flatMap((x) => leading(x.replace(/^and\s+/, ''), NOT_ABOUT))) {
      const name = nameOf(init, id);
      if (!name) continue;
      const list = mine.get(name.key) || mine.set(name.key, []).get(name.key);
      const e = list.find((x) => x.id === id) || list[list.push({ point: name.point, id, criteria: [] }) - 1];
      if (!e.criteria.includes(c.n)) e.criteria.push(c.n);
    }
    for (const c of mine.size ? own.criteria : []) for (const { id, keys } of denials(c.text).flatMap((x) => mentions(init, x))) for (const key of keys) {
      for (const e of (mine.get(key) || []).filter((x) => x.id === id || id === key.split('/')[1])) { e.denied = c.n; slot(key).denied.push(`criterion ${c.n} of item ${b.id} says that ${id} is not built there`); }
    }
    direct.set(b.id, mine);
    for (const key of mine.keys()) slot(key).items.push(b);
    const note = own && init && !s ? extendedBy(b) : null;
    const noted = new Set();
    if (note) for (const x of mentions(init, note.said)) for (const key of x.keys) {
      if (mine.has(key) || !key.startsWith(`${init}/`)) continue;
      noted.add(key);
      slot(key).noted.push({ bead: b, note, name: nameOf(init, x.id), id: x.id });
    }
    if (noted.size) notedOn.add(b.id);
    // its title, its criteria, and "criteria FR-1..FR-4", ask for a requirement in a form that is not read; the rest is in passing
    const asksFor = new Set(off ? [] : mentions(init, [b.title, ...(G.storyFromBead(bead) || { criteria: [] }).criteria.map((c) => c.text), ...(words.match(ASKS) || [])].join('\n')).map((x) => x.keys.join()));
    const named = mentions(init, words).map((x) => ({ ...x, asks: asksFor.has(x.keys.join()) }));
    // Ids that several plans have, in an item that names none of them: told once, with what else it only mentions, and not
    // on each requirement. One it may be about is not called proven all the same.
    const several = named.filter((x) => x.keys.length > 1 && (x.asks || state));
    const vague = several.length ? named.filter((x) => several.includes(x) || (x.keys.length === 1 && !x.own && !x.asks && state)) : [];
    if (vague.length) {
      const ids = uniq(vague.map((x) => x.id)).sort(byId);
      const of = uniq(vague.flatMap((x) => x.keys.map((k) => k.split('/')[0]))).sort(byText);
      notRead.push({ kind: 'names no plan', initiative: null, file: `item ${b.id}`, ids, why: ids.length === 1 ? `it writes ${ids[0]} and names no initiative; ${of.join(', ')} each have one`
        : `it writes ${ids.length} ids (${spanOf(ids)}) and names no initiative; ${of.join(', ')} have some of them, so it counts for none, and is told here once` });
      for (const key of vague.flatMap((x) => x.keys)) slot(key).vague.push(`item ${b.id}`);
    }
    for (const x of named) {
      const { keys, asks } = x;
      if (keys.length > 1 || vague.includes(x)) continue;
      const [key] = keys;
      if (mine.has(key) || noted.has(key) || (standing && standing.carries.has(key))) continue;
      if (asks) slot(key).unclear.push({ file: `item ${b.id}`, plain: true }); else slot(key).passing.push({ who: `item ${b.id}`, state });
    }
    const inDiary = mentions(init, diary);
    if (!inDiary.some((x) => x.keys.length > 1)) for (const { keys: [key, more] } of inDiary) if (!more && !noted.has(key) && !mine.has(key) && !(standing && standing.carries.has(key))) slot(key).passing.push({ who: `item ${b.id}`, state: null });
  }

  // ---- the ties: finished work, and the requirement it is said to meet
  const tiedOn = new Map(); // item id -> [{ key, criteria }], those that count
  const instances = (() => { try { return team ? expandInstances(team) : []; } catch (err) { return []; } })();
  const builders = buildersOf(root, instances);
  // Why a tie does not count, or null; why: what else keeps the work it names from proving anything
  const judge = (b, row, fresh = false) => {
    const [init, id] = String(row.requirement || '').split('/');
    const name = plans.has(init) ? nameOf(init, id) : null;
    if (!name) return { no: `no plan has a requirement ${row.requirement}` };
    const q = plans.get(init).reqs.find((x) => `${init}/${x.id}` === name.key);
    const s = linked.get(b.id) || null;
    const m = b.metadata || {};
    const own = m.story_file ? s : G.storyFromBead(b);
    const criteria = (own || { criteria: [] }).criteria;
    const said = Array.isArray(row.criteria) ? row.criteria.filter((c) => c && Number.isInteger(c.n)) : [];
    const ns = uniq(said.map((c) => c.n)).sort((x, y) => x - y);
    const at = (n) => criteria.find((c) => c.n === n);
    const words = wordsHash(plans.get(init), q, name.point);
    const full = fresh ? { ...row, words, criteria: ns.map((n) => ({ n, hash: at(n) ? G.criterionHash(at(n)) : null })) } : { ...row, criteria: said };
    const home = (s && s.initiative) || initiativeOf(b);
    const none = ns.filter((n) => !at(n));
    const other = full.criteria.filter((c) => at(c.n) && G.criterionHash(at(c.n)) !== c.hash).map((c) => c.n);
    const left = s ? mentions(s.initiative, s.left).some((x) => x.keys.includes(name.key) && [name.point, name.key.split('/')[1]].includes(x.id)) : false;
    const read = readCriteria(criteria, init);
    const denies = [...read.denies].find(([, on]) => on.some((x) => x.keys.includes(name.key) && [name.point, name.key.split('/')[1]].includes(x.id)));
    const who = s && m.story_file ? `story ${s.id}` : `item ${b.id}`;
    const no = row.bead !== undefined && row.bead !== b.id ? `it was written for item ${row.bead}`
      : !TIERS.includes(row.by) || G.roleOfActor(row.actor, instances) !== row.by ? 'who made it is not known to be the Product Manager or the Delivery Manager'
        : m.reality_check_for ? `item ${b.id} is only the check of another`
          : G.stateOf(b) === 'cut' ? `item ${b.id} is cut`
            : low(b.status) !== 'closed' ? `item ${b.id} is not finished`
              : m.story_file && !s ? `the story file of item ${b.id} is not there`
                : s && (s.status === 'superseded' || CUT.includes(s.status)) ? `story ${s.id} is ${s.status}`
                  : home !== init ? `item ${b.id} belongs to ${home ? `the initiative ${home}` : 'no initiative'}`
                    : !criteria.length ? `item ${b.id} states no criteria`
                      : !String(row.reason || '').trim() ? 'it gives no reason'
                      : !ns.length ? 'it names no criterion'
                        : none.length ? `${who} has no criterion ${none.join(', ')}`
                          : other.length ? `criterion ${other.join(', ')} of ${who} has other words since`
                            : full.words !== words ? `the plan has other words for ${id} since`
                              : denies ? `criterion ${denies[0]} of ${who} says that ${id} is not built there`
                                : left ? `story ${s.id} says that ${id} is out of its scope`
                                  : contrary(read, ns, name);
    if (no) return { no, name, full };
    const x = s && (carriedBy.get(s) || []).find((y) => y.bead === b);
    const authors = builders(b);
    const builder = R.isAuthor(authors.actors, row.actor) || authors.roles.includes(row.by);
    const unsure = !builder && authors.unknown.length > 0;
    const which = authors.unknown.filter(Boolean).sort(byId);
    // with the criteria named, every other that carries the id or is about it
    const all = [...read.tags.filter((t) => t.key === name.key && (!name.point || t.at === name.point)).map((t) => t.n), ...[...read.about].filter(([, on]) => on.some((y) => y.keys.includes(name.key) && (!name.point || y.id === name.point))).map(([n]) => n)];
    const stands = uniq([...ns, ...all]).sort((y, z) => y - z);
    return { no: null, name, full, criteria: stands, said: stands.map((n) => ({ n, text: oneLine(bare(at(n).text)) })), who, builder, unsure, story: s,
      why: [builder ? `the tie was made by ${row.actor}, who built item ${b.id}: somebody else has to say it` : unsure ? `who built item ${b.id} is not recorded${which.length ? ` for pull request ${which.join(', ')} (no review request says it)` : ''}, so whether ${row.actor} did is not known` : null, x && x.why, s && twin.get(s.file), s && m.story_file ? unagreed(s, b) : null] };
  };
  const tieRows = [];
  for (const b of sorted) {
    if (!evidence.has(`${b.id}.ndjson`)) continue;
    const on = tiesOf(root, b);
    if (on.problem) tieRows.push([b.id, on.problem]);
    if (on.problem) notRead.push({ initiative: null, file: `item ${b.id}`, why: `its evidence file is not as evidence.js wrote it (${on.problem}), so no tie in it counts` });
    for (const row of on.ties) {
      const j = judge(b, row);
      tieRows.push([b.id, row, j.no, j.why || null]);
      if (j.no) {
        notRead.push({ initiative: String(row.requirement).split('/')[0], file: `item ${b.id}`, why: `${row.actor} tied it to ${row.requirement}, and ${j.no}, so that is not counted` });
        if (j.name) slot(j.name.key).untied.push(`a tie to item ${b.id} is not counted: ${j.no}`);
        continue;
      }
      slot(j.name.key).ties.push({ bead: b, row, ...j });
      tiedOn.set(b.id, [...(tiedOn.get(b.id) || []), { key: j.name.key, criteria: j.criteria }]);
    }
  }

  // ---- how far each is
  const ctx = { team, verifyRecord };
  const seen = new Map();
  const piece = (b) => seen.get(b.id) || seen.set(b.id, pieceOf(root, b, ctx)).get(b.id);
  // the other requirements that stand on the same criteria, and so on the same pass rows
  const sharedBy = (carries, key, ids, mine) => {
    const on = (k) => carries.get(k).flatMap((c) => c.criteria);
    const own = mine || on(key);
    return uniq([...[...carries.keys()].filter((k) => on(k).some((n) => own.includes(n))), ...ids.flatMap((id) => tiedOn.get(id) || []).filter((x) => x.criteria.some((n) => own.includes(n))).map((x) => x.key)]).filter((k) => k !== key);
  };
  // a story that says it was done, and whose merge no record shows
  const early = (s, x) => (s.status === 'done' && x.far === 'started' ? { ...x, far: 'no record', missing: `${x.missing}, and story ${s.id} says it is done` } : x);
  // the work that carries a story, for what `carried` says it is named for
  const workOf = (s, carried, shared) => {
    const about = { story: s.id, file: s.file, shares: shared };
    const mine = (carriedBy.get(s) || []).map(({ bead, why }) => ({ ...about, ...early(s, forRequirement(piece(bead), carried, `story ${s.id}`, [why, twin.get(s.file), why ? null : unagreed(s, bead), s.hashed ? null : `story ${s.id} names it in a form that its agreed scope does not cover (only one line, requirements: [...], is)`])) }));
    if (mine.length) return mine;
    const far = s.status === 'done' ? 'no record' : 'started';
    return [{ ...about, item: null, points: carried.filter((x) => x.point).map((x) => x.point), at: Object.fromEntries(carried.map((x) => [x.point, far])), far, merge: null, deploy: null, proof: null, missing: shares.get(s) || `no item carries story ${s.id}${s.status === 'done' ? ', which says it is done' : ''}` }];
  };
  const piecesOf = (c, key) => {
    const all = c.stories.flatMap((s) => workOf(s, s.carries.get(key), sharedBy(s.carries, key, (carriedBy.get(s) || []).map((x) => x.bead.id))));
    const cut = all.filter((x) => x.far === 'cut');
    const out = all.filter((x) => x.far !== 'cut');
    for (const b of c.items) { const m = direct.get(b.id); out.push({ story: null, file: null, shares: sharedBy(m, key, [b.id]), ...forRequirement(piece(b), m.get(key), `item ${b.id}`) }); }
    for (const { bead: b, note, name, id } of c.noted.filter((x) => !c.ties.some((y) => y.bead === x.bead))) {
      const why = `the done-when of item ${b.id} was extended to ${id} by a note, and no check of the item was made on it: it counts as far as that item is, and a story or a tie on another item does not clear that`;
      const p = forRequirement(piece(b), [{ point: name.point, id, criteria: [] }], `item ${b.id}`);
      out.push({ story: null, file: null, shares: [], ...p, missing: piece(b).far === 'proven' ? [piece(b).since, why].filter(Boolean).join('; ') : `${p.missing}; ${why}`, note: { at: note.at, by: note.by } });
    }
    for (const { bead: b, row, name, criteria, said, who, why, builder, story: s } of c.ties) {
      const p = forRequirement(piece(b), [{ point: name.point, id: String(row.requirement).split('/')[1], criteria }], who, why);
      // finished, and no merge shows it
      if (p.far === 'started') { p.far = 'no record'; p.at = Object.fromEntries(Object.keys(p.at).map((k) => [k, 'no record'])); p.missing += ', and it is closed as done'; }
      out.push({ story: s ? s.id : null, file: s ? s.file : null, shares: sharedBy(s ? s.carries : direct.get(b.id), key, [b.id], criteria), ...p, tie: { row: row.id, by: row.actor, role: row.by, at: row.at, criteria, words: said, reason: row.reason, builder } });
    }
    return { pieces: out, cut };
  };

  // the answer that pieces of work give together: as far as the least of them, and proven only without a doubt
  const answerOf = (pieces, points, doubts) => {
    const far = pieces.map((x) => FAR[x.far]);
    const [least, most] = [Math.min(...far), Math.max(...far)];
    if (least === FAR.proven) return (!points || points.every((x) => x.answer === 'proven')) && !doubts.length ? 'proven' : 'in part';
    if (points && points.some((x) => x.answer === 'proven')) return 'in part';
    return least >= FAR.live ? 'live' : most >= FAR.merged ? 'merged' : pieces.some((x) => x.far === 'no record') ? 'no record' : 'started';
  };

  const chosen = all.filter((n) => !initiative || n === initiative);
  const result = [];
  for (const name of chosen.filter((n) => plans.has(n))) {
    const p = plans.get(name);
    const requirements = p.reqs.map((r) => {
      const key = `${name}/${r.id}`;
      const c = claims.get(key) || empty();
      const { pieces, cut } = piecesOf(c, key);
      const said = p.dropped.get(r.id) || null;
      // the points, where there are several: each with what names it and how far that is
      const points = r.points.length > 1 ? r.points.map((x) => {
        const on = pieces.filter((y) => y.points.includes(x.id)).map((y) => y.at[x.id]);
        return { ...x, answer: !on.length ? 'no story' : on.reduce((a, y) => (FAR[y] < FAR[a] ? y : a), 'proven') };
      }) : null;
      // what else names it, and keeps it from being proven
      const replaced = (s) => c.stories.some((x) => s.by.some((id) => low(id) === low(x.id)));
      // what a tie names is read: that the same story or item names it in plain words is no doubt on top
      const unclear = uniq(c.unclear.filter((u) => !(u.plain && c.ties.some((x) => (x.story && x.story.file === u.file) || u.file === `item ${x.bead.id}`))).map((u) => `${u.file}${u.why ? ` (${u.why})` : ''}`)).sort(byText);
      const doubts = [
        ...c.cut, ...cut.map((x) => `item ${x.item} of story ${x.story} is cut`),
        ...c.gone.filter((s) => !replaced(s)).map((s) => `story ${s.id} names it and is superseded${s.by.length ? `, and no story that replaced it (${s.by.join(', ')}) names it` : ', with no story in its place'}`),
        ...(unclear.length ? [`named by ${unclear.join(', ')}, not in a form that is read`] : []),
        ...(c.maybe.length ? [`named by ${uniq(c.maybe).sort(byText).join(', ')}, which does not say whose requirement it is`] : []),
        ...uniq(c.passing.filter((x) => x.state).map((x) => `its id stands in the text of ${x.who}, which is ${x.state}`)).sort(byText),
        ...uniq(c.denied).sort(byText), ...uniq(c.untied).sort(byText),
        ...(r.again ? [`points under it (line ${r.again}) are not read`] : []),
        ...(r.also ? [`it is defined ${r.also.length + 1} times, and which one the work is for is not known`] : []),
      ];
      let answer; let missing = null;
      if (pieces.length) {
        const open = pieces.filter((x) => x.missing).map((x) => x.missing);
        answer = answerOf(pieces, points, doubts);
        // told once under "Not read", and here only where nothing else keeps it from proven
        if (answer === 'proven' && c.vague.length) { doubts.push(`its id is written by ${uniq(c.vague).sort(byText).join(', ')}, which does not say whose requirement it means`); answer = 'in part'; }
        if (points && answer !== 'proven') {
          const none = points.filter((x) => x.answer === 'no story').map((x) => x.id);
          const vague = uniq(pieces.filter((x) => !x.points.length).map((x) => x.story || x.item));
          if (none.length) open.push(`points with no story: ${none.join(', ')}${vague.length ? ` (${vague.join(', ')} ${vague.length > 1 ? 'name' : 'names'} ${r.id} and no point of it)` : ''}`);
        }
        missing = answer === 'proven' ? null : uniq([...open, ...doubts]).join('; ');
      }
      if (said && (!answer || answer === 'started')) { answer = 'dropped'; missing = null; }
      // superseded as shipped earlier, an item of a superseded story with a pull request, or a heading of the plan that
      // says it is delivered: built, and no record says how
      const before = [...c.gone.filter((s) => SHIPPED.test(String(s.meta.superseded_reason || ''))).map((s) => `story ${s.id} is superseded as shipped earlier`),
        ...c.gone.flatMap((s) => (carriedBy.get(s) || []).map((x) => x.bead).filter((b) => (b.metadata || {}).merged_pr && G.stateOf(b) !== 'cut').map((b) => `item ${b.id} of superseded story ${s.id} names pull request ${b.metadata.merged_pr}`))];
      if (before.length && (!answer || answer === 'started')) { missing = [missing, ...before].filter(Boolean).join('; '); answer = 'no record'; }
      if (!answer && unclear.length) { answer = 'not read'; missing = doubts.join('; '); }
      if (!answer && r.delivered) { answer = 'no record'; missing = ['the plan\'s heading says it is delivered, and no story that stands names it', ...doubts].join('; '); }
      if (!answer) { answer = UNNAMED; missing = c.gone.length || c.cut.length || cut.length ? ['no story that stands names it', ...doubts].join('; ') : ['no story names it', ...doubts].join('; '); }
      // shared pass rows where the shared piece has some, else shared criteria that nothing has passed yet
      const shared = (list) => uniq(list.flatMap((x) => x.shares)).sort((a, b) => byText(a.split('/')[0], b.split('/')[0]) || byId(a.split('/')[1], b.split('/')[1]));
      const rows = (x) => Boolean(x.proof && x.proof.rows.length);
      const sharesProof = shared(pieces.filter(rows));
      const sharesCriteria = shared(pieces.filter((x) => !rows(x))).filter((k) => !sharesProof.includes(k));
      return { key, id: r.id, text: r.text, at: `${p.file}:${r.line}`, answer, missing, pieces: pieces.map(({ at, ...x }) => x), ...(said ? { dropped: said } : {}), ...(points ? { points } : {}), ...(doubts.length ? { doubts } : {}), ...(r.also ? { also: r.also.map((x) => ({ text: x.text, at: `${p.file}:${x.line}` })) } : {}), ...(r.second ? { second: r.second.map((x) => ({ text: x.text, at: `${p.file}:${x.line}` })) } : {}), ...(sharesProof.length ? { sharesProof } : {}), ...(sharesCriteria.length ? { sharesCriteria } : {}), ...(c.passing.length ? { mentioned: uniq(c.passing.map((x) => x.who)).sort(byText) } : {}) };
    });
    // F1b beside F1 is a requirement of its own, and by its id a part of F1
    for (const r of requirements.filter((x) => x.answer === 'proven')) {
      const open = requirements.filter((x) => x.id.length === r.id.length + 1 && x.id.startsWith(r.id) && /[a-z]$/.test(x.id) && x.answer !== 'proven').map((x) => `${x.id}, by its id a part of it, is "${x.answer}"`);
      if (open.length) Object.assign(r, { answer: 'in part', missing: open.join('; '), doubts: open });
    }
    result.push({ name, plan: p.file, requirements, totals: count(requirements) });
  }

  // ---- the asks: items of the tracker that stories name as what they come from
  const under = (id, depth = 0) => (depth > 12 ? [] : beads.filter((b) => b.parent && low(b.parent) === low(id)).flatMap((b) => [b, ...under(b.id, depth + 1)]));
  const asks = [...asked.values()].filter((a) => !initiative || a.by.some((x) => x.s.initiative === initiative)).sort((x, y) => byText(x.bead.id, y.bead.id)).map(({ bead: ask, by }) => {
    const pieces = []; const doubts = []; const said = []; const parts = [];
    const short = new RegExp(`(?<![\\w.-])(?:${[ask.id, ask.id.replace(/^.*-(?=[^-]+$)/, '')].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-]|\\.\\w)`, 'i');
    for (const { s, points, whole: bareId } of [...by].sort((x, y) => byText(x.s.file, y.s.file))) {
      const tell = (answer, why) => said.push({ story: s.id, file: s.file, answer, ...(why ? { why } : {}) });
      if (s.status === 'superseded' || CUT.includes(s.status)) { doubts.push(`story ${s.id} names it and is ${s.status}`); tell('dropped', `the story is ${s.status}`); continue; }
      if (s.how) { doubts.push(`story ${s.file} names it: ${s.how}`); tell('not read', s.how); continue; }
      // all its criteria, whatever requirement else they carry; one that says the ask is not built here denies it
      const no = s.criteria.find((c) => short.test(c.text) && (AFTER.test(c.text) || PLAINLY.test(c.text)));
      const mine = { criteria: s.criteria.map((c) => c.n), id: ask.id, ...(no ? { denied: no.n } : {}) };
      const others = [...asked.values()].filter((x) => x.bead !== ask && x.by.some((y) => y.s === s)).map((x) => x.bead.id);
      const work = workOf(s, points.length ? points.sort(byId).map((point) => ({ point, ...mine })) : [{ point: null, ...mine }], others);
      const live = work.filter((x) => x.far !== 'cut');
      for (const x of work.filter((y) => y.far === 'cut')) doubts.push(`item ${x.item} of story ${s.id} is cut`);
      if (points.length && !bareId) parts.push(...points);
      pieces.push(...live);
      if (live.length) tell(live.reduce((x, y) => (FAR[y.far] < FAR[x.far] ? y : x)).far); else tell('dropped', 'its item is cut');
    }
    if (parts.length) doubts.push(`stories name only parts of it (${uniq(parts).sort(byId).join(', ')}), and whether those are all is not known`);
    const carrier = pieces.some((x) => x.item === ask.id);
    if (G.stateOf(ask) === 'cut') doubts.push(`item ${ask.id} itself is cut`);
    else if (!carrier) {
      const own = piece(ask);
      if (low(ask.status) !== 'closed') doubts.push(`item ${ask.id} itself is ${ask.status || 'open'}`);
      if (own.far !== 'proven' && (own.merge || own.deploy)) doubts.push(`item ${ask.id} has work of its own that is not proven: ${own.missing}`);
      const states = (G.storyFromBead(ask) || { criteria: [] }).criteria.length;
      if (states > 1 && own.far !== 'proven') doubts.push(`item ${ask.id} states ${states} criteria of its own, and no story says which of them it meets`);
    }
    const open = under(ask.id).filter((b) => low(b.status) !== 'closed' && !pieces.some((x) => x.item === b.id)).map((b) => b.id).sort(byText);
    if (open.length) doubts.push(`items under it are not finished: ${open.slice(0, 3).join(', ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}`);
    const answer = pieces.length ? answerOf(pieces, null, doubts) : UNNAMED;
    const missing = answer === 'proven' ? null : uniq([...(pieces.length ? pieces.filter((x) => x.missing).map((x) => x.missing) : ['no story that stands names it']), ...doubts]).join('; ');
    return { id: ask.id, text: bare(ask.title), status: ask.status || 'open', answer, missing, stories: said, pieces: pieces.map(({ at, ...x }) => x), ...(doubts.length ? { doubts } : {}) };
  });
  const named = new Map(); // each story once, with the least of its answers
  for (const x of asks.flatMap((a) => a.stories)) if (!named.has(x.file) || FAR[x.answer] < FAR[named.get(x.file).answer]) named.set(x.file, x);
  const asksTotals = { asks: count(asks), stories: count([...named.values()]) };

  // an item closed as done whose requirements have no proof
  const proofs = [];
  for (const b of sorted) {
    const s = linked.get(b.id);
    const keys = uniq([...(s && !s.aside && !['superseded', ...CUT].includes(s.status) ? s.carries.keys() : []), ...(direct.get(b.id) || new Map()).keys()]);
    if (keys.length || notedOn.has(b.id) || tiedOn.has(b.id) || asked.has(b.id) || (s && [...asked.values()].some((a) => a.by.some((x) => x.s === s)))) proofs.push([b.id, piece(b)]);
    if (!keys.length) continue;
    if (low(b.status) !== 'closed' || ['cut', 'proven'].includes(piece(b).far)) continue;
    problems.push({ kind: 'closed', initiative: keys[0].split('/')[0], item: b.id, ids: keys, text: `item ${b.id} is closed as done for ${keys.join(', ')}, with no proof: ${piece(b).missing}` });
  }

  const mine = (x) => !initiative || x.initiative === initiative;
  const line = (x) => [x.initiative || '~', x.file || '', x.text || '', x.why || ''].join('\u0000');
  const told = (list) => [...new Map(list.filter(mine).map((x) => [line(x) + (x.ids || []).join(), x])).entries()].sort((a, b) => byText(a[0], b[0])).map(([, x]) => x);
  const tied = tie && (() => { const j = judge(items.get(low(tie.item)), tie.row, true); return { why: j.no, row: j.full, builder: Boolean(j.builder), unsure: Boolean(j.unsure), said: j.said || [], key: j.name && j.name.key }; })();
  const records = hashOf([...sorted.map((b) => ({ ...b, labels: [...(b.labels || [])].sort(byText) })), ...proofs, ...tieRows]);
  return { ...commitOf(root), texts: hashOf(texts), records, stories: { from: STORIES, read: here.length }, initiatives: result, asks, asksTotals, ...(tied ? { tied } : {}), totals: count(result.flatMap((i) => i.requirements)), problems: told(problems), notRead: told(notRead), limits: LIMITS };
}

const count = (reqs) => ({ all: reqs.length, ...Object.fromEntries(ANSWERS.map((a) => [a, reqs.filter((r) => r.answer === a).length])) });

module.exports = { trace, tiesOf, oneLine, namedBy, requirementsOf: P.requirementsOf, droppedOf: P.droppedOf, idsIn, ANSWERS, UNNAMED, LIMITS, TIERS };
