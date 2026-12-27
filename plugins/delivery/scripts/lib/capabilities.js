// scripts/lib/capabilities.js — the map by capability: what a product does, in its owner's words, each thing with its own
// files and tests, and what a change touches of it (map.js capabilities, impact --by-capability, relations).
//
// Why beside lib/features.js: there a feature is a file and reach is every file it can get to, any number of steps. In a
// product whose code forms one knot every change then "reaches" the same features. Here a capability is changed when a
// file it owns is changed, and "rests on it" is one step, by function where that can be told, and never followed further.
//
// The product declares it in its own register, .delivery/features.json, beside the old `features` key, which goes on
// driving every gate (nothing here is read by a gate):
//   "capabilities": [{ "id", "area", "name", "anchors": [patterns of its own files], "tests": [patterns] }]
//   "shared":  { "anchors", "tests" }   ground no single capability owns
//   "proving": { "anchors", "tests" }   how the product itself is tested
//   "none":    [patterns]               version files, documents: they change no capability
//   "draft":   "why"                    while the Product Manager has not confirmed the list
//   "root":    "plugins/x/"             the folder the list accounts for; without it, the one that holds .delivery/
// Everything else (what a pattern matches, what nobody claims, what rests on what) is worked out at a named commit and
// never stored. What cannot be read is said.
const path = require('path');
const C = require('./codemap.js');
const F = require('./features.js');
const N = require('./code-names.js');

// a test by its place or its name, in the languages the map reads
const isTest = (f) => /(^|\/)(tests?|__tests__)\//.test(f) || /(^|\/)(test_[^/]*\.py|[^/]*_test\.(?:py|go)|conftest\.py)$|\.(test|spec)\.[cm]?[jt]sx?$/.test(f);
const list = (x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? [] : x === undefined || x === null ? [] : [x]);
const isText = (x) => typeof x === 'string' && x !== '';
const matcher = (globs) => { const res = globs.map((g) => F.globRe(g)); return (p) => res.some((re) => re.test(p)); };

// ---- the register ----

// { reg, path, root } of the commit's own register, or { missing: why }; more registers in one repository are named
function readRegister(map) {
  const all = map.files.filter((x) => x === F.REGISTER || x.endsWith(`/${F.REGISTER}`));
  if (!all.length) return { missing: `there is no ${F.REGISTER} at ${map.sha}` };
  const out = parseRegister(map.texts[all[0]], `${all[0]} at ${map.sha}`);
  return { ...out, path: all[0], others: all.slice(1), root: out.reg && isText(out.reg.root) ? out.reg.root : all[0].slice(0, -F.REGISTER.length) };
}
function parseRegister(text, where) {
  let reg;
  try { reg = JSON.parse(text); } catch (err) { return { missing: `${where} cannot be read (${err.message.split('\n')[0]})`, broken: true }; }
  if (!reg || !Array.isArray(reg.capabilities) || !reg.capabilities.length) return { missing: `${where} names no capabilities` };
  return { reg, where, root: isText(reg.root) ? reg.root : '' };
}

