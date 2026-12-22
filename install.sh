#!/bin/sh
# Installs the Herdr Bots mod into a Herdr app home (macOS, Linux, Git Bash).
# Needs nothing but a POSIX sh and the usual file tools: no git, node, npm or claude.
#   ./install.sh               copy the files (re-run to update)
#   ./install.sh --link        symlink instead, so edits here show up in Herdr at once
#   ./install.sh --uninstall   remove them; your bots stay
#   ./install.sh --check       say what is here and what is missing (exit 1: something required is)
#   ./install.sh --with-deps   also install what is missing, asking first (--yes answers yes)
#   ./install.sh --no-deps     never ask about or install anything
# HERDR_APP_HOME picks another app home (default: ~/.config/herdr-app).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
mods="bots bots-agents bots-spaces"
marker=.installed-by-herdr-bots

usage() { echo "usage: $0 [--link] [--with-deps|--no-deps] [--yes] | --uninstall | --check" >&2; }
mode=copy deps=ask yes=0
for arg in "$@"; do
  case "$arg" in
    --link) mode='link' ;;
    --uninstall) mode=uninstall ;;
    --check) mode=check ;;
    --with-deps) deps=yes ;;
    --no-deps) deps=no ;;
    --yes|-y) yes=1 ;;
    --help|-h) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done
if [ "$yes" = 1 ] && [ "$deps" = ask ]; then deps=yes; fi

case "$(uname -s 2>/dev/null || echo unknown)" in
  Darwin) os=mac ;;
  MINGW*|MSYS*|CYGWIN*) os=windows ;;
  *) os=linux ;;
esac

# ---- what is here ----

has() { command -v "$1" >/dev/null 2>&1; }
# The first of: the program on PATH, else one of the given places. Prints it.
find_in() {
  name=$1; shift
  if has "$name"; then command -v "$name"; return 0; fi
  for place in "$@"; do
    if [ -n "$place" ] && [ -f "$place" ] && [ -x "$place" ]; then echo "$place"; return 0; fi
  done
  return 1
}
find_hc() { find_in hc "$HOME/.local/bin/hc" "${LOCALAPPDATA:+$LOCALAPPDATA/Programs/herdr-core/hc.exe}"; }
find_claude() { find_in claude "$HOME/.local/bin/claude" "$HOME/.local/bin/claude.exe"; }
# On a Mac without the command line tools, /usr/bin/git is only a stub that opens a dialog.
have_git() { has git && { [ "$os" != mac ] || [ "$(command -v git)" != /usr/bin/git ] || xcode-select -p >/dev/null 2>&1; }; }
tools="sh cp mv rm mkdir rmdir test sleep stat tail cat ls find"
missing_tools() { for t in $tools; do has "$t" || printf '%s ' "$t"; done; }

required_missing=0
line() { printf '  %-8s %-22s %s\n' "$1" "$2" "$3"; }
need() { line MISSING "$1" "$2"; required_missing=1; }
optional() { line missing "$1" "optional: $2"; }
report() {
  echo "Herdr Bots: what this computer has"
  lacking=$(missing_tools)
  if [ -z "$lacking" ]; then line ok "Unix tools" ""; else need "Unix tools" "not on PATH: $lacking"; fi
  if [ -d "$home" ]; then line ok "Herdr app home" "$home"; else need "Herdr app home" "$home: install Herdr (https://herdr.dev) and start it once, or set HERDR_APP_HOME"; fi
  if p=$(find_hc); then line ok "hc (herdr-core)" "$p"; else need "hc (herdr-core)" "ships with Herdr: install or update Herdr (https://herdr.dev)"; fi
  if p=$(find_claude); then line ok "claude" "$p (run \`claude\` once to sign in)"; else need "claude" "run: $0 --with-deps   (or see https://code.claude.com/docs/en/setup)"; fi
  if has herdr-app; then line ok "herdr-app" "$(command -v herdr-app)"; else optional "herdr-app" "ships with Herdr; without it, switch layouts yourself (cmd-shift-l)"; fi
  if have_git; then line ok "git" "$(command -v git)"
  elif [ "$os" = windows ]; then need "git" "install Git for Windows, or run: install.cmd -WithDeps"
  else optional "git" "bots use it in your projects; $(git_hint)"; fi
  if has gh; then line ok "gh" "$(command -v gh)"; else optional "gh" "pull-request state on workers (https://cli.github.com)"; fi
  if has unzip; then line ok "unzip" ""; else optional "unzip" "to import a bot from a .zip"; fi
  if p=$(find_in opencode "$HOME/.opencode/bin/opencode"); then line ok "opencode" "$p"; else optional "opencode" "only for bots on OpenCode (https://opencode.ai)"; fi
}

# ---- installing what is missing ----

