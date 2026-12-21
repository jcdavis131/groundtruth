"use client";
// Free driving on the live main globe: no navigation, no area boundary —
// the existing imagery/building tile streaming just keeps working under
// the car. Vehicle is model-free Cesium primitives (body, cabin, wheels,
// blob shadow, headlight cones). Exit restores the prior camera + inputs.
import { useEffect, useRef, useState } from "react";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import {
  enuToLonLat, gamepadToInput, initialDriveState, keysToInput, mergeInputs, stepDrive,
  type DriveInput, type DriveState,
} from "@/lib/globe/drive";
import { useDrive } from "@/lib/store/drive";

// Touch input shared with the rAF loop (module state, reset on exit).
const touchInput: DriveInput = { gas: 0, brake: 0, turn: 0, handbrake: false };

export default function DriveMode() {
  const active = useDrive((s) => s.active);
  const camera = useDrive((s) => s.camera);
  const stop = useDrive((s) => s.stop);
  const cycleCamera = useDrive((s) => s.cycleCamera);
  const [speedKmh, setSpeedKmh] = useState(0);
  const cameraRef = useRef(camera);
  useEffect(() => { cameraRef.current = camera; }, [camera]);

  useEffect(() => {
    if (!active) return;
    const viewer = getViewer();
    if (!viewer) { stop(); return; } // globe not ready: no-op gracefully
    const Cesium = getCesium();
    const cam = viewer.camera;
    const saved = {
      position: cam.position.clone(),
      heading: cam.heading, pitch: cam.pitch, roll: cam.roll,
    };
    const controller = viewer.scene.screenSpaceCameraController;
    const savedInputs = {
      rotate: controller.enableRotate, translate: controller.enableTranslate,
      zoom: controller.enableZoom, tilt: controller.enableTilt, look: controller.enableLook,
    };
    controller.enableRotate = controller.enableTranslate = controller.enableZoom =
      controller.enableTilt = controller.enableLook = false;

    // Start at the current camera centre on the surface.
    const centre = cam.pickEllipsoid(
      new Cesium.Cartesian2(viewer.canvas.clientWidth / 2, viewer.canvas.clientHeight / 2),
      viewer.scene.globe.ellipsoid,
    );
    const carto = centre
      ? Cesium.Cartographic.fromCartesian(centre)
      : cam.positionCartographic;
    const originLon = Cesium.Math.toDegrees(carto.longitude);
    const originLat = Cesium.Math.toDegrees(carto.latitude);
    let state: DriveState = initialDriveState(cam.heading);
    let groundH = viewer.scene.globe.getHeight(carto) ?? 0;
    let sampling = false;

    const paint = Cesium.Color.fromCssColorString("#e8641c");
    const dark = Cesium.Color.fromCssColorString("#1c1f24");
    const glass = Cesium.Color.fromCssColorString("#9fd4e8").withAlpha(0.85);
    const mk = (options: Record<string, unknown>) => viewer.entities.add(options as never);
    const body = mk({ box: { dimensions: new Cesium.Cartesian3(1.9, 4.4, 0.62), material: paint } });
    const cabin = mk({ box: { dimensions: new Cesium.Cartesian3(1.7, 2.1, 0.55), material: glass } });
    const shadow = mk({
      ellipse: {
        semiMajorAxis: 2.9, semiMinorAxis: 1.5,
        material: Cesium.Color.BLACK.withAlpha(0.38), height: 0,
      },
    });
    const wheels = [0, 1, 2, 3].map(() => mk({
      cylinder: { length: 0.32, topRadius: 0.34, bottomRadius: 0.34, material: dark },
    }));
    const beams = [0, 1].map(() => mk({
      cylinder: {
        length: 9, topRadius: 0.09, bottomRadius: 1.15,
        material: Cesium.Color.fromCssColorString("#ffe9a8").withAlpha(0.16),
      },
    }));
    const tails = [0, 1].map(() => mk({
      box: { dimensions: new Cesium.Cartesian3(0.42, 0.08, 0.16),
        material: Cesium.Color.fromCssColorString("#ff2a1e") },
    }));
    const entities = [body, cabin, shadow, ...wheels, ...beams, ...tails];

    const place = (entity: typeof body, east: number, south: number, up: number, pitch = 0, roll = 0) => {
      const [lon, lat] = enuToLonLat(originLon, originLat, state.x + east, state.z + south);
      entity.position = Cesium.Cartesian3.fromDegrees(lon, lat, groundH + up) as never;
      const hpr = new Cesium.HeadingPitchRoll(state.heading, pitch, roll);
      entity.orientation = Cesium.Transforms.headingPitchRollQuaternion(
        entity.position as never, hpr,
      ) as never;
    };
    // Local offsets rotated into ENU by heading (x east, z south).
    const local = (fwd: number, right: number): [number, number] => [
      Math.sin(state.heading) * fwd + Math.cos(state.heading) * right,
      -Math.cos(state.heading) * fwd + Math.sin(state.heading) * right,
    ];
    const render = () => {
      const bob = Math.sin(state.wheelSpin * 2) * 0.012 * Math.min(1, Math.abs(state.speed) / 8);
      place(body, 0, 0, 0.62 + bob);
      { const [e, s] = local(-0.15, 0); place(cabin, e, s, 1.18 + bob); }
      place(shadow, 0, 0, 0.04);
      wheels.forEach((w, i) => {
        const [e, s] = local(i < 2 ? 1.45 : -1.45, i % 2 ? 0.88 : -0.88);
        place(w, e, s, 0.34, 0, Math.PI / 2);
      });
      beams.forEach((b, i) => {
        const [e, s] = local(6.4, i ? 0.62 : -0.62);
        place(b, e, s, 0.55, Math.PI / 2 - 0.045);
      });
      tails.forEach((t, i) => {
        const [e, s] = local(-2.22, i ? 0.6 : -0.6);
        place(t, e, s, 0.78);
      });
      // Smooth follow camera per mode.
      const mode = cameraRef.current;
      const back = mode === "chase" ? 13 : mode === "hood" ? -0.4 : 0.01;
      const up = mode === "chase" ? 5.2 : mode === "hood" ? 1.35 : 90;
      const [ce, cs] = local(-back, 0);
      const [clon, clat] = enuToLonLat(originLon, originLat, state.x + ce, state.z + cs);
      const dest = Cesium.Cartesian3.fromDegrees(clon, clat, groundH + up);
      const smoothed = Cesium.Cartesian3.lerp(cam.position, dest, mode === "hood" ? 1 : 0.14, new Cesium.Cartesian3());
      cam.setView({
        destination: smoothed,
        orientation: {
          heading: state.heading,
          pitch: Cesium.Math.toRadians(mode === "top" ? -89 : mode === "hood" ? -4 : -17),
          roll: 0,
        },
      });
    };

    const keys = new Set<string>();
    const onKey = (down: boolean) => (e: KeyboardEvent) => {
      if (down && e.code === "Escape") { stop(); return; }
      if (down && e.code === "KeyC") { cycleCamera(); return; }
      if (["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
        e.preventDefault();
        if (down) keys.add(e.code); else keys.delete(e.code);
      }
    };
    const keyDown = onKey(true), keyUp = onKey(false);
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);

    let raf = 0, last = performance.now(), debt = 0, hudAt = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      debt += Math.min(0.1, (now - last) / 1000);
      last = now;
      const pad = navigator.getGamepads?.().find((p) => p?.connected);
      const input = mergeInputs(mergeInputs(keysToInput(keys), touchInput), gamepadToInput(pad));
      while (debt >= 1 / 60) { state = stepDrive(state, input); debt -= 1 / 60; }
      // Terrain height, throttled; flat fallback keeps driving anywhere.
      const [lon, lat] = enuToLonLat(originLon, originLat, state.x, state.z);
      const here = Cesium.Cartographic.fromDegrees(lon, lat);
      const h = viewer.scene.globe.getHeight(here);
      if (h != null) groundH = h;
      else if (!sampling && viewer.terrainProvider) {
        sampling = true;
        Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [here])
          .then(([p]) => { if (p?.height != null) groundH = p.height; })
          .catch(() => undefined)
          .finally(() => { sampling = false; });
      }
      render();
      if (now - hudAt > 120) { hudAt = now; setSpeedKmh(Math.round(Math.abs(state.speed) * 3.6)); }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      Object.assign(touchInput, { gas: 0, brake: 0, turn: 0, handbrake: false });
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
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
  }, [active, stop, cycleCamera]);

  if (!active) return null;
  const hold = (patch: Partial<DriveInput>) => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); Object.assign(touchInput, patch); },
    onPointerUp: () => Object.assign(touchInput, { gas: 0, brake: 0, turn: 0, handbrake: false }),
    onPointerLeave: () => Object.assign(touchInput, { gas: 0, brake: 0, turn: 0, handbrake: false }),
    onPointerCancel: () => Object.assign(touchInput, { gas: 0, brake: 0, turn: 0, handbrake: false }),
  });
  const btn = "pointer-events-auto flex min-h-14 min-w-14 items-center justify-center rounded-full border border-border bg-background/70 px-3 text-sm font-semibold text-foreground backdrop-blur select-none touch-none active:bg-accent";
  return (
    <div className="pointer-events-none absolute inset-0 z-40" aria-label="Free drive">
      <div className="absolute left-1/2 top-16 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-background/70 px-3 py-1.5 text-[13px] text-foreground backdrop-blur">
        <span className="font-semibold tabular-nums">{speedKmh} km/h</span>
        <span className="hidden text-muted-foreground sm:inline">WASD drive · Space drift · C camera · Esc exit</span>
        <button type="button" className="pointer-events-auto font-medium underline" onClick={cycleCamera}>
          Camera: {camera}
        </button>
        <a className="pointer-events-auto font-medium underline" href="/practice/index.html#play">Practice course</a>
        <button type="button" className="pointer-events-auto font-semibold underline" onClick={stop}>Exit</button>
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
