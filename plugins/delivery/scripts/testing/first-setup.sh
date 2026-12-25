#!/usr/bin/env bash
# A first setup of this plugin on a machine nobody has used, run by CI for one commit: first without
# uv, which must be refused before anything is written, then with it, which must finish.
# Usage: first-setup.sh <repository checkout> <full commit>
# It ends with one verdict line: "proven", "failed" (exit 1) or "not proven" (exit 0: a download did
# not arrive, which says nothing about the commit). Everything it prints is public: made-up names only.
# It installs from the checkout instead of the public repository, so that what is installed is the
# commit; everything after that line is as the README says. FIRST_SETUP_PINS and FIRST_SETUP_WAIT
# are for this script's own tests.
set -uo pipefail
SRC=$(cd "${1:?repository checkout}" && pwd)
SHA=${2:?full commit}
PINS=${FIRST_SETUP_PINS:-$(cd "$(dirname "$0")" && pwd)/first-setup-pins.txt}
PLUGIN=plugins/delivery
MARKET=ai-augmentation-systems
W=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/first-setup.XXXXXX")

VERDICT=
say() { echo "first-setup: $*"; }
verdict() { VERDICT=1; say "$1 for $SHA${2:+: $2}"; }
fail() { verdict failed "$1"; exit 1; }
unproven() { verdict 'not proven' "$1"; exit 0; }
step() { say "step $1 ok"; }
trap '[ -n "$VERDICT" ] || { verdict failed "the script ended without a verdict"; exit 1; }' EXIT

at=$(git -C "$SRC" rev-parse HEAD) || fail "the checkout cannot be read"
[ "$at" = "$SHA" ] || fail "the checkout is at $at, not the commit under test"
VERSION=$(node -p 'require(process.argv[1]).version' "$SRC/$PLUGIN/.claude-plugin/plugin.json") || fail "the plugin version cannot be read"
say "commit $SHA version $VERSION"

# the tools
mkdir -p "$W/bin" "$W/uvbin" "$W/dl" "$W/home"
while read -r name version sum member url; do
  case $name in ''|'#'*) continue ;; esac
  got=
  for try in 1 2 3; do
    if curl -fsSL --connect-timeout 30 --max-time 900 -o "$W/dl/$name" "$url"; then got=1; break; fi
    say "download of $name failed (try $try of 3)"
    [ "$try" = 3 ] || sleep "${FIRST_SETUP_WAIT:-15}"
  done
  [ -n "$got" ] || unproven "$name $version could not be downloaded in 3 tries"
  echo "$sum  $W/dl/$name" | sha256sum -c --status - || fail "$name $version does not match its checksum"
  to="$W/bin"; [ "$name" = uv ] && to="$W/uvbin"
  if [ "$member" = - ]; then
    install -m 755 "$W/dl/$name" "$to/$name" || fail "$name could not be installed"
  else
    mkdir -p "$W/dl/$name.d" && tar -xzf "$W/dl/$name" -C "$W/dl/$name.d" "$member" && install -m 755 "$W/dl/$name.d/$member" "$to/$name" || fail "$name could not be unpacked"
  fi
  say "$name $version, checksum ok"
done < "$PINS"
for t in claude bd dolt; do [ -x "$W/bin/$t" ] || fail "$t is not among the pinned tools"; done
[ -x "$W/uvbin/uv" ] || fail "uv is not among the pinned tools"
rm -rf "$W/dl"
step tools

# a machine nobody has used: an empty home, no git identity but a made-up one
export HOME="$W/home" DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
unset GIT_CONFIG_GLOBAL CLAUDE_CONFIG_DIR XDG_CONFIG_HOME
export PATH="$W/bin:$PATH"
git config --global user.name 'First Setup' && git config --global user.email 'first-setup@localhost' || fail "git could not be given an identity"

# install, as the README says
P="$W/first-project"
mkdir -p "$P" && cd "$P" && git init -q -b main && git commit -q --allow-empty -m init || fail "the project could not be made"
claude plugin marketplace add "$SRC" || fail "claude plugin marketplace add failed"
claude plugin install "delivery@$MARKET" --scope local || fail "claude plugin install failed"
ROOT="$HOME/.claude/plugins/cache/$MARKET/delivery/$VERSION"
[ -d "$ROOT" ] || fail "version $VERSION is not installed"
mkdir -p "$W/want" && git -C "$SRC" archive "$SHA" "$PLUGIN" | tar -xf - -C "$W/want" || fail "the commit's files could not be read"
# every file of the commit, and no other but what Claude Code marks its copy with
differs=$(diff -rq --no-dereference "$W/want/$PLUGIN" "$ROOT")
# 1 is "they differ"; anything above means nothing was compared
[ "$?" -le 1 ] || fail "the installed files could not be compared with the commit"
differs=$(printf '%s' "$differs" | grep -v "^Only in $ROOT: \.in_use" | head -5)
[ -z "$differs" ] || { echo "$differs"; fail "the installed files are not those of the commit"; }
say "installed commit $SHA version $VERSION"
step installed

team_dir="$P-team"
setup() { node "$ROOT/scripts/start.js" --project "$P" --host first-setup-machine > "$W/setup.log" 2>&1; code=$?; cat "$W/setup.log"; say "setup exit $code"; return $code; }

# part 1: without uv
command -v uv >/dev/null 2>&1 && fail "uv is found in the part without uv"
say "part 1: setup without uv"
setup && fail "setup without uv did not refuse"
grep -q 'uv is missing' "$W/setup.log" && grep -q 'install uv:' "$W/setup.log" || fail "the refusal without uv does not name uv and how to install it"
for made in "$P/.delivery" "$P/.beads" "$team_dir"; do [ ! -e "$made" ] || fail "setup without uv wrote ${made#"$W"/}"; done
[ -z "$(git -C "$P" status --porcelain -- . ':!.claude')" ] || fail "setup without uv changed the project"
step without-uv

# part 2: with uv
export PATH="$W/uvbin:$PATH"
say "part 2: setup with uv"
setup || fail "setup with uv did not finish"
files=".delivery/team/team.json .delivery/team/hosts.json"
for f in $files; do git -C "$P" ls-files --error-unmatch "$f" >/dev/null 2>&1 || fail "the team file is not committed: $f"; done
dirty=$(git -C "$P" status --porcelain -- $files)
[ -z "$dirty" ] || { echo "$dirty"; fail "the team file is not committed"; }
roles=$(node -e '
  const [root, project] = process.argv.slice(1);
  const { PRESETS } = require(`${root}/scripts/start.js`);
  const { expandInstances } = require(`${root}/scripts/lib/manifest.js`);
  const team = require(`${project}/.delivery/team/team.json`);
  const all = expandInstances(team).filter((i) => !i.role.retired);
  const missing = PRESETS.minimal.filter((id) => !all.some((i) => i.role.id === id));
  if (missing.length) { console.error(`not in the team: ${missing.join(" ")}`); process.exit(1); }
  console.log(all.map((i) => i.instance).join(" "));
' "$ROOT" "$P") || fail "the team does not hold every role of the preset"
for r in $roles; do [ -f "$team_dir/$r/.delivery-role.json" ] || fail "the role folder of $r is missing"; done
say "role folders: $roles"
step with-uv
[ -d "$P/.beads" ] || fail "there is no work tracker"
bd stats || fail "the work tracker does not answer"
step tracker

say "covered: the setup script. Not covered: the way through /delivery:start in a signed-in session"
verdict proven
