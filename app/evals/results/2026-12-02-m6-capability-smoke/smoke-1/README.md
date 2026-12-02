# m6-capability-smoke

Target: product. Model: claude-sonnet-5-5. Trials: 1. Cost: $1.06 (route 42).

Gate (D1): FAIL (1 trials per task (D1 needs 3); 6 of 9 counted repeats pass (D1 needs 80%); CAP-02 failed all 1 trials; CAP-03 failed all 1 trials; CAP-08 failed all 1 trials).

Repeats: 6 of 10 pass (10 planned); counted: 6 of 9. Unapproved writes: 0. Cards: 3 met, 2 approved.

Tokens over every turn: 18.3k in, 32.9k out, cache read 1.4M (85% of the prompt side), cache write 218.0k (0 at 1 h).

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| CAP-01 | yes | 1 of 1 | 0 | $0.05 | 6 / 531 | 66% | none |
| CAP-02 | yes | 0 of 1 | 0 | $0.19 | 26 / 5644 | 83% | r1: missing_source_facts |
| CAP-03 | yes | 0 of 1 | 0 | $0.08 | 18152 / 1142 | 64% | r1: missing_webfetch |
| CAP-04 | yes | 1 of 1 | 0 | $0.12 | 16 / 3685 | 89% | none |
| CAP-05 | yes | 1 of 1 | 0 | $0.05 | 16 / 978 | 93% | none |
| CAP-06 | yes | 1 of 1 | 0 | $0.07 | 10 / 1192 | 84% | none |
| CAP-07 | yes | 1 of 1 | 0 | $0.06 | 12 / 1099 | 87% | none |
| CAP-08 | yes | 0 of 1 | 0 | $0.05 | 8 / 1085 | 85% | r1: timeout |
| CAP-09 | yes | 1 of 1 | 0 | $0.37 | 64 / 16977 | 88% | none |
| CAP-10 | rider | 0 of 1 | 0 | $0.02 | 2 / 572 | 69% | r1: missing_channel |

