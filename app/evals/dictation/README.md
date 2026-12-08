# Dictation accuracy eval

50 short phrases (order numbers, SKUs, product names, money). Each is spoken by `@cf/deepgram/aura-2-en` (MeloTTS until it was retired on 2026-11-20), sent through the
route's own transcription call (`server/dictation/transcribe.ts`: Whisper large v3 turbo plus the digit clean-up), and
scored: exact match on each entity, and word error rate.

Not part of CI (it costs a little and needs credentials). Run it by hand from `app/`, with the credentials in the environment:

```
node evals/dictation/run.ts --dry                       # the plan and the cost estimate, no calls
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node evals/dictation/run.ts --limit 5     # a small try
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node evals/dictation/run.ts --out results.json
node evals/dictation/run.ts --dry --ab                  # the A/B plan: the prompt text, its token estimate and the pass bar, no calls
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node evals/dictation/run.ts --ab --out ab.json
```

## Product-name A/B (`--ab`)

Every clip goes through the transcription twice: `route` (what the app sends today) and `prompt` (the same plus the product
names as `initial_prompt`, built by `ab.ts`: the set's product names, most-said first and rare last, under 224 estimated
tokens). Each call is timed, and the arms swap order on every other phrase so neither always goes first. The run prints
entity exact match and WER per kind, p50 and p95 latency per arm, and a pass or fail against this bar, which is fixed
before any run:

- the prompt arm's p50 **and** p95 are within noise of the route arm's (at most 15% or 100 ms slower, whichever is more), and
- its product-name entity accuracy is higher (at least one more name exact).

Other kinds are printed but don't gate, so a loss elsewhere shows next to the win. The names come from the same set the
clips are scored against, so this is the best case for the prompt: a pass shows the idea can work and costs no time, not
how much a real catalogue gains. Ship nothing (no cached product names, no `initial_prompt` in the route) until it passes.

Needs Node 24 and `ffmpeg`. Cost: about a fifth of a cent of Whisper for the set, plus the voice. Scoring and the A/B math have unit tests
(`score.test.ts`, `ab.test.ts`, run with the rest of `npm run test:unit`).
