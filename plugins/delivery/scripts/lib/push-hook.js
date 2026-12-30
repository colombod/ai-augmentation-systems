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
# git moves the branch after this hook ends, and refuses to if a tool committed here in between. So each push is recorded
# before it writes (the commit it began from, the one it brings, its process), and the next push undoes one that did not land.
mark=$(git rev-parse --absolute-git-dir)/delivery-push left='' tries=30
save() { printf '%s\\n' "$left" "$1" > "$mark.$$" && mv -f "$mark.$$" "$mark" || refuse "$mark cannot be written"; }
wrote() { git -c core.quotePath=false diff-tree -r --name-only "$1" "$2"; }
again() { n=$((n + 1)); [ $n -lt $tries ] && { sleep 0.1 2>/dev/null || sleep 1; }; }
undo() { # takes nothing out when a file of that push was edited or deleted here since, or another is staged as it was then
  git update-index -q --refresh >/dev/null 2>&1
  names=$(wrote "$1" "$2") && [ -z "$({ echo "$names"; git -c core.quotePath=false diff-files --name-only; } | sort | uniq -d)" ] || return 1
  [ -z "$({ git -c core.quotePath=false diff-index --cached --name-only HEAD --; d=$(git -c core.quotePath=false diff-index --cached --name-only "$2" --); printf '%s\\n' "$d" "$d" "$names" "$names"; } | sort | uniq -u)" ] || return 1
  n=0; until why=$(git read-tree -u -m "$2" HEAD 2>&1); do case $why in *index.lock*) again || return 1 ;; *) return 1 ;; esac; done
}
# A commit of named paths reads the index before it locks it, and writes what it read back over a push that landed in
# between: a file then holds one side of the push and the index the other. Nobody made that, so the index follows the file.
# A push that landed is put right only one way: the other way is somebody's undoing of it in the file, not yet staged.
heal() { # $1 the commit a push began from, $2 the one it brought, $3 how it ended
  how=$3 fix=$(GIT_DIR=$(git rev-parse --absolute-git-dir); export GIT_DIR GIT_WORK_TREE="$folder"; cd "$folder" || exit # this hook runs in the git directory
  git -c core.quotePath=false diff-tree -r --no-renames "$1" "$2" | while IFS="$(printf '\\t')" read -r meta path; do
    set -- $meta
    zero=$(echo "$3" | tr 0-9a-f 0) file=
    [ -e "$path" ] && file=$(git hash-object -- "$path" 2>/dev/null)
    idx=$(git --literal-pathspecs ls-files -s -- "$path" | cut -d' ' -f2)
    if [ "\${idx:-$zero}" = "$3" ] && [ "\${file:-$zero}" = "$4" ]; then printf '%s %s\\t%s\\n' "$2" "$4" "$path"
    elif [ "$how" = refused ] && [ "\${idx:-$zero}" = "$4" ] && [ "\${file:-$zero}" = "$3" ]; then printf '%s %s\\t%s\\n' "\${1#:}" "$3" "$path"; fi
  done)
  [ -z "$fix" ] || printf '%s\\n' "$fix" | git update-index --index-info >/dev/null 2>&1
}
# one writer of the index at a time with the plugin's own commits here (lib/index-turn.js); not had in time, done without
turn=$(git rev-parse --absolute-git-dir)/delivery-turn n=-70
until (set -C; echo $$ > "$turn") 2>/dev/null; do
  holder=$(cat "$turn" 2>/dev/null)
  if { [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; } || [ -n "$(find "$turn" -mmin +1 2>/dev/null)" ]; then rm -f "$turn"; fi
  again || break
done
trap '[ "$(cat "$turn" 2>/dev/null)" != $$ ] || rm -f "$turn"' EXIT
old=$(cat "$mark" 2>/dev/null)
printf '%s\\n' "$old" | grep -qvE '^([0-9a-f]{40,64} [0-9a-f]{40,64} [0-9]+ [.])?$' && old= # none, or damaged: touch nothing
while read -r began brought pid end; do
  [ -n "$end" ] && git cat-file -e "$brought" 2>/dev/null || continue # gone after a git gc: nothing to go by
  n=0; while [ "$(git rev-parse HEAD)" = "$began" ] && kill -0 "$pid" 2>/dev/null && [ -z "$(find "$mark" -mmin +1)" ]; do again || refuse "another push is landing there: push again in a moment"; done
  # the branch's own log, for one that landed and was taken back since: HEAD's log lists refused pushes too
  if git merge-base --is-ancestor "$brought" HEAD 2>/dev/null || git rev-list -g "$(git symbolic-ref -q HEAD)" -- 2>/dev/null | grep -q "$brought"; then
    heal "$began" "$brought" landed
  else heal "$began" "$brought" refused; undo "$began" "$brought" || left="$left
$began $brought $pid ."
  fi
done <<END
$old
END
# A tool may commit here while this runs, so the commit it began from is read once: judged against the newer one,
# read-tree would take the tool's commit out of the files again.
from=$(git rev-parse HEAD) && git merge-base --is-ancestor "$from" "$1" || refuse "$behind"
git update-index -q --refresh >/dev/null 2>&1
save "$from $1 $PPID ."
if why=$(LC_ALL=C git read-tree -u -m "$from" "$1" 2>&1); then
  [ "$(git rev-parse HEAD)" = "$from" ] && exit 0
  undo "$from" "$1" && save '' # git will refuse the push now: take its files out again
  refuse "$behind"
fi
save ''
case $why in *index.lock*) refuse "another git is at work there: push again in a moment" ;; esac
file=$(printf '%s\\n' "$why" | sed -n "s/^[^']*'\\(.*\\)'.*/\\1/p" | head -n 1)
[ -n "$file" ] || refuse "$(printf '%s' "$why" | head -n 1)"
also=$(echo "$left" | while read -r began brought end; do [ -n "$end" ] && wrote "$began" "$brought" | grep -qxF -e "$file" && echo " (the refused push $brought wrote it too)"; done)
refuse "$file has changes there that nobody committed$also, and this push changes it too: ask the team whose edit it is before anything else, then have it committed there (git -C '$folder' add -- '$file' && git -C '$folder' commit -m records -- '$file'), then git pull --rebase in your clone and push again"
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
