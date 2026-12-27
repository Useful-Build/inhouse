#!/bin/zsh
# repo-states.sh <repo> <tree with the check> <scratch folder>: #2933's check over the repo as it was before and after the
# four fixes it is about. A fault counts as stopped when a line is there before the fix and gone after it; the lines in
# both are what the repo of that day didn't have yet. The scratch folder needs a node_modules with vitest in it.
REPO=$1; T=$2; OUT=$3
one() {
  local d=$(mktemp -d $OUT/tree-XXXXXX)
  git -C $REPO archive "$1" .github app/package.json app/runner app/shared $(git -C $REPO ls-tree --name-only "$1" app/ | grep 'wrangler.*jsonc') | tar -x -C $d
  mkdir -p $d/app/scripts; cp -R $T/app/scripts/. $d/app/scripts/
  (cd $d/app && $OUT/node_modules/.bin/vitest run --root . scripts/infra-parity.test.mjs 2>&1) | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ +(×|✗)|^\+ +["`]' | sed -E 's/ [0-9]+ms$//' | cut -c1-330
}
for t in 1178:06ac3112082e 319:c4babe48368a 941:eca5e4039935 257:ce8d13967173; do
  fix=${t##*:}
  one $fix^1 > $OUT/before.txt; one $fix > $OUT/after.txt
  echo "#${t%%:*}, only before its fix:"; grep -vxFf $OUT/after.txt $OUT/before.txt | sed 's/^ */  /'
done
