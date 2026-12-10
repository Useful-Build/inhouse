# Speed baseline on the sandbox, 2026-12-10: first words in 2.4 s and the whole short answer in 4.5 s at p50, with a model that answers at once

Status: **done. Free (the scripted model calls no real model).** This is the browser half of the Speed baseline (package
P1 of the [Speed plan](../../../docs/history/2026-12-10-speed/plan.md)). The server half from house traces is
[2026-12-10-speed-baseline-house-traces.md](2026-12-10-speed-baseline-house-traces.md).

Measured with the spec at `7dc1cb6318c483dbbbf155fedda1365003323079`; the numbers and lines here are as that run printed
them. The spec's notes changed afterwards (for the streaming words and the real status line): `badge_live_ms` is now
the status line's real first state, and scenarios that send no turn no longer carry the "no timing record" note.

## Question

Before any speed package lands: how long does each thing a person does in Inhouse take, from the click, and where does a
turn's time go? Measured on the code with only the timing record and the browser marks added.

## What ran

- Who and when: Claude Opus 5.5 (implementation sub-agent), sandbox run
  [48477820687](https://github.com/Useful-Build/inhouse/actions/runs/48477820687), 2026-12-10 (specs 05:24 to 05:46 UTC).
- Code measured: `36a70fc465f3d3cf081c2d5412f0fca8bdb5a413` (`fleet/speed` before any speed package: the timing record
  and the browser marks only), plus spec-side fixes on PR #1346 at `7dc1cb6318c483dbbbf155fedda1365003323079`. No
  product code changed. The fixes:
  - the page picks the composer's Fast model (Sonnet 5.5) before each send: the composer defaults to Opus, and the
    scripted model answers only Sonnet, so every page send was a miss that ended `failed` `sdk_error`;
  - S4 connects Slack and Shopify first (as `e2e/ship/connectors.spec.ts` does): on a fresh deployment the tool calls
    were refused and the scripted model's next turn missed;
  - S7's 500-message chat is 25 turns of a new scripted scenario (`speed-long-answer`: one answer in 19 text blocks,
    20 stored messages a turn), not 250 one-line turns (see the caveats);
  - API turns (the warm-up and the fixture chats) are held to `done` on the chat socket, and a failure prints the
    outcome, reason, notice codes and timing numbers.
- How: `gh workflow run sandbox-test-deploy -R Useful-Build/inhouse --ref main -f pr=1346 -f sha=7dc1cb6318c483dbbbf155fedda1365003323079 -f full=true -f only="real/speed-bench.spec.ts"`.
  A fresh per-PR deployment (test build, scripted model, fake Slack, recorded Shopify), the runners warmed by the
  workflow, then `app/e2e/real/speed-bench.spec.ts` alone: Chromium at 1440x900 on a GitHub-hosted runner, one worker,
  nothing else against the deployment. 20 runs a scenario, 5 for S1.
- Raw results: the ten JSON lines the run printed, every run's value included, are in
  [2026-12-10-speed-baseline-sandbox.jsonl](2026-12-10-speed-baseline-sandbox.jsonl).
- Cost: $0 in model spend. Five dispatches in all: two narrowed debug runs, one lost to the deploy's "Worker does not
  exist [code: 10007]" hiccup, one lost to a Cloudflare 500 page on the warm-up's first drain read, then this one.

## Headline numbers (ms, p50 / p95)

| Scenario | First words | Last word | Send ack | First frame | Turn (record) |
|---|---|---|---|---|---|
| S1 first send after the containers stopped (n=5) | 4,914 / 12,616 | 7,100 / 15,133 | 215 / 267 | 222 / 280 | 6,825 / 14,890 |
| S2 warm send, new chat | 2,385 / 2,455 | 4,536 / 4,857 | 201 / 222 | 212 / 236 | 4,326 / 4,634 |
| S3 follow-up in the same chat | 3,128 / 3,226 | 5,535 / 5,871 | 108 / 122 | 92 / 125 | 5,446 / 5,775 |
| S4 three connected reads and a file | 5,431 / 5,568 | 9,098 / 9,640 | 192 / 209 | 203 / 220 | 8,898 / 9,439 |

