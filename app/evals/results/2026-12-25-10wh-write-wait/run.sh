#!/bin/sh
# From app/: sh evals/results/2026-12-25-10wh-write-wait/run.sh > evals/results/2026-12-25-10wh-write-wait/raw.jsonl
set -e
log=$(mktemp)
cp evals/results/2026-12-25-10wh-write-wait/measure.ts.txt server/egress/zz-measure.test.ts
git show 5283f6fe2:app/server/egress/actions.ts > server/egress/zz-actions-main.ts
trap 'rm -f server/egress/zz-measure.test.ts server/egress/zz-actions-main.ts "$log"' EXIT
"$HOME/.agents/tools/light-lock.sh" npx vitest run server/egress/zz-measure.test.ts --project server --silent=false > "$log" 2>&1 || tail -60 "$log" >&2
grep -oE '@@\{.*' "$log" | cut -c3-
grep -E 'Test Files|Tests ' "$log" >&2
