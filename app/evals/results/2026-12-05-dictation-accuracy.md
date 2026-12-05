# Dictation accuracy, 2026-12-05: 82% of entities exact, WER 0.047; a punctuated starter prompt didn't help

Status: **first full run of the 50-phrase set.** Dictation shipped in the house release (f408fcf) without it, because the
run needed Cloudflare credentials. Wasim found in house testing that dictation works but often leaves out punctuation, so
this run also tried the fix proposed for that: a short punctuated `initial_prompt`.

## Question

1. How exactly does the dictation route's transcription (`server/dictation/transcribe.ts`: Whisper large v3 turbo on
   Workers AI, English, VAD on, plus `cleanDictation`) hear the things a store owner says: order numbers, SKUs, product
   names and money?
2. Does a punctuated starter prompt (`initial_prompt`) add punctuation without costing accuracy?

## What ran

| Item | Details |
|---|---|
| Set | `evals/dictation/dataset.ts`, 50 phrases, 55 entities (15 order, 10 SKU, 10 product, 10 money, 10 in the mixed phrases) |
| Voice | `@cf/deepgram/aura-2-en`, MP3. The set's first voice, `@cf/myshell-ai/melotts`, was retired on 2026-11-20 (Workers AI error 5028), so `run.ts` now uses Aura 2 |
| Transcription | `@cf/openai/whisper-large-v3-turbo` through the route's own `transcribeClip`, after the same ffmpeg step to 16 kHz mono WAV the browser sends |
| Arms | `route`: exactly what the app sends. `prompt`: the same plus `initial_prompt: "Hello. Can you check this for me, please? Thanks, that's great."` |
| Date | 2026-12-05, 20:39 UTC (results.json) |
| How | `harness/run-local.ts`: `run.ts` with its Workers AI calls sent to a temporary local `wrangler dev --remote` proxy (`harness/proxy-worker.js`) on wrangler's own sign-in, instead of REST with an API token. Executor's Cloudflare connection was tried first and refuses audio models. `transcribeClip`, the WAV encoder, the dataset and the scoring are imported from the repo; `speak` and the ffmpeg step are copies of `run.ts`'s |
| Command | `node run-local.ts <app dir> results.json 50` with the proxy on `127.0.0.1:8799` |

Raw results: `2026-12-05-dictation-accuracy/results.json` (every phrase, both arms) and `run-log.txt`.

## Cost

Whisper: 3.0 minutes of audio per arm, about $0.003 for both. Aura 2: about 2,300 characters per run (one full run and a
2-phrase trial), a few cents. Workers AI on the house account.

## Numbers

| Kind | Route: entities exact | Route WER | Prompt: entities exact | Prompt WER |
|---|---|---|---|---|
| Order | 13/15 (87%) | 0.033 | 12/15 (80%) | 0.047 |
| SKU | 7/10 (70%) | 0.043 | 7/10 (70%) | 0.043 |
| Product | 7/10 (70%) | 0.102 | 6/10 (60%) | 0.125 |
| Money | 10/10 (100%) | 0.000 | 10/10 (100%) | 0.000 |
| Mixed | 8/10 (80%) | 0.079 | 8/10 (80%) | 0.079 |
| **All** | **45/55 (81.8%)** | **0.047** | **43/55 (78.2%)** | **0.055** |
| Sentence-end punctuation | 48/50 phrases | | 50/50 phrases | |

### The misses (route arm)

| Kind | What came back | Read |
|---|---|---|
| Order (2) | "Refund order 104-42", "844-75" | Whisper groups spoken digits with a hyphen; `cleanDictation` joins plain digit runs but not hyphenated ones |
| SKU (3) | "MEG-012", "HLOD-55", "EOWL-22" for MUG-012, HOOD-55, BOWL-22 | Spelled-out letters misheard |
| Product (3) | "Merino Wool Beamy", "linen-douvet cover", "TitaniumCamp Mac" | Product names: what the planned product-name `initial_prompt` is for |
| Mixed (2) | "has a hash 204", "linen dooday cover" | A spoken "number" read as "hash"; a product name again |

## Conclusion

- Money is exact, order numbers mostly are, and the remaining misses group into two fixable kinds: hyphenated digit
  groups (`cleanDictation` can join `104-42` when every part is digits, inside an order phrase) and product names (the
  store's own product names as `initial_prompt`, already noted as a follow-up in `transcribe.ts`).
- **Punctuation is not a model problem on clean speech:** Whisper ended 48 of 50 phrases with sentence punctuation with no prompt (the harness's `withPunctuation` counts any `.,?!`, so a decimal like $8.75 counts there; this is the stricter count). The
  missing punctuation Wasim saw comes from real speech (pauses, run-on sentences), which a synthetic voice doesn't
  reproduce. This set can't measure that fix; it needs a few real recordings.
- The generic punctuated starter prompt bought nothing here (punctuation was mostly there already) and scored 2 entities lower
  (one order number came back as "9-1-2-3-4"). Not adopted.

## What changed

- `evals/dictation/run.ts` and its README use `@cf/deepgram/aura-2-en`, since MeloTTS is retired.
- Phase 9 list: join hyphenated digit groups in `cleanDictation`; product names as `initial_prompt`; punctuation measured
  on a few real recordings (Wasim's voice) before any prompt change.
