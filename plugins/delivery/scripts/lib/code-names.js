// scripts/lib/code-names.js — which exported names of a JavaScript or TypeScript file a diff may have changed, and
// which names of a module another file uses. For "who rests on it" (lib/capabilities.js), one step, by function.
// Reads the shape of the text, never runs it. Every rule leans one way: what cannot be told is null, and the caller
// then takes the whole file as changed or used. A name wrongly left out would be a capability not named.
const IDENT = /[A-Za-z_$][\w$]*/g;
// `x! / y` is TypeScript's non-null mark before a division, so ! counts only where nothing stands before it
const REGEX_AFTER = /(?:^|(?<![\w$)\]])!|[(,=:[&|?{};+\-*%<>~^]|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))$/;
const IN_STRING = '\u0001';

// The text at the same length with comments blanked and the insides of strings, templates and regular expressions
// replaced by a mark; the bracket depth at each line's start; ok is false where the brackets do not come out even
// (JSX, a misread regular expression): nothing is then told from this file.
function mask(text) {
  const out = text.split('');
  const fill = (a, b, c) => { for (let k = a; k < b && k < out.length; k++) if (out[k] !== '\n') out[k] = c; };
  const stack = [];
  const depth = [0];
  const PAIR = { ')': '(', ']': '[', '}': '{' };
  let ok = true;
  let last = ''; // the last few characters of code read, for telling a regular expression from a division
  let i = text.startsWith('#!') ? (text.indexOf('\n') < 0 ? text.length : text.indexOf('\n')) : 0;
  fill(0, i, ' ');
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') { depth.push(stack.length); i++; continue; }
    if (stack[stack.length - 1] === '`') {
      if (c === '\\') { fill(i, i + 2, IN_STRING); if (text[i + 1] === '\n') depth.push(stack.length); i += 2; continue; }
      if (c === '`') { stack.pop(); last = ')'; i++; continue; }
      if (c === '$' && text[i + 1] === '{') { stack.push('${'); last = '{'; i += 2; continue; }
      fill(i, i + 1, IN_STRING); i++; continue;
    }
    if (c === '/' && text[i + 1] === '/') { let e = text.indexOf('\n', i); if (e < 0) e = text.length; fill(i, e, ' '); i = e; continue; }
    if (c === '/' && text[i + 1] === '*') {
      const at = text.indexOf('*/', i + 2);
      if (at < 0) { ok = false; break; }
      for (let k = i; k < at; k++) if (text[k] === '\n') depth.push(stack.length);
      fill(i, at + 2, ' '); i = at + 2; continue;
    }
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < text.length && text[e] !== c && text[e] !== '\n') { if (text[e] === '\\') { if (text[e + 1] === '\n') depth.push(stack.length); e++; } e++; }
      if (text[e] !== c) { ok = false; break; }
      fill(i + 1, e, IN_STRING); last = ')'; i = e + 1; continue;
    }
    if (c === '/' && REGEX_AFTER.test(last)) {
      let e = i + 1; let set = false;
      while (e < text.length && text[e] !== '\n' && (set || text[e] !== '/')) { if (text[e] === '\\') e++; else if (text[e] === '[') set = true; else if (text[e] === ']') set = false; e++; }
      if (text[e] !== '/') { ok = false; break; }
      fill(i + 1, e, IN_STRING); last = ')'; i = e + 1; continue;
    }
    if (c === '`') stack.push('`');
    else if (c === '(' || c === '[' || c === '{') stack.push(c);
    else if (PAIR[c]) {
      const open = stack.pop();
      if (open !== PAIR[c] && !(c === '}' && open === '${')) { ok = false; break; }
    }
    if (!/\s/.test(c)) last = (last + c).slice(-12); else if (/[\w$]$/.test(last)) last = `${last} `.slice(-12);
    // a word and a space before a slash: `return /x/` is read by the word
    if (/ $/.test(last) && text[i + 1] === '/') last = last.trimEnd();
    i++;
  }
  return { code: out.join(''), depth, ok: ok && !stack.length };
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

