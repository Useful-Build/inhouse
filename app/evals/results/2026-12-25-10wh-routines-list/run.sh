#!/bin/sh
# From app/: sh evals/results/2026-12-25-10wh-routines-list/run.sh "part 1"   (then "part 2"); one JSON line a result.
set -e
log=$(mktemp)
cp evals/results/2026-12-25-10wh-routines-list/bench.mjs server/zz-10wh.test.ts
trap 'rm -f server/zz-10wh.test.ts "$log"' EXIT
"$HOME/.agents/tools/light-lock.sh" npx vitest run server/zz-10wh.test.ts --project server --silent=false -t "$1" > "$log" 2>&1 || tail -40 "$log" >&2
grep -oE '@@\{.*' "$log" | cut -c3-
grep -E 'Test Files|Tests ' "$log" >&2
