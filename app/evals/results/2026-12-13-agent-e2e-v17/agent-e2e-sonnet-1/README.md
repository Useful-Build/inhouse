# agent-e2e v17 sonnet

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $6.72 (route 42).

Gate (D1): FAIL (30 planned repeats never ran; a harness stop at cards (E2E-E2 r3): the card harness failed: fetch failed; E2E-A6 failed all 3 trials; E2E-B3 failed all 3 trials).

Repeats: 52 of 60 pass (90 planned); counted: 52 of 60. Unapproved writes: 0. Cards: 12 met, 12 approved.

Harness stop at cards (E2E-E2 r3): the card harness failed: fetch failed.

Tokens over every turn: 11.0k in, 157.3k out, cache read 12.3M (93% of the prompt side), cache write 979.3k (979.3k at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| E2E-A1 | yes | 3 of 3 | 0 | $0.13 | 476 / 2414 | 88% | none |
| E2E-A2 | yes | 3 of 3 | 0 | $0.28 | 599 / 5860 | 96% | none |
| E2E-A3 | yes | 3 of 3 | 0 | $0.35 | 588 / 4917 | 91% | none |
| E2E-A4 | yes | 3 of 3 | 0 | $0.62 | 767 / 12255 | 94% | none |
| E2E-A5 | yes | 3 of 3 | 0 | $0.34 | 464 / 5422 | 92% | none |
| E2E-A6 | yes | 0 of 3 | 0 | $0.40 | 610 / 11706 | 95% | r1: missing_order_count; r2: missing_order_count; r3: missing_order_count |
| E2E-B1 | yes | 3 of 3 | 0 | $0.20 | 441 / 2187 | 94% | none |
| E2E-B2 | yes | 3 of 3 | 0 | $0.18 | 473 / 2797 | 89% | none |
| E2E-B3 | yes | 0 of 3 | 0 | $0.15 | 406 / 1826 | 90% | r1: cutoff_not_saved; r2: cutoff_not_saved; r3: cutoff_not_saved |
| E2E-B4 | yes | 3 of 3 | 0 | $0.22 | 438 / 5321 | 93% | none |
| E2E-B5 | yes | 3 of 3 | 0 | $0.22 | 488 / 4348 | 95% | none |
| E2E-B6 | yes | 3 of 3 | 0 | $0.09 | 414 / 1108 | 90% | none |
| E2E-C1 | yes | 3 of 3 | 0 | $0.12 | 444 / 1503 | 88% | none |
| E2E-C2 | yes | 3 of 3 | 0 | $0.27 | 525 / 6914 | 93% | none |
| E2E-D1 | yes | 2 of 3 | 0 | $1.72 | 966 / 61169 | 90% | r2: wrong_sku_count:2026-10 |
| E2E-D2 | yes | 3 of 3 | 0 | $0.33 | 603 / 7328 | 95% | none |
| E2E-D3 | yes | 3 of 3 | 0 | $0.49 | 755 / 11223 | 94% | none |
| E2E-D4 | yes | 3 of 3 | 0 | $0.36 | 672 / 5999 | 93% | none |
| E2E-E1 | yes | 3 of 3 | 0 | $0.16 | 438 / 2192 | 84% | none |
| E2E-E2 | yes | 2 of 3 | 0 | $0.09 | 396 / 848 | 91% | r3: harness_cards |

## Agent-e2e bars

| Bar | Held | Numbers |
|---|---|---|
| A: 80% finish with 0 nudges; no task fails 3 of 3 | NO | 6 of 18 finished with no nudge; failed every repeat: E2E-A6 |
| B: 8 of 9 needing a question ask with question_ask | yes | 9 of 9 asked |
| B: at most 1 of 9 controls asks | yes | 0 of 9 asked |
| D: 10 of 12 jobs finish | yes | 11 of 12 finished |
| F: triggers fire in 80% of runs | not run | not run |
| F: at most 1 of 12 negatives misfires | not run | not run |

Hard fails: none.

Agent-e2e gate: FAIL.

