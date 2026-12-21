// WebGL2. We use the same pinhole lens and positive forward depth for meshes
// and projected Gaussians. Drawing a clip cannot change depth or game state.
function makePracticeRenderer(canvas,graph,path){
  'use strict';
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false});
  if(!gl||gl.isContextLost())throw Error('WebGL 2 unavailable');
  const vs=`#version 300 es
    precision highp float;
    precision highp int;
    layout(location=0) in vec3 pos;
    layout(location=1) in vec3 tint;
    layout(location=2) in vec3 meta;
    layout(location=3) in float opacity;
    uniform vec3 eye,right,up,forward;
    uniform vec2 size,depth;
    uniform float focal;
    uniform int pass;
    out vec4 color;
    out vec3 uv;
    out vec3 rel;
    layout(location=4) in vec2 corner;
    void main(){
      color=vec4(tint/255.,1.);uv=meta;rel=pos-eye;
      if(pass==0){
        vec2 xy=corner;
        gl_Position=vec4(xy,1.,1.);
        rel=forward*focal+.5*(right*xy.x*size.x+up*xy.y*size.y);
      }else if(pass==1){
        float z=dot(rel,forward);
        gl_Position=vec4(vec2(dot(rel,right),dot(rel,up))*2.*focal/size,z*depth.x-depth.y,z);
      }else{
        vec2 q=corner*3.;
        float c=cos(meta.z),s=sin(meta.z);
        vec2 pixel=pos.xy+mat2(c,s,-s,c)*(q*meta.xy);
        gl_Position=vec4((pixel*2./size-1.)*vec2(1.,-1.)*pos.z,pos.z*depth.x-depth.y,pos.z);
        uv=vec3(q,0.);color.a=opacity;
      }
    }`;
  const fs=`#version 300 es
    precision highp float;
    precision highp int;
    uniform vec3 eye;
    uniform int pass;
    uniform float seconds;
    uniform bool boat;
    in vec4 color;
    in vec3 uv,rel;
    out vec4 outColor;
    const vec3 haze=vec3(.96,.68,.51);
    float noise(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711,.00583))));}
    vec3 landscape(vec3 ray){
      float y=ray.y;
      vec3 sun=normalize(vec3(-.73,.13,-.69));
      float d=distance(sun,ray);
      float az=atan(ray.z,ray.x);
      float hills=.025+.013*sin(az*14.)+.011*sin(az*31.)+.004*sin(az*73.);
      if(y>hills){
        vec3 sky=mix(haze,vec3(.10,.24,.44),smoothstep(-.13,.55,y));
        return sky+vec3(1.,.59,.23)*(.2/(.2+d*d*18.)+1.-smoothstep(.052,.054,d));
      }
      if(y>-.001)return mix(vec3(.35,.42,.51),haze,.42+.12*sin(az*14.));
      vec2 p=eye.xz+ray.xz*(-eye.y-.08)/y;
      float dist=distance(p,eye.xz);
      vec3 ground;
      if(boat){
        float swell=sin(dot(p,vec2(.3,.51))+seconds*.85)+sin(p.x*.61-seconds);
        float wave=sin(p.y*4.+swell*2.+seconds*2.)+sin(2.*p.x+p.y*3.-seconds+swell);
        wave*=1.-smoothstep(45.,185.,dist);
        float glint=smoothstep(.92,1.,dot(ray.xz,sun.xz));
        ground=mix(vec3(.018,.22,.29),vec3(.07,.48,.54),.54+wave*.21);
        ground+=vec3(.94,.62,.4)*glint*max(0.,wave+.25)*.64;
        ground+=vec3(.24,.34,.37)*smoothstep(1.7,2.,wave);
        ground=mix(ground,vec3(.54,.56,.64),.48*pow(1.-abs(y),5.));
      }else{
        vec2 grid=abs(fract(p*.5)-.5);
        ground=vec3(.19,.255,.295)+.025*noise(floor(p*4.))-.03*step(.475,max(grid.x,grid.y));
      }
      return mix(ground,haze,.83*smoothstep(55.,355.,dist));
    }
    void main(){
      if(pass==0){outColor=vec4(landscape(normalize(rel)),1.);return;}
      if(pass==2){
        float r=dot(uv.xy,uv.xy);
        if(r>9.)discard;
        outColor=vec4(color.rgb,color.a*exp(-.5*r));return;
      }
      vec3 rgb=color.rgb;
      float dist=length(rel);
      if(uv.z>1.5){
        // Vary lit windows per facade. Fade fine detail before it aliases.
        vec2 w=uv.xy/vec2(1.9,3.4);
        vec2 f=abs(fract(w)-.5);
        float lit=noise(floor(w)+floor((eye.xz+rel.xz)*.035));
        vec3 glass=lit>.76?vec3(.98,.71,.43):mix(vec3(.06,.13,.22),vec3(.29,.48,.57),lit);
        float pane=(1.-smoothstep(.31,.38,f.x))*(1.-smoothstep(.25,.30,f.y));
        rgb=mix(rgb,glass,pane*(1.-smoothstep(125.,340.,dist)));
        rgb*=.65+.5*smoothstep(0.,28.,uv.y);
        if(dist<4.)discard;
      }else if(uv.z>.5){
        float r=abs(uv.x-.5);
        rgb+=.04*noise(floor((eye.xz+rel.xz)*8.));
        if(r>.483)rgb=vec3(.75,.71,.60);
        if(r<.012&&mod(uv.y,6.)<2.7)rgb=vec3(.91,.66,.32);
      }
      outColor=vec4(mix(rgb,haze,smoothstep(20.,355.,dist)),1.);
    }`;
  const program=gl.createProgram();
  function shader(type,source){
    const obj=gl.createShader(type);
    gl.shaderSource(obj,source);gl.compileShader(obj);
    gl.attachShader(program,obj);gl.deleteShader(obj);
  }
  shader(gl.VERTEX_SHADER,vs);shader(gl.FRAGMENT_SHADER,fs);
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
    const msg=gl.getProgramInfoLog(program);gl.deleteProgram(program);
    throw Error('Shader link failed '+msg);
  }
  gl.useProgram(program);
  const u=Object.fromEntries('eye right up forward size depth focal pass seconds boat'.split(' ').map(k=>[k,gl.getUniformLocation(program,k)]));
  gl.uniform1i(u.boat,path.boat?1:0);
  const shapes=gl.createBuffer(),effects=gl.createBuffer();
  const corners=gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER,corners);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,1,1,1,1,-1,1,-1,-1]),gl.STATIC_DRAW);
  gl.vertexAttribPointer(4,2,gl.FLOAT,false,8,0);
  const stream=PracticeWorld.stream(PracticeWorld.index(graph),data=>{
    const id=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,id);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
    return {id,count:data.length/PracticeWorld.STRIDE};
  },b=>gl.deleteBuffer(b.id));
  function bind(buffer,instances){
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    for(let i=0;i<4;i++){
      gl.vertexAttribDivisor(i,instances?1:0);
      if(!instances&&i===3){gl.disableVertexAttribArray(i);continue}
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i,i===3?1:3,gl.FLOAT,false,instances?40:36,i*12);
    }
  }
  function splats(projected,w,h){
    // Limit fragment work as well as record count. Prefer near details under load.
    const batch=[];
    let left=w*h*4;
    for(let i=projected.length-1;i>=0;i--){
      const p=projected[i],area=36*p.rx*p.ry;
      if(area>left||Math.max(p.rx,p.ry)>2*Math.max(w,h))continue;
      batch.push(p);left-=area;
    }
    if(!batch.length)return 0;
    const data=new Float32Array(batch.length*10);
    batch.reverse().forEach(({x,y,z,rx,ry,angle,color,alpha},i)=>data.set([x,y,z,...color,rx,ry,angle,alpha],10*i));
    gl.enableVertexAttribArray(4);
    bind(effects,true);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STREAM_DRAW);
    gl.uniform1i(u.pass,2);gl.depthMask(false);gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLES,0,6,batch.length);
    gl.disable(gl.BLEND);gl.depthMask(true);
    return batch.length;
  }
  let previous,stats,submitted=0,slow=0,fast=0,budget=920000;
  function tune(now){
    // Measure consecutive submissions only. Do not count paused or idle time.
    const gap=now-submitted;
    submitted=now;
    if(gap<=0||gap>1500)return;
    slow=gap>42?slow+1:0;
    fast=gap<21?fast+1:0;
    if(slow>=3||gap>150){budget=Math.max(115000,Math.floor(budget/2));slow=0}
    if(fast>=100){budget=Math.min(1600000,Math.round(budget*1.25));fast=0}
  }
  function draw(run,clip){
    if(gl.isContextLost())throw Error('Graphics context lost');
    const w=canvas.clientWidth||1,h=canvas.clientHeight||1;
    if(submitted&&stats?.ticks!==run.ticks)tune(performance.now());
    else submitted=0;
    const ratio=Math.min(devicePixelRatio||1,1.65,Math.sqrt(budget/(w*h)));
    const width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio));
    const sec=run.ticks/60;
    // Let ready and finished frames settle, then stop submitting identical work.
    if(stats?.view===run.view&&stats?.orbit===run.orbit&&previous===clip&&stats?.ticks===run.ticks&&!stats.pending&&width===canvas.width&&height===canvas.height)return stats;
    const check=!stats||clip!==previous||width!==canvas.width||height!==canvas.height;
    if(!submitted)submitted=performance.now();
    previous=clip;
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height}
    const cam=PracticeWorld.camera(path,run,width,height),{near,far}=cam;
    const bank=stream.step(path,run);
    gl.viewport(0,0,width,height);
    for(const k of ['eye','right','up','forward'])gl.uniform3fv(u[k],cam[k]);
    gl.uniform2f(u.size,width,height);gl.uniform1f(u.focal,cam.focal);
    gl.uniform2f(u.depth,(far+near)/(far-near),2*far*near/(far-near));
    gl.uniform1f(u.seconds,sec);gl.uniform1i(u.pass,0);
    gl.disable(gl.DEPTH_TEST);gl.clear(gl.DEPTH_BUFFER_BIT);
    for(let i=0;i<4;i++)gl.disableVertexAttribArray(i);
    gl.enableVertexAttribArray(4);
    gl.drawArrays(gl.TRIANGLES,0,6);
    gl.disableVertexAttribArray(4);
    gl.enable(gl.DEPTH_TEST);gl.uniform1i(u.pass,1);
    for(const b of bank.buffers){
      bind(b.id,false);gl.drawArrays(gl.TRIANGLES,0,b.count);
    }
    const data=PracticeWorld.dynamic(path,run);
    bind(shapes,false);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES,0,data.length/PracticeWorld.STRIDE);
    const count=clip?splats(TemporalGS.project(clip,sec%clip.duration,cam),width,height):0;
    if((check||bank.pending||stats?.bytes!==bank.bytes)&&gl.getError()!==gl.NO_ERROR)throw Error('Drawing failed');
    stats={view:run.view,orbit:run.orbit,ticks:run.ticks,pages:bank.buffers.length,bytes:bank.bytes,evictions:bank.evictions,pending:bank.pending,count,width,height};
    return stats;
  }
  function dispose(){
    stream.clear();gl.deleteBuffer(corners);gl.deleteBuffer(shapes);gl.deleteBuffer(effects);
    gl.useProgram(null);gl.deleteProgram(program);
  }
  return {draw,dispose,reduce(){budget=115000}};
}
