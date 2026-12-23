// scripts/lib/never-runs.js — the changed files of a plugin that no installed copy of it ever uses: its evaluations
// and its test files. Such a change needs no higher version (lib/version-gate.js), no doc-impact line
// (lib/doc-impact.js) and no check of a feature it does not reach (lib/feature-checks.js).
//
// A wrong "never uses" is a change that never reaches the people who installed the plugin, and nothing says so. So
// the list is short and explicit, and a listed file still counts as used when:
//   - a shipped file of any plugin loads or names it, directly or through others (lib/codemap.js), at the change, at
//     the base as it stands, or where the change started;
//   - shipped code or configuration spells the evaluations folder, for example to build a path at run time;
//   - the plugin holds a symbolic link: what it leads to is not worked out;
//   - any of that cannot be read.
// The changed files come from git with a rename as a removal and an addition: GitHub's own list names a moved file
// by its new path only, and gh shows at most 100.
const { spawnSync } = require('child_process');
const C = require('./codemap.js');

const PLUGIN = /^((?:.*\/)?plugins\/[^/]+)\/(.+)$/;
// inside a plugin: the evaluations, and the test files its suite finds. scripts/testing/ is not here: its runner is
// used by the review of any product.
const EVALS = /^evals\//;
const LIST = [EVALS, /^(?:scripts|hooks\/scripts)\/(?:[^/]+\/)*[^/]+\.test\.js$/];
// the plugin's own record, and the runner, which spells the evaluations folder only to find the tests in it
const NOT_A_USER = /^\.(?:delivery|superpowers)\/|^scripts\/testing\/run-tests\.js$/;
const SPELLED = /['"`/]evals['"`/]|\bevals\/[\w.*-]/;

const split = (p) => { const m = PLUGIN.exec(String(p || '')); return m ? { dir: m[1], rel: m[2] } : null; };
const onList = (p) => { const s = split(p); return Boolean(s) && LIST.some((re) => re.test(s.rel)); };
// rel: a path inside a plugin
const namesEvals = (rel, text) => !LIST.some((re) => re.test(rel)) && !NOT_A_USER.test(rel) && C.langOf(rel) !== 'doc' && SPELLED.test(text);

// Map(path -> what uses it) for those of `paths` (all on the list) that something shipped uses at one of `refs`
function usedOf(dir, refs, paths) {
  const used = new Map();
  if (!paths.length) return used;
  for (const ref of new Set(refs.map((r) => C.resolveCommit(dir, r)))) {
    const map = C.buildMap(dir, ref);
    const shipped = map.files.filter((f) => { const s = split(f); return s && !onList(f) && !NOT_A_USER.test(s.rel); });
    const reached = C.reach(map, shipped);
    // the map reads no file without a known extension (a program in bin/): those are read here
    const plain = C.readFiles(dir, map.sha, shipped.filter((f) => map.texts[f] === undefined));
    const texts = { ...map.texts, ...plain };
    const tree = spawnSync('git', ['-C', dir, 'ls-tree', '-r', '-z', '--full-tree', ref], { encoding: 'utf8', timeout: 20000, maxBuffer: 1 << 26 });
    if (tree.status !== 0) throw new Error(`git could not list ${ref}`);
    const links = tree.stdout.split('\0').filter((l) => l.startsWith('120000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
    for (const p of paths.filter((x) => !used.has(x))) {
      const { dir: own, rel } = split(p);
      const mine = (f) => f.startsWith(`${own}/`);
      const by = reached.get(p);
      const link = links.find(mine);
      const name = rel.split('/').pop();
      const speller = shipped.find((f) => mine(f) && texts[f] !== undefined && (EVALS.test(rel) ? namesEvals(split(f).rel, texts[f]) : plain[f] !== undefined && plain[f].includes(name)));
      if (by) used.set(p, `${by.via} uses it`);
      else if (link) used.set(p, `${link} is a link, and where it leads is not worked out`);
      else if (speller) used.set(p, `${speller} names it`);
    }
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

module.exports = { onList, namesEvals, usedOf, read, pluginVerdict };
