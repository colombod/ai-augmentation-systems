// scripts/lib/owner-map.js — the product map: one page per product, .delivery/product-map.md, that says in the Product
// Manager's words what the owner can do with it, with the state, day and proof kept here from the items' own marks
// (lib/gates.js stateOf). No install record and no product repository is asked.
//
// The page has a table of what the owner has (Area, Feature, State, Since, Proof, Note, PRD) and a row's hidden comment
// names its items: <!-- items: a, b -->. The tool writes State, Since, Proof and the "True as of" line under the title;
// it adds no row and changes no other byte. The one row it moves is a planned one: a row of the second table (Area,
// Feature, "Where it stands") whose items are all built goes, once, to the first table, with every word it held. What the Product Manager has still to settle is kept in the
// same comments: "differs" (the first run found the page and the records apart, the row is left alone), "since=<day>"
// (the same for the day alone), "read=<hash>" (the Note stood beside a state that changed) and, on the tool's own
// "True as of" line, "read-around=<hash>" (the text around the tables, asked once). "m=<hash>" is the items' marks the
// count was written from. A line that starts "True as of" without the tool's mark is the Product Manager's.
//
// A part headed "You asked, not working yet" holds what the owner asked for and does not have, a row for each with the
// ask's own item first in its comment and the owner's words behind it ("src=dec-..."). The tool writes where each stands and the day it was asked, takes no row out, and
// keeps the asks it has seen on its own line, each with the pieces of its row ("asked: a+piece, b"), so that a row or a
// piece taken out without proof is named, and after them what the Product Manager settled as no part of it ("settled: c"). In a row's comment "w" is the hash of what the tool wrote as its state, "d" the day it
// wrote, "cut" the record its item was cut under, "ask" what an ask is known by while it has no item, "ok" the marks it worked under,
// and "day" says that what was written as its day was none.
//
// The page is read at the newest main of the project's repository and written there in one step, without the project
// folder: a push that loses the race is worked out again from the new page. No commit is ever left in the folder.
// All of it ends within LIMIT_MS, and nothing here holds or changes a merge, a deploy or a check.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const G = require('./gates.js');
const { inTurn } = require('./index-turn.js');

const PAGE = '.delivery/product-map.md';
const INITIATIVES = '.delivery/initiatives';
const FAILED = path.join('.delivery', 'cache', 'product-map-failed');
const LIMIT_MS = 20000;
const LOOK_MS = 3000;
const TRIES = 3;
const WAITS = 'a change waits to be installed';
const UNTOLD = 'this machine cannot tell whether the installed version holds the change';
const WAITING = [WAITS, UNTOLD];
const UNCOUNTED = 'count not on this machine';
// how much a state claims; any other word claims nothing
const RANK = { merged: 1, live: 2, 'tests only': 3, checked: 4 };
const NOTHING = 'product_map_none';

const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 8);
const day = (t) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toISOString().slice(0, 10) : null);
const newest = (times) => times.filter((t) => day(t)).sort((a, b) => Date.parse(a) - Date.parse(b)).pop() || null;
const oneLine = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 200);
const moved = (to, eol) => `This page moved to \`${to}\`.${eol}\n`;

// ---------- the page as text ----------

const COMMENT = /<!--\s*items:\s*([^>]*?)\s*-->/;
// the tool's own line, known by its mark wherever that stands on it; anything else there is the Product Manager's
const AS_OF = /<!--\s*product-map(?:;\s*read-around=([0-9a-f]+))?\s*-->/;
const DATED = /True as of \d{4}-\d{2}-\d{2}\./;
// the state a State cell begins with; what stands behind it was written by hand
const STATE_WORD = /^[*_`\s]*(checked|tests only|live|merged|planned|cut)\b[*_`]*/i;
const WORDS = /[A-Za-z0-9](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9]))*/g;
// the part for what was asked and does not work yet, its columns, and the tool's list of the asks that stood in it
const ASKS = 'You asked, not working yet';
// the part for rows that are built and have no pass at all: a second table with the first one's columns, kept by the tool
const APART = 'Built, and nobody has checked it';
const ASKS_HEAD = new RegExp(`^#{2,6}\\s+${ASKS}\\s*$`);
const ASKS_LIKE = /^(?:what )?you asked(?: for)?(?: and| but)?(?: is| are| it is)? not (?:yet )?working(?: yet)?$/;
const ASKS_COLS = ['what you asked for', 'where it stands', 'asked', 'note'];
const ASKED = /[ \t]*<!--\s*asked:\s*([^>]*?)\s*-->/;
const split = (line) => line.split(/(?<!\\)\|/);
const isRule = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l || '');
const headOf = (line) => split(line.trim()).slice(1, -1).map((c) => c.trim().toLowerCase());
const isHead = (line) => /^\s*\|/.test(line) && ['feature', 'state', 'since', 'proof'].every((h) => headOf(line).includes(h));
// the line of the first table's header, or -1: what makes a file a page
const headAt = (lines) => lines.findIndex((l, i) => isHead(l) && isRule(lines[i + 1]));
const isPlanned = (line) => /^\s*\|/.test(line) && ['feature', 'where it stands'].every((h) => headOf(line).includes(h));
const plannedAt = (lines) => lines.findIndex((l, i) => isPlanned(l) && !isHead(l) && isRule(lines[i + 1]));

// { lines, head, col, rows: [{ at, parts, items, flags }] } — parts: the line split at its unescaped pipes, so that
// joining them gives the line back. Throws on a damaged table: nothing of such a page is written.
function parse(text) {
  const lines = text.split('\n');
  const head = headAt(lines);
  if (head < 0) throw new Error('the page is damaged: it has no table with Feature, State, Since and Proof');
  const first = tableAt(lines, head);
  const title = lines.findIndex((l) => l.trim() === `## ${APART}`);
  const apart = title < 0 ? -1 : lines.findIndex((l, i) => i > title && isHead(l) && isRule(lines[i + 1]));
  const second = apart < 0 ? { rows: [] } : tableAt(lines, apart);
  if (apart >= 0 && second.names.join() !== first.names.join()) throw new Error(`the page is damaged: the table under "${APART}" has not the columns of the first`);
  return { lines, head, ...first, apart, rows: [...first.rows, ...second.rows.map((r) => ({ ...r, apart: true }))] };
}

// Each row into the table it belongs to, after the last row of its Area there. apart: for each row, whether nobody has checked it.
function place(text, apart) {
  const p = parse(text);
  if (p.rows.every((r, i) => Boolean(r.apart) === apart[i])) return text;
  const area = (r) => plain(get(r, p.col.area));
  const tables = [false, true].map((side) => {
    const rows = p.rows.filter((r, i) => apart[i] === side && Boolean(r.apart) === side);
    for (const r of p.rows.filter((x, i) => apart[i] === side && Boolean(x.apart) !== side)) {
      const like = rows.findLastIndex((x) => area(x) === area(r));
      rows.splice(like < 0 ? rows.length : like + 1, 0, r);
    }
    return rows.map((r) => p.lines[r.at]);
  });
  const eol = p.lines[p.head].endsWith('\r') ? '\r' : '';
  const out = p.lines.filter((l, i) => !p.rows.some((r) => r.at === i));
  out.splice(p.head + 2, 0, ...tables[0]);
  const title = out.findIndex((l) => l.trim() === `## ${APART}`);
  if (p.apart >= 0) out.splice(out.findIndex((l, i) => i > title && isRule(l)) + 1, 0, ...tables[1]);
  else {
    // before the next heading, so that the words under the first table stay with it
    const next = out.findIndex((l, i) => i > p.head + 1 && l.startsWith('#'));
    const to = next < 0 ? out.length - (out[out.length - 1].trim() ? 0 : 1) : next;
    out.splice(to, 0, ...(out[to - 1].trim() ? [eol] : []), `## ${APART}${eol}`, eol, ...p.lines.slice(p.head, p.head + 2), ...tables[1], ...(next < 0 ? [] : [eol]));
  }
  return out.join('\n');
}

// { col, names, rows, end } of the table whose header is at `head`; end: the line after its last row
function tableAt(lines, head) {
  const names = headOf(lines[head]);
  const rows = [];
  // a table ends at an empty line or a heading
  let at = head + 2;
  for (; at < lines.length && lines[at].trim() && !lines[at].startsWith('#'); at++) rows.push(rowAt(lines, at, names));
  return { col: colOf(names), names, rows, end: at };
}
const colOf = (names) => Object.fromEntries(names.map((n, i) => [n, i + 1]));
function rowAt(lines, at, names) {
  const parts = split(lines[at]);
  const whole = !parts[0].trim() && parts.length === names.length + 2 && !parts[parts.length - 1].replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!whole) throw new Error(`the page is damaged: line ${at + 1} has not the ${names.length} cells of its table`);
  const m = COMMENT.exec(lines[at]);
  const [ids = '', ...flags] = m ? m[1].split(';').map((x) => x.trim()) : [];
  return { at, parts, items: ids.split(',').map((x) => x.trim()).filter(Boolean), flags: Object.fromEntries(flags.filter(Boolean).map((f) => f.split('='))) };
}

const isTitle = (l) => /^#{1,6}(?:\s|$)/.test(l);
// a line's words alone: no case, sign, emphasis, comment or number
const wordsOf = (l) => l.replace(/<!--[\s\S]*?-->/g, ' ').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
const isAsksTable = (lines, i) => /^\s*\|/.test(lines[i]) && isRule(lines[i + 1]) && ASKS_COLS.slice(0, 2).every((c) => headOf(lines[i]).includes(c));

