"use client";

import { useEffect } from "react";
import type * as Cesium from "cesium";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { destination } from "@/lib/globe/geo";
import { setLiveWorldObservationTerrain } from "@/lib/globe/renderer";
import { isMobileViewport } from "@/lib/hooks/useIsMobile";
import { useNow } from "@/lib/hooks/useNow";
import type { DrivePose } from "@/lib/liveWorld/drive";
import type { SceneBuilding, ScenePoint, SceneTerrain } from "@/lib/liveWorld/scene";
import { liveVehicleHeight, useLiveWorldSession, type DriveControl } from "@/lib/liveWorld/session";
import { readLiveWorldWeather, useWorldModel } from "@/lib/liveWorld/store";
import { sampleTerrain, terrainGeometryKey } from "@/lib/liveWorld/terrain";
import { coversFootprint, groundPosition, measuredGround, measuredRoads, reconcileRoadCenterlines, sceneRoads } from "@/lib/liveWorld/terrainRender";
import { useGlobe } from "@/lib/store/globe";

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

function vehicleFrame(C: typeof Cesium, pose: DrivePose, height: number) {
  return C.Transforms.headingPitchRollToFixedFrame(
    C.Cartesian3.fromDegrees(pose.lon, pose.lat, height),
    new C.HeadingPitchRoll(C.Math.toRadians(pose.headingDeg), 0, C.Math.toRadians(pose.pitchDeg)),
  );
}

function addVehicle(C: typeof Cesium, source: Cesium.CustomDataSource) {
  for (const part of VEHICLE) {
    source.entities.add({
      id: `vehicle:${part.label}`,
      position: new C.CallbackPositionProperty((_time, result) => {
        const state = useLiveWorldSession.getState();
        const { pose } = state;
        const height = liveVehicleHeight(state);
        if (!pose || height === null) return undefined;
        return C.Matrix4.multiplyByPoint(vehicleFrame(C, pose, height + 0.2), new C.Cartesian3(part.side, part.fore, part.height), result ?? new C.Cartesian3());
      }, false),
      orientation: new C.CallbackProperty(() => {
        const state = useLiveWorldSession.getState();
        const { pose } = state;
        const height = liveVehicleHeight(state);
        if (!pose || height === null) return undefined;
        return C.Quaternion.fromRotationMatrix(C.Matrix4.getMatrix3(vehicleFrame(C, pose, height), new C.Matrix3()));
      }, false),
      box: {
        dimensions: new C.Cartesian3(part.dims[0], part.dims[1], part.dims[2]),
        material: C.Color.fromCssColorString(part.color),
      },
    });
  }
}

function buildingEntities(C: typeof Cesium, terrain: SceneTerrain, building: SceneBuilding): Cesium.Entity.ConstructorOptions[] {
  const footprint = building.rings[0];
  if (!footprint || footprint.length < 4) return [];
  const heightM = building.heightM;
  const covered = coversFootprint(terrain, building.rings.flat());
  if (heightM === null || !covered) {
    const outlines: Cesium.Entity.ConstructorOptions[] = [];
    for (const ring of building.rings) {
      let run: Cesium.Cartesian3[] = [];
      function flush() {
        if (run.length >= 2) outlines.push({ polyline: { positions: run, arcType: C.ArcType.NONE, width: 1.4, material: C.Color.fromCssColorString("#9cc7df") } });
        run = [];
      }
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = [ring[i - 1], ring[i]];
        const start = groundPosition(C, terrain, a, 0.24), end = groundPosition(C, terrain, b, 0.24);
        if (!start || !end || (!covered && !coversFootprint(terrain, [a, b]))) {
          flush();
          continue;
        }
        if (!run.length) run.push(start);
        run.push(end);
      }
      flush();
    }
    return outlines;
  }
  const rings: { points: ScenePoint[]; heights: number[] }[] = [];
  for (const points of building.rings) {
    const heights: number[] = [];
    for (const [lon, lat] of points) {
      const height = sampleTerrain(terrain, lon, lat)?.ellipsoidHeightM;
      if (height === undefined) return [];
      heights.push(height);
    }
    rings.push({ points, heights });
  }
  const material = C.Color.fromCssColorString(building.heightSource === "levels" ? "#95aaa1" : "#abb6ae");
  const roofRing = ({ points, heights }: typeof rings[number]) => points.map(([lon, lat], i) => C.Cartesian3.fromDegrees(lon, lat, heights[i] + heightM));
  return [
    { polygon: { hierarchy: new C.PolygonHierarchy(roofRing(rings[0]), rings.slice(1).map((ring) => new C.PolygonHierarchy(roofRing(ring)))), material, perPositionHeight: true } },
    ...rings.map(({ points, heights }) => ({ wall: {
      positions: points.map(([lon, lat]) => C.Cartesian3.fromDegrees(lon, lat)), minimumHeights: heights,
      maximumHeights: heights.map((height) => height + heightM), material,
    } })),
  ];
}

