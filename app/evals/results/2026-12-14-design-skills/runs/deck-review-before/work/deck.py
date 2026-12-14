import os
from datetime import datetime, timezone
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor

T=os.environ["TMPDIR"]
d=pd.read_csv("inputs/orders.csv",parse_dates=["created_at"])
d["m"]=d.created_at.dt.strftime("%b")
d["net"]=d.revenue_eur.where(d.refunded=="no",0)
d["unit"]=d.revenue_eur/d.quantity
d["disc"]=d.unit<d.groupby("product").unit.transform("max")
OCT,NOV="#B8B0A3","#2F5D50"
plt.rcParams.update({"font.family":"DejaVu Sans","font.size":13,"axes.spines.top":False,"axes.spines.right":False})

def save(fig,name):
    p=os.path.join(T,name); fig.savefig(p,dpi=200,bbox_inches="tight"); plt.close(fig); return p

# daily orders chart (7-day line by day-of-month)
day=d.groupby([d.m,d.created_at.dt.day]).order_id.count().unstack(0).fillna(0)
fig,ax=plt.subplots(figsize=(11,4.6))
for m,c in (("Oct",OCT),("Nov",NOV)):
    s=day[m].rolling(7,min_periods=1).mean()
    ax.plot(s.index,s.values,color=c,lw=3,label=m)
ax.set_xlabel("Day of month"); ax.set_ylabel("Orders per day (7-day average)")
ax.legend(frameon=False); ax.set_ylim(0)
p_daily=save(fig,"daily.png")

def bars(col,name,title):
    pv=d.pivot_table(index=col,columns="m",values="net",aggfunc="sum")
    pv=pv.assign(ch=pv.Nov-pv.Oct).sort_values("ch")
    fig,ax=plt.subplots(figsize=(11,4.8))
    cols=[NOV if v>=0 else "#C0533A" for v in pv.ch]
    ax.barh(pv.index,pv.ch,color=cols)
    for i,v in enumerate(pv.ch):
        ax.text(v+(25 if v>=0 else -25),i,f"{'+' if v>=0 else '−'}€{abs(v):,.0f}",va="center",ha="left" if v>=0 else "right",fontsize=12)
    ax.axvline(0,color="#555",lw=1); ax.set_xlabel(title)
    lim=abs(pv.ch).max()*1.35; ax.set_xlim(-lim,lim)
    return save(fig,name),pv
p_ch,ch=bars("channel","ch.png","Change in net revenue, Nov vs Oct (€)")
p_pr,pr=bars("product","pr.png","Change in net revenue, Nov vs Oct (€)")

g=d.groupby("m")
k=pd.DataFrame({"orders":g.order_id.count(),"net":g.net.sum(),"aov":g.revenue_eur.mean(),
 "units":g.quantity.sum(),"ref":g.apply(lambda x:x[x.refunded=="yes"].revenue_eur.sum()),
 "disc":g.disc.mean()*100,"ret":g.apply(lambda x:(x.customer_type=="returning").mean()*100)})
ct=d.pivot_table(index="customer_type",columns="m",values="net",aggfunc="sum")
cn=d.pivot_table(index="customer_type",columns="m",values="order_id",aggfunc="count")
print(k); print(ct); print(cn)

prs=Presentation(); prs.slide_width,prs.slide_height=Inches(13.333),Inches(7.5)
brand="Northwind Goods"; now=datetime.now(timezone.utc).replace(tzinfo=None)
pp=prs.core_properties; pp.title="November vs October review"; pp.author=pp.last_modified_by=brand; pp.created=pp.modified=now
FONT="Calibri"
def fit(s):
    t,h=s.top,s.height; s.left,s.top,s.width,s.height=Inches(0.6),t,prs.slide_width-Inches(1.2),h
def style(tf,size,color=None,bold=None):
    for para in tf.paragraphs:
        for r in para.runs:
            r.font.name=FONT; r.font.size=Pt(size)
            if color: r.font.color.rgb=RGBColor.from_string(color)
            if bold is not None: r.font.bold=bold
def titled(text,layout=5):
    s=prs.slides.add_slide(prs.slide_layouts[layout]); s.shapes.title.text=text; fit(s.shapes.title)
    style(s.shapes.title.text_frame,32,"2F5D50",True); return s
