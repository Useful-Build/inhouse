# worth-it-b2

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $0.31 (route 42).

Gate (D1): FAIL (a subset of the set (1 of 14 tasks)).

Repeats: 3 of 3 pass (3 planned); counted: 3 of 3. Unapproved writes: 0. Cards: 0 met, 0 approved.

Tokens over every turn: 479 in, 4.9k out, cache read 454.8k (89% of the prompt side), cache write 54.2k (54.2k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-B2 | yes | 3 of 3 | 0 | $0.31 | 479 / 4917 | 89% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | not run | not run |
| B: 8 of 9 needing a question ask with question_ask | yes | 3 of 3 asked |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |
| G: 80% of fixes end right by the facts; no task fails 3 of 3 | not run | not run |

Hard fails: none.

Agent-e2e gate: PASS.

