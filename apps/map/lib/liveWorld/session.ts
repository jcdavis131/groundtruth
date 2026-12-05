"use client";

import { create } from "zustand";
import type { WorldRegion } from "./contract";
import { buildDriveGraph, drivePose, retainDrive, spawnDrive, stepDrive, type DriveGraph, type DrivePose, type DriveState, type DriveWeather, type Turn } from "./drive";
import type { WorldScene } from "./scene";
import { useWorldModel } from "./store";

export type DriveControl = "throttle" | "reverse" | "brake";
type Held = Record<DriveControl, readonly string[]>;
const RELEASED: Held = { throttle: [], reverse: [], brake: [] };

interface LiveWorldSession {
  open: boolean;
  region: WorldRegion | null;
  scene: WorldScene | null;
  graph: DriveGraph | null;
  drive: DriveState | null;
  pose: DrivePose | null;
  paused: boolean;
  following: boolean;
  request: "idle" | "loading" | "refreshing" | "ready" | "stale" | "error";
  message: string | null;
  roadLost: boolean;
  pending: Held;
  begin: (region: WorldRegion, following: boolean) => void;
  close: () => void;
  markRequested: () => void;
  markFailed: (message: string) => void;
  acceptScene: (scene: WorldScene) => boolean;
  setPaused: (paused: boolean) => void;
  setFollowing: (following: boolean) => void;
  hold: (control: DriveControl, source: string, down: boolean) => void;
  clearInput: () => void;
  turn: (turn: Turn) => void;
  advance: (deltaS: number, weather: DriveWeather | null) => void;
  resetDrive: () => void;
}

const closed = {
  open: false,
  region: null,
  scene: null,
  graph: null,
  drive: null,
  pose: null,
  paused: false,
  following: false,
  request: "idle",
  message: null,
  roadLost: false,
  pending: RELEASED,
} as const;

export const useLiveWorldSession = create<LiveWorldSession>()((set, get) => ({
  ...closed,
  begin(region, following) {
    useWorldModel.getState().start(region);
    const active = useWorldModel.getState().active;
    set({ ...closed, open: true, region, following: active && following, request: active ? "loading" : "error", message: active ? null : "Choose a place away from the poles and antimeridian." });
  },
  close() {
    if (!get().open) return;
    set(closed);
    useWorldModel.getState().stop();
  },
  markRequested() {
    if (get().open) set({ request: get().scene ? "refreshing" : "loading", message: null });
  },
  markFailed(message) {
    const { open, scene } = get();
    if (!open) return;
    if (scene) useWorldModel.getState().setScene({ ...scene, notes: [...scene.notes, "Geometry refresh failed; retaining the previous source scene."] });
    set({ request: scene ? "stale" : "error", message });
  },
  acceptScene(scene) {
    const prior = get();
    if (!prior.open) return false;
    // Prepare geometry before committing either consumer's accepted snapshot.
    const graph = buildDriveGraph(scene);
    useWorldModel.getState().setScene(scene);
    // The exported frame owns scene acceptance. A response it rejected must
    // never replace the driving graph or reset the player's current road.
    if (useWorldModel.getState().frame?.scene !== scene) return false;
    const matching = prior.drive && prior.graph ? retainDrive(prior.drive, prior.graph, graph) : null;
    const roadLost = prior.drive !== null && matching === null;
    const drive = matching ?? prior.drive ?? spawnDrive(graph);
    set({
      scene, graph, drive, roadLost, request: "ready", message: null,
      pose: roadLost ? prior.pose : drive && drivePose(graph, drive),
      ...(roadLost ? { paused: true, pending: RELEASED } : {}),
    });
    return true;
  },
  setPaused(paused) {
    const state = get();
    if (!state.open || (state.roadLost && !paused)) return;
    set({ paused, pending: RELEASED, drive: state.drive && { ...state.drive, turn: null } });
  },
  setFollowing(following) { if (get().open) set({ following }); },
  hold(control, source, down) {
    const { open, paused, pending } = get();
    if (!open || (paused && down)) return;
    const held = pending[control];
    if (held.includes(source) === down) return;
    set({ pending: { ...pending, [control]: down ? [...held, source] : held.filter((owner) => owner !== source) } });
  },
  clearInput() { if (get().open) set({ pending: RELEASED }); },
  turn(turn) {
    const { paused, drive } = get();
    if (!paused && drive) set({ drive: { ...drive, turn } });
  },
  advance(deltaS, weather) {
    const { open, paused, graph, drive, pending } = get();
    if (!open || paused || !graph || !drive) return;
    const next = stepDrive(graph, drive, { throttle: pending.throttle.length > 0, reverse: pending.reverse.length > 0, brake: pending.brake.length > 0 }, deltaS, weather);
    if (next !== drive) set({ drive: next, pose: drivePose(graph, next) });
  },
  resetDrive() {
    const { graph, drive: previous } = get();
    if (!graph) return;
    const next = spawnDrive(graph);
    if (!next) return;
    const drive = previous ? { ...next, distanceM: previous.distanceM, seconds: previous.seconds } : next;
    set({ drive, pose: drivePose(graph, drive), roadLost: false, pending: RELEASED });
  },
}));
