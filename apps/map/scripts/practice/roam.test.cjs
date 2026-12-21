const test=require('node:test'),assert=require('node:assert/strict');
const dir='../../public/practice/';
const R=require(dir+'roam'),P=require(dir+'motion'),W=require(dir+'world');
const city=require(dir+'graph').build(require(dir+'midtown.json'));
const street=P.course(city.route(city.nearest(314.4,60.5),city.nearest(-399.7,221.6)));
const boat=P.harbor();
function run(path=boat,graph=path.boat?null:city){return R.start(P.start(path),path,graph)}
function drive(r,t,turn=0,gas=1,brake=0){
  for(let i=0;i<t;i++)R.step(r,{turn,gas,brake});
}
test('steering diverges from the course and camera follows the pose',()=>{
  const a=run(),b=run();
  drive(a,150,1);drive(b,150,-1);
  assert.ok(a.angle>b.angle&&Math.hypot(a.x-b.x,a.z-b.z)>10);
  for(const r of [a,b]){
    const c=W.camera(boat,r,900,600);
    assert.ok(Math.abs(Math.hypot(c.eye[0]-r.x,c.eye[2]-r.z)-12)<.001);
    assert.ok(W.dynamic(boat,r).every(Number.isFinite));
    assert.equal(r.queued,null);
  }
});
test('Midtown has driveable spawn, free steering, no artificial race finish',()=>{
  const r=run(street);
  drive(r,130);assert.ok(r.s>20);
  drive(r,20,-1);assert.ok(r.angle<street.at(0).angle);
  r.s=street.length+1;drive(r,1);assert.equal(r.phase,'running');
  assert.equal(r.samples.length,1);
});
test('gamepad dead zone and analog triggers',()=>{
  assert.equal(R.controls({axes:[.08]}).turn,0);
  const buttons=[];buttons[7]={value:.65};
  const a=R.controls({axes:[-.6],buttons});
  assert.equal(a.gas,.65);assert.ok(a.turn<0&&a.turn>-.6);
  assert.equal(R.controls(null).gas,0);
});
test('building contact stops motion and allows reverse',()=>{
  const path=P.course([{x:0,z:0},{x:60,z:0}]);
  const r=run(path,{scene:{radiusM:250},nodes:[],buildings:[{points:[{x:10,z:-30},{x:10,z:30}]}]});
  drive(r,180);assert.ok(r.hit>r.ticks&&r.x<10&&r.x>7);
  drive(r,120,0,0,1);assert.ok(r.v<0&&r.x<2);
});
test('beacons can be visited out of order and only once',()=>{
  const r=run();assert.ok(r.marks.length>4);
  const m=r.marks.at(-1);r.x=m.x;r.z=m.z;
  drive(r,10);assert.equal(r.found,1);assert.equal(r.marks[0].found,false);
  assert.equal(r.blocked(0,320),true);
});
test('stream prioritizes current position away from course',()=>{
  const r=run(street);r.x=-650;r.z=-650;
  const pages=W.index({roads:[{points:[{x:-650,z:-650},{x:-620,z:-650}]}],buildings:[]});
  const stream=W.stream(pages,data=>data,()=>{});
  assert.equal(stream.step(street,r).buffers.length,1);
});

test('seven deterministic pilots only emit normalized controls',()=>{
  const pilots=require(dir+'pilots');
  assert.equal(pilots.profiles.length,7);
  for(let i=0;i<7;i++){
    const r=run(i>=5?boat:street),g=r.boat?null:city;
    const drive=pilots.create(i,undefined,undefined,g),same=pilots.create(i,undefined,undefined,g);
    for(let j=0;j<360;j++){
      const o=pilots.observe(r),a=drive(o);
      assert.deepEqual(a,same(o));
      assert.ok(Math.abs(a.turn)<=1&&[0,1].includes(a.gas)&&[0,1].includes(a.brake));
      R.step(r,a);
    }
    assert.ok(r.s>1);
  }
});
test('power slide retains speed and recovers grip with bounded tire history',()=>{
  const r=run(street);r.blocked=()=>false;
  drive(r,130);
  for(let i=0;i<40;i++)R.step(r,{turn:1,gas:1,slide:true,brake:0});
  assert.ok(r.drifting&&r.v>10&&Math.abs(r.slip)>.14);
  drive(r,120);
  assert.ok(Math.abs(r.slip)<.01&&r.trail.length<=60);
  assert.ok(W.dynamic(street,r).every(Number.isFinite));
});
test('orbit rotates the camera independently of vehicle motion',()=>{
  const r=run();const h=r.angle;
  const a=W.camera(boat,r,960,540);
  r.orbit=Math.PI;
  const b=W.camera(boat,r,960,540);
  assert.ok(Math.hypot(a.eye[0]-b.eye[0],a.eye[2]-b.eye[2])>23);
  r.view=2;assert.equal(W.camera(boat,r,960,540).eye[1],16);
  assert.equal(r.angle,h);
});
