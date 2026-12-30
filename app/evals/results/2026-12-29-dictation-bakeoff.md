# Dictation model bake-off, 2026-12-29: Cohere Transcribe 2 Nano beats Whisper and every Moonshine size

Status: **decided.** Wasim picked Cohere Transcribe 2 Nano, on the computer, without live words. How it runs in the
browser, and its scores there, are in [2026-12-29-dictation-on-device.md](2026-12-29-dictation-on-device.md).

## Question

Dictation sent each clip to Whisper large-v3-turbo on Workers AI ([2026-12-05-dictation-accuracy.md](2026-12-05-dictation-accuracy.md)).
Could a model on the person's own computer be as accurate, and land the text faster? Wasim asked for Moonshine v2 Tiny,
Small and Medium side by side ("does Medium earn its place"), then for Cohere Transcribe 2 and 2 Nano and any other light
model, each measured natively so a browser wrapper doesn't hide what the model can do.

## What ran

| Item | Details |
|---|---|
| Machine | Wasim's Mac (Apple M4, 16 GB), one job at a time through the heavy lock |
| E-commerce set | The 50 phrases of `evals/dictation/dataset.ts`, said by two Aura 2 voices (luna, orion): 100 clips, 110 names and numbers |
| Real speech | 120 clips of 3 to 20 s, 40 each from Earnings22 (CC BY-SA 4.0), VoxPopuli (CC0) and AMI (CC BY 4.0), drawn with seed 20261229 from `hf-audio/open-asr-leaderboard` |
| Whisper | The app's own route (`transcribeClip`) through a `wrangler dev --remote` proxy, plain and with the product names as `initial_prompt` |
| Moonshine v2 | `moonshine-voice` 0.1.6 (C++ and ONNX Runtime, CPU), streaming models `quantized_26_11_02`, fed in 100 ms chunks with a 0.25 s update; plain, with the product names as keyterms, and keyterms with spelling mode; again with 0.5 s of silence before each clip |
| Moonshine in Chrome | `@moonshine-ai/moonshine-wasm` 0.1.6, threaded, cross-origin isolated, headless Chrome; its build only loads the older `quantized_26_07_30` files |
| Parakeet TDT 0.6B v2 | `onnx-asr` with the `istupakov` ONNX export, CPU |
| Cohere Transcribe 2 Nano | `transformers` 5.27.1, English, clean mode; on the Apple GPU in bf16 and on the CPU in fp32 |
| Cohere Transcribe 2 (2B) | Same, Apple GPU: the memory guard stopped it (free memory under 20%), so it has no result |
| Scoring | E-commerce: the repo's `evals/dictation/score.ts` after `cleanDictation`. Real speech: Whisper's English text normaliser and `jiwer`, corpus WER per set |

Raw results in [`2026-12-29-dictation-bakeoff/raw/`](2026-12-29-dictation-bakeoff/raw/) (the larger files gzipped),
the scripts in [`harness/`](2026-12-29-dictation-bakeoff/harness/). The clips themselves aren't committed.

## Results

| Model | Download | Peak memory | Real speech WER | E-commerce names and numbers exact | Stop to text, p50 / p95 |
|---|---|---|---|---|---|
| Whisper turbo, the old route | none (server) | none | 10.3% | 90.9% (95.5% with product names) | 1,701 / 4,153 ms |
| Moonshine Tiny | 44 MB | 0.3 GB | 21.3% | 52.7% with keyterms | 28 / 52 ms |
| Moonshine Small | 138 MB | 0.7 GB | 14.1% | 60.0% with keyterms | 74 / 132 ms |
| Moonshine Medium | 269 MB | 1.1 GB | 12.7% | 79.1% with keyterms | 123 / 259 ms |
| Moonshine Medium in Chrome | 302 MB | n/a | 12.8% | 78.2% with keyterms | 377 / 692 ms |
| Parakeet TDT 0.6B v2 | 2.5 GB as run (fp32) | 3.1 GB | **7.7%** | 56.4% | 153 / 439 ms |
| **Cohere Transcribe 2 Nano** | 0.9 GB as run (bf16); 284 MB quantized in the browser | 1.3 GB | **8.2%** | **90.9%**, 95.5% reading "oh" as zero | **99 / 248 ms** (GPU), 209 / 429 ms (CPU) |

Real speech WER by set (AMI, Earnings22, VoxPopuli): Whisper 13.0, 11.1, 8.2; Moonshine Medium 11.7, 14.4, 11.9; Parakeet
6.4, 9.9, 6.7; Nano 6.6, 10.2, 7.4. Memory is the desktop runtime's, not a browser build's. Whisper's time is the round
trip through the proxy; the others' is the work left after the clip ends.

**Moonshine.** Medium earns its place over Small and Tiny, but it's less accurate than Whisper. It writes money as words
("twelve dollars and fifty cents"), spells SKUs letter by letter, and twice turned an order number read digit by digit
into a phone number. Keyterms helped a little (Medium 74.5% to 79.1%). Spelling mode wrecked every output (2.7% to 3.6%
exact), so it's out. Half a second of silence before speech changed nothing (12.5% against 12.7%), so dropped first words
weren't the cause. In Chrome the accuracy held but each pass took about three times as long.

**Parakeet** is the most accurate on real speech, but it writes numbers as words and spelled SKUs as letters, so it gets
only 56.4% of the store's names and numbers.

**Nano** gets SKUs and money right every time. Its only habit is "oh" for zero inside a spoken id ("two oh nine three
one"). Reading that "oh" as zero, a rule now in `cleanDictation`, takes it to 95.5% exact and 1.4% WER on the e-commerce
set, level with Whisper given the product names. It has no live words and no product-name hints.

## Decision

Cohere Transcribe 2 Nano, on the person's computer, without live words (Wasim, 2026-12-29). It's more accurate than the
Whisper route on real speech, matches it on the store's own words, and lands the text in a few hundred milliseconds
instead of seconds. The browser build, its files and its numbers are in
[2026-12-29-dictation-on-device.md](2026-12-29-dictation-on-device.md); shipped in #3181.

## Cost

About $0.16 on house Workers AI: the Aura voices for 100 clips and Whisper for 220. Everything else ran on the Mac.
