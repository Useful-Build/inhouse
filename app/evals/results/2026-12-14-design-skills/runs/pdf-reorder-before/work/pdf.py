import csv, math
from collections import defaultdict
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import inch
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, KeepTogether
from reportlab.graphics.shapes import Drawing, String
from reportlab.graphics.charts.barcharts import HorizontalBarChart
from reportlab.graphics.charts.legends import Legend

SAFETY=7; COVER=30
rows=[]
for r in csv.DictReader(open("inputs/stock.csv")):
    on=int(r["on_hand"]); sold=int(r["sold_last_30_days"]); lt=int(r["lead_time_days"]); cost=float(r["unit_cost_eur"])
    d=sold/30; days=on/d; trig=lt+SAFETY
    qty=max(0,math.ceil((d*(lt+SAFETY+COVER)-on)/5)*5) if days<=trig else 0
    rows.append(dict(sku=r["sku"],name=r["product"],on=on,sold=sold,lt=lt,cost=cost,sup=r["supplier"],d=d,days=days,trig=trig,qty=qty,val=qty*cost,gap=max(0,lt-days)))
order=sorted([r for r in rows if r["qty"]],key=lambda r:-r["gap"])
hold=sorted([r for r in rows if not r["qty"]],key=lambda r:r["days"]-r["trig"])
total=sum(r["val"] for r in order); units=sum(r["qty"] for r in order)

INK=colors.HexColor("#1f2430"); MUTED=colors.HexColor("#6b7280"); ACC=colors.HexColor("#2d3bea"); RED=colors.HexColor("#c2410c"); RULE=colors.HexColor("#d9dce3")
H1=ParagraphStyle("h1",fontName="Helvetica-Bold",fontSize=19,leading=23,textColor=INK)
H2=ParagraphStyle("h2",fontName="Helvetica-Bold",fontSize=12.5,leading=16,textColor=INK,spaceBefore=12,spaceAfter=5)
B=ParagraphStyle("b",fontName="Helvetica",fontSize=10,leading=13.5,textColor=INK)
SM=ParagraphStyle("sm",parent=B,fontSize=8.5,leading=11)
SMB=ParagraphStyle("smb",parent=SM,fontName="Helvetica-Bold")
SMR=ParagraphStyle("smr",parent=SM,alignment=2)
SMBR=ParagraphStyle("smbr",parent=SMB,alignment=2)
CAP=ParagraphStyle("cap",parent=B,fontSize=8,leading=10.5,textColor=MUTED)
eur=lambda v:f"€{v:,.0f}"

def tbl(data,widths,right_from,bold_last=False):
    out=[]
    for i,row in enumerate(data):
        hdr=i==0 or (bold_last and i==len(data)-1)
        out.append([Paragraph(str(c),(SMBR if hdr else SMR) if j>=right_from else (SMB if hdr else SM)) for j,c in enumerate(row)])
    t=Table(out,colWidths=widths,repeatRows=1)
    st=[("LINEBELOW",(0,0),(-1,0),0.8,INK),("LINEBELOW",(0,1),(-1,-1),0.3,RULE),
        ("TOPPADDING",(0,0),(-1,-1),5),("BOTTOMPADDING",(0,0),(-1,-1),5),("VALIGN",(0,0),(-1,-1),"MIDDLE")]
    if bold_last: st.append(("LINEABOVE",(0,-1),(-1,-1),0.8,INK))
    t.setStyle(TableStyle(st)); return t

def footer(c,doc):
    c.saveState(); c.setFont("Helvetica",8); c.setFillColor(MUTED)
    c.drawString(doc.leftMargin,0.45*inch,"Northwind Goods · Weekly reorder plan · 14 December 2026")
    c.drawRightString(A4[0]-doc.rightMargin,0.45*inch,f"Page {doc.page}"); c.restoreState()

doc=SimpleDocTemplate("outputs/weekly-reorder-plan.pdf",pagesize=A4,leftMargin=0.75*inch,rightMargin=0.75*inch,topMargin=0.7*inch,bottomMargin=0.75*inch,title="Weekly reorder plan",author="Northwind Goods")
W=A4[0]-1.5*inch
s=[Paragraph("Weekly reorder plan",H1),Paragraph("Week of 14 December 2026 · based on stock.csv (10 products)",CAP),Spacer(1,10)]

s.append(Paragraph("Summary",H2))
s.append(Paragraph(f"Reorder <b>{len(order)} of 10 products</b> this week: <b>{units:,} units</b> for about <b>{eur(total)}</b> at cost, across {len({r['sup'] for r in order})} suppliers. "
  f"All {len(order)} will sell out <b>before a new order can arrive</b>, even if ordered today, so these should go out as soon as possible. "
  "The two wool throws and the linen napkins are the most urgent: they have the longest gap with nothing to sell.",B))
s.append(Spacer(1,6))
s.append(Paragraph("The other 4 products have enough stock for now. The oak serving board is the one to watch: it is only about 1 day above the point where it needs reordering, so it will likely be on next week's list.",B))

