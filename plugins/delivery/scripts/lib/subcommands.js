// scripts/lib/subcommands.js — whether a call of a program's function with a subcommand reaches what a change edited. For
// lib/capabilities.js: main(['state', id, 'merged']) runs one branch of a long function, and an edit under another
// subcommand is none of the caller's. Read by the shape of the code, never run; whatever cannot be told is reached.
const N = require('./code-names.js');

const esc = (s) => s.replace(/\$/g, '\\$');
// from an opening bracket to the one that closes it, or -1
function close(code, i) {
  let d = 0;
  for (let k = i; k < code.length; k++) { if ('([{'.includes(code[k])) d++; else if (')]}'.includes(code[k]) && !--d) return k; }
  return -1;
}
// the parts of [a, b) between separators that stand in no bracket: [[from, to]]
function split(code, a, b, sep) {
  const out = []; let d = 0; let s = a;
  for (let i = a; i < b; i++) { if ('([{'.includes(code[i])) d++; else if (')]}'.includes(code[i])) d--; else if (!d && code.startsWith(sep, i)) { out.push([s, i]); i += sep.length - 1; s = i + 1; } }
  out.push([s, b]);
  return out;
}
const said = (t) => (/^(['"])([^'"\\]*)\1$/.exec(t.trim()) || [])[2];

// What a function hands to `name`, for each call in it: [{ words, options }], or null where one of them cannot be told.
// words: the first words, before any option, null for one that is known at run time only; options: a Set, or null where some are made at run time
function handed(an, unit, name) {
  if (!unit) return null;
  const out = []; const from = an.at[unit.start - 1]; const to = an.at[unit.end]; const own = an.units.some((u) => u.names.includes(name) && !u.imports);
  const list = (a, b, more) => {
    const words = []; const options = new Set(); let open = Boolean(more); let first = true; let option = false; // option: the entry before is one, so this is its value
    for (const [p, q] of split(an.code, a + 1, b, ',')) {
      const t = an.text.slice(p, q).trim(); if (!t) continue;
      const w = said(t);
      if (t.startsWith('...')) { open = true; first = false; } else if (w !== undefined && w.startsWith('-')) { options.add(w.split('=')[0]); first = false; option = true; continue; } else if (/^`-/.test(t)) { open = true; first = false; } else if (first) words.push(w === undefined ? null : w); else if (w === undefined && !option) open = true;
      option = false;
    }
    return { words, options: open ? null : options };
  };
  for (const m of an.code.slice(from, to).matchAll(new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`, 'g'))) {
    const i = from + m.index; if (N.unitAt(an, N.lineAt(an, i)) !== unit) continue;
    if (own && !/\.\s*$/.test(an.code.slice(Math.max(0, i - 40), i))) continue; // the file's own function of that name
    const open = /^\s*\(\s*/.exec(an.code.slice(i + name.length, i + name.length + 40)); if (!open) return null;
    const at = i + name.length + open[0].length;
    if (an.code[at] === '[') { const end = close(an.code, at); if (end < 0 || !/^\s*[,)]/.test(an.code.slice(end + 1))) return null; out.push(list(at, end)); continue; }
    // a list kept under a name in the same function, to which options may be added
    const v = /^([\w$]+)\s*[,)]/.exec(an.code.slice(at, at + 80)); if (!v) return null;
    const uses = [...an.code.slice(from, to).matchAll(new RegExp(`(?<![\\w$.])${esc(v[1])}(?![\\w$])`, 'g'))].map((x) => from + x.index).filter((k) => k !== at);
    const made = uses.filter((k) => /\bconst\s+$/.test(an.code.slice(Math.max(0, k - 12), k))); if (made.length !== 1) return null;
    const eq = /^\s*=\s*(?=\[)/.exec(an.code.slice(made[0] + v[1].length)); if (!eq) return null;
    const a = made[0] + v[1].length + eq[0].length; const end = close(an.code, a); if (end < 0 || !/^\s*;/.test(an.code.slice(end + 1))) return null;
    let more = false;
    for (const k of uses.filter((x) => x !== made[0])) { const p = /^\s*\.\s*push\s*\(\s*(.)/.exec(an.text.slice(k + v[1].length)); if (!p || !/^['"`]-/.test(an.text.slice(k + v[1].length + p[0].length - 1))) return null; more = true; }
    out.push(list(a, end, more));
  }
  return out.length ? out : null;
}

// true, false, or null for what is not told, of a condition at [a, b); known: Map(name -> a word, or true or false)
function holds(an, a, b, known) {
  while (a < b && /\s/.test(an.code[a])) a++;
  while (b > a && /\s/.test(an.code[b - 1])) b--;
  if (/[?,]|=>|[^=!<>]=(?!=)/.test(an.code.slice(a, b).replace(/\?\./g, '.').replace(/\([^()]*\)|\[[^\]]*\]/g, ''))) return null; // a choice, an assignment: not read
  for (const [sep, end] of [['||', true], ['&&', false]]) {
    const l = split(an.code, a, b, sep); if (l.length < 2) continue;
    const r = l.map(([p, q]) => holds(an, p, q, known));
    return r.includes(end) ? end : r.includes(null) ? null : !end;
  }
  if (an.code[a] === '(' && close(an.code, a) === b - 1) return holds(an, a + 1, b - 1, known);
  const t = an.text.slice(a, b); let x;
  if ((x = /^([\w$]+)\s*([!=])==?\s*(['"][^'"]*['"])$/.exec(t))) { const w = known.get(x[1]); return typeof w === 'string' ? (w === said(x[3])) === (x[2] === '=') : null; }
  if ((x = /^\[([^\]]*)\]\s*\.\s*includes\s*\(\s*([\w$]+)\s*\)$/.exec(t))) { const w = known.get(x[2]); const l = x[1].split(',').map(said); return typeof w === 'string' && !l.includes(undefined) ? l.includes(w) : null; }
  if (an.code[a] === '!' && an.code[a + 1] !== '=') { const r = /^!\s*(?:[\w$]+$|\()/.test(t) && !(/^!\s*\(/.test(t) && close(an.code, an.code.indexOf('(', a)) !== b - 1) ? holds(an, a + 1, b, known) : null; return r === null ? null : !r; }
  if (/^[\w$]+$/.test(t) && known.has(t)) { const w = known.get(t); return typeof w === 'string' ? w !== '' : w; }
  return null;
}

// Follows the statements of a block [a, b) that these words run. dead: what they do not, [[from, to]]; helpers: the
// functions it declares, Map(name -> [from, to]); given: the names that hold the words, the parameter first. Returns
// whether it always ends the function
function follow(an, a, b, words, outer, dead, helpers, given) {
  const known = new Map(outer); // a name given in a block is that block's
  const { code } = an; const skip = (i) => { while (i < b && /[\s;]/.test(code[i])) i++; return i; };
  const has = (n, dot) => (dot ? given.slice(1).includes(n) : n === given[0]);
  const ends = (i) => { // the end of the statement at i
    let d = 0; const isIf = /^if\b/.test(code.slice(i, i + 3));
    for (let k = i; k < b; k++) {
      if ('([{'.includes(code[k])) d++;
      else if (')]}'.includes(code[k])) { d--; if (!d && code[k] === '}' && !/^\s*(?:[)\].,;=(+*/?:&|<>-]|(?:else|catch|finally|while)\b)/.test(code.slice(k + 1, b))) return k + 1; } else if (!d && code[k] === ';' && !(isIf && /^\s*else\b/.test(code.slice(k + 1, b)))) return k + 1;
    }
    return b;
  };
  const body = (i) => (code[i] === '{' ? [i + 1, close(code, i), close(code, i) + 1] : [i, ends(i), ends(i)]);
  // a body without brackets over several lines may hold the next statement, where no semicolon ends it
  const oneLine = (p, q) => { let d = 0; for (let k = p; k < q; k++) { if ('([{'.includes(code[k])) d++; else if (')]}'.includes(code[k])) d--; else if (!d && code[k] === '\n') return false; } return code[q - 1] === ';'; };
  const rest = (i) => { if (i < b && !/\bfunction\b/.test(code.slice(i, b))) dead.push([i, b]); return true; }; // a function declared further down is there all the same
  const branch = (i) => { // an if at i: { next, returns }
    const open = code.indexOf('(', i); const shut = close(code, open); const r = holds(an, open + 1, shut, known);
    const one = body(skip(shut + 1)); const go = ([p, q]) => follow(an, p, q, words, known, dead, helpers, given);
    const gone = ([p, q]) => { if (code[p - 1] === '{' || oneLine(p, q)) dead.push([p, q]); };
    let first = false; if (r === false) gone(one); else first = go(one);
    const more = /^\s*else\b\s*/.exec(code.slice(one[2], b));
    if (!more) return { next: one[2], returns: r === true && first };
    const two = body(one[2] + more[0].length); let second = false; if (r === true) gone(two); else second = go(two);
    return { next: two[2], returns: r === null ? first && second : r ? first : second };
  };
  for (let i = skip(a); i < b; i = skip(i)) {
    const t = code.slice(i, b); let x;
    if (/^if\s*\(/.test(t)) { const r = branch(i); if (r.returns) return rest(r.next); i = r.next; continue; }
    const end = Math.max(ends(i), i + 1);
    if (/^(?:return|throw)\b/.test(t)) return rest(end);
    if ((x = /^(?:const\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^()]*(?:\([^()]*\)[^()]*)*\)|[\w$]+)\s*=>|(?:async\s+)?function\s*\*?\s*([\w$]+))/.exec(t))) { if (split(code, i, end, ',').length === 1) helpers.set(x[1] || x[2], [i, end]); }
    // what a function makes of the words, const a = parse(argv), holds them in a._
    else if ((x = /^const\s+([\w$]+)\s*=\s*[\w$.]+\s*\(\s*([\w$]+)\s*[,)]/.exec(t)) && x[2] === given[0]) given.push(x[1]);
    // the words by the names they are given: const [cmd, id] = a._, const cmd = argv[0]
    else if ((x = /^const\s*\[([^\]]*)\]\s*=\s*([\w$]+)\s*(\.\s*_\s*)?;/.exec(t)) && has(x[2], x[3])) x[1].split(',').forEach((n, k) => { const w = /^\s*([\w$]+)\s*$/.exec(n); if (w) { known.delete(w[1]); if (typeof words[k] === 'string') known.set(w[1], words[k]); } });
    else if ((x = /^const\s+([\w$]+)\s*=\s*([\w$]+)(\s*\.\s*_)?\s*\[(\d+)\]\s*;/.exec(t)) && has(x[2], x[3])) { known.delete(x[1]); if (typeof words[x[4]] === 'string') known.set(x[1], words[x[4]]); } else if ((x = /^const\s+([\w$]+)\s*=(?!=)/.exec(t))) { const r = holds(an, i + x[0].length, end - 1, known); known.delete(x[1]); if (r !== null) known.set(x[1], r); } else if (/^(?:const|let|var)\b/.test(t)) for (const w of code.slice(i, end).matchAll(/[\w$]+/g)) known.delete(w[0]); // a name taken over
    i = end;
  }
  return false;
}

// The code of a file that a call of `name` with these words runs, a mark for each character
function liveIn(an, name, words) {
  const live = new Uint8Array(an.code.length); const done = new Map(); // unit -> whether it was asked with these words only
  const queue = [];
  // the units at the top by the names they declare
  const tops = new Map(); for (const u of an.units) if (!u.parent && u.kind === 'decl') for (const n of u.names) tops.set(n, u);
  const mark = (a, b) => { for (let k = a; k < b; k++) live[k] = 1; };
  const wordsIn = (a, b) => { const l = []; for (const m of an.code.slice(a, b).matchAll(/[A-Za-z_$][\w$]*/g)) if (live[a + m.index]) l.push(m[0]); return l; };
  const ask = (n, on) => { const u = tops.get(n); if (u && (!done.has(u) || (done.get(u) && !on))) { done.set(u, on); queue.push([u, on]); } };
  // what runs when the file is loaded may name anything
  for (const u of an.units) if (u.kind === 'other' || (u.kind === 'decl' && !u.names.length)) { const [a, b] = [an.at[u.start - 1], an.at[u.end]]; mark(a, b); for (const w of wordsIn(a, b)) ask(w, false); }
  if (done.has(tops.get(name))) return null;
  ask(name, true);
  while (queue.length) {
    const [u, on] = queue.shift(); if (done.get(u) !== on) continue; const a = an.at[u.start - 1]; const b = Math.min(an.at[u.end], an.code.length); mark(a, b);
    // the function that is called, and one it hands its own first argument on to, take these words
    const head = on && /^(?:export\s+)?(?:async\s+)?function\s+[\w$]+\s*\(\s*([\w$]+)/.exec(an.code.slice(a, b));
    if (!head) { for (const w of wordsIn(a, b)) ask(w, false); continue; }
    const shut = close(an.code, an.code.indexOf('(', a)); const open = an.code.indexOf('{', shut); const end = close(an.code, open); if (open < 0 || end < 0) return null;
    const dead = []; const helpers = new Map();
    // a word given another value is not followed
    if (new RegExp(`(?<![\\w$.])(?:${esc(head[1])}|[\\w$]+\\s*\\.\\s*_)\\s*(?:=(?![=>])|\\.\\s*(?:shift|splice|unshift|pop|reverse|sort)\\b)`).test(an.code.slice(open, end))) return null;
    follow(an, open + 1, end, words, new Map(), dead, helpers, [head[1]]);
    for (const [p, q] of dead) for (let k = p; k < q; k++) live[k] = 0;
    // a helper of the function runs where what runs names it
    const kept = new Map([...helpers].map(([n, [p, q]]) => [n, [p, q, live.slice(p, q)]])); for (const [p, q] of kept.values()) for (let k = p; k < q; k++) live[k] = 0;
    for (let grew = true; grew;) { grew = false; const l = new Set(wordsIn(a, b)); for (const [n, [p, , was]] of kept) if (l.has(n)) { live.set(was, p); kept.delete(n); grew = true; } }
    // every call of it hands on the words, or it is asked with any
    const l = wordsIn(a, b); const on1 = (w) => l.filter((y) => y === w).length === [...an.code.slice(a, b).matchAll(new RegExp(`(?<![\\w$.])${esc(w)}\\s*\\(\\s*${esc(head[1])}\\s*[,)]`, 'g'))].filter((m) => live[a + m.index]).length;
    for (const w of new Set(l)) if (tops.has(w) && tops.get(w) !== u) ask(w, on1(w));
  }
  // what a file gives out, taken by a name made at run time
  return an.units.some((u) => u.kind !== 'exports' && u.words.has('exports') && live[an.at[u.start - 1]]) ? null : live;
}

// a constant that is only a text of usage: said to who calls with other words
const isUsage = (an, u) => /^(?:const|let|var)\s+[\w$]+\s*=\s*(['"`])\s*usage\b(?:(?!\1)[^\\$]|\\.|\$(?!\{))*\1\s*;?\s*$/i.test(an.text.slice(an.at[u.start - 1], an.at[u.end]).trim());
// the options a constant list names, or null where it is any other thing
function optionsIn(an, name) {
  const u = an.units.find((x) => !x.parent && x.kind === 'decl' && x.names.length === 1 && x.names[0] === name); if (!u) return null;
  const m = /^(?:const|let|var)\s+[\w$]+\s*=\s*(?:new\s+Set\s*\(\s*)?\[([^\]]*)\]\s*\)?\s*;?$/.exec(an.text.slice(an.at[u.start - 1], an.at[u.end]).trim()); if (!m) return null;
  const l = m[1].split(',').filter((x) => x.trim()).map(said); return l.includes(undefined) ? null : new Set(l);
}

// Whether what a change edited of a file may be run by the calls of `name` in this function of another file. A and B: the
// file before and after; lines: its changed lines on each side
function reached({ A, B, lines, name, from, unit }) {
  const calls = handed(from, unit, name); if (!calls || calls.some((c) => typeof c.words[0] !== 'string')) return true;
  const [x, y] = [A.exports.get(name), B.exports.get(name)]; if (![x, y].every((e) => e && (e.raw === name || e.decl))) return true;
  // an option the list gained, that no call gives, is none of theirs
  const gained = (n, c) => { const [p, q] = [optionsIn(A, n), optionsIn(B, n)]; return p && q && c.options && [...p].every((o) => q.has(o)) && [...q].every((o) => p.has(o) || (/^-/.test(o) && !c.options.has(o))); };
  for (const c of calls) for (const [an, l] of [[A, lines.before], [B, lines.after]]) {
    const live = liveIn(an, name, c.words); if (!live) return true;
    for (const [a, b] of l) for (let n = a; n <= b; n++) {
      if (an.blank(n)) continue;
      const u = N.unitAt(an, n); if (!u) return true;
      if (u.kind === 'exports' || u.kind === 'none') continue;
      const top = u.parent || u; if (top.kind === 'decl' && top.names.length === 1 && (isUsage(an, top) || gained(top.names[0], c))) continue;
      for (let k = an.at[n - 1]; k < an.at[n]; k++) if (live[k] && /\S/.test(an.code[k] || ' ')) return true;
    }
  }
  return false;
}

module.exports = { reached, handed };
