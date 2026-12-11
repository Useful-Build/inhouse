# Speed milestone: after-numbers on the sandbox (2026-12-10)

**Verdict.** Faster where it was built to be, and proven on the numbers that don't depend on where the sandbox
lands. A follow-up message reaches the model in about a fifth of the time and shows its first words about 2.9 times
sooner. Whole answers finish sooner in every send scenario. A new chat's first message is unchanged, because no
start-ahead spare was taken in any run. Wall-clock page numbers (chat open, first load) are **inconclusive** on the
sandbox: no after-run landed in the baseline's placement. The production before and after is the number to trust
for those, and is measured after the house release with the same script as the before-run.

## The question

Did the Speed fleet (`fleet/speed`, plan `docs/history/2026-12-10-speed/plan.md`) make each bench scenario faster than
the baseline in `2026-12-10-speed-baseline-sandbox.md`, and by how much?

## What ran

- Bench: `app/e2e/real/speed-bench.spec.ts` on a PR sandbox, dispatched through `sandbox-test-deploy` with
  `full=true` and `only="real/speed-bench.spec.ts"`. Scripted model, so model time is fixed and small.
- Baseline: `main` before the fleet. Raw: `2026-12-10-speed-baseline-sandbox.jsonl`.
- Run 1: fleet at `3c5a4cf8`. 12 of 12 passed. Raw: `2026-12-10-speed-after-sandbox-run1.jsonl`.
- Run 2: fleet at `41483c71` (run 1 plus the review fixes and the spare signal fix). 11 of 12 passed: S2 failed
  waiting for the page's start-ahead signal, so run 2 has no S2. Raw: `2026-12-10-speed-after-sandbox-run2.jsonl`.
- Cost: nothing paid. Scripted model, sandbox inside the account's plan.

## Why the runs don't compare on wall-clock

Each dispatch makes fresh objects that start near the test runner, while the database stays in one region.

| Run | Object to database read (p50) | Edge read from the page (p50) | Data centre |
|---|---|---|---|
| Baseline | 8 ms | not recorded | not recorded |
| Run 1 | 39 ms | 66 ms | EWR |
| Run 2 | 106 ms | 232 ms | LAX |

A turn start makes about 9 database reads and a page load about 20 requests, so run 2 pays roughly 1 s more per
turn start and several hundred ms more per page than the baseline before any code runs. The bench's rule (both
calibration numbers within 25% or 5 ms) says neither after-run is comparable with the baseline. The numbers below
are therefore split into those measured inside one place and those that aren't.

## Numbers that don't depend on placement

Container marks are measured inside the container from the run's start there. Medians of 20 runs.

| Scenario | Mark | Baseline | Run 1 | Run 2 |
|---|---|---|---|---|
| S3 follow-up | first model request | 2,345 ms | 427 ms | 569 ms |
| S3 follow-up | first text | 2,617 ms | 571 ms | 893 ms |
| S3 follow-up | end of turn | 5,189 ms | 1,258 ms | 1,515 ms |
| S2 new chat (no spare taken) | first model request | 1,473 ms | 1,608 ms | failed |
| S2 new chat | end of turn | 4,091 ms | 3,097 ms | failed |
| S4 tool-heavy | end of turn | 8,614 ms | 5,666 ms | 6,887 ms |
| S4 tool-heavy | audit wait per tool call | 99 ms | 1 ms | 1 ms |

- S3: all 20 follow-ups ran on the kept session in both runs, with 0 reconnects and 0 fresh starts. Limiter now:
  the session store's load and the admit call, both network reads from the container (run 2: 273 ms and 297 ms).
- S2: no change to the start, as expected with no spare. The turn ends about 1 s sooner because the audit and the
  store's end-of-turn work no longer hold it.
- S4: the turn ends 2 to 3 s sooner. The audit record no longer blocks a read call.

Counts (pinned by unit guards on every PR, placement-free): a warm turn start makes 9 database reads in 4 rounds; a
tool call makes 1 hub listing and 1 member read; a chat open makes 4 reads; a streamed delta writes nothing; first
load starts all its requests before any answer.

