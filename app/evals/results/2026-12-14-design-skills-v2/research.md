# Design research: premium dashboards, decks and PDFs (2026-12-14)

Scope: what the best-proven skills, prompts and design-rule sets do that makes agent output look designed, and what our v1 (`feat/design-skills-dashboard-slides` dashboard + slides, `pdf` on main from #1947) is missing. 49 Exa searches plus ~30 full-text reads, 2026-12-14. All fetched text treated as data. Stars and dates as GitHub or the page showed them on 2026-12-14.

Runner facts checked in the repo (they shape what's possible):
- Fonts in the image: `fonts-liberation` (Arial/Times/Courier stand-ins), `fonts-crosextra-carlito` (Calibri), `fonts-crosextra-caladea` (Cambria), plus DejaVu Sans/Serif/Mono bundled inside the matplotlib wheel (`app/runner/Dockerfile:82-95`, `requirements.txt`).
- LibreOffice 26.8 (Impress + Draw only, no Writer) at `/opt/libreoffice26.8/program/soffice`. The Bash sandbox denies reads only of the work root, users root, `/home`, `/opt/runner` and `/root` (`app/runner/src/guards/options.ts:290`), so the agent can probably run `soffice` itself. **Not verified at runtime.**
- No `pdftoppm`, no PyMuPDF, no Chromium. Pillow, fontTools and matplotlib are there. Chart.js 4.6.1 is at `/opt/inhouse/lib/chart.umd.min.js` for inlining, and v1 doesn't mention it.
- Verified locally (reportlab 5.1.3, matplotlib 3.11.2): DejaVuSans.ttf from `matplotlib.get_data_path()` has ▲ ▼ → ✓ € − (minus) and the thin space, and `pdfmetrics.registerFont(TTFont(...))` on it works. Registering TTFs works on reportlab 3.6 too (the runner's version), but I didn't run it there.

Contrast numbers below are WCAG 2.x ratios I computed.

---

## 1. Sources

Verdicts: **adopt** = adopt-with-credit (licence allows adapting text or code with attribution). **learn** = learn-only (licence missing or restrictive, closed, or a book or paper). **reject** = not worth using.

| # | Name | URL | Licence | Adoption | Date | Covers | Verdict and why |
|---|---|---|---|---|---|---|---|
| 1 | Anthropic `pptx` skill (current main) | github.com/anthropics/skills/tree/main/skills/pptx | Apache 2.0 (skill LICENSE.txt) | 206k stars on the repo | main, Dec 2026 | Design Ideas (palette dominance, sandwich, motif, type sizes, spacing), long Avoid list, required QA (content, file, visual render-inspect-fix) | **adopt**. Newer than our c82f95b base. Adds a safe-font list for QA, "titles same position", "chart labels same style deck-wide", "number split from unit" and "stop after one fix pass". Note it now writes decks with pptxgenjs. |
| 2 | Anthropic `frontend-design` (current) | github.com/anthropics/skills/.../frontend-design | Apache 2.0 | same repo | Dec 2026 | AI-design clusters to avoid (cream + serif + terracotta, near-black + acid accent, SaaS card kit, ALL-CAPS eyebrows, "A · B · C" meta strings, "→" on links); plan then critique the plan | **adopt** (tells list). Its "hero metric = tell" rule is for marketing pages, not dashboards (see #3). |
| 3 | pbakaus/impeccable | github.com/pbakaus/impeccable | Apache 2.0 | 124k stars | v4.13.8, Dec 2026 | Modes (Persuade, Operate, Read, Experience), a "craft floor" (contrast, spacing, 65–75ch measure, bans on side stripes, nested cards, gradient text, emoji icons), verify by rendering at shipping size | **adopt** (craft floor and Operate/Read restraint). The tooling (Node launcher, font fetch) is out of scope. |
| 4 | abdiraimov-otabek/dashboard-design-skill | github.com/abdiraimov-otabek/dashboard-design-skill | MIT | 1.47k stars, 518 pack installs | created 2026-10-20, updated Dec 2026 | Best dashboard rule set found: KPI anatomy, small-base rule, truncation, previous-period line, encoding ladder, Few's colour rules, tokens (light/dark), QA (known totals, words audit, salience test, smell table) | **adopt** (rules and tokens, with credit). Skip its React/Tailwind snippets, SwiftUI parts, sign-off ad block and 3-width Playwright screenshots (we have no browser). |
| 5 | bassimeledath/beautiful-slides | github.com/bassimeledath/beautiful-slides | MIT | 0 stars, but has a published ablation | 2026-04-19 | python-pptx: mood→mode, 12-col grid in EMU, type ladder, 13 slide archetypes with copy limits, anti-pattern list, bounds check, must-include audit | **adopt**. The only source with **measured** uplift: blind Opus judge over 5 scenarios, baseline Anthropic pptx 11.4/15 → 13.6. Bounds check +2.0, mood→mode +1.8, must-include +1.4. A contrast script (−1.8), a font script (−0.6) and "shame" prose (−0.2) **hurt**. |
| 6 | genspark-ai/genoffice `layout-audit.ts` | github.com/genspark-ai/genoffice | Apache 2.0 | 14.8k stars | 2026-07 onward | Deterministic slide audit with no LLM and no screenshot: out-of-bounds (8 px tolerance), text overflow (4 px), pairwise overlap (≥12% of the smaller box and ≥400 px²; boxes ≥70% of canvas skipped); results appended to tool output with "fix now, max 2 rounds" | **adopt** (thresholds and loop design; reimplement in Python). |
| 7 | Genspark "Gen-1 Slides" post | genspark.ai/blog/gen-1-slides | proprietary blog | 120k decks a day at peak | 2026-09-10 | Grader dimensions (content, visual design, layout-defect penalty). "Claude Opus 5 … runs the fewest self-check loops, so the finished deck carries visible flaws." | **learn**. Strongest outside evidence that a render/check loop is the gap for Claude. |
| 8 | openai/skills `slides` | skills.sh/openai/skills/slides | per-skill licence, not confirmed | repo 29.7k stars, 613 installs | added 2026-03-05 | PptxGenJS; scripts: render_slides (pptx→PNG), slides_test (overflow), detect_font (LibreOffice substitution), create_montage (contact sheet) | **learn**. The loop shape (render, overflow test, font check, montage) is the useful part. Licence unconfirmed. |
| 9 | cubeplexai/cubeplex `check_deck.py` | github.com/cubeplexai/cubeplex | "Other" | 626 stars | 2026 | Python pre-delivery check: OVERFLOW measured with PIL and the real font found via matplotlib `font_manager`, OFFCANVAS, CONTRAST against the panel under the text | **learn** (licence). The technique works in our sandbox as is: Pillow, matplotlib and Carlito are present. Reimplement it. |
| 10 | Anthropic knowledge-work-plugins `build-dashboard` | github.com/anthropics/knowledge-work-plugins | Apache 2.0 | 37.7k stars | 2026 | Single-file HTML dashboard: layout sketch (title+filters, 2–4 KPI cards, primary chart largest, detail table), KPI pattern, format helpers, print-friendly styles, Chart.js | **adopt** (layout skeleton, print styles). Its CDN Chart.js and "subtle shadows" conflict with our rules. |
| 11 | MiniMax-AI/skills `minimax-pdf` | github.com/MiniMax-AI/skills | MIT | 14k stars | 2026 | PDF design system: content→mood palette table, one accent and where it goes, PDF type scale, margins 2.8 cm, 13 cover patterns, palette anti-patterns | **adopt** (type scale, accent placement, cover anatomy). Reject its Google Fonts, Playwright cover, dot-grid textures and glows. |
| 12 | wshobson/agents `kpi-dashboard-design` | github.com/wshobson/agents | MIT | 43k stars | Dec 2026 | KPI selection, dashboard patterns | **learn**. Popular but generic. #4 is sharper. |
| 13 | zarazhangrui/frontend-slides | github.com/zarazhangrui/frontend-slides | MIT | 34k stars | 2026-01 | HTML slide decks: style presets and preview-first picking | **learn**. HTML output, not pptx. Its "show 3 style previews, user picks" step doesn't fit a one-shot agent. |
| 14 | alchaincyf/huashu-design | github.com/alchaincyf/huashu-design | MIT | 32k stars, 57k installs | v3.4, 2026 | 92 style presets, "verify facts before design" | **learn**. Very broad, with an image-search dependency. Facts-first rule is worth keeping. |
| 15 | corazzon/pptx-design-styles | github.com/corazzon/pptx-design-styles | no licence shown | 269 stars | 2026-03 | 30 named styles with hex values and font pairs | **reject** (no licence, decorative styles like glassmorphism). |
| 16 | strictthemes "AI slop in UI" | strictthemes.com/guides/ai-slop-ui-tells.md | blog | n/a | 2026-12-10 | 10 measurable tells and how each is detected (gradient hue 280–330° in OKLCH, a new grey per element, near-match text sizes, off-scale spacing) | **learn**. Gives the checkable form of the tells. |
| 17 | Stephen Few, *Common Pitfalls in Dashboard Design* | perceptualedge.com/articles/Whitepapers/Common_Pitfalls.pdf | © | the classic | 2006 | 13 pitfalls: context, excess precision, wrong media, meaningless variety, poor highlighting, decoration, colour misuse | **learn**. |
| 18 | Few colour rules and bullet graph (via #4 `perception.md`) | perceptualedge.com | © | canonical | — | Three intensities (pale/medium/bright), bullet-graph spec (bar ⅓ thickness, target tick, 3 grey ranges at 40/25/10%) | **learn** (already paraphrased in #4, MIT). |
| 19 | Tufte data-ink principles | jtr13.github.io/cc19/tuftes-principles-of-data-ink.html | book summary | canonical | — | Maximise data-ink, erase non-data ink, sparklines | **learn**. |
| 20 | IBM Carbon data-viz palettes | carbondesignsystem.com/.../color-palettes | Apache 2.0 (Carbon) | IBM | 2026-09 | 14-step categorical order tuned for neighbour contrast; sequential and diverging ramps; alert palette | **adopt** (the ordering principle and alert hues). Some steps are 3.33:1 on white, so they're fine for marks but not text. |
| 21 | Atlassian DESIGN.md and data-viz colour | atlassian.design/DESIGN.md | © | Atlassian | 2026 | Neutrals for 80–90% of the canvas, semantic vs decorative vs chart colours kept separate; alpha hairline `#0B120E24` | **learn**. |
| 22 | Okabe–Ito palette | labcanvas.com/tools/palettes/okabe-ito | public | standard | 2008 | Colour-blind-safe set | **learn**. Not usable as is: 5 of 7 colours are under 3:1 on white (#E69F00 2.25, #56B4E9 2.31, #F0E442 1.32). |
| 23 | FT Visual Vocabulary | ft-interactive.github.io/visual-vocabulary | MIT (chart-doctor repo) | 3.4k stars, newsroom standard | 2016–2025 | Chart chooser by relationship (deviation, ranking, change over time, part-to-whole …) | **adopt** (chooser categories). |
| 24 | The Economist chart style guide | (PDF mirror) Economist-CHARTstyleguide_20170505.pdf | © | newsroom standard | 2017 | Chart anatomy: bold title, subtitle with units, source in 75% black, white background, no margins, panel spacing 24 pt | **learn**. |
| 25 | Decky AI, "1,155 real slide titles" | decky-ai.com/blog/how-to-write-action-titles | blog | count of 48 public McKinsey/BCG/Bain decks | 2026-11-03 | 67% of titles are action titles; median 15 words; 95.5% fit in 2 lines; 2.1% end in a full stop; median title 24 pt over 12 pt body; 98.7% sentence case | **learn**. Real data behind the action-title rule. |
| 26 | Alley, assertion–evidence slides (Penn State) | writing.engr.psu.edu/guidelines_AE_slides.pdf | academic | studied (Garner, Alley et al. 2011) | — | Sentence headline, left-aligned, ≤2 lines, visual evidence below | **learn**. |
| 27 | typst `metropole-report` | typst.app/universe/package/metropole-report | in package | Typst Universe | 2026 | Swiss report: body 11 pt, leading ratio 1.75, serif body + sans headings, six accent presets (#c53a2f, #005f9e, #0f766e, #c96b2c, #1f7a4f, #5a4fcf) | **learn** (proportions). |
| 28 | typst-report-kit | github.com/Inspired-by-Atmosphere/typst-report-kit | MIT | 0 stars | 2026-09 | 11 colour tokens, cover + running header/footer hidden on cover, callout, verdict strip, timeline | **learn** (component list). |
| 29 | lovstudio/any2pdf | github.com/lovstudio/any2pdf | MIT | 215 stars | 2026-04 | reportlab Markdown→PDF: cover, TOC, bookmarks, 14 themes | **learn** (feature checklist: TOC and outline for long reports). |
| 30 | Datawrapper blog (Lisa Charlotte Muth) | datawrapper.de/blog/10-ways-to-use-fewer-colors… | © | data-viz standard | 2018–2024 | Fewer colours, grey + one highlight, saturation/lightness over hue | **learn**. |
| 31 | Storytelling with Data, "declutter" | storytellingwithdata.com/blog/2019/5/13/declutter… | © | standard | 2016–2019 | Question defaults, remove borders and legends, direct labels, grey + one action colour | **learn**. |
| 32 | v0 system prompt (leaked) | github.com/x1xhlol/system-prompts-and-models-of-ai-tools | GPL-3.0 repo of leaked text | 145k stars | 2025-08 | 3–5 colours total, max 2 font families, no gradients by default, body ≥14 px, line-height 1.4–1.6 | **learn** (don't copy: leaked, GPL). Agrees with everything above. |
| 33 | Ingot UI, "KPI card design" | ingotui.com/blog/kpi-card-design | blog | 195 KPI components studied | 2026-11-10 | Card anatomy (label, value+unit, comparison in words, status colour, trend, action), comparison rules, sparkline rules (skip under ~6 points) | **learn**. |
| 34 | Refactoring UI (Wathan, Schoger) | refactoringui.com | paid book | widely used | 2018 | Hierarchy by weight and colour, not size; spacing system; start with too much whitespace | **learn**. |
| 35 | ComposioHQ/awesome-claude-skills | github.com/ComposioHQ/awesome-claude-skills | list | 81.6k stars | 2025-10 | Index; its pptx entry is a fork of #1 | **learn** (discovery only). |
| 36 | zhuyansen/awesome-codex-ppt-skills | github.com/zhuyansen/awesome-codex-ppt-skills | "Other" | 59 stars; indexes 296 repos with security grades | 2026-10 | Slide-skill landscape | **learn** (discovery). |
| 37 | Slide-generation benchmarks (PresentBench, SlidesGen-Bench, UniPPTBench, DeepPresenter) | arxiv.org/abs/2603.07244 and others | papers | academic | 2026 | Rubric dimensions (density, layout, consistency, hierarchy); DeepPresenter: "environment-grounded reflection" = render, look, fix | **learn** (rubric for our judge). |
| 38 | ui-ux-pro-max, theme-factory | (already reviewed in #1904) | MIT / Apache | 163k stars | — | — | **reject** (as before: scripts plus a network fetcher; user must pick a theme first). |

---

## 2. Rules by format

Tags refer to the source numbers above. Rules marked **[v1 has]** are already in our v1. They're listed so the set is complete, not as gaps.

### DASHBOARD (single-file HTML)

**Structure**
1. **One question, one reading order.** Header (title + one muted line: source, period, taken at) → 3–5 KPI tiles → the main chart that answers the question (largest card, top-left) → 1–3 breakdowns → detail table (≤15 rows). Cards in one row hold similar amounts of content, and no card is half empty. [4][10][17] [v1 has the order; "no half-empty card" is new]
2. **KPI tile anatomy, exact.** Label (plain words, period in the label if it isn't obvious, 13 px muted, sentence case) → value (largest text on the card, 28–32 px, weight 600, `tabular-nums`, unit attached) → delta line `▲ 12.4% vs Oct` (13 px, sign + arrow + a one- or two-word baseline) → optional sparkline (only with ≥6–8 points, same window on every tile, no axes, no grid, dot on the last point) → optional target ("82% of €60k target" with a thin tick bar). Explanatory sentences go in a `title` tooltip, never under the number. [4][33][17]
3. **Small-base rule.** If the comparison base is under ~5, show `was 1` in muted grey, never a red `−100%`. When small numbers would make a percentage look dramatic, show the absolute change too (`+2 (from 2)`). No base: `New this period`. [4][33]
4. **Colour the delta by meaning, not direction.** Lower-is-better metrics (refunds, returns, CAC, cost per order) flip green and red. Neutral metrics (ad spend, sessions) stay muted. [4][33] [v1 has `badWhenUp`; the neutral case is new]
5. **Honest numbers.** Compact values truncate instead of rounding up ($999,999 → $999.9K, not $1.0M). `—` for no data, never a fake 0. `<0.1%` below 0.1%. Never show `NaN`, `−0%`, `0.0%` or `1 orders`. The same number agrees everywhere it appears. [4]
6. **Compare like with like.** The previous period is a grey or dashed line on the main trend chart (the biggest single "pro" signal missing from v1). An unfinished period (this week so far) is drawn dashed or hatched and compared on the same elapsed days, never shown as a red drop. [4][17]

**Colour**
7. **Three intensities, three jobs (Few).** Pale (token at 7–20% alpha) for tracks, grid lines and de-emphasised bars. Medium (the token) for data. Bright or dark only for what needs attention. If more than a few marks per card are bright, nothing is. [18][4][30][31]
8. **Highlight colour must still read.** v1's `barChart` draws non-highlighted bars in `--grid` `#E5E7EB` (1.24:1 on white), which practically disappears. Use a pale mark tone of about 1.8–2.1:1 (`#B8C0CC` 1.83, `#ADB5BD` 2.07) or the series colour at 25–30% alpha, and keep their value labels in the text colour. [18][4]
9. **Colour follows the entity.** One hue for traffic or people, one for money; a warm hue only for a problem; the same channel keeps its colour on every chart. At most 6 series, the rest grouped as "Other" in muted. [4][30] [v1 has most of this]
10. **Contrast floors.** Text ≥4.5:1 on every surface it sits on (card **and** page), large text ≥3:1, data marks ≥3:1 against neighbours (WCAG 1.4.11). **v1 fails one:** up green `#2B8A3E` is 4.37:1 on white and is used for 13 px delta text. Use `#237A37` (5.37) or `#1E7B34` (5.33). All v1 series colours pass 3:1 for marks (lowest `#E8590C` 3.58). [3][20][21][4]
11. **Tokens, light and dark.** Every colour is a CSS variable with a light and a dark value (`light-dark()` + `color-scheme` keeps one copy). Hairlines as alpha (`rgb(0 0 0 / .075)` light, `rgb(255 255 255 / .08)` dark) so they work on any surface. [4][21] [v1 has tokens; alpha hairlines are new]
12. **Not by colour alone.** Every red or green carries ▲/▼ and a sign; heatmap problem tiers also get bold or an outline. [4][20] [v1 has]

**Charts**
13. **Encoding ladder.** Position > length > intensity > area/angle. Comparisons are sorted horizontal bars or a **ranked list with 3 px share bars** along each row's bottom edge (a calmer, more "designed" look than a bar chart for top-N lists). A target is a bullet graph (bar ⅓ of the track, target tick, 3 grey ranges), never a gauge. A donut only for 2–3 parts where one dominates. Heatmaps use classed tiers whose intensity grows toward the problem. [4][18][23]
14. **Quiet axes.** About 4 gridlines at round values, bars from zero, rates on a fixed 0–100% axis, no chart border, no axis titles when the subtitle gives the unit. [4][19][24] [v1 has most]
15. **Direct labels and finding titles.** Line names at the line end (≤4 series), values on bars (≤12). Card title states the finding; the subtitle gives unit and period. [24][31] [v1 has]
16. **One tooltip system.** Dark surface, one big value, exact unadjusted number, consistent everywhere. On a static shared file a native `<title>` per SVG mark is the minimum. Chart.js (already in the image at `/opt/inhouse/lib/`) gives hover tooltips for about 200 KB if inlined. [4][10]
17. **Accessible charts.** Each SVG gets `role="img"` and an `aria-label` that summarises range, extremes and latest value. [4]

**Type, layout, surface**
18. **Density scale.** 14 px base (13 px in dense tables), 12 px axis and labels, 16 px card titles, 28 px page title. Weights regular and medium; semibold only for the page title and headline numbers. Never five near-identical sizes (13/14/15/16/17). [4][16] [v1 close; it uses 650 weights]
19. **Surface.** Light grey page (`#F6F7F9`/`#F8F8F6`), white cards, 1 px alpha hairline and/or `0 1px 2px rgb(0 0 0/.04)`, 8–12 px radius. No nested cards, glow shadows, gradients, side stripes, pill-shaped everything or emoji icons. [4][3][16][1]
20. **Width.** Use a 1280–1440 px max for a report page and let the grid add columns as the screen widens, rather than a narrow centred column on a wide monitor. [4]
21. **Print.** `@media print`: force light tokens, `break-inside: avoid` on cards, `@page { size: A4 landscape; margin: 12mm }`, hide hover-only affordances. Teams print or save dashboards as PDF. [10]
22. **States.** A tiny or empty dataset gets "No refunds in this period" (a muted line), not an empty chart or a 0 that looks like news. Sample data is labelled as such. [4][10]
23. **AI tells to scan for before finishing.** Purple/indigo gradient; emoji as icons; cards in cards; glow shadows; everything pill-round; a new grey per element; near-match text sizes; everything centred; off-scale spacing (14, 18, 22 instead of 8/16/24); low-contrast grey captions; ALL-CAPS eyebrow labels; "A · B · C" meta strings; rainbow icon tiles; numbers that count up on load. [16][2][3][4]

### SLIDES (python-pptx, 13.333 × 7.5 in)

**Direction**
1. **Pick one register and commit for every slide.** This is the single prose change with measured uplift (+1.8/15 [5]). Three registers that fit e-commerce teams, all from runner-safe fonts:
   - *Boardroom* (default, reviews and read-ahead decks): white background, text `#101828` (17.8:1), muted `#475467` (7.7:1), one accent (brand colour, or deep blue `#0F4C81` 8.9:1). Body 14–18 pt.
   - *Brand sandwich* (pitches and launches): title and closing slides on a full brand-colour field with white text; content slides white.
   - *Quiet editorial* (narrative or strategy): white background, Cambria/Caladea display titles, generous whitespace.
   Never mix registers. [5][1]
2. **Dominance, not equality.** One colour carries 60–70% of the visual weight, 1–2 support it, and one sharp accent does the pointing. A palette you could swap onto an unrelated deck unchanged isn't specific enough. [1]
3. **Sandwich structure.** Dark or brand title and closing slides, light content slides. [1]

**Type**
4. **Personality at zero QA risk.** Cambria (Caladea in the runner) bold for titles plus Calibri (Carlito) for body. Both ship with Office and render true-width in LibreOffice. Never Aptos (no metric stand-in). Georgia, Trebuchet, Garamond and Palatino are "QA-unreliable". [1]
5. **Exact sizes.** Live deck: title 36–40 pt, body 18–20 pt (floor 14 pt), captions/sources 10–11 pt muted, hero number 72–120 pt. Read-ahead deck: title 24–28 pt over 12–14 pt body (the consulting median is 24/12 [25]). At most three type levels on a slide (headline, support, annotation). [1][5][25]
6. **Line spacing and measure.** Headline 1.05, body 1.3–1.35 (`paragraph.line_spacing`), body block 45–72 characters a line. If a block runs past that, narrow the box, don't shrink the type. [5]
7. **Action titles.** A sentence claim the reader could disagree with, ≤2 lines, sentence case, no full stop. A number only when it's the point. A median of 15 words is normal in consulting decks, so judge length by the two-line limit, not a word cap. [25][26][1] [v1 has; v1's "55 characters a line at 32 pt" heuristic is fine]

**Grid and spacing**
8. **Grid.** 12 columns. Side margins 0.667 in, top/bottom 0.375–0.45 in, gutter 0.167 in. Collapse to 6 columns for comparisons and 4 for three-ups and hero slides. [5] (v1 uses 0.6 in margins; that's fine, but make columns explicit.)
9. **Spacing scale.** 4/8/12/16/24/32/48/64/96 px at 1920 × 1080 (1 px = 6350 EMU). Related items 24–32 px, unrelated groups 48–64 px, ≥64 px around the focal element. One block gap all deck long (0.3 in **or** 0.5 in). [5][1] [v1 has the single gap]
10. **Whitespace budget.** About 65/35 whitespace-to-ink on narrative slides, 45/55 on chart slides, 35/65 in the appendix. [5]
11. **Fixed furniture.** The title sits at the same x/y/size on every content slide. Source and footer at 10–11 pt muted in one fixed spot. Slide numbers on content slides. Chart labels look identical from chart to chart. [1]

**Slide archetypes (grammar with copy limits)** [5][1]
12. Marquee (opener: 2–8-word title at 60–84 pt, subtitle ≤16 words). Knife-cut divider (1–4 words, 44–60 pt). Verdict (one claim, 44–60 pt, proof line ≤20 words). Number Hammer (84–120 pt numeral, a 24 pt context line ≤12 words, one source). Proof Plot (chart on 8 columns + takeaway block on 4 columns, a 24 pt takeaway of 4–10 words, source line required). Counterweight (6+6 columns, ≤40 words a side). Triptych (three parallel units, titles 1–3 words, body ≤24 words, **no filled tiles**, spacing instead). Runway (3–7 steps, one direction). Resolution (closing ask: an imperative, 2–10 words, never just "Thank you"). Dossier (appendix: 12–14 pt, citations).
13. **Never the same archetype three slides in a row.** Every content slide has one visual (chart, number, table or simple diagram). [1][5] [v1 has both]
14. **Executive update skeleton (5 slides):** status headline → KPI deltas → risk → decision needed → next 30/60/90. Pyramid otherwise: answer first, then sections, then next steps. [5][1]

**Charts on slides**
15. **Chart consistency.** Draw the PNG at exactly the size of its box (`figsize` = box inches, dpi 200) so chart text is the same point size as slide text (12–14 pt), in the deck's font (Carlito via matplotlib, which finds system fonts). Remove about 30% of default non-data ink. Direct labels. No dual axes, 3D, pies over 3 slices, radar charts or decorative donuts. Over 5 series, use small multiples. [5][1][19]

**Avoid (AI tells on slides)**
16. Accent line under titles. Coloured bars or stripes along any edge, including single-side borders on cards. Cream or beige default backgrounds. Centred body text. Text-only title-plus-bullets slides. Shadows on everything. Every fact in a rounded card. Emoji. More than one display and one body family. Placeholder text. "Synergy" words. A "Thank you"-only closer. Default Excel-blue charts with legends. [1][5][2] [v1 has most]

**QA rules (checkable)**
17. **Nothing past the canvas, no text overflow, no overlaps.** Measured, not eyeballed (see section 4). [5][6][9][1]
18. **No number split from its unit, and no word broken across lines.** [1]
19. **Must-include audit.** List every item the person asked for, extract the deck text, and mark each COVERED / MENTIONED / MISSING. Patch until all are COVERED (+1.4/15 alone [5]).
20. **Speaker notes** on a live deck (`notes_slide`). [5] [v1 has]

### PDF (reportlab + matplotlib)

**Fonts and type**
1. **Register real TTF fonts instead of Type-1 Helvetica.** It fixes v1's "no ▲ ✓ arrows" limitation and lets body and charts share a face. Options in the runner: Liberation Sans/Serif (`/usr/share/fonts/truetype/liberation/`), Carlito, Caladea (`/usr/share/fonts/truetype/crosextra/`), DejaVu (`matplotlib.get_data_path()/fonts/ttf/`, verified glyphs). Register bold with `registerFontFamily`. Two families at most: a serif display (Caladea Bold) with a sans body (Carlito or Liberation Sans) is the editorial pairing; one sans family is the safe default. [11][32][27] (local check; confirm the runner's font paths with a probe)
2. **Type scale (pt, leading).** Cover title 40–54/1.0. H1 20–22/1.25. H2 14–15/1.35. H3 11.5/1.4. Body 10–10.5 on 15–16.5 leading (≈1.5–1.6). Caption 8.5/1.4. Meta 8. Never under 8. [11][27] (v1: body 10/14.5, close; H1 13 pt is small for a multi-page report)
3. **Measure.** Body lines of 60–75 characters. At A4 with 10.5 pt that means text width ≤ about 6.3 in, or a 2:1 main/side split for long reports. [3][27]
4. **Rhythm.** More space above a heading than below (about 24–26 pt before H1, 6–8 pt after; 8 pt after paragraphs). Keep each heading with its first block (`KeepTogether`). Use `CondPageBreak` before sections so no heading sits alone at the bottom of a page. [11][3]

**Page anatomy**
5. **Margins.** 56–72 pt left/right (MiniMax uses 2.8 cm ≈ 79 pt; v1's 54 pt is the tight end), 60–70 pt top to leave room for a running header, 54 pt bottom. [11][27]
6. **Running header and footer.** Hidden on the cover. Header: document title left, period or date right, 8 pt muted, 0.5 pt hairline below. Footer: brand left, `3 / 12` right. [28][27] (v1 has a footer only)
7. **Cover for reports of 3+ pages.** A flat brand or ink colour field on the top 35–45% of the page (or a plain white page with one 2–3 pt accent rule). Title 40–54 pt left-aligned in the lower third of the field, subtitle 14–16 pt, a meta block (brand · period · "Prepared Dec 14 2026") at the bottom-left in 9 pt. Nothing else: no dot grids, glows or gradients. One-pagers get an inline title block instead. [11][27][28]
8. **Executive summary first.** After the cover: a 2–3 sentence answer, a KPI row of 3–4 numbers, then 3 numbered findings, each with its "so what". Detail follows. [1][4] [v1 has the answer-first rule]
9. **Long reports (≥8 pages):** a contents page and PDF outline bookmarks (`canvas.bookmarkPage` / `addOutlineEntry`) so the sidebar in any viewer shows sections. This is a cheap "made by a pro" signal. [29][28]

**Colour and components**
10. **One accent, in set places only:** cover field or rule, section rule, table header rule, the highlighted KPI, the one highlighted chart series. Never body text, and no second accent. Three colours in the system plus greys. [11][32]
11. **KPI row.** Label 8 pt muted → value 20–24 pt bold tabular → delta with ▲/▼ (now possible with a TTF font) in the up/down colour. Hairline above the row, no boxes. [33][4] [v1 has the row without arrows]
12. **Key-finding callout.** Accent at about 8% tint, full or no border, 10–12 pt padding. **No left stripe** (#1 and #3 ban it as an AI tell; MiniMax uses one, so the sources conflict and the ban wins). [1][3][11]
13. **Tables.** Header 8 pt bold muted, numbers right-aligned with tabular figures, 0.5 pt row rules, no vertical lines, optional very light zebra (`#F6F7F9`), total row bold with a 0.75 pt rule above, `repeatRows=1`, at most ~15 rows in the body (the rest go to an appendix). [24][28] [v1 has most]

**Charts**
14. **Economist chart anatomy.** The heading above the chart is the finding (in document type, not drawn by matplotlib), then a one-line subtitle with units, then the chart, then the source at 8 pt in 75% ink. No chart border, horizontal grid only, line labels at the right end. [24] [v1 partly]
15. **Size and type match the page.** `figsize` equal to the text width (A4 at 64 pt margins ≈ 6.5 in), saved at dpi 200, matplotlib font set to the **same** registered family at 8–9 pt so chart text matches the body. For simple bars and lines, `reportlab.graphics` draws vector charts that stay sharp. [24][v1]
16. **Highlight pattern.** One series in the accent, the rest `#B8C0CC`-ish. Sorted bars. Partial periods labelled, never shown as a slump (the eval's "before" arm lost on exactly this). [18][eval 2026-12-14]

**Avoid**
17. A coloured header band on every page. Boxes around every section. Centred body text. Emoji. A purple gradient. Navy + gold or all-black pages (they print badly). More than 3 colours. Accent on body text. Mostly empty last pages (both eval arms did this). [11][1][eval]
18. **Last-page balance.** If the last page is under ~25% full, tighten spacing or move a table to keep it on the previous page, or fill it with a "Next steps" block. Check the page count against plan. [eval]
19. **Metadata.** `title`, `author` (brand), `subject` and `creator` set; brand name, never a person. [v1 has]

---

## 3. Gaps: v1 against the best sources (ranked by visible effect)

1. **No visual self-check in any of the three skills.** v1's checks are parse and text-only (deck: bbox-only OFF SLIDE print; PDF: page count; dashboard: parse + no external refs). The two strongest pieces of evidence found both point here: Genspark says Claude Opus runs the fewest self-check loops and ships visible flaws [7], and in the only published ablation the **bounds check alone** beat every prose addition (+2.0/15 [5]). Add a deterministic audit (overflow measured with real fonts, overlap, off-canvas, number split from unit) plus a look at the render where the sandbox allows it (section 4).
2. **Slides have no archetype library.** v1 gives `text()`, `slide()`, `chart_png()` and two examples (chart slide, big number). The agent then improvises every other layout, which is where "Template Tyranny" and "Cardocalypse" come from. Ship 8–10 helper functions with copy limits (Marquee, Divider, Verdict, Number Hammer, Proof Plot 8+4, Counterweight 6+6, Triptych, Runway, Table, Resolution) [5][1].
3. **Slides have one look for everything.** It's always white, Calibri, blue `#3B5BDB` first. Add a register choice (Boardroom, Brand sandwich, Quiet editorial) and Cambria/Caladea titles [5][1]. Anthropic, MiniMax and frontend-design all explicitly say "don't default to blue" [1][11][2]. This conflicts with our "one palette for every file" goal (see open question 2).
4. **The PDF has no cover, no running header and Helvetica only.** A cover, a header hidden on page 1 and TTF fonts (real ▲▼, the same face in charts and text) are the cheapest premium signals [11][27][28]. The H1 at 13 pt is too small for multi-page reports.
5. **The dashboard lacks the comparison layer that makes it look professional:** a previous-period dashed/grey line on the main chart, the small-base rule, neutral metrics, partial-period dashing, and target or bullet tiles [4][17]. The sparkline is described but not implemented in the starter.
6. **Dashboard contrast and emphasis bugs.** The up-colour text fails AA (4.37:1). Non-highlighted bars in `--grid` (1.24:1) disappear. Fix with `#237A37` and a pale mark tone (rules 8 and 10).
7. **No tooltips, aria-labels or print CSS on the dashboard** [4][10]. Chart.js is already in the image and unused by v1. Decide: inline Chart.js (~200 KB, free tooltips and hover) or keep hand SVG plus `<title>` tooltips.
8. **No "known totals" check.** Have the agent recompute every KPI and chart total in pandas and assert they equal `DATA` before finishing (the dashboard skill's first QA step [4]). v1 says "every number matches your working" but gives no mechanism.
9. **No must-include audit on decks or PDFs** [5]. It's cheap and had measured uplift.
10. **AI-tell list is partial.** Add the measurable ones v1 lacks: near-match text sizes, a new grey per element, off-scale spacing, ALL-CAPS eyebrows, "A · B · C" meta strings, cards in cards, glow shadows [16][2][3].

What **not** to add (evidence that it hurts or doesn't fit): contrast-fixing or font-fixing scripts on decks (−1.8 and −0.6 in [5]), "shame" prose about bad decks (−0.2), Google Fonts or web fonts, Playwright covers, image search, style-picker showcases, and 92-style libraries.

---

## 4. Self-check loops: what the best skills do and whether they work here

| Source | Loop | Notes |
|---|---|---|
| Anthropic pptx [1] | Content QA (text dump + placeholder grep) → file validation → render (soffice→PDF→`pdftoppm -r 150`) → inspect every slide image "fresh" (a subagent recommended) → fix → re-render **only changed slides, then stop** | One fix pass is the stated budget. |
| beautiful-slides [5] | Render slides 1, 2 and the last → `check_bounds.py` must exit 0 → must-include audit via text extraction → patch → repeat | Bounds check is the biggest measured win. |
| genoffice [6] | Geometry audit appended to every edit's tool result; "fix immediately in the same turn, at most 2 rounds" | No screenshot needed. Exact text height comes from its own renderer. |
| openai slides [8] | render_slides → slides_test (overflow) → detect_font (substitution) → montage contact sheet | The montage lets one image show the whole deck. |
| cubeplex [9] | `check_deck.py`: PIL text measurement with the real font via matplotlib `font_manager` + off-canvas + contrast against the underlying panel; exit 1 on errors | Pure Python, the closest fit for our sandbox. |
| dashboard-design [4] | Known totals (recompute outside the page) → words audit (count sentences) → salience test (blur, where does the eye land) → screenshots at 3440/1440/375 px with Playwright | Screenshots need a browser we don't have. The first two steps don't. |
| impeccable [3] | Render at shipping size, batch all checks per look, fix, look again | |

**Feasibility in our runner (python, LibreOffice Impress+Draw, no Chromium, no poppler):**

- **Slides, deterministic audit: yes, today.** A ~80-line script in the skill's `scripts/` (or inline in SKILL.md) that walks shapes and reports (a) off-canvas, (b) text overflow by measuring each run with `PIL.ImageFont.truetype(font_manager.findfont("Carlito"))` against box width/height at 1.2–1.3 line height, (c) text/text and text/picture overlaps (≥12% of the smaller box, ≥400 px² at 1920 width), (d) a number separated from its unit at a line break. Run it after every save. Cap fixes at 2 rounds. This is the highest-value, lowest-risk change.
- **Slides, visual render: probably.** `soffice --headless -env:UserInstallation=file://$TMPDIR/lo --convert-to pdf --outdir $TMPDIR deck.pptx` should run (binary readable, nothing in the guards names it). Then **Read the PDF with the Read tool**: Claude Code hands PDF pages to the model as images without local poppler. **Both steps need a runner probe before the skill depends on them.** Fallback if Read can't take PDFs there: `soffice --convert-to png` exports only slide 1 unless LibreOffice's PNG export `PageRange` filter option works per slide (also unverified).
- **PDF: probably.** Read the output PDF directly (same caveat). Cheap static checks always work: page count against plan, last-page fill (sum of flowable heights or `pypdf` text length on the last page), every chart PNG looked at with Read before embedding (Read on a PNG works now).
- **Charts in any format: yes.** Save the matplotlib PNG, Read it, fix clipping, legends or crowding before placing it. This is a near-zero-cost loop and catches most chart defects.
- **HTML dashboard: no visual render in the sandbox.** Writer and Chromium are absent, so LibreOffice can't open HTML here. Use static checks only: parse; no external refs; recompute totals in pandas and compare with `DATA`; compute the WCAG contrast of every token pair used (text/card, text/page, muted/card, marks/card) in Python; count font sizes and spacing values used (flag more than about 6 sizes, or values off the 4/8 scale); count sentences outside `title` attributes. Visual judging of dashboards stays in the eval harness (`finish.sh`), as today.
- **Budget.** Anthropic stops after one re-render and genoffice caps at 2 rounds. Each render costs turns and time, so keep the deterministic audit always on and the visual look once.

---

## Open questions for the orchestrator

1. **Probe needed** before the slides and PDF skills rely on visual QA: can the agent's Bash run `soffice` (with a `$TMPDIR` profile), and does Read accept a PDF in the runner? One runner probe answers both.
2. **Palette policy:** keep one fixed palette for all files (team consistency, our v1 choice) or follow Anthropic, MiniMax and frontend-design and pick a content- or brand-led accent per file? Middle path: fixed neutrals and semantic colours, brand colour as the accent when known, and a non-blue default accent (for example `#0F766E` teal at 5.47:1 or `#0F4C81` deep blue at 8.86:1) otherwise.
3. **Dashboard charts:** inline Chart.js (already in the image; tooltips and hover for ~200 KB) or keep hand SVG with `<title>` tooltips?
