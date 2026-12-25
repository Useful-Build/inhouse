# The Library's list comes without its files' text (2026-12-25)

## Question

`GET /api/library` read every CSV, Markdown, JSON and text file from R2 and sent up to 16 KB of each, for cards mostly nobody scrolls to. How much sooner does the page show if each card near the view reads its own text, and what do those reads cost?

## What ran

`2026-12-25-10wh-library-cards/bench.ts.txt`: the real client over the real list and download handlers, on the test D1 and R2 (workerd on a laptop). Before is the same client without the new header, which is what an old tab sends. After sends `x-inhouse-library-text: none`. Five runs a side, alternating; counts were the same in all five, the two lists were the same but for the text, and each card's text was compared with the one the list used to send. Half the files are text of 6,000 bytes, one in 10 is deleted or pending, and all of it is invented. Raw lines: `results.jsonl` (`ms` is median, lowest, highest).

Slow 3G is **computed**, not timed: 400 ms for each request that waits for another, plus the bytes at 400 kbit/s. The list is weighed gzipped, a card's read as it is (a partial answer is assumed not compressed). It leaves out sign-in checks, headers and server time.

To run it again, from `app/`:

```
cp evals/results/2026-12-25-10wh-library-cards/bench.ts.txt server/zz-bench.test.ts
~/.agents/tools/light-lock.sh npx vitest run server/zz-bench.test.ts --silent=false
rm server/zz-bench.test.ts
```

## Numbers

The list, before → after:

| Files | R2 reads | JSON | Gzipped | Slow 3G | Local time |
|---|---|---|---|---|---|
| 0 | 0 → 0 | 30 B | 50 B | 0.4 → 0.4 s | 6 → 3 ms |
| 100 | 45 → 0 | 304 → 27 KB | 67 → 2 KB | 1.7 → 0.4 s | 37 → 6 ms |
| 400 | 180 → 0 | 1,217 → 110 KB | 270 → 8 KB | 7.0 → 1.8 s | 260 → 30 ms |
| **1,600** | **720 → 0** | **4,868 → 440 KB** | **1,080 → 31 KB** | **27.6 → 6.6 s** | 845 (660 to 1,147) → 97 (57 to 214) ms |

Requests (1, 1, 4, 15) and D1 rows for the list are unchanged.

What the cards then read, the same at 100, 400 and 1,600 files:

| Cards within a screen of the view | Requests and R2 reads | D1 rows | Bytes | Slow 3G |
|---|---|---|---|---|
| 18 (three to a row, estimated for a laptop) | 9 | 53 | 54 KB | 1.9 s, the first six texts in 1.1 s |
| 36 (estimated for a large screen) | 18 | 105 | 108 KB | 3.4 s |

So on slow 3G, until the names show and until 18 cards are drawn:

| Files | Before (both at once) | Names | Cards drawn |
|---|---|---|---|
| 100 | 1.7 s | 0.4 s | 2.3 s |
| 400 | 7.0 s | 1.8 s | 3.7 s |
| 1,600 | 27.6 s | 6.6 s | 8.5 s |

Every later read of the list (focus, a teammate's save with the page open) saves the same, and drawn cards aren't read again.

Bad conditions, each a committed test rather than a measurement:

- **A fast scroll:** a card that leaves before its text came gives its place up, so the cards on screen are next.
- **A read that fails or passes 30 s:** the type's icon, tried again the next time the card comes near. The tile's size never depends on the text.
- **A file deleted after the list was read:** the download answers 404, as for anyone, and the card shows its icon.
- **An old Worker or an old tab:** the old Worker ignores the header and sends the text, which the card draws with no read of its own. An old tab sends no header and gets the text.

## What got worse

- **At 100 files on slow 3G the last of 18 cards is drawn at 2.3 s, not 1.7 s**, though the names show 1.3 s sooner. The two cross somewhere between 100 and 400 files.
- Text cards are blank, then drawn. Before, they came drawn.
- If all 18 cards were text of 16 KB or more, they'd read 295 KB: about 7.1 s on slow 3G.
- Someone who scrolls past every card of 1,600 files pays 720 more requests, 4,208 more D1 rows and 4.3 MB uncompressed, where the list sent 1.1 MB.

## Limiter

Now the list's 15 pages, one after another: 6.0 of its 6.6 s.

## Conclusion

Worth shipping: the names of 1,600 files show 4 times sooner on slow 3G and opening the page reads 9 files from R2, not 720. Not measured: a real browser or network, an old device's CPU, how many files and text files our brands hold, and how many cards a real screen brings near.
