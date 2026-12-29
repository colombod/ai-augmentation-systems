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
// class stands in, to. Whose object it is is mostly not told: a call is left out only where every type or `new` that the
// file gives the object's name is another class of that file with a method of its own called so
function callersOf(an, member, to) {
  const cls = member.slice(0, member.indexOf('.')); const method = member.slice(cls.length + 1); const esc = (s) => s.replace(/\$/g, '\\$');
  const extend = (c) => to.units.some((t) => t.names.includes(c) && /\bextends\b/.test(t.code)); // an object of it may be called by the other's type
  const others = new Set(extend(cls) ? [] : to.units.filter((t) => t.kind === 'member' && t.name.endsWith(`.${method}`)).map((t) => t.name.slice(0, -method.length - 1)).filter((c) => c !== cls && !extend(c)));
  const types = (name) => [...an.code.matchAll(new RegExp(`(?<![\\w$#])${esc(name)}\\s{0,8}[?!]?\\s{0,8}(?::\\s*([^=;,(){}\\n]+)|=\\s*(?:await\\s+)?new\\s+([\\w$.]+)|=(?![=>])()|(?=[,)])(?<=[(,]\\s*${esc(name)}\\s*)()(?=[^()]*\\)\\s*(?:=>|\\{)))`, 'g'))].map((x) => x[1] || x[2] || '');
  const elsewhere = (name) => { const l = types(name); return l.length > 0 && l.every((t) => { const x = /^(?:(?:Pick|Readonly|Partial|Required)\s*<\s*)?([\w$]+)\s*(?:<[^|&]*|,.*|>)?\s*$/.exec(t.trim()); return x && others.has(x[1]); }); };
  const calls = new RegExp(`\\.\\s*${esc(method)}(?![\\w$])`, 'g');
  // read back from the point, a few characters: a pattern with the name before it takes minutes on a long blanked comment
  const holder = (code, i) => (/([\w$#]+)$/.exec(code.slice(Math.max(0, i - 120), i).trimEnd().replace(/[?!]$/, '').trimEnd()) || [])[1];
  return an.units.filter((u) => !u.imports && [...u.code.matchAll(calls)].some((m) => { const h = others.size && holder(u.code, m.index); return !(h && elsewhere(h)); }));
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