// who a path belongs to
function compile({ reg, root }) {
  const problems = [];
  const seen = new Set();
  const strings = (x, who) => { const l = list(x); if ((x && typeof x === 'object' && !Array.isArray(x)) || l.some((g) => !isText(g))) problems.push(`${who} is not a list of patterns`); return l.filter(isText); };
  const caps = [];
  reg.capabilities.forEach((c, i) => {
    if (!c || !isText(c.id)) { problems.push(`capability ${i + 1} has no id`); return; }
    if (seen.has(c.id)) { problems.push(`two capabilities are called ${c.id}`); return; }
    seen.add(c.id);
    if (!isText(c.name)) problems.push(`${c.id} has no name`);
    const anchors = strings(c.anchors, `${c.id}: anchors`); const tests = strings(c.tests, `${c.id}: tests`);
    if (!anchors.length && !tests.length) problems.push(`${c.id} names no file and no test`);
    caps.push({ id: c.id, area: isText(c.area) ? c.area : '', name: isText(c.name) ? c.name : c.id, anchors, tests, own: matcher(anchors), test: matcher(tests) });
  });
  const group = (k) => { const g = reg[k] && !Array.isArray(reg[k]) ? reg[k] : { anchors: reg[k] }; const anchors = strings(g.anchors, `${k}: anchors`); const tests = strings(g.tests, `${k}: tests`); return { anchors, tests, own: matcher(anchors), test: matcher(tests) }; };
  const shared = group('shared'); const proving = group('proving'); const none = group('none');
  const place = (p) => {
    const named = caps.filter((c) => c.test(p)).map((c) => c.id);
    const owns = caps.filter((c) => !named.includes(c.id) && c.own(p)).map((c) => c.id);
    // a test file inside a capability's own folder is its test, not its behaviour
    const t = isTest(p);
    const owners = t ? [] : owns; const testOf = t ? [...named, ...owns] : named;
    const kind = owners.length ? 'own' : testOf.length ? 'test'
      : shared.test(p) ? 'shared-test' : shared.own(p) ? 'shared'
        : proving.test(p) ? 'proving-test' : proving.own(p) ? 'proving'
          : none.own(p) || none.test(p) ? 'none' : p.startsWith(root) ? 'unclaimed' : 'outside';
    return { kind, owners, testOf };
  };
  return { caps, shared, proving, none, place, problems, root, draft: reg.draft ? String(reg.draft) : null };
}

// the patterns of a compiled register, each with who names it
function patternsOf(cmp) {
  const out = [];
  const add = (who, l) => { for (const g of l) out.push({ who, pattern: g }); };
  for (const c of cmp.caps) add(c.id, [...c.anchors, ...c.tests]);
  for (const k of ['shared', 'proving', 'none']) add(k, [...cmp[k].anchors, ...cmp[k].tests]);
  return out;
}

const isCode = (p) => ['js', 'py', 'go', 'rs', 'c', 'rb', 'php', 'sh', 'jvm'].includes(C.langOf(p));
const isProse = (p) => C.langOf(p) === 'doc';