# The command that installs packages here (empty: no package manager known).
pkg_command() {
  if has apt-get; then echo "apt-get update && apt-get install -y $*"
  elif has apk; then echo "apk add $*"
  elif has dnf; then echo "dnf install -y $*"
  elif has pacman; then echo "pacman -S --noconfirm $*"
  elif has brew; then echo "brew install $*"
  fi
}
git_hint() {
  if [ "$os" = mac ]; then echo "run: xcode-select --install"
  else c=$(pkg_command git); echo "${c:+run: $c}"; fi
}
ask() {
  if [ "$yes" = 1 ]; then return 0; fi
  if [ ! -t 0 ]; then echo "  skipped (no terminal to ask on; --yes installs it)"; return 1; fi
  printf '%s [y/N] ' "$1"
  read -r answer || return 1
  case "$answer" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}
# Installs packages if this shell may (root, or Homebrew); else says what to run.
packages() {
  cmd=$(pkg_command "$@")
  if [ -z "$cmd" ]; then echo "  install these yourself: $*" >&2; return 1; fi
  case "$cmd" in brew*) ;; *)
    if [ "$(id -u)" != 0 ]; then echo "  needs root. Run:  sudo sh -c '$cmd'" >&2; return 1; fi ;;
  esac
  ask "Run: $cmd ?" || return 1
  sh -c "$cmd"
}
fetch() {
  if has curl; then curl -fsSL "$1" -o "$2"
  elif has wget; then wget -qO "$2" "$1"
  else return 1; fi
}
# Anthropic's native installer (https://code.claude.com/docs/en/setup). It handles no credentials of ours.
install_claude() {
  if [ "$os" = windows ]; then
    ask "Install Claude Code with Anthropic's installer (https://claude.ai/install.ps1)?" || return 1
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"
    return
  fi
  want=""
  has bash || want="bash"
  has curl || want="${want:+$want }curl ca-certificates"
  if [ -n "$want" ]; then
    echo "Claude Code's installer needs: $want"
    # shellcheck disable=SC2086 # one word per package
    packages $want || return 1
  fi
  ask "Install Claude Code with Anthropic's installer (https://claude.ai/install.sh)?" || return 1
  script=$(mktemp)
  if fetch https://claude.ai/install.sh "$script" && bash "$script"; then rm -f "${script:?}"
  else rm -f "${script:?}"; echo "  Claude Code did not install; see https://code.claude.com/docs/en/setup" >&2; return 1; fi
}
install_deps() {
  if ! have_git; then
    echo "git is missing (bots use it in your projects)."
    if [ "$os" = mac ]; then
      if ask "Open Apple's installer for the command line tools (xcode-select --install)?"; then
        xcode-select --install || echo "  run xcode-select --install yourself." >&2
      fi
    elif [ "$os" = linux ]; then
      packages git || echo "  git was not installed."
    else
      echo "  install Git for Windows, or run: install.cmd -WithDeps"
    fi
  fi
  if ! find_claude >/dev/null; then
    echo "Claude Code (claude) is missing."
    if install_claude && find_claude >/dev/null; then
      echo "Run \`claude\` once to sign in."
      has claude || echo "Add ~/.local/bin to your PATH so that Herdr finds claude."
    fi
  fi
}

if [ "$mode" = check ]; then
  report
  for m in $mods; do
    if [ -e "$home/mods/$m" ]; then line ok "mod $m" "installed"; else line - "mod $m" "not installed"; fi
  done
  if [ "$required_missing" = 0 ]; then echo "Everything required is here."; else echo "Something required is MISSING (see above)."; fi
  exit "$required_missing"
fi

no_home() { echo "No Herdr app home at $home. Start Herdr once first (or set HERDR_APP_HOME)." >&2; exit 1; }
stamp=$(date +%Y%m%d-%H%M%S)
# A name nothing has yet, so that a second run in the same second never moves into a folder.
backup() {
  b="$1.bak-$stamp"; n=1
  while [ -e "$b" ] || [ -L "$b" ]; do b="$1.bak-$stamp-$n"; n=$((n + 1)); done
  echo "$b"
}
lay="$home/layouts/main-bots.json"
ours="$here/layouts/main-bots.json"

if [ "$mode" = uninstall ]; then
  [ -d "$home" ] || no_home
  for m in $mods; do
    dest="$home/mods/$m"
    if [ -L "$dest" ]; then rm -f "${dest:?}"
    elif [ -e "$dest/$marker" ]; then rm -rf "${dest:?}"
    elif [ -e "$dest" ]; then b=$(backup "$dest"); mv "$dest" "$b"; echo "$m was not installed by this script: kept it as ${b##*/}"
    fi
  done
  if [ -L "$lay" ]; then rm -f "${lay:?}"
  elif [ -e "$lay" ]; then
    if cmp -s "$lay" "$ours"; then rm -f "${lay:?}"; else b=$(backup "$lay"); mv "$lay" "$b"; echo "the layout had been changed: kept it as ${b##*/}"; fi
  fi
  echo "Removed the mods and the main-bots layout. Your bots in ~/.herdr/bots are untouched."
  echo "Switch to another layout in Herdr (cmd-shift-l) if main-bots is showing."
  exit 0
