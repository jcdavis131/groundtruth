// Stateless observations, per-driver memory, normalized human controls only.
const Pilots=(()=>{
  const profiles=[
    ['Learner',11,14,0],['Courier',24,5,0],['Drifter',23,3,1],
    ['Scout',16,8,0],['Racer',32,3,0],['Skipper',21,6,0],['Rescue',14,9,0]
  ];
  const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
  function create(id,gain=1.25,lead=.28,graph=null){
    const [name,speed,delay,drift]=profiles[id];
    let route=[],index=0,destination;
    let cmd,reverse=0,escape=0,side=1;
    return function decide(o){
      if(cmd&&o.tick%delay)return cmd;
      if(o.contact&&o.tick>=escape){
        reverse=o.tick+(id===6?112:81);escape=reverse+80;side*=-1;
      }
      if(o.tick<reverse)return cmd={brake:1,gas:0,turn:side*.53,slide:false};
      const targets=o.targets.filter(m=>!m.found);
      const distance=m=>Math.hypot(m.x-o.x,m.z-o.z);
      const bearing=m=>wrap(Math.atan2(m.z-o.z,m.x-o.x)-o.angle);
      const cost=m=>distance(m)+(id===3?200:30)*Math.abs(bearing(m));
      const goal=targets.reduce((a,b)=>!a||cost(b)<cost(a)?b:a,null);
      if(!goal)return cmd={turn:0,gas:0,brake:0,slide:false};
      let aim=goal,bend=0;
      if(graph){
        if(!destination||destination.found||o.tick%300===0){
          const start=graph.nearest(o.x,o.z);
          route=[];index=0;destination=null;
          for(const m of targets.sort((a,b)=>cost(a)-cost(b)).slice(0,5)){
            try{
              const nodes=graph.route(start,graph.nearest(m.x,m.z));
              if(nodes.length<2)continue;
              route=nodes;destination=m;break;
            }catch{}
          }
        }
        if(destination){
          const threshold=Math.max(6,Math.min(15,o.v*.65));
          while(index<route.length-1&&distance(route[index])<threshold)index++;
          aim=route[index];
          if(index+1<route.length&&distance(aim)<Math.max(26,o.v*1.9)){
            const next=route[index+1];
            bend=Math.abs(wrap(Math.atan2(next.z-aim.z,next.x-aim.x)-o.angle));
          }
          if(index===route.length-1&&distance(aim)<10)aim=destination;
        }
      }
      const theta=bearing(aim);
      const error=wrap(theta-o.yaw*lead);
      let turn=Math.max(-1,Math.min(1,error*gain));
      if(o.tick<escape)turn=-side;
      if(id===0)turn=Math.abs(turn)<.18?0:Math.sign(turn);
      if(id===1)turn=Math.round(turn*5)/5;
      const target=Math.max(6,speed/(1+bend+Math.abs(theta)*(id===4?.38:1.2)));
      return cmd={turn,gas:o.v<target?1:0,brake:o.v>target+4?1:0,
        slide:!!drift&&Math.abs(theta)>.44&&o.v>10};
    };
  }
  function observe(r){
    return {tick:r.ticks,x:r.x,z:r.z,v:r.v,yaw:r.yaw,angle:r.angle,
      contact:r.hit>r.ticks,targets:r.marks.map(({x,z,found})=>({x,z,found}))};
  }
  return {profiles,create,observe};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Pilots;
