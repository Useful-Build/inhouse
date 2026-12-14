import os, pandas as pd
from datetime import datetime, timezone
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.util import Inches, Pt

INK, MUTED, LINE = "1F2328", "5B6470", "E5E7EB"
PALETTE = ["#3B5BDB", "#E8590C", "#0C8599", "#C2255C", "#7048E8", "#5C940D"]
GREY = "#CED4DA"
M, W, H = Inches(0.6), Inches(13.333), Inches(7.5)

d = pd.read_csv("inputs/orders.csv"); d["m"] = d.created_at.str[:7]
O, N = "2026-10", "2026-11"
def tot(df): return df.groupby("m").revenue_eur.sum()
rev = tot(d); cnt = d.groupby("m").size(); aov = rev / cnt
ref = tot(d[d.refunded == "yes"]); net = rev - ref
pct = lambda a, b: (b - a) / a * 100

prs = Presentation(); prs.slide_width, prs.slide_height = W, H
now = datetime.now(timezone.utc).replace(tzinfo=None)
p = prs.core_properties; brand = "Northwind Goods"
p.title, p.author, p.last_modified_by = "November vs October review", brand, brand
p.created = p.modified = now

def text(slide, s, x, y, w, h, size=18, bold=False, color=INK, align=PP_ALIGN.LEFT):
    box = slide.shapes.add_textbox(x, y, w, h); tf = box.text_frame; tf.word_wrap = True
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    for i, line in enumerate(s.split("\n")):
        para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        para.alignment = align; para.space_after = Pt(size * 0.5)
        r = para.add_run(); r.text = line
        r.font.name, r.font.size, r.font.bold = "Calibri", Pt(size), bold
        r.font.color.rgb = RGBColor.from_string(color)
    return box

def slide(title, notes=None):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    text(s, title, M, Inches(0.45), W - 2 * M, Inches(0.9), size=32, bold=True)
    if notes: s.notes_slide.notes_text_frame.text = notes
    return s

def source(s, t):
    text(s, t, M, Inches(6.75), W - 2 * M, Inches(0.3), size=11, color=MUTED)

def chart_png(name, draw, size=(11, 4.8)):
    plt.rcParams.update({
        "font.family": ["Carlito", "Calibri", "DejaVu Sans"], "font.size": 13,
        "axes.prop_cycle": plt.cycler(color=PALETTE), "axes.edgecolor": "#" + LINE,
        "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False,
        "axes.grid": True, "axes.grid.axis": "y", "grid.color": "#" + LINE,
        "axes.axisbelow": True, "text.color": "#" + INK, "xtick.color": "#" + MUTED, "ytick.color": "#" + MUTED,
        "ytick.left": False, "legend.frameon": False})
    fig, ax = plt.subplots(figsize=size); draw(ax)
    path = os.path.join(os.environ["TMPDIR"], f"{name}.png")
    fig.savefig(path, dpi=200, bbox_inches="tight", transparent=True); plt.close(fig); return path

def bg(s, color):
    f = s.background.fill; f.solid(); f.fore_color.rgb = RGBColor.from_string(color)

SRC = "Source: orders.csv, all orders Oct 1–31 and Nov 1–30, 2026. Revenue in EUR, before refunds unless noted."

# 1 Title
s = prs.slides.add_slide(prs.slide_layouts[6]); bg(s, PALETTE[0][1:])
text(s, "November vs October", M, Inches(2.5), W - 2*M, Inches(1.2), size=48, bold=True, color="FFFFFF", align=PP_ALIGN.CENTER)
text(s, "More orders and more returning customers, but smaller baskets kept revenue flat",
     Inches(1.6), Inches(3.8), W - Inches(3.2), Inches(1.0), size=22, color="FFFFFF", align=PP_ALIGN.CENTER)
text(s, "Northwind Goods · Team meeting", M, Inches(6.4), W - 2*M, Inches(0.4), size=14, color="FFFFFF", align=PP_ALIGN.CENTER)

# 2 KPIs
s = slide("Orders rose 13% but revenue only 2%, as baskets shrank",
          f"Revenue €{rev[O]:,.0f} → €{rev[N]:,.0f}. Orders {cnt[O]} → {cnt[N]}. Average order €{aov[O]:.2f} → €{aov[N]:.2f}. "
          f"After refunds: €{net[O]:,.0f} → €{net[N]:,.0f} ({pct(net[O],net[N]):+.1f}%).")
kpis = [("Revenue", f"€{rev[N]/1000:.1f}k", f"{pct(rev[O],rev[N]):+.0f}% vs €{rev[O]/1000:.1f}k", INK),
        ("Orders", f"{cnt[N]}", f"{pct(cnt[O],cnt[N]):+.0f}% vs {cnt[O]}", PALETTE[0][1:]),
        ("Average order", f"€{aov[N]:.0f}", f"{pct(aov[O],aov[N]):+.0f}% vs €{aov[O]:.0f}", PALETTE[1][1:]),
        ("Refunded", f"€{ref[N]:,.0f}", f"{ref[N]/rev[N]*100:.1f}% of revenue vs {ref[O]/rev[O]*100:.1f}%", INK)]
