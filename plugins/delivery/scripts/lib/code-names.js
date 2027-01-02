// scripts/lib/code-names.js — the functions of a JavaScript or TypeScript file: which of them a diff changed, which of
// them use those, and which functions of another file use what a module exports. For lib/capabilities.js, where a
// capability may own single functions of a file, and "rests on it" is told by function.
// Reads the shape of the text, never runs it. Every rule leans one way: what cannot be told is null, and the caller
// then takes the whole file as changed or used. A name wrongly left out would be a capability not named.
//
// A unit is what a diff or a claim can name: a top-level function, class or variable; a member of a class
// (Class.member); and, in a function that registers several tools or resources by name, each of them by that name, with
// the helpers declared between them. Inside a long function its commands and its own named helpers are units too
// (main:close, stalls:nextOffer), and so are the functions of a table of them (handlers:ask).
const IDENT = /[A-Za-z_$][\w$]*/g;
// `x! / y` is TypeScript's non-null mark before a division, so ! counts only where nothing stands before it
const REGEX_AFTER = /(?:^|(?<![\w$)\]])!|[(,=:[&|?{};+\-*%<>~^]|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))$/;
const IN_STRING = '\u0001';

// The text at the same length with comments blanked and the insides of strings, templates and regular expressions
// replaced by a mark; the bracket depth at each line's start, and the lines that start inside a template; ok is false
// where the brackets do not come out even (JSX, a misread regular expression): nothing is then told from this file.
const PLAIN = /[^\n'"`/()[\]{}]+/y;
const IN_TEMPLATE = /[^\\`$\n]+/y;
function mask(text) {
  const out = [];
  const fill = (a, b, c) => { const t = text.slice(a, b); out.push(t.includes('\n') ? t.replace(/[^\n]/g, c) : c.repeat(t.length)); };
  const stack = [];
  const depth = [0]; const within = new Set();
  const PAIR = { ')': '(', ']': '[', '}': '{' };
  let ok = true;
  // the end of the code read so far, for telling a regular expression from a division
  let last = '';
  const read = (s) => { last = (last + (s.length > 60 ? `${s.trimEnd().slice(-60)} ` : s)).slice(-60); };
  const before = () => last.replace(/([^\w$\s])\s+/g, '$1').replace(/\s+/g, ' ').trimEnd();
  let i = text.startsWith('#!') ? (text.indexOf('\n') < 0 ? text.length : text.indexOf('\n')) : 0;
  fill(0, i, ' ');
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') { depth.push(stack.length); if (stack[stack.length - 1] === '`') within.add(depth.length - 1); out.push(c); i++; continue; }
    if (stack[stack.length - 1] === '`') {
      if (c === '\\') { fill(i, i + 2, IN_STRING); if (text[i + 1] === '\n') { depth.push(stack.length); within.add(depth.length - 1); } i += 2; continue; }
      if (c === '`') { stack.pop(); last = ')'; out.push(c); i++; continue; }
      if (c === '$' && text[i + 1] === '{') { stack.push('${'); last = '{'; out.push('${'); i += 2; continue; }
      if (c === '$') { fill(i, i + 1, IN_STRING); i++; continue; }
      IN_TEMPLATE.lastIndex = i; const e = i + IN_TEMPLATE.exec(text)[0].length;
      fill(i, e, IN_STRING); i = e; continue;
    }
    if (c === '/' && text[i + 1] === '/') { let e = text.indexOf('\n', i); if (e < 0) e = text.length; fill(i, e, ' '); i = e; continue; }
    if (c === '/' && text[i + 1] === '*') {
      const at = text.indexOf('*/', i + 2);
      if (at < 0) { ok = false; break; }
      for (let k = text.indexOf('\n', i); k >= 0 && k < at; k = text.indexOf('\n', k + 1)) depth.push(stack.length);
      fill(i, at + 2, ' '); i = at + 2; continue;
    }
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < text.length && text[e] !== c && text[e] !== '\n') { if (text[e] === '\\') { if (text[e + 1] === '\n') depth.push(stack.length); e++; } e++; }
      if (text[e] !== c) { ok = false; break; }
      out.push(c); fill(i + 1, e, IN_STRING); out.push(c); last = ')'; i = e + 1; continue;
    }
    // a word and a space before a slash: `return /x/` is read by the word
    if (c === '/' && REGEX_AFTER.test(before())) {
      let e = i + 1; let set = false;
      while (e < text.length && text[e] !== '\n' && (set || text[e] !== '/')) { if (text[e] === '\\') e++; else if (text[e] === '[') set = true; else if (text[e] === ']') set = false; e++; }
      if (text[e] !== '/') { ok = false; break; }
      out.push(c); fill(i + 1, e, IN_STRING); out.push(c); last = ')'; i = e + 1; continue;
    }
    PLAIN.lastIndex = i; const run = PLAIN.exec(text);
    if (run) {
      read(run[0]); out.push(run[0]); i += run[0].length; continue;
    }
    if (c === '`') stack.push('`');
    else if (c === '(' || c === '[' || c === '{') stack.push(c);
    else if (PAIR[c]) {
      const open = stack.pop();
      if (open !== PAIR[c] && !(c === '}' && open === '${')) { ok = false; break; }
    }
    read(c); out.push(c); i++;
  }
  if (!ok) out.push(text.slice(i));
  return { code: out.join(''), depth, within, ok: ok && !stack.length };
}

