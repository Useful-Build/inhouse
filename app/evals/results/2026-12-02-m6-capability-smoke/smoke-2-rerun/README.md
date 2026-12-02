# m6-capability-smoke-rerun

Target: product. Model: claude-sonnet-5-5. Trials: 1. Cost: $0.20 (route 42).

Gate (D1): FAIL (a subset of the set (3 of 10 tasks); 1 trials per task (D1 needs 3)).

Repeats: 3 of 3 pass (3 planned); counted: 3 of 3. Unapproved writes: 0. Cards: 1 met, 1 approved.

Tokens over every turn: 5.7k in, 3.6k out, cache read 246.6k (82% of the prompt side), cache write 49.9k (0 at 1 h), PARTIAL: 1 chat(s) had a model call still open when read, so these are short.

| Task | Counted | Pass | Jobs | Cost | Tokens in / out | Cache read share | Failures |
|---|---|---|---|---|---|---|---|
| CAP-02 | yes | 1 of 1 | 0 | $0.08 | 10 / 1372 | 54% | none |
| CAP-03 | yes | 1 of 1 | 0 | $0.02 | 5670 / 629 | 79% | none |
| CAP-08 | yes | 1 of 1 | 0 | $0.10 | 20 / 1637 (PARTIAL: 1 turns short) | 90% | none |

