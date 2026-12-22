// Map overlay for the public Hudson district. All time comes from Fleet.tick.
// AIS is a separate historical observation, never a collision or scoring target.
import type { Fleet } from "./pilots";
import { route, type TrafficWorld } from "./traffic";
import { drawVehicle } from "./vehicle-art";
import { createPassage } from "./hudson-passage";
import { harborCamera, makeDepth, type Bounds } from "./hudson-depth";

type Pos = {x:number;z:number};
type Screen = ReturnType<ReturnType<typeof harborCamera>["project"]>;
type Project = (x:number,z:number,y?:number)=>Screen;
type Light = Pos & {vx:number;vz:number;t:number;boat:boolean};

// A bearing to the nearest circuit point, not a suggested path across city blocks.
// Use the local projection derivative so a target behind the camera still points back.
export function circuitBearing(loop: Pos[], car: Pos, basis: Pick<Screen, "xx"|"xz"|"zx"|"zz">) {
  let distance = Infinity, dx = 0, dz = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i+1) % loop.length];
    const u = b.x - a.x, v = b.z - a.z;
    const fraction = ((car.x-a.x)*u + (car.z-a.z)*v) / (u*u + v*v || 1);
    const t = Math.min(1, Math.max(0, fraction));
    const x = a.x + t*u - car.x, z = a.z + t*v - car.z;
    const d = Math.hypot(x,z);
    if (d < 100) return null;
    if (d < distance) { distance = d; dx = x; dz = z; }
  }
  if (!Number.isFinite(distance)) return null;
  const angle = Math.atan2(basis.zx*dx + basis.zz*dz, basis.xx*dx + basis.xz*dz);
  return { distance, angle };
}

// Clip each segment independently. Skipping hidden vertices joins roads
// on opposite sides of the camera and invents a shortcut across the circuit.
export function traceTrail(c: Pick<CanvasRenderingContext2D, "moveTo"|"lineTo">,
  path: Pos[], project: Project) {
  if (!path.length) return;
  let p=project(path[0].x,path[0].z);
  if (p.d>8) c.moveTo(p.x,p.z);
  for (let i=1; i<path.length; i++) {
    const a=path[i-1], b=path[i], q=project(b.x,b.z);
    if ((p.d>8) !== (q.d>8)) {
      const t=(8-p.d)/(q.d-p.d);
      const cut=project(a.x+(b.x-a.x)*t,a.z+(b.z-a.z)*t);
      if (p.d>8) c.lineTo(cut.x,cut.z);
      else c.moveTo(cut.x,cut.z);
    }
    if (q.d>8) c.lineTo(q.x,q.z);
    p=q;
  }
}

type Eye = Pick<ReturnType<typeof harborCamera>, "eyeX"|"eyeY"|"eyeZ">;

// The overlay shares the renderer's height raster. Require three solid roof
// samples above the sight line. Skip canopy-only returns, thin edges and holes.
export function roofOccluder(box: Bounds, rgba: Uint8ClampedArray, w: number, h: number) {
  const sx=w/box.width, sz=h/box.height;
  return (eye: Eye, x: number, z: number, y: number) => {
    const dx=eye.eyeX-x, dz=eye.eyeZ-z;
    const steps=Math.min(192,Math.floor(Math.hypot(dx,dz)/2));
    if (steps<5) return false;
    const px=(x-box.x)*sx, pz=(z-box.z)*sz, ix=dx*sx/steps, iz=dz*sz/steps;
    const rise=(eye.eyeY-y)/steps;
    for (let i=2, hits=0; i<steps; i++) {
      const col=Math.floor(px+ix*i), row=Math.floor(pz+iz*i);
      if (col<0 || row<0 || col>=w || row>=h) { hits=0; continue; }
      const k=(row*w+col)*4;
      if (rgba[k+3]===255 && rgba[k+2]!==255 && rgba[k]>y+rise*i+1) {
        if (++hits===3) return true;
      } else hits=0;
    }
    return false;
  };
}