## Numbers the person sees (wall-clock, placement-dependent)

Medians, worst in brackets. Run 1 is the closer placement; run 2 is the far one.

| Scenario | Baseline | Run 1 | Run 2 |
|---|---|---|---|
| S1 cold start, first words (5 runs) | 4.9 s (12.6 s) | 11.5 s (13.4 s) | 10.8 s (15.9 s) |
| S2 new chat, first words | 2.39 s (2.46 s) | 2.40 s (2.62 s) | failed |
| S2 new chat, last word | 4.54 s (7.70 s) | 3.74 s (5.32 s) | failed |
| S3 follow-up, first words | 3.13 s (3.29 s) | 1.08 s (1.26 s) | 1.91 s (2.21 s) |
| S3 follow-up, last word | 5.54 s (6.13 s) | 1.80 s (2.08 s) | 2.65 s (3.04 s) |
| S4 tool-heavy, first words | 5.43 s (5.58 s) | 4.88 s (5.57 s) | 7.29 s (8.57 s) |
| S4 tool-heavy, last word | 9.10 s (9.64 s) | 6.32 s (6.92 s) | 8.41 s (9.63 s) |
| S5 open a chat | 167 ms | 169 ms | 447 ms |
| S6 switch to an open chat | 44 ms | 42 ms | 30 ms |
| S7 open a long chat | 130 ms | 485 ms | 437 ms |
| S8 first load, app ready | 1,031 ms | 1,371 ms | 1,371 ms |
| S9 reload, app ready | 702 ms | 476 ms | 905 ms |
| S10 open Settings | 318 ms | 147 ms | 211 ms |

- S3 is faster in both placements: 2.9 times in run 1, 1.6 times in the far run 2.
- S1 looks slower. Five runs, a spread from 5.8 s to 13.4 s inside run 1, and a cold start is dominated by reads to
  the database and the store from a cold container. A code review of the cold path found no added step. Treat as
  not shown either way; run 2 records the container's boot marks for the next comparison.
- S5, S7, S8: slower on the clock in both after-runs. A local A/B of baseline and fleet on one machine
  (`2026-12-10-speed-page-regressions-local.md`) found the fleet equal or faster on each, so this is placement.
  S7's old `load_earlier_ms` also timed the bench's own polling and is replaced by `earlier_pages_ms`.

## The seven questions

1. **Limiter.** Follow-up: the store load and the admit call from the container. New chat: user, skills, spawn and
   CLI start (what a spare would skip). Pages: request round trips to a far database.
2. **Tuned alike.** Same spec, same scripted model, same deploy scripts. Not the same placement, see above.
3. **Limits.** S3's gain (about 1.9 s in the container) matches what was removed: spawn, restore, CLI start and
   the tool servers' connect, about 2 s in the baseline's marks.
4. **Errors.** Baseline and run 1: 12 of 12. Run 2: S2 failed (the bench never saw the page's signal in a spaced
   run; cause under investigation), the rest passed. No turn failed in S1, S3 or S4.
5. **Repeats.** 20 runs per scenario (5 for S1), medians and worst reported; two after-runs. The S3 gain is far
   outside the spread in both. Page-open differences are inside the placement effect.
6. **Does it matter.** First words and last word are what a person waits on; both are reported beside the marks.
7. **Did it happen.** `kept_turn` is 1 on all 40 S3 runs, `reconnects` 0, and each answer's text is asserted.

## Conclusion and what changed because of it

- Kept sessions, the background audit record and the lighter turn end are confirmed.
- The start-ahead spare is unproven: `spare_taken` is 0 in every run. Run 1's cause (the signal dropped when the
  socket wasn't open yet) is fixed; run 2's S2 failure is being diagnosed. `SESSION_PRESTART` costs a spare process
  for at most 60 s when it isn't taken and can be switched off alone.
- The sandbox can't settle wall-clock claims while its placement moves between dispatches. Clock budgets gate only
  in-container and in-page numbers for that reason.
- Production before-numbers were taken on 2026-12-10 with a saved script; the after-run uses the same script after
  the house release.