| Scenario | Numbers (p50 / p95) |
|---|---|
| S5 open a 20-message chat | painted 167 / 173; longest task 65 / 69 |
| S6 switch back to a seen chat | painted 44 / 51; no long task |
| S7 open a 500-message chat, load every earlier page | painted 130 / 145; 9 earlier pages in 2,369 / 2,437; longest task 63 / 68 |
| S8 first load, empty cache | shell 291 / 423; ready 1,031 / 1,527 |
| S9 repeat load, warm cache | shell 236 / 243; ready 702 / 938 |
| S10 chat to Routines to Settings and back | Routines 18 / 21; Settings 318 / 324; back to the chat 20 / 27 |

Added later the same day: S7's earlier-page number was Playwright's wall clock around each click with an `expect.poll` in
between, whose checks at 0, 100, 350 and 850 ms round each page up to its next check, so 2,369 ms is not 9 pages of 263 ms.
The bench now times each page in the page (`earlier_pages_ms`); see
[2026-12-10-speed-page-regressions-local.md](2026-12-10-speed-page-regressions-local.md).

Where a warm short turn's time goes (S2, the record's container marks at p50, ms after the runner took the run): the
session process is spawned at about 0.3 s, the SDK is ready at 1.4 s, the model request goes at 1.5 s, first text
comes at 1.8 s, the result at 2.8 s and the save ends at 4.1 s. The start chain before that is 0.29 s, and only
0.05 s is unaccounted. The model itself answers in about 0.35 s (`sdk.ttft_ms`), so nearly all of it is ours.

## How to compare

Wall-clock numbers from two runs are compared only when both runs' `do_d1_ms` and `edge_ms` (the p50 of all 20 reads) are
each within the larger of 5 ms or 25% of each other. Both come from the bench's `CAL` line: `do_d1_ms` is the p50 of
`record.start.facts_ms` over S2 (one object-to-database read), `edge_ms` the p50 of 10 reads of `/api/me` from the page,
taken before S1 and again after S10. Each dispatch makes a new database near the deploy runner and new Durable Objects near
the test runner, so two deployments of the same code can sit on different coasts: one read of `start.facts_ms` went
from 8 ms to 108 ms with unchanged code. When either gap is wider, the write-up says "not comparable" and compares counts
and container marks only. This baseline was measured before the `CAL` line existed; its `record.start.facts_ms` p50 was
8 ms (S2), and it has no `edge_ms` or `colo`.

## Vetting (the seven questions)

1. **The limiter.** For a warm turn, the session's own start (spawn to SDK ready, about 1.1 s) and the end (result
   to save, about 1.3 s) are the largest parts; the start chain and the model are small. For S1, placing a container
   (`start.place_ms` 1.9 s p50) and, in one run, about 6.9 s that no step accounts for (`unaccounted_ms` p95).
2. **Tuned?** The test build as deployed, on a fresh per-PR deployment: not house's size, data or traffic.
3. **Limits.** Every first-words number is above its own model time to first token plus the session start, as it must be.
4. **Errors.** All 10 scenarios passed: every turn ended `done` (the bench fails otherwise) and every page set its marks.
5. **Repeatable?** One run of 20 (5 for S1). S2 to S4 are tight (p95 within 10% of p50). S1's five runs spread
   from 4.7 to 12.6 s first words (the 12.6 s run is the one with 6.9 s unaccounted), so its p95 is one run.
6. **Does it matter?** These are the moments a person waits on, from their click. But the model here answers at once.
7. **Did it happen?** Each send's turn ended `done` and its last word was on screen; each open painted the chat's
   rows; S7 stored at least 500 messages and loaded 9 earlier pages in every run.

## Caveats

- **The scripted model answers at once** (about 0.35 s to first token and a few tokens of output), so every number is
  Inhouse's own overhead plus a near-zero model. A real model adds its own time to first token (about 1.1 s p50 on
  Sonnet 5.5 at house) and its writing time.
- **S1 stops the containers** and polls until none runs, in place of waiting 10 idle minutes, so the next send meets
  the same missing container. Five runs only.
- **`badge_live_ms` is not a real state yet**: the status line shows fixed "Thinking" words until the real status
  line ships.
- **S4's tools are fakes** (the fake Slack and the recorded Shopify): `record.container.tools.<n>.ms` is our path to
  the hub and back, not a real store's latency.
- **S7's chat is 25 questions each answered in 19 text blocks** (500 stored messages), not 250 one-line pairs. A
  250-turn chat can't be built on this code within a run: each turn loads and saves the whole stored session one part
  at a time, so by turn 65 of a one-line chat the SDK start and the save took about 15 s each, and near turn 70 a turn
  ended `sdk_error` without any model call (run 48468129376; its cause wasn't confirmed, as the runner's logs aren't
  in the run). The rows' mix differs from a long back-and-forth (mostly answer rows).
