// scripts/lib/capability-project.js — a list of capabilities kept in the PROJECT repository beside the page,
// .delivery/capabilities.json next to .delivery/product-map.md, for a product whose own repository may not carry the
// plan's words. An entry has no name: it is tied to rows of the page, and what it is called is the Feature cell of
// those rows, read at each run. Only files, functions and tests are written by hand:
//   { "capabilities": [{ "id", "items": ["<item>"], "anchors": [...], "tests": [...] }], "shared": ..., "draft": ... }
// A row is its entry's where the row's comment says cap=<id> (<!-- items: a; cap=pay -->, several as cap=pay+refund),
// or names one of the entry's "items". A row with no item is tied by cap alone. Every other key is as in
// .delivery/features.json (lib/capabilities.js). The project folder is read as it stands; nothing is fetched or written.
const fs = require('fs');
const path = require('path');
const C = require('./codemap.js');
const M = require('./owner-map.js');

const LIST = '.delivery/capabilities.json';
const isText = (x) => typeof x === 'string' && x !== '';
const git = (dir, ...args) => { try { return String(C.git(dir, args)).trim(); } catch (err) { return null; } };

// The project that holds a list, or null: the one named with --project, else the one product-map.js and trace.js would
// take (a role session's own; else the one the folder is in).
function find({ cwd, env, project }) {
  let root = project ? path.resolve(project) : null;
  if (!root) {
    // bringing the folder up to date would write and use the network
    try { root = require('./gate-context.js').whoAmI({ cwd, env: { ...env, DELIVERY_NO_FRESH_ROOT: '1' } }).root; } catch (err) { root = require('./manifest.js').findProjectRoot(cwd); }
  }
  return root && fs.existsSync(path.join(root, LIST)) ? root : null;
}

// Why the list of this project is not the one for this repository, or null: both say which GitHub repository they are
function otherProduct(root, repo) {
  let slug = null;
  try { slug = JSON.parse(fs.readFileSync(path.join(root, require('./manifest.js').TEAM_REL), 'utf8')).product_github; } catch (err) { return null; }
  const { repoOf, sameRepo } = require('./gh-pr.js');
  const here = repoOf(git(repo, 'remote', 'get-url', 'origin'));
  return slug && here && !sameRepo(slug, here) ? `the project's product is ${slug} and this repository is ${here} (--repo names the product's checkout)` : null;
}

// What the list and the page come to: the register lib/capabilities.js reads, { reg, where, root, problems,
// rowsWithoutEntry }, or { missing: why, broken }
function read(root, repo) {
  const other = otherProduct(root, repo);
  if (other) return { missing: `the project's ${LIST} is not read: ${other}` };
  const broken = (why) => ({ missing: why, broken: true });
  let reg; let rows;
  try { reg = JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8')); } catch (err) { return broken(`the project's ${LIST} cannot be read (${err.code || err.message.split('\n')[0]})`); }
  if (!reg || !Array.isArray(reg.capabilities) || !reg.capabilities.length) return { missing: `the project's ${LIST} names no capabilities` };
  let text;
  try { text = fs.readFileSync(path.join(root, M.PAGE), 'utf8'); } catch (err) { return broken(`the project's ${LIST} takes its names from ${M.PAGE}, which cannot be read (${err.code})`); }
  try { rows = M.rowsOf(text); } catch (err) { return broken(`the project's ${LIST} takes its names from ${M.PAGE}: ${err.message}`); }

  const problems = []; const used = new Set();
  const capabilities = reg.capabilities.map((c) => {
    if (!c || !isText(c.id)) return c;
    const items = [].concat(c.items === undefined ? [] : c.items).filter(isText);
    const mine = rows.filter((r) => r.caps.includes(c.id) || r.items.some((i) => items.includes(i)));
    mine.forEach((r) => used.add(r));
    if (!mine.length) problems.push(`${c.id}: its row is not on the page: no row is marked cap=${c.id}${items.length ? ` or names ${items.join(', ')}` : ', and the entry names no item'}`);
    else for (const i of items) if (!rows.some((r) => r.items.includes(i))) problems.push(`${c.id}: no row of the page names the item ${i}`);
    if (c.name !== undefined || c.area !== undefined) problems.push(`${c.id}: name and area are not written here, they are the page's: take them out`);
    return { ...c, name: mine.map((r) => r.feature).filter(Boolean).join('; ') || c.id, area: mine.length ? mine[0].area : '' };
  });

  const head = git(root, 'rev-parse', 'HEAD');
  const changed = head && git(root, 'status', '--porcelain', '--untracked-files=all', '--', LIST, M.PAGE);
  return {
    reg: { ...reg, capabilities },
    where: `the project's ${LIST}${head ? ` at project commit ${head}${changed ? ', with changes not committed' : ''}` : ''}, names from the rows of ${M.PAGE}`,
    root: isText(reg.root) ? reg.root : '',
    problems,
    // a row whose items are all cut is nothing the product does
    rowsWithoutEntry: rows.filter((r) => !r.cut && !used.has(r)).map(({ line, feature, items }) => ({ line, feature, items })),
  };
}

module.exports = { LIST, find, read };
