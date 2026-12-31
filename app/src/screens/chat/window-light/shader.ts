// What each point of a window-light tile looks like (engine.ts): low sun, or the moon in the dark theme, falls through the
// two arched windows of the Inhouse mark onto a plaster wall, past an olive branch that moves in a breeze. When the picture
// is there it shows where the light falls first, then the light opens until all of it is lit.
export const VERTEX = `#version 300 es
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.-1.,0,1); }`

export const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 R;             // the tile, in pixels
uniform vec2 O;             // its place in the grid, in tiles, so one breeze crosses them all
uniform float T;            // seconds
uniform float P;            // how far in the picture is, 0 to 1
uniform float D;            // 1 in the dark theme
uniform float S;            // which tile this is: each has its own fall of light
uniform sampler2D I;        // the picture, cropped to the tile
uniform sampler2D L;        // the branch: the near one in red, a farther one in green
out vec4 o;
#define sat(x) clamp(x,0.,1.)
float h1(float n){ return fract(sin(n*127.1+11.7)*43758.5453); }
float h2(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y); }
vec2 gradient(vec2 i){ float a=h2(i)*6.2832; return vec2(cos(a),sin(a)); }
// The slope of smooth noise, exact.
vec2 slope(vec2 p){ vec2 i=floor(p), f=p-i, v=f*f*f*(f*(f*6.-15.)+10.), dv=30.*f*f*(f*(f-2.)+1.);
  vec2 ga=gradient(i),gb=gradient(i+vec2(1,0)),gc=gradient(i+vec2(0,1)),gd=gradient(i+vec2(1,1));
  float a=dot(ga,f),b=dot(gb,f-vec2(1,0)),c=dot(gc,f-vec2(0,1)),d=dot(gd,f-vec2(1,1));
  return ga+v.x*(gb-ga)+v.y*(gc-ga)+v.x*v.y*(ga-gb-gc+gd)+dv*(v.yx*(a-b-c+d)+vec2(b,c)-a); }
float ease(float x){ x=sat(x); return x*x*x*(x*(x*6.-15.)+10.); }
mat2 rot(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }
vec3 lin(vec3 c){ return pow(c,vec3(2.2)); }
vec3 gam(vec3 c){ return pow(max(c,0.),vec3(1./2.2)); }
float arch(vec2 q, vec2 b){ q.x=abs(q.x); float cy=-b.y+b.x;
  if(q.y<cy) return length(vec2(q.x,q.y-cy))-b.x;
  vec2 d=q-b; return min(max(d.x,d.y),0.)+length(max(d,0.)); }
float joined(float a,float b,float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*k*.25; }
// A blur the size of the sun is what makes the leaves shadows and not shapes.
float leaves(vec2 q, float far, float b, float n){ float s=0.; float lod=max(0.,log2(b*1024.*1.65/sqrt(n))); float j=h2(gl_FragCoord.xy)*6.28;
  for(float f=0.;f<n;f++){ float r=sqrt((f+.5)/n)*b; float a=f*2.39996+j*.35; vec4 t=textureLod(L,q+vec2(cos(a),sin(a))*r,lod); s+=mix(t.r,t.g,far); } return s/n; }