- **S10 enters Settings by its address**, not through the account menu.
- **Desktop only**, Chromium on a hosted runner, one network location.
- **S10's Settings step has two modes**: about 50 to 80 ms in 9 runs and about 320 ms in 11, so its p50 (318 ms) is
  the slower mode's. Not explained yet.
- **S5 to S10's lines carry the note "the turn.finished event carried no timing record in this build"**: the bench adds
  it to any scenario without `record.*` numbers, and these send no turn. The S1 to S4 lines carry the record.

## What can't be measured yet

- Real first-words time with a real model (this bench uses the scripted model).
- A real cold start after 10 idle minutes (S1 forces it).
- The status line's real live state.
- A long chat built from many turns (see S7), and how a turn's time grows with the chat's length.
- Phone layouts.

## Conclusion

- On this code a warm short answer shows its first words 2.4 s after the click and ends 4.5 s after it, with a model
  that takes about 0.35 s. Most of the rest is the session's start and end in the container.
- A follow-up in the same chat is slower than a new chat (3.1 s vs 2.4 s first words): its SDK start loads the
  stored session first (`sdk_init` 2.3 s vs 1.4 s).
- The page side is fast: send acknowledged in about 0.1 to 0.2 s, chats paint in under 0.2 s, and a warm reload is
  ready in 0.7 s.

## What changed because of it

- It is the baseline every Speed package is compared against, on the same bench and the same sandbox.
- A finding for the plan: a chat's turns slow down as its stored session grows (S7's caveat), so session load and save
  cost belong in the kept-session work.

## Full tables (ms unless named otherwise; every metric the lines carry)

### S1: first send after the containers stopped, short answer

5 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `send_ack_ms` | 5 | 214.8 | 267.3 | 267.3 |
| `first_frame_ms` | 5 | 222.2 | 279.6 | 279.6 |
| `badge_live_ms` | 5 | 34.6 | 48.1 | 48.1 |
| `first_words_ms` | 5 | 4913.9 | 12615.5 | 12615.5 |
| `last_word_ms` | 5 | 7100.2 | 15132.6 | 15132.6 |
| `record.turn_ms` | 5 | 6825 | 14890 | 14890 |
| `record.start_ms` | 5 | 2070 | 9151 | 9151 |
| `record.unaccounted_ms` | 5 | 34 | 6880 | 6880 |
| `record.start.facts_ms` | 5 | 8 | 11 | 11 |
| `record.start.mint_ms` | 5 | 0 | 0 | 0 |
| `record.start.model_check_ms` | 5 | 17 | 18 | 18 |
| `record.start.place_ms` | 5 | 1927 | 2455 | 2455 |
| `record.start.prompt_ms` | 5 | 57 | 265 | 265 |
| `record.start.reserve_ms` | 5 | 46 | 54 | 54 |
| `record.start.skills_ms` | 5 | 14 | 15 | 15 |
| `record.container.marks.user` | 5 | 101 | 112 | 112 |
| `record.container.marks.skills_write` | 5 | 103 | 115 | 115 |
| `record.container.marks.spawn` | 5 | 335 | 399 | 399 |
| `record.container.marks.restore` | 5 | 470 | 751 | 751 |
| `record.container.marks.sdk_init` | 5 | 2389 | 2789 | 2789 |
| `record.container.marks.mcp_ready` | 5 | 2391 | 2790 | 2790 |
| `record.container.marks.first_request` | 5 | 2465 | 2850 | 2850 |
| `record.container.marks.first_delta` | 5 | 2736 | 3166 | 3166 |
| `record.container.marks.first_text` | 5 | 2738 | 3168 | 3168 |
| `record.container.marks.result` | 5 | 3709 | 4154 | 4154 |
| `record.container.marks.end` | 5 | 4899 | 5818 | 5818 |
| `record.container.marks.save` | 5 | 4899 | 5818 | 5818 |
| `record.container.sdk.duration_api_ms` | 5 | 312 | 335 | 335 |
| `record.container.sdk.time_to_request_ms` | 5 | 63 | 78 | 78 |
| `record.container.sdk.ttft_ms` | 5 | 360 | 390 | 390 |
| `record.model_calls.0.admit_ms` | 5 | 60 | 70 | 70 |
| `record.model_calls.0.asked_max_tokens` | 5 | 256 | 256 | 256 |
| `record.model_calls.0.confirm_ms` | 5 | 40 | 50 | 50 |
| `record.model_calls.0.count_ms` | 5 | 0 | 0 | 0 |
| `record.model_calls.0.room_ms` | 5 | 0 | 0 | 0 |
| `record.model_calls.0.settings_ms` | 5 | 34 | 36 | 36 |
| `record.model_calls.0.token_ms` | 5 | 33 | 38 | 38 |
| `record.model_calls.1.admit_ms` | 5 | 122 | 124 | 124 |
| `record.model_calls.1.asked_max_tokens` | 5 | 128000 | 128000 | 128000 |
| `record.model_calls.1.confirm_ms` | 5 | 35 | 39 | 39 |
| `record.model_calls.1.count_ms` | 5 | 0 | 0 | 0 |
| `record.model_calls.1.room_ms` | 5 | 29 | 31 | 31 |
| `record.model_calls.1.settings_ms` | 5 | 35 | 50 | 50 |
| `record.model_calls.1.token_ms` | 5 | 57 | 65 | 65 |

