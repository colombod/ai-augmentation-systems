// scripts/lib/named-by.js — who names a file, anywhere in the product, and what may load it by a name made at run time.
// For lib/capability-retire.js, where a file is printed as named by nobody only when nothing here is found, and for
// lib/capabilities.js (what may use a changed file and is not told). It leans one way: a common word that is also the
// name of a file, or of a folder it stands in, counts as naming it, and a path that cannot be told may be any file of its
// folder. The shapes of paths below only say more about a file: the rule that keeps one off the list is the name.
const path = require('path');
const C = require('./codemap.js');

const isRegister = (f) => /(^|\/)\.delivery\/(features|capabilities)\.json$/.test(f);
// A document ABOUT the product: prose, by where it stands or by its name: a plan, a story, a review, a decision, the
// glossary, a change log. It tells what was meant or done, and uses nothing. A web page, a component, a script and settings
// can load or run a file, so none of them is one, whatever its name or folder: a page history.html, a changelog.js, code in
// a folder of reviews, a spike. A log of a run (ndjson, jsonl, log) is one only among the product's own papers. Ask it only
// of a file the list does not give to a capability: a product may ship such a text
const PROSE = /\.(?:md|markdown|txt|rst|adoc|html?)$/i;
const OWN_PAPERS = /(^|\/)\.(?:delivery|superpowers)\//;
const PAPERS = /(^|\/)docs?\/(?:.*\/)?(?:plans|specs|stories|reviews|sprints|initiatives|decisions|adrs?|rfcs?|retrospectives|postmortems)\//;
const HISTORY = /(^|\/)(?:(?:CHANGELOG|HISTORY|glossary)\.\w+|[\w.-]*(?:retrospective|postmortem)[\w.-]*)$/i;
const PRODUCT_TEXT = /(^|\/)(?:templates|skills|agents|roles|commands)\//;
const isRecord = (f) => !PRODUCT_TEXT.test(f.replace(/^.*\/\.(?:delivery|superpowers)\//, ''))
  && (PROSE.test(f) ? OWN_PAPERS.test(f) || PAPERS.test(f) || HISTORY.test(f) : /\.(?:ndjson|jsonl|log)$/i.test(f) && OWN_PAPERS.test(f));
const lineIn = (text, i) => { let n = 1; for (let k = text.indexOf('\n'); k >= 0 && k < i; k = text.indexOf('\n', k + 1)) n++; return n; };

// ---- by name ----

const WORD = /[A-Za-z0-9_][\w-]*/g;
const SHORT = 5; // in a file of bytes a shorter name is chance
const ON = /^(?:[*?$[{%<]|['"`]\s*\+)/; // a pattern, or a name that is put together: what stands before it is only a start
const stemOf = (name) => name.replace(/(?!^)\.\w+$/, '');
// The folders of the commit that have one of these names: Map(name -> { all: Map(file -> where it names any of them first),
// entries, dirs: [{ dir, parent, entries, by: the same for this one alone }] }); entries: what stands in them, each with
// and without its ending
function foldersNamed(map, names) {
  const out = new Map([...names].map((n) => [n, { all: new Map(), entries: new Set(), dirs: [] }])); const at = new Map();
  for (const f of map.files) {
    const p = f.split('/');
    for (let i = 0; i + 1 < p.length; i++) {
      const x = out.get(p[i]); if (!x) continue;
      const dir = p.slice(0, i + 1).join('/');
      if (!at.has(dir)) { at.set(dir, { dir, parent: p[i - 1] || '', entries: new Set(), by: new Map() }); x.dirs.push(at.get(dir)); }
      for (const e of [p[i + 1], stemOf(p[i + 1])]) { at.get(dir).entries.add(e); x.entries.add(e); }
    }
  }
  return out;
}
// Which folders of one name a text names at [a, b): all of them, unless it goes on to one thing that stands in one of them.
// Then only a folder that the text gives with its parent, and that has no such thing
function namesFolder(x, file, text, a, b) {
  if (x.all.has(file)) return;
  const [, seg] = /^\/([\w@.-]*)/.exec(text.slice(b, b + 200)) || []; const name = (seg || '').replace(/\.+$/, ''); const own = [name, ...(/\.[cm]?jsx?$/.test(name) ? [stemOf(name)] : [])];
  if (!name || ON.test(text.slice(b + 1 + seg.length, b + 9 + seg.length)) || !own.some((n) => x.entries.has(n))) { x.all.set(file, a); return; }
  const [, parent] = /([\w@.-]+)\/$/.exec(text.slice(Math.max(0, a - 100), a)) || [];
  for (const d of x.dirs) if (parent && d.parent === parent && !d.by.has(file) && !own.some((n) => d.entries.has(n))) d.by.set(file, a);
}
// Where each of these names stands as a word of its own, in every file of the commit, read by a rule or not:
// Map(name -> [{ file, index }]). The register is left out: it says whose a file is and uses nothing. only: these files.
// folders: those of foldersNamed, to be filled in the same reading
function find(map, names, only = null, folders = new Map()) {
  const out = new Map([...new Set([...names, ...folders.keys()])].map((n) => [n, []])); const asked = new Set(names);
  const byWord = new Map(); const odd = [];
  for (const n of out.keys()) {
    const m = /^[\x20-\x7e]+$/.test(n) && /[A-Za-z0-9_][\w-]*/.exec(n);
    if (!m) { odd.push(n); continue; }
    if (!byWord.has(m[0])) byWord.set(m[0], []);
    byWord.get(m[0]).push([n, m.index]);
  }
  const unread = map.unread().texts; const within = only && new Set(only); const few = out.size <= 20 ? [...out.keys()] : null;
  for (const texts of [map.texts, unread]) for (const [file, text] of Object.entries(texts)) {
    if (isRegister(file) || (within && !within.has(file)) || (few && !few.some((n) => text.includes(n)))) continue;
    const bytes = texts === unread && text.includes('\0');
    const add = (n, index) => {
      if (bytes && n.length < SHORT) return;
      if (asked.has(n)) out.get(n).push({ file, index });
      if (folders.has(n)) namesFolder(folders.get(n), file, text, index, index + n.length);
    };
    for (const m of text.matchAll(WORD)) {
      let l = byWord.get(m[0]) || (m[0].endsWith('-') && byWord.get(m[0].replace(/-+$/, '')));
      // after a sign written as an escape: \n, %2F
      const cut = l ? 0 : text[m.index - 1] === '\\' ? 1 : text[m.index - 1] === '%' ? 2 : 0;
      if (cut) { l = byWord.get(m[0].slice(cut)); m.index += cut; }
      if (l) for (const [n, k] of l) if (text.startsWith(n, m.index - k) && !/[\w$]/.test(text[m.index - k + n.length] || '')) add(n, m.index - k);
    }
    for (const n of odd) for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) add(n, i);
  }
  return out;
}

// the words that may stand for a file: its name without the ending, and its folder where every folder has such a file
const FOLDERS = /^(?:SKILL\.md|README(?:\.\w+)?|index\.\w+|__init__\.py|__main__\.py|mod\.rs)$/;
function wordsFor(f) {
  const base = path.posix.basename(f); const folder = path.posix.basename(path.posix.dirname(f));
  if (FOLDERS.test(base) && folder !== '.') return /^(?:SKILL|README)/.test(base) ? [folder] : [folder, base];
  return [stemOf(base)];
}
// the folders a file stands in, each by its own name, the outermost first: a path to one, or the tail of such a path, ends in it
const foldersOf = (f) => f.split('/').slice(0, -1);
// Who names a file: [{ file, index, line(), whole, pathed }]; whole: with its ending, or the one it is built to; pathed:
// at the end of a path
function namers(map, files, only = null) {
  const folders = foldersNamed(map, new Set(files.flatMap(foldersOf)));
  const found = find(map, files.flatMap(wordsFor), only, folders);
  const name = (f) => {
    const ext = path.posix.extname(f); const ends = /^\.[cm]?tsx?$/.test(ext) ? [ext, ext.replace('t', 'j').replace('x', '')] : [ext];
    return wordsFor(f).flatMap((w) => found.get(w).filter((x) => x.file !== f).map(({ file, index }) => {
      const text = textOf(map, file); const next = text.slice(index + w.length, index + w.length + 8);
      return { file, index, whole: ends.some((e) => e && next.startsWith(e) && !/\w/.test(next[e.length] || '')) || w === path.posix.basename(f), pathed: text[index - 1] === '/' && next[0] !== '/', line: () => lineIn(text, index) };
    }));
  };
  // who names a folder the file stands in, and not one other thing in it: Map(file -> { file, folder, line() }), the file
  // itself perhaps among them
  const near = new Map();
  name.folder = (f) => {
    const dir = path.posix.dirname(f); if (near.has(dir)) return near.get(dir);
    const by = new Map(); near.set(dir, by);
    const p = foldersOf(f);
    for (let i = p.length - 1; i >= 0; i--) {
      const x = folders.get(p[i]); const own = x.dirs.find((y) => y.dir === p.slice(0, i + 1).join('/'));
      for (const m of own ? [x.all, own.by] : [x.all]) for (const [file, index] of m) if (!by.has(file)) by.set(file, { file, folder: p[i], line: () => lineIn(textOf(map, file), index) });
    }
    return by;
  };
  return name;
}
const textOf = (map, f) => { const t = map.texts[f]; return t === undefined ? map.unread().texts[f] || '' : t; };

// The package a file belongs to, by the nearest package.json above it: { dir, name }, or null
function packages(map) {
  const at = new Map();
  for (const f of map.files) if (path.posix.basename(f) === 'package.json') { let name = null; try { ({ name } = JSON.parse(map.texts[f])); } catch (err) { /* it cannot be read: it has no name */ } at.set(path.posix.dirname(f), typeof name === 'string' && name ? name : null); }
  return (f) => { for (let d = path.posix.dirname(f); ; d = path.posix.dirname(d)) { if (at.has(d)) return { dir: d, name: at.get(d) }; if (d === '.') return null; } };
}

// ---- by a path put together ----

const ANY = '\u0000'; const HERE = '\u0002';
const LONGEST = 4000; // a call longer than this is not read further
const LOADS = /(?<![\w$.])(?:require(?:\s*\.\s*(?:resolve|context))?|import(?:\s*\.\s*meta\s*\.\s*glob)?|new\s+URL)\s*\(/g;
const LISTS = /(?<![\w$])(?:readdir|readdirSync|opendir|opendirSync|glob|globSync)\s*\(/g;
const READS = /(?<![\w$])(?:readFile|readFileSync|createReadStream|readJson|readJSON)\s*\(/g;

// a file with none of these puts no path together, and is not read further: a load of anything but one plain name, or a
// call that takes a path
const OPENS = /(?:readdir|readdirSync|opendir|opendirSync|glob|globSync|readFile|readFileSync|createReadStream|readJson|readJSON|join|resolve|URL)\s*\(|\b__dirname\b|\bmeta\s*\.\s*dirname\b|(?<![\w$.])(?:require|import)(?:\s*\.\s*[\w$]+)*\s*\(\s*(?!(['"])[^'"\n]*\1\s*\))/;

function closing(code, open) {
  let d = 0; const to = Math.min(code.length, open + LONGEST);
  for (let i = open; i < to; i++) { const c = code[i]; if (c === '(' || c === '[' || c === '{') d++; else if ((c === ')' || c === ']' || c === '}') && --d === 0) return i; }
  return -1;
}
// the pieces of code[a..b) between a sign outside any bracket and any template
function split(code, a, b, sign) {
  const out = []; let d = 0; let s = a; let tick = false;
  for (let i = a; i < b; i++) {
    const c = code[i];
    if (c === '`' && !d) tick = !tick;
    else if (c === '(' || c === '[' || c === '{') d++; else if (c === ')' || c === ']' || c === '}') d--;
    else if (c === sign && !d && !tick) { out.push([s, i]); s = i + 1; }
  }
  out.push([s, b]);
  return out;
}

// the paths a JavaScript file puts together or opens: [{ kind: 'load' | 'list' | 'read' | 'join', value, index }]
function pathsOfCode(f, text, code) {
  // the statements that bring in the module of paths
  let brings = ''; for (const q of ["'path'", '"path"', "'node:path'", '"node:path"']) for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + 1)) brings += `${text.slice(Math.max(0, i - 200), i + q.length)}\n`;
  const alias = new Set(['path', 'posix', 'win32', ...[...brings.matchAll(/([\w$]+)\s*=\s*require\(\s*['"](?:node:)?path['"]|import\s+(?:\*\s+as\s+)?([\w$]+)\s+from\s+['"](?:node:)?path['"]/g)].map((m) => m[1] || m[2])]);
  const bare = new Set([...brings.matchAll(/\{([^{}]*)\}\s*(?:=\s*require\(\s*|from\s+)['"](?:node:)?path['"]/g)].flatMap((m) => m[1].split(',').map((x) => x.trim())).filter((x) => /^(?:join|resolve)$/.test(x)));
  const isJoin = (at) => { const m = /(?:([\w$]+)\s*\.\s*)?(join|resolve)\s*$/.exec(code.slice(Math.max(0, at - 60), at)); return Boolean(m && (m[1] ? alias.has(m[1]) : bare.has(m[2]))); };
  let consts = null; const again = new Map();
  const constant = (name) => {
    if (!consts) { consts = new Map(); for (const m of code.matchAll(/(?<![\w$])(?:const|let|var)\s+([\w$]+)\s*=(?!=)/g)) consts.set(m[1], consts.has(m[1]) ? null : m.index + m[0].length); }
    // a variable that is given a value again is no constant
    if (consts.get(name) && !again.has(name)) again.set(name, [...code.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*(?:[-+*/%|&?]{0,2}=(?![=>])|\\+\\+)`, 'g'))].length > 1);
    return again.get(name) ? null : consts.get(name);
  };
  const end = (i) => { let d = 0; for (let k = i; k < Math.min(code.length, i + LONGEST); k++) { const c = code[k]; if ('([{'.includes(c)) d++; else if (')]}'.includes(c)) { if (!d--) return k; } else if (!d && (c === ';' || c === ',' || (c === '\n' && /\S/.test(code.slice(i, k)) && !/^\s*[.+?:]/.test(code.slice(k + 1, k + 80))))) return k; } return Math.min(code.length, i + LONGEST); };
  const value = (a0, b0, deep) => {
    let a = a0; let b = b0; while (a < b && /\s/.test(code[a])) a++; while (b > a && /\s/.test(code[b - 1])) b--;
    const src = code.slice(a, b);
    if (!src || deep > 6) return ANY;
    const sums = split(code, a, b, '+');
    if (sums.length > 1) return sums.map(([x, y]) => value(x, y, deep + 1)).join('');
    if (/^(['"])\u0001*\1$/.test(src)) return text.slice(a + 1, b - 1).replace(/\\\\/g, '/');
    if (src[0] === '`') {
      let out = '';
      for (let i = a + 1; i < b - 1; i++) {
        if (code[i] === '$' && code[i + 1] === '{') { const e = closing(code, i + 1); if (e < 0 || e >= b) return ANY; out += value(i + 2, e, deep + 1); i = e; } else out += text[i];
      }
      return out;
    }
    if (src[0] === '(' && closing(code, a) === b - 1) return value(a + 1, b - 1, deep + 1);
    if (/^(?:__dirname|import\s*\.\s*meta\s*\.\s*dirname)$/.test(src)) return HERE;
    if (/^(?:__filename|import\s*\.\s*meta\s*\.\s*(?:url|filename))$/.test(src)) return `${HERE}/${path.posix.basename(f)}`;
    if (/^[\w$]+$/.test(src)) { const i = constant(src); return i ? value(i, end(i), deep + 1) : ANY; }
    const call = /^(?:new\s+)?([\w$.\s]+)\(/.exec(src); const open = call ? a + call[0].length - 1 : -1;
    if (!call || closing(code, open) !== b - 1) return ANY;
    const args = split(code, open + 1, b - 1, ',').filter(([x, y]) => code.slice(x, y).trim());
    if (isJoin(open)) return args.map(([x, y]) => value(x, y, deep + 1)).join('/');
    if (/(?:^|\.)URL\s*$/.test(call[1])) return args.length > 1 && /import\s*\.\s*meta/.test(code.slice(...args[1])) ? `${HERE}/${value(...args[0], deep + 1)}` : ANY;
    if (/(?:^|\.)dirname\s*$/.test(call[1]) && args.length === 1) { const v = value(...args[0], deep + 1); return v.includes('/') && !v.slice(v.lastIndexOf('/')).includes(ANY) ? v.slice(0, v.lastIndexOf('/')) : ANY; }
    if (/(?:^|\.)(?:fileURLToPath|normalize|String|realpathSync|resolve)\s*$/.test(call[1]) && args.length === 1) return value(...args[0], deep + 1);
    return ANY;
  };
  const out = [];
  const add = (kind, open, first) => {
    const close = closing(code, open); if (close < 0) { out.push({ kind, value: ANY, index: open }); return; }
    const args = split(code, open + 1, close, ',').filter(([x, y]) => code.slice(x, y).trim()); if (!args.length) return;
    out.push({ kind, value: first ? value(...args[0], 0) : args.map((x) => value(...x, 0)).join('/'), index: open, plain: first && /^\s*(['"])\u0001*\1\s*$/.test(code.slice(...args[0])) });
  };
  for (const [re, kind] of [[LOADS, 'load'], [LISTS, 'list'], [READS, 'read']]) for (const m of code.matchAll(re)) add(m[0].endsWith('context(') || /glob/.test(m[0]) ? 'list' : kind, m.index + m[0].length - 1, true);
  // its own folder, handed over whole or kept: whoever has it may walk it
  for (const m of code.matchAll(/(?<![\w$.])(?:__dirname|import\s*\.\s*meta\s*\.\s*dirname)(?=\s*(?:[),;}\]]|\n|$))/g)) {
    const before = code.slice(Math.max(0, m.index - 80), m.index).trimEnd(); const one = before.endsWith('(') && /^\s*\)/.test(code.slice(m.index + m[0].length));
    const call = before.endsWith('('); const at = m.index - (code.slice(0, m.index).length - code.slice(0, m.index).trimEnd().length) - 1;
    if (!(call && ((isJoin(at) && !one) || /\bdirname\s*\($/.test(before)))) out.push({ kind: 'list', value: HERE, index: m.index });
  }
  for (const m of code.matchAll(/(?<![\w$])(?:join|resolve)\s*\(/g)) if (isJoin(m.index + m[0].length - 1)) add('join', m.index + m[0].length - 1, false);
  return out;
}

// the same for a shell script and for Python, by the shape of a word or of a call
function pathsOfShell(text) {
  const out = []; const code = text.replace(/(^|\s)#.*$/gm, (x) => ' '.repeat(x.length));
  for (const m of code.matchAll(/(?:"[^"\n]*"|'[^'\n]*'|\$\([^()\n]*\)|[^\s"'();|&<>])+/g)) {
    if (!/[$*]/.test(m[0])) continue;
    const value = m[0].replace(/"\$\(cd [^)]*(?:dirname|BASH_SOURCE)[^)]*\)"?|\$\((?:[^()]|\([^()]*\))*\)|\$\{[^}]*\}|\$[\w@*#?]+|\*+/g, ANY).replace(/["']/g, '');
    const runs = /(?:^|[\s;|&])(?:\.|source|node|bash|sh|zsh|python3?|ruby|php|bun|deno|exec)\s+(?:-\S+\s+)*$/.test(code.slice(Math.max(0, m.index - 60), m.index));
    if (value.includes('/') || runs) out.push({ kind: runs ? 'load' : 'join', value, index: m.index, shell: true });
  }
  return out;
}
function pathsOfPython(text) {
  const out = [];
  for (const m of text.matchAll(/\b(import_module|__import__|listdir|scandir|iterdir|glob|iglob|rglob|walk|path\.join|joinpath)\s*\(/g)) {
    const open = m.index + m[0].length - 1; const close = closing(text, open); if (close < 0) continue;
    const load = /import/.test(m[1]);
    const values = split(text, open + 1, close, ',').map(([a, b]) => text.slice(a, b).trim()).filter(Boolean).slice(0, load ? 1 : undefined)
      .map((x) => x.split('+').map((y) => { const l = /^\s*(f?)(['"])([^'"]*)\2\s*$/.exec(y); return l ? (l[1] ? l[3].replace(/\{[^}]*\}/g, ANY) : l[3]) : ANY; }).join(''));
    const value = load ? values.join('').replace(/^\.+/, `${HERE}/`).replace(/\./g, '/') : values.join('/').replace(/\*+/g, ANY);
    if (!load || value.includes(ANY)) out.push({ kind: load ? 'load' : /path|joinpath/.test(m[1]) ? 'join' : 'list', value: value || ANY, index: m.index });
  }
  return out;
}

// What a path put together in file `from` may be: { exact: the path, or its end } with nothing open in it; { re } with
// something open; { folder } where nothing of it can be told: the folder of the file itself. Null: no file of the product
const literal = (s) => s.replace(/[.$*+?^{}()|[\]\\]/g, '\\$&');
function aim({ kind, value }, from) {
  const dir = path.posix.dirname(from); let v = value;
  let fixed = v.startsWith(HERE);
  if (fixed) v = `${dir}/${v.slice(1)}`; else if (kind === 'load' && /^\.\.?(?:\/|$)/.test(v)) { fixed = true; v = `${dir}/${v}`; }
  if (v.startsWith('/') || /^[a-z]+:/i.test(v) || v.includes(HERE)) return v.includes(ANY) && v.includes(HERE) ? { folder: dir } : null;
  const parts = [];
  for (const p of v.split('/')) {
    if (p === '' || p === '.') continue;
    if (p !== '..') parts.push(p);
    else if (parts.length && !parts[parts.length - 1].includes(ANY)) parts.pop(); else if (!parts.length && fixed) return null;
  }
  if (!fixed) while (parts.length && parts[0] === ANY) parts.shift();
  if (!parts.length && fixed && kind === 'list') return { re: /(?:)/ }; // the root of the repository
  if (!v.includes(ANY) || (parts.length && !parts.some((p) => p.includes(ANY)))) return parts.length ? { exact: parts.join('/'), fixed } : null;
  if (!fixed && !parts.slice(0, -1).some((p) => p !== ANY)) return { folder: dir };
  const body = parts.map((p) => p.split(ANY).map(literal).join('.*')).join('/');
  return { re: new RegExp(`${fixed ? '^' : '(?:^|/)'}${body}${kind === 'list' ? '(?:/.*)?' : '(?:\\.\\w+|/index\\.\\w+|/__init__\\.py)?'}$`) };
}

// Every path the code of the product puts together: [{ from, index, line(), kind, to }]; only: in these files
const reads = new WeakMap();
function paths(map, look, only = null) {
  if (!reads.has(map)) reads.set(map, new Map());
  const kept = reads.get(map); const all = [];
  for (const from of only || Object.keys(map.texts)) {
    if (kept.has(from)) { all.push(...kept.get(from)); continue; }
    const text = map.texts[from]; const out = [];
    const lang = C.langOf(from);
    const l = lang === 'js' ? (OPENS.test(text) ? pathsOfCode(from, text, look.mask(from).code) : []) : lang === 'sh' ? pathsOfShell(text) : lang === 'py' ? pathsOfPython(text) : [];
    for (const x of l) { const to = aim(x, from); if (to && !(x.kind === 'load' && x.plain)) out.push({ from, index: x.index, line: () => lineIn(text, x.index), kind: x.kind, to }); }
    kept.set(from, out); all.push(...out);
  }
  return all;
}

// Which of those may be file f. exact: the code says which file; else it may be this one: { exact, by: [path of the list] }
function reachers(map, look, only = null) {
  const all = paths(map, look, only); const dirs = new Set(map.files.flatMap((f) => { const l = []; for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) l.push(d); return l; }));
  const ends = new Map(); const folders = new Map(); const open = new Map();
  const put = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const x of all) {
    if (x.to.folder !== undefined) { put(folders, x.to.folder, x); continue; }
    if (x.to.re) { put(open, x.to.re.source, x); continue; }
    put(ends, x.to.exact, x);
    // a folder named in full: whoever has its path may walk it
    for (const d of x.to.fixed ? [x.to.exact].filter((y) => dirs.has(y)) : [...dirs].filter((y) => y === x.to.exact || y.endsWith(`/${x.to.exact}`))) put(folders, `${d}/`, x);
  }
  const res = [...open].map(([, l]) => [l[0].to.re, l]);
  return (f) => {
    const exact = []; const may = [];
    for (const g of new Set([f, f.replace(/\.\w+$/, ''), f.replace(/\/index\.\w+$/, '')])) for (let k = 0, s = g; s; k = s.indexOf('/'), s = k < 0 ? '' : s.slice(k + 1)) { for (const x of ends.get(s) || []) if (!x.to.fixed || s === g) exact.push(x); if (s.indexOf('/') < 0) break; }
    may.push(...folders.get(path.posix.dirname(f)) || []);
    for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) may.push(...folders.get(`${d}/`) || []);
    for (const [re, l] of res) if (re.test(f)) may.push(...l);
    return { exact: exact.filter((x) => x.from !== f), may: may.filter((x) => x.from !== f) };
  };
}

// the code that opens one of these files by a path that says which: Map(file -> [path of the list])
function openers(map, look, files) {
  const words = [...new Set(files.map((f) => path.posix.basename(f)))];
  const reach = reachers(map, look, files.length ? Object.keys(map.texts).filter((g) => ['js', 'py', 'sh'].includes(C.langOf(g)) && words.some((w) => map.texts[g].includes(w))) : []);
  return new Map(files.map((f) => [f, reach(f).exact]));
}

// ---- by its place ----

// a file some program loads because of where it stands, or whose language needs no name to use a file of the same folder
// (a short list, and no more than that)
const PLACES = [
  [/(^|\/)(?:skills\/[^/]+\/SKILL\.md|agents\/[^/]+\.md|commands\/.*\.md|hooks\/hooks\.json|\.claude-plugin\/.*|\.mcp\.json)$/, 'Claude Code loads it by its place'],
  [/(^|\/)(?:\.github\/.*|\.husky\/.*|\.gitlab-ci\.yml|Dockerfile[^/]*|(?:docker-)?compose[^/]*\.ya?ml|Procfile|Makefile|package\.json|pyproject\.toml|setup\.py|conftest\.py|manage\.py|__main__\.py|[\w.-]+\.config\.[cm]?[jt]s|\.[\w-]+rc(?:\.\w+)?)$/, 'a tool loads it by its place'],
  [/(^|\/)(?:__mocks__|management\/commands|templatetags|migrations|versions)\/|\.d\.[cm]?ts$/, 'its framework loads it by its place'],
];
const ROUTED = /"(?:next|nuxt|astro|gatsby|expo-router|@sveltejs\/kit|@remix-run\/[\w-]+|@react-router\/[\w-]+|@fastify\/autoload)"\s*:/;
function placed(map) {
  const routed = map.files.some((f) => /(^|\/)vercel\.json$/.test(f) || (/(^|\/)package\.json$/.test(f) && ROUTED.test(map.texts[f] || '')));
  const typed = map.files.filter((f) => /(^|\/)tsconfig[^/]*\.json$/.test(f)).map((f) => f.slice(0, f.lastIndexOf('/') + 1));
  return (f) => {
    const p = PLACES.find(([re]) => re.test(f)); if (p) return p[1];
    if (routed && /(^|\/)(?:pages|app|routes|api|middleware|plugins|server)(?:\/.*)?\.[cm]?[jt]sx?$|(^|\/)(?:pages|app|routes|api|middleware|plugins|server)\/.*\.[cm]?[jt]sx?$/.test(f)) return 'its framework loads it by its place';
    if (/\.[cm]?tsx?$/.test(f) && typed.some((d) => f.startsWith(d))) return 'a tsconfig may take it in with no name';
    return ['go', 'jvm', 'c', 'rb', 'php', 'rs'].includes(C.langOf(f)) ? 'its language can use it with no name we read' : null;
  };
}

module.exports = { find, packages, namers, reachers, openers, placed, isRegister, isRecord, lineIn, textOf };
