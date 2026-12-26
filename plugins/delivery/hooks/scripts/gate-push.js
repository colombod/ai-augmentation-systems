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
// A push that is none of these is then asked for its tests (testsProblem): product code goes when a run of it passed here.
// Not seen: what gate-commands.js does not read, a git alias, a script file, a clone or a tag the same command makes,
// gh pr checkout, and GitHub's own API.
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
// moved: the commit each branch that a call made or moved is on then; at: the same for a folder on no branch it knows.
// null where that commit cannot be read beforehand. lost: any branch may have moved
// was: the branch each folder was on before its last checkout or switch here, for `git checkout -`
const fresh = () => ({ on: new Map(), was: new Map(), repos: new Map(), orphans: new Set(), trees: new Map(), at: new Map(), fetched: false, lost: false });
const topOf = (dir) => (dir && fs.existsSync(dir) && git(dir, ['rev-parse', '--show-toplevel'])) || dir;
const home = (state, dir) => { for (const [t, from] of state.trees) if (dir === t || (dir || '').startsWith(t + path.sep)) return { key: t, dir: from }; return { key: topOf(dir), dir }; };
function branchAt(state, dir) {
  if (dir === null) return '$';
  const h = home(state, dir);
  if (state.on.has(h.key)) return state.on.get(h.key);
  return fs.existsSync(dir) ? git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : null;
}
const withBranch = (w, state, shell) => w.replace(/\$\{__branch\}/g, (all) => { const b = branchAt(state, shell); return b && b !== '$' ? b : all; });
// the branches the calls made and moved in the repository a folder belongs to: another one has its own of the same names
function branchesOf(state, dir) {
  const common = dir && fs.existsSync(dir) ? git(dir, ['rev-parse', '--git-common-dir']) : null;
  const key = common ? fs.realpathSync(path.resolve(dir, common)) : dir;
  if (!state.repos.has(key)) state.repos.set(key, { made: new Set(), moved: new Map() });
  return state.repos.get(key);
}
// the commit a word stands for after the calls before this one, or null
function commitOf(state, dir, word = 'HEAD') {
  const h = home(state, dir);
  const [, name, rest] = /^([^~^]*)(.*)$/s.exec(word.replace(/^refs\/heads\//, ''));
  const on = branchAt(state, dir);
  const own = ['HEAD', '@'].includes(name);
  const onOne = on && on !== '$';
  let v = own && !onOne ? state.at.get(h.key) : branchesOf(state, h.dir).moved.get(own ? on : name);
  if (v === null || !fs.existsSync(h.dir)) return null;
  if (v === undefined) {
    if ((own && on === '$') || (name.includes('@{') && (state.fetched || state.on.has(h.key)))) return null;
    // what a fetch before it brings is not here yet; a newer main is main all the same
    if (state.fetched && (name === 'FETCH_HEAD' || (name !== `origin/${state.main()}` && git(h.dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/${name.replace(/^refs\/remotes\//, '')}`]) !== null))) return null;
    v = own ? (onOne ? `refs/heads/${on}` : 'HEAD') : name;
  }
  return git(h.dir, ['rev-parse', '--verify', '--quiet', `${v}${rest}^{commit}`]);
}
// Follows one call. A branch it names counts when the call can only succeed: one that is there, or a new one that is
// not. Anything else leaves the branch unknown, since the push may run although the call failed.
function follow(state, g, cds, cwd) {
  if (!['checkout', 'switch', 'branch', 'worktree', 'reset', 'update-ref', 'fetch'].includes(g.verb)) return;
  const { shell, at } = placeOf(g, cds, cwd);
  if (at === null) return;
  const args = g.args.map((w) => withBranch(expand(w, shell), state, shell));
  const h = home(state, at);
  const has = (ref) => fs.existsSync(h.dir) && git(h.dir, ['rev-parse', '--verify', '--quiet', ref]) !== null;
  const repo = branchesOf(state, h.dir);
  const isBranch = (b) => repo.made.has(b) || has(`refs/heads/${b}`);
  const named = args.filter((w) => w === '-' || w[0] !== '-');
  const commit = (w) => commitOf(state, at, w);
  const move = (v) => { const b = branchAt(state, at); if (b && b !== '$') repo.moved.set(b, v); else state.at.set(h.key, v); };
  if (g.verb === 'fetch') {
    state.fetched = true;
    for (const w of named.slice(1)) {
      const to = (w.split(':')[1] || '').replace(/^refs\/heads\//, '');
      if (/[*$`]/.test(to) && !to.startsWith('refs/')) state.lost = true; else if (to) repo.moved.set(to, null);
    }
    return;
  }
  if (g.verb === 'update-ref') {
    const [ref, to] = args.filter((w, i) => w[0] !== '-' && args[i - 1] !== '-m');
    if (args.includes('--stdin') || UNREAD.test(ref || '')) state.lost = true;
    else if (to === undefined || args.includes('-d')) return;
    else if (ref === 'HEAD') move(commit(to));
    else repo.moved.set(ref.replace(/^refs\/heads\//, ''), commit(to));
    return;
  }
  if (g.verb === 'reset') {
    const end = args.indexOf('--');
    const to = (end < 0 ? args : args.slice(0, end)).filter((w) => w[0] !== '-');
    if (to.length !== 1 || (end >= 0 && end < args.length - 1)) return; // files, or where it is
    const v = commit(to[0]);
    if (v === null && fs.existsSync(path.resolve(at, to[0]))) return;
    move(args.every((w) => w[0] !== '-' || /^(?:-q|--(?:quiet|soft|mixed|hard)?)$/.test(w)) ? v : null);
    return;
  }
  if (g.verb === 'worktree') {
    if (args[0] !== 'add') return;
    const b = args.findIndex((w) => /^-[a-z]*[bB]$/.test(w));
    const rest = args.filter((w, i) => i && w[0] !== '-' && i !== b + 1);
    if (!rest[0] || UNREAD.test(rest[0])) return;
    const dir = path.resolve(at, rest[0]);
    state.on.set(dir, UNREAD.test(args[b + 1] || '') ? '$' : b > 0 ? args[b + 1] : rest[1] === undefined ? path.basename(dir) : isBranch(rest[1]) ? rest[1] : null);
    state.trees.set(dir, h.dir);
    const name = b > 0 ? args[b + 1] : path.basename(dir);
    if (b < 0 && rest[1] !== undefined) state.at.set(dir, commit(rest[1]));
    else if (!isBranch(name) || (b > 0 && args[b].endsWith('B'))) repo.moved.set(name, commit(rest[1]));
    return;
  }
  if (g.verb === 'branch') {
    if (args.some((w) => /^(?:-[a-z]*[mM]|--move)$/.test(w))) {
      const [a, b] = named;
      if (a) repo.moved.set(b || a, commit(b && a));
      if (b === undefined || a === branchAt(state, at) || UNREAD.test(a)) state.on.set(h.key, UNREAD.test(b === undefined ? a || '$' : a + b) ? '$' : b || a);
    } else if (named[0] && args.every((w) => w[0] !== '-' || /^(?:-[fcCtq]+|--(?:force|copy|quiet|track(?:=.*)?|no-track))$/.test(w))) {
      const copy = args.some((w) => /^(?:-[a-z]*[cC]|--copy)$/.test(w));
      const [to, from] = copy && named[1] ? [named[1], named[0]] : named;
      if (!isBranch(to) || args.some((w) => /^(?:-[a-z]*[fC]|--force)/.test(w))) repo.moved.set(to, commit(from));
      repo.made.add(to);
    }
    return;
  }
  const before = branchAt(state, at);
  const was = commit();
  const put = (b) => { state.was.set(h.key, state.orphans.has(before) ? '$' : before); state.on.set(h.key, b); state.at.delete(h.key); };
  const cut = args.indexOf('--');
  const make = args.findIndex((w) => /^(?:-[a-z]*[bBcC]|--create|--force-create|--orphan)$/.test(w.split('=')[0]));
  if (make >= 0 && (cut < 0 || make < cut)) {
    const name = args[make].includes('=') ? args[make].split('=')[1] : args[make + 1] || '$';
    const forced = /^(?:-[a-z]*[BC]$|--force-create)/.test(args[make]);
    const [start] = args.filter((w, i) => (cut < 0 || i < cut) && (w === '-' || w[0] !== '-') && (args[make].includes('=') || i !== make + 1));
    if (forced || !isBranch(name)) repo.moved.set(name, /^--orphan/.test(args[make]) ? null : start === undefined ? was : commit(start));
    put(UNREAD.test(name) || (!forced && isBranch(name)) ? '$' : name);
    // git writes down no move for a branch with no commit yet, so the one before it is not the last one here
    if (/^--orphan/.test(args[make])) { state.was.set(h.key, '$'); state.orphans.add(name); }
    repo.made.add(name);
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
  const to = name === '-' ? null : commit(name);
  if (args.some((w) => /^(?:-d|--detach)$/.test(w))) { put(null); state.at.set(h.key, to); }
  else if (['HEAD', '@'].includes(name)) return;
  else if (name === '-') put(last());
  else if (args.some((w) => /^(?:-t|--track(?:=direct)?)$/.test(w))) {
    // makes the local branch the remote one is named for; it fails where that is there already
    const r = remotes().find((x) => name.startsWith(`${x}/`));
    const b = r && has(`refs/remotes/${name}`) ? name.slice(r.length + 1) : null;
    // <remote>/HEAD stands for the default branch, and git makes no local branch of it: the folder stays where it was
    put(b && b !== 'HEAD' && !isBranch(b) ? b : '$');
    if (b && b !== 'HEAD') { if (!isBranch(b)) repo.moved.set(b, to); repo.made.add(b); }
  } else if (isBranch(name)) put(name);
  else if (g.verb === 'checkout' && fs.existsSync(path.resolve(at, name))) return;
  // a branch exactly one remote has is made here under the same name, unless git is told not to guess
  else if (!UNREAD.test(name) && !args.includes('--no-guess') && !has(name) && remotes().filter((r) => has(`refs/remotes/${r}/${name}`)).length === 1 && git(h.dir, ['config', '--type=bool', '--get', 'checkout.guess']) !== 'false') { repo.moved.set(name, commit(`${remotes().find((r) => has(`refs/remotes/${r}/${name}`))}/${name}`)); put(name); repo.made.add(name); }
  else { put('$'); if (g.verb === 'checkout') state.at.set(h.key, to); }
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

// Where the push goes and which refs it takes by itself, each as git maps it, <branch sent>:<branch written> where the
// two can differ: { keys: [key] | null when unread, refs, all, current }. made: the branches a call before it makes
function read(p, { dir, globals, current, made = new Set() }) {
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
  const how = one('push.default');
  const short = (b) => b.replace(/^(?:refs\/)?heads\//, '');
  // a branch named alone goes where remote.<name>.push sends it, else, with push.default upstream, to the one it follows
  const mapped = (ref) => {
    const b = short(ref.replace(/^\+/, ''));
    if (/^\^|:/.test(ref) || ['HEAD', '@'].includes(b)) return ref;
    for (const m of cfg.get(`remote.${name}.push`) || []) {
      const [from, to] = m.replace(/^\+/, '').split(':');
      const [head, tail] = short(from).split('*');
      if (to && (tail === undefined ? b === head : b.startsWith(head) && b.endsWith(tail) && b.length >= head.length + tail.length)) return `${ref}:${to.replace('*', tail === undefined ? '*' : b.slice(head.length, b.length - tail.length))}`;
    }
    if (how !== 'upstream' && how !== 'tracking') return ref;
    const follows = one(`branch.${b}.merge`);
    // one that is made here may follow the branch it is made from
    return follows ? `${ref}:${follows}` : made.has(b) ? `${ref}:$followed` : ref;
  };
  if (p.refs.length && !p.flags.has('delete')) out.refs = p.refs.map((r, i) => (p.refs[i - 1] === 'tag' ? r : mapped(r)));
  if (p.refs.length || out.all || p.flags.has('tags')) return out;
  if (lost) return { ...out, bare: true };
  if (cfg.has(`remote.${name}.push`)) return { ...out, refs: cfg.get(`remote.${name}.push`) };
  if (one(`remote.${name}.mirror`) === 'true' || how === 'matching') return { ...out, all: true };
  if (how === 'nothing' || !current) return out;
  if (current === '$') return { ...out, bare: true };
  return { ...out, refs: [mapped(current)] };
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

// git verbs that make a commit, so that what a push after them sends is not there yet to be asked about
const MAKES = ['commit', 'merge', 'pull', 'rebase', 'cherry-pick', 'revert', 'am'];

// null, or why a push in these calls is refused and what to do instead. pushes (a list): filled with what testsProblem
// asks about, each push that may go to the product.
function pushProblem(calls, who, { cwd, pushes = [] } = {}) {
  let known = null;
  const state = { ...fresh(), main: () => (known = known || repositories(who)).branches[0] };
  const made = new Set(); // the folders an earlier call makes a commit in
  until = Date.now() + ALL_MS;
  late = false;
  for (const words of calls) {
    const g = gitOf(words);
    if (!g) continue;
    const from = cwd || who.roleDir || process.cwd();
    const p = pushOf(g);
    if (!p) {
      if (MAKES.includes(g.verb)) {
        const { at } = placeOf(g, words.cds, from);
        made.add(home(state, at).key);
        branchesOf(state, home(state, at).dir).moved.set(branchAt(state, at), null);
      }
      follow(state, g, words.cds, from);
      continue;
    }
    if (p.flags.has('dry-run')) continue;
    known = known || repositories(who);
    const { shell, at, globals } = placeOf(g, words.cds, from);
    const plain = (w) => withBranch(expand(w, shell), state, shell);
    if (p.remote) p.remote = plain(p.remote);
    p.refs = p.refs.map(plain);
    if (words.fed) p.refs.push('$fed'); // xargs adds refs that are not written here
    const t = read(p, { dir: at === null ? null : home(state, at).dir, globals,
      current: globals.some((x) => x.startsWith('--git-dir')) && at !== null ? git(at, [...globals, 'symbolic-ref', '--quiet', '--short', 'HEAD']) : branchAt(state, at),
      made: at === null ? undefined : branchesOf(state, home(state, at).dir).made });
    if (late) Object.assign(t, { keys: null, bare: t.bare || !p.refs.length }); // what git did not say in time is not known
    if (t.keys && !t.keys.some((k) => known.product.has(k) && !known.planning.has(k))) continue;
    const refs = t.refs.filter((r, i) => r !== 'tag' && t.refs[i - 1] !== 'tag');
    if (!p.flags.has('delete')) {
      const h = home(state, at);
      const product = [...known.product].filter((k) => !known.planning.has(k));
      pushes.push({ keys: t.keys && t.keys.filter((k) => product.includes(k)), product, plan: !t.keys && known.planning.has(originKey(h.dir)), lost: at === null || globals.some((x) => UNREAD.test(x)), refs, remote: p.remote, current: t.current, dir: h.dir, globals, branch: known.branches[0], made: made.has(h.key) || state.lost, moved: new Map(branchesOf(state, h.dir).moved),
        // the commit of a folder on no known branch; null when a call before took it there and it cannot be read
        at: t.current && t.current !== '$' ? undefined : state.at.has(h.key) ? state.at.get(h.key) : state.on.has(h.key) ? null : undefined });
    }
    const hits = t.all ? ['yes'] : t.bare ? ['unread'] : refs.map((r) => writes(r, known.branches, t.current)).filter(Boolean);
    if (!hits.length) continue;
    const own = `git push origin HEAD:team/${who.instance}`;
    if (t.keys && hits.includes('yes')) return `this push would update ${known.branches.join(' or ')} of the product repository, which changes only by a reviewed pull request through the merge gate.\nPush your own branch (${own}) and open a pull request; the Delivery Manager merges it.`;
    if (late) return `this push cannot be read: git did not answer in time, and it could update ${known.branches.join(' or ')} of the product repository.\nPush your own branch by name (${own}), or run it again when git answers.`;
    return `this push cannot be read: ${t.keys ? 'the branch it writes' : 'the repository it goes to'} is not written out, and it could update ${known.branches.join(' or ')} of the product repository.\nWrite it out, with no variable and no $(...): git -C <folder> push <remote> HEAD:<branch>.`;
  }
  return null;
}

// ---- whether what a push sends was tested (scripts/check.js) ----
// null, or why the pushes pushProblem let through wait for a test run and the command that makes it. It reads the records
// this host keeps (scripts/lib/checks.js) and git, inside the time pushProblem began with, and runs no test. notes
// (role-gate.js goAhead): what is said and recorded of a push that goes without a pass.
function testsProblem(pushes, who, { notes = [], env = process.env } = {}) {
  const K = require('../../scripts/lib/checks.js');
  const { scriptCommand } = require('../../scripts/lib/launcher.js');
  const { shellPath } = require('../../scripts/lib/plugin-root.js');
  const { DOC, isTestFile } = require('../../scripts/lib/test-command.js');
  const short = (s) => String(s).slice(0, 12);
  const unchecked = (why) => { notes.push({ id: 'this push', unchecked: 'whether its tests pass', why }); };
  const testedDocs = Array.isArray((who.team || {}).tested_docs) ? who.team.tested_docs.filter((x) => typeof x === 'string') : [];
  for (const p of pushes) {
    const ask = (...a) => (p.dir && fs.existsSync(p.dir) ? git(p.dir, [...p.globals, ...a]) : null);
    for (const ref of p.refs) {
      const r = ref.replace(/^\+/, '');
      const cut = r.lastIndexOf(':');
      const src = cut < 0 ? r : r.slice(0, cut);
      const dst = (cut < 0 ? r : r.slice(cut + 1)).replace(/^refs\/heads\//, '');
      if (!src || src[0] === '^' || /^refs\/tags\//.test(dst) || /^wip\/./.test(dst === 'HEAD' || dst === '@' ? p.current || '' : dst)) continue;
      const [, start, rest] = /^([^~^]*)(.*)$/s.exec(src);
      const here = ['HEAD', '@', p.current].includes(start);
      const name = String((here ? p.current : start) || '').replace(/^refs\/heads\//, '');
      const known = here && p.at !== undefined ? p.at : p.moved.get(name); // the commit a call before this one put there
      let made = p.made || known === null;
      // a tag goes to the tags, unless a destination is written
      if (cut < 0 && !here && !p.moved.has(name) && ask('rev-parse', '--verify', '--quiet', `refs/heads/${src}`) === null && ask('rev-parse', '--verify', '--quiet', `refs/tags/${src}`) !== null) continue;
      const folders = [...new Set([...(p.keys || p.product), originKey(p.dir)].filter(Boolean))].map((k) => K.folderOf(env, k)); // check.js files them under the origin
      const records = folders.flatMap((f) => K.read(f)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const passes = records.some((x) => x.result === 'pass');
      if (late) { unchecked('git did not answer in time'); continue; }
      const to = UNREAD.test(dst) || ['HEAD', '@'].includes(dst) ? `team/${who.instance}` : dst;
      const unread = (what, how) => `this push cannot be read: the ${what} is not written out, so whether it was tested is not known.\nWrite ${how} out, with no variable and no $(...): git ${p.lost ? '-C <folder> ' : ''}push ${p.keys && !UNREAD.test(p.remote || '') ? p.remote || 'origin' : '<remote>'} HEAD:${to}, or <full commit sha>:refs/heads/${to} for a commit that is not checked out.`;
      if (!made && !known && (p.lost || UNREAD.test(src) || p.current === '$')) {
        const what = p.lost ? 'folder it runs in' : 'commit it sends';
        if (passes) return unread(what, p.lost ? 'the folder' : 'the branch or the commit');
        unchecked(`the ${what} is not written out`);
        continue;
      }
      if (src.includes('*')) {
        if (passes) return `this push sends every branch that ${r} matches, and a test run is of one commit.\nPush your own branch by name: git push origin HEAD:team/${who.instance}.`;
        unchecked('it names no one commit');
        continue;
      }
      const read = (name) => (ask('log', '-1', '--format=%H %T', name, '--') || '').split(' ');
      const [head, tree] = read(known ? `${known}${rest}` : here && p.current && p.current !== '$' ? `refs/heads/${p.current}${rest}` : src);
      if (late) { unchecked('git did not answer in time'); continue; }
      made = made || (Boolean(known) && !head);
      if (!head && !made) continue; // no such commit: git itself refuses
      const main = `refs/remotes/origin/${p.branch}`;
      const from = ask('merge-base', main, head);
      if (from === head && !made) continue; // main has it already
      const v = K.find(records, head, tree);
      if (!made) {
        if (v && v.result === 'pass') {
          const now = ask('rev-parse', '--verify', '--quiet', main);
          if (v.base && now && now !== v.base && ask('merge-base', v.base, now) === v.base) notes.push({ tell: `${short(head)} passed its tests merged into ${p.branch} at ${short(v.base)}; ${p.branch} has moved since, so GitHub tests it with a newer one.` });
          continue;
        }
        // a renamed file counts under both names, and no name is quoted
        const files = from ? ask('diff', '--name-only', '--no-renames', '-z', from, head) : null;
        if (files !== null && files.split('\0').filter(Boolean).every((f) => DOC.test(f) && !isTestFile(f, testedDocs))) continue;
        const may = folders.map((f) => K.allowed(f, head)).find(Boolean);
        if (may) { notes.push({ tell: `${may.by} allowed ${short(head)} to be pushed without a passing test run: ${may.reason}` }); continue; }
      }
      const cmd = `\`${scriptCommand('check.js', who.root)} run${made ? (here ? '' : ` ${name}`) : head === ask('rev-parse', 'HEAD') ? '' : ` ${head}`} --in ${shellPath(p.dir)}\``;
      const how = `Run it in the background, since it takes as long as the whole suite, and push when it says pass: ${cmd}`;
      if (late) { unchecked('git did not answer in time'); continue; }
      if (!passes) { notes.push({ tell: `no tests of ${made ? 'what this pushes' : short(head)} are on record. This push goes, since no test run of this product has passed on this host yet; after the first one, a push without a pass is refused. ${how}` }); continue; }
      if (made) return `this command makes or moves the commit it pushes, so its tests are not known.\nDo that first, on its own. Then: ${how.replace(/^R/, 'r')}`;
      if (!p.keys && p.plan) { unchecked('the repository it goes to is not written out, and it is sent from the plan\'s'); continue; }
      if (!p.keys && !(v && v.result)) return unread('repository it goes to', 'the remote');
      if (v && v.result === 'cannot') { unchecked(`the tests could not run on this host (${String(v.why).split('\n')[0].slice(0, 160)})`); continue; }
      const failed = v && v.result === 'fail' ? ` Its last run failed: ${[...(v.failed || []).slice(0, 3), ...(v.failed && v.failed.length ? [] : [v.why])].join('; ')}.` : '';
      return `no passing test run of ${short(head)} is on record, and a pull request must not go red.${failed}\n${how}. If the tests cannot pass here for a reason that is not this change, tell the Delivery Manager, who can allow this head.`;
    }
  }
  return null;
}

// the name a checkout's own repository goes by here, for the records of what was tested (scripts/check.js)
const repositoryOf = (dir) => { until = Date.now() + ALL_MS; late = false; return originKey(dir) || keyOf(dir); };

module.exports = { pushOf, pushProblem, testsProblem, repositoryOf };
