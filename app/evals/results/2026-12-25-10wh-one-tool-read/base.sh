#!/bin/sh
# Run from app/hub. Puts main's real code beside the branch's (`*.base.ts`) and the script where the hub's imports resolve.
# `sh base.sh clean` removes them.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
files="connections/read connections/write connections/hooks registry/registry codemode/tools-binding"
if [ "$1" = clean ]; then
  for f in $files; do rm -f "$f.base.ts"; done
  rm -f bench-one-tool.ts
  exit 0
fi
for f in $files; do
  git show "$1:app/hub/$f.ts" | sed -E "s#'(\./|\.\./registry/|\./)(read|write|hooks|registry)'#'\1\2.base'#" > "$f.base.ts"
done
cp "$here/bench-one-tool.ts.txt" bench-one-tool.ts
