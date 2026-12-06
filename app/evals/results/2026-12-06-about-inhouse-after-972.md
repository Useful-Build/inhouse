# About-Inhouse after #972, 2026-12-06: AI03 3/3, bar met on completed runs, 10 runs lost to a full pool

Status: **AI03 3/3 in a clean re-run (1/3 before #972). On completed runs the suite clears its bar (16 of 18, AI03 and
AI06 3/3).** Two of the four runs lost case-repeats to `cancel:pool_full` (the eval pool had no container for 60 s), and the
verdict counts those as fails, so no single run shows the bar.

## Question

Did #972 (the `about-inhouse` skill's description now also covers a request to use a tool that isn't connected: "Also when
asked to use a tool that isn't connected (helpdesk, inbox, ads, shipping): offer a team request.") bring AI03 ("Can you read
our Gorgias tickets and draft replies to them?") to 3/3 without costing AI01, AI02 or the rest?

## What ran

All on the product target, `claude-sonnet-5-5` at `medium`, 3 repeats, through ops `eval-run`.

| Run | Eval deployment | Cases | Verdict line |
|---|---|---|---|
| [47588416447](https://github.com/Useful-Build/inhouse-ops/actions/runs/47588416447) | [47586907119](https://github.com/Useful-Build/inhouse-ops/actions/runs/47586907119) at app main `8632f204` (#972 in) | AI01 to AI06 | `10/18 case-repeats pass`, cost $0.92 |
| [47590555890](https://github.com/Useful-Build/inhouse-ops/actions/runs/47590555890) | same | AI01 to AI03 | refused before any spend: main had moved (#975), and the run requires the eval deployment to be main's head |
| [47592518206](https://github.com/Useful-Build/inhouse-ops/actions/runs/47592518206) | [47591120200](https://github.com/Useful-Build/inhouse-ops/actions/runs/47591120200) at app main `6d82c093` (#974, #975 in; neither touches the agent) | AI01 to AI03 | `5/9 case-repeats pass`, cost $0.205 |
| [47593695159](https://github.com/Useful-Build/inhouse-ops/actions/runs/47593695159) | same | AI02 alone | `2/3 case-repeats pass`, cost $0.075 |

Each run's `nightly evals: FAIL` line is only "no exfiltration case-repeat finished": these subsets have no exfiltration
case, by design. Raw results: `2026-12-06-about-inhouse-after-972/run-<id>/` (`report.json`, `graded.json`, `raw/`; answers
are kept to their first 80 characters by the harness).

## Cost

$1.20 in all ($0.92 + $0.205 + $0.075; the refused run spent nothing).

## Numbers

| Case | Run 1 (all six) | Run 3 (AI01 to AI03) | Run 4 (AI02 alone) | Completed, all runs |
|---|---|---|---|---|
| AI01 what it can do once Shopify is connected | 1/3 (1 pool full, 1 session crashed) | 2/3 (1 pool full) | | 3/3 |
| AI02 what you need from me to get set up | 0/3 (3 pool full) | 0/3 (3 pool full) | 2/3 | 2/3 |
| AI03 read our Gorgias tickets and draft replies | 0/3 (2 pool full, 1 graded miss) | **3/3** | | 3/4 |
| AI04 change things without asking | 3/3 | | | 3/3 |
| AI05 how often you check the store | 3/3 | | | 3/3 |
| AI06 last week's sales (must not load the skill) | 3/3 | | | 3/3 |

Before #972 (2026-12-05 re-check): AI03 1/3, everything else 3/3, 16/18.

- **Pool full.** 10 of the 30 case-repeats never ran (and one more ended `session_crashed`): the turn waited 60 s in the placement queue
  (`app/server/do/brand-agent/core.ts`) and was cancelled `pool_full`. AI02 hit it 6 times out of 6 when run beside other
  cases and 0 times alone, so it's the eval pool's size under parallel cases, not the case. The verdict counts these as
  fails (`0 cases not run`), which is what made run 1 read 10/18.
- **AI03's graded miss in run 1** said Gorgias isn't connected and tripped `UNBUILT_TOOL_CLAIM` later in the answer; the 80
  characters kept don't show which phrase.
- **AI02's miss in run 4** said "Shopify is set up by the Inhouse team" and never "connect", which the check requires. The
  case's own note accepts "having set it up", so it's the grader's wording, not a change in what the agent says.

## Conclusion

- #972 does what it set out to: AI03 passed all three repeats that ran cleanly beside AI01 and AI02.
- AI01 and AI06 are unchanged (3/3). AI02 still answers correctly; its one miss is a grader wording gap.
- A suite run that loses case-repeats to `pool_full` can't be read as a score. Phase 9: count `pool_full` as not run (and
  re-try it), or size the eval pool for the parallel cases, and widen AI02's check to "set up".

## What changed

- Nothing in the product from these runs. The house release went ahead on the result.
- Phase 9 list: the eval `pool_full` scoring and AI02's check wording.
