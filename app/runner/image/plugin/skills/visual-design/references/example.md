# A worked page

A monthly review for a pottery school from `inputs/bookings.csv` (booking_id, booked_on, studio, class, seats, fee_gbp, guest, cancelled). Copy the shape, not the words: your headline, blocks and order come from your data. The palette comes from the plan: no brand colour was given, so copper-green glaze and straw, which belong to a pottery studio, and the green stays readable in small bars. Choose yours for your own subject.

**Build script** (`$TMPDIR/build.py`)

```python
import sys
import pandas as pd
sys.path.insert(0, "<skill folder>/scripts")
import pagekit as pk

d = pd.read_csv("inputs/bookings.csv", parse_dates=["booked_on"])
d["month"] = d.booked_on.dt.month
june, may = d[d.month == 6], d[d.month == 5]
PALETTE = {"accent": "#2F6B4F", "support": "#D9B45B"}      # from plan.json; every file for this brand in the chat uses it
gbp = lambda v, decimals=0: pk.money(v, decimals, cur="£")

fees, fees_before = june.fee_gbp.sum(), may.fee_gbp.sum()
seats, seats_before = int(june.seats.sum()), int(may.seats.sum())
lost, lost_before = (june.cancelled == "yes").mean(), (may.cancelled == "yes").mean()

by = d.pivot_table(index="studio", columns="month", values="fee_gbp", aggfunc="sum", fill_value=0)
by["change"] = by[6] - by[5]
best, worst = by.change.idxmax(), by.change.idxmin()
classes = d.pivot_table(index="class", columns="month", values="fee_gbp", aggfunc="sum", fill_value=0)
daily = lambda m, days: m.groupby(m.booked_on.dt.day).fee_gbp.sum().reindex(range(1, days + 1), fill_value=0).cumsum()

tiles = [
    pk.kpi("Class fees in June", gbp(fees), key="fees", value=fees, lead=True, change=pk.delta(fees, fees_before, "May", fmt=gbp)),
    pk.kpi("Seats booked", pk.num(seats), key="seats", value=seats, change=pk.delta(seats, seats_before, "May")),
    pk.kpi("Bookings cancelled", pk.pct(lost), key="lost", value=lost,
           change=pk.delta(lost, lost_before, "May", kind="pts", good="down", fmt=pk.pct)),
]
signed = lambda v: ("+" if v >= 0 else "−") + gbp(abs(v))
race = pk.lines([str(i) for i in range(1, 31)], {"June": daily(june, 30).tolist()}, prev={"May": daily(may, 31).tolist()[:30]}, fmt=gbp, key="running")
moved = pk.changes([dict(name=n, value=float(r.change), shown=signed(r.change)) for n, r in by.iterrows()], key="moved")
range_ = pk.bars([dict(name=n, value=float(r[6]), prev=float(r[5]), shown=gbp(r[6])) for n, r in classes.iterrows()],
                 key="classes", highlight=classes[6].idxmax())

doc = pk.page(
    title="Class fees, June", brand="Fern Street Pottery", stamp="June 2026", look="report", palette=PALETTE,
    headline=f"June brought in {gbp(fees)}, and {best} grew the most",
    lede="From bookings.csv, in pounds, cancelled bookings included. June is compared with May.",
    kpis=pk.kpi_row(tiles),
    body=[
        pk.row(pk.panel("June pulled ahead in the second week", "Running total by day of the month, GBP. Grey: May's first 30 days.", race, span=7),
               pk.panel(f"{best} gained the most, {worst} the least", "Change in fees against May, GBP", moved, span=5)),
        pk.row(pk.panel(f"{classes[6].idxmax()} earns the most", "June fees by class, GBP. The tick is May.", range_, span=12)),
    ])
pk.save("outputs/june-class-fees.html", doc)
```

Words such as "pulled ahead in the second week" are true for this file only. Look at the numbers and the chart before you write them.

**Expected numbers** (`$TMPDIR/expect.py`), worked out another way:

```python
import csv, json, os
rows = [r for r in csv.DictReader(open("inputs/bookings.csv")) if r["booked_on"].startswith("2026-06")]
total = sum(float(r["fee_gbp"]) for r in rows)
json.dump({"fees": total, "seats": sum(int(r["seats"]) for r in rows), "sum(classes)": total, "last(running)": total},
          open(os.environ["TMPDIR"] + "/expect.json", "w"))
```

Then `check.py outputs/june-class-fees.html --expect $TMPDIR/expect.json`, `preview.py`, and the five questions in SKILL.md.