// ---- what the list comes to at one commit ----
function survey(map, cmp) {
  const own = new Map(cmp.caps.map((c) => [c.id, { files: [], tests: [] }]));
  const unclaimed = []; const several = []; const counts = {};
  for (const f of map.files) {
    const pl = cmp.place(f);
    counts[pl.kind] = (counts[pl.kind] || 0) + 1;
    if (pl.kind === 'unclaimed') unclaimed.push(f);
    if (pl.owners.length > 1) several.push({ file: f, capabilities: pl.owners });
    for (const o of pl.owners) own.get(o).files.push(f);
    for (const o of pl.testOf) own.get(o).tests.push(f);
  }
  const dead = patternsOf(cmp).filter(({ pattern }) => { const re = F.globRe(pattern); return !map.files.some((f) => re.test(f)); });
  // what a test uses: the files it loads or runs by path, and the names of scripts it holds in a string
  const names = (t) => new Set([...(map.texts[t] || '').matchAll(/['"`/]([\w.-]+\.\w+)['"`]/g)].map((m) => m[1]));
  const uses = new Map();
  const usedBy = (t, files) => {
    if (!uses.has(t)) uses.set(t, { to: new Set((map.edges.get(t) || []).map((e) => e.to)), said: names(t) });
    const { to, said } = uses.get(t);
    return files.some((f) => to.has(f) || said.has(path.posix.basename(f)));
  };
  const tests = map.files.filter((f) => cmp.place(f).kind.endsWith('test'));
  const capabilities = cmp.caps.map((c) => {
    const o = own.get(c.id);
    // a capability with no file of its own is told apart by its tests alone: nothing for them to use
    const idle = o.files.length ? o.tests.filter((t) => isTest(t) && !usedBy(t, o.files)) : [];
    const more = o.files.length ? tests.filter((t) => !o.tests.includes(t) && usedBy(t, o.files.filter(isCode))) : [];
    return { id: c.id, area: c.area, name: c.name, files: o.files, tests: o.tests, idleTests: idle, otherTests: more };
  });
  return { sha: map.sha, draft: cmp.draft, capabilities, counts, unclaimed, dead, several, problems: cmp.problems };
}

// ---- a change ----

const DIFF = ['-c', 'core.quotepath=off', 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
// [{ st, path }] between two commits
function changesOf(repo, base, head) {
  const f = String(C.git(repo, [...DIFF, '--name-status', '-z', base, head])).split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < f.length; i += 2) out.push({ st: f[i][0], path: f[i + 1] });
  return out;
}
// the changed lines of one file on each side
function changedLines(repo, base, head, file) {
  const r = { before: [], after: [] };
  for (const m of String(C.git(repo, [...DIFF, '-U0', base, head, '--', `:(top,literal)${file}`])).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    for (const [k, a, n] of [['before', m[1], m[2]], ['after', m[3], m[4]]]) { const c = n === undefined ? 1 : Number(n); if (c) r[k].push([Number(a), Number(a) + c - 1]); }
  }
  return r;
}
// the words a change added to or took from a text: a long line names only what changed in it
function changedWords(repo, base, head, file) {
  const out = String(C.git(repo, [...DIFF, '-U0', '--word-diff=porcelain', '--word-diff-regex=[^[:space:]]+', base, head, '--', `:(top,literal)${file}`]));
  const at = out.indexOf('\n@@ ');
  return at < 0 ? '' : out.slice(at + 1).split('\n').filter((x) => /^[+-]/.test(x)).map((x) => x.slice(1)).join('\n');
}

const SCRIPT_NAME = /[\w@./-]*[\w-]\.(?:[cm]?js|tsx?|py|sh|bash|rb|go|php)(?![\w])/g;
// the capabilities whose command or skill a text names: Map(id -> [words])
function namedIn(text, map, where) {
  const out = new Map();
  const add = (f, word) => { for (const o of where(f).owners) { if (!out.has(o)) out.set(o, []); if (!out.get(o).includes(word)) out.get(o).push(word); } };
  for (const [word] of text.matchAll(SCRIPT_NAME)) {
    const tail = word.replace(/^(?:\.{0,2}\/)+/, '');
    for (const f of map.files) if ((f === tail || f.endsWith(`/${tail}`)) && !isTest(f)) add(f, tail);
  }
  for (const root of map.pluginRoots) {
    let plugin; try { plugin = JSON.parse(map.texts[path.posix.join(root, '.claude-plugin/plugin.json')]).name; } catch (err) { continue; }
    for (const m of text.matchAll(/\/([\w-]+):([\w-]+)/g)) if (m[1] === plugin) { const f = path.posix.join(root, 'skills', m[2], 'SKILL.md'); if (map.files.includes(f)) add(f, m[0]); }
  }
  return out;
}

const STANDING = 'never read: sessions, hooks, services and scripts started by a command in a text or a string; what a changed prompt makes an agent do; files found by a name made at run time; two capabilities inside one file; other repositories';

// What a change touches. The register is read at the base for what stood there, so that a change cannot take a file out
// of its own answer, and at the head for what the change adds or is the first to claim.
//   head, base: maps (base null for a list of paths: there is no diff to read lines from)
//   changes: [{ st: 'A' | 'M' | 'D' | 'T' | 'named' | 'planned', path }]
//   at: { head, base } compiled registers, either may be null
function impact({ repo, head, base = null, changes, at, ambiguous = [] }) {
  const st = new Map(changes.map((c) => [c.path, c.st]));
  const NOBODY = { kind: 'outside', owners: [], testOf: [] };
  const claimed = (x) => x && !['unclaimed', 'outside'].includes(x.kind);
  const known = new Map();
  const where = (p) => { if (!known.has(p)) known.set(p, belongs(p)); return known.get(p); };
  const belongs = (p) => {
    const b = at.base && st.get(p) !== 'A' ? at.base.place(p) : null;
    if (claimed(b)) return b;
    const h = at.head ? at.head.place(p) : null;
    return claimed(h) ? h : [b, h].find((x) => x && x.kind === 'unclaimed') || b || h || NOBODY;
  };
  const caps = new Map([...(at.base ? at.base.caps : []), ...(at.head ? at.head.caps : [])].map((c) => [c.id, c]));
  const put = (m, id, x) => { if (!m.has(id)) m.set(id, []); m.get(id).push(x); };
  const changed = new Map(); const tested = new Map(); const named = new Map(); const rests = new Map();
  const r = { shared: [], sharedTests: [], proving: [], unclaimed: [], briefs: [], whole: [], none: [], outside: [], planned: [], sharedUsers: new Set() };
  const usersOf = (map) => { const u = new Map(); for (const [from, es] of map.edges) for (const e of es) if (e.kind !== 'mention') put(u, e.to, { from, line: e.line }); return u; };
  const users = usersOf(head); const usersBefore = base ? usersOf(base) : new Map();
  for (const { st: s, path: p } of changes) {
    const pl = where(p);
    if (s === 'planned') r.planned.push(p);
    if (pl.kind === 'outside') { r.outside.push(p); continue; }
    if (pl.kind === 'unclaimed') { r.unclaimed.push(p); continue; }
    if (pl.kind === 'none') { r.none.push(p); continue; }
    if (pl.kind.startsWith('proving')) { r.proving.push(p); continue; }
    if (pl.kind === 'shared-test') { r.sharedTests.push(p); continue; }
    for (const o of pl.testOf) put(tested, o, p);
    if (pl.kind === 'test') continue;
    if (pl.kind === 'shared' && isProse(p)) {
      const words = base ? changedWords(repo, base.sha, head.sha, p) : '';
      const hit = namedIn(words, s === 'D' ? base : head, where);
      for (const [o, w] of hit) put(named, o, { file: p, words: w });
      if (!hit.size) r.briefs.push(p);
      continue;
    }
    if (pl.kind === 'shared') r.shared.push(p);
    for (const o of pl.owners) put(changed, o, p);
    if (isProse(p)) continue;
    // who uses it, one step: by function where that can be told, else whoever uses the file at all
    const map = s === 'D' ? base : head;
    const both = base && base.texts[p] !== undefined && head.texts[p] !== undefined;
    const diff = both && C.langOf(p) === 'js' ? N.changedNames(base.texts[p], head.texts[p], changedLines(repo, base.sha, head.sha, p)) : null;
    if (!diff && s !== 'A' && s !== 'planned') r.whole.push(p);
    for (const u of (map === base ? usersBefore : users).get(p) || []) {
      if (isTest(u.from)) continue;
      let names = null;
      if (diff) {
        const used = N.usedNames(map.texts[u.from] || '', (spec) => map.resolve(u.from, { spec, kind: 'require' }).includes(p));
        // a name it uses that is not seen among the exports: the file cannot be told by function for this user
        if (used && [...used].every((n) => diff.exports.has(n))) { names = [...used].filter((n) => diff.names.has(n)); if (!names.length) continue; }
      }
      const up = where(u.from);
      if (up.kind === 'shared') r.sharedUsers.add(u.from);
      for (const o of up.owners) if (!pl.owners.includes(o)) put(rests, o, { file: p, names, user: u.from, line: u.line });
    }
  }
  const one = (id, x) => ({ id, name: caps.get(id).name, ...x });
  const order = [...caps.keys()];
  const sorted = (m, f) => [...m].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([id, v]) => one(id, f(v)));
  const direct = new Set(changed.keys());
  const out = {
    changed: sorted(changed, (files) => ({ files })).map((x) => ({ ...x, tests: tested.get(x.id) || [] })),
    testsChanged: sorted(new Map([...tested].filter(([id]) => !direct.has(id))), (files) => ({ files })),
    named: sorted(named, (by) => ({ by })),
    shared: r.shared, sharedTests: r.sharedTests,
    restsOn: sorted(new Map([...rests].filter(([id]) => !direct.has(id))), (by) => ({ by })),
    proving: r.proving,
    capabilities: caps.size,
    atLeast: r.unclaimed.length > 0,
    notSeen: {
      unclaimed: r.unclaimed, briefsNamingNothing: r.briefs, readWhole: r.whole, sharedUsers: [...r.sharedUsers].filter((f) => !r.shared.includes(f)).sort(),
      documents: r.none, planned: r.planned, ambiguous, outside: r.outside,
      registers: [...new Set(Object.values(at).filter(Boolean).flatMap((x) => x.others || []))],
      always: STANDING,
    },
  };
  // the tests of every tier; the proving tools changed: all of them
  const tiers = new Set([...out.changed, ...out.testsChanged, ...out.named, ...out.restsOn].map((x) => x.id));
  const kinds = head.files.map((f) => [f, where(f)]).filter(([f, x]) => x.testOf.length || x.kind.endsWith('test'));
  const all = out.proving.length > 0;
  const ground = out.shared.length + out.sharedTests.length > 0;
  out.tests = { whole: all, of: kinds.length, files: kinds.filter(([, x]) => all || x.testOf.some((o) => tiers.has(o)) || (ground && x.kind === 'shared-test')).map(([f]) => f) };
  return out;
}

// ---- how capabilities rest on each other: the direct ties between their files, one step, never followed further ----
function relations(map, cmp) {
  const ties = new Map(); const ground = new Map();
  const put = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const [from, es] of map.edges) {
    if (isTest(from)) continue;
    const a = cmp.place(from).owners;
    if (!a.length) continue;
    for (const e of es) {
      // a command a prompt or a settings file names is a tie; a document it names is not
      if (e.kind === 'mention' && !isCode(e.to)) continue;
      const b = cmp.place(e.to);
      for (const o of a) {
        if (b.kind === 'shared') put(ground, e.to, o);
        for (const p of b.owners) if (!a.includes(p)) put(ties, `${o}\0${p}`, { from, line: e.line, to: e.to, kind: e.kind });
      }
    }
  }
  const all = [...ties].map(([k, by]) => { const [id, on] = k.split('\0'); return { id, on, by }; });
  return {
    sha: map.sha, draft: cmp.draft, capabilities: cmp.caps.map((c) => ({ id: c.id, name: c.name, restsOn: all.filter((t) => t.id === c.id).map((t) => t.on), under: all.filter((t) => t.on === c.id).map((t) => t.id) })),
    ties: all,
    mutual: all.filter((t) => t.id < t.on && ties.has(`${t.on}\0${t.id}`)).map((t) => [t.id, t.on]),
    shared: [...ground].map(([file, ids]) => ({ file, capabilities: [...new Set(ids)] })).sort((x, y) => y.capabilities.length - x.capabilities.length || x.file.localeCompare(y.file)),
  };
}

// ---- the commands (map.js) ----

const NONE = (why) => `This product has no list of capabilities: ${why}.\nNothing can be said about what a change touches; this is not "nothing affected". `
  + `Name what the product does under "capabilities" in ${F.REGISTER} (the skill /delivery:map says how).\n`;
const few = (l, n, all) => (all || l.length <= n ? l.join(', ') : `${l.slice(0, n).join(', ')} and ${l.length - n} more (--all)`);

// o: the options of map.js; paths: canonical paths and planned ones, when no diff is asked
function main(o, repo, write, { storyPaths, readText }) {
  const load = (ref) => C.buildMap(repo, ref, { tsSources: true });
  const say = (x) => (o.json ? `${JSON.stringify(x)}\n` : null);
  let outside = null;
  const registerAt = (map) => { const r = outside || readRegister(map); return r.missing ? { missing: r.missing, broken: r.broken } : { ...compile(r), where: r.where, others: r.others || [] }; };
  try {
    if (o.register) outside = parseRegister(readText(o.register), o.register);
    const head = load(o.diff ? o.diff[1] || o.at : o.at);
    const base = o.diff ? load(o.diff[0]) : null;
    const h = registerAt(head); const b = base ? registerAt(base) : null;
    if (h.broken || (h.missing && (!b || b.missing))) { write(say({ sha: head.sha, error: 'no-capabilities', why: h.missing }) || `map.js: refused: ${NONE(h.missing)}`); return 1; }

    if (o.cmd === 'capabilities') {
      const s = survey(head, h);
      const bad = s.unclaimed.length + s.dead.length + s.problems.length > 0;
      write(say({ register: h.where, ...s, ok: !bad }) || surveyText(s, h, o.all));
      return o.check && bad ? 1 : 0;
    }
    if (o.cmd === 'relations') { const r = relations(head, h); write(say({ register: h.where, ...r }) || relationsText(r, h, o.all)); return 0; }

    const changes = base ? changesOf(repo, base.sha, head.sha) : [];
    const ambiguous = [];
    let paths = o.paths;
    if (o.story) paths = paths.concat(storyPaths(readText(o.story)));
    for (const p of paths) {
      const c = F.canonicalPath(head, p);
      if (c && c.ambiguous) { ambiguous.push({ path: p, candidates: c.ambiguous }); continue; }
      const one = c ? { st: 'named', path: c.path } : { st: 'planned', path: path.posix.normalize(p).replace(/^\.\//, '') };
      if (!changes.some((x) => x.path === one.path)) changes.push(one);
    }
    if (!base && !paths.length) { write('map.js: impact needs paths, --diff or --story\n'); return 2; }
    const at = { head: h.missing ? null : h, base: b && !b.missing ? b : null };
    const r = impact({ repo, head, base, changes, at, ambiguous });
    const from = !base || outside ? (h.where || b.where) : at.base && at.head ? `${b.where}, and for what the change adds at ${head.sha}` : at.base ? `${b.where}; the head has none (${h.missing})` : `${h.where}; the base has none`;
    const full = { sha: head.sha, base: base ? base.sha : null, register: from, draft: (at.head || at.base).draft, files: changes.length, ...r };
    write(say(full) || impactText(full, o.all));
    return 0;
  } catch (err) { write(`map.js: refused: ${err.message}\n`); return 1; }
}

const listLine = (x) => `List: ${x.register || x.where}${x.draft ? `\nThe list is a DRAFT: ${x.draft}` : ''}\n`;

function surveyText(s, h, all) {
  let t = `What the product does at ${s.sha}: ${s.capabilities.length} capabilities\n${listLine(h)}`;
  let area = null;
  for (const c of s.capabilities) {
    if (c.area !== area) { area = c.area; t += `${area || 'no area'}\n`; }
    t += `  ${c.id}: ${c.name}\n      ${c.files.length ? `${c.files.length} file${c.files.length === 1 ? '' : 's'}` : 'no file of its own'}, ${c.tests.length ? `${c.tests.length} test file${c.tests.length === 1 ? '' : 's'}` : 'NO TEST'}${c.otherTests.length ? `; ${c.otherTests.length} test file${c.otherTests.length === 1 ? '' : 's'} not listed here also use${c.otherTests.length === 1 ? 's' : ''} its files` : ''}\n`;
    if (all) for (const [k, l] of [['files', c.files], ['tests', c.tests], ['not listed', c.otherTests]]) if (l.length) t += `      ${k}: ${l.join(', ')}\n`;
  }
  const part = (title, l, f = (x) => x) => { t += `${title} (${l.length})${l.length ? ':' : ''}\n${l.map((x) => `  ${f(x)}\n`).join('')}`; };
  part('Files nobody claims', s.unclaimed);
  part('Patterns that match nothing', s.dead, (d) => `${d.who}: ${d.pattern}`);
  part('Listed tests that use none of their capability\'s files', s.capabilities.flatMap((c) => c.idleTests.map((x) => `${c.id}: ${x}`)));
  part('Files of several capabilities', s.several, (x) => `${x.file}: ${x.capabilities.join(', ')}`);
  if (s.problems.length) part('Wrong in the list itself', s.problems);
  if (h.others.length) t += `Not read: ${h.others.join(', ')}\n`;
  t += `Files: ${Object.entries(s.counts).map(([k, n]) => `${n} ${k}`).join(', ')}\n`;
  return t;
}

const tie = (b) => `${b.file}${b.names ? ` (${b.names.join(', ')})` : ' (whole file)'} <- ${b.user}:${b.line}`;
function impactText(r, all) {
  const n = r.changed.length;
  let t = `Impact by capability at ${r.sha}${r.base ? ` against ${r.base}` : ''}: ${r.atLeast ? 'at least ' : ''}${n} of ${r.capabilities} capabilities changed, by ${r.files} file${r.files === 1 ? '' : 's'}\n${listLine(r)}`;
  const tier = (title, l, each) => { t += `${title} (${l.length})${l.length ? '' : ': none'}\n`; for (const x of l) t += each(x); };
  const cap = (x, lines) => `   ${x.id}: ${x.name}\n${lines.map((y) => `      ${y}\n`).join('')}`;
  const cut = (l, k) => (all || l.length <= k ? l : [...l.slice(0, k), `and ${l.length - k} more (--all)`]);
  tier('1. Changed', r.changed, (x) => cap(x, [few(x.files, 6, all), ...(x.tests.length ? [`and its tests: ${few(x.tests, 6, all)}`] : [])]));
  tier('2. Only its tests changed', r.testsChanged, (x) => cap(x, [few(x.files, 6, all)]));
  tier('3. Named by the changed words of a shared brief', r.named, (x) => cap(x, x.by.map((b) => `${b.file}: ${b.words.join(', ')}`)));
  tier('4. Shared ground changed', [...r.shared, ...r.sharedTests], (x) => `   ${x}\n`);
  tier('   Rests on what changed, one step, not followed further', r.restsOn, (x) => cap(x, cut(x.by.map(tie), 3)));
  tier('5. The proving tools changed', r.proving, (x) => `   ${x}\n`);
  t += `Tests of all these: ${r.tests.whole ? `the whole suite (${r.tests.of} test files), as the proving tools changed` : `${r.tests.files.length} of ${r.tests.of} test files`}\n`;
  const s = r.notSeen;
  t += '6. Not seen\n';
  const line = (what, l) => { t += `   ${what}: ${l.length}${l.length ? ` (${few(l, 8, all)})` : ''}\n`; };
  line('files nobody claims', s.unclaimed);
  line('changed shared briefs that name no command, so what they change is not known', s.briefsNamingNothing);
  line('files whose changed functions cannot be told, taken whole', s.readWhole);
  line('shared files that use what changed; who rests on those is not followed', s.sharedUsers);
  line('documents and version files, which belong to no capability', s.documents);
  line('planned files, not in the commit', s.planned);
  line('paths that fit several files', s.ambiguous.map((a) => `${a.path}: ${a.candidates.join(' or ')}`));
  line('files outside what the list accounts for', s.outside);
  if (s.registers.length) line('other registers in this repository, not read', s.registers);
  t += `   ${s.always}\n`;
  return t;
}

function relationsText(r, h, all) {
  const by = (k) => r.capabilities.filter((c) => c[k].length).sort((a, b) => b[k].length - a[k].length);
  let t = `What rests on what at ${r.sha}: ${r.ties.length} ties between ${r.capabilities.length} capabilities, ${r.mutual.length} pairs that rest on each other\n${listLine(h)}`;
  t += 'One step, from the files that load or run each other. Not followed further.\n';
  for (const c of by('restsOn')) t += `  ${c.id} rests on ${c.restsOn.join(', ')}\n`;
  if (all) for (const x of r.ties) for (const b of x.by) t += `    ${x.id} -> ${x.on}: ${b.from}:${b.line} -> ${b.to} (${b.kind})\n`;
  t += `Rested on by most: ${by('under').slice(0, 8).map((c) => `${c.id} (${c.under.length})`).join(', ') || 'none'}\n`;
  t += `On each other: ${r.mutual.map((m) => m.join(' and ')).join('; ') || 'none'}\n`;
  t += `No tie either way: ${r.capabilities.filter((c) => !c.restsOn.length && !c.under.length).map((c) => c.id).join(', ') || 'none'}\n`;
  t += `Shared ground, by how many capabilities use it directly: ${r.shared.map((x) => `${x.file} (${x.capabilities.length})`).join(', ') || 'none'}\n`;
  t += `Not seen: ${STANDING}\n`;
  return t;
}

module.exports = { main, readRegister, compile, survey, impact, relations, isTest };
