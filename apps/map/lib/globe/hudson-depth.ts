// East/up/south in metres. One RGB observation per surface sample.
// Photo + elevation splats, not a trained multi-camera radiance field.
export type Bounds = { x:number; z:number; width:number; height:number };
type Point = {x:number;z:number};
const pitch = .84, sn = Math.sin(pitch), cs = Math.cos(pitch);
const yaw = .59, east = Math.sin(yaw), north = Math.cos(yaw);
export function harborCamera(target:Point, w:number, h:number, span:number) {
  const distance=span*.94, focal=Math.max(w*.69,h*.89);
  const eyeX=target.x-distance*cs*east, eyeZ=target.z+distance*cs*north;
  const eyeY=distance*sn;
  const u = w*.5, v=h*.61;
  function project(x:number,z:number,y=0) {
    const a=x-eyeX,b=z-eyeZ,r=a*north+b*east,q=a*east-b*north;
    const up=q*sn+(y-eyeY)*cs, d=q*cs-(y-eyeY)*sn;
    const clipped=Math.max(8,d), k=focal/clipped;
    return {x:u+r*k,z:v-up*k,k,d,
      // Jacobian of the same pinhole projection used for the splats.
      xx:k*(north-r*cs*east/clipped),xz:k*(east+r*cs*north/clipped),
      zx:-k*east*(sn-up*cs/clipped),zz:k*north*(sn-up*cs/clipped)};
  }
  return {project,eyeX,eyeY,eyeZ,focal,u,v,targetX:target.x,targetZ:target.z};
}

// Emit world-fixed anisotropic kernels. Pack by depth slabs so that
// back-to-front order never depends on the moving camera's translation.
// One metre footprint, thin roof sheets and vertically extended edge samples.
export function makeCloud(box:Bounds, rgba:Uint8ClampedArray,w:number,h:number) {
  const stepX=box.width/w,stepZ=box.height/h;
  const buckets=new Map<number,number[]>();
  let points=0;
  for(let j=1;j<h-1;j++) for(let i=1,p=4*(j*w+1);i<w-1;i++,p+=4){
    const top=rgba[p+3] < 128 ? 0 : rgba[p];
    if(top<2) continue;
    const x=(i+.5)*stepX,z=(j+.5)*stepZ;
    const depth=(x*east-z*north)*cs;
    const side=Math.floor((x*north+z*east)/64);
    const bucket=(y:number)=>{
      const id=Math.floor((depth-y*sn)/4)*64 + side;
      let b=buckets.get(id);
      if(!b){ b=[]; buckets.set(id,b); }
      return b;
    };
    bucket(top).push(x,top,z,.19); points++;
    // The image doesn't observe facade colors. Infer sides facing this camera only.
    const low=Math.min(rgba[p-1]<128?0:rgba[p-4],rgba[p+4*w+3]<128?0:rgba[p+4*w]);
    // Outside a known footprint, suppress canopy walls and keep strong pier edges.
    const pierEdge=top>=9 && x/box.width+(z/box.height-.5)*.385<.67 && top>=low+6;
    if((rgba[p+2]!==255 || pierEdge) && top>low+2){
      const n=Math.min(30,Math.ceil((top-low)/2.3)), dy=(top-low)/n;
      for(let k=0;k<n;k++){
        const y=low+(k+.5)*dy;
        bucket(y).push(x,y,z,dy*.72); points++;
      }
    }
    if(points>950000) throw Error("Hudson point budget exceeded");
  }
  const cloud=new Float32Array(points*4), ranges=[];
  let offset=0;
  for(const [id,b] of Array.from(buckets).sort((a,b)=>b[0]-a[0])) {
    const slab=Math.floor(id/64);
    ranges.push({start:offset/4, end:(offset+b.length)/4, depth:slab*4, side:(id-slab*64)*64});
    cloud.set(b,offset);offset+=b.length;
  }
  return {cloud,ranges};
}