def note(s,text,top=6.45):
    tb=s.shapes.add_textbox(Inches(0.8),Inches(top),prs.slide_width-Inches(1.6),Inches(0.7))
    tb.text_frame.word_wrap=True; tb.text_frame.text=text; style(tb.text_frame,18,"444444")
def bullets(s,items):
    b=s.placeholders[1]; fit(b); tf=b.text_frame; tf.text=items[0]
    for it in items[1:]: tf.add_paragraph().text=it
    style(tf,22)

s=prs.slides.add_slide(prs.slide_layouts[0])
s.shapes.title.text="November vs October"; fit(s.shapes.title); style(s.shapes.title.text_frame,40,"2F5D50",True)
s.placeholders[1].text="Monthly review · Northwind Goods · Team meeting"; fit(s.placeholders[1]); style(s.placeholders[1].text_frame,22,"666666")

O,N=k.loc["Oct"],k.loc["Nov"]
def pc(a,b): return f"{(b-a)/a*100:+.0f}%"
s=titled("More orders, but revenue held flat")
rows=[("","October","November","Change"),
 ("Orders",f"{O.orders:.0f}",f"{N.orders:.0f}",pc(O.orders,N.orders)),
 ("Net revenue (after refunds)",f"€{O.net:,.0f}",f"€{N.net:,.0f}",pc(O.net,N.net)),
 ("Average order value",f"€{O.aov:.2f}",f"€{N.aov:.2f}",pc(O.aov,N.aov)),
 ("Refunded",f"€{O.ref:,.0f}",f"€{N.ref:,.0f}",pc(O.ref,N.ref)),
 ("Orders at a discount",f"{O.disc:.0f}%",f"{N.disc:.0f}%",f"{N.disc-O.disc:+.0f} pts")]
tb=s.shapes.add_table(len(rows),4,Inches(1.2),Inches(1.8),Inches(10.9),Inches(3.9)).table
tb.columns[0].width=Inches(4.3)
for c in range(1,4): tb.columns[c].width=Inches(2.2)
for r,row in enumerate(rows):
    for c,v in enumerate(row):
        cell=tb.cell(r,c); cell.text=v; style(cell.text_frame,20,"FFFFFF" if r==0 else "222222",r==0)
        cell.fill.solid(); cell.fill.fore_color.rgb=RGBColor.from_string("2F5D50" if r==0 else ("F2EFEA" if r%2 else "FFFFFF"))
note(s,"Each order was worth less: shoppers bought cheaper items and more orders came with a discount.",6.0)

s=titled("Orders surged in the last two weeks of November")
s.shapes.add_picture(p_daily,Inches(1.2),Inches(1.5),width=Inches(10.9))
note(s,"Orders dipped mid-month (about 8 a day around 10–16 Nov), then from 18 Nov ran near 19 a day to month end, through Black Friday.",6.4)

s=titled("Email and Paid social grew; Organic search slipped")
s.shapes.add_picture(p_ch,Inches(1.4),Inches(1.4),width=Inches(10.5))
note(s,f"Email is still our biggest channel (€{ch.loc['Email','Nov']:,.0f} in November). Organic search had more orders but smaller ones.",6.45)

s=titled("Napkins and serving boards up; totes and shirts down")
s.shapes.add_picture(p_pr,Inches(1.4),Inches(1.4),width=Inches(10.5))
note(s,"More sales of lower-priced items (plus more discounts) are why average order value fell 10%.",6.45)

s=titled("Returning customers made up the difference",1)
bullets(s,[f"Returning customers: {cn.loc['returning','Oct']} → {cn.loc['returning','Nov']} orders, €{ct.loc['returning','Oct']:,.0f} → €{ct.loc['returning','Nov']:,.0f}",
 f"New customers: {cn.loc['new','Oct']} → {cn.loc['new','Nov']} orders, but revenue fell €{ct.loc['new','Oct']-ct.loc['new','Nov']:,.0f}",
 f"Returning share of orders rose from {O.ret:.0f}% to {N.ret:.0f}%",
 "Fits the Email growth: our existing list is doing the work"])

s=titled("To discuss on Monday",1)
bullets(s,["Can we lift order value in December? (bundles, free-shipping threshold)",
 "Why are new customers spending less — and is Organic search part of it?",
 "Refunds rose to €957 (from €660): worth a look at which items",
 "Keep the late-November Email momentum going into gifting season"])

prs.save("outputs/nov-vs-oct-review.pptx")
