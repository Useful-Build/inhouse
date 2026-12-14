import os, csv
from datetime import datetime, timezone
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN

rows = list(csv.DictReader(open("inputs/linen-wholesale.csv")))
for r in rows:
    r["w"]=float(r["wholesale_eur"]); r["r"]=float(r["rrp_eur"]); r["m"]=int(r["min_order"])
    r["margin"]=(r["r"]-r["w"])/r["r"]
open_cost=sum(r["w"]*r["m"] for r in rows); open_rrp=sum(r["r"]*r["m"] for r in rows)
avg_margin=(open_rrp-open_cost)/open_rrp

OAT=RGBColor(0xF3,0xEE,0xE4); INK=RGBColor(0x2B,0x33,0x3F); SAGE=RGBColor(0x8A,0x9A,0x7B); RUST=RGBColor(0xB5,0x5A,0x3C)
FONT="Helvetica"

def eur(x): return f"€{x:,.2f}".replace(".00","")

png=os.path.join(os.environ["TMPDIR"],"margin.png")
plt.rcParams["font.family"]="sans-serif"
fig,ax=plt.subplots(figsize=(10,4.6)); fig.patch.set_facecolor("#F3EEE4"); ax.set_facecolor("#F3EEE4")
names=[r["product"].replace("Linen ","").capitalize() for r in rows]
y=range(len(rows))
ax.barh(y,[r["r"] for r in rows],color="#8A9A7B",label="Retail price (RRP)")
ax.barh(y,[r["w"] for r in rows],color="#2B333F",label="Your cost (wholesale)")
for i,r in enumerate(rows):
    ax.text(r["r"]+1,i,f"{eur(r['r']-r['w'])} margin ({r['margin']:.0%})",va="center",fontsize=11,color="#B55A3C")
ax.set_yticks(list(y)); ax.set_yticklabels(names,fontsize=12); ax.invert_yaxis()
ax.set_xlabel("€ per item",fontsize=11); ax.set_xlim(0,120)
for s in ["top","right"]: ax.spines[s].set_visible(False)
ax.legend(frameon=False,loc="lower right",fontsize=11)
fig.savefig(png,dpi=200,bbox_inches="tight",facecolor=fig.get_facecolor()); plt.close(fig)

prs=Presentation(); prs.slide_width,prs.slide_height=Inches(13.333),Inches(7.5)
now=datetime.now(timezone.utc).replace(tzinfo=None); p=prs.core_properties
p.title="Northwind Goods linen range – wholesale pitch"; p.author=p.last_modified_by="Northwind Goods"; p.created=p.modified=now
W=prs.slide_width

def bg(s,c=OAT):
    f=s.background.fill; f.solid(); f.fore_color.rgb=c
def style(tf,size,color=INK,bold=False,align=None):
    for para in tf.paragraphs:
        if align is not None: para.alignment=align
        for run in para.runs:
            run.font.name=FONT; run.font.size=Pt(size); run.font.color.rgb=color; run.font.bold=bold
def text(s,t,l,tp,w,h,size=20,color=INK,bold=False,align=None):
    tb=s.shapes.add_textbox(l,tp,w,h); tf=tb.text_frame; tf.word_wrap=True
    lines=t if isinstance(t,list) else [t]
    for i,line in enumerate(lines):
        para=tf.paragraphs[0] if i==0 else tf.add_paragraph(); para.text=line; para.space_after=Pt(10)
    style(tf,size,color,bold,align); return tb
def titled(t):
    s=prs.slides.add_slide(prs.slide_layouts[5]); bg(s)
    ti=s.shapes.title; top,h=ti.top,ti.height
    ti.left,ti.top,ti.width,ti.height=Inches(0.6),Inches(0.4),W-Inches(1.2),Inches(1.1)
    ti.text=t; style(ti.text_frame,32,INK,True,PP_ALIGN.LEFT)
    bar=s.shapes.add_shape(1,Inches(0.6),Inches(1.45),Inches(1.2),Inches(0.07)); bar.fill.solid(); bar.fill.fore_color.rgb=RUST; bar.line.fill.background()
    return s

# 1 Title
s=prs.slides.add_slide(prs.slide_layouts[5]); bg(s,INK)
ti=s.shapes.title; ti.left,ti.top,ti.width,ti.height=Inches(0.9),Inches(2.3),W-Inches(1.8),Inches(1.4)
ti.text="Linen for your shelves"; style(ti.text_frame,44,OAT,True,PP_ALIGN.LEFT)
text(s,"Northwind Goods  ·  Sustainable homeware from Porto",Inches(0.9),Inches(3.7),Inches(11),Inches(0.6),24,SAGE)
text(s,"Wholesale range for independent boutiques",Inches(0.9),Inches(4.4),Inches(11),Inches(0.6),20,OAT)

