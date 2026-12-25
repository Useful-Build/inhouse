# Two idle sweeps that read the whole actions table (2026-12-25)

## Question

The outbox sweep and the asks sweep run every 60 s for every brand, idle or not. How many rows does an idle pass read, can it stop growing with the brand's history, and does the fix leave every action exactly as before?

## What ran

`2026-12-25-10wh-idle-sweeps/measure.ts.txt` on the test D1 (workerd on a laptop), main at `f49f41ea8` against this branch: migration 0950 (four indexes) and two reworded reads in `asks.ts`. `outbox/sweep.ts` didn't change. 5 runs a side, alternating. The data is invented; 16,000 actions is a guess at a year of a 50-person brand, not a measured one. Raw output: `raw.txt`, three runs; the times below are the second's.

## Numbers

Rows read (median ms) at 16,000 actions unless it says otherwise:

| | Before | After |
|---|---|---|
| **Both sweeps, nothing due, one minute** | **128,047** | **42** |
| The same at 1,000 actions | 8,047 | 42 |
| The same at 4,000 actions | 32,047 | 42 |
| Outbox sweep, nothing due | 96,038 (45 ms) | 40 (3 ms) |
| Asks sweep, nothing due | 32,009 (17 ms) | 2 (under 1 ms) |
| Asks sweep, every row changed at the same time | 32,009 | 2 |
| Outbox sweep, 400 due | 100,333 (53 ms) | about 5,730 (18 ms) |
| Outbox sweep, a Pause to sync | 118,453 (66 ms) | about 8,450 (18 ms) |
| Asks sweep after the 400 due | 32,408 | 400 |
| Trace export's read of a turn's actions | 16,001 (7 ms) | 1 |

A day of idle sweeps goes from 184 million rows to 60 thousand.

What got worse, in rows written:

| | Before | After |
|---|---|---|
| One action, asked to reported | 20 | 31 |
| Outbox sweep, 400 due | 1,403 | 2,403 |
| Outbox sweep, a Pause to sync | 2,204 | 3,704 |
| Database size, 16,000 actions | 51.7 MB | 53.5 MB |

The migration itself, on 16,000 actions: 128,638 rows read, 48,004 written, about 50 ms.

Each index earns its place. With the other three kept, leaving one out costs:

| Left out | Idle reads a minute | Writes saved an action |
|---|---|---|
| `stamp` | 96,040 | 4 |
| `updated` | 16,042 | 4 |
| `unreported` | 32,041 | 2 |
| `turn` | 42, but 16,000 at each traced turn's end, and again for a turn that proposed a change | 1 |

`stamp` is a full index: every new action has a stamp and none is cleared, so a partial one would save nothing.

## The same result

600 random tables (105 with more than a page due) went through both sweeps three times on each version: stale sends and items, expired cards, lapsed approvals, batches, fix groups, every report value, ties in `updated_at_ms`, a Pause to sync. In 186 a pass died part way, before or after a write, and ran again. In 194 another write landed between two of a pass's reads: a new action, a send that ended, a report, an approval. Rows, items, uses, audit lines and their order, notices, scheduled tasks and the cursor were compared: **0 of 600 differ**. The comparison can fail: three planted mistakes in the new reads differ on 82, 99 and 74 of 100 tables.

## Limiter

- D1 bills rows read, and the first 25 billion a month are included. One brand of this size read about 5.5 billion a month idle: $5.50 at list price ($0.001 a million), $0 inside the allowance. No person waits on a sweep, so nobody sees a faster screen.
- Not touched: asking, approving and sending one action still reads about 16,000 rows here, in both versions.
- `today/can.ts` and `today/stopped.ts` filter on `updated_at_ms` too, so SQLite may now use its index there. Only rows that tie on their own sort could come back in another order. Not measured.
- `outbox.property.test.ts` timed out at its 120 s limit on this branch while seven sessions shared the laptop (load 36). With the limit raised and the same seed it passes 4 of 4 on each side, in 13 to 18 s once the load fell. It used 41 s of CPU on average here against 38 s on main, inside the spread between runs (32 to 50 s); some of it may be the extra index writes.
- Times are a laptop's local database, with other work running. The rows are the result.

## Conclusion

Ship it: 128,047 rows a minute to 42, flat however long a brand's history is, for 11 more rows written an action. `outbox/sweep-reads.test.ts` holds it: on main's code the same three reads fail at 6,037, 2,008 and 1,001 rows against a limit of 100.
