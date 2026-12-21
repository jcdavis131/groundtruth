// Map overlay for the public Hudson district. All time comes from Fleet.tick.
// AIS is a separate historical observation, never a collision or scoring target.
import type { Fleet } from "./pilots";
import type { TrafficWorld } from "./traffic";
import { drawVehicle } from "./vehicle-art";
import { createPassage } from "./hudson-passage";
import { harborCamera, makeDepth, type Bounds } from "./hudson-depth";

type Pos = {x:number;z:number};
type Screen = ReturnType<ReturnType<typeof harborCamera>["project"]>;
type Project = (x:number,z:number,y?:number)=>Screen;
type Light = Pos & {vx:number;vz:number;t:number;boat:boolean};

export function createScene(world:TrafficWorld,box:Bounds,image:ImageBitmap,
  rgba:Uint8ClampedArray,w:number,h:number,foam:HTMLCanvasElement,red:HTMLCanvasElement) {
  const depth=makeDepth(image,box,rgba,w,h);
  const passage=createPassage(world.origin);
  const loop=world.waterfront?.loop.map(id=>world.graph.nodes[id])??[];
  const entry=world.waterfront && world.graph.nodes[world.waterfront.entry];
  const first=world.channel[0],last=world.channel[world.channel.length-1];
  const length=Math.hypot(last.x-first.x,last.z-first.z);
  const ux=(last.x-first.x)/length,uz=(last.z-first.z)/length;

  function trail(c:CanvasRenderingContext2D,path:Pos[],project:Project,color:string,dash:number[]) {
    c.beginPath();c.setLineDash(dash);
    for(const n of path){
      const p=project(n.x,n.z);
      if(p.d>8)c.lineTo(p.x,p.z);
    }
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
  function ferry(c:CanvasRenderingContext2D,project:Project,t:number,overview=false){
    const now=passage.at(t);
    if(!now || now.alpha<.005)return;
    const p=project(now.x,now.z);
    if(p.d<8||p.x< -95||p.z< -95||p.x>c.canvas.width+95||p.z>c.canvas.height+95)return;
    c.save();c.globalAlpha=now.alpha;
    if(!overview){
      // The wake follows earlier measured positions around the bend.
      const age=t%(passage.duration+2);
      for(let i=1;i<54;i++){
        const dt=i*.11;
        if(dt>age) break;
        const prev=passage.at(t-dt);
        if(!prev)break;
        const q=project(prev.x,prev.z,.18);
        if(q.d<=8)continue;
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
    ferry(c,project,t,true);
  }
  function draw(c:CanvasRenderingContext2D,width:number,height:number,f:Fleet,lights:Light[]){
    if(!depth)return false;
    const focus=f.vehicles[f.spectate],s=focus.state,boat=focus.id>=6,t=f.tick/60;
    const look=Math.min(40,Math.max(-12,s.speed*1.2));
    const target={x:s.x+Math.sin(s.travel)*look,z:s.z-Math.cos(s.travel)*look};
    const cam=harborCamera(target,width,height,(boat?305:184)+Math.min(45,Math.abs(s.speed)));
    const project=cam.project;
    if(!depth.render(c,cam,t,width,height))return false;
    if(boat) {
      for(let i=0;i<=16;i++) for(const bank of [-1,1]){
        const u=length*i/16,v=bank*47;
        const p=project(first.x+u*ux-v*uz,first.z+u*uz+v*ux,.45+.12*Math.sin(i+t*2));
        if(p.d<8)continue;
        c.fillStyle=bank===1?"#ff6243":"#1ae4b6";
        c.strokeStyle="#fff";c.lineWidth=1;c.beginPath();
        c.arc(p.x,p.z,Math.max(3,p.k*.85),0,Math.PI*2);c.fill();c.stroke();
      }
      trail(c,passage.path,project,"#ffce846e",[4,8]);
      ferry(c,project,t);
      const along=Math.max(0,Math.min(length,(s.x-first.x)*ux+(s.z-first.z)*uz));
      const distance=(ux*Math.sin(s.heading)-uz*Math.cos(s.heading)>0 ? length-along : along);
      if(height>410)label(c,width/2,height-125,"Turn in "+Math.round(distance)+" m","#c1f8ff");
    } else if(loop.length) {
      trail(c,[...loop,loop[0]],project,"#90ffe5cf",[8,5]);
      if(entry&&focus.id===0&&Math.hypot(s.x-entry.x,s.z-entry.z)<85) {
        const join=loop.reduce((a,b)=>Math.hypot(b.x-entry.x,b.z-entry.z)<Math.hypot(a.x-entry.x,a.z-entry.z)?b:a);
        trail(c,[entry,join],project,"#fff6c6",[6,7]);
      }
    }
    for(const l of lights) {
      const dt=t-l.t,life=l.boat ? .85 : .062;
      if(dt>3.4*life)continue;
      const p=project(l.x+l.vx*dt,l.z+l.vz*dt,.18);
      if(p.d<8||p.x<0||p.x>width||p.z<0||p.z>height)continue;
      const r=p.k*(l.boat?1.9+dt:1.1);
      c.globalAlpha=Math.exp(-.5*(dt/life)**2)*(l.boat ? .13 : .58);
      c.drawImage(l.boat?foam:red,p.x-r,p.z-r*.75,2*r,r*1.5);
    }
    c.globalAlpha=1;
    for(const v of [...f.vehicles.filter(v=>v!==focus),focus]){
      const a=v.state,water=v.id>=6,main=v===focus;
      const p=project(a.x,a.z,water ? .38+.14*Math.sin(2*t+v.id):.65);
      if(p.d<8||p.x< -55||p.x>width+55||p.z< -55||p.z>height+55)continue;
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
    return true;
  }
  return {draw,overview,available:!!depth,dispose:()=>depth?.dispose()};
}
