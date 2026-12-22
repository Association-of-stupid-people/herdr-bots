#!/bin/sh
# For the maintainer: copies the live mods and layout from your Herdr app home back into this repo.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
for m in bots bots-agents bots-spaces; do
  rsync -a --delete --exclude .DS_Store --exclude gpui-kit.d.ts --exclude '*.error' --exclude '*.bak-*' --exclude .git --exclude .installed-by-herdr-bots "$home/mods/$m/" "$here/mods/$m/"
done
cp "$home/layouts/main-bots.json" "$here/layouts/main-bots.json"
git -C "$here" status --short
