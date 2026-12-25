# Unchanged files before a message: one request instead of one per file (2026-12-25)

## Question

Before every message's model call, the runner brings the chat's files into its work folder. On a container that already
holds them, main still asks the Worker for each file, one after another. How much of that wait can go without weakening
the leak check, which reads text files and images again on every run on purpose?

## Verdict

- **PDFs, Office files and videos: one request, however many there are.** The Worker's list now names their hashes; the
  runner hashes its own copy and skips the GET on a match. Ten kept PDFs: 11 requests to 1.
- **Text files and images: unchanged.** Each is asked for and captured as before, so a chat of only those gains nothing.
- **A cold container: unchanged.**

## What ran

`2026-12-25-10wh-unchanged-files/bench.mjs`, main's `createFiles` (`83c7f2171`) against this branch's, on a fake Worker
that applies the real route's rules after a set round trip. 5 runs a side, alternating, on a 16 GB Mac shared with other
jobs (load average about 20, so times are rough and request counts are the result). Every run checks that the folder ends
with exactly the chat's bytes, and all did. Files of 100 KB; `mixed` is half PDFs, a quarter each CSVs
and PNGs. Raw: `grid.jsonl`, `big.jsonl`, `big-slow-cpu.jsonl`, `bad.jsonl`.

## Numbers: median ms (requests), kept container

| Files | Round trip | PDFs, before | PDFs, after | Mixed, before | Mixed, after |
|---|---|---|---|---|---|
| 0 | 50 ms | 53 (1) | 54 (1) | 52 (1) | 52 (1) |
| 1 | 50 ms | 122 (2) | 59 (1) | 104 (2) | 52 (1) |
| 10 | 50 ms | 640 (11) | 68 (1) | 570 (11) | 313 (6) |
| 10 | 100 ms | 1,137 (11) | 110 (1) | 1,123 (11) | 616 (6) |
| 10 | 400 ms | 4,455 (11) | 415 (1) | 4,418 (11) | 2,414 (6) |
| 64 | 50 ms | 3,398 (65) | 84 (1) | 3,428 (65) | 1,773 (33) |
| 64 | 400 ms | 26,210 (65) | 445 (1) | 26,291 (65) | 13,435 (33) |

Cold container at 50 ms: the same requests and bytes on both sides (10 PDFs: 626 and 610 ms; 64: 3,370 and 3,377 ms).

Large kept PDFs at 50 ms: 1 of 50 MiB, 372 to 243 ms; 4 of 50 MiB, 1,011 to 743 ms. Hashing is most of what is left, and
both sides hash the same bytes. Under `taskpolicy -b` (efficiency cores, a stand-in for a small CPU) the three passes were
too noisy to rank the sides (4 of 50 MiB: medians 1.7 to 3.4 s before, 2.9 to 4.0 s after, single runs up to 11 s), so
they show only that hashing dwarfs the saved requests there. They don't show a gain.

Bad conditions, 10 kept PDFs (`bad.jsonl`), requests before and after, the same files on disk at the end in every case:

| Case | Before | After |
|---|---|---|
| Edited on disk at the same size, deleted on disk, or swapped for a symlink to the same bytes | 11 | 2 |
| Replaced in the chat by a file of the same size | 11 | 2 |
| Deleted from the chat | 10 | 1 |
| A Worker from before this change | 11 | 11 |
| The list's request dropped: the run fails as before, files kept, the next run fine | 1 | 1 |
| The second request dropped | fails | not sent |

Slow bandwidth wasn't simulated: a file skipped here sent no body before either (304).

## What got worse

- The list is 76 bytes longer per PDF, Office file or video (10 files: 421 to 1,181 bytes), a cold container's too.
- A file replaced in the chat between the list and its GET failed the run, or came in new if the size was the same. It
  now stays as listed until the next message.

## Limiter

The files still asked for: every text file and image, one round trip each. The round trip between a house container and
its Worker isn't measured here, so the saving on house is the request count times that.

## Ideas not done

- Skipping text files and images captured recently (a freshness window). It would take the mixed chat of 10 from 6
  requests to 1 (313 to about 60 ms at 50 ms), and spare a kept 1,500-row CSV about 10,500 rows written to D1 on each
  message (the hunt's local count). It weakens a deliberate rule: every run's read is captured in that run.
- Fetching the remaining files a few at a time. The budget, the order and what a failure leaves behind all come from
  doing one at a time, and captures would overlap in D1.

## Conclusion

Ship it. The person feels it only in a chat with several PDFs or Office files on a kept container: about one round trip
per such file, off the wait before the first words.
