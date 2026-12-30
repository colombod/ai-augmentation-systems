// scripts/lib/capability-project.js — a list of capabilities kept in the PROJECT repository beside the page,
// .delivery/capabilities.json next to .delivery/product-map.md, for a product whose own repository may not carry the
// plan's words. An entry has no name: it is tied to rows of the page, and what it is called is the Feature cell of
// those rows, read at each run. Only files, functions and tests are written by hand:
//   { "capabilities": [{ "id", "items": ["<item>"], "anchors": [...], "tests": [...] }], "shared": ..., "draft": ... }
// A row is its entry's where the row's comment says cap=<id> (<!-- items: a; cap=pay -->, several as cap=pay+refund),
// or names one of the entry's "items". A row with no item is tied by cap alone. Every other key is as in
// .delivery/features.json (lib/capabilities.js). A row whose state is cut names nothing. The project folder is read as
// it stands, for the role that writes the list its own project/ clone; nothing is fetched or written. The answer says which folder
// was read, whether what was read is in the project's commits, and where the product could not be matched.
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./codemap.js');
const M = require('./owner-map.js');

const LIST = '.delivery/capabilities.json';
const isText = (x) => typeof x === 'string' && x !== '';
const git = (dir, ...args) => { try { return String(C.git(dir, args)).trim(); } catch (err) { return null; } };

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return null; } };
const teamOf = (root) => readJson(path.join(root, require('./manifest.js').TEAM_REL));

// the role folder `dir` stands in, by its marker: { dir, id, instance }, or null
function roleFolder(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const marker = path.join(d, '.delivery-role.json');
    if (fs.existsSync(marker)) { const m = readJson(marker) || {}; return { dir: d, id: m.role, instance: m.instance }; }
    if (path.dirname(d) === d) return null;
  }
}

// Whether this role is the one that writes the list: its brief's lane_writes covers the file. Only its clone is read in
// place of the project's folder: no other clone is brought up to date for this file, and many roles cannot pull
function writesList(root, id) {
  const { briefFile, normalizeAliases } = require('./manifest.js');
  try {
    const team = normalizeAliases(teamOf(root));
    const brief = briefFile(team.roles.find((r) => r.id === id).brief, root);
    const lanes = String(require('./compose-brief.js').parseFrontmatter(fs.readFileSync(brief, 'utf8')).meta.lane_writes || '');
    return lanes.split(',').map((x) => x.trim()).filter(Boolean).some((x) => require('./features.js').globRe(x).test(`project/${LIST}`));
  } catch (err) { return false; }
}

// Where the list is read from, or null: { root, from, note }. The folder named with --project; else, for the role that
// writes the list, its own project/ clone; else the one product-map.js and trace.js would take (a role session's own
// project; else the one the folder is in). from: what the folder is, in words; note: what else must be said
function find({ cwd, env, project }) {
  const holds = (root) => Boolean(root) && fs.existsSync(path.join(root, LIST));
  if (project) return holds(path.resolve(project)) ? { root: path.resolve(project), from: 'the folder named with --project' } : null;
  let who = null;
  // bringing the folder up to date would write and use the network
  try { who = require('./gate-context.js').whoAmI({ cwd, env: { ...env, DELIVERY_NO_FRESH_ROOT: '1' } }); } catch (err) { who = null; }
  const root = who ? who.root : require('./manifest.js').findProjectRoot(cwd);
  const role = who && who.roleDir ? { dir: who.roleDir, id: who.roleId, instance: who.instance } : roleFolder(cwd);
  const writer = Boolean(role && root) && writesList(root, role.id);
  const own = writer ? path.join(role.dir, 'project') : null;
  if (holds(own)) return { root: own, from: `the ${role.instance} role's own project/ folder` };
  return holds(root) ? { root, from: 'the project\'s folder', note: writer ? `your own project/ folder has no ${LIST}, so the project's copy was read` : null } : null;
}

// How an answer names the folder: by what it is, and the project's name and product where known, so that a pasted answer
// carries no path of this machine; with neither, the path, from the home folder where it is under it
function named({ root, from }) {
  const team = teamOf(root) || {};
  const known = [isText(team.project) ? `project ${team.project}` : null, isText(team.product_github) ? `product ${team.product_github}` : null].filter(Boolean);
  const home = os.homedir();
  return `${from} (${known.length ? known.join(', ') : root.startsWith(home + path.sep) ? `~${root.slice(home.length)}` : root})`;
}

