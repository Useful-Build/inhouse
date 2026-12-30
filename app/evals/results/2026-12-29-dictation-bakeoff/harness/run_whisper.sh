#!/bin/zsh
# One lock call: the local proxy and the harness that uses it; the proxy stops when the harness ends.
S=$1; APP=${APP:-$(git rev-parse --show-toplevel)/app}
cd $S/proxy && $APP/node_modules/.bin/wrangler dev --remote --port 8799 --ip 127.0.0.1 > $S/out/proxy.log 2>&1 &
P=$!
trap "kill $P 2>/dev/null; pkill -P $P 2>/dev/null" EXIT
for i in {1..90}; do curl -s -o /dev/null -X POST http://127.0.0.1:8799 -d '{}' && break; sleep 1; done
cd $APP && node $S/scripts/whisper_run.ts $APP $S/clips $S/out/whisper.json
