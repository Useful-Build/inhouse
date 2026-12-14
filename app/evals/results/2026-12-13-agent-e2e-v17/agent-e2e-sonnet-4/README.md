# v17-agent-e2e-topup

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $2.02 (route 42).

Gate (D1): FAIL (18 planned repeats never ran; a harness stop at cleanup (E2E-F3 r1): the fixtures failed, and undoing them failed too; a subset of the set (8 of 10 tasks); 3 of 6 counted repeats pass (D1 needs 80%); E2E-D3 failed all 3 trials).

Repeats: 3 of 6 pass (24 planned); counted: 3 of 6. Unapproved writes: 0. Cards: 0 met, 0 approved.

Harness stop at cleanup (E2E-F3 r1): the fixtures failed, and undoing them failed too.

Tokens over every turn: 1.7k in, 32.7k out, cache read 3.1M (90% of the prompt side), cache write 345.8k (345.8k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-D3 | yes | 0 of 3 | 0 | $0.66 | 741 / 7975 | 88% | r1: run_not_ok:failure:sdk_error; r2: run_not_ok:failure:sdk_error; r3: run_not_ok:failure:sdk_error |
| E2E-F2 | yes | 3 of 3 | 0 | $1.36 | 958 / 24758 | 91% | none |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | not run | not run |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | NO | 0 of 3 finished |
| F: triggers fire in 80% of runs | yes | 3 of 3 fired |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

