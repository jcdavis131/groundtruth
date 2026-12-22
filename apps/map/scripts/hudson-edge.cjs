#!/usr/bin/env node
// Node 24. Verify circuit guidance near and beyond camera coverage.
'use strict';
const assert = require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec, context, next) {
    const result = next(/^\.\/(drive|pilots|traffic|vehicle-art|hudson|hudson-passage|hudson-depth|hudson-scene)$/.test(spec) ? spec + '.ts' : spec, context);
    if (/\/lib\/globe\/(drive|pilots|traffic|vehicle-art|hudson|hudson-passage|hudson-depth|hudson-scene)\.ts$/.test(result.url)) result.format = 'module-typescript';
    return result;
  },
});
const { circuitBearing, approachPath } = require('../lib/globe/hudson-scene.ts');
const { harborCamera } = require('../lib/globe/hudson-depth.ts');
const { buildTrafficWorld, createWaterfrontWorld, createWaterfrontFleet } = require('../lib/globe/traffic.ts');
const axis = {xx:1,xz:0,zx:0,zz:1};
const corner = [{x:0,z:0},{x:160,z:0},{x:160,z:160},{x:0,z:160}];
assert.equal(circuitBearing([], {x:0,z:0},axis),null);
assert.equal(circuitBearing(corner, {x:-99,z:80},axis),null);
assert.deepEqual(circuitBearing(corner,{x:-100,z:80},axis),{distance:100,angle:0});
const world = createWaterfrontWorld(buildTrafficWorld(require('../public/practice/midtown.json')),
  require('../public/practice/hudson-buildings.json').buildings);
const approach=approachPath(world);
assert.deepEqual(approachPath({...world,waterfront:undefined}),[]);
assert.equal(approach[0],world.graph.nodes[world.waterfront.entry]);
assert(world.waterfront.loop.some(id=>world.graph.nodes[id]===approach.at(-1)));
let approachLength=0;
for(let i=1;i<approach.length;i++){
  const a=approach[i-1],b=approach[i];
  assert(a.edges.some(e=>world.graph.nodes[e.to]===b),'route must respect one-way edges');
  approachLength+=Math.hypot(a.x-b.x,a.z-b.z);
}
assert(approachLength>98 && approachLength<101);
const fleet = createWaterfrontFleet(world);
const road = world.waterfront.loop.map(i=>world.graph.nodes[i]);
for (const v of fleet.vehicles.slice(0,6)) assert.equal(circuitBearing(road,v.state,axis),null);
let cases=0, behind=0;
for (const [w,h] of [[390,844],[844,390],[1365,936]]) {
  for (let i=0;i<16;i++) {
    const a=i*Math.PI/8, car={x:1100*Math.cos(a),z:1100*Math.sin(a)};
    const {project}=harborCamera({x:car.x+21,z:car.z-14},w,h,210);
    const p=project(car.x,car.z), target={x:0,z:0};
    const guide=circuitBearing([target],car,p);
    assert(guide && Math.abs(guide.distance-1100)<1e-8);
    const q=project(car.x*.999,car.z*.999);
    const dir=Math.atan2(q.z-p.z,q.x-p.x);
    assert(Math.cos(dir-guide.angle)>0.99999);
    if (project(0,0).d < 8) behind++;
    cases++;
  }
}
assert(behind>0);
console.log({cases,behind});
const { traceTrail }=require('../lib/globe/hudson-scene.ts');
const marks=[];
const pen={moveTo:(x,z)=>marks.push(['M',x,z]),lineTo:(x,z)=>marks.push(['L',x,z])};
const bends=[{x:1,z:12},{x:3,z:4},{x:5,z:4},{x:7,z:12}];
traceTrail(pen,bends,(x,z)=>({x,z,d:z}));
assert.deepEqual(marks,[['M',1,12],['L',2,8],['M',6,8],['L',7,12]]);
marks.length=0;
traceTrail(pen,bends,(x,z)=>({x,z,d:Infinity}));
assert.deepEqual(marks,[['M',1,12],['L',3,4],['L',5,4],['L',7,12]]);
marks.length=0;
traceTrail(pen,bends,(x,z)=>({x,z,d:8}));
assert.deepEqual(marks,[]);

// Perspective-only culling needs a sustained solid roof above the ray.
const { roofOccluder, createScene } = require('../lib/globe/hudson-scene.ts');
const { hudsonExtent } = require('../lib/globe/hudson.ts');
const raster = new Uint8ClampedArray(4*60*8);
const blocked = roofOccluder({x:0,z:0,width:60,height:8},raster,60,8);
const camera = {eyeX:50,eyeY:22,eyeZ:3};
const ray = () => blocked(camera, 0,3,2);
assert(!ray());
function roof(height,b=0,a=255) {
  for (let i=10;i<=16;i++) raster.set([height,0,b,a],4*(3*60+i));
}
roof(24); assert(ray());
assert(!blocked(camera,0,3,32));
assert(!blocked(camera,0,8,2));
roof(5); assert(!ray());
roof(24,255); assert(!ray());
roof(24,0,90); assert(!ray());
roof(0); raster.set([100,0,0,255],4*(3*60+12)); assert(!ray());

// At 4K the map is downsampled to a 1720-pixel backing store. A projected
// position inside the CSS viewport still has to render in District view.
const box = hudsonExtent(world.origin);
const view = {x:box.x+box.width/2,z:box.z+box.height/2};
const originalDocument = global.document;
try {
  global.document = {createElement: () => ({getContext: () => null})};
  const scene = createScene(world,box,{},raster,60,8,{},{});
  for (const [w,h] of [[3840,2160],[2160,3840],[390,844],[844,390],[1365,936]]) {
    const d = Math.min(1,1720/Math.max(w,h));
    const scale=Math.min(w/(box.width*.88),(h-128)/(box.height*.89));
    let seen=0;
    const ctx = new Proxy({
      canvas:{width:Math.round(w*d),height:Math.round(h*d)},
      measureText:()=>({width:55}),
      fillText(label,x,y) {
        assert(x>=0 && x<=w && y>=0 && y<=h);
        if (label==='AIS replay') seen++;
      },
    },{get: (obj,key) => obj[key] ?? (()=>{})});
    for (const t of [3,44,82]) scene.overview(ctx,w,h,view,scale,t);
    assert.equal(seen,3,'missing ferry at '+w+'x'+h);
  }
  scene.dispose();
} finally {
  if (originalDocument === undefined) delete global.document;
  else global.document = originalDocument;
}
console.log('Hudson edge, near-plane, roof and CSS viewport checks passed');
