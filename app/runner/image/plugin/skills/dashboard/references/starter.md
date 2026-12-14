# Starter: building a page with dashkit

`scripts/dashkit.py` turns numbers you worked out in pandas into one finished HTML file: the house style's CSS (light, dark and print), the page frame and static SVG charts. Every helper returns an HTML string. Text you pass is escaped; arguments that take markup are `body`, `delta`, `meter_html` and table cells given as `(html, True)`.

```python
import os, sys
SKILL = "/opt/inhouse/plugin/skills/dashboard"   # this skill's base directory, as shown when it loaded
sys.path.insert(0, SKILL + "/scripts")
import dashkit as dk
```

## Helpers

| Helper | What it makes |
|---|---|
| `page(title, headline, lede, body, brand="", stamp="", notes=[], accent=None)` | The whole document. `headline` is the answer as a sentence (the h1). `brand` and `stamp` make the thin top line ("Northwind Goods" left, "Sales review, November 2026" right). `notes`: definitions at the foot. |
| `kpi_row([kpi(...), ...])` | The KPI row, 3 to 5 tiles divided by hairlines. |
| `kpi(label, shown, key=, value=, delta=, context=, spark=, meter_html=, help=)` | One tile. `shown` is the formatted number, `value` the exact one (the check compares them). `context`: a muted line when there's no earlier period ("of 10 products"). `help`: a definition on hover. |
| `delta(cur, prev, period, fmt=, good="up"/"down"/"neutral", kind="pct"/"pts"/"abs", short=False)` | "▲ 2.3% vs €23,133 in Oct", coloured by meaning, with the small-base rule. `short=True` gives only "▲ 2.3%" for lists and tables. `kind="pts"` for rates (pass fractions). |
| `sparkline(values, aria=, split=, partial_from=)` | Tile trend: the part before `split` pale, the rest in the accent, a dot on the last point. |
| `meter(value, target, note)` | Progress to a target in a tile: a thin bar and a target tick. |
| `findings([(claim, evidence), ...])` | The "What stands out" block, 2 to 4 numbered findings. |
| `row(panel(...), panel(...))` | One row of the 12-column grid. Spans in a row add up to 12. |
| `panel(title, sub, body, span=12, note="")` | A section under a thin ink rule: finding title, unit-and-period line, the chart or table, an optional small note. |
| `trend(labels, cur, prev=, fmt=, axis_fmt=, cur_name=, prev_name=, partial_from=, notes=[(i, text)], tips=, key=, aria=, tick_every=, width=808)` | The main line chart. `width`: 808 for `span=8`, 1248 for 12, 588 for 6. `notes` annotates a point ("Best day"). |
| `ranked(rows, key=, highlight=, show_share=True)` | Ranked list; rows `{"name", "value", "shown", "delta", "tip"}`. |
| `bars(rows, aria=, key=, highlight=, sort=True, x_max=, axis=, axis_fmt=)` | Horizontal bars; rows `{"name", "value", "shown", "prev", "sub", "note", "tone", "tip"}`. `prev` draws a tick at the earlier value. |
| `bullets(rows, x_max=, aria=, key=, axis=, axis_fmt=)` | Bullet graphs; rows add `"target"` and `"bands": [(start, end, 1/2/3)]`, band 1 darkest, for the zone that needs attention. |
| `key_line([(tone or "tick" or "dash", label), ...])` | A small key, only for marks that can't be labelled directly. |
| `table(head, rows, numeric=, total=, key=, values=)` | Detail table; `values` is one column's numbers for the check. |
| `empty(text)` | "No refunds in this period" in place of a chart. |
| `money(v, decimals=0, compact=False, cur="€")`, `num()`, `pct(frac)`, `plural(n, "order")` | Honest formatting: truncating compact values, "—" for missing, "<0.1%", true minus signs. |
| `save(path, html)` | Writes the file as UTF-8. |

Tones for `tone=`: `accent`, `pale`, `prev`, `good`, `bad`, `warn`, `ink`, `muted`, `s2` to `s5`.

## Worked example: two months of orders

Columns: `order_id, created_at, channel, product, quantity, revenue_eur, customer_type, refunded`. Adapt the parts, keep the shape: numbers first, then the page.

