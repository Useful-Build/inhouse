# Plan: the Speed milestone

Status: **planned, not yet approved.** Written 2026-12-10 against `main` at `3c0dcad1f`. Tracker: [tracker.md](tracker.md).
Issues: milestone "Speed" (#1318 to #1329, themes #1304 and #1308, plus #1291, #1270, #1254, #1154, #1134, #1112, #746, #519).

How to read it: sections 1 to 4 are for the owner. Sections 5 to 12 are for builders and the orchestrator.

Every number says where it comes from: **measured** (by whom, when, where), **from docs**, or **estimated**.

## 1. The short version

Inhouse feels slow for five reasons. All five are confirmed in the code.

1. **We never show words as they are written.** The model streams, and we throw the stream away. The user sees nothing
   until a whole block is finished.
2. **The container sleeps after 10 idle minutes.** Waking it took 56 s to over 60 s (measured on the sandbox, 2026-11-21,
   noted in `runner.ts:34`).
3. **Every turn starts from zero.** A new process, a new Claude Code start, new tool connections, every single message.
4. **We do work in a row that could run side by side,** before the turn starts and before every model call.
5. **Each tool call waits on record keeping and repeat checks** that can be made cheaper without losing them.

On house, on 2026-12-09, a turn took 16.2 s at the middle and 124.8 s at the slow end (measured, section 6). On turns with
one model call, the model needed about 1 s and we added about 7.8 s around it.

The plan: measure first, then stream words, keep the container warm, cache the prompt for 1 hour, cut the waits before
and during model and tool calls, keep the session alive between messages, and make the app itself load and switch fast.
At the end a benchmark proves the gain and a CI guard keeps it.

**The target:** first visible words in 2 s or less on a normal send (today about 6 to 10 s, estimated). The hard floor is
about 1.3 s, because the model itself needs about 1.1 s to start (measured). A live "Thinking" badge shows a real state
within half a second.

## 2. Decisions for the owner

Already decided on 2026-12-10, and built into this plan: prompt cache at 1 hour, a Thinking badge instead of thinking
text, cost is not the constraint for warmth, and balance instead of lock-down.

### D1. Container warmth

| Option | What the user feels | Cost per brand |
|---|---|---|
| **A. Always warm (recommended)** | No cold start, except right after a deploy or a platform restart | about $81 a month (from docs: Cloudflare prices, one `standard-4`, memory and disk billed while it runs) |
| B. Warm when someone opens the app | The first person each day can still wait if they send within a minute of opening | about $25 a month (owner's figure; my estimate from 8 h on 22 days is about $20) |

**Pick A now.** We don't yet know how long a cold start takes after this plan's changes. Until we do, B can't promise
that the wait is hidden. Only the first container needs to stay warm (it takes all sessions first). Package P3 also
warms on app open as the safety net after deploys. It measures where the cold start time goes. If a cold start drops
under 5 s, switching to B is one setting and saves about $56 a month per brand.

### D2. Five trade-offs that need your yes

Each one keeps the real boundary and moves a check off the hot path. Gains are estimates until package P0 measures them.

| # | What it guards | What changes | What we give up | Gain (estimated) |
|---|---|---|---|---|
| Y1 | The link check on answers (no leaking data through links or images) | Words appear as the model writes them, before the check. While streaming, links are not clickable and images are not loaded. The checked block replaces the text when it is done. | For a second or two the user may see a link's text that the check then removes. Nothing can be clicked or fetched in that window. | First words 3 to 8 s sooner. The biggest single gain. |
| Y2 | Brand settings read fresh before every model call | Settings are fixed when the turn starts. | A switch flipped mid-turn (a model or web access turned off) applies from the next turn, not the next model call. A turn is capped in time and money as today. | 0.2 to 0.5 s per model call together with the spend-check change in P6 |
| Y3 | The audit record of every tool call | The record is taken by the trusted part of the container at once and sent to the server in the background. It must be sent before the turn is reported done. If sending fails, the turn fails and no more tools run. | If the container crashes mid-turn, the last few records of that turn can be lost. Connected tool calls are still recorded by the server on their own path. | 0.05 to 0.2 s per tool call |
| Y4 | The "is this tool still listed" check and the acting person lookup before each connected tool call | Both are read once per turn, not once per call. | A tool or connection turned off mid-turn can still be called until the turn ends. Approvals for writes are unchanged. | 0.1 to 0.3 s per connected tool call |
| Y5 | One fresh process per message | The chat's process stays alive for 5 minutes after an answer and takes the next message. The secret run token still changes every message. A changed setting, model or tool set starts a fresh process. | State inside the process lives on between messages of the same chat and person. The chat's history and files already do. | 1 to 4 s on follow-up messages (P0 decides if it is worth building) |

Recommendation: yes to all five. None of them touches secrets, brand isolation, the spend cap, private network access or
approvals for writes.

### D3. Lane 4 items and the ledger: one yes with the plan

`REVIEW.md` says a PR into a fleet with a Lane 4 or ledger item keeps its own reviews and your recorded yes. You asked for
one batch at the end. Both can hold: **approve the Lane 4 list and the ledger in section 9 with this plan** (a standing
yes, as tracing had on 2026-12-08). Then no package stops to ask, the final batch on the finished fleet confirms the same
list, and nothing in `REVIEW.md` has to change. Those few PRs still get one review each (section 9).

### D4. Paid measuring runs

The baseline and the after-run on house use real model calls. Estimated cost: under $10 each on Sonnet 5.5 medium.
Recommendation: approve a cap of $25 for the whole milestone.

### D5. The look of the Thinking badge

Today's "Thinking…" is fixed text. It shows the same during queueing, container start, setup and real thinking
(`app/src/screens/chat/status.ts:9-18`). The new badge shows the real state: starting, thinking, using a tool, writing.
P2 shows you 2 or 3 small mockups before it is built (the design bar rule).

## 3. Targets

"Today" for chat comes from house traces (measured, section 6) plus estimates where the browser was not measured.
Navigation has no measurement yet. P1 measures it, and these targets are then restated as a share of the real baseline.

| Scenario | Today | Target p50 | Target p95 | Share of today | Hard floor |
|---|---|---|---|---|---|
| Send to a real badge state | no real state (fixed text) | 0.5 s | 1.0 s | new | one round trip, about 0.1 s |
| Warm send, follow-up within 5 min: first words | 6 to 10 s (estimated) | 2.0 s | 4.0 s | 20 to 33% | about 1.3 s (model start 1.07 s measured, plus network) |
| Warm send, new chat or after a pause: first words | 6 to 10 s (estimated) | 2.5 s | 5.0 s | 25 to 40% | about 1.3 s |
| First send after idle: first words | 60 to 70 s (cold start 56 to 60 s measured on sandbox, plus the above) | 2.5 s | 5.0 s | about 4% | about 1.3 s |
| One-call turn: send to last word | about 9 to 10 s (measured: 7.8 s overhead plus the call) | 4.0 s | 8.0 s | about 40% | the model call itself, 2.6 s p50 on Sonnet (measured) |
| All turns on the house mix: send to done | 16.2 s p50, 124.8 s p95 (measured) | 9 s | 60 s | about 55% | the model calls and the tools' own time |
| Our overhead per tool call | unknown (spans are 0 ms, #1154) | 0.15 s built-in, 0.3 s connected | 0.5 s | set after P0 | near 0 |
| Open a chat: history painted | not measured, 0.5 to 1.5 s (estimated) | 0.3 s (0.1 s when prefetched) | 0.8 s | set after P1 | one read, about 0.1 s |
| Switch to a chat seen in this tab | not measured | 0.1 s | 0.3 s | set after P1 | a frame |
| Open a 500-message chat | not measured | 1.0 s, no task over 200 ms while scrolling | 2.0 s | set after P1 | about 0.3 s |
| First load, empty cache: usable | not measured | 2.0 s | 4.0 s | set after P1 | bundle download and one read |
| Repeat load: usable | not measured | 1.0 s | 2.0 s | set after P1 | one read |
| Page navigation inside the app | not measured | 0.2 s | 0.5 s | set after P1 | a frame |

The floor for first words is the model's own start time. We measure it two ways: the time to first token in our own
traces, and the same prompts typed into Claude itself.

## 4. What ships, in order

| Wave | Packages | What the user gets |
|---|---|---|
| 0 | P0 timing record, P1 bench and baseline | Nothing visible. Every later change proves its number. |
| 1 | P2 stream words and badge, P3 warm container, P4 1-hour cache, P5a parallel start, P5b prompt reads, P8 first load, P13 background passes | Words appear as written. No cold start. Faster start of every turn. Faster first load. |
| 2 | P6 model-call checks, P7 tool calls, P9 chat open and switch, P10 long chats | Faster tool-heavy turns. Chats open at once. Long chats scroll smoothly. |
| 3 | P11 session kept alive, P12 start ahead | Follow-ups start almost as fast as the model allows. |
| 4 | P14 benchmark and CI guard, then the fleet review, live QA and your ship reel | Proof of the gain, and a guard so it stays. |

Everything merges into one branch, `fleet/speed`. Nothing reaches `main` or house until the whole fleet is reviewed,
benchmarked and approved by you.

---

## 5. Root causes, verified

Verdicts: **confirmed**, **corrected** (true, with a change) or **rejected**. File and line are on `main` at `3c0dcad1f`.

### 5.1 The 12 milestone issues

| Issue | Verdict | Evidence | Package |
|---|---|---|---|
| #1318 timing record and baseline | Confirmed | Spans exist for the server side only (`docs/runbook-tracing.md`: `turn.start`, `turn.live`, `runner.boot`, `usage.reserve`, `turn.place`, `egress.model`, `egress.hub`). Nothing times the container phases, the hops before a model call, a tool call or the browser. | P0, P1 |
| #1319 warm runner | Confirmed. The split of the cold start is still unknown. | `app/server/do/runner/runner.ts:27` `INACTIVITY_MS = 10 * 60_000`. `:34-37` records the measured 56 s to over 60 s. `warm()` and the pool's `warmup()` already exist for deploys. | P3 |
| #1320 parallel start chain | **Corrected** | `app/server/do/brand-agent/core-start.ts:255-497` awaits in a row: files (`:268`), model check (`:281`), prompt (`:302`), facts (`:324`), actions (`:338`), reserve (`:355`), skills (`:460`), token (`:468-472`), place (`:490`). But the prompt's three reads already run side by side under one 3 s limit (`app/server/prompt/connected.ts:336,347-361`). So six reads can go parallel, not nine. `app/server/api/runs.ts:146-151` also awaits two reads in a row before the turn is handed over. | P5a |
| #1321 cache for 1 hour | Confirmed | `sessionEnv()` sets no cache time. `app/evals/results/2026-12-04-s45-spend-hold.md`: "0 one-hour writes in 30 repeats". `app/server/model/request.ts:168` already prices 1-hour writes. | P4 |
| #1322 stream words | Confirmed. The biggest cause. | `app/runner/src/session/core.ts:116` asks for partial messages. `core.ts:580` drops every one: `if (m.type === 'stream_event') continue`. `app/server/do/brand-agent/map-events.ts:1-4` maps whole blocks only. `app/runner/src/server/pusher.ts:20-22` waits up to 250 ms per batch, one batch in flight. `app/src/screens/chat/reveal.ts:7-10` then fakes a 1 s reveal. | P2 |
| #1323 checks before each model call | Confirmed. The token count question is settled below. | `app/server/egress/index.ts:139` token check. `app/server/egress/model.ts:68` settings read from D1, `:124` token count upstream, `:182` room, `:148` admit, `:152` confirm. Four calls to the brand's Durable Object, one D1 read and often one upstream call, before the model call is sent. | P6 |
| #1324 tool calls | Confirmed | `app/runner/src/guards/audit.ts:107-131` blocks each tool until the server has the audit record (`app/runner/src/server/app.ts:296-320`, 10 s limit). `app/server/egress/hub.ts:318` reads the acting person, `:386` lists the tool again, `:400` checks arguments, `:444` calls. | P7 |
| #1325 one session per turn | Confirmed | `core.ts:1-14` "One session process runs one run". `app.ts:223` picks a user, `:337` writes skills, `:347` spawns. `core.ts:512` restores files, `:561` starts the SDK, `:566` waits for every tool server. `app/runner/src/session/env.ts:52-53` makes tool connections block the start, up to 15 s. | P11, P12 |
| #1326 first load | Confirmed | `app/src/agent/http/client-reads.ts:201-203` waits for "me" and settings, then starts about 14 lists. `app/public/_headers:43-44` makes the browser re-check every font on every load. | P8 |
| #1327 chat open and switch | Confirmed, with one limit | `app/server/api/chats.ts:107-120` makes five reads in a row. The runs read must stay before the history read (the comment there explains the race). The others can run side by side. `app/src/state/store-history.ts:19-27` has no prefetch. `app/src/agent/http/client.ts:117` makes a new chat's first send wait for the chat's save. | P9 |
| #1328 long chats | Confirmed | `app/src/index.css:552-555` turns `content-visibility` off for chat rows, because rows draw past their edge. Every row of a long chat is laid out and painted. | P10 |
| #1329 CI budgets | Confirmed, with a limit on where | `VERIFY.md` §2 bans wall-clock checks in normal tests. `test-build` is within about 1 minute of its 25-minute limit (#800). The timed guard must be its own job. | P14 |

### 5.2 The four questions the plan had to settle

**The real `max_tokens`.** Settled by derivation, not yet by a trace. `app/server/model/request.ts:13` clamps to 32,000.
The token count runs when the worst-case cost passes $0.25 (`START_HOLD_MICRO`, `model.ts:124`). At 32,000 output tokens
the output alone is $1.28 on Fable, $0.64 on Opus and $0.32 on Sonnet (catalog prices, `catalog.ts:70-74`). So **every
main call on Fable, Opus and Sonnet pays for an upstream token count** unless Claude Code asks for fewer than 6,250,
12,500 or 25,000 tokens. Claude Code's docs say the default is 32,000 for a model it can't resolve and varies otherwise.
Haiku never counts. P0 records the asked value on the `egress.model` span to close this.

**Where the 56 to 60 s cold start goes.** Not settled by reading code. Our own start is bounded: the entrypoint waits
at most 5 s for a certificate, then updates certificates and starts Node (`app/runner/image/bin/entrypoint.sh`).
That is about 5 to 8 s at most (estimated). The first spike measured a bare image cold at 4.1 to 5.8 s
(`docs/decisions/p0-s1-runner.md:33-34`). So most of the time is very likely the platform fetching and unpacking our
large image (LibreOffice, Python with pandas and matplotlib). That part is an estimate. P3 measures the split with the
probe that already exists (`app/runner/image/cold-start.mjs`).

**Can a session stay alive across turns, with a token per turn and the guards?** Yes. The trusted root process holds
the run token and adds it in the proxy. The session never sees it (`pickToken`, `tokenForUid`). So the root can swap
the token for each turn while the same process lives. The SDK supports it: pass an async generator as the prompt and
yield the next message after each `result` (from docs, Agent SDK streaming input, read 2026-12-10). Conditions are in P11.

**What the SDK offers for starting ahead.** From docs (read 2026-12-10, SDK 0.3.328 pinned here): `startup({ options })`
starts Claude Code and finishes the handshake ahead of time, and returns a handle whose `query()` runs once.
`prewarm()` is alpha, can't resume a session, and fixes tools and hooks at warm time. We use `startup()`. A spare costs
about 230 to 260 MB (from docs). None of the three comparison repos calls either one. They keep sessions alive instead.

### 5.3 New findings

- **The Thinking indicator is fixed text, not a real state** (`status.ts:9-18`). The server sends no thinking state.
- **Free timings already exist.** The SDK's result message carries `ttft_ms`, `time_to_request_ms`, `duration_api_ms`
  and more (from docs). We don't read them.
- **Our own overhead is about 7.8 s on a one-call turn** (measured, section 6). The first spike ran a whole warm turn in
  2.9 to 3.4 s on a bare runner. So about 4 to 5 s was added by the product around the SDK. P0 shows where.
- **A title wait can hold the end of a first turn** by up to 2 s (`TITLE_GRACE_MS`, `app/runner/src/session/title.ts:18`).
- **Fonts have no hash in their names** (`app/public/fonts/`), so they can't simply be marked immutable.
- **#1291 looks fixed on `main`.** The trace export runs after the lease is released (`app/server/trace/generation.ts:110,122`,
  called from `CallLease.close()`). P6 confirms it with the timing record and closes it.
- **The fleet rule and the one-batch wish differ** for Lane 4 PRs. See D3.
- The audit said T3 Code prefetches a chat 150 ms after hover. I could not find that at the cloned tag. What is there:
  it keeps live detail for sidebar rows near the viewport (`Sidebar.logic.ts:98-112`).

### 5.4 The eight added issues

| Issue | Verdict | Where it goes |
|---|---|---|
| #1291 trace export before lease release | Looks already fixed (above) | P6 verifies and closes |
| #1270 the prompt lists connections through the hub every turn | Confirmed, `app/server/prompt/connected.ts:230-231` | P5b closes |
| #1254 live-update leftovers | Timer confirmed (`window.setInterval(again, POLL_MS)` in the routines status view). The double `usage` read too. | P9 takes the timers and double reads. The rest stays open, it is not speed. |
| #1154 tool spans are 0 ms and carry no arguments | Confirmed, `app/server/trace/turn-spans.ts:90-101` | P0 closes the duration half. Arguments and results stay a tracing item. |
| #1134 socket heartbeat, and repeat re-reads of an open chat | Confirmed, `app/src/agent/http/stream/socket.ts:172-176` | P9 closes |
| #1112 one slow connected write holds the brand's task pass up to 90 s | Confirmed, `app/server/do/brand-agent/scheduler.ts:143,260,282` | P13 closes |
| #746 each collected write reads its card facts through the hub | Confirmed, now at `app/server/outbox/store.ts:422` | P13 closes |
| #519 a failed shop currency read is retried for up to 15 s | Confirmed, now in `app/hub/packs/ecommerce-shopify/write/core.ts`. It sits on every turn's prompt path, capped by the 3 s limit. | P5b closes |

### 5.5 Other open issues a speed package touches

| Issue | Why it matters here | Where |
|---|---|---|
| #1253 scroll following and step anchoring | Streaming and the long-chat list both change scrolling | P2 and P10 reference it, P10 closes it if its acceptance is met |
| #1023, #1003 flaky `live-scroll` and `conversation` specs | They are the proof specs for P2 and P10 | Fixed first inside P2 (#1023) and P10 (#1003) |
| #1129 question card misses the live stream after the turn ends | Same socket path as the new live frames | P2 references it and must not make it worse |
| #1245 slow title is never asked again | The title wait holds the end of the first turn | P11 references it |
| #800 `test-build` near its time limit | The guard must not add to that job | P14 |
| #1242 LibreOffice in the image | Image weight, if P3 shows the cold start is mostly image fetch | Follow-up after P3's number. Not in this plan. |
| #1301 runner image upload at house release | Release time, not what a user feels | Out |

### 5.6 What the three comparison repos do

They are read-only reference. Nothing in them was run.

| Repo | What it does | We adopt | We adapt | Can't use |
|---|---|---|---|---|
| T3 Code | One `query()` per thread, fed by a prompt queue (`ClaudeAdapterV2.ts:1860,2009,2172`). Forwards `text_delta` and `thinking_delta` (`:12577,:12609`). A virtual list for the timeline (`LegendList`). Keeps detail live for sidebar rows near the viewport. | Stream deltas. One long query per chat. | Thinking shown as a badge, not text. Prefetch on intent with a cap, since its own note warns that each prewarmed thread costs heap and server load. | It runs on the user's own machine with no brand boundary, spend cap or link check. Its list library would be a new dependency (Lane 4). P10 does without it. |
| OpenBot | Keeps a thread's process for 5 idle minutes (`claude-client.ts:505`, `IdleThreadPool` at `:860`) | The 5-minute idle window | Capped per container, and only when the launch is identical | Nothing blocked |
| OpenMausBot | Starts the engine ahead on open or typing. The turn takes it only if its launch is identical (`engine-prestart.ts:1-22`). A turn timing record with phases and p50/p95 (`server/perf/turn-timings.ts`). | The identical-launch rule. The shape of the timing record. | Its start-ahead is its own code. We use the SDK's `startup()`. | Its memory check is for one machine, ours is a per-container cap |

## 6. Baseline

### 6.1 Taken now (free, read-only)

Measured by the plan's author on 2026-12-10 from the house Langfuse project, aggregate metrics only, no content read.
All data is from 2026-12-09. Full write-up:
[app/evals/results/2026-12-10-speed-baseline-house-traces.md](../../../app/evals/results/2026-12-10-speed-baseline-house-traces.md).

| What | p50 | p95 | n |
|---|---|---|---|
| A whole turn (admitted to ended) | 16.2 s | 124.8 s | 68 turns |
| Sonnet 5.5 model call: time to first token | 1.07 s | 4.03 s | 58 calls |
| Sonnet 5.5 model call: whole call | 2.62 s | 9.36 s | 58 calls |
| Haiku 5.5 model call: time to first token | 0.78 s | 1.49 s | 168 calls |
| Haiku 5.5 model call: whole call | 1.38 s | 3.13 s | 168 calls |
| One-call turns: turn time minus model time (our overhead) | 7.8 s (range 4.2 to 16.4 s) | | 15 turns |

A turn made about 3.3 model calls and 2.9 tool calls. No Opus turns were in the data. Every tool span was 0 ms.

Limits: one day, one brand, 68 turns, a mix of Haiku and Sonnet. Server side only: it starts when the turn is admitted,
not when the user clicks, and it can't see when words appeared. It is a baseline for the server half, not the full one.

Also on file: the cold start of 56 s to over 60 s (measured on the sandbox, 2026-11-21, by the runner's builders) and
the first spike's bare-runner numbers (`docs/decisions/p0-s1-runner.md`, measured 2026-11).

### 6.2 The full baseline (P1)

| # | Scenario | Measured today with no new code? |
|---|---|---|
| S1 | First send after 15 idle minutes | Partly: `runner.boot` span and the cold-start probe. Not the browser side. |
| S2 | Warm send in a new chat, short answer | Partly: turn length and model time from traces. Not first words. |
| S3 | Follow-up within 1 minute | Partly, as S2 |
| S4 | Tool-heavy turn (3 connected reads, 1 file made) | No. Tool spans are 0 ms. |
| S5 | Open a chat from the sidebar (20 messages) | No |
| S6 | Switch back to a chat already seen | No |
| S7 | Open a 500-message chat and scroll to the top | No |
| S8 | First load, empty cache | No (Lighthouse could, but not signed in) |
| S9 | Repeat load | No |
| S10 | Page navigation (Chat to Routines to Settings and back) | No |

**Metrics.** For S1 to S4: send to real badge state, send to first visible words, send to last word, each phase from
the timing record (P0), and our overhead per tool call. For S5 to S10: click to painted, and the longest main-thread task.

**Runs.** 20 per scenario per deployment, 5 for S1 (each needs a real idle wait). Report p50, p95 and the worst run.
With 20 runs the p95 is close to the worst run, so both are shown.

**Deployments.**

1. A sandbox test deploy with the scripted model (`gh workflow run sandbox-test-deploy`). Free. It isolates our own
   overhead, because the model answers at once. This is also where the CI guard runs.
2. House, with Sonnet 5.5 medium (the standing test model). Real model time. Paid, under D4's cap. Needs the owner's yes
   for the run.

**The floor.** The same three prompts (one short answer, one long answer, one that needs thinking) typed into Claude
itself, 5 runs each, timed from a screen recording. And the time to first token from our own traces.

**Rules.** The `evals` skill applies: one dated write-up per run in `app/evals/results/`, raw JSON beside it, never
rewritten, the seven vetting questions answered. Same prompts, same account, same network for before and after.

## 7. Delivery: one fleet

All packages merge into `fleet/speed`, cut from `main` by the orchestrator. The rules are `REVIEW.md` §4 and §7, read from
`main`. The parts that matter:

> "A Lane 1, 2 or 3 PR with no ledger item merges into the fleet once `ci`, `pr-gates` and `gate` are green, with no
> reviewer. Wait for `gate` even though the fleet ruleset doesn't require it. The builder still updates the area's
> `docs/features/` file; live QA moves to the fleet."

> "A PR with a ledger item or a Lane 4 item keeps its lane's per-PR reviews (§2), including the `Gate check` lines and
> Wasim's recorded yes (§3)."

> "Once the fleet's PR into `main` is open and its CI is green, a fresh-context Opus 5.5 (high) and a fresh-context
> Sonnet 5.5 (high) each review its full diff, whatever models built it. Neon or another provider's model may take
> Sonnet's seat." Up to three rounds. "Any later push to the fleet needs one of these reviewers' delta check (§7) before
> the PR into `main` is armed."

> "Milestone fleets: Fable's milestone review runs after the fleet review, in addition to it." Fable 5.2 (high) also
> reviews this plan before it locks.

> "Feature PRs merge into `fleet/<topic>` with merge commits; never retarget a fast-path `fleet/**` PR directly to `main`
> without triggering full CI; the final PR into `main` needs the ship reel and Wasim's yes on its content."

PRs into the fleet run only the fast set (`fast`, `unit`, `hub`, `runner`, `ignore-scripts`, `inventory`). The heavy
suites run on every push to the fleet branch. So a package is "green on the fleet" only after that push run passes.

**How the fleet stays healthy.**

- Each package keeps the fleet green on its own. The orchestrator checks the fleet's push run after each merge and
  fixes a red fleet before merging anything else.
- Packages that touch the same files are sequenced (section 8.1). P0 lands first, so every later package quotes its
  number from the timing record on the fleet.
- **Current with `main`:** at the start of each wave and before the final PR, the orchestrator opens a PR that merges
  `main` into `fleet/speed` (a merge commit, never a rebase). Builders branch from the fresh fleet.
- **Rollback of one package.** Each risky package ships behind one switch in a single module (`speed-switches.ts` on the
  server, one env value for the runner), default on. If the final review rejects a package, a one-line PR turns its
  switch off, the fleet review re-checks that delta, and the rest ships. The code is removed in a follow-up. Packages
  without a switch (P0, P1, P5b, P8, P13, P14) are small and independent, so `git revert -m 1 <merge commit>` on a
  branch into the fleet removes them cleanly.

**The final gate, once.** Full CI on the PR into `main`. The fleet review (two reviewers, up to three rounds). Fable's
milestone review. The after-benchmark against the baseline (section 10). Live QA with the `live-qa` skill on the final
commit's preview. The ship reel. Then one message to the owner with the reel, the numbers, and the Lane 4 and ledger
list for his recorded yes.

## 8. Work packages

One builder owns one package. Every package: branch from the fresh fleet, one PR into `fleet/speed`, light checks on the
laptop through `light-lock.sh`, everything heavy in CI, the area's `docs/features/` file updated, and a `Verified:` trailer
on every commit. Every PR body quotes its number before and after from the timing record or the bench, on the sandbox
deploy. "Closes" lists every issue the package closes.

### 8.1 Order and what can run side by side

| Wave | Parallel set | Sequenced because of shared files |
|---|---|---|
| 0 | P0, with P1's browser marks beside it | P1's bench script needs P0's field names. The baseline run needs both. |
| 1 | P2, P3, P4, P5a, P5b, P8, P13 | All after P0 (`core.ts`, `core-start.ts`, `model.ts`). No two of them share a file. |
| 2 | P6, P7, P9, P10 | P9 and P10 after P2 (the stream client and the thread view). P6 owns `egress/index.ts` and `model.ts`. P7 owns `hub.ts` and the audit hook. |
| 3 | P11, then P12 | Both rework `core.ts` and `app.ts`. After P2 and P7. Built only if P0's numbers pass the gate in P11. |
| 4 | P14, then the after-run and the final gate | Budgets come from the numbers reached. |

The order follows gain for effort. P2 gives the largest felt gain for a medium change. P3 removes a 56 to 60 s wait with
a small change. P4 is a few lines. P11 is the hardest and comes last.

### 8.2 The packages

#### P0. The timing record

- **Closes:** #1318 (first half), #1154 (durations).
- **Files:** `app/runner/src/session/core.ts`, `app/runner/src/server/app.ts`, `app/server/do/brand-agent/core-start.ts`,
  `app/server/egress/model.ts`, `app/server/egress/hub.ts`, `app/server/trace/turn-spans.ts`, `app/server/do/runner/runner.ts`,
  `docs/runbook-tracing.md`.
- **Design.** No new storage and no new route. Times go on the spans we already send and on the turn's end event.
  - Start chain: one attribute per step on `turn.live` (`inhouse.t.files_ms`, `model_check_ms`, `prompt_ms`, `facts_ms`,
    `actions_ms`, `reserve_ms`, `skills_ms`, `mint_ms`, `place_ms`), using the step names the `beforeStep` test seam has.
  - Container: marks for `user`, `skills_write`, `spawn`, `restore`, `sdk_init`, `mcp_ready`, `first_request`,
    `first_delta`, `first_text`, `result`, `save`, `end`, plus the SDK's own `ttft_ms`, `time_to_request_ms` and
    `duration_api_ms` from the result message. Sent once with the run's last event batch.
  - Model call: `token_ms`, `settings_ms`, `count_ms`, `room_ms`, `admit_ms`, `confirm_ms` and `asked_max_tokens`
    (before the clamp) on `egress.model`.
  - Tool call: real start and end on the tool span (from the tool use and its result in the SDK stream), plus
    `audit_ms`, and on `egress.hub`: `member_ms`, `list_ms`, `call_ms`.
  - Cold start: on `runner.boot`, the time until `start` returns and the time until `/protocol` answers. The entrypoint
    writes its own marks (certificate wait, Node start) and `/health` returns them.
  - Numbers only. No content, no names, no secrets in any attribute.
- **Lane:** 3 (brand agent, egress). No ledger item.
- **Proof:** unit tests for the record's shape. One sandbox run whose trace shows every phase, and the phases sum to
  within 5% of the turn's length.
- **Risk:** low. Timing code on a hot path must not await anything. **Rollback:** revert the merge.
- **Depends on:** nothing.

#### P1. Browser marks, the bench and the baseline

- **Closes:** #1318 (second half, with the write-up).
- **Files:** `app/src/` (marks at send, send acknowledged, first frame, badge state, first words, last word, chat open
  and painted, navigation, shell and ready, all through `performance.mark` with an `ih:` prefix), new
  `app/scripts/speed-bench.mjs` (Playwright, drives S1 to S10 against a given deployment, prints p50, p95 and worst, and
  writes JSON), new `.github/workflows/speed.yml` (manual dispatch only for now, runs the bench against a sandbox test
  deploy), a seed for the 500-message chat.
- **Design.** Marks cost nothing and send nothing. The bench reads them from the page. The scripted model makes the
  sandbox runs free and stable. The orchestrator then runs the baseline (section 6.2) and commits the write-up.
- **Lane:** 4 (a new workflow). The house run is a paid run (D4).
- **Proof:** the baseline write-up exists with all ten scenarios, and the targets in section 3 are restated against it.
- **Risk:** low. **Rollback:** revert the merge. **Depends on:** P0 for the phase names.

#### P2. Stream words and the real Thinking badge

- **Closes:** #1322, #1023 (the proof spec is made stable first). References #1253, #1129.
- **Files:** `app/runner/src/session/core.ts`, `app/runner/src/server/pusher.ts`, `app/server/egress/events.ts`,
  `app/server/do/brand-agent/sockets.ts`, `app/server/do/brand-agent/map-events.ts`, `app/src/agent/http/stream/`,
  `app/src/screens/chat/Parts.tsx`, `reveal.ts`, `status.ts`, the markdown renderer's live mode, the demo's sample stream.
- **Design.**
  - The session forwards `text_delta` as live frames `{ kind: 'text', part, at, text }` and a state frame
    `{ kind: 'state', state }` for `starting`, `thinking` (the first thinking delta or an open model call with no text
    yet) and `writing`. Thinking text is never sent (owner's decision).
  - A second pusher lane for live frames: batches of at most 50 ms, newest joined together when one is in flight.
  - The egress takes live batches on the events path with a `live` flag. It checks the run token and broadcasts in
    one call to the brand's Durable Object. No storage write, no sequence number, no link check, no runner touch.
  - The Durable Object sends live frames only to sockets that follow that run live. They are never stored. A client
    that reconnects gets the stored block as today.
  - The browser renders live text in a "live" mode: links are plain text, images are not loaded, embeds are not
    rendered. When the checked block arrives it replaces the live text. The 1 s fake reveal runs only for blocks that
    had no live text.
  - The badge shows the state from the server. Until the first state frame it shows `Starting`, set by the server's
    acknowledgement of the send, never by a timer.
  - Subagents send no deltas (an SDK limit, from docs). Their step labels show as today.
  - Demo parity: the demo's sample data streams the same way.
- **Needs the owner's yes:** Y1. Badge mockups first (D5).
- **Lane:** 3. No ledger item. **Switch:** `STREAM_LIVE`.
- **Proof:** send to first words on S2 and S3 drops to the model's start time plus under 0.5 s on the sandbox. E2E: text
  grows while the turn is open, no anchor or image element exists inside live text, the final text equals the stored
  block. A property test: any split of a block into deltas renders the same final text.
- **Risk:** medium. Flicker when the block replaces live text, scroll following (#1253), reconnects mid-stream.
- **Rollback:** switch off. **Depends on:** P0.

#### P3. Keep the container warm

- **Closes:** #1319. References #1242.
- **Files:** `app/server/do/runner/runner.ts`, the runner pool, the `/api/me` handler (a non-blocking warm call), the
  product Worker's vars.
- **Design.** A setting `RUNNER_KEEP_WARM` (`always`, `on-open`, `off`). On `always`, the first runner re-arms an alarm
  every 5 minutes that calls the existing `warm()`, so a platform restart is healed within 5 minutes. On every mode, app
  open warms the first runner without waiting for it. The inactivity limit stays 10 minutes for the second runner.
  The package also runs the cold-start probe five times on the sandbox and reports the split (platform, our entrypoint,
  our server).
- **Lane:** 4 (a money step: about $81 a month per brand, from docs, and a Worker config value). **Switch:** the setting.
- **Proof:** S1 on the sandbox: first send after 15 idle minutes shows no `runner.boot` span. The split is in the PR.
- **Risk:** low. Cost if left on for unused brands. **Rollback:** set `off`. **Depends on:** P0.

#### P4. Prompt cache for 1 hour

- **Closes:** #1321.
- **Files:** `app/runner/src/session/env.ts`, its test, `docs/features/`.
- **Design.** Set `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h` (from docs, Claude Code
  2.1.242 or later, we pin 2.1.328). Check that nothing in the system prompt changes between turns of a chat, since any
  change there voids the cache. Pricing is ready: 1-hour writes cost 2 times the input price against 1.25 times, reads
  0.1 times (from docs). Holds and turn ceilings already assume the 1-hour rate.
- **Lane:** 2. **Switch:** the env value.
- **Proof:** on a real-model turn pair 10 minutes apart, the second turn reports cache reads and the first reports
  1-hour cache writes (two paid turns, cents, inside D4). Cost per turn before and after goes in the after write-up.
- **Risk:** low. Slightly higher cost on turns that are never followed up. **Rollback:** remove the value.

#### P5a. Start the turn in parallel

- **Closes:** #1320.
- **Files:** `app/server/do/brand-agent/core-start.ts`, `app/server/api/runs.ts`, their tests.
- **Design.** Run files, model check, prompt, facts, actions and skills together. Join. Re-check the fence once after
  the join, then reserve, mint and place in a row as today (money and the token stay ordered). A failed read fails the
  start exactly as today. In `runs.ts`, read the chat's owner and the turn settings together.
- **Lane:** 3. No ledger item. **Switch:** `START_PARALLEL`.
- **Proof:** the sum of the six step times becomes their maximum in the timing record. The existing fence tests pass
  unchanged. A property test: any order of completion gives the same placed run or the same refusal.
- **Risk:** medium. The fence logic is subtle. **Rollback:** switch off. **Depends on:** P0.

#### P5b. Cheaper prompt reads

- **Closes:** #1270, #519.
- **Files:** `app/server/prompt/connected.ts`, a new migration (an `owner` column on `tool_connections`, additive, with a
  backfill), `app/hub/packs/ecommerce-shopify/write/core.ts`.
- **Design.** As #1270 says: keep the connection's owner in our own table so the prompt needs no hub list call. For #519,
  remember a failed currency read for a short time so the next turns don't retry it for seconds.
- **Lane:** 3, with a ledger item (the migration, M1). Prompt text does not change, so no eval run is needed. If the
  builder finds the text does change, the PR needs committed eval results.
- **Proof:** `prompt_ms` in the timing record drops by the hub call's time. A differential test: old and new paths give
  the same connection list for the seeded brands.
- **Risk:** low. **Rollback:** revert the merge (the column stays, unused).

#### P6. One check before each model call

- **Closes:** #1323, #1291 (after P0 confirms it is already fixed).
- **Files:** `app/server/egress/index.ts`, `app/server/egress/model.ts`, `app/server/do/brand-agent/gate.ts`,
  `app/server/usage/`, tests.
- **Design.**
  - One call to the brand's Durable Object does the token check, the room, the admit and the confirm together. It is
    single-threaded, so the four steps are atomic there. Four calls become one.
  - That call returns the turn's settings, fixed at the turn's start. The D1 read per model call goes (Y2).
  - The upstream token count runs only when the byte-bound worst case does not fit in the room, or when `mustCount`
    says so. **Never clamp or refuse on the loose bound: count first.** The cap can't be passed, because the hold is
    larger than before, not smaller.
- **Needs the owner's yes:** Y2.
- **Lane:** 3 (egress, usage). The spend cap's path. **Switch:** `ADMIT_ONE_CALL`.
- **Proof:** the hop times before a model call drop to one in the timing record. The share of calls that count drops
  from about 100% of Sonnet, Opus and Fable calls to near 0 away from the cap. The ledger's property tests pass
  unchanged, plus a new one: with any mix of parallel calls, admitted holds never exceed the room.
- **Risk:** high (money). **Rollback:** switch off. **Depends on:** P0.

#### P7. Faster tool calls

- **Closes:** #1324.
- **Files:** `app/runner/src/guards/audit.ts`, `app/runner/src/server/app.ts` (the audit sender), `app/server/egress/hub.ts`,
  tests.
- **Design.**
  - Audit: the hook hands the record to the root process and continues once the root has it. The root sends records in
    order in the background. It holds the run's end event until all are sent. If sending fails after its retries, the
    run fails and further tool calls are refused (Y3).
  - Hub: the tool listing and the acting person are read once per run and tool, and reused for that turn (Y4). The
    argument check and the approval path for writes run on every call as today.
- **Needs the owner's yes:** Y3, Y4.
- **Lane:** 4 (`app/runner/src/guards/`). **Switch:** `AUDIT_BACKGROUND`, `HUB_TURN_CACHE`.
- **Proof:** our overhead per tool call in S4 meets section 3. Tests: every tool call of a finished turn has its audit
  record, a failed audit send fails the turn, a write still asks for approval on every call.
- **Risk:** high (the audit record). **Rollback:** switches off. **Depends on:** P0.

#### P8. First load

- **Closes:** #1326.
- **Files:** `app/src/agent/http/client-reads.ts`, the app shell, `app/public/_headers` (in its own small PR).
- **Design.** Start "me", settings and the lists together. Paint the shell and the chat list as soon as their own data
  is there, not when everything is. Fonts: cache for a week with background re-check, since their names carry no hash.
  The bundle budget (296 KiB) stays.
- **Lane:** 2, and 4 for the `_headers` PR.
- **Proof:** S8 and S9 meet section 3 on the sandbox. E2E: the chat list is usable before the last list read returns.
- **Risk:** low. **Rollback:** revert the merges.

#### P9. Open and switch chats

- **Closes:** #1327, #1134. Takes the timer and double-read parts of #1254 (it stays open for the rest).
- **Files:** `app/server/api/chats.ts`, `app/src/state/store-history.ts`, the sidebar, `app/src/agent/http/client.ts`,
  `app/src/agent/http/stream/socket.ts`, the routines status view.
- **Design.** Server: read the chat beside the runs, keep runs before history, then read saved files and question cards
  together. Browser: prefetch a chat's history when the pointer rests on its row or the row gets focus, at most 3 at a
  time, and keep the last 10 opened chats in memory for the tab. Nothing is written to disk in the browser (chats are
  private). A new chat's first send shows at once and no longer waits for the save in the UI. Coalesce repeat re-reads
  of an open chat and fix the heartbeat (#1134). Replace the leftover poll timers named in #1254.
- **Lane:** 2. If the builder finds Smart Placement would help, that is a Lane 4 config change and needs its own number
  first.
- **Proof:** S5 and S6 meet section 3. E2E: a chat opened after a hover paints without a network wait.
- **Risk:** medium. Stale history after a prefetch. The live socket stays the source of truth. **Rollback:** revert.
- **Depends on:** P2 (same stream client).

#### P10. Long chats

- **Closes:** #1328, #1003 (the proof spec is made stable first). References #1253, closes it if its acceptance is met.
- **Files:** the thread view and scroller in `app/src/screens/chat/`, `app/src/index.css`.
- **Design.** Mount only the newest turns (about 50) and add older ones in chunks when the user scrolls up, keeping the
  scroll position. No new dependency. Browser find covers what is mounted. The builder notes that limit in the feature
  doc.
- **Lane:** 2.
- **Proof:** S7 meets section 3. No main-thread task over 200 ms while scrolling the 500-message chat.
- **Risk:** medium. Scroll jumps when older turns mount. **Rollback:** revert. **Depends on:** P2.

#### P11. Keep the session alive between messages

- **Closes:** #1325 (first half). References #1245.
- **Gate:** build it only if P0 shows that `spawn` to `first_request` costs 1.0 s or more at p50 on warm follow-ups. If
  not, drop it and write the number in the tracker.
- **Files:** `app/runner/src/session/core.ts`, `app/runner/src/server/app.ts`, `session-host.ts`, `app/runner/src/guards/`
  (users and options), `app/runner/src/proxy/`, tests, a decision record for the new lifetime.
- **Design.**
  - After a clean `result`, the session process waits up to 5 minutes for the chat's next message. The SDK runs in
    streaming input mode (one long `query()` fed by a generator).
  - The root takes the kept process only if the new turn's launch is identical: model, effort, system prompt, web
    settings, actions, agents, skills, output format, file limits, connections. Otherwise it ends the process and
    starts fresh, as today.
  - The run token still changes every turn. The root swaps it for that process's user. The old token dies at turn end
    as today.
  - Not kept: a turn that ended in an error, a pause for approval or a question, a deploy drain.
  - At most 8 kept processes per container, oldest dropped first, and a kept process never blocks a new run's slot
    (about 190 to 260 MB each, measured in the first spike and from docs).
  - Per-turn limits (`maxTurns`, the budget) must stay per turn. The builder confirms from the SDK docs how to do that
    with one long query, and reports back before building if it can't be done.
  - The end event no longer waits for the title.
- **Needs the owner's yes:** Y5.
- **Lane:** 4 (guards, proxy, a decision record). **Switch:** `SESSION_KEEP` (runner env).
- **Proof:** S3 first words meet section 3. Tests: a changed setting starts a fresh process, the old token is refused
  after the turn, a kept process can't read another chat's files, the cap holds under 30 parallel chats.
- **Risk:** high. **Rollback:** switch off. **Depends on:** P0, P2, P7.

#### P12. Start ahead on open and typing

- **Closes:** #1325 (second half).
- **Gate:** as P11, measured on S2 after P11.
- **Files:** as P11, plus a `prepare` signal from the browser (on the existing socket, or one new route).
- **Design.** When a person opens a chat or starts typing, the root starts the session ahead with the SDK's `startup()`
  and the chat's last launch. The turn takes it only if its own launch is identical. Unused spares end after 60 s. At
  most 2 spares per container. The `prepare` signal carries no content and is allowed only for the chat's owner.
- **Lane:** 4, with a ledger item (R1).  **Switch:** `SESSION_PRESTART`.
- **Proof:** S2 first words meet section 3. Tests: a spare with a different launch is never used, a non-owner's signal
  is refused.
- **Risk:** medium. **Rollback:** switch off. **Depends on:** P11.

#### P13. Background passes

- **Closes:** #1112, #746.
- **Files:** `app/server/do/brand-agent/scheduler.ts`, `app/server/outbox/store.ts`, tests.
- **Design.** #1112: a slow connected write no longer holds the brand's whole task pass, so turn watching and flushing
  aren't stuck behind it. #746: read card facts once per collection, not once per write. Both follow their issues.
- **Lane:** 3 (brand agent). No ledger item.
- **Proof:** the issues' own acceptance checks, as tests.
- **Risk:** low. **Rollback:** revert the merge.

#### P14. Benchmark and the CI guard

- **Closes:** #1329.
- **Files:** `.github/workflows/speed.yml`, `app/scripts/speed-bench.mjs`, a budgets file, count tests under `app/server/`
  and `app/runner/`, `VERIFY.md` (a line that allows the timed job), `docs/ci.md`.
- **Design:** section 10.
- **Lane:** 4 (a workflow and `VERIFY.md`).
- **Proof:** a PR that puts back a serial read fails the count test. A branch with a 300 ms sleep in the events path
  fails the timed job.
- **Depends on:** everything before it.

## 9. Lane 4 items, the ledger and per-PR reviews

### 9.1 Lane 4 items (for one yes with the plan, confirmed in one batch at the end)

| # | Item | Package |
|---|---|---|
| L1 | New workflow `.github/workflows/speed.yml` (manual bench first, budgets later) | P1, P14 |
| L2 | Always-warm container: about $81 a month per brand, and the `RUNNER_KEEP_WARM` Worker value | P3 |
| L3 | `app/runner/src/guards/audit.ts`: the audit record acknowledged by the root, sent in the background (Y3) | P7 |
| L4 | `app/public/_headers`: font caching | P8 |
| L5 | `app/runner/src/guards/` and `app/runner/src/proxy/`: a kept session, the token swapped per turn (Y5) | P11, P12 |
| L6 | `VERIFY.md` (the timed speed job) and a decision record for the session lifetime | P14, P11 |
| L7 | Paid measuring runs on house, cap $25 (D4) | P1, P4, P14 |
| L8 | Any change to an existing spec that P2, P9 or P10 needs, each one explained in its PR | P2, P9, P10 |
| L9 | The house release of the finished milestone | after the final gate |

Not planned: no dependency changes, no Dockerfile changes, no auth changes, no new egress hosts.

### 9.2 The Gate ledger

| # | Kind | Item | Package |
|---|---|---|---|
| M1 | Migration | An `owner` column on `tool_connections`, additive, with a backfill. Number: the next free one at build time. | P5b |
| R1 | Route | A `prepare` signal for a chat. Preferred: a frame on the existing signed-in socket, no new route. Fallback: `POST /api/chats/:id/prepare` with the same access row as sending a turn (the chat's owner only). No body content. | P12 |

No new write operations. No new egress hosts.

### 9.3 Which PRs get a review on their own

By default a package PR gets no reviewer. These get **one fresh-context Opus 5.5 (high) review** on their own PR,
because a mistake there is costly and is easier to find in a small diff than in the whole fleet:

| Package | Why |
|---|---|
| P2 | Text reaches the browser before the link check. The review confirms nothing in live text can be clicked or fetched. |
| P6 | The spend cap's path. |
| P7 | The audit record, and a Lane 4 path. |
| P11 | The process lifetime, the token swap and the guards. Lane 4. Add Neon as a second reviewer here. |
| P12 | A new signal from the browser (ledger item R1), on top of P11. |
| P5b | Only the `Gate check: on ledger` line for the migration. A light check. |

Reviewers post `Gate check: on ledger` where a ledger item is present. Everything else is reviewed once, on the finished
fleet.

## 10. Benchmark and the regression guard

**After-numbers.** When the fleet is complete, the orchestrator runs the same bench as the baseline: same scenarios,
same prompts, same run counts, both deployments, and the floor prompts in Claude again. One write-up,
`app/evals/results/<date>-speed-after.md`, with before and after per scenario, the range, the phase table, the cost per
turn before and after (the 1-hour cache), and each of the `evals` skill's seven vetting questions answered. The fleet's
PR body quotes one main number: send to first words on a warm follow-up.

**The guard has two parts.**

1. **Counts, on every PR (no clock).** Unit tests with counting fakes fail when a change adds work to a hot path:
   calls to the brand's Durable Object and D1 reads before a model call, calls per connected tool call, awaited steps in
   a row in the start chain, reads in a row on chat open and on first load, and the rule that a text delta reaches the
   socket without a storage write. These live in the normal `unit` and `runner` jobs and block the merge. The bundle
   budget stays as it is.
2. **Clocks, on the sandbox (its own job).** `speed.yml` runs the bench against a sandbox test deploy with the scripted
   model: on every push to `main` and to `fleet/**` that touches a hot path, nightly, and on demand for a PR. Each
   scenario has two budgets, a median and a worst run, set from the numbers the fleet reached plus headroom (median plus
   25%, worst run plus 50%, never below the run-to-run spread seen in the after-run). 10 runs per scenario. The job fails
   when a median or a worst run is over budget. A red run on `main` blocks the next house release and opens an issue. It
   is not a required check on PRs, because it needs a deploy and would slow every merge. It is not in `test-build` (#800).

Budgets live in one file next to the bench. Loosening one is a Lane 4 change with the reason and the new measured
numbers in the PR. The S1 cold-start scenario runs nightly only (it needs a real idle wait).

The builder of P14 loads the `perf-regression-guard` and `evals` skills first.

## 11. Builders and reviewers

The standing split: Opus 5.5 for hard packages, Sonnet 5.5 for medium ones, Gemini 4 Neon (medium) for small bounded
ones. Nothing is reviewed by the model that built it, except that a fresh-context Opus may review Opus-built work, as
`REVIEW.md` §2 allows.

| Package | Builder | Review on its own PR | Lane |
|---|---|---|---|
| P0 timing record | Opus 5.5 | none | 3 |
| P1 marks, bench, baseline | Sonnet 5.5, the orchestrator runs the baseline | none (L1 on the standing yes) | 4 |
| P2 stream and badge | Opus 5.5 | fresh Opus 5.5 high | 3 |
| P3 warm container | Sonnet 5.5 | none (L2 on the standing yes) | 4 |
| P4 1-hour cache | Gemini 4 Neon medium | none | 2 |
| P5a parallel start | Opus 5.5 | none | 3 |
| P5b prompt reads | Sonnet 5.5 | Opus 5.5 high, Gate check line only | 3, ledger M1 |
| P6 model-call checks | Opus 5.5 | fresh Opus 5.5 high | 3 |
| P7 tool calls | Opus 5.5 | fresh Opus 5.5 high | 4 |
| P8 first load | Sonnet 5.5 | none (L4 on the standing yes) | 2 and 4 |
| P9 chat open and switch | Sonnet 5.5 | none | 2 |
| P10 long chats | Sonnet 5.5 | none | 2 |
| P11 kept session | Opus 5.5 | fresh Opus 5.5 high and Neon high | 4 |
| P12 start ahead | Opus 5.5 | fresh Opus 5.5 high | 4, ledger R1 |
| P13 background passes | Gemini 4 Neon medium | none | 3 |
| P14 benchmark and guard | Sonnet 5.5 | none (L1, L6 on the standing yes) | 4 |
| The finished fleet | | Opus 5.5 high and Sonnet 5.5 high (Neon may take Sonnet's seat), up to 3 rounds, Fable 5.2 decides round 3. Then Fable's milestone review. | |

Neon-built packages get the extra checks the standing split asks for.

## 12. Ideas not done

- A smaller or split runner image (LibreOffice on demand), if P3 shows the cold start is mostly image fetch (#1242).
- A smaller instance type for the always-warm container, or warmth by the brand's working hours.
- Showing thinking text. Decided against for now.
- Saving chat history in the browser between visits. It would put private chats on disk.
- Server paging of very long chat histories, if P10's numbers show the payload is the slow part.
- Smart Placement or D1 read replicas, if the timing record shows D1 round trips dominate a read path.
- Real-user speed numbers from house browsers into a dashboard. The marks from P1 make it possible later.
- Running independent tool calls in parallel inside a turn.

## 13. Sources

Read 2026-12-10: the Agent SDK docs (streaming input, `startup()`, `prewarm()`, stream events, the result message's timing
fields), the Claude Code env var docs (`CLAUDE_CODE_PROMPT_CACHE_TTL`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`), the Claude API
prompt caching docs (1-hour prices and rules), the Cloudflare Containers docs (pricing, instance types, cold starts).
In this repo: `AGENTS.md`, `REVIEW.md`, `VERIFY.md`, `docs/how-we-build.md`, `docs/runbook-tracing.md`,
`docs/decisions/p0-s1-runner.md`, `app/evals/results/2026-12-04-s45-spend-hold.md` and the files cited in section 5.

## 14. Orchestrator prompt

Paste this into the orchestrator thread once the owner has approved the plan.

```text
You are the orchestrator for the Speed milestone of Inhouse (repo Useful-Build/inhouse).

Read first, in this order: REVIEW.md from main (sections 2, 3, 4 "Fleet reviews" and 7), AGENTS.md, VERIFY.md,
docs/plans/2026-12-10-speed/plan.md and tracker.md, and the decision log. The plan is the spec. Do not add features to it.
A change to the plan is a Lane 4 item: stop and ask the owner.

Before any build:
1. Confirm the owner's answers to plan section 2 (D1 to D5, and Y1 to Y5) are recorded in tracker.md. A package that
   needs a yes that was not given is not built. Say so in the tracker.
2. Get Fable 5.2 (high) to review the plan before it locks (REVIEW.md section 4, milestone reviews, at most 2 rounds).
3. Cut fleet/speed from the current main and record the SHA in tracker.md. Never push to main or to the fleet directly.

How to run it:
- One builder per package, on the model in plan section 11, each in its own worktree cut from the fresh fleet. Pull the
  fleet before every wave so no builder starts stale. Run the parallel sets and the order in plan section 8.1. Packages
  that share files are never built at the same time.
- Wave 0 first: P0, then P1, then run the baseline (plan section 6.2) and commit its write-up under app/evals/results/.
  Restate the targets in plan section 3 against it. No other package starts before the baseline is committed.
- Give each builder: the package text from the plan, the shared contracts in tracker.md, the issue numbers it closes, and
  these rules: one PR into fleet/speed, conventional commits with a Verified: trailer, light checks only on the laptop
  through light-lock.sh, heavy work in CI or on a sandbox test deploy, the area's docs/features file updated, the number
  before and after from the timing record or the bench in the PR body, and "Closes #N" for every issue it closes.
  Builders don't merge, don't spawn agents and don't touch files outside their package.
- A package PR merges into the fleet once ci, pr-gates and gate are green, with no reviewer, except the ones in plan
  section 9.3. Those get the single review named there, and the reviewer posts "Gate check: on ledger" where a ledger
  item is present. Lane 4 and ledger items are on the owner's standing yes from the plan. Anything not on those lists
  is a stop: ask the owner.
- Merge with merge commits. After each merge, wait for the fleet's push run (the heavy suites). A red fleet is fixed
  before anything else merges.
- At the start of each wave and before the final PR, merge main into fleet/speed through a PR (a merge commit, no
  rebase).
- P11 and P12 have a gate in the plan. Check P0's numbers against it. If the gate fails, drop the package and write
  the number in the tracker.
- Paid runs stay inside the cap the owner gave (D4). Real-model runs use Sonnet 5.5 medium. Never run anything against
  house without the owner's yes for that run.
- A bug or failing check still stuck after 2 tries and 1 escalation to a stronger model: stop and send the owner a short
  plain report.
- Keep tracker.md current: each PR, its status, its number before and after.

Finishing:
1. Build P14. Run the after-benchmark (plan section 10) and commit its write-up.
2. Open the PR from fleet/speed into main. Full CI must be green.
3. Fleet review: a fresh-context Opus 5.5 (high) and a fresh-context Sonnet 5.5 (high) on the full diff, up to 3 rounds,
   Fable 5.2 decides round 3. Then Fable's milestone review. Reviewers are read-only and hand over ready fixes. The
   package's builder applies them on the fleet. Any later push needs a reviewer's delta check.
4. If the review rejects one package, turn its switch off in a one-line PR (plan section 7), or revert its merge commit
   for the packages without a switch. Do not rebuild the rest.
5. Live QA with the live-qa skill on the final commit's preview: the ten scenarios, plus the demo.
6. Record the ship reel. Send the owner one message: the reel, the before and after table, what was dropped and why, and
   the Lane 4 and ledger list (plan sections 9.1 and 9.2) for his recorded yes. Arm auto-merge only after the
   wasim-approved label, with --match-head-commit.
7. After the merge: remove every worktree and branch you or your builders made, and confirm git worktree list shows
   none left. The house release is a separate step and needs the owner's yes.

Report at the end: every package as done, blocked (why) or dropped (why), the numbers, and what the guard now enforces.
```
