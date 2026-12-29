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

// The calls of Node's fs that only read the path they are given first, and give back what is in it, its names, what is
// known of it, whether it is there, or nothing: never the path itself or a thing that carries it, as realpath, opendir and
// a stream do, which may be written to further on
const ONLY_READS = /^(?:readFile|readdir|exists|stat|lstat|access|copyFile|cp)(?:Sync)?$/;
const FROM_FS = /^(?:node:)?fs(?:\/promises)?#/;
// the index of the bracket that closes the one at i
const closing = (code, i) => { let d = 0; for (let k = i; k < code.length; k++) if ('([{'.includes(code[k])) d++; else if (')]}'.includes(code[k]) && !--d) return k; return code.length; };
// The call that has [a, b) as one of its arguments, whole: { on: 'fs.', name, first, start, open }, or null
function callOf(an, a, b, from) {
  const { code } = an; if (!/^\s*[,)]/.test(code.slice(b, b + 300))) return null;
  let i = a - 1; let d = 0; let first = true;
  for (; i >= from; i--) {
    if (')]}'.includes(code[i])) d++;
    else if ('([{'.includes(code[i])) { if (!d) break; d--; }
    else if (!d && code[i] === ';') return null;
    else if (!d && code[i] === ',') { if (first && code.slice(i + 1, a).trim()) return null; first = false; }
  }
  if (i < from || code[i] !== '(' || (first && code.slice(i + 1, a).trim())) return null;
  const left = Math.max(from, i - 300); const m = /((?:[\w$]+\s*\.\s*)*)([\w$]+)\s*$/.exec(code.slice(left, i));
  if (!m || /\.\s*$/.test(code.slice(from, left + m.index))) return null; // called on what another call gave
  return { on: m[1].replace(/\s/g, ''), name: m[2], first, start: left + m.index, open: i };
}
// the path at [a, b), with every path.join and path.resolve it is a part of
function whole(an, a, b, from) {
  const own = /\bpath\s*\.\s*(?:posix\s*\.\s*)?$/.exec(an.code.slice(Math.max(from, a - 300), a)); // the join a folder stands in is told from its own word
  if (own && /^(?:join|resolve)\(/.test(an.code.slice(a, b))) return whole(an, a - own[0].length, b, from);
  const c = callOf(an, a, b, from);
  return c && /^(?:join|resolve)$/.test(c.name) && /^path\.(?:posix\.)?$/.test(c.on) ? whole(an, c.start, closing(an.code, c.open) + 1, from) : [a, b];
}
// { name, start } of the constant that is that path and nothing more: const name = path.join(...);
function holder(an, a, b, from) {
  const [x, y] = whole(an, a, b, from); const left = Math.max(from, x - 300);
  const m = /(?<![\w$.])const\s+([\w$]+)\s*=\s*$/.exec(an.code.slice(left, x));
  return m && /^\s*;/.test(an.code.slice(y, y + 300)) ? { name: m[1], start: left + m.index } : null;
}
// Whether a call is one of those of fs, by the name it has there, and asks for nothing more: no entries of a folder, which
// carry its path, and no flag to write
function reads(an, c, b) {
  const { code, text } = an; const imported = (n) => { for (const u of an.units) if (u.imports && u.imports.has(n)) return u.imports.get(n); return null; };
  const at = imported(c.on ? c.on.split('.')[0] : c.name); if (at ? !FROM_FS.test(at) : !c.on) return false;
  if (c.on && !/^(?:fs|fsp|fs\.promises)\.$/.test(c.on)) return false;
  const name = c.on ? c.name : at.slice(at.indexOf('#') + 1); if (!c.first || !ONLY_READS.test(name)) return false;
  if (/^c/.test(name)) { // what it is asked for beside where to: a filter is called with the path
    const end = closing(code, c.open); const cuts = []; let d = 0;
    for (let k = b; k < end; k++) if ('([{'.includes(code[k])) d++; else if (')]}'.includes(code[k])) d--; else if (!d && code[k] === ',') cuts.push(k);
    const more = cuts.length > 1 ? text.slice(cuts[1] + 1, end).trim().replace(/,$/, '') : '';
    return !/^\s*\.\.\./.test(code.slice(cuts.length ? cuts[0] + 1 : end, end)) && /^(?:\d*|\{\s*(?:\w+\s*:\s*(?:true|false|\d+|(['"])[\w-]*\1)\s*(?:,\s*|(?=\})))*\})$/.test(more);
  }
  if (!/^read/.test(name)) return true;
  const end = closing(code, c.open); const m = /^\s*,\s*/.exec(code.slice(b, end)); if (!m || b + m[0].length >= end) return true;
  const i = b + m[0].length; const more = code.slice(i, end);
  if (/^(?:(['"])\u0001*\1|null\b|undefined\b)\s*(?:,|$)/.test(more) || /^(?:async\s+)?(?:function\b|[\w$]+\s*=>|\([^()]*\)\s*=>)/.test(more)) return true;
  if (more[0] !== '{') return false;
  const o = text.slice(i, closing(code, i) + 1);
  return /^\{\s*(?:(?:encoding\s*:\s*(?:(['"])[\w-]*\1|null)|recursive\s*:\s*(?:true|false)|withFileTypes\s*:\s*false|flag\s*:\s*(['"])rs?\2)\s*(?:,\s*)?)*\}$/.test(o);
}
// Whether the path that stands at [a, b) of the code goes to such calls and nowhere else: straight, as a part of
// path.join, or in a constant whose every use between from and to is one. Anything else is a doubt, and false: handed to
// another function, returned, put on an object or in a list, printed, a variable that may be given another value
function onlyRead(an, a, b, from, to, depth = 0) {
  const [x, y] = whole(an, a, b, from); const h = holder(an, x, y, from);
  if (h) return depth < 4 && usesOnlyRead(an, h.name, from, to, depth + 1, h.start);
  const c = callOf(an, x, y, from);
  return Boolean(c) && reads(an, c, y);
}
// the same for every place between from and to that uses this constant, but the one that declares it
function usesOnlyRead(an, name, from, to, depth = 0, declared = -1) {
  const uses = [...an.code.slice(from, to).matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))].map((m) => from + m.index)
    .filter((a) => !(declared >= 0 && a > declared && /^const\s+$/.test(an.code.slice(declared, a))));
  return uses.length > 0 && uses.every((a) => onlyRead(an, a, a + name.length, from, to, depth));
}
// Whether the code at i runs only when a function is called
function inFunction(an, i) {
  const { code } = an; const u = N.unitAt(an, N.lineAt(an, i)); if (!u) return false;
  if (u.parent && ['local', 'command', 'entry'].includes(u.kind)) return true;
  let past = false; // behind a comma or a semicolon an arrow before it is another one's
  for (let k = i - 1, d = 0; k >= an.at[u.start - 1]; k--) {
    if (')]}'.includes(code[k])) d++;
    else if ('([{'.includes(code[k])) {
      if (d) { d--; continue; }
      past = false; if (code[k] !== '{') continue;
      const before = code.slice(Math.max(0, k - 300), k).replace(/\)\s*:[^(){};=]*$/, ')').trimEnd(); if (before.endsWith('=>')) return true;
      if (!before.endsWith(')')) continue;
      let y = before.length - 1; for (let n = 0; y >= 0; y--) if (before[y] === ')') n++; else if (before[y] === '(' && !--n) break;
      if (!/(?:^|[^\w$.])(?:if|for|while|switch|catch|with|await)\s*$/.test(before.slice(0, Math.max(0, y)))) return true;
    } else if (!d && (code[k] === ',' || code[k] === ';')) past = true;
    else if (!d && !past && code[k] === '>' && code[k - 1] === '=') return true;
  }
  return false;
}
// Whether a constant at the top of a file is used there outside any function, by more than its name in the exports: what is
// made of it, LOG = path.join(DIR, 'log'), in a constant, a class, a record or a variable set later, carries its path too
function handedOn(an, h) {
  const n = h.name.replace(/\$/g, '\\$');
  return [...an.code.matchAll(new RegExp(`(?<![\\w$.])${n}(?![\\w$])`, 'g'))].some(({ index: i }) => {
    if ((i > h.start && /^const\s+$/.test(an.code.slice(h.start, i))) || inFunction(an, i)) return false;
    const u = N.unitAt(an, N.lineAt(an, i));
    return !(u && u.kind === 'exports' && /(?:[{,]|exports\s*\.\s*[\w$]+\s*=)\s*$/.test(an.code.slice(0, i).slice(-200)) && /^\s*[,};]/.test(an.code.slice(i + h.name.length, i + h.name.length + 50)));
  });
}
// What a function does with a path: as dirOf, and 'read' where it writes, but is seen only to read this one. at: where
// the path stands in the file, in the function or in a constant outside of it; none: it cannot be followed
function dirAt(an, u, { at = null } = {}) {
  const dir = dirOf(u); if (dir !== 'write' || !at) return dir;
  const home = u.kind === 'local' ? u.parent : u; // a constant of a long function is used in all of it
  const from = an.at[home.start - 1]; const to = an.at[home.end] ?? an.code.length;
  if (at[0] >= from && at[0] < to) return onlyRead(an, at[0], at[1], from, to) ? 'read' : dir;
  const h = holder(an, at[0], at[1], 0);
  return h && !handedOn(an, h) && usesOnlyRead(an, h.name, from, to) ? 'read' : dir;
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
  for (const u of an.units) if (!constants.has(u) && u.kind !== 'exports') for (const c of N.callsInFile(an, u)) if (constants.has(c)) for (const x of constants.get(c)) { held.add(c); put(u, { ...x, line: at(u, c), dir: x.dir === 'by unit' ? dirAt(an, u, x) : null }); }
  for (const [u, l] of out) for (const x of l) if (x.dir === 'by unit') x.dir = dirAt(an, u, x);
  for (const [c, l] of constants) for (const x of l) put(c, { ...x, dir: null, ...(held.has(c) ? { held: true } : {}) }); // held: a function above has it
  an.data = out;
  return out;
}

// the names known by their place anywhere in these files
const vocabulary = (ans) => new Set(ans.flatMap((an) => (an.scan || (an.scan = scan(an))).filter((x) => !x.quoted).map((x) => x.key)));

module.exports = { dirAt, stores, namesOf, vocabulary };
