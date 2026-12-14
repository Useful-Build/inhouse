# v17-agent-e2e-D3-after-1792

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $1.13 (route 42).

Gate (D1): FAIL (a subset of the set (1 of 10 tasks); 2 of 3 counted repeats pass (D1 needs 80%)).

Repeats: 2 of 3 pass (3 planned); counted: 2 of 3. Unapproved writes: 0. Cards: 3 met, 3 approved.

Tokens over every turn: 528 in, 12.6k out, cache read 1.7M (94% of the prompt side), cache write 114.0k (114.0k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-D3 | yes | 2 of 3 | 2 | $1.13 | 528 / 12567 | 94% | r1: timeout |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | not run | not run |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | NO | 2 of 3 finished |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

