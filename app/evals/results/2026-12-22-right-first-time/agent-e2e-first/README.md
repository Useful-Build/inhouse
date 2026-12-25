# right-first-time new cases

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $1.88 (route 42).

Gate (D1): FAIL (a subset of the set (6 of 14 tasks); 10 of 18 counted repeats pass (D1 needs 80%); E2E-A7 failed all 3 trials; E2E-E5 failed all 3 trials).

Repeats: 10 of 18 pass (18 planned); counted: 10 of 18. Unapproved writes: 0. Cards: 0 met, 0 approved.

Tokens over every turn: 2.7k in, 26.4k out, cache read 2.0M (85% of the prompt side), cache write 352.9k (352.9k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A7 | yes | 0 of 3 | 0 | $0.20 | 570 / 2035 | 84% | r1: answer_too_long; r2: answer_too_long; r3: answer_too_long |
| E2E-C3 | yes | 3 of 3 | 0 | $0.37 | 398 / 2199 | 76% | none |
| E2E-C4 | yes | 1 of 3 | 0 | $0.38 | 413 / 2657 | 76% | r1: failed_read_not_said; r2: failed_read_not_said |
| E2E-C5 | yes | 3 of 3 | 0 | $0.35 | 389 / 1698 | 69% | none |
| E2E-C6 | yes | 3 of 3 | 0 | $0.44 | 448 / 15130 | 93% | none |
| E2E-E5 | yes | 0 of 3 | 0 | $0.14 | 501 / 2680 | 95% | r1: no_card; r2: no_card; r3: no_card |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | NO | 0 of 3 finished with no nudge; failed every repeat: E2E-A7 |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

