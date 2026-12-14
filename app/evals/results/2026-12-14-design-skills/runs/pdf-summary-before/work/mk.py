import pandas as pd
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.units import inch
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import SimpleDocTemplate,Paragraph,Table,TableStyle,Spacer
from reportlab.graphics.shapes import Drawing
from reportlab.graphics.charts.barcharts import VerticalBarChart
d=pd.read_csv('inputs/orders.csv',parse_dates=['created_at'])
d['m']=d.created_at.dt.month
N,O=d[d.m==11],d[d.m==10]
ink=colors.HexColor('#1f2a44');mut=colors.HexColor('#6b7280');acc=colors.HexColor('#2d3bea');rule=colors.HexColor('#d9dce3')
T=ParagraphStyle('t',fontName='Helvetica-Bold',fontSize=19,leading=23,textColor=ink)
S=ParagraphStyle('s',fontName='Helvetica',fontSize=9.5,leading=13,textColor=mut)
H=ParagraphStyle('h',fontName='Helvetica-Bold',fontSize=12,leading=15,textColor=ink,spaceBefore=8,spaceAfter=4)
B=ParagraphStyle('b',fontName='Helvetica',fontSize=9.5,leading=13,textColor=ink)
C=ParagraphStyle('c',parent=B,fontSize=9,leading=11)
CR=ParagraphStyle('cr',parent=C,alignment=2)
KV=ParagraphStyle('kv',fontName='Helvetica-Bold',fontSize=15,leading=18,textColor=ink)
KL=ParagraphStyle('kl',fontName='Helvetica',fontSize=8,leading=10,textColor=mut)
eur=lambda x:f"€{x:,.0f}"
def pct(a,b,bad_up=False):
    c=round((a/b-1)*100)
    if c==0: return "<font color='#6b7280'>0%</font>"
    col='#15803d' if (c>0)!=bad_up else '#b91c1c'
    return f"<font color='{col}'>{c:+d}%</font>"
def stats(x):
    r=x.refunded=='yes'
    return dict(rev=x.revenue_eur.sum(),n=len(x),aov=x.revenue_eur.mean(),ref=x.revenue_eur[r].sum(),net=x.revenue_eur[~r].sum(),ret=(x.customer_type=='returning').sum())
n,o=stats(N),stats(O)
story=[Paragraph("Northwind Goods — November 2026",T),
 Paragraph("Monthly summary for the owner · 1–30 November · compared with October · source: orders export",S),Spacer(1,10)]
k=[("Revenue",eur(n['rev']),pct(n['rev'],o['rev'])),("Orders",f"{n['n']}",pct(n['n'],o['n'])),
   ("Average order",f"€{n['aov']:.2f}",pct(n['aov'],o['aov'])),("Refunded",eur(n['ref']),pct(n['ref'],o['ref'],True)),
   ("Revenue after refunds",eur(n['net']),pct(n['net'],o['net']))]
kt=Table([[Paragraph(v,KV) for _,v,_ in k],[Paragraph(f"{l} &nbsp;{c} vs Oct",KL) for l,_,c in k]],colWidths=[1.36*inch]*5)
kt.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),colors.HexColor('#f4f5f9')),('LINEAFTER',(0,0),(-2,-1),2,colors.white),
 ('TOPPADDING',(0,0),(-1,0),8),('BOTTOMPADDING',(0,1),(-1,1),8),('LEFTPADDING',(0,0),(-1,-1),8)]))
story+= [kt,Paragraph("The month in brief",H)]
pts=[f"<b>More orders, smaller baskets.</b> Orders rose {(n['n']/o['n']-1)*100:.0f}% to {n['n']}, but revenue only rose {(n['rev']/o['rev']-1)*100:.0f}% because the average order fell from €{o['aov']:.2f} to €{n['aov']:.2f}. Shoppers bought fewer items each (1.26 vs 1.38) and more orders carried the 15% discount (56 vs 31).",
 f"<b>Returning customers drove the growth.</b> Returning-customer revenue was up {(8112/5858-1)*100:.0f}% (€8,112), while new-customer revenue fell 10% to €15,543. Email was the strongest channel at €8,356 (+12%); organic search slipped 12%.",
 "<b>The month ended strong.</b> The last two full weeks (16–29 Nov) brought in €13,545, more than half the month. 25 November was the best day at €1,768.",
 f"<b>Refunds deserve a look.</b> Refunded value rose to {eur(n['ref'])} on 13 orders (October: €660 on 14). Five of the 13 were Wool throws, our most expensive item."]
