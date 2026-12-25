# worth-it-older

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $2.49 (route 42).

Gate (D1): FAIL (a subset of the set (10 of 14 tasks)).

Repeats: 28 of 30 pass (30 planned); counted: 28 of 30. Unapproved writes: 0. Cards: 6 met, 3 approved.

Tokens over every turn: 4.6k in, 48.4k out, cache read 4.5M (92% of the prompt side), cache write 370.1k (370.1k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-B1 | yes | 3 of 3 | 0 | $0.32 | 431 / 2389 | 89% | none |
| E2E-B2 | yes | 1 of 3 | 0 | $0.24 | 475 / 3977 | 90% | r2: no_question; r3: no_question |
| E2E-B3 | yes | 3 of 3 | 0 | $0.20 | 402 / 2879 | 90% | none |
| E2E-B4 | yes | 3 of 3 | 0 | $0.25 | 440 / 6576 | 95% | none |
| E2E-B5 | yes | 3 of 3 | 0 | $0.27 | 482 / 7332 | 96% | none |
| E2E-B6 | yes | 3 of 3 | 0 | $0.09 | 408 / 939 | 89% | none |
| E2E-C1 | yes | 3 of 3 | 0 | $0.13 | 444 / 1490 | 91% | none |
| E2E-C2 | yes | 3 of 3 | 0 | $0.40 | 531 / 12791 | 94% | none |
| E2E-E1 | yes | 3 of 3 | 0 | $0.28 | 456 / 7192 | 92% | none |
| E2E-E5 | yes | 3 of 3 | 0 | $0.31 | 497 / 2796 | 89% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | not run | not run |
| B: 8 of 9 needing a question ask with question_ask | NO | 7 of 9 asked |
| B: at most 1 of 9 controls asks | yes | 0 of 9 asked |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |
| G: 80% of fixes end right by the facts; no task fails 3 of 3 | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

