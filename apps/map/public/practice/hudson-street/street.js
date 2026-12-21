// arXivIQ • Hudson static 3DGS inspector. Camera coordinates are right/down/forward.
// The scene and images rendered from it are CC BY-SA 4.0. See sources.txt.
const vs = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 scales;
layout(location=2) in vec4 rgba;
layout(location=3) in vec4 rotation;
uniform mat4 view;
uniform vec4 intr;
uniform vec2 viewport;
out vec4 tint;
out vec2 delta;
flat out vec3 invC;
void main(){
  gl_Position=vec4(2.,2.,2.,1.);
  vec3 p=(view*vec4(position,1.)).xyz;
  if (p.z<=.01 || rgba.a<.00392) return;
  vec2 f=intr.xy/p.z;
  vec2 centre=f*p.xy+intr.zw;
  vec4 q=normalize(rotation*255.-128.);
  float w=q.x,x=q.y,y=q.z,z=q.w;
  mat3 R=mat3(
    1.-2.*(y*y+z*z),2.*(x*y+w*z),2.*(x*z-w*y),
    2.*(x*y-w*z),1.-2.*(x*x+z*z),2.*(y*z+w*x),
    2.*(x*z+w*y),2.*(y*z-w*x),1.-2.*(x*x+y*y));
  mat3 B=mat3(view)*R;
  vec2 a=clamp(p.xy/p.z,-.65*viewport/intr.xy,.65*viewport/intr.xy);
  vec3 u=vec3(f.x,0.,-a.x*f.x)*B*scales;
  vec3 v=vec3(0.,f.y,-a.y*f.y)*B*scales;
  float xx=dot(u,u)+.3,xy=dot(u,v),yy=dot(v,v)+.3;
  vec2 extent=3.2*sqrt(vec2(xx,yy));
  if(any(lessThan(centre+extent,vec2(0.))) || any(greaterThan(centre-extent,viewport)))return;
  invC=vec3(yy,-2.*xy,xx)/max(.0001,xx*yy-xy*xy);
  vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1);
  vec2 pixel=mix(max(centre-extent,vec2(0.)),min(centre+extent,viewport),corner);
  gl_Position=vec4((pixel*2./viewport-1.)*vec2(1.,-1.),0.,1.);
  delta=pixel-centre;
  tint=rgba;
}`;
const fs = `#version 300 es
precision highp float;
in vec4 tint;
in vec2 delta;
flat in vec3 invC;
out vec4 color;
void main(){
  float e=dot(invC,vec3(delta.x*delta.x,delta.x*delta.y,delta.y*delta.y));
  float a=min(.99,tint.a*exp(-.5*max(e,0.)));
  if(a<1./255.) discard;
  color=vec4(tint.rgb,a);
}`;

// Interpolate the camera centre in world space, then re-orthogonalize the
// camera frame. Interpolation is limited to consecutive registered views.
const dot=(u,v)=>u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
const unit=v=>{const len=Math.hypot(...v);return v.map(x=>x/len)};
const origin=m=>[0,1,2].map(j=>-m[j]*m[3]-m[4+j]*m[7]-m[8+j]*m[11]);
export function poseAt(poses,value){
  const i=Math.max(0,Math.min(poses.length-1,value)),lo=Math.floor(i),a=poses[lo].w2c,t=i-lo;
  if(!t)return a;
  const b=poses[lo+1].w2c;
  const mix=(u,v)=>u.map((x,j)=>x+t*(v[j]-x));
  const p=mix(origin(a),origin(b)),c=mix(a,b),x=unit(c.slice(0,3)),y0=c.slice(4,7);
  const y=unit(y0.map((v,j)=>v-x[j]*dot(x,y0)));
  const z=[x[1]*y[2]-x[2]*y[1],x[2]*y[0]-x[0]*y[2],x[0]*y[1]-x[1]*y[0]];
  return [...x,-dot(p,x),...y,-dot(p,y),...z,-dot(p,z),0,0,0,1];
}

// Two stable counting passes on the high bits of positive float depth.
// Reuse scratch memory across frames. No sorting or uploading while idle.
export function depthOrder(buffer){
  const xyz=new Float32Array(buffer),src=new Uint32Array(buffer);
  const n=buffer.byteLength/32,d=new Float32Array(n),key=new Uint32Array(d.buffer);
  const hist=new Uint32Array(2048),one=new Uint32Array(n),two=new Uint32Array(n);
  const sorted=new Uint32Array(src.length);
  return m=>{
    let count=0;
    for(let i=0;i<n;i++){
      const k=i*8;
      const z=m[8]*xyz[k]+m[9]*xyz[k+1]+m[10]*xyz[k+2]+m[11];
      if(z>.01){d[i]=z;one[count++]=i}
    }
    function pass(from,to,shift){
      hist.fill(0);
      for(let i=0;i<count;i++)hist[key[from[i]]>>>shift&2047]++;
      let p=0;
      for(let k=2047;k>=0;k--){const size=hist[k];hist[k]=p;p+=size}
      for(let i=0;i<count;i++){const id=from[i];to[hist[key[id]>>>shift&2047]++]=id}
    }
    pass(one,two,9);pass(two,one,20);
    for(let i=0;i<count;i++){
      const a=i*8,b=one[i]*8;
      for(let j=0;j<8;j++)sorted[a+j]=src[b+j];
    }
    return sorted.subarray(0,count*8);
  };
}
function renderer(gl,data,meta){
  const p=gl.createProgram();
  for(const [kind,code] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
    const s=gl.createShader(kind);gl.shaderSource(s,code);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error('Shader unavailable');
    gl.attachShader(p,s);gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error('Program unavailable');
  gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,data.byteLength,gl.DYNAMIC_DRAW);
  for(let i=0;i<4;i++){
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i,i<2?3:4,i<2?gl.FLOAT:gl.UNSIGNED_BYTE,i>=2,32,[0,12,24,28][i]);
    gl.vertexAttribDivisor(i,1);
  }
  gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0,0,0,1);
  const loc=name=>gl.getUniformLocation(p,name),view=loc('view'),vp=loc('viewport'),intr=loc('intr');
  const order=depthOrder(data),transposed=new Float32Array(16);
  return (matrix,zoom)=>{
    for(let j=0;j<16;j++)transposed[(j%4)*4+(j>>2)]=matrix[j];
    const w=gl.canvas.width,h=gl.canvas.height,k=w/meta.width;
    gl.viewport(0,0,w,h);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix4fv(view,false,transposed);
    gl.uniform4f(intr,k*meta.fx*zoom,k*meta.fy*zoom,k*meta.cx,k*meta.cy);
    gl.uniform2f(vp,w,h);
    const rows=order(matrix);
    if(!rows.length)throw Error('Missing geometry');
    gl.bufferSubData(gl.ARRAY_BUFFER,0,rows);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,rows.length/8);
  };
}
async function start(){
  const $=s=>document.getElementById(s),canvas=$('street'),slider=$('position');
  const play=$('play'),badge=$('view'),state=$('state'),zoom=$('zoom');
  let running=false,failed=false,queued=false,last=0;
  const stop=()=>{running=false;play.textContent='Play';last=0};
  function fail(){
    failed=true;stop();$('preview').hidden=true;$('controls').disabled=true;state.hidden=false;
    state.textContent='Street view could not load. Please check WebGL 2 and reload, or return to the waterfront.';
    $('reload').hidden=false;
  }
  $('reload').onclick=()=>location.reload();
  canvas.addEventListener('webglcontextlost',fail);
  try{
    const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false});
    if(!gl)throw Error('WebGL required');
    const [m,data]=await Promise.all(['street.json','street.splat'].map(async (file,i)=>{
      const response=await fetch(file);
      if(!response.ok)throw Error('Asset missing');
      return i?response.arrayBuffer():response.json();
    }));
    if(m.count!==310416||data.byteLength!==32*m.count||m.poses.length!==38||
      !m.poses.every(p=>p.w2c.length===16&&p.w2c.every(Number.isFinite)))throw Error('Invalid capture');
    const draw=renderer(gl,data,m);
    const max=m.poses.length-1;
    let value=m.poses.findIndex(p=>p.id===4085),magnify=1,pointer=null;
    slider.max=String(max);
    function schedule(){if(!queued&&!failed){queued=true;requestAnimationFrame(frame)}}
    // 297 true renders of this model along the same interpolated path.
    // Two sheets only. A slow GPU receives one full draw on settle, never
    // a queue of 310k-splat draws during a drag or playback.
    const sheet=$('preview'),ctx=sheet.getContext('2d'),pages=new Map();
    let drag=false,quiet=0,shown=-1,shownZoom=0;
    function acquire(id){
      if(pages.has(id)){
        const hit=pages.get(id);pages.delete(id);pages.set(id,hit);return hit;
      }
      while(pages.size>=2){
        const victim=pages.keys().next().value;
        const old=pages.get(victim);
        if(old.pending){old.image.onload=old.image.onerror=null;old.image.removeAttribute('src')}
        pages.delete(victim);
      }
      const image=new Image(),item={image,pending:true,ok:false};
      pages.set(id,item);
      image.onload=image.onerror=()=>{
        item.pending=false;item.ok=image.naturalWidth===2048&&image.naturalHeight===1440;
        if(running||drag)schedule();
      };
      image.src='./path-'+id+'.webp';
      return item;
    }
    function label(v,prefix=''){
      slider.value=String(v);
      const a=m.poses[Math.floor(v)].id,b=m.poses[Math.ceil(v)].id;
      const tag=a!==b?'Between '+a+' and '+b:([4085,4086].includes(a)?'Held out · ':'View · ')+a;
      badge.textContent=prefix+tag;slider.setAttribute('aria-valuetext',tag);
    }
    function frame(now){
      queued=false;
      if(failed||document.hidden)return;
      if(running||drag){
        const next=running&&last?Math.min(max,value+Math.min(110,now-last)*.002):value;
        const idx=Math.round(next*8),id=Math.floor(idx/20),local=idx%20;
        const page=acquire(id);
        if(page.pending){last=0;badge.textContent='Loading path preview…';return}
        if(!page.ok||!ctx){
          stop();
          if(drag){badge.textContent='Release to render';return}
        }else{
          value=next;
          if(shown!==idx||shownZoom!==magnify){
            const w=512/magnify,h=288/magnify;
            ctx.drawImage(page.image,(local%4)*512+(512-w)/2,Math.floor(local/4)*288+(288-h)/2,w,h,0,0,512,288);
            sheet.hidden=false;shown=idx;shownZoom=magnify;
          }
          if(!drag)label(idx/8,'Preview · ');
          else badge.textContent='Path preview';
          if(running&&value<max){
            if(id<14&&local>=8)acquire(id+1);
            last=now;schedule();return;
          }
          if(drag)return;
          stop();
        }
      }
      const width=Math.max(320,Math.min(1024,Math.round(canvas.clientWidth*(window.devicePixelRatio||1))));
      if(canvas.width!==width){canvas.width=width;canvas.height=Math.round(width*9/16)}
      try{draw(poseAt(m.poses,value),magnify)}catch{fail();return}
      sheet.hidden=true;shown=-1;label(value);
      state.hidden=true;$('controls').disabled=false;
    }
    function settle(){
      clearTimeout(quiet);drag=false;pointer=null;stop();schedule();
    }
    function seek(v,preview=false){
      stop();clearTimeout(quiet);drag=preview;
      value=Math.max(0,Math.min(max,v));slider.value=String(value);
      if(preview&&!pointer)quiet=setTimeout(settle,180);
      schedule();
    }
    play.onclick=()=>{
      if(running){settle();return}
      clearTimeout(quiet);drag=false;pointer=null;
      if(value>=max)value=0;
      running=true;play.textContent='Pause';schedule();
    };
    $('prev').onclick=()=>seek(Math.ceil(value)-1);
    $('next').onclick=()=>seek(Math.floor(value)+1);
    $('home').onclick=()=>seek(0);
    for(const n of [4085,4086])$('test'+n).onclick=()=>seek(m.poses.findIndex(p=>p.id===n));
    slider.oninput=()=>seek(Number(slider.value),true);
    slider.onchange=()=>{if(drag)settle()};
    zoom.onclick=()=>{magnify=magnify===1?1.5:1;zoom.textContent=magnify+'×';schedule()};
    canvas.onpointerdown=e=>{if(!e.isPrimary)return;stop();clearTimeout(quiet);canvas.setPointerCapture(e.pointerId);pointer=[e.clientX,value]};
    canvas.onpointermove=e=>{if(pointer&&e.isPrimary)seek(pointer[1]+(e.clientX-pointer[0])*max/canvas.clientWidth,true)};
    canvas.onlostpointercapture=settle;
    window.addEventListener('resize',schedule);
    document.addEventListener('visibilitychange',settle);
    schedule();
  }catch{fail()}
}
if(typeof document!=='undefined')start();
