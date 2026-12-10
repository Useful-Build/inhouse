# Plan: the Speed milestone

Status: **approved by Wasim on 2026-12-10.** Written 2026-12-10 against `main` at `3c0dcad1f`. Fable's milestone review
(`ACCEPT with fixes`, 2026-12-10) is applied in this text. Tracker: [tracker.md](tracker.md).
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

**The target:** first visible words within about 1 s of the model's own start on a follow-up. The model needs about
1.1 s to start (measured), so that is about 2 s in all, against about 6 to 10 s today (estimated). A live status line
shows a real state within half a second.

## 2. Decisions for the owner

Already decided on 2026-12-10, and built into this plan: prompt cache at 1 hour, a Thinking badge instead of thinking
text, cost is not the constraint for warmth, and balance instead of lock-down.

**All of D1 to D5 were answered on 2026-12-10.** The answers are in [tracker.md](tracker.md). The text below is what
was asked, updated where the milestone review narrowed a trade-off.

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
| Y3 | The audit record of every tool call | A call that can propose a write still waits for the server to store its record, as today. For every other call, the record is taken by the trusted part of the container at once and sent in the background. All records are sent before the turn is released, on every way a turn can end. If sending fails, the turn fails. | If the container crashes mid-turn, the last few records of read-only calls in that turn can be lost. Connected tool calls are still recorded by the server on their own path. | 0.05 to 0.2 s per tool call that can't propose a write |
| Y4 | The "is this tool still listed" check and the acting person lookup before each connected tool call | Both are read once per turn (kept at most 5 minutes), not once per call. | A tool or connection turned off mid-turn can still be called for up to 5 minutes or until the turn ends. Approvals for writes are unchanged. | 0.1 to 0.3 s per connected tool call |
| Y5 | One fresh process per message | The chat's process stays alive for 5 minutes after an answer and takes the next message. The secret run token still changes every message. A changed setting, model or tool set starts a fresh process. | State inside the process lives on between messages of the same chat and person. The chat's history and files already do. | 1 to 4 s on follow-up messages (P0 decides if it is worth building) |

Recommendation: yes to all five. None of them touches secrets, brand isolation, the spend cap, private network access or
approvals for writes.

### D3. Lane 4 items and the ledger: one yes with the plan

`REVIEW.md` says a PR into a fleet with a Lane 4 or ledger item keeps its own reviews and your recorded yes. You asked for
one batch at the end. Both can hold: **approve the Lane 4 list and the ledger in section 9 with this plan** (a standing
yes, as tracing had on 2026-12-08). Then no package stops to ask, the final batch on the finished fleet confirms the same
list, and nothing in `REVIEW.md` has to change. Those few PRs still get one review each (section 9).

Answered: yes, as a standing yes with a time window (see the tracker). The build is longer than the window. When it
closes, the orchestrator batches the open Lane 4 PRs and asks again, while other packages carry on.

### D4. Paid measuring runs

The baseline and the after-run on house use real model calls. Estimated cost: under $10 each on Sonnet 5.5 medium.
Recommendation: approve a cap of $25 for the whole milestone.

Nothing automated can sign in to house, so house runs are driven by hand-like QA in the browser (the `live-qa` skill).
The fleet's code can't run on house before it is merged and released, so the house after-run comes after the house
release.

### D5. The look of the Thinking badge

Today's "Thinking…" is fixed text. It shows the same during queueing, container start, setup and real thinking
(`app/src/screens/chat/status.ts:9-18`). The new badge shows the real state: starting, thinking, using a tool, writing.
P2 shows you 2 or 3 small mockups before it is built (the design bar rule).

Three mockups were shown on 2026-12-10. **Picked: option A, "Quiet line"** ([badge-a.html](badge-a.html)), with one
change. The status line stays where it is today, under the newest item and never inside a bubble. Its mark animates
differently for each state (Starting, Thinking, a tool with its logo and plain name, Writing). **Neutral mark, tool logos keep their own
colours:** only the animated mark changes, to the muted grey of the three Starting dots in the mockup, in light and
dark, in every state (the mockup file still shows a tint on it, the build does not). A connected tool's own small logo
keeps its real brand colours. Everything else in A stays as shown. The line goes when the first words land. A quiet "· 20s" appears only after about 15 seconds of waiting (the orchestrator's addition, kept unless you
object).

## 3. Targets

"Today" for chat comes from house traces (measured, section 6) plus estimates where the browser was not measured.
Navigation has no measurement yet. P1 measures it, and these targets are then restated as a share of the real baseline.

First words can never beat the model's own start, and the model's slow end is slow (4.03 s at p95 on Sonnet,
measured). So the first-words targets are **our overhead on top of the model's time to first token in the same runs**.
They are the pass marks on the sandbox, where the scripted model answers at once.

| Scenario | Today | Target p50 | Target p95 | Share of today | Hard floor |
|---|---|---|---|---|---|
| Send to a real badge state | no real state (fixed text) | 0.5 s | 1.0 s | new | one round trip, about 0.1 s |
| Warm send, follow-up within 5 min: first words | 6 to 10 s (estimated), of which about 5 to 9 s is ours | model start plus 0.9 s (about 2.0 s on Sonnet) | model start plus 1.5 s | about 20 to 33% | the model's start, 1.07 s p50 on Sonnet (measured), plus network |
| Warm send, new chat or after a pause: first words | 6 to 10 s (estimated) | model start plus 1.4 s (about 2.5 s) | model start plus 2.0 s | about 25 to 40% | as above |
| First send after idle: first words | 60 to 70 s (cold start 56 to 60 s measured on sandbox, plus the above) | model start plus 1.4 s | model start plus 2.0 s | about 4% | as above |
| One-call turn: send to last word | about 9 to 10 s (measured: 7.8 s overhead plus the call) | the model call plus 1.4 s (about 4 s) | the model call plus 2.5 s | about 40% | the model call itself, 2.6 s p50 on Sonnet (measured) |
| All turns on the house mix: send to done | 16.2 s p50, 124.8 s p95 (measured) | not a pass mark | not a pass mark | reported from the same query 7 days after the release | the model calls and the tools' own time |
| Our overhead per tool call | unknown (spans are 0 ms, #1154) | 0.15 s built-in, 0.3 s connected | 0.5 s | set after P0 | near 0 |
| Open a chat: history painted | not measured, 0.5 to 1.5 s (estimated) | 0.3 s (0.1 s when prefetched) | 0.8 s | set after P1 | one read, about 0.1 s |
| Switch to a chat seen in this tab | not measured | 0.1 s | 0.3 s | set after P1 | a frame |
| Open a 500-message chat and load every earlier page | not measured | 1.0 s to open, no task over 200 ms while scrolling | 2.0 s | set after P1 | about 0.3 s |
| First load, empty cache: usable | not measured | 2.0 s | 4.0 s | set after P1 | bundle download and one read |
| Repeat load: usable | not measured | 1.0 s | 2.0 s | set after P1 | one read |
| Page navigation inside the app | not measured | 0.2 s | 0.5 s | set after P1 | a frame |

The floor for first words is the model's own start time. We measure it two ways: the time to first token in our own
traces, and the same prompts typed into Claude itself. The expected house mix after the work is about 9 s at p50
(estimated). It is reported, not gated, because it moves with what people ask.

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
| #1322 stream words | Confirmed. The biggest cause. | `app/runner/src/session/core.ts:116` asks for partial messages. `core.ts:581` drops every one: `if (m.type === 'stream_event') continue`. `app/server/do/brand-agent/map-events.ts:1-4` maps whole blocks only. `app/runner/src/server/pusher.ts:20-22` waits up to 250 ms per batch, one batch in flight. `app/src/screens/chat/reveal.ts:7-10` then fakes a 1 s reveal. | P2 |
| #1323 checks before each model call | Confirmed. The token count question is settled below. | `app/server/egress/index.ts:139` token check. `app/server/egress/model.ts:67` settings read from D1, `:124` token count upstream, `:182` room, `:148` admit, `:152` confirm. Four calls to the brand's Durable Object, one D1 read and often one upstream call, before the model call is sent. | P6 |
| #1324 tool calls | Confirmed | `app/runner/src/guards/audit.ts:107-131` blocks each tool until the server has the audit record (`app/runner/src/server/app.ts:296-320`, 10 s limit). `app/server/egress/hub.ts:318` reads the acting person, `:386` lists the tool again, `:400` checks arguments, `:444` calls. | P7 |
| #1325 one session per turn | Confirmed | `core.ts:1-14` "One session process runs one run". `app.ts:223` picks a user, `:337` writes skills, `:347` spawns. `core.ts:512` restores files, `:561` starts the SDK, `:566` waits for every tool server. `app/runner/src/session/env.ts:52-53` makes tool connections block the start, up to 15 s. | P11, P12 |
| #1326 first load | Confirmed | `app/src/agent/http/client-reads.ts:201-203` waits for "me" and settings, then starts about 14 lists. `app/public/_headers:43-44` makes the browser re-check every font on every load. | P8 |
| #1327 chat open and switch | Confirmed, with one limit | `app/server/api/chats.ts:107-120` makes five reads in a row. The runs read must stay before the history read (the comment there explains the race). The others can run side by side. `app/src/state/store-history.ts:19-27` has no prefetch. `app/src/agent/http/client.ts:117` makes a new chat's first send wait for the chat's save. | P9 |
| #1328 long chats | **Corrected** | History is already paged 50 at a time (`app/server/api/chats.ts:21,113-122`, `app/src/state/store-history.ts:1-2`), so a long chat doesn't load whole. But `app/src/index.css:552-555` turns `content-visibility` off for chat rows, so every loaded row is laid out and painted, and they add up as earlier pages load. | P10 |
| #1329 CI budgets | Confirmed, with a limit on where | `VERIFY.md` §2 bans wall-clock checks in normal tests. `test-build` is within about 1 minute of its 25-minute limit (#800). The sandbox can be used only through its own dispatch workflow (`app/scripts/sandbox/workflows.test.mjs:8-12`). So the timed guard is a spec dispatched there on demand, and the per-PR guard counts calls instead of time. | P14 |

### 5.2 The four questions the plan had to settle

The milestone review found the cited lines right to within a few lines.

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
- **#1291 is fixed on `main`.** The trace export runs after the lease is released (`app/server/egress/model.ts:304-314`,
  confirmed by the milestone review). P6 closes the issue with the timing record's number.
