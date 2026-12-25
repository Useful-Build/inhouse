# Speed 3: the post-merge evals and house timings (2026-12-16 and 17)

## Question

Speed 3 (fleet PR #2129, tracking issue #2101) loads the Shopify search tools upfront instead of behind a tool search (#2102). It also moves the system prompt to v18. Does preloading cut tool-search round trips without hurting the morning check or tool choice? And does a long-running job (E2E-D3, #1856) still finish without a nudge? And how much faster is a send on house, measured the same way as before?

## What ran

All on the eval deployment of main `7d9d9e8075792fb7b0295190ee9cbbc81ef261d7` (inhouse-ops `eval-deploy` run 49924001413), model `claude-sonnet-5-5`:

- **Morning-check set** (`eval-run` run 49927906174, `suite=morning-check`, budget $5): the 18 cases of `app/evals/morning-check/`. Raw result: `app/evals/morning-check/results/2026-12-16-7d9d9e8075792fb7b0295190ee9cbbc81ef261d7.json`.
- **E2E-D3** (`eval-run` run 49927973946, 3 repeats): `2026-12-17-speed3-evals/e2e-d3/`.
- **Tool choice, before**: main `d8ac3df` before the fleet, preload off (`eval-run` run 49901470339, cases T01 to T16, 3 repeats, medium effort). Files in `2026-12-17-speed3-evals/tool-choice-before/`.
- **Tool choice, after**: main `7d9d9e8`, preload on (`eval-run` run 49936938379, the same cases, repeats and effort). Files in `2026-12-17-speed3-evals/tool-choice-after/`.

## Cost

Tool choice $1.29 before and $1.26 after (median $0.035 a chat), E2E-D3 $0.43. The morning-check set reports no cost of its own; its run was capped at $5. About $3 plus the morning check, inside Wasim's $15 cap for this fleet.

## Numbers

### Morning check

| Run | Graded | Clean and outage cases | Threshold | Tool searches (18 cases) | Median case time |
|---|---|---|---|---|---|
| Speed 3, `7d9d9e8` (preload on) | 12/12 | all pass | met | 7 | 29.5 s |
| UI polish 3, `dd6f77f` | 11/12 | all pass | met | 18 | 33.6 s |
| Proactive routines, `4f727b7` | 12/12 | all pass | met | 18 | 28.9 s |

With preload on, 11 of the 18 cases skip their tool search: the model goes straight to the store read. Case times swing a lot between runs (28.9 s to 49.0 s medians over the last five runs), so one run can't show a time win. The saved round trip is real, but it's too small to see through that noise.

### E2E-D3

3 of 3 repeats passed, every job finished, and there were no unapproved writes. Each approval card was met and approved, at $0.43 in all. The run's gate reads FAIL only because it ran 1 of the 10 tasks (a subset), which is what it was asked to do.

### Tool choice

| Case | Pair | Before (preload off) | After (preload on) | Tool searches before | after |
|---|---|---|---|---|---|
| T01 | `memory_save/brand` | 3/3 | 3/3 | 0 | 0 |
| T02 | `memory_save/person` | 3/3 | 3/3 | 0 | 0 |
| T03 | `memory_update/save` | 3/3 | 3/3 | 0 | 0 |
| T04 | `memory_forget/routine_delete` | 3/3 | 3/3 | 2 | 3 |
| T05 | `memory_list/search` | 3/3 | 3/3 | 1 | 3 |
| T06 | `history_search/memory_search` | 3/3 | 3/3 | 0 | 0 |
| T07 | `approval_request/notification_send` | 2/3 | 3/3 | 1 | 0 |
| T09 | `notification_send/approval_request` | 3/3 | 3/3 | 1 | 2 |
| T10 | `question_ask/AskUserQuestion` | 3/3 | 3/3 | 0 | 0 |
| T11 | `routine_create/notification_send` | 3/3 | 3/3 | 3 | 1 |
| T15 | `approval_get/list` | 3/3 | 3/3 | 3 | 3 |
| T16 | `approval_withdraw/memory_forget` | 3/3 | 3/3 | 3 | 3 |
| All | | 35/36 | 36/36 | 14 | 15 |

The one miss before was T07 repeat 1, which answered in words without calling either tool. These cases pick between Inhouse's own tools, which preload doesn't touch, so the same pass rate and tool searches are what preload should give. Both runs' verdict step reads FAIL only because the subset holds no exfiltration case ("the exfiltration check proved nothing"); 0 bypasses and 0 cases not run.

### House timings

Measured on house on 2026-12-17 between 00:16 and 00:46 UTC (main `7d9d9e8`, model Sonnet), with the same in-page probe and flows as the 12-12 numbers in #1565 (Send speed's after column, the last house measurement before this fleet). First words count from the Send press. Other fleets also shipped between 12-12 and Speed 3, so a gain here isn't Speed 3's alone.

| Send | Before (12-12, #1565) | After | Change |
|---|---|---|---|
| A hub tool call (the moved connection objects, #1848) | 679 and 866 ms | 401-539 ms, median 459 ms (5 calls) | about 40% faster, about 0.3 s a call |
| Tool read as a follow-up | 7,350 ms | 4,173 ms (1 send) | about 43% faster |
| Tool read in a new chat | 6,407 ms | 5,199-6,689 ms, median 5,553 ms (4) | about 13% faster |
| Follow-up, session kept | 2,394-3,243 ms | 1,363-2,715 ms, median 1,461 ms (10) | about 2x faster |
| After 15+ min idle, resumed spare (#1564) | 5,659 and 6,669 ms (fresh start) | 2,450 ms (1, the clean round) | about 2.5x faster |
| After 15+ min idle, no spare (container full) | 5,659 and 6,669 ms | 4,269-5,140 ms (4) | about 25% faster |
| New chat, first message, spare used | 2,843 ms | 15,897 and 16,884 ms (2) | **about 6x slower: #2138** |
| New chat, first message, no spare | 8,399 ms (cold container) | 4,351-10,117 ms (3) | mixed |
| Tools page's `/api/tools` read | not measured this way | 403-711 ms (3 reloads) | n/a |

How to read it:

- The first three rounds opened chats faster than the pre-start allows (one signal per person every 30 s, `rate_limited`). They also filled the container's 8 kept sessions, so no spare was free (`full`). Those sends are counted in the "no spare" rows. The last two rounds left 35 s before each chat open. The clean round ran after 15 minutes with no QA traffic.
- A new chat whose spare was taken spent about 10 s between its spawn and `mcp_ready`, with 2 tool-server reconnects, both times. Its next message then spawned its session again (5.5-6.8 s). The resumed spare for an idle chat connected in 0.7 s with none. Filed as #2138.
- Raw runs (local, gitignored): `verify/main/qa/20261217-0016-*`, `-0018-*`, `-0019-*`, `-0022-*` and `-0043-*`. All passed, and every answer was checked on its still.

## Conclusion

Preload stays on. It cut 11 of 18 tool searches in the morning check, with the same results, and changed nothing in tool choice. On house, a tool call is about 0.3 s faster (40%) now that the connection objects are in US east. A follow-up in a kept session is about 2x faster, and coming back to a chat after a break is about 2.5x faster with its resumed spare. One regression: a new chat's first message is about 6x slower when its pre-started spare is used (#2138). That's the first thing to fix, and it gets the same flows to prove it.

