// scripts/lib/trace.js — from each requirement of a product's plans to its proof, by script. Read only: the plans and
// stories in the project folder, the tracker's items with their marks, and the evidence rows. No clock, no network, no
// model: the same files and records give the same answer.
//
// The chain: requirement (a plan's prd.md) -> story (its `requirements:` field) -> item (metadata.story_file) -> merge ->
// deploy -> pass rows that count (evidence.js, as owner-map.js proofOf counts them). A requirement is as far as the piece
// of it that is least far: one checked story of three does not prove it. One the plan writes in several points is proven
// only when each point is named by a story and proven; a story that names it with no point covers none in particular.
// What names a requirement in a form that is not read is listed as not read, and the requirement is then "not read",
// never "nothing".
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const G = require('./gates.js');
const { splitCells, listValue } = require('./plan-docs.js');
const { parseFrontmatter } = require('./compose-brief.js');
const { proofOf } = require('./owner-map.js');

const INITIATIVES = '.delivery/initiatives';
const STORIES = '.delivery/stories';
const ANSWERS = ['proven', 'in part', 'live', 'merged', 'started', 'no record', 'nothing', 'dropped', 'not read'];
// how far one piece of work is
const FAR = { 'no record': 0, started: 0, merged: 1, live: 2, proven: 3 };

const LIMITS = [
  'that a check tests the right thing: a pass row says the story\'s criteria held, not that they are what the requirement asks',
  'whether a story that names a requirement, or a point of one, builds all that its words ask',
  'requirements written only as prose with no id, and points of a requirement that carry no number or letter',
  'work done before the tracker kept merges, deploys and checks: at most "no record", and "nothing" where no story or item tells of it',
];

// ---------- requirement ids ----------

const BASE = '[A-Z]{1,5}-[A-Z]?\\d+[a-z]?|F\\d+[a-z]?';
// an id, or one point of it: FR-1, FR-1.2, FR-1.b
const ONE = `(?:${BASE})(?:\\.(?:\\d+|[a-z])(?![\\w.]?\\w))?`;
// one id, "FR-1–FR-4", "FR-1..4", "FR-1/2/3" or "FR-1.2-4"
const SPAN = `[\`*]*\\b(?:${ONE})\\b[\`*]*(?:(?:\\s?–\\s?|\\.\\.\\.?|-|\\s(?:to|through)\\s)[\`*]*(?:${ONE})\\b[\`*]*|(?:–|\\.\\.\\.?)[\`*]*\\d+\\b[\`*]*|(?<=\\.\\d+)-\\d+\\b|(?:/\\d+\\b)+)?`;
const LEAD = new RegExp(`^(?:${SPAN})(?:\\s*(?:,|/|&|and)\\s*(?:${SPAN}))*`);
// ids of other things in a plan: scenarios, questions, assumptions, decisions, personas, defects, milestones, spikes
const OTHER = /^(?:S|OQ|Q|A|ADR|P|D|U|J|M|H|E|SP)-/;
const prefixOf = (id) => /^(?:F(?=\d)|[A-Z]+)/.exec(id)[0];

