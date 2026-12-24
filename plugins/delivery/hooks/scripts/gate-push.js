// hooks/scripts/gate-push.js — whether a `git push` in a role session's command would update the default branch of the
// product repository, which goes round the review and the merge gate (role-gate.js refuses it, from every role).
//
// Which repository a push goes to is read from git in the folder it runs in: the remote it names or would take by
// itself, and that remote's address. The product is `product_github` and `product_url` in team.json and the origin of
// the product checkouts; the planning project's own folder and origin are never judged, since the plan is pushed there.
// Where a project keeps its plan inside the product repository the two are one address, so its pushes are not judged.
// What cannot be read (a variable, a $(...)) is refused unless the part that can be read already clears the push: a
// refused push waits for one retry with the name written out, and an unreviewed change on the default branch has shipped.
// The calls before the push are followed as far as they change its folder or its branch (cd, checkout, switch, branch -m,
// worktree add); where one leaves the branch in doubt it counts as not written out.
// Not seen: what gate-commands.js does not read, a git alias, a script file, a clone the same command makes, gh pr
// checkout, and GitHub's own API.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { base } = require('./gate-commands.js');

// Everything git is asked for one command stays well inside the hook's own limit (role-hook.js LIMIT_MS): past it the
// push would have been held for nothing and then let through. A git that does not answer once is not asked again.
const ASK_MS = 4000;
const ALL_MS = 8000;
let until = 0;
let late = false;
function git(dir, args) {
  const left = Math.min(ASK_MS, until - Date.now());
  if (late || left <= 0) { late = true; return null; }
  try {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: left, killSignal: 'SIGKILL' });
    if (r.error && r.error.code === 'ETIMEDOUT') late = true;
    return r.status === 0 ? String(r.stdout || '').trim() : null;
  } catch (err) { return null; }
}
const UNREAD = /[$`]/;
// the variables a role session has set for itself, and the folder the call runs in; any other is not known here
const expand = (w, at = null) => String(w).replace(/^~(?=\/|$)/, os.homedir())
  .replace(/\$(?:\{(HOME|PWD|DELIVERY_\w+)\}|(HOME|PWD|DELIVERY_\w+)(?!\w))/g, (all, a, b) => ((a || b) === 'PWD' ? at : process.env[a || b]) || all);
// the words the shell makes of a{b,c}d; a range ({a..c}) is not written out here
function braces(w) {
  const m = /^(.*?)\{([^{}]*(?:,|\.\.)[^{}]*)\}(.*)$/s.exec(w);
  if (!m || m[1].endsWith('$')) return [w];
  return (m[2].includes(',') ? m[2].split(',') : ['$__range']).flatMap((x) => braces(`${m[1]}${x}${m[3]}`));
}

const GLOBAL_VALUE = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source'];
const LONG = ['all', 'branches', 'mirror', 'delete', 'tags', 'dry-run', 'repo', 'push-option', 'receive-pack', 'exec', 'recurse-submodules', 'porcelain', 'prune', 'progress',
  'force', 'force-with-lease', 'force-if-includes', 'follow-tags', 'set-upstream', 'atomic', 'verify', 'signed', 'thin', 'verbose', 'quiet', 'ipv4', 'ipv6'];
const LONG_VALUE = ['repo', 'push-option', 'receive-pack', 'exec', 'recurse-submodules'];

// { globals, verb, args } of a git call, or null for any other
function gitOf(words) {
  if (!/^git(?:\.exe)?$/.test(base(words[0]))) return null;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += GLOBAL_VALUE.includes(words[i]) ? 2 : 1;
  return { globals: words.slice(1, i), verb: words[i], args: words.slice(i + 1).flatMap(braces) };
}

// { remote, refs, flags: Set } of a `git push`, or null for any other call
function pushOf(call) {
  const g = Array.isArray(call) ? gitOf(call) : call;
  if (!g || g.verb !== 'push') return null;
  const words = g.args;
  const flags = new Set();
  const rest = [];
  let repo = null;
  for (let i = 0; i < words.length; i++) {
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
  const [remote = repo, ...refs] = rest;
  return { remote, refs, flags };
}

// the folder a call runs in, after the cd calls before it and git's own -C; null when it cannot be read
function folderOf(cds, cwd) {
  let at = cwd;
  for (const c of cds || []) {
    const d = expand(c, at);
    at = UNREAD.test(d) || d === '-' ? null : path.isAbsolute(d) ? path.normalize(d) : at === null ? null : path.resolve(at, d);
  }
  return at;
}
function placeOf(g, cds, cwd) {
  const shell = folderOf(cds, cwd);
  const into = [];
  const globals = [];
  for (let i = 0; i < g.globals.length; i++) {
    if (g.globals[i] === '-C') into.push(g.globals[++i] || '.');
    else globals.push(expand(g.globals[i], shell));
  }
  // every -C is expanded by the shell, where the call was made
  return { shell, at: folderOf(into.map((d) => expand(d, shell)), shell), globals };
}

// ---- the branch a folder is on, as the command itself changes it ----
// what the calls before a push did: the branch each folder was put on (null: none, '$': not known), and the folders
// `git worktree add` makes, which are not there yet to be asked
// was: the branch each folder was on before its last checkout or switch here, for `git checkout -`
const fresh = () => ({ on: new Map(), was: new Map(), made: new Set(), orphans: new Set(), trees: new Map() });
const topOf = (dir) => (dir && fs.existsSync(dir) && git(dir, ['rev-parse', '--show-toplevel'])) || dir;
const home = (state, dir) => { for (const [t, from] of state.trees) if (dir === t || (dir || '').startsWith(t + path.sep)) return { key: t, dir: from }; return { key: topOf(dir), dir }; };
function branchAt(state, dir) {
  if (dir === null) return '$';
  const h = home(state, dir);
  if (state.on.has(h.key)) return state.on.get(h.key);
  return fs.existsSync(dir) ? git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : null;
}
const withBranch = (w, state, shell) => w.replace(/\$\{__branch\}/g, (all) => { const b = branchAt(state, shell); return b && b !== '$' ? b : all; });
// Follows one call. A branch it names counts when the call can only succeed: one that is there, or a new one that is
// not. Anything else leaves the branch unknown, since the push may run although the call failed.
function follow(state, g, cds, cwd) {
  if (!['checkout', 'switch', 'branch', 'worktree'].includes(g.verb)) return;
  const { shell, at } = placeOf(g, cds, cwd);
  if (at === null) return;
  const args = g.args.map((w) => withBranch(expand(w, shell), state, shell));
  const h = home(state, at);
  const has = (ref) => fs.existsSync(h.dir) && git(h.dir, ['rev-parse', '--verify', '--quiet', ref]) !== null;
  const isBranch = (b) => state.made.has(b) || has(`refs/heads/${b}`);
  const named = args.filter((w) => w === '-' || w[0] !== '-');
  if (g.verb === 'worktree') {
    if (args[0] !== 'add') return;
    const b = args.findIndex((w) => /^-[a-z]*[bB]$/.test(w));
    const rest = args.filter((w, i) => i && w[0] !== '-' && i !== b + 1);
    if (!rest[0] || UNREAD.test(rest[0])) return;
    const dir = path.resolve(at, rest[0]);
    state.on.set(dir, UNREAD.test(args[b + 1] || '') ? '$' : b > 0 ? args[b + 1] : rest[1] === undefined ? path.basename(dir) : isBranch(rest[1]) ? rest[1] : null);
    state.trees.set(dir, h.dir);
    return;
  }
  if (g.verb === 'branch') {
    if (args.some((w) => /^(?:-[a-z]*[mM]|--move)$/.test(w))) {
      const [a, b] = named;
      if (b === undefined || a === branchAt(state, at) || UNREAD.test(a)) state.on.set(h.key, UNREAD.test(b === undefined ? a || '$' : a + b) ? '$' : b || a);
    } else if (named[0] && !args.some((w) => w[0] === '-')) state.made.add(named[0]);
    return;
  }
  const before = branchAt(state, at);
  const put = (b) => { state.was.set(h.key, state.orphans.has(before) ? '$' : before); state.on.set(h.key, b); };
  const cut = args.indexOf('--');
  const make = args.findIndex((w) => /^(?:-[a-z]*[bBcC]|--create|--force-create|--orphan)$/.test(w.split('=')[0]));
  if (make >= 0 && (cut < 0 || make < cut)) {
    const name = args[make].includes('=') ? args[make].split('=')[1] : args[make + 1] || '$';
    const forced = /^(?:-[a-z]*[BC]$|--force-create)/.test(args[make]);
    put(UNREAD.test(name) || (!forced && isBranch(name)) ? '$' : name);
    // git writes down no move for a branch with no commit yet, so the one before it is not the last one here
    if (/^--orphan/.test(args[make])) { state.was.set(h.key, '$'); state.orphans.add(name); }
    state.made.add(name);
    return;
  }
  const [name] = named;
  if (cut >= 0 && g.verb === 'checkout' && !(cut === args.length - 1 && named.length === 1)) return; // files, not a branch
  if (name === undefined || (g.verb === 'checkout' && named.length > 1)) return;
  // git's own name for the last branch here, when this command has not changed it: refs/heads/<name>, empty when detached
  const last = () => {
    // a call before this one may have failed, and then the last branch is not the one written down here
    if (before === '$') return '$';
    if (state.was.has(h.key)) return state.was.get(h.key);
    const ref = state.trees.has(h.key) || !fs.existsSync(h.dir) ? null : git(h.dir, ['rev-parse', '--symbolic-full-name', '@{-1}']);
    return ref === null ? '$' : ref === '' ? null : ref.replace(/^refs\/heads\//, '');
  };
  // the remotes that have a branch of that name, each written <remote>/<name>
  const remotes = () => (fs.existsSync(h.dir) ? (git(h.dir, ['remote']) || '').split('\n').filter(Boolean) : []);
  if (args.some((w) => /^(?:-d|--detach)$/.test(w))) put(null);
  else if (name === '-') put(last());
  else if (args.some((w) => /^(?:-t|--track(?:=direct)?)$/.test(w))) {
    // makes the local branch the remote one is named for; it fails where that is there already
    const r = remotes().find((x) => name.startsWith(`${x}/`));
    const b = r && has(`refs/remotes/${name}`) ? name.slice(r.length + 1) : null;
    // <remote>/HEAD stands for the default branch, and git makes no local branch of it: the folder stays where it was
    put(b && b !== 'HEAD' && !isBranch(b) ? b : '$');
    if (b && b !== 'HEAD') state.made.add(b);
  } else if (isBranch(name)) put(name);
  else if (g.verb === 'checkout' && fs.existsSync(path.resolve(at, name))) return;
  // a branch exactly one remote has is made here under the same name, unless git is told not to guess
  else if (!UNREAD.test(name) && !args.includes('--no-guess') && !has(name) && remotes().filter((r) => has(`refs/remotes/${r}/${name}`)).length === 1 && git(h.dir, ['config', '--type=bool', '--get', 'checkout.guess']) !== 'false') { put(name); state.made.add(name); }
  else put('$');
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
function read(p, { dir, globals, current }) {
  const lost = dir === null || globals.some((g) => UNREAD.test(g));
  const at = lost ? os.tmpdir() : dir;
  const ask = (...a) => (lost || !fs.existsSync(at) ? null : git(at, [...globals, ...a]));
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
  if (current === '$') return { ...out, bare: true };
  return { ...out, refs: [((how === 'upstream' || how === 'tracking') && one(`branch.${current}.merge`)) || current] };
}

// 'yes', 'unread' or null: whether one refspec writes a branch of that name
function writes(ref, branches, current) {
  const r = ref.replace(/^\+/, '');
  if (r[0] === '^') return null;
  if (r === ':') return 'yes'; // every branch both sides have
  let dst = r.slice(r.lastIndexOf(':') + 1) || r.slice(0, -1);
  if (!r.includes(':') && (dst === 'HEAD' || dst === '@')) dst = current === null || current === '$' ? '$HEAD' : current;
  const like = new RegExp(`^${dst.split(/(\$\{[^}]*\}|\$\w*|`|\*)/).map((x, i) => (i % 2 ? '.*' : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
  if (!branches.some((b) => [b, `heads/${b}`, `refs/heads/${b}`].some((x) => like.test(x)))) return null;
  return UNREAD.test(dst) ? 'unread' : 'yes';
}

// The sprint packages this push would bring to the plan's origin that no declaration stands in (ready.js --sprint
// --package): those its commits add, and with a commit in the same command those that lie there. One that is on origin
// already is a sprint under way and is never asked again. What git does not say goes ahead.
function undeclared(dir, commits) {
  const CW = require('../../scripts/lib/compounding.js');
  const top = dir && fs.existsSync(dir) ? git(dir, ['rev-parse', '--show-toplevel']) : null;
  const base = top && ['origin/HEAD', 'origin/main', 'origin/master', '@{upstream}'].find((r) => git(top, ['rev-parse', '--verify', '--quiet', r]) !== null);
  if (!base) return [];
  const list = (out) => (out || '').split('\0').filter((f) => CW.PACKAGE.test(`/${f}`));
  const added = list(git(top, ['diff', '--name-only', '-z', '-M', '--diff-filter=A', `${base}...HEAD`]));
  const lying = commits ? list(git(top, ['ls-files', '-z', '--others', '--exclude-standard'])).concat(list(git(top, ['diff', '--name-only', '-z', '-M', '--diff-filter=A', 'HEAD']))) : [];
  const text = (f) => { if (!commits) return git(top, ['show', `HEAD:${f}`]); try { return fs.readFileSync(path.join(top, f), 'utf8'); } catch (err) { return null; } };
  return [...new Set([...added, ...lying])].filter((f) => { const t = text(f); return t !== null && !CW.declared(t); });
}

// null, or why a push in these calls is refused and what to do instead
function pushProblem(calls, who, { cwd } = {}) {
  let known = null;
  const state = fresh();
  until = Date.now() + ALL_MS;
  late = false;
  for (const words of calls) {
    const g = gitOf(words);
    if (!g) continue;
    const from = cwd || who.roleDir || process.cwd();
    const p = pushOf(g);
    if (!p) { follow(state, g, words.cds, from); continue; }
    if (p.flags.has('dry-run')) continue;
    known = known || repositories(who);
    const { shell, at, globals } = placeOf(g, words.cds, from);
    const plain = (w) => withBranch(expand(w, shell), state, shell);
    if (p.remote) p.remote = plain(p.remote);
    p.refs = p.refs.map(plain);
    if (words.fed) p.refs.push('$fed'); // xargs adds refs that are not written here
    const t = read(p, { dir: at === null ? null : home(state, at).dir, globals,
      current: globals.some((x) => x.startsWith('--git-dir')) && at !== null ? git(at, [...globals, 'symbolic-ref', '--quiet', '--short', 'HEAD']) : branchAt(state, at) });
    if (late) Object.assign(t, { keys: null, bare: t.bare || !p.refs.length }); // what git did not say in time is not known
    if (t.keys && t.keys.some((k) => known.planning.has(k))) {
      const [file] = undeclared(at === null ? null : home(state, at).dir, calls.some((c) => (gitOf(c) || {}).verb === 'commit'));
      if (file) return `the sprint in ${file} is not declared, or its scope changed since.\nRun ${require('../../scripts/lib/reviews.js').cmd('ready.js', `--sprint --package ${file}`, who.root)} as a command of its own, then push: it names every item that lacks an answer and what supplies it.`;
    }
    if (t.keys && !t.keys.some((k) => known.product.has(k) && !known.planning.has(k))) continue;
    const refs = t.refs.filter((r, i) => r !== 'tag' && t.refs[i - 1] !== 'tag');
    const hits = t.all ? ['yes'] : t.bare ? ['unread'] : refs.map((r) => writes(r, known.branches, t.current)).filter(Boolean);
    if (!hits.length) continue;
    const own = `git push origin HEAD:team/${who.instance}`;
    if (t.keys && hits.includes('yes')) return `this push would update ${known.branches.join(' or ')} of the product repository, which changes only by a reviewed pull request through the merge gate.\nPush your own branch (${own}) and open a pull request; the Delivery Manager merges it.`;
    if (late) return `this push cannot be read: git did not answer in time, and it could update ${known.branches.join(' or ')} of the product repository.\nPush your own branch by name (${own}), or run it again when git answers.`;
    return `this push cannot be read: ${t.keys ? 'the branch it writes' : 'the repository it goes to'} is not written out, and it could update ${known.branches.join(' or ')} of the product repository.\nWrite it out, with no variable and no $(...): git -C <folder> push <remote> HEAD:<branch>.`;
  }
  return null;
}

module.exports = { pushOf, pushProblem };