// Whose list it is, against the repository it would be put on: { slug, other: why it is not read } where both name a
// GitHub repository and they differ; { slug, unchecked: why } where one of them names none
function match(root, repo) {
  let team = null;
  team = teamOf(root);
  if (!team) return { slug: null, unchecked: 'the project folder has no team.json that can be read' };
  const slug = isText(team.product_github) ? team.product_github : null;
  if (!slug) return { slug, unchecked: 'the project\'s team.json names no product_github' };
  const { repoOf, sameRepo } = require('./gh-pr.js');
  const here = repoOf(git(repo, 'remote', 'get-url', 'origin'));
  if (!here) return { slug, unchecked: 'this repository has no GitHub origin' };
  return sameRepo(slug, here) ? { slug } : { slug, other: `the project's product is ${slug} and this repository is ${here} (--repo names the product's checkout)` };
}

// What the project's commits hold of what was read: the commit, and every doubt about it
function committed(root) {
  const head = git(root, 'rev-parse', '--verify', 'HEAD');
  if (!head) return ', could not tell whether it is committed';
  const absent = []; let changed = false; let unknown = false;
  for (const rel of [LIST, M.PAGE]) {
    const entry = git(root, 'ls-tree', head, '--', rel);
    if (entry === null) { unknown = true; continue; }
    if (!entry) { absent.push(rel); continue; }
    // by content, so that no index flag or ignore rule reads as unchanged
    const now = git(root, 'hash-object', '--', rel);
    if (!now) unknown = true; else if (now !== entry.split(/\s+/)[2]) changed = true;
  }
  return ` at project commit ${head}${absent.map((rel) => `, ${rel === LIST ? 'the list' : 'the page'} is not in the project's commits`).join('')}${changed ? ', with changes not committed' : ''}${unknown ? ', could not tell whether it is committed' : ''}`;
}

// What the list and the page come to: the register lib/capabilities.js reads, { reg, where, root, problems,
// rowsWithoutEntry }, or { missing: why, broken }
function read(at, repo) {
  const { root, note } = at;
  const { other, unchecked } = match(root, repo);
  if (other) return { missing: `the project's ${LIST} in ${named(at)} is not read: ${other}` };
  const broken = (why) => ({ missing: why, broken: true });
  let reg; let rows;
  try { reg = JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8')); } catch (err) { return broken(`the project's ${LIST} cannot be read (${err.code || err.message.split('\n')[0]})`); }
  if (!reg || !Array.isArray(reg.capabilities) || !reg.capabilities.length) return { missing: `the project's ${LIST} names no capabilities` };
  let text;
  try { text = fs.readFileSync(path.join(root, M.PAGE), 'utf8'); } catch (err) { return broken(`the project's ${LIST} takes its names from ${M.PAGE}, which cannot be read (${err.code})`); }
  try { rows = M.rowsOf(text); } catch (err) { return broken(`the project's ${LIST} takes its names from ${M.PAGE}: ${err.message}`); }

  const problems = []; const used = new Set(); const ids = new Set();
  const capabilities = reg.capabilities.map((c) => {
    if (!c || !isText(c.id)) return c;
    ids.add(c.id);
    const listed = [].concat(c.items === undefined ? [] : c.items);
    const items = listed.filter(isText);
    if (items.length !== listed.length) problems.push(`${c.id}: items is not a list of item ids`);
    const tied = rows.filter((r) => r.caps.includes(c.id) || r.items.some((i) => items.includes(i)));
    // a cut row is nothing the product does: it names nothing
    const mine = tied.filter((r) => !r.cut);
    mine.forEach((r) => used.add(r));
    if (!mine.length) problems.push(`${c.id}: its row is not on the page: ${tied.length ? 'every row tied to it is cut' : `no row is marked cap=${c.id}${items.length ? ` or names ${items.join(', ')}` : ', and the entry names no item'}`}`);
    else for (const i of items) if (!rows.some((r) => r.items.includes(i))) problems.push(`${c.id}: no row of the page names the item ${i}`);
    if (c.name !== undefined || c.area !== undefined) problems.push(`${c.id}: name and area are not written here, they are the page's: take them out`);
    return { ...c, name: mine.filter((r) => r.feature).map((r) => `${r.feature}${r.ask ? ' (asked for, not working yet)' : ''}`).join('; ') || c.id, area: mine.length ? mine[0].area : '' };
  });
  for (const r of rows) if (!r.cut) for (const cap of r.caps) if (!ids.has(cap)) problems.push(`line ${r.line} of the page: cap=${cap} names no entry of the list`);

  return {
    reg: { ...reg, capabilities },
    where: `the project's ${LIST} in ${named(at)}${note ? `; ${note};` : ''}${committed(root)}, names from the rows of ${M.PAGE}${unchecked ? `; not checked against this repository: ${unchecked}` : ''}`,
    root: isText(reg.root) ? reg.root : '',
    problems,
    rowsWithoutEntry: rows.filter((r) => !r.cut && !r.ask && !used.has(r)).map(({ line, feature, items }) => ({ line, feature, items })),
  };
}

module.exports = { LIST, find, read };
