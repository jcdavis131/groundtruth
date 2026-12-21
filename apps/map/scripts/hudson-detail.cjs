#!/usr/bin/env node
// Node 24, offline. Model network completion and inspect shader inputs and texture lifetime.
'use strict';
const assert = require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec, context, next) {
    const result = next(spec, context);
    if (result.url.endsWith('/lib/globe/hudson-depth.ts')) result.format = 'module-typescript';
    return result;
  },
});
const { streamDetail, makeDepth, harborCamera, harborBudget } = require('../lib/globe/hudson-depth.ts');
const box = {x:-500,z:-100,width:700,height:500};
const queue = [], images = [], live = new Set(), calls = [];
const flush = () => new Promise(resolve => setImmediate(resolve));
let now=100, count=0, active=0, peakRequests=0, peakTextures=0, unit=0, failUpload=false;
global.performance = {now:()=>now};
global.fetch = (url, {signal}) => new Promise(resolve => {
  active++; peakRequests=Math.max(peakRequests,active);
  queue.push({url,signal,finish:(code=200,width=2048)=>{
    active--;
    resolve({ok:code===200,blob:async()=>({size:1024,width})});
  }});
});
global.createImageBitmap = async blob => {
  const bitmap={width:blob.width,height:2048,closed:0,close(){this.closed++;}};
  images.push(bitmap);
  return bitmap;
};
const gl=new Proxy({
  TEXTURE0:0,NO_ERROR:0,activeTexture:id=>{unit=id;},
  getParameter:()=>8192,isContextLost:()=>false,createTexture(){
    const t={id:++count}; live.add(t); peakTextures=Math.max(peakTextures,live.size); return t;
  },
  deleteTexture(t){assert(live.delete(t),'double deletion');},
  getError(){if(failUpload){failUpload=false;return 1285;}return 0;},
  createShader:()=>({}),createProgram:()=>({}),getProgramParameter:()=>true,
  getUniformLocation:(_,name)=>name,
  uniform3f:(name,...args)=>calls.push([name,...args]),
  getExtension:()=>({loseContext(){live.clear();}}),
},{get:(obj,k)=>obj[k]??(()=>{})});

