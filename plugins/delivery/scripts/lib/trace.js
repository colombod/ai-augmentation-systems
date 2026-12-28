// scripts/lib/trace.js — from each requirement of a product's plans to its proof, by script. Read only: the plans and
// stories in the project folder, the tracker's items with their marks, and the evidence rows. No clock, no network, no
// model: the same files and records give the same answer.
//
// The chain: requirement (a plan's prd.md) -> story (its `requirements:` field) -> item (metadata.story_file) -> merge ->
// deploy -> pass rows that count (evidence.js, as owner-map.js proofOf counts them). A requirement is as far as the piece
// of it that is least far: one checked story of three does not prove it. What names a requirement in a form that is not
// read is listed as not read, and the requirement is then "not read", never "nothing".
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
const ANSWERS = ['proven', 'live', 'merged', 'started', 'nothing', 'dropped', 'not read'];
// how far one piece of work is
const FAR = { started: 0, merged: 1, live: 2, proven: 3 };

const LIMITS = [
  'that a check tests the right thing: a pass row says the story\'s criteria held, not that they are what the requirement asks',
  'whether the stories that name a requirement cover all of it: a story names the requirement, not which part of it it builds',
  'requirements written only as prose, with no id of their own',
  'work done before the tracker kept merges, deploys and checks: it has no record, so it is never shown as delivered',
];

// ---------- requirement ids ----------

