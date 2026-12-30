# Dictation accuracy

50 short phrases a store owner might say (order numbers, SKUs, product names, money) and how to score what comes back:
exact match on each name and number, and word error rate.

- `dataset.ts`: the phrases, what a voice model reads for each, and what the composer should end up holding.
- `score.ts`: the scoring. Its tests run with the rest of `npm run test:unit`.

Dictation runs in the browser, so its eval does too. The latest run, its clips' texts and the code that made it are in
`evals/results/2026-12-29-dictation-on-device.md` and the folder beside it. Run it again before changing the model files, the
runtime or `src/dictation/{features,transcribe,pauses,pieces}.ts`, and keep every run's results. How long the text takes after
Stop, on the app's own path, is in `evals/results/2026-12-30-dictation-speed.md`; its harness scores the texts too.

The Whisper route this replaced, and its product-name prompt test, are in `evals/results/2026-12-05-dictation-accuracy.md`. That
code left with the route; git has it.