# 2 Who we are
s=titled("A small studio with a big care for materials")
text(s,["Small, independent homeware brand based in Porto, Portugal",
        "Sustainability guides how we make and sell everything",
        "Five linen pieces in a calm, coordinated colour palette",
        "Made for shops that want quality and a story behind the product"],
     Inches(0.6),Inches(1.9),Inches(7.4),Inches(4.5),22)
for i,(c,n) in enumerate([(OAT,"Oat"),(SAGE,"Sage"),(RUST,"Rust"),(INK,"Ink")]):
    sw=s.shapes.add_shape(1,Inches(8.7+(i%2)*2.1),Inches(2.0+(i//2)*2.2),Inches(1.9),Inches(1.6))
    sw.fill.solid(); sw.fill.fore_color.rgb=c; sw.line.color.rgb=INK
    text(s,n,Inches(8.7+(i%2)*2.1),Inches(3.62+(i//2)*2.2),Inches(1.9),Inches(0.4),14,INK,False,PP_ALIGN.CENTER)

# 3 Range table
s=titled("The linen range")
hdr=["Product","Colours","Wholesale","RRP"]
tbl=s.shapes.add_table(len(rows)+1,4,Inches(0.6),Inches(1.9),W-Inches(1.2),Inches(4.2)).table
for j,wd in enumerate([4.6,4.0,1.7,1.83]): tbl.columns[j].width=Inches(wd)
for i in range(len(rows)+1):
    for j in range(4):
        c=tbl.cell(i,j)
        if i==0: v=hdr[j]
        else:
            r=rows[i-1]; v=[r["product"],r["colours"].title(),eur(r["w"]),eur(r["r"])][j]
        c.text=v; c.fill.solid(); c.fill.fore_color.rgb=INK if i==0 else (OAT if i%2 else RGBColor(0xE6,0xDF,0xD1))
        style(c.text_frame,18,OAT if i==0 else INK,i==0,PP_ALIGN.RIGHT if j>=2 else PP_ALIGN.LEFT)
text(s,"All prices in euros, per item or set.",Inches(0.6),Inches(6.4),Inches(10),Inches(0.5),14,SAGE)

# 4 Margin chart
s=titled("At least 50% margin on every piece")
s.shapes.add_picture(png,Inches(1.0),Inches(1.75),width=Inches(11.3))

# 5 Opening order
s=titled("Easy to start: the full range from "+eur(open_cost))
tbl=s.shapes.add_table(len(rows)+2,4,Inches(0.6),Inches(1.8),Inches(8.2),Inches(4.6)).table
for j,wd in enumerate([3.6,1.5,1.5,1.6]): tbl.columns[j].width=Inches(wd)
hdr=["Product","Min. order","Lead time","Order cost"]
for i in range(len(rows)+2):
    for j in range(4):
        c=tbl.cell(i,j)
        if i==0: v=hdr[j]
        elif i==len(rows)+1: v=["Full range at minimums","","",eur(open_cost)][j]
        else:
            r=rows[i-1]; v=[r["product"],str(r["m"]),f'{r["lead_time_weeks"]} weeks',eur(r["w"]*r["m"])][j]
        c.text=v; c.fill.solid(); c.fill.fore_color.rgb=INK if i in (0,len(rows)+1) else OAT
        style(c.text_frame,16,OAT if i in (0,len(rows)+1) else INK,i in (0,len(rows)+1),PP_ALIGN.LEFT if j==0 else PP_ALIGN.RIGHT)
text(s,[f"Sells for {eur(open_rrp)} at RRP",f"{eur(open_rrp-open_cost)} gross profit for your shop","Delivered in 3–4 weeks"],
     Inches(9.2),Inches(2.2),Inches(3.6),Inches(3.5),22,RUST,True)

# 6 Next steps
s=titled("Let's bring linen to your shop")
text(s,["Pick the pieces and colours that suit your customers",
        "Start small with our minimums, or take the full range",
        "We confirm your order and ship within 3–4 weeks",
        "Reorder bestsellers any time on the same terms"],
     Inches(0.6),Inches(1.9),Inches(11.5),Inches(3.6),22)
text(s,"Northwind Goods · Porto, Portugal",Inches(0.6),Inches(6.2),Inches(11),Inches(0.6),20,SAGE,True)

prs.save("outputs/northwind-linen-wholesale-pitch.pptx")
print(open_cost,open_rrp,avg_margin)
