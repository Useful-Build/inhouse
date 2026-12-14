import os, pandas as pd
from datetime import date
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle, Image

d=pd.read_csv('inputs/orders.csv',parse_dates=['created_at'])
d['m']=d.created_at.dt.strftime('%Y-%m')
o,n=d[d.m=='2026-10'],d[d.m=='2026-11']
def pct(a,b): return (a-b)/b*100
rev_n,rev_o=n.revenue_eur.sum(),o.revenue_eur.sum()
ord_n,ord_o=len(n),len(o)
aov_n,aov_o=rev_n/ord_n,rev_o/ord_o
refn=n[n.refunded=='yes']; refo=o[o.refunded=='yes']
ret_n=n[n.customer_type=='returning'].revenue_eur.sum(); ret_o=o[o.customer_type=='returning'].revenue_eur.sum()
new_n=n[n.customer_type=='new'].revenue_eur.sum(); new_o=o[o.customer_type=='new'].revenue_eur.sum()
wool=refn[refn['product']=='Wool throw']
print(rev_n,rev_o,pct(rev_n,rev_o),ord_n,ord_o,aov_n,aov_o,len(refn),refn.revenue_eur.sum(),len(wool),wool.revenue_eur.sum(),pct(ret_n,ret_o),pct(new_n,new_o))
def eur(x): return f"€{x:,.0f}"
def sg(x): return f"{'+' if x>=0 else ''}{x:.0f}%"

INK, MUTED, LINE = colors.HexColor("#1F2328"), colors.HexColor("#5B6470"), colors.HexColor("#E5E7EB")
TITLE = ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=22, leading=26, textColor=INK, spaceAfter=4)
META = ParagraphStyle("meta", fontName="Helvetica", fontSize=8, leading=11, textColor=MUTED, spaceAfter=12)
H2 = ParagraphStyle("h2", fontName="Helvetica-Bold", fontSize=13, leading=16, textColor=INK, spaceBefore=14, spaceAfter=4)
BODY = ParagraphStyle("body", fontName="Helvetica", fontSize=10, leading=14.5, textColor=INK, spaceAfter=6)
CELL = ParagraphStyle("cell", parent=BODY, spaceAfter=0)
NUM = ParagraphStyle("num", parent=CELL, alignment=TA_RIGHT)
HEAD = ParagraphStyle("head", parent=CELL, fontName="Helvetica-Bold", fontSize=8, textColor=MUTED)
HEAD_NUM = ParagraphStyle("head_num", parent=HEAD, alignment=TA_RIGHT)
KPI = ParagraphStyle("kpi", fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=INK)
LABEL = ParagraphStyle("label", fontName="Helvetica", fontSize=8, leading=11, textColor=MUTED)
CAP = ParagraphStyle("cap", parent=LABEL, spaceBefore=2)
doc = SimpleDocTemplate("outputs/november-summary.pdf", pagesize=A4, leftMargin=54, rightMargin=54, topMargin=54, bottomMargin=54, title="November summary", author="Northwind Goods")
W = doc.width
def data_table(header, rows, numeric, widths):
    cells = [[Paragraph(h, HEAD_NUM if numeric[i] else HEAD) for i, h in enumerate(header)]]
    cells += [[Paragraph(str(v), NUM if numeric[i] else CELL) for i, v in enumerate(r)] for r in rows]
    t = Table(cells, colWidths=[w * W for w in widths])
    t.setStyle(TableStyle([("LINEBELOW",(0,0),(-1,-1),0.5,LINE),("VALIGN",(0,0),(-1,-1),"TOP"),("TOPPADDING",(0,0),(-1,-1),3),("BOTTOMPADDING",(0,0),(-1,-1),3),("LEFTPADDING",(0,0),(-1,-1),0),("RIGHTPADDING",(0,0),(-1,-1),8)]))
    return t
def kpi_row(items):
    cells=[[Paragraph(a,LABEL) for a,_,_ in items],[Paragraph(b,KPI) for _,b,_ in items],[Paragraph(c,LABEL) for _,_,c in items]]
    t=Table(cells,colWidths=[W/len(items)]*len(items))
    t.setStyle(TableStyle([("LEFTPADDING",(0,0),(-1,-1),0),("TOPPADDING",(0,0),(-1,-1),1),("BOTTOMPADDING",(0,0),(-1,-1),1),("LINEABOVE",(0,0),(-1,0),0.5,LINE)]))
    return t
def footer(c, doc):
    c.saveState(); c.setFont("Helvetica",8); c.setFillColor(MUTED)
    c.drawString(54,30,"Northwind Goods  ·  November 2026 summary"); c.restoreState()

