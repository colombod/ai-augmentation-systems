// scripts/lib/never-runs.js — the changed files of a plugin that no installed copy of it ever uses: its evaluations
// and its test files. Such a change needs no higher version (lib/version-gate.js), no doc-impact line
// (lib/doc-impact.js) and no check of a feature it does not reach (lib/feature-checks.js).
//
// A wrong "never uses" is a change that never reaches the people who installed the plugin, and nothing says so; a
// wrong "uses" costs one version number. So the rule reads words, not code, and is wide on purpose. Every file in the
// repository, of any plugin and any type, is a possible user, read whole at the change, at the base as it stands and
// where the change started. A listed file counts as used when one of them:
//   - has the name of the evaluations folder in it, for any reason, a comment too: then every evaluation is used;
//   - names the test file, with or without its extension;
//   - can load test files without naming them: a pattern, a name made at run time, or a listing of its own folder;
//   - is a symbolic link, or a file that cannot be read as text: what it leads to or loads is not worked out.
// A used file is then a possible user itself. The answer gives the file and line, so that whoever wrote the word knows
// why a version is asked for. This file must not write that folder's name either.
//
// Not users: the documents people read, the records of the team and of CI, and the test runner with its run from an
// installed copy and that run's skip list, which list and name test files only to run them. What an agent follows (skills, commands, agents, roles, templates) is a user.
// The changed files come from git with a rename as a removal and an addition: GitHub's own list names a moved file
// by its new path only, and gh shows at most 100.
const { spawnSync } = require('child_process');
const C = require('./codemap.js');

const PLUGIN = /^((?:.*\/)?plugins\/[^/]+)\/(.+)$/;
// inside a plugin: the evaluations, and the test files its suite finds. scripts/testing/ is not here: its runner is
// used by the review of any product.
const EVALUATION = /^eval[s]\//;
const LIST = [EVALUATION, /^(?:scripts|hooks\/scripts)\/(?:[^/]+\/)*[^/]+\.test\.js$/];
// told apart by place, inside a plugin or at the top of the repository: a Markdown file anywhere else is an instruction
const NOT_A_USER = /^\.(?:delivery|superpowers|beads|github)\/|^docs\/.*\.(?:md|txt|html|svg)$|^[^/]+\.(?:md|txt)$|^(?:LICENSE|NOTICE)$|^scripts\/testing\/(?:run-tests\.js|installed-copy\.js|installed-skips\.json)$/;
const MEDIA = /\.(?:png|jpe?g|gif|ico|webp|pdf|woff2?|ttf|otf|mp3|mp4)$/i;

const split = (p) => { const m = PLUGIN.exec(String(p || '')); return m ? { dir: m[1], rel: m[2] } : null; };
const onList = (p) => { const s = split(p); return Boolean(s) && LIST.some((re) => re.test(s.rel)); };
const isUser = (p) => !onList(p) && !NOT_A_USER.test((split(p) || { rel: p }).rel);
const stemOf = (p) => p.split('/').pop().replace(/\.js$/, '').toLowerCase();

