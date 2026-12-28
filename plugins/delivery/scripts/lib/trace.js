// scripts/lib/trace.js — from each requirement of a product's plans to its proof, by script. Read only: the plans and
// stories in the project folder, the tracker's items with their marks, and the evidence rows. No clock, no network, no
// model: the same files and records give the same answer.
//
// The chain: requirement (a plan's prd.md, lib/trace-plan.js) -> story (its `requirements:` field) -> item
// (metadata.story_file) -> merge -> deploy -> pass rows that count (evidence.js, as owner-map.js proofOf counts them).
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
const { listValue } = require('./plan-docs.js');
const { parseFrontmatter } = require('./compose-brief.js');
const { proofOf } = require('./owner-map.js');

const { idsIn, leading, whole, canon, prefixOf, byText, byId, uniq, bare, ONE, SPAN, OTHER } = P;
const INITIATIVES = '.delivery/initiatives';
const STORIES = '.delivery/stories';
const ANSWERS = ['proven', 'in part', 'live', 'merged', 'started', 'no record', 'nothing', 'dropped', 'not read'];
// how far one piece of work is
const FAR = { 'no record': 0, started: 0, merged: 1, live: 2, proven: 3 };

const LIMITS = [
  'that a check tests the right thing: a pass row says the story\'s criteria held, not that they are what the requirement asks',
  'whether a story that names a requirement, or a point of one, builds all that its words ask',
  'requirements written only as prose with no id, and points of a requirement that carry no number or letter, as in prose or plain bullets',
  'work done before the tracker kept merges, deploys and checks: at most "no record", and "nothing" where no story or item tells of it',
];

// how the reason of a superseded story begins where the work was already there
const SHIPPED = /^\W*(?:already\s+(?:shipped|delivered|released|built)|shipped|delivered|released)\b/i;
// words that say an item is about the requirements after them
const ASKS = new RegExp(`\\b(?:criteri(?:on|a)|requirements?)\\b:?\\s+${SPAN}(?:\\s*(?:,|/|&|and)\\s*${SPAN})*`, 'gi');
// what may not follow the ids a criterion begins with: their owner's mark, or words that say it is not about building them
const NOT_ABOUT = /^(?!['’]|\s*(?:(?:is|are|was|were|stays?|remains?|does|do|will)\s+)?(?:not\b|unchanged|untouched|out of scope))/i;
const low = (v) => String(v === undefined || v === null ? '' : v).trim().toLowerCase();

function namesIn(dir) { try { return fs.readdirSync(dir).sort(byText); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return []; throw err; } }
const readIf = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };
// every .md file under a folder, by its path from there
function filesUnder(root, dir) {
  return namesIn(path.join(root, dir)).flatMap((n) => { const rel = `${dir}/${n}`; return fs.statSync(path.join(root, rel)).isDirectory() ? filesUnder(root, rel) : n.endsWith('.md') ? [rel] : []; });
}

// ---------- what a story names ----------

const QUALIFIED = `[\`*]*(?:([a-z0-9][a-z0-9-]*)/)?(${SPAN})`;
// the ids a criterion carries: those it begins with, and those in code marks at its end -> [{ init, id }], init null for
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
  const one = `\`(?:[a-z0-9][a-z0-9-]*/)?(?:${ONE})\``;
  const end = new RegExp(`[.!?)]\\s*((?:${one}[,\\s]*)+)\\.?$`).exec(text);
  if (end) for (const [, init, id] of end[1].matchAll(new RegExp(`\`(?:([a-z0-9][a-z0-9-]*)/)?(${ONE})\``, 'g'))) tags.push({ init: init || null, id });
  return tags;
}

