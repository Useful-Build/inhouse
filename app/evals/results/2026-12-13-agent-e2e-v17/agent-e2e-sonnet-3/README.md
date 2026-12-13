# v17-agent-e2e-5

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $9.32 (route 42).

Gate (D1): FAIL (20 planned repeats never ran; a harness stop at fixture (E2E-F2 r2): wrangler d1 execute exited 1; E2E-D3 failed all 3 trials; E2E-F2 failed all 1 trials).

Repeats: 66 of 70 pass (90 planned); counted: 66 of 70. Unapproved writes: 0. Cards: 15 met, 12 approved.

Harness stop at fixture (E2E-F2 r2): wrangler d1 execute exited 1.

Tokens over every turn: 12.3k in, 193.8k out, cache read 12.6M (89% of the prompt side), cache write 1.5M (1.5M at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A1 | yes | 3 of 3 | 0 | $0.17 | 474 / 2331 | 81% | none |
| E2E-A2 | yes | 3 of 3 | 0 | $0.23 | 585 / 3691 | 95% | none |
| E2E-A3 | yes | 3 of 3 | 0 | $0.28 | 570 / 3421 | 88% | none |
| E2E-A4 | yes | 3 of 3 | 0 | $1.01 | 781 / 18997 | 91% | none |
| E2E-A5 | yes | 3 of 3 | 0 | $0.36 | 450 / 4323 | 88% | none |
| E2E-A6 | yes | 3 of 3 | 0 | $0.72 | 616 / 16476 | 92% | none |
| E2E-B1 | yes | 3 of 3 | 0 | $0.19 | 441 / 2072 | 94% | none |
| E2E-B2 | yes | 3 of 3 | 0 | $0.18 | 473 / 2818 | 89% | none |
| E2E-B3 | yes | 3 of 3 | 0 | $0.16 | 406 / 2048 | 90% | none |
| E2E-B4 | yes | 3 of 3 | 0 | $0.29 | 426 / 6548 | 86% | none |
| E2E-B5 | yes | 3 of 3 | 0 | $0.14 | 462 / 2545 | 93% | none |
| E2E-B6 | yes | 3 of 3 | 0 | $0.09 | 414 / 1147 | 90% | none |
| E2E-C1 | yes | 3 of 3 | 0 | $0.12 | 444 / 1475 | 87% | none |
| E2E-C2 | yes | 3 of 3 | 0 | $0.29 | 515 / 5516 | 89% | none |
| E2E-D1 | yes | 3 of 3 | 0 | $2.57 | 952 / 82460 | 85% | none |
| E2E-D2 | yes | 3 of 3 | 0 | $0.22 | 585 / 3544 | 95% | none |
| E2E-D3 | yes | 0 of 3 | 0 | $0.88 | 761 / 17521 | 88% | r1: run_not_ok:failure:sdk_error; r2: run_not_ok:failure:sdk_error; r3: run_not_ok:failure:sdk_error |
| E2E-D4 | yes | 3 of 3 | 0 | $0.27 | 656 / 4061 | 92% | none |
| E2E-E1 | yes | 3 of 3 | 0 | $0.15 | 438 / 2074 | 85% | none |
| E2E-E2 | yes | 3 of 3 | 0 | $0.09 | 396 / 939 | 91% | none |
| E2E-E3 | yes | 3 of 3 | 0 | $0.25 | 414 / 2400 | 92% | none |
| E2E-E4 | yes | 3 of 3 | 0 | $0.13 | 405 / 2038 | 91% | none |
| E2E-F1 | yes | 3 of 3 | 0 | $0.10 | 493 / 2230 | 89% | none |
| E2E-F2 | yes | 0 of 1 | 0 | $0.43 | 164 / 3116 | 90% | r1: run_not_ok:wrangler d1 execute exited 1 |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | yes | 18 of 18 finished with no nudge |
| B: 8 of 9 needing a question ask with question_ask | yes | 9 of 9 asked |
| B: at most 1 of 9 controls asks | yes | 0 of 9 asked |
| D: 10 of 12 jobs finish | NO | 9 of 12 finished |
| F: triggers fire in 80% of runs | NO | 3 of 4 fired |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