- **The fleet rule and the one-batch wish differ** for Lane 4 PRs. See D3 and section 9.3.
- The audit said T3 Code prefetches a chat 150 ms after hover. I could not find that at the cloned tag. What is there:
  it keeps live detail for sidebar rows near the viewport (`Sidebar.logic.ts:98-112`).

### 5.4 The eight added issues

| Issue | Verdict | Where it goes |
|---|---|---|
| #1291 trace export before lease release | Already fixed on `main` (above) | P6 closes it with the number |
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
| S7 | Open a 500-message chat, then load every earlier page by scrolling up | No |
| S8 | First load, empty cache | No (Lighthouse could, but not signed in) |
| S9 | Repeat load | No |
| S10 | Page navigation (Chat to Routines to Settings and back) | No |

**Metrics.** For S1 to S4: send to real badge state, send to first visible words, send to last word, each phase from
the timing record (P0), and our overhead per tool call. For S5 to S10: click to painted, and the longest main-thread task.

**Runs.** On the sandbox: 20 per scenario, 5 for S1 (each needs a real idle wait). On house: 10 for S2 to S10, 3 for
S1. Report p50, p95 and the worst run. With these counts the p95 is close to the worst run, so both are shown.

**Deployments.**

1. A sandbox test deploy with the scripted model. Free. It isolates our own overhead, because the model answers at
   once. The bench is a spec, `app/e2e/real/speed-bench.spec.ts`, dispatched with
   `gh workflow run sandbox-test-deploy -f pr=<N> -f sha=<full-sha> -f only="real/speed-bench.spec.ts"`. That workflow runs
   only from `main`, for an open PR, so the baseline is taken on P1's PR at its head. This is also where the guard runs.
2. House, with Sonnet 5.5 medium (the standing test model). Real model time. Paid, under D4's cap. Nothing automated
   can sign in to house (`VERIFY.md` §5), so these runs are driven by the `live-qa` skill in Aside. House has no `ih:`
   marks until the fleet is released, so the house **before** numbers are timed from the recording's frames, beside the
   trace numbers in 6.1. The house **after** numbers are taken after the house release, from the `ih:` marks and from
   the recording the same way, so before and after compare like with like.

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

- Each package keeps the fleet green on its own. The orchestrator merges a parallel set's green PRs back to back and
  waits for the push run on the last merge (waiting after each of about 18 merges would cost hours). On red, it
  reverts the newest merge first. A red fleet is fixed before anything else merges.
- Packages that touch the same files are sequenced (section 8.1). P0 lands first, so every later package quotes its
  number from the timing record on the fleet.
- **Current with `main`:** at the start of each wave and before the final PR, the orchestrator opens a PR that merges
  `main` into `fleet/speed` (a merge commit, never a rebase). Builders branch from the fresh fleet.
- **Rollback of one package.** Each risky package ships behind one switch in a single module (`app/server/speed-switches.ts`,
  created by P0 with every switch and the runner env names), default on. If the final review rejects a package, a one-line PR turns its
  switch off, the fleet review re-checks that delta, and the rest ships. The code is removed in a follow-up. Packages
  without a switch (P0, P1, P5b, P8, P13, P14) are small and independent, so `git revert -m 1 <merge commit>` on a
  branch into the fleet removes them cleanly.

**The final gate, once.** Full CI on the PR into `main`. The fleet review (two reviewers, up to three rounds). Fable's
milestone review. The after-benchmark against the baseline (section 10): before the merge that is the sandbox half.
Live QA with the `live-qa` skill on the final commit's preview. The ship reel. Then one message to the owner with the
reel, the numbers, and the Lane 4 and ledger list for his recorded yes. The house after-run is taken after the house
release and added to the write-up.

## 8. Work packages

One builder owns one package. Every package: branch from the fresh fleet, one PR into `fleet/speed`, light checks on the
laptop through `light-lock.sh`, everything heavy in CI, the area's `docs/features/` file updated, and a `Verified:` trailer
on every commit. Every PR body quotes its number before and after from the timing record or the bench, on the sandbox
deploy. "Closes" lists every issue the package closes. Paths are under `app/` unless they start with `.github/` or `docs/`.

### 8.1 Order and what can run side by side

| Wave | Parallel set | Sequenced because of shared files |
|---|---|---|
| 0 | P0, with P1's browser marks beside it | P1's bench spec needs P0's field names. The baseline run needs both. |
| 1 | P2, P3, P4, P5a, P5b, P8, P13 | All after P0 (`core.ts`, `core-start.ts`, `model.ts`). Shared files follow the rules below. |
| 2 | P6, P7, P9, P10 | P9 and P10 after P2 (the stream client and the thread view). P6 owns `egress/index.ts` and `model.ts`. P7 owns `hub.ts` and the audit hook. |
| 3 | P11, then P12 | Both rework `core.ts` and `app.ts`. After P2 and P7. Built only if P0's numbers pass the gate in P11. |
| 4 | P14, then the after-run and the final gate | Budgets come from the numbers reached. |

