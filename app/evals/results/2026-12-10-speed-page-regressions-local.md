# Speed fleet page regressions, 2026-12-10: no code regression on the local test build; the sandbox gaps are placement and a rounding poll

Status: **done for the code question; the sandbox attribution waits on one bench run.** Free (local test build, no model).

## Question

The fleet's sandbox bench at `3c5a4cf8` showed two page scenarios slower than the baseline (`2026-12-10-speed-baseline-sandbox`):
S7 (a 500-message chat) `open_to_painted_ms` p50 130 to 485 ms and `load_earlier_ms` 2,369 to 8,531 ms for 9 earlier pages,
and S8 (first load, empty cache) `app_ready_ms` p50 1,031 to 1,371 ms with `app_shell_ms` split into about 300 and about
850 ms. Is that the fleet's code, the measurement, or where the deployment ran?

## What ran

- Who and when: Claude Opus 5.5 (implementation sub-agent), 2026-12-10, on the Mac through the heavy lock. The Mac was
  busy with other sessions (load average 10 to 14 on 10 cores), so the two sides were interleaved (baseline, fleet,
  baseline, fleet) and both saw the same noise.
- Code measured: the baseline's code `36a70fc4` (the sandbox baseline's commit) and the fleet head `3c5a4cf8`, each as its
  own `npm run build:product-test`, served by `e2e/support/test-build/serve.ts` (local `wrangler dev`, local D1, no
  containers).
- How: [measure.ts](2026-12-10-speed-page-regressions-local/measure.ts), its header has the command. It writes a 500-message
  chat (25 turns of a question and 19 text blocks, as the bench's `speed-long-answer` stores them) into the local D1, then
  per run: a new browser context loads `#/today` (S8), opens the chat from the sidebar (S7's open) and clicks "Show earlier
  messages" until it is gone, timing each page in the page (click to rows painted). 8 runs a round, 2 rounds a side.
- Raw results: `base-1.json`, `base-2.json`, `fleet-1.json`, `fleet-2.json` in the folder beside this file.
- Cost: $0.

## Numbers (ms, median [range], 16 runs a side)

| | Baseline `36a70fc4` | Fleet `3c5a4cf8` |
|---|---|---|
| S8 `app_shell` | 177 [140-227] | 168 [129-258] |
| S8 `app_ready` | 378 [285-491] | 306 [204-777] |
| S7 open to painted | 72 [61-113] | 74 [56-302] |
| S7 the open's read (request to last byte) | 28 [9-73] | 50 [12-278] |
| S7 one earlier page, click to painted | 51 [28-86] | 49 [29-95] |
| S7 all 9 earlier pages | 454 [382-524] | 442 [364-660] |
| Main thread on the first load (task time) | 159 [153-222] | 144 [130-217] |
| Main thread on the open | 84 [75-99] | 96 [81-143] |
| Main thread on the 9 pages | 642 [622-662] | 637 [603-673] |

An earlier pass the same day, with the page timing taken after a timer instead of a message (the only change to the
script), gave the same picture with less noise: open 64 against 66 ms, a page 42 against 42, `app_ready` 286 against 242.
The open's read is slower on the fleet here only because the local Worker is one process: on the fleet the read leaves at
the press (the read ahead), while the page's other reads of the moment are also out, and they queue behind each other in
it; on a deployment each request has its own. The open itself, which waits on that read, doesn't move.

Requests are the same on both: one route 24 read per earlier page (plus the trace reads of that page's answers, which
nothing waits for), the same set on the open, and 19 to 23 `/api` requests on the first load depending on what Today asks
when. The fleet's first reads all leave at once (one round trip instead of three), which is the `app_ready` gain.

## What explains the sandbox gaps

1. **The S7 earlier-page number was rounded up by its poll.** The spec clicked, then waited with `expect.poll`, whose checks
   come at 0, 100, 350 and 850 ms. A page that lands at 120 ms reads as about 260 with Playwright's own round trips, and one
   at 400 ms as about 950: the fleet's 948 ms a page and the baseline's 263 are each the next check after the rows arrived,
   so the real per-page change is somewhere between about 250 and 750 ms, not 690. Locally, timed in the page, a page is
   about 50 ms on both. The spec now times each page in the page (`earlier_pages_ms`) and the old name is gone, so the two never
   get compared.
2. **Placement.** The baseline's run had object-to-database reads of 8 ms; the fleet's had 39 ms, and its browser moved from
   one data centre to another during the run (`colo` EWR then DFW), with `/api/me` (two database reads in a row) going from
   50 to 150 ms between the start and the end, about 50 ms more per read. Route 24 makes 4 database reads in a row on the
   fleet (the sign-in's, then the chat beside the runs, the page, the files beside the cards), one fewer than the baseline's
   5 plus a BrandAgent call, so at that distance an open or a page costs about 200 ms more than at the start of the same run.
   S5 (the same route, a 20-message chat, run before S7) didn't move (167 to 169 ms), which fits the move having happened
   between S5 and S7, but the run didn't say where each scenario ran, so this is consistent, not proven: about 200 of S7's
   355 ms on the open is accounted for, the rest isn't.
3. **S8's two modes are before any read.** `app_shell` is the first screen painted from the JavaScript alone (no read
   gates it), and the fleet's bundle has the same chunks as the baseline's (12 KB more in all). A 550 ms step there is the
   assets' delivery on that connection; each S8 run opens a new context and a new connection, which can reach either data
   centre. Locally the fleet's first load is faster. S9 (same connection, warm cache) got faster on the sandbox, 702 to
   476 ms.

The vetting questions: the limiter on the sandbox is the read path's round trips times the distance (locally, the page's
own drawing, about 35 ms after a 15 ms read); both sides ran the same production test build; no run failed or errored; each
side ran 16 times interleaved; the work happened (each page's read is in the browser's resource timing and its rows were
counted on screen).

## What changed because of it

- The bench (`app/e2e/real/speed-bench.spec.ts`): S7 times each earlier page in the page and prints the page reads' own times
  (`open_read_ms`, `earlier_reads_ms`); S5 to S10 print the data centre each run reached (`colos`), and S8 and S9 a line per
  data centre when their runs reached more than one, plus the `/api` requests started before `app-ready`.
- Count guards: route 24 for each earlier page of a 500-message chat (4 database reads, 3 in a row, one BrandAgent call),
  one request per earlier page in the browser, and the app state adding no request before the first reads answer.
- Next: one bench run of the fixed spec on the fleet head, and one on the baseline's code with the fixed spec, back to back,
  so their `CAL` and `colos` say whether the two are comparable.
