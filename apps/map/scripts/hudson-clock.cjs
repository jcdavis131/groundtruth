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
function drive(fps,fractional=false,start=0){
  const fleet=traffic.createWaterfrontFleet(world,7);
  const latch=new InputLatch();
  latch.press('W',{gas:1});
  let now=start,pulse,period,visibility,disposed=false;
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
  assert.equal(period,32);
  // Merge the timer with exact frame times as well as the original integer
  // millisecond schedule. A frame and a pulse can share a timestamp.
  const events=[];
  for(let t=period;t<=3700;t+=period)events.push([t,pulse]);
  for(let i=1;i*1000<=3700*fps;i++){
    const t=i*1000/fps;
    events.push([fractional?t:Math.ceil(t),clock.advance]);
  }
  for(const [t,callback] of events.sort((a,b)=>a[0]-b[0])){
    now=start+t;
    callback();
  }
  now=start+3700;clock.advance();pulse();
  assert.equal(fleet.tick,222,`at 3700 ms, ${fps} Hz fractional=${fractional} start=${start}`);
  now+=1;pulse();clock.advance();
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
for(const fps of [0,1,5,30,60,120,144]){
  assert.deepEqual(drive(fps),reference);
  assert.deepEqual(drive(fps,true),reference);
  assert.deepEqual(drive(fps,true,12345.687),reference);
}
console.log('222 ticks in 3.7 s at 0–144 Hz, integer and fractional clocks, matching all 8 poses, hidden pause, stall cap and teardown');
