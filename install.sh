#!/bin/sh
# Installs the Herdr Bots mod into a Herdr app home.
#   ./install.sh            copy the files (re-run to update)
#   ./install.sh --link     symlink instead, so edits here show up in Herdr at once
#   ./install.sh --uninstall
# HERDR_APP_HOME picks another app home (default: ~/.config/herdr-app).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
mods="bots bots-agents bots-spaces"
mode=copy
case "${1:-}" in
  --link) mode=link ;;
  --uninstall) mode=uninstall ;;
  "") ;;
  *) echo "usage: $0 [--link|--uninstall]" >&2; exit 2 ;;
esac

[ -d "$home" ] || { echo "No Herdr app home at $home. Start Herdr once first (or set HERDR_APP_HOME)." >&2; exit 1; }
stamp=$(date +%Y%m%d-%H%M%S)

if [ "$mode" = uninstall ]; then
  for m in $mods; do rm -rf "$home/mods/$m"; done
  rm -f "$home/layouts/main-bots.json"
  echo "Removed the mods and the main-bots layout. Your bots in ~/.herdr/bots are untouched."
  echo "Switch to another layout in Herdr (cmd-shift-l) if main-bots is showing."
  exit 0
fi

command -v claude >/dev/null 2>&1 || echo "note: 'claude' (Claude Code) is not on PATH; bots run on it by default." >&2
command -v hc >/dev/null 2>&1 || echo "note: 'hc' (herdr-core) is not on PATH; it ships with Herdr." >&2

mkdir -p "$home/mods" "$home/layouts"
for m in $mods; do
  dest="$home/mods/$m"
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    # Keep what was there, unless it is one of our links or an earlier install of ours (marked below).
    if [ -L "$dest" ] || [ -e "$dest/.installed-by-herdr-bots" ]; then rm -rf "$dest"; else mv "$dest" "$dest.bak-$stamp"; echo "kept the old $m as $m.bak-$stamp"; fi
  fi
  if [ "$mode" = link ]; then ln -s "$here/mods/$m" "$dest"; else cp -R "$here/mods/$m" "$dest"; : > "$dest/.installed-by-herdr-bots"; fi
done

lay="$home/layouts/main-bots.json"
if [ -e "$lay" ] || [ -L "$lay" ]; then
  if [ ! -L "$lay" ] && ! cmp -s "$lay" "$here/layouts/main-bots.json" && ! grep -q '"bots-spaces"' "$lay"; then mv "$lay" "$lay.bak-$stamp"; echo "kept the old layout as main-bots.json.bak-$stamp"; else rm -f "$lay"; fi
fi
if [ "$mode" = link ]; then ln -s "$here/layouts/main-bots.json" "$lay"; else cp "$here/layouts/main-bots.json" "$lay"; fi

echo "Installed ($mode) into $home"
if command -v herdr-app >/dev/null 2>&1 && herdr-app status >/dev/null 2>&1; then
  herdr-app check "$home/mods/bots" || true
  herdr-app do layout.switch --name main-bots >/dev/null 2>&1 && echo "Switched Herdr to the main-bots layout." || echo "Switch layouts yourself: cmd-shift-l until the Bots list shows in the sidebar."
else
  echo "Open Herdr, then switch layouts with cmd-shift-l until the Bots list shows in the sidebar."
fi