function reconcileBuildings(C: typeof Cesium, source: Cesium.CustomDataSource, signatures: Map<string, { signature: string; ids: string[] }>, heightChanged: boolean) {
  const { scene, graph } = useLiveWorldSession.getState();
  const terrain = graph?.terrain;
  const seen = new Set<string>();
  source.entities.suspendEvents();
  try {
    for (const building of terrain?.grid ? scene?.buildings ?? [] : []) {
      const key = `building:${building.id}`;
      const signature = JSON.stringify([building.rings, building.heightM, building.heightSource]);
      const previous = signatures.get(key);
      seen.add(key);
      if (!heightChanged && previous?.signature === signature) continue;
      for (const id of previous?.ids ?? []) source.entities.removeById(id);
      const ids = buildingEntities(C, terrain!, building).map((geometry, i) => source.entities.add({ id: `${key}:${i}`, ...geometry }).id);
      signatures.set(key, { signature, ids });
    }
    for (const [key, { ids }] of signatures) {
      if (seen.has(key)) continue;
      for (const id of ids) source.entities.removeById(id);
      signatures.delete(key);
    }
  } finally {
    source.entities.resumeEvents();
  }
}

function samePose(a: DrivePose | null, b: DrivePose | null) {
  return a === b || (a != null && b != null && a.lon === b.lon && a.lat === b.lat && a.headingDeg === b.headingDeg && a.ellipsoidHeightM === b.ellipsoidHeightM && a.pitchDeg === b.pitchDeg);
}

