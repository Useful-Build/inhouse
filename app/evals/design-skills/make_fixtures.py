"""Seeded, made-up store data for the design-skills eval (no real customer data). Run: python3 make_fixtures.py"""
import csv
import random
from datetime import date, timedelta

rng = random.Random(1903)
OUT = "fixtures"

PRODUCTS = [("Linen shirt", 80), ("Canvas tote", 30), ("Wool throw", 120), ("Ceramic mug", 18), ("Oak serving board", 45),
            ("Linen napkins (set of 4)", 28), ("Beeswax candle", 22), ("Cotton apron", 35)]
CHANNELS = [("Email", 0.30), ("Organic search", 0.25), ("Paid social", 0.22), ("Direct", 0.15), ("Referral", 0.08)]


def pick(weighted):
    r, acc = rng.random(), 0.0
    for name, w in weighted:
        acc += w
        if r <= acc:
            return name
    return weighted[-1][0]


with open(f"{OUT}/orders.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["order_id", "created_at", "channel", "product", "quantity", "revenue_eur", "customer_type", "refunded"])
    oid = 10400
    for month, n, returning in ((10, 380, 0.31), (11, 430, 0.38)):
        for _ in range(n):
            d = date(2026, month, 1) + timedelta(days=rng.randrange(30 if month == 11 else 31))
            if month == 11 and rng.random() < 0.25:  # growth towards the end of November
                d = date(2026, 11, rng.randrange(17, 31))
            name, price = rng.choice(PRODUCTS)
            qty = 1 if rng.random() < 0.8 else rng.randrange(2, 4)
            disc = 0.85 if rng.random() < 0.1 else 1.0
            refund_p = 0.12 if (name == "Wool throw" and month == 11) else 0.03
            oid += 1
            w.writerow([oid, d.isoformat(), pick(CHANNELS), name, qty, round(price * qty * disc, 2),
                        "returning" if rng.random() < returning else "new", "yes" if rng.random() < refund_p else "no"])

with open(f"{OUT}/campaigns.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["week_start", "channel", "spend_eur", "clicks", "orders", "revenue_eur"])
    base = {"Email": (300, 2400, 0.045, 62), "Paid social": (1800, 5200, 0.012, 58), "Google Ads": (1400, 3100, 0.021, 66),
            "Influencers": (900, 1500, 0.015, 71)}
    for wk in range(8):
        start = date(2026, 10, 5) + timedelta(weeks=wk)
        for ch, (spend, clicks, cr, aov) in base.items():
            s = spend * rng.uniform(0.85, 1.15) * (1 + 0.04 * wk if ch == "Paid social" else 1)
            c = int(clicks * rng.uniform(0.85, 1.2))
            o = max(1, int(c * cr * rng.uniform(0.8, 1.2) * (1 - 0.05 * wk if ch == "Paid social" else 1)))
            w.writerow([start.isoformat(), ch, round(s, 2), c, o, round(o * aov * rng.uniform(0.9, 1.1), 2)])

with open(f"{OUT}/stock.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["sku", "product", "on_hand", "sold_last_30_days", "lead_time_days", "unit_cost_eur", "supplier"])
    rows = [("LS-01", "Linen shirt", 40, 96, 21, 28, "Baltic Linen Co"), ("CT-02", "Canvas tote", 310, 150, 14, 7, "Porto Textiles"),
            ("WT-03", "Wool throw", 22, 61, 35, 46, "Highland Mills"), ("CM-04", "Ceramic mug", 95, 140, 28, 5.5, "Stoke Ceramics"),
            ("OB-05", "Oak serving board", 64, 38, 42, 16, "Jura Woodworks"), ("LN-06", "Linen napkins (set of 4)", 18, 70, 21, 9, "Baltic Linen Co"),
            ("BC-07", "Beeswax candle", 220, 88, 10, 6, "Hive & Wick"), ("CA-08", "Cotton apron", 12, 33, 18, 11, "Porto Textiles"),
            ("WT-09", "Wool throw (charcoal)", 5, 19, 35, 46, "Highland Mills"), ("CM-10", "Ceramic mug (speckled)", 160, 24, 28, 5.5, "Stoke Ceramics")]
    w.writerows(rows)

with open(f"{OUT}/linen-wholesale.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["product", "colours", "wholesale_eur", "rrp_eur", "min_order", "lead_time_weeks"])
    w.writerows([("Linen napkins (set of 4)", "oat, sage, rust", 14, 28, 12, 3), ("Linen tablecloth 140x240", "oat, sage", 42, 85, 6, 4),
                 ("Linen tea towel", "oat, sage, rust, ink", 6.5, 14, 24, 3), ("Linen cushion cover 50x50", "oat, rust, ink", 16, 34, 10, 4),
                 ("Linen apron", "sage, ink", 18, 38, 8, 4)])
print("ok")