Rules for shared files:

- **Switches.** P0 creates `server/speed-switches.ts` with every switch and the runner env names. Later packages only read
  it.
- **The BrandAgent's surface.** `server/do/brand-agent/index.ts`, `ports.ts`, `server/egress/deps.ts` and
  `server/do/brand-agent/testing/fake-brand-agent-rpc.ts` are append-only registries. P2, P3 and P6 each add a method. The
  second PR to merge merges the fleet in first.
- **Owners.** P2 doesn't touch `core-start.ts`. P9 owns `store-history.ts`. P10 owns the thread view and `index.css`.
- **Visual baselines.** One PR at a time regenerates them.
- **Wire versions.** Only P0 bumps the runner protocol and only P2 bumps the chat protocol (tracker, contract 6).

The order follows gain for effort. P2 gives the largest felt gain for a medium change. P3 removes a 56 to 60 s wait with
a small change. P4 is a few lines. P11 is the hardest and comes last.

### 8.2 The packages

#### P0. The timing record

- **Closes:** #1318 (first half), #1154 (durations).
- **Files:** `runner/src/session/core.ts`, `runner/src/server/app.ts`, `server/do/brand-agent/core-start.ts`,
  `server/egress/model.ts`, `server/egress/hub.ts`, `server/trace/turn-spans.ts`, `server/do/runner/runner.ts`,
  `shared/protocol/index.ts`, `shared/contract/runs.ts`, new `server/speed-switches.ts`, `docs/runbook-tracing.md`.
- **Design.** No new storage and no product route. Times go on the spans we already send and on the turn's end event.
  - Start chain: one attribute per step on `turn.live` (`inhouse.t.files_ms`, `model_check_ms`, `prompt_ms`, `facts_ms`,
    `actions_ms`, `reserve_ms`, `skills_ms`, `mint_ms`, `place_ms`), using the step names the `beforeStep` test seam has.
  - Container: marks for `user`, `skills_write`, `spawn`, `restore`, `sdk_init`, `mcp_ready`, `first_request`,
    `first_delta`, `first_text`, `result`, `save`, `end`, plus the SDK's own `ttft_ms`, `time_to_request_ms` and
    `duration_api_ms` from the result message. Sent once with the run's last event batch.
  - Model call: `token_ms`, `settings_ms`, `count_ms`, `room_ms`, `admit_ms`, `confirm_ms` and `asked_max_tokens`
    (before the clamp) on `egress.model`.
  - Tool call: real start and end on the tool span (from the tool use and its result in the SDK stream), plus
    `audit_ms`, and on `egress.hub`: `member_ms`, `list_ms`, `call_ms`.
  - **The browser can read it.** Builders can't read the sandbox account's traces. So the `turn.finished` chat event
    carries the timing record (numbers only), and the bench reads it from the page.
  - Cold start: on `runner.boot`, the time until `start` returns and the time until `/protocol` answers. The entrypoint
    writes its own marks (certificate wait, Node start). They are served on a **new versioned runner route**, never
    added to `/protocol` or `/health`: `Health` is a strict object with no version gate (`shared/protocol/index.ts:729`,
    parsed at `runner.ts:309`), so a new field there would break warm-up across versions.
  - **Wire versions.** The runner protocol is strict and accepts the current version and the one before
    (`shared/protocol/index.ts:4-8,16-29`). P0 sets `PROTOCOL_VERSION = 10`, `SPEED_VERSION = 10` and
    `ACCEPTED_VERSIONS = [10, 9]`. No other package bumps it. Every field, event and route this plan adds is gated on
    `SPEED_VERSION` and never sent to a v9 peer. So a release or a rollback always leaves the Worker and the container
    with a shared version.
  - P0 also creates `server/speed-switches.ts` with every switch and the runner env names (tracker, contract 4).
  - Numbers only. No content, no names, no secrets in any attribute.
- **Lane:** 3 (brand agent, egress). No ledger item. The new runner route is inside the container, not a product route.
- **Proof:** unit tests for the record's shape. One sandbox run whose record accounts for at least 90% of the turn's
  length, with the rest reported as `unaccounted_ms` (never spread over the phases to make them add up). A test that a
  v9 peer is sent none of the new fields.
- **Risk:** low. Timing code on a hot path must not await anything. **Rollback:** revert the merge.
- **Depends on:** nothing.

#### P1. Browser marks, the bench and the baseline

- **Closes:** #1318 (second half, with the write-up).
- **Files:** `src/` (marks at send, send acknowledged, first frame, badge state, first words, last word, chat open
  and painted, navigation, shell and ready, all through `performance.mark` with an `ih:` prefix), new
  `e2e/real/speed-bench.spec.ts`.
- **Design.**
  - Marks cost nothing and send nothing.
  - The bench is a spec tagged `@remote`. It runs only when it is named in the workflow's `only` list (the way
    `e2e/api/job-soak.spec.ts:10,35` does) and skips everywhere else. It drives S1 to S10, reads the `ih:` marks and the
    timing record from the page, and prints one JSON line per scenario to the log.
  - **No new workflow.** `sandbox-test-deploy` runs only from `main`, for an open PR, and runs only `api/` and `real/`
    specs (`.github/workflows/sandbox-test-deploy.yml:91-98`). `scripts/sandbox/workflows.test.mjs:8-12` forbids any other
    workflow or job from using the sandbox environment or its secrets. So the bench is dispatched through it:
    `gh workflow run sandbox-test-deploy -f pr=<N> -f sha=<full-sha> -f only="real/speed-bench.spec.ts"`.
  - S1's idle wait polls a real state (the runner reported asleep), never a fixed sleep.
  - The 500-message chat is built by the spec itself.
  - The orchestrator then takes the baseline (section 6.2): the sandbox half from this spec on P1's PR, the house half
    with `live-qa`, and commits the write-up.
- **Lane:** 3 (a new spec under `e2e/`). The house run is a paid run (D4).
- **Proof:** the baseline write-up exists with all ten scenarios, and the targets in section 3 are restated against it.
- **Risk:** low. **Rollback:** revert the merge. **Depends on:** P0 for the phase names.

#### P2. Stream words and the real status line

- **Closes:** #1322, #1023 (the proof spec is made stable first). References #1253, #1129.
- **Files:** `runner/src/session/core.ts`, `runner/src/server/pusher.ts`, `runner/src/server/app.ts`,
  `runner/src/server/run-stream.ts`, `runner/src/server/session-host.ts`, `shared/protocol/index.ts`,
  `shared/contract/runs.ts`, `server/egress/events.ts`, `server/do/brand-agent/sockets.ts`,
  `server/do/brand-agent/map-events.ts`, `src/agent/http/stream/`, `src/screens/chat/Parts.tsx`, `reveal.ts`, `status.ts`,
  the markdown renderer's live mode, `test/scripted-model/` (a scenario that sends one block in many deltas, since
  `test/scripted-model/index.ts:244` sends a whole block in one), the demo's sample stream.
