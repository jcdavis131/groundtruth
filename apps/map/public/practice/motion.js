// Route geometry, interpolation and fixed-step practice simulation.
// Metres in the local tangent plane. Positive z is south.
const Practice = (() => {
  'use strict';
  const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
  const distance=(a,b)=>Math.hypot(b.x-a.x,b.z-a.z);
  const delta=a=>Math.atan2(Math.sin(a),Math.cos(a));
  function course(points,boat=false){
    if(!points || points.length<2)throw Error('No directed street path here. Try a different point.');
    let s=[0], angles=[], up=0,down=0, unknown=false;
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i],d=distance(a,b);
      if(!Number.isFinite(d)||d<1e-5)throw Error('This route contains an invalid segment.');
      s.push(s[i-1]+d); angles.push(Math.atan2(b.z-a.z,b.x-a.x));
      if(a.h==null||b.h==null)unknown=true;
      else {up+=Math.max(0,b.h-a.h);down+=Math.max(0,a.h-b.h)}
    }
    const length=s.at(-1);
    if(length<45||length>25000)throw Error('Pick a route between 45 m and 25 km.');
    function at(m){
      m=clamp(m,0,length);
      let l=0,h=s.length-1;
      while(h-l>1){const j=(l+h)>>1;if(s[j]>m)h=j;else l=j}
      let r=(m-s[l])/(s[h]-s[l]),a=points[l],b=points[h];
      return {x:a.x+r*(b.x-a.x),z:a.z+r*(b.z-a.z),angle:angles[l],h:a.h==null||b.h==null?null:a.h+r*(b.h-a.h)};
    }
    const turns=[];
    for(let i=1;i<s.length-1;i++){
      let a=delta(angles[i]-angles[i-1]);
      if(Math.abs(a)<(boat?.34:.63)||s[i]<18||s[i]>length-18)continue;
      if(turns.length&&s[i]-turns.at(-1).s<26)continue;
      turns.push({s:s[i],side:a>0?'right':'left',angle:a});
    }
    const profile=Array.from({length:91},(_,i)=>at(i*length/90).h);
    const chord=distance(points[0],points.at(-1));
    return {points,length,turns,at,profile,chord,boat,up:unknown?null:up,down:unknown?null:down};
  }
  function harbor(){
    // Fictional buoy slalom tuned for practice. No geographic data is implied.
    return course([[-425,178],[-315,76],[-138,87],[-38,-38],[130,0],[272,-156],[430,-180]].map(([x,z],i)=>({id:i,x,z,h:null})),true);
  }
  function start(path){
    const initial=path.at(0);
    return {s:0,v:0,ticks:0,phase:'ready',queued:null,next:0,events:[],samples:[[+initial.x.toFixed(5),+initial.z.toFixed(5),0,0]],x:initial.x,z:initial.z,peak:0,penalty:0,good:0};
  }
  function queue(run,path,side){
    if(!['left','right'].includes(side)||!['ready','running'].includes(run.phase)||!path.turns[run.next])return;
    run.queued=side;
  }
  function tick(run,path,gas,brake){
    if(run.phase==='ready'&&gas)run.phase='running';
    if(run.phase!=='running')return;
    const boat=path.boat,cap=boat?35:40,dt=1/60;
    const accel=brake?-(boat?11:16):gas?(boat?6.5:8.8)*(1-.44*run.v/cap):-(boat?2.7:1.8);
    run.v=clamp(run.v+accel*dt,0,cap);
    run.peak=Math.max(run.peak,run.v);
    run.s=Math.min(path.length,run.s+run.v*dt);
    run.ticks++;
    const p=path.at(run.s),gate=path.turns[run.next];
    run.samples.push([+p.x.toFixed(5),+p.z.toFixed(5),+((p.x-run.x)*60).toFixed(4),+((p.z-run.z)*60).toFixed(4)]);
    run.x=p.x;run.z=p.z;
    if(gate&&run.s>=gate.s){
      const aligned=run.queued===gate.side,controlled=run.v<=(boat?25:20);
      const penalty=(aligned?0:4)+(controlled?0:3);
      run.penalty+=penalty;if(penalty===0)run.good++;
      run.events.push({tick:run.ticks,expected:gate.side,choice:run.queued,kph:Math.round(run.v*3.6),penalty});
      run.v*=aligned?(controlled?.96:.61):.36;
      run.queued=null;run.next++;
    }
    if(run.s>=path.length)run.phase='finished';
    else if(run.ticks>=60*60*15)run.phase='limit';
  }
  const score=run=>run.ticks/60+run.penalty;
  function recording(run,path,source){
    return {schema:'arxiviq.practice/1',hz:60,vehicle:path.boat?'boat':'car',source,complete:run.phase==='finished',
      axes:['east_m','south_m','east_mps','south_mps'],timeSeconds:run.ticks/60,penaltySeconds:run.penalty,
      distanceM:run.s,totalM:path.length,events:run.events,samples:run.samples};
  }
  return {course,harbor,start,queue,tick,score,recording,clamp,distance};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Practice;