// the words a piece of code reads: not a property's name (x.run), but exports.run and ...run count
function wordsOf(code) {
  const out = new Set();
  for (const m of code.matchAll(IDENT)) {
    const before = code.slice(Math.max(0, m.index - 9), m.index);
    if (/\.$/.test(before) && !/\.\.\.$/.test(before) && !/exports\.$/.test(before)) continue;
    out.add(m[0]);
  }
  return out;
}

// [from, to] of each part of code[a..b) between commas outside any bracket
function parts(code, a, b) {
  const out = []; let d = 0; let s = a;
  for (let i = a; i < b; i++) {
    if ('([{'.includes(code[i])) d++; else if (')]}'.includes(code[i])) d--;
    else if (code[i] === ',' && d === 0) { out.push([s, i]); s = i + 1; }
  }
  out.push([s, b]);
  return out.filter(([x, y]) => code.slice(x, y).trim());
}
function closing(code, open) {
  let d = 0;
  for (let i = open; i < code.length; i++) { if ('([{'.includes(code[i])) d++; else if (')]}'.includes(code[i]) && --d === 0) return i; }
  return -1;
}

const DECL = /^(export\s+)?(default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|class|interface|type|enum|const\s+enum|namespace)\s+([A-Za-z_$][\w$]*)/;
const VARS = /^(export\s+)?(?:const|let|var)\s+(?!enum\b)/;
const MAIN = /^if\s*\(\s*require\.main\s*===\s*module\s*\)/;

// more parts than this and a file is not read by function: it is a bundle, and no part of it is one somebody named
const MOST = 3000;

