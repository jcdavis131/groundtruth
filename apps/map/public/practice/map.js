// Standalone local map renderer. All street strokes are visual symbols, not surveyed widths.
function makeMap(canvas,pick) {
  'use strict';
  const ctx=canvas.getContext('2d',{alpha:false}),clamp=Practice.clamp,$=id=>document.getElementById(id);
  let W,H,D,mid,world,path,run,alt,cam={x:0,z:0,k:1},inspect=null,grab=null,pan=null,adjusting=false;
  let contours=[],buildings=[],roadGroups=[],ground,timer,changed=true;
  const dots=new Map(),on=id=>$(id).checked;
  function toMap(x,y){return {x:(x-mid)/cam.k+cam.x,z:(y-H/2)/cam.k+cam.z}}
  function screen({x,z}){return [mid+(x-cam.x)*cam.k,H/2+(z-cam.z)*cam.k]}
  function refresh(){changed=true}
  function resize(){
    W=canvas.clientWidth;H=canvas.clientHeight;if(!W||!H)return;
    D=Math.min(devicePixelRatio||1,2);canvas.width=W*D;canvas.height=H*D;
    mid=(W+(!run&&W>740?370:0))/2;
    if(run)follow();else fit();refresh();
  }
  function fit(){
    if(!path)return;
    const pts=alt?path.points.concat(alt.points):path.points;
    const xs=pts.map(p=>p.x),zs=pts.map(p=>p.z);
    const l=Math.min(...xs),r=Math.max(...xs),top=Math.min(...zs),bt=Math.max(...zs);
    const free=W-(W>740?370:0);
    cam={x:(l+r)/2,z:(top+bt)/2,k:clamp((W>740?.87:1)*Math.min((free-120)/Math.max(120,r-l),(H-144)/Math.max(125,bt-top)),.035,3.2)};
    refresh();
  }
  function follow(){
    const a=run.free?run:path.at(run.s),ahead=run.free?Roam.ahead(run,20):path.at(run.s+40),k=clamp(Math.min(W,H)/250,.85,3.65);
    cam.x=(a.x+ahead.x)*.5;cam.z=(a.z+ahead.z)*.5;cam.k=k;
  }
  function panZoom(z,x=mid,y=H/2){
    const p=toMap(x,y);
    cam.k=clamp(cam.k*z,.035,9);
    cam.x=p.x-(x-mid)/cam.k;cam.z=p.z-(y-H/2)/cam.k;refresh()
  }
  function xy(e){const r=canvas.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top]}
  function spacing(){let [p,q]=[...dots.values()];return Math.hypot(p[0]-q[0],p[1]-q[1])}
  canvas.onpointerdown=e=>{
    if(run||e.button!==0)return;canvas.setPointerCapture(e.pointerId);
    const [x,y]=xy(e);dots.set(e.pointerId,[x,y]);
    grab=dots.size===1?{x,y,a:cam.x,b:cam.z,moved:false}:null;
    if(dots.size===2)pan=spacing()
  };
  canvas.onpointermove=e=>{
    if(run||!dots.has(e.pointerId))return;
    const [x,y]=xy(e);dots.set(e.pointerId,[x,y]);
    if(dots.size===2){let k=spacing();if(pan>2)panZoom(k/pan);pan=k;return}
    if(!grab)return;
    if(Math.hypot(x-grab.x,y-grab.y)>5)grab.moved=true;
    if(grab.moved){cam.x=grab.a-(x-grab.x)/cam.k;cam.z=grab.b-(y-grab.y)/cam.k;refresh()}
  };
  canvas.onpointerup=e=>{
    if(!run&&grab&&!grab.moved&&dots.size===1)pick(toMap(...xy(e)));
    dots.delete(e.pointerId);grab=null
  };
  canvas.onpointercancel=e=>{dots.delete(e.pointerId);grab=null};
  canvas.onwheel=e=>{if(!run){e.preventDefault();panZoom(Math.exp(-e.deltaY*.0015),...xy(e))}};
  canvas.onkeydown=e=>{
    if(run)return;
    let m=38/cam.k;
    if(e.key==='Enter')pick(toMap(mid,H/2));
    else if(e.key==='ArrowLeft')cam.x-=m;else if(e.key==='ArrowRight')cam.x+=m;
    else if(e.key==='ArrowDown')cam.z+=m;else if(e.key==='ArrowUp')cam.z-=m;
    else if('+-='.includes(e.key))panZoom(e.key==='-'?.8:1.25);else return;
    e.preventDefault();refresh()
  };
  $('plus').onclick=()=>panZoom(1.42);$('minus').onclick=()=>panZoom(1/1.42);$('fit').onclick=fit;
  $('layers').onchange=refresh;
  function side(coords,p=new Path2D()){
    p.moveTo(coords[0].x,coords[0].z);for(let i=1;i<coords.length;i++)p.lineTo(coords[i].x,coords[i].z);return p
  }
  function prepare(g){
    world=g;ground=null;contours=[];roadGroups=[];buildings=[];
    if(!g)return;
    const strong=/motorway|trunk|primary|secondary|tertiary/;
    for(let kind=0;kind<3;kind++){
      const group=new Path2D();
      for(let road of g.roads)if((strong.test(road.highway)?2:road.highway==='service'?0:1)===kind)side(road.points,group);
      roadGroups.push(group)
    }
    for(let k=0;k<4;k++){
      const group=new Path2D();
      g.buildings.forEach((b,i)=>{if(i%4===k){side(b.points,group);group.closePath()}});
      buildings.push(group)
    }
    const grid=g.scene.terrain?.grid;
    if(grid){
      let {width:w,height:h,elevationsM:he,bbox:[a,b,c,d]}=grid;
      const l=g.project(a,d),r=g.project(c,b),dx=(r.x-l.x)/(w-1),dz=(r.z-l.z)/(h-1);
      const values=he.filter(Number.isFinite);if(!values.length)return;
      let lo=Math.min(...values),hi=Math.max(...values);
      let surface=document.createElement('canvas');surface.width=w;surface.height=h;
      const c2=surface.getContext('2d'),im=c2.createImageData(w,h);
      he.forEach((v,i)=>{if(v==null)return;const t=(v-lo)/Math.max(1,hi-lo);im.data.set([12+11*t,36+29*t,52+20*t,255],i*4)});
      c2.putImageData(im,0,0);ground={surface,x:l.x-dx/2,z:l.z-dz/2,w:dx*w,h:dz*h};
      // Two triangles per terrain cell, on the same diagonal as the sample grid.
      const gap=Math.max(1,Math.ceil((hi-lo)/28));
      const isolines=new Path2D();
      function triangle(a,b,c){
        if([a,b,c].some(i=>he[i]==null))return;
        const low=Math.min(he[a],he[b],he[c]),high=Math.max(he[a],he[b],he[c]);
        for(let h=Math.ceil(low/gap)*gap;h<high;h+=gap){
          let n=0;
          for(const [i,j] of [[a,b],[b,c],[c,a]]){
            if((he[i]<=h)===(he[j]<=h))continue;
            const f=(h-he[i])/(he[j]-he[i]),x=l.x+((i%w)*(1-f)+(j%w)*f)*dx,z=l.z+(Math.floor(i/w)*(1-f)+Math.floor(j/w)*f)*dz;
            if(n++)isolines.lineTo(x,z);else isolines.moveTo(x,z);
          }
        }
      }
      for(let i=0;i<w*(h-1);i++)if((i+1)%w){triangle(i,i+1,i+w+1);triangle(i,i+w+1,i+w)}
      contours=[isolines]
    }
  }
  function arrow(p,angle,color,size){
    const [x,y]=screen(p);
    if(x<0||x>W||y<0||y>H)return;
    ctx.save();ctx.translate(x,y);ctx.rotate(angle);ctx.scale(size,size);
    ctx.strokeStyle=color;ctx.lineWidth=.45;ctx.beginPath();ctx.moveTo(-.58,-.75);ctx.lineTo(.42,0);ctx.lineTo(-.58,.75);ctx.stroke();ctx.restore();
  }
  function land(){
    ctx.save();ctx.translate(mid-cam.x*cam.k,H/2-cam.z*cam.k);ctx.scale(cam.k,cam.k);
    if(ground&&on('elevation')){ctx.drawImage(ground.surface,ground.x,ground.z,ground.w,ground.h);ctx.strokeStyle='#739db230';ctx.lineWidth=.88/cam.k;for(let p of contours)ctx.stroke(p)}
    if(on('walls')){
      const colors=['#244856','#315164','#2a4b5c','#21404f'];
      buildings.forEach((p,i)=>{ctx.fillStyle=colors[i];ctx.strokeStyle='#7792a350';ctx.lineWidth=1/cam.k;ctx.fill(p);ctx.stroke(p)})
    }
    for(const edge of [true,false]){
      roadGroups.forEach((p,i)=>{
        ctx.lineWidth=clamp(([1.6,4.8,8.3][i])*cam.k,1.3+i,26)/cam.k+(edge?2.1/cam.k:0);
        ctx.strokeStyle=edge?'#0c2230':['#355466','#4f6b79','#668393'][i];ctx.stroke(p)
      })
    }
    ctx.strokeStyle='#c8dee669';ctx.lineWidth=1/cam.k;ctx.setLineDash([6,6]);ctx.stroke(roadGroups[2]);ctx.setLineDash([]);
    ctx.restore();
    if(on('directions')&&!run)for(let r of world.roads)if(r.oneway!=='both'){
      let a=r.points[Math.floor((r.points.length-1)/2)],b=r.points[Math.floor((r.points.length-1)/2)+1];arrow(a,Math.atan2(b.z-a.z,b.x-a.x)+(r.oneway==='forward'?0:Math.PI),'#cceeffab',4.2)
    }
    if(world.isMidtown&&on('marks')){
      const labels=[['TIMES SQUARE',0,0],['BRYANT PARK',155,559],['THEATER DISTRICT',-70,-395],['HELL’S KITCHEN',-761,164],['MIDTOWN',662,-150],['RADIO CITY',509,-213],['GARMENT DISTRICT',-325,785]];
      ctx.textAlign='center';ctx.font='600 13px system-ui';ctx.lineWidth=4;
      let used=[];
      for(let [name,x,z] of labels){
        const [px,py]=screen({x,z});const pad=ctx.measureText(name).width/2+10;
        if(px<pad||px>W-pad||py<24||py>H-57||(px>W-65-pad&&(py>H-120||py<200))||used.some(([a,b])=>Math.abs(a-px)<158&&Math.abs(b-py)<35))continue;
        if(path.points.some(p=>{let [a,b]=screen(p);return Math.abs(a-px)<68&&Math.abs(b-py)<21}))continue;
        ctx.strokeStyle='#102433dd';ctx.strokeText(name,px,py);ctx.fillStyle='#accbd8';ctx.fillText(name,px,py);used.push([px,py])
      }
    }
  }
  function sea(){
    const a=ctx.createLinearGradient(0,0,W,H);a.addColorStop(0,'#0b3141');a.addColorStop(.5,'#105066');a.addColorStop(1,'#073142');ctx.fillStyle=a;ctx.fillRect(0,0,W,H);
    ctx.save();ctx.translate(mid-cam.x*cam.k,H/2-cam.z*cam.k);ctx.scale(cam.k,cam.k);
    ctx.strokeStyle='#6bddd52b';ctx.lineWidth=1/cam.k;
    const start=toMap(0,0),end=toMap(W,H),step=Math.max(1,Math.ceil(.55/cam.k));
    for(let z=Math.floor(start.z/17)*17;z<end.z+16;z+=17*step){
      for(let x=Math.floor(start.x/46)*46;x<end.x+46;x+=46*step){
        let f=Math.sin(z*537+x*4),u=x+f*18,v=z+f*8;ctx.beginPath();ctx.moveTo(u,v);ctx.quadraticCurveTo(u+6,v-2,u+12+5*f,v);ctx.stroke()
      }
    }
    if(!run?.free)for(let sign of [-1,1]){
      ctx.beginPath();
      for(let j=-1100;j<=1100;j+=16)ctx.lineTo(j,-.42*j+sign*(210+Math.sin(j/87)*54+Math.cos(j/13)*6));
      ctx.lineTo(1100,sign*1800);ctx.lineTo(-1100,sign*1800);ctx.closePath();
      ctx.lineWidth=61;ctx.strokeStyle='#3ed6b62f';ctx.stroke();ctx.lineWidth=22;ctx.strokeStyle='#5ddabc53';ctx.stroke();ctx.lineWidth=5;ctx.strokeStyle='#ccad77';ctx.stroke();ctx.fillStyle='#214343';ctx.fill()
    }
    ctx.restore();
  }
  function pin(q,t,c){
    let [x,y]=screen(q);
    ctx.save();ctx.translate(x,y);ctx.fillStyle='#071821';ctx.strokeStyle='#081b24';ctx.lineWidth=5;
    ctx.beginPath();ctx.arc(0,0,15,0,Math.PI*2);ctx.stroke();ctx.fillStyle=c;ctx.fill();
    ctx.fillStyle='#061c20';ctx.font='bold 15px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(t,0,.5);ctx.restore()
  }
  function vehicle(){
    const p=run.free?run:path.at(run.s),[x,y]=screen(p);
    ctx.save();ctx.translate(x,y);ctx.rotate(p.angle);
    const b=path.boat;
    if(b&&run.v>0){
      for(let s of [-1,1]){ctx.beginPath();ctx.moveTo(-8,6*s);ctx.lineTo(-18-run.v*1.5,22*s);ctx.strokeStyle='#ccfffe99';ctx.lineWidth=3;ctx.stroke()}
    }
    ctx.shadowBlur=9;ctx.shadowColor='#05111e';ctx.lineWidth=2;ctx.strokeStyle='#142733';ctx.fillStyle='#f5f9fa';
    ctx.beginPath();if(b){ctx.moveTo(-16,-8);ctx.quadraticCurveTo(11,-10,22,0);ctx.quadraticCurveTo(11,10,-16,8);ctx.closePath()}else ctx.roundRect(-17,-9,34,18,5);
    ctx.fill();ctx.stroke();ctx.shadowBlur=0;
    ctx.fillStyle='#172f44';ctx.beginPath();ctx.roundRect(-10,-7,19,14,4);ctx.fill();
    ctx.fillStyle='#3edbc4';ctx.fillRect(-6,-6,9,12);
    ctx.fillStyle='#ff6955';ctx.fillRect(-17,-7,3,5);ctx.fillRect(-17,2,3,5);ctx.restore()
  }
  function draw(){
    if(!changed||!path||!W)return;changed=false;
    if(run)follow();
    ctx.setTransform(D,0,0,D,0,0);ctx.lineCap='round';ctx.lineJoin='round';ctx.fillStyle='#102734';ctx.fillRect(0,0,W,H);
    if(path.boat)sea();else land();
    if(alt&&!run){
      const other=new Path2D();
      alt.points.forEach((p,i)=>{let [x,y]=screen(p);if(i)other.lineTo(x,y);else other.moveTo(x,y)});
      ctx.strokeStyle='#071e32';ctx.lineWidth=8;ctx.stroke(other);
      ctx.strokeStyle='#a9c6ff';ctx.lineWidth=4;ctx.setLineDash([11,7]);ctx.stroke(other);ctx.setLineDash([]);
    }
    if(run?.free){
      if(path.boat)for(const island of run.islands){
        ctx.save();ctx.translate(...screen(island));ctx.rotate(island.angle);ctx.scale(cam.k,cam.k);
        ctx.fillStyle='#37685b';ctx.fillRect(-30,-21,60,42);ctx.restore();
      }
      for(const m of run.marks)if(!m.found)pin(m,'+','#ffaf70');
    }else{
    const line=new Path2D();path.points.forEach((p,i)=>{let [x,y]=screen(p);if(i===0)line.moveTo(x,y);else line.lineTo(x,y)});
    const width=run?11:6;
    for(let [stroke,w] of [['#03222ede',width+7],['#2ceec782',width+3],['#58ffcf',width]]){
      ctx.strokeStyle=stroke;ctx.lineWidth=w;ctx.stroke(line)
    }
    for(let m=35/cam.k;m<path.length-20/cam.k;m+=68/cam.k){
      let p=path.at(m);arrow(p,p.angle,'#07564d',run?4:3.5)
    }
    for(let [i,t] of path.turns.entries()){
      let [x,y]=screen(path.at(t.s));ctx.beginPath();ctx.arc(x,y,run?9:5,0,Math.PI*2);ctx.fillStyle=run&&i<run.next?'#536d7b':'#fff';ctx.fill();ctx.lineWidth=3;ctx.strokeStyle='#065548';ctx.stroke()
    }
    if(!run)pin(path.points[0],'A','#5bf7cb');pin(path.points.at(-1),'B','#ffaf70');
    }
    if(inspect&&!run){pin(inspect,'+','#fff')}
    if(run){
      if(run.ghost&&run.phase==='running'){
        const j=Math.min(run.ghost.length-1,Math.floor(Practice.score(run)*60));
        const [x,y]=screen(run.ghost[j]);
        ctx.save();ctx.fillStyle='#ffb170';ctx.strokeStyle='#132032';ctx.lineWidth=3;
        ctx.beginPath();ctx.arc(x,y,7,0,Math.PI*2);ctx.fill();ctx.stroke();ctx.restore()
      }
      vehicle();
    }
    let L=10**Math.floor(Math.log10(95/cam.k));for(let mult of [5,2,1])if(L*mult*cam.k<=105){L*=mult;break}
    $('scale').style.width=L*cam.k+'px';$('scale').textContent=L>=1000?(L/1000)+' km':L+' m';
    if(!run){ctx.fillStyle='#c6e2e7';ctx.textAlign='center';ctx.font='700 12px system-ui';ctx.fillText('N',W-46,H-92);ctx.beginPath();ctx.moveTo(W-46,H-86);ctx.lineTo(W-38,H-61);ctx.lineTo(W-46,H-68);ctx.lineTo(W-54,H-61);ctx.closePath();ctx.fill()}
  }
  new ResizeObserver(resize).observe(canvas);
  return {prepare,show(p,r=null,other=null){run=r;path=p;alt=other;inspect=null;resize()},refresh,draw,
    inspect(p){inspect=p;refresh()},select(active){canvas.style.cursor=active?'crosshair':'grab';$('cross').hidden=!active}};
}