// { field: [{ init, id }] of what the story says it builds, odd: [what stands there and is not read], loose: the ids
//   those look like, criteria: [{ n, tags }], told: the field says all the story names, asked: its criteria's words, text:
//   its words without code, comments, quotations and what it leaves out }
function namedBy(text) {
  const raw = String(text).replace(/^<!--[\s\S]*?-->\s*/, '');
  const { meta, body } = parseFrontmatter(raw);
  const front = raw.slice(0, raw.length - body.length).split(/\r?\n/);
  const at = front.findIndex((l) => /^requirements:/i.test(l));
  let values = [];
  if (at >= 0) {
    let value = front[at].replace(/^requirements:/i, '');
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
  const criteria = G.parseStory(raw).criteria.map((c) => ({ n: c.n, text: c.text, tags: tagsOf(c.text) }));
  return { meta, field, odd, loose: odd.flatMap((v) => [...idsIn(v), ...P.likeIds(v)]), criteria, told: !odd.length && (at >= 0 || inBody.length > 0), asked: criteria.map((c) => c.text).join('\n'), text: lines.map((l) => l.line).join('\n') };
}

// Every story, with the folder it came from. The gates read a story from .delivery/stories alone (gate-context.js
// readStory), so one from anywhere else is `aside`: what it names is told, and proves nothing.
function storiesOf(root, initiatives, read) {
  const out = [];
  for (const file of [...filesUnder(root, STORIES), ...initiatives.flatMap((i) => filesUnder(root, `${INITIATIVES}/${i}/stories`))]) {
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
  const state = G.stateOf(bead);
  const p = { item: bead.id, status: bead.status, merge: null, deploy: null, proof: null, missing: null };
  if (state === 'cut') return { ...p, far: 'cut' };
  if (m.merged_sha || m.merged_pr || m.merged_at) p.merge = { commit: m.merged_sha || null, pr: m.merged_pr ? String(m.merged_pr) : null };
  if (m.deployed_sha) p.deploy = { commit: m.deployed_sha };
  const pr = m.merged_pr || (low(bead.status) === 'closed' && m.pr);
  const off = G.unrecorded(bead) ? ` (${G.unrecorded(bead)})` : '';
  if (!state && pr) return { ...p, far: 'no record', missing: `item ${bead.id} names pull request ${pr} and has no merge recorded${off}` };
  if (!state) return { ...p, far: 'started', missing: `item ${bead.id} has no merge recorded${off}` };
  if (state === 'merged') return { ...p, far: 'merged', missing: `item ${bead.id} is merged and has no deploy recorded` };
  const c = proofOf(root, bead, ctx);
  p.proof = { rows: c.rows, waivers: c.waivers || [], passed: c.passed || 0, waived: c.waived || 0, total: c.total };
  if (state === 'deployed') return { ...p, far: 'live', missing: `item ${bead.id} is live and not marked checked${c.why ? ` (${c.why})` : ''}` };
  if (c.unknown || !c.passed || c.passed + c.waived !== c.total) return { ...p, far: 'live', missing: `item ${bead.id} is marked checked, and no pass rows here count for it: ${c.why || (c.waived ? 'every criterion was waived' : 'it states no criteria')}` };
  // checked once, and not as it stands now
  const [merged, deployed] = [Date.parse(m.merged_at), Date.parse(m.deployed_at)];
  p.since = low(bead.status) !== 'closed' ? `item ${bead.id} is checked and is not closed: it is not finished, or was opened again after its check`
    : !(merged <= deployed) ? (merged > deployed ? `a later change of item ${bead.id} is merged and not deployed` : `item ${bead.id} is checked, and when it was merged and deployed is not recorded, so whether its last change is live is not known`) : null;
  return { ...p, far: 'proven' };
}

// The same piece for one requirement: proven only by its own criteria. carried: [{ point, id, criteria }], the names it is
// under and the criteria that carry each; why: what keeps the whole piece from proving anything.
function forRequirement(base, carried, who, why = []) {
  const criteria = uniq(carried.flatMap((c) => c.criteria)).sort((a, b) => a - b);
  const p = { ...base, points: carried.filter((c) => c.point).map((c) => c.point), at: {} };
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
    const no = !c.criteria.length ? `no criterion of ${who} carries ${c.id}, while others carry an id` : waived.length ? `criterion ${waived.join(', ')} of ${who} was waived, which is no pass` : null;
    p.at[c.point] = no || all.length ? 'live' : 'proven';
    return no;
  });
  const missing = uniq([...all, ...each.filter(Boolean)]);
  return missing.length ? { ...p, far: 'live', missing: missing.join('; ') } : p;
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
function trace(root, { beads, team = null, verifyRecord, initiative = null } = {}) {
  if (!Array.isArray(beads)) throw new Error('the tracker did not answer, so nothing is said of any requirement');
  const all = namesIn(path.join(root, INITIATIVES)).filter((d) => fs.statSync(path.join(root, INITIATIVES, d)).isDirectory());
  if (initiative && !all.includes(initiative)) throw new Error(`no initiative ${initiative} (there are: ${all.join(', ') || 'none'})`);
  const texts = [all];
  const read = (file) => { const text = readIf(path.join(root, file)); texts.push([file, text]); return text; };
  const notRead = []; const problems = []; const plans = new Map();
  for (const name of all) {
    const file = `${INITIATIVES}/${name}/prd.md`;
    // a plan in more than one file: only prd.md is read
    for (const f of filesUnder(root, `${INITIATIVES}/${name}`)) if (f !== file && /(?:^|\/)prd(?:[-/.]|$)/i.test(f.slice(INITIATIVES.length + name.length + 2))) { texts.push(f); notRead.push({ initiative: name, file: f, why: 'a plan file that is not read: requirements are read from the initiative\'s own prd.md' }); }
    const text = read(file);
    if (text === null) { notRead.push({ initiative: name, file: `${INITIATIVES}/${name}`, why: 'the initiative has no prd.md, so it has no requirements to follow' }); continue; }
    const p = { file, ...P.requirementsOf(text), dropped: new Map() };
    // a line that begins with an id and is not read stands in the list too, as not read
    const lost = p.unread.filter((u) => u.id);
    p.reqs = [...p.reqs, ...lost.map((u) => ({ id: u.id, text: u.text, line: u.line, points: [], lost: u.why }))].sort((a, b) => byId(a.id, b.id) || a.line - b.line);
    p.ids = new Set(p.reqs.map((r) => r.id));
    p.prefixes = new Set(['FR', 'NFR', ...p.reqs.filter((r) => !r.lost).map((r) => prefixOf(r.id))]);
    p.pointOf = new Map(p.reqs.flatMap((q) => q.points.map((x) => [x.id, q.id])));
    p.spelled = new Map([...p.pointOf.keys(), ...p.ids].map((id) => [canon(id), id]));
    if (p.reqs.length === lost.length) notRead.push({ initiative: name, file, why: 'no requirement in a form that is read (a table with the columns ID and Requirement, a list line "- FR-1 — text", a heading "### F1. Title")' });
    p.unread.forEach((u) => notRead.push({ initiative: name, file: `${file}:${u.line}`, ...(u.id ? { ids: [u.id] } : {}), why: u.why }));
    const kinds = Object.keys(p.others).sort(byText);
    if (kinds.length) notRead.push({ initiative: name, file, why: `lines that begin with the id of something else than a requirement (scenarios, questions, decisions and the like), and are no requirements: ${kinds.map((k) => `${k} ${p.others[k]}`).join(', ')}` });
    for (const q of p.reqs.filter((x) => x.again)) notRead.push({ initiative: name, file: `${file}:${q.again}`, ids: [q.id], why: `points under ${q.id} that are not followed (a second list, one inside another, or a form that is not read): ${q.id} is never called proven` });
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

  // "initiative/id" -> { stories, items, gone, cut, unclear, passing, maybe }. unclear: named in a form that is not read;
  // maybe: named by something that does not say whose requirement it is
  const claims = new Map();
  const empty = () => ({ stories: [], items: [], gone: [], cut: [], unclear: [], passing: [], maybe: [] });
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

  // ---- the stories
  const stories = storiesOf(root, all, read);
  const items = new Map(beads.map((b) => [low(b.id), b]));
  const sorted = [...beads].sort((x, y) => byText(x.id, y.id));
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

  for (const s of stories) {
    s.carries = new Map(); // key -> [{ point, id, criteria }]
    const over = s.status === 'superseded';
    const cut = CUT.includes(s.status);
    const how = s.aside ? `it is not in ${STORIES}, where the gates read stories, so it proves nothing` : s.noId ? 'a story with no id in its frontmatter' : null;
    if (how) notRead.push({ initiative: s.initiative, file: s.file, why: how });
    if (s.odd.length) notRead.push({ kind: 'label', initiative: s.initiative, file: s.file, why: `requirements: ${s.odd.join(', ')} (no requirement id${s.odd.some((o) => items.has(low(o)) || beads.some((b) => low(b.id).endsWith(`-${low(o)}`))) ? ': the id of an item' : ''})` });
    if (!s.initiative) {
      const ids = uniq([...s.field.filter((f) => !f.init).map((f) => f.id), ...s.loose]);
      if (s.field.some((f) => !f.init)) notRead.push({ initiative: null, file: s.file, ids: s.field.map((f) => f.id), why: 'its epic names no initiative, so whose requirements these are is not known' });
      if (!over) for (const id of ids) for (const n of whose(id)) slot(keyOf(n, id)).maybe.push(s.file);
    }
    const doubt = (key, why) => { if (!over) slot(key).unclear.push({ file: s.file, ...(why ? { why } : {}) }); };
    const field = [];
    for (const f of s.field) {
      const init = f.init || s.initiative;
      if (!init) continue;
      const name = nameOf(init, f.id);
      if (name) { field.push({ ...name, id: f.id }); continue; }
      const like = likeOf(init, f.id);
      if (like) { notRead.push({ kind: 'label', initiative: s.initiative, file: s.file, ids: [f.id], why: `it names ${f.id}, which is not read: the plan writes ${like.id}` }); doubt(like.key, `it writes ${f.id}`); continue; }
      const p = plans.get(init);
      const known = (p ? p.prefixes : new Set(['FR', 'NFR'])).has(prefixOf(f.id));
      const why = p ? `${p.file} has no such ${p.ids.has(f.id.replace(/\.\w+$/, '')) ? 'point' : 'requirement'}` : `the initiative ${init} has no plan with requirements`;
      if (known && !over && !cut) problems.push({ kind: 'missing', initiative: s.initiative, id: f.id, story: s.file, text: `${s.file} names ${init}/${f.id}, and ${why}` });
      else notRead.push({ ...(known ? {} : { kind: 'label' }), initiative: s.initiative, file: s.file, ids: [f.id], why: `it names ${f.id}, and ${why}${over ? ' (the story is superseded)' : ''}` });
    }
    for (const id of s.initiative ? s.loose : []) { const like = likeOf(s.initiative, id); if (like) doubt(like.key, `its requirements field writes ${s.odd.join(', ')}`); }
    // A criterion that begins or ends with an id stands for it, where the field names it. A story none of whose criteria
    // carries one stands with all of them for all it names.
    const names = (key) => field.some((f) => f.key === key);
    const tags = s.criteria.flatMap((c) => c.tags.map((t) => ({ n: c.n, ...(nameOf(t.init || s.initiative, t.id) || { key: null }), id: t.id })));
    const tagged = tags.some((t) => t.key && names(t.key));
    for (const t of tags) {
      if (!t.key || names(t.key)) continue;
      doubt(t.key, `criterion ${t.n} carries ${t.id}, and its requirements field does not name it`);
    }
    for (const key of uniq(field.map((f) => f.key))) {
      const own = field.filter((f) => f.key === key);
      const bareName = own.find((f) => !f.point);
      const of = tags.filter((t) => t.key === key);
      const points = uniq([...own, ...(bareName ? of : [])].map((x) => x.point).filter(Boolean)).sort(byText);
      const every = s.criteria.map((c) => c.n);
      s.carries.set(key, [...points.map((id) => ({ point: id, id, criteria: tagged ? uniq(of.filter((t) => t.point === id).map((t) => t.n)) : every })),
        ...(bareName ? [{ point: null, id: bareName.id, criteria: tagged ? uniq(of.map((t) => t.n)) : every }] : [])]);
      const c = slot(key);
      if (over) c.gone.push(s); else if (cut) c.cut.push(`story ${s.id} is ${s.status}`); else if (how) doubt(key, how); else c.stories.push(s);
    }
    if (over || cut || !s.initiative) continue;
    // elsewhere in its text: in passing, where the field says what the story names; else a name that is not read
    const criteria = new Set(s.told && s.field.length ? [] : idsIn(s.asked));
    for (const id of idsIn(s.text)) {
      const key = keyOf(s.initiative, id);
      if (!key || s.carries.has(key) || slot(key).unclear.some((u) => u.file === s.file)) continue;
      if (s.told && !criteria.has(id)) slot(key).passing.push(s.file); else doubt(key);
    }
  }

  // ---- the items with no story of their own: their criteria may begin with the requirement they stand for
  const initiativeOf = (b, depth = 0) => {
    const own = low(G.initiativeOf(b) || (b.metadata || {}).initiative);
    const found = own && all.find((i) => low(i) === own);
    if (found) return found;
    return b.parent && depth < 12 && items.has(low(b.parent)) ? initiativeOf(items.get(low(b.parent)), depth + 1) : null;
  };
  const direct = new Map(); // item id -> Map key -> [{ point, id, criteria }]
  for (const b of sorted) {
    if ((b.metadata || {}).reality_check_for || G.stateOf(b) === 'cut') continue;
    const s = linked.get(b.id);
    const standing = s && s.status !== 'superseded' ? s : null;
    const words = [b.title, b.description, b.notes].filter(Boolean).join('\n');
    const init = (standing && standing.initiative) || initiativeOf(b);
    const own = (b.metadata || {}).story_file ? null : G.storyFromBead(b);
    const mine = new Map();
    for (const c of own && init && !standing ? own.criteria : []) for (const id of c.text.split(/;\s+|\.\s+(?=[A-Z])/).flatMap((x) => leading(x.replace(/^and\s+/, ''), NOT_ABOUT))) {
      const name = nameOf(init, id);
      if (!name) continue;
      const list = mine.get(name.key) || mine.set(name.key, []).get(name.key);
      const e = list.find((x) => x.id === id) || list[list.push({ point: name.point, id, criteria: [] }) - 1];
      if (!e.criteria.includes(c.n)) e.criteria.push(c.n);
    }
    direct.set(b.id, mine);
    for (const key of mine.keys()) slot(key).items.push(b);
    // its title, its criteria, and "criteria FR-1..FR-4", ask for a requirement in a form that is not read; the rest is in passing
    const asked = new Set(idsIn([b.title, ...(G.storyFromBead(b) || { criteria: [] }).criteria.map((c) => c.text), ...(words.match(ASKS) || [])].join('\n')));
    for (const id of idsIn(words)) {
      const where = init ? [init] : whose(id);
      if (!init && where.length > 1) {
        if (!asked.has(id)) continue;
        notRead.push({ initiative: null, file: `item ${b.id}`, ids: [id], why: `it writes ${id} and names no initiative; ${where.join(', ')} each have one` });
        for (const n of where) slot(keyOf(n, id)).maybe.push(`item ${b.id}`);
        continue;
      }
      const key = where.length === 1 ? keyOf(where[0], id) : null;
      if (!key || mine.has(key) || (standing && standing.carries.has(key))) continue;
      if (asked.has(id)) slot(key).unclear.push({ file: `item ${b.id}` }); else slot(key).passing.push(`item ${b.id}`);
    }
  }

  // ---- how far each is
  const ctx = { team, verifyRecord };
  const seen = new Map();
  const piece = (b) => seen.get(b.id) || seen.set(b.id, pieceOf(root, b, ctx)).get(b.id);
  // the other requirements that stand on the same criteria, and so on the same pass rows
  const sharedBy = (carries, key) => {
    const on = (k) => carries.get(k).flatMap((c) => c.criteria);
    return [...carries.keys()].filter((k) => k !== key && on(k).some((n) => on(key).includes(n)));
  };
  // a story that says it was done, and whose merge no record shows
  const early = (s, x) => (s.status === 'done' && x.far === 'started' ? { ...x, far: 'no record', missing: `${x.missing}, and story ${s.id} says it is done` } : x);
  const piecesOf = (c, key) => {
    const out = []; const cut = [];
    for (const s of c.stories) {
      const carried = s.carries.get(key);
      const about = { story: s.id, file: s.file, shares: sharedBy(s.carries, key) };
      const mine = (carriedBy.get(s) || []).map(({ bead, why }) => ({ ...about, ...early(s, forRequirement(piece(bead), carried, `story ${s.id}`, [why, twin.get(s.file)])) }));
      if (!mine.length) {
        const far = s.status === 'done' ? 'no record' : 'started';
        out.push({ ...about, item: null, points: carried.filter((x) => x.point).map((x) => x.point), at: Object.fromEntries(carried.map((x) => [x.point, far])), far, merge: null, deploy: null, proof: null, missing: shares.get(s) || `no item carries story ${s.id}${s.status === 'done' ? ', which says it is done' : ''}` });
      } else { cut.push(...mine.filter((x) => x.far === 'cut')); out.push(...mine.filter((x) => x.far !== 'cut')); }
    }
    for (const b of c.items) { const m = direct.get(b.id); out.push({ story: null, file: null, shares: sharedBy(m, key), ...forRequirement(piece(b), m.get(key), `item ${b.id}`) }); }
    return { pieces: out, cut };
  };

  const chosen = all.filter((n) => !initiative || n === initiative);
  const result = [];
  for (const name of chosen.filter((n) => plans.has(n))) {
    const p = plans.get(name);
    const requirements = p.reqs.map((r) => {
      const key = `${name}/${r.id}`;
      const c = claims.get(key) || empty();
      const { pieces, cut } = piecesOf(c, key);
      const far = pieces.map((x) => FAR[x.far]);
      const said = p.dropped.get(r.id) || null;
      // the points, where there are several: each with what names it and how far that is
      const points = r.points.length > 1 ? r.points.map((x) => {
        const on = pieces.filter((y) => y.points.includes(x.id)).map((y) => y.at[x.id]);
        return { ...x, answer: !on.length ? 'no story' : on.reduce((a, y) => (FAR[y] < FAR[a] ? y : a), 'proven') };
      }) : null;
      // what else names it, and keeps it from being proven
      const replaced = (s) => c.stories.some((x) => s.by.some((id) => low(id) === low(x.id)));
      const unclear = uniq(c.unclear.map((u) => `${u.file}${u.why ? ` (${u.why})` : ''}`)).sort(byText);
      const doubts = [
        ...c.cut, ...cut.map((x) => `item ${x.item} of story ${x.story} is cut`),
        ...c.gone.filter((s) => !replaced(s)).map((s) => `story ${s.id} names it and is superseded${s.by.length ? `, and no story that replaced it (${s.by.join(', ')}) names it` : ', with no story in its place'}`),
        ...(unclear.length ? [`named by ${unclear.join(', ')}, not in a form that is read`] : []),
        ...(c.maybe.length ? [`named by ${uniq(c.maybe).sort(byText).join(', ')}, which does not say whose requirement it is`] : []),
        ...(r.again ? [`points under it (line ${r.again}) are not read`] : []),
        ...(r.also ? [`it is defined ${r.also.length + 1} times, and which one the work is for is not known`] : []),
      ];
      let answer; let missing = null;
      if (pieces.length) {
        const [least, most] = [Math.min(...far), Math.max(...far)];
        const open = pieces.filter((x) => x.missing).map((x) => x.missing);
        if (least === FAR.proven) answer = (!points || points.every((x) => x.answer === 'proven')) && !doubts.length ? 'proven' : 'in part';
        else if (points && points.some((x) => x.answer === 'proven')) answer = 'in part';
        else answer = least >= FAR.live ? 'live' : most >= FAR.merged ? 'merged' : pieces.some((x) => x.far === 'no record') ? 'no record' : 'started';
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
      if (!answer) { answer = 'nothing'; missing = c.gone.length || c.cut.length || cut.length ? ['no story that stands names it', ...doubts].join('; ') : ['no story names it', ...doubts].join('; '); }
      if (r.lost) { answer = 'not read'; missing = r.lost; }
      // shared pass rows where the shared piece has some, else shared criteria that nothing has passed yet
      const shared = (list) => uniq(list.flatMap((x) => x.shares)).sort((a, b) => byText(a.split('/')[0], b.split('/')[0]) || byId(a.split('/')[1], b.split('/')[1]));
      const rows = (x) => Boolean(x.proof && x.proof.rows.length);
      const sharesProof = shared(pieces.filter(rows));
      const sharesCriteria = shared(pieces.filter((x) => !rows(x))).filter((k) => !sharesProof.includes(k));
      return { key, id: r.id, text: r.text, at: `${p.file}:${r.line}`, answer, missing, pieces: pieces.map(({ at, ...x }) => x), ...(said ? { dropped: said } : {}), ...(points ? { points } : {}), ...(doubts.length ? { doubts } : {}), ...(r.also ? { also: r.also.map((x) => ({ text: x.text, at: `${p.file}:${x.line}` })) } : {}), ...(sharesProof.length ? { sharesProof } : {}), ...(sharesCriteria.length ? { sharesCriteria } : {}), ...(c.passing.length ? { mentioned: uniq(c.passing).sort(byText) } : {}) };
    });
    // F1b beside F1 is a requirement of its own, and by its id a part of F1
    for (const r of requirements.filter((x) => x.answer === 'proven')) {
      const open = requirements.filter((x) => x.id.length === r.id.length + 1 && x.id.startsWith(r.id) && /[a-z]$/.test(x.id) && x.answer !== 'proven').map((x) => `${x.id}, by its id a part of it, is "${x.answer}"`);
      if (open.length) Object.assign(r, { answer: 'in part', missing: open.join('; '), doubts: open });
    }
    result.push({ name, plan: p.file, requirements, totals: count(requirements) });
  }

  // an item closed as done whose requirements have no proof
  const proofs = [];
  for (const b of sorted) {
    const s = linked.get(b.id);
    const keys = uniq([...(s && !s.aside && !['superseded', ...CUT].includes(s.status) ? s.carries.keys() : []), ...(direct.get(b.id) || new Map()).keys()]);
    if (!keys.length) continue;
    proofs.push([b.id, piece(b)]);
    if (low(b.status) !== 'closed' || ['cut', 'proven'].includes(piece(b).far)) continue;
    problems.push({ kind: 'closed', initiative: keys[0].split('/')[0], item: b.id, ids: keys, text: `item ${b.id} is closed as done for ${keys.join(', ')}, with no proof: ${piece(b).missing}` });
  }

  const mine = (x) => !initiative || x.initiative === initiative;
  const line = (x) => [x.initiative || '~', x.file || '', x.text || '', x.why || ''].join('\u0000');
  const told = (list) => [...new Map(list.filter(mine).map((x) => [line(x) + (x.ids || []).join(), x])).entries()].sort((a, b) => byText(a[0], b[0])).map(([, x]) => x);
  const records = hashOf([...sorted.map((b) => ({ ...b, labels: [...(b.labels || [])].sort(byText) })), ...proofs]);
  return { ...commitOf(root), texts: hashOf(texts), records, stories: { from: STORIES, read: here.length }, initiatives: result, totals: count(result.flatMap((i) => i.requirements)), problems: told(problems), notRead: told(notRead), limits: LIMITS };
}

const count = (reqs) => ({ all: reqs.length, ...Object.fromEntries(ANSWERS.map((a) => [a, reqs.filter((r) => r.answer === a).length])) });

module.exports = { trace, namedBy, requirementsOf: P.requirementsOf, droppedOf: P.droppedOf, idsIn, ANSWERS, LIMITS };