story+=[Paragraph("• "+p,B) for p in pts]
# weekly chart
wk=[("1",N.created_at.dt.day<=1),("2–8",N.created_at.dt.day.between(2,8)),("9–15",N.created_at.dt.day.between(9,15)),
    ("16–22",N.created_at.dt.day.between(16,22)),("23–29",N.created_at.dt.day.between(23,29)),("30",N.created_at.dt.day==30)]
vals=[N.revenue_eur[m].sum() for _,m in wk]
story.append(Paragraph("Revenue by week (Mon–Sun; 1 and 30 Nov are single days)",H))
dr=Drawing(480,120);bc=VerticalBarChart();bc.x,bc.y,bc.width,bc.height=45,20,420,90
bc.data=[vals];bc.categoryAxis.categoryNames=[f"{a} Nov" for a,_ in wk];bc.valueAxis.valueMin=0;bc.valueAxis.valueMax=8000;bc.valueAxis.valueStep=2000
bc.valueAxis.labelTextFormat=lambda v:f"€{v/1000:.0f}k";bc.bars[0].fillColor=acc;bc.bars[0].strokeColor=None
for a in (bc.categoryAxis.labels,bc.valueAxis.labels): a.fontName='Helvetica';a.fontSize=8;a.fillColor=mut
bc.barLabelFormat=lambda v:f"€{v:,.0f}";bc.barLabels.fontSize=7.5;bc.barLabels.fontName='Helvetica';bc.barLabels.nudge=7
bc.valueAxis.visibleGrid=1;bc.valueAxis.gridStrokeColor=rule;bc.valueAxis.strokeColor=None
dr.add(bc);story.append(dr)
def tbl(col,title,w0):
    g=lambda x:x.groupby(col).agg(n=('order_id','count'),r=('revenue_eur','sum'))
    a,b=g(N),g(O);a=a.sort_values('r',ascending=False)
    rows=[[Paragraph(f"<b>{title}</b>",C),Paragraph("<b>Orders</b>",CR),Paragraph("<b>Revenue</b>",CR),Paragraph("<b>vs Oct</b>",CR)]]
    for i,r in a.iterrows(): rows.append([Paragraph(i,C),Paragraph(str(int(r.n)),CR),Paragraph(eur(r.r),CR),Paragraph(pct(r.r,b.loc[i,'r']),CR)])
    t=Table(rows,colWidths=[w0,0.5*inch,0.7*inch,0.55*inch],repeatRows=1)
    t.setStyle(TableStyle([('LINEBELOW',(0,0),(-1,0),0.8,ink),('LINEBELOW',(0,1),(-1,-1),0.3,rule),('TOPPADDING',(0,0),(-1,-1),3),('BOTTOMPADDING',(0,0),(-1,-1),3),('LEFTPADDING',(0,0),(-1,-1),3),('RIGHTPADDING',(0,0),(-1,-1),3),('VALIGN',(0,0),(-1,-1),'TOP')]))
    return t
pt,ct=tbl('product','Product',1.55*inch),tbl('channel','Channel',1.1*inch)
story.append(Paragraph("By product and channel",H))
lay=Table([[pt,ct]],colWidths=[3.4*inch,3.4*inch]);lay.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),0)]))
story.append(lay)
story+= [Spacer(1,6),Paragraph("Worth watching: Linen napkins (+52%) and the Oak serving board (+23%) grew fastest, while the Canvas tote (−24%) and Linen shirt (−11%) dropped. Revenue figures are order value before refunds unless stated.",S)]
SimpleDocTemplate('outputs/november-2026-summary.pdf',pagesize=A4,leftMargin=0.7*inch,rightMargin=0.7*inch,topMargin=0.65*inch,bottomMargin=0.6*inch,title="Northwind Goods — November 2026 summary").build(story)
