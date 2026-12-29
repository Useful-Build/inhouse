# Dashboards, report pages and one-pagers

```python
import sys; sys.path.insert(0, "<skill folder>/scripts")
import pagekit as pk
```

## The page

`pk.page(title, headline, lede, kpis, body, brand, stamp, notes, palette, look, head)` returns the document; `pk.save(path, doc)` writes it.

- **headline**: the answer with its number, under about 12 words. "Three morning classes run half empty", not "Bookings dashboard".
- **lede**: the file, the period, what the amounts mean (after refunds, euros). One or two sentences.
- **look**: how it's used, not a taste.
  - `monitor`: opened often. Compact, the numbers on one pale band.
  - `report`: read top to bottom. One rule in the main colour over the numbers.
  - `brand`: shown to other people. The answer sits on a field in the main colour.
- **palette**: the one in your plan, `{"accent": ..., "support": ...}`. Needed: there's no default. The kit works out the tints, the dark version and readable text from it. If the accent looks like the red for "bad", data takes `support` or a deeper shade, and a NOTE says so.
- **head**: leave it out. `"serif"` only when the brand's own type is a serif.

## Order

1. Headline and lede.
2. `kpi_row` of 2 to 5: the lead first.
3. What to do: `decisions()` or `findings()`, when they need an action or a cause.
4. The chart that proves the headline, widest, with one that explains it beside it.
5. One or two breakdowns, then a table of 15 rows at most.

A one-pager stops after 4 and still has two views. A dashboard should fit about two screens.

## Pieces

| Call | For |
|---|---|
| `kpi(label, shown, key=, value=, change=, context=, under=, lead=)` | One number. `value` is exact, so the check can compare it. `context` when there's no earlier period ("of 42 seats") |
| `delta(cur, prev, "May", fmt=, good=, kind=, counts=, short=)` | The change. `good="down"` for refunds and cost per order, `"neutral"` for spend. `kind="pts"` for rates |
| `sparkline(values, aria=, split=)`, `meter(value, target, note)` | Under a KPI, only if the shape or target adds something |
| `findings([(claim, evidence)])` | 2 to 4 causes or links the charts can't show |
| `decisions([{name, call, why, tone}])` | A call per item. `tone="bad"` or `"warn"` only where needed |
| `what_if(rows, label=, value=)` | A number the data doesn't hold, on a slider |
| `row(panel(title, sub, chart, span=), ...)` | Panels side by side, spans add up to 12, heights evened out |
| `lines columns bars changes bullets ranked table` | See charts.md |
| `key_line([("tick", "May")])` | Only for a mark you can't label directly |
| `empty("No refunds in this period")` | Instead of an empty chart |
| `money num pct plural` | Formatting. `compact=True` cuts, never rounds up |

- **Panel titles are findings**: "Mornings don't cover the rent". The sub line has the unit, the period and what the tick means.
- **Keys**: give every KPI and chart a `key=`. In the expected file use `"fees"`, `"sum(studios)"`, `"last(weeks)"`, `"count(classes)"` or `"classes[0]"`.
- **Your own SVG**: wrap it in `pk.html(markup, height)`, use the kit's classes (`f-mark`, `f-pale`, `s-ink`, `ax`, `gl`) and add `role="img"` and an `aria-label`.
- **Spans that work**: 7 + 5, 8 + 4, 6 + 6, 12. Don't use the same pair in every row.
