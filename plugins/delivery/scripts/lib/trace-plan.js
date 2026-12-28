// scripts/lib/trace-plan.js — the requirements a plan (prd.md) defines, for lib/trace.js: their ids, their points, what the
// plan leaves out, and every line that begins with an id and could not be read as one of them. Text in, no file is read.
//
// The rule in every doubt: a requirement is never made to look smaller than the plan writes it. Points that are not
// followed are told on the requirement (`again`), and a line that is not read is returned with its number (`unread`).
const { splitCells } = require('./plan-docs.js');

// ---------- requirement ids ----------

const BASE = '[A-Z]{1,5}-[A-Z]?\\d+[a-z]?|F\\d+[a-z]?';
// an id, or one point of it: FR-1, FR-1.2, FR-1.b
const ONE = `(?:${BASE})(?:\\.(?:\\d+|[a-z])(?![\\w.]?\\w))?`;
// one id, "FR-1–FR-4", "FR-1..4", "FR-1/2/3" or "FR-1.2-4"
const SPAN = `[\`*]*\\b(?:${ONE})\\b[\`*]*(?:(?:\\s?–\\s?|\\.\\.\\.?|-|\\s(?:to|through)\\s)[\`*]*(?:${ONE})\\b[\`*]*|(?:–|\\.\\.\\.?)[\`*]*\\d+\\b[\`*]*|(?<=\\.\\d+)-\\d+\\b|(?:/\\d+\\b)+)?`;
const LEAD = new RegExp(`^(?:${SPAN})(?:\\s*(?:,|/|&|and)\\s*(?:${SPAN}))*`);
// ids of other things in a plan: scenarios, questions, assumptions, decisions, personas, defects, milestones, spikes
const OTHER = /^(?:S|OQ|Q|A|ADR|P|D|U|J|M|H|E|SP)-?\d/;
// anything written like an id, in whatever spelling
const LIKE = '(?:(?:[A-Z]{1,12}-)*[A-Z]{1,12}-?\\d+[a-z]?|(?:fr|nfr)-?\\d+[a-z]?)(?:\\.\\w+)*(?![\\w])';
const prefixOf = (id) => /^(?:F(?=\d)|[A-Z]+)/.exec(id)[0];
// one spelling for all of an id's: "fr-1", "FR‑01" and "FR1" are FR-1 written another way
const canon = (id) => String(id).toUpperCase().replace(/[-\u2010-\u2015]/g, '').replace(/(^|\D)0+(?=\d)/g, '$1');
const likeIds = (text) => [...String(text || '').matchAll(/(?<![\w.])[A-Za-z]{1,12}[-\u2010-\u2015]?[A-Za-z]?\d+[a-z]?(?:\.\w+)?/g)].map((m) => m[0]);

