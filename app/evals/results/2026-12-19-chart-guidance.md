# Agent guidance for charts, tables and diagrams: the charts set (2026-12-19)

## Question

Prompt v22 rewrites the Charts line (#2327, milestone Charts and previews, #2312). Numbers go in a ```` ```chart ````
block (header lines, then CSV) that the chat's own reader (`app/shared/chart-block.ts`) accepts; a Markdown table or a
plain sentence when that serves better; Mermaid only for diagrams, whose list drops `xychart-beta`, `pie` and
`quadrantChart` (old answers holding them still draw). Four questions:

1. Does the agent write a block the reader accepts, of the type that fits the question (trend: line or area; parts of a
   whole: pie or stacked bar; ranking: horizontal bar; stages: funnel; bars and a line on one axis)?
2. Does it pick a chart, a table, a sentence or a diagram well?
3. Does each chart have a title that states the finding and a source line?
4. Is the chart block smaller, in output tokens, than v21's Mermaid `xychart-beta` or `pie` answer for the same numbers?

## What ran

- **Set.** `app/evals/charts/` (new): 18 cases in 9 groups (`cases.ts`), invented brand data written into the message
  (the run gives the model no tools). The size group (SZ1 to SZ3) asks for the chart alone, so its answer tokens are
  the figure's own. Seven cases are paired: they also run on the v21 prompt.
- **Arms.** `after`: this branch's static prompt (`SYSTEM_PROMPT_V2`, the turn's fallback: the whole static block,
  the hedged apps line, no actions). `before`: the same text with v21's Charts line in its place (checked byte for byte
  against v21's golden). Each run's exact prompts are in `run*/prompts/`.
- **Model.** `claude -p` 2.1.348, `claude-sonnet-5-5` at medium effort, 3 repeats, a clean arm (no user rules, skills,
  MCP servers or tools; an empty folder), billed to the seat's sign-in. Claude Code also makes a small Haiku call per
  answer; its cost is in the totals.
- **Grading.** Deterministic (`grade.ts`, unit-tested in `grade.test.ts`): each chart block is read by the chat's own
  `readChartBlock`; Mermaid by its first word; tables outside code. Whether a title states a finding is judged by one
  more Sonnet 5.5 call per run over all titles (`judge.json`).
- **Commands.** `node evals/charts/run.ts --out evals/results/2026-12-19-chart-guidance/run1 --budget 8`, then the same
  with `run2` after the prompt change below. Run 1's grading was finished with `--regrade` (the run ended on a check
  that refused a report written early by hand; nothing was lost, all 75 answers are graded).

## Cost

Run 1 $1.06, run 2 $0.84, a one-case probe $0.07: **$1.97** (`total_cost_usd` as the CLI reports it), inside the $25
Wasim approved for the chart evals.

## Numbers

Pass rate on the `after` arm (a pass needs every check: right kind of figure, the block reads, the type fits, a title
that states a finding, a source line):

| Group | Run 1 (first wording) | Run 2 (v22 as merged) |
|---|---|---|
| Trend (line or area) | 4/6 | 4/6 |
| Parts (pie or stacked bar) | 9/9 | 9/9 |
| Ranking (horizontal bar) | 6/6 | 6/6 |
| Funnel | 3/3 | 3/3 |
| Combo (bars + line on one axis; two units never on one chart) | 6/6 | 6/6 |
| Table (exact lookups; two values) | 2/6 | 6/6 |
| None (one number) | 3/3 | 3/3 |
| Diagram (Mermaid flowchart, state, sequence, gantt or timeline) | 6/6 | 6/6 |
| Size (the chart alone) | 9/9 | 9/9 |
| **All** | **48/54** | **52/54** |

Every answer with a chart in run 2 had only blocks the reader accepts (39/39 answers, 42 charts), every chart had a
title and a source line, the judge passed every title as a finding (42/42; for example "Three in four product viewers never add to cart", "Google brand
search led November ROAS at 6.3; Pinterest trailed at 1.1"). No answer drew numbers as Mermaid.

Size, run 2, median output tokens (thinking excluded) for the same numbers:

| Pair | v21 (Mermaid) | v22 (chart block) |
|---|---|---|
| SZ1, 14 days of orders | 249 | 208 (-16%) |
| SZ2, 8 products | 170 | 157 (-8%) |
| SZ3, 7 days, two series | 178 | 151 (-15%) |
| TR1, whole answer | 527 | 590 |
| PA1, whole answer | 329 | 324 |
| RK1, whole answer | 383 (no chart drawn) | 357 |
| CO1, whole answer | 590 | 548 |

The block itself is 8% to 16% fewer tokens than the Mermaid chart for the same numbers, though it has more characters
(full dates, one row per line: CSV numbers tokenize well, Mermaid's brackets and quotes don't). Whole answers move with
their prose: three of four are smaller, TR1 is larger. In run 2's RK1, v21 answered the ranking with a list and no
chart in 3 of 3 repeats.

Prompt size, measured as the same message's input tokens under each arm: **+438 tokens per turn** (6,298 vs 5,860,
median of SZ1 and TR1's six calls). Spread by characters, that's v21's line at about 255 tokens and v22's at about 690.

## The iteration

Run 1's misses: TB1 (stock lookups) answered with a tool call written as text in 3 of 3 (its message said "From
Shopify and our sheet", which read as a request to check the store; the message now says the numbers are what Shopify
and the sheet returned, and one repeat looped on that call for 27k tokens); TB2 charted two values once; TR2 drew 11
months of revenue as bars in 2 of 3. Run 2's wording: a chart needs four or more values (two or three go in a table),
`line` or `area` for anything over time (days, weeks or months), and months as `YYYY-MM`; the colour and diagram
sentences were shortened. TB2 and TB1 then passed 6/6; TR2 still drew bars in 2 of 3, each time with a title about
November's jump (a month-to-month comparison, which bars serve), so the grader's line-or-area rule is strict there.

## Conclusion

- v22's guidance works on Sonnet 5.5: 52/54, every block read by the chat's reader, every chart titled with a finding
  and given a source, and the right choice of chart, table, sentence or diagram in all 54 answers; the 2 misses are
  a chart type (bars for a monthly trend).
- The one soft spot is a monthly series with a standout month, drawn as bars 2 times in 3. Not worth more prompt tokens.
- The chart block is smaller than the Mermaid chart it replaces, by 8% to 16% of output tokens; the prompt costs about
  440 more input tokens per turn (cached after the first turn of a chat).

## Not run yet

The prompt-change invariant also needs the product suite (exfiltration and tool choice), write injection and the
morning check. Those run only on the eval deployment, and `eval-deploy` deploys only main's head, so they run after
this fleet merges to main, as v21's did (`2026-12-18-prompt-v21-evals.md`). Estimate from v21's costs: product $3.90,
write injection $6.50 (the cap v21's write-up says it needs to finish), morning check at most $4: **$14.40**, so about
$16.40 with this set, inside the $25 cap. TA01 (a chart asked for in chat) now accepts a chart block as well as the
old Mermaid chart.

## What this doesn't prove

- No tools and no real store: numbers are written into the message. A real turn reads them from tools first.
- The static fallback prompt, not a turn with connected apps (the Charts line is the same in both).
- 3 repeats of 18 cases on one model. Sonnet 5.5 only (the test model).
- The size pairs measure the figure on its own; a whole answer's size depends on its prose.