// Nine public z20 patches, each one seventh of the mosaic across and one
// fifth down. The z18 photograph stays bound on texture unit zero.
// Four RGBA8 mip chains occupy at most 85.4 MiB, excluding driver overhead.
const detailUnits = [1,2,3,4];
type Tile = {i:number; j:number; key:string};
type Resident = Tile & {texture:WebGLTexture; unit:number; loaded:number; used:number};
export function streamDetail(gl:WebGL2RenderingContext, box:Bounds) {
  const tiles:Tile[]=[];
  for(let j=2;j<=4;j++) for(let i=3;i<=5;i++) tiles.push({i,j,key:i+"-"+j});
  const pending=new Map<string,AbortController>(), retry=new Map<string,number>();
  const cache=new Map<string,Resident>();
  let wanted=new Set<string>(), closed=false, frame=0;
  let prev:{x:number;z:number;t:number}|undefined, vx=0, vz=0;
  const tw=box.width/7, th=box.height/5;

  async function load(tile:Tile) {
    const {key}=tile, request=new AbortController();
    pending.set(key,request);
    let expired=false;
    const timer=setTimeout(()=>{expired=true;request.abort();},10000);
    let image:ImageBitmap|undefined, texture:WebGLTexture|null=null;
    try {
      const response=await fetch("/practice/detail/"+key+".webp",{signal:request.signal,mode:"same-origin"});
      if(!response.ok || Number(response.headers?.get("content-length"))>8388608) throw Error("Missing detail");
      const blob=await response.blob();
      if(blob.size>8388608) throw Error("Oversize detail");
      if(closed || !wanted.has(key)) return;
      image=await createImageBitmap(blob);
      if(closed || gl.isContextLost() || !wanted.has(key)) return;
      if(request.signal.aborted || image.width!==2048 || image.height!==2048) throw Error("Invalid detail");
      let unit=detailUnits.find(n=>![...cache.values()].some(v=>v.unit===n));
      if(unit===undefined) {
        // Only recycle a patch outside the current and predicted working set.
        const victim=[...cache.values()].filter(v=>!wanted.has(v.key)).sort((a,b)=>a.used-b.used)[0];
        if(!victim)return;
        unit=victim.unit;cache.delete(victim.key);gl.deleteTexture(victim.texture);
      }
      texture=gl.createTexture();
      if(!texture) throw Error("Detail texture unavailable");
      gl.activeTexture(gl.TEXTURE0+unit);
      gl.bindTexture(gl.TEXTURE_2D,texture);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      gl.generateMipmap(gl.TEXTURE_2D);
      if(gl.getError()!==gl.NO_ERROR) throw Error("Detail upload failed");
      cache.set(key,{...tile,texture,unit,loaded:performance.now(),used:frame});
      texture=null;
    } catch {
      // A missing tile is never fatal and must not turn into a per-frame retry.
      if(!closed && wanted.has(key) && (expired || !request.signal.aborted))retry.set(key,performance.now()+30000);
    } finally {
      clearTimeout(timer);pending.delete(key);image?.close();
      if(!closed) {
        if(texture)gl.deleteTexture(texture);
        gl.activeTexture(gl.TEXTURE0);
      }
    }
  }

  function update(targetX:number,targetZ:number,t:number) {
    if(closed) return;
    frame++;
    const x=targetX-box.x,z=targetZ-box.z, now=performance.now();
    // Simulation time freezes with the game. Reject discontinuities on a
    // handoff or restart rather than predicting a trip across the district.
    const dt=prev?t-prev.t:0;
    if(prev && dt>0 && dt<=.5 && Math.hypot(x-prev.x,z-prev.z)<=80*dt) {
      const a=1-Math.exp(-dt*6);
      vx+=a*((x-prev.x)/dt-vx); vz+=a*((z-prev.z)/dt-vz);
    } else if(!prev || dt!==0 || x!==prev.x || z!==prev.z) vx=vz=0;
    prev={x,z,t};
    const horizon=Math.min(2,100/Math.max(1,Math.hypot(vx,vz)));
    const px=x+vx*horizon, pz=z+vz*horizon;
    const ranked=tiles.map(tile=>{
      const dx=(tile.i+.5)*tw, dz=(tile.j+.5)*th;
      const contains=(a:number,b:number)=>Math.floor(a/tw)===tile.i && Math.floor(b/th)===tile.j;
      const bias=cache.has(tile.key)||pending.has(tile.key)?18:0;
      const score=contains(x,z)?-1000:contains(px,pz)?-999:
        Math.hypot(dx-(x+px)/2,dz-(z+pz)/2)-bias;
      return {tile,score};
    }).filter(v=>v.score<310).sort((a,b)=>a.score-b.score).slice(0,detailUnits.length);
    wanted=new Set(ranked.map(v=>v.tile.key));
    for(const [key,req] of pending)if(!wanted.has(key))req.abort();
    for(const {tile} of ranked){
      const r=cache.get(tile.key);
      if(r)r.used=frame;
      else if(pending.size<2 && !pending.has(tile.key) && now>=(retry.get(tile.key)??0)) void load(tile);
    }
  }
  function dispose(){
    closed=true;
    for(const req of pending.values())req.abort();
    for(const r of cache.values())gl.deleteTexture(r.texture);
    cache.clear();
  }
  return {update,dispose,cache};
}

