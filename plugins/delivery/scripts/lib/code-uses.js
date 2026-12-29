// scripts/lib/code-uses.js — which function of one file uses which function of another, over a code map. For
// lib/capabilities.js (what rests on a change) and lib/capability-retire.js (what nothing would use any more).
// Read by the shape of the code (lib/code-names.js), never run: where the name cannot be told, the whole file is meant.
const C = require('./codemap.js');
const N = require('./code-names.js');

// the units of a file, read once for a map; .large holds the files too large to read by function
const readers = new WeakMap();
function reader(map) {
  if (readers.has(map)) return readers.get(map);
  const seen = new Map();
  const look = (f) => {
    if (!seen.has(f)) { const why = {}; seen.set(f, C.langOf(f) === 'js' && map.texts[f] !== undefined ? N.analyse(map.texts[f], why, look.mask(f)) : null); if (why.large) look.large.add(f); }
    return seen.get(f);
  };
  look.large = new Set();
  // the code of a file with its strings and comments blanked, made once: { code, ok }
  const masks = new Map();
  look.mask = (f) => { if (!masks.has(f)) masks.set(f, N.mask(map.texts[f])); return masks.get(f); };
  readers.set(map, look);
  return look;
}

// Which functions of `from` use `to`: [{ unit (null: cannot be told), names: Set or null (not told by name) }]. A script
// run by its path is used by the function that holds the path, or by those that read the constant it stands in.
function usesOf(map, look, from, edge, to) {
  const an = look(from);
  if (!an) return [{ unit: null, names: null }];
  const m = N.usersIn(an, (spec) => map.resolve(from, { spec, kind: 'require' }).includes(to));
  if (m) return [...m].map(([unit, names]) => ({ unit, names }));
  const at = N.unitAt(an, edge.line);
  if (!at) return [{ unit: null, names: null }];
  const by = at.kind === 'decl' && at.end - at.start < 3 ? an.units.filter((u) => u.kind !== 'exports' && N.callsInFile(an, u).has(at)) : [];
  return (by.length ? by : [at]).map((unit) => ({ unit, names: null, run: true }));
}

