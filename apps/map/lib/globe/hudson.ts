// Same east/up/south frame and 60 Hz clock as traffic.ts. The historical
// AIS replay is visual only. Facades, wakes and lights are estimates.
import { createScene } from "./hudson-scene";
import { lonLatToEnu, type MidtownScene, type TrafficWorld } from "./traffic";
import type { Fleet } from "./pilots";
import { drawVehicle } from "./vehicle-art";

type Buildings = MidtownScene["buildings"][number] & {heightM: number};
type Pt = { x: number; z: number };
type View = Pt & { scale: number; width: number; height: number };
const Z = 2 ** 18;
export function hudsonExtent(origin: MidtownScene["origin"]) {
  const corner = (x: number,y: number) => lonLatToEnu(origin, x/Z*360-180,
    Math.atan(Math.sinh(Math.PI*(1-2*y/Z)))*180/Math.PI);
  const nw = corner(77180,98503), se = corner(77194,98513);
  return { ...nw, width:se.x-nw.x, height:se.z-nw.z };
}

export async function hudsonAssets(signal: AbortSignal) {
  const relief = readRelief(signal).catch(() => null);
  // Scene cancellation and a network timeout are independent. A slow
  // decoder must not invalidate an aerial whose bytes already arrived.
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 15000);
    try {
      const load = async (path: string) => {
        const r = await fetch(path, { signal: request.signal, cache: attempt ? "reload" : "default" });
        if (!r.ok) throw Error(path + " " + r.status);
        return r;
      };
      const [blob, data] = await Promise.all([
        load("/practice/hudson-2024.webp").then(r => r.blob()),
        load("/practice/hudson-buildings.json").then(r => r.json()),
      ]);
      clearTimeout(timer);
      const buildings: Buildings[] = Array.isArray(data?.buildings) ? data.buildings : [];
      if (!buildings.length || !buildings.some(b => b.heightM > 1)) throw Error("Missing city footprints");
      const image = await createImageBitmap(blob);
      if (signal.aborted || image.width * 10 !== image.height * 14 || image.width > 4096) {
        image.close(); throw Error("Unexpected aerial");
      }
      return { image, buildings, relief: await relief };
    } catch (error) {
      if (signal.aborted || attempt) throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      cancel();
    }
  }
}

function surface(width: number, height: number) {
  const c = document.createElement("canvas");
  c.width=width; c.height=height;
  const ctx=c.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  return ctx;
}

async function readRelief(signal:AbortSignal) {
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal.addEventListener("abort",cancel,{once:true});
  const timeout=setTimeout(cancel,3800);
  try {
    const r=await fetch("/practice/hudson-relief.png",{signal:controller.signal});
    if(!r.ok)return null;
    const blob=await r.blob();
    if(blob.size>4000000)return null;
    const bitmap=await createImageBitmap(blob,{colorSpaceConversion:"none"});
    try {
      if(bitmap.width!==1792||bitmap.height!==1280||signal.aborted)return null;
      const ctx=surface(1792,1280);
      ctx.drawImage(bitmap,0,0);
      return ctx.getImageData(0,0,1792,1280).data;
    } finally { bitmap.close(); }
  } finally {
    clearTimeout(timeout); signal.removeEventListener("abort",cancel);
  }
}

// Red = metres above local ground. Green = observed. Never smear an
// unknown pixel into an adjacent roof. The footprint grid stays authoritative
// for vehicle collisions, even when a scan and a newer roof disagree.
export function applyRelief(base:Uint8ClampedArray,scan:Uint8ClampedArray,w:number,h:number){
  if(scan.length!==w*h*4||base.length!==scan.length)return 0;
  const stride=w*4;
  let used=0;
  for(let j=1;j<h-1;j++)for(let i=1,p=4*(j*w+1);i<w-1;i++,p+=4){
    if(scan[p+1]!==255 || scan[p]<3) continue;
    // Reject solitary returns and avoid introducing tall pre-2024
    // structures where the newer footprints only show road or water.
    if(!base[p] && (scan[p]>28 || scan[p]<5))continue;
    const value=scan[p];
    let support=0;
    for(let q=p-stride;q<=p+stride;q+=stride)
      for(let k=q-4;k<=q+4;k+=4)if(scan[k+1]===255 && Math.abs(scan[k]-value)<=3)support++;
    if(support<4)continue;
    if(!base[p]) {
      if(support<7)continue;
      base[p+2]=255;
    }
    base[p]=value;base[p+3]=255;used++;
  }
  return used;
}

