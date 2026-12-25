# The routines list: two indexes, and what else they touch (2026-12-25)

## Question

`GET /api/routines` read every row of `tool_calls`, and of `outbox_actions`, once for each routine that has run. Every app load, focus catch-up and routine end in every open tab asks for it, and D1 runs one query at a time. Which indexes stop that, at what cost, and does any other query get slower?

## What ran

`2026-12-25-10wh-routines-list/run.sh`, in two parts: the real store code on a seeded local D1 (workerd). Before is the same database with migration 0949's indexes dropped; after is 0949's own statements. ABAB, 5 runs a side, answers compared as text. Raw lines: `part-1.jsonl`, `part-2.jsonl`.

A year is 640,000 tool calls and 16,000 actions from chats (50 people), plus one run a day for each routine. The size is an assumption, not a measured brand. Rows read is D1's own count. The times are a laptop's, with other jobs running.

## The list

| Account | Rows read, before | After | Median ms, before (range) | After (range) |
|---|---|---|---|---|
| Empty | 9 | 9 | 0 (0-1) | 1 (0-1) |
| 1 month, 12 routines | 522,194 | 862 | 41 (32-45) | 1 (0-3) |
| 1 year, 12 routines that never ran | 105 | 105 | 1 | 1 |
| 1 year, 1 routine | 675,392 | 407 | 66 (59-87) | 1 (1-2) |
| **1 year, 12 routines** | **9,172,383** | **7,702** | 662 (622-744) | 2 (2-2) |
| 1 year, 50 routines | 55,162,626 | 31,945 | 3,084 (3,027-4,208) | 5 (5-7) |
| 1 year, 12 routines and 50 deleted ones | 45,215,990 | 11,876 | 3,360 (2,973-3,454) | 4 (3-5) |
| 1 year, 12 routines at 6 runs a day | 41,170,388 | 44,200 | 1,709 (1,650-3,787) | 6 (5-23) |

- **Several tabs:** a one-row read behind five tabs' lists waited 3,441 ms (2,860-4,199), and now 6 ms (5-28).
- **Change during the read:** 20 lists, each beside a write. Every one was the state before or after its write, the same on both sides.
- **Slow network:** the answer is the same 13.6 KB. By arithmetic on slow 3G (400 ms, 400 kbit/s) it takes about 0.7 s to arrive, so the list goes from about 1.3 s to 0.7 s.
- **Not run:** an old device (no client code changes) and a dropped connection (one read, nothing kept).

## Which indexes

12 routines, one year. "Export" is the tool calls of a person who made a twentieth of them. "Waiting" is one task's 2 waiting actions among 202.

| Shape | List | Export | Waiting | 10 store fixes | Written per allowed / denied call | Added |
|---|---|---|---|---|---|---|
| None | 9,174,605 | 773,473 | 2 | 196,500 | 2 / 2 | |
| **`tool_calls(chat_id)` where allowed, `outbox_actions(chat_id, state)`** | 7,702 | 773,475 | 3 | 120 | 3 / 2 | 10.0 MB |
| `tool_calls` index only | 1,074,221 | 773,477 | 2 | 196,500 | 3 / 2 | 9.7 MB |
| `tool_calls(chat_id)`, not partial | 7,714 | **6,198,405** | 3 | 120 | 3 / 3 | 10.1 MB |
| `tool_calls(chat_id, tool, n)` where allowed | 7,618 | 773,481 | 3 | 120 | 3 / 2 | 28.8 MB |
| `outbox_actions(chat_id)` | 7,702 | 773,483 | **204** | 120 | 3 / 2 | 9.9 MB |
| `outbox_actions(chat_id)` where routine | 7,702 | 773,485 | 2 | 196,500 | 3 / 2 | 9.7 MB |

The plain index first proposed makes an export worse: SQLite uses it to find the person's calls, then reads and sorts all of them again for every page of 500. It grows with the square of what they own. No existing outbox index can serve: each one on `chat_id` is partial, on a condition the list doesn't have.

## Every other query

The server tests' own statements on the two tables were captured as they ran (530 distinct ones, and the export's later page), and `EXPLAIN QUERY PLAN` compared: 66 changed (`plans-changed.txt`). All now search by chat, where they scanned, searched by state, or used the partial index on a chat's waiting actions. The export's plans didn't change. Rows read:

| Query | Before | After |
|---|---|---|
| 10 open store fixes | 194,480 | 120 |
| A run's cards | 16,293 | 3 |
| A run's facts | 16,292 | 2 |
| Counting one chat to delete | 675,053 | 675,053 |

## What got worse

- **An allowed tool call writes 3 rows, not 2;** a denied one still 2. An action writes 6, not 5, and each change of its state 3, not 2. At a year's 640,000 calls that is about $0.64 at D1's list price.
- **The look before a routine's write:** 32,851 rows, not 30,711, for a routine with 2,190 runs and 50 cards waiting. Both take 3 ms.
- **The database grows** by 10 MB on 200 MB.

## The migration

D1 answers nothing else while it runs. A read sent right behind it waited 246 ms at a year's size, and 1,079 ms at five times that (3.2 million calls). D1 stops a query at 30 s. It writes one row per indexed row: about 656,000 for the year, or $0.66 once. Production hardware wasn't measured.

## What limits it now

`routine_slots`. The list still reads each routine's whole run history, twice, for "ever drafted" and "newest run that never finished": nearly all of the 7,702 rows left, and of the 44,200 at 6 runs a day. At 6 ms it isn't worth a change yet.

Deleting a chat still scans `tool_calls`. A full `chat_id` index would cut that from 675,053 rows to 55, but the export must first be kept off it.

## Conclusion

Ship both. The list reads 1,191 times fewer rows for a year-old brand with 12 routines. A person sees routines about 0.7 s sooner by this laptop's times, and nobody else's read waits behind them.
