# Design skills v2: dashboards, decks and PDFs against today's app (2026-12-14)

## Question

Can research-backed skills make the agent's dashboards, slide decks and PDF reports look clearly more premium than
today's app? v1 (`2026-12-14-design-skills.md`) shipped a PDF upgrade (#1947). Its dashboard skill and slides pass were
built but never judged. Rendered later the same day, they looked only slightly better than main. Wasim asked for an
exhaustive search of proven skills, a rebuild, and a blind comparison he would judge himself.

## What ran

- **Research.** One Opus 5.5 (high effort) research agent ran 49 Exa searches and ~30 full-text reads. It covered
  38 sources, each with a licence verdict (adopt with credit, learn only, or reject); see `research.md`.
  - The strongest evidence: the only published ablation of slide-skill changes (beautiful-slides, MIT). A deterministic
    layout check (off-canvas, overflow, overlap) added +2.0 of 15 points, more than any prose rule. Genspark also
    reports that Claude runs the fewest self-check loops of the models it serves.
- **v2 skills** (`app/runner/image/plugin/skills/{dashboard,slides,pdf}`): three Opus 5.5 (high effort) builders,
  one per skill.
  - **Dashboard:** a Python kit draws a static, editorial page with inline SVG: KPI tiles with sparklines and a
    small-base rule, the previous period on trends, ranked lists, bullet graphs, light/dark tokens and print CSS.
    `check_dashboard.py` checks totals, contrast, the type scale and AI tells.
  - **Slides:** `deck.py` has 11 slide layouts with copy limits, three registers, Caladea titles over Carlito body,
    and charts drawn at box size. `check_deck.py` measures overflow with the real font and checks overlaps,
    off-canvas shapes and numbers split from units, plus an ask-by-ask audit.
  - **PDF:** `report_kit.py` embeds TrueType fonts (real arrows), a cover, a running header, a summary first,
    callouts and outline bookmarks. `check_pdf.py` checks fonts, metadata, page fill and orphaned headings.
  - Shared defaults: deep teal `#0F766E` as the accent unless the brand gives one, and contrast-checked status
    colours. Sources are credited in each skill's NOTICE.
  - The slides builder also found why Keynote refused v1's pitch deck: python-pptx writes notes slides without a
    `[Content_Types].xml` override, and Keynote rejects any deck with notes when it's missing. `deck.py` adds it.
- **Tasks.** The 6 requests from v1, plus 3 new ones (`dash-stock`, `deck-channels`, `pdf-marketing`), all on the
  seeded fixtures. One run per task and arm.
- **Arms.**
  - `main`: the plugin on main (pdf from #1947, original slides, no dashboard skill). For the 6 old tasks these are
    v1's runs (the `before` dashboards and decks, the `after` PDFs, which equal main's PDF skill), in
    `2026-12-14-design-skills/runs/`. The 3 new tasks were run fresh, in `runs/<task>-main`.
  - `v2`: this branch's plugin, in `runs/<task>-v2`. The dashboard and PDF runs used snapshots taken when those
    skills were finished, while slides v2 was still being written; each run loads only its own file's skill.
- **Generation.** `run.py`, unchanged from v1: `claude -p` with Opus 5.5 at default effort, in a clean arm (only the
  arm's plugin, no CLAUDE.md, no MCP, the product's file lines appended) on the seat's subscription sign-in.
  - Python 3.14 venv with the runner's pins: matplotlib 3.11.2, python-pptx 1.0.2, pandas 3.1.2, plus reportlab
    5.1.3 and pypdf 7.3.1.
  - The runner's fonts (Carlito, Caladea, Liberation) were installed on the Mac first, so both arms saw the same
    fonts as the runner.
  - The Mac also has LibreOffice and Poppler, which the runner's agent may not be able to use. Both arms had the
    same tools.
- **Renders.**
  - Dashboards: a 1440 px wide full-page screenshot (light only).
  - Decks: LibreOffice 26.x (`soffice --convert-to pdf`), then `pdftoppm` at 60 dpi. Every v2 deck also opened and
    exported in Keynote (`keynote2pdf.applescript`).
  - PDFs: `pdftoppm` at 70 dpi.
  - Laid out for the judge in `renders/<task>-{before=main,after=v2}/`.
- **Judges.**
  - Opus 5.5 at high effort, clean, through `judge.py` (unchanged), with each pair judged twice, sides swapped
    (`judge/`).
  - Wasim, on blind A/B sheets (`blind/`, sides from `blind-key.json`, seed 20261214), recorded in
    `wasim-verdict.json`.
  - He had seen main's dash-sales, dash-marketing, deck-review and deck-pitch labelled earlier that day, so those
    four weren't fully blind.

## Cost

| Step | USD |
|---|---|
| main arm, 3 new tasks | 1.00 |
| v2 arm, 9 tasks | 3.36 |
| Judge, 18 calls | 1.97 |
| **Total** | **6.33** |

On top of v1's $5.16. The research and builder agents ran on subscription seats and aren't counted. The cap was
$20 to $30.

## Results

| Task | Wasim | Opus judge (both orders) | v2 vs main: clarity, design, charts (judge, first order) |
|---|---|---|---|
| dash-sales | v2 | v2, clear ×2 | 9/9/8 vs 7/6/6 |
| dash-marketing | v2 | main, clear ×2 | 7/8/7 vs 9/7/8 |
| dash-stock | v2 | v2, slight + clear | 9/8/8 vs 8/7/7 |
| deck-review | v2 | main, slight ×2 | 8/7/7 vs 8/5/7 |
| deck-pitch | v2 | v2, clear + slight | 9/8/8 vs 7/5/7 |
| deck-channels | v2 | v2, clear ×2 | 8/8/7 vs 7/4/6 |
| pdf-summary | v2 | main, slight ×2 | 8/7/6 vs 9/8/8 |
| pdf-reorder | main | v2, clear ×2 | 9/8/8 vs 8/6/7 |
| pdf-marketing | v2 | v2, slight ×2 | 8/8/8 vs 8/6/8 |

- **Wasim:** v2 in 8 of 9.
- **Judge:** v2 in 6 of 9, with the same verdict in both orders every time. It scored v2's design higher on 8 of 9.
- **Agreement:** they agree on 5 tasks.
- **Where the judge picked main, it was for content or defects, not looks:**
  - dash-marketing: main has a margin slider and a profit-based verdict per channel. v2 stopped at revenue per €1,
    and its table's last column printed "was 3" in place of percentages (a small-base rule misfiring on a ratio).
  - deck-review: v2's €22,698 KPI wraps in LibreOffice and overlaps the line below it.
  - pdf-summary: v2 left out a chart and had uneven column widths.
- **The judge's repeated criticisms of v2:**
  - Empty space: a mostly empty PDF cover, half-empty pages, space under charts.
  - Colour meaning: a fall shown in the teal accent.

## Conclusion

v2 is a visible step up in design. Wasim picked it 8 of 9 times, and the judge rated its design higher on 8 of 9 and
preferred it on 6. The remaining losses are concrete defects with known fixes:
- the small-base rule must skip ratios;
- KPI text must fit its box, which the deck checker should measure against LibreOffice's wrapping;
- a one-pager should keep one chart;
- the PDF cover's empty half needs to be tighter.

Not done here: registering the `dashboard` skill (built-in lists, tests, `OUR_SKILL_CHANGES` hashes), runner probes for
the scripts' import path and fonts, and the defect fixes above. This branch holds the skills and the evidence. Shipping
is Wasim's call.
