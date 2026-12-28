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

// the functions of a file that call a method by its name; whose object it is is not told, so ask it only of a file that
// loads the one the class stands in
const callersOf = (an, method) => an.units.filter((u) => !u.imports && new RegExp(`\\.\\s*${method.replace(/\$/g, '\\$')}(?![\\w$])`).test(u.code));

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
      if (to) for (const t of to.units) if (t.kind === 'member' && !/\.(?:#|constructor$)/.test(t.name)) for (const u of callersOf(an, t.name.slice(t.name.indexOf('.') + 1))) put(u, t);
    }
  }
  return out;
}

module.exports = { reader, usesOf, callersOf, allUses };
