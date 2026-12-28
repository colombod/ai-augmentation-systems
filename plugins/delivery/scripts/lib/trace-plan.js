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
// one key for all the spellings of an id: "fr-1", "FR‑01" and "FR 1" are FR-1 written another way, "F1-2" is F1.2
const canon = (id) => {
  const up = String(id).normalize('NFKC').toUpperCase();
  const m = /^([A-Z]+)[^A-Z0-9]*([A-Z]?)0*(\d+)([A-Z]?)(?:[^A-Z0-9]+0*([A-Z0-9]+))?$/.exec(up);
  return m ? `${m[1]}${m[2]}${m[3]}${m[4]}${m[5] ? `.${m[5]}` : ''}` : up;
};
// The words of a line without what dresses them: tags, marks of code and bold, character codes, signs that are a digit
// or a letter in a ring, letters of another width
const plainOf = (text) => String(text || '')
  .replace(/&#(\d{1,6});/g, (m, n) => String.fromCodePoint(Math.min(+n, 0x10ffff))).replace(/&(?:nbsp|ndash|mdash|hyphen);/g, (m) => (m === '&nbsp;' ? ' ' : m === '&hyphen;' ? '-' : '–'))
  .replace(/(\d)\ufe0f?\u20e3/g, ' ($1) ').replace(/[\u2460-\u24ff\u2776-\u2793]/g, (c) => { const x = c.normalize('NFKC'); return /^\w+$/.test(x) ? ` (${x}) ` : ` ${x} `; })
  .replace(/\u2011/g, '-').normalize('NFKC').replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '').replace(/<\/?(?:a|b|i|u|em|strong|code|span|sup|sub)(?:\s[^<>]*)?>/gi, '').replace(/<\/?[a-z][^<>]*>/gi, ' ').replace(/[*`~\\]/g, '').replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '');

// Finds the ids of some prefixes in any spelling: another hyphen, another case, a space, a dot or an underscore.
// -> { all(text): [{ raw, id, base, point, dotted }], text(text): the text with each written as this file reads it }
function speller(prefixes) {
  const some = [...prefixes].sort((a, b) => b.length - a.length || byText(a, b)).join('|');
  const re = new RegExp(`(?<![A-Za-z0-9_]|[A-Za-z]-)(${some})([\\s\\p{Pd}\\u2212_.]{0,3})([A-Z]?)(\\d+)([a-z]?)(?:([.\\-\\u2010_])(\\d{1,2}|[a-z]))?(?![A-Za-z0-9_])`, 'giu');
  const parts = (m) => {
    // one letter, a space and a number are words, unless the letter is a capital
    if (m[1].length === 1 && /\s/.test(m[2]) && m[1] !== m[1].toUpperCase()) return null;
    const base = `${m[1].toUpperCase()}${m[1].length === 1 && !m[2] && !m[3] ? '' : '-'}${m[3].toUpperCase()}${m[4]}${m[5].toLowerCase()}`;
    return { raw: m[0], id: m[7] ? `${base}.${m[7].toLowerCase()}` : base, base, point: m[7] || null, dotted: m[6] === '.', at: m.index };
  };
  return {
    all: (text) => [...plainOf(text).matchAll(re)].map(parts).filter(Boolean),
    // the id a text begins with, as it stands there
    first: (text) => { re.lastIndex = 0; const m = re.exec(text); return m && m.index === 0 ? parts(m) : null; },
    text: (text) => String(text || '').replace(/\u2011/g, '-').replace(re, (...m) => { const x = parts(Object.assign(m, { index: 0 })); return x ? x.id : m[0]; }),
  };
}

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

function byText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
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
// head of their own belong to the table above them; `headless` on the list: rows with no table above them.
function tablesOf(lines) {
  const out = Object.assign([], { headless: [] });
  const isRow = (l) => Boolean(l) && l.line.trim().startsWith('|');
  const isRule = (l) => Boolean(l) && /^\s*\|?[\s:|-]+\|?\s*$/.test(l.line) && l.line.includes('-') && l.line.includes('|');
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i])) continue;
    let t = null;
    if (isRule(lines[i + 1])) { t = { head: splitCells(lines[i].line).map((c) => bare(c).toLowerCase()), at: lines[i].n, rows: [] }; out.push(t); i += 2; } else { t = out[out.length - 1]; if (!t || !t.near) { t = { head: [], rows: [] }; out.headless.push(t); } }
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
// "1) ... 2) ..." in its text. Any other line under it that begins with a number, a letter with a mark, or a word with a
// number and a mark, whatever stands before it, is told as `again`, the line's number.
const POINT = /^(\s*)(?:[-*]\s+)?\(?(\d{1,2}|[a-z])[.)]\s+(\S.*)$/;
const rankOf = (m) => (/\d/.test(m) ? +m : m.charCodeAt(0) - 96);
const marksIn = (text) => uniq([...String(text).matchAll(/(?:^|[\s(>|*])(\d{1,2}|[A-Za-z]|[ivxIVX]{2,4})\)|(?:^|[\s>|*;])(\d{1,2})\.\s+(?=\S)/g)].map((m) => m[1] || m[2]));
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'];
// what may follow a mark: "1" -> 2, "b" -> c, "i" -> j or ii
const next = (m) => { if (/^\d+$/.test(m)) return [String(+m + 1)]; const at = ROMAN.indexOf(m.toLowerCase()); const up = m === m.toUpperCase(); return [m.slice(0, -1) + String.fromCharCode(m.charCodeAt(m.length - 1) + 1), ...(at >= 0 ? [up ? String(ROMAN[at + 1]).toUpperCase() : ROMAN[at + 1]] : [])]; };
// two marks that follow one another, in one text and in their order: "(b) ... (c)", "1/ ... 2/", "(1a) ... (1b)", "ii: ... iii:"
function listed(text) {
  const seen = [...plainOf(text).matchAll(/(?<![^\s([{>|;,/])(\d{1,3}[a-z]?|[A-Za-z]|[ivx]{2,5}|[IVX]{2,5})(?:[)\]}]|[.:/](?=\s|$)|\s\p{Pd}(?=\s))/gu)].map((m) => m[1]);
  return seen.some((m, i) => next(m).some((x) => seen.indexOf(x, i) >= 0));
}
const MARK = '(?:[)\\]}>:|]|[.\\p{Pd}/=](?=\\s|$))';
const NUMBERED = new RegExp(`^(?:\\d|(?:\\p{L}|[ivx]{2,6}|[IVX]{2,6})\\s*${MARK})`, 'u');
const WORDED = new RegExp(`^(?:[A-Za-z]{1,12}[\\s\\p{Pd}_.#]{0,3}\\d+[a-z]?(?:[.-]\\w+)*\\s*(?:${MARK}|$)|(?:step|point|part|criterion|case|item|number|no|rule|phase|stage|condition|requirement)\\b[\\s.#]{0,3}(?:\\d|[a-z]\\b))`, 'iu');
const undress = (text) => String(text).replace(/^[^\p{L}\p{N}]*(?:\[[ xX]\])?[^\p{L}\p{N}]*/u, '');
// a cell that counts: "1", "b)", "AC-2", "Goal 3", "2. words"
const COUNT = /^((?:\p{L}+[\s\p{Pd}_.#]{1,3}){0,2}?|\p{L}{1,12})(\d+\p{L}?|\p{L}|[ivx]{2,5}|[IVX]{2,5})(?:[^\p{L}\p{N}]*$|\s*[)\]:]|\.\s)/u;
const IDS = speller(['[A-Z]{1,5}']);
const likeIds = (text) => IDS.all(text).map((x) => x.id);
// Whether a line under a requirement begins with something that counts. ids: the requirement's own, and those of the plan
// (a line that begins with another requirement is about that one).
function counts(line, own, isReq) {
  if (/<ol\b/i.test(line)) return true;
  return String(line).split(/<br\s*\/?>|<\/?(?:li|p|div|tr|td)\b[^>]*>/i).some((part) => {
    const text = undress(plainOf(part));
    const [x] = IDS.all(text).filter((y) => y.at === 0);
    if (x && own.some((o) => canon(x.base) === canon(o) || (canon(x.base).length === canon(o).length + 1 && canon(x.base).startsWith(canon(o)) && !isReq(x.base, true)))) return Boolean(x.point) || /[a-z]$/.test(x.base) && !own.includes(x.base) || NUMBERED.test(undress(text.slice(x.raw.length)));
    if (x && !x.point && isReq(x.base)) return false;
    return NUMBERED.test(text) || WORDED.test(text);
  });
}

// Lines under one requirement that begin with the same words and then another number or letter: "Goal 1" and "Goal 2",
// "AC-1" and "AC-2", "**A**" and "**B**". -> the line's number of the first, or null. A line about a listed requirement,
// or one told below as an id, is no such line.
function siblings(lines, isReq) {
  const groups = new Map();
  for (const l of lines) {
    const text = undress(plainOf(l.line));
    if (IDS.all(text).some((x) => x.at === 0 && isReq(x.base, true))) continue;
    const m = /^((?:\p{L}+[\s\p{Pd}_.#(]{1,3}){0,3}?|\p{L}{1,12})(\d+\p{L}?|\p{L}|[ivx]{2,5}|[IVX]{2,5})(?![\p{L}\p{N}'’])/u.exec(text);
    if (!m) continue;
    const words = m[1].toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();
    const kind = /\d/.test(m[2]) ? '1' : m[2] === m[2].toLowerCase() ? 'a' : 'A';
    const key = `${words} ${kind}`;
    const g = groups.get(key) || groups.set(key, []).get(key);
    g.push({ n: l.n, mark: m[2] });
  }
  // "A room" and "I want" begin with words: without a word before them, another letter has to be there too
  const found = [...groups].filter(([key, g]) => { const marks = uniq(g.map((x) => x.mark)); return marks.length > 1 && !(key.startsWith(' ') && marks.every((m) => /^[AI]$/i.test(m))); }).map(([, g]) => g[0].n);
  return found.length ? Math.min(...found) : null;
}

// lines: what stands under the requirement; title: its own words -> { points, again }
function pointsUnder(id, title, line, lines, { own = [id], isReq = () => false } = {}) {
  const points = []; let again = null; let words = title; const rest = [];
  for (const l of lines) {
    const m = !l.code && !l.apart && l.heading === null && POINT.exec(l.line);
    const last = points[points.length - 1];
    if (m && (last ? /\d/.test(m[2]) === last.number && rankOf(m[2]) === last.rank + 1 && m[1].length === last.indent : /^[1a]$/.test(m[2]))) {
      points.push({ id: `${id}.${m[2]}`, text: bare(m[3]), line: l.n, number: /\d/.test(m[2]), rank: rankOf(m[2]), indent: m[1].length });
      if (listed(l.line)) again = again || l.n;
    } else if (l.more || counts(l.line, own, isReq) || (l.apart && listed(l.line))) again = again || l.n;
    else {
      if (!l.code && !l.apart) words += `\n${l.line}`;
      rest.push(l);
    }
  }
  again = again || siblings(rest, isReq);
  const [, ...more] = String(title).split(/<br\s*\/?>/i);
  if (!listed(words) && !more.some((x) => counts(x, own, isReq))) return { points, again };
  const marks = marksIn(words);
  const ranks = marks.map(rankOf);
  const plain = marks.length > 1 && marks.every((m) => /^(?:\d+|[a-z])$/.test(m) && /\d/.test(m) === /\d/.test(marks[0])) && ranks.every((x, i) => x === i + 1);
  if (points.length || !plain) return { points, again: again || line };
  return { points: marks.map((m) => ({ id: `${id}.${m}`, text: '', line })), again };
}

// a requirement's points, with those of its parts ("**F1a. ...**") in place of the parts
function pointsOf(q, isReq) {
  const own = pointsUnder(q.id, q.words, q.line, q.lines, { isReq });
  const out = { points: own.points, again: own.again };
  for (const x of q.parts || []) {
    const mine = pointsUnder(x.id, x.text, x.line, x.lines, { own: [x.id, q.id], isReq });
    out.points = [...out.points, ...(mine.points.length > 1 ? mine.points : [{ id: x.id, text: x.text, line: x.line }])];
    out.again = out.again || mine.again;
  }
  return { ...out, points: out.points.map(({ id, text, line }) => ({ id, text, line })) };
}

// A held line that begins with a date, right under a line of text, may only be the rest of that sentence. The text alone
// cannot tell that from a point, so the line stays held and the note about it (lib/trace.js) says how to clear it.
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DAY = '(?:3[01]|[12]\\d|0?[1-9])';
const DATED = new RegExp(`^\\s*${DAY}(?:\\s?[–-]\\s?${DAY})?\\s+${MONTH}(?![\\p{L}\\p{N}])`, 'u');
function datedUnderText(lines, n) {
  const at = lines.findIndex((l) => l.n === n);
  const [above, l] = [lines[at - 1], lines[at]];
  const text = (x) => Boolean(x) && !x.code && x.heading === null && x.line.trim() !== '' && !x.line.trim().startsWith('|');
  return text(l) && text(above) && above.n === n - 1 && DATED.test(l.line);
}

// ---------- the requirements ----------

const LIST = '^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[ xX]\\]\\s+)?';
const ENTRY = new RegExp(`${LIST}(?:[\`*_]*(${BASE})[\`*_]*(?:\\s*\\([^)]*\\))?[\`*_]*\\s*(?:—|–|-|:|\\.)[\`*_]*\\s+|[\`*_]+(${BASE})[:.]?[\`*_]+\\s+)(.*)$`);
const HEADING = new RegExp(`^(?:\\d+[.)]\\s+)?[\`*_]*(${BASE})(?=[\\s\`*_.:)\\-—–]|$)[\`*_]*(?:\\s*(?:[.:)]|—|–|-))?[\`*_]*\\s*(.*)$`);
// a line that begins with an id: a heading, a list line, a table row, or a paragraph that says "FR-1: ..."
const BEGINS = [new RegExp(`^#{1,6}\\s+(?:\\d+[.)]\\s+)?[\`*_~]*(${LIKE})`), new RegExp(`${LIST}[\`*_~]*(${LIKE})`), new RegExp(`^\\s*\\|[\\s\`*_~]*(${LIKE})`), new RegExp(`^[\\s>]*[*_\`~]*(${LIKE})[*_\`~]*(?:[:.]|\\s*[—–])[*_\`~]*\\s`), new RegExp(`^[\\s>]*\\*\\*(${LIKE})`)];
// the plan's own closing mark of a heading: "— delivered", with nothing after it but a remark in brackets
// or after a comma
const DELIVERED = /\s[—–-]\s*(?:already\s+)?(?:delivered|shipped)\s*(?:\([^()]*\)|,.*)?[.\s]*$/i;
// A word like an id: letters and a number ("Req-7", "F7"), or capitals with a hyphen ("FR-IMPORT"). ID_LINE: a heading or
// a list line that begins with one and has a colon or a dash after it.
const ID_LIKE = '(?:[A-Za-z]{1,12}(?:-[A-Za-z]{1,12})*-?\\d+[A-Za-z]?(?:\\.\\w+)*|[A-Z]{2,12}(?:-[A-Z0-9]+)+)(?![\\p{L}\\p{N}])';
const ID_LINE = new RegExp(`^\\s*(?:#{1,6}|[-*+]|\\d+[.)])\\s+(?:\\[[ xX]\\])?[^\\p{L}\\p{N}]*(${ID_LIKE})[\\])"]*\\s*(?:\\([^)]*\\)\\s*)?(?::|\\p{Pd}\\s)`, 'u');
// whether what a line begins with is one id, and not a list or a span of them
const single = (text) => { const m = LEAD.exec(String(text).replace(/^[\s`*_]+/, '')); const ids = m ? idsIn(m[0]) : []; return ids.length < 2 || ids.odd; };

// The requirements a prd.md defines, in the three forms plans use: a table with a column for the id and one named
// Requirement; a list line "- `FR-1` — text"; a heading "### F1. Title". names: the other initiatives, whose ids written
// "name/FR-1" are not this plan's.
// -> { reqs: [{ id, text, line, points: [{ id, text, line }], again?, also?: [{ text, line }], second?: [{ text, line }],
//      delivered?, wrap? }], parts: Map part id -> its requirement, unread: [{ id, line, why, text }], others: { prefix: lines },
//      prefixes: Set, blocks: Map id -> all the words the plan writes under it }
function requirementsOf(text, { names = [] } = {}) {
  const lines = linesOf(text);
  const first = readPlan(lines, new Set(['FR', 'NFR']), names);
  return first.prefixes.size > 2 ? readPlan(lines, first.prefixes, names) : first;
}

// what stands before the id of a line that begins with one
const BEFORE = /^([\s>]*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|\|\s*)?(?:\[[ xX]\]\s+)?(?:\d+[.)]\s+)?[`*_~]*)(.*)$/;
// prefixes: those whose ids are read in any spelling
function readPlan(all, prefixes, names) {
  const sp = speller(prefixes);
  const spelled = (t) => { const x = sp.first(t); return x && !x.point ? x.base + t.slice(x.raw.length) : t; };
  const lines = Object.assign(all.map((l) => {
    if (l.code) return l;
    const m = BEFORE.exec(l.line);
    return { ...l, was: l.line, line: m ? m[1] + spelled(m[2]) : l.line, heading: l.heading === null ? null : l.heading.replace(/^((?:\d+[.)]\s+)?[`*_~]*)(.*)$/, (x, a, b) => a + spelled(b)) };
  }), { unclosed: all.unclosed });
  const seen = lines.filter((l) => !l.code);
  const forms = { table: [], heading: [], list: [], loose: [] }; // each with the lines that stand under it
  const parts = new Map(); const unread = []; const used = new Set(); const rowOf = new Map();
  for (const t of tablesOf(seen)) {
    const idAt = t.head.findIndex((h) => /^(?:id|#|no\.?|fr|nfr|ref|req(?:uirement)?\.? (?:id|#|no\.?))$/.test(h));
    const textAt = t.head.findIndex((h) => /^(?:(?:non-)?functional )?requirements?$/.test(h));
    // a table of something else may name the requirement each row is about in a column of that name
    if (idAt < 0 || textAt < 0 || t.rows.every((r) => !bare(r.cells[textAt]) || idsIn(r.cells[textAt]).length && !/[a-z]{3}/.test(bare(r.cells[textAt])))) continue;
    const rows = [];
    rowOf.set(t.at, rows);
    for (const r of t.rows) {
      const own = r.was || r.line;
      const id = spelled(bare(r.cells[idAt]));
      used.add(r.n); rowOf.set(r.n, rows);
      const rest = r.cells.filter((c, i) => i !== idAt && i !== textAt);
      const more = { n: r.n, line: '', was: own, heading: null, more: true };
      if (r.not) used.delete(r.n);
      else if (new RegExp(`^(?:${BASE})$`).test(id)) rows.push(forms.table[forms.table.push({ id, text: bare(r.cells[textAt]), line: r.n, own, words: r.cells[textAt] || '', lines: rest.some((c) => listed(c) || /^\W*(?:\d{1,2}|[A-Za-z])[.):]\s/.test(plainOf(c))) ? [more] : [] }) - 1]);
      else {
        // a row with no id, or a number for one, goes on with the requirement above it
        if (rows.length) rows[rows.length - 1].lines.push(more);
        unread.push({ id: id.slice(0, 40) || '(no id)', line: r.n, text: bare(r.cells[textAt]), why: `a row of a requirements table whose id is not read: "${id.slice(0, 40)}"` });
      }
    }
  }
  let under = null; // the requirement whose heading stands above, with its level
  let after = []; // the requirements of the list line or the table above, till the next one or the end of their section
  let floor = 1; let level = 0; // the level of the section those stand in, and of the heading above
  const more = (l) => { if (!l.not && !ASIDE.test(bare(l.section))) after.forEach((q) => q.lines.push({ ...l, apart: true })); };
  // a line that begins with an id as a definition does, in a form that is not read
  const loosely = (l, words) => {
    const x = sp.first(undress(plainOf(words)));
    const rest = x && undress(plainOf(words)).slice(x.raw.length);
    if (!x || x.point || !(l.heading !== null ? /^(?!['’])/ : /^\s*(?:\([^)]*\)\s*)?(?:[:.]|\p{Pd}\s|[\])"]+\s*(?::|\p{Pd}\s))/u).test(rest)) return null;
    const q = { id: x.base, text: bare(undress(rest)), line: l.n, words: rest, lines: [] };
    forms.loose.push(q);
    return q;
  };
  for (const l of lines) {
    if (l.heading !== null) {
      level = l.level;
      const m = single(l.heading) && HEADING.exec(l.heading);
      if (m && !OTHER.test(m[1]) && !l.not) { after = []; under = { id: m[1], text: bare(m[2]), line: l.n, level: l.level, words: m[2], lines: [], parts: [], delivered: DELIVERED.test(l.heading) }; forms.heading.push(under); used.add(l.n); continue; }
      if (l.level <= floor) after = [];
      if (under && l.level < under.level) under = null; else if (under) under.lines.push(l.level === under.level || under.past ? { ...l, apart: true } : l);
      if (under && l.level === under.level) under.past = true; // another section beside it: what counts there is not followed
      more(l);
      if (!l.not) for (const x of uniq([...sp.all(l.heading).filter((y) => !y.point).map((y) => y.base), ...idsIn(l.heading)])) { const q = { id: x, text: '', line: l.n, words: '', lines: [] }; forms.loose.push(q); after = [...after, q]; floor = l.level; }
      continue;
    }
    const b = !l.code && ENTRY.exec(l.line);
    const id = b && single(l.line.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')) && (b[1] || b[2]);
    const starts = id && !OTHER.test(id) && !l.not && !ASIDE.test(bare(l.section));
    if (under && !starts) {
      const part = !l.code && new RegExp(`^\\*\\*(${under.id}[a-z])\\b[.:]?\\s*([^*]*)`).exec(l.line);
      if (part) { under.parts.push({ id: part[1], text: bare(part[2]), line: l.n, lines: [{ ...l, line: l.line.slice(part[0].length).replace(/^\*+/, '') }] }); parts.set(part[1], under.id); used.add(l.n); } else if (!under.past) (under.parts[under.parts.length - 1] || under).lines.push(l); else if (!l.not && !ASIDE.test(bare(l.section))) under.lines.push({ ...l, apart: true });
    }
    if (starts) { after = [{ id, text: bare(b[3]), line: l.n, words: b[3], lines: [], open: true }]; floor = Math.max(level, 1); forms.list.push(after[0]); used.add(l.n); continue; }
    if (rowOf.has(l.n)) { if (after !== rowOf.get(l.n)) { after = rowOf.get(l.n); floor = Math.max(level, 1); } continue; }
    if (!l.line.trim()) continue;
    const [entry] = after;
    if (entry && entry.open && (/^\s+\S/.test(l.line) || l.code)) { entry.lines.push(l); continue; }
    if (entry && entry.open) after = [Object.assign(entry, { open: false })]; // lines after it that are not indented under it
    more(l);
    const q = !l.code && !l.not && !/^\s*\|/.test(l.line) && loosely(l, l.line);
    if (q) after = [...after, q];
  }
  // The table is the list of requirements where a plan has one, and scenarios repeat its ids. Twice is twice in one form.
  const ids = new Set([...forms.table, ...forms.heading, ...forms.list].map((q) => canon(q.id)));
  const uses = new Set([...prefixes, ...[...forms.table, ...forms.heading, ...forms.list].map((q) => prefixOf(q.id))]);
  // a line that begins with an id of the plan's own kind is about that one, and is told below where it is not listed
  const isReq = (id, itself) => ids.has(canon(id)) || (!itself && uses.has(prefixOf(id)));
  const read = new Set(uses);
  const reqs = new Map(); // by the key of the id
  const starts = new Set([...forms.list.map((q) => q.line), ...rowOf.keys()]); // the lines another definition begins on
  const blocks = new Map(); // id -> all the plan writes under it, for a tie to hold on to
  const same = (a, b) => [a, b].map((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).reduce((x, y) => x === y);
  for (const [form, list] of [['table', forms.table], ['heading', forms.heading], ['list', forms.list], ['loose', forms.loose]]) {
    const inForm = new Set();
    for (const q of list) {
      const kept = reqs.get(canon(q.id));
      if (!kept && form === 'loose') continue;
      const { points, again } = pointsOf(kept ? { ...q, id: kept.id } : q, isReq);
      if (!kept) reqs.set(canon(q.id), { id: q.id, text: q.text, line: q.line, points, ...(again ? { again } : {}), ...(q.delivered ? { delivered: true } : {}) });
      else {
        if (inForm.has(kept.id) && form !== 'loose') (kept.also = kept.also || []).push({ text: q.text, line: q.line });
        else if (bare(q.text) && ![kept, ...(kept.second || [])].some((x) => same(x.text, q.text))) (kept.second = kept.second || []).push({ text: q.text, line: q.line });
        // two lists of its points that are not the same, or one in a form that is not read: which of them it asks is not known
        if (points.length && (form === 'loose' || (kept.points.length && kept.points.map((x) => x.id).join() !== points.map((x) => x.id).join()))) kept.again = kept.again || q.line;
        if (points.length > kept.points.length && form !== 'loose') kept.points = points;
        if (again) kept.again = kept.again || again;
        if (!points.length && NUMBERED.test(undress(plainOf(q.words)))) kept.again = kept.again || q.line; // "- F1: 2. two" after F1
        if (q.delivered) kept.delivered = true;
      }
      inForm.add((kept || q).id);
      if (form !== 'loose' || q.text) blocks.set((kept || q).id, bare(`${blocks.get((kept || q).id) || ''} ${blockOf(form, q, all, starts)}`));
    }
  }
  // Every id of a prefix this plan uses, wherever it stands and however it is written, and every line that begins with an
  // id: what is no requirement of the list and no point that is followed is told, once.
  const list = [...reqs.values()];
  const known = new Set([...list.map((q) => q.id), ...parts.keys(), ...list.flatMap((q) => q.points.map((x) => x.id))].map(canon));
  const leadOf = (l) => { const m = BEGINS.map((r) => r.exec(l.line)).find(Boolean) || ID_LINE.exec(plainOf(l.was.replace(/^(\s*)\*(?=\s)/, '$1-'))); return m ? m[1] : null; };
  // the ids a heading holds before a colon: "Feature F7: ..."
  const inHeading = (l) => (l.heading === null || !/:/.test(l.heading) ? [] : [...plainOf(l.heading).split(':')[0].matchAll(new RegExp(`(?<![\\p{L}\\p{N}/-])${ID_LIKE}`, 'gu'))].map((m) => m[0]));
  const over = new Map(); // a line's number -> the requirements it stands under
  for (const q of Object.values(forms).flat()) for (const l of [...q.lines, ...(q.parts || []).flatMap((x) => x.lines)]) if (reqs.has(canon(q.id))) over.set(l.n, [...(over.get(l.n) || []), reqs.get(canon(q.id))]);
  for (const l of seen) { const id = used.has(l.n) ? null : leadOf(l); if (id && !OTHER.test(id) && /^[A-Z]+-?\d/.test(id)) uses.add(prefixOf(id)); }
  const net = speller(uses);
  const foreign = names.length ? new RegExp(`(?<![\\w-])(?:${names.map((n) => n.replace(/[^\w-]/g, '\\$&')).join('|')})/(?:${SPAN})`, 'g') : null;
  const others = {}; const told = new Set(unread.map((u) => canon(u.id)));
  for (const l of seen) {
    const words = plainOf(foreign ? l.was.replace(/[`*]/g, '').replace(foreign, ' ') : l.was);
    const here = net.all(words);
    const spans = idsIn(net.text(words)).filter((id) => uses.has(prefixOf(id)) && !here.some((x) => canon(x.id) === canon(id)));
    const start = leadOf(l);
    const lead = start && !here.some((x) => canon(x.id) === canon(start)) ? start : null;
    if (lead && OTHER.test(lead) && !used.has(l.n) && !/^(?:(?:non-)?functional )?requirements?$/i.test(bare(l.section))) { const p = /^[A-Z]+/.exec(lead)[0]; others[p] = (others[p] || 0) + 1; }
    const begins = (id) => start !== null && canon(start) === canon(id);
    const held = used.has(l.n) ? [] : inHeading(l).filter((id) => id !== lead && !here.some((x) => canon(x.id) === canon(id)));
    for (const id of held) if (OTHER.test(id)) { const p = /^[A-Z]+/.exec(id)[0]; others[p] = (others[p] || 0) + 1; }
    // a line that begins with an id the plan does not list may be a point of what it stands under
    if (start && !used.has(l.n) && !known.has(canon(start))) for (const q of over.get(l.n) || []) q.again = q.again || l.n;
    // a line that begins with a listed id and goes on with a number, a letter with a mark, or two marks in a row
    const [about] = used.has(l.n) || l.not ? [] : net.all(undress(words)).filter((x) => x.at === 0 && !x.point && reqs.has(canon(x.base)));
    if (about) {
      const after = undress(words).slice(about.raw.length);
      const q = reqs.get(canon(about.base));
      const run = net.all(after).some((x) => /^\s*(?:[,/&\p{Pd}]|and|or|to|through)\s*$/u.test(after.slice(0, x.at))); // "FR-1/FR-2", "FR-1 to FR-4"
      if (!run && (listed(after) || NUMBERED.test(undress(after)) || (!/^\s*\|/.test(l.line) && WORDED.test(undress(after))))) q.again = q.again || l.n;
    }
    for (const [id, raw, base, dotted] of [...(lead && !OTHER.test(lead) && !used.has(l.n) ? [[lead, lead, lead.replace(/\.\w+$/, ''), true]] : []), ...held.filter((id) => !OTHER.test(id)).map((id) => [id, id, id, false]), ...here.map((x) => [x.id, x.raw, x.base, x.dotted]), ...spans.map((id) => [id, id, id, false])]) {
      const key = canon(id);
      if (known.has(key)) continue;
      const of = reqs.get(canon(base));
      if (of && key !== canon(base) && (dotted || begins(id))) of.again = of.again || l.n;
      if (told.has(key)) continue;
      told.add(key);
      unread.push({ id: raw.trim(), key, line: l.n, text: bare(l.was).replace(/^[-+#|>\s]+/, '').slice(0, 200), why: l.not ? 'an id in what is not done, that no requirement of this plan has' : begins(id) ? 'a line begins with an id, and is in no form a requirement is read in' : 'an id that is no requirement this plan lists, and no point of one that is followed' });
    }
  }
  // Rows of one table that hold the same listed id as a whole cell, where another column of them counts on from one to
  // another (rows 1 and 6 of a table of questions are no points): "| 1 | F1 | ... |"
  // and "| 2 | F1 | ... |".
  const tables = tablesOf(seen);
  for (const t of [...tables, ...tables.headless]) {
    const rows = new Map();
    for (const r of t.rows) for (const [i, cell] of r.not ? [] : r.cells.entries()) {
      const text = undress(plainOf(cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'))).replace(/[^\p{L}\p{N}]+$/u, '');
      const [x] = net.all(text);
      if (x && !x.point && x.at === 0 && x.raw.trim().length === text.length && reqs.has(canon(x.base))) rows.set(canon(x.base), [...(rows.get(canon(x.base)) || []), { ...r, i }]);
    }
    for (const [key, of] of rows) {
      const columns = new Map(); // column and the words before the count -> the counts
      for (const r of of) r.cells.forEach((cell, i) => {
        const m = i === r.i ? null : COUNT.exec(undress(plainOf(cell)));
        if (m) { const k = `${i} ${m[1].toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim()}`; columns.set(k, (columns.get(k) || new Set()).add(m[2].toLowerCase())); }
      });
      if ([...columns.values()].some((c) => [...c].some((m) => next(m).some((x) => c.has(x))))) reqs.get(key).again = reqs.get(key).again || of[0].n;
    }
  }
  for (const q of list) if (q.again && datedUnderText(seen, q.again)) q.wrap = true;
  if (lines.unclosed) unread.push({ id: null, line: lines.unclosed, text: '', why: 'a code block that is never closed: nothing after this line is read' });
  return { reqs: list.sort((a, b) => byId(a.id, b.id)), parts, unread: unread.sort((a, b) => a.line - b.line || byId(String(a.key || a.id), String(b.key || b.id))), others, prefixes: read, blocks };
}
// Everything a definition says, by the lines of the plan as they stand and not by how they are read, since a line under it
// may read as a requirement of its own ("- AC-1: as CSV"): from a heading to the next one of its level or a higher one; from
// a list line to the next definition that is not indented under it, or the next heading; a table's whole row, with the
// rows that go on with it; a paragraph to its end.
function blockOf(form, q, all, starts) {
  if (form === 'table') return [q.own, ...q.lines.filter((l) => !l.apart).map((l) => l.was)].join('\n');
  const at = all.findIndex((l) => l.n === q.line);
  const indent = (l) => /^\s*/.exec(l.line)[0].replace(/\t/g, '    ').length;
  const ends = (l) => !l.code && (form === 'heading' ? l.heading !== null && l.level <= q.level
    : l.heading !== null || (form === 'list' ? starts.has(l.n) && indent(l) <= indent(all[at]) : !l.line.trim()));
  const rest = all.slice(at + 1);
  const end = rest.findIndex(ends);
  return [all[at], ...(end < 0 ? rest : rest.slice(0, end))].map((l) => l.line).join('\n');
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

module.exports = { requirementsOf, droppedOf, linesOf, idsIn, likeIds, leading, whole, canon, speller, plainOf, prefixOf, byText, byId, uniq, bare, ONE, SPAN, OTHER };
