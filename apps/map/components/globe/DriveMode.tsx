"use client";
// Free driving on the live main globe with seven autonomous pilots:
// no navigation, no area boundary — existing imagery/building tile
// streaming keeps working under all eight vehicles. Vehicles are
// model-free Cesium primitives with labels. Spectate any vehicle, take
// over a pilot in place, release it back to AI, return to your own car.
// Exit restores the prior camera + inputs and removes every entity.
import { useEffect, useRef, useState } from "react";
import { hudsonClock } from "@/lib/globe/hudson-clock";
import { createRunLog } from "@/lib/globe/run-log";
import { makeStreetView } from "@/lib/globe/street-view";
import { createHudson, hudsonAssets } from "@/lib/globe/hudson";
import { drawMiniMap } from "@/lib/globe/mini-map";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import {
  IDLE_INPUT, enuToLonLat, gamepadToInput, mergeInputs,
  type DriveInput, type DriveState,
} from "@/lib/globe/drive";
import { InputLatch } from "@/lib/globe/input-latch";
import { createFleet, release, spectate, stepFleet, takeover, type Fleet, type Vehicle } from "@/lib/globe/pilots";
import {
  buildTrafficWorld, createWaterfrontWorld, createWaterfrontFleet, coverageFraction, createTrafficFleet, gatedHumanInput, isOutsideCoverage,
  recoverVehicle, releaseTraffic, switchTrafficDriver, stepTraffic, BOAT_IDS,
  type MidtownScene, type TrafficFleet, type TrafficWorld,
} from "@/lib/globe/traffic";

// Midtown scene fetched once, same-origin (OSM contributors, ODbL).
let midtownCache: Promise<MidtownScene> | null = null;
function loadMidtown(): Promise<MidtownScene> {
  midtownCache ??= fetch("/practice/midtown.json").then((r) => {
    if (!r.ok) throw new Error(`midtown ${r.status}`);
    return r.json() as Promise<MidtownScene>;
  }).catch((e) => { midtownCache = null; throw e; });
  return midtownCache;
}
import { useDrive } from "@/lib/store/drive";
// Built world + street layout cached module-level: mode restarts reuse
// them instead of rebuilding (~356 ms) on every Play/restart.
let trafficCache: { scene: MidtownScene; world: TrafficWorld; drawStreet: ReturnType<typeof makeStreetView> } | null = null;

// Per-pointer input + short-tap latch shared with the rAF loop.
const latch = new InputLatch();
const clearTouch = () => latch.clear();

