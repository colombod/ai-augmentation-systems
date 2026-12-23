// hooks/scripts/gate-push.js — whether a `git push` in a role session's command would update the default branch of the
// product repository, which goes round the review and the merge gate (role-gate.js refuses it, from every role).
//
// Which repository a push goes to is read from git in the folder it runs in: the remote it names or would take by
// itself, and that remote's address. The product is `product_github` and `product_url` in team.json and the origin of
// the product checkouts; the planning project's own folder and origin are never judged, since the plan is pushed there.
// Where a project keeps its plan inside the product repository the two are one address, so its pushes are not judged.
// What cannot be read (a variable, a $(...)) is refused unless the part that can be read already clears the push: a
// refused push waits for one retry with the name written out, and an unreviewed change on the default branch has shipped.
// Not seen: what gate-commands.js does not read, a git alias, a script file, and GitHub's own API.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { base } = require('./gate-commands.js');

const git = (dir, args) => { try { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 5000 }); return r.status === 0 ? String(r.stdout || '').trim() : null; } catch (err) { return null; } };
const UNREAD = /[$`]/;
// the variables a role session has set for itself; any other is not known here
const expand = (w) => String(w).replace(/^~(?=\/|$)/, os.homedir())
  .replace(/\$(?:\{(HOME|DELIVERY_\w+)\}|(HOME|DELIVERY_\w+)(?!\w))/g, (all, a, b) => process.env[a || b] || all);

const GLOBAL_VALUE = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source'];
const LONG = ['all', 'branches', 'mirror', 'delete', 'tags', 'dry-run', 'repo', 'push-option', 'receive-pack', 'exec', 'recurse-submodules', 'porcelain', 'prune', 'progress',
  'force', 'force-with-lease', 'force-if-includes', 'follow-tags', 'set-upstream', 'atomic', 'verify', 'signed', 'thin', 'verbose', 'quiet', 'ipv4', 'ipv6'];
const LONG_VALUE = ['repo', 'push-option', 'receive-pack', 'exec', 'recurse-submodules'];

// { globals, remote, refs, flags: Set } of a `git push`, or null for any other call
function pushOf(words) {
  if (!/^git(?:\.exe)?$/.test(base(words[0]))) return null;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += GLOBAL_VALUE.includes(words[i]) ? 2 : 1;
  if (words[i] !== 'push') return null;
  const globals = words.slice(1, i).map(expand);
  const flags = new Set();
  const rest = [];
  let repo = null;
  for (i++; i < words.length; i++) {
    const w = words[i];
    if (w === '--') { rest.push(...words.slice(i + 1)); break; }
    if (w.startsWith('--')) {
      const [given, value] = w.slice(2).split(/=(.*)/s);
      const near = LONG.filter((l) => l.startsWith(given)); // git takes any prefix that names one option
      const name = LONG.includes(given) ? given : near.length === 1 ? near[0] : given;
      const v = value === undefined && LONG_VALUE.includes(name) ? words[++i] : value;
      if (name === 'repo') repo = v;
      flags.add(name);
    } else if (w.length > 1 && w[0] === '-') {
      for (let k = 1; k < w.length; k++) {
        if (w[k] === 'o') { if (k + 1 === w.length) i++; break; }
        if (w[k] === 'd') flags.add('delete');
        if (w[k] === 'n') flags.add('dry-run');
      }
    } else rest.push(w);
  }
  const [remote = repo, ...refs] = rest.map(expand);
  // xargs adds refs that are not written here
  return { globals, remote, refs: words.fed ? [...refs, '$fed'] : refs, flags };
}

// the folder a call runs in, after the cd calls before it; null when it cannot be read
function folderOf(words, cwd) {
  let at = cwd;
  for (const c of words.cds || []) {
    const d = expand(c);
    at = UNREAD.test(d) || d === '-' ? null : path.isAbsolute(d) ? d : at === null ? null : path.resolve(at, d);
  }
  return at;
}

// ---- which repository ----
// one name for a repository however its address is written: owner/name of an address, the git directory of a folder
function keyOf(address, dir) {
  const a = String(address || '').replace(/^file:\/\//, '');
  if (!a) return null;
  if (/^(?:[\w+.-]+:\/\/|[^/\s]+:)/.test(a)) { const m = /[/:]([^/:\s]+)\/([^/:\s]+?)(?:\.git)?\/*$/.exec(a); return m ? `repo:${m[1]}/${m[2]}`.toLowerCase() : `at:${a}`; }
  const folder = path.resolve(dir || '/', a);
  const common = git(folder, ['rev-parse', '--git-common-dir']);
  const at = common ? path.resolve(folder, common) : folder;
  try { return `dir:${fs.realpathSync(at)}`; } catch (err) { return `dir:${at}`; }
}
const originKey = (dir) => { const u = dir && fs.existsSync(dir) ? git(dir, ['remote', 'get-url', 'origin']) : null; return u ? keyOf(u, dir) : null; };

function repositories({ root, team, roleDir }) {
  const t = team || {};
  const url = typeof t.product_url === 'string' ? t.product_url.replace(/^file:\/\//, '') : '';
  const checkouts = [roleDir && path.join(roleDir, 'product'), path.isAbsolute(url) ? url : null].filter(Boolean);
  const product = [t.product_github ? `repo:${t.product_github}`.toLowerCase() : null, ...checkouts.map(originKey)];
  // a local product with no origin is itself where changes land
  if (url && (!path.isAbsolute(url) || !originKey(url))) product.push(keyOf(url));
  const head = checkouts.map((d) => (fs.existsSync(d) ? git(d, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']) : null)).find(Boolean);
  const known = [t.product_branch, head && head.replace(/^origin\//, '')].filter(Boolean);
  return { product: new Set(product.filter(Boolean)), planning: new Set([keyOf(root), originKey(root)].filter(Boolean)), branches: known.length ? known : ['main', 'master'] };
}

// Where the push goes and which refs it takes by itself: { keys: [key] | null when unread, refs, all, current }
function read(p, dir) {
  const lost = dir === null || p.globals.some((g) => UNREAD.test(g));
  const at = lost ? os.tmpdir() : dir;
  const ask = (...a) => (lost || !fs.existsSync(at) ? null : git(at, [...p.globals, ...a]));
  const current = ask('symbolic-ref', '--quiet', '--short', 'HEAD');
  const out = { keys: null, refs: p.refs, all: p.flags.has('all') || p.flags.has('branches') || p.flags.has('mirror'), current };
  if (p.remote && UNREAD.test(p.remote)) return { ...out, bare: !p.refs.length };
  const cfg = new Map();
  for (const l of (ask('config', '--get-regexp', '^(remote|branch|push)\\.') || '').split('\n')) { const k = l.split(' ')[0]; cfg.set(k, [...(cfg.get(k) || []), l.slice(k.length + 1)]); }
  const one = (k) => (cfg.get(k) || []).slice(-1)[0];
  const name = p.remote || one(`branch.${current}.pushremote`) || one('remote.pushdefault') || one(`branch.${current}.remote`) || 'origin';
  const urls = ask('remote', 'get-url', '--push', '--all', name);
  if (urls) out.keys = urls.split('\n').map((u) => keyOf(u, at));
  else if (/[/:]|^\.\.?$/.test(name) && (!lost || path.isAbsolute(name) || /:/.test(name))) out.keys = [keyOf(name, at)];
  else if (!lost) out.keys = []; // no such remote here: git itself fails
  if (p.refs.length || out.all || p.flags.has('tags')) return out;
  if (lost) return { ...out, bare: true };
  const how = one('push.default');
  if (cfg.has(`remote.${name}.push`)) return { ...out, refs: cfg.get(`remote.${name}.push`) };
  if (one(`remote.${name}.mirror`) === 'true' || how === 'matching') return { ...out, all: true };
  if (how === 'nothing' || !current) return out;
  return { ...out, refs: [((how === 'upstream' || how === 'tracking') && one(`branch.${current}.merge`)) || current] };
}

// 'yes', 'unread' or null: whether one refspec writes a branch of that name
function writes(ref, branches, current) {
  const r = ref.replace(/^\+/, '');
  if (r[0] === '^') return null;
  if (r === ':') return 'yes'; // every branch both sides have
  let dst = r.slice(r.lastIndexOf(':') + 1) || r.slice(0, -1);
  if (!r.includes(':') && (dst === 'HEAD' || dst === '@')) dst = current === null ? '$HEAD' : current;
  const like = new RegExp(`^${dst.split(/(\$\{[^}]*\}|\$\w*|`|\*)/).map((x, i) => (i % 2 ? '.*' : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
  if (!branches.some((b) => [b, `heads/${b}`, `refs/heads/${b}`].some((x) => like.test(x)))) return null;
  return UNREAD.test(dst) ? 'unread' : 'yes';
}

// null, or why a push in these calls is refused and what to do instead
function pushProblem(calls, who, { cwd } = {}) {
  let known = null;
  for (const words of calls) {
    const p = pushOf(words);
    if (!p || p.flags.has('dry-run')) continue;
    known = known || repositories(who);
    const t = read(p, folderOf(words, cwd || who.roleDir || process.cwd()));
    if (t.keys && !t.keys.some((k) => known.product.has(k) && !known.planning.has(k))) continue;
    const refs = t.refs.filter((r, i) => r !== 'tag' && t.refs[i - 1] !== 'tag');
    const hits = t.all ? ['yes'] : t.bare ? ['unread'] : refs.map((r) => writes(r, known.branches, t.current)).filter(Boolean);
    if (!hits.length) continue;
    const own = `git push origin HEAD:team/${who.instance}`;
    if (t.keys && hits.includes('yes')) return `this push would update ${known.branches.join(' or ')} of the product repository, which changes only by a reviewed pull request through the merge gate.\nPush your own branch (${own}) and open a pull request; the Delivery Manager merges it.`;
    return `this push cannot be read: ${t.keys ? 'the branch it writes' : 'the repository it goes to'} is not written out, and it could update ${known.branches.join(' or ')} of the product repository.\nWrite it out, with no variable and no $(...): git -C <folder> push <remote> HEAD:<branch>.`;
  }
  return null;
}

module.exports = { pushOf, pushProblem };