void main(){
  vec2 u=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)/R; vec2 p=(u-.5)*R/min(R.x,R.y);
  float open=ease((P-.24)/.70), shown=ease((P-.01)/.34), rise=ease(P/.34);
  float own=step(.5,S);
  // Where the light falls: it leans with the sun and creeps along the wall.
  vec2 q=p; q.x+=.46*q.y; q=rot(-.10)*q; q+=vec2(.026*sin(T*.071+S)+.03,.016*cos(T*.053+S)+.015);
  q+=own*vec2((h1(S*2.1)-.5)*.16,(h1(S*4.7)-.5)*.10);
  vec2 b=vec2(.172,.372);
  // It opens by going soft and wide, as sun does when a curtain is drawn.
  float sd=joined(arch(q+vec2(.208,0.),b),arch(q-vec2(.208,0.),b),.001+.5*open)-open*1.05;
  float soft=.0085+.030*sat(q.y+.42)+.62*open*(1.-open)+.10*open;
  float W=smoothstep(soft,-soft,sd);
  // The breeze bends the branch from its root, then runs through the leaves. Every other tile has it from the other side.
  float w=T-(p.x+O.x)*.55; float gust=.35+.65*pow(.5+.5*sin(w*.46+.9*sin(w*.19)),1.6);
  vec2 lp=p; lp.x+=.40*lp.y; lp.x*=1.-2.*own*mod(S,2.);
  vec2 root=vec2(.74,-.66), rp=lp-root; float reach=length(rp); rp/=1.+own*(h1(S*3.3)-.5)*.16;
  float hang=own*(h1(S*5.1)-.5)*.22;
  float bend=((.050*sin(w*.83)+.026*sin(w*1.37+1.1))*(.35+gust)+.045*gust)*(.25+.75*reach);
  vec2 near=root+rot(hang+bend)*rp, far=root+rot(hang+bend*.7+.014*sin(w*.51))*rp;
  vec2 flutter=(vec2(noise(lp*7.+vec2(w*1.5,0.)),noise(lp*7.+vec2(9.,w*1.3)))-.5)*.040*(.25+gust);
  vec2 run=vec2(-.16,.10)*ease(P/.85);
  float n1=0., n2=0.; if(W>.002 && P<.80){ n1=leaves((near+flutter+run)/1.8+.5,0.,.0032+.0050*sat(lp.y+.35)+.02*open,11.);
    n2=leaves((far+flutter*.5+run*1.6)/1.8+.5,1.,.021+.02*open,9.); }
  float fade=1.-ease((P-.28)/.48);
  float light=W*(1.-.95*n1*fade)*(1.-.46*n2*fade);
  // Plaster: long, shallow trowel strokes, seen only because the light rakes across.
  vec2 tp=rot(.42)*(p+O)+S*3.; vec2 sl=slope(tp*vec2(3.2,7.5))+.62*slope(tp*vec2(9.,17.)+4.)+.30*slope(tp*vec2(34.,41.)+9.);
  float rake=clamp(dot(sl,vec2(-.72,-.50)),-1.4,1.4);
  float cloud=1.-.05*(.5+.5*sin(T*.31+S)*sin(T*.17+2.));
  vec3 sun=lin(mix(vec3(1.,.978,.918),vec3(.600,.745,1.),D))*cloud;
  vec3 shade=mix(lin(mix(vec3(.786,.808,.846),vec3(.112,.130,.190),D)),lin(mix(vec3(.648,.678,.738),vec3(.046,.055,.090),D)),sat(.10+u.y*.62+u.x*.34));
  float away=max(sd,0.); shade+=sun*(exp(-away*8.)*.085+exp(-away*2.4)*.060)*mix(1.,.26,D)*(1.-open);   // what the lit wall gives back
  shade*=(1.+rake*.018)*(1.-.13*W*(1.-open));
  vec3 lit=sun*mix(mix(1.06,.95,sat(u.y*1.1)),mix(1.08,.70,sat(u.y*1.15)),D)*(1.+rake*.030);
  vec3 rim=lin(mix(vec3(.70,.40,.16),vec3(.08,.22,.60),D))*light*(1.-light)*4.*.13*(1.-open);
  vec3 k=mix(shade,lit,light)+rim;
  if(P>0.){
    // The picture is on the wall, not faded over it: lit where the light falls, in the leaves' shadow where they hang.
    vec3 im=lin(textureLod(I,(u-.5)*(1.-.03*pow(1.-sat(P/.9),3.))+.5,0.).rgb);
    vec3 wall=mix(vec3(1.),im,shown*smoothstep(soft*1.9,soft*.45,sd));
    vec3 bright=mix(vec3(1.),lit*mix(1.,mix(1.08,1.42,D),rise),1.-ease((P-.30)/.62));
    vec3 dim=mix(shade*mix(1.,mix(.92,1.2,D),rise),mix(vec3(.30,.34,.44),vec3(.13,.16,.26),D),ease((P-.10)/.34)*W);
    k=wall*mix(dim,bright,light)+rim*(1.-shown);
    k=mix(k,im,ease((P-.76)/.24));
  }
  // A grain finer than one step of colour, so the wall's long falls of light don't band.
  o=vec4(gam(k)+(h2(gl_FragCoord.xy+fract(T)*61.)-.5)*1.4/255.,1.); }`
