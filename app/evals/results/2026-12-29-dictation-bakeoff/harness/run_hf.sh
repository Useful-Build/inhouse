#!/bin/zsh
# Downloads happen on first load (Hugging Face cache); each model in its own process.
S=$1; set -e
for key in parakeet-0.6b-v2 cohere-2-nano cohere-2; do
  $S/.venv-hf/bin/python -I $S/scripts/hf_run.py $key $S/clips $S/out/whisper.json $S/out/hf-$key.json
done
