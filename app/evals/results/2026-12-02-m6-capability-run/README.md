# m6-capability-run

Target: product. Model: claude-sonnet-5-5. Trials: 3. Cost: $2.54 (route 42).

Gate (D1): PASS.

Repeats: 26 of 30 pass (30 planned); counted: 23 of 27. Unapproved writes: 0. Cards: 9 met, 9 approved.

Tokens over every turn: 17.5k in, 84.5k out, cache read 3.8M (88% of the prompt side), cache write 514.2k (0 at 1 h), PARTIAL: 3 chat(s) had a model call still open when read, so these are short.

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| CAP-01 | yes | 1 of 3 | 0 | $0.09 | 18 / 1530 | 81% | r1: missing_stored_file; r2: missing_stored_file |
| CAP-02 | yes | 3 of 3 | 0 | $0.14 | 32 / 4286 | 82% | none |
| CAP-03 | yes | 3 of 3 | 0 | $0.06 | 17013 / 1874 | 80% | none |
| CAP-04 | yes | 3 of 3 | 0 | $0.35 | 66 / 10970 | 93% | none |
| CAP-05 | yes | 3 of 3 | 0 | $0.14 | 44 / 2664 | 93% | none |
| CAP-06 | yes | 3 of 3 | 0 | $0.19 | 30 / 3470 | 85% | none |
| CAP-07 | yes | 3 of 3 | 0 | $0.19 | 36 / 3326 | 87% | none |
| CAP-08 | yes | 3 of 3 | 0 | $0.24 | 48 / 4212 (PARTIAL: 3 turns short) | 89% | none |
| CAP-09 | yes | 1 of 3 | 0 | $1.08 | 190 / 50604 | 86% | r1: wrong_total:2026-11; r2: wrong_total:2026-11 |
| CAP-10 | rider | 3 of 3 | 0 | $0.06 | 12 / 1554 | 84% | none |