// The top-level statements of a file and what it exports, or null where they cannot be read:
// { regions: [{ start, end, kind: 'decl' | 'none' | 'exports' | 'other', names, words }], exports: Map(name -> { words, raw }), blank(line) }
function analyse(text) {
  const m = mask(text);
  if (!m.ok) return null;
  const lines = m.code.split('\n');
  const at = [0]; for (const l of lines) at.push(at[at.length - 1] + l.length + 1);
  const starts = [];
  lines.forEach((l, i) => { if (m.depth[i] === 0 && /^[^\s.?:+|&=,)\]}*/<>-]/.test(l)) starts.push(i); });
  const regions = []; const exported = new Map();
  const add = (name, a, b) => exported.set(name, { words: wordsOf(m.code.slice(a, b)), raw: text.slice(a, b).replace(/\s+/g, ' ').trim() });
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
      for (const v of code.matchAll(/(?:^|[;\n]\s*)(?:export\s+)?(?:const|let|var)\s+/g)) {
        if (v.index && code.slice(0, v.index).split('').reduce((d, c) => d + ('([{'.includes(c) ? 1 : ')]}'.includes(c) ? -1 : 0), 0)) continue;
        for (const [p, q] of parts(code, v.index + v[0].length, code.length)) {
          const one = code.slice(p, q); const n = /^\s*([\w$]+)/.exec(one);
          if (n) r.names.push(n[1]); else if (/^\s*[{[]/.test(one)) r.names.push(...wordsOf(one.slice(0, closing(one, one.search(/[{[]/)) + 1)));
        }
      }
      if (x[1]) for (const n of r.names) add(n, a, b);
    } else if (/^import\b(?!\s*\()/.test(code)) { r.kind = 'decl'; r.names = [...r.words].filter((w) => !['import', 'from', 'as', 'type'].includes(w)); }
    else if ((x = /^export\s*(?:type\s*)?\{/.exec(code))) {
      r.kind = 'exports'; const open = a + x[0].length - 1; const close = closing(m.code, open);
      for (const [p, q] of parts(m.code, open + 1, close)) { const k = /([\w$]+)\s*$/.exec(m.code.slice(p, q)); if (!k) return null; add(k[1], p, q); }
    } else if (/^export\s+default\b/.test(code)) { r.kind = 'exports'; add('default', a, b); }
    else if (/^export\s*\*/.test(code)) { r.kind = 'exports'; add(null, a, b); }
    else if (MAIN.test(code) || /^(['"])\u0001*\1\s*;?\s*$/.test(code)) r.kind = 'none'; // a script's own start; 'use strict'
  }
  // a comment or an empty line changes no function
  return { regions, exports: exported, blank: (n) => !(lines[n - 1] || '').trim() };
}

// one side of a diff: the declarations its changed lines are in, then whatever in the file names one of them
function hitsOf(an, ranges) {
  const hit = new Set();
  for (const [a, b] of ranges) for (let n = a; n <= b; n++) {
    if (an.blank(n)) continue;
    const r = an.regions.find((x) => x.start <= n && x.end >= n);
    if (!r || r.kind === 'other') return null;
    for (const name of r.names) hit.add(name);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const r of an.regions) {
      if (r.kind !== 'decl' || r.names.every((n) => hit.has(n)) || ![...r.words].some((w) => hit.has(w))) continue;
      for (const n of r.names) hit.add(n);
      grew = true;
    }
  }
  return hit;
}

// The exported names a change of one file may change: { names, exports }, or null when it cannot be told.
// before, after: its text on each side; ranges: { before, after } as [[from, to]] of changed lines on each side.
function changedNames(before, after, ranges) {
  const A = analyse(before); const B = analyse(after);
  if (!A || !B || (!A.exports.size && !B.exports.size)) return null;
  const names = new Set();
  for (const [an, rs] of [[A, ranges.before], [B, ranges.after]]) {
    const hit = hitsOf(an, rs);
    if (!hit) return null;
    for (const [n, e] of an.exports) if (n !== null && [...e.words].some((w) => hit.has(w))) names.add(n);
  }
  // an entry of the export list that came, went or stands for something else
  for (const n of new Set([...A.exports.keys(), ...B.exports.keys()])) {
    const x = A.exports.get(n); const y = B.exports.get(n);
    if (x && y && x.raw === y.raw) continue;
    if (n === null) return null; // what is passed on whole (...x, export *)
    if (!x || !y || !names.has(n)) names.add(n);
  }
  return { names, exports: new Set([...A.exports.keys(), ...B.exports.keys()].filter((n) => n !== null)) };
}

// the names read off a variable that holds a module, added to `used`; false when the module is passed on whole
function readsOf(code, v, declaredAt, used) {
  let any = false;
  for (const m of code.matchAll(new RegExp(`(?<![\\w$])${v.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))) {
    if (m.index >= declaredAt[0] && m.index < declaredAt[1]) continue;
    const before = code.slice(Math.max(0, m.index - 40), m.index); const after = code.slice(m.index + v.length, m.index + v.length + 80);
    if (/\.\s*$/.test(before) && !/\.\.\.$/.test(before)) continue; // another object's property
    const p = /^\s*\??\.\s*([\w$]+)/.exec(after);
    if (p && !/\.\.\.$/.test(before)) { used.add(p[1]); any = true; continue; }
    if (/^\s*:/.test(after) && /[{,]\s*$/.test(before)) continue; // a key
    return false;
  }
  return any;
}

// The names `text` uses of the module that `isIt(spec)` recognises, or null when it cannot be told (then: all of them)
function usedNames(text, isIt) {
  const m = mask(text);
  if (!m.ok) return null;
  const used = new Set(); let found = false;
  const real = (i) => m.code[i] === text[i] && /\S/.test(text[i]);
  for (const x of text.matchAll(/\b(require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (!real(x.index) || !isIt(x[2])) continue;
    found = true;
    if (x[1] === 'import') return null;
    const end = x.index + x[0].length;
    const prop = /^\s*\??\.\s*([\w$]+)/.exec(m.code.slice(end, end + 200));
    if (prop) { used.add(prop[1]); continue; }
    const head = m.code.slice(Math.max(0, x.index - 4000), x.index);
    const bind = /(?:const|let|var)\s+([\w$]+|\{[^{}]*\})\s*=\s*$/.exec(head);
    if (!bind || !/^\s*(?:[;,\n]|$)/.test(m.code.slice(end, end + 200))) return null;
    if (bind[1].startsWith('{')) {
      if (bind[1].includes('...')) return null;
      for (const p of bind[1].slice(1, -1).split(',')) { const k = /^\s*([\w$]+)/.exec(p); if (k) used.add(k[1]); }
    } else if (!readsOf(m.code, bind[1], [x.index - head.length + bind.index, end], used)) return null;
  }
  for (const x of text.matchAll(/\b(import|export)\b([^'";()]*?)(?:\bfrom\s*)?['"]([^'"]+)['"]/g)) {
    if (!real(x.index) || !isIt(x[3])) continue;
    found = true;
    const clause = x[2].replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').replace(/^\s*type\b(?!\s*(?:,|from\b))/, '').trim();
    if (!clause) return null; // for its effects alone
    const list = /\{([^}]*)\}/.exec(clause);
    if (list) for (const p of list[1].split(',')) { const k = /^\s*(?:type\s+(?!as\b))?([\w$]+)/.exec(p); if (k) used.add(k[1]); }
    const rest = clause.replace(/\{[^}]*\}/, '');
    const all = /\*\s*(?:as\s+([\w$]+))?/.exec(rest);
    if (all && (x[1] === 'export' || !all[1] || !readsOf(m.code, all[1], [x.index, x.index + x[0].length], used))) return null;
    const whole = /^\s*([\w$]+)/.exec(rest);
    if (whole) used.add('default');
  }
  return found ? used : null;
}

module.exports = { mask, analyse, changedNames, usedNames };
