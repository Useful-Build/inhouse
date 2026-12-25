function frame(t,dark,ready=1050,size=88) {
 const {x,y,size:w,progress:q}=dock(t-ready,1280,720,{left:21,top:18,width:22,height:22},size)
 const bg=dark?'#111113':'#fafafa',fg=dark?'#ededef':'#151517',mut=dark?'#9898a2':'#66666e',card=dark?'#19191c':'#ffffff',line=dark?'#2c2c32':'#e7e7ea',blue=dark?'#7b9ef0':'#1f44a8'
 const rect=(x,y,w,h,r,c)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+c+'"/>'
 const txt=(x,y,s,str,c=fg,b=400)=>'<text x="'+x+'" y="'+y+'" font-size="'+s+'" font-family="Helvetica Neue, Arial, sans-serif" font-weight="'+b+'" fill="'+c+'">'+str+'</text>'
 let shell=txt(53,35,17,'Inhouse',fg,600)+txt(53,52,12,'Acme Supply',mut)+rect(12,75,222,36,9,line)+txt(23,99,16,'＋   New Task')+rect(12,140,222,36,9,line)+txt(268,35,16,'Today',fg,600)
 ;['Today','Library','Approvals','Routines','Activity','Tools'].forEach((a,i)=>{shell+=txt(52,164+i*38,15,a)+rect(25,152+i*38,13,13,i%2?7:3,mut)})
 shell+=txt(430,171,34,'Today',fg,600)+txt(430,214,16,'Needs your review',mut)
 ;['A reply to a customer','Delayed shipments','Weekly sales summary'].forEach((a,i)=>{let b=236+i*111;shell+=rect(430,b,660,98,15,card)+txt(456,b+39,17,a,fg,600)+rect(456,b+60,250+i*45,7,3,line)+txt(991,b+55,14,'Review',blue,500)})
 return '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">'+rect(0,0,1280,720,0,bg)+'<g opacity="'+Math.min(1,q*2)+'">'+shell+'</g><g opacity="'+(1-Math.min(1,q*5))+'">'+txt(611,360+size/2+27,15,'Loading…',mut)+'</g><g transform="translate('+x+' '+y+') scale('+w/32+') translate(-16 -16)">'+handoff(t,dark)+'</g></svg>'
}
