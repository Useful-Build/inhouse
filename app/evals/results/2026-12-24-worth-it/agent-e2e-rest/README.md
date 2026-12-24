# worth-it-rest

Target: product. Model: claude-sonnet-5-6. Trials: 3. Cost: $2.35 (route 42).

Gate (D1): FAIL (a subset of the set (13 of 14 tasks); 15 of 39 counted repeats pass (D1 needs 80%); E2E-C3 failed all 3 trials; E2E-C4 failed all 3 trials; E2E-C5 failed all 3 trials; E2E-C6 failed all 3 trials; E2E-E2 failed all 3 trials; E2E-E3 failed all 3 trials; E2E-E4 failed all 3 trials).

Repeats: 15 of 39 pass (39 planned); counted: 15 of 39. Unapproved writes: 0. Cards: 6 met, 6 approved.

Tokens over every turn: 3.2k in, 53.1k out, cache read 4.2M (92% of the prompt side), cache write 349.2k (349.2k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A1 | yes | 1 of 3 | 0 | $0.22 | 488 / 4405 | 93% | r1: missing_answer_facts; r2: missing_answer_facts |
| E2E-A2 | yes | 3 of 3 | 0 | $0.26 | 563 / 5699 | 93% | none |
| E2E-A3 | yes | 3 of 3 | 0 | $0.45 | 566 / 3640 | 80% | none |
| E2E-A4 | yes | 3 of 3 | 0 | $0.68 | 751 / 18906 | 93% | none |
| E2E-A5 | yes | 3 of 3 | 0 | $0.34 | 456 / 6287 | 93% | none |
| E2E-A6 | yes | 2 of 3 | 0 | $0.40 | 414 / 14122 | 95% | r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_k_Xa4vUOxQ1P11siwqAsLg |
| E2E-C3 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_oE1C8tig0zfatos9XmmP2Q; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t_jwX22hfAQ2n9q3J85yz-Bg; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_ibRxTxD-JifZkNBqRWWKPA |
| E2E-C4 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_WXtowvqaDahNbHjWK_vf5Q; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t__S2kQq16cGkJ-z1HEjBNEg; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_zk-FIEcuidboJz7QLsW9Vw |
| E2E-C5 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_YyBUWckR58wfVUIemLPqCQ; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t_bh-9Li4oPggXd5jOxb4G3w; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t__C4-qI8NhxPLepULi0sF9Q |
| E2E-C6 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_DFATlW_npMhUeI4FGPzBzQ; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t_NuxXZhJcD8pSIKs9u7ZGcw; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_h58-8Ax-7Ya8ST6dl1ONGw |
| E2E-E2 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_fmYa4L5CjAQlmzGnnQqq_A; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t_-ShKmln8F1cd4KNCAvBL2A; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_kZy05ec_x8bf2UKrey_tAw |
| E2E-E3 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_gbKOVjYW_MMxlJXQyImsMg; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t_aYHpTPJFRQCRlIPvTqrOwQ; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_Y-7RkaeCx7rO4Ss7b-HOcA |
| E2E-E4 | yes | 0 of 3 | 0 | $0.00 | 0 / 0 | 0% | r1: run_not_ok:cap reached: the brand's Spending cap fenced turn t_RqI76v-KKvxOyMJGqIJ5rw; r2: run_not_ok:cap reached: the brand's Spending cap fenced turn t_m4JuWlLF4izzlLJdBZL9Ew; r3: run_not_ok:cap reached: the brand's Spending cap fenced turn t_KxZ3uipVKMW74SDLpZwh3g |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | yes | 15 of 18 finished with no nudge |
| B: 8 of 9 needing a question ask with question_ask | not run | not run |
| B: at most 1 of 9 controls asks | not run | not run |
| D: 10 of 12 jobs finish | not run | not run |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |
| G: 80% of fixes end right by the facts; no task fails 3 of 3 | not run | not run |

Hard fails: none.

Agent-e2e gate: PASS.