```python
import os, sys
import pandas as pd
SKILL = os.environ.get("SKILL", "/opt/inhouse/plugin/skills/dashboard")
sys.path.insert(0, SKILL + "/scripts")
import dashkit as dk

d = pd.read_csv("inputs/orders.csv", parse_dates=["created_at"])
d["m"] = d.created_at.dt.month
cur, prev = d[d.m == 11], d[d.m == 10]
eur, eur2 = (lambda v: dk.money(v)), (lambda v: dk.money(v, 2))
S, P = cur.revenue_eur.sum(), prev.revenue_eur.sum()
aov, aov_p = S / len(cur), P / len(prev)
ref = lambda x: x.loc[x.refunded == "yes", "revenue_eur"].sum()

# Sparklines: the same window on every tile (7-day totals, Oct 7 to Nov 30), November in the accent.
daily = (d.assign(rf=d.revenue_eur.where(d.refunded == "yes", 0)).groupby("created_at")
         .agg(sales=("revenue_eur", "sum"), orders=("order_id", "count"), refunded=("rf", "sum")))
daily = daily.reindex(pd.date_range("2026-10-01", "2026-11-30")).fillna(0).rolling(7).sum().iloc[6:]
split = list(daily.index).index(pd.Timestamp("2026-11-01"))
spark = lambda s, what: dk.sparkline([float(v) for v in s], split=split, aria=f"{what}, 7-day totals, Oct 7 to Nov 30")

tiles = [
    dk.kpi("Sales in November", eur(S), key="sales", value=round(S, 2), help="Order revenue before refunds",
           delta=dk.delta(S, P, "Oct", fmt=eur), spark=spark(daily.sales, "Sales")),
    dk.kpi("Orders", dk.num(len(cur)), key="orders", value=len(cur),
           delta=dk.delta(len(cur), len(prev), "Oct"), spark=spark(daily.orders, "Orders")),
    dk.kpi("Average order", eur2(aov), key="aov", value=round(aov, 4),
           delta=dk.delta(aov, aov_p, "Oct", fmt=eur2), spark=spark(daily.sales / daily.orders, "Average order")),
    dk.kpi("Refunded", eur(ref(cur)), key="refunded", value=round(ref(cur), 2),
           delta=dk.delta(ref(cur), ref(prev), "Oct", fmt=eur, good="down"), spark=spark(daily.refunded, "Refunded")),
]

# Main chart: running total by day of month, October as the dashed line.
run = {m: d[d.m == m].groupby(d.created_at.dt.day).revenue_eur.sum().reindex(range(1, 32)).fillna(0).cumsum()
       for m in (10, 11)}
now = [round(v, 2) for v in run[11][:30]] + [None]          # November has 30 days
main = dk.trend([str(i) for i in range(1, 32)], now, prev=[round(v, 2) for v in run[10]], key="running",
                fmt=eur, axis_fmt=lambda v: dk.money(v, compact=True), cur_name="Nov", prev_name="Oct", tick_every=5)

ch = d.pivot_table(index="channel", columns="m", values="revenue_eur", aggfunc="sum")
channels = dk.ranked([dict(name=c, value=round(r[11], 2), shown=eur(r[11]), delta=dk.delta(r[11], r[10], "Oct", short=True))
                      for c, r in ch.iterrows()], key="channels")

pr = d.pivot_table(index="product", columns="m", values="revenue_eur", aggfunc="sum")
products = dk.bars([dict(name=p, value=round(r[11], 2), prev=round(r[10], 2), shown=eur(r[11])) for p, r in pr.iterrows()],
                   key="products", highlight=pr.assign(g=pr[11] / pr[10]).g.idxmax(),
                   aria="Sales by product in November, with October as a tick")

order = pr.sort_values(11, ascending=False).index
table = dk.table(["Product", "Sales Oct", "Sales Nov", "Change"],
                 [[p, eur(pr.loc[p, 10]), eur(pr.loc[p, 11]), (dk.delta(pr.loc[p, 11], pr.loc[p, 10], "Oct", short=True), True)] for p in order],
                 numeric=[False, True, True, True], total=["Total", eur(P), eur(S), (dk.delta(S, P, "Oct", short=True), True)],
                 key="table_sales", values=[round(pr.loc[p, 11], 2) for p in order])

doc = dk.page(
    title="October and November sales", brand="Northwind Goods", stamp="Sales review, November 2026",
    headline=f"November brought {len(cur) - len(prev)} more orders than October, but each order was smaller",
    lede=f"From the orders export: {len(d)} orders, Oct 1 to Nov 30 2026. Sales are revenue in euros before refunds.",
    body=[
        dk.kpi_row(tiles),
        dk.findings([("More orders, smaller baskets.", f"Orders rose to {len(cur)}, but the average order fell from {eur2(aov_p)} to {eur2(aov)}."),
                     ("Refunds rose.", f"{eur(ref(cur))} of November sales was refunded, against {eur(ref(prev))} in October.")]),
        dk.row(dk.panel("November kept pace with October, then pulled ahead", "Running total of sales by day of month, EUR. October dashed.", main, span=8),
               dk.panel("Email led November's sales", "Sales by channel, EUR, change against October", channels, span=4)),
        dk.row(dk.panel("Linen napkins grew the most", "Sales by product, EUR. Bar: November. Tick: October.", products, span=7),
               dk.panel("Every product, October against November", "Sales in EUR before refunds", table, span=5)),
    ],
    notes=["Sales count every order, including ones later refunded."],
)
dk.save("outputs/october-november-sales.html", doc)
```

## Expected numbers, worked out separately

```python
import csv, json, os
rows = list(csv.DictReader(open("inputs/orders.csv")))
nov = [r for r in rows if r["created_at"].startswith("2026-11")]
total = sum(float(r["revenue_eur"]) for r in nov)
json.dump({"sales": total, "orders": len(nov), "sum(channels)": total, "sum(products)": total,
           "last(running)": total, "sum(table_sales)": total, "count(channels)": 5},
          open(os.path.join(os.environ.get("TMPDIR", "/tmp"), "expect.json"), "w"))
```

Then: `python3 $SKILL/scripts/check_dashboard.py outputs/october-november-sales.html --expect $TMPDIR/expect.json`.
