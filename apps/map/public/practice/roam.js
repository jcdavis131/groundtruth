// Free driving in scene metres, x east and z south. Fixed 60 Hz.
const Roam=(()=>{
  'use strict';
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  const approach=(a,b,d)=>a+clamp(b-a,-d,d);
  function controls(pad){
    const v=i=>clamp(Number(pad?.buttons?.[i]?.value)||0,0,1);
    const x=clamp(Number(pad?.axes?.[0])||0,-1,1);
    return {turn:Math.sign(x)*Math.pow(Math.max(0,(Math.abs(x)-.13)/.87),1.4),
      gas:Math.max(v(7),v(0)),brake:Math.max(v(6),v(1)),slide:v(2)>.5};
  }
  function walls(graph){
    // Resolve a circular vehicle footprint against nearby facade segments.
    const cells=new Map(),wide=[];
    const cell=x=>Math.floor(x/32);
    for(const house of graph?.buildings||[]){
      for(let i=1;i<house.points.length;i++){
        const a=house.points[i-1],b=house.points[i];
        const dx=b.x-a.x,dz=b.z-a.z,len=dx*dx+dz*dz;
        if(!len)continue;
        const edge={a,dx,dz,len};
        const l=cell(Math.min(a.x,b.x)-2),r=cell(Math.max(a.x,b.x)+2);
        const u=cell(Math.min(a.z,b.z)-2),d=cell(Math.max(a.z,b.z)+2);
        if((r-l+1)*(d-u+1)>24){wide.push(edge);continue}
        for(let x=l;x<=r;x++)for(let z=u;z<=d;z++){
          const key=x+','+z;
          if(!cells.has(key))cells.set(key,[]);
          cells.get(key).push(edge);
        }
      }
    }
    function near(edges,x,z){
      for(const {a,dx,dz,len} of edges){
        const t=clamp(((x-a.x)*dx+(z-a.z)*dz)/len,0,1);
        if((x-a.x-t*dx)**2+(z-a.z-t*dz)**2<1.35**2)return true;
      }
      return false;
    }
    return (x,z)=>near(cells.get(cell(x)+','+cell(z))||[],x,z)||near(wide,x,z);
  }
  const islands=Array.from({length:13},(_,i)=>({x:160*(i-6),z:220*Math.sin((i-6)*2)+320,angle:i-6}));
  function shore(x,z){
    return islands.some(p=>{
      const c=Math.cos(p.angle),s=Math.sin(p.angle),u=x-p.x,v=z-p.z;
      return Math.abs(u*c+v*s)<31&&Math.abs(v*c-u*s)<22;
    });
  }
  function start(r,path,graph){
    const a=path.at(0),blocked=path.boat?shore:walls(graph);
    const bound=Math.max(graph?.scene.radiusM||1050,Math.abs(a.x)+35,Math.abs(a.z)+35);
    const marks=[];
    const add=p=>{
      if(Math.max(Math.abs(p.x),Math.abs(p.z))>bound-5||blocked(p.x,p.z))return;
      if([a,...marks].some(q=>Math.hypot(p.x-q.x,p.z-q.z)<Math.min(110,bound*.3)))return;
      marks.push({x:p.x,z:p.z,found:false});
    };
    add(path.at(120));
    if(graph){
      const nodes=graph.nodes;
      for(let i=0;i<nodes.length&&marks.length<12;i++)add(nodes[(i*137)%nodes.length]);
    }else for(const [x,z] of [[-640,60],[-250,510],[0,0],[340,-150],[620,280],[30,-490],[-530,-390],[480,-590]])add({x,z});
    return Object.assign(r,{islands,free:true,boat:path.boat,angle:a.angle,cam:a.angle,travel:a.angle,
      steer:0,found:0,marks,blocked,bound,hit:0,braking:false});
  }
  function step(r,input){
    const {gas,brake,turn,slide}=input;
    if(r.phase==='ready'&&!gas&&!brake)return;
    r.phase='running';r.ticks++;
    const boat=r.boat;
    r.steer=approach(r.steer,clamp(turn,-1,1),(turn?4.3:6.5)/60);
    r.braking=brake>0||slide;
    const target=slide?0:brake?-8*brake:gas*(boat?35:43);
    const accel=slide?18:brake&&r.v>0?17:gas&&r.v<0?14:brake?5:gas?(boat?7:11):boat?3.5:2.1;
    r.v=approach(r.v,target,accel/60);
    const speed=Math.abs(r.v);
    const yaw=boat?1.08:slide?2.4:1.95/(1+speed*.027);
    r.angle+=r.steer*yaw*clamp(r.v/(boat?4:6),-1,1)/60;
    r.travel+=(r.angle-r.travel)*(boat?.086:slide?.06:.37);
    r.cam+=(r.angle-r.cam)*.12;
    const dx=Math.cos(r.travel)*r.v/60,dz=Math.sin(r.travel)*r.v/60;
    const x=r.x+dx,z=r.z+dz;
    if(Math.max(Math.abs(x),Math.abs(z))>r.bound||r.blocked(x,z)){
      r.hit=r.ticks+55;r.v=0;
    }else{
      r.x=x;r.z=z;r.s+=speed/60;r.peak=Math.max(r.peak,speed);
    }
    for(const m of r.marks)if(!m.found&&Math.hypot(m.x-r.x,m.z-r.z)<10){
      m.found=true;r.found++;r.flash=r.ticks+90;
    }
  }
  function ahead(r,d){
    return {x:r.x+d*Math.cos(r.travel),z:r.z+d*Math.sin(r.travel)};
  }
  return {start,step,controls,ahead};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Roam;