const ONE = '[A-Z]{1,5}-[A-Z]?\\d+[a-z]?|F\\d+[a-z]?';
// one id, "FR-1–FR-4", "FR-1..4" or "FR-1/2/3"
const SPAN = `[\`*]*\\b(?:${ONE})\\b[\`*]*(?:(?:\\s?–\\s?|\\.\\.\\.?|-|\\s(?:to|through)\\s)[\`*]*(?:${ONE})\\b[\`*]*|(?:–|\\.\\.\\.?)[\`*]*\\d+\\b[\`*]*|(?:/\\d+\\b)+)?`;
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
    const [, stem, n] = /^(.*?)(\d+)[a-z]?$/.exec(first);
    out.push(first);
    const rest = s.slice(first.length);
    if (rest.startsWith('/')) out.push(...rest.slice(1).split('/').map((x) => stem + x));
    else if (rest) {
      const end = ids[1] ? /^(.*?)(\d+)[a-z]?$/.exec(ids[1]) : [null, stem, /\d+/.exec(rest)[0]];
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

// The requirements a prd.md defines, in the three forms plans use:
//   a table whose first two columns are ID and Requirement; a list line "- `FR-1` — text"; a heading "### F1. Title"
// -> { reqs: [{ id, text, line, points? }], twice: [{ id, lines }], parts: [{ id, of, line }], unread: [{ line, why }] }
function requirementsOf(text) {
  const lines = linesOf(text);
  const forms = { table: [], heading: [], list: [] };
  const parts = []; const unread = [];
  for (const t of tablesOf(lines)) {
    if (!/^(?:id|#|fr|nfr|requirement id)$/.test(t.head[0]) || !/^requirements?$/.test(t.head[1] || '')) continue;
    for (const r of t.rows) {
      const id = bare(r.cells[0]);
      if (new RegExp(`^(?:${ONE})$`).test(id)) forms.table.push({ id, text: bare(r.cells[1]), line: r.n });
      else unread.push({ line: r.n, why: `a row of a requirements table whose first cell is no requirement id: "${id.slice(0, 40)}"` });
    }
  }
  let under = null;
  for (const l of lines) {
    if (l.heading !== null) {
      const m = new RegExp(`^[\`*]*(${ONE})[\`*]*\\s*(?:[.:]|—|–)\\s*(.*)$`).exec(l.heading);
      under = m && !OTHER.test(m[1]) && !l.not ? { id: m[1], text: bare(m[2]), line: l.n, points: 0 } : null;
      if (under) forms.heading.push(under);
      continue;
    }
    if (under && /^\d+[.)]\s/.test(l.line)) under.points += 1;
    const part = under && new RegExp(`^\\*\\*(${under.id}[a-z])\\b`).exec(l.line);
    if (part) parts.push({ id: part[1], of: under.id, line: l.n });
    if (l.not || /assumption|open question|spike/i.test(l.section)) continue;
    const b = new RegExp(`^\\s*[-*]\\s+[\`*]*(${ONE})[\`*]*\\s*(?:—|–|-|:)\\s+(.*)$`).exec(l.line);
    if (b && !OTHER.test(b[1])) forms.list.push({ id: b[1], text: bare(b[2]), line: l.n });
  }
  // The table is the list of requirements where a plan has one, and scenarios repeat its ids. Twice is twice in one form.
  const reqs = new Map(); const twice = [];
  for (const list of [forms.table, forms.heading, forms.list]) {
    const seen = new Map();
    for (const r of list) seen.set(r.id, [...(seen.get(r.id) || []), r]);
    for (const [id, all] of seen) {
      if (all.length > 1) twice.push({ id, lines: all.map((r) => r.line) });
      if (!reqs.has(id)) reqs.set(id, all[0]);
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
  for (const c of G.parseStory(raw).criteria) {
    asked.push(c.text);
    tags.push(...leading(c.text, /^(?!['’])/));
    const end = new RegExp(`[.!?)]\\s*((?:\`(?:${ONE})\`[,\\s]*)+)\\.?$`).exec(c.text);
    if (end) tags.push(...idsIn(end[1]));
  }
  let out = false;
  const kept = body.split('\n').filter((l) => { if (/^##\s/.test(l)) out = NOT_DOING.test(l); return !out; }).join('\n');
  return { meta, field: uniq(field), tags: uniq(tags), odd, told: !odd.length && (values.length > 0 || String(meta.requirements || '').startsWith('[')), asked: asked.join('\n'), text: kept };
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
  if (!state) return { ...p, far: 'started', missing: `item ${bead.id} has no merge recorded${G.unrecorded(bead) ? ` (${G.unrecorded(bead)})` : ''}` };
  if (state === 'merged') return { ...p, far: 'merged', missing: `item ${bead.id} is merged and has no deploy recorded` };
  const c = proofOf(root, bead, ctx);
  p.proof = { rows: c.rows, passed: c.passed || 0, waived: c.waived || 0, total: c.total };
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
    p.partOf = new Map(p.parts.filter((x) => !p.ids.has(x.id)).map((x) => [x.id, x.of]));
    if (!p.reqs.length) notRead.push({ initiative: name, file, why: 'no requirement in a form that is read (a table ID | Requirement, a list line "- FR-1 — text", a heading "### F1. Title")' });
    p.unread.forEach((u) => notRead.push({ initiative: name, file: `${file}:${u.line}`, why: u.why }));
    for (const x of p.parts) notRead.push({ initiative: name, file: `${file}:${x.line}`, ids: [x.id], why: `${x.id} is a part inside ${x.of} and is followed as ${x.of}` });
    for (const t of p.twice) problems.push({ kind: 'duplicate', initiative: name, id: t.id, text: `${name}/${t.id} is defined more than once in ${file} (lines ${t.lines.join(', ')})` });
    for (const doc of ['prd.md', 'prioritization.md', 'roadmap.md']) {
      const d = readIf(path.join(root, INITIATIVES, name, doc));
      if (d === null) continue;
      const got = droppedOf(`${INITIATIVES}/${name}/${doc}`, d);
      for (const [id, at] of got.dropped) if (!p.dropped.has(id)) p.dropped.set(id, at);
      for (const u of got.unread) { const ids = u.ids.filter((i) => p.ids.has(i)); if (ids.length) notRead.push({ initiative: name, file: `${INITIATIVES}/${name}/${doc}:${u.line}`, ids, why: u.why }); }
    }
    plans.set(name, p);
  }

  const claims = new Map(); // "initiative/id" -> { stories, items, gone, unclear, passing }
  const slot = (key) => claims.get(key) || claims.set(key, { stories: [], items: [], gone: [], unclear: [], passing: [] }).get(key);
  // a name as written -> its key, or null where that plan has no such requirement
  const keyOf = (init, id) => { const p = plans.get(init); const real = p && (p.ids.has(id) ? id : p.partOf.get(id)); return real ? `${init}/${real}` : null; };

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
    if (s.odd.length) notRead.push({ initiative: s.initiative, file: s.file, why: `requirements: ${s.odd.join(', ')} (no requirement id${s.odd.some((o) => items.has(o) || beads.some((b) => b.id.endsWith(`-${o}`))) ? ': the id of an item' : ''})` });
    if (!s.initiative) { if (s.field.length) notRead.push({ initiative: null, file: s.file, ids: s.field, why: 'its epic names no initiative, so whose requirements these are is not known' }); continue; }
    s.keys = [];
    for (const [as, given] of [['field', s.field], ['tags', s.tags]]) for (const v of given) {
      const [init, id] = v.includes('/') ? v.split('/') : [s.initiative, v];
      const key = keyOf(init, id);
      if (key) { if (!s.keys.includes(key)) { s.keys.push(key); slot(key)[over ? 'gone' : 'stories'].push(s); } continue; }
      const p = plans.get(init);
      const known = (p ? p.prefixes : new Set(['FR', 'NFR'])).has(prefixOf(id));
      // a criterion may begin with an id of something else
      if (as === 'tags' && !known) continue;
      const why = p ? `${p.file} has no such requirement` : `the initiative ${init} has no plan with requirements`;
      if (known && !over) { if (!problems.some((x) => x.kind === 'missing' && x.story === s.file && x.id === id)) problems.push({ kind: 'missing', initiative: s.initiative, id, story: s.file, text: `${s.file} names ${init}/${id}, and ${why}` }); } else notRead.push({ initiative: s.initiative, file: s.file, ids: [id], why: `it names ${id}, and ${why}${over ? ' (the story is superseded)' : ''}` });
    }
    if (over) continue;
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
    const heads = own && init ? uniq(own.criteria.flatMap((c) => c.text.split(/;\s+|\.\s+(?=[A-Z])/).flatMap((x) => leading(x.replace(/^and\s+/, ''), /^(?!['’])/)))) : [];
    for (const id of heads) { const key = keyOf(init, id); if (key) { slot(key).items.push(b); direct.set(b.id, [...(direct.get(b.id) || []), key]); } }
    for (const id of idsIn(words)) {
      const where = init ? [init] : [...plans.keys()].filter((n) => plans.get(n).ids.has(id));
      if (!init && where.length > 1 && asked.has(id)) { notRead.push({ initiative: null, file: `item ${b.id}`, ids: [id], why: `it writes ${id} and names no initiative; ${where.join(', ')} each have one` }); continue; }
      const key = where.length === 1 ? keyOf(where[0], id) : null;
      if (key && !(direct.get(b.id) || []).includes(key)) slot(key)[asked.has(id) ? 'unclear' : 'passing'].push(`item ${b.id}`);
    }
  }

  const ctx = { team, verifyRecord };
  const seen = new Map();
  const piece = (b) => seen.get(b.id) || seen.set(b.id, pieceOf(root, b, ctx)).get(b.id);
  const piecesOf = (c) => {
    const out = []; const cut = [];
    for (const s of c.stories) {
      const mine = (byStory.get(s) || []).map((b) => ({ story: s.id, file: s.file, ...piece(b) }));
      if (!mine.length) out.push({ story: s.id, file: s.file, item: null, far: 'started', merge: null, deploy: null, proof: null, missing: `no item carries story ${s.id}${s.status === 'done' ? ', which says it is done' : ''}` });
      else { cut.push(...mine.filter((x) => x.far === 'cut')); out.push(...mine.filter((x) => x.far !== 'cut')); }
    }
    for (const b of c.items) out.push({ story: null, file: null, ...piece(b) });
    return { pieces: out, cut };
  };

  const chosen = all.filter((n) => !initiative || n === initiative);
  const result = [];
  for (const name of chosen.filter((n) => plans.has(n))) {
    const p = plans.get(name);
    const requirements = p.reqs.map((r) => {
      const key = `${name}/${r.id}`;
      const c = claims.get(key) || { stories: [], items: [], gone: [], unclear: [], passing: [] };
      const { pieces, cut } = piecesOf(c);
      const far = pieces.map((x) => FAR[x.far]);
      const said = p.dropped.get(r.id) || null;
      let answer; let missing = null;
      if (pieces.length) {
        const [least, most] = [Math.min(...far), Math.max(...far)];
        answer = least >= FAR.live ? ANSWERS[3 - least] : most >= FAR.merged ? 'merged' : 'started';
        missing = answer === 'proven' ? null : pieces.filter((x) => x.missing).map((x) => x.missing).join('; ');
      }
      if (said && (!answer || answer === 'started')) { answer = 'dropped'; missing = null; }
      const lost = [...c.gone.map((s) => `story ${s.id} names it and is superseded`), ...cut.map((x) => `item ${x.item} of story ${x.story} is cut`)];
      if (!answer && c.unclear.length) { answer = 'not read'; missing = `named by ${uniq(c.unclear).sort(byText).join(', ')}, not in a form that is read`; }
      if (!answer) { answer = 'nothing'; missing = 'no story names it'; }
      if (lost.length && ['nothing', 'not read'].includes(answer)) missing = [answer === 'nothing' ? 'no story that stands names it' : missing, ...lost].join('; ');
      return { key, id: r.id, text: r.text, at: `${p.file}:${r.line}`, answer, missing, pieces, ...(said ? { dropped: said } : {}), ...(r.points > 1 ? { points: r.points } : {}), ...(c.passing.length ? { mentioned: uniq(c.passing).sort(byText) } : {}) };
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

const count = (reqs) => ({ all: reqs.length, ...Object.fromEntries(ANSWERS.map((a) => [a, reqs.filter((r) => r.answer === a).length])),
  // proven, of a requirement the plan writes in several points: no record says that the stories cover them all
  provenInPoints: reqs.filter((r) => r.answer === 'proven' && r.points).length });

// The link from a merge to the capability its files belong to, for whoever has such a list. lookup({ item, commit, pr })
// answers the names of the capabilities, or nothing where it does not know. -> the trace with `capabilities` on each
// merged piece: a list, or null where the lookup did not know; the answers are not changed by it.
function withCapabilities(traced, lookup) {
  const add = (x) => { if (!x.merge) return x; const got = lookup({ item: x.item, commit: x.merge.commit, pr: x.merge.pr }); return { ...x, capabilities: Array.isArray(got) ? uniq(got).sort(byText) : null }; };
  return { ...traced, initiatives: traced.initiatives.map((i) => ({ ...i, requirements: i.requirements.map((r) => ({ ...r, pieces: r.pieces.map(add) })) })) };
}

module.exports = { trace, withCapabilities, requirementsOf, droppedOf, namedBy, idsIn, ANSWERS, LIMITS };
