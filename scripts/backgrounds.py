"""Generates the bundled backgrounds. All original, no stock images."""
import numpy as np, cv2, os
W,H=1280,800
out='assets/backgrounds'
rng=np.random.default_rng(7)
y,x=np.mgrid[0:H,0:W].astype(np.float32); X=x/W; Y=y/H; A=x/H
def hx(c): c=c.lstrip('#'); return np.array([int(c[i:i+2],16) for i in (0,2,4)],np.float32)
def ramp(t,stops):
    t=np.clip(t,0,1); ps=[p for p,_ in stops]; cs=np.array([hx(c) for _,c in stops])
    return np.stack([np.interp(t,ps,cs[:,i]) for i in range(3)],-1).astype(np.float32)
def noise(sc,seed,oct=3):
    r=np.random.default_rng(seed); t=np.zeros((H,W),np.float32); a=1;tot=0
    for o in range(oct):
        g=r.random((int(H/W*sc*2**o)+4,int(sc*2**o)+4)).astype(np.float32)
        t+=a*cv2.resize(g,(W,H),interpolation=cv2.INTER_CUBIC); tot+=a; a*=.5
    return t/tot
def save(n,img,grain=2.2):
    big=cv2.resize(np.clip(img,0,255).astype(np.float32),(2560,1600),interpolation=cv2.INTER_CUBIC)
    g=rng.normal(0,grain,big.shape[:2]).astype(np.float32)
    big=np.clip(big+g[...,None],0,255).astype(np.uint8)
    cv2.imwrite(f'{out}/{n}.jpg',cv2.cvtColor(big,cv2.COLOR_RGB2BGR),[cv2.IMWRITE_JPEG_QUALITY,86])
def mesh(base,blobs):
    img=np.ones((H,W,3),np.float32)*hx(base)
    for bx,by,r,c,a in blobs:
        d=((A-bx*W/H)**2+(Y-by)**2)/r**2; m=(np.exp(-d*1.6)*a)[...,None]; img=img*(1-m)+hx(c)*m
    return img
ss=lambda a,b,t:(lambda q:q*q*(3-2*q))(np.clip((t-a)/(b-a),0,1))
# ridge: layered hills in morning haze
img=ramp(Y*1.35,[(0,'#F6C7A6'),(.45,'#F3DCCB'),(1,'#E9E4E0')])
sun=np.exp(-(((A-1.12)**2+(Y-.36)**2)/.02)); img=img*(1-.55*sun[...,None])+hx('#FFF3DC')*.55*sun[...,None]
for i,(b,amp,c) in enumerate([(.47,.10,'#C9B7C6'),(.56,.12,'#9E98B8'),(.67,.13,'#6A7399'),(.80,.13,'#3E4C73'),(.93,.12,'#1F2C4C')]):
    n=noise(3+i*1.2,40+i,5)[0]; ln=b-(n-.5)*amp*2.4; m=ss(-.0015,.0015,Y-ln[None,:])
    haze=np.clip((Y-ln[None,:])/.22,0,1)*.32; col=hx(c)*(1-haze[...,None])+hx('#E4D3D3')*haze[...,None]; img=img*(1-m[...,None])+col*m[...,None]
save('ridge',img)
# silk: lit folds
def drape(seed,f,ang,warp):
    # smooth cloth: a few wide sine folds bent by a slow curve, lit from one side
    u=A*np.cos(ang)+Y*np.sin(ang); v=-A*np.sin(ang)+Y*np.cos(ang)
    b=u+warp*np.sin(v*1.7+seed)+warp*.45*np.sin(v*3.1+u*1.2+seed*2)
    h=np.sin(b*f)*.6+np.sin(b*f*.53+1.1)*.9+.22*np.sin(b*f*2.3+v*1.4)
    d=np.cos(b*f)*.6+np.cos(b*f*.53+1.1)*.48+.5*np.cos(b*f*2.3+v*1.4)
    return h/1.7,d/1.6
