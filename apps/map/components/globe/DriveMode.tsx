"use client";
// Free driving on the live main globe with seven autonomous pilots:
// no navigation, no area boundary — existing imagery/building tile
// streaming keeps working under all eight vehicles. Vehicles are
// model-free Cesium primitives with labels. Spectate any vehicle, take
// over a pilot in place, release it back to AI, return to your own car.
// Exit restores the prior camera + inputs and removes every entity.
import { useEffect, useRef, useState } from "react";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import {
  enuToLonLat, gamepadToInput, keysToInput, mergeInputs,
  type DriveInput, type DriveState,
} from "@/lib/globe/drive";
import { createFleet, release, spectate, stepFleet, takeover, type Fleet, type Vehicle } from "@/lib/globe/pilots";
import {
  buildTrafficWorld, createTrafficFleet, stepTraffic, BOAT_IDS,
  type MidtownScene, type TrafficWorld,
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

// Touch input shared with the rAF loop (module state, reset on switches).
const touchInput: DriveInput = { gas: 0, brake: 0, turn: 0, handbrake: false };
const clearTouch = () => Object.assign(touchInput, { gas: 0, brake: 0, turn: 0, handbrake: false });

export default function DriveMode() {
  const active = useDrive((s) => s.active);
  const camera = useDrive((s) => s.camera);
  const stop = useDrive((s) => s.stop);
  const cycleCamera = useDrive((s) => s.cycleCamera);
  const [roster, setRoster] = useState<Array<{ name: string; color: string; kmh: number }>>([]);
  const [focus, setFocus] = useState({ spectate: 0, controlled: 0 });
  const [mode, setMode] = useState<"nyc" | "free">("nyc"); // Play opens NYC traffic
  const [session, setSession] = useState(0);
  const [status, setStatus] = useState("");
  const savedRef = useRef<{ position: ReturnType<typeof Object>; heading: number; pitch: number; roll: number } | null>(null);
  const restart = (m: "nyc" | "free") => { clearInputsRef.current(); setMode(m); setSession((n) => n + 1); setFocus({ spectate: 0, controlled: 0 }); setRoster([]); };
  const cameraRef = useRef(camera);
  const fleetRef = useRef<Fleet | null>(null);
  const clearInputsRef = useRef<() => void>(clearTouch);
  useEffect(() => { cameraRef.current = camera; }, [camera]);
  const switchTo = (fn: (f: Fleet) => void) => {
    if (fleetRef.current) fn(fleetRef.current);
    clearInputsRef.current(); // never carry stuck inputs across a switch
    if (fleetRef.current) {
      setFocus({ spectate: fleetRef.current.spectate, controlled: fleetRef.current.controlled });
    }
  };

  useEffect(() => {
    if (!active) { savedRef.current = null; return; }
    const viewer = getViewer();
    if (!viewer) { stop(); return; }
    const Cesium = getCesium();
    const cam = viewer.camera;
    const saved = (savedRef.current ?? { position: cam.position.clone(), heading: cam.heading, pitch: cam.pitch, roll: cam.roll }) as { position: typeof cam.position; heading: number; pitch: number; roll: number };
    savedRef.current = saved as never;
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    const setup = async (): Promise<(() => void) | null> => {
    const controller = viewer.scene.screenSpaceCameraController;
    const savedInputs = {
      rotate: controller.enableRotate, translate: controller.enableTranslate,
      zoom: controller.enableZoom, tilt: controller.enableTilt, look: controller.enableLook,
    };
    controller.enableRotate = controller.enableTranslate = controller.enableZoom =
      controller.enableTilt = controller.enableLook = false;

    const centre = cam.pickEllipsoid(
      new Cesium.Cartesian2(viewer.canvas.clientWidth / 2, viewer.canvas.clientHeight / 2),
      viewer.scene.globe.ellipsoid,
    );
    const carto = centre ? Cesium.Cartographic.fromCartesian(centre) : cam.positionCartographic;
    let originLon = Cesium.Math.toDegrees(carto.longitude);
    let originLat = Cesium.Math.toDegrees(carto.latitude);
    let world: TrafficWorld | null = null;
    let fleet: Fleet;
    if (mode === "nyc") {
      setStatus("Loading NYC traffic…");
      try {
        const scene = await loadMidtown();
        if (cancelled) return null;
        world = buildTrafficWorld(scene);
        originLon = scene.origin.lon; originLat = scene.origin.lat;
        fleet = createTrafficFleet(world, 7);
        setStatus("NYC traffic · © OpenStreetMap contributors (ODbL), partial coverage");
      } catch {
        if (cancelled) return null;
        fleet = createFleet(7, cam.heading);
        setStatus("NYC scene failed to load — free driving here");
      }
    } else {
      fleet = createFleet(7, cam.heading);
      setStatus("Free driving here");
    }
    fleetRef.current = fleet;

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
      const smoothed = Cesium.Cartesian3.lerp(cam.position, dest, mode === "hood" ? 1 : 0.14, new Cesium.Cartesian3());
      cam.setView({
        destination: smoothed,
        orientation: {
          heading: s.heading,
          pitch: Cesium.Math.toRadians(mode === "top" ? -89 : mode === "hood" ? -4 : -17),
          roll: 0,
        },
      });
    };

    const keys = new Set<string>();
    const clearInputs = () => { keys.clear(); clearTouch(); };
    clearInputsRef.current = clearInputs;
    const onKey = (down: boolean) => (e: KeyboardEvent) => {
      if (down && e.code === "Escape") { stop(); return; }
      if (down && e.code === "KeyC") { cycleCamera(); return; }
      if (["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
        e.preventDefault();
        if (down) keys.add(e.code); else keys.delete(e.code);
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
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      debt += Math.min(0.1, (now - last) / 1000);
      last = now;
      const pad = navigator.getGamepads?.().find((p) => p?.connected);
      const input = mergeInputs(mergeInputs(keysToInput(keys), touchInput), gamepadToInput(pad));
      while (debt >= 1 / 60) { if (world) stepTraffic(fleet as never, world, input); else stepFleet(fleet, input); debt -= 1 / 60; }
      // Terrain height per vehicle, throttled round-robin; flat fallback.
      if (now - terrainAt > 90) {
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
      render();
      if (now - hudAt > 200) {
        hudAt = now;
        setRoster(fleet.vehicles.map((v) => ({
          name: v.name, color: v.color, kmh: Math.round(Math.abs(v.state.speed) * 3.6),
        })));
      }
    };
    raf = requestAnimationFrame(frame);

    render();
    return () => {
      cancelAnimationFrame(raf);
      clearInputs();
      fleetRef.current = null;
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
    return () => { cancelled = true; cleanup?.(); };
  }, [active, mode, session, stop, cycleCamera]);

  if (!active) {
    if (focus.spectate !== 0 || focus.controlled !== 0) setFocus({ spectate: 0, controlled: 0 });
    return null;
  }
  const hold = (patch: Partial<DriveInput>) => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); Object.assign(touchInput, patch); },
    onPointerUp: clearTouch, onPointerLeave: clearTouch, onPointerCancel: clearTouch,
  });
  const btn = "pointer-events-auto flex min-h-14 min-w-14 items-center justify-center rounded-full border border-border bg-background/70 px-3 text-sm font-semibold text-foreground backdrop-blur select-none touch-none active:bg-accent";
  const watching = roster[focus.spectate];
  return (
    <div className="pointer-events-none absolute inset-0 z-40" aria-label="Free drive with pilots">
      <div className="absolute left-1/2 top-16 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-background/70 px-3 py-1.5 text-[13px] text-foreground backdrop-blur">
        <span className="font-semibold">{watching ? `${watching.name} ${watching.kmh} km/h` : "Driving"}</span>
        <span className="hidden text-muted-foreground lg:inline">WASD · Space drift · C camera · Esc exit</span>
        <button type="button" className="pointer-events-auto font-medium underline" onClick={cycleCamera}>Camera: {camera}</button>
        <button type="button" className="pointer-events-auto font-semibold underline" onClick={() => restart(mode === "nyc" ? "free" : "nyc")}>{mode === "nyc" ? "Free here" : "NYC traffic"}</button>
        {focus.controlled !== 0 && (
          <button type="button" className="pointer-events-auto font-semibold underline" onClick={() => switchTo(release)}>Release to AI</button>
        )}
        {focus.spectate !== 0 && focus.controlled === 0 && (
          <button type="button" className="pointer-events-auto font-semibold underline" onClick={() => switchTo((f) => spectate(f, 0))}>Own car</button>
        )}
        <a className="pointer-events-auto font-medium underline" href="/practice/index.html#play">Practice</a>
        <button type="button" className="pointer-events-auto font-semibold underline" onClick={stop}>Exit</button>
      </div>
      {status && <div className="absolute left-1/2 top-[6.5rem] -translate-x-1/2 whitespace-nowrap rounded-full bg-background/60 px-2.5 py-0.5 text-[11px] text-muted-foreground backdrop-blur">{status}</div>}
      <div className="pointer-events-auto absolute right-2 top-28 w-36 rounded-xl border border-border bg-background/70 p-1.5 text-[12px] text-foreground backdrop-blur" aria-label="Pilot roster">
        {roster.map((r, i) => (
          <div key={r.name} className={`flex items-center gap-1.5 rounded px-1 py-0.5 ${focus.spectate === i ? "bg-accent" : ""}`}>
            <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
            <button type="button" className="min-w-0 flex-1 truncate text-left font-medium" onClick={() => switchTo((f) => spectate(f, i))}>
              {r.name}{focus.controlled === i && i !== 0 ? " (you)" : ""}
            </button>
            <span className="tabular-nums text-muted-foreground">{r.kmh}</span>
            {i !== 0 && focus.controlled !== i && (
              <button type="button" className="font-semibold underline" onClick={() => switchTo((f) => takeover(f, i))}>Drive</button>
            )}
          </div>
        ))}
      </div>
      <div className="absolute bottom-24 left-3 flex gap-2 sm:bottom-8">
        <button type="button" aria-label="Steer left" className={btn} {...hold({ turn: -1 })}>◀</button>
        <button type="button" aria-label="Steer right" className={btn} {...hold({ turn: 1 })}>▶</button>
      </div>
      <div className="absolute bottom-24 right-3 flex gap-2 sm:bottom-8">
        <button type="button" aria-label="Handbrake drift" className={btn} {...hold({ handbrake: true })}>Drift</button>
        <button type="button" aria-label="Brake and reverse" className={btn} {...hold({ brake: 1 })}>Brake</button>
        <button type="button" aria-label="Accelerate" className={btn} {...hold({ gas: 1 })}>Gas</button>
      </div>
    </div>
  );
}