// Every id a text names, its spans written out. `odd` on the list: a span whose ends do not make one.
function idsIn(text) {
  const out = []; let odd = false;
  for (const [hit] of String(text || '').matchAll(new RegExp(SPAN, 'g'))) {
    const s = hit.replace(/[`*]/g, '');
    const ids = s.match(new RegExp(`\\b(?:${ONE})\\b`, 'g'));
    const first = ids[0];
    const parts = (id) => /^(.*?)(\d+)[a-z]?$/.exec(id);
    const [, stem, n] = parts(first) || [null, null, null];
    out.push(first);
    const rest = s.slice(first.length);
    if (!rest) continue;
    if (stem === null) { if (ids[1]) out.push(ids[1]); odd = true; continue; }
    if (rest.startsWith('/')) { out.push(...rest.slice(1).split('/').map((x) => stem + x)); continue; }
    const end = ids[1] ? parts(ids[1]) || [null, null, 0] : [null, stem, /\d+/.exec(rest)[0]];
    if (end[1] === stem && +end[2] > +n && +end[2] - +n < 200) for (let i = +n + 1; i < +end[2]; i++) out.push(stem + i);
    else odd = true;
    out.push(ids[1] || stem + end[2]);
  }
  return Object.assign([...new Set(out)], { odd });
}
// the ids a line begins with, where the line is about them ("FR-3: ..." and not "FR-3's old form")
function leading(text, after) {
  const t = String(text).replace(/^\s*(?:\[[ xX]\]\s*)?/, '');
  const m = LEAD.exec(t);
  return m && after.test(t.slice(m[0].length)) ? idsIn(m[0]) : [];
}
const whole = (text) => { const m = LEAD.exec(String(text).trim()); return Boolean(m) && m[0].length === String(text).trim().length; };

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a, b) => { const [x, y] = [a, b].map((s) => /^(.*?)(\d+)(.*)$/.exec(s) || [s, s, '0', '']); return byText(x[1], y[1]) || +x[2] - +y[2] || byText(x[3], y[3]); };
const uniq = (list) => [...new Set(list)];
const bare = (s) => String(s || '').replace(/[`*~]/g, '').replace(/\s+/g, ' ').trim();

// ---------- the lines of a document ----------

// the whole title of a section that says what is not done; a word of a title is not one
const NOT_DOING = /^(?:\d+[.)]\s*)?(?:explicit(?:ly)? )?(?:out of scope|not in scope|non-goals?|not doing|(?:what )?(?:we )?won['’]?t do|dropped)(?:\s*\([^)]*\))?\s*[:.]?$/i;
const ASIDE = /^(?:\d+[.)]\s*)?(?:assumptions?|open questions?|spikes?)\b/i;
const LABEL = /^\*\*([^*]+?)[:.]?\*\*[:.]?\s*(.*)$/;

// The text of a line that is no comment. open: a comment begun above. A "<!--" in code marks, or one that nothing below
// closes, is text.
function uncomment(line, open, closes) {
  let out = ''; let rest = line; let inside = open;
  for (;;) {
    if (inside) { const at = rest.indexOf('-->'); if (at < 0) return { text: out, open: true }; rest = rest.slice(at + 3); inside = false; }
    let at = rest.indexOf('<!--');
    while (at >= 0 && ((out + rest.slice(0, at)).match(/`/g) || []).length % 2) at = rest.indexOf('<!--', at + 4);
    if (at < 0 || (!rest.includes('-->', at) && !closes)) return { text: out + rest, open: false };
    out += rest.slice(0, at); rest = rest.slice(at + 4); inside = true;
  }
}

// { n, line, heading, level, section, not, code }: each line without its comments, with its section and whether that is
// one of what is not done; code: a line inside a code block. `unclosed` on the list: the line of a block never closed.
function linesOf(text) {
  const out = [];
  let section = ''; let not = 0; let fence = null; let comment = false; let label = null;
  const all = String(text).split(/\r?\n/);
  const lastClose = all.reduce((at, l, i) => (l.includes('-->') ? i : at), -1);
  all.forEach((raw, i) => {
    const n = i + 1;
    if (!comment) {
      const f = /^\s*(?:[-*+]\s+)?(`{3,}|~{3,})(.*)$/.exec(raw);
      if (fence) { if (f && f[1][0] === fence.mark[0] && f[1].length >= fence.mark.length && !f[2].trim()) fence = null; else out.push({ n, line: raw, heading: null, section, not: false, code: true }); return; }
      if (f && !(f[1][0] === '`' && f[2].includes('`'))) { fence = { mark: f[1], n }; return; }
    }
    const was = comment;
    const c = uncomment(raw, comment, lastClose > i);
    comment = c.open;
    const line = c.text;
    if (!line.trim() && (was || raw.trim())) return; // a line of a comment alone
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      section = h[2]; label = null;
      if (not && h[1].length <= not) not = 0;
      if (!not && NOT_DOING.test(bare(section))) not = h[1].length;
    } else {
      const l = LABEL.exec(line);
      if (l) label = NOT_DOING.test(l[1].trim()) ? { short: Boolean(l[2]), seen: false, gap: false } : null;
      else if (label && !line.trim()) { if (label.short) label = null; else if (label.seen) label.gap = true; } else if (label) {
        // a label's words end where a paragraph begins after its list
        if (label.gap && !/^\s+\S|^(?:[-*+|]|\d+[.)])/.test(line)) label = null; else Object.assign(label, { seen: true, gap: false });
      }
    }
    out.push({ n, line, heading: h ? h[2] : null, level: h ? h[1].length : 0, section, not: Boolean(not || label), code: false });
  });
  return Object.assign(out, { unclosed: fence ? fence.n : null });
}

