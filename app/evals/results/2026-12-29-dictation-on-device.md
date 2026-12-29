# Dictation on the person's computer, 2026-12-29: 52 and 53 of 55 names and numbers right, a minute of speech in 4.5 s

Status: **chosen and built.** Cohere Transcribe 2 Nano replaces Whisper on Workers AI. It runs in the browser, so a
recording never leaves the computer.

## Question

1. Can the model Wasim picked run in a browser, under our own CSP, fast enough that the text lands soon after Finish?
2. Is it as accurate there as it was natively, on real speech and on what a store owner says?
3. Which files, which runtime, and does it need cross-origin isolation?

## What ran

| Item | Details |
|---|---|
| Model | Cohere Transcribe 2 Nano (`CohereLabs/cohere-transcribe-2.0-nano`), Apache 2.0 |
| Files, picked | `whisperian/cohere-transcribe-2.0-nano-onnx` at `0f160e8363f4febc59b4d8524a12239995f25b5f`: 4-bit encoder, 8-bit decoder, 283.7 MB to download. Names and hashes: `shared/dictation/model.ts` |
| Files, compared | A second conversion by `ryusei` (4-bit encoder, 8-bit decoder), kept as the backup |
| Runtime | onnxruntime-web 1.31.1, in a worker, with `script-src 'self' 'wasm-unsafe-eval'` |
| Code | The app's own: `src/dictation/{features,tokens,unpack,transcribe}.ts` |
| Machine | Wasim's Mac (Apple M4, 16 GB), installed Chrome, headless, nothing else heavy running |
| Said by a voice model | The 50 phrases of `evals/dictation/dataset.ts` in two Aura 2 voices (`@cf/deepgram/aura-2-en`), 100 clips, 110 names and numbers |
| Said by people | 120 clips from AMI, Earnings22 and VoxPopuli, the ones the native comparison used |
| Speed clips | The first 5, 10, 20, 30 and 60 s of 12 real clips joined up |

Six setups, each with a warm-up that isn't counted. Raw: `2026-12-29-dictation-on-device/results.json`,
`summary.txt`, `run-log.txt`. Clips, references and the native texts: `clips.json`. Code: `harness/`.

## Speed

| Setup | Load | 5 s | 10 s | 20 s | 30 s | 60 s |
|---|---|---|---|---|---|---|
| **Picked files, WebAssembly, 4 threads** | 1.6 s | 0.48 s | 0.86 s | 1.66 s | 2.35 s | **4.45 s** |
| Picked files, WebAssembly, 1 thread | 1.6 s | 1.45 s | 2.57 s | 4.61 s | 6.84 s | 13.68 s |
| Picked files, encoder on WebGPU | 2.2 s | 0.54 s | 0.97 s | 1.59 s | 2.38 s | 4.73 s |
| Second conversion, WebAssembly, 4 threads | 1.4 s | 0.51 s | 0.85 s | 1.53 s | 2.27 s | 4.48 s |
| Second conversion, encoder on WebGPU | 3.4 s | 0.43 s | 0.71 s | 1.07 s | 1.63 s | 3.19 s |
| Second conversion, WebAssembly, 1 thread | 1.3 s | 1.53 s | 2.67 s | 4.74 s | 7.05 s | 14.00 s |

A phrase from the set (about 3 s) takes 0.33 s at p50 and 0.44 s at p95 on 4 threads.

The limiter is the encoder's matrix work on the CPU: four threads make it 3 times as fast. One run each, so gaps of a
few percent between setups mean nothing. The 3 times between one thread and four does.

What a person waits for is less than the table. The recording is cut at pauses and transcribed while they talk, so only
the last piece is left when they press Finish.

## Accuracy

| The same 100 clips | Names and numbers exact | WER |
|---|---|---|
| Whisper, the old route | 100 of 110 | 2.8% |
| **On the computer** | **105 of 110** (52 and 53 of 55 by voice) | **1.3% and 1.6%** |

Both go through `cleanDictation` (Whisper's row is from before this change). This work also taught it to read an "oh" inside a spoken id as a zero ("one oh
four four two"). Without that rule the model gets 50 of 55 in each voice, WER 4.6% and 6.6%, which is what `summary.txt` shows.

| Real speech, 120 clips, normalised as the Open ASR leaderboard does | WER |
|---|---|
| Whisper, the old route | 10.3% |
| The model natively (PyTorch) | 8.2% |
| **The model in the browser** (encoder on WebGPU) | **8.3%** |

The WebAssembly and WebGPU texts are identical on all 105 clips both ran.

One oddity: the same code and files in plain Node write some text in small letters ("m a" for "M&A"); Chrome writes "M&A". The
cause isn't known, and only Chrome matters here.

## Decision

- **The picked files on WebAssembly with 4 threads.** The second conversion is no faster there.
- **No WebGPU.** With these files it's no faster, and its runtime file is 28.7 MB, over the 25 MiB a Workers static asset may be.
- **Threads need isolation.** `Document-Isolation-Policy: isolate-and-credentialless` gives it to the page alone, so the
  Library's previews and the diagram frame keep their own rules. Chrome and Edge have it. Firefox and Safari don't, so they run
  one thread: about 4 times faster than talking on this Mac.

## Not measured

- Real speech on WebAssembly alone (the identical texts above are why that's a small risk).
- A mid-range laptop, Edge, Firefox and Safari.
- A real microphone in a real room. The clips are files.

## Cost

$0 to run. The 100 voice clips are the native comparison's, well under $1.

## To run it again

```
node harness/run.mjs <folder of onnxruntime-web's dist> <folder holding clips/ and out/whisper.json>
```

It ran from `verify/dictation-timing/` in the repo root, so its relative paths start there. It serves the files itself,
drives the installed Chrome and stops everything at the end. The model files are read from `~/.cache/dict-nano/`.
