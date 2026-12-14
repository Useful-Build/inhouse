import os, csv
from datetime import datetime, timezone
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Inches, Pt

INK, MUTED, LINE = "1F2328", "5B6470", "E5E7EB"
PALETTE = ["#3B5BDB", "#E8590C", "#0C8599", "#C2255C", "#7048E8", "#5C940D"]
BLUE = PALETTE[0][1:]
M, W, H = Inches(0.6), Inches(13.333), Inches(7.5)

rows = list(csv.DictReader(open("inputs/linen-wholesale.csv")))
for r in rows:
    r["w"], r["rrp"] = float(r["wholesale_eur"]), float(r["rrp_eur"])
    r["moq"], r["lead"] = int(r["min_order"]), int(r["lead_time_weeks"])
    r["margin"] = (r["rrp"] - r["w"]) / r["rrp"]
    r["short"] = r["product"].replace("Linen ", "").capitalize()
starter = sum(r["w"] * r["moq"] for r in rows)
starter_rrp = sum(r["rrp"] * r["moq"] for r in rows)
minm = min(r["margin"] for r in rows)

prs = Presentation()
prs.slide_width, prs.slide_height = W, H
now = datetime.now(timezone.utc).replace(tzinfo=None)
p = prs.core_properties
brand = "Northwind Goods"
p.title, p.author, p.last_modified_by = "Northwind Goods linen range", brand, brand
p.created = p.modified = now

def eur(v):
    return f"€{v:,.0f}" if v == int(v) else f"€{v:,.2f}"

def text(slide, s, x, y, w, h, size=18, bold=False, color=INK, align=PP_ALIGN.LEFT):
    box = slide.shapes.add_textbox(x, y, w, h)
    tf = box.text_frame; tf.word_wrap = True
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    for i, line in enumerate(s.split("\n")):
        para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        para.alignment = align; para.space_after = Pt(size * 0.5)
        r = para.add_run(); r.text = line
        r.font.name, r.font.size, r.font.bold = "Calibri", Pt(size), bold
        r.font.color.rgb = RGBColor.from_string(color)
    return box

def blank(bg=None):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    if bg:
        s.background.fill.solid(); s.background.fill.fore_color.rgb = RGBColor.from_string(bg)
    return s

def slide(title):
    s = blank()
    text(s, title, M, Inches(0.45), W - 2 * M, Inches(0.9), size=32, bold=True)
    return s

def chart_png(name, draw, size=(11, 4.2)):
    plt.rcParams.update({
        "font.family": ["Carlito", "Calibri", "DejaVu Sans"], "font.size": 13,
        "axes.edgecolor": "#" + LINE, "axes.spines.top": False, "axes.spines.right": False,
        "text.color": "#" + INK, "xtick.color": "#" + MUTED, "ytick.color": "#" + INK,
        "legend.frameon": False,
    })
    fig, ax = plt.subplots(figsize=size); draw(ax)
    path = os.path.join(os.environ["TMPDIR"], f"{name}.png")
    fig.savefig(path, dpi=200, bbox_inches="tight", transparent=True); plt.close(fig)
    return path

# 1. Title
s = blank(BLUE)
text(s, "Northwind Goods linen", M, Inches(2.5), W - 2*M, Inches(1.2), size=54, bold=True, color="FFFFFF", align=PP_ALIGN.CENTER)
text(s, "Five table and kitchen essentials for your shop, from a small sustainable studio in Porto",
     Inches(2), Inches(3.8), W - Inches(4), Inches(1), size=22, color="FFFFFF", align=PP_ALIGN.CENTER)
text(s, "Wholesale proposal · December 2026", M, Inches(6.4), W - 2*M, Inches(0.4), size=14, color="FFFFFF", align=PP_ALIGN.CENTER)
s.notes_slide.notes_text_frame.text = "Open with who we are: a small homeware brand from Porto making linen for everyday use, built to last rather than be replaced."

# 2. Range as five cards
s = slide("Five linen pieces that dress a whole table")
n, gap = len(rows), Inches(0.3)
cw = int((W - 2*M - gap*(n-1)) / n)
for i, r in enumerate(rows):
    x, y, ch = M + i*(cw + gap), Inches(1.9), Inches(3.6)
    card = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, x, y, cw, ch)
    card.fill.background(); card.line.color.rgb = RGBColor.from_string(LINE); card.line.width = Pt(1)
    card.shadow.inherit = False
    pad = Inches(0.25)
    text(s, r["short"], x+pad, y+pad, cw-2*pad, Inches(0.9), size=20, bold=True)
    text(s, f"RRP {eur(r['rrp'])}", x+pad, y+Inches(1.4), cw-2*pad, Inches(0.5), size=18, bold=True, color=BLUE)
    cols = ", ".join(c.strip() for c in r["colours"].split(","))
    text(s, cols.capitalize(), x+pad, y+Inches(2.1), cw-2*pad, Inches(1.2), size=16, color=MUTED)
text(s, "One palette across the range (oat, sage, rust, ink), so pieces merchandise together and customers buy in sets.",
     M, Inches(5.9), W - 2*M, Inches(0.8), size=18)

