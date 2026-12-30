#!/bin/zsh
# One lock call: the isolated static server and headless Chromium that uses it; both stop when the bench ends.
S=$1; APP=${APP:-$(git rev-parse --show-toplevel)/app}
node $S/web/server.mjs $S $S/out/browser.json 8798 & P=$!
trap "kill $P 2>/dev/null" EXIT
for i in {1..30}; do curl -s -o /dev/null http://127.0.0.1:8798/bench.html && break; sleep 0.5; done
cd $APP && NODE_PATH=$APP/node_modules node $S/web/drive.mjs "http://127.0.0.1:8798/bench.html?sizes=${2:-tiny,small,medium}"
