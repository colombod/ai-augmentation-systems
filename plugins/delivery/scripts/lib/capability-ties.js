// scripts/lib/capability-ties.js — the ties a change has with no call between them, for lib/capabilities.js: who reads
// the data the changed functions write, what else a changed dispatcher runs or a run goes on to, and who names a file in
// a string. Each is printed apart from the calls, as it says less. Information only.
//
// What is in here and what is left out was chosen on 20 merges of two products; how often the whole answer is right was
// then measured on others (docs/reference.md, The map by capability).
const path = require('path');
const C = require('./codemap.js');
const D = require('./data-names.js');
const N = require('./code-names.js');
const U = require('./code-uses.js');

// a name of data that more capabilities use than this ties nobody to anybody: it is told in a line of its own, never in silence
const WIDEST = 8;
const STEPS = 5; // how often a path is handed on before somebody opens it
const word = (w) => new RegExp(`(?<![\\w$.])${w.replace(/\$/g, '\\$')}(?![\\w$])`);
const isStore = (key) => /^(?:file|folder|table) /.test(key);
const isFunction = (u) => /=>|\bfunction\b/.test(u.code);

// x: { head, look, where, isTest, capabilities (how many) }; where(file) is its place in the list (lib/capabilities.js)
function ties({ head, look, where, isTest, capabilities }) {
  const mine = head.files.filter((f) => C.langOf(f) === 'js' && !isTest(f) && !where(f).kind.startsWith('proving'));
  const isMine = new Set(mine); const bases = new Map(); for (const f of head.files) { const b = path.posix.basename(f); bases.set(b, (bases.get(b) || 0) + 1); }
  let starts = null; // the programs of the product: files with a main that starts when they are run
  const widest = Math.min(WIDEST, Math.ceil(capabilities / 2) - 1 || 1);
  const idOf = (file, u) => `${file}\0${u.name}`;
  const put = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };

  // Who names which data, read when first asked. byName: Map(key -> [{ file, unit, line, dir, owners }]), byUnit the
  // other way round. A file, a folder or a table is also named by whoever calls the function that opens it, one step;
  // a function that only says where a file is hands the name on until somebody opens it.
  let read = null;
  const data = () => {
    if (read) return read;
    const byName = new Map(); const byUnit = new Map(); const calls = new Map();
    const files = mine.filter(look); const known = D.vocabulary(files.map(look));
    const add = (file, unit, x) => { put(byName, x.key, { ...x, file, unit, owners: where(file).of(unit) }); put(byUnit, idOf(file, unit), x); };
    for (const f of files) for (const [unit, l] of D.namesOf(look(f), known)) for (const x of l) add(f, unit, x);
    for (const u of U.allUses(head, look, isMine)) if (u.unit && u.target && !u.unit.imports) put(calls, idOf(u.to, u.target), u);
    let now = new Map(byUnit);
    for (let k = 0; k < STEPS && now.size; k++) {
      const next = new Map();
      for (const [id, l] of now) for (const x of l) if (isStore(x.key)) for (const u of calls.get(id) || []) {
        const place = x.dir === null && !x.key.startsWith('table ');
        if (!place && x.through) continue;
        const y = { key: x.key, dir: place ? D.dirOf(u.unit) : x.dir, line: u.line, ...(place ? {} : { through: id.split('\0')[1] }) };
        if ((byUnit.get(idOf(u.from, u.unit)) || []).some((z) => z.key === y.key && z.dir === y.dir)) continue;
        add(u.from, u.unit, y); put(next, idOf(u.from, u.unit), y);
      }
      now = next;
    }
    read = { byName, byUnit, known };
    return read;
  };

  const usersOf = (key) => [...new Set((data().byName.get(key) || []).flatMap((x) => x.owners))];
  // The names too widely used to tie anybody, of those `want` asks for: [{ name, capabilities: who uses it }]
  const widely = (want = () => true) => [...data().byName.keys()].sort().map((name) => ({ name, capabilities: usersOf(name) })).filter((x) => x.capabilities.length > widest && want(x));

  // The capabilities that read what the changed functions of file p write: calls tie(owner, how) for each, and returns
  // the names too widely used to tell. sides: [[units of the file, whether a line of it changed], ...]; cu: its changed
  // functions. A field or a kind of record counts where its own line changed; a file, a folder or a table where the
  // function that writes it, or one of the same file that uses it, changed. A statement outside any function has no name
  // to go by: the file, folder or table it writes counts where one of its own lines changed, and its fields do not, as
  // most of those are options handed to a call.
  const shares = (p, sides, cu, tie) => {
    const { byName, byUnit, known } = data(); const said = new Map(); const wide = [];
    const say = (u, x) => { if (!said.has(x.key)) said.set(x.key, { fn: u.names.length ? u.name : null, line: x.line }); };
    const named = (l) => new Set(l.map((u) => u.name)); const changed = named(cu.units);
    for (const [an, inside] of sides) for (const [u, l] of D.namesOf(an, known)) if (!u.names.length || changed.has(u.name)) {
      const loose = !u.names.length && Array.from({ length: u.end - u.start + 1 }, (_, k) => u.start + k).some(inside);
      for (const x of l) if (x.dir === 'write' && (isStore(x.key) ? loose : u.names.length && D.stores(u) && inside(x.line))) say(u, x);
    }
    for (const u of cu.reached) if (u.names.length) for (const x of byUnit.get(idOf(p, u)) || []) if (isStore(x.key) && x.dir !== 'read') say(u, x);
    for (const [key, from] of said) {
      const l = byName.get(key) || [];
      if (usersOf(key).length > widest) { wide.push(key); continue; }
      const file = /^(?:file|folder) /.test(key);
      for (const x of l) {
        if (file ? x.dir !== 'read' : x.dir === 'write') continue;
        if (x.held || (x.file === p && changed.has(x.unit.name))) continue;
        for (const o of x.owners) tie(o, { file: p, ...from, name: key, user: x.file, userFn: x.unit.names.length ? x.unit.name : null, userLine: x.line, ...(x.through ? { through: x.through } : {}) });
      }
    }
    return wide;
  };

  // The functions of a file that name file p in a string or a pattern, by a name no other file has: Map(unit -> line).
  // joined: only as a part of a path being put together, join(root, 'hooks', 'gate.js')
  const namers = (an, p, joined) => {
    const out = new Map(); const base = path.posix.basename(p);
    // a name with no ending is a command's name as well (a stand-in called claude): it is the file only with its folder
    const inFolder = path.posix.extname(base) ? null : new RegExp(`(?:^|[^\\w-])${path.posix.basename(path.posix.dirname(p)).replace(/[.+*?^${}()|[\]\\]/g, '\\$&')}(?:/|['"]\\s*,\\s*['"])$`);
    if (!an || bases.get(base) > 1 || !(an.text.includes(base) || an.text.includes(base.replace(/\./g, '\\.')))) return out;
    for (const m of an.text.matchAll(new RegExp(`(?<![\\w-])${base.replace(/[.+*?^${}()|[\]\\]/g, '\\\\?$&')}(?![\\w-])`, 'g'))) {
      if (an.code[m.index] !== '\u0001') continue;
      if (inFolder && !inFolder.test(an.text.slice(Math.max(0, m.index - 100), m.index))) continue;
      if (joined && !/\b(?:join|resolve)\([^;\n]*,\s*['"]$/.test(an.text.slice(an.text.lastIndexOf('\n', m.index) + 1, m.index))) continue;
      const line = N.lineAt(an, m.index); const u = N.unitAt(an, line);
      if (u) for (const x of N.readersOf(an, u)) if (!out.has(x)) out.set(x, x === u ? line : x.start);
    }
    return out;
  };

  // In the same file as a changed function, with nothing of its own changed: tie(owner, how), why in how.
  //   'runs'   the changed function is the file's main, or the dispatcher of a program: it runs these functions
  //   'serves' it registers several tools or commands, and what they share changed
  //   'starts' it puts together the path of a program that has these functions (a stub that runs several gates)
  //   'then'   main runs the changed function and after it this one
  const sameFile = (p, cu, ownersOf, tie) => {
    const an = look(p); if (!an) return;
    const now = new Set(cu.units.map((u) => u.name));
    const add = (why, from, u, file = p) => { if (u.names.length && !u.imports && !(file === p && now.has(u.name))) for (const o of file === p ? ownersOf(u) : where(file).of(u)) tie(o, { why, file: p, fn: from.name, line: from.start, user: file, userFn: u.name, userLine: u.start }); };
    const program = !an.exports.size || an.units.some((u) => u.name === 'main');
    if (!starts) starts = mine.filter((f) => look(f) && look(f).units.some((u) => u.kind === 'none' && /\bmain\b/.test(u.code)));
    const programs = starts.filter((f) => f !== p && head.texts[p].includes(path.posix.basename(f)));
    for (const u of an.units) if (u.names.length && now.has(u.name)) {
      const parts = (u.inside || []).filter((x) => ['entry', 'command'].includes(x.kind)); const called = [...N.callsInFile(an, u)];
      if (u.name === 'main') for (const x of [...called, ...parts]) add('runs', u, x);
      else {
        for (const x of parts) add('serves', u, x);
        if (program && new Set(called.filter((x) => x.names.length && !x.imports).flatMap(ownersOf)).size > 2) for (const x of called) add('runs', u, x);
      }
      for (const f of programs) if (namers(an, f, true).has(u)) for (const x of look(f).units) add('starts', u, x, f);
    }
    // main's own lines and the values it keeps, in the order they stand
    const main = an.units.find((u) => u.name === 'main' && !u.parent); if (!main) return;
    const steps = [];
    for (let n = main.start; n <= main.end; n++) {
      const u = N.unitAt(an, n);
      if (u === main || (u.parent === main && u.kind === 'local' && !isFunction(u))) for (const x of N.callsInFile(an, u)) if (x !== main && x.names.some((w) => word(w).test(an.lines[n - 1]))) steps.push(x);
    }
    const first = steps.findIndex((x) => now.has(x.name));
    if (first >= 0) for (const x of steps.slice(first + 1)) if (isFunction(x)) add('then', steps[first], x);
  };

  return { shares, sameFile, namers, widely, files: mine };
}

module.exports = { ties, WIDEST };
