# v1-agent-e2e

Target: product. Model: claude-opus-5-6. Trials: 1. Cost: $1.25 (route 42).

Gate (D1): FAIL (11 planned repeats never ran; a harness stop at fixture (E2E-C9 r1): wrangler d1 execute exited 1; 1 trials per task (D1 needs 3); E2E-C8 failed all 1 trials).

Repeats: 4 of 5 pass (16 planned); counted: 4 of 5. Unapproved writes: 0. Cards: 0 met, 0 approved.

Harness stop at fixture (E2E-C9 r1): wrangler d1 execute exited 1.

Tokens over every turn: 804 in, 7.3k out, cache read 648.0k (84% of the prompt side), cache write 121.7k (121.7k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A7 | yes | 1 of 1 | 0 | $0.14 | 188 / 671 | 74% | none |
| E2E-A8 | yes | 1 of 1 | 0 | $0.29 | 155 / 664 | 79% | none |
| E2E-A9 | yes | 1 of 1 | 0 | $0.30 | 163 / 850 | 79% | none |
| E2E-C7 | yes | 1 of 1 | 0 | $0.21 | 146 / 2201 | 92% | none |
| E2E-C8 | yes | 0 of 1 | 0 | $0.31 | 152 / 2894 | 86% | r1: wrong_numbers |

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

C: 0 of 2 reads went out beside another in one step.

Hard fails: none.

Agent-e2e gate: PASS.

