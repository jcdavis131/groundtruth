"use client";

import { useEffect } from "react";
import type * as Cesium from "cesium";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { destination } from "@/lib/globe/geo";
import { isMobileViewport } from "@/lib/hooks/useIsMobile";
import { useNow } from "@/lib/hooks/useNow";
import type { DrivePose } from "@/lib/liveWorld/drive";
import type { ScenePoint } from "@/lib/liveWorld/scene";
import { useLiveWorldSession, type DriveControl } from "@/lib/liveWorld/session";
import { readLiveWorldWeather, useWorldModel } from "@/lib/liveWorld/store";
import { useGlobe } from "@/lib/store/globe";

const ILLUSTRATIVE_HEIGHT_M = 6;
const FOLLOW_EVERY_MS = 80;
const CONTROLS: Record<string, DriveControl> = { KeyW: "throttle", ArrowUp: "throttle", KeyS: "reverse", ArrowDown: "reverse", Space: "brake" };
const LEFT = new Set(["KeyA", "ArrowLeft"]);
const RIGHT = new Set(["KeyD", "ArrowRight"]);
const VEHICLE = [
  { label: "chassis", dims: [2.1, 4.5, 0.72], side: 0, fore: 0, height: 0.77, color: "#e6bc48" },
  { label: "cab", dims: [1.78, 2.04, 0.64], side: 0, fore: -0.12, height: 1.4, color: "#293950" },
  { label: "hood", dims: [1.95, 1.16, 0.18], side: 0, fore: 1.23, height: 1.17, color: "#f0d37f" },
  ...[-1, 1].flatMap((side) => [-1.33, 1.33].map((fore) => ({ label: `wheel-${side}-${fore}`, dims: [0.42, 0.68, 0.6], side: side * 1.02, fore, height: 0.43, color: "#162235" }))),
];

function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || !!target.closest('input, textarea, select, [role="dialog"]'));
}

function addVehicle(C: typeof Cesium, source: Cesium.CustomDataSource) {
  for (const part of VEHICLE) {
    source.entities.add({
      id: `vehicle:${part.label}`,
      position: new C.CallbackPositionProperty((_time, result) => {
        const pose = useLiveWorldSession.getState().pose;
        if (!pose) return undefined;
        const bearing = pose.headingDeg + Math.atan2(part.side, part.fore) * 180 / Math.PI;
        const [lon, lat] = destination(pose.lat, pose.lon, bearing, Math.hypot(part.side, part.fore));
        return C.Cartesian3.fromDegrees(lon, lat, part.height, undefined, result);
      }, false),
      orientation: new C.CallbackProperty(() => {
        const pose = useLiveWorldSession.getState().pose;
        if (!pose) return undefined;
        return C.Transforms.headingPitchRollQuaternion(C.Cartesian3.fromDegrees(pose.lon, pose.lat), new C.HeadingPitchRoll(C.Math.toRadians(pose.headingDeg), 0, 0));
      }, false),
      box: {
        dimensions: new C.Cartesian3(part.dims[0], part.dims[1], part.dims[2]),
        heightReference: C.HeightReference.RELATIVE_TO_GROUND,
        material: C.Color.fromCssColorString(part.color),
      },
    });
  }
}

function hierarchy(C: typeof Cesium, rings: ScenePoint[][]) {
  const positions = (ring: ScenePoint[]) => ring.map(([lon, lat]) => C.Cartesian3.fromDegrees(lon, lat));
  return new C.PolygonHierarchy(positions(rings[0]), rings.slice(1).map((ring) => new C.PolygonHierarchy(positions(ring))));
}

function reconcileGeometry(C: typeof Cesium, source: Cesium.CustomDataSource, signatures: Map<string, string>) {
  const { scene, graph } = useLiveWorldSession.getState();
  const seen = new Set<string>();
  function put(id: string, signature: string, geometry: () => Cesium.Entity.ConstructorOptions) {
    seen.add(id);
    if (signatures.get(id) === signature) return;
    source.entities.removeById(id);
    source.entities.add({ id, ...geometry() });
    signatures.set(id, signature);
  }
  source.entities.suspendEvents();
  try {
    for (const [key, edge] of graph?.edges ?? []) {
      if (key > edge.reverseKey && graph?.edges.has(edge.reverseKey)) continue;
      put(`road:${key}`, JSON.stringify([edge.from.lonLat, edge.to.lonLat, edge.bridge]), () => ({
        polyline: {
          positions: [edge.from, edge.to].map(({ lonLat: [lon, lat] }) => C.Cartesian3.fromDegrees(lon, lat)),
          clampToGround: true,
          width: edge.bridge ? 3 : 2,
          material: C.Color.fromCssColorString(edge.bridge ? "#f5ba55" : "#f1e3b5").withAlpha(0.78),
        },
      }));
    }
    for (const building of scene?.buildings ?? []) {
      if (!building.rings[0] || building.rings[0].length < 4) continue;
      put(`building:${building.id}`, JSON.stringify([building.rings, building.heightM, building.heightSource]), () => ({
        polygon: {
          hierarchy: hierarchy(C, building.rings),
          height: 0,
          heightReference: C.HeightReference.CLAMP_TO_GROUND,
          extrudedHeight: building.heightM ?? ILLUSTRATIVE_HEIGHT_M,
          extrudedHeightReference: C.HeightReference.RELATIVE_TO_GROUND,
          material: C.Color.fromCssColorString(building.heightSource === "unknown" ? "#768ca8" : building.heightSource === "levels" ? "#95aaa1" : "#abb6ae").withAlpha(0.88),
        },
      }));
    }
    for (const key of signatures.keys()) {
      if (seen.has(key)) continue;
      source.entities.removeById(key);
      signatures.delete(key);
    }
  } finally {
    source.entities.resumeEvents();
  }
}