export default function DriveMode() {
  const active = useDrive((s) => s.active);
  const camera = useDrive((s) => s.camera);
  const stop = useDrive((s) => s.stop);
  const cycleCamera = useDrive((s) => s.cycleCamera);
  const [roster, setRoster] = useState<Array<{ name: string; color: string; kmh: number }>>([]);
  const [focus, setFocus] = useState({ spectate: 0, controlled: 0 });
  const [mode, setMode] = useState<"nyc" | "free" | "hudson">("nyc");
  const [waterView, setWaterView] = useState<"3D" | "Hudson" | "District" | null>(null);
  const launched = useRef(false);
  useEffect(() => {
    if (launched.current || new URLSearchParams(location.search).get("play") !== "hudson") return;
    launched.current = true;
    queueMicrotask(() => { setMode("hudson"); useDrive.getState().start(); });
  }, []);
  useEffect(() => { // retain ?play=hudson while Hudson active; Exit/mode clears it
    const url = new URL(location.href);
    const cur = url.searchParams.get("play");
    if (active && mode === "hudson") { if (cur === "hudson") return; url.searchParams.set("play", "hudson"); }
    else if (cur === "hudson") url.searchParams.delete("play");
    else return;
    history.replaceState(history.state, "", url);
  }, [active, mode]);
  const [session, setSession] = useState(0);
  const [status, setStatus] = useState("");
  const [waiting, setWaiting] = useState(false); // Play queued before globe ready
  const [fleetOpen, setFleetOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const streetCanvas = useRef<HTMLCanvasElement | null>(null);
  const changeView = useRef<(() => void) | null>(null);
  const flight = useRef<((enable:boolean)=>void) | null>(null);
  const magnify = useRef<((factor:number)=>number) | null>(null);
  const [flying,setFlying]=useState(false);
  const [hasDepth,setHasDepth] = useState(false);
  const closeView = useRef<(() => void) | null>(null);
  const [illustrated, setIllustrated] = useState(false);
  const mapRef = useRef<HTMLCanvasElement | null>(null);
  const runRef = useRef<ReturnType<typeof createRunLog> | null>(null);
  const [run, setRun] = useState<ReturnType<ReturnType<typeof createRunLog>["hud"]> | null>(null);
  const worldRef = useRef<TrafficWorld | null>(null);
  const saveRun = () => {
    const capture = runRef.current?.exportGeoJSON();
    const data = capture && mode === "hudson" && worldRef.current?.waterfront
      ? { ...capture, district:"hudson-v1", scenarioSeed:7 } : capture;
    if (!data?.features.length) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type:"application/geo+json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "arxiviq-" + (mode === "hudson" ? "hudson" : data.scene) + "-run.geojson";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  const [outside, setOutside] = useState(false);
  const [nearEdge, setNearEdge] = useState(false);
  const resetCamRef = useRef(false);
  const savedRef = useRef<{ position: ReturnType<typeof Object>; heading: number; pitch: number; roll: number } | null>(null);
  const restart = (m: typeof mode) => { clearInputsRef.current(); setRun(null); setOutside(false); setToolsOpen(false); setFleetOpen(false); setMode(m); setSession((n) => n + 1); setFocus({ spectate: 0, controlled: 0 }); setRoster([]); };
  const cameraRef = useRef(camera);
  const fleetRef = useRef<Fleet | null>(null);
  const clearInputsRef = useRef<() => void>(clearTouch);
  useEffect(() => { cameraRef.current = camera; }, [camera]);
  const changeDriver = (f:Fleet,id:number) => {
    if (worldRef.current) switchTrafficDriver(f as TrafficFleet,worldRef.current,id);
    else if (id) takeover(f,id);
    else release(f);
  };
  const switchTo = (fn: (f: Fleet) => void) => {
    flight.current?.(false);
    resetCamRef.current = true;
    setFleetOpen(false); setToolsOpen(false);
    runRef.current?.split();
    if (fleetRef.current) fn(fleetRef.current);
    clearInputsRef.current(); // never carry stuck inputs across a switch
    if (fleetRef.current) {
      setFocus({ spectate: fleetRef.current.spectate, controlled: fleetRef.current.controlled });
    }
  };

  useEffect(() => {
    if (!active) { savedRef.current = null; return; }
    queueMicrotask(() => {
      setFlying(false); setHasDepth(false); setStatus(""); setRun(null); setRoster([]); setOutside(false); setNearEdge(false); setWaterView(null);
      setToolsOpen(false); setFleetOpen(false);
    });
    const viewer = getViewer();
    if (!viewer) {
      // Queue the Play intent with visible feedback; auto-start when ready.
      const show = setTimeout(() => setWaiting(true), 0);
      const poll = setInterval(() => {
        if (getViewer()) { clearInterval(poll); setWaiting(false); setSession((n) => n + 1); }
      }, 200);
      return () => { clearTimeout(show); clearInterval(poll); };
    }
    const Cesium = getCesium();
    const cam = viewer.camera;
    const saved = (savedRef.current ?? { position: cam.position.clone(), heading: cam.heading, pitch: cam.pitch, roll: cam.roll }) as { position: typeof cam.position; heading: number; pitch: number; roll: number };
    savedRef.current = saved as never;
    const abort = new AbortController();
    let cancelled = false;
    let hudson: ReturnType<typeof createHudson> | null = null;
    let waterCamera = 0;
    let useDepth = false;
    let cleanup: (() => void) | null = null;
    const setup = async (): Promise<(() => void) | null> => {
    const controller = viewer.scene.screenSpaceCameraController;
    const centre = cam.pickEllipsoid(
      new Cesium.Cartesian2(viewer.canvas.clientWidth / 2, viewer.canvas.clientHeight / 2),
      viewer.scene.globe.ellipsoid,
    );
    const carto = centre ? Cesium.Cartographic.fromCartesian(centre) : cam.positionCartographic;
    let originLon = Cesium.Math.toDegrees(carto.longitude);
    let originLat = Cesium.Math.toDegrees(carto.latitude);
    let drawStreet: ReturnType<typeof makeStreetView> | null = null;
    let world: TrafficWorld | null = null;
    let fleet: Fleet;
    if (mode !== "free") {
      setStatus(mode === "hudson" ? "Loading Hudson waterfront…" : "Loading NYC traffic…");
      try {
        const scene = await loadMidtown();
        if (cancelled) return null;
        if (trafficCache?.scene !== scene) {
          trafficCache = { scene, world: buildTrafficWorld(scene), drawStreet: makeStreetView(scene) };
        }
        world = trafficCache.world;
        drawStreet = trafficCache.drawStreet;
        originLon = scene.origin.lon; originLat = scene.origin.lat;
        if (mode === "hudson") {
          const assets = await hudsonAssets(abort.signal).catch(error => {
            if (!cancelled) console.warn("Hudson aerial load failed", error);
            return null;
          });
          if (cancelled) { assets?.image.close(); return null; }
          try {
            world = createWaterfrontWorld(world, assets?.buildings);
            fleet = createWaterfrontFleet(world, 7);
            if (assets) {
              try { hudson = createHudson(world, assets); }
              catch (error) { assets.image.close(); console.warn("Hudson renderer setup failed", error); }
            }
          } catch (error) { assets?.image.close(); throw error; }
          useDepth = !!hudson?.hasDepth; setHasDepth(useDepth);
          setWaterView(hudson ? (useDepth ? "3D" : "Hudson") : null);
          setStatus(hudson ? (hudson.measured ? "Hudson · LiDAR · © NYC DoITT / OTI · © OpenStreetMap contributors" : "Hudson preview · © NYC OTI · © OpenStreetMap contributors") : "Hudson · photo unavailable · © OpenStreetMap contributors");
        } else {
          fleet = createTrafficFleet(world, 7);
          setStatus("NYC traffic · © OpenStreetMap contributors (ODbL), partial coverage");
        }
      } catch {
        if (cancelled) return null;
        fleet = createFleet(7, cam.heading);
        world = null;
        drawStreet = null;
        setStatus("NYC scene failed to load — free driving here");
      }
    } else {
      fleet = createFleet(7, cam.heading);
      setStatus("Free driving here");
    }
    const savedInputs = {
      rotate: controller.enableRotate, translate: controller.enableTranslate,
      zoom: controller.enableZoom, tilt: controller.enableTilt, look: controller.enableLook,
    };
    controller.enableRotate = controller.enableTranslate = controller.enableZoom =
      controller.enableTilt = controller.enableLook = false;

    cam.cancelFlight();
    const log = createRunLog(originLon, originLat, !!world, !!world?.waterfront);
    runRef.current = log;
    fleetRef.current = fleet;
    worldRef.current = world;

    const dark = Cesium.Color.fromCssColorString("#1c1f24");
    const glass = Cesium.Color.fromCssColorString("#9fd4e8").withAlpha(0.85);
    const mk = (options: Record<string, unknown>) => viewer.entities.add(options as never);
    interface Rig {
      vehicle: Vehicle; groundH: number; sampling: boolean;
      parts: Array<{ entity: ReturnType<typeof mk>; fwd: number; right: number; up: number; pitch?: number; roll?: number }>;
      label: ReturnType<typeof mk>;
    }
    const rigs: Rig[] = fleet.vehicles.map((vehicle) => {
      const paint = Cesium.Color.fromCssColorString(vehicle.color);
      const isBoatRig = world !== null && BOAT_IDS.includes(vehicle.id);
      if (isBoatRig) {
        // Distinct hulls: Skipper sailboat, Rescue patrol boat.
        const hull: Rig["parts"] = [
          { entity: mk({ box: { dimensions: new Cesium.Cartesian3(3.4, 11, 1.5), material: paint } }), fwd: 0, right: 0, up: 0.8 },
          { entity: mk({ cylinder: { length: 4.5, topRadius: 0.05, bottomRadius: 1.65, material: paint } }), fwd: 7.4, right: 0, up: 0.8, pitch: Math.PI / 2 },
          { entity: mk({ ellipse: { semiMajorAxis: 7.5, semiMinorAxis: 2.6, material: Cesium.Color.WHITE.withAlpha(0.22), height: 0 } }), fwd: -1, right: 0, up: 0.12 },
          { entity: mk({ box: { dimensions: new Cesium.Cartesian3(2.4, 3.2, 1.5), material: glass } }), fwd: -0.6, right: 0, up: 2.2 },
        ];
        if (vehicle.name === "Skipper") {
          hull.push({ entity: mk({ cylinder: { length: 9, topRadius: 0.09, bottomRadius: 0.09, material: dark } }), fwd: 1.2, right: 0, up: 5.6 });
          hull.push({ entity: mk({ box: { dimensions: new Cesium.Cartesian3(0.06, 3.6, 6.4), material: Cesium.Color.WHITE.withAlpha(0.92) } }), fwd: -0.4, right: 0.25, up: 5.4 });
        } else {
          hull.push({ entity: mk({ box: { dimensions: new Cesium.Cartesian3(2.6, 0.5, 0.4), material: Cesium.Color.fromCssColorString("#ff2a1e") } }), fwd: -0.6, right: 0, up: 3.2 });
          hull.push({ entity: mk({ box: { dimensions: new Cesium.Cartesian3(3.5, 10.6, 0.35), material: Cesium.Color.WHITE } }), fwd: 0, right: 0, up: 1.65 });
        }
        const label = mk({ label: { text: vehicle.name, font: "600 13px sans-serif", fillColor: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK, outlineWidth: 3, style: Cesium.LabelStyle.FILL_AND_OUTLINE, verticalOrigin: Cesium.VerticalOrigin.BOTTOM, pixelOffset: new Cesium.Cartesian2(0, -26), disableDepthTestDistance: 600 } });
        return { vehicle, groundH: 0, sampling: false, parts: hull, label };
      }
      const parts: Rig["parts"] = [
        { entity: mk({ box: { dimensions: new Cesium.Cartesian3(1.9, 4.4, 0.62), material: paint } }), fwd: 0, right: 0, up: 0.62 },
        { entity: mk({ box: { dimensions: new Cesium.Cartesian3(1.7, 2.1, 0.55), material: glass } }), fwd: -0.15, right: 0, up: 1.18 },
        { entity: mk({ ellipse: { semiMajorAxis: 2.9, semiMinorAxis: 1.5, material: Cesium.Color.BLACK.withAlpha(0.38), height: 0 } }), fwd: 0, right: 0, up: 0.04 },
      ];
      for (let i = 0; i < 4; i++) {
        parts.push({
          entity: mk({ cylinder: { length: 0.32, topRadius: 0.34, bottomRadius: 0.34, material: dark } }),
          fwd: i < 2 ? 1.45 : -1.45, right: i % 2 ? 0.88 : -0.88, up: 0.34, roll: Math.PI / 2,
        });
      }
      for (let i = 0; i < 2; i++) {
        parts.push({
          entity: mk({ cylinder: { length: 9, topRadius: 0.09, bottomRadius: 1.15, material: Cesium.Color.fromCssColorString("#ffe9a8").withAlpha(0.16) } }),
          fwd: 6.4, right: i ? 0.62 : -0.62, up: 0.55, pitch: Math.PI / 2 - 0.045,
        });
        parts.push({
          entity: mk({ box: { dimensions: new Cesium.Cartesian3(0.42, 0.08, 0.16), material: Cesium.Color.fromCssColorString("#ff2a1e") } }),
          fwd: -2.22, right: i ? 0.6 : -0.6, up: 0.78,
        });
      }
      const label = mk({
        label: {
          text: vehicle.name, font: "600 13px sans-serif",
          fillColor: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          pixelOffset: new Cesium.Cartesian2(0, -26),
          disableDepthTestDistance: 400,
        },
      });
      return { vehicle, groundH: viewer.scene.globe.getHeight(carto) ?? 0, sampling: false, parts, label };
    });
    const entities = rigs.flatMap((r) => [...r.parts.map((p) => p.entity), r.label]);

    const place = (rig: Rig, entity: Rig["parts"][number]["entity"], fwd: number, right: number, up: number, pitch = 0, roll = 0) => {
      const s: DriveState = rig.vehicle.state;
      const east = s.x + Math.sin(s.heading) * fwd + Math.cos(s.heading) * right;
      const south = s.z - Math.cos(s.heading) * fwd + Math.sin(s.heading) * right;
      const [lon, lat] = enuToLonLat(originLon, originLat, east, south);
      const pos = Cesium.Cartesian3.fromDegrees(lon, lat, rig.groundH + up);
      entity.position = pos as never;
      entity.orientation = Cesium.Transforms.headingPitchRollQuaternion(
        pos, new Cesium.HeadingPitchRoll(s.heading, pitch, roll),
      ) as never;
    };
    let lastView = performance.now();
    let snapFirst = true; // first frame snaps behind vehicle, no stars-only lerp
    const canvas = streetCanvas.current;
    const wasRendering = viewer.useDefaultRenderLoop;
    let onMap = false;
    function setMap(enable: boolean) {
      if (canvas) canvas.style.visibility = enable ? "visible" : "hidden";
      if (enable === onMap) return;
      onMap = enable;
      setIllustrated(enable);
      if (viewer && !viewer.isDestroyed()) {
        viewer.useDefaultRenderLoop = enable ? false : wasRendering;
        if (!enable) {
          snapFirst = true;
          viewer.resize();
          viewer.scene.requestRender();
        }
      }
    }
    // Snapshot only on focus/view changes. A short crossfade avoids a hard
    // jump between the road and the river without moving either actor.
    let lastViewKey="", transition=0;
    let previousFrame:HTMLCanvasElement|null=null;
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)");
    function streetFrame(now: number) {
      if (!world || !canvas || !drawStreet) return false;
      if (hudson && waterCamera < 3) {
        if (!canvas.clientWidth || !canvas.clientHeight) return true;
        try {
          const key=[waterCamera,fleet.spectate,hudson.rig.flying].join("/");
          if(lastViewKey && lastViewKey!==key && onMap && !reduced.matches){
            const snapshot=document.createElement("canvas");
            snapshot.width=canvas.width;snapshot.height=canvas.height;
            snapshot.getContext("2d")?.drawImage(canvas,0,0);
            previousFrame=snapshot;transition=now;
          }
          lastViewKey=key;
          let drawn=false;
          if (waterCamera === 0 && useDepth) {
            drawn=hudson.draw(canvas, fleet, false, true);
            if(!drawn){
              flight.current?.(false);
              useDepth=false;setHasDepth(false);setWaterView("Hudson");
            }
          }
          if(drawn || hudson.draw(canvas, fleet, waterCamera === 1)){
            const elapsed=(now-transition)/240;
            if(elapsed>=1 || reduced.matches)previousFrame=null;
            const ctx=previousFrame && canvas.getContext("2d");
            if(previousFrame && ctx){
              const a=Math.max(0,elapsed);
              ctx.save();ctx.resetTransform();ctx.globalAlpha=1-a*a*(3-2*a);
              ctx.drawImage(previousFrame,0,0,canvas.width,canvas.height);ctx.restore();
            }
            return true;
          }
        } catch {
          flight.current?.(false);useDepth=false;setHasDepth(false);hudson.dispose(); hudson = null; setWaterView(null);
          setStatus("Hudson · illustrated fallback · © OpenStreetMap contributors");
        }
      }
      try { return drawStreet(canvas, world, fleet, now); }
      catch { drawStreet = null; return false; }
    }
    // C cycles the illustrated map, then the three globe camera positions.
    const nextView = () => {
      if(hudson?.rig.flying){flight.current?.(false);return}
      if (onMap && hudson && waterCamera < 3) {
        waterCamera++;
        if (!useDepth && waterCamera === 2) waterCamera++;
        setWaterView(waterCamera === 1 ? "District" : waterCamera === 2 ? "Hudson" : null);
        return;
      }
      if (onMap) {
        setMap(false);
        return;
      }
      if (cameraRef.current === "top" && hudson) {
        waterCamera = 0; setWaterView(useDepth ? "3D" : "Hudson");
      }
      const backToMap = cameraRef.current === "top" && streetFrame(performance.now());
      cycleCamera();
      if (backToMap) setMap(true);
    };
    closeView.current = () => {
      if (!hudson) return;
      waterCamera = 0;
      if (streetFrame(performance.now()) && hudson) {
        setWaterView(useDepth ? "3D" : "Hudson"); setMap(true);
      }
    };
    magnify.current=(factor)=>hudson?.rig.magnify(factor)??1;
    flight.current=(enable)=>{
      if(!hudson || !useDepth || enable===hudson.rig.flying)return;
      latch.clear();log.split();
      hudson.rig.fly(enable?fleet.vehicles[fleet.spectate].state:null);
      setFlying(enable);setToolsOpen(false);setFleetOpen(false);
      if(enable)closeView.current?.();
    };
    changeView.current = nextView;
    // The first successful frame owns the view.
    const render = () => {
      for (const rig of rigs) {
        const s = rig.vehicle.state;
        const bob = world && BOAT_IDS.includes(rig.vehicle.id) ? Math.sin(performance.now() / 700 + rig.vehicle.id) * 0.14 : Math.sin(s.wheelSpin * 2) * 0.012 * Math.min(1, Math.abs(s.speed) / 8);
        for (const p of rig.parts) place(rig, p.entity, p.fwd, p.right, p.up + (p.up > 0.2 ? bob : 0), p.pitch, p.roll);
        place(rig, rig.label, 0, 0, 2.4);
      }
      const watched = rigs[fleet.spectate];
      const s = watched.vehicle.state;
      const mode = cameraRef.current;
      const back = mode === "chase" ? 13 : mode === "hood" ? -0.4 : 0.01;
      const up = mode === "chase" ? 5.2 : mode === "hood" ? 1.35 : 90;
      const east = s.x - Math.sin(s.heading) * back;
      const south = s.z + Math.cos(s.heading) * back;
      const [clon, clat] = enuToLonLat(originLon, originLat, east, south);
      const dest = Cesium.Cartesian3.fromDegrees(clon, clat, watched.groundH + up);
      const now = performance.now();
      const alpha = snapFirst || resetCamRef.current || mode === "hood" ? 1 :
        1 - Math.exp(-Math.max(1, now - lastView) / 95);
      lastView = now;
      snapFirst = false;
      resetCamRef.current = false;
      const smoothed = Cesium.Cartesian3.lerp(cam.position, dest, alpha, new Cesium.Cartesian3());
      cam.setView({
        destination: smoothed,
        orientation: {
          heading: s.heading,
          pitch: Cesium.Math.toRadians(mode === "top" ? -89 : mode === "hood" ? -4 : -17),
          roll: 0,
        },
      });
    };

    const clearInputs = () => { latch.clear(); };
    clearInputsRef.current = clearInputs;
    const onKey = (down: boolean) => (e: KeyboardEvent) => {
      if (down && e.code === "Escape") { stop(); return; }
      if (down && !e.ctrlKey && !e.metaKey && !e.altKey && hudson && useDepth) {
        if(e.code==="KeyF"){if(!e.repeat)flight.current?.(!hudson.rig.flying);return}
        if(onMap && waterCamera===0 && (e.code==="Equal" || e.code==="Minus")){
          e.preventDefault();magnify.current?.(e.code==="Equal"?1.25:.8);return;
        }
      }
      if (down && e.code === "KeyC") { if (!e.repeat) nextView(); return; }
      const patch: Partial<DriveInput> | undefined =
        e.code === "KeyW" || e.code === "ArrowUp" ? { gas: 1 } :
        e.code === "KeyS" || e.code === "ArrowDown" ? { brake: 1 } :
        e.code === "KeyA" || e.code === "ArrowLeft" ? { turn: -1 } :
        e.code === "KeyD" || e.code === "ArrowRight" ? { turn: 1 } :
        e.code === "Space" ? { handbrake: true } : undefined;
      if (patch) {
        e.preventDefault();
        if (down) { if (!e.repeat) latch.press(e.code, patch); }
        else latch.release(e.code, performance.now());
      }
    };
    const keyDown = onKey(true), keyUp = onKey(false);
    const onBlur = () => clearInputs();
    const onVis = () => { if (document.hidden) clearInputs(); };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);

    let raf = 0, last = performance.now(), debt = 0, hudAt = 0, terrainAt = 0;
    const simulate = (now:number,steps:number) => {
      const pad = navigator.getGamepads?.().find((p) => p?.connected);
      const controls=mergeInputs(latch.current(now),gamepadToInput(pad));
      const input=hudson?.rig.flying?IDLE_INPUT:gatedHumanInput(fleet,controls);
      for (let i=0;i<steps;i++) {
        if (world) stepTraffic(fleet as TrafficFleet, world, input);
        else stepFleet(fleet, input);
        hudson?.motion(fleet);
        if(hudson?.rig.flying)hudson.rig.step(controls);
        else log.record(fleet, input, world ? (fleet as TrafficFleet).impactMask : 0);
      }
      latch.consumeTick();
    };
    const clock=world?.waterfront ? hudsonClock(simulate) : null;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if(clock)clock.advance();
      else {
        debt += Math.min(0.1, (now - last) / 1000);
        last = now;
        let steps=0;
        while (debt >= 1 / 60) { debt-=1/60; steps++; }
        if(steps)simulate(now,steps);
      }
      // Terrain height per vehicle, throttled round-robin; flat fallback.
      if (onMap && !streetFrame(now)) setMap(false);
      if (!onMap && now - terrainAt > 90) {
        terrainAt = now;
        for (const rig of rigs) {
          if (world && BOAT_IDS.includes(rig.vehicle.id)) continue; // boats ride the Hudson at 0
          const [lon, lat] = enuToLonLat(originLon, originLat, rig.vehicle.state.x, rig.vehicle.state.z);
          const here = Cesium.Cartographic.fromDegrees(lon, lat);
          const h = viewer.scene.globe.getHeight(here);
          if (h != null) rig.groundH = h;
          else if (!rig.sampling && viewer.terrainProvider?.availability) {
            rig.sampling = true;
            try {
              Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [here])
                .then(([p]) => { if (p?.height != null) rig.groundH = p.height; })
                .catch(() => undefined)
                .finally(() => { rig.sampling = false; });
            } catch { rig.sampling = false; }
          }
        }
      }
      if (!onMap) render();
      if (now - hudAt > 200) {
        hudAt = now;
        setRun(log.hud(fleet));
        if (!onMap) drawMiniMap(mapRef.current, world, fleet, log.trail());
        setRoster(fleet.vehicles.map((v) => ({
          name: v.name, color: v.color, kmh: Math.round(Math.abs(v.state.speed) * 3.6),
        })));
        setOutside(world ? isOutsideCoverage(world, fleet.vehicles[fleet.controlled]) : false);
        setNearEdge(world ? coverageFraction(world, fleet.vehicles[fleet.controlled]) >= 0.8 : false);
      }
    };
    raf = requestAnimationFrame(frame);

    if (streetFrame(performance.now())) setMap(true);
    else { setIllustrated(false); render(); }
    return () => {
      flight.current=null;magnify.current=null;previousFrame=null;
      changeView.current = null; closeView.current = null;
      if (canvas) canvas.style.visibility = "hidden";
      if (onMap && !viewer.isDestroyed()) {
        viewer.useDefaultRenderLoop = wasRendering;
        viewer.resize();
        viewer.scene.requestRender();
      }
      clock?.dispose();
      cancelAnimationFrame(raf);
      clearInputs();
      runRef.current = null;
      fleetRef.current = null;
      worldRef.current = null;
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVis);
      entities.forEach((e) => viewer.entities.remove(e));
      controller.enableRotate = savedInputs.rotate;
      controller.enableTranslate = savedInputs.translate;
      controller.enableZoom = savedInputs.zoom;
      controller.enableTilt = savedInputs.tilt;
      controller.enableLook = savedInputs.look;
      cam.setView({
        destination: saved.position,
        orientation: { heading: saved.heading, pitch: saved.pitch, roll: saved.roll },
      });
    };
    };
    void setup().then((c) => { if (cancelled) c?.(); else cleanup = c; });
    return () => { cancelled = true; abort.abort(); hudson?.dispose(); latch.clear(); cleanup?.(); };
  }, [active, mode, session, stop, cycleCamera]);

  if (!active) {
    if (focus.spectate !== 0 || focus.controlled !== 0) setFocus({ spectate: 0, controlled: 0 });
    return null;
  }
  const hold = (patch: Partial<DriveInput>) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      latch.press(e.pointerId, patch);
    },
    // Release only this finger; other held fingers keep driving.
    onPointerUp: (e: React.PointerEvent) => latch.release(e.pointerId, performance.now()),
    onPointerCancel: (e: React.PointerEvent) => latch.release(e.pointerId, performance.now()),
  });
  const btn = "pointer-events-auto flex min-h-12 min-w-12 sm:min-h-14 sm:min-w-14 items-center justify-center rounded-full border border-border bg-background/70 px-3 text-sm font-semibold text-foreground backdrop-blur select-none touch-none active:bg-accent";
  const watching = roster[focus.spectate];
  return (
    <div className="pointer-events-none absolute inset-0 z-40" aria-label="Free drive with pilots">
      <canvas ref={streetCanvas} aria-label={waterView ? "Hudson waterfront " + waterView : "Live illustrated driving map"} style={{visibility:"hidden"}}
        className="pointer-events-auto absolute inset-0 h-full w-full touch-none" />
      {waiting && !getViewer() && (
        <div className="pointer-events-auto absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-3 rounded-full border border-border bg-background/85 px-4 py-2.5 text-sm font-semibold text-foreground backdrop-blur" role="status">
          <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
          Loading globe…
          <button type="button" className="font-semibold underline" onClick={stop}>Cancel</button>
        </div>
      )}
      <div className="pointer-events-auto absolute inset-x-2 top-2 flex items-center gap-1 rounded-2xl border border-white/15 bg-slate-950/90 px-2 text-xs font-semibold text-white shadow-lg sm:gap-3 sm:text-sm">
        <span className="min-w-0 flex-1 truncate tabular-nums">{flying ? "Fly camera" : watching ? `${watching.name} ${watching.kmh} km/h` : "Loading…"}</span>
        <span className="hidden text-slate-300 lg:inline">{flying ? "WASD move · +/− zoom · F return" : "WASD · Space drift · C camera · Esc exit"}</span>
        <button type="button" aria-label={`Camera: ${illustrated ? waterView ?? "map" : camera}`} className="min-h-11 min-w-11 capitalize" onClick={() => changeView.current?.()}>{illustrated ? waterView ?? "Map" : camera}</button>
        <button type="button" className="min-h-11 min-w-11" aria-expanded={toolsOpen}
          onClick={() => { setFleetOpen(false); setToolsOpen(o => !o); }}>Tools</button>
        <button type="button" aria-expanded={fleetOpen} aria-label="Toggle Fleet roster"
          className="min-h-11 min-w-11 text-teal-200"
          onClick={() => { setToolsOpen(false); setFleetOpen(o => !o); }}>Fleet</button>
        <button type="button" className="min-h-11 min-w-11" onClick={stop}>Exit</button>
      </div>
      {waterView==="3D" && illustrated && !fleetOpen && !toolsOpen && (
        <div className="pointer-events-auto absolute right-2 top-1/2 flex -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-slate-950/85 text-lg font-semibold text-white shadow-lg">
          <button type="button" aria-label="Zoom in" className="min-h-11 min-w-11" onClick={()=>magnify.current?.(1.25)}>+</button>
          <button type="button" aria-label="Zoom out" className="min-h-11 min-w-11" onClick={()=>magnify.current?.(.8)}>−</button>
        </div>
      )}
      {(waterView === "District" || waterView === "Hudson" && hasDepth) && illustrated && !toolsOpen && !fleetOpen && (
        <button type="button" onClick={() => closeView.current?.()}
          className="pointer-events-auto absolute right-2 bottom-32 min-h-11 rounded-full bg-slate-950/90 px-4 text-xs font-semibold text-white">
          Follow {watching?.name === "You" ? "my car" : watching?.name}
        </button>
      )}
      {status && <div className="absolute left-1/2 top-14 max-w-[calc(100vw-1rem)] -translate-x-1/2 truncate rounded-full bg-slate-950/80 px-2 py-0.5 text-center text-[10px] whitespace-nowrap text-white">{status}</div>}
      <div className="absolute top-20 left-2 w-36 overflow-hidden rounded-xl border border-white/15 bg-slate-950/90 text-xs text-white shadow-lg">
        {!illustrated && <canvas ref={mapRef} width={300} height={300} aria-label="Local map, north up, 300 metres across" className="block aspect-square w-full [@media(max-height:500px)]:hidden" />}
        {flying && <button type="button" className="pointer-events-auto min-h-11 w-full px-2 text-teal-100" onClick={()=>flight.current?.(false)}>Return to vehicle</button>}
        {run && !flying && <div className="p-2">
          <div className="flex items-center justify-between font-semibold text-teal-200">
            {run.title}{run.best && <span className="text-[10px]">PB {run.best}</span>}
          </div>
          <div className="my-1 h-1 overflow-hidden rounded-full bg-white/20">
            <div className="h-full bg-teal-300" style={{ width: (100 * run.progress) + "%" }} />
          </div>
          <div className="tabular-nums">{run.detail}</div>
        </div>}
      </div>
      {toolsOpen && <div className="pointer-events-auto absolute top-20 right-2 z-10 grid max-h-[calc(100dvh-10rem)] w-56 overflow-y-auto rounded-xl border border-border bg-background p-3 text-xs shadow-xl">
        <strong>Run tools</strong>
        <button type="button" className="mt-2 min-h-11 rounded-lg bg-cyan-900 font-semibold text-white" onClick={() => restart("hudson")}>{mode === "hudson" ? "Restart Hudson" : "Hudson waterfront"}</button>
        {mode === "hudson" && <div className="mt-2 space-y-1">
          <a className="flex min-h-11 items-center justify-center rounded-lg border border-teal-500 px-3 font-semibold" href="/practice/hudson-street/index.html" target="_blank" rel="noopener noreferrer">Street view · trained 3DGS ↗</a>
          <p>Opens a separate 9.93 MB static reconstruction of 12th Ave and W 50th St.</p>
          {hasDepth && <button type="button" className="min-h-11 w-full rounded-lg bg-teal-800 font-semibold text-white" onClick={()=>flight.current?.(!flying)}>{flying?"Return to vehicle":"Fly camera · F"}</button>}
          {hasDepth && <p>Fly over the district with WASD or the arrows. Your vehicle coasts while you explore. Use + and − to zoom. <a className="underline" href="/practice/detail/sources.json" target="_blank" rel="noreferrer">Aerial detail</a></p>}
          <p>Tap the camera name for District to see all seven pilots. Follow the mint circuit or take a boat in Fleet. Stay between the buoys.</p>
          <p>3D combines a 2024 aerial photo with city heights and available 2017 lidar. Facades and wakes are simulated.</p>
          <p>NYC DoITT via NOAA OCM · filtered, colored and projected · CC BY 1.0 · <a className="underline" href="/practice/hudson-relief.json" target="_blank" rel="noreferrer">Lidar coverage</a></p>
          <p>Gold shows a historical ferry track from April 17, 2026. The replay has no collisions. <a className="underline" href="/practice/hudson-passage.txt" target="_blank" rel="noreferrer">AIS · menhao · MIT</a></p>
          <p>© City of New York · <a className="underline" href="https://github.com/CityOfNewYork/nyc-geo-metadata/blob/main/Metadata/Metadata_AerialImagery.md" target="_blank" rel="noreferrer">NYC OTI</a> · cropped and projected · CC BY 4.0 · <a className="underline" href="/practice/hudson-2024.json" target="_blank" rel="noreferrer">Sources</a></p>
        </div>}
        <p className="mt-1">Move 100 m from your start, or 25 m by boat. Hard hits reset the NYC streak. Beat your best time.</p>
        <button type="button" className="my-2 min-h-11 rounded-lg bg-teal-800 font-semibold text-white disabled:opacity-50" disabled={!run?.ready} onClick={saveRun}>Export GeoJSON</button>
        <p className="text-muted-foreground">Last 900 simulated samples, held locally. Export before changing scenes or exiting.</p>
        <button type="button" aria-label="Reset view" className="min-h-11 font-semibold" onClick={() => { resetCamRef.current = true; flight.current?.(false); magnify.current?.(0);closeView.current?.();setToolsOpen(false); }}>Reset view</button>
        <button type="button" className="min-h-11 font-semibold" onClick={() => restart(mode === "nyc" ? "free" : "nyc")}>{mode === "nyc" ? "Free here" : "NYC traffic"}</button>
        <a className="flex min-h-11 items-center justify-center font-semibold" href="/practice/index.html#play">Practice</a>
      </div>}
      {!flying && focus.controlled !== 0 && focus.spectate === focus.controlled && (
        <button type="button" className="pointer-events-auto absolute top-20 right-2 min-h-11 rounded-xl bg-slate-950/90 px-3 text-xs font-semibold text-white" onClick={() => switchTo((f) => { if (worldRef.current) releaseTraffic(f as TrafficFleet, worldRef.current); else release(f); })}>Release to AI</button>
      )}
      {!flying && focus.spectate !== focus.controlled && roster[focus.controlled] && (
        <button type="button" aria-label={`Return to ${roster[focus.controlled].name}`}
          className="pointer-events-auto absolute bottom-40 left-1/2 flex min-h-11 -translate-x-1/2 items-center rounded-full border border-border bg-accent px-4 text-sm font-bold text-accent-foreground shadow-lg sm:bottom-28"
          onClick={() => switchTo((f) => spectate(f, f.controlled))}>
          Return to {roster[focus.controlled].name}
        </button>
      )}
      {!flying && focus.spectate === focus.controlled && nearEdge && !outside && (
        <div role="status" className="pointer-events-none absolute left-1/2 top-36 -translate-x-1/2 rounded-full border border-amber-300/60 bg-amber-950/85 px-3 py-1 text-xs font-semibold text-amber-100">
          Near coverage edge — turn back soon
        </div>
      )}
      {!flying && focus.spectate === focus.controlled && outside && (
        <div role="alert" className="pointer-events-auto absolute left-1/2 top-36 flex -translate-x-1/2 items-center gap-3 rounded-full border border-border bg-background/90 px-4 py-2 text-sm font-semibold text-foreground shadow-lg backdrop-blur">
          Outside coverage
          <button type="button" aria-label="Reset to coverage" className="min-h-11 font-bold underline"
            onClick={() => { const f = fleetRef.current as TrafficFleet | null; if (f && worldRef.current) recoverVehicle(f, worldRef.current, f.vehicles[f.controlled]); runRef.current?.split(); resetCamRef.current = true; setOutside(false); clearInputsRef.current(); }}>
            Reset
          </button>
        </div>
      )}
      {fleetOpen && (
        <div className="pointer-events-auto absolute top-20 right-2 z-10 max-h-[calc(100dvh-11rem)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-background p-2 text-xs text-foreground shadow-xl" aria-label="Pilot roster">
            {(focus.spectate !== 0 || focus.controlled !== 0) && <button type="button" className="min-h-11 w-full text-left font-semibold" onClick={() => switchTo((f) => changeDriver(f, 0))}>Own car</button>}
            {roster.map((r, i) => (
              <div key={r.name} className={`flex items-center gap-1.5 rounded px-1 ${focus.spectate === i ? "bg-accent" : ""}`}>
                <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {r.name}{focus.controlled === i && i !== 0 ? " (you)" : ""} <span className="tabular-nums text-muted-foreground">{r.kmh}</span>
                </span>
                <button type="button" aria-label={`Watch ${r.name}`} className="min-h-11 px-1.5 font-semibold underline" onClick={() => switchTo((f) => spectate(f, i))}>Watch</button>
                {i !== 0 && focus.controlled !== i && (
                  <button type="button" aria-label={`Drive ${r.name}`} className="min-h-11 px-1.5 font-semibold underline" onClick={() => switchTo((f) => changeDriver(f, i))}>Drive</button>
                )}
              </div>
            ))}
        </div>
      )}
      <div className="absolute bottom-12 left-2 flex gap-2 sm:bottom-8">
        <button type="button" aria-label={flying?"Fly left":"Steer left"} className={btn} {...hold({ turn: -1 })}>◀</button>
        <button type="button" aria-label={flying?"Fly right":"Steer right"} className={btn} {...hold({ turn: 1 })}>▶</button>
      </div>
      <div className="absolute bottom-12 right-2 flex gap-2 sm:bottom-8">
        <button type="button" aria-label={flying?"Stop camera":"Handbrake drift"} className={btn} {...hold({ handbrake: true })}>{flying?"Stop":"Drift"}</button>
        <button type="button" aria-label={flying?"Fly backward":"Brake and reverse"} className={btn} {...hold({ brake: 1 })}>{flying?"↓":"Brake"}</button>
        <button type="button" aria-label={flying?"Fly forward":"Accelerate"} className={btn} {...hold({ gas: 1 })}>{flying?"↑":"Gas"}</button>
      </div>
    </div>
  );
}