const common = `#version 300 es
precision highp float;
uniform sampler2D photo;
uniform sampler2D patch1,patch2,patch3,patch4;
uniform vec3 cell1,cell2,cell3,cell4;
// Blend against the full mosaic on every patch edge, including unloaded neighbors.
vec3 detail(vec2 uv, vec3 base, float lod) {
  vec2 grid=uv*vec2(7.,5.);
  vec2 id=floor(grid), q=fract(grid);
  float edge=min(min(q.x,q.y),min(1.-q.x,1.-q.y));
  float border=smoothstep(0.,.012,edge);
  if(all(equal(id,cell1.xy)))return mix(base,textureLod(patch1,q,lod).rgb,border*cell1.z);
  if(all(equal(id,cell2.xy)))return mix(base,textureLod(patch2,q,lod).rgb,border*cell2.z);
  if(all(equal(id,cell3.xy)))return mix(base,textureLod(patch3,q,lod).rgb,border*cell3.z);
  if(all(equal(id,cell4.xy)))return mix(base,textureLod(patch4,q,lod).rgb,border*cell4.z);
  return base;
}
uniform vec3 eye;
uniform vec4 axes;
uniform vec2 sizeM, viewport, centre;
uniform float focal, clockS;
#define E axes.x
#define N axes.y
#define S axes.z
#define C axes.w
// Fade the photograph and its 3D samples together at the real data boundary.
vec3 coverage(vec3 rgb, vec2 uv, float d) {
  float edge=min(min(uv.x,uv.y),min(1.-uv.x,1.-uv.y));
  float mist=max(1.-smoothstep(0.,.035,edge),smoothstep(380.,1300.,d)*.55);
  return mix(rgb,vec3(.47,.62,.70),mist);
}
vec3 grade(vec3 rgb) {
  float l=dot(rgb,vec3(.26,.63,.11));
  return clamp(mix(vec3(l),rgb,1.14)*1.09-.035+vec3(.012,.008,0.),0.,1.);
}
`;
const groundVS = `#version 300 es
void main(){
  gl_Position=vec4(gl_VertexID==1 ? 3. : -1.,gl_VertexID==2 ? 3. : -1.,0.,1.);
}`;
const groundFS = common+`
out vec4 result;
void main() {
  vec2 ray=(gl_FragCoord.xy-centre)/focal;
  float d=eye.y/max(.04,S-ray.y*C);
  vec2 pos=eye.xz+d*(vec2(E,-N)*(C+ray.y*S)+vec2(N,E)*ray.x);
  vec2 uv=pos/sizeM;
  vec2 texel=uv*vec2(14336.,10240.);
  float lod=log2(max(1.,max(length(dFdx(texel)),length(dFdy(texel)))));
  vec3 rgb=grade(detail(uv,texture(photo,uv).rgb,lod));
  // Restrict moving glints to neutral, low-contrast river pixels west of the piers.
  float flatness=abs(rgb.r-rgb.b)+abs(rgb.g-rgb.b);
  float water=(1.-smoothstep(.052,.138,flatness))*(1.-smoothstep(.668,.685,uv.x-(.5-uv.y)*.385))
        *smoothstep(.26,.34,rgb.g)*(1.-smoothstep(.52,.64,rgb.g));
  float chop=sin(dot(pos,vec2(.68,.32))+clockS*.6)+sin(dot(pos,vec2(-.22,.54))-clockS*.82);
  float wave=sin(dot(pos,vec2(.36,1.12))+clockS*1.4+2.4*chop+sin(pos.x*.29-clockS*.32));
  float swell=sin(dot(pos,vec2(.17,-.7))+clockS+sin(pos.y*.27+clockS*.3)+1.8*chop);
  float ripple=wave*swell*(.8+.2*sin(pos.x*2.1+pos.y*3.8+clockS));
  vec3 river=rgb*vec3(.38,.74,.89)+vec3(.01,.036,.058)+.025*ripple
      +vec3(.21,.25,.28)*smoothstep(.83,1.,ripple)*clamp(180./d,0.,1.);
  rgb=mix(rgb,river,water);
  result=vec4(coverage(rgb,uv,d),1.);
}`;
const splatVS=common+`
layout(location=0) in vec4 kernel;
uniform float footprint;
out vec3 color;
out vec3 conic;
out float side;
void main() {
  vec3 r=kernel.xyz-eye;
  float u=dot(r.xz,vec2(N,E)), q=dot(r.xz,vec2(E,-N));
  float up=q*S+r.y*C, d=q*C-r.y*S;
  gl_Position=vec4(2.,2.,2.,1.);
  gl_PointSize=1.;
  if(d<8.)return;
  float k=focal/d;
  vec2 p=centre+k*vec2(u,up);
  if(any(lessThan(p,vec2(-32.)))||any(greaterThan(p,viewport+32.)))return;
  // Project diag(sx², sy², sz²) onto the image with J Sigma J^T.
  float a=-u*C/d,b=u*S/d,c=S-up*C/d,e=C+up*S/d;
  float t=.35*k*k*footprint, v=kernel.w*kernel.w*k*k*footprint;
  float xx=t*(1.+a*a)+v*b*b+.25, xy=t*a*c+v*b*e, yy=t*c*c+v*e*e+.25;
  conic=vec3(yy,-2.*xy,xx)/max(.001,xx*yy-xy*xy);
  side=clamp(5.*sqrt(max(xx,yy)),2.,64.);
  gl_PointSize=side;
  gl_Position=vec4(p*2./viewport-1.,min(.99,d/1500.),1.);
  vec2 uv=kernel.xz/sizeM;
  vec3 rgb=grade(detail(uv,textureLod(photo,uv,0.).rgb,1.5));
  if(kernel.w>.25){
    float windowBand=step(.29,fract(kernel.y/3.55))*step(.27,fract((kernel.x+kernel.z)*.33));
    rgb=mix(mix(vec3(.56,.58,.59),rgb,.28),vec3(.12,.23,.30),windowBand*.65);
    rgb*=.72+.28*smoothstep(0.,24.,kernel.y);
  }
  color=coverage(rgb,uv,d);
}`;
const splatFS=`#version 300 es
precision highp float;
in vec3 color;
in vec3 conic;
in float side;
out vec4 result;
void main(){
  vec2 p=(gl_PointCoord-.5)*side*vec2(1.,-1.);
  float q=dot(conic,vec3(p.x*p.x,p.x*p.y,p.y*p.y));
  if(q>6.25)discard;
  result=vec4(color,.985*exp(-.5*q));
}`;