// The camera has no actor in traffic. Its controls must never be recorded
// as steering or throttle. Smooth anticipation independently of vehicle pose.
export function createHarborRig(box:Bounds) {
  let survey:Pos|null=null, zoom=1, side=0, forward=0;
  let prior=-1, tick=-1, dx=0, dz=0, span=184;
  const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
  function bound(p:Pos){
    p.x=clamp(p.x,box.x+55,box.x+box.width-55);
    p.z=clamp(p.z,box.z+55,box.z+box.height-55);
  }
  function fly(position:Pos|null) {
    survey=position?{x:position.x,z:position.z}:null;
    if(survey)bound(survey);
    side=forward=0;prior=-1;zoom=1;
  }
  function step(input:{turn:number;gas:number;brake:number;handbrake:boolean}){
    if(!survey)return;
    if(input.handbrake){side=forward=0;return;}
    const u=input.turn,v=input.gas-input.brake;
    const gain=62/Math.max(1,Math.hypot(u,v));
    side+=(gain*u-side)*.14;
    forward+=(gain*v-forward)*.14;
    // Screen right and forward, matching the fixed world bearing.
    survey.x+=(side*Math.cos(.59)+forward*Math.sin(.59))/60;
    survey.z+=(side*Math.sin(.59)-forward*Math.cos(.59))/60;
    bound(survey);
  }
  function frame(id:number,s:Pos & {speed:number;travel:number},t:number,w:number,h:number) {
    const base=survey?280:(id>=6?305:184)+Math.min(45,Math.abs(s.speed));
    const a=prior!==id||tick<0||t<tick||t-tick>30?1:1-Math.exp(-(t-tick)/9);
    span+=(base/zoom-span)*a;
    // Keep the player inside the short side even when zoomed on a phone.
    const limit=Math.min(40,span*.17,span*.23*Math.min(w,h)/Math.max(w*.69,h*.89));
    const lead=survey?0:clamp(s.speed*1.15,-Math.min(limit,12),limit);
    dx+=(Math.sin(s.travel)*lead-dx)*a;
    dz+=(-Math.cos(s.travel)*lead-dz)*a;
    prior=id;tick=t;
    const scale=Math.min(1,limit/Math.max(.001,Math.hypot(dx,dz)));
    return {target:survey?{...survey}:{x:s.x+dx*scale,z:s.z+dz*scale},span};
  }
  return {frame,fly,step,get flying(){return !!survey},
    magnify(factor:number){zoom=factor===0?1:clamp(zoom*factor,.65,1.85);return zoom}};
}

// Follow actual directed road edges from the spawn through the cross-street.
export function approachPath(world:TrafficWorld):Pos[] {
  const w=world.waterfront;
  if(!w?.loop.length)return [];
  const nodes=world.graph.nodes, start=nodes[w.entry];
  const distance=(id:number)=>Math.hypot(nodes[id].x-start.x,nodes[id].z-start.z);
  const join=w.loop.reduce((a,b)=>distance(a)<=distance(b)?a:b);
  return route(world.graph,w.entry,join).map(id=>nodes[id]);
}

