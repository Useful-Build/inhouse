# One connected tool used: ask its connection for that tool alone (2026-12-25)

## Question

To use one tool of a connected app, the hub asked the connection's object for its whole tool list and threw away all but one. A script's read asked for the whole write list too, and `code_run` asked every connection for its whole list even when Shopify was ready and nobody read the answer. What does asking for one tool save, and does anyone notice?

## Conclusion

- **The bytes between a connection's object and the gateway go away.** A 20-read script on a connection of 350 tools: 5,572 KB → 0.4 KB. One check: 500 KB → 0.2 KB.
- **Few record loads go away.** The same script loads the record 220 times instead of 232; one check 2 instead of 3. Those loads are now most of the hub's own time.
- **Time: small.** The script's hub work goes from 591 to 499 ms (1.2x), a check from 13 to 4 ms. A real Klaviyo call takes about 2.1 s (this round's audit), so the check's 9 ms is about 0.4% of one. A person won't notice a single call. The gain is less work on the connection's one thread and less data between regions.
- **A tool removed, hidden, re-levelled or paused is refused exactly as before:** 9,000 asks on 1,000 random records, 0 differences from main.

## What ran

Main `83c7f2171` against the branch, on Wasim's 16 GB Mac while other builders were busy, so counts come first and times are secondary.

| What | Script | Raw |
|---|---|---|
| workerd: real gateways, Durable Objects, RPC, SQLite KV and script isolates; 10 connections (350 tools and 891 KB the largest); 5 runs a side, alternating | `one-tool.workers.test.ts.txt`, run by `workers.sh` | `workers.jsonl` |
| Node: both versions in one process, alternating, 9 runs a side; 20, 90, 350 and 500 tools on 1 and 10 connections; differential first | `bench-one-tool.ts.txt`, with `base.sh` and `bench.config.mjs` | `node.jsonl` |
| The same under `taskpolicy -b` (efficiency cores, a proxy for a slow machine) | same | `node-efficiency-cores.jsonl` |

The scripts are stored as `.txt` so no normal test run, lint or typecheck picks them up. Both compare the two sides' answers and they matched in every case. The app server behind the connection answers at once, so these times are the hub's own work.

## Numbers

workerd, median of 5 runs (each run's own median of 9), range of the runs. "List answer" is what the object hands over for a check or a write lookup.

| Case (350 tools) | Record loads | List answer | Time |
|---|---|---|---|
| Check one tool | 3 → 2 | 500 KB → 0.2 KB | 13 [11-14] → 4 [4-7] ms |
| The read itself | 9 → 9 | none | 20 [19-29] → 22 [19-27] ms (same code path) |
| `code_run` check, 10 connections | 12 → 0 | 125 KB → 0 | 8 [7-16] → 0 ms |
| `code_run`, 20 reads | 232 → 220 | 5,572 KB → 0.4 KB | 591 [528-850] → 499 [458-751] ms |
| A turn's whole list, 10 connections | 30 → 20 | 1,297 KB, same | 41 [39-61] → 36 [29-92] ms |

(Main's 12 loads for `code_run` are what had run when it answered. Its unread lists go on after that: the Node run waits for them and counts 30 a check.)

Node, median of 9, one connection unless said. "Script" is `code_run`'s check and call with 20 reads.

| Size | Check: RPC | Check: ms | Script: loads | Script: RPC | Script: ms | Script: ms, efficiency cores |
|---|---|---|---|---|---|---|
| 20 tools, 49 KB | 27.5 → 0.1 KB | 0.7 → 0.3 | 226 → 220 | 398 → 1.7 KB | 89 → 76 | 137 → 106 |
| 90 tools, 225 KB | 135 → 0.1 KB | 4.2 → 1.7 | 226 → 220 | 1,735 → 1.7 KB | 412 → 335 | 396 → 286 |
| 350 tools, 880 KB | 530 → 0.1 KB | 18 → 5.5 | 226 → 220 | 6,773 → 1.7 KB | 1,625 → 1,482 | 1,532 → 1,366 |
| 500 tools, 1.7 MB | 1,031 → 0.1 KB | 74 → 13 | 226 → 220 | 12,956 → 1.7 KB | 3,201 → 2,374 | 2,713 → 2,137 |
| 350 tools, 10 connections | 530 → 0.1 KB | 14 → 4.1 | 280 → 220 | 16,315 → 1.7 KB | 3,445 → 1,675 | 2,531 → 1,423 |
| 500 tools, 10 connections | 1,031 → 0.1 KB | 59 → 20 | 280 → 220 | 31,511 → 1.7 KB | 1,767 → 925 | 4,579 → 2,168 |

- Check + read, 350 tools: 12 → 11 loads, 43 → 28 ms. Cold object: 15 → 14 loads, 43 → 30 ms.
- No connection at all: the check and the turn's list are unchanged; `code_run` makes 0 calls instead of 2.
- Changes between asks: the differential, and a committed property test (`hub/connections/one-tool.property.test.ts`) that changes the record between the list, the check and the call.
- Not measured: slow 3G and a dropped connection. None of these bytes reach a browser, and an object that fails is handled by the same code as before.

## What got worse

- **Shopify connected but paused:** `code_run` now learns that first and only then asks the connections. With 50 ms a hop, its check and call take 351 ms instead of 278. Shopify ready, or not set up at all, pays nothing.
- **`code_run`'s check no longer starts a refresh of stale tool lists.** Each turn's whole list still does, and a call on a stale list still refreshes it first, so a script late in a long turn can wait for one refresh it used to find under way.

## Limiter

Loading and decoding the record: 11 loads a scripted read, 844 KB each here. Nothing in this change touches those.

## Idea not done: keep the decoded record in the object's memory

The hunt's prototype did both and took the 20-read script from 540 to 70 ms with 0 loads (152 ms with the memory copy alone). It isn't built here because it can only live in `app/hub/signin/`, a trust boundary (Lane 4), and the record is what decides which tools and addresses are allowed, so an old copy is a security bug. Its writers today: `#putConnection` (`core-connections.ts`), the older record's `put` (`core-record.ts`), and the object move in `signin.ts`, which copies every key into the new object and deletes them from the old one, each inside a `transactionSync` and straight to storage. So a copy kept by the two `put`s alone would miss the move and its rollback. Product code never calls `deleteAll`; tests do, and write the key directly. With the hunt's frozen copy, 2 of 440 existing tests failed (both about a login server's pinned scopes); whether the copy or the hunt's own test config caused that wasn't settled.