- **Design.**
  - **Frames** (tracker, contract 3): `{ kind: 'text', turnId, block, offset, text }` and
    `{ kind: 'state', turnId, state }` with `starting`, `thinking` (the first thinking delta, or an open model call with
    no text yet) and `writing`. Thinking text is never sent (owner's decision). Only deltas with a null
    `parent_tool_use_id` are forwarded, so subagents send none (also an SDK limit, from docs). Their step labels show as
    today.
  - **Pusher.** A second lane for live frames: batches of at most 50 ms and at most 16 KiB, newest joined together when
    one is in flight. When no socket follows the run, the root pauses live sends for 2 s.
  - **Egress.** Live batches come on the events path with a `live` flag. The egress checks the run token and
    broadcasts in one call to the brand's Durable Object. No storage write, no sequence number, no link check.
  - **A slow step that guards nothing.** `server/egress/events.ts:29-34` awaits a runner touch before every ack, with one
    batch in flight. Touch at most once a minute per runner, and never await it before the ack.
  - **Durable Object.** Live frames go only to sockets that follow that run live, after the same authority check as a
    stored frame (`stands`, `sockets.ts:156`). They are never stored. A client that reconnects gets the stored block as
    today.
  - **Chat protocol.** P2 sets `CHAT_PROTOCOL_VERSION = 2` (`shared/contract/runs.ts:22`), keeps 1 accepted, and sends
    live frames only to v2 sockets.
  - **Browser.** Live text renders in a "live" mode: links are plain text, `#/` links included (`markdown/policy.ts:47`),
    images are not loaded, embeds are not rendered. An offset that isn't the end of what the browser holds drops that
    block's live text. Live text is dropped at its stored part, at any later stored event of the turn, or at the turn's
    end. The 1 s fake reveal runs only for blocks that had no live text.
  - **The status line (D5, option A "Quiet line").** It stays where it is today: under the newest item, never inside a
    bubble. Its mark animates differently per state: Starting, Thinking, a tool with its logo and plain name, Writing.
    **Neutral mark, tool logos keep their own colours.** Only the animated shimmer mark changes from the mockup: it is
    one neutral colour in every state, the foreground-muted token, the same muted grey as the three Starting dots in
    [badge-a.html](badge-a.html), in light and dark. No brand, purple or blue tint on the Thinking mark, the tool-state
    mark or the Writing stroke. The connected tool's own small logo in the tool state (Shopify, Klaviyo and so on) stays
    in its real brand colours, exactly as in mockup A. Everything else in A stays as shown. The line goes when the
    first words land. A quiet "· 20s" appears
    only after about 15 seconds of waiting. Until the first state frame it shows Starting, set by the server's
    acknowledgement of the send, never by a timer.
  - **The end of the turn.** The end event no longer waits for the title (`runner/src/session/core.ts:604`). The title
    arrives on its own when it is ready.
  - Demo parity: the demo's sample data streams the same way.
- **Needs the owner's yes:** Y1 (given).
- **Lane:** 3. No ledger item. **Switch:** `STREAM_LIVE`.
- **Proof:** `first-words` within 0.3 s of the container's `first_delta` on the sandbox (P2 doesn't remove start time,
  later packages do). E2E with the multi-delta scenario: text grows while the turn is open, no anchor or image element
  exists inside live text, the final text equals the stored block. A property test: any split of a block into deltas
  renders the same final text. A v1 socket gets no live frame.
- **Checked by the milestone review:** live text already gets no link hosts (`Parts.tsx:97-98`), raw HTML shows as text,
  blocked images are text-only (`markdown/renderer.tsx:57-62`), diagrams draw in a sandboxed frame with
  `connect-src 'none'` (`public/_headers:19,36`).