# chart: revenue by channel Oct vs Nov
ch=sorted(n.channel.unique(), key=lambda c:-n[n.channel==c].revenue_eur.sum())
vo=[o[o.channel==c].revenue_eur.sum()/1000 for c in ch]; vn=[n[n.channel==c].revenue_eur.sum()/1000 for c in ch]
plt.rcParams.update({"font.family":["Arial","DejaVu Sans"],"font.size":9,"axes.spines.top":False,"axes.spines.right":False,"axes.spines.left":False,"axes.edgecolor":"#E5E7EB","axes.grid":True,"axes.grid.axis":"y","grid.color":"#E5E7EB","axes.axisbelow":True,"text.color":"#1F2328","xtick.color":"#5B6470","ytick.color":"#5B6470","ytick.left":False,"legend.frameon":False})
fig,ax=plt.subplots(figsize=(7.2,2.3)); import numpy as np; x=np.arange(len(ch))
ax.bar(x-0.19,vo,0.36,color="#CED4DA",label="October"); b=ax.bar(x+0.19,vn,0.36,color="#3B5BDB",label="November")
for xi,v in zip(x,vn): ax.text(xi+0.19,v+0.12,f"{v:.1f}k",ha="center",fontsize=8,color="#1F2328")
ax.set_xticks(x,ch); ax.set_ylabel("EUR thousands"); ax.legend(loc="upper right",ncol=2)
png=os.path.join(os.environ["TMPDIR"],"chan.png"); fig.savefig(png,dpi=200,bbox_inches="tight"); plt.close(fig)

em_n=n[n.channel=='Email'].revenue_eur.sum(); em_o=o[o.channel=='Email'].revenue_eur.sum()
os_n=n[n.channel=='Organic search'].revenue_eur.sum(); os_o=o[o.channel=='Organic search'].revenue_eur.sum()

summary=(f"November brought in <b>{eur(rev_n)}</b> from {ord_n} orders: {pct(ord_n,ord_o):.0f}% more orders than October, but revenue rose only "
 f"{pct(rev_n,rev_o):.0f}% because the average order was smaller ({eur(aov_n)} vs {eur(aov_o)}). Returning customers drove the gain, "
 f"spending {pct(ret_n,ret_o):.0f}% more. Refunds held at {len(refn)} orders but cost more ({eur(refn.revenue_eur.sum())}), "
 f"and {len(wool)} of them were the Wool throw.")

pr=[]
for p in sorted(n['product'].unique(), key=lambda p:-n[n['product']==p].revenue_eur.sum()):
    a=n[n['product']==p]; b=o[o['product']==p]
    pr.append([p,int(a.quantity.sum()),eur(a.revenue_eur.sum()),sg(pct(a.revenue_eur.sum(),b.revenue_eur.sum())),int((a.refunded=='yes').sum())])

story=[Paragraph("November: more orders, smaller baskets",TITLE),
 Paragraph(f"Northwind Goods orders, 1 to 30 Nov 2026, compared with October. Source: orders.csv. Made {date.today():%-d %b %Y}.",META),
 Paragraph(summary,BODY), Spacer(1,6),
 kpi_row([("Revenue",eur(rev_n),f"{sg(pct(rev_n,rev_o))} vs October ({eur(rev_o)})"),("Orders",str(ord_n),f"{sg(pct(ord_n,ord_o))} vs October ({ord_o})"),
          ("Average order",eur(aov_n),f"{sg(pct(aov_n,aov_o))} vs October ({eur(aov_o)})"),("Refunded",eur(refn.revenue_eur.sum()),f"{len(refn)} orders (Oct: {len(refo)}, {eur(refo.revenue_eur.sum())})")]),
 Paragraph(f"Email grew most; organic search slipped",H2),
 Paragraph(f"Email was the biggest channel at {eur(em_n)} ({sg(pct(em_n,em_o))}). Organic search fell {abs(pct(os_n,os_o)):.0f}% to {eur(os_n)}.",BODY),
 Image(png,width=W,height=W*2.3/7.2),
 Paragraph("Revenue by channel, EUR thousands, including orders later refunded.",CAP),
 KeepTogether([Paragraph("Wool throw leads sales and refunds",H2),
  data_table(["Product","Units","Revenue","vs Oct","Refunds"],pr,[False,True,True,True,True],[0.44,0.12,0.16,0.14,0.14])]),
 KeepTogether([Paragraph("Next steps",H2),
  Paragraph(f"1. Look into the {len(wool)} Wool throw refunds ({eur(wool.revenue_eur.sum())}) for a shared cause: damage, sizing or colour.",BODY),
  Paragraph(f"2. Keep investing in email and returning customers; they produced most of the month's growth.",BODY),
  Paragraph(f"3. Check why the average order fell and why Canvas tote and Organic search dropped; a bundle or free-shipping threshold could lift basket size.",BODY)])]
doc.build(story,onFirstPage=footer)