def folds(seed,f,warp,ang):
    n1=noise(2.2,seed,2);n2=noise(2.6,seed+1,2); u=A*np.cos(ang)+Y*np.sin(ang)+(n1-.5)*warp; v=-A*np.sin(ang)+Y*np.cos(ang)+(n2-.5)*warp
    h=np.sin(u*f)+.45*np.sin(u*f*1.9+v*3)+.25*np.sin(v*f*.7+1.3); h=cv2.GaussianBlur(h.astype(np.float32),(0,0),5)
    gx=cv2.Sobel(h,cv2.CV_32F,1,0,ksize=3); gy=cv2.Sobel(h,cv2.CV_32F,0,1,ksize=3); return h,gx*.7+gy*.7
h,l=drape(1.1,9,.55,.16)
save('silk',ramp(.47+l*.36+h*.12,[(0,'#5A1540'),(.3,'#A8316A'),(.55,'#E46F98'),(.8,'#F9B9C6'),(1,'#FFE9E6')]))
# bloom: airy mesh
save('bloom',mesh('#E8E4FA',[(.1,.1,.55,'#9CC4FF',.95),(.85,.05,.55,'#FFC2DA',.95),(.95,.85,.6,'#FFDDA8',.95),(.15,.95,.6,'#B9A6FF',.9),(.52,.5,.3,'#FFFFFF',.6)]))
# tide: stacked translucent waves
img=ramp(Y,[(0,'#CFEFF2'),(1,'#7CCFE0')])
for i in range(8):
    ln=.16+i*.115+.045*np.sin(A[0]*(2.2+i*.23)*np.pi*.7+i*1.7)+.02*np.sin(A[0]*7+i*2.3); d=Y-ln[None,:]; m=ss(-.0015,.0015,d); c=ramp(np.full((1,1),i/7),[(0,'#8FDCE4'),(.4,'#2FA7C6'),(1,'#0B3F6E')])[0,0]
    sh=np.exp(-np.clip(-d,0,None)/.03)*(d<0)*.20; img*=1-sh[...,None]; edge=np.exp(-np.clip(d,0,None)/.05)*.22; col=c*(1-edge[...,None])+255*edge[...,None]; img=img*(1-m[...,None])+col*m[...,None]
save('tide',img)
# ember: heat rising in the dark
n=noise(3,21,3); t=np.clip((Y-.25)*1.25+(n-.5)*.9,0,1); save('ember',ramp(t,[(0,'#120B12'),(.35,'#3A1020'),(.6,'#B32A1E'),(.8,'#F5762A'),(1,'#FFC46B')]),3)
# moss
h,l=drape(3.4,6.5,2.2,.2); save('moss',ramp(.46+l*.34+h*.14,[(0,'#0C2A20'),(.4,'#1E6045'),(.7,'#7DB27A'),(1,'#DDEBC0')]))
# dusk: horizon glow over still water
hz=.62; up=ramp(Y/hz,[(0,'#1B1B4B'),(.45,'#5B3B8C'),(.75,'#D9638A'),(.93,'#FFA66B'),(1,'#FFD9A0')]); dn=ramp((Y-hz)/(1-hz),[(0,'#F7A57A'),(.2,'#B5597F'),(.6,'#4A2F6E'),(1,'#17163D')])
rip=noise(5,5,2)*0+np.sin((Y-hz)*420/(.25+(Y-hz)*3+1e-3)+noise(9,8,2)*9)*.5; img=np.where((Y<hz)[...,None],up,dn*(1+rip[...,None]*.07)); g=np.exp(-(((A-.8)**2)/.05+((Y-hz)**2)/.012))[...,None]; save('dusk',img*(1-.6*g)+hx('#FFF0CF')*.6*g)
# mat: a cutting mat
img=ramp(.5+(noise(3,3,2)-.5)*.5+(.5-Y)*.12,[(0,'#0B4A50'),(1,'#12707A')]); big=cv2.resize(img,(2560,1600))
for s,c,w in [(40,.10,1),(200,.30,2)]:
    m=np.zeros((1600,2560),np.float32)
    for q in range(-20,2600,s): m[:,max(0,q):max(0,q)+w]=1; m[max(0,q):max(0,q)+w,:]=1
    big=big*(1-m[...,None]*c)+hx('#CFF3EE')*m[...,None]*c