fi

if [ "$deps" = yes ] || { [ "$deps" = ask ] && [ -t 0 ]; }; then install_deps; fi
[ -d "$home" ] || no_home

# Everything is first copied next to where it goes, then swapped in by renaming. A failure at any
# point puts back what was there, so there is never a half install.
mkdir -p "$home/mods" "$home/layouts"
stage="$home/.herdr-bots-new.$$"
finished=0
swapped=""
# Puts one swapped item back as it was.
restore() {
  if [ "$1" = layout ]; then dest=$lay; else dest="$home/mods/$1"; fi
  if [ -e "$stage/new.$1" ]; then rm -rf "${dest:?}" || return 1; fi
  if [ -e "$stage/old.$1" ] || [ -L "$stage/old.$1" ]; then from="$stage/old.$1"
  elif [ -e "$stage/bak.$1" ]; then from=$(cat "$stage/bak.$1")
  else return 0
  fi
  [ -e "$from" ] || [ -L "$from" ] || return 0 # it never left
  # Moving onto a folder that is still there would put it inside.
  [ ! -e "$dest" ] && [ ! -L "$dest" ] && mv "$from" "$dest" && return 0
  echo "  could not put back $from as $dest" >&2
  return 1
}
cleanup() {
  status=$?
  set +e
  if [ "$finished" = 0 ]; then
    [ "$status" != 0 ] || status=1
    stuck=0
    for item in $swapped; do restore "$item" || stuck=1; done
    if [ "$stuck" = 1 ]; then
      # The staging folder may hold the only copy of what was there: keep it.
      echo "Install failed and not everything could be put back. What was there is kept in $stage (old.*): move it back by hand." >&2
      exit "$status"
    fi
    echo "Install failed: nothing was changed in $home." >&2
  fi
  rm -rf "${stage:?}"
  exit "$status"
}
mkdir "$stage"
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

# Git Bash's ln -s silently copies unless asked for real links.
if [ "$os" = windows ] && [ "$mode" = link ]; then export MSYS=winsymlinks:nativestrict; fi
place() { # place <source> <staged name>
  if [ "$mode" = link ]; then ln -s "$1" "$stage/$2"; else cp -R "$1" "$stage/$2"; fi
}
for m in $mods; do
  place "$here/mods/$m" "$m"
  [ "$mode" = link ] || : > "$stage/$m/$marker"
done
place "$ours" layout

swap() { # swap <name> <destination> <1: what is there may be dropped>
  swapped="$swapped $1"
  if [ -e "$2" ] || [ -L "$2" ]; then
    if [ "$3" = 1 ]; then mv "$2" "$stage/old.$1"
    else b=$(backup "$2"); echo "$b" > "$stage/bak.$1"; mv "$2" "$b"; echo "kept the old ${2##*/} as ${b##*/}"
    fi
  fi
  mv "$stage/$1" "$2"
  : > "$stage/new.$1"
}
for m in $mods; do
  dest="$home/mods/$m"
  # One of our links or an earlier install of ours (marked) may go; anything else is kept.
  if [ -L "$dest" ] || [ -e "$dest/$marker" ]; then swap "$m" "$dest" 1; else swap "$m" "$dest" 0; fi
done
# Only a link or the very file we ship may be dropped: anything else may hold the owner's edits.
if [ -L "$lay" ] || cmp -s "$lay" "$ours"; then swap layout "$lay" 1; else swap layout "$lay" 0; fi
finished=1

echo "Installed ($mode) into $home"
if [ "$deps" != no ]; then
  find_claude >/dev/null || echo "note: 'claude' (Claude Code) was not found; bots run on it by default. Run: $0 --with-deps"
  find_hc >/dev/null || echo "note: 'hc' (herdr-core) was not found; it ships with Herdr."
fi
if has herdr-app && herdr-app status >/dev/null 2>&1; then
  herdr-app check "$home/mods/bots" || echo "herdr-app check reported a problem with mods/bots (see above)." >&2
  if herdr-app 'do' layout.switch --name main-bots >/dev/null 2>&1; then echo "Switched Herdr to the main-bots layout."
  else echo "Switch layouts yourself: cmd-shift-l until the Bots list shows in the sidebar."; fi
else
  echo "Open Herdr, then switch layouts with cmd-shift-l until the Bots list shows in the sidebar."
fi
