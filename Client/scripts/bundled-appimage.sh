#!/usr/bin/env bash
# Print the path of the one AppImage `tauri build` made.
#
# The bundler also keeps its own tools as AppImages, in a folder below
# bundle/appimage, so only files directly in that folder count. Anything but
# exactly one match fails: stripping, signing or staging the wrong file leaves
# the app's own AppImage unsigned.
#
# Usage: bundled-appimage.sh [bundle-dir]
# The default bundle dir is this checkout's release build.
set -euo pipefail

bundle="${1:-$(cd "$(dirname "$0")/.." && pwd)/src-tauri/target/release/bundle}"
shopt -s nullglob
appimages=("$bundle"/appimage/*.AppImage)
if [ "${#appimages[@]}" -ne 1 ]; then
  echo "::error::expected one .AppImage in $bundle/appimage, found ${#appimages[@]}" >&2
  exit 1
fi
printf '%s\n' "${appimages[0]}"
