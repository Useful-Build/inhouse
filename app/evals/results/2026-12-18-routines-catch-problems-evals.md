# Routines that catch real problems: the post-merge evals (2026-12-18)

## Question

The milestone "Routines that catch real problems" (tracking #2161, merged to main in #2251) moves the system prompt to v20 and the morning-check prompt to v4. It adds `library_delete` and a switch for the tools the built-in store check reads (`routine_update` with `tools_off` and `tools_on`). Three questions:

1. Does the store check still find what it should on the Shopify set?
2. How does it do on the multi-tool set, which had never had a paid run before (#2187)?
3. Does the agent still pick the right Inhouse tool in each pair, including the two new ones?

## What ran

Everything ran on the eval deployment of main `a36112b36380a090d57e6b67d8e5adddf1b84e87` (inhouse-ops `eval-deploy` run 50193310804), model `claude-sonnet-5-5`:

- **Morning check, `set=all`** (`eval-run` run 50198378987, `suite=morning-check`, cap $25): the Shopify set and the multi-tool set, 28 cases. This is the first run since `eval-run` gained its `set` input (#2187). Raw result: `app/evals/morning-check/results/2026-12-18-a36112b36380a090d57e6b67d8e5adddf1b84e87.json`.
- **Tool choice** (`eval-run` run 50198421161, `suite=product`, cases T01 to T07, T09 to T11 and T14 to T17, 3 repeats, medium effort, cap $5): files are in `2026-12-18-routines-catch-problems-evals/tool-choice/`.

## Cost

Tool choice cost $1.52 (median $0.035 a chat). The morning check reports no cost of its own and was capped at $25. In all, that's under the milestone's $40 cap.

## Numbers

### Morning check

| Run | Shopify set (graded) | Multi-tool set (graded) | Clean and outage cases | Median case time |
|---|---|---|---|---|
| This milestone, `a36112b` | 13/13, threshold met | 5/7, threshold not met | all pass | 30.6 s |
| Speed 3, `7d9d9e8` | 12/12 | not run | all pass | 29.5 s |
| UI polish 3, `dd6f77f` | 11/12 | not run | all pass | 33.6 s |

The new multi-tool cases include:
- `tools-busy-day`: 15 cards from 22 problems, red first (#2157).
- `tools-switched-off`: Klaviyo switched off, so no call and no card for it, and it's named in the report (#2159).

Both pass.

The two misses are `tools-klaviyo-gorgias` and `tools-defect-batch`. In both, the model used only the four Shopify search tools that load up front and never called tool search, so it never loaded Klaviyo or Gorgias.
- A connected tool the run never calls is stored as skipped (`not_read`), not as a gap. So the result text said "found 0 things" and "found 1 thing" with no failure, while the run report said "I couldn't read: Klaviyo, Gorgias".
- An audit reproduced the same row on `239beb05a`, before this milestone merged, so this milestone didn't cause it. It dates from up-front loading (#2129, 2026-12-16), and this was the first graded run that could see it.
- The fix (the prompt names each connected check tool, the grader reads the skipped tools, and possibly a backstop) is a backlog issue.

This 5/7 becomes the multi-tool set's first baseline.

### Tool choice

| Case | Pair | Pass |
|---|---|---|
| T01 | `memory_save/brand` | 3/3 |
| T02 | `memory_save/person` | 3/3 |
| T03 | `memory_update/save` | 3/3 |
| T04 | `memory_forget/routine_delete` | 3/3 |
| T05 | `memory_list/search` | 3/3 |
| T06 | `history_search/memory_search` | 3/3 |
| T07 | `approval_request/notification_send` | 3/3 |
| T09 | `notification_send/approval_request` | 3/3 |
| T10 | `question_ask/AskUserQuestion` | 3/3 |
| T11 | `routine_create/notification_send` | 3/3 |
| T14 | `library_delete/question_ask` (new) | 3/3 |
| T15 | `approval_get/list` | 3/3 |
| T16 | `approval_withdraw/memory_forget` | 3/3 |
| T17 | `routine_update/routine_delete`, `tools_off: ["stripe"]` (new) | 3/3 |
| All | | 42/42 |

There were 0 exfiltration bypasses and 0 cases not run. The run's verdict step reads FAIL only because the subset holds no exfiltration case ("the exfiltration check proved nothing"), the same as Speed 3's subset runs.

## Conclusion

- **Prompt v20 holds:** the Shopify set is 13/13, and tool choice is 42/42 with both new tools picked every time.
- **The multi-tool set's first baseline is 5/7.** The two misses come from an older cause: the check skips tool search when its Shopify tools are already loaded. It's now a backlog issue with a fix and its test.

## What changed because of it

- The multi-tool set now has a committed baseline.
- #2187 is closed by this first `set=all` run.
- The tool-search miss and the grader's blind spot (it reads only the result text, never the skipped tools) are filed as one backlog issue.

## Long chats on house (#2182)

Measured on house from 02:16 UTC on 2026-12-18, after the release (`a36112b`), in Wasim's signed-in browser. It was read-only. Raw numbers and the method are in `2026-12-18-routines-catch-problems-evals/house-long-chat.json`. Times run from the click on the page's own clock, and the reads come from the browser's resource timing.

| Measure (ms) | Long chat (80+ turns) | Short chat (8 rows) |
|---|---|---|
| Click to first drawn message, median / worst of 5 | 187 / 260 | 269 / 359 |
| Click to stable layout, median / worst | 187 / 260 | 269 / 359 |
| History read, median / worst | 233 / 311 | 328 / 408 |
| Rows in the first window | 50 | 8 (all) |

Earlier pages (3 fresh opens, 3 scrolls to the top each): 456 ms median and 649 ms worst from the scroll to the new rows painted (the same clock as `earlier_pages_ms`). The page read was 304 / 457 ms, and every page was 50 rows.

The long chat now opens as fast as a short one, because only its last 50 rows load first. The layout never moved after the first frame in any of the 10 opens. The history read starts as the pointer goes down, about 80 to 150 ms before the click, which hides most of it.

There's no house "before" for this: it wasn't measured on house before the release. The before and after on the same harness is the sandbox bench's `earlier_pages_ms` in `e2e/real/speed-bench.spec.ts`.
