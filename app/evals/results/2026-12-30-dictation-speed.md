# Faster dictation, 2026-12-30: a typical 10 s dictation lands in 0.44 s instead of 0.83 s, not the 4 times we wanted

Status: **shipped as the default, target missed.** The rest needs the encoder on WebGPU, which is Wasim's call.

## Question

Wasim asked for dictation "as fast as possible and as accurate as possible", at least 4 times shorter from Stop (the Finish
button) to text. Where does the time go, and how much of it can go without losing words?

## Result

Run 5, warm, Chrome, 4 threads. Before and after took turns.

| From Stop to text | Runs a side | Before, p50 (range) | Now, p50 (range) | Typical gain |
|---|---|---|---|---|
| 10 s | 15 | 834 ms (705 to 1,053) | **443 ms** (0 to 875) | 1.9x |
| 30 s | 10 | 812 ms (458 to 2,284) | **672 ms** (37 to 1,747) | 1.2x |
| 10 s, first after a page load | 4 | 948 ms (890 to 969) | 844 ms (610 to 927) | 1.1x |
| 3 s, first after a page load | 1 | 503 ms | 95 ms | 5x, one run |
| 10 s on one thread | 15 | 2,463 ms (2,239 to 2,704) | 2,437 ms (2,242 to 2,637) | none, on purpose |

It isn't always faster: 4 of the 30 pairs on 4 threads were slower than before, three by under 0.1 s and one by 0.37 s (a
guess was in the way, and other programs used 3.6 cores).

| Accuracy (run 4) | Before | Now |
|---|---|---|
| Real speech, wrong words, repo scorer (120 clips) | 10.71% | 10.85% |
| Real speech, scored as the Open ASR leaderboard does | 8.56% | 8.60% |
| Long clips, up to 34 s (32) | 10.62% | 10.54% |
| Store names and numbers exact | 105 of 110 | 106 of 110 |

The accuracy numbers come from the harness, not from the app's own capture and worker as the timings do. It runs the app's
`makePieces` and `transcribe` in its own worker, on the 16 kHz clips themselves (no microphone, no resampling), as if every
guess were ready at once.

| Target | Got | Met |
|---|---|---|
| p50 at most 250 ms for 10 s and 30 s | 443 and 672 ms | no |
| p95 at most 600 ms | 875 and 1,747 ms (the slowest run each) | no |
| First dictation within 300 ms of a warm one | 401 ms apart at 10 s, on different clips | no |
| One thread, 10 s: at most 700 ms | 2,437 ms | no |
| Names and numbers: at least 105 of 110 | 106 | yes |
| Real speech: at most 8.5% wrong | 8.60%; the code before is at 8.56% on these clips | no, by 0.1 |
| Pieces within 0.3 points of the clip heard whole | 10.54%, and 10.76% whole (run 1) | yes |
| Same download size | same files | yes |

## The bottleneck

Nothing was transcribed before Stop unless someone had talked for 12 s and then paused for 0.7 s. So a 10 s dictation did all its
work after Stop. Of that work about 70% is the encoder, about 25% the decoder (8 ms a word piece); the sound picture and the
bridge are the rest (run 1).

The first dictation after a page load was no slower than a warm one before the change (run 1: 947 and 1,020 ms), so the warm-up
the plan asked for wasn't built.

## What shipped

- **Transcribing ahead.** At each 0.2 s pause the open piece is transcribed as if the person had stopped. If they did, Finish
  uses that text. If they talk on, it's thrown away.
- **Soft voices.** That text only counts if what followed stayed near the room's own quiet (run 3 shows why). The room is
  judged by what was heard before, so a soft last word is never its own measure.
- **Better cuts past 12 s.** A cut needs the next, longer answer to have the same words up to that pause, and never falls
  beside a number, a code or an id word. The old 0.7 s pause rule stays as the fallback.
- **Four threads only.** The encoder can't be stopped halfway, so on fewer threads (Firefox and Safari get one) an outdated
  guess would hold up the real text. Nothing is guessed while the model loads either.
- **"hash 204" becomes "#204"**, the one extra store entity.
- **Words before the 30 s limit** are no longer dropped when Stop follows right after it.

What limits it now is still the encoder: it has to hear the whole open piece again at the last pause, and that takes about
0.8 s for 10 s of speech. Someone who presses Stop sooner than that waits for the rest. In a room as loud as the app's silence
line no pause is found, and nothing is gained.