// Keep native UI and the fixed traffic timestep. Adjust only the background
// after sustained frame pressure. Ignore hidden tabs and isolated startup work.
export function harborBudget() {
  const levels=[
    {pixels:1250000,stride:1},
    {pixels:590000,stride:1},
    {pixels:590000,stride:3},
    {pixels:180000,stride:4},
  ];
  let last=-1,level=0,slow=0,fast=0;
  return (now:number,hidden:boolean)=>{
    const ms=last<0?0:now-last;
    last=hidden?-1:now;
    if(hidden || ms<=0 || ms>3000)slow=fast=0;
    else {
      slow=ms>46?slow+(ms>130?2:1):Math.max(0,slow-2);
      fast=ms<23?fast+1:0;
      if(slow>=8 && level<levels.length-1) {
        level=ms>130?levels.length-1:level+1;
        fast=slow=0;
      } else if(fast>=180 && level>0) {
        level--;fast=slow=0;
      }
    }
    return levels[level];
  };
}

export function makeDepth(image:ImageBitmap, box:Bounds, rgba:Uint8ClampedArray, w:number, h:number) {
  const canvas=document.createElement("canvas");
  const gl=canvas.getContext("webgl2",{alpha:false,antialias:false,depth:false,powerPreference:"low-power"});
  if(!gl)return null;
  const detail=streamDetail(gl,box);
  const dispose=()=>{ detail.dispose();gl.getExtension("WEBGL_lose_context")?.loseContext(); };
  try {
    if(gl.getParameter(gl.MAX_TEXTURE_SIZE)<image.width)throw Error("Texture too large");
    const {cloud,ranges}=makeCloud(box,rgba,w,h);
    function program(vs:string,fs:string) {
      if(!gl)throw Error("Missing WebGL");
      const p=gl.createProgram();
      if(!p)throw Error("Missing program");
      for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]] as const) {
        const shader=gl.createShader(type);
        if(!shader)throw Error("Missing shader");
        gl.shaderSource(shader,source);gl.compileShader(shader);
        gl.attachShader(p,shader);gl.deleteShader(shader);
      }
      gl.linkProgram(p);
      if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error("Hudson shader unavailable");
      return {p,eye:gl.getUniformLocation(p,"eye"),axes:gl.getUniformLocation(p,"axes"),
        size:gl.getUniformLocation(p,"sizeM"),vp:gl.getUniformLocation(p,"viewport"),
        centre:gl.getUniformLocation(p,"centre"),focal:gl.getUniformLocation(p,"focal"),
        time:gl.getUniformLocation(p,"clockS"),
        tiles:detailUnits.map(i=>({cell:gl.getUniformLocation(p,"cell"+i),sampler:gl.getUniformLocation(p,"patch"+i)}))};
    }
    const ground=program(groundVS,groundFS), splats=program(splatVS,splatFS);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,cloud,gl.STATIC_DRAW);
    gl.vertexAttribPointer(0,4,gl.FLOAT,false,0,0);
    gl.enableVertexAttribArray(0);
    if(gl.getError()!==gl.NO_ERROR)throw Error("Hudson GPU allocation failed");

    const choose=harborBudget();
    const footprint=gl.getUniformLocation(splats.p,"footprint");
    let currentStride=1;
    function render(ctx:CanvasRenderingContext2D, cam:ReturnType<typeof harborCamera>, seconds:number,
      width:number,height:number) {
      if(!gl||gl.isContextLost())return false;
      const {pixels,stride}=choose(performance.now(),document.hidden);
      const scale=Math.min(1.25,ctx.canvas.width/width,Math.sqrt(pixels/(width*height)));
      const cw=Math.max(1,Math.round(scale*width)),ch=Math.max(1,Math.round(scale*height));
      if(canvas.width!==cw||canvas.height!==ch){canvas.width=cw;canvas.height=ch;}
      gl.viewport(0,0,cw,ch);
      const x=cam.eyeX-box.x,z=cam.eyeZ-box.z;
      detail.update(cam.targetX,cam.targetZ,seconds);
      const now=performance.now();
      for(const o of [ground,splats]){
        gl.useProgram(o.p);
        gl.uniform3f(o.eye,x,cam.eyeY,z);
        gl.uniform4f(o.axes,east,north,sn,cs);
        gl.uniform2f(o.size,box.width,box.height);
        gl.uniform2f(o.vp,cw,ch);
        gl.uniform2f(o.centre,cam.u*scale,ch-cam.v*scale);
        gl.uniform1f(o.focal,cam.focal*scale);
        gl.uniform1f(o.time,seconds%4096);
        let index=0;
        for(const tile of detail.cache.values()){
          const slot=o.tiles[index++];
          gl.uniform1i(slot.sampler,tile.unit);
          gl.uniform3f(slot.cell,tile.i,tile.j,Math.max(0,Math.min(1,(now-tile.loaded)/350)));
        }
        while(index<o.tiles.length) {
          const slot=o.tiles[index++];
          gl.uniform1i(slot.sampler,0);gl.uniform3f(slot.cell,-1,-1,0);
        }
        if(o===ground) {
          gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
          gl.drawArrays(gl.TRIANGLES,0,3);
        } else {
          gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
          // Anchor the decimated sample indices to the same global buffer
          // even as visible ranges change. Scale projected covariance to
          // compensate for the lower sampling density.
          if(currentStride!==stride){
            gl.vertexAttribPointer(0,4,gl.FLOAT,false,16*stride,0);
            currentStride=stride;
          }
          gl.uniform1f(footprint,stride);
          const drawRange=(a:number,b:number)=>{
            const first=Math.ceil(a/stride),count=Math.ceil(b/stride)-first;
            if(count>0)gl.drawArrays(gl.POINTS,first,count);
          };
          // Composite translucent kernels from far to near. Skip slabs
          // behind the eye and beyond the ground's far visible edge.
          const back=(east*x-north*z)*cs-cam.eyeY*sn;
          const far=cam.eyeY/Math.max(.04,sn-cam.v*cs/cam.focal);
          const axis=x*north+z*east;
          let start=-1,end=0;
          for(const r of ranges) {
            const d=r.depth-back;
            if(d>far+15||d<0)continue;
            const pad=(d+4)*(width*.5+48)/cam.focal;
            if(r.side>axis+pad||r.side+64<axis-pad)continue;
            // Coalesce small gaps to keep the number of GPU calls down.
            if(start!==-1&&r.start-end>2400){drawRange(start,end);start=-1;}
            if(start===-1)start=r.start;
            end=r.end;
          }
          if(start>=0)drawRange(start,end);
        }
      }
      ctx.drawImage(canvas,0,0,width,height);
      return true;
    }
    return {render,dispose};
  } catch { dispose(); return null; }
}