function samePose(a: DrivePose | null, b: DrivePose | null) {
  return a === b || (a != null && b != null && a.lon === b.lon && a.lat === b.lat && a.headingDeg === b.headingDeg);
}

export default function LiveWorldScene() {
  const open = useLiveWorldSession((state) => state.open);
  const ready = useGlobe((state) => state.ready);
  const nowMs = useNow(10_000);
  const weather = useWorldModel(() => readLiveWorldWeather(nowMs)?.kind ?? null);

  useEffect(() => {
    if (!open || !ready) return;
    const viewer = getViewer();
    if (!viewer) return;
    const C = getCesium();
    const source = new C.CustomDataSource("arxiviq-live-world");
    const signatures = new Map<string, string>();
    let mounted = true;
    void viewer.dataSources.add(source).then(() => {
      if (viewer.isDestroyed()) return;
      if (!mounted) viewer.dataSources.remove(source, true);
      else viewer.scene.requestRender();
    });
    addVehicle(C, source);
    reconcileGeometry(C, source, signatures);

    let cameraFrame: Cesium.Matrix4 | null = null;
    let followedPose: DrivePose | null = null;
    let followTime = -Infinity;
    let priorTime: number | null = null;
    let frame = 0;
    function releaseCamera() {
      if (!viewer || viewer.isDestroyed()) return;
      if (cameraFrame && C.Matrix4.equals(cameraFrame, viewer.camera.transform)) viewer.camera.lookAtTransform(C.Matrix4.IDENTITY);
      cameraFrame = null;
      followedPose = null;
      followTime = -Infinity;
    }
    function update(now: number) {
      if (!viewer || viewer.isDestroyed() || !mounted) return;
      const prior = useLiveWorldSession.getState();
      if (priorTime !== null) prior.advance((now - priorTime) / 1000, readLiveWorldWeather());
      priorTime = now;
      const state = useLiveWorldSession.getState();
      if (!state.open) return;
      if (!state.following) releaseCamera();
      if (state.following && state.pose && now - followTime >= FOLLOW_EVERY_MS && !samePose(followedPose, state.pose)) {
        const { lon, lat, headingDeg } = state.pose;
        // Keep the car ahead of the camera's aim when the phone controls cover the lower map.
        const [aimLon, aimLat] = isMobileViewport() ? destination(lat, lon, headingDeg + 180, 42) : [lon, lat];
        const cartographic = C.Cartographic.fromDegrees(aimLon, aimLat);
        const height = viewer.scene.globe.getHeight(cartographic) ?? 0;
        const target = C.Cartesian3.fromDegrees(aimLon, aimLat, height + 1.5);
        viewer.camera.lookAt(target, new C.HeadingPitchRange(C.Math.toRadians(headingDeg), C.Math.toRadians(-42), 85));
        cameraFrame = C.Matrix4.clone(viewer.camera.transform, cameraFrame ?? undefined);
        followedPose = state.pose;
        followTime = now;
        viewer.scene.requestRender();
      }
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);

    const off = useLiveWorldSession.subscribe((next, previous) => {
      if (viewer.isDestroyed()) return;
      if (next.graph !== previous.graph) reconcileGeometry(C, source, signatures);
      if (!next.following || !next.open) releaseCamera();
      if (next.graph !== previous.graph || !samePose(next.pose, previous.pose) || (!next.paused && previous.paused) || (!next.following && previous.following)) viewer.scene.requestRender();
    });

    function keyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      const session = useLiveWorldSession.getState();
      if (!session.open) return;
      const code = event.code;
      if (code in CONTROLS || LEFT.has(code) || RIGHT.has(code) || code === "KeyP" || code === "Escape") {
        if (code === "Space" && event.target instanceof HTMLElement && event.target.closest("button, a, summary")) return;
        event.preventDefault();
        event.stopPropagation();
        if (code in CONTROLS) session.hold(CONTROLS[code], `key:${code}`, true);
        else if (code === "Escape") session.setPaused(true);
        else if (!event.repeat && code === "KeyP") session.setPaused(!session.paused);
        else if (!event.repeat) session.turn(LEFT.has(code) ? "left" : "right");
      }
    }
    function keyUp(event: KeyboardEvent) {
      if (event.code in CONTROLS) useLiveWorldSession.getState().hold(CONTROLS[event.code], `key:${event.code}`, false);
    }
    function pause() { useLiveWorldSession.getState().setPaused(true); }
    function visibility() { if (document.hidden) pause(); }
    function focusChanged(event: FocusEvent) {
      if (typing(event.target)) useLiveWorldSession.getState().clearInput();
    }
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function reduceMotion(event: MediaQueryListEvent) { if (event.matches) useLiveWorldSession.getState().setFollowing(false); }
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("focusin", focusChanged);
    reduced?.addEventListener?.("change", reduceMotion);

    return () => {
      mounted = false;
      cancelAnimationFrame(frame);
      off();
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("focusin", focusChanged);
      reduced?.removeEventListener?.("change", reduceMotion);
      useLiveWorldSession.getState().clearInput();
      if (viewer.isDestroyed()) return;
      releaseCamera();
      viewer.dataSources.remove(source, true);
      viewer.scene.requestRender();
    };
  }, [open, ready]);

  if (!open || !weather) return null;
  const cast = weather === "snow" || weather === "snow-showers" ? "from-slate-100/30" : weather === "rain" || weather === "showers" || weather === "storm" || weather === "drizzle" ? "from-slate-950/35" : weather === "fog" ? "from-slate-200/30" : null;
  return cast ? <div aria-hidden="true" className={`pointer-events-none absolute inset-0 bg-linear-to-b ${cast} via-transparent to-transparent`} /> : null;
}
