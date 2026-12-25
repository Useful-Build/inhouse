# speed3-e2e-d3

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $0.43 (route 42).

Gate (D1): FAIL (a subset of the set (1 of 10 tasks)).

Repeats: 3 of 3 pass (3 planned); counted: 3 of 3. Unapproved writes: 0. Cards: 3 met, 3 approved.

Tokens over every turn: 733 in, 10.4k out, cache read 685.0k (91% of the prompt side), cache write 64.3k (64.3k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-D3 | yes | 3 of 3 | 0 | $0.43 | 733 / 10444 | 91% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | not run | not run |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | yes | 3 of 3 finished |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: PASS.

