#!/usr/bin/env node
// Node 24. Use the production clock, input latch, route and traffic simulation.
'use strict';
const assert=require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec,context,next) {
    const local=/^\.\/[a-z-]+$/.test(spec)&&context.parentURL?.endsWith('.ts');
    const result=next(local?spec+'.ts':spec,context);
    if(result.url.endsWith('.ts'))result.format='module-typescript';
    return result;
  }
});
const {hudsonClock}=require('../lib/globe/hudson-clock.ts');
const {InputLatch}=require('../lib/globe/input-latch.ts');
const traffic=require('../lib/globe/traffic.ts');
const base=traffic.buildTrafficWorld(require('../public/practice/midtown.json'));
const world=traffic.createWaterfrontWorld(base,require('../public/practice/hudson-buildings.json').buildings);
function drive(fps){
  const fleet=traffic.createWaterfrontFleet(world,7);
  const latch=new InputLatch();
  latch.press('W',{gas:1});
  let now=0,pulse,period,visibility,disposed=false;
  global.performance={now:()=>now};
  global.window={
    setInterval(fn,ms){pulse=fn;period=ms;return 18},
    clearInterval(id){assert.equal(id,18);disposed=true}
  };
  global.document={
    hidden:false,
    addEventListener(event,f){assert.equal(event,'visibilitychange');visibility=f},
    removeEventListener(event,f){assert.equal(event,'visibilitychange');assert.equal(visibility,f);visibility=null}
  };
  const clock=hudsonClock((t,n)=>{
    assert(n>0&&n<=6);
    const input=latch.current(t);
    for(let i=0;i<n;i++)traffic.stepTraffic(fleet,world,input);
    latch.consumeTick();
  });
  for(now=1;now<=3700;now++){
    if(now%period===0)pulse();
    if(Math.floor(now*fps/1000)!==Math.floor((now-1)*fps/1000))clock.advance();
  }
  now=3700;clock.advance();pulse();
  assert.equal(fleet.tick,222);
  const result=fleet.vehicles.map(v=>[v.state.x,v.state.z,v.state.speed]);
  assert.equal(result.length,8);
  assert(result[0][2]>0);
  latch.clear();
  document.hidden=true;visibility();now+=10000;pulse();clock.advance();
  document.hidden=false;visibility();clock.advance();
  assert.equal(fleet.tick,222);
  now+=1400;pulse();clock.advance();
  assert.equal(fleet.tick,228);
  clock.dispose();assert(disposed);assert.equal(visibility,null);
  now+=200;pulse();clock.advance();
  assert.equal(fleet.tick,228);
  return result;
}
const reference=drive(60);
for(const fps of [0,1,5,30,120,144])assert.deepEqual(drive(fps),reference);
console.log('222 ticks in 3.7 s with 0–144 render callbacks/s, matching all 8 poses, hidden pause, bounded stall and teardown');