# 3. Margin chart
s = slide(f"Every piece leaves you at least {minm*100:.0f}% margin at RRP")
srt = sorted(rows, key=lambda r: r["margin"])
def draw(ax):
    ax.barh([r["short"] for r in srt], [r["margin"]*100 for r in srt], color="#" + BLUE, height=0.55)
    for i, r in enumerate(srt):
        ax.text(r["margin"]*100 + 1, i, f"{r['margin']*100:.0f}%  ({eur(r['w'])} → {eur(r['rrp'])})", va="center", fontsize=13, color="#"+INK)
    ax.set_xlim(0, 80); ax.set_xticks([]); ax.spines["bottom"].set_visible(False); ax.spines["left"].set_visible(False)
    ax.tick_params(axis="y", length=0, labelsize=14)
s.shapes.add_picture(chart_png("margin", draw), M, Inches(1.7), width=W - 2*M)
text(s, "Retailer margin = (RRP − wholesale) ÷ RRP. Prices in EUR, from the Northwind Goods wholesale list.",
     M, Inches(6.75), W - 2*M, Inches(0.3), size=11, color=MUTED)

# 4. Price table
s = slide("Simple wholesale terms with low minimums")
hdr = ["Product", "Wholesale", "RRP", "Min. order", "Lead time"]
tbl = s.shapes.add_table(len(rows)+1, 5, M, Inches(1.8), W - 2*M, Inches(0.6)*(len(rows)+1)).table
widths = [4.53, 1.9, 1.9, 1.9, 1.9]
for j, wd in enumerate(widths): tbl.columns[j].width = Inches(wd)
def cell(c, v, bold=False, color=INK, right=False):
    c.fill.background(); c.vertical_anchor = MSO_ANCHOR.MIDDLE
    c.margin_left = c.margin_right = Inches(0.1)
    tf = c.text_frame; tf.text = v
    para = tf.paragraphs[0]; para.alignment = PP_ALIGN.RIGHT if right else PP_ALIGN.LEFT
    r = para.runs[0]; r.font.name, r.font.size, r.font.bold = "Calibri", Pt(16), bold
    r.font.color.rgb = RGBColor.from_string(color)
for j, h_ in enumerate(hdr): cell(tbl.cell(0, j), h_, True, MUTED, j > 0)
for i, r in enumerate(rows, 1):
    vals = [r["product"], eur(r["w"]), eur(r["rrp"]), f"{r['moq']} units", f"{r['lead']} weeks"]
    for j, v in enumerate(vals): cell(tbl.cell(i, j), v, False, INK, j > 0)
# thin row lines: strip table style fills/borders via XML
from pptx.oxml.ns import qn
from lxml import etree
tblPr = tbl._tbl.tblPr
for a in ("bandRow", "firstRow"): tblPr.set(a, "0")
for row in tbl.rows:
    for c in row.cells:
        tcPr = c._tc.get_or_add_tcPr()
        for tag in ("a:lnL", "a:lnR", "a:lnT", "a:lnB"):
            ln = etree.SubElement(tcPr, qn(tag), w="9525")
            if tag in ("a:lnL", "a:lnR", "a:lnT"):
                etree.SubElement(ln, qn("a:noFill"))
            else:
                sf = etree.SubElement(ln, qn("a:solidFill")); etree.SubElement(sf, qn("a:srgbClr"), val=LINE)
        # move fill/noFill order: ln elements must precede fill in schema
        for f in tcPr.findall(qn("a:noFill")):
            tcPr.remove(f); tcPr.append(f)
text(s, "Prices in EUR. Source: Northwind Goods wholesale price list.",
     M, Inches(6.75), W - 2*M, Inches(0.3), size=11, color=MUTED)

# 5. Starter order big number
s = slide("A starter order of the full range costs under €900")
text(s, eur(starter), M, Inches(2.0), Inches(5.5), Inches(1.3), size=72, bold=True, color=BLUE)
text(s, f"buys the minimum of all five pieces\n({sum(r['moq'] for r in rows)} units in total).",
     M, Inches(3.5), Inches(5.5), Inches(1.2), size=20)
x2 = M + Inches(6.5)
text(s, eur(starter_rrp), x2, Inches(2.0), Inches(5.5), Inches(1.3), size=72, bold=True)
text(s, f"in sales at RRP, so a {eur(starter_rrp - starter)} gross profit\nif the starter order sells through.",
     x2, Inches(3.5), Inches(5.5), Inches(1.2), size=20)
text(s, "Delivered in 3 to 4 weeks from order.", M, Inches(5.3), W - 2*M, Inches(0.5), size=20, color=MUTED)
text(s, " + ".join(f"{r['moq']} {r['short'].lower()}" for r in rows),
     M, Inches(6.75), W - 2*M, Inches(0.3), size=11, color=MUTED)

# 6. Closing ask
s = blank(BLUE)
text(s, "Let’s get linen on your shelves for spring", M, Inches(1.6), W - 2*M, Inches(1), size=40, bold=True, color="FFFFFF")
text(s, "Pick your pieces and colours from the five in the range\nPlace a starter order from €880, or start with your two favourites\nReceive stock 3 to 4 weeks later, ready to display",
     M, Inches(3.0), Inches(10.5), Inches(3), size=22, color="FFFFFF")
text(s, "Northwind Goods · Porto", M, Inches(6.4), W - 2*M, Inches(0.4), size=14, color="FFFFFF")

prs.save("outputs/northwind-linen-pitch.pptx")
print(starter, starter_rrp, minm)
