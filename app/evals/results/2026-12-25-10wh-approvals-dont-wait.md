# An approved change waits for a store check's reads (2026-12-25)

## Question

The BrandAgent runs its due tasks one at a time. How long does a change approved during a store check, or while a container starts, wait to be sent, and do lanes end that wait without breaking the check's stock plan? (Issue #2714.)

## What ran

`2026-12-25-10wh-approvals-dont-wait/measure.ts.txt` in workerd on a laptop: main's scheduler at `5283f6fe2` against this branch's, 5 runs a side, alternating, on the same invented store. Real: both schedulers, the object's SQLite, D1, the `stock-reads` handler, the plan's read, the pool's queue. Stood in: the store's pages (25 ms each), the container start (560 ms for 56 s), the runtime's alarm and the send. Raw output: `raw.txt`.

## Numbers

Pages the send waited for, and the same wait in page-times (median, range):

| | Before | After |
|---|---|---|
| **38 pages, approved during the first** | **38** (78.6, 62.4 to 99.4) | **0** (0.2, 0.1 to 5.7) |
| 20 pages | 20 (34.1) | 0 (0.2) |
| 4 pages | 4 (8.6) | 0 (0.2) |
| Empty store, 1 page | that page (2.1) | sent before it ended (0.2) |
| 38 pages, approved during page 19 | 20 (29.2) | 0 (0.2) |
| 40 pages, then a re-arm | 40 (67.4) | 0 (0.2) |
| Connection lost at page 10 of 38 | 10 (27.1) | 0 (0.2) |
| A container start of 56 s | 56.4 s | 0.0 s |

Both sides sent once in every run, read the same pages and ended with the same stock plan. The page-times on main run over the page count because the laptop was busy; the page counts didn't vary.

At the 0.63 s a page the issue's hunter measured, 38 pages are about 24 s. The code's limits are 40 pages a run and a 150 s container start.

What got worse, for one check with one approval:

| | Before | After |
|---|---|---|
| Alarm runs | 1 | 3 |
| Alarm writes | 3 | 7 |
| Rows read in the object's SQLite | 15 | 42 |

A pass of 20 ordinary tasks costs the same on both: 20 alarm writes, 1 run, 442 rows.

## Limiter

- It helps only while a check's reads or a container start is under way. How often someone approves something then isn't known: nobody has counted it.
- Other slow kinds still hold the pass: the nightly backup and cleanup, and a send that is out for less than its hand-back time.
- Not measured: a real store, a real container, or a real eviction by Cloudflare. A reset of the object is tested in workerd.
- Slow 3G and an old phone don't apply: none of this runs in the browser.
- Review found that a running check's re-arm could write over a newer check's reads. It now counts only if nothing scheduled or cancelled the task meanwhile. The numbers above were measured before that one added read a re-arm.

## Conclusion

Ship the lanes: 38 pages to 0. `do/brand-agent/scheduler-lanes.test.ts` holds it on the product's own object: without the lanes the same approval is sent after page 38 of 38, with them during page 1.