// The top-level statements of a file and what it exports, or null where they cannot be read:
// { regions: [{ start, end, kind: 'decl' | 'none' | 'exports' | 'other', names, words }], exports: Map(name -> { words, raw }), blank(line) }
// why.large is set where it is too large to read by function; m: its mask, where that is made already
function analyse(text, why = {}, m = mask(text)) {
  if (!m.ok) return null;
  const lines = m.code.split('\n');
  const at = [0]; for (const l of lines) at.push(at[at.length - 1] + l.length + 1);
  const starts = [];
  lines.forEach((l, i) => { if (m.depth[i] === 0 && /^[^\s.?:+|&=,)\]}*/<>-]/.test(l)) starts.push(i); });
  const regions = []; const exported = new Map();
  if (starts.length > MOST) { why.large = true; return null; }
  let one = null;
  const add = (name, a, b) => { if (!one || one.a !== a || one.b !== b) one = { a, b, x: { decl: DECL.test(m.code.slice(a, a + 200)) || VARS.test(m.code.slice(a, a + 200)), words: wordsOf(m.code.slice(a, b)), raw: text.slice(a, b).replace(/\s+/g, ' ').trim() } }; exported.set(name, one.x); };
  for (let s = 0; s < starts.length; s++) {
    const a = at[starts[s]]; const b = s + 1 < starts.length ? at[starts[s + 1]] : m.code.length;
    const code = m.code.slice(a, b);
    const r = { start: starts[s] + 1, end: s + 1 < starts.length ? starts[s + 1] : lines.length, kind: 'other', names: [], words: wordsOf(code) };
    regions.push(r);
    let x;
    if (/^(?:module\.)?exports\b/.test(code)) {
      r.kind = 'exports';
      if ((x = /^module\.exports\s*=\s*\{/.exec(code))) {
        const open = a + x[0].length - 1; const close = closing(m.code, open);
        if (close < 0 || close >= b || !/^\s*;?\s*$/.test(m.code.slice(close + 1, b))) return null;
        for (const [p, q] of parts(m.code, open + 1, close)) {
          const raw = text.slice(p, q).trim(); const code1 = m.code.slice(p, q).trim();
          const k = /^\.\.\./.test(code1) ? [null, code1] : /^(?:(?:async|get|set)\s+(?=[\w$]))?\*?\s*([\w$]+)/.exec(code1) || /^['"]([^'"]+)['"]\s*:/.exec(raw);
          if (!k) return null;
          add(k[1], p, q);
        }
      } else if ((x = /^(?:module\.)?exports\.([\w$]+)\s*=(?!=)/.exec(code)) && !/\bexports\b/.test(code.slice(x[0].length))) add(x[1], a, b);
      else return null;
    } else if (/(?:^|[^\w$.])(?:module\.)?exports(?:\.[\w$]+)?\s*=(?!=)|\(\s*module\.exports\s*,/.test(code)) return null; // exports set from inside something else
    else if ((x = DECL.exec(code))) { r.kind = 'decl'; r.names = [x[3]]; if (x[1]) add(x[2] ? 'default' : x[3], a, b); }
    else if ((x = VARS.exec(code))) {
      r.kind = 'decl';
      // every binding of the statement, and of others on its line; a pattern's words all count
      const vars = []; let d = 0; let k = 0;
      for (const v of code.matchAll(/(?:^|[;\n]\s*)(?:export\s+)?(?:const|let|var)\s+/g)) {
        for (; k < v.index; k++) if ('([{'.includes(code[k])) d++; else if (')]}'.includes(code[k])) d--;
        if (!d) vars.push([v.index, v.index + v[0].length]);
      }
      for (const [n0, [, from]] of vars.entries()) {
        for (const [p, q] of parts(code, from, n0 + 1 < vars.length ? vars[n0 + 1][0] : code.length)) {
          const one = code.slice(p, q); const n = /^\s*([\w$]+)/.exec(one);
          if (n) r.names.push(n[1]); else if (/^\s*[{[]/.test(one)) r.names.push(...wordsOf(one.slice(0, closing(one, one.search(/[{[]/)) + 1)));
        }
      }
      if (r.names.length > MOST) { why.large = true; return null; }
      if (x[1]) for (const n of r.names) add(n, a, b);
    } else if (/^import\b(?!\s*\()/.test(code)) { r.kind = 'decl'; r.names = [...r.words].filter((w) => !['import', 'from', 'as', 'type'].includes(w)); }
    else if ((x = /^export\s*(?:type\s*)?\{/.exec(code))) {
      r.kind = 'exports'; const open = a + x[0].length - 1; const close = closing(m.code, open);
      for (const [p, q] of parts(m.code, open + 1, close)) { const k = /([\w$]+)\s*$/.exec(m.code.slice(p, q)); if (!k) return null; add(k[1], p, q); }
    } else if (/^export\s+default\b/.test(code)) { r.kind = 'exports'; add('default', a, b); }
    else if (/^export\s*\*/.test(code)) { r.kind = 'exports'; add(null, a, b); }
    else if (MAIN.test(code) || /^(['"])\u0001*\1\s*;?\s*$/.test(code)) r.kind = 'none'; // a script's own start; 'use strict'
  }
  // a comment or an empty line changes no function; an empty line inside a template is a part of it
  const an = { regions, exports: exported, blank: (n) => !(lines[n - 1] || '').trim() && !m.within.has(n - 1), code: m.code, text, lines, at, depth: m.depth };
  an.units = unitsOf(an);
  if (an.units.length > MOST) { why.large = true; return null; }
  return an;
}

const MEMBER = /^\s*(?:(?:public|private|protected|static|readonly|override|abstract|async|get|set|declare)\s+)*\*?\s*(#?[A-Za-z_$][\w$]*)\s*[?!]?\s*(?:[(=:;<]|$)/;
// a tool, a resource or a command registered by a name; the name is read from the text, as the code hides strings
const REGISTERED = /^\s*(?:await\s+)?(?:[\w$]+\.)*(?:register\w*|add\w*Tool|tool|resource|prompt|command)\s*\(/;
const COMMAND = /^\s*(?:\}\s*else\s+)?(?:if\s*\(|case\b)/;

// the names a statement inside a function declares
function localNames(line) {
  const d = DECL.exec(line); if (d) return [d[3]];
  const v = /^(?:const|let|var)\s+(?:([\w$]+)|\{([^{}]*)\}|\[([^[\]]*)\])/.exec(line);
  return !v ? [] : v[1] ? [v[1]] : (v[2] || v[3]).split(',').map((x) => (/([\w$]+)\s*(?:=.*)?$/.exec(x) || [])[1]).filter(Boolean);
}

// a statement that only brings names in: Map(local name -> what it stands for), else null
function importsOf(code, raw) {
  const out = new Map();
  const x = /^(?:const|let|var)\s+([\w$]+|\{[^{}]*\})\s*=\s*require\s*\(\s*['"][^'"]*['"]\s*\)((?:\s*\.\s*[\w$]+)?)\s*;?\s*$/.exec(code);
  const y = !x && /^import\b(?!\s*\()/.test(code);
  if (!x && !y) return null;
  const from = (/(?:from\s*|\(\s*|import\s*)['"]([^'"]+)['"]/.exec(raw) || [])[1];
  if (x && !x[1].startsWith('{')) return out.set(x[1], `${from}#${x[2].trim()}`);
  const inner = x ? x[1].slice(1, -1) : (/\{([^}]*)\}/.exec(code) || ['', ''])[1];
  for (const p of inner.split(',')) { const k = /^\s*(?:type\s+(?!as\b))?([\w$]+)(?:\s*(?::|\bas\b)\s*([\w$]+))?/.exec(p); if (k) out.set(k[2] || k[1], `${from}#${k[1]}`); }
  if (y) for (const k of code.replace(/\{[^}]*\}/, '').matchAll(/(\*\s*as\s+)?([\w$]+)/g)) if (!['import', 'type', 'from', 'as'].includes(k[2])) out.set(k[2], `${from}#${k[1] ? '*' : 'default'}`);
  return out;
}

// the units of a file: { name, names, start, end (lines), words, props, parent }, the innermost for each line
function unitsOf(an) {
  const out = [];
  const unit = (name, names, start, end, holes, parent, kind) => {
    const code = []; const raw = []; let h = 0; // the holes stand in order
    for (let n = start; n <= end; n++) {
      while (h < holes.length && holes[h][1] < n) h++;
      if (h < holes.length && n >= holes[h][0]) continue;
      code.push(an.lines[n - 1]); raw.push(an.text.slice(an.at[n - 1], an.at[n] - 1));
    }
    const body = code.join('\n');
    const props = new Set([...body.matchAll(/\??\.\s*(#?[A-Za-z_$][\w$]*)/g)].map((x) => x[1]));
    const u = { name, names, start, end, code: body, words: wordsOf(body), props, parent, kind, imports: kind === 'decl' ? importsOf(body, raw.join('\n')) : null };
    out.push(u);
    return u;
  };
  // the statements one bracket deep in [a, b]: each from its first line to the line before the next
  const inner = (a, b, d) => {
    const s = [];
    // a line after an "=" or "=>" left open is the rest of that statement, not one of its own
    let open = false;
    for (let n = a + 1; n <= b; n++) {
      const l = an.lines[n - 1]; if (!/\S/.test(l)) continue;
      if (an.depth[n - 1] === d && !open && !/^\s*[)\]}.?:+|&,]/.test(l)) s.push(n);
      open = /(?:=>|(?<![=!<>])=)\s*$/.test(l);
    }
    return s.map((n, k) => [n, (k + 1 < s.length ? s[k + 1] : b) - (k + 1 < s.length ? 1 : /^[)\]}]/.test(an.lines[b - 1]) ? 1 : 0)]).filter(([x, y]) => y >= x);
  };
  const quoted = (a, b) => { const x = /['"`]([\w:./-]+)['"`]/.exec(an.text.slice(an.at[a - 1], an.at[b])); return x && x[1]; };
  for (const r of an.regions) {
    let end = r.end; while (end > r.start && an.blank(end)) end--;
    if (r.kind !== 'decl') { unit(r.kind === 'exports' ? '(exports)' : '(top)', [], r.start, end, [], null, r.kind); continue; }
    const first = r.names[0] || '(top)'; const src = an.lines[r.start - 1];
    const holes = []; const parts1 = [];
    if (/\bclass\b/.test(src)) {
      for (const [a, b] of inner(r.start, end, 1)) { const x = MEMBER.exec(an.lines[a - 1]); if (x) { parts1.push([`${first}.${x[1]}`, [`${first}.${x[1]}`], a, b, 'member']); holes.push([a, b]); } }
    } else if (/^\s*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*\{\s*$/.test(src)) {
      const m1 = inner(r.start, end, 1).map(([a, b]) => [/^\s*(?:async\s+)?\*?(?:([\w$]+)|(['"]))/.exec(an.lines[a - 1]), a, b]);
      for (const [x, a, b] of m1) {
        const n = x && (x[1] || quoted(a, a));
        if (n && (b > a || /=>|\bfunction\b/.test(an.lines[a - 1])) && /^\s*(?:async\s+)?\*?(?:[\w$]+|['"]\u0001*['"])\s*(?:\(|:\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>))/.test(an.lines[a - 1])) { parts1.push([`${first}:${n}`, [`${first}:${n}`], a, b, 'part']); holes.push([a, b]); }
      }
    } else if (/\bfunction\b|=>\s*\{\s*$/.test(src) || end - r.start > 60) {
      const st = inner(r.start, end, 1);
      const reg = st.filter(([a]) => REGISTERED.test(an.lines[a - 1]) && quoted(a, Math.min(a + 2, r.end)));
      const several = reg.length > 1; const long = end - r.start > 60;
      for (const [a, b] of st) {
        const line = an.lines[a - 1].trim(); const t = an.text.slice(an.at[a - 1], an.at[a] - 1);
        const names = localNames(line);
        if (several && reg.some((x) => x[0] === a)) { const n = quoted(a, Math.min(a + 2, r.end)); parts1.push([n, [n], a, b, 'entry']); } else if (names.length && (several || long)) { const l = names.map((n) => (several ? n : `${first}:${n}`)); parts1.push([l[0], l, a, b, 'local', names]); } else if (COMMAND.test(line)) {
          // if (cmd === 'close') { ... }, or case 'close':
          const ns = /^\s*case\b/.test(t) ? [...t.matchAll(/case\s+['"]([\w-]+)['"]/g)] : [...t.matchAll(/(?:\b(?:cmd|command|sub|verb|action|mode)|argv\[0\]|args\[0\]|\._\[0\])\s*===?\s*['"]([\w-]+)['"]/g)];
          if (!ns.length) continue;
          const l = ns.map((x) => `${first}:${x[1]}`); parts1.push([l[0], l, a, b, 'command']);
        } else continue;
        holes.push([a, b]);
      }
    }
    const top = unit(first, r.names, r.start, end, holes, null, 'decl');
    for (const [n, ns, a, b, k, plain] of parts1) { const u = unit(n, ns, a, b, [], top, k); u.plain = plain || []; u.several = parts1.some((x) => x[4] === 'entry'); top.inside = (top.inside || []).concat(u); }
  }
  return out;
}

// the innermost unit of each line, laid out once: the widest first, and of two as wide the first one last
function unitAt(an, n) {
  if (!an.byLine) {
    an.byLine = [];
    for (const [u] of an.units.map((x, k) => [x, k]).sort((x, y) => (y[0].end - y[0].start) - (x[0].end - x[0].start) || y[1] - x[1])) for (let k = u.start; k <= u.end; k++) an.byLine[k] = u;
  }
  return an.byLine[n] || null;
}

// the line of a place in the text
const lineAt = (an, i) => { let a = 0; let b = an.at.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (an.at[m] <= i) a = m; else b = m - 1; } return a + 1; };

// who a unit names in its own file: declarations, the members it calls on `this`, and, inside one function, its helpers
const INSIDE = ['local', 'command', 'part', 'entry'];
function inFile(an) {
  if (an.names) return an.names;
  an.names = new Map(); an.members = new Map();
  for (const u of an.units) for (const n of u.names) {
    if (u.kind === 'member') { const m = n.slice(n.indexOf('.') + 1); if (!an.members.has(m)) an.members.set(m, []); an.members.get(m).push(u); }
    else if (!INSIDE.includes(u.kind)) { if (!an.names.has(n)) an.names.set(n, []); an.names.get(n).push(u); }
  }
  return an.names;
}
// Whether `this` at an index of a member's code is that of its class. A method or a getter of an object written inside it, or
// a function, has its own; an arrow function, a block and the object itself do not. In doubt, false
function thisIsOwn(code, index) {
  if (/\bfunction\b/.test(code)) return false;
  const open = []; for (let i = 0; i < index; i++) if ('([{'.includes(code[i])) open.push(i); else if (')]}'.includes(code[i])) open.pop();
  return open.every((i, n) => {
    if (code[i] !== '{' || !n) return true; // the first is the member's own body
    const before = code.slice(0, i).trimEnd();
    if (/(?:=>|[(=:,[?|&;{}]|\b(?:return|default|else|try|do|finally))$/.test(before)) return true;
    if (!before.endsWith(')')) return false;
    let d = 0; let k = before.length - 1; for (; k >= 0; k--) if (before[k] === ')') d++; else if (before[k] === '(' && !--d) break;
    return /(?:^|[^\w$.])(?:if|for|for\s+await|while|switch|catch)\s*$/.test(before.slice(0, k));
  });
}

function callsInFile(an, u) {
  if (u.calls) return u.calls;
  const names = inFile(an); const out = new Set();
  const home = u.parent || u;
  if (!home.near) { home.near = new Map(); for (const x of home.inside || []) for (const w of new Set(x.plain)) { if (!home.near.has(w)) home.near.set(w, []); home.near.get(w).push(x); } }
  for (const w of u.words) for (const x of home.near.get(w) || names.get(w) || []) if (x !== u) out.add(x);
  // X.y = f, X.m(..., f) at the top of the file: X uses f
  if (u.kind === 'decl' && !u.imports) {
    if (!an.given) { an.given = new Map(); for (const x of an.units) if (x.kind === 'other') { const w = (/^([\w$]+)\s*[.[]/.exec(x.code) || [])[1]; if (w) { if (!an.given.has(w)) an.given.set(w, []); an.given.get(w).push(x); } } }
    for (const n of u.names) for (const s of an.given.get(n) || []) for (const w of s.words) for (const x of names.get(w) || []) if (x !== u && !x.imports) out.add(x);
  }
  for (const m of u.code.matchAll(/(?:\bthis\s*\.\s*(#?[\w$]+)|(#[A-Za-z_$][\w$]*))/g)) {
    // `this` in a class is that class: its own member, or that of a class that extends another. Where it has none of that
    // name, or the function holds another that may have a `this` of its own, anybody's
    const l = an.members.get(m[1] || m[2]) || []; const cls = u.kind === 'member' ? u.parent.name : u.names[0]; const own = m[1] && !m[1].startsWith('#') && (/\.\s*(?:call|apply|bind)\b/.test(u.code) || !thisIsOwn(u.code, m.index)) ? [] : l.filter((x) => x.parent.name === cls);
    for (const x of own.length ? l.filter((y) => own.includes(y) || /\bextends\b/.test(y.parent.code)) : l) if (x !== u) out.add(x);
  }
  u.calls = out;
  return out;
}
// who holds what stands in a unit: the functions that read it where it is a short constant, or else the unit itself
const readersOf = (an, u) => { const by = u.kind === 'decl' && u.end - u.start < 3 && !/=>|\bfunction\b/.test(u.code) ? an.units.filter((x) => x.kind !== 'exports' && callsInFile(an, x).has(u)) : []; return by.length ? by : [u]; };

// the function a part of it stands for: a change of a command or a helper is a change of the whole for its callers. Not
// so for a tool registered by its name, which is called by that name
const standsFor = (u) => (['local', 'command', 'part'].includes(u.kind) && !u.several ? u.parent : null);

// a comment that a build reads as an order: it is no mere comment
const ORDER = /@jsx|\bwebpack[A-Z]\w*\s*:|@vite-|[@#]__PURE__|[@#]\s*source\w+=/;
// Whether a unit runs when its file is loaded, and not by a name somebody uses: a loose statement, a directive, a file
// brought in for its effects. A property set on something the file declares is told by that name
const runsAtLoad = (an, u) => {
  if (u.kind === 'none') return !MAIN.test(u.code);
  if (u.kind === 'decl') return !u.names.length && !u.parent;
  if (u.kind !== 'other') return false;
  const x = /^([\w$]+)(?:\s*\.\s*[\w$]+)+\s*=(?!=)\s*(?:async\s*)?(function\b|\(?[\w$\s,]*\)?\s*=>)?/.exec(u.code);
  return !(x && inFile(an).has(x[1]) && (x[2] || !/[([`]/.test(u.code)));
};

// a declaration whose initial value is a call: const job = every(...)
const MADE = /^(?:export\s+)?(?:const|let|var)\s+[^=]*=\s*(?:await\s+|new\s+)?(?!(?:async|function)\b)[\w$]+(?:\s*\.\s*[\w$]+)*\s*\(/;
// Whether a change of these units is a change of what runs when the file is loaded: such a unit itself, a declaration
// made by a call that nothing in the file reads or exports (it is there for what the call does), or what either of
// them names, one call away
function changesLoad(an, hit) {
  const made = (u) => u.kind === 'decl' && !u.parent && !u.imports && MADE.test(u.code);
  const read = (u) => u.names.some((n) => an.exports.has(n) || [...an.exports.values()].some((e) => e.words.has(n))) || an.units.some((x) => x !== u && callsInFile(an, x).has(u));
  return an.units.some((u) => (runsAtLoad(an, u) ? hit.has(u) || (u.kind === 'other' && [...callsInFile(an, u)].some((x) => hit.has(x) && !x.imports)) : made(u) && ((hit.has(u) && !read(u)) || [...callsInFile(an, u)].some((x) => hit.has(x) && !x.imports))));
}

// the units of one side that a diff touched; a loose statement counts for the declarations it names; null: cannot be told
function touched(an, ranges) {
  const hit = new Set();
  for (const [a, b] of ranges) for (let n = a; n <= b; n++) {
    if (an.blank(n)) { if (ORDER.test(an.text.slice(an.at[n - 1], an.at[n]))) return null; continue; }
    const u = unitAt(an, n);
    if (!u) return null;
    hit.add(u);
    if (u.kind === 'other') for (const x of callsInFile(an, u)) hit.add(x);
  }
  return hit;
}

// every unit of the file that names one of `from`, straight or through others of the same file
function growth(an, from) {
  const all = new Set(from);
  const up = (u) => { const p = standsFor(u); if (p) all.add(p); };
  for (const u of [...all]) up(u);
  for (let grew = true; grew;) { grew = false; for (const u of an.units) if (!all.has(u) && u.kind !== 'exports' && [...callsInFile(an, u)].some((x) => all.has(x))) { all.add(u); up(u); grew = true; } }
  return all;
}

// what each local name of a file stands for, over all its import statements
const importsIn = (an) => new Map(an.units.flatMap((u) => (u.imports ? [...u.imports] : [])));

// What the exports of a file say, in order: [{ id, key, to }]; key and to only for a plain name, x or k: x or exports.k = x
// or x as k, given out from the file itself. id tells an entry from every other, with how it stands there
function given(an) {
  const out = []; const plain = (how, key, to) => out.push({ id: `${how} ${key}: ${to}`, how, key, to });
  for (const r of an.regions) if (r.kind === 'exports') {
    const a = an.at[r.start - 1]; const code = an.code.slice(a, an.at[r.end]); const tidy = (x, y) => an.text.slice(x, y).replace(/\s+/g, ' ').trim(); let x;
    const list = /^module\.exports\s*=\s*\{/.exec(code) || /^export\s*\{(?=[^}]*\}\s*;?\s*$)/.exec(code);
    if (list) {
      const how = list[0].replace(/\s+/g, ''); out.push({ id: how });
      for (const [p, q] of parts(an.code, a + list[0].length, a + code.lastIndexOf('}'))) {
        const c = an.code.slice(p, q).trim(); const m = how[0] === 'm' ? /^([\w$]+)(?:\s*:\s*([\w$]+))?$/.exec(c) : /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(c);
        if (!m) out.push({ id: `${how} ${tidy(p, q)}` }); else if (how[0] === 'm') plain(how, m[1], m[2] || m[1]); else plain(how, m[2] || m[1], m[1]);
      }
    } else if ((x = /^(?:module\.)?exports\.([\w$]+)\s*=\s*([\w$]+)\s*;?\s*$/.exec(code))) plain('.', x[1], x[2]);
    else out.push({ id: tidy(a, an.at[r.end]) });
  }
  return out;
}
// The names a change only adds to what a file gives out: a Set, empty where it says the same or the same in another order.
// null where the change is any other: a name taken off or standing for something else, another source, a type for a
// value, a list that takes in another whole (...x), a name it gave out before in any form, a name for something that did not stand in the file before
const ODD = /^(?:__proto__|__esModule|default|then)$/;
function onlyAdded(A, B) {
  const [a, b] = [given(A), given(B)]; const ids = (l) => l.map((x) => x.id);
  if (ids(a).join('\n') === ids(b).join('\n')) return new Set();
  const was = new Set(ids(a)); const is = new Set(ids(b)); const all = [...a, ...b];
  if (was.size !== a.length || is.size !== b.length || all.some((x) => /^\S+ \.\.\./.test(x.id)) || a.some((x) => !is.has(x.id))) return null;
  const added = b.filter((x) => !was.has(x.id)); const keys = b.filter((x) => x.key).map((x) => x.key);
  const stands = (an, n) => (inFile(an).get(n) || []).some((u) => u.kind === 'decl');
  if (new Set(keys).size !== keys.length || added.some((x) => !x.key || A.exports.has(x.key) || ODD.test(x.key) || !stands(A, x.to) || !stands(B, x.to))) return null;
  // in another order only where every entry is a plain name, all given out in one way
  const kept = ids(b).filter((x) => was.has(x)).join('\n') === ids(a).join('\n');
  return kept || (all.every((x) => x.key || x.id === all[0].id) && new Set(all.filter((x) => x.key).map((x) => x.how)).size === 1) ? new Set(added.map((x) => x.key)) : null;
}

// whether the exports changed in a way that no name of them tells: what they pass on from another file, or the place of a
// whole one (...x) among them
function hidden(A, B) {
  const [a, b] = [A, B].map((an) => given(an).map((x) => x.id)); const pass = (l) => l.filter((x) => /^export\s*(?:type\s*)?[{*].*\bfrom\b/.test(x)).join('\n');
  const both = (l, m) => l.filter((x) => m.includes(x)).join('\n');
  return pass(a) !== pass(b) || (a.some((x) => /^\S+ \.\.\./.test(x)) && both(a, b) !== both(b, a));
}

// What a change of one file changed: { units (those whose own code changed), reached (they and the units of the file
// that use them), exported (the exported names that stand for any of these), known (all exported names), load (something
// that runs when the file is loaded changed: whoever loads it), added (its exports gained names, and nothing else of them
// changed) }; null when it cannot be told. No unit: only comments changed. A name brought in from elsewhere than before counts as changed; one
// that only came or went does not, as the code that uses it is changed itself.
// adds: whether a name that is only added may count as no change
function changedUnits(A, B, ranges, adds = true) {
  if (!A || !B) return null;
  const units = new Map(); const reached = new Map(); const exported = new Set(); const side = new Map(); let load = false;
  const from = [importsIn(A), importsIn(B)];
  const moved = new Set([...from[0]].filter(([n, x]) => from[1].has(n) && from[1].get(n) !== x).map(([n]) => n));
  for (const [an, rs] of [[A, ranges.before], [B, ranges.after]]) {
    const hit = touched(an, rs);
    if (!hit) return null;
    const seeds = new Set([...hit].filter((u) => !u.imports));
    if (moved.size) for (const u of an.units) if (!u.imports && [...u.words].some((w) => moved.has(w))) seeds.add(u);
    if (changesLoad(an, new Set([...hit, ...seeds]))) load = true;
    const all = growth(an, seeds);
    for (const u of new Set([...hit, ...seeds])) if (u.kind !== 'exports') units.set(u.name, u);
    for (const u of all) if (u.kind !== 'exports') { reached.set(u.name, u); side.set(u, an); }
    for (const n of exportsOf(an, all)) exported.add(n);
  }
  // an entry of the export list that came, went or stands for something else. A name that is only added for what stood in
  // the file before changes nothing. Any other change of the list that no entry tells is one of the whole file
  const more = onlyAdded(A, B); const plus = more && more.size && !adds ? null : more; let told = false;
  for (const n of new Set([...A.exports.keys(), ...B.exports.keys()])) {
    const x = A.exports.get(n); const y = B.exports.get(n);
    if (n === null && (!x || !y || x.raw !== y.raw)) return null; // what is passed on whole (...x, export *)
    if (n === null || (plus && plus.has(n)) || (x && y && (x.raw === y.raw || (x.decl && y.decl)))) continue;
    exported.add(n); told = true;
  }
  if (!plus && (!told || hidden(A, B))) return null;
  return { units: [...units.values()], reached: [...reached.values()], side, exported, load, added: plus && plus.size > 0, known: new Set([...A.exports.keys(), ...B.exports.keys()].filter((n) => n !== null)) };
}

// The same for functions that are only named, with no diff: what a change of these would be, or null where the file has
// none of them
function namedUnits(an, isIt) {
  const hit = new Set(an ? an.units.filter((u) => u.kind !== 'exports' && !u.imports && u.names.some(isIt)) : []);
  if (!hit.size) return null;
  const all = growth(an, hit); const reached = [...all].filter((u) => u.kind !== 'exports');
  return { units: [...hit], reached, side: new Map(reached.map((u) => [u, an])), exported: new Set(exportsOf(an, all)), load: changesLoad(an, hit), known: new Set([...an.exports.keys()].filter((n) => n !== null)) };
}

// the exported names that stand for any of these units. A member of a class is reached through whoever holds the object,
// a constructor through the class
function exportsOf(an, all) {
  const out = [];
  for (const [n, e] of an.exports) if (n !== null && [...e.words].some((w) => (inFile(an).get(w) || []).some((u) => all.has(u)))) out.push(n);
  for (const u of all) if (u.kind === 'member') out.push(u.name.endsWith('.constructor') ? u.parent.name : u.name);
  return out;
}
// the same answer for functions that did not change but use what did: from is Map(unit -> the names it uses). What is
// written out in the export list itself is told by those names, or else is all of the list
function reachOf(an, from) {
  const all = growth(an, [...from.keys()].filter((u) => u.kind !== 'exports'));
  const exported = new Set(exportsOf(an, all)); const known = [...an.exports.keys()].filter((n) => n !== null);
  for (const [u, names] of from) if (u.kind === 'exports') {
    const l = known.filter((k) => { const e = an.exports.get(k); return [...(names || [])].some((n) => e.words.has(n) || new RegExp(`\\.\\s*${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(e.raw)); });
    for (const k of l.length ? l : known) exported.add(k);
  }
  return { units: [], reached: [...all], exported, known: new Set(known) };
}

// the units behind an exported name
const behind = (an, name) => { const e = an.exports.get(name); return e ? [...new Set([...e.words].flatMap((w) => inFile(an).get(w) || []))] : []; };

const IMPORTS = /\b(import|export)\b([^'";()]*?)(?:\bfrom\s*)?['"]([^'"]+)['"]/g;
// what a file brings in, read once: [the calls, the statements], each a match that stands in code
function loadsOf(an) {
  const real = (i) => an.code[i] === an.text[i] && /\S/.test(an.text[i]);
  if (!an.loads) an.loads = [/\b(require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g, IMPORTS].map((re) => [...an.text.matchAll(re)].filter((x) => real(x.index)));
  return an.loads;
}
// whether a file goes through all that the module gives out: Object.values(M), { ...M }, for (const k in M)
function walksAll(an, isIt) {
  const names = []; const all = String.raw`(?:\bObject\s*\.\s*(?:keys|values|entries|assign|getOwnPropertyNames)\s*\((?:[^()]*,)?|\bReflect\s*\.\s*ownKeys\s*\(|\.\.\.|\bin)\s*`;
  for (const x of loadsOf(an).flat()) if (isIt(x[3] || x[2])) {
    const before = an.code.slice(Math.max(0, x.index - 200), x.index); if (new RegExp(`${all}$`).test(before)) return true;
    const n = /\b(?:const|let|var)\s+([\w$]+)\s*=\s*$/.exec(before) || (x[3] && /(?:\*\s*as\s+)?([\w$]+)\s*$/.exec(x[2].replace(/\bfrom\s*$/, ''))); if (n) names.push(n[1]);
  }
  return names.some((n) => new RegExp(`${all}${n.replace(/\$/g, '\\$')}(?![\\w$]|\\s*\\??[.([])`).test(an.code));
}

// Which units of a file use which names of the module that `isIt(spec)` recognises: Map(unit -> Set of names, or null
// where it cannot be told). Null in place of the map: the file cannot be read at all, or is tied some other way.
function usersIn(an, isIt) {
  if (!an) return null;
  const out = new Map(); let found = false;
  const put = (u, name) => { if (name === null) out.set(u, null); else if (out.get(u) !== null) { if (!out.has(u)) out.set(u, new Set()); out.get(u).add(name); } };
  const lineOf = (i) => lineAt(an, i);
  // a name bound to an export, or to the whole module (as === null), read in the units it can be seen from
  const bound = (local, as, home, top) => {
    // a name bound in a helper of a long function is seen by the other parts of that function
    for (const u of top ? an.units : home.parent && home.kind === 'local' ? [home, home.parent, ...home.parent.inside.filter((x) => x !== home)] : [home]) {
      if (top && u === home) continue;
      if (as !== null) { if (u.words.has(local)) put(u, as); continue; }
      for (const x of u.code.matchAll(new RegExp(`(?<![\\w$])${local.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))) {
        const before = u.code.slice(Math.max(0, x.index - 40), x.index); const after = u.code.slice(x.index + local.length, x.index + local.length + 80);
        const spread = /\.\.\.$/.test(before);
        if (/\.\s*$/.test(before) && !spread) continue; // another object's property
        if (/(?:const|let|var)\s+$/.test(before) && /^\s*=/.test(after)) continue; // where it is bound
        const p = /^\s*\??\.\s*([\w$]+)/.exec(after);
        if (p) { put(u, p[1]); continue; }
        if (/^\s*:/.test(after) && /[{,]\s*$/.test(before)) continue; // a key
        put(u, null);
      }
    }
  };
  for (const x of loadsOf(an)[0]) {
    if (!isIt(x[2])) continue;
    found = true;
    const home = unitAt(an, lineOf(x.index)); if (!home) continue;
    const end = x.index + x[0].length; const next = an.code.slice(end, end + 200);
    const prop = /^\s*\??\.\s*([\w$]+)/.exec(next);
    const bind = /(?:const|let|var)\s+([\w$]+|\{[^{}]*\})\s*=\s*(?:[\w$.]+\s*(?:\|\||\?\?)\s*)?(?:await\s+)?$/.exec(an.code.slice(Math.max(0, x.index - 4000), x.index));
    const top = an.depth[lineOf(x.index) - 1] === 0 && home.kind === 'decl' && !home.parent && bind && bind[1].match(/[\w$]+/g).some((w) => home.names.includes(w));
    const plain = /^\s*(?:[;,\n]|$)/.test(next);
    if (prop && bind && !bind[1].startsWith('{') && /^\s*\??\.\s*[\w$]+\s*(?:[;,\n]|$)/.test(next)) bound(bind[1], prop[1], home, top);
    else if (prop) put(home, prop[1]);
    else if (!bind || !plain) put(home, null);
    else if (bind[1].startsWith('{')) {
      if (bind[1].includes('...')) { put(home, null); continue; }
      for (const p of bind[1].slice(1, -1).split(',')) { const k = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?/.exec(p); if (k) bound(k[2] || k[1], k[1], home, top); }
    } else bound(bind[1], null, home, top);
  }
  for (const x of loadsOf(an)[1]) {
    if (!isIt(x[3])) continue;
    found = true;
    const home = unitAt(an, lineOf(x.index)); if (!home) continue;
    const clause = x[2].replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').replace(/^\s*type\b(?!\s*(?:,|from\b))/, '').trim();
    if (!clause) { put(home, null); continue; } // for its effects alone
    const names = /\{([^}]*)\}/.exec(clause);
    if (names) for (const p of names[1].split(',')) {
      const k = /^\s*(?:type\s+(?!as\b))?([\w$]+)(?:\s+as\s+([\w$]+))?/.exec(p); if (!k) continue;
      if (x[1] === 'export') put(home, k[1]); else bound(k[2] || k[1], k[1], home, true);
    }
    const rest = clause.replace(/\{[^}]*\}/, '');
    const all = /\*\s*(?:as\s+([\w$]+))?/.exec(rest);
    if (all) { if (x[1] === 'export' || !all[1]) put(home, null); else bound(all[1], null, home, true); }
    const whole = /^\s*([\w$]+)/.exec(rest);
    if (whole && !all) bound(whole[1], 'default', home, true);
  }
  return found ? out : null;
}

module.exports = { mask, analyse, changedUnits, namedUnits, usersIn, walksAll, reachOf, callsInFile, thisIsOwn, standsFor, behind, unitAt, lineAt, readersOf };
