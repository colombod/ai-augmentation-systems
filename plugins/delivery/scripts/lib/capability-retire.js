// scripts/lib/capability-retire.js — what taking a capability out comes to (map.js retire --by-capability), and what has no
// user today (map.js capabilities). It deletes nothing and offers no deletion: it shows who uses what and not whether
// anybody still uses the product that way, and taking something out is the owner's decision.
//
// Somebody may delete on this answer. For `retire` one rule says what goes: a use holds a file only when it is running
// code of something that stays (lib/capability-edits.js). What only names the file is a line to edit, and what may be
// another thing of the same name, or may load the file by a name made at run time, is said beside the file. For
// `capabilities` the older rule stands: whatever names a file, its name without the ending or a folder it stands in, or
// may load it, keeps it off the list of what nothing names. Both rest on one search (lib/named-by.js), and neither
// counts the documents about the product: plans, stories, reviews, the glossary.
const path = require('path');
const C = require('./codemap.js');
const U = require('./code-uses.js');
const N = require('./code-names.js');
const W = require('./named-by.js');
const E = require('./capability-edits.js');

const uniq = (l) => [...new Set(l)];
const isCode = (p) => ['js', 'py', 'go', 'rs', 'c', 'rb', 'php', 'sh', 'jvm'].includes(C.langOf(p));
const topOf = (u) => (u && u.parent ? topOf(u.parent) : u);
const { TEST_NAME } = E;
// a file that starts by itself, or reads what it was started with
const PROGRAM = /^#!|\brequire\.main\s*===|\bimport\.meta\.main\b|\b__name__\s*==|\bprocess\.argv\b|\bsys\.argv\b/;
const TESTS = ['test', 'shared-test', 'proving-test'];

// a document about the product, which uses nothing: unless the list gives it to a capability
const recordOf = (place) => (f) => W.isRecord(f) && !['own', 'shared'].includes(place(f).kind);

