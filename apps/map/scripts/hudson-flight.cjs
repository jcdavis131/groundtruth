#!/usr/bin/env node
// Node 24. Camera tracking, zoom, survey bounds and control separation.
'use strict';
const assert = require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec, context, next) {
    const result = next(/^\.\/(drive|pilots|traffic|vehicle-art|hudson|hudson-passage|hudson-depth|hudson-scene)$/.test(spec) ? spec + '.ts' : spec, context);
    if (/\/lib\/globe\/(drive|pilots|traffic|vehicle-art|hudson|hudson-passage|hudson-depth|hudson-scene)\.ts$/.test(result.url)) result.format = 'module-typescript';
    return result;
  },
});
const { createHarborRig } = require('../lib/globe/hudson-scene.ts');
const { harborCamera } = require('../lib/globe/hudson-depth.ts');
const box={x:-800,z:-560,width:1600,height:1120},rig=createHarborRig(box);
const car=Object.freeze({x:4,z:1,speed:44,travel:.59});
assert(!rig.flying);
const anchor=rig.frame(0,car,0,390,844);
assert.equal(rig.magnify(5),1.85);
const next=rig.frame(0,car,1,390,844);
assert(anchor.span>next.span&&next.span>anchor.span/1.85);
for(const [w,h] of [[390,844],[844,390],[1365,936],[3840,2160]]){
  for(let i=0;i<360;i++){
    const state={...car,travel:i*Math.PI/180};
    const {target,span}=rig.frame(0,state,i,w,h);
    const pos=harborCamera(target,w,h,span).project(state.x,state.z);
    assert(pos.x>0 && pos.x<w && pos.z>0 && pos.z<h);
  }
}
assert.equal(rig.magnify(.001),.65);
assert.equal(rig.magnify(0),1);
rig.fly(car);
assert(rig.flying);
const before=rig.frame(0,car,360,390,844);
for(let i=0;i<60;i++)rig.step({gas:1,brake:0,turn:0,handbrake:false});
const after=rig.frame(0,car,420,390,844);
const p=harborCamera(before.target,390,844,before.span).project(after.target.x,after.target.z);
assert(p.z<844*.61 && Math.abs(p.x-195)<1e-6);
const stopped={...after.target};
rig.step({gas:1,brake:0,turn:1,handbrake:true});
for(let i=0;i<60;i++)rig.step({gas:0,brake:0,turn:0,handbrake:false});
assert.deepEqual(rig.frame(0,car,481,390,844).target,stopped);
for(const turn of [-1,1])for(const gas of [0,1]){
  for(let i=0;i<2400;i++)rig.step({turn,gas,brake:1-gas,handbrake:false});
  const {target}=rig.frame(0,car,500,390,844);
  assert(Math.abs(target.x)<=745 && Math.abs(target.z)<=505);
}
rig.fly(null);
assert(!rig.flying);
assert.deepEqual(rig.frame(6,{x:-2,z:7,speed:0,travel:0},510,844,390),{span:305,target:{x:-2,z:7}});
console.log('1440 projected poses, 4 bounds, zoom limits and car-to-boat reset passed');
