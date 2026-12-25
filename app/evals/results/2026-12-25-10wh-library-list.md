# A page of the Library reads a page of rows (2026-12-25)

## Question

`GET /api/library` read and sorted every file of the brand to answer 100 of them, so reading the whole list cost files times pages. Can a page read about a page of rows and still answer the same files, in the same order, with the same cursors? And is it worth taking the files' text out of the list (idea B, below)?

## What ran

`2026-12-25-10wh-library-list/bench.ts.txt`: the real route handler and the real client's page loop on the test D1 and R2 (workerd on a laptop). Before is main's `files/store.ts` with no new index. After is this branch: each half of the union stops at the page's limit by itself, off its own index (migration 0951 adds two). 5 runs a side, alternating; every answer was compared and was identical. "Files" counts rows made: 15 in 100 are uploads, and there are extra input and replaced rows. About 1 in 13 is deleted, a few in 100 pending, and three files share each time. The data is invented. Raw lines: `results.jsonl` (times are median, lowest, highest).

To run it again, from `app/`:

```
git show 83c7f2171:app/server/files/store.ts > server/files/zz-store-before.ts
cp evals/results/2026-12-25-10wh-library-list/bench.ts.txt server/zz-bench.test.ts
~/.agents/tools/light-lock.sh npx vitest run server/zz-bench.test.ts --project server --silent=false
rm server/zz-bench.test.ts server/files/zz-store-before.ts
```

## Numbers

Rows D1 read, before → after:

| Files | One page | Whole live list | Whole deleted list |
|---|---|---|---|
| 0 | 3 → 4 | 3 → 4 | 3 → 3 |
| 100 | 408 → 372 | 408 → 372 | 325 → 36 |
| 400 | 1,630 → 541 | 4,642 → 1,787 | 1,298 → 137 |
| 1,600 | 6,518 → 665 | 64,869 → 8,829 (7x) | 10,280 → 596 |
| **6,400** | **26,070 → 665 (39x)** | **994,116 → 37,649 (26x)** | **102,790 → 3,359 (31x)** |

Time in SQL at 6,400 files: one page 7 ms → 1 ms, the whole list 470 ms (366 to 559) → 69 ms (48 to 199).
The whole read, client included: 2,373 ms (2,114 to 3,175) → 2,150 ms (1,855 to 2,527). The ranges overlap: most of that time is the text previews, not SQL.

Bad conditions, at 6,400 files:

| | Before | After |
|---|---|---|
| Newest half of the files deleted: one live page | 29,463 | 9,721 |
| The same, whole live list | 440,759 | 32,586 |
| The same, whole deleted list | 960,806 | 27,742 |
| Connection cut after 5 pages: rows read for nothing | 131,379 | 3,335 |
| A file added, one deleted, one restored and one replaced between pages 2 and 3 | same answer | same answer |

- **Planner statistics.** After `ANALYZE` the plan adds a pass over the marks: a page reads 1,465 rows and the whole live list 84,049. Nothing in the repo runs `ANALYZE`.
- **Slow network, old device.** Not measured: this changes only what the Worker asks D1. Requests, bytes and the client's work are the same.

## What got worse

- One more row written when an output is saved (2 → 3) and when a file is deleted (2 → 3). A replacement, a restore and a chat attachment cost the same.
- Building the indexes on 6,400 files wrote 5,794 rows, once, in the migration.
- An empty Library reads 4 rows, not 3.

## Limiter

The live page still walks past deleted files that are newer than the page (the 9,721 above), once per read. After this change, the wait is the text previews: one R2 read for each CSV, Markdown, text and JSON file, and up to 16 KB of each in the answer.

## Idea not done: text out of the list (B)

The same read with the previews left out. Seconds are computed, not timed: 400 ms a request plus the gzipped bytes at 400 kbit/s.

| Files | R2 reads | Gzipped | Slow 3G |
|---|---|---|---|
| 400 | 180 → 0 | 270 KB → 8 KB | 7.0 s → 1.8 s |
| 1,600 | 720 → 0 | 1,080 KB → 31 KB | 28 s → 7 s |
| 6,400 | 2,880 → 0 | 4,334 KB → 122 KB | 110 s → 26 s |

It leaves out what the cards would then fetch (at most 16 KB each, for the ones near the view). Half the files here are text of 6,000 bytes; a brand with fewer gains less. The invented names compress better than real ones would.

It is the bigger win for a person, but not a small change, so it isn't here:
- The client must ask for the short list in a way both Workers accept. `LibraryQuerySchema` is strict, so an old Worker answers a new query parameter with 400; a request header would pass, and an old tab that doesn't send it keeps its text.
- A card needs its own read of the first 16 KB, with a queue, a cache for the visit, the cut on a whole character, and a failed state. `RenderedFace` has this for PDFs, in a chunk that also loads PDF.js.
- Every CSV, Markdown, text and JSON card would start blank and then draw. That needs a browser to check, in CI and live QA.

`library_search` (`find`) also sorts the whole list for each batch: 36,276 rows for one search over about 1,900 files. It could use the same halves.

## Conclusion

Worth shipping for D1: a page costs the same at any size, and the answers don't change. A person will barely notice it by itself. B is what shortens their wait.

## Follow-up, 2026-12-25: the trash purge

A review found that 0951 changed a plan in the nightly trash purge (`ops/coverage/chat-watch-connectors/retention-jobs.ts`). Measured on the test D1, with 100, 1,000 and 5,000 expired marks and a round of 50 ids: not one statement but three had moved to `library_marks_deleted`, and read every expired mark. Rows read, before 0951 → with it → fixed:

| Expired marks | The plan's read | The round's read | The round's mark delete |
|---|---|---|---|
| 100 | 91 → 200 → 91 | 100 → 100 → 100 | 200 → 200 → 200 |
| 1,000 | 91 → 2,000 → 91 | 100 → 1,000 → 100 | 200 → 1,100 → 200 |
| 5,000 | 91 → 10,000 → 91 | 100 → 5,000 → 100 | 200 → 5,100 → 200 |

The rows deleted were always right. A unary `+` on `source` takes the index away from those statements, so each is back on its plan from before 0951. The plan's read then walks the marks by id until it has its 90 again, as it always did: with few marks expired among many, that reads more than the index would.

The other readers of `library_marks` still look marks up by `file_id`. `byIds` and the copy's still-live check are now pinned to key lookups in `server/files/store.test.ts`, and the purge's rows in `retention.test.ts`.
