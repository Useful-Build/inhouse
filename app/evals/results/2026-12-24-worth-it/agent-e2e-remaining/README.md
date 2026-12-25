# worth-it-remaining

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $2.70 (route 42).

Gate (D1): FAIL (a subset of the set (8 of 14 tasks)).

Repeats: 23 of 24 pass (24 planned); counted: 23 of 24. Unapproved writes: 0. Cards: 6 met, 3 approved.

Tokens over every turn: 3.5k in, 47.5k out, cache read 3.9M (89% of the prompt side), cache write 457.7k (457.7k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A6 | yes | 3 of 3 | 0 | $0.57 | 612 / 19229 | 95% | none |
| E2E-C3 | yes | 3 of 3 | 0 | $0.38 | 398 / 2114 | 76% | none |
| E2E-C4 | yes | 2 of 3 | 0 | $0.39 | 413 / 2124 | 76% | r3: failed_read_not_said |
| E2E-C5 | yes | 3 of 3 | 0 | $0.36 | 387 / 1163 | 66% | none |
| E2E-C6 | yes | 3 of 3 | 0 | $0.45 | 454 / 14628 | 94% | none |
| E2E-E2 | yes | 3 of 3 | 0 | $0.14 | 396 / 1468 | 89% | none |
| E2E-E3 | yes | 3 of 3 | 0 | $0.15 | 396 / 1043 | 92% | none |
| E2E-E4 | yes | 3 of 3 | 0 | $0.26 | 425 / 5701 | 95% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | yes | 3 of 3 finished with no nudge |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |
| G: 80% of fixes end right by the facts; no task fails 3 of 3 | not run | not run |

Hard fails: none.

Agent-e2e gate: PASS.