// The lines git is asked for: every line one of the patterns below could match
const LINES = '(^|[^a-z])eval[s]|\\.test|readdir|opendir|glob|__dirname|__filename|import\\.meta|plugin_root|(require|import)[[:space:]]*\\(|(js|scripts|hooks|root[}"]*)/?\\*|\\*\\.[cm]?js';
const FOLDER = /(?:^|[^a-z])eval[s]/i;
// `a.test`, `a.test.js`; not the method call `re.test(x)` nor a regular expression's `\.test\.js`
const TEST_NAME = /([a-z0-9_.-]*)\.test(\.[cm]?js(?![a-z0-9_])|(?![a-z0-9_(\\]))/gi;
// `!name.endsWith('.test.js')` leaves test files out
const LEFT_OUT = /!\s*[\w$.]+\.endsWith\(\s*["'`]$/;
const JS_PATTERN = /\*\.[cm]?js|(?:scripts|hooks|root[}"]*)\/\*/i;
const HERE = /__dirname|__filename|import\.meta|plugin_root/i;
const LISTING = /(?:readdir|opendir|glob)(?:sync)?\s*\((.*)/i;
const LOADS = /(?:require|import)\s*\(/;
// a load of what is not one plain string; `require(${...})` is the text of a program being written
const LOADS_ANY = /(?:require|import)\s*\(\s*(?:[^\s"'$)]|["'][^"']*["']\s*\+)/;

function git(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 20000, maxBuffer: 1 << 28, env: { ...process.env, LC_ALL: 'C' } });
  // git grep answers 1 when nothing matches
  if (r.error || (r.status !== 0 && !(args[0] === 'grep' && r.status === 1 && !r.stderr))) throw new Error(`git ${args[0]} failed: ${(r.error && r.error.code) || String(r.stderr).trim().split('\n')[0]}`);
  return r.stdout;
}
const GREP = ['grep', '--no-color', '--no-column', '--no-recurse-submodules', '--full-name', '-z', '-E'];

// path -> [{ at: 'file:line', text }], every line of the commit that LINES matches, whatever the file's size or type
function linesOf(dir, sha) {
  const out = new Map();
  for (const m of git(dir, [...GREP, '-a', '-i', '-n', '-e', LINES, sha, '--', ':/']).matchAll(/([^\0]*)\0(\d+)[\0:]([^\n]*)(?:\n|$)/g)) {
    const file = m[1].slice(sha.length + 1);
    if (!out.has(file)) out.set(file, []);
    out.get(file).push({ at: `${file}:${m[2]}`, text: m[3] });
  }
  return out;
}

// The first line of a file that lists a folder of its own plugin, which may hold test files, or null
function listsItself(lines, noTestsIn) {
  const listings = lines.filter((l) => LISTING.test(l.text));
  if (!listings.length || !lines.some((l) => HERE.test(l.text))) return null;
  const roots = lines.filter((l) => HERE.test(l.text)).map((l) => /(?:const|let|var)\s+([\w$]+)\s*=/.exec(l.text)).filter(Boolean).map((m) => m[1]);
  // the listing itself names the place, or the file also loads what it found
  const direct = listings.find((l) => {
    const args = LISTING.exec(l.text)[1].split(/\)\s*[.;]/)[0];
    const own = HERE.test(args) || (args.match(/[\w$]+/g) || []).some((w) => roots.includes(w));
    return own && !(args.match(/[\w.-]+(?=["'`])/g) || []).some(noTestsIn);
  });
  return direct || (lines.some((l) => LOADS_ANY.test(l.text)) ? listings[0] : null);
}

// What uses the listed files at one commit: (listed path) -> why, or undefined
function scan(dir, sha) {
  const entries = git(dir, ['ls-tree', '-r', '-z', '--full-tree', sha]).split('\0').filter(Boolean).map((l) => ({ mode: l.slice(0, 6), path: l.slice(l.indexOf('\t') + 1) }));
  const names = (flag) => git(dir, [...GREP, flag, '-l', '-e', '', sha, '--', ':/']).split('\0').filter(Boolean).map((f) => f.slice(sha.length + 1));
  const text = new Set(names('-I'));
  const link = entries.find((e) => e.mode === '120000' && isUser(e.path));
  const opaque = entries.find((e) => e.mode === '160000' && split(e.path)) || (names('-a').map((path) => ({ path })).find((e) => !text.has(e.path) && split(e.path) && isUser(e.path) && !MEDIA.test(e.path)));
  const every = link ? `${link.path} is a link, and where it leads is not worked out` : opaque ? `${opaque.path} cannot be read, so what it uses is not known` : null;
  const listed = entries.map((e) => e.path).filter(onList);
  const folders = new Set(entries.flatMap((e) => e.path.split('/').slice(0, -1)));
  const testFolders = new Set(listed.flatMap((p) => p.split('/').slice(0, -1)));
  const noTestsIn = (name) => folders.has(name) && !testFolders.has(name);

  const lines = linesOf(dir, sha);
  const plugins = [...new Set(listed.map((p) => split(p).dir))];
  let evaluations; const named = new Map(); const anyTest = new Map(); // test name -> why; plugin -> why
  const why = (p) => {
    if (every) return every;
    const s = split(p);
    return EVALUATION.test(s.rel) ? evaluations : anyTest.get(s.dir) || named.get(stemOf(p));
  };
  const add = (map, key, value) => { if (!map.has(key)) map.set(key, value); };
  const read = (file) => {
    const own = lines.get(file) || [];
    const mine = (split(file) || {}).dir;
    // test files met without their names: those of the file's own plugin, or of a plugin the line names
    const some = (l) => { for (const d of plugins) if (d === mine || l.text.split(/[^\w.-]+/).includes(d.split('/').pop())) add(anyTest, d, `${l.at} can load test files without naming them`); };
    for (const l of own) {
      if (FOLDER.test(l.text)) evaluations = evaluations || `${l.at} names the evaluations folder`;
      if (JS_PATTERN.test(l.text)) some(l);
      for (const m of l.text.matchAll(TEST_NAME)) {
        const made = !m[1] || /[}\]*?]/.test(l.text[m.index - 1] || '');
        if (!made) add(named, `${m[1]}.test`.toLowerCase(), `${l.at} names it`);
        else if (!LEFT_OUT.test(l.text.slice(0, m.index)) && (m[2] || LOADS.test(l.text))) some(l);
      }
    }
    const lister = listsItself(own, noTestsIn);
    if (lister) some(lister);
  };
  [...lines.keys()].filter(isUser).forEach(read);
  // a used file uses others in turn
  let rest = listed;
  for (let more = !every; more;) {
    const now = rest.filter(why);
    rest = rest.filter((p) => !why(p));
    now.forEach(read);
    more = now.length > 0;
  }
  return why;
}

// one commit is asked for by several checks of one gate, and never changes
const scans = new Map();
function scanned(dir, sha) {
  const key = `${dir}\0${sha}`;
  if (!scans.has(key)) scans.set(key, scan(dir, sha));
  return scans.get(key);
}

// Map(path -> what uses it) for those of `paths` (all on the list) that something shipped uses at one of `refs`
function usedOf(dir, refs, paths) {
  const used = new Map();
  if (!paths.length) return used;
  for (const sha of new Set(refs.map((r) => C.resolveCommit(dir, r)))) {
    const why = scanned(dir, sha);
    for (const p of paths) if (!used.has(p) && why(p)) used.set(p, why(p));
  }
  return used;
}

// What the change from `base` to `head` holds: { changed: [paths], hidden: Set of those no installed copy uses,
// used: Map(listed path -> what uses it) } or { problem }
function read(dir, base, head, opts = {}) {
  const FC = require('./feature-checks.js');
  const no = (why) => ({ problem: `what the change holds could not be read: ${why}` });
  try {
    const at = FC.start(dir, base, head, opts);
    if (at.missing) return no(at.missing);
    if (!at.from) return no(`the base ${base} was not found in ${dir}`);
    if (at.stale) return no(`the base ${base} could not be refreshed`);
    const diff = FC.changedBetween(dir, at.from, head, opts.env);
    if (!diff) return no('git could not compare it with its base');
    const changed = diff.map(([, f]) => f);
    const listed = changed.filter(onList);
    const used = usedOf(dir, [at.tip, at.from, head], listed);
    return { changed, used, hidden: new Set(listed.filter((p) => !used.has(p))) };
  } catch (err) { return no(String(err.message).split('\n')[0]); }
}

// Whether everything the change does to one plugin is unused by an installed copy: { ok: true } or { why }
function pluginVerdict(got, dir) {
  if (got.problem) return { why: got.problem };
  const market = require('./version-gate.js').marketplaceOf(dir);
  const seen = got.changed.filter((p) => (p.startsWith(`${dir}/`) || p === market) && !got.hidden.has(p));
  if (seen.length) return { why: `an installed copy may use ${seen.slice(0, 3).map((p) => (got.used.has(p) ? `${p} (${got.used.get(p)})` : p)).join(', ')}${seen.length > 3 ? ` and ${seen.length - 3} more` : ''}` };
  return got.changed.some((p) => p.startsWith(`${dir}/`)) ? { ok: true } : { why: `git shows no change to ${dir}` };
}

module.exports = { onList, usedOf, read, pluginVerdict };