// The functions of a file that call a method, 'Marks.rows', by its name; ask it only of a file that loads the one the
// class stands in, to. Whose object it is is mostly not told. A call is left out only where the function itself says that
// it is of another class of that file with a method so called: const r = new Rows(), or its own parameter r: Rows, and
// nothing else done with r there but reading its members; or where it is this.r, and its class declares r: Rows. In any
// doubt the function counts
function callersOf(an, member, to) {
  const cls = member.slice(0, member.indexOf('.')); const method = member.slice(cls.length + 1); const esc = (s) => s.replace(/\$/g, '\\$');
  const extend = (c) => to.units.some((t) => t.names.includes(c) && /\bextends\b/.test(t.code)); // an object of it may be called by the other's type
  // under the name the class has there, brought in as it is and not declared again
  const plain = (c) => an.units.some((u) => u.imports && (u.imports.get(c) || '').endsWith(`#${c}`)) && !an.units.some((u) => !u.imports && new RegExp(`(?:\\b(?:const|let|var|class|function)\\s+|[{,(]\\s*)${esc(c)}(?![\\w$])\\s*[=,){]`).test(u.code));
  const others = new Set(extend(cls) ? [] : to.units.filter((t) => t.kind === 'member' && t.name.endsWith(`.${method}`)).map((t) => t.name.slice(0, -method.length - 1)).filter((c) => c !== cls && !extend(c) && plain(c)));
  const calls = new RegExp(`\\.\\s*${esc(method)}(?![\\w$])`, 'g'); const uses = an.units.filter((u) => !u.imports && u.code.search(calls) >= 0);
  if (!others.size) return uses;
  // the class that a class declares for a property of its own, as a field or a parameter of its constructor; null where it
  // declares none, more than one, or anything but the plain name of a class
  const declared = (home, name) => {
    const found = []; const n = esc(name); const a = an.at[home.start - 1]; const code = an.code.slice(a, an.at[home.end]);
    const field = new RegExp(`^\\s*(?:(?:private|protected|public|readonly|declare|override)\\s+)*${n}\\s*(?:[?!]\\s*)?(?::\\s*([\\w$]+)\\s*(?:;|=(?![=>]))|(?![\\w$]))`);
    for (let l = home.start; l <= home.end; l++) if (an.depth[l - 1] === 1) { const x = field.exec(an.code.slice(an.at[l - 1], an.at[l - 1] + 300)); if (x) found.push(x[1] || null); }
    for (const m of code.matchAll(/\bconstructor\s*\(/g)) {
      let d = 0; let from = m.index + m[0].length;
      for (let y = from - 1; y < code.length; y++) {
        const end = ')]}'.includes(code[y]) && !--d; if ('([{'.includes(code[y])) d++;
        if (!end && !(d === 1 && code[y] === ',')) continue;
        const x = new RegExp(`^\\s*(?:(?:private|protected|public|readonly|override)\\s+)+${n}\\s*(?::\\s*([\\w$]+)\\s*(?:=[^>][\\s\\S]*)?$|(?![\\w$]))`).exec(code.slice(from, y)); if (x) found.push(x[1] || null);
        if (end) break;
        from = y + 1;
      }
    }
    return found.length === 1 ? found[0] : null;
  };
  const told = (u, i) => {
    const own = /(?:^|[^\w$.])this\s*\.\s*(#?[\w$]+)$/.exec(an.code.slice(Math.max(0, i - 120), i).trimEnd().replace(/[?!]$/, ''));
    // a function inside may have a `this` of its own
    if (own) return u.kind === 'member' && !/\bfunction\b|[{,]\s*(?:async\s+)?[\w$]+\s*\([^()]*\)\s*\{/.test(u.code) && others.has(declared(u.parent, own[1]));
    // read back from the point, a few characters: a pattern with the name before it takes minutes on a long blanked comment
    const x = /(^|[^\w$#.\s])\s*([\w$]+)$/.exec(an.code.slice(Math.max(0, i - 120), i).trimEnd().replace(/[?!]$/, '')) || /(\b(?:return|await|yield)\s+)([\w$]+)$/.exec(an.code.slice(Math.max(0, i - 120), i).trimEnd().replace(/[?!]$/, ''));
    if (!x) return false;
    const h = x[2]; const home = u.kind === 'member' || !u.parent ? u : u.parent; const a = an.at[home.start - 1]; const code = an.code.slice(a, an.at[home.end]);
    if (home.kind !== 'member' && !/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b|^(?:export\s+)?const\s+[\w$]+\s*=\s*(?:async\s*)?\(/.test(code)) return false;
    const all = [...code.matchAll(new RegExp(`(?<![\\w$#])${esc(h)}(?![\\w$])`, 'g'))].map((m) => m.index).filter((k) => !/(?:^|[^.])\.\s*$/.test(code.slice(Math.max(0, k - 20), k)));
    const here = (k) => { const l = code.slice(Math.max(0, k - 40), k); const r = code.slice(k + h.length, k + h.length + 200); return { made: /\bconst\s+$/.test(l) && /^\s*(?::[^=;]*)?=\s*new\s+([\w$]+)\s*\(/.exec(r), typed: /[(,]\s*$/.test(l) && /^\s*:\s*([\w$]+)\s*[,)]/.exec(r) }; };
    const bound = all.filter((k) => { const y = here(k); return y.made || y.typed; }); if (bound.length !== 1) return false;
    const [k] = bound; const { made, typed } = here(k); if (!others.has((made || typed)[1])) return false;
    if (!all.every((y) => y === k || /^\s*[?!]?\s*\.(?!\s*\.)/.test(code.slice(y + h.length, y + h.length + 40)))) return false;
    if (typed) { // in the function's own list of parameters, and no deeper
      const open = code.indexOf('('); let d = 0;
      for (let y = open; y < k; y++) { if ('([{'.includes(code[y])) d++; else if (')]}'.includes(code[y])) { d--; if (!d) return false; } }
      return d === 1;
    }
    // the value ends there, and the call stands after it in the same block or one inside it
    let d = 0; let y = k + h.length + made[0].length - 1;
    for (; y < code.length; y++) { if ('([{'.includes(code[y])) d++; else if (')]}'.includes(code[y]) && !--d) break; }
    if (!/^\s*;/.test(code.slice(y + 1)) || i - a <= y) return false;
    for (y++; y < i - a; y++) { if ('([{'.includes(code[y])) d++; else if (')]}'.includes(code[y]) && --d < 0) return false; }
    return true;
  };
  return uses.filter((u) => { const l = [...an.code.slice(an.at[u.start - 1], an.at[u.end]).matchAll(calls)].map((m) => an.at[u.start - 1] + m.index).filter((i) => N.unitAt(an, N.lineAt(an, i)) === u); return !l.length || l.some((i) => !told(u, i)); });
}

// Every use in the product: [{ from, unit, to, target, line, kind }]. unit: the function that uses; target: the function
// used; null for either where it is the whole file. Inside one file from and to are the same.
// only: the uses by these files
function allUses(map, look, only = null) {
  const out = [];
  for (const [from, es] of map.edges) {
    if (only && !only.has(from)) continue;
    const an = look(from);
    if (an) for (const unit of an.units) if (unit.kind !== 'exports') for (const target of N.callsInFile(an, unit)) out.push({ from, unit, to: from, target, line: unit.start, kind: 'same file' });
    for (const e of es) {
      const to = look(e.to);
      const put = (unit, target) => out.push({ from, unit, to: e.to, target, line: unit && unit.names.length ? unit.start : e.line, kind: e.kind });
      if (e.kind === 'mention' || !an) { put(null, null); continue; }
      for (const { unit, names, run } of usesOf(map, look, from, e, e.to)) {
        const l = !to ? [] : run ? to.units.filter((u) => u.name === 'main') : names ? [...names].map((n) => N.behind(to, n).filter((u) => !u.imports)) : [];
        const targets = run ? l : l.every((x) => x.length) ? l.flat() : [];
        if (targets.length) targets.forEach((t) => put(unit, t)); else put(unit, null);
      }
      if (to) for (const t of to.units) if (t.kind === 'member' && !/\.(?:#|constructor$)/.test(t.name)) for (const u of callersOf(an, t.name, to)) put(u, t);
    }
  }
  return out;
}

module.exports = { reader, usesOf, callersOf, allUses };
