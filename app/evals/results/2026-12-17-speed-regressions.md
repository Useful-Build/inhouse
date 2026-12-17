# The house speed regressions after Speed 3: cause, fix and guard (2026-12-17)

## Question

After the Speed 3 release (main `7d9d9e8`, on house since 2026-12-16 23:56 UTC), most sends got faster, but two got much slower (#2138): a new chat's first message went from 2.84 s to 15.9-16.9 s, and the second message in that chat from about 3 s to 5.5-6.8 s. Why, what fixes it, and what stops it coming back unseen?

## Verdict

- **Cause found and fixed.** The hub read a long event-stream answer in time that grew with its length times its piece count. Klaviyo's tool list is one 5.7 MB event, so each background refresh of it held Klaviyo's connection object for 15 to 22 s of CPU. Every list that asked Klaviyo meanwhile hit the hub's 3 s deadline. Both regressions follow from that (below).
- **On house, in the logs: fixed.** Klaviyo's refresh now costs 0.7 s of CPU at most (was 20.7 s), no list has been skipped for time since the release (24 were in the 2 h 44 min before it), and the slowest tool list a turn waited on took 164 ms (was 3,042 ms). The second release of the night (with #2144) reads the same: 0 skipped, 184 ms at worst.
- **On house, in the browser: fixed.** The house timing bench ran on 2026-12-17 at 07:05 and 07:30 UTC (house on main `3ecf3e2`, Sonnet), after Wasim's sign-in to house in Aside. A new chat's first message: medians 2,250 ms and 1,943 ms (worst 2,998 ms), against 15.9-16.9 s before the fix and the 2.84 s best of 12-12. Every new chat took its session started ahead, with 0 reconnects. Section 7 has the numbers and the one budget the runs missed.
- **One extra gain, measured on the sandbox bench (one run a side).** A new chat that takes the session started ahead of it no longer reads its tool lists a second time: 365-565 ms became 1-5 ms.
- **One claim of #2144 did not hold on house.** It raised the size up to which the Worker keeps a connect's tool list for the turn's next lists, from 512 KiB to 2 MiB, to fit house's list. After the release house's lists are still read from the hub each time (0 of 4 served from the kept read). The likeliest cause is the list's weight: over 2 MiB by the Worker's measure, which no log records (the reasoning is in section 5). Each missed list is one more hub read, 95 to 184 ms in the smoke turns after the second release (184, 126, 100 and 95), two a start for a start that takes no session started ahead. Filed as #2151, with the log field that will size it.

## What ran

| What | Where | When (UTC) | Build |
|---|---|---|---|
| Workers Logs, hub and product Worker | house | 2026-12-16 23:56 to 2026-12-17 02:50, and 04:42 to 04:48 (the kept-read count reaches back 6 hours before the fix) | `7d9d9e8` before, `5d108be` after #2143 (released 02:40, ops run 49958809669), `3ecf3e2` after #2144 (released 04:42, ops run 49975493248) |
| `house-model-smoke` (one Sonnet question in a new chat, no session started ahead) | house | 01:51 (before), 02:44 and 02:46 (after #2143), 04:45 and 04:46 (after #2144) | same |
| Reader timing, old against new | laptop, isolated loop and through `sdkListTools` on the `KLAVIYO_LIKE` catalog | 2026-12-17 | #2143 |
| Sandbox speed bench (`real/speed-bench.spec.ts`, scripted model, 14 house-shaped connections) | PR sandbox | 01:59 to 02:25, and 04:55 to 05:20 | #2143's head (run 49955354574), #2144's head (run 49955350773), and the guard's head on `main` with both (run 49979369458) |

Raw files: `2026-12-17-speed-regressions/sandbox-bench-pr2143.jsonl`, `sandbox-bench-pr2144.jsonl` and `sandbox-bench-pr2150.jsonl` (the bench's own lines). The house logs hold account ids and stay in Workers Logs; the numbers below are read from them.

## Cost

Five model smokes: four at $0.077 and one at $0.156 (the first after two hours, so its prompt was written to the cache again instead of read from it): $0.46. Everything else ran on the scripted model or in logs. With the $3 the Speed 3 evals spent, about $3.50 of Wasim's $15 cap.

## Numbers

### 1. The cause: the hub's event-stream reader

One 5.7 MB event, read in pieces, old reader against new (laptop, median of repeated runs):

| Piece size | Old | New |
|---|---|---|
| 4 KiB | 259 ms | 2 ms |
| 1 KiB | 1,031 ms | 2 ms |
| 1 KiB, one character past U+00FF | 2,163 ms | 3 ms |
| 256 B | 4,097 ms | 2 ms |
| 256 B, one character past U+00FF | 8,045 ms | 2 ms |

The old time doubles when the piece size halves; the new one is flat. The old reader appended each piece to one string and searched it, and the engine copies an appended string before a search can read it, so each piece paid for the whole event so far.

On house before the fix: 7 refreshes of Klaviyo's list between 00:03 and 00:56 UTC took 14.6 to 21.8 s of CPU each on its connection object, and one more at 01:53 took 20.7 s.

### 2. How that made a new chat take 16 s

From the timing records of the slow turns (#2138's comments) and the logs:

1. A connection object runs one thing at a time. While Klaviyo's refresh held it, every list that included Klaviyo waited, and the hub cut each at its 3 s deadline and left Klaviyo out.
2. A new chat's first turn asks the hub for lists 3 to 4 times (the session started ahead, the runner's second read, the connect). Each paid up to 3 s: `spawn` 3,567-4,498 ms against 653 ms on a healthy night.
3. The lists now differed between reads (Klaviyo in one, out of the next), so the runner connected two tool servers again, one after another, before the message went in.
4. On the second message the lists differed again (`tools_removed: tool_removed`), so the session was ended and started fresh: 5.5-6.8 s instead of about 3 s.

### 3. House, before and after the fix (logs)

| | Before (`7d9d9e8`) | After #2143 (`5d108be`) | After #2144 (`3ecf3e2`) |
|---|---|---|---|
| Most CPU one call to a connection object took | 14.6 to 21.8 s (Klaviyo's list refresh, 8 seen) | 708 ms (the one refresh since) | 193 ms (the first 5 minutes, 500 calls) |
| Lists skipped at the 3 s deadline (`connection_read_skipped_timeout`) | 24 in 2 h 44 min | 0 | 0 |
| Slowest `tools/list` a turn's runner waited on, smoke turn | 3,042 ms | 164 ms | 184 ms |
| The hub's list fan-out, same turns | 3,000 ms (Klaviyo cut) | 46 to 307 ms | 47 to 329 ms |
| `tools/list` served from the connect's kept read | 0 of 62 (the 6 hours before the fix; this build was live for the last 2 h 44 min of them) | 0 of 4 | 0 of 4 |
| `house-model-smoke`, whole answer | 13.9 s (one run) | 18.6 s (first turn after the release), 12.4 s | 12.0 s (first turn after the release), 7.2 s |

The smoke's own time is a weak measure: its person gets no session started ahead, and most of its time is the container's start and the model (three older runs on earlier builds, 2026-11-21 and 2026-12-12, took 13.1, 13.6 and 17.3 s). Its use here is that it makes a real turn whose lists show in the logs. The 7.2 s run is the fastest smoke on record, but nothing in #2144 touches the smoke's path (its Worker start steps took 386 ms, the same as after #2143), so read it as a good run, not as a gain.

### 4. The extra gain: a session started ahead takes its start-up's lists (sandbox bench)

New chat, short answer, the 6 of 8 runs in each bench that took the session started ahead:

| | #2143's head | #2144's head |
|---|---|---|
| Tool re-check before the message goes in (`spawn`) | 365 to 565 ms, median 410 | 1 to 5 ms, median 1.5 |
| First request to the model (`first_request`) | 455 to 645 ms | 79 to 124 ms |
| First words on the page | 1,324 to 1,525 ms | 650 to 704 ms |

The two runs landed in different data centres (edge reads 210 ms against 66 ms), so the first-words row mixes the change with the network. The first two rows are timed inside the container and don't. A fresh start's `spawn` was the same in both runs (295 and 307 ms median), which says the two runs' containers were alike.

On house a healthy session started ahead spent 653 ms in that re-check (#2138's 2.45 s record), so the same change should take about 0.6 s off a new chat's first answer there. That is a forecast until the house bench runs.

### 5. Found beside it

- **The sandbox bench's cold-start case is over budget on `main`.** S1 (first send after the containers stopped): worst run 8.9 s and 7.9 s against a 6.65 s budget, on the first start after a deploy, with about 6 s the record doesn't name, and 9.0 s on the third run. Not this change's path. Filed as #2148; the budget was not raised.
- **The connect read cache never fit house's list, and still doesn't.** 0 of 62 `tools/list` calls in 6 hours were served from it (cap 512 KiB). #2144 raised the cap to 2 MiB without the list's real weight in hand, and that wasn't enough: after its release, 0 of 4. The same isolate did serve the turn's other cached read (the acting member: no `member_ms` on either list of the 04:47 turn), which rules out a second isolate. The connect and its lists also share one key (one line computes it from the turn's grant and the acting member, both the same on all three requests). What is left in the code is the weight check (a read over the cap is not kept), so the weight is the likeliest cause, not a measured one: it is not logged. #2152 adds it to the connect's log line; #2151 then sizes the cap.
- **The first tool list after a release waits on a 1.3 s write.** The Worker records where each listed tool's text came from before it answers the list, and remembers that for later lists. The first list after the 04:42 release spent 1,341 ms in that write (`egress.capture`, `d1_ms`); every later one took 0 ms. Once per release, on one turn. Noted on #2146.

### 6. The tightened sandbox budgets, on `main` with both fixes

Run 49979369458 (12 of 13 tests passed; S1 is section 5's cold start):

| Case | Metric | Run (median / worst) | Budget (median / worst) |
|---|---|---|---|
| S2-spare | `spare_recheck_ms` | 4 / 11 | 50 / 100 |
| S2-spare | `start_ms` | 180 / 284 | 250 / 350 |
| S2-fresh | `start_ms` | 243 / 306 | 400 / 500 |
| S3 | `kept_recheck_ms` | 4 / 6 | 50 / 100 |
| S3 | `ready_after_restore_ms` | 3 / 4 | 50 / 100 |
| S3 | `start_ms` | 145 / 169 | 250 / 400 |
| S4 | `start_ms` | 254 / 322 | 400 / 550 |
| all four | `prompt_ms` | 51 to 68 / 75 to 77 | 150 / 300 |
| S1 | `start_ms` | 2,812 / 9,040 | 5,800 / 6,650 (over: #2148) |

One run. The budgets were set from the two earlier runs, and this one sits inside them (its `start_ms` medians are 28 to 42% under budget). A run on another night is what will show whether they can come down further.

## Vetting

1. **Limiter.** Before: CPU on one connection object (a single thread), named from the logs' CPU time, not wall time, and reproduced in an isolated loop. After: the refresh is bound by the vendor's answer arriving (wall 1.6 s, CPU 0.7 s).
2. **Tuned.** Both sides ran as production runs them: house's own deploys, the same connections, the same build pipeline.
3. **Limits.** I don't know the piece size a Worker hands out. At 256 bytes, 5.7 MB is about 22,000 pieces, and copying a string that grows to 5.7 MB that many times is tens of GB of memory traffic, which fits 15 to 22 s on one core. The fix can't save more than the refresh cost, and it doesn't claim to.
4. **Errors.** Before, the errors were the finding: 24 skipped lists. After: 0 skipped, all four smokes answered "ready", both releases' deploy and warm steps passed. Each release's smoke step failed on one health signal (`routines`, "1 failed 2+ times in 24h"), which is #2135's failed store checks of 2026-12-16, not this build.
5. **Reproduces.** The cause: 8 slow refreshes seen before, the laptop loop repeats. The after side is two releases, each with two smokes and about 10 and 6 minutes of logs, and both read the same: still thin. The sandbox comparison is one run a side.
6. **Matters.** The refresh is nothing a person waits on directly. What they wait on is the new chat's first words, and that end-to-end number on house is the part not yet measured.
7. **Happened.** After the release the logs show Klaviyo's list read and stored (its object's wall time 1.6 s, lists answering with Klaviyo in), not skipped.

## What changed because of it

- #2143: the hub reads an event stream in linear time. Test: a count of the text searched and the joins made for one long event in 4,000 pieces (fails on the old reader with 512 million characters searched for a 256,000 character event).
- #2144: a session started ahead takes the tool lists read at its start-up when the Worker's tool stamp hasn't changed, and the connect read cache keeps a list up to 2 MiB (not enough for house, above). Tests: each server is listed once from the session's start-up to the end of its first turn; a 1.5 MiB list is read from the hub once for a connect and its two lists.
- The speed guard: `qa/run.mjs speed` on house after every house release, judged by `qa/speed-check.mjs` against `qa/speed-budgets.json` (median and worst run per case, and the path each send took: a fast number on the wrong path fails too). The sandbox bench's budgets were tightened to what these two runs showed and now hold the session-started-ahead re-check at 50 ms. A third run, on the guard's own head, held every one of them (section 6).
- Not built: #2145 (a list the hub shortened for time should say so), #2146 (six smaller speed leads), #2148 (the cold start above), #2151 (the connect read cache on house).

## 7. House timing bench (measured)

Three runs on house, 2026-12-17, main `3ecf3e2` (Worker `e9e7600e`), model Sonnet, after 15 quiet minutes. Files: `house-bench-0705.json`, `house-bench-0730.json`, `house-bench-0729-idle.json` (the judge's own `speed.json`, one per run) and `house-bench-all-three.json` (the three judged together, which the proposal below comes from).

| Case | Before the fix (house, 00:16-00:46 UTC) | 07:05 run, median (worst) | 07:30 run, median (worst) | Budget, median (worst) |
|---|---|---|---|---|
| New chat, first words | 15,897 and 16,884 ms (session started ahead) | 2,250 (2,998) | 1,943 (2,171) | 2,850 (4,000) |
| Follow-up, first words | median 1,461 ms | 2,121 (2,304) | 1,868 (2,707) | **1,850** (3,200) |
| Follow-up, to the model | n/a | 281 (326) | 271 (332) | 450 (900) |
| Tool read as a follow-up | 4,173 ms | 4,040 (4,570) | 3,742 (4,333) | 5,200 (7,400) |
| Tool read in a new chat | median 5,553 ms | 2,788 (2,823) | 5,143 (5,494) | 6,400 (8,500) |
| Hub tool call | median 459 ms | 480 (540) | 475 (488) | 600 (1,300) |
| After 15+ min idle (session started ahead) | 2,450 ms | 2,730 (07:29 run) | n/a | 3,100 (3,700) |

Every send took the path its case is about: a new chat's session started ahead was used, with 0 reconnects, and its tools were ready within 33 ms in 12 of 13 starts (one took 956 ms). A follow-up's tools were ready in 10-17 ms.

**The one miss: follow-up first words, both runs** (2,121 and 1,868 ms against 1,850). The part that is ours, the message reaching the server to the model's first request, held well inside its own budget: 271-281 ms median against 450. The rest is the model's time to its first words, which varies from send to send: 1.0-2.4 s across these 17 follow-ups. So the bench reads FAIL on a number the code doesn't set. The judge proposes, from these three runs, 2,450 ms (median) and 4,100 ms (worst) for follow-up first words, with the part that is ours tightened to 350 and 500 ms. Wasim OK'd that change on 2026-12-17, and `qa/speed-budgets.json` now holds it for the follow-up case: first words 2,450 and 4,100 ms, the part that is ours 350 and 500 ms. Judged against these, all three runs pass.

The tool read in a new chat went from 2,788 to 5,143 ms between the two runs with the same path and the same part that is ours (371 and 387 ms): that is the model's own work around the tool call.
