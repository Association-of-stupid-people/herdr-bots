#!/bin/sh
# Builds dist/herdr-bots-<VERSION>.zip and .tar.gz, and dist/SHA256SUMS, from the files git tracks
# (their content as it is in this folder). Someone unpacks one and runs the installer: no git needed.
#   scripts/package.sh [output folder]
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "${1:-$root/dist}"
out=$(cd "${1:-$root/dist}" && pwd)
version=$(tr -d ' \r\n' < "$root/VERSION")
name="herdr-bots-${version:?VERSION is empty}"
# Everything is built in a fresh folder, then moved over what an earlier build left.
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
mkdir "$work/out"

cd "$root"
# Tests and CI are for working on the mod, not for using it.
git ls-files -- . ':!tests' ':!.github' > "$work/files"
[ -s "$work/files" ] || { echo "package: git tracks no files here" >&2; exit 1; }
while IFS= read -r f; do
  mkdir -p "$work/$name/$(dirname "$f")"
  cp -p "$f" "$work/$name/$f"
done < "$work/files"
# Windows' cmd wants CRLF, whatever this checkout has.
find "$work/$name" -name '*.cmd' | while IFS= read -r f; do
  awk '{ sub(/\r$/, ""); printf "%s\r\n", $0 }' "$f" > "$f.crlf"
  mv "$f.crlf" "$f"
done

cd "$work"
tar -czf "out/$name.tar.gz" "$name"
if command -v zip >/dev/null 2>&1; then zip -qr "out/$name.zip" "$name"
elif command -v 7z >/dev/null 2>&1; then 7z a -tzip -bd "out/$name.zip" "$name" >/dev/null
elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -c "out/$name.zip" "$name"
else echo "package: need zip, 7z or python3 to make the .zip" >&2; exit 1
fi
cd out
if command -v sha256sum >/dev/null 2>&1; then sha256sum "$name.tar.gz" "$name.zip" > SHA256SUMS
else shasum -a 256 "$name.tar.gz" "$name.zip" > SHA256SUMS
fi
mv -f "$name.tar.gz" "$name.zip" SHA256SUMS "$out/"
echo "Built in $out:"
cat "$out/SHA256SUMS"