## The five runs

All on Wasim's Mac (Apple M4, 16 GB), Chrome 159 headless, onnxruntime-web 1.31.1, the same model files as
[2026-12-29](2026-12-29-dictation-on-device.md). "Before" is `05bbc0161`.

| Run | Raw | What it showed | Noise |
|---|---|---|---|
| 1 | `baseline` | The stage split, and the wait before | Other builds running, load 4.7 to 13 |
| 2 | `after` (`61713f572`) | Cutting wherever the model ended a sentence: 10 s in 268 ms, but real speech 12.58% wrong | Other programs used 0.7 to 5.3 cores |
| 3 | `settings` (`1846ba95d`) | Cutting only where a longer answer agrees: still 11.88% (sentences) and 11.84% (clauses too) | About 0.5 to 1 core |
| 4 | `default` (`f50edf223`) | Soft voices heard: 10.85% as shipped, 11.11% with early cuts. One thread was slower than before | About 0.5 to 0.9 core while timing. A median of 4 while the shipped code's accuracy was scored, which slows it but doesn't change its text |
| 5 | `final` (`56b15e316`) | The timings above. One thread as before | Mostly under 1 core, 4.1 in one session |

Run 5 has no accuracy part: on 4 threads the code that cuts and guesses was the same as in run 4. One thread's accuracy wasn't
measured separately.

Two fixes from the review came after run 5: a stricter test for a soft word after a long talk, and no guesses while the model
loads. A dry run without the model showed the last text covers the same sound as before on all 252 accuracy clips. Of the 18
live clips one differs, a cold one (`voxpopuli-817`). The new rule makes about 4% more guesses, so nothing was timed again.

Only the median and range of run 5 should be quoted. The clips in runs 1 to 3 ended in perfect silence, which flattered the new
code; from run 4 they end in the sound of their own room.

## Tried and dropped

- **Trusting the model's own full stop** (run 2). It ends a sentence at nearly every pause, so sentences were cut in two and
  "LAMP-7" was lost.
- **Cutting early where a longer answer agrees** (`CUT_EARLY` in `src/dictation/pieces.ts`, off). In run 4 it took a warm 10 s
  dictation from 495 to 424 ms and a 30 s one from 532 to 525 ms. It cost 0.40 points of real speech by the repo scorer (0.15 by
  the leaderboard's) against the code before, where 0.3 was the limit.
- **Checking the last guess's words in one go**, to save most of the decoder's time. This decoder file gives scores for the last
  word piece only, so it can't check several at once.

Run 3 first looked like a verdict on cutting. Clip by clip it wasn't: 29 of the 31 or 32 extra wrong words were in clips that
were never cut, mostly soft endings the code took for silence.

## Still open: WebGPU

In run 1 the encoder took 351 ms on WebGPU and 999 ms on 4 threads for 10 s, 2.8 times faster, and the whole clip 619 against
1,394 ms. That run was noisy, and a loaded processor makes the 4-thread side look worse: on the quiet Mac the whole clip takes
about 0.83 s. So expect less than 2.8 times, and measure again first. It needs a 28.7 MB runtime file, over the 25 MiB a Workers
asset may be, and header and build changes.

## Not measured

A real microphone, a slower laptop, Edge, Firefox and Safari themselves (one thread in Chrome stood in for the last two), and
the battery cost of the guesses that are thrown away.

## Cost

$0. It all ran on the Mac.

## To run it again

```
cd app && ~/.agents/tools/heavy-lock.sh node evals/results/2026-12-30-dictation-speed/harness/run.mjs \
  --model <the model's files> --clips <the clips of 2026-12-29> --code before=05bbc0161,now=worktree --out <name>
```

It builds a page round the app's own engine, capture and worker, plays clips into it at talking speed and presses Stop 0.3, 0.6
or 1 s after the last word. The options are at the top of `run.mjs`. `summary.mjs` prints a run again (the `.txt`
files were printed when p50 was still the lower of the two middle runs), and `real.py` gives the
leaderboard's score. The harness changed between the runs; git has each version. The clips aren't committed:
[2026-12-29-dictation-bakeoff.md](2026-12-29-dictation-bakeoff.md) says how to fetch them.
