"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const midtown = require("../../public/practice/midtown.json");
const { build } = require("../../public/practice/graph.js");
const origin = {lon:-74,lat:40};
const bbox = [-74.01,39.99,-73.99,40.01];
const a = [-74.001,40], b = [-74,40], c = [-73.999,40], d = [-74,40.001];
const way = (nodeIds, coordinates, oneway="both") => ({ nodeIds, coordinates, highway:"residential", oneway });
const scene = () => ({
  schema:"arxiviq.scene/2", origin, radiusM:1000, bbox,
  roads:[way([1,2,3],[a,b,c],"forward"),way([1,4,3],[a,d,c],"forward")],
  buildings:[],
});
const ids = path => path.map(p => p.id);
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, a + " ≠ " + b);

test("directed shortest path, projection and endpoint identity", () => {
  const g = build(scene());
  const [p,q,r,s] = g.nodes;
  assert.deepEqual(ids(g.route(p,r)),[1,2,3]);
  assert.equal(g.route(r,p),null);
  assert.equal(g.route(p,build(scene()).nodes[2]),null);
  assert.deepEqual(g.route(s,s),[s]);
  assert.equal(g.roads[1].points[0],p);
  assert.equal(g.nearest(0,0),q);
  assert.ok(p.x < 0 && r.x > 0 && s.z < 0);
  assert.equal(q.h,null);
  assert.equal(g.height(0,0),null);
  const pt = g.unproject(p.x,p.z);
  close(pt.lon,p.lon); close(pt.lat,p.lat);
});

test("coincident geometry cannot join two distinct road node IDs", () => {
  for (const direction of ["reverse","backward","both"]) {
    const g = build({...scene(),roads:[way([1,2],[a,b],direction),way([3,4],[b,c])]});
    const [p,q,r,s] = g.nodes;
    assert.deepEqual(ids(g.route(q,p)),[2,1]);
    assert.equal(!!g.route(p,q),direction==="both");
    assert.equal(g.route(s,p),null);
    assert.equal(g.route(r,q),null);
  }
});

test("north-first sample centers, NW-SE triangles, NoData and out-of-bounds", () => {
  const terrain = {schema:"arxiviq.terrain/1",origin,radiusM:1000,verticalDatum:"NAVD88",status:"ready",
    grid:{width:2,height:2,bbox,elevationsM:[10,30,50,90]}};
  const g = build({...scene(),terrain});
  const nw = g.project(bbox[0],bbox[3]);
  close(g.height(nw.x,nw.z),10);
  close(g.height(0,0),50);
  close(g.height(-nw.x/2,nw.z/2),40);
  close(g.height(nw.x/2,-nw.z/2),50);
  assert.equal(g.height(nw.x-0.001,nw.z),null);
  const holes = build({...scene(),terrain:{...terrain,status:"partial",grid:{...terrain.grid,elevationsM:[10,null,50,90]}}});
  close(holes.height(nw.x,0),30);
  assert.equal(holes.height(0,0),null);
});

test("malformed geometry, oversized inputs, bad coordinates and incompatible frames fail closed", () => {
  for (const bad of [null, [], {}, {...scene(),origin:{lon:"0",lat:0}}, {...scene(),radiusM:-1},
    {...scene(),bbox:[0,0,0,0]}, {...scene(),roads:Array(10001)}, {...scene(),terrain:{}},
    {...scene(),buildings:[{rings:[[a,b,c,d]]}]}, {...scene(),roads:[way([1],[a,b])]},
    {...scene(),roads:[way([1,2],[a,[181,42]])]}, {...scene(),roads:[way([1,2],[a,[-75,40]])]},
    {...scene(),roads:[way([1,2],[a,a])]}, {...scene(),roads:[way([1,2],[a,b],"unknown")]},
    {...scene(),roads:[way([1,2],[a,b]),way([1,3],[c,d])]},
    {...scene(),roads:[way([1,2],[a,[NaN,40]])]},
    {...scene(),roads:[way([1,2**54],[a,b])]}, {schema:"arxiviq.live-world/1",scene:scene()}])
    assert.throws(() => build(bad),/invalid map/i);
});

test("Midtown snapshot and practice routes", () => {
  const g = build(midtown);
  assert.deepEqual([g.nodes.length,g.roads.length,g.buildings.length],[2365,682,1200]);
  const frame={schema:"arxiviq.live-world/1",region:{...g.scene.origin,radiusM:g.scene.radiusM},
    projection:{kind:"local-enu",units:"m",nativeAxes:"east/up/-north"},scene:g.scene};
  assert.equal(build(frame).nodes.length,g.nodes.length);
  assert.throws(() => build({...frame, region:{...frame.region, radiusM:500}}), /extents differ/);
  assert.throws(() => build({...frame, projection:{...frame.projection, units:"ft"}}), /coordinate system/);
  for (const [x,z,u,v,expected] of [[314.4,60.5,-399.7,221.6,1036],[391.4,-79.4,-279,3.1,1102],
    [-87.3,-345.6,237.4,198.9,1186],[-437.8,290.4,229.3,-351.3,1321]]) {
    const route=g.route(g.nearest(x,z),g.nearest(u,v));
    assert.ok(route.every(p => Math.hypot(p.x,p.z)<1000 && Number.isFinite(p.h)));
    const length=route.slice(1).reduce((l,p,i)=>l+Math.hypot(p.x-route[i].x,p.z-route[i].z),0);
    assert.equal(Math.round(length),expected);
  }
});

test("alternate follows directed streets and keeps the same two endpoints",()=>{
  const g=build(midtown);
  const path=g.route(g.nearest(391.4,-79.4),g.nearest(-279,3.1));
  const alt=g.alternative(path);
  assert.equal(alt[0],path[0]);
  assert.equal(alt.at(-1),path.at(-1));
  assert.notDeepEqual(alt,path);
  for(let i=1;i<alt.length;i++)assert.ok(g.route(alt[i-1],alt[i]));
  const data=scene();
  data.roads=[way([1,2],[a,b],"forward")];
  const single=build(data);
  assert.equal(single.alternative(single.nodes),null);
});

test("bridges, tunnels and grade-separated ways never become ground courses",()=>{
  for(const tag of [{bridge:true},{tunnel:true},{level:-1},{level:1}]){
    const data=scene();
    data.roads=[{...way([1,2],[a,b]),...tag}];
    assert.throws(()=>build(data),/no surface roads/);
  }
});