cw = (W - 2*M - Inches(0.5)*3) / 4
for i, (lab, big, sub, col) in enumerate(kpis):
    x = M + i * (cw + Inches(0.5))
    text(s, lab, x, Inches(2.2), cw, Inches(0.4), size=18, color=MUTED)
    text(s, big, x, Inches(2.8), cw, Inches(1.2), size=60, bold=True, color=col)
    text(s, sub, x, Inches(4.2), cw, Inches(0.8), size=16, color=MUTED)
text(s, f"After refunds, November revenue was €{net[N]:,.0f}, up just {pct(net[O],net[N]):.0f}% on October.",
     M, Inches(5.5), W - 2*M, Inches(0.5), size=18)
source(s, SRC)

# 3 Customer type
ct = d.pivot_table(index="customer_type", columns="m", values="revenue_eur", aggfunc="sum")
def draw_ct(ax):
    labels = ["New customers", "Returning customers"]; x = range(2); w = 0.36
    o = [ct.loc["new", O], ct.loc["returning", O]]; n = [ct.loc["new", N], ct.loc["returning", N]]
    ax.bar([i - w/2 for i in x], o, w, color=GREY, label="October")
    ax.bar([i + w/2 for i in x], n, w, color=PALETTE[0], label="November")
    for i in x:
        ax.text(i - w/2, o[i] + 300, f"€{o[i]/1000:.1f}k", ha="center", color="#5B6470")
        ax.text(i + w/2, n[i] + 300, f"€{n[i]/1000:.1f}k", ha="center", fontweight="bold")
    ax.set_xticks(list(x)); ax.set_xticklabels(labels, fontsize=15)
    ax.yaxis.set_major_formatter(lambda v, _: f"€{v/1000:.0f}k"); ax.set_ylim(0, 20000); ax.legend(loc="upper right")
s = slide(f"Returning customers spent {pct(ct.loc['returning',O], ct.loc['returning',N]):.0f}% more; new-customer revenue fell",
          "Returning orders 111 → 150. New orders 269 → 280, but new-customer average order fell from €64 to €56.")
s.shapes.add_picture(chart_png("ct", draw_ct, (7.2, 4.6)), M, Inches(1.65), height=Inches(4.8))
text(s, f"Returning customers placed 150 orders, up from 111: 35% of all orders vs 29% in October.\n"
        f"New customers ordered slightly more often (280 vs 269) but spent less: about €56 an order, down from €64.",
     Inches(8.6), Inches(2.3), Inches(4.13), Inches(3.5), size=18)
source(s, SRC)

# 4 Products
pr = d.pivot_table(index="product", columns="m", values="revenue_eur", aggfunc="sum")
pr["chg"] = pr[N] - pr[O]; pr = pr.sort_values("chg")
def draw_pr(ax):
    cols = [PALETTE[0] if v > 0 else PALETTE[1] for v in pr.chg]
    ax.barh(pr.index, pr.chg, color=cols, height=0.6)
    ax.grid(axis="y", visible=False); ax.grid(axis="x", visible=True, color="#E5E7EB")
    ax.axvline(0, color="#5B6470", lw=1); ax.tick_params(axis="y", labelsize=14, length=0)
    ax.xaxis.set_major_formatter(lambda v, _: f"{'+' if v>0 else '−' if v<0 else ''}€{abs(v):.0f}")
    for y, v in enumerate(pr.chg):
        ax.text(v + (25 if v > 0 else -25), y, f"{'+' if v>0 else '−'}€{abs(v):.0f}", va="center",
                ha="left" if v > 0 else "right", fontsize=12)
    ax.set_xlim(-1000, 1200)
s = slide("Napkins and serving boards grew; totes and shirts fell back",
          "Napkins 45 → 73 orders, same price per set. Oak board 44 → 61 orders. Canvas tote 62 → 54. Linen shirt 50 → 48.")
s.shapes.add_picture(chart_png("pr", draw_pr, (11, 4.4)), M, Inches(1.65), width=W - 2*M)
source(s, "Change in revenue, November minus October, EUR. " + SRC.split(". ")[0] + ".")

# 5 Channels
ch = d.pivot_table(index="channel", columns="m", values="revenue_eur", aggfunc="sum")
cc = d.pivot_table(index="channel", columns="m", values="order_id", aggfunc="count")
ch = ch.sort_values(N, ascending=False)
s = slide("Email led again and added the most; organic search slipped",
          "Organic search: orders went up 100 → 107 but revenue fell, so smaller orders there.")