Notes the line carries:

- badge_live_ms is the status line showing its fixed "Thinking" words until the real status line ships, not a real state
- the containers were stopped and polled until none ran, in place of waiting 10 idle minutes

### S2: warm send in a new chat, short answer

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `send_ack_ms` | 20 | 201.4 | 222.2 | 257.9 |
| `first_frame_ms` | 20 | 211.9 | 235.9 | 268.3 |
| `badge_live_ms` | 20 | 37.7 | 43.7 | 45.7 |
| `first_words_ms` | 20 | 2385.4 | 2454.7 | 2461.2 |
| `last_word_ms` | 20 | 4535.8 | 4857.4 | 7696.9 |
| `record.turn_ms` | 20 | 4326 | 4634 | 7496 |
| `record.start_ms` | 20 | 286 | 303 | 312 |
| `record.unaccounted_ms` | 20 | 48 | 55 | 67 |
| `record.start.facts_ms` | 20 | 8 | 15 | 16 |
| `record.start.mint_ms` | 20 | 0 | 0 | 0 |
| `record.start.model_check_ms` | 20 | 15 | 18 | 18 |
| `record.start.place_ms` | 20 | 144 | 149 | 150 |
| `record.start.prompt_ms` | 20 | 58 | 68 | 69 |
| `record.start.reserve_ms` | 20 | 46 | 52 | 52 |
| `record.start.skills_ms` | 20 | 15 | 18 | 21 |
| `record.container.marks.user` | 20 | 84 | 89 | 89 |
| `record.container.marks.skills_write` | 20 | 86 | 90 | 90 |
| `record.container.marks.spawn` | 20 | 265 | 274 | 278 |
| `record.container.marks.restore` | 20 | 378 | 393 | 394 |
| `record.container.marks.sdk_init` | 20 | 1407 | 1441 | 1441 |
| `record.container.marks.mcp_ready` | 20 | 1408 | 1443 | 1443 |
| `record.container.marks.first_request` | 20 | 1473 | 1503 | 1505 |
| `record.container.marks.first_delta` | 20 | 1763 | 1811 | 1844 |
| `record.container.marks.first_text` | 20 | 1765 | 1813 | 1845 |
| `record.container.marks.result` | 20 | 2765 | 3082 | 3174 |
| `record.container.marks.end` | 20 | 4091 | 4371 | 7236 |
| `record.container.marks.save` | 20 | 4091 | 4371 | 7235 |
| `record.container.sdk.duration_api_ms` | 20 | 294 | 315 | 374 |
| `record.container.sdk.time_to_request_ms` | 20 | 60 | 73 | 73 |
| `record.container.sdk.ttft_ms` | 20 | 346 | 358 | 425 |
| `record.model_calls.0.admit_ms` | 20 | 59 | 66 | 77 |
| `record.model_calls.0.asked_max_tokens` | 20 | 256 | 256 | 256 |
| `record.model_calls.0.confirm_ms` | 20 | 37 | 39 | 40 |
| `record.model_calls.0.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.0.room_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.0.settings_ms` | 20 | 32 | 37 | 37 |
| `record.model_calls.0.token_ms` | 20 | 32 | 34 | 34 |
| `record.model_calls.1.admit_ms` | 20 | 113 | 122 | 196 |
| `record.model_calls.1.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.1.confirm_ms` | 20 | 36 | 39 | 40 |
| `record.model_calls.1.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.1.room_ms` | 20 | 30 | 38 | 38 |
| `record.model_calls.1.settings_ms` | 20 | 32 | 37 | 39 |
| `record.model_calls.1.token_ms` | 20 | 50 | 63 | 63 |

