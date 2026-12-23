// scripts/lib/push-hook.js — git's push-to-checkout hook for a shared project folder with no remote. The roles push
// straight into that folder (receive.denyCurrentBranch=updateInstead), and git by itself refuses every such push while
// any tracked file there is modified, which the records the plugin's own tools write there nearly always are. The hook
// updates only the files the push changes and leaves every other modified or staged file as it is.
// prepare-role.js puts it there, so both set-up (start.js) and every upgrade (upgrade-teams.js) do. It goes where git
// looks: bd points core.hooksPath at .beads/hooks. A hook that is not this one is never replaced.
const fs = require('fs');
const path = require('path');

const NAME = 'push-to-checkout';
const MARK = '# delivery plugin: written by scripts/lib/push-hook.js and rewritten on upgrade; take this line out to keep a version of your own';
const HOOK = `#!/bin/sh
${MARK}
# A push arrives for the branch checked out here. $1 is the commit it brings.
refuse() { echo "refused by the shared project folder: $1" >&2; exit 1; }
behind="it has commits yours does not: git pull --rebase in your clone, then push again"
folder=$(git rev-parse --show-toplevel)
# A tool may commit here while this runs, so the commit it began from is read once: judged against the newer one,
# read-tree would take the tool's commit out of the files again.
from=$(git rev-parse HEAD) && git merge-base --is-ancestor "$from" "$1" || refuse "$behind"
git update-index -q --refresh >/dev/null 2>&1
if why=$(LC_ALL=C git read-tree -u -m "$from" "$1" 2>&1); then
  [ "$(git rev-parse HEAD)" = "$from" ] && exit 0
  git read-tree -u -m "$1" HEAD # git will refuse the push now: take its files out again
  refuse "$behind"
fi
case $why in *index.lock*) refuse "another git is at work there: push again in a moment" ;; esac
file=$(printf '%s\\n' "$why" | sed -n "s/^[^']*'\\(.*\\)'.*/\\1/p" | head -n 1)
[ -n "$file" ] || refuse "$(printf '%s' "$why" | head -n 1)"
refuse "$file has changes there that nobody committed, and this push changes it too: ask the team whose edit it is before anything else, then have it committed there (git -C '$folder' add -- '$file' && git -C '$folder' commit -m records -- '$file'), then git pull --rebase in your clone and push again"
`;

// Puts the hook in place, or rewrites an older one of ours. git: (dir, ...args) => output, throwing on failure.
// Returns null, or what kept it out, for the caller to say; it never throws.
function ensurePushHook(root, git) {
  try {
    const ask = (...a) => { try { return git(root, ...a); } catch (err) { return null; } };
    const top = ask('rev-parse', '--show-toplevel');
    if (!top || fs.realpathSync(top) !== fs.realpathSync(root)) return null; // no checkout of its own: nobody pushes here
    const real = fs.realpathSync(root);
    const at = (p) => path.resolve(real, git(root, 'rev-parse', '--git-path', p));
    const inside = (dir, p) => { const r = path.relative(dir, p); return r !== '' && !r.startsWith('..') && !path.isAbsolute(r); };
    const dir = at('hooks');
    const gitDir = path.resolve(real, git(root, 'rev-parse', '--git-common-dir'));
    const canon = (p) => { try { return fs.realpathSync(p); } catch (err) { return p; } };
    // a hooks folder outside the project serves other repositories too
    if (!inside(real, canon(dir)) && !inside(canon(gitDir), canon(dir))) return `git takes this folder's hooks from ${dir}, outside the project, so no ${NAME} hook was added: a push here is refused while any tracked file is modified`;
    // git looks for a relative one from the folder a hook runs in, and this hook runs in the git directory
    const set = ask('config', '--type=path', '--get', 'core.hooksPath');
    if (set && !path.isAbsolute(set.trim())) return `core.hooksPath is ${set.trim()} here, a relative path, which git does not find when a push arrives, so no ${NAME} hook was added: a push here is refused while any tracked file is modified. Set it whole: git -C '${real}' config core.hooksPath '${path.resolve(real, set.trim())}', then prepare the role again`;
    const file = path.join(dir, NAME);
    const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (have !== null && !have.includes(MARK)) return `${file} is not the plugin's and was left as it is: a push here may be refused while any tracked file is modified`;
    if (have !== HOOK) {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, HOOK, { mode: 0o755 });
      fs.renameSync(tmp, file);
    }
    // .beads/hooks is tracked: this one is the folder's own, so git is told, here only, not to list it
    if (inside(real, canon(dir)) && !inside(canon(gitDir), canon(dir)) && ask('check-ignore', '-q', '--no-index', '--', file) === null) {
      const exclude = at('info/exclude');
      const had = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.writeFileSync(exclude, `${had}${had && !had.endsWith('\n') ? '\n' : ''}/${path.relative(real, path.join(canon(dir), NAME)).split(path.sep).join('/')}\n`);
    }
    return null;
  } catch (err) { return `the ${NAME} hook could not be written (${err.message}): a push here is refused while any tracked file is modified`; }
}

module.exports = { ensurePushHook };
