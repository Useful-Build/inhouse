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
| D3 standing yes for the Lane 4 list and the ledger (plan 9.1, 9.2) | yes, standing for 15 hours from 01:00 UTC (to about 16:00 UTC on 2026-12-10), including the merge to `main`, the house release and live QA | 2026-12-10 |
| D4 paid measuring runs, cap $25 | yes, with house runs inside the cap | 2026-12-10 |
| D5 badge mockups | mockups asked for early (wave 0 to 1) | 2026-12-10 |

## Shared contracts (every builder codes against these)

P0 fixes the exact names in code. Later packages use them and don't rename them.

1. **Timing record.** Numbers only. Start chain on `turn.live`: `inhouse.t.<step>_ms` for `files`, `model_check`, `prompt`,
   `facts`, `actions`, `reserve`, `skills`, `mint`, `place`. Container marks: `user`, `skills_write`, `spawn`, `restore`,
   `sdk_init`, `mcp_ready`, `first_request`, `first_delta`, `first_text`, `result`, `save`, `end`. Model call on
   `egress.model`: `token_ms`, `settings_ms`, `count_ms`, `room_ms`, `admit_ms`, `confirm_ms`, `asked_max_tokens`. Tool
   call: real span start and end, `audit_ms`, and on `egress.hub` `member_ms`, `list_ms`, `call_ms`.
2. **Browser marks.** `performance.mark` names with the `ih:` prefix: `send`, `send-ack`, `first-frame`, `badge-live`,
   `first-words`, `last-word`, `chat-open`, `chat-painted`, `nav-start`, `nav-painted`, `app-shell`, `app-ready`.
3. **Live frames.** `{ kind: 'text', part, at, text }` and `{ kind: 'state', state }` with `starting`, `thinking`,
   `writing`. Never stored, never given a sequence number, never thinking text.
4. **Switches.** One module on the server (`speed-switches.ts`) and one env value per runner switch, default on:
   `STREAM_LIVE`, `START_PARALLEL`, `ADMIT_ONE_CALL`, `AUDIT_BACKGROUND`, `HUB_TURN_CACHE`, `SESSION_KEEP`,
   `SESSION_PRESTART`, and the setting `RUNNER_KEEP_WARM`.
5. **Bench scenarios.** S1 to S10 as in plan section 6.2. Before and after numbers always name the scenario.

## PRs

| # | What | Closes | Lane | Builder | Branch | PR | Status | Number before and after |
|---|---|---|---|---|---|---|---|---|
| plan | Plan, tracker, docs index, baseline from house traces | | 1 | plan author | `docs/speed-plan` | | open | |
| P0 | Timing record | #1318 (half), #1154 (durations) | 3 | Opus 5.5 | | | not started | |
| P1 | Browser marks, bench, baseline | #1318 | 4 | Sonnet 5.5 | | | not started | |
| P2 | Stream words, real Thinking badge | #1322, #1023 | 3 | Opus 5.5 | | | not started | |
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
| P13 | Background passes | #1112, #746 | 3 | Neon medium | | | not started | |
| P14 | Benchmark and CI guard | #1329 | 4 | Sonnet 5.5 | | | not started | |
| final | `fleet/speed` into `main` | | 4 | orchestrator | | | not started | |

## Human steps for Wasim

1. Answer plan section 2 (D1 to D5, Y1 to Y5).
2. Say yes to each paid house run when the orchestrator asks (inside the D4 cap).
3. Pick a badge mockup (P2).
4. Watch the ship reel and approve the final PR.
