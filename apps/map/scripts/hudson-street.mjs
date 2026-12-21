// Run with Node 24. The viewer, camera path and binary must be co-versioned.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const dir=new URL('../public/practice/hudson-street/',import.meta.url);
const text=n=>readFileSync(new URL(n,dir),'utf8');
const {poseAt,depthOrder}=await import('data:text/javascript;base64,'+Buffer.from(text('street.js')).toString('base64'));
const data=readFileSync(new URL('street.splat',dir));
const m=JSON.parse(text('street.json'));
assert.equal(data.length,310416*32);
assert.equal(m.count,310416);
assert.equal(createHash('sha256').update(data).digest('hex'),'16365c7d93e70cca6bd86b72230621fee8e13dc6d78f3bd254c9835255cad1e1');
assert.equal(m.poses.length,38);
assert.deepEqual(m.poses.map(v=>v.id),Array.from({length:40},(_,i)=>4061+i).filter(i=>i!==4082&&i!==4087));
const order=depthOrder(data.buffer.slice(data.byteOffset,data.byteOffset+data.length));
for(let i=0;i<=37*4;i++){
  const p=poseAt(m.poses,i/4);
  assert(p.every(Number.isFinite));
  for(let j=0;j<3;j++)for(let k=0;k<3;k++){
    const dot=[0,1,2].reduce((s,n)=>s+p[j*4+n]*p[k*4+n],0);
    assert(Math.abs(dot-Number(j===k))<1e-5);
  }
  if(i%4)continue;
  assert.deepEqual(p,m.poses[i/4].w2c);
  const rows=order(p),f=new Float32Array(rows.buffer,0,rows.length);
  assert(rows.length>=8 && rows.length<=m.count*8);
  let far=Infinity;
  for(let j=0;j<f.length;j+=8){
    const z=p[8]*f[j]+p[9]*f[j+1]+p[10]*f[j+2]+p[11];
    assert(z>.01&&z<far*1.00007);
    far=z;
  }
}
console.log('Validated 310416 splats, 38 sorts, 149 camera positions.');
