'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../../public/practice/session.js');
const sim=require('../../public/practice/motion.js');
const scene=require('../../public/practice/midtown.json');

test('public export carries provenance and keeps unknown acquisition dates unknown',()=>{
  const path={length:12,turns:[],up:2,down:1,points:[{lon:1,lat:2},{lon:3,lat:4}]};
  const out=P.geojson(scene,path);
  assert.deepEqual(out.geometry.coordinates,[[1,2],[3,4]]);
  assert.equal(out.properties.source.publisher,scene.source.publisher);
  assert.equal(Date.parse(out.properties.source.retrievedAt),scene.fetchedAt);
  assert.equal(Date.parse(out.properties.source.observedAt),Date.parse(scene.source.observedAt));
  assert.equal(out.properties.terrain.observedAt,null);
  assert.equal(Date.parse(out.properties.terrain.retrievedAt),scene.terrain.fetchedAt);
  assert.equal(P.geojson(scene,{...path,up:null}).properties.terrain,null);
  assert.equal(P.receipt({source:{url:'javascript:alert(0)'}}).url,null);
});

test('notes never serialize movement samples, device IDs or route coordinates',()=>{
  const path=sim.harbor(),r=sim.start(path);
  r.timing=P.timing();
  sim.tick(r,path,true,false);
  r.private='secret';r.samples=[[109.7781,977.31234]];
  const out=P.report(r,path,'harbor','Controls','late turn',393,845);
  assert.match(out,/late turn/);
  assert.match(out,/Tick 1/);
  assert.doesNotMatch(out,/secret|109.7781|977.31234|latitude|longitude|samples|userAgent/i);
});
test('low frame rate keeps elapsed time and large stalls suspend play',()=>{
  const t=P.timing();
  for(let i=0;i<10;i++)assert.equal(P.measure(t,.5),.5);
  assert.equal(t.elapsed,5);
  assert.equal(P.measure(t,3),-1);
  assert.equal(t.elapsed,5);
  assert.equal(t.stalls,10);
});