// Every id a text names, its spans written out.
function idsIn(text) {
  const out = [];
  for (const [hit] of String(text || '').matchAll(new RegExp(SPAN, 'g'))) {
    const s = hit.replace(/[`*]/g, '');
    const ids = s.match(new RegExp(`\\b(?:${ONE})\\b`, 'g'));
    const first = ids[0];
    const [, stem, n] = /^(.*?)(\d+)[a-z]?$/.exec(first) || [null, null, null];
    out.push(first);
    const rest = s.slice(first.length);
    if (stem === null) { if (ids[1]) out.push(ids[1]); } else if (rest.startsWith('/')) out.push(...rest.slice(1).split('/').map((x) => stem + x));
    else if (rest) {
      const end = ids[1] ? /^(.*?)(\d+)[a-z]?$/.exec(ids[1]) || [null, null, 0] : [null, stem, /\d+/.exec(rest)[0]];
      if (end[1] === stem && +end[2] > +n && +end[2] - +n < 200) for (let i = +n + 1; i < +end[2]; i++) out.push(stem + i);
      out.push(ids[1] || stem + end[2]);
    }
  }
  return [...new Set(out)];
}
// the ids a line begins with, where the line is about them ("FR-3: ..." and not "FR-3's old form")
function leading(text, after) {
  const t = String(text).replace(/^\s*(?:\[[ xX]\]\s*)?/, '');
  const m = LEAD.exec(t);
  return m && after.test(t.slice(m[0].length)) ? idsIn(m[0]) : [];
}
const whole = (text) => { const m = LEAD.exec(String(text).trim()); return Boolean(m) && m[0].length === String(text).trim().length; };

// how the reason of a superseded story begins where the work was already there
const SHIPPED = /^\W*(?:already\s+(?:shipped|delivered|released|built)|shipped|delivered|released)\b/i;
// words that say an item is about the requirements after them
const ASKS = new RegExp(`\\b(?:criteri(?:on|a)|requirements?)\\b:?\\s+${SPAN}(?:\\s*(?:,|/|&|and)\\s*${SPAN})*`, 'gi');

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a, b) => { const [x, y] = [a, b].map((s) => /^(.*?)(\d+)(.*)$/.exec(s) || [s, s, '0', '']); return byText(x[1], y[1]) || +x[2] - +y[2] || byText(x[3], y[3]); };
const uniq = (list) => [...new Set(list)];
const bare = (s) => String(s || '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();

// ---------- the plans ----------

const NOT_DOING = /\b(?:out of scope|not doing|won['’]?t do|dropped)\b|^(?:explicit )?non-goals$/i;
const LABEL = /^\*\*([^*]+?)[:.]?\*\*/;

// The lines of a document that are neither in a code block nor in a comment, each with its section and whether that is
// one of what is not done.
function linesOf(text) {
  const out = [];
  let section = ''; let not = false; let label = false; let fenced = false; let comment = false;
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return; }
    if (!fenced && !comment && /^\s*<!--/.test(line)) comment = true;
    if (comment) { if (line.includes('-->')) comment = false; return; }
    if (fenced) return;
    const h = /^#{1,6}\s+(.*?)\s*$/.exec(line);
    const l = !h && LABEL.exec(line);
    if (h) { section = h[1]; not = NOT_DOING.test(bare(section)); label = false; } else if (l) label = NOT_DOING.test(l[1].trim());
    out.push({ n: i + 1, line, heading: h ? h[1] : null, section, not: not || label });
  });
  return out;
}

// Each table of a document: { head: [lower-cased cells], rows: [{ n, cells, not }] }
function tablesOf(lines) {
  const out = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].line.trim().startsWith('|') || !/^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1].line) || !lines[i + 1].line.includes('-')) continue;
    const t = { head: splitCells(lines[i].line).map((c) => bare(c).toLowerCase()), rows: [] };
    for (i += 2; i < lines.length && lines[i].line.trim().startsWith('|'); i++) t.rows.push({ ...lines[i], cells: splitCells(lines[i].line) });
    out.push(t);
  }
  return out;
}

// The points a requirement's own words are written in: lines numbered or lettered in order ("1. ", "b) ", "(c) "), else
// "(a) ... (b) ..." or "1) ... 2) ..." in its text. A second list that begins again under the same requirement, and one
// numbered i, ii, are not followed, and `again` is the line that says so: such a requirement is never called proven.
const POINT = /^\s*(?:[-*]\s+)?\(?(\d{1,2}|[a-z])[.)]\s+(\S.*)$/;
const ROMAN = /(?:^|[\s(>])ii[.)]\s/;
const rankOf = (m) => (/\d/.test(m) ? +m : m.charCodeAt(0) - 96);
function addPoint(at, l) {
  const m = POINT.exec(l.line);
  if (!m) return;
  const last = at.points[at.points.length - 1];
  const kind = /\d/.test(m[1]);
  if (last ? kind !== last.number : !kind && m[1] !== 'a') return;
  if (last && rankOf(m[1]) <= last.rank) { at.again = at.again || l.n; return; }
  at.points.push({ id: `${at.id}.${m[1]}`, text: bare(m[2]), line: l.n, number: kind, rank: rankOf(m[1]) });
}
function inlinePoints(id, text, line) {
  const marks = uniq([...String(text).matchAll(/(?:^|[\s(>])(\d{1,2}|[a-z])\)|(?:^|>)\s*(\d{1,2})\.\s/g)].map((m) => m[1] || m[2]));
  return ['1 2', 'a b'].includes(marks.slice(0, 2).join(' ')) ? marks.map((m) => ({ id: `${id}.${m}`, text: '', line })) : [];
}
// a requirement's points, those of its parts ("**F1a. ...**") in place of the parts
function pointsOf(q) {
  const own = q.points.length ? q.points : inlinePoints(q.id, q.words, q.line);
  const parts = (q.parts || []).flatMap((x) => { const mine = x.points.length ? x.points : inlinePoints(x.id, x.words, x.line); return mine.length > 1 ? mine : [{ id: x.id, text: x.text, line: x.line }]; });
  return [...own, ...parts].map(({ id, text, line }) => ({ id, text, line }));
}

// The requirements a prd.md defines, in the three forms plans use:
//   a table whose first two columns are ID and Requirement; a list line "- `FR-1` — text"; a heading "### F1. Title"
// -> { reqs: [{ id, text, line, points: [{ id, text, line }], again? }], twice: [{ id, lines }],
//      parts: Map part id -> its requirement, unread: [{ line, why }] }
function requirementsOf(text) {
  const lines = linesOf(text);
  const forms = { table: [], heading: [], list: [] };
  const parts = new Map(); const unread = [];
  for (const t of tablesOf(lines)) {
    if (!/^(?:id|#|fr|nfr|requirement id)$/.test(t.head[0]) || !/^requirements?$/.test(t.head[1] || '')) continue;
    for (const r of t.rows) {
      const id = bare(r.cells[0]);
      if (new RegExp(`^(?:${BASE})$`).test(id)) forms.table.push({ id, text: bare(r.cells[1]), line: r.n, words: r.cells[1], points: [] });
      else unread.push({ line: r.n, why: `a row of a requirements table whose first cell is no requirement id: "${id.slice(0, 40)}"` });
    }
  }
  let under = null; // the requirement whose heading stands above, with its level
  let entry = null; // the list line above, while its indented lines last
  for (const l of lines) {
    if (l.heading !== null) {
      entry = null;
      const level = /^#+/.exec(l.line)[0].length;
      const m = new RegExp(`^[\`*]*(${BASE})[\`*]*\\s*(?:[.:]|—|–)\\s*(.*)$`).exec(l.heading);
      if (m && !OTHER.test(m[1]) && !l.not) { under = { id: m[1], text: bare(m[2]), line: l.n, level, words: m[2], points: [], parts: [] }; forms.heading.push(under); } else if (under && level <= under.level) under = null;
      continue;
    }
    if (under) {
      const part = new RegExp(`^\\*\\*(${under.id}[a-z])\\b[.:]?\\s*([^*]*)`).exec(l.line);
      if (part) { under.parts.push({ id: part[1], text: bare(part[2]), line: l.n, words: '', points: [] }); parts.set(part[1], under.id); }
      const at = under.parts[under.parts.length - 1] || under;
      at.words += `\n${l.line}`;
      addPoint(at, l);
    }
    if (entry && /^\s+\S/.test(l.line)) { entry.words += `\n${l.line}`; addPoint(entry, l); } else if (l.line.trim()) entry = null;
    if (l.not || /assumption|open question|spike/i.test(l.section)) continue;
    const b = new RegExp(`^\\s*[-*]\\s+[\`*]*(${BASE})[\`*]*\\s*(?:—|–|-|:)\\s+(.*)$`).exec(l.line);
    if (b && !OTHER.test(b[1])) { entry = { id: b[1], text: bare(b[2]), line: l.n, words: b[2], points: [] }; forms.list.push(entry); }
  }
  // The table is the list of requirements where a plan has one, and scenarios repeat its ids. Twice is twice in one form.
  const reqs = new Map(); const twice = [];
  for (const list of [forms.table, forms.heading, forms.list]) {
    const seen = new Map();
    for (const r of list) seen.set(r.id, [...(seen.get(r.id) || []), r]);
    for (const [id, all] of seen) {
      if (all.length > 1) twice.push({ id, lines: all.map((r) => r.line) });
      for (const q of all) {
        const points = pointsOf(q);
        const again = q.again || (q.parts || []).map((x) => x.again).find(Boolean) || ([q, ...(q.parts || [])].some((x) => ROMAN.test(x.words)) ? q.line : null);
        const kept = reqs.get(id) || reqs.set(id, { id, text: q.text, line: q.line, points: [] }).get(id);
        // where the plan writes it twice, the form that has the more points says what they are
        if (points.length > kept.points.length) kept.points = points;
        if (again) kept.again = again;
      }
    }
  }
  return { reqs: [...reqs.values()].sort((a, b) => byId(a.id, b.id)), twice, parts, unread };
}

// What the plan itself says is not done: a line of such a section that begins with the ids, or a table row whose first
// cell is only ids. A table that asks for the owner's record drops nothing without one.
function droppedOf(file, text) {
  const dropped = new Map(); const unread = [];
  const lines = linesOf(text);
  for (const l of lines) {
    if (!l.not || l.heading !== null || l.line.trim().startsWith('|') || !idsIn(l.line).length) continue;
    const ids = leading(l.line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ''), /^\s*(?:$|[—–:.,(-])/);
    ids.forEach((id) => { if (!dropped.has(id)) dropped.set(id, `${file}:${l.n}`); });
    if (!ids.length) unread.push({ line: l.n, ids: idsIn(l.line), why: 'a line of what is not done names it in passing, so it drops nothing' });
  }
  for (const t of tablesOf(lines)) {
    const rec = t.head.findIndex((h) => /owner['’]s record/.test(h));
    for (const r of t.rows) {
      if (!r.not || !whole(r.cells[0])) continue;
      const ids = idsIn(r.cells[0]);
      if (rec >= 0 && !/\b(?:dec|ans)-[\w-]+/.test(r.cells[rec] || '')) unread.push({ line: r.n, ids, why: 'proposed as not done, with no owner\'s record, so it is not dropped' });
      else ids.forEach((id) => { if (!dropped.has(id)) dropped.set(id, `${file}:${r.n}`); });
    }
  }
  return { dropped, unread };
}

// ---------- what a story names ----------

// { field: ids of the `requirements:` field, tags: ids its criteria carry, odd: [what the field holds and is not read],
//   told: the field is there and says what the story names, an empty list included, asked: its criteria's words, text: the
//   story's words without what it leaves out }
function namedBy(text) {
  const raw = String(text).replace(/^<!--[\s\S]*?-->\s*/, '');
  const { meta, body } = parseFrontmatter(raw);
  const front = raw.slice(0, raw.length - body.length).split(/\r?\n/);
  const at = front.findIndex((l) => /^requirements:/.test(l));
  let values = listValue(meta.requirements);
  // the same list written one to a line
  if (at >= 0 && !values.length) for (let i = at + 1; i < front.length && /^\s*-\s+\S/.test(front[i]); i++) values.push(...listValue(front[i].replace(/^\s*-\s+/, '')));
  // the same field written in the body
  const line = /^[\s>*_-]*Requirements?(?:\s+covered)?[*_]*:[*_]*[ \t]+(\S.*)$/im.exec(body);
  if (!values.length && line) values = line[1].split(',').map((x) => x.trim().replace(/\.$/, ''));
  const field = []; const odd = [];
  for (const v of values) {
    const [, where, id] = /^(?:([a-z0-9][a-z0-9-]*)\/)?(.*)$/.exec(v);
    if (whole(id) && !OTHER.test(bare(id))) field.push(...idsIn(id).map((x) => (where ? `${where}/${x}` : x)));
    else odd.push(v);
  }
  const tags = []; const asked = [];
  const carried = new Map(); // criterion -> the ids it carries
  for (const c of G.parseStory(raw).criteria) {
    asked.push(c.text);
    const from = tags.length;
    tags.push(...leading(c.text, /^(?!['’])/));
    const end = new RegExp(`[.!?)]\\s*((?:\`(?:${ONE})\`[,\\s]*)+)\\.?$`).exec(c.text);
    if (end) tags.push(...idsIn(end[1]));
    carried.set(c.n, tags.slice(from));
  }
  let out = false;
  const kept = body.split('\n').filter((l) => { if (/^##\s/.test(l)) out = NOT_DOING.test(l); return !out; }).join('\n');
  return { meta, field: uniq(field), tags: uniq(tags), carried, odd, told: !odd.length && (values.length > 0 || String(meta.requirements || '').startsWith('[')), asked: asked.join('\n'), text: kept };
}

function storiesOf(root, initiatives, unread) {
  const dirs = [{ dir: STORIES, own: null }, ...initiatives.map((i) => ({ dir: `${INITIATIVES}/${i}/stories`, own: i }))];
  const out = [];
  for (const { dir, own } of dirs) {
    for (const name of namesIn(path.join(root, dir)).filter((f) => f.endsWith('.md') && !/^(?:readme|index)\.md$/i.test(f))) {
      const file = `${dir}/${name}`;
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      const s = namedBy(text);
      if (!s.meta.id) { unread.push({ initiative: own, file, why: 'a story with no id in its frontmatter' }); continue; }
      const id = String(s.meta.id);
      const epic = listValue(s.meta.epic)[0] || '';
      const initiative = own || (initiatives.includes(epic) ? epic : initiatives.filter((i) => id.startsWith(`${i}-`)).sort((a, b) => b.length - a.length)[0]) || null;
      out.push({ ...s, id, file, name, initiative, status: listValue(s.meta.status)[0] || '', bead: listValue(s.meta.bead)[0] || null });
    }
  }
  return out;
}

function namesIn(dir) { try { return fs.readdirSync(dir).sort(byText); } catch (err) { if (err.code === 'ENOENT') return []; throw err; } }
const readIf = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };

// ---------- one piece of work ----------

// How far an item is, and the link that is missing next. state 'cut' counts for nothing.
function pieceOf(root, bead, ctx) {
  const m = bead.metadata || {};
  const state = G.stateOf(bead);
  const p = { item: bead.id, status: bead.status, merge: null, deploy: null, proof: null, missing: null };
  if (state === 'cut') return { ...p, far: 'cut' };
  if (m.merged_sha || m.merged_pr || m.merged_at) p.merge = { commit: m.merged_sha || null, pr: m.merged_pr ? String(m.merged_pr) : null };
  if (m.deployed_sha) p.deploy = { commit: m.deployed_sha };
  const pr = m.merged_pr || (bead.status === 'closed' && m.pr);
  if (!state && pr) return { ...p, far: 'no record', missing: `item ${bead.id} names pull request ${pr} and has no merge recorded${G.unrecorded(bead) ? ` (${G.unrecorded(bead)})` : ''}` };
  if (!state) return { ...p, far: 'started', missing: `item ${bead.id} has no merge recorded${G.unrecorded(bead) ? ` (${G.unrecorded(bead)})` : ''}` };
  if (state === 'merged') return { ...p, far: 'merged', missing: `item ${bead.id} is merged and has no deploy recorded` };
  const c = proofOf(root, bead, ctx);
  p.proof = { rows: c.rows.map((x) => x.id), passed: c.passed || 0, waived: c.waived || 0, total: c.total };
  if (state === 'deployed') return { ...p, far: 'live', missing: `item ${bead.id} is live and not marked checked${c.why ? ` (${c.why})` : ''}` };
  if (c.unknown || !c.passed || c.passed + c.waived !== c.total) return { ...p, far: 'live', missing: `item ${bead.id} is marked checked, and no pass rows here count for it: ${c.why || (c.waived ? 'every criterion was waived' : 'it states no criteria')}` };
  if (Date.parse(m.merged_at) > Date.parse(m.deployed_at)) p.waits = 'a later change of this item is merged and not deployed';
  return { ...p, far: 'proven' };
}

// ---------- the whole trace ----------

function digest(root, beads) {
  const flat = (v) => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' ? Object.keys(v).sort(byText).map((k) => [k, flat(v[k])]) : v);
  const h = crypto.createHash('sha1');
  for (const b of [...beads].sort((x, y) => byText(x.id, y.id))) {
    h.update(JSON.stringify(flat([b.id, b.status, [...(b.labels || [])].sort(byText), b.metadata || {}, b.title, b.description, b.notes])));
    if ((b.metadata || {}).evidence_head) h.update(readIf(G.evidenceFile(root, b.id)) || 'no rows here');
  }
  return h.digest('hex').slice(0, 12);
}
function commitOf(root) {
  // no lock taken: a reader changes nothing, git's own index included
  const git = (...a) => spawnSync('git', ['--no-optional-locks', '-C', root, ...a], { encoding: 'utf8', timeout: 20000 });
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0) return { commit: null, changed: [] };
  return { commit: head.stdout.trim(), changed: git('status', '--porcelain', '--untracked-files=all', '--', INITIATIVES, STORIES).stdout.split('\n').filter(Boolean).map((l) => l.slice(3)).sort(byText) };
}

// trace(root, { beads, team, verifyRecord, initiative }) -> the answer for every requirement, the problems and what was
// not read. beads: every item of the tracker (lib/bd.js list({ all: true })).
function trace(root, { beads, team = null, verifyRecord, initiative = null } = {}) {
  if (!Array.isArray(beads)) throw new Error('the tracker did not answer, so nothing is said of any requirement');
  const all = namesIn(path.join(root, INITIATIVES)).filter((d) => fs.statSync(path.join(root, INITIATIVES, d)).isDirectory());
  if (initiative && !all.includes(initiative)) throw new Error(`no initiative ${initiative} (there are: ${all.join(', ') || 'none'})`);
  const notRead = []; const problems = []; const plans = new Map();
  for (const name of all) {
    const file = `${INITIATIVES}/${name}/prd.md`;
    const text = readIf(path.join(root, file));
    if (text === null) { notRead.push({ initiative: name, file: `${INITIATIVES}/${name}`, why: 'the initiative has no prd.md, so it has no requirements to follow' }); continue; }
    const p = { file, ...requirementsOf(text), dropped: new Map() };
    p.ids = new Set(p.reqs.map((r) => r.id));
    p.prefixes = new Set(['FR', 'NFR', ...p.reqs.map((r) => prefixOf(r.id))]);
    p.pointOf = new Map(p.reqs.flatMap((q) => q.points.map((x) => [x.id, q.id])));
    if (!p.reqs.length) notRead.push({ initiative: name, file, why: 'no requirement in a form that is read (a table ID | Requirement, a list line "- FR-1 — text", a heading "### F1. Title")' });
    p.unread.forEach((u) => notRead.push({ initiative: name, file: `${file}:${u.line}`, why: u.why }));
    for (const q of p.reqs.filter((x) => x.again)) notRead.push({ initiative: name, file: `${file}:${q.again}`, ids: [q.id], why: `a list of points under ${q.id} that is not followed (a second one, or one numbered i, ii): ${q.id} is never called proven` });
    for (const t of p.twice) problems.push({ kind: 'duplicate', initiative: name, id: t.id, text: `${name}/${t.id} is defined more than once in ${file} (lines ${t.lines.join(', ')})` });
    for (const doc of ['prd.md', 'prioritization.md', 'roadmap.md']) {
      const d = readIf(path.join(root, INITIATIVES, name, doc));
      if (d === null) continue;
      const got = droppedOf(`${INITIATIVES}/${name}/${doc}`, d);
      for (const [id, at] of got.dropped) {
        if (!p.dropped.has(id)) p.dropped.set(id, at);
        if (p.pointOf.has(id) && !p.ids.has(id)) notRead.push({ initiative: name, file: at, ids: [id], why: 'the plan leaves out one point; the requirement keeps it, and is in part until the plan takes the point away' });
      }
      for (const u of got.unread) { const ids = u.ids.filter((i) => p.ids.has(i)); if (ids.length) notRead.push({ initiative: name, file: `${INITIATIVES}/${name}/${doc}:${u.line}`, ids, why: u.why }); }
    }
    plans.set(name, p);
  }

  const claims = new Map(); // "initiative/id" -> { stories, items, gone, unclear, passing }
  const slot = (key) => claims.get(key) || claims.set(key, { stories: [], items: [], gone: [], unclear: [], passing: [] }).get(key);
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
  const by = new Map(); // "story file or item id" -> { key: { points, criteria that carry it } }
  const criteriaOf = new Map(); // story file -> the numbers of its criteria (an item's names all come from its criteria)
  const note = (who, { key, point }, criterion) => {
    const mine = by.get(who) || by.set(who, {}).get(who);
    const e = mine[key] = mine[key] || { points: [], criteria: [] };
    if (point && !e.points.includes(point)) e.points.push(point);
    if (criterion && !e.criteria.includes(criterion)) e.criteria.push(criterion);
  };

  const stories = storiesOf(root, all, notRead);
  const items = new Map(beads.map((b) => [b.id, b]));
  const byStory = new Map();
  const names = new Map(stories.flatMap((s) => [[s.name, s], [s.id, s]]));
  const linked = new Map(); // item id -> its story
  for (const b of [...beads].sort((x, y) => byText(x.id, y.id))) {
    const m = b.metadata || {};
    if (m.reality_check_for) continue;
    const s = [m.story_file, m.story, m.doc_id].map((k) => k && names.get(String(k))).find(Boolean);
    if (s) { byStory.set(s, [...(byStory.get(s) || []), b]); linked.set(b.id, s); } else if (m.story_file && G.stateOf(b) !== 'cut') notRead.push({ initiative: null, file: `item ${b.id}`, why: `it names the story file ${m.story_file}, which is not there` });
  }
  for (const s of stories) {
    if (!byStory.has(s) && s.bead && items.has(s.bead)) { byStory.set(s, [items.get(s.bead)]); if (!linked.has(s.bead)) linked.set(s.bead, s); }
    const over = s.status === 'superseded';
    if (s.odd.length) notRead.push({ kind: 'label', initiative: s.initiative, file: s.file, why: `requirements: ${s.odd.join(', ')} (no requirement id${s.odd.some((o) => items.has(o) || beads.some((b) => b.id.endsWith(`-${o}`))) ? ': the id of an item' : ''})` });
    if (!s.initiative) { if (s.field.length) notRead.push({ initiative: null, file: s.file, ids: s.field, why: 'its epic names no initiative, so whose requirements these are is not known' }); continue; }
    s.keys = [];
    for (const [as, given] of [['field', s.field], ['tags', s.tags]]) for (const v of given) {
      const [init, id] = v.includes('/') ? v.split('/') : [s.initiative, v];
      const name = nameOf(init, id);
      const key = name && name.key;
      if (key && as === 'field') note(s.file, name);
      if (key) { if (!s.keys.includes(key)) { s.keys.push(key); slot(key)[over ? 'gone' : 'stories'].push(s); } continue; }
      const p = plans.get(init);
      const known = (p ? p.prefixes : new Set(['FR', 'NFR'])).has(prefixOf(id));
      // a criterion may begin with an id of something else
      if (as === 'tags' && !known) continue;
      const pointed = p && p.ids.has(id.replace(/\.\w+$/, ''));
      const why = p ? `${p.file} has no such ${pointed ? 'point' : 'requirement'}` : `the initiative ${init} has no plan with requirements`;
      if (known && !over) { if (!problems.some((x) => x.kind === 'missing' && x.story === s.file && x.id === id)) problems.push({ kind: 'missing', initiative: s.initiative, id, story: s.file, text: `${s.file} names ${init}/${id}, and ${why}` }); } else notRead.push({ ...(over ? {} : { kind: 'label' }), initiative: s.initiative, file: s.file, ids: [id], why: `it names ${id}, and ${why}${over ? ' (the story is superseded)' : ''}` });
    }
    if (over) continue;
    criteriaOf.set(s.file, [...s.carried.keys()]);
    for (const [n, ids] of s.carried) for (const id of ids) { const name = nameOf(s.initiative, id); if (name) note(s.file, name, n); }
    // elsewhere in its text: in passing, where the field says what the story names; else a name that is not read
    const criteria = new Set(s.field.length ? [] : idsIn(s.asked));
    for (const id of idsIn(s.text)) { const key = keyOf(s.initiative, id); if (key && !s.keys.includes(key)) slot(key)[s.told && !criteria.has(id) ? 'passing' : 'unclear'].push(s.file); }
  }
  // an item with no story of its own: its criteria may begin with the requirement they stand for
  const initiativeOf = (b, depth = 0) => {
    const own = G.initiativeOf(b) || (b.metadata || {}).initiative;
    if (own && all.includes(own)) return own;
    return b.parent && depth < 12 && items.has(b.parent) ? initiativeOf(items.get(b.parent), depth + 1) : null;
  };
  const direct = new Map();
  for (const b of [...beads].sort((x, y) => byText(x.id, y.id))) {
    if ((b.metadata || {}).reality_check_for || G.stateOf(b) === 'cut') continue;
    const s = linked.get(b.id);
    if (s && s.status !== 'superseded') continue;
    const words = [b.title, b.description, b.notes].filter(Boolean).join('\n');
    const init = initiativeOf(b);
    const own = G.storyFromBead(b);
    // its criteria, and "criteria FR-1..FR-4", stand for a requirement in a form that is not read; the rest is in passing
    const asked = new Set(idsIn([...(own ? own.criteria.map((c) => c.text) : []), ...(words.match(ASKS) || [])].join('\n')));
    for (const c of own && init ? own.criteria : []) for (const id of c.text.split(/;\s+|\.\s+(?=[A-Z])/).flatMap((x) => leading(x.replace(/^and\s+/, ''), /^(?!['’])/))) {
      const name = nameOf(init, id);
      if (!name) continue;
      note(b.id, name, c.n);
      if (!(direct.get(b.id) || []).includes(name.key)) { slot(name.key).items.push(b); direct.set(b.id, [...(direct.get(b.id) || []), name.key]); }
    }
    for (const id of idsIn(words)) {
      const where = init ? [init] : [...plans.keys()].filter((n) => keyOf(n, id));
      if (!init && where.length > 1 && asked.has(id)) { notRead.push({ initiative: null, file: `item ${b.id}`, ids: [id], why: `it writes ${id} and names no initiative; ${where.join(', ')} each have one` }); continue; }
      const key = where.length === 1 ? keyOf(where[0], id) : null;
      if (key && !(direct.get(b.id) || []).includes(key)) slot(key)[asked.has(id) ? 'unclear' : 'passing'].push(`item ${b.id}`);
    }
  }

  const ctx = { team, verifyRecord };
  const seen = new Map();
  const piece = (b) => seen.get(b.id) || seen.set(b.id, pieceOf(root, b, ctx)).get(b.id);
  // The other requirements that stand on the same criteria, and so on the same pass rows. One that no criterion carries
  // stands on the criteria that carry no id, or on all of them where each carries one.
  const sharedBy = (who, key) => {
    const mine = by.get(who);
    const every = criteriaOf.get(who) || [];
    const free = every.filter((n) => !Object.values(mine).some((e) => e.criteria.includes(n)));
    const on = (k) => (mine[k].criteria.length ? mine[k].criteria : free.length ? free : every);
    return Object.keys(mine).filter((k) => k !== key && on(k).some((n) => on(key).includes(n)));
  };
  // a story that says it was done, and whose merge no record shows
  const early = (s, x) => (s.status === 'done' && x.far === 'started' ? { ...x, far: 'no record', missing: `${x.missing}, and story ${s.id} says it is done` } : x);
  const piecesOf = (c, key) => {
    const out = []; const cut = [];
    for (const s of c.stories) {
      const about = { points: by.get(s.file)[key].points, shares: sharedBy(s.file, key) };
      const mine = (byStory.get(s) || []).map((b) => ({ story: s.id, file: s.file, ...about, ...early(s, piece(b)) }));
      if (!mine.length) out.push({ story: s.id, file: s.file, ...about, item: null, far: s.status === 'done' ? 'no record' : 'started', merge: null, deploy: null, proof: null, missing: `no item carries story ${s.id}${s.status === 'done' ? ', which says it is done' : ''}` });
      else { cut.push(...mine.filter((x) => x.far === 'cut')); out.push(...mine.filter((x) => x.far !== 'cut')); }
    }
    for (const b of c.items) out.push({ story: null, file: null, points: by.get(b.id)[key].points, shares: sharedBy(b.id, key), ...piece(b) });
    return { pieces: out, cut };
  };

  const chosen = all.filter((n) => !initiative || n === initiative);
  const result = [];
  for (const name of chosen.filter((n) => plans.has(n))) {
    const p = plans.get(name);
    const requirements = p.reqs.map((r) => {
      const key = `${name}/${r.id}`;
      const c = claims.get(key) || { stories: [], items: [], gone: [], unclear: [], passing: [] };
      const { pieces, cut } = piecesOf(c, key);
      const far = pieces.map((x) => FAR[x.far]);
      const said = p.dropped.get(r.id) || null;
      // the points, where there are several: each with what names it and how far that is
      const points = r.points.length > 1 ? r.points.map((x) => {
        const on = pieces.filter((y) => y.points.includes(x.id));
        return { ...x, answer: !on.length ? 'no story' : on.reduce((a, y) => (FAR[y.far] < FAR[a] ? y.far : a), 'proven') };
      }) : null;
      let answer; let missing = null;
      if (pieces.length) {
        const [least, most] = [Math.min(...far), Math.max(...far)];
        const open = pieces.filter((x) => x.missing).map((x) => x.missing);
        if (least === FAR.proven) answer = (!points || points.every((x) => x.answer === 'proven')) && !r.again ? 'proven' : 'in part';
        else if (points && points.some((x) => x.answer === 'proven')) answer = 'in part';
        else answer = least >= FAR.live ? 'live' : most >= FAR.merged ? 'merged' : pieces.some((x) => x.far === 'no record') ? 'no record' : 'started';
        if (points && answer !== 'proven') {
          const none = points.filter((x) => x.answer === 'no story').map((x) => x.id);
          const vague = pieces.filter((x) => !x.points.length).map((x) => x.story || x.item);
          if (none.length) open.push(`points with no story: ${none.join(', ')}${vague.length ? ` (${uniq(vague).join(', ')} ${uniq(vague).length > 1 ? 'name' : 'names'} ${r.id} and no point of it)` : ''}`);
        }
        if (r.again && answer === 'in part') open.push(`a list of points under it (line ${r.again}) is not followed`);
        missing = answer === 'proven' ? null : open.join('; ');
      }
      if (said && (!answer || answer === 'started')) { answer = 'dropped'; missing = null; }
      // superseded as shipped earlier, or an item of a superseded story with a pull request: built, and no record says how
      const before = [...c.gone.filter((s) => SHIPPED.test(String(s.meta.superseded_reason || ''))).map((s) => `story ${s.id} is superseded as shipped earlier`),
        ...c.gone.flatMap((s) => (byStory.get(s) || []).filter((b) => (b.metadata || {}).merged_pr && G.stateOf(b) !== 'cut').map((b) => `item ${b.id} of superseded story ${s.id} names pull request ${b.metadata.merged_pr}`))];
      if (before.length && (!answer || answer === 'started')) { missing = [missing, ...before].filter(Boolean).join('; '); answer = 'no record'; }
      const lost = [...c.gone.map((s) => `story ${s.id} names it and is superseded`), ...cut.map((x) => `item ${x.item} of story ${x.story} is cut`)];
      if (!answer && c.unclear.length) { answer = 'not read'; missing = `named by ${uniq(c.unclear).sort(byText).join(', ')}, not in a form that is read`; }
      if (!answer) { answer = 'nothing'; missing = 'no story names it'; }
      if (lost.length && ['nothing', 'not read'].includes(answer)) missing = [answer === 'nothing' ? 'no story that stands names it' : missing, ...lost].join('; ');
      // shared pass rows where the shared piece has some, else shared criteria that nothing has passed yet
      const shared = (list) => uniq(list.flatMap((x) => x.shares)).sort((a, b) => byText(a.split('/')[0], b.split('/')[0]) || byId(a.split('/')[1], b.split('/')[1]));
      const rows = (x) => Boolean(x.proof && x.proof.rows.length);
      const sharesProof = shared(pieces.filter(rows));
      const sharesCriteria = shared(pieces.filter((x) => !rows(x))).filter((k) => !sharesProof.includes(k));
      return { key, id: r.id, text: r.text, at: `${p.file}:${r.line}`, answer, missing, pieces, ...(said ? { dropped: said } : {}), ...(points ? { points } : {}), ...(r.again ? { again: r.again } : {}), ...(sharesProof.length ? { sharesProof } : {}), ...(sharesCriteria.length ? { sharesCriteria } : {}), ...(c.passing.length ? { mentioned: uniq(c.passing).sort(byText) } : {}) };
    });
    result.push({ name, plan: p.file, requirements, totals: count(requirements) });
  }

  // an item closed as done whose requirements have no proof
  for (const b of [...beads].sort((x, y) => byText(x.id, y.id))) {
    const s = linked.get(b.id);
    const keys = uniq([...(s && s.status !== 'superseded' && s.keys ? s.keys : []), ...(direct.get(b.id) || [])]);
    if (b.status !== 'closed' || !keys.length || ['cut', 'proven'].includes(piece(b).far)) continue;
    problems.push({ kind: 'closed', initiative: keys[0].split('/')[0], item: b.id, ids: keys, text: `item ${b.id} is closed as done for ${keys.join(', ')}, with no proof: ${piece(b).missing}` });
  }

  const mine = (x) => !initiative || x.initiative === initiative;
  const line = (x) => [x.initiative || '~', x.file || '', x.text || '', x.why || ''].join('\u0000');
  const sorted = (list) => [...new Map(list.filter(mine).map((x) => [line(x) + (x.ids || []).join(), x])).entries()].sort((a, b) => byText(a[0], b[0])).map(([, x]) => x);
  return { ...commitOf(root), records: digest(root, beads), initiatives: result, totals: count(result.flatMap((i) => i.requirements)), problems: sorted(problems), notRead: sorted(notRead), limits: LIMITS };
}

const count = (reqs) => ({ all: reqs.length, ...Object.fromEntries(ANSWERS.map((a) => [a, reqs.filter((r) => r.answer === a).length])) });

// The link from a merge to the capability its files belong to, for whoever has such a list. lookup({ item, commit, pr })
// answers the names of the capabilities, or nothing where it does not know. -> the trace with `capabilities` on each
// merged piece: a list, or null where the lookup did not know; the answers are not changed by it.
function withCapabilities(traced, lookup) {
  const add = (x) => { if (!x.merge) return x; const got = lookup({ item: x.item, commit: x.merge.commit, pr: x.merge.pr }); return { ...x, capabilities: Array.isArray(got) ? uniq(got).sort(byText) : null }; };
  return { ...traced, initiatives: traced.initiatives.map((i) => ({ ...i, requirements: i.requirements.map((r) => ({ ...r, pieces: r.pieces.map(add) })) })) };
}

module.exports = { trace, withCapabilities, requirementsOf, droppedOf, namedBy, idsIn, ANSWERS, LIMITS };
