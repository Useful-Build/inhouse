import csv, math
rows=list(csv.DictReader(open("inputs/stock.csv")))
SAFETY=7; COVER=30
for r in rows:
    on=int(r["on_hand"]); sold=int(r["sold_last_30_days"]); lt=int(r["lead_time_days"]); cost=float(r["unit_cost_eur"])
    d=sold/30; days=on/d
    trigger=lt+SAFETY
    need = d*(lt+SAFETY+COVER)-on
    qty = max(0, math.ceil(need/5)*5) if days<=trigger else 0
    print(r["sku"],r["product"],f"daily={d:.2f} days_left={days:.1f} trigger={trigger} qty={qty} cost={qty*cost:.0f} runout_before_arrival={days<lt}")
