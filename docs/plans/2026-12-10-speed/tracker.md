# Tracker: the Speed milestone

Plan: [plan.md](plan.md). Status: **approved by Wasim on 2026-12-10 ("you have my approval for the plan").** Integration branch: `fleet/speed` (not cut yet; the
orchestrator records the `main` SHA here when it is). Every package PR targets `fleet/speed` and merges with a merge commit.
Rules: `REVIEW.md` §4 "Fleet reviews" and §7, read from `main`.

## Owner's answers (plan section 2)

| Decision | Answer | Date |
|---|---|---|
| D1 container warmth (recommended: always warm) | yes: always warm | 2026-12-10 |
| D2 Y1 words shown before the link check, inert while streaming | yes | 2026-12-10 |
| D2 Y2 settings fixed per turn | yes | 2026-12-10 |
| D2 Y3 audit record sent in the background | yes | 2026-12-10 |
| D2 Y4 tool listing and acting person read once per turn | yes | 2026-12-10 |
| D2 Y5 session kept alive for 5 minutes | yes | 2026-12-10 |
| D3 standing yes for the Lane 4 list and the ledger (plan 9.1, 9.2) | yes, standing from 01:00 UTC on 2026-12-10, extended by 10 hours to about 02:00 UTC on 2026-12-11, including the merge to `main`, the house release and live QA | 2026-12-10 |
| D4 paid measuring runs, cap $25 | yes, with house runs inside the cap | 2026-12-10 |
| D5 badge look | A, Quiet line, with a neutral mark in all states (Wasim, 2026-12-10). Tool logos keep their own colours. Mockup: [badge-a.html](badge-a.html). | 2026-12-10 |

## Shared contracts (every builder codes against these)

P0 fixes the exact names in code. Later packages use them and don't rename them.

1. **Timing record.** Numbers only. Start chain on `turn.live`: `inhouse.t.<step>_ms` for `files`, `model_check`, `prompt`,
   `facts`, `actions`, `reserve`, `skills`, `mint`, `place`. Container marks: `user`, `skills_write`, `spawn`, `restore`,
   `sdk_init`, `mcp_ready`, `first_request`, `first_delta`, `first_text`, `result`, `save`, `end`. Model call on
   `egress.model`: `token_ms`, `settings_ms`, `count_ms`, `room_ms`, `admit_ms`, `confirm_ms`, `asked_max_tokens`. Tool
   call: real span start and end, `audit_ms`, and on `egress.hub` `member_ms`, `list_ms`, `call_ms`.
2. **Browser marks.** `performance.mark` names with the `ih:` prefix: `send`, `send-ack`, `first-frame`, `badge-live`,
   `first-words`, `last-word`, `chat-open`, `chat-painted`, `nav-start`, `nav-painted`, `app-shell`, `app-ready`.
3. **Live frames.** `{ kind: 'text', turnId, block, offset, text }` and `{ kind: 'state', turnId, state }` with
   `starting`, `thinking`, `writing`. Only deltas with a null `parent_tool_use_id`. An offset that isn't the end of what
   the browser holds drops that block's live text. Live text is dropped at its stored part, at any later stored event
   of the turn, or at the turn's end. A batch is at most 16 KiB. Sent after the same authority check as a stored frame
   (`stands`). When no socket follows the run, the root pauses live sends for 2 s. Never stored, never given a sequence
   number, never thinking text.
4. **Switches.** One module, `app/server/speed-switches.ts`, created by P0 with every switch and the runner env names.
   Later packages only read it. Default on:
   `STREAM_LIVE`, `START_PARALLEL`, `ADMIT_ONE_CALL`, `AUDIT_BACKGROUND`, `HUB_TURN_CACHE`, `SESSION_KEEP`,
   `SESSION_PRESTART`, and the setting `RUNNER_KEEP_WARM`.
