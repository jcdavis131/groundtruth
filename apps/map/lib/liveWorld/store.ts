"use client";

import { create } from "zustand";
import { haversine } from "@/lib/globe/geo";
import { weatherLayer } from "@/lib/layers/weather";
import { WORLD_PROJECTION, WORLD_SCHEMA, type WorldFrame, type WorldRegion, type WorldWeather } from "./contract";
import { epochMs, validWorldRegion } from "./project";
import { reconcileWorldLayer, weatherUsable, type LayerPublication } from "./reconcile";
import { worldLayerInventory } from "./roles";
import type { WorldScene } from "./scene";

interface WorldModel {
  active: boolean;
  frame: WorldFrame | null;
  region: WorldRegion | null;
  /** Session generation, used to reject effects from a superseded world. */
  generation: number;
  start: (region: WorldRegion) => void;
  stop: () => void;
  setScene: (scene: WorldScene | null) => void;
  publishLayer: (publication: LayerPublication) => void;
}

export const useWorldModel = create<WorldModel>()((set) => {
  let revision = 0;
  return {
    active: false,
    frame: null,
    region: null,
    generation: 0,
    start: (region) => {
      if (!validWorldRegion(region)) return;
      const copy = { lon: region.lon, lat: region.lat, radiusM: region.radiusM };
      set((state) => ({
        active: true,
        region: copy,
        generation: state.generation + 1,
        frame: {
          schema: WORLD_SCHEMA, region: copy, projection: WORLD_PROJECTION, revision: ++revision, generatedAt: Date.now(),
          layers: worldLayerInventory(), environment: { weather: null }, scene: null,
        },
      }));
    },
    stop: () => set((state) => state.active ? { active: false, region: null, frame: null, generation: state.generation + 1 } : state),
    setScene: (scene) => set((state) => {
      const frame = state.frame;
      if (!frame || frame.scene === scene) return state;
      if (scene && ((scene.schema !== "arxiviq.scene/1" && scene.schema !== "arxiviq.scene/2") || scene.radiusM !== frame.region.radiusM || epochMs(scene.fetchedAt) == null ||
          !validWorldRegion({ ...scene.origin, radiusM: scene.radiusM }) ||
          !(haversine(scene.origin.lat, scene.origin.lon, frame.region.lat, frame.region.lon) <= 1) ||
          (frame.scene != null && scene.fetchedAt < frame.scene.fetchedAt))) return state;
      return { frame: { ...frame, scene, revision: ++revision, generatedAt: Date.now() } };
    }),
    publishLayer: (pub) => set((state) => {
      const frame = state.frame;
      if (!frame || pub.generation !== state.generation) return state;
      const index = frame.layers.findIndex((layer) => layer.id === pub.id);
      if (index < 0) return state;
      const previous = frame.layers[index];
      const now = Date.now();
      const { layer, weather } = reconcileWorldLayer(previous, pub, frame.region, now);
      if (layer === previous) return state;
      const layers = [...frame.layers];
      layers[index] = layer;
      const lastWeather = frame.environment.weather;
      const current = pub.id === "weather" ? weather : lastWeather;
      return {
        frame: {
          ...frame, layers, revision: ++revision, generatedAt: now,
          environment: { weather: usableWeather(current, now) },
        },
      };
    }),
  };
});

function usableWeather(weather: WorldWeather | null, now: number): WorldWeather | null {
  return weather && weatherUsable(weather, now, weatherLayer.updateIntervalMs) ? weather : null;
}

/** Recheck age at the point of simulation, including after a backgrounded tab resumes. */
export function readLiveWorldWeather(now = Date.now()): WorldWeather | null {
  return usableWeather(useWorldModel.getState().frame?.environment.weather ?? null, now);
}
