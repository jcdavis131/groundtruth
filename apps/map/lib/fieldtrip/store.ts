"use client";

import { create } from "zustand";
import type { FieldOrigin, FieldStop } from "./plan";

interface FieldTripState {
  open: boolean;
  origin: FieldOrigin | null;
  stops: FieldStop[];
  index: number;
  visited: string[];
  start: (origin: FieldOrigin, stops: FieldStop[]) => void;
  advance: () => void;
  close: () => void;
}

export const useFieldTrip = create<FieldTripState>()((set) => ({
  open: false,
  origin: null,
  stops: [],
  index: 0,
  visited: [],
  start: (origin, stops) => set({ open: true, origin: { ...origin }, stops: [...stops], index: 0, visited: [] }),
  advance: () =>
    set((state) => {
      const { open, stops, index, visited } = state;
      const stop = stops[index];
      if (!open || !stop || visited.length === stops.length) return state;
      return { index: Math.min(index + 1, stops.length - 1), visited: [...visited, stop.key] };
    }),
  close: () => set({ open: false }),
}));