// Each table of a document: { head: [lower-cased cells], rows: [{ n, cells, not }] }. Rows after a blank line that have no
// head of their own belong to the table above them.
function tablesOf(lines) {
  const out = [];
  const isRow = (l) => Boolean(l) && l.line.trim().startsWith('|');
  const isRule = (l) => Boolean(l) && /^\s*\|?[\s:|-]+\|?\s*$/.test(l.line) && l.line.includes('-') && l.line.includes('|');
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i])) continue;
    let t = null;
    if (isRule(lines[i + 1])) { t = { head: splitCells(lines[i].line).map((c) => bare(c).toLowerCase()), at: lines[i].n, rows: [] }; out.push(t); i += 2; } else { t = out[out.length - 1]; if (!t || !t.near) t = { head: [], rows: [] }; }
    for (; isRow(lines[i]); i++) t.rows.push({ ...lines[i], cells: splitCells(lines[i].line) });
    let j = i; while (lines[j] && !lines[j].line.trim()) j++;
    out.forEach((x) => { x.near = false; });
    t.near = isRow(lines[j]);
    i--;
  }
  return out;
}

// ---------- the points of a requirement ----------

// Followed: lines numbered or lettered one after the other from 1 or a ("1. ", "b) ", "(c) "), else "(a) ... (b) ..." or
// "1) ... 2) ..." in its text. Whatever else is numbered or lettered under it is told as `again`, the line's number.
const POINT = /^(\s*)(?:[-*]\s+)?\(?(\d{1,2}|[a-z])[.)]\s+(\S.*)$/;
const COUNTED = /^\(?(?:\d{1,3}|[A-Za-z]|[ivx]{2,5}|[IVX]{2,5})[.)][*_`~]*(?:\s+\S|$)/;
const rankOf = (m) => (/\d/.test(m) ? +m : m.charCodeAt(0) - 96);
const counted = (line) => COUNTED.test(line.replace(/^[\s>*_`~#+|-]+/, '')) || /^\s*\|\s*[*_`]*\(?(?:\d{1,2}|[a-z])[.)]?[*_`]*\s*\|/i.test(line);
const marksIn = (text) => uniq([...String(text).matchAll(/(?:^|[\s(>|*])(\d{1,2}|[A-Za-z]|[ivxIVX]{2,4})\)|(?:^|[\s>|*;])(\d{1,2})\.\s+(?=\S)/g)].map((m) => m[1] || m[2]));
const PAIRS = [['1', '2'], ['a', 'b'], ['A', 'B'], ['i', 'ii'], ['I', 'II']];
const listed = (text) => { const m = marksIn(text); return PAIRS.some(([a, b]) => m.includes(a) && m.includes(b)); };

// lines: what stands under the requirement; title: its own words -> { points, again }
function pointsUnder(id, title, line, lines) {
  const points = []; let again = null; let words = title;
  for (const l of lines) {
    const m = !l.code && !l.apart && l.heading === null && POINT.exec(l.line);
    const last = points[points.length - 1];
    if (m && (last ? /\d/.test(m[2]) === last.number && rankOf(m[2]) === last.rank + 1 && m[1].length === last.indent : /^[1a]$/.test(m[2]))) {
      points.push({ id: `${id}.${m[2]}`, text: bare(m[3]), line: l.n, number: /\d/.test(m[2]), rank: rankOf(m[2]), indent: m[1].length });
      if (listed(m[3])) again = again || l.n;
    } else if (l.apart || counted(l.line)) again = again || l.n;
    else if (!l.code) words += `\n${l.line}`;
  }
  if (!listed(words)) return { points, again };
  const marks = marksIn(words);
  const ranks = marks.map(rankOf);
  const plain = marks.every((m) => /^(?:\d+|[a-z])$/.test(m) && /\d/.test(m) === /\d/.test(marks[0])) && ranks.every((x, i) => x === i + 1);
  if (points.length || !plain) return { points, again: again || line };
  return { points: marks.map((m) => ({ id: `${id}.${m}`, text: '', line })), again };
}

// a requirement's points, with those of its parts ("**F1a. ...**") in place of the parts
function pointsOf(q) {
  const own = pointsUnder(q.id, q.words, q.line, q.lines);
  const out = { points: own.points, again: own.again };
  for (const x of q.parts || []) {
    const mine = pointsUnder(x.id, x.text, x.line, x.lines);
    out.points = [...out.points, ...(mine.points.length > 1 ? mine.points : [{ id: x.id, text: x.text, line: x.line }])];
    out.again = out.again || mine.again;
  }
  return { ...out, points: out.points.map(({ id, text, line }) => ({ id, text, line })) };
}

// ---------- the requirements ----------

const LIST = '^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[ xX]\\]\\s+)?';
const ENTRY = new RegExp(`${LIST}(?:[\`*_]*(${BASE})[\`*_]*(?:\\s*\\([^)]*\\))?[\`*_]*\\s*(?:—|–|-|:|\\.)[\`*_]*\\s+|[\`*_]+(${BASE})[:.]?[\`*_]+\\s+)(.*)$`);
const HEADING = new RegExp(`^(?:\\d+[.)]\\s+)?[\`*_]*(${BASE})(?=[\\s\`*_.:)\\-—–]|$)[\`*_]*(?:\\s*(?:[.:)]|—|–|-))?[\`*_]*\\s*(.*)$`);
// a line that begins with an id: a heading, a list line, a table row, or a paragraph that says "FR-1: ..."
const BEGINS = [new RegExp(`^#{1,6}\\s+(?:\\d+[.)]\\s+)?[\`*_~]*(${LIKE})`), new RegExp(`${LIST}[\`*_~]*(${LIKE})`), new RegExp(`^\\s*\\|[\\s\`*_~]*(${LIKE})`), new RegExp(`^[\\s>]*[*_\`~]*(${LIKE})[*_\`~]*(?:[:.]|\\s*[—–])[*_\`~]*\\s`), new RegExp(`^[\\s>]*\\*\\*(${LIKE})`)];
const DELIVERED = /(?:[—–:(]|\s-)\s*(?:already\s+)?(?:delivered|shipped|released)\b/i;

// The requirements a prd.md defines, in the three forms plans use: a table with a column for the id and one named
// Requirement; a list line "- `FR-1` — text"; a heading "### F1. Title".
// -> { reqs: [{ id, text, line, points: [{ id, text, line }], again?, also?: [{ text, line }], delivered? }],
//      parts: Map part id -> its requirement, unread: [{ id, line, why, text }], others: { prefix: lines } }
function requirementsOf(text) {
  const lines = linesOf(text);
  const seen = lines.filter((l) => !l.code);
  const forms = { table: [], heading: [], list: [] };
  const parts = new Map(); const unread = []; const used = new Set();
  for (const t of tablesOf(seen)) {
    const idAt = t.head.findIndex((h) => /^(?:id|#|no\.?|fr|nfr|ref|req(?:uirement)?\.? (?:id|#|no\.?))$/.test(h));
    const textAt = t.head.findIndex((h) => /^(?:(?:non-)?functional )?requirements?$/.test(h));
    // a table of something else may name the requirement each row is about in a column of that name
    if (idAt < 0 || textAt < 0 || t.rows.every((r) => !bare(r.cells[textAt]) || idsIn(r.cells[textAt]).length && !/[a-z]{3}/.test(bare(r.cells[textAt])))) continue;
    for (const r of t.rows) {
      const id = bare(r.cells[idAt]);
      used.add(r.n);
      const rest = r.cells.filter((c, i) => i !== idAt && i !== textAt);
      if (r.not) used.delete(r.n);
      else if (new RegExp(`^(?:${BASE})$`).test(id)) forms.table.push({ id, text: bare(r.cells[textAt]), line: r.n, words: r.cells[textAt] || '', lines: rest.some((c) => listed(c)) ? [{ n: r.n, line: '', heading: null, apart: true }] : [] });
      else unread.push({ id: id.slice(0, 40) || '(no id)', line: r.n, text: bare(r.cells[textAt]), why: `a row of a requirements table whose id is not read: "${id.slice(0, 40)}"` });
    }
  }
  let under = null; // the requirement whose heading stands above, with its level
  let entry = null; // the list line above, while its lines last
  for (const l of lines) {
    if (l.heading !== null) {
      entry = null;
      const m = HEADING.exec(l.heading);
      if (m && !OTHER.test(m[1]) && !l.not) { under = { id: m[1], text: bare(m[2]), line: l.n, level: l.level, words: m[2], lines: [], parts: [], delivered: DELIVERED.test(m[2]) }; forms.heading.push(under); used.add(l.n); } else if (under && l.level <= under.level) under = null; else if (under) under.lines.push(l);
      continue;
    }
    const b = !l.code && ENTRY.exec(l.line);
    const id = b && (b[1] || b[2]);
    const starts = id && !OTHER.test(id) && !l.not && !ASIDE.test(bare(l.section));
    if (under && !starts) {
      const part = !l.code && new RegExp(`^\\*\\*(${under.id}[a-z])\\b[.:]?\\s*([^*]*)`).exec(l.line);
      if (part) { under.parts.push({ id: part[1], text: bare(part[2]), line: l.n, lines: [{ ...l, line: l.line.slice(part[0].length).replace(/^\*+/, '') }] }); parts.set(part[1], under.id); used.add(l.n); } else (under.parts[under.parts.length - 1] || under).lines.push(l);
    }
    if (starts) { entry = { id, text: bare(b[3]), line: l.n, words: b[3], lines: [] }; forms.list.push(entry); used.add(l.n); continue; }
    if (!entry || !l.line.trim()) continue;
    if (/^\s+\S/.test(l.line) || l.code) entry.lines.push(l);
    else if (counted(l.line)) entry.lines.push({ ...l, apart: true }); // numbered lines after it that are not indented under it
    else entry = null;
  }
  // The table is the list of requirements where a plan has one, and scenarios repeat its ids. Twice is twice in one form.
  const reqs = new Map();
  for (const list of [forms.table, forms.heading, forms.list]) {
    const inForm = new Set();
    for (const q of list) {
      const { points, again } = pointsOf(q);
      const kept = reqs.get(q.id);
      if (!kept) reqs.set(q.id, { id: q.id, text: q.text, line: q.line, points, ...(again ? { again } : {}), ...(q.delivered ? { delivered: true } : {}) });
      else {
        if (inForm.has(q.id)) (kept.also = kept.also || []).push({ text: q.text, line: q.line });
        // two lists of its points that are not the same: which of them it asks is not known
        if (kept.points.length && points.length && kept.points.map((x) => x.id).join() !== points.map((x) => x.id).join()) kept.again = kept.again || q.line;
        if (points.length > kept.points.length) kept.points = points;
        if (again) kept.again = kept.again || again;
        if (q.delivered) kept.delivered = true;
      }
      inForm.add(q.id);
    }
  }
  // every other line that begins with an id which is not in the list
  const known = new Set([...reqs.keys(), ...parts.keys(), ...[...reqs.values()].flatMap((q) => q.points.map((x) => x.id))]);
  const others = {};
  for (const l of seen) {
    if (used.has(l.n)) continue;
    const m = BEGINS.map((r) => r.exec(l.line)).find(Boolean);
    if (!m || known.has(m[1])) continue;
    const id = m[1];
    if (OTHER.test(id) && !/^(?:(?:non-)?functional )?requirements?$/i.test(bare(l.section))) { const p = /^[A-Z]+/.exec(id)[0]; others[p] = (others[p] || 0) + 1; continue; }
    const of = reqs.get(id.replace(/\.\w+$/, ''));
    if (of && of.id !== id) of.again = of.again || l.n;
    if (!unread.some((u) => u.id === id)) unread.push({ id, line: l.n, text: bare(l.line).replace(/^[-+#|>\s]+/, '').slice(0, 200), why: l.not ? 'a line of what is not done begins with an id that no requirement of this plan has' : 'a line begins with an id, and is in no form a requirement is read in' });
  }
  if (lines.unclosed) unread.push({ id: null, line: lines.unclosed, text: '', why: 'a code block that is never closed: nothing after this line is read' });
  return { reqs: [...reqs.values()].sort((a, b) => byId(a.id, b.id)), parts, unread: unread.sort((a, b) => a.line - b.line), others };
}

// What the plan itself says is not done: a line of such a section that begins with the ids, or a table row whose first
// cell is only ids. A table that asks for the owner's record drops nothing without one.
function droppedOf(file, text) {
  const dropped = new Map(); const unread = [];
  const lines = linesOf(text).filter((l) => !l.code);
  for (const l of lines) {
    if (!l.not || l.heading !== null || l.line.trim().startsWith('|') || !idsIn(l.line).length) continue;
    const ids = leading(l.line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''), /^\s*(?:$|[—–:.,(-])/);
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

module.exports = { requirementsOf, droppedOf, linesOf, idsIn, likeIds, leading, whole, canon, prefixOf, byText, byId, uniq, bare, ONE, SPAN, OTHER };
