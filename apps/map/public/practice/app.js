'use strict';
(() => {
const $=id=>document.getElementById(id), put=(id,s)=>{if($(id).textContent!==String(s))$(id).textContent=s};
const main=document.querySelector('main'),dialog=$('dialog'),body=$('dialogBody');
const shapes={
  flag:'M5 21V4q4-3 8 0t7 0v10q-4 3-8 0t-7 0',
  compass:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M16 8l-3 5-5 3 3-5z',
  play:'M6 4l14 8-14 8z',stack:'M3 4h18v12H3zM6 20h12M4 14l5-5 5 5 3-3 4 4',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2M12 17v.3',
  layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  plus:'M4 12h16M12 4v16',minus:'M4 12h16',fit:'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M11 12h2',
  pin:'M12 22s8-7 8-12a8 8 0 0 0-16 0c0 5 8 12 8 12M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  down:'M6 9l6 6 6-6',pen:'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4',
  swap:'M7 20V4L3 8M17 4v16l4-4',download:'M12 3v13l5-5M7 11l5 5M4 17v4h16v-4',
  reset:'M4 5v6h6M4 11a8 8 0 1 1 2 7',pause:'M8 5v14M16 5v14',
  left:'M19 20v-7q0-5-5-5H4l5-5M4 8l5 5',right:'M5 20v-7q0-5 5-5h10l-5-5M20 8l-5 5',
  brake:'M4 6l8 8 8-8M4 12l8 8 8-8',gas:'M4 18l8-8 8 8M4 12l8-8 8 8',
  close:'M5 5l14 14M19 5L5 19',boat:'M3 12l9-4 9 4-4 7H7zM7 10V5h10v5M12 8v10',
};
const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="'+shapes[k]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(i=>i.innerHTML=icon(i.dataset.icon));

const map=makeMap($('map'),pick);
let graph,path,alternate,shortest,run,source,firstPath,saved,selecting,draft,toastTimer,revision=0,courseIndex=0,activeRun;
const metres=x=>x>=1000?(x/1000).toFixed(2)+' km':Math.round(x)+' m';
const ll=p=>p.lat.toFixed(4)+', '+p.lon.toFixed(4);
function toast(message){
  put('toast',message);$('toast').hidden=false;clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('toast').hidden=true,3300);
}
function modal(title,html){
  release();put('title',title);body.innerHTML=html;
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
}
function action(label,desc,key,fn,primary=false){
  const b=document.createElement('button');b.className=primary?'cta':'action';
  b.innerHTML='<i>'+icon(key)+'</i><span></span>';
  b.lastChild.textContent=label;
  if(desc){const s=document.createElement('small');s.textContent=desc;b.lastChild.append(s)}
  b.onclick=fn;body.append(b);
}
function close(){requests.cancel();revision++;dialog.close();last=performance.now();debt=0}
$('close').onclick=close;
dialog.oncancel=e=>{e.preventDefault();close()};
function layers(open){$('layers').hidden=!open;$('layer').setAttribute('aria-expanded',String(open))}
$('layer').onclick=()=>layers($('layers').hidden);
$('map').addEventListener('pointerdown',()=>layers(false));
function selection(mode){
  selecting=mode;if(mode!=='finish')draft=null;$('compare').disabled=!!mode;
  $('prompt').hidden=!mode;map.select(!!mode);
  put('fresh',mode?'Cancel':'New route');
  $('pickA').classList.toggle('selecting',mode==='start'||mode==='a');
  $('pickB').classList.toggle('selecting',mode==='finish'||mode==='b');
  put('prompt',mode==='start'||mode==='a'?'Pick a road for A · Start':'Pick a road for B · Finish');
  if(graph&&path){
    put('aLabel',mode==='start'?'Choose start':ll(draft||path.points[0]));
    put('bLabel',draft||mode==='start'?'Choose finish':ll(path.points.at(-1)));
  }
  $('go').disabled=$('save').disabled=$('swap').disabled=!!mode;
  map.inspect(draft);
}
function pick(p){
  if(!graph||run)return;
  if(!selecting){toast('Choose New route or edit A or B to place a pin.');return}
  const n=graph.nearest(p.x,p.z);
  if(!n||Practice.distance(n,p)>100){toast('Pick closer to a mapped road.');return}
  if(selecting==='start'){draft=n;selection('finish');return}
  connect(selecting==='a'?n:draft||path.points[0],selecting==='a'?path.points.at(-1):n);
}
function connect(a,b){
  try{renderRoute(Practice.course(graph.route(a,b)))}catch(e){toast(e.message)}
}
$('pickA').onclick=()=>selection(selecting==='a'?null:'a');
$('pickB').onclick=()=>selection(selecting==='b'?null:'b');
$('fresh').onclick=()=>selection(selecting?null:'start');
$('swap').onclick=()=>connect(path.points.at(-1),path.points[0]);
$('reset').onclick=()=>renderRoute(firstPath);
const presets=[[314.4,60.5,-399.7,221.6],[391.4,-79.4,-279,3.1],[-87.3,-345.6,237.4,198.9],[-437.8,290.4,229.3,-351.3]];
function sample(g,index){
  const n=g.nodes.length;
  for(let i=0;i<(g.isMidtown?4:18);i++){
    const j=i+index;
    const [x,z,u,v]=presets[j%4];
    const a=g.isMidtown?g.nearest(x,z):g.nodes[(j*131+Math.floor(n*.24))%n];
    const b=g.isMidtown?g.nearest(u,v):g.nodes[(j*31+Math.floor(n*.72))%n];
    if(!a||!b||Practice.distance(a,b)<70)continue;
    try{return Practice.course(g.route(a,b))}catch{}
  }
  for(const road of g.roads){
    try{return Practice.course(['reverse','backward'].includes(road.oneway)?[...road.points].reverse():road.points)}catch{}
  }
  throw Error('No connected course of at least 45 m. Try a larger region.');
}
$('other').onclick=()=>{
  try{const route=sample(graph,++courseIndex);
    if(route.points[0]===path.points[0]&&route.points.at(-1)===path.points.at(-1))toast('Try New route to choose your own points.');
    renderRoute(route);
  }catch(e){toast(e.message)}
};
let cursor=0;
function inspect(t){
  cursor=Practice.clamp(t,0,1);
  const p=path.at(cursor*path.length);
  map.inspect(p);
  put('locate',metres(cursor*path.length)+' · '+(p.h==null?'—':p.h.toFixed(1)+' m'));
  $('cursor').setAttribute('transform','translate('+(cursor*300)+' 0)');
  $('cursor').style.display='block';
}
function plot(){
  const a=path.profile,lo=Math.min(...a),hi=Math.max(...a);
  const line=a.map((v,i)=>[i*300/90,57-47*(v-lo)/Math.max(.5,hi-lo)].join(',')).join(' ');
  $('chart').innerHTML='<defs><linearGradient id="fill" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#5de9cc" stop-opacity=".4"/><stop offset="1" stop-color="#5de9cc" stop-opacity=".01"/></linearGradient></defs><path d="M0 16H300M0 39H300M0 62H300" stroke="#37505e" stroke-dasharray="3 5"/><polygon points="0,68 '+line+' 300,68" fill="url(#fill)"/><polyline points="'+line+'" stroke="#58e6c7" fill="none" stroke-width="2"/><path id="cursor" d="M0 0V68" stroke="#fff" style="display:none"/>';
  put('locate',Math.round(lo)+'–'+Math.round(hi)+' m');
  put('sampling','Ground estimate · '+Math.round(path.down)+' m descent · '+(path.length/path.chord).toFixed(2)+'× straight line');
}
$('chart').onpointermove=$('chart').onpointerdown=e=>{if(!selecting){const b=$('chart').getBoundingClientRect();inspect((e.clientX-b.left)/b.width)}};
$('chart').onkeydown=e=>{if(!selecting&&['ArrowRight','ArrowLeft'].includes(e.key)){e.preventDefault();inspect(cursor+(e.key==='ArrowLeft'?-1:1)/90)}};
$('chart').onpointerleave=$('chart').onblur=()=>{if(!selecting&&path.up!=null){map.inspect(null);plot()}};
$('analysis').open=innerWidth>740;
function renderRoute(p,swap=false){
  if(swap)alternate=path;
  else{
    shortest=p;alternate=null;
    if(graph){
      const other=graph.alternative(p.points);
      if(other){try{alternate=Practice.course(other)}catch{}}
    }
  }
  $('compare').hidden=!alternate;
  if(alternate)put('compareText',(alternate===shortest?'Shortest':'Alternate')+' · '+metres(alternate.length)+' · '+alternate.turns.length+(alternate.turns.length===1?' turn':' turns')+(alternate.up==null?'':' · ↑ '+Math.round(alternate.up)+' m'));
  $('compare').title='Switch to the dashed route';
  clip=null;path=p;selection(null);cursor=0;
  put('length',metres(p.length));put('turns',p.turns.length);
  put('typeCount',p.boat?'Gates':'Turns');put('change',p.boat?'Target':'Ascent');
  put('gain',p.boat?'90 km/h':p.up==null?'—':Math.round(p.up)+' m');
  $('analysis').hidden=p.up==null;if(p.up!=null)plot();
  put('goText',p.boat?'Run the slalom':'Drive this route');
  $('save').title=p.boat?'Download local course JSON':'Download route GeoJSON';
  $('save').setAttribute('aria-label',$('save').title);
  activeRun=null;ghost=null;mode(null);
}
$('compare').onclick=()=>renderRoute(alternate,true);
function loadScene(g,type){
  if(g)g.isMidtown=type==='midtown';
  const p=g?sample(g,0):Practice.harbor();
  map.prepare(g);graph=g;source=type;firstPath=p;courseIndex=0;
  if(g&&!g.isMidtown)saved={g,type};
  put('place',!g?'Open water':g.isMidtown?'New York City':'Local world');
  put('name',!g?'Harbor slalom':g.isMidtown?'Midtown Manhattan':ll(g.scene.origin));
  put('originMeta',!g?'Fictional course · guided boat drill':(g.isMidtown?'Saved scene':g.receipts?'Generated area':'Local snapshot')+' · '+metres(g.scene.radiusM)+' radius');
  put('attr',!g?'Fictional course · Guide':'© OpenStreetMap contributors'+(g.isMidtown||g.receipts&&g.scene.terrain?' · USGS':''));
  $('layer').hidden=$('stops').hidden=$('courseBar').hidden=$('fresh').hidden=!g;
  document.querySelector('.section').hidden=!g;
  $('loader').hidden=false;renderRoute(p);$('loader').hidden=true;
  if(dialog.open)close();
}
// The planner and both views share one course and the same fixed-step run.
const canvas=$('world'), requests=WorldRequest.create();
let renderer,stats,clip=null,want3D=new URLSearchParams(location.search).get('view')!=='2d';
let free=new URLSearchParams(location.search).get('mode')!=='race';
let finger=null,axis=0;
const stick=$('stick'),hint=$('intro').querySelector('p'),raceHint=hint.innerHTML;
function resetStick(){
  finger=null;axis=0;stick.style.setProperty('--shift','0px');
}
function drag(e){
  if(e.pointerId!==finger)return;
  const box=stick.getBoundingClientRect();
  axis=Practice.clamp((e.clientX-box.left-box.width/2)/(box.width*.34),-1,1);
  stick.style.setProperty('--shift',axis*box.width*.31+'px');
}
stick.onpointerdown=e=>{
  if(finger!==null)return;
  e.preventDefault();finger=e.pointerId;stick.setPointerCapture(finger);drag(e);
};
stick.onpointermove=drag;
stick.onlostpointercapture=stick.onpointercancel=stick.onpointerup=e=>{
  if(e.pointerId===finger)resetStick();
};
function input(){
  let pad;
  try{pad=Array.from(navigator.getGamepads?.()||[]).find(p=>p?.mapping==='standard')}catch{}
  const analog=Roam.controls(pad);
  return {turn:finger!==null?axis:(Number(pressed('right'))-Number(pressed('left'))||analog.turn),
    gas:pressed('gas')?1:analog.gas,brake:pressed('brake')?1:analog.brake,
    slide:pressed('slide')||analog.slide};
}
let look;
function changeView(){
  if(!run?.free)return;
  run.view=(run.view+1)%3;run.orbit=0;
  toast(['Chase','Bumper chase','Overhead'][run.view]);
}
$('lens').onclick=changeView;
canvas.onpointerdown=e=>{
  if(!run?.free||look)return;
  canvas.setPointerCapture(e.pointerId);
  look={id:e.pointerId,x:e.clientX,angle:run.orbit};
};
canvas.onpointermove=e=>{
  if(run?.free&&look?.id===e.pointerId)run.orbit=look.angle+(look.x-e.clientX)*.008;
};
canvas.onlostpointercapture=()=>{look=null};
function switchMode(next){
  free=next;clip=null;replay();
}
function roamHud(){
  const r=run;
  $('intro').hidden=r.phase!=='ready';
  put('clock',metres(r.s));put('speed',(r.v<0?'R ':'')+Math.round(3.6*Math.abs(r.v)));
  put('remain','Free roam');put('clean',r.found+' / '+r.marks.length+' beacons');
  $('progress').firstElementChild.style.width=(100*r.found/Math.max(1,r.marks.length))+'%';
  const edge=r.bound-Math.max(Math.abs(r.x),Math.abs(r.z));
  const hit=r.hit>r.ticks;
  let closest=null,dist=Infinity;
  const ctx=$('radar').getContext('2d');
  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0,0,180,180);
  ctx.save();ctx.translate(90,90);ctx.rotate(-r.angle-Math.PI/2);
  ctx.scale(.36,.36);ctx.translate(-r.x,-r.z);
  ctx.lineWidth=9;ctx.strokeStyle='#638291';
  if(r.streets)ctx.stroke(r.streets);
  ctx.strokeStyle='#ff9569';ctx.strokeRect(-r.bound,-r.bound,2*r.bound,2*r.bound);
  if(r.boat)for(const island of r.islands){
    ctx.save();ctx.translate(island.x,island.z);ctx.rotate(island.angle);ctx.fillStyle='#438579';ctx.fillRect(-30,-21,60,42);ctx.restore();
  }
  for(const m of r.marks){
    if(m.found)continue;
    const d=Math.hypot(m.x-r.x,m.z-r.z);
    if(d<dist){dist=d;closest=m}
    ctx.fillStyle='#ffb565';ctx.beginPath();ctx.arc(m.x,m.z,14,0,Math.PI*2);ctx.fill();
  }
  ctx.restore();
  if(closest&&dist>215){
    const a=Math.atan2(closest.z-r.z,closest.x-r.x)-r.angle;
    ctx.fillStyle='#ffb565';ctx.beginPath();ctx.arc(90+76*Math.sin(a),90-76*Math.cos(a),7,0,Math.PI*2);ctx.fill();
  }
  ctx.fillStyle='#58ffcf';ctx.beginPath();ctx.moveTo(90,74);ctx.lineTo(101,102);ctx.lineTo(90,97);ctx.lineTo(79,102);ctx.fill();
  put('callout',r.drifting?'Drifting':hit?'Blocked':edge<32?'Map edge':r.flash>r.ticks?'Beacon found':closest?'Beacon · '+metres(dist):'Free roam');
  put('target',hit?'Reverse or reset in Pause':edge<32?'Turn back':closest?'Visit in any order':'Explore anywhere');
}
function toggle3D(on){
  renderer?.dispose();renderer=stats=null;
  if(on&&run){
    try{
      canvas.hidden=false;
      renderer=makePracticeRenderer(canvas,graph,path);
      stats=renderer.draw(run,clip);
    }catch{
      renderer?.dispose();renderer=null;want3D=false;
      toast('3D unavailable. Continuing in the map view.');
    }
  }
  canvas.hidden=!renderer;
  $('map').inert=!!renderer;
  main.classList.toggle('immersive',!!renderer);
  $('viewMode').textContent=renderer?'2D':'3D';
  $('viewMode').title=renderer?'Return to map':'Drive in 3D';
  $('worldOptions').hidden=!renderer;
  put('worldOptions',clip?'4D · '+clip.kind:'3D · Settings');
  if(!renderer)map.refresh();
  last=performance.now();debt=0;
}
$('viewMode').onclick=()=>{want3D=!renderer;toggle3D(want3D)};
canvas.onwebglcontextlost=e=>{
  e.preventDefault();
  if(renderer){want3D=false;toggle3D(false);toast('Graphics interrupted. Continuing in 2D.')}
};
function drawWorld(){
  if(!renderer){map.draw();return}
  if(dialog.open||document.hidden)return;
  try{stats=renderer.draw(run,clip)}
  catch{
    if(clip){
      clip=null;put('worldOptions','3D · Settings');
      toast('Effects unavailable. Keeping the course.');return;
    }
    want3D=false;toggle3D(false);toast('Could not draw 3D. Continuing in 2D.');
  }
}
function sourceNotes(){
  for(const text of [...(graph?.warnings||[]),...(graph?.receipts||[]).map(r=>
    r.seriesId+' · '+r.publisher+' · Released '+(r.releasedAt||'unknown')+' · Retrieved '+r.retrievedAt)]){
    const el=document.createElement('small');el.textContent=text;body.append(el);
  }
}
function diagnostics(){
  if(!renderer||!stats)return '2D map';
  return 'WebGL 2 · '+stats.width+'×'+stats.height+' · '+stats.pages+' mesh pages · '+
    Math.ceil(stats.bytes/1024)+' KiB static vertices · '+stats.evictions+' evictions · '+
    (clip?clip.kind+' · '+stats.count+'/'+clip.count+' splats':'Geometry only');
}
function settings(){
  modal('Practice world','<p id="drawing"></p><small id="renderStats"></small><p id="clipInfo"></p>'+
    '<small id="fxStatus" role="status">Effects loop on the run clock. Source and license labels are supplied by the file.</small>');
  put('drawing',graph?'Illustrative streets on a flat plane. Building heights and widths may be estimated. See Explore for sampled ground elevation.':'Fictional harbor on a flat water plane. Buoys mark the course.');
  put('renderStats',diagnostics());
  put('clipInfo',clip?clip.source+' · '+clip.license:'Try the synthetic light gates, or open an effects clip stored on this device.');
  const status=$('fxStatus');
  function apply(next){
    if(!status.isConnected||!dialog.open||!renderer)return;
    clip=next;put('worldOptions',clip?'4D · '+clip.kind:'3D · Settings');close();
  }
  if(clip)action('Turn off effects','Keep the generated scene','layers',()=>apply(null));
  action('Try 4D lights','Synthetic Gaussian markers · 4 s loop','play',()=>{
    try{apply(WorldFX.read(WorldFX.demo(graph,path),graph))}
    catch{status.textContent='Could not generate effects for this area.'}
  });
  const file=document.createElement('input');
  file.type='file';file.accept='.json,application/json';file.hidden=true;
  file.onchange=async()=>{
    const item=file.files[0];if(!item)return;
    file.value='';
    try{apply(await WorldFX.load(item,graph))}catch(e){status.textContent=e.message}
  };
  body.append(file);
  action('Open local effects','JSON up to 2 MiB · no upload','stack',()=>file.click());
  action('Save sample effects',graph?'Includes the location of this map':'Local harbor coordinates','download',()=>{
    try{download(WorldFX.demo(graph,path),'effects.json')}catch{status.textContent='Sample unavailable.'}
  });
  action('Resume',null,'play',close,true);
}
$('worldOptions').onclick=settings;
function generate(){
  modal('Generate a world',
    '<p>Explore a driving area built from mapped streets.</p>'+
    '<form id="area"><div class="coords">'+
    '<label>Latitude<input name="lat" type="number" step="any" min="-85" max="85" required value="38.2536"></label>'+
    '<label>Longitude<input name="lon" type="number" step="any" min="-180" max="180" required value="-85.7585"></label>'+
    '</div><label>Radius in metres<input name="radius" type="number" min="250" max="1500" required value="500"></label>'+
    '<small>Example · Louisville, KY. Choose a public location. Generating sends the area to arXivIQ, OpenStreetMap data providers, USGS and NOAA. The backup provider, Dresel, retains request details including coordinates for 14 days.</small>'+
    '<p role="status" id="areaStatus"></p><button class="cta" type="submit">Generate and play</button></form>');
  const form=$('area'),submit=form.querySelector('button'),status=$('areaStatus');
  action('Back to scenes',null,'stack',()=>{requests.cancel();revision++;choose()});
  form.onsubmit=async e=>{
    e.preventDefault();
    if(submit.disabled)return;
    const id=++revision;
    status.textContent='Loading streets and ground samples… Close to cancel.';
    const input=Object.fromEntries(new FormData(form));
    for(const field of form.elements)field.disabled=true;
    try{
      const result=await requests.load(input);
      if(id!==revision||!form.isConnected||!dialog.open)return;
      const next=AtlasGraph.build(result.scene);
      next.receipts=result.receipts;next.warnings=result.warnings;
      loadScene(next,'atlas');
      want3D=true;start();
      if(next.warnings.length&&renderer)toast(next.warnings[0]+' See map sources.');
    }catch(e){
      if(id!==revision||!form.isConnected||!dialog.open)return;
      status.textContent=e.message;
      for(const field of form.elements)field.disabled=false;
    }
  };
}
function choose(error){
  layers(false);
  modal('Choose a scene','');
  if(error){const p=document.createElement('p');p.textContent=error;body.append(p)}
  action('Generate a world','Choose coordinates · 250–1,500 m','pin',generate);
  if(saved)action('My atlas region',ll(saved.g.scene.origin),'pin',()=>loadScene(saved.g,saved.type));
  function selectScene(type){
    const playing=!!run;
    startScene(type).then(()=>{if(playing&&!dialog.open&&path)start()});
  }
  action('Midtown Manhattan','Saved New York streets · Car','stack',()=>selectScene('midtown'));
  action('Harbor slalom','Fictional course · Boat','boat',()=>selectScene('harbor'));
  action('Import world snapshot','Open an arXivIQ JSON file on this device','download',()=>$('import').click());
  const p=document.createElement('p');p.innerHTML='For another place, open the <a target="_blank" rel="noopener noreferrer">full atlas</a>. On a computer, use Tools → Live world there and export a world snapshot.';p.querySelector('a').href=$('atlas').href;body.append(p);
  if(activeRun?.ticks){const s=document.createElement('small');s.textContent='Changing scenes clears this run. You can export it from Pause first.';body.append(s)}
}
$('openScene').onclick=$('choose').onclick=()=>choose();
function explain(){
  const about=graph?'<p><b>'+graph.roads.length+' surface ways · '+graph.buildings.length.toLocaleString()+' footprints.</b> Street data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors · ODbL</a>. '+(graph.isMidtown?'Saved Dec 20, 2026 in Chicago time. ':graph.receipts?'Requested on demand. ':'Imported locally. ')+(graph.isMidtown||graph.receipts&&graph.scene.terrain?'Ground elevations from <a href="https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer" target="_blank" rel="noreferrer">USGS 3DEP</a>, NAVD88. Bridge and road surfaces may differ. ':'')+'Coverage is partial. Bridges, tunnels and other levels are omitted. Road widths are illustrative. Routes follow mapped connections and one-way flags only. Use for simulation, never navigation.</p>':'<p>The harbor and buoy course are fictional. Distances are in local metres.</p>';
  modal('Explore and play',(graph?'<p><b>Explore</b> · Choose New route and tap two roads. Pins snap to mapped nodes. Swap A and B to check the return trip. A dashed route shows another option when available. The route search counts shared stretches twice to favor a different path. Switch routes to compare length, turns and ascent. Drag the map, pinch to zoom or use the arrow keys and Enter. Trace the ground profile to locate a slope.</p>':'')+
  '<p><b>Play</b> · In free roam steer with A/D or drag the pad. Visit beacons in any order. Pause to start a timed challenge. In a challenge follow the highlighted line automatically. Hold W or ↑ for gas, S or ↓ to brake. Queue each turn with A or D, ← or →. Press P to pause or F to flag a moment. On touchscreens, tap the flag to make a note.</p>'+
  '<p>Lowest time wins. A missed direction adds 4 seconds. Entering a turn above '+(graph?'72':'90')+' km/h adds 3 seconds. Each run lasts up to 15 minutes. Finish and retry to race the orange dot from your best attempt on the current route.</p>'+about+
  '<p>Only course best times are saved in this browser. Routes include map locations. Motion files use local coordinates. Imports and runs stay on this device unless you share them.</p>');
  if(graph){
    if(graph.receipts){sourceNotes();return}
    for(const [label,dataset] of [['Streets',graph.scene],['Terrain',graph.scene.terrain]]){
      if(!dataset)continue;
      const r=Playtest.receipt(dataset),p=document.createElement('small');
      p.textContent=label+' · '+(r.publisher||'Publisher unknown')+' · Source date '+(r.observedAt||'unknown')+' · Retrieved '+(r.retrievedAt||'unknown');
      body.append(p);
    }
  }
}
$('guide').onclick=$('attr').onclick=explain;
async function startScene(type,file){
  requests.cancel();const token=++revision;
  try{
    let raw;
    if(type==='midtown'){
      const res=await fetch('midtown.json');if(!res.ok)throw Error('The saved scene is unavailable.');
      raw=await res.json();
    }else if(type==='atlas'||type==='import'){
      let s;
      if(type==='atlas'){
        const key='arxiviq.practice.scene.v1';
        try{s=sessionStorage.getItem(key);sessionStorage.removeItem(key)}catch{}
        if(!s)throw Error('The atlas scene has expired or storage is unavailable. Import the snapshot or choose another scene.');
      }else if(file.size<=8388608)s=await file.text();
      if(!s||s.length>8388608)throw Error('Use a world snapshot up to 8 MB.');
      try{raw=JSON.parse(s)}catch{throw Error('This file is not valid JSON.')}
    }
    if(token!==revision)return;
    loadScene(type==='harbor'?null:AtlasGraph.build(raw),type);
  }catch(e){
    if(token!==revision)return;
    if(!path){$('plan').hidden=$('tools').hidden=true;put('loader','Open Scenes to choose a course.')}
    choose('Could not open this scene. '+e.message);
  }
}
$('import').onchange=e=>{const f=e.target.files[0];if(f)startScene('import',f);e.target.value=''};
function download(object,file){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(object)],{type:file.endsWith('.geojson')?'application/geo+json':'application/json'}));
  link.download='arxiviq-'+file;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),15000);
}
$('save').onclick=()=>{
  const meta={distanceM:path.length,turns:path.turns.length,simulationOnly:true};
  if(path.boat)download({...meta,fictional:true,axes:['east_m','south_m'],points:path.points.map(p=>[p.x,p.z])},'harbor.json');
  else download(Playtest.geojson(graph.scene,path),'route.geojson');
};
const time=s=>{const t=Math.round(s*10);return Math.floor(t/600)+':'+String(Math.floor(t%600/10)).padStart(2,'0')+'.'+t%10};
const held=new Map(),pressed=k=>Array.from(held.values()).includes(k);
const pedals=Array.from(document.querySelectorAll('[data-key]'));
function paintControls(){for(const b of pedals)b.classList.toggle('active',pressed(b.dataset.key)||run?.queued===b.dataset.key)}
function release(){previousStep=0;freeDebt=0;held.clear();resetStick();paintControls()}
function press(id,key){
  if(!run||dialog.open)return;
  if(run.pilot){run.pilot=null;put('vehicle',path.boat?'Boat / Free':'Car / Free')}held.set(id,key);if(!run.free)Practice.queue(run,path,key);paintControls();hud();
}
function lift(id){held.delete(id);paintControls()}
for(const b of pedals){
  b.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();b.setPointerCapture(e.pointerId);press(e.pointerId,b.dataset.key)};
  b.onlostpointercapture=b.onpointercancel=b.onpointerup=e=>lift(e.pointerId);
  b.oncontextmenu=e=>e.preventDefault();
  b.onclick=e=>{if(e.detail===0){press('assist',b.dataset.key);setTimeout(()=>lift('assist'),360)}};
}
const keys={KeyW:'gas',ArrowUp:'gas',KeyS:'brake',ArrowDown:'brake',Space:'brake',KeyA:'left',ArrowLeft:'left',KeyD:'right',ArrowRight:'right'};
window.onkeydown=e=>{
  if(e.ctrlKey||e.altKey||e.metaKey||dialog.open)return;
  if(!run){if(e.key==='Escape'){selection(null);layers(false)}return}
  if(e.code==='KeyF'){e.preventDefault();if(!e.repeat)flagRun();return}
  if(e.code==='KeyP'||e.key==='Escape'){e.preventDefault();if(!e.repeat)review();return}
  if(!run.free&&e.code==='Space'&&e.target.tagName==='BUTTON')return;
  if(run.free&&e.code==='KeyC'){if(!e.repeat)changeView();return}
  if(run.free&&e.code==='KeyR'){if(!e.repeat)replay();return}
  if(run.free&&e.code==='Space'){e.preventDefault();press(e.code,'slide');return}
  if(keys[e.code]){e.preventDefault();if(!e.repeat)press(e.code,keys[e.code])}
};
window.onkeyup=e=>lift(e.code);
function away(){release();if(run?.phase==='running'&&!dialog.open)review()}
window.onblur=away;
document.onvisibilitychange=()=>{if(document.hidden)away()};
let last=performance.now(),debt=0,courseKey,record,ghost;
function mode(r){
  run=r;release();layers(false);selection(null);
  document.body.classList.toggle('playing',!!run);main.classList.toggle('race',!!run);
  $('explore').setAttribute('aria-pressed',String(!run));$('play').setAttribute('aria-pressed',String(!!run));
  $('tools').hidden=$('plan').hidden=!!run;$('hud').hidden=!run;$('toast').hidden=true;
  main.classList.toggle('roaming',!!run?.free);
  $('radar').hidden=!run?.free;
  $('turnIcon').hidden=!!run?.free;
  hint.innerHTML=run?.free?'WASD · hold Go + drag to steer · brake to reverse':raceHint;
  map.show(path,run,run?null:alternate);map.draw();
  toggle3D(want3D&&!!run);
  if(!run){
    if(activeRun)put('goText',activeRun.phase==='running'?'Resume run':'Review run');
    return;
  }
  activeRun=run;debt=0;last=performance.now();
  put('raceName',path.boat?'Harbor slalom':$('name').textContent+' · '+metres(path.length));
  put('how',path.turns.length?'Queue left or right. Brake to enter at '+(path.boat?'90':'72')+' km/h or less.':'Sprint to B. Lowest time wins.');
  put('vehicle',path.boat?'BOAT  /  SLALOM':'CAR  /  SPRINT');
  put('best',ghost?'Orange dot · pace to beat '+time(ghost.score):record?'Personal best · '+time(record):'');
  if(run.free){
    put('vehicle',path.boat?'BOAT / FREE':'CAR / FREE');
    put('best','');put('how','WASD or left stick + triggers');
    $('feedback').hidden=true;$('target').style.color='';
  }
  hud();if(!renderer)$('map').focus({preventScroll:true});
  if(['finished','limit'].includes(run.phase))review();
}
function start(){
  if(!path){choose();return}
  if(run){if(run.phase!=='ready')review();return}
  if(selecting){selection(null)}
  if(!activeRun){
    let hash=1;
    for(let p of path.points)for(let n of [p.x,p.z])hash=(Math.imul(hash,31)+Math.round(n*100))|0;
    courseKey='arxiviq.best.v1.'+(path.boat?'b':'c')+hash;record=0;
    try{record=Number(localStorage.getItem(courseKey))||0}catch{}
  }
  const session=activeRun||Practice.start(path);
  if(!activeRun)session.timing=Playtest.timing();
  if(!activeRun&&ghost)session.ghost=ghost.points;
  if(!activeRun&&free){
    Roam.start(session,path,graph);delete session.ghost;
    if(graph){
      session.streets=new Path2D();
      for(const road of graph.roads)road.points.forEach((p,i)=>i?session.streets.lineTo(p.x,p.z):session.streets.moveTo(p.x,p.z));
    }
  }
  mode(session);
}
function replay(){if(dialog.open)close();activeRun=run=null;start()}
$('go').onclick=$('play').onclick=start;
$('flagRun').onclick=flagRun;
$('explore').onclick=()=>{if(!path){choose();return}if(run?.phase==='ready')activeRun=null;mode(null)};
$('pause').onclick=()=>review();
let shown;
function hud(){
  if(run.free)return roamHud();
  const g=path.turns[run.next],e=run.events.at(-1);
  $('intro').hidden=run.phase!=='ready';
  put('clock',time(Practice.score(run)));put('speed',Math.ceil(3.6*run.v));
  put('remain',metres(path.length-run.s)+' left');put('clean',path.turns.length?run.good+'/'+path.turns.length+' clean':'Sprint');
  $('progress').firstElementChild.style.width=run.s/path.length*100+'%';
  const side=g?.side||'pin';
  if(side!==shown){shown=side;$('turnIcon').innerHTML=icon(side)}
  put('callout',g?(side==='left'?'Left':'Right')+' in '+Math.ceil(g.s-run.s)+' m':'Finish at B');
  put('target',!g?'Go for time':(run.queued?run.queued+' set':innerWidth<=740?'Tap to queue':'A / D to queue')+' · ≤ '+(path.boat?90:72)+' km/h');
  $('target').style.color=g&&run.v>(path.boat?25:20)?'#ffad79':'';
  $('feedback').hidden=!e||run.ticks-e.tick>115;
  if(e)put('feedback',!e.penalty?'Clean turn':(e.penalty===3?'Too fast':e.penalty===7?'Missed + fast':'Missed turn')+' · +'+e.penalty+' s');
}
function flagRun(){
  if(!run)return;
  modal('Flag a moment',
    '<p>Paused at '+metres(run.s)+'. What did you notice?</p>'+
    '<div id="tags" role="group" aria-label="Feedback category"></div>'+
    '<label for="note">Quick note <small>Optional · avoid personal details</small></label>'+
    '<textarea id="note" maxlength="360" placeholder="What happened? What did you expect?"></textarea>'+
    '<details><summary>Preview report</summary><pre id="summary"></pre></details>'+
    '<small id="status" role="status">Copy and paste into our chat. No coordinates or motion files are included.</small>');
  const session=run;
  function update(){
    session.note=$('note').value;
    for(const b of $('tags').children)b.setAttribute('aria-pressed',String(b.textContent===session.tag));
    put('summary',(session.free?['Free roam',source,session.tag,metres(session.s),session.found+' beacons',Math.round(session.timing.longest*1000)+' ms longest frame',session.note].join(' · '):Playtest.report(session,path,source,session.tag,session.note,innerWidth,innerHeight))+'\n'+diagnostics());
  }
  session.tag||='Controls';
  for(const title of ['Controls','Map','Speed','Stutter','Fun','Other']){
    const tag=document.createElement('button');
    tag.textContent=title;tag.onclick=()=>{session.tag=title;update()};
    $('tags').append(tag);
  }
  $('note').value=session.note||'';$('note').oninput=update;update();
  action('Copy report',null,'flag',async()=>{
    const field=$('summary'),status=$('status');
    try{
      await navigator.clipboard.writeText(field.textContent);
      status.textContent='Copied. Paste it into chat when you’re ready.';
    }catch{
      field.parentElement.open=true;
      const selection=window.getSelection();
      if(selection){selection.removeAllRanges();selection.selectAllChildren(field)}
      status.textContent='Use your device’s Copy command on the selected report.';
    }
  },true);
  action(['limit','finished'].includes(session.phase)?'Back to results':'Resume',null,'play',()=>{if(['limit','finished'].includes(session.phase))review();else close()});
  if(navigator.share)action('Share report',null,'stack',async()=>{
    const status=$('status');
    try{await navigator.share({text:$('summary').textContent})}catch(e){if(e.name!=='AbortError')status.textContent='Sharing is unavailable. Use Copy report instead.'}
  });
}
function review(stalled=false){
  if(run.free){
    modal('Free roam','<p>Steer with A/D, arrows, the touch pad or a gamepad left stick. Use W or RT to accelerate and S or LT to brake and reverse. Steer and hold Space or X with throttle to drift. C cycles cameras. Drag the scene to look around. R resets.</p><p>Visit orange beacons in any order. The orange square on the radar marks the edge of this area.</p>');
    action('Resume',null,'play',close,true);
    action('Watch a test driver','Choose a pilot · steer to take over','compass',()=>{
      modal('Test drivers','<p>Experimental simulated players. Any driving input takes over. Each starts at spawn.</p>');
      Pilots.profiles.forEach(([name],id)=>{
        if((id>=5)!==path.boat)return;
        action(name,null,'play',()=>{
          replay();run.pilot=Pilots.create(id,undefined,undefined,graph);
          put('vehicle','AI / '+name);
        });
      });
    });
    action('Reset vehicle','Restart at spawn · clears beacons','reset',replay);
    action('New area','Choose a scene or generate another place','stack',()=>choose());
    action('Timed challenge','Switch to the guided course','flag',()=>switchMode(false));
    action('Flag a moment',null,'flag',flagRun);
    return;
  }
  const done=run.phase==='finished',ended=done||run.phase==='limit',score=Practice.score(run);
  const pb=done&&(!record||score<record);
  if(done&&(!ghost||score<ghost.score)){
    // Keep the best attempt in RAM for immediate retries. Penalty time
    // appears as a wait at each turn on the reference timeline.
    const points=[];let gate=0;
    run.samples.forEach(([x,z],i)=>{
      const pt={x,z};points.push(pt);
      if(run.events[gate]?.tick===i){
        const hold=run.events[gate++].penalty*60;
        for(let j=0;j<hold;j++)points.push(pt);
      }
    });
    ghost={score,points};
  }
  if(pb){record=score;try{localStorage.setItem(courseKey,String(record))}catch{}}
  modal(done?'Finish · '+metres(run.s):ended?'Time limit':stalled?'Paused after a long frame':'Paused',
    '<div class="result">'+time(score)+'</div><p>'+time(run.ticks/60)+' driving · +'+run.penalty+' s penalties<br>'+(run.next?run.good+' of '+run.next+' clean turns · ':'')+Math.ceil(run.peak*3.6)+' km/h peak</p>'+
    (pb?'<p>New personal best</p>':record?'<p>Best · '+time(record)+'</p>':'')+
    (run.events.length?'<details><summary>Turn by turn</summary>'+run.events.map((e,i)=>'<p>'+(i+1)+' · '+e.expected+' · '+e.kph+' km/h · '+(!e.penalty?'clean':(e.penalty===7?'missed + fast':e.penalty===3?'fast':'missed')+' +'+e.penalty+' s')+'</p>').join('')+'</details>':''));
  action(done?'Race my ghost':ended?'Try again':'Resume',null,'play',ended?replay:close,true);
  action('Free roam','Leave the challenge and steer freely','compass',()=>switchMode(true));
  action('Flag a moment','Copy a short report for feedback','flag',flagRun);
  if(!ended&&run.ticks)action('Restart','Start this route over','reset',replay);
  action('Explore route','Keep this run until the route changes','compass',()=>{close();$('explore').click()});
  if(run.ticks)action('Export run','Local motion samples · JSON · 60 Hz','download',()=>download(Practice.recording(run,path,source),'run.json'));
}
// Keep input and fixed-step motion responsive while the GPU presents a slow frame.
// Never advance a hidden or paused session or replay a suspended tab's backlog.
let previousStep=0,freeDebt=0,driving=null;
function driveStep(){
  const now=performance.now();
  if(!run?.free||dialog.open||document.hidden||!document.hasFocus()){
    previousStep=0;freeDebt=0;return;
  }
  if(driving!==run){driving=run;previousStep=0;freeDebt=0}
  const elapsed=previousStep?(now-previousStep)/1000:0;
  previousStep=now;
  let cmd=input();
  if(run.pilot){
    if(cmd.gas||cmd.turn||cmd.brake||cmd.slide){run.pilot=null;put('vehicle',path.boat?'Boat / Free':'Car / Free')}
    else cmd=run.pilot(Pilots.observe(run));
  }
  if(!look&&run.orbit)run.orbit=Math.abs(run.orbit)<.001?0:run.orbit*.91;
  if(elapsed>.25){freeDebt=0;return}
  if(run.phase==='ready'&&!cmd.gas&&!cmd.brake)return;
  freeDebt+=elapsed;
  while(freeDebt>=1/60){Roam.step(run,cmd);freeDebt-=1/60}
}
setInterval(driveStep,1000/60);
function frame(now){
  if(run?.free&&!dialog.open&&!document.hidden){
    if(run.phase==='running'){
      if(Playtest.measure(run.timing,(now-last)/1000)<0)renderer?.reduce();
      hud();if(!renderer)map.refresh();
    }
  }else if(run&&!dialog.open&&!document.hidden&&(run.phase==='running'||(run.phase==='ready'&&pressed('gas')))){
    const delta=Playtest.measure(run.timing,(now-last)/1000);
    if(delta<0){
      if(renderer)renderer.reduce();
      review(true);last=now;debt=0;requestAnimationFrame(frame);return;
    }
    debt+=delta;
    const before=run.next,gas=pressed('gas'),brake=pressed('brake');
    while(debt>=1/60){Practice.tick(run,path,gas,brake);debt-=1/60}
    if(before!==run.next)paintControls();
    if(run.free){
    put('vehicle',path.boat?'BOAT / FREE':'CAR / FREE');
    put('best','');put('how','WASD or left stick + triggers');
    $('feedback').hidden=true;$('target').style.color='';
  }
  hud();if(!renderer)map.refresh();
    if(['finished','limit'].includes(run.phase))review();
  }
  last=now;drawWorld();requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
const search=new URLSearchParams(location.search);
$('plan').hidden=$('tools').hidden=true;
startScene(search.get('scene')==='atlas'?'atlas':search.get('scene')==='harbor'?'harbor':'midtown')
  .then(()=>{if(path&&(search.get('play')==='1'||location.hash==='#play'))start()});
})();
