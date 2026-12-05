# Dictation accuracy eval

50 short phrases (order numbers, SKUs, product names, money). Each is spoken by `@cf/deepgram/aura-2-en` (MeloTTS until it was retired on 2026-11-20), sent through the
route's own transcription call (`server/dictation/transcribe.ts`: Whisper large v3 turbo plus the digit clean-up), and
scored: exact match on each entity, and word error rate.

Not part of CI (it costs a little and needs credentials). Run it by hand from `app/`, with the credentials in the environment:

```
node evals/dictation/run.ts --dry                       # the plan and the cost estimate, no calls
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node evals/dictation/run.ts --limit 5     # a small try
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node evals/dictation/run.ts --out results.json
```

Needs Node 24 and `ffmpeg`. Cost: about a fifth of a cent of Whisper for the set, plus the voice. Scoring has unit tests
(`score.test.ts`, run with the rest of `npm run test:unit`).
