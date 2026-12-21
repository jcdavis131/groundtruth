#!/usr/bin/env node
// Node 24. Same geographic origin, distinct simulations. Check wire format.
'use strict';
const assert=require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec,context,next){
    const result=next(spec==='./drive'?'./drive.ts':spec,context);
    if(/\/lib\/globe\/(drive|run-log)\.ts$/.test(result.url))result.format='module-typescript';
    return result;
  }
});
const {createRunLog}=require('../lib/globe/run-log.ts');
const state={x:0,z:0,speed:4,heading:0};
const input={gas:1,turn:0,brake:0,handbrake:false};
const f={vehicles:Array.from({length:8},(_,id)=>({id,state,name:'Test'+id})),tick:1,controlled:0,spectate:0};
function sample(...args){
  const log=createRunLog(-73.9964,40.766635,...args);
  log.record(f,input);
  log.record({...f,tick:2,spectate:3},input);
  log.record({...f,tick:3,controlled:6,spectate:6},input);
  return JSON.parse(JSON.stringify(log.exportGeoJSON()));
}
const city=sample(true),hudson=sample(true,7),free=sample(false);
assert.equal(city.scene,'midtown');
assert.equal(free.scene,'free');
assert(!('district' in city || 'district' in free || 'district' in sample(false,7)));
assert.deepEqual(hudson,{...city,district:'hudson-v1',scenarioSeed:7});
assert.deepEqual(sample(true,0),{...city,district:'hudson-v1',scenarioSeed:0});
assert.deepEqual(hudson.features.map(x=>x.properties.vehicle),['car','boat']);
assert.deepEqual(hudson.features.map(x=>x.properties.ticks),[[1],[3]]);
assert.equal(hudson.schema,'arxiviq.run.v1');
console.log('Hudson marker, unchanged NYC and free exports, spectating and handoff passed');
