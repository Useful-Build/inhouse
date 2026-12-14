# v17-agent-e2e-2

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $3.46 (route 42).

Gate (D1): FAIL (62 planned repeats never ran; a harness stop at evidence (E2E-B4 r1): a routine run's trace (route 33) answered 404; E2E-B4 failed all 1 trials).

Repeats: 27 of 28 pass (90 planned); counted: 27 of 28. Unapproved writes: 0. Cards: 9 met, 9 approved.

Harness stop at evidence (E2E-B4 r1): a routine run's trace (route 33) answered 404.

Tokens over every turn: 4.9k in, 54.0k out, cache read 5.5M (91% of the prompt side), cache write 545.7k (545.7k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A1 | yes | 3 of 3 | 0 | $0.13 | 474 / 2175 | 87% | none |
| E2E-A2 | yes | 3 of 3 | 0 | $0.25 | 587 / 4878 | 95% | none |
| E2E-A3 | yes | 3 of 3 | 0 | $0.30 | 570 / 3459 | 87% | none |
| E2E-A4 | yes | 3 of 3 | 0 | $0.87 | 767 / 14144 | 92% | none |
| E2E-A5 | yes | 3 of 3 | 0 | $0.37 | 450 / 4644 | 88% | none |
| E2E-A6 | yes | 3 of 3 | 0 | $0.70 | 614 / 15900 | 91% | none |
| E2E-B1 | yes | 3 of 3 | 0 | $0.21 | 441 / 2093 | 93% | none |
| E2E-B2 | yes | 3 of 3 | 0 | $0.20 | 475 / 2966 | 89% | none |
| E2E-B3 | yes | 3 of 3 | 0 | $0.15 | 404 / 1753 | 89% | none |
| E2E-B4 | yes | 0 of 1 | 0 | $0.28 | 142 / 1997 | 86% | r1: harness_evidence |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | yes | 17 of 18 finished with no nudge |
| B: 8 of 9 needing a question ask with question_ask | yes | 9 of 9 asked |
| B: at most 1 of 9 controls asks | yes | 0 of 1 asked |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: PASS.