// Conditional slice of a joint space-time Gaussian. Cov(X,t) = v * sigmaT².
// The spatial covariance below is the conditional covariance at fixed t.
export function sliceAt(dt: number, sigmaT: number, x: number, y: number, z: number,
  vx: number, vy: number, vz: number) {
  return {x:x+vx*dt, y:y+vy*dt, z:z+vz*dt, alpha:Math.exp(-0.5*(dt/sigmaT)**2)};
}
const sinPitch = 0.94, cosPitch = Math.sqrt(1-sinPitch*sinPitch);
function stamp(color: string) {
  const c=surface(64,64), grad=c.createRadialGradient(32,32,0,32,32,32);
  for (let i=0;i<=16;i++) grad.addColorStop(i/16, "rgba("+color+","+(i===16?0:Math.exp(-4.5*(i/16)**2))+")");
  c.fillStyle=grad; c.fillRect(0,0,64,64);
  return c.canvas;
}
// J * diag(sx²,sy²,sz²) * J^T for the tilted north-up camera.
export function projectedSigma(sy: number, sz: number) {
  return Math.hypot(sinPitch*sz, cosPitch*sy);
}

export function createHudson(world: TrafficWorld, assets: Awaited<ReturnType<typeof hudsonAssets>>) {
  const { image, buildings } = assets;
  const box=hudsonExtent(world.origin), foam=stamp("222,252,255"), red=stamp("255,59,21");
  const raster=surface(1792,1280);
  const sx=raster.canvas.width/box.width, sz=raster.canvas.height/box.height;
  raster.setTransform(sx,0,0,sz,-box.x*sx,-box.z*sz);
  for(const b of buildings) {
    if (!Number.isFinite(b.heightM) || b.heightM<1) continue;
    raster.fillStyle="rgb("+Math.min(255,Math.round(b.heightM))+",0,0)";
    raster.beginPath();
    for (const ring of b.rings) {
      for(const [i,[lon,lat]] of ring.entries()) {
        const p=lonLatToEnu(world.origin,lon,lat);
        if (!i) raster.moveTo(p.x,p.z);
        else raster.lineTo(p.x,p.z);
      }
      raster.closePath();
    }
    raster.fill("evenodd");
  }
  const rw=raster.canvas.width, rh=raster.canvas.height;
  const heights=raster.getImageData(0,0,rw,rh).data;
  // Unpremultiplying low-alpha antialiasing at a roof edge can turn
  // an ordinary building into a 255-metre spire. Reject those samples.
  for(let i=0;i<heights.length;i+=4)if(heights[i+3]<128)heights[i]=0;
  const measured=assets.relief ? applyRelief(heights,assets.relief,rw,rh) : 0;
  assets.relief=null;
  const scene=createScene(world,box,image,heights,rw,rh,foam,red);
  // One movable cache of the projected static cloud. Rebuild only when
  // the view reaches the overlap margin. All samples stay world-locked.
  let cache: {canvas:HTMLCanvasElement; x:number; z:number; span:number} | null=null;
  function cloud(cx:number,cz:number,span:number) {
    // Render 0.5 m samples at two pixels per metre, back to front.
    const side=Math.ceil(span*2), x=Math.floor(cx-span/2), z=Math.floor(cz-span/2);
    const c=surface(side,side+196);
    c.fillStyle="#183742"; c.fillRect(0,0,side,side+196);
    c.drawImage(image,(box.x-x)*2,(box.z-z)*2,box.width*2,box.height*2);
    const data=c.getImageData(0,0,side,side+196), base=data.data, dest=new Uint8ClampedArray(base);
    // Covariance of spatial kernels in projected pixel units. The base
    // orthophoto supplies the ground and fills gaps under steep facades.
    const weights=new Float32Array(25);
    const vy=projectedSigma(.16,.855)/sinPitch;
    for(let i=-2;i<=2;i++) for(let j=-2;j<=2;j++)
      weights[(i+2)*5+j+2]=.98*Math.exp(-.5*(i*i/(vy*vy)+j*j/(.82*.82)));
    function splat(col:number,row:number,r:number,g:number,b:number) {
      if(col<2||col>=side-2||row<2||row>=side-2) return;
      for(let i=-2,k=0;i<=2;i++){
        let p=((row+i)*side+col-2)*4;
        for(let j=0;j<5;j++,p+=4){
          const a=weights[k++];
          dest[p]+=a*(r-dest[p]); dest[p+1]+=a*(g-dest[p+1]); dest[p+2]+=a*(b-dest[p+2]);
        }
      }
    }
    const previous=new Uint8Array(side);
    for(let i=0;i<side+196;i++) {
      const iz=Math.floor((z+i/2-box.z)*sz);
      if(iz<0||iz>=rh)continue;
      for(let j=0;j<side;j++) {
        const ix=Math.floor((x+j/2-box.x)*sx);
        if(ix<0||ix>=rw)continue;
        const h=heights[4*(iz*rw+ix)];
        const rise=Math.round(h*cosPitch/sinPitch*2);
        const last=previous[j];
        previous[j]=rise;
        const p=(i*side+j)*4;
        if(last>rise) {
          // Inferred sunlit facade, derived from roof-edge color.
          const q=p-side*4;
          for(let k=last-1;k>=rise;k--){
            const shade=(k%3 && j%5!==0 ? .55 : .85)*(.72+.28*k/last);
            splat(j,i-k,base[q]*shade+8,base[q+1]*shade+13,base[q+2]*shade+17);
          }
        }
        if(rise && i-rise<side) splat(j,i-rise,base[p],base[p+1],base[p+2]);
      }
    }
    base.set(dest); c.putImageData(data,0,0);
    return {canvas:c.canvas,x,z,span:side/2};
  }

  const lights: Array<{x:number;z:number;vx:number;vz:number;t:number;boat:boolean}>= [];
  let prevTick=-1;
  function motion(f:Fleet) {
    if(f.tick===prevTick)return;
    if (f.tick<prevTick) lights.length=0;
    prevTick=f.tick;
    const t=f.tick/60;
    let start=0;
    while(start<lights.length && lights[start].t<t-3) start++;
    if (start) lights.splice(0,start);
    for(const v of f.vehicles){
      const s=v.state, boat=v.id>=6;
      if(Math.abs(s.speed)<.6) continue;
      const dx=Math.sin(s.heading), dz=-Math.cos(s.heading);
      for(const sign of [-1,1]) {
        const lateral=sign*(boat?1.25:.68), back=boat?4:2.1;
        lights.push({x:s.x-back*dx-lateral*dz,z:s.z-back*dz+lateral*dx,
          vx:boat?-lateral*dz*.86:0,vz:boat?lateral*dx*.86:0,t,boat});
      }
    }
  }
  // Read the same patrol line as the simulation. These markers are course
  // aids, never real navigation data. North is up in both photo views.
  const a=world.channel[0], b=world.channel[world.channel.length-1];
  const length=Math.hypot(b.x-a.x,b.z-a.z);
  const dx=(b.x-a.x)/length, dz=(b.z-a.z)/length;
  function channel(c:CanvasRenderingContext2D,scale:number,wide:boolean,tick:number) {
    c.save();
    c.translate(a.x,a.z); c.rotate(Math.atan2(dz,dx));
    if(wide){
      c.lineWidth=2/scale;c.strokeStyle="#a4eeffbb";
      c.setLineDash([6/scale,5/scale]);c.beginPath();
      c.moveTo(0,0);c.lineTo(length,0);c.stroke();
    } else {
      // Glints travel with a synthetic wave. The samples have fixed world
      // anchors and use simulation time so they stop when the game stops.
      const time=tick/60;
      for(let i=0;i<750;i++){
        const phase=time+(i*1.618)%4, dt=phase%4-2;
        if(Math.abs(dt)>1.15)continue;
        const u=(i*137.721)%length;
        const v=((i*45.37+13*Math.sin(i)+104)%104)-52;
        const p=sliceAt(dt,.42,u,.11,v,.44,.08,.12);
        c.globalAlpha=p.alpha*.32;
        c.drawImage(foam,p.x-2.8,p.z-.28,5.6,.56);
      }
      c.globalAlpha=1;
      for(let i=0;i<=16;i++) for(const bank of [-1,1]){
        const u=length*i/16, v=bank*47;
        c.fillStyle="#102e3f88";
        c.beginPath(); c.ellipse(u+.4,v+.3,1.55,.72,0,0,Math.PI*2); c.fill();
        const r=Math.max(.8,3.5/scale);
        c.beginPath(); c.arc(u,v+.12*Math.sin(i+tick/31),r,0,Math.PI*2);
        c.lineWidth=1.3/scale; c.strokeStyle="#f4ffff";
        c.fillStyle=bank===1?"#ff654c":"#14c6a5"; c.fill(); c.stroke();
      }
    }
    c.restore();
  }
  let overviewCanvas:HTMLCanvasElement|null=null;
  function draw(canvas:HTMLCanvasElement,f:Fleet,wide:boolean,perspective=false) {
    const c=canvas.getContext("2d"), w=canvas.clientWidth,h=canvas.clientHeight;
    if(!c||!w||!h)return false;
    const dpr=Math.min(1.5,window.devicePixelRatio||1,1720/Math.max(w,h));
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    }
    if(perspective){
      c.setTransform(dpr,0,0,dpr,0,0);
      c.save();
      try { return scene.draw(c,w,h,f,lights); }
      catch { return false; }
      finally { c.restore(); }
    }
    const focus=f.vehicles[f.spectate], s=focus.state, boat=focus.id>=6;
    const look=Math.min(28,Math.max(-10,s.speed*.85));
    const overview:View={x:box.x+box.width/2,z:box.z+box.height/2,width:w,height:h,
      scale:Math.min(w/(box.width*.88),(h-128)/(box.height*.89))};
    const view:View=wide?overview:{x:s.x+Math.sin(s.travel)*look,z:s.z-Math.cos(s.travel)*look,
      width:w,height:h,scale:Math.max(Math.max(w,h)/330, Math.min(w,h)/(boat?149:102))/(1+Math.min(.32,Math.abs(s.speed)/100))};
    const {x,z,scale}=view;
    if(scale<=0)return false;
    const tilt=wide?1:sinPitch;
    c.setTransform(dpr,0,0,dpr,0,0);
    c.fillStyle="#142c3b";c.fillRect(0,0,w,h);
    c.translate(w/2,h*.5); c.scale(scale,scale*tilt);c.translate(-x,-z);
    if(wide) {
      // Avoid resampling the 9 MP mosaic each frame in the fleet view.
      const px=Math.round(box.width*scale*dpr);
      if(!overviewCanvas || overviewCanvas.width!==px) {
        const small=surface(Math.max(1,px),Math.max(1,Math.round(box.height*scale*dpr)));
        small.imageSmoothingQuality="high";
        small.drawImage(image,0,0,small.canvas.width,small.canvas.height);
        overviewCanvas=small.canvas;
      }
      c.drawImage(overviewCanvas,box.x,box.z,box.width,box.height);
    }
    else {
      const span=Math.ceil(Math.max(w,h/tilt)/scale)+110;
      if(!cache || x-w/(2*scale)<cache.x+3 || x+w/(2*scale)>cache.x+cache.span-3 ||
          z-h/(2*scale*tilt)<cache.z+3 || z+h/(2*scale*tilt)>cache.z+cache.span-3) cache=cloud(x,z,span);
      c.drawImage(cache.canvas,0,0,cache.canvas.width,cache.canvas.width,cache.x,cache.z,cache.span,cache.span);
    }

    if (boat || wide) channel(c,scale,wide,f.tick);
    if(!wide)for(const l of lights){
      if(Math.abs(x-l.x)>260||Math.abs(z-l.z)>260)continue;
      const age=f.tick/60-l.t, life=l.boat ? .85:.056;
      if(age>3.5*life) continue;
      const p=sliceAt(age-.28*life,life,l.x,.12,l.z,l.vx,.035,l.vz);
      const rx=l.boat ? .5+.42*age:.24, rz=projectedSigma(.15,l.boat ? .76+.55*age:.28)/tilt;
      c.globalAlpha=p.alpha*(l.boat ? .14:.44);
      c.drawImage(l.boat?foam:red,p.x-rx*3,p.z-p.y*cosPitch/tilt-rz*3,rx*6,rz*6);
    }
    c.globalAlpha=1;
    if(world.waterfront) {
      c.beginPath();
      for(const id of world.waterfront.loop){
        const n=world.graph.nodes[id];c.lineTo(n.x,n.z);
      }
      c.closePath(); c.strokeStyle=wide?"#98fbe7":"#b0ffeb91";
      c.lineWidth=(wide?2:1.7)/scale;
      c.setLineDash(wide?[]:[4,6]);c.stroke(); c.setLineDash([]);
    }
    for(const v of f.vehicles){
      const a=v.state;
      if(Math.abs(a.x-x)*scale>w/2+70||Math.abs(a.z-z)*scale*tilt>h/2+70)continue;
      c.save();c.translate(a.x,a.z);
      if(!wide){
        c.save();c.rotate(a.heading);drawVehicle(c,v,v.id>=6,v===focus,f.tick);c.restore();
      }
      c.scale(1/scale,1/(scale*tilt));
      if(wide||v===focus){
        c.beginPath();c.arc(0,0,wide?6:Math.max(17,(v.id>=6?6.4:3.4)*scale),0,Math.PI*2);
        c.strokeStyle="#091a29";c.lineWidth=4;c.stroke();
        c.strokeStyle=v===focus?"white":v.color;c.lineWidth=2;c.stroke();
        if(wide){c.fillStyle=v.color;c.fill();}
      }
      if(!wide||v===focus){
        c.font="bold 12px system-ui";c.textAlign="center";
        const tw=c.measureText(v.name).width+16,ty=wide?-17:-Math.max(32,scale*(v.id>=6?6.5:3.5)+11);
        c.fillStyle="#081924ee";c.beginPath();c.roundRect(-tw/2,ty-11,tw,21,10);c.fill();
        c.fillStyle=v===focus?"white":v.color;c.fillText(v.name,0,ty+4);
      }
      c.restore();
    }
    c.setTransform(dpr,0,0,dpr,0,0);
    if(wide)scene.overview(c,w,h,view,scale,f.tick/60);
    if (boat && !wide && h>420) {
      const u=Math.max(0,Math.min(length,(s.x-a.x)*dx+(s.z-a.z)*dz));
      const towardNorth=dx*Math.sin(s.heading)-dz*Math.cos(s.heading)>0;
      const remaining=Math.round(towardNorth?length-u:u);
      const text=(towardNorth?"NE":"SW")+" turn  ·  "+remaining+" m";
      c.fillStyle="#081924cf"; c.beginPath();c.roundRect(w/2-72,h-142,144,30,15);c.fill();
      c.font="600 13px system-ui";c.textAlign="center";c.fillStyle="#ddfaff";
      c.fillText(text,w/2,h-122);
    }
    return true;
  }
  return { rig:scene.rig,draw,motion,measured,hasDepth:scene.available,dispose:()=>{scene.dispose();cache=null;overviewCanvas=null;image.close();} };
}
