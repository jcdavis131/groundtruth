// Node 24. Exercise the real UI timing and camera selection with simulated
// WebGL and image events. Validate all pages against the inspected render.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const root=new URL('../public/practice/hudson-street/',import.meta.url);
const read=file=>readFileSync(new URL(file,root));
const hashes=[
  "0b47414079fa9df77f6277ad65b15ba5af6253b292049d30dd06fed375e6191a",
  "0c5e2d15763a07e5da4b6055dfb67353a09fb46678196728dcf7dccdf0cc2b15",
  "622a68974585b3222c19bc3f84d248b0dfb1a0dbc8e1e6907db00e5939bbcff8",
  "a290d4af3410a47beff2bcccdf3a202e84b5d5b581ce9fd1fc534ff91bcb9d3a",
  "4623f073bdd8292777b73e65330e945d2421a6c0f16a476d577678936af26393",
  "a9b39ab426402b0071bd0ce1d3159d22c8eccd0df14b548c41bfa5b502884952",
  "ff429b13e7e542dd15fd61da170d3a566e3ae5bc8f26b0076ed8959bdfc5b672",
  "d89f664866b74c6910c5c0179e2ace998180cac94f72fe4cd8dadc1d532cb2a0",
  "43e807a0739285cd5c893a958e2a4fdceae8c1d4e72794dddd310514fb6c316e",
  "3097e52d3942a47e25a4f0862f8b0d22208b68664cbd8861c0020ac83223827c",
  "e8278b1bad3e1544460981a5c7edefceb42d8f56a18b86f68fff99b2da153ff4",
  "2cd975cc3e07e572b901d3d0d234d51802f9fba4d8b2f91021a585e2d1b511c8",
  "3f9e66bd1452b6bbb9ab17f73d700dd22b42232005955bc8e6b8bc2f705e00c7",
  "6495c49458242dfd579aa9f7586574a9fa38939e1847e73bd320f6dc8e5c9ade",
  "d285fae2ed4a45c470847ba20a64d4896b1dd9d0832c0fe44e2793f10c42a77f"
];
const noop=()=>{},ui={},seen=new Set(),loads=[];
let frames=0,next=null,now=0,missing=false;
const ctx={drawImage(img,x,y,w,h){
  const i=img.page*20+Math.floor(y/288)*4+Math.floor(x/512);
  assert.ok(x>=0&&x+w<=2048&&y>=0&&y+h<=1440&&i<297);
  seen.add(i);
}};
const gl=new Proxy({getShaderParameter:()=>true,getProgramParameter:()=>true,
  drawArraysInstanced:()=>frames++},{get:(o,k)=>k in o?o[k]:noop});
const element=id=>ui[id]??={disabled:true,hidden:false,clientWidth:1024,
  addEventListener:noop,setAttribute:noop,setPointerCapture:noop,getContext:kind=>kind==='2d'?ctx:gl};
gl.canvas=element('street');
Object.assign(globalThis,{
  document:{getElementById:element,addEventListener:noop},window:{addEventListener:noop},
  requestAnimationFrame:f=>{assert.equal(next,null);next=f},
  fetch:async file=>new Response(read(file)),
  Image:class {
    set src(url){
      const i=this.page=Number(url.match(/path-(\d+)\.webp$/)[1]);
      const bytes=read(url);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),hashes[i]);
      loads.push(i);
      if(missing){this.onerror();return}
      this.naturalWidth=2048;this.naturalHeight=1440;this.onload();
    }
    removeAttribute(){}
  }
});
function frame(){
  const f=next;next=null;
  assert.ok(f);f(now+=62.5);
}
await import('data:text/javascript;base64,'+read('street.js').toString('base64'));
await new Promise(resolve=>setImmediate(resolve));
frame();
assert.equal(ui.view.textContent,'Held out · 4085');
assert.equal(loads.length,0);
ui.home.onclick();frame();
ui.play.onclick();
for(let i=0;next&&i<320;i++)frame();
assert.equal(ui.view.textContent,'View · 4100');
assert.equal(frames,3);
assert.equal(seen.size,297);
assert.deepEqual(loads,hashes.map((_,i)=>i));
ui.play.onclick();frame();frame();ui.play.onclick();frame();
assert.equal(ui.play.textContent,'Play');assert.equal(ui.preview.hidden,true);
ui.position.value='24';ui.position.oninput();frame();ui.position.onchange();frame();
assert.equal(ui.view.textContent,'Held out · 4086');
missing=true;
ui.position.value='10';ui.position.oninput();frame();ui.position.onchange();frame();
assert.equal(ui.view.textContent,'View · 4071');
ui.play.onclick();frame();assert.equal(ui.play.textContent,'Play');
assert.equal(ui.controls.disabled,false);
console.log('297 previews, 15 verified pages, one full render on settle, pause, scrub and missing page passed');