// The search of `capabilities`: ask(file, goes) -> { users: [use], check: [{ file, line, how }] }, where goes(file, unit) says what is
// taken out with it and so is no user. users: who loads, runs or names it for certain; check: where it is only named,
// what may load it by a name made at run time, or a place some program loads by itself
function asker(map, place, look, uses, files) {
  const by = (l, key) => { const m = new Map(); for (const x of l) { if (!m.has(x[key])) m.set(x[key], []); m.get(x[key]).push(x); } return m; };
  const into = by(uses.filter((x) => x.from !== x.to), 'to');
  const edges = by([...map.edges].flatMap(([from, es]) => es.filter((e) => e.kind !== 'mention').map((e) => ({ from, to: e.to, line: e.line, kind: e.kind }))), 'to');
  const named = W.namers(map, files); const reach = W.reachers(map, look); const placed = W.placed(map); const record = recordOf(place);
  const unitOf = (g, line) => (look(g) ? N.unitAt(look(g), line) : null);
  return (f, out) => {
    const goes = (g, unit) => record(g) || out(g, unit);
    const users = (into.get(f) || []).filter((x) => !W.isRegister(x.from) && !goes(x.from, x.unit)); const check = [];
    // a file that loads it as a whole needs it to stand, whichever function reads what it brings in
    for (const e of edges.get(f) || []) { const unit = unitOf(e.from, e.line); if (!goes(e.from, unit) && !users.some((x) => x.from === e.from)) users.push({ from: e.from, unit: unit && !unit.imports ? unit : null, to: f, target: null, line: e.line, kind: e.kind }); }
    const reached = reach(f);
    for (const x of reached.exact) { const line = x.line(); const unit = unitOf(x.from, line); if (!goes(x.from, unit) && !users.some((y) => y.from === x.from)) users.push({ from: x.from, unit, to: f, target: null, line, kind: 'path' }); }
    const seen = new Set(users.map((x) => x.from));
    for (const x of named(f).sort((a, b) => b.whole - a.whole)) {
      if (seen.has(x.file) || goes(x.file, null)) continue;
      const line = x.line(); const unit = unitOf(x.file, line); if (unit && goes(x.file, unit)) continue;
      seen.add(x.file);
      // with its ending, in quotes in code or anywhere in a script or a settings file: it may run or load it by that name
      const t = W.textOf(map, x.file); const lang = C.langOf(x.file); const at = /^[\w$.@ -]*['"`]/.test(t.slice(x.index, x.index + 200)) && /['"`/]/.test(t[x.index - 1] || '');
      if (x.whole && (isCode(x.file) && lang !== 'sh' ? at : lang !== 'doc') && place(x.file).kind !== 'none') users.push({ from: x.file, unit: null, to: f, target: null, line, kind: isCode(x.file) && lang !== 'sh' ? 'name' : 'mention' });
      else check.push({ file: x.file, line, how: x.whole ? 'names it' : 'names it without its ending' });
    }
    // a document that belongs to no capability uses nothing, and still names it
    const quiet = users.filter((x) => place(x.from).kind === 'none' && !isCode(x.from));
    for (const x of quiet) check.unshift({ file: x.from, line: x.line, how: 'names it' });
    const loose = new Map();
    // what a runner starts by the look of its name is no part of the product: only a name counts for it
    if (!TEST_NAME.test(f)) for (const x of reached.may) if (!loose.has(x.from) && !(TESTS.includes(place(x.from).kind) && x.to.folder !== undefined)) { const line = x.line(); if (!goes(x.from, unitOf(x.from, line))) loose.set(x.from, line); }
    const [first] = loose; if (first) check.push({ file: first[0], line: first[1], how: `may load it by a name made at run time${loose.size > 1 ? `, and so may ${loose.size - 1} other${loose.size > 2 ? 's' : ''}` : ''}` });
    const [near, more] = (function* () { for (const x of named.folder(f).values()) if (x.file !== f && !goes(x.file, null)) yield x; }());
    if (near) check.push({ file: near.file, line: near.line(), how: `names its folder ${near.folder}${more ? ', and so do others' : ''}` });
    const why = placed(f) || (!TEST_NAME.test(f) && isCode(f) && (C.langOf(f) === 'sh' || PROGRAM.test(map.texts[f] || '')) ? 'it is a program: somebody may start it by hand' : null); if (why) check.push({ file: f, line: null, how: why });
    return { users: users.filter((x) => !quiet.includes(x)), check };
  };
}

// whether a path made at run time is aimed at the very folder the file stands in, and not at one far above it
const aims = (f, to) => { const at = path.posix.dirname(f); const any = `zz-any${path.posix.extname(f)}`; return to.re ? to.re.test(`${at}/${any}`) && !to.re.test(path.posix.join(at, '..', 'zz-other', any)) : to.exact === at; };

// What holds each file of a capability that goes, and what only names it:
// ask(file, goes) -> { holds: [use], named: [{ file, line, test }], perhaps: [{ file, line, how, runs }], records: [{ file, line }] }
//   holds: running code of what stays, for certain or by its name in a string; named: a text, a test, a comment;
//   perhaps: the word alone, which may be another thing, its folder's name, and code that may load it at run time
function holder(map, place, look, uses, files) {
  const mine = (g) => files.includes(g) && C.langOf(g) === 'js'; // code of its own that stays, and only says the name of another, starting nothing there: that line is edited
  const isTest = (g) => TESTS.includes(place(g).kind) || TEST_NAME.test(g); const record = recordOf(place);
  const into = new Map(); for (const x of uses) if (x.from !== x.to && x.kind !== 'mention') { if (!into.has(x.to)) into.set(x.to, []); into.get(x.to).push(x); }
  const edges = new Map(); for (const [from, es] of map.edges) for (const e of es) if (e.kind !== 'mention') { if (!edges.has(e.to)) edges.set(e.to, []); edges.get(e.to).push({ from, ...e }); }
  const named = W.namers(map, files); const reach = W.reachers(map, look); const means = E.meaning(map); const heads = E.headed(map);
  const unitOf = (g, line) => (look(g) ? N.unitAt(look(g), line) : null); const runs = (g) => E.runs(map, g, isTest) && !record(g);
  // each place that names a file is read once, whatever is asked of it
  const kept = new Map();
  const seenOf = (f) => {
    if (!kept.has(f)) kept.set(f, { named: named(f).map((x) => ({ ...x, line: x.line(), means: means(f, x), stands: runs(x.file) ? E.standing(map, look, x.file, x.index) : null, told: E.isCommand(map, x.file, x.index) || (!isTest(x.file) && E.isListed(map, x.file, x)), alone: runs(x.file) && E.quoted(W.textOf(map, x.file), x.index, path.posix.basename(f)) })).filter((x) => x.means !== false).map((x) => (x.means && !E.usedBySettings(map, x, x.means) ? { ...x, says: true } : x)), folder: [...named.folder(f).values()].map((x) => ({ file: x.file, line: x.line(), folder: x.folder })), reach: { exact: reach(f).exact.map((x) => ({ from: x.from, line: x.line() })), may: reach(f).may.map((x) => ({ from: x.from, line: x.line(), blind: !x.to.re, near: aims(f, x.to) })) } });
    return kept.get(f);
  };
  return (f, goes) => {
    const s = seenOf(f); const holds = []; const only = []; const perhaps = new Map(); const records = [];
    const use = (x, sure) => { if (W.isRegister(x.from) || goes(x.from, x.unit)) return; if (!sure && !runs(x.from)) { only.push({ file: x.from, line: x.line, at: x.edge || x.line }); return; } if (!holds.some((y) => y.from === x.from && (y.line === x.line || !x.unit))) holds.push(x); };
    for (const x of into.get(f) || []) use(x);
    // a program reads the head of a role, an agent or a skill, and opens what it names there
    for (const x of heads.get(f) || []) if (!record(x.file)) use({ from: x.file, unit: null, to: f, target: null, line: x.line, kind: 'head' }, true);
    // a file that loads it as a whole needs it to stand, whichever function reads what it brings in
    for (const e of edges.get(f) || []) { const unit = unitOf(e.from, e.line); if (!holds.some((x) => x.from === e.from)) use({ from: e.from, unit: unit && !unit.imports ? unit : null, to: f, target: null, line: e.line, kind: e.kind }); }
    for (const x of s.reach.exact) if (!holds.some((y) => y.from === x.from)) use({ from: x.from, unit: unitOf(x.from, x.line), to: f, target: null, line: x.line, kind: 'path' });
    const loads = new Map(); for (const x of s.reach.may) if (runs(x.from) && !goes(x.from, unitOf(x.from, x.line)) && !(loads.has(x.from) && (x.blind || loads.get(x.from).near) && !x.near)) loads.set(x.from, x);
    for (const x of s.named) {
      if (record(x.file)) { if (x.means) records.push({ file: x.file, line: x.line }); continue; }
      const unit = unitOf(x.file, x.line); if (goes(x.file, null) || (unit && goes(x.file, unit))) continue;
      // a keyword or a description names it and opens nothing
      if (x.says) only.push({ file: x.file, line: x.line, at: x.line });
      else if (!x.means) {
        // the word in quotes in the very code that puts together a path to such a file: it asks for it by name
        if (x.alone && loads.has(x.file) && !loads.get(x.file).blind) use({ from: x.file, unit, to: f, target: null, line: x.line, kind: 'name' });
        else if (!perhaps.has(x.file)) perhaps.set(x.file, { file: x.file, line: x.line, how: 'holds its name as a word', runs: runs(x.file) });
      } else if (x.told) use({ from: x.file, unit: null, to: f, target: null, line: x.line, kind: 'name' }, true);
      else if (runs(x.file) && !(mine(x.file) && !(x.stands === 'path' && E.starts(map, x.file, x.line, x.index))) && ['path', 'code'].includes(x.stands)) { if (!holds.some((y) => y.from === x.file)) use({ from: x.file, unit: null, to: f, target: null, line: x.line, kind: mine(x.file) ? 'near' : 'name' }); }
      else only.push({ file: x.file, line: x.line, at: x.line });
    }
    // a name no common word has, in quotes anywhere in running code, where some code loads such files by a name made at run time
    if ([...loads.values()].some((x) => !x.blind)) for (const x of s.named) if (x.means === 'name' && !x.whole && x.alone && !x.says && !goes(x.file, unitOf(x.file, x.line))) use({ from: x.file, unit: unitOf(x.file, x.line), to: f, target: null, line: x.line, kind: 'name' });
    for (const x of loads.values()) perhaps.set(x.from, { file: x.from, line: x.line, how: 'may load it by a name made at run time', runs: true, loads: true, near: x.near });
    for (const x of s.folder) if (x.file !== f && !record(x.file) && !goes(x.file, null) && !perhaps.has(x.file)) perhaps.set(x.file, { file: x.file, line: x.line, how: `names its folder ${x.folder}`, runs: runs(x.file) });
    const held = new Set(holds.map((x) => x.from)); const told = new Set([...held, ...only.map((x) => x.file)]);
    return { holds, named: only.filter((x) => !held.has(x.file)), perhaps: [...perhaps.values()].filter((x) => !told.has(x.file) || (x.loads && !held.has(x.file))), records };
  };
}

function retire(map, cmp, id, { register = null } = {}) {
  if (!cmp.caps.some((c) => c.id === id)) return { sha: map.sha, error: `no capability is called ${id || '(none given)'}; map.js capabilities lists them` };
  const only = (l) => l.length === 1 && l[0] === id;
  const place = { get: cmp.place }; const isTest = (f) => TESTS.includes(place.get(f).kind);
  const look = U.reader(map); const uses = U.allUses(map, look);
  const files = map.files.filter((f) => only(place.get(f).owners) && !place.get(f).testOf.length);
  const tests = map.files.filter((f) => only(place.get(f).testOf) && !place.get(f).owners.length);
  const own = new Set(files.filter((f) => !place.get(f).ground)); const its = new Set([...own, ...tests]);
  const ask = holder(map, cmp.place, look, uses, [...its]); const placed = W.placed(map);
  // what goes with it: its files but those that running code of what stays uses, the functions only it claims in other
  // files, and then what only those use
  const stay = new Set(); // its own files that are held: these keep what they use themselves
  const kept = new Set(); // "file\0function": its own functions in files it shares that are held: so do these
  let ground = new Set(); // "file\0function" of shared ground
  const key = (f, u) => `${f}\0${topOf(u).name}`;
  // a line at the top of a file that stays, which brings something in, goes on being run whoever used what it brings
  const going = (f, u) => (its.has(f) ? !stay.has(f) : u && !u.imports && !kept.has(key(f, u)) ? (u.names.length > 0 && only(place.get(f).of(u))) || ground.has(key(f, u)) : false);
  const code = uses.filter((x) => x.kind !== 'mention' && !isTest(x.from));
  const into = new Map();
  for (const x of code) { if (!into.has(x.to)) into.set(x.to, []); into.get(x.to).push(x); }
  const free = map.files.filter((f) => place.get(f).ground && look(f)).map((f) => ({ f, units: look(f).units.filter((u) => u.kind === 'decl' && u.names.length && !u.imports && !place.get(f).of(u).length) }));
  const record = recordOf(cmp.place); const sure = keeps(map, look, place, free, (f) => its.has(f) || record(f));
  const spread = () => {
    ground = new Set();
    for (let grew = true; grew;) {
      grew = false;
      for (const { f, units } of free) for (const u of units) {
        if (ground.has(key(f, u)) || !sure(f, u)) continue;
        // a use of the whole file may be a use of this function too; a function that calls itself is no user
        const by = (into.get(f) || []).filter((x) => (x.target ? topOf(x.target) === u : x.from !== f) && !(x.from === f && topOf(x.unit) === u));
        if (by.some((x) => x.target) && by.every((x) => going(x.from, x.unit))) { ground.add(key(f, u)); grew = true; }
      }
    }
  };
  const say = (x) => ({ file: x.from, line: x.line, fn: x.unit && x.unit.names.length ? x.unit.name : null, uses: x.target && x.target.names.length ? x.target.name : null, kind: x.kind, owners: x.unit ? place.get(x.from).of(x.unit) : place.get(x.from).owners, ...(own.has(x.from) ? { stays: true } : {}) });
  const dedupe = (l) => [...new Map(l.map((x) => [`${x.file}:${x.line}:${x.fn}:${x.uses}`, x])).values()];
  // The files of the product a test loads, or names with their ending, whosever they are: it goes only when all of them do.
  // A path in pieces ('lib', 'x.js') is read as one; a base name that several files have is taken for its own ones
  const byBase = new Map(); for (const f of map.files) { const b = path.posix.basename(f); if (!byBase.has(b)) byBase.set(b, []); byBase.get(b).push(f); }
  const product = (f) => ['own', 'shared'].includes(place.get(f).kind) && !W.isRegister(f) && !record(f);
  const triedBy = (t) => {
    const to = new Set([...(map.edges.get(t) || []).filter((e) => e.kind !== 'mention').map((e) => e.to), ...uses.filter((x) => x.from === t && x.kind !== 'mention').map((x) => x.to)]);
    const words = (x) => x.match(/[\w@./-]*[\w-]\.\w+/g) || []; const s = map.texts[t] || '';
    for (const w of words(s)) for (const f of byBase.get(path.posix.basename(w)) || []) if (own.has(f)) to.add(f);
    const code = s.replace(/^\s*\/\/.*$/gm, ''); // what a comment names is not tried
    for (const w of uniq([...words(code), ...words(code.replace(/['"`]\s*,\s*['"`]/g, '/'))])) {
      const tail = w.replace(/^(?:\.{0,2}\/)+/, ''); const l = (byBase.get(path.posix.basename(tail)) || []).filter((f) => f === tail || f.endsWith(`/${tail}`)); if (l.length === 1) to.add(l[0]);
    }
    return [...to].filter((f) => f !== t && (own.has(f) || product(f)));
  };
  const tries = new Map(tests.map((t) => [t, triedBy(t)]));
  let all;
  const itsPart = (x) => Boolean(x.target && x.target.names.length && !x.target.imports) && !its.has(x.to) && only(place.get(x.to).of(x.target)) && !(x.from === x.to && !x.unit);
  for (let size = -1; size !== stay.size + kept.size;) {
    size = stay.size + kept.size; spread();
    for (const x of code) if (itsPart(x) && !going(x.from, x.unit)) kept.add(key(x.to, x.target));
    all = [...its].map((f) => ({ file: f, ...ask(f, going) }));
    for (const x of all) if (x.holds.length) stay.add(x.file);
    // a test of anything that stays goes on being needed, and so does one of which it is not told what it tests
    for (const t of tests) if (!tries.get(t).length || tries.get(t).some((f) => !own.has(f) || stay.has(f))) stay.add(t);
  }
  const gone = new Set([...its].filter((f) => !stay.has(f)));
  const shared = map.files.filter((f) => place.get(f).owners.length > 1 && place.get(f).owners.includes(id)); const part = map.files.filter((f) => place.get(f).ground && only(place.get(f).owners));
  const mineIn = (f) => (look(f) ? look(f).units.filter((u) => u.names.length && !u.imports && only(place.get(f).of(u))) : []);
  // who breaks: a function of somebody else's that uses one only this capability has, or that holds a file of it
  const breaks = new Map(); const needed = new Map();
  const broken = (x, to) => { for (const o of say(x).owners) if (o !== id) { if (!breaks.has(o)) breaks.set(o, []); breaks.get(o).push({ ...say(x), to }); } };
  for (const x of code) {
    const mine = x.target && x.target.names.length ? only(place.get(x.to).of(x.target)) : only(place.get(x.to).owners);
    if (!mine || (x.from === x.to && !x.unit) || going(x.from, x.unit)) continue;
    if (x.target) { const k = `${x.to}\0${x.target.name}`; if (!needed.has(k)) needed.set(k, []); if (!x.target.imports) needed.get(k).push(x); }
    broken(x, x.to);
  }
  for (const x of all) for (const y of x.holds) if (!breaks.size || ![...breaks.values()].flat().some((z) => z.file === y.from && z.to === x.file)) broken(y, x.file);
  // a part of a part goes with it: only the outermost is said
  const parts = [...shared, ...part].flatMap((f) => { const l = mineIn(f); return l.filter((u) => !l.includes(u.parent) && !needed.has(`${f}\0${u.name}`)).map((u) => ({ file: f, line: u.start, end: u.end, name: u.name })); });
  const named = all.filter((x) => gone.has(x.file)).flatMap((x) => x.named.map((y) => ({ file: y.file, line: y.at, of: x.file })));
  const allEdits = E.edits({ map, id, isTest, named, gone, shared, parts, register, counts: (f) => !record(f) && !W.isRegister(f) }).map((x) => (its.has(x.file) ? { ...x, kind: 'own' } : x));
  // the tests that stay, each with what it tests that stays, and its lines about what goes: files, and functions of a file it tries
  const keptTests = tests.filter((t) => stay.has(t) && !all.find((x) => x.file === t).holds.length).map((t) => {
    const by = allEdits.find((x) => x.file === t); const m = look.mask(t); const lines = (m && m.ok ? m.code : map.texts[t] || '').split('\n'); // no comment and no string
    const names = uniq(parts.filter((p) => tries.get(t).includes(p.file)).map((p) => p.name.split(/[:.]/).pop())).filter((n) => n.length > 3);
    const fns = names.flatMap((n) => { const re = new RegExp(`(?<![\\w$])${n.replace(/\$/g, '\\$')}(?![\\w$])`); return lines.flatMap((l, i) => (re.test(l) ? [{ line: i + 1, end: i + 1, why: [`uses ${n}, which goes`] }] : [])); });
    return { file: t, tests: tries.get(t).filter((f) => !own.has(f) || stay.has(f)), places: [...(by ? by.places : []), ...fns].sort((a, b) => a.line - b.line) };
  });
  const apart = new Set(keptTests.map((x) => x.file)); const edits = allEdits.filter((x) => !apart.has(x.file));
  const records = all.filter((x) => gone.has(x.file)).flatMap((x) => x.records.map((y) => ({ ...y, of: x.file })));
  const program = (f) => !TEST_NAME.test(f) && isCode(f) && (C.langOf(f) === 'sh' || PROGRAM.test(map.texts[f] || ''));
  const loadedBy = (f) => placed(f) || (program(f) ? 'it is a program: somebody may start it by hand' : null);
  const why = new Map(all.map((x) => [x.file, x]));
  return {
    sha: map.sha, draft: cmp.draft, id, name: cmp.caps.find((c) => c.id === id).name,
    goes: [...its].filter((f) => gone.has(f)).map((f) => ({ file: f, test: !own.has(f), named: uniq(why.get(f).named.map((y) => `${y.file}:${y.at}`)), agents: uniq(why.get(f).named.filter((y) => E.tells(map, y.file, y.at, f)).map((y) => `${y.file}:${y.at}`)), perhaps: why.get(f).perhaps, note: loadedBy(f) })),
    ground: free.map(({ f, units }) => ({ file: f, functions: units.filter((u) => ground.has(key(f, u))).map((u) => ({ name: u.name, line: u.start })), whole: units.length > 0 && units.every((u) => ground.has(key(f, u))) })).filter((x) => x.functions.length),
    edits,
    restsOn: cmp.caps.filter((c) => breaks.has(c.id)).map((c) => ({ id: c.id, name: c.name, by: [...new Map(breaks.get(c.id).map((x) => [`${x.file}:${x.line}:${x.to}`, x])).values()] })),
    keptTests,
    held: [...its].filter((f) => stay.has(f) && !apart.has(f)).map((f) => ({ file: f, test: !own.has(f), users: dedupe(why.get(f).holds.map(say)), named: uniq(why.get(f).named.filter((y) => !its.has(y.file)).map((y) => `${y.file}:${y.at}`)) })),
    heldParts: [...needed].map(([k, l]) => [...k.split('\0'), l]).filter(([f, n, l]) => !its.has(f) && l.length && !(n.includes(':') && needed.has(`${f}\0${n.split(':')[0]}`))).map(([file, name, l]) => ({ file, name, users: dedupe(l.map(say)) })),
    shared: [...shared, ...part].map((f) => ({ file: f, with: place.get(f).owners.filter((o) => o !== id), functions: uniq(mineIn(f).map((u) => u.name)) })),
    sharedTests: map.files.filter((f) => place.get(f).testOf.length > 1 && place.get(f).testOf.includes(id)),
    records, open: E.openPlans(map, records),
    documents: E.naming(map, { files: [...own, ...shared, ...part], whole: (f) => place.get(f).whole.includes(id), parts: [...shared, ...part].flatMap((f) => mineIn(f).map((u) => ({ file: f, name: u.name }))), isProgram: program, skip: (f) => gone.has(f) || isTest(f) || W.isRegister(f) }),
    notSeen: { unread: files.filter((f) => isCode(f) && !look(f)), unclaimed: map.files.filter((f) => place.get(f).kind === 'unclaimed'), blind: map.blind.length, unsearched: map.unread().left },
  };
}

// Whether the users of a function on shared ground can be told at all: not where its file may be loaded by a name made at
// run time, where any file that does not go holds the function's name and does not load it by that name, or where
// its own file reads its exports by a name made at run time
function keeps(map, look, place, free, gone) {
  const reach = W.reachers(map, look); const hits = W.find(map, free.flatMap(({ units }) => units.flatMap((u) => u.names)));
  const loose = new Map(free.map(({ f }) => [f, reach(f).may.some((x) => !gone(x.from) && !(TESTS.includes(place.get(x.from).kind) && x.to.folder !== undefined))]));
  const loads = (g, f) => (map.edges.get(g) || []).some((e) => e.to === f && e.kind !== 'mention');
  return (f, u) => !loose.get(f) && !readsItself(look(f)) && u.names.every((n) => !(hits.get(n) || []).some((x) => x.file !== f && !gone(x.file) && !loads(x.file, f) && !declares(look(x.file), n)));
}
// module.exports[n], or the whole of it handed to something: any of them may be meant
const readsItself = (an) => /(?<![\w$.])(?:module\s*\.\s*)?exports(?![\w$])(?!\s*(?:=(?!=)|\.\s*[\w$]+))/.test(an.code);
const declares = (an, n) => Boolean(an && an.units.some((u) => u.names.includes(n) && !u.imports));

// Code that nothing we can read uses or names today, by the same search with nothing taken out: files, and exported
// functions of files that somebody loads. check: the files with no user that something names or may load
function unnamed(map, cmp) {
  const look = U.reader(map); const uses = U.allUses(map, look); const { place } = cmp;
  const judged = map.files.filter((f) => isCode(f) && !TESTS.includes(place(f).kind) && !TEST_NAME.test(f) && !['outside', 'none'].includes(place(f).kind));
  const ask = asker(map, place, look, uses, judged);
  const said = new Map(judged.map((f) => [f, ask(f, () => false)]));
  const files = judged.filter((f) => !said.get(f).users.length && !said.get(f).check.length);
  const check = judged.filter((f) => !said.get(f).users.length && said.get(f).check.length).map((file) => ({ file, by: said.get(file).check }));
  const targets = new Set(uses.filter((x) => x.target && !(x.from === x.to && topOf(x.unit) === topOf(x.target))).map((x) => `${x.to}\0${topOf(x.target).name}`));
  // a file that takes the whole module may use any of it; so may who starts it, or loads it by a name made at run time
  const whole = new Set(uses.filter((x) => !x.target && x.kind !== 'mention' && x.from !== x.to).map((x) => x.to));
  const started = (f) => { const { users, check: c } = said.get(f); return users.some((x) => ['mention', 'path', 'name'].includes(x.kind)) || c.some((x) => !/without its ending/.test(x.how) || !['js', 'doc'].includes(C.langOf(x.file))); };
  const maybe = [];
  for (const f of judged) {
    const an = look(f);
    if (!an || files.includes(f) || whole.has(f) || started(f) || readsItself(an)) continue;
    for (const n of an.exports.keys()) {
      if (n === null || n === 'default') continue;
      const l = N.behind(an, n);
      if (l.length && !l.some((u) => targets.has(`${f}\0${topOf(u).name}`))) maybe.push({ file: f, line: l[0].start, name: n });
    }
  }
  const hits = W.find(map, maybe.map((x) => x.name)); const record = recordOf(place);
  return { files, functions: maybe.filter((x) => !hits.get(x.name).some((h) => h.file !== x.file && !record(h.file))), check, unsearched: map.unread().left };
}

const told = (x) => (x.line ? `${x.file}:${x.line} ${x.how}` : x.how);
// what the search by name covers, and what it does not
const limits = (s, few, all) => `searched by name: every file at the commit${s.unsearched.length ? `, but ${s.unsearched.length} that cannot be searched (${few(s.unsearched, 6, all)})` : ''}; plans, stories, reviews and the glossary are about the product and use nothing; not other repositories, machines, schedules or people`;
// said beside every such list
const STILL = 'A file may still be loaded in ways this cannot read. This deletes nothing and is no advice to delete.';
function text(r, { list, all, few, always }) {
  const at = (u) => `${u.file}:${u.line}${u.fn ? ` (${u.fn})` : ''}${u.kind === 'near' ? ', may be started here: check' : u.kind === 'name' ? ', by its name alone' : u.kind === 'path' ? ', by a path it puts together' : u.kind === 'head' ? ', in its head, which a program reads' : ''}${u.stays ? ', which stays' : ''}`;
  let t = `Taking out ${r.id} at ${r.sha}: ${r.name}\n${list}A file is held only by running code of something that stays. Not by its own files and tests, and not by a text or a test that only names it: those are lines to edit. A text that tells an agent to run or read it is such a line too, and is marked in B: with that line gone, nobody is told to.\n`;
  const part = (title, l, f) => { t += `${title} (${l.length})${l.length ? '' : ': none'}\n${l.map((x) => `   ${f(x)}\n`).join('')}`; };
  const maybe = (every) => { const near = every.filter((x) => x.near); const first = near.length ? `check first: ${few(near.map((x) => `${x.file}:${x.line}`), FEW, all)} may load any file of its folder by a name made at run time` : ''; const l = every.filter((x) => !x.near); return [first, l.length ? rest(l) : ''].filter(Boolean).join('\n      '); };
  const rest = (l) => { const n = l.filter((x) => x.loads).length; const words = l.length - n; const only = l.length <= FEW || all; const says = (x) => `${x.file}:${x.line} ${x.how}`;
    return only ? `not told whether it means this file: ${few(l.map(says), FEW, all)}` : [...(n ? [`${n} file${n === 1 ? '' : 's'} of code put a path together at run time that could be this one`] : []), ...(words ? [`its name or its folder's stands as a word in ${words} more, which may be another thing`] : [])].join('; ') + ' (--all names them)'; };
  part('A. Goes: no running code of anything that stays is seen to use it', r.goes, (x) => `${x.file}${x.test ? ' (its test)' : ''}${x.named.length ? ', with the edits in B' : x.perhaps.length ? '' : ', nothing we can read names it'}${x.note ? `\n      ${x.note}` : ''}${x.agents.length ? `\n      agents are told to use it: ${few(x.agents, FEW, all)}` : ''}${x.perhaps.length ? `\n      ${maybe(x.perhaps)}` : ''}`);
  t += `   ${STILL}\n`;
  if (r.ground.length) part('   And on shared ground, with no user we can read but what goes: check each before deleting', r.ground, (x) => `${x.file}${x.whole ? ' (all of it)' : ''}: ${few(x.functions.map((u) => `${u.name}:${u.line}`), 8, all)}`);
  const KIND = { own: 'one of its own, which stays: see C', shared: 'a file it shares, which stays', code: 'code that only names it', test: 'a test of something that stays', prompt: 'a text an agent works from', text: 'a text or a list', list: 'the list of capabilities' };
  const lines = (p) => `${p.line}${p.end > p.line ? `-${p.end}` : ''} ${p.why.join(', ')}`;
  part('B. Only with these edits; each file stays', r.edits, (x) => `${x.file} (${KIND[x.kind]})\n${x.places.map((p) => `      ${lines(p)}`).join('\n')}`);
  if (r.keptTests.length) part('   Tests code that stays: keeps, with these edits', r.keptTests, (x) => `${x.file}, ${x.tests.length ? `which tests ${few(x.tests, 3, all)}` : 'and what it tests is not told'}\n${x.places.length ? byWhy(x.places).map(([why, l]) => `      ${few(l, 8, all)} ${why}`).join('\n') : '      no line that is told to be about what goes: read it'}`);
  const bare = [...r.shared.filter((x) => ![...r.edits, ...r.heldParts].some((e) => e.file === x.file)).map((x) => x.file), ...r.sharedTests.filter((f) => !r.edits.some((e) => e.file === f))];
  if (bare.length) t += `   Shared too, and which lines are its own is not told: ${few(bare, 6, all)}\n`;
  part('C. Breaks if it goes, one step', r.restsOn, (x) => `${x.id}: ${few(uniq(x.by.map((b) => `${at(b)} -> ${b.to}${b.uses ? ` (${b.uses})` : ''}`)), 3, all)}`);
  if (r.held.length + r.heldParts.length) part('   So these stay until that code is changed', [...r.held, ...r.heldParts], (x) => ((x.name ? `${x.name} in ${x.file} <- ${few(uniq(x.users.map(at)), 3, all)}` : `${x.file}${x.test ? ' (its test)' : ''} <- ${few(uniq(x.users.map(at)), 3, all)}`) + (x.named && x.named.length ? `\n      to edit too, should it go: ${few(x.named, FEW, all)}` : '')));
  const by = new Map(); for (const x of r.records) { const k = (/(?:^|\/)(stories|reviews|initiatives|decisions|sprints|personas|interviews|simulations|plans|specs|glossary)(?:\/|\.)/.exec(x.file) || [])[1] || 'other papers'; by.set(k, new Set([...(by.get(k) || []), x.file])); }
  t += `D. Told once, not as users: documents about the product that name it (${new Set(r.records.map((x) => x.file)).size})${r.records.length ? `: ${[...by].map(([k, l]) => `${k} ${l.size}`).join(', ')}${all ? '' : ' (--all names them)'}` : ': none'}\n`;
  if (all) for (const f of uniq(r.records.map((x) => x.file))) t += `   ${f}:${uniq(r.records.filter((x) => x.file === f).map((x) => x.line)).join(', ')}\n`;
  for (const o of r.open) t += `   STILL OPEN: the plan ${o.plan}${o.stories ? ` (${o.open} of its ${o.stories} stories not finished)` : ''} means to change ${o.of} (${o.file}:${o.line}). Taking this out closes that plan or changes it\n`;
  // those people and agents work from first, then the plans, stories and reviews
  const docs = [...r.documents.reduce((m, x) => m.set(x.file, [...(m.get(x.file) || []), x]), new Map())].sort(([a], [b]) => W.isRecord(a) - W.isRecord(b));
  t += `   Documents that name its commands, read each (${docs.length})${docs.length ? ':' : ': none'}\n${docs.map(([f, l]) => `      ${f}:${few(uniq(l.map((x) => x.line)), 8, all)} ${uniq(l.map((x) => x.command)).join(', ')}\n`).join('')}`;
  t += `E. Not seen\n   files of its own not read by function, so their users are taken whole: ${r.notSeen.unread.length}${r.notSeen.unread.length ? ` (${few(r.notSeen.unread, 6, all)})` : ''}\n   files nobody claims, which may be its: ${r.notSeen.unclaimed.length}${r.notSeen.unclaimed.length ? ` (${few(r.notSeen.unclaimed, 6, all)})` : ''}\n   lines that tell of it with no name of a file or an option of its own: a setting, a group of a list, a sentence\n   plans kept in another repository\n   ${limits(r.notSeen, few, all)}\n   ${always}\n`;
  t += 'Nothing is deleted. This shows who uses the code, not whether people still use the feature: show that first from the product\'s own logs. Taking it out is the owner\'s decision, recorded (/delivery:decision).\n';
  return t;
}
// places with one reason, together: [[why, ['2', '11-12']]]
const byWhy = (l) => [...l.reduce((m, p) => { const k = p.why.join(', '); return m.set(k, [...(m.get(k) || []), `${p.line}${p.end > p.line ? `-${p.end}` : ''}`]); }, new Map())];
const FEW = 3; // so many places are named; more of them are counted

module.exports = { retire, unnamed, text, told, limits, STILL };
