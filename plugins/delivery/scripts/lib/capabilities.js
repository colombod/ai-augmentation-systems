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
//       an anchor "file.js#fn, other" claims functions of a file that carries several capabilities (also Class.method, the
//       name of a registered tool, and main:command or fn:helper for a part of a long function; * stands for any part). A function somebody names belongs to
//       those who name it; the rest of the file to those who claim the whole file, or to the shared ground.
//   "shared":  { "anchors", "tests" }   ground no single capability owns
//   "proving": { "anchors", "tests" }   how the product itself is tested
//   "none":    [patterns]               version files, documents: they change no capability
//   "draft":   "why"                    while the Product Manager has not confirmed the list
//   "root":    "plugins/x/"             the folder the list accounts for; without it, the one that holds .delivery/
// Where the product's commit has no such list, one in the project repository beside the page is read
// (lib/capability-project.js). Everything else (what a pattern matches, what nobody claims, what rests on what) is worked out at a named commit and
// never stored. What cannot be read is said.
const path = require('path');
const C = require('./codemap.js');
const F = require('./features.js');
const N = require('./code-names.js');
const U = require('./code-uses.js');
const S = require('./services.js');
const T = require('./capability-ties.js');
const W = require('./named-by.js');
const J = require('./lane-grants.js');
const B = require('./subcommands.js');

// a test by its place or its name, in the languages the map reads
const isTest = (f) => /(^|\/)(tests?|__tests__)\//.test(f) || /(^|\/)(test_[^/]*\.py|[^/]*_test\.(?:py|go)|conftest\.py)$|\.(test|spec)\.[cm]?[jt]sx?$/.test(f);
const list = (x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? [] : x === undefined || x === null ? [] : [x]);
const isText = (x) => typeof x === 'string' && x !== '';
const matcher = (globs) => { const plain = new Set(globs.filter((g) => !g.includes('*'))); const res = globs.filter((g) => g.includes('*')).map((g) => F.globRe(g)); return (p) => plain.has(p) || res.some((re) => re.test(p)); };
// "file.js#fn, fn" -> [[file, fn], [file, fn]]; a pattern of a whole file -> [[file, null]]
const claimsOf = (g) => { const i = g.indexOf('#'); return i < 0 ? [[g, null]] : g.slice(i + 1).split(',').map((fn) => [g.slice(0, i), fn.trim()]); };
const nameRe = (fn) => new RegExp(`^${fn.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
const uniq = (l) => [...new Set(l)];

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

// The form a project keeps beside its page has no names (lib/capability-project.js): given to --register it is told once
// what to give instead, or null for the product's own form
function projectForm(reg, file) {
  if (reg.capabilities.some((c) => c && isText(c.name))) return null;
  const { LIST } = require('./capability-project.js'); const at = file.split(path.sep).join('/');
  const folder = at === LIST ? '.' : at.endsWith(`/${LIST}`) ? file.slice(0, -LIST.length - 1) || '/' : '<the project\'s folder>';
  return `${file} names none of its capabilities: it is the form a project keeps beside its page, where the names come from the page. --register reads the product's own form. Use --project ${folder}, or neither from a folder of that project`;
}

