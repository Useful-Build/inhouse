# Design skills: with vs without (2026-12-29)

## Question

Do two new built-in skills, `design-taste` (overall taste, fewer generic tells) and `visual-design` (pages, dashboards, decks and PDFs), make the agent's visual work clearly better? Wasim asked for a with vs without eval on his subscription, his own blind verdict, and to ship them only if they clearly win.

## What ran

- **Tasks:** 12 invented tasks on one sample shop: 3 dashboards, 3 decks, 3 PDFs and 3 HTML pages (`tasks.json` in the eval workspace).
- **Models:** Claude Sonnet 5.6 and Claude Opus 5.6, both at medium effort. That's 24 pairs.
- **Arms:** `without` is the plugin on `main`. `with` is the same plugin plus both skills, and the slides and pdf descriptions point new decks and number-heavy PDFs at `visual-design`.
- **Setup:** headless `claude -p` on the subscription in a clean setup (project settings only, strict MCP config, no memory, no user CLAUDE.md). Python, LibreOffice and the runner's pinned packages were available.
- **Rendering:** pages in Chrome (light and dark), decks and PDFs through LibreOffice.
- **Judge:** one Claude Opus 5.6 judge at high effort saw each pair twice, once with the sides swapped.
- **Wasim:** judged all 24 pairs blind (sides shuffled, arms hidden), plus 3 pairs comparing the first black-and-grey version of the skills with the shipped colour version.

The skills' examples first held answers to three of the eval's own tasks. A fresh Opus check caught this before the runs and the examples were replaced with an invented pottery school.

## Numbers

| | `without` | `with` |
|---|---|---|
| Runs finished | 24 of 24 | 24 of 24 |
| Cost (subscription, API-equivalent) | $7.33 | $9.82 |

The judge cost $6.17. In all 24 `with` runs the agent loaded `inhouse:visual-design`.

**Who won each pair**

| # | Task | Model | Wasim | Judge (both orders) |
|---|---|---|---|---|
| 1 | dash-sales | Sonnet | with | with |
| 2 | dash-sales | Opus | with | with |
| 3 | dash-marketing | Sonnet | with | with |
| 4 | dash-marketing | Opus | with | without (slight) |
| 5 | dash-stock | Sonnet | with | with |
| 6 | dash-stock | Opus | with | without (slight) |
| 7 | html-launch | Sonnet | with | without |
| 8 | html-launch | Opus | without | without (slight) |
| 9 | html-weekly | Sonnet | without | with |
| 10 | html-weekly | Opus | with | without (slight) |
| 11 | html-newsletter | Sonnet | with | with |
| 12 | html-newsletter | Opus | no pick | with |
| 13 | deck-review | Sonnet | without | with |
| 14 | deck-review | Opus | with | with |
| 15 to 18 | deck-pitch, deck-channels | both | with (4 of 4) | with (4 of 4) |
| 19 to 24 | pdf-summary, pdf-reorder, pdf-marketing | both | with (6 of 6) | with (6 of 6) |

- **Wasim:** `with` won 20 of the 23 pairs he picked.
- **Judge:** `with` won 19 of 24, and no pair changed winner when the sides swapped.
- **Agreement:** they agreed on 17 of the 23 pairs.
- **Decks and PDFs:** both picked `with` in all 10 pairs.

**Black-and-grey vs colour** (Opus, Wasim only): colour won dash-sales clearly. The black-and-grey version won deck-review (he called it very close) and pdf-summary.

## What it means

- **The skills clearly win.** On decks and PDFs every vote went to `with`. Dashboards and pages are closer.
- **Where `with` lost:** the judge's losses were all slight. It preferred pages that answer the owner's question in the headline and keep one calm chart, over a denser, more editorial page.
- **Weakest task:** html-launch is the only one both Wasim and the judge gave to `without` (on Opus).
- **Colour:** the colour version stays, by Wasim's rule that the model chooses colours when a brand has none. Three pairs are too few to say more.
- **Blind sheet faults (Wasim):** pairs 10 and 12 showed cut-off pages, and pair 13 hid side B's first slide. Pages were captured in a fixed 1440x2200 window, so longer pages were cut. A rerun should capture the full page.

## Decision

Ship both skills as built-ins in the skills PR (#3091), with the slides and pdf description changes. They join the build loop 3 eval batch.
