// SVG fragment for a 64 by 64 viewBox (-16 -16 64 64). t = elapsed milliseconds.
// Use a unique alphanumeric prefix for each simultaneously mounted instance.
function handoff(t,dark=false,id="relay"){
const ink=dark?'#ededef':'#151517',blue=dark?'#7b9ef0':'#1f44a8'
const arm='M2 30V22Q2 16 9 13L27 3V12.5L14 19.7Q11 21 11 25V30Z',foot='M16 30V23L25 18V30Z'
const clamp=x=>Math.min(1,Math.max(0,x)),p=(a,b)=>clamp((t-a)/(b-a)),s=x=>x*x*(3-2*x),e=(a,b)=>s(p(a,b)),out=(a,b)=>1-(1-p(a,b))**3
const group=(z,x=0,y=0,k=1,o=1)=>'<g transform="translate('+x+' '+y+') scale('+k+')" opacity="'+o+'">'+z+'</g>'
const dot=(x,y,r,c=ink,o=1)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+c+'" opacity="'+o+'"/>'
const path=(a,c=ink)=>'<path d="'+a+'" fill="'+c+'"/>'
const clip=(key,sh,z)=>'<defs><clipPath id="'+id+key+'">'+sh+'</clipPath></defs><g clip-path="url(#'+id+key+')">'+z+'</g>'
const ring=(x,y,r,o)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" stroke="'+blue+'" stroke-width=".34" fill="none" opacity="'+o+'"/>'
const beam=path(arm),base=path(foot),full=beam+base+dot(6,6,4)
if(t>=840)return full
 // A moving signal draws the arm, then lands in the head.
 function pos(v){let u=s(clamp((v-90)/395)),a=clamp((v-485)/250)
 let x=6.5+19*u*u,y=27-21*u-4.3*Math.sin(Math.PI*u)
 if(a>0){x=25.5-19.5*s(a)+1.2*Math.sin(Math.PI*2*a);y=6-9*Math.sin(Math.PI*a)}
 return [x,y]}
 let [x,y]=pos(t),m=out(320,615),r=out(0,125)*3.25+.75*e(585,730)
 let h=t>=485?-26:y-x+2+10*(1-e(88,190))-10*e(405,485)
 let z=clip('a','<polygon points="-50,'+(h-50)+' 50,'+(h+50)+' 50,110 -50,110"/>',beam)
 z+=group(base,0,9*(1-m),1,m)
 for(let n=6;n>0;n--){let [xx,yy]=pos(t-11*n);z+=dot(xx,yy,r*(1-n/7),blue,.23*e(110,260)*(1-e(600,735)))}
 return z+ring(6,6,3+9*out(710,840),.45*e(700,727)*(1-e(727,840)))+dot(x,y,r)+dot(x,y,r,blue,1-e(710,840))
}

// Coordinates refer to the 32-unit viewBox center. Target is a measured DOMRect.
function dock(elapsed, width, height, target, startSize=88) {
  const u=Math.min(1,Math.max(0,elapsed/420))
  const progress=u*u*(3-2*u)
  const size=startSize+(target.width-startSize)*progress
  const x=(width/2+startSize*1.5/32)*(1-progress)+(target.left+target.width/2)*progress
  const y=height/2*(1-progress)+(target.top+target.height/2)*progress
  return {x,y,size,progress}
}
if(typeof module!=='undefined')module.exports={handoff,dock}