Notes the line carries:

- badge_live_ms is the status line showing its fixed "Thinking" words until the real status line ships, not a real state

### S3: follow-up in the same chat, right after an answer (inside a minute)

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `send_ack_ms` | 20 | 107.9 | 121.8 | 129.3 |
| `first_frame_ms` | 20 | 91.6 | 124.6 | 125.3 |
| `badge_live_ms` | 20 | 17 | 24.5 | 29 |
| `first_words_ms` | 20 | 3128.1 | 3225.9 | 3289.1 |
| `last_word_ms` | 20 | 5534.8 | 5870.8 | 6128.1 |
| `record.turn_ms` | 20 | 5446 | 5775 | 6022 |
| `record.start_ms` | 20 | 285 | 307 | 314 |
| `record.unaccounted_ms` | 20 | 54 | 60 | 61 |
| `record.start.facts_ms` | 20 | 8 | 21 | 26 |
| `record.start.mint_ms` | 20 | 0 | 0 | 0 |
| `record.start.model_check_ms` | 20 | 15 | 18 | 20 |
| `record.start.place_ms` | 20 | 147 | 155 | 157 |
| `record.start.prompt_ms` | 20 | 54 | 67 | 68 |
| `record.start.reserve_ms` | 20 | 46 | 50 | 52 |
| `record.start.skills_ms` | 20 | 15 | 20 | 22 |
| `record.container.marks.user` | 20 | 85 | 91 | 93 |
| `record.container.marks.skills_write` | 20 | 86 | 93 | 94 |
| `record.container.marks.spawn` | 20 | 264 | 282 | 284 |
| `record.container.marks.restore` | 20 | 374 | 399 | 399 |
| `record.container.marks.sdk_init` | 20 | 2281 | 2353 | 2422 |
| `record.container.marks.mcp_ready` | 20 | 2283 | 2355 | 2424 |
| `record.container.marks.first_request` | 20 | 2345 | 2415 | 2487 |
| `record.container.marks.first_delta` | 20 | 2615 | 2680 | 2760 |
| `record.container.marks.first_text` | 20 | 2617 | 2682 | 2762 |
| `record.container.marks.result` | 20 | 3257 | 3594 | 3614 |
| `record.container.marks.save` | 20 | 5188 | 5516 | 5758 |
| `record.container.marks.end` | 20 | 5189 | 5516 | 5758 |
| `record.container.sdk.duration_api_ms` | 20 | 546 | 589 | 601 |
| `record.container.sdk.time_to_request_ms` | 20 | 60 | 69 | 71 |
| `record.container.sdk.ttft_ms` | 20 | 314 | 336 | 338 |
| `record.model_calls.0.admit_ms` | 20 | 100 | 113 | 116 |
| `record.model_calls.0.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.0.confirm_ms` | 20 | 38 | 40 | 41 |
| `record.model_calls.0.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.0.room_ms` | 20 | 39 | 42 | 42 |
| `record.model_calls.0.settings_ms` | 20 | 31 | 36 | 55 |
| `record.model_calls.0.token_ms` | 20 | 32 | 33 | 33 |

Notes the line carries:

- badge_live_ms is the status line showing its fixed "Thinking" words until the real status line ships, not a real state