s.append(Paragraph("What to order",H2))
data=[["Product","Supplier","In stock","Sells / day","Days left","Arrives in","Order qty","Cost"]]
for r in order:
    data.append([f"{r['name']}<br/><font color='#6b7280'>{r['sku']}</font>",r["sup"],r["on"],f"{r['d']:.1f}",f"<font color='#c2410c'>{r['days']:.0f}</font>",f"{r['lt']} days",f"<b>{r['qty']}</b>",eur(r["val"])])
data.append(["Total","","","","","",f"{units:,}",eur(total)])
s.append(tbl(data,[W*x for x in (.22,.17,.09,.10,.09,.11,.10,.12)],2,bold_last=True))
s.append(Spacer(1,4))
s.append(Paragraph("Days left = stock on hand ÷ average daily sales over the last 30 days. Arrives in = supplier lead time. Red days-left figures are shorter than the lead time, meaning a stockout before the order lands.",CAP))

# chart
d=Drawing(W,230)
bc=HorizontalBarChart(); bc.x,bc.y,bc.width,bc.height=150,30,W-175,175
bc.data=[[round(r["days"],1) for r in rows][::-1],[r["lt"] for r in rows][::-1]]
bc.categoryAxis.categoryNames=[r["name"] for r in rows][::-1]
bc.categoryAxis.labels.fontName="Helvetica"; bc.categoryAxis.labels.fontSize=7.5; bc.categoryAxis.labels.dx=-4
bc.valueAxis.valueMin=0; bc.valueAxis.valueMax=210; bc.valueAxis.valueStep=30
bc.valueAxis.labels.fontName="Helvetica"; bc.valueAxis.labels.fontSize=7.5
bc.bars[0].fillColor=ACC; bc.bars[1].fillColor=colors.HexColor("#c9ccd6")
bc.bars.strokeColor=None; bc.groupSpacing=4; bc.barSpacing=0.5
bc.valueAxis.visibleGrid=True; bc.valueAxis.gridStrokeColor=RULE; bc.valueAxis.gridStrokeWidth=0.4
d.add(bc)
lg=Legend(); lg.x,lg.y=150,222; lg.alignment="right"; lg.columnMaximum=1; lg.fontName="Helvetica"; lg.fontSize=8
lg.colorNamePairs=[(ACC,"Days of stock left"),(colors.HexColor("#c9ccd6"),"Supplier lead time (days)")]; lg.dx=8; lg.dy=8; lg.deltax=110
d.add(lg)
s.append(KeepTogether([Paragraph("Stock left vs. time to restock",H2),Paragraph("Where the blue bar is shorter than the grey bar, the product runs out before a new order could arrive.",CAP),Spacer(1,4),d]))

s.append(Paragraph("Orders by supplier",H2))
bys=defaultdict(list)
for r in order: bys[r["sup"]].append(r)
data=[["Supplier","Products","Units","Cost"]]
for sup,items in sorted(bys.items(),key=lambda kv:-sum(i["val"] for i in kv[1])):
    data.append([sup,", ".join(f"{i['name']} ({i['qty']})" for i in items),sum(i["qty"] for i in items),eur(sum(i["val"] for i in items))])
data.append(["Total","",f"{units:,}",eur(total)])
s.append(tbl(data,[W*x for x in (.22,.52,.11,.15)],2,bold_last=True))

s.append(Paragraph("No order needed this week",H2))
data=[["Product","In stock","Days left","Reorder when below","Note"]]
for r in hold:
    margin=r["days"]-r["trig"]
    note="Watch: likely next week" if margin<7 else ("Overstocked: slow seller" if r["days"]>120 else "Comfortable")
    data.append([f"{r['name']} <font color='#6b7280'>{r['sku']}</font>",r["on"],f"{r['days']:.0f}",f"{r['trig']} days",note])
s.append(tbl(data,[W*x for x in (.34,.12,.12,.18,.24)],1))
s.append(Spacer(1,4))
s.append(Paragraph("The speckled ceramic mug has about 200 days of stock (24 sold last month). Consider featuring or bundling it rather than reordering.",CAP))

s.append(KeepTogether([Paragraph("How the numbers were worked out",H2),
 Paragraph(f"<b>Daily sales</b> = units sold in the last 30 days ÷ 30. "
 f"<b>Reorder now</b> if days of stock left is at or below the supplier lead time plus a {SAFETY}-day safety buffer. "
 f"<b>Order quantity</b> = enough to cover the lead time, the {SAFETY}-day buffer and {COVER} days of sales after the order arrives, minus stock on hand, rounded up to the nearest 5. "
 "Cost uses the unit cost in the file.",B),Spacer(1,6),
 Paragraph("<b>Things to check before ordering:</b> (1) The file doesn't show orders already placed with suppliers. If any are on the way, reduce these quantities. "
 "(2) The last 30 days include the run-up to the holidays. If January is usually quieter, these quantities may be on the high side, especially the wool throws (€7,820 together). "
 "(3) Because these items will run out before restock arrives, ask suppliers whether faster delivery is possible.",B)]))
doc.build(s,onFirstPage=footer,onLaterPages=footer)