// The part for what was asked: { rows, odd, split }, or null where the page has none. It is read under a heading that says
// about the same words, however written, and wherever a table has its columns: odd holds such a heading that is not the
// exact one, split the lines where rows go on after an empty line. Every table up to the next heading is read.
function asksPart(lines) {
  let from = lines.map((l, i) => i).filter((i) => isTitle(lines[i]) && ASKS_LIKE.test(wordsOf(lines[i])));
  // a line of its own that is no heading, only where there is none
  if (!from.length) from = lines.map((l, i) => i).filter((i) => !/^\s*(?:[|>#+-]|\*\s|\d+[.)])/.test(lines[i]) && ASKS_LIKE.test(wordsOf(lines[i]))).slice(0, 1);
  const end = (at) => { const n = lines.findIndex((l, i) => i > at && isTitle(l)); return n < 0 ? lines.length : n; };
  const parts = from.map((at) => ({ at, end: end(at) }));
  for (let i = 0; i < lines.length; i++) if (isAsksTable(lines, i) && !parts.some((p) => p.at <= i && i < p.end)) parts.push({ at: i, end: end(i) });
  if (!parts.length) return null;
  const out = { rows: [], odd: [], split: [] };
  for (const p of parts) {
    if (!ASKS_HEAD.test(lines[p.at])) {
      const title = isTitle(lines[p.at]) || !lines[p.at].trim().startsWith('|') ? p.at : lines.findLastIndex((l, i) => i < p.at && isTitle(l));
      out.odd.push(title < 0 ? '' : lines[title].trim());
    }
    let names = null;
    let inside = false;
    for (let i = p.at; i < p.end; i++) {
      if (!lines[i].trim()) { inside = false; continue; }
      const piped = /^\s*\|/.test(lines[i]);
      if (!piped && !inside) continue;
      if (!inside && isRule(lines[i + 1])) {
        names = headOf(lines[i]);
        const lacks = ASKS_COLS.filter((c) => !names.includes(c));
        if (lacks.length) throw new Error(`the page is damaged: the table under "${ASKS}" has no column ${lacks.map((c) => `"${c}"`).join(', ')}`);
        i += 1;
      } else {
        if (!names) throw new Error(`the page is damaged: line ${i + 1} is a row of no table`);
        if (!inside) out.split.push(i + 1);
        out.rows.push({ ...rowAt(lines, i, names), col: colOf(names) });
      }
      inside = true;
    }
  }
  return out;
}
// the tool's list -> { seen: Map(id -> the items of its row), sources: Map(id -> the sources it was ever seen with), settled: [item] }
const askedOn = (lines) => {
  const lists = lines.filter((l) => AS_OF.test(l)).map((l) => (ASKED.exec(l) || ['', ''])[1].split(/;\s*settled:/));
  const ids = (text, by) => String(text || '').split(by).map((x) => x.trim()).filter(Boolean);
  const seen = lists.flatMap(([asked]) => ids(asked, ',')).map((x) => x.split('=').map((y) => ids(y, '+'))).filter(([x]) => x.length);
  return { seen: new Map(seen.map(([items]) => [items[0], items])), sources: new Map(seen.map(([items, from]) => [items[0], from || []])), settled: [...new Set(lists.flatMap(([, settled]) => ids(settled, ',')))] };
};
const everAsked = (lines) => { const { seen, settled } = askedOn(lines); return Boolean(seen.size || settled.length); };

const get = (row, i) => (i ? row.parts[i].replace(/<!--[\s\S]*?-->/g, '').trim() : '');
function put(row, i, value) {
  if (!i || get(row, i) === value) return;
  const kept = (row.parts[i].match(/<!--[\s\S]*?-->/g) || []).join(' ');
  const cell = [value.replace(/(?<!\\)\|/g, '\\|'), kept].filter(Boolean).join(' ');
  row.parts[i] = cell ? ` ${cell} ` : ' ';
}
function lineOf(row) {
  const line = row.parts.join('|');
  if (!row.items.length && !row.ask) return line;
  const flags = Object.entries(row.flags).map(([k, v]) => (v === undefined ? k : `${k}=${v}`));
  const comment = `<!-- items: ${[row.items.join(', '), ...flags].join('; ')} -->`;
  if (COMMENT.test(line)) return line.replace(COMMENT, () => comment);
  const cr = line.endsWith('\r') ? '\r' : '';
  return `${line.replace(/\r$/, '')} ${comment}${cr}`;
}

// The Note column, added once, after Proof: every line of the table gets one empty cell and keeps the rest.
function addNote(p) {
  if (p.col.note) return;
  const at = p.col.proof + 1;
  const insert = (parts, cell) => { parts.splice(at, 0, cell); return parts; };
  p.lines[p.head] = insert(split(p.lines[p.head]), ' Note ').join('|');
  p.lines[p.head + 1] = insert(split(p.lines[p.head + 1]), '---').join('|');
  for (const r of p.rows) { insert(r.parts, ' '); p.lines[r.at] = r.parts.join('|'); }
  for (const k of Object.keys(p.col)) if (p.col[k] >= at) p.col[k] += 1;
  p.col.note = at;
}

// A Proof cell in two: the items and counts it begins with, which are the tool's, and whatever else it holds.
function proofParts(text, known) {
  // a count only where nothing more is said with it: "2 of 3 shelves were counted" is the Product Manager's
  const forms = [/^\d+ of \d+(?: criteria)?(?=\s*(?:[,;.]|$))/, /^\d+ (?:waived|by tests only|unclear)/, /^\d+ of the \d+ parts you asked for work/, new RegExp(`^(?:${WAITING.join('|')})`), new RegExp(`^${UNCOUNTED}`)];
  const wordAt = (s) => (new RegExp(`^${WORDS.source}`).exec(s) || [''])[0];
  let end = 0;
  for (;;) {
    const gap = /^[\s,;]*/.exec(text.slice(end))[0].length;
    const here = text.slice(end + gap);
    const word = wordAt(here);
    const and = (/^and\s+/.exec(here) || [''])[0];
    const hit = known.has(word) ? word : and && known.has(wordAt(here.slice(and.length))) ? and.trim() : (forms.map((f) => (f.exec(here) || [''])[0]).find(Boolean) || '');
    if (!hit) break;
    end += gap + hit.length;
  }
  const kept = text.slice(0, end).replace(new RegExp(`[\\s,;]*(?:${WAITING.join('|')})$`), '');
  return { kept, rest: text.slice(end).replace(/^[\s,;:.]+/, '') };
}

// the text around the tables, which may say what runs
const aroundOf = (lines) => hash(lines.filter((l, i) => l.trim() && l.trim() !== `## ${APART}` && !/^\s*\|/.test(l) && !AS_OF.test(l) && !(i === 0 && l.startsWith('# '))).join('\n').replace(/\r/g, ''));
// a cell's words without its emphasis
const plain = (s) => String(s).replace(/[*_`]/g, '').trim().toLowerCase();
// an entry is added to the Note unless the Note holds that very entry already
function addToNote(row, i, entry) {
  const note = get(row, i);
  if (entry && !`; ${note}; `.includes(`; ${entry}; `)) put(row, i, note ? `${note}; ${entry}` : entry);
}

// ---------- planned rows ----------

// an item as the page counts it
const WORD_OF = { verified: 'checked', deployed: 'live', merged: 'merged', cut: 'cut' };
const itemState = (bead) => (bead && WORD_OF[G.viewState(bead)]) || 'open';

// The planned table, or { damaged } when it cannot be read; null without one.
function plannedOf(lines) {
  const head = plannedAt(lines);
  if (head < 0) return null;
  try { return tableAt(lines, head); } catch (err) { return { damaged: oneLine(err) }; }
}

// Move each planned row whose items are all built to the first table -> { p, stays, items, damaged }. p: the page
// parsed again; stays: the built rows that could not move, and why; items: every item a planned row still names.
function movePlanned(p, byId) {
  const stays = [];
  let damaged = null;
  for (;;) {
    const planned = plannedOf(p.lines);
    if (!planned || planned.damaged) { damaged = planned && planned.damaged; break; }
    stays.length = 0;
    let moving = null;
    for (const row of planned.rows) {
      if (!row.items.length) continue;
      const feature = get(row, planned.col.feature);
      const states = row.items.map((id) => itemState(byId.get(id)));
      const counted = states.filter((s) => s !== 'cut');
      if (counted.includes('open')) continue;
      if (!counted.length) { stays.push({ feature, items: row.items, why: 'cut' }); continue; }
      const lost = planned.names.filter((n) => n !== 'where it stands' && !p.col[n] && get(row, planned.col[n]));
      if (lost.length) { stays.push({ feature, items: row.items, why: 'column', lost }); continue; }
      if (p.rows.some((r) => plain(get(r, p.col.feature)) === plain(feature))) { stays.push({ feature, items: row.items, why: 'same' }); continue; }
      moving = { row, planned };
      break;
    }
    if (!moving) break;
    const { row } = moving;
    const cells = p.names.map((n) => (!['state', 'since', 'proof'].includes(n) && moving.planned.col[n] ? row.parts[moving.planned.col[n]] : ' '));
    const made = { parts: [row.parts[0], ...cells, row.parts[row.parts.length - 1]], items: row.items, flags: { ...row.flags } };
    const was = get(row, moving.planned.col['where it stands']);
    addToNote(made, p.col.note, was && `was planned: ${was}`);
    // its Note is new beside its State, so it is asked to be read, as any Note beside a changed state
    if (get(made, p.col.note)) made.flags.read = hash(get(made, p.col.note));
    const area = plain(get(made, p.col.area || 0));
    const like = area ? p.rows.filter((r) => !r.apart && plain(get(r, p.col.area)) === area).pop() : null;
    const to = like ? like.at + 1 : p.end;
    const lines = p.lines.filter((l, i) => i !== row.at);
    lines.splice(to - (row.at < to ? 1 : 0), 0, lineOf(made));
    p = parse(lines.join('\n'));
  }
  const left = plannedOf(p.lines);
  return { p, stays, damaged, items: left && !left.damaged ? left.rows.flatMap((r) => r.items) : [] };
}

// The rows of both tables that name items, as the page in the project folder has them, for the briefing:
// [{ feature, state, since, items: { <id>: <state> } }]; a planned row's state is 'planned'. null: no page to read.
// `list` gives every item of the tracker, and is asked only where there is a page.
function pageRows(root, list) {
  const pages = localPages(root);
  if (pages.length !== 1) return null;
  const p = parse(read(root, pages[0]));
  const byId = new Map(list().map((b) => [b.id, b]));
  const planned = plannedOf(p.lines);
  const of = (table, stateIn) => table.rows.filter((r) => r.items.length).map((r) => ({
    feature: get(r, table.col.feature).replace(/\\\|/g, '|'),
    state: stateIn(r),
    since: (/^\d{4}-\d{2}-\d{2}/.exec(plain(get(r, table.col.since))) || [null])[0],
    items: Object.fromEntries(r.items.map((id) => [id, itemState(byId.get(id))])),
  }));
  return [...of(p, (r) => stateWord(get(r, p.col.state))), ...(planned && !planned.damaged ? of(planned, () => 'planned') : [])];
}

// The rows of what the owner has, then of what was asked and does not work yet (ask), in the page's words: what a list of
// capabilities in the project is tied to (lib/capability-project.js). caps: the row's cap=<id>[+<id>] mark; an ask is cut where its row says it was left out on the owner's word
function rowsOf(text) {
  const p = parse(text);
  const of = (r, col, words, ask, cut) => ({ line: r.at + 1, feature: get(r, col[words]).replace(/\\\|/g, '|'), area: get(r, col.area), items: r.items,
    caps: String(r.flags.cap || '').split('+').map((c) => c.trim()).filter(Boolean), ask, cut });
  return [...p.rows.map((r) => of(r, p.col, 'feature', false, /^cut\b/.test(plain(get(r, p.col.state))))),
    ...(asksPart(p.lines) || { rows: [] }).rows.map((r) => of(r, r.col, 'what you asked for', true, plain(get(r, r.col['where it stands'])).startsWith(LEFT)))];
}

// ---------- the records ----------

// what the records hold of an item: a count written from these stands while they are the same
const marksOf = (b) => { const m = b.metadata || {}; return hash([G.viewState(b), m.merged_at, m.merged_sha, m.deployed_at, m.deployed_sha, m.evidence_head && m.evidence_head.hash].join(' ')); };

// How one item stands: its criteria, how many count, and the time of the last counted pass row. unknown: the rows that
// would say are not on this machine (or do not match their record), so neither a count nor a waiver can be told. rows:
// the pass rows that count; why: what the first criterion without one lacks (lib/trace.js names both).
function proofOf(root, bead, { team, verifyRecord, bd }, full = false) {
  try {
    const C = require('./gate-context.js');
    const inp = { ...C.gateInputs(root, bead, { team, bd }), recordOk: C.recordChecker(root, verifyRecord, bead) };
    const total = inp.checkStory ? inp.checkStory.criteria.length : 0;
    // a head with no file here, or a file that does not match it
    if (inp.evidenceProblem) return { total, unknown: true, at: null, rows: [], why: inp.evidenceProblem };
    const d = require('../evidence.js').done(bead, inp);
    const counted = d.criteria.filter((c) => c.row || c.waiver);
    const short = d.criteria.find((c) => !c.row && !c.waiver);
    const waived = counted.filter((c) => c.waiver).length;
    return { total, passed: counted.length - waived, waived, at: newest(counted.map((c) => (inp.rows.find((r) => r.id === c.row) || {}).at)),
      rows: counted.filter((c) => c.row).map((c) => ({ criterion: c.n, id: c.row })), waivers: counted.filter((c) => c.waiver).map((c) => c.n), why: d.problem || (short ? `criterion ${short.n}: ${short.why}` : null), ...(full ? { problem: d.problem || null, criteria: d.criteria, evidence: inp.rows, surface: inp.surfaceId } : {}) };
  } catch (err) { return { total: 0, unknown: true, at: null, rows: [], why: oneLine(err) }; }
}

// Whether the change an item last merged is in what is installed -> '' (it is, or its deploy came after it), WAITS (the
// install lacks it) or UNTOLD (nothing here ties the two). Where this machine has an install of the product on record, a deploy
// that is older than the merge says nothing by itself: a later release may hold the change and nobody recorded it on the item.
// So the merge commit is looked for in the installed one, by the install record and the clone beside it (product-view.js),
// without the network. With no such install, as for every product that is no plugin, the item's own deploy record decides.
function waitsOf(bead, ctx) {
  const m = bead.metadata || {};
  const st = G.viewState(bead);
  if (st !== 'merged' && !(Date.parse(m.merged_at) > Date.parse(m.deployed_at))) return '';
  const known = ctx.installed || (ctx.installed = new Map());
  if (!known.has(bead.id)) known.set(bead.id, inInstalled(m, ctx));
  const inside = known.get(bead.id);
  return inside === true ? '' : inside === false ? WAITS : UNTOLD;
}
function inInstalled(m, ctx) {
  try {
    const V = require('./product-view.js');
    const env = ctx.env || process.env;
    const git = (args) => spawnSync('git', args, { encoding: 'utf8', timeout: LOOK_MS });
    if (!ctx.install) ctx.install = V.installOf(ctx.root, ctx.team, { readFile: (f) => fs.readFileSync(f, 'utf8'), configDir: env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude') });
    // nothing to compare with: the deploy on record is older than the merge, so the change waits
    if (ctx.install.unavailable) return false;
    const pr = (/(\d+)\s*$/.exec(String(m.merged_pr || '')) || [])[1];
    const known = m.merged_sha || (pr && ([...(require('./reviews.js').read(ctx.root, pr).rows || [])].reverse().find((x) => x.type === 'merged') || {}).merge_commit);
    for (const clone of clonesOf(ctx, git)) {
      let sha = known;
      // an item from before the commit was recorded: the one commit whose title ends with its pull request
      if (!sha && pr) {
        const found = String(git(['-C', clone, 'log', '--all', '--format=%H %s', '--fixed-strings', `--grep=(#${pr})`]).stdout || '').split('\n').filter((l) => l.endsWith(`(#${pr})`));
        if (found.length === 1) sha = found[0].split(' ')[0];
      }
      const inside = V.inInstall(sha, { ...ctx.install, clone }, git);
      if (inside) return true;
      // a clone that does not reach back to the first commit cannot say that a change is missing, unless it came later
      const whole = String(git(['-C', clone, 'rev-parse', '--is-shallow-repository']).stdout || '').trim() === 'false';
      if (inside === false && (whole || git(['-C', clone, 'merge-base', '--is-ancestor', ctx.install.sha, sha]).status === 0)) return false;
    }
    return null;
  } catch (err) { return null; }
}
// the clones of the product on this machine: the one beside the install record, then those in the team's role folders
function clonesOf(ctx, git) {
  if (!ctx.clones) {
    const { sameRepo, repoOf } = require('./gh-pr.js');
    const own = (require('./team-versions.js').roleFolders(ctx.root).folders || []).map((f) => path.join(f.dir, 'product'))
      .filter((d) => fs.existsSync(path.join(d, '.git')) && sameRepo(repoOf(String(git(['-C', d, 'config', '--get', 'remote.origin.url']).stdout || '').trim()), ctx.team.product_github));
    ctx.clones = [ctx.install.clone, ...own].filter(Boolean);
  }
  return ctx.clones;
}

// What the records say of a row's items -> { state, since, proof, waits, marks, unread }. An item with no mark is in
// `unread`; state is what the marked ones say, 'cut' when all are cut, null when none says anything. `had`: the Proof
// cell's own part, whose counts stand where this machine cannot count and `same(i)` says the marks did not move; so does
// `was`, the page's state. checked: every criterion was seen in the product, as an ask needs it. bare: no pass on record.
function stateOfRow(items, byId, had, same, ctx, was = '') {
  const all = items.map((id) => ({ id, bead: byId.get(id) })).map((x) => ({ ...x, st: x.bead ? G.viewState(x.bead) : null }));
  const marks = all.map((x) => (x.bead ? marksOf(x.bead) : '0'));
  const counted = all.filter((x) => x.st !== 'cut');
  if (!counted.length) return { state: 'cut', proof: items.join('; '), marks, unread: [] };
  const unread = counted.filter((x) => !x.st).map((x) => x.id);
  const marked = counted.filter((x) => x.st);
  if (!marked.length) return { state: null, marks, unread };
  const m = (x) => x.bead.metadata || {};
  const deployed = marked.filter((x) => x.st === 'deployed' || x.st === 'verified');
  const facts = marked.map((x) => factsOf(x.id, byId, ctx));
  const unsure = facts.some((f) => f.unread || f.away.length);
  const bare = unsure ? null : !facts.some((f) => f.seen.length || f.tests.length || f.files.length || f.untold.length || f.waived.length);
  const proven = deployed.length > 0 && deployed.every((x) => x.st === 'verified');
  const state = !deployed.length ? 'merged' : !proven ? 'live' : facts.every((f) => f.looked || !['deployed', 'verified'].includes(f.st)) ? 'checked'
    : unsure && RANK[was] > 2 && items.every((id, i) => same(i)) ? was : facts.some((f) => f.tests.length) ? 'tests only' : 'live';
  const waiting = deployed.length ? counted.map((x) => waitsOf(x.bead, ctx)) : [];
  const waits = WAITING.find((x) => waiting.includes(x)) || '';
  const how = (f) => `${f.tests.length ? `, ${f.tests.length} by tests only` : ''}${f.untold.length + f.files.length ? `, ${f.untold.length + f.files.length} unclear` : ''}`;
  const proofs = marked.map((x) => {
    const p = proofOf(ctx.root, x.bead, ctx);
    const before = new RegExp(`(?:^|[;\\s])${x.id.replace(/\./g, '\\.')},? (\\d+ of \\d+(?: criteria)?(?:, \\d+ (?:waived|by tests only|unclear))*|${UNCOUNTED})`).exec(had);
    let count = p.unknown || !p.total ? null : `${p.passed} of ${p.total} criteria${p.waived ? `, ${p.waived} waived` : ''}${how(factsOf(x.id, byId, ctx))}`;
    if (!count && before && same(items.indexOf(x.id))) count = before[1].replace(/(\d+ of \d+)(?! criteria)/, '$1 criteria');
    if (!count && p.unknown) count = UNCOUNTED;
    return { at: p.at, text: count ? `${x.id}, ${count}` : x.id };
  });
  const since = state === 'merged' ? newest(marked.map((x) => m(x).merged_at))
    : state === 'live' ? newest(deployed.map((x) => m(x).deployed_at))
      : newest(proofs.map((p) => p.at));
  return { state, since: day(since), proof: [...proofs.map((p) => p.text), ...unread].join('; '), waits, marks, unread, bare };
}

const stateWord = (cell) => { const m = STATE_WORD.exec(cell); return m ? m[1].toLowerCase() : plain(cell); };
// The state. Words added by hand in the cell go to the Note.
function writeState(row, col, state) {
  const cell = get(row, col.state);
  const m = STATE_WORD.exec(cell);
  addToNote(row, col.note, m ? cell.slice(m[0].length).replace(/^[\s,;:.–—-]+/, '') : cell);
  put(row, col.state, state);
}

// The day, where the records have one. Words beside the old one go to the Note.
function writeSince(row, col, since) {
  const cell = get(row, col.since);
  const at = (/^\d{4}-\d{2}-\d{2}/.exec(plain(cell)) || [''])[0];
  if (at === since) return;
  if (plain(cell) !== at) addToNote(row, col.note, cell);
  put(row, col.since, since);
}

// ---------- what was asked and does not work yet ----------

const RECORD = /^(?:dec|ans)-/;
const ISSUE = /^issue-(\d+)$/;
const LEFT = 'left out by you';
const NO_ITEM = 'no item yet';
const NO_BEAD = 'not known: its item is not in the tracker';

// Whose word a row's "src", "later" or "dropped" names -> { kind, name, day, why, about }. owner: the owner's own words, by
// the check every record that a gate cites goes through (gate-context.js ownerRecord), and about the ask's own item by their
// scope, with the day they were said; elsewhere: their words, whose scope does not name that item; unread: records that could
// not be read here; not owner: any other record, with why; issue: a public issue, which no record of the project tells of;
// plan, no plan: a plan's folder that is here or is not. The operator's log is read once for all of them. A row with no item
// has none to compare: about then holds the items the record names.
function wordOf(name, item, ctx) {
  const words = ctx.words || (ctx.words = new Map());
  const key = `${name} ${item || ''}`;
  if (!words.has(key)) words.set(key, { name, ...wordRead(name, item, ctx) });
  return words.get(key);
}
// what the words of a record were said to: the owner's messages it cites, the question they answer (the logged one, or the one in the
// box they tapped), and only where there is no question what the record says of itself
function saidIn(r, given) {
  const inputs = r.inputs || [];
  const head = r.head || given || {};
  const asked = [...(head.answers_questions || []).flatMap((q) => [q.id, q.text]), ...(head.answers || []), ...inputs.map((x) => x.asked && x.asked.question)].map(bareWords).filter(Boolean);
  return new Set([...inputs.map((x) => bareWords(x.id)), ...(asked.length ? asked : [bareWords(head.statement)])].filter(Boolean));
}
const bareWords = (t) => (typeof t === 'string' ? t.toLowerCase().normalize('NFKC').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '');
// Whether two records hold the same words of the owner's, whatever their signs and capitals: one is the other or a piece of it. A long
// sentence says so by itself; short words ("yes") only where they were said to the same thing, since "yes" to another question is another word.
const LONG = 6;
const PIECE = 4;
function sameSaying(a, b) {
  const [short, long] = [bareWords(a.quote), bareWords(b.quote)].sort((x, y) => x.length - y.length);
  if (!short || !` ${long} `.includes(` ${short} `)) return false;
  const n = (t) => t.split(' ').length;
  return (n(long) >= LONG && n(short) >= PIECE) || [...(a.said || [])].some((x) => (b.said || new Set()).has(x));
}
const flatWords = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const FIRST = '1970-01-01T00:00:00Z';
function wordRead(name, item, ctx) {
  if (ISSUE.test(name)) return { kind: 'issue' };
  if (!RECORD.test(name)) return { kind: fs.existsSync(path.join(ctx.root, INITIATIVES, name.split('/')[0])) ? 'plan' : 'no plan' };
  try {
    const R = require('./operator-records.js');
    const stores = ctx.stores || (ctx.stores = new Map());
    const verify = ctx.verifyRecord || ((root, id) => { if (!stores.has(root)) stores.set(root, R.makeStore(root)); return R.verifyRecord(root, id, { store: stores.get(root) }); });
    const C = require('./gate-context.js');
    let head = null;
    const seen = (...a) => { const v = verify(...a); if (a[1] === name) head = ((v && v.chain) || [])[0]; return v; };
    let r = C.ownerRecord(ctx.root, name, seen, { about: { items: item ? [item] : [] } });
    // a record of the project that serves this one is refused for another item before it is read. What it says is needed all the same, to
    // tell whether the item holds its words: it is read there as whoever asks only whether it holds, and still counts as about another item
    const elsewhere = !r.ok && !r.unread && / is not about |counts only for an item it names/.test(r.why || '') ? r.why : null;
    if (elsewhere && r.home) r = C.servingRecord(ctx.root, name, seen) || r;
    // replaced by a later record, and nothing else against it: it is cited no more, and the owner's words were behind it all the same. Read
    // as it stood before (done: what came after does not count), so that one that never held does not hold for having been replaced
    const was = !r.ok && r.replacedBy ? (r.home ? C.servingRecord(ctx.root, name, seen, null, FIRST) : C.ownerRecord(ctx.root, name, seen, { about: { items: item ? [item] : [] }, done: FIRST })) : null;
    const replaced = Boolean(was && was.ok);
    const quote = flatWords((r.head && r.head.quote) || (head && head.quote));
    if (!r.ok) return { quote, replaced, said: saidIn(replaced ? was : r, head), kind: r.unread || /could not be read/.test(r.why || '') ? 'unread' : r.why === elsewhere ? 'elsewhere' : 'not owner', why: String(r.why || 'it does not verify').split('\n')[0].slice(0, 400) };
    const about = ((r.head && r.head.scope) || {}).beads || [];
    const said = day([...(r.inputs || []).map((x) => x.ts), r.head && r.head.ts].filter((t) => day(t)).sort()[0]);
    if (elsewhere) return { kind: 'elsewhere', about, day: said, quote, said: saidIn(r, head), why: oneLine(elsewhere) };
    if (item && !about.includes(item)) return { kind: 'elsewhere', about, day: said, quote, said: saidIn(r, head), why: `it is the owner's word about ${about.join(', ') || 'no item'}, and does not name ${item}: record the words again with --scope bead:${item}` };
    return { kind: 'owner', about, day: said, quote, said: saidIn(r, head) };
  } catch (err) { return { kind: 'unread', why: oneLine(err) }; }
}
// the record behind an ask, for the row that names it. One recorded for another item counts too where the title or the
// description of the ask's own item holds its quote word for word, white space aside: byWords. A quote too short to say
// anything by itself does not. Never asked for a cut or for taking an ask back (dropWord).
function sourceFor(name, row, ctx) {
  const w = wordOf(name, row.items[0], ctx);
  const bead = ctx.byId && ctx.byId.get(row.items[0]);
  if (w.kind !== 'elsewhere' || !bead) return w;
  const { quote } = w;
  if (quote.length < 30 || quote.split(' ').filter((x) => /\p{L}/u.test(x)).length < 6) return w;
  const holds = (text) => {
    for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
      const inWord = (a, b) => /[\p{L}\p{N}]/u.test(a || '') && /[\p{L}\p{N}]/u.test(b || '');
      if (!inWord(text[i - 1], quote[0]) && !inWord(quote[quote.length - 1], text[i + quote.length])) return true;
    }
    return false;
  };
  return [bead.title, bead.description].some((t) => holds(flatWords(t))) ? { ...w, kind: 'owner', byWords: true } : w;
}
// the record that puts an ask off. With no item, it counts when it is about what the ask's source is about.
function wordFor(name, row, ctx) {
  const w = sourceFor(name, row, ctx);
  if (w.kind !== 'owner' || row.items.length) return w;
  const shared = sourcesOf(row).map((x) => wordOf(x, null, ctx)).some((x) => x.kind === 'owner' && x.about.some((i) => w.about.includes(i)));
  return shared ? w : { ...w, kind: 'elsewhere', why: `it is the owner's word about ${w.about.join(', ') || 'no item'}, which this ask's source is not about` };
}
const sourcesOf = (row) => String(row.flags.src || '').split('+').map((x) => x.trim()).filter(Boolean);
// every source the ask was ever seen with (asksOf), else those of its row
const askedWith = (row) => row.sources || sourcesOf(row);
// whether a record is a word the ask came with -> why, or null: one of its sources, or a second record of the same words
function askedBy(name, item, sources, ctx) {
  if (sources.includes(name)) return 'it is the word it was asked with';
  const w = wordOf(name, item, ctx);
  const same = sources.find((x) => RECORD.test(x) && sameSaying(w, wordOf(x, item, ctx)));
  return same ? `it holds the same words as ${same}, which it was asked with` : null;
}
const issueText = (name) => `issue ${ISSUE.exec(name)[1]}, as written`;
// the day somebody read that the issue exists and was opened from the owner's account, or null
const readOn = (row, ctx) => { const d = row.flags.read; return d && day(d) === d && d <= day(ctx.now || new Date()) ? d : null; };

// the owner's record an item was cut under -> { later } or, where its rows are not on this machine, { unread }
function cutUnder(root, bead, team) {
  try {
    const inp = require('./gate-context.js').gateInputs(root, bead, { team });
    const later = (inp.rows.filter((r) => r.type === 'cut').pop() || {}).record;
    return later ? { later } : { unread: Boolean(inp.evidenceProblem) };
  } catch (err) { return { unread: true }; }
}

// How a counted pass was checked -> { kind: 'seen' | 'tests' | 'files' } or { kind: 'untold', missing, away }, away: its output is not on this machine. Read from the output
// that was kept, which begins with the command (lib/how-checked.js), against the surface on the row. A planned step with no command
// never counts: nothing kept says what was looked at. Where the output is not here, the planned check whose steps the row carries
// the hash of tells a test run or the reading of a file, and no look.
function howChecked(root, bead, row) {
  const RC = require('../reality-check.js');
  const H = require('./how-checked.js');
  const no = (why) => ({ kind: 'untold', missing: `${row.id} ${why}` });
  if (row.via !== 'reality-check') return no('was recorded by hand, with no run of a check');
  if (!row.capture || !row.capture.path) return no('has no output on record');
  const ran = row.step_hash && ((RC.readScript(root, bead.id) || {}).criteria || []).find((g) => Number(g.criterion) === Number(row.criterion) && (g.steps || []).length && RC.stepHash(g) === row.step_hash);
  const planned = ran ? ran.steps.map((x) => String(x.command || '').trim()).filter(Boolean) : null;
  if (planned && !planned.length) return no('ran a planned check with no command, so nothing tells what was looked at');
  const text = read(root, path.join('.delivery', 'evidence', row.capture.path));
  const kept = text === null ? null : H.outputOf(text);
  const away = { ...no('has its output not on this machine'), away: true };
  if (!kept && !planned) return text === null ? away : no('has an output that does not begin with its command');
  if (kept && planned && !planned.includes(kept.command)) return no('has an output of another command than the planned one');
  const how = H.howChecked(kept ? kept.command : planned.join('\n'), kept ? kept.printed : null, row.tuple, kept ? kept.all : null);
  if (how.kind === 'untold' && text === null) return away;
  return how.kind === 'untold' ? no(`${how.why}, and nothing tells whether it looked at the product`) : how;
}

const list = (ns) => (ns.length > 1 ? `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}` : `${ns[0]}`);
const criteria = (ns) => `${ns.length > 1 ? 'criteria' : 'criterion'} ${list(ns)}`;
const UNDER_MOST = 8;
const shortId = (id) => id.replace(/^.*-(?=[^-]+$)/, '');

// What the records say of one item: its mark, the criteria with a pass that counts by how each was checked, those without,
// and done, whether all of it is proven: every criterion passed on the installed version by another than its author, and
// looked at in the product. A waiver is no pass. unread: its rows are not on this machine.
function factsOf(id, byId, ctx) {
  const all = ctx.facts || (ctx.facts = new Map());
  if (all.has(id)) return all.get(id);
  const bead = byId.get(id);
  const f = { id, bead, st: bead ? G.viewState(bead) : null, seen: [], tests: [], files: [], untold: [], away: [], waived: [], failed: [], moved: [], odd: [], none: [], missing: [], total: 0 };
  all.set(id, f);
  if (!bead) return f;
  if (f.st === 'cut') {
    // cut on the owner's word about this very item; a record that is not here is not taken for one
    const c = cutUnder(ctx.root, bead, ctx.team);
    f.cutBy = c.later || null;
    f.cutOn = Boolean(c.later) && wordOf(c.later, id, ctx).kind === 'owner';
    f.cutUnread = !f.cutOn && (c.unread || Boolean(c.later && wordOf(c.later, id, ctx).kind === 'unread'));
  }
  const p = proofOf(ctx.root, bead, { ...ctx, bd: { show: (x) => byId.get(x) || null } }, true);
  Object.assign(f, { total: p.total, at: p.at, unread: Boolean(p.unknown), problem: p.problem || null });
  for (const c of p.criteria || []) {
    if (c.waiver) f.waived.push(c.n);
    else if (c.row) {
      const how = howChecked(ctx.root, bead, p.evidence.find((r) => r.id === c.row));
      f[how.kind].push(c.n);
      if (how.missing) f.missing.push(how.missing);
      if (how.away) f.away.push(c.n);
    } else if (/, the latest run on the deployed sha$| is a (?!pass)\S+$/.test(c.why || '')) f.failed.push(c.n);
    else if (/^no pass row/.test(c.why || '')) f.none.push(c.n);
    // the same place in other words: the gate compares the words
    else if ((p.evidence.find((r) => (c.why || '').startsWith(`${r.id} ran on `)) || {}).surface === p.surface && p.surface) { f.moved.push(c.n); f.missing.push(`criterion ${c.n} passed on ${p.surface} as surface.json described it then, and that description was changed since: no pass is on record for it as it stands`); }
    else { f.odd.push(c.n); f.missing.push(`criterion ${c.n}: ${oneLine(c.why)}`); }
  }
  // the passes are of the deploy on record: a change merged after it was not checked by them
  const m = bead.metadata || {};
  f.later = f.st !== 'merged' && Date.parse(m.merged_at) > Date.parse(m.deployed_at);
  f.waits = f.st === 'deployed' || f.st === 'verified' ? waitsOf(bead, ctx) : '';
  f.looked = ['deployed', 'verified'].includes(f.st) && f.total > 0 && f.seen.length === f.total;
  f.done = f.looked && !f.later;
  return f;
}
// cut on the owner's word about this item, which is not a word the ask came with: that one asked for it
const cutHolds = (f, sources, ctx) => Boolean(f.cutOn) && !askedBy(f.cutBy, f.id, sources, ctx);
// the items the tracker holds under one, by parent or by id: one level down, or all the way
function under(id, byId, ctx, deep = false) {
  if (!ctx.kids) {
    ctx.kids = new Map();
    // a planned check is no work: what hangs under it counts as under what it checks
    const isCheck = (b) => Boolean(b && ((b.labels || []).includes('reality-check') || (b.metadata || {}).reality_check_for));
    const above = (b) => b.parent || b.id.replace(/\.[^.]*$/, '');
    for (const b of byId.values()) {
      if (isCheck(b)) continue;
      let up = above(b);
      for (let i = 0; i < 9 && isCheck(byId.get(up)) && above(byId.get(up)) !== up; i++) up = above(byId.get(up));
      if (up !== b.id) ctx.kids.set(up, [...(ctx.kids.get(up) || []), b.id]);
    }
  }
  const out = [...(ctx.kids.get(id) || [])];
  if (deep) for (let i = 0; i < out.length; i++) out.push(...(ctx.kids.get(out[i]) || []).filter((x) => x !== id && !out.includes(x)));
  return out;
}
const isBegun = (b) => Boolean(b && (b.started_at || b.status === 'in_progress'));
// where each item under one stands, by its mark or else its status, those in `skip` and what is under them left out of the text:
// { begun: whether anything under it is, up: whether one is merged or further, text }
const STANDS = ['marked verified', 'live', 'merged', 'started', 'blocked', 'put off', 'not started', 'closed', 'cut'];
function workUnder(id, byId, ctx, skip = []) {
  const below = under(id, byId, ctx, true);
  const not = new Set(skip.filter((x) => below.includes(x)).flatMap((x) => [x, ...under(x, byId, ctx, true)]));
  // neither cut nor merely there; a mark, closed and blocked say that it was taken up
  const begun = (x) => { const b = byId.get(x); const st = G.viewState(b); return st !== 'cut' && Boolean(st || isBegun(b) || ['closed', 'blocked'].includes(b.status)); };
  const stands = (x) => {
    const b = byId.get(x);
    const mark = { verified: 'marked verified', deployed: 'live', merged: 'merged', cut: 'cut' }[G.viewState(b)];
    return mark || { closed: 'closed', blocked: 'blocked', deferred: 'put off' }[b.status] || (isBegun(b) || under(x, byId, ctx, true).some(begun) ? 'started' : 'not started');
  };
  const all = below.filter((x) => !not.has(x)).map((x) => ({ id: x, word: stands(x) }));
  const by = STANDS.map((word) => [all.filter((x) => x.word === word).map((x) => x.id), word]).filter(([ids]) => ids.length);
  return { begun: below.some(begun), up: all.some((x) => STANDS.indexOf(x.word) < 3),
    text: all.length ? `under it ${by.map(([ids, word]) => `${all.length > UNDER_MOST ? ids.length : list(ids.map(shortId))} ${word}`).join(', ')}` : '' };
}
const isUp = (f) => ['merged', 'deployed', 'verified'].includes(f.st);

// One item's part of the reason, in words
function reasonOf(f, below, first, sources, ctx) {
  const name = `item ${shortId(f.id)}`;
  if (!f.bead) return `${name}: not in the tracker`;
  if (f.st === 'cut') return `${name}: ${cutHolds(f, sources, ctx) ? 'cut on a record' : f.cutOn ? 'cut, on the word it was asked with' : f.cutUnread ? 'cut, and the record of it could not be read here' : 'cut, and no word of yours says so'}`;
  const out = [];
  if (f.st) out.push(f.st === 'merged' ? 'merged' : 'live');
  else if (!f.seen.length && !f.tests.length && f.bead.status !== 'closed') out.push(isBegun(f.bead) || below.begun ? 'started' : f.bead.status === 'open' ? 'not started' : '');
  if (f.bead.status === 'closed' && !first) out.push('closed');
  if (f.bead.status === 'deferred' && !first) out.push('put off by the team');
  const passed = [[f.seen, 'passed'], [f.tests, 'passed only in a test run'], [f.files, 'passed only by reading a file'], [f.untold, 'passed, and nothing tells whether it looked at the product'], [f.waived, 'waived, which is no pass'], [f.moved, 'passed, but where it was checked is described otherwise since, so that it no longer counts'], [f.odd, 'passed, but not so that it counts'], [f.failed, 'failed']].filter(([ns]) => ns.length);
  if (f.unread) out.push('its proof is not on this machine');
  else if (f.problem) out.push('its passes cannot be counted');
  else if (!f.total) out.push('names nothing to check it by');
  else if (!passed.length) out.push(f.total > 1 ? `none of its ${f.total} criteria has a pass` : 'its one criterion has no pass');
  else out.push(...passed.map(([ns, how]) => `${criteria(ns)} ${how}`), ...(f.none.length ? [`${criteria(f.none)} ${f.none.length > 1 ? 'have' : 'has'} no pass`] : []));
  if (f.waits === WAITS) out.push('a change of it waits to be installed');
  else if (f.waits) out.push(f.waits);
  else if (f.later) out.push('its last change came after what its passes checked');
  if (below.text) out.push(below.text);
  return `${name}: ${out.filter(Boolean).join(', ')}`;
}

// By whom it was put off: the owner, on a word of theirs that holds, else the team. -> { state, more }
function putOff(row, ctx) {
  const { later } = row.flags;
  if (!later) return { state: 'put off by the team', more: '' };
  const w = wordFor(later, row, ctx);
  if (w.kind === 'owner') return { state: 'put off by you', more: `, on your word of ${w.day || 'a day not on record'} (${later})` };
  if (w.kind === 'issue') return sourcesOf(row).includes(later) ? { state: 'put off in the ask itself', more: ` (${issueText(later)})` } : { state: `put off in ${issueText(later)}`, more: '' };
  if (w.kind === 'unread') return { state: 'put off', more: ` on ${later}, which could not be checked here` };
  return { state: 'put off by the team', more: w.kind === 'elsewhere' ? ` (${later} is your word about something else)` : w.kind === 'not owner' ? ` (${later} is no word of yours that holds)` : `, in the plan ${later}` };
}

// The word that takes an ask back: the owner's, about the ask's own item, and not the one it was asked with
function dropWord(row, ctx) {
  const name = row.flags.dropped;
  const w = wordOf(name, row.items[0], ctx);
  if (w.kind === 'owner' && !row.items.length) return { ...w, kind: 'elsewhere', why: 'the ask has no item, so no record can name it: give it one, and cut that on the owner\'s record' };
  const why = w.kind === 'owner' && askedBy(name, row.items[0], askedWith(row), ctx);
  return why ? { ...w, kind: 'elsewhere', why } : w;
}
// the word the ask's own item was cut on, which is not the one it was asked with either
function cutWord(name, row, ctx) {
  const w = wordOf(name, row.items[0], ctx);
  const why = w.kind === 'owner' && askedBy(name, row.items[0], askedWith(row), ctx);
  return why ? { ...w, kind: 'elsewhere', why } : w;
}

// How one ask stands -> { state, where, works, dropped, later, cut, ok }. It works only when every item of its row is proven
// (factsOf done) and no change of it waits to be installed; an item cut on a record no longer counts, the ask's own always
// does. dropped: the owner's own word took it back. state: where, without its reason and the record it names.
function standingOf(row, byId, ctx) {
  const ask = byId.get(row.items[0]);
  const { dropped } = row.flags;
  const word = dropped ? dropWord(row, ctx) : null;
  if (word && word.kind === 'owner') return { state: LEFT, where: `${LEFT}, on your word of ${word.day} (${dropped})`, works: false, dropped: true, later: dropped };
  let told = [];
  const end = (parts, more = '') => { const state = parts.filter(Boolean).join('; '); return { state, where: `${state}${more}`, works: false, told: told.map((f) => f.id) }; };
  if (!ask) {
    if (row.items.length) return { state: 'not known', where: NO_BEAD, works: false };
    const off = row.flags.later ? putOff(row, ctx) : null;
    return { ...end([NO_ITEM, 'not started', off && off.state], off ? off.more : ''), later: row.flags.later };
  }
  const own = G.stateOf(ask);
  let cut = null;
  if (own === 'cut') {
    const from = cutUnder(ctx.root, ask, ctx.team);
    // what was read once stands where this machine cannot read it
    cut = from.later || row.flags.cut || row.flags.later || null;
    const w = cut ? cutWord(cut, row, ctx) : null;
    if (w && w.kind === 'owner') return { state: LEFT, cut, where: `${LEFT}, on your word of ${w.day} (${cut})`, works: false, dropped: true, later: cut };
    if (w && w.kind === 'unread') return { state: 'left out', cut, where: `left out on ${cut}, which could not be checked here`, works: false, later: cut };
    if (!cut && from.unread) return { state: 'left out', where: 'left out, on a record that is not on this machine', works: false };
  }
  const sources = askedWith(row);
  const items = row.items.map((id) => factsOf(id, byId, ctx));
  const count = items.filter((f, i) => i === 0 || f.st !== 'cut' || !cutHolds(f, sources, ctx));
  const below = new Map(items.map((f) => [f.id, workUnder(f.id, byId, ctx, row.items)]));
  const r = stateOfRow(row.items, byId, '', () => false, ctx);
  const ok = hash(r.marks.join('+'));
  const on = `works${r.since ? `, seen on ${r.since}` : ''}`;
  if (!r.waits && count.every((f) => f.done)) return { state: 'works', where: on, works: true, ok };
  // seen to work once, by a machine that has the proof, and no mark moved since
  if (r.waits !== WAITS && row.flags.ok === ok && count.every((f) => f.done || f.unread)) return { state: 'works', where: get(row, row.col['where it stands']) || on, works: true, ok };
  // where the row names the ask's item alone and nothing is proven on that, the proof may be on what stands under it
  const kids = row.items.length === 1 && !items[0].seen.length ? under(ask.id, byId, ctx).map((id) => factsOf(id, byId, ctx)) : [];
  for (const f of kids) below.set(f.id, workUnder(f.id, byId, ctx));
  told = kids.filter((f) => f.st || f.seen.length || f.tests.length || below.get(f.id).up);
  // the rest under it is told by where each stands
  const rest = told.length ? workUnder(ask.id, byId, ctx, told.map((f) => f.id)).text : '';
  const upUnder = [...below.values()].some((x) => x.up);
  const level = (f) => (f.st === 'merged' ? 1 : isUp(f) ? 2 : 0);
  const any = upUnder || [...count, ...kids].some((f) => isUp(f) || f.seen.length);
  const part = any && (upUnder && !count.every(isUp) || kids.some(isUp) || count.some((f) => f.seen.length) || new Set(count.map(level)).size > 1);
  const allSeen = count.every((f) => f.looked);
  const closed = ask.status === 'closed';
  const begun = !closed && items.some((f) => isBegun(f.bead) || below.get(f.id).begun);
  const base = !any ? (begun ? 'started' : '') : part && !allSeen ? 'in part' : level(count[0]) === 1 ? 'merged' : r.waits ? 'live' : 'live but not seen working';
  const far = r.waits && base && base !== 'merged' ? `${base}, and ${r.waits}` : base;
  const reason = any || items.length > 1 || items.some((f) => f.tests.length || f.files.length || f.untold.length || f.odd.length || f.moved.length || below.get(f.id).text)
    ? [...items.map((f, i) => reasonOf(f, told.length ? { ...below.get(f.id), text: rest } : below.get(f.id), i === 0, sources, ctx)), ...told.map((f) => reasonOf(f, below.get(f.id), false, sources, ctx))].join('; ') : '';
  const why = reason ? `. ${reason[0].toUpperCase()}${reason.slice(1)}` : '';
  if (own === 'cut') return { ...end([far, 'cut, and not on your word'], why), cut, later: cut };
  if (closed) return end([far, far ? 'closed, and not all of it proven' : 'closed without proof'], why);
  // what was put off is said beside whatever there is of it
  if (ask.status === 'deferred' || row.flags.later) {
    const off = putOff(row, ctx);
    return { ...end([far || 'not started', off.state], `${off.more}${why}`), later: row.flags.later };
  }
  return end([far || 'not started'], why);
}

// The day it was asked -> { day, written, odd }: the day of the owner's words its source holds, else the day its item was
// made. An earlier one written by hand stands (written); odd: what stands there and is no such day.
function askedDay(row, ask, today, ctx) {
  const cell = get(row, row.col.asked);
  const source = sourcesOf(row).map((x) => sourceFor(x, row, ctx)).filter((w) => w.kind === 'owner' && w.day).map((w) => w.day).sort()[0];
  const made = source || day(ask && ask.created_at);
  if (!cell || (row.flags.d && cell === row.flags.d)) return { day: made || row.flags.d || null };
  const said = (/^(\d{4}-\d{2}-\d{2})(?: \(as written\))?$/.exec(plain(cell)) || [])[1];
  // a day the calendar has not (30 February) reads back as another
  if (said && day(said) === said) {
    if (said === made) return { day: made };
    if (said <= today && (!made || said < made)) return { day: said, written: true };
  }
  return { day: made, odd: cell };
}

// What an ask is known by: its own item, or while it has none a mark of the tool's, made from its first words and kept in
// the row's comment, so that it is still the same ask when it is worded otherwise or gets its item.
const keyOf = (row) => row.items[0] || row.flags.ask || `ask-${hash(plain(get(row, row.col['what you asked for'])))}`;
const NO_ITEM_KEY = /^ask-[0-9a-f]{8}$/;

// Every ask of the page: { part, rows: [{ row, words, id, was, items, out, day, written, odd, ...standingOf }], removed, seen,
// settled, cleared, why }, or null where the page neither has the part nor had it. A row is judged with every item it had when
// last seen: out are those taken out of it and neither proven nor cut on the owner's record. removed: [{ id, items }], asks whose row is
// gone and whose whole row, as last seen, is neither proven nor left out by the owner; seen and settled: the tool's list
// from now on. ctx.settle: an ask the Product Manager says was a mistake; cleared: it was taken off; why: it may not be.
function asksOf(lines, byId, ctx) {
  ctx.byId = byId;
  const part = asksPart(lines);
  const { seen: before, sources: from, settled } = askedOn(lines);
  if (!part && !before.size && !settled.length) return null;
  const today = day(ctx.now || new Date());
  const found = part ? part.rows : [];
  const named = new Set(found.flatMap((row) => row.items));
  const itemsOf = (id) => found.filter((row) => keyOf(row) === id || row.flags.ask === id).flatMap((row) => (row.items[0] === id ? row.items : [id, ...row.items]));
  // every source an ask was ever seen with, also before it had its item
  const allSources = (id) => [...new Set([...(from.get(id) || []), ...(part ? part.rows : []).filter((row) => keyOf(row) === id || row.flags.ask === id).flatMap((row) => [...(from.get(row.flags.ask) || []), ...sourcesOf(row)])])];
  // taken out of a row that stays, and not proven since
  const left = (id) => (before.get(id) || []).filter((x) => !itemsOf(id).includes(x) && !leaving([x], byId, ctx, allSources(id)));
  const gone = [...before.values()].filter(([id]) => !itemsOf(id).length && !leaving(before.get(id), byId, ctx, allSources(id)));
  let why = null;
  let cleared = false;
  if (ctx.settle && gone.some(([id]) => id === ctx.settle)) {
    why = settleProblem(ctx.settle, allSources(ctx.settle), ctx);
    cleared = !why;
  } else if (ctx.settle && [...before.keys()].some((id) => itemsOf(id).length && left(id).includes(ctx.settle))) why = `${ctx.settle} is a piece of an ask, and leaves it only with its own proof or cut on the owner's record`;
  const no = new Set([...settled, ...(cleared ? [ctx.settle] : [])].filter((x) => !named.has(x)));
  const rows = found.map((row) => {
    const id = keyOf(row);
    const kept = left(id);
    const sources = allSources(id);
    // cut on a record is a reason; the label alone is none
    const out = kept.filter((x) => !(G.stateOf(byId.get(x)) === 'cut' && cutHolds(factsOf(x, byId, ctx), sources, ctx)));
    const items = [...row.items, ...kept];
    const how = standingOf({ ...row, items, sources }, byId, ctx);
    return { row, id, was: row.flags.ask || null, items, sources, out, words: get(row, row.col['what you asked for']).replace(/\\\|/g, '|'), ...askedDay(row, byId.get(row.items[0]), today, ctx), ...how };
  });
  const removed = gone.filter(([id]) => !no.has(id)).map((items) => ({ id: items[0], items, src: allSources(items[0]) }));
  const seen = new Map(removed.map((x) => [x.id, x.items]));
  // an id that never was an item is not kept: it is a slip of the pen; nor an ask the owner took back, whose row may go
  for (const r of rows) {
    if (r.dropped) continue;
    if (!r.row.items.length) seen.set(r.id, [r.id]);
    else if (byId.has(r.id) || before.has(r.id)) seen.set(r.id, [...new Set([...(seen.get(r.id) || []), ...r.items.filter((x) => byId.has(x) || (before.get(r.id) || []).includes(x)),
      // a cut can be taken back
      ...(before.get(r.id) || []).filter((x) => G.stateOf(byId.get(x)) === 'cut')])]);
  }
  const list = [...seen].map(([id, items]) => { const src = allSources(id); return `${items.join('+')}${src.length ? `=${src.join('+')}` : ''}`; });
  return { part, rows, removed, seen: list, settled: [...no], cleared, why };
}
// Why an ask whose row is gone may not be settled, or null: it may only where no word of the owner's was ever behind it, so that
// it was no ask. A record of theirs that a later one replaced was such a word. That the same ask stands in another row is no reason: nothing on record shows it.
function settleProblem(id, sources, ctx) {
  const holds = sources.find((x) => { const w = wordOf(x, null, ctx); return w.kind === 'issue' || w.replaced || ['owner', 'elsewhere', 'unread'].includes(w.kind); });
  return holds ? `${id} rests on ${holds}: it leaves only with proof that it works, or on the owner's own record about it, so put its row back` : null;
}
// why a row of these items may leave the part: 'works', 'left out' by the owner's word, or null
function leaving(items, byId, ctx, sources = []) {
  const r = standingOf({ items, flags: {}, sources }, byId, ctx);
  return r.works ? 'works' : r.dropped ? 'left out' : null;
}

// Writes where each ask stands and its day. Words written there by hand go to the Note.
function writeAsks(asks, lines) {
  for (const { row, id, where, cut, ok, day: on, written, odd } of asks.rows) {
    const { col } = row;
    row.ask = true;
    if (!row.items.length) row.flags.ask = id;
    if (ok) row.flags.ok = ok; else delete row.flags.ok;
    const cell = get(row, col['where it stands']);
    if (cell && cell !== where && row.flags.w !== hash(cell) && cell !== NO_BEAD) addToNote(row, col.note, cell);
    put(row, col['where it stands'], where);
    row.flags.w = hash(where);
    if (cut) row.flags.cut = cut; else delete row.flags.cut;
    if (written) { put(row, col.asked, `${on} (as written)`); delete row.flags.d; delete row.flags.day; }
    // with no item to take a day from, what is written there stays until there is one
    else if (on) {
      if (odd) { addToNote(row, col.note, odd); row.flags.day = undefined; }
      put(row, col.asked, on);
      row.flags.d = on;
    }
    lines[row.at] = lineOf(row);
  }
}

// The rows of what is planned: every table under a heading with that word and under the headings below it
const sameWords = (s) => String(s).replace(/<!--[\s\S]*?-->/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function plannedRows(lines) {
  const out = [];
  let level = 0;
  lines.forEach((l, i) => {
    if (isTitle(l)) {
      const at = /^#+/.exec(l)[0].length;
      if (level && at <= level) level = 0;
      if (ASKS_LIKE.test(wordsOf(l))) level = 0;
      else if (!level && /\bplanned\b/.test(wordsOf(l))) level = at;
    } else if (level && /^\s*\|/.test(l) && !isRule(l) && !isRule(lines[i + 1])) {
      out.push({ line: i + 1, items: ((COMMENT.exec(l) || ['', ''])[1].split(';')[0]).split(',').map((x) => x.trim()).filter(Boolean), cells: split(l).map(sameWords).filter(Boolean) });
    }
  });
  return out;
}

// The mark on an ask's own item in the tracker, by which an ask with no row is found
const LABEL = 'owner-ask';

// What the Product Manager has to settle of them, and notes: what the tool could not look at, which nobody can settle here
function asksNamed(asks, lines, byId, main, ctx) {
  const out = [];
  const notes = [];
  const rows = asks ? asks.rows : [];
  if (asks && asks.part) {
    for (const title of asks.part.odd) out.push({ kind: 'heading', title });
    for (const line of asks.part.split) out.push({ kind: 'split', line });
  }
  const inMain = new Set(main.flatMap((m) => m.items));
  const planned = rows.length ? plannedRows(lines) : [];
  for (const r of rows) {
    const { words, id } = r;
    const say = (kind, more = {}) => out.push({ kind, words, id, ...more });
    const items = r.row.items;
    const sources = sourcesOf(r.row);
    if (!sources.length) say('no source');
    for (const name of sources) {
      const w = sourceFor(name, r.row, ctx);
      if (w.byWords) notes.push({ kind: 'by words', words, name, about: w.about, id });
      if (w.kind === 'unread') notes.push({ kind: 'unread', words, name, why: w.why });
      else if (w.kind === 'issue') { if (readOn(r.row, ctx)) notes.push({ kind: 'issue', words, name, on: readOn(r.row, ctx) }); else say('unread issue', { name }); }
      else if (w.kind === 'elsewhere') say('source elsewhere', { name, why: w.why });
      else if (w.kind !== 'owner') say('bad source', { name, why: w.why });
      else if (!items.length) notes.push({ kind: 'about', words, name, about: w.about });
    }
    // work older than the words behind it: there may be earlier words
    const made = day((byId.get(id) || {}).created_at);
    if (made && r.day && !r.written && made < r.day) notes.push({ kind: 'older', words, id, made, on: r.day });
    const both = planned.filter((p) => p.items.some((x) => items.includes(x)) || p.cells.includes(sameWords(words)));
    if (both.length) say('planned', { lines: both.map((p) => p.line) });
    // its own item: a piece may well be something the owner has
    const has = r.works || r.dropped ? [] : main.filter((m) => m.items.includes(id) || sameWords(m.feature) === sameWords(words));
    if (has.length) say('has it too', { features: has.map((m) => m.feature) });
    if (!items.length) notes.push({ kind: 'no item', words });
    else if (!byId.has(id)) say('not in the tracker');
    else if (rows.some((x) => x !== r && x.id === id)) say('shared');
    else if (r.works) say(inMain.has(id) ? 'in both' : 'works');
    if (r.later && !r.works) {
      const w = r.cut ? cutWord(r.later, { items: [id], sources: r.sources, flags: {} }, ctx) : wordFor(r.later, r.row, ctx);
      if (w.byWords && !sources.includes(r.later)) notes.push({ kind: 'by words', words, name: r.later, about: w.about, id });
      if (w.kind === 'no plan') say('no plan', { later: r.later });
      else if (w.kind === 'unread') notes.push({ kind: 'unread', words, name: r.later, why: w.why });
      else if (['not owner', 'elsewhere'].includes(w.kind)) say('not your word', { later: r.later, why: w.why });
      else if (w.kind === 'issue' && !sources.includes(r.later) && !readOn(r.row, ctx)) say('unread issue', { name: r.later });
    } else if (/, and not on your word\b/.test(r.where)) say('no record');
    if (r.row.flags.dropped && !r.dropped) {
      const w = dropWord({ ...r.row, sources: r.sources }, ctx);
      if (w.kind === 'unread') notes.push({ kind: 'unread', words, name: w.name, why: w.why });
      else say('not dropped', { later: w.name, why: w.why });
    }
    for (const piece of r.out) out.push({ kind: 'piece', words, id: piece });
    // a piece still in the row that was cut on the words the ask came with, as for the ask itself
    for (const x of items.slice(1)) {
      const f = factsOf(x, byId, ctx);
      if (f.st === 'cut' && f.cutOn && !cutHolds(f, r.sources, ctx)) out.push({ kind: 'cut piece', words, id: x, later: f.cutBy, why: askedBy(f.cutBy, x, r.sources, ctx) });
    }
    if (r.odd || 'day' in r.row.flags) out.push({ kind: 'day', words, id: r.id, odd: r.odd });
    else if (!r.day && !r.dropped) say('no day');
    if (!r.works) {
      // passes that are no look, or of which nothing tells, are to be settled once they alone keep the row; until then they are
      // told. One whose output is only not on this machine may be a look, so nothing is asked while there is one
      const last = r.items.map((x) => factsOf(x, byId, ctx)).filter((f, i) => i === 0 || !cutHolds(f, r.sources, ctx))
        .every((f) => ['deployed', 'verified'].includes(f.st) && f.total > 0 && f.seen.length + f.files.length + f.tests.length + f.untold.length === f.total && !f.away.length && !f.later && !f.waits);
      for (const x of [...r.items, ...(r.told || [])]) {
        const f = factsOf(x, byId, ctx);
        if (f.files.length && last) out.push({ kind: 'file', words, id: x, criteria: criteria(f.files) });
        if (f.tests.length && last) out.push({ kind: 'tests', words, id: x, criteria: criteria(f.tests) });
        const alone = last && r.items.includes(x);
        if (alone && f.untold.length) out.push({ kind: 'untold', words, id: x, missing: f.missing });
        const missing = [...(alone ? [] : f.missing), ...(f.files.length && !last ? [`${criteria(f.files)} passed only by reading a file, which is no look at the product`] : [])];
        if (missing.length) notes.push({ kind: 'proof', words, id: x, missing });
      }
    }
  }
  for (const { id } of asks ? asks.removed : []) out.push({ kind: 'removed', id, words: (byId.get(id) || {}).title || 'an ask that had no item' });
  // a labelled item with no row; one that is proven and stands in what the owner has, or was taken back, needs none
  const labelled = [...byId.values()].filter((b) => (b.labels || []).includes(LABEL));
  const own = new Set([...rows.map((r) => r.id), ...(asks ? [...asks.removed.map((r) => r.id), ...asks.settled] : [])]);
  for (const b of labelled.filter((x) => !own.has(x.id))) {
    const of = rows.find((r) => r.items.includes(b.id));
    if (of) out.push({ kind: 'label on a piece', words: of.words, id: b.id });
    else { const why = leaving([b.id], byId, ctx); if (!why || (why === 'works' && !inMain.has(b.id))) out.push({ kind: 'no row', words: b.title || '', id: b.id }); }
  }
  if ((asks && asks.part) || labelled.length) notes.push({ kind: 'blind' });
  return { out, notes };
}

// What the briefing says of them, from the page as it stands here: { page, rows: [{ id, items, src, words, day, written, state,
// works, dropped, was }], removed: [{ id, items, words }], settled, leaves(items) }. page: whether there is one; leaves: why a row of these
// items would leave, or null. beads: called only where something is asked of them. Throws where they cannot be read.
function asksNow(root, beads, { team, verifyRecord, now } = {}) {
  const pages = localPages(root);
  const page = pages.includes(PAGE) ? PAGE : pages[0];
  const lines = page ? read(root, page).split('\n') : [];
  let known = null;
  const byId = () => known || (known = new Map(beads().map((b) => [b.id, b])));
  const ctx = { root, team, verifyRecord, now };
  const asks = asksPart(lines) || everAsked(lines) ? asksOf(lines, byId(), ctx) : { rows: [], removed: [], settled: [] };
  return { page: Boolean(page), rows: asks.rows.map(({ id, was, items, sources, words, day: on, written, state, works, dropped }) => ({ id, was, items: items.length ? items : [id], src: sources, words, day: on, written, state, works, dropped: Boolean(dropped) })),
    removed: asks.removed.map((x) => ({ ...x, words: (byId().get(x.id) || {}).title || (NO_ITEM_KEY.test(x.id) ? 'an ask that had no item' : x.id) })), settled: asks.settled, leaves: (items, src) => leaving(items, byId(), ctx, Array.isArray(src) ? src : []) };
}

// The page worked out from the records -> { text, named, settled, why }. Writes nothing.
function compute(root, text, beads, { team, verifyRecord, now = new Date().toISOString(), settle = null, env } = {}) {
  let p = parse(text);
  const eol = p.lines[p.head].endsWith('\r') ? '\r' : '';
  const byId = new Map(beads.map((b) => [b.id, b]));
  addNote(p);
  const planned = movePlanned(parse(p.lines.join('\n')), byId);
  p = planned.p;
  const asOfAt = p.lines.findIndex((l) => AS_OF.test(l));
  const first = asOfAt < 0;
  const askedAround = first ? null : AS_OF.exec(p.lines[asOfAt])[1];
  // where the same item has something else to settle, that comes first, and the asks at the next settle
  const other = settle && (p.rows.some((r) => r.items.includes(settle) && (first || ['differs', 'since', 'read'].some((k) => k in r.flags))));
  const ctx = { root, team, verifyRecord, now, env, settle: other ? null : settle };
  const asks = asksOf(p.lines, byId, ctx);
  const named = { unnamed: [], differs: [], since: [], notes: [], unread: [], cut: [], planned: planned.stays, damaged: planned.damaged, asks: [], askNotes: [], around: false };
  let settled = false;
  let why = null;
  // a row that is one part of an ask says how many of its parts work
  const partsOf = (row) => {
    const ask = (asks ? asks.rows : []).find((a) => !a.works && a.items.length > 1 && row.items.some((id) => id !== a.id && a.items.includes(id)));
    const parts = ask ? ask.items.filter((id) => id !== ask.id).map((id) => factsOf(id, byId, ctx)).filter((f) => f.st !== 'cut') : [];
    return parts.length > 1 ? `${parts.filter((f) => f.done).length} of the ${parts.length} parts you asked for work` : '';
  };
  for (const row of p.rows) {
    row.to = Boolean(row.apart);
    const state = get(row, p.col.state);
    if (/^before the team\b/.test(plain(state))) continue;
    const page = stateWord(state);
    const feature = get(row, p.col.feature);
    // the first run: the items the row's comment names, then any other the Proof names; with neither, any the row names
    if (first) {
      const ids = (s) => (s.match(WORDS) || []).filter((w) => byId.has(w));
      row.items = [...new Set([...row.items, ...ids(get(row, p.col.proof))])];
      if (!row.items.length) row.items = [...new Set(ids(row.parts.join(' ')))];
    }
    if (!row.items.length) { row.to = ['live', 'merged'].includes(page); continue; }
    const settling = row.items.includes(settle);
    const waiting = WAITING.find((x) => get(row, p.col.proof).includes(x)) || '';
    const { kept, rest } = proofParts(get(row, p.col.proof), new Set(row.items));
    const old = (row.flags.m || '').split('+');
    const r = stateOfRow(row.items, byId, kept, (i) => first || old[i] === marksOf(byId.get(row.items[i])), ctx, page);
    if (r.unread.length) named.unread.push({ feature, items: r.unread });
    // an item with no mark can stop a row from going up, never from coming down
    const moves = Boolean(r.state) && (!r.unread.length || (RANK[r.state] || 0) < (RANK[page] || 0));
    if (settling) {
      const cell = get(row, p.col.since);
      const dayDiffers = Boolean(cell && r.since) && !plain(cell).startsWith(r.since);
      if (moves && ('differs' in row.flags || 'since' in row.flags || (first && (page !== r.state || dayDiffers)))) settled = true;
      if ('read' in row.flags) settled = true;
      if (moves) { delete row.flags.differs; delete row.flags.since; } else why = `there is no mark on ${r.unread.join(', ')}, so there is nothing to settle to`;
      delete row.flags.read;
    }
    // released once the page and the records agree
    if ('differs' in row.flags && !r.unread.length && page === r.state) delete row.flags.differs;
    const listed = () => named.differs.push({ feature, items: row.items, page: state, records: r.state });
    // after the first run, a row that cannot move and one still to be settled are not touched at all
    if (!first && (!moves || 'differs' in row.flags)) {
      if ('differs' in row.flags && r.state) listed();
      if (row.flags.read) named.notes.push({ feature, items: row.items, note: get(row, p.col.note) });
      continue;
    }
    addToNote(row, p.col.note, rest);
    const keep = [kept, waiting].filter(Boolean).join('; ');
    if (row.flags.read && row.flags.read !== hash(get(row, p.col.note))) delete row.flags.read;
    if (r.state) row.flags.m = r.marks.join('+');
    if (first && !settling && state && r.state && page !== r.state && (moves || !r.unread.length)) row.flags.differs = undefined;
    if ('differs' in row.flags || !moves) {
      if ('differs' in row.flags) listed();
      if (rest) put(row, p.col.proof, keep);
    } else {
      const changes = page !== r.state;
      const cell = get(row, p.col.since);
      // the day: the first run keeps the page's and names a different one, until it is settled or the records move on
      if (r.since) {
        const same = plain(cell).startsWith(r.since);
        if (first && !settling && cell && !same) row.flags.since = r.since;
        if ('since' in row.flags && (same || row.flags.since !== r.since)) delete row.flags.since;
        if ('since' in row.flags) named.since.push({ feature, items: row.items, page: cell, records: r.since });
        else writeSince(row, p.col, r.since);
      }
      if (changes) writeState(row, p.col, r.state);
      put(row, p.col.proof, [r.proof, partsOf(row), r.waits].filter(Boolean).join('; '));
      if (r.bare !== null) row.to = Boolean(r.bare) && ['live', 'merged'].includes(r.state);
      const note = get(row, p.col.note);
      if (changes && state && note && !settling && !first) row.flags.read = hash(note);
    }
    if (row.flags.read) named.notes.push({ feature, items: row.items, note: get(row, p.col.note) });
  }
  for (const row of p.rows) {
    p.lines[row.at] = lineOf(row);
    if (stateWord(get(row, p.col.state)) === 'cut') named.cut.push({ feature: get(row, p.col.feature), items: row.items });
  }
  const inRows = new Set(p.rows.flatMap((r) => r.items));
  if (asks) {
    if (asks.cleared) settled = true;
    if (asks.why) why = asks.why;
    // what stood as its day has been read
    for (const { id, row } of asks.rows) if (id && id === settle && 'day' in row.flags) { delete row.flags.day; settled = true; }
    writeAsks(asks, p.lines);
  }
  ({ out: named.asks, notes: named.askNotes } = asksNamed(asks, p.lines, byId, p.rows.map((r) => ({ items: r.items, feature: get(r, p.col.feature).replace(/\\\|/g, '|') })), ctx));
  // what stands among the asks is no row of what the owner has yet
  const asked = new Set(asks ? [...asks.rows.flatMap((r) => (r.works ? [r.id] : r.items)), ...asks.removed.flatMap((r) => r.items)] : []);
  // a planned row's items are on the page too, built or not
  const onPage = new Set([...inRows, ...planned.items]);
  named.unnamed = beads.filter((b) => ['merged', 'deployed', 'verified'].includes(G.viewState(b)) && !onPage.has(b.id) && !asked.has(b.id) && !(b.metadata || {})[NOTHING]).map((b) => ({ id: b.id, title: b.title || '' }));
  const around = aroundOf(p.lines);
  if (settle === 'text') settled = first || askedAround === around;
  named.around = settle !== 'text' && (first || askedAround === around);
  const dated = `True as of ${day(now)}.`;
  const mark = `<!-- product-map${named.around ? `; read-around=${around}` : ''} -->${asks && (asks.seen.length || asks.settled.length) ? ` <!-- asked: ${asks.seen.join(', ')}${asks.settled.length ? `; settled: ${asks.settled.join(', ')}` : ''} -->` : ''}`;
  if (!first) {
    // one such line: the tool's part of any further one goes, and what else it holds stays
    for (let i = p.lines.length - 1; i > asOfAt; i--) {
      if (!AS_OF.test(p.lines[i])) continue;
      const rest = p.lines[i].replace(ASKED, '').replace(AS_OF, '').replace(DATED, '');
      if (rest.trim()) p.lines[i] = rest.replace(/^[ \t]+/, '');
      // a line of its own goes, with the empty line above it
      else if (p.lines[i - 1].trim()) p.lines.splice(i, 1);
      else { p.lines.splice(i - 1, 2); i--; }
    }
    const line = p.lines[asOfAt].replace(ASKED, '');
    p.lines[asOfAt] = DATED.test(line) ? line.replace(DATED, dated).replace(AS_OF, mark) : line.replace(AS_OF, `${dated} ${mark}`);
  } else {
    const title = p.lines.findIndex((l) => l.startsWith('# '));
    const own = `${dated} ${mark}${eol}`;
    p.lines.splice(title + 1, 0, ...(title < 0 ? [own, eol] : [eol, own]));
  }
  if (settle && !settled && !why) why = settle !== 'text' && !inRows.has(settle) ? `no row of what the owner has names ${settle}` : `nothing waits to be settled for ${settle}`;
  const done = p.lines.join('\n');
  return { text: place(done, p.rows.map((r) => r.to)), named, settled, why };
}

// ---------- the project's repository ----------

function repoOf(root, env, limitMs, clock = Date.now) {
  const deadline = clock() + limitMs;
  const left = () => { const ms = deadline - clock(); if (ms <= 0) throw new Error('it ran out of time'); return ms; };
  const git = (args, { input, extra, ms } = {}) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', input, timeout: ms || Math.min(8000, left()), maxBuffer: 64 * 1024 * 1024, env: { ...env, ...extra, GIT_TERMINAL_PROMPT: '0' }, detached: true });
    // its own process group, so an ssh or a hook that git left behind when it was stopped is stopped too
    if (r.error && r.pid) { try { process.kill(-r.pid, 'SIGKILL'); } catch (err) { /* all gone */ } }
    return r;
  };
  const ok = (args, o) => {
    const r = git(args, o);
    if (r.error && r.error.code === 'ETIMEDOUT') throw new Error(`git ${args[0]} ran out of time`);
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${oneLine((r.stderr || '').trim() || (r.error && r.error.message) || r.status)}`);
    return String(r.stdout).replace(/\n$/, '');
  };
  const isGit = fs.existsSync(path.join(root, '.git'));
  const remote = isGit && git(['remote', 'get-url', 'origin']).status === 0;
  return { git, ok, left, isGit, remote };
}

const read = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch (err) { return null; } };
const IN_INITIATIVE = /^\.delivery\/initiatives\/[^/]+\/(feature-map|product-map)\.md$/;
// the pages among these files: the product map, and a page by customer feature still in an initiative's folder
const pagesAmong = (files, textOf) => files.filter((f) => {
  if (f !== PAGE && !IN_INITIATIVE.test(f)) return false;
  const text = textOf(f);
  return text !== null && (f === PAGE || headAt(text.split('\n')) >= 0);
}).sort();
function localFiles(root) {
  let dirs = [];
  try { dirs = fs.readdirSync(path.join(root, INITIATIVES)); } catch (err) { dirs = []; }
  return [PAGE, ...dirs.flatMap((d) => [`${INITIATIVES}/${d}/feature-map.md`, `${INITIATIVES}/${d}/product-map.md`])];
}
const localPages = (root) => pagesAmong(localFiles(root), (f) => read(root, f));
const several = (pages) => `there are ${pages.length} pages, so none is moved or written: ${pages.join(', ')}`;

// A change of the page that is in the project folder and not on main stops the write: it would be lost or collide.
function uncommitted(repo, branch, paths) {
  if (!repo.isGit) return null;
  const changed = repo.ok(['status', '--porcelain', '--untracked-files=all', '--', ...paths]);
  if (changed) return `${changed.split('\n').map((l) => l.slice(3)).join(', ')} has a change that is not committed in the project folder`;
  if (branch && repo.ok(['log', '--oneline', `refs/remotes/origin/${branch}..HEAD`, '--', ...paths])) return `${paths.join(', ')} has a commit in the project folder that is not pushed`;
  return null;
}

// why a push was turned down, without the address it was sent to
function refusal(stderr) {
  const text = String(stderr || '');
  const said = /^\s*!\s*(\[[^\]]+\]).*?(?:\((.*)\))?\s*$/m.exec(text);
  if (said) return `${said[1]}${said[2] ? ` ${said[2]}` : ''}`;
  return oneLine(text.split('\n').find((l) => l.trim() && !/^(To |error: failed to push)/.test(l)) || 'no reason given').replace(/\S*:\/\/\S+/g, 'the remote');
}

// One commit on top of `base`, made in an index of its own and pushed: the folder's files, index and branch are not
// touched.
function pushCommit(repo, base, branch, files) {
  const index = path.join(os.tmpdir(), `delivery-map-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const extra = { GIT_INDEX_FILE: index };
  try {
    repo.ok(['read-tree', base], { extra });
    for (const [rel, text] of Object.entries(files)) {
      const blob = repo.ok(['hash-object', '-w', '--stdin'], { input: text });
      repo.ok(['update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`], { extra });
    }
    const commit = repo.ok(['commit-tree', repo.ok(['write-tree'], { extra }), '-p', base, '-m', 'product map: brought up to date']);
    // the push leaves time to look at the remote again
    const r = repo.git(['push', '--quiet', 'origin', `${commit}:refs/heads/${branch}`], { ms: Math.max(1000, Math.min(8000, repo.left() - LOOK_MS)) });
    if (r.status === 0) return { pushed: true };
    const late = Boolean(r.error && r.error.code === 'ETIMEDOUT');
    // a push that did not answer may have been taken all the same: the remote says which
    const seen = repo.git(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { ms: LOOK_MS });
    if (seen.status === 0 && repo.git(['merge-base', '--is-ancestor', commit, `refs/remotes/origin/${branch}`], { ms: LOOK_MS }).status === 0) return { pushed: true };
    if (!late) return { pushed: false, why: refusal(r.stderr) };
    if (seen.status === 0) throw new Error('git push ran out of time, and the remote does not have the page');
    throw Object.assign(new Error('git push ran out of time, and the remote could not be read again'), { unsure: true });
  } finally { try { fs.unlinkSync(index); } catch (err) { /* none */ } }
}

function writeHere(root, repo, files) {
  const rels = Object.keys(files);
  const before = rels.map((rel) => [rel, read(root, rel)]);
  try {
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    // a project with no remote keeps its history itself; nothing there waits to be pushed
    if (repo.isGit && !repo.remote) {
      inTurn(root, () => {
        repo.ok(['add', '--', ...rels]);
        repo.ok(['commit', '-q', '-m', 'product map: brought up to date', '--', ...rels]);
      });
    }
  } catch (err) {
    // the page and the index go back as they were, whatever is left of the time
    if (repo.isGit) inTurn(root, () => spawnSync('git', ['-C', root, 'reset', '-q', '--', ...rels], { timeout: 5000 }));
    for (const [rel, text] of before) {
      if (text === null) fs.rmSync(path.join(root, rel), { force: true });
      else fs.writeFileSync(path.join(root, rel), text);
    }
    throw err;
  }
}

// ---------- the whole step ----------

function beadsOf(root, o, left) {
  if ('beads' in o && !o.beads) throw new Error('the tracker did not answer');
  if (o.beads) return o.beads;
  try {
    const bd = o.bd || require('./bd.js').makeBd({ cwd: root });
    if (bd.setTimeout) bd.setTimeout(Math.min(10000, left()));
    return bd.list({ all: true }) || [];
  } catch (err) { throw new Error(`the tracker did not answer: ${require('./bd.js').readError(err)}`); }
}

// The pages at one reading: main's newest commit, or the folder itself where there is no remote.
function reading(root, repo, branch) {
  if (!branch) return { base: null, files: localFiles(root), textOf: (f) => read(root, f) };
  repo.ok(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const base = repo.ok(['rev-parse', `refs/remotes/origin/${branch}`]);
  const files = repo.ok(['ls-tree', '-r', '--name-only', base, '--', '.delivery']).split('\n');
  const textOf = (f) => {
    if (!files.includes(f)) return null;
    const r = repo.git(['show', `${base}:${f}`]);
    if (r.status !== 0) throw new Error(`${f} could not be read on main`);
    return r.stdout;
  };
  return { base, files, textOf };
}

// the project's main, or null where there is no remote
function branchOf(repo) {
  if (!repo.remote) return null;
  const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(repo.git(['ls-remote', '--symref', 'origin', 'HEAD']).stdout || '');
  return m ? m[1] : 'main';
}

function step(root, o) {
  const env = o.env || process.env;
  // where nothing is published, nothing is written
  if (env.DELIVERY_NO_PUBLISH === '1' || !localPages(root).length) return { ok: true, none: true };
  const repo = repoOf(root, env, o.limitMs || LIMIT_MS, o.clock);
  const branch = branchOf(repo);
  let beads = null;
  let refused = null;
  let last = null;
  for (let i = 0; i < TRIES; i++) {
    const { base, files, textOf } = reading(root, repo, branch);
    // the same main again: the push was not beaten to it, it is refused
    if (base && base === last) throw new Error(`push refused: ${refused}`);
    last = base;
    const pages = pagesAmong(files, textOf);
    const dirty = uncommitted(repo, branch, [...new Set([PAGE, ...localPages(root), ...pages])]);
    if (dirty) throw new Error(dirty);
    if (!pages.length) return { ok: true, none: true };
    if (pages.length > 1) throw new Error(several(pages));
    const [from] = pages;
    const text = textOf(from);
    beads = beads || beadsOf(root, o, repo.left);
    const made = compute(root, text, beads, o);
    repo.left();
    if (o.settle && !made.settled) return { ok: false, unknown: true, why: made.why };
    if (from === PAGE && made.text === text) return { ok: true, named: made.named };
    const write = { [PAGE]: made.text, ...(from === PAGE ? {} : { [from]: moved(PAGE, text.includes('\r\n') ? '\r' : '') }) };
    if (o.beforeWrite) o.beforeWrite();
    if (!branch) { writeHere(root, repo, write); return { ok: true, changed: true, named: made.named }; }
    const sent = pushCommit(repo, base, branch, write);
    if (sent.pushed) {
      // the push stands whatever follows: the folder is brought up to it when there is time
      try { require('./follow-main.js').followMain(root, { env, anyBranch: true, netMs: Math.min(8000, repo.left()) }); } catch (err) { /* the next read of the project brings it */ }
      return { ok: true, changed: true, named: made.named };
    }
    refused = sent.why;
  }
  throw new Error(`main moved at each of three tries: ${refused}`);
}

// What the briefing reads: a mark on this host that the last run could not bring the page up to date.
function mark(root, why) {
  try {
    const file = path.join(root, FAILED);
    if (!why) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const ignore = path.join(path.dirname(file), '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    fs.writeFileSync(file, `${why}\n`);
  } catch (err) { /* the caller's own line still says it */ }
}
// null, or { asOf } of the page as it stands here
function failed(root) {
  if (!fs.existsSync(path.join(root, FAILED))) return null;
  const line = localPages(root).flatMap((f) => (read(root, f) || '').split('\n')).find((l) => AS_OF.test(l));
  return { asOf: (/\d{4}-\d{2}-\d{2}/.exec((line && DATED.exec(line) || [''])[0]) || [null])[0] };
}

// Bring the page up to date. Never throws. { ok, none?, changed?, named?, why?, unknown? }
function update(root, o = {}) {
  let r;
  try { r = step(root, o); } catch (err) { r = { ok: false, why: oneLine(err), ...(err.unsure ? { unsure: true } : {}) }; }
  if (!r.unknown) mark(root, r.ok ? null : r.why);
  return r;
}

// What a merge, a deploy or a check adds to its own answer
function said(r) {
  if (!r.ok) return [`product map: not brought up to date (${r.why}); ${r.unsure ? 'whether the page was written is not known' : 'the page is as it was'}`];
  return r.changed ? ['product map: brought up to date'] : [];
}

// What the Product Manager has to settle, read from main's page; writes nothing.
function look(root, o = {}) {
  try {
    const repo = repoOf(root, o.env || process.env, LIMIT_MS, o.clock);
    const branch = branchOf(repo);
    const { files, textOf } = reading(root, repo, branch);
    const pages = pagesAmong(files, textOf);
    if (!pages.length) return { none: true };
    if (pages.length > 1) return { why: several(pages) };
    const why = uncommitted(repo, branch, [...new Set([PAGE, ...localPages(root), ...pages])]);
    return { why, named: compute(root, textOf(pages[0]), beadsOf(root, o, repo.left), o).named };
  } catch (err) { return { why: oneLine(err) }; }
}

module.exports = { update, look, said, failed, proofOf, pageRows, rowsOf, asksNow, ASKS, LEFT, LABEL, PAGE, NOTHING };
