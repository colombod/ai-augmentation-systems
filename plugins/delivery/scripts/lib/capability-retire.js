// scripts/lib/capability-retire.js — what would be left without a user if a capability were taken out (map.js retire
// --by-capability), and what has none today (map.js capabilities). It deletes nothing and offers no deletion: it shows
// who uses what and not whether anybody still uses the product that way, and taking something out is the owner's decision.
//
// Somebody may delete on this answer, so one search serves both commands and one rule keeps a file off the first list
// (lib/named-by.js): any file of the commit names it, its name without the ending or a folder it stands in, or it lies
// where some program loads files by their place. Such a file is to be checked first, with file and line.
const path = require('path');
const C = require('./codemap.js');
const U = require('./code-uses.js');
const N = require('./code-names.js');
const W = require('./named-by.js');

const uniq = (l) => [...new Set(l)];
const isCode = (p) => ['js', 'py', 'go', 'rs', 'c', 'rb', 'php', 'sh', 'jvm'].includes(C.langOf(p));
const topOf = (u) => (u && u.parent ? topOf(u.parent) : u);
const TEST_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$|(^|\/)(?:test_[^/]*|[^/]*_test)\.\w+$/;
// a file that starts by itself, or reads what it was started with
const PROGRAM = /^#!|\brequire\.main\s*===|\bimport\.meta\.main\b|\b__name__\s*==|\bprocess\.argv\b|\bsys\.argv\b/;
const TESTS = ['test', 'shared-test', 'proving-test'];

