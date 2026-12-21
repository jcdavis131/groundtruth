// Flat practice geometry. The planner keeps the separate sampled height profile.
// The renderer consumes snapshots only. It never advances the simulation.
const PracticeWorld = (() => {
  'use strict';
  const SIZE=96, STRIDE=9, LIMIT=16*1024*1024;
  const shade=(c,f)=>c.map(v=>v*f);
  const mint=[69,255,213], amber=[255,159,75], ink=[12,25,39];
  function offset(p,d,r,h){
    const c=Math.cos(p.angle),s=Math.sin(p.angle);
    return [p.x+c*d-s*r,h,p.z+s*d+c*r];
  }
  function quad(m,a,b,c,d,color,kind=0,w=1,h=1){
    const v=(p,u,t)=>m.push(...p,...color,u,t,kind);
    v(a,0,0);v(b,w,0);v(c,w,h);v(c,w,h);v(d,0,h);v(a,0,0);
  }
  function box(m,p,x,r,y,length,width,height,color,taper=1){
    function ring(d,h,scale){
      return [[-1,-1],[-1,1],[1,1],[1,-1]].map(([a,b])=>
        offset(p,d+a*length*scale/2,r+b*width*scale/2,h));
    }
    const base=ring(x,y,1),top=ring(x,y+height,taper);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      quad(m,base[i],base[j],top[j],top[i],shade(color,[.78,.6,.93,.86][i]));
    }
    quad(m,...top,color);
  }
  function index(graph){
    const cells=new Map();
    function add(a,b,width,height){
      const x=Math.floor((a.x+b.x)/(2*SIZE)),z=Math.floor((a.z+b.z)/(2*SIZE));
      const key=x+','+z;
      if(!cells.has(key))cells.set(key,{x:(x+.5)*SIZE,z:(z+.5)*SIZE,items:[],reach:0});
      const cell=cells.get(key);
      cell.reach=Math.max(cell.reach,Math.hypot(b.x-a.x,b.z-a.z)/2);
      cell.items.push({a,b,width,height});
    }
    if(graph){
      for(const road of graph.roads){
        const w=road.widthM??(['primary','secondary','trunk'].includes(road.highway)?14:9);
        road.points.slice(1).forEach((b,i)=>add(road.points[i],b,Math.max(4,Math.min(30,w)),0));
      }
      for(const building of graph.buildings){
        building.points.slice(1).forEach((b,i)=>add(building.points[i],b,0,building.heightM??12));
      }
    }
    // Each edge has a unique owner. Split exceptionally dense cells into bounded pages.
    const pages=[];
    for(const {x,z,reach,items} of cells.values()){
      for(let i=0;i<items.length;i+=1024){
        const edges=items.slice(i,i+1024);
        pages.push({x,z,reach,edges,bytes:edges.length*6*STRIDE*4});
      }
    }
    return pages;
  }
  function mesh(page){
    const m=[];
    for(const {a,b,width,height} of page.edges){
      const dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
      if(width){
        const p={...a,angle:Math.atan2(dz,dx)},r=width/2;
        quad(m,offset(p,-.4,-r,0),offset(p,-.4,r,0),offset(p,len+.4,r,0),offset(p,len+.4,-r,0),[42,52,67],1,1,len);
      }else{
        const f=.72+.46*Math.abs(dx)/Math.max(.001,len);
        quad(m,[a.x,-.15,a.z],[b.x,-.15,b.z],[b.x,height,b.z],[a.x,height,a.z],shade([48,72,97],f),2,len,height);
      }
    }
    return new Float32Array(m);
  }
  // Priority is distance to now OR to the position two seconds ahead on the
  // actual route, including turns. Reconcile before uploading new buffers.
  function stream(pages,upload,drop,limit=LIMIT){
    const resident=new Map();
    let bytes=0,evictions=0;
    function clear(){for(const buf of resident.values())drop(buf);resident.clear();bytes=0}
    function step(path,run){
      const a=run.free?run:path.at(run.s);
      const b=run.free?{x:a.x+2*a.v*Math.cos(a.travel),z:a.z+2*a.v*Math.sin(a.travel)}:path.at(run.s+2*run.v);
      const rank=p=>Math.min(Math.hypot(p.x-a.x,p.z-a.z),Math.hypot(p.x-b.x,p.z-b.z)+24)-p.reach;
      const near=pages.map(p=>[p,rank(p)]).filter(([,d])=>d<425).sort((x,y)=>x[1]-y[1]);
      const needed=new Set();
      let wanted=0;
      for(const [p] of near){
        if(wanted+p.bytes>limit||needed.size>=96)continue;
        needed.add(p);wanted+=p.bytes;
      }
      for(const [p,buf] of resident)if(!needed.has(p)){
        drop(buf);resident.delete(p);bytes-=p.bytes;evictions++;
      }
      let built=0;
      for(const p of needed)if(!resident.has(p)){
        resident.set(p,upload(mesh(p)));bytes+=p.bytes;
        if(++built>=6)break;
      }
      return {buffers:[...resident.values()],bytes,evictions,pending:needed.size-resident.size};
    }
    return {step,clear};
  }
  function heading(path,s,back,front){
    const a=path.at(s-back),b=path.at(s+front);
    return Math.atan2(b.z-a.z,b.x-a.x);
  }
  function camera(path,run,width,height){
    const p=run.free?{x:run.x,z:run.z,angle:run.cam+run.orbit}:path.at(run.s);
    if(!run.free)p.angle=heading(path,run.s,8,10);
    const view=run.view||0;
    const c=Math.cos(p.angle),s=Math.sin(p.angle),pitch=[.165,.09,.52][view];
    let distance=[path.boat?12:10,5.8,18][view];
    let lift=[path.boat?5.5:4.5,2.35,16][view];
    if(run.free){
      for(let d=2;d<distance;d+=.6){
        if(run.blocked(p.x-c*d,p.z-s*d)){
          distance=Math.max(2,d-.5);lift=Math.min(lift,1.25+.33*distance);break;
        }
      }
    }
    const cp=Math.cos(pitch),sp=Math.sin(pitch);
    return {eye:offset(p,-distance,0,lift),right:[-s,0,c],
      forward:[c*cp,-sp,s*cp],up:[c*sp,cp,s*sp],width,height,cx:width/2,cy:height/2,
      focal:Math.min(height*.92,width*1.14),near:.3,far:490};
  }
  function vehicle(m,path,run){
    const p=run.free?run:path.at(run.s);
    if(!run.free)p.angle=heading(path,run.s,2,2);
    const hull=[250,124,48],glass=[36,65,89],white=[232,240,237];
    const part=(...args)=>box(m,p,...args);
    if(path.boat){
      const wave=.04*Math.sin(run.ticks/13);
      part(0,0,-.09,4.9,1.97,.72+wave,white,1.18);
      part(.3,0,.64+wave,3.6,1.94,.16,hull);
      part(.5,0,.8+wave,1.8,1.65,.58,glass,.65);
      part(-2.7,0,.17,.65,.62,.91,ink,.9);
      for(const sign of [-1,1]){
        part(-1.34,sign*.8,.7+wave,1.4,.18,.23,white);
        part(-2.2,sign*.9,.57,.18,.16,.12,sign>0?mint:[255,55,28]);
        if(!run.free&&run.v>1)quad(m,offset(p,-2,sign,.02),offset(p,-2,sign*.5,.02),
          offset(p,-9,sign*2,.02),offset(p,-9,sign*3,.02),[153,228,224]);
      }
    }else{
      part(0,0,.09,4.64,2.18,.21,ink);
      part(0,0,.26,4.54,2.14,.59,hull);
      part(.05,0,.84,2.9,1.91,.62,glass,.63);
      part(.05,0,1.46,1.86,1.24,.05,hull);
      part(-2.29,0,.57,.08,2.07,.22,ink);
      part(-2.34,0,.35,.04,.52,.15,white);
      part(-2.01,0,1.02,.29,2.23,.07,ink);
      for(const sign of [-1,1]){
        for(const x of [-1.44,1.44])part(x,sign*1.04,.04,.72,.17,.61,ink);
        part(-2,sign*.67,.84,.15,.08,.2,ink);
        part(-2.345,sign*.645,.62,.04,.64,.095,run.braking?[360,108,65]:[267,37,23]);
        part(.76,sign*1.06,1,.23,.29,.13,hull);
        part(-2.3,sign*.71,.16,.12,.2,.09,glass);
      }
    }
  }
  function dynamic(path,run){
    const m=[],boat=path.boat,end=Math.min(path.length,run.s+360);
    if(run.free){
      // Lay the wake or tire tracks along the actual rear axle trajectory.
      for(let i=1;i<run.trail.length;i++){
        const a=run.trail[i-1],b=run.trail[i];
        if(!a.on||!b.on)continue;
        const age=run.trail.length-i;
        const r=boat?.82+age*.105:1,w=boat?.4+.09*Math.sin(i):.19;
        for(const sign of [-1,1]){
          const at=(v,l)=>offset(v,boat?-2.5:-1.44,sign*l,.035);
          quad(m,at(a,r),at(a,r+w),at(b,r+w),at(b,r),boat?shade([169,240,239],1-age*.009):[24,30,39]);
        }
      }
      for(const mark of run.marks){
        if(mark.found||Math.hypot(mark.x-run.x,mark.z-run.z)>405)continue;
        const p={...mark,angle:run.cam};
        const h=3+.35*Math.sin(run.ticks/24);
        for(const side of [-1,1]){
          box(m,p,0,side*3.8,0,.35,.35,4,mint);
          box(m,p,0,side*3.8,4,.42,.42,.7,amber);
        }
        box(m,p,0,0,h,1,1,1,amber,.1);
        box(m,p,0,0,h+1.3,.12,.12,20,mint);
      }
      if(boat){
        for(const p of run.islands){
          box(m,p,0,0,-1,60,42,7,[52,92,85],.62);
          box(m,p,0,0,6,6,6,19,[235,215,180],.6);
          box(m,p,0,0,25,5,5,3,amber);
        }
      }
      vehicle(m,path,run);
      return new Float32Array(m);
    }
    // Route ribbon and roadside markers follow the same polyline as the car.
    for(let d=Math.max(0,Math.floor(run.s/4)*4-16);d<end;d+=4){
      const a=path.at(d),b=path.at(d+4);
      const r=boat?4.8:2.8;
      for(const sign of [-1,1]){
        quad(m,offset(a,0,sign*r,.04),offset(a,0,sign*(r+.12),.04),
          offset(b,0,sign*(r+.12),.04),offset(b,0,sign*r,.04),boat?[69,194,196]:mint);
        if(d%32===0){
          if(boat){
            const x=sign*6.7;
            box(m,a,0,x,-.3,.95,.95,1.1,sign>0?mint:amber,.64);
            box(m,a,0,x,.8,.53,.53,.26,[252,248,207]);
            box(m,a,0,x,1.06,.3,.3,.6,sign>0?mint:amber);
          }else{
            box(m,a,0,sign*5.8,0,.15,.15,6.3,ink);
            box(m,a,0,sign*4.94,6.2,.15,1.92,.13,ink);
            box(m,a,0,sign*4.51,6.14,.25,1.16,.08,[317,249,165]);
            box(m,a,0,sign*5.8,.6,.19,.19,.79,amber);
          }
        }
      }
      if(d%12===0){
        for(const sign of [-1,1])quad(m,offset(a,1.1,0,.056),offset(a,.69,0,.056),
          offset(a,-.1,.71*sign,.056),offset(a,.31,.71*sign,.056),mint);
      }
    }
    for(const t of [...path.turns.slice(run.next,run.next+3),{s:path.length}]){
      if(t.s>end)continue;
      const p=path.at(t.s-.5),r=boat?6:3.9,h=boat?6:5;
      const color=t.side?amber:mint;
      for(const sign of [-1,1])box(m,p,0,sign*r,0,.29,.29,h,color);
      box(m,p,0,0,h,.3,2*r+.29,.24,color);
      if(t.side){
        const dir=t.side==='left'?-1:1;
        for(let j=-1;j<=1;j++)for(const k of [-1,1]){
          const v=(x,y)=>offset(p,0,dir*(j*1.25+x),h-1.17+y*k);
          quad(m,v(-.49,.68),v(-.08,.68),v(.52,0),v(.11,0),color);
        }
      }
    }
    if(run.ghost?.length&&run.phase==='running'){
      // Match the 2D ghost clock including all penalties.
      const index=Math.floor((run.ticks/60+run.penalty)*60);
      const g=run.ghost[Math.min(index,run.ghost.length-1)];
      if(g)box(m,{...g,angle:0},0,0,1.9,.55,.55,.55,amber);
    }
    vehicle(m,path,run);
    return new Float32Array(m);
  }
  return {index,mesh,stream,camera,dynamic,STRIDE,LIMIT};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PracticeWorld;
