# The Library is read when its page shows (2026-12-25)

## Question

Every open tab read the brand's whole Library at the start, on focus, on a reconnect and on each `library` notice, and every past month's spending at the start, though one page each shows them. What does a tab cost once each is read by its own page, and what does that page's visitor lose?

## What ran

The real `HttpAgent`, main's (`83c7f2171`) and this branch's, over the real route handlers, migrations, local D1 and local R2, with sign-in stubbed. Five visits a side at each size, alternating. A third of the files are text with a 6 KB body, and a brand of 0, 100, 400 and 1,600 files has 1, 3, 12 and 24 months of 960 turns. After each visit both clients held the same files and the same app data (asserted; left out: the past months, which now differ on purpose, and Activity).

The scripts and raw lines are in `2026-12-25-10wh-library-on-demand/`: `measure-requests.txt` and `requests.jsonl`, `measure-cpu.txt` and `cpu.jsonl`. Requests, bytes, rows and R2 reads were the same in all five runs, but for a few bytes of gzip.

Slow 3G seconds are **computed**, not timed: 400 ms for each request that waits for another, plus the gzipped bytes at 400 kbit/s. They leave out server time and headers.

## Numbers

One tab, 1,600 files and 24 months, before → after:

| What happens | Requests | JSON | D1 rows | R2 reads | Slow 3G |
|---|---|---|---|---|---|
| Open the app, or reload during a running answer | 56 → 17 | 3.44 MB → 15 KB | 251,661 → 7,823 | 534 → 0 | 19.2 → 0.9 s |
| Window focused, or reconnect | 30 → 14 | 3.40 MB → 14 KB | 74,232 → 7,816 | 534 → 0 | 15.4 → 0.5 s |
| A teammate saves a file | 17 → 1 | 3.38 MB → 30 B | 66,417 → 1 | 534 → 0 | 15.3 → 0.4 s |
| Open the Library, first or later visit | 16 → 16 | 3.38 MB | 66,416 | 534 | 15.3 s |
| A teammate saves a file, Library open | 17 → 17 | 3.38 MB | 66,417 | 534 | 15.3 s |

After a reload, the running answer is followed once the first reads are in, so that wait is the first row's. Of its 243,838 rows saved, 66,000 are the Library and the rest the 23 past months.

The same by size, requests and D1 rows:

| Files / months | Open the app | Window focused | A teammate saves |
|---|---|---|---|
| 0 / 1 | 18 → 17, 7,803 → 7,800 | 15 → 14, 7,796 → 7,793 | 2 → 1, 4 → 1 |
| 100 / 3 | 20 → 17, 23,589 → 7,802 | 15 → 14, 8,196 → 7,795 | 2 → 1, 402 → 1 |
| 400 / 12 | 32 → 17, 97,137 → 7,811 | 18 → 14, 12,408 → 7,804 | 5 → 1, 4,605 → 1 |
| 1,600 / 24 | 56 → 17, 251,661 → 7,823 | 30 → 14, 74,232 → 7,816 | 17 → 1, 66,417 → 1 |

Bad conditions:

- **Line dropped mid-read, Library open:** the held list stays and the reconnect reads it again. 34 requests on both sides at 1,600 files. With the page closed there's no read to cut.
- **A teammate saves during the read, Library open:** one more read follows, 34 requests on both sides.
- **Old laptop (efficiency cores, a proxy):** CPU to take in the first reads at 1,600 files, 29 ms (17 to 63) → 3 ms (2 to 4); on focus, 21 ms (16 to 27) → 4 ms (3 to 5). Seven runs, no React. It's small: the network and D1 are the cost, not parsing.

## What got worse

- **The first visit to the Library in a tab waits for the whole list**, behind its skeleton: 15.3 s on slow 3G at 1,600 files, 3.8 s at 400, 1.0 s at 100. Before, a tab open long enough had it in memory. Later visits show the held list at once.
- An earlier month on the Usage page takes one read the first time it's picked.
- A link to a file the held list lacks waits for the visit's read before it opens or says the file isn't available.

## Limiter

Opening the Library is untouched: a list read 100 files at a time, one page after another, with each text file's words read from R2. That's the server's list, another branch's work. What's left of a start is this month's spending: about 7,700 of its 7,823 rows, going by what each past month's read cost.

## Conclusion

A tab that isn't on the Library no longer pays for its size: a start costs 17 requests at any size, and a teammate's save costs each tab one small read. At 1,600 files a start reads 32 times fewer D1 rows. An empty brand saves one request and loses nothing.

These are local D1 and R2 on invented files. Not measured: a real browser, a real network, and how many files our brands hold.
