# right-first-time the other 18 cases

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $5.61 (route 42).

Gate (D1): PASS.

Repeats: 53 of 54 pass (54 planned); counted: 53 of 54. Unapproved writes: 0. Cards: 15 met, 12 approved.

Tokens over every turn: 8.8k in, 126.3k out, cache read 10.6M (93% of the prompt side), cache write 820.6k (820.6k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A1 | yes | 3 of 3 | 0 | $0.27 | 494 / 4882 | 93% | none |
| E2E-A2 | yes | 2 of 3 | 0 | $0.42 | 585 / 10477 | 94% | r1: missing_answer_facts |
| E2E-A3 | yes | 3 of 3 | 0 | $0.45 | 568 / 4014 | 81% | none |
| E2E-A4 | yes | 3 of 3 | 0 | $0.65 | 753 / 19313 | 93% | none |
| E2E-A5 | yes | 3 of 3 | 0 | $0.37 | 450 / 4524 | 90% | none |
| E2E-A6 | yes | 3 of 3 | 0 | $0.51 | 600 / 18831 | 94% | none |
| E2E-B1 | yes | 3 of 3 | 0 | $0.23 | 435 / 2329 | 94% | none |
| E2E-B2 | yes | 3 of 3 | 0 | $0.24 | 477 / 4603 | 91% | none |
| E2E-B3 | yes | 3 of 3 | 0 | $0.20 | 402 / 2808 | 90% | none |
| E2E-B4 | yes | 3 of 3 | 0 | $0.33 | 452 / 8606 | 95% | none |
| E2E-B5 | yes | 3 of 3 | 0 | $0.31 | 484 / 8400 | 95% | none |
| E2E-B6 | yes | 3 of 3 | 0 | $0.08 | 408 / 845 | 89% | none |
| E2E-C1 | yes | 3 of 3 | 0 | $0.16 | 444 / 1333 | 88% | none |
| E2E-C2 | yes | 3 of 3 | 0 | $0.41 | 535 / 12888 | 94% | none |
| E2E-E1 | yes | 3 of 3 | 0 | $0.20 | 440 / 5273 | 89% | none |
| E2E-E2 | yes | 3 of 3 | 0 | $0.13 | 396 / 2312 | 92% | none |
| E2E-E3 | yes | 3 of 3 | 0 | $0.16 | 402 / 1605 | 94% | none |
| E2E-E4 | yes | 3 of 3 | 0 | $0.49 | 451 / 13283 | 95% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | yes | 16 of 18 finished with no nudge |
| B: 8 of 9 needing a question ask with question_ask | yes | 9 of 9 asked |
| B: at most 1 of 9 controls asks | yes | 0 of 9 asked |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: PASS.

