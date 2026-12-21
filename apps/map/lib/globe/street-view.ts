// A second camera for the same NYC simulation. Only geometry from the
// loaded district is drawn. No tile server, extra physics or DOM overlays.
import { lonLatToEnu, type MidtownScene, type TrafficWorld } from "./traffic";
import type { Fleet } from "./pilots";
import { drawVehicle } from "./vehicle-art";
import { drawRiver } from "./river-art";

type Pt = {x:number; z:number};
const roofs = ["#8193a2","#bba994","#a4b1af","#939cab","#ccac8c","#acada6"];
const leaves = ["#47785c","#456b58","#62936b","#618555"];
function path(points:Pt[], closed=false) {
  const p = new Path2D();
  for (const a of points) p.lineTo(a.x,a.z);
  if (closed) p.closePath();
  const xs = points.map(a=>a.x), zs = points.map(a=>a.z);
  const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...zs), bottom=Math.max(...zs);
  return {p, points, cx:(left+right)/2, cz:(top+bottom)/2, width:right-left, height:bottom-top,
    near:(x:number,z:number,r:number)=> left<x+r && right>x-r && top<z+r && bottom>z-r};
}
function layout(scene:MidtownScene) {
  const point = ([lon,lat]:number[])=>lonLatToEnu(scene.origin,lon,lat);
  const roads=scene.roads.filter(r=>r.coordinates.length>1).map(r=>({
    ...path(r.coordinates.map(point)), one:r.oneway==="forward",
    half:r.highway==="service"?2.8:/primary|secondary|trunk/.test(r.highway||"")?6.2:4.2,
  }));
  const blocks=scene.buildings.filter(b=>b.rings[0]?.length>=4).map((b,i)=>{
    const a=path(b.rings[0].map(point),true);
    for(const hole of b.rings.slice(1)) a.p.addPath(path(hole.map(point),true).p);
    return {...a,i};
  });
  return {roads,blocks};
}

type Ctx = CanvasRenderingContext2D;
function city(c:Ctx, geometry:ReturnType<typeof layout>, x:number,z:number,r:number) {
  c.fillStyle="#8f9c98"; c.fillRect(x-r,z-r,2*r,2*r);
  const blocks=geometry.blocks.filter(a=>a.near(x,z,r));
  const roads=geometry.roads.filter(a=>a.near(x,z,r+10));
  c.lineCap="round"; c.lineJoin="round";
  // Pavement and curb underlays join without closing individual intersections.
  for(const [extra,paint] of [[6,"#c1bfb0"],[1,"#e0ddc9"],[0,"#364452"]] as const) {
    c.strokeStyle=paint;
    for(const a of roads) { c.lineWidth=a.half*2+extra; c.stroke(a.p); }
  }
  c.lineCap="butt"; c.setLineDash([3,4]); c.lineWidth=.17;
  for (const a of roads) {
    c.strokeStyle=a.one?"#f3f0d9aa":"#e8b351"; c.stroke(a.p);
  }
  c.setLineDash([]);
  for(const a of roads) {
    for(let i=1;i<a.points.length;i++) {
      const u=a.points[i-1],v=a.points[i];
      const len=Math.hypot(u.x-v.x,u.z-v.z);
      if(len<23 || Math.abs(u.x-x)>r+len || Math.abs(u.z-z)>r+len) continue;
      c.save(); c.translate(u.x,u.z); c.rotate(Math.atan2(v.z-u.z,v.x-u.x));
      const h=a.half;
      c.fillStyle="#e5ebdfb0";
      for(const t of [9,len-11]) {
        for(let y=-h+.5;y<h-.4;y+=.92) c.fillRect(t,y,2.4,.43);
      }
      for(let t=15;t<len-13;t+=24) {
        if(a.one){
          c.fillStyle="#ffffff8a"; c.fillRect(t,1.8,2,.22);
          c.beginPath(); c.moveTo(t+2.8,1.91);c.lineTo(t+1.6,1.3);c.lineTo(t+1.6,2.5);c.fill();
        }
        for(const side of [-1,1]) {
          const y=(h+1.65)*side;
          for(let j=0;j<3;j++){
            c.fillStyle=j===0?"#21303760":j===1?leaves[i%4]:"#93b579";
            c.beginPath();c.arc(t+[1,0,-.42][j],y+[1,0,-.46][j],[1.8,1.55,.86][j],0,Math.PI*2);c.fill();
          }
        }
      }
      c.restore();
    }
  }
  c.save(); c.translate(3.6,4.6); c.fillStyle="#12233155";
  for (const a of blocks)c.fill(a.p,"evenodd");
  c.restore();
  for(const {p,i,width,height,cx,cz,points} of blocks){
    c.fillStyle="#465666"; c.fill(p,"evenodd");
    c.strokeStyle="#24313f"; c.lineWidth=.36;c.stroke(p);
    c.save(); c.translate(-.72,-.95);
    c.fillStyle=roofs[i%roofs.length];c.fill(p,"evenodd");
    c.strokeStyle="#ebe4cd";c.lineWidth=.32;c.stroke(p);
    if(Math.min(width,height)>7) {
      c.clip(p,"evenodd");
      c.strokeStyle="#2938424d"; c.lineWidth=1.2; c.stroke(p);
      c.translate(cx,cz); c.rotate(Math.atan2(points[1].z-points[0].z,points[1].x-points[0].x));
      c.fillStyle="#2834405e";c.fillRect(-2,-1,6,4);
      c.fillStyle="#d9d7c8";c.fillRect(-3,-2,6,4);
      for(const t of [-1.3,1.3]){
        c.fillStyle="#526271";c.beginPath();c.arc(t,0,1.05,0,Math.PI*2);c.fill();
        c.fillStyle="#829397";c.beginPath();c.arc(t,0,.52,0,Math.PI*2);c.fill();
      }
      if (width>20 && i%3===0) {
        c.fillStyle="#344f67";
        for(let k=0;k<4;k++) for(let n=0;n<3;n++)c.fillRect(5+k*2.25,-3+n*2,2,1.77);
      }
    }
    c.restore();
  }
}