export function createScene(world:TrafficWorld,box:Bounds,image:ImageBitmap,
  rgba:Uint8ClampedArray,w:number,h:number,foam:HTMLCanvasElement,red:HTMLCanvasElement) {
  const rig=createHarborRig(box);
  const depth=makeDepth(image,box,rgba,w,h);
  const blocked=roofOccluder(box,rgba,w,h);
  const passage=createPassage(world.origin);
  const loop=world.waterfront?.loop.map(id=>world.graph.nodes[id])??[];
  const approach=approachPath(world),entry=approach[0];
  const first=world.channel[0],last=world.channel[world.channel.length-1];
  const length=Math.hypot(last.x-first.x,last.z-first.z);
  const ux=(last.x-first.x)/length,uz=(last.z-first.z)/length;

  function trail(c:CanvasRenderingContext2D,path:Pos[],project:Project,color:string,dash:number[]) {
    c.beginPath();c.setLineDash(dash);
    traceTrail(c,path,project);
    c.lineWidth=3.6;c.strokeStyle="#08162069";c.stroke();
    c.lineWidth=1.8;c.strokeStyle=color;c.stroke();c.setLineDash([]);
  }
  function local(c:CanvasRenderingContext2D,p:Screen,heading:number) {
    c.transform(p.xx,p.zx,p.xz,p.zz,p.x,p.z);c.rotate(heading);
  }
  function label(c:CanvasRenderingContext2D,x:number,y:number,text:string,color:string) {
    c.font="bold 11px system-ui";c.textAlign="center";
    const width=c.measureText(text).width+16;
    c.fillStyle="#061924e8";c.beginPath();c.roundRect(x-width/2,y-11,width,21,10);c.fill();
    c.fillStyle=color;c.fillText(text,x,y+4);
  }
  function tint(color:string) {
    const canvas=document.createElement("canvas");canvas.width=canvas.height=64;
    const c=canvas.getContext("2d");
    if(!c)return foam;
    c.drawImage(foam,0,0);c.globalCompositeOperation="source-in";
    c.fillStyle=color;c.fillRect(0,0,64,64);return canvas;
  }
  const hull:[number,number,number,number,HTMLCanvasElement][]=[
    [.4,3.2,-8.1,8.1,tint("#133047")],[1.3,3.2,-8,7.8,foam],
    [2.1,2.45,-5.7,5.7,tint("#224657")],[3.1,1.65,-4.2,4.3,tint("#ffcf76")],
  ];
  function ferry(c:CanvasRenderingContext2D,project:Project,t:number,width:number,height:number,eye?:Eye){
    const now=passage.at(t);
    if(!now || now.alpha<.005)return;
    const p=project(now.x,now.z);
    if(p.d<8||p.x< -95||p.z< -95||p.x>width+95||p.z>height+95)return;
    if(eye && blocked(eye,now.x,now.z,3.1))return;
    c.save();c.globalAlpha=now.alpha;
    if(eye){
      // The wake follows earlier measured positions around the bend.
      const age=t%(passage.duration+2);
      for(let i=1;i<54;i++){
        const dt=i*.11;
        if(dt>age) break;
        const prev=passage.at(t-dt);
        if(!prev)break;
        const q=project(prev.x,prev.z,.18);
        if(q.d<=8||blocked(eye,prev.x,prev.z,.18))continue;
        c.save();local(c,q,prev.heading);
        c.globalAlpha*=.7*Math.exp(-.5*(dt/2.3)**2);
        for(const side of [-1,1])c.drawImage(foam,side*(3.1+dt*1.4)-2-dt,5,4+2*dt,5+dt);
        c.restore();
      }
      // Conditional hull and deck kernels share the observed motion.
      // Their local centers, color, covariance and wake are modeled.
      const cos=Math.cos(now.heading),sin=Math.sin(now.heading);
      for(const [y,half,fore,aft,stamp] of hull){
        for(let dz=fore;dz<=aft;dz+=1.15)for(let dx=-half;dx<=half;dx+=1.05){
          const q=project(now.x+dx*cos-dz*sin,now.z+dx*sin+dz*cos,y);
          if(q.d<8)continue;
          c.save();local(c,q,now.heading);
          c.drawImage(stamp,-2.15,-2.65,4.3,5.3);c.restore();
        }
      }
    } else {
      c.fillStyle="#ffdc8d";c.beginPath();c.arc(p.x,p.z,4,0,2*Math.PI);c.fill();
    }
    label(c,p.x,p.z-Math.max(17,11*p.k+12),"AIS replay","#ffdc8d");
    c.restore();
  }
  function overview(c:CanvasRenderingContext2D,width:number,height:number,view:Pos,k:number,t:number){
    const project=(x:number,z:number)=>({x:width/2+(x-view.x)*k,z:height/2+(z-view.z)*k,k,d:Infinity,xx:k,zz:k,xz:0,zx:0});
    trail(c,passage.path,project,"#f8c475c9",[3,5]);
    ferry(c,project,t,width,height);
  }
  function draw(c:CanvasRenderingContext2D,width:number,height:number,f:Fleet,lights:Light[]){
    if(!depth)return false;
    const focus=f.vehicles[f.spectate],s=focus.state,boat=focus.id>=6,t=f.tick/60;
    const {target,span}=rig.frame(focus.id,s,f.tick,width,height);
    const cam=harborCamera(target,width,height,span);
    const project=cam.project;
    if(!depth.render(c,cam,t,width,height))return false;
    if(boat || rig.flying) {
      for(let i=0;i<=16;i++) for(const bank of [-1,1]){
        const u=length*i/16,v=bank*47;
        const p=project(first.x+u*ux-v*uz,first.z+u*uz+v*ux,.45+.12*Math.sin(i+t*2));
        if(p.d<8)continue;
        c.fillStyle=bank===1?"#ff6243":"#1ae4b6";
        c.strokeStyle="#fff";c.lineWidth=1;c.beginPath();
        c.arc(p.x,p.z,Math.max(3,p.k*.85),0,Math.PI*2);c.fill();c.stroke();
      }
      trail(c,passage.path,project,"#ffce846e",[4,8]);
      ferry(c,project,t,width,height,cam);
      const along=Math.max(0,Math.min(length,(s.x-first.x)*ux+(s.z-first.z)*uz));
      const distance=(ux*Math.sin(s.heading)-uz*Math.cos(s.heading)>0 ? length-along : along);
      if(!rig.flying && height>410)label(c,width/2,height-125,"Turn in "+Math.round(distance)+" m","#c1f8ff");
    }
    if((!boat || rig.flying) && loop.length) {
      trail(c,[...loop,loop[0]],project,"#90ffe5cf",[8,5]);
      if(entry&&focus.id===0&&Math.hypot(s.x-entry.x,s.z-entry.z)<85) {
        trail(c,approach,project,"#fff6c6",[6,7]);
      }
    }
    for(const l of lights) {
      const dt=t-l.t,life=l.boat ? .85 : .062;
      if(dt>3.4*life)continue;
      const x=l.x+l.vx*dt,z=l.z+l.vz*dt,p=project(x,z,.18);
      if(p.d<8||p.x<0||p.x>width||p.z<0||p.z>height||blocked(cam,x,z,.18))continue;
      const r=p.k*(l.boat?1.9+dt:1.1);
      c.globalAlpha=Math.exp(-.5*(dt/life)**2)*(l.boat ? .13 : .58);
      c.drawImage(l.boat?foam:red,p.x-r,p.z-r*.75,2*r,r*1.5);
    }
    c.globalAlpha=1;
    for(const v of [...f.vehicles.filter(v=>v!==focus),focus]){
      const a=v.state,water=v.id>=6,main=v===focus;
      const p=project(a.x,a.z,water ? .38+.14*Math.sin(2*t+v.id):.65);
      if(p.d<8||p.x< -55||p.x>width+55||p.z< -55||p.z>height+55)continue;
      if((!main || rig.flying) && blocked(cam,a.x,a.z,water ? 3 : 2))continue;
      c.save();local(c,p,a.heading);
      const scale=Math.max(1,(main? (water?3.8:6.2):2.9)/p.k);
      c.scale(scale,scale);drawVehicle(c,v,water,main,f.tick);c.restore();
      const radius=Math.max(7,(water?5.7:3.2)*scale*p.k);
      if(main){
        c.strokeStyle="#0c2133aa";c.lineWidth=4;c.beginPath();
        c.arc(p.x,p.z,radius+3,0,Math.PI*2);c.stroke();
        c.strokeStyle="#fff";c.lineWidth=1.8;c.stroke();
      }
      if(main||p.k>1.55)label(c,p.x,p.z-radius-18,v.name,main?"white":v.color);
    }
    if (!rig.flying && !boat && f.controlled === f.spectate && height > 300) {
      const guide = circuitBearing(loop,s,project(s.x,s.z));
      if (guide) {
        const y = height - (height > 410 ? 125 : 90);
        label(c,width/2,y,"Circuit · "+Math.round(guide.distance)+" m","#90ffe5");
        c.save(); c.translate(width/2-69,y); c.rotate(guide.angle);
        c.beginPath(); c.arc(0,0,12,0,Math.PI*2); c.fillStyle="#061924e8"; c.fill();
        c.beginPath(); c.moveTo(8,0); c.lineTo(-6,-6); c.lineTo(-3,0); c.lineTo(-6,6);
        c.closePath(); c.fillStyle="#90ffe5"; c.fill(); c.restore();
      }
    }
    return true;
  }
  return {draw,overview,rig,available:!!depth,dispose:()=>depth?.dispose()};
}