tbl = s.shapes.add_table(len(ch) + 1, 5, M, Inches(1.8), Inches(8.4), Inches(0.5) * (len(ch) + 1)).table
hdr = ["Channel", "Oct revenue", "Nov revenue", "Change", "Nov orders"]
widths = [2.6, 1.5, 1.5, 1.3, 1.5]
for j, wv in enumerate(widths): tbl.columns[j].width = Inches(wv)
def cell(i, j, t, bold=False, color=INK):
    c = tbl.cell(i, j); c.fill.background(); c.margin_left = c.margin_right = Inches(0.08)
    c.vertical_anchor = MSO_ANCHOR.MIDDLE
    para = c.text_frame.paragraphs[0]; para.alignment = PP_ALIGN.LEFT if j == 0 else PP_ALIGN.RIGHT
    r = para.add_run(); r.text = t; r.font.name = "Calibri"; r.font.size = Pt(14); r.font.bold = bold
    r.font.color.rgb = RGBColor.from_string(color)
for j, h in enumerate(hdr): cell(0, j, h, True, MUTED)
for i, (name, row) in enumerate(ch.iterrows(), 1):
    c = pct(row[O], row[N])
    col = PALETTE[0][1:] if name == "Email" else (PALETTE[1][1:] if name == "Organic search" else INK)
    cell(i, 0, name); cell(i, 1, f"€{row[O]:,.0f}"); cell(i, 2, f"€{row[N]:,.0f}")
    cell(i, 3, f"{c:+.0f}%", name in ("Email", "Organic search"), col); cell(i, 4, f"{cc.loc[name, N]}")
# strip default table style fills/borders via XML: set thin bottom lines
from pptx.oxml.ns import qn
from lxml import etree
tbl._tbl.tblPr.set("firstRow", "0"); tbl._tbl.tblPr.set("bandRow", "0")
for row in tbl.rows:
    for c in row.cells:
        tcPr = c._tc.get_or_add_tcPr()
        for side in ("a:lnL", "a:lnR", "a:lnT", "a:lnB"):
            ln = etree.SubElement(tcPr, qn(side), w="9525" if side == "a:lnB" else "0")
            if side == "a:lnB":
                sf = etree.SubElement(ln, qn("a:solidFill")); etree.SubElement(sf, qn("a:srgbClr"), val=LINE)
            else: etree.SubElement(ln, qn("a:noFill"))
em = ch.loc["Email"]; os_ = ch.loc["Organic search"]
text(s, f"Email brought in €{em[N]:,.0f}, about a third of November revenue, up €{em[N]-em[O]:,.0f}.\n"
        f"Organic search fell €{os_[O]-os_[N]:,.0f} even though it had more orders.\n"
        f"Referral and paid social orders grew fastest (+27% and +25%).",
     Inches(9.5), Inches(1.8), Inches(3.23), Inches(4.5), size=16)
source(s, SRC)

# 6 Refunds
rw = d[(d.refunded == "yes") & (d["product"] == "Wool throw")]
s = slide("Wool throw refunds pushed refunds up 45%",
          "Wool throw refunds in November: " + ", ".join(f"order {o}" for o in rw[rw.m == N].order_id) + ". None in October.")
text(s, f"€{rw[rw.m==N].revenue_eur.sum():,.0f}", M, Inches(2.0), Inches(5.5), Inches(1.3), size=72, bold=True, color=PALETTE[1][1:])
text(s, f"refunded on {len(rw[rw.m==N])} Wool throw orders in November, none in October.\n"
        f"That's {rw[rw.m==N].revenue_eur.sum()/ref[N]*100:.0f}% of all November refunds.",
     M, Inches(3.5), Inches(5.5), Inches(1.6), size=20)
def draw_rf(ax):
    ax.bar(["October", "November"], [ref[O], ref[N] - rw[rw.m==N].revenue_eur.sum()], width=0.5, color=GREY, label="Other products")
    ax.bar(["November"], [rw[rw.m==N].revenue_eur.sum()], bottom=[ref[N] - rw[rw.m==N].revenue_eur.sum()], width=0.5, color=PALETTE[1], label="Wool throw")
    for i, v in enumerate([ref[O], ref[N]]): ax.text(i, v + 25, f"€{v:,.0f}", ha="center", fontweight="bold")
    ax.yaxis.set_major_formatter(lambda v, _: f"€{v:,.0f}"); ax.set_ylim(0, 1150); ax.legend(loc="upper left")
s.shapes.add_picture(chart_png("rf", draw_rf, (5.6, 4.6)), Inches(6.9), Inches(1.65), width=Inches(5.6))
source(s, "Refunded revenue by order month, EUR. " + SRC.split(". ")[0] + ".")

# 7 Discussion
s = prs.slides.add_slide(prs.slide_layouts[6]); bg(s, PALETTE[0][1:])
text(s, "For Monday", M, Inches(1.4), W - 2*M, Inches(0.9), size=36, bold=True, color="FFFFFF")
text(s, "Why did new customers spend less per order: product mix, or discounts?\n"
        "What made returning customers buy more, and can email repeat it in December?\n"
        "What is going wrong with the Wool throw: quality, sizing, or the listing?\n"
        "Why did organic search bring more orders but less revenue?",
     M, Inches(2.7), W - 2*M, Inches(3.5), size=22, color="FFFFFF")
prs.save("outputs/november-vs-october-review.pptx")