// Where the commit read stands against the main branch, as this folder last fetched it: { commit, main, behind, ahead, here },
// the two counts null where they cannot be told; null at the tip of main, or where no main is known. Nothing is fetched
function offMain(repo, sha) {
  const git = (...args) => { try { return String(C.git(repo, args)).trim(); } catch (err) { return ''; } };
  const main = [git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'].find((x) => x && git('rev-parse', '--verify', '--quiet', `${x}^{commit}`));
  const tip = main && git('rev-parse', '--verify', '--quiet', `${main}^{commit}`); if (!tip || tip === sha) return null;
  const known = git('rev-parse', '--is-shallow-repository') === 'false' && git('merge-base', tip, sha);
  const n = known ? git('rev-list', '--left-right', '--count', `${tip}...${sha}`).split(/\s+/).map(Number) : [];
  return { commit: sha, main: main.replace(/^refs\/(?:remotes|heads)\//, ''), behind: n.length === 2 ? n[0] : null, ahead: n.length === 2 ? n[1] : null, here: git('rev-parse', 'HEAD') === sha };
}
function offMainText(x) {
  if (!x) return '';
  const n = (k, way) => (k ? [`${k} commit${k === 1 ? '' : 's'} ${way}`] : []);
  const far = x.behind === null ? `not on ${x.main}` : `${[...n(x.behind, 'behind'), ...n(x.ahead, 'ahead of')].join(' and ')} ${x.main}`;
  return `${x.here ? 'The product folder stands at' : 'The commit read is'} ${x.commit.slice(0, 12)}, ${far}${x.main.startsWith('origin/') ? ' as last fetched' : ''}: what looks wrong in the list may only be that\n`;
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
    const claims = anchors.flatMap(claimsOf);
    const fns = claims.filter(([, fn]) => fn !== null).map(([f, fn]) => ({ file: matcher([f]), fn: nameRe(fn) }));
    caps.push({ id: c.id, area: isText(c.area) ? c.area : '', name: isText(c.name) ? c.name : c.id, anchors, tests, fns, own: matcher(claims.filter(([, fn]) => fn === null).map(([f]) => f)), test: matcher(tests) });
  });
  const group = (k) => { const g = reg[k] && !Array.isArray(reg[k]) ? reg[k] : { anchors: reg[k] }; const anchors = strings(g.anchors, `${k}: anchors`); const tests = strings(g.tests, `${k}: tests`); return { anchors, tests, own: matcher(anchors), test: matcher(tests) }; };
  const shared = group('shared'); const proving = group('proving'); const none = group('none');
  // { kind, owners, testOf, whole, ground, of(unit) }: owners hold the file or a function of it, whole hold what no
  // one names in it; of(unit) are the owners of one function (code-names.js), none where that is shared ground
  const placeOf = (p) => {
    const named = caps.filter((c) => c.test(p)).map((c) => c.id);
    const mine = caps.filter((c) => !named.includes(c.id));
    const whole = mine.filter((c) => c.own(p)).map((c) => c.id);
    const fns = mine.flatMap((c) => c.fns.filter((x) => x.file(p)).map((x) => ({ id: c.id, fn: x.fn })));
    const owns = mine.map((c) => c.id).filter((id) => whole.includes(id) || fns.some((x) => x.id === id));
    // a test file inside a capability's own folder is its test, not its behaviour
    const t = isTest(p);
    const owners = t ? [] : owns; const testOf = t ? [...named, ...owns] : named;
    const ground = !whole.length && shared.own(p);
    const kind = owners.length ? 'own' : testOf.length ? 'test'
      : shared.test(p) ? 'shared-test' : ground ? 'shared'
        : proving.test(p) ? 'proving-test' : proving.own(p) ? 'proving'
          : none.own(p) || none.test(p) ? 'none' : p.startsWith(root) ? 'unclaimed' : 'outside';
    // who holds something in this text: a file read whole is nobody's whose functions are not in it
    const inText = (an) => (an ? mine.map((c) => c.id).filter((id) => whole.includes(id) || fns.some((x) => x.id === id && an.units.some((u) => u.names.some((n) => x.fn.test(n))))) : owners);
    const said = (names) => uniq(fns.filter((x) => names.some((n) => x.fn.test(n))).map((x) => x.id));
    const of = (u) => {
      for (let x = u; x; x = x.parent) { const l = said(x.names); if (l.length) return l; }
      return whole;
    };
    return { kind, owners, testOf, whole, ground, fns, of, inText };
  };
  const placed = new Map(); const place = (p) => { if (!placed.has(p)) placed.set(p, placeOf(p)); return placed.get(p); };
  // the code no entry names, kept as a list that only shrinks: "file.js#fn, fn" or a file; null where the list has none
  const listed = (k) => (reg[k] === undefined ? null : strings(reg[k], k).flatMap(claimsOf).map(([f, fn]) => (fn === null ? f : `${f}#${fn}`)));
  return { caps, shared, proving, none, place, problems, root, unowned: listed('unowned'), nowhere: listed('runs_nowhere') || [], draft: reg.draft ? String(reg.draft) : null };
}

// the patterns of a compiled register, each with who names it
function patternsOf(cmp) {
  const out = [];
  const add = (who, l) => { for (const g of l) for (const [file, fn] of claimsOf(g)) out.push({ who, pattern: fn === null ? file : `${file}#${fn}`, file, fn }); };
  for (const c of cmp.caps) add(c.id, [...c.anchors, ...c.tests]);
  for (const k of ['shared', 'proving', 'none']) add(k, [...cmp[k].anchors, ...cmp[k].tests]);
  return out;
}

const isCode = (p) => ['js', 'py', 'go', 'rs', 'c', 'rb', 'php', 'sh', 'jvm'].includes(C.langOf(p));
const isProse = (p) => C.langOf(p) === 'doc';

// ---- what the list comes to at one commit ----
// What no entry names: the functions of shared ground (a new one there would change the product under no capability's
// name), and the skill, role, agent and hook files no capability claims. Whole files and functions claimed by a
// capability are named; so is what the proving tools hold.
// Whether a top-level declaration is a function or class: its whole head is read, up to the `=>`, since a
// signature wraps over lines; an arrow further on in the value of a constant makes it none
const DECLARED = /^(?:export\s+)?(?:default\s+)?(?:(?:async\s+)?function\b|class\b)/;
const BOUND = /^(?:export\s+)?(?:default\s+)?(?:const|let|var)\s+[\w$]+\s*(?::[^=\n]+)?=\s*(?:async\s*)?/;
function isFunction(code) {
  if (DECLARED.test(code)) return true;
  const m = BOUND.exec(code);
  if (!m) return false;
  const rest = code.slice(m[0].length);
  if (/^(?:function\b|[\w$]+\s*=>)/.test(rest)) return true;
  if (rest[0] !== '(') return false;
  let depth = 0;
  // a bracket inside a quoted default is not one of the signature's
  for (const t of rest.matchAll(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[()]/g)) {
    if (t[0] === '(') depth++;
    else if (t[0] === ')' && !--depth) return /^\s*(?::[^=;]+?)?=>/.test(rest.slice(t.index + 1));
  }
  return false;
}
const BY_HAND = /(^|\/)(skills|roles|agents|hooks)\//;
function unnamedCode(map, cmp) {
  const look = U.reader(map); const out = new Set();
  for (const f of map.files) {
    const pl = cmp.place(f);
    if (pl.kind.endsWith('test')) continue;
    if (BY_HAND.test(f.slice(cmp.root.length)) && ['shared', 'none'].includes(pl.kind)) out.add(f);
    if (!pl.ground || !look(f)) continue;
    for (const u of look(f).units) if (!u.parent && u.kind === 'decl' && isFunction(u.code) && !pl.of(u).length) out.add(`${f}#${u.names[0]}`);
  }
  return [...out];
}

// The list against the code, and against the list of an earlier commit (base), which it may not outgrow. A function
// that moved keeps its place: an entry that left and one of the same name that came count as one, where the old
// function is gone from the old file (claimed where it stands, it did not move).
function unownedCheck(map, cmp, base) {
  if (!cmp.unowned) return base && base.unowned ? { listed: 0, nowhere: [], wrong: ['the list of code no entry names (unowned) was taken out'] } : null;
  const code = unnamedCode(map, cmp); const found = new Set(code); const listed = new Set([...cmp.unowned, ...cmp.nowhere]);
  const wrong = [
    ...code.filter((x) => !listed.has(x)).map((x) => `no entry names ${x}: claim it for a capability`),
    ...[...listed].filter((x) => !found.has(x)).map((x) => `${x} is listed as named by no entry, and that is not so: take it off the list`),
  ];
  if (base && base.unowned) {
    const before = new Set([...base.unowned, ...base.nowhere]);
    const fnOf = (x) => x.slice(x.indexOf('#') + 1);
    const look = U.reader(map);
    const stands = (x) => { const an = look(x.slice(0, x.indexOf('#'))); return Boolean(an && an.units.some((u) => !u.parent && u.kind === 'decl' && u.names.includes(fnOf(x)) && isFunction(u.code))); };
    const left = [...before].filter((x) => !listed.has(x) && x.includes('#') && !stands(x)).map(fnOf);
    for (const x of listed) {
      if (before.has(x)) continue;
      const i = x.includes('#') ? left.indexOf(fnOf(x)) : -1;
      if (i >= 0) left.splice(i, 1); else wrong.push(`${x} was added to the list of code no entry names, which only shrinks: claim it for a capability`);
    }
  }
  return { listed: cmp.unowned.length, nowhere: cmp.nowhere, wrong };
}

// Files one capability claims whole whose code another capability's code calls: the claim hides that they share them
function calledWhole(map, cmp) {
  const by = new Map();
  for (const t of relations(map, cmp).ties) {
    for (const b of t.by) {
      const whole = cmp.place(b.to).whole;
      if (b.kind === 'mention' || !whole.includes(t.on) || whole.includes(t.id)) continue;
      if (!by.has(b.to)) by.set(b.to, new Set());
      by.get(b.to).add(t.id);
    }
  }
  return [...by].map(([file, ids]) => `${file} (${cmp.place(file).whole.join(', ')}; called by ${[...ids].sort().join(', ')})`).sort();
}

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
  const look = U.reader(map); const units = (f) => (look(f) ? look(f).units : []);
  const dead = patternsOf(cmp).filter(({ file, fn }) => {
    const at = map.files.filter(matcher([file]));
    return fn === null ? !at.length : !at.some((f) => units(f).some((u) => u.names.some((n) => nameRe(fn).test(n))));
  });
  // functions of a file are claimed, and the rest of it by nobody
  for (const f of map.files) { const pl = cmp.place(f); if (pl.owners.length && !pl.whole.length && !pl.ground) unclaimed.push(`${f} (only functions of it are claimed)`); }
  // what a test uses: the files it loads or runs by path, and the names of scripts it holds in a string
  const names = (t) => new Set([...(map.texts[t] || '').matchAll(/['"`/]([\w.-]+\.\w+)['"`]/g)].map((m) => m[1]));
  const uses = new Map();
  const wholly = (f, id) => cmp.place(f).whole.includes(id);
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
    const more = o.files.length ? tests.filter((t) => !o.tests.includes(t) && usedBy(t, o.files.filter((f) => isCode(f) && wholly(f, c.id)))) : [];
    return { id: c.id, area: c.area, name: c.name, files: o.files, tests: o.tests, idleTests: idle, otherTests: more };
  });
  return { sha: map.sha, draft: cmp.draft, capabilities, counts, unclaimed, dead, several, problems: cmp.problems };
}

// ---- a change ----

// Read from the two commits alone: every setting of a machine, and every attribute of its working tree, that changes what
// a diff says is overruled here. --text: a file marked "no diff" or "binary" would else show no line, and look unchanged
const DIFF = ['-c', 'core.quotepath=off', 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '-O/dev/null', '--diff-algorithm=myers', '--indent-heuristic', '--inter-hunk-context=0', '--no-relative', '--submodule=short', '--ignore-submodules=none', '--src-prefix=a/', '--dst-prefix=b/'];
const diff = (repo, args) => { const env = { ...process.env }; for (const k of ['GIT_DIFF_OPTS', 'GIT_EXTERNAL_DIFF']) delete env[k]; return String(C.git(repo, [...DIFF, ...args], { env })); };
// ":100644 100755 <blob> <blob> M" and its path, in turn -> [{ st, path, mode: whether that changed }]
function rawOf(text) {
  const f = text.split('\0').filter(Boolean); const out = [];
  for (let i = 0; i + 1 < f.length; i += 2) { const m = /^:(\d+) (\d+) \S+ \S+ (\w)/.exec(f[i]); out.push({ st: m[3], path: f[i + 1], mode: m[3] === 'M' && m[1] !== m[2] }); }
  return out;
}
const changesOf = (repo, base, head) => rawOf(diff(repo, ['--raw', '-z', base, head]));
// the patch of each of these files: Map(path -> text), asked in one go; a file whose kind changed is left out
function patchesOf(repo, base, head, files, more = []) {
  const out = new Map(); const AT = 500; // so many names fit in one command
  for (let k = 0; k < files.length; k += AT) {
    const text = diff(repo, ['--raw', '-z', '-p', '-U0', ...more, base, head, '--', ...files.slice(k, k + AT).map((f) => `:(top,literal)${f}`)]);
    const i = text.indexOf('\0\0'); if (i < 0) continue;
    // every line of a file starts with a sign, so only a header starts so; the files stand in the order of the list
    const bodies = text.slice(i + 2).split(/^(?=diff --git )/m); let n = 0;
    for (const x of rawOf(text.slice(0, i))) { if (x.st === 'T') { n += 2; continue; } out.set(x.path, bodies[n++] || ''); }
  }
  return out;
}
// the changed lines on each side; null: the patch shows none, though the file changed
function changedLines(patch) {
  const r = { before: [], after: [] }; let any = false;
  for (const m of (patch || '').matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    any = true;
    for (const [k, a, n] of [['before', m[1], m[2]], ['after', m[3], m[4]]]) { const c = n === undefined ? 1 : Number(n); if (c) r[k].push([Number(a), Number(a) + c - 1]); }
  }
  return any ? r : null;
}
// the words a change added to or took from a text: a long line names only what changed in it
const WORDS = ['--word-diff=porcelain', '--word-diff-regex=[^[:space:]]+'];
function changedWords(patch) {
  const at = (patch || '').indexOf('\n@@ ');
  return at < 0 ? '' : patch.slice(at + 1).split('\n').filter((x) => /^[+-]/.test(x)).map((x) => x.slice(1)).join('\n');
}

const SCRIPT_END = /[\w-]\.(?:[cm]?js|tsx?|py|sh|bash|rb|go|php)(?![\w])/g;
// the script names in a text: in each unbroken run, up to the last ending in it
function scriptNames(text) {
  const out = [];
  for (const [run] of text.matchAll(/[\w@./-]+/g)) { let end = 0; for (const m of run.matchAll(SCRIPT_END)) end = m.index + m[0].length; if (end) out.push(run.slice(0, end)); }
  return out;
}
// the scripts and skills a text names that stand in the product: [{ word, files }]; a bare name may fit several
function hitsIn(text, map) {
  const out = [];
  if (!map.byBase) { map.byBase = new Map(); for (const f of map.files) { const b = path.posix.basename(f); if (!map.byBase.has(b)) map.byBase.set(b, []); map.byBase.get(b).push(f); } }
  for (const word of scriptNames(text)) {
    const tail = word.replace(/^(?:\.{0,2}\/)+/, '');
    const files = (map.byBase.get(path.posix.basename(tail)) || []).filter((f) => (f === tail || f.endsWith(`/${tail}`)) && !isTest(f));
    if (files.length) out.push({ word: tail, files });
  }
  for (const root of map.pluginRoots) {
    let plugin; try { plugin = JSON.parse(map.texts[path.posix.join(root, '.claude-plugin/plugin.json')]).name; } catch (err) { continue; }
    for (const m of text.matchAll(/\/([\w-]+):([\w-]+)/g)) if (m[1] === plugin) { const f = path.posix.join(root, 'skills', m[2], 'SKILL.md'); if ((map.byBase.get('SKILL.md') || []).includes(f)) out.push({ word: m[0], files: [f] }); }
  }
  return out;
}
const ownersIn = (pl) => (pl.whole.length ? pl.whole : pl.owners);
// the capabilities whose command or skill a text names: Map(id -> [words])
function namedIn(text, map, where) {
  const out = new Map();
  for (const { word, files } of hitsIn(text, map)) for (const f of files) for (const o of ownersIn(where(f))) { if (!out.has(o)) out.set(o, []); if (!out.get(o).includes(word)) out.get(o).push(word); }
  return out;
}

// What drives a product and is no code: it calls nothing, so its tie to a capability is a script or skill it names
const DRIVERS = [[/(^|\/)roles\/[^/]+\.md$/, 'a role file'], [/(^|\/)agents\/[^/]+\.md$/, 'an agent'], [/(^|\/)skills\/(?:[^/]+\/)*SKILL\.md$/, 'a skill'], [/(^|\/)(?:hooks\/[^/]+|\.claude\/settings(?:\.local)?)\.json$/, 'hook wiring']];
const driverKind = (p) => (DRIVERS.find(([re]) => re.test(p)) || [])[1];
// ties: Map(id -> [{ line, names, text }]); unowned: named files no capability claims; several: a name that fits more
// than one file, which ties nobody rather than guessing
function wiredBy(file, map, where) {
  const ties = new Map(); const unowned = []; const several = []; const seen = new Set();
  const under = map.pluginRoots.filter((r) => r === '.' || file.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  map.texts[file].split('\n').forEach((raw, i) => {
    const text = raw.trim(); const line = i + 1;
    for (const { word, files } of hitsIn(raw, map)) {
      // the file's own plugin first
      const near = under && under !== '.' ? files.filter((f) => f.startsWith(`${under}/`)) : [];
      const fit = near.length ? near : files;
      if (fit.length > 1) { several.push({ line, names: word, files: fit, text }); continue; }
      const [to] = fit; const key = `${line}\0${to}`;
      if (to === file || seen.has(key)) continue;
      seen.add(key);
      // whoever holds only functions of it is told too, and said so: the text names the file, not the function
      const { owners, whole } = where(to);
      for (const o of owners) { if (!ties.has(o)) ties.set(o, []); ties.get(o).push({ line, names: to, word, text, ...(whole.includes(o) ? {} : { part: true }) }); }
      if (!owners.length) unowned.push({ line, names: to, word, text });
    }
  });
  for (const l of ties.values()) l.sort((a, b) => Boolean(a.part) - Boolean(b.part) || a.line - b.line);
  return { ties, unowned, several };
}

// the two kinds of tie that are known to be missed, said with every answer about a change
const NOT_FOUND = 'not found by the tool: a tie through data or settings that no code names, and a tie through a file that is loaded while none of the edited functions is used';
const STANDING = 'never read: sessions, hooks and programs started by a command in a text or a string; what a changed prompt makes an agent do; data one part writes and another reads where the name is made at run time or the language is not JavaScript or TypeScript; programs started by a path made at run time; other repositories';
// how often it was right, on merges it was not tuned on (docs/reference.md, The map by capability)
const MEASURED = ['how often it was right, on two readings by hand of twenty merges each, by a reader who did not build it. "Changed" named every capability changed on purpose (68 of 68, then 64 of 64), with one known limit: a capability changed only through a function that no capability claims stands under "Uses it, one step", not under "Changed" (read by hand on sixty merges: ten capabilities on three merges, none left out of the answer); some of its names are only edited, with no difference in what they do (33 of 103, then 16 of 80), and 2 of the 103 were not changed. "Uses it, one step", second reading, on this version: for the delivery plugin 62 of 65 real ties were found and 49 of 96 names were real; for another product 15 of 17 and 7 of 21. The plugin\'s figures were read with its capability list as it stood before 0.65.127; the list has since given some capabilities a smaller part of the ready command, which moves a few names between "Changed" and "Uses it, one step" and adds some to the second. So for both it is a list to look at: tell nobody from it that something is affected',
  'an answer that names nothing never means that nothing is affected'];

// What a change touches. The register is read at the base for what stood there, so that a change cannot take a file out
// of its own answer, and at the head for what the change adds or is the first to claim.
//   head, base: maps (base null for a list of paths: there is no diff to read lines from)
//   changes: [{ st: 'A' | 'M' | 'D' | 'T' | 'named' | 'planned', path, fns, says }]; the last two kinds come from a story
//   or a list of files, which name files and not lines: nothing they lead to is certain. fns: the functions of the file it
//   names as `file.js#fn`, says: other names its row holds
//   ids: the capabilities a story names by id
//   at: { head, base } compiled registers, either may be null; every: tell all that may use it, not the first of each kind
function impact({ repo, head, base = null, changes, at, ambiguous = [], every = false, ids = [] }) {
  const st = new Map(changes.map((c) => [c.path, c.st]));
  const plan = new Map(changes.filter((c) => c.st === 'named' || c.st === 'planned').map((c) => [c.path, c]));
  const NOBODY = { kind: 'outside', owners: [], testOf: [], whole: [], fns: [], of: () => [], inText: () => [] };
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
  const changed = new Map(); const tested = new Map(); const named = new Map(); const rests = new Map(); const shares = new Map(); const sames = new Map();
  const r = { shared: [], sharedCode: [], sharedTests: [], proving: [], unclaimed: [], briefs: [], whole: [], none: [], outside: [], planned: [], comments: [], names: [], services: [], sharedUsers: new Set(), wide: new Set() };
  const lookHead = U.reader(head); const lookBase = base ? U.reader(base) : null;
  // a page, a prompt or a data file is also used by the code that opens it by a path put together in it
  const texts = changes.filter((x) => !isCode(x.path) && ['own', 'shared'].includes(where(x.path).kind) && x.st !== 'planned').map((x) => x.path);
  const usersOf = (map, look) => {
    const u = new Map(); for (const [from, es] of map.edges) for (const e of es) if (e.kind !== 'mention') put(u, e.to, { from, line: e.line, kind: e.kind });
    for (const [p, l] of W.openers(map, look, texts)) for (const x of l) if (!(u.get(p) || []).some((e) => e.from === x.from)) put(u, p, { from: x.from, line: x.line(), kind: 'path' });
    return u;
  };
  const users = usersOf(head, lookHead); const usersBefore = base ? usersOf(base, lookBase) : new Map();
  const rest = (id, x) => { if (!(rests.get(id) || []).some((y) => y.file === x.file && y.user === x.user && y.fn === x.fn)) put(rests, id, x); };
  const ties = T.ties({ head, look: lookHead, where, isTest, capabilities: caps.size });
  const tie = (m, own) => (id, x) => { if (!own(id) && !(m.get(id) || []).some((y) => ['file', 'fn', 'name', 'why', 'user', 'userFn'].every((k) => y[k] === x[k]))) put(m, id, x); };
  const both = (p) => base && base.texts[p] !== undefined && head.texts[p] !== undefined;
  const modes = new Set(changes.filter((x) => x.mode).map((x) => x.path));
  const patches = base ? patchesOf(repo, base.sha, head.sha, changes.map((x) => x.path).filter((p) => both(p) && C.langOf(p) === 'js')) : new Map();
  const linesOf = (p) => changedLines(patches.get(p)) || { before: [], after: [] };
  // the changed functions of a file, or null where the whole file must count: it is no JavaScript, it can be run where it
  // could not, another program runs it, or git shows no line of a change it reports
  const shebang = (t) => (t.startsWith('#!') ? t.split('\n', 1)[0] : '');
  // who goes through all that a file gives out runs a name that is only added to it
  const walked = (p) => [[head, users, lookHead], [base, usersBefore, lookBase]].some(([map, by, look]) => (by.get(p) || []).some((e) => look(e.from) && N.walksAll(look(e.from), (spec) => map.resolve(e.from, { spec, kind: 'require' }).includes(p))));
  const told = new Map();
  const unitsOf = (p) => { if (!told.has(p)) told.set(p, plan.has(p) ? (plan.get(p).fns || []).length ? N.namedUnits(lookHead(p), (n) => plan.get(p).fns.some((g) => nameRe(g).test(n))) : null : both(p) && C.langOf(p) === 'js' && !modes.has(p) && shebang(base.texts[p]) === shebang(head.texts[p]) && changedLines(patches.get(p)) ? N.changedUnits(lookBase(p), lookHead(p), linesOf(p), !walked(p)) : null); return told.get(p); };
  const nothing = (cu) => cu && !cu.units.length && !cu.exported.size && !cu.load;
  const briefs = base ? patchesOf(repo, base.sha, head.sha, changes.filter((x) => where(x.path).kind === 'shared' && isProse(x.path)).map((x) => x.path), WORDS) : new Map();

  // what a file that uses the changed one, p, gives out of it; one that passes all of it on (...x, export *) gives what
  // changed there, and of its own entries those that hold it
  const handedOn = (an, from, cu, p) => {
    const all = (k) => k === null || k.startsWith('...'); const out = [...from].find(([u]) => u.kind === 'exports');
    if (!out || out[1].size || ![...an.exports.keys()].some(all)) return N.reachOf(an, from);
    if (!cu || cu.load) return null;
    const stem = path.posix.basename(p).replace(/\.\w+$/, ''); const x = N.reachOf(an, new Map([...from].filter((y) => y !== out)));
    for (const [k, e] of an.exports) if (!all(k) && (e.raw.includes(stem) || N.behind(an, k).some((u) => u.imports && [...u.imports.values()].some((v) => v.includes(stem))))) x.exported.add(k);
    for (const n of cu.exported) x.exported.add(n);
    for (const n of cu.known) x.known.add(n);
    return x;
  };

  // The list of the commands a role may run: what the change gives or takes, in words, and whose program each row names,
  // Map(id -> [words]); leave: the commands this change makes and gives, which alone change nothing of the rule. null for
  // any other file, and for one that came or went whole
  const leave = []; const onlyLeave = new Map();
  const grantsOf = (p, pl) => {
    if (!J.isGrants(p) || !both(p) || !pl.whole.length) return null;
    const mask = (map, f) => { if (C.langOf(f) !== 'js') return null; const m = (map === base ? lookBase : lookHead).mask(f); return m.ok ? m.code : null; };
    const l = J.grants(base.texts[p], head.texts[p], J.newCommands({ list: p, base, head, mask, changed: (f) => ['A', 'M'].includes(st.get(f)), loads: (f) => (base.edges.get(f) || []).filter((e) => e.kind !== 'mention').map((e) => e.to) }));
    for (const x of l.filter((y) => y.subs)) {
      const same = leave.find((y) => y.file === p && y.given === x.given);
      if (same) same.groups.push(x.group); else leave.push({ file: p, program: x.program, subs: x.subs, conditions: x.conditions, groups: [x.group], given: x.given, of: [...namedIn(x.row, head, where).keys()] });
    }
    const rule = l.filter((x) => !x.subs);
    return { says: rule.map((x) => x.says), by: namedIn(rule.map((x) => x.row).join('\n'), head, where) };
  };

  // everyone who uses what changed in a file, one step. cu: its changed functions, or null for the whole file
  // among: { files, more } where only these files count, and what is told beside each tie
  const followUsers = (map, look, p, cu, own, seen, through, proving, among) => {
    for (const e of (map === base ? usersBefore : users).get(p) || []) {
      if (isTest(e.from) || (among && !among.files.has(e.from))) continue;
      const up = where(e.from); const uses = U.usesOf(map, look, e.from, e, p);
      const hits = new Map();
      const hit = (unit, names) => { const k = unit || null; if (!hits.has(k)) hits.set(k, new Set()); if (names) names.forEach((n) => hits.get(k).add(n)); };
      for (const { unit, names, run } of uses) {
        if (!cu || cu.load) { hit(unit, null); continue; }
        // a script run by its path is run through main, where it has one
        if (run) { if (!cu.main || cu.reached.some((x) => !x.names.length || x.names[0].split(':')[0] === 'main')) hit(unit, null); continue; }
        if (names === null) { if (cu.exported.size) hit(unit, null); continue; }
        // where the caller names the subcommand it runs, an edit under another one is none of its
        const l = [...names].filter((n) => cu.exported.has(n) || (!cu.known.has(n) && cu.exported.size)).filter((n) => !unit || through || !both(p) || cu !== unitsOf(p) || B.reached({ A: lookBase(p), B: lookHead(p), lines: linesOf(p), name: n, from: look(e.from), unit, isIt: (spec) => map.resolve(e.from, { spec, kind: 'require' }).includes(p) })); if (l.length) hit(unit, l);
      }
      if (cu && cu.load && !hits.size) hit(null, null);
      // a method, called on an object that came from the file
      const an = cu && look(e.from);
      if (an) for (const x of cu.exported) if (x.includes('.')) { const m = x.slice(x.indexOf('.') + 1); if (!m.startsWith('#')) for (const u of U.callersOf(map, an, x, look(p))) hit(u, [x]); }
      if (!hits.size) continue;
      const passed = new Map();
      for (const [unit, names] of hits) {
        if (unit && unit.kind === 'exports' && hits.size > 1) continue;
        const owners = unit ? up.of(unit) : up.inText(look(e.from));
        const one = { file: p, names: names.size ? [...names] : null, user: e.from, fn: unit && unit.names[0] ? unit.name : null, line: unit && unit.kind !== 'other' && unit.names[0] ? unit.start : e.line, ...(through ? { through } : {}), ...(proving ? { proving } : {}), ...(among ? among.more : {}) };
        for (const o of owners) if (!own(o)) rest(o, one);
        if (!owners.length && unit) passed.set(unit, names);
      }
      // a file of the same owner that only passes it on, an index, is used in its place
      const [out] = [...hits.keys()].filter((u) => u && u.kind === 'exports');
      if (out && !seen.has(e.from) && up.whole.length && up.whole.every(own)) followUsers(map, look, e.from, handedOn(look(e.from), new Map([[out, hits.get(out)]]), cu, p), own, new Set([...seen, e.from]), through, proving, among);
      if (!passed.size && up.kind !== 'shared') continue;
      r.sharedUsers.add(e.from);
      // shared ground hands on what it uses: whoever uses those functions of it, once. Without this a gate that reads a
      // changed record through shared ground was missed (measured on 20 merges: 3 found more, 7 named for nothing)
      if (through || seen.has(e.from) || !look(e.from) || !passed.size) continue;
      followUsers(map, look, e.from, handedOn(look(e.from), passed, cu, p), own, new Set([...seen, e.from]), p, proving, among);
    }
  };

  // What a file that loads another may write to use the function that one gives out as n, as patterns: a name of its own
  // for the function, or one for the whole file with the function read off it
  // a name standing on its own; the dots of a spread (...name) are not a property's dot
  const ON_ITS_OWN = String.raw`(?<![\w$#]|(?<!\.\.)\.|(?<!\.\.)\.\s)`;
  const ownNames = (an, its, n) => {
    const esc = (x) => x.replace(/\$/g, '\\$');
    const real = (m) => an.code[m.index] === an.text[m.index];
    const all = (re) => [...an.text.matchAll(re)].filter(real);
    const LOAD = String.raw`require\s*\(\s*['"]([^'"]+)['"]\s*\)`;
    const modules = new Set(); const names = new Set();
    // M = require(…), also as a default value, or () => require(…), which is read as M()
    for (const m of all(new RegExp(String.raw`(?<![\w$.])([\w$]+)\s*=\s*(?:\(\s*\)\s*=>\s*(?:\([^;\n]*?,\s*)?)?${LOAD}(?!\s*\??\.)`, 'g'))) if (its(m[2])) modules.add(m[1]);
    for (const m of all(/\bimport\s+(?:\*\s*as\s+)?([\w$]+)\s+from\s*['"]([^'"]+)['"]/g)) if (its(m[2])) modules.add(m[1]);
    const picked = (list) => { for (const x of list.split(',')) { const k = new RegExp(`^\\s*${esc(n)}\\s*(?::|\\bas\\b)\\s*([\\w$]+)`).exec(x); if (k) names.add(k[1]); } };
    for (const m of all(new RegExp(String.raw`\{([^{}]*)\}\s*=\s*${LOAD}`, 'g'))) if (its(m[2])) picked(m[1]);
    for (const m of all(/\bimport\s*(?:[\w$]+\s*,\s*)?\{([^{}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) if (its(m[2])) picked(m[1]);
    for (const m of all(/\{([^{}]*)\}\s*=\s*([\w$]+)\s*[;\n]/g)) if (modules.has(m[2])) picked(m[1]);
    // f = M.n
    for (const m of all(new RegExp(String.raw`(?<![\w$.])([\w$]+)\s*=\s*(?:([\w$]+)|${LOAD})\s*\.\s*${esc(n)}(?![\w$])(?!\s*\()`, 'g'))) if (modules.has(m[2]) || (m[3] && its(m[3]))) names.add(m[1]);
    const out = [...names].map((x) => new RegExp(`${ON_ITS_OWN}${esc(x)}(?![\\w$])`, 'g'));
    for (const m of modules) out.push(new RegExp(`${ON_ITS_OWN}${esc(m)}\\s*(?:\\(\\s*\\))?\\s*\\??\\.\\s*${esc(n)}(?![\\w$])`, 'g'));
    return out;
  };

  // Who calls what no one capability owns (a function on shared ground, or one that several hold), each place at the line
  // of the call, with whose that place is: the reader, not the map, says which feature is really affected. u: null for all
  // of the file
  const callersAt = (map, look, p, u, was) => {
    const found = new Map(); const ids = [...caps.keys()];
    const add = (file, line, unit, owners) => found.set(`${file}:${line}`, { file, line, fn: unit && unit.names[0] && unit.kind !== 'exports' ? unit.name : null, capabilities: ids.filter((id) => owners.includes(id)) });
    const held = (f, unit) => (unit ? where(f).of(unit) : where(f).inText(look(f)));
    const linesOfName = (an, re, from, to) => {
      const at = an.at[from - 1]; const l = [];
      // what a file takes from another is no call, also where the require stands inside a function
      const code = an.code.slice(at, an.at[to]).replace(/\{[^{}]*\}\s*=\s*(?:await\s+)?require\s*\([^()]*\)|\bimport\b[^;()]*?\bfrom\b/g, (x) => x.replace(/[^\n]/g, ' '));
      for (const m of code.matchAll(re)) l.push(N.lineAt(an, at + m.index));
      return uniq(l);
    };
    const esc = (n) => n.replace(/\$/g, '\\$');
    const bare = (n) => new RegExp(`${ON_ITS_OWN}${esc(n)}(?![\\w$])`, 'g');
    const dotted = (n) => new RegExp(`\\.\\s*${esc(n)}(?![\\w$])`, 'g');
    const users1 = ((map === base ? usersBefore : users).get(p) || []).filter((e) => !isTest(e.from));
    if (!u) {
      for (const e of users1) { const an = look(e.from); const x = an && N.unitAt(an, e.line); add(e.from, e.line, x && !x.imports ? x : null, held(e.from, x && !x.imports ? x : null)); }
    } else {
      const member = u.kind === 'member'; const word = member ? u.name.slice(u.name.indexOf('.') + 1) : u.name;
      // in its own file. A function the change takes away is looked for by its name in what is left
      const an = look(p); const t = an && an.units.find((x) => x.name === u.name && !x.imports);
      // the names it is given out by: a caller may use any of them
      const out = [...was.exports].filter(([n, e]) => n !== null && ((n === u.name && e.decl) || e.raw === u.name || e.raw === `${n}: ${u.name}`)).map(([n]) => n);
      if (an) for (const line of linesOfName(an, member ? dotted(word) : bare(word), 1, an.at.length - 1)) {
        const x = N.unitAt(an, line);
        if (!x || x.imports || x.kind === 'exports' || (t && ((line >= t.start && line <= t.end) || !N.callsInFile(an, x).has(t)))) continue;
        add(p, line, x, held(p, x));
      }
      // through what the file gives out, in the file itself: exports.name(…)
      if (an && !member) for (const n of out) for (const line of linesOfName(an, new RegExp(`(?<![\\w$.])(?:module\\s*\\.\\s*)?exports\\s*\\??\\.\\s*${esc(n)}(?![\\w$])(?!\\s*=(?!=))`, 'g'), 1, an.at.length - 1)) {
        const x = N.unitAt(an, line);
        if (x && !x.imports && x.kind !== 'exports' && !(t && line >= t.start && line <= t.end)) add(p, line, x, held(p, x));
      }
      // in the files that use this one, under the names it is given out by
      for (const e of users1) {
        const by = look(e.from);
        if (member && word === 'constructor') continue;
        if (member) { if (by && an) for (const x of U.callersOf(map, by, u.name, an)) for (const line of linesOfName(by, dotted(word), x.start, x.end)) add(e.from, line, x, held(e.from, x)); continue; }
        const its = (spec) => map.resolve(e.from, { spec, kind: 'require' }).includes(p);
        const uses = U.usesOf(map, look, e.from, e, p);
        for (const { unit, names, run } of uses) {
          if (run) { if (u.name === 'main') add(e.from, e.line, unit, held(e.from, unit)); continue; }
          if (!by) continue;
          for (const n of names === null ? out : out.filter((x) => names.has(x))) {
            const from = unit ? unit.start : 1; const to = unit ? unit.end : by.at.length - 1;
            // only a line that names it is listed: where none does, the line that loads the file is no call
            for (const line of uniq(linesOfName(by, bare(n), from, to).concat(linesOfName(by, dotted(n), from, to)))) {
              const x = N.unitAt(by, line);
              if (x && !x.imports) add(e.from, line, unit || x, held(e.from, unit || x));
            }
          }
        }
        // under a name of the caller's own, anywhere in it: { round: r }, M = require(…), f = M.round
        if (by && !uses.every((x) => x.run)) for (const n of out) for (const re of ownNames(by, its, n)) for (const line of linesOfName(by, re, 1, by.at.length - 1)) {
          const x = N.unitAt(by, line);
          if (x && !x.imports && x.kind !== 'exports') add(e.from, line, x, held(e.from, x));
        }
      }
    }
    // a constructor is never called by its own name: new Name(...) calls it, here and in the files that use this one
    if (u && u.name.endsWith('.constructor')) {
      const made = new RegExp(`(?<![\\w$.])new\\s+(?:[\\w$]+\\s*\\.\\s*)?${esc(u.name.slice(0, u.name.indexOf('.')))}(?![\\w$])`, 'g');
      for (const f of uniq([p, ...users1.map((e) => e.from)])) {
        const an = look(f); if (!an) continue;
        for (const line of linesOfName(an, made, 1, an.at.length - 1)) { const x = N.unitAt(an, line); if (x && !x.imports && x.kind !== 'exports') add(f, line, x, held(f, x)); }
      }
    }
    return [...found.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  };

  // Every feature whose code calls a changed shared function, each once. A caller that no feature holds names nobody, so
  // its own callers are followed until a feature holds them; through: the function that feature calls to get there
  const callingFeatures = (map, look, p, name, callers) => {
    const found = new Map(); const seen = new Set([`${p}#${name}`]);
    let next = callers.map((c) => ({ ...c, of: name, through: null }));
    // nearest first, so a feature that calls it itself is never told as reached through another function
    while (next.length) {
      const deeper = [];
      for (const c of next) {
        for (const id of c.capabilities) if (!found.has(id)) found.set(id, c.through);
        const an = !c.capabilities.length && look(c.file); const x = an && N.unitAt(an, c.line);
        if (!x || x.imports) continue;
        // a function written in what the file gives out is called by the name it is given out under
        const word = new RegExp(`(?<![\\w$])${c.of.slice(c.of.indexOf('.') + 1).replace(/\$/g, '\\$')}(?![\\w$])`);
        const units = x.kind !== 'exports' ? (x.names.length ? [x] : [])
          : [...an.exports].filter(([n, e]) => n !== null && word.test(e.raw)).map(([n]) => ({ name: n, kind: 'fn' }));
        for (const u of units) {
          if (seen.has(`${c.file}#${u.name}`)) continue;
          seen.add(`${c.file}#${u.name}`);
          for (const y of callersAt(map, look, c.file, u, an)) deeper.push({ ...y, of: u.name, through: u.name });
        }
      }
      next = deeper;
    }
    return [...caps.keys()].filter((id) => found.has(id)).map((id) => ({ id, through: found.get(id) }));
  };

  // A tool the product is proved with may be used at run time too: by code that loads or starts it, or that names it in a
  // string, as a gate that sends every test run through it does. Tests and other proving tools are left out
  const provingUsed = (p, map) => {
    const cu = unitsOf(p); if (isProse(p) || nothing(cu)) return;
    if (cu) cu.main = lookHead(p).units.some((u) => u.name === 'main');
    const nobody = () => false; const loads = new Set((users.get(p) || []).map((e) => e.from));
    followUsers(map, map === base ? lookBase : lookHead, p, cu, nobody, new Set([p]), null, true);
    for (const f of ties.files) if (!loads.has(f)) for (const [u, line] of ties.namers(lookHead(f), p)) for (const o of where(f).of(u)) rest(o, { file: p, names: null, user: f, fn: u.names[0] ? u.name : null, line, proving: true, named: true });
  };

  for (const { st: s, path: p } of changes) {
    const pl = where(p);
    if (s === 'planned') r.planned.push(p);
    if (pl.kind === 'outside') { r.outside.push(p); continue; }
    if (pl.kind === 'unclaimed') { r.unclaimed.push(p); continue; }
    if (pl.kind === 'none') { r.none.push(p); continue; }
    if (pl.kind.startsWith('proving')) { r.proving.push(p); if (pl.kind === 'proving') provingUsed(p, s === 'D' ? base : head); continue; }
    if (pl.kind === 'shared-test') { r.sharedTests.push(p); continue; }
    for (const o of pl.testOf) put(tested, o, p);
    if (pl.kind === 'test') continue;
    if (pl.kind === 'shared' && isProse(p)) {
      const words = changedWords(briefs.get(p));
      const hit = namedIn(words, s === 'D' ? base : head, where);
      for (const [o, w] of hit) put(named, o, { file: p, words: w });
      if (!hit.size) r.briefs.push(p);
      continue;
    }
    // a change of that list changes the rule: its owner is changed, and the command a row names is wired anew. New leave
    // alone does not: it is told in a part of its own, and nothing that rests on the list is named for it
    const grants = s === 'M' ? grantsOf(p, pl) : null;
    if (grants && !grants.says.length) { onlyLeave.set(p, pl.whole); continue; }
    if (grants) for (const [o, w] of grants.by) if (!pl.whole.includes(o)) put(named, o, { file: p, words: w, of: pl.whole });
    const map = s === 'D' ? base : head; const look = map === base ? lookBase : lookHead;
    const cu = unitsOf(p);
    if (nothing(cu)) { (cu.added ? r.names : r.comments).push(p); continue; }
    if (!cu && s !== 'A' && s !== 'planned' && !isProse(p)) r.whole.push(p);
    // whose the changed functions are. One the change adds, and the list at the base does not name, is the head's to claim
    const fresh = cu && at.head && at.base && !plan.has(p) ? new Set(cu.units.filter((u) => u.names.length && !lookBase(p).units.some((x) => x.name === u.name)).map((u) => u.name)) : new Set();
    const ownersOf = (u) => { const l = pl.of(u); if (!fresh.has(u.name)) return l; const h = at.head.place(p); return h.fns.length ? h.of(u) : l; };
    const mine = new Map(); let ground = pl.kind === 'shared'; const common = [];
    if (!cu || !cu.units.length) for (const o of pl.inText(look(p))) mine.set(o, new Set());
    else for (const u of cu.units) {
      if (u.kind === 'none' || u.imports) continue;
      const l = u.names.length ? ownersOf(u) : pl.whole;
      if (!l.length) { if (pl.ground) ground = true; else r.unclaimed.push(`${p} (${u.name})`); }
      if (u.names.length && (l.length > 1 || (!l.length && (pl.ground || pl.kind === 'shared')))) common.push([u, uniq(l)]);
      for (const o of l) { if (!mine.has(o)) mine.set(o, new Set()); if (u.names.length) mine.get(o).add(u.name); }
    }
    // only what the file brings in, or a loose line, changed: nobody's in particular
    if (cu && !mine.size && !ground) for (const o of pl.whole.length ? pl.whole : pl.owners) mine.set(o, new Set());
    // a helper inside a long function is a part of what calls it there: who holds such a caller is changed with it
    if (cu) for (const u of cu.reached) if (N.standsFor(u)) for (const x of N.callsInFile(cu.side.get(u), u)) {
      if (x.kind !== 'local' || N.standsFor(x) !== N.standsFor(u) || !/=>|\bfunction\b/.test(x.code) || !cu.units.some((y) => y.name === x.name)) continue;
      for (const o of ownersOf(u)) { if (!mine.has(o)) mine.set(o, new Set()); mine.get(o).add(x.name); }
    }
    if (ground) r.shared.push(p);
    for (const [u, l] of common) {
      const callers = callersAt(map, look, p, u, cu.side.get(u) || look(p));
      r.sharedCode.push({ file: p, name: u.name, heldBy: [...caps.keys()].filter((id) => l.includes(id)), features: callingFeatures(map, look, p, u.name, callers), callers });
    }
    if (ground && !common.length) {
      const callers = callersAt(map, look, p, null);
      r.sharedCode.push({ file: p, name: null, heldBy: [], features: [...caps.keys()].filter((id) => callers.some((c) => c.capabilities.includes(id))).map((id) => ({ id, through: null })), callers });
    }
    // a function the story names in the row of the file, and whose part it is
    const says = new Map(); if (plan.has(p) && look(p)) for (const u of look(p).units) for (const n of (plan.get(p).says || []).filter((x) => u.names.includes(x))) for (const o of pl.of(u)) says.set(o, uniq([...(says.get(o) || []), n]));
    for (const [o, fns] of mine) put(changed, o, { file: p, fns: [...fns], unsure: !fns.size && mine.size > 1, says: says.get(o) || (plan.has(p) ? [...fns] : []), ...(grants ? { grants: grants.says } : {}) });
    const own = (o) => mine.has(o);
    if (isProse(p)) { followUsers(map, look, p, null, own, new Set([p]), null); continue; }

    if (cu) {
      // inside the file: whose functions use the changed ones, one step; so do two helpers of one long function
      const now = new Set(cu.units.map((x) => x.name)); const hold = (u) => (N.standsFor(u) || u).name;
      const apart = (x, u) => hold(x) !== hold(u) || (x.kind === 'local' && /=>|\bfunction\b/.test(x.code)); // a value kept in a long function is no function to use
      for (const u of cu.reached) if (u.names.length && !now.has(u.name) && !u.imports) {
        const uses = [...N.callsInFile(cu.side.get(u), u)].filter((x) => now.has(x.name) && apart(x, u)).map((x) => x.name);
        if (uses.length) for (const o of ownersOf(u)) if (!own(o)) rest(o, { file: p, names: uses, user: p, fn: u.name, line: u.start });
      }
      const { before, after } = linesOf(p); const inside = (l) => (n) => l.some(([a, b]) => n >= a && n <= b);
      const sides = plan.has(p) ? [[lookHead(p), inside(cu.units.map((u) => [u.start, u.end]))]] : [[lookBase(p), inside(before)], [lookHead(p), inside(after)]];
      for (const x of ties.shares(p, sides, cu, tie(shares, own))) r.wide.add(x);
      ties.sameFile(p, cu, ownersOf, tie(sames, own));
    } else if (s !== 'D' && lookHead(p)) {
      // a new file, a file only named, or one whose changes cannot be told: all that it writes
      const all = lookHead(p).units; for (const x of ties.shares(p, [[lookHead(p), () => true]], { units: all, reached: all }, tie(shares, own))) r.wide.add(x);
    }
    if (cu) cu.main = lookHead(p) && lookHead(p).units.some((u) => u.name === 'main');
    followUsers(map, look, p, cu, own, new Set([p]), null);
    const lines = s === 'M' && S.isCompose(p) && base ? changedLines(patchesOf(repo, base.sha, head.sha, [p]).get(p)) : null;
    const settings = lines && !map.files.some((f) => S.isCompose(f) && S.standsIn(map.texts[f] || '')) ? settingsIn(base.texts[p], head.texts[p], lines) : null;
    const sv = runsIn(map, p, settings);
    const program = (x, but = () => false) => { for (const o of where(x.program).owners) if (!own(o) && !but(o)) rest(o, { file: p, names: null, user: x.program, fn: null, line: x.line, service: x.name }); };
    if (sv) r.services.push(...sv.unread.map((n) => `${p}: ${n}`));
    if (sv) for (const x of sv.found) {
      // only settings changed: the code of the service that reads them and who uses that, where all of it is told
      const l = settings && [...settings.get(x.name)].map((name) => [name, settingReaders(map, look, x.program, name)]);
      if (!l || !l.length || l.some(([, y]) => !y)) { program(x); continue; }
      for (const [name, { files, readers, edits, itself }] of l) {
        const of = { file: p, service: x.name, setting: name };
        for (const y of readers) for (const o of where(y.file).of(y.unit)) if (!own(o)) rest(o, { names: null, user: y.file, fn: y.unit.names[0] ? y.unit.name : null, line: y.line, ...of });
        for (const [f, c] of edits) followUsers(map, look, f, c, own, new Set([f]), null, null, { files, more: { ...of, by: f } });
        // beside them whoever's the program is, as a library or a file it loads by a name made at run time may read the setting
        // too, or its command hand it over; not where its own file is seen to read it. Nobody left to name is no answer
        const told = (o) => (rests.get(o) || []).some((b) => b.service === x.name && b.setting === name);
        if (!itself || ![...rests.keys()].some(told)) program(x, told);
      }
    }
  }
  // who names a changed file, or may load it, by the one search of lib/named-by.js, and is no tie above: a path a tool
  // rewrites (an alias), a page, the name of the package it stands in, a path made at run time. Each that names it as a path
  // is told; of the words that may be chance and of its folder's name, the first and how many. What may load by a name
  // made at run time is told once for the answer, with the changed files it may load
  const inString = (map, x) => { if (C.langOf(x.file) !== 'js' || map.texts[x.file] === undefined) return true; const m = (map === base ? lookBase : lookHead).mask(x.file); return !m.ok || m.code[x.index] === '\u0001'; };
  const idle = (f) => { const x = where(f); return isTest(f) || (W.isRecord(f) && !['own', 'shared'].includes(x.kind)) || x.kind === 'none' || (!x.owners.length && C.langOf(f) === 'doc') || x.kind.endsWith('test') || (x.owners.length > 0 && x.owners.every((o) => changed.has(o))); };
  const mayUse = []; const mayLoad = new Map();
  const unsure = (map, l) => {
    if (!l.length) return;
    const ask = map.files.filter((f) => !idle(f) && !onlyLeave.has(f));
    const name = W.namers(map, l, ask); const reach = W.reachers(map, map === base ? lookBase : lookHead, ask.filter((f) => map.texts[f] !== undefined)); const before = map === base ? usersBefore : users;
    for (const p of l) {
      const seen = new Set([p, ...(before.get(p) || []).map((e) => e.from), ...[rests, shares, sames].flatMap((m) => [...m.values()].flat().filter((x) => x.file === p).map((x) => x.user))]);
      const by = []; const chance = []; const near = [];
      const put = (list, f, x) => { if (!seen.has(f)) { seen.add(f); list.push({ file: f, line: x.line(), how: x.how, owners: where(f).owners }); } };
      const names = name(p).filter((x) => !seen.has(x.file) && inString(map, x)).sort((x, y) => y.whole - x.whole || y.pathed - x.pathed); const sure = (x) => x.whole || x.pathed || (isCode(x.file) && C.langOf(x.file) !== 'js');
      for (const x of names) if (sure(x)) put(by, x.file, { line: x.line, how: x.whole ? 'names it' : 'names it without its ending' });
      // the surest first: one that has a piece of the path before one of which only the folder is told
      for (const x of reach(p).may.sort((a, b) => (a.to.folder !== undefined) - (b.to.folder !== undefined))) if (!seen.has(x.from)) {
        seen.add(x.from); if (!mayLoad.has(x.from)) mayLoad.set(x.from, { file: x.from, line: x.line(), owners: where(x.from).owners, blind: x.to.folder !== undefined, paths: [] });
        mayLoad.get(x.from).paths.push(p);
      }
      for (const x of names) put(chance, x.file, { line: x.line, how: 'holds its name as a word' });
      for (const x of name.folder(p).values()) put(near, x.file, { line: x.line, how: `names its folder ${x.folder}` });
      const known = (l) => [...l.filter((x) => x.owners.length), ...l.filter((x) => !x.owners.length)];
      by.splice(0, by.length, ...known(by));
      for (const x of [chance, near].map(known)) by.push(...(every ? x : x.slice(0, 1).map((y) => ({ ...y, others: x.length - 1 }))));
      if (by.length) mayUse.push({ path: p, by });
    }
    // by the name of its package, from outside of it: once for a package
    const packOf = W.packages(map); const packs = new Map();
    for (const p of l) { const k = packOf(p); if (k && k.name) { if (!packs.has(k.dir)) packs.set(k.dir, { ...k, paths: [] }); packs.get(k.dir).paths.push(p); } }
    const held = W.find(map, [...packs.values()].map((k) => k.name), ask);
    for (const k of packs.values()) {
      const seen = new Set([...rests.values()].flat().filter((x) => k.paths.includes(x.file)).map((x) => x.user)); const by = [];
      for (const x of held.get(k.name)) if (!seen.has(x.file) && (packOf(x.file) || {}).dir !== k.dir && !/[\w-]/.test(W.textOf(map, x.file)[x.index + k.name.length] || '') && inString(map, x)) { seen.add(x.file); by.push({ file: x.file, line: W.lineIn(W.textOf(map, x.file), x.index), how: `names its package ${k.name}`, owners: where(x.file).owners }); }
      if (by.length) mayUse.push({ path: k.paths[0], ...(k.paths.length > 1 ? { paths: k.paths } : {}), package: k.name, by: [...by.filter((x) => x.owners.length), ...by.filter((x) => !x.owners.length)] });
    }
  };
  const live = changes.filter((x) => x.st !== 'planned' && !onlyLeave.has(x.path) && !['none', 'outside', 'test', 'shared-test', 'proving-test'].includes(where(x.path).kind));
  unsure(head, live.filter((x) => x.st !== 'D').map((x) => x.path)); if (base) unsure(base, live.filter((x) => x.st === 'D').map((x) => x.path));
  // a list that only gave new leave is no data either that the change writes
  const quiet = new Set([...onlyLeave.keys()].map((p) => `file ${path.posix.basename(p)}`));
  if (quiet.size) for (const [id, l] of shares) { const left = l.filter((x) => !quiet.has(x.name)); if (left.length) shares.set(id, left); else shares.delete(id); }
  const one = (id, x) => ({ id, name: caps.get(id).name, ...x });
  const order = [...caps.keys()];
  const sorted = (m, f) => [...m].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([id, v]) => one(id, f(v)));
  const wiring = changes.flatMap(({ st: s, path: p }) => {
    const kind = driverKind(p); const map = s === 'D' ? base : head;
    if (!kind || map.texts[p] === undefined || where(p).kind === 'outside') return [];
    const w = wiredBy(p, map, where);
    return [{ file: p, kind, owners: where(p).owners, ties: sorted(w.ties, (by) => ({ by })), unowned: w.unowned, several: w.several }];
  });
  const direct = new Set(changed.keys());
  // data too widely used to tie anybody: what the change writes, and apart from it what else a capability it touches uses
  const wide = ties.widely((x) => r.wide.has(x.name) || x.capabilities.some((id) => direct.has(id)))
    .map((x) => ({ name: x.name, capabilities: order.filter((id) => x.capabilities.includes(id)) }));
  const widelyShared = wide.filter((x) => r.wide.has(x.name)); const widelyUsed = wide.filter((x) => !r.wide.has(x.name));
  const written = widelyShared.map((x) => `${x.name} (${x.capabilities.length} capabilities)`);
  // edited for certain where one file of it is in the diff; what only a story or a list of files names may be changed
  const edited = (l) => l.some((x) => !plan.has(x.file));
  const row = (l) => ({ files: l.map((x) => x.file), functions: Object.fromEntries(l.filter((x) => x.fns.length).map((x) => [x.file, x.fns])), unsure: l.filter((x) => x.unsure).map((x) => x.file), ...(l.some((x) => x.grants) ? { grants: l.flatMap((x) => x.grants || []) } : {}) });
  const those = (want) => sorted(new Map([...changed].filter(([, l]) => edited(l) === want)), (l) => ({ ...row(l), ...(edited(l) && l.some((x) => plan.has(x.file)) ? { onlyNamed: l.filter((x) => plan.has(x.file)).map((x) => x.file) } : {}), ...(want ? {} : { saidBy: { id: false, names: uniq(l.flatMap((x) => x.says)) } }) })).map((x) => ({ ...x, tests: tested.get(x.id) || [] }));
  // the tests of the rule stand with the new leave, where nothing else of the rule changed
  const holders = new Set([...onlyLeave.values()].flat().filter((id) => !direct.has(id)));
  const out = {
    changed: those(true),
    ...(leave.length ? { mayRun: { leave: leave.map(({ given: _, of, ...x }) => ({ ...x, capabilities: of.map((id) => one(id, {})) })), tests: uniq([...holders].flatMap((id) => tested.get(id) || [])) } } : {}),
    ...(plan.size ? { mayBeChanged: those(false).map((x) => ({ ...x, saidBy: { ...x.saidBy, id: ids.includes(x.id) } })) } : {}),
    testsChanged: sorted(new Map([...tested].filter(([id]) => !direct.has(id) && !holders.has(id))), (files) => ({ files })),
    named: sorted(named, (by) => ({ by })),
    ...(wiring.length ? { wiring } : {}),
    shared: r.shared, sharedCode: r.sharedCode, sharedTests: r.sharedTests,
    proving: r.proving,
    restsOn: sorted(new Map([...rests].filter(([id]) => !direct.has(id))), (by) => ({ straight: by.some((x) => !x.through), by: [...by.filter((x) => !x.through), ...by.filter((x) => x.through)] })),
    sharesData: sorted(new Map([...shares].filter(([id]) => !direct.has(id) && !rests.has(id))), (by) => ({ by })),
    sameFile: sorted(new Map([...sames].filter(([id]) => !direct.has(id) && !rests.has(id) && !shares.has(id))), (by) => ({ by })),
    widelyShared,
    widelyUsed,
    capabilities: caps.size,
    atLeast: r.unclaimed.length > 0,
    notSeen: {
      unclaimed: r.unclaimed, briefsNamingNothing: r.briefs, readWhole: r.whole, services: r.services, wideData: written, mayUse, mayLoad: [...mayLoad.values()].sort((a, b) => a.blind - b.blind || (b.owners.length > 0) - (a.owners.length > 0)).map(({ blind, paths, ...x }) => ({ ...x, paths: every ? paths : paths.slice(0, 1), ...(every || paths.length < 2 ? {} : { others: paths.length - 1 }) })), unsearched: head.unread().left, tooLarge: [...lookHead.large].sort(), sharedUsers: [...r.sharedUsers].filter((f) => !r.shared.includes(f)).sort(),
      commentsOnly: r.comments, exportsOnly: r.names, documents: r.none, planned: r.planned, ambiguous, outside: r.outside,
      problems: [...new Set(Object.values(at).filter(Boolean).flatMap((x) => x.problems))],
      registers: [...new Set(Object.values(at).filter(Boolean).flatMap((x) => x.others || []))],
      notFound: NOT_FOUND, always: STANDING, measured: MEASURED,
    },
  };
  // the tests of every tier; the proving tools changed: all of them
  const tiers = new Set([...out.changed, ...(out.mayBeChanged || []), ...out.testsChanged, ...out.named, ...out.restsOn, ...out.sharesData, ...out.sameFile].map((x) => x.id).concat([...holders], leave.flatMap((x) => x.of)));
  const kinds = head.files.map((f) => [f, where(f)]).filter(([f, x]) => x.testOf.length || x.kind.endsWith('test'));
  const all = out.proving.length > 0;
  const ground = out.shared.length + out.sharedTests.length > 0;
  out.tests = { whole: all, of: kinds.length, files: kinds.filter(([, x]) => all || x.testOf.some((o) => tiers.has(o)) || (ground && x.kind === 'shared-test')).map(([f]) => f) };
  return out;
}

// The settings a change of a compose file touches, where it touches nothing else of it: Map(service -> Set of names), or
// null. before, after: its texts; lines: the changed lines of each
function settingsIn(before, after, lines) {
  const out = new Map();
  for (const [text, l] of [[before, lines.before], [after, lines.after]]) {
    const all = S.settingsOf(text);
    for (const [a, b] of l) for (let n = a; n <= b; n++) {
      if (!all.has(n)) return null;
      const x = all.get(n); if (!x) continue;
      if (!out.has(x.service)) out.set(x.service, new Set());
      if (x.name) out.get(x.service).add(x.name);
    }
  }
  return out;
}
// Names that the runtime or a library reads by itself, though no code of the product names them
const RUNTIME = /^(?:TZ|LANG|LANGUAGE|LC_\w+|PATH|HOME|USER|SHELL|TMPDIR|DEBUG|(?:NODE|NPM|UV|SSL|OTEL)_\w+|(?:\w+_)?PROXY)$/i;
// Who reads a setting by its name, among all that a program loads: { files, readers: [{ file, unit, line }], edits:
// Map(file -> what an edit of its reader would change) }. A record of settings ({ vatRate: env.TILL_VAT }) hands it on by
// that name, once. itself: whether the program's own file reads it from the settings. null in any doubt: nobody names it;
// the runtime may read it; a file is no JavaScript; or the settings are read by a name made at run time, handed on whole,
// or left to another program
function settingReaders(map, look, program, name) {
  if (RUNTIME.test(name)) return null;
  const files = new Set([program]); for (const f of files) for (const e of map.edges.get(f) || []) if (e.kind !== 'mention') files.add(e.to);
  for (const f of files) {
    if (/\.json$/.test(f)) continue;
    const an = look(f); if (!an || /\bchild_process\b|\bworker_threads\b|\bDeno\b|\bBun\b/.test(an.text)) return null;
    for (const m of an.code.matchAll(/\benv\b\s*[?!]?\s*(?:\.\s*)?\[/g)) if (!/^\s*(['"])[\w$]+\1\s*\]/.test(an.text.slice(m.index + m[0].length))) return null;
    // all the settings at once: only as a parameter or a constant called env, or taken apart by name
    for (const m of an.code.matchAll(/\bprocess\s*[?!]?\s*(?:\.\s*env\b(?!\s*[?!]?\s*[.[])|\[)|\bimport\s*\.\s*meta\s*\.\s*env\b/g)) if (!/^process\s*\.\s*env$/.test(m[0]) || !/(?:\benv\s*(?::[^=;(){}]*)?|\bconst\s*\{[^{}.]*\}\s*)=\s*$/.test(an.code.slice(Math.max(0, m.index - 400), m.index))) return null;
    for (const m of an.code.matchAll(/(?<![\w$.])env(?![\w$])/g)) if (!/^\s*[?!]?\s*[.[](?!\.)|^\s*[?]?\s*(?::|=(?!=))/.test(an.code.slice(m.index + 3))) return null;
  }
  const word = (w) => new RegExp(`(?<![\\w$])${w.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'); const readers = []; const edits = new Map(); const next = [];
  const put = (file, unit, line) => { if (!readers.some((x) => x.file === file && x.unit === unit)) readers.push({ file, unit, line: unit.names.length ? unit.start : line }); };
  for (const f of files) {
    const an = look(f); if (!an) continue;
    const at = [...an.text.matchAll(word(name))].map((m) => m.index).filter((i) => an.code[i].trim()); // not in a remark
    if (!at.length) continue;
    // as an edit of these lines would be: the same file with another name there
    let text = an.text; for (const i of [...at].reverse()) text = `${text.slice(0, i + name.length)}_${text.slice(i + name.length)}`;
    const lines = at.map((i) => N.lineAt(an, i)).map((n) => [n, n]); const cu = N.changedUnits(an, N.analyse(text), { before: lines, after: lines });
    if (!cu || (!cu.units.length && !cu.exported.size && !cu.load)) return null;
    cu.main = an.units.some((u) => u.name === 'main'); edits.set(f, cu);
    for (const i of at) {
      const line = N.lineAt(an, i); const u = N.unitAt(an, line); if (!u) return null;
      put(f, u, line); for (const x of N.readersOf(an, u)) put(f, x, line);
      const key = /(?:^|[{,])\s*([\w$]+)\s*:[^,]*$/.exec(an.code.slice(an.code.lastIndexOf('\n', i) + 1, i));
      if (key) next.push([f, u, new RegExp(`\\.\\s*${key[1].replace(/\$/g, '\\$')}(?![\\w$])|[{,]\\s*${key[1].replace(/\$/g, '\\$')}\\s*(?:[,}]|=(?!=))`)]);
    }
    // in the same file, whoever uses the one that reads it
    for (const u of an.units) if (cu.reached.some((x) => x.name === u.name)) put(f, u, u.start);
  }
  if (!readers.length) return null;
  for (const [from, by, re] of next) for (const f of files) { const an = look(f); if (an) for (const u of an.units) if (!(f === from && u === by) && !u.imports && u.kind !== 'exports' && u.code.search(re) >= 0) put(f, u, u.start); }
  // env.NAME, env['NAME'] or const { NAME } = process.env, and not where it is only set
  const an = look(program); const n = name.replace(/\$/g, '\\$'); const set = '(?!\\s*(?:\\?\\?|\\|\\||&&)?=(?!=))';
  const itself = new RegExp(`(?<![\\w$])env\\s*[?!]?\\s*\\.\\s*${n}(?![\\w$])${set}|\\{[^{}]*(?<![\\w$])${n}(?![\\w$])[^{}]*\\}\\s*=\\s*process\\s*\\.\\s*env(?![\\w$])`).test(an.code)
    || [...an.text.matchAll(new RegExp(`(?<![\\w$])env\\s*(?:\\?\\s*\\.\\s*|!\\s*)?\\[\\s*(['"])${n}\\1\\s*\\]${set}`, 'g'))].some((m) => an.code.startsWith('env', m.index));
  return { files, readers, edits, itself };
}

// The programs that run in the services a compose file declares (all of them: one fault in it stops them all) or a
// script starts again: { found: [{ name, program, line }], unread: [what could not be told] }, or null for any other file
function runsIn(map, p, only = null) {
  const composes = map.files.filter(S.isCompose);
  const text = map.texts[p] || '';
  const services = new Map(composes.flatMap((f) => [...S.servicesOf(map.texts[f] || '')]));
  let names; let line = () => 1;
  if (S.isCompose(p)) {
    const own = S.servicesOf(text);
    names = [...own.keys()].filter((n) => !only || only.has(n));
    line = (n) => own.get(n).start;
  } else if (C.langOf(p) === 'sh') {
    const st = S.startedBy(text, [...services.keys()]);
    if (!st) return null;
    if (!composes.length) return { found: [], unread: ['starts services, and there is no compose file to tell which'] };
    names = st.names.size ? [...st.names] : [...services.keys()];
  } else return null;
  const found = []; const unread = [];
  for (const n of names) {
    const s = services.get(n); const program = s.program && S.sourcesOf(s.program).find((f) => map.files.includes(f));
    if (program) found.push({ name: n, program, line: line(n) }); else unread.push(`what runs in ${n}`);
  }
  return { found, unread };
}

// ---- how capabilities rest on each other: the direct ties between their files, one step, never followed further ----
function relations(map, cmp) {
  const ties = new Map(); const ground = new Map();
  const put = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  const look = U.reader(map); const place = new Map(map.files.map((f) => [f, cmp.place(f)]));
  // whose each side is: by function where the user's functions and what they name can be told
  const sides = (from, e) => {
    const a = place.get(from); const b = place.get(e.to); const to = look(e.to);
    if (e.kind === 'mention' || !(a.fns.length || b.fns.length)) return [[a.owners, e.kind === 'mention' && b.whole.length ? b.whole : b.owners, e.line]];
    return U.usesOf(map, look, from, e, e.to).map(({ unit, names, run }) => {
      const main = run && to ? to.units.filter((u) => u.name === 'main') : [];
      const units = names && to ? [...names].flatMap((n) => N.behind(to, n)) : main;
      return [unit ? a.of(unit) : a.owners, units.length ? units.flatMap(b.of) : b.whole.length ? b.whole : b.owners, unit && unit.names.length ? unit.start : e.line];
    });
  };
  for (const [from, es] of map.edges) {
    if (isTest(from) || !place.get(from).owners.length || (W.isRecord(from) && !place.get(from).whole.length)) continue;
    for (const e of es) {
      // a command a prompt or a settings file names is a tie; a document it names is not
      if (e.kind === 'mention' && !isCode(e.to)) continue;
      const seen = new Set();
      for (const [a, b, line] of sides(from, e)) for (const o of a) {
        if (place.get(e.to).ground) put(ground, e.to, o);
        for (const p of b) if (!a.includes(p) && !seen.has(`${o}\0${p}`)) { seen.add(`${o}\0${p}`); put(ties, `${o}\0${p}`, { from, line, to: e.to, kind: e.kind }); }
      }
    }
  }
  const all = [...ties].map(([k, by]) => { const [id, on] = k.split('\0'); return { id, on, by }; });
  const widelyShared = T.ties({ head: map, look, where: (f) => place.get(f), isTest, capabilities: cmp.caps.length }).widely()
    .map((x) => ({ name: x.name, capabilities: cmp.caps.map((c) => c.id).filter((id) => x.capabilities.includes(id)) }));
  return {
    widelyShared,
    sha: map.sha, draft: cmp.draft, capabilities: cmp.caps.map((c) => ({ id: c.id, name: c.name, restsOn: all.filter((t) => t.id === c.id).map((t) => t.on), under: all.filter((t) => t.on === c.id).map((t) => t.id) })),
    ties: all,
    mutual: all.filter((t) => t.id < t.on && ties.has(`${t.on}\0${t.id}`)).map((t) => [t.id, t.on]),
    shared: [...ground].map(([file, ids]) => ({ file, capabilities: [...new Set(ids)] })).sort((x, y) => y.capabilities.length - x.capabilities.length || (x.file < y.file ? -1 : x.file > y.file ? 1 : 0)),
  };
}

// ---- the commands (map.js) ----

const NONE = (why) => `This product has no list of capabilities: ${why}.\nNothing can be said about what a change touches; this is not "nothing affected". `
  + `Name what the product does under "capabilities" in ${F.REGISTER}, or in the project's .delivery/capabilities.json beside the page (the skill /delivery:map says how).\n`;
const few = (l, n, all) => (all || l.length <= n ? l.join(', ') : `${l.slice(0, n).join(', ')} and ${l.length - n} more (--all)`);

// o: the options of map.js; paths: canonical paths and planned ones, when no diff is asked
function main(o, repo, write, { storyPaths, readText, cwd = process.cwd(), env = process.env }) {
  const load = (ref, more = {}) => {
    try { C.resolveCommit(repo, ref); } catch (err) {
      let shallow = false; try { shallow = String(C.git(repo, ['rev-parse', '--is-shallow-repository'])).trim() === 'true'; } catch (e) { throw new Error(`${repo} is no git repository that can be read`); }
      throw new Error(`there is no commit ${ref} here${shallow ? '; this copy holds only a part of the history (a shallow clone): git fetch --unshallow brings the rest' : ''}`);
    }
    return C.buildMap(repo, ref, { tsSources: true, ...more });
  };
  const say = (x) => (o.json ? `${JSON.stringify(x)}\n` : null);
  let outside = null; let notRead = '';
  const registerAt = (map) => {
    const r = outside || readRegister(map);
    if (r.missing) return { missing: r.missing, broken: r.broken };
    const cmp = compile(r); cmp.problems.push(...(r.problems || []));
    return { ...cmp, where: r.where, others: r.others || [] };
  };
  try {
    if (o.register) {
      outside = parseRegister(readText(o.register), o.register);
      const why = outside.reg && projectForm(outside.reg, o.register);
      if (why) { write(say({ error: 'project-form', why }) || `map.js: refused: ${why}\n`); return 1; }
    }
    const head = load(o.diff ? o.diff[1] || o.at : o.at);
    // a head somebody named for a diff is a commit of their choice, not where the folder happens to stand
    const off = o.diff && o.diff[1] ? null : offMain(repo, head.sha); const field = off ? { offMain: off } : {};
    let changes = []; let base = null;
    if (o.diff) base = load(o.diff[0], { near: (sha) => { changes = changesOf(repo, sha, head.sha); return { map: head, changed: new Set(changes.map((x) => x.path)) }; } });
    // the product's own list comes first, at either commit; the project's beside the page is for a product with none
    if (!o.register) {
      const P = require('./capability-project.js');
      const project = P.find({ cwd, env, project: o.project });
      const own = [head, base].filter(Boolean).map(readRegister);
      if (project && own.some((r) => !r.missing)) notRead = `; the project's ${P.LIST} is not read: the product's own list comes first`;
      else if (project && !own[0].broken) outside = P.read(project, repo);
      else if (o.project && own.every((r) => r.missing && !r.broken)) outside = { missing: `${own[0].missing}, and the project named has no ${P.LIST}` };
    }
    const h = registerAt(head); const b = base ? registerAt(base) : null;
    if (h.broken || (h.missing && (!b || b.missing))) { write(say({ sha: head.sha, error: 'no-capabilities', why: h.missing, ...(h.broken ? { broken: true } : {}), ...field }) || `map.js: refused: ${NONE(h.missing)}${offMainText(off)}`); return 1; }
    h.offMain = off;

    if (o.cmd !== 'impact') h.where += notRead;
    if (o.cmd === 'capabilities') {
      const s = { ...survey(head, h), ...(outside && outside.rowsWithoutEntry ? { rowsWithoutEntry: outside.rowsWithoutEntry } : {}), unnamed: require('./capability-retire.js').unnamed(head, h), tooLarge: [...U.reader(head).large].sort() };
      let since = null;
      // --since: the list of that commit, which this one may not outgrow. A shallow copy may not hold it: said, not assumed
      if (o.since) { try { const r = readRegister(load(o.since)); if (!r.missing) since = compile(r); } catch (err) { s.notCompared = err.message; } }
      const code = outside ? null : unownedCheck(head, h, since);
      if (code) s.code = code;
      // said with the check of such a list, and fails nothing
      if (code && o.check) s.calledWhole = calledWhole(head, h);
      const bad = s.unclaimed.length + s.dead.length + s.problems.length + (code ? code.wrong.length : 0) > 0;
      write(say({ register: h.where, ...field, ...s, ok: !bad }) || surveyText(s, h, o.all));
      return o.check && bad ? 1 : 0;
    }
    if (o.cmd === 'retire') {
      const R = require('./capability-retire.js');
      const r = R.retire(head, h, o.paths[0], { register: outside ? null : readRegister(head).path });
      if (r.error) { write(say(r) || `map.js: refused: ${r.error}\n`); return 1; }
      write(say({ register: h.where, ...field, ...r, always: STANDING }) || R.text(r, { list: listLine(h), all: o.all, few, always: STANDING }));
      return 0;
    }
    if (o.cmd === 'relations') { const r = relations(head, h); write(say({ register: h.where, ...field, ...r }) || relationsText(r, h, o.all)); return 0; }

    const ambiguous = [];
    const listed = new Set(changes.map((x) => x.path));
    let asked = o.paths.map((p) => ({ path: p, says: [] })); let ids = [];
    if (o.story) { const text = readText(o.story); asked = asked.concat(storyRows(text, storyPaths(text))); ids = idsIn(text, [h, b].filter((x) => x && x.caps).flatMap((x) => x.caps.map((c) => c.id))); }
    const paths = asked.map((x) => x.path);
    for (const { path: named, says } of asked) {
      // "file.js#fn, other" names functions of it, unless a file is called so
      const cut = named.indexOf('#'); const some = cut > 0 && !head.files.includes(named);
      const p = some ? named.slice(0, cut) : named; const fns = some ? named.slice(cut + 1).split(',').map((x) => x.trim()).filter(Boolean) : [];
      const c = F.canonicalPath(head, p);
      if (c && c.ambiguous) { ambiguous.push({ path: p, candidates: c.ambiguous }); continue; }
      const one = c ? { st: 'named', path: c.path } : { st: 'planned', path: path.posix.normalize(p).replace(/^\.\//, '') };
      if (!listed.has(one.path)) { listed.add(one.path); changes.push({ ...one, fns, says }); continue; }
      // the same file in two rows: all that either names, or all of it where one names no function
      const same = changes.find((x) => x.path === one.path); if (same.fns) { same.fns = same.fns.length && fns.length ? [...same.fns, ...fns] : []; same.says = [...same.says, ...says]; }
    }
    if (!base && !paths.length) { write('map.js: impact needs paths, --diff or --story\n'); return 2; }
    const at = { head: h.missing ? null : h, base: b && !b.missing ? b : null };
    const r = impact({ repo, head, base, changes, at, ambiguous, every: o.all, ids });
    const from = !base || outside ? (h.where || b.where) : at.base && at.head ? `${b.where}, and for what the change adds at ${head.sha}` : at.base ? `${b.where}; the head has none (${h.missing})` : `${h.where}; ${b.broken ? `the base's is malformed: ${b.missing}` : 'the base has none'}`;
    const full = { sha: head.sha, base: base ? base.sha : null, register: from + notRead, ...field, draft: (at.head || at.base).draft, files: changes.length, ...(r.mayBeChanged ? { basis: `${o.story ? 'a story' : 'a list of files'}, which names files and not lines` } : {}), ...r };
    write(say(full) || impactText(full, o.all));
    return 0;
  } catch (err) { write(`map.js: refused: ${err.message}\n`); return 1; }
}

// The rows of a story's table of files: { path, says: the names in the words beside it }. A name in a part of the
// sentence that says it stays, or that it only uses the other, is no name of what will change
const KEPT = /\b(?:stays?|stay(?:ing)?|unchanged|untouched|as it is|as they are|not chang\w*|never chang\w*|rests? on|reads?|calls?|uses?)\b/i;
function storyRows(text, paths) {
  return paths.map((p) => {
    const said = text.split('\n').filter((l) => l.startsWith('|') && l.includes(`\`${p}\``)).map((l) => l.slice(l.indexOf(`\`${p}\``) + p.length + 2)).join(' ; ');
    const parts = said.split(/[;:|]|\.\s|,\s/).filter((x) => !KEPT.test(x));
    return { path: p, says: uniq(parts.flatMap((x) => [...x.matchAll(/`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)(?:\(\))?`/g)].map((m) => m[1]))) };
  });
}
// the capabilities a story names by id, in a line "capabilities: a, b" at its head or as cap=<id>, the mark of the product
// map. A bare id in the text is none: the older features have ids too, and some are the same words
function idsIn(text, all) {
  const head = /^capabilit(?:y|ies):[ \t]*(.*(?:\n[ \t]*-[ \t].*)*)/m.exec(text); const words = new Set(head ? head[1].match(/[\w-]+/g) : []);
  for (const m of text.matchAll(/\bcap=([\w+-]+)/g)) for (const id of m[1].split('+')) words.add(id);
  return uniq(all).filter((id) => words.has(id));
}

// data too widely used to tie anybody, a line for each name
const widelyLines = (l, all, pad) => l.map((x) => `${pad}${x.name}: used by ${x.capabilities.length} capabilities${all ? `: ${x.capabilities.join(', ')}` : ' (--all names them)'}\n`).join('');
// of a change: what it writes, line by line; the rest in one closing line, which says no more than that no write of it was
// found in what was looked at. only: a story or a list of files, where that is the files named
function widelyOfChange(written, used, only, all) {
  if (!written.length && !used.length) return '';
  const k = used.length;
  const rest = k ? `   ${written.length ? `and ${k} more` : k} that the ${only ? 'capabilities which may be changed' : 'changed capabilities'} use; no write of ${k === 1 ? 'it' : 'them'} was found in ${only ? 'the files named' : 'what changed'}${all ? `:\n${widelyLines(used, all, '      ')}` : ` (--all lists ${k === 1 ? 'it' : 'them'})\n`}` : '';
  return `Widely shared data, which ties nobody and is in no count above (${written.length} written by ${only ? 'the files named' : 'the change'})\n${widelyLines(written, all, '   ')}${rest}`;
}

const listLine = (x) => `List: ${x.register || x.where}${x.draft ? `\nThe list is a DRAFT: ${x.draft}` : ''}\n${offMainText(x.offMain)}`;

function surveyText(s, h, all) {
  let t = `What the product does at ${s.sha}: ${s.capabilities.length} capabilities\n${listLine(h)}`;
  let area = null;
  for (const c of s.capabilities) {
    if (c.area !== area) { area = c.area; t += `${area || 'no area'}\n`; }
    t += `  ${c.id}: ${c.name}\n      ${c.files.length ? `${c.files.length} file${c.files.length === 1 ? '' : 's'}` : 'no file of its own'}, ${c.tests.length ? `${c.tests.length} test file${c.tests.length === 1 ? '' : 's'}` : 'NO TEST'}${c.otherTests.length ? `; ${c.otherTests.length} test file${c.otherTests.length === 1 ? '' : 's'} not listed here also use${c.otherTests.length === 1 ? 's' : ''} its files` : ''}\n`;
    if (all) for (const [k, l] of [['files', c.files], ['tests', c.tests], ['not listed', c.otherTests]]) if (l.length) t += `      ${k}: ${l.join(', ')}\n`;
  }
  const part = (title, l, f = (x) => x) => { t += `${title} (${l.length})${l.length ? ':' : ''}\n${l.map((x) => `  ${f(x)}\n`).join('')}`; };
  // the count is of the names, also where only the first of them are printed
  const brief = (title, l) => { t += `${title} (${l.length}):\n  ${all ? l.join('\n  ') : few(l, 8, all)}\n`; };
  // each line says what to do, as the one for a function does
  part('Files nobody claims', s.unclaimed, (f) => `${f}: claim it for a capability`);
  part('Patterns that match nothing', s.dead, (d) => `${d.who}: ${d.pattern}`);
  part('Listed tests that use none of their capability\'s files', s.capabilities.flatMap((c) => c.idleTests.map((x) => `${c.id}: ${x}`)));
  part('Files of several capabilities', s.several, (x) => `${x.file}: ${x.capabilities.join(', ')}`);
  if (s.problems.length) part('Wrong in the list itself', s.problems);
  if (s.code) {
    part('Wrong in the list of code no entry names', s.code.wrong);
    t += `Code no entry names, listed: ${s.code.listed} (the list only shrinks)\n`;
    if (s.code.nowhere.length) brief('Runs nowhere: neither claimed nor lost', s.code.nowhere);
  }
  if (s.calledWhole && s.calledWhole.length) brief('Claimed whole by one entry and called by another (fails nothing)', s.calledWhole);
  if (s.notCompared) t += `The list was not compared with an earlier one: ${s.notCompared}\n`;
  // told, not failed: a row may be planned, or its code may be in another repository
  if (s.rowsWithoutEntry) part('Rows of the page with no entry in the list', s.rowsWithoutEntry, (x) => `line ${x.line}: ${x.feature} (${x.items.length ? `items: ${x.items.join(', ')}` : 'no item: tie it with cap=<id> in the row\'s comment'})`);
  const cut = (l) => (all || l.length <= 12 ? l : [...l.slice(0, 12), `and ${l.length - 12} more (--all)`]);
  const L = require('./capability-retire.js');
  t += `For information, today nothing we can read names it or its folder (${L.limits(s.unnamed, few, all)})\n  ${L.STILL}\n  files (${s.unnamed.files.length})${s.unnamed.files.length ? ':' : ''}\n${cut(s.unnamed.files).map((x) => `    ${x}\n`).join('')}`;
  t += `  exported functions (${s.unnamed.functions.length})${s.unnamed.functions.length ? ':' : ''}\n${cut(s.unnamed.functions.map((x) => `${x.file}:${x.line} ${x.name}`)).map((x) => `    ${x}\n`).join('')}`;
  t += `  no user found, but it or its folder is named, or it may be loaded: check each before deleting (${s.unnamed.check.length})${s.unnamed.check.length ? ':' : ''}\n${cut(s.unnamed.check.map((x) => `${x.file} <- ${few(x.by.map(L.told), all ? x.by.length : 1, all)}`)).map((x) => `    ${x}\n`).join('')}`;
  t += `  not seen: ${STANDING}\n`;
  if (s.tooLarge.length) t += `Too large to read by function, taken whole (${s.tooLarge.length}): ${few(s.tooLarge, 8, all)}\n`;
  if (h.others.length) t += `Not read: ${h.others.join(', ')}\n`;
  t += `Files: ${Object.entries(s.counts).map(([k, n]) => `${n} ${k}`).join(', ')}\n`;
  return t;
}

const tie = (b) => (b.setting ? `${b.file}: the setting ${b.setting} of the service ${b.service} is read by ${b.by ? `${b.by}, used by ` : ''}${at(b.user, b.line, b.fn)}` : b.service ? `${b.file}: the service ${b.service} runs ${b.user}`
  : `${b.file}${b.names ? ` (${few(b.names, 4)})` : ' (whole file)'} <- ${b.user}:${b.line}${b.fn ? ` (${b.fn})` : ''}${b.through ? `; it uses ${b.through}` : ''}${b.proving ? '; a proving tool, used at run time' : ''}`);
const at = (file, line, fn) => `${file}:${line}${fn ? ` (${fn})` : ''}`;
const shared = (b) => `${b.name}: ${at(b.file, b.line, b.fn)} writes, ${at(b.user, b.userLine, b.userFn)} reads${b.through ? ` by ${b.through}` : ''}`;
const WHY = { runs: 'runs', serves: 'also serves', starts: 'starts the program with', then: 'is run before' };
const beside = (b) => `${at(b.file, b.line, b.fn)} ${WHY[b.why]} ${at(b.user, b.userLine, b.userFn)}`;
function impactText(r, all) {
  const n = r.changed.length; const may = r.mayBeChanged || []; const plan = Boolean(r.mayBeChanged); const only = plan && !r.base;
  const many = `${r.files} file${r.files === 1 ? '' : 's'}`; const least = r.atLeast ? 'at least ' : '';
  let t = plan ? `Impact by capability at ${r.sha}${r.base ? ` against ${r.base}` : ''}, of ${r.basis}: ${only ? '' : `${least}${n} of ${r.capabilities} capabilities changed, `}${only ? least : ''}${may.length}${only ? ` of ${r.capabilities} capabilities` : ' more'} may be changed, at most ${r.restsOn.length + r.sharesData.length} more use one of these files or share data with it, by ${many}\n${listLine(r)}`
    : `Impact by capability at ${r.sha}${r.base ? ` against ${r.base}` : ''}: ${least}${n} of ${r.capabilities} capabilities changed, ${r.restsOn.length} more may rest on it, ${r.sharesData.length} more share data with it, by ${many}\n${listLine(r)}`;
  const tier = (title, l, each) => { t += `${title} (${l.length})${l.length ? '' : ': none'}\n`; for (const x of l) t += each(x); };
  const cap = (x, lines) => `   ${x.id}: ${x.name}\n${lines.map((y) => `      ${y}\n`).join('')}`;
  const cut = (l, k) => (all || l.length <= k ? l : [...l.slice(0, k), `and ${l.length - k} more (--all)`]);
  const file = (x, f) => `${f}${x.onlyNamed && x.onlyNamed.includes(f) ? ' (named, not in the diff)' : ''}${x.functions[f] ? ` (${few(x.functions[f], 4, all)})` : x.unsure.includes(f) ? (x.saidBy ? ' (a file of several, not told whose part will change)' : ' (a file of several, not told whose part changed)') : ''}`;
  const parts = (x) => cap(x, [...(x.saidBy && x.saidBy.id ? ['the story names it by its id'] : []), ...(x.saidBy && x.saidBy.names.length ? [`named there: ${few(x.saidBy.names, 6, all)}`] : []), ...cut(x.files.map((f) => file(x, f)), 6), ...(x.grants ? cut(x.grants.map((g) => `what a role may run changed: ${g}`), 6) : []), ...(x.tests.length ? [`and its tests: ${few(x.tests, 6, all)}`] : [])]);
  const word = only ? 'named' : 'changed';
  if (!only) { t += 'CERTAIN: what the change itself edits. "Changed" says that its own code was edited, whether that was meant for it or not, and not that it behaves differently\n'; tier('1. Changed', r.changed, parts); }
  if (r.mayRun) {
    t += `What a role may run: new leave, for a command this change makes (${r.mayRun.leave.length})\n`;
    for (const x of r.mayRun.leave) t += `   ${x.program} ${x.subs.join(', ')}${x.conditions.length ? ` (with ${x.conditions.join(', ')})` : ''}, for ${x.groups.join(' and ')}: ${x.capabilities.length ? x.capabilities.map((c) => `${c.id} (${c.name})`).join(', ') : 'a program no capability claims'}\n      ${x.file}\n`;
    if (r.mayRun.tests.length) t += `   and the tests of the rule: ${few(r.mayRun.tests, 6, all)}\n`;
  }
  if (plan) {
    const said = may.filter((x) => x.saidBy.id || x.saidBy.names.length); const rest = may.filter((x) => !said.includes(x));
    t += 'NOT CERTAIN: a plan names files, not lines, so which part of a file will change is not known. Each capability with a part in one of these files is listed; once there is a change, --diff says which it was\n';
    if (said.length) tier(`1${only ? '' : 'a'}. May be changed, and named there by its id or by a function of its part`, said, parts);
    tier(`1${said.length ? only ? 'a' : 'b' : only ? '' : 'a'}. May be changed: it has a part in one of these files`, rest, parts);
  }
  tier(`2. Only its tests ${only ? 'are ' : ''}${word}`, r.testsChanged, (x) => cap(x, [few(x.files, 6, all)]));
  tier('3. Named by the changed words of a shared brief, or by a changed row of what a role may run', r.named, (x) => cap(x, x.by.map((b) => `${b.file}${b.of ? ` (what a role may run, of ${b.of.join(', ')})` : ''}: ${b.words.join(', ')}`)));
  // above eight callers only their number: a list that long is not read, and --all gives it
  const calling = (x) => (x.features.length ? `      features whose code calls it: ${x.features.map((f) => `${f.id}${f.through ? ` (through ${f.through})` : ''}`).join(', ')}\n` : '');
  const called = (x) => `   ${x.file}${x.name ? ` (${x.name})` : ''}, ${x.heldBy.length ? `held by ${x.heldBy.length} capabilities: ${few(x.heldBy, 8, all)}` : 'shared ground'}\n${calling(x)}${!x.callers.length ? '      no caller found\n'
    : !all && x.callers.length > 8 ? `      ${x.callers.length} callers; --all prints every one\n` : x.callers.map((c) => `      ${at(c.file, c.line, c.fn)}${c.capabilities.length ? ` [${c.capabilities.join(', ')}]` : ''}\n`).join('')}`;
  tier(`4. Shared code ${word}, these call it`, [...r.sharedCode, ...r.sharedTests], (x) => (typeof x === 'string' ? `   ${x}\n` : called(x)));
  tier(`5. The proving tools ${word}`, r.proving, (x) => `   ${x}\n`);
  if (r.wiring) t += wiringText(r.wiring, all);
  t += plan ? 'AT MOST: it uses some part of a file above and may behave differently if that part is the one that changes. Counted by whole files, so more is named here than a change will touch\n'
    : 'POSSIBLE: not edited, but it uses what changed and may behave differently; read each\n';
  tier('6. Uses it, one step', r.restsOn.filter((x) => x.straight), (x) => cap(x, cut(x.by.map(tie), 3)));
  tier('7. Uses it through shared ground, not followed further', r.restsOn.filter((x) => !x.straight), (x) => cap(x, cut(x.by.map(tie), 3)));
  tier('8. Shares data with it, no call between them', r.sharesData, (x) => cap(x, cut(x.by.map(shared), 3)));
  t += 'NO ANSWER: in no count above. It only stands in a file with what changed; nothing says that it is affected\n';
  tier('9. In the same file, no tie found', r.sameFile, (x) => cap(x, cut(x.by.map(beside), 3)));
  t += widelyOfChange(r.widelyShared, r.widelyUsed, only, all);
  t += `Tests of all these: ${r.tests.whole ? `the whole suite (${r.tests.of} test files), as the proving tools ${only ? 'are named' : 'changed'}` : `${r.tests.files.length} of ${r.tests.of} test files`}\n`;
  const s = r.notSeen;
  t += '10. Not seen\n';
  const line = (what, l) => { t += `   ${what}: ${l.length}${l.length ? ` (${few(l, 8, all)})` : ''}\n`; };
  line('files nobody claims', s.unclaimed);
  line('changed shared briefs that name no command, so what they change is not known', s.briefsNamingNothing);
  line('files whose changed functions cannot be told, taken whole', s.readWhole);
  line('what runs in the services a changed file declares or starts', s.services);
  // where there is such data, it has its own lines above
  if (!s.wideData.length) line('data the change writes that too many capabilities name to tell who reads it', s.wideData);
  line('shared files that use what changed, followed one step', s.sharedUsers);
  line('files where only comments or layout changed', s.commentsOnly);
  line('files whose exports only gained names, which by itself changes no capability', s.exportsOnly);
  line('files that cannot be searched for a name', s.unsearched);
  const says = (x) => `${x.file}:${x.line}${x.owners.length ? ` of ${few(x.owners, 3, all)}` : ''} ${x.how}${x.others ? `, and so do ${x.others} more` : ''}`;
  t += `   names it or may load it; not told whether it uses it (tests and documents left out): ${new Set(s.mayUse.flatMap((m) => m.paths || [m.path])).size} of the changed files\n${cut(s.mayUse.map((m) => `${m.path}${m.paths ? ` and ${m.paths.length - 1} more of its package` : ''} <- ${few(m.by.map(says), 5, all)}`), 12).map((x) => `      ${x}\n`).join('')}`;
  line('may load a changed file by a name made at run time, not told whether it does', s.mayLoad.map((x) => `${x.file}:${x.line}${x.owners.length ? ` of ${few(x.owners, 3, all)}` : ''} -> ${x.paths.join(' or ')}${x.others ? ` or ${x.others} more` : ''}`));
  line('files too large to read by function, taken whole', s.tooLarge);
  line('documents and version files, which belong to no capability', s.documents);
  line('planned files, not in the commit', s.planned);
  line('paths that fit several files', s.ambiguous.map((a) => `${a.path}: ${a.candidates.join(' or ')}`));
  line('files outside what the list accounts for', s.outside);
  if (s.problems.length) line('wrong in the list itself', s.problems);
  if (s.registers.length) line('other registers in this repository, not read', s.registers);
  if (plan) t += '   an answer for a plan was not measured: what follows is of merges, by their changed lines\n';
  t += [s.notFound, s.always, ...s.measured].map((x) => `   ${x}\n`).join('');
  return t;
}

// What the two gates print of the answer by capability (a story being made ready, the push check):
// what the change edits or may edit, and the shared code. The uses-it tiers are left out: they are
// guesses, and printed at a gate they read as findings. It informs and never stops a gate, so every
// refusal or fault of the map becomes a line that says there is no answer.
function gateLines(args, { cwd, env } = {}) {
  let out = ''; let r = null; let why = '';
  try {
    require('../map.js').main(['impact', '--by-capability', '--json', ...args], { write: (s) => { out += s; }, cwd, env });
    r = JSON.parse(out);
    why = r.error ? r.why || r.error : '';
  } catch (err) { why = out.trim() || err.message; }
  if (why) return [`Map: no answer (${String(why).split('\n')[0].replace(/^map\.js: (refused: )?/, '')}). Nothing is stopped by this`];
  // "none" says that every file was looked at and touches nothing: a file the map cannot judge is named instead
  const unjudged = [
    ...r.notSeen.ambiguous.map((x) => `${x.path} (fits several files: ${few(x.candidates, 3)})`),
    ...r.notSeen.unclaimed.map((x) => `${x} (no feature claims it)`),
    ...r.notSeen.outside.map((x) => `${x} (outside what the list accounts for)`),
    ...r.notSeen.briefsNamingNothing.map((x) => `${x} (a shared brief: its changed words name no command, so what it changes is not known)`),
  ];
  const caps = (title, l) => [`Map: ${title} (${l.length})${l.length ? '' : `: ${nothing}`}`, ...l.slice(0, 12).map((x) => `  ${x.id}: ${x.name}`), ...(l.length > 12 ? [`  and ${l.length - 12} more`] : [])];
  // a story is a plan also where none of its files could be judged
  const plan = Boolean(r.mayBeChanged) || args.includes('--story');
  const shared = [...r.shared, ...r.sharedTests];
  // what a brief's or a role row's changed words name is not edited, and "none" beside it would say nothing is touched
  const edited = new Set([...r.changed, ...(r.mayBeChanged || [])].map((x) => x.id));
  const worded = r.named.filter((x) => !edited.has(x.id));
  const nothing = unjudged.length || worded.length ? 'cannot tell' : 'none';
  const planned = (plan && r.notSeen.planned) || [];
  return [
    ...(r.changed.length || !plan ? caps('changed', r.changed) : []),
    ...(plan ? caps('may be changed, not certain', r.mayBeChanged || []) : []),
    `Map: shared code ${plan ? 'named' : 'changed'} (${shared.length}): ${shared.length ? few(shared, 8) : nothing}`,
    ...(worded.length ? caps('named by the changed words of a brief or a role row, not edited', worded) : []),
    ...(planned.length ? [`Map: not in the commit yet, so not in this answer: ${few(planned, 8)}`] : []),
    ...(unjudged.length ? [`Map: not judged (${unjudged.length}): ${few(unjudged, 8)}`] : []),
  ];
}

// the line's words about the name, where the line is a paragraph
function around(text, word) {
  if (text.length <= 160) return text;
  const from = Math.max(0, text.indexOf(word) - 70);
  return `${from ? '...' : ''}${text.slice(from, from + 150)}${from + 150 < text.length ? '...' : ''}`;
}
function wiringText(l, all) {
  let t = `Role, skill, agent and hook files asked about (${l.length}): the capabilities whose scripts each names, by the words of its text; a name is no proof that it runs it\n`;
  for (const w of l) {
    t += `   ${w.file}, ${w.kind}: ${w.owners.length ? `owned by ${w.owners.join(', ')}` : 'no capability owns it'}\n`;
    if (!w.ties.length && !w.unowned.length && !w.several.length) t += '      it names no script of this product\n';
    for (const x of w.ties) {
      t += `      ${x.id}: ${x.name}\n`;
      for (const b of all ? x.by : x.by.slice(0, 1)) t += `         line ${b.line} names ${b.names}${b.part ? ', of which it owns only some functions' : ''}: ${around(b.text, b.word)}\n`;
      if (!all && x.by.length > 1) t += `         and ${x.by.length - 1} more (--all)\n`;
    }
    if (w.unowned.length) t += `      names no capability owns: ${few(uniq(w.unowned.map((u) => `${u.names} (line ${u.line})`)), 8, all)}\n`;
    if (w.several.length) t += `      names that fit several files, so ties nobody: ${few(uniq(w.several.map((u) => `${u.names} (line ${u.line})`)), 8, all)}\n`;
  }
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
  if (r.widelyShared.length) t += `Widely shared data, which ties nobody (${r.widelyShared.length})\n${widelyLines(r.widelyShared, all, '   ')}`;
  t += `Not seen: ${STANDING}\n`;
  return t;
}

module.exports = { main, readRegister, compile, survey, impact, relations, isTest, offMain, offMainText, gateLines };
