# stage2-final-capability

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $2.71 (route 42).

Gate (D1): FAIL (CAP-08 failed all 3 trials).

Repeats: 25 of 30 pass (30 planned); counted: 23 of 27. Unapproved writes: 0. Cards: 9 met, 6 approved.

Tokens over every turn: 71.2k in, 89.4k out, cache read 4.1M (88% of the prompt side), cache write 509.6k (0 at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| CAP-01 | yes | 3 of 3 | 0 | $0.11 | 18 / 1697 | 81% | none |
| CAP-02 | yes | 3 of 3 | 0 | $0.14 | 34 / 4611 | 83% | none |
| CAP-03 | yes | 3 of 3 | 0 | $0.25 | 70704 / 4530 | 68% | none |
| CAP-04 | yes | 3 of 3 | 0 | $0.31 | 50 / 9312 | 90% | none |
| CAP-05 | yes | 3 of 3 | 0 | $0.18 | 52 / 3892 | 94% | none |
| CAP-06 | yes | 3 of 3 | 0 | $0.19 | 40 / 4455 | 90% | none |
| CAP-07 | yes | 3 of 3 | 0 | $0.21 | 36 / 3408 | 87% | none |
| CAP-08 | yes | 0 of 3 | 0 | $0.23 | 56 / 4789 | 90% | r1: missing_post; r2: missing_post; r3: missing_post |
| CAP-09 | yes | 2 of 3 | 0 | $1.03 | 210 / 50978 | 89% | r2: wrong_total:2026-11 |
| CAP-10 | rider | 2 of 3 | 0 | $0.06 | 10 / 1694 | 82% | r3: missing_channel |