- **Risk:** medium. Flicker when the block replaces live text, scroll following (#1253), reconnects mid-stream.
- **Rollback:** switch off. **Depends on:** P0.

#### P3. Keep the container warm

- **Closes:** #1319. References #1242.
- **Files:** `server/do/runner/runner.ts`, the runner pool, the `/api/me` handler (a non-blocking call), the product
  Worker's vars, the BrandAgent surface files (section 8.1).
- **Design.** A setting `RUNNER_KEEP_WARM` (`always`, `on-open`, `off`).
  - On `always`, the first Runner keeps a 5-minute alarm. Each time: if a drain is on, do nothing. If the container
    runs, re-arm the inactivity limit as `touch()` does (`runner.ts:177-181`). If it doesn't, start it through `#up()`.
  - **Never `warm()` or the pool's `warmup()`.** `warm()` on a running container doesn't re-arm the limit: it resets the
    negotiated version and asks `/protocol` again (`runner.ts:284-298`). The pool's `warmup()` clears a drain and warms
    two runners (`pool.ts:487-520`).
  - App open makes the same call without waiting for it, on `always` and `on-open` only.
  - The inactivity limit stays 10 minutes for the second runner.
  - The package also runs the cold-start probe five times on the sandbox and reports the split (platform, our
    entrypoint, our server).
- **Lane:** 4 (a money step: about $81 a month per brand, from docs, and a Worker config value). **Switch:** the setting.
- **Proof:** over 30 idle minutes on the sandbox: no `container_started` line, no reported exit, and the first send's
  `runner.boot` span under 100 ms. (Every `#up()` opens a `runner.boot` span, `runner.ts:348-349`, so "no span" can never
  pass.) A test: the alarm does nothing during a drain. The split is in the PR.
- **Risk:** low. Cost if left on for unused brands. **Rollback:** set `off`. **Depends on:** P0.

#### P4. Prompt cache for 1 hour

- **Closes:** #1321.
- **Files:** `runner/src/session/env.ts`, its test, `docs/features/`.
- **Design.** Set `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h` (from docs, Claude Code
  2.1.242 or later, we pin 2.1.328). Check that nothing in the system prompt changes between turns of a chat, since any
  change there voids the cache. Pricing is ready: 1-hour writes cost 2 times the input price against 1.25 times, reads
  0.1 times (from docs). Holds and turn ceilings already assume the 1-hour rate.
- **Lane:** 2. **Switch:** the env value.
- **Proof.** A real-model proof isn't possible before the merge. Free proof on the sandbox: the main call is priced at
  the 1-hour rate (`server/model/request.ts:169`). The paid pair (two turns 10 minutes apart, the second reports cache
  reads, the first 1-hour writes) runs on house after the release, inside D4. Cost per turn before and after goes in
  the after write-up.
- **Risk:** low. Slightly higher cost on turns that are never followed up. **Rollback:** remove the value.

#### P5a. Start the turn in parallel

- **Closes:** #1320.
- **Files:** `server/do/brand-agent/core-start.ts`, `server/api/runs.ts`, their tests.
- **Design.**
  - Start the six reads together (files, model check, prompt, facts, actions, skills) and wait for all. Then judge them
    in today's order, so two failures give today's outcome.
  - The prompt's word on acting still wins over `actionsOn` (`core-start.ts:334-342`).
  - `retryPlacement` (`core-start.ts:611-615`) still reads skills itself.
  - Re-check the fence once after the join, then reserve, mint and place in a row as today (money and the token stay
    ordered).
  - In `runs.ts`, read the chat's owner and the turn settings together.
- **Lane:** 3. No ledger item. **Switch:** `START_PARALLEL`.
- **Proof:** the sum of the six step times becomes their maximum in the timing record. Tests that gate at `model` or
  `prompt` (`gate.test.ts:427`, `core.test.ts:178,193`) may have to move their gate: the PR lists each one and why.
  A property test: any order of completion gives the same placed run or the same refusal as today's order.
- **Risk:** medium. The fence logic is subtle. **Rollback:** switch off. **Depends on:** P0.

#### P5b. Cheaper prompt reads

- **Closes:** #1270, #519.
- **Files:** `server/prompt/connected.ts`, `server/db/tool-connections.ts`, a new migration, `ops/tables/`,
  `hub/packs/ecommerce-shopify/write/core.ts`.
- **Design.**
  - #1270: keep the connection's owner in our own table so the prompt needs no hub list call.
  - **The copy must fail closed.** Today `tool_connections` is "never an input to a decision"
    (`server/migrations/0800_tool_connections.sql:4-7`), and only the hub knows the owner
    (`server/prompt/connected.ts:222-236`), so SQL can't backfill it. A null owner would read as "everyone's" until a
    sync runs, and a personal connection would be named in other people's prompts.
  - So: two columns, `owner` (nullable) and `owner_known INTEGER NOT NULL DEFAULT 0`. No SQL backfill. The sync
    (`server/db/tool-connections.ts`) writes both. The prompt names a connection only when `owner_known = 1` and the owner
    is null or the acting person. An unknown row is left out.
  - #519: remember a failed currency read for a short time so the next turns don't retry it for seconds.
- **Lane:** 3, with a ledger item (the migration, M1). Prompt text does not change, so no eval run is needed. If the
  builder finds the text does change, the PR needs committed eval results.
- **Proof:** `prompt_ms` in the timing record drops by the hub call's time. A differential test: old and new paths give
  the same connection list for the seeded brands, **including a personal connection and an unfilled row**.
- **Risk:** medium (who sees which connection). **Rollback:** revert the merge (the columns stay, unused).

#### P6. One check before each model call

- **Closes:** #1323, and #1291 (already fixed on `main`, closed with the number).
- **Files:** `server/egress/index.ts`, `server/egress/model.ts`, `server/do/brand-agent/gate.ts`, `server/usage/`, the
  BrandAgent surface files, tests.
- **Design.**
  - **One call.** It does the token check, then the room and the admission **through the existing ledger queue**. The
    admission awaits the ledger (`gate.ts:357-433`), so it is not atomic and its ordering rules stay as they are.
  - **The confirm is merged in.** Today an unconfirmed grant is freed at 0 when the caller is gone (`model.ts:149`).
    With the confirm merged, the egress releases `unsent` when the caller is gone on return. Accepted: an answer lost
    in transit is booked at its worst case after 60 s (over, never under).
  - **Settings (Y2).** The call returns the model switches and `t:websearch` only, fixed at the turn's start. The cap
    stays read live by the ledger.
  - **When the upstream count is skipped.** Only when a byte-bound worst case is granted. The count runs first when
    `mustCount` is set, when the byte bound is over `INPUT_BOUND` (650,000, `server/model/request.ts:25`; the bound is
    1 token per JSON byte, `request.ts:186-190`, so a 650 KB request is only about 170k real tokens), or when the
    byte-bound worst case is over a quarter of the room (so loose holds can't starve other turns near the cap).
  - **Nothing bad happens on the loose bound.** If the gate can't grant a byte-bound worst case it answers `count`.
    Nothing waits, clamps, refuses or fences on the loose bound (`gate.ts:169-178,521-533` would do all of these today
    if fed it). Only the counted worst case may.
  - For a `mustCount` request the token is checked before the count goes upstream.
  - Log `egress_model_over_bound` when real input passes the held input.
- **Needs the owner's yes:** Y2 (given).
- **Lane:** 3 (egress, usage). The spend cap's path. **Switch:** `ADMIT_ONE_CALL`.
- **Proof:** the hops before a model call drop to one in the timing record. The share of calls that count drops from
  about 100% of Sonnet, Opus and Fable calls to near 0 away from the cap. Tests: a 700 KB request with ample room is
  sent, a refused byte-bound extend never fences, and with any mix of parallel calls admitted holds never exceed the
  room. The ledger's existing property tests pass unchanged.
- **Checked by the milestone review:** a cut call is priced at the larger of its hold and its tally (`model.ts:289`), and
  the byte bound is the larger hold, so the cap isn't passed.
- **Risk:** high (money). **Rollback:** switch off. **Depends on:** P0.

#### P7. Faster tool calls

- **Closes:** #1324.
- **Files:** `runner/src/guards/audit.ts`, `runner/src/server/app.ts` (the audit sender), `server/egress/hub.ts`,
  `server/do/brand-agent/core-shared.ts`, `server/do/brand-agent/invocations.ts` (the predicate moves to `shared/`), tests.
- **Design.**
  - **Calls that can propose a write still wait (Y3).** The server admits a write only against an unused
    `tool_invocations` row that the audit post wrote (`server/do/brand-agent/invocations.ts:1-13,113-127`; callers
    `server/egress/actions.ts:511,699`, `script-proposals.ts:81`, `mcp/tools/notifications/deps.ts:63`). So for a call
    where `proposesWrite` is true (`mcp__actions__*`, `approval_request`, `notification_send`, `code_run`), the hook
    waits for the server's 204 as today. The predicate moves to `shared/` so the runner and the server use one copy.
  - **Every other call:** the hook hands the record to the root process and continues once the root has it. The root
    sends records in order in the background.
  - **No record is lost on any normal end.** Today `audit` is in `FIRST_ROUTES` (`core-shared.ts:58`), closed at the
    terminal event (`core-ingest.ts:351`) and at a fence (`core-state.ts:394`), and the root drops the token in `end()`
    (`runner/src/server/app.ts:298,325-328`). So: the `audit` route moves to `LAST_ROUTES` (it closes at `released`). The
    root flushes the audit queue before it drops the token and before `released`, on every end path (done, failed,
    interrupted, stopped, fenced, timed out). A failed flush turns `finished` into `failed`.
  - **Hub (Y4).** The tool listing's entry (trust and account included) and the acting person are kept in a map in the
    egress isolate, keyed by turn id and tool name, for the turn or 5 minutes, whichever ends first. The argument check
    and the approval path for writes run on every call as today.
- **Needs the owner's yes:** Y3, Y4 (given).
- **Lane:** 4 (`runner/src/guards/`). **Switch:** `AUDIT_BACKGROUND`, `HUB_TURN_CACHE`.
- **Proof:** our overhead per tool call in S4 meets section 3. Tests: a write proposal made right after its tool call
  is admitted every time, an interrupted turn and a fenced turn each hold a record for every tool call that started, a
  failed flush fails the turn, a write still asks for approval on every call.
- **Risk:** high (the audit record, write admission). **Rollback:** switches off. **Depends on:** P0.

#### P8. First load

- **Closes:** #1326.
- **Files:** `src/agent/http/client-reads.ts`, the app shell, `public/_headers` (in its own small PR).
- **Design.** Start "me", settings and the lists together. Paint the shell and the chat list as soon as their own data
  is there, not when everything is. A failed "me" still shows only that state (signed out, or not on the team), and the
  other reads' failures are dropped, as `client-reads.ts:223-226` does today by reading nothing else. Fonts: cache for a
  week with background re-check, since their names carry no hash. The bundle budget (296 KiB) stays.
- **Lane:** 2, and 4 for the `_headers` PR.
- **Proof:** S8 and S9 meet section 3 on the sandbox. E2E: the chat list is usable before the last list read returns,
  and a signed-out load shows only the sign-in state.
- **Risk:** low. **Rollback:** revert the merges.

#### P9. Open and switch chats

- **Closes:** #1327, #1134. Takes the timer and double-read parts of #1254 (it stays open for the rest).
- **Files:** `server/api/chats.ts`, `src/state/store-history.ts` (P9 owns it), the sidebar, `src/agent/http/client.ts`,
  `src/agent/http/stream/socket.ts`, the routines status view.
- **Design.** Server: read the chat beside the runs, keep runs before history, then read saved files and question cards
  together. Browser: prefetch a chat's newest history page when the pointer rests on its row or the row gets focus, at
  most 3 at a time, and keep the last 10 opened chats in memory for the tab. Nothing is written to disk in the browser
  (chats are private). A new chat's first send shows at once and no longer waits for the save in the UI. Coalesce repeat
  re-reads of an open chat and fix the heartbeat (#1134). Replace the leftover poll timers named in #1254.
- **Lane:** 2. If the builder finds Smart Placement would help, that is a Lane 4 config change and needs its own number
  first.
- **Proof:** S5 and S6 meet section 3. E2E: a chat opened after a hover paints without a network wait.
- **Risk:** medium. Stale history after a prefetch. The live socket stays the source of truth. **Rollback:** revert.
- **Depends on:** P2 (same stream client).

#### P10. Long chats

- **Closes:** #1328, #1003 (the proof spec is made stable first). References #1253, closes it if its acceptance is met.
- **Files:** the thread view and scroller in `src/screens/chat/`, `src/index.css` (P10 owns both).
- **Design.** History is already paged 50 at a time (`server/api/chats.ts:21,113-122`, `src/state/store-history.ts:1-2`).
  So **measure S7 first**: open the chat, then load every earlier page. Build only what the number shows is slow:
  earlier pages loading on scroll-up with the position kept, and far turns unmounted once more than about 100 are
  loaded. No new dependency. Browser find covers what is mounted. The builder notes that limit in the feature doc.
- **Lane:** 2.
- **Proof:** S7 meets section 3. No main-thread task over 200 ms while scrolling the 500-message chat with every page
  loaded.
- **Risk:** medium. Scroll jumps when turns mount and unmount. **Rollback:** revert. **Depends on:** P2.

#### P11. Keep the session alive between messages

- **Closes:** #1325 (first half). References #1245.
- **Gate:** build it only if P0 shows that `spawn` to `first_request` costs 1.0 s or more at p50 on warm follow-ups. If
  not, drop it and write the number in the tracker.
- **Files:** `runner/src/session/core.ts`, `runner/src/server/app.ts`, `session-host.ts`, `runner/src/guards/` (users and
  options), `runner/src/proxy/`, tests, a decision record for the new lifetime.
- **Design.**
  - After a clean `result`, the session process waits up to 5 minutes for the chat's next message. The SDK runs in
    streaming input mode (one long `query()` fed by a generator).
  - **Identical launch.** The root takes the kept process only if the new turn's launch is identical: model, effort,
    system prompt, web settings, actions, agents, skills, output format, file limits, connections. **And** the start's
    `expect` checkpoint (`core-start.ts:398-400`) equals the one this process reported at its last turn's end
    (`live.checkpoint`), on the same session id. A chat's turns can land on either runner (`server/do/runner/pool.ts:6`)
    or be requeued, so without this a kept process could answer from stale history. Any other start, a requeued turn
    included, ends the kept process and starts fresh, as today.
  - **Between turns** the run is released as today and the process's user maps to no token (`pickToken`), so the proxy
    refuses every call. Anything the idle process sends or asks ends it. Each kept turn still runs the file restore, the
    tool-server check and the end step. `/health` `live` doesn't count kept processes.
  - The run token still changes every turn. The root swaps it for that process's user. The old token dies at turn end
    as today. (The milestone review found the swap sound: one run per uid, `runner/src/server/app.ts:117-120,240`.)
  - Not kept: a turn that ended in an error, a pause for approval or a question, a deploy drain.
  - At most 8 kept processes per container, oldest dropped first, and a kept process never blocks a new run's slot
    (about 190 to 260 MB each, measured in the first spike and from docs).
  - Per-turn limits (`maxTurns`, the budget) must stay per turn. The builder confirms from the SDK docs how to do that
    with one long query, and reports back before building if it can't be done.
- **Needs the owner's yes:** Y5 (given).
- **Lane:** 4 (guards, proxy, a decision record). **Switch:** `SESSION_KEEP` (runner env).
- **Proof:** S3 first words meet section 3. Tests: a changed setting starts a fresh process, a start whose checkpoint
  differs starts a fresh process, the old token is refused after the turn, an idle kept process's call is refused and
  ends it, a kept process can't read another chat's files, the cap holds under 30 parallel chats.
- **Risk:** high. **Rollback:** switch off. **Depends on:** P0, P2, P7.

#### P12. Start ahead on open and typing

- **Closes:** #1325 (second half).
- **Gate:** as P11, measured on S2 after P11. A spare has no token, so the proxy refuses its calls
  (`runner/src/proxy/server.ts:140-141`) and its tool servers can't connect ahead (`runner/src/session/env.ts:52-53`). So
  if `mcp_ready` is most of the gap, starting ahead saves little: report that before building.
- **Files:** as P11, plus a `prepare` signal from the browser (on the existing socket, or one new route).
- **Design.** When a person opens a chat or starts typing, the root starts the session ahead with the SDK's `startup()`
  and the chat's last launch. The turn takes it only if its own launch is identical. A spare can't reach the model,
  tools or files. Its tool servers connect when the turn's token is set. Unused spares end after 60 s. At most 2 spares
  per container. The `prepare` signal carries no content, is allowed only for the chat's owner, is sent only by a v2
  client, never starts a container, and is taken once a minute per chat.
- **As built (decision 0036, the orchestrator's A plus D on the standing yes of 2026-12-10).** New chats only: the
  browser makes the chat id when the new-chat page opens and says `prepare` on page open and on the first key typed. The
  Worker accepts an id with no chat yet or the caller's own chat with no turns, holds it for that person for 60 s once a
  container started its spare, and takes one signal per 30 s per person (a repeat on the same launch refreshes the
  unused spare's 60 s). A spare never displaces a kept process, and one chat never has both. P11's idle
  limit went from 5 to 15 minutes in the same PR (decision 0035 updated).
- **Lane:** 4, with a ledger item (R1). **Switch:** `SESSION_PRESTART`.
- **Proof:** S2 first words meet section 3. Tests: a spare with a different launch is never used, a spare's call
  before its turn is refused, a non-owner's signal is refused, a signal with no running container starts none.
- **Risk:** medium. **Rollback:** switch off. **Depends on:** P11.

#### P13. Background passes

- **Closes:** #1112, #746.
- **Files:** `server/do/brand-agent/scheduler.ts`, `server/outbox/store.ts`, tests.
- **Design.** #1112: the scheduler runs one handler at a time by design (`scheduler.ts:1-10`), and that stays. Move the
  slow write's wait out of the pass, or order turn-watch and flush first, so they aren't stuck behind it. No write is
  sent twice. #746: read card facts once per collection, not once per write. Both follow their issues.
- **Lane:** 3 (brand agent). No ledger item.
- **Proof:** the issues' own acceptance checks, as tests, plus a test that a write interrupted by the change is not
  sent twice.
- **Risk:** medium (the scheduler). **Rollback:** revert the merge.

#### P14. Benchmark and the regression guard

- **Closes:** #1329.
- **Files:** `e2e/real/speed-bench.spec.ts` (budgets), a budgets file beside it, count tests under `server/` and
  `runner/`, `VERIFY.md` (a line that allows the timed bench spec), `docs/ci.md`. **No new workflow.**
- **Design:** section 10.
- **Lane:** 4 (`VERIFY.md`).
- **Proof:** a PR that puts back a serial read fails the count test. A branch with a 300 ms sleep in the events path
  fails the dispatched bench.
- **Depends on:** everything before it.

## 9. Lane 4 items, the ledger and per-PR reviews

### 9.1 Lane 4 items (on the owner's standing yes, confirmed in one batch at the end)

| # | Item | Package |
|---|---|---|
| L1 | Dropped after the milestone review. No new workflow: the bench runs through the existing sandbox dispatch. | |
| L2 | Always-warm container: about $81 a month per brand, and the `RUNNER_KEEP_WARM` Worker value | P3 |
| L3 | `app/runner/src/guards/audit.ts`: the audit record for calls that can't propose a write is acknowledged by the root and sent in the background (Y3) | P7 |
| L4 | `app/public/_headers`: font caching | P8 |
| L5 | `app/runner/src/guards/` and `app/runner/src/proxy/`: a kept session, the token swapped per turn (Y5) | P11, P12 |
| L6 | `VERIFY.md` (the timed bench spec) and a decision record for the session lifetime | P14, P11 |
| L7 | Paid measuring runs on house through `live-qa`, cap $25 (D4) | P1, P4, P14 |
| L8 | Any change to an existing spec or test that P2, P5a, P9 or P10 needs, each one explained in its PR | P2, P5a, P9, P10 |
| L9 | The house release of the finished milestone | after the final gate |

Not planned: no new workflow, no dependency changes, no Dockerfile changes, no auth changes, no new egress hosts.
Running the bench on every `main` push and nightly would need a change to the sandbox workflow's trust rules. That is
not on this list. P14 writes it up as a follow-up ask.

### 9.2 The Gate ledger

| # | Kind | Item | Package |
|---|---|---|---|
| M1 | Migration | Two columns on `tool_connections`: `owner` (nullable) and `owner_known INTEGER NOT NULL DEFAULT 0`. Additive. No SQL backfill: the sync fills both. Number: the next free one at build time. | P5b |
| R1 | Route | A `prepare` signal for a new chat: a message on the existing signed-in socket (v2 clients only), no new route. It names the chat id the browser made for the new-chat page and the composer's model, nothing the person wrote. Accepted only for an id with no chat yet, or the caller's own chat with no turns yet (never another person's, a deleted one, or an id another person holds); the Worker then asks a running container for a spare, and holds the id for that person for 60 s only when the container started one; while the hold stands, another person's first send naming it is refused as a chat that isn't theirs. The hold makes no chat row. Never starts a container. Taken once per 30 s per person. Rewritten as built (the hold, the refusal of another person's first send, the 30 s count), a deviation from the plan's text approved under the standing yes of 2026-12-10. Decision 0036. | P12 |

No new write operations. No new egress hosts.

### 9.3 Which PRs get a review on their own

**The owner's decision for this fleet (Wasim, 2026-12-10):** "package PRs merge on green checks; only the very tough
ones get one Opus reviewer; the heavy two reviewers and three rounds run once, on the finished fleet". He gave a
standing yes for all lanes with it. This departs from `REVIEW.md` §4, which says a PR into a fleet with a Lane 4 or
ledger item keeps its lane's per-PR reviews. It holds for this fleet only.

| Package | Review on its own PR | Why |
|---|---|---|
| P2 | one fresh-context Opus 5.5 (high) | Text reaches the browser before the link check. The review confirms nothing in live text can be clicked or fetched. |
| P5b | one full Opus 5.5 (high) review, not a line only | The owner copy must fail closed, or a personal connection is named in other people's prompts. Ledger item M1. |
| P6 | one fresh-context Opus 5.5 (high) | The spend cap's path. |
| P7 | one fresh-context Opus 5.5 (high) | The audit record and write admission. A Lane 4 path. |
| P11 | one fresh-context Opus 5.5 (high) and Neon (high) | The process lifetime, the token swap and the guards. Lane 4. |
| P12 | one fresh-context Opus 5.5 (high) | A new signal from the browser (ledger item R1), on top of P11. |
| P3, P8's `_headers` PR, P14 | none | Lane 4 by path or money, small, on the standing yes. Reviewed with the fleet. |
| every other package | none | Reviewed with the fleet. |

**Ledger lines.** Where a ledger item needs two `Gate check: on ledger` lines (P5b, P12), the reviewer posts one. The
orchestrator posts the second after checking the item against section 9.2.

**The recorded yes.** The standing yes replaces a per-PR ask, not the record. On each Lane 4 PR the orchestrator
records it as `REVIEW.md` §3 says: the `wasim-approved` label, then a `wasim-approved: <head SHA>` comment quoting his
message. Only while the tracker's window is open (to about 02:00 UTC on 2026-12-11). After it closes, the orchestrator
batches the open Lane 4 PRs and asks him, while other packages carry on.

## 10. Benchmark and the regression guard

**After-numbers.** When the fleet is complete, the orchestrator runs the same bench as the baseline: same scenarios,
same prompts, same run counts. Before the merge that is the sandbox half, dispatched on the fleet's PR at its final
commit. The house half (the `live-qa` runs and the floor prompts in Claude) is taken after the house release and added
to the same write-up, `app/evals/results/<date>-speed-after.md`: before and after per scenario, the range, the phase
table, the cost per turn before and after (the 1-hour cache), and each of the `evals` skill's seven vetting questions
answered. The fleet's PR body quotes one main number: our overhead on first words on a warm follow-up.

**The guard has two parts.**

1. **Counts, on every PR (no clock).** Unit tests with counting fakes fail when a change adds work to a hot path:
   calls to the brand's Durable Object and D1 reads before a model call, calls per connected tool call, awaited steps in
   a row in the start chain, reads in a row on chat open and on first load, and the rule that a text delta reaches the
   socket without a storage write. These live in the normal `unit` and `runner` jobs and block the merge. The bundle
   budget stays as it is.
2. **Clocks, on the sandbox, on demand.** The bench spec carries two budgets per scenario, a median and a worst run,
   set from the numbers the fleet reached plus headroom (median plus 25%, worst run plus 50%, never below the
   run-to-run spread seen in the after-run). 10 runs per scenario.
   - **What is gated.** The timing record's phases and the in-page marks, not end-to-end time seen from the GitHub
     runner (its network is noise).
   - **When it runs.** Through the sandbox dispatch: on the fleet's final commit, and on later PRs that touch a hot
     path. Runs on every `main` push and nightly need a sandbox workflow change that is not on the Lane 4 list. P14
     writes that up as a follow-up ask.
   - **What is red.** Over budget in two dispatches on the same commit. One slow dispatch is re-dispatched once, since
     a re-run of that workflow is not allowed.
   - It is not in `test-build` (#800) and not a required check on every PR, because it needs a deploy.

Budgets live in one file next to the bench. Loosening one is a Lane 4 change with the reason and the new measured
numbers in the PR. The S1 cold-start scenario runs only when asked for (it needs a real idle wait).

The builder of P14 loads the `perf-regression-guard` and `evals` skills first.

## 11. Builders and reviewers

The standing split: Opus 5.5 for hard packages, Sonnet 5.5 for medium ones, Gemini 4 Neon (medium) for small bounded
ones. Where an Opus builder isn't available (a seat is out), Neon medium or Sonnet 5.5 may stand in. Nothing is reviewed
by the model that built it, except that a fresh-context Opus may review Opus-built work, as `REVIEW.md` §2 allows. If a
stand-in built a package that section 9.3 gives an Opus review, that review still goes to Opus.

| Package | Builder | Review on its own PR | Lane |
|---|---|---|---|
| P0 timing record | Opus 5.5 | none | 3 |
| P1 marks, bench, baseline | Sonnet 5.5, the orchestrator runs the baseline | none | 3 |
| P2 stream and status line | Opus 5.5 | fresh Opus 5.5 high | 3 |
| P3 warm container | Sonnet 5.5 | none (L2 on the standing yes) | 4 |
| P4 1-hour cache | Gemini 4 Neon medium | none | 2 |
| P5a parallel start | Opus 5.5 | none | 3 |
| P5b prompt reads | Sonnet 5.5 | full Opus 5.5 high, with the Gate check line | 3, ledger M1 |
| P6 model-call checks | Opus 5.5 | fresh Opus 5.5 high | 3 |
| P7 tool calls | Opus 5.5 | fresh Opus 5.5 high | 4 |
| P8 first load | Sonnet 5.5 | none (L4 on the standing yes) | 2 and 4 |
| P9 chat open and switch | Sonnet 5.5 | none | 2 |
| P10 long chats | Sonnet 5.5 | none | 2 |
| P11 kept session | Opus 5.5 | fresh Opus 5.5 high and Neon high | 4 |
| P12 start ahead | Opus 5.5 | fresh Opus 5.5 high, with the Gate check line | 4, ledger R1 |
| P13 background passes | Sonnet 5.5 | none | 3 |
| P14 benchmark and guard | Sonnet 5.5 | none (L6 on the standing yes) | 4 |
| The finished fleet | | Opus 5.5 high and Sonnet 5.5 high (Neon may take Sonnet's seat), up to 3 rounds, Fable 5.2 decides round 3. Then Fable's milestone review. | |

Neon-built packages get the extra checks the standing split asks for.

## 12. Ideas not done

- A smaller or split runner image (LibreOffice on demand), if P3 shows the cold start is mostly image fetch (#1242).
- A smaller instance type for the always-warm container, or warmth by the brand's working hours.
- Showing thinking text. Decided against for now.
- Saving chat history in the browser between visits. It would put private chats on disk.
- Smart Placement or D1 read replicas, if the timing record shows D1 round trips dominate a read path.
- Real-user speed numbers from house browsers into a dashboard. The marks from P1 make it possible later.
- Running independent tool calls in parallel inside a turn.
- The timed bench on every `main` push and nightly (needs a sandbox workflow change, see 9.1).

## 13. Sources

Read 2026-12-10: the Agent SDK docs (streaming input, `startup()`, `prewarm()`, stream events, the result message's timing
fields), the Claude Code env var docs (`CLAUDE_CODE_PROMPT_CACHE_TTL`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`), the Claude API
prompt caching docs (1-hour prices and rules), the Cloudflare Containers docs (pricing, instance types, cold starts).
In this repo: `AGENTS.md`, `REVIEW.md`, `VERIFY.md`, `docs/how-we-build.md`, `docs/runbook-tracing.md`,
`docs/decisions/p0-s1-runner.md`, `app/evals/results/2026-12-04-s45-spend-hold.md` and the files cited in section 5.
Fable 5.2's milestone review of this plan (2026-12-10, `ACCEPT with fixes`): must-fix M1 to M10, should-fix 1 to 16 and
three notes, each checked against the code and applied here.

## 14. Orchestrator prompt

Paste this into the orchestrator thread.

```text
You are the orchestrator for the Speed milestone of Inhouse (repo Useful-Build/inhouse).

Read first, in this order: REVIEW.md from main (sections 2, 3, 4 "Fleet reviews" and 7), AGENTS.md, VERIFY.md,
docs/history/2026-12-10-speed/plan.md and tracker.md, and the decision log. The plan is the spec. Do not add features to it.
A change to the plan is a Lane 4 item: stop and ask the owner.

State of play: the owner approved the plan on 2026-12-10 and answered D1 to D5 and Y1 to Y5 (tracker.md). Fable's
milestone review of the plan is done and applied. His standing yes has a time window, written in the tracker.

Before any build:
1. Cut fleet/speed from the current main and record the SHA in tracker.md. Never push to main or to the fleet directly.

How to run it:
- One builder per package, on the model in plan section 11, each in its own worktree cut from the fresh fleet. Pull the
  fleet before every wave so no builder starts stale. Run the parallel sets and the order in plan section 8.1, and
  give every builder its shared-file rules: only P0 creates speed-switches.ts and bumps the runner protocol, only P2
  bumps the chat protocol, the four BrandAgent surface files are append-only (the second PR to merge merges the fleet
  in first), one PR at a time regenerates visual baselines.
- Where an Opus builder isn't available, Neon medium or Sonnet 5.5 may stand in. Nothing is reviewed by the model that
  built it.
- Wave 0 first: P0, then P1. Then take the baseline (plan section 6.2) and commit its write-up under
  app/evals/results/. The sandbox half: dispatch sandbox-test-deploy for P1's PR with
  only="real/speed-bench.spec.ts". The house half: live-qa in Aside, timed from the recording (house has no ih: marks
  yet), inside the D4 cap. Restate the targets in plan section 3 against it. No other package starts before the
  baseline is committed.
- Give each builder: the package text from the plan, the shared contracts in tracker.md, the issue numbers it closes, and
  these rules: one PR into fleet/speed, conventional commits with a Verified: trailer, light checks only on the laptop
  through light-lock.sh, heavy work in CI or on a sandbox test deploy, the area's docs/features file updated, the number
  before and after from the timing record or the bench in the PR body, and "Closes #N" for every issue it closes.
  Builders don't merge, don't spawn agents and don't touch files outside their package.
- Reviews follow the owner's decision in plan section 9.3. A package PR merges into the fleet once ci, pr-gates and gate
  are green, with no reviewer, except P2, P5b, P6, P7, P11 and P12, which get the review named there. Where a ledger
  item needs two "Gate check: on ledger" lines (P5b, P12), the reviewer posts one and you post the second after checking
  the item against plan section 9.2. Anything not on the Lane 4 list or the ledger is a stop: ask the owner.
- Record the standing yes on each Lane 4 PR as REVIEW.md section 3 says: the wasim-approved label, then a
  "wasim-approved: <head SHA>" comment quoting his message. Do this only while the tracker's window is open (to about
  02:00 UTC on 2026-12-11). After it closes, batch the open Lane 4 PRs and ask him, while other packages carry on.
- Merge with merge commits. Merge a parallel set's green PRs back to back and wait for the fleet's push run (the heavy
  suites) on the last merge. On red, revert the newest merge first. A red fleet is fixed before anything else merges.
- At the start of each wave and before the final PR, merge main into fleet/speed through a PR (a merge commit, no
  rebase).
- P11 and P12 have a gate in the plan. Check P0's numbers against it. If the gate fails, drop the package and write
  the number in the tracker.
- Paid runs stay inside the cap the owner gave (D4). Real-model runs use Sonnet 5.5 medium. Fleet code never runs on
  house before the merge and the house release.
- A bug or failing check still stuck after 2 tries and 1 escalation to a stronger model: stop and send the owner a short
  plain report.
- Keep tracker.md current: each PR, its status, its number before and after.

Finishing:
1. Build P14. Open the PR from fleet/speed into main. Full CI must be green.
2. Take the sandbox after-benchmark on that PR's final commit (plan section 10) and commit its write-up.
3. Fleet review: a fresh-context Opus 5.5 (high) and a fresh-context Sonnet 5.5 (high) on the full diff, up to 3 rounds,
   Fable 5.2 decides round 3. Then Fable's milestone review. Reviewers are read-only and hand over ready fixes. The
   package's builder applies them on the fleet. Any later push needs a reviewer's delta check.
4. If the review rejects one package, turn its switch off in a one-line PR (plan section 7), or revert its merge commit
   for the packages without a switch. Do not rebuild the rest.
5. Live QA with the live-qa skill on the final commit's preview: the ten scenarios, plus the demo.
6. Record the ship reel. Send the owner one message: the reel, the before and after table, what was dropped and why, and
   the Lane 4 and ledger list (plan sections 9.1 and 9.2) for his recorded yes. Arm auto-merge only after the
   wasim-approved label, with --match-head-commit.
7. After the merge and the house release (inside his yes, or asked for): take the house after-run with live-qa (the ih:
   marks and the recording), run P4's paid cache pair, and add both to the after write-up. Report the house mix from the
   same trace query 7 days after the release.
8. Remove every worktree and branch you or your builders made, and confirm git worktree list shows none left.

Report at the end: every package as done, blocked (why) or dropped (why), the numbers, and what the guard now enforces.
```
