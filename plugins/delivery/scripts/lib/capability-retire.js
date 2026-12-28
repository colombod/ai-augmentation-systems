// scripts/lib/capability-retire.js — what would be left without a user if a capability were taken out (map.js retire
// --by-capability), and what has none today (map.js capabilities). Candidates only: it deletes nothing, it shows who
// uses what and not whether anybody still uses the product that way, and taking something out is the owner's decision.
const path = require('path');
const C = require('./codemap.js');
const U = require('./code-uses.js');
const N = require('./code-names.js');

const uniq = (l) => [...new Set(l)];
const isCode = (p) => ['js', 'py', 'go', 'rs', 'c', 'rb', 'php', 'sh', 'jvm'].includes(C.langOf(p));
const literal = (s) => s.replace(/[.$*+?^{}()|[\]\\]/g, '\\$&');
// what a compose file or a script calls a TypeScript file: the program it is built to (src/web/main.ts -> web/main.js)
const builtAs = (f) => (/^[^/]+\/.*\.[cm]?tsx?$/.test(f) ? f.replace(/^[^/]+\//, '').replace(/\.([cm]?)tsx?$/, '.$1js') : null);
const topOf = (u) => (u && u.parent ? topOf(u.parent) : u);

function retire(map, cmp, id) {
  if (!cmp.caps.some((c) => c.id === id)) return { sha: map.sha, error: `no capability is called ${id || '(none given)'}; map.js capabilities lists them` };
  const only = (l) => l.length === 1 && l[0] === id;
  const place = new Map(map.files.map((f) => [f, cmp.place(f)]));
  const look = U.reader(map); const uses = U.allUses(map, look);
  const files = map.files.filter((f) => only(place.get(f).owners) && !place.get(f).testOf.length);
  const tests = map.files.filter((f) => only(place.get(f).testOf) && !place.get(f).owners.length);
  const goingFiles = new Set([...files, ...tests]);
  // what goes with it: its files, the functions only it claims in other files, and then what only those use
  const ground = new Set(); // "file\0function" of shared ground
  const key = (f, u) => `${f}\0${topOf(u).name}`;
  const going = (f, u) => goingFiles.has(f) || (u ? (u.names.length > 0 && only(place.get(f).of(u))) || ground.has(key(f, u)) : false);
  const code = uses.filter((x) => x.kind !== 'mention' && !['test', 'shared-test', 'proving-test'].includes(place.get(x.from).kind));
  const into = new Map();
  for (const x of code) { if (!into.has(x.to)) into.set(x.to, []); into.get(x.to).push(x); }
  const free = map.files.filter((f) => place.get(f).ground && look(f)).map((f) => ({ f, units: look(f).units.filter((u) => u.kind === 'decl' && u.names.length && !u.imports && !place.get(f).of(u).length) }));
  for (let grew = true; grew;) {
    grew = false;
    for (const { f, units } of free) for (const u of units) {
      if (ground.has(key(f, u))) continue;
      // a use of the whole file may be a use of this function too; a function that calls itself is no user
      const by = (into.get(f) || []).filter((x) => (x.target ? topOf(x.target) === u : x.from !== f) && !(x.from === f && topOf(x.unit) === u));
      if (by.some((x) => x.target) && by.every((x) => going(x.from, x.unit))) { ground.add(key(f, u)); grew = true; }
    }
  }
  const say = (x) => ({ file: x.from, line: x.line, fn: x.unit && x.unit.names.length ? x.unit.name : null, uses: x.target && x.target.names.length ? x.target.name : null, kind: x.kind, owners: x.unit ? place.get(x.from).of(x.unit) : place.get(x.from).owners });
  const dedupe = (l) => [...new Map(l.map((x) => [`${x.file}:${x.line}:${x.fn}:${x.uses}`, x])).values()];
  const about = (f) => {
    const l = uses.filter((x) => x.to === f && x.from !== f && !going(x.from, x.unit));
    // a file that holds this one's name in quotes and does not load it: it may run or load it by that name
    const b = path.posix.basename(f); const quoted = new RegExp(`['"\`/]${literal(b)}['"\`]`);
    for (const [g, t] of Object.entries(map.texts)) if (g !== f && isCode(g) && !goingFiles.has(g) && t.includes(b) && !uses.some((x) => x.to === f && x.from === g)) {
      const i = t.split('\n').findIndex((y) => quoted.test(y)); const an = i >= 0 && look(g); const unit = an ? N.unitAt(an, i + 1) : null;
      if (i >= 0 && !going(g, unit)) l.push({ from: g, unit: null, to: f, target: null, line: i + 1, kind: 'name' });
    }
    const built = builtAs(f); const runs = built && new RegExp(`/${literal(built)}(?![\\w.-])`);
    if (built) for (const [g, t] of Object.entries(map.texts)) if (!goingFiles.has(g) && t.includes(built) && !l.some((x) => x.from === g) && !uses.some((x) => x.to === f && x.from === g)) {
      const i = t.split('\n').findIndex((y) => runs.test(y));
      if (i >= 0) l.push({ from: g, unit: null, to: f, target: null, line: i + 1, kind: 'mention' });
    }
    const quiet = (x) => place.get(x.from).kind === 'none';
    return { file: f, users: dedupe(l.filter((x) => !quiet(x)).map(say)), documents: dedupe(l.filter(quiet).map(say)) };
  };
  const all = [...files.map(about), ...tests.map(about)];
  // one of its files that must stay keeps what it uses
  for (let grew = true; grew;) {
    grew = false;
    const stay = new Set(all.filter((x) => x.users.length).map((x) => x.file));
    for (const x of all) if (!x.users.length) {
      const l = uses.filter((y) => y.to === x.file && y.from !== x.file && stay.has(y.from) && files.includes(y.from) && y.kind !== 'mention');
      if (l.length) { x.users = dedupe(l.map((y) => ({ ...say(y), stays: true }))); grew = true; }
    }
  }
  const shared = map.files.filter((f) => place.get(f).owners.length > 1 && place.get(f).owners.includes(id)).map((f) => {
    const an = look(f); const own = an ? uniq(an.units.filter((u) => u.names.length && !u.imports && only(place.get(f).of(u))).map((u) => u.name)) : [];
    return { file: f, with: place.get(f).owners.filter((o) => o !== id), functions: own };
  });
  const part = map.files.filter((f) => place.get(f).ground && only(place.get(f).owners)).map((f) => ({ file: f, with: [], functions: uniq(look(f) ? look(f).units.filter((u) => u.names.length && only(place.get(f).of(u))).map((u) => u.name) : []) }));
  // who breaks: a function of somebody else's that uses one only this capability has
  const breaks = new Map();
  for (const x of code) {
    const its = x.target && x.target.names.length ? only(place.get(x.to).of(x.target)) : only(place.get(x.to).owners);
    if (!its || (x.from === x.to && !x.unit)) continue;
    for (const o of say(x).owners) if (o !== id) { if (!breaks.has(o)) breaks.set(o, []); breaks.get(o).push({ ...say(x), to: x.to }); }
  }
  return {
    sha: map.sha, draft: cmp.draft, id, name: cmp.caps.find((c) => c.id === id).name,
    orphans: all.filter((x) => !x.users.length).map(({ file, documents }) => ({ file, test: tests.includes(file), documents })),
    stillUsed: all.filter((x) => x.users.length).map((x) => ({ ...x, test: tests.includes(x.file) })),
    shared: [...shared, ...part.filter((x) => !shared.some((y) => y.file === x.file))],
    sharedTests: map.files.filter((f) => place.get(f).testOf.length > 1 && place.get(f).testOf.includes(id)),
    ground: free.map(({ f, units }) => ({ file: f, functions: units.filter((u) => ground.has(key(f, u))).map((u) => ({ name: u.name, line: u.start })), whole: units.length > 0 && units.every((u) => ground.has(key(f, u))) })).filter((x) => x.functions.length),
    restsOn: cmp.caps.filter((c) => breaks.has(c.id)).map((c) => ({ id: c.id, name: c.name, by: [...new Map(breaks.get(c.id).map((x) => [`${x.file}:${x.line}:${x.to}`, x])).values()] })),
    notSeen: { unread: files.filter((f) => isCode(f) && !look(f)), unclaimed: map.files.filter((f) => place.get(f).kind === 'unclaimed'), blind: map.blind.length },
  };
}

// Code that nothing uses today: files no other file loads, runs or names, and exported functions used neither in their
// own file nor in any that loads it, and named in no text. A name that is also a common word may hide one.
function orphans(map, cmp) {
  const look = U.reader(map); const uses = U.allUses(map, look);
  const place = new Map(map.files.map((f) => [f, cmp.place(f)]));
  const lists = map.files.filter((f) => /(^|\/)\.delivery\/features\.json$/.test(f));
  const texts = Object.entries(map.texts).filter(([f]) => !lists.includes(f));
  const isTest = (f) => ['test', 'shared-test', 'proving-test'].includes(place.get(f).kind);
  const judged = map.files.filter((f) => isCode(f) && !isTest(f) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) && !['outside', 'none'].includes(place.get(f).kind));
  const says = (word) => new RegExp(`(?<![\\w$-])${literal(word)}(?![\\w$-])`);
  const used = new Set(uses.filter((x) => x.from !== x.to && !lists.includes(x.from)).map((x) => x.to));
  const holds = new Map(judged.map((f) => { const b = path.posix.basename(f); const re = says(b); const built = builtAs(f); return [f, texts.filter(([g, t]) => g !== f && ((t.includes(b) && re.test(t)) || (built && t.includes(`/${built}`)))).map(([g]) => g)]; }));
  const files = judged.filter((f) => !used.has(f) && !holds.get(f).length);
  const targets = new Set(uses.filter((x) => x.target && !(x.from === x.to && topOf(x.unit) === topOf(x.target))).map((x) => `${x.to}\0${topOf(x.target).name}`));
  // a file that takes the whole module may use any of it
  const whole = new Set(uses.filter((x) => !x.target && x.kind !== 'mention' && x.from !== x.to).map((x) => x.to));
  const prose = texts.filter(([f]) => ['doc', 'conf'].includes(C.langOf(f)));
  const functions = [];
  for (const f of judged) {
    const an = look(f);
    if (!an || files.includes(f) || whole.has(f)) continue;
    for (const n of an.exports.keys()) {
      if (n === null || n === 'default') continue;
      const l = N.behind(an, n);
      if (!l.length || l.some((u) => targets.has(`${f}\0${topOf(u).name}`))) continue;
      const word = says(n);
      const near = uniq([...holds.get(f), ...uses.filter((x) => x.to === f && x.from !== f).map((x) => x.from)]);
      if (near.some((g) => word.test(map.texts[g] || '')) || prose.some(([, t]) => t.includes(n) && new RegExp(`[\`.]${n.replace(/\$/g, '\\$')}(?![\\w$-])|(?<![\\w$-])${n.replace(/\$/g, '\\$')}\\(`).test(t))) continue;
      functions.push({ file: f, line: l[0].start, name: n });
    }
  }
  return { files, functions };
}

function text(r, { list, all, few, always }) {
  const at = (u) => `${u.file}:${u.line}${u.fn ? ` (${u.fn})` : ''}${u.kind === 'mention' ? ', a text' : u.kind === 'name' ? ', by its name alone' : ''}${u.stays ? ', which stays' : ''}`;
  let t = `Taking out ${r.id} at ${r.sha}: ${r.name}\n${list}`;
  const part = (title, l, f) => { t += `${title} (${l.length})${l.length ? '' : ': none'}\n${l.map((x) => `   ${f(x)}\n`).join('')}`; };
  part('1. Only its own, and nothing else uses them: orphans, candidates to delete with it', r.orphans, (x) => `${x.file}${x.test ? ' (a test)' : ''}${x.documents.length ? `; named in ${few(x.documents.map((d) => `${d.file}:${d.line}`), 3, all)}` : ''}`);
  part('2. Only its own, but still used', r.stillUsed, (x) => `${x.file}${x.test ? ' (a test)' : ''} <- ${few(uniq(x.users.map(at)), 3, all)}`);
  part('3. On shared ground, used only by what goes: candidates too', r.ground, (x) => `${x.file}${x.whole ? ' (all of it)' : ''}: ${few(x.functions.map((u) => `${u.name}:${u.line}`), 8, all)}`);
  part('4. Files it shares, which stay', [...r.shared, ...r.sharedTests.map((file) => ({ file, with: [], functions: [] }))], (x) => `${x.file}${x.with.length ? ` with ${few(x.with, 3, all)}` : ''}${x.functions.length ? `; only its own in there: ${few(x.functions, 6, all)}` : ''}`);
  part('5. Rests on it, one step, and breaks if it goes', r.restsOn, (x) => `${x.id}: ${few(uniq(x.by.map((b) => `${at(b)} -> ${b.to}${b.uses ? ` (${b.uses})` : ''}`)), 3, all)}`);
  t += `6. Not seen\n   files of its own not read by function, so their users are taken whole: ${r.notSeen.unread.length}${r.notSeen.unread.length ? ` (${few(r.notSeen.unread, 6, all)})` : ''}\n   files nobody claims, which may be its: ${r.notSeen.unclaimed.length}${r.notSeen.unclaimed.length ? ` (${few(r.notSeen.unclaimed, 6, all)})` : ''}\n   files no rule reads: ${r.notSeen.blind}\n   ${always}\n`;
  t += 'Nothing is deleted. This shows who uses the code, not whether people still use the feature: show that first from the product\'s own logs. Taking it out is the owner\'s decision, recorded (/delivery:decision).\n';
  return t;
}

module.exports = { retire, orphans, text };