function maskBaseSurface(C: typeof Cesium, viewer: Cesium.Viewer, [west, south, east, north]: NonNullable<SceneTerrain["grid"]>["bbox"]) {
  const scene = viewer.scene;
  const primitives = scene.primitives;
  const supported = C.ClippingPolygonCollection.isSupported(scene);
  // The polygon boundary is geodesic. A short margin keeps the default
  // surface from intruding at the edges of the latitude/longitude grid.
  const margin = 0.00001;
  const positions = C.Cartesian3.fromDegreesArray([
    west - margin, south - margin, east + margin, south - margin,
    east + margin, north + margin, west - margin, north + margin,
  ]);
  const release = new Map<Cesium.Globe | Cesium.Cesium3DTileset, () => void>();
  const controller = scene.screenSpaceCameraController;
  const collision = controller.enableCollisionDetection;
  controller.enableCollisionDetection = false;

  function mask(owner: Cesium.Globe | Cesium.Cesium3DTileset) {
    const existing = owner.clippingPolygons;
    if (!supported || (existing && (!existing.enabled || existing.inverse))) {
      if (!owner.show) return;
      owner.show = false;
      release.set(owner, () => { if (!owner.isDestroyed() && !owner.show) owner.show = true; });
      return;
    }
    const polygon = new C.ClippingPolygon({ positions });
    if (existing) {
      existing.add(polygon);
      release.set(owner, () => { if (!existing.isDestroyed()) existing.remove(polygon); });
    } else {
      const collection = new C.ClippingPolygonCollection({ polygons: [polygon] });
      owner.clippingPolygons = collection;
      release.set(owner, () => {
        // Cesium's setter accepts undefined to release ownership and destroy
        // its collection, although the generated declaration omits undefined.
        if (!owner.isDestroyed() && owner.clippingPolygons === collection) Reflect.set(owner, "clippingPolygons", undefined);
      });
    }
  }

  function added(item: unknown) {
    if (item instanceof C.Cesium3DTileset && item.resource?.url.startsWith("https://tile.googleapis.com/v1/3dtiles/root.json")) mask(item);
  }

  mask(scene.globe);
  for (let i = 0; i < primitives.length; i++) added(primitives.get(i));
  const offAdded = primitives.primitiveAdded.addEventListener(added);
  const offRemoved = primitives.primitiveRemoved.addEventListener((item: Cesium.Cesium3DTileset) => { release.delete(item); });
  return () => {
    offAdded();
    offRemoved();
    for (const restore of release.values()) restore();
    if (!viewer.isDestroyed() && !controller.enableCollisionDetection) controller.enableCollisionDetection = collision;
  };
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
    const signatures = new Map<string, { signature: string; ids: string[] }>();
    const surfaces = viewer.scene.primitives.add(new C.PrimitiveCollection());
    const centerlines = surfaces.add(new C.PolylineCollection());
    let ground: Cesium.Primitive | null = null;
    let pavement: Cesium.Primitive | null = null;
    let unmask: (() => void) | null = null;
    let maskBounds: string | null = null;
    let geometryKey: string | undefined;
    let roadGraph: ReturnType<typeof useLiveWorldSession.getState>["graph"] = null;
    let observationRegion: ReturnType<typeof useLiveWorldSession.getState>["region"] = null;
    let mounted = true;
    void viewer.dataSources.add(source).then(() => {
      if (viewer.isDestroyed()) return;
      if (!mounted) viewer.dataSources.remove(source, true);
      else viewer.scene.requestRender();
    });
    addVehicle(C, source);

    function reconcileGeometry() {
      if (!viewer || viewer.isDestroyed()) return;
      const { scene, graph, region } = useLiveWorldSession.getState();
      const terrain = graph?.terrain;
      const nextKey = terrainGeometryKey(terrain);
      const heightChanged = nextKey !== geometryKey;
      if (heightChanged) {
        geometryKey = nextKey;
        if (ground) surfaces.remove(ground);
        ground = terrain ? measuredGround(C, terrain) : null;
        if (ground) surfaces.add(ground);
        const bounds = ground ? terrain?.grid?.bbox ?? null : null;
        const signature = JSON.stringify(bounds);
        if (signature !== maskBounds) {
          unmask?.();
          unmask = bounds ? maskBaseSurface(C, viewer, bounds) : null;
          maskBounds = signature;
        }
      }
      if (heightChanged || Boolean(roadGraph?.terrain) !== Boolean(terrain) || region !== observationRegion) {
        setLiveWorldObservationTerrain(viewer, terrain, region ?? undefined);
        observationRegion = region;
      }
      if (heightChanged || graph !== roadGraph) {
        roadGraph = graph;
        const roads = scene && graph && terrain?.grid ? sceneRoads(scene, graph) : [];
        reconcileRoadCenterlines(C, centerlines, terrain, roads);
        if (pavement) surfaces.remove(pavement);
        pavement = null;
        if (terrain?.grid) {
          pavement = measuredRoads(C, terrain, roads);
          if (pavement) surfaces.add(pavement);
        }
      }
      reconcileBuildings(C, source, signatures, heightChanged);
    }

    reconcileGeometry();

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
        const terrain = state.scene?.terrain;
        const height = liveVehicleHeight(state);
        // Keep the car ahead of the camera's aim when the phone controls cover the lower map.
        const [mobileLon, mobileLat] = isMobileViewport() ? destination(lat, lon, headingDeg + 180, 42) : [lon, lat];
        const mobileHeight = sampleTerrain(terrain, mobileLon, mobileLat)?.ellipsoidHeightM;
        if (height === null) releaseCamera();
        else {
          const [aimLon, aimLat] = mobileHeight === undefined ? [lon, lat] : [mobileLon, mobileLat];
          const aimHeight = (mobileHeight ?? height) + 1.5;
          const [cameraLon, cameraLat] = destination(aimLat, aimLon, headingDeg + 180, 63);
          const cameraGround = sampleTerrain(terrain, cameraLon, cameraLat)?.ellipsoidHeightM;
          const rise = Math.max(57, cameraGround === undefined ? 57 : cameraGround + 3 - aimHeight);
          const target = C.Cartesian3.fromDegrees(aimLon, aimLat, aimHeight);
          viewer.camera.lookAt(target, new C.HeadingPitchRange(C.Math.toRadians(headingDeg), -Math.atan2(rise, 63), Math.hypot(rise, 63)));
          cameraFrame = C.Matrix4.clone(viewer.camera.transform, cameraFrame ?? undefined);
          followedPose = state.pose;
          followTime = now;
          viewer.scene.requestRender();
        }
      }
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);

    const off = useLiveWorldSession.subscribe((next, previous) => {
      if (viewer.isDestroyed()) return;
      if (next.graph !== previous.graph || next.region !== previous.region || next.scene?.buildings !== previous.scene?.buildings) {
        reconcileGeometry();
        if (next.graph?.terrain !== previous.graph?.terrain) followedPose = null;
        viewer.scene.requestRender();
      }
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
      unmask?.();
      setLiveWorldObservationTerrain(viewer, undefined);
      viewer.scene.primitives.remove(surfaces);
      viewer.dataSources.remove(source, true);
      viewer.scene.requestRender();
    };
  }, [open, ready]);

  if (!open || !weather) return null;
  const cast = weather === "snow" || weather === "snow-showers" ? "from-slate-100/30" : weather === "rain" || weather === "showers" || weather === "storm" || weather === "drizzle" ? "from-slate-950/35" : weather === "fog" ? "from-slate-200/30" : null;
  return cast ? <div aria-hidden="true" className={`pointer-events-none absolute inset-0 bg-linear-to-b ${cast} via-transparent to-transparent`} /> : null;
}
