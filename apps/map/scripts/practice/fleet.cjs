// node apps/map/scripts/practice/fleet.cjs > fleet.json
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const dir='../../public/practice/';
const pilots=require(dir+'pilots'),P=require(dir+'motion'),R=require(dir+'roam');
if(isMainThread){
  Promise.all(pilots.profiles.map((_,id)=>new Promise((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:id});
    w.once('message',resolve);w.once('error',reject);
    w.once('exit',code=>{if(code)reject(Error('Worker '+id+' exit '+code))});
  }))).then(results=>console.log(JSON.stringify(results,null,2))).catch(e=>{console.error(e);process.exitCode=1});
}else{
  const id=workerData;
  const g=require(dir+'graph').build(require(dir+'midtown.json'));
  const presets=[[314.4,60.5,-399.7,221.6],[391.4,-79.4,-279,3.1],[-87.3,-345.6,237.4,198.9],[-437.8,290.4,229.3,-351.3]];
  const city=presets.map(([x,z,u,v])=>P.course(g.route(g.nearest(x,z),g.nearest(u,v))));
  const boats=[P.harbor(),P.course([...P.harbor().points].reverse(),true)];
  const training=id>=5?[boats[0]]:city.slice(0,2);
  const holdout=id>=5?[boats[1]]:city.slice(2);
  function evaluate(routes,params){
    let hits=0,found=0,driftTicks=0,stuck=0,distance=0;
    for(const path of routes){
      const r=R.start(P.start(path),path,path.boat?null:g),decide=pilots.create(id,params[0],params[1],path.boat?null:g);
      let lastHit=-100;
      for(let tick=0;tick<3600;tick++){
        R.step(r,decide(pilots.observe(r)));
        if(!Number.isFinite(r.x+r.z+r.v+r.angle)||Math.max(Math.abs(r.x),Math.abs(r.z))>r.bound)throw Error('invalid pose');
        if(r.hit===r.ticks+55){if(tick-lastHit>60)hits++;lastHit=tick}
        if(r.drifting)driftTicks++;
        if(Math.abs(r.v)<.5)stuck++;
      }
      found+=r.found;distance+=r.s;
    }
    const score=100*found-6*hits-stuck/60+Math.min(distance,900)/100+(id===2?Math.min(driftTicks,600)/30:0);
    return {score:+score.toFixed(3),found,hits,stuck,driftTicks,meters:Math.round(distance)};
  }
  let params=[1.25,.28],base=evaluate(training,params),best=base;
  for(const scale of [1,.5,.25]){
    const origin=params;
    for(const [dx,dy] of [[.5,0],[-.5,0],[0,.16],[0,-.16]]){
      const p=[origin[0]+dx*scale,origin[1]+dy*scale];
      const result=evaluate(training,p);
      if(result.score>best.score){params=p;best=result}
    }
  }
  parentPort.postMessage({pilot:pilots.profiles[id][0],params,base,best,
    unseenBase:evaluate(holdout,[]),unseenCandidate:evaluate(holdout,params)});
}