export function makeStreetView(scene:MidtownScene) {
  const geometry=layout(scene);
  let last=-1, angle=0, time=0;
  // Static city layer cached to an offscreen bitmap in world space.
  // Redrawn only when the camera leaves the cached margin, the scale
  // bucket changes, or the canvas resizes — parked/slow frames are one
  // drawImage plus vehicles instead of ~1,600 city draw calls.
  let cache:HTMLCanvasElement|null=null, cacheCx=0, cacheCz=0, cacheR=0, cacheScale=0, cacheW=0, cacheH=0;
  const stats={frames:0, cityRedraws:0};
  const draw=(canvas:HTMLCanvasElement,world:TrafficWorld,fleet:Fleet,now:number)=>{
    const c=canvas.getContext("2d");
    if(!c) return false;
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if(!w||!h) return false;
    stats.frames++;
    const pixel=Math.min(1.5, window.devicePixelRatio||1, 1800/Math.max(w,h));
    const W=Math.round(w*pixel), H=Math.round(h*pixel);
    if(canvas.width!==W || canvas.height!==H) {canvas.width=W;canvas.height=H;}
    const focus=fleet.vehicles[fleet.spectate], boat=focus.id>=6;
    const {x,z,heading,speed}=focus.state;
    const delta=heading-angle;
    angle=focus.id!==last?heading:angle+Math.atan2(Math.sin(delta),Math.cos(delta))*(1-Math.exp(-(now-time)/130));
    last=focus.id; time=now;
    const scale=Math.max(5,Math.min(11,Math.min(w,h)/65))/(boat?1.7:1+Math.abs(speed)/65);
    const radius=Math.hypot(w*.55,h*.72)/scale+8;
    // Look ahead toward travel so fast driving shows road, not roof behind.
    const look=Math.max(-14,Math.min(30,speed*0.95));
    const cx=x+Math.sin(focus.state.travel)*look, cz=z-Math.cos(focus.state.travel)*look;
    c.save(); c.setTransform(pixel,0,0,pixel,0,0);
    c.translate(w/2,h*.62);c.scale(scale,scale);c.rotate(-angle);c.translate(-cx,-cz);
    if(boat)drawRiver(c,world,cx,cz,fleet.tick,radius);
    else {
      const margin=90, R=radius+margin;
      const stale=!cache || Math.hypot(cx-cacheCx,cz-cacheCz)>margin*0.55 ||
        Math.abs(scale-cacheScale)/cacheScale>0.12 || W!==cacheW || H!==cacheH || R>cacheR+1;
      if(stale){
        cache??=document.createElement("canvas");
        const px=Math.min(2048,Math.ceil(2*R*scale*pixel));
        if(cache.width!==px||cache.height!==px){cache.width=px;cache.height=px;}
        const cc=cache.getContext("2d");
        if(cc){
          const cs=px/(2*R);
          cc.setTransform(cs,0,0,cs,px/2-cx*cs,px/2-cz*cs);
          city(cc,geometry,cx,cz,R);
          cacheCx=cx;cacheCz=cz;cacheR=R;cacheScale=scale;cacheW=W;cacheH=H;
          stats.cityRedraws++;
        }
      }
      if(cache) c.drawImage(cache,cacheCx-cacheR,cacheCz-cacheR,2*cacheR,2*cacheR);
      else city(c,geometry,cx,cz,radius);
    }
    for(const v of fleet.vehicles){
      const s=v.state;
      if(Math.abs(s.x-cx)>radius+40||Math.abs(s.z-cz)>radius+40)continue;
      c.save();c.translate(s.x,s.z);c.rotate(s.heading);
      drawVehicle(c,v,v.id>=6,v===focus,fleet.tick);c.restore();
      // Every vehicle labelled; focus gets name + speed callout.
      c.save(); c.translate(s.x,s.z);c.rotate(angle);c.scale(1/scale,1/scale);
      c.font="bold 12px system-ui";c.textAlign="center";
      const label=v===focus?`${v.name} · ${Math.round(Math.abs(s.speed)*3.6)} km/h`:v.name;
      const tw=Math.ceil(c.measureText(label).width)+16;
      c.fillStyle=v===focus?"#0b3b4add":"#122033dd";
      c.beginPath();c.roundRect(-tw/2,-49,tw,20,10);c.fill();
      if(v===focus){c.strokeStyle="#7dd3fc";c.lineWidth=1.5;c.stroke();}
      c.fillStyle="#fff";c.fillText(label,0,-35);c.restore();
    }
    c.restore();
    // Honest orientation aid (scene has no road names): compass + district.
    c.save();c.setTransform(pixel,0,0,pixel,0,0);
    c.translate(w-34,h-34);c.rotate(-angle);
    c.fillStyle="#122033cc";c.beginPath();c.arc(0,0,17,0,Math.PI*2);c.fill();
    c.fillStyle="#f87171";c.beginPath();c.moveTo(0,-13);c.lineTo(4,3);c.lineTo(-4,3);c.closePath();c.fill();
    c.rotate(angle);c.fillStyle="#fff";c.font="bold 10px system-ui";c.textAlign="center";c.fillText("N",0,-19);
    c.restore();
    return true;
  };
  return Object.assign(draw,{stats});
}