### S4: tool-heavy turn: three connected reads and one file made

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `send_ack_ms` | 20 | 191.7 | 209.2 | 209.9 |
| `first_frame_ms` | 20 | 203.2 | 220.1 | 223.3 |
| `badge_live_ms` | 20 | 36.5 | 41.8 | 42 |
| `first_words_ms` | 20 | 5430.8 | 5567.8 | 5575.7 |
| `last_word_ms` | 20 | 9097.6 | 9639.5 | 9641.9 |
| `record.turn_ms` | 20 | 8898 | 9439 | 9453 |
| `record.start_ms` | 20 | 326 | 345 | 347 |
| `record.unaccounted_ms` | 20 | 55 | 63 | 68 |
| `record.start.facts_ms` | 20 | 8 | 10 | 10 |
| `record.start.mint_ms` | 20 | 0 | 0 | 0 |
| `record.start.model_check_ms` | 20 | 15 | 18 | 21 |
| `record.start.place_ms` | 20 | 150 | 154 | 154 |
| `record.start.prompt_ms` | 20 | 89 | 106 | 110 |
| `record.start.reserve_ms` | 20 | 47 | 54 | 60 |
| `record.start.skills_ms` | 20 | 14 | 21 | 22 |
| `record.container.marks.user` | 20 | 87 | 91 | 92 |
| `record.container.marks.skills_write` | 20 | 88 | 93 | 93 |
| `record.container.marks.spawn` | 20 | 269 | 283 | 284 |
| `record.container.marks.restore` | 20 | 386 | 397 | 399 |
| `record.container.marks.sdk_init` | 20 | 1512 | 1566 | 1589 |
| `record.container.marks.mcp_ready` | 20 | 1513 | 1569 | 1591 |
| `record.container.marks.first_request` | 20 | 1568 | 1631 | 1651 |
| `record.container.marks.first_delta` | 20 | 4625 | 4762 | 4775 |
| `record.container.marks.first_text` | 20 | 4626 | 4763 | 4776 |
| `record.container.marks.result` | 20 | 5184 | 5625 | 5818 |
| `record.container.marks.end` | 20 | 8614 | 9126 | 9169 |
| `record.container.marks.save` | 20 | 8614 | 9126 | 9169 |
| `record.container.sdk.duration_api_ms` | 20 | 1359 | 1395 | 1475 |
| `record.container.sdk.time_to_request_ms` | 20 | 59 | 66 | 68 |
| `record.container.sdk.ttft_ms` | 20 | 339 | 363 | 364 |
| `record.container.tools.0.at` | 20 | 1861 | 1930 | 1970 |
| `record.container.tools.0.audit_ms` | 20 | 99 | 103 | 104 |
| `record.container.tools.0.ms` | 20 | 575 | 599 | 677 |
| `record.container.tools.1.at` | 20 | 2707 | 2797 | 2806 |
| `record.container.tools.1.audit_ms` | 20 | 108 | 114 | 118 |
| `record.container.tools.1.ms` | 20 | 465 | 488 | 494 |
| `record.container.tools.2.at` | 20 | 3448 | 3541 | 3555 |
| `record.container.tools.2.audit_ms` | 20 | 103 | 114 | 115 |
| `record.container.tools.2.ms` | 20 | 455 | 481 | 492 |
| `record.container.tools.3.at` | 20 | 4163 | 4295 | 4319 |
| `record.container.tools.3.audit_ms` | 20 | 106 | 115 | 121 |
| `record.container.tools.3.ms` | 20 | 191 | 206 | 209 |
| `record.model_calls.0.admit_ms` | 20 | 57 | 65 | 66 |
| `record.model_calls.0.asked_max_tokens` | 20 | 256 | 256 | 256 |
| `record.model_calls.0.confirm_ms` | 20 | 36 | 40 | 41 |
| `record.model_calls.0.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.0.room_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.0.settings_ms` | 20 | 33 | 36 | 36 |
| `record.model_calls.0.token_ms` | 20 | 30 | 33 | 34 |
| `record.model_calls.1.admit_ms` | 20 | 110 | 125 | 126 |
| `record.model_calls.1.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.1.confirm_ms` | 20 | 36 | 39 | 41 |
| `record.model_calls.1.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.1.room_ms` | 20 | 31 | 39 | 40 |
| `record.model_calls.1.settings_ms` | 20 | 31 | 35 | 35 |
| `record.model_calls.1.token_ms` | 20 | 47 | 62 | 64 |
| `record.model_calls.2.admit_ms` | 20 | 102 | 106 | 109 |
| `record.model_calls.2.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.2.confirm_ms` | 20 | 38 | 39 | 40 |
| `record.model_calls.2.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.2.room_ms` | 20 | 40 | 47 | 48 |
| `record.model_calls.2.settings_ms` | 20 | 32 | 38 | 55 |
| `record.model_calls.2.token_ms` | 20 | 32 | 34 | 35 |
| `record.model_calls.3.admit_ms` | 20 | 100 | 112 | 115 |
| `record.model_calls.3.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.3.confirm_ms` | 20 | 37 | 40 | 41 |
| `record.model_calls.3.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.3.room_ms` | 20 | 39 | 46 | 46 |
| `record.model_calls.3.settings_ms` | 20 | 33 | 49 | 54 |
| `record.model_calls.3.token_ms` | 20 | 30 | 34 | 34 |
| `record.model_calls.4.admit_ms` | 20 | 102 | 108 | 112 |
| `record.model_calls.4.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.4.confirm_ms` | 20 | 37 | 40 | 42 |
| `record.model_calls.4.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.4.room_ms` | 20 | 40 | 45 | 46 |
| `record.model_calls.4.settings_ms` | 20 | 32 | 36 | 59 |
| `record.model_calls.4.token_ms` | 20 | 30 | 34 | 34 |
| `record.model_calls.5.admit_ms` | 20 | 100 | 106 | 122 |
| `record.model_calls.5.asked_max_tokens` | 20 | 128000 | 128000 | 128000 |
| `record.model_calls.5.confirm_ms` | 20 | 36 | 40 | 40 |
| `record.model_calls.5.count_ms` | 20 | 0 | 0 | 0 |
| `record.model_calls.5.room_ms` | 20 | 39 | 44 | 64 |
| `record.model_calls.5.settings_ms` | 20 | 33 | 37 | 46 |
| `record.model_calls.5.token_ms` | 20 | 32 | 38 | 53 |

