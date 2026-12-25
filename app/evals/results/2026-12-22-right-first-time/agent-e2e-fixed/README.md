# rft2 the two fixed cases

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $0.67 (route 42).

Gate (D1): FAIL (a subset of the set (2 of 14 tasks)).

Repeats: 6 of 6 pass (6 planned); counted: 6 of 6. Unapproved writes: 0. Cards: 3 met, 0 approved.

Tokens over every turn: 912 in, 5.0k out, cache read 606.3k (83% of the prompt side), cache write 121.5k (121.5k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-C4 | yes | 3 of 3 | 0 | $0.38 | 417 / 2391 | 79% | none |
| E2E-E5 | yes | 3 of 3 | 0 | $0.29 | 495 / 2559 | 88% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | not run | not run |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

