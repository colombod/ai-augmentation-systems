// scripts/lib/data-names.js — the data a function names: tables, series, kinds of record, files of a store, and the
// fields written with an underscore. For lib/capabilities.js: one capability may write what another reads, with no call
// between them. Read from the text, never run; a name put together at run time is not seen.
//
// A name is taken where its place says what it is (FROM x, `kind: 'x'`, 'x.ndjson', `m.x_y`). Once it is known that way
// anywhere in the product, the same word alone in quotes counts too: `write('snapshot', ...)` names the series that
// another file reads by `_measurement == "snapshot"`.
const N = require('./code-names.js');

const DATA_FILE = /(?:^|[/\\])([\w.-]*[\w-]\.(?:jsonl?|ndjson|csv|tsv|log|db|sqlite3?|ya?ml))$/i;
// not a store of the product's own: every project has them
const COMMON_FILE = /^(?:package(?:-lock)?|tsconfig|composer|settings(?:\.local)?|plugin|marketplace|index|data|config)\.json$/i;
const WRITES = /\b(?:\w*[wW]rite\w*|append\w*|rename\w*|rm\w*|unlink\w*|copyFile\w*)\s*\(/;
const PRIMITIVE = /^(?:string|number|boolean|object|function|array|undefined|null|integer)$/i;
const STORES = /\b(?:\w*[wW]rite\w*|append\w*|update\w*|insert\w*|save\w*|record\w*|store\w*|put\w*|stringify|metadata|run)\b/;
const KIND_KEY = 'type|kind|event|measurement|table|collection|topic|bucket|queue';

// Whether the name before this colon is taken out of a record: { name: x } = record, for ({ name: x } of ...), or in the
// brackets of a function. That reads the field; in { name: x } anywhere else it is written
function takenOut(code, i) {
  for (let from = i; ;) {
    let d = 0; let a = from - 1;
    for (; a >= 0; a--) if (')]}'.includes(code[a])) d++; else if ('([{'.includes(code[a]) && !d--) break;
    if (a < 0 || code[a] !== '{') return false;
    let b = a; for (d = 0; b < code.length; b++) if ('([{'.includes(code[b])) d++; else if (')]}'.includes(code[b]) && !--d) break;
    const before = code.slice(Math.max(0, a - 60), a); const after = code.slice(b + 1, b + 200);
    if (/=\s*$/.test(before)) return false; // a value of its own
    if (/^\s*(?:=(?![=>])|of\b)/.test(after)) return true;
    if (/[(,]\s*$/.test(before) && /^\s*(?:=\s*\{\s*\}\s*)?(?:,[^()]*)?\)\s*(?:=>|\{)/.test(after)) return true;
    if (!/:\s*$/.test(before)) return false;
    from = a; // { meta: { name: x } } = record
  }
}

// Every place one file names data: [{ key, line, dir, quoted }]. key is 'field ready_hash', 'kind settle'...; dir is
// 'write', 'read' or null where it cannot be told; quoted: only a word in quotes, which counts once it is known elsewhere
function scan(an) {
  const out = [];
  const { text, code } = an;
  const put = (what, name, i, dir, quoted, end) => out.push({ key: `${what} ${name}`, line: N.lineAt(an, i), dir, ...(quoted ? { quoted } : {}), ...(end ? { at: [i, end] } : {}) });
  const inString = (i) => code[i] === '\u0001';
  // what is held in a string: tables of SQL, series of a query, field=value
  for (const m of text.matchAll(/\b(FROM|JOIN|INSERT(?: OR [A-Z]+)? INTO|REPLACE INTO|UPDATE|DELETE FROM|(?:CREATE|ALTER|DROP) TABLE(?: IF (?:NOT )?EXISTS)?)\s+["`[]?([A-Za-z_]\w*)/g)) {
    if (inString(m.index)) put('table', m[2], m.index, /^(?:FROM|JOIN)$/.test(m[1]) && !/DELETE\s+$/.test(text.slice(Math.max(0, m.index - 8), m.index)) ? 'read' : 'write');
  }
  for (const m of text.matchAll(/_measurement\s*==\s*\\?["']([\w-]+)/g)) if (inString(m.index)) put('table', m[1], m.index, 'read');
  for (const m of text.matchAll(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b(\s*=(?!=))?/g)) if (inString(m.index)) put('field', m[1], m.index, m[2] ? 'write' : null, !m[2]);
  // a folder of the product's own data: the parts of a path under a dot folder, path.join(root, '.shop', 'orders')
  for (const m of code.matchAll(/\b(?:join|resolve)\(((?:[^()]|\([^()]*\))*)\)/g)) {
    const from = m.index + m[0].indexOf('(') + 1; const parts = []; let p = from;
    for (const x of m[1].split(',')) { const l = /^\s*(['"])(\u0001+)\1\s*$/.exec(x); parts.push(l ? text.slice(p, p + x.length).trim().slice(1, -1) : null); p += x.length + 1; }
    const a = parts.findIndex((x) => x && /^\.(?!(?:local|config|cache|git|claude|npm|ssh)\b)[a-z]/i.test(x)); if (a < 0) continue;
    const l = []; for (let k = a; k < parts.length && parts[k] !== null; k++) l.push(...parts[k].split('/'));
    if (l.length > 1 && !/\.\w+$/.test(l[l.length - 1])) put('folder', l.join('/'), m.index, 'by unit', false, m.index + m[0].length);
  }
  for (const m of code.matchAll(/(['"])\u0001+\1/g)) {
    const s = text.slice(m.index + 1, m.index + m[0].length - 1);
    const f = DATA_FILE.exec(s);
    if (f && !COMMON_FILE.test(f[1])) put('file', f[1], m.index, 'by unit', false, m.index + m[0].length);
    if (!/^[A-Za-z][\w:.-]*$/.test(s) || PRIMITIVE.test(s)) continue;
    const before = code.slice(Math.max(0, m.index - 60), m.index);
    if (new RegExp(`(?:^|[{,\\s])(?:${KIND_KEY})\\s*:\\s*$`).test(before)) put('kind', s, m.index, 'write');
    else if (new RegExp(`(?:^|[.\\s(!&|])(?:${KIND_KEY})\\s*[!=]==?\\s*$`).test(before)) put('kind', s, m.index, 'read');
    else if (/\bPoint\(\s*$/.test(before)) put('table', s, m.index, 'write');
    else put('table', s, m.index, 'by unit', true);
  }
  for (const m of code.matchAll(/(?<![\w$])([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?![\w$])(\s*(?::|(?:\*\*|\|\||&&|\?\?|<<|>>>?|[-+*/%&|^])?=(?![=>])|\+\+|--))?/g)) put('field', m[1], m.index, (m[2] && !(m[2].trim() === ':' && takenOut(code, m.index))) || /(?:\+\+|--)[\w$.]*$/.test(code.slice(Math.max(0, m.index - 60), m.index)) ? 'write' : 'read'); // += and ++ write too
  return out;
}

const READS = /\b(?:read\w*|exists\w*|\w*[sS]tat\w*|parse|load\w*|open\w*)\s*\(/;
// a function that keeps what it makes, so that others can read a field it sets
const stores = (u) => STORES.test(u.code);
// what a function does with the file it names; null: it only says where the file is, and who asks it decides
const dirOf = (u) => (WRITES.test(u.code) ? 'write' : READS.test(u.code) ? 'read' : null);

// The calls of Node's fs that only read the path they are given first
const ONLY_READS = /^(?:(?:readFile|exists|stat|lstat|readdir|access|realpath|opendir|copyFile|cp)(?:Sync)?|createReadStream)$/;
// Whether the path that stands at [a, b) of the code goes to such calls and nowhere else: straight, as a part of
// path.join, or in a constant whose every use between from and to is one. Anything else is a doubt, and false: handed to
// another function, returned, put on an object or in a list, printed, a variable that may be given another value
function onlyRead(an, a, b, from, to, depth = 0) {
  const { code } = an; const before = code.slice(Math.max(from, a - 300), a); const after = code.slice(b, to);
  const own = /\bpath\s*\.\s*(?:posix\s*\.\s*)?$/.exec(before); // the join a folder stands in is told from its own word
  if (own && /^(?:join|resolve)\(/.test(code.slice(a, b))) return onlyRead(an, a - own[0].length, b, from, to, depth);
  const held = /(?<![\w$.])const\s+([\w$]+)\s*=\s*$/.exec(before);
  if (held && /^\s*;/.test(after)) return depth < 4 && usesOnlyRead(an, [held[1]], from, to, depth + 1, a - held[0].length);
  if (!/^\s*[,)]/.test(after)) return false;
  let i = a - 1; let d = 0; let first = true;
  for (; i >= from; i--) {
    if (')]}'.includes(code[i])) d++;
    else if ('([{'.includes(code[i])) { if (!d) break; d--; }
    else if (!d && code[i] === ';') return false;
    else if (!d && code[i] === ',') { if (first && code.slice(i + 1, a).trim()) return false; first = false; }
  }
  if (i < from || code[i] !== '(' || (first && code.slice(i + 1, a).trim())) return false;
  const call = /((?:[\w$]+\s*\.\s*)*)([\w$]+)\s*$/.exec(code.slice(Math.max(from, i - 300), i)); if (!call) return false;
  const on = call[1].replace(/\s/g, ''); const start = Math.max(from, i - 300) + call.index;
  if (/\.\s*$/.test(code.slice(from, start))) return false; // called on what another call gave
  if (/^(?:join|resolve)$/.test(call[2]) && /^path\.(?:posix\.)?$/.test(on)) {
    let e = i; for (d = 0; e < to; e++) if ('([{'.includes(code[e])) d++; else if (')]}'.includes(code[e]) && !--d) break;
    return onlyRead(an, start, e + 1, from, to, depth);
  }
  return first && ONLY_READS.test(call[2]) && (/^(?:fs|fsp|fs\.promises)\.$/.test(on) || (!on && an.units.some((u) => u.imports && /^(?:node:)?fs(?:\/promises)?#/.test(u.imports.get(call[2]) || ''))));
}
// The same for every place between from and to that uses one of these names, but the one that declares it
function usesOnlyRead(an, names, from, to, depth = 0, declared = -1) {
  const l = names.flatMap((n) => [...an.code.slice(from, to).matchAll(new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))].map((m) => [from + m.index, from + m.index + n.length]));
  const uses = l.filter(([a]) => !(declared >= 0 && a > declared && /^\s*const\s+$/.test(an.code.slice(declared, a))));
  return uses.length > 0 && uses.every(([a, b]) => onlyRead(an, a, b, from, to, depth));
}
// What a function does with a path: as dirOf, and 'read' where it writes, but is seen only to read this one. at: where
// the path stands in it; or names, plain: of the constant that holds it, and start: its line, where it stands in u
function dirAt(an, u, { at = null, names = [], plain = null, parent = null, start = 0 }) {
  const dir = dirOf(u); if (dir !== 'write') return dir;
  const home = at && u.kind === 'local' ? u.parent : u; // a constant of a long function is used in all of it
  const from = an.at[home.start - 1]; const to = an.at[home.end] ?? an.code.length;
  return (at ? onlyRead(an, at[0], at[1], from, to) : usesOnlyRead(an, plain || names, from, to, 0, parent ? an.at[start - 1] : -1)) ? 'read' : dir;
}

// The data each unit of a file names: Map(unit -> [{ key, line, dir }]). A constant's names are those of the functions
// that read it.
function namesOf(an, known) {
  if (an.data) return an.data;
  const out = new Map();
  const put = (u, x) => { if (!out.has(u)) out.set(u, []); out.get(u).push(x); };
  const constants = new Map(); const held = new Set();
  for (const x of an.scan || (an.scan = scan(an))) {
    if (x.quoted && !known.has(x.key)) continue;
    const u = N.unitAt(an, x.line); if (!u || u.imports) continue;
    if (u.kind === 'decl' && !u.inside && !/\bfunction\b|=>|\bclass\b/.test(u.code)) { if (!constants.has(u)) constants.set(u, []); constants.get(u).push(x); } else put(u, x);
  }
  const at = (u, c) => { for (let n = u.start; n <= u.end; n++) if (N.unitAt(an, n) === u && c.names.some((w) => new RegExp(`(?<![\\w$.])${w.replace(/\$/g, '\\$')}(?![\\w$])`).test(an.lines[n - 1]))) return n; return u.start; };
  for (const u of an.units) if (!constants.has(u) && u.kind !== 'exports') for (const c of N.callsInFile(an, u)) if (constants.has(c)) for (const x of constants.get(c)) { held.add(c); put(u, { ...x, line: at(u, c), dir: x.dir === 'by unit' ? dirAt(an, u, c) : null }); }
  for (const [u, l] of out) for (const x of l) if (x.dir === 'by unit') x.dir = x.at ? dirAt(an, u, x) : dirOf(u);
  for (const [c, l] of constants) for (const x of l) put(c, { ...x, dir: null, ...(held.has(c) ? { held: true } : {}) }); // held: a function above has it
  an.data = out;
  return out;
}

// the names known by their place anywhere in these files
const vocabulary = (ans) => new Set(ans.flatMap((an) => (an.scan || (an.scan = scan(an))).filter((x) => !x.quoted).map((x) => x.key)));

module.exports = { dirAt, stores, namesOf, vocabulary };
