#!/bin/zsh
# The three sizes again with 0.5 s of silence before each clip (first-word clipping check).
S=$1; set -e
for size in tiny small medium; do
  $S/.venv/bin/python -I $S/scripts/moonshine_run.py $size $S/clips $S/out/whisper.json $S/out/keyterms.json $S/out/moonshine-$size-pad.json 0.5
done
