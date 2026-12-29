# Designed PDF reports

For a report, a summary or a one-pager with numbers and charts. A letter, form or invoice belongs to the pdf skill.

```python
import sys; sys.path.insert(0, "<skill folder>/scripts")
from reportkit import *
r = Report({"accent": "#2F6B4F", "support": "#D9B45B"}, display="sans")     # your plan's palette; "serif" only when the brand's own type is a serif
story = r.title_block("Evening classes pay for the studio, mornings don't", "bookings.csv, 30 June 2026")
story += [r.lead("..."), r.kpis([...]), r.findings([...])]
story += r.section("Three morning classes run half empty")
story.append(r.chart(None, "Seats filled, June, %", r.bar_chart(names, filled, highlight=weak, fmt="{:.0f}%"), "Source: bookings.csv"))
story.append(r.table(header, rows, total=total))
r.build("outputs/class-review.pdf", story, title="...", subject="...", brand="Fern Street Pottery", period="June 2026")
```

- **One or two pages**: `title_block`, no cover. **Five or more**: `build(cover=dict(title=, subtitle=, answer=, kpis=))`. The cover must carry the answer and its numbers; an empty one fails the check. In between, no cover.
- **Page one answers the question** even if they never turn it: title, lead, key numbers, what to do.
- **A one-pager still needs a chart**, and usually a small table. Aim for a page that's 75 to 95% full.
- **Section headings are findings.** `r.chart(None, ...)` when the heading above already says it.
- `kpis` items: `dict(label=, value=, change=change(cur, prev), base="vs May", good="up")`. Use `good="down"` for costs and refunds and `good=None` for no verdict.
- `callout(title, text)`: one per document, for the recommendation.
- Tables: 15 rows at most, the rest in an appendix. Short tables stay whole, longer ones repeat their header.
- Symbols such as ▲ ▼ ✓ go in with `r.glyph()`, or they print as boxes.
- Colour prints badly in large areas. Keep fields to the cover and the `ground` white, unless it's only read on a screen.

`check.py --pages 3-4` prints how full each page is. Then open the PDF with Read. A page under 60% usually means a chart didn't fit and moved on: make it a little shorter, or put a shorter block before it. If a last page has three lines on it, cut three lines.
