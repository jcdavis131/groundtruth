// Node 22.18+ or 24+. Run from apps/map. No browser, network or telemetry.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { stripTypeScriptTypes } = require('node:module');

async function main() {
  if (isMainThread) {
    // NYC traffic mode: node scripts/globe-workers.cjs nyc [seed] [seconds]
    // Runs the actual NYC traffic engine (traffic.ts) on midtown.json.
    if (process.argv[2] === 'nyc') {
      const seed = Number(process.argv[3] ?? 7), seconds = Number(process.argv[4] ?? 180);
      assert(Number.isSafeInteger(seed) && seed >= 0 && seconds > 0 && seconds <= 3600);
      const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'globe-nyc-'));
      try {
        for (const name of ['drive', 'pilots', 'traffic']) {
          const source = fs.readFileSync(path.join(__dirname, '../lib/globe', name + '.ts'), 'utf8');
          fs.writeFileSync(path.join(tmp, name + '.mjs'),
            stripTypeScriptTypes(source).replaceAll('"./drive"', '"./drive.mjs"').replaceAll('"./pilots"', '"./pilots.mjs"'));
        }
        const traffic = await import(pathToFileURL(path.join(tmp, 'traffic.mjs')).href);
        const scene = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/practice/midtown.json'), 'utf8'));
        const world = traffic.buildTrafficWorld(scene);
        const fleet = traffic.createTrafficFleet(world, seed);
        const dist = fleet.vehicles.map(() => 0), prev = fleet.vehicles.map(v => ({ x: v.state.x, z: v.state.z }));
        let minWall = Infinity;
        for (let t = 0; t < seconds * 60; t++) {
          traffic.stepTraffic(fleet, world, { gas: 0, brake: 0, turn: 0, handbrake: false });
          fleet.vehicles.forEach((v, i) => {
            assert(Number.isFinite(v.state.x + v.state.z + v.state.speed));
            dist[i] += Math.hypot(v.state.x - prev[i].x, v.state.z - prev[i].z);
            prev[i] = { x: v.state.x, z: v.state.z };
            if (v.id < 6) minWall = Math.min(minWall, traffic.nearestWallDistance(world.walls, v.state.x, v.state.z));
          });
        }
        console.log(JSON.stringify({ mode: 'nyc-traffic', seed, seconds, promoted: false,
          impacts: fleet.impacts, minWallDistanceM: Math.round(minWall * 100) / 100,
          vehicles: fleet.vehicles.map((v, i) => ({ name: v.name, meters: Math.round(dist[i]), reached: v.reached })) }, null, 2));
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      return;
    }
    const seed = Number(process.argv[2] ?? 7);
    assert(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffff00);
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'globe-'));
    try {
      for (const name of ['drive', 'pilots']) {
        const source = fs.readFileSync(path.join(__dirname, '../lib/globe', name+'.ts'), 'utf8');
        fs.writeFileSync(path.join(tmp, name+'.mjs'), stripTypeScriptTypes(source).replace('"./drive"', '"./drive.mjs"'));
      }
      const url = pathToFileURL(path.join(tmp, 'pilots.mjs')).href;
      const jobs = Array.from({length:7}, (_, i) => new Promise((resolve, reject) => {
        const w = new Worker(__filename, {workerData:{url,seed,id:i+1}});
        let result;
        w.once('message', r => { result = r; });
        w.once('error', reject);
        w.once('exit', code => code || !result ? reject(Error('pilot worker failed '+i)) : resolve(result));
      }));
      const pilots = await Promise.all(jobs);
      console.log(JSON.stringify({seed,promoted:false,pilots},null,2));
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
    return;
  }
  const {url,seed,id} = workerData;
  const {createFleet,stepFleet,spectate,takeover,release} = await import(url);
  const initial = createFleet(seed);
  assert.equal(initial.vehicles.length,8);
  const base = initial.vehicles[id].profile;
  const gas = {gas:1,brake:0,turn:.18,handbrake:false};
  for(let i=0;i<120;i++) stepFleet(initial,gas);
  spectate(initial,id);
  assert.equal(initial.controlled,0);
  assert.equal(initial.spectate,id);
  const before = {...initial.vehicles[id].state};
  takeover(initial,id);
  assert.deepEqual(initial.vehicles[id].state,before);
  assert.equal(initial.controlled,id);
  for(let i=0;i<60;i++) stepFleet(initial,gas);
  release(initial);
  assert.equal(initial.controlled,0);
  assert.equal(initial.spectate,0);
  for(let i=0;i<120;i++) stepFleet(initial,gas);
  assert(initial.vehicles[id].queue.length || !base.delayTicks);
  function evaluate(profile, offset) {
    let contacts=0, reached=0, stalled=0, others=0;
    for(let k=0;k<3;k++) {
      const f=createFleet(seed+offset+k,k*2);
      const v=f.vehicles[id];
      v.profile={...profile};
      let near=false;
      for(let tick=0;tick<2700;tick++) {
        stepFleet(f,gas);
        const {x,z,speed}=v.state;
        assert(Number.isFinite(x+z+speed));
        const close=f.vehicles.some(w=>w!==v && (x-w.state.x)**2+(z-w.state.z)**2<16);
        if(close&&!near)contacts++;
        near=close;
        if(tick>120&&Math.abs(speed)<.5)stalled++;
      }
      reached+=v.reached;
      for(const w of f.vehicles)if(w!==v)others+=w.reached;
    }
    return {contacts,reached,others,stalled,score:100*reached-60*contacts-stalled/60};
  }
  let best=base,train=evaluate(base,0);
  for(const factor of [1,.5]) {
    const anchor=best;
    for(const sign of [-1,1]) for(const candidate of [
      {...anchor,delayTicks:Math.max(0,anchor.delayTicks+sign*2*factor)},
      {...anchor,targetSpeed:anchor.targetSpeed*(1+sign*.1*factor)}
    ]) {
      const trial=evaluate(candidate,0);
      if(trial.score>train.score){best=candidate;train=trial;}
    }
  }
  const baseline=evaluate(base,100),test=evaluate(best,100);
  parentPort.postMessage({pilot:base.name,best,train,baseline,test,
    review:test.score>baseline.score && test.contacts<=baseline.contacts && test.others>=baseline.others});
}
main().catch(e=>{console.error(e);process.exitCode=1;});

