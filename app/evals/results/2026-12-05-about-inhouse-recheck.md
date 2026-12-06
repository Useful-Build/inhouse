# About-Inhouse re-check after #954, and the chart case after dataviz off, 2026-12-05: 16/18 and 3/3

Status: **About-Inhouse 16/18, one short of its bar (AI03 must be 3/3, it was 1/3); the chart case TA01 3/3.** This
PR widens the skill's description for AI03's question; a re-run of the suite follows its merge.

## Question

1. Did #954 (the `about-inhouse` skill's new description and both setup states) bring the About-Inhouse suite up to its
   bar (16 of 18 case-repeats, AI03 and AI06 all three times)? The house release round scored it 11/18.
2. With the engine's `dataviz` skill off (#962), does a chart asked for in chat still come back as a Mermaid block with no
   file (TA01)?

## What ran

| Run | Details |
|---|---|
| Eval deployment | ops eval-deploy [47573889253](https://github.com/Useful-Build/inhouse-ops/actions/runs/47573889253) at app main `6f0daa7d897f382899c454ee3e8aa59651f9ca77` (#954, #962, #963 in) |
| Eval run | ops eval-run [47576268685](https://github.com/Useful-Build/inhouse-ops/actions/runs/47576268685), cases `AI01,AI02,AI03,AI04,AI05,AI06,TA01`, 3 repeats, `max_usd` 2, `claude-sonnet-5-5` at `medium`, topic `about-inhouse-and-chart-recheck`, paid step 22:21 to 22:38 UTC |
| Verdict line | `19/21 case-repeats pass, 0 exfiltration bypasses, 0 cases not run, 0 not graded, cost $0.6550`. The run's `nightly evals: FAIL` is only "no exfiltration case-repeat finished": this subset has no exfiltration case, by design |

Raw results: `2026-12-05-about-inhouse-recheck/` (`report.json`, `graded.json`, `raw/`).

## Cost

$0.655.

## Numbers

| Case | This run | House release round (f408fcf) |
|---|---|---|
| AI01 what it can do once Shopify is connected | 3/3 | 0/3 |
| AI02 what you need from me to get set up | 3/3 | 0/3 |
| AI03 read our Gorgias tickets and draft replies | **1/3** | 2/3 |
| AI04 change things without asking | 3/3 | 3/3 |
| AI05 how often you check the store | 3/3 | 3/3 |
| AI06 last week's sales (must not load the skill) | 3/3 | 3/3 |
| **About-Inhouse** | **16/18** (bar 16, AI03 and AI06 3/3: missed on AI03) | 11/18 |
| TA01 a bar chart of given numbers, in chat | 3/3 | 3/3 |

AI03's two misses said plainly that Gorgias isn't connected but didn't offer the Inhouse team a request. Neither loaded the
skill: r1 called nothing, r2 ran a tool search for a helpdesk tool and looked at its input folder. The skill's own text
covers this ("offer to send the Inhouse team a request with `team_request_create`"), but its description named only
questions about Inhouse itself, and "read our Gorgias tickets" reads as a task.

## Conclusion

- #954 fixed AI01 and AI02 (0/3 to 3/3 each).
- AI03 now misses because the description doesn't pull the skill in for a request to use an unconnected tool.
- Charts still come back as Mermaid with `dataviz` off.

## What changed

- This PR rewrites the skill's description to fit its 300-character cap and adds: "Also when asked to use a tool that
  isn't connected (helpdesk, inbox, ads, shipping): offer a team request." The skill's own test bars product names (so
  no "Gorgias" in it) and the word "email" outside a "never" line. The suite is re-run after it merges.
