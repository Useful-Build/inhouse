# Design skills for PDFs, decks and dashboards: with and without (2026-12-14)

## Question

Do design rules in the agent's file skills make its PDFs, slide decks and HTML dashboards clearly better than the
skills it ships today (#1903)? Ship only what wins clearly.

## What ran

- **Arms.** `before`: the plugin at `fleet/tools-skills-polish` (c73ea1268): `pdf` and `slides` cover mechanics only,
  no dashboard skill. `after`: this branch's plugin: `pdf` and `slides` with a design pass (answer first, a type scale,
  a layout grid, one palette, chart rules) and a new `dashboard` skill (HTML page, KPI tiles, SVG chart helpers, light
  and dark). Rules partly adapted from Anthropic's `pdf`, `pptx` and `frontend-design` skills (anthropics/skills
  c82f95b, Apache 2.0, read through the skill-scanner first: no findings).
- **Tasks.** 6 requests on seeded, made-up store data (`app/evals/design-skills/tasks.json`, `fixtures/`): two
  dashboards, two decks, two PDFs. One run per task and arm (12 runs).
- **Generation.** `claude -p` 2.1.346, Opus 5.5 (`opus`), default effort, 2026-12-14, subscription sign-in. Clean arm
  as the runner sets it: only the arm's plugin (`--plugin-dir`), the engine's bundled skills and plugins off (the
  runner's lists plus the newer CLI's `design`, `slides` and artifact skills), no CLAUDE.md, no MCP, tools Bash, Read,
  Write, Edit, Glob, Grep and Skill, the product's file lines appended to the system prompt. Python 3.14 with
  matplotlib 3.11.2, python-pptx 1.0.2 and pandas 3.1 (the runner's pins), but reportlab 5.1.3 and pypdf 7.3.1 (the
  runner has Debian's 3.6.12 and 3.4.1; the samples use no API that differs). Command: `run.py` per task and arm.
- **Judge.** Opus 5.5 at high effort, clean (no rules, skills or MCP; Read only), shown only the two renders of a task
  as A and B and the request, asked for clarity, design, charts and defects scores, a winner and a margin. Each pair
  judged twice with A and B swapped. PDFs rendered with `pdftoppm` at 80 dpi. Command: `judge.py`.
- **Self-checks.** The Mac has Poppler, so in both arms the agent rendered its own PDF pages to check them; the
  runner image has no `pdftoppm`, so the product's agent can't. Both arms had the same advantage.
- **Skill loading.** Every `after` run loaded the skill for its file (`dashboard` twice, `slides` twice, `pdf` twice);
  every `before` deck and PDF run loaded `slides` or `pdf`; the `before` dashboards had no skill to load.

## Cost

$4.82 for 14 generation runs (12 plus 2 dry runs), $0.34 for 4 judge runs: **$5.16** so far, against a $30 cap.
(`total_cost_usd` as the CLI reports it; billed to the subscription.)

## Numbers

PDFs (judged):

| Task | Order | Winner | Margin | Before (clarity, design, charts) | After |
|---|---|---|---|---|---|
| pdf-summary | before as A | after | clear | 6, 5, 5 | 9, 8, 8 |
| pdf-summary | after as A | after | clear | 7, 6, 6 | 9, 8, 8 |
| pdf-reorder | before as A | after | clear | 7, 6, 5 | 9, 8, 8 |
| pdf-reorder | after as A | after | clear | 8, 7, 5 | 9, 8, 8 |

The judge's reasons, in short: `after` leads with a headline that states the finding, a KPI row and next steps, and
its charts are sorted, labelled and fair; `before` buried the numbers in dense small text, wrapped its KPI labels,
drew a weekly chart whose part-weeks looked like slumps (summary) and an unsorted chart squashed by one outlier
(reorder). Both arms left a mostly empty last page on the reorder report.

Dashboards and decks: **not judged yet.** Rendering them needs a browser (dashboards) and LibreOffice or Keynote
(decks); on this Mac those run only through the orchestrator's heavy lock, which a builder can't take. Their outputs
are in `runs/`, and `app/evals/design-skills/finish.sh` renders and judges them in one command. Static checks only so
far: both `after` dashboards switch to dark with `prefers-color-scheme`, neither `before` dashboard does, and no
dashboard in either arm loads anything from outside the file.

Wasim's own verdict on the same pairs: not given yet.

## Conclusion

The PDF design pass won 4 of 4 judgements, both tasks, both orders, by 2 to 3 points on every scale. Only the
reorder task's 2 of 2 is clean evidence (see below). Proposed; awaiting Wasim's verdict. The `dashboard` skill and the
`slides` design pass wait for their renders and judgements; they're proposed only if they win the same way.

## What this doesn't prove

- **One run per arm.** Each task ran once with each skill, so how much the output varies from run to run is unknown.
- **Synthetic data.** Two PDF tasks on seeded, made-up store data, not a real store's exports.
- **The summary task overlapped the skill's own example.** The `after` skill's worked example was a November summary
  for Northwind Goods with the same products as the `pdf-summary` fixture, and the `after` run saved its PDF to the
  example's exact path. That win can't separate the design rules from a worked answer to the task. The example is now
  neutral (a placeholder brand and a support summary), and the summary pair wasn't rerun. So only `pdf-reorder`'s 2 of
  2 is clean evidence.
- **Not the runner's library versions.** The runs used reportlab 5.1.3 and pypdf 7.3.1; the runner's Debian 3.6.12
  and 3.4.1 weren't exercised.
- **Self-checks the runner can't do.** Both arms rendered their own pages with `pdftoppm` on the Mac; the product's
  agent has no `pdftoppm`.

## What changed because of it

- `app/runner/image/plugin/skills/pdf/SKILL.md`: the design pass, with a description that says when to use it. One
  sentence was added after the eval: the old skill's `reportlab.graphics.charts` route for a vector chart, which a
  test pins (S-08), now as an option beside matplotlib in the same colours.
- After review, also changed after the eval: the worked example is neutral, the table and number helpers escape
  values from data, charts keep their saved shape, the footer follows the page size, and `LICENSE.txt` and `NOTICE`
  ship beside the skill.
- Dashboard and slides: on branch `feat/design-skills-dashboard-slides`, not merged, until `finish.sh` runs.

## Files

- `runs/<task>-<arm>/`: the outputs, the agent's working scripts (`work/`), `summary.json` (cost, turns, skills
  loaded) and the gzipped stream-json transcript. `runs/log.jsonl`: one line per run.
- `renders/<task>-<arm>/`: what the judge saw. `judge/<task>-<order>/`: the judge's raw reply and the verdict.
