#!/bin/sh
# Run from app/hub: `sh workers.sh <main sha> <out.jsonl>`. Five runs a side, alternating, each on its own code; the
# branch's files are put back after every main run (and on a stop).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
files="connections/read.ts connections/write.ts connections/hooks.ts registry/registry.ts"
keep=$(mktemp -d)
for f in $files; do mkdir -p "$keep/$(dirname "$f")"; cp "$f" "$keep/$f"; done
back() { for f in $files; do cp "$keep/$f" "$f"; done; }
trap 'back; rm -f connections/zz-one-tool.workers.test.ts' EXIT INT TERM
cp "$here/one-tool.workers.test.ts.txt" connections/zz-one-tool.workers.test.ts
: > "$2"
for i in 1 2 3 4 5; do
  for side in main branch; do
    if [ $side = main ]; then for f in $files; do git show "$1:app/hub/$f" > "$f"; done; else back; fi
    npx vitest run --project workers --reporter=default --silent=false zz-one-tool 2>&1 | tee "$keep/log" | sed -n "s/^.*BENCH {/{\"run\":$i,\"side\":\"$side\",/p" >> "$2"
    grep -q 'BENCH {' "$keep/log" || { tail -40 "$keep/log"; exit 1; }
  done
done