function checkBudget(){
  const choose=harborBudget();
  let t=0;
  const native=choose(0,false);
  assert.deepEqual(native,{pixels:1250000,stride:1});
  assert.equal(choose(t+=750,false),native);
  for(let i=0;i<12;i++)assert.equal(choose(t+=17,false),native);
  for(let i=0;i<10;i++)assert.equal(choose(t+=200,true),native);
  assert.equal(choose(t+=2000,false),native);
  for(let i=0;i<3;i++)assert.equal(choose(t+=150,false),native);
  assert.deepEqual(choose(t+=150,false),{pixels:180000,stride:4});
  for(let i=0;i<179;i++)assert.equal(choose(t+=16,false).pixels,180000);
  assert.equal(choose(t+=16,false).pixels,590000);
  for(let i=0;i<360;i++)choose(t+=16,false);
  assert.equal(choose(t+=17,false),native);
  for(let i=0;i<8;i++)choose(t+=50,false);
  assert.deepEqual(choose(t+=30,false),{pixels:590000,stride:1});
}
async function main(){
  checkBudget();
  const stream=streamDetail(gl,box);
  const tick=(x,z,t)=>stream.update(x+box.x,z+box.z,t);
  const pending=()=>queue.map(r=>r.url);
  const finish=async()=>{ for(const r of queue.splice(0))r.finish(); await flush(); };
  tick(-600,50,0);assert.equal(queue.length,0);
  tick(450,350,1);
  for(let i=0;i<30;i++)tick(450,350,1);
  assert.equal(queue.length,2);
  assert.equal(pending()[0],'/practice/detail/4-3.webp');
  assert.equal(new Set(pending()).size,2);
  await finish();
  tick(467,350,1.25);
  assert.equal(pending()[0],'/practice/detail/5-3.webp','predict east before crossing');
  await finish();
  assert.equal(stream.cache.size,4);
  const first=[...live];
  for(const [x,z] of [[301,201],[590,490],[301,490],[590,201]]) {
    for(let i=0;i<3;i++){tick(x,z,3+i);await finish();}
    assert.equal(queue.length,0);
    assert(stream.cache.has(Math.floor(x/100)+'-'+Math.floor(z/100)));
  }
  assert(first.some(t=>!live.has(t)),'LRU failed to evict');
  assert.equal(peakTextures,4);
  tick(301,490,9);
  assert(queue.length>0);
  tick(-900,350,10);
  assert(queue.every(r=>r.signal.aborted));
  const prior=images.length;
  await finish();
  assert.equal(images.length,prior,'stale download decoded');
  stream.dispose();
  assert.equal(live.size,0);
  assert.equal(unit,0);

  // Failed HTTP, malformed WebP dimensions and failed GPU allocation leave z18 intact.
  const broken=streamDetail(gl,box);
  const request=()=>broken.update(-50,250,1);
  request();queue.shift().finish(404);queue.shift().finish(200,1024);await flush();
  assert.equal(broken.cache.size,0);
  request();assert(!pending().includes('/practice/detail/4-3.webp'));
  failUpload=true;await finish();assert.equal(broken.cache.size,1);
  now+=31000;
  request();assert(pending().includes('/practice/detail/4-3.webp'));
  broken.dispose();assert(queue.every(r=>r.signal.aborted));await finish();
  assert.equal(live.size,0);

  // Exercise the real rendering path with a fake context and a controlled clock.
  global.document={createElement:()=>({getContext:()=>gl})};
  const depth=makeDepth({width:3584},box,new Uint8ClampedArray(100),5,5);
  assert(depth);
  const cam=harborCamera({x:-50,z:250},1000,680,184);
  const render=()=>{
    calls.length=0;
    assert(depth.render({canvas:{width:1000},drawImage(){}},cam,0,1000,680));
    return calls.filter(a=>a[0]==='cell1').map(a=>a[3]);
  };
  assert.deepEqual(render(),[0,0]);
  await finish();assert.deepEqual(render(),[0,0]);
  now+=175;assert.deepEqual(render(),[.5,.5]);
  now+=175;assert.deepEqual(render(),[1,1]);
  const decode=global.createImageBitmap;
  let unblock;
  const waiting=new Promise(resolve=>{unblock=resolve;});
  global.createImageBitmap=async b=>{await waiting;return decode(b);};
  for(const r of queue.splice(0))r.finish();
  await flush();depth.dispose();unblock();await flush();
  assert.equal(live.size,0);
  assert.equal(peakRequests,2);assert.equal(active,0);
  assert(images.every(i=>i.closed===1),'bitmap leak or double close');
  // Actual GL submissions must not walk off the end of a partial slab.
  const map=new Uint8ClampedArray(100*100*4);
  for(let i=0;i<map.length;i+=4){map[i]=8;map[i+3]=255;}
  let stride=0,points=0,drawn=0,footprint=0;
  gl.POINTS=0;gl.TRIANGLES=4;
  gl.bufferData=(_,data)=>{points=data.length/4};
  gl.vertexAttribPointer=(_a,_b,_c,_d,step)=>{stride=step/16||1};
  gl.uniform1f=(name,x)=>{if(name==='footprint')footprint=x};
  gl.drawArrays=(type,first,size)=>{
    if(type!==gl.POINTS)return;
    assert.equal(footprint,stride);
    assert.ok(size>0 && first>=0 && (first+size-1)*stride<points);
    drawn+=size;
  };
  const slow=makeDepth({width:3584},box,map,100,100);
  const paint=()=>{
    drawn=0;
    assert(slow.render({canvas:{width:1000},drawImage(){}},cam,0,1000,680));
    assert.ok(drawn>0);
    return drawn;
  };
  const full=paint();
  for(let i=0;i<4;i++){now+=200;paint()}
  assert.equal(stride,4);assert.ok(drawn<full*.3);
  slow.dispose();
  await finish();
  assert.equal(live.size,0);
  console.log({peakRequests,peakTextures,closed:images.length,full,reduced:drawn});
}
main().catch(e=>{console.error(e);process.exitCode=1;});
