#!/bin/zsh
# The three Moonshine sizes one after another, each in its own process (so peak memory is per model).
S=$1; set -e
for size in tiny small medium; do
  $S/.venv/bin/python -I $S/scripts/moonshine_run.py $size $S/clips $S/out/whisper.json $S/out/keyterms.json $S/out/moonshine-$size.json
done
