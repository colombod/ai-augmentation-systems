// scripts/lib/follow-main.js — brings a checkout up to date with its origin, and nothing else: a fetch and a
// fast-forward. Two callers: a gate's read of the project (lib/gate-context.js freshRoot) and the host's hourly look
// (scripts/upgrade-teams.js followProjects). It runs where nobody watches, so when the folder or the incoming change
// is unusual it refuses before anything is written and says why; it recovers nothing.
//   - Only a fast-forward. Never a stash, reset, clean, checkout, commit or force.
//   - A local file at a path the update touches (changed, staged, deleted, untracked or ignored) refuses the whole
//     update. git checks the same again itself, --no-overwrite-ignore included (by default it replaces an ignored file
//     without a word). What neither can see is a write in the milliseconds between git's check and its own write.
//   - Refused as well: work under way (a merge, a rebase, a held lock); local commits; a change that touches a nested
//     repository (git deletes the folder, commits that were never pushed included, when a file takes its place); a
//     folder it could not write; a path that goes through a configured filter (LFS too: a filter can fail halfway, or
//     be a script the same update replaces); a team.json that newly gives every session bypassPermissions.
//   - No hook runs: a post-merge hook that installs or imports is right for a person who typed git pull, and a surprise
//     here. No setting of the project makes this anything but a fast-forward, and HEAD is read again before it is said.
//   - Nobody is asked for a password, the network has a time limit, and a command stopped at its limit takes what it
//     started with it.
const fs = require('fs');
const path = require('path');

