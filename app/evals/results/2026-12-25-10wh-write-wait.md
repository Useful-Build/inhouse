# The wait for a write's answer (2026-12-25)

## Question

A tool switched On is sent at once, but the waiting turn read the action's row once and then slept 2 s. So the agent learned the result at 2, 4 or 6 s, however fast the tool was. How much of that goes with a short, growing pause, and what do the extra reads cost?

## What ran

`2026-12-25-10wh-write-wait/run.sh`: main's `egress/actions.ts` at `5283f6fe2` against this branch's, on the real route, outbox, claim, dispatcher and local D1 (workerd on a laptop, other jobs running). BrandAgent's alarm is a 20 ms delay and the tool is a timer. Before, after and a control (main again) take turns, 5 runs each. Every answer was the same on all three. The counts run on a clock only the wait moves. Raw lines: `raw.jsonl`.

The change: while the row is on its way out, the next read comes after 100 ms, then after a fifth of the time so far, up to 2 s. While a person decides it stays 2 s.

## Time

Median ms (range). Idle is from the tool's result being stored to the agent being told.

| Tool takes | Idle, before | After | Control | Whole call, before | After | Control |
|---|---|---|---|---|---|---|
| 100 ms | 1,872 (1,843-1,879) | 77 (71-78) | 1,874 | 2,020 | 219 | 2,019 |
| **300 ms** | **1,673 (1,667-1,677)** | **82 (3-85)** | 1,672 | 2,020 | 420 | 2,015 |
| 800 ms | 1,175 (1,066-1,179) | 107 (38-193) | 1,168 | 2,046 | 975 | 2,029 |
| 2.1 s | 1,877 (1,311-1,885) | 238 (84-316) | 1,876 | 4,075 | 2,474 | 4,041 |
| 5 s | 983 (969-998) | 850 (146-882) | 983 | 6,082 | 5,928 | 6,085 |
| 300 ms, each D1 query 100 ms slower | 2,078 (2,072-2,093) | 180 (177-228) | 2,080 | 3,931 | 1,801 | 3,693 |

| 300 ms tool | Before | After |
|---|---|---|
| Ten writes in a row | 20,239 (20,192-20,480) | 4,297 (4,258-6,345) |
| Three writes at once | 2,047 (2,033-3,033) | 450 (432-492) |

So about 20x less idle time, 4 to 5x on a quick write's whole call (9x at 100 ms), and little on a tool of 5 s or more. It adds up in a job with many writes.

## Reads

D1 queries (rows read) for one wait, before and after:

| Tool takes | On, one action | Fix of 2 steps, OK at 10 s | Fix of 10 steps, OK at 10 s |
|---|---|---|---|
| 100 ms | 2 (4), 2 (4) | 9 (52), 9 (52) | 9 (188), 9 (188) |
| 1 s | 2 (4), 10 (20) | 9 (52), 17 (100) | 9 (188), 17 (364) |
| 5 s | 4 (8), 19 (38) | 11 (64), 26 (154) | 11 (232), 26 (562) |
| 30 s | 16 (32), 33 (66) | 23 (136), 40 (238) | 23 (496), 40 (870) |
| 90 s | 46 (92), 63 (126) | 53 (316), 70 (418) | 53 (1,156), 70 (1,530) |
| A card left waiting 2 minutes | 61 (122), 61 (122) | | 62 (1,364), 62 (1,364) |

A batch's card is one row and its items aren't read, so it costs what one action does (read from the code, not run).

The longest case run, an OK at 118 s and a tool that never answers, makes 92 queries, not 75. Workers Paid allows 10,000 subrequests and 10,000 D1 queries per invocation (Cloudflare's limits pages, read 2026-12-25).

## What got worse

- Up to 17 more queries a wait: 34 rows for one action, 374 for a fix of 10 steps. A card nobody answers costs nothing more.
- The reads fall at other moments, so a slow tool that used to finish right on a 2 s read can now be told later. On the made-up clock, 30 s and 90 s tools went from 0 to 1.1 s late. The gap is never over 2 s, as before.

## Not covered

- A person's OK on a card in the turn is still seen up to 2 s late. Fixing it by polling would cost steady reads while they think.
- Production's alarm delay and D1 latency weren't measured. No client code changes, so slow phones and dropped connections don't apply.

## Conclusion

Ship it. `egress/write-wait.test.ts` holds both sides: on main's code a quick On write is told 1,950 ms late against a limit of 100, and a flat 100 ms poll would fail the read count.