m=np.zeros((1600,2560),np.uint8); cv2.line(m,(180,1600),(1780,0),255,3,cv2.LINE_AA); cv2.line(m,(380,1600),(380+924,0),255,3,cv2.LINE_AA); cv2.circle(m,(1980,980),400,255,3,cv2.LINE_AA); m=m[...,None]/255*.28; big=big*(1-m)+hx('#CFF3EE')*m
big=np.clip(big+rng.normal(0,2,big.shape[:2])[...,None],0,255).astype(np.uint8); cv2.imwrite(f'{out}/mat.jpg',cv2.cvtColor(big,cv2.COLOR_RGB2BGR),[cv2.IMWRITE_JPEG_QUALITY,86])
# plaster: warm wall, raking light, leaf-like shade
n=noise(60,14,4); e=cv2.Sobel(cv2.GaussianBlur(n,(0,0),1.2),cv2.CV_32F,1,1,ksize=5); e/=np.abs(e).max(); beam=ss(.0,.5,np.sin((A*.9+Y*.75)*5.2+.6+(noise(2,2,2)-.5)*1.2)*.5+.5); save('plaster',ramp(.35+beam*.5+e*.10,[(0,'#A9AEBA'),(.4,'#CDD0D8'),(.8,'#EEEDEB'),(1,'#FFFDF8')]),2)
# neon: long-exposure streaks
img=np.ones((H,W,3),np.float32)*hx('#0B0A1E')
for i in range(46):
    c0=['#FF2E93','#2E6BFF','#8B3DFF','#19D3DA'][i%4]; o=rng.random(); ln=.5+(o-.5)*1.1+.16*np.sin(A[0]*(1.6+.5*np.sin(i))+i*.35)+(A[0]-.8)*(-.32); wd=.002+.022*rng.random()**2; m=np.exp(-((Y-ln[None,:])/wd)**2)*(.10+.38*rng.random()); img+=hx(c0)*m[...,None]
img+=cv2.GaussianBlur(np.clip(img-20,0,255),(0,0),30)*.55; save('neon',img)
# fog
img=ramp(Y,[(0,'#DDE4EC'),(1,'#A9B7C7')])
for i in range(5):
    n=noise(4+i*2,60+i,4)[0]; ln=.35+i*.14-(n-.5)*.22; d=Y-ln[None,:]; m=ss(-.02,.02,d)*np.exp(-np.clip(d,0,None)/.28)*(.35+.1*i); img=img*(1-m[...,None])+hx(['#B7C3D1','#94A5B8','#73879D','#556A82','#3A4E66'][i])*m[...,None]
save('fog',img)
# ink: contour lines on paper
n=noise(1.7,77,3); n=cv2.resize(cv2.GaussianBlur(n,(0,0),6),(2560,1600),interpolation=cv2.INTER_CUBIC); gx=cv2.Sobel(n,cv2.CV_32F,1,0,ksize=5,scale=1/128); gy=cv2.Sobel(n,cv2.CV_32F,0,1,ksize=5,scale=1/128); g=np.hypot(gx,gy)+1e-6
lv=n*46; d=np.abs(lv-np.round(lv))/(g*46); major=(np.round(lv)%5==0); w=np.where(major,1.7,.8); m=np.clip(w+.6-d,0,1)*np.where(major,.75,.42); base=ramp_big=np.ones((1600,2560,3),np.float32)*hx('#F2F4FA'); base=base-(n[...,None]-.5)*np.array([46,36,14],np.float32); big=base*(1-m[...,None])+hx('#24408E')*m[...,None]
big=np.clip(big+rng.normal(0,1.6,big.shape[:2])[...,None],0,255).astype(np.uint8); cv2.imwrite(f'{out}/ink.jpg',cv2.cvtColor(big,cv2.COLOR_RGB2BGR),[cv2.IMWRITE_JPEG_QUALITY,86])
sheet=np.vstack([np.hstack([cv2.resize(cv2.imread(f'{out}/{n}.jpg'),(480,300),interpolation=cv2.INTER_AREA) for n in r]) for r in [['ridge','silk','bloom','tide'],['ember','moss','dusk','mat'],['plaster','neon','fog','ink']]]); cv2.imwrite('/tmp/sheet.jpg',sheet)