5. **Bench scenarios.** S1 to S10 as in plan section 6.2. Before and after numbers always name the scenario. The bench
   is `app/e2e/real/speed-bench.spec.ts`, dispatched through `sandbox-test-deploy` with `only`. It reads the `ih:` marks and
   the timing record that the `turn.finished` chat event carries.
6. **Wire versions.** P0 sets `PROTOCOL_VERSION = 10`, `SPEED_VERSION = 10`, `ACCEPTED_VERSIONS = [10, 9]`. No other
   package bumps it. Every field, event and route this plan adds is gated on `SPEED_VERSION` and never sent to a v9
   peer. No field is added to `/protocol` or `/health`: boot marks go on a new versioned runner route. P2 sets
   `CHAT_PROTOCOL_VERSION = 2`, keeps 1 accepted, and sends live frames only to v2 sockets. P12's `prepare` is sent only
   by a v2 client.
7. **Shared files.** `server/do/brand-agent/index.ts`, `ports.ts`, `server/egress/deps.ts` and
   `server/do/brand-agent/testing/fake-brand-agent-rpc.ts` are append-only registries: the second PR to merge merges the
   fleet in first. P2 doesn't touch `core-start.ts`. P9 owns `store-history.ts`. P10 owns the thread view and `index.css`.
   One PR at a time regenerates visual baselines.

## PRs

| # | What | Closes | Lane | Builder | Branch | PR | Status | Number before and after |
|---|---|---|---|---|---|---|---|---|
| plan | Plan, tracker, docs index, baseline from house traces, the milestone review's fixes | | 1 | plan author | `docs/speed-plan` | #1331 | open | |
| P0 | Timing record | #1318 (half), #1154 (durations) | 3 | Opus 5.5 | | | not started | |
| P1 | Browser marks, bench spec, baseline | #1318 | 3 | Sonnet 5.5 | | | not started | |
| P2 | Stream words, real status line (badge A) | #1322, #1023 | 3 | Opus 5.5 | | | not started | |
| P3 | Warm container | #1319 | 4 | Sonnet 5.5 | | | not started | |
| P4 | Prompt cache for 1 hour | #1321 | 2 | Neon medium | | | not started | |
| P5a | Parallel start chain | #1320 | 3 | Opus 5.5 | | | not started | |
| P5b | Cheaper prompt reads | #1270, #519 | 3, ledger M1 | Sonnet 5.5 | | | not started | |
| P6 | One check before each model call | #1323, #1291 | 3 | Opus 5.5 | | | not started | |
| P7 | Faster tool calls | #1324 | 4 | Opus 5.5 | | | not started | |
| P8 | First load | #1326 | 2 and 4 | Sonnet 5.5 | | | not started | |
| P9 | Open and switch chats | #1327, #1134 | 2 | Sonnet 5.5 | | | not started | |
| P10 | Long chats | #1328, #1003 | 2 | Sonnet 5.5 | | | not started | |
| P11 | Session kept alive (gated on P0's number) | #1325 (half) | 4 | Opus 5.5 | | | not started | |
| P12 | Start ahead (gated) | #1325 | 4, ledger R1 | Opus 5.5 | | | not started | |
| P13 | Background passes | #1112, #746 | 3 | Sonnet 5.5 | | | not started | |
| P14 | Benchmark and CI guard | #1329 | 4 | Sonnet 5.5 | | | not started | |
| final | `fleet/speed` into `main` | | 4 | orchestrator | | | not started | |

## Human steps for Wasim

1. Done 2026-12-10: answered plan section 2 (D1 to D5, Y1 to Y5) and picked badge option A.
2. When the standing yes ends (about 02:00 UTC on 2026-12-11): the build is longer than the window. Say whether the yes
   runs to the end of the milestone, or answer the batch of open Lane 4 PRs the orchestrator sends.
3. Say yes to each paid house run that falls outside the standing yes (inside the D4 cap).
4. Object to the late "· 20s" on the status line if you don't want it.
5. Watch the ship reel and approve the final PR.