Notes the line carries:

- badge_live_ms is the status line showing its fixed "Thinking" words until the real status line ships, not a real state
- our overhead per tool call is the timing record's tool entries: record.container.tools.<n>.ms and .audit_ms

### S5: open a chat of 20 messages from the sidebar

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `longest_task_ms` | 20 | 65 | 69 | 72 |
| `open_to_painted_ms` | 20 | 166.8 | 172.5 | 181.1 |

Notes the line carries:

- the turn.finished event carried no timing record in this build

### S6: switch back to a chat already seen in this tab

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `longest_task_ms` | 20 | 0 | 0 | 0 |
| `open_to_painted_ms` | 20 | 43.6 | 50.5 | 54.6 |

Notes the line carries:

- the turn.finished event carried no timing record in this build

### S7: open a chat of 500 messages, then load every earlier page

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `earlier_pages` | 20 | 9 | 9 | 9 |
| `load_earlier_ms` | 20 | 2369.1 | 2437.2 | 2554.2 |
| `longest_task_ms` | 20 | 0 | 0 | 52 |
| `longest_task_open_and_load_ms` | 20 | 63 | 68 | 70 |
| `open_to_painted_ms` | 20 | 129.5 | 145 | 147.4 |

Notes the line carries:

- earlier pages are asked for with the "Show earlier messages" button, one click per page
- the chat is 25 questions each answered in 19 text blocks (500 stored messages), not 250 one-line pairs: a 250-turn chat could not be built on this code
- the turn.finished event carried no timing record in this build

### S8: first load with an empty cache

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `app_ready_ms` | 20 | 1030.6 | 1526.7 | 1565.5 |
| `app_shell_ms` | 20 | 291.1 | 422.7 | 489 |
| `longest_task_ms` | 20 | 0 | 58 | 61 |

Notes the line carries:

- app_ready_ms is the shell on screen with every first read settled, from navigation start
- the turn.finished event carried no timing record in this build

### S9: repeat load with a warm cache

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `app_ready_ms` | 20 | 702.2 | 937.7 | 972.8 |
| `app_shell_ms` | 20 | 236.4 | 242.7 | 247.1 |
| `longest_task_ms` | 20 | 0 | 53 | 53 |

Notes the line carries:

- app_ready_ms is the shell on screen with every first read settled, from navigation start
- the turn.finished event carried no timing record in this build

### S10: page navigation: chat to Routines to Settings and back to the chat

20 runs.

| Metric | n | p50 | p95 | worst |
|---|---|---|---|---|
| `back_to_chat_longest_task_ms` | 20 | 0 | 0 | 0 |
| `back_to_chat_ms` | 20 | 20.3 | 26.5 | 28.6 |
| `to_routines_longest_task_ms` | 20 | 0 | 0 | 0 |
| `to_routines_ms` | 20 | 18.4 | 21 | 21.4 |
| `to_settings_longest_task_ms` | 20 | 0 | 0 | 0 |
| `to_settings_ms` | 20 | 317.9 | 323.5 | 323.7 |

Notes the line carries:

- Settings is entered by its address, not through the account menu
- the turn.finished event carried no timing record in this build