// The one search: ask(file, goes) -> { users: [use], check: [{ file, line, how }] }, where goes(file, unit) says what is
// taken out with it and so is no user. users: who loads, runs or names it for certain; check: where it is only named,
// what may load it by a name made at run time, or a place some program loads by itself
function asker(map, place, look, uses, files) {
  const by = (l, key) => { const m = new Map(); for (const x of l) { if (!m.has(x[key])) m.set(x[key], []); m.get(x[key]).push(x); } return m; };
  const into = by(uses.filter((x) => x.from !== x.to), 'to');
  const edges = by([...map.edges].flatMap(([from, es]) => es.filter((e) => e.kind !== 'mention').map((e) => ({ from, to: e.to, line: e.line, kind: e.kind }))), 'to');
  const named = W.namers(map, files); const reach = W.reachers(map, look); const placed = W.placed(map);
  const unitOf = (g, line) => (look(g) ? N.unitAt(look(g), line) : null);
  return (f, goes) => {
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

function retire(map, cmp, id) {
  if (!cmp.caps.some((c) => c.id === id)) return { sha: map.sha, error: `no capability is called ${id || '(none given)'}; map.js capabilities lists them` };
  const only = (l) => l.length === 1 && l[0] === id;
  const place = { get: cmp.place };
  const look = U.reader(map); const uses = U.allUses(map, look);
  const files = map.files.filter((f) => only(place.get(f).owners) && !place.get(f).testOf.length);
  const tests = map.files.filter((f) => only(place.get(f).testOf) && !place.get(f).owners.length);
  const own = new Set(files); const its = new Set([...files, ...tests]);
  const ask = asker(map, cmp.place, look, uses, [...its]);
  // what goes with it: its files but those that must stay, the functions only it claims in other files, and then what
  // only those use
  const stay = new Set(); // its own files that somebody uses, names, or may load: these keep what they use themselves
  let ground = new Set(); // "file\0function" of shared ground
  const key = (f, u) => `${f}\0${topOf(u).name}`;
  // a line at the top of a file that stays, which brings something in, goes on being run whoever used what it brings
  const going = (f, u) => (its.has(f) ? !stay.has(f) : u && !u.imports ? (u.names.length > 0 && only(place.get(f).of(u))) || ground.has(key(f, u)) : false);
  const code = uses.filter((x) => x.kind !== 'mention' && !TESTS.includes(place.get(x.from).kind));
  const into = new Map();
  for (const x of code) { if (!into.has(x.to)) into.set(x.to, []); into.get(x.to).push(x); }
  const free = map.files.filter((f) => place.get(f).ground && look(f)).map((f) => ({ f, units: look(f).units.filter((u) => u.kind === 'decl' && u.names.length && !u.imports && !place.get(f).of(u).length) }));
  const sure = keeps(map, look, place, free, (f) => its.has(f));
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
  // what of the product a test loads, or names with its ending
  const byBase = new Map(); for (const f of map.files) if (['own', 'shared'].includes(place.get(f).kind)) { const b = path.posix.basename(f); if (!byBase.has(b)) byBase.set(b, []); byBase.get(b).push(f); }
  const tried = new Map();
  const triedBy = (t) => { if (!tried.has(t)) tried.set(t, uniq([...(map.edges.get(t) || []).map((e) => e.to).filter((f) => ['own', 'shared'].includes(place.get(f).kind)), ...[...(map.texts[t] || '').matchAll(/[\w.-]+\.\w+/g)].flatMap((m) => byBase.get(m[0]) || [])])); return tried.get(t); };
  let all;
  for (let size = -1; size !== stay.size;) {
    size = stay.size; spread();
    all = [...its].map((f) => ({ file: f, ...ask(f, going) }));
    // the test of a file that stays goes on being needed
    for (const x of all) if (!own.has(x.file)) { const f = triedBy(x.file).find((y) => stay.has(y) || !its.has(y)); if (f) x.check.push({ file: f, line: null, how: `it tests ${f}, which stays` }); }
    for (const x of all) if (own.has(x.file) && (x.users.length || x.check.length)) stay.add(x.file);
  }
  const about = all.map((x) => ({ file: x.file, test: !own.has(x.file), users: dedupe(x.users.map(say)), check: x.check }));
  const shared = map.files.filter((f) => place.get(f).owners.length > 1 && place.get(f).owners.includes(id)).map((f) => {
    const an = look(f); const mine = an ? uniq(an.units.filter((u) => u.names.length && !u.imports && only(place.get(f).of(u))).map((u) => u.name)) : [];
    return { file: f, with: place.get(f).owners.filter((o) => o !== id), functions: mine };
  });
  const part = map.files.filter((f) => place.get(f).ground && only(place.get(f).owners)).map((f) => ({ file: f, with: [], functions: uniq(look(f) ? look(f).units.filter((u) => u.names.length && only(place.get(f).of(u))).map((u) => u.name) : []) }));
  // who breaks: a function of somebody else's that uses one only this capability has
  const breaks = new Map();
  for (const x of code) {
    const mine = x.target && x.target.names.length ? only(place.get(x.to).of(x.target)) : only(place.get(x.to).owners);
    if (!mine || (x.from === x.to && !x.unit)) continue;
    for (const o of say(x).owners) if (o !== id) { if (!breaks.has(o)) breaks.set(o, []); breaks.get(o).push({ ...say(x), to: x.to }); }
  }
  return {
    sha: map.sha, draft: cmp.draft, id, name: cmp.caps.find((c) => c.id === id).name,
    unnamed: about.filter((x) => !x.users.length && !x.check.length).map(({ file, test }) => ({ file, test })),
    check: about.filter((x) => !x.users.length && x.check.length).map(({ file, test, check }) => ({ file, test, by: check })),
    stillUsed: about.filter((x) => x.users.length).map(({ file, test, users }) => ({ file, users, test })),
    shared: [...shared, ...part.filter((x) => !shared.some((y) => y.file === x.file))],
    sharedTests: map.files.filter((f) => place.get(f).testOf.length > 1 && place.get(f).testOf.includes(id)),
    ground: free.map(({ f, units }) => ({ file: f, functions: units.filter((u) => ground.has(key(f, u))).map((u) => ({ name: u.name, line: u.start })), whole: units.length > 0 && units.every((u) => ground.has(key(f, u))) })).filter((x) => x.functions.length),
    restsOn: cmp.caps.filter((c) => breaks.has(c.id)).map((c) => ({ id: c.id, name: c.name, by: [...new Map(breaks.get(c.id).map((x) => [`${x.file}:${x.line}:${x.to}`, x])).values()] })),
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
  const hits = W.find(map, maybe.map((x) => x.name));
  return { files, functions: maybe.filter((x) => !hits.get(x.name).some((h) => h.file !== x.file)), check, unsearched: map.unread().left };
}

const told = (x) => (x.line ? `${x.file}:${x.line} ${x.how}` : x.how);
// what the search by name covers, and what it does not
const limits = (s, few, all) => `searched by name: every file at the commit${s.unsearched.length ? `, but ${s.unsearched.length} that cannot be searched (${few(s.unsearched, 6, all)})` : ''}; not other repositories, machines, schedules or people`;
// said beside every such list
const STILL = 'A file may still be loaded in ways this cannot read. This deletes nothing and is no advice to delete.';
function text(r, { list, all, few, always }) {
  const at = (u) => `${u.file}:${u.line}${u.fn ? ` (${u.fn})` : ''}${u.kind === 'mention' ? ', a text' : u.kind === 'name' ? ', by its name alone' : u.kind === 'path' ? ', by a path it puts together' : ''}${u.stays ? ', which stays' : ''}`;
  let t = `Taking out ${r.id} at ${r.sha}: ${r.name}\n${list}`;
  const part = (title, l, f) => { t += `${title} (${l.length})${l.length ? '' : ': none'}\n${l.map((x) => `   ${f(x)}\n`).join('')}`; };
  part('1. Only its own, and nothing we can read names it or its folder', r.unnamed, (x) => `${x.file}${x.test ? ' (a test)' : ''}`);
  t += `   ${STILL}\n`;
  part('2. Only its own, no user found, but it or its folder is named, or it may be loaded: check each before deleting', r.check, (x) => `${x.file}${x.test ? ' (a test)' : ''} <- ${few(x.by.map(told), 3, all)}`);
  part('3. Only its own, but still used', r.stillUsed, (x) => `${x.file}${x.test ? ' (a test)' : ''} <- ${few(uniq(x.users.map(at)), 3, all)}`);
  part('4. On shared ground, with no user we can read but what goes: check each before deleting', r.ground, (x) => `${x.file}${x.whole ? ' (all of it)' : ''}: ${few(x.functions.map((u) => `${u.name}:${u.line}`), 8, all)}`);
  part('5. Files it shares, which stay', [...r.shared, ...r.sharedTests.map((file) => ({ file, with: [], functions: [] }))], (x) => `${x.file}${x.with.length ? ` with ${few(x.with, 3, all)}` : ''}${x.functions.length ? `; only its own in there: ${few(x.functions, 6, all)}` : ''}`);
  part('6. Rests on it, one step, and breaks if it goes', r.restsOn, (x) => `${x.id}: ${few(uniq(x.by.map((b) => `${at(b)} -> ${b.to}${b.uses ? ` (${b.uses})` : ''}`)), 3, all)}`);
  t += `7. Not seen\n   files of its own not read by function, so their users are taken whole: ${r.notSeen.unread.length}${r.notSeen.unread.length ? ` (${few(r.notSeen.unread, 6, all)})` : ''}\n   files nobody claims, which may be its: ${r.notSeen.unclaimed.length}${r.notSeen.unclaimed.length ? ` (${few(r.notSeen.unclaimed, 6, all)})` : ''}\n   ${limits(r.notSeen, few, all)}\n   ${always}\n`;
  t += 'Nothing is deleted. This shows who uses the code, not whether people still use the feature: show that first from the product\'s own logs. Taking it out is the owner\'s decision, recorded (/delivery:decision).\n';
  return t;
}

module.exports = { retire, unnamed, text, told, limits, STILL };