const PINS = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'merge.autoStash=false', 'pull.twohead=recursive', 'submodule.recurse=false', 'gc.auto=0', 'maintenance.auto=false', 'credential.interactive=false'].flatMap((c) => ['-c', c]);
const AT_WORK = { MERGE_HEAD: 'a merge is under way there', 'rebase-merge': 'a rebase is under way there', 'rebase-apply': 'a rebase is under way there', CHERRY_PICK_HEAD: 'a cherry-pick is under way there', REVERT_HEAD: 'a revert is under way there', BISECT_LOG: 'a bisect is under way there' };
const TEAM = '.delivery/team/team.json';
// written before the merge and removed after it, so an update that stopped halfway, whatever stopped it, is known for
// what it is at the next look and its files are not taken for local edits
const PENDING = 'delivery-follow-pending';
const zs = (text) => text.split('\0').filter(Boolean);
const named = (files) => `${files.slice(0, 10).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const bypass = (text) => { try { return JSON.parse(text).permission_mode === 'bypassPermissions'; } catch (err) { return false; } };

// anyBranch: follow origin's copy of whatever branch is checked out (freshRoot); else only the remote's default branch,
// as the remote names it now, and only when it is the one checked out. allowBypass: a person's own run.
// -> { state, why?, files?, branch?, from?, to? }: 'updated' | 'current' | 'none' (no git checkout) | 'no-remote' |
//    'unreachable' | 'branch' | 'busy' | 'ahead' (nothing to bring in, local commits not pushed) | 'diverged' |
//    'overlap' | 'refused' | 'interrupted' (stopped halfway, now or before) | 'failed'
function followMain(dir, { env = process.env, anyBranch = false, allowBypass = false, netMs = 20e3, again = true } = {}) {
  if (!dir || !fs.existsSync(path.join(dir, '.git'))) return { state: 'none' };
  // a GIT_DIR of the caller would point these at another repository; the owner's transport and config settings stay
  // (the pins above win over them). English, because git's list of the files in the way is read from its message
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX)$/.test(k) && k !== 'SSH_ASKPASS'));
  Object.assign(clean, { GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'never', LC_ALL: 'C' });
  const git = (args, { timeout = 60e3, input, extra = {} } = {}) => {
    const r = require('child_process').spawnSync('git', ['-C', dir, ...PINS, ...args], { encoding: 'utf8', timeout, input: input || '', env: { ...clean, ...extra }, maxBuffer: 256 * 1024 * 1024, detached: true });
    // its own process group, so an ssh or a filter that git left behind when it was stopped is stopped too
    if (r.error && r.pid) { try { process.kill(-r.pid, 'SIGKILL'); } catch (err) { /* all gone */ } }
    const err = String(r.stderr || '');
    const verb = `git ${args.find((x, i) => x !== '-c' && args[i - 1] !== '-c')}`;
    const line = err.split('\n').find((l) => /^(fatal|error):/.test(l)) || err.split('\n').find((l) => l.trim()) || (r.error && r.error.message) || `${verb} ${r.signal ? `was stopped by ${r.signal}` : `exited ${r.status}`}`;
    // an address may carry a login: it is never repeated
    return { ok: r.status === 0 && !r.error, raw: String(r.stdout || ''), out: String(r.stdout || '').trim(), err, why: r.error && r.error.code === 'ETIMEDOUT' ? `${verb} did not finish within ${Math.round(timeout / 1000)} s` : line.trim().replace(/\/\/[^/@\s]+@/g, '//').slice(0, 200) };
  };
  const at = git(['rev-parse', '--absolute-git-dir']);
  const common = git(['rev-parse', '--git-common-dir']);
  if (!at.ok || !common.ok) return { state: 'failed', why: at.why };
  if (!git(['remote', 'get-url', 'origin']).ok) return { state: 'no-remote' };
  const branch = git(['symbolic-ref', '--quiet', 'HEAD']).out.replace(/^refs\/heads\//, '');
  const pending = path.join(at.out, PENDING);
  const noted = () => { try { return JSON.parse(fs.readFileSync(pending, 'utf8')) || {}; } catch (err) { return {}; } };
  const working = () => {
    // between git's last write and its move of HEAD no lock is held, and the files look like local changes
    const n = noted();
    if (n.pid && n.pid !== process.pid && Date.now() - n.at < 10 * 60e3 && alive(n.pid)) return { state: 'busy', why: 'another update of this folder is under way' };
    const f = Object.keys(AT_WORK).find((n) => fs.existsSync(path.join(at.out, n)));
    if (f) return { state: 'busy', why: AT_WORK[f] };
    const lock = ['index.lock', 'HEAD.lock', 'ORIG_HEAD.lock'].map((n) => path.join(at.out, n)).concat(path.join(path.resolve(dir, common.out), 'refs', 'heads', `${branch}.lock`)).find((p) => fs.existsSync(p));
    return lock ? { state: 'busy', why: `another git command holds ${path.basename(lock)}, or one that died left it there` } : null;
  };
  const busy = working();
  if (busy) return busy;
  const from = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!from.ok) return { state: 'failed', why: from.why };

  // A gate's read and the hourly look may meet here, or a person commits meanwhile: what was read is worth telling only
  // while HEAD is where it was and nobody is at work. HEAD moved: once more from the start, and then no more.
  const settle = (r, own) => {
    const busy1 = !own && working(); // asked first: an update that ends after this has moved HEAD, which is asked next
    if (busy1) return busy1;
    if (git(['rev-parse', '--verify', 'HEAD^{commit}']).out !== from.out) return again ? followMain(dir, { env, anyBranch, allowBypass, netMs, again: false }) : { state: 'busy', why: 'another git command moves its branch at the same time' };
    return r;
  };

  // what is not as HEAD has it, among paths ([{ path, added }]): changed, deleted or staged, or there although HEAD has none
  const local = (paths) => {
    const m = git(['ls-files', '-z', '-m', '-d']);
    const s = git(['diff-index', '--cached', '--name-only', '--no-renames', '-z', 'HEAD', '--']);
    if (!m.ok || !s.ok) return null;
    const changed = new Set([...zs(m.raw), ...zs(s.raw)]);
    const there = (p) => { try { return !fs.lstatSync(path.join(dir, p)).isDirectory(); } catch (err) { return false; } };
    return paths.filter((p) => changed.has(p.path) || (p.added && there(p.path))).map((p) => p.path);
  };
  // which of these files hold exactly what the commit has: the update wrote them. Any other may be somebody's work
  const written = (files, commit) => {
    const tree = new Map(zs(git(['ls-tree', '-r', '-z', commit]).raw).map((l) => [l.slice(l.indexOf('\t') + 1), l.split(/[ \t]/)]));
    if (!tree.size) return [];
    const stat = (p) => { try { return fs.lstatSync(path.join(dir, p)); } catch (err) { return null; } };
    const plain = files.filter((p) => tree.has(p) && !p.includes('\n') && stat(p) && stat(p).isFile());
    const ids = git(['hash-object', '--stdin-paths'], { input: plain.map((p) => `${p}\n`).join('') }).out.split('\n');
    const same = new Set(plain.filter((p, i) => ids[i] === tree.get(p)[2]));
    return files.filter((p) => same.has(p) || (!stat(p) && !tree.has(p)) || (stat(p) && stat(p).isSymbolicLink() && tree.has(p) && fs.readlinkSync(path.join(dir, p)) === git(['cat-file', 'blob', tree.get(p)[2]]).raw));
  };
  const halfway = (files, done, why) => {
    const rest = files.filter((p) => !done.includes(p));
    return { state: 'interrupted', branch, files, why: `an update of this folder was interrupted halfway${why ? ` (${why})` : ''}${done.length ? `; it wrote these files, which hold the update's content and nobody's edit: ${named(done)}. Once they are put back as HEAD has them, the next look goes on` : ''}${rest.length ? `; these are neither as HEAD nor as the update has them, so they may be somebody's work, to be kept: ${named(rest)}` : ''}` };
  };
  const before = noted();
  if (before.from === from.out && Array.isArray(before.paths)) {
    const left = local(before.paths) || [];
    const done = written(left, String(before.to));
    // no file of the update's, and it is not known to have stopped while it wrote: these are local changes like any other
    if (done.length || (left.length && before.why)) return settle(halfway(left, done, before.why));
  }
  try { fs.unlinkSync(pending); } catch (err) { /* none */ }

  if (!anyBranch) {
    const h = git(['ls-remote', '--symref', 'origin', 'HEAD'], { timeout: netMs });
    if (!h.ok) return { state: 'unreachable', why: h.why };
    const main = (/^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(h.out) || [])[1];
    if (!main) return { state: 'unreachable', why: 'its remote names no default branch' };
    if (branch !== main) return { state: 'branch', why: `${branch ? `the branch ${branch} is checked out there` : 'no branch is checked out there'}, not ${main}` };
  } else if (!branch) return { state: 'branch', why: 'no branch is checked out there' };
  const ref = `refs/remotes/origin/${branch}`;
  // the + is for the remote-tracking name alone, as in git's own default: the checked-out branch is never forced
  const f = git(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/heads/${branch}:${ref}`], { timeout: anyBranch ? netMs : netMs * 3 });
  if (!f.ok) return { state: 'unreachable', why: f.why };
  const to = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  if (!to.ok) return { state: 'failed', why: to.why };
  if (from.out === to.out) return { state: 'current', branch };
  if (!git(['merge-base', '--is-ancestor', from.out, to.out]).ok) {
    // HEAD was the remote's own tip once: nobody committed here, the remote's branch was rewritten
    if (git(['merge-base', '--fork-point', ref, from.out]).out === from.out) return { state: 'diverged', branch, why: `the remote's ${branch} was rewritten (a force-push): it no longer has the commit this folder is on, ${from.out.slice(0, 8)}` };
    const n = git(['rev-list', '--count', `${to.out}..${from.out}`]).out;
    const mine = `${n || 'some'} local commit${n === '1' ? ' is' : 's are'} not on the remote`;
    return git(['merge-base', '--is-ancestor', to.out, from.out]).ok ? { state: 'ahead', branch, why: mine } : { state: 'diverged', branch, why: `${mine}, and the remote has commits it does not have` };
  }

  // the incoming change, read whole before anything is written
  const refused = (why) => ({ state: 'refused', branch, why });
  const d = git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from.out, to.out]);
  if (!d.ok) return { state: 'failed', branch, why: d.why };
  const t = d.raw.split('\0');
  const paths = [];
  for (let i = 0; i + 1 < t.length; i += 2) { const [oldMode, newMode] = t[i].slice(1).split(' '); paths.push({ path: t[i + 1], nested: oldMode === '160000' || newMode === '160000', added: oldMode === '000000', gone: newMode === '000000' }); }
  const nested = paths.filter((p) => p.nested).map((p) => p.path);
  if (nested.length) return refused(`the update changes a nested repository (${named(nested)}), whose folder may hold work that is nowhere else`);
  if (branch.includes('=')) return refused(`the branch name ${branch} holds a "="`); // its own merge options could not be pinned
  // a team.json reached through a link: what mode it sets, and when that changes, does not show in the change
  if (!allowBypass && zs(git(['ls-tree', '-z', to.out, '--', '.delivery', '.delivery/team', TEAM]).raw).some((l) => l.startsWith('120000 '))) return refused(`${TEAM} is, or is reached through, a symbolic link in the update, so the permission mode it sets cannot be judged`);
  if (!allowBypass && paths.some((p) => p.path === TEAM) && bypass(git(['show', `${to.out}:${TEAM}`]).raw)) {
    let now = '';
    try { now = fs.readFileSync(path.join(dir, TEAM), 'utf8'); } catch (err) { now = ''; }
    if (!bypass(now)) return refused('the update sets permission_mode bypassPermissions in team.json, which lets every role session act without a permission check; it is not taken unattended: a person applies it by running upgrade-teams.js from a terminal, outside every role session');
  }
  const dirs = new Set(paths.map((p) => { let q = path.dirname(path.join(dir, p.path)); while (!fs.existsSync(q)) q = path.dirname(q); return q; }));
  const shut = [...dirs].filter((q) => { try { if (!fs.statSync(q).isDirectory()) return false; fs.accessSync(q, fs.constants.W_OK | fs.constants.X_OK); return false; } catch (err) { return true; } });
  if (shut.length) return refused(`the update writes in a folder that cannot be written: ${named(shut.map((q) => path.relative(dir, q) || '.'))}`);
  const drivers = new Set(zs(git(['config', '-z', '--name-only', '--get-regexp', '^filter\\..*\\.(smudge|process|clean|required)$']).raw).map((k) => k.replace(/^filter\./, '').replace(/\.[^.]*$/, '')));
  if (drivers.size) {
    // as the attributes stand here, and as the update brings them: an index of its own, read from the new tree
    const own = path.join(at.out, `${PENDING}.index.${process.pid}`);
    const input = paths.filter((p) => !p.gone).map((p) => `${p.path}\0`).join('');
    const extra = { GIT_INDEX_FILE: own };
    try {
      const reads = [git(['read-tree', to.out], { extra }), git(['check-attr', '--cached', '-z', '--stdin', 'filter'], { extra, input }), git(['check-attr', '-z', '--stdin', 'filter'], { input })];
      const bad = reads.find((r) => !r.ok);
      if (bad) return { state: 'failed', branch, why: bad.why };
      const hit = new Set();
      for (const r of reads.slice(1)) { const a = r.raw.split('\0'); for (let i = 0; i + 2 < a.length; i += 3) if (drivers.has(a[i + 2])) hit.add(`${a[i]} (${a[i + 2]})`); }
      if (hit.size) return refused(`the update brings files that go through a git filter: ${named([...hit])}; a filter can fail halfway or run a script the update itself brings, so a person or a role pulls this one`);
    } finally { for (const x of [own, `${own}.lock`]) { try { fs.unlinkSync(x); } catch (err) { /* none */ } } }
  }
  const mine = local(paths);
  if (!mine) return { state: 'failed', branch, why: 'its local changes could not be read' };
  const overlap = (files) => ({ state: 'overlap', branch, files, why: `local files are in the way of the update: ${named(files)}` });
  if (mine.length) return settle(overlap(mine));
  const ready = { state: 'ready' };
  const late = settle(ready); // the reads took time
  if (late !== ready) return late;
  const note = (why) => fs.writeFileSync(pending, JSON.stringify({ pid: process.pid, at: Date.now(), from: from.out, to: to.out, ...(why ? { why } : {}), paths: paths.map(({ path: p, added }) => ({ path: p, ...(added ? { added } : {}) })) }));
  try { note(); } catch (err) { return refused(`its git folder cannot be written (${err.code || err.message})`); }
  // the limit is only for a git that hangs
  const m = git(['-c', `branch.${branch}.mergeOptions=--ff-only`, 'merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '--no-squash', '--quiet', to.out], { timeout: 5 * 60e3 });
  const head = git(['rev-parse', '--verify', 'HEAD^{commit}']).out;
  const done = () => { try { fs.unlinkSync(pending); } catch (err) { /* gone */ } };
  if (head === to.out) { done(); return { state: 'updated', branch, from: from.out, to: to.out }; }
  if (head !== from.out) return settle({ state: 'failed', branch, why: m.why });
  const left = local(paths);
  if (!left || left.length) { try { note(m.why); } catch (err) { /* the first note stands */ } return settle(halfway(left || paths.map((p) => p.path), written(left || [], to.out), m.why), true); }
  done();
  // git refused before it wrote: a folder or a link where the update has a file, or the other way round
  const files = m.err.split('\n').filter((l) => l.startsWith('\t')).map((l) => l.trim());
  return settle(files.length ? overlap(files) : { state: 'failed', branch, why: m.why });
}

module.exports = { followMain, bypass };
